// Tests for PortfolioStore invariants (runs against the in-memory adapter).

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { Collections, SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, isStaleReview, isWrittenButNotReloaded, stampEdits, SyncTargetChangedError, type PortfolioStore, type SyncStay } from "../src/features/portfolio/state/store";
import type { Account, Holding, HoldingEvent, Person, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { accountBalances, totalReturn } from "../src/features/portfolio/domain/networth";
import { creditedInterest } from "../src/features/portfolio/domain/account-view";
import { netUnits, portfolioReturn } from "../src/features/portfolio/domain/holdings";
import { neededRates, rateIsExact, snapshotDates } from "../src/features/portfolio/domain/fx-history";
import { fetchPrices } from "../src/features/portfolio/services/price-service";
import { CURRENCY_CHOICES, rebase } from "../src/lib/money/currency";
import { AUTO_VALUATION_NOTE } from "../src/features/portfolio/domain/prices";
import { displayFx, keptRates, makeFxAt, rateDay } from "../src/features/portfolio/ui/helpers";
import { addDaysIso } from "../src/lib/util/date";
import { todayIso } from "../src/lib/util/format";
import { applyChoices, conflictKey, editTime, planMerge, writtenByApp } from "../src/lib/sync/merge";
import { diffDatasets, type Keyed } from "../src/lib/sync/diff";
import { reviewRestore } from "../src/features/portfolio/ui/restore-review";
import { done, eq, ok, section } from "./_harness";
import { readFileSync } from "node:fs";

/** The folder, and the stay in it, that the device is on as stored: what a tab's push or pull
 *  names as the thing it is working against. */
const stay = async (store: PortfolioStore): Promise<SyncStay> => {
  const { folderId, joinedAtVersion } = await store.persistedSyncState();
  if (folderId === null) throw new Error("(test) the device syncs with no folder");
  return { folderId, joinedAt: joinedAtVersion };
};

const emptyDoc = (version: number): SnapshotDoc => ({
  schemaVersion: 1,
  version,
  data: {
    people: [],
    accounts: [],
    categories: [],
    transactions: [],
    holdings: [],
    holdingEvents: [],
    fxRates: [],
  },
});

section("[store] a person who is only a split member can't be deleted; the split round-trips");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  for (const [id, name] of [["asha", "Asha"], ["ravi", "Ravi"], ["meera", "Meera"]]) await store.savePerson({ id, name });
  await store.saveAccount({ id: "A1", name: "Card", type: "creditcard", currency: "USD", personId: "asha" });
  await store.saveTransaction({
    id: "t1", date: "2026-01-01", type: "expense", accountId: "A1", personId: "shared",
    sharedWith: ["asha", "meera"], amount: 41, currency: "USD", originalAmount: 150, originalCurrency: "AED", updatedAt: "",
  });
  let threw = false;
  try {
    await store.deletePerson("meera"); // owns nothing, but is in the split
  } catch {
    threw = true;
  }
  ok(threw, "deleting a split member is refused (they'd render as Unknown)");
  ok(store.getState().people.some((p) => p.id === "meera"), "…and Meera is still there");
  await store.deletePerson("ravi");
  ok(!store.getState().people.some((p) => p.id === "ravi"), "someone in no split and owning nothing can still go");
  const t = store.getState().transactions[0];
  eq(`${t.sharedWith?.join(",")}|${t.originalAmount}|${t.originalCurrency}|${t.amount}|${t.currency}`, "asha,meera|150|AED|41|USD", "split + paid currency are stored as given");
}

section("[store] blocks deleting an account that has transactions");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveTransaction({
    id: "t1",
    date: "2024-01-01",
    type: "expense",
    accountId: "A1",
    personId: "shared",
    amount: 10,
    currency: "USD",
    updatedAt: "",
  });
  let threw = false;
  try {
    await store.deleteAccount("A1");
  } catch {
    threw = true;
  }
  ok(threw, "delete throws when the account has transactions");
  eq(store.getState().accounts.length, 1, "account is preserved");
}

section("[store] deleting an unused account succeeds");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.deleteAccount("A1");
  eq(store.getState().accounts.length, 0, "unused account removed");
}

section("[store] an account a holding's cash is linked to can't be deleted");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveAccount({ id: "A2", name: "Broker", type: "brokerage", currency: "USD", personId: "shared" });
  await store.saveHolding({
    id: "h1",
    name: "Shares",
    personId: "shared",
    accountId: "A2",
    assetClass: "equity",
    currency: "USD",
    incomeMode: "payout",
    cashAccountId: "A1",
    cashLinkFrom: "2025-01-01",
  });
  let message = "";
  try {
    await store.deleteAccount("A1");
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  ok(message.includes("Shares") && message.includes("Not linked"), `refused, naming the holding: "${message}"`);
  eq(store.getState().accounts.length, 2, "both accounts kept");
}

section("[store] rehydrates unsynced version + dirty after a reload");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s1 = await createPortfolioStore(adapter);
  await s1.savePerson({ id: "p1", name: "A" }); // edit, not yet synced
  const v1 = s1.getState().version;
  ok(v1 >= 1 && s1.getState().dirty, "after edit: version advanced and dirty");
  // Simulate a tab reload before any push: new store over the same persisted data.
  const s2 = await createPortfolioStore(adapter);
  eq(s2.getState().version, v1, "working version rehydrated (not reset to synced)");
  ok(s2.getState().dirty, "still dirty after reload (edit not lost)");
}

section("[store] loading an older snapshot does not regress the working version");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.savePerson({ id: "p2", name: "B" });
  const advanced = store.getState().version;
  ok(advanced >= 2, "version advanced with edits");
  await store.applyDocument(emptyDoc(0)); // older snapshot
  ok(store.getState().version >= advanced, "version not regressed below prior working version");
}

section("[store] blocks deleting a person who owns an account");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "p1" });
  let threw = false;
  try {
    await store.deletePerson("p1");
  } catch {
    threw = true;
  }
  ok(threw, "delete throws when the person owns an account");
  eq(store.getState().people.length, 1, "person preserved");
}

section("[store] reconcileVersion lifts the version above the remote max");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" }); // version 1
  await store.reconcileVersion(10); // remote already at v10
  eq(store.getState().version, 11, "version lifted to remoteMax + 1");
  await store.reconcileVersion(5); // older remote
  eq(store.getState().version, 11, "no regress when already above remote");
}

section("[store] backup restore stays dirty so it can be republished");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.markSynced(store.getState().version); // simulate already-synced
  ok(!store.getState().dirty, "clean right after a sync");
  const v = store.getState().version;
  await store.applyDocument(emptyDoc(v), { dirty: true }); // a backup restore
  ok(store.getState().dirty, "restore leaves the store dirty");
  ok(store.getState().version > v, "version advances so the next push wins");
}

section("[store] Drive pull stays clean");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.applyDocument(emptyDoc(7)); // a pull (no dirty opt)
  ok(!store.getState().dirty, "pulled snapshot is clean");
  eq(store.getState().settings.lastSyncedVersion, 7, "lastSyncedVersion = pulled version");
}

section("[store] concurrent commit + settings write stay consistent (no lost version bump)");
{
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  const v0 = store.getState().version;
  // Fire a data mutation and a settings change "at once" — the serialization
  // mutex must keep the persisted localVersion in step with the bump.
  await Promise.all([
    store.savePerson({ id: "p1", name: "A" }),
    store.saveSettings({ displayCurrency: "INR" }),
  ]);
  eq(store.getState().version, v0 + 1, "exactly one version bump");
  eq(store.getState().settings.displayCurrency, "INR", "settings change applied");
  eq(store.getState().settings.localVersion, store.getState().version, "persisted localVersion in step");
  const reloaded = await createPortfolioStore(adapter);
  eq(reloaded.getState().version, store.getState().version, "version survives reload (no lost update)");
  ok(reloaded.getState().dirty, "still dirty after reload (edit preserved)");
}

section("[store] concurrent same-collection writes all survive in memory (no clobber)");
{
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  await store.saveHolding({
    id: "H1",
    name: "X",
    personId: "shared",
    assetClass: "equity",
    currency: "USD",
    incomeMode: "accumulating",
  });
  // The P1: a slow price refresh (addValuations) finishing WHILE the user saves
  // a manual buy. Both touch `holdingEvents`; the bug was the later emit merging
  // a STALE holdingEvents snapshot computed at call time, silently dropping one.
  await Promise.all([
    store.addValuations([
      { id: "v1", holdingId: "H1", date: "2026-06-28", type: "valuation", amount: 100 },
      { id: "v2", holdingId: "H1", date: "2026-06-28", type: "valuation", amount: 200 },
    ]),
    store.saveHoldingEvent({ id: "b1", holdingId: "H1", date: "2026-06-28", type: "buy", units: 1, price: 50 }),
  ]);
  const mem = store.getState().holdingEvents.map((e) => e.id).sort();
  eq(mem.join(","), "b1,v1,v2", "all 3 events present in memory (none clobbered)");
  const exported = ((await store.exportDocument()).data.holdingEvents ?? []).map((e) => e.id).sort();
  eq(exported.join(","), "b1,v1,v2", "in-memory state matches what's persisted on disk");
}

section("[store] setOpeningPosition replaces the opening and tracks units");
{
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  await store.saveHolding({
    id: "H1",
    name: "BTC",
    personId: "shared",
    assetClass: "crypto",
    currency: "USD",
    incomeMode: "accumulating",
  });
  // Onboarded amount-only (no units) — the bug case.
  await store.saveHoldingEvent({ id: "o1", holdingId: "H1", date: "2025-01-01", type: "opening", amount: 5000 });
  // Reconcile to a known quantity.
  await store.setOpeningPosition("H1", { units: 0.085, cost: 5000, date: "2025-01-01" });
  const openings = store.getState().holdingEvents.filter((e) => e.holdingId === "H1" && e.type === "opening");
  eq(openings.length, 1, "exactly one opening (old one replaced, not duplicated)");
  eq(openings[0].units, 0.085, "opening now carries units");
  const exported = ((await store.exportDocument()).data.holdingEvents ?? []).filter(
    (e) => (e as { type: string }).type === "opening",
  );
  eq(exported.length, 1, "single opening persisted on disk too");
  // BUG-03: rewritten under its own id, so a merge with a device that still has the old
  // opening sees one record in two versions (a conflict), not two openings to add up.
  eq(openings[0].id, "o1", "the opening keeps its id");
  // Two openings (an older sync left both): the earliest keeps its id, the other goes.
  await store.saveHoldingEvent({ id: "o0", holdingId: "H1", date: "2024-06-01", type: "opening", amount: 100 });
  await store.setOpeningPosition("H1", { units: 0.09, date: "2024-06-01" });
  const after = store.getState().holdingEvents.filter((e) => e.holdingId === "H1" && e.type === "opening");
  eq(after.map((e) => `${e.id}:${e.units}`).join(","), "o0:0.09", "one opening, under the earliest one's id");
  // A holding with no opening gets a new one.
  await store.saveHolding({ id: "H2", name: "ETH", personId: "shared", assetClass: "crypto", currency: "USD", incomeMode: "accumulating" });
  await store.setOpeningPosition("H2", { units: 2, date: "2025-01-01" });
  eq(store.getState().holdingEvents.filter((e) => e.holdingId === "H2" && e.type === "opening").length, 1, "no opening before: one is added");
}

