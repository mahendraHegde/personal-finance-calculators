// Tests for two-sided sync reconciliation (lib/sync/merge): the union of both devices,
// which records count as conflicts, and that a merge NEVER loses a record.

import { applyChoices, baselineClaim, conflictKey, keptAt, newerHere, planMerge, snapshotKey, unincorporatedFiles, type ConflictChoice } from "../src/lib/sync/merge";
import { diffDatasets, type Keyed } from "../src/lib/sync/diff";
import { done, eq, ok, section } from "./_harness";
import { memoryUndoKeeper, timedUndoKeeper, type MergeUndoKeeper } from "../src/features/portfolio/state/merge-undo";

const txn = (id: string, over: Record<string, unknown> = {}): Keyed =>
  ({ id, date: "2026-01-01", type: "expense", accountId: "A", personId: "p1", amount: 100, currency: "INR", updatedAt: "2026-01-01T00:00:00.000Z", ...over }) as unknown as Keyed;
const named = (id: string, name: string, over: Record<string, unknown> = {}): Keyed =>
  ({ id, name, ...over }) as unknown as Keyed;
const ids = (recs: Keyed[] | undefined): string => (recs ?? []).map((r) => r.id).sort().join(",");

// ---------------------------------------------------------------------------
section("[merge] additions on BOTH devices all survive (the core promise)");
{
  const local = { transactions: [txn("a"), txn("b")], accounts: [named("A1", "HDFC")] };
  const remote = { transactions: [txn("b"), txn("c")], accounts: [named("A1", "HDFC"), named("A2", "Axis")] };
  const plan = planMerge(local, remote);
  eq(ids(plan.merged.transactions), "a,b,c", "a local-only, a shared and a remote-only txn are all kept");
  eq(ids(plan.merged.accounts), "A1,A2", "the other device's new account is adopted");
  eq(plan.conflicts.length, 0, "identical shared records are not conflicts");
  eq(plan.summary.onlyHere, 1, "1 record existed ONLY here (txn a)");
  eq(plan.summary.onlyOther, 2, "2 came only from the other device (txn c + account A2)");
  eq(plan.summary.identical, 2, "…and 2 were byte-identical on both sides (txn b + account A1)");
  eq(plan.summary.totalAfter, 5, "5 records survive in total — the number the UI headlines");
}

section("[merge] nothing is ever dropped: output ⊇ both inputs, for every collection");
{
  const local = { transactions: [txn("a"), txn("b", { amount: 5 })], categories: [named("c1", "Food")] };
  const remote = { transactions: [txn("b", { amount: 9 }), txn("z")], people: [named("p9", "Meera")] };
  const plan = planMerge(local, remote);
  const all = new Set(Object.values(plan.merged).flat().map((r) => r.id));
  for (const r of [...Object.values(local).flat(), ...Object.values(remote).flat()]) {
    ok(all.has(r.id), `record ${r.id} survives the merge`);
  }
  ok("people" in plan.merged, "a collection only the OTHER device had is not dropped");
  ok("categories" in plan.merged, "…nor one only this device had");
}

section("[merge] a record changed on both sides is a CONFLICT, never silently resolved");
{
  const local = { transactions: [txn("a", { amount: 250, note: "Coffee" })] };
  const remote = { transactions: [txn("a", { amount: 300, note: "Coffee" })] };
  const plan = planMerge(local, remote);
  eq(plan.conflicts.length, 1, "one conflict reported");
  const c = plan.conflicts[0]!;
  eq(c.collection, "transactions", "carries its collection");
  eq(c.changedFields.join(","), "amount", "reports exactly which fields differ (id excluded)");
  eq(plan.summary.conflicts, 1, "counted in the summary");
}

section("[merge] last-write-wins when both sides are timestamped");
{
  const older = "2026-01-01T00:00:00.000Z";
  const newer = "2026-02-01T00:00:00.000Z";
  // Remote edited later → suggest theirs.
  let plan = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: older })] },
    { transactions: [txn("a", { amount: 2, updatedAt: newer })] },
  );
  eq(plan.conflicts[0]!.suggestion, "theirs", "the newer copy is suggested");
  ok(plan.conflicts[0]!.suggestionFromTimestamps, "…and it's flagged as timestamp-based");
  eq((plan.merged.transactions[0] as unknown as { amount: number }).amount, 2, "the suggestion is pre-applied");
  // Local edited later → suggest mine.
  plan = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: newer })] },
    { transactions: [txn("a", { amount: 2, updatedAt: older })] },
  );
  eq(plan.conflicts[0]!.suggestion, "mine", "this device's newer copy is suggested");
  // No timestamps at all → default to MINE, and don't pretend it was a timestamp decision.
  plan = planMerge({ categories: [named("c", "Food")] }, { categories: [named("c", "Groceries")] });
  eq(plan.conflicts[0]!.suggestion, "mine", "untimestamped records default to this device");
  eq(plan.conflicts[0]!.suggestionFromTimestamps, false, "…and that is NOT presented as a timestamp decision");
  // A blank timestamp is no timestamp. Changed on purpose (BUG-71): this used to assert "mine",
  // which is the rule that undid every first edit of a record saved before edit times existed.
  // Only the remote copy has a stamp, so it is the one saved since: it is suggested, and flagged
  // as a one-stamp choice, not as a comparison of two times.
  plan = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: "" })] },
    { transactions: [txn("a", { amount: 2, updatedAt: newer })] },
  );
  eq(plan.conflicts[0]!.suggestion, "theirs", "a blank local timestamp: the stamped remote copy is suggested");
  ok(plan.conflicts[0]!.suggestionFromOneTimestamp, "…flagged as decided by the only edit time");
  ok(!plan.conflicts[0]!.suggestionFromTimestamps, "…and not as two edit times compared");
}

section("[merge] an edit time on only ONE copy: that copy is suggested (BUG-71)");
{
  // Accounts, people, categories, holdings and holding entries carry `editedAt` only since
  // 2026-12. A record saved before then has none; the first current device to edit it stamps its
  // copy. By hand: the stamped copy is the edited one, whichever side it is on.
  const stamp = "2026-12-01T10:00:00.000Z";
  const legacyBank = named("BANK", "Savings", { openingBalance: 1000 });
  const editedBank = named("BANK", "Savings", { openingBalance: 2500, editedAt: stamp });
  // Edited on the OTHER device, untouched here.
  let plan = planMerge({ accounts: [legacyBank] }, { accounts: [editedBank] });
  let c = plan.conflicts[0]!;
  eq(c.suggestion, "theirs", "the other device's edit (the only stamped copy) is pre-selected");
  ok(c.suggestionFromOneTimestamp, "…flagged as decided by the only edit time");
  ok(!c.suggestionFromTimestamps && !c.timestampsEqual, "…and in no other bucket");
  eq((plan.merged.accounts[0] as unknown as { openingBalance: number }).openingBalance, 2500, "the pre-selection is applied: 2,500");
  eq(
    (applyChoices(plan, {}).accounts[0] as unknown as { openingBalance: number }).openingBalance,
    2500,
    "applying the defaults keeps the edit: 2,500",
  );
  // Edited HERE, untouched on the other device: the same rule keeps this device's edit.
  plan = planMerge({ accounts: [editedBank] }, { accounts: [legacyBank] });
  c = plan.conflicts[0]!;
  eq(c.suggestion, "mine", "this device's edit (the only stamped copy) is pre-selected");
  ok(c.suggestionFromOneTimestamp, "…flagged as decided by the only edit time");
  // Neither stamped: nothing tells them apart, so this device's copy, flagged as no decision.
  plan = planMerge({ accounts: [legacyBank] }, { accounts: [named("BANK", "Savings", { openingBalance: 3000 })] });
  c = plan.conflicts[0]!;
  eq(c.suggestion, "mine", "no stamp on either copy: this device's copy");
  ok(!c.suggestionFromOneTimestamp && !c.suggestionFromTimestamps && !c.timestampsEqual, "…in none of the decided buckets");
  // A stamp of 0 (1970-01-01) is a stamp: compared with undefined, never by truthiness.
  const epoch = "1970-01-01T00:00:00.000Z";
  plan = planMerge({ accounts: [legacyBank] }, { accounts: [named("BANK", "Savings", { openingBalance: 2500, editedAt: epoch })] });
  eq(plan.conflicts[0]!.suggestion, "theirs", "an epoch stamp on the other copy still counts as its only edit time");
  // Two stamps, one of them 0: they are compared as two times, and the 2026 copy here is newer.
  plan = planMerge({ accounts: [editedBank] }, { accounts: [named("BANK", "Savings", { openingBalance: 3000, editedAt: epoch })] });
  eq(plan.conflicts[0]!.suggestion, "mine", "a 2026 stamp here beats a 1970 stamp there");
  ok(plan.conflicts[0]!.suggestionFromTimestamps, "…as two edit times compared, not as a one-sided stamp");
  // The same for identical content: the copy kept is the stamped one, so the stamps converge.
  plan = planMerge({ accounts: [legacyBank] }, { accounts: [named("BANK", "Savings", { openingBalance: 1000, editedAt: epoch })] });
  eq(plan.conflicts.length, 0, "same content, one stamp: no conflict");
  eq((plan.merged.accounts[0] as unknown as { editedAt?: string }).editedAt, epoch, "…and the stamped copy is the one kept, even at epoch 0");
}

section("[review] records whose copy HERE is newer are counted by the merge's own rule");
{
  // The pull review offers Merge when loading would put an older copy back on this device, even
  // when this device has no unsynced changes: a merge elsewhere that kept its older copy publishes
  // it, and loading that undid the newer edit on the only device that still had it. By hand, per
  // record (this device's copy first):
  const early = "2026-12-01T10:00:00.000Z";
  const late = "2026-12-02T10:00:00.000Z";
  const local = {
    accounts: [
      named("NEWER", "a", { editedAt: late }), // both stamped, this one later: counted
      named("ONLY", "a", { editedAt: early }), // only this copy stamped: counted
      named("THEIRS", "a"), // only the other copy stamped: not
      named("TIE", "a", { editedAt: early }), // same stamp: not (nothing says which is newer)
      named("NONE", "a"), // no stamp on either: not
      named("OLDER", "a", { editedAt: early }), // the other copy is later: not
      named("SAME", "a", { editedAt: late }), // only the edit time differs: not changed at all
    ],
    transactions: [txn("t1", { amount: 1, updatedAt: late })], // a transaction's `updatedAt`: counted
  };
  const remote = {
    accounts: [
      named("NEWER", "b", { editedAt: early }),
      named("ONLY", "b"),
      named("THEIRS", "b", { editedAt: early }),
      named("TIE", "b", { editedAt: early }),
      named("NONE", "b"),
      named("OLDER", "b", { editedAt: late }),
      named("SAME", "a", { editedAt: early }),
    ],
    transactions: [txn("t1", { amount: 2, updatedAt: early })],
  };
  const diff = diffDatasets(local, remote);
  eq(diff.summary.modified, 7, "the review lists 7 changed records (SAME differs only in its edit time)");
  eq(newerHere(diff), 3, "3 of them are newer here: NEWER, ONLY and the transaction");
  // The same records, the same rule: the merge pre-selects this device's copy, by an edit time,
  // for exactly the ones counted, so the warning and the merge's defaults can't disagree.
  const plan = planMerge(local, remote);
  eq(plan.summary.conflicts, diff.summary.modified, "the merge asks about the same 7 records the review lists");
  const keptByTime = plan.conflicts
    .filter((c) => c.suggestion === "mine" && (c.suggestionFromTimestamps || c.suggestionFromOneTimestamp))
    .map((c) => c.id)
    .sort()
    .join(",");
  eq(keptByTime, "NEWER,ONLY,t1", "the merge pre-selects this device's copy, by edit time, for exactly those");
  // Nothing changed: nothing to count.
  eq(newerHere(diffDatasets(local, local)), 0, "loading identical data counts nothing");
}

section("[review] `false` and a missing on/off field are the same record, as in the merge");
{
  // Un-archiving writes `archived: false`; every other copy omits the key. The merge already
  // treated the two as identical, while the review listed the record as changed.
  const here = { accounts: [named("A", "Savings", { archived: false })] };
  const there = { accounts: [named("A", "Savings")] };
  eq(diffDatasets(here, there).summary.modified, 0, "the review: not changed");
  eq(diffDatasets(there, here).summary.modified, 0, "…in either direction");
  eq(planMerge(here, there).summary.identical, 1, "the merge: identical, as before");
  // A real change beside it lists only the real field.
  const renamed = diffDatasets(here, { accounts: [named("A", "Joint savings")] });
  eq(renamed.collections.accounts!.modified[0]?.changes.join(","), "name", "a rename beside it lists only the name");
  // `true` is a real difference from both.
  const archived = diffDatasets(here, { accounts: [named("A", "Savings", { archived: true })] });
  eq(archived.collections.accounts!.modified[0]?.changes.join(","), "archived", "archived: true is a change from false");
  eq(diffDatasets(there, { accounts: [named("A", "Savings", { archived: true })] }).summary.modified, 1, "…and from a missing field");
  // Other empty values are NOT folded in: a 0 or an empty text is a value.
  eq(diffDatasets({ accounts: [named("A", "Savings", { openingBalance: 0 })] }, there).summary.modified, 1, "0 is not the same as missing");
  eq(diffDatasets({ accounts: [named("A", "")] }, { accounts: [named("A", "Savings")] }).summary.modified, 1, "an empty name is not the same as a name");
}

section("[merge] applyChoices honours the user's per-item decisions");
{
  const local = { transactions: [txn("a", { amount: 1 }), txn("b", { amount: 10 })] };
  const remote = { transactions: [txn("a", { amount: 2 }), txn("b", { amount: 20 })] };
  const plan = planMerge(local, remote);
  eq(plan.conflicts.length, 2, "two conflicts");
  const amountOf = (data: Record<string, Keyed[]>, id: string): number =>
    (data.transactions.find((r) => r.id === id) as unknown as { amount: number }).amount;
  // No choices → suggestions stand (both "mine", since timestamps are equal).
  eq(amountOf(applyChoices(plan, {}), "a"), 1, "unspecified conflicts keep the suggestion");
  // Flip one to theirs.
  const oneFlipped = applyChoices(plan, { [conflictKey(plan.conflicts[0]!)]: "theirs" });
  eq(amountOf(oneFlipped, "a"), 2, "the flipped conflict takes the other device's copy");
  eq(amountOf(oneFlipped, "b"), 10, "…and the other conflict is untouched");
  // Bulk "all theirs".
  const allTheirs: Record<string, ConflictChoice> = Object.fromEntries(
    plan.conflicts.map((c) => [conflictKey(c), "theirs" as ConflictChoice]),
  );
  const bulk = applyChoices(plan, allTheirs);
  eq(amountOf(bulk, "a"), 2, "all-theirs applies to every conflict (a)");
  eq(amountOf(bulk, "b"), 20, "all-theirs applies to every conflict (b)");
  // Record COUNT never changes with a choice — only which version is kept.
  eq(bulk.transactions.length, plan.merged.transactions.length, "resolving conflicts never adds or drops records");
}

section("[merge] local order is preserved so resolving a conflict doesn't reshuffle the view");
{
  const local = { transactions: [txn("x"), txn("y"), txn("z")] };
  const remote = { transactions: [txn("z"), txn("w")] };
  const plan = planMerge(local, remote);
  eq(plan.merged.transactions.map((r) => r.id).join(","), "x,y,z,w", "local order first, remote-only appended");
}

section("[merge] field ORDER never looks like a difference");
{
  const a = { transactions: [{ id: "a", amount: 1, note: "x" } as unknown as Keyed] };
  const b = { transactions: [{ id: "a", note: "x", amount: 1 } as unknown as Keyed] };
  eq(planMerge(a, b).conflicts.length, 0, "same content in a different key order is not a conflict");
}

section("[merge] empty / one-sided datasets behave");
{
  eq(planMerge({}, {}).conflicts.length, 0, "two empty datasets merge to nothing");
  const fromNothing = planMerge({}, { transactions: [txn("a")] });
  eq(ids(fromNothing.merged.transactions), "a", "a fresh device adopts everything");
  eq(fromNothing.summary.onlyOther, 1, "…counted as adopted");
  const toNothing = planMerge({ transactions: [txn("a")] }, {});
  eq(ids(toNothing.merged.transactions), "a", "an empty remote takes nothing away");
  eq(toNothing.summary.onlyHere, 1, "…and the local record is counted as kept");
}

section("[merge] deletions are NOT propagated (documented, safe direction)");
{
  // The other device still has a record this device deleted. Without tombstones we cannot
  // tell "deleted" from "not seen yet", so the record comes BACK rather than risking
  // deleting something real.
  const plan = planMerge({ transactions: [] }, { transactions: [txn("gone")] });
  eq(ids(plan.merged.transactions), "gone", "a record deleted here returns instead of being lost");
  eq(plan.summary.onlyOther, 1, "…and it's reported as adopted, not hidden");
}

// ---------------------------------------------------------------------------
// Controller-level: the merge must actually be PUBLISHABLE and must never write a
// stale plan. Both of these were real defects the pure-planner tests could not see.
// ---------------------------------------------------------------------------

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { KNOWN_DOC_VERSION, SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, isUndoGone, pruneSeen, recomputedFields } from "../src/features/portfolio/state/store";
import { STARTUP_LOOK_MS, SyncController } from "../src/features/portfolio/state/sync-controller";
import type { AppSettings, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import type { SnapshotMeta } from "../src/lib/sync/types";
import { ReviewHold } from "../src/features/portfolio/ui/review-hold";
import { accountSwitchSummary, readLastCheck, humanError, syncSituation, refundsCheckSlot, SYNC_TONE_COLOR } from "../src/features/portfolio/ui/sync-readings";
import type { AutopayHold, SyncStatus } from "../src/features/portfolio/state/sync-controller";
import { SignInRequiredError } from "../src/lib/google/drive-auth";

const tx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1",
  amount: 100, currency: "INR", updatedAt: "2026-01-01T00:00:00.000Z", ...over,
});

/** The tests below put a stub provider or engine straight into a controller, in place of the
 *  ones the app builds for the folder the device is on. The app notes which folder, and which
 *  stay in it, it built them for; a tab whose note says "no folder", on a device that has one, is
 *  out of date, and catches up (rebuilding from real settings, which drops the stub) before it
 *  looks at anything. So a hand-made stub is given the note the app would have made. */
function builtForItsFolder(controller: SyncController): void {
  const c = controller as unknown as { store: { getState: () => { settings: AppSettings } }; engineFolderId: string | null; engineJoinedAt: number };
  const { settings } = c.store.getState();
  c.engineFolderId = settings.drive?.folderId ?? null;
  c.engineJoinedAt = settings.joinedAtVersion ?? 0;
}

/** A store with one account and the given transactions, plus a synced watermark. */
async function deviceWith(txns: Transaction[], lastSynced: number) {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  for (const t of txns) await store.saveTransaction(t);
  await store.saveSettings({ lastSyncedVersion: lastSynced });
  return store;
}

section("[merge/controller] the merged result is PUBLISHABLE — the push guard must stop refusing");
{
  // The push guard refuses while `remoteMax > lastSyncedVersion`. A merge that leaves the
  // watermark behind can NEVER be published: the merged data (which neither device has)
  // would be stranded here forever and autosave would stay wedged in "error".
  const store = await deviceWith([tx("local-1")], 5);
  const controller = new SyncController(store);
  const remoteVersion = 7;
  const remoteDoc: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: remoteVersion,
    data: {
      people: [{ id: "p1", name: "Ravi" }],
      accounts: [{ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" }],
      transactions: [tx("remote-1")],
    } as never,
  };
  const preview = await controller.previewMerge(remoteDoc);
  // No engine in this harness → the version can't be acknowledged from a listing, so feed
  // the value the real pull would supply (doc is the unique folder max).
  await controller.commitMerge({ ...preview, seenRemoteVersion: remoteVersion }, {});

  const after = store.getState();
  const ids = after.transactions.map((t) => t.id).sort().join(",");
  eq(ids, "local-1,remote-1", "both devices' transactions survive the merge");
  eq(after.settings.lastSyncedVersion, remoteVersion, "the reconciled remote version is recorded as SEEN");
  ok(after.version > remoteVersion, "…and the working version is strictly ahead, so there IS something to push");
  ok(after.dirty, "…and it's dirty, so Sync now will actually upload it");
  // The exact guard the sync engine applies before pushing.
  ok(
    !(remoteVersion > after.settings.lastSyncedVersion),
    "the data-loss guard (remoteMax > lastSynced) no longer refuses — the deadlock is broken",
  );
}

section("[merge/controller] an unacknowledgeable remote keeps the guard armed (no silent supersede)");
{
  // When another unmerged file shares the folder's max version, `seenRemoteVersion` is null:
  // claiming to have seen that version would silently supersede the sibling we did NOT merge.
  const store = await deviceWith([tx("local-1")], 5);
  const controller = new SyncController(store);
  const remoteDoc: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 7,
    data: { transactions: [tx("remote-1")] } as never,
  };
  const preview = await controller.previewMerge(remoteDoc);
  eq(preview.seenRemoteVersion, null, "with no legible folder listing, nothing is acknowledged");
  await controller.commitMerge(preview, {});
  const after = store.getState();
  eq(after.settings.lastSyncedVersion, 5, "the watermark is NOT advanced");
  ok(after.dirty, "the merge is still held locally, dirty");
  ok(7 > after.settings.lastSyncedVersion, "…and the guard stays armed so the sibling must be merged too");
}

section("[merge/controller] a plan is never committed against changed local data");
{
  // The plan is reviewed in a modal for an unbounded time, and the write is a full replace.
  // If local data changed meanwhile, committing the stale plan would DELETE it.
  const store = await deviceWith([tx("local-1")], 5);
  const controller = new SyncController(store);
  const remoteDoc: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 7,
    data: { transactions: [tx("remote-1")] } as never,
  };
  const preview = await controller.previewMerge(remoteDoc);
  // …the hourly FX refresh / autopay reconcile / a second tab writes a row here.
  await store.saveTransaction(tx("typed-during-review", { amount: 999 }));

  let threw = false;
  try {
    await controller.commitMerge(preview, {});
  } catch {
    threw = true;
  }
  ok(threw, "committing a stale plan is REFUSED rather than silently dropping the new row");
  ok(
    store.getState().transactions.some((t) => t.id === "typed-during-review"),
    "the row written during the review window survives",
  );
  // Re-previewing picks it up and then commits cleanly.
  const fresh = await controller.previewMerge(remoteDoc);
  await controller.commitMerge(fresh, {});
  const ids = store.getState().transactions.map((t) => t.id).sort().join(",");
  eq(ids, "local-1,remote-1,typed-during-review", "a fresh preview merges all three rows");
}

section("[merge] timestamps are compared as INSTANTS, not text");
{
  // A non-UTC offset sorts wrongly as a string: "2026-01-02T04:00:00+05:30" (= 22:30 UTC on
  // the 1st) is textually GREATER than "2026-01-01T23:00:00.000Z" but is actually older.
  const plan = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: "2026-01-01T23:00:00.000Z" })] },
    { transactions: [txn("a", { amount: 2, updatedAt: "2026-01-02T04:00:00+05:30" })] },
  );
  eq(plan.conflicts[0]!.suggestion, "mine", "the genuinely newer local copy is suggested despite the text order");
  // Unparseable text counts as NO timestamp, never as a winner. Changed on purpose (BUG-71): with
  // junk here and a real stamp there, only the remote copy has an edit time, so it is suggested
  // (this used to assert "mine"); what must hold is that the junk itself never wins.
  const junk = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: "not-a-date" })] },
    { transactions: [txn("a", { amount: 2, updatedAt: "2026-02-01T00:00:00.000Z" })] },
  );
  eq(junk.conflicts[0]!.suggestion, "theirs", "a junk local timestamp is no timestamp: the stamped remote copy is suggested");
  eq(junk.conflicts[0]!.suggestionFromTimestamps, false, "…and it isn't presented as two times compared");
  ok(junk.conflicts[0]!.suggestionFromOneTimestamp, "…but as the only edit time");
  const junkThere = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: "2026-02-01T00:00:00.000Z" })] },
    { transactions: [txn("a", { amount: 2, updatedAt: "not-a-date" })] },
  );
  eq(junkThere.conflicts[0]!.suggestion, "mine", "junk on the other copy never wins over a real stamp here");
  const junkOnly = planMerge(
    { transactions: [txn("a", { amount: 1, updatedAt: "" })] },
    { transactions: [txn("a", { amount: 2, updatedAt: "not-a-date" })] },
  );
  eq(junkOnly.conflicts[0]!.suggestion, "mine", "junk against no stamp: nothing to go by, so this device's copy");
  ok(!junkOnly.conflicts[0]!.suggestionFromOneTimestamp, "…and not presented as decided by an edit time");
}

section("[merge] a difference of only who/when wrote the record is NOT a conflict");
{
  // Two devices independently materialise the same auto-pay transfer (deterministic id) with
  // their own updatedAt/author. Asking the user to choose there is a question with no answer,
  // and it manufactured dozens of identical-looking choices.
  const plan = planMerge(
    { transactions: [txn("autopay:card:2026-01", { updatedAt: "2026-01-01T00:00:00.000Z", author: "phone" })] },
    { transactions: [txn("autopay:card:2026-01", { updatedAt: "2026-01-02T00:00:00.000Z", author: "laptop" })] },
  );
  eq(plan.conflicts.length, 0, "bookkeeping-only differences are not conflicts");
  eq(plan.summary.identical, 1, "…they count as identical");
  eq(plan.summary.conflicts, 0, "…so nothing is asked of the user");
  // A real content difference alongside them IS still a conflict, and the bookkeeping fields
  // are not offered as things to choose between.
  const real = planMerge(
    { transactions: [txn("t", { amount: 100, updatedAt: "2026-01-01T00:00:00.000Z", author: "phone" })] },
    { transactions: [txn("t", { amount: 200, updatedAt: "2026-01-02T00:00:00.000Z", author: "laptop" })] },
  );
  eq(real.conflicts.length, 1, "a genuine content difference is still a conflict");
  eq(real.conflicts[0]!.changedFields.join(","), "amount", "only the real field is listed");
  eq(real.conflicts[0]!.differences.length, 1, "…and only it is offered as a choice");
  eq(real.conflicts[0]!.differences[0]!.mine, 100, "with THIS device's value");
  eq(real.conflicts[0]!.differences[0]!.theirs, 200, "…and the other device's, so the two options differ visibly");
}

section("[merge] an automatic card payment that differs only in its amount is not a choice: auto-pay works the amount out again");
{
  const pay = (over: Record<string, unknown>): Keyed =>
    txn("autopay:CARD:2026-05-10", { type: "transfer", accountId: "BANK", transferToAccountId: "CARD", date: "2026-06-05", note: "Statement auto-pay", ...over });
  const older = pay({ amount: 1800, updatedAt: "2026-07-01T10:00:00.000Z" });
  const newer = pay({ amount: 1500, updatedAt: "2026-07-01T11:00:00.000Z" });
  const ctx = { recomputed: recomputedFields };
  const plan = planMerge({ transactions: [older] }, { transactions: [newer] }, ctx);
  eq(plan.conflicts.length, 0, "the amount alone is not asked about");
  eq(plan.summary.identical, 1, "it counts with the records that are the same");
  eq(plan.summary.recomputed, 1, "and is counted apart, so the dialog can say why");
  eq((plan.merged.transactions?.[0] as unknown as Transaction).amount, 1500, "the newer copy is kept, as for any record that is the same");
  eq(planMerge({ transactions: [older] }, { transactions: [pay({ amount: 1800, currency: "USD", updatedAt: "2026-07-01T11:00:00.000Z" })] }, ctx).conflicts.length, 0, "nor is the currency, which follows the card");
  eq(planMerge({ transactions: [older] }, { transactions: [newer] }).conflicts.length, 1, "(without the app's rule, the amount is a choice as before)");
  eq(planMerge({ transactions: [older] }, { transactions: [pay({ amount: 1800, updatedAt: "2026-07-01T11:00:00.000Z" })] }, ctx).summary.recomputed, 0, "(a copy that differs only in its edit time is not counted as worked out again)");

  // History is still a choice: the day it was paid, the account it was paid from, a note.
  const moved = planMerge({ transactions: [older] }, { transactions: [pay({ amount: 1500, date: "2026-06-06", updatedAt: "2026-07-01T11:00:00.000Z" })] }, ctx);
  eq(moved.conflicts.length, 1, "a payment on another day is still a choice");
  eq(moved.conflicts[0]?.changedFields.join(","), "date", "and only the day is listed, not the amount the app writes again");
  eq(moved.summary.recomputed, 0, "(and it is not counted as worked out again)");
  const noted = planMerge({ transactions: [older] }, { transactions: [pay({ amount: 1500, note: "Paid early", updatedAt: "2026-07-01T11:00:00.000Z" })] }, ctx);
  eq(noted.conflicts.length, 1, "a payment with another note is still a choice");
  eq(noted.conflicts[0]?.changedFields.join(","), "note", "and only the note is listed");

  // One that a file has too keeps its amount (BUG-93), so the two amounts are a choice.
  const row = ["imptxn:BANK:2026-06-05|expense|1800|||CARD BILL#0"];
  for (const [mine, theirs] of [[{ ...older, importedAs: row }, newer], [older, { ...newer, importedAs: row }]]) {
    eq(planMerge({ transactions: [mine!] }, { transactions: [theirs!] }, ctx).conflicts[0]?.changedFields.includes("amount"), true, "a payment found in a file: its amount is a choice, whichever copy says so");
  }

  const cardRow = ["imptxn:CARD:2026-06-05|income|1800|||PAYMENT RECEIVED#0"];
  eq(planMerge({ transactions: [{ ...older, importedAs: cardRow }] }, { transactions: [{ ...newer, importedAs: cardRow }] }, ctx).conflicts.length, 0, "found only in the card's own file, it follows the card's charges as before");

  // A row with the prefix that auto-pay leaves as stored keeps every field a choice.
  const stray = (amount: number, at: string): Keyed => pay({ amount, transferToAccountId: "OTHER", updatedAt: at });
  eq(planMerge({ transactions: [stray(1800, "2026-07-01T10:00:00.000Z")] }, { transactions: [stray(1500, "2026-07-01T11:00:00.000Z")] }, ctx).conflicts.length, 1, "a row auto-pay doesn't manage (paying another card) is a choice");
  const half = planMerge({ transactions: [older] }, { transactions: [stray(1500, "2026-07-01T11:00:00.000Z")] }, ctx);
  eq(half.conflicts[0]?.changedFields.join(","), "amount,transferToAccountId", "with one copy left as stored, the amount is listed too: auto-pay may not write it");
  eq(recomputedFields("transactions", pay({ date: "not a day" }), pay({})), undefined, "nor is a row with a day that can't be read");
  const asExpense = (amount: number, at: string): Keyed => pay({ amount, type: "expense", updatedAt: at });
  eq(planMerge({ transactions: [asExpense(1800, "2026-07-01T10:00:00.000Z")] }, { transactions: [asExpense(1500, "2026-07-01T11:00:00.000Z")] }, ctx).conflicts.length, 1, "nor is a row with the prefix that isn't a transfer: its amount is a choice");
  eq(recomputedFields("accounts", pay({}), pay({})), undefined, "only transactions");
  eq(planMerge({ transactions: [txn("t", { amount: 1 })] }, { transactions: [txn("t", { amount: 2, updatedAt: "2026-01-02T00:00:00.000Z" })] }, ctx).conflicts.length, 1, "an ordinary transaction's amount is a choice");

  // The load review: a newer copy here that differs only in the amount is no edit to keep.
  const diffOf = (mine: Keyed, theirs: Keyed) => diffDatasets({ transactions: [mine] }, { transactions: [theirs] });
  eq(newerHere(diffOf(newer, older), recomputedFields), 0, "the review doesn't warn about a payment's amount");
  eq(newerHere(diffOf(newer, older)), 1, "(without the rule it did)");
  const otherDay = pay({ amount: 1800, date: "2026-06-06", updatedAt: "2026-07-01T10:00:00.000Z" });
  eq(newerHere(diffOf(newer, otherDay), recomputedFields), 1, "but does about a newer payment on another day");

  // The screens use the same rule as the tests above.
  const diffModal = readFileSync(new URL("../src/features/portfolio/ui/DiffModal.tsx", import.meta.url), "utf8");
  ok(/newerHere\(diff, recomputedFields\)/.test(diffModal), "the review's warning counts with the rule");
  ok(/newerHereIn\(name, m, recomputedFields\)/.test(diffModal), "and so does its \"newer here\" mark on each row");
  const controller = readFileSync(new URL("../src/features/portfolio/state/sync-controller.ts", import.meta.url), "utf8");
  ok(/recomputed: recomputedFields,/.test(controller.slice(controller.indexOf("async previewMerge("))), "the merge preview passes the rule to the merge");
}

