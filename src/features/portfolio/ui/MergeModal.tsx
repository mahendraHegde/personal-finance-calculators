// Reconcile two devices that both have changes — the plain-language version of a merge.
//
// The design rule: the user should never have to understand ids, collections, versions or
// timestamps. They see (1) exactly what will happen, in counts of real things ("12 of your
// transactions kept, 4 from the other device added"), and (2) the handful of items both
// devices changed differently, each with a straight two-way choice showing the actual
// values. Everything that doesn't clash is merged without asking.

import React, { memo, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, useTransition } from "react";
import type { Keyed } from "../../../lib/sync/diff";
import {
  conflictKey,
  deletionBatches,
  dialogDeletionChoices,
  mergedCount,
  NO_DELETION_PICKS,
  pickDeletions,
  settleDeletions,
  stayAnyway,
  type ConflictChoice,
  type DeletionChoice,
  type MergeConflict,
  type MergeDeletion,
  type MergePlan,
} from "../../../lib/sync/merge";
import { DELETION_CAP } from "../../../lib/sync/deletions";
import { keptTwice, type KeptTwice, type MaybeTwice } from "../domain/recorded-twice";
import { formatDate, formatDateTime, formatMoney, todayIso, withoutResidue } from "../../../lib/util/format";
import { Eye, EyeOff } from "lucide-react";
import { alikeIn } from "../domain/other-currency";
import { balanceNote, netWorthNote, type BalanceChange, type CountedLines, type MergeFigures } from "./merge-figures";
import { shownBalance } from "./helpers";
import { Badge, Button, Modal } from "./components";
import { useTooSoon } from "./use-too-soon";
import { InfoTip } from "../../../components/retirement/ui";
import {
  batchNote,
  changesToShow,
  deletionNote,
  describe,
  describeChanges,
  aheadOfClock,
  choicesSoFar,
  editedLabels,
  humanField,
  label,
  makeNameResolver,
  newerBy,
  showValue,
  SYNC_HELP,
  twiceLines,
  type DisplayContext,
  type RecordResolver,
} from "./merge-labels";

