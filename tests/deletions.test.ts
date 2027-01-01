// BUG-03, BUG-04: a device remembers what it deleted, its snapshots carry that list, and a merge
// asks about such a record instead of bringing it back unasked. The list and the merge plan here;
// two devices on the pretend Google in google.test.ts.

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, deletionsAfter, deletionsAfterCut, deletionsFor, madeAgain, marksMoved, recurringIn, type PortfolioStore } from "../src/features/portfolio/state/store";
import type { HoldingEvent, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import { beforeForgotten, combineDeletions, combineDeletionsCut, DELETED_BEFORE, deletedBefore, DELETION_CAP, everDeleted, laterForgotten, MARK_ROOM, marksOff, presentIn, ROW_DELETED, ROW_MARK, rowsByHand, sent, type Deletion } from "../src/lib/sync/deletions";
import { applyChoices, carriedOut, conflictKey, deleteAllChoices, deleteTheseChoices, deletionBatches, editTime, dialogDeletionChoices, findDeletions, forgottenInstant, keptAt, mayBeForgotten, mergedCount, newerTimes, rowsBack, NO_DELETION_PICKS, pickDeletions, planMerge, restoredOver, revived, settleDeletions, stayAnyway, suggestFor, typedTime, writtenByApp, type ConflictChoice, type DeletionChoice, type DeletionPicks, type MergeDeletion } from "../src/lib/sync/merge";
import { recordRefs, recordWhole } from "../src/features/portfolio/domain/references";
import { deletedByHand } from "../src/features/portfolio/domain/import/common";
import { AUTO_VALUATION_NOTE, WALLET_ANSWER_NOTE, WALLET_VALUATION_NOTE } from "../src/features/portfolio/domain/marks";
import { planImport, type ImportPlan } from "../src/features/portfolio/domain/import/holdings";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { firstEntryIds, settledIds } from "../src/features/portfolio/domain/fd-settle";
import { batchNote, deletionNote } from "../src/features/portfolio/ui/merge-labels";
import { diffDatasets, type Keyed } from "../src/lib/sync/diff";
import { currentHoldingValue, netUnits, restoredValue } from "../src/features/portfolio/domain/holdings";
import { forgottenAddition } from "../src/features/portfolio/state/sync-controller";
import { done, eq, ok, section } from "./_harness";

const T = (day: string): string => `2026-${day}T00:00:00.000Z`;
const del = (id: string, at: string, collection = "transactions"): Deletion => ({ collection, id, at });
const txn = (id: string, updatedAt = T("01-01")): Keyed => ({ id, updatedAt }) as unknown as Keyed;
const ids = (list: readonly { id: string }[] | undefined): string => (list ?? []).map((r) => r.id).sort().join(",");
const keys = (list: readonly Deletion[] | undefined): string => (list ?? []).map((d) => `${d.collection}/${d.id}`).sort().join(",");

section("[deletions] the list: one entry per record, newest first, never a record that exists, capped");
{
  const merged = combineDeletions([[del("a", T("01-02")), del("b", T("01-05"))], [del("a", T("01-09"))]]);
  eq(merged.map((d) => `${d.id}@${d.at.slice(5, 10)}`).join(","), "a@01-09,b@01-05", "one per record, the later time kept, newest first");
  eq(keys(combineDeletions([[del("a", T("01-02")), del("b", T("01-02"))]], (_c, id) => id === "a")), "transactions/b", "a record that exists is left out");
  const junk = [null, 7, "x", { collection: "", id: "a", at: T("01-01") }, { collection: "t", id: "", at: T("01-01") }, { collection: "t", id: "a", at: "soon" }, { collection: "t", id: 5, at: T("01-01") }];
  eq(combineDeletions([junk, "not a list", undefined]).length, 0, "entries that aren't well formed, and lists that aren't lists, are dropped without throwing");
  const many = Array.from({ length: DELETION_CAP + 5 }, (_, i) => del(`r${i}`, new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString()));
  const capped = combineDeletions([many]);
  eq(`${capped.length}|${capped[0].id}|${capped.some((d) => d.id === "r0")}`, `${DELETION_CAP}|r${DELETION_CAP + 4}|false`, "capped at the newest entries");
  const kinds = ["transactions", ROW_DELETED, DELETED_BEFORE].flatMap((c) => many.map((d) => ({ ...d, collection: c, id: `${c}:${d.id}` })));
  eq([undefined, Infinity].map((cap) => combineDeletions([kinds], undefined, cap).filter((d) => d.id !== "cut").length).join(), `${3 * DELETION_CAP},${3 * (DELETION_CAP + 5)}`, "each kind to its own, or all of them, to look one up");
  const present = presentIn({ transactions: [{ id: "x" }], accounts: [{ id: "y" }] });
  eq(`${present("transactions", "x")}|${present("accounts", "x")}|${present("accounts", "y")}`, "true|false|true", "presence is per collection");
}

section("[deletions] the merge plan: a record one side deleted is a choice, suggested by edit time");
{
  // The other device deleted b on 5 Jan; this device still has it, unchanged since 1 Jan.
  const local = { transactions: [txn("a"), txn("b")] };
  const remote = { transactions: [txn("a")] };
  let plan = planMerge(local, remote, { there: [del("b", T("01-05"))] });
  eq(plan.deletions.map((d) => `${d.id}:${d.deletedOn}:${d.suggestion}`).join(","), "b:there:delete", "deleted there, unchanged here: suggested delete");
  eq(`${ids(plan.merged.transactions)}|${plan.summary.onlyHere}|${plan.summary.deletions}|${plan.summary.totalAfter}`, "a|0|1|1", "the plan leaves it out and counts it as a deletion, not as this device's own");
  const kept = applyChoices(plan, {}, { [conflictKey(plan.deletions[0])]: "keep" }, T("02-01"));
  eq(ids(kept.transactions), "a,b", "kept, it stays");
  eq((kept.transactions.find((r) => r.id === "b") as unknown as Transaction).updatedAt, T("02-01"), "and carries the time it was kept, newer than the deletion");
  eq(`${mergedCount(plan, {})}|${mergedCount(plan, { [conflictKey(plan.deletions[0])]: "keep" })}`, "1|2", "the count follows the choice");
  // Changed here after it was deleted there: suggested keep.
  plan = planMerge({ transactions: [txn("a"), txn("b", T("01-07"))] }, remote, { there: [del("b", T("01-05"))] });
  eq(`${plan.deletions[0].suggestion}|${plan.deletions[0].reason}|${ids(plan.merged.transactions)}`, "keep|edited-after|a,b", "edited after the deletion: suggested keep, and the plan keeps it");
  eq((plan.merged.transactions.find((r) => r.id === "b") as unknown as Transaction).updatedAt, T("01-07"), "…as it is: its own edit time already beats the deletion");
  eq(ids(applyChoices(plan, {}, { [conflictKey(plan.deletions[0])]: "delete" }).transactions), "a", "…unless the user deletes it");
  // This device deleted c; the other device still has it.
  plan = planMerge({ transactions: [txn("a")] }, { transactions: [txn("a"), txn("c")] }, { here: [del("c", T("01-05"))] });
  eq(`${plan.deletions.map((d) => `${d.id}:${d.deletedOn}:${d.suggestion}`).join(",")}|${ids(plan.merged.transactions)}|${plan.summary.onlyOther}`, "c:here:delete|a|0", "deleted here, still there: suggested delete, not counted as new from the other device");
  // A record on both sides isn't deleted, whatever a list says; one on neither is nothing.
  plan = planMerge({ transactions: [txn("a")] }, { transactions: [txn("a")] }, { here: [del("a", T("01-05")), del("z", T("01-05"))], there: [del("a", T("01-05"))] });
  eq(`${plan.deletions.length}|${plan.summary.identical}`, "0|1", "a list never deletes a record both sides have");
  // Without lists (an older copy's snapshot, or none of this device's own): the union, as before.
  plan = planMerge({ transactions: [txn("a"), txn("b")] }, { transactions: [txn("a"), txn("c")] });
  eq(`${plan.deletions.length}|${ids(plan.merged.transactions)}`, "0|a,b,c", "no lists: every record either side has is kept");
  // A deletion list names a collection: the same id elsewhere is another record.
  plan = planMerge({ accounts: [txn("b")], transactions: [] }, { accounts: [], transactions: [] }, { there: [del("b", T("01-05"))] });
  eq(plan.deletions.length, 0, "a deleted transaction says nothing about an account with the same id");
}

section("[deletions] the store remembers what a write deletes, and forgets what it puts back");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  const t = (id: string): Transaction => ({ id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "" });
  for (const id of ["x", "y"]) await store.saveTransaction(t(id));
  await store.deleteTransaction("x");
  const after = (await store.exportWithFingerprint()).deletions;
  eq(keys(after), "transactions/x", "a deleted transaction is remembered, in storage");
  eq(Number.isFinite(Date.parse(after[0].at)), true, "with the time it was deleted");
  await store.saveTransaction(t("x"));
  eq(keys((await store.exportWithFingerprint()).deletions), "", "made again under the same id, it is no longer deleted");
  // What isn't worth remembering: a card's automatic payment, rebuilt by every device's reconcile,
  // and anything in a collection that never leaves the device.
  const now = T("03-01");
  eq(
    keys(deletionsAfter([], [
      { collection: "transactions", op: "delete", id: "autopay:CC:2026-01-10" },
      { collection: "importBatches", op: "delete", id: "batch1" },
      { collection: "fxRates", op: "delete", id: "r1" },
      { collection: "holdingEvents", op: "delete", id: "e1" },
    ], now)),
    "holdingEvents/e1",
    "only records that travel are remembered, and not a card's automatic payment",
  );
  eq(deletionsAfter([del("q", T("01-01"))], [{ collection: "accounts", op: "put", value: { id: "A9" } }], now), undefined, "an edit that touches no listed record leaves the list alone");
  eq(keys(deletionsAfter([], [{ collection: "transactions", op: "delete", id: "d" }, { collection: "transactions", op: "put", value: { id: "d" } }], now)), "", "the last op on a record decides: deleted then put back, it exists");
}

section("[deletions] a backup restore remembers what it removes; a pull or merge passes lists on");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  const t = (id: string): Transaction => ({ id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "" });
  for (const id of ["keep", "bad1", "bad2"]) await store.saveTransaction(t(id));
  const backup = await store.exportDocument();
  const restored: SnapshotDoc = { ...backup, data: { ...backup.data, transactions: backup.data.transactions.filter((r) => r.id === "keep") } };
  await store.applyDocument(restored, { dirty: true, recordRemoved: true });
  eq(keys((await store.exportWithFingerprint()).deletions), "transactions/bad1,transactions/bad2", "the rows a restore removes are remembered as deleted");
  // A restore that brings a deleted row back: it exists, so it leaves the list.
  await store.applyDocument(backup, { dirty: true, recordRemoved: true });
  eq(keys((await store.exportWithFingerprint()).deletions), "", "a restore that brings them back takes them off the list");
  // A pull: the other device's list is added to this one's, cleaned against the data.
  await store.deleteTransaction("bad1");
  const incoming: SnapshotDoc = {
    ...backup,
    deletions: [
      del("gone", T("01-03")),
      del("keep", T("01-03")),
      { junk: true } as unknown as Deletion,
      // What this device would never remember itself (r17 LOW-4).
      del("app", T("01-03"), "settings"),
      del("r1", T("01-03"), "fxRates"),
      del("b1", T("01-03"), "importBatches"),
      del("x", T("01-03"), "__proto__"),
      del("y", T("01-03"), "gadgets"),
      del("autopay:CC:2026-01-10", T("01-03")),
    ],
  };
  await store.applyDocument(incoming, { learnDeletions: incoming.deletions });
  eq(keys((await store.exportWithFingerprint()).deletions), "transactions/gone", "learned from the snapshot, minus what exists after the pull, what isn't well formed, and what this device wouldn't remember itself");
  // A plain pull doesn't record what it removes: a folder's data replacing another's is no deletion.
  await store.applyDocument({ ...backup, data: { ...backup.data, transactions: [] } }, {});
  eq(keys((await store.exportWithFingerprint()).deletions), "transactions/gone", "a pull that removes rows adds nothing of its own");
  // What a device publishes carries its list; a device with none publishes no field at all.
  eq(keys((await store.exportForPublish()).deletions), "transactions/gone", "the snapshot to publish carries the list");
  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  eq("deletions" in (await fresh.exportForPublish()), false, "nothing deleted: the snapshot is as before");
  eq("deletions" in (await store.exportDocument()), false, "a backup doesn't carry it: no row of a file is on it");
  // Moving to another folder takes the deletions off it: the list is about this folder's data. What stays only
  // makes the device ask (`DELETED_BEFORE`).
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  await store.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  eq(keys((await store.exportWithFingerprint()).deletions), "deletedBefore/transactions:gone", "moving to another folder leaves no deletion on the list, only that it was one");
}

