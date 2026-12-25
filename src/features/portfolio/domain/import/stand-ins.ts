// Undoing one of several imports (B33): which rows now stand for each entry it had taken out of a
// holding. A trade typed by hand is often a few days off, as on the day it settled, and its price can
// be rounded. In a run of equal purchases the nearest row can then be the next trade's, so a whole run
// is paired at once. Pure.

import { TWIN_DAYS } from "../balance-checks";
import type { HoldingEvent } from "../../model/types";
import { grossAmount } from "../holdings";
import { isImportedEvent } from "./holdings";

/** A trade typed from memory can be further off. With both figures the same it is still that trade. */
const MONTH = 31;
/** The most pairs of one run that are compared, for time: 2,000 equal purchases with 2,000 rows. */
const MOST_PAIRS = 4_000_000;

const dayOf = (e: HoldingEvent): number => Date.parse(e.date) / 86_400_000;

/** How far a row is from an entry: the days between them, and 10 for each percent between the amounts,
 *  up to 10. */
function distance(entry: HoldingEvent, row: HoldingEvent): number {
  const [a, b] = [grossAmount(entry), grossAmount(row)];
  return Math.abs(dayOf(row) - dayOf(entry)) + (a > 0 && b > 0 ? Math.min(10, (Math.abs(a - b) / Math.max(a, b)) * 1000) : 0);
}

/** One run, both lists by day: as many pairs in that order as there can be, and of those the closest.
 *  Of two rows as good, the earlier one, as a trade is typed after it was made. */
function pairRun(entries: readonly HoldingEvent[], rows: readonly HoldingEvent[], days: number, pairs: Map<HoldingEvent, HoldingEvent>): void {
  const width = rows.length + 1;
  // What is best for the first i entries and j rows. 0: without the last row, 1: without the last
  // entry, 2: those two are a pair.
  const step = new Uint8Array((entries.length + 1) * width);
  let above = new Float64Array(width);
  for (let i = 1; i <= entries.length; i++) {
    const here = new Float64Array(width);
    for (let j = 1; j < width; j++) {
      const [e, r] = [entries[i - 1]!, rows[j - 1]!];
      const both = Math.abs(dayOf(e) - dayOf(r)) <= days ? above[j - 1]! + 1e6 - distance(e, r) : -1;
      const best = (here[j] = Math.max(here[j - 1]!, above[j]!, both));
      step[i * width + j] = best === here[j - 1] ? 0 : best === above[j] ? 1 : 2;
    }
    above = here;
  }
  for (let i = entries.length, j = rows.length; i > 0 && j > 0; ) {
    const s = step[i * width + j];
    if (s === 2) pairs.set(entries[i - 1]!, rows[j - 1]!);
    if (s !== 0) i--;
    if (s !== 1) j--;
  }
}

type Size = (e: HoldingEvent) => string;
const units: Size = (e) => (e.units === undefined ? "" : e.units.toFixed(8));
const money: Size = (e) => (grossAmount(e) > 0 ? grossAmount(e).toFixed(2) : "");
const both: Size = (e) => (units(e) && money(e) ? `${units(e)}|${money(e)}` : "");

/** Each entry with the row that is the same trade, each row used once. `steps`: what has to be the
 *  same, and how many days apart they may be, the surest first. */
function pairTrades(entries: readonly HoldingEvent[], rows: readonly HoldingEvent[], steps: readonly (readonly [Size, number])[], pairs: Map<HoldingEvent, HoldingEvent>): void {
  for (const [size, days] of steps) {
    const used = new Set(pairs.values());
    const runs = new Map<string, [HoldingEvent[], HoldingEvent[]]>();
    [entries, rows].forEach((list, side) => {
      for (const e of list) {
        if (pairs.has(e) || used.has(e) || size(e) === "") continue;
        const key = `${e.holdingId}|${e.type}|${size(e)}`;
        const run = runs.get(key);
        if (run) run[side]!.push(e);
        else runs.set(key, side === 0 ? [[e], []] : [[], [e]]);
      }
    });
    for (const [some, others] of runs.values()) {
      if (some.length === 0 || others.length === 0) continue;
      some.sort((a, b) => dayOf(a) - dayOf(b));
      others.sort((a, b) => dayOf(a) - dayOf(b));
      // A gap longer than `days` with nothing on it ends a run.
      const at = (list: HoldingEvent[], i: number): number => (i < list.length ? dayOf(list[i]!) : Infinity);
      for (let i = 0, j = 0; i < some.length && j < others.length; ) {
        const [i0, j0] = [i, j];
        for (let day = Math.min(at(some, i), at(others, j)), next = day; next - day <= days; next = Math.min(at(some, i), at(others, j))) {
          day = next;
          while (at(some, i) === day) i++;
          while (at(others, j) === day) j++;
        }
        if ((i - i0) * (j - j0) <= MOST_PAIRS) pairRun(some.slice(i0, i), others.slice(j0, j), days, pairs);
      }
    }
  }
}

/**
 * For each of the entries `taken` out of holdings: whose rows now stand for it, so that it has to wait,
 * for back beside them it would count twice. An entry that isn't in the answer can come back.
 *
 * `rows`: the rows of the import being undone, then those of later ones, each with the import that has
 * it from now on, or null for one that goes. `later`: those imports, the oldest first.
 */
export function standIns<B>(taken: readonly HoldingEvent[], rows: ReadonlyMap<HoldingEvent, B | null>, later: readonly B[]): Map<HoldingEvent, B> {
  const pairs = new Map<HoldingEvent, HoldingEvent>();
  const all = [...rows.keys()];
  // A row of another file is on the very same day; one typed by hand can be a few days off.
  pairTrades(taken.filter(isImportedEvent), all, [[both, 0], [units, 0], [money, 0]], pairs);
  pairTrades(taken.filter((e) => !isImportedEvent(e)), all, [[units, TWIN_DAYS], [money, TWIN_DAYS], [both, MONTH]], pairs);

  // One trade can be two rows, as an order filled in parts, or two entries one row. Then a row near it
  // that is no other entry's tells: whose it is, by holding, kind and day. Two on one day: the one that stays.
  const paired = new Set(pairs.values());
  const free = new Map<string, B | null>();
  /** The first import that has a row of a holding. */
  const holds = new Map<string, B>();
  for (const [r, b] of rows) {
    const key = `${r.holdingId}|${r.type}|${dayOf(r)}`;
    if (!paired.has(r) && !free.get(key)) free.set(key, b);
    const had = holds.get(r.holdingId);
    if (b !== null && r.type !== "dividend" && (had === undefined || later.indexOf(b) < later.indexOf(had))) holds.set(r.holdingId, b);
  }

  const out = new Map<HoldingEvent, B>();
  for (const e of taken) {
    const pair = pairs.get(e);
    let b = pair && rows.get(pair);
    // A starting position or a correction is no trade: any row can be a part of it.
    if (e.type === "opening" || e.type === "adjustment") b = holds.get(e.holdingId);
    for (let gap = 0; b === undefined && gap <= (isImportedEvent(e) ? 0 : TWIN_DAYS); gap++) {
      const [before, after] = [-gap, gap].map((days) => free.get(`${e.holdingId}|${e.type}|${dayOf(e) + days}`));
      b = before ?? after ?? (before === null || after === null ? null : undefined);
    }
    if (b) out.set(e, b);
  }
  return out;
}
