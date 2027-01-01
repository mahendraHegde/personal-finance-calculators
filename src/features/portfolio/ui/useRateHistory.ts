// React glue for past exchange rates: the device-local cache as a shared store, and a background
// fetch of whatever the returns on screen are still missing. One fetch at a time across every
// screen and every open tab; nothing runs while offline, while paused after a failure, or when
// nothing is missing. It wakes again by itself when the connection comes back, a failure's wait
// runs out, or another tab saves rates.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { neededRates, rateIsExact, snapshotDates, withRateHistory, type RateHistory, type RatePair } from "../domain/fx-history";
import type { RateExact } from "../domain/holdings";
import {
  fetchMissingRates,
  loadRateCache,
  mergeCaches,
  planFetchStart,
  RATE_CACHE_KEY,
  saveRateCache,
  whenNoOtherTabFetches,
  type RateHistoryCache,
} from "../services/fx-history-service";
import type { FxTable } from "../../../lib/money/currency";
import type { FxRateSnapshot } from "../model/types";

let cache: RateHistoryCache | null = null;
let inflight: Promise<void> | null = null;
/** Bumped to make every screen re-check what to fetch (back online, a wait ran out). */
let wakeCount = 0;
let wakeTimer: { at: number; id: ReturnType<typeof setTimeout> } | null = null;
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};
const current = (): RateHistoryCache => (cache ??= loadRateCache());
const isFetching = (): boolean => inflight !== null;
const wakes = (): number => wakeCount;
const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const wake = (): void => {
  wakeTimer = null;
  wakeCount++;
  notify();
};
/** Wake at `at` (ms since epoch), keeping only the earliest pending wake. */
const wakeAt = (at: number): void => {
  if (wakeTimer && wakeTimer.at <= at) return;
  if (wakeTimer) clearTimeout(wakeTimer.id);
  wakeTimer = { at, id: setTimeout(wake, Math.max(0, at - Date.now()) + 1000) };
};
/** Another tab fetching: look again after this long even if it never saves (closed mid-fetch). */
const OTHER_TAB_RECHECK_MS = 60_000;
if (typeof window !== "undefined") {
  window.addEventListener("online", wake);
  // Another tab saved rates: pick them up (and fetch whatever is still missing).
  window.addEventListener("storage", (e) => {
    if (e.key === RATE_CACHE_KEY) wake();
  });
}

/** Past rates for the dated foreign amounts in `points` (from `holdingRatePoints`,
 *  `accountRatePoints` and `historyRatePoints`), fetching any that are missing. Null points: nothing is on screen. */
export function useRateHistory(
  points: readonly RatePair[] | null,
  base: string,
  fxRates: readonly FxRateSnapshot[],
  asOf: string,
): { history: RateHistory; fetching: boolean } {
  const c = useSyncExternalStore(subscribe, current);
  const fetching = useSyncExternalStore(subscribe, isFetching);
  const woken = useSyncExternalStore(subscribe, wakes);
  const snaps = snapshotDates(fxRates);
  const need = useMemo(() => (points ? neededRates(points, base, c.rates, snaps, asOf) : null), [points, base, c.rates, snaps, asOf]);
  useEffect(() => {
    if (!need || need.length === 0 || inflight) return;
    // Never let a surprise here (storage, a corrupted cache) take the screen down with it.
    try {
      const now = Date.now();
      const online = typeof navigator === "undefined" || navigator.onLine !== false;
      const next = planFetchStart(current(), loadRateCache(), need, now, online);
      if (next.kind === "publish") {
        cache = next.cache;
        notify();
        return;
      }
      if (next.kind === "wait") {
        if (next.retryAt !== null) wakeAt(next.retryAt);
        return;
      }
      inflight = whenNoOtherTabFetches(async () => {
        const done = await fetchMissingRates(next.start, need, now);
        // Join whatever another open tab saved meanwhile, so neither overwrites the other.
        cache = mergeCaches(loadRateCache(), done, Date.now());
        saveRateCache(cache);
      })
        .then((ran) => {
          // Another tab is fetching: its save wakes this one; this is only the fallback.
          if (!ran) wakeAt(Date.now() + OTHER_TAB_RECHECK_MS);
        })
        .catch(() => {})
        .finally(() => {
          // Clear BEFORE notifying: the re-render it causes may need the next batch (more than one
          // run's worth, or a card opened meanwhile), and must not find a fetch still "in flight".
          inflight = null;
          notify();
        });
      notify(); // every screen shows "fetching"
    } catch {
      // Nothing fetched this time; the next change or wake tries again.
    }
  }, [need, woken]);
  return { history: c.rates, fetching };
}

/** The rate lookup and exactness test that returns and net worth over time use, from the past rates and the live cache. */
export function returnsFx(
  fxAt: (date: string) => FxTable,
  history: RateHistory,
  base: string,
  fxRates: readonly FxRateSnapshot[],
  asOf: string,
): { fxAt: (date: string) => FxTable; exact: RateExact } {
  const snaps = snapshotDates(fxRates);
  return {
    fxAt: withRateHistory(fxAt, history, base, snaps, asOf),
    exact: (date, ccy) => rateIsExact(history, snaps, date, ccy, fxRates),
  };
}
