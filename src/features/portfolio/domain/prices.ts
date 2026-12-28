// Pure price → valuation logic. Given a per-holding price (already resolved into
// the holding's own currency by the caller), produce a `valuation` event worth
// `units held × price`. Holdings without tracked units can't be auto-priced and
// are reported as skipped (the UI surfaces why). No fetching/side effects here.

import type { Holding, HoldingEvent } from "../model/types";
import { roundCents } from "../../../lib/money/currency";
import { formatDate } from "../../../lib/util/format";
import { currentHoldingValue, isClosed, latestValuation, netUnits, overtakenReading, unitsIncomplete } from "./holdings";
import { AUTO_VALUATION_NOTE, autoValuationId, isAutoMark, isKeptMark, walletAnswerOf } from "./marks";

export { AUTO_VALUATION_NOTE, WALLET_VALUATION_NOTE, autoValuationId, isAutoMark } from "./marks";

/** Why a wallet refresh must not write a holding's value for `date`, or null when it may:
 *  "edited" when the user edited the refresh's own record for that day (into any kind of record),
 *  "entered" when they entered a value for that day by hand. `events` are the holding's. */
export function refreshBlockedOn(events: readonly HoldingEvent[], holdingId: string, date: string): "edited" | "entered" | null {
  const id = autoValuationId(holdingId, date);
  const own = events.find((e) => e.id === id);
  if (own && !isAutoMark(own)) return "edited";
  return events.some((e) => e.type === "valuation" && e.date === date && !isAutoMark(e)) ? "entered" : null;
}

/** Where a refresh on `day` writes a holding's value: the record and date. */
export interface RefreshSlot {
  id: string;
  date: string;
}

const ACTIVITY_LABEL: Readonly<Record<HoldingEvent["type"], string>> = {
  opening: "a starting position",
  buy: "a buy",
  sell: "a sale",
  dividend: "a dividend",
  valuation: "a value",
  adjustment: "an adjustment",
};

/** The reasons a refresh leaves today's own value alone: it was typed or edited by hand today, so
 *  it is as fresh as a refresh's and nothing needs putting right. */
export const EDITED_TODAY = "today's value was edited manually, not overwritten";
export const ENTERED_TODAY = "a value for today was entered by hand, not overwritten";
export const KEPT_TODAY: ReadonlySet<string> = new Set([EDITED_TODAY, ENTERED_TODAY]);
/** The refresh's own record for today, edited by hand, is never written over, but it no longer
 *  counts: something was recorded after it, so the holding shows no value until a new one is
 *  added. A failure, unlike KEPT_TODAY. Not on a wallet holding, whose value still counts. */
export const OVERTAKEN_TODAY = "today's value, edited by hand, no longer counts as something was recorded after it: add a new value";

/**
 * Where a refresh on `day` writes a holding's fresh value, or why it writes nothing (BUG-20, B11).
 * The value shown is the one with the latest date, so a value for `day` would be hidden by one
 * dated after it:
 * - a value for `day` entered by hand is kept while it is the one shown and counts. Once something
 *   recorded after it means it no longer counts, the refresh writes today's value as usual;
 * - the refresh's own record for `day`, edited by hand, is never written over: kept, or a failure
 *   when it no longer counts (after the reasons below, which name a date);
 * - the latest value is dated after `day`: a refresh's own mark is written over (it is the one
 *   shown, say from a device whose date is already the next day); one entered by hand is kept,
 *   and the reason names its date;
 * - a buy, sale or adjustment is dated after that: no value can show before then, so nothing is
 *   written, and the reason names its date. A dividend hides none (BUG-131), and a wallet's value
 *   (`wallet`) shows whatever is recorded beside it (BUG-35), so it is written.
 * The plans (buildValuations, domain/wallets) and the store's checks inside its lock all decide
 * with this. `events` are the holding's.
 */
