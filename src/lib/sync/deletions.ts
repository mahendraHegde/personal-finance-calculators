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
// Kept to DELETION_CAP entries: the newest, but the rows of an undone import only fill the room the
// others leave (BUG-100). An import's rows are in a file and can be read in again; what a person
// deleted by hand is known nowhere else. What became of marks (`ROW_MARK`) has the room that is left
// then, or MARK_ROOM places of its own, and cutting that forgets no deletion. A record that exists is
// never in the list: re-creating it (same id) takes it out, and every list is cleaned against the data
// it goes with.
//
// What the cap cuts off is forgotten, and a forgotten deletion looks like "not seen yet" again. So
// the newest time among the entries cut is remembered beside the list (`deletionsForgottenBefore`
// in the settings and in each snapshot): a record that comes in from another device, last changed
// at or before that time or never stamped, may be one that was deleted, and is shown as such rather
// than loaded by itself.
//
// The list is about the data of one folder, so it doesn't go along to another folder, nor into a
// backup. What the next import of a file has to know does (`ROW_DELETED`, BUG-70). To another folder goes
// also that these records were deleted before (`DELETED_BEFORE`), so that the device asks before it loads one.

import type { Keyed } from "./diff";

export interface Deletion {
  collection: string;
  id: string;
  /** When it was deleted: ISO time, on the clock of the device that deleted it. */
  at: string;
  /** An import undone deleted it, alone at its time: several with one time say so by themselves. Also on a
   *  recurring payment that a restore from before its rule took away with that, or that went as the person said
   *  that another entry is the same payment. An older version drops this when it rewrites the list, and the
   *  entry then reads as deleted by hand. */
  undone?: true;
  /** Rows of imported files that the entry stood for besides its own (`importedAs`) when it was
   *  deleted. The next import of the file knows those of one deleted by hand as deleted too, and a merge
   *  keeps a copy that stands for another row (`findDeletions`). An older version drops this when it
   *  rewrites the list, and those rows then read as new. */
  rows?: string[];
}

/** In place of a collection: an import made an entry stand for row `id` of its file (`importedAs`) at the
 *  time `at`. With `undone` that was undone. An undo marks only the ones it knows of, so of two devices
 *  that imported one file, the undo on one doesn't take the other's mark. Version 1.1.0 skips these in a
 *  snapshot, and drops them from a device's own list with its next load, merge or restore there. */
export const ROW_MARK = "importedAs";
/** In a list that the cap made leave out some that were given. What it doesn't say of a row may be one of
 *  them, so with such a list no other one's word that the row was undone counts. */
const MARKS_CUT: Deletion = { collection: ROW_MARK, id: "cut", at: new Date(0).toISOString() };

/** In place of a collection: row `id` of a file was deleted by hand (`rowsByHand`). Imports go by it, and a
 *  device asks before it loads such a row again (`rowsBack` in ./merge). A merge looks a record up by its
 *  collection, so it never offers to delete one for this. Out of the list once a
 *  record is the row or stands for it, or something later is known of it, as an undo. These have
 *  DELETION_CAP places of their own, and cutting one forgets no deletion. Version 1.1.0 does with them what
 *  it does with marks. */
export const ROW_DELETED = "deletedRow";

/** In place of a collection: a record that was deleted before the device changed folders. `id` is its
 *  `deletionKey`. Read only before a snapshot is loaded by itself (`everDeleted`): a merge never offers
 *  to delete one for this, and an import takes such a row in again. Out of the list once the record exists.
 *  These have DELETION_CAP places of their own too. Version 1.1.0 does with them what it does with marks; while
 *  they are in the list of a device that it runs on they take up its places, and it then asks about what it cut. */
export const DELETED_BEFORE = "deletedBefore";
/** The id of the entry that says up to when some may be missing: the newest time that the cap of these cut off,
 *  or that the list of the folder before had forgotten. */
const BEFORE_CUT = "cut";

