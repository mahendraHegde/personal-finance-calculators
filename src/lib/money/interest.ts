// Shared interest math for the money layer. Two shapes, both computed READ-TIME
// (never persisted as interest transactions), so adding activity later just
// recomputes:
//   - compoundValue():  a FIXED principal grown to a date — a fixed deposit.
//     Closed-form, capped at maturity.
//   - accruedInterest(): interest on a FLUCTUATING balance — a savings account you
//     spend from — via the daily-balance method, compounded at a crediting
//     frequency.
// Both are ESTIMATES (banks round, use exact day-counts, deduct TDS); a manual
// figure (an FD `valuation`, or a recorded interest-income transaction) always
// wins. Pure; dates are ISO YYYY-MM-DD parsed as UTC so day-diffs are
// timezone-independent. Types are local (structural) so this stays a leaf of the
// money layer — it imports nothing from features.

import { addMonthsIso, DAY_MS } from "../util/date";

/** Fixed-deposit compounding. `simple` = no compounding; the rest compound
 *  n×/yr (12/4/2/1). Structurally identical to the portfolio model's FdTerms. */
export type Compounding = "simple" | "monthly" | "quarterly" | "halfyearly" | "annually";
/** Savings crediting frequency (interest compounds when it's credited). */
export type CreditFrequency = "monthly" | "quarterly" | "halfyearly" | "annually";

const PERIODS_PER_YEAR: Record<Exclude<Compounding, "simple">, number> = {
  monthly: 12,
  quarterly: 4,
  halfyearly: 2,
  annually: 1,
};

const MONTHS_PER_PERIOD: Record<CreditFrequency, number> = {
  monthly: 1,
  quarterly: 3,
  halfyearly: 6,
  annually: 12,
};

const DAYS_PER_YEAR = 365; // actual/365, matching xirr's day count

/**
 * Value of a fixed `principal` grown from `startDate` to `asOf` (capped at
 * `maturityDate` when given) at annual `ratePct` with the given compounding.
 * Never accrues before the start (t ≤ 0 → principal). A pathological rate can
 * overflow to Infinity; a non-finite result falls back to `principal` so it can't
 * poison a net-worth total.
 */
export function compoundValue(
  principal: number,
  ratePct: number,
  compounding: Compounding,
  startDate: string,
  asOf: string,
  maturityDate?: string,
): number {
  const startMs = Date.parse(startDate);
  let endMs = Date.parse(asOf);
  if (maturityDate) {
    const matMs = Date.parse(maturityDate);
    if (Number.isFinite(matMs)) endMs = Math.min(endMs, matMs);
  }
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return principal;
  const years = (endMs - startMs) / (DAY_MS * DAYS_PER_YEAR);
  if (years <= 0 || !(ratePct > 0)) return principal;
  const r = ratePct / 100;
  const n = PERIODS_PER_YEAR[compounding === "simple" ? "annually" : compounding];
  const v =
    compounding === "simple"
      ? principal * (1 + r * years)
      : principal * Math.pow(1 + r / n, n * years);
  return Number.isFinite(v) ? v : principal;
}

/** One band of a tiered rate: `upTo` is its inclusive top in the account's currency; the
 *  last band has none. Structurally identical to the portfolio model's InterestBand. */
export interface RateBand {
  upTo?: number;
  ratePct: number;
}

/** One dated interest setting: a single `ratePct`, or `bands` (which then decide the rate)
 *  applied by `tierMethod` ("parts", the default: each rate on its own part of the
 *  balance; "whole": the rate of the band the balance is in, on all of it). `from` is an
 *  ISO date; an unparseable one (like "") sorts first. */
export interface RatePeriod {
  from: string;
  ratePct: number;
  bands?: readonly RateBand[];
  tierMethod?: "parts" | "whole";
}

/** One year's simple interest on `balance` under `p`. Nothing on a balance at or below 0,
 *  and a band or rate at or below 0 earns nothing. Bands are read in order; one whose top
 *  isn't above the previous top adds nothing (so hand-edited, unsorted bands can't count a
 *  part twice). */
