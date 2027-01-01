// Two-sided sync reconciliation — the "git merge" for this app, minus the jargon.
//
// The sync engine refuses to push when another device advanced beyond what this one last
// synced: pushing would silently overwrite changes it never saw. Replacing local data is
// the only other option, which throws away this device's work. Neither is acceptable when
// both sides have real edits, so this module merges.
//
// The model mirrors what a version-control merge does, and what actually happens in
// practice (two devices each ADD rows — different transactions, a new account):
//
//   1. AUTO-MERGE everything that doesn't clash. A record only one side has is kept. This
//      is the overwhelming majority and needs no user involvement at all.
//   2. A record BOTH sides changed differently is a CONFLICT. It is never resolved
//      silently: it's returned for the user to choose, with a suggestion. The edit time is
//      `updatedAt`, or else `editedAt`; what the app wrote by itself isn't an edit (`writtenByApp`). With one on both copies, the newer copy is suggested;
//      with one on only one copy, that copy (the other was not saved since edit times were
//      recorded); with none, this device's.
//
//   3. A record ONE side has and the OTHER deleted is a DELETION: also never resolved silently.
//      Each device remembers what it deleted (see ./deletions) and its snapshots carry that
//      list, so the plan can tell "deleted on that device" from "not seen there yet". The
//      suggestion is to delete it, unless the record was edited after it was deleted, and no
//      choice deletes one that a record staying in the merge points at.
//
// What a merge keeps against something later, a deletion or the other copy, gets a time after that one, but as
// written by the app: keeping a record is no edit of it (`keptCopy`, `keptOver`). Without that three devices can go
// round for ever, each with a state of the record that wins over the next one's.
//
// A deletion nobody recorded (made before the record existed, by an older copy of the app, or
// pushed out of the capped list) still looks like "not seen yet": that record is kept, and comes
// back. That's the recoverable direction (delete it again), unlike silent data loss.

import { BOOKKEEPING, MARKS, sameEmptiness, type DatasetDiff, type Keyed, type Modified } from "./diff";
import { byHand, combineDeletions, deletionKey, IMPORTED_ROW, marksOff, presentIn, ROW_MARK, rowsIn, rowsOf, type Deletion } from "./deletions";

/** Which side a conflict was resolved in favour of. */
export type ConflictChoice = "mine" | "theirs";

/** One field that genuinely differs, with BOTH values — so the UI can show the user what
 *  they're actually choosing between instead of a generic summary that renders identically
 *  on both sides. */
export interface FieldDifference {
  field: string;
  mine: unknown;
  theirs: unknown;
}

export interface MergeConflict {
  /** Collection name, e.g. "transactions" — the UI turns this into a human label. */
  collection: string;
  id: string;
  /** This device's copy. */
  mine: Keyed;
  /** The other device's copy. */
  theirs: Keyed;
  /** Field names that actually differ (bookkeeping excluded), for a short summary. */
  changedFields: string[];
  /** The differing fields WITH both values — what the choice is really about. */
  differences: FieldDifference[];
  /** Pre-selected side: the newer copy when both are timestamped, the timestamped copy when only
   *  one is, else "mine". */
  suggestion: ConflictChoice;
  /** True when BOTH copies carry different timestamps and the suggestion is the newer one. */
  suggestionFromTimestamps: boolean;
  /** True when only ONE copy carries a timestamp and the suggestion is that copy. The other copy
   *  was last saved before edit times were recorded, or by an older copy of the app, which records
   *  none; the UI says so, because an edit made on such an older copy loses this default. */
  suggestionFromOneTimestamp: boolean;
  /** True when both timestamps exist and are EQUAL — the suggestion is then arbitrary, and
   *  the UI must not claim one side "was edited more recently". */
  timestampsEqual: boolean;
  /** True when both copies carry different edit times and at least one is more than a day past
   *  this device's clock: a clock was set wrong, so the times don't say which copy is newer, and
   *  the suggestion is this device's copy only because one has to be (BUG-71). Never stored. */
  clockAhead?: boolean;
}

/** Whether a record one device deleted goes, or stays. */
export type DeletionChoice = "delete" | "keep";

/** Why a deletion's choice is pre-selected:
 *  - "deleted": deleted, and not changed since: delete it.
 *  - "edited-after": changed after it was deleted: keep it.
 *  - "clock": the deletion is dated more than a day ahead of this device's clock, so which came
 *    last can't be told: keep it.
 *  - "joining" (deleted on the other device only): this device's first merge in this folder, so
 *    its rows were never in the folder to be deleted there: keep it.
 *  - "in-file": it stands for a row of an imported file (`importedAs`), the device that deleted it didn't
 *    know of that import, and no other entry stands for the row. Deleted, that money would be in no
 *    entry: keep it.
 *  - "used": a record that stays in the merge uses it (an expense's account, a trade's
 *    investment), and deleting it would leave that record pointing at nothing: kept.
 *  - "with": part of a record that stays (a trade of an investment), deleted together with it on
 *    the same device at the same moment: keep it with that record, so the record comes back
 *    whole. */
export type DeletionReason = "deleted" | "edited-after" | "clock" | "joining" | "in-file" | "used" | "with";

/** A record one device still has and the other deleted (BUG-03, BUG-04). */
export interface MergeDeletion {
  collection: string;
  id: string;
  /** The record, as the device that still has it holds it. */
  record: Keyed;
  /** "here": this device deleted it, and the other device still has it. "there": the other
   *  device deleted it, and this device still has it. */
  deletedOn: "here" | "there";
  /** When it was deleted (ISO), on the deleting device's clock. */
  at: string;
  /** The pre-selected choice: "delete" only for reason "deleted". */
  suggestion: DeletionChoice;
  reason: DeletionReason;
  /** The app wrote the record by itself, and nobody edited it (`MergeContext.byItself`). */
  byApp?: true;
  /** See `MergeContext.keptAsEdit`. */
  keptAsEdit?: true;
}

/** The records a record points at (an expense's account and category, a trade's investment), as
 *  `[collection, id]` pairs. Given by the app; the merge uses it only so that a record that stays
 *  never points at one that goes. */
export type RefsOf = (collection: string, record: Keyed) => Iterable<readonly [string, string]>;

/** What a merge knows besides the two datasets. */
export interface MergeContext {
  /** This device's own deletion list. */
  here?: readonly Deletion[];
  /** The deletion list in the other device's snapshot (empty from an older copy of the app). */
  there?: readonly Deletion[];
  /** What each record points at. Without it, nothing is kept for being used. */
  refs?: RefsOf;
  /** The record a record is part of, as `[collection, id]`: one that is deleted with it (a trade
   *  of an investment). Without it, nothing is kept for being part of a kept record. */
  partOf?: (collection: string, record: Keyed) => readonly [string, string] | undefined;
  /** This device has never pulled or merged in this folder: what the other device deleted there
   *  is suggested kept. */
  joining?: boolean;
  /** The time (ISO) to judge deletion times against, and to stamp kept records with. */
  now?: string;
  /** This device no longer lists deletions made at or before this time (ISO): its list was cut
   *  (`AppSettings.deletionsForgottenBefore`). */
  hereForgottenBefore?: string;
  /** The same for the other device, from its snapshot (absent from an older copy of the app). */
  thereForgottenBefore?: string;
  /** What a deletion at `at` means for a copy that the app wrote by itself, and nobody edited, on the
   *  device that didn't know of it: "deleted", whatever the times of the two say, or "again", as it is another
   *  one than what was deleted, and stays without a question. Undefined for any other: the times decide. That can
   *  depend on another record, so those are looked at first: `goes` tells whether the merge deletes one, as
   *  suggested. */
  byItself?: (collection: string, record: Keyed, at: string, goes: (collection: string, id: string) => boolean) => "deleted" | "again" | undefined;
  /** When this one is kept against a deletion, does it count as edited then? Without it, none does (BUG-148), but for
   *  one that is kept for a row of a file. */
  keptAsEdit?: (collection: string, record: Keyed) => boolean;
  /** Is it one that `byItself` answers for? When the app wrote it then says nothing against a deletion. */
  untouched?: (collection: string, record: Keyed) => boolean;
  /** Is a deletion of this record ever listed? One whose deletion never is (a record that doesn't
   *  travel, an automatic card payment) is never "maybe deleted". Without it, every record can be. */
  remembers?: (collection: string, id: string) => boolean;
  /** Fields of a record the app works out again by itself from the rest of the data once the merge
   *  is written (an automatic card payment's amount, from the card's charges), given both copies.
   *  Two copies that differ only in these are not a choice for the person: whichever is kept, the
   *  app then writes the same value. Without it, every field is a choice. */
  recomputed?: Recomputed;
  /** The two copies of a record with what has to be in both whichever is kept, or as they are. */
  align?: (collection: string, mine: Keyed, theirs: Keyed) => readonly [Keyed, Keyed];
}

/** See `MergeContext.recomputed`. Undefined or empty: none of the record's fields. */
export type Recomputed = (collection: string, mine: Keyed, theirs: Keyed) => ReadonlySet<string> | undefined;

/** A record one device has that the other may have deleted and no longer lists (see
 *  `mayBeForgotten`). Kept like any record only one side has; the dialog says so. */
