// Shows what an incoming snapshot will change BEFORE it replaces local data.
//
// Performance on large diffs (years of transactions): collections are collapsed
// by default, so the initial render is just a handful of summary rows regardless
// of diff size. Expanding a collection renders at most ROW_CAP rows inside a
// bounded, scrollable box (with a "+N more" note), so the DOM stays small and
// scrolling stays smooth even for thousands of changes.

import { useMemo, useState } from "react";
import type { CollectionDiff, DatasetDiff, Keyed, Modified } from "../../../lib/sync/diff";
import { clockUnclear, clockUnclearIn, newerHere, newerHereIn, type MergeDeletion } from "../../../lib/sync/merge";
import { recomputedFields } from "../state/store";
import { DELETION_CAP, deletionKey } from "../../../lib/sync/deletions";
import { formatDate, todayIso } from "../../../lib/util/format";
import { forgottenAddition } from "../state/sync-controller";
import { UI } from "../../../config";
import { Collections } from "../model/schema";
import { Badge, Button, Modal } from "./components";
import {
  addedAgain,
  changesToShow,
  collectionLabel,
  day,
  humanField,
  latestDeletionDay,
  missingText,
  money_,
  rowsBackText,
  savedAtText,
  sectionCounts,
  showValue,
  SYNC_HELP,
  typeWord,
  writtenAgainNote,
  type DisplayContext,
} from "./merge-labels";
import { useTooSoon } from "./use-too-soon";

const NO_DELETIONS: MergeDeletion[] = []; // one for every render, for the memos
const ROW_CAP = UI.DIFF_ROW_CAP; // max records rendered per section — keeps the DOM bounded

/** Compact display of any field value (objects truncated). */
function val(v: unknown): string {
  if (v === undefined || v === null) return "—";
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    return s.length > 80 ? `${s.slice(0, 79)}…` : s;
  }
  return String(v);
}

/** Best-effort one-line label for a record, across any collection.
 *
 *  `display` supplies the currency for a record that doesn't carry one (a holding event's money
 *  is in its parent holding's currency); without it the amount is shown as a plain number,
 *  which is the only honest option — never a guessed symbol. */
function summarize(rec: Keyed, display?: DisplayContext): string {
  const r = rec as unknown as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof r.date === "string" && r.date) parts.push(day(r.date));
  if (typeof r.name === "string" && r.name) parts.push(r.name);
  if (typeof r.type === "string") parts.push(typeWord(r.type));
  if (typeof r.amount === "number") {
    parts.push(display ? money_(r.amount, rec, display) : String(r.amount));
  }
  if (r.units !== undefined && r.price !== undefined) parts.push(`${val(r.units)}×${val(r.price)}`);
  if (typeof r.note === "string" && r.note) parts.push(`"${r.note}"`);
  return parts.length ? parts.join(" · ") : rec.id;
}

function MoreNote({ count, newer = 0 }: { count: number; /** Of the rows not shown, how many are newer here. */ newer?: number }) {
  if (count <= ROW_CAP) return null;
  return (
    <li className="py-1 italic text-slate-400">
      {count - ROW_CAP} more not shown{newer > 0 && ` (${newer} of them newer here)`}
    </li>
  );
}

