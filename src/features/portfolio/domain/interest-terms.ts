// An account's interest terms over time: dated rate changes and tiered bands (handoff
// items 12 and 11). Pure. The accrual itself is `accruedInterest` in the money layer; this
// file decides WHICH terms apply, reconciles them with what an older copy of the app may
// have written, and builds what the account form saves.
import type { Account, InterestBand, InterestPeriod, InterestTierMethod } from "../model/types";
import { effectiveRatePct } from "../../../lib/money/interest";
import { readNumber } from "../../../lib/util/number";

/** The terms the form edits: one rate, or bands applied by a method. */
export interface InterestSetting {
  ratePct: number;
  bands?: InterestBand[];
  tierMethod?: InterestTierMethod;
}

const validDate = (d: unknown): d is string =>
  typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d));

/** A stored history entry, or undefined when it's damaged (a hand-edited backup). */
function cleanPeriod(x: unknown): InterestPeriod | undefined {
  if (!x || typeof x !== "object") return undefined;
  const p = x as Partial<InterestPeriod>;
  if (typeof p.ratePct !== "number" || !Number.isFinite(p.ratePct)) return undefined;
  if (p.from !== "" && !validDate(p.from)) return undefined;
  if (p.bands !== undefined && bandsError(p.bands) !== undefined) return undefined;
  return p as InterestPeriod;
}

const byFrom = (x: InterestPeriod, y: InterestPeriod): number => (x.from < y.from ? -1 : x.from > y.from ? 1 : 0);

/** The account's stored history, sorted, with damaged entries left out. Empty when it has
 *  none (one plain rate, or no interest). */
export function historyOf(a: Account): InterestPeriod[] {
  const raw: unknown[] = Array.isArray(a.interestHistory) ? a.interestHistory : [];
  return raw.map(cleanPeriod).filter((p): p is InterestPeriod => p !== undefined).sort(byFrom);
}

/** True when an older copy of the app changed the rate: it knows only `interest`, so it
 *  rewrote `interest.ratePct` and left the history behind, and the two no longer agree. */
export function olderCopyChangedRate(a: Account): boolean {
  const hist = historyOf(a);
  const rate = a.interest?.ratePct;
  return hist.length > 0 && typeof rate === "number" && rate !== hist[hist.length - 1].ratePct;
}

/** The terms the account's interest follows, oldest first, whether or not interest is
 *  switched on, or undefined when there are none. With no history, its one rate applies to
 *  all dates. When an older copy changed the rate (see `olderCopyChangedRate`), nobody
 *  recorded from when, so that rate applies to all dates, as the older copy itself shows,
 *  until the account form records a date; the history stays stored meanwhile. */
export function storedSchedule(a: Account): InterestPeriod[] | undefined {
  const hist = historyOf(a);
  const rate = a.interest?.ratePct;
  const plain = typeof rate === "number" && Number.isFinite(rate) ? [{ from: "", ratePct: rate }] : undefined;
  if (hist.length === 0 || olderCopyChangedRate(a)) return plain;
  return hist;
}

/** The terms interest accrues by, oldest first, or undefined when the account earns none
 *  (interest switched off, or no rate or band above 0). */
export function interestSchedule(a: Account): InterestPeriod[] | undefined {
  if (!a.interest) return undefined;
  const s = storedSchedule(a);
  if (!s) return undefined;
  const earns = s.some((p) => (p.bands && p.bands.length > 0 ? p.bands.some((b) => b.ratePct > 0) : p.ratePct > 0));
  return earns ? s : undefined;
}

/** The terms in force on `date`: the latest entry starting on or before it, else the first. */
export function settingOn(schedule: readonly InterestPeriod[], date: string): InterestPeriod {
  let cur = schedule[0];
  for (const p of schedule) if (p.from === "" || p.from <= date) cur = p;
  return cur;
}

/** What's wrong with a set of bands, or undefined when they're usable: at least two, every
 *  rate a number at or above 0 and one above 0, every top above 0 and above the one before,
 *  and only the last band open-ended. */
export function bandsError(bands: readonly InterestBand[]): string | undefined {
  if (!Array.isArray(bands) || bands.length < 2) return "Add at least two bands, or use one rate.";
  let prev = 0;
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    const last = i === bands.length - 1;
    if (!b || typeof b.ratePct !== "number" || !Number.isFinite(b.ratePct) || b.ratePct < 0) {
      return `Band ${i + 1}: enter a rate of 0% or more.`;
    }
    if (last) {
      if (b.upTo !== undefined) return "Leave the last band's top empty: it covers everything above.";
    } else {
      if (typeof b.upTo !== "number" || !Number.isFinite(b.upTo) || b.upTo <= 0) {
        return `Band ${i + 1}: enter the balance it goes up to.`;
      }
      if (b.upTo <= prev) return `Band ${i + 1}: its top must be above the band before it.`;
      prev = b.upTo;
    }
  }
  if (!bands.some((b) => b.ratePct > 0)) return "At least one band needs a rate above 0%.";
  return undefined;
}