section("[store] a buy paid from an account links the holding's cash in the same save");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
  await store.saveHolding({ id: "F", name: "Fund", personId: "p1", accountId: "BRK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await store.saveHoldingEvent({ id: "b0", holdingId: "F", date: "2025-06-01", type: "buy", units: 5, price: 100 });
  // Buy 3 at 400 with a 10 fee on 2026-03-01, paid from the broker: 1,000 - 1,210 = -210 (allowed; the form only warns).
  await store.saveHoldingEventWithLink({ id: "b1", holdingId: "F", date: "2026-03-01", type: "buy", units: 3, price: 400, fee: 10 }, { accountId: "BRK", from: "2026-03-01" });
  const h = store.getState().holdings.find((x) => x.id === "F")!;
  eq(`${h.cashAccountId}|${h.cashLinkFrom}`, "BRK|2026-03-01", "the holding is linked from the buy's day");
  const s = store.getState();
  const bal = accountBalances(s.accounts, s.transactions, undefined, "2026-12-31", cashMovements(s.holdings, s.holdingEvents, s.accounts, "2026-12-31")).get("BRK");
  eq(bal, -210, "the broker pays for this buy only: 1,000 - 1,210 (the 2025 buy is before the link)");
  const stored = ((await store.exportDocument()).data.holdings ?? []).find((x) => x.id === "F") as Holding | undefined;
  eq(`${stored?.cashAccountId}|${stored?.cashLinkFrom}`, "BRK|2026-03-01", "and both are stored");
  let refused = false;
  try {
    await store.saveHoldingEventWithLink({ id: "b2", holdingId: "F", date: "2026-04-01", type: "buy", units: 1, price: 1 }, { accountId: "BRK", from: "2026-04-01" });
  } catch {
    refused = true;
  }
  ok(refused, "a holding already linked isn't linked again here");
  eq(store.getState().holdingEvents.some((e) => e.id === "b2"), false, "and that buy isn't saved either");
}

section("[store] a buy unticked before the holding had a link stays out when a later buy links it");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 5000, openingBalanceDate: "2026-01-01" });
  await store.saveHolding({ id: "F", name: "Fund", personId: "p1", accountId: "BRK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  // Buy A unticked (the form marks it), then buy B the same day, ticked: B links the holding.
  await store.saveHoldingEvent({ id: "A", holdingId: "F", date: "2026-03-01", type: "buy", units: 40, price: 100, cashElsewhere: true });
  await store.saveHoldingEventWithLink({ id: "B", holdingId: "F", date: "2026-03-01", type: "buy", units: 10, price: 100 }, { accountId: "BRK", from: "2026-03-01" });
  const s = store.getState();
  const moves = cashMovements(s.holdings, s.holdingEvents, s.accounts, "2026-12-31");
  eq(moves.map((m) => `${m.eventId}:${m.amount}`).join(","), "B:-1000", "only the ticked buy moves the broker");
  eq(accountBalances(s.accounts, s.transactions, undefined, "2026-12-31", moves).get("BRK"), 4000, "5,000 - 1,000: buy A stays out");
}

section("[store] deleting a holding whose trades move a linked account asks first");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BNK", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 500000, openingBalanceDate: "2026-01-01" });
  // A settled linked deposit: 100,000 out, 108,000 back.
  await store.saveHolding({ id: "FD", name: "Deposit", personId: "p1", assetClass: "debt", currency: "INR", incomeMode: "accumulating", fd: { ratePct: 8, compounding: "yearly" }, cashAccountId: "BNK", cashLinkFrom: "2026-01-01", archived: true });
  await store.saveHoldingEvent({ id: "o", holdingId: "FD", date: "2026-01-02", type: "opening", amount: 100000 });
  await store.saveHoldingEvent({ id: "s", holdingId: "FD", date: "2026-12-01", type: "sell", amount: 108000, closes: true });
  const bal = (): number | undefined => {
    const st = store.getState();
    return accountBalances(st.accounts, st.transactions, undefined, "2026-12-31", cashMovements(st.holdings, st.holdingEvents, st.accounts, "2026-12-31")).get("BNK");
  };
  eq(bal(), 508000, "the bank has the deposit's 8,000 gain");
  let refused = "";
  try {
    await store.deleteHolding("FD");
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  ok(refused.includes("Confirm the delete"), "a plain delete is refused, with the reason");
  eq(`${store.getState().holdings.length}|${bal()}`, "1|508000", "and nothing changed");
  await store.deleteHolding("FD", { cashChange: true });
  eq(`${store.getState().holdings.length}|${store.getState().holdingEvents.length}|${bal()}`, "0|0|500000", "confirmed, it goes and the bank loses the 8,000, as the user was told");
  // A holding with no link deletes as before.
  await store.saveHolding({ id: "X", name: "Unlinked", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await store.saveHoldingEvent({ id: "x1", holdingId: "X", date: "2026-02-01", type: "buy", units: 1, price: 10 });
  await store.deleteHolding("X");
  eq(store.getState().holdings.length, 0, "an unlinked holding needs no confirmation");
}

section("[store] BUG-03: a quantity corrected on one device and merged on another isn't counted twice");
{
  // Both devices start with the same 10-unit opening.
  const phone = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await phone.saveHolding({ id: "H", name: "Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await phone.saveHoldingEvent({ id: "O1", holdingId: "H", date: "2025-01-01", type: "opening", units: 10, amount: 1000, createdAt: "2025-01-01T00:00:00.000Z" });
  const tablet = (await phone.exportDocument()).data;
  // The phone corrects the quantity to 12.
  await phone.setOpeningPosition("H", { units: 12, cost: 1000, date: "2025-01-01" });
  const phoneDoc = (await phone.exportDocument()).data;
  const plan = planMerge(tablet as unknown as Record<string, Keyed[]>, phoneDoc as unknown as Record<string, Keyed[]>);
  const openings = (plan.merged.holdingEvents ?? []) as unknown as HoldingEvent[];
  eq(`${openings.length}|${plan.summary.conflicts}`, "1|1", "one opening after the merge, and one conflict to review");
  const theirs = applyChoices(plan, { [conflictKey(plan.conflicts[0]!)]: "theirs" }).holdingEvents as unknown as HoldingEvent[];
  eq(netUnits(theirs), 12, "taking the phone's version gives 12 units, not 22");
}

section("[store] BUG-05: every save stamps an edit time, so a merge pre-selects the newer copy");
{
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  const isTime = (v: unknown): boolean => typeof v === "string" && !Number.isNaN(Date.parse(v));
  const phone = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await phone.savePerson({ id: "p1", name: "Asha" });
  await phone.saveCategory({ id: "c1", name: "Food" });
  await phone.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
  await phone.saveHolding({ id: "FD1", name: "Deposit", personId: "p1", assetClass: "debt", currency: "INR", incomeMode: "accumulating" });
  await phone.saveHoldingEvent({ id: "E1", holdingId: "FD1", date: "2026-01-01", type: "opening", amount: 500 });
  const s0 = phone.getState();
  eq(
    [s0.people[0], s0.categories.find((c) => c.id === "c1"), s0.accounts[0], s0.holdings[0], s0.holdingEvents[0]].map((r) => isTime(r?.editedAt)).join(","),
    "true,true,true,true,true",
    "a person, category, account, holding and holding entry each carry an edit time",
  );
  const tablet = (await phone.exportDocument()).data as unknown as Record<string, Keyed[]>;
  eq((tablet.accounts[0] as unknown as Account).editedAt, s0.accounts[0].editedAt, "the stored copy has the same time as the one in memory");
  // The phone settles the deposit (archives it) and corrects the bank's opening balance.
  await tick();
  await phone.saveHolding({ ...phone.getState().holdings[0], archived: true });
  await phone.saveAccount({ ...phone.getState().accounts[0], openingBalance: 2500 });
  const phoneDoc = (await phone.exportDocument()).data as unknown as Record<string, Keyed[]>;
  // The tablet, which hasn't seen that, renames the person later (its own unsynced edit).
  await tick();
  const tabletData = { ...tablet, people: [{ ...(tablet.people[0] as unknown as Person), name: "Asha K", editedAt: new Date().toISOString() }] as unknown as Keyed[] };
  const plan = planMerge(tabletData, phoneDoc);
  eq(
    plan.conflicts.map((c) => `${c.collection}/${c.id}:${c.suggestion}`).sort().join(","),
    "accounts/A1:theirs,holdings/FD1:theirs,people/p1:mine",
    "on the tablet each conflict starts on the newer copy: the phone's two edits, the tablet's rename",
  );
  const merged = applyChoices(plan, {});
  eq(
    `${(merged.accounts[0] as unknown as Account).openingBalance}|${(merged.holdings[0] as unknown as Holding).archived}|${(merged.people[0] as unknown as Person).name}`,
    "2500|true|Asha K",
    "accepting the pre-selected choices keeps all three edits",
  );
  // A copy saved before this change has no edit time. Changed on purpose (BUG-71): this used to
  // assert "mine", which undid the phone's edit. Only the phone's copy has an edit time, so it is
  // the one saved since, and it is pre-selected.
  const oldTablet = { ...tablet, accounts: [{ ...(tablet.accounts[0] as unknown as Account), editedAt: undefined, openingBalance: 999 }] as unknown as Keyed[] };
  const oneSided = planMerge(oldTablet, phoneDoc).conflicts.find((c) => c.id === "A1");
  eq(oneSided?.suggestion, "theirs", "no edit time on this device's copy: the phone's stamped edit is pre-selected");
  ok(oneSided?.suggestionFromOneTimestamp === true, "…flagged as decided by the only edit time");
  // A copy that differs only in its edit time is the same copy: no conflict, and the pull review counts no change.
  const resaved = { ...phoneDoc, accounts: [{ ...(phoneDoc.accounts[0] as unknown as Account), editedAt: "2030-01-01T00:00:00.000Z" }] as unknown as Keyed[] };
  eq(planMerge(phoneDoc, resaved).summary.conflicts, 0, "an edit time alone is no conflict");
  eq(diffDatasets(phoneDoc, resaved).summary.modified, 0, "and no change in the pull review");
  const renamed = { ...resaved, accounts: [{ ...(resaved.accounts[0] as unknown as Account), name: "Bank 2" }] as unknown as Keyed[] };
  const d = diffDatasets(phoneDoc, renamed);
  eq(`${d.summary.modified}|${d.collections.accounts.modified[0]?.changes.join(",")}`, "1|name", "a real change still shows, without the edit time");
}

section("[store] stampEdits: the batch and the in-memory lists get the same stamp; nothing else is touched");
{
  const acc: Account = { id: "A", name: "Bank", type: "bank", currency: "INR", personId: "p1" };
  const other: Account = { id: "B", name: "Cash", type: "cash", currency: "INR", personId: "p1", editedAt: "2020-01-01T00:00:00.000Z" };
  const txn = { id: "T", date: "2026-01-01", type: "expense", accountId: "A", personId: "p1", amount: 1, currency: "INR", updatedAt: "2026-01-01T00:00:00.000Z" } as unknown as Transaction;
  const now = "2026-12-13T21:00:00.000Z";
  const out = stampEdits(
    [
      { collection: "accounts", op: "put", value: acc },
      { collection: "transactions", op: "put", value: txn },
      { collection: "holdingEvents", op: "delete", id: "E" },
    ],
    { accounts: [acc, other], transactions: [txn] },
    now,
  );
  const put = out.ops[0] as { op: "put"; value: Account };
  eq(put.value.editedAt, now, "the account written carries the stamp");
  eq(out.patch.accounts?.map((a) => a.editedAt ?? "-").join(","), `${now},2020-01-01T00:00:00.000Z`, "memory has it too, and the account not written keeps its own");
  eq((out.ops[1] as { op: "put"; value: Transaction }).value.updatedAt, "2026-01-01T00:00:00.000Z", "a transaction is left to its own updatedAt");
  eq(out.ops[2].op, "delete", "a delete is passed through");
  eq(acc.editedAt, undefined, "the caller's object isn't changed");
  // A value a price refresh wrote is no one's edit: no stamp, so it never wins a merge by time
  // over a value corrected by hand. The same value edited by hand (its note gone) is stamped.
  const auto: HoldingEvent = { id: "V", holdingId: "H", date: "2026-12-13", type: "valuation", amount: 195, note: AUTO_VALUATION_NOTE };
  const refreshed = stampEdits([{ collection: "holdingEvents", op: "put", value: auto }], { holdingEvents: [auto] }, now);
  eq((refreshed.ops[0] as { op: "put"; value: HoldingEvent }).value.editedAt, undefined, "a refreshed value isn't stamped");
  const byHand = { ...auto, amount: 1200, note: undefined };
  eq((stampEdits([{ collection: "holdingEvents", op: "put", value: byHand }], { holdingEvents: [byHand] }, now).ops[0] as { op: "put"; value: HoldingEvent }).value.editedAt, now, "corrected by hand, it is");
  // Edited in the same millisecond as the app wrote it: an edit all the same, so the app's note goes.
  const noted = writtenByApp({ ...other, name: "Wallet" } as unknown as Keyed, now) as unknown as Account;
  const edited = stampEdits([{ collection: "accounts", op: "put", value: noted }], { accounts: [noted] }, now);
  eq(editTime(edited.patch.accounts![0] as unknown as Keyed), Date.parse(now), "one that the app had just written is a person's from here on");
  // Same content, one copy stamped: the merge keeps the stamped one, so the two converge.
  const plain = { ...acc } as unknown as Keyed;
  const withStamp = { ...acc, editedAt: now } as unknown as Keyed;
  eq((planMerge({ accounts: [plain] }, { accounts: [withStamp] }).merged.accounts[0] as unknown as Account).editedAt, now, "same content: the stamped copy is kept");
}

section("[store] saveSettings deep-merges `drive` (no sibling-field drop)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ drive: { clientId: "cid" } });
  await store.saveSettings({ drive: { apiKey: "key" } });
  eq(store.getState().settings.drive?.clientId, "cid", "clientId preserved");
  eq(store.getState().settings.drive?.apiKey, "key", "apiKey added");
}

section("[store] setFxOverride sets then clears a single rate");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.setFxOverride("INR", 83);
  await store.setFxOverride("CLP", 950);
  eq(store.getState().settings.fxOverrides.INR, 83, "INR set");
  eq(store.getState().settings.fxOverrides.CLP, 950, "CLP set (other not dropped)");
  await store.setFxOverride("INR", null); // clear
  ok(!("INR" in store.getState().settings.fxOverrides), "INR cleared");
  eq(store.getState().settings.fxOverrides.CLP, 950, "CLP still present after clearing INR");
}

section("[store] blocks deleting a category with subcategories or used by a transaction");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveCategory({ id: "food", name: "Food" });
  await store.saveCategory({ id: "groc", name: "Groceries", parentId: "food" });
  let threwParent = false;
  try {
    await store.deleteCategory("food");
  } catch {
    threwParent = true;
  }
  ok(threwParent, "can't delete a parent that has subcategories");

  await store.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveTransaction({
    id: "t1",
    date: "2024-01-01",
    type: "expense",
    accountId: "A1",
    personId: "shared",
    amount: 10,
    currency: "USD",
    categoryId: "groc",
    updatedAt: "",
  });
  let threwChild = false;
  try {
    await store.deleteCategory("groc");
  } catch {
    threwChild = true;
  }
  ok(threwChild, "can't delete a category used by a transaction");
}

section("[store] addValuations recomputes amount from CURRENT units (not the stale captured units)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding({
    id: "H1", name: "VOO", personId: "shared", assetClass: "equity", currency: "USD", incomeMode: "accumulating",
  });
  // 10 units held now.
  await store.saveHoldingEvent({ id: "o1", holdingId: "H1", date: "2024-01-01", type: "opening", units: 10, amount: 1000 });
  // A refresh that started when only 2 units were held would carry amount = 2×50 = 100,
  // but it also carries the per-unit price; the store must re-derive 10×50 = 500.
  await store.addValuations([
    { id: "auto-H1-2024-06-01", holdingId: "H1", date: "2024-06-01", type: "valuation", amount: 100, price: 50, note: "auto: live price" },
  ]);
  const val = store.getState().holdingEvents.find((e) => e.id === "auto-H1-2024-06-01");
  eq(val?.amount, 500, "amount recomputed as current units (10) × price (50), not the stale 100");
}

section("[store] addValuations for a DELETED holding writes no orphan + does not bump version");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  const v0 = store.getState().version;
  await store.addValuations([
    { id: "auto-GONE-2024-06-01", holdingId: "GONE", date: "2024-06-01", type: "valuation", amount: 123, price: 5, note: "auto: live price" },
  ]);
  eq(store.getState().holdingEvents.length, 0, "no orphan valuation event written for a missing holding");
  eq(store.getState().version, v0, "version NOT bumped (nothing to persist or sync)");
}

// --- version bookkeeping used by the envelope-encryption baseline/re-key paths ---
// A regression in any of these silently loses edits or makes a restored/re-keyed
// baseline fail to publish, so they are unit-pinned here (pure, in-memory).

section("[store] bumpVersionAbove lifts a publishable version above the floor");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" }); // version now 1, lastSynced 0
  await store.markSynced(1); // clean at v1
  // A migration/reset publishes a baseline floored at the folder's max (say 7).
  await store.bumpVersionAbove(7);
  const s = store.getState();
  eq(s.version, 8, "version = max(state, floor) + 1 = 8");
  eq(s.settings.lastSyncedVersion, 7, "lastSyncedVersion set to the floor (everything up to it superseded)");
  ok(s.dirty, "dirty so the baseline actually publishes");
}

section("[store] bumpVersionAbove uses the local version when it already exceeds the floor");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.savePerson({ id: "p2", name: "B" }); // version now 2
  await store.bumpVersionAbove(0); // floor below local
  eq(store.getState().version, 3, "version = max(2, 0) + 1 = 3 (local version wins)");
  eq(store.getState().settings.lastSyncedVersion, 0, "lastSyncedVersion = floor (0)");
}

section("[store] applyDocument (pull) marks synced + clean; never regresses the version");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" }); // local version 1, dirty
  // Pull a HIGHER remote version → adopt it, mark synced, clean.
  await store.applyDocument(emptyDoc(5));
  let s = store.getState();
  eq(s.version, 5, "version adopts the pulled doc version");
  eq(s.settings.lastSyncedVersion, 5, "lastSyncedVersion = pulled version");
  ok(!s.dirty, "clean after a pull (this IS what's on the remote)");
  eq(s.people.length, 0, "pulled (empty) data replaced local");
  // Pull an OLDER version → working version must not regress below the local one.
  await store.savePerson({ id: "p2", name: "B" }); // version 6, dirty
  await store.applyDocument(emptyDoc(3));
  s = store.getState();
  ok(s.version >= 6, "loading an older snapshot does not regress the working version");
}

section("[store] applyDocument: a reload that fails after the write says the write happened");
{
  // The merge dialog used to read any failure as "nothing was written", so a reload failing
  // after the write invited the person to merge again. The data is on disk; say so.
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  await store.savePerson({ id: "p1", name: "A" });
  const reload = store.init.bind(store);
  store.init = async () => {
    throw new Error("disk went away");
  };
  let caught: unknown;
  try {
    await store.applyDocument({ ...emptyDoc(9), data: { ...emptyDoc(0).data, people: [{ id: "p2", name: "B" }] } });
  } catch (e) {
    caught = e;
  }
  ok(isWrittenButNotReloaded(caught), "the error is marked as after the write");
  ok(/saved/.test((caught as Error).message) && /reopen/.test((caught as Error).message), `it says the change was saved and what to do (${(caught as Error).message})`);
  eq(((caught as Error).cause as Error).message, "disk went away", "the reload's own error is kept as the cause");
  const reopened = await createPortfolioStore(adapter);
  eq(reopened.getState().people.map((p) => p.id).join(","), "p2", "the write is on disk: a fresh start shows the loaded data");
  store.init = reload;

  // A failure before the write is not marked, so the dialog still says nothing was written.
  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await fresh.savePerson({ id: "p1", name: "A" });
  const stale = { localVersion: -1, lastSyncedVersion: -1, dataSeq: -1 };
  let before: unknown;
  try {
    await fresh.applyDocument(emptyDoc(9), { expect: stale });
  } catch (e) {
    before = e;
  }
  ok(before instanceof Error && !isWrittenButNotReloaded(before), "a stale-data refusal is not marked as written");
  ok(isStaleReview(before), "and is marked as a stale review, so the merge dialog can say what to do from inside it");
  ok(!isStaleReview(caught), "a failed reload is not a stale review");
  eq(fresh.getState().people.length, 1, "and it wrote nothing");
  ok(!isWrittenButNotReloaded(undefined) && !isWrittenButNotReloaded("written") && !isWrittenButNotReloaded({ written: "yes" }), "only the marked error counts");
}

section("[store] applyDocument(dirty) keeps a restore publishable (strictly above lastSynced)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.markSynced(1); // synced at v1
  // Restore a backup whose version (1) is NOT above lastSynced → must be lifted so
  // "Sync now" uploads it instead of taking the "nothing to sync" path.
  await store.applyDocument(emptyDoc(1), { dirty: true });
  const s = store.getState();
  ok(s.dirty, "restore stays dirty");
  ok(s.version > s.settings.lastSyncedVersion, "version lifted strictly above lastSyncedVersion so it publishes");
  eq(s.settings.lastSyncedVersion, 1, "lastSyncedVersion unchanged by a dirty restore (we didn't pull)");
}

section("[store] markSynced clears dirty only when nothing raced ahead");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" }); // version 1
  await store.markSynced(1);
  ok(!store.getState().dirty, "clean when the synced version matches the working version");
  await store.savePerson({ id: "p2", name: "B" }); // version 2, dirty
  await store.markSynced(1); // an older push confirmed while v2 is pending
  ok(store.getState().dirty, "still dirty because v2 hasn't been synced (no lost edit)");
}