section("[merge/controller] device-local collections survive a merge");
{
  // settings / fxRates / importBatches are device-local and stripped from snapshots. A merge
  // must not wipe them (the merged `data` comes from an already-stripped export).
  const store = await deviceWith([tx("local-1")], 5);
  await store.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 83 } });
  await store.saveSettings({ displayCurrency: "INR" });
  const controller = new SyncController(store);
  const preview = await controller.previewMerge({
    schemaVersion: SCHEMA.version,
    version: 7,
    data: { transactions: [tx("remote-1")] } as never,
  });
  await controller.commitMerge({ ...preview, seenRemoteVersion: 7 }, {});
  const after = store.getState();
  eq(after.settings.displayCurrency, "INR", "device-local settings are preserved");
  ok(after.fxRates.length > 0, "cached FX rates are preserved");
}



// ---------------------------------------------------------------------------
// Display naming: a conflict is only decidable if BOTH options read as something the user
// recognises. These guard the two ways that broke.
// ---------------------------------------------------------------------------

import { AHEAD_OF_CLOCK_MS, aheadOfClock, choicesSoFar, describe, editedLabel, editedLabels, humanField, latestDeletionDay, savedAtText, sectionCounts, makeNameResolver, newerBy, newerText, rowsBackText, showValue, SYNC_HELP } from "../src/features/portfolio/ui/merge-labels";
import { readFileSync } from "node:fs";
import { SYNC } from "../src/config";
import { clockUnclear, editTime, isNewerHere, suggestFor, writtenByApp } from "../src/lib/sync/merge";

section("[merge] UX A: each copy in a conflict says when it was last edited, by the time the suggestion uses");
{
  // The text follows the device's language and time zone, so the expected parts are worked out
  // from the moment itself with plain Date getters (never from the formatter under test): the
  // local day, year and minutes must all be there. In UTC a label wrongly printed in UTC would
  // look right, so this section runs in a +5:45 zone, where no UTC hour or minute matches the
  // local one. The formatter is made on first use and keeps the zone it was made in, so this must
  // stay the first date formatted in this file (a later one fails loudly, never passes vacuously).
  const zoneBefore = process.env.TZ;
  process.env.TZ = "Asia/Kathmandu";
  const iso = (ms: number) => new Date(ms).toISOString();
  const rec = (fields: Record<string, unknown>) => ({ id: "r", ...fields }) as unknown as Keyed;
  const hasLocalParts = (label: string, ms: number): boolean => {
    const d = new Date(ms);
    const mm = String(d.getMinutes()).padStart(2, "0");
    const h24 = d.getHours();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    // The hour and minutes together, in a 24 or 12 hour clock, with or without a leading zero.
    const hours = new Set([String(h24), String(h24).padStart(2, "0"), String(h12), String(h12).padStart(2, "0")]);
    const time = [...hours].some((h) => new RegExp(`(^|\\D)${h}[:.]${mm}(\\D|$)`).test(label));
    return label.includes(String(d.getFullYear())) && new RegExp(`(^|\\D)${d.getDate()}(\\D|$)`).test(label) && time;
  };

  const a = Date.UTC(2026, 11, 12, 13, 15);
  const txnLabel = editedLabel(rec({ updatedAt: iso(a) }), { now: a });
  ok(txnLabel.startsWith("Edited "), "a transaction with an updatedAt is labelled as edited");
  ok(new Date(a).getTimezoneOffset() === -345, "this section runs at +5:45");
  ok(hasLocalParts(txnLabel, a), `with the local day, year, hour and minutes (${txnLabel})`);
  const mmA = String(new Date(a).getMinutes()).padStart(2, "0");
  ok(!new RegExp(`[:.]${mmA}[:.]\\d{2}`).test(txnLabel), "to the minute, with no seconds");
  ok(hasLocalParts(editedLabel(rec({ editedAt: iso(a) }), { now: a }), a), "any other kind: its editedAt");

  // The label must name the same time the suggestion goes by: updatedAt first, never createdAt.
  const b = a + (5 * 60 + 30) * 60 * 1000; // 5 h 30 min later: a different hour in every zone
  const both = editedLabel(rec({ updatedAt: iso(b), editedAt: iso(a) }), { now: b });
  ok(hasLocalParts(both, b) && !hasLocalParts(both, a), "updatedAt wins over editedAt, as in the merge");
  ok(editedLabel(rec({ updatedAt: iso(a) }), { now: b }) !== editedLabel(rec({ updatedAt: iso(b) }), { now: b }), "two moments hours apart read differently");
  eq(editedLabel(rec({ createdAt: iso(a) })), "No edit time recorded", "a creation time is not an edit time");
  eq(editedLabel(rec({ updatedAt: "junk", editedAt: iso(a) })), "No edit time recorded", "an unreadable updatedAt counts as none, as in the merge");
  eq(editedLabel(rec({ updatedAt: "junk", editedAt: "" })), "No edit time recorded", "unreadable and empty count as none");
  eq(editedLabel(rec({})), "No edit time recorded", "no edit time");
  ok(hasLocalParts(editedLabel(rec({ editedAt: iso(0) }), { now: a }), 0), "the very first moment is a time, as in the merge");

  // What the app wrote by itself says so, with the edit before it, and is an edit again once it is saved.
  const [added, turned] = [writtenByApp(rec({}), iso(b)), writtenByApp(rec({ updatedAt: iso(a) }), iso(b))];
  ok(editedLabel(added, { now: b }).startsWith("Saved by the app ") && editedLabel(added, { now: b }).endsWith(", no edit time recorded"), "a row of a file, or an entry from before edit times that an undo put back");
  ok(/^Edited .+, changed by the app /.test(editedLabel(turned, { now: b })), "an entry that was edited before");
  ok([rec({ updatedAt: iso(a) }), turned].every((r) => /^Edited .+, kept by the app with the time /.test(editedLabel(keptAt(r, iso(b + 1)), { now: b }))), "one that a merge kept: nobody changed it, and neither did the app");
  eq([editTime(added), editTime(turned), editTime(writtenByApp(turned, iso(b + 1)))].join(), `,${a},${a}`, "the edit time is a person's last, also after a second write");
  eq([{ ...added, editedAt: iso(b + 1) }, { ...added, author: undefined }, { ...added, author: "Asha" }].map(editTime).join(), `${b + 1},${b},${b}`, "a later save changes the time or the author, and is an edit");
  // Over an edit it isn't suggested, whatever its time. Between two that nobody edited the later write is.
  const sides = (x: Keyed, y: Keyed): string => `${suggestFor(x, y, b).suggestion} ${suggestFor(y, x, b).suggestion}`;
  eq(sides(rec({ updatedAt: iso(a) }), added), "mine theirs", "an edit and a row that a file brought later");
  // Not a millisecond after it: that is how a version up to 1.5.0 notes the same edit (`keptAt`, BUG-174).
  eq(sides(rec({ updatedAt: iso(a + 2) }), turned), "mine theirs", "an edit and one from before it that the app changed later");
  eq(sides(rec({ updatedAt: iso(a) }), turned), "theirs mine", "the same edit on both: the app's copy is the newer one");
  eq(sides(writtenByApp(rec({}), iso(a)), added), "theirs mine", "no edit on either: the later write");
  const word = (mine: Keyed, theirs: Keyed): string => newerBy({ mine, theirs });
  eq([word(rec({ updatedAt: iso(a) }), rec({ updatedAt: iso(b) })), word(rec({ updatedAt: iso(a + 2) }), turned), word(rec({ updatedAt: iso(a) }), turned), word(writtenByApp(rec({}), iso(a)), added)].join(), "edited,edited,saved,saved", "what the review calls the newer one: edited only when the edits differ, also when the app saved the other copy later");
  // Two that a merge kept, or that 1.5.0 made of such a one, have times a millisecond apart, and are of one edit.
  eq([word(keptAt(rec({ updatedAt: iso(a) }), iso(b)), rec({ updatedAt: iso(a - 1) })), word(rec({ updatedAt: iso(a) }), rec({ updatedAt: iso(a + 1) }))].join(), "saved,saved", "a millisecond apart: the later write decided");
  // When a merge kept a copy says nothing about which is newer, so the review says so where that time is the later one.
  const [undone, keptLater] = [writtenByApp(rec({ updatedAt: iso(a) }), iso(a + 60_000)), keptAt(rec({ updatedAt: iso(a) }), iso(b))];
  const says = (mine: Keyed, theirs: Keyed, suggestion: "mine" | "theirs"): string => newerText({ mine, theirs, suggestion });
  eq(says(undone, keptLater, "mine"), "Suggested: the copy on this device was saved more recently. The later time on the other device's copy was set by the app, not by an edit.", "the other copy shows a later time, which the app set");
  eq(says(keptLater, undone, "theirs"), "Suggested: the other device's copy was saved more recently. The later time on this device's copy was set by the app, not by an edit.", "…the other way round");
  eq([says(keptLater, undone, "mine"), says(undone, rec({ updatedAt: iso(a) }), "mine"), says(undone, keptAt(rec({ updatedAt: iso(a) }), iso(a + 5)), "mine")].join("|"), Array(3).fill("Suggested: the copy on this device was saved more recently.").join("|"), "nothing more when the suggested copy shows the later time, or the app didn't keep the other one");
  const inOne = [undone, rec({ updatedAt: iso(a) })].map((r) => keptAt(r, iso(b)));
  eq(says(inOne[0]!, inOne[1]!, "mine"), "Suggested: the copy on this device was saved more recently.", "…nor when both were kept at the same time");
  eq(says(rec({ updatedAt: iso(a + 60_000) }), keptLater, "mine"), "Suggested: the copy on this device was edited more recently.", "…or the edits tell");

  // A time more than a day past this device's clock is said to be; a day or less is not.
  const now = Date.UTC(2026, 11, 18, 9, 0);
  ok(/clock may be set wrong/.test(editedLabel(rec({ updatedAt: "2099-01-01T00:00:00.000Z" }), { now })), "a 2099 stamp notes the clock");
  ok(!/clock/.test(editedLabel(rec({ updatedAt: iso(now + 23 * 3600 * 1000) }), { now })), "under a day ahead: no note");
  ok(!/clock/.test(editedLabel(rec({ updatedAt: iso(now - 3600 * 1000) }), { now })), "in the past: no note");
  ok(/clock may be set wrong/.test(editedLabel(rec({ updatedAt: iso(now + 25 * 3600 * 1000) }), { now })), "25 hours ahead: the note");
  ok(!/clock/.test(editedLabel(rec({ updatedAt: "2099-01-01T00:00:00.000Z" }), { now: Date.UTC(2100, 0, 1) })), "measured against the given now, not the real clock");
  ok(aheadOfClock(rec({ editedAt: iso(now + 25 * 3600 * 1000) }), now) && !aheadOfClock(rec({}), now), "aheadOfClock: any kind's edit time, none is never ahead");

  // Property: the label says "no edit time" exactly when the suggestion treats the copy as having
  // none, over every pairing of the kinds of stamp a record can carry.
  const kinds: Record<string, Record<string, unknown>> = {
    none: {},
    created: { createdAt: iso(a) },
    junk: { updatedAt: "junk" },
    empty: { editedAt: "" },
    epoch: { editedAt: iso(0) },
    early: { updatedAt: iso(a) },
    late: { editedAt: iso(b) },
    far: { updatedAt: "2099-01-01T00:00:00.000Z" },
  };
  let pairs = 0;
  for (const [ka, fa] of Object.entries(kinds)) {
    for (const [kb, fb] of Object.entries(kinds)) {
      const mine = rec(fa);
      const theirs = rec(fb);
      const s = suggestFor(mine, theirs);
      const l = editedLabels(mine, theirs, now);
      const noneMine = l.mine === "No edit time recorded";
      const noneTheirs = l.theirs === "No edit time recorded";
      if (s.suggestionFromOneTimestamp !== (noneMine !== noneTheirs)) ok(false, `one-stamp flag and labels disagree for ${ka} / ${kb}`);
      if (s.suggestionFromOneTimestamp && (s.suggestion === "mine") !== noneTheirs) ok(false, `the suggested copy is not the labelled one for ${ka} / ${kb}`);
      pairs++;
    }
  }
  eq(pairs, 64, "labels and the suggestion agree over 64 pairings of stamps");

  // Two different times in the same minute are shown to the second, so the newer can be seen.
  const s1 = Date.UTC(2026, 11, 12, 13, 15, 5);
  const s2 = Date.UTC(2026, 11, 12, 13, 15, 40);
  const close = editedLabels(rec({ updatedAt: iso(s1) }), rec({ updatedAt: iso(s2) }), now);
  ok(close.mine !== close.theirs, "same minute, different seconds: the two labels differ");
  ok(/[:.]05(\D|$)/.test(close.mine) && /[:.]40(\D|$)/.test(close.theirs), `with the seconds shown (${close.mine} / ${close.theirs})`);
  ok(hasLocalParts(close.mine, s1) && hasLocalParts(close.theirs, s2), "in the local zone");
  ok(/\+0?5[:.]45/.test(close.mine) && /\+0?5[:.]45/.test(close.theirs), `with the zone named (${close.mine})`);
  const edge = editedLabels(rec({ updatedAt: iso(now + 24 * 3600 * 1000) }), rec({ updatedAt: iso(now + 24 * 3600 * 1000 + 20_000) }), now);
  ok(edge.mine.replace(/ \(later.*$/, "") !== edge.theirs.replace(/ \(later.*$/, ""), "a pair either side of the clock note still shows the seconds");
  const apart = editedLabels(rec({ updatedAt: iso(a) }), rec({ updatedAt: iso(b) }), now);
  eq(apart.mine, editedLabel(rec({ updatedAt: iso(a) }), { now }), "different minutes: the plain label, no seconds");
  const same = editedLabels(rec({ updatedAt: iso(s1) }), rec({ updatedAt: iso(s1) }), now);
  eq(same.mine, same.theirs, "the same time on both: the same label");
  eq(same.mine, editedLabel(rec({ updatedAt: iso(s1) }), { now }), "...without the seconds");
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
}

section("[merge] UX G: the review screen counts in words, not symbols");
{
  const n = (k: number) => Array.from({ length: k }, (_, i) => i);
  eq(sectionCounts({ added: n(2), modified: n(1), removed: n(3) }), "2 new, 1 changed, 3 removed", "all three, in that order");
  eq(sectionCounts({ added: [], modified: n(2), removed: [] }), "2 changed", "empty kinds are left out");
  eq(rowsBackText(1).join(" "), "1 record it adds was deleted before, or is the same entry as one that was. Another device still has it, or added it again (marked “deleted before” in the list below). Loading this snapshot brings it back. To keep it out, delete it again afterwards.", "one record that was deleted before a change of folder (BUG-70)");
  eq(rowsBackText(1200, "Merge").join(" "), "1,200 records it adds were deleted before, or are the same entries as ones that were. Another device still has them, or added them again (marked “deleted before” in the list below). Loading this snapshot brings them back, and so does “Merge” if you change nothing there. To keep any of them out, delete it again afterwards.", "several, and the merge keeps them too");
  eq(sectionCounts({ added: n(1), modified: [], removed: n(1) }), "1 new, 1 removed", "with the gap closed");
  eq(sectionCounts({ added: [], modified: [], removed: [] }), "no changes", "nothing at all");
  ok(!/[+~\u2212\u2013\u2014]/.test(sectionCounts({ added: n(1), modified: n(1), removed: n(1) })), "no plus, tilde, minus or dash");

  // The saved time under the title: only a time written exactly as the app writes it, and not one
  // far past this device's clock. Junk the browser would read as a date in 2001 shows nothing.
  const now = Date.UTC(2026, 11, 18, 9, 0);
  const good = "2026-12-12T13:15:00.000Z";
  const shown = savedAtText(good, now);
  ok(shown !== undefined && shown.includes("2026") && /\b12\b/.test(shown), `an ISO time from the app is shown (${shown})`);
  for (const junk of ["Snapshot 7", "device-2 12", "42", "1", "99999", "", "2026-12-12", "2026-12-12T13:15:00", "2026-12-12T13:15:00Z"]) {
    eq(savedAtText(junk, now), undefined, `"${junk}" shows nothing`);
  }
  eq(savedAtText(undefined, now), undefined, "absent shows nothing");
  eq(savedAtText(1765545300000, now), undefined, "a number is not the app's format");
  eq(savedAtText(new Date(now + 25 * 3600 * 1000).toISOString(), now), undefined, "more than a day ahead of this clock shows nothing");
  ok(savedAtText(new Date(now + 23 * 3600 * 1000).toISOString(), now) !== undefined, "under a day ahead is shown");

  // Dates in the app's style and the device's own day. The stored deletion time is UTC: its first
  // ten characters are the wrong day for anyone far enough east or west of it.
  const zoneBefore = process.env.TZ;
  const late = [{ at: "2026-12-01T10:00:00.000Z" }, { at: "2026-12-18T23:30:00.000Z" }, { at: "2026-12-05T00:00:00.000Z" }];
  process.env.TZ = "Asia/Kolkata";
  ok(/\b19\b/.test(latestDeletionDay(late)) && /Dec/.test(latestDeletionDay(late)), `east of UTC it is already the 19th (${latestDeletionDay(late)})`);
  process.env.TZ = "America/Los_Angeles";
  ok(/\b18\b/.test(latestDeletionDay(late)), `west of UTC it is still the 18th (${latestDeletionDay(late)})`);
  const early = [{ at: "2026-12-18T00:30:00.000Z" }];
  ok(/\b17\b/.test(latestDeletionDay(early)), `and early on the 18th UTC it is the 17th there (${latestDeletionDay(early)})`);
  // A record's own date is a calendar day with no zone: the same day everywhere.
  const none = (() => undefined) as unknown as Parameters<typeof makeNameResolver>[0];
  const named = describe("transactions", { id: "t", date: "2026-06-06", amount: 5, type: "expense" } as unknown as Keyed, {
    record: none,
    name: makeNameResolver(none),
  });
  ok(/\b6\b/.test(named) && /Jun/.test(named) && !/2026-06-06/.test(named), `a record's date in the app's style, on its own day (${named})`);
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
}

section("[merge] UX D: the bar under the merge dialog counts the choices so far");
{
  const say = (...a: [number, number, number, number]): string => choicesSoFar(...a).join(" | ");
  eq(
    say(5, 4, 6, 2),
    "Differences: 4 from the other device, 1 from this one. | Deleted records: 2 to delete, 4 to keep.",
    "both kinds, one line each, each naming its list",
  );
  eq(say(3, 0, 0, 0), "Differences: 0 from the other device, 3 from this one.", "only differences");
  eq(say(0, 0, 2, 2), "Deleted records: 2 to delete, 0 to keep.", "only deletions");
  eq(choicesSoFar(0, 0, 0, 0).length, 0, "nothing to choose: nothing said");
  ok(/3[,.\u00a0\u202f]?006 to delete/.test(say(0, 0, 3006, 3006)), `large counts grouped the reader's way (${say(0, 0, 3006, 3006)})`);
}

section("[merge] UX H: the ⓘ help names only buttons and labels its screens have");
{
  // The help is read in place of the screen it explains, so a button it names that the screen no
  // longer has sends the reader looking for nothing. Each name is checked in the help and in the
  // source of the screen that shows it.
  const source = (file: string): string => readFileSync(new URL(`../src/features/portfolio/ui/${file}`, import.meta.url), "utf8");
  const named: Array<[keyof typeof SYNC_HELP, string, string[]]> = [
    ["card", "Settings.tsx", ["Sync now", "Pull latest", "Reconnect Google"]],
    ["status", "sync-readings.ts", ["Synced", "Not sent yet", "Not checked yet", "Behind", "Syncing", "Offline", "Not connected", "Check failed", "Sync error", "Locked", "No password", "Local only"]],
    ["status", "Settings.tsx", ["Reconnect Google", "Pull latest"]],
    ["load", "DiffModal.tsx", ["Not now", "Merge"]],
    ["restore", "DiffModal.tsx", ["Not now"]],
    ["merge", "MergeModal.tsx", ["Merge", "Cancel"]],
    ["deleted", "MergeModal.tsx", ["Delete it", "Keep it", "Delete these", "Keep these", "Delete all", "Keep all"]],
    ["differ", "MergeModal.tsx", ["This device", "Other device", "All mine", "All theirs"]],
    ["effect", "MergeModal.tsx", ["Show", "Merge"]],
  ];
  // On the screen means shown: as a control's text (after a >) or as the start of a string the
  // screen shows, not in a comment or the middle of a message.
  const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const shownIn = (text: string, l: string): boolean =>
    new RegExp(`(>\\s*|["'\`])${l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text);
  const missing: string[] = [];
  for (const [help, file, labels] of named) {
    const text = code(source(file));
    for (const l of labels) {
      if (!SYNC_HELP[help].includes(l)) missing.push(`${help} help lacks "${l}"`);
      if (!shownIn(text, l)) missing.push(`${file} shows no "${l}"`);
    }
  }
  eq(missing.join("; "), "", "every name in the help is on its screen");
  eq(AHEAD_OF_CLOCK_MS, 24 * 60 * 60 * 1000, "the help's 'more than a day ahead' is the flag's own limit");
  ok(/A few seconds after something changes/.test(SYNC_HELP.card) && SYNC.AUTOSAVE_DEBOUNCE_MS <= 10_000, `"a few seconds" is the saving delay (${SYNC.AUTOSAVE_DEBOUNCE_MS} ms)`);
  ok(/a day ahead/.test(SYNC_HELP.differ), "(and the help says a day)");
  ok(/after 10 minutes or more away/.test(SYNC_HELP.card) && SYNC.RETURN_LOOK_AFTER_MS === 10 * 60 * 1000, "the help's 10 minutes is the look on return's own wait");
  ok(/if it downloads within 8 seconds/.test(SYNC_HELP.card) && STARTUP_LOOK_MS === 8000, "the help's 8 seconds is the look's own time limit");
  ok(/when you come back to it, through the notice and its Review now/.test(SYNC_HELP.card), "the help says a return offers a review through the notice, not straight away");
  const dashes = Object.entries(SYNC_HELP).filter(([, t]) => /[\u2013\u2014]/.test(t)).map(([k]) => k);
  eq(dashes.join(","), "", "no dash used as punctuation in the help");
  // The bubble sits inside whatever wraps the ⓘ. A heading that keeps its last word and the ⓘ on
  // one line (whitespace-nowrap) put all of the help on one line too, cut off at the bubble's edge.
  const tip = readFileSync(new URL("../src/components/retirement/ui.tsx", import.meta.url), "utf8").match(/role="tooltip"[\s\S]*?className="([^"]*)"/)?.[1] ?? "";
  ok(/\bwhitespace-normal\b/.test(tip), "the help bubble wraps its own text, whatever it sits in");
}

section("[merge] I-1, BUG-81: the pull review holds card auto-pay from before its starting point until its dialogs close");
{
  // Auto-pay waits for the first look at the folder; when that look asks for a review, a payment
  // written after the review's starting point makes its first Load or Merge fail as a change made
  // while reviewing (BUG-80), and one worked out from this device's card settings may be one the
  // other device turned off or moved (BUG-81). See the two-devices tests.
  const settings = readFileSync(new URL("../src/features/portfolio/ui/Settings.tsx", import.meta.url), "utf8");
  const body = settings.slice(settings.indexOf("const openPullReview"), settings.indexOf("const remote = await sync.checkRemote()"));
  const hold = body.indexOf("const attempt = reviewHold.begin();");
  const drain = body.indexOf("await store.reloadIfChangedElsewhere()");
  const start = body.indexOf("store.getState()");
  ok(hold > 0 && start > hold, "the review holds auto-pay before it reads its starting point");
  ok(drain > hold && start > drain, "and lets a write already on its way land before it, not under it");
  ok(!body.includes("reconcileAutopay("), "and records nothing before it: the payment comes after the review, from the settings the device then holds");
  const whole = settings.slice(settings.indexOf("const openPullReview"), settings.indexOf("// Built once per staged snapshot"));
  ok(/setPending\(\{[\s\S]*\}\);\s*attempt\.opened\(\);\s*\} finally \{\s*attempt\.done\(\);/.test(whole), "the attempt hands its hold to the review once its dialog is open, and lets go however else it ends");
  ok(/onCancel=\{\(\) => \{\s*setPending\(null\);\s*reviewHold\.end\(\);/.test(settings), "Not now ends the review");
  ok(settings.includes('void run("apply", () => p.apply().finally(() => reviewHold.end()));'), "so does Load, loaded or refused");
  ok(/void run\("merge-preview", \(\) =>\s*p\.merge!\(\)\.catch\(\(e: unknown\) => \{\s*reviewHold\.end\(\);/.test(settings), "and a merge dialog that can't open");
  ok(/setMergePlan\(p\);\s*\/\/ Closed: after the merge, or on Cancel\. The review is over\.\s*if \(!p\) reviewHold\.end\(\);/.test(settings), "closing the merge dialog, after Merge or on Cancel, ends it");
  const toMerge = whole.slice(whole.indexOf("merge: async () => {"), whole.indexOf("attempt.opened();"));
  ok(toMerge.includes("setMergePlan(plan);") && !toMerge.includes("reviewHold.end"), "going on from the list to the merge dialog is the same review: nothing lets go in between");
  ok(/setMergePlan\(null\);\s*setPending\(\{/.test(whole), "a review that opens closes one still open, whole, so one review keeps one hold");
  ok(/reviewHold\.shown\(\);\s*return \(\) => reviewHold\.dispose\(\);/.test(settings), "and leaving the screen does");
  ok(!/reviewHold\.end\(\)/.test(settings.slice(settings.indexOf("const reconnect = ()"), settings.indexOf("return (", settings.indexOf("const reconnect = ()")))), "Reconnect's own step ending doesn't (it used to, while the review it asked for was still loading)");
  const provider = readFileSync(new URL("../src/features/portfolio/state/PortfolioProvider.tsx", import.meta.url), "utf8");
  ok(provider.includes("const held = useSyncStatus().autopayHeld === true;"), "auto-pay reads the hold");
  ok(/const ready = state\.ready && looked && !held;/.test(provider), "and doesn't run while held");
  ok(/if \(sync\.getStatus\(\)\.autopayHeld !== true\) void store\.reconcileAutopay\(/.test(provider), "and checks again when its short wait is over, in case a review opened during it");
  const controller = readFileSync(new URL("../src/features/portfolio/state/sync-controller.ts", import.meta.url), "utf8");
  ok(controller.includes("const REVIEW_HOLD_MS = 60_000;"), "a look's hold no review takes over lasts a minute, as the docs say");
  ok(
    /mergeResult\(preview\.plan, choices, deletionChoices, \{\s*asOf: opts\.asOf \?\? todayIso\(\),\s*fx: held\.fx,\s*fxAt: makeFxAt\(held\.fxRates, held\.fx\.base, held\.fx\),\s*stamp: \{ updatedAt: new Date\(\)\.toISOString\(\), author: held\.settings\.author \},\s*\}\)/.test(controller),
    "a merge works due payments out as of today, with this device's exchange rates, stamped as this device's edit now (through mergeResult, which the merge screen's figures use too)",
  );
}

section("[merge] BUG-81: a Merge that records a due card payment says so, and the tab that reloads another tab's merge recounts");
{
  const settings = readFileSync(new URL("../src/features/portfolio/ui/Settings.tsx", import.meta.url), "utf8");
  ok(
    /\{ publishable, undoable, paymentsRecorded, recurringRecorded, correctionsConverted: converted \} = await sync\.commitMerge\(/.test(settings),
    "the Merge reads how many card payments it recorded",
  );
  ok(
    /mergedCount\(m\.plan, deletionChoices, choices\) \+ paymentsRecorded \+ recurringRecorded\} items now/.test(settings),
    "they are in the total the success message gives",
  );
  ok(/paymentsRecorded > 0\s*\? ` It also recorded \$\{paymentsRecorded === 1 \? "1 card payment"/.test(settings), "and it says so");
  const controllerSource = readFileSync(new URL("../src/features/portfolio/state/sync-controller.ts", import.meta.url), "utf8");
  const recountBody = controllerSource.slice(controllerSource.indexOf("  recount(): Promise<void> {"), controllerSource.indexOf("  /** The most recent folder listing we have seen"));
  ok(recountBody.length > 0 && !recountBody.includes("problem") && !recountBody.includes("observed("), "the recount touches no notice and is no look");
  ok(/this\.set\(\{ lastCheck: \{ at: standing\.at, behind \} \}\)/.test(recountBody), "it publishes only the number, at the time of the look it recounts");
  const provider = readFileSync(new URL("../src/features/portfolio/state/PortfolioProvider.tsx", import.meta.url), "utf8");
  ok(
    /void sync\.lookedAtAgain\(\)/.test(provider) && /Promise\.all\(\[this\.loadUndo\(\), this\.recount\(\)\]\)/.test(controllerSource),
    "a tab that reloads another tab's write recounts what is waiting in the folder",
  );
}

section("[merge] BUG-81: the review's hold on auto-pay is let go exactly when the review is over (ReviewHold)");
{
  let out = 0;
  const take = (): (() => void) => {
    out++;
    let gone = false;
    return () => {
      if (!gone) {
        gone = true;
        out--;
      }
    };
  };
  const h = new ReviewHold(take);
  const a = h.begin();
  eq(out, 1, "an attempt to open the review holds at once, before it reads anything");
  a.done();
  eq(out, 0, "an attempt that opens nothing lets go");
  const b = h.begin();
  b.opened();
  b.done();
  eq(out, 1, "one that opens the review hands its hold to it: its own end afterwards lets nothing go");
  h.end();
  eq(out, 0, "the review over, the hold goes");
  h.end();
  eq(out, 0, "ending twice does nothing");

  // Reconnect asks for the review and its own step ends while the review is still loading: nothing
  // but the attempt and the review let go.
  const c = h.begin();
  eq(out, 1, "(a review asked for by Reconnect, still loading)");
  c.opened();
  eq(out, 1, "it opens still holding");

  const d = h.begin();
  eq(out, 2, "a second attempt while a review is open holds too");
  d.done();
  eq(out, 1, "and when it opens nothing, the open review keeps its hold");
  const e = h.begin();
  e.opened();
  eq(out, 1, "a review that replaces the open one lets go of the old one's hold");
  h.end();
  const first = h.begin();
  const second = h.begin();
  second.opened();
  first.done();
  eq(out, 1, "an earlier attempt that fails after a later one opened leaves the open review's hold");
  h.dispose();
  eq(out, 0, "leaving the screen lets go");
  const late = h.begin();
  late.opened();
  eq(out, 0, "a review that opens after the screen went has nowhere to be shown, so it lets go at once");
  h.shown();
  const again = h.begin();
  again.opened();
  eq(out, 1, "shown again, the screen's review holds as before");
  h.end();
  eq(out, 0, "(and lets go)");

  // A hold taken over from a look is handed back, not let go, by an attempt that opens nothing.
  const log: string[] = [];
  const lookTake = (): AutopayHold => {
    const hold: AutopayHold = () => log.push("let go");
    hold.handBack = () => log.push("handed back");
    return hold;
  };
  const lh = new ReviewHold(lookTake);
  lh.begin().done();
  eq(log.join(), "handed back", "an attempt that opens nothing hands the look's hold back rather than let it go");
  const shownOne = lh.begin();
  shownOne.opened();
  shownOne.done();
  lh.end();
  eq(log.join(), "handed back,let go", "one that opens the review lets go when the review ends");
  lh.dispose();
  lh.begin().opened();
  eq(log.join(), "handed back,let go,handed back", "one that opens after the screen went hands it back too: nothing was shown");
}

section("[store] exportWithFingerprint captures data and its version stamp atomically");
{
  // Taken separately, a write between the two is missing from the plan AND invisible to the
  // commit-time check — so committing the plan deletes it silently. This is the guard.
  const store = await deviceWith([tx("a")], 5);
  const first = await store.exportWithFingerprint();
  eq((first.doc.data.transactions ?? []).length, 1, "the snapshot holds the row");
  // A write now must change the fingerprint, so a plan built from `first` can no longer commit.
  await store.saveTransaction(tx("b"));
  const second = await store.exportWithFingerprint();
  ok(
    second.fingerprint.localVersion !== first.fingerprint.localVersion,
    "a write moves the persisted fingerprint",
  );
  let threw = false;
  try {
    await store.applyDocument(first.doc, { dirty: true, expect: first.fingerprint });
  } catch {
    threw = true;
  }
  ok(threw, "applying the stale snapshot is refused by compare-and-apply");
  ok(store.getState().transactions.some((t) => t.id === "b"), "…and the newer row survives");
}

section("[merge/controller] a superseded snapshot from the same device does not block publishing");
{
  // Snapshots are FULL documents: a device that pushed v4 then v5 has everything from v4 inside
  // v5. Counting the stale v4 as unmerged made the merge permanently unpublishable, with the
  // destructive replace as the only escape.
  const store = await deviceWith([tx("local-1")], 3);
  const controller = new SyncController(store);
  // Two files from ONE other device, plus our own older file.
  const files = [
    { id: "f1", name: "a", version: 4, author: "me", deviceId: "phone", savedAt: "2026-01-01T00:00:00Z", schemaVersion: SCHEMA.version },
    { id: "f2", name: "b", version: 5, author: "me", deviceId: "phone", savedAt: "2026-01-02T00:00:00Z", schemaVersion: SCHEMA.version },
  ];
  // Minimal engine stand-in: previewMerge only needs list() + getSessionFileId().
  builtForItsFolder(controller);
  (controller as unknown as { engine: unknown }).engine = {
    list: async () => files,
    getSessionFileId: () => null,
  };
  const remoteDoc: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 5,
    data: { transactions: [tx("phone-1")] } as never,
  };
  const preview = await controller.previewMerge(remoteDoc, "f2");
  eq(preview.outstandingOthers, 0, "the device's older snapshot is subsumed by its newest, not outstanding");
  eq(preview.seenRemoteVersion, 5, "so the merged version IS acknowledged");
  eq(preview.ackBlocked, null, "…with no blocking reason");
  await controller.commitMerge(preview, {});
  const after = store.getState();
  eq(after.settings.lastSyncedVersion, 5, "the watermark advances, so the push guard stops refusing");
  ok(after.dirty, "…and the merge is still publishable");
  eq(after.transactions.map((t) => t.id).sort().join(","), "local-1,phone-1", "both devices' rows survive");
}

section("[merge/controller] a genuinely unmerged OTHER device keeps the guard armed, and says why");
{
  const store = await deviceWith([tx("local-1")], 3);
  const controller = new SyncController(store);
  const files = [
    { id: "f2", name: "b", version: 5, author: "me", deviceId: "phone", savedAt: "2026-01-02T00:00:00Z", schemaVersion: SCHEMA.version },
    { id: "f3", name: "c", version: 6, author: "me", deviceId: "tablet", savedAt: "2026-01-03T00:00:00Z", schemaVersion: SCHEMA.version },
  ];
  builtForItsFolder(controller);
  (controller as unknown as { engine: unknown }).engine = {
    list: async () => files,
    getSessionFileId: () => null,
  };
  const preview = await controller.previewMerge(
    { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("phone-1")] } as never },
    "f2",
  );
  eq(preview.outstandingOthers, 1, "the tablet's newer snapshot is still outstanding");
  eq(preview.seenRemoteVersion, null, "so nothing is acknowledged — its rows would be superseded");
  eq(preview.ackBlocked, "outstanding", "…and the reason is reported as 'outstanding', not a listing failure");
}

