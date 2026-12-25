// Entering a sale (BUG-23). A holding is tracked in units, or only by what it cost and is worth (a
// flat, gold, a fund entered with its cost). A sale is taken out of the first in units and out of
// the second as an amount: units taken out of a holding that has none left it at "-1 units", with no
// value and out of the returns. An amount can't say what is left, so the owner is asked: everything
// was sold (the sale then ends the position, `closes`, as settling a deposit does), or a part. These
// are rules of the form. What is stored, or comes from a file, is read as it is, and a holding that
// is below 0 units already says so and offers what puts it right (`belowZero`).

import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import { newId } from "../../../lib/util/id";
import type { CurrencyCode } from "../../../lib/money/currency";
import { saleInId } from "../../../lib/sync/deletions";
import { editTime } from "../../../lib/sync/merge";
import type { Holding, HoldingEvent, ID } from "../model/types";
import { savedByPerson } from "./marks";
import { closingSale, currentHoldingValue, eventsInOrder, grossAmount, isClosed, isDepositEvent, isWorkedOut, latestValuation, netUnits, unitsIncomplete } from "./holdings";

/** How a sale is typed: units and a price, or one amount. */
export type SaleWay = "units" | "amount";

/** Whether any money put in, or a quantity set, says how many units it was. */
const hasUnits = (events: readonly HoldingEvent[]): boolean => events.some((e) => isDepositEvent(e) && e.units !== undefined);

/** The ways a sale of this holding can be typed, the first one to start with. `others`: its records
 *  without the sale being edited (`stored`). A stored sale always starts the way it was saved, so
 *  opening and saving it changes nothing. A wallet's units come from the wallet, not from its
 *  records, so its sales may be typed either way. */
export function saleWays(holding: Pick<Holding, "onchain" | "fd"> | undefined, others: readonly HoldingEvent[], stored?: HoldingEvent | null): SaleWay[] {
  const both = (first: SaleWay): SaleWay[] => (first === "units" ? ["units", "amount"] : ["amount", "units"]);
  // A deposit is money: a top-up the form took as units and a price is still an amount.
  const tracked = !holding?.fd && hasUnits(others);
  if (stored?.type === "sell") {
    const first: SaleWay = stored.units !== undefined ? "units" : "amount";
    const only = !holding?.onchain && (first === "units" ? tracked && !unitsIncomplete(others) : !tracked);
    return only ? [first] : both(first);
  }
  if (holding?.onchain) return both("units");
  if (!tracked) return ["amount"];
  return unitsIncomplete(others) ? both("units") : ["units"];
}

/** Units left over by adding fractions up aren't units: how far off a comparison may be. */
const slack = (n: number): number => Math.max(1e-9, Math.abs(n) * 1e-12);

/** How many units were held at the end of `date`, and how many of them can be sold that day: fewer
 *  when a later sale already takes some, as the holding would then go below 0 on that later day.
 *  Everything bought the same day counts as held. */
export function unitsToSell(others: readonly HoldingEvent[], date: string): { held: number; free: number } {
  const moves = new Map<string, number>();
  let held = 0;
  for (const e of others) {
    if (e.units === undefined || !(isDepositEvent(e) || e.type === "sell")) continue;
    const n = e.type === "sell" ? -e.units : e.units;
    if (e.date <= date) held += n;
    else moves.set(e.date, (moves.get(e.date) ?? 0) + n);
  }
  let free = held;
  let running = held;
  for (const day of [...moves.keys()].sort()) {
    running += moves.get(day)!;
    if (running < free) free = running;
  }
  const clean = (n: number): number => (Math.abs(n) < 1e-9 ? 0 : n);
  return { held: clean(held), free: clean(free) };
}

/** A sale of `units` on `date` against what the holding had. "refused": more than there were. One
 *  that was stored that way already (an import, an older version of the app) may be saved again with
 *  another price or fee, as long as it doesn't get worse: "short", said but not refused. */