section("[store] reconcileAutopay materialises a payoff, is idempotent, and cleans up when disabled");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveAccount({
    id: "CC",
    name: "Card",
    type: "creditcard",
    currency: "USD",
    personId: "shared",
    autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" },
  });
  await store.saveTransaction({
    id: "c1",
    date: "2025-05-05",
    type: "expense",
    accountId: "CC",
    personId: "shared",
    amount: 1500,
    currency: "USD",
    updatedAt: "",
  });

  await store.reconcileAutopay("2025-06-30");
  const autopayTxns = () => store.getState().transactions.filter((t) => t.id.startsWith("autopay:"));
  eq(autopayTxns().length, 1, "a managed payoff transfer is created");
  eq(autopayTxns()[0].amount, 1500, "for the statement balance");
  const afterFirst = store.getState().version;

  await store.reconcileAutopay("2025-06-30");
  eq(store.getState().version, afterFirst, "second reconcile is a no-op (no version bump)");
  eq(autopayTxns().length, 1, "still exactly one payoff (idempotent, no duplicate)");

  // Turning auto-pay off keeps the payment already made (BUG-11): it only stops new ones.
  await store.saveAccount({ id: "CC", name: "Card", type: "creditcard", currency: "USD", personId: "shared" });
  const offAt = store.getState().version;
  await store.reconcileAutopay("2025-06-30");
  eq(autopayTxns().length, 1, "disabling auto-pay keeps the payoff already made");
  eq(store.getState().version, offAt, "and the reconcile writes nothing");
}

section("[store] reconcileAutopay doesn't materialise a closed-but-not-yet-due statement early");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveAccount({
    id: "CC",
    name: "Card",
    type: "creditcard",
    currency: "USD",
    personId: "shared",
    autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 15, dueNextMonth: true, since: "2025-01-01" },
  });
  await store.saveTransaction({
    id: "c1", date: "2025-05-01", type: "expense", accountId: "CC", personId: "shared", amount: 800, currency: "USD", updatedAt: "",
  });
  const autopayTxns = () => store.getState().transactions.filter((t) => t.id.startsWith("autopay:"));
  // Statement closed 05-10, due 06-15. As of 05-20 it's closed but NOT due.
  await store.reconcileAutopay("2025-05-20");
  eq(autopayTxns().length, 0, "closed but not due → not created yet");
  // Once the due date passes, it's created.
  await store.reconcileAutopay("2025-06-20");
  eq(autopayTxns().length, 1, "created once due");
  eq(autopayTxns()[0].amount, 800, "for the statement balance");
}

section("[store] reconcileAutopay keeps a payoff a peer created, even when THIS clock is before its due date");
{
  // Simulates a multi-device timezone skew: device A generated the payoff (due
  // passed there); device B pulls it and reconciles with an earlier `asOf`. B must
  // NOT delete it (deletion is by structural desire, not the local clock) — that's
  // what prevents cross-device ping-pong.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveAccount({
    id: "CC", name: "Card", type: "creditcard", currency: "USD", personId: "shared",
    autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 15, dueNextMonth: true, since: "2025-01-01" },
  });
  await store.saveTransaction({
    id: "c1", date: "2025-05-01", type: "expense", accountId: "CC", personId: "shared", amount: 800, currency: "USD", updatedAt: "",
  });
  const autopayTxns = () => store.getState().transactions.filter((t) => t.id.startsWith("autopay:"));
  await store.reconcileAutopay("2025-06-20"); // "device A": due has passed → created
  eq(autopayTxns().length, 1, "created when due");
  await store.reconcileAutopay("2025-05-20"); // "device B": clock before the due date
  eq(autopayTxns().length, 1, "NOT deleted despite the earlier clock (no ping-pong)");
}

section("[store] a payer with recorded auto-payments can't be deleted (BUG-11); one with none clears the card's config");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "shared" });
  await store.saveAccount({
    id: "CC", name: "Card", type: "creditcard", currency: "USD", personId: "shared",
    autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" },
  });
  await store.saveTransaction({
    id: "c1", date: "2025-05-05", type: "expense", accountId: "CC", personId: "shared", amount: 500, currency: "USD", updatedAt: "",
  });
  await store.reconcileAutopay("2025-06-30");
  ok(store.getState().transactions.some((t) => t.id.startsWith("autopay:")), "a managed payoff exists (BANK → CC)");
  // A card with real charges can't be deleted (its history blocks it). The payer's only
  // reference is the recorded payment, which is the card's history too: deleting the payer
  // would leave the card owing it again, so that is refused as well; archiving is the way.
  let threw = false;
  try {
    await store.deleteAccount("CC");
  } catch {
    threw = true;
  }
  ok(threw, "card with real charges is still protected (blocked by its charge history)");
  let why = "";
  try {
    await store.deleteAccount("BANK");
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  ok(/Archive it instead/.test(why), "the payer is refused, and told to archive");
  eq(store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).length, 1, "the payment is still there");
  // A payer that never paid yet can go, and the card's auto-pay naming it is cleared.
  await store.saveAccount({ id: "B2", name: "Bank 2", type: "bank", currency: "USD", personId: "shared" });
  await store.saveAccount({ ...store.getState().accounts.find((a) => a.id === "CC")!, autopay: { fromAccountId: "B2", statementDay: 10, dueDay: 5, since: "2025-07-01" } });
  await store.deleteAccount("B2");
  eq(store.getState().accounts.some((a) => a.id === "B2"), false, "a payer with no payments yet is deleted");
  eq(store.getState().accounts.find((a) => a.id === "CC")?.autopay, undefined, "CC's dangling auto-pay config cleared");
  eq(store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).length, 1, "the payment BANK made stays");
}

const rejects = async (fn: () => Promise<unknown>, msg: string): Promise<void> => {
  let threw = false;
  try {
    await fn();
  } catch {
    threw = true;
  }
  ok(threw, msg);
};

section("[store] settleFd withdraw: a closing sale, a deposit (excludeFromReports), the FD archived");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "SBI", type: "bank", currency: "INR", personId: "p1" });
  await store.saveHolding({
    id: "FD1",
    name: "SBI FD",
    personId: "p1",
    accountId: "BANK",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2026-01-01" },
  });
  await store.saveHoldingEvent({ id: "o1", holdingId: "FD1", date: "2025-01-01", type: "opening", amount: 100000 });
  await store.settleFd("FD1", { mode: "withdraw", date: "2026-01-01", accountId: "BANK", amount: 108000, rate: 1 });
  ok(store.getState().holdings.find((x) => x.id === "FD1")?.archived === true, "FD archived after withdraw");
  const txns = store.getState().transactions;
  eq(txns.length, 1, "one deposit transaction created");
  const t = txns[0]!;
  eq(t.type, "income", "deposit is an income transaction");
  eq(t.accountId, "BANK", "deposited into the chosen account");
  eq(t.amount, 108000, "amount is the settled value");
  eq(t.date, "2026-01-01", "dated the settle date, not today");
  eq(t.currency, "INR", "currency DERIVED from the account (not the caller)");
  eq(t.personId, "p1", "attributed to the FD owner");
  ok(t.excludeFromReports === true, "flagged out of income/expense reports");
  ok((t.note ?? "").includes("SBI FD"), "note references the FD");
  const sale = store.getState().holdingEvents.find((e) => e.type === "sell");
  eq(`${sale?.holdingId}|${sale?.date}|${sale?.amount}|${sale?.closes}|${sale?.txnId === t.id}`, "FD1|2026-01-01|108000|true|true", "a closing sale on the FD names the deposit");
  ok((sale?.createdAt ?? "") !== "", "the sale has a record time");
  // Persisted, not just in memory.
  const exported = (await store.exportDocument()).data;
  ok((exported.holdings ?? []).find((h) => h.id === "FD1")?.archived === true, "archive persisted");
  eq((exported.transactions ?? []).length, 1, "deposit persisted");
  eq((exported.holdingEvents ?? []).filter((e) => e.type === "sell" && e.closes).length, 1, "sale persisted");
}

section("[store] settleFd withdraw: deposit currency is the ACCOUNT's, the sale the FD's");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "USDACC", name: "Schwab", type: "brokerage", currency: "USD", personId: "p1" });
  await store.saveHolding({
    id: "FD1",
    name: "INR FD",
    personId: "p1",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    fd: { ratePct: 7, compounding: "quarterly" },
  });
  // 1,300 USD at 0.0125 USD per rupee: the sale is 1,300 / 0.0125 = 104,000 INR.
  await store.settleFd("FD1", { mode: "withdraw", date: "2026-01-01", accountId: "USDACC", amount: 1300, rate: 0.0125 });
  const t = store.getState().transactions[0]!;
  eq(t.currency, "USD", "deposit currency = the target account's (USD), not the FD's (INR)");
  eq(t.accountId, "USDACC", "deposited into the USD account");
  const sale = store.getState().holdingEvents.find((e) => e.type === "sell")!;
  eq(sale.amount, 104000, "sale in rupees: 1,300 / 0.0125");
  eq(`${sale.received?.amount}|${sale.received?.currency}|${sale.received?.rate}`, "1300|USD|0.0125", "what arrived and the rate are recorded");
}

section("[store] settleFd renew: new deposits in the same commit, no transaction without a rest");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding({
    id: "FD1",
    name: "HDFC FD",
    personId: "p1",
    accountId: "BANK",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    fd: { ratePct: 6, compounding: "quarterly", maturityDate: "2026-01-01" },
  });
  await store.saveHoldingEvent({ id: "o1", holdingId: "FD1", date: "2025-01-01", type: "opening", amount: 100000 });
  await store.settleFd("FD1", {
    mode: "renew",
    date: "2026-01-01",
    payout: 106136,
    deposits: [{ name: "HDFC FD (renewed)", amount: 106136, ratePct: 6.5, compounding: "quarterly", startDate: "2026-01-01", maturityDate: "2027-01-01" }],
  });
  const s = store.getState();
  ok(s.holdings.find((x) => x.id === "FD1")?.archived === true, "old FD archived on renew");
  eq(s.transactions.length, 0, "the whole payout went into the new deposit: no transaction");
  const fresh = s.holdings.find((h) => h.id !== "FD1")!;
  eq(`${fresh.name}|${fresh.personId}|${fresh.accountId}|${fresh.fd?.ratePct}|${fresh.archived}`, "HDFC FD (renewed)|p1|BANK|6.5|undefined", "the new deposit, active, same owner and account");
  const opening = s.holdingEvents.find((e) => e.holdingId === fresh.id);
  eq(`${opening?.type}|${opening?.date}|${opening?.amount}`, "opening|2026-01-01|106136", "it opens with the payout on its start date");
  eq(s.holdingEvents.filter((e) => e.holdingId === "FD1" && e.type === "sell" && e.closes).length, 1, "the old FD has its closing sale");
  const exported = (await store.exportDocument()).data;
  eq((exported.holdings ?? []).length, 2, "both deposits persisted");
}

section("[store] settleFd guards are atomic (non-FD, missing account, bad amount, bad deposit, double-settle)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "p1" });
  await store.saveHolding({ id: "EQ", name: "AAPL", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" });
  const withdraw = (amount: number, accountId = "BANK") => ({ mode: "withdraw" as const, date: "2026-01-01", accountId, amount, rate: 1 });
  await rejects(() => store.settleFd("EQ", withdraw(100)), "settling a non-FD throws");
  ok(store.getState().holdings.find((x) => x.id === "EQ")?.archived !== true, "non-FD left unarchived");

  await rejects(() => store.settleFd("MISSING", withdraw(100)), "settling a missing holding throws");

  await store.saveHolding({ id: "FD", name: "FD", personId: "p1", assetClass: "debt", currency: "USD", incomeMode: "accumulating", fd: { ratePct: 5, compounding: "annually" } });
  await rejects(() => store.settleFd("FD", withdraw(100, "NOPE")), "withdraw to a missing account throws");
  ok(store.getState().holdings.find((x) => x.id === "FD")?.archived !== true, "FD NOT archived after failed withdraw (atomic, no partial write)");
  eq(store.getState().transactions.length, 0, "no deposit written on failure");

  await rejects(() => store.settleFd("FD", withdraw(0)), "non-positive amount throws");
  await rejects(() => store.settleFd("FD", withdraw(Number.NaN)), "NaN amount throws");
  await rejects(() => store.settleFd("FD", withdraw(Number.POSITIVE_INFINITY)), "infinite amount throws");
  ok(store.getState().holdings.find((x) => x.id === "FD")?.archived !== true, "FD NOT archived after a bad amount");

  await rejects(
    () =>
      store.settleFd("FD", {
        mode: "renew",
        date: "2026-01-01",
        payout: 100,
        deposits: [{ name: "New", amount: 100, ratePct: 5, compounding: "annually", startDate: "2026-01-01", maturityDate: "2025-01-01" }],
      }),
    "a renewal with a bad new deposit throws",
  );
  eq(store.getState().holdings.length, 2, "no new deposit written on failure");
  eq(store.getState().holdingEvents.length, 0, "no sale written on failure");

  await store.settleFd("FD", withdraw(100));
  await rejects(() => store.settleFd("FD", withdraw(100)), "settling an already-settled FD throws");
  eq(store.getState().holdingEvents.filter((e) => e.type === "sell").length, 1, "still one sale");
}

section("[store] recordFdSale: the confirmed repair of a deposit settled with no sale");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1" });
  await store.saveHolding({ id: "FD", name: "Old FD", personId: "p1", assetClass: "debt", currency: "INR", incomeMode: "accumulating", archived: true, fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" } });
  await store.saveHoldingEvent({ id: "o1", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 100000 });
  await store.saveTransaction({ id: "t1", date: "2026-01-02", type: "income", accountId: "BANK", personId: "p1", amount: 116665, currency: "INR", note: "FD settled: Old FD", excludeFromReports: true, updatedAt: "" });
  const stamped = store.getState().transactions[0]!.updatedAt;
  await store.recordFdSale("FD", { date: "2026-01-01", amount: Number.NaN, txnId: "t1", rate: 1 });
  const sale = store.getState().holdingEvents.find((e) => e.type === "sell")!;
  eq(`${sale.date}|${sale.amount}|${sale.closes}|${sale.txnId}`, "2026-01-01|116665|true|t1", "the sale from the matched entry, on the date given");
  eq(store.getState().transactions[0]!.updatedAt, stamped, "an entry already out of reports isn't rewritten");
  await rejects(() => store.recordFdSale("FD", { date: "2026-01-01", amount: 5 }), "a second sale is refused");
  eq(store.getState().holdingEvents.filter((e) => e.type === "sell").length, 1, "still one sale");
}

section("[store] settleFd linking an existing entry: updated in place, not duplicated; markFdSale");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1" });
  await store.saveHolding({ id: "FD", name: "FD", personId: "p1", accountId: "BANK", assetClass: "debt", currency: "INR", incomeMode: "accumulating", fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" } });
  await store.saveHoldingEvent({ id: "o1", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 100000 });
  await store.saveTransaction({ id: "c1", date: "2026-01-03", type: "income", accountId: "BANK", personId: "p1", amount: 116665, currency: "INR", note: "Credit", updatedAt: "" });
  await store.settleFd("FD", { mode: "withdraw", date: "2026-01-03", accountId: "BANK", amount: 116665, rate: 1, linkTxnId: "c1" });
  eq(store.getState().transactions.length, 1, "still one entry in memory");
  eq(store.getState().transactions[0]!.excludeFromReports, true, "now out of income reports");
  eq(((await store.exportDocument()).data.transactions ?? []).length, 1, "and one stored");

  // An older copy edits the sale and drops its mark; markFdSale restores it in place.
  const sale = store.getState().holdingEvents.find((e) => e.type === "sell")!;
  await store.saveHoldingEvent({ ...sale, closes: undefined, txnId: undefined, received: undefined, note: undefined });
  await store.markFdSale("FD", sale.id);
  const after = store.getState().holdingEvents.filter((e) => e.type === "sell");
  eq(`${after.length}|${after[0]!.closes}|${after[0]!.amount}`, "1|true|116665", "one sale, marked again, amount kept");
  await rejects(() => store.markFdSale("FD", sale.id), "marking it twice is refused");
}

section("[store] markFdSale on a linked deposit takes the answer on where its money is");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1" });
  await store.saveHolding({
    id: "FD", name: "FD", personId: "p1", accountId: "BANK", assetClass: "debt", currency: "INR", incomeMode: "accumulating",
    fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" }, cashAccountId: "BANK", cashLinkFrom: "2024-01-01", archived: true,
  });
  await store.saveHoldingEvent({ id: "o1", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 100000 });
  // The sale as an older copy left it: no mark, no entry, no cashElsewhere.
  await store.saveHoldingEvent({ id: "s1", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116640 });
  await store.markFdSale("FD", "s1", true);
  const s1 = store.getState().holdingEvents.find((e) => e.id === "s1")!;
  eq(`${s1.closes}|${s1.cashElsewhere}|${s1.amount}`, "true|true|116640", "marked, with the money on record elsewhere");
  const stored = ((await store.exportDocument()).data.holdingEvents ?? []).find((e) => e.id === "s1");
  eq(`${stored?.closes}|${stored?.cashElsewhere}`, "true|true", "and stored that way");
}

section("[store] mergeCategories: re-points transactions, re-parents subcategories, deletes the source");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "p1" });
  await store.saveCategory({ id: "food", name: "Food" }); // source: top-level, has a child
  await store.saveCategory({ id: "snacks", name: "Snacks", parentId: "food" });
  await store.saveCategory({ id: "grocery", name: "Grocery" }); // target: top-level
  const tx = (id: string, categoryId: string): Promise<void> =>
    store.saveTransaction({
      id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 5, currency: "USD", categoryId, updatedAt: "",
    });
  await tx("t1", "food");
  await tx("t2", "food");
  await tx("t3", "snacks"); // on the CHILD — must not move (child survives, re-parented)
  await store.mergeCategories("food", "grocery");
  const cats = store.getState().categories;
  const txns = store.getState().transactions;
  ok(!cats.some((c) => c.id === "food"), "source category deleted");
  eq(cats.find((c) => c.id === "snacks")?.parentId, "grocery", "source's subcategory re-parented under target");
  eq(txns.find((t) => t.id === "t1")?.categoryId, "grocery", "source txn re-pointed to target");
  eq(txns.find((t) => t.id === "t2")?.categoryId, "grocery", "source txn re-pointed to target");
  eq(txns.find((t) => t.id === "t3")?.categoryId, "snacks", "child's txn left unchanged");
}

