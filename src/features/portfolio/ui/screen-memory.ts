// What each screen was set to show (its filters, period, sort, search, the panels and sections
// opened, "show balances"), kept in memory while the page stays open. Leaving a tab removes its
// screen, so without this every filter went back to its default on the next visit.
//
// Nothing here is saved or synced: a reload, or closing the app, starts every screen afresh, and
// the eye-hidden figures are hidden again. Forms, dialogs, the item being edited and "Load more"
// paging are not kept: they belong to one visit. A kept filter can name a person, account or
// category that has since gone; every filter already reduces its picks to what exists now
// (`effectiveChoice`), so such a pick drops out instead of hiding everything.

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

const kept = new Map<string, unknown>();

/** The value kept under `key`, else `initial` (called only then, when it is a function). */
export function keptValue<T>(key: string, initial: T | (() => T)): T {
  if (kept.has(key)) return kept.get(key) as T;
  return typeof initial === "function" ? (initial as () => T)() : initial;
}

/** Keep `value` under `key` until the page reloads. */
export function keepValue(key: string, value: unknown): void {
  kept.set(key, value);
}

/** Forget what is kept under `keys`, so those settings start from their defaults on the next
 *  visit. With no keys, forget everything (for tests: a reload does the same in the app). */
export function forgetKept(keys?: readonly string[]): void {
  if (keys === undefined) kept.clear();
  else for (const k of keys) kept.delete(k);
}

/** The Investments list's kept settings that can hide a holding: its search, its filters and
 *  Active or Closed. The Dashboard's fixed deposit link forgets them, so the deposits it points
 *  at are on show when the list opens, as on any visit before settings were kept. */
export const HOLDINGS_LIST_KEYS = {
  search: "investments.search",
  filter: "investments.filter",
  status: "investments.status",
} as const;

/** `useState` whose value outlives the screen: it starts from what was kept under `key` on an
 *  earlier visit, and each committed change is kept for the next one. `key` names one setting of
 *  one screen ("expenses.filter"); a screen exists once, so keys never collide. `T` must not be a
 *  function type, as with `useState`'s lazy start. */
export function useKeptState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => keptValue(key, initial));
  // After the commit, so only a value the screen actually showed is kept.
  useEffect(() => {
    keepValue(key, value);
  }, [key, value]);
  return [value, setValue];
}