export function refreshTarget(events: readonly HoldingEvent[], holdingId: string, day: string, wallet = false): RefreshSlot | { reason: string } {
  const blocked = refreshBlockedOn(events, holdingId, day);
  const latest = latestValuation(events);
  // A sold-out holding keeps the reason it always had: no value is shown for it either way. A
  // wallet holding's value overtaken by a record still shows, but a fresh reading is better.
  const shows = isClosed(events) || currentHoldingValue([...events]) !== null;
  const counts = shows && !overtakenReading(events, day);
  const own = autoValuationId(holdingId, day);
  if (blocked === "entered" && counts && latest && latest.date === day && !isAutoMark(latest)) return { reason: ENTERED_TODAY };
  let slot: RefreshSlot = { id: own, date: day };
  if (latest && latest.date > day) {
    if (!isAutoMark(latest)) {
      return { reason: `a value entered by hand is dated ${formatDate(latest.date)}, after today, so today's wasn't saved. Correct its date if it's wrong` };
    }
    // The owner's answer about a wallet holding keeps its own record: the reading goes beside it, or
    // it would pass for their answer.
    if (walletAnswerOf(latest) === undefined) slot = { id: latest.id, date: latest.date };
    else if (refreshBlockedOn(events, holdingId, latest.date) === "edited") return { reason: EDITED_TODAY };
    else slot = { id: autoValuationId(holdingId, latest.date), date: latest.date };
  }
  let after: HoldingEvent | undefined;
  for (const e of events) if (e.type !== "valuation" && e.type !== "dividend" && e.date > slot.date && (!after || e.date > after.date)) after = e;
  if (after && !wallet) {
    return { reason: `${ACTIVITY_LABEL[after.type]} is dated ${formatDate(after.date)}, after today, so no value can show before then and today's wasn't saved` };
  }
  if (blocked === "edited" && slot.id === own) {
    return { reason: !shows && latest?.id === own ? OVERTAKEN_TODAY : EDITED_TODAY };
  }
  return slot;
}

/** The value a refresh found is what the holding already shows, to the cent: nothing is written
 *  (each write is synced data), and the screen notes the check instead (B11). */
export const shownAlready = (events: readonly HoldingEvent[], amount: number): boolean => {
  const shown = currentHoldingValue([...events]);
  return shown !== null && roundCents(shown) === roundCents(amount);
};

/** The same for a value read from a wallet on `day`. A reading from before a later record, or a
 *  value the owner kept, is written again even when it is the same amount: from then on it is a
 *  value that was read. */
export const readAlready = (events: readonly HoldingEvent[], amount: number, day: string): boolean => {
  const v = latestValuation(events);
  return shownAlready(events, amount) && !overtakenReading(events, day) && !(v && isKeptMark(v));
};

export interface PricedValuations {
  valuations: HoldingEvent[];
  skipped: Array<{ holding: Holding; reason: string }>;
  /** Holdings whose value is already what this price gives: nothing written for them. */
  unchanged: Holding[];
}

export function buildValuations(
  holdings: Holding[],
  eventsByHolding: Map<string, HoldingEvent[]>,
  priceByHolding: Map<string, number>,
  date: string,
): PricedValuations {
  const valuations: HoldingEvent[] = [];
  const skipped: Array<{ holding: Holding; reason: string }> = [];
  const unchanged: Holding[] = [];

  for (const h of holdings) {
    const price = priceByHolding.get(h.id);
    if (price === undefined) continue; // no ticker / no quote this run → leave as-is
    // Reject <= 0 too: a price of exactly 0 isn't meaningful for a held position
    // and would silently zero the holding's value (and net worth).
    if (!Number.isFinite(price) || price <= 0) {
      skipped.push({ holding: h, reason: "bad price" });
      continue;
    }
    const events = eventsByHolding.get(h.id) ?? [];
    const units = netUnits(events);
    if (units === null) {
      skipped.push({ holding: h, reason: "units not tracked — record buys with units × price" });
      continue;
    }
    if (units <= 0) {
      skipped.push({ holding: h, reason: "no units held" });
      continue;
    }
    if (unitsIncomplete(events)) {
      skipped.push({ holding: h, reason: "part of it has no quantity: open the holding and add the quantity to each buy, sale or starting position without one" });
      continue;
    }
    // Deterministic per-(holding, day) id: re-refreshing the same day OVERWRITES
    // today's auto-valuation (one clean daily mark; manual valuations use random
    // ids, so no collision). A value the user entered or edited is never written
    // over, and a refresh's own mark dated after today is (refreshTarget).
    const slot = refreshTarget(events, h.id, date);
    if ("reason" in slot) {
      skipped.push({ holding: h, reason: slot.reason });
      continue;
    }
    if (shownAlready(events, units * price)) {
      unchanged.push(h);
      continue;
    }
    valuations.push({
      id: slot.id,
      holdingId: h.id,
      date: slot.date,
      type: "valuation",
      amount: units * price,
      // Carry the per-unit price so the store can RE-derive amount = current units
      // × price at commit time (inside its serialization lock). The `units` above
      // were read when the fetch STARTED; if a concurrent edit or another refresh
      // changed the position during the network await, recomputing from live units
      // at write time prevents a stale-units value from being persisted.
      price,
      note: AUTO_VALUATION_NOTE,
      createdAt: new Date().toISOString(),
    });
  }
  return { valuations, skipped, unchanged };
}
