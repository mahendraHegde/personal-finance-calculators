// What a device deleted, remembered, so a merge can ask instead of bringing it back (BUG-03, BUG-04).
//
// A merge keeps every record either side has, because without a record of deletions "deleted on
// that device" and "not seen on that device yet" look the same. So each device keeps the records it
// deleted, or removed by restoring a backup, with the time, and its snapshots carry that list as an
// extra field. A merge then shows such a record with a choice, and loading at start-up stops to ask.
//
// Older copies of the app don't know the field: they ignore it when they read a snapshot and leave it
// out when they write one. Deletions made by such a copy are not known, so those records still come
// back in a merge, as before.
//
// Kept to the newest DELETION_CAP entries. A record that exists is never in the list: re-creating it
// (same id) takes it out, and every list is cleaned against the data it goes with.

import type { Keyed } from "./diff";

export interface Deletion {
  collection: string;
  id: string;
  /** When it was deleted: ISO time, on the clock of the device that deleted it. */
  at: string;
}

/** How many deletions a device remembers. A family's yearly deletions fit many times over; an import
 *  of thousands of rows undone at once keeps only the newest this many. */
export const DELETION_CAP = 3000;

/** One record across collections, the same shape as a merge conflict's key. */
export const deletionKey = (collection: string, id: string): string => `${collection}:${id}`;

/** Several lists as one: one entry per record (the latest time wins), records that `present` says
 *  exist left out, newest first, at most DELETION_CAP. Entries that aren't well formed are dropped,
 *  since a list can come from another device: never throws. */
export function combineDeletions(
  lists: readonly unknown[],
  present?: (collection: string, id: string) => boolean,
): Deletion[] {
  const byKey = new Map<string, { d: Deletion; t: number }>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list as unknown[]) {
      if (!raw || typeof raw !== "object") continue;
      const { collection, id, at } = raw as Record<string, unknown>;
      if (typeof collection !== "string" || collection === "" || typeof id !== "string" || id === "") continue;
      if (typeof at !== "string") continue;
      const t = Date.parse(at);
      if (!Number.isFinite(t)) continue;
      if (present?.(collection, id)) continue;
      const k = deletionKey(collection, id);
      const had = byKey.get(k);
      if (!had || t > had.t) byKey.set(k, { d: { collection, id, at }, t });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.t - a.t)
    .slice(0, DELETION_CAP)
    .map((e) => e.d);
}

/** "Does this record exist in `data`?", for cleaning a list against the data it goes with. */
export function presentIn(data: Record<string, readonly Keyed[]>): (collection: string, id: string) => boolean {
  const keys = new Set<string>();
  for (const [collection, rows] of Object.entries(data)) {
    for (const r of rows) keys.add(deletionKey(collection, r.id));
  }
  return (collection, id) => keys.has(deletionKey(collection, id));
}