section("[store] mergeCategories guards are atomic (self, missing, into-own-subcategory, subcats→non-top target)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveCategory({ id: "a", name: "A" });
  await store.saveCategory({ id: "asub", name: "A-sub", parentId: "a" });
  await store.saveCategory({ id: "b", name: "B" });
  await store.saveCategory({ id: "bsub", name: "B-sub", parentId: "b" });
  await rejects(() => store.mergeCategories("a", "a"), "merge into itself throws");
  await rejects(() => store.mergeCategories("a", "nope"), "merge into a missing target throws");
  await rejects(() => store.mergeCategories("nope", "b"), "merge from a missing source throws");
  await rejects(() => store.mergeCategories("a", "asub"), "merge a parent into its own subcategory throws");
  // 'a' has a subcategory, so a non-top-level target ('bsub') would nest 3 levels → block.
  await rejects(() => store.mergeCategories("a", "bsub"), "merge (source has subcats) into a subcategory target throws");
  eq(store.getState().categories.length, 4, "no category added/removed by failed merges");
  eq(store.getState().categories.find((c) => c.id === "asub")?.parentId, "a", "asub still under 'a' (atomic — no partial write)");
}

section("[store] pointing sync at another folder starts the sync record again, in the same write");
{
  // The record (how far this device has read its folder) is about ONE folder. Carried over to
  // another, it makes that folder's files look already read, and the device publishes over them.
  const db = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(db);
  const stored = async () => (await createPortfolioStore(db)).getState().settings; // what a reload would find
  await store.saveSettings({ drive: { clientId: "c1", apiKey: "k1" } });
  await store.savePerson({ id: "p1", name: "Asha" });
  eq(store.getState().settings.lastSyncedVersion, 0, "(a device that has never synced has read nothing)");

  await store.pointSyncAt({ folder: { id: "F1", name: "Family" }, account: { id: "id-b", email: "b@example.com" } });
  const first = await stored();
  eq(first.drive?.folderId, "F1", "the first folder is recorded");
  eq(first.drive?.account?.email, "b@example.com", "…with the account");
  ok(first.drive?.clientId === "c1" && first.drive.apiKey === "k1", "…next to the Drive settings already there");
  ok(store.getState().dirty, "a device with data still has it to publish");

  // Synced with F1 for a while.
  const v = store.getState().version;
  await store.markSynced(v, ["fileA@3"], await stay(store));
  await store.applyDocument({ ...emptyDoc(v + 5), data: { ...emptyDoc(0).data, people: [{ id: "p1", name: "Asha" }] } }, { seenSnapshotKey: `peer@${v + 5}`, stay: await stay(store) });
  const synced = await stored();
  ok(synced.lastSyncedVersion === v + 5 && (synced.seenSnapshots ?? []).length > 0 && !store.getState().dirty, "(synced: a watermark, files recorded as read, nothing waiting)");

  await store.pointSyncAt({ folder: { id: "F1", name: "Family (renamed)" } });
  ok((await stored()).lastSyncedVersion === v + 5 && (await stored()).drive?.folderName === "Family (renamed)", "picking the SAME folder again keeps the record");
  await store.pointSyncAt({ account: { id: "id-a", email: "a@example.com" } });
  ok((await stored()).lastSyncedVersion === v + 5 && (await stored()).drive?.account?.id === "id-a" && (await stored()).drive?.folderId === "F1", "a change of account alone keeps it too");
  ok(!store.getState().dirty, "…and neither makes the device publish again");

  const before = store.getState().version;
  await store.pointSyncAt({ folder: { id: "F2", name: "New home" } });
  const moved = await stored();
  eq(moved.drive?.folderId, "F2", "a different folder is recorded");
  eq(moved.lastSyncedVersion, 0, "…and nothing in it counts as read");
  eq((moved.seenSnapshots ?? []).length, 0, "…no file either");
  // The version moves up by exactly one and is recorded as where this stay began: whatever the
  // device writes to F2 is at or above it, and everything it wrote to F1 is below.
  eq(store.getState().version, before + 1, "the data's version moves up by one");
  eq(moved.localVersion, before + 1, "…in storage as in memory");
  eq(moved.joinedAtVersion, before + 1, "…and that is recorded as the version the device joined the folder at");
  ok(store.getState().dirty, "the device has everything to publish again");
  eq((await store.persistedSyncState()).folderId, "F2", "the stored record says which folder it is about");
  eq((await store.persistedSyncState()).joinedAtVersion, before + 1, "…and since which version");

  // Back to F1: a later stay, so a later starting point than anything written on the first one.
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  eq((await stored()).joinedAtVersion, before + 2, "coming back to a folder starts a new stay there");
  ok((await stored()).lastSyncedVersion === 0 && ((await stored()).seenSnapshots ?? []).length === 0, "…with nothing counted as read");

  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  eq((await fresh.persistedSyncState()).joinedAtVersion, 0, "(a device that has never been pointed anywhere has no starting point)");
  await fresh.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  ok(!fresh.getState().dirty && fresh.getState().version === 0, "an empty device pointed at its first folder has nothing to publish");
  eq((await fresh.persistedSyncState()).joinedAtVersion, 1, "…and whatever it writes later counts from its first version");
}

section("[store] a change of folder or account is refused when the device no longer syncs with what it was decided against");
{
  // Tabs share the stored row, not memory. A decision made in one tab (this account may sync
  // here; move from this folder to that one) is about what that tab saw; if another tab has
  // changed it since, carrying the decision out would apply it to something nobody looked at.
  const db = createMemoryStorage(SCHEMA);
  const tabA = await createPortfolioStore(db);
  await tabA.savePerson({ id: "p1", name: "Asha" });
  const b = { id: "id-b", email: "b@example.com" };
  const a = { id: "id-a", email: "a@example.com" };
  await tabA.pointSyncAt({ folder: { id: "F1", name: "Family" }, account: b });
  await tabA.markSynced(tabA.getState().version, ["x@1"], await stay(tabA));
  const tabB = await createPortfolioStore(db); // sees b + F1, and goes on seeing it
  const row = async () => {
    const s = (await createPortfolioStore(db)).getState().settings;
    return `${s.drive?.account?.id}+${s.drive?.folderId}:${s.lastSyncedVersion}:${s.joinedAtVersion}`;
  };
  const refused = async (label: string, write: () => Promise<unknown>): Promise<void> => {
    const was = await row();
    const e = await write().then(() => null, (err: unknown) => err);
    ok(e instanceof SyncTargetChangedError, `${label}: refused`);
    eq(await row(), was, `${label}: nothing written`);
  };

  // Decided against what is stored: goes through.
  await tabB.pointSyncAt({ account: { id: "id-b", email: "b.new@example.com" } }, { folderId: "F1", accountId: "id-b" });
  eq((await createPortfolioStore(db)).getState().settings.drive?.account?.email, "b.new@example.com", "a write decided against what is stored goes through");

  // Tab A switches the device to account a.
  await tabA.pointSyncAt({ account: a }, { folderId: "F1", accountId: "id-b" });
  await refused("remembering b again, decided when b was the account", () => tabB.pointSyncAt({ account: b }, { folderId: "F1", accountId: "id-b" }));
  await refused("a first account, decided when none was remembered", () => tabB.pointSyncAt({ account: b }, { folderId: "F1", accountId: undefined }));
  await refused("a move decided against another folder", () => tabB.pointSyncAt({ folder: { id: "F9", name: "Nine" } }, { folderId: "F0", accountId: "id-a" }));
  await refused("a move decided when no folder was connected", () => tabB.pointSyncAt({ folder: { id: "F9", name: "Nine" } }, { folderId: undefined, accountId: "id-a" }));

  // "Is this another folder?" is asked of the stored row too, not of the tab's memory.
  await tabA.pointSyncAt({ folder: { id: "F2", name: "New home" } });
  const inF2 = await row();
  eq(tabB.getState().settings.drive?.folderId, "F1", "(tab B still remembers F1)");
  await tabB.pointSyncAt({ folder: { id: "F2", name: "New home" } });
  eq(await row(), inF2, "naming the folder the device already syncs with starts nothing again, whatever the tab remembered");
  await tabA.markSynced(tabA.getState().version, ["y@2"], await stay(tabA));
  const tabC = await createPortfolioStore(db); // remembers F2
  await tabA.pointSyncAt({ folder: { id: "F3", name: "Third" } });
  await tabC.pointSyncAt({ folder: { id: "F2", name: "New home" } });
  const back = (await createPortfolioStore(db)).getState().settings;
  ok(back.drive?.folderId === "F2" && back.lastSyncedVersion === 0, "naming a folder the device has left is a move, even from a tab that remembers still being there");
}

section("[store] a tab that hasn't heard of a folder change can't record the old folder's sync against the new one");
{
  const db = createMemoryStorage(SCHEMA);
  const tabA = await createPortfolioStore(db);
  await tabA.savePerson({ id: "p1", name: "Asha" });
  await tabA.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const inF1 = await stay(tabA);
  await tabA.markSynced(tabA.getState().version, [], inF1);
  const tabB = await createPortfolioStore(db); // opened while the device syncs with F1
  await tabA.pointSyncAt({ folder: { id: "F2", name: "New home" } });
  const record = async () => {
    const r = await tabA.persistedSyncState();
    return `${r.folderId}:${r.lastSyncedVersion}:${r.seenSnapshots.join()}`;
  };
  const reset = await record();
  eq(reset, "F2:0:", "(tab A pointed the device at F2: the record starts again)");
  const refused = async (label: string, write: () => Promise<unknown>): Promise<void> => {
    const e = await write().then(() => null, (err: unknown) => err);
    ok(e instanceof SyncTargetChangedError, `${label}: refused`);
    eq(await record(), reset, `${label}: and the record for the new folder is untouched`);
  };
  // Tab B finishes what it had started against F1.
  await refused("marking a push to the old folder as synced", () => tabB.markSynced(99, ["old@99"], inF1));
  await refused("loading a snapshot from the old folder", () => tabB.applyDocument(emptyDoc(99), { seenSnapshotKey: "old@99", stay: inF1 }));
  await refused("merging a snapshot from the old folder", () => tabB.applyDocument(emptyDoc(99), { dirty: true, seenRemoteVersion: 99, seenSnapshotKey: "old@99", stay: inF1 }));
  await refused("a new baseline for the old folder", () => tabB.bumpVersionAbove(99, ["old@99"], inF1));
  // A push that has not uploaded yet stops before it does: the document it would publish is what
  // the device holds NOW, which may be the new folder's rows.
  const versionWas = (await tabA.persistedSyncState()).localVersion;
  await refused("lifting the version above the old folder's files", () => tabB.reconcileVersion(99, inF1));
  eq((await tabA.persistedSyncState()).localVersion, versionWas, "…the version included");
  await refused("exporting the data to publish it to the old folder", () => tabB.exportForPublish(inF1));
  eq((await createPortfolioStore(db)).getState().people.length, 1, "none of them replaced the data either");
  ok(/changed in another tab/.test(new SyncTargetChangedError().message), "the refusal reads as a sentence to show");

  // The same writes for the folder the device does sync with go through, from either tab.
  await tabB.markSynced(tabA.getState().version, [], await stay(tabA));
  eq((await tabA.persistedSyncState()).lastSyncedVersion, tabA.getState().version, "a push to the current folder is recorded");
  // A backup restore comes from no folder, and is never refused on these grounds.
  await tabB.applyDocument({ ...emptyDoc(1), data: { ...emptyDoc(0).data, people: [{ id: "p9", name: "Restored" }] } }, { dirty: true });
  eq((await createPortfolioStore(db)).getState().people[0]?.id, "p9", "a backup restore names no folder and still applies");

  // Catching up: a tab takes what is stored into its own memory, the version and whether there
  // is anything to publish included.
  const latest = await createPortfolioStore(db); // the restore above moved the version on
  await latest.markSynced(latest.getState().version, [], await stay(latest));
  const tabC = await createPortfolioStore(db);
  const settled = tabC.getState().version;
  ok(!tabC.getState().dirty, "(a tab opened on a settled device has nothing to publish)");
  await tabA.pointSyncAt({ folder: { id: "F3", name: "Third" } });
  eq(tabC.getState().settings.drive?.folderId, "F2", "(a tab's memory doesn't follow another tab's change by itself)");
  ok(!tabC.getState().dirty && tabC.getState().version === settled, "(…nor does its version, or its idea of what is waiting)");
  await tabC.adoptStored();
  eq(tabC.getState().settings.drive?.folderId, "F3", "after catching up it has the new folder");
  eq(tabC.getState().version, settled + 1, "…and the version the device is at");
  ok(tabC.getState().dirty, "…and knows the device has everything to publish to it");
}

section("[store] a stay is a folder AND a number: two folders can share the number");
{
  // A device with no data yet stays at version 0 through every move, so its stays are all numbered
  // alike. Work begun in one folder is still not work for the next.
  const tab = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await tab.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const inF1 = await stay(tab);
  await tab.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  const inF2 = await stay(tab);
  ok(inF1.folderId !== inF2.folderId && inF1.joinedAt === inF2.joinedAt, "(an empty device: another folder, the same number)");
  const e = await tab.markSynced(5, [], inF1).then(() => null, (err: unknown) => err);
  ok(e instanceof SyncTargetChangedError, "a push begun in the first folder is not recorded against the second");
  eq((await tab.persistedSyncState()).lastSyncedVersion, 0, "…whose record is untouched");
}

section("[store] work begun in a folder can't be finished there once the device has been away and come back");
{
  // Away and back is another stay: the record started again, and the data may be the other
  // folder's by now. Judged by the folder id alone, a tab that slept through both moves could
  // record its old push as "synced" (and every unread file in the folder would look read), or
  // publish what the device holds now into the file it wrote there before.
  const db = createMemoryStorage(SCHEMA);
  const tabA = await createPortfolioStore(db);
  await tabA.savePerson({ id: "p1", name: "Asha" });
  await tabA.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const first = await stay(tabA);
  await tabA.markSynced(tabA.getState().version, [], first);
  const tabB = await createPortfolioStore(db); // begins its work on the first stay
  await tabA.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  await tabA.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const second = await stay(tabA);
  ok(second.folderId === first.folderId && second.joinedAt > first.joinedAt, "(the same folder, a later stay)");
  const record = async () => {
    const r = await tabA.persistedSyncState();
    return `${r.folderId}@${r.joinedAtVersion}:${r.localVersion}:${r.lastSyncedVersion}:${r.seenSnapshots.join()}`;
  };
  const back = await record();
  const refused = async (label: string, work: () => Promise<unknown>): Promise<void> => {
    const e = await work().then(() => null, (err: unknown) => err);
    ok(e instanceof SyncTargetChangedError, `${label}: refused`);
    eq(await record(), back, `${label}: and the record of the new stay is untouched`);
  };
  await refused("marking a push from the first stay as synced", () => tabB.markSynced(99, ["old@99"], first));
  await refused("loading a snapshot read on the first stay", () => tabB.applyDocument(emptyDoc(99), { seenSnapshotKey: "old@99", stay: first }));
  await refused("a new baseline worked out on the first stay", () => tabB.bumpVersionAbove(99, ["old@99"], first));
  await refused("lifting the version for a push begun on the first stay", () => tabB.reconcileVersion(99, first));
  await refused("exporting the data for a push begun on the first stay", () => tabB.exportForPublish(first));
  eq((await createPortfolioStore(db)).getState().people.length, 1, "the data is as it was");

  // The stay the device is on now: the same work goes through, from a tab that never heard of it.
  const doc = await tabB.exportForPublish(second);
  eq((doc.data.people ?? []).length, 1, "a push for the stay the device is on gets its document");
  eq(doc.incorporated?.watermark, 0, "…which says nothing in the folder has been read on this stay");
  await tabB.reconcileVersion(40, second);
  eq((await tabA.persistedSyncState()).localVersion, 41, "…and may lift the version above the folder's files");
  await tabB.markSynced(41, [], second);
  eq((await tabA.persistedSyncState()).lastSyncedVersion, 41, "…and record its push");
  // Work that names no folder (a backup, a look at the data) is never refused on these grounds.
  eq((await tabB.exportForPublish()).version, 41, "an export that is for no folder is given as before");
}

