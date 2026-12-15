// BUG-03, BUG-04: a device remembers what it deleted, its snapshots carry that list, and a merge
// asks about such a record instead of bringing it back unasked. The list and the merge plan here;
// two devices on the pretend Google in google.test.ts.

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, deletionsAfter } from "../src/features/portfolio/state/store";
import type { HoldingEvent, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import { combineDeletions, DELETION_CAP, presentIn, type Deletion } from "../src/lib/sync/deletions";
import { applyChoices, conflictKey, deleteAllChoices, mergedCount, planMerge, revived, settleDeletions, type MergeDeletion } from "../src/lib/sync/merge";
import { recordRefs, recordWhole } from "../src/features/portfolio/domain/references";
import { deletionNote } from "../src/features/portfolio/ui/merge-labels";
import type { Keyed } from "../src/lib/sync/diff";
import { netUnits } from "../src/features/portfolio/domain/holdings";
import { done, eq, section } from "./_harness";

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
  eq("deletions" in (await store.exportDocument()), false, "a backup doesn't carry it");
  // Moving to another folder empties it: the list is about this folder's data.
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  await store.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  eq(keys((await store.exportWithFingerprint()).deletions), "", "moving to another folder empties the list");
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

  // The line under each row (deletionNote): the first reason that applies, in this order.
  const why = (reason: MergeDeletion["reason"], usedBy = 0, whole = false, deletedOn: MergeDeletion["deletedOn"] = "there"): string =>
    deletionNote({ reason, deletedOn }, usedBy, whole).split(".")[0] ?? "";
  eq(why("edited-after", 2, true), "Kept: 2 records that stay use it, and would point at nothing without it", "used: kept, whatever else applies");
  eq(why("deleted", 1), "Kept: a record that stays uses it, and would point at nothing without it", "one user, said in the singular");
  eq(deletionNote({ reason: "edited-after", deletedOn: "there" }, 0, true), "Suggested: keep it. It was deleted together with its investment, which stays, so the investment comes back whole.", "comes back whole, before its own reason");
  eq(deletionNote({ reason: "edited-after", deletedOn: "there" }, 0, false), "Suggested: keep it. It was changed on this device after it was deleted.", "changed after: deleted on the other device, so changed on this one");
  eq(deletionNote({ reason: "edited-after", deletedOn: "here" }, 0, false), "Suggested: keep it. It was changed on the other device after it was deleted.", "…and the other way round");
  eq(why("clock"), "Suggested: keep it", "a clock running ahead: keep");
  eq(deletionNote({ reason: "joining", deletedOn: "there" }, 0, false).includes("first sync"), true, "joining: says it is this device's first sync");
  eq(deletionNote({ reason: "with", deletedOn: "there" }, 0, false), "Suggested: delete it, as it was deleted and not changed since.", "otherwise: delete");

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

done();
