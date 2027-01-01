// Past exchange rates for RETURNS: a money-weighted return in the home currency must convert
// each buy, sell and dividend at the rate of ITS day. The app's own rate cache only starts the
// day it was first opened on a device, so anything older used to be converted at roughly
// today's rate, quietly removing currency gains and losses from the figure. Net worth over time
// (networth-history) takes the rate of each month end from here too.
//
// Pure functions only: which past rates are needed, how they overlay the existing lookup, and
// whether a conversion was exact. Fetching and caching live in services/fx-history-service.

import { rebase, type CurrencyCode, type FxTable } from "../../../lib/money/currency";
import { addDaysIso, daysBetweenIso } from "../../../lib/util/date";
import { todayIso } from "../../../lib/util/format";
import { isRate } from "../../../lib/fx/fx-service";
import { isValidIsoDate, needsPastRate, type HoldingFlows } from "./holdings";
import { convertedAmount, type AccountFlows } from "./networth";
import type { FxRateSnapshot } from "../model/types";

/** date (YYYY-MM-DD) → currency → units of that currency per 1 USD, on that date. Only the dates
 *  and currencies the returns need are kept. */
export type RateHistory = Record<string, Record<string, number>>;

/** Currencies fixed to the US dollar, so their past rate is known without asking anyone. */
const USD_PEGS: Record<string, { perUsd: number; since: string }> = {
  AED: { perUsd: 3.6725, since: "1997-11-01" },
};

/** A pegged currency's units per USD on `date`, or null (not pegged, or before the peg). */
const pegPerUsd = (ccy: string, date: string): number | null => {
  const peg = USD_PEGS[ccy];
  return peg && date >= peg.since ? peg.perUsd : null;
};

/** The first day the history source (frankfurter v2) has each currency, from its currency list
 *  (2026-12-05): a subset of the 160-odd it lists, covering the app's currencies and the other
 *  common ones. Only these are ever asked for: the source rejects a whole request that names a
 *  currency it doesn't know, so an unlisted one (BGN, say) stays approximate instead. USD needs no
 *  entry (it is the base, always 1). */
export const HISTORY_SINCE: Readonly<Record<string, string>> = {
  AED: "1996-04-11", AUD: "1971-01-04", BRL: "1994-07-01", CAD: "1953-05-11", CHF: "1949-12-21",
  CLP: "1982-08-09", CNY: "1981-01-02", CZK: "1991-01-01", DKK: "1949-12-21", EUR: "1999-01-01",
  GBP: "1949-12-21", HKD: "1981-01-02", HUF: "1993-06-25", IDR: "1993-01-05", ILS: "1996-04-11",
  INR: "1973-01-02", ISK: "1980-01-02", JPY: "1969-12-01", KRW: "1981-01-02", MXN: "1991-11-12",
  MYR: "1971-01-04", NOK: "1949-12-21", NZD: "1971-01-04", PHP: "1998-07-07", PLN: "1995-01-03",
  RON: "1999-01-04", SEK: "1949-12-21", SGD: "1981-01-02", THB: "1981-01-02", TRY: "1996-04-16",
  ZAR: "1980-01-02",
};

/** Can the source give `ccy`'s rate on `date`? */
export const inHistory = (ccy: string, date: string): boolean => {
  const since = HISTORY_SINCE[ccy];
  return since !== undefined && date >= since;
};

/** A cached live snapshot this close before a date (weekends, a few days without opening the
 *  app) already gives that date's market rate; older than this and the date needs its own. */
export const NEAR_DAYS = 6;

/** A plausible "units per USD" rate. Anything outside (a 0, a corrupted cache entry, a garbled
 *  response) is treated as no rate rather than allowed to distort a return. */
export const isPlausibleRate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 1e-4 && v < 1e6;

type Dated = { date: string };
const sortedMemo = new WeakMap<readonly Dated[], readonly Dated[]>();
const datesMemo = new WeakMap<readonly Dated[], readonly string[]>();

/** Live snapshots sorted by date. Remembered per list (the store replaces the list whenever it
 *  changes, never edits it), so every screen and lookup built from the same list shares one sort.
 *  Treat the result as read-only. */
export function sortedByDate<T extends Dated>(snaps: readonly T[]): readonly T[] {
  let sorted = sortedMemo.get(snaps) as readonly T[] | undefined;
  if (!sorted) {
    sorted = [...snaps].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    sortedMemo.set(snaps, sorted);
  }
  return sorted;
}

