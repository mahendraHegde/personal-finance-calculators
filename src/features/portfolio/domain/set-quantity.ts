// "Set quantity held": what the window stores, for the store that writes it and for the window that says
// beforehand what the holding shows then. No dependencies on storage or UI.

import { formatDate } from "../../../lib/util/format";
import type { HoldingEvent, ID } from "../model/types";
import { currentHoldingValue, eventsInOrder, isClosed, isWorkedOut, latestValuation, openingsTogether, unitsPriceIt } from "./holdings";
import { isImportedEvent } from "./import/holdings";
import { isPricedMark, isWalletMark } from "./marks";

/** The quantity, total cost and date as typed. */
export interface TypedQuantity {
  units: number;
  cost?: number;
  date: string;
}

/** The one entry that takes the place of the holding's openings `old`. Null when what is typed is what they
 *  come to already: then nothing is written. Its id is that of the earliest one, and of several that of a
 *  typed one before a file's, as undoing the import would take the whole entry out. No id when there is none
 *  to take. */
export function quantitySet(events: readonly HoldingEvent[], holdingId: ID, typed: TypedQuantity, now: string): { old: HoldingEvent[]; entry: Omit<HoldingEvent, "id"> & { id?: ID } } | null {
  const own = events.filter((e) => e.holdingId === holdingId);
  const old = eventsInOrder(own.filter((e) => e.type === "opening"), false);
  const was = openingsTogether(old);
  if (old.length > 0 && was.units === typed.units && was.cost === typed.cost && was.date === typed.date) return null;
  const id = (old.length > 1 ? old.find((e) => !isImportedEvent(e)) : old[0])?.id;
  const rows = [...new Set(old.flatMap((e) => [...(isImportedEvent(e) && e.id !== id ? [e.id] : []), ...(e.importedAs ?? [])]))];
  const times = old.flatMap((e) => (e.createdAt === undefined ? [] : [e.createdAt])).sort();
  const entry = {
    id,
    holdingId,
    date: typed.date,
    type: "opening" as const,
    units: typed.units,
    amount: typed.cost,
    // What the form doesn't ask for stays: the fees, the notes, and the rows of files that these entries
    // are or stand for (without them the next import would add the rows again). Without a cost the fees go
    // too: alone they would count as all that was paid, and nearly the whole value as gain.
    fee: typed.cost && old.some((e) => e.fee !== undefined) ? Number(old.reduce((sum, e) => sum + (e.fee ?? 0), 0).toPrecision(15)) : undefined,
    note: [...new Set(old.flatMap((e) => (e.note ? [e.note] : [])))].join("; ") || undefined,
    importedAs: rows.length > 0 ? rows : undefined,
    // The time of the latest of them: a value typed after they were entered was the whole holding's and
    // still stands. One without a time makes the order unknown, as it was.
    createdAt: old.length === 0 ? now : times.length < old.length ? undefined : times[times.length - 1],
  };
  // A refresh's value was made from the old quantity. Units that can price it make it anew when it is read.
  // Units that can't leave it wrong, and an entry newer than it says so (`lateTrade`).
  const value = latestValuation(own);
  if (value && isPricedMark(value) && typed.units !== was.units && !unitsPriceIt([...own.filter((e) => e.type !== "opening"), { ...entry, id: "" }])) entry.createdAt = now;
  return { old, entry };
}

/** What a holding with the records `events` shows as its value, and what that is, by the rules of the card. */
function shown(events: HoldingEvent[], format: (amount: number) => string): { value: number | null; says: string } {
  const value = currentHoldingValue(events);
  if (value === null) return { value, says: isClosed(events) ? "no value, as all of it is sold" : "“needs value”" };
  const v = latestValuation(events)!;
  const from = isWorkedOut(v) ? "worked out for today" : isPricedMark(v) ? `at the price of ${formatDate(v.date)}` : `the value of ${formatDate(v.date)}`;
  return { value, says: `${format(value)}, ${from}` };
}

/** What saving changes in the value the holding shows, in words. `now` and `then`: its records as the figures
 *  read them (`withPayoutOrAccrual`), before and after. `refreshable`: a refresh can value it then. A typed
 *  value that stays though the quantity is another is said too, as nobody told the app whether it still fits.
 *  Undefined when there is nothing to say. */
export function quantityEffect(now: HoldingEvent[], then: HoldingEvent[], refreshable: boolean, format: (amount: number) => string): string | undefined {
  const [before, after] = [shown(now, format), shown(then, format)];
  const v = after.value === null ? undefined : latestValuation(then)!;
  const typed = v !== undefined && !isWorkedOut(v) && !isPricedMark(v) && !isWalletMark(v);
  if (before.says === after.says) {
    return typed && openingsTogether(now.filter((e) => e.type === "opening")).units !== openingsTogether(then.filter((e) => e.type === "opening")).units
      ? `The holding still shows ${after.says}. Add a new value if that isn't what all of it is worth.`
      : undefined;
  }
  const next =
    after.value !== null
      ? `.${typed ? " Add a new value if that isn't what all of it is worth." : ""}`
      : isClosed(then)
        ? "."
        : ` until you add a new value${refreshable ? " or prices are refreshed" : ""}.`;
  return `Now the holding shows ${before.says}. Saved like this, it shows ${after.says}${next}`;
}