/** The rows of imported files that `record` stands for besides its own. */
export const rowsOf = (record: Keyed): string[] => ((record as { importedAs?: string[] }).importedAs ?? []).filter((id) => id !== record.id);

/** Every row that one of `records` is, or stands for. */
export const rowsIn = (records: readonly Keyed[]): Set<string> => new Set(records.flatMap((r) => [r.id, ...rowsOf(r)]));

/** The rows that were taken off the entry that stood for them, going by the lists of both devices: undone,
 *  and given by no import that wasn't. */
export function marksOff(...lists: readonly unknown[]): ReadonlySet<string> {
  const marks = combineDeletions(lists).filter((d) => d.collection === ROW_MARK);
  const given = new Set(marks.filter((d) => !d.undone).map((d) => d.id));
  return new Set(marks.filter((d) => d.undone && !given.has(d.id)).map((d) => d.id));
}

/** How many deletions a device remembers. A family's yearly deletions fit many times over; of an
 *  import of thousands of rows undone at once, only as many as fit beside them. */
export const DELETION_CAP = 3000;
/** The places that marks (`ROW_MARK`) have of their own beside those: a list full of deletions, as after the
 *  undo of a big file, would leave them none, and no undo of an import could then take its marks off. */
export const MARK_ROOM = 1000;

/** An entry as a snapshot has it. */
export type SentDeletion = Omit<Deletion, "at"> & { at: string | number };
/** `list` for a snapshot: the time of an entry that deletes nothing is a number there. Version 1.1.0 keeps the
 *  newest DELETION_CAP entries of what it reads, whatever they are, and would lose a deletion for each. One
 *  whose time is no text it skips. */
export const sent = (list: readonly Deletion[]): SentDeletion[] => list.map((d) => (deletesNothing(d) ? { ...d, at: Date.parse(d.at) } : d));
const deletesNothing = (d: { collection: string }): boolean => d.collection === ROW_MARK || d.collection === ROW_DELETED || d.collection === DELETED_BEFORE;

/** The ids of rows read from a file (`domain/import`). Several deleted at the same moment are an
 *  import undone, as an undo writes all of its deletions with one time. One on its own (`deletedAt`) was
 *  deleted by hand, unless it is marked (`Deletion.undone`). A holding deleted by hand takes its imported
 *  trades along at one time too: those give way like undone ones, the holding's own entry doesn't. */
export const IMPORTED_ROW = /^(imptxn|import):/;

/** One record across collections, the same shape as a merge conflict's key. */
export const deletionKey = (collection: string, id: string): string => `${collection}:${id}`;

/** The sale in the id of a value typed for what it left (`domain/sale`). By the id's fixed parts, and all of
 *  what follows them is the sale's id: one imported id can be the start of another. */
export const saleInId = (id: string): string | undefined => /^rest-[0-9a-f-]{36}:(.+)$/s.exec(id)?.[1];

/** What was deleted at each moment, for telling one thing from several. A sale takes the values typed for
 *  what it left along in its write: that is one thing. Marks (`ROW_MARK`) delete nothing, nor do `ROW_DELETED` and `DELETED_BEFORE`. */
export function deletedAt<T extends string | number>(list: Iterable<{ collection: string; id: string; at: T }>): ReadonlyMap<T, ReadonlySet<string>> {
  const times = new Map<T, Set<string>>();
  for (const { collection, id, at } of list) if (!deletesNothing({ collection })) times.set(at, (times.get(at) ?? new Set<string>()).add(deletionKey(collection, saleInId(id) ?? id)));
  return times;
}

/** For each record and row of a file, when it was last deleted, or a mark for it undone. */
const lastSaid = (list: readonly Deletion[]): ReadonlyMap<string, number> => {
  const last = new Map<string, number>();
  for (const { collection, id, at, undone, rows } of list) {
    if ((collection === ROW_MARK && !undone) || collection === DELETED_BEFORE) continue;
    const t = new Date(at).getTime();
    for (const x of [id, ...(rows ?? [])]) last.set(x, Math.max(t, last.get(x) ?? t));
  }
  return last;
};