/** Sorted live-snapshot dates (see `sortedByDate`), for `hasNearSnapshot` and `newestOnOrBefore`. */
export function snapshotDates(snaps: readonly Dated[]): readonly string[] {
  let dates = datesMemo.get(snaps);
  if (!dates) {
    dates = sortedByDate(snaps).map((s) => s.date);
    datesMemo.set(snaps, dates);
  }
  return dates;
}

/** The snapshots up to `today`. One dated later was saved while this device's date was ahead: taken
 *  for the newest, it would stand for today's rates until that day comes (BUG-136). It stays stored.
 *  Without one of today, tomorrow's counts too: after flying west it is from this morning. When all
 *  lie ahead (the date is far back), the newest counts. */
export function snapshotsUpTo<T extends Dated>(snaps: readonly T[], today: string): T[] {
  const until = snaps.some((s) => s.date === today) ? today : addDaysIso(today, 1);
  const known = snaps.filter((s) => s.date <= until);
  return known.length > 0 ? known : sortedByDate(snaps).slice(-1);
}

/** The index of the newest of `sortedDates` on or before `date`, or -1 (binary search). The live
 *  rate lookup (ownDayRates) picks its snapshot with this, so "a snapshot close before" here is
 *  always the one that lookup uses. */
export function newestOnOrBefore(sortedDates: readonly string[], date: string): number {
  let lo = 0;
  let hi = sortedDates.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedDates[mid]! <= date) {
      idx = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return idx;
}

/** `table`, that of now, for a day that is over: without the kept rates that are too old for that day. */
function withoutOldKept(table: FxTable, date: string): FxTable {
  const { base, rates, keptFrom = {} } = table;
  const old = new Set(Object.keys(keptFrom).filter((c) => daysBetweenIso(keptFrom[c]!, date) > NEAR_DAYS));
  if (old.size === 0) return table;
  if (old.has(base)) return { base, rates: {} };
  return { base, rates: Object.fromEntries(Object.entries(rates).filter(([c]) => !old.has(c))) };
}

/** The rate of `ccy` for `date` in rows sorted by date, `idx` being the newest by then: the last one that is at most
 *  NEAR_DAYS old on that day. A day whose answer left the currency out, or had a rate that can't be right,
 *  goes by the days before it, as a day without a row does (BUG-147). */
function nearRate(sorted: readonly FxRateSnapshot[], idx: number, date: string, ccy: string): number | undefined {
  const from = addDaysIso(date, -NEAR_DAYS);
  for (let i = idx; i >= 0 && sorted[i]!.date >= from && sorted[i]!.base === sorted[idx]!.base; i--) {
    const rate = ccy === sorted[i]!.base ? 1 : sorted[i]!.rates[ccy];
    if (isRate(rate)) return rate;
  }
  return undefined;
}

/** The rates of each day, as they are saved: those of the newest saved day on or before it, else the
 *  earliest saved one. A currency in use that this day lacks has the rate of the days before it
 *  (`nearRate`), or none when that is too old. What came in and what went out counts at the rate of its
 *  own day (B07), so a month that is over doesn't change with today's rate. For adding up many entries: a
 *  saved day's table is used as it is, not made anew for the display currency each time as `makeFxAt` does. */
export function ownDayRates(fxRates: readonly FxRateSnapshot[], current: FxTable, today: string = todayIso()): (date: string) => FxTable {
  const codes = [...new Set([current.base, ...(current.listed ?? Object.keys(current.rates))])];
  const sorted = sortedByDate(fxRates);
  const dates = snapshotDates(fxRates);
  // The currencies in use that a saved day lacks, nearly always none: looked for once a day, not once an entry.
  const gaps: CurrencyCode[][] = [];
  const lacking = (i: number): CurrencyCode[] => (gaps[i] ??= codes.filter((c) => !isRate(sorted[i]!.rates[c])));
  // The tables that aren't one of the saved ones: made once a day too.
  const made = new Map<string, FxTable>();
  const once = (date: string, make: () => FxTable): FxTable => {
    const table = made.get(date) ?? make();
    made.set(date, table);
    return table;
  };
  return (date: string): FxTable => {
    // From today on it is always "now": the rates that net worth uses, with the ones typed in Settings.
    if (date >= today) return current;
    // The newest snapshot on or before the target, by binary search: O(log n) per call, so
    // pricing a long transaction history against many daily snapshots stays linearithmic. The
    // same search tells returns whether a date's rate is exact (fx-history rateIsExact).
    const idx = newestOnOrBefore(dates, date);
    // For a date BEFORE the earliest cached snapshot we fall back to that earliest
    // one (there is no better data: the rate cache is device-local and never
    // back-filled). KNOWN LIMITATION: on a fresh device, or for transactions older
    // than the first cached rate, historical foreign-currency amounts are converted
    // at a recent-ish rate, so the multi-currency trend for old years is only
    // approximate. USD-base (or single-currency) data is unaffected.
    const snap = idx >= 0 ? sorted[idx] : sorted[0];
    if (!snap) return current;
    // The days since the newest snapshot go by `current` too, which carries the user's manual
    // FX OVERRIDES. Older dates use their historical snapshot: overrides are present-day
    // corrections and must NOT be applied retroactively.
    if (idx === sorted.length - 1) return once(date, () => withoutOldKept(current, date));
    const missing = lacking(Math.max(idx, 0));
    if (missing.length === 0) return snap;
    return once(date, () => {
      const near = missing.flatMap((c): [CurrencyCode, number][] => {
        const rate = nearRate(sorted, idx, date, c);
        return rate === undefined ? [] : [[c, rate]];
      });
      return near.length > 0 ? { base: snap.base, rates: { ...snap.rates, ...Object.fromEntries(near) } } : snap;
    });
  };
}