section("[store] BUG-74: a restore is refused when the data changed while its list was open");
{
  // A device with an account and two expenses. The backup holds only "keep" and an older amount.
  const setUp = async (adapter = createMemoryStorage(SCHEMA)): Promise<PortfolioStore> => {
    const s = await createPortfolioStore(adapter);
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount({ id: "A1", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000 });
    for (const [id, amount] of [["keep", 100], ["gone", 200]] as const) {
      await s.saveTransaction({ id, date: "2026-03-01", type: "expense", accountId: "A1", personId: "p1", amount, currency: "INR", updatedAt: "" });
    }
    return s;
  };
  const backupOf = async (s: PortfolioStore): Promise<SnapshotDoc> => {
    const now = await s.exportDocument();
    const keep = now.data.transactions.filter((t) => t.id === "keep").map((t) => ({ ...t, amount: 90 }));
    return { ...now, data: { ...now.data, transactions: keep } };
  };
  const amounts = (s: PortfolioStore): string => s.getState().transactions.map((t) => `${t.id}:${t.amount}`).sort().join(",");

  // Nothing changes while the list is open: the restore goes through, as before.
  let store = await setUp();
  let review = await reviewRestore(store, await backupOf(store));
  eq(`${review.diff.summary.removed}|${review.diff.summary.modified}`, "1|1", "(the list: 'gone' removed, 'keep' back to 90)");
  await review.restore();
  eq(amounts(store), "keep:90", "nothing changed meanwhile: restored");
  eq((await store.exportWithFingerprint()).deletions.map((d) => d.id).join(","), "gone", "…and what it removed is remembered as deleted (BUG-04), as before");
  eq(store.getState().dirty, true, "…and left to be published");

  // An edit in this tab while the list is open: refused, and nothing is written.
  const own = createMemoryStorage(SCHEMA);
  const storedSettings = async (): Promise<string> => JSON.stringify(await own.collection(Collections.settings).getAll());
  store = await setUp(own);
  review = await reviewRestore(store, await backupOf(store));
  await store.saveTransaction({ id: "new", date: "2026-03-02", type: "expense", accountId: "A1", personId: "p1", amount: 55, currency: "INR", updatedAt: "" });
  const before = { amounts: amounts(store), version: store.getState().version, deletions: (await store.exportWithFingerprint()).deletions.length, row: await storedSettings() };
  let refused = "";
  await review.restore().catch((e: unknown) => (refused = String(e)));
  ok(refused.includes("changed while you were reviewing this backup, so nothing was restored"), "an edit made while the list was open: the restore is refused, and says why");
  eq(amounts(store), before.amounts, "…the edit (never listed) is still there, and nothing was restored");
  eq(`${store.getState().version}|${(await store.exportWithFingerprint()).deletions.length}`, `${before.version}|${before.deletions}`, "…and no version or deletion was recorded");
  eq(await storedSettings(), before.row, "…and the settings as stored are untouched");
  let adopted = false;
  const withVault = await reviewRestore(store, await backupOf(store), async () => {
    adopted = true;
  });
  await store.deleteTransaction("new");
  await withVault.restore().catch(() => undefined);
  eq(adopted, false, "a refused restore doesn't switch to the backup's vault either");

  // An edit in ANOTHER tab (same database, its own copy in memory): refused too.
  const adapter = createMemoryStorage(SCHEMA);
  const tabA = await setUp(adapter);
  const tabB = await createPortfolioStore(adapter);
  review = await reviewRestore(tabA, await backupOf(tabA));
  await tabB.saveTransaction({ id: "from-b", date: "2026-03-02", type: "income", accountId: "A1", personId: "p1", amount: 5000, currency: "INR", updatedAt: "" });
  refused = "";
  await review.restore().catch((e: unknown) => (refused = String(e)));
  ok(refused.includes("nothing was restored"), "an edit in another tab: refused");
  const reread = await createPortfolioStore(adapter);
  eq(reread.getState().transactions.some((t) => t.id === "from-b"), true, "…and the other tab's income is still stored");

  // What isn't a change to the data doesn't refuse it: settings, rates, and a push finishing.
  store = await setUp();
  review = await reviewRestore(store, await backupOf(store));
  await store.saveSettings({ displayCurrency: "USD" });
  await store.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 83 } });
  await store.markSynced(store.getState().version);
  await review.restore();
  eq(`${amounts(store)}|${store.getState().settings.displayCurrency}`, "keep:90|USD", "a settings change, a rate refresh and a finished push meanwhile: restored, and the setting kept");
}


section("[store] another tab's write is picked up when this tab is looked at again (reloadIfChangedElsewhere)");
{
  // Two tabs: two stores over one database.
  const db = createMemoryStorage(SCHEMA);
  const tabA = await createPortfolioStore(db);
  const tabB = await createPortfolioStore(db);
  const txOf = (id: string): Transaction => ({ id, date: "2026-06-01", type: "expense", accountId: "A1", personId: "p1", amount: 10, currency: "INR", updatedAt: "" });
  const ids = (st: PortfolioStore): string => st.getState().transactions.map((t) => t.id).sort().join(",");
  eq(await tabA.reloadIfChangedElsewhere(), false, "nothing written anywhere: nothing to reload");
  await tabA.saveTransaction(txOf("a-1"));
  eq(await tabA.reloadIfChangedElsewhere(), false, "this tab's own write is already in its memory: no reload");
  await tabB.saveTransaction(txOf("b-1"));
  eq(ids(tabA), "a-1", "(tab A still shows what it loaded)");
  const before = tabA.getState();
  eq(await tabA.reloadIfChangedElsewhere(), true, "tab B's write is found");
  eq(ids(tabA), "a-1,b-1", "and tab A shows both");
  ok(tabA.getState() !== before, "(its memory was replaced from the database)");
  eq(tabA.getState().settings.dataSeq, tabB.getState().settings.dataSeq, "with the stored write counter");
  eq(tabA.getState().dirty, true, "and still counts the unsent changes as unsent");
  // A sync recorded in another tab moves only the synced mark: the tab picks that up too, or it
  // keeps showing changes as unsent that are already sent.
  await tabB.reloadIfChangedElsewhere();
  await tabB.markSynced(tabB.getState().version);
  eq(await tabA.reloadIfChangedElsewhere(), true, "a sync recorded in tab B is found");
  eq(tabA.getState().dirty, false, "and tab A no longer counts those changes as unsent");
  eq(await tabA.reloadIfChangedElsewhere(), false, "(and once caught up, nothing more to reload)");
  // A sync in another tab can move only the local version (the version catch-up after another
  // device's newer upload), with no data written: the tab picks that up too, or it shows the
  // data as sent when it isn't.
  await tabB.reloadIfChangedElsewhere();
  await tabB.reconcileVersion(tabB.getState().version + 40);
  eq(tabA.getState().dirty, false, "(tab A still shows nothing unsent)");
  eq(await tabA.reloadIfChangedElsewhere(), true, "a version catch-up recorded in tab B is found");
  eq(tabA.getState().version, tabB.getState().version, "tab A now holds the caught-up version");
  eq(tabA.getState().dirty, true, "and counts it as unsent, as tab B does");

  // The sync marks alone (another tab's upload): taken from the stored row, no reload.
  await tabB.reloadIfChangedElsewhere();
  await tabB.saveTransaction(txOf("b-2"));
  await tabA.reloadIfChangedElsewhere();
  const loaded = tabA.getState().transactions;
  await tabB.markSynced(tabB.getState().version);
  eq(await tabA.reloadIfChangedElsewhere(), true, "an upload recorded in tab B changes tab A's sync state");
  ok(tabA.getState().transactions === loaded, "without loading the data again: nothing in it changed");
  eq(tabA.getState().dirty, false, "(nothing counts as unsent)");

  // This tab's own settings writes copy the stored counters into its memory without loading the
  // data they count. They must not hide another tab's write.
  const absorbed: Array<[string, (t: PortfolioStore) => Promise<void>]> = [
    ["the hourly exchange-rate refresh", (t) => t.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 83 } })],
    ["a settings change", (t) => t.saveSettings({ displayCurrency: "INR" })],
    ["an exchange-rate override", (t) => t.setFxOverride("INR", 80)],
    ["an upload of its own", async (t) => void (await t.markSynced(t.getState().version))],
  ];
  let n = 0;
  for (const [what, write] of absorbed) {
    const id = `b-abs-${++n}`;
    await tabB.reloadIfChangedElsewhere();
    await tabB.saveTransaction(txOf(id));
    await write(tabA);
    eq(await tabA.reloadIfChangedElsewhere(), true, `after ${what} in tab A, tab B's write is still found`);
    ok(tabA.getState().transactions.some((t) => t.id === id), `(and shown: ${what})`);
  }
  // An edit of this tab's own after another tab's write: both are there once it reloads.
  await tabB.saveTransaction(txOf("b-3"));
  await tabA.saveTransaction(txOf("a-2"));
  ok(!tabA.getState().transactions.some((t) => t.id === "b-3"), "(tab A's own edit doesn't load tab B's)");
  eq(await tabA.reloadIfChangedElsewhere(), true, "tab B's write is still found after tab A's own edit");
  ok(["a-2", "b-3"].every((id) => tabA.getState().transactions.some((t) => t.id === id)), "and tab A then shows both");
  eq(await tabA.reloadIfChangedElsewhere(), false, "(and is caught up)");
  // Its own edits alone never make it reload.
  await tabA.saveTransaction(txOf("a-3"));
  await tabA.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 84 } });
  eq(await tabA.reloadIfChangedElsewhere(), false, "a tab's own edits and settings writes need no reload");

  // An upload of data another tab wrote is recorded as sent in this tab too, even though this
  // tab's memory is behind: it used to stay "unsent" and upload the same data again and again.
  await tabB.reloadIfChangedElsewhere();
  await tabA.saveTransaction(txOf("a-4"));
  await tabB.saveTransaction(txOf("b-4"));
  ok(tabA.getState().version < tabB.getState().version, "(tab A's memory is a version behind what is stored)");
  const stored = await tabA.versionFingerprint();
  await tabA.markSynced(Math.max(stored.localVersion, stored.lastSyncedVersion));
  eq(tabA.getState().dirty, false, "after an upload of everything stored, tab A counts nothing as unsent");
  eq(tabA.getState().version, tabB.getState().version, "and holds the version it sent");

  // The page asks when the tab comes back into view or gets focus, and stops asking when it closes.
  const provider = readFileSync(new URL("../src/features/portfolio/state/PortfolioProvider.tsx", import.meta.url), "utf8");
  ok(/addEventListener\("visibilitychange", lookedAtAgain\)/.test(provider) && /addEventListener\("focus", lookedAtAgain\)/.test(provider), "the app asks when the tab is shown again or focused");
  ok(/removeEventListener\("visibilitychange", lookedAtAgain\)/.test(provider) && /removeEventListener\("focus", lookedAtAgain\)/.test(provider) && /stopLooking\?\.\(\)/.test(provider), "and stops asking when the app closes");
  // What that does: tests/changed-meanwhile.test.ts, "the sync status of a tab that loaded another one's merge".
  ok(/void sync\.lookedAtAgain\(\)/.test(provider), "after a reload it checks again whether a merge can be undone, and recounts what is waiting");
}

section("[store] a payout the app counts at maturity is never stored");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 5000, openingBalanceDate: "2020-01-01" });
  // Matured in 2020 and paid 1,000 into the broker, with nothing recorded for it.
  await store.saveHolding({
    id: "TB",
    name: "Bill",
    personId: "p1",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    maturityDate: "2020-06-01",
    cashAccountId: "BRK",
    cashLinkFrom: "2020-01-01",
    autoPayout: { amount: 1000 },
  });
  let refused = "";
  try {
    await store.saveHoldingEvent({ id: "auto-payout:TB", holdingId: "TB", date: "2020-06-01", type: "sell", amount: 1000, closes: true });
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  ok(refused.includes("can't be saved"), "saving the read-time sale is refused");
  eq(store.getState().holdingEvents.length, 0, "and nothing is stored");
  // Its payout still moves the broker, so deleting the holding asks first.
  let asked = "";
  try {
    await store.deleteHolding("TB");
  } catch (e) {
    asked = e instanceof Error ? e.message : String(e);
  }
  ok(asked.includes("Confirm the delete"), "deleting it asks first: the broker would lose the 1,000");
  await store.deleteHolding("TB", { cashChange: true });
  eq(store.getState().holdings.length, 0, "confirmed, it goes");
}

section("[store] settling a deposit: the ids are the deposit's own, unless one can't be used (BUG-130)");
{
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  const fd = (id: string) => ({ id, name: id, personId: "p1", accountId: "BANK", assetClass: "debt" as const, currency: "INR", incomeMode: "accumulating" as const, fd: { ratePct: 7, compounding: "quarterly" as const, maturityDate: "2026-01-01" } });
  const pays = { mode: "withdraw", date: "2026-01-01", accountId: "BANK", amount: 108000, rate: 1 } as const;
  const sales = (s: PortfolioStore, id: string): string => s.getState().holdingEvents.filter((e) => e.holdingId === id && e.type === "sell").map((e) => `${e.id}>${e.txnId}`).join(",");
  await store.saveAccount({ id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1" });
  for (const id of ["A", "B", "C", "D", "E"]) await store.saveHolding(fd(id));

  // A second tab of the app, opened before the payout was recorded in the first.
  const tab2 = await createPortfolioStore(adapter);
  await store.settleFd("A", pays);
  eq(sales(store, "A"), "settled-A>payout-A", "a sale and an entry named after the deposit");
  await rejects(() => tab2.settleFd("A", { ...pays, amount: 1 }), "a second tab that still shows the deposit as running is refused");
  eq(`${sales(tab2, "A")}|${tab2.getState().transactions.map((t) => t.amount).join(",")}`, "settled-A>payout-A|108000", "…shows what is stored then, and wrote nothing over it");
  await tab2.settleFd("B", pays);
  await store.settleFd("C", pays);
  eq(`${sales(store, "B")} ${sales(store, "C")}`, "settled-B>payout-B settled-C>payout-C", "another deposit is settled, in either tab, with what the other wrote in between");

  // A merge took the deposit back to running and left its payout.
  await store.saveHolding(fd("A"));
  await store.settleFd("A", { ...pays, amount: 109000 });
  const both = store.getState().holdingEvents.filter((e) => e.holdingId === "A" && e.type === "sell");
  eq(`${both.length}|${new Set(both.map((e) => e.id)).size}|${both.map((e) => e.amount).sort().join(",")}|${store.getState().transactions.filter((t) => t.id === "payout-A")[0]?.amount}`, "2|2|108000,109000|108000", "the ids are taken: the new records get others, and nothing is written over");

  // Another device deleted this deposit's payout at a time that this device's clock hasn't reached.
  const ahead = new Date(Date.now() + 3_600_000).toISOString();
  const doc = await store.exportDocument();
  await store.applyDocument({ ...doc, version: doc.version + 1 }, { dirty: false, learnDeletions: [{ collection: "transactions", id: "payout-D", at: ahead }, { collection: "transactions", id: "payout-E", at: "2026-01-01T00:00:00.000Z" }] });
  await store.settleFd("D", pays);
  await store.settleFd("E", pays);
  ok(/^settled-D>(?!payout-D)/.test(sales(store, "D")), "deleted ahead of this device's clock: the entry gets another id, or it would read as the deleted one");
  eq(sales(store, "E"), "settled-E>payout-E", "deleted before: the same id again");
  eq((store.getState().settings.deletions ?? []).map((d) => d.id).join(","), "payout-D", "…which is taken out of the list of what was deleted");
}

section("[store] BUG-136: rates saved while the device's date was ahead wait for their day");
{
  const today = todayIso();
  const day = (n: number): string => addDaysIso(today, n);
  const row = (n: number, INR: number) => ({ id: `fx-${day(n)}`, date: day(n), base: "USD", rates: { USD: 1, INR } });
  const withRows = async (...rows: ReturnType<typeof row>[]) => {
    const db = createMemoryStorage(SCHEMA);
    await db.batch(rows.map((value) => ({ collection: Collections.fxRates, op: "put", value })));
    return { db, store: await createPortfolioStore(db) };
  };
  const rate = (store: PortfolioStore): number => store.getState().fx.rates.INR!;
  /** The rate the screens convert an amount of that day with. */
  const rateOn = (store: PortfolioStore, n: number): string => {
    const { fx, base } = displayFx(store.getState());
    return makeFxAt(store.getState().fxRates, base, fx)(day(n)).rates.INR!.toFixed(2);
  };

  const { db, store } = await withRows(row(-10, 70), row(-1, 80), row(365, 60));
  eq(rate(store), 80, "yesterday's rate counts, not the one dated a year ahead");
  eq([-20, -5, -1, 0, 30, 400].map((n) => rateOn(store, n)).join(), "70.00,70.00,80.00,80.00,80.00,80.00", "each day has the newest rate up to it, and today or later the newest there is");
  await store.setFxOverride("INR", 85);
  eq(`${rate(store)}|${rateOn(store, 0)}|${rateOn(store, -5)}`, "85|85.00|70.00", "a rate the owner typed counts today, as before");
  await store.setFxOverride("INR", null);
  eq(rate(store), 80, "and taken away it is yesterday's again");
  await store.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 90 } });
  eq(`${rate(store)}|${rateOn(store, 0)}|${rateOn(store, -1)}`, "90|90.00|80.00", "today's rates count as soon as they arrive");
  eq((await db.collection<{ id: string }>(Collections.fxRates).getAll()).length, 4, "the later row stays stored");
  eq(rate(await createPortfolioStore(db)), 90, "and still doesn't count after the app is opened again");

  // First opened with the date ahead, or a date far back (an empty battery) without a connection:
  // all there is lies ahead, and the newest counts, as it always did.
  const first = (await withRows(row(400, 60), row(365, 50))).store;
  eq(`${rate(first)}|${rateOn(first, 0)}`, "60|60.00", "only rows from after today: the newest");
  await first.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 90 } });
  eq(`${rate(first)}|${rateOn(first, -5)}`, "90|90.00", "until today's arrive");
  // Flown west past midnight: this morning's rates are of a day that hasn't come here yet.
  const west = (await withRows(row(-90, 70), row(1, 80))).store;
  eq(rate(west), 80, "tomorrow's rates count while there are none of today");
  await west.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 90 } });
  eq(rate(west), 90, "until today's arrive");
  eq(rate((await withRows(row(-90, 70), row(0, 90), row(1, 80))).store), 90, "also after the app is opened again");
  eq(rate((await withRows(row(-90, 70), row(2, 80))).store), 70, "a row two days ahead is of no time zone");
  eq((await withRows()).store.getState().fxRates.length, 0, "no rows: none");
  eq(rate((await withRows(row(0, 77))).store), 77, "a row dated today counts");
}

