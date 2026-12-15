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
//      silently — it's returned for the user to choose, with a suggestion (the newer copy
//      when both carry an edit time, `updatedAt` or else `editedAt`, else this device's).
//
//   3. A record ONE side has and the OTHER deleted is a DELETION: also never resolved silently.
//      Each device remembers what it deleted (see ./deletions) and its snapshots carry that
//      list, so the plan can tell "deleted on that device" from "not seen there yet". The
//      suggestion is to delete it, unless the record was edited after it was deleted, and no
//      choice deletes one that a record staying in the merge points at.
//
// A deletion nobody recorded (made before the record existed, by an older copy of the app, or
// pushed out of the capped list) still looks like "not seen yet": that record is kept, and comes
// back. That's the recoverable direction (delete it again), unlike silent data loss.

import type { Keyed } from "./diff";
import { deletionKey, type Deletion } from "./deletions";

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
  /** Pre-selected side: the newer copy when both are timestamped, else "mine". */
  suggestion: ConflictChoice;
  /** True when the suggestion came from timestamps rather than the fallback. */
  suggestionFromTimestamps: boolean;
  /** True when both timestamps exist and are EQUAL — the suggestion is then arbitrary, and
   *  the UI must not claim one side "was edited more recently". */
  timestampsEqual: boolean;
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
 *  - "used": a record that stays in the merge uses it (an expense's account, a trade's
 *    investment), and deleting it would leave that record pointing at nothing: kept.
 *  - "with": part of a record that stays (a trade of an investment), deleted together with it on
 *    the same device at the same moment: keep it with that record, so the record comes back
 *    whole. */
export type DeletionReason = "deleted" | "edited-after" | "clock" | "joining" | "used" | "with";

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
  /** Records one side has and the other deleted: the other thing to ask about. */
  deletions: MergeDeletion[];
  /** For each record in `deletions` (by `conflictKey`), the records that point at it. */
  usedBy?: Record<string, readonly MergeUse[]>;
  /** For each record in `deletions` that is part of another one in `deletions`, deleted together
   *  with it (same device, same moment): that one's `conflictKey`. */
  wholes?: Record<string, string>;
  summary: {
    /** Records ONLY this device had, and the other didn't delete. Kept, but note this is not
     *  "how many of mine survive": records present on both sides are counted in
     *  `identical`/`conflicts` instead. Displaying this as "kept from this device" would
     *  undercount badly. */
    onlyHere: number;
    /** Records ONLY the other device had, and this one didn't delete: adopted (the visible
     *  gain from merging). */
    onlyOther: number;
    /** Records byte-identical on both sides. */
    identical: number;
    /** Records needing a decision (= conflicts.length). */
    conflicts: number;
    /** Records one device deleted (= deletions.length). */
    deletions: number;
    /** Total records after merging with every suggestion taken, across all collections. */
    totalAfter: number;
  };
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

/** Fields that record WHO/WHEN a row was written rather than what it says. Two devices
 *  independently materialising the same record (e.g. an autopay transfer, which has a
 *  deterministic id) differ only here — that is NOT a difference worth asking a human
 *  about, and treating it as one manufactured dozens of undecidable "conflicts" whose two
 *  options rendered identically. */
const BOOKKEEPING = new Set(["updatedAt", "editedAt", "author"]);

/** `false` and "field absent" mean the same thing for the app's optional boolean flags
 *  (`archived`, `excludeFromBalance`, …). One code path writes an explicit `archived: false`
 *  (un-archiving) while every other copy simply omits the key, which otherwise produced a
 *  "conflict" whose two options both meant "not archived" — undecidable by construction. */
const sameEmptiness = (a: unknown, b: unknown): boolean =>
  (a === undefined || a === false) && (b === undefined || b === false);