export interface MaybeDeleted {
  collection: string;
  id: string;
  record: Keyed;
  /** "here": the other device has it, and this device may have deleted it; "there": the reverse. */
  deletedOn: "here" | "there";
}

/** A record that points at a record one device deleted. `side`: only that copy of a conflict
 *  does (the other copy may point elsewhere). */
export interface MergeUse {
  key: string;
  side?: ConflictChoice;
}

export interface MergePlan {
  /** The merged dataset with every conflict and deletion resolved by its SUGGESTION. Apply
   *  choices on top of this with `applyChoices`. */
  merged: Record<string, Keyed[]>;
  /** Records both sides changed differently: one of the two things to ask the user about. */
  conflicts: MergeConflict[];
  /** The records that differ in something that `MergeContext.align` settled, as each device has them. */
  aligned: { collection: string; mine: Keyed; theirs: Keyed }[];
  /** Records one side has and the other deleted: the other thing to ask about. */
  deletions: MergeDeletion[];
  /** What both devices list as deleted, also what neither has any more. */
  listed?: readonly Deletion[];
  /** For each record in `deletions` (by `conflictKey`), the records that point at it. */
  usedBy?: Record<string, readonly MergeUse[]>;
  /** For each record in `deletions` that is part of another one in `deletions`, deleted together
   *  with it (same device, same moment): that one's `conflictKey`. */
  wholes?: Record<string, string>;
  /** The ids of the records counted in `summary.recomputed`. */
  workedOut?: readonly string[];
  summary: {
    /** Records ONLY this device had, and the other didn't delete. Kept, but note this is not
     *  "how many of mine survive": records present on both sides are counted in
     *  `identical`/`conflicts` instead. Displaying this as "kept from this device" would
     *  undercount badly. */
    onlyHere: number;
    /** Records ONLY the other device had, and this one didn't delete: adopted (the visible
     *  gain from merging). */
    onlyOther: number;
    /** Records byte-identical on both sides, or differing only in fields the app works out again
     *  (`MergeContext.recomputed`; those are also counted in `recomputed`). */
    identical: number;
    /** Of `identical`, the records whose copies differ in fields the app works out again. */
    recomputed: number;
    /** Records needing a decision (= conflicts.length). */
    conflicts: number;
    /** Records one device deleted (= deletions.length). */
    deletions: number;
    /** Total records after merging with every suggestion taken, across all collections. */
    totalAfter: number;
  };
  /** Records only one side has that the other side may have deleted and no longer lists (its
   *  deletion list was cut). Kept, as before; listed so the dialog can say which. */
  maybeDeleted: MaybeDeleted[];
  /** Up to when each side's deletions may be cut from its list, when they may (and the time can be
   *  trusted, see `forgottenInstant`). For the dialog's wording. */
  forgottenBefore: { here?: string; there?: string };
}