section("[merge/labels] the SHARED owner sentinel is named, not reported missing");
{
  const records = new Map<string, Keyed[]>([
    ["people", [{ id: "p1", name: "Ravi" } as unknown as Keyed]],
    ["accounts", [{ id: "A1", name: "IBKR", currency: "USD", personId: "shared" } as unknown as Keyed]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const name = makeNameResolver(record);
  const ctx = { record, name };
  // "shared" is a VALUE, not a people row. Rendering "(no longer exists)" was false and pushed
  // the user to adopt the other side, silently re-owning a shared item.
  eq(name("people", "shared"), "Shared", "the shared sentinel resolves to 'Shared'");
  eq(showValue("personId", "shared", {} as Keyed, ctx), "Shared", "…and renders as 'Shared' in a conflict card");
  // "Pay it into this account at maturity": off when missing, and on for a deposit with no amount.
  eq(showValue("autoPayout", undefined, {} as Keyed, ctx), "off", "the at-maturity switch off reads 'off'");
  eq(showValue("autoPayout", {}, {} as Keyed, ctx), "on", "on for a deposit reads 'on', not 'none'");
  const pays = showValue("autoPayout", { amount: 10000 }, { id: "h", currency: "USD" } as unknown as Keyed, ctx);
  ok(pays.startsWith("on, pays ") && pays.includes("10,000"), `on for a bond names what it pays (${pays})`);
  eq(humanField("autoPayout"), "pay out at maturity", "and the field has a plain name");
  eq(showValue("personId", "p1", {} as Keyed, ctx), "Ravi", "a real person still resolves to their name");
  eq(showValue("personId", "gone", {} as Keyed, ctx), "(no longer exists)", "a genuinely missing person still says so");
}

section("[merge/labels] a split's people and a foreign payment read as names and money, not ids");
{
  const records = new Map<string, Keyed[]>([
    ["people", [{ id: "p1", name: "Ravi" } as unknown as Keyed, { id: "p2", name: "Asha" } as unknown as Keyed]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const ctx = { record, name: makeNameResolver(record) };
  eq(showValue("sharedWith", ["p2", "p1"], {} as Keyed, ctx), "Asha, Ravi", "split members render as names");
  eq(showValue("sharedWith", ["p2", "gone"], {} as Keyed, ctx), "Asha, (no longer exists)", "a missing member says so");
  eq(showValue("sharedWith", undefined, {} as Keyed, ctx), "not split", "absent reads as not split, never as 'nobody'");
  const paid = showValue("originalAmount", 150, { id: "t", currency: "USD", originalCurrency: "AED" } as unknown as Keyed, ctx);
  ok(paid.includes("150") && paid.includes("AED") && !paid.includes("$"), `the paid amount is in the PAID currency (${paid})`);
  eq(humanField("sharedWith"), "split between", "field name for the dialog");
  eq(humanField("originalAmount"), "amount paid", "…and the paid amount");
}

section("[merge/labels] same-named accounts stay distinguishable (owner + currency)");
{
  const records = new Map<string, Keyed[]>([
    ["people", [
      { id: "p1", name: "Ravi" } as unknown as Keyed,
      { id: "p2", name: "Meera" } as unknown as Keyed,
    ]],
    ["accounts", [
      { id: "A1", name: "IBKR", currency: "USD", personId: "p1" } as unknown as Keyed,
      { id: "A2", name: "IBKR", currency: "USD", personId: "p2" } as unknown as Keyed,
    ]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const ctx = { record, name: makeNameResolver(record) };
  const a = showValue("accountId", "A1", {} as Keyed, ctx);
  const b = showValue("accountId", "A2", {} as Keyed, ctx);
  ok(a !== b, `two same-named accounts render differently (${a} vs ${b})`);
  ok(a.includes("Ravi") && b.includes("Meera"), "…by naming the owner, as the app does everywhere else");
}

section("[merge/labels] a category shows its parent, and a transfer's received amount uses the DESTINATION currency");
{
  const records = new Map<string, Keyed[]>([
    ["categories", [
      { id: "food", name: "Food" } as unknown as Keyed,
      { id: "dining", name: "Dining", parentId: "food" } as unknown as Keyed,
    ]],
    ["accounts", [{ id: "usd", name: "Schwab", currency: "USD", personId: "p1" } as unknown as Keyed]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const ctx = { record, name: makeNameResolver(record) };
  eq(showValue("categoryId", "dining", {} as Keyed, ctx), "Food › Dining", "a subcategory shows its parent path");
  // transferToAmount is in the DESTINATION account's currency — formatting it with the source's
  // states a false amount (₹600 for a US$600 credit).
  const transfer = { id: "t", currency: "INR", transferToAccountId: "usd" } as unknown as Keyed;
  const shown = showValue("transferToAmount", 600, transfer, ctx);
  ok(shown.includes("600") && !shown.includes("₹"), `received amount uses the destination currency (${shown})`);
}

section("[merge/labels] nested settings render as words, with one-sided keys still shown");
{
  const record = (): Keyed | undefined => undefined;
  const ctx = { record, name: makeNameResolver(record) };
  const mine = { ratePct: 7.1, compounding: "quarterly", maturityDate: "2027-03-31" };
  const theirs = { ratePct: 7.5, compounding: "quarterly" };
  const shownMine = showValue("fd", mine, {} as Keyed, ctx, theirs);
  ok(!shownMine.includes("{"), "no raw JSON reaches the user");
  ok(shownMine.includes("rate pct 7.1"), "values render as words");
  // A sub-field only one side has must not silently vanish from the comparison.
  const shownTheirs = showValue("autopay", { statementDay: 10 }, {} as Keyed, ctx, { statementDay: 10, dueNextMonth: true });
  ok(shownTheirs.includes("due next month no"), `a one-sided boolean shows as "no" rather than disappearing (${shownTheirs})`);
}

// ---------------------------------------------------------------------------
// Round-4 findings. Each of these was a CONFIRMED defect, so each keeps a test.
// ---------------------------------------------------------------------------

section("[store] a SECOND TAB's write is detected — the version is monotonic per DATABASE");
{
  // The blocker: `commit` derived the next version from its OWN in-memory state, so a tab K
  // versions behind wrote values that walked back up to the number a merge had recorded, and
  // the K-th write REPRODUCED it. The compare-and-apply then passed and the merge's
  // full-replace write deleted that tab's rows silently. Nothing in the app propagates writes
  // between tabs, so the database is the only shared truth.
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  await tab1.savePerson({ id: "p1", name: "Ravi" });
  await tab1.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  await tab1.saveTransaction(tx("local-1"));
  const tab2 = await createPortfolioStore(adapter); // second tab: same DB, its own state
  for (let i = 0; i < 4; i++) await tab1.saveTransaction(tx(`t1-${i}`)); // tab2 is now 4 behind

  const captured = await tab1.exportWithFingerprint();
  // Every subsequent tab2 write must move the PERSISTED fingerprint — not one of them may
  // reproduce the captured pair.
  for (let i = 0; i < 6; i++) {
    await tab2.saveTransaction(tx(`t2-${i}`));
    const live = await tab1.versionFingerprint();
    ok(
      live.localVersion !== captured.fingerprint.localVersion ||
        live.lastSyncedVersion !== captured.fingerprint.lastSyncedVersion,
      `after the second tab's write #${i + 1} the fingerprint still differs from the captured one`,
    );
  }
  let refused = false;
  try {
    await tab1.applyDocument(captured.doc, { dirty: true, expect: captured.fingerprint });
  } catch {
    refused = true;
  }
  ok(refused, "committing the plan captured before those writes is refused");
  const survived = await adapter.exportAll();
  const rows = (survived.transactions ?? []).map((r) => r.id);
  for (let i = 0; i < 6; i++) ok(rows.includes(`t2-${i}`), `the second tab's row t2-${i} survives`);
}

section("[merge] unincorporatedFiles: which snapshots may still hold data we've never read");
{
  const f = (id: string, version: number, deviceId: string) => ({ id, name: id, version, deviceId, author: "me", savedAt: "2026-01-01T00:00:00Z", schemaVersion: SCHEMA.version });
  const none = new Set<string>();
  const own = { deviceId: "mine", version: 99 }; // this database is well past every file below

  // At the watermark is NOT a free pass — a concurrent push from another device sits at exactly
  // that number (see the collision section below). Only our own file, or a recorded key, clears it.
  eq(unincorporatedFiles([f("a", 4, "d1")], 4, none, own).length, 1, "another device's file AT the watermark is still a hazard");
  eq(unincorporatedFiles([f("a", 4, "mine")], 4, none, own).length, 0, "…but our own file there is not");
  eq(unincorporatedFiles([f("a", 3, "d1")], 4, none, own).length, 0, "a strictly older file is superseded");
  eq(unincorporatedFiles([f("a", 5, "d1")], 4, none).length, 1, "one above it is not incorporated");
  // Full documents: a device's newer snapshot contains everything its older one did.
  eq(
    unincorporatedFiles([f("a", 4, "d1"), f("b", 5, "d1")], 3, new Set([snapshotKey({ id: "b", version: 5 })])).length,
    0,
    "merging a device's newest subsumes its own superseded file",
  );
  // …but NOT another device's file at a lower version.
  const twoDevices = unincorporatedFiles(
    [f("a", 4, "d1"), f("b", 5, "d2")], 3, new Set([snapshotKey({ id: "b", version: 5 })]),
  );
  eq(twoDevices.map((x) => x.id).join(","), "a", "another device's older file is NOT subsumed — versions are only per-device monotonic");
  // A tie inside one device must not let a seen file swallow an unseen sibling.
  const tie = unincorporatedFiles(
    [f("a", 5, "d1"), f("b", 5, "d1")], 3, new Set([snapshotKey({ id: "b", version: 5 })]),
  );
  eq(tie.map((x) => x.id).join(","), "a", "at equal versions the unseen file stays outstanding");
  // Keyed by FILE, so a sibling's same-numbered version is never mistaken for the one we read.
  eq(
    unincorporatedFiles([f("a", 5, "d1")], 3, new Set([snapshotKey({ id: "other", version: 5 })])).length,
    1,
    "'seen v5' from a different file does not cover this v5",
  );
}

section("[merge] our own id excuses only what we wrote since joining this folder");
{
  // A device leaves a folder at version 6, loads another folder's data, and comes back: it joins
  // again at version 9. The file it wrote here at 6 carries its id, but the data it holds now does
  // not descend from it, so that file is read like a stranger's.
  const f = (id: string, version: number, deviceId: string) => ({ id, name: id, version, deviceId, author: "me", savedAt: "2026-01-01T00:00:00Z", schemaVersion: SCHEMA.version });
  const none = new Set<string>();
  const back = { deviceId: "mine", since: 9, version: 12 };
  eq(unincorporatedFiles([f("before", 6, "mine")], 0, none, back).map((x) => x.id).join(","), "before", "what we wrote here before leaving is a hazard again");
  eq(unincorporatedFiles([f("edge", 8, "mine")], 0, none, back).length, 1, "…right up to the version just below the one we came back at");
  eq(unincorporatedFiles([f("first", 9, "mine")], 0, none, back).length, 0, "the first file of this stay is ours");
  eq(unincorporatedFiles([f("later", 12, "mine")], 0, none, back).length, 0, "…and so is everything up to the version we have reached");
  eq(unincorporatedFiles([f("twin", 13, "mine")], 0, none, back).length, 1, "beyond it is still a cloned profile");
  eq(unincorporatedFiles([f("before", 6, "mine")], 0, new Set(["before@6"]), back).length, 0, "once that earlier file has been reviewed, it is cleared like any other");
  // Our newest file there is from this stay: the earlier one is then an older file of the same
  // device, and a device's newer full snapshot is the one to judge.
  eq(unincorporatedFiles([f("before", 6, "mine"), f("later", 10, "mine")], 0, none, back).length, 0, "with a file of this stay above it, the earlier one is superseded by it");
  eq(unincorporatedFiles([f("before", 6, "mine")], 0, none, { deviceId: "mine", version: 12 }).length, 0, "a device that never left (no 'since') keeps the plain rule");
  eq(unincorporatedFiles([f("before", 6, "mine")], 0, none, { deviceId: "mine", since: 0, version: 12 }).length, 0, "…and so does one whose only stay began at nothing");

  const ctx = (since?: number) => ({ own: { deviceId: "mine", since, version: 12 }, seen: new Set(["read-it@6"]) });
  eq(baselineClaim({ id: "before", version: 6, deviceId: "mine" }, ctx(9)), "must-read", "a new baseline may not claim our file from an earlier stay unread");
  eq(baselineClaim({ id: "first", version: 9, deviceId: "mine" }, ctx(9)), "own", "…but may claim one from this stay");
  eq(baselineClaim({ id: "read-it", version: 6, deviceId: "mine" }, ctx(9)), "seen", "…and an earlier one it has read since");
  eq(baselineClaim({ id: "before", version: 6, deviceId: "mine" }, ctx()), "own", "with no earlier stay, our file is ours");
}

section("[store] pruneSeen keeps the seen-log small and truthful");
{
  eq(pruneSeen(["f1@3", "f2@5"], 4).join(","), "f2@5", "entries strictly below the watermark are subsumed and dropped");
  eq(pruneSeen(["f1@4"], 3, "f2@5").join(","), "f1@4,f2@5", "the newly merged file is added");
  eq(pruneSeen(undefined, 0, "f1@1").join(","), "f1@1", "works from empty");
  eq(pruneSeen(["f1@2", "f1@2"], 1, "f1@2").join(","), "f1@2", "no duplicates");
  const many = Array.from({ length: 300 }, (_, i) => `f${i}@${i + 10}`);
  eq(pruneSeen(many, 0).length, 200, "capped, so a long-lived device can't grow it without bound");
  // The cap alone re-created the old deadlock (past it, the oldest acknowledgement was dropped and
  // the guard could never clear), so the real bound is the FOLDER's contents.
  eq(
    pruneSeen(["gone@5", "here@6"], 0, undefined, new Set(["here@6"])).join(","),
    "here@6",
    "keys for files the folder no longer holds are dropped",
  );
  eq(
    pruneSeen(["here@6"], 0, "fresh@7", new Set(["here@6"])).join(","),
    "here@6,fresh@7",
    "…while a key recorded right now survives a stale listing",
  );
  eq(pruneSeen(undefined, 0, ["a@1", "b@2"]).join(","), "a@1,b@2", "several keys can be recorded at once (a baseline)");
}

section("[merge/controller] THREE devices converge: successive merges add up to publishable");
{
  // The HIGH: with A@4 and B@5 both above our watermark, merging the folder max could never
  // move a scalar watermark past A@4 — the merge was unpublishable FOREVER and the only exit
  // was the destructive replace. Snapshot versions are monotonic per device, not globally.
  const store = await deviceWith([tx("local-1")], 3);
  const controller = new SyncController(store);
  const meta = (id: string, version: number, deviceId: string) => ({ id, name: id, version, deviceId, author: "me", savedAt: `2026-01-0${version}T00:00:00Z`, schemaVersion: SCHEMA.version });
  const files = [meta("fileA", 4, "phone"), meta("fileB", 5, "tablet")];
  const docs: Record<string, SnapshotDoc> = {
    fileA: { schemaVersion: SCHEMA.version, version: 4, data: { transactions: [tx("phone-1")] } as never },
    fileB: { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("tablet-1")] } as never },
  };
  // commitMerge calls refreshPhase(), which rebuilds the engine from settings (none here) —
  // so the stub is re-attached before each use rather than assigned once.
  const attach = (): void => {
    builtForItsFolder(controller);
    (controller as unknown as { engine: unknown }).engine = {
      list: async () => files,
      getSessionFileId: () => null,
      loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }),
    };
  };
  attach();

  // Round 1 — the pull picks the newest file that still needs reconciling.
  let check = await controller.checkRemote();
  eq(check?.fileId, "fileB", "the first pull targets the newest unreconciled snapshot");
  let preview = await controller.previewMerge(check!.doc, check!.fileId);
  eq(preview.outstandingOthers, 1, "the other device's file is still outstanding");
  eq(preview.ackBlocked, "outstanding", "…and that is the reported reason");
  let res = await controller.commitMerge(preview, {});
  eq(res.publishable, false, "so the UI must not promise 'tap Sync now' yet");
  eq(store.getState().settings.seenSnapshots?.join(","), "fileB@5", "but the merged file IS recorded");

  // Round 2 — now the pull can REACH the older file (this is what deadlocked before).
  attach();
  check = await controller.checkRemote();
  eq(check?.fileId, "fileA", "the second pull targets the file below the folder max");
  preview = await controller.previewMerge(check!.doc, check!.fileId);
  eq(preview.outstandingOthers, 0, "nothing is left unincorporated");
  eq(preview.ackBlocked, null, "…so there is no blocking reason");
  res = await controller.commitMerge(preview, {});
  eq(res.publishable, true, "the merge is publishable");
  const st = store.getState();
  eq(st.transactions.map((t) => t.id).sort().join(","), "local-1,phone-1,tablet-1", "all three devices' rows survive");
  ok(st.dirty, "and the combined document is dirty, so Sync now sends it");
  eq(st.settings.lastSyncedVersion, 5, "the watermark advanced to the folder max");
  eq(st.settings.seenSnapshots?.join(","), "fileB@5", "…which prunes the seen-log down to the key at that version");
  // The push guard itself must now agree.
  eq(
    unincorporatedFiles(files, st.settings.lastSyncedVersion, new Set(st.settings.seenSnapshots ?? []), {
      deviceId: st.settings.deviceId,
      version: st.version,
    }).length,
    0,
    "the push guard finds nothing unincorporated — it will no longer refuse",
  );
}

section("[merge/controller] a version COLLISION acknowledges only the file actually merged");
{
  // loadLatest picks by version then savedAt and does NOT skip our own file, so a device is
  // sometimes handed ITS OWN snapshot. Recording a VERSION would have covered a sibling's
  // unmerged rows at that same number; recording the FILE cannot.
  const store = await deviceWith([tx("local-1")], 3);
  const controller = new SyncController(store);
  const meta = (id: string, version: number, deviceId: string) => ({ id, name: id, version, deviceId, author: "me", savedAt: "2026-01-04T00:00:00Z", schemaVersion: SCHEMA.version });
  const files = [meta("mine", 4, "this-device"), meta("sibling", 4, "other-device")];
  builtForItsFolder(controller);
  (controller as unknown as { engine: unknown }).engine = {
    list: async () => files,
    getSessionFileId: () => "mine",
    loadFile: async () => ({ doc: { schemaVersion: SCHEMA.version, version: 4, data: {} as never }, meta: files[0] }),
  };
  const preview = await controller.previewMerge(
    { schemaVersion: SCHEMA.version, version: 4, data: { transactions: [tx("local-1")] } as never },
    "mine",
  );
  eq(preview.outstandingOthers, 1, "the sibling at the SAME version is still outstanding");
  eq(preview.ackBlocked, "outstanding", "so the guard stays armed");
  const res = await controller.commitMerge(preview, {});
  eq(res.publishable, false, "…and the UI says so");
  eq(store.getState().settings.lastSyncedVersion, 3, "the watermark did NOT jump over the sibling");
}

section("[merge/labels] money in a conflict card is EXACT, not display-rounded");
{
  const records = new Map<string, Keyed[]>([
    ["accounts", [{ id: "A2", name: "Wise", currency: "USD", personId: "p1" } as unknown as Keyed]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const ctx = { record, name: makeNameResolver(record) };
  const rec = { id: "t1", currency: "USD", transferToAccountId: "A2" } as unknown as Keyed;
  // formatMoney drops the cents above 1000, so two different amounts rendered identically —
  // the card said "differs in the amount" over two identical values.
  const mine = showValue("amount", 1240.2, rec, ctx);
  const theirs = showValue("amount", 1240.4, rec, ctx);
  ok(mine !== theirs, `cents above 1000 stay distinguishable (${mine} vs ${theirs})`);
  ok(mine.includes("1,240.20"), `and the exact figure is shown (${mine})`);
  eq(showValue("amount", 1240, rec, ctx).includes("."), false, "a whole amount gains no noise digits");
  const t1 = showValue("transferToAmount", 100000.25, rec, ctx);
  const t2 = showValue("transferToAmount", 100000.75, rec, ctx);
  ok(t1 !== t2, `a received amount keeps its cents too (${t1} vs ${t2})`);
}

section("[merge/labels] the conflict's own identity line separates same-named records");
{
  const records = new Map<string, Keyed[]>([
    ["people", [
      { id: "p1", name: "Ravi" } as unknown as Keyed,
      { id: "p2", name: "Meera" } as unknown as Keyed,
    ]],
    ["categories", [
      { id: "food", name: "Food" } as unknown as Keyed,
      { id: "travel", name: "Travel" } as unknown as Keyed,
    ]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const name = makeNameResolver(record);
  // Two accounts the app itself lets you name identically — the row HEADING must differ, not
  // only the values under it.
  const ctx = { record, name };
  const a1 = describe("accounts", { id: "A1", name: "IBKR", currency: "USD", personId: "p1" } as unknown as Keyed, ctx);
  const a2 = describe("accounts", { id: "A2", name: "IBKR", currency: "USD", personId: "p2" } as unknown as Keyed, ctx);
  ok(a1 !== a2, `two same-named accounts describe differently (${a1} vs ${a2})`);
  ok(a1.includes("Ravi") && a2.includes("Meera"), "…by naming the owner");
  eq(
    describe("accounts", { id: "A3", name: "Joint", currency: "INR", personId: "shared" } as unknown as Keyed, ctx).includes("Shared"),
    true,
    "the shared sentinel is named here too, never '(no longer exists)'",
  );
  // Two "Misc" categories under different parents.
  const c1 = describe("categories", { id: "m1", name: "Misc", parentId: "food" } as unknown as Keyed, ctx);
  const c2 = describe("categories", { id: "m2", name: "Misc", parentId: "travel" } as unknown as Keyed, ctx);
  eq(c1, "Food › Misc", "a subcategory shows its parent path");
  ok(c1 !== c2, `so two same-named subcategories are distinguishable (${c1} vs ${c2})`);
  // Two identically-named deposits owned by different people.
  const h1 = describe("holdings", { id: "h1", name: "HDFC Fixed Deposit", personId: "p1" } as unknown as Keyed, ctx);
  const h2 = describe("holdings", { id: "h2", name: "HDFC Fixed Deposit", personId: "p2" } as unknown as Keyed, ctx);
  ok(h1 !== h2, `two same-named investments describe differently (${h1} vs ${h2})`);
}

section("[merge/labels] a one-sided NESTED field is visible whatever its type");
{
  const record = (): Keyed | undefined => undefined;
  const ctx = { record, name: makeNameResolver(record) };
  // Clearing an FD's maturity date changes how it accrues. Filtering absent keys out reduced
  // that to a phrase quietly missing from one card.
  const mine = showValue("fd", { compounding: "quarterly", maturityDate: "2027-03-31" }, {} as Keyed, ctx, { compounding: "monthly" });
  const theirs = showValue("fd", { compounding: "monthly" }, {} as Keyed, ctx, { compounding: "quarterly", maturityDate: "2027-03-31" });
  ok(mine.includes("2027-03-31"), `the side that has the date shows it (${mine})`);
  ok(theirs.includes("maturity date"), `the side that lacks it still names the field (${theirs})`);
  ok(theirs.includes("none"), `…and marks it absent rather than omitting it (${theirs})`);
}

section("[merge/labels] machine values are humanised: timestamps and field names");
{
  const record = (): Keyed | undefined => undefined;
  const ctx = { record, name: makeNameResolver(record) };
  const shown = showValue("updatedAt", "2026-07-17T08:00:00.000Z", {} as Keyed, ctx);
  ok(!shown.includes("T08:00:00"), `a timestamp is not shown as raw ISO (${shown})`);
  ok(/2026/.test(shown), `…but still names the moment (${shown})`);
  // Field labels must be NOUN phrases: a verb phrase turned "differs in the amount and counts
  // in reports but not balances" into a false claim about the record, then read as its own
  // negation next to a "no".
  for (const f of ["excludeFromBalance", "excludeFromReports", "archived", "dueNextMonth"]) {
    const l = humanField(f);
    ok(!/^(counts|hidden)\b/.test(l), `"${f}" reads as a noun phrase, not a verb phrase (${l})`);
  }
}

// ---------------------------------------------------------------------------
// Round-5 findings.
// ---------------------------------------------------------------------------

section("[store] an ordinary settings write cannot roll back another tab's bookkeeping");
{
  // The blocker, second door: every settings writer persisted the whole row spread from its own
  // in-memory copy, so tab1's hourly FX refresh (unattended!) rewrote localVersion /
  // lastSyncedVersion / seenSnapshots from a stale snapshot — restoring the fingerprint a merge
  // had captured, so the compare-and-apply passed and deleted tab2's rows.
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  await tab1.savePerson({ id: "p1", name: "Ravi" });
  await tab1.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  await tab1.saveTransaction(tx("local-1"));
  const tab2 = await createPortfolioStore(adapter);

  const captured = await tab1.exportWithFingerprint();
  await tab2.saveTransaction(tx("tab2-1")); // the edit that must survive
  const moved = await tab1.versionFingerprint();

  // Each of tab1's stale-memory writers, in turn.
  await tab1.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 83 } });
  await tab1.saveSettings({ displayCurrency: "INR" });
  await tab1.setFxOverride("INR", 84);
  await tab1.markSynced(2);
  const after = await tab1.versionFingerprint();
  ok(
    after.localVersion >= moved.localVersion,
    `settings writes never regress the version (was ${moved.localVersion}, now ${after.localVersion})`,
  );
  eq(
    after.dataSeq,
    moved.dataSeq,
    "…and NONE of them touches the data counter — a merge preserves device-local collections, so " +
      "counting them made an unattended hourly FX refresh throw away an open merge review",
  );
  let refused = false;
  try {
    await tab1.applyDocument(captured.doc, { dirty: true, expect: captured.fingerprint });
  } catch {
    refused = true;
  }
  ok(refused, "so the merge plan captured before tab2's edit is still refused");
  ok(
    (await adapter.exportAll()).transactions?.some((t) => t.id === "tab2-1"),
    "and tab2's row survives",
  );
}

section("[store] a settings write preserves what another tab recorded");
{
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  const tab2 = await createPortfolioStore(adapter);
  // tab2 acknowledges a merged snapshot…
  await tab2.applyDocument(
    { schemaVersion: SCHEMA.version, version: 9, data: {} as never },
    { dirty: true, seenRemoteVersion: 9, seenSnapshotKey: "fileX@9" },
  );
  // …and tab1, which has never heard of it, changes an unrelated setting.
  await tab1.saveSettings({ displayCurrency: "USD" });
  const row = await tab1.versionFingerprint();
  eq(row.lastSyncedVersion, 9, "the watermark another tab set is not rolled back");
  const stored = (await adapter.exportAll()).settings?.[0] as unknown as { seenSnapshots?: string[] };
  eq(stored.seenSnapshots?.join(","), "fileX@9", "…nor the seen-log it recorded");
}

section("[store] a committed merge always moves the fingerprint, so an older plan can't apply");
{
  // Merging a file numbered BELOW our own localVersion left (localVersion, lastSyncedVersion)
  // untouched — the guard's normal state, since the user keeps editing while it refuses. A plan
  // captured before that merge then still validated and deleted everything it had adopted.
  const store = await deviceWith([tx("local-1")], 3);
  for (let i = 0; i < 15; i++) await store.saveTransaction(tx(`edit-${i}`)); // localVersion ≫ 5
  const captured = await store.exportWithFingerprint();
  ok(captured.fingerprint.localVersion > 5, "our version is far above the remote file's");
  // A merge of the low-numbered remote file, adopting one row.
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("adopted")] } as never },
    { dirty: true, seenSnapshotKey: "fileB@5" },
  );
  const live = await store.versionFingerprint();
  ok(
    live.localVersion !== captured.fingerprint.localVersion || live.writeSeq !== captured.fingerprint.writeSeq,
    "the merge moved the persisted fingerprint",
  );
  let refused = false;
  try {
    await store.applyDocument(captured.doc, { dirty: true, expect: captured.fingerprint });
  } catch {
    refused = true;
  }
  ok(refused, "so the earlier plan is refused");
  ok(store.getState().transactions.some((t) => t.id === "adopted"), "and the merged-in record survives");
}

section("[merge] a colliding file AT the watermark is not mistaken for the one we read");
{
  const f = (id: string, version: number, deviceId: string) => ({ id, name: id, version, deviceId, author: "me", savedAt: "2026-01-01T00:00:00Z", schemaVersion: SCHEMA.version });
  const seen = new Set([snapshotKey({ id: "read-it", version: 5 })]);
  // Two devices concurrently minted v5; we pulled ONE of them.
  const files = [f("read-it", 5, "phone"), f("sibling", 5, "tablet")];
  const hazards = unincorporatedFiles(files, 5, seen, { deviceId: "mine", version: 99 });
  eq(hazards.map((x) => x.id).join(","), "sibling", "the file we never read is still a hazard");
  // Our OWN file at the watermark must NOT be flagged (that would refuse every push).
  eq(
    unincorporatedFiles([f("ours", 5, "mine")], 5, new Set(), { deviceId: "mine", version: 5 }).length,
    0,
    "our own file at the watermark is fine",
  );
  // …but our id on a file BEYOND our own version is a cloned profile, not us.
  eq(
    unincorporatedFiles([f("twin", 9, "mine")], 5, new Set(), { deviceId: "mine", version: 5 }).length,
    1,
    "a diverged twin sharing our deviceId is still a hazard",
  );
  // And a file we pulled is cleared by its key, not by the number.
  eq(unincorporatedFiles([f("read-it", 5, "phone")], 5, seen, { deviceId: "mine", version: 99 }).length, 0, "the file we did read is cleared");
  eq(unincorporatedFiles([f("older", 4, "phone")], 5, new Set(), { deviceId: "mine", version: 99 }).length, 0, "a strictly older file stays superseded");
}

section("[store] pruneSeen keeps entries AT the watermark (they're the colliding ones)");
{
  eq(pruneSeen(["f1@4", "f2@5"], 5).join(","), "f2@5", "below the watermark is dropped, at it is kept");
  eq(pruneSeen([], 5, "f2@5").join(","), "f2@5", "a key recorded by a pull that sets the watermark survives");
}

section("[merge/labels] an investment transaction's money is in its HOLDING's currency");
{
  const records = new Map<string, Keyed[]>([
    ["holdings", [{ id: "h1", name: "HDFC Fixed Deposit", currency: "INR", personId: "p1" } as unknown as Keyed]],
  ]);
  const record = (c: string, id: string): Keyed | undefined => (records.get(c) ?? []).find((r) => r.id === id);
  const ctx = { record, name: makeNameResolver(record) };
  // A HoldingEvent has no `currency` of its own — defaulting to USD overstated an INR deposit
  // ~87× on both option cards of a conflict AND on every pull's diff.
  const ev = { id: "e1", holdingId: "h1", date: "2026-06-30", type: "valuation", amount: 505000.5 } as unknown as Keyed;
  const shown = showValue("amount", 505000.5, ev, ctx);
  ok(!shown.includes("US$") && !shown.includes("$5"), `not dollars (${shown})`);
  ok(shown.includes("₹"), `the holding's currency is used (${shown})`);
  // The identity line above the card must agree with it, not print a bare number.
  const line = describe("holdingEvents", ev, ctx);
  ok(line.includes("₹"), `the header formats the same way (${line})`);
  ok(!line.includes("505000.5"), `…and not as a raw number (${line})`);
  // With nothing to resolve, claim no currency at all rather than a false one.
  const orphan = { id: "e2", holdingId: "gone", amount: 1234.5 } as unknown as Keyed;
  const bare = showValue("amount", 1234.5, orphan, ctx);
  ok(!bare.includes("$") && !bare.includes("₹"), `an unresolvable currency is shown plainly (${bare})`);
  ok(bare.includes("1,234.5"), `…but still readable (${bare})`);
}

section("[store] an unrelated settings change can't erase another tab's Drive config");
{
  // `drive` was rebuilt from this tab's stale memory on EVERY saveSettings, so a second tab's
  // folder pick was silently reverted — or the whole config erased, leaving the device quietly
  // local-only ("no-folder") after the next reload, with no records lost but no syncing either.
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  const tab2 = await createPortfolioStore(adapter);
  await tab2.saveSettings({ drive: { clientId: "cid", apiKey: "akey", folderId: "F1", folderName: "Family" } });
  await tab1.saveSettings({ displayCurrency: "INR" }); // knows nothing about the folder
  const stored = (await adapter.exportAll()).settings?.[0] as unknown as {
    drive?: { folderId?: string; apiKey?: string };
    displayCurrency?: string;
  };
  eq(stored.drive?.folderId, "F1", "the folder another tab picked survives");
  eq(stored.drive?.apiKey, "akey", "…with its sibling fields");
  eq(stored.displayCurrency, "INR", "and this tab's actual change is applied");
  // A partial drive patch still deep-merges — onto the STORED value.
  await tab1.saveSettings({ drive: { folderName: "Home" } });
  const after = (await adapter.exportAll()).settings?.[0] as unknown as { drive?: Record<string, string> };
  eq(after.drive?.folderId, "F1", "a partial drive patch keeps the stored siblings");
  eq(after.drive?.folderName, "Home", "…and applies the new value");
  // Clearing is still explicit.
  await tab1.saveSettings({ drive: undefined });
  eq(((await adapter.exportAll()).settings?.[0] as unknown as { drive?: unknown }).drive, undefined, "passing drive: undefined still clears it");
}

section("[store] a new baseline records the files it supersedes, so it can be published");
{
  // `bumpVersionAbove` set only the watermark. Once a file AT the watermark counts as a hazard,
  // that left a migrated device unable to publish its baseline whenever the folder's newest file
  // belonged to another device — and Pull latest can't decode a v1 file, so there was no way out.
  const store = await deviceWith([tx("local-1")], 3);
  await store.bumpVersionAbove(5, ["fileA@5"]);
  const st = store.getState().settings;
  eq(st.lastSyncedVersion, 5, "the baseline supersedes everything up to the floor");
  ok((st.seenSnapshots ?? []).includes("fileA@5"), "…and records the file sitting AT it");
  ok(store.getState().version > 5, "the baseline's own version is above the folder");
  const foreign = [{ id: "fileA", name: "a", version: 5, deviceId: "phone", author: "me", savedAt: "2026-01-01T00:00:00Z", schemaVersion: SCHEMA.version }];
  eq(
    unincorporatedFiles(foreign, st.lastSyncedVersion, new Set(st.seenSnapshots ?? []), {
      deviceId: st.deviceId,
      version: store.getState().version,
    }).length,
    0,
    "so the push guard lets the baseline out",
  );
}

section("[merge] the plan reports HOW each default was chosen, so the UI can't over-claim");
{
  // Only `Transaction` carries updatedAt. For every other collection the suggestion is the
  // fallback "mine" — the merge dialog must not announce "the more recently edited copy is
  // selected" over records whose edit times were never compared (there are none to compare).
  const older = "2026-01-01T00:00:00.000Z";
  const newer = "2026-02-01T00:00:00.000Z";
  const plan = planMerge(
    {
      transactions: [txn("t-recency", { amount: 1, updatedAt: older }), txn("t-tie", { amount: 1, updatedAt: older })],
      categories: [named("c1", "Food")],
      people: [named("p1", "Ravi", { color: "#111" })],
    },
    {
      transactions: [txn("t-recency", { amount: 2, updatedAt: newer }), txn("t-tie", { amount: 2, updatedAt: older })],
      categories: [named("c1", "Groceries")],
      people: [named("p1", "Ravi", { color: "#222" })],
    },
  );
  eq(plan.conflicts.length, 4, "four conflicts: two timestamped, two untimestamped");
  const byRecency = plan.conflicts.filter((c) => c.suggestionFromTimestamps);
  eq(byRecency.length, 1, "exactly ONE was decided by recency");
  eq(byRecency[0]!.id, "t-recency", "…the transaction with differing timestamps");
  for (const c of plan.conflicts.filter((x) => !x.suggestionFromTimestamps)) {
    eq(c.suggestion, "mine", `${c.collection}/${c.id} falls back to this device's copy`);
  }
  const tie = plan.conflicts.find((c) => c.id === "t-tie")!;
  ok(tie.timestampsEqual, "an equal-timestamp conflict is flagged as a tie, not as a recency pick");
  ok(!tie.suggestionFromTimestamps, "…and is NOT counted as decided by recency");
}

section("[store] the seen-log keeps ONE key per file — the highest version");
{
  // A peer's session file is updated IN PLACE, so a long-lived peer tab mints unboundedly many
  // keys for a single file. Keeping them filled the cap and evicted the key that mattered,
  // making a file we HAD merged look unread again and re-arming the push guard.
  const churn = Array.from({ length: 251 }, (_, i) => `peerQ@${i + 200}`);
  const kept = pruneSeen([...churn, "fileP@100"], 100);
  eq(kept.length, 2, "251 versions of one file collapse to one key, alongside the other file");
  ok(kept.includes("fileP@100"), "the load-bearing key is NOT evicted");
  ok(kept.includes("peerQ@450"), "…and the peer file is recorded at its highest version");
  ok(!kept.includes("peerQ@200"), "…with its superseded versions dropped");
  // Collapsing must never lose a DISTINCT file.
  const many = pruneSeen(Array.from({ length: 300 }, (_, i) => `f${i}@${i + 10}`), 0);
  eq(many.length, 200, "distinct files are still capped as a backstop");
}

section("[merge] ties are distinguishable from untimestamped conflicts (the UI words them apart)");
{
  // A tie DID carry edit times; it just doesn't establish a newer copy (an older version of the
  // app changed one copy and kept the time it found). Telling the user it has "no edit time"
  // contradicts the row's own note, which says why the time can't decide.
  const stamp = "2026-03-01T00:00:00.000Z";
  const plan = planMerge(
    { transactions: [txn("tie", { amount: 1, updatedAt: stamp })], categories: [named("c1", "Food")] },
    { transactions: [txn("tie", { amount: 2, updatedAt: stamp })], categories: [named("c1", "Groceries")] },
  );
  const tie = plan.conflicts.find((c) => c.id === "tie")!;
  const untimed = plan.conflicts.find((c) => c.collection === "categories")!;
  ok(tie.timestampsEqual, "the tie is flagged as a tie");
  ok(!tie.suggestionFromTimestamps, "…and not as decided by recency");
  ok(!untimed.timestampsEqual, "an untimestamped conflict is NOT a tie");
  ok(!untimed.suggestionFromTimestamps, "…and also not decided by recency");
  eq(tie.suggestion, "mine", "both fall back to this device's copy");
  eq(untimed.suggestion, "mine", "both fall back to this device's copy");
  ok(!untimed.suggestionFromOneTimestamp, "…nor by a one-sided edit time");
  ok(!tie.suggestionFromOneTimestamp, "a tie is not a one-sided edit time either");
}

section("[merge] the four ways a default is chosen never overlap (the summary gives each its own clause)");
{
  // One conflict of each kind, by hand: t-new (two different stamps, the remote newer), t-tie (the
  // same stamp twice), BANK (a stamp on the remote copy only) and c1 (no stamp anywhere). Each
  // flag must be set on exactly its own conflict, so the merge dialog's four counts are 1, 1, 1, 1
  // and the untimed count it works out by subtraction is the one category, not more or fewer.
  const older = "2026-01-01T00:00:00.000Z";
  const newer = "2026-02-01T00:00:00.000Z";
  const plan = planMerge(
    {
      transactions: [txn("t-new", { amount: 1, updatedAt: older }), txn("t-tie", { amount: 1, updatedAt: older })],
      accounts: [named("BANK", "Savings", { openingBalance: 1000 })],
      categories: [named("c1", "Food")],
    },
    {
      transactions: [txn("t-new", { amount: 2, updatedAt: newer }), txn("t-tie", { amount: 2, updatedAt: older })],
      accounts: [named("BANK", "Savings", { openingBalance: 2500, editedAt: newer })],
      categories: [named("c1", "Groceries")],
    },
  );
  eq(plan.conflicts.length, 4, "four conflicts");
  const by = (f: (c: (typeof plan.conflicts)[number]) => boolean): string =>
    plan.conflicts.filter(f).map((c) => c.id).sort().join(",");
  eq(by((c) => c.suggestionFromTimestamps), "t-new", "two different edit times: only t-new");
  eq(by((c) => c.timestampsEqual), "t-tie", "the same edit time twice: only t-tie");
  eq(by((c) => c.suggestionFromOneTimestamp), "BANK", "an edit time on one copy only: only BANK");
  eq(
    by((c) => !c.suggestionFromTimestamps && !c.timestampsEqual && !c.suggestionFromOneTimestamp),
    "c1",
    "no edit time at all: only c1 (what the dialog gets by subtracting the other three)",
  );
  eq(by((c) => c.suggestion === "theirs"), "BANK,t-new", "the newer and the only stamped copies come from the other device");
}

section("[merge] an edit time far past this device's clock doesn't decide the default (BUG-71)");
{
  const now = Date.parse("2026-06-01T12:00:00.000Z");
  const at = (ms: number): string => new Date(ms).toISOString();
  const H = 3600 * 1000;
  const t = (amount: number, stamp?: string): Keyed => txn("t", { amount, updatedAt: stamp ?? "" });
  // A device whose clock runs a year ahead: its copy used to win, as "edited more recently".
  const yearAhead = suggestFor(t(1, at(now - H)), t(2, at(now + 365 * 24 * H)), now);
  eq(yearAhead.suggestion, "mine", "a copy stamped a year ahead no longer wins: this device's copy is pre-selected");
  eq(yearAhead.clockAhead, true, "and the conflict is flagged as a clock set wrong");
  eq(yearAhead.suggestionFromTimestamps, false, "so nothing says it was edited more recently");
  // The limit is a day past this device's clock, as the label's flag.
  eq(suggestFor(t(1, at(now - H)), t(2, at(now + 23 * H)), now).suggestion, "theirs", "23 hours ahead is within a day: the newer copy still wins");
  eq(suggestFor(t(1, at(now - H)), t(2, at(now + 24 * H)), now).clockAhead, false, "exactly a day ahead still counts");
  eq(suggestFor(t(1, at(now - H)), t(2, at(now + 24 * H + 1)), now).clockAhead, true, "a moment past a day doesn't");
  eq(AHEAD_OF_CLOCK_MS, 24 * H, "(the same limit as the label's flag)");
  // This device's own copy ahead (its clock was set ahead, and has been put right since): the
  // times don't decide either, and nothing claims this copy is newer.
  const mineAhead = suggestFor(t(1, at(now + 30 * 24 * H)), t(2, at(now - H)), now);
  eq(mineAhead.suggestion, "mine", "this device's copy far ahead: this device's copy, as one has to be picked");
  eq(mineAhead.clockAhead, true, "flagged the same way");
  eq(isNewerHere(t(1, at(now + 30 * 24 * H)), t(2, at(now - H)), now), false, "and the load review doesn't call it newer here");
  eq(isNewerHere(t(1, at(now)), t(2, at(now - H)), now), true, "(a copy here that is newer by a trusted time still is)");
  // Both ahead and different: the same.
  eq(suggestFor(t(1, at(now + 40 * 24 * H)), t(2, at(now + 50 * 24 * H)), now).clockAhead, true, "both far ahead: the times don't decide");
  // The same time twice is the tie rule, wherever it lies.
  const tie = suggestFor(t(1, at(now + 40 * 24 * H)), t(2, at(now + 40 * 24 * H)), now);
  ok(tie.timestampsEqual && !tie.clockAhead, "the same far time on both is a tie, as any same time");
  // Only one copy stamped: that copy, however far ahead. It was saved after edit times existed and
  // the other wasn't, so the time's value doesn't matter.
  const one = suggestFor(t(1), t(2, at(now + 365 * 24 * H)), now);
  ok(one.suggestion === "theirs" && one.suggestionFromOneTimestamp && !one.clockAhead, "one stamped copy, far ahead: still that copy");
  // The merge goes by its own `now`, not the real clock.
  const plan = planMerge({ transactions: [t(1, "2026-05-31T00:00:00.000Z")] }, { transactions: [t(2, "2026-09-01T00:00:00.000Z")] }, { now: at(now) });
  ok(plan.conflicts[0]?.clockAhead === true && plan.conflicts[0]?.suggestion === "mine", "the merge flags it against its own time");
  eq((applyChoices(plan, {}).transactions?.[0] as unknown as Transaction).amount, 1, "and the defaults keep this device's copy");
  const later = planMerge({ transactions: [t(1, "2026-05-31T00:00:00.000Z")] }, { transactions: [t(2, "2026-09-01T00:00:00.000Z")] }, { now: "2026-09-01T00:00:00.000Z" });
  ok(later.conflicts[0]?.suggestion === "theirs" && later.conflicts[0]?.suggestionFromTimestamps === true && !later.conflicts[0]?.clockAhead, "once that day comes, the time counts again");
  // The merge dialog gives the flagged ones their own clause and row note, and leaves them out of
  // the "no edit time" count it works out by subtraction.
  const modal = readFileSync(new URL("../src/features/portfolio/ui/MergeModal.tsx", import.meta.url), "utf8");
  ok(/const untimed = s\.conflicts - pickedByRecency - pickedByOneStamp - tied - ahead;/.test(modal), "the dialog leaves them out of the no-edit-time count");
  ok(/if \(ahead > 0\) \{\s*startedClauses\.push\(/.test(modal), "gives them their own clause in its summary");
  ok(/\{c\.clockAhead && \(/.test(modal), "and notes them on the row");
  eq(modal.split("check that this device's date and time are right, then compare both copies").length - 1, 1, "the summary says what to check");
  ok(/check that\s+this device's date and time are right, then compare both copies\./.test(modal), "and so does the row");
  ok(SYNC_HELP.differ.includes("when both copies have an edit time and one is that far ahead, the times don't decide, and this device's copy is suggested"), "the help says so too");

  // The load review: a record whose times can't be compared is marked, and Merge is offered.
  const mineAt = (stamp: string, amount = 1): Record<string, Keyed[]> => ({ transactions: [t(amount, stamp)] });
  const far = at(Date.now() + 40 * 24 * H);
  const near = at(Date.now() - H);
  eq(clockUnclear(diffDatasets(mineAt(far), mineAt(near, 2))), 1, "the review: this device's copy far ahead can't be compared");
  eq(newerHere(diffDatasets(mineAt(far), mineAt(near, 2))), 0, "(and isn't called newer here)");
  eq(clockUnclear(diffDatasets(mineAt(near), mineAt(far, 2))), 1, "the snapshot's copy far ahead can't be compared either");
  eq(clockUnclear(diffDatasets(mineAt(near), mineAt(at(Date.now() - 2 * H), 2))), 0, "two times within a day can");
  const payAt = (amount: number, stamp: string, date = "2026-06-05"): Record<string, Keyed[]> => ({
    transactions: [txn("autopay:CARD:2026-05-10", { type: "transfer", accountId: "BANK", transferToAccountId: "CARD", date, amount, updatedAt: stamp })],
  });
  eq(clockUnclear(diffDatasets(payAt(1800, far), payAt(1500, near)), recomputedFields), 0, "a change only auto-pay works out again isn't counted");
  eq(
    clockUnclear(diffDatasets(payAt(1800, far, "2026-06-06"), payAt(1500, near)), recomputedFields),
    1,
    "but a payment whose date differs too is: auto-pay works out the amount, not the date",
  );
  const review = readFileSync(new URL("../src/features/portfolio/ui/DiffModal.tsx", import.meta.url), "utf8");
  ok(/const wouldLoseLocal = snapshotMissesRecords \|\| wouldOverwriteOurEdits \|\| newerOnThisDevice \|\| unclear > 0;/.test(review), "the review offers Merge for them");
  ok(review.includes("can't tell which is newer</span>"), "and marks their rows");
  ok(review.includes("{unclear > 0 && ("), "and says why in the warning when there are any");
  ok(review.includes("{unclear && ("), "the row's mark shows only on those rows");
  // Records that were deleted before a change of folder (BUG-70): said, marked in the list, and not called "up to date".
  const settings = readFileSync(new URL("../src/features/portfolio/ui/Settings.tsx", import.meta.url), "utf8");
  ok(settings.includes("rowsBack: remote.rowsBack,") && settings.includes("rowsBack={pending.rowsBack}"), "Pull latest hands the review the records deleted before that come back");
  ok(review.includes("{rowsBackCount > 0 && (") && review.includes("rowsBackText(rowsBackCount, mergeOffered ? mergeLabel : undefined)"), "which says so");
  ok(review.includes('rowsBack?.has(deletionKey(name, r.id)) ? "deleted before"') && review.includes("rowsBack={rowsBack}"), "marks them");
  ok(review.includes("(comingBack.length > 0 || rowsBackCount > 0) && !isRestore") && review.includes("comingBack.length > 0 || rowsBackCount > 0\n"), "and offers to load the snapshot, not to bring this device up to date");
  ok(review.includes("too, and that import wasn't known there: "), "of a deletion that a file on this device is newer to, it says that the import wasn't known");
  ok(review.includes("isRestore ? 0 : clockUnclear(diff, recomputedFields)"), "a restore offers no Merge, so it counts none");
  ok(review.includes("unclear: clockUnclearIn(name, m, recomputedFields)"), "a row whose only change auto-pay works out again isn't marked, as it isn't counted");
  ok(/!snapshotMissesRecords && wouldOverwriteOurEdits\s*\? `\$\{unclear\} of them can't`/.test(review), "counted among records already said to be overwritten, they're called \"of them\", not more records");
}

section("[merge] a new baseline may only claim files it wrote or has already read");
{
  // A baseline declares every version up to its floor superseded. Claiming the folder's LATEST
  // file unconditionally was silent data loss: when the adopt step was skipped — we weren't
  // behind (a peer's concurrent push landing after our TOCTOU re-list), or the file was in a
  // format we can't decode — the baseline published straight over rows never read, and the claim
  // defeated the hazard rule meant to catch exactly that.
  const seen = new Set(["read-it@5"]);
  const ctx = { own: { deviceId: "mine", version: 9 }, seen };
  eq(baselineClaim({ id: "f1", version: 5, deviceId: "mine" }, ctx), "own", "our own file needs no read");
  eq(baselineClaim({ id: "read-it", version: 5, deviceId: "phone" }, ctx), "seen", "a file we already read is claimable");
  eq(baselineClaim({ id: "unread", version: 5, deviceId: "phone" }, ctx), "must-read", "a peer's unread file must be read first");
  // Keyed by file AND version: the same id at a different version is a different snapshot.
  eq(baselineClaim({ id: "read-it", version: 6, deviceId: "phone" }, ctx), "must-read", "a newer version of a read file must be read again");
  eq(
    baselineClaim({ id: "twin", version: 99, deviceId: "mine" }, ctx),
    "must-read",
    "our own id beyond our own version is a cloned profile — read it like a stranger's",
  );
}

section("[store] an unattended FX refresh does NOT discard an open merge review");
{
  // The hourly refreshFxIfStale tick (PortfolioProvider) writes fxRates + a settings touch. Those
  // collections are PRESERVED by a merge, so nothing of theirs can be lost — but while the
  // fingerprint counted every write, a tick during the review rejected the whole merge with
  // "Your data changed while you were reviewing", blaming the user's own data.
  const store = await deviceWith([tx("local-1")], 0);
  const captured = await store.exportWithFingerprint();
  await store.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 83 } });
  await store.saveSettings({ displayCurrency: "INR" });
  await store.setFxOverride("INR", 84);
  const live = await store.versionFingerprint();
  eq(live.dataSeq, captured.fingerprint.dataSeq, "device-local writes leave the data counter alone");
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("remote-1")] } as never },
    { dirty: true, expect: captured.fingerprint },
  );
  const after = store.getState();
  ok(after.transactions.some((t) => t.id === "remote-1"), "so the merge commits");
  eq(after.settings.displayCurrency, "INR", "…and the settings change made during the review survives");
  eq(after.fxRates.length, 1, "…as does the cached rate snapshot");
  // A real DATA write still invalidates the plan.
  const second = await store.exportWithFingerprint();
  await store.saveTransaction(tx("raced"));
  let refused = false;
  try {
    await store.applyDocument(second.doc, { dirty: true, expect: second.fingerprint });
  } catch {
    refused = true;
  }
  ok(refused, "a write to SYNCED data still refuses the stale plan");
  ok(store.getState().transactions.some((t) => t.id === "raced"), "…and the raced row survives");
}

section("[store] a REPLACE invalidates every earlier acknowledgement");
{
  // seenSnapshots asserts "our data contains that file's rows". A full replace makes our data
  // exactly the loaded snapshot, so any other entry is now false. Keeping the ones above the new
  // watermark let "Replace with snapshot" on an OLDER file (which the pull deliberately targets
  // when it is the unreconciled one) leave a merged sibling still marked seen — and the next push
  // then went straight over that sibling's rows with no merge ever offered.
  const store = await deviceWith([tx("local-1")], 3);
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("from-B")] } as never },
    { dirty: true, seenRemoteVersion: 5, seenSnapshotKey: "fileB@5" },
  );
  eq(store.getState().settings.seenSnapshots?.join(","), "fileB@5", "the merge is recorded");
  // Now REPLACE with an older file.
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 4, data: { transactions: [tx("from-A")] } as never },
    { seenSnapshotKey: "fileA@4" },
  );
  const st = store.getState();
  eq(st.settings.seenSnapshots?.join(","), "fileA@4", "only the file we just loaded remains acknowledged");
  ok(!st.transactions.some((t) => t.id === "from-B"), "…which is honest: B's row is gone from our data");
  // …so the guard protects B again.
  const files = [
    { id: "fileB", name: "b", version: 5, deviceId: "tablet", author: "me", savedAt: "2026-01-05T00:00:00Z", schemaVersion: SCHEMA.version },
  ];
  eq(
    unincorporatedFiles(files, st.settings.lastSyncedVersion, new Set(st.settings.seenSnapshots ?? []), {
      deviceId: st.settings.deviceId,
      version: st.version,
    }).length,
    1,
    "B is a hazard again, so the next push is refused instead of overwriting it",
  );
}