/** Tells of each entry of `list` whether a person deleted that one thing. A group with one time is an import
 *  undone, or an account deleted with its entries, and a single one that an undo deleted is marked. `list` can be
 *  those of two devices: an older version leaves the mark out of the one that it wrote. `never`: a record that
 *  no undo deletes, so in a group it was deleted too. */
export function deletedByHand(list: readonly Deletion[], never: (d: Deletion) => boolean = () => false): (d: Deletion) => boolean {
  let times: ReturnType<typeof deletedAt> | undefined;
  const key = (d: Deletion): string => `${deletionKey(d.collection, d.id)}@${d.at}`;
  const marked = new Set(list.flatMap((d) => (d.undone && !deletesNothing(d) ? [key(d)] : [])));
  return (d) => !(marked.size > 0 && marked.has(key(d))) && (never(d) || (times ??= deletedAt(list)).get(d.at)?.size === 1);
}

/** The records and rows of files that a person deleted one by one (`deletedByHand`), each with the collection it
 *  was in, a sale with the values typed for what it left as one (`deletedAt`). What became
 *  of a row later counts: one that was brought back and undone isn't here. */
export function byHand(list: readonly Deletion[]): Deletion[] {
  const [one, last] = [deletedByHand(list), lastSaid(list)];
  return list
    .filter((d) => d.collection === ROW_DELETED || (!deletesNothing(d) && one(d)))
    .flatMap(({ collection, id, at, rows }) => [id, ...(rows ?? [])].filter((x) => !(last.get(x)! > Date.parse(at))).map((x) => ({ collection, id: x, at })));
}

/** The rows of files that `list` (untrusted) says were deleted by hand, for where the list itself can't go:
 *  see ROW_DELETED. `at`: said again at that time. */
export const rowsByHand = (list: unknown, at?: string): Deletion[] =>
  byHand(combineDeletions([list])).flatMap((d) => (IMPORTED_ROW.test(d.id) ? [{ collection: ROW_DELETED, id: d.id, at: at ?? d.at }] : []));

/** What `list` (untrusted) says was deleted, for another folder: see DELETED_BEFORE. `forgotten`: up to when that
 *  list may have forgotten some (`deletionsForgottenBefore`). */
export const deletedBefore = (list: unknown, forgotten?: string): Deletion[] => [
  ...combineDeletions([list]).flatMap((d): Deletion[] => {
    if (d.collection === DELETED_BEFORE) return [d];
    return deletesNothing(d) ? [] : [{ collection: DELETED_BEFORE, id: deletionKey(d.collection, d.id), at: d.at, ...(d.rows ? { rows: d.rows } : {}) }];
  }),
  ...(forgotten === undefined ? [] : [{ collection: DELETED_BEFORE, id: BEFORE_CUT, at: forgotten }]),
];

/** `list` for the question before a load (`rowsBack` in ./merge): what was deleted before a change of folder
 *  (`DELETED_BEFORE`) as the deletion it was. */
export const everDeleted = (list: readonly Deletion[]): Deletion[] =>
  list.flatMap((d): Deletion[] => {
    if (d.collection !== DELETED_BEFORE) return [d];
    const colon = d.id.indexOf(":");
    return d.id === BEFORE_CUT ? [] : [{ ...d, collection: d.id.slice(0, colon), id: d.id.slice(colon + 1) }];
  });

/** Up to when records deleted before the device changed folders may be missing in `list`. */
export const beforeForgotten = (list: readonly Deletion[]): string | undefined => list.find((d) => d.collection === DELETED_BEFORE && d.id === BEFORE_CUT)?.at;

