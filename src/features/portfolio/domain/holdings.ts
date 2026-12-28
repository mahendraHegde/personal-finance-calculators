// Pure holding analytics: current value, data-quality classification, the
// cashflow vector, and XIRR. All derived from the event log — so adding missing
// events later (a back-dated dividend, an imported CAS) just recomputes; no
// rework. XIRR here is in the holding's native currency; base-currency XIRR
// (per-date FX) is a later enhancement.

import type { Cashflow } from "../../../lib/money/xirr";
import { yearlyReturn } from "../../../lib/money/xirr";
import { tryConvert } from "../../../lib/money/currency";
import type { CurrencyCode, FxTable } from "../../../lib/money/currency";
import { compoundValue } from "../../../lib/money/interest";
import { editTime } from "../../../lib/sync/merge";
import { daysBetweenIso } from "../../../lib/util/date";
import { readNumber } from "../../../lib/util/number";
import type { AssetClass, DataQuality, FdTerms, Holding, HoldingEvent, ID } from "../model/types";
import { isAutoMark, isKeptMark, isPricedMark, isWalletMark, WALLET_HOLDING_PREFIX } from "./marks";

/** The id prefix of a deposit's worked-out value (`fdAccrualValuation`), made on every read. */
export const FD_ACCRUAL_PREFIX = "fd-accrual:";

function byDate(a: HoldingEvent, b: HoldingEvent): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

/** Money amount for a buy/sell/opening event (units×price preferred). */
export function grossAmount(e: HoldingEvent): number {
  if (e.units !== undefined && e.price !== undefined) return e.units * e.price;
  return e.amount ?? 0;
}

/** Pick the governing valuation: latest by `date`, and for the same date the
 *  most-recently-recorded one (by `createdAt`, then `id`) — so re-entering
 *  today's value corrects it instead of the first entry sticking forever. */
/** True if event `a` was recorded AFTER `b`: later `date`, then (same date)
 *  later `createdAt`, then of two values the one edited last (two devices can leave two copies of
 *  one, corrected in one of them), then higher `id`. The createdAt tiebreak is what makes
 *  SAME-DAY ordering correct — e.g. a sell entered at 11:00 is "after" a
 *  valuation entered at 10:00 on the same calendar date. */
function isAfter(a: HoldingEvent, b: HoldingEvent): boolean {
  if (a.date !== b.date) return a.date > b.date;
  const ac = a.createdAt ?? "";
  const bc = b.createdAt ?? "";
  if (ac !== bc) return ac > bc;
  if (a.type === "valuation" && b.type === "valuation") {
    const [ae, be] = [a, b].map((e) => (typedAt(e) === e.editedAt ? editTime(e) : Date.parse(typedAt(e) ?? "")) || 0) as [number, number];
    if (ae !== be) return ae > be;
  }
  return a.id > b.id;
}

/** A holding's events for its history list, newest first or oldest first. Same-day events keep
 *  the order they were recorded in (the same order that picks the governing valuation above), so
 *  the list reads the way the figures are worked out. */
export function eventsInOrder(events: readonly HoldingEvent[], newestFirst: boolean): HoldingEvent[] {
  const later = (a: HoldingEvent, b: HoldingEvent): number => (isAfter(a, b) ? 1 : isAfter(b, a) ? -1 : 0);
  return [...events].sort((a, b) => (newestFirst ? later(b, a) : later(a, b)));
}

/** The value that governs a holding: the latest by date, then by when it was recorded. A deposit's
 *  worked-out value goes before every other of its day: it is made from them. */
export function latestValuation(events: readonly HoldingEvent[]): HoldingEvent | undefined {
  let latest: HoldingEvent | undefined;
  for (const e of events) {
    if (e.type !== "valuation") continue;
    if (!latest || (e.date === latest.date && isWorkedOut(e) !== isWorkedOut(latest) ? isWorkedOut(e) : isAfter(e, latest))) latest = e;
  }
  return latest;
}

/** A deposit's value as worked out on reading (`fdAccrualValuation`), not a stored one. */
export const isWorkedOut = (e: Pick<HoldingEvent, "id">): boolean => e.id.startsWith(FD_ACCRUAL_PREFIX);

/**
 * Current market value = the latest `valuation` amount — but only if it isn't
 * stale. If any buy/sell/opening/adjustment was recorded AFTER the latest
 * valuation (including LATER THE SAME DAY, via createdAt), that valuation no
 * longer reflects the position (you sold out, say), so we return null rather than
 * a misleading figure. A dividend, rent or interest payment changes nothing about
 * what is held, so the value goes on counting (BUG-131).
 *
 * A trade dated before the value but recorded after it (BUG-22) changes the units the value was
 * worked out from. A live-price value carries its price per unit, so it is the units held now
 * times that price, when every unit is recorded and some are held. Otherwise (and for a value
 * entered by hand on a holding tracked in units, which can't be worked out again) a buy or sale
 * recorded after it, with or without units, leaves the holding needing a value: the saved amount
 * no longer matches it (`overtakenBy` names that record for the screens). An opening recorded
 * after a value entered by hand leaves it: see `lateTrade`. A live price with no trade left at all is
 * the price of nothing (`priceOfNothing`, BUG-160).
 *
 * A wallet holding is the exception (BUG-35): its value is what the wallet held when it was read,
 * and the buys and sales typed there only record what was paid. So a record added after the
 * reading leaves the reading, as an old one (`overtakenReading`), until the wallet is read again.
 */
export function currentHoldingValue(events: HoldingEvent[]): number | null {
  // A fully-closed position (units netted to 0 after a sell) holds NOTHING, so its
  // current value is null regardless of any stray valuation dated after the
  // sell-out — otherwise that figure would double-count (a phantom liquidation on
  // top of the realized sale) and inflate net worth. The realized return still
  // comes from holdingPnl's closed branch.
  if (isClosed(events)) return null;
  const v = latestValuation(events);
  if (!v || v.amount === undefined || priceOfNothing(events, v)) return null;
  if (overtaking(events, v)) return isWalletValued(events) ? v.amount : null;
  if (isPricedMark(v) && unitsPriceIt(events)) return netUnits(events)! * v.price;
  return v.amount;
}

/** Is `v`, the holding's latest value, a refresh's price with nothing left to price? Such a value was
 *  worked out from units, and every entry they came from was taken out since (BUG-160): what was saved
 *  with it is what those units were worth. A value typed by hand on a holding without a buy stays. */