section("[store] a full replace refuses when the PERSISTED row shows unsynced work");
{
  // The migration's adopt step refused on in-memory `dirty`. The app stays editable while locked
  // and nothing propagates between tabs, so a second tab could be recording expenses while this
  // one sat on the unlock screen: in-memory dirty was false, the refusal never fired, and the
  // replace deleted that tab's rows. The persisted fingerprint is the only cross-tab truth.
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  await tab1.savePerson({ id: "p1", name: "Ravi" });
  await tab1.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  await tab1.markSynced(tab1.getState().version); // tab1 is clean and knows it
  const tab2 = await createPortfolioStore(adapter);
  await tab2.saveTransaction(tx("typed-in-other-tab"));

  eq(tab1.getState().dirty, false, "tab1's in-memory dirty flag still says clean…");
  const fp = await tab1.versionFingerprint();
  ok(fp.localVersion > fp.lastSyncedVersion, "…while the PERSISTED row shows unsynced work");
  // And the compare-and-apply refuses the replace even if the caller missed that.
  const captured = await tab1.exportWithFingerprint();
  await tab2.saveTransaction(tx("second-row"));
  let refused = false;
  try {
    await tab1.applyDocument(
      { schemaVersion: SCHEMA.version, version: 9, data: { transactions: [tx("from-folder")] } as never },
      { expect: captured.fingerprint },
    );
  } catch {
    refused = true;
  }
  ok(refused, "a replace planned before the other tab's write is refused");
  const rows = (await adapter.exportAll()).transactions?.map((t) => t.id) ?? [];
  ok(rows.includes("typed-in-other-tab") && rows.includes("second-row"), "both of the other tab's rows survive");
}

section("[store] a pull does NOT jump the watermark over files it hasn't read");
{
  // The pull set `lastSyncedVersion = doc.version` unconditionally. Since a file is subsumed at
  // `version >= watermark`, that leapt over every strictly-LOWER foreign file, which then stopped
  // being a hazard forever — and the pull deliberately targets the newest unincorporated file, so
  // an ordinary "Pull latest → replace" on a clean device published over a third device's rows
  // with no merge ever offered.
  const store = await deviceWith([tx("local-1")], 3);
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("from-B")] } as never },
    { seenSnapshotKey: "fileB@5", holdWatermark: true },
  );
  const st = store.getState();
  eq(st.settings.lastSyncedVersion, 3, "the watermark stays put while another file is unread");
  eq(st.settings.seenSnapshots?.join(","), "fileB@5", "…and only the file we loaded is acknowledged");
  const files = [
    { id: "fileA", name: "a", version: 4, deviceId: "phone", author: "me", savedAt: "2026-01-04T00:00:00Z", schemaVersion: SCHEMA.version },
    { id: "fileB", name: "b", version: 5, deviceId: "tablet", author: "me", savedAt: "2026-01-05T00:00:00Z", schemaVersion: SCHEMA.version },
  ];
  const hazards = unincorporatedFiles(files, st.settings.lastSyncedVersion, new Set(st.settings.seenSnapshots ?? []), {
    deviceId: st.settings.deviceId,
    version: st.version,
  });
  eq(hazards.map((h) => h.id).join(","), "fileA", "the lower-versioned file is STILL a hazard");
  // With nothing else outstanding the watermark does advance, as before.
  const solo = await deviceWith([tx("local-1")], 3);
  await solo.applyDocument(
    { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("from-B")] } as never },
    { seenSnapshotKey: "fileB@5" },
  );
  eq(solo.getState().settings.lastSyncedVersion, 5, "a pull that leaves nothing unread still advances it");
  ok(!solo.getState().dirty, "…and leaves the device clean");
}

section("[merge] our own file is judged by the PERSISTED version, not a stale in-memory one");
{
  // `runSync` passed this tab's in-memory version as `own.version`. A second tab's push advances
  // the database while memory lags, so our OWN file looked like a diverged clone: the guard
  // refused, and since that path returns without scheduling a retry (and autosave is gated on
  // phase === "ready"), the tab silently stopped autosaving.
  const f = (id: string, version: number, deviceId: string) => ({ id, name: id, version, deviceId, author: "me", savedAt: "2026-01-01T00:00:00Z", schemaVersion: SCHEMA.version });
  const ourFile = [f("ours", 5, "device-1")];
  eq(
    unincorporatedFiles(ourFile, 3, new Set(), { deviceId: "device-1", version: 4 }).length,
    1,
    "with a STALE version our own file looks foreign (the bug)",
  );
  eq(
    unincorporatedFiles(ourFile, 3, new Set(), { deviceId: "device-1", version: 5 }).length,
    0,
    "with the persisted version it is correctly excused",
  );
  eq(
    unincorporatedFiles([f("twin", 9, "device-1")], 3, new Set(), { deviceId: "device-1", version: 5 }).length,
    1,
    "…while a clone genuinely AHEAD of us stays a hazard",
  );
}

section("[store] the pull-replace path carries a fingerprint, so a sibling tab's rows survive");
{
  // The ordinary Pull latest → Replace was the last full replace without compare-and-apply. The
  // UI's own staleness check reads THIS tab's in-memory version, which cannot see a sibling tab, so
  // a second tab's never-pushed rows were deleted silently — the same defect the merge path fixed.
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  await tab1.savePerson({ id: "p1", name: "Ravi" });
  await tab1.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  await tab1.markSynced(tab1.getState().version);
  const tab2 = await createPortfolioStore(adapter);

  // tab1 opens the dialog: this is what checkRemote captures.
  const captured = await tab1.exportWithFingerprint();
  eq(captured.fingerprint.localVersion, captured.fingerprint.lastSyncedVersion, "tab1 is genuinely clean");
  // tab2 types an expense during the confirm window.
  await tab2.saveTransaction(tx("typed-in-tab2"));
  eq(tab1.getState().dirty, false, "tab1's in-memory flag can't see it (hence the UI guard failed)");

  let refused = false;
  try {
    await tab1.applyDocument(
      { schemaVersion: SCHEMA.version, version: 9, data: { transactions: [tx("from-folder")] } as never },
      { seenSnapshotKey: "fileB@9", expect: captured.fingerprint },
    );
  } catch {
    refused = true;
  }
  ok(refused, "the replace is refused");
  ok(
    (await adapter.exportAll()).transactions?.some((t) => t.id === "typed-in-tab2"),
    "…and the sibling tab's unpushed row survives",
  );
  // Without a competing write it still applies, so the guard isn't over-tight.
  const fresh = await tab1.exportWithFingerprint();
  await tab1.applyDocument(
    { schemaVersion: SCHEMA.version, version: 9, data: { transactions: [tx("from-folder")] } as never },
    { seenSnapshotKey: "fileB@9", expect: fresh.fingerprint },
  );
  ok(tab1.getState().transactions.some((t) => t.id === "from-folder"), "an uncontested replace still applies");
}

// ---------------------------------------------------------------------------
// The startup gate: what a just-opened device does before the user can touch anything.
// ---------------------------------------------------------------------------

/** Controller with a stub engine/provider over `files`, serving `docs` by file id. */
function withFolder(store: Awaited<ReturnType<typeof deviceWith>>, files: SnapshotMeta[], docs: Record<string, SnapshotDoc>, opts: { locked?: boolean } = {}) {
  const controller = new SyncController(store);
  const engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }),
  };
  const inject = (): void => {
    const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
    c.engine = opts.locked ? null : engine;
    c.provider = { list: async () => files };
    c.codec = opts.locked ? null : {};
    builtForItsFolder(controller);
  };
  inject();
  return { controller, inject };
}
/** The three readings the UI derives from `status.lastCheck`, for assertions. */
const seen = (c: SyncController): { behind: number | undefined; unreachable: boolean; at: string | undefined } => {
  const lc = c.getStatus().lastCheck;
  return {
    behind: lc && "behind" in lc ? lc.behind : undefined,
    unreachable: !!lc && "unreachable" in lc,
    at: lc?.at,
  };
};
const meta = (id: string, version: number, deviceId: string): SnapshotMeta =>
  ({ id, name: id, version, deviceId, author: "me", savedAt: `2026-01-0${Math.min(version, 9)}T00:00:00Z`, schemaVersion: SCHEMA.version });