/** `ownDayRates`, with each table expressed in `base`: for returns, transfers and settlements, which
 *  read rates from it. A day without a rate for `base` itself goes by the current table, or by `without`. */
export function makeFxAt(
  fxRates: readonly FxRateSnapshot[],
  base: CurrencyCode,
  current: FxTable,
  today: string = todayIso(),
  without: (date: string) => FxTable = (date) => withoutOldKept(current, date),
): (date: string) => FxTable {
  const own = ownDayRates(fxRates, current, today);
  return (date: string): FxTable => {
    try {
      return rebase(own(date), base);
    } catch {
      return without(date);
    }
  };
}

/** `makeFxAt` for the months of net worth over time: a day without a rate for `base` has no rate at all. At
 *  today's rates, a month that is over would change with them. */
export const monthEndRates = (fxRates: readonly FxRateSnapshot[], base: CurrencyCode, current: FxTable, today?: string): ((date: string) => FxTable) =>
  makeFxAt(fxRates, base, current, today, () => ({ base, rates: {} }));

/** Is there a cached live snapshot on `date` or up to NEAR_DAYS before it? */
function hasNearSnapshot(sortedDates: readonly string[], date: string): boolean {
  const idx = newestOnOrBefore(sortedDates, date);
  return idx >= 0 && daysBetweenIso(sortedDates[idx]!, date) <= NEAR_DAYS;
}

/** The fetched rate held for `ccy` on `date`, or null when none (or an implausible one) is held. */
export function fetchedRate(history: RateHistory, date: string, ccy: string): number | null {
  const v = history[date]?.[ccy];
  return isPlausibleRate(v) ? v : null;
}

/** Units of `ccy` per 1 USD on `date` from known past rates (USD itself, a peg, or the fetched
 *  history), or null when no past rate is known. */
export function historicalPerUsd(history: RateHistory, date: string, ccy: string): number | null {
  if (ccy === "USD") return 1;
  return pegPerUsd(ccy, date) ?? fetchedRate(history, date, ccy);
}

/** Is a `ccy` amount on `date` converted at that day's real rate? True for USD, a peg, a fetched
 *  past rate, or a live snapshot close before the date; false when it falls back to a later rate.
 *  With the snapshots themselves (`rows`), those close before the date must have this very currency:
 *  a lookup in a display currency that they lack falls back to a later rate (`makeFxAt`). */
export function rateIsExact(history: RateHistory, sortedSnapshotDates: readonly string[], date: string, ccy: string, rows?: readonly FxRateSnapshot[]): boolean {
  // Close to a snapshot the lookup never uses the fetched rates (`withRateHistory`).
  if (!hasNearSnapshot(sortedSnapshotDates, date)) return historicalPerUsd(history, date, ccy) !== null;
  return !rows || nearRate(sortedByDate(rows), newestOnOrBefore(sortedSnapshotDates, date), date, ccy) !== undefined;
}

/** One past rate to fetch: a currency on a date. */
export interface RatePair {
  date: string;
  currency: string;
}

/** The past rates the returns still need, as exact (date, currency) pairs: for each dated foreign
 *  amount a return converts (`holdingRatePoints`, `accountRatePoints`), its currency and the home
 *  currency on that date, unless already known (USD, a peg, fetched before, a nearby live
 *  snapshot) or not in the source (an unlisted currency, a date before the source has it). Each
 *  pair once. */
