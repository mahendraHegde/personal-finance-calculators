// Fetching and caching the past exchange rates that returns need (see domain/fx-history).
//
// Source: frankfurter.dev v2 (free, no key, CORS-open; central-bank reference rates, back to the
// 1950s for some currencies). Past rates are public and never change, so the cache is DEVICE-LOCAL
// and simply re-fetched on another device; nothing here is synced, backed up, or written to the
// Portfolio database.
//
// Cheap on purpose: only the (date, currency) pairs the returns are missing, close dates fetched
// together as one range, nothing asked twice, and a failure only holds back its own range unless
// requests keep failing (then everything pauses).

import { addDaysIso, DAY_MS, daysBetweenIso } from "../../../lib/util/date";
import { getJson, isRecord, sleep } from "../../../lib/util/http";
import { createPacer, nextSlot, type Pacer } from "../../../lib/util/pacer";
import { fetchedRate, inHistory, isPlausibleRate, NEAR_DAYS, type RateHistory, type RatePair } from "../domain/fx-history";
import { isValidIsoDate } from "../domain/holdings";

const HISTORY_ENDPOINT = "https://api.frankfurter.dev/v2/rates";
/** The browser-storage key of the cache (another tab saving it fires a `storage` event here). */
export const RATE_CACHE_KEY = "pf-fx-history-v1";
/** Web Locks name: one tab fetches at a time; the others pick its rates up from storage. */
const FETCH_LOCK = "pf-fx-history-fetch";
/** One request covers at most a year of dates, so even a quarterly dividend over 25 years is about
 *  25 small requests, not one per date. */
const RANGE_DAYS = 366;
/** At most this many requests in one go; anything left waits for the next run. */
export const MAX_REQUESTS = 12;
/** Pause between requests, to stay well inside a free service's fair use. */
export const REQUEST_GAP_MS = 1000;
/** A pair the source had no rate for is not asked about again for this long (most such gaps are
 *  permanent: a currency that started later, or was suspended). */
const RETRY_EMPTY_MS = 30 * DAY_MS;
/** A pair whose request failed waits this long; after FAIL_STREAK failures in a row (most likely
 *  offline, or being refused), all requests pause for this long. */
export const RETRY_FAILED_MS = 30 * 60_000;
const FAIL_STREAK = 2;

export interface RateHistoryCache {
  rates: RateHistory;
  /** "date|CCY" → when the source was asked and had no rate for it. */
  empty: Record<string, number>;
  /** "date|CCY" → when the request covering it last failed. */
  failed: Record<string, number>;
  /** No requests before this time (ms since epoch). */
  pausedUntil: number;
}

/** Shared by every run, so the gap also holds between one run's last request and the next run's
 *  first (a long history is fetched over several runs). */
const pacer: Pacer = createPacer(REQUEST_GAP_MS);

const blank = (): RateHistoryCache => ({ rates: {}, empty: {}, failed: {}, pausedUntil: 0 });
const key = (p: RatePair): string => `${p.date}|${p.currency}`;
/** Does the cache already hold a usable rate for the pair? */
const holds = (c: RateHistoryCache, p: RatePair): boolean => fetchedRate(c.rates, p.date, p.currency) !== null;

/** Only day entries that are plain objects: anything else in stored or merged rates (a null, a
 *  list, a string from a corrupted or foreign write) is dropped, so it can never reach code that
 *  reads a day's currencies. */
function cleanRates(v: unknown): RateHistory {
  const out: RateHistory = {};
  if (!isRecord(v)) return out;
  for (const [date, day] of Object.entries(v)) if (isRecord(day)) out[date] = day as Record<string, number>;
  return out;
}

/** How many (date, currency) rates a cache holds. */
export const rateCount = (c: RateHistoryCache): number => Object.values(c.rates).reduce((n, day) => n + Object.keys(day).length, 0);

/** Browser storage, or undefined. Reading `localStorage` itself can throw (storage blocked for the
 *  site), so callers only touch it inside their own try. */