export const priceOfNothing = (events: readonly HoldingEvent[], v: HoldingEvent): boolean =>
  isPricedMark(v) && events.every((e) => e.type === "valuation" || e.type === "dividend");

/** The record that overtook value `v`, the holding's latest, if any: one dated after it (or the same
 *  day and recorded later), or a trade it can't account for (`lateTrade`). A payment received does so
 *  only for a wallet's reading (`overtakenReading`): the money may have left the wallet. */
const overtaking = (events: readonly HoldingEvent[], v: HoldingEvent): HoldingEvent | undefined => {
  let wallet: boolean | undefined; // asked once, and only when a payment is newer than the value
  return events.find((e) => e.type !== "valuation" && invalidatesValuation(e, v) && (e.type !== "dividend" || (wallet ??= isWalletValued(events)))) ?? lateTrade(events, v);
};

/** A payment recorded after the holding's latest value. The value goes on counting (BUG-131), but the
 *  money may still be in it, so it isn't good enough to pay the holding out by (`autoPayoutState`). */
export const paidSinceValue = (events: readonly HoldingEvent[]): boolean => {
  const v = latestValuation(events);
  return v !== undefined && events.some((e) => e.type === "dividend" && invalidatesValuation(e, v));
};

/** Are these the records of a holding whose value is read from a wallet? By the values the wallet
 *  refresh wrote, or by the id it gave the holding (its only value may have been edited by hand). */
export const isWalletValued = (events: readonly HoldingEvent[]): boolean =>
  events.some((e) => isWalletMark(e) || String(e.holdingId).startsWith(WALLET_HOLDING_PREFIX));

/** A wallet holding's reading that still counts though a record was added after it (BUG-35), and that
 *  record: the value is from before it. It stays in net worth, and out of the returns, which would
 *  set a new buy's cost against a value that may not have it yet. A value the owner kept
 *  (`isKeptMark`) was read before it was kept, so the reading before it decides. With `day`, only
 *  when a value written for that day would put it right: no reading is newer than a record dated
 *  after it. */
export function overtakenReading(events: readonly HoldingEvent[], day?: string): { value: HoldingEvent; record: HoldingEvent } | undefined {
  if (!isWalletValued(events) || isClosed(events)) return undefined;
  const value = latestValuation(events.filter((e) => !isKeptMark(e)));
  if (!value || value.amount === undefined) return undefined;
  const record = overtaking(day === undefined ? events : events.filter((e) => e.type === "valuation" || e.date <= day), value);
  return record && { value, record };
}

/** Every unit recorded, and some held: a refresh's price times them is the value. */
export const unitsPriceIt = (events: readonly HoldingEvent[]): boolean => {
  const units = netUnits(events);
  return units !== null && units > 0 && !unitsIncomplete(events);
};

/** The trade recorded after value `v` that the value can't account for (BUG-22): a buy, sale or
 *  opening for a refresh's price when the units can't price it, and a buy or sale for a value
 *  entered by hand on a holding tracked in units. Not an opening for a value entered by hand:
 *  that isn't a trade but what was held all along, and correcting its cost, date or quantity
 *  saves it anew, while the value typed was already the whole holding's. A refresh's wallet value
 *  and a deposit's worked-out value (rebuilt from its deposits on every read) are never overtaken
 *  this way. */
function lateTrade(events: readonly HoldingEvent[], v: HoldingEvent): HoldingEvent | undefined {
  const priced = isPricedMark(v);
  if (priced) {
    if (unitsPriceIt(events)) return undefined;
  } else if (isAutoMark(v) || isWorkedOut(v) || netUnits(events) === null) return undefined;
  let found: HoldingEvent | undefined;
  for (const e of events) {
    if (!priced && e.type === "opening") continue;
    if (tradeRecordedAfter(e, v) && (!found || e.createdAt! > found.createdAt!)) found = e;
  }
  return found;
}

/** Why the holding shows no value though its latest value is dated on or after every record:
 *  the value and the record added after it, the latest one. That is a buy, sale, adjustment or
 *  opening dated the same day and recorded after it, or a trade dated before it
 *  that it can't account for (`lateTrade`, BUG-22). Undefined when the value shows, or is missing
 *  for another reason (sold out, no value, a deposit's worked-out value, a record dated after it,
 *  or one the same day whose order isn't known). The card and the detail say it, so the dash comes with its reason. */
export function overtakenBy(events: HoldingEvent[]): { value: HoldingEvent; trade: HoldingEvent } | undefined {
  if (isClosed(events)) return undefined;
  const v = latestValuation(events);
  // A deposit's worked-out value is only behind a record dated after today, and comes back by itself on
  // that day: "add a new value" would be wrong. A wallet holding's reading still counts then (`overtakenReading`).
  if (!v || v.amount === undefined || isWorkedOut(v) || isWalletValued(events)) return undefined;
  let sameDay: HoldingEvent | undefined;
  for (const e of events) {
    if (e.type === "valuation" || e.type === "dividend" || !invalidatesValuation(e, v)) continue;
    if (e.date !== v.date || e.createdAt === undefined || v.createdAt === undefined) return undefined;
    if (!sameDay || e.createdAt > sameDay.createdAt!) sameDay = e;
  }
  const late = isPricedMark(v) && unitsPriceIt(events) ? undefined : lateTrade(events, v);
  const trade = sameDay && (!late || sameDay.createdAt! > late.createdAt!) ? sameDay : late;
  return trade ? { value: v, trade } : undefined;
}

/** The edit time of an entry as the figures go by it: for a restored value the one it had in the backup, as
 *  noted next to the later one that it was given (`restoredValue`), until it is saved again. */
function typedAt(e: HoldingEvent): string | undefined {
  const [, at, before] = /^restored (\S+) ?(\S*)$/.exec(String((e as { author?: unknown }).author)) ?? [];
  return at !== undefined && at === e.editedAt ? before || undefined : e.editedAt;
}

/** `value`, which a restore writes with a later edit time than `was`, the same one in the backup. The merge on
 *  another device needs that time to start on it, and the figures need the one from the backup: with the later
 *  one the value would seem to know of a trade that was entered after it. So that one is noted (BUG-155).
 *  Versions before this one don't read the note, and take the value for one of the later time. */