export function checkUnits(others: readonly HoldingEvent[], date: string, units: number, stored?: HoldingEvent | null): { is: "ok" | "short" | "refused"; held: number; free: number } {
  const { held, free } = unitsToSell(others, date);
  const over = units - free;
  if (over <= slack(free)) return { is: "ok", held, free };
  const was = stored?.type === "sell" && stored.units !== undefined ? stored.units - unitsToSell(others, stored.date).free : 0;
  return { is: was > slack(free) && over <= was + slack(was) ? "short" : "refused", held, free };
}

/** A unit count as the user would type it: a plain number, without the tail adding fractions leaves
 *  (0.30000000000000004), and never far enough from the count to leave a crumb when all are sold. */
export const plainUnits = (n: number): string => {
  const short = Number(n.toPrecision(12));
  return String(Math.abs(short - n) < 1e-10 ? short : n);
};

/** Why a sale in units is refused (or, for a stored one, what is wrong with it), with how many there
 *  were. `day` is the sale's date as shown. */
export function unitsText({ held, free }: { held: number; free: number }, day: string, partHasNone: boolean): string {
  const had = held > 0 ? `${plainUnits(held)} ${held === 1 ? "was" : "were"} held on ${day}` : `None were held on ${day}`;
  const later = held > 0 && free < held ? `, and ${plainUnits(held - Math.max(free, 0))} of them ${held - Math.max(free, 0) === 1 ? "is" : "are"} sold later, so at most ${plainUnits(Math.max(free, 0))} can be sold that day` : "";
  return `${had}${later}.${partHasNone ? " Part of this holding was entered without a quantity: enter this sale as an amount, or set the quantity held." : ""}`;
}

/** Whether this sale would be the one that ends a holding: nothing else already does, and it isn't a
 *  wallet's (a refresh says what the wallet holds) or a settled deposit's (settling asked that). */
export function asksWhatIsLeft(holding: Pick<Holding, "onchain" | "fd" | "archived"> | undefined, others: readonly HoldingEvent[]): boolean {
  return !holding?.onchain && !(holding?.fd && holding.archived) && closingSale(others) === undefined;
}

/** The id of a value typed with sale `saleId` for what was left: it names the sale, so it is known for
 *  good whose rest it is, whichever of the two is corrected, synced or imported. A new one each time, so
 *  an earlier value is never written over, and one that was deleted never comes back under its id. */
export const newRestId = (saleId: ID): ID => `rest-${newId()}:${saleId}`;

/** What a person's save of `saved` into the entries `stored` writes: `put`, each as `savedByPerson` leaves it and
 *  with the time it was first saved, which is `now` for all the new ones of one press of Save; `gone`, the
 *  values typed for what a sale left when that sale is made into something else; and `after`, the entries
 *  then. For the store, and for a form that says beforehand what its save does. */
export function entriesSaved(stored: readonly HoldingEvent[], saved: readonly HoldingEvent[], now: string): { put: HoldingEvent[]; gone: HoldingEvent[]; after: HoldingEvent[] } {
  const put = saved.map((e) => ({ ...savedByPerson(e), createdAt: e.createdAt ?? now }));
  const byId = new Map(put.map((e) => [e.id, e]));
  const had = stored.filter((e) => byId.has(e.id));
  const gone = had.flatMap((e) => (byId.get(e.id)!.type === "sell" ? [] : restsOf(stored, e)));
  const after = [...stored.filter((e) => !gone.includes(e)).map((e) => byId.get(e.id) ?? e), ...[...byId.values()].filter((e) => !had.some((x) => x.id === e.id))];
  return { put, gone, after };
}

/** The id of `rest` when it becomes that of another sale. The rest of the id stays, so two devices that do
 *  the same write one record. */
export const movedRestId = (rest: Pick<HoldingEvent, "id">, saleId: ID): ID => rest.id.replace(/:.*$/s, `:${saleId}`);