export function MergeModal({
  plan,
  onCancel,
  onConfirm,
  busy,
  outstandingOthers = 0,
  ackUnavailable = false,
  error,
  figuresFor,
  countedFor,
  twice,
}: {
  plan: MergePlan;
  onCancel: () => void;
  onConfirm: (choices: Record<string, ConflictChoice>, deletionChoices: Record<string, DeletionChoice>) => void;
  busy?: boolean;
  /** Snapshots this merge does NOT include, already known from the preview. Promising that the
   *  merge is sent here and then reporting the opposite after the commit made the dialog
   *  contradict the very screen it returns to. */
  outstandingOthers?: number;
  /** The folder listing failed, so publishability is unknown rather than refused. */
  ackUnavailable?: boolean;
  /** Why the last tap on Merge was refused, shown beside the button. The page's own message sits
   *  behind this dialog, where it can't be seen while the dialog is open. */
  error?: string;
  /** Works out what the merge does to net worth and balances with the choices so far (item F,
   *  `figuresForMerge`). Without it the dialog doesn't offer the figures. */
  figuresFor?: (choices: Record<string, ConflictChoice>, deletionChoices: Record<string, DeletionChoice>) => MergeFigures;
  /** Names the entries that will count in another currency than they are in, when there can be any (`countedForMerge`). */
  countedFor?: (choices: Record<string, ConflictChoice>, deletionChoices: Record<string, DeletionChoice>) => CountedLines;
  /** What the merge may keep from both devices although it is the same thing (`maybeTwice`). */
  twice?: readonly MaybeTwice[];
}) {
  const tooSoon = useTooSoon(); // its Merge, or a choice, can come up right under the tap on "Merge"
  // Start from the plan's suggestions; the user only changes what they disagree with.
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  const choiceFor = (c: MergeConflict): ConflictChoice => choices[conflictKey(c)] ?? c.suggestion;
  // Stable identity, or every memoised row would re-render on each keystroke of state.
  const set = useCallback((c: MergeConflict, v: ConflictChoice): void => {
    setChoices((prev) => ({ ...prev, [conflictKey(c)]: v }));
  }, []);
  // Applying a choice to every conflict repaints the whole list — measured at 2.1–3.4 s for
  // 300 rows on a throttled phone. Marked as a transition and shown as pending so the two
  // buttons say "applying…" instead of looking dead while React works.
  const [applying, startApplying] = useTransition();
  const setAll = (v: ConflictChoice): void => {
    startApplying(() => {
      setChoices(Object.fromEntries(plan.conflicts.map((c) => [conflictKey(c), v])));
    });
  };
  // The same for records one device deleted (BUG-03, BUG-04): start from the suggestions. What
  // happens to each is settled with every choice made, as one that a staying record points at is
  // kept whatever its own choice (see `settleDeletions`).
  // "Delete all" and "Keep all" set a mode, and a row tapped afterwards is a pick on top of it. The
  // mode is worked out again when a conflict choice changes, as "Delete all" lets a trade come back
  // with its investment only while something keeps the investment (see `deleteAllChoices`).
  // Records one device deleted at the same moment (one import undone, one restore) are one batch,
  // with its own "Delete these" and "Keep these": a mode, like "Delete all", on top of "Delete all"
  // or "Keep all" and under any row picked one by one. What each tap does is `pickDeletions`.
  const batches = useMemo(() => deletionBatches(plan.deletions), [plan.deletions]);
  const [picks, pick] = useReducer(pickDeletions, NO_DELETION_PICKS);
  const deletionChoices = useMemo<Record<string, DeletionChoice>>(
    () => dialogDeletionChoices(plan, choices, picks.bulk, picks.picked, batches, picks.batchMode),
    [picks, plan, choices, batches],
  );
  const settled = useMemo(() => settleDeletions(plan, choices, deletionChoices), [plan, choices, deletionChoices]);
  const counted = useMemo(() => countedFor?.(choices, deletionChoices), [countedFor, choices, deletionChoices]);
  /** How many entries differ in what no person changed, with nothing to ask about them. */
  const alike = useMemo(() => {
    const asked = new Set(plan.conflicts.map((c) => c.id));
    return alikeIn(plan).filter((p) => !asked.has(p.mine.id)).length;
  }, [plan]);
  const bothStay = useMemo(() => keptTwice(twice ?? [], choices, settled.choice), [twice, choices, settled]);
  const deletionFor = useCallback(
    (d: MergeDeletion): DeletionChoice => settled.choice[conflictKey(d)] ?? d.suggestion,
    [settled],
  );
  const setDeletion = useCallback((d: MergeDeletion, v: DeletionChoice): void => {
    pick({ kind: "row", key: conflictKey(d), choice: v });
  }, []);
  const setAllDeletions = (v: DeletionChoice): void => {
    startApplying(() => pick({ kind: "all", choice: v }));
  };
  const setBatch = useCallback((key: string, keys: readonly string[], v: DeletionChoice): void => {
    startApplying(() => pick({ kind: "batch", batch: key, keys, choice: v }));
  }, []);
  // Long lists come a page at a time: thousands of rows took seconds to open and to repaint on a
  // phone, and pushed everything after them out of reach.
  const [deletionsShown, setDeletionsShown] = useState(PAGE);
  const [conflictsShown, setConflictsShown] = useState(PAGE);
  // For each batch shown as a card: what stays even with its "Delete these". Worked out as that tap
  // would leave things, so a row tapped inside the card can't change it, nor move the row. Only for
  // the cards on screen: a card that something outside it uses costs as much as the whole merge to
  // work out, on every tap, and there is no reason to pay that for cards not shown yet.
  const anywayByBatch = useMemo(
    () =>
      new Map(
        batches
          .slice(0, deletionsShown)
          .filter((b) => b.items.length >= BATCH_MIN)
          .map((b) => [b.key, stayAnyway(plan, choices, picks, batches, b)] as const),
      ),
    [plan, choices, picks, batches, deletionsShown],
  );
  const deletionsId = useId();
  const conflictsId = useId();
  // Brings the list to the top and moves keyboard focus there too, so Tab carries on from it.
  const goTo = (id: string): void => {
    const el = document.getElementById(id);
    el?.scrollIntoView({ block: "start" });
    el?.focus({ preventScroll: true });
  };
  // The bar's height, so the dialog keeps a focused control above it rather than under it: the
  // browser scrolls a control just into view, which is behind a bar that sticks to the bottom.
  const barRef = useRef<HTMLDivElement>(null);
  const [barHeight, setBarHeight] = useState(0);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBarHeight(bar.offsetHeight));
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);
  const deleting = plan.deletions.filter((d) => deletionFor(d) === "delete").length;
  // A deletion choice changes the counts; a conflict choice swaps one copy for another, and
  // changes them only by keeping a deleted record its chosen copy points at.
  const totalAfter = mergedCount(plan, deletionChoices, choices);

  // Group the "what will happen" counts by kind of thing, so the summary talks about
  // transactions and accounts rather than totals.
  const byCollection = useMemo(() => {
    // Each deletion whose outcome differs from its suggestion moves its collection's count by one.
    const moved = new Map<string, number>();
    for (const d of plan.deletions) {
      const chosen = settled.choice[conflictKey(d)] ?? d.suggestion;
      if (chosen !== d.suggestion) moved.set(d.collection, (moved.get(d.collection) ?? 0) + (chosen === "keep" ? 1 : -1));
    }
    const rows: Array<{ collection: string; mine: number }> = [];
    for (const [collection, records] of Object.entries(plan.merged)) {
      if (collection === "settings" || collection === "fxRates") continue; // device-local noise
      const adopted = plan.conflicts.filter((c) => c.collection === collection).length;
      const mine = records.length + (moved.get(collection) ?? 0);
      if (mine === 0 && adopted === 0) continue;
      rows.push({ collection, mine });
    }
    return rows;
  }, [plan, settled]);

  const s = plan.summary;
  const keepingTheirs = plan.conflicts.filter((c) => choiceFor(c) === "theirs").length;
  // How each default was actually arrived at, in four separate buckets: two different edit times
  // (`suggestionFromTimestamps`, the newer copy), an edit time on only one copy
  // (`suggestionFromOneTimestamp`, that copy), two identical edit times, and none at all (the last
  // two fall back to this device's copy).
  const recent = plan.conflicts.filter((c) => c.suggestionFromTimestamps);
  const pickedByRecency = recent.length;
  const pickedBySave = recent.filter((c) => newerBy(c) === "saved").length;
  const pickedByEdit = pickedByRecency - pickedBySave;
  const pickedByOneStamp = plan.conflicts.filter((c) => c.suggestionFromOneTimestamp).length;
  // Ties DID carry edit times; they just don't establish a newer copy (an older version of the
  // app changed one copy and kept the time), and their own row note says so. They therefore get
  // their OWN clause:
  // folding them in with the untimestamped ones told the user they had no edit time (contradicting
  // the row), and in a mix the paired counts implied a partition that was simply false.
  const tied = plan.conflicts.filter((c) => c.timestampsEqual).length;
  // Two edit times, one far past this device's clock: they don't say which copy is newer (BUG-71).
  const ahead = plan.conflicts.filter((c) => c.clockAhead).length;
  const untimed = s.conflicts - pickedByRecency - pickedByOneStamp - tied - ahead;
  // How the STARTING selection was arrived at, in the past tense — one clause per REASON, so no
  // clause ever speaks for records it doesn't describe. Phrased whole so the singular reads as a
  // sentence ("It carried an edit time…", not "1 of them carry…").
  const subject = (n: number): string =>
    n === s.conflicts ? (n === 1 ? "It" : "All of them") : `${n} of them`;
  const startedClauses: React.ReactNode[] = [];
  if (pickedByEdit > 0) {
    startedClauses.push(
      <>
        {subject(pickedByEdit)} carried {pickedByEdit === 1 ? "an edit time" : "edit times"} on both
        sides, so the more recently edited copy was pre-selected
      </>,
    );
  }
  if (pickedBySave > 0) {
    startedClauses.push(
      <>
        {subject(pickedBySave)} {pickedBySave === 1 ? "has" : "have"} the same last edit on both sides, or none, so the
        copy that the app saved more recently was pre-selected
      </>,
    );
  }
  if (pickedByOneStamp > 0) {
    // The copy without an edit time was only written by the app (an import), was last saved before edit
    // times were recorded, or on a device still running an older version of the app, which records none.
    // The first two make the stamped copy the one a person changed; the last can't be told from the
    // second, so ask for a check.
    startedClauses.push(
      <>
        {subject(pickedByOneStamp)} had an edit time on only one device, so that copy was pre-selected (the
        other was only added by the app, as an import does, or was last changed before edit times were recorded,
        or with an older version of the app):{" "}
        <b>
          check {pickedByOneStamp === 1 ? "it" : "them"} if you changed {pickedByOneStamp === 1 ? "it" : "them"} with
          an older version of the app, even on a device you have updated since
        </b>
      </>,
    );
  }
  if (tied > 0) {
    // Two copies that differ under one edit time: an older version of the app changed one of them
    // and kept the time it found, so the time says nothing about which is newer. Calling that
    // "edited at the same moment" hid an edit made on an older copy, such as a deposit settled
    // there, which this default then undid.
    startedClauses.push(
      <>
        {subject(tied)} {tied === 1 ? "carries" : "carry"} the same edit time on both devices, which means an
        older version of the app changed one copy and kept the time it found, so{" "}
        {tied === 1 ? "it" : "they"} started on this device's copy only because one had to be picked:{" "}
        <b>check {tied === 1 ? "it" : "them"}</b>
      </>,
    );
  }
  if (ahead > 0) {
    startedClauses.push(
      <>
        {subject(ahead)} {ahead === 1 ? "carries" : "carry"} an edit time more than a day later than this device's
        clock. A clock is set wrong, so the times don't say which copy is newer, and{" "}
        {ahead === 1 ? "it" : "they"} started on this device's copy only because one had to be picked:{" "}
        <b>check that this device's date and time are right, then compare both copies</b>
      </>,
    );
  }
  if (untimed > 0) {
    startedClauses.push(
      <>
        {subject(untimed)} {untimed === 1 ? "has" : "have"} no edit time to compare, so{" "}
        {untimed === 1 ? "it" : "they"} started on this device's copy:{" "}
        <b>
          a newer copy on the other device would not have been picked for{" "}
          {untimed === 1 ? "that one" : "those"}
        </b>
      </>,
    );
  }
  // Singular reads as a sentence, not as "all 1 currently keep…".
  const currentStance =
    s.conflicts === 1 ? (
      keepingTheirs === 1 ? (
        <>
          it takes <b>the other device's</b> version
        </>
      ) : (
        <>
          it keeps <b>this device's</b> version
        </>
      )
    ) : keepingTheirs === 0 ? (
      <>
        {s.conflicts === 2 ? "both" : `all ${s.conflicts}`} keep <b>this device's</b> version
      </>
    ) : keepingTheirs === s.conflicts ? (
      <>
        {s.conflicts === 2 ? "both" : `all ${s.conflicts}`} take <b>the other device's</b> version
      </>
    ) : (
      <>
        {keepingTheirs} of {s.conflicts} {keepingTheirs === 1 ? "takes" : "take"} <b>the other device's</b>{" "}
        version and {s.conflicts - keepingTheirs} {s.conflicts - keepingTheirs === 1 ? "keeps" : "keep"} this
        device's
      </>
    );

  // Record lookup over the merged plan (it already holds every account/category/person/
  // investment either device has) and the records one device deleted (the plan leaves out those
  // it suggests deleting, and a deleted investment's trades must still say whose they are), and
  // the shared name/value formatter on top of it.
  const display = useMemo<DisplayContext>(() => {
    const byCollection = new Map<string, Map<string, Keyed>>();
    for (const [collection, records] of Object.entries(plan.merged)) {
      byCollection.set(collection, new Map(records.map((r) => [r.id, r])));
    }
    for (const d of plan.deletions) {
      const byId = byCollection.get(d.collection) ?? new Map<string, Keyed>();
      if (!byId.has(d.id)) byId.set(d.id, d.record);
      byCollection.set(d.collection, byId);
    }
    const record: RecordResolver = (collection, id) => byCollection.get(collection)?.get(id);
    return { record, name: makeNameResolver(record) };
  }, [plan.merged, plan.deletions]);

  return (
    <Modal title="Combine both devices" onClose={onCancel} waits={tooSoon} wide scrollPaddingBottom={barHeight + 8} info={SYNC_HELP.merge}>
      <div className="space-y-4">
        {/* ---------- what will happen ---------- */}
        <div className="rounded-lg bg-blue-50 p-3 text-sm text-slate-700">
          <p className="font-medium text-slate-800">
            {s.deletions > 0
              ? "Merging keeps everything from both devices, except what one of them deleted."
              : "Merging keeps everything from both devices."}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            {s.deletions > 0
              ? `Every item on this device stays and anything only the other device has is added, except ${s.deletions === 1 ? "the record" : `the ${s.deletions.toLocaleString()} records`} below that one device deleted: you choose for ${s.deletions === 1 ? "it" : "those"}.`
              : "Nothing is deleted: every item on this device stays, and anything only the other device has is added."}{" "}
            {s.conflicts === 0
              ? alike > 0
                ? "There's nothing you have to decide."
                : "No item differs between the two, so there's nothing to decide."
              : `${s.conflicts} item${s.conflicts === 1 ? "" : "s"} differ${s.conflicts === 1 ? "s" : ""} between the two devices.`}
          </p>
          {/* The DEFAULT outcome, stated here and not only in a counter far below the fold: doing
              nothing can replace many of this device's records, and "kept except where you pick"
              said the opposite of what the button does.
              It must describe what ACTUALLY decided each default, per conflict. A transaction
              carries `updatedAt`; the other kinds carry `editedAt` only once a current copy has
              saved them (BUG-05), so older records have no comparison to make and start on this
              device's copy. Announcing "the more recently edited copy is selected" over those
              told the user the app had checked something it never looked at, and supplied a
              false justification for discarding a genuinely newer edit. */}
          {s.conflicts > 0 && (
            <p className="mt-1 text-xs text-slate-600">
              Right now {currentStance}.{" "}
              {/* The live outcome above, then how the STARTING selection was made — in the past
                  tense and clearly about the start. Written in the present it contradicted the
                  first sentence the moment the user tapped All theirs: the block said they'd
                  taken the other device's version AND that they "default to this device's copy". */}
              {startedClauses.length > 0 && (
                <>
                  How those were pre-selected:{" "}
                  {startedClauses.map((clause, i) => (
                    <React.Fragment key={i}>
                      {i > 0 && "; "}
                      {clause}
                    </React.Fragment>
                  ))}
                  .{" "}
                </>
              )}
              Check {s.conflicts === 1 ? "it" : "them"} below
              {keepingTheirs > 0 ? (
                <>
, or use <b>All mine</b> to keep this device's throughout.
                </>
              ) : (
                <>
, or use <b>All theirs</b> to take the other device's throughout.
                </>
              )}
            </p>
          )}
          {/* Deletions travel only from this version on. One the app doesn't know about looks exactly
              like "not seen there yet", so that record comes back: the user must be told, not
              surprised. */}
          <p className="mt-1 text-xs text-slate-600">
            One thing to know: a deletion made before this version of the app, or on a device still on an older
            version, isn't known here, so that record <b>comes back</b>. Delete it again afterwards if you don't
            want it.
          </p>
        </div>

        {/* Honest headline numbers. Deliberately NOT "kept from this device" — records that
            exist on both sides aren't in `onlyHere`, so that label would undercount what
            survives and make merging look lossy when it isn't. */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-slate-50 p-2">
            <div className="text-lg font-semibold text-slate-800">{totalAfter}</div>
            <div className="text-xs text-slate-500">items after merging</div>
          </div>
          <div className="rounded-lg bg-green-50 p-2">
            <div className="text-lg font-semibold text-green-700">{s.onlyOther}</div>
            <div className="text-xs text-slate-500">new from the other device</div>
          </div>
          <div className="rounded-lg bg-amber-50 p-2">
            <div className="text-lg font-semibold text-amber-700">{s.conflicts}</div>
            <div className="text-xs text-slate-500">need your choice</div>
          </div>
        </div>
        <p className="text-xs text-slate-500">
          Of those, {s.onlyHere} exist{s.onlyHere === 1 ? "s" : ""} only on this device (kept as-is) and{" "}
          {s.identical} {s.identical === 1 ? "is" : "are"} already the same on both.
          {s.recomputed > 0 &&
            ` ${s.recomputed === 1 ? "That includes 1 automatic card payment whose amount or currency differs" : `That includes ${s.recomputed} automatic card payments whose amount or currency differs`}: auto-pay works both out again from the card's charges once the merge is written, so there's nothing to choose.`}
          {alike > 0 &&
            ` That includes ${alike === 1 ? "1 entry" : `${alike.toLocaleString()} entries`} whose amount or currency differs though nobody changed it: the merge takes one for both, so there's nothing to choose.`}
        </p>
        <TwiceNote twice={bothStay} display={display} />
        <MaybeDeletedNote plan={plan} display={display} />

        {byCollection.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            {byCollection.map((r) => (
              <li key={r.collection} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="text-slate-600">After merging, {label(r.collection, r.mine)}</span>
                <span className="shrink-0 font-medium text-slate-800">{r.mine}</span>
              </li>
            ))}
          </ul>
        )}

        {figuresFor && <MergeEffect figuresFor={figuresFor} choices={choices} deletionChoices={deletionChoices} />}

        {/* What happens after, and the way back, before the lists: below them it could be hundreds of
            screens down, past a Merge button that is always in reach. */}
        <p className="text-xs text-slate-500">
          {outstandingOthers > 0 ? (
            <>
              After merging, this device holds the combined data. {outstandingOthers} other snapshot
              {outstandingOthers === 1 ? "" : "s"} still {outstandingOthers === 1 ? "holds" : "hold"} changes
              this merge doesn't include, so the combined data can't be sent to your other devices yet.{" "}
              {outstandingOthers === 1 ? (
                <>
                  After this merge, tap <b>Pull latest</b> and merge once more on this device to bring it in.
                </>
              ) : (
                <>
                  After this merge, tap <b>Pull latest</b> and merge again on this device, once for each:{" "}
                  {outstandingOthers} more rounds.
                </>
              )}
            </>
          ) : ackUnavailable ? (
            <>
              After merging, this device holds the combined data. We couldn't check the shared folder just
              now, so this device will try to send the data to your other devices by itself once the folder
              can be reached. If it needs something from you first, the sync status will say so.
            </>
          ) : (
            <>
              After merging, this device holds the combined data and sends it to your other devices by
              itself, usually within a few seconds, as it does with any change. If it can't, the sync status
              will say why.
            </>
          )}
          {/* Without a listing of the folder no copy is kept, so there is no undo to promise. */}
          {!ackUnavailable && (
            <>
              {" "}
              If you change your mind, <b>Undo merge</b> in Settings puts this device back as it was, until
              anything here changes, an automatic card payment included.
            </>
          )}
        </p>

        {plan.deletions.length > 0 && plan.conflicts.length > 0 && (
          <nav aria-label="Sections" className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
            Go to:
            <button onClick={() => goTo(deletionsId)} className="inline-flex min-h-11 items-center font-medium text-blue-700 underline">
              Deleted records ({plan.deletions.length.toLocaleString()})
            </button>
            <button onClick={() => goTo(conflictsId)} className="inline-flex min-h-11 items-center font-medium text-blue-700 underline">
              Differences ({plan.conflicts.length.toLocaleString()})
            </button>
          </nav>
        )}

        {/* ---------- records one device deleted (BUG-03, BUG-04) ---------- */}
        {plan.deletions.length > 0 && (
          <div className="space-y-2 outline-none" id={deletionsId} tabIndex={-1}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-medium text-slate-700">
                Deleted on one device: delete or{" "}
                <span className="whitespace-nowrap">
                  keep
                  <InfoTip text={SYNC_HELP.deleted} label="Deleted on one device" large />
                </span>
                <span className="ml-1 text-xs font-normal text-slate-500">
                  ({deleting.toLocaleString()} to delete, {(plan.deletions.length - deleting).toLocaleString()} to keep)
                </span>
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" className="min-h-11 whitespace-nowrap" disabled={applying} onClick={() => setAllDeletions("delete")}>
                  {applying ? "applying…" : "Delete all"}
                </Button>
                <Button variant="ghost" className="min-h-11 whitespace-nowrap" disabled={applying} onClick={() => setAllDeletions("keep")}>
                  {applying ? "applying…" : "Keep all"}
                </Button>
              </div>
            </div>
            <ul className="space-y-2">
              {batches.slice(0, deletionsShown).flatMap((b) =>
                b.items.length >= BATCH_MIN
                  ? [
                      <DeletionBatch
                        key={b.key}
                        batchKey={b.key}
                        items={b.items}
                        deletionFor={deletionFor}
                        settled={settled}
                        anyway={anywayByBatch.get(b.key)}
                        onChoose={setDeletion}
                        onBatch={setBatch}
                        applying={applying}
                        display={display}
                      />,
                    ]
                  : b.items.map((d) => (
                      <DeletionRow
                        key={conflictKey(d)}
                        deletion={d}
                        chosen={deletionFor(d)}
                        usedBy={settled.keptForUse[conflictKey(d)] ?? 0}
                        comesBackWhole={settled.withWhole[conflictKey(d)] !== undefined}
                        onChoose={setDeletion}
                        display={display}
                      />
                    )),
              )}
            </ul>
            <ShowMore
              left={batches.slice(deletionsShown).reduce((n, b) => n + b.items.length, 0)}
              onMore={() => setDeletionsShown((n) => n + PAGE)}
              note="Delete all and Keep all apply to every one, shown or not."
            />
          </div>
        )}

        {/* ---------- conflicts ---------- */}
        {plan.conflicts.length > 0 && (
          <div className="space-y-2 outline-none" id={conflictsId} tabIndex={-1}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-medium text-slate-700">
                {/* Not "changed on both devices": with no common starting point we can't know
                    which side changed it, only that the two now differ. */}
                These differ between your devices: pick a{" "}
                <span className="whitespace-nowrap">
                  version
                  <InfoTip text={SYNC_HELP.differ} label="These differ between your devices" large />
                </span>
                {keepingTheirs > 0 && (
                  <span className="ml-1 text-xs font-normal text-slate-500">
                    ({plan.conflicts.length - keepingTheirs} yours, {keepingTheirs} theirs)
                  </span>
                )}
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" className="min-h-11 whitespace-nowrap" disabled={applying} onClick={() => setAll("mine")}>
                  {applying ? "applying…" : "All mine"}
                </Button>
                <Button variant="ghost" className="min-h-11 whitespace-nowrap" disabled={applying} onClick={() => setAll("theirs")}>
                  {applying ? "applying…" : "All theirs"}
                </Button>
              </div>
            </div>
            {/* Part of the dialog's one scroll area, a page at a time; the bar below keeps Merge in reach. */}
            <ul className="space-y-2">
              {plan.conflicts.slice(0, conflictsShown).map((c) => (
                <ConflictRow
                  key={conflictKey(c)}
                  conflict={c}
                  chosen={choiceFor(c)}
                  onChoose={set}
                  display={display}
                />
              ))}
            </ul>
            <ShowMore
              left={plan.conflicts.length - conflictsShown}
              onMore={() => setConflictsShown((n) => n + PAGE)}
              note="All mine and All theirs apply to every one, shown or not."
            />
          </div>
        )}

        {/* Below the choices: it changes with them, and above them it would move them from under the finger. */}
        {counted && counted.lines.length > 0 && <CountedNote {...counted} />}

        {/* One scroll area for the whole dialog, and this bar stays at its bottom: the choices so far
            and the buttons are always in reach, however long the lists. Two lists that scrolled on
            their own inside the dialog put Merge below both of them. */}
        <div
          ref={barRef}
          className="sticky -bottom-5 -mx-5 space-y-2 border-t border-slate-100 bg-white px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-800">
              {error}
            </p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
            {(plan.conflicts.length > 0 || plan.deletions.length > 0) && (
              <p className="text-xs text-slate-500 sm:mr-auto" aria-live="polite">
                {choicesSoFar(plan.conflicts.length, keepingTheirs, plan.deletions.length, deleting).map((part) => (
                  <span key={part} className="block">
                    {part}
                  </span>
                ))}
                {counted && counted.lines.length > 0 && (
                  <span className="block">
                    Another currency: {counted.lines.length === 1 ? "1 entry" : `${counted.lines.length.toLocaleString()} entries`}, listed above. Check the balance after merging.
                  </span>
                )}
              </p>
            )}
            {/* Side by side even on a phone, so the bar takes one row of buttons, not two. */}
            <div className="flex gap-2">
              <Button variant="ghost" className="min-h-11 flex-1 whitespace-nowrap sm:flex-none" disabled={busy} onClick={onCancel}>
                Cancel
              </Button>
              <Button
                className="min-h-11 flex-1 whitespace-nowrap sm:flex-none"
                disabled={busy}
                onClick={() => onConfirm(choices, deletionChoices)}
              >
                {busy ? "Merging…" : deleting > 0 ? "Merge" : "Merge and keep both"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** How many rows a long list shows at a time, and the smallest batch of deletions shown as one. */
const PAGE = 20;
const BATCH_MIN = 6;

/** How long after the last change of a choice the figures are worked out again: a tap on each of
 *  several rows works them out once, not once a tap (about a fifth of a second for 200,000
 *  transactions on a computer, more on a phone). */
const FIGURES_DELAY_MS = 300;

/** What the merge does to the money (item F): net worth and each account balance that changes, now
 *  and after the merge, with the choices so far. Hidden until asked for, as the dashboard's figures
 *  are, and only worked out while shown. While a change of choice (or of the exchange rates, which
 *  gives a new `figuresFor`) is being worked out, the figures for the old ones aren't shown: a wrong
 *  figure is worse than none. */
function MergeEffect({
  figuresFor,
  choices,
  deletionChoices,
}: {
  figuresFor: (choices: Record<string, ConflictChoice>, deletionChoices: Record<string, DeletionChoice>) => MergeFigures;
  choices: Record<string, ConflictChoice>;
  deletionChoices: Record<string, DeletionChoice>;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const inputs = useMemo(() => ({ choices, deletionChoices }), [choices, deletionChoices]);
  const [result, setResult] = useState<{ inputs: typeof inputs; figuresFor: typeof figuresFor; day: string; figures: MergeFigures | null } | null>(null);
  // The day too: Merge records card payments due by today, so figures from yesterday are old ones.
  const day = todayIso();
  const fresh = result !== null && result.inputs === inputs && result.figuresFor === figuresFor && result.day === day;
  // Left open past midnight with nothing tapped, or coming back to the app on another day: looked at
  // again, so the figures move to the new day. Each wake sets the timer again, so one that fires
  // early (the clock or the time zone moved back) still finds the next midnight.
  const [woken, wake] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!open) return;
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const id = setTimeout(wake, midnight.getTime() - now.getTime() + 1000);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearTimeout(id);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [open, day, woken]);
  useEffect(() => {
    // Opened again with nothing changed: the figures on hand are still the right ones.
    if (!open || fresh) return;
    const id = setTimeout(() => {
      let figures: MergeFigures | null = null;
      try {
        figures = figuresFor(inputs.choices, inputs.deletionChoices);
      } catch {
        figures = null;
      }
      setResult({ inputs, figuresFor, day, figures });
    }, FIGURES_DELAY_MS);
    return () => clearTimeout(id);
  }, [open, fresh, inputs, figuresFor, day]);
  const current = fresh ? result : null;
  const f = current?.figures;
  const Icon = open ? EyeOff : Eye;
  return (
    <div className="rounded-lg border border-slate-200 text-sm">
      <div className="flex items-center gap-1 pr-2">
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-h-11 flex-1 items-center justify-between gap-2 px-3 text-left font-medium text-slate-700"
        >
          <span>What this merge does to your balances</span>
          <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-slate-500">
            {open ? "Hide" : "Show"}
            <Icon size={16} aria-hidden="true" />
          </span>
        </button>
        <InfoTip text={SYNC_HELP.effect} label="What this merge does to your balances" large />
      </div>
      {open && (
        <div className="space-y-2 border-t border-slate-100 px-3 py-2" aria-live="polite">
          {!current ? (
            <p className="text-xs text-slate-500">Working this out…</p>
          ) : !f ? (
            <p className="text-xs text-slate-500">This couldn't be worked out here. It doesn't change what the merge does.</p>
          ) : (
            <>
              <div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-slate-600">Net worth</span>
                  {"before" in f.netWorth ? (
                    <span className="font-medium text-slate-800">
                      {formatMoney(withoutResidue(f.netWorth.before), f.base)} now, {formatMoney(withoutResidue(f.netWorth.after), f.base)} after
                    </span>
                  ) : (
                    // The app's "no value" mark, never a figure that leaves something out.
                    <span className="font-medium text-slate-800">{formatMoney(Number.NaN, f.base)}</span>
                  )}
                </div>
                <p className="text-xs text-slate-500">{netWorthNote(f)}</p>
              </div>
              {f.changed.length === 0 ? (
                <p className="text-xs text-slate-500">No account balance changes.</p>
              ) : (
                <>
                  <p className="text-xs font-medium text-slate-600">
                    {f.changed.length === 1 ? "1 account balance changes" : `${f.changed.length.toLocaleString()} account balances change`}
                  </p>
                  <ul className="divide-y divide-slate-100">
                    {f.changed.slice(0, shown).map((c) => (
                      <li key={c.id} className="py-1.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="min-w-0 break-words text-slate-700">{c.name}</span>
                          <span className="text-slate-800">
                            {c.before !== undefined && <Balance type={c.type} amount={c.before} currency={c.currencyBefore ?? c.currency} when="now" />}
                            {c.before !== undefined && c.after !== undefined && ", "}
                            {c.after !== undefined && <Balance type={c.type} amount={c.after} currency={c.currency} when="after" />}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500">{balanceNote(c)}</p>
                      </li>
                    ))}
                  </ul>
                  <ShowMore
                    left={f.changed.length - shown}
                    onMore={() => setShown((n) => n + PAGE)}
                    what={["account", "accounts"]}
                  />
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A balance as the Accounts tab shows it: the amount, with "owed" or "overdrawn" in red when it is
 *  below zero, or the app's "no value" mark when it can't be worked out. */
function Balance({ type, amount, currency, when }: { type: BalanceChange["type"]; amount: number; currency: string; when: string }) {
  if (!Number.isFinite(amount)) return <span>{`${formatMoney(Number.NaN, currency)} ${when}`}</span>;
  const b = shownBalance({ type }, amount);
  return (
    <span>
      <span className={b.below ? "text-red-600" : undefined}>
        {formatMoney(b.amount, currency)}
        {b.word}
      </span>{" "}
      {when}
    </span>
  );
}


/** "Show more" under a list cut to its first rows: `left` records are not shown yet. */
function ShowMore({
  left,
  onMore,
  note,
  what = ["record", "records"],
}: {
  left: number;
  onMore: () => void;
  note?: string;
  what?: readonly [string, string];
}) {
  if (left <= 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
      <button onClick={onMore} className="inline-flex min-h-11 items-center font-medium text-blue-700 underline">
        Show more
      </button>
      <span>
        {left.toLocaleString()} {left === 1 ? what[0] : what[1]} not shown yet.{note ? ` ${note}` : ""}
      </span>
    </div>
  );
}

/** Records one device deleted at the same moment, as one card: what happened and to what kinds of
 *  record, the choices so far, why any stay whatever is chosen, "Delete these" and "Keep these" for
 *  the whole batch, and its rows on request, a page at a time, those that stay anyway first. */
const DeletionBatch = memo(function DeletionBatch({
  batchKey,
  items,
  deletionFor,
  settled,
  anyway,
  onChoose,
  onBatch,
  applying,
  display,
}: {
  batchKey: string;
  items: MergeDeletion[];
  deletionFor: (d: MergeDeletion) => DeletionChoice;
  settled: ReturnType<typeof settleDeletions>;
  /** What stays even with this card's "Delete these" (`stayAnyway`). */
  anyway: ReturnType<typeof stayAnyway> | undefined;
  onChoose: (d: MergeDeletion, v: DeletionChoice) => void;
  onBatch: (key: string, keys: readonly string[], v: DeletionChoice) => void;
  applying: boolean;
  display: DisplayContext;
}) {
  const [shown, setShown] = useState(0);
  const first = items[0]!;
  const where = first.deletedOn === "here" ? "this device" : "the other device";
  const ms = Date.parse(first.at);
  const when = Number.isFinite(ms) ? formatDateTime(ms) : formatDate(first.at);
  const deleting = items.filter((d) => deletionFor(d) === "delete").length;
  const keys = items.map((d) => conflictKey(d));
  // What the batch holds, by kind, in the order the kinds first appear: "Keep these" on 3,000
  // transactions reads differently when 2 investments are among them.
  const kinds = new Map<string, number>();
  for (const d of items) kinds.set(d.collection, (kinds.get(d.collection) ?? 0) + 1);
  const kindsText = [...kinds].map(([c, n]) => `${n.toLocaleString()} ${label(c, n)}`).join(", ");
  // The rows that stay even with this card's Delete these, and why: hidden among thousands, they
  // would take a hundred taps of Show more to reach, so they are counted here and listed first.
  // Worked out without the rows picked inside the card, so tapping one doesn't move it.
  const used = anyway?.used.length ?? 0;
  const withWhole = anyway?.withWhole.length ?? 0;
  const other = anyway?.other.length ?? 0;
  const stayFirst = useMemo(() => new Set([...(anyway?.used ?? []), ...(anyway?.withWhole ?? []), ...(anyway?.other ?? [])]), [anyway]);
  const ordered = useMemo(
    () => (stayFirst.size > 0 ? [...items.filter((d) => stayFirst.has(conflictKey(d))), ...items.filter((d) => !stayFirst.has(conflictKey(d)))] : items),
    [items, stayFirst],
  );
  const n = (k: number): string => k.toLocaleString();
  const note = batchNote(items);
  return (
    <li className="rounded-lg border border-slate-200 p-3">
      <p className="text-sm text-slate-700">
        <b>{items.length.toLocaleString()} records</b> deleted together on {where} on {when}{" "}
        <span className="text-xs text-slate-500">
          ({deleting.toLocaleString()} to delete, {(items.length - deleting).toLocaleString()} to keep)
        </span>
      </p>
      <p className="mt-1 text-xs text-slate-500">{kindsText}.</p>
      {note && <p className="mt-1 text-xs text-slate-600">{note}</p>}
      {stayFirst.size > 0 && (
        <p className="mt-1 text-xs text-slate-600">
          {stayFirst.size === 1 ? "1 of them stays" : `${n(stayFirst.size)} of them stay`} even with Delete these.{" "}
          {used > 0 &&
            (used === 1 ? "1 is still used by another record that stays. " : `${n(used)} are still used by other records that stay. `)}
          {withWhole > 0 &&
            (withWhole === 1
              ? "1 comes back with its investment, which stays. "
              : `${n(withWhole)} come back with ${anyway?.wholes === 1 ? "their investment, which stays" : "their investments, which stay"}. `)}
          {other > 0 && `${n(other)} stay for the reason given on ${other === 1 ? "its row" : "each row"}. `}
          {stayFirst.size === 1 ? "It is listed first." : "They are listed first."}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="ghost" className="min-h-11 whitespace-nowrap" disabled={applying} onClick={() => onBatch(batchKey, keys, "delete")}>
          Delete these
        </Button>
        <Button variant="ghost" className="min-h-11 whitespace-nowrap" disabled={applying} onClick={() => onBatch(batchKey, keys, "keep")}>
          Keep these
        </Button>
        <button
          onClick={() => setShown(shown > 0 ? 0 : PAGE)}
          aria-expanded={shown > 0}
          className="inline-flex min-h-11 items-center px-1 text-sm font-medium text-blue-700 underline"
        >
          {shown > 0 ? "Hide them" : "Show them"}
        </button>
      </div>
      {shown > 0 && (
        <>
          <ul className="mt-2 space-y-2">
            {ordered.slice(0, shown).map((d) => (
              <DeletionRow
                key={conflictKey(d)}
                deletion={d}
                chosen={deletionFor(d)}
                usedBy={settled.keptForUse[conflictKey(d)] ?? 0}
                comesBackWhole={settled.withWhole[conflictKey(d)] !== undefined}
                onChoose={onChoose}
                display={display}
              />
            ))}
          </ul>
          <ShowMore
            left={items.length - shown}
            onMore={() => setShown((n) => n + PAGE)}
            note="Delete these and Keep these apply to every one, shown or not."
          />
        </>
      )}
    </li>
  );
});

/** The entries that count in another currency than they are in once the merge is done (BUG-154). */
function CountedNote({ what, lines, toDo }: CountedLines) {
  const [shown, setShown] = useState(PAGE);
  return (
    <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
      <p>
        <b>After merging, {what}.</b> The merge leaves {lines.length === 1 ? "its amount as it is" : "their amounts as they are"}, and the balance takes the number for the
        account's currency. {toDo}
      </p>
      <ul className="space-y-1">
        {lines.slice(0, shown).map((line, i) => (
          <li key={i} className="break-words">
            {line()}
          </li>
        ))}
      </ul>
      <ShowMore left={lines.length - shown} onMore={() => setShown((n) => n + PAGE)} />
    </div>
  );
}

/** One record a device deleted, with its two outcomes. Memoised like a conflict row. `usedBy`:
 *  how many records staying in the merge point at it, which keeps it whatever is chosen (0: none
 *  do). `comesBackWhole`: suggested to come back with the investment it was deleted with, which
 *  stays (see `deletionNote`). */
/** What each device has in its own way and the merge keeps twice (BUG-130). Said, not asked: two corrections of one
 *  day can each have a reason, and which record of a deposit's end is wrong only the person knows. */
function TwiceNote({ twice, display }: { twice: readonly KeptTwice[]; display: DisplayContext }) {
  const [shown, setShown] = useState(PAGE);
  if (twice.length === 0) return null;
  const deposits = twice.some((t) => t.kind === "deposit");
  return (
    <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
      <p>
        <b>Each device has its own version of {twice.length === 1 ? "this" : "these"}, and merging keeps both.</b> If they stand for the same
        thing, the money counts twice: delete one of them after merging.
        {deposits &&
          " For a deposit, first pick the right device's version of its records below, if any are listed. If this note stays, delete the wrong bank entry or new deposit after merging, and one of its two sales if it has two."}
      </p>
      <ul className="mt-2 space-y-2">
        {twice.slice(0, shown).map((t) => {
          const { about, here, there } = twiceLines(t, display);
          return (
            <li key={`${t.kind}:${t.id}:${t.date ?? ""}`} className="break-words">
              <span className="font-medium">{about}</span>
              <span className="block">This device: {here}</span>
              <span className="block">Other device: {there}</span>
            </li>
          );
        })}
      </ul>
      <ShowMore left={twice.length - shown} onMore={() => setShown((n) => n + PAGE)} />
    </div>
  );
}

/** How many of the records the merge keeps may be ones a device deleted and no longer lists, its
 *  deletion list having been cut at DELETION_CAP. Nothing says which: they are kept, as any record
 *  only one side has always was, and named here so they can be checked. */
function MaybeDeletedNote({ plan, display }: { plan: MergePlan; display: DisplayContext }) {
  const STEP = 50;
  const [shown, setShown] = useState(0);
  const list = plan.maybeDeleted;
  if (list.length === 0) return null;
  const here = list.filter((m) => m.deletedOn === "here").length;
  const there = list.length - here;
  const records = (n: number): string => (n === 1 ? "1 record" : `${n} records`);
  // A device that learned the time from another device's snapshot can't tell which device made
  // a forgotten deletion, so the wording names neither.
  return (
    <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
      <p>
        {here > 0 && plan.forgottenBefore.here && (
          <>
            This device remembers only its latest {DELETION_CAP.toLocaleString()} deletions, and no longer lists ones
            made on or before {formatDate(plan.forgottenBefore.here)}.{" "}
            <b>
              {records(here)} from the other device {here === 1 ? "was" : "were"} last changed by then
            </b>{" "}
            or {here === 1 ? "was" : "were"} saved without a date of change, so {here === 1 ? "it" : "some"} may be{" "}
            {here === 1 ? "one" : "ones"} deleted before then, here or on another device.{" "}
          </>
        )}
        {there > 0 && plan.forgottenBefore.there && (
          <>
            The other device no longer lists deletions made on or before {formatDate(plan.forgottenBefore.there)}.{" "}
            <b>
              {records(there)} only on this device {there === 1 ? "was" : "were"} last changed by then
            </b>{" "}
            or {there === 1 ? "was" : "were"} saved without a date of change, so {there === 1 ? "it" : "some"} may have
            been deleted elsewhere before then.{" "}
          </>
        )}
        Merging keeps {list.length === 1 ? "it" : "them"}: check {list.length === 1 ? "it" : "them"} afterwards and
        delete any you don't want.
      </p>
      <button
        type="button"
        onClick={() => setShown((n) => (n > 0 ? 0 : STEP))}
        className="mt-1 inline-flex min-h-11 min-w-11 items-center font-medium text-amber-900 underline"
      >
        {shown > 0 ? "Hide" : list.length === 1 ? "Show it" : "Show them"}
      </button>
      {shown > 0 && (
        <ul className="mt-1 max-h-64 space-y-1 overflow-y-auto rounded-md bg-white/60 p-2">
          {list.slice(0, shown).map((m) => (
            <li key={`${m.deletedOn}-${m.collection}-${m.id}`} className="break-words text-slate-700">
              {describe(m.collection, m.record, display)}{" "}
              <span className="text-slate-500">
                ({m.deletedOn === "here" ? "from the other device" : "on this device"})
              </span>
            </li>
          ))}
          {list.length > shown && (
            <li>
              <button
                type="button"
                onClick={() => setShown((n) => n + STEP)}
                className="inline-flex min-h-11 items-center font-medium text-amber-900 underline"
              >
                Show {Math.min(STEP, list.length - shown)} more (of {list.length - shown} not shown)
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

const DeletionRow = memo(function DeletionRow({
  deletion: d,
  chosen,
  usedBy,
  comesBackWhole,
  onChoose,
  display,
}: {
  deletion: MergeDeletion;
  chosen: DeletionChoice;
  usedBy: number;
  comesBackWhole: boolean;
  onChoose: (d: MergeDeletion, v: DeletionChoice) => void;
  display: DisplayContext;
}) {
  const where = d.deletedOn === "here" ? "this device" : "the other device";
  const when = formatDate(d.at);
  const note = deletionNote(d, usedBy, comesBackWhole);
  return (
    <li className="rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="red">{label(d.collection, 1)}</Badge>
        <span className="text-xs text-slate-500">
          deleted on {where} on {when}
        </span>
      </div>
      <div className="mt-0.5 break-words text-sm text-slate-700">{describe(d.collection, d.record, display)}</div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {(["delete", "keep"] as DeletionChoice[]).map((v) => {
          const active = chosen === v;
          return (
            <button
              key={v}
              onClick={() => onChoose(d, v)}
              aria-pressed={active}
              disabled={v === "delete" && usedBy > 0}
              className={`rounded-lg border p-2 text-left text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? "border-blue-500 bg-blue-50 text-slate-800"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{v === "delete" ? "Delete it" : "Keep it"}</span>
                {active && <span className="text-xs font-medium text-blue-600">✓ chosen</span>}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">
                {v === "delete"
                  ? d.deletedOn === "here"
                    ? "It stays deleted here and goes from the other device when it syncs."
                    : "It goes from this device too, as on the other."
                  : d.deletedOn === "here"
                    ? "It comes back here, from the other device."
                    : "It stays here, and can come back on the other device."}
              </div>
            </button>
          );
        })}
      </div>
      <p className={`mt-1 text-xs ${usedBy > 0 ? "text-slate-600" : "text-slate-400"}`}>{note}</p>
    </li>
  );
});

/** One conflict. Memoised on its own choice: tapping a card must not re-render the whole
 *  list — with 300 conflicts that measured over a second per tap on a mid-range phone. */
const ConflictRow = memo(function ConflictRow({
  conflict: c,
  chosen,
  onChoose,
  display,
}: {
  conflict: MergeConflict;
  chosen: ConflictChoice;
  onChoose: (c: MergeConflict, side: ConflictChoice) => void;
  display: DisplayContext;
}) {
  // When each copy was last edited: what the suggestion below goes by.
  const edited = editedLabels(c.mine, c.theirs);
  // A suggested copy whose edit time is past this device's clock: the suggestion says to check.
  const suggestedAhead =
    (c.suggestionFromTimestamps || c.suggestionFromOneTimestamp) &&
    aheadOfClock(c.suggestion === "mine" ? c.mine : c.theirs);
  const checkAhead = suggestedAhead
    ? " But its edit time is later than this device's clock, so a clock may be set wrong: check both copies."
    : "";
  // The way a correction moves the balance, shown only when it reads differently on the two copies,
  // even with no change to the field itself (a correction that raises against an expense, B28).
  const fields = changesToShow({ before: c.mine, after: c.theirs, changes: c.changedFields }, display);
  const direction = (rec: typeof c.mine) => (rec as unknown as { lowersBalance?: unknown }).lowersBalance;
  const differences = [
    ...c.differences.filter((d) => d.field !== "lowersBalance" || fields.includes(d.field)),
    ...(fields.includes("lowersBalance") && !c.differences.some((d) => d.field === "lowersBalance")
      ? [{ field: "lowersBalance", mine: direction(c.mine), theirs: direction(c.theirs) }]
      : []),
  ];
  return (
    <li className="rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="amber">{label(c.collection, 1)}</Badge>
        <span className="text-xs text-slate-500">differs in {describeChanges(fields)}</span>
      </div>
      {/* Which record this is — shown ONCE, since both sides are the same record. */}
      <div className="mt-0.5 break-words text-sm text-slate-700">{describe(c.collection, c.mine, display)}</div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {(["mine", "theirs"] as ConflictChoice[]).map((side) => {
          const rec = side === "mine" ? c.mine : c.theirs;
          const active = chosen === side;
          return (
            <button
              key={side}
              onClick={() => onChoose(c, side)}
              aria-pressed={active}
              className={`flex flex-col justify-start rounded-lg border p-2 text-left text-sm transition ${
                active
                  ? "border-blue-500 bg-blue-50 text-slate-800"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  {side === "mine" ? "This device" : "Other device"}
                </span>
                {active && <span className="text-xs font-medium text-blue-600">✓ keeping</span>}
              </div>
              <div className="text-xs text-slate-500">{edited[side]}</div>
              {/* The DIFFERING values — the whole point of the choice. A fixed summary here
                  made both options render identically for most real conflicts, and raw ids
                  made them unreadable; values are resolved to names. */}
              <dl className="mt-1 space-y-0.5">
                {differences.map((d) => {
                  // Pass the OTHER side's value so nested objects compare the union of their keys.
                  const shown = showValue(
                    d.field,
                    side === "mine" ? d.mine : d.theirs,
                    rec,
                    display,
                    side === "mine" ? d.theirs : d.mine,
                  );
                  const isColour = d.field === "color" && /^#[0-9a-f]{3,8}$/i.test(shown);
                  return (
                    <div key={d.field} className="flex flex-wrap items-center gap-x-1 text-xs">
                      <dt className="text-slate-500">{humanField(d.field)}:</dt>
                      <dd className="flex items-center gap-1 break-words font-medium text-slate-800">
                        {isColour && (
                          <span
                            aria-hidden
                            className="inline-block h-3 w-3 shrink-0 rounded-full border border-slate-300"
                            style={{ backgroundColor: shown }}
                          />
                        )}
                        {shown}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </button>
          );
        })}
      </div>
      {c.suggestionFromTimestamps && (
        <p className="mt-1 text-xs text-slate-400">
          Suggested: the {c.suggestion === "mine" ? "copy on this device" : "other device's copy"} was {newerBy(c)}{" "}
          more recently.{checkAhead}
        </p>
      )}
      {c.suggestionFromOneTimestamp && (
        <p className="mt-1 text-xs text-slate-400">
          Suggested: only the {c.suggestion === "mine" ? "copy on this device" : "other device's copy"} has an edit
          time, so it is most likely the one changed last. An older version of the app saves no edit time, so check
          this if you changed it with an older version, even on a device you have updated since.{checkAhead}
        </p>
      )}
      {c.clockAhead && (
        <p className="mt-1 text-xs text-amber-800">
          An edit time here is more than a day later than this device's clock, so a clock is set wrong and the times
          don't say which copy is newer. This device's copy is pre-selected only because one has to be: check that
          this device's date and time are right, then compare both copies.
        </p>
      )}
      {c.timestampsEqual && (
        <p className="mt-1 text-xs text-slate-400">
          Same edit time on both: an older version of the app changed one of them without updating it, so
          either may be the newer one. This device's copy is pre-selected only because one has to be: check it.
        </p>
      )}
    </li>
  );
});