export function restoredValue(value: HoldingEvent, was: HoldingEvent): HoldingEvent {
  if (typedAt(value) === typedAt(was)) return value;
  // Just after the time it has: that can be the one of a copy that says the same, without the note. No later, as
  // an edit made on another device after that copy counts for more.
  const editedAt = new Date(Date.parse(value.editedAt!) + 1).toISOString();
  return { ...value, editedAt, author: `restored ${editedAt} ${typedAt(was) ?? ""}`.trim() } as HoldingEvent;
}

/** When an entry was last saved, as far as it is known. */
export function lastSaved(e: HoldingEvent): string | undefined {
  const edited = typedAt(e);
  return edited !== undefined && edited > (e.createdAt ?? "") ? edited : e.createdAt;
}

/** A buy, sale or opening recorded after value `v` was last saved, whatever its date. Records
 *  without the times (older or imported data) keep the date rule alone. */
function tradeRecordedAfter(e: HoldingEvent, v: HoldingEvent): boolean {
  if (e.type !== "buy" && e.type !== "sell" && e.type !== "opening") return false;
  const saved = lastSaved(v);
  return e.createdAt !== undefined && saved !== undefined && e.createdAt > saved;
}

/**
 * Does activity event `a` make valuation `v` stale? Later `date`, or same date
 * with a later `createdAt`. On a same-date tie where we CAN'T establish order
 * (either side missing `createdAt`, e.g. legacy/imported data), we bias toward
 * stale — failing to an honest "—" rather than coin-flipping on random UUIDs
 * and possibly showing a fresh value for an already-sold position. (We don't use
 * `isAfter` here because its UUID tiebreak is fine for picking a winning
 * valuation but wrong for this safety decision.)
 *
 * A deposit's worked-out value is made from every deposit and typed value up to its day, whenever
 * those were typed, so only a later date can make it stale. Its time isn't one to compare with (BUG-24): `createdAt` is
 * in UTC and `date` is the owner's, so west of UTC a record typed in the evening is stamped the next
 * day.
 */
function invalidatesValuation(a: HoldingEvent, v: HoldingEvent): boolean {
  if (a.date !== v.date || isWorkedOut(v)) return a.date > v.date;
  if (a.createdAt !== undefined && v.createdAt !== undefined) return a.createdAt > v.createdAt;
  return true; // same date, can't order → conservatively stale
}

/** Net units held; null when units aren't tracked (amount-only events). An
 *  `opening` with units counts as an initial position (so onboarding a holding
 *  by quantity, or the "set quantity" reconciliation, makes it live-priceable);
 *  amount-only openings carry no units and stay untracked. */
export function netUnits(events: readonly HoldingEvent[]): number | null {
  let units = 0;
  let tracked = false;
  for (const e of events) {
    if (e.units === undefined) continue;
    if (e.type === "buy" || e.type === "opening") {
      units += e.units;
      tracked = true;
    } else if (e.type === "sell") {
      units -= e.units;
      tracked = true;
    }
  }
  if (!tracked) return null;
  // Snap float residue (e.g. 0.1 + 0.2 − 0.3 = 5.5e-17) to 0 so a fully-sold
  // FRACTIONAL position reads as closed — not a phantom dust holding that breaks
  // isClosed/XIRR and emits a near-zero auto-valuation. 1e-9 is far below any real
  // unit count (a BTC satoshi is 1e-8), so genuine tiny holdings are unaffected.
  return Math.abs(units) < 1e-9 ? 0 : units;
}

/** What a holding's openings come to together, for the window that makes one of them ("Set quantity
 *  held"). `units`: missing when one has none, as the others alone would then pass for all of it.
 *  `cost`: missing when none has one, fees left out; `costMissing`: when any hasn't. */
export function openingsTogether(openings: readonly HoldingEvent[]): { units?: number; cost?: number; costMissing: boolean; fee: number; date?: string } {
  const sum = (list: readonly number[]): number => (list.length === 1 ? list[0]! : Number(list.reduce((a, b) => a + b, 0).toPrecision(15)));
  const costs = openings.filter((e) => e.amount !== undefined || (e.units !== undefined && e.price !== undefined)).map(grossAmount);
  return {
    units: openings.length > 0 && openings.every((e) => e.units !== undefined) ? sum(openings.map((e) => e.units!)) : undefined,
    cost: costs.length > 0 ? sum(costs) : undefined,
    costMissing: costs.length < openings.length,
    fee: sum(openings.map((e) => e.fee ?? 0)),
    date: openings.map((e) => e.date).sort()[0],
  };
}

/** True when part of a unit-tracked position has no quantity: an opening, buy or sale that
 *  carries an amount but no units, next to events that do carry units. `netUnits` then counts
 *  only the units it can see, so units x price would value the holding as if the rest didn't
 *  exist, or as if nothing was sold (BUG-07). Live pricing skips such a holding until its
 *  quantity is set. */
export function unitsIncomplete(events: readonly HoldingEvent[]): boolean {
  if (netUnits(events) === null) return false;
  return events.some((e) => (isDepositEvent(e) || e.type === "sell") && e.units === undefined && (e.amount ?? 0) > 0);
}

/** A position is "closed" (fully realized) when units net to zero after a sell, or when
 *  a sale that ends it (`closes`: a settled fixed deposit, or the owner said it was
 *  everything) is on record with no deposit after it. Its return is then knowable from realized cashflows without a current value. */
export function isClosed(events: readonly HoldingEvent[]): boolean {
  if (!events.some((e) => e.type === "sell")) return false;
  if (netUnits(events) === 0) return true;
  return closingSale(events) !== undefined;
}

/** A holding still held: not settled or archived, and not sold out or ended by a closing sale
 *  (`isClosed`). The Investments tab's open list, and the investments an account's summary values. */
export function isHeld(holding: Pick<Holding, "archived">, events: readonly HoldingEvent[]): boolean {
  return !holding.archived && !isClosed(events);
}

/** The sale that ended an amount-only position (a settled deposit, a flat sold): the latest sale marked
 *  `closes`, provided no money went back in after it. Undefined when there is none. */
export function closingSale(events: readonly HoldingEvent[]): HoldingEvent | undefined {
  let last: HoldingEvent | undefined;
  for (const e of events) if (e.type === "sell" && e.closes && (!last || isAfter(e, last))) last = e;
  if (!last) return undefined;
  const reopened = events.some((e) => isDepositEvent(e) && isAfter(e, last));
  return reopened ? undefined : last;
}

/** What a corrected sale keeps from the sale it replaces: a settled deposit's closing sale
 *  stays one (it still ends the position and still names the entry the money arrived as).
 *  Nothing when either side isn't a sale. */