const browserStorage = (): Storage | undefined => globalThis.localStorage;

/** The cache from browser storage; empty when absent, unreadable, malformed or blocked. */
export function loadRateCache(storage?: Pick<Storage, "getItem"> | null): RateHistoryCache {
  try {
    const raw = (storage === undefined ? browserStorage() : storage)?.getItem(RATE_CACHE_KEY);
    if (!raw) return blank();
    const v = JSON.parse(raw) as Partial<RateHistoryCache>;
    return {
      rates: cleanRates(v.rates),
      empty: isRecord(v.empty) ? (v.empty as Record<string, number>) : {},
      failed: isRecord(v.failed) ? (v.failed as Record<string, number>) : {},
      pausedUntil: typeof v.pausedUntil === "number" ? v.pausedUntil : 0,
    };
  } catch {
    return blank();
  }
}

export function saveRateCache(c: RateHistoryCache, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    (storage === undefined ? browserStorage() : storage)?.setItem(RATE_CACHE_KEY, JSON.stringify(c));
  } catch {
    // Storage full or blocked: the rates are re-fetched next time, nothing is lost.
  }
}

/** Another tab may have saved rates while this one was fetching: keep both, so neither tab's
 *  results are lost (and re-fetched) when the other saves. A held rate settles its pair; of two
 *  stamps the later wins; the later of two pauses still in force at `now` wins (one that is over,
 *  or impossibly far ahead, is dropped rather than allowed to hide a real one). A stamp dated
 *  after `now` (a clock that was ahead, a corrupted cache) is dropped too: it is already treated
 *  as expired, and kept it would win over every fresh outcome, so the same range would be asked
 *  for again and again until the clock caught up. */
export function mergeCaches(a: RateHistoryCache, b: RateHistoryCache, now: number): RateHistoryCache {
  const rates = cleanRates(a.rates);
  for (const [date, day] of Object.entries(cleanRates(b.rates))) rates[date] = { ...rates[date], ...day };
  const held = (k: string): boolean => {
    const [date, ccy] = k.split("|");
    return fetchedRate(rates, date!, ccy!) !== null;
  };
  const latest = (x: Record<string, number>, y: Record<string, number>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const side of [x, y]) {
      for (const [k, t] of Object.entries(side)) if (Number.isFinite(t) && t <= now && !(out[k]! >= t)) out[k] = t;
    }
    return out;
  };
  const empty = latest(a.empty, b.empty);
  const failed = latest(a.failed, b.failed);
  for (const k of Object.keys(empty)) if (held(k)) delete empty[k];
  for (const k of Object.keys(failed)) if (held(k) || empty[k]! >= failed[k]!) delete failed[k];
  const live = (c: RateHistoryCache): number => (isPaused(c, now) ? c.pausedUntil : 0);
  return { rates, empty, failed, pausedUntil: Math.max(live(a), live(b)) };
}

/** Pairs grouped into ranges spanning at most RANGE_DAYS from their first date. */
export function clusterPairs(pairs: readonly RatePair[]): RatePair[][] {
  const sorted = [...pairs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const out: RatePair[][] = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && daysBetweenIso(last[0]!.date, p.date) <= RANGE_DAYS) last.push(p);
    else out.push([p]);
  }
  return out;
}

/** A remembered time that is still in force at `now`. A stamp in the future (a clock that was
 *  wrong, a corrupted cache) is treated as expired rather than blocking requests until then. */
const within = (stamp: number | undefined, now: number, span: number): boolean =>
  stamp !== undefined && stamp <= now && now - stamp < span;

/** Requests are paused at `now`: only for at most RETRY_FAILED_MS ahead, never longer. */
export function isPaused(c: RateHistoryCache, now: number): boolean {
  return c.pausedUntil > now && c.pausedUntil - now <= RETRY_FAILED_MS;
}