/** The sale whose rest this value is, if it is one (`saleInId`). */
export const saleOfRest = (e: Pick<HoldingEvent, "type" | "id">): ID | undefined => (e.type === "valuation" ? saleInId(e.id) : undefined);

/** The values typed for what was left after `sale`, the oldest first: more than one when the first went out
 *  of date and the sale was saved again with another. They go when the sale goes, or is made into
 *  something else: the older value, or a deposit's interest, then stands for the whole holding again, and
 *  these would say that only the rest is left. */
export function restsOf(events: readonly HoldingEvent[], sale: Pick<HoldingEvent, "type" | "id">): HoldingEvent[] {
  return sale.type === "sell" ? eventsInOrder(events.filter((e) => saleOfRest(e) === sale.id), false) : [];
}

/** A person saved such a value again after it was made. The first save stamps both times, a moment apart. */
const editedSince = (e: HoldingEvent): boolean => editTime(e)! - Date.parse(e.createdAt ?? "") > 1000;

/** Such values as they are now, in words: "€40,000 for 24 Dec 2026 (edited since)". */
export const restsText = (rests: readonly HoldingEvent[], currency: CurrencyCode): string =>
  rests.map((e) => `${formatMoneyExact(e.amount ?? 0, currency)} for ${formatDate(e.date)}${editedSince(e) ? " (edited since)" : ""}`).join(" and ");

/** The same with "the value of" or "the values of" before it. */
export const theRests = (rests: readonly HoldingEvent[], currency: CurrencyCode): string => `the value${rests.length === 1 ? "" : "s"} of ${restsText(rests, currency)}`;

/** The value a holding shows was typed for what a sale left, and that sale isn't here any more: another
 *  device, or an older version of the app, deleted it alone, or an import put the file's own sale in its
 *  place. Said, as nobody knows whether it is the whole holding's. */
export function restWithoutSale(events: readonly HoldingEvent[]): HoldingEvent | undefined {
  // A deposit's worked-out value goes on from the value typed last.
  const value = latestValuation(events.filter((e) => !isWorkedOut(e)));
  const sale = value && saleOfRest(value);
  return sale === undefined || events.some((e) => e.id === sale && e.type === "sell") || currentHoldingValue([...events]) === null ? undefined : value;
}

/** A holding whose records take out more units than they put in. */
export interface BelowZero {
  /** "no-units": it was never counted in units, so the sale belongs in an amount. "oversold": more was
   *  sold than was bought or set as held. */
  kind: "no-units" | "oversold";
  /** How many units too many. */
  short: number;
  /** The sale to correct: the latest one in units. */
  sale: HoldingEvent;
}

/** Whether a holding is below 0 units, so that it shows no value and can't be put right by a refresh or
 *  a new value. Null for one that is closed, no longer tracked, or read from a wallet (its units are
 *  the wallet's, and the records there only say what was paid). */
export function belowZero(holding: Pick<Holding, "onchain" | "archived" | "fd">, events: readonly HoldingEvent[]): BelowZero | null {
  if (holding.onchain || holding.archived || isClosed(events)) return null;
  const units = netUnits(events);
  if (units === null || !(units < 0)) return null;
  let sale: HoldingEvent | undefined;
  for (const e of events) {
    if (e.type === "sell" && e.units !== undefined && (!sale || e.date > sale.date || (e.date === sale.date && (e.createdAt ?? "") > (sale.createdAt ?? "")))) sale = e;
  }
  return sale ? { kind: !holding.fd && hasUnits(events) ? "oversold" : "no-units", short: -units, sale } : null;
}

/** What a sale stored in units brought in, as the amount the form starts with when it is turned into
 *  one: the same money, without the tail a multiplication leaves. */
export const amountOfSale = (sale: HoldingEvent): string => String(Number(grossAmount(sale).toPrecision(15)));