/** A snapshot built FROM this device's own export, so shared rows are byte-identical — which is
 *  what a real peer snapshot looks like (the store stamps `updatedAt`/`author` on write, so a
 *  hand-built row would differ on every field and read as "modified"). */
async function peerDoc(
  store: Awaited<ReturnType<typeof deviceWith>>,
  version: number,
  edit: (txns: Transaction[]) => Transaction[],
): Promise<SnapshotDoc> {
  const local = await store.exportDocument();
  return {
    schemaVersion: SCHEMA.version,
    version,
    data: { ...local.data, transactions: edit((local.data.transactions ?? []) as Transaction[]) } as never,
  };
}

section("[startup] a pure addition on a clean device is loaded automatically");
{
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version); // clean: nothing of ours is unpushed
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const { controller } = withFolder(store, files, { fileB: doc });
  const res = await controller.startupCheck();
  eq(res.kind, "applied", "it applied without asking");
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "the other device's row is here");
  ok(store.getState().transactions.some((t) => t.id === "local-1"), "…and ours is untouched");
  eq(seen(controller).behind, 0, "the pill can now honestly say synced");
  ok(!!seen(controller).at, "…with a checked-at stamp");
}

section("[startup] a snapshot that would REMOVE our rows is never applied automatically");
{
  // The case that makes silent catch-up unsafe: another device restored an old backup and
  // published it. It looks like "just newer" but drops rows, so it must reach a human.
  const store = await deviceWith([tx("local-1"), tx("local-2")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => t.filter((x) => x.id !== "local-2"));
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: doc });
  const res = await controller.startupCheck();
  eq(res.kind, "review", "it stops for review");
  eq(store.getState().transactions.length, 2, "and nothing was written — both our rows remain");
}

section("[startup] a snapshot that MODIFIES a record is not applied automatically either");
{
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => t.map((x) => (x.id === "local-1" ? { ...x, amount: 999 } : x)));
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: doc });
  eq((await controller.startupCheck()).kind, "review", "a rewrite of an existing row needs a human");
  eq(store.getState().transactions[0]!.amount, 100, "our value is untouched");
}

section("[startup] unsynced local work always goes to review, even for a pure addition");
{
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  await store.saveTransaction(tx("typed-here")); // now dirty
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: doc });
  eq((await controller.startupCheck()).kind, "review", "a dirty device is never auto-replaced");
  ok(store.getState().transactions.some((t) => t.id === "typed-here"), "our unsynced row survives");
}

section("[startup] a locked vault reports being behind without decoding anything");
{
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], {}, { locked: true });
  const res = await controller.startupCheck();
  eq(res.kind, "locked-behind", "listing works while locked — metadata isn't encrypted");
  eq(seen(controller).behind, 1, "…and the count it published says how many are waiting");
}

section("[startup] a look that asks for a review holds card auto-pay until a review takes the hold over and lets go (BUG-81)");
{
  const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const held = (c: SyncController): boolean => c.getStatus().autopayHeld === true;
  const store = await deviceWith([tx("local-1")], 3);
  /** A controller whose look asks for a review. */
  const asking = (reviewHoldMs?: number): SyncController => {
    const c = new SyncController(store, { reviewHoldMs });
    (c as unknown as { lookOnStart: () => Promise<{ kind: "review" }> }).lookOnStart = async () => ({ kind: "review" });
    return c;
  };

  const c = asking();
  const atEnd: boolean[] = [];
  void c.afterFirstLook(60_000).then(() => atEnd.push(held(c)));
  eq((await c.startupCheck()).kind, "review", "(the look asks for a review)");
  await tick();
  eq(atEnd.join(), "true", "auto-pay, let go by the end of the wait for the look, finds the hold in place");
  const release = c.holdAutopay();
  ok(held(c), "the review takes the hold over");
  const other = c.holdAutopay();
  other();
  ok(held(c), "holds add up: letting go of another leaves the review's");
  release();
  ok(!held(c), "the review lets go, and nothing holds auto-pay any more: the look's hold was the review's");
  release();
  other();
  ok(!held(c), "letting go twice does nothing");

  const unclaimed = asking(40);
  await unclaimed.startupCheck();
  ok(held(unclaimed), "(held after the look)");
  await tick(100);
  ok(!held(unclaimed), "with no review to take it over, the look's hold runs out");

  const claimed = asking(40);
  await claimed.startupCheck();
  const mine = claimed.holdAutopay();
  await tick(100);
  ok(held(claimed), "taken over by a review, it doesn't run out while the review is open");
  mine();
  ok(!held(claimed), "(until the review lets go)");

  const twice = asking(80);
  await twice.startupCheck();
  await tick(50);
  await twice.startupCheck();
  await tick(50);
  ok(held(twice), "a second look asking again starts the wait again");
  await tick(80);
  ok(!held(twice), "(and then it runs out as one hold)");
  const after = twice.holdAutopay();
  ok(held(twice), "a later review takes a hold of its own");
  after();
  ok(!held(twice), "(and lets it go)");

  const quiet = new SyncController(await deviceWith([tx("local-1")], 3));
  eq((await quiet.startupCheck()).kind, "no-folder", "(a look that asks for nothing)");
  ok(!held(quiet), "takes no hold");

  // A review attempt that took the look's hold over and then opened nothing (the folder couldn't
  // be read, say) hands it back: the changes are still waiting, so auto-pay stays held for the
  // next try, for a fresh while.
  const failed = asking(60);
  await failed.startupCheck();
  await tick(40);
  const attempt = failed.holdAutopay();
  ok(typeof attempt.handBack === "function", "(a hold taken over from a look can be handed back)");
  attempt.handBack?.();
  await tick(40);
  ok(held(failed), "handed back, it is the look's hold again, with a fresh while: still held past the first one");
  attempt();
  attempt.handBack?.();
  ok(held(failed), "letting go or handing back again afterwards does nothing");
  const retry = failed.holdAutopay();
  ok(held(failed), "the next try takes it over");
  retry();
  ok(!held(failed), "(and lets go when its review ends)");
  const lapse = asking(40);
  await lapse.startupCheck();
  lapse.holdAutopay().handBack?.();
  await tick(100);
  ok(!held(lapse), "handed back and not taken over, it runs out as the look's hold does");

  const newer = asking(200);
  await newer.startupCheck();
  const early = newer.holdAutopay();
  await newer.startupCheck();
  early.handBack?.();
  const next = newer.holdAutopay();
  next();
  ok(!held(newer), "when a newer look asked again meanwhile, the handed-back hold is let go: the newer look's covers it");

  const own = asking(40);
  await own.startupCheck();
  own.holdAutopay();
  const plain = own.holdAutopay();
  eq(plain.handBack, undefined, "a hold not taken over from a look has nothing to hand back");
}

section("[startup] auto-pay's catch-up waits for a look that could load what is waiting");
{
  // The app records card payments that fell due only after this wait (I-1): recorded first, they
  // make the device one with changes of its own, and its new records from the folder are then
  // shown for review instead of loaded.
  const after = (c: SyncController, capMs: number): { done: () => boolean; wait: Promise<void> } => {
    let finished = false;
    const wait = c.afterFirstLook(capMs).then(() => {
      finished = true;
    });
    return { done: () => finished, wait };
  };
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

  // Locked, with a file waiting: that look loads nothing, so the wait goes on until the look after
  // the password is typed.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const opts = { locked: true };
  const { controller, inject } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: doc }, opts);
  const w = after(controller, 60_000);
  eq((await controller.startupCheck()).kind, "locked-behind", "(locked, and a file is waiting)");
  await tick();
  ok(!w.done(), "a locked look that found files waiting doesn't end the wait: it loaded nothing");
  opts.locked = false;
  inject();
  eq((await controller.startupCheck()).kind, "applied", "after unlocking, the look loads the waiting record by itself");
  await tick();
  ok(w.done(), "and that look ends the wait");
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "(the record is here before auto-pay runs)");
  ok(await Promise.race([controller.afterFirstLook(60_000).then(() => true), tick().then(() => false)]), "a later wait ends at once");

  // Locked with nothing waiting, and no folder at all: nothing to wait for.
  const quiet = await deviceWith([tx("local-1")], 3);
  await quiet.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const q = withFolder(quiet, [], {}, { locked: true });
  const wq = after(q.controller, 60_000);
  eq((await q.controller.startupCheck()).kind, "up-to-date", "(locked, nothing waiting)");
  await tick();
  ok(wq.done(), "a locked look with nothing waiting ends the wait");
  const local = await deviceWith([tx("local-1")], 3);
  const lc = new SyncController(local);
  const wl = after(lc, 60_000);
  eq((await lc.startupCheck()).kind, "no-folder", "(no folder)");
  await tick();
  ok(wl.done(), "so does a device with no folder");
  // Offline: the folder can't be reached and nothing could change that soon, so the wait is over
  // (only a sign-out waits for the look after Reconnect: see the two-devices test).
  const away = await deviceWith([tx("local-1")], 3);
  await away.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const off = withFolder(away, [], {});
  const offline = async (): Promise<never> => {
    throw new Error("offline");
  };
  (off.controller as unknown as { engine: { list: () => Promise<never> } }).engine.list = offline;
  const wo = after(off.controller, 60_000);
  eq((await off.controller.startupCheck()).kind, "unavailable", "(offline)");
  ok(off.controller.getStatus().needsAuth !== true, "(not a sign-out)");
  await tick();
  ok(wo.done(), "an offline look ends the wait");
  // A look that fails outright (it throws instead of answering) is over too.
  const broken = new SyncController(await deviceWith([tx("local-1")], 3));
  (broken as unknown as { lookOnStart: () => Promise<never> }).lookOnStart = async () => {
    throw new Error("the database could not be read");
  };
  const wb = after(broken, 60_000);
  let threw = false;
  await broken.startupCheck().catch(() => {
    threw = true;
  });
  await tick();
  ok(threw && wb.done(), "so does a look that failed with an error");

  // A look that never finishes: the cap ends the wait.
  const stuck = new SyncController(await deviceWith([tx("local-1")], 3));
  const ws = after(stuck, 40);
  await tick();
  ok(!ws.done(), "(no look yet)");
  await new Promise((r) => setTimeout(r, 60));
  ok(ws.done(), "with no look at all, the wait ends when its time runs out");
}

section("[startup] nothing to check when no folder is configured");
{
  const store = await deviceWith([tx("local-1")], 3);
  let listed = false;
  const controller = new SyncController(store);
  builtForItsFolder(controller);
  (controller as unknown as { provider: unknown }).provider = {
    list: async () => {
      listed = true;
      return [];
    },
  };
  // Not "up-to-date": nothing was looked at, and the shell must be able to tell the difference —
  // it spends its one check per app start on this answer.
  eq((await controller.startupCheck()).kind, "no-folder", "a local-only user sees nothing");
  eq(listed, false, "…and the folder is never listed");
}

section("[startup] an unreachable folder lets the user work locally");
{
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.provider = { list: async () => { throw new Error("offline"); } };
  c.engine = { list: async () => { throw new Error("offline"); }, getSessionFileId: () => null };
  c.codec = {};
  const res = await controller.startupCheck();
  eq(res.kind, "unavailable", "it reports unavailable rather than blocking");
  eq(store.getState().transactions.length, 1, "local data is untouched");
}

section("[startup] the behind count stops claiming work that has been done");
{
  // The pill and the standing notice read `behind`. It was only ever set by the startup check, so
  // after the user actually loaded or merged, the app kept telling them they were behind.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: doc });
  eq((await controller.startupCheck()).kind, "applied", "the pure addition is applied");
  eq(seen(controller).behind, 0, "…and nothing is reported as still waiting");

  // A pull of one file while ANOTHER remains unread must leave the count at that other file.
  const store2 = await deviceWith([tx("local-1")], 3);
  await store2.markSynced(store2.getState().version);
  await store2.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const docB = await peerDoc(store2, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet"), meta("fileC", 8, "phone")];
  const { controller: c2 } = withFolder(store2, files, { fileB: docB, fileC: docB });
  const remote = await c2.checkRemote();
  eq(remote?.fileId, "fileB", "the newest unreconciled file is targeted");
  eq(remote?.outstandingOthers, 1, "one other file is still unreconciled");
  await c2.applyRemote(remote!.doc, remote!.fileId, remote!.outstandingOthers, remote!.base);
  eq(seen(c2).behind, 1, "the count reflects the file still waiting, not zero");
}

section("[startup] a failed check must not wedge autosave for the session");
{
  // `phase` gates autosave (`phase !== "ready"` → return). A read-only check that set "error"
  // stopped every later edit from ever being scheduled, with no retry — before the user had done
  // anything. The check reports unreachability without touching the phase.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.provider = { list: async () => { throw new Error("offline"); } };
  c.engine = { list: async () => { throw new Error("offline"); }, getSessionFileId: () => null };
  c.codec = {};
  const before = controller.getStatus().phase;
  eq((await controller.startupCheck()).kind, "unavailable", "it reports unavailable");
  eq(controller.getStatus().phase, before, "…without changing the phase that gates autosave");
  eq(seen(controller).unreachable, true, "…flagging unreachable for the UI instead");
}

section("[startup] a refused apply reports what is really left, not zero");
{
  // `behind` was published BEFORE the write it described, so a refusal (a sibling tab got there
  // first) left the pill saying "Synced" while a peer file was genuinely unread.
  const adapter = createMemoryStorage(SCHEMA);
  const tab1 = await createPortfolioStore(adapter);
  await tab1.savePerson({ id: "p1", name: "Ravi" });
  await tab1.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  await tab1.saveTransaction(tx("local-1"));
  await tab1.markSynced(tab1.getState().version);
  await tab1.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  // A MODIFYING snapshot, so the gate routes to review and publishes a real count instead of
  // applying — without that prior value, "behind is not 0" would pass vacuously.
  const doc = await peerDoc(tab1, 9, (t) => t.map((x) => ({ ...x, amount: 555 })));
  const { controller, inject } = withFolder(tab1, [meta("fileB", 9, "tablet")], { fileB: doc });
  eq((await controller.startupCheck()).kind, "review", "the gate stops for review");
  eq(seen(controller).behind, 1, "…and publishes one file waiting");

  inject(); // refreshPhase() rebuilt the engine from (absent) real config
  const remote = await controller.checkRemote();
  // A sibling tab writes during the confirm window → the compare-and-apply must refuse.
  const tab2 = await createPortfolioStore(adapter);
  await tab2.saveTransaction(tx("typed-in-tab2"));
  let refused = false;
  try {
    await controller.applyRemote(remote!.doc, remote!.fileId, remote!.outstandingOthers, remote!.base);
  } catch {
    refused = true;
  }
  ok(refused, "the apply is refused");
  eq(seen(controller).behind, 1, "…and the count still says one file is unread, not 0");
  ok(
    (await adapter.exportAll()).transactions?.some((t) => t.id === "typed-in-tab2"),
    "the sibling tab's row survives",
  );
  eq(tab1.getState().transactions.find((t) => t.id === "local-1")?.amount, 100, "…and ours is unchanged");
}

section("[startup] a snapshot from a NEWER build is never applied automatically");
{
  // `importAll` skips collections this build has no store for, so applying it would drop the
  // peer's rows while recording the file as incorporated, and the next push would publish
  // without them. `readDocument` refuses such a file, so the review can't load it either.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const future = { ...doc, schemaVersion: KNOWN_DOC_VERSION + 1 };
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: future });
  eq((await controller.startupCheck()).kind, "review", "a future schema goes to review");
  ok(!store.getState().transactions.some((t) => t.id === "from-B"), "nothing was applied");
}

section("[startup] the timeout stops the work, not just the answer");
{
  // `Promise.race` can't cancel. The losing run used to keep going and apply a snapshot after
  // "unavailable" had been reported and the blocking overlay taken down.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const slow = async <T,>(v: T): Promise<T> => {
    await new Promise((r) => setTimeout(r, 60));
    return v;
  };
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => slow(files),
    getSessionFileId: () => null,
    loadFile: async () => slow({ doc, meta: files[0] }),
  };
  c.provider = { list: async () => slow(files) };
  c.codec = {};
  eq((await controller.startupCheck(20)).kind, "unavailable", "it gives up on time");
  await new Promise((r) => setTimeout(r, 300)); // let the abandoned run finish
  ok(
    !store.getState().transactions.some((t) => t.id === "from-B"),
    "and the abandoned run did NOT write after we stopped waiting",
  );
  ok(seen(controller).unreachable, "the user is told why the wait ended");
}

section("[startup] a write that lands AFTER the timeout is announced, not silent");
{
  // Nothing can cancel an in-flight apply, so if the race times out mid-write the data still
  // changes. The one unacceptable outcome is saying nothing: the dashboard totals would move with
  // no explanation. `appliedVersion` is live status, so the acknowledgement survives the gate
  // having already resolved to "unavailable".
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  let listCalls = 0;
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    // Calls 1 (the gate's own count) and 2 (checkRemote's) are fast, so the apply decision is
    // reached and passes. Call 3 is applyRemote's internal re-listing — slow, so the race times
    // out while the write is already in flight. That is the only window where an apply can land
    // after the caller has been told "unavailable".
    list: async () => {
      listCalls += 1;
      if (listCalls > 2) await new Promise((r) => setTimeout(r, 120));
      return files;
    },
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: files[0] }),
  };
  c.provider = { list: async () => files };
  c.codec = {};
  eq((await controller.startupCheck(40)).kind, "unavailable", "the caller stopped waiting");
  await new Promise((r) => setTimeout(r, 400));
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "the write did land (uncancellable)");
  eq(controller.getStatus().appliedVersion, 9, "…and it is announced, so the UI can say so");
}

section("[startup] a STRICT-SUPERSET snapshot still goes to review when local work is unsynced");
{
  // The existing dirty-device test passes for the wrong reason: its unsynced row reads as
  // `removed`, so `pureAddition` is already false and `removed === 0` alone forces review —
  // deleting the `!hasLocalChanges` condition would not fail it. This is the load-bearing case:
  // the peer's snapshot is a strict SUPERSET of ours (nothing removed, nothing modified) while we
  // still hold unpushed work, so only `hasLocalChanges` can stop the automatic lane.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  // Build the peer doc from our CURRENT rows plus one, then make ourselves dirty in a way the
  // snapshot already contains — a re-save of an existing row (what an autopay reconcile does).
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  // `localVersion > lastSyncedVersion` with the DATA untouched: unpushed work by the store's own
  // definition, while the peer's snapshot remains a strict superset of ours.
  await store.saveSettings({ lastSyncedVersion: store.getState().settings.localVersion - 1 });
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: doc });
  const remote = await controller.checkRemote();
  eq(remote?.diff.summary.removed, 0, "nothing would be removed");
  eq(remote?.diff.summary.modified, 0, "…and nothing modified — a strict superset");
  ok(remote?.hasLocalChanges, "…yet this device has unsynced work");
  eq((await controller.startupCheck()).kind, "review", "so the automatic lane must refuse");
  ok(!store.getState().transactions.some((t) => t.id === "from-B"), "nothing was applied");
}

section("[startup] an unknown COLLECTION is refused even at our own schema version");
{
  // The test above has a newer schema version, which is refused before the collections are looked at.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const base = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  // Same schemaVersion as us, but carrying a store this build doesn't have: `importAll` would skip
  // it while we recorded the file as incorporated, so its rows would be silently dropped.
  const withUnknown = {
    ...base,
    data: { ...base.data, budgets: [{ id: "b1", name: "Groceries" }] } as never,
  };
  const { controller } = withFolder(store, [meta("fileB", 9, "tablet")], { fileB: withUnknown });
  eq((await controller.startupCheck()).kind, "review", "an unknown collection goes to review");
  ok(!store.getState().transactions.some((t) => t.id === "from-B"), "nothing was applied");

  // And it is not over-tight: a snapshot that simply OMITS our empty collections still auto-applies.
  const store2 = await deviceWith([tx("local-1")], 3);
  await store2.markSynced(store2.getState().version);
  await store2.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const full = await peerDoc(store2, 9, (t) => [...t, tx("from-B")]);
  const trimmed = { ...full, data: { ...full.data } as Record<string, unknown> };
  delete trimmed.data.holdings;
  delete trimmed.data.holdingEvents;
  const { controller: c2 } = withFolder(store2, [meta("fileB", 9, "tablet")], { fileB: trimmed as never });
  eq((await c2.startupCheck()).kind, "applied", "omitting empty collections is fine");
}

section("[startup] a dead run's timer can never speak over a later success");
{
  // `clearTimeout` used to sit after the await inside the try, so a REJECTING run skipped it and
  // the orphan timer fired seconds later, setting `unreachable: true` over whatever had happened
  // since — including a successful apply. The pill flipped to "Not connected" with no way back.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  // Run 1 REJECTS (offline).
  c.provider = { list: async () => { throw new Error("offline"); } };
  c.engine = { list: async () => { throw new Error("offline"); }, getSessionFileId: () => null };
  c.codec = {};
  eq((await controller.startupCheck(30)).kind, "unavailable", "the offline launch reports unavailable");
  eq(seen(controller).unreachable, true, "…and says so");
  // Run 2 succeeds, as it would after the user reconnects or unlocks.
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  c.provider = { list: async () => files };
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => ({ doc, meta: files[0] }) };
  eq((await controller.startupCheck()).kind, "applied", "the second run applies");
  eq(seen(controller).unreachable, false, "…and clears the offline flag");
  // Well past run 1's 30ms deadline: the orphan must stay silent.
  await new Promise((r) => setTimeout(r, 200));
  eq(seen(controller).unreachable, false, "the dead run's timer did not re-flag us offline");
}

section("[startup] a successful listing clears the offline flag, even with nothing to send");
{
  // The notice tells the user their changes are local-only; both recoveries it points at (Sync now,
  // Pull latest) list the folder successfully, so neither may leave the flag set.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.provider = { list: async () => { throw new Error("offline"); } };
  c.engine = { list: async () => { throw new Error("offline"); }, getSessionFileId: () => null };
  c.codec = {};
  await controller.startupCheck(30);
  eq(seen(controller).unreachable, true, "offline launch sets the flag");
  // Now reachable, and there is genuinely nothing to reconcile.
  const doc = await peerDoc(store, 9, (t) => t);
  const files = [meta("fileB", 9, "tablet")];
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => ({ doc, meta: files[0] }) };
  c.provider = { list: async () => files };
  await controller.checkRemote();
  eq(seen(controller).unreachable, false, "a successful Pull latest clears it");
}

section("[startup] a successful apply never leaves a 'you are behind' claim standing");
{
  // `remaining` used to be derived from a listing taken BEFORE the write and published after it.
  // When that listing threw, the gate's pre-apply count survived — so a SUCCESSFUL automatic apply
  // still said "Behind — 1", which also outranked (and hid) the acknowledgement.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  let calls = 0;
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    // Calls 1-2 succeed (the gate's count, then checkRemote); call 3 — applyRemote's own
    // re-listing — fails, as a rate-limit or a drop mid-write would.
    list: async () => {
      calls += 1;
      if (calls > 2) throw new Error("rate limited");
      return files;
    },
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: files[0] }),
  };
  c.provider = { list: async () => files };
  c.codec = {};
  eq((await controller.startupCheck()).kind, "applied", "the apply succeeds");
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "the data is here");
  eq(seen(controller).behind, 0, "and the count says nothing is waiting — not a stale 1, not 'unknown'");
  eq(controller.getStatus().appliedVersion, 9, "…so the acknowledgement is what the user sees");
}

section("[startup] the count after a merge excludes the file just merged");
{
  // `commitMerge` gated the count on `ackBlocked === null`, which by definition means "nothing
  // outstanding" — so the only value it could publish was 0, while the case carrying a real number
  // ("outstanding", a SUCCESSFUL listing) was skipped and the pre-merge count stood. The user was
  // then nagged about the very file they had just merged.
  const store = await deviceWith([tx("local-1")], 3);
  const files = [meta("fileA", 4, "phone"), meta("fileB", 5, "tablet")];
  const docs: Record<string, SnapshotDoc> = {
    fileA: { schemaVersion: SCHEMA.version, version: 4, data: { transactions: [tx("from-A")] } as never },
    fileB: { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("from-B")] } as never },
  };
  const controller = new SyncController(store);
  const inject = (): void => {
    builtForItsFolder(controller);
    (controller as unknown as { engine: unknown }).engine = {
      list: async () => files,
      getSessionFileId: () => null,
      loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }),
    };
  };
  inject();
  const preview = await controller.previewMerge(docs.fileB!, "fileB");
  eq(preview.ackBlocked, "outstanding", "one other file is still unreconciled");
  eq(preview.outstandingOthers, 1, "…exactly one");
  await controller.commitMerge(preview, {});
  eq(seen(controller).behind, 1, "the count is what remains AFTER the merge, not before");
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "the merged rows are here");
}

section("[sync] a raw error never reaches the banner, only the tooltip");
{
  // The diff promotes `status.message` to an app-wide banner, where "TypeError: Failed to fetch"
  // is not something a person can act on. The sentence and the diagnostic are now separate fields.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.provider = { list: async () => files0 };
  const files0: SnapshotMeta[] = [];
  c.engine = { list: async () => { throw new TypeError("Failed to fetch"); }, getSessionFileId: () => null };
  c.codec = {};
  await controller.syncNow().catch(() => {});
  const st = controller.getStatus();
  ok(!/TypeError/.test(st.message ?? ""), `the banner sentence is human: ${st.message}`);
  ok(/Failed to fetch/.test(st.detail ?? ""), "…and the raw text is kept as detail");
}

section("[startup] an automatic apply still reports the OTHER files left to load");
{
  // The auto-apply lane was only ever tested with a single peer file, so a bug that dropped the
  // remaining count went unnoticed: with the post-write listing failing, `behind` became
  // "unknown", which renders as NO notice at all — hiding a file the push guard would then refuse
  // and turning a free fast-forward into a merge.
  const build = async () => {
    const store = await deviceWith([tx("local-1")], 3);
    await store.markSynced(store.getState().version);
    await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
    const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
    // fileB is a pure addition (auto-appliable); fileC is a different device's file we've never read.
    const files = [meta("fileB", 9, "tablet"), meta("fileC", 8, "phone")];
    return { store, doc, files };
  };

  // (a) everything reachable: the count must be the OTHER file.
  {
    const { store, doc, files } = await build();
    const { controller } = withFolder(store, files, { fileB: doc, fileC: doc });
    eq((await controller.startupCheck()).kind, "applied", "the pure addition is applied");
    eq(seen(controller).behind, 1, "…and the untouched peer file is still reported");
  }

  // (b) the post-write listing fails: it must fall back to the known-good figure, never to unknown.
  {
    const { store, doc, files } = await build();
    const controller = new SyncController(store);
    let calls = 0;
    const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
    builtForItsFolder(controller);
    c.engine = {
      list: async () => {
        calls += 1;
        if (calls > 2) throw new Error("rate limited"); // applyRemote's own re-listing
        return files;
      },
      getSessionFileId: () => null,
      loadFile: async (m: { id: string }) => ({ doc, meta: files.find((f) => f.id === m.id) }),
    };
    c.provider = { list: async () => files };
    c.codec = {};
    eq((await controller.startupCheck()).kind, "applied", "the apply still succeeds");
    eq(seen(controller).behind, 1, "…and the outstanding file is NOT hidden");
    ok(!seen(controller).unreachable, "…nor is a successful download called unreachable");
  }
}

section("[sync] a successful push clears the offline flag");
{
  // The other half of what the "clears the offline flag" test claims to cover: `runSync`'s own
  // paths. Reverting those clears used to leave the whole suite green.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.provider = { list: async () => { throw new Error("offline"); } };
  c.engine = { list: async () => { throw new Error("offline"); }, getSessionFileId: () => null };
  c.codec = {};
  await controller.startupCheck(30);
  eq(seen(controller).unreachable, true, "the offline launch sets the flag");
  // Now reachable and nothing to send (a clean device): runSync's "nothing to sync" path.
  await store.markSynced(store.getState().version);
  c.engine = { list: async () => [meta("fileB", 2, "tablet")], getSessionFileId: () => null };
  c.provider = { list: async () => [meta("fileB", 2, "tablet")] };
  await controller.syncNow().catch(() => {});
  eq(seen(controller).unreachable, false, "a successful listing clears it, even with nothing to send");
}

section("[startup] the count is recomputed AFTER the write, not carried over from before it");
{
  // The mutation audit's headline gap: nothing distinguished a post-write recount from the
  // caller's pre-write figure, so the whole mechanism could have been deleted silently. A replace
  // RESETS the seen-log, which resurrects a previously acknowledged file — so any number measured
  // before the write can report 0 while a file sits unread.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  // fileC was merged earlier: it is in the seen-log, so a PRE-write count excludes it.
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 5, data: {} as never },
    { dirty: true, seenSnapshotKey: "fileC@5" },
  );
  await store.markSynced(store.getState().version);
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet"), meta("fileC", 5, "phone")];
  const controller = new SyncController(store);
  let calls = 0;
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    // checkRemote's listing succeeds; applyRemote's own re-listing fails, which forces the
    // watermark to be HELD — the only state where the resurrected file still counts (otherwise
    // the advanced watermark legitimately supersedes it).
    list: async () => {
      calls += 1;
      if (calls > 1) throw new Error("rate limited");
      return files;
    },
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: files[0] }),
  };
  c.provider = { list: async () => files };
  c.codec = {};
  const remote = await controller.checkRemote();
  eq(remote?.outstandingOthers, 0, "before the write, fileC is excluded — it is in the seen-log");
  await controller.applyRemote(remote!.doc, remote!.fileId, remote!.outstandingOthers, remote!.base, {
    listing: remote!.listing,
  });
  // The replace reset the log to [fileB@9] and held the watermark, so fileC is unincorporated
  // again — and must be counted.
  eq(store.getState().settings.seenSnapshots?.join(","), "fileB@9", "the replace reset the log");
  eq(seen(controller).behind, 1, "the published count reflects POST-write state, not the pre-write 0");
}

section("[startup] a decode failure is not reported as an unreachable folder");
{
  // Restoring the pre-fix `unreachable: true` here used to leave the suite green.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => { throw new Error("decrypt failed: bad MAC"); },
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  eq((await controller.startupCheck()).kind, "review", "an unreadable snapshot needs a human");
  eq(seen(controller).unreachable, false, "the folder listed fine — this is not a network fault");
  eq(seen(controller).behind, 1, "…and the count from that listing stands");
  // Reported through `problem`, not `message`: the check leaves `phase` alone, and the shell's
  // error branch is keyed on `phase === "error"` — so a sentence in `message` reached a tooltip
  // and nowhere else.
  ok(/Couldn't read the newest snapshot/.test(controller.getStatus().problem?.text ?? ""), "the sentence names the real problem");
}

section("[sync] a successful push records what the folder held afterwards");
{
  // Deleting the post-push observation used to leave the suite green.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.saveTransaction(tx("to-push")); // dirty, so runSync actually pushes
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; sessionVerified: boolean; keyringEnsured: boolean };
  builtForItsFolder(controller);
  let pushed = 0;
  c.engine = {
    list: async () => [],
    getSessionFileId: () => null,
    setSessionFileId: () => {},
    push: async () => {
      pushed += 1;
      return meta("mine", store.getState().version + 1, store.getState().settings.deviceId);
    },
    prune: async () => 0,
  };
  c.provider = { list: async () => [], listKeyrings: async () => [] };
  c.codec = {};
  c.sessionVerified = true; // skip the DEK backstop, which needs a real provider
  c.keyringEnsured = true;
  await controller.syncNow().catch(() => {});
  eq(pushed, 1, "it pushed");
  eq(seen(controller).behind, 0, "…and recorded the post-push listing as the observation");
  ok(!!seen(controller).at, "…with the moment it was taken");
}