export function keptSaleFields(
  initial: HoldingEvent | null | undefined,
  nextType: HoldingEvent["type"],
): Pick<HoldingEvent, "closes" | "txnId" | "received" | "cashElsewhere" | "note"> {
  if (initial?.type !== "sell" || nextType !== "sell") return {};
  return { closes: initial.closes, txnId: initial.txnId, received: initial.received, cashElsewhere: initial.cashElsewhere, note: initial.note };
}

/** The latest sale of an amount-only position that nothing marks as the one that ended it:
 *  no `closes` on it, no closing sale anywhere, and no money put back in after it. That is a
 *  settled deposit's closing sale after an older copy of the app edited it (its form drops
 *  `closes`). Undefined otherwise. */
export function unmarkedSale(events: readonly HoldingEvent[]): HoldingEvent | undefined {
  if (closingSale(events)) return undefined;
  let last: HoldingEvent | undefined;
  for (const e of events) if (e.type === "sell" && (!last || isAfter(e, last))) last = e;
  if (!last || last.closes) return undefined;
  return events.some((e) => isDepositEvent(e) && isAfter(e, last)) ? undefined : last;
}

/** Does a holding count in the return figures? Every holding still held does. A settled
 *  (archived) fixed deposit counts once its closing sale is on record: its gain is real and
 *  stays in the returns. Without that sale its money left with no exit event, and its accrual
 *  would read as a value it no longer has, so it stays out. Any other archived holding (a
 *  wallet holding no longer tracked) stays out, as before. */
export function countsInReturns(h: Pick<Holding, "archived" | "fd">, events: readonly HoldingEvent[]): boolean {
  return !h.archived || (h.fd !== undefined && isClosed(events));
}

/** For each account entry a settled deposit's money arrived as in ANOTHER currency: that
 *  money in the deposit's own currency (what arrived divided by the rate the sale recorded;
 *  for a renewal that is only the rest, not the whole payout), and what arrived. Total return
 *  converts the entry as minus the first while the entry still says what the sale recorded,
 *  so the credit cancels its part of the sale exactly on the day, whatever rate the returns
 *  use for that day. Keyed by the entry's id. */
export function settlementCredits(
  holdings: readonly Holding[],
  eventsByHolding: ReadonlyMap<string, readonly HoldingEvent[]>,
): Map<ID, SettlementCredit> {
  const out = new Map<ID, SettlementCredit>();
  for (const h of holdings) {
    if (!h.fd) continue;
    const sale = closingSale(eventsByHolding.get(h.id) ?? []);
    const r = sale?.received;
    if (!sale?.txnId || !r || !(r.rate > 0) || !Number.isFinite(r.amount) || r.currency === h.currency) continue;
    out.set(sale.txnId, { amount: r.amount / r.rate, currency: h.currency, received: { amount: r.amount, currency: r.currency } });
  }
  return out;
}

/** A settled deposit's money as it arrived in another currency (see `settlementCredits`). */
export interface SettlementCredit {
  /** What arrived, in the deposit's currency. */
  amount: number;
  currency: CurrencyCode;
  /** What the sale recorded as arriving in the account, in the account's currency. */
  received: { amount: number; currency: CurrencyCode };
}

/** A real calendar date in yyyy-mm-dd form: right shape AND survives a round-trip, so
 *  out-of-range parts that Date.UTC would silently roll over ("2027-13-45" → 2028-02-14,
 *  "2027-02-31" → Mar) are rejected rather than accepted as a different day. */
export function isValidIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export interface FdMaturity {
  /** ISO maturity date. */
  date: string;
  /** Whole days from `asOf` to maturity (negative once past). */
  daysUntil: number;
  /** True once maturity has arrived/passed (value has frozen). */
  matured: boolean;
}

/** Matured, or maturing within `soonDays`: the one rule behind the amber card note
 *  and the Dashboard list, so the two can't disagree about which FDs need action. */
export function isFdDueSoon(m: FdMaturity, soonDays: number): boolean {
  return m.daysUntil <= soonDays;
}

/** An event that puts principal INTO a deposit (the opening lump sum or a top-up). */
export function isDepositEvent(e: HoldingEvent): boolean {
  return e.type === "opening" || e.type === "buy";
}

/** ISO date of a holding's latest deposit, or "" when none is recorded. */
export function lastDepositDate(events: readonly HoldingEvent[]): string {
  let last = "";
  for (const e of events) if (isDepositEvent(e) && e.date > last) last = e.date;
  return last;
}

/** ISO date of a holding's earliest deposit, or "" when none is recorded. */
export function firstDepositDate(events: readonly HoldingEvent[]): string {
  let first = "";
  for (const e of events) if (isDepositEvent(e) && (!first || e.date < first)) first = e.date;
  return first;
}

/** The classes whose holdings can have a maturity date of their own (bonds, treasury bills,
 *  gold bonds, anything filed as other). The holding form offers the date only for these. */
export function takesMaturityDate(assetClass: AssetClass): boolean {
  return assetClass === "debt" || assetClass === "gold" || assetClass === "other";
}

/** The date a holding matures on: a fixed deposit's from its terms, any other holding's (a bond
 *  or treasury bill) from its own `maturityDate`. A fixed deposit never reads the second one, and
 *  neither does a class that doesn't take one (a date an older copy of the app kept through a
 *  change of class, say). */
export function holdingMaturityDate(h: Holding): string | undefined {
  if (h.fd) return h.fd.maturityDate;
  return takesMaturityDate(h.assetClass) ? h.maturityDate : undefined;
}

/** Whether the holding form offers a maturity date of the holding's own: a class that matures,
 *  but not a deposit (its date is in its terms) and not a wallet holding. */
export function offersMaturityDate(assetClass: AssetClass, isFd: boolean, onchain: boolean): boolean {
  return !onchain && !isFd && takesMaturityDate(assetClass);
}

/** The maturity date the holding form saves: the one typed, where the form offers one. Where it
 *  doesn't (the holding became a deposit, or a class that doesn't mature), none, so the old one
 *  goes. */
export function maturityDateToSave(assetClass: AssetClass, isFd: boolean, onchain: boolean, typed: string): string | undefined {
  return offersMaturityDate(assetClass, isFd, onchain) && typed !== "" ? typed : undefined;
}