export function neededRates(
  points: readonly RatePair[],
  base: string,
  history: RateHistory,
  sortedSnapshotDates: readonly string[],
  asOf: string,
): RatePair[] {
  const seen = new Set<string>();
  const out: RatePair[] = [];
  // A conversion becomes exact only if BOTH sides can have a past rate (USD, a peg, or a currency
  // the source has on that date); otherwise fetching one side would be wasted.
  const obtainable = (c: string, date: string): boolean => c === "USD" || pegPerUsd(c, date) !== null || inHistory(c, date);
  const consider = (date: string, ccy: string): void => {
    // The point builders below already keep only amounts that `needsPastRate`; checked again
    // because a caller may pass points of its own.
    if (ccy === base || date >= asOf || !isValidIsoDate(date) || hasNearSnapshot(sortedSnapshotDates, date)) return;
    if (!obtainable(ccy, date) || !obtainable(base, date)) return;
    for (const c of [ccy, base]) {
      const key = `${date}|${c}`;
      if (!seen.has(key) && historicalPerUsd(history, date, c) === null) {
        seen.add(key);
        out.push({ date, currency: c });
      }
    }
  };
  for (const p of points) consider(p.date, p.currency);
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.currency < b.currency ? -1 : 1));
}

/** The dated foreign amounts the holding returns convert, once each: read from the same flows
 *  `holdingReturnFlows` converts (`holdingNativeFlows`), so a holding left out of the return (no
 *  cost recorded, or no current value) asks for nothing. Only amounts that `needsPastRate`, the
 *  same rule the "approx." count uses. */
export function holdingRatePoints(holdingFlows: readonly HoldingFlows[], base: string, asOf: string): RatePair[] {
  const out = new Map<string, RatePair>();
  for (const { holding, flows } of holdingFlows) {
    for (const cf of flows) {
      const date = String(cf.date);
      if (needsPastRate({ date, amount: cf.amount, currency: holding.currency }, base, asOf)) out.set(`${date}|${holding.currency}`, { date, currency: holding.currency });
    }
  }
  return [...out.values()];
}

/** The dated foreign amounts the total return converts from accounts, once each: read from the
 *  same flows `totalReturn` converts (`accountReturnFlows`), so a flow it converts is never missed
 *  and one it skips (excluded from the balance, a zero) is never asked for. Only amounts that
 *  `needsPastRate`, the same rule the "approx." count uses. */
export function accountRatePoints(accountFlows: readonly AccountFlows[], base: string, asOf: string): RatePair[] {
  const out = new Map<string, RatePair>();
  for (const { account, flows } of accountFlows) {
    for (const cf of flows) {
      const m = convertedAmount(cf, account);
      const date = String(cf.date);
      if (needsPastRate({ date, ...m }, base, asOf)) out.set(`${date}|${m.currency}`, { date, currency: m.currency });
    }
  }
  return [...out.values()];
}

/** The rate lookup for RETURNS: the existing lookup, with every currency that has a known past
 *  rate on that date set to it. Only PAST dates WITHOUT a live snapshot close before them change:
 *  those are the ones that would otherwise fall back to a later rate. A date the app saw keeps its
 *  live rates, and today keeps any manual override from Settings.
 *
 *  `fxAt` returns tables expressed in `base`; known past rates are per USD, so each is re-expressed
 *  in `base` through the base's own rate that day (its past rate when known, else the table's). */
export function withRateHistory(
  fxAt: (date: string) => FxTable,
  history: RateHistory,
  base: string,
  sortedSnapshotDates: readonly string[],
  asOf: string,
): (date: string) => FxTable {
  const pegged = Object.keys(USD_PEGS);
  return (date) => {
    const table = fxAt(date);
    // Today (and later) is always "now": the live table, with any manual override from Settings.
    if (date >= asOf || hasNearSnapshot(sortedSnapshotDates, date)) return table;
    const known = history[date];
    const pegsApply = pegged.some((c) => pegPerUsd(c, date) !== null);
    if (!known && !pegsApply) return table;
    // base units per 1 USD that day.
    const fromTable = table.rates.USD;
    const basePerUsd = historicalPerUsd(history, date, base) ?? (fromTable && fromTable > 0 ? 1 / fromTable : null);
    if (basePerUsd === null) return table;
    const rates: Record<string, number> = { ...table.rates };
    const set = (ccy: string): void => {
      const perUsd = historicalPerUsd(history, date, ccy);
      if (perUsd !== null) rates[ccy] = perUsd / basePerUsd; // units of ccy per 1 base
    };
    for (const ccy of Object.keys(known ?? {})) set(ccy);
    for (const ccy of pegged) set(ccy);
    set("USD");
    rates[base] = 1;
    return { base: table.base, rates };
  };
}