section("[startup] a merge is stamped with the moment its listing was taken, not the moment OK was clicked");
{
  // The review modal can sit open for minutes. Publishing the count under `new Date()` claimed a
  // freshness no check had: "checked just now" against a folder last looked at before lunch.
  const store = await deviceWith([tx("local-1")], 3);
  const files = [meta("fileA", 4, "phone"), meta("fileB", 5, "tablet")];
  const docs: Record<string, SnapshotDoc> = {
    fileA: { schemaVersion: SCHEMA.version, version: 4, data: { transactions: [tx("from-A")] } as never },
    fileB: { schemaVersion: SCHEMA.version, version: 5, data: { transactions: [tx("from-B")] } as never },
  };
  const stamped = new SyncController(store);
  builtForItsFolder(stamped);
  (stamped as unknown as { engine: unknown }).engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }),
  };
  const preview = await stamped.previewMerge(docs.fileB!, "fileB");
  ok(!!preview.listing?.at, "the preview carries the moment it looked");
  await new Promise((r) => setTimeout(r, 5)); // the user reads the diff
  await stamped.commitMerge(preview, {});
  eq(seen(stamped).at, preview.listing?.at, "the observation keeps the LISTING's timestamp");
}

section("[sync] a push that loses the race still records what the other device published");
{
  // The TOCTOU branch reported the conflict and said nothing about the listing that proved it, so
  // the shell kept whatever count it had — often 0 — while a file it had never read sat there.
  // (In the WINNING lane every other file is below the new watermark by construction, so the only
  // post-push listing that can carry a real number is this one.)
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.saveTransaction(tx("to-push")); // dirty, so runSync actually pushes
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; sessionVerified: boolean; keyringEnsured: boolean };
  builtForItsFolder(controller);
  let listed = 0;
  let pushedVersion = 0;
  c.engine = {
    // Empty before the push; a rival's file at our own version after it — the race we lost.
    list: async () => (++listed === 1 ? [] : [meta("fileRival", pushedVersion, "tablet")]),
    getSessionFileId: () => null,
    setSessionFileId: () => {},
    push: async () => {
      pushedVersion = store.getState().version + 1;
      return meta("mine", pushedVersion, store.getState().settings.deviceId);
    },
    prune: async () => 0,
  };
  c.provider = { list: async () => [], listKeyrings: async () => [] };
  c.codec = {};
  c.sessionVerified = true;
  c.keyringEnsured = true;
  await controller.syncNow().catch(() => {});
  ok(listed >= 2, "it re-listed after pushing");
  ok(/Sync conflict/.test(controller.getStatus().message ?? ""), "the conflict is reported");
  eq(seen(controller).behind, 1, "…and so is the rival file we have never read");
}

section("[sync] a successful push dates the pill from the listing taken AFTER it");
{
  // The count itself can't move here — the push guard only lets us publish when nothing is
  // outstanding, and everything else is below the new watermark — so what the post-push
  // observation carries is FRESHNESS. Without it "checked at" is stamped from the pre-push
  // listing, which is older than the folder we just wrote to.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.saveTransaction(tx("to-push"));
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; sessionVerified: boolean; keyringEnsured: boolean };
  builtForItsFolder(controller);
  let pushedAt = "";
  c.engine = {
    list: async () => [],
    getSessionFileId: () => null,
    setSessionFileId: () => {},
    push: async () => {
      await new Promise((r) => setTimeout(r, 5)); // uploads take time; the pre-push look is now old
      pushedAt = new Date().toISOString();
      return meta("mine", store.getState().version + 1, store.getState().settings.deviceId);
    },
    prune: async () => 0,
  };
  c.provider = { list: async () => [], listKeyrings: async () => [] };
  c.codec = {};
  c.sessionVerified = true;
  c.keyringEnsured = true;
  await controller.syncNow().catch(() => {});
  eq(controller.getStatus().phase, "ready", "the push went through");
  eq(seen(controller).behind, 0, "…with nothing left outstanding");
  ok((seen(controller).at ?? "") >= pushedAt, "…and dated from after the upload, not before it");
}

section("[startup] a dropped download and an unreadable snapshot get different sentences");
{
  // Both are read failures with a good listing, but only one is the user's connection. Collapsing
  // them told an offline user their peer's file was corrupt.
  const build = async () => {
    const store = await deviceWith([tx("local-1")], 3);
    await store.markSynced(store.getState().version);
    await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
    return store;
  };
  const files = [meta("fileB", 9, "tablet")];
  const run = async (thrown: unknown): Promise<string> => {
    const controller = new SyncController(await build());
    const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
    builtForItsFolder(controller);
    c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => { throw thrown; } };
    c.provider = { list: async () => files, download: async () => new Uint8Array() };
    c.codec = {};
    eq((await controller.startupCheck()).kind, "review", "either way a human decides");
    return controller.getStatus().problem?.text ?? "";
  };
  ok(/check your connection/.test(await run(new TypeError("Failed to fetch"))), "a dropped download blames the connection");
  ok(/still be uploading/.test(await run(new Error("decrypt failed"))), "an unreadable snapshot does not");
}

section("[startup] an apply is never started once the run has been abandoned");
{
  // `Promise.race` cannot cancel: without the flag the losing run reached the auto-apply lane and
  // replaced the user's data after the overlay had already gone away.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]); // a pure addition: auto-appliable
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    // The read outlives the deadline, so the decision below happens on an abandoned run.
    loadFile: async () => { await new Promise((r) => setTimeout(r, 30)); return { doc, meta: files[0] }; },
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  const res = await controller.startupCheck(10);
  eq(res.kind, "unavailable", "the caller was told we timed out");
  await new Promise((r) => setTimeout(r, 60)); // let the losing run finish
  ok(!store.getState().transactions.some((t) => t.id === "from-B"), "nothing was applied behind the user's back");
}

section("[ui] the shell's readings of lastCheck");
{
  // Rendered by the shell and covered by nothing until these: every mutation of them survived.
  eq(readLastCheck(undefined).behind, 0, "never looked → nothing to report");
  eq(readLastCheck(undefined).unreachable, false, "…and not a failure either");
  eq(readLastCheck(undefined).checkedAt, null, "…and no 'checked at' to show");
  const good = readLastCheck({ at: "2026-01-01T00:00:00.000Z", behind: 2 });
  eq(good.behind, 2, "a successful look reports its count");
  eq(good.unreachable, false, "…is not a failure");
  eq(good.checkedAt, "2026-01-01T00:00:00.000Z", "…and licenses a 'checked at'");
  const bad = readLastCheck({ at: "2026-01-01T00:00:00.000Z", unreachable: true });
  eq(bad.unreachable, true, "a failed look is a failure");
  eq(bad.behind, 0, "…claims no count");
  eq(bad.checkedAt, null, "…and must NOT render as 'Synced · 00:00' — we never saw the folder");
}

section("[ui] every failure reaches the user as a sentence");
{
  const offlineText = humanError(new TypeError("Failed to fetch"));
  ok(/check your connection/.test(offlineText), "offline is named as offline");
  // This funnel also carries FX refreshes and backup restores, so it must not blame one service.
  ok(!/Drive|Google/.test(offlineText), `…without blaming a service that may not be involved: ${offlineText}`);
  ok(/sign-in expired/.test(humanError(new SignInRequiredError("nope"))), "an expired session says so");
  eq(humanError(new RangeError("Version 4 is older than 5")), "Version 4 is older than 5", "our own errors are already sentences, subclass or not");
  eq(humanError("plain string"), "plain string", "a non-Error still says something");
}

section("[startup] a listing that SUCCEEDED is not retracted by a slow download");
{
  // The count and "the folder is unreachable" came from two different moments: `note()` published
  // a true count from a listing that worked, then the deadline overwrote it with `unreachable`,
  // which reads as behind:0. The overlay drops on that same tick, so the user starts editing with
  // the "1 snapshot to load" warning gone and a false "you're offline" in its place — the exact
  // outcome the gate exists to prevent.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => files, // the folder answers immediately…
    getSessionFileId: () => null,
    loadFile: async () => { await new Promise((r) => setTimeout(r, 40)); return null; }, // …the download does not
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  eq((await controller.startupCheck(10)).kind, "unavailable", "the caller is told we gave up waiting");
  eq(seen(controller).unreachable, false, "but we DID see the folder — saying otherwise is a falsehood");
  eq(seen(controller).behind, 1, "…and the warning the user needs still stands");
}

section("[startup] a sign-in that expires mid-download doesn't erase the count either");
{
  // Worse than the timeout: nothing repairs this one. The shell's gate is spent, so an erased
  // count stays erased for the whole session.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => { throw new SignInRequiredError("token expired"); },
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  eq((await controller.startupCheck()).kind, "unavailable", "sign-in is a transport failure");
  eq(controller.getStatus().needsAuth, true, "…and the user is told what to fix");
  eq(seen(controller).unreachable, false, "the listing still happened");
  eq(seen(controller).behind, 1, "…so what is at stake is still on screen");
}

section("[startup] a folder we never reached IS reported as unreachable");
{
  // The other side of the same rule — the guard must not swallow a real offline case.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = { list: async () => { throw new TypeError("Failed to fetch"); }, getSessionFileId: () => null };
  c.provider = { list: async () => { throw new TypeError("Failed to fetch"); } };
  c.codec = {};
  eq((await controller.startupCheck()).kind, "unavailable", "we could not look");
  eq(seen(controller).unreachable, true, "…and we say so");
}

section("[startup] a dead run cannot republish its count over what the user has since done");
{
  // `note()` guards the run's own writes, but `checkRemote` published from INSIDE the download —
  // so the run that lost the race came back minutes later and reinstated its pre-download count
  // over a folder the user had meanwhile reconciled by hand: a permanent false "1 to load", and a
  // Review button that re-opens a file already applied.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  let release: (() => void) | null = null;
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => {
      await new Promise<void>((r) => { release = r; }); // held open past the deadline
      return { doc, meta: files[0] };
    },
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  eq((await controller.startupCheck(10)).kind, "unavailable", "the caller moved on");
  // The user reconciles by hand; THIS is the current truth.
  (controller as unknown as { set: (p: object) => void }).set({ lastCheck: { at: "TRUTH", behind: 0 } });
  release!();
  await new Promise((r) => setTimeout(r, 30)); // let the dead run finish
  eq(seen(controller).behind, 0, "the dead run did not overwrite it");
  eq(seen(controller).at, "TRUTH", "…the standing observation is still the live one");
}

section("[startup] a problem carries its own diagnostic, and both retire together");
{
  // The raw text used to live in the shared `detail`, which nothing cleared when the problem was
  // resolved — so "decrypt failed: bad MAC" re-attached itself to whatever notice showed next.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  let broken = true;
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => {
      if (broken) throw new Error("decrypt failed: bad MAC");
      return { doc, meta: files[0] };
    },
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  await controller.startupCheck();
  ok(/bad MAC/.test(controller.getStatus().problem?.detail ?? ""), "the diagnostic travels WITH the sentence");
  eq(controller.getStatus().detail, undefined, "…not in the shared field, where it would outlive it");
  broken = false;
  await controller.startupCheck();
  eq(controller.getStatus().problem, undefined, "a check that worked retires the problem");
}

section("[sync] a diagnostic never outlives the message it explains");
{
  // `detail` is the raw text behind the CURRENT sentence. Left standing, it gets read as the
  // explanation of a later, unrelated one.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.saveTransaction(tx("to-push"));
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; sessionVerified: boolean; keyringEnsured: boolean };
  builtForItsFolder(controller);
  let offline = true;
  c.engine = {
    list: async () => { if (offline) throw new TypeError("Failed to fetch"); return []; },
    getSessionFileId: () => null,
    setSessionFileId: () => {},
    push: async () => meta("mine", store.getState().version + 1, store.getState().settings.deviceId),
    prune: async () => 0,
  };
  c.provider = { list: async () => [], listKeyrings: async () => [] };
  c.codec = {};
  c.sessionVerified = true;
  c.keyringEnsured = true;
  await controller.syncNow().catch(() => {});
  ok(/Failed to fetch/.test(controller.getStatus().detail ?? ""), "the failure left a diagnostic");
  offline = false;
  await controller.syncNow().catch(() => {});
  eq(controller.getStatus().phase, "ready", "the retry worked");
  eq(controller.getStatus().detail, undefined, "…and took the old diagnostic with it");
}

section("[ui] one problem, one next step — never the same thing twice");
{
  // Both of these pairs fired in the running app: the push guard sets `phase:error` only when it
  // has ALREADY recorded a listing with behind >= 1, and a startup `problem` is only ever set
  // inside the behind > 0 branch. Two amber banners, two buttons, one situation.
  const base = { phase: "ready" as const };
  const guardRefused = syncSituation({
    ...base,
    phase: "error",
    message: "Your other devices have newer changes. Tap Pull latest to review them before this device sends its own.",
    lastCheck: { at: "T", behind: 2 },
  });
  eq(guardRefused.notices.length, 1, "the refusal and the count are ONE banner");
  ok(/2 snapshots still to load/.test(guardRefused.notices[0]!.text), "…and the count survives the fold");
  eq(guardRefused.notices[0]!.action.kind, "review", "…under the action that actually resolves it");

  const readFailed = syncSituation({
    ...base,
    problem: { text: "Couldn't read the newest snapshot from your other device.", detail: "bad MAC" },
    lastCheck: { at: "T", behind: 1 },
  });
  eq(readFailed.notices.length, 1, "a failed read plus its count is one banner too");
  eq(readFailed.notices[0]!.title, "bad MAC", "…with its own diagnostic on hover");
  eq(readFailed.pill.title, "Couldn't read the newest snapshot from your other device.",
     "the pill explains itself from the SAME fact, not from a stale message");

  const stillBoth = syncSituation({
    ...base,
    phase: "error",
    message: "Sync conflict: another device synced at the same time. Tap Pull latest to combine the two.",
    needsAuth: true,
  });
  eq(stillBoth.notices.length, 1, "an expired sign-in under an error banner is not a second banner");

  const applied = syncSituation({ ...base, appliedVersion: 9, lastCheck: { at: "T", behind: 1 } });
  eq(applied.notices.length, 2, "but 'we loaded your data' is a DIFFERENT fact and still shows");
  eq(applied.notices[0]!.key, "applied", "…first, because it explains what just changed");
  eq(syncSituation({ ...base, appliedVersion: 9 }, { dismissedApplied: 9 }).notices.length, 0, "…and it dismisses");
}

section("[ui] a locked vault is never offered a review it cannot run");
{
  // Keyed on the frozen startup RESULT, re-locking after the check left "Review now" as the only
  // offer — and it dead-ends in `new Error("sync not ready")`, shown to the user verbatim.
  const locked = syncSituation({ phase: "locked", lastCheck: { at: "T", behind: 1 } });
  eq(locked.notices.length, 1, "one next step");
  eq(locked.notices[0]!.action.label, "Unlock", "…and it is the one that can actually be done");
  const ready = syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 1 } });
  eq(ready.notices[0]!.action.label, "Review now", "an unlocked device still goes to review");
}

section("[ui] the pill only claims 'synced' about a look that happened");
{
  const never = syncSituation({ phase: "ready" });
  eq(never.pill.label, "Not checked yet", "a device that never looked says so");
  const looked = syncSituation({ phase: "ready", lastCheck: { at: "2026-01-01T09:30:00.000Z", behind: 0 } },
    { formatTime: () => "09:30" });
  eq(looked.pill.label, "Synced · 09:30", "…and one that did is dated from the look");
  const failed = syncSituation({ phase: "ready", lastCheck: { at: "2026-01-01T09:30:00.000Z", unreachable: true } });
  eq(failed.pill.label, "Offline", "a look that FAILED is not a sync time");

  // Something typed here is waiting to go out (BUG-141): "Synced" would say it has gone.
  const at = "2026-01-01T09:30:00.000Z";
  const waiting = (status: SyncStatus): string => syncSituation(status, { unsent: true }).pill.label;
  eq(waiting({ phase: "ready", lastCheck: { at, behind: 0 } }), "Not sent yet", "looked at, with something still to send");
  eq(syncSituation({ phase: "ready", lastCheck: { at, behind: 0 } }, { unsent: false, formatTime: () => "09:30" }).pill.label, "Synced \u00B7 09:30", "…and with nothing");
  eq(
    [
      waiting({ phase: "syncing", lastCheck: { at, behind: 0 } }),
      waiting({ phase: "ready", lastCheck: { at, behind: 2 } }),
      waiting({ phase: "ready", lastCheck: { at, unreachable: true } }),
      waiting({ phase: "ready" }),
      waiting({ phase: "ready", needsAuth: true }),
      waiting({ phase: "error", message: "x" }),
      waiting({ phase: "ready", problem: { text: "x" }, lastCheck: { at, behind: 0 } }),
      waiting({ phase: "locked", lastCheck: { at, behind: 0 } }),
      waiting({ phase: "no-vault" }),
      waiting({ phase: "local" }),
    ].join(", "),
    "Syncing…, Behind: 2 to load, Offline, Not checked yet, Not connected, Sync error, Check failed, Locked, No password, Local only",
    "everything else is said as before",
  );
}

section("[pull] a listing the caller has been holding keeps the caller's timestamp");
{
  // The confirm dialog can sit open for half an hour. Republishing its listing under `new Date()`
  // put a green "Synced · 14:30" over a folder last looked at 14:05 — with a file published at
  // 14:20 unread and unmentioned, because the old listing has never heard of it.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const old = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => { throw new TypeError("Failed to fetch"); }, // the in-apply re-listing blips
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: old[0] }),
  };
  c.codec = {};
  const takenAt = "2026-01-01T14:05:00.000Z";
  await controller.applyRemote(doc, "fileB", 0, undefined, { listing: { files: old, seq: 1, at: takenAt } });
  eq(seen(controller).at, takenAt, "the observation is dated from when the folder was SEEN");
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "…and the pull still applied");
}

section("[startup] a session that starts with no folder still gets a check for the one it picks");
{
  // The gate runs once per app start. Spending that on "there is no folder" meant the folder the
  // user connected a minute later was never checked at all — the moment it is MOST likely to hold
  // family data this device has never seen.
  const store = await deviceWith([tx("local-1")], 3);
  const controller = new SyncController(store);
  eq((await controller.startupCheck()).kind, "no-folder", "nothing to look at yet");
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  eq((await controller.startupCheck()).kind, "review", "…and once there is, it is checked");
  eq(seen(controller).behind, 1, "…with the count published");
}

section("[merge] our OWN deviceId is excused only up to the version this database reached");
{
  // The bound exists for cloned profiles: a copied IndexedDB keeps the deviceId while the data
  // diverges, so a twin that edited and pushed past us must still be reviewed. Exercised through
  // the controller, so it pins `ownBound` itself — the direct `unincorporatedFiles` tests build
  // `own` by hand and would pass with the bound removed entirely.
  const build = async (peerVersion: number) => {
    const store = await deviceWith([tx("local-1")], 3);
    await store.markSynced(store.getState().version);
    await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
    const mine = store.getState().settings.deviceId;
    const files = [meta("twin", peerVersion, mine)]; // same deviceId, different database
    const controller = new SyncController(store);
    const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
    builtForItsFolder(controller);
    c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
    c.provider = { list: async () => files, download: async () => new Uint8Array() };
    c.codec = {};
    await controller.startupCheck();
    return seen(controller).behind;
  };
  const at = (await deviceWith([tx("local-1")], 3)).getState().version;
  eq(await build(at), 0, "our own file at a version we have reached is ours — nothing to review");
  eq(await build(at + 5), 1, "a file with our id ABOVE our version is a TWIN's, and must be read");
}

section("[ui] the sentences the user actually reads");
{
  // No DOM harness, so nothing asserted a full sentence — and a refactor shipped "1 snapshot
  // hasn't from your other devices been loaded here yet" to every stale device.
  const one = syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 1 } }).notices[0]!;
  eq(one.text,
     "1 snapshot from your other devices hasn't been loaded here yet. Editing before loading it means merging later.",
     "singular reads as English");
  const many = syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 3 } }).notices[0]!;
  eq(many.text,
     "3 snapshots from your other devices haven't been loaded here yet. Editing before loading them means merging later.",
     "…and so does the plural");
  const lockedOne = syncSituation({ phase: "locked", lastCheck: { at: "T", behind: 1 } }).notices[0]!;
  eq(lockedOne.text,
     "1 snapshot from your other devices is waiting. Unlock to load it: editing before that means merging later.",
     "the locked sentence too");
  const lockedMany = syncSituation({ phase: "locked", lastCheck: { at: "T", behind: 2 } }).notices[0]!;
  ok(lockedMany.text.startsWith("2 snapshots from your other devices are waiting."), "…in both numbers");
  const auth = syncSituation({ phase: "ready", needsAuth: true }).notices[0]!;
  ok(/Google sign-in expired/.test(auth.text), "a proper noun keeps its capital letter");
}

section("[ui] a transport failure keeps the button its own sentence names");
{
  // Folding took the OTHER notice's action, so "click Reconnect to resume sync" arrived under a
  // button labelled "Review now" — a control the sentence never mentions, and one that cannot run
  // until the session is restored.
  const authError = syncSituation({
    phase: "error",
    needsAuth: true,
    message: "Google sign-in expired. Tap Reconnect to resume syncing.",
    lastCheck: { at: "T", behind: 1 },
  });
  eq(authError.notices.length, 1, "still one banner");
  eq(authError.notices[0]!.action.label, "Reconnect", "…and it offers what the sentence promises");
  ok(/1 snapshot still to load/.test(authError.notices[0]!.text),
     "…and still says what is at stake: the button it can't offer is not a reason to hide the count");

  // The offline next-step is dropped next to an error banner, and nothing is invented in its place.
  const offline = syncSituation({
    phase: "error",
    message: "Sync conflict: another device synced at the same time. Tap Pull latest to combine the two.",
    lastCheck: { at: "T", unreachable: true },
  });
  eq(offline.notices.length, 1, "an unreachable folder is not a second banner");
  ok(!/0 snapshots/.test(offline.notices[0]!.text), "…and no count is folded in when there is none");
}

section("[ui] a device that cannot see the folder is told so, on its own");
{
  const offline = syncSituation({ phase: "ready", lastCheck: { at: "T", unreachable: true } });
  eq(offline.notices.length, 1, "one notice");
  eq(offline.notices[0]!.tone, "slate", "…quieter than a problem: nothing is wrong with the data");
  ok(/saved on this device/.test(offline.notices[0]!.text), "…and it says the work is safe");
  eq(offline.pill.label, "Offline", "the pill agrees with it");
  eq(offline.pill.tone, "idle", "…in the same quiet voice as its banner, not a louder one");
}

section("[ui] a locked device is never told to Reconnect");
{
  // Settings shows no Reconnect control while locked — that row needs ready/syncing/error — so
  // naming it sends the user to a screen that cannot do it.
  const locked = syncSituation({ phase: "locked", needsAuth: true });
  eq(locked.notices[0]!.action.label, "Unlock", "locked: unlock first");
  ok(/locked/.test(locked.notices[0]!.text), "…and the sentence says why");
  const ready = syncSituation({ phase: "ready", needsAuth: true });
  eq(ready.notices[0]!.action.label, "Reconnect", "unlocked: reconnect");
}

section("[ui] a locked device is not offered a retry it cannot run either");
{
  // Same rule as the two branches above, applied to the problem banner: "Try again" reaches
  // `checkRemote`, which throws a developer string while the vault is locked.
  const locked = syncSituation({
    phase: "locked",
    problem: { text: "Couldn't read the newest snapshot from your other device.", detail: "bad MAC" },
  });
  eq(locked.notices[0]!.action.label, "Unlock", "…so it asks for the unlock instead");
}

section("[startup] a failure BEFORE we look is not blamed on the folder");
{
  // The first thing the run does is read local bookkeeping. When THAT throws, the folder has not
  // been asked anything — telling the user "couldn't reach the shared folder" sends them to check
  // a connection that is fine, over a problem that isn't theirs.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; store: { persistedSyncState: () => Promise<unknown> } };
  builtForItsFolder(controller);
  c.engine = { list: async () => [], getSessionFileId: () => null };
  c.provider = { list: async () => [] };
  c.codec = {};
  const real = c.store.persistedSyncState.bind(c.store);
  c.store.persistedSyncState = async () => { throw new Error("IndexedDB: UnknownError"); };
  eq((await controller.startupCheck()).kind, "unavailable", "the check could not run");
  eq(controller.getStatus().lastCheck, undefined, "…and it makes NO claim about the folder");
  c.store.persistedSyncState = real;
}

section("[startup] a deadline reached before we even look claims nothing either");
{
  // Same rule on the timeout path: the run stalled on local bookkeeping, so the folder was never
  // asked. "Couldn't reach the shared folder" would be a guess dressed as an observation.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; store: { persistedSyncState: () => Promise<unknown> } };
  builtForItsFolder(controller);
  c.engine = { list: async () => [], getSessionFileId: () => null };
  c.provider = { list: async () => [] };
  c.codec = {};
  const real = c.store.persistedSyncState.bind(c.store);
  c.store.persistedSyncState = () => new Promise(() => {}); // never settles
  eq((await controller.startupCheck(10)).kind, "unavailable", "we gave up waiting");
  eq(controller.getStatus().lastCheck, undefined, "…having looked at nothing, we say nothing");
  c.store.persistedSyncState = real;
}

section("[startup] the auto-applied write is refused if the user has typed since");
{
  // The design deliberately lets this write land AFTER the deadline — nothing can cancel it. The
  // only thing standing between "the overlay dropped, so I started typing" and losing that row is
  // the `expect` fingerprint handed to `applyRemote`. Removing it left the suite green while a
  // probe watched a typed row disappear under a green "Loaded the latest changes (v9)".
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]); // a pure addition: auto-appliable
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  let release: (() => void) | null = null;
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: files[0] }),
  };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  // Hold the WRITE open past the deadline: the decision was made while the gate still owned the
  // screen, the write lands after the user got it back.
  const realApply = store.applyDocument.bind(store);
  store.applyDocument = async (...args: Parameters<typeof store.applyDocument>) => {
    await new Promise<void>((r) => { release = r; });
    return realApply(...args);
  };
  const res = controller.startupCheck(10);
  eq((await res).kind, "unavailable", "the caller gave up waiting");
  await store.saveTransaction(tx("typed-after-overlay")); // the user has the app back
  release!();
  await new Promise((r) => setTimeout(r, 30));
  store.applyDocument = realApply;
  ok(store.getState().transactions.some((t) => t.id === "typed-after-overlay"), "what they typed is still here");
  eq(controller.getStatus().appliedVersion, undefined, "…and nothing claims to have loaded over it");
}

section("[ui] which outcomes give the check slot back");
{
  // One check per app start — but two outcomes checked NOTHING and must not spend it.
  eq(refundsCheckSlot("no-folder", "full"), true, "no folder: the one the user picks next still needs a check");
  eq(refundsCheckSlot("unavailable", "locked"), true, "a locked run that failed: the unlock still owes us one");
  eq(refundsCheckSlot("unavailable", "full"), false,
     "a failed FULL run keeps it: an offline device flips syncing→error constantly, and re-arming put the app behind the overlay every few seconds");
  eq(refundsCheckSlot("review", "full"), false, "a real answer spends it");
  eq(refundsCheckSlot("applied", "full"), false, "…as does a successful apply");
  eq(refundsCheckSlot("up-to-date", "full"), false, "…and finding nothing new");
}

section("[ui] an expired sign-in is never silent, however far behind we are");
{
  // `behind` outranked `needsAuth`, so a device that was BOTH behind and disconnected was offered
  // "Review now" — which re-throws the same sign-in error — and never told why it failed.
  const both = syncSituation({ phase: "ready", needsAuth: true, lastCheck: { at: "T", behind: 2 } });
  eq(both.notices.length, 1, "one notice");
  ok(/Google sign-in expired/.test(both.notices[0]!.text), "…it names the disconnection");
  ok(/2 snapshots/.test(both.notices[0]!.text), "…and what is waiting behind it");
  eq(both.notices[0]!.action.label, "Reconnect", "…and offers the step that unblocks both");
}

section("[pull] the post-write count comes from OUR listing, not the one the caller was holding");
{
  // The caller's listing is a fallback for when our own re-listing fails — not a preference. It
  // predates the write, so a file that arrived while the diff sat open is missing from it, and a
  // file the write incorporated is still in it.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const fileB = meta("fileB", 9, "tablet");
  const stale = { files: [fileB, meta("fileC", 12, "phone")], at: "2026-01-01T14:05:00.000Z" };
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => [fileB], // fileC was pruned away in the meantime
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: fileB }),
  };
  c.codec = {};
  await controller.applyRemote(doc, "fileB", 0, undefined, { listing: stale });
  eq(seen(controller).behind, 0, "the count is what the folder holds NOW");
  ok(seen(controller).at !== stale.at, "…dated from our own look, not the caller's older one");
}

section("[pull] a listing is dated when the folder answers, not when the download finishes");
{
  // Stamping after the download overstates freshness by however long the transfer took — on a bad
  // link, minutes — and that stamp is what a later write publishes as "checked at".
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; codec: unknown };
  builtForItsFolder(controller);
  let downloadStarted = "";
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => {
      downloadStarted = new Date().toISOString();
      await new Promise((r) => setTimeout(r, 25)); // a slow link
      return { doc, meta: files[0] };
    },
  };
  c.codec = {};
  const remote = await controller.checkRemote();
  ok(!!remote, "there was something to check");
  ok(/^\d{4}-\d{2}-\d{2}T/.test(remote!.listing?.at ?? ""), "the listing carries a real timestamp");
  ok((remote!.listing?.at ?? "") <= downloadStarted, "…dated from before the download, not after it");
}

section("[pull] the newest FILES are recounted against the newest STATE");
{
  // Two half-truths used to fight over one field. The caller's listing predates the dialog, so it
  // has never heard of anything published since — recounting it alone retired a real "2 to load"
  // warning. But the standing count predates the WRITE, so keeping it nagged the user about the
  // very file they had just merged. Neither is the answer: the newest file set, recounted against
  // the state we now have.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  await store.saveTransaction(tx("mine-unsynced")); // dirty, so the gate reviews rather than auto-applies
  const fileB = meta("fileB", 9, "tablet");
  const fileC = meta("fileC", 12, "phone"); // published while the dialog sat open
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  let listing = [fileB, fileC];
  c.engine = {
    list: async () => { if (listing.length === 0) throw new TypeError("Failed to fetch"); return listing; },
    getSessionFileId: () => null,
    loadFile: async () => ({ doc, meta: fileB }),
  };
  c.provider = { list: async () => listing, download: async () => new Uint8Array() };
  c.codec = {};
  await controller.startupCheck(); // a real look: two files outstanding
  eq(seen(controller).behind, 2, "both are waiting");
  listing = []; // …and now our own re-listing blips, so the write falls back to the caller's set
  await controller.applyRemote(doc, "fileB", 0, undefined, {
    listing: { files: [fileB], seq: 1, at: "2026-01-01T14:05:00.000Z" }, // the pre-dialog set, without fileC
  });
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "the pull applied");
  eq(seen(controller).behind, 1,
     "the merged file drops out (new state) and the one published since is still counted (newest files)");
}

section("[pull] the PUBLISHED timestamp is the listing's, not the download's");
{
  // Two stamps for one look: `listing.at` was taken when the folder answered, but what reached
  // `lastCheck` was `observed()`'s default — computed after `loadFile` returned.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 9, (t) => [...t, tx("from-B")]);
  const files = [meta("fileB", 9, "tablet")];
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async () => { await new Promise((r) => setTimeout(r, 25)); return { doc, meta: files[0] }; },
  };
  c.codec = {};
  const remote = await controller.checkRemote();
  eq(seen(controller).at, remote!.listing?.at, "one look, one timestamp — the folder's own");
}