/** The "Pay it into this account at maturity" setting the holding form saves
 *  (`Holding.autoPayout`). Only where the form offers it (`shown`: a cash link and a valid
 *  maturity date, on a holding that isn't settled) and it is ticked; a deposit pays its value on
 *  that day, so it keeps no amount; anything else keeps the amount typed, when it is above 0.
 *  Undefined otherwise, so the setting goes. */
export function autoPayoutToSave(shown: boolean, on: boolean, isFd: boolean, amount: number | null): Holding["autoPayout"] {
  if (!shown || !on) return undefined;
  if (isFd) return {};
  return amount !== null && Number.isFinite(amount) && amount > 0 ? { amount } : undefined;
}

/** Whether a holding's maturity is still to be dealt with: not settled, not sold out, and for a
 *  bond or bill (not a deposit, which is settled) no sale on record on or after its maturity
 *  date, which is how its payout is recorded. Only a sale counts: a coupon recorded as a
 *  dividend, or a valuation, on or after that day doesn't. One tracked by amount (entered
 *  without a quantity) is sold out only when the owner says that a sale was everything
 *  (`closes`). */
export function maturityOpen(h: Holding, events: readonly HoldingEvent[]): boolean {
  if (h.archived || isClosed(events)) return false;
  if (h.fd) return true;
  const date = holdingMaturityDate(h);
  return !date || !events.some((e) => e.type === "sell" && e.date >= date);
}

/** Maturity info for a holding with a maturity date (a fixed deposit, or a bond or bill given
 *  one), or null when it has none. Pure + `asOf`-driven so it's testable and the card + the
 *  Dashboard "maturing soon" banner share identical logic. */
export function fdMaturityInfo(h: Holding, asOf: string): FdMaturity | null {
  const date = holdingMaturityDate(h);
  // Reject anything that isn't a real yyyy-mm-dd date — a malformed value (from a
  // hand-edited/synced snapshot) would otherwise roll over via Date.UTC ("2027-13-45")
  // or go NaN, quietly misleading the banner/card.
  if (!date || !isValidIsoDate(date)) return null;
  const daysUntil = daysBetweenIso(asOf, date);
  return { date, daysUntil, matured: daysUntil <= 0 };
}

/** Active holdings that need attention, for the Dashboard: `due` = matured or maturing
 *  within `soonDays` (most overdue first, then soonest), FDs and any other holding with a
 *  maturity date, and `missingMaturity` = FDs with no usable maturity date, which can never
 *  show up in `due` and so need one added (for other holdings a date is optional). "Active" =
 *  `maturityOpen`: not settled, not sold out, and a bond's payout not yet recorded as a sale.
 *  `eventsFor` is only called for holdings that
 *  are due or are FDs without a date, so a caller can pass a cheap per-holding filter. */
export function fdMaturityWatch(
  holdings: Holding[],
  eventsFor: (holdingId: string) => HoldingEvent[],
  asOf: string,
  soonDays: number,
): { due: Array<{ holding: Holding; info: FdMaturity }>; missingMaturity: Holding[] } {
  const due: Array<{ holding: Holding; info: FdMaturity }> = [];
  const missingMaturity: Holding[] = [];
  for (const h of holdings) {
    if (h.archived) continue;
    const info = fdMaturityInfo(h, asOf);
    if (!h.fd && !info) continue; // a date is optional outside FDs: nothing to watch
    if (info && !isFdDueSoon(info, soonDays)) continue; // not due: skip the event scan
    if (!maturityOpen(h, eventsFor(h.id))) continue;
    if (!info) missingMaturity.push(h);
    else due.push({ holding: h, info });
  }
  due.sort((a, b) => a.info.daysUntil - b.info.daysUntil || a.holding.name.localeCompare(b.holding.name));
  missingMaturity.sort((a, b) => a.name.localeCompare(b.name));
  return { due, missingMaturity };
}

/** What the Add/Edit holding form collected for a fixed deposit. `startDate` is
 *  the deposit date: typed in for a new FD, or the earliest recorded deposit when
 *  editing (may be "" if none). Numbers are null when the field is empty/invalid. */
export interface FdFormInput {
  isNew: boolean;
  principal: number | null;
  startDate: string;
  ratePct: number | null;
  /** Raw tenure text ("" when the maturity date was typed directly instead). */
  tenure: string;
  maturityDate: string;
  today: string;
  /** When editing: the FD's terms as stored. A range/order check on a value the user
   *  didn't touch is skipped, so legacy data (e.g. a maturity on or before the first
   *  deposit, from the old form's today-dated default) can't block a rename. */
  stored?: { ratePct: number; maturityDate?: string };
}
export type FdFormErrors = Partial<Record<"principal" | "startDate" | "ratePct" | "tenure" | "maturityDate", string>>;

/** Field-level problems that would leave an FD un-valued or un-tracked, so the form
 *  can block Save and say why instead of quietly saving a holding that shows "—" (no
 *  principal), accrues nothing (deposit dated today by default), or never reaches
 *  the Dashboard maturity list (no maturity date). Empty object = OK to save. */
export function validateFdInput(i: FdFormInput): FdFormErrors {
  const errors: FdFormErrors = {};
  if (i.ratePct === null || !(i.ratePct > 0)) errors.ratePct = "Enter the interest rate, e.g. 7.1";
  else if (i.ratePct > 100 && i.ratePct !== i.stored?.ratePct) errors.ratePct = "Rate is a yearly percentage; over 100 looks like a typo";
  if (i.isNew) {
    if (i.principal === null || !(i.principal > 0)) errors.principal = "Enter the amount you deposited";
    if (!i.startDate || !isValidIsoDate(i.startDate)) errors.startDate = "Enter the deposit date (dd/mm/yyyy)";
    else if (i.startDate > i.today) errors.startDate = "The deposit date can't be in the future";
    if (!i.maturityDate)
      errors.maturityDate =
        i.tenure.trim() !== "" && !i.startDate
          ? "Enter the deposit date so the tenure can be counted"
          : "Enter a tenure or maturity date so you're reminded when it matures";
  }
  if (i.tenure.trim() !== "") {
    const n = readNumber(i.tenure);
    if (n === null || !Number.isInteger(n) || n <= 0) errors.tenure = "Use a whole number, e.g. 12 months or 444 days";
    else if (i.startDate && !i.maturityDate) errors.tenure = "That tenure runs past the year 9999";
  }
  if (i.maturityDate && i.maturityDate !== i.stored?.maturityDate) {
    if (!isValidIsoDate(i.maturityDate)) errors.maturityDate = "Enter a valid maturity date (dd/mm/yyyy)";
    else if (i.startDate && isValidIsoDate(i.startDate) && i.maturityDate <= i.startDate)
      errors.maturityDate = "Maturity must be after the deposit date";
  }
  return errors;
}