/** Several lists as one: one entry per record (the latest time wins; see `ROW_MARK`), records that `present` says
 *  exist left out, newest first, at most DELETION_CAP (see the top for which), or `cap` to look something up in
 *  them. Entries that aren't well formed are dropped, since a list can come from another device: never throws. */
export function combineDeletions(
  lists: readonly unknown[],
  present?: (collection: string, id: string) => boolean,
  cap?: number,
): Deletion[] {
  return combineDeletionsCut(lists, present, cap).list;
}

/** `combineDeletions`, and the newest time among the entries the cap cut off (`cutAt`), when any:
 *  those deletions are no longer listed. */
export function combineDeletionsCut(
  lists: readonly unknown[],
  present?: (collection: string, id: string, undone: boolean) => boolean,
  cap: number = DELETION_CAP,
): { list: Deletion[]; cutAt?: string } {
  const byKey = new Map<string, { d: Deletion; t: number }>();
  const read: { collection: string; id: string; at: number }[] = []; // every one, left out below or not
  const marksCut: Set<string>[] = []; // of each list with MARKS_CUT, the rows that it says something of
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const marked = new Set<string>();
    for (const raw of list as unknown[]) {
      if (!raw || typeof raw !== "object") continue;
      const { collection, id, at, undone, rows } = raw as Record<string, unknown>;
      if (typeof collection !== "string" || collection === "" || typeof id !== "string" || id === "") continue;
      if (typeof at !== "string" && typeof at !== "number") continue;
      const t = new Date(at).getTime();
      if (!Number.isFinite(t)) continue;
      const k = deletionKey(collection, collection === ROW_MARK ? `${id}@${t}` : id);
      // What becomes of a mark deletes nothing.
      if (collection === ROW_MARK) marked.add(id);
      read.push({ collection, id, at: t });
      if (present?.(collection, id, undone === true)) continue;
      const had = byKey.get(k);
      const stoodFor = Array.isArray(rows) ? rows.filter((x): x is string => typeof x === "string") : [];
      if (had && t < had.t) continue;
      // The same deletion in two lists: an older copy of the app dropped the mark or the rows of one, or a
      // merge that carried it out knew more rows (`carriedOut`).
      const same = had && t === had.t ? had.d : undefined;
      const known = [...new Set([...(same?.rows ?? []), ...stoodFor])];
      byKey.set(k, { d: { collection, id, at: typeof at === "string" ? at : new Date(t).toISOString(), ...(undone === true || same?.undone ? { undone: true } : {}), ...(known.length > 0 ? { rows: known } : {}) }, t });
    }
    if (marked.has(MARKS_CUT.id)) marksCut.push(marked);
  }
  const mark = (e: { d: Deletion }): boolean => e.d.collection === ROW_MARK;
  const unsure = (e: { d: Deletion }): boolean => mark(e) && (e.d.id === MARKS_CUT.id || (e.d.undone === true && marksCut.some((rows) => !rows.has(e.d.id))));
  const last = lastSaid([...byKey.values()].map((e) => e.d));
  const all = [...byKey.values()].filter((e) => !unsure(e)).sort((a, b) => b.t - a.t);
  const sorted = all.filter((e) => mark(e) || !deletesNothing(e.d));
  const before = all.filter((e) => e.d.collection === DELETED_BEFORE);
  const rowsGone = all.filter((e) => e.d.collection === ROW_DELETED && !(last.get(e.d.id)! > e.t)).slice(0, cap);
  const lost = new Set<string>();
  const atTime = deletedAt(read);
  const several = (e: { t: number }): boolean => atTime.get(e.t)!.size > 1;
  // A typed entry that stood for rows: the rows can be read in again, the entry can't. So the cap keeps it with the others.
  const typed = (e: { d: Deletion }): boolean => e.d.rows !== undefined && !IMPORTED_ROW.test(e.d.id);
  const undone = (e: { d: Deletion; t: number }): boolean => !mark(e) && !typed(e) && (e.d.undone === true || (IMPORTED_ROW.test(e.d.id) && several(e)));
  let kept = sorted;
  let cutAt: string | undefined;
  if (sorted.length > cap) {
    const deleted = [...sorted.filter((e) => !undone(e) && !mark(e)), ...sorted.filter(undone)].slice(0, cap);
    const room = new Set([...deleted, ...sorted.filter(mark).slice(0, Math.max(MARK_ROOM, cap - deleted.length))]);
    for (const e of sorted) if (mark(e) && !e.d.undone && !room.has(e)) lost.add(e.d.id);
    // Of a row that one was given for and cut, that another one was undone must not be what is left.
    kept = sorted.filter((e) => room.has(e) && !(mark(e) && e.d.undone && lost.has(e.d.id)));
    cutAt = sorted.find((e) => !room.has(e) && !mark(e))?.d.at; // newest first, so the newest one cut
  }
  // The last one left of several is marked, or its row, or those it stood for, would read as deleted by hand.
  const left = deletedAt(kept.map((e) => ({ ...e.d, at: e.t })));
  const list = kept.map((e) => (left.get(e.t)?.size === 1 && (undone(e) || (typed(e) && several(e))) ? { ...e.d, undone: true as const } : e.d));
  if (marksCut.length + lost.size > 0) list.push(MARKS_CUT);
  for (const e of rowsGone) list.push(e.d);
  // Newest first, so the first one over the cap is the newest of those cut, if none was before.
  const records = before.filter((e) => e.d.id !== BEFORE_CUT);
  const missing = [...before.filter((e) => e.d.id === BEFORE_CUT), ...records.slice(cap, cap + 1)].sort((a, b) => b.t - a.t)[0];
  for (const e of records.slice(0, cap)) list.push(e.d);
  if (missing) list.push({ collection: DELETED_BEFORE, id: BEFORE_CUT, at: missing.d.at });
  return cutAt === undefined ? { list } : { list, cutAt };
}