/** Form rows (text) to bands, or an error. Blank rows are ignored, except the last: it is the
 *  open-ended band, so a blank one is a band with no rate yet. */
export function parseBands(rows: readonly { upTo: string; ratePct: string }[]): { bands?: InterestBand[]; error?: string } {
  const used = rows.filter((r, i) => i === rows.length - 1 || r.upTo.trim() !== "" || r.ratePct.trim() !== "");
  const bands: InterestBand[] = used.map((r, i) => {
    const upTo = r.upTo.trim() === "" ? undefined : (readNumber(r.upTo) ?? NaN);
    const ratePct = readNumber(r.ratePct) ?? NaN;
    return i === used.length - 1 && upTo === undefined ? { ratePct } : { upTo: upTo ?? NaN, ratePct };
  });
  const error = bandsError(bands);
  return error ? { error } : { bands };
}

/** The `ratePct` saved with a set of bands, for older copies of the app: the effective rate
 *  on `balance` (rounded to 2 decimals), or the highest band rate when that is 0 (an empty
 *  account, or one inside a 0% band), so an older copy doesn't read it as "no interest". */
export function bandsSaveRate(bands: readonly InterestBand[], method: InterestTierMethod, balance: number): number {
  const eff = Math.round(effectiveRatePct(balance, { from: "", ratePct: 0, bands, tierMethod: method }) * 100) / 100;
  return eff > 0 ? eff : Math.max(...bands.map((b) => b.ratePct));
}

const sameBands = (a?: readonly InterestBand[], b?: readonly InterestBand[]): boolean =>
  (a?.length ?? 0) === (b?.length ?? 0) &&
  (a ?? []).every((x, i) => x.upTo === b![i].upTo && x.ratePct === b![i].ratePct);

/** Whether two settings pay the same interest (the stored effective rate of bands is
 *  ignored: it depends on the balance on the day they were saved). */
export function sameSetting(a: InterestSetting, b: InterestSetting): boolean {
  const aBands = a.bands && a.bands.length > 0;
  const bBands = b.bands && b.bands.length > 0;
  if (aBands !== bBands) return false;
  if (!aBands) return a.ratePct === b.ratePct;
  return sameBands(a.bands, b.bands) && (a.tierMethod ?? "parts") === (b.tierMethod ?? "parts");
}

/** How a changed setting is recorded: a new rate from a date (past entries keep theirs), or
 *  a correction of the current entry in place (a typo; it keeps its date). */
export type RateChange = { kind: "new"; from: string } | { kind: "correct" };

/** What's wrong with the date of a new rate, or undefined. It must be a real date after the
 *  current entry's start (the same day would be a correction). */
export function changeDateError(prev: readonly InterestPeriod[], from: string): string | undefined {
  if (!validDate(from)) return "Enter the date the new rate starts.";
  const last = prev[prev.length - 1];
  if (last && last.from !== "" && from <= last.from) {
    return `The current rate started on ${last.from.split("-").reverse().join("/")}. Pick a later date, or choose "Correct the current rate".`;
  }
  return undefined;
}

/** What the form saves: the history (undefined when it says no more than `interest` does:
 *  one plain rate, which the first entry applies to all dates anyway) and the `interest.ratePct` to go with it, which always
 *  equals the last entry's. `prev` is what the form started from (`storedSchedule`, minus
 *  any entries the user removed), `next` the setting it now holds, its `ratePct` already
 *  decided (the rate, or `bandsSaveRate`). An unchanged setting keeps its stored entry as it
 *  is, so saving a rename doesn't rewrite the rate an older copy sees. */
export function nextInterestHistory(
  prev: readonly InterestPeriod[] | undefined,
  next: InterestSetting,
  change: RateChange,
): { history: InterestPeriod[] | undefined; ratePct: number } {
  const entry = (from: string): InterestPeriod =>
    next.bands && next.bands.length > 0
      ? { from, ratePct: next.ratePct, bands: next.bands.map((b) => ({ ...b })), tierMethod: next.tierMethod ?? "parts" }
      : { from, ratePct: next.ratePct };
  let out: InterestPeriod[];
  if (!prev || prev.length === 0) out = [entry("")];
  else {
    const last = prev[prev.length - 1];
    const keep = prev.slice(0, -1);
    if (sameSetting(last, next)) out = [...prev];
    else if (change.kind === "correct" || change.from === last.from) out = [...keep, entry(last.from)];
    else out = [...prev, entry(change.from)];
  }
  const ratePct = out[out.length - 1].ratePct;
  const history = out.length === 1 && !out[0].bands ? undefined : out;
  return { history, ratePct };
}