section("[store] BUG-136: with a wrong date, rates that came by themselves change nothing stored");
{
  const RealDate = Date;
  let now = 0;
  /** The device's clock from here on, in its own time. */
  const clock = (iso: string): number => (now = new RealDate(iso).getTime());
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) {
      super(...((a.length > 0 ? a : [now]) as [number]));
    }
    static now(): number {
      return now;
    }
  } as DateConstructor;
  const row = (date: string, INR: number) => ({ id: `fx-${date}`, date, base: "USD", rates: { USD: 1, INR } });
  const withRows = async (...rows: ReturnType<typeof row>[]) => {
    const db = createMemoryStorage(SCHEMA);
    await db.batch(rows.map((value) => ({ collection: Collections.fxRates, op: "put", value })));
    return { db, store: await createPortfolioStore(db) };
  };
  type Db = Awaited<ReturnType<typeof withRows>>["db"];
  const stored = async (db: Db): Promise<string> =>
    (await db.collection<ReturnType<typeof row>>(Collections.fxRates).getAll()).map((r) => `${r.date.replace("2026-", "")}:${r.rates.INR}`).sort().join(" ");
  /** What 900 rupees of that day are in dollars on the screens. */
  const spent = (store: PortfolioStore, date: string): number => {
    const { fx, base } = displayFx(store.getState());
    return Math.round((900 / makeFxAt(store.getState().fxRates, base, fx)(date).rates.INR!) * 100) / 100;
  };
  const answer = (INR: number, madeAt?: string) => ({ base: "USD", rates: { USD: 1, INR }, ...(madeAt ? { madeAt: Math.floor(RealDate.parse(madeAt) / 1000) } : {}) });
  const unasked = { unasked: true };
  const december = [row("2026-12-05", 80), row("2026-12-10", 90), row("2026-12-15", 100)];
  try {
    // An expense of 900 rupees on 10 December is $10. The date is 5 days behind for a while.
    clock("2026-12-10T10:00:00");
    const { db, store } = await withRows(...december);
    await store.cacheFxRates(answer(120), unasked);
    eq(await stored(db), "12-05:80 12-10:90 12-15:100", "five days behind: the row of that day stays as it was");
    eq(`${store.getState().fx.rates.INR}|${spent(store, "2026-12-05")}`, "120|11.25", "the new rates count on the screen all the same, and the days before keep theirs");
    // The date is put right with the app open, and the person comes back to it.
    clock("2026-12-15T10:05:00");
    eq(await store.reloadIfChangedElsewhere(), true, "the date is another one: the rates are picked again");
    eq(`${store.getState().fx.rates.INR}|${["05", "10", "12", "15"].map((d) => spent(store, `2026-12-${d}`)).join()}`, "100|11.25,10,10,9", "at once and without a connection, each day has its own rate again");
    eq(await store.reloadIfChangedElsewhere(), false, "once");
    await store.cacheFxRates(answer(120), unasked);
    eq(`${await stored(db)}|${spent(store, "2026-12-10")}`, "12-05:80 12-10:90 12-15:120|10", "and today's row is renewed as on any day");

    // The same when nobody comes back to it: the hourly fetch is the first to see the right date.
    clock("2026-12-10T10:00:00");
    const left = await withRows(...december);
    await left.store.cacheFxRates(answer(120), unasked);
    clock("2026-12-15T10:59:00");
    await left.store.cacheFxRates(answer(120), unasked);
    eq(`${await stored(left.db)}|${spent(left.store, "2026-12-10")}`, "12-05:80 12-10:90 12-15:120|10", "the hourly fetch reads the days between again too");
    eq(await left.store.reloadIfChangedElsewhere(), false, "and then there is nothing left to pick");

    // On any other device the days go by without another look at what is stored.
    clock("2026-12-15T10:00:00");
    const usual = await withRows(...december);
    const held = usual.store.getState().fxRates;
    clock("2026-12-16T10:00:00");
    ok(!(await usual.store.reloadIfChangedElsewhere()) && usual.store.getState().fxRates === held, "a night has passed with the app open: nothing is read again");
    await usual.store.cacheFxRates(answer(120), unasked);
    clock("2026-12-17T10:00:00");
    ok(!(await usual.store.reloadIfChangedElsewhere()), "nor after the next one");

    // The person's own tap stores what it fetched, as it always did.
    clock("2026-12-10T10:00:00");
    const tapped = await withRows(...december);
    await tapped.store.cacheFxRates(answer(120));
    eq(await stored(tapped.db), "12-05:80 12-10:120 12-15:100", "Refresh rates: stored for the day the device believes");
    clock("2026-12-15T10:05:00");
    eq(`${await tapped.store.reloadIfChangedElsewhere()}|${tapped.store.getState().fx.rates.INR}`, "true|100", "and when the date is put right, the rates of the days after it count again");

    // Another tab stored the later rows, so this one doesn't have them in memory.
    clock("2026-12-05T10:00:00");
    const tabs = await withRows(december[0]!);
    await tabs.db.batch(december.slice(1).map((value) => ({ collection: Collections.fxRates, op: "put", value })));
    clock("2026-12-10T10:00:00");
    await tabs.store.cacheFxRates(answer(120), unasked);
    eq(await stored(tabs.db), "12-05:80 12-10:90 12-15:100", "stored by another tab: they count as well");

    // A clock a few minutes fast is past midnight before the day is over, and is then set right.
    clock("2026-12-15T23:50:00");
    const fast = await withRows(row("2026-12-14", 90), row("2026-12-15", 100));
    clock("2026-12-16T00:03:00");
    await fast.store.cacheFxRates(answer(120), unasked);
    eq(await stored(fast.db), "12-14:90 12-15:100 12-16:120", "a clock some minutes fast, past midnight: a row for the new day");
    clock("2026-12-15T23:58:30");
    await fast.store.cacheFxRates(answer(130), unasked);
    eq(await stored(fast.db), "12-14:90 12-15:100 12-16:120", "set back over midnight: the row of the day before stays");
    clock("2026-12-16T09:00:00");
    await fast.store.cacheFxRates(answer(140), unasked);
    eq(`${await stored(fast.db)}|${spent(fast.store, "2026-12-15")}|${fast.store.getState().fx.rates.INR}`, "12-14:90 12-15:100 12-16:140|9|140", "and the next morning all is as on any day");

    // The date was a year ahead once and is right again (BUG-136): each day still gets its row.
    clock("2026-12-15T10:00:00");
    const ahead = await withRows(row("2026-12-14", 80), row("2027-12-14", 60));
    await ahead.store.cacheFxRates(answer(90), unasked);
    eq(`${await stored(ahead.db)}|${ahead.store.getState().fx.rates.INR}`, "12-14:80 12-15:90 2027-12-14:60|90", "after a date a year ahead: today's rates are stored and count");
    clock("2026-12-16T10:00:00");
    await ahead.store.cacheFxRates(answer(95), unasked);
    eq(`${await stored(ahead.db)}|${spent(ahead.store, "2026-12-15")}`, "12-14:80 12-15:90 12-16:95 2027-12-14:60|10", "and so are the next day's");

    // A day without a row: the time on the service's answer says which of the two dates is wrong.
    clock("2026-12-12T10:00:00");
    const gap = await withRows(...december);
    await gap.store.cacheFxRates(answer(120, "2026-12-15T00:02:00Z"), unasked);
    eq(await stored(gap.db), "12-05:80 12-10:90 12-15:100", "three days behind on a day without a row: none is added, it would count for the days after it");
    eq(gap.store.getState().fx.rates.INR, 120, "and the new rates count on the screen");
    clock("2026-12-15T10:00:00");
    await gap.store.cacheFxRates(answer(121, "2026-12-15T00:02:00Z"), unasked);
    eq(`${spent(gap.store, "2026-12-12")}|${await stored(gap.db)}`, "10|12-05:80 12-10:90 12-15:121", "once the date is right, the day it believed goes by the rate of the 10th again");
    clock("2026-11-01T10:00:00");
    const early = await withRows(...december);
    await early.store.cacheFxRates(answer(120, "2026-12-15T00:02:00Z"), unasked);
    eq(await stored(early.db), "12-05:80 12-10:90 12-15:100", "behind the first row: none is added, it would count for all the years before it");
    clock("2026-12-15T10:00:00");
    const right = await withRows(row("2026-12-14", 80), row("2027-12-14", 60));
    await right.store.cacheFxRates(answer(90, "2026-12-15T00:02:00"), unasked);
    eq(await stored(right.db), "12-14:80 12-15:90 2027-12-14:60", "the date is right and the later row is the wrong one: stored");
    const alone = await withRows(row("2026-12-14", 80));
    await alone.store.cacheFxRates(answer(90, "2026-12-18T00:02:00Z"), unasked);
    eq(await stored(alone.db), "12-14:80 12-15:90", "no later row: stored, whatever time the service gives, as there is nothing it could change");

    // No row of a later day: used on the 10th, not opened until the 15th, and the date says the 10th.
    clock("2026-12-10T09:00:00");
    const back = await withRows(...december.slice(0, 2));
    await back.store.cacheFxRates(answer(120, "2026-12-15T00:02:00Z"), unasked);
    eq(`${await stored(back.db)}|${back.store.getState().fx.rates.INR}`, "12-05:80 12-10:90|120", "back on the day of the last rates: they stay as they were, and the new ones count on the screen");
    clock("2026-12-15T09:05:00");
    eq(`${await back.store.reloadIfChangedElsewhere()}|${spent(back.store, "2026-12-10")}`, "true|10", "the date is put right with the app open: that day has its own rate again");
    clock("2026-12-10T09:00:00");
    const hourly = await withRows(...december.slice(0, 2));
    await hourly.store.cacheFxRates(answer(120, "2026-12-15T00:02:00Z"), unasked);
    clock("2026-12-15T10:00:00");
    await hourly.store.cacheFxRates(answer(120, "2026-12-15T00:02:00Z"), unasked);
    eq(`${await stored(hourly.db)}|${spent(hourly.store, "2026-12-10")}`, "12-05:80 12-10:90 12-15:120|10", "also when the hourly fetch is the first to see it");

    // The days that the wrong date had rates for have come, and the date is right.
    clock("2026-12-14T10:00:00");
    const came = await withRows(row("2026-12-13", 80), row("2026-12-14", 60), row("2026-12-15", 61));
    await came.store.cacheFxRates(answer(120, "2026-12-14T00:02:00"), unasked);
    eq(await stored(came.db), "12-13:80 12-14:120 12-15:61", "a day that the wrong date had rates for gets its own");
    clock("2026-12-14T11:01:00");
    await came.store.cacheFxRates(answer(121, "2026-12-14T11:01:00"), unasked);
    eq(await stored(came.db), "12-13:80 12-14:121 12-15:61", "and newer ones as on any day, also when they were made this very moment");

    // A date that is always three days behind: the first rates of each day it believes are stored.
    clock("2026-12-11T10:00:00");
    const slow = await withRows(row("2026-12-10", 80));
    for (const [at, INR, madeAt] of [["11T10", 90, "14"], ["11T12", 91, "14"], ["12T10", 92, "15"], ["12T12", 93, "15"]] as const) {
      clock(`2026-12-${at}:00:00`);
      await slow.store.cacheFxRates(answer(INR, `2026-12-${madeAt}T00:02:00Z`), unasked);
    }
    eq(`${await stored(slow.db)}|${slow.store.getState().fx.rates.INR}`, "12-10:80 12-11:90 12-12:92|93", "always three days behind: one row a day, and the newest rates count");

    // A clock that is a minute behind, when the service makes its rates at midnight.
    clock("2026-12-15T23:59:30");
    const minute = await withRows(row("2026-12-15", 100));
    await minute.store.cacheFxRates(answer(120, "2026-12-16T00:00:00"), unasked);
    eq(await stored(minute.db), "12-15:100", "a minute behind, still yesterday: yesterday's rates stay");
    clock("2026-12-16T00:59:31");
    await minute.store.cacheFxRates(answer(120, "2026-12-16T00:00:00"), unasked);
    eq(await stored(minute.db), "12-15:100 12-16:120", "and an hour later today has its row");
  } finally {
    globalThis.Date = RealDate;
  }
}