// --- Fixed-deposit auto-accrual -------------------------------------------
// An FD's value is DETERMINISTIC (principal + rate + compounding + time), so
// instead of manual valuations we compute it. Modelled as a synthetic `valuation`
// event at `asOf` injected via withFdAccrual(), so the whole value/pnl/xirr
// pipeline (which keys off valuation events) works unchanged. A manual valuation
// RE-BASES the accrual (compounding continues from the reconciled amount/date), so
// it naturally overrides the estimate.

/** Accrued value of a fixed deposit: `principal` grown from `startDate` to `asOf`
 *  (capped at `maturityDate`) at annual `terms.ratePct`, with the given
 *  compounding. Thin wrapper over the shared `compoundValue` — the same closed-form
 *  math that also backs savings-account interest (see lib/money/interest). */
export function fdValue(principal: number, terms: FdTerms, startDate: string, asOf: string): number {
  return compoundValue(principal, terms.ratePct, terms.compounding, startDate, asOf, terms.maturityDate);
}

/** A deposit made after a typed value, so the value can't include it (see fdAccrualValuation). */
function depositAfterValue(deposit: HoldingEvent, value: HoldingEvent): boolean {
  if (deposit.date !== value.date) return deposit.date > value.date;
  return deposit.createdAt !== undefined && value.createdAt !== undefined && deposit.createdAt > value.createdAt;
}

/** For an FD holding, a synthetic `valuation` at `asOf` equal to its accrued value.
 *  Base = the latest MANUAL valuation `{date, amount}` if one exists (so a
 *  reconcile re-bases the accrual) plus each deposit made after it, else each
 *  deposit `{date, amount}` from its own date.
 *  Null when the holding isn't an FD or has no known principal to accrue from. */
export function fdAccrualValuation(
  holding: Holding,
  events: HoldingEvent[],
  asOf: string,
): HoldingEvent | null {
  if (!holding.fd) return null;
  // Auto-accrual models a CUMULATIVE FD: interest reinvested (compounding), principal
  // untouched. A PAYOUT FD (interest paid out) doesn't compound, and any
  // withdrawal/payout would be double-counted — accrued on the gross principal AND
  // counted as income — overstating value/gain/XIRR. So don't auto-accrue when the
  // holding pays income out, or has any sell/dividend event; the value then falls back
  // to a manual valuation (or "needs valuation"), which is honest rather than silently
  // wrong. (Payout FDs are a deferred feature; a clean cumulative FD has none of these.)
  if (holding.incomeMode !== "accumulating") return null;
  if (events.some((e) => e.type === "sell" || e.type === "dividend")) return null;
  const manual = latestValuation(events);
  if (manual && priceOfNothing(events, manual)) return null; // an investment with a live price, made a deposit later
  let amount: number;
  if (manual && manual.amount !== undefined) {
    // Re-base from the reconciled figure (this is how a manual valuation overrides), and add
    // every deposit made after it, each grown from its own date: the typed value can't include
    // money put in later (BUG-08). A deposit the same day counts only when it was recorded
    // strictly later: a renewal writes its opening and value together, with one time stamp, and
    // that value already stands for the opening (the id order, a coin toss, mustn't decide).
    amount = fdValue(manual.amount, holding.fd, manual.date, asOf);
    for (const e of events) {
      if (isDepositEvent(e) && depositAfterValue(e, manual)) amount += fdValue(grossAmount(e), holding.fd, e.date, asOf);
    }
  } else {
    // Accrue each deposit from ITS OWN date, then sum — correct for a laddered /
    // topped-up FD (a single lump sum is just one term).
    let sum = 0;
    let any = false;
    for (const e of events) {
      if (isDepositEvent(e)) {
        sum += fdValue(grossAmount(e), holding.fd, e.date, asOf);
        any = true;
      }
    }
    if (!any) return null; // no principal to accrue from
    amount = sum;
  }
  if (!Number.isFinite(amount)) return null; // absurd principal(s) summed to Infinity → fall back
  return {
    id: `${FD_ACCRUAL_PREFIX}${holding.id}`,
    holdingId: holding.id,
    date: asOf,
    type: "valuation",
    amount,
    // The end of the day, for whatever lists records in order. No rule compares it: this value goes
    // before every other of its day (`latestValuation`), and no record of that day makes it stale
    // (`invalidatesValuation`).
    createdAt: `${asOf}T23:59:59.999Z`,
  };
}

/** Events augmented with the FD's accrued valuation at `asOf` (a no-op for a
 *  non-FD holding). Pass the result to currentHoldingValue / holdingPnl /
 *  holdingXirr so an FD auto-accrues at read time. */
export function withFdAccrual(holding: Holding, events: HoldingEvent[], asOf: string): HoldingEvent[] {
  const synth = fdAccrualValuation(holding, events, asOf);
  return synth ? [...events, synth] : events;
}

/** A fixed deposit's value on `date`, from the events recorded up to that day: what settling
 *  it that day pays out before any tax the bank holds back. Null when it can't be worked out
 *  (no principal, or a value it can't accrue and no valuation to fall back on). */
export function fdValueOn(holding: Holding, events: readonly HoldingEvent[], date: string): number | null {
  const upTo = events.filter((e) => e.date <= date);
  return currentHoldingValue(withFdAccrual(holding, upTo, date));
}

export function dataQuality(events: HoldingEvent[]): DataQuality {
  if (events.length === 0) return "value-only";
  // Open position with no current/fresh value → can't show value or return.
  if (currentHoldingValue(events) === null && !isClosed(events)) return "needs-valuation";
  // Real buy history dominates a legacy opening estimate.
  if (events.some((e) => e.type === "buy")) return "complete";
  if (events.some((e) => e.type === "opening")) return "cost-estimate";
  return "value-only";
}

/**
 * Build the dated cashflow vector for a holding.
 *   opening/buy  → outflow (negative)
 *   sell/dividend→ inflow  (positive)
 *   adjustment   → signed inflow (its amount sign)
 *   valuation    → not a flow; the latest one seeds the closing value
 * A final inflow equal to current value is appended at `asOf` to represent
 * liquidation: that's what makes XIRR a since-inception return. `asOf` is the day the
 * figure is for, not the day of the value: payments that came in after the value are
 * counted, so the time in which they came has to be as well (BUG-176).
 */