section("[deletions] BUG-03: two devices that each set a holding's first quantity write one record");
{
  const phone = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await phone.saveHolding({ id: "H", name: "Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  const tabletStore = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await tabletStore.applyDocument(await phone.exportDocument(), {});
  await phone.setOpeningPosition("H", { units: 10, cost: 1000, date: "2025-01-01" });
  await new Promise((r) => setTimeout(r, 5));
  await tabletStore.setOpeningPosition("H", { units: 12, cost: 1000, date: "2025-01-01" });
  const plan = planMerge(
    (await phone.exportDocument()).data as unknown as Record<string, Keyed[]>,
    (await tabletStore.exportDocument()).data as unknown as Record<string, Keyed[]>,
  );
  const openings = (plan.merged.holdingEvents ?? []) as unknown as HoldingEvent[];
  eq(`${openings.length}|${plan.summary.conflicts}`, "1|1", "one opening and one conflict, not two openings");
  eq(netUnits(openings), 12, "the newer quantity is pre-selected: 12 units, not 22");
  // An id taken by another kind of record already: a fresh id, never an overwrite.
  const odd = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await odd.saveHolding({ id: "J", name: "Other", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await odd.saveHoldingEvent({ id: "opening-J", holdingId: "J", date: "2025-02-01", type: "buy", units: 3, price: 10 });
  await odd.setOpeningPosition("J", { units: 5, date: "2025-01-01" });
  const evs = odd.getState().holdingEvents;
  eq(`${evs.length}|${evs.find((e) => e.id === "opening-J")?.type}`, "2|buy", "the buy keeps its id; the opening gets another");
}

section("[deletions] r17 HIGH-1: a record that stays never points at one that goes");
{
  const H = (id: string): Keyed => ({ id, name: id, personId: "shared", editedAt: T("01-01") }) as unknown as Keyed;
  const E = (id: string, holdingId: string, at = T("01-01")): Keyed => ({ id, holdingId, editedAt: at }) as unknown as Keyed;
  const order = (plan: ReturnType<typeof planMerge>): string => plan.deletions.map((d) => `${d.collection}/${d.id}:${d.suggestion}:${d.reason}`).sort().join(",");
  // The phone deleted investment H1 with its trade e1; the tablet, not yet synced, recorded a buy
  // e2 on H1. The tablet merges the phone's snapshot.
  const tablet = { holdings: [H("H1")], holdingEvents: [E("e1", "H1"), E("e2", "H1", T("01-08"))] };
  const phone = { holdings: [], holdingEvents: [] };
  const gone = [del("H1", T("01-05"), "holdings"), del("e1", T("01-05"), "holdingEvents")];
  const ctx = { there: gone, refs: recordRefs, partOf: recordWhole, now: T("02-01") };
  let plan = planMerge(tablet, phone, ctx);
  eq(order(plan), "holdingEvents/e1:keep:with,holdings/H1:keep:used", "the investment the new buy uses is suggested kept, with the trade it was deleted with (r18 LOW-1)");
  eq(`${ids(plan.merged.holdings)}|${ids(plan.merged.holdingEvents)}`, "H1|e1,e2", "the plan keeps the investment whole, with the new buy");
  eq((plan.merged.holdings[0] as unknown as { editedAt: string }).editedAt, T("02-01"), "…stamped as kept now, so the phone takes it back without asking again");
  const forced = applyChoices(plan, {}, { [conflictKey({ collection: "holdings", id: "H1" })]: "delete" });
  eq(`${ids(forced.holdings)}|${ids(forced.holdingEvents)}`, "H1|e1,e2", "choosing to delete it anyway is overruled");
  eq(settleDeletions(plan, {}, { "holdings:H1": "delete" }).keptForUse["holdings:H1"], 1, "…and the dialog is told one record keeps it: the new buy, not the old trade that only comes with it");
  eq(mergedCount(plan, { "holdings:H1": "delete" }), 3, "the count agrees");
  // The old trade deleted on purpose: an explicit Delete on it is kept to.
  eq(ids(applyChoices(plan, {}, { "holdingEvents:e1": "delete" }).holdingEvents), "e2", "a trade the user chooses to delete goes, its investment staying");
  // A trade deleted on its own, before the investment: not part of that deletion, so it stays deleted.
  const apart = planMerge(tablet, phone, { ...ctx, there: [del("H1", T("01-05"), "holdings"), del("e1", T("01-03"), "holdingEvents")] });
  eq(order(apart), "holdingEvents/e1:delete:deleted,holdings/H1:keep:used", "a trade deleted earlier by itself is still suggested deleted");
  // Without the link to the investment (an app that passes no `partOf`), as before.
  eq(order(planMerge(tablet, phone, { there: gone, refs: recordRefs })), "holdingEvents/e1:delete:deleted,holdings/H1:keep:used", "no partOf: only what is used is kept");
  // Without the new buy, both go; keeping the trade keeps its investment.
  plan = planMerge({ holdings: [H("H1")], holdingEvents: [E("e1", "H1")] }, phone, ctx);
  eq(order(plan), "holdingEvents/e1:delete:deleted,holdings/H1:delete:deleted", "nothing else uses them: both suggested deleted");
  const keptTrade = applyChoices(plan, {}, { "holdingEvents:e1": "keep" }, T("02-02"));
  eq(`${ids(keptTrade.holdings)}|${ids(keptTrade.holdingEvents)}`, "H1|e1", "keeping the trade keeps its investment");
  eq(`${mergedCount(plan, { "holdingEvents:e1": "keep" })}|${settleDeletions(plan, {}, { "holdingEvents:e1": "keep" }).keptForUse["holdings:H1"]}`, "2|1", "counted, and shown as kept for that trade");
  eq(`${ids(applyChoices(plan, {}, { "holdingEvents:e1": "keep", "holdings:H1": "delete" }).holdings)}`, "H1", "even when the investment itself was chosen deleted");
  // A row kept by its own choice that a kept record uses is still reported as used (r18 NIT), so
  // the dialog locks its Delete instead of offering one that would be overruled.
  eq(settleDeletions(plan, {}, { "holdingEvents:e1": "keep", "holdings:H1": "keep" }).keptForUse["holdings:H1"], 1, "Keep all: the investment still shows the trade that uses it");
  // Kept by its own choice, with its trades only coming with it: its Delete still works (r19 LOW-1).
  const own = settleDeletions(plan, {}, { "holdings:H1": "keep" });
  eq(`${own.choice["holdingEvents:e1"]}|${own.keptWith["holdingEvents:e1"]}|${own.keptForUse["holdings:H1"] ?? 0}`, "keep|holdings:H1|0", "Keep on the investment brings its trade, and the trade doesn't lock the investment");
  eq(ids(applyChoices(plan, {}, { "holdings:H1": "delete" }).holdingEvents), "", "Delete on it then takes the trade too");
  eq(settleDeletions(plan, {}, { "holdingEvents:e1": "delete", "holdings:H1": "delete" }).keptForUse["holdings:H1"] ?? 0, 0, "both chosen Delete: nothing that stays uses the investment, so its Delete isn't locked");

  // The trade row's "comes back with its investment" note (`withWhole`) describes the suggestion,
  // judged without the row's own choice, and never stands in for another reason.
  const withNote = (s: { withWhole: Record<string, string> }): string =>
    Object.entries(s.withWhole).map(([part, whole]) => `${part}>${whole}`).sort().join(",") || "none";
  eq(withNote(settleDeletions(plan, {}, {})), "none", "nothing chosen: both go, no note");
  eq(withNote(settleDeletions(plan, {}, { "holdingEvents:e1": "keep", "holdings:H1": "keep" })), "holdingEvents:e1>holdings:H1", "Keep all: the trade still says it comes back with its investment (r19 NIT)");
  eq(withNote(settleDeletions(plan, {}, { "holdings:H1": "keep" })), "holdingEvents:e1>holdings:H1", "Keep on the investment: the note shows on its trade");
  eq(withNote(settleDeletions(plan, {}, { "holdingEvents:e1": "delete", "holdings:H1": "keep" })), "holdingEvents:e1>holdings:H1", "…and stays when the trade is then chosen Delete: it describes the suggestion");
  eq(withNote(settleDeletions(plan, {}, { "holdingEvents:e1": "keep" })), "none", "Keep on the trade alone: its investment stays only because of that Keep, so no circular note");
  const usedPlan = planMerge(tablet, phone, ctx);
  eq(withNote(settleDeletions(usedPlan, {}, {})), "holdingEvents:e1>holdings:H1", "the new buy keeps the investment: the old trade's note says it comes back with it");
  eq(withNote(settleDeletions(usedPlan, {}, { "holdingEvents:e1": "keep" })), "holdingEvents:e1>holdings:H1", "…also once the trade is chosen Keep, as the new buy keeps the investment anyway");
  // A trade changed after the deletion is kept for that reason; its investment stays because of it.
  const editedPlan = planMerge({ holdings: [H("H1")], holdingEvents: [E("e1", "H1", T("01-09"))] }, phone, ctx);
  eq(order(editedPlan), "holdingEvents/e1:keep:edited-after,holdings/H1:keep:used", "the edited trade is suggested kept, and its investment kept for it");
  eq(withNote(settleDeletions(editedPlan, {}, {})), "none", "…and the trade shows its own reason, not the note");

  // The lock's exclusion, on hand-built plans: a part kept only with this record doesn't lock it;
  // one kept with ANOTHER record, or that a staying record uses, does, as its Delete would be
  // overruled.
  const row = (collection: string, id: string): MergeDeletion => ({ collection, id, record: { id } as unknown as Keyed, deletedOn: "there", at: T("01-05"), suggestion: "delete", reason: "deleted" });
  const handPlan = (deletions: MergeDeletion[], usedBy: Record<string, { key: string; side?: "mine" | "theirs" }[]>, wholes: Record<string, string>) => ({ conflicts: [], deletions, usedBy, wholes });
  // W1 kept by choice; its part p also points at W2.
  const twoWholes = handPlan([row("holdings", "W1"), row("holdingEvents", "p"), row("accounts", "W2")], { "holdings:W1": [{ key: "holdingEvents:p" }], "accounts:W2": [{ key: "holdingEvents:p" }] }, { "holdingEvents:p": "holdings:W1" });
  const s1 = settleDeletions(twoWholes, {}, { "holdings:W1": "keep" });
  eq(`${s1.choice["accounts:W2"]}|${s1.keptForUse["holdings:W1"] ?? 0}|${s1.keptForUse["accounts:W2"] ?? 0}`, "keep|0|1", "p comes back with W1 and doesn't lock W1, but it keeps W2, whose Delete is locked");
  // W kept by choice, its part p used by u, a part of W2 (also kept by choice).
  const chain = handPlan(
    [row("holdings", "W"), row("holdingEvents", "p"), row("accounts", "W2"), row("transactions", "u")],
    { "holdings:W": [{ key: "holdingEvents:p" }], "holdingEvents:p": [{ key: "transactions:u" }] },
    { "holdingEvents:p": "holdings:W", "transactions:u": "accounts:W2" },
  );
  eq(settleDeletions(chain, {}, { "holdings:W": "keep", "accounts:W2": "keep" }).keptForUse["holdings:W"] ?? 0, 1, "p has a staying user of its own, so it locks W");
  eq(settleDeletions(chain, {}, { "holdings:W": "delete", "accounts:W2": "keep" }).choice["holdings:W"], "keep", "…rightly: choosing Delete on W is overruled");
  // W kept by choice; its part p is used only by u, which is chosen Delete: p comes only with W.
  const goneUser = handPlan(
    [row("holdings", "W"), row("holdingEvents", "p"), row("transactions", "u")],
    { "holdings:W": [{ key: "holdingEvents:p" }], "holdingEvents:p": [{ key: "transactions:u" }] },
    { "holdingEvents:p": "holdings:W" },
  );
  const s3 = settleDeletions(goneUser, {}, { "holdings:W": "keep", "transactions:u": "delete" });
  eq(`${s3.choice["holdingEvents:p"]}|${s3.keptForUse["holdings:W"] ?? 0}`, "keep|0", "a part whose only user goes is kept only with W, so it doesn't lock W (r20 N2)");

  // The note's other two tests (r20 L1). Delete on the old trade while the new buy keeps the
  // investment: the note still says what the suggestion was.
  eq(withNote(settleDeletions(usedPlan, {}, { "holdingEvents:e1": "delete" })), "holdingEvents:e1>holdings:H1", "the trade chosen Delete still shows that its suggestion was to come back");
  // The investment edited after the deletion (kept for its own reason), its unchanged trade chosen Keep.
  const editedWhole = planMerge({ holdings: [{ id: "H1", name: "H1", personId: "shared", editedAt: T("01-09") } as unknown as Keyed], holdingEvents: [E("e1", "H1")] }, phone, ctx);
  eq(order(editedWhole), "holdingEvents/e1:keep:with,holdings/H1:keep:edited-after", "the edited investment is suggested kept, its trade with it");
  eq(withNote(settleDeletions(editedWhole, {}, { "holdingEvents:e1": "keep" })), "holdingEvents:e1>holdings:H1", "Keep on the trade: the investment stays for its own reason, so the note shows");

  // "Delete all" (deleteAllChoices): Delete on every row, except a trade of an investment that stays
  // anyway, which comes back with it.
  const both = (data: ReturnType<typeof applyChoices>): string => `${ids(data.holdings)}|${ids(data.holdingEvents)}`;
  const shown = (c: Record<string, string>): string => Object.entries(c).map(([k, v]) => `${k}=${v}`).sort().join(",") || "none";
  let all = deleteAllChoices(usedPlan);
  eq(shown(all), "holdings:H1=delete", "the new buy keeps the investment: its old trade gets no Delete");
  eq(`${both(applyChoices(usedPlan, {}, all))}|${mergedCount(usedPlan, all)}`, "H1|e1,e2|3", "so the investment comes back whole, with the new buy");
  eq(withNote(settleDeletions(usedPlan, {}, all)), "holdingEvents:e1>holdings:H1", "…and the trade's note says why");
  all = deleteAllChoices(usedPlan, {}, { "holdingEvents:e1": "delete" });
  eq(`${shown(all)}|${both(applyChoices(usedPlan, {}, all))}`, "holdingEvents:e1=delete,holdings:H1=delete|H1|e2", "Delete tapped on the trade afterwards deletes that trade alone");
  all = deleteAllChoices(planMerge({ holdings: [H("H1")], holdingEvents: [E("e1", "H1")] }, phone, ctx));
  eq(shown(all), "holdingEvents:e1=delete,holdings:H1=delete", "nothing keeps the investment: both are deleted");
  eq(shown(deleteAllChoices(editedPlan)), "holdingEvents:e1=delete,holdings:H1=delete", "a trade changed after the deletion is deleted too: only its own Keep kept the investment");
  // Two old trades: one picked Keep keeps the investment, so the other comes back with it.
  const twoTrades = planMerge({ holdings: [H("H1")], holdingEvents: [E("e1", "H1"), E("e3", "H1")] }, phone, { ...ctx, there: [...gone, del("e3", T("01-05"), "holdingEvents")] });
  all = deleteAllChoices(twoTrades, {}, { "holdingEvents:e1": "keep" });
  eq(`${shown(all)}|${both(applyChoices(twoTrades, {}, all))}`, "holdingEvents:e1=keep,holdings:H1=delete|H1|e1,e3", "Keep picked on one trade: the investment stays, with both trades");
  eq(both(applyChoices(twoTrades, {}, { "holdingEvents:e1": "keep", "holdingEvents:e3": "delete", "holdings:H1": "delete" })), "H1|e1", "the old Delete all, for comparison, left the investment with part of its trades");
  // A conflict decides whether W is used: only the copy chosen counts, so Delete all depends on it.
  const sided = {
    ...handPlan([row("holdings", "W"), row("holdingEvents", "p")], { "holdings:W": [{ key: "holdingEvents:p" }, { key: "transactions:c", side: "mine" as const }] }, { "holdingEvents:p": "holdings:W" }),
    conflicts: [{ collection: "transactions", id: "c", suggestion: "mine" }] as unknown as ReturnType<typeof planMerge>["conflicts"],
  };
  eq(shown(deleteAllChoices(sided)), "holdings:W=delete", "this device's copy, which uses W, is chosen: W stays and p comes back with it");
  eq(shown(deleteAllChoices(sided, { "transactions:c": "theirs" })), "holdingEvents:p=delete,holdings:W=delete", "the other copy chosen: nothing keeps W, so both are deleted");
  // A part let back that points at another deleted record keeps it, and so that record's own part
  // comes back too: worked out again until nothing changes. (The app's trades point only at their
  // investment, so only a hand-built plan has this shape.)
  const chained = handPlan(
    [row("holdings", "W1"), row("holdingEvents", "p"), row("accounts", "W2"), row("transactions", "q")],
    { "holdings:W1": [{ key: "transactions:new" }, { key: "holdingEvents:p" }], "accounts:W2": [{ key: "holdingEvents:p" }] },
    { "holdingEvents:p": "holdings:W1", "transactions:q": "accounts:W2" },
  );
  eq(shown(deleteAllChoices(chained)), "accounts:W2=delete,holdings:W1=delete", "W1 stays for a new record, p with it, W2 for p, and q with W2");

  // UX C: "Delete these" on one batch (records one device deleted at the same moment) is "Delete
  // all" for those records alone. On a plan whose deletions are all one batch, the two agree, with
  // and without a conflict choice that decides whether a record stays.
  const keysOf = (p: { deletions: readonly MergeDeletion[] }): Set<string> => new Set(p.deletions.map((d) => conflictKey(d)));
  const samePlans: Array<[string, Parameters<typeof deleteAllChoices>[0], Record<string, "mine" | "theirs">]> = [
    ["usedPlan", usedPlan, {}],
    ["editedPlan", editedPlan, {}],
    ["twoTrades", twoTrades, {}],
    ["sided, this device's copy", sided, {}],
    ["sided, the other copy", sided, { "transactions:c": "theirs" }],
    ["chained", chained, {}],
  ];
  for (const [name, p, c] of samePlans) {
    eq(shown(deleteTheseChoices(p, c, {}, keysOf(p))), shown(deleteAllChoices(p, c)), `one batch, ${name}: "Delete these" is "Delete all"`);
  }
  // Two batches: "Delete these" on one leaves the other as it was, and every choice already made.
  const rowAt = (collection: string, id: string, at: string, deletedOn: MergeDeletion["deletedOn"] = "there"): MergeDeletion => ({ ...row(collection, id), at, deletedOn });
  const twoBatches = handPlan(
    [rowAt("holdings", "W", T("01-05")), rowAt("holdingEvents", "p", T("01-05")), rowAt("transactions", "x", T("01-07")), rowAt("transactions", "y", T("01-07")), rowAt("transactions", "z", T("01-05"), "here")],
    { "holdings:W": [{ key: "holdingEvents:p" }, { key: "transactions:new" }] },
    { "holdingEvents:p": "holdings:W" },
  );
  const batches = deletionBatches(twoBatches.deletions);
  eq(batches.map((b) => `${b.items.map((d) => d.id).join("+")}`).join(" / "), "W+p / x+y / z", "batches: same device and same moment, in the plan's order; the same moment on the other device is its own batch");
  const first = new Set(batches[0]!.items.map((d) => conflictKey(d)));
  const fixed = { "transactions:x": "keep" as const, "transactions:z": "keep" as const };
  eq(shown(deleteTheseChoices(twoBatches, {}, fixed, first)), "holdings:W=delete,transactions:x=keep,transactions:z=keep", "only its own batch changes: W is used by a new record and stays, so p comes back with it, as Delete all would");
  const second = new Set(batches[1]!.items.map((d) => conflictKey(d)));
  eq(shown(deleteTheseChoices(twoBatches, {}, fixed, second)), "transactions:x=delete,transactions:y=delete,transactions:z=keep", "the other batch: both deleted, the earlier choices elsewhere untouched");
  eq(shown(deleteTheseChoices(twoBatches, {}, { "holdingEvents:p": "keep" }, second)), "holdingEvents:p=keep,transactions:x=delete,transactions:y=delete", "a pick in another batch stays as it was");
  eq(shown(deleteTheseChoices(twoBatches, {}, {}, new Set())), "none", "an empty batch changes nothing");
  // The dialog's layers: Delete all or Keep all, then a batch's mode, then rows picked one by one.
  const layered = (bulk: "delete" | "keep" | null, picked: Record<string, "delete" | "keep">, modes: Record<string, "delete" | "keep">): string =>
    shown(dialogDeletionChoices(twoBatches, {}, bulk, picked, batches, modes));
  const [b1, b2] = [batches[0]!.key, batches[1]!.key];
  eq(layered(null, {}, {}), "none", "nothing chosen: every row keeps its suggestion");
  eq(layered("delete", {}, {}), shown(deleteAllChoices(twoBatches)), "Delete all alone is unchanged");
  eq(layered(null, { "holdings:W": "keep" }, {}), "holdings:W=keep", "a pick alone is unchanged");
  eq(layered("delete", {}, { [b2]: "keep" }), "holdings:W=delete,transactions:x=keep,transactions:y=keep,transactions:z=delete", "Delete all, then Keep these on one batch: only that batch is kept");
  eq(layered("keep", {}, { [b1]: "delete" }), "holdings:W=delete,transactions:x=keep,transactions:y=keep,transactions:z=keep", "Keep all, then Delete these on the investment's batch: its used investment's trade gets no Delete, as with Delete all");
  eq(layered("keep", { "transactions:x": "delete" }, { [b2]: "keep" }), "holdingEvents:p=keep,holdings:W=keep,transactions:x=delete,transactions:y=keep,transactions:z=keep", "a row picked in a batch wins over the batch's mode");
  eq(layered(null, {}, { [b1]: "delete", [b2]: "delete" }), shown(deleteAllChoices({ ...twoBatches, deletions: twoBatches.deletions.filter((d) => d.deletedOn === "there") })), "Delete these on every batch of one device is Delete all on that device's records");

  // A later batch holding a record that uses an earlier batch's record (review round 2, LOW 1). The
  // other device deleted trade x at one moment, then investment W with its last trade p; this
  // device edited p and x since, so both are suggested back. Done batch by batch, the first pass saw
  // x (still suggested back) keep W, so it let p back; the second deleted x, and p, back, kept W.
  const reasonAt = (collection: string, id: string, at: string, reason: MergeDeletion["reason"]): MergeDeletion => ({
    ...row(collection, id),
    at,
    reason,
    suggestion: reason === "deleted" ? "delete" : "keep",
  });
  const userLater = handPlan(
    [reasonAt("holdings", "W", T("01-07"), "deleted"), reasonAt("holdingEvents", "p", T("01-07"), "edited-after"), reasonAt("holdingEvents", "x", T("01-05"), "edited-after")],
    { "holdings:W": [{ key: "holdingEvents:p" }, { key: "holdingEvents:x" }] },
    { "holdingEvents:p": "holdings:W" },
  );
  const ulBatches = deletionBatches(userLater.deletions);
  eq(ulBatches.length, 2, "(two batches: W and p, then x)");
  const everyBatch = (b: typeof ulBatches): Record<string, "delete"> => Object.fromEntries(b.map((x) => [x.key, "delete" as const]));
  const outcome = (p: Parameters<typeof settleDeletions>[0], c: Record<string, DeletionChoice>): string => shown(settleDeletions(p, {}, c).choice);
  eq(
    outcome(userLater, dialogDeletionChoices(userLater, {}, null, {}, ulBatches, everyBatch(ulBatches))),
    "holdingEvents:p=delete,holdingEvents:x=delete,holdings:W=delete",
    "Delete these on both batches deletes all three, as Delete all does",
  );
  eq(outcome(userLater, deleteAllChoices(userLater)), "holdingEvents:p=delete,holdingEvents:x=delete,holdings:W=delete", "(Delete all, worked out by hand: nothing that stays uses W)");
  eq(
    outcome(userLater, dialogDeletionChoices(userLater, {}, null, {}, ulBatches, { [ulBatches[0]!.key]: "delete" })),
    "holdingEvents:p=keep,holdingEvents:x=keep,holdings:W=keep",
    "Delete these on W's batch alone: x is still suggested back and uses W, so W stays and p comes back with it",
  );

  // The same over many plans: random investments, their trades in the same batch or another, other
  // rows, both devices, up to three moments, a conflict side that decides a user. With every batch
  // set to delete, the outcome is Delete all's, with and without rows picked one by one.
  let seed = 20261218;
  const rnd = (): number => ((seed = (seed * 48271) % 2147483647), seed / 2147483647);
  const ri = (n: number): number => Math.floor(rnd() * n);
  const any = <V,>(a: readonly V[]): V => a[ri(a.length)]!;
  const reasons = ["deleted", "deleted", "deleted", "edited-after", "clock", "joining"] as const;
  let differ = 0;
  let firstDiff = "";
  for (let i = 0; i < 1500; i++) {
    const moments = [T("01-02"), T("01-03"), T("01-04")].slice(0, 1 + ri(3));
    const dels: MergeDeletion[] = [];
    const usedBy: Record<string, { key: string; side?: ConflictChoice }[]> = {};
    const wholes: Record<string, string> = {};
    const mk = (collection: string, id: string, on: MergeDeletion["deletedOn"], at: string): MergeDeletion => ({ ...reasonAt(collection, id, at, any(reasons)), deletedOn: on });
    for (let w = 0, nW = 1 + ri(3); w < nW; w++) {
      const on = any(["here", "there"] as const);
      const at = any(moments);
      const W = mk("holdings", `W${w}`, on, at);
      dels.push(W);
      for (let k = 0, nP = ri(4); k < nP; k++) {
        const same = rnd() < 0.7;
        const P = mk("holdingEvents", `p${w}_${k}`, same ? on : any(["here", "there"] as const), same ? at : any(moments));
        dels.push(P);
        (usedBy[conflictKey(W)] ??= []).push({ key: conflictKey(P) });
        if (P.deletedOn === on && P.at === at) wholes[conflictKey(P)] = conflictKey(W);
      }
      if (rnd() < 0.3) (usedBy[conflictKey(W)] ??= []).push({ key: `transactions:new${w}` });
      if (rnd() < 0.3) (usedBy[conflictKey(W)] ??= []).push({ key: "transactions:c1", side: any(["mine", "theirs"] as const) });
    }
    for (let x = 0, nX = ri(4); x < nX; x++) dels.push(mk("transactions", `x${x}`, any(["here", "there"] as const), any(moments)));
    for (let j = dels.length - 1; j > 0; j--) {
      const k = ri(j + 1);
      [dels[j], dels[k]] = [dels[k]!, dels[j]!];
    }
    const plan = { ...handPlan(dels, usedBy, wholes), conflicts: [{ collection: "transactions", id: "c1", suggestion: any(["mine", "theirs"] as const) }] } as unknown as Parameters<typeof settleDeletions>[0];
    const choices: Record<string, ConflictChoice> = rnd() < 0.5 ? { "transactions:c1": any(["mine", "theirs"] as const) } : {};
    const picked: Record<string, DeletionChoice> = {};
    if (rnd() < 0.5) for (const d of dels) if (rnd() < 0.2) picked[conflictKey(d)] = any(["delete", "keep"] as const);
    const bs = deletionBatches(dels);
    const viaBatches = shown(settleDeletions(plan, choices, dialogDeletionChoices(plan, choices, null, picked, bs, everyBatch(bs))).choice);
    const viaAll = shown(settleDeletions(plan, choices, deleteAllChoices(plan, choices, picked)).choice);
    if (viaBatches !== viaAll) {
      differ++;
      firstDiff ||= `${viaBatches} vs ${viaAll}`;
    }
  }
  eq(differ, 0, `1,500 random plans: Delete these on every batch settles as Delete all${firstDiff ? ` (first: ${firstDiff})` : ""}`);

  // What a batch's card says stays even with its Delete these (review round 3, MEDIUM 1). The other
  // device deleted investment W with its trades p, q and r at one moment; this device changed p
  // since, so p is suggested back and, as things stand, keeps W. But Delete these deletes p as
  // well, and then nothing keeps W: the card must not say W stays whatever is chosen.
  const editedTrade = handPlan(
    [reasonAt("holdings", "W", T("01-07"), "deleted"), reasonAt("holdingEvents", "p", T("01-07"), "edited-after"), reasonAt("holdingEvents", "q", T("01-07"), "deleted"), reasonAt("holdingEvents", "r", T("01-07"), "deleted")],
    { "holdings:W": [{ key: "holdingEvents:p" }, { key: "holdingEvents:q" }, { key: "holdingEvents:r" }] },
    { "holdingEvents:p": "holdings:W", "holdingEvents:q": "holdings:W", "holdingEvents:r": "holdings:W" },
  );
  const etBatches = deletionBatches(editedTrade.deletions);
  const said = (a: ReturnType<typeof stayAnyway>): string => `used ${a.used.join("+") || "none"}; with ${a.withWhole.join("+") || "none"} (${a.wholes}); other ${a.other.join("+") || "none"}`;
  eq(outcome(editedTrade, {}), "holdingEvents:p=keep,holdingEvents:q=keep,holdingEvents:r=keep,holdings:W=keep", "(as things stand p keeps W, and q and r come back with it)");
  eq(said(stayAnyway(editedTrade, {}, NO_DELETION_PICKS, etBatches, etBatches[0]!)), "used none; with none (0); other none", "with Delete these all four go, so the card says none stays");
  // A new buy recorded since (not a deletion, so no button here deletes it) does keep W.
  const newBuy = { ...editedTrade, usedBy: { "holdings:W": [...editedTrade.usedBy["holdings:W"]!, { key: "holdingEvents:new" }] } };
  eq(said(stayAnyway(newBuy, {}, NO_DELETION_PICKS, etBatches, etBatches[0]!)), "used holdings:W; with holdingEvents:p+holdingEvents:q+holdingEvents:r (1); other none", "a new buy keeps W, and the three trades come back with it");
  // Rows picked inside the card, and the card's own button, don't change the answer, so a row tapped
  // there doesn't move.
  const tapped = pickDeletions(pickDeletions(NO_DELETION_PICKS, { kind: "batch", batch: etBatches[0]!.key, keys: [], choice: "keep" }), { kind: "row", key: "holdingEvents:q", choice: "delete" });
  eq(said(stayAnyway(newBuy, {}, tapped, etBatches, etBatches[0]!)), said(stayAnyway(newBuy, {}, NO_DELETION_PICKS, etBatches, etBatches[0]!)), "the same after Keep these and a row tapped inside the card");
  // A record kept by a pick in ANOTHER batch is used by a record that stays: the user is outside.
  const twoMoments = handPlan(
    [reasonAt("holdings", "W", T("01-07"), "deleted"), reasonAt("holdingEvents", "p", T("01-07"), "deleted"), reasonAt("holdingEvents", "x", T("01-05"), "deleted"), reasonAt("transactions", "a", T("01-07"), "deleted"), reasonAt("transactions", "b", T("01-07"), "deleted"), reasonAt("transactions", "c", T("01-07"), "deleted")],
    { "holdings:W": [{ key: "holdingEvents:p" }, { key: "holdingEvents:x" }] },
    { "holdingEvents:p": "holdings:W" },
  );
  const tmBatches = deletionBatches(twoMoments.deletions);
  const keepX = pickDeletions(NO_DELETION_PICKS, { kind: "row", key: "holdingEvents:x", choice: "keep" });
  eq(said(stayAnyway(twoMoments, {}, keepX, tmBatches, tmBatches[0]!)), "used holdings:W; with holdingEvents:p (1); other none", "x, kept in the other batch, keeps W");
  // Over the random plans: what the card counts is exactly what that tap keeps in the batch, and
  // nothing stays for an unnamed reason.
  let wrongCount = 0;
  let unnamed = 0;
  let quick = 0;
  let worked = 0;
  seed = 4242;
  for (let i = 0; i < 400; i++) {
    const moments = [T("01-02"), T("01-03")].slice(0, 1 + ri(2));
    const dels: MergeDeletion[] = [];
    const usedBy: Record<string, { key: string; side?: ConflictChoice }[]> = {};
    const wholes: Record<string, string> = {};
    const mk = (collection: string, id: string, on: MergeDeletion["deletedOn"], at: string): MergeDeletion => ({ ...reasonAt(collection, id, at, any(reasons)), deletedOn: on });
    for (let w = 0, nW = 1 + ri(3); w < nW; w++) {
      const on = any(["here", "there"] as const);
      const at = any(moments);
      const W = mk("holdings", `W${w}`, on, at);
      dels.push(W);
      for (let k = 0, nP = ri(4); k < nP; k++) {
        const same = rnd() < 0.7;
        const P = mk("holdingEvents", `p${w}_${k}`, same ? on : any(["here", "there"] as const), same ? at : any(moments));
        dels.push(P);
        (usedBy[conflictKey(W)] ??= []).push({ key: conflictKey(P) });
        if (P.deletedOn === on && P.at === at) wholes[conflictKey(P)] = conflictKey(W);
      }
      if (rnd() < 0.3) (usedBy[conflictKey(W)] ??= []).push({ key: `transactions:new${w}` });
    }
    const plan = handPlan(dels, usedBy, wholes) as unknown as Parameters<typeof settleDeletions>[0];
    const bs = deletionBatches(dels);
    let picks: DeletionPicks = NO_DELETION_PICKS;
    if (rnd() < 0.3) picks = pickDeletions(picks, { kind: "all", choice: any(["delete", "keep"] as const) });
    for (const d of dels) if (rnd() < 0.2) picks = pickDeletions(picks, { kind: "row", key: conflictKey(d), choice: any(["delete", "keep"] as const) });
    for (const b of bs) {
      const a = stayAnyway(plan, {}, picks, bs, b);
      if (a.other.length > 0) unnamed++;
      const keys = b.items.map((d) => conflictKey(d));
      const inside = new Set(keys);
      if (keys.some((k) => (usedBy[k] ?? []).some((u) => !inside.has(u.key)))) worked++;
      else quick++;
      const after = pickDeletions(picks, { kind: "batch", batch: b.key, keys, choice: "delete" });
      const s = settleDeletions(plan, {}, dialogDeletionChoices(plan, {}, after.bulk, after.picked, bs, after.batchMode));
      const kept = keys.filter((k) => s.choice[k] === "keep").sort().join(",");
      if (kept !== [...a.used, ...a.withWhole, ...a.other].sort().join(",")) wrongCount++;
    }
  }
  eq(wrongCount, 0, "400 random plans: the card counts exactly what its Delete these would keep");
  eq(unnamed, 0, "and each for a reason it names: used, or back with its investment");
  ok(quick > 100 && worked > 100, `both kinds of batch are in that run: ${quick} that nothing outside uses (answered without working out), ${worked} that something outside does`);

  // Investments deleted one at a time, each with its trades: one card each. Working out every card
  // in full cost as much as the whole merge, per card, on every tap (300 cards: over a second here,
  // several seconds on a phone). A card whose records nothing outside it uses is answered at once.
  {
    const dels: MergeDeletion[] = [];
    const usedBy: Record<string, { key: string }[]> = {};
    const wholes: Record<string, string> = {};
    for (let w = 0; w < 300; w++) {
      const at = new Date(Date.UTC(2026, 0, 2, 0, 0, w)).toISOString();
      const W = { ...reasonAt("holdings", `W${w}`, at, "deleted"), deletedOn: "there" as const };
      dels.push(W);
      for (let k = 0; k < 8; k++) {
        const P = { ...reasonAt("holdingEvents", `p${w}_${k}`, at, "deleted"), deletedOn: "there" as const };
        dels.push(P);
        (usedBy[conflictKey(W)] ??= []).push({ key: conflictKey(P) });
        wholes[conflictKey(P)] = conflictKey(W);
      }
    }
    // Two of them are still used by a new buy here, so they are worked out in full.
    for (const w of [7, 211]) usedBy[`holdings:W${w}`]!.push({ key: `holdingEvents:new${w}` });
    const plan = handPlan(dels, usedBy, wholes) as unknown as Parameters<typeof settleDeletions>[0];
    const bs = deletionBatches(dels);
    eq(bs.length, 300, "(300 cards of 9 records)");
    const started = performance.now();
    const all = bs.map((b) => stayAnyway(plan, {}, NO_DELETION_PICKS, bs, b));
    const took = performance.now() - started;
    eq(all.filter((a) => a.used.length > 0).length, 2, "the two still used say so");
    eq(all.map((a) => a.used.length + a.withWhole.length).reduce((x, y) => x + y, 0), 18, "each of them with its eight trades coming back");
    ok(took < 250, `all 300 cards are worked out in ${took.toFixed(0)} ms (under 250 ms)`);
  }

  // The line under each row (deletionNote): the first reason that applies, in this order.
  const why = (reason: MergeDeletion["reason"], usedBy = 0, whole = false, deletedOn: MergeDeletion["deletedOn"] = "there"): string =>
    deletionNote({ id: "x", reason, deletedOn }, usedBy, whole).split(".")[0] ?? "";
  eq(why("edited-after", 2, true), "Kept: 2 records that stay use it, and would point at nothing without it", "used: kept, whatever else applies");
  eq(why("deleted", 1), "Kept: a record that stays uses it, and would point at nothing without it", "one user, said in the singular");
  eq(deletionNote({ id: "x", reason: "edited-after", deletedOn: "there" }, 0, true), "Suggested: keep it. It was deleted together with its investment, which stays, so the investment comes back whole.", "comes back whole, before its own reason");
  eq(deletionNote({ id: "x", reason: "edited-after", deletedOn: "there" }, 0, false), "Suggested: keep it. It was changed on this device after it was deleted.", "changed after: deleted on the other device, so changed on this one");
  eq(deletionNote({ id: "x", reason: "edited-after", deletedOn: "here" }, 0, false), "Suggested: keep it. It was changed on the other device after it was deleted.", "…and the other way round");
  eq(why("clock"), "Suggested: keep it", "a clock running ahead: keep");
  eq(deletionNote({ id: "x", reason: "in-file", deletedOn: "there" }, 0, false), "Suggested: keep it. A file imported on this device has it too, and that import wasn't known where it was deleted.", "a file has it: imported here when it was deleted there");
  eq(deletionNote({ id: "x", reason: "in-file", deletedOn: "here" }, 0, false), "Suggested: keep it. A file imported on the other device has it too, and that import wasn't known where it was deleted.", "…and the other way round");
  eq(deletionNote({ id: "x", reason: "joining", deletedOn: "there" }, 0, false).includes("first sync"), true, "joining: says it is this device's first sync");
  eq(deletionNote({ id: "x", reason: "with", deletedOn: "there" }, 0, false), "Suggested: delete it, as it was deleted and not changed since.", "otherwise: delete");
  {
    // The end of a deposit has one id on every device, so the one deleted may not be this very one (BUG-130).
    const end = settledIds("FD", 1);
    const first = firstEntryIds(end.deposits[0]!);
    for (const id of [end.sale, end.entry, end.deposits[0]!, first.opening, first.value]) {
      eq(deletionNote({ id, reason: "deleted", deletedOn: "there" }, 0, false), "Suggested: delete it, as it was deleted and not changed since. But the other device may have recorded it too and deleted only its own: if this one is right, keep it.", `${id}: says when to keep it`);
    }
    eq(deletionNote({ id: end.entry, reason: "deleted", deletedOn: "here" }, 0, false), "Suggested: delete it, as it was deleted and not changed since. But this device may have recorded it too and deleted only its own: if the other device's is right, keep it.", "…and the other way round");
    eq(deletionNote({ id: end.entry, reason: "edited-after", deletedOn: "there" }, 0, false), "Suggested: keep it. It was changed on this device after it was deleted.", "…but not where keeping it is suggested");
    for (const id of [firstEntryIds("FD").opening, "imptxn:payout-FD", "0b51c7de-0000-4000-8000-000000000001"]) {
      eq(deletionNote({ id, reason: "deleted", deletedOn: "there" }, 0, false), "Suggested: delete it, as it was deleted and not changed since.", `${id}: nothing more`);
    }
    // On the card of records deleted together, as their rows are out of sight there.
    const among = (deletedOn: MergeDeletion["deletedOn"], ...list: [string, MergeDeletion["suggestion"]][]): string | undefined =>
      batchNote(list.map(([id, suggestion]) => ({ id, suggestion, deletedOn })));
    eq(among("there", ["x", "delete"], [end.sale, "delete"]), "A deposit's payout or renewal is among them, and the other device may have recorded it too and deleted only its own: if this one is right, keep it.", "one of many: the card says it");
    eq(among("here", [end.entry, "delete"], ["x", "keep"]), "A deposit's payout or renewal is among them, and this device may have recorded it too and deleted only its own: if the other device's is right, keep it.", "…and the other way round");
    eq(among("there", ["x", "delete"], [end.sale, "keep"], [end.entry, "keep"]), undefined, "…but not when keeping the deposit's is suggested");
    eq(among("there", ["x", "delete"], [firstEntryIds("FD").opening, "delete"]), undefined, "…nor when none of them is one");
  }

  // Accounts and categories, both ways. The phone deleted account A2 and category cGifts, both
  // unused there; the tablet's new expense uses both.
  const acct = (id: string): Keyed => ({ id, name: id, personId: "p1", editedAt: T("01-01") }) as unknown as Keyed;
  const cat = (id: string, parentId?: string): Keyed => ({ id, name: id, ...(parentId ? { parentId } : {}), editedAt: T("01-01") }) as unknown as Keyed;
  const gift = { id: "gift1", accountId: "A2", categoryId: "cGifts", personId: "p1", updatedAt: T("01-08") } as unknown as Keyed;
  const tabletData = { accounts: [acct("A1"), acct("A2")], categories: [cat("cGifts")], transactions: [gift] };
  const phoneData = { accounts: [acct("A1")], categories: [], transactions: [] };
  const lists = [del("A2", T("01-05"), "accounts"), del("cGifts", T("01-05"), "categories")];
  plan = planMerge(tabletData, phoneData, { there: lists, refs: recordRefs });
  eq(order(plan), "accounts/A2:keep:used,categories/cGifts:keep:used", "deleted there, used by an expense here: both kept");
  plan = planMerge(phoneData, tabletData, { here: lists, refs: recordRefs });
  eq(`${order(plan)}|${ids(plan.merged.accounts)}|${ids(plan.merged.transactions)}`, "accounts/A2:keep:used,categories/cGifts:keep:used|A1,A2|gift1", "deleted here, used by the other device's new expense: both come back with it");

  // The other fields that point at a record, each on its own.
  const uses = (collection: string, record: Record<string, unknown>, target: string, id: string): string => {
    const user = { id: "u", ...record } as unknown as Keyed;
    const local: Record<string, Keyed[]> = { [collection]: [user] };
    local[target] = [...(local[target] ?? []), { id } as unknown as Keyed];
    const remote: Record<string, Keyed[]> = { [collection]: [user] };
    return planMerge(local, remote, { there: [del(id, T("01-05"), target)], refs: recordRefs }).deletions[0]?.reason ?? "none";
  };
  eq(
    [
      uses("transactions", { transferToAccountId: "B" }, "accounts", "B"),
      uses("transactions", { personId: "shared", sharedWith: ["p1", "p2"] }, "people", "p2"),
      uses("holdings", { cashAccountId: "B" }, "accounts", "B"),
      uses("holdings", { personId: "p3" }, "people", "p3"),
      uses("accounts", { autopay: { fromAccountId: "B" } }, "accounts", "B"),
      uses("categories", { parentId: "c0" }, "categories", "c0"),
    ].join(","),
    "used,used,used,used,used,used",
    "a transfer's destination, a share, a holding's cash account and owner, a card's payer, a parent category",
  );
  eq(uses("holdingEvents", { holdingId: "H", txnId: "t9" }, "transactions", "t9"), "deleted", "not a deposit sale's entry, which the app lets go while the sale stays");

  // A conflict: only the copy chosen counts. The tablet's card still pays from P; the phone deleted
  // P, which cleared the card's auto-pay there, a later edit.
  const card = (autopay: boolean, at: string): Keyed =>
    ({ id: "C", name: "Card", personId: "p1", ...(autopay ? { autopay: { fromAccountId: "P" } } : {}), editedAt: at }) as unknown as Keyed;
  plan = planMerge({ accounts: [card(true, T("01-01")), acct("P")] }, { accounts: [card(false, T("01-05"))] }, { there: [del("P", T("01-05"), "accounts")], refs: recordRefs });
  eq(`${plan.conflicts[0]?.suggestion}|${order(plan)}`, "theirs|accounts/P:delete:deleted", "the phone's card, the later edit, is pre-selected, and nothing else uses P");
  eq(ids(applyChoices(plan, { "accounts:C": "mine" }, {}).accounts), "C,P", "choosing the card that still pays from P keeps P");
  eq(mergedCount(plan, {}, { "accounts:C": "mine" }), 2, "…and the count says so");
}

section("[deletions] UX C: what each tap in the merge dialog's deletions does to the choices");
{
  const json = (s: DeletionPicks): string => JSON.stringify(s);
  let s = pickDeletions(NO_DELETION_PICKS, { kind: "row", key: "a", choice: "keep" });
  s = pickDeletions(s, { kind: "row", key: "b", choice: "delete" });
  eq(json(NO_DELETION_PICKS), '{"bulk":null,"batchMode":{},"picked":{}}', "the starting picks are never changed in place");
  const beforeBatch = s;
  s = pickDeletions(s, { kind: "batch", batch: "B1", keys: ["a", "c"], choice: "delete" });
  eq(json(s), '{"bulk":null,"batchMode":{"B1":"delete"},"picked":{"b":"delete"}}', "a batch's button forgets the rows picked inside that batch, and only those");
  eq(json(beforeBatch), '{"bulk":null,"batchMode":{},"picked":{"a":"keep","b":"delete"}}', "(the earlier picks are a new object, as React needs)");
  s = pickDeletions(s, { kind: "row", key: "a", choice: "keep" });
  eq(json(s), '{"bulk":null,"batchMode":{"B1":"delete"},"picked":{"b":"delete","a":"keep"}}', "a row picked after its batch's button is a pick on top of it");
  s = pickDeletions(s, { kind: "batch", batch: "B2", keys: ["d"], choice: "keep" });
  eq(json(s), '{"bulk":null,"batchMode":{"B1":"delete","B2":"keep"},"picked":{"b":"delete","a":"keep"}}', "another batch's button leaves the first batch and every pick outside it as they were");
  s = pickDeletions(s, { kind: "all", choice: "keep" });
  eq(json(s), '{"bulk":"keep","batchMode":{},"picked":{}}', "Keep all starts again from it: every batch's button and every pick is forgotten");
  eq(json(pickDeletions(s, { kind: "batch", batch: "B1", keys: ["a"], choice: "delete" })), '{"bulk":"keep","batchMode":{"B1":"delete"},"picked":{}}', "a batch's button after Keep all leaves Keep all on for the other batches");
  s = pickDeletions(s, { kind: "all", choice: "delete" });
  eq(json(s), '{"bulk":"delete","batchMode":{},"picked":{}}', "and so does Delete all");
}

section("[deletions] r17 MEDIUM-1: what a restore or a confirmed load brings back stays back");
{
  const make = async (): Promise<Awaited<ReturnType<typeof createPortfolioStore>>> => {
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.savePerson({ id: "p1", name: "Ravi" });
    await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
    const t = (id: string): Transaction => ({ id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "" });
    for (const id of ["t1", "x1", "x2"]) await store.saveTransaction(t(id));
    return store;
  };
  const store = await make();
  const backup = await store.exportDocument();
  await store.deleteTransaction("x1");
  await store.deleteTransaction("x2");
  const deletedAt = (await store.exportWithFingerprint()).deletions.find((d) => d.id === "x1")!.at;
  await new Promise((r) => setTimeout(r, 5));
  // Regretted: the backup restored. The other device, which learned the deletions, merges.
  await store.applyDocument(backup, { dirty: true, recordRemoved: true });
  const restored = (await store.exportWithFingerprint()).doc.data as unknown as Record<string, Keyed[]>;
  const x1 = restored.transactions.find((r) => r.id === "x1") as unknown as Transaction;
  eq(Date.parse(x1.updatedAt) > Date.parse(deletedAt), true, "the restored row carries an edit time after its deletion");
  const tablet = { ...restored, transactions: restored.transactions.filter((r) => r.id === "t1") };
  const lists = [del("x1", deletedAt), del("x2", deletedAt)];
  eq(
    planMerge(restored, tablet, { there: lists }).deletions.map((d) => `${d.id}:${d.suggestion}:${d.reason}`).join(","),
    "x1:keep:edited-after,x2:keep:edited-after",
    "the phone's next merge with the device that remembers the deletion suggests keeping them",
  );
  eq(
    planMerge(tablet, restored, { here: lists }).deletions.map((d) => `${d.id}:${d.suggestion}`).join(","),
    "x1:keep,x2:keep",
    "and that device, merging or loading the restore, takes them back without suggesting to delete them",
  );
  // The same for a snapshot the user loads that brings back what this device deleted.
  const phone = await make();
  const theirs = await phone.exportDocument();
  await phone.deleteTransaction("x1");
  const at = (await phone.exportWithFingerprint()).deletions[0].at;
  await new Promise((r) => setTimeout(r, 5));
  await phone.applyDocument(theirs, {});
  const loaded = phone.getState().transactions.find((t) => t.id === "x1")!;
  eq(Date.parse(loaded.updatedAt) > Date.parse(at), true, "a load that brings one back stamps it too");
  eq(phone.getState().transactions.find((t) => t.id === "t1")!.updatedAt, theirs.data.transactions.find((r) => r.id === "t1")!.updatedAt, "and leaves every other record as it came");
}

section("[deletions] what a restore changes back has the time of the restore, so a merge elsewhere starts on it (BUG-155)");
{
  const now = T("03-10");
  const typed = (amount: number, updatedAt: string): Keyed => ({ ...txn("x"), amount, updatedAt }) as Keyed;
  const over = (rec: Keyed, was: Keyed, at = now): string => {
    const r = restoredOver(rec, was, at) as Keyed & { updatedAt?: string; editedAt?: string };
    // The other device still has what was here, and its clock is right.
    const { suggestion } = suggestFor(was, r, Date.parse(now) + 60_000);
    return `${r === rec ? "as in the backup" : (r.updatedAt ?? r.editedAt)}|${suggestion === "theirs" ? "restored" : "other"}`;
  };
  const old = typed(100, T("01-05"));
  eq(over(old, typed(200, T("02-01"))), `${now}|restored`, "changed after the backup: the time of the restore");
  eq(over(old, typed(200, T("01-05"))), `${now}|restored`, "changed by an older version, which leaves the time as it was: the same");
  eq(over({ id: "A", name: "Bank" } as Keyed, { id: "A", name: "Renamed" } as Keyed), `${now}|restored`, "changed when no time was kept yet: the same, in the field of such a record");
  eq(over(old, typed(200, T("01-04"))), "as in the backup|restored", "the backup has the later copy, as after a move to another folder: it wins as it is");
  const twice = restoredOver(old, restoredOver(old, typed(200, T("02-01")), T("02-20")), now);
  eq(`${(twice as unknown as Transaction).updatedAt}|${suggestFor(typed(200, T("02-01")), twice, Date.parse(now)).suggestion}`, `${T("02-20")}|theirs`, "restored a second time: the content is the same, and the time of the first restore stays");
  eq(over(old, old), "as in the backup|other", "nothing changed: nothing written");
  // The clock of this device is a day behind, or a day ahead. The other device changed the entry a minute ago.
  eq(over(old, typed(200, now), T("03-09")), `${now.replace(".000Z", ".001Z")}|restored`, "a clock a day behind: just after the copy that it goes over");
  eq(over(old, typed(200, now), T("03-11")), `${T("03-11")}|restored`, "a clock a day ahead: by that clock, and the other device can still compare it");
  eq(over(old, typed(200, "2926-01-01T00:00:00.000Z")), `${now}|other`, "a copy dated centuries ahead: its time isn't taken over");
  eq(over(old, typed(100, "2926-01-01T00:00:00.000Z")), "as in the backup|other", "…also when it says the same: the backup's good time is back");
  // Written by the app since, and by no person: neither is the restored copy.
  const byApp = writtenByApp(typed(200, T("01-05")), T("02-01"));
  const back = restoredOver(old, byApp, now);
  eq(`${suggestFor(byApp, back, Date.parse(now)).suggestion}|${suggestFor(typed(300, T("03-01")), back, Date.parse(now)).suggestion}`, "theirs|mine", "what only the app changed since: the restored copy is the later one, and an edit on another device still counts for more");
  eq(suggestFor(typed(300, T("03-01")), restoredOver(old, back, T("03-11")), Date.parse(now)).suggestion, "mine", "…also after the backup was restored again");
  eq(suggestFor(typed(300, T("03-01")), restoredOver(old, writtenByApp(typed(200, T("02-01")), T("02-02")), now), Date.parse(now)).suggestion, "theirs", "…but not when a person had changed it too");
  eq(suggestFor(typed(300, T("03-01")), restoredOver(old, typed(200, T("01-05")), now), Date.parse(now)).suggestion, "theirs", "…nor when it was changed by an older version, which leaves the time as it was");
  // Kept by a merge since (BUG-174): that is the edit that the backup has, at a later time.
  const kept = keptAt(old, T("02-10")) as Keyed & { updatedAt?: string };
  eq(JSON.stringify(restoredOver(old, kept, now)), JSON.stringify(kept), "kept by a merge since, with the same content: the time of that stays, or a deletion from before it would count again");
  const saved = writtenByApp(old, T("02-20"));
  eq(restoredOver(saved, kept, now) === saved, true, "…unless the backup's was written later than that");
  const wroteOver = restoredOver(old, writtenByApp({ ...typed(200, ""), updatedAt: kept.updatedAt, author: (kept as { author?: string }).author } as Keyed, T("02-12")), now);
  eq([typed(300, T("03-01")), typed(300, T("01-04"))].map((r) => suggestFor(r, wroteOver, Date.parse(now)).suggestion).join(), "mine,theirs", "…and what the app wrote over that: still nobody's edit");
  // The backup has a newer copy than the one that a merge kept here against a deletion: a merge starts on it, but it has
  // the time from before the deletion. So it was deleted on all devices by the next merge, as if nobody had kept it.
  const holds = (rec: Keyed, day = "02-05"): string => {
    const r = restoredOver(rec, kept, now);
    const { deletions } = planMerge({ transactions: [r] }, { transactions: [] }, { there: [del("x", T(day))], now });
    return `${(r as unknown as Transaction).amount} ${deletions.map((d) => `${d.suggestion} ${d.reason}`).join()} ${editTime(r) === editTime(rec)}`;
  };
  eq([typed(150, T("01-20")), writtenByApp(typed(50, T("01-05")), T("01-20")), writtenByApp(old, T("01-20"))].map((x) => holds(x)).join(), "150 keep edited-after true,50 keep edited-after true,100 keep edited-after true", "a correction, an undone import, or the same content written later, over a copy that a merge kept: it stays, and is no edit");
  eq(holds(typed(150, T("01-20")), "02-20"), "150 keep edited-after true", "…also when another device had deleted it once more before the restore: that is a decision made now");
  eq((restoredOver(typed(150, T("01-20")), kept, "2026-02-09T12:00:00.000Z") as unknown as Transaction).updatedAt, kept.updatedAt!.replace(".000Z", ".001Z"), "…and just after the kept copy where this device's clock is behind");
}

section("[deletions] what a holding shows after a restore is what it showed when the backup was made (BUG-155)");
{
  const shows = (s: PortfolioStore): number | null => currentHoldingValue(s.getState().holdingEvents);
  const wait = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  const value = (id: string, amount: number, more: Partial<HoldingEvent> = {}): HoldingEvent => ({ id, holdingId: "H", date: "2026-02-01", type: "valuation", amount, ...more });
  const make = async (): Promise<PortfolioStore> => {
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.saveHolding({ id: "H", name: "Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
    await store.saveHoldingEvent({ id: "b", holdingId: "H", date: "2026-01-01", type: "buy", units: 10, price: 90 });
    return store;
  };
  const back = async (store: PortfolioStore, change: HoldingEvent): Promise<HoldingEvent> => {
    const backup = await store.exportDocument();
    await wait();
    await store.saveHoldingEvent(change);
    await wait();
    await store.applyDocument(backup, { dirty: true, recordRemoved: true });
    return store.getState().holdingEvents.find((e) => e.id === change.id)!;
  };
  const one = await make();
  await one.saveHoldingEvent(value("v", 1000));
  const v = one.getState().holdingEvents.find((e) => e.id === "v")!;
  const plain = await back(one, { ...v, amount: 5000 });
  eq(plain.editedAt! > v.editedAt!, true, "a value typed by hand, corrected and restored: the time of the restore");
  eq(`${shows(one)}|${(plain as { author?: string }).author}`, `1000|restored ${plain.editedAt} ${v.editedAt}`, "…and its amount, with the time from the backup noted, for a purchase that a merge can bring");

  // 5 more units bought in January, entered after the value of 1,000 was typed: it says nothing of those.
  await wait();
  await one.saveHoldingEvent({ id: "late", holdingId: "H", date: "2026-01-20", type: "buy", units: 5, price: 100 });
  eq(shows(one), null, "(a buy entered later leaves the holding without a value)");
  const typed = one.getState().holdingEvents.find((e) => e.id === "v")!;
  const file = await one.exportDocument();
  const first = await back(one, { ...typed, amount: 1500 });
  eq(first.editedAt! > typed.editedAt!, true, "restored over a value that knew the buy: the time of the restore");
  eq(shows(one), null, "…and still the holding has no value, as when the backup was made");
  await wait();
  await one.applyDocument(file, { dirty: true, recordRemoved: true });
  eq(one.getState().holdingEvents.find((e) => e.id === "v")!.editedAt, first.editedAt, "…restored once more: nothing changed, so the time of the first restore stays, as with any record");
  // Another device saved the 1,000 again as it is, for the 15 units, and its clock is five hours ahead.
  const ahead = new Date(Date.now() + 5 * 3_600_000).toISOString();
  await one.applyDocument({ ...file, data: { ...file.data, holdingEvents: file.data.holdingEvents!.map((e) => (e.id === "v" ? { ...typed, editedAt: ahead } : e)) } });
  eq(shows(one), 1000, "(a value said again for the 15 units on a device whose clock is ahead counts)");
  await one.applyDocument(file, { dirty: true, recordRemoved: true });
  eq(`${shows(one)}|${one.getState().holdingEvents.find((e) => e.id === "v")!.editedAt! > ahead}`, "null|true", "…restored over that, it doesn't, and the time is past that copy's, so that device takes it over too");

  // Two copies of one value, as two devices can leave: the one corrected last counts.
  const two = await make();
  const createdAt = T("02-01");
  await two.saveHoldingEvent(value("v1", 1000, { createdAt }));
  await wait();
  await two.saveHoldingEvent(value("v2", 2000, { createdAt }));
  eq(shows(two), 2000, "(of two values with one time, the one saved last counts)");
  await back(two, value("v1", 3000, { createdAt }));
  eq(shows(two), 2000, "…also after the other one was changed and restored");
  const twins = [value("v1", 1000, { createdAt, editedAt: T("02-02") }), value("v2", 2000, { createdAt, editedAt: T("02-03") })] as const;
  eq(currentHoldingValue([writtenByApp(twins[0], T("03-01")), twins[1]]), 2000, "…and after the app alone wrote the other one again");
}

section("[deletions] a restore gives what the app fetches or works out no new time: nobody decided on it (BUG-155)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  const today = "2026-12-23";
  const read = (note: string, date: string, amount: number): HoldingEvent => ({ id: `auto-H-${date}`, holdingId: "H", date, type: "valuation", amount, note });
  const lunch = (amount: number): Transaction => ({ id: "c", date: "2026-06-10", type: "expense", accountId: "CC", personId: "shared", amount, currency: "INR", updatedAt: "" });
  const change = async (amount: number): Promise<void> => {
    await store.saveTransaction(lunch(amount));
    await store.reconcileAutopay(today);
    await store.addValuations([read(AUTO_VALUATION_NOTE, today, amount), read(`${WALLET_VALUATION_NOTE} 1 ETH`, "2026-12-22", amount)]);
  };
  const times = (): string[] => {
    const { transactions, holdingEvents } = store.getState();
    return [...transactions, ...holdingEvents].map((r) => `${r.id} ${r.amount} ${(r as Transaction).updatedAt ?? (r as HoldingEvent).editedAt}`).sort();
  };
  await store.saveAccount({ id: "A", name: "Bank", type: "bank", currency: "INR", personId: "shared", openingBalance: 1000 });
  await store.saveAccount({ id: "CC", name: "Card", type: "creditcard", currency: "INR", personId: "shared", autopay: { fromAccountId: "A", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } });
  await store.saveHolding({ id: "H", name: "Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await change(281);
  const [backup, was] = [await store.exportDocument(), times()];
  await new Promise((r) => setTimeout(r, 5));
  await change(200);
  await store.applyDocument(backup, { dirty: true, recordRemoved: true });
  const now = times();
  eq(was.map((t) => t.split(" ")[1]).join(), "281,281,281,281", "(the lunch, the card's payment of it, a live price and a wallet's value)");
  eq(now.filter((t, i) => t !== was[i]).map((t) => t.split(" ").slice(0, 2).join(" ")).join(), "c 281", "of the four that changed since, only the lunch has the time of the restore");
}

section("[deletions] what a merge keeps against a deletion wins over no edit that a person made meanwhile (BUG-148)");
{
  // "Old" was last edited on 1 January and deleted on the 5th. Another device renamed it on the 10th, and a merge
  // keeps "Old" on 1 February. The next merge has both.
  const named = (name: string, more: object = {}): Keyed => ({ id: "c", name, ...more }) as unknown as Keyed;
  const old = named("Old", { editedAt: T("01-01") });
  const newer = named("New", { editedAt: T("01-10") });
  const now = T("02-01");
  const both = (kept: Keyed): string => `${suggestFor(kept, newer, Date.parse(T("02-02"))).suggestion} ${suggestFor(newer, kept, Date.parse(T("02-02"))).suggestion}`;
  /** Kept by a merge on the device that has it, for `reason`: what the next merge starts on, and what one with the
   *  device that remembers the deletion does. */
  const after = (reason: string, kept: Keyed | undefined, deleted: Deletion, more: Record<string, Keyed[]> = {}): string => {
    const again = planMerge({ [deleted.collection]: [] }, { [deleted.collection]: [kept!], ...more }, { here: [deleted], now: T("02-02") }).deletions[0]!;
    return `${reason}: ${both(kept!)}, ${again.suggestion} ${again.reason}`;
  };
  const want = (reason: string): string => `${reason}: theirs mine, keep edited-after`;
  const gone = del("c", T("01-05"), "categories");
  const uses = { transactions: [{ ...txn("t"), categoryId: "c" } as Keyed] };
  const refs = { refs: recordRefs, now };
  const byUse = planMerge({ categories: [old], ...uses }, { categories: [], transactions: [] }, { ...refs, there: [gone] });
  eq(after(byUse.deletions[0]!.reason, byUse.merged.categories![0], gone), want("used"), "a category that an entry is in: the new name is chosen in advance, on both devices, and it isn't to be deleted again");
  const joins = planMerge({ categories: [old] }, { categories: [] }, { there: [gone], joining: true, now });
  eq(after(joins.deletions[0]!.reason, joins.merged.categories![0], gone), want("joining"), "one kept at the first merge in a folder: the same");
  const tapped = planMerge({ categories: [old] }, { categories: [] }, { there: [gone], now });
  eq(after(tapped.deletions[0]!.reason, applyChoices(tapped, {}, { "categories:c": "keep" }, now).categories![0], gone), want("deleted"), "one that a person keeps: that says nothing about its name");
  const part = del("c", T("01-05"), "holdingEvents");
  const whole = planMerge(
    { holdings: [{ id: "H", personId: "shared", editedAt: T("01-01") } as Keyed], holdingEvents: [{ ...old, holdingId: "H" } as Keyed, { id: "e2", holdingId: "H", editedAt: T("01-08") } as Keyed] },
    { holdings: [], holdingEvents: [] },
    { ...refs, partOf: recordWhole, there: [del("H", T("01-05"), "holdings"), part] },
  );
  eq(after(whole.deletions.find((d) => d.id === "c")!.reason, whole.merged.holdingEvents!.find((e) => e.id === "c"), part), want("with"), "a trade that comes back with its investment");
  const plain = planMerge({ categories: [named("Old")], ...uses }, { categories: [], transactions: [] }, { ...refs, there: [gone] });
  eq(after("used", plain.merged.categories![0], gone), want("used"), "one from before edit times were kept");
  // An edit from before the one that was kept still loses, and so does the same copy without the merge's time.
  const kept = byUse.merged.categories![0]!;
  eq(suggestFor(named("Oldest", { editedAt: "2025-12-01T00:00:00.000Z" }), kept, Date.parse(now)).suggestion, "theirs", "an older name isn't chosen over it");
  eq([[old, kept], [kept, old]].map(([a, b]) => planMerge({ categories: [a!] }, { categories: [b!] }, { now }).merged.categories![0] === kept).join(), "true,true", "beside the same one without the time of the merge it stays as it is");
  ok(JSON.stringify(kept).length - JSON.stringify(old).length <= 70, "it takes about 65 bytes");
}
{
  // The same for a snapshot that is loaded with something this device had deleted. A restore is a decision on
  // what the record says too (BUG-155).
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveCategory({ id: "c", name: "Old" });
  const file = await store.exportDocument();
  const wait = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  const now = async (how: Parameters<PortfolioStore["applyDocument"]>[1]): Promise<Keyed> => {
    await wait();
    await store.deleteCategory("c");
    await wait();
    const renamed = { id: "c", name: "New", editedAt: new Date().toISOString() } as Keyed;
    await wait();
    await store.applyDocument(structuredClone(file), how);
    return renamed;
  };
  const chosen = (renamed: Keyed): string => suggestFor(store.getState().categories[0]!, renamed).suggestion;
  eq(chosen(await now({})), "theirs", "loaded: a name given on another device before that is chosen over it");
  // An import had changed "Old", and its undo put it back under another name.
  const { editedAt } = file.data.categories.find((c) => c.id === "c")!;
  await wait();
  const undone = writtenByApp({ id: "c", name: "Undone", editedAt } as Keyed, new Date().toISOString());
  await now({});
  eq(chosen(undone), "theirs", "…and what the app made of the same edit later, as an undo does");
  eq(chosen(await now({ dirty: true, recordRemoved: true })), "mine", "restored from a backup: the backup's is");
  // An entry of a person's own counts as edited when it comes back, as in a merge (`keptAsEdit`).
  const ofFile = "imptxn:A1:2026-01-20|expense|500|||SHOP#0";
  const entry = async (id: string): Promise<boolean> => {
    await store.saveTransaction(txn(id) as unknown as Transaction);
    const doc = await store.exportDocument();
    await wait();
    await store.deleteTransaction(id);
    await wait();
    await store.applyDocument(structuredClone(doc), {});
    const t = store.getState().transactions.find((x) => x.id === id)!;
    return editTime(t) === Date.parse(t.updatedAt);
  };
  eq([await entry("t"), await entry(ofFile)].join(), "true,false", "loaded: an entry of a person's own counts as edited then, and a row of a file doesn't");
  // Which ones a merge writes so: all that can stand for a row of a file, as a merge can have kept another copy for it.
  const { keptAsEdit } = recurringIn({}, {}, []);
  const event = (id: string, type: HoldingEvent["type"]): Keyed => ({ id, holdingId: "H", date: "2026-01-20", type }) as Keyed;
  eq([
    ["transactions", txn("t")], ["transactions", txn("rule:2026-01-20")], ["holdingEvents", event("e", "buy")], ["holdingEvents", event("e", "opening")],
    ["transactions", txn(ofFile)], ["holdingEvents", event("import:H:x", "buy")], ["holdingEvents", event("e", "valuation")], ["categories", { id: "c" }], ["holdings", { id: "h" }],
  ].map(([collection, record]) => keptAsEdit(collection as string, record as Keyed)).join(), "true,true,true,true,false,false,false,false,false", "typed entries, trades and payments of a rule; not rows of files, typed values, names or investments");
}
{
  // 1,000 was typed for 10 units, and 5 more were bought after that: it says nothing of those (BUG-22). A merge that
  // keeps the value against a deletion doesn't type it again.
  const buy = (id: string, units: number, at: string): HoldingEvent => ({ id, holdingId: "H", date: "2026-01-01", type: "buy", units, price: 100, createdAt: at });
  const value: HoldingEvent = { id: "v", holdingId: "H", date: "2026-01-02", type: "valuation", amount: 1000, createdAt: T("01-02"), editedAt: T("01-03") };
  const bought = [buy("b1", 10, T("01-01")), buy("b2", 5, T("01-20"))];
  const shows = (v: Keyed): number | null => currentHoldingValue([...bought, v as HoldingEvent]);
  const keeps = (v: HoldingEvent, now: string): Keyed => {
    const plan = planMerge({ holdingEvents: [...bought, v] }, { holdingEvents: bought }, { there: [del("v", T("01-25"), "holdingEvents")], now });
    return applyChoices(plan, {}, { "holdingEvents:v": "keep" }, now).holdingEvents!.find((e) => e.id === "v")!;
  };
  eq(shows(value), null, "(a value from before a purchase says nothing of it)");
  eq(shows(keeps(value, T("02-01"))), null, "kept by a merge after the purchase, it still doesn't");
  eq(currentHoldingValue([bought[0]!, keeps(value, T("02-01")) as HoldingEvent]), 1000, "…and it is the value of the 10 without it");
  // Units and their value that were typed in one go have one time.
  const together = [buy("b1", 10, value.editedAt!), value];
  eq([value, keeps(value, T("02-01")), keeps(keeps(value, T("02-01")) as HoldingEvent, T("02-05"))].map((v) => currentHoldingValue([together[0]!, v as HoldingEvent])).join(), "1000,1000,1000", "a purchase that was saved in the same moment as the value is in it, also when merges kept that");
  eq(currentHoldingValue([buy("b1", 10, value.editedAt!.replace(".000Z", ".001Z")), value]), null, "…and one that was saved just after it isn't");
  // One from before edit times were kept was typed when it was made.
  const old = keeps({ ...value, editedAt: undefined }, T("02-01"));
  eq(`${typedTime(old as HoldingEvent)} ${shows(old)}`, "undefined null", "the same for one without an edit time");
  // Restored from a backup on the 15th, with the time from the backup noted.
  const restored = restoredValue({ ...value, editedAt: T("01-22") }, value);
  eq(shows(restored), null, "(nor does one that was restored after the purchase)");
  const again = keeps(restored, T("02-01"));
  eq(shows(again), null, "…also when a merge then keeps it");
  eq(shows(keeps(again as HoldingEvent, T("02-05"))), null, "…and another one after that");
  eq(editTime(again), Date.parse(restored.editedAt!), "…and in the next merge it counts as edited when it was restored");
  eq(shows({ ...again, editedAt: T("02-10") } as Keyed), 1000, "saved once more by hand, it is the value of all 15");
  // The backup had no edit time for it: it was typed when it was made.
  const plain = keeps(restoredValue({ ...value, editedAt: T("01-22") }, { ...value, editedAt: undefined }), T("02-01"));
  eq([plain, keeps(plain as HoldingEvent, T("02-05"))].map((v) => `${typedTime(v as HoldingEvent)} ${shows(v)}`).join(), "undefined null,undefined null", "restored from a backup without an edit time, then kept by one merge and by another: still not typed after the purchase");
  // A restore over one that a merge kept, with the same edit in the backup.
  const merged = keeps(value, T("02-01")) as HoldingEvent;
  const time = T("02-01").replace(".000Z", ".001Z");
  eq(JSON.stringify(restoredValue(merged, value)), JSON.stringify({ ...value, editedAt: time, author: `restored ${time} ${T("01-03")}` }), "restored over one that a merge kept: the note of a restore, which counts as an edit for every version");
  eq([restoredValue(merged, merged) === merged, restoredValue(value, value) === value].join(), "true,true", "…and as it is when the backup has the same time");
}

section("[deletions] a note with a time that can't be read counts as one without it");
{
  const torn = { id: "x", amount: 1, updatedAt: T("01-01"), author: `app ${T("01-01")} not-a-time` } as unknown as Keyed;
  const newer = { id: "x", amount: 1, updatedAt: T("01-09") } as unknown as Keyed;
  eq(`${editTime(torn)} ${JSON.stringify(writtenByApp(torn, T("01-02")))}`, `undefined ${JSON.stringify({ ...torn, updatedAt: T("01-02"), author: `app ${T("01-02")}` })}`, "no edit is known of it");
  const p = planMerge({ transactions: [torn] }, { transactions: [{ ...newer, amount: 2 } as Keyed] }, { now: T("02-01") });
  eq(applyChoices(p, { "transactions:x": "mine" }, {}, T("02-01")).transactions!.map((r) => (r as unknown as Transaction).amount).join(), "1", "a merge goes through, whichever is picked");
  eq(planMerge({ transactions: [torn] }, { transactions: [] }, { there: [del("x", T("01-05"))], joining: true, now: T("02-01") }).merged.transactions!.length, 1, "…and one that keeps it against a deletion");
  const value = { ...torn, author: `app ${T("01-01")} not-a-time ${T("01-03")}` } as Keyed;
  eq([value, writtenByApp(value, T("01-02")), keptAt(value, T("01-02"))].map((r) => `${editTime(r)} ${typedTime(r)}`).join(), Array(3).fill(`undefined ${T("01-03")}`).join(), "the time in a backup that is noted after it stays what it is");
  // The first and the last time there are.
  const [first, last] = [-8.64e15, 8.64e15].map((t) => new Date(t).toISOString()) as [string, string];
  const edge = keptAt({ ...torn, updatedAt: first, author: undefined } as unknown as Keyed, T("01-02"));
  eq([edge, { ...torn, author: `app ${T("01-01")} ${last.replace("Z", "0Z")}` } as Keyed].map((r) => typedTime(writtenByApp(r, T("01-02")))).join(), `${new Date(1 - 8.64e15).toISOString()},${last}`, "the first and the last time that there is go through");
  const start = performance.now();
  const long = editTime({ ...torn, author: `app ${"x".repeat(4000)} a b c d` } as unknown as Keyed);
  eq(editTime({ ...torn, author: `app ${T("01-01")} 2025-12-01T00:00:00.000Z - x` } as unknown as Keyed), Date.parse(T("01-01")), "nor is one with something after it a note");
  ok(long === Date.parse(T("01-01")) && performance.now() - start < 1000, "a very long text that is no note is read at once");
}

section("[deletions] of two copies a merge keeps the one that was written earlier: with a time after the other one's (BUG-174)");
{
  // Three devices. A person corrected a row to 122 on 1 January. It was deleted on the 5th on another device, and
  // its file was imported again on the 7th on a third one. The correction wins over the row, the row over the
  // deletion, and the deletion over the correction, so the three went round for ever.
  const row = (amount: number, updatedAt = ""): Keyed => ({ id: "x", amount, updatedAt }) as unknown as Keyed;
  const corrected = row(122, T("01-01"));
  const imported = writtenByApp(row(69), T("01-07"));
  const now = T("02-01");
  const at = (r: Keyed): string => (r as unknown as Transaction).updatedAt;
  const of = (a: Keyed, b: Keyed): Keyed => planMerge({ transactions: [a] }, { transactions: [b] }, { now }).merged.transactions![0]!;
  const deletion = (r: Keyed, day: string): string => planMerge({ transactions: [r] }, { transactions: [] }, { there: [del("x", T(day))], now }).deletions.map((d) => `${d.suggestion} ${d.reason}`).join();
  eq([deletion(corrected, "01-05"), deletion(imported, "01-05")].join(), "delete deleted,keep edited-after", "(the deletion wins over the one, and not over the other)");
  const kept = of(corrected, imported);
  eq(`${(kept as unknown as Transaction).amount} ${at(kept)} ${deletion(kept, "01-05")}`, `122 ${T("01-07").replace(".000Z", ".001Z")} keep edited-after`, "the correction is kept, as written just after the row: it wins over the deletion too");
  eq(JSON.stringify(of(imported, corrected)), JSON.stringify(kept), "the other device writes the very same");
  eq([of(kept, imported), of(imported, kept), of(kept, corrected), of(corrected, kept)].map((r) => JSON.stringify(r) === JSON.stringify(kept)).join(), "true,true,true,true", "…and merged with either of the two once more, it stays as it is");
  eq(deletion(kept, "01-08"), "delete deleted", "deleted after both were written: that deletion holds, whenever the two met");
  const day = (n: string): Keyed => row(200, T(n));
  eq([suggestFor(kept, day("01-02"), Date.parse(now)).suggestion, suggestFor(kept, row(200, "2025-12-31T00:00:00.000Z"), Date.parse(now)).suggestion].join(), "theirs,mine", "it was corrected on the 1st: a later correction elsewhere is chosen over it, and an earlier one isn't");
  ok(JSON.stringify(kept).length - JSON.stringify(corrected).length <= 70, "it takes about 65 bytes");
  // What the app makes of the correction, as the undo of an import does, has the time of the same edit. It counts for
  // more than the correction, whether a merge kept that one before the undo or after it.
  const chosen = (x: Keyed, y: Keyed): boolean => suggestFor(x, y, Date.parse(now)).suggestion === "mine" && suggestFor(y, x, Date.parse(now)).suggestion === "theirs";
  const back = planMerge({ transactions: [corrected] }, { transactions: [] }, { there: [del("x", T("01-05"))], joining: true, now }).merged.transactions![0]!;
  const twice = of(kept, writtenByApp(row(70), T("01-20")));
  const forms = [corrected, kept, twice, back];
  /** As versions 1.2.0 to 1.5.0 do it: they take the noted time as it is written. */
  const older = (r: Keyed, time: string): Keyed => {
    const { author = "", updatedAt } = r as { author?: string; updatedAt?: string };
    return { ...r, updatedAt: time, author: `app ${time} ${new Date(/^app (\S+) ?(\S*)$/.exec(author)?.[2] || updatedAt!).toISOString()}` } as Keyed;
  };
  const undo = (by: typeof older): string => forms.map((f, i) => forms.map((x) => chosen(by({ ...f, amount: 50 } as Keyed, T(["01-03", "01-08", "01-21", "02-02"][i]!)), x)).join()).join();
  const always = Array(16).fill(true).join();
  eq(undo(writtenByApp), always, "an undo of what was made of it is chosen over it, whichever of the two a merge kept, and when");
  eq(undo(older), always, "…the same when a device on 1.5.0 did the undo");
  const undone = writtenByApp({ ...corrected, amount: 50 } as Keyed, T("01-03"));
  const undoneKept = of(undone, writtenByApp(row(70), T("01-20")));
  eq(forms.map((x) => chosen(undoneKept, x)).join(), "true,true,true,true", "…and when a merge kept the undone one");
  const olderKept = of(older({ ...kept, amount: 50 } as Keyed, T("01-08")), writtenByApp(row(70), T("01-20")));
  eq(forms.map((x) => chosen(olderKept, x)).join(), "true,true,true,true", "…also one that 1.5.0 had undone");
  ok(chosen(writtenByApp({ ...undone, amount: 55 } as Keyed, T("01-10")), undoneKept), "what the app made of that one later is chosen over it as well");
  // The app made something else of the correction on another device, five minutes before the undo or after it.
  const made = [writtenByApp({ ...corrected, amount: 60 } as Keyed, "2026-01-02T23:55:00.000Z"), undone, writtenByApp({ ...corrected, amount: 65 } as Keyed, "2026-01-03T00:05:00.000Z")];
  const each = made.map((r, i) => {
    const once = of(r, writtenByApp(row(70), T(["01-22", "01-20", "01-18"][i]!)));
    return [r, once, of(once, writtenByApp(row(75), T(["01-28", "01-27", "01-26"][i]!)))];
  });
  eq([[1, 0], [2, 1], [2, 0]].flatMap(([x, y]) => each[x!]!.flatMap((r) => each[y!]!.map((s) => chosen(r, s)))).join(), Array(27).fill(true).join(), "of two that the app made the later one is chosen, whichever a merge kept, how often, and over what");
  const years = writtenByApp({ ...undone, amount: 50 } as Keyed, "2096-01-01T00:00:00.000Z");
  eq([undone, years].map((r) => Math.abs(newerTimes(keptAt(r, "2097-01-01T00:00:00.000Z"), corrected)[0]! / Date.parse((r as unknown as Transaction).updatedAt) - 1) < 0.001).join(), "true,true", "…also many years after the edit");
  const [soon, behind] = ["2026-01-01T00:00:00.005Z", "2025-12-31T00:00:00.000Z"].map((time) => keptAt(writtenByApp(corrected, time), T("01-20")));
  eq([soon!, behind!].map((r) => newerTimes(r, undone)[0]! - Date.parse(T("01-01"))).join(), "5,0", "…right after it, and before it by a clock that is behind, which counts as the time of the edit");
  eq([of(undone, undoneKept), of(undoneKept, undone)].map((r) => r === undoneKept).join(), "true,true", "…and beside the one that it was kept from it stays as it is");
  eq([kept, undoneKept].map((r) => `${editTime(r) === Date.parse(T("01-01"))} ${editTime(writtenByApp(r, now)) === Date.parse(T("01-01"))}`).join(), "true true,true true", "the time of the edit stays what it was");
  // 1.5.0 compares the noted time, and then the time of the write.
  const reads = (r: Keyed): number => Date.parse(/^app \S+ (\S+)$/.exec((r as { author?: string }).author ?? "")![1]!);
  eq([kept, twice, undoneKept].map((r) => reads(r) - Date.parse(T("01-01"))).join(), "-1,-1,0", "for 1.5.0 the kept correction is a millisecond older, so an undo wins there too, and the kept undo still wins over the correction");
  // Nobody is asked about two that say the same, and there too it is the time that counts.
  const same = of(corrected, writtenByApp(row(122), T("01-07")));
  eq(`${deletion(same, "01-05")} ${editTime(same) === Date.parse(T("01-01"))}`, "keep edited-after true", "the file has 122 as well: the same");
  eq(JSON.stringify(of(writtenByApp(row(122), T("01-07")), corrected)), JSON.stringify(same), "…on the other device too");
  eq([of(corrected, corrected), of(day("01-03"), corrected), of(corrected, day("01-03"))].map((r) => `${(r as unknown as Transaction).amount} ${at(r).slice(5, 10)} ${"author" in r}`).join(), "122 01-01 false,200 01-03 false,200 01-03 false", "kept as it is: the same twice, or the one that was written last");
  // The other answer, picked by hand.
  const plan = planMerge({ transactions: [day("01-09")] }, { transactions: [corrected] }, { now });
  const picked = applyChoices(plan, { "transactions:x": "theirs" }, {}, now).transactions![0]!;
  eq(`${(picked as unknown as Transaction).amount} ${deletion(picked, "01-08")}`, "122 keep edited-after", "the earlier one picked by hand: it isn't deleted for what was deleted before the other one was written");
  eq(at(picked), T("01-09").replace(".000Z", ".001Z"), "…with a time just after the other one's, not that of the merge: a deletion made in between still holds");
  const mine = planMerge({ transactions: [corrected] }, { transactions: [day("01-09")] }, { now });
  eq(JSON.stringify(applyChoices(mine, { "transactions:x": "mine" }, {}, now).transactions![0]), JSON.stringify(picked), "…the same when it is this device's own");
  const timeless = row(122);
  eq(applyChoices(planMerge({ transactions: [timeless] }, { transactions: [day("01-09")] }, { now }), { "transactions:x": "mine" }, {}, now).transactions![0], timeless, "one without a time gets none: nothing says when it was edited");
  // A clock that is years ahead: such a time isn't taken over.
  const ahead = writtenByApp(row(69), "2926-01-01T00:00:00.000Z");
  eq(of(corrected, ahead), corrected, "beside a copy that is dated centuries ahead it keeps its own time");
  // The opening balance of an account, corrected on two devices.
  const bank = (openingBalance: number, editedAt?: string): Keyed => ({ id: "A", name: "Bank", openingBalance, ...(editedAt ? { editedAt } : {}) }) as unknown as Keyed;
  const first = planMerge({ accounts: [bank(1000, T("01-01"))] }, { accounts: [writtenByApp(bank(0), T("01-20"))] }, { now }).merged.accounts![0]!;
  eq(suggestFor(first, bank(2000, T("01-10")), Date.parse(now)).suggestion, "theirs", "an opening balance that was corrected on the 10th is chosen over the one of the 1st, though a merge wrote that again");
}
{
  // The same for the value of an investment: a purchase that was entered after it, and before the other copy was
  // written, isn't in it (BUG-22).
  const buy = (id: string, units: number, at: string): HoldingEvent => ({ id, holdingId: "H", date: "2026-01-01", type: "buy", units, price: 100, createdAt: at });
  const bought = [buy("b1", 10, T("01-01")), buy("b2", 5, T("01-20"))];
  const value: HoldingEvent = { id: "v", holdingId: "H", date: "2026-01-02", type: "valuation", amount: 1000, createdAt: T("01-02"), editedAt: T("01-03") };
  const other = writtenByApp({ ...value, amount: 900, editedAt: undefined }, T("01-25"));
  const kept = planMerge({ holdingEvents: [...bought, value] }, { holdingEvents: [...bought, other] }, { now: T("02-01") }).merged.holdingEvents!;
  const v = kept.find((e) => e.id === "v") as HoldingEvent;
  eq(`${v.amount} ${v.editedAt! > T("01-25")} ${currentHoldingValue(kept as HoldingEvent[])}`, "1000 true null", "the 1,000 was typed for the first 10 units, and says nothing of the 15");
}

section("[deletions] r17 LOW-1: a clock running ahead, or a deletion dated years ahead");
{
  // The phone's clock runs two hours ahead: its deletion is dated after the tablet's "now".
  const now = "2026-03-01T10:00:00.000Z";
  const ahead = "2026-03-01T12:00:00.000Z";
  let plan = planMerge({ transactions: [txn("a"), txn("x")] }, { transactions: [txn("a")] }, { there: [del("x", ahead)], now });
  const kept = applyChoices(plan, {}, { "transactions:x": "keep" }, now);
  const stamp = (kept.transactions.find((r) => r.id === "x") as unknown as Transaction).updatedAt;
  eq(stamp, "2026-03-01T12:00:00.001Z", "kept, it is stamped just after the deletion, not at this device's earlier time");
  plan = planMerge({ transactions: [txn("a")] }, kept, { here: [del("x", ahead)], now: ahead });
  eq(plan.deletions.map((d) => `${d.suggestion}:${d.reason}`).join(","), "keep:edited-after", "so the phone takes it back without asking again");
  // A deletion dated far ahead can't be compared: keep, and nothing is stamped into the future.
  plan = planMerge({ transactions: [txn("a"), txn("x")] }, { transactions: [txn("a")] }, { there: [del("x", "2926-01-01T00:00:00.000Z")], now });
  eq(`${plan.deletions[0].suggestion}:${plan.deletions[0].reason}`, "keep:clock", "a deletion dated centuries ahead is suggested kept");
  eq((plan.merged.transactions.find((r) => r.id === "x") as unknown as Transaction).updatedAt, T("01-01"), "and its record keeps its own edit time");
  const record = txn("x");
  eq(revived(record, "2926-01-01T00:00:00.000Z", now), record, "the stamp is never set from such a time");
  eq(planMerge({ transactions: [] }, { transactions: [txn("x")] }, { here: [del("x", "2926-01-01T00:00:00.000Z")], now }).deletions[0].suggestion, "keep", "nor does it hold back the record when this device dated it so");
}

section("[deletions] r17 LOW-3: a device's first merge in a folder keeps its own rows");
{
  const local = { transactions: [txn("a"), txn("p1")] };
  const remote = { transactions: [txn("a"), txn("c")] };
  const plan = planMerge(local, remote, { there: [del("p1", T("01-05"))], here: [del("c", T("01-05"))], joining: true, now: T("02-01") });
  eq(plan.deletions.map((d) => `${d.id}:${d.deletedOn}:${d.suggestion}:${d.reason}`).sort().join(","), "c:here:delete:deleted,p1:there:keep:joining", "what the other device deleted there is kept; what this device deleted still goes");
  eq((plan.merged.transactions.find((r) => r.id === "p1") as unknown as Transaction).updatedAt, T("02-01"), "kept, it is stamped, so the other device takes it without asking again");
}

section("[deletions] MEDIUM-2: what the cap cuts off is remembered as a time");
{
  // DELETION_CAP + 3 entries a minute apart: the 3 oldest are cut, the newest of them is r2.
  const minute = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const many = Array.from({ length: DELETION_CAP + 3 }, (_, i) => del(`r${i}`, minute(i)));
  const cut = combineDeletionsCut([many]);
  eq(`${cut.list.length}|${cut.cutAt}`, `${DELETION_CAP}|${minute(2)}`, "cut to the cap, and the newest entry cut (r2) gives the time");
  eq(combineDeletionsCut([many.slice(3)]).cutAt, undefined, "a list within the cap cuts nothing");
  eq(combineDeletionsCut([many], (_c, id) => id === "r5" || id === "r6" || id === "r7").cutAt, undefined, "records that exist are left out first, so nothing is cut");
  eq(laterForgotten(undefined, "junk", 5, T("01-02"), T("01-01")), T("01-02"), "the later of several times; what isn't a time is ignored");
  eq(laterForgotten(undefined, null), undefined, "none at all");
  eq(laterForgotten(T("01-02"), "2926-01-01T00:00:00.000Z"), T("01-02"), "a time centuries ahead of the clock is ignored, or it would win for good");
  const soon = new Date(Date.now() + 3600_000).toISOString();
  eq(laterForgotten(T("01-02"), soon), soon, "an hour ahead still counts");
  // Could a record coming in be such a deletion? Forgotten up to 1 Feb, by hand.
  const at = Date.parse(T("02-01"));
  const could = (rec: Keyed): string => String(mayBeForgotten(rec, at));
  eq(could(txn("a", T("01-15"))), "true", "last changed before then: it could be");
  eq(could(txn("a", T("02-01"))), "true", "…or at that very time");
  eq(could(txn("a", T("02-02"))), "false", "changed after: a deletion it would undo came before that change");
  eq(could({ id: "a" } as Keyed), "true", "no edit time: it could be");
  // A value a price refresh wrote has no edit time, on purpose, but says when it was created.
  const mark = (createdAt: string, extra: Record<string, unknown> = {}): Keyed => ({ id: "auto-h-2026-01-10", holdingId: "h", date: "2026-01-10", type: "valuation", note: "auto: live price", createdAt, ...extra }) as Keyed;
  eq(could(mark(T("02-05"))), "false", "no edit time, created after: a deletion it would undo came before it existed");
  eq(could(mark(T("01-10"))), "true", "no edit time, created before: it could be");
  eq(could(mark(T("01-10"), { editedAt: T("02-05") })), "false", "an edit time, when there is one, says more than the creation time");
  eq(could(mark("junk")), "true", "an unreadable creation time counts as none");
  eq(String(mayBeForgotten(txn("a", T("01-15")), undefined)), "false", "nothing forgotten: nothing could be");
  // The time is read as untrusted: unreadable, or more than a day past this device's clock, counts as none.
  eq(forgottenInstant("junk", T("03-01")), undefined, "an unreadable time counts as none");
  eq(forgottenInstant(T("03-02"), T("03-01")), Date.parse(T("03-02")), "a day ahead of the clock still counts");
  eq(forgottenInstant("2926-01-01T00:00:00.000Z", T("03-01")), undefined, "centuries ahead doesn't, or every record would be flagged until then");
}

section("[deletions] MEDIUM-2: the store keeps the time, passes it on, and drops it with the folder");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  const t = (id: string): Transaction => ({ id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "" });
  await store.saveTransaction(t("x"));
  const forgotten = async (): Promise<string | undefined> => (await store.exportWithFingerprint()).forgottenBefore;
  eq(await forgotten(), undefined, "nothing cut yet: no time");
  // A full list, learned from another device: deletions a minute apart in January.
  const minute = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const full = Array.from({ length: DELETION_CAP }, (_, i) => del(`old${i}`, minute(i)));
  const doc = await store.exportDocument();
  await store.applyDocument(doc, { learnDeletions: full });
  eq(await forgotten(), undefined, "a list that fits is kept whole: no time");
  // One more deletion here: the oldest learned one (old0) is cut.
  await store.deleteTransaction("x");
  eq(await forgotten(), minute(0), "deleting one more cuts the oldest, and its time is kept");
  eq((await store.exportForPublish()).deletionsForgottenBefore, minute(0), "the snapshot to publish carries it");
  eq("deletionsForgottenBefore" in (await store.exportDocument()), false, "a backup doesn't");
  // Learned from another device: the later time wins, an earlier one or junk changes nothing.
  const now = await store.exportDocument();
  await store.applyDocument(now, { learnForgotten: minute(-5) });
  eq(await forgotten(), minute(0), "an earlier time from another device changes nothing");
  await store.applyDocument(now, { learnForgotten: { not: "a time" } });
  eq(await forgotten(), minute(0), "nor does one that isn't a time");
  await store.applyDocument(now, { learnForgotten: T("06-01") });
  eq(await forgotten(), T("06-01"), "a later one is taken");
  // A restore that removes more than the cap: the time of the restore is kept.
  const many = Array.from({ length: DELETION_CAP + 10 }, (_, i) => t(`bad${i}`));
  await store.applyDocument({ ...now, data: { ...now.data, transactions: many } }, { dirty: true });
  const before = Date.now();
  await store.applyDocument(now, { dirty: true, recordRemoved: true });
  const kept = Date.parse((await forgotten()) ?? "");
  eq(kept >= before && kept <= Date.now(), true, "a restore removing more than the cap keeps its own time");
  // Moving to another folder drops it with the list.
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  await store.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  eq(await forgotten(), undefined, "moving to another folder drops it");
  const left = (await store.exportWithFingerprint()).deletions;
  eq(`${beforeForgotten(left) === new Date(kept).toISOString()}|${left.length}`, `true|${DELETION_CAP + 1}`, "but for the question about records deleted before: 3,000 of those and that time");
  eq("deletionsForgottenBefore" in (await store.exportForPublish()), false, "…and the snapshot no longer carries it");
}

section("[deletions] MEDIUM-2: the merge names records one side may have deleted and no longer lists");
{
  // This device forgot deletions up to 1 Feb; the other device up to 1 Mar. By hand, per record:
  const local = { transactions: [txn("both"), txn("mine-old", T("01-10")), txn("mine-new", T("03-05"))] };
  const remote = {
    transactions: [txn("both"), txn("theirs-old", T("01-20")), txn("theirs-new", T("02-05")), { id: "theirs-unstamped" } as Keyed],
  };
  const ctx = { hereForgottenBefore: T("02-01"), thereForgottenBefore: T("03-01"), now: T("04-01") };
  const plan = planMerge(local, remote, ctx);
  eq(
    plan.maybeDeleted.map((m) => `${m.id}:${m.deletedOn}`).sort().join(","),
    "mine-old:there,theirs-old:here,theirs-unstamped:here",
    "theirs-old (before 1 Feb) and the unstamped one may be deleted here; mine-old (before 1 Mar) may be deleted there",
  );
  eq(ids(plan.merged.transactions), "both,mine-new,mine-old,theirs-new,theirs-old,theirs-unstamped", "all are kept, as before");
  eq(`${plan.forgottenBefore.here}|${plan.forgottenBefore.there}`, `${T("02-01")}|${T("03-01")}`, "the plan says up to when, for the dialog");
  // This device's first merge in the folder: its rows were never there to be deleted.
  eq(planMerge(local, remote, { ...ctx, joining: true }).maybeDeleted.map((m) => m.id).sort().join(","), "theirs-old,theirs-unstamped", "joining: nothing of this device's is flagged");
  // A record whose deletion is never listed is never flagged.
  eq(planMerge(local, remote, { ...ctx, remembers: (_c, id) => id !== "theirs-old" }).maybeDeleted.map((m) => m.id).sort().join(","), "mine-old,theirs-unstamped", "a record never listed when deleted is not flagged");
  eq(planMerge(local, remote, { ...ctx, remembers: (_c, id) => id !== "mine-old" }).maybeDeleted.map((m) => m.id).sort().join(","), "theirs-old,theirs-unstamped", "…on either side");
  // Records on a deletion list are asked about as deletions, not flagged again.
  const listed = planMerge(local, remote, { ...ctx, here: [del("theirs-old", T("01-25"))] });
  eq(`${listed.deletions.map((d) => d.id).join(",")}|${listed.maybeDeleted.some((m) => m.id === "theirs-old")}`, "theirs-old|false", "a listed deletion is asked about, not flagged");
  // Nothing forgotten: nothing flagged, and the times are absent.
  const none = planMerge(local, remote, { now: T("04-01") });
  eq(`${none.maybeDeleted.length}|${JSON.stringify(none.forgottenBefore)}`, "0|{}", "no time on either side: nothing flagged");
}

section("[deletions] MEDIUM-2: the pull review flags the same records the merge would");
{
  // This device forgot its deletions up to 1 Feb. By hand, per record the snapshot adds:
  const listed = [
    { collection: "transactions", id: "listed-here", deletedOn: "here", at: T("01-25") },
    { collection: "transactions", id: "listed-there", deletedOn: "there", at: T("01-25") },
  ] as MergeDeletion[];
  const flag = forgottenAddition(listed, T("02-01"));
  if (!flag) throw new Error("a readable time gives a test");
  const cases: [string, Keyed, boolean][] = [
    ["transactions", { id: "listed-here" }, false], // asked about as a deletion already
    ["transactions", { id: "listed-there" }, true], // the other device's deletion says nothing about ours
    ["transactions", { id: "unstamped" }, true], // no edit time: it could be one
    ["transactions", txn("old", T("01-20")), true], // last changed before the time
    ["transactions", txn("new", T("02-05")), false], // changed after: a deletion it would undo came before that
    ["transactions", { id: "autopay:card:2026-01-15" }, false], // a card's automatic payment: never listed
    ["fxRates", { id: "unstamped-rate" }, false], // exchange rates: their deletions are never listed
  ];
  eq(cases.map(([c, r]) => flag(c, r)).join(","), cases.map(([, , want]) => want).join(","), "listed here: no; listed there: yes; unstamped or older: yes; newer, auto-pay or never listed: no");
  eq(forgottenAddition(listed, "junk"), undefined, "an unreadable time flags nothing");
}

section("[deletions] an entry that stands for a row of a file: keep it when the device that deleted it didn't know");
{
  // `t` is a typed entry that the file's row X was matched to (`importedAs`). Without it X is in no entry.
  const X = "imptxn:A1:2026-01-20|expense|500|||SHOP#0";
  const Y = "imptxn:A2:2026-01-20|income|500|||SHOP#0";
  const marked = (id: string, ...importedAs: string[]): Keyed => ({ ...txn(id), importedAs }) as Keyed;
  const gone = (rows?: string[], more: Partial<Deletion> = {}): Deletion => ({ ...del("t", T("01-05")), ...(rows ? { rows } : {}), ...more });
  /** Both ways round: "suggestion reason: what is there after it". */
  const asked = (has: Keyed[], deleted: Keyed[], list: Deletion[], own: Deletion[] = [], collection = "transactions"): string => {
    const [here, there] = [{ [collection]: has }, { [collection]: deleted }];
    const plans = [planMerge(here, there, { there: list, here: own }), planMerge(there, here, { here: list, there: own })];
    const said = plans.map((p) => `${p.deletions.map((d) => `${d.suggestion} ${d.reason}`).join()}: ${ids(p.merged[collection])}`);
    return said[0] === said[1] ? said[0]! : said.join(" / ");
  };
  eq(asked([marked("t", X)], [], [gone([X])]), "delete deleted: ", "deleted knowing the row: it goes");
  eq(asked([marked("t", X)], [], [gone()]), "keep in-file: t", "deleted without knowing it, or by an older version, which doesn't say: it stays");
  eq(asked([marked("t", X, Y)], [], [gone([X])]), "keep in-file: t", "one of its two rows wasn't known");
  eq(asked([marked("t", X, Y), txn(X)], [txn(X)], [gone()]), `keep in-file: ${X},t`, "neither was, and only one is an entry too");
  eq(asked([{ ...marked("t", X), updatedAt: T("01-07") } as Keyed], [], [gone()]), "keep edited-after: t", "an edit since says more");
  eq(asked([marked("t")], [], [gone()]), "delete deleted: ", "it stands for no row");
  eq(asked([marked("t", "t")], [], [gone()]), "delete deleted: ", "nor when its own row is all it says");
  eq(asked([marked("t", X), txn(X)], [txn(X)], [gone()]), `delete deleted: ${X}`, "the row is an entry too: nothing is lost with this one");
  eq(asked([marked("t", X)], [txn(X)], [gone()]), `delete deleted: ${X}`, "the same when only the other device has that entry");
  eq(asked([marked("t", X), marked("u", X)], [txn("u")], [gone()]), "delete deleted: u", "another entry stands for it");
  eq(asked([marked("t", X), marked("u", X)], [], [gone(), del("u", T("01-05"))]), "keep in-file,keep in-file: t,u", "but not one that is to go itself");
  eq(asked([{ ...marked("e", X), holdingId: "H" } as Keyed], [], [del("e", T("01-05"), "holdingEvents")], [], "holdingEvents"), "keep in-file: e", "the same for an entry of a holding");
  const off: Deletion = { collection: ROW_MARK, id: X, at: T("01-06"), undone: true };
  eq(asked([marked("t", X)], [], [gone(), off]), "delete deleted: ", "the row was taken off since: the entry stands for it no more");
  eq([...findDeletions({ transactions: [marked("t", X)] }, {}, { there: [gone(), off] }).values()].map((d) => d.suggestion).join(), "delete", "the check at the start says the same");

  // An import on the other device that the deletion's own list has never heard of (N2).
  const given: Deletion = { collection: ROW_MARK, id: X, at: T("01-04") };
  eq([asked([marked("t", X)], [], [gone([X])], [given]), asked([marked("t", X)], [], [gone([X]), given], [given])].join(" | "), "keep in-file: t | delete deleted: ", "the row was known, but by another import: it stays, whichever came last. Known of this one: it goes");
  eq([asked([txn(X)], [], [del(X, T("01-05"))], [given]), asked([txn(X)], [], [del(X, T("01-05"))], [{ ...given, undone: true }])].join(" | "), `keep in-file: ${X} | delete deleted: `, "the same for a row that is an entry itself, unless that import was undone");

  // Kept by a merge for its row (N3).
  const kept = (id: string, ...rows: string[]): Keyed => writtenByApp({ ...marked(id, ...rows), updatedAt: T("01-07") } as Keyed, T("01-07"));
  const again = planMerge({ transactions: [marked("t", X)] }, { transactions: [] }, { there: [gone()], now: T("01-07") }).merged.transactions![0]!;
  eq(`${JSON.stringify(again) === JSON.stringify(kept("t", X))} ${editTime(again) === Date.parse(T("01-07"))}`, "true true", "(as a merge writes it: it counts as edited then, so an older copy on a third device doesn't win over it)");
  eq(asked([kept("t", X), txn(X)], [txn(X)], [gone([X])]), `delete deleted: ${X}`, "its row is an entry now: it goes, once is enough");
  eq(asked([kept("t", X)], [], [gone([X])]), "keep edited-after: t", "it isn't: it stays");
  eq(asked([kept("t", X, Y), txn(X)], [txn(X)], [gone([X, Y])]), `keep edited-after: ${X},t`, "nor when one of its two rows isn't");
  eq(asked([kept("t", X), txn(X)], [], [gone([X]), del(X, T("01-05"))]), "keep edited-after,delete deleted: t", "nor when that entry is to go itself");
  eq(asked([{ ...marked("t", X), updatedAt: T("01-07") } as Keyed, txn(X)], [txn(X)], [gone([X])]), `keep edited-after: ${X},t`, "nor when a person edited it since");
  eq(asked([kept(Y, X), txn(X)], [txn(X)], [{ ...del(Y, T("01-05")), rows: [X] }]), `keep edited-after: ${X},${Y}`, "nor when it is a row of a file itself");
  // Kept once more, over a copy that the app wrote later (BUG-174). Its one time is that of the edit too, so it stays as
  // it is: a later one would win over what a person corrected in between.
  const later = writtenByApp({ ...marked("t", X), amount: 5 } as Keyed, T("01-09"));
  const over = planMerge({ transactions: [kept("t", X)] }, { transactions: [later] }, { now: T("02-01") }).merged.transactions![0]!;
  eq(JSON.stringify(over), JSON.stringify(kept("t", X)), "kept over a copy that was written later: it has the same time as before");
  eq(suggestFor(over, { ...marked("t", X), amount: 700, updatedAt: T("01-08") } as Keyed, Date.parse(T("02-01"))).suggestion, "theirs", "…so a correction made between the two is chosen over it");
  // And it doesn't give that time to another copy that a person picks instead: that one would say more than the
  // deletion, and stay beside the row on a device that has both. The purchase counted twice then.
  const own = { ...marked("t", X), amount: 105, updatedAt: T("01-03") } as Keyed;
  const instead = (here: Keyed, there: Keyed, choice: "mine" | "theirs"): Keyed => applyChoices(planMerge({ transactions: [here] }, { transactions: [there] }, { now: T("02-01") }), { "transactions:t": choice }, {}, T("02-01")).transactions![0]!;
  eq([instead(kept("t", X), own, "theirs"), instead(own, kept("t", X), "mine")].map((r) => `${(r as unknown as Transaction).amount} ${asked([txn(X)], [r], [], [gone()])}`).join(" | "), [1, 2].map(() => `105 delete deleted: ${X}`).join(" | "), "another copy picked by hand over it: with the row there as an entry it still goes, once is enough");
  // Nothing says when an entry that was kept for a row was edited, so it counts as edited when it was kept. Another copy
  // of it that is kept against a later deletion counts as edited then too (`MergeContext.keptAsEdit`). By its own edit it
  // would lose to this one, the deletion holds against this one, and three devices went round, or lost the entry. The
  // deletion doesn't say what was deleted: its import can have been undone before.
  const old = (more: object = {}): Keyed => ({ ...marked("t", X), amount: 105, updatedAt: T("01-03"), ...more }) as Keyed;
  const against = (r: Keyed, ctx: object = { keptAsEdit: () => true }): Keyed => {
    const p = planMerge({ transactions: [r] }, { transactions: [] }, { there: [{ ...gone(), at: T("01-08") }], now: T("01-09"), ...ctx });
    return applyChoices(p, {}, { "transactions:t": "keep" }, T("01-09")).transactions![0]!;
  };
  const both = (r: Keyed): string => {
    const forRow = { ...kept("t", X), amount: 500 } as Keyed;
    const plans = [planMerge({ transactions: [forRow] }, { transactions: [r] }, { now: T("02-01") }), planMerge({ transactions: [r] }, { transactions: [forRow] }, { now: T("02-01") })];
    const said = plans.map((p) => `${(p.merged.transactions![0] as unknown as Transaction).amount} ${(p.merged.transactions![0] as unknown as Transaction).updatedAt.slice(5, 10)}`);
    return said[0] === said[1] ? said[0]! : said.join(" / ");
  };
  const copies = [old({ importedAs: undefined }), old({ importedAs: undefined, updatedAt: "" }), writtenByApp(old({ importedAs: undefined }), T("01-04"))];
  eq(copies.map((r) => both(against(r))).join(), Array(3).fill("105 01-09").join(), "kept against a later deletion: it is chosen, with its time, also when it had no edit time or the app had written it");
  eq(copies.map((r) => editTime(against(r, {})) === editTime(r)).join(), "true,true,true", "(any other record is kept with its own last edit, BUG-148)");
  // A row of a file that is an entry itself isn't one of those, and is no edit (BUG-148).
  const itself = planMerge({ transactions: [txn(X)] }, { transactions: [] }, { there: [del(X, T("01-05"))], here: [given], now: T("01-07") });
  eq(`${itself.deletions[0]!.reason} ${JSON.stringify(itself.merged.transactions![0]) === JSON.stringify(keptAt(txn(X), T("01-07")))}`, "in-file true", "an imported row that is kept as it was imported on the other device too: last edited when a person did");
  // Kept by a person's tap, or as something uses it: that says more than its row does.
  const tapped = (ctx: object, choice: Record<string, "keep">, more: Record<string, Keyed[]> = {}): Keyed => {
    const p = planMerge({ transactions: [marked("t", X)], ...more }, { transactions: [] }, { there: [gone([X])], now: T("01-07"), ...ctx });
    return applyChoices(p, {}, choice, T("01-07")).transactions![0]!;
  };
  eq([tapped({}, { "transactions:t": "keep" }), tapped({ joining: true }, {})].map((r) => asked([r, txn(X)], [txn(X)], [gone([X])])).join(" | "), [1, 2].map(() => `keep edited-after: ${X},t`).join(" | "), "one that a person kept, or the first merge in a folder: the next merge doesn't turn that round");

  // Delete chosen all the same: the list then has the row, so that no other device asks again.
  const plan = planMerge({ transactions: [marked("t", X), marked("t2", Y), txn(Y)] }, { transactions: [] }, { there: [gone(), del("t2", T("01-05"))] });
  const [t, t2] = plan.deletions;
  const data = applyChoices(plan, {}, { [conflictKey(t!)]: "delete", [conflictKey(t2!)]: "delete" });
  const out = carriedOut(plan, data);
  eq(out.map((d) => `${d.id} ${d.at.slice(5, 10)} ${d.rows?.join() || "-"}`).join(), `t 01-05 ${X},t2 01-05 -`, "with the time of the deletion, and only the rows that no entry has now");
  eq(asked([marked("t", X)], [], combineDeletions([out, [gone()]])), "delete deleted: ", "the next device's merge suggests to delete it");
  eq(carriedOut(plan, applyChoices(plan, {}, {})).map((d) => d.id).join(), "t2", "one that stays isn't deleted");
}

section("[deletions] a mark that was taken off stays off, until an import gives it again");
{
  const X = "imptxn:A1:2026-01-20|expense|500|||SHOP#0";
  const Y = "imptxn:A1:2026-01-21|expense|70|||BUS#0";
  const mark = (at: string, undone = false, id = X): Deletion => ({ collection: ROW_MARK, id, at, ...(undone ? { undone } : {}) });
  // One entry for each import that gave the row. An undo marks the ones that its device knew of.
  eq([[mark(T("01-05"), true)], [mark(T("01-05"), true), mark(T("01-06"))], [mark(T("01-05")), mark(T("01-06"), true)], [mark(T("01-05"), true), mark(T("01-06"), true)], [del(X, T("01-05"))]].map((l) => [...marksOff(l)].length).join(), "1,0,0,1,0", "off when every import that gave it was undone, whatever came last, and a deleted row is no mark");
  eq([[mark(T("01-06"))], [mark(T("01-04"))], [mark(T("01-05"))]].map((l) => [...marksOff([mark(T("01-05"), true)], l)].length).join(), "0,0,1", "going by both lists: another device's import counts, also an earlier one, and the one that was undone doesn't");
  // Both copies, and one that only one device has.
  const t = (marks: string[], more: object = {}): Keyed => ({ ...txn("t"), ...more, ...(marks.length > 0 ? { importedAs: marks } : {}) }) as Keyed;
  const after = (mine: Keyed[], theirs: Keyed[], here: Deletion[], there: Deletion[] = []): string => (planMerge({ transactions: mine }, { transactions: theirs }, { here, there }).merged.transactions as unknown as Transaction[]).map((r) => r.importedAs?.join("+") ?? "none").join();
  eq([after([t([X])], [t([])], [], [mark(T("01-05"), true)]), after([t([X, Y])], [t([X, Y])], [mark(T("01-05"), true)]), after([t([X])], [], [mark(T("01-05"), true)]), after([], [t([X])], [mark(T("01-05"), true)])].join(" "), `none ${Y} none none`, "gone from each copy that still has it");
  eq(after([t(["t", X])], [t([])], [mark(T("01-05"), true), { ...mark(T("01-05"), true), id: "t" }]), "t", "what an entry says of its own row isn't such a mark");

  // What a write says of the marks (`marksMoved`).
  const has = (...rows: Keyed[]) => ({ transactions: rows as unknown as Transaction[], holdingEvents: [] });
  const moved = (from: Keyed[], to: Keyed[], list: Deletion[] = [], alsoGone = false, gives = alsoGone): string => marksMoved(has(...from), has(...to), list, T("02-01"), alsoGone, gives).map((d) => `${d.id === X ? "X" : "Y"} ${d.undone ? "off" : "on"} ${d.at.slice(5, 23)}`).join();
  eq(moved([t([X, Y])], [t([Y])]), "X off 02-01T00:00:00.000", "taken off");
  eq(moved([t([X])], [txn("t"), { ...txn("u"), importedAs: [X] } as Keyed]), "", "another entry stands for it now");
  eq(`${moved([t([X])], [])}|${moved([t([X])], [], [], true)}`, "|X off 02-01T00:00:00.000", "deleted by hand: that is in the deletion itself. By an undo or a backup: taken off");
  eq(`${moved([t([])], [t([X])], [], true)}|${moved([t([])], [t([X])])}`, "X on 02-01T00:00:00.000|", "given by an import, an undo or a backup. By another write: only passed on");
  eq(moved([t([Y])], [t([X, Y])], [], true), "X on 02-01T00:00:00.000", "only the one that none stood for before");
  eq(moved([t([])], [t([X])], [mark(T("01-05"), true)], true), "X on 02-01T00:00:00.000", "given again");
  eq(moved([t([])], [t([X])], [mark(T("02-01"), true)], true), "X on 02-01T00:00:00.001", "…in the same moment: at a time of its own, or it would be the one that was undone");
  eq(moved([t([X])], [t([])], [mark(T("01-05")), mark(T("03-01")), mark(T("01-07"), false, Y)]), "X off 01-05T00:00:00.000,X off 03-01T00:00:00.000", "taken off: every import that gave it is undone");

  // Beside a full list these have room of their own, and cutting them forgets no deletion.
  const minute = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const marks = (n: number): Deletion[] => Array.from({ length: n }, (_, i) => mark(minute(9000 + i), true, `imptxn:A1:${i}#0`));
  const many = Array.from({ length: DELETION_CAP }, (_, i): Deletion => ({ ...del(`r${i}`, minute(i)), ...(i < 3 ? { undone: true } : {}) }));
  const fits = (deletions: number, m: number): string => {
    const cut = combineDeletionsCut([marks(m), many.slice(0, deletions)]);
    const left = cut.list.filter((d) => d.collection === ROW_MARK);
    return `${cut.list.length - left.length} ${left.length}: ${left[0]?.id.slice(10)} to ${left.at(-1)?.id.slice(10)}${cut.cutAt ? " forgot" : ""}`;
  };
  eq(
    [fits(3000, 10), fits(3000, 1003), fits(2996, 1003), fits(1000, 2005), fits(0, 3001)].join(", "),
    "3000 10: 9#0 to 0#0, 3000 1000: 1002#0 to 3#0, 2996 1000: 1002#0 to 3#0, 1000 2000: 2004#0 to 5#0, 0 3000: 3000#0 to 1#0",
    "every deletion stays, with the newest 1,000 marks, or as many as there is room for in 3,000",
  );
  // Version 1.1.0 keeps the newest 3,000 it reads, whatever they are, so a snapshot has marks in a form it skips.
  const out = sent([mark(T("01-05"), true), del("a", T("01-05"))]);
  eq(JSON.stringify(out), JSON.stringify([{ collection: ROW_MARK, id: X, at: 1767571200000, undone: true }, del("a", T("01-05"))]), "the time of a mark is a number there");
  eq(JSON.stringify(combineDeletions([out])), JSON.stringify([mark(T("01-05"), true), del("a", T("01-05"))]), "and read again it is the same");
  eq(combineDeletions([[{ ...del("a", ""), at: 1e300 }, { ...del("b", ""), at: null }]]).length, 0, "a number that is no time isn't one");
  // Cut must never leave only "undone" of a row that another import gave: the entry would lose its mark.
  {
    const newer = Array.from({ length: MARK_ROOM - 5 }, (_, i) => mark(minute(20000 + i), false, `imptxn:F${i}`));
    const full = (own: Deletion[]): Deletion[] => combineDeletionsCut([own, newer, many]).list; // room for 5
    const row = (i: number, undone = false, id = `imptxn:A1:${i}#0`): Deletion => mark(minute(9000 + i), undone, id);
    const list = full([row(0, false, X), row(1, true, X), row(2), row(3), row(4), row(5)]);
    const says = (l: Deletion[]): string => l.filter((d) => d.collection === ROW_MARK && !d.id.startsWith("imptxn:F")).map((d) => `${d.id === X ? "X" : d.id.slice(10) || d.id}${d.undone ? " off" : ""}`).join();
    eq(says(list), "5#0,4#0,3#0,2#0,cut", "the first import's X doesn't fit: what the undo of the second one says of it goes too, and the list says that some were cut");
    eq([marksOff(list, [row(1, true, X)]).size, marksOff([row(1, true, X)], list).size, marksOff(combineDeletions([list, [row(1, true, X)]]), [row(1, true, X)]).size].join(), "0,0,0", "so an undo that another device knows of doesn't take the mark, now or after the lists are one");
    eq([marksOff([row(2, true)], list).size, marksOff(full([row(2, true), row(3), row(4), row(5), row(6), row(7)]), []).size, marksOff([row(8, true)], []).size].join(), "1,0,1", "one that is still listed goes when it was undone; an \"undone\" that is cut takes nothing off; and a list that wasn't cut is believed");
    eq(says(combineDeletions([list, []])), "5#0,4#0,3#0,2#0,cut", "and the list goes on saying so");
  }
  // A mark at the time of a deletion doesn't make it one of a group, which could come in again.
  const row = del(X, T("01-05"));
  eq(`${combineDeletions([[row, mark(T("01-05"), false, Y)]]).find((d) => d.collection !== ROW_MARK)!.undone}|${[...deletedByHand([row, mark(T("01-05"), false, Y)], "transactions")].join()}`, `undefined|${X}`, "a row deleted by hand at the same time still counts as that");
  const [one, two] = [del(X, T("01-05")), del(Y, T("01-05"))];
  eq(combineDeletions([[one, two, mark(T("01-05"), false, "z")]], (_c, id) => id === Y).find((d) => d.id === X)!.undone, true, "and one of a group, the other of which is there again, as undone");
  // One deletion in two lists, each with what the other hasn't.
  const same = combineDeletions([[{ ...row, rows: [X] }], [{ ...row, rows: [Y], undone: true }]])[0]!;
  eq(`${same.rows?.join()}|${same.undone}`, `${X},${Y}|true`, "the same deletion in two lists: the rows of both");
}

section("[deletions] BUG-70: which rows of files were deleted by hand, for where the list can't go");
{
  const [A, B, C, D] = ["imptxn:a", "imptxn:b", "import:c", "imptxn:d"] as const;
  const row = (id: string, at: string): Deletion => ({ collection: ROW_DELETED, id, at });
  const show = (list: readonly Deletion[]): string => list.map((d) => `${d.collection === ROW_DELETED ? "row" : d.collection} ${d.id.slice(-1)}@${d.at.slice(5, 10)}`).join(", ");
  const mark = (id: string, at: string, undone = false): Deletion => ({ collection: ROW_MARK, id, at, ...(undone ? { undone } : {}) });
  const list = [
    del(A, T("01-09")), mark(D, T("01-09")), { ...del("mine", T("01-08")), rows: [B] }, del("typed", T("01-07")),
    del(D, T("01-06")), del("imptxn:e", T("01-06")), { ...del("imptxn:f", T("01-05")), undone: true as const }, row(C, T("01-04")),
  ];
  // By hand: a, and b with the entry that stood for it. Not d and e (one time) or f (an undo).
  eq(show(rowsByHand(list)), "row a@01-09, row b@01-08, row c@01-04", "the rows alone, and those known before");
  eq(show(rowsByHand(list, T("02-01"))), "row a@02-01, row b@02-01, row c@02-01", "said again at another time");
  eq(`${rowsByHand("junk").length}|${rowsByHand(undefined).length}`, "0|0", "what isn't a list has none");
  // What became of a row later counts.
  eq(show(rowsByHand([{ ...del("mine", T("01-02")), rows: [A, B] }, { ...del(A, T("01-03")), undone: true }])), "row b@01-02", "brought back since, and that undone");
  eq(show(rowsByHand([del(A, T("01-02")), mark(A, T("01-03"), true)])), "", "taken as another entry since, and that undone");
  eq(show(rowsByHand([del(A, T("01-02")), mark(A, T("01-03"))])), "row a@01-02", "a mark alone undoes nothing");
  eq([...deletedByHand([{ ...del("mine", T("01-02")), rows: [A, B] }, { ...del(B, T("01-03")), undone: true }, row(C, T("01-01"))], "transactions")].join(), `mine,${A},${C}`, "an import goes by the same");
  // In a list with others.
  eq(show(combineDeletions([[row(A, T("01-02")), row(B, T("01-02"))], [{ ...del(A, T("01-03")), undone: true }]])), "transactions a@01-03, row b@01-02", "out when something later is known of the row");
  eq(show(combineDeletions([[row(A, T("01-03"))], [del(A, T("01-03")), del("x", T("01-03"))]])), "transactions a@01-03, transactions x@01-03, row a@01-03", "not at the same time: a restore says both");
  eq(show(combineDeletions([[row(A, T("01-02")), mark(A, T("01-03"), true)]])), "importedAs a@01-03", "nor beside a mark that was undone later");
  eq(show(combineDeletions([[row(B, T("01-02"))], [{ ...del("mine", T("01-03")), rows: [B], undone: true }]])), "transactions e@01-03", "of an entry that stood for the row too");
  eq(show(rowsByHand([row(A, T("01-02")), del(B, T("01-02"))])), "row b@01-02, row a@01-02", "it doesn't make a group of another one");
  eq([...deletedByHand([del(A, T("01-02")), del(C, T("01-03"), "holdingEvents")], "holdingEvents")].join(), C, "of the records only those of the collection asked for");
  const there = presentIn({ transactions: [{ id: A }, { id: "mine", importedAs: [B] } as unknown as Keyed] });
  eq(show(combineDeletions([[row(A, T("01-02")), row(B, T("01-02")), row(C, T("01-02"))]], there)), "row c@01-02", "out when a record is the row, or stands for it");
  eq(sent([row(A, T("01-05")), del("a", T("01-05"))]).map((d) => typeof d.at).join(), "number,string", "with a number for its time in a snapshot, so that version 1.1.0 skips it");
  eq(show(combineDeletions([sent([row(A, T("01-05"))])])), "row a@01-05", "which this version reads");
  // The cap: room of their own, and no deletion is forgotten for them.
  const minute = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const [real, rows] = [Array.from({ length: DELETION_CAP }, (_, i) => del(`r${i}`, minute(i))), Array.from({ length: DELETION_CAP + 2 }, (_, i) => row(`imptxn:F${i}`, minute(9000 + i)))];
  const full = combineDeletionsCut([rows, real]);
  const left = full.list.filter((d) => d.collection === ROW_DELETED);
  eq(`${full.list.length - left.length}|${full.cutAt}|${left.length}|${left.some((d) => d.id === "imptxn:F1")}`, `${DELETION_CAP}|undefined|${DELETION_CAP}|false`, "a full list keeps every deletion, and the newest of these");
  // A merge doesn't look at them.
  const [mine, theirs] = [{ transactions: [txn(A)] }, { transactions: [txn(B)] }];
  const plan = planMerge(mine, theirs, { here: [row(B, T("06-01"))], there: [row(A, T("06-01"))] });
  eq(`${plan.deletions.length}|${ids(plan.merged.transactions)}`, `0|${A},${B}`, "both rows stay, and nothing is asked");
}

section("[deletions] BUG-70: records deleted before a change of folder change nothing else in the list");
{
  const [A, B] = ["imptxn:a", "imptxn:b"];
  const was = (key: string, at = T("02-01"), x: Partial<Deletion> = {}): Deletion => ({ collection: DELETED_BEFORE, id: key, at, ...x });
  const show = (list: readonly Deletion[]): string => list.map((d) => `${d.id}@${d.at.slice(5, 10)}${d.rows ? `+${d.rows}` : ""}`).join(", ");
  const mark: Deletion = { collection: ROW_MARK, id: B, at: T("01-05") };
  const list = [del("t", T("01-03")), { ...del("H", T("01-04"), "holdings"), undone: true as const }, { ...del("mine", T("01-02")), rows: [A] }, mark, { collection: ROW_DELETED, id: B, at: T("01-06") }, was("people:p", T("01-01"))];
  eq(show(deletedBefore(list)), "holdings:H@01-04, transactions:t@01-03, transactions:mine@01-02+imptxn:a, people:p@01-01", "every deletion, by hand or not, with the rows it stood for, and those of an earlier move; no marks, no rows");
  eq(show(deletedBefore(list, T("01-02")).slice(-1)), "cut@01-02", "and up to when the list had forgotten some");
  eq(`${deletedBefore("junk").length}|${deletedBefore(undefined).length}`, "0|0", "what isn't a list has none");
  // One entry per record, the later time; out when the record is there, whatever stands for its rows.
  eq(show(combineDeletions([[was("people:p", T("01-02"))], [was("people:p", T("01-03")), was("transactions:t")]])), "transactions:t@02-01, people:p@01-03", "one per record");
  const there = presentIn({ transactions: [{ id: "t" }, { id: "own", importedAs: [A] } as unknown as Keyed], people: [{ id: "t2" }] });
  eq(show(combineDeletions([[was("transactions:t"), was("people:t"), was(`transactions:${A}`)]], there)), `people:t@02-01, transactions:${A}@02-01`, "out when just that record is there");
  eq(sent([was("people:p")]).map((d) => typeof d.at).join(), "number", "with a number for its time in a snapshot, so that version 1.1.0 skips it");
  // By chance at the time of a real one, and saying something later of its rows: nothing else changes.
  const real = [{ ...del("mine", T("01-02")), rows: [A] }, del(B, T("01-03")), { collection: ROW_DELETED, id: "imptxn:c", at: T("01-04") }, mark];
  const more = [was("transactions:x", T("01-02"), { rows: ["imptxn:q"] }), was("transactions:y", T("01-03")), was("transactions:z", T("05-01"), { rows: [A, B, "imptxn:c"] })];
  const others = (l: readonly Deletion[]): string => JSON.stringify(l.filter((d) => d.collection !== DELETED_BEFORE));
  eq(others(combineDeletions([real, more])), others(combineDeletions([real])), "the rest of the list is the same with them and without");
  eq(JSON.stringify(rowsByHand([...real, ...more])), JSON.stringify(rowsByHand(real)), "so is what was deleted by hand");
  eq([...deletedByHand([...real, ...more], "transactions")].join(), [...deletedByHand(real, "transactions")].join(), "also for an import");
  // The cap: places of their own, and the newest time cut is remembered among them.
  const minute = (i: number): string => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const full = Array.from({ length: DELETION_CAP }, (_, i) => del(`r${i}`, minute(i)));
  const marks = Array.from({ length: MARK_ROOM }, (_, i): Deletion => ({ collection: ROW_MARK, id: `imptxn:M${i}`, at: minute(i) }));
  const many = Array.from({ length: DELETION_CAP + 3 }, (_, i) => was(`people:w${i}`, minute(9000 + i)));
  const cut = combineDeletionsCut([many, full, marks]);
  const kept = cut.list.filter((d) => d.collection === DELETED_BEFORE);
  eq(`${cut.list.length - kept.length}|${cut.cutAt}|${kept.length}|${beforeForgotten(cut.list)}`, `${DELETION_CAP + MARK_ROOM}|undefined|${DELETION_CAP + 1}|${minute(9002)}`, "a full list keeps every deletion and mark, and the newest 3,000 of these with the time of the newest one cut");
  eq(beforeForgotten(combineDeletions([cut.list])), minute(9002), "which stays");
  eq(beforeForgotten(combineDeletions([cut.list, [was("cut", minute(9001))]])), minute(9002), "the later of two");
  eq(beforeForgotten(combineDeletions([many, [was("cut", minute(20000))]])), minute(20000), "also when that is the one it was given");
  eq(beforeForgotten(combineDeletions([many, [was("cut", minute(5))]])), minute(9002), "or not");
  eq(combineDeletions([many, [was("cut", minute(20000))]]).filter((d) => d.id === "cut").length, 1, "said once");
  eq(beforeForgotten(combineDeletions([full, [was("people:p")]])), undefined, "none when none was cut");
}

section("[deletions] BUG-70, BUG-108: which records a snapshot adds that were deleted before");
{
  const row = (id: string, at = T("02-01")): Deletion => ({ collection: ROW_DELETED, id, at });
  const stands = (id: string, rows: string[], updatedAt = T("01-01")): Keyed => ({ ...txn(id, updatedAt), importedAs: rows }) as unknown as Keyed;
  const back = (added: Keyed[], here: Deletion[], mine: Keyed[] = []): string => [...rowsBack(diffDatasets({ transactions: mine }, { transactions: [...mine, ...added] }), everDeleted(here))].join();
  const [A, B] = ["imptxn:a", "imptxn:b"];
  const [copies, asked] = [[txn(A, T("01-01")), txn(A, T("02-01")), txn(A, T("02-02")), writtenByApp(txn(A), T("02-02")), { id: A }], Array(5).fill(`transactions:${A}`).join()];
  const undone = (id: string, at = T("02-01")): Deletion => ({ ...del(id, at), undone: true });
  const was = (key: string, at = T("02-01"), x: Partial<Deletion> = {}): Deletion => ({ collection: DELETED_BEFORE, id: key, at, ...x });
  const ways: [string, Deletion[]][] = [
    ["by hand", [del(A, T("02-01"))]],
    ["by hand, before a move or a restore", [row(A)]],
    ["with its import", [del(A, T("02-01")), del(B, T("02-01"))]],
    ["alone in its import", [undone(A)]],
    ["before a move, whatever it was", [was(`transactions:${A}`)]],
  ];
  for (const [how, here] of ways) eq(copies.map((r) => back([r], here)).join(), asked, `deleted ${how}: asked about, whether the copy was written before that, at that moment or after it, by a person or an import, or says no time`);
  eq(back([txn(A), txn(B), txn("typed")], [row(A)]), `transactions:${A}`, "the row itself, and no other");
  eq(back([], [row(A)], [stands("mine", [A])]), "", "a record that is here already isn't added");
  eq(back([txn("t"), txn("u")], [was("transactions:t"), was("people:u")]), "transactions:t", "only one of its own kind");
  // The same entry, going by the rows of files.
  eq(ways.map(([, here]) => back([stands("mine", [B.replace("b", "z"), A], T("02-02"))], here)).join(), Array(5).fill("transactions:mine").join(), "an entry that stands for it among others, however it was deleted");
  eq(back([txn(A), stands("n", [A])], [was("transactions:mine", T("02-01"), { rows: [A] })]), `transactions:${A},transactions:n`, "the row that a deleted entry stood for, and another entry that stands for it");
  eq(back([txn("t"), stands("n", [A]), txn(A)], [{ collection: ROW_MARK, id: "transactions:t", at: T("02-01") }, { collection: ROW_MARK, id: A, at: T("02-01"), undone: true }]), "", "a mark deletes nothing");
  eq(`${back([txn("t")], [was("cut")])}${everDeleted([was("cut")]).length}`, "0", "nor does the time up to which some may be missing");
  const many = Array.from({ length: DELETION_CAP + 500 }, (_, i) => undone(`imptxn:u${i}`, new Date(Date.UTC(2026, 2, 1) + i * 60_000).toISOString()));
  eq(back([txn(A, T("05-01")), txn("imptxn:u0", T("05-01"))], combineDeletions([[del(A, T("02-01"))], many])), `transactions:${A}`, "in a full list, which lets go of the rows of undone imports first, one deleted by hand is still known");
  const diff = diffDatasets({ transactions: [] }, { transactions: [txn("t"), txn("u")] });
  const found = (suggestion: "delete" | "keep"): MergeDeletion => ({ collection: "transactions", id: "t", record: txn("t"), deletedOn: "here", at: T("02-01"), suggestion, reason: "deleted" });
  eq([found("delete"), found("keep")].map((d) => [...rowsBack(diff, everDeleted([was("transactions:t"), was("transactions:u")]), [d])].join("+")).join("|"), "transactions:u|transactions:t+transactions:u", "one that is asked about as a deletion isn't said twice");
}

section("[deletions] BUG-108: what the app makes again by itself isn't asked about");
{
  const [before, gone, since] = [T("01-20"), T("02-01"), T("02-02")];
  const asks = (collection: string, r: unknown, ...here: Deletion[]): number => rowsBack(diffDatasets({ [collection]: [] }, { [collection]: [r as Keyed] }), deletionsFor(everDeleted(here), { [collection]: [r as Keyed] }), [], madeAgain).size;
  const pay = { id: "autopay:card:2026-02-01", type: "transfer", accountId: "bank", transferToAccountId: "card", date: "2026-02-01", updatedAt: before };
  const paid = { ...pay, importedAs: ["imptxn:bank:1"] };
  eq([asks("transactions", pay, { ...del(pay.id, gone), undone: true }), asks("transactions", { ...pay, importedAs: ["imptxn:card:1"] }, del("imptxn:card:1", gone))].join(), "0,0", "a card's payment that each device records: never, also when it stands for a row of the card's file that was deleted");
  eq([asks("transactions", paid, { ...del(pay.id, gone), undone: true }), asks("transactions", paid, { ...del(pay.id, gone), undone: true, rows: ["imptxn:bank:1"] })].join(), "0,1", "one in the payer's file: when its rows were taken out with it");
  const value = (x: object = {}): object => ({ id: "auto-h-2026-02-02", holdingId: "h", type: "valuation", date: "2026-02-02", note: AUTO_VALUATION_NOTE, createdAt: since, ...x });
  const of = (r: object, at = gone): number => asks("holdingEvents", r, del((r as Keyed).id, at, "holdingEvents"));
  eq([of(value()), of(value({ note: `${WALLET_VALUATION_NOTE} of 3 coins` }))].join(), "0,0", "the day's value of a price or wallet refresh that ran again after the deletion: not");
  eq([of(value({ createdAt: before })), of(value({ createdAt: gone })), of(value({ createdAt: undefined })), of(value(), T("02-03"))].join(), "1,1,1,1", "the deleted value itself: asked about");
  const twice = [del("auto-h-2026-02-02", T("02-03"), "holdingEvents"), { collection: DELETED_BEFORE, id: "holdingEvents:auto-h-2026-02-02", at: gone }];
  eq([asks("holdingEvents", value(), ...twice), asks("holdingEvents", value(), ...twice.reverse())].join(), "1,1", "deleted twice, the second time after it was made: asked about");
  eq(asks("holdingEvents", value({ importedAs: ["import:h:x"] }), del("import:h:x", gone, "holdingEvents")), 1, "nor does it say anything of a deleted row that it stands for");
  eq(of(value({ note: undefined })), 1, "and one that a person corrected since");
  eq([of(value({ id: "keep-unread-h-2026-02-02", note: WALLET_ANSWER_NOTE.unread })), of(value({ id: "opening-h", type: "opening", note: undefined })), of(value({ id: "import:h:x", type: "buy", note: undefined }))].join(), "1,1,1", "an answer about a wallet, a first quantity and a trade of a file are a person's: asked about");
  eq(asks("transactions", { ...value(), updatedAt: since }, del("auto-h-2026-02-02", gone)), 1, "only an investment has such values");
}

section("[deletions] BUG-108: delete chosen in a merge for a record that was kept or edited since is a deletion made now");
{
  const [X, Y] = ["imptxn:x", "imptxn:y"];
  const now = T("03-01");
  const edited = (id: string, x: Record<string, unknown> = {}): Keyed => ({ ...txn(id, T("02-01")), ...x }) as Keyed;
  const go = (theirs: Keyed[], here: Deletion[], at = now, there: Deletion[] = []): Deletion[] => {
    const plan = planMerge({ transactions: [] }, { transactions: theirs }, { here, there });
    const data = applyChoices(plan, {}, Object.fromEntries(plan.deletions.map((d) => [conflictKey(d), "delete" as const])));
    return combineDeletions([here, there, carriedOut(plan, data, [here, there], at)]);
  };
  const said = (list: Deletion[]): string => list.map((d) => `${d.id} ${d.at.slice(5, 10)}${d.at.slice(19)}${d.undone ? " undone" : ""}${d.rows ? ` ${d.rows.join("+")}` : ""}`).sort().join();
  const next = (list: Deletion[], theirs: Keyed[]): string => [...findDeletions({ transactions: theirs }, { transactions: [] }, { there: list }).values()].map((d) => d.suggestion).join();
  const one = go([edited("a")], [del("a", T("01-05"))]);
  eq(`${said(one)}|${next(one, [edited("a")])}`, "a 03-01.000Z|delete", "the other device, which has it, is told to delete it");
  eq(next([del("a", T("01-05"))], [edited("a")]), "keep", "(with the time of the first deletion it would keep it again)");
  eq(said(go([edited("a")], [del("a", T("01-05"))], T("01-20"))), "a 02-01.001Z", "also when this device's clock is behind the edit");
  eq(said(go([txn("a"), edited("b")], [del("a", T("01-05")), del("b", T("01-05"))])), "a 01-05.000Z,b 03-01.000Z", "one that nobody wrote since keeps its time");
  // The day's value has no edit time. The laptop deleted it on Feb 2, the phone fetched it at 10 on Feb 3, and a
  // merge on Mar 1 deleted that one too. A third device still has the phone's.
  const value = (createdAt?: string): Keyed => ({ id: "auto-h-2026-02-03", holdingId: "h", type: "valuation", date: "2026-02-03", amount: 78, note: AUTO_VALUATION_NOTE, createdAt }) as Keyed;
  const gone = (r: Keyed, at = now): Deletion[] => {
    const here = [del(r.id, T("02-02"), "holdingEvents")];
    const plan = planMerge({ holdingEvents: [] }, { holdingEvents: [r] }, { here, there: [] });
    const data = applyChoices(plan, {}, Object.fromEntries(plan.deletions.map((d) => [conflictKey(d), "delete" as const])));
    return combineDeletions([here, carriedOut(plan, data, [here], at)]);
  };
  const asks = (list: Deletion[], r: Keyed): number => rowsBack(diffDatasets({ holdingEvents: [] }, { holdingEvents: [r] }), everDeleted(list), [], madeAgain).size;
  const fetched = value(T("02-03"));
  eq([asks([del(fetched.id, T("02-02"), "holdingEvents")], fetched), asks(gone(fetched), fetched), asks(gone(fetched), value(T("03-02")))].join(), "0,1,0", "the day's value: made again after the first deletion it loads, deleted in a merge since then it is asked about, and the one of the next refresh loads");
  eq([gone(value(T("02-01"))), gone(value()), gone(value("no time")), gone(fetched, T("01-20"))].map(said).join("|"), "auto-h-2026-02-03 02-02.000Z|auto-h-2026-02-03 02-02.000Z|auto-h-2026-02-03 02-02.000Z|auto-h-2026-02-03 02-03.001Z", "the deleted one itself, or one that says no time, keeps the first deletion's time; a clock behind the refresh is made up for");
  // By hand or not, as the next import of the file asks (BUG-70).
  const hand = (list: Deletion[]): string => [...deletedByHand(list, "transactions")].sort().join();
  const group = [del(X, T("01-05")), del(Y, T("01-05"))];
  eq(`${hand(group)}|${hand(go([edited(X), edited(Y)], group))}|${hand(go([edited(X)], group))}`, "||", "rows of an undone import, two or one of them: the file brings them in again");
  const alone = [del(X, T("01-05")), del(Y, T("01-06"))];
  eq(`${hand(alone)}|${hand(go([edited(X), edited(Y)], alone))}`, `${X},${Y}|${X},${Y}`, "each deleted by hand: they stay out");
  // As many deletions as fit on the other device, all later: both lists as one let go of these.
  const many = Array.from({ length: DELETION_CAP }, (_, i) => del(`r${i}`, new Date(Date.UTC(2026, 0, 10) + i * 60_000).toISOString()));
  const inFull = (here: Deletion[]): string => `${here.some((d) => combineDeletions([here, many]).some((x) => x.id === d.id))} ${deletedByHand(go([edited(X)], here, now, many), "transactions").has(X)}`;
  eq([group, [{ ...del(X, T("01-05")), undone: true as const }], [del(X, T("01-05"))]].map(inFull).join(), "false false,false false,false true", "with full lists the same: of an undone import, one marked so, one by hand");
  eq(said(go([edited("mine", { importedAs: [X] })], [{ ...del("mine", T("01-05")), rows: [Y] }])), `mine 03-01.000Z ${X}+${Y}`, "with the rows it stood for, then and now");
  eq(said(go([edited("mine", { importedAs: [X] })], [{ ...del("mine", T("01-05")), rows: [X], undone: true }])), `mine 03-01.000Z undone ${X}`, "and what was said of them stays");
}

section("[deletions] BUG-70: the last one left of several deleted at one time, with the rows it stood for");
{
  const [RENT, SHOP] = ["imptxn:rent", "imptxn:shop"];
  const rent = (at: string, x: Partial<Deletion> = {}): Deletion => ({ ...del("mine", at), rows: [RENT], ...x });
  const byHandNow = (list: readonly Deletion[]): string => [...deletedByHand(list, "transactions")].join();
  const there = (id: string) => (_c: string, x: string): boolean => x === id;
  // A restore took both out, and a file brought the shop back.
  const left = combineDeletions([[rent(T("02-01")), del(SHOP, T("02-01"))]], there(SHOP));
  eq(`${left.map((d) => `${d.id}:${d.undone === true}:${d.rows}`)}|${byHandNow(left)}|${rowsByHand(left).length}`, `mine:true:${RENT}||0`, "nobody deleted the rent by hand: its row can come in again");
  eq(byHandNow(combineDeletions([left])), "", "and that stays so");
  eq(byHandNow(combineDeletions([[rent(T("02-01"))]])), `mine,${RENT}`, "alone from the start: deleted by hand");
  eq(byHandNow(combineDeletions([left, [rent(T("02-05"))]])), `mine,${RENT}`, "as one is that was deleted again, by hand, since");
  eq(combineDeletions([[del("own", T("02-01")), del(SHOP, T("02-01"))]], there(SHOP)).map((d) => `${d.id}:${d.undone}`).join(), "own:undefined", "one that stood for no row says nothing of rows, so it isn't marked");
  // With its holding, which came back from another device.
  const div = { ...del("div", T("02-01"), "holdingEvents"), rows: ["import:H:x"] };
  eq(rowsByHand(combineDeletions([[del("H", T("02-01"), "holdings"), div]], there("H"))).length, 0, "an entry that went with a holding");
  // The cap: what a person typed is known nowhere else, so it isn't cut before the rows of an undone import.
  const minute = (i: number): string => new Date(Date.UTC(2026, 2, 1) + i * 60_000).toISOString();
  const many = Array.from({ length: DELETION_CAP - 1 }, (_, i) => del(`r${i}`, minute(i)));
  const undone = [{ ...del("imptxn:u1", minute(5000)), rows: ["imptxn:u3"] }, del("imptxn:u2", minute(5000))];
  const full = combineDeletions([left, many, undone]);
  eq(`${full.length}|${full.some((d) => d.id === "mine")}|${full.some((d) => d.id === "imptxn:u1")}`, `${DELETION_CAP}|true|false`, "it keeps its place in a full list");
}

section("[deletions] BUG-70: a backup that lists very many rows is restored, and as many are known as fit");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  const doc = JSON.parse(JSON.stringify(await store.exportDocument())) as SnapshotDoc;
  const rows = Array.from({ length: 200_000 }, (_, i) => `imptxn:${i}`);
  await store.applyDocument({ ...doc, deletions: [{ ...del("mine", T("01-03")), rows }] }, { dirty: true, recordRemoved: true });
  eq(store.getState().settings.deletions?.filter((d) => d.collection === ROW_DELETED).length, DELETION_CAP, "3,000 of 200,000");
}

section("[deletions] BUG-70: a move and a backup take the rows deleted by hand along, and nothing else");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  const put = (id: string, over: Partial<Transaction> = {}): Promise<void> => store.saveTransaction({ id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "", ...over });
  const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 3));
  const listed = (s = store): string => keys(s.getState().settings.deletions?.filter((d) => d.collection !== DELETED_BEFORE));
  /** The records that the list says were deleted before a move. */
  const before_ = (s = store): string => (s.getState().settings.deletions ?? []).filter((d) => d.collection === DELETED_BEFORE).map((d) => d.id).sort().join();
  for (const id of ["imptxn:a", "imptxn:b", "typed"]) await put(id);
  await put("mine", { importedAs: ["imptxn:c"] });
  const before = await store.exportDocument();
  for (const id of ["imptxn:a", "typed", "mine"]) { await pause(); await store.deleteTransaction(id); }
  eq(listed(), "transactions/imptxn:a,transactions/mine,transactions/typed", "three deleted by hand");
  const backup = await store.exportDocument();
  eq(keys(backup.deletions as Deletion[]), "deletedRow/imptxn:a,deletedRow/imptxn:c", "in a backup: the two rows of files");
  // With its holding: not one by one, so a file may bring it in again, also after a move.
  await store.saveHolding({ id: "H", name: "INFY", accountId: "A1", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "payout" });
  await store.saveHoldingEvent({ id: "import:H:x", holdingId: "H", type: "buy", date: "2026-01-01", units: 1, price: 10 });
  await pause(); await store.deleteHolding("H");
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  eq(listed(), "deletedRow/imptxn:a,deletedRow/imptxn:c", "in the first folder the same");
  await store.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  eq(listed(), "deletedRow/imptxn:a,deletedRow/imptxn:c", "and in the next");
  const ALL = "holdingEvents:import:H:x,holdings:H,transactions:imptxn:a,transactions:mine,transactions:typed";
  eq(before_(), ALL, "after both moves it also knows every record that was deleted, whatever it was");
  eq(keys((await store.exportForPublish()).deletions as Deletion[]).replaceAll("deletedBefore/", ""), `${ALL},deletedRow/imptxn:a,deletedRow/imptxn:c`, "other devices there hear of both");
  eq(keys((await store.exportDocument()).deletions as Deletion[]), "deletedRow/imptxn:a,deletedRow/imptxn:c", "a backup has the rows alone");
  eq([...deletedByHand(store.getState().settings.deletions, "transactions")].sort().join(), "imptxn:a,imptxn:c", "and an import goes by them alone");
  await put("typed");
  eq(before_(), ALL.replace(",transactions:typed", ""), "a record that is there again isn't one of them any more");
  await put("imptxn:a");
  await put("typed", { importedAs: ["imptxn:c"] });
  eq(listed(), "", "a record that is the row, or stands for it, takes it out");
  // A row that stands with another entry by the time of the move isn't taken along.
  await pause(); await store.deleteTransaction("imptxn:a");
  await pause(); await put("other", { importedAs: ["imptxn:a"] });
  await store.saveHolding({ id: "H", name: "INFY", accountId: "A1", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "payout" });
  const trade = (id: string, over: Partial<HoldingEvent> = {}): Promise<void> => store.saveHoldingEvent({ id, holdingId: "H", type: "buy", date: "2026-01-01", units: 1, price: 10, ...over });
  await trade("import:H:y");
  await pause(); await store.deleteHoldingEvent("import:H:y");
  await pause(); await trade("own", { importedAs: ["import:H:y"] });
  await store.pointSyncAt({ folder: { id: "F3", name: "Third" } });
  eq(listed(), "", "nor are two that entries stand for by then");

  // The backup on a new device, on this one, and one that has nothing to say.
  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await fresh.applyDocument(JSON.parse(JSON.stringify(backup)) as SnapshotDoc, { dirty: true, recordRemoved: true });
  eq(listed(fresh), "deletedRow/imptxn:a,deletedRow/imptxn:c", "a new device knows them from the backup");
  await store.applyDocument(backup, { dirty: true, recordRemoved: true });
  eq([...deletedByHand(store.getState().settings.deletions, "transactions")].filter((id) => id.startsWith("imptxn:")).sort().join(), "imptxn:a,imptxn:c", "deleted by hand when the backup was made: again so, though both came back since");
  await fresh.applyDocument(before, { dirty: true, recordRemoved: true });
  eq(listed(fresh), "importedAs/imptxn:c", "an older backup has all of them: what is left is the mark of the entry that stands for one");
  // A snapshot restored as a backup: its deletions are of its folder.
  const other = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await other.applyDocument({ ...backup, deletions: [del("gone", T("01-03")), del("imptxn:z", T("01-04"))] }, { dirty: true, recordRemoved: true });
  eq(listed(other), "deletedRow/imptxn:z", "of a list with deletions only the rows count");
  // The one row that a restore takes out wasn't deleted by hand.
  const one = await createPortfolioStore(createMemoryStorage(SCHEMA));
  const empty = await one.exportDocument();
  await one.applyDocument({ ...empty, data: { transactions: [{ id: "imptxn:q", date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 1, currency: "INR", updatedAt: "" } as Transaction] } }, { dirty: true, recordRemoved: true });
  await one.applyDocument(empty, { dirty: true, recordRemoved: true });
  eq(`${listed(one)}|${deletedByHand(one.getState().settings.deletions, "transactions").size}`, "transactions/imptxn:q|0", "one row that a restore took out can come in again");
}

section("[deletions] BUG-70: a sale deleted by hand stays out of the linked bank after a move, here and on the next device");
{
  const today = "2026-12-24";
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ displayCurrency: "INR" });
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "BK", name: "River Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000 });
  await store.saveAccount({ id: "BR", name: "Broker", type: "brokerage", currency: "INR", personId: "p1" });
  await store.saveHolding({ id: "G", name: "GOLD", ticker: "GOLD", accountId: "BR", personId: "p1", assetClass: "gold", currency: "INR", incomeMode: "payout", cashAccountId: "BK", cashLinkFrom: "2026-01-01" });
  type Store = typeof store;
  const plan = (s: Store): ImportPlan => {
    const x = s.getState();
    return planImport([{ action: "buy", date: "2026-02-03", symbol: "GOLD", amount: 100 }, { action: "sell", date: "2026-04-04", symbol: "GOLD", amount: 300 }], {
      targetAccountId: "BR", targetPersonId: "p1", defaultAssetClass: "gold", defaultCurrency: "INR", holdings: x.holdings, events: x.holdingEvents, accounts: x.accounts, deletions: x.settings.deletions, asOf: today,
    });
  };
  const bank = (s: Store): number | undefined => figuresOf(s.getState(), today).balances.get("BK");
  const file = async (s: Store): Promise<string> => {
    const p = plan(s);
    await s.applyImport(p, { label: "f.csv" });
    return `new ${p.holdings.flatMap((h) => h.newEvents).length}, deleted ${p.holdings.flatMap((h) => h.left ?? []).filter((l) => l.why === "deleted").length}, bank ${bank(s)}`;
  };
  eq(await file(store), "new 2, deleted 0, bank 1200", "1,000 - 100 + 300");
  await new Promise((r) => setTimeout(r, 3));
  await store.deleteHoldingEvent(store.getState().holdingEvents.find((e) => e.type === "sell")!.id);
  eq(bank(store), 900, "without the sale");
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  eq(await file(store), "new 0, deleted 1, bank 900", "the same file after the first connection");
  const doc = JSON.parse(JSON.stringify(await store.exportForPublish())) as SnapshotDoc;
  const next = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await next.saveSettings({ displayCurrency: "INR" });
  await next.applyDocument(doc, { learnDeletions: doc.deletions });
  eq(await file(next), "new 0, deleted 1, bank 900", "and on a device that joins that folder");
}

section("[deletions] a sale and the values typed for what it left are one deletion");
{
  const SALE = "import:H:h:2026-06-10|sell|||300#0";
  const rest = (n: number, sale = SALE): string => `rest-00000000-0000-4000-8000-00000000000${n}:${sale}`;
  const e = (id: string, at: string, x: Partial<Deletion> = {}): Deletion => ({ ...del(id, at, "holdingEvents"), ...x });
  const byHand = (list: readonly Deletion[] | undefined): string => [...deletedByHand(list, "holdingEvents")].filter((id) => !id.startsWith("rest-")).join();
  const BUY = "import:H:h:2026-02-01|buy|||1000#0";
  eq(byHand([e(SALE, T("01-05")), e(rest(1), T("01-05")), e(rest(2), T("01-05"))]), SALE, "the sale with two of them: deleted by hand");
  eq(byHand([e(SALE, T("01-05"), { rows: ["r"] }), e(rest(1), T("01-05"))]), `${SALE},r`, "with the rows that it stood for");
  eq(byHand([e(SALE, T("01-05")), e(rest(1), T("01-05")), e(BUY, T("01-05"))]), "", "with another entry at that time: an import undone");
  eq(byHand([e(SALE, T("01-05")), e(rest(1, BUY), T("01-05"))]), "", "nor with the rest of another one");
  // What a write puts in the list.
  const gone = [SALE, rest(1)].map((id) => ({ collection: "holdingEvents", op: "delete" as const, id }));
  eq(byHand(deletionsAfterCut([], gone, T("01-05"))!.list), SALE, "deleted in one write: by hand");
  const undone = deletionsAfterCut([], gone, T("01-05"), "listed")!.list;
  eq(`${undone.map((d) => d.undone).join()}|${byHand(undone)}`, "true,true|", "by the undo of an import with that one sale: marked, so its row can come in again");
  // One of an undone import's three is there again: the sale that is left is still an undone one.
  const three = [e(BUY, T("01-05")), e(SALE, T("01-05")), e(rest(1), T("01-05"))];
  eq(byHand(combineDeletions([three], (_c, id) => id === BUY)), "", "an undone sale, alone with its rest");
  // At the cap: what was deleted by hand stays, the rows of an undone import give way.
  const later = Array.from({ length: DELETION_CAP - 2 }, (_, i) => e(`x${i}`, new Date(Date.UTC(2026, 1, 1) + i * 60_000).toISOString()));
  const cutTo = (extra: Deletion[], own: Deletion[]): Deletion[] => combineDeletionsCut([own, later, extra]).list;
  const one = [e(SALE, T("01-05")), e(rest(1), T("01-05"))];
  const newerUndone = Array.from({ length: 5 }, (_, i) => e(`import:H:h:u${i}#0`, T("01-20")));
  eq(byHand(cutTo(newerUndone, one)).includes(SALE), true, "a full list: the sale stays in it before the rows of a newer undone import");
  const half = cutTo([e("y", T("02-20"))], one);
  eq(`${half.filter((d) => d.at === T("01-05")).length}|${half.find((d) => d.id === SALE)?.undone}|${byHand(half).includes(SALE)}`, "1|undefined|true", "only one of the two fits: the sale, still deleted by hand");
  eq(cutTo([e("y", T("02-20"))], three).filter((d) => d.at === T("01-05")).map((d) => `${d.id === rest(1)}`).join(), "true", "of an undone import its rows go first");
}

done();
