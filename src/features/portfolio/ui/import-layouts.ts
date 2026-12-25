// How the person had a file's columns read, remembered on this device, so next month's file from the
// same bank or broker goes straight to the review (B35). One entry per account and set of column names, in
// localStorage: it holds column names and the words of a type or status column, no amounts.

import { pick } from "../domain/import/common";
import type { PastReading } from "../domain/import/direction";
import { isNotFinal } from "../domain/import/layout";

const KEY = "portfolio-import-layouts";
/** The newest this many are kept, under 1 KB each. */
const KEEP = 30;

export interface Layout {
  /** Which column is which, by the wizard's own names for them. */
  col: Record<string, string>;
  /** What the person said where the file left it open. */
  dayFirst?: boolean;
  comma?: boolean;
  /** Each status there was, and whether its rows were imported. */
  status?: Record<string, boolean>;
  /** Which way the rows went (`pastReading` in domain/import/direction.ts). */
  past?: PastReading;
  /** What the words of a broker file's type column mean, as far as the person said. */
  actions?: Record<string, string>;
}

type Stored = [key: string, layout: Layout][];

/** `kind` of import, the account the file is for ("" when a column says it), and its column names. */
export const layoutKey = (kind: "bank" | "broker", accountId: string, headers: readonly string[]): string => JSON.stringify([kind, accountId, ...headers]);

function read(): Stored {
  try {
    const all: unknown = JSON.parse(globalThis.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(all) ? (all as Stored) : [];
  } catch {
    return []; // storage blocked, or something else wrote there: nothing is remembered
  }
}

/** The layout remembered for `key`, when every column it names is still in the file. */
export function recallLayout(key: string, headers: readonly string[]): Layout | undefined {
  const layout = read().find(([k]) => k === key)?.[1];
  const cols = layout && typeof layout === "object" ? layout.col : undefined;
  return cols && Object.values(cols).every((c) => c === "" || headers.includes(c)) ? layout : undefined;
}

/** The statuses to leave out: as the last file had them, and for a new one going by its word. */
export const skippedStatuses = (statuses: readonly string[], last: Layout | null): ReadonlySet<string> =>
  new Set(statuses.filter((v) => !(pick(last?.status, v) ?? !isNotFinal(v))));

/** What to remember of them, next to those of the files before. */
export const statusesToKeep = (statuses: readonly string[], skipped: ReadonlySet<string>, last: Layout | null): Record<string, boolean> => ({
  ...last?.status,
  ...Object.fromEntries(statuses.map((v) => [v, !skipped.has(v)])),
});

export function rememberLayout(key: string, layout: Layout): void {
  try {
    const rest = read().filter(([k]) => k !== key);
    globalThis.localStorage.setItem(KEY, JSON.stringify([[key, layout], ...rest].slice(0, KEEP)));
  } catch {
    // Storage full or blocked: the next import asks again.
  }
}