export function holdingCashflows(events: HoldingEvent[], opts: { asOf: string | number | Date }): Cashflow[] {
  const sorted = [...events].sort(byDate);
  const flows: Cashflow[] = [];

  for (const e of sorted) {
    switch (e.type) {
      case "opening":
        flows.push({ date: e.date, amount: -(grossAmount(e) + (e.fee ?? 0)) });
        break;
      case "buy":
        flows.push({ date: e.date, amount: -(grossAmount(e) + (e.fee ?? 0)) });
        break;
      case "sell":
        flows.push({ date: e.date, amount: grossAmount(e) - (e.fee ?? 0) });
        break;
      case "dividend":
        flows.push({ date: e.date, amount: e.amount ?? 0 });
        break;
      case "adjustment":
        flows.push({ date: e.date, amount: e.amount ?? 0 });
        break;
      case "valuation":
        break; // closing value handled below
    }
  }

  const value = currentHoldingValue(sorted);
  if (value !== null) flows.push({ date: opts.asOf, amount: value });
  return flows;
}

/**
 * Since-inception XIRR (native currency) up to `asOf`, or null when it can't be computed
 * HONESTLY. We only return a number when there's a real basis for one:
 *   - a current/fresh valuation exists (it becomes the closing inflow), OR
 *   - the position is fully closed (realized return from buy/sell cashflows).
 * For an open position with a STALE/missing valuation, or just an
 * opening+adjustment with no value, we return null instead of a confident wrong
 * number, as currentHoldingValue / holdingPnl already show a dash. The same for a
 * wallet reading from before a later record (`overtakenReading`). Null too when the
 * figure would say little (`yearlyReturn`: under 30 days, or above 1,000% a year).
 */
export function holdingXirr(events: HoldingEvent[], opts: { asOf: string | number | Date }): number | null {
  if ((currentHoldingValue(events) === null && !isClosed(events)) || overtakenReading(events)) return null;
  return yearlyReturn(holdingCashflows(events, opts));
}

/** Total invested (sum of outflows) and absolute gain vs current value. With `convert`, every
 *  figure is in another currency, each amount converted at its own date (`at`) and the current
 *  value at `asOf`: the return's home-currency figures, from this one classification. */
export function holdingPnl(
  events: HoldingEvent[],
  convert?: { at: (amount: number, date: string) => number; asOf: string },
): {
  invested: number;
  value: number | null;
  income: number;
  absoluteGain: number | null;
} {
  const at = convert?.at ?? ((amount: number) => amount);
  let invested = 0;
  let income = 0;
  for (const e of events) {
    if (e.type === "opening" || e.type === "buy") invested += at(grossAmount(e) + (e.fee ?? 0), e.date);
    else if (e.type === "sell") income += at(grossAmount(e) - (e.fee ?? 0), e.date);
    else if (e.type === "dividend") income += at(e.amount ?? 0, e.date);
    else if (e.type === "adjustment") income += at(e.amount ?? 0, e.date);
  }
  const nativeValue = currentHoldingValue(events);
  const value = nativeValue !== null && convert ? at(nativeValue, convert.asOf) : nativeValue;
  const closed = isClosed(events);
  // `invested === 0` means NO cost basis was recorded (e.g. a quantity set without
  // a cost) — the basis is UNKNOWN, not zero/free. Gain is then unknowable, so
  // report null rather than crediting the whole value/proceeds as "gain" — for an
  // OPEN position AND for a closed one (a sale of an unknown-basis lot can't have
  // a meaningful realized gain).
  const costKnown = invested > 0;
  let absoluteGain: number | null;
  // A wallet reading from before a later buy or sale still counts as the value, but the gain
  // would set the new record against it.
  if (value !== null) absoluteGain = costKnown && !overtakenReading(events) ? value + income - invested : null;
  else if (closed) absoluteGain = costKnown ? income - invested : null;
  else absoluteGain = null;
  return { invested, value, income, absoluteGain };
}

export interface PortfolioReturn {
  /** Money-weighted (XIRR) annualized return across ALL holdings combined, in the
   *  base currency; null when it can't be computed honestly. Includes dividends and
   *  FX moves; EXCLUDES cash/salary (only holdings contribute). */
  xirr: number | null;
  invested: number; // base, at each buy's own date
  value: number; // base — current market value of open positions
  absoluteGain: number | null; // base — incl. dividends + realized
  included: number; // holdings that contributed to the return
  total: number; // holdings with any events
  /** Included holdings whose home-currency figures used a fallback rate somewhere. */
  approximate: number;
}

/**
 * Portfolio-level money-weighted return: concatenate every eligible holding's
 * dated cashflows (opening/buy = outflow, sell/dividend = inflow, current value a
 * final inflow at `asOf`), each converted to `base` at ITS date's FX, then run one
 * XIRR. Only holdings with a computable per-holding return (real cost basis + a
 * fresh value or fully closed) contribute — a value-only / stale holding has no
 * honest return and is excluded (reported via `included`/`total`). A holding whose
 * currency lacks a rate at some cashflow date is skipped rather than folded in with
 * dropped flows (which would corrupt its contribution).
 */
/** The combined holding cashflows + base-currency aggregates that back
 *  `portfolioReturn` — extracted so the blended `totalReturn` (holdings + accounts)
 *  can reuse the exact same holding logic instead of duplicating it. `flows` are
 *  every eligible holding's dated cashflows converted to `base`. */
export interface HoldingReturnFlows {
  flows: Cashflow[];
  invested: number;
  value: number;
  gain: number;
  gainKnown: boolean;
  included: number;
  total: number;
  /** Included holdings with at least one cashflow converted at a FALLBACK rate (no real rate for
   *  its day), so the home-currency figures are approximate. 0 when `exact` isn't given. */
  approximate: number;
}

/** Was a `currency` amount on `date` converted at that day's real rate? See fx-history. */
export type RateExact = (date: string, currency: string) => boolean;

/** Does a return convert this amount at a PAST day's rate: another currency than `base`, not
 *  zero, dated before `asOf`? The one rule for which amounts need a past rate: the planner asks
 *  for exactly these (fx-history `holdingRatePoints`, `accountRatePoints`) and the "approx."
 *  count checks exactly these (`usedFallbackRate`). */
export function needsPastRate(x: { date: string | number | Date; amount: number; currency: string }, base: string, asOf: string): boolean {
  return x.currency !== base && x.amount !== 0 && String(x.date) < asOf;
}