/** Stable stringify (sorted keys) so field ORDER never looks like a difference. */
function stableString(value: unknown): string {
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

/** A record's last-edit time as a comparable instant, or undefined when it has none / the
 *  value isn't a real date. Parsed rather than compared as text: a stamp with a non-UTC
 *  offset ("2026-01-02T04:00:00+05:30") sorts wrongly as a string and could hand a record to
 *  the older copy while telling the user it was "edited more recently"; unparseable text
 *  must count as no timestamp at all, not as a winner. */
export function updatedAt(rec: Keyed): number | undefined {
  // A transaction carries `updatedAt`; the other kinds carry `editedAt` (see `Account.editedAt`).
  const r = rec as unknown as Record<string, unknown>;
  const v = typeof r.updatedAt === "string" && r.updatedAt !== "" ? r.updatedAt : r.editedAt;
  if (typeof v !== "string" || v === "") return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : undefined;
}

/** `rec` as the app writes it by itself at `at`: a row of a file, what an undo puts back, a correction
 *  in its new form. `at` goes where the edit time goes, as the record is newer than an earlier deletion
 *  of it. But no person edited it then, and over a copy that one did edit it isn't suggested. So the
 *  time of the last edit is kept in `author`, which no version of the app compares, next to `at`: a
 *  later save changes one of the two, and is an edit again. After it comes the time that a restored
 *  value had in its backup, when there is one (`typedTime`). */
export function writtenByApp<T extends Keyed>(rec: T, at: string): T {
  const edited = editTime(rec);
  return noted(rec, at, edited === undefined ? "" : new Date(edited).toISOString());
}

/** `rec` as a merge, a loaded snapshot or a restore keeps it, with the later time `at` (`keptCopy`, `keptOver`). That time is only
 *  for deletions. Beside another copy `rec` still counts for what it did, so the note has more digits in the time of the
 *  last edit, which say what that was (`noteOf`):
 *  - `0` when a person had saved `rec`. The time is a millisecond early then. Versions 1.2.0 to 1.5.0 know nothing of
 *    the digits, and of two copies of one edit they take the one written later. So `rec` would win over the undo of an
 *    import there.
 *  - `0` and five more when the app had made it: how long after the edit (`shortSpan`). */
export function keptAt<T extends Keyed>(rec: T, at: string): T {
  const edited = editTime(rec);
  if (edited === undefined) return noted(rec, at, "");
  const note = noteOf(rec);
  const own = !note?.byApp || note.kept?.own === true;
  const time = new Date(own ? Math.max(edited - 1, -LAST_DATE) : edited).toISOString();
  return noted(rec, at, time.replace("Z", `0${own ? "" : shortSpan((note.kept?.written ?? updatedAt(rec)!) - edited)}Z`));
}

/** The last time that a `Date` can hold, and with a minus the first. */
const LAST_DATE = 8.64e15;

/** A number of milliseconds in five digits, to a thousandth: how many zeros were taken off, and the four that are left.
 *  With more than nine digits after the point, Chrome reads another time. */
function shortSpan(ms: number): string {
  let [left, zeros] = [Math.max(0, ms), 0];
  for (; left > 9999; zeros++) left = Math.floor(left / 10);
  return `${zeros}${String(left).padStart(4, "0")}`;
}

function noted<T extends Keyed>(rec: T, at: string, edited: string): T {
  const { typed } = noteOf(rec) ?? {};
  return { ...rec, [timeField(rec)]: at, author: ["app", at, edited || (typed === undefined ? "" : "-"), typed === "" ? "-" : typed].filter(Boolean).join(" ") };
}

interface Note {
  byApp: boolean;
  /** Undefined when there was none, or it can't be read. */
  edited?: number;
  /** Kept by a merge, a loaded snapshot or a restore (`keptAt`): when it had been written, and whether that was a person's save. */
  kept?: { written: number; own: boolean };
  /** Only of a value that was restored: the time in the backup, empty when it had none. */
  typed?: string;
}

/** What `author` says of the time that `rec` was written, while it is still that one: `app <time> <last edit>
 *  <time in the backup>`, or `restored <time> <time in the backup>` (`restoredValue` in domain/holdings). */
function noteOf(rec: Keyed): Note | undefined {
  const { author } = rec as { author?: unknown };
  const [, by, at, x = "", y] = (typeof author === "string" && /^(app|restored) (\S+)(?: (\S*)(?: (\S*))?)?$/.exec(author)) || [];
  if (at === undefined || Date.parse(at) !== updatedAt(rec)) return undefined;
  if (by !== "app") return { byApp: false, typed: x };
  const more = y ? { typed: y === "-" ? "" : y } : {};
  const [, time, zeros, left] = /^(.+\.\d{3})0(?:(\d)(\d{4}))?Z$/.exec(x) ?? [];
  const own = time !== undefined && zeros === undefined;
  const edited = time === undefined ? Date.parse(x) : Math.min(Date.parse(`${time}Z`) + (own ? 1 : 0), LAST_DATE);
  if (Number.isNaN(edited)) return { byApp: true, ...more };
  const kept = time === undefined ? {} : { kept: { written: own ? edited : edited + Number(left) * 10 ** Number(zeros), own } };
  return { byApp: true, edited, ...kept, ...more };
}

/** When a person last edited `rec` (`updatedAt`, but see `writtenByApp`). */
export function editTime(rec: Keyed): number | undefined {
  const note = noteOf(rec);
  return note?.byApp ? note.edited : updatedAt(rec);
}

/** Was `rec` kept by a merge, a loaded snapshot or a restore (`keptAt`)? The time that it has is of that, and it says nothing new. */
export const wasKept = (rec: Keyed): boolean => noteOf(rec)?.kept !== undefined;

/** When a person typed what `rec` says, for the figures that go by it: its last edit (`editTime`), or for a value
 *  that a restore brought back the time that it had in the backup. */
export function typedTime(rec: Keyed & { editedAt?: string }): string | undefined {
  const note = noteOf(rec);
  if (!note) return rec.editedAt;
  if (note.typed !== undefined) return note.typed || undefined;
  return note.edited === undefined ? undefined : new Date(note.edited).toISOString();
}

/** The two times that say which of two copies that differ is the newer, and what they are of: the last edit, or, when
 *  that is the same, the last write. For one that a merge kept (`keptAt`) that is the write before it was. */
export function newerTimes(a: Keyed, b: Keyed): [number | undefined, number | undefined, "edited" | "saved"] {
  const [x, y] = [editTime(a), editTime(b)];
  // A millisecond apart is of one edit too: what a version up to 1.5.0 makes of a kept copy has the time as it is noted.
  if (x !== y && Math.abs(x! - y!) !== 1) return [x, y, "edited"];
  return [noteOf(a)?.kept?.written ?? updatedAt(a), noteOf(b)?.kept?.written ?? updatedAt(b), "saved"];
}

/** The same for two copies that say the same. Of those the one with the later time stays, also when a merge gave it that. */
function times(a: Keyed, b: Keyed): [number | undefined, number | undefined] {
  const [x, y] = [editTime(a), editTime(b)];
  return x === y ? [updatedAt(a), updatedAt(b)] : [x, y];
}

/** The field a record keeps its edit time in. */
const timeField = (rec: Keyed): "updatedAt" | "editedAt" => ("updatedAt" in rec ? "updatedAt" : "editedAt");

/** Fields that genuinely differ, with both values. Excludes `id`, bookkeeping, the marks of files (both
 *  copies get those, see `MergeContext.align`) and the fields the app works out again (`skip`). */
function differencesBetween(a: Keyed, b: Keyed, skip?: ReadonlySet<string>): FieldDifference[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: FieldDifference[] = [];
  for (const k of keys) {
    if (k === "id" || BOOKKEEPING.has(k) || MARKS.has(k) || skip?.has(k)) continue;
    const av = (a as unknown as Record<string, unknown>)[k];
    const bv = (b as unknown as Record<string, unknown>)[k];
    if (av === bv || sameEmptiness(k, av, bv)) continue; // the first is all it takes for most, and is quick
    if (stableString(av) !== stableString(bv)) out.push({ field: k, mine: av, theirs: bv });
  }
  return out.sort((x, y) => x.field.localeCompare(y.field));
}

/** The pre-selected side of a conflict between this device's copy (`mine`) and the other's, and
 *  why. The edit time decides where it can. Both copies stamped: the newer one, unless either
 *  stamp is more than `CLOCK_SLACK_MS` past `now` (this device's clock). A device whose clock runs
 *  ahead would otherwise win every default until its date came round, and be called "edited more
 *  recently" (BUG-71); then this device's copy, flagged `clockAhead`. Only one stamped:
 *  that one, whatever its time (it was saved after edit times existed, the other wasn't). A copy without a stamp was last saved before edit times were recorded (or by an older
 *  copy of the app, which records none), so the stamped copy is the one changed since. Starting on
 *  this device's copy there undid every first edit of a record from before edit times existed
 *  (BUG-71). Neither stamped: this device's copy, as nothing tells them apart.
 *  Shared by the merge and the pull review (`newerHere`), so the two can't disagree. */
export function suggestFor(
  mine: Keyed,
  theirs: Keyed,
  now: number = Date.now(),
): Pick<MergeConflict, "suggestion" | "suggestionFromTimestamps" | "suggestionFromOneTimestamp" | "timestampsEqual" | "clockAhead"> {
  const [aAt, bAt] = newerTimes(mine, theirs);
  const bothTimestamped = aAt !== undefined && bAt !== undefined;
  const oneTimestamped = !bothTimestamped && (aAt !== undefined || bAt !== undefined);
  const latest = now + CLOCK_SLACK_MS;
  const clockAhead = bothTimestamped && aAt !== bAt && (aAt > latest || bAt > latest);
  const suggestion: ConflictChoice =
    (bothTimestamped && !clockAhead && bAt > aAt) || (oneTimestamped && bAt !== undefined) ? "theirs" : "mine";
  return {
    suggestion,
    suggestionFromTimestamps: bothTimestamped && aAt !== bAt && !clockAhead,
    suggestionFromOneTimestamp: oneTimestamped,
    timestampsEqual: bothTimestamped && aAt === bAt,
    clockAhead,
  };
}

/** Is this device's copy (`mine`) the newer one by the merge's own rule (`suggestFor`: a later edit
 *  time, or the only one)? Loading the other copy would put an older one back here, and a merge
 *  pre-selects this device's copy. A tie, or no edit time on either copy, is not: nothing says
 *  which is newer. */
export function isNewerHere(mine: Keyed, theirs: Keyed, now: number = Date.now()): boolean {
  const s = suggestFor(mine, theirs, now);
  return s.suggestion === "mine" && (s.suggestionFromTimestamps || s.suggestionFromOneTimestamp);
}

/** Is a record the review lists as changed newer on THIS device (`isNewerHere`), in a field that
 *  matters? A change in only the fields the app works out again (`recomputed`) is not: loading it,
 *  the app writes the value from the loaded data, so there is no edit here to keep. */
export function newerHereIn(collection: string, m: Modified<Keyed>, recomputed?: Recomputed): boolean {
  if (!isNewerHere(m.before, m.after)) return false;
  const worked = recomputed?.(collection, m.before, m.after);
  return !worked || m.changes.some((f) => !worked.has(f));
}

/** Is a record the review lists as changed one whose two edit times can't be compared, because one
 *  is more than a day past this device's clock (`clockAhead`), in a field that matters? A merge
 *  pre-selects this device's copy then, and loading the snapshot may put an older copy back here
 *  with nothing to say so (BUG-71). */
export function clockUnclearIn(collection: string, m: Modified<Keyed>, recomputed?: Recomputed, now: number = Date.now()): boolean {
  if (!suggestFor(m.before, m.after, now).clockAhead) return false;
  const worked = recomputed?.(collection, m.before, m.after);
  return !worked || m.changes.some((f) => !worked.has(f));
}

/** How many records a snapshot changes whose edit times can't be compared (`clockUnclearIn`). */
export function clockUnclear(diff: DatasetDiff, recomputed?: Recomputed, now: number = Date.now()): number {
  let n = 0;
  for (const [name, d] of Object.entries(diff.collections)) for (const m of d.modified) if (clockUnclearIn(name, m, recomputed, now)) n++;
  return n;
}

/** How many records a snapshot changes whose copy on THIS device is the newer one (`newerHereIn`).
 *  Counted from the review's diff, where `before` is this device's copy and `after` the snapshot's. */
export function newerHere(diff: DatasetDiff, recomputed?: Recomputed): number {
  let n = 0;
  for (const [name, d] of Object.entries(diff.collections)) for (const m of d.modified) if (newerHereIn(name, m, recomputed)) n++;
  return n;
}

/** A "deletions forgotten up to" time as an instant, read as untrusted: undefined when it is not a
 *  readable time, or more than `CLOCK_SLACK_MS` past `now` (a clock set wrong would otherwise flag
 *  every record coming in until that date). */
export function forgottenInstant(at: unknown, now: string | number = Date.now()): number | undefined {
  if (typeof at !== "string") return undefined;
  const t = Date.parse(at);
  const n = typeof now === "number" ? now : instant(now);
  return Number.isFinite(t) && t <= n + CLOCK_SLACK_MS ? t : undefined;
}

/** The latest time `record` is known to have been written: its edit time, or else when it was
 *  created (`createdAt`, which a holding entry carries). A value a price or wallet refresh writes is
 *  saved without an edit time on purpose, and an older copy of the app saves holding entries
 *  without one; their creation time still bounds them. Undefined when neither is readable. */
function writtenAt(record: Keyed): number | undefined {
  const t = updatedAt(record);
  if (t !== undefined) return t;
  const c = (record as unknown as Record<string, unknown>).createdAt;
  if (typeof c !== "string" || c === "") return undefined;
  const ct = Date.parse(c);
  return Number.isFinite(ct) ? ct : undefined;
}

/** Could `record`, which one device has and the other does not, be one the other deleted and no
 *  longer lists? Yes when that device forgot deletions up to `forgottenBefore` (an instant) and the
 *  record was last written at or before then (`writtenAt`), or carries no time at all. A record
 *  written after it is not: a deletion it would undo was made before that write. */
export function mayBeForgotten(record: Keyed, forgottenBefore: number | undefined): boolean {
  if (forgottenBefore === undefined) return false;
  const t = writtenAt(record);
  return t === undefined || t <= forgottenBefore;
}

/** How far past this device's clock a deletion time still counts. A later one comes from a clock
 *  set wrong (or a list made up), and a delete suggested from it would be asked again on every
 *  sync until that date: no kept record's edit time could pass it. */
const CLOCK_SLACK_MS = 24 * 60 * 60 * 1000;

/** A deletion time as an instant, or undefined when it can't be compared (unreadable, or more
 *  than `CLOCK_SLACK_MS` past `now`). */
function trustedTime(at: string, now: number): number | undefined {
  const t = Date.parse(at);
  return Number.isFinite(t) && t <= now + CLOCK_SLACK_MS ? t : undefined;
}

/** The moment `now`, as an instant (the real clock when it can't be read). */
function instant(now: string | undefined): number {
  const t = now === undefined ? NaN : Date.parse(now);
  return Number.isFinite(t) ? t : Date.now();
}

/** The records that `diff` adds and that this device knows as deleted (`here`: `everDeleted`), or that are the
 *  same entry as one it does, going by the rows of files, as `deletionKey`s: they are asked about before a load.
 *  However they were deleted, and whatever brought them there: a merge that kept one, or an import that made it
 *  anew, writes a later time, and doesn't say that anyone knew of the deletion. Not among them is what the app made
 *  again by itself (`madeAgain`), nor one in `asked`, which is asked about as a deletion. */
export function rowsBack(diff: DatasetDiff, here: readonly Deletion[], asked: readonly MergeDeletion[] = [], madeAgain?: (collection: string, record: Keyed, deleted: number) => boolean): Set<string> {
  const gone = new Map<string, number>();
  for (const d of here) {
    if (d.collection === ROW_MARK) continue;
    for (const id of [deletionKey(d.collection, d.id), ...(IMPORTED_ROW.test(d.id) ? [d.id] : []), ...(d.rows ?? [])]) gone.set(id, Math.max(Date.parse(d.at), gone.get(id) ?? -Infinity));
  }
  const back = new Set<string>();
  if (gone.size === 0) return back;
  const skip = new Set(asked.filter((d) => d.deletedOn === "here" && d.suggestion === "delete").map((d) => deletionKey(d.collection, d.id)));
  for (const [collection, { added }] of Object.entries(diff.collections)) {
    for (const r of added) {
      const key = deletionKey(collection, r.id);
      if (!skip.has(key) && [key, r.id, ...rowsOf(r)].some((id) => gone.has(id)) && !madeAgain?.(collection, r, gone.get(key) ?? Infinity)) back.add(key);
    }
  }
  return back;
}

/** `r` without the marks (`importedAs`) that were taken off (`marksOff`): a copy that still has one is of
 *  before that, or came back since. */
export function withoutMarks<T extends Keyed>(r: T, off: ReadonlySet<string>): T {
  if (off.size === 0 || !rowsOf(r).some((id) => off.has(id))) return r;
  const { importedAs, ...rest } = r as T & { importedAs: string[] };
  const left = importedAs.filter((id) => id === r.id || !off.has(id));
  return (left.length > 0 ? { ...rest, importedAs: left } : rest) as unknown as T;
}

/**
 * Records one device has and the other deleted, keyed by `deletionKey`, each with the choice its
 * own history suggests (`refs` is not used here: see `planMerge`). A record on BOTH sides is never
 * one, whatever a list says (it exists, so it isn't deleted), and neither is a record on neither.
 * Pure; shared by the merge plan and the start-up check, so the two can't disagree.
 */
export function findDeletions(
  local: Record<string, readonly Keyed[]>,
  remote: Record<string, readonly Keyed[]>,
  ctx: MergeContext = {},
): Map<string, MergeDeletion> {
  const out = new Map<string, MergeDeletion>();
  const now = instant(ctx.now);
  /** The ones that stand for rows that the device that deleted them didn't know of. */
  const unknown = new Map<MergeDeletion, string[]>();
  const off = marksOff(ctx.here, ctx.there);
  /** Those that the app wrote by itself (`byItself`), once the others are known. */
  const last: (() => void)[] = [];
  const goes = (collection: string, id: string): boolean => out.get(deletionKey(collection, id))?.suggestion === "delete";
  const look = (
    list: readonly Deletion[] | undefined,
    others: readonly Deletion[] | undefined,
    holder: Record<string, readonly Keyed[]>,
    other: Record<string, readonly Keyed[]>,
    deletedOn: MergeDeletion["deletedOn"],
  ): void => {
    if (!list || list.length === 0) return;
    const byKey = new Map(list.map((d) => [deletionKey(d.collection, d.id), d]));
    // The rows that an import on the other device gave, unknown to the list: no deletion in it meant those.
    const heard = new Set(list.map((d) => `${d.id}@${d.at}`));
    const news = new Set((others ?? []).filter((d) => d.collection === ROW_MARK && !d.undone && !heard.has(`${d.id}@${d.at}`)).map((d) => d.id));
    for (const [collection, rows] of Object.entries(holder)) {
      const otherIds = new Set((other[collection] ?? []).map((r) => r.id));
      for (const record of rows) {
        if (otherIds.has(record.id)) continue;
        const d = byKey.get(deletionKey(collection, record.id));
        if (!d) continue;
        const judge = (itself?: "deleted" | "again"): void => {
          if (itself === "again") return;
          const deleted = trustedTime(d.at, now);
          const edited = updatedAt(record);
          const reason: DeletionReason =
            itself === "deleted"
              ? "deleted"
              : deleted === undefined
                ? "clock"
                : edited !== undefined && edited > deleted
                  ? "edited-after"
                  : deletedOn === "there" && ctx.joining
                    ? "joining"
                    : "deleted";
          const found: MergeDeletion = {
            collection,
            id: record.id,
            record,
            deletedOn,
            at: d.at,
            suggestion: reason === "deleted" ? "delete" : "keep",
            reason,
            ...(itself ? { byApp: true } : {}),
            ...(ctx.keptAsEdit?.(collection, record) ? { keptAsEdit: true } : {}),
          };
          out.set(deletionKey(collection, record.id), found);
          const more = [record.id, ...rowsOf(record)].filter((id) => (id === record.id || d.rows?.includes(id) ? news.has(id) : !off.has(id)));
          if (more.length > 0) unknown.set(found, more);
        };
        const itself = (): "deleted" | "again" | undefined => ctx.byItself?.(collection, record, d.at, goes);
        if (itself()) last.push(() => judge(itself()));
        else judge();
      }
    }
  };
  // The other device has it and this one deleted it; then the reverse.
  look(ctx.here, ctx.there, remote, local, "here");
  look(ctx.there, ctx.here, local, remote, "there");
  for (const judge of last) judge();
  const staying = (): Keyed[] => [local, remote].flatMap((side) => Object.entries(side).flatMap(([c, rows]) => rows.filter((r) => out.get(deletionKey(c, r.id))?.suggestion !== "delete")));
  // One that a merge kept for its rows, and nobody edited since: not beside the entries that those rows are.
  const kept = [...out.values()].filter((d) => d.reason === "edited-after" && rowsOf(d.record).length > 0 && !IMPORTED_ROW.test(d.id) && keptForRows(d.record));
  if (kept.length > 0) {
    const ids = new Set(staying().map((r) => r.id));
    for (const d of kept) if (rowsOf(d.record).every((id) => ids.has(id))) Object.assign(d, { suggestion: "delete", reason: "deleted" });
  }
  if (unknown.size > 0) {
    const stand = rowsIn(staying());
    for (const [d, rows] of unknown) if (rows.some((id) => !stand.has(id))) Object.assign(d, { suggestion: "keep", reason: "in-file" });
  }
  return out;
}

/**
 * Plan a merge of `remote` into `local`: union the non-clashing records and collect the
 * genuine conflicts and the records one side deleted. Pure: nothing is persisted, so the
 * caller can show them first and only then commit.
 *
 * A record one device deleted that a record staying in the merge points at is suggested kept
 * (reason "used"), as the app's own deletes refuse to leave a record pointing at nothing.
 */
export function planMerge(
  local: Record<string, Keyed[]>,
  remote: Record<string, Keyed[]>,
  ctx: MergeContext = {},
): MergePlan {
  const now = ctx.now ?? new Date().toISOString();
  const off = marksOff(ctx.here, ctx.there);
  if (off.size > 0) [local, remote] = [local, remote].map((data) => Object.fromEntries(Object.entries(data).map(([c, rows]) => [c, rows.map((r) => withoutMarks(r, off))])));
  const conflicts: MergeConflict[] = [];
  const aligned: MergePlan["aligned"] = [];
  const workedOut: string[] = [];
  const found = findDeletions(local, remote, { ...ctx, now });
  const deletions = [...found.values()];
  const summary = { onlyHere: 0, onlyOther: 0, identical: 0, recomputed: 0, conflicts: 0, deletions: deletions.length, totalAfter: 0 };
  // Forgotten deletions (lists cut at the cap). Not for the other side on this device's first
  // merge in the folder: its rows were never there to be deleted.
  const forgotHere = forgottenInstant(ctx.hereForgottenBefore, now);
  const forgotThere = ctx.joining ? undefined : forgottenInstant(ctx.thereForgottenBefore, now);
  const maybeDeleted: MaybeDeleted[] = [];
  const usedBy: Record<string, MergeUse[]> = {};
  const noted = new Map<string, Set<string>>();
  // Who points at a deleted record: every copy of every record, on both sides. A conflict's two
  // copies are noted apart, as only the chosen one stays. Each user once per target and side,
  // looked up in a set: a deleted account can have tens of thousands of entries pointing at it.
  const noteUses = (collection: string, rec: Keyed, side?: ConflictChoice): void => {
    if (!ctx.refs || found.size === 0) return;
    const key = deletionKey(collection, rec.id);
    for (const [c, id] of ctx.refs(collection, rec)) {
      const target = deletionKey(c, id);
      if (target === key || !found.has(target)) continue;
      const seen = noted.get(target) ?? new Set<string>();
      noted.set(target, seen);
      const tag = `${side ?? ""}:${key}`;
      if (seen.has(tag)) continue;
      seen.add(tag);
      (usedBy[target] ??= []).push(side ? { key, side } : { key });
    }
  };
  // A deleted record that is part of another deleted record, deleted with it in one go.
  const wholes: Record<string, string> = {};
  if (ctx.partOf) {
    for (const d of deletions) {
      const whole = ctx.partOf(d.collection, d.record);
      if (!whole) continue;
      const w = found.get(deletionKey(whole[0], whole[1]));
      if (w && w !== d && w.deletedOn === d.deletedOn && w.at === d.at) wholes[conflictKey(d)] = conflictKey(w);
    }
  }

  // Each collection's rows in merge order: a record that stays, or a deletion to settle first.
  const order: [string, (Keyed | MergeDeletion)[]][] = [];
  const keep = (collection: string, kept: Keyed, other: Keyed): Keyed => {
    const written = keptOver(kept, other, now);
    return written !== kept && ctx.untouched?.(collection, other) ? kept : written;
  };
  // Every collection either side knows about, so the PLAN never drops one.
  // Caveat, deliberately not solved here: if the other device runs a newer app version with a
  // collection this build has no store for, the storage layer skips it on write (see
  // `importAll` in the adapters) — the planner can't prevent that, and inventing stores for
  // unknown data would be worse. Pre-existing for the replace path too.
  for (const collection of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const mine = local[collection] ?? [];
    const theirs = remote[collection] ?? [];
    const theirsById = new Map(theirs.map((r) => [r.id, r]));
    const out: (Keyed | MergeDeletion)[] = [];

    // Local order first, so resolving a conflict never reshuffles the user's view.
    for (const ours of mine) {
      let a = ours;
      const other = theirsById.get(a.id);
      let b = other;
      if (!b || !other) {
        const deleted = found.get(deletionKey(collection, a.id));
        if (deleted) {
          out.push(deleted);
        } else {
          out.push(a);
          summary.onlyHere++;
          if (mayBeForgotten(a, forgotThere) && (ctx.remembers?.(collection, a.id) ?? true)) maybeDeleted.push({ collection, id: a.id, record: a, deletedOn: "there" });
        }
        noteUses(collection, a);
        continue;
      }
      theirsById.delete(a.id);
      if (ctx.align) [a, b] = ctx.align(collection, a, b);
      const worked = ctx.recomputed?.(collection, a, b);
      const differences = differencesBetween(a, b, worked);
      if ((a !== ours || b !== other) && differencesBetween(ours, other, worked).length > differences.length) aligned.push({ collection, mine: ours, theirs: other });
      if (differences.length === 0) {
        // Differing in fields the app works out again counts as the same: the newer copy is kept,
        // and the app then writes those fields from the merged data.
        if (worked && worked.size > 0 && differencesBetween(a, b).length > 0) {
          summary.recomputed++;
          workedOut.push(a.id);
        }
        const [aAt, bAt] = times(a, b);
        // Same content. Either byte-identical, or differing ONLY in who/when wrote it: asking
        // the user to choose there is a question with no answer. Keep the newer copy so the
        // timestamps converge (the stamped one when only one has a stamp), otherwise ours.
        // Compared with `undefined`, not by truthiness: a stamp of 0 (1970) is still a stamp.
        const kept = bAt !== undefined && (aAt === undefined || bAt > aAt) ? keep(collection, b, ours) : keep(collection, a, other);
        out.push(kept);
        noteUses(collection, kept);
        summary.identical++;
        continue;
      }
      const suggested = suggestFor(a, b, instant(now));
      conflicts.push({
        collection,
        id: a.id,
        mine: a,
        theirs: b,
        changedFields: differences.map((d) => d.field),
        differences,
        ...suggested,
      });
      out.push(suggested.suggestion === "mine" ? keep(collection, a, other) : keep(collection, b, ours));
      noteUses(collection, a, "mine");
      noteUses(collection, b, "theirs");
      summary.conflicts++;
    }
    // Anything left existed only on the other device.
    for (const b of theirsById.values()) {
      const deleted = found.get(deletionKey(collection, b.id));
      if (deleted) {
        out.push(deleted);
      } else {
        out.push(b);
        summary.onlyOther++;
        if (mayBeForgotten(b, forgotHere) && (ctx.remembers?.(collection, b.id) ?? true)) maybeDeleted.push({ collection, id: b.id, record: b, deletedOn: "here" });
      }
      noteUses(collection, b);
    }
    order.push([collection, out]);
  }

  // A deletion that a staying record uses is suggested kept, and so is a part deleted with a kept
  // record. Settling only ever turns a delete into a keep, so those reasons go on exactly the ones
  // it turned.
  const settled = settleDeletions({ conflicts, deletions, usedBy, wholes }, {}, {});
  for (const d of deletions) {
    const k = conflictKey(d);
    if (settled.choice[k] !== d.suggestion) {
      d.suggestion = "keep";
      d.reason = (settled.keptForUse[k] ?? 0) > 0 ? "used" : "with";
    }
  }
  const merged: Record<string, Keyed[]> = {};
  for (const [collection, rows] of order) {
    const out: Keyed[] = [];
    for (const r of rows) {
      if (!isDeletion(r)) out.push(r);
      else if (r.suggestion === "keep") out.push(keptCopy(r, now, r.reason === "with"));
    }
    merged[collection] = out;
    summary.totalAfter += out.length;
  }
  const forgottenBefore = {
    ...(forgotHere !== undefined ? { here: ctx.hereForgottenBefore } : {}),
    ...(forgotThere !== undefined ? { there: ctx.thereForgottenBefore } : {}),
  };
  return { merged, conflicts, aligned, deletions, listed: [...(ctx.here ?? []), ...(ctx.there ?? [])], usedBy, wholes, workedOut, summary, maybeDeleted, forgottenBefore };
}

function isDeletion(r: Keyed | MergeDeletion): r is MergeDeletion {
  return "deletedOn" in r && "record" in r && "reason" in r;
}

/** What a merge does with each record one device deleted, given the user's choices. */
export interface SettledDeletions {
  /** By `conflictKey`, for every record in the plan's `deletions`. */
  choice: Record<string, DeletionChoice>;
  /** By `conflictKey`, for each one that records staying in the merge point at: how many do. It
   *  is kept, whatever its own choice. Its own parts kept only with it don't count: they would
   *  go with it (a kept investment's trades don't stop the investment being deleted). */
  keptForUse: Record<string, number>;
  /** By `conflictKey`, for each part kept by settling, with no choice of its own, because the
   *  record it was deleted with stays: that record's key. What settling did; for the dialog's note
   *  read `withWhole`, which also covers a part the user chose for. */
  keptWith: Record<string, string>;
  /** By `conflictKey`, for each part whose SUGGESTION is to keep it with the record it was deleted
   *  with, because that record stays (the dialog's "comes back whole" note): that record's key.
   *  Judged without the part's own choice, so the note doesn't change when the user taps Keep or
   *  Delete on it, and never claims a reason the part doesn't have: a part kept for its own reason
   *  (changed after it was deleted) isn't listed, and neither is one whose own Keep is all that
   *  keeps its record. That holds for the app's records, where a part always points at its whole,
   *  a whole is never itself a part, and nothing points at a part (a trade, its investment). A plan
   *  without that shape, which only a hand-built plan can have, may get the note wrong; what
   *  settling keeps doesn't depend on it. */
  withWhole: Record<string, string>;
}

/** The suggestion a deletion has before anything that uses it, or that it is part of, counts. */
const ownSuggestion = (d: MergeDeletion): DeletionChoice =>
  d.reason === "deleted" || d.reason === "used" || d.reason === "with" ? "delete" : "keep";

/**
 * Apply the user's choices to the records one device deleted, then keep every one that a staying
 * record points at: a record that isn't one of them, a conflict's chosen copy, or one of them
 * that is itself kept. A part deleted together with a kept record, with no choice of its own,
 * is kept with it too (an investment comes back with the trades it was deleted with, not with
 * part of them). Repeated until nothing changes (a kept trade keeps its investment, which keeps
 * its other trades), so no choice can leave a record pointing at one that went.
 */
export function settleDeletions(
  plan: Pick<MergePlan, "conflicts" | "deletions" | "usedBy" | "wholes">,
  choices: Record<string, ConflictChoice> = {},
  deletionChoices: Record<string, DeletionChoice> = {},
): SettledDeletions {
  const choice: Record<string, DeletionChoice> = {};
  for (const d of plan.deletions ?? []) {
    const k = conflictKey(d);
    choice[k] = deletionChoices[k] ?? ownSuggestion(d);
  }
  const chosenSide = new Map(plan.conflicts.map((c) => [conflictKey(c), choices[conflictKey(c)] ?? c.suggestion]));
  const stays = (u: MergeUse): boolean => {
    const own = choice[u.key];
    if (own !== undefined) return own === "keep";
    const side = chosenSide.get(u.key);
    return u.side === undefined || side === undefined || side === u.side;
  };
  const uses = Object.entries(plan.usedBy ?? {});
  const parts = Object.entries(plan.wholes ?? {});
  const keptWith: Record<string, string> = {};
  for (let changed = true; changed; ) {
    changed = false;
    for (const [key, list] of uses) {
      if (choice[key] !== "delete" || !list.some(stays)) continue;
      choice[key] = "keep";
      changed = true;
    }
    for (const [part, whole] of parts) {
      if (choice[part] !== "delete" || deletionChoices[part] !== undefined || choice[whole] !== "keep") continue;
      choice[part] = "keep";
      keptWith[part] = whole;
      changed = true;
    }
  }
  const keptForUse: Record<string, number> = {};
  const usedBy = plan.usedBy ?? {};
  // A part that stays only because this record does, with no staying user of its own.
  const onlyWith = (u: MergeUse, key: string): boolean =>
    keptWith[u.key] === key && !(usedBy[u.key] ?? []).some(stays);
  for (const [key, list] of uses) {
    const n = new Set(list.filter((u) => stays(u) && !onlyWith(u, key)).map((u) => u.key)).size;
    if (n > 0) keptForUse[key] = n;
  }
  // The note's question: without this part's own choice, would settling keep it with its record?
  // Only when its own suggestion is delete (else its own reason is the one to show) and its record
  // would still stay: the part's choice isn't Keep (a Delete on a part never keeps its record), or
  // the record stays on its own account (its own choice or suggestion is keep), or something other
  // than this part keeps it (a second staying user; this part, chosen Keep, is one of them).
  const deletion = new Map((plan.deletions ?? []).map((d) => [conflictKey(d), d]));
  const withWhole: Record<string, string> = {};
  for (const [part, whole] of parts) {
    const partRow = deletion.get(part);
    const wholeRow = deletion.get(whole);
    if (!partRow || !wholeRow || choice[whole] !== "keep" || ownSuggestion(partRow) !== "delete") continue;
    // The third test leans on `keptForUse`: it counts a part chosen Keep and leaves out a part kept
    // only with its record (`onlyWith`). Change either and this threshold changes with it.
    const wholeStaysAnyway =
      deletionChoices[part] !== "keep" ||
      (deletionChoices[whole] ?? ownSuggestion(wholeRow)) === "keep" ||
      (keptForUse[whole] ?? 0) > 1;
    if (wholeStaysAnyway) withWhole[part] = whole;
  }
  return { choice, keptForUse, keptWith, withWhole };
}

/**
 * The choices the merge dialog's "Delete all" makes: Delete on every record one device deleted,
 * on top of the ones the user picked row by row (`picked`, kept as they are), except a part whose
 * record stays anyway, such as a trade of an investment that a new buy on the other device still
 * uses. That part gets no choice, so it comes back with its record as suggested: "Delete all"
 * never brings an investment back without the trades it was deleted with. Delete tapped on one of
 * those rows afterwards is a pick, and deletes that row alone.
 */
export function deleteAllChoices(
  plan: Pick<MergePlan, "conflicts" | "deletions" | "usedBy" | "wholes">,
  choices: Record<string, ConflictChoice> = {},
  picked: Record<string, DeletionChoice> = {},
): Record<string, DeletionChoice> {
  const out: Record<string, DeletionChoice> = {};
  for (const d of plan.deletions ?? []) out[conflictKey(d)] = "delete";
  Object.assign(out, picked);
  const parts = Object.entries(plan.wholes ?? {}).filter(([part]) => picked[part] === undefined);
  // A part let back can keep more (what it points at, and that record's own parts), so repeat until
  // nothing changes. A pass only ever clears a Delete, so it ends.
  for (let changed = true; changed; ) {
    changed = false;
    const { choice } = settleDeletions(plan, choices, out);
    for (const [part, whole] of parts) {
      if (out[part] !== "delete" || choice[whole] !== "keep") continue;
      delete out[part];
      changed = true;
    }
  }
  return out;
}

/**
 * "Delete these" on one batch of deletions in the merge dialog (records one device deleted at the
 * same moment, as one import undone or one restore): `deleteAllChoices` for those records alone,
 * on top of every choice already made (`fixed`: "Delete all" or "Keep all", other batches, rows
 * picked one by one). A part whose record stays anyway gets no choice from this, as with "Delete
 * all", so it comes back with its record as suggested. A part is always in its record's batch
 * (`wholes` pairs only records deleted together), so this never reaches outside `only`.
 */
export function deleteTheseChoices(
  plan: Pick<MergePlan, "conflicts" | "deletions" | "usedBy" | "wholes">,
  choices: Record<string, ConflictChoice>,
  fixed: Record<string, DeletionChoice>,
  only: ReadonlySet<string>,
): Record<string, DeletionChoice> {
  const out: Record<string, DeletionChoice> = { ...fixed };
  for (const d of plan.deletions ?? []) if (only.has(conflictKey(d))) out[conflictKey(d)] = "delete";
  const parts = Object.entries(plan.wholes ?? {}).filter(([part]) => only.has(part));
  for (let changed = true; changed; ) {
    changed = false;
    const { choice } = settleDeletions(plan, choices, out);
    for (const [part, whole] of parts) {
      if (out[part] !== "delete" || choice[whole] !== "keep") continue;
      delete out[part];
      changed = true;
    }
  }
  return out;
}

/**
 * Every deletion choice the merge dialog has made, in order of precedence: "Delete all" or "Keep
 * all" (`bulk`), then "Delete these" or "Keep these" on a batch (`batchMode`, by batch key), then
 * rows picked one by one (`picked`), which always win. A row picked in a batch is left as picked
 * when the batch's mode is applied.
 */
export function dialogDeletionChoices(
  plan: Pick<MergePlan, "conflicts" | "deletions" | "usedBy" | "wholes">,
  choices: Record<string, ConflictChoice>,
  bulk: DeletionChoice | null,
  picked: Record<string, DeletionChoice>,
  batches: ReadonlyArray<{ key: string; items: readonly MergeDeletion[] }> = [],
  batchMode: Record<string, DeletionChoice> = {},
): Record<string, DeletionChoice> {
  let out: Record<string, DeletionChoice>;
  if (bulk === "delete") out = deleteAllChoices(plan, choices, picked);
  else if (bulk === "keep") out = { ...Object.fromEntries((plan.deletions ?? []).map((d) => [conflictKey(d), "keep" as const])), ...picked };
  else out = { ...picked };
  // Batches don't overlap. Every "Delete these" is one pass over all the batches set to delete:
  // done batch by batch, a record one batch let back because a record in a later batch used it
  // stayed back after that later batch deleted its user, so "Delete these" on every batch kept
  // what "Delete all" deletes.
  const deleting = new Set<string>();
  for (const b of batches) {
    const mode = batchMode[b.key];
    if (!mode) continue;
    for (const d of b.items) {
      const k = conflictKey(d);
      if (picked[k] !== undefined) continue;
      if (mode === "keep") out[k] = "keep";
      else deleting.add(k);
    }
  }
  return deleting.size > 0 ? deleteTheseChoices(plan, choices, out, deleting) : out;
}

/** The merge dialog's deletion choices as the person made them, before they are worked out with
 *  `dialogDeletionChoices`: "Delete all" or "Keep all", each batch's "Delete these" or "Keep
 *  these", and rows picked one by one. */
export interface DeletionPicks {
  bulk: DeletionChoice | null;
  batchMode: Record<string, DeletionChoice>;
  picked: Record<string, DeletionChoice>;
}
export const NO_DELETION_PICKS: DeletionPicks = { bulk: null, batchMode: {}, picked: {} };
/** One tap in the merge dialog's deletions: "Delete all" or "Keep all", a batch's button (with the
 *  keys of its records), or one row. */
export type DeletionPick =
  | { kind: "all"; choice: DeletionChoice }
  | { kind: "batch"; batch: string; keys: readonly string[]; choice: DeletionChoice }
  | { kind: "row"; key: string; choice: DeletionChoice };
/** What a tap does to the picks. "Delete all" or "Keep all" starts again from it: batches' buttons
 *  and rows picked before are forgotten. A batch's button forgets the rows picked inside that batch
 *  only. A row picked afterwards is kept over both. */
export function pickDeletions(s: DeletionPicks, a: DeletionPick): DeletionPicks {
  switch (a.kind) {
    case "all":
      return { bulk: a.choice, batchMode: {}, picked: {} };
    case "batch": {
      const picked = { ...s.picked };
      for (const k of a.keys) delete picked[k];
      return { ...s, batchMode: { ...s.batchMode, [a.batch]: a.choice }, picked };
    }
    case "row":
      return { ...s, picked: { ...s.picked, [a.key]: a.choice } };
  }
}

/**
 * The records of one batch that stay even if "Delete these" is tapped on it, with every other choice
 * as it is: worked out as that tap would leave the choices, so rows picked inside the batch (which
 * the tap forgets) and the batch's own button don't change the answer. `used`: a record that stays
 * still uses them. `withWhole`: parts that come back with their record, which stays (`wholes`: how
 * many such records). `other`: any that stay for another reason (none is known; kept so that a
 * screen never leaves one unexplained).
 */
export function stayAnyway(
  plan: Pick<MergePlan, "conflicts" | "deletions" | "usedBy" | "wholes">,
  choices: Record<string, ConflictChoice>,
  picks: DeletionPicks,
  batches: ReadonlyArray<{ key: string; items: readonly MergeDeletion[] }>,
  batch: { key: string; items: readonly MergeDeletion[] },
): { used: string[]; withWhole: string[]; wholes: number; other: string[] } {
  const keys = batch.items.map((d) => conflictKey(d));
  // When nothing outside the batch uses any of its records, the tap deletes them all: a record
  // stays only for a user that stays, and a part only with its record, which `wholes` pairs within
  // one batch. Most batches are like this, and the full working out below costs as much as the
  // whole merge each time, for each card.
  const inBatch = new Set(keys);
  const usedFromOutside = keys.some((k) => (plan.usedBy?.[k] ?? []).some((u) => !inBatch.has(u.key)));
  if (!usedFromOutside) return { used: [], withWhole: [], wholes: 0, other: [] };
  const after = pickDeletions(picks, { kind: "batch", batch: batch.key, keys, choice: "delete" });
  const settled = settleDeletions(plan, choices, dialogDeletionChoices(plan, choices, after.bulk, after.picked, batches, after.batchMode));
  const used: string[] = [];
  const withWhole: string[] = [];
  const other: string[] = [];
  const wholes = new Set<string>();
  for (const k of keys) {
    if (settled.choice[k] !== "keep") continue;
    const whole = plan.wholes?.[k];
    if ((settled.keptForUse[k] ?? 0) > 0) used.push(k);
    else if (whole !== undefined && settled.choice[whole] === "keep") {
      withWhole.push(k);
      wholes.add(whole);
    } else other.push(k);
  }
  return { used, withWhole, wholes: wholes.size, other };
}

/** The batches of a plan's deletions: records one device deleted at the same moment, in the order
 *  the plan lists them. The key names the device and the moment. */
export function deletionBatches(deletions: readonly MergeDeletion[]): Array<{ key: string; items: MergeDeletion[] }> {
  const byKey = new Map<string, MergeDeletion[]>();
  for (const d of deletions) {
    const key = `${d.deletedOn}|${d.at}`;
    const list = byKey.get(key);
    if (list) list.push(d);
    else byKey.set(key, [d]);
  }
  return [...byKey].map(([key, items]) => ({ key, items }));
}

/**
 * Apply the user's choices on top of a plan's `merged` data: per conflict, and per record one
 * device deleted. Both are keyed by `conflictKey` (a record is never both: a conflict is on both
 * sides, a deletion on one); anything unspecified keeps the plan's suggestion. A choice to delete
 * a record that a staying record points at is overruled (see `settleDeletions`).
 *
 * A record kept although it was deleted and not changed since gets an edit time after the
 * deletion (see `keptCopy`): keeping it is a decision made now, newer than the deletion it
 * overrides, so the merge of a device that remembers the deletion doesn't suggest to delete it once
 * more. That device still asks before it loads it (`rowsBack`).
 */
export function applyChoices(
  plan: MergePlan,
  choices: Record<string, ConflictChoice>,
  deletionChoices: Record<string, DeletionChoice> = {},
  now: string = new Date().toISOString(),
): Record<string, Keyed[]> {
  // Only the conflicts whose chosen side differs from the suggestion need swapping.
  const swaps = new Map<string, Map<string, Keyed>>();
  for (const c of plan.conflicts) {
    const chosen = choices[conflictKey(c)] ?? c.suggestion;
    if (chosen === c.suggestion) continue;
    const byId = swaps.get(c.collection) ?? new Map<string, Keyed>();
    byId.set(c.id, chosen === "mine" ? keptOver(c.mine, c.theirs, now) : keptOver(c.theirs, c.mine, now));
    swaps.set(c.collection, byId);
  }
  // Likewise only the deletions whose outcome differs: a record to put back, or one to leave out.
  const settled = settleDeletions(plan, choices, deletionChoices);
  const putBack = new Map<string, Keyed[]>();
  const leaveOut = new Map<string, Set<string>>();
  for (const d of plan.deletions ?? []) {
    const chosen = settled.choice[conflictKey(d)] ?? d.suggestion;
    if (chosen === d.suggestion) continue;
    if (chosen === "keep") putBack.set(d.collection, [...(putBack.get(d.collection) ?? []), keptCopy(d, now, settled.keptWith[conflictKey(d)] !== undefined)]);
    else leaveOut.set(d.collection, (leaveOut.get(d.collection) ?? new Set<string>()).add(d.id));
  }
  if (swaps.size === 0 && putBack.size === 0 && leaveOut.size === 0) return plan.merged;

  const out: Record<string, Keyed[]> = {};
  for (const [collection, records] of Object.entries(plan.merged)) {
    const byId = swaps.get(collection);
    const gone = leaveOut.get(collection);
    let rows = byId ? records.map((r) => byId.get(r.id) ?? r) : records;
    if (gone) rows = rows.filter((r) => !gone.has(r.id));
    const back = putBack.get(collection);
    out[collection] = back ? [...rows, ...back] : rows;
  }
  return out;
}

/** The deletions that a merge which writes `data` carries out, each with the rows of files that go with its
 *  record. They were known when delete was chosen here, so the next merge doesn't ask for them again.
 *  One whose record was written after it, as a merge that keeps one does, is a deletion made now (`now`), or the
 *  other device would keep the record again. Not of one that the app wrote by itself: there the time says
 *  whether it was due already (`MergeContext.byItself`). `lists`: both devices' lists. Those of one time keep one time, and
 *  others don't get one, as that tells what was deleted by hand (`byHand`). A day's value that a refresh wrote
 *  has no edit time, so it goes by when it was made. */
export function carriedOut(plan: Pick<MergePlan, "deletions">, data: Record<string, readonly Keyed[]>, lists: readonly unknown[] = [], now: string = new Date().toISOString()): Deletion[] {
  const written = (r: Keyed): number => updatedAt(r) ?? Date.parse((r as { createdAt?: string }).createdAt ?? "");
  const later = (d: MergeDeletion): boolean => !d.byApp && written(d.record) > Date.parse(d.at);
  const gone = plan.deletions.filter((d) => rowsOf(d.record).length > 0 || later(d));
  if (gone.length === 0) return [];
  const [there, stand] = [presentIn(data), rowsIn(Object.values(data).flat())];
  const out = gone.filter((d) => !there(d.collection, d.id));
  const again = out.filter(later);
  // All of both, or one that the cap leaves out would be missing here, and read as deleted by hand below.
  const known = again.length > 0 ? combineDeletions(lists, undefined, Infinity) : [];
  const said = new Map(known.map((d) => [deletionKey(d.collection, d.id), d]));
  const hand = new Set(byHand(known).map((d) => deletionKey(d.collection, d.id)));
  const from = again.reduce((t, d) => Math.max(t, written(d.record) + 1), instant(now));
  const times = new Map([...new Set(again.map((d) => d.at))].sort().map((at, i) => [at, new Date(from + i).toISOString()]));
  return out.map((d): Deletion => {
    const { collection, id, at, record } = d;
    const rows = rowsOf(record);
    if (!later(d)) return { collection, id, at, rows: rows.filter((x) => !stand.has(x)) };
    const was = said.get(deletionKey(collection, id));
    const stoodFor = [...new Set([...rows, ...(was?.rows ?? [])])].filter((x) => !stand.has(x));
    // One left of a group, or its rows, would read as deleted by hand.
    const left = again.filter((x) => x.at === at).length === 1 && (IMPORTED_ROW.test(id) || stoodFor.length > 0) && was !== undefined && !hand.has(deletionKey(collection, id));
    return { collection, id, at: times.get(at)!, ...(left ? { undone: true } : {}), ...(stoodFor.length > 0 ? { rows: stoodFor } : {}) };
  });
}

/** The record a merge keeps for a deletion: as it is when it was changed after the deletion (or
 *  the deletion's time can't be compared), else with a time after it (see `revived`). Keeping it says nothing
 *  about what the record says, so that is no edit: a change made on another device meanwhile counts for more
 *  (BUG-148). Except for one that stands for a row of a file (`forRows`), and one that can (`MergeContext.keptAsEdit`),
 *  unless the app wrote it by itself and it only comes back `asPart` of another. */
function keptCopy(d: MergeDeletion, now: string, asPart: boolean): Keyed {
  // "with", "used", "joining", "in-file" and a kept "deleted" were not changed after the deletion: stamped.
  if (d.reason === "edited-after" || d.reason === "clock") return d.record;
  const kept = revived(d.record, d.at, now);
  if (d.byApp && asPart) return writtenByApp(d.record, isoOf(kept));
  // Written after the deletion, but not edited (`MergeContext.byItself`): a person keeps it now.
  if (kept === d.record) return updatedAt(kept) === undefined ? kept : ({ ...kept, [timeField(kept)]: new Date(Math.max(instant(now), updatedAt(kept)! + 1)).toISOString() } as Keyed);
  if (d.reason === "in-file" && !IMPORTED_ROW.test(d.id)) return forRows(d.record, isoOf(kept));
  return d.keptAsEdit ? kept : keptAt(d.record, isoOf(kept));
}

/** `kept`, one of two copies, as a merge writes it. When `other` was written later, `kept` gets a time just after
 *  that one's, as written by the app: it then counts for more than a deletion that `other` counts for more than.
 *  Without that three devices can go round for ever: an edited copy wins over one that an import wrote later, that
 *  one over a deletion in between, and the deletion over the edited copy (BUG-174). Not the time of the merge: a
 *  deletion made after both were written still holds. A time that can't be compared isn't taken over (see
 *  `trustedTime`), and a copy without a time gets none, as that would say that it was edited or written then. Nor
 *  does one that has a single time for the edit and the write (`forRows`): it would win over a later edit. It doesn't
 *  give its time either: the other copy would say more than the deletion, and stay beside the row itself. `from`: the
 *  earliest time for it, of a restore. */
function keptOver(kept: Keyed, other: Keyed, now: string, from = -Infinity): Keyed {
  const [a, b] = [kept, other] as { updatedAt?: unknown; editedAt?: unknown }[];
  if (a!.updatedAt === b!.updatedAt && a!.editedAt === b!.editedAt) return kept; // true for most, and quick
  const [at, later] = [updatedAt(kept), updatedAt(other)];
  if (later === undefined || at === undefined || at >= later || later > instant(now) + CLOCK_SLACK_MS) return kept;
  return keptForRows(kept) || keptForRows(other) ? kept : keptAt(kept, new Date(Math.max(later + 1, from)).toISOString());
}

const isoOf = (r: Keyed): string => new Date(updatedAt(r)!).toISOString();

/** `r` as a merge keeps it at `at` for a row of a file that no other entry is: with one time for both the write and
 *  the edit. So it counts as edited then, but versions 1.2.0 to 1.5.0 know such a record only by this very text
 *  (`keptForRows`), and beside one that they don't know they keep the row as well, which then counts twice. */
const forRows = (r: Keyed, at: string): Keyed => ({ ...r, [timeField(r)]: at, author: `app ${at} ${at}` }) as Keyed;

/** Did a merge write `r` last, for a row of a file (`forRows`)? */
function keptForRows(r: Keyed): boolean {
  const { author } = r as { author?: unknown };
  if (typeof author !== "string" || !author.startsWith("app ")) return false; // true for most, and quick
  const at = isoOf(r);
  return author === `app ${at} ${at}`;
}

/**
 * `rec`, brought back over a deletion made at `deletedAt`, with a time after it: the later
 * of `now` and one millisecond past the deletion, so a deleting device whose clock runs ahead
 * still sees the record as changed after it deleted it, and doesn't suggest to delete it again. Unchanged when it
 * was already edited after the deletion, or the deletion's time can't be compared (see
 * `trustedTime`). The time goes in the field the record keeps it in: `updatedAt` on a
 * transaction, `editedAt` on the other kinds (see `updatedAt` above).
 */
export function revived(rec: Keyed, deletedAt: string, now: string): Keyed {
  const at = instant(now);
  const deleted = trustedTime(deletedAt, at);
  const edited = updatedAt(rec);
  if (deleted === undefined || (edited !== undefined && edited > deleted)) return rec;
  return { ...rec, [timeField(rec)]: new Date(Math.max(at, deleted + 1)).toISOString() } as Keyed;
}

/** `rec` from a backup, as a restore writes it over `was`, the copy that is there. A restore is a decision
 *  made now, so a merge on a device that still has `was` starts on `rec` (BUG-155): with the time of the
 *  restore, or just after `was` when that has a later one (see `revived`). When a merge starts on it anyway, that
 *  time is no edit (`keptOver`), and only there when `was` was written later: it can be kept against a deletion that
 *  `rec` is older than. When only the app wrote `was` since, `rec` reads as written by the app too, and an edit made
 *  elsewhere counts for more. When both say the same, the later time stays: it can be that of a restore. A
 *  time that can't be compared (see `trustedTime`) counts as none. */
export function restoredOver(rec: Keyed, was: Keyed, now: string): Keyed {
  const at = instant(now);
  const written = updatedAt(was);
  const same = differencesBetween(was, rec).length === 0;
  if (same && written === updatedAt(rec)) return rec;
  if (suggestFor(was, rec, at).suggestion === "theirs") return keptOver(rec, was, now, at);
  const timed = (t: number): Keyed => ({ ...rec, [timeField(rec)]: new Date(t).toISOString() });
  const near = written !== undefined && written <= at + CLOCK_SLACK_MS;
  if (same) {
    const { author } = was as { author?: string };
    return near ? { ...timed(written), ...(author ? { author } : {}) } : rec;
  }
  const later = timed(near ? Math.max(at, written + 1) : at);
  const onlyByApp = editTime(was) !== written && editTime(was) === editTime(rec);
  return onlyByApp ? writtenByApp(rec, new Date(updatedAt(later)!).toISOString()) : later;
}

/** How many records a merge ends with, given the user's choices (a conflict's choice swaps one
 *  record for another and never changes the count by itself, but can keep a deleted record that
 *  its chosen copy points at). */
export function mergedCount(
  plan: MergePlan,
  deletionChoices: Record<string, DeletionChoice> = {},
  choices: Record<string, ConflictChoice> = {},
): number {
  const settled = settleDeletions(plan, choices, deletionChoices);
  let n = plan.summary.totalAfter;
  for (const d of plan.deletions ?? []) {
    const chosen = settled.choice[conflictKey(d)] ?? d.suggestion;
    if (chosen !== d.suggestion) n += chosen === "keep" ? 1 : -1;
  }
  return n;
}

/** Stable key for a conflict (collection + id) — how the UI tracks each choice. */
export function conflictKey(c: Pick<MergeConflict, "collection" | "id">): string {
  return `${c.collection}:${c.id}`;
}

/** `<fileId>@<version>` — identity of one exact remote snapshot, as recorded in
 *  `settings.seenSnapshots`. Keyed by FILE, not by version alone: two devices can mint the
 *  same version number, and "seen v5" must never be read as "seen everyone's v5". */
export const snapshotKey = (f: { id: string; version: number }): string => `${f.id}@${f.version}`;

/** Which snapshots carrying this device's id are known to be in its own data.
 *
 *  The id alone isn't enough, in either direction:
 *   - `version`, what its database has reached. A CLONED profile copies the id while its data
 *     diverges, and would then be excused forever. A file we really wrote cannot exceed our own
 *     version, so bounding by it keeps every legitimate case (a prior session's file, a crash
 *     before `markSynced`) and still flags a diverged twin.
 *   - `since`, the version it had when it started syncing with this folder (absent: it has never
 *     synced with another). A device that leaves a folder, loads another folder's data and comes
 *     back finds its own earlier files there, and what it holds now does not descend from them:
 *     excusing them let it publish the other folder's data over this one with no review. */
export interface OwnFiles {
  deviceId: string;
  version: number;
  since?: number;
}

/** Is `file` one this device wrote from the data it holds now? Written once: the hazard rule and
 *  the baseline claim both ask, and a bound that differs between them is a guard that stops
 *  guarding. */
function isOwn(file: { version: number; deviceId: string }, own: OwnFiles): boolean {
  return file.deviceId === own.deviceId && file.version >= (own.since ?? 0) && file.version <= own.version;
}

/** Files that may still hold records this device has never incorporated.
 *
 *  Subsumption rules, each independently sound:
 *   - version STRICTLY below `watermark` — superseded by what we've synced;
 *   - key in `seen` — this device pulled or merged that exact file@version;
 *   - it is our `own`: we wrote it, from this same database, since we joined this folder;
 *   - not its own device's top version — snapshots are FULL documents, so a device's newer
 *     file contains everything its older one did (same device ⇒ same database ⇒ later export).
 *
 *  Note the strictness: a file AT the watermark is a hazard unless it is ours or recorded as
 *  seen. Snapshot versions are only monotonic per device, so two devices pushing concurrently
 *  (Drive's read-after-write lag hides each from the other's pre-push listing) can mint the
 *  SAME number — and treating "some file at v5" as "the v5 I read" let a device publish
 *  straight over a sibling's unread rows, with no merge ever offered.
 *
 *  Ties within one device are deliberately NOT collapsed either: if a device somehow has two
 *  files at its top version, both stay candidates, because subsuming an unseen one under a
 *  seen sibling would claim to hold data we've never read. */
export function unincorporatedFiles<T extends { id: string; version: number; deviceId: string }>(
  others: readonly T[],
  watermark: number,
  seen: ReadonlySet<string>,
  own?: OwnFiles,
): T[] {
  const topByDevice = new Map<string, number>();
  for (const f of others) {
    topByDevice.set(f.deviceId, Math.max(topByDevice.get(f.deviceId) ?? -Infinity, f.version));
  }
  return others.filter(
    (f) =>
      f.version === topByDevice.get(f.deviceId) &&
      f.version >= watermark &&
      !(own && isOwn(f, own)) &&
      !seen.has(snapshotKey(f)),
  );
}

/** May a snapshot at the baseline floor be recorded as incorporated WITHOUT reading it?
 *
 *  A new baseline (the v1→v2 migration, a password reset) declares every version up to its floor
 *  superseded, so each file AT that floor must be accounted for or its rows are published over
 *  silently. Only two cases are free:
 *   - `own`: our own device wrote it, from this same database, so our export can't lack its rows
 *     (see `OwnFiles` for what that takes);
 *   - `seen` — we already pulled or merged that exact file@version.
 *  Everything else must be DECODED and unioned in first; if that fails, it stays unclaimed and the
 *  ordinary push guard keeps protecting it. A blocked push beats a silent overwrite. */
export function baselineClaim(
  file: { id: string; version: number; deviceId: string },
  ctx: { own: OwnFiles; seen: ReadonlySet<string> },
): "own" | "seen" | "must-read" {
  // The same bounds as `unincorporatedFiles`: our id on a file beyond our own version (a cloned
  // profile) or from before we joined this folder must be read like any stranger's.
  if (isOwn(file, ctx.own)) return "own";
  if (ctx.seen.has(snapshotKey(file))) return "seen";
  return "must-read";
}