/** How far past this device's clock a "forgotten up to" time may be and still count. */
const FORGOTTEN_CLOCK_SLACK_MS = 24 * 60 * 60 * 1000;

/** The latest of several "deletions forgotten up to" times, each read as untrusted: one that is not
 *  a string holding a readable time is ignored, and so is one more than a day past this device's
 *  clock. The time only ever moves later, so a device whose clock ran far ahead would otherwise win
 *  for good, and every real time after it would be lost. Undefined when none counts. */
export function laterForgotten(...times: readonly unknown[]): string | undefined {
  const latest = Date.now() + FORGOTTEN_CLOCK_SLACK_MS;
  let best: { at: string; t: number } | undefined;
  for (const at of times) {
    if (typeof at !== "string") continue;
    const t = Date.parse(at);
    if (!Number.isFinite(t) || t > latest) continue;
    if (!best || t > best.t) best = { at, t };
  }
  return best?.at;
}

/** The entries of a list that `record` takes out of it by being there. */
export const keysOf = (collection: string, record: Keyed): string[] => [deletionKey(collection, record.id), ...[record.id, ...rowsOf(record)].filter((id) => IMPORTED_ROW.test(id)).map((id) => deletionKey(ROW_DELETED, id))];

/** The one of `keysOf` that takes an entry out of a list. */
export const goneBy = (collection: string, id: string): string => (collection === DELETED_BEFORE ? id : deletionKey(collection, id));

/** "Does this record exist in `data`?", for cleaning a list against the data it goes with. A row of a file
 *  (`ROW_DELETED`) does when a record is it or stands for it. */
export function presentIn(data: Record<string, readonly Keyed[]>): (collection: string, id: string) => boolean {
  const keys = new Set<string>();
  for (const [collection, rows] of Object.entries(data)) {
    for (const r of rows) for (const key of keysOf(collection, r)) keys.add(key);
  }
  return (collection, id) => keys.has(goneBy(collection, id));
}