/** Did any amount that needs a past rate get converted into `base` at a FALLBACK rate (no real
 *  rate for its day)? One rule for holdings and accounts alike. */
export function usedFallbackRate(
  amounts: readonly { date: string | number | Date; amount: number; currency: string }[],
  base: string,
  asOf: string,
  exact: RateExact,
): boolean {
  return amounts.some((x) => needsPastRate(x, base, asOf) && !(exact(String(x.date), x.currency) && exact(String(x.date), base)));
}

/** A holding counted in a return, with its native cashflows (in the holding's currency). */
export interface HoldingFlows {
  holding: Holding;
  /** Its events, an FD accrued to `asOf`. */
  events: HoldingEvent[];
  flows: Cashflow[];
}

/** What `holdingNativeFlows` returns: the holdings a return counts, and how many had events. */
export interface NativeHoldingFlows {
  included: HoldingFlows[];
  total: number;
  /** The ids counted in `total` (holdings with events). */
  withEvents: ReadonlySet<string>;
}

/** The holdings a return counts, each with the native cashflows it converts, and how many had
 *  events at all. The past-rate planner (fx-history `holdingRatePoints`) reads the same flows, so
 *  it asks for exactly the dates a return converts and none for a holding left out. */
export function holdingNativeFlows(
  holdings: readonly Holding[],
  eventsByHolding: ReadonlyMap<string, readonly HoldingEvent[]>,
  asOf: string,
): NativeHoldingFlows {
  const included: HoldingFlows[] = [];
  const withEvents = new Set<string>();
  for (const h of holdings) {
    const raw = eventsByHolding.get(h.id) ?? [];
    if (raw.length === 0) continue;
    // A settled holding with no closing sale on record is out of returns altogether (not
    // counted in `total` either): see `countsInReturns`.
    if (!countsInReturns(h, raw)) continue;
    // Accrue an FD to `asOf` so it contributes its computed value + return.
    const events = withFdAccrual(h, [...raw], asOf);
    withEvents.add(h.id);
    // Include a holding with a real cost basis AND a known end state (a fresh current
    // value, or fully closed). We deliberately DON'T gate on the standalone
    // per-holding XIRR being solvable: a holding bought today at today's price has a
    // 0-day span (its own IRR is null), yet it's valid and its money + flows belong
    // in the portfolio: the blended return shows once the combined series spans the
    // 30 days that `yearlyReturn` asks for. `invested > 0` excludes value-only holdings; the
    // value-or-closed check excludes stale open positions, and so does the last one: a wallet
    // reading from before a later record.
    if (!(holdingPnl(events).invested > 0 && (currentHoldingValue(events) !== null || isClosed(events)) && !overtakenReading(events))) continue;
    included.push({ holding: h, events, flows: holdingCashflows(events, { asOf }) });
  }
  return { included, total: withEvents.size, withEvents };
}

/** `holdingNativeFlows` for `holdings`, picked out of `all` instead of built again. `holdings`
 *  must be among the holdings `all` was built from (same events, same `asOf`): a filtered view of
 *  them, say. */
export function subsetNativeFlows(all: NativeHoldingFlows, holdings: readonly Holding[]): NativeHoldingFlows {
  const ids = new Set(holdings.map((h) => h.id));
  const withEvents = new Set([...all.withEvents].filter((id) => ids.has(id)));
  return { included: all.included.filter((x) => ids.has(x.holding.id)), total: withEvents.size, withEvents };
}

export function holdingReturnFlows(
  holdings: Holding[],
  eventsByHolding: Map<string, HoldingEvent[]>,
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
  asOf: string,
  exact?: RateExact,
  /** The same holdings' `holdingNativeFlows` (same events and `asOf`), when the caller already
   *  built them for the past-rate planner. Built here when omitted. */
  prebuilt?: NativeHoldingFlows,
): HoldingReturnFlows {
  const flows: Cashflow[] = [];
  let invested = 0;
  let value = 0;
  let gain = 0;
  let gainKnown = false;
  let included = 0;
  let approximate = 0;
  const native = prebuilt ?? holdingNativeFlows(holdings, eventsByHolding, asOf);

  for (const { holding: h, events, flows: nativeFlows } of native.included) {
    // Convert every flow at its own date; skip the WHOLE holding if any date lacks a
    // rate (partial flows would corrupt the IRR).
    const holdingFlows: Cashflow[] = [];
    let convertible = true;
    for (const cf of nativeFlows) {
      const b = tryConvert({ amount: cf.amount, currency: h.currency }, base, fxAt(String(cf.date)));
      if (b === null || !Number.isFinite(b)) {
        convertible = false;
        break;
      }
      holdingFlows.push({ date: cf.date, amount: b });
    }
    if (!convertible) continue;

    included++;
    for (const f of holdingFlows) flows.push(f); // not push(...): too many arguments for a long history (BUG-84)
    // Display aggregates over the SAME set, each amount converted at ITS OWN date like the
    // flows: invested is what the buys cost in the home currency when they were made, and the
    // gain therefore includes the currency's move. (Converting the native totals at today's
    // rate, as this used to, dropped the currency effect from both.) Every date already
    // converted above, so none of these can fail.
    const inBase = holdingPnl(events, {
      at: (amt, date) => tryConvert({ amount: amt, currency: h.currency }, base, fxAt(date)) ?? 0,
      asOf,
    });
    invested += inBase.invested;
    value += inBase.value ?? 0;
    if (inBase.absoluteGain !== null) {
      gain += inBase.absoluteGain;
      gainKnown = true;
    }
    if (exact && usedFallbackRate(holdingFlows.map((cf) => ({ ...cf, currency: h.currency })), base, asOf, exact)) approximate++;
  }

  return { flows, invested, value, gain, gainKnown, included, total: native.total, approximate };
}

export function portfolioReturn(
  holdings: Holding[],
  eventsByHolding: Map<string, HoldingEvent[]>,
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
  asOf: string,
  exact?: RateExact,
  prebuilt?: NativeHoldingFlows,
): PortfolioReturn {
  const r = holdingReturnFlows(holdings, eventsByHolding, base, fxAt, asOf, exact, prebuilt);
  return {
    xirr: yearlyReturn(r.flows),
    invested: r.invested,
    value: r.value,
    absoluteGain: r.gainKnown ? r.gain : null,
    included: r.included,
    total: r.total,
    approximate: r.approximate,
  };
}