export function annualInterest(balance: number, p: RatePeriod): number {
  if (!(balance > 0)) return 0;
  const bands = p.bands;
  if (!bands || bands.length === 0) return p.ratePct > 0 ? (balance * p.ratePct) / 100 : 0;
  if (p.tierMethod === "whole") {
    const band = bands.find((b) => b.upTo === undefined || balance <= b.upTo) ?? bands[bands.length - 1];
    return band.ratePct > 0 ? (balance * band.ratePct) / 100 : 0;
  }
  let total = 0;
  let lower = 0;
  for (const b of bands) {
    const top = b.upTo === undefined ? balance : Math.min(balance, b.upTo);
    if (top > lower && b.ratePct > 0) total += ((top - lower) * b.ratePct) / 100;
    if (b.upTo === undefined || balance <= b.upTo) break;
    lower = Math.max(lower, b.upTo);
  }
  return total;
}

/** The rate `balance` actually earns under `p`, as a percent a year: the single rate, or
 *  for bands the interest they pay divided by the balance. 0 for a balance at or below 0
 *  under bands. */
export function effectiveRatePct(balance: number, p: RatePeriod): number {
  if (!p.bands || p.bands.length === 0) return p.ratePct > 0 ? p.ratePct : 0;
  return balance > 0 ? (annualInterest(balance, p) / balance) * 100 : 0;
}

/** Whether any balance can earn under `p`. */
function canEarn(p: RatePeriod): boolean {
  return p.bands && p.bands.length > 0 ? p.bands.some((b) => b.ratePct > 0) : p.ratePct > 0;
}

/** A dated, signed change to an account's balance (deposit +, withdrawal −), in
 *  the account's own currency. */
export interface BalanceDelta {
  date: string;
  amount: number;
}

/** The interest of one crediting period, in the account's currency: `credited` on its crediting
 *  date (`asOf` included), or, for the period still running, what it has earned up to `asOf`
 *  (`credited` false). */
export interface InterestCredit {
  date: string;
  amount: number;
  credited: boolean;
}

/**
 * Interest earned up to `asOf` on a FLUCTUATING balance, by the daily-balance
 * method compounded at `frequency`. `openingBalance` is the balance at
 * `openingDate`; `deltas` are later signed changes (each ISO date + amount in the
 * account's own currency). Returns ONLY the accrued interest — add it to the plain
 * balance for the total. Interest-on-interest accrues at each crediting boundary
 * (openingDate + k periods, on the last day of a month too short for its day); between
 * boundaries the balance is constant so each segment earns balance·rate·days/365.
 *
 * `rate` is one plain rate for all dates, or a schedule of dated settings (see
 * RatePeriod): a rate change is one more boundary in the walk, and the crediting
 * dates don't move.
 *
 * Returns 0 when the rate is non-positive, dates are unusable, or no time has
 * elapsed. An ESTIMATE — for exact figures leave interest off and record interest
 * credits as income instead.
 *
 * When `creditsOut` is given, each period's interest is pushed onto it, oldest first, with
 * nothing for a period that earned nothing. They add up to the result (bar rounding).
 *
 * When `earnedBy` is given, each date in it gets the interest earned up to then: what this
 * function gives with that date as `asOf`, from this one walk.
 */