section("[store] BUG-147: a rate that is missing or can't be right leaves the last known one in use");
{
  const day = (n: number): string => addDaysIso(todayIso(), n);
  type Rates = Record<string, number>;
  const row = (n: number, rates: Rates, base = "USD") => ({ id: `fx-${day(n)}`, date: day(n), base, rates });
  const withRows = async (...rows: ReturnType<typeof row>[]) => {
    const db = createMemoryStorage(SCHEMA);
    await db.batch(rows.map((value) => ({ collection: Collections.fxRates, op: "put", value })));
    return { db, store: await createPortfolioStore(db) };
  };
  type Db = Awaited<ReturnType<typeof withRows>>["db"];
  const usd = (rates: Rates) => ({ base: "USD", rates: { USD: 1, ...rates } });
  const inUse = (store: PortfolioStore, ...codes: string[]): string => codes.map((c) => store.getState().fx.rates[c] ?? "-").join("|");
  /** The rates in the row of a day, by currency. */
  const storedOn = async (db: Db, n: number): Promise<string> => {
    const found = (await db.collection<ReturnType<typeof row>>(Collections.fxRates).getAll()).find((r) => r.date === day(n));
    eq(Object.keys(found!).sort().join(), "base,date,id,rates", "a stored row has the form it always had");
    return Object.entries(found!.rates).map(([code, rate]) => `${code} ${rate}`).sort().join(", ");
  };
  /** What Settings says, with days counted from today. */
  const said = (store: PortfolioStore): string =>
    keptRates(store.getState()).map((k) => `${k.code} ${k.rate} of ${[...Array(500).keys()].map((n) => -n + 1).find((n) => day(n) === k.since)}${k.refused === undefined ? "" : ` not ${k.refused}`}`).join(", ");

  const { db, store } = await withRows(row(-3, { USD: 1, INR: 100, EUR: 0.8 }), row(-1, { USD: 1, INR: 120, EUR: 0.9 }));
  await store.cacheFxRates(usd({ INR: 0.0103, GBP: 0.5 }));
  eq(inUse(store, "INR", "EUR", "GBP"), "120|0.9|0.5", "the last known ones stay, and one that wasn't known before counts at once");
  eq(said(store), "EUR 0.9 of -1, INR 120 of -1 not 0.0103", "said, with the day they are from");
  eq(await storedOn(db, 0), "GBP 0.5, USD 1", "today's row has only what came today");
  const again = await createPortfolioStore(db);
  eq(`${inUse(again, "INR", "EUR", "GBP")} ${said(again)}`, "120|0.9|0.5 EUR 0.9 of -1, INR 120 of -1", "opened again: the same rates, from the same day");
  const at = (s: PortfolioStore, n: number): number => makeFxAt(s.getState().fxRates, "USD", s.getState().fx)(day(n)).rates.INR!;
  eq([-3, -2, -1, 0].map((n) => at(again, n)).join(), "100,100,120,120", "each day has the last one known by then");
  await again.cacheFxRates(usd({ INR: 0.0104, EUR: 0.91, GBP: 0.5 }));
  eq(`${inUse(again, "INR", "EUR")} ${said(again)}`, "120|0.91 INR 120 of -1 not 0.0104", "a good one takes its line away, and a bad one is compared with the one in use, not with the bad one before");

  // The person takes the new one.
  await again.acceptRate("INR", 0.0104);
  eq(`${inUse(again, "INR", "EUR", "GBP")} ${said(again)}`, "0.0104|0.91|0.5 ", "taken: it counts, and there is nothing left to say");
  eq(await storedOn(db, 0), "EUR 0.91, GBP 0.5, INR 0.0104, USD 1", "stored with today's");
  eq(`${inUse(await createPortfolioStore(db), "INR")}|${at(await createPortfolioStore(db), -1)}`, "0.0104|120", "also after the app is opened again, and yesterday keeps its own");
  await again.cacheFxRates(usd({ INR: 0.0105, EUR: 0.91, GBP: 0.5 }));
  eq(`${inUse(again, "INR")} ${said(again)}`, "0.0105 ", "from then on it is the one to compare with");
  await again.cacheFxRates(usd({ INR: 120, EUR: 0.91, GBP: 0.5 }));
  eq(`${inUse(again, "INR")} ${said(again)}`, "0.0105 INR 0.0105 of 0 not 120", "taken by mistake: the next answer can be taken as well");
  await again.acceptRate("INR", 120);
  eq(`${inUse(again, "INR")} ${said(again)}`, "120 ", "and puts it right");
  let bad = "";
  await again.acceptRate("INR", 0).catch((e: unknown) => (bad = (e as Error).message));
  eq(`${bad.length > 0}|${inUse(again, "INR")}`, "true|120", "0 is never taken");

  // Another tab took the new rate meanwhile: this one must not put the old one back.
  const two = await withRows(row(-1, { USD: 1, INR: 120 }));
  const other = await createPortfolioStore(two.db);
  for (const tab of [two.store, other]) await tab.cacheFxRates(usd({ INR: 1.2 }));
  await other.acceptRate("INR", 1.2);
  await two.store.cacheFxRates(usd({ INR: 1.21 }));
  eq(`${inUse(two.store, "INR")} ${said(two.store)}`, "1.21 ", "another tab took it: compared with what is stored");
  // The other tab took it yesterday, after this one had read yesterday's row.
  const late = await withRows(row(-1, { USD: 1, INR: 120 }));
  await late.db.batch([{ collection: Collections.fxRates, op: "put", value: row(-1, { USD: 1, INR: 1.2 }) }]);
  await late.store.cacheFxRates(usd({ INR: 1.21 }));
  eq(`${inUse(late.store, "INR")} ${said(late.store)}`, "1.21 ", "also when that was the day before");
  // Taken in both, in the first one after the second had a newer row of today.
  const both = await withRows(row(-1, { USD: 1, INR: 120, EUR: 0.9 }));
  await both.store.cacheFxRates(usd({ INR: 1.2, EUR: 0.9 }));
  await (await createPortfolioStore(both.db)).cacheFxRates(usd({ INR: 1.2, EUR: 0.95 }));
  await both.store.acceptRate("INR", 1.2);
  eq(await storedOn(both.db, 0), "EUR 0.95, INR 1.2, USD 1", "taking one leaves what another tab stored of the others");

  // The first answer has nothing to compare with, and what was stored may be no rate.
  const first = await withRows();
  await first.store.cacheFxRates(usd({ INR: 0.0103 }));
  eq(`${inUse(first.store, "INR")} ${said(first.store)}`, "0.0103 ", "the very first answer counts as it is");
  await first.store.cacheFxRates(usd({ INR: 80 }));
  eq(said(first.store), "INR 0.0103 of 0 not 80", "when that one was the mistake, the right one can be taken");
  const junk = await withRows(row(-2, { USD: 1, INR: 80 }), row(-1, { USD: 1, INR: 0 }));
  eq(`${inUse(junk.store, "INR")} ${said(junk.store)}`, "80 INR 80 of -2", "a 0 that an older version stored is passed over");
  const zeros = await withRows(row(-3, { USD: 1, INR: 80 }), row(-2, { USD: 1, INR: 0 }), row(-1, { USD: 1 }));
  eq(said(zeros.store), "INR 80 of -3", "also when the walk back meets it");

  // How far off is too far: 3 times, either way.
  const far = async (last: number, next: number): Promise<string> => {
    const one = await withRows(row(-1, { USD: 1, INR: last }));
    await one.store.cacheFxRates(usd({ INR: next }));
    return inUse(one.store, "INR");
  };
  eq([await far(80, 240), await far(80, 241), await far(240, 80), await far(240, 79)].join(), "240,80,80,240", "3 times is believed, more isn't, up or down");

  const mixed = { base: "USD", rates: {}, keptFrom: { INR: "2026-12-05", EUR: "2026-12-07" } };
  eq([["INR", "EUR"], ["USD", "EUR"], ["USD", "GBP"]].map((c) => rateDay({ date: "2026-12-10" }, mixed, ...c)!.date.slice(8)).join(), "05,07,10", "a rate between two currencies is as old as the older of the two");

  // More than one answer in a day, and days without one.
  const same = await withRows();
  await same.store.cacheFxRates(usd({ INR: 80, EUR: 0.8 }));
  await same.store.cacheFxRates(usd({ INR: 800 }));
  eq(said(same.store), "EUR 0.8 of 0, INR 80 of 0 not 800", "a bad answer after a good one of the same day");
  eq(await storedOn(same.db, 0), "EUR 0.8, INR 80, USD 1", "today's good ones stay in today's row");
  eq(makeFxAt(same.store.getState().fxRates, "USD", same.store.getState().fx, day(20))(day(10)).rates.INR, 80, "and are that day's own once it is over, as in any row");
  // Another tab asked since, and the service said 80 again: 800 is no longer what it says.
  const later = async (...of: PortfolioStore[]): Promise<void> => {
    for (const s of of) while (new Date().toISOString() <= (s.getState().settings.fxUpdatedAt ?? "")) await new Promise((done) => setTimeout(done, 1));
  };
  await later(same.store);
  const good = await createPortfolioStore(same.db);
  await good.cacheFxRates(usd({ INR: 80, EUR: 0.8 }));
  await same.store.acceptRate("INR", 800).catch(() => undefined);
  eq(`${await storedOn(same.db, 0)}|${said(same.store)}`, "EUR 0.8, INR 80, USD 1|", "a tap doesn't take it then");
  await later(same.store, good);
  await same.store.cacheFxRates(usd({ INR: 800, EUR: 0.8 }));
  await later(same.store);
  await same.store.cacheFxRates(usd({ INR: 801, EUR: 0.8 }));
  await same.store.acceptRate("INR", 801);
  eq(inUse(same.store, "INR"), "801", "but it does when nobody asked in between, however many answers this tab had");
  await same.store.cacheFxRates(usd({ INR: 80, EUR: 0.8 }));
  await same.store.acceptRate("INR", 80);
  await same.store.cacheFxRates(usd({ INR: 81, EUR: 0.8 }));
  eq(`${inUse(same.store, "INR")} ${said(same.store)}`, "81 ", "a good answer later that day: nothing left to say");
  await same.store.cacheFxRates(usd({ EUR: 0.8 }));
  eq(said(same.store), "INR 81 of 0", "left out after that: what was refused before isn't brought up again");
  const old = await withRows(row(-400, { USD: 1, INR: 50, SGD: 1.3 }), row(-2, { USD: 1, INR: 80 }), row(-1, { USD: 1, INR: 81 }));
  await old.store.cacheFxRates(usd({ INR: 82 }));
  eq(`${inUse(old.store, "SGD")} ${said(old.store)}`, "1.3 SGD 1.3 of -400", "a currency the service dropped long ago keeps its last rate, with its day");

  // The dollar, a table of another currency, a rate typed by hand, and a currency nobody here uses.
  const own = await withRows(row(-1, { USD: 1, INR: 80, VND: 25_000 }));
  await own.store.cacheFxRates({ base: "USD", rates: { INR: 800 } });
  eq(said(own.store), "INR 80 of -1 not 800", "a missing dollar is no news, and nobody here has dong");
  await own.store.setFxOverride("INR", 85);
  eq(`${inUse(own.store, "INR")} ${said(own.store)}`, "85 INR 80 of -1 not 800", "a rate typed by hand counts, and what the service says is still told");
  await own.store.cacheFxRates(usd({ INR: 255 }));
  eq(said(own.store), "INR 80 of -1 not 255", "compared with the service's own last rate, not with the typed one");
  await own.store.setFxOverride("INR", null);
  eq(inUse(own.store, "INR"), "80", "taken away it is the kept one again");
  await own.store.savePerson({ id: "asha", name: "Asha" });
  await own.store.saveAccount({ id: "a", name: "Hanoi Bank", type: "bank", currency: "VND", personId: "asha" } as Account);
  eq(said(own.store), "INR 80 of -1 not 255, VND 25000 of -1", "a currency that is in use is named, also one without a field of its own");
  const euro = await withRows(row(-1, { EUR: 1, USD: 1.1, INR: 96 }, "EUR"));
  await euro.store.cacheFxRates(usd({ INR: 800 }));
  eq(`${inUse(euro.store, "INR", "EUR")} ${said(euro.store)}`, "800|- ", "rates for one euro say nothing about those for one dollar");
  eq(inUse(await createPortfolioStore(euro.db), "INR", "EUR"), "800|-", "nor after the app is opened again");

  // Rows of days to come (BUG-136): what counted until now is what is compared and kept.
  const west = await withRows(row(-90, { USD: 1, INR: 20, EUR: 0.7 }), row(1, { USD: 1, INR: 80, EUR: 0.8 }));
  await west.store.cacheFxRates(usd({ INR: 85 }));
  eq(`${inUse(west.store, "INR", "EUR")}|${inUse(await createPortfolioStore(west.db), "INR", "EUR")}`, "85|0.8|85|0.8", "flown west: compared with this morning's, and kept from it, also after the app is opened again");
  const ahead = await withRows(row(-1, { USD: 1, INR: 80 }), row(365, { USD: 1, INR: 1000 }));
  await ahead.store.cacheFxRates(usd({ INR: 82 }));
  eq(`${inUse(ahead.store, "INR")} ${said(ahead.store)}`, "82 ", "a row from when the date was a year ahead is no measure");
  await ahead.store.cacheFxRates({ ...usd({ INR: 8 }), madeAt: Date.now() / 1000 + 86_400 }, { unasked: true });
  eq(`${await storedOn(ahead.db, 0)} ${said(ahead.store)}`, `INR 82, USD 1 INR 82 of 0 not 8`, "with a date that is behind, nothing stored changes");

  // A kept rate is for now. A day that is over has a rate of at most 6 days before, or none: never an old one
  // that passes for that day's.
  const without = Array.from({ length: 100 }, (_, i) => row(i - 100, { USD: 1, EUR: 0.9 }));
  const gap = await withRows(row(-200, { USD: 1, INR: 80, EUR: 0.9 }), ...without);
  const rateOf = (s: PortfolioStore, n: number, c: string, base = "USD"): string => {
    const { fx } = s.getState();
    return String(makeFxAt(s.getState().fxRates, base, rebase(fx, base))(day(n)).rates[c] ?? "-");
  };
  eq([-200, -150, -50, -1, 0, 5].map((n) => rateOf(gap.store, n, "INR")).join("|"), "80|80|-|-|80|80", "kept for today: the days without a rate have none, also yesterday, whose row is the newest");
  eq([-50, -1, 0].map((n) => rateOf(gap.store, n, "EUR")).join("|"), "0.9|0.9|0.9", "other currencies have theirs");
  eq(`${rateOf(gap.store, -1, "EUR", "INR")}|${rateOf(gap.store, 0, "USD", "INR")}`, "-|0.0125", "the same with rupees as the display currency");
  const holes = await withRows(row(-30, { USD: 1, INR: 80, EUR: 0.8 }), row(-3, { USD: 1 }), row(-1, { USD: 1, INR: 80 }));
  eq(`${rateOf(holes.store, -3, "EUR", "INR")}|${rateOf(holes.store, 0, "EUR", "INR")}`, "-|0.01", "nor on a day without a rupee rate, which goes by today's others");
  const few = await withRows(row(-8, { USD: 1, INR: 80 }), ...[-7, -6, -5, -4, -3].map((n) => row(n, { USD: 1, EUR: 0.9 })), row(0, { USD: 1, INR: 100 }));
  eq([-2, -1].map((n) => rateOf(few.store, n, "USD", "INR")).join("|"), "0.0125|0.01", "a day without a rate for the display currency goes by today's, as before, once the last one is 7 days old");
  eq(few.store.getState().fx.listed?.join(), CURRENCY_CHOICES.join(), "it is only looked for in the currencies in use, not in all 166");
  // Asked in any order, each day has its own: 60 to 259, every other one missing.
  const many = Array.from({ length: 200 }, (_, i) => row(i - 200, i % 2 ? { USD: 1, EUR: 0.9 } : { USD: 1, INR: 60 + i, EUR: 0.9 }));
  const atMany = makeFxAt([...many, row(0, { USD: 1, INR: 300 })], "USD", { base: "USD", rates: { USD: 1, INR: 300 }, listed: ["INR"] }, day(0));
  const order = Array.from({ length: 600 }, (_, i) => (i * 77) % 200);
  eq(order.filter((i) => atMany(day(i - 200)).rates.INR !== 60 + i - (i % 2)).length, 0, "whatever day was asked before");
  eq(JSON.stringify(many[1].rates), '{"USD":1,"EUR":0.9}', "and the rows stay as they were");
  // With ten years of entries, the look at a day may be done once for the day, and not for each entry.
  let reads = 0;
  const counted = many.map((r) => ({ ...r, rates: new Proxy(r.rates, { get: (t, c) => (reads++, Reflect.get(t, c) as number) }) }));
  const atCounted = makeFxAt([...counted, row(0, { USD: 1 })], "USD", { base: "USD", rates: { USD: 1 }, listed: ["INR", "GBP"] }, day(0));
  for (let k = 0; k < 1000; k++) atCounted(day(-1));
  eq(reads < 100, true, "a currency that is missing for good isn't looked for again and again");
  const still = await withRows(row(-4, { USD: 1, INR: 80 }), row(-3, { USD: 1 }), row(-1, { USD: 1 }));
  eq([-3, -2, -1, 0].map((n) => rateOf(still.store, n, "INR")).join("|"), "80|80|80|80", "also while it is still missing");
  const euroRow = await withRows(row(-3, { EUR: 1, USD: 1.1, INR: 96 }, "EUR"), row(-2, { USD: 1, EUR: 0.9 }), row(0, { USD: 1, INR: 80 }));
  eq(rateOf(euroRow.store, -2, "INR"), "-", "never from a row for one euro");
  const euroRows = euroRow.store.getState().fxRates;
  eq(rateIsExact({}, snapshotDates(euroRows), day(-2), "INR", euroRows), false, "and such a row doesn't make a return exact");
  await gap.store.setFxOverride("INR", 85);
  eq(`${rateOf(gap.store, -1, "INR")}|${rateOf(gap.store, 0, "INR")}`, "85|85", "a rate typed by hand counts since the newest row, as before");
  await gap.store.setFxOverride("INR", null);
  await gap.store.cacheFxRates(usd({ INR: 95, EUR: 0.9 }));
  {
    // 9,500 rupees bought on a day without a rate, still worth that. At 80 and then 95 it would be a loss.
    const { fxRates, fx } = gap.store.getState();
    const shares = { id: "h", name: "Shares", currency: "INR", assetClass: "equity", personId: "p" } as unknown as Holding;
    const events = [{ id: "a", holdingId: "h", date: day(-50), type: "buy", units: 10, amount: 9500 }, { id: "b", holdingId: "h", date: day(-1), type: "valuation", amount: 9500 }] as HoldingEvent[];
    const dates = snapshotDates(fxRates);
    const r = portfolioReturn([shares], new Map([["h", events]]), "USD", makeFxAt(fxRates, "USD", fx), day(0), (d, c) => rateIsExact({}, dates, d, c));
    eq(`${r.xirr}|${r.included} of ${r.total}`, "null|0 of 1", "its return is missing, not wrong");
    eq(neededRates([{ date: day(-50), currency: "INR" }], "USD", {}, dates, day(0)).length, 0, "and nothing more is asked of the service for past rates");
  }

  // One day without a rupee rate mustn't take an account out of Total return: 80,000 rupees and 1,000 dollars at 80
  // are 2,000, less a tea of 800 rupees, 10 dollars.
  {
    const accounts = [{ id: "r", name: "Rupee Bank", currency: "INR", openingBalance: 80_000 }, { id: "d", name: "Dollar Bank", currency: "USD", openingBalance: 1000 }].map((a) => ({ ...a, type: "bank", personId: "p", openingBalanceDate: day(-300) }) as Account);
    const total = (s: PortfolioStore, on: number, base = "USD"): string => {
      const { fxRates, fx } = s.getState();
      const tea = { id: "t", date: day(on), type: "expense", amount: 800, currency: "INR", accountId: "r", personId: "p" } as Transaction;
      const coffee = { ...tea, id: "u", amount: 1, currency: "USD", accountId: "d" } as Transaction;
      const fxAt = makeFxAt(fxRates, base, rebase(fx, base));
      const exact = (d: string, c: string): boolean => rateIsExact({}, snapshotDates(fxRates), d, c, fxRates);
      const r = totalReturn([], new Map(), accounts, base === "USD" ? [tea] : [coffee], base, fxAt, day(0), undefined, { fxAt, exact });
      return `${r.value} of ${r.included}, about ${r.approximate}, without ${r.noRate?.accounts.map((a) => a.name).join()}`;
    };
    const one = await withRows(row(-300, { USD: 1, INR: 80 }), row(-2, { USD: 1, INR: 80 }), row(-1, { USD: 1, EUR: 0.9 }), row(0, { USD: 1, INR: 80 }));
    eq(total(one.store, -1), "1990 of 2, about 0, without ", "a day whose answer had no rupee goes by the day before");
    const refused = await withRows(row(-300, { USD: 1, INR: 80 }), row(-1, { USD: 1, INR: 80 }));
    await refused.store.cacheFxRates(usd({ INR: 250 }));
    eq(total(refused.store, 0), "1990 of 2, about 0, without ", "on the day that a rate was refused");
    await refused.db.batch([{ collection: Collections.fxRates, op: "put", value: row(-2, { USD: 1, INR: 80 }) }, { collection: Collections.fxRates, op: "put", value: row(-1, { USD: 1 }) }, { collection: Collections.fxRates, op: "put", value: row(0, { USD: 1, INR: 80 }) }]);
    eq(total(await createPortfolioStore(refused.db), -1), "1990 of 2, about 0, without ", "and once that day is over");
    const long = await withRows(row(-300, { USD: 1, INR: 80 }), row(-20, { USD: 1, INR: 80 }), ...without.slice(81), row(0, { USD: 1, INR: 80 }));
    eq(total(long.store, -10), "1000 of 1, about 0, without Rupee Bank", "after ten days without a rate it is left out, and named");
    // In rupees: 80,000 and 999 dollars at 80 are 159,920. The coffee goes by today's rate, and that is said.
    eq(total(long.store, -10, "INR"), "159920 of 2, about 1, without ", "a later rate of the display currency never passes for that day's");
    eq(total(long.store, -16, "INR"), "159920 of 2, about 0, without ", "4 days old it does");
    // Interest of 8,000 rupees on such a day, at 80.
    const interest = (n: number): string => {
      const { fxRates, fx } = long.store.getState();
      const [i] = creditedInterest(new Map([["r", [{ date: day(n), amount: 8000, credited: true }]]]), accounts, "USD", makeFxAt(fxRates, "USD", fx));
      return `${i.amount} ${i.unrated ?? ""}`;
    };
    eq(`${interest(-16)}|${interest(-10)}`, "100 |0 INR", "interest that counts as 0 for want of a rate is told");
    // 10 dollars moved to the rupee account, with no word of how many rupees came: 800 at 80.
    const moved = (n: number): string => {
      const { fxRates, fx } = long.store.getState();
      const t = { id: "m", date: day(n), type: "transfer", amount: 10, currency: "USD", accountId: "d", transferToAccountId: "r", personId: "p" } as Transaction;
      const b = accountBalances(accounts, [t], makeFxAt(fxRates, "USD", fx), day(0));
      return `${b.get("d")} ${b.get("r")}`;
    };
    eq(`${moved(-16)}|${moved(-10)}`, "990 80800|1000 80000", "a transfer goes by the same rate, and is left out as a whole without one");
  }

  // A price can come in a currency that nothing here is in, and that Settings doesn't list. A rate the
  // person can't see is never an old one, and heals by itself.
  const holding = { id: "h", name: "H", currency: "USD", ticker: "X", priceSource: "s" } as unknown as Holding;
  const bought = new Map([["h", [{ id: "e", holdingId: "h", date: day(-9), type: "buy", units: 10, amount: 100 } as HoldingEvent]]]);
  /** What 10 units are worth when one costs so much, or why there is no price. */
  const priced = async (s: PortfolioStore, price: number, currency: string): Promise<string> => {
    const source = { id: "s", label: "S", quote: async () => [{ ticker: "X", price, currency }] };
    const r = await fetchPrices([holding], bought, new Map([["s", source]]) as never, s.getState().fx, day(0));
    return [...r.valuations.map((v) => String(v.amount)), ...r.skipped.map((x) => x.reason)].join();
  };
  const noRate = (c: string): string => `can't convert ${c} \u2192 USD (set an FX rate)`;
  const lira = await withRows(row(-400, { USD: 1, INR: 80, TRY: 20 }), row(-1, { USD: 1, INR: 80 }));
  await lira.store.cacheFxRates(usd({ INR: 81 }));
  eq(await priced(lira.store, 400, "TRY"), noRate("TRY"), "a price in a currency dropped 400 days ago is left out, not converted at the rate of then");
  eq(await priced(await createPortfolioStore(lira.db), 400, "TRY"), noRate("TRY"), "nor after the app is opened again");
  const oldBase = await withRows(row(-2, { EUR: 1, USD: 1.1, HKD: 90 }, "EUR"), row(-1, { USD: 1, HKD: 7.8 }));
  eq(await priced(oldBase.store, 78, "HKD"), "100", "a row for one euro says nothing about a jump either");
  const hk = await withRows();
  await hk.store.cacheFxRates(usd({ HKD: 78 }));
  await hk.store.cacheFxRates(usd({ HKD: 7.8 }));
  eq(await priced(hk.store, 78, "HKD"), "100", "a bad first answer: the next one puts it right. 78 / 7.8 = 10 dollars a unit");
  const hk2 = await withRows(row(-2, { USD: 1, HKD: 7.8 }), row(-1, { USD: 1, HKD: 7.8 }));
  await hk2.store.cacheFxRates(usd({ HKD: 78 }));
  eq(`${await priced(hk2.store, 78, "HKD")}|${said(hk2.store)}`, `${noRate("HKD")}|`, "one that jumps isn't used either on that day");
  eq(await priced(await createPortfolioStore(hk2.db), 78, "HKD"), noRate("HKD"), "also after the app is opened again");
  const hk3 = await withRows(row(-2, { USD: 1, HKD: 78 }), row(-1, { USD: 1, HKD: 7.8 }));
  await hk3.store.cacheFxRates(usd({ HKD: 7.81 }));
  eq(await priced(hk3.store, 78.1, "HKD"), "100", "the next day it is believed");
  // Once an account is in it, it is one the person can see.
  await lira.store.savePerson({ id: "p", name: "Asha" });
  await lira.store.saveAccount({ id: "a", name: "Izmir Bank", type: "bank", currency: "TRY", personId: "p" } as Account);
  eq(`${said(lira.store)}|${await priced(lira.store, 400, "TRY")}`, "TRY 20 of -400|200", "with an account in it, Settings lists it at once, and it counts");
  await lira.store.saveHolding({ id: "g", name: "Fund", currency: "SEK", assetClass: "equity", personId: "p" } as unknown as Holding);
  await lira.store.cacheFxRates(usd({ INR: 81, TRY: 21, SEK: 10 }));
  await lira.store.cacheFxRates(usd({ INR: 81, TRY: 21, SEK: 100 }));
  eq(said(lira.store), "SEK 10 of 0 not 100", "the same for the currency of an investment");
  const krona = await withRows(row(-3, { USD: 1, SEK: 10 }), row(-1, { USD: 1 }));
  await krona.store.savePerson({ id: "p", name: "Asha" });
  await krona.store.saveHolding({ id: "g", name: "Fund", currency: "SEK", assetClass: "equity", personId: "p" } as unknown as Holding);
  eq(`${inUse(krona.store, "SEK")} ${said(krona.store)}`, "10 SEK 10 of -3", "at once, also when only an investment is in it");
  // Its rate of now is there, but yesterday's row lacks it: that day goes by the one before at once too.
  for (const what of ["account", "investment"]) {
    const gap = await withRows(row(-3, { USD: 1, SEK: 10 }), row(-1, { USD: 1 }), row(0, { USD: 1, SEK: 11 }));
    await gap.store.savePerson({ id: "p", name: "Asha" });
    if (what === "account") await gap.store.saveAccount({ id: "a", name: "Malmo Bank", type: "bank", currency: "SEK", personId: "p" } as Account);
    else await gap.store.saveHolding({ id: "g", name: "Fund", currency: "SEK", assetClass: "equity", personId: "p" } as unknown as Holding);
    const yesterday = (store: PortfolioStore): string => {
      const { fxRates, fx } = store.getState();
      return `${makeFxAt(fxRates, "USD", fx)(day(-1)).rates.SEK} ${fx.rates.SEK} ${said(store)}`;
    };
    eq(`${yesterday(gap.store)}|${yesterday(await createPortfolioStore(gap.db))}`, "10 11 |10 11 ", `the first ${what} in a currency: a day without its rate goes by the days before, at once and after the app is opened again`);
    const { fx } = gap.store.getState();
    await gap.store.savePerson({ id: "q", name: "Ravi" });
    await gap.store.saveAccount({ id: "b", name: "Lund Bank", type: "bank", currency: "SEK", personId: "q" } as Account);
    ok(gap.store.getState().fx === fx, "one more in the same currency changes nothing about the rates");
  }
  {
    // Refused on the day of the kept rate itself, which only the memory knows: a new currency leaves that there.
    const rupee = await withRows(row(0, { USD: 1, INR: 80, SEK: 10 }));
    await rupee.store.savePerson({ id: "p", name: "Asha" });
    await rupee.store.cacheFxRates(usd({ INR: 800, SEK: 10 }));
    const refusedNow = said(rupee.store);
    await rupee.store.saveAccount({ id: "a", name: "Malmo Bank", type: "bank", currency: "SEK", personId: "p" } as Account);
    eq(`${refusedNow}|${said(rupee.store)}`, "INR 80 of 0 not 800|INR 80 of 0 not 800", "a rate that was refused today is still said, and can still be taken, after the first account in another currency");
  }

  // A currency whose rate jumped just before an account came in it. It counts as it is, and once the person has
  // taken it, nothing may put the old one back: not another tab, nor a new account after the first was deleted.
  const yenRates = async (db: Db): Promise<string> =>
    (await db.collection<ReturnType<typeof row>>(Collections.fxRates).getAll()).map((r) => r.rates.JPY).join();
  const yenIn = async (store: PortfolioStore, id: string): Promise<void> => {
    await store.saveAccount({ id, name: `Tokyo ${id}`, type: "bank", currency: "JPY", personId: "p" } as Account);
  };
  const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 5));
  for (const how of ["another tab", "a new account"]) {
    const yen = await withRows(row(-1, { USD: 1, JPY: 150 }));
    await yen.store.savePerson({ id: "p", name: "Asha" });
    const second = await createPortfolioStore(yen.db);
    await yenIn(yen.store, "a");
    await yen.store.cacheFxRates(usd({ JPY: 1.5 }));
    await yen.store.acceptRate("JPY", 1.5);
    if (how === "another tab") await second.reloadIfChangedElsewhere();
    else {
      await yen.store.deleteAccount("a");
      await yenIn(yen.store, "b");
    }
    await settled();
    const open = how === "another tab" ? second : yen.store;
    eq(`${inUse(open, "JPY")} ${said(open)}|${await yenRates(yen.db)}|${inUse(await createPortfolioStore(yen.db), "JPY")}`, "1.5 |150,1.5|1.5", `${how}: a rate that was taken stays, here, stored, and after the app is opened again`);
  }
  const early150 = await withRows(row(-1, { USD: 1, JPY: 1.5 }), row(0, { USD: 1, JPY: 150 }));
  await early150.store.savePerson({ id: "p", name: "Asha" });
  await yenIn(early150.store, "a");
  await settled();
  eq(`${inUse(early150.store, "JPY")}|${await yenRates(early150.db)}`, "150|1.5,150", "nor is a good rate taken away because the one before was bad");

  // Two tabs. This one refused 0.8, and the other got a good 81 since.
  const tab = await withRows(row(-1, { USD: 1, INR: 80 }));
  const tab2 = await createPortfolioStore(tab.db);
  await tab.store.cacheFxRates(usd({ INR: 0.8 }));
  await tab2.savePerson({ id: "p", name: "Asha" });
  await tab.store.reloadIfChangedElsewhere();
  eq(said(tab.store), "INR 80 of -1 not 0.8", "the other tab saved something: what was refused can still be taken");
  await tab2.cacheFxRates(usd({ INR: 81 }));
  let why = "";
  await tab.store.acceptRate("INR", 0.8).catch((e: unknown) => (why = (e as Error).message));
  eq(`${/^Nothing was changed/.test(why)}|${await storedOn(tab.db, 0)}|${inUse(tab.store, "INR")} ${said(tab.store)}`, "true|INR 81, USD 1|81 ", "taking 0.8 now is refused, and this tab has the good rate");
  await tab.store.cacheFxRates(usd({ INR: 0.8 }));
  await tab2.cacheFxRates(usd({ INR: 82 }));
  await tab2.savePerson({ id: "q", name: "Ravi" });
  await tab.store.reloadIfChangedElsewhere();
  eq(`${inUse(tab.store, "INR")} ${said(tab.store)}`, "82 ", "nor is it said any more once this tab has read what the other one stored");
  // The other one had the same 82 again on a later day, and then an answer without it.
  const early = await withRows(row(-3, { USD: 1, INR: 82 }));
  const early2 = await createPortfolioStore(early.db);
  await early.store.cacheFxRates(usd({ INR: 0.8 }));
  await early.db.batch([{ collection: Collections.fxRates, op: "put", value: row(-1, { USD: 1, INR: 82 }) }]);
  await early2.savePerson({ id: "p", name: "Asha" });
  await early.store.reloadIfChangedElsewhere();
  eq(said(early.store), "INR 82 of -1", "an 82 of another day isn't the one that 0.8 was compared with");
  // A tap in the moment that a good answer lands.
  await tab.store.cacheFxRates(usd({ INR: 0.8 }));
  await Promise.allSettled([tab.store.cacheFxRates(usd({ INR: 83 })), tab.store.acceptRate("INR", 0.8)]);
  eq(`${await storedOn(tab.db, 0)}|${inUse(tab.store, "INR")}`, "INR 83, USD 1|83", "a tap as a good answer lands doesn't undo it");

  // A date far back, so that all rows are of days to come, and the newest one lacks the rupee.
  const back = await withRows(row(20, { USD: 1, INR: 80 }), row(30, { USD: 1, EUR: 0.9 }));
  eq(inUse(back.store, "INR"), "80", "the last known one counts, though its row doesn't");
  await back.store.cacheFxRates({ ...usd({ INR: 0.0103, EUR: 0.9 }), madeAt: Date.now() / 1000 + 30 * 86_400 }, { unasked: true });
  eq(inUse(back.store, "INR"), "80", "and a bad answer isn't taken for the first one");
}

done();