section("[ui] the pill's colour is part of what it says");
{
  // `tone` is what the header text and the Settings badge are painted from. Nothing asserted it,
  // so a green "Behind — 2 to load" beside an amber banner passed the suite.
  eq(syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 2 } }).pill.tone, "warn",
     "being behind is a warning, whatever else is true");
  eq(syncSituation({ phase: "error", message: "x" }).pill.tone, "bad", "an error is worse");
  eq(syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 0 } }).pill.tone, "ok", "level is fine");
  eq(syncSituation({ phase: "ready" }).pill.tone, "idle", "never looked is neither");
  eq(syncSituation({ phase: "syncing", lastCheck: { at: "T", behind: 0 } }).pill.tone, "ok", "a plain push is fine");
  // A push in progress must not out-shout anything that is actually wrong.
  const busyAuth = syncSituation({ phase: "syncing", needsAuth: true });
  eq(busyAuth.pill.tone, "warn", "…but not while the session is expired");
  eq(busyAuth.pill.label, "Not connected", "…and the pill says which problem");
  const busyProblem = syncSituation({ phase: "syncing", problem: { text: "Couldn't read it.", detail: "x" } });
  eq(busyProblem.pill.tone, "warn", "…nor while a check failed");
  eq(busyProblem.pill.title, "Couldn't read it.", "…keeping the explanation on hover");
  // The colour NAME for each meaning is one decision, shared by the header and the badge.
  eq(SYNC_TONE_COLOR.warn, "amber", "warn is amber, everywhere");
  eq(SYNC_TONE_COLOR.bad, "red", "bad is red");
  eq(SYNC_TONE_COLOR.ok, "green", "ok is green");
  eq(SYNC_TONE_COLOR.idle, "slate", "idle is slate");
  const busyBehind = syncSituation({ phase: "syncing", lastCheck: { at: "T", behind: 2 } }).pill;
  eq(busyBehind.tone, "warn", "…but a push does not settle what is still unread");
  ok(/2 to load/.test(busyBehind.label), "…and the label says so too");
  // The same label is the Settings badge, so "no sync" states must say WHICH.
  eq(syncSituation({ phase: "locked" }).pill.label, "Locked", "a locked vault says so");
  eq(syncSituation({ phase: "no-vault" }).pill.label, "No password", "…and an unencrypted one says that");
  eq(syncSituation({ phase: "no-folder" }).pill.label, "Local only", "…and a folderless device that");
}

section("[sync] a merge is not followed by a nag about the file it just merged");
{
  // The other half of the same rule. A push landing between the preview and the commit publishes a
  // count taken BEFORE the merge; keeping it (because it is newer in time) told the user the file
  // they had just merged was still waiting.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("fileB", 9, "tablet")];
  const docs: Record<string, SnapshotDoc> = {
    fileB: { schemaVersion: SCHEMA.version, version: 9, data: { transactions: [tx("from-B")] } as never },
  };
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; codec: unknown };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => files,
    getSessionFileId: () => null,
    loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }),
  };
  c.codec = {};
  const preview = await controller.previewMerge(docs.fileB!, "fileB");
  // …a push attempt lists the folder again while the dialog is open, publishing a count taken
  // before the merge — and stamped LATER than the preview's listing.
  await controller.syncNow().catch(() => {});
  eq(seen(controller).behind, 1, "one file is waiting, correctly: nothing has been merged yet");
  await controller.commitMerge(preview, {});
  eq(seen(controller).behind, 0, "after the merge it is retired — not re-reported by the newer stamp");
  ok(store.getState().transactions.some((t) => t.id === "from-B"), "…and the rows are here");
}

section("[sync] the diagnostic never outlives its sentence, at ANY error site");
{
  // Three of the four `phase: "error"` writers cleared `detail` by hand and the fourth didn't, so
  // "TypeError: Failed to fetch" from a previous failure ended up as the tooltip on a vault
  // mismatch. Enforced in the one funnel every status write goes through.
  const store = await deviceWith([tx("local-1")], 3);
  const controller = new SyncController(store);
  const set = (p: object): void => (controller as unknown as { set: (p: object) => void }).set(p);
  set({ phase: "error", message: "first failure", detail: "TypeError: Failed to fetch" });
  eq(controller.getStatus().detail, "TypeError: Failed to fetch", "the diagnostic is kept with its sentence");
  set({ phase: "error", message: "a different failure entirely" });
  eq(controller.getStatus().detail, undefined, "…and does not survive into the next one");
  set({ phase: "error", message: "explained", detail: "the real reason" });
  eq(controller.getStatus().detail, "the real reason", "…while a message that brings its own keeps it");
}

section("[sync] a folder change is NOTICED, whoever makes it");
{
  // The old folder's count and "checked at" kept driving the UI. Hung off the phase refresh so it
  // covers a sibling tab's pick arriving through the settings row, not just this tab's picker.
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "OLD", folderName: "Old" } });
  const controller = new SyncController(store);
  const c = controller as unknown as {
    engine: unknown; provider: unknown; codec: unknown; engineFolderId: string | null; refreshPhase: () => void;
  };
  const files = [meta("fileB", 9, "tablet")];
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  c.engineFolderId = "OLD"; // what `rebuildEngine` records: the folder this engine talks to
  await controller.startupCheck();
  eq(seen(controller).behind, 1, "one file waiting in the old folder");
  await store.saveSettings({ drive: { folderId: "NEW", folderName: "New" } });
  c.refreshPhase();
  eq(controller.getStatus().lastCheck, undefined, "nothing is claimed about a folder we haven't looked at");
}

section("[sync] a folder switch can't be walked past by a look taken mid-switch");
{
  // A look at the folder can be under way when the folder changes: it asked the OLD folder for its
  // listing, and the answer arrives after the settings row names the NEW one. If the label came
  // from the settings row, that listing got filed under the NEW folder, after which the guard,
  // having already advanced, never fired again: the old folder's count kept driving the UI for
  // the rest of the session.
  //
  // (A look that STARTS after the row has changed no longer goes through the old engine at all:
  // it catches up first. See "[google/tabs]" in google.test.ts. So the window left is a look
  // already in flight, which is what this holds open. Locked, so the look is a listing only.)
  const store = await deviceWith([tx("local-1")], 3);
  await store.saveSettings({ drive: { folderId: "OLD", folderName: "Old" } });
  const controller = new SyncController(store);
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; engineFolderId: string | null };
  const files = [meta("fileB", 9, "tablet")];
  let release = (): void => {};
  const held = new Promise<void>((r) => (release = r));
  let asked = 0;
  c.engine = null;
  c.codec = null;
  c.provider = {
    list: async () => {
      asked++;
      await held;
      return files;
    },
  };
  c.engineFolderId = "OLD"; // what `rebuildEngine` records: the folder this tab talks to
  const look = controller.startupCheck();
  await new Promise((r) => setTimeout(r, 0));
  eq(asked, 1, "(a look is under way, waiting for the old folder's listing)");
  // The picker writes the new folder while that listing is still out.
  await store.saveSettings({ drive: { folderId: "NEW", folderName: "New" } });
  release();
  eq((await look).kind, "locked-behind", "the look finishes with what the old folder showed");
  eq(seen(controller).behind, 1, "…and it is still about the OLD folder");
  // Now the switch completes.
  c.engineFolderId = "NEW";
  c.provider = { list: async () => [] };
  (controller as unknown as { forgetOtherFolder: () => void }).forgetOtherFolder();
  eq(controller.getStatus().lastCheck, undefined, "the switch is noticed, not swallowed by the mid-switch look");
}

section("[sync] a wrong clock cannot change which listing wins");
{
  // Ordering is by SEQUENCE — which listing this device saw later — so the clock has no vote.
  // Ordering by timestamp cost four consecutive review rounds: a stamp is written by the same
  // clock that says what "now" is, so while the clock is wrong the two agree and nothing looks
  // amiss; the impossibility only appears after a correction, by which point the bad stamp is
  // stored and out-ranks every later look. The gate then reported "up-to-date" over an unread
  // snapshot — no overlay, no banner, straight into editing.
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const controller = new SyncController(store);
  const c = controller as unknown as {
    engine: unknown; provider: unknown; codec: unknown; engineFolderId: string | null;
    nowIso: () => string; newListing: (f: SnapshotMeta[]) => { files: SnapshotMeta[]; seq: number; at: string };
  };
  let files: SnapshotMeta[] = [];
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  c.codec = {};
  c.engineFolderId = "F1";
  const realNow = c.nowIso.bind(controller);
  c.nowIso = () => new Date(Date.parse(realNow()) + 60 * 60 * 1000).toISOString(); // an hour fast
  eq((await controller.startupCheck()).kind, "up-to-date", "the folder really is empty right now");
  c.nowIso = realNow; // NTP corrects it

  // The gate's own path: a later look wins.
  files = [meta("fileB", 99, "phone")];
  eq((await controller.startupCheck()).kind, "review", "a later look wins, whatever the clock did");
  eq(seen(controller).behind, 1, "…and the arrival is counted");

  // And the caller-stamped path — a listing handed over after a write, minted later than the one
  // recorded under the wrong clock. (This is the shape the gate's own path never exercises.)
  const doc = await peerDoc(store, 4, (t) => t);
  c.engine = { list: async () => { throw new TypeError("blip"); }, getSessionFileId: () => null };
  await controller.applyRemote(doc, "self", 0, undefined, { listing: c.newListing([]) });
  eq(seen(controller).behind, 0, "the newer listing retires the count");

  // And when the winner IS the one recorded under the wrong clock, its stamp is still not rendered
  // as a time that hasn't happened — the ordering ignores the clock, the display just refuses to
  // lie about it.
  c.nowIso = () => new Date(Date.parse(realNow()) + 60 * 60 * 1000).toISOString();
  files = [meta("fileC", 100, "tablet")];
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  c.provider = { list: async () => files, download: async () => new Uint8Array() };
  await controller.startupCheck(); // minted under the fast clock, so it is the newest listing
  c.nowIso = realNow;
  c.engine = { list: async () => { throw new TypeError("blip"); }, getSessionFileId: () => null };
  await controller.applyRemote(doc, "self", 0, undefined, {
    listing: { files: [], seq: 1, at: "2026-01-01T00:00:00.000Z" }, // older: the fast one still wins
  });
  eq(seen(controller).behind, 1, "the newest listing still decides the count");
  ok((seen(controller).at ?? "") <= new Date().toISOString(), "…but the stamp shown is never in the future");
}

section("[sync] the WINNER is what gets remembered, and an unminted sequence cannot claim to lead");
{
  // Two rules that only bite on the second observation, which is why neither was pinned:
  //  - remembering the loser would let a caller's old file set become the baseline for the next
  //    comparison, quietly discarding what the newest look had seen;
  //  - `applyRemote({ listing })` is public and `Listing` is exported, so a sequence this
  //    controller never minted can arrive. A too-high one would out-rank every real look FOREVER
  //    (the old timestamp scheme at least healed once wall time caught up).
  const store = await deviceWith([tx("local-1")], 3);
  await store.markSynced(store.getState().version);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const doc = await peerDoc(store, 4, (t) => t);
  const fileA = meta("fileA", 90, "tablet");
  const fileB = meta("fileB", 91, "phone");
  const controller = new SyncController(store);
  const c = controller as unknown as {
    engine: unknown; provider: unknown; codec: unknown; engineFolderId: string | null;
    newListing: (f: SnapshotMeta[]) => { files: SnapshotMeta[]; seq: number; at: string };
  };
  c.engine = { list: async () => [fileA, fileB], getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  c.provider = { list: async () => [fileA, fileB], download: async () => new Uint8Array() };
  c.codec = {};
  c.engineFolderId = "F1";
  // Two looks, so the remembered listing is demonstrably LATER than the ones handed over below.
  // (A failed download consumes a sequence without recording it — only relative order matters.)
  await controller.startupCheck();
  // A listing minted the way production mints them, held while a LATER look happens.
  const source = [fileA];
  const held = c.newListing(source);
  source.push(fileB); // the caller's array keeps moving; the listing is a snapshot, not a view
  eq(held.files.length, 1, "a listing is a copy of what the folder held, not a live reference");
  await controller.startupCheck();
  eq(seen(controller).behind, 2, "two files waiting");
  // From here every listing handed over is an older, partial one, and our own re-listing fails.
  c.engine = { list: async () => { throw new TypeError("blip"); }, getSessionFileId: () => null };
  await controller.applyRemote(doc, "self", 0, undefined, { listing: held });
  eq(seen(controller).behind, 2, "the newest look still decides, not the listing the caller was holding");
  await controller.applyRemote(doc, "self", 0, undefined, { listing: { files: [fileA], seq: 2, at: "2026-01-01T00:00:01.000Z" } });
  eq(seen(controller).behind, 2, "…and it is still the remembered one, not the last caller's");
  // A sequence from nowhere must not take over.
  await controller.applyRemote(doc, "self", 0, undefined, { listing: { files: [], seq: 1e9, at: "2026-01-01T00:00:02.000Z" } });
  eq(seen(controller).behind, 2, "an unminted sequence does not out-rank a real look");

  // …and it must not be able to BECOME the baseline either. With nothing remembered yet there is
  // nothing for it to lose to, so demoting it — rather than refusing it — is what stops it
  // refusing every real look afterwards.
  const fresh = new SyncController(store);
  const f = fresh as unknown as { engine: unknown; provider: unknown; codec: unknown; engineFolderId: string | null };
  f.engine = { list: async () => [fileA, fileB], getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  f.provider = { list: async () => [fileA, fileB], download: async () => new Uint8Array() };
  f.codec = {};
  f.engineFolderId = "F1";
  await fresh.applyRemote(doc, "self", 0, undefined, { listing: { files: [], seq: 1e9, at: "2026-01-01T00:00:03.000Z" } });
  await fresh.startupCheck();
  eq(seen(fresh).behind, 2, "a real look still lands on a controller that was handed a bogus sequence first");
  // …and a genuinely newer look still wins, so the clamp hasn't wedged anything.
  c.engine = { list: async () => [fileA], getSessionFileId: () => null, loadFile: async () => { throw new Error("x"); } };
  c.provider = { list: async () => [fileA], download: async () => new Uint8Array() };
  await controller.startupCheck();
  eq(seen(controller).behind, 1, "the folder moved on, and we can still see it");
}

// ---------------------------------------------------------------------------
// Provenance: a snapshot says which older files its data already holds.
// ---------------------------------------------------------------------------

/** A fresh device and a folder of four devices' last files, where each device pulled the previous
 *  one before publishing, so D@12 holds every row. `prov` is D@12's provenance, if any. */
async function fourDeviceFolder(prov?: unknown) {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("A", 3, "devA"), meta("B", 6, "devB"), meta("C", 9, "devC"), meta("D", 12, "devD")];
  const docs: Record<string, SnapshotDoc> = {};
  const rows: Transaction[] = [];
  for (const f of files) {
    rows.push(tx(`t-${f.id}`));
    docs[f.id] = { schemaVersion: SCHEMA.version, version: f.version, data: { transactions: [...rows] } as never };
  }
  if (prov !== undefined) docs.D.incorporated = prov as never;
  const { controller, inject } = withFolder(store as never, files, docs);
  /** One "Pull latest → Replace" round, as Settings runs it. */
  const pullReplace = async () => {
    inject();
    const r = (await controller.checkRemote())!;
    inject(); // applying tears the stub engine down via refreshPhase
    await controller.applyRemote(r.doc, r.fileId, r.outstandingOthers, r.base, { listing: r.listing });
    return r;
  };
  return { store, controller, inject, docs, pullReplace };
}

section("[provenance] a fresh device loading a snapshot that holds everyone's data is fully caught up");
{
  const { store, controller, pullReplace } = await fourDeviceFolder({ watermark: 9, seen: ["C@9"] });
  const r = await pullReplace();
  eq(r.fileId, "D", "the newest file is the one offered");
  eq(r.outstandingOthers, 0, "the dialog is told nothing else is outstanding");
  eq(seen(controller).behind, 0, "the pill reads 0 to load, not 3");
  const s = await store.persistedSyncState();
  eq(s.lastSyncedVersion, 12, "the watermark moves up to the loaded file");
  ok(!store.getState().dirty, "the device is clean, so autosave does not hit the push guard");
  eq(store.getState().transactions.length, 4, "every device's row is here");
}

section("[provenance] without it (older builds), the other devices' files stay outstanding");
{
  // Pinned so the change is visibly scoped: an old snapshot proves nothing about the files below
  // it, and treating it as if it did would skip a device that really is unread.
  const { store, controller, pullReplace } = await fourDeviceFolder();
  const r = await pullReplace();
  eq(r.outstandingOthers, 3, "three files are still unread");
  eq(seen(controller).behind, 3, "…and the pill says so");
  eq((await store.persistedSyncState()).lastSyncedVersion, 0, "the watermark is held");
}

section("[provenance] a snapshot that only holds SOME files leaves the rest outstanding");
{
  // D pulled C@9 but its watermark was only 4: B@6 is above it and not in its log.
  const { controller, pullReplace, store } = await fourDeviceFolder({ watermark: 4, seen: ["C@9"] });
  const r = await pullReplace();
  eq(r.outstandingOthers, 1, "B@6 is still unread (A@3 is below the inherited watermark)");
  eq(seen(controller).behind, 1, "…and the pill counts exactly that one");
  eq((await store.persistedSyncState()).lastSyncedVersion, 4, "the watermark rises only as far as the snapshot's own");
}

section("[provenance] a malformed or overreaching claim is not trusted");
{
  const junk = await fourDeviceFolder({ watermark: "lots", seen: "C@9" });
  eq((await junk.pullReplace()).outstandingOthers, 3, "a malformed record is ignored rather than thrown on");
  // A watermark above the file's own version would subsume files published after it.
  const { store, docs, controller, inject } = await fourDeviceFolder({ watermark: 999, seen: [] });
  docs.E = { schemaVersion: SCHEMA.version, version: 20, data: { transactions: [tx("t-E")] } as never };
  const files = [meta("A", 3, "devA"), meta("B", 6, "devB"), meta("C", 9, "devC"), meta("D", 12, "devD"), meta("E", 20, "devE")];
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
  builtForItsFolder(controller);
  const injectE = (): void => {
    inject();
    c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }) };
    c.provider = { list: async () => files };
  };
  injectE();
  await controller.applyRemote(docs.D, "D", 0, undefined);
  ok((await store.persistedSyncState()).lastSyncedVersion < 20, "the claim is capped at the snapshot's own version");
  injectE();
  await controller.startupCheck();
  ok((seen(controller).behind ?? 0) >= 1, "E@20, published after D, is still counted unread");
}

section("[provenance] a merge inherits it too, so the result is publishable in one round");
{
  const { store, controller, inject } = await fourDeviceFolder({ watermark: 9, seen: ["C@9"] });
  await store.saveTransaction(tx("mine"));
  inject();
  const r = (await controller.checkRemote())!;
  inject();
  const preview = await controller.previewMerge(r.doc, r.fileId);
  eq(preview.outstandingOthers, 0, "nothing is left after merging D@12");
  inject();
  const { publishable } = await controller.commitMerge(preview, {});
  ok(publishable, "…so it can be published straight away");
  ok(store.getState().transactions.some((t) => t.id === "mine"), "our row survives the merge");
  eq(store.getState().transactions.length, 5, "…alongside all four devices' rows");
}

section("[provenance] a peer's snapshot from an OLDER build still catches a caught-up device up");
{
  // The ordinary mixed-build case: we already hold X@10, and D@12 (no provenance) was built on it.
  // Judging the replace against an emptied log held the watermark here, leaving the device dirty
  // and "1 behind" while the dialog had promised it was brought up to date.
  const store = await deviceWith([tx("x")], 0);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const docX = await peerDoc(store, 10, (t) => t);
  await store.applyDocument(docX, { seenSnapshotKey: "X@10" });
  ok(!store.getState().dirty, "setup: clean after pulling X@10");
  const files = [meta("X", 10, "devX"), meta("D", 12, "devD")];
  const docD = await peerDoc(store, 12, (t) => [...t, tx("from-D")]);
  const { controller, inject } = withFolder(store, files, { D: docD, X: docX });
  const r = (await controller.checkRemote())!;
  eq(r.fileId, "D", "D@12 is offered");
  eq(r.outstandingOthers, 0, "the dialog says nothing else is outstanding");
  inject();
  await controller.applyRemote(r.doc, r.fileId, r.outstandingOthers, r.base, { listing: r.listing });
  eq(seen(controller).behind, 0, "…and after the load that is still true");
  eq((await store.persistedSyncState()).lastSyncedVersion, 12, "the watermark advances as it always did");
  ok(!store.getState().dirty, "the device is clean, so autosave does not hit the push guard");
}

section("[provenance] log entries that are not keys, or name files newer than the snapshot, are dropped");
{
  const mixed = await fourDeviceFolder({ watermark: 0, seen: [7, null, "C@9"] });
  eq((await mixed.pullReplace()).outstandingOthers, 2, "the valid key still counts; the junk neither throws nor counts");
  // D@12 claiming E@20 would hide a file published after it.
  const { store, docs, controller, inject } = await fourDeviceFolder({ watermark: 9, seen: ["C@9", "E@20"] });
  const files = [meta("A", 3, "devA"), meta("B", 6, "devB"), meta("C", 9, "devC"), meta("D", 12, "devD"), meta("E", 20, "devE")];
  docs.E = { schemaVersion: SCHEMA.version, version: 20, data: { transactions: [tx("t-E")] } as never };
  const c = controller as unknown as { engine: unknown; provider: unknown };
  builtForItsFolder(controller);
  inject();
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }) };
  c.provider = { list: async () => files };
  await controller.applyRemote(docs.D, "D", 0, undefined);
  ok(!(await store.persistedSyncState()).seenSnapshots.includes("E@20"), "the future key is not recorded as seen");
}

section("[provenance] a partial merge still records what the merged snapshot held");
{
  // E@20 stays outstanding, so the watermark cannot move to the folder max; the inherited
  // watermark and log are then the only record that A, B and C are in our data now.
  const { store, docs, controller, inject } = await fourDeviceFolder({ watermark: 9, seen: ["C@9"] });
  const files = [meta("A", 3, "devA"), meta("B", 6, "devB"), meta("C", 9, "devC"), meta("D", 12, "devD"), meta("E", 20, "devE")];
  const c = controller as unknown as { engine: unknown; provider: unknown };
  builtForItsFolder(controller);
  const injectE = (): void => {
    inject();
    c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async (m: { id: string }) => ({ doc: docs[m.id], meta: files.find((f) => f.id === m.id) }) };
    c.provider = { list: async () => files };
  };
  await store.saveTransaction(tx("mine"));
  injectE();
  const preview = await controller.previewMerge(docs.D, "D");
  eq(preview.outstandingOthers, 1, "only E@20 remains");
  injectE();
  const { publishable } = await controller.commitMerge(preview, {});
  ok(!publishable, "not publishable while E@20 is unread");
  const s = await store.persistedSyncState();
  eq(s.lastSyncedVersion, 9, "the merged snapshot's watermark is inherited");
  ok(s.seenSnapshots.includes("C@9") && s.seenSnapshots.includes("D@12"), "…with its log and its own key");
}

section("[provenance] each malformed field is rejected on its own");
{
  eq((await (await fourDeviceFolder({ watermark: "lots", seen: [] })).pullReplace()).outstandingOthers, 3, "a non-numeric watermark voids the record");
  eq((await (await fourDeviceFolder({ watermark: 9, seen: "C@9" })).pullReplace()).outstandingOthers, 3, "a non-array log voids the record");
  const { store, pullReplace } = await fourDeviceFolder({ watermark: "lots", seen: [] });
  await pullReplace();
  ok(Number.isFinite((await store.persistedSyncState()).lastSyncedVersion), "…and no NaN reaches the stored watermark");
}

section("[provenance] an overreaching watermark does not shrink the dialog's count");
{
  const { docs, controller, inject } = await fourDeviceFolder({ watermark: 999, seen: [] });
  docs.E = { schemaVersion: SCHEMA.version, version: 20, data: { transactions: [tx("t-E")] } as never };
  // E@20 is newer than D, so the stub loader hands back D whatever is chosen; the question is only
  // what D's claim leaves outstanding.
  const files = [meta("A", 3, "devA"), meta("B", 6, "devB"), meta("C", 9, "devC"), meta("D", 12, "devD"), meta("E", 20, "devE")];
  const c = controller as unknown as { engine: unknown; provider: unknown };
  builtForItsFolder(controller);
  inject();
  c.engine = { list: async () => files, getSessionFileId: () => null, loadFile: async () => ({ doc: docs.D, meta: files[3] }) };
  c.provider = { list: async () => files };
  const r = (await controller.checkRemote())!;
  eq(r.outstandingOthers, 1, "E@20 is still counted, not hidden by D's claim of 999");
}

section("[provenance] our own higher watermark is kept when the snapshot's is lower");
{
  // We are at 7 and hold B@6's rows by watermark; D@12 claims only 2.
  const { store, pullReplace } = await fourDeviceFolder({ watermark: 2, seen: ["C@9"] });
  await store.saveSettings({ lastSyncedVersion: 7 });
  const r = await pullReplace();
  eq(r.outstandingOthers, 0, "A and B stay below OUR watermark; C is in D's log");
  ok((await store.persistedSyncState()).lastSyncedVersion >= 7, "…and the watermark does not regress");
}

section("[provenance] a merge keeps our own log alongside the snapshot's");
{
  // We had merged B@6 earlier; D@12 knows only C@9 and sits above A@3 by watermark.
  const { store, controller, inject } = await fourDeviceFolder({ watermark: 4, seen: ["C@9"] });
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 6, data: { transactions: [tx("t-A"), tx("t-B")] } as never },
    { dirty: true, seenSnapshotKey: "B@6" },
  );
  inject();
  const r = (await controller.checkRemote())!;
  inject();
  const preview = await controller.previewMerge(r.doc, r.fileId);
  eq(preview.outstandingOthers, 0, "B@6 is ours by merge, A below D's watermark, C in D's log");
}

section("[provenance] the author's previous session file is covered by the one being loaded");
{
  // D's first push of a NEW session: D1@8 is its previous session's file, and D2@9 contains it.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("A", 3, "devA"), meta("B", 6, "devB"), meta("C", 7, "devC"), meta("D1", 8, "devD"), meta("D2", 9, "devD")];
  const d2: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 9,
    data: { transactions: [tx("t-A"), tx("t-B"), tx("t-C"), tx("t-D")] } as never,
    incorporated: { watermark: 8, seen: [] },
  };
  const { controller, inject } = withFolder(store as never, files, { D2: d2 });
  const r = (await controller.checkRemote())!;
  eq(r.fileId, "D2", "the newest file is offered");
  eq(r.outstandingOthers, 0, "D1@8 is not promoted to D's top just because D2 is the one being loaded");
  inject();
  await controller.applyRemote(r.doc, r.fileId, r.outstandingOthers, r.base, { listing: r.listing });
  eq(seen(controller).behind, 0, "the pill agrees");
  ok(!store.getState().dirty, "…and the device is clean");
}

section("[provenance] a same-device file at the SAME version is not covered (cloned profile)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files = [meta("D1", 9, "devD"), meta("D2", 9, "devD")];
  // D2 sorts as latest (same savedAt, higher id), so give IT the provenance.
  const d2: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 9,
    data: { transactions: [tx("t-D2")] } as never,
    incorporated: { watermark: 0, seen: [] },
  };
  const { controller, inject } = withFolder(store as never, files, { D2: d2 });
  const r = (await controller.checkRemote())!;
  eq(r.fileId, "D2", "D2@9 is offered");
  eq(r.outstandingOthers, 1, "its tied twin D1@9 is still outstanding");
  inject();
  await controller.applyRemote(r.doc, r.fileId, r.outstandingOthers, r.base, { listing: r.listing });
  ok(!(await store.persistedSyncState()).seenSnapshots.includes("D1@9"), "…and is not recorded as seen");
}

section("[provenance] a replace does not count a file we had merged once its rows are gone");
{
  // We merged X@10. D@12 raced X (its log doesn't include it). Replacing with D drops X's rows,
  // so X must still be outstanding and the watermark must not jump over it.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 10, data: { transactions: [tx("t-X")] } as never },
    { dirty: true, seenSnapshotKey: "X@10" },
  );
  const files = [meta("X", 10, "devX"), meta("D", 12, "devD")];
  const d: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 12,
    data: { transactions: [tx("t-D")] } as never,
    incorporated: { watermark: 9, seen: [] },
  };
  const { controller, inject } = withFolder(store as never, files, { D: d });
  const r = (await controller.checkRemote())!;
  eq(r.outstandingOthers, 1, "the dialog says X@10 would be left outstanding by a replace");
  inject();
  await controller.applyRemote(r.doc, r.fileId, r.outstandingOthers, r.base, { listing: r.listing });
  eq(seen(controller).behind, 1, "…and after it, X@10 is counted");
  ok((await store.persistedSyncState()).lastSyncedVersion <= 10, "the watermark did not jump over X@10");
}

section("[provenance] an old-build replace that drops a file we pulled keeps that file guarded");
{
  // We pulled B@6. Device A (older build, two session files) never read B. Replacing with A2@9
  // removes B's row, so B@6 must stay a hazard: the push guard is what stops us publishing over it.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 6, data: { transactions: [tx("t-B")] } as never },
    { seenSnapshotKey: "B@6" },
  );
  const files = [meta("B", 6, "devB"), meta("A1", 7, "devA"), meta("A2", 9, "devA")];
  const a2: SnapshotDoc = { schemaVersion: SCHEMA.version, version: 9, data: { transactions: [tx("t-A")] } as never };
  const { controller, inject } = withFolder(store as never, files, { A2: a2 });
  const r = (await controller.checkRemote())!;
  eq(r.fileId, "A2", "A2@9 is offered");
  inject();
  await controller.applyRemote(r.doc, r.fileId, r.outstandingOthers, r.base, { listing: r.listing });
  ok((await store.persistedSyncState()).lastSyncedVersion < 9, "the watermark is held, not jumped over B@6");
  ok((seen(controller).behind ?? 0) >= 1, "B@6 is still counted unread");
}

section("[provenance] a backup restore never inherits a snapshot's provenance");
{
  const store = await deviceWith([tx("x")], 0);
  const doc: SnapshotDoc = {
    schemaVersion: SCHEMA.version,
    version: 9,
    data: { transactions: [tx("r")] } as never,
    incorporated: { watermark: 8, seen: ["P@8"] },
  };
  await store.applyDocument(doc, { dirty: true }); // exactly how Settings restores a backup
  const s = await store.persistedSyncState();
  eq(s.lastSyncedVersion, 0, "the watermark is not raised by the file's claim");
  eq(s.seenSnapshots.length, 0, "…and nothing is recorded as seen");
}

section("[provenance] Sync now publishes the document WITH provenance");
{
  const store = await deviceWith([tx("x")], 0);
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  await store.applyDocument(await peerDoc(store, 4, (t) => t), { seenSnapshotKey: "P@4" });
  await store.saveTransaction(tx("edit")); // dirty, so the push actually happens
  const controller = new SyncController(store);
  let pushed: SnapshotDoc | undefined;
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; sessionVerified: boolean };
  builtForItsFolder(controller);
  c.engine = {
    list: async () => [],
    getSessionFileId: () => null,
    setSessionFileId: () => {},
    push: async (doc: SnapshotDoc) => {
      pushed = doc;
      return meta("mine", doc.version, store.getState().settings.deviceId);
    },
    prune: async () => 0,
  };
  c.provider = { list: async () => [] };
  c.codec = {};
  c.sessionVerified = true; // which key it is isn't the question here
  await controller.syncNow();
  eq(pushed?.incorporated?.watermark, 4, "the pushed snapshot carries our watermark");
  ok(pushed?.incorporated?.seen.includes("P@4") ?? false, "…and our seen-log");
}

section("[provenance] what is published carries the author's log, read with the data");
{
  const store = await deviceWith([tx("x")], 7);
  await store.applyDocument(
    { schemaVersion: SCHEMA.version, version: 9, data: (await store.exportDocument()).data },
    { seenSnapshotKey: "peer@9" },
  );
  const doc = await store.exportForPublish();
  eq(doc.incorporated?.watermark, 9, "the watermark is the stored one");
  ok(doc.incorporated?.seen.includes("peer@9") ?? false, "…and the seen-log travels with it");
  eq((await store.exportDocument()).incorporated, undefined, "a backup export carries none");
}

section("[ui] Reconnect is done where the notice stands, and says what the last attempt ran into");
{
  const wrong = "You picked a@example.com, but sync on this device uses b@example.com. Nothing was synced. Tap Reconnect and choose b@example.com.";
  // Every unlocked notice that offers Reconnect acts in place (one tap opens Google's window)
  // rather than sending the user to Settings to find a second button.
  const cases: Array<[string, SyncStatus]> = [
    ["a failed sync", { phase: "error", needsAuth: true, message: "Google sign-in expired." }],
    ["disconnected and behind", { phase: "ready", needsAuth: true, lastCheck: { at: "T", behind: 2 } }],
    ["disconnected", { phase: "ready", needsAuth: true }],
  ];
  for (const [label, status] of cases) {
    const plain = syncSituation(status).notices[0]!;
    eq(plain.action.kind, "reconnect", `${label}: the button reconnects right there`);
    eq(plain.action.label, "Reconnect", `${label}: …and is labelled Reconnect`);
    ok(!plain.text.includes("a@example.com"), `${label}: with nothing gone wrong, no account is named`);
    const after = syncSituation({ ...status, authProblem: wrong }).notices[0]!;
    ok(after.text.includes(wrong), `${label}: after a wrong pick, the notice says which account was picked and which to pick`);
    eq(after.action.kind, "reconnect", `${label}: …and still offers Reconnect`);
  }
  const both = syncSituation({ phase: "ready", needsAuth: true, lastCheck: { at: "T", behind: 2 }, authProblem: wrong }).notices[0]!;
  ok(both.text.includes("2 snapshots"), "behind as well: the notice still says how much is waiting");
  // An explanation left over from an attempt that has since succeeded is never shown.
  const stale = syncSituation({ phase: "ready", needsAuth: false, authProblem: wrong, lastCheck: { at: "T", behind: 0 } });
  eq(stale.notices.length, 0, "once reconnected, a leftover explanation shows nothing");
  const conflict = "Another device synced at the same time. Pull latest to reconcile.";
  const later = syncSituation({ phase: "error", needsAuth: false, authProblem: wrong, message: conflict }).notices[0]!;
  eq(later.text, conflict, "a later, different sync problem is told in its own words, not by the leftover sign-in explanation");
  eq(later.action.kind, "settings", "…and isn't offered Reconnect, which wouldn't fix it");
  eq(syncSituation({ phase: "locked", needsAuth: true, authProblem: wrong }).notices[0]!.action.kind, "settings", "a locked device is still sent to unlock first");
}

