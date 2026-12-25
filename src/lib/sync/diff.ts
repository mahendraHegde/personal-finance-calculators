// Generic, app-agnostic dataset diff. Used to show the user exactly what an
// incoming Drive snapshot will change *before* it replaces local data.
//
// A dataset is a map of collection-name → array of {id}-keyed records — the
// same shape StorageAdapter.exportAll() produces — so this works for the
// portfolio app, the FIRE calculator, or anything else.

export interface Keyed {
  id: string;
}

export interface Modified<T> {
  id: string;
  before: T;
  after: T;
  /** Top-level field names that differ. */
  changes: string[];
}

export interface CollectionDiff<T> {
  added: T[];
  removed: T[];
  modified: Array<Modified<T>>;
}

export interface DatasetDiff {
  collections: Record<string, CollectionDiff<Keyed>>;
  summary: { added: number; removed: number; modified: number; changed: boolean };
}

/** Stable stringify (sorted keys) so field order never causes false diffs. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        sorted[k] = (v as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return v;
  });
}

/** Fields that record when or by whom a row was written, not what it says. The review and the
 *  merge share this set. A row that differs only in these is the same row: counting it as changed
 *  showed a review with nothing in it, kept a pure addition from loading by itself, and in the
 *  merge manufactured dozens of "conflicts" whose two options rendered identically (two devices
 *  each writing the same autopay transfer, which has a fixed id). So does the same trade file
 *  imported on two devices: each entry has a fixed id and its own `createdAt` (BUG-86). */
export const BOOKKEEPING: ReadonlySet<string> = new Set(["updatedAt", "editedAt", "createdAt", "author"]);

/** Which rows of files a record stands for, and the names files use for it: a merge gives both copies the
 *  marks of either. And what a wallet value says of its amount (the wallet it is from, the holdings it was
 *  kept beside): that stays with the copy that is kept. So they are never a choice there. The review lists
 *  them: loading takes them over. */
export const MARKS: ReadonlySet<string> = new Set(["importedAs", "importSymbols", "readFrom", "keptWith"]);

/** `false` and "field absent" mean the same thing for the app's optional on/off fields
 *  (`archived`, `excludeFromBalance`, and the rest: none of them means "on" when absent). One code
 *  path writes an explicit `archived: false` (un-archiving) while every other copy omits the key.
 *  The review and the merge share this rule: the merge used it and the review did not, so the
 *  review listed as changed a record the merge then called identical.
 *  It goes by the value, for every top-level field of every record (nested values are compared as
 *  they are). So a new top-level on/off field must also mean "off" when absent: one meaning "on"
 *  would have its change to `false` hidden from the review, the merge and the start-up auto-load.
 *
 *  An empty `note` is no note (BUG-32): nothing goes by the difference (the import lists only leave
 *  out their "No note" for it). Only that field: an empty name is a value, and undoing an import
 *  tells other empty text from a missing field. */
export const sameEmptiness = (field: string, a: unknown, b: unknown): boolean => isUnset(field, a) && isUnset(field, b);
const isUnset = (field: string, v: unknown): boolean => v === undefined || v === false || (field === "note" && v === "");

function content(rec: Keyed): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec as unknown as Record<string, unknown>)) {
    if (BOOKKEEPING.has(k) || isUnset(k, v)) continue;
    out[k] = v;
  }
  return out;
}

function changedFields(before: Keyed, after: Keyed): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: string[] = [];
  for (const k of keys) {
    if (BOOKKEEPING.has(k)) continue;
    const a = (before as unknown as Record<string, unknown>)[k];
    const b = (after as unknown as Record<string, unknown>)[k];
    if (sameEmptiness(k, a, b)) continue;
    if (stable(a) !== stable(b)) out.push(k);
  }
  return out.sort();
}

export function diffCollections<T extends Keyed>(local: T[], remote: T[]): CollectionDiff<T> {
  const localById = new Map(local.map((r) => [r.id, r]));
  const remoteById = new Map(remote.map((r) => [r.id, r]));

  const added: T[] = [];
  const removed: T[] = [];
  const modified: Array<Modified<T>> = [];

  for (const [id, after] of remoteById) {
    const before = localById.get(id);
    if (!before) {
      added.push(after);
    } else if (stable(content(before)) !== stable(content(after))) {
      modified.push({ id, before, after, changes: changedFields(before, after) });
    }
  }
  for (const [id, before] of localById) {
    if (!remoteById.has(id)) removed.push(before);
  }
  return { added, removed, modified };
}

export function diffDatasets(
  local: Record<string, Keyed[]>,
  remote: Record<string, Keyed[]>,
): DatasetDiff {
  const names = new Set([...Object.keys(local), ...Object.keys(remote)]);
  const collections: Record<string, CollectionDiff<Keyed>> = {};
  let added = 0;
  let removed = 0;
  let modified = 0;

  for (const name of names) {
    const d = diffCollections(local[name] ?? [], remote[name] ?? []);
    collections[name] = d;
    added += d.added.length;
    removed += d.removed.length;
    modified += d.modified.length;
  }

  return {
    collections,
    summary: { added, removed, modified, changed: added + removed + modified > 0 },
  };
}