function CollectionSection({
  name,
  d,
  display,
  markNewer,
  mayBeDeleted,
  rowsBack,
}: {
  name: string;
  d: CollectionDiff<Keyed>;
  display?: DisplayContext;
  /** Mark, and list first, the changed records whose copy here is the newer one, so the ones the
   *  warning counts can be found among the others. Off for a restore. */
  markNewer?: boolean;
  /** Mark, and list first, the added records that may be ones this device deleted and no longer
   *  lists (see `forgottenAddition`). */
  mayBeDeleted?: (collection: string, record: Keyed) => boolean;
  /** Mark, and list first, the added records that were deleted before. */
  rowsBack?: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState(false);
  const added = useMemo(() => {
    const mark = (r: Keyed): string | undefined =>
      rowsBack?.has(deletionKey(name, r.id)) ? "deleted before" : mayBeDeleted?.(name, r) ? "may have been deleted" : undefined;
    const rows = d.added.map((r) => ({ r, flagged: open ? mark(r) : undefined }));
    return [...rows.filter((x) => x.flagged), ...rows.filter((x) => !x.flagged)];
  }, [open, mayBeDeleted, rowsBack, name, d.added]);
  // Worked out only once the section is opened: a closed section renders no rows.
  const modified = useMemo(() => {
    // A field the app writes again (a card payment's amount, what a recurring payment has from its rule) gets a
    // note: it isn't a change to keep.
    const worked = (m: Modified<Keyed>) => recomputedFields(name, m.before, m.after);
    if (!open || !markNewer) return d.modified.map((m) => ({ m, newer: false, unclear: false, worked: open ? worked(m) : undefined }));
    const rows = d.modified.map((m) => ({
      m,
      newer: newerHereIn(name, m, recomputedFields),
      unclear: clockUnclearIn(name, m, recomputedFields),
      worked: worked(m),
    }));
    const first = (r: (typeof rows)[number]): boolean => r.newer || r.unclear;
    return [...rows.filter(first), ...rows.filter((r) => !first(r))];
  }, [open, markNewer, name, d.modified]);
  return (
    <li className="py-2">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
      >
        <span className="text-slate-700">
          <span className="mr-1 inline-block w-3 text-slate-400">{open ? "▾" : "▸"}</span>
          {collectionLabel(name)}
        </span>
        <span className="text-xs text-slate-500">{sectionCounts(d)}</span>
      </button>
      {open && (
        <div className="mt-2 max-h-64 overflow-y-auto rounded-md bg-slate-50 p-2 text-xs">
          <ul className="space-y-0.5">
            {added.slice(0, ROW_CAP).map(({ r, flagged }) => (
              <li key={`a-${r.id}`} className="text-green-700">
                <span className="font-medium">New:</span> {summarize(r, display)}
                {flagged && (
                  <span className="ml-1 rounded bg-amber-100 px-1 font-semibold text-amber-900">{flagged}</span>
                )}
              </li>
            ))}
            <MoreNote count={d.added.length} />
            {modified.slice(0, ROW_CAP).map(({ m, newer, unclear, worked }) => (
              <li key={`m-${m.id}`} className="text-amber-700">
                <span className="font-medium">Changed:</span> {summarize(m.after, display)}
                {newer && (
                  <span className="ml-1 rounded bg-amber-100 px-1 font-semibold text-amber-900">newer here</span>
                )}
                {unclear && (
                  <span className="ml-1 rounded bg-amber-100 px-1 font-semibold text-amber-900">can't tell which is newer</span>
                )}
                <ul className="ml-4 text-slate-500">
                  {changesToShow(m, display).map((f) => {
                    const before = (m.before as unknown as Record<string, unknown>)[f];
                    const after = (m.after as unknown as Record<string, unknown>)[f];
                    return (
                      <li key={f}>
                        {display ? humanField(f) : f}:{" "}
                        {display ? showValue(f, before, m.before, display, after) : val(before)} →{" "}
                        {display ? showValue(f, after, m.after, display, before) : val(after)}
                        {worked?.has(f) && (
                          <>
                            {" "}
                            <span className="text-slate-400">{writtenAgainNote(m.id)}</span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
            <MoreNote count={d.modified.length} newer={modified.slice(ROW_CAP).filter((r) => r.newer).length} />
            {d.removed.slice(0, ROW_CAP).map((r) => (
              <li key={`r-${r.id}`} className="text-red-700">
                <span className="font-medium">Removed:</span> {summarize(r, display)}
              </li>
            ))}
            <MoreNote count={d.removed.length} />
          </ul>
        </div>
      )}
    </li>
  );
}

export function DiffModal({
  diff,
  onConfirm,
  onMerge,
  onCancel,
  hasLocalChanges,
  display,
  isRestore,
  outstandingOthers,
  deletions = NO_DELETIONS,
  rowsBack,
  forgotten,
  savedAt,
}: {
  diff: DatasetDiff;
  /** When this snapshot was saved to the shared folder (its listing's `savedAt`), shown under the
   *  title in place of the version number it used to show. Absent, or unreadable, when the listing
   *  didn't say: then nothing is shown. */
  savedAt?: string;
  onConfirm: () => void;
  /** Keep BOTH sides instead of replacing local (see planMerge). Offered when this device
   *  has unsynced work the incoming snapshot would overwrite or drop. */
  onMerge?: () => void;
  onCancel: () => void;
  /** True when this device has edits it hasn't synced yet. WITHOUT this, a "modified" record
   *  is indistinguishable from a purely one-sided remote edit, and the dialog wrongly accused
   *  a clean device of having competing changes while styling the correct action as
   *  destructive. Clean device ⇒ this is a fast-forward: replacing is right and safe. */
  hasLocalChanges?: boolean;
  /** Name/value formatter, so the detail rows read as names and sentences rather than UUIDs
   *  and JSON. Optional: without it the rows fall back to the raw compact rendering. */
  display?: DisplayContext;
  /** A backup RESTORE is a deliberate roll-back, not a catch-up — the wording must not tell
   *  the user they're being "brought up to date". */
  isRestore?: boolean;
  /** Snapshots that will still be unreconciled AFTER this load. Loading one file out of several
   *  is not "up to date", and the button used to say it was — while offering no Merge, because
   *  the loss check only ever looked at OUR rows. */
  outstandingOthers?: number;
  /** Records one device deleted (BUG-03, BUG-04), from the review check: "here" ones this
   *  snapshot would bring back, "there" ones among those it removes. */
  deletions?: MergeDeletion[];
  /** The records it adds that were deleted before (`RemoteCheck.rowsBack`). */
  rowsBack?: ReadonlySet<string>;
  /** This device's deletion list was cut at the cap: up to when, and how many records this snapshot
   *  adds may be ones deleted here (`RemoteCheck.forgotten`). */
  forgotten?: { before: string; added: number };
}) {
  // What loading would bring back that this device deleted and nobody changed since: the
  // start-up check stops for these instead of loading them, so this is where it is said.
  const comingBack = deletions.filter((d) => d.deletedOn === "here" && d.suggestion === "delete");
  const rowsBackCount = rowsBack?.size ?? 0;
  const tooSoon = useTooSoon(false, diff); // it can come up right under the tap on "Decrypt & restore", or in place of another one
  // Additions that may be deletions this device no longer lists. Not for a restore: what it adds
  // back is what the person chose to restore.
  const forgottenCount = !isRestore && forgotten ? forgotten.added : 0;
  const mayBeDeleted = useMemo(
    () => (!isRestore && forgotten && forgotten.added > 0 ? forgottenAddition(deletions, forgotten.before) : undefined),
    [isRestore, forgotten, deletions],
  );
  const deletedThere = deletions.filter((d) => d.deletedOn === "there");
  const inFile = deletedThere.filter((d) => d.reason === "in-file").length;
  // "keep both" is only true while the merge's suggestions keep everything. The same words as the
  // merge dialog's own button.
  const mergeLabel = deletions.some((d) => d.suggestion === "delete") ? "Merge" : "Merge and keep both";
  const latest = latestDeletionDay;
  const saved = isRestore ? undefined : savedAtText(savedAt);
  const rows = Object.entries(diff.collections).filter(
    ([, d]) => d.added.length || d.removed.length || d.modified.length,
  );
  // Two distinct dangers, and conflating them cost real data:
  //
  //  - `removed > 0` means the snapshot LACKS records this device has. That destroys data
  //    whether or not we have unsynced edits — e.g. the other device restored an old backup
  //    and published it. The older snapshot still holding those rows is unreachable through
  //    the UI (only the highest version is ever loaded), so replacing here is unrecoverable.
  //  - `modified > 0` only endangers us when we have UNSYNCED edits of our own; with a clean
  //    device it just means the other side edited a record, and adopting it is correct.
  // One name for the destructive action, so the warning and the button can't drift apart —
  // the body called the file "this backup" while the button said "Replace with snapshot".
  const replaceLabel = isRestore ? "Replace with this backup" : "Replace with snapshot";
  // ONE noun for the file throughout. "Snapshot" is this app's word for a Drive sync file, so
  // using it in a restore's title and warning headline — beside a body that says "this backup" —
  // let the most consequential warning read as being about something else entirely.
  const fileNoun = isRestore ? "backup" : "snapshot";
  const moreToReconcile = (outstandingOthers ?? 0) > 0;
  const snapshotMissesRecords = diff.summary.removed > 0;
  // Payments of something recurring that the file has too are due again afterwards.
  const again = useMemo(
    () => (display ? addedAgain(diff.collections[Collections.transactions]?.removed ?? [], new Set(deletions.filter((d) => d.deletedOn === "there").map((d) => d.id)), display.record, todayIso()) : 0),
    [diff, deletions, display],
  );
  const wouldOverwriteOurEdits = !!hasLocalChanges && diff.summary.modified > 0;
  // Records whose copy HERE is the newer one by the merge's own rule. A clean device is no proof
  // that replacing is safe: a merge on another device that kept its older copy (picked, or the
  // default of an older version of the app) publishes it, and loading it here undid the newer edit
  // on the one device that still had it. Not for a restore: rolling back is what it is for.
  const keptHere = useMemo(() => (isRestore ? 0 : newerHere(diff, recomputedFields)), [diff, isRestore]);
  // The changed records worth a check: not one whose only change is a value the app works out
  // again (a card payment's amount), which its row says it writes again anyway.
  const toCheck = useMemo(() => {
    let n = 0;
    for (const [name, d] of Object.entries(diff.collections)) {
      for (const m of d.modified) {
        const worked = recomputedFields(name, m.before, m.after);
        if (!worked || m.changes.some((f) => !worked.has(f))) n++;
      }
    }
    return n;
  }, [diff]);
  const newerOnThisDevice = keptHere > 0;
  // Records whose edit times can't be compared (a clock set more than a day ahead): loading may put
  // an older copy back, so the review says so and offers Merge, as for a newer copy here.
  const unclear = useMemo(() => (isRestore ? 0 : clockUnclear(diff, recomputedFields)), [diff, isRestore]);
  const wouldLoseLocal = snapshotMissesRecords || wouldOverwriteOurEdits || newerOnThisDevice || unclear > 0;
  // Merge is worth offering in two situations: replacing would lose our rows, OR other snapshots
  // are still unreconciled (there a replace provably cannot converge — it resets the
  // reconciled-log to the one file it loaded — while a merge accumulates and clears the guard).
  // The identical-data case belongs in the second: `previewMerge` handles a zero-conflict doc
  // fine, commits dirty, and PRESERVES earlier acknowledgements, which the replace discards.
  // And when it brings back what this device deleted: a merge keeps that deleted unless chosen.
  const mergeOffered =
    !!onMerge && ((diff.summary.changed && wouldLoseLocal) || moreToReconcile || comingBack.length > 0);

  return (
    <Modal
      title={isRestore ? "Restore this backup?" : "Load the newest snapshot?"}
      onClose={onCancel}
      info={isRestore ? SYNC_HELP.restore : SYNC_HELP.load}
    >
      <div className="space-y-4">
        {!isRestore && (
          <p className="text-xs text-slate-500">
            A snapshot is the copy of your data that your devices share through your Google Drive folder.
            {saved && ` This one was saved ${saved}.`}
          </p>
        )}
        {/* Rendered for BOTH branches: the identical-data case needs it MOST, because there the
            only other text says the load unblocks syncing — which it doesn't while anything is
            still unreconciled. */}
        {moreToReconcile && (
          <p className="rounded-lg bg-blue-50 p-3 text-xs text-blue-900">
            {outstandingOthers === 1 ? "1 more snapshot" : `${outstandingOthers} more snapshots`} in the shared
            folder still {outstandingOthers === 1 ? "needs" : "need"} merging on this device, and this device can't
            send its changes until {outstandingOthers === 1 ? "it is" : "they are"}.{" "}
            {mergeOffered ? (
              <>
                <b>{mergeLabel}</b> is the way through: it combines this snapshot with what's here and
                counts it as merged. Replacing only swaps which snapshot this device holds, so repeating it
                can never finish: you'd come back to this screen every time.
              </>
            ) : (
              <>
                Use <b>Pull latest</b> and choose <b>Merge</b> for{" "}
                {outstandingOthers === 1 ? "it" : "each of them"}: replacing only swaps which snapshot this
                device holds, so it can never finish on its own.
              </>
            )}
          </p>
        )}
        {diff.summary.changed ? (
          <>
            <p className="text-sm text-slate-600">
              {wouldLoseLocal
                ? isRestore
                  ? "Restoring this backup replaces your local data. Tap a section to see exactly what changes:"
                  : "This will replace your local data. Tap a section to see exactly what changes:"
                : (comingBack.length > 0 || rowsBackCount > 0) && !isRestore
                  ? "This snapshot brings back records that were deleted. Tap a section to see what changes:"
                  : hasLocalChanges
                  ? // Dirty, yet nothing shows as modified/removed — the classic case is a local
                    // DELETE, which appears as an "added" record coming back. Never tell this
                    // user they have no unsynced changes — and name the right SOURCE: on a
                    // restore the rows come back from the file they picked, not from a device.
                    `You have unsynced changes on this device. Nothing of yours would be overwritten, but anything you deleted here that still exists ${isRestore ? "in this backup" : "on the other device"} will come back. Tap a section to see what changes:`
                  : isRestore
                    ? "Restoring this backup replaces what's here with the backup's contents. Tap a section to see what changes:"
                    : moreToReconcile
                      ? // "brings it up to date" is FALSE while other snapshots are unreconciled —
                        // and it was the first, largest text on the screen, directly above the note
                        // saying the opposite. Keep the reassurance (nothing of theirs is at risk),
                        // drop the completeness claim; the note below supplies the rest.
                        "This device has no unsynced changes, so nothing of yours is at risk here. Tap a section to see what changes:"
                      : toCheck > 0
                        ? // BUG-05: "just brings it up to date" also stood over a merge on the other
                          // device that kept its own copy of an edit made here.
                          `This device has no unsynced changes. The other device changed ${toCheck === 1 ? "1 record" : `${toCheck} records`} you have here: check ${toCheck === 1 ? "it" : "them"}, since a merge there may have kept its own copy over an edit made here. Tap a section to see what changes:`
                        : "This device has no unsynced changes, so this just brings it up to date. Tap a section to see what changes:"}
            </p>
            {/* NOT gated on `onMerge`: a restore is offered no merge, and it was exactly the
                restore path — an older backup missing rows this device has — that showed the
                bare "replaces your local data" with no count and no unrecoverable warning,
                while the identical situation via Pull latest shouted it. */}
            {wouldLoseLocal && (
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                {snapshotMissesRecords ? (
                  <>
                    <b>
                      This {fileNoun} is missing {diff.summary.removed} record
                      {diff.summary.removed === 1 ? "" : "s"} that exist{diff.summary.removed === 1 ? "s" : ""} on
                      this device.
                    </b>{" "}
                    {missingText(diff.summary.removed, again, replaceLabel, fileNoun)}
                    {deletedThere.length > 0 && (
                      <>
                        {" "}
                        {deletedThere.length === diff.summary.removed
                          ? diff.summary.removed === 1
                            ? "It was"
                            : "All of them were"
                          : `${deletedThere.length} of ${again > 0 ? `the ${diff.summary.removed}` : "them"} ${deletedThere.length === 1 ? "was" : "were"}`}{" "}
                        deleted on the other device (the latest on {latest(deletedThere)}).
                        {inFile > 0 &&
                          onMerge &&
                          ` A file imported here has ${inFile === deletedThere.length ? (inFile === 1 ? "it" : "them") : `${inFile} of those`} too, and that import wasn't known there: “${mergeLabel}” suggests keeping ${inFile === 1 ? "it" : "them"}.`}
                      </>
                    )}
                  </>
                ) : wouldOverwriteOurEdits ? (
                  <>
                    <b>You have changes on this device that haven't synced yet.</b> “{replaceLabel}”
                    discards them: {diff.summary.modified} record
                    {diff.summary.modified === 1 ? "" : "s"} would be overwritten.
                  </>
                ) : null}
                {newerOnThisDevice &&
                  (!snapshotMissesRecords && wouldOverwriteOurEdits ? (
                    // The same records were just counted as overwritten: say how many of THEM are
                    // newer here, rather than a second count that reads as more records.
                    <>
                      {" "}
                      <b>
                        {keptHere === diff.summary.modified
                          ? keptHere === 1
                            ? "It looks"
                            : "All of them look"
                          : `${keptHere} of them ${keptHere === 1 ? "looks" : "look"}`}{" "}
                        newer here than in this {fileNoun}
                      </b>
                      , going by when {keptHere === 1 ? "it was" : "each was"} last changed (marked “newer here” in the list
                      below).
                    </>
                  ) : (
                    <>
                      {(snapshotMissesRecords || wouldOverwriteOurEdits) && " "}
                      <b>
                        {keptHere === 1 ? "1 record here looks" : `${keptHere} records here look`} newer than{" "}
                        {keptHere === 1 ? "its copy" : "their copies"} in this {fileNoun}
                      </b>
                      , going by when {keptHere === 1 ? "it was" : "each was"} last changed (marked “newer here” in the list
                      below). “{replaceLabel}”
                      puts the older {keptHere === 1 ? "copy" : "copies"} back here.
                      {!hasLocalChanges &&
                        " This usually means a merge on another device kept its own copy. If that was chosen on purpose, or the change there was made with an older version of the app (which saves no edit time), the snapshot's copy is the right one."}
                    </>
                  ))}
                {unclear > 0 && (
                  <>
                    {" "}
                    <b>
                      {/* Counted among the records just said to be overwritten: "of them", so it
                          doesn't read as more records. */}
                      {!snapshotMissesRecords && wouldOverwriteOurEdits
                        ? `${unclear} of them can't`
                        : unclear === 1
                          ? "1 record can't"
                          : `${unclear} records can't`}{" "}
                      be compared with {unclear === 1 ? "its copy" : "their copies"} in this {fileNoun}
                    </b>
                    : an edit time is more than a day later than this device's clock, so a clock is set wrong and
                    nothing says which copy is newer (marked “can't tell which is newer” in the list below). “
                    {replaceLabel}” may put an older copy back here: check this device's date and time, then compare
                    both copies.
                  </>
                )}
                {onMerge &&
                  (newerOnThisDevice
                    ? ` “${mergeLabel}” instead asks you about items that differ (suggesting the newer copy${unclear > 0 ? " where the edit times can tell" : ""}) and items one device deleted, and keeps everything else from both sides.`
                    : ` “${mergeLabel}” instead asks you about items that differ and items one device deleted, and keeps everything else from both sides.`)}
              </p>
            )}
            {/* What a restore removes is remembered as deleted and travels with this device's
                snapshots (BUG-04). A device on an older version of the app doesn't read that, and
                its merge still brings the records back: say so where the restore is confirmed. */}
            {isRestore && diff.summary.removed > again && (
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                Your other devices still have the records this restore removes. This device remembers them as
                deleted: if another device merges, it suggests deleting them there too, and this device asks before
                taking any of them back. A device still on an older version of the app brings them back when it
                merges, so update every device first.
              </p>
            )}
            {comingBack.length > 0 && !isRestore && (
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                <b>
                  {comingBack.length === 1
                    ? "1 record it adds was"
                    : `${comingBack.length} records it adds were`}{" "}
                  deleted on this device
                </b>{" "}
                (the latest on {latest(comingBack)}): another device still had{" "}
                {comingBack.length === 1 ? "it" : "them"}. Loading this snapshot brings{" "}
                {comingBack.length === 1 ? "it" : "them"} back.
                {onMerge &&
                  (comingBack.length === 1
                    ? " “Merge” suggests keeping it deleted, and lets you choose."
                    : " “Merge” suggests keeping them deleted, and lets you choose for each.")}
              </p>
            )}
            {rowsBackCount > 0 && (
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                <b>{rowsBackText(rowsBackCount)[0]}</b> {rowsBackText(rowsBackCount, mergeOffered ? mergeLabel : undefined)[1]}
              </p>
            )}
            {forgottenCount > 0 && forgotten && (
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                This device remembers only its latest {DELETION_CAP.toLocaleString()} deletions, and no longer lists
                ones made on or before {formatDate(forgotten.before)}.{" "}
                <b>
                  {forgottenCount === 1 ? "1 record" : `${forgottenCount} records`} this snapshot adds{" "}
                  {forgottenCount === 1 ? "was" : "were"} last changed by then
                </b>{" "}
                or {forgottenCount === 1 ? "was" : "were"} saved without a date of change, so{" "}
                {forgottenCount === 1 ? "it" : "some"} may be {forgottenCount === 1 ? "one" : "ones"} deleted before
                then, here or on another device (marked “may have been deleted” in the list below). Loading brings{" "}
                {forgottenCount === 1 ? "it" : "them"} back: check {forgottenCount === 1 ? "it" : "them"} afterwards
                and delete any you don't want.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Badge tone="green">{diff.summary.added} new</Badge>
              <Badge tone="amber">{diff.summary.modified} changed</Badge>
              <Badge tone="red">{diff.summary.removed} removed</Badge>
            </div>
            <ul className="divide-y divide-slate-100 text-sm">
              {rows.map(([name, d]) => (
                <CollectionSection
                  key={name}
                  name={name}
                  d={d}
                  display={display}
                  markNewer={!isRestore}
                  mayBeDeleted={mayBeDeleted}
                  rowsBack={rowsBack}
                />
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-slate-600">
            {isRestore
              ? // A restore does NOT advance the synced version (store.applyDocument: "a plain
                // restore acknowledges nothing"), so it cannot unblock a sync — promising that
                // here would be false.
                "This backup holds exactly the data you already have, so loading it changes nothing."
              : moreToReconcile
                ? // Identical data, but other snapshots are unreconciled. Merging records this one
                  // and KEEPS what was reconciled before; loading it replaces — which changes no
                  // data here, yet resets the reconciled-log to this single file, undoing earlier
                  // merges. Say that, since the two buttons are not equivalent.
                  "The data is identical to what you have, so there's nothing to choose. Use Merge and keep both to count this snapshot as merged; loading it instead would drop the record of any snapshot you'd already merged."
                : "The data is identical to what you have. Load it anyway so this device counts as up to date. If syncing was waiting on this, it can carry on."}
          </p>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className="min-h-11" onClick={onCancel}>
            Not now
          </Button>
          {/* Offered whenever replacing would LOSE something — including on a clean device, where a
              snapshot missing our records is exactly the unrecoverable case — AND whenever other
              snapshots are still unreconciled, because there a replace cannot converge at all and
              merging is the only action that clears the guard. */}
          {mergeOffered && (
            <Button className="min-h-11" onClick={onMerge}>
              {mergeLabel}
            </Button>
          )}
          {/* Enabled after the first second: even an identical newer version must be loadable so
              the user can acknowledge it (advancing the synced version) and
              un-stick a sync blocked by a newer remote. Styled destructive ONLY when local
              work would actually be lost. */}
          {/* When Merge is the recommended route, the replace must not share its visual weight —
              it sat last (thumb-reachable on mobile) in the same blue as the action the note says
              "can never finish". */}
          <Button
            className="min-h-11"
            variant={wouldLoseLocal ? "danger" : mergeOffered ? "ghost" : "primary"}
            disabled={tooSoon}
            onClick={onConfirm}
          >
            {!diff.summary.changed
              ? isRestore
                ? "Restore this backup"
                : moreToReconcile
                  ? "Load this snapshot" // nothing is acknowledged while the watermark is held
                  : "Load it"
              : wouldLoseLocal
                ? replaceLabel
                : isRestore
                  ? "Restore this backup"
                  : moreToReconcile || comingBack.length > 0 || rowsBackCount > 0
                    ? "Load this snapshot"
                    : "Bring this device up to date"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