/** Pure: from one range response (a list of `{date, base, quote, rate}` rows), each wanted pair's
 *  rate: that day's, or the last publishing day's before it (weekends, holidays) within NEAR_DAYS.
 *  Rows not in USD, for a currency not asked for, with a bad date, dated after the last wanted
 *  day (outside the range asked for, so of no use to any pair), or with an implausible rate are
 *  ignored. A response that is not a list, or has no usable row at all, is a failure, not "no
 *  rate": throws. (Every pair asked for is inside its currency's coverage, and the source answers
 *  an empty list when it truly has nothing, so a list with nothing usable in it is a changed or
 *  broken format, such as an answer that ignored the range and sent only today's rates.
 *  Recorded as "no rate", it would block the retry for a month.) */
export function pickRates(json: unknown, wanted: readonly RatePair[]): RateHistory {
  if (!Array.isArray(json)) throw new Error("unexpected history response");
  const asked = new Set(wanted.map((p) => p.currency));
  const lastWanted = wanted.reduce((m, p) => (p.date > m ? p.date : m), "");
  // currency → [date, rate] rows, sorted by date.
  const byCcy = new Map<string, [string, number][]>();
  for (const row of json) {
    if (!isRecord(row) || row.base !== "USD" || typeof row.quote !== "string" || !asked.has(row.quote)) continue;
    const { date, rate } = row;
    if (typeof date !== "string" || !isValidIsoDate(date) || date > lastWanted || !isPlausibleRate(rate)) continue;
    let rows = byCcy.get(row.quote);
    if (!rows) byCcy.set(row.quote, (rows = []));
    rows.push([date, rate]);
  }
  if (byCcy.size === 0) throw new Error("no usable rows in history response");
  for (const rows of byCcy.values()) rows.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const out: RateHistory = {};
  for (const p of wanted) {
    const rows = byCcy.get(p.currency) ?? [];
    let i = rows.length - 1;
    while (i >= 0 && rows[i]![0] > p.date) i--;
    if (i < 0) continue;
    const [day, v] = rows[i]!;
    if (daysBetweenIso(day, p.date) > NEAR_DAYS) continue;
    (out[p.date] ??= {})[p.currency] = v;
  }
  return out;
}

/** The pairs still worth asking for: not already held, not recently found empty, not recently
 *  failed, and in the source at all (a listed currency, from its first day). */
export function stillWanted(c: RateHistoryCache, pairs: readonly RatePair[], now: number): RatePair[] {
  return pairs.filter((p) => {
    if (!isValidIsoDate(p.date) || !inHistory(p.currency, p.date)) return false;
    if (holds(c, p)) return false;
    if (within(c.empty[key(p)], now, RETRY_EMPTY_MS)) return false;
    return !within(c.failed[key(p)], now, RETRY_FAILED_MS);
  });
}

/** What the background fetch should do now, given this tab's cache, what browser storage holds
 *  (another tab may have saved since), and the pairs the screen needs:
 *  - "publish": storage brought in new rates; show them first (the screen then works out what is
 *    still missing, and the next merge adds nothing, so this can't repeat);
 *  - "wait": paused, offline, or nothing worth asking for yet (`retryAt` says when that may change);
 *  - "fetch": ask for what's missing, starting from the merged cache. */
export type FetchStart =
  | { kind: "publish"; cache: RateHistoryCache }
  | { kind: "wait"; retryAt: number | null }
  | { kind: "fetch"; start: RateHistoryCache };

export function planFetchStart(mine: RateHistoryCache, stored: RateHistoryCache, need: readonly RatePair[], now: number, online: boolean): FetchStart {
  const start = mergeCaches(stored, mine, now);
  if (rateCount(start) > rateCount(mine)) return { kind: "publish", cache: start };
  if (!online || isPaused(start, now) || stillWanted(start, need, now).length === 0) return { kind: "wait", retryAt: nextRetryAt(start, need, now) };
  return { kind: "fetch", start };
}

/** When a wait may end on its own: the pause running out, or the first recently failed pair
 *  becoming retryable (not before the pause ends). Null when nothing is held back by a failure. */