section("[ui] another device moved its sync: said once, quietly, and it never hides a real problem");
{
  const moved = { at: "2026-12-06T09:00:00.000Z", deviceId: "phone", to: "a@example.com" };
  const opts = { formatDate: (iso: string) => `<${iso.slice(0, 10)}>` };
  const calm = syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 0 }, moved }, opts);
  eq(calm.notices.length, 1, "on an otherwise settled device it is the one notice");
  const note = calm.notices[0]!;
  eq(note.key, "moved", "it is its own notice");
  eq(note.tone, "slate", "…in the quiet tone: nothing is wrong with this device");
  ok(note.text.includes("a@example.com") && note.text.includes("<2026-12-06>"), `it says where the other device went, and when: "${note.text}"`);
  ok(note.text.includes("Use a different Google account"), "…and names the way to follow it");
  eq(note.action.kind, "dismiss-moved", "its button only dismisses it");
  eq(calm.pill.tone, "ok", "the status pill is unaffected");
  const busy = syncSituation({ phase: "ready", needsAuth: true, lastCheck: { at: "T", behind: 2 }, moved }, opts);
  eq(busy.notices[0]!.action.kind, "reconnect", "with a real problem standing, that comes first");
  eq(busy.notices.at(-1)!.key, "moved", "…and the note goes last");
  eq(syncSituation({ phase: "ready", lastCheck: { at: "T", behind: 0 } }, opts).notices.length, 0, "no note, no notice");
}

section("[ui] what the account switch says when it is done");
{
  const done = (noteLeft: boolean | null, kind: "up-to-date" | "applied" | "locked-behind" | "unavailable", needsPassword = false) =>
    accountSwitchSummary("a@example.com", { noteLeft, needsPassword, check: { kind } });
  eq(done(true, "up-to-date"), "This device now syncs as a@example.com.", "a clean switch says who the device syncs as, and no more");
  eq(done(null, "applied"), "This device now syncs as a@example.com.", "…the same when the folder stayed");
  ok(/password/.test(done(true, "locked-behind")) && done(true, "locked-behind").includes("I already have one"), "a folder with its own password: where to type it");
  // A folder that holds another password and no data yet lists as up to date. Sync waits for the
  // password all the same, and saying only "now syncs as" would leave the user waiting for nothing.
  ok(done(true, "up-to-date", true).includes("I already have one"), "…also when the look at the folder found nothing behind that password");
  ok(done(true, "unavailable", true).includes("I already have one") && /couldn't be looked at/.test(done(true, "unavailable", true)), "…and when the folder couldn't be looked at: both are said");
  eq((done(true, "locked-behind", true).match(/I already have one/g) ?? []).length, 1, "the password is asked for once, however it was found out");
  ok(/couldn't be looked at/.test(done(true, "unavailable")), "a folder that couldn't be checked yet is said to be unchecked");
  ok(/No note could be left/.test(done(false, "up-to-date")), "a note that couldn't be left is admitted, so the other devices aren't assumed told");
  ok(!/No note/.test(done(null, "up-to-date")), "…and not mentioned when none was called for");
}

section("[merge/undo] Undo merge puts back exactly what the merge replaced, and records nothing as deleted (item B)");
{
  /** A pretend folder listing `files`, put back before each look: a merge or an undo rebuilds the
   *  controller's folder connection from the real settings, which drops a hand-made one. */
  const listing = (controller: SyncController, files: SnapshotMeta[]): SyncController => {
    const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown };
    const inject = (): void => {
      c.engine = { list: async () => files, getSessionFileId: () => null };
      c.provider = { list: async () => files };
      c.codec = {};
      builtForItsFolder(controller);
    };
    for (const name of ["previewMerge", "undoMerge"] as const) {
      const real = controller[name].bind(controller) as (...a: unknown[]) => Promise<unknown>;
      (controller as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
        inject();
        return real(...a);
      };
    }
    inject();
    return controller;
  };
  /** A device on folder F1, with a local-only row, a row both devices have, and a row it deleted
   *  itself before the merge (so its deletion list is not empty). */
  const onFolder = async (keeper: MergeUndoKeeper | null) => {
    const store = await deviceWith([tx("local-1"), tx("both-1"), tx("gone-1")], 5);
    await store.deleteTransaction("gone-1");
    await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" }, deletionsForgottenBefore: "2026-01-01T00:00:00.000Z" });
    // The folder as the controller lists it: the other device's file, at version 7.
    const files: SnapshotMeta[] = [meta("tablet-file", 7, "tablet-device")];
    return { store, controller: listing(new SyncController(store, { mergeUndo: keeper }), files), files };
  };
  /** The other device's snapshot: a new row, its own copy of both-1, and local-1 deleted there,
   *  a moment after this device last wrote it (so the merge suggests deleting it here too). */
  const remoteDoc = async (store: Awaited<ReturnType<typeof deviceWith>>): Promise<SnapshotDoc> => {
    await new Promise((r) => setTimeout(r, 5));
    return {
    schemaVersion: SCHEMA.version,
    version: 7,
    data: {
      people: store.getState().people,
      accounts: store.getState().accounts,
      transactions: [tx("remote-1"), tx("both-1", { amount: 250, updatedAt: "2026-02-01T00:00:00.000Z", editedAt: "2026-02-01T00:00:00.000Z" })],
    } as never,
    deletions: [{ collection: "transactions", id: "local-1", at: new Date().toISOString() }],
    deletionsForgottenBefore: "2026-02-15T00:00:00.000Z",
    };
  };
  /** Everything a merge or an undo could touch, exactly: the synced data and the sync record. */
  const exact = async (store: Awaited<ReturnType<typeof deviceWith>>) => {
    const doc = await store.exportDocument();
    const st = store.getState().settings;
    return JSON.stringify({ data: doc.data, deletions: st.deletions ?? [], seen: st.seenSnapshots ?? [], lastSynced: st.lastSyncedVersion });
  };
  const txIds = (store: Awaited<ReturnType<typeof deviceWith>>): string => store.getState().transactions.map((t) => t.id).sort().join(",");

  const keeper = memoryUndoKeeper();
  const { store, controller } = await onFolder(keeper);
  const before = await exact(store);
  const deletionsBefore = JSON.stringify(store.getState().settings.deletions);
  ok(deletionsBefore.includes("gone-1"), "(the device's own deletion is on its list before the merge)");
  const preview = await controller.previewMerge(await remoteDoc(store), "tablet-file");
  const first = await controller.commitMerge(preview, {});
  ok(first.undoable, "the merge reports that it can be undone");
  ok((store.getState().settings.seenSnapshots ?? []).includes("tablet-file@7"), "(the merge recorded the snapshot as read)");
  eq(txIds(store), "both-1,remote-1", "(the merge took in remote-1 and, by default, deleted local-1 as the other device did)");
  ok(JSON.stringify(store.getState().settings.deletions).includes("local-1"), "(and learned the other device's deletion)");
  eq(store.getState().settings.deletionsForgottenBefore, "2026-02-15T00:00:00.000Z", "(and its later forgotten-before time)");
  const mergedVersion = store.getState().version;
  const mark = controller.getStatus().undo;
  ok(!!mark, "a merge on a folder can be undone");
  eq(mark?.dataSeqAfter, store.getState().settings.dataSeq, "the offer names the data counter the merge left");
  eq(mark?.folderId, "F1", "and the folder it was made on");

  await controller.undoMerge();
  const after = store.getState();
  eq(await exact(store), before, "after Undo merge the data, the deletion list, the seen list and the watermark are exactly as before the merge");
  eq(txIds(store), "both-1,local-1", "local-1 is back, remote-1 is gone, and both-1 is this device's copy again");
  eq(after.transactions.find((t) => t.id === "both-1")?.amount, 100, "(both-1 has this device's amount)");
  ok(!JSON.stringify(after.settings.deletions).includes("remote-1"), "remote-1, taken out by the undo, is NOT recorded as deleted");
  ok(!JSON.stringify(after.settings.deletions).includes("local-1"), "and the other device's deletion learned by the merge is no longer on this device's list");
  eq(after.settings.lastSyncedVersion, 5, "the other device's snapshot is unread again: the watermark is back at 5");
  ok(!(after.settings.seenSnapshots ?? []).includes("tablet-file@7"), "and it is off the list of snapshots read");
  ok(after.version > mergedVersion && after.version > 7, "the version moves above the merge and the snapshot, never back");
  ok(after.dirty, "this device has changes to send, so the push guard decides (and refuses while the snapshot is unread)");
  eq(after.settings.deletionsForgottenBefore, "2026-02-15T00:00:00.000Z", "the forgotten-before time keeps the later one: it may only move forward");
  eq(controller.getStatus().undo, undefined, "the offer is gone once used");
  eq(controller.getStatus().message, "merge undone", "the status says what happened");
  eq(await keeper.readMark(after.settings.deviceId), null, "and the mark is removed");
  eq(await keeper.readPoint(after.settings.deviceId, mark!.token), null, "and the copy with it");
  const second = await controller.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
  eq(second, "gone", "a second Undo merge is refused: there is no merge to undo");

  // The same merge again, then anything written on this device ends the offer.
  const again = await controller.previewMerge(await remoteDoc(store), "tablet-file");
  await controller.commitMerge(again, {});
  ok(!!controller.getStatus().undo, "(merged again: it can be undone)");
  await store.saveTransaction(tx("typed-after", { amount: 5 }));
  const snapshotAfterEdit = await exact(store);
  const refused = await controller.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
  eq(refused, "gone", "after an edit here Undo merge is refused");
  eq(await exact(store), snapshotAfterEdit, "and writes nothing: the edit and the merged rows stay");
  eq(controller.getStatus().undo, undefined, "the offer goes");

  // A new folder ends it too, though no data was written.
  const f = await onFolder(memoryUndoKeeper());
  const pf = await f.controller.previewMerge(await remoteDoc(f.store), "tablet-file");
  await f.controller.commitMerge(pf, {});
  await f.store.saveSettings({ drive: { folderId: "F2", folderName: "Other" } });
  const moved = await f.controller.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
  eq(moved, "gone", "on another folder Undo merge is refused");
  eq(txIds(f.store), "both-1,remote-1", "and the merged data stays");

  // The offer survives the app being closed: a new controller over the same data reads it back.
  const k2 = memoryUndoKeeper();
  const r = await onFolder(k2);
  const pr = await r.controller.previewMerge(await remoteDoc(r.store), "tablet-file");
  await r.controller.commitMerge(pr, {});
  const reopened = listing(new SyncController(r.store, { mergeUndo: k2 }), r.files);
  await reopened.loadUndo();
  ok(!!reopened.getStatus().undo, "opened again, the app still offers Undo merge");
  await reopened.undoMerge();
  eq(txIds(r.store), "both-1,local-1", "and it works");
  // Opened again after an edit: no offer, and the copy is removed.
  const pr2 = await reopened.previewMerge(await remoteDoc(r.store), "tablet-file");
  await reopened.commitMerge(pr2, {});
  await r.store.saveTransaction(tx("typed-later"));
  const third = new SyncController(r.store, { mergeUndo: k2 });
  builtForItsFolder(third);
  await third.loadUndo();
  eq(third.getStatus().undo, undefined, "opened again after an edit, Undo merge is not offered");
  eq(await k2.readMark(r.store.getState().settings.deviceId), null, "and its copy is removed");

  // No keeper, or one that fails: the merge still happens, with no undo.
  const none = await onFolder(null);
  const pn = await none.controller.previewMerge(await remoteDoc(none.store), "tablet-file");
  await none.controller.commitMerge(pn, {});
  eq(txIds(none.store), "both-1,remote-1", "with nowhere to keep a copy, the merge still happens");
  eq(none.controller.getStatus().undo, undefined, "and no undo is offered");
  for (const fails of ["keep", "mark"] as const) {
    const base = memoryUndoKeeper();
    let kept = "";
    const broken: MergeUndoKeeper = {
      ...base,
      keep: async (deviceId, t, point) => {
        kept = t;
        await base.keep(deviceId, t, point);
      },
      [fails]: async () => {
        throw new Error("quota");
      },
    };
    const b = await onFolder(broken);
    const pb = await b.controller.previewMerge(await remoteDoc(b.store), "tablet-file");
    await b.controller.commitMerge(pb, {});
    eq(txIds(b.store), "both-1,remote-1", `a copy that can't be kept (${fails} fails) never stops the merge`);
    eq(b.controller.getStatus().undo, undefined, `and no undo is offered (${fails} fails)`);
    if (fails === "mark") eq(await base.readPoint(b.store.getState().settings.deviceId, kept), null, "a copy whose mark can't be written is removed");
  }

  // Keeping fails after writing part of the copy (the browser runs out of room): what was written
  // goes, as it can be as large as the data.
  {
    const base = memoryUndoKeeper();
    let token = "";
    const half: MergeUndoKeeper = {
      ...base,
      keep: async (deviceId, t, point) => {
        token = t;
        await base.keep(deviceId, t, point);
        throw new Error("quota");
      },
    };
    const h = await onFolder(half);
    const ph = await h.controller.previewMerge(await remoteDoc(h.store), "tablet-file");
    ok(!(await h.controller.commitMerge(ph, {})).undoable, "(a copy that fails part way: no undo)");
    eq(await base.readPoint(h.store.getState().settings.deviceId, token), null, "and the part written is removed");
  }

  // A merge planned before an edit is refused, and keeps no copy: the last merge's offer stays
  // stored, but no longer matches the data counter, so Settings doesn't show it and the store
  // refuses it.
  const st = await onFolder(memoryUndoKeeper());
  const p1 = await st.controller.previewMerge(await remoteDoc(st.store), "tablet-file");
  await st.controller.commitMerge(p1, {});
  const firstMark = st.controller.getStatus().undo;
  ok(!!firstMark, "(a first merge can be undone)");
  const p2 = await st.controller.previewMerge(await remoteDoc(st.store), "tablet-file");
  await st.store.saveTransaction(tx("typed-during-review"));
  const staleRefused = await st.controller.commitMerge(p2, {}).then(() => false, () => true);
  ok(staleRefused, "(a merge planned before an edit is refused)");
  ok(firstMark!.dataSeqAfter !== st.store.getState().settings.dataSeq, "the first merge's offer no longer matches the data, so Settings hides it");
  const gone = await st.controller.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
  eq(gone, "gone", "and Undo merge is refused, writing nothing");
  ok(st.store.getState().transactions.some((t) => t.id === "typed-during-review"), "(the edit stays)");

  // Another tab writes while the copy is being kept: the merge is refused after the copy was made,
  // and the copy is removed with it.
  const tokens: string[] = [];
  let writeDuringKeep: (() => Promise<void>) | null = null;
  const k3base = memoryUndoKeeper();
  const k3: MergeUndoKeeper = {
    ...k3base,
    keep: async (deviceId, token, point) => {
      tokens.push(token);
      await k3base.keep(deviceId, token, point);
      await writeDuringKeep?.();
    },
  };
  const race = await onFolder(k3);
  const pq1 = await race.controller.previewMerge(await remoteDoc(race.store), "tablet-file");
  await race.controller.commitMerge(pq1, {});
  ok(!!race.controller.getStatus().undo, "(a first merge can be undone)");
  const pq2 = await race.controller.previewMerge(await remoteDoc(race.store), "tablet-file");
  writeDuringKeep = () => race.store.saveTransaction(tx("other-tab"));
  const raceRefused = await race.controller.commitMerge(pq2, {}).then(() => false, () => true);
  ok(raceRefused, "(the merge is refused: the data changed under it)");
  eq(tokens.length, 2, "(a copy was kept for each merge)");
  eq(race.controller.getStatus().undo, undefined, "Undo merge is no longer offered");
  const id3 = race.store.getState().settings.deviceId;
  eq(await k3.readMark(id3), null, "no mark is left");
  eq(await k3.readPoint(id3, tokens[1]), null, "and the refused merge's copy is removed");
  ok(race.store.getState().transactions.some((t) => t.id === "other-tab"), "(the other tab's row stays)");

  // Another copy of this device (a copied browser profile: the same device id) saved a file above
  // this database's version. It is unread only because it is above our version, and an undo would
  // raise the version over it and excuse it as this device's own. So such a merge keeps no copy.
  const tw = await onFolder(memoryUndoKeeper());
  const twId = tw.store.getState().settings.deviceId;
  tw.files.push(meta("twin-file", 40, twId));
  const ptw = await tw.controller.previewMerge(await remoteDoc(tw.store), "tablet-file");
  const twResult = await tw.controller.commitMerge(ptw, {});
  eq(txIds(tw.store), "both-1,remote-1", "with a twin's file in the folder the merge still happens");
  ok(!twResult.undoable && tw.controller.getStatus().undo === undefined, "but keeps no copy: Undo merge is not offered");
  const twGone = await tw.controller.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
  eq(twGone, "gone", "(and asking for it is refused)");

  // The twin saves after the merge: the undo is refused, writing nothing.
  const tk = memoryUndoKeeper();
  const tw2 = await onFolder(tk);
  const tw2Id = tw2.store.getState().settings.deviceId;
  const ptw2 = await tw2.controller.previewMerge(await remoteDoc(tw2.store), "tablet-file");
  ok((await tw2.controller.commitMerge(ptw2, {})).undoable, "(a merge with no twin can be undone)");
  tw2.files.push(meta("twin-later", tw2.store.getState().version + 5, tw2Id));
  const merged2 = await exact(tw2.store);
  const late = await tw2.controller.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
  eq(late, "gone", "a twin's file saved since the merge makes Undo merge refuse");
  eq(await exact(tw2.store), merged2, "and nothing is written");
  eq(await tk.readMark(tw2Id), null, "the offer is removed");

  // A merge that keeps no copy (a twin's file appeared) removes the last merge's copy and mark:
  // they are of data this merge replaced.
  {
    const base = memoryUndoKeeper();
    const tokens: string[] = [];
    const rec: MergeUndoKeeper = {
      ...base,
      keep: async (deviceId, t, point) => {
        tokens.push(t);
        await base.keep(deviceId, t, point);
      },
    };
    const o = await onFolder(rec);
    const oid = o.store.getState().settings.deviceId;
    const po = await o.controller.previewMerge(await remoteDoc(o.store), "tablet-file");
    ok((await o.controller.commitMerge(po, {})).undoable, "(a first merge can be undone)");
    o.files.push(meta("twin-file", o.store.getState().version + 3, oid));
    const po2 = await o.controller.previewMerge(await remoteDoc(o.store), "tablet-file");
    ok(!(await o.controller.commitMerge(po2, {})).undoable, "(a second merge, with a twin's file in the folder, keeps no copy)");
    eq(await base.readMark(oid), null, "the first merge's mark is removed");
    eq(await base.readPoint(oid, tokens[0]), null, "and its copy");
  }

  // The browser never answers (a database open left waiting): the merge goes ahead without an undo
  // instead of waiting for good.
  {
    const base = memoryUndoKeeper();
    const stuck: MergeUndoKeeper = { ...base, keep: () => new Promise<void>(() => undefined) };
    const sk = await onFolder(timedUndoKeeper(stuck, 30));
    const ps = await sk.controller.previewMerge(await remoteDoc(sk.store), "tablet-file");
    const res = await Promise.race([
      sk.controller.commitMerge(ps, {}),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    ok(res !== null, "a copy that never finishes doesn't hold the merge up");
    eq(txIds(sk.store), "both-1,remote-1", "the merge is written all the same");
    ok(res !== null && !res.undoable, "it gives up on the copy, with no undo");
  }

  // A copy or mark that fails, then a removal that is slow to answer: the merge doesn't wait for
  // the removal (a stuck browser database used to hold it up once per call).
  for (const failing of ["keep", "mark"] as const) {
    const base = memoryUndoKeeper();
    const slowForget = (deviceId: string) => new Promise<void>((resolve) => setTimeout(resolve, 1500)).then(() => base.forget(deviceId));
    const fails = () => Promise.reject(new Error("refused"));
    const k: MergeUndoKeeper = { ...base, [failing]: fails, forget: slowForget };
    const sf = await onFolder(k);
    const pf = await sf.controller.previewMerge(await remoteDoc(sf.store), "tablet-file");
    const res = await Promise.race([
      sf.controller.commitMerge(pf, {}),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
    ]);
    ok(res !== null && !res.undoable, `a failing ${failing} doesn't wait for the slow removal`);
    eq(txIds(sf.store), "both-1,remote-1", `the merge is written (${failing} failing)`);
    await new Promise((r) => setTimeout(r, 1600));
    eq(await base.readMark((await sf.store.persistedSyncState()).deviceId), null, `the removal still happens (${failing} failing)`);
  }

  // A mark whose copy is gone (a write the browser finished late, say): the undo is refused, and the
  // mark goes with it, so it isn't offered again at the next start.
  {
    const k = memoryUndoKeeper();
    const so = await onFolder(k);
    const po = await so.controller.previewMerge(await remoteDoc(so.store), "tablet-file");
    ok((await so.controller.commitMerge(po, {})).undoable, "orphan mark: the merge can be undone");
    const dev = (await so.store.persistedSyncState()).deviceId;
    const m = await k.readMark(dev);
    await k.mark(dev, { ...m!, token: "another-copy" });
    const before = await exact(so.store);
    let gone = false;
    try {
      await so.controller.undoMerge();
    } catch (e) {
      gone = isUndoGone(e);
    }
    ok(gone, "a mark without its copy is refused as nothing to undo");
    eq(await exact(so.store), before, "nothing is written");
    eq(await k.readMark(dev), null, "the mark is removed, so the next start doesn't offer it");
  }

  // A mark with a time that can't be read is not offered (it would be shown as a date).
  {
    const k = memoryUndoKeeper();
    await k.mark("dev", { token: "t", at: "not a time", dataSeqAfter: 1, folderId: "F1", joinedAt: 0 });
    eq(await k.readMark("dev"), null, "a mark with an unreadable time reads as no mark");
  }

  // A merge that can't list the folder can't tell, and keeps no copy either.
  const nl = await onFolder(memoryUndoKeeper());
  const bare = new SyncController(nl.store, { mergeUndo: memoryUndoKeeper() });
  builtForItsFolder(bare);
  const pnl = await bare.previewMerge(await remoteDoc(nl.store), "tablet-file");
  eq(pnl.listing, null, "(no folder connection: no listing)");
  const nlResult = await bare.commitMerge(pnl, {});
  ok(!nlResult.undoable && bare.getStatus().undo === undefined, "a merge made without a folder listing keeps no copy");
}

section("[merge/undo] an upload is recorded only against the data the folder was checked for");
{
  const store = await deviceWith([tx("a")], 0);
  const seq = (await store.versionFingerprint()).dataSeq;
  await store.saveTransaction(tx("b"));
  const lastSynced = store.getState().settings.lastSyncedVersion;
  eq(await store.markSynced(store.getState().version, [], undefined, seq), false, "a write since the check: not recorded");
  eq(store.getState().settings.lastSyncedVersion, lastSynced, "and the watermark doesn't move");
  eq(await store.markSynced(store.getState().version, [], undefined, (await store.versionFingerprint()).dataSeq), true, "nothing since: recorded");
  const src = readFileSync(new URL("../src/features/portfolio/state/sync-controller.ts", import.meta.url), "utf8");
  ok(/markSynced\(meta\.version, after\.map\(snapshotKey\), on\.stay, seqAtCheck\)/.test(src), "the upload passes the counter it checked the folder against");
  ok(src.indexOf("const seqAtCheck") < src.indexOf("const unread = this.hazards(after, record)"), "read before the post-upload check");
}

section("[merge screen] what the merge does to the money (item F): shown only when asked for, worked out only while shown, never a figure for other choices");
{
  const modal = readFileSync(new URL("../src/features/portfolio/ui/MergeModal.tsx", import.meta.url), "utf8");
  const settings = readFileSync(new URL("../src/features/portfolio/ui/Settings.tsx", import.meta.url), "utf8");
  const effect = modal.slice(modal.indexOf("function MergeEffect("), modal.indexOf("function ShowMore("));
  ok(effect.length > 0, "(the section's code is found)");
  ok(/\{figuresFor && <MergeEffect figuresFor=\{figuresFor\} choices=\{choices\} deletionChoices=\{deletionChoices\} \/>\}/.test(modal), "the section is there only when the screen is given a way to work the figures out, with the choices on screen");
  ok(/useState\(false\)/.test(effect) && /aria-expanded=\{open\}/.test(effect), "it starts hidden, and says whether it is open");
  ok(/if \(!open \|\| fresh\) return;\s*const id = setTimeout\(/.test(effect), "nothing is worked out while it is hidden, or again when opened with nothing changed, and only after a pause in the tapping");
  ok(/const FIGURES_DELAY_MS = 300;/.test(modal), "the pause is 300 ms, as the docs say");
  ok(/return \(\) => clearTimeout\(id\);/.test(effect), "a newer choice cancels the pending working out");
  ok(
    /const day = todayIso\(\);\s*const fresh = result !== null && result\.inputs === inputs && result\.figuresFor === figuresFor && result\.day === day;/.test(effect) &&
      /setResult\(\{ inputs, figuresFor, day, figures \}\)/.test(effect) &&
      /const current = fresh \? result : null;/.test(effect),
    "figures worked out for older choices, older exchange rates or another day (card payments are recorded as of today) are never shown as the current ones",
  );
  ok(
    /const \[woken, wake\] = useReducer\(\(n: number\) => n \+ 1, 0\);/.test(effect) &&
      /const id = setTimeout\(wake, midnight\.getTime\(\) - now\.getTime\(\) \+ 1000\);/.test(effect) &&
      /document\.addEventListener\("visibilitychange", wake\);/.test(effect) &&
      /clearTimeout\(id\);\s*document\.removeEventListener\("visibilitychange", wake\);/.test(effect) &&
      /\}, \[open, day, woken\]\);/.test(effect),
    "left open past midnight, or come back to on another day, the figures are worked out for the new day",
  );
  ok(/import \{ balanceNote, netWorthNote, workedOutNote, type BalanceChange, type CountedLines, type MergeFigures \} from "\.\/merge-figures";/.test(modal), "(the words under the figures are the tested ones in merge-figures.ts)");
  ok(/\{workedOutNote\(plan\)\}/.test(modal), "…and so are those about the payments that the app works out again");
  ok(
    /<span className=\{b\.below \? "text-red-600" : undefined\}>\s*\{formatMoney\(b\.amount, currency\)\}\s*\{b\.word\}/.test(modal),
    "a balance below zero is in red with its owed or overdrawn, as on the Accounts tab",
  );
  ok(/const b = shownBalance\(\{ type \}, amount\);/.test(modal) && /withoutResidue\(f\.netWorth\.before\)/.test(effect), "balances read as on the Accounts tab (owed, overdrawn), with no rounding residue");
  ok(/!current \?[\s\S]*Working this out/.test(effect), "it says it is working them out instead");
  ok(/catch \{\s*figures = null;/.test(effect) && /couldn't be worked out here\. It doesn't change what the merge does\./.test(effect), "a failure says so and doesn't stop the merge");
  ok(/formatMoney\(Number\.NaN, f\.base\)/.test(effect), "no net worth figure when a rate is missing: the app's no-value mark");
  ok(
    /const reviewed = useMemo\(\(\) => \(mergePlan \? store\.getState\(\) : null\), \[mergePlan, store\]\);/.test(settings) &&
      /figuresForMerge\(\{ \.\.\.reviewed, fx, fxRates \}, mergePlan\.plan, todayIso\)/.test(settings) &&
      /\[mergePlan, reviewed, fx, fxRates\]/.test(settings),
    "Settings works the figures out from the data the plan was just made from, at the device's current exchange rates",
  );
  ok(/figuresFor=\{figuresFor\}/.test(settings), "and gives the screen the way to");
}

section("[app shell] coming back after a while looks at the folder again (item I-2), through the same chain as the look on start, without moving the person to Settings");
{
  const app = readFileSync(new URL("../src/features/portfolio/ui/PortfolioApp.tsx", import.meta.url), "utf8");
  const effect = app.slice(app.indexOf("const hiddenSince = useRef"), app.indexOf("const checking = "));
  ok(effect.length > 0, "(the code is found)");
  ok(/document\.addEventListener\("visibilitychange", changed\)/.test(effect) && /removeEventListener\("visibilitychange", changed\)/.test(effect), "it listens for the app coming into sight, and stops when the shell goes");
  ok(/hiddenSince\.current \?\?= Date\.now\(\)/.test(effect), "out of sight since the first moment it went (or since it opened out of sight)");
  ok(/Date\.now\(\) - since < SYNC\.RETURN_LOOK_AFTER_MS\) return;/.test(effect), "only after the set time away");
  ok(/chain\.current = chain\.current\s*\.then\(\(\) => sync\.lookOnReturn\(\{ beforeDownload, wentOutOfSight: \(\) => look\.outOfSight \}\)\)/.test(effect), "on the same chain as the look on start, never alongside it");
  ok(
    /const look = \{ outOfSight: false \};\s*looking\.current\.add\(look\);/.test(effect) &&
      /hiddenSince\.current \?\?= Date\.now\(\);\s*for \(const look of looking\.current\) look\.outOfSight = true;\s*return;/.test(effect),
    "each look, running or waiting its turn, is told when the app goes out of sight, so a download cut short by the device sleeping isn't remembered as too slow",
  );
  ok(!/setTab|setReviewRequest/.test(effect), "a review it finds is left to the standing notice: no move to Settings, so a half-filled form isn't lost");
  const before = effect.slice(effect.indexOf("const beforeDownload = "), effect.indexOf("chain.current = "));
  ok(
    /if \(ended \|\| waiting\) return;\s*waiting = true;\s*setReturning\(\(n\) => n \+ 1\);/.test(before),
    "the screen takes no taps once the look starts fetching something new (once per look, and never after it has ended)",
  );
  ok(
    /\.finally\(\(\) => \{\s*ended = true;\s*looking\.current\.delete\(look\);\s*clearTimeout\(shown\);\s*if \(waiting\) setReturning\(\(n\) => Math\.max\(0, n - 1\)\);\s*if \(overlaid\) setReturningShown\(\(n\) => Math\.max\(0, n - 1\)\);/.test(effect),
    "the screen takes taps again however the look ends, and a look ending hands back only what it took (a second one can still be fetching)",
  );
  ok(/useState\(0\);[\s\S]*useState\(0\);/.test(effect.slice(0, effect.indexOf("useEffect("))), "(counts, not flags)");
  ok(/const checking = inFlight > 0 \|\| status\.rechecking === true \|\| returning > 0;/.test(app), "while it fetches, the screen takes no taps, as on start");
  ok(
    /\{overlay && <CheckingOverlay \/>\}/.test(app) &&
      /const overlay = inFlight > 0 \|\| status\.rechecking === true \|\| returningShown > 0;/.test(app) &&
      /shown = setTimeout\(\(\) => \{\s*overlaid = true;\s*setReturningShown\(\(n\) => n \+ 1\);\s*\}, RETURN_OVERLAY_DELAY_MS\);/.test(before) &&
      /RETURN_OVERLAY_DELAY_MS = 500;/.test(app),
    "the overlay shows only if the fetch takes more than half a second",
  );
  ok(!/setReturning/.test(effect.slice(effect.indexOf("const changed = "), effect.indexOf("const beforeDownload = "))), "a look that finds nothing new leaves the screen alone");
  ok(/inert=\{checking \|\| undefined\}/.test(app), "(taps are held off by the same inert as on start)");
}

done();