/** Fields that genuinely differ, with both values. Excludes `id` and bookkeeping. */
function differencesBetween(a: Keyed, b: Keyed): FieldDifference[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: FieldDifference[] = [];
  for (const k of keys) {
    if (k === "id" || BOOKKEEPING.has(k)) continue;
    const av = (a as unknown as Record<string, unknown>)[k];
    const bv = (b as unknown as Record<string, unknown>)[k];
    if (sameEmptiness(av, bv)) continue;
    if (stableString(av) !== stableString(bv)) out.push({ field: k, mine: av, theirs: bv });
  }
  return out.sort((x, y) => x.field.localeCompare(y.field));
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
  const look = (
    list: readonly Deletion[] | undefined,
    holder: Record<string, readonly Keyed[]>,
    other: Record<string, readonly Keyed[]>,
    deletedOn: MergeDeletion["deletedOn"],
  ): void => {
    if (!list || list.length === 0) return;
    const byKey = new Map(list.map((d) => [deletionKey(d.collection, d.id), d]));
    for (const [collection, rows] of Object.entries(holder)) {
      const otherIds = new Set((other[collection] ?? []).map((r) => r.id));
      for (const record of rows) {
        if (otherIds.has(record.id)) continue;
        const d = byKey.get(deletionKey(collection, record.id));
        if (!d) continue;
        const deleted = trustedTime(d.at, now);
        const edited = updatedAt(record);
        const reason: DeletionReason =
          deleted === undefined
            ? "clock"
            : edited !== undefined && edited > deleted
              ? "edited-after"
              : deletedOn === "there" && ctx.joining
                ? "joining"
                : "deleted";
        out.set(deletionKey(collection, record.id), {
          collection,
          id: record.id,
          record,
          deletedOn,
          at: d.at,
          suggestion: reason === "deleted" ? "delete" : "keep",
          reason,
        });
      }
    }
  };
  // The other device has it and this one deleted it; then the reverse.
  look(ctx.here, remote, local, "here");
  look(ctx.there, local, remote, "there");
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
  const conflicts: MergeConflict[] = [];
  const found = findDeletions(local, remote, { ...ctx, now });
  const deletions = [...found.values()];
  const summary = { onlyHere: 0, onlyOther: 0, identical: 0, conflicts: 0, deletions: deletions.length, totalAfter: 0 };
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
    for (const a of mine) {
      const b = theirsById.get(a.id);
      if (!b) {
        const deleted = found.get(deletionKey(collection, a.id));
        if (deleted) {
          out.push(deleted);
        } else {
          out.push(a);
          summary.onlyHere++;
        }
        noteUses(collection, a);
        continue;
      }
      theirsById.delete(a.id);
      const differences = differencesBetween(a, b);
      const aAt = updatedAt(a);
      const bAt = updatedAt(b);
      if (differences.length === 0) {
        // Same content. Either byte-identical, or differing ONLY in who/when wrote it —
        // asking the user to choose there is a question with no answer. Keep the newer copy
        // so the timestamps converge (the stamped one when only one has a stamp), otherwise ours.
        const kept = bAt && (!aAt || bAt > aAt) ? b : a;
        out.push(kept);
        noteUses(collection, kept);
        summary.identical++;
        continue;
      }
      // Last-write-wins ONLY when both sides timestamp the record. A missing timestamp must
      // not read as "older", or every untimestamped record would default to the other device.
      const bothTimestamped = !!aAt && !!bAt;
      const suggestion: ConflictChoice = bothTimestamped && bAt > aAt ? "theirs" : "mine";
      conflicts.push({
        collection,
        id: a.id,
        mine: a,
        theirs: b,
        changedFields: differences.map((d) => d.field),
        differences,
        suggestion,
        suggestionFromTimestamps: bothTimestamped && aAt !== bAt,
        timestampsEqual: bothTimestamped && aAt === bAt,
      });
      out.push(suggestion === "mine" ? a : b);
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
      else if (r.suggestion === "keep") out.push(keptCopy(r, now));
    }
    merged[collection] = out;
    summary.totalAfter += out.length;
  }
  return { merged, conflicts, deletions, usedBy, wholes, summary };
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
 * Apply the user's choices on top of a plan's `merged` data: per conflict, and per record one
 * device deleted. Both are keyed by `conflictKey` (a record is never both: a conflict is on both
 * sides, a deletion on one); anything unspecified keeps the plan's suggestion. A choice to delete
 * a record that a staying record points at is overruled (see `settleDeletions`).
 *
 * A record kept although it was deleted and not changed since gets an edit time after the
 * deletion (see `keptCopy`): keeping it is a decision made now, newer than the deletion it
 * overrides, so a device that remembers the deletion loads it without asking again instead of
 * offering to delete it once more.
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
    byId.set(c.id, chosen === "mine" ? c.mine : c.theirs);
    swaps.set(c.collection, byId);
  }
  // Likewise only the deletions whose outcome differs: a record to put back, or one to leave out.
  const settled = settleDeletions(plan, choices, deletionChoices);
  const putBack = new Map<string, Keyed[]>();
  const leaveOut = new Map<string, Set<string>>();
  for (const d of plan.deletions ?? []) {
    const chosen = settled.choice[conflictKey(d)] ?? d.suggestion;
    if (chosen === d.suggestion) continue;
    if (chosen === "keep") putBack.set(d.collection, [...(putBack.get(d.collection) ?? []), keptCopy(d, now)]);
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

/** The record a merge keeps for a deletion: as it is when it was changed after the deletion (or
 *  the deletion's time can't be compared), else stamped as just edited (see `revived`). */
function keptCopy(d: MergeDeletion, now: string): Keyed {
  // "with", "used", "joining" and a kept "deleted" were not changed after the deletion: stamped.
  return d.reason === "edited-after" || d.reason === "clock" ? d.record : revived(d.record, d.at, now);
}

/**
 * `rec`, brought back over a deletion made at `deletedAt`, with an edit time after it: the later
 * of `now` and one millisecond past the deletion, so a deleting device whose clock runs ahead
 * still sees the record as changed after it deleted it, and doesn't ask again. Unchanged when it
 * was already edited after the deletion, or the deletion's time can't be compared (see
 * `trustedTime`). The time goes in the field the record keeps it in: `updatedAt` on a
 * transaction, `editedAt` on the other kinds (see `updatedAt` above).
 */
export function revived(rec: Keyed, deletedAt: string, now: string): Keyed {
  const at = instant(now);
  const deleted = trustedTime(deletedAt, at);
  const edited = updatedAt(rec);
  if (deleted === undefined || (edited !== undefined && edited > deleted)) return rec;
  const field = "updatedAt" in (rec as unknown as Record<string, unknown>) ? "updatedAt" : "editedAt";
  return { ...rec, [field]: new Date(Math.max(at, deleted + 1)).toISOString() } as Keyed;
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