export function nextRetryAt(c: RateHistoryCache, need: readonly RatePair[], now: number): number | null {
  let at = Number.POSITIVE_INFINITY;
  const paused = isPaused(c, now);
  if (paused) at = c.pausedUntil;
  for (const p of need) {
    const f = c.failed[key(p)];
    if (within(f, now, RETRY_FAILED_MS) && !holds(c, p)) at = Math.min(at, f! + RETRY_FAILED_MS);
  }
  if (at === Number.POSITIVE_INFINITY) return null;
  return paused ? Math.max(at, c.pausedUntil) : at;
}

/** Fetch the wanted pairs into a copy of the cache: newest ranges first, any that failed before
 *  last (so a range that keeps failing can't hold the rest back), one request at a time, at least
 *  REQUEST_GAP_MS apart (also across runs, via `pace`). */
export async function fetchMissingRates(
  cache: RateHistoryCache,
  pairs: readonly RatePair[],
  now: number,
  fetchImpl: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = sleep,
  pace: Pacer = pacer,
): Promise<RateHistoryCache> {
  const next: RateHistoryCache = {
    rates: { ...cache.rates },
    empty: { ...cache.empty },
    failed: { ...cache.failed },
    pausedUntil: cache.pausedUntil,
  };
  const want = stillWanted(cache, pairs, now);
  if (want.length === 0 || isPaused(cache, now)) return next;
  const failedBefore = (g: RatePair[]): number => (g.some((p) => cache.failed[key(p)] !== undefined) ? 1 : 0);
  const groups = clusterPairs(want)
    .reverse()
    .map((g, i) => ({ g, i }))
    .sort((x, y) => failedBefore(x.g) - failedBefore(y.g) || x.i - y.i)
    .map((x) => x.g)
    .slice(0, MAX_REQUESTS);
  let streak = 0;
  for (const group of groups) {
    await nextSlot(pace, wait);
    // Only listed currencies reach here (stillWanted), so the source never rejects the request
    // for an unknown one.
    const quotes = [...new Set(group.map((p) => p.currency))].sort().join(",");
    // Start a week early so the first date has a publishing day before it. A range the source
    // has nothing for comes back as an empty list, not an error.
    const from = addDaysIso(group[0]!.date, -NEAR_DAYS - 1);
    const url = `${HISTORY_ENDPOINT}?from=${from}&to=${group[group.length - 1]!.date}&base=USD&quotes=${quotes}`;
    let got: RateHistory;
    try {
      // A failed or stalled request, or a list with nothing usable (empty, or rows in a shape it
      // doesn't read), throws: retried soon, never recorded as "no rate exists".
      got = pickRates(await getJson(fetchImpl, url), group);
    } catch {
      for (const p of group) next.failed[key(p)] = now;
      if (++streak >= FAIL_STREAK) {
        next.pausedUntil = now + RETRY_FAILED_MS;
        return next;
      }
      continue;
    }
    streak = 0;
    for (const p of group) {
      const v = got[p.date]?.[p.currency];
      if (v !== undefined) next.rates[p.date] = { ...next.rates[p.date], [p.currency]: v };
      else next.empty[key(p)] = now;
      delete next.failed[key(p)];
    }
  }
  return next;
}

/** The Web Locks a fetch can hold (just the part used, so a test can pass its own). */
export interface FetchLocks {
  request(name: string, options: { ifAvailable: true }, cb: (lock: unknown) => Promise<boolean>): Promise<boolean>;
}

/** Run `fetch` only if no other tab of this site is fetching past rates right now. True when it
 *  ran; false when another tab holds the lock (its results reach this tab through storage, so
 *  nothing is asked twice). Without Web Locks (older browsers) it simply runs. */
export async function whenNoOtherTabFetches(
  fetch: () => Promise<void>,
  locks: FetchLocks | undefined = (globalThis as { navigator?: { locks?: FetchLocks } }).navigator?.locks,
): Promise<boolean> {
  if (!locks || typeof locks.request !== "function") {
    await fetch();
    return true;
  }
  return locks.request(FETCH_LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await fetch();
    return true;
  });
}