export function accruedInterest(
  openingBalance: number,
  openingDate: string | undefined,
  deltas: BalanceDelta[],
  rate: number | readonly RatePeriod[],
  frequency: CreditFrequency,
  asOf: string,
  creditsOut?: InterestCredit[],
  earnedBy?: Map<string, number>,
): number {
  for (const date of earnedBy?.keys() ?? []) earnedBy?.set(date, 0);
  // One plain rate is a schedule of one setting from the start. Otherwise each setting
  // applies from its date until the next one's; the first also covers anything before it.
  const schedule = (typeof rate === "number" ? [{ from: "", ratePct: rate }] : [...rate])
    .map((p) => ({ p, ms: Date.parse(p.from) }))
    .map((x) => ({ p: x.p, ms: Number.isFinite(x.ms) ? x.ms : -Infinity }))
    .sort((a, b) => a.ms - b.ms);
  if (!schedule.some((x) => canEarn(x.p))) return 0;
  const endMs = Date.parse(asOf);
  if (!Number.isFinite(endMs)) return 0;

  // Accrual starts at the opening date; failing that, the earliest activity; and
  // with neither, there's nothing to accrue on.
  let start = openingDate;
  if (!start || !Number.isFinite(Date.parse(start))) {
    start = undefined;
    for (const x of deltas) {
      if (!Number.isFinite(Date.parse(x.date))) continue;
      if (start === undefined || x.date < start) start = x.date;
    }
  }
  if (start === undefined) return 0;
  const startMs = Date.parse(start);
  if (!Number.isFinite(startMs) || startMs >= endMs) return 0;

  // Starting balance folds in everything already applied on/before the start;
  // deltas after `asOf` haven't happened yet for accrual. `future` holds the
  // dated changes that land within (start, asOf].
  let balance = openingBalance;
  const future: { ms: number; amount: number }[] = [];
  for (const x of deltas) {
    const ms = Date.parse(x.date);
    if (!Number.isFinite(ms)) continue;
    if (ms <= startMs) balance += x.amount;
    else if (ms <= endMs) future.push({ ms, amount: x.amount });
  }

  // Boundary timeline: every crediting date, every delta date and every rate change
  // inside (start, asOf], ending at asOf. Balance and rate are constant between them.
  const periodMonths = MONTHS_PER_PERIOD[frequency];
  const credits: number[] = [];
  // One that falls on `asOf` counts: the period it ends is credited, not still running.
  for (let k = 1; ; k++) {
    const b = Date.parse(addMonthsIso(start, periodMonths * k));
    if (!Number.isFinite(b) || b > endMs) break;
    credits.push(b);
  }
  const creditSet = new Set(credits);
  const changes = schedule.map((x) => x.ms).filter((ms) => ms > startMs && ms < endMs);
  const asked = new Map<number, string>();
  for (const date of earnedBy?.keys() ?? []) if (Date.parse(date) > startMs && Date.parse(date) <= endMs) asked.set(Date.parse(date), date);
  const points = [...new Set([...future.map((f) => f.ms), ...credits, ...changes, ...asked.keys(), endMs])].sort((a, b) => a - b);
  // The setting in force at `ms`: the latest that started on or before it, else the first.
  const settingAt = (ms: number): RatePeriod => {
    let cur = schedule[0].p;
    for (const x of schedule) if (x.ms <= ms) cur = x.p;
    return cur;
  };
  // Sum the dated changes by timestamp once, so applying them per point is O(1)
  // instead of scanning `future` at every point (O(points × deltas)).
  const futureByMs = new Map<number, number>();
  for (const f of future) futureByMs.set(f.ms, (futureByMs.get(f.ms) ?? 0) + f.amount);

  let total = 0;
  let periodAccrued = 0;
  let prev = startMs;
  const pushedFrom = creditsOut?.length ?? 0;
  for (const p of points) {
    const days = (p - prev) / DAY_MS;
    // No interest is earned while the account is over-drawn — a savings account
    // pays on a positive balance, it doesn't charge negative interest on a debit
    // (an overdraft is a separate, differently-priced product). Accrual resumes
    // once deposits bring the balance back positive.
    // annualInterest pays nothing on a balance at or below 0.
    const seg = annualInterest(balance, settingAt(prev)) * (days / DAYS_PER_YEAR);
    total += seg;
    periodAccrued += seg;
    const date = asked.get(p);
    if (date !== undefined && Number.isFinite(total)) earnedBy?.set(date, total);
    // At a crediting boundary the period's interest joins the balance (compounds).
    if (creditSet.has(p)) {
      if (creditsOut && periodAccrued > 0) creditsOut.push({ date: isoDay(p), amount: periodAccrued, credited: true });
      balance += periodAccrued;
      periodAccrued = 0;
    }
    // Apply balance changes dated exactly here, AFTER crediting the closing period.
    balance += futureByMs.get(p) ?? 0;
    prev = p;
  }
  if (!Number.isFinite(total)) {
    if (creditsOut) creditsOut.length = pushedFrom;
    return 0;
  }
  if (creditsOut && periodAccrued > 0) creditsOut.push({ date: isoDay(endMs), amount: periodAccrued, credited: false });
  return total;
}

/** The ISO day of a UTC-midnight timestamp. */
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
