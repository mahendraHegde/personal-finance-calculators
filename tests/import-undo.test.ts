// Tests for undoing an import (backlog B33): what a person changed since stays (BUG-41, BUG-101),
// rows and records two imports share stay until both are undone (BUG-88, BUG-106), an old starting
// position doesn't come back beside a newer one and no empty holding is left (BUG-66), remembered
// names go back (BUG-105), hand deletions stay remembered after a big undo (BUG-100), and 100
// imports can be undone (BUG-63). Expected figures are worked out by hand in the comments.

import { parseCsvTable } from "../src/lib/util/csv";
import { combineDeletionsCut, DELETION_CAP, marksOff, ROW_MARK, type Deletion } from "../src/lib/sync/deletions";
import { conflictKey, editTime } from "../src/lib/sync/merge";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { currentHoldingValue, holdingPnl, netUnits } from "../src/features/portfolio/domain/holdings";
import { lostSaleText } from "../src/features/portfolio/domain/holding-figures";
import { formatDate } from "../src/lib/util/format";
import { aliasKey, deletedByHand, NEW_ENTITY } from "../src/features/portfolio/domain/import/common";
import { importEventIdPrefix, planImport, type CanonicalRow, type ImportContext } from "../src/features/portfolio/domain/import/holdings";
import {
  importTxnIdPrefix,
  planTransactionImport,
  toCanonicalTxnRows,
  type TxnColumnMap,
  type TxnImportContext,
} from "../src/features/portfolio/domain/import/transactions";
import { balanceChecks, sureDoubles } from "../src/features/portfolio/domain/balance-checks";
import { coveredByAutopay, hintsOf, NO_ANSWERS, reviewedPlan, withPlan, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { standIns } from "../src/features/portfolio/domain/import/stand-ins";
import { fromStored, planUndo, UNDO_DAYS, UNDO_IMPORTS, type StoredImport, type UndoRecords } from "../src/features/portfolio/domain/import/undo";
import { Collections, SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, AppSettings, Holding, HoldingEvent, ImportBatch, Transaction } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { newRestId, saleOfRest } from "../src/features/portfolio/domain/sale";
import { importEffect } from "../src/features/portfolio/ui/import-figures";
import { importSummary, UNDO_LIMITS, undoneText, undoQuestion } from "../src/features/portfolio/ui/import-undo";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { StorageAdapter } from "../src/lib/storage/types";
import { API_KEY, device, openAgain, pretendGoogle, type Device, type FakeGoogle } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

const TODAY = "2026-12-23";
const later = (): Promise<void> => new Promise((r) => setTimeout(r, 3));
/** Run `f` with the clock at noon on `day`, from where it runs on, for what depends on the day it is. */
async function onDay<T>(day: string, f: () => Promise<T>): Promise<T> {
  const RealDate = Date;
  const ahead = RealDate.parse(`${day}T12:00:00`) - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) {
      super(...((a.length === 0 ? [RealDate.now() + ahead] : a) as [number]));
    }
    static now = (): number => RealDate.now() + ahead;
  } as DateConstructor;
  try {
    return await f();
  } finally {
    globalThis.Date = RealDate;
  }
}
const bank = (id: string, name: string, extra: Partial<Account> = {}): Account => ({ id, name, type: "bank", currency: "INR", personId: "p1", ...extra });
const newStore = async (db: StorageAdapter = createMemoryStorage(SCHEMA)): Promise<PortfolioStore> => {
  const store = await createPortfolioStore(db);
  await store.savePerson({ id: "p1", name: "Asha" });
  await store.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
  return store;
};
const ALL: TxnColumnMap = { date: "Date", amount: "Amount", note: "Note" };
const MAPPED: TxnColumnMap = { ...ALL, account: "Bank", category: "Cat", subcategory: "Sub", person: "Who" };
/** Import `csv` as the review would with nothing left out. Negative is money out. */
const bring = async (
  store: PortfolioStore,
  label: string,
  csv: string,
  over: Partial<TxnImportContext> = {},
  opts: { aliases?: AppSettings["importAliases"]; expenseIsNegative?: boolean; turned?: "leave" | "turn" | "add"; same?: "same" | "different"; bring?: number[]; from?: string; covered?: "out" | "keep"; older?: ReviewState["older"]; leave?: boolean } = {},
): Promise<ImportBatch> => {
  const s = store.getState();
  const table = parseCsvTable(csv);
  const { rows } = toCanonicalTxnRows(table, table.headers.includes("Bank") ? MAPPED : ALL, { dayFirst: true, mode: "sign", expenseIsNegative: opts.expenseIsNegative ?? true });
  const plan = planTransactionImport(rows, {
    defaultAccountId: "A1", defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank",
    accounts: s.accounts, people: s.people, categories: s.categories, transactions: s.transactions, ...over,
  });
  const said: ReviewState = { ...NO_ANSWERS, count: "yes", same: { answer: opts.same ?? "same", except: new Set() }, turned: opts.turned ?? "leave", covered: opts.covered ?? "out", older: opts.older ?? "out", ...(opts.from ? { payments: { ...NO_ANSWERS.payments, answer: "from", from: opts.from } } : opts.leave ? { payments: { ...NO_ANSWERS.payments, answer: "leave" } } : {}), bring: new Set(opts.bring) };
  const ready = { ...plan, filed: opts.aliases ?? {} };
  const covered = coveredByAutopay(s, withPlan(s, reviewedPlan(ready, said)), TODAY, hintsOf(s, reviewedPlan(ready, said)), said.older);
  const answered = reviewedPlan(ready, said, covered);
  const shown = importEffect(s, withPlan(s, answered), TODAY, hintsOf(s, answered)).moves;
  const { batch } = await store.applyTransactionImport(answered, { label });
  await store.reconcileAutopay(TODAY); // the app does this after every change
  const off = shown.filter((m) => store.getState().accounts.some((a) => a.id === m.account.id) && Math.abs(balance(store, m.account.id) - m.after) > 0.004);
  if (off.length > 0) eq(off.map((m) => `${m.account.id} ${balance(store, m.account.id)}`).join(), off.map((m) => `${m.account.id} ${m.after}`).join(), `${label}: the balances are what the review showed`);
  return batch!;
};
const balance = (store: PortfolioStore, id = "A1"): number =>
  accountBalances(store.getState().accounts, store.getState().transactions, store.getState().fx, TODAY).get(id) ?? 0;
const names = (list: readonly { name: string }[]): string => list.map((r) => r.name).sort().join(",");
const text = (...r: Parameters<typeof undoneText>): string => undoneText(...r).join(" / ");
const deleted = async (store: PortfolioStore): Promise<Deletion[]> => (await store.exportWithFingerprint()).deletions;

const OTHER_BANK = "Date,Note,Amount,Bank,Cat,Sub,Who\n2026-01-05,Shop,-500,HDFC,Food,Dining,Ravi\n";
const CREATE: Partial<TxnImportContext> = { accountMap: { HDFC: NEW_ENTITY }, personMap: { Ravi: NEW_ENTITY } };

section("[undo] BUG-41: what the import created and a person changed since stays, and the screen says so");
{
  const store = await newStore();
  const b = await bring(store, "jan.csv", OTHER_BANK, CREATE);
  const created = store.getState().accounts.find((a) => a.name === "HDFC")!;
  eq(names(store.getState().people), "Asha,Ravi", "the import created the account, a person and two categories");
  await store.saveAccount({ ...created, openingBalance: 500000, openingBalanceDate: "2025-12-31" });
  eq(balance(store, created.id), 499500, "500,000 typed, less the shop's 500");
  const r = (await store.undoImportBatch(b.id))!;
  eq(balance(store, created.id), 500000, "the account and its 500,000 stay, and the imported 500 is gone");
  eq(`${r.transactions}|${r.accounts}|${r.categories}|${r.keptChanged.join()}`, "1|0|2|HDFC", "one row and two categories out, the account kept as changed");
  eq(`${names(store.getState().people)}|${r.keptUsed.join()}`, "Asha,Ravi|Ravi", "its owner stays with it");
  eq(
    text(r),
    "Import undone. Took out 1 transaction and 2 categories. / Kept “HDFC”: you changed it after the import. / Kept “Ravi”: something else still uses it.",
    "each one that stays is named with why",
  );
  eq((await store.listImportBatches()).length, 0, "and the import is off the list");
}
{
  // A new name on a category or a person is a change too. Saving a record with nothing changed
  // isn't, although it gets a new edit time.
  const store = await newStore();
  const b = await bring(store, "jan.csv", OTHER_BANK, CREATE);
  const s = store.getState();
  await store.saveCategory({ ...s.categories.find((c) => c.name === "Dining")!, name: "Eating out" });
  await store.savePerson({ ...s.people.find((p) => p.name === "Ravi")!, name: "Ravi K" });
  await later();
  await store.saveAccount({ ...s.accounts.find((a) => a.name === "HDFC")!, institution: undefined } as Account);
  const r = (await store.undoImportBatch(b.id))!;
  const cats = store.getState().categories;
  eq(names(cats), "Eating out,Food", "the renamed subcategory stays, and so does the category it is in");
  eq(cats.find((c) => c.name === "Eating out")!.parentId, cats.find((c) => c.name === "Food")!.id, "still inside it");
  eq(`${r.keptChanged.sort().join()}|${r.keptUsed.join()}`, "Eating out,Ravi K|Food", "with the reason for each");
  eq(names(store.getState().accounts), "Salary bank", "an account that was only saved again goes");
}

const buy = (symbol: string, date: string, units: number, price: number): CanonicalRow => ({ action: "buy", date, symbol, units, price });
const bringHoldings = async (store: PortfolioStore, label: string, rows: CanonicalRow[], over: Partial<ImportContext> = {}): Promise<ImportBatch> => {
  const s = store.getState();
  const plan = planImport(rows, {
    targetAccountId: "A1", targetPersonId: "p1", defaultAssetClass: "equity", defaultCurrency: "INR",
    holdings: s.holdings, events: s.holdingEvents, asOf: TODAY, ...over,
  });
  return (await store.applyImport(plan, { label })).batch!;
};
const position = (store: PortfolioStore, holdingId: string): string => {
  const e = store.getState().holdingEvents.filter((x) => x.holdingId === holdingId);
  return `${netUnits(e)} units, ${holdingPnl(e).invested} invested`;
};

section("[undo] BUG-101: a holding the person set up since stays, without the imported rows");
{
  const store = await newStore();
  const b = await bringHoldings(store, "broker.csv", [buy("INFY", "2024-01-10", 60, 1500), buy("TCS", "2024-01-11", 5, 3000)]);
  const infy = store.getState().holdings.find((h) => h.name === "INFY")!;
  const tcs = store.getState().holdings.find((h) => h.name === "TCS")!;
  // A price refresh values both: that is not the person's doing, on either.
  for (const h of [infy, tcs]) await store.addValuations([{ id: `auto-${h.id}`, holdingId: h.id, date: "2026-12-01", type: "valuation", amount: 100000, price: 1666, note: "auto: live price" }]);
  await store.saveHolding({ ...infy, name: "Infosys", ticker: "NSE:INFY", cashAccountId: "A1", cashLinkFrom: "2024-01-01" });
  const r = (await store.undoImportBatch(b.id))!;
  const left = store.getState();
  eq(`${names(left.holdings)}|${left.holdings[0]!.ticker}|${left.holdings[0]!.cashAccountId}`, "Infosys|NSE:INFY|A1", "the one set up by hand stays as it is, the untouched one goes");
  eq(left.holdingEvents.length, 0, "no imported row is left, and no fetched value of a position that is gone");
  eq(`${r.events}|${r.holdings}|${r.keptChanged.join()}`, "2|1|Infosys", "two rows and one holding out");
}

section("[undo] BUG-101: a fetched value that a person corrected keeps its holding");
{
  const store = await newStore();
  const b = await bringHoldings(store, "broker.csv", [buy("INFY", "2024-01-10", 60, 1500), buy("TCS", "2024-01-11", 5, 3000)]);
  for (const h of store.getState().holdings) await store.addValuations([{ id: `auto-${h.id}`, holdingId: h.id, date: "2026-12-01", type: "valuation", amount: 100000, price: 1666, note: "auto: live price" }]);
  const infy = store.getState().holdings.find((h) => h.name === "INFY")!;
  await store.saveHoldingEvent({ ...store.getState().holdingEvents.find((e) => e.id === `auto-${infy.id}`)!, amount: 95000 });
  await store.undoImportBatch(b.id);
  const left = store.getState();
  eq(`${names(left.holdings)}|${left.holdingEvents.map((e) => e.amount)}`, "INFY|95000", "95,000 typed for INFY stays with it; TCS goes with its fetched value");
}

const JAN = "Date,Note,Amount\n2026-01-05,Fuel,-300\n2026-01-20,Shop,-500\n";
const FEB = "Date,Note,Amount\n2026-01-20,Shop,-500\n2026-02-05,Rent,-900\n";

section("[undo] BUG-88: a row two imports hold stays until both are undone");
{
  const store = await newStore();
  const [jan, feb] = [await bring(store, "jan.csv", JAN), await bring(store, "feb.csv", FEB)];
  eq(balance(store), 98300, "100,000 - 300 - 500 - 900");
  const r = (await store.undoImportBatch(jan.id))!;
  eq(balance(store), 98600, "the first undone: 100,000 - 500 - 900, as the second file has the shop too");
  eq(text(r), "Import undone. Took out 1 transaction. / 1 row stays: the later import “feb.csv” has it too. Undo that one to take it out.", "and the screen says so");
  const now = (await store.listImportBatches())[0]!;
  eq(`${now.id === feb.id}|${importSummary(now)}`, "true|2 transactions", "the second import now takes out both");
  await store.undoImportBatch(feb.id);
  eq(`${balance(store)}|${store.getState().transactions.length}`, "100000|0", "the second undone too: nothing is left");
}
{
  const store = await newStore();
  const [jan, feb] = [await bring(store, "jan.csv", JAN), await bring(store, "feb.csv", FEB)];
  const r = (await store.undoImportBatch(feb.id))!;
  eq(`${balance(store)}|${r.handedOver.length}`, "99200|0", "the second undone first: 100,000 - 300 - 500, the shop was the first one's");
  await store.undoImportBatch(jan.id);
  eq(balance(store), 100000, "then the first: nothing is left");
}
{
  // Three files share the shop. It passes from one to the next, whichever goes first.
  const store = await newStore();
  const a = await bring(store, "a.csv", JAN);
  const b = await bring(store, "b.csv", FEB);
  const c = await bring(store, "c.csv", "Date,Note,Amount\n2026-01-20,Shop,-500\n2026-03-05,Water,-50\n");
  await store.undoImportBatch(a.id);
  await store.undoImportBatch(c.id);
  eq(balance(store), 98600, "a and c undone: the shop is b's, 100,000 - 500 - 900");
  await store.undoImportBatch(b.id);
  eq(balance(store), 100000, "all undone");
}
{
  // Deleted by hand between two imports, the row is the second one's from then on.
  const both = async (first: "jan" | "feb"): Promise<string> => {
    const store = await newStore();
    const jan = await bring(store, "jan.csv", JAN);
    await store.deleteTransaction(store.getState().transactions.find((t) => t.note === "Shop")!.id);
    const feb = await bring(store, "feb.csv", FEB);
    const steps = [balance(store)];
    for (const id of first === "jan" ? [jan.id, feb.id] : [feb.id, jan.id]) {
      await store.undoImportBatch(id);
      steps.push(balance(store));
    }
    return steps.join();
  };
  eq(await both("feb"), "98300,99700,100000", "the second undone first: only the fuel's 300 is left, then nothing");
  eq(await both("jan"), "98300,98600,100000", "the first undone first: the second one's 500 and 900 are left, then nothing");
}
{
  // Rows added as different payments: the stored ones aren't this file's, so they go with the first.
  const store = await newStore();
  const wrong = await bring(store, "wrong.csv", "Date,Note,Amount\n2026-01-05,Fuel,-300\n", {}, { expenseIsNegative: false });
  await bring(store, "again.csv", "Date,Note,Amount\n2026-01-05,Fuel,-300\n", {}, { turned: "add" });
  eq(balance(store), 100000, "+300 read the wrong way round, and -300");
  await store.undoImportBatch(wrong.id);
  eq(balance(store), 99700, "the wrong one goes: 100,000 - 300");
}
{
  // Turned round by the second import, a row of the first is in the second one's file: it stays.
  const store = await newStore();
  const wrong = await bring(store, "wrong.csv", JAN, {}, { expenseIsNegative: false });
  const right = await bring(store, "right.csv", JAN, {}, { turned: "turn" });
  eq(balance(store), 99200, "100,000 - 300 - 500 once turned round");
  const r = (await store.undoImportBatch(wrong.id))!;
  eq(`${balance(store)}|${r.transactions}|${r.handedOver[0]?.rows}`, "99200|0|2", "the wrong one undone: both rows stay, the right way round");
  await store.undoImportBatch(right.id);
  eq(balance(store), 100000, "both undone: nothing is left");
}

{
  // Rows the second file has the other way round, left as they are: they are its rows all the same.
  const store = await newStore();
  const wrong = await bring(store, "wrong.csv", JAN, {}, { expenseIsNegative: false });
  const right = await bring(store, "right.csv", `${JAN}2026-02-05,Rent,-900\n`);
  await store.undoImportBatch(wrong.id);
  eq(balance(store), 99900, "100,000 + 300 + 500 - 900: both stay, as they were left");
  await store.undoImportBatch(right.id);
  eq(balance(store), 100000, "both undone: nothing is left");
}

section("[undo] BUG-106: a record another import uses goes with that one");
{
  const FIRST = "Date,Note,Amount,Bank,Cat,Sub,Who\n2026-01-05,Shop,-500,HDFC,Food,Dining,Ravi\n";
  const SECOND = "Date,Note,Amount,Bank,Cat,Sub,Who\n2026-02-05,Cafe,-70,HDFC,Food,Dining,Ravi\n";
  const map = (s: PortfolioStore): Partial<TxnImportContext> => ({
    accountMap: { HDFC: s.getState().accounts.find((a) => a.name === "HDFC")?.id ?? NEW_ENTITY },
    personMap: { Ravi: s.getState().people.find((p) => p.name === "Ravi")?.id ?? NEW_ENTITY },
  });
  const all = (s: PortfolioStore): string => `${names(s.getState().accounts)}|${names(s.getState().categories)}|${names(s.getState().people)}`;
  const store = await newStore();
  const first = await bring(store, "first.csv", FIRST, map(store));
  const second = await bring(store, "second.csv", SECOND, map(store));
  const r = (await store.undoImportBatch(first.id))!;
  eq(all(store), "HDFC,Salary bank|Dining,Food|Asha,Ravi", "the second import's row keeps all four");
  eq(r.handedOver.map((h) => `${h.label}: ${h.names.sort().join()}`).join(), "second.csv: Dining,Food,HDFC,Ravi", "and they are now for the second one to undo");
  eq(importSummary((await store.listImportBatches())[0]!), "1 transaction · 1 new account · 2 new categories · 1 new person", "its line says so");
  const last = (await store.undoImportBatch(second.id))!;
  eq(all(store), "Salary bank||Asha", "both undone: nothing empty is left");
  eq(`${last.accounts}|${last.categories}|${last.people}`, "1|2|1", "counted in the second undo");

  // Changed by hand between the two undos: the copy went along, so it is still seen.
  const s2 = await newStore();
  const f2 = await bring(s2, "first.csv", FIRST, map(s2));
  const g2 = await bring(s2, "second.csv", SECOND, map(s2));
  await s2.undoImportBatch(f2.id);
  await s2.saveAccount({ ...s2.getState().accounts.find((a) => a.name === "HDFC")!, openingBalance: 7000 });
  eq((await s2.undoImportBatch(g2.id))!.keptChanged.join(), "HDFC", "an account changed after it was passed on stays");

  // A holdings import into an account a bank file created.
  const s3 = await newStore();
  const f3 = await bring(s3, "first.csv", FIRST, map(s3));
  const account = s3.getState().accounts.find((a) => a.name === "HDFC")!.id;
  const g3 = await bringHoldings(s3, "broker.csv", [buy("INFY", "2024-01-10", 60, 1500)], { targetAccountId: account });
  await s3.undoImportBatch(f3.id);
  eq(all(s3), "HDFC,Salary bank||Asha,Ravi", "the holding in it keeps the account, and the account its owner");
  await s3.undoImportBatch(g3.id);
  eq(`${all(s3)}|${s3.getState().holdings.length}`, "Salary bank||Asha|0", "and both go with it");
}

section("[undo] BUG-66: no empty holding is left, and no old starting position beside a newer one");
{
  const store = await newStore();
  const a = await bringHoldings(store, "a.csv", [buy("INFY", "2024-01-10", 60, 1500)]);
  const b = await bringHoldings(store, "b.csv", [buy("INFY", "2024-03-10", 40, 1400)], { mineChoices: { [store.getState().holdings[0]!.id]: "add" } });
  const ra = (await store.undoImportBatch(a.id))!;
  eq(`${store.getState().holdings.length}|${store.getState().holdingEvents.length}|${ra.handedOver[0]?.names.join()}`, "1|1|INFY", "the first undone: the second file's buy keeps the holding");
  await store.undoImportBatch(b.id);
  eq(`${store.getState().holdings.length}|${store.getState().holdingEvents.length}`, "0|0", "the second undone: no empty holding is left");
}
const infy: Holding = { id: "H", name: "Infosys", personId: "p1", accountId: "A1", assetClass: "equity", currency: "INR", incomeMode: "accumulating", ticker: "NSE:INFY" };
const TRADES = [buy("INFY", "2024-01-10", 60, 1500), buy("INFY", "2024-03-10", 40, 1400)]; // 90,000 + 56,000 = 146,000
const estimate: HoldingEvent = { id: "e1", holdingId: "H", date: "2024-01-01", type: "opening", amount: 146000 };
{
  const store = await newStore();
  await store.saveHolding(infy);
  await store.saveHoldingEvent(estimate);
  const b = await bringHoldings(store, "broker.csv", TRADES, { mineChoices: { H: "replace" } });
  eq(position(store, "H"), "100 units, 146000 invested", "the file's trades took the estimate's place");
  await later();
  await store.setOpeningPosition("H", { units: 100, cost: 146000, date: "2024-01-01" });
  const r = (await store.undoImportBatch(b.id))!;
  eq(position(store, "H"), "100 units, 146000 invested", "146,000 and not 292,000: the starting position typed since stands");
  eq(`${r.putBack}|${undoneText(r)[1]}`, "0|The old starting position of “Infosys” wasn't put back: you entered a newer one, and both would count twice.", "and the screen says so");
}
{
  // The holding had another starting position all along: the estimate comes back beside it.
  const store = await newStore();
  await store.saveHolding(infy);
  await store.saveHoldingEvent(estimate);
  await store.saveHoldingEvent({ id: "e0", holdingId: "H", date: "2023-01-01", type: "opening", units: 10, amount: 9000 });
  await later();
  const s = store.getState();
  const plan = planImport(TRADES, {
    targetAccountId: "A1", targetPersonId: "p1", defaultAssetClass: "equity", defaultCurrency: "INR", holdings: s.holdings,
    events: s.holdingEvents.filter((e) => e.id === "e1"), asOf: TODAY, mineChoices: { H: "replace" },
  });
  const r = (await store.undoImportBatch((await store.applyImport(plan, { label: "x.csv" })).batch!.id))!;
  eq(`${store.getState().holdingEvents.map((e) => e.id).sort().join()}|${r.putBack}|${r.newerOpening.length}`, "e0,e1|1|0", "one from before the import isn't a newer one");
}
{
  // Two files share the March trade. While the second holds it, the starting position the first took
  // out would count those 40 twice, so it waits.
  const store = await newStore();
  await store.saveHolding(infy);
  await store.saveHoldingEvent({ ...estimate, units: 100 });
  const a = await bringHoldings(store, "a.csv", TRADES, { mineChoices: { H: "replace" } });
  const b = await bringHoldings(store, "b.csv", [TRADES[1]!, buy("INFY", "2024-05-10", 10, 1600)]);
  const r = (await store.undoImportBatch(a.id))!;
  eq(position(store, "H"), "50 units, 72000 invested", "a undone: b's 40 at 1,400 and 10 at 1,600");
  eq(
    undoneText(r).slice(1).join(" / "),
    "1 row stays: the later import “b.csv” has it too. Undo that one to take it out. / 1 entry this import had taken out isn't back yet: “b.csv” has rows in its place. Undo that one to get it back.",
    "and the screen says what is still to come back",
  );
  const rb = (await store.undoImportBatch(b.id))!;
  eq(`${position(store, "H")}|${rb.putBack}`, "100 units, 146000 invested|1", "b undone: the typed position is back as it was");
}

{
  // Typed: 10, 20, 30 and 40 units at 100. The first file has the first two and Replace takes out all
  // four; the second file brings the last two itself, so they wait for it: 100 units, not 170.
  const store = await newStore();
  await store.saveHolding(infy);
  const mine = ([["t1", "2025-01-10", 10], ["t2", "2025-02-10", 20], ["t3", "2025-04-08", 30], ["t4", "2025-05-10", 40]] as const).map(
    ([id, date, units]): HoldingEvent => ({ id, holdingId: "H", type: "buy", date, units, price: 100 }),
  );
  for (const e of mine) await store.saveHoldingEvent(e);
  const a = await bringHoldings(store, "a.csv", [buy("INFY", "2025-01-10", 10, 100), buy("INFY", "2025-02-10", 20, 100)], { mineChoices: { H: "replace" } });
  const b = await bringHoldings(store, "b.csv", [buy("INFY", "2025-04-10", 30, 100), buy("INFY", "2025-05-10", 40, 100)]);
  const r = (await store.undoImportBatch(a.id))!;
  eq(`${position(store, "H")}|${r.putBack}|${r.handedOver.map((h) => h.waiting).join()}`, "100 units, 10000 invested|2|2", "a undone: the first two are back, the two that b has wait for it");
  const rb = (await store.undoImportBatch(b.id))!;
  eq(`${position(store, "H")}|${rb.putBack}|${store.getState().holdingEvents.map((e) => e.id).sort().join()}`, "100 units, 10000 invested|2|t1,t2,t3,t4", "b undone: all four as typed");

  // Three files over the same months. The typed 20 is in b, the typed 10 only in a and c: each waits
  // for the import that has it, so with c undone the 20 isn't there twice.
  const three = await newStore();
  await three.saveHolding(infy);
  for (const e of mine.slice(0, 2)) await three.saveHoldingEvent(e);
  const [jan, feb] = [buy("INFY", "2025-01-10", 10, 100), buy("INFY", "2025-02-10", 20, 100)];
  const fa = await bringHoldings(three, "a.csv", [jan], { mineChoices: { H: "replace" } });
  const fb = await bringHoldings(three, "b.csv", [feb]);
  const fc = await bringHoldings(three, "c.csv", [{ ...jan, ref: "O1" }, { ...feb, ref: "O2" }], { alikeChoices: { H: "same" } });
  await three.undoImportBatch(fa.id);
  eq(position(three, "H"), "30 units, 3000 invested", "a undone: c has the 10, b has the 20");
  await three.undoImportBatch(fc.id);
  eq(`${position(three, "H")}|${three.getState().holdingEvents.filter((e) => e.id.startsWith("t")).map((e) => e.id).join()}`, "30 units, 3000 invested|t1", "c undone: the typed 10 is back, and the 20 is still b's");
  await three.undoImportBatch(fb.id);
  eq(`${position(three, "H")}|${three.getState().holdingEvents.map((e) => e.id).sort().join()}`, "30 units, 3000 invested|t1,t2", "b undone: both as typed");

  // Which of b's rows is a typed trade: the same kind, within four days, the same units or money, and
  // each row is one entry.
  const back = async (second: CanonicalRow[], typedToo: HoldingEvent[], since?: HoldingEvent): Promise<string> => {
    const s = await newStore();
    await s.saveHolding(infy);
    for (const e of typedToo) await s.saveHoldingEvent(e);
    const first = await bringHoldings(s, "a.csv", [buy("INFY", "2025-01-10", 1, 100)], { mineChoices: { H: "replace" } });
    if (since) await s.saveHoldingEvent(since);
    await bringHoldings(s, "b.csv", second, { mineChoices: { H: "add" } });
    await s.undoImportBatch(first.id);
    return s.getState().holdingEvents.filter((e) => typedToo.some((x) => x.id === e.id)).map((e) => e.id).sort().join() || "none";
  };
  const one = (id: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id, holdingId: "H", type: "buy", date: "2025-04-10", units: 30, price: 100, ...over });
  const theirs = [buy("INFY", "2025-04-10", 30, 100)];
  eq(await back(theirs, [one("x")]), "none", "the same trade waits");
  eq(await back(theirs, [one("x")], one("again")), "none", "also when it was typed again in between");
  eq(await back(theirs, [one("x"), one("y")]), "y", "two alike and one row: one of them is back");
  eq(await back(theirs, [one("x"), one("y", { units: 31 }), one("z", { type: "sell" })]), "y,z", "another size than the one that is the row, and a sale: other trades");
  eq(await back(theirs, [one("y", { units: 31 }), one("z", { type: "sell" })]), "z", "another size, and the row of that day is nobody else's: it waits");
  eq(await back(theirs, [one("early", { date: "2025-04-05", units: 31 }), one("y", { date: "2025-04-14", units: 31 })]), "early", "so near means four days, before it or after");
  eq(await back(theirs, [one("x", { date: "2025-05-11" })]), "none", "typed a month off, with the same units and money: the same trade");
  eq(await back(theirs, [one("x", { date: "2025-05-12" })]), "x", "further off: another one");
  eq(await back(theirs, [one("x", { date: "2025-04-15", price: 101 })]), "x", "and with the units alone, more than four days");
  eq(await back(theirs, [one("x", { units: undefined, price: undefined, amount: 3000 })]), "none", "typed as an amount of 3,000: the same money");
  eq(await back(theirs, [one("far", { date: "2025-04-13" }), one("near", { date: "2025-04-09" })]), "far", "one row, two typed trades near it: the nearest waits, the other is back");
  eq(await back([buy("INFY", "2025-04-12", 30, 100)], [one("first"), one("second", { date: "2025-04-12" })]), "first", "the one on the very day waits, not the one before it that is two days off");
  eq(await back(theirs, [one("dearer", { price: 110 }), one("exact")]), "dearer", "on one day the one with both figures the same waits");

  // The same purchase every few days: 10 units at 100 on 31 March, 10 at 105 on 2 April. March's file
  // has the first and April's the second, so once March is undone each is there once.
  const [mar, apr] = [buy("INFY", "2025-03-31", 10, 100), buy("INFY", "2025-04-02", 10, 105)];
  const lot = (id: string, date: string, price: number): HoldingEvent => ({ id, holdingId: "H", type: "buy", date, units: 10, price });
  const undoFirst = async (typedOnes: HoldingEvent[], first: CanonicalRow[], second: CanonicalRow[]): Promise<string> => {
    const s = await newStore();
    await s.saveHolding(infy);
    for (const e of typedOnes) await s.saveHoldingEvent(e);
    const march = await bringHoldings(s, "march.csv", first, { mineChoices: { H: "replace" } });
    const april = await bringHoldings(s, "april.csv", second);
    const u = (await s.undoImportBatch(march.id))!;
    const now = `${position(s, "H")}, ${u.handedOver.reduce((n, h) => n + h.waiting, 0)} waiting`;
    await s.undoImportBatch(april.id);
    return `${now} > ${s.getState().holdingEvents.map((e) => e.id).sort().join()}`;
  };
  eq(await undoFirst([lot("t1", "2025-03-31", 100)], [mar], [apr]), "20 units, 2050 invested, 0 waiting > t1", "only the first was typed: it is back, as April's file has another trade");
  eq(await undoFirst([lot("t1", "2025-03-31", 100), lot("t2", "2025-04-02", 105)], [mar], [apr]), "20 units, 2050 invested, 1 waiting > t1,t2", "both typed: the first is back, the second waits for April's file");
  eq(await undoFirst([lot("t2", "2025-04-02", 105)], [mar], [apr]), "10 units, 1050 invested, 1 waiting > t2", "only the second was typed: it waits for the file that has it on the day");
  // Two typed, 10 and 20 units. March's file has both, April's the second and one of 5. Once March is
  // undone the 10 is back, as its row is gone; the 20 is April's for now. 10 + 20 + 5 = 35 units.
  const shares = await newStore();
  await shares.saveHolding(infy);
  for (const e of mine.slice(0, 2)) await shares.saveHoldingEvent(e);
  const both = await bringHoldings(shares, "march.csv", [jan, feb], { mineChoices: { H: "replace" } });
  const more = await bringHoldings(shares, "april.csv", [feb, buy("INFY", "2025-04-20", 5, 100)]);
  const partly = (await shares.undoImportBatch(both.id))!;
  eq(`${position(shares, "H")}|${partly.putBack}|${partly.handedOver.map((h) => `${h.rows} ${h.waiting}`).join()}`, "35 units, 3500 invested|1|1 1", "only the one whose row stays waits");
  await shares.undoImportBatch(more.id);
  eq(`${position(shares, "H")}|${shares.getState().holdingEvents.map((e) => e.id).sort().join()}`, "30 units, 3000 invested|t1,t2", "and then both are as typed");
  // Typed once, on 1 April. March's file has that and the same again on the 3rd; April's the first,
  // and 5 more: 10 + 5 once March is undone.
  const [the1st, the3rd] = [buy("INFY", "2025-04-01", 10, 100), buy("INFY", "2025-04-03", 10, 100)];
  eq(await undoFirst([lot("t", "2025-04-01", 100)], [the1st, the3rd], [the1st, buy("INFY", "2025-04-20", 5, 100)]), "15 units, 1500 invested, 1 waiting > t", "the row of its own day stays, so it waits, though the one of the 3rd goes");
  // The same purchase, in another holding.
  const elsewhere = await newStore();
  await elsewhere.saveHolding(infy);
  await elsewhere.saveHoldingEvent(one("x"));
  const gone = await bringHoldings(elsewhere, "a.csv", [buy("INFY", "2025-01-10", 1, 100)], { mineChoices: { H: "replace" } });
  await bringHoldings(elsewhere, "b.csv", [buy("TCS", "2025-04-10", 30, 100)]);
  eq((await elsewhere.undoImportBatch(gone.id))!.putBack, 1, "a trade of another holding isn't it");
  // Typed on the 3rd, and in March's file on the 1st. April's has one on the 6th, and then on the 5th.
  const [first, typedDay] = [buy("INFY", "2025-04-01", 10, 100), lot("t", "2025-04-03", 100)];
  eq(await undoFirst([typedDay], [first], [buy("INFY", "2025-04-06", 10, 100)]), "20 units, 2000 invested, 0 waiting > t", "nearest to the row of the file that is undone: it was that trade");
  eq(await undoFirst([typedDay], [first], [buy("INFY", "2025-04-05", 10, 100)]), "20 units, 2000 invested, 0 waiting > t", "as near to both: also");
  // Each typed on the day it settled, two working days on: 10 units at 100, 101 and 102 on 1, 2 and 5
  // January, typed on the 1st, 4th and 7th. The first file has the 1st, the second the others:
  // 100 + 101 + 102 = 303, times 10. The 5th is nearer to what was typed on the 4th than the 2nd is.
  const [jan1, jan2, jan5] = [buy("INFY", "2025-01-01", 10, 100), buy("INFY", "2025-01-02", 10, 101), buy("INFY", "2025-01-05", 10, 102)];
  const settled = [lot("t1", "2025-01-01", 100), lot("t2", "2025-01-04", 101), lot("t3", "2025-01-07", 102)];
  eq(await undoFirst(settled, [jan1], [jan2, jan5]), "30 units, 3030 invested, 2 waiting > t1,t2,t3", "typed on the settlement day: each is there once");
  eq(await undoFirst(settled, [jan2, jan5], [jan1]), "30 units, 3030 invested, 1 waiting > t1,t2,t3", "and the other file undone");
  const all100 = (l: CanonicalRow[]): CanonicalRow[] => l.map((r) => ({ ...r, price: 100 }));
  eq(await undoFirst([lot("t1", "2025-01-03", 100), lot("t2", "2025-01-06", 100), lot("t3", "2025-01-07", 100)], all100([jan1]), all100([jan2, jan5])), "30 units, 3000 invested, 2 waiting > t1,t2,t3", "all at one price: the run is paired in its order");
  // Prices typed without the paise: 100.6, 101.4 and 102.2 as 101, 101 and 102. The first comes back as
  // typed: 1010 + 1014 + 1022.
  const paise = [buy("INFY", "2025-01-01", 10, 100.6), buy("INFY", "2025-01-02", 10, 101.4), buy("INFY", "2025-01-05", 10, 102.2)];
  eq(await undoFirst([lot("t1", "2025-01-02", 101), lot("t2", "2025-01-05", 101), lot("t3", "2025-01-06", 102)], paise.slice(0, 1), paise.slice(1)), "30 units, 3046 invested, 2 waiting > t1,t2,t3", "typed a day late with rounded prices: also once each");
  // An order the broker filled in two parts, 6 and 4, and the other way round.
  const [march, april] = [buy("INFY", "2025-03-10", 10, 100), buy("INFY", "2025-04-10", 10, 100)];
  const parts = [buy("INFY", "2025-04-10", 6, 100), buy("INFY", "2025-04-10", 4, 100)];
  const typedParts = [{ ...lot("t2", "2025-04-10", 100), units: 6 }, { ...lot("t3", "2025-04-10", 100), units: 4 }];
  eq(await undoFirst([lot("t1", "2025-03-10", 100), lot("t2", "2025-04-10", 100)], [march], parts), "20 units, 2000 invested, 1 waiting > t1,t2", "one trade that is two rows there: it waits, as it is there already");
  eq(await undoFirst([lot("t1", "2025-03-10", 100), ...typedParts], [march], [april]), "20 units, 2000 invested, 2 waiting > t1,t2,t3", "typed in two parts, one row there: both wait");
  eq(await undoFirst([lot("t1", "2025-03-10", 100), lot("t2", "2025-04-10", 100)], [march, ...parts], [buy("INFY", "2025-04-12", 5, 100)]), "25 units, 2500 invested, 0 waiting > t1,t2", "the parts go with this undo, and a row further off is there: it is back");
  // 30 units held on 1 May, typed as a starting position. The files have what they were: 20 and 10.
  const start: HoldingEvent = { id: "o", holdingId: "H", type: "opening", date: "2025-05-01", units: 30, amount: 3000 };
  eq(await undoFirst([start], [march, buy("INFY", "2025-03-20", 10, 100)], [april]), "10 units, 1000 invested, 1 waiting > o", "a starting position waits while another file has rows of the holding");
  eq(await undoFirst([{ ...start, date: "2025-01-01" }], [march, buy("INFY", "2025-03-20", 10, 100)], [april]), "10 units, 1000 invested, 1 waiting > o", "whatever its date, as it can be a rough one");
}
{
  // An import takes out a row of an earlier one, as the file shows it as cancelled. A later file has
  // the same units two days on: another trade, so the row is back at once. On the same day it waits.
  const seen = async (day: string): Promise<string> => {
    const s = await newStore();
    await s.saveHolding(infy);
    const r = buy("INFY", "2025-04-10", 10, 100);
    await bringHoldings(s, "a.csv", [r]);
    const b = await bringHoldings(s, "b.csv", [buy("INFY", "2025-01-10", 1, 100)], { voided: [r] });
    eq(position(s, "H"), "1 units, 100 invested", "the cancelled one is out");
    await bringHoldings(s, "c.csv", [buy("INFY", day, 10, 101)]);
    return `${(await s.undoImportBatch(b.id))!.putBack} ${position(s, "H")}`;
  };
  eq(await seen("2025-04-12"), "1 20 units, 2010 invested", "two days on: both count");
  eq(await seen("2025-04-10"), "0 10 units, 1010 invested", "on the day itself: once");
  // The cancelled purchase is in a second file too: with the first one undone it is that one's, so it
  // comes back when the file that cancelled it is undone.
  const s = await newStore();
  await s.saveHolding(infy);
  const r = buy("INFY", "2025-04-10", 10, 100);
  const first = await bringHoldings(s, "a.csv", [r]);
  const second = await bringHoldings(s, "a-b.csv", [r, buy("INFY", "2025-02-10", 2, 100)]);
  const cancels = await bringHoldings(s, "b.csv", [buy("INFY", "2025-01-10", 1, 100)], { voided: [r] });
  await s.undoImportBatch(first.id);
  eq(position(s, "H"), "3 units, 300 invested", "still cancelled");
  await s.undoImportBatch(cancels.id);
  eq(position(s, "H"), "12 units, 1200 invested", "no file cancels it any more, and the second one has it");
  await s.undoImportBatch(second.id);
  eq(s.getState().holdingEvents.length, 0, "and it goes with that one");
  // A later file brings two cancelled rows again. Once the file that cancelled them is undone they are the first
  // one's, as they were: 10 + 5 units at 100, and the later file only has its own 2 to take out.
  const rows = [r, buy("INFY", "2025-04-11", 5, 100)];
  const had = await bringHoldings(s, "a.csv", rows);
  const without = await bringHoldings(s, "b.csv", [buy("INFY", "2025-01-10", 1, 100)], { voided: rows });
  const more = await bringHoldings(s, "c.csv", [...rows, buy("INFY", "2025-06-10", 2, 100)]);
  eq(position(s, "H"), "18 units, 1800 invested", "brought again");
  await s.undoImportBatch(without.id);
  await s.undoImportBatch(more.id);
  eq(position(s, "H"), "15 units, 1500 invested", "the first file's trades stay while that import is there");
  await s.undoImportBatch(had.id);
  eq(s.getState().holdingEvents.length, 0, "and go with it");
  // Brought again, deleted by hand, and brought once more: the last file is what brought it.
  await bringHoldings(s, "a.csv", [r]);
  const voids = await bringHoldings(s, "b.csv", [buy("INFY", "2025-01-10", 1, 100)], { voided: [r] });
  await bringHoldings(s, "c.csv", [r]);
  await s.deleteHoldingEvent(s.getState().holdingEvents.find((e) => e.units === 10)!.id);
  const last = await bringHoldings(s, "d.csv", [r]);
  await s.undoImportBatch(voids.id);
  eq(position(s, "H"), "10 units, 1000 invested", "the cancelling file undone");
  eq((await s.undoImportBatch(last.id))?.events, 1, "and the last one takes out what it brought");
  eq(s.getState().holdingEvents.length, 0, "so it is deleted, as before that file");

  // Files with that trade ("+"), files that show it as cancelled ("x"), undone ones ("-"), one whose record is too
  // old ("!"), and the trade deleted by hand ("del"). Is it there at the end?
  const trade = async (steps: string): Promise<boolean> => {
    const db = createMemoryStorage(SCHEMA);
    const store = await newStore(db);
    await store.saveHolding(infy);
    const made = new Map<string, string>();
    const there = (): boolean => store.getState().holdingEvents.some((e) => e.units === 10);
    for (const step of steps.split(" ")) {
      await later();
      const [what, name] = [step[0], step.slice(1)];
      if (step === "del") await store.deleteHoldingEvent(store.getState().holdingEvents.find((e) => e.units === 10)!.id);
      else if (what === "-") await store.undoImportBatch(made.get(name)!);
      else if (what === "!") await db.batch([{ collection: Collections.importBatches, op: "delete", id: made.get(name)! }]);
      else if (what === "+") made.set(name, (await bringHoldings(store, `${name}.csv`, [r, ...(name === "more" ? [buy("INFY", "2025-02-10", 2, 100)] : [])])).id);
      else made.set(name, (await bringHoldings(store, `${name}.csv`, [buy("INFY", "2025-01-10", 1, 100)], { voided: [r] })).id);
    }
    return there();
  };
  eq(await trade("+a xb +c del -a -b"), false, "deleted by hand after a later file brought it again: undoing the cancelling one doesn't bring it back");
  eq(await trade("+a +more xb +c -a -b -c"), true, "the second file that had it before it was cancelled still has it");
  eq(await trade("+a xb +c xd +e -c -d -e"), false, "cancelled by an older file too: it was the last one that brought it");
  eq(await trade("+a !a xb +c xd -c -d -b"), true, "and it is back with the first cancelling one, also when nothing says who brought it before");
}
{
  // Said here to be the entry typed by hand; on the other device imported as another payment, and
  // brought here by a sync. Undone here, the row says that it is itself, without counting as edited.
  const X = "imptxn:A1:2026-01-05|expense|500|||Shop#0";
  const db = createMemoryStorage(SCHEMA);
  const store = await newStore(db);
  const old = "2026-01-06T00:00:00.000Z";
  const typedOne: Transaction = { id: "t", date: "2026-01-05", type: "expense", accountId: "A1", personId: "p1", amount: 500, currency: "INR", updatedAt: old };
  await store.saveTransaction(typedOne);
  const b = await bring(store, "jan.csv", "Date,Note,Amount\n2026-01-05,Shop,-500\n");
  eq(store.getState().transactions[0]!.importedAs?.join(), X, "the typed one stands for the row");
  await store.saveTransaction({ ...typedOne, id: X, note: "Shop", importedAs: ["other"] });
  const times = (s = store): string => s.getState().transactions.map((t) => `${t.id === X ? "row" : t.id} ${t.importedAs?.join().replace(X, "row") ?? "-"}`).sort().join();
  const at = store.getState().transactions.find((t) => t.id === X)!.updatedAt;
  await store.undoImportBatch(b.id);
  eq(times(), "row other,row,t -", "the mark is gone, and the row says that it is itself");
  eq(times(await createPortfolioStore(db)), "row other,row,t -", "saved like that");
  eq(store.getState().transactions.find((t) => t.id === X)!.updatedAt, at, "its edit time stays, so a deletion on the other device is still suggested");

  const inv = await newStore();
  await inv.saveHolding(infy);
  await inv.saveHoldingEvent({ id: "d", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  const c = await bringHoldings(inv, "c.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }], { alikeChoices: { H: "same" } });
  const row = inv.getState().holdingEvents[0]!.importedAs![0]!;
  await inv.saveHoldingEvent({ id: row, holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  const was = inv.getState().holdingEvents.map((e) => e.editedAt).join();
  await later();
  await inv.undoImportBatch(c.id);
  const now = inv.getState().holdingEvents;
  eq(`${now.find((e) => e.id === "d")!.importedAs}|${now.find((e) => e.id === row)!.importedAs?.join() === row}|${now.map((e) => e.editedAt).join() === was}`, "undefined|true|true", "the same for an entry of a holding, and neither counts as edited");
}

section("[undo] BUG-23: the value typed for what a sale left goes and comes with the sale");
{
  // A flat entered with its cost, 100,000. A file brings the sale of a part, 60,000. The person opens that sale and
  // types what is left: 40,000, and corrects it later to 45,000.
  const lake: Holding = { id: "L", name: "Lake Flat", personId: "p1", accountId: "A1", assetClass: "realestate", currency: "INR", incomeMode: "accumulating", ticker: "LAKE" };
  const sell: CanonicalRow = { action: "sell", date: "2026-05-01", symbol: "LAKE", amount: 60000 };
  const setUp = async (): Promise<{ s: PortfolioStore; b: ImportBatch; sale: string }> => {
    const s = await newStore();
    await s.saveHolding(lake);
    await s.saveHoldingEvent({ id: "cost", holdingId: "L", type: "opening", date: "2025-01-10", amount: 100000 });
    await s.saveHoldingEvent({ id: "march", holdingId: "L", type: "valuation", date: "2026-05-02", amount: 90000 });
    const b = await bringHoldings(s, "broker.csv", [sell], { mineChoices: { L: "add" } });
    const sale = s.getState().holdingEvents.find((e) => e.type === "sell")!;
    await s.saveTogether({ holdingEvents: [sale, { id: newRestId(sale.id), holdingId: "L", type: "valuation", date: TODAY, amount: 40000 }] });
    return { s, b, sale: sale.id };
  };
  const value = (s: PortfolioStore): string => `${currentHoldingValue(s.getState().holdingEvents)}|${s.getState().holdingEvents.map((e) => e.type).sort().join()}`;
  {
    const { s, b } = await setUp();
    eq(value(s), "40000|opening,sell,valuation,valuation", "40,000 is left");
    const restsOf = async (x: ImportBatch) => planUndo(x, await s.listImportBatches(), s.getState(), s.getState().settings.importAliases, { now: new Date().toISOString(), today: TODAY })?.result.rests;
    eq(
      undoQuestion(b, await restsOf(b)),
      `Undo the import “broker.csv”? This takes out what it added (1 investment transaction), including rows you edited since, takes out what you typed for the rest after its sales (₹40,000 for ${formatDate(TODAY)}) and forgets which of your holdings the file's names are. Rows that a later import on this device has too stay, until you undo that one.`,
      "the question names it",
    );
    const r = (await s.undoImportBatch(b.id))!;
    eq(value(s), "90000|opening,valuation", "the import undone: the sale and the 40,000 are gone, and the 90,000 typed before is the whole flat's again");
    eq(text(r), `Import undone. Took out 1 investment transaction. / Also took out the value of ₹40,000 for ${formatDate(TODAY)} in “Lake Flat”, typed for what was left after a sale of this import.`, "and that is said");
  }
  {
    // A later file has the sale too: it stays, and so does what is left. Undone as well: both go.
    const { s, b } = await setUp();
    const again = await bringHoldings(s, "again.csv", [sell, { action: "dividend", date: "2026-06-01", symbol: "LAKE", amount: 10 }], { mineChoices: { L: "add" } });
    const asked = async ({ id }: ImportBatch): Promise<boolean> => {
      const kept = await s.listImportBatches();
      const x = kept.find((k) => k.id === id)!;
      return undoQuestion(x, planUndo(x, kept, s.getState(), s.getState().settings.importAliases, { now: new Date().toISOString(), today: TODAY })!.result.rests).includes("typed for the rest");
    };
    eq(await asked(b), false, "a later file has the sale too: the question doesn't name a value that stays");
    eq((await s.undoImportBatch(b.id))!.rests.length, 0, "the sale stays with the later import, and so does its rest");
    eq(await asked(again), true, "and that of the later one does");
    eq(s.getState().holdingEvents.filter((e) => saleOfRest(e)).length, 1, "(it is there)");
    eq((await s.undoImportBatch(again.id))!.rests.length, 1, "undone too: now it goes");
    eq(value(s), "90000|opening,valuation", "and nothing of the sale is left");
  }
  {
    // A later file shows the sale as cancelled: it never was, so nothing was "left" either. Undo brings both back.
    const { s, b } = await setUp();
    const plan = planImport([], { targetAccountId: "A1", targetPersonId: "p1", defaultAssetClass: "equity", defaultCurrency: "INR", holdings: s.getState().holdings, events: s.getState().holdingEvents, asOf: TODAY, voided: [sell] });
    eq(plan.holdings[0]!.voided.map((e) => `${e.type} ${e.amount}`).join(), "sell 60000,valuation 40000", "the review lists both");
    eq(`${plan.holdings[0]!.after.value}`, "90000", "and shows the 90,000 that counts then");
    const cancels = await bringHoldings(s, "cancels.csv", [], { voided: [sell] });
    eq(value(s), "90000|opening,valuation", "both are taken out");
    await later();
    await s.undoImportBatch(cancels.id);
    eq(value(s), "40000|opening,sell,valuation,valuation", "and both are back with the undo");
    // The first import undone while the cancelling one is there: the sale isn't its any more, nor the rest.
    const { s: t, b: first } = await setUp();
    const out = await bringHoldings(t, "cancels.csv", [], { voided: [sell] });
    await t.undoImportBatch(first.id);
    await t.undoImportBatch(out.id);
    eq(value(t), "90000|opening,valuation", "undone in the other order: no rest comes back without its sale");
    void b;
  }
  {
    // The person lets a file's trades replace the ones they typed. Their value of what is left stays; the undo brings their sale back, and the two are one again.
    const s = await newStore();
    await s.saveHolding(lake);
    await s.saveHoldingEvent({ id: "cost", holdingId: "L", type: "opening", date: "2025-01-10", amount: 100000 });
    await s.saveTogether({ holdingEvents: [{ id: "mine", holdingId: "L", type: "sell", date: "2026-05-02", amount: 60000 }, { id: newRestId("mine"), holdingId: "L", type: "valuation", date: TODAY, amount: 40000 }] });
    const b = await bringHoldings(s, "all.csv", [{ action: "buy", date: "2025-01-10", symbol: "LAKE", amount: 100000 }, sell], { mineChoices: { L: "replace" }, alikeChoices: { L: "different" } });
    eq(value(s), "40000|buy,sell,valuation", "replaced: the 40,000 is still what is left after the file's sale");
    await s.undoImportBatch(b.id);
    eq(value(s), "40000|opening,sell,valuation", "undone: as it was");
    await s.deleteHoldingEvent("mine");
    eq(value(s), "null|opening", "and the sale still takes its rest along");
  }
}

section("[undo] a file's name for a holding, and trades matched to ones that are here");
{
  // A holding bought by hand, called INFY in the broker's file.
  const start = async (): Promise<PortfolioStore> => {
    const store = await newStore();
    await store.saveHolding({ id: "H", name: "Infosys", assetClass: "equity", currency: "INR", personId: "p1", accountId: "A1", ticker: "INFY" });
    return store;
  };
  const known = (store: PortfolioStore): string => `${store.getState().holdings[0]!.importSymbols ?? "none"}|${store.getState().holdingEvents.length}`;
  const [one, two] = [[buy("INFY", "2024-01-10", 60, 1500)], [buy("INFY", "2024-01-10", 60, 1500), buy("INFY", "2024-02-10", 5, 1600)]];
  let store = await start();
  const only = await bringHoldings(store, "a.csv", one);
  eq(known(store), "INFY|1", "the import keeps the file's name on the holding");
  await store.undoImportBatch(only.id);
  eq(known(store), "none|0", "undone: the name is forgotten with the trade");
  store = await start();
  const [a, b] = [await bringHoldings(store, "a.csv", one), await bringHoldings(store, "b.csv", two)];
  await store.undoImportBatch(a.id);
  eq(known(store), "INFY|2", "a later import has rows in the holding: name and rows stay");
  await store.undoImportBatch(b.id);
  eq(known(store), "none|0", "until that one is undone too");
  // A dividend typed by hand that the file has too: the same.
  store = await start();
  await store.saveHoldingEvent({ id: "mine", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  const same = await bringHoldings(store, "c.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }], { alikeChoices: { H: "same" } });
  eq(`${store.getState().holdingEvents[0]!.importedAs?.length}|${importSummary(same)}`, "1|1 entry matched to the file", "the typed one stands for the row, and the history says so");
  await store.undoImportBatch(same.id);
  eq(`${known(store)}|${store.getState().holdingEvents[0]!.importedAs}`, "none|1|undefined", "undone: the typed one is as it was");
  eq(importSummary({ ...same, changedEvents: undefined, changedHoldings: [{ id: "H", from: {}, to: {} }] }), "1 holding matched to the file", "an import that only said which holding it is");
}

section("[undo] which row stands for an entry that was taken out");
{
  let n = 0;
  /** A trade on a day of March 2026: 10 units at 100 unless said otherwise. */
  const trade = (day: number, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: `e${n++}`, holdingId: "H", type: "buy", date: `2026-03-${String(day).padStart(2, "0")}`, units: 10, price: 100, ...over });
  /** Whose row each entry waits for ("-": none, it comes back). "own" rows go with the undo. */
  const waits = (taken: HoldingEvent[], rows: [HoldingEvent, string][]): string => {
    const found = standIns(taken, new Map(rows.map(([r, whose]) => [r, whose === "own" ? null : whose])), ["old", "new"]);
    return taken.map((e) => found.get(e) ?? "-").join();
  };
  eq(`${waits([trade(10)], [[trade(8), "own"], [trade(12), "old"]])} ${waits([trade(10)], [[trade(8), "old"], [trade(12), "own"]])}`, "- old", "two days before or after: typed after it was made, so it is the row before");
  // 10 units typed at 101 = 1,010. One row has the 10 units, at 100; another cost 1,010, for 5 units.
  eq(waits([trade(10, { price: 101 })], [[trade(10), "own"], [trade(10, { units: 5, price: 202 }), "old"]]), "-", "the same units say more than the same amount");
  // A fund's units typed as 12.35 of 12.3457: the 5,000 shows which row it is, not the nearer one.
  eq(waits([trade(10, { units: 12.35, price: undefined, amount: 5000 })], [[trade(8, { units: 12.3457, price: undefined, amount: 5000 }), "own"], [trade(9, { units: 1, price: 700 }), "old"]]), "-", "the same amount, with units that were rounded");
  // An entry from another file is on the very same day, and of two rows there its own is the one alike.
  const imported = trade(10, { id: "import:H:h:2026-03-10|buy|10|100|#0" });
  eq(`${waits([imported], [[trade(10), "own"], [trade(10, { units: 5 }), "old"]])} ${waits([imported], [[trade(11), "old"]])}`, "- -", "an entry of another file: only the row of its day, and the one alike");
  eq(waits([imported], [[trade(10, { units: 4 }), "old"], [trade(10, { units: 6 }), "old"]]), "old", "and two parts of it on that day");
  // Starting positions and corrections aren't trades: they wait for the first import with rows there.
  const start = trade(1, { type: "opening" });
  const fix = trade(2, { type: "adjustment", units: undefined, price: undefined, amount: 30 });
  eq(waits([start, fix], [[trade(20), "new"], [trade(25), "old"]]), "old,old", "a starting position and a correction wait for the oldest import that has rows there");
  eq(waits([start, fix], [[trade(20), "own"], [trade(25, { type: "dividend", units: undefined, price: undefined, amount: 30 }), "old"]]), "-,-", "a dividend says nothing about how many there are");
  eq(waits([start], [[trade(20, { holdingId: "J" }), "old"]]), "-", "nor do rows of another holding");
}

section("[undo] BUG-105: a remembered name goes back to what it was");
{
  const store = await newStore();
  const [hdfc, sbi, food] = [aliasKey("account", "HDFC"), aliasKey("account", "SBI"), aliasKey("category", "Food")];
  await store.saveAccount(bank("A2", "Wrong"));
  await store.saveCategory({ id: "C1", name: "Groceries" });
  await store.saveSettings({ importAliases: { [hdfc]: { id: "A1", name: "Salary bank" }, other: { name: "Kept" } } });
  const a = await bring(store, "a.csv", JAN, {}, { aliases: { [hdfc]: { id: "A2", name: "Wrong" }, [sbi]: { id: "A2", name: "Wrong" }, [food]: { id: "C1", name: "Groceries" } } });
  eq([hdfc, sbi, food].map((k) => store.getState().settings.importAliases![k]?.id).join(), "A2,A2,C1", "the import remembers all three");
  await store.saveSettings({ importAliases: { [food]: { name: "Eating" } } });
  await store.undoImportBatch(a.id);
  const now = store.getState().settings.importAliases!;
  eq(
    JSON.stringify([now[hdfc], now[sbi] ?? null, now[food], now.other]),
    '[{"id":"A1","name":"Salary bank"},null,{"name":"Eating"},{"name":"Kept"}]',
    "back to the one before, forgotten when there was none, and one changed since is left",
  );
}
{
  // Two imports filed one name the same way: it is remembered until both are undone.
  const store = await newStore();
  const k = aliasKey("account", "HDFC");
  const filed = { [k]: { id: "A1", name: "Salary bank" } };
  const a = await bring(store, "a.csv", JAN, {}, { aliases: filed });
  const b = await bring(store, "b.csv", FEB, {}, { aliases: filed });
  await store.undoImportBatch(a.id);
  eq(store.getState().settings.importAliases![k]?.name, "Salary bank", "the second import filed it so too");
  await store.undoImportBatch(b.id);
  eq(store.getState().settings.importAliases![k], undefined, "both undone: forgotten");
}
{
  // Nothing of the import is left but the wrong name: undo still forgets it.
  const store = await newStore();
  const k = aliasKey("account", "HDFC");
  const a = await bring(store, "a.csv", JAN, {}, { aliases: { [k]: { id: "A1", name: "Wrong" } } });
  for (const t of store.getState().transactions) await store.deleteTransaction(t.id);
  const r = await store.undoImportBatch(a.id);
  eq(`${r === null}|${store.getState().settings.importAliases![k]}`, "false|undefined", "rows all deleted by hand, the name still goes");
}

section("[undo] entries an import changed or took out, and entries of one that another changed");
const txn = (id: string, over: Partial<Transaction> = {}): Transaction => ({ id, date: "2026-01-05", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "2026-01-05T00:00:00.000Z", ...over });
const rec = (id: string, n: number, over: Partial<ImportBatch> = {}): ImportBatch => ({ id, createdAt: `2026-12-0${n}T10:00:00.000Z`, label: `${id}.csv`, createdHoldingIds: [], addedEventIds: [], replacedOpenings: [], counts: { holdings: 0, events: 0 }, ...over });
const records = (over: Partial<UndoRecords> = {}): UndoRecords => ({ people: [{ id: "p1", name: "Asha" }], accounts: [bank("A1", "Salary bank")], categories: [], transactions: [], holdings: [], holdingEvents: [], ...over });
const STAMP = { now: "2026-12-20T10:00:00.000Z", today: "2026-12-20" };
/** Undo each in turn, as the store does, and give the records at the end. */
const undoAll = (order: string[], batches: ImportBatch[], start: UndoRecords): UndoRecords => {
  let [live, now] = [batches, start];
  for (const id of order) {
    const plan = planUndo(live.find((b) => b.id === id)!, live, now, undefined, STAMP);
    if (!plan) throw new Error(`nothing to undo for ${id}`);
    now = plan.after;
    const puts = new Map(plan.ops.flatMap((o) => (o.op === "put" && o.collection === Collections.importBatches ? [[o.value.id, fromStored(o.value as StoredImport)] as const] : [])));
    live = live.filter((b) => b.id !== id).map((b) => puts.get(b.id) ?? b);
  }
  return now;
};
const shape = (r: UndoRecords): string => r.transactions.map((t) => `${t.id}:${t.type}${t.importedAs ? `[${t.importedAs.join()}]` : ""}`).sort().join(" ");
{
  // Import A added r as money in. Import B turned it round to money out.
  const batches = [rec("A", 1, { addedTransactionIds: ["r"] }), rec("B", 2, { addedTransactionIds: ["s"], changedTransactions: [{ id: "r", from: { type: "income" }, to: { type: "expense" } }] })];
  const start = records({ transactions: [txn("r"), txn("s")] });
  eq(shape(undoAll(["A"], batches, start)), "r:expense s:expense", "A undone: r stays as B set it, since B's file has it");
  eq(shape(undoAll(["A", "B"], batches, start)), "", "then B: both go");
  eq(shape(undoAll(["B"], batches, start)), "r:income", "B undone first: r is as A brought it");
  eq(shape(undoAll(["B", "A"], batches, start)), "", "then A: nothing is left");
}
{
  // An entry typed by hand, matched to A's file and then to B's, and turned round by A.
  const start = records({ transactions: [txn("mine", { type: "income", importedAs: ["x", "y"], updatedAt: "2026-12-02T10:00:00.000Z" })] });
  const batches = [
    rec("A", 1, { changedTransactions: [{ id: "mine", from: { type: "expense", importedAs: null }, to: { type: "income", importedAs: ["x"] } }] }),
    rec("B", 2, { changedTransactions: [{ id: "mine", from: { importedAs: ["x"] }, to: { importedAs: ["x", "y"] } }] }),
  ];
  eq(shape(undoAll(["A", "B"], batches, start)), "mine:expense", "A then B: as it was typed");
  const b = undoAll(["B"], batches, start);
  eq(`${shape(b)}|${b.transactions[0]!.updatedAt}|${b.transactions[0]!.author}`, "mine:income[x]|2026-12-02T10:00:00.000Z|undefined", "B alone: only B's mark goes, which is no edit of the entry");
  eq(shape(undoAll(["B", "A"], batches, start)), "mine:expense", "B then A: as it was typed");
  const passed = planUndo(batches[0]!, batches, start, undefined, STAMP)!.result;
  eq(text(passed), "Import undone. / 1 entry stays as this import changed it: the later import “B.csv” has it too. Undo that one to set it back.", "A's change is told as B's now");
  // Set to another type by hand between the two: it goes back to that, not further.
  const byHand = [batches[0]!, rec("B", 2, { changedTransactions: [{ id: "mine", from: { type: "transfer" }, to: { type: "expense" } }] })];
  eq(shape(undoAll(["A", "B"], byHand, records({ transactions: [txn("mine", { type: "expense", importedAs: ["x"] })] }))), "mine:transfer", "what a person set between the two imports is what comes back");
}
{
  // B made a transfer of A's payment. A person then changed it, before B is undone.
  const from = { type: "income", accountId: "Card", transferToAccountId: null, personId: "p1", categoryId: "c1", importedAs: null };
  const to = { type: "transfer", accountId: "Bank", transferToAccountId: "Card", personId: "shared", categoryId: null, importedAs: ["x"] };
  const made: Transaction = txn("r", { type: "transfer", accountId: "Bank", transferToAccountId: "Card", personId: "shared", importedAs: ["x"] });
  const undone = (over: Partial<Transaction>): string => {
    const start = records({ accounts: ["Bank", "Card", "Other"].map((id) => bank(id, id)), categories: [{ id: "c1", name: "Food", kind: "expense" }], transactions: [{ ...made, ...over }] });
    const plan = planUndo(rec("B", 2, { changedTransactions: [{ id: "r", from, to }] }), [], start, undefined, STAMP)!;
    const t = plan.after.transactions[0]!;
    return `${t.type} ${t.accountId}>${t.transferToAccountId} ${t.personId} ${t.categoryId} ${t.amount} ${t.importedAs}|${plan.result.changedBack}|${plan.result.madeOther}`;
  };
  eq(undone({}), "income Card>undefined p1 c1 100 undefined|1|0", "nothing changed since: as it was before B");
  eq(undone({ amount: 90, note: "half" }), "income Card>undefined p1 c1 90 undefined|1|0", "another amount: what it is goes back, the amount stays");
  eq(undone({ accountId: "Other" }), "transfer Other>Card shared undefined 100 undefined|0|1", "paid from another account since: still a whole transfer, without B's mark");
  eq(undone({ transferToAccountId: "Other" }), "transfer Bank>Other shared undefined 100 undefined|0|1", "paid to another account");
  eq(undone({ type: "expense", transferToAccountId: undefined }), "expense Bank>undefined shared undefined 100 undefined|0|1", "made an expense: it isn't half an income");
  eq(text({ ...planUndo(rec("B", 2, { changedTransactions: [{ id: "r", from, to }] }), [], records({ transactions: [{ ...made, accountId: "Other" }] }), undefined, STAMP)!.result }), "Import undone. / 1 entry this import had changed stays as it is: you changed the kind or the account since.", "and the screen says so");
}
{
  // The same with entries of a holding.
  const e = (over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "e", holdingId: "H", type: "buy", date: "2024-01-10", units: 60, price: 1500, ...over });
  const start = records({ holdings: [infy], holdingEvents: [e({ importedAs: ["x"] })] });
  const plan = planUndo(rec("A", 1, { changedEvents: [{ id: "e", from: { importedAs: null }, to: { importedAs: ["x"] } }] }), [], start, undefined, STAMP)!;
  eq(`${JSON.stringify(plan.after.holdingEvents[0])}|${plan.result.changedBack}`, `${JSON.stringify(e())}|1`, "a matched trade loses the mark and nothing else");
}
{
  // A took out a balance correction because its rows explain it.
  const correction = txn("c", { type: "correction", amount: 1400, lowersBalance: true, categoryId: "gone", personId: "gone", sharedWith: ["p1", "gone"] });
  const batches = [rec("A", 1, { addedTransactionIds: ["r", "s"], removedTransactions: [correction] }), rec("B", 2, { alreadyThere: ["s"], addedTransactionIds: ["t"] })];
  const only = planUndo(batches[0]!, [batches[0]!], records({ transactions: [txn("r"), txn("s")] }), undefined, STAMP)!;
  const back = only.after.transactions[0]!;
  eq(`${shape(only.after)}|${back.amount}|${back.updatedAt}|${only.result.putBack}`, `c:correction|1400|${STAMP.now}|1`, "undone: the correction is back, with the time of the undo, so a merge keeps it");
  eq(`${back.categoryId}|${back.personId}|${back.sharedWith?.join()}`, "undefined|shared|p1", "without a category or people that no longer exist");
  const start = records({ transactions: [txn("r"), txn("s"), txn("t")] });
  eq(shape(undoAll(["A"], batches, start)), "s:expense t:expense", "while B has one of the rows the correction waits");
  eq(shape(undoAll(["A", "B"], batches, start)), "c:correction", "and comes back once B is undone too");
  eq(shape(undoAll(["A"], [batches[0]!], records({ transactions: [txn("r"), txn("c", { type: "income" })] }))), "c:income", "one that exists again isn't written over");
  eq(shape(undoAll(["A"], [batches[0]!], records({ accounts: [], transactions: [txn("r")] }))), "", "nor put on an account that is gone");
}
{
  // B took out a row A had brought, and one A had turned round.
  const batches = [
    rec("A", 1, { addedTransactionIds: ["r"], changedTransactions: [{ id: "m", from: { type: "expense" }, to: { type: "income" } }] }),
    rec("B", 2, { addedTransactionIds: ["n"], removedTransactions: [txn("r"), txn("m", { type: "income" })] }),
  ];
  const start = records({ transactions: [txn("n")] });
  eq(shape(undoAll(["A", "B"], batches, start)), "m:expense", "A then B: A's row doesn't come back, the other one does as it was typed");
  eq(shape(undoAll(["B", "A"], batches, start)), "m:expense", "B then A: the same");
}
{
  // The same when B took out nothing but the one A had turned round.
  const batches = [
    rec("A", 1, { changedTransactions: [{ id: "m", from: { type: "expense" }, to: { type: "income" } }] }),
    rec("B", 2, { addedTransactionIds: ["n"], removedTransactions: [txn("m", { type: "income" })] }),
  ];
  eq(shape(undoAll(["A", "B"], batches, records({ transactions: [txn("n")] }))), "m:expense", "it comes back as it was typed, not as A had made it");
}
{
  // A put trades in place of a typed one. B then took A's trade out and put its own in, of 7 units.
  const ev = (id: string, units: number): HoldingEvent => ({ id, holdingId: "H", type: "buy", date: "2024-01-10", units, price: 10 });
  const batches = [rec("A", 1, { addedEventIds: ["a"], replacedOpenings: [ev("typed", 5)] }), rec("B", 2, { addedEventIds: ["b"], replacedOpenings: [ev("a", 5)] })];
  const start = records({ holdings: [infy], holdingEvents: [ev("b", 7)] });
  const left = (r: UndoRecords): string => r.holdingEvents.map((e) => e.id).join();
  eq(left(undoAll(["A"], batches, start)), "b", "A undone: the typed trade waits, as B's stands in its place");
  eq(`${left(undoAll(["A", "B"], batches, start))}|${left(undoAll(["B", "A"], batches, start))}`, "typed|typed", "both undone, in either order: only the typed one");
  // B only took one out (a cancelled trade) and has none of its own there: nothing to wait for.
  const cancelled = [batches[0]!, rec("B", 2, { replacedOpenings: [ev("a", 5)] })];
  eq(left(undoAll(["A"], cancelled, records({ holdings: [infy] }))), "typed", "a later file that only cancelled a trade doesn't hold it back");
}
{
  // A made the holding. A trade typed in it was taken out by B, and B's own row was deleted by hand.
  // Only B's record still needs the holding: it has to be there for the typed trade to come back to.
  const typed: HoldingEvent = { id: "typed", holdingId: "H", type: "buy", date: "2024-01-10", units: 40, price: 100 };
  const batches = [
    rec("A", 1, { addedEventIds: ["a"], createdHoldingIds: ["H"], createdRecords: [infy] }),
    rec("B", 2, { addedEventIds: ["b"], replacedOpenings: [typed] }),
  ];
  const start = records({ holdings: [infy], holdingEvents: [{ ...typed, id: "a" }] });
  const a = undoAll(["A"], batches, start);
  eq(`${names(a.holdings)}|${a.holdingEvents.length}`, `${infy.name}|0`, "A undone: the holding stays for B's record");
  const end = undoAll(["A", "B"], batches, start);
  eq(`${names(end.holdings)}|${end.holdingEvents.map((e) => e.id).join()}`, `${infy.name}|typed`, "then B: the typed trade is back, in its holding");
  // The same for a correction B took out, on an account A made.
  const made = bank("imp", "HDFC");
  const two = [
    rec("A", 1, { addedTransactionIds: ["r"], createdAccountIds: ["imp"], createdRecords: [made] }),
    rec("B", 2, { addedTransactionIds: ["s"], removedTransactions: [txn("c", { type: "correction", accountId: "imp" })] }),
  ];
  const undone = undoAll(["A", "B"], two, records({ accounts: [bank("A1", "Salary bank"), made], transactions: [txn("r", { accountId: "imp" })] }));
  eq(`${names(undone.accounts)}|${shape(undone)}`, "HDFC,Salary bank|c:correction", "the account stays, and the correction is back on it");
}
{
  // An account made from the file has the same id each time. Deleted by hand and made again by B,
  // it is B's.
  const made = bank("imp", "HDFC");
  const batches = [rec("A", 1, { addedTransactionIds: ["r"], createdAccountIds: ["imp"], createdRecords: [made] }), rec("B", 2, { addedTransactionIds: ["s"], createdAccountIds: ["imp"], createdRecords: [made] })];
  const start = records({ accounts: [bank("A1", "Salary bank"), made], transactions: [txn("s", { accountId: "imp" })] });
  const a = planUndo(batches[0]!, batches, start, undefined, STAMP);
  eq(a, null, "A undone: nothing of it is left, and B's account and record stay as they are");
  eq(names(undoAll(["B"], batches, start).accounts), "Salary bank", "B undone: it goes");
}

section("[undo] a bill paid by hand, and the card's own auto-pay (BUG-93)");
{
  // 100,000 in the bank, and a card bill of 5,000 typed on 15 October. The card's auto-pay pays the
  // statement of the 28th on the 15th. September's file has 2,000 and 3,000: the same 5,000, so the
  // typed one is taken out. October's has those two again, and 700, paid in November.
  const SEP = "Date,Note,Amount\n2026-09-05,Shop A,-2000\n2026-09-20,Shop B,-3000\n";
  const OCT = `${SEP}2026-10-05,Shop C,-700\n`;
  const BANK = "Date,Note,Amount\n2026-10-01,Rent,-9000\n2026-10-15,CARD BILL,-5000\n";
  const card = { defaultAccountId: "CC" };
  const household = async (bill = true, db?: StorageAdapter): Promise<PortfolioStore> => {
    const store = await newStore(db);
    await store.saveAccount(bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 28, dueDay: 15, since: "2026-08-01" } }));
    if (bill) await store.saveTransaction(txn("bill", { date: "2026-10-15", amount: 5000, note: "Card bill" }));
    return store;
  };
  const undo = async (store: PortfolioStore, b: ImportBatch): Promise<string> => {
    const said = text(await store.undoImportBatch(b.id));
    await store.reconcileAutopay(TODAY);
    return said;
  };
  const now = (store: PortfolioStore): string => `${balance(store)}, ${balance(store, "CC")}, ${store.getState().transactions.some((t) => t.id === "bill") ? "bill" : "no bill"}`;

  const store = await household();
  const sep = await bring(store, "sep.csv", SEP, card);
  await later();
  const oct = await bring(store, "oct.csv", OCT, card);
  eq(now(store), "94300, 0, no bill", "100,000 - 5,000 - 700");
  eq(
    await undo(store, sep),
    "Import undone. / 2 rows stay: the later import “oct.csv” has them too. Undo that one to take them out. / 1 entry this import had taken out isn't back yet: “oct.csv” has rows in its place. Undo that one to get it back.",
    "September undone: October's file has both purchases, so auto-pay still pays them, and the bill waits",
  );
  eq(now(store), "94300, 0, no bill", "the bank still pays once");
  await undo(store, oct);
  eq(now(store), "95000, 0, bill", "October undone: as it was typed");

  const apart = await household();
  const first = await bring(apart, "sep.csv", SEP, card);
  await later();
  await bring(apart, "oct.csv", "Date,Note,Amount\n2026-10-05,Shop C,-700\n", card);
  await undo(apart, first);
  eq(now(apart), "94300, 0, bill", "files with no day in common: September's payment goes with its purchases, and the bill is back at once");

  // The bank's file finds auto-pay's payment. That is what was really paid, whatever the card's file says.
  const both = await household(false);
  const mine = await bring(both, "sep.csv", SEP, card);
  await later();
  const theirs = await bring(both, "bank.csv", BANK);
  eq(now(both), "86000, 0, no bill", "100,000 - 9,000 - 5,000");
  await undo(both, mine);
  eq(now(both), "86000, 5000, no bill", "the card's file undone: the bank's payment stays, and the card is 5,000 ahead");
  await undo(both, theirs);
  eq(now(both), "100000, 0, no bill", "the bank's file undone too: nothing is left");

  // All three, and the bill. It waits for the bank's file, and then for an import from before that one.
  const three = await household();
  const batches: ImportBatch[] = [];
  for (const [label, csv, over] of [["sep.csv", SEP, card], ["oct.csv", OCT, card], ["bank.csv", BANK, {}]] as const) {
    batches.push(await bring(three, label, csv, over));
    await later();
  }
  eq(now(three), "85300, 0, no bill", "100,000 - 9,000 - 5,000 - 700");
  ok((await undo(three, batches[0]!)).endsWith("“bank.csv” has rows in its place. Undo that one to get it back."), "September undone: it waits for the bank's file, which has the payment itself");
  ok((await undo(three, batches[2]!)).endsWith("“oct.csv” has rows in its place. Undo that one to get it back."), "the bank's undone: it waits for October's, imported before it, which has the purchases");
  eq(now(three), "94300, 0, no bill", "still paid once");
  await undo(three, batches[1]!);
  eq(now(three), "95000, 0, bill", "all undone: as it was typed");

  // A typed bill found in two of the bank's files, and taken out for auto-pay's payment by the card's. It
  // stands for the bank's row as long as one of those files is in, in whichever order they are undone.
  const FUEL = "Date,Note,Amount\n2026-10-15,CARD BILL,-5000\n2026-10-20,Fuel,-400\n";
  const stands = (s: PortfolioStore): string => s.getState().transactions.filter((t) => t.importedAs).map((t) => (t.id === "bill" ? "bill" : "payment")).join();
  const marks = async (order: string): Promise<string> => {
    const s = await household();
    const made: Record<string, ImportBatch> = {};
    for (const [k, label, csv, over] of [["1", "bank.csv", BANK, {}], ["c", "sep.csv", SEP, card], ["2", "bank2.csv", FUEL, {}]] as const) {
      made[k] = await bring(s, label, csv, over);
      await later();
    }
    eq(`${now(s)}, ${stands(s)}`, "85600, 0, no bill, payment", `(${order}: 100,000 - 9,000 - 5,000 - 400)`);
    const seen: string[] = [];
    for (const k of order) {
      await undo(s, made[k]!);
      seen.push(`${now(s)}, ${stands(s) || "no mark"}`);
    }
    return seen.join(" | ");
  };
  eq(await marks("c12"), "85600, 0, bill, bill | 94600, 0, bill, bill | 95000, 0, bill, no mark", "the card's file, then the bank's two: the bill keeps its mark until the second one goes");
  eq(await marks("12c"), "94600, 0, no bill, payment | 95000, 0, no bill, no mark | 95000, 0, bill, no mark", "the bank's two first: the payment lets go of the row with the second one");
  eq(await marks("1c2"), "94600, 0, no bill, payment | 94600, 0, bill, bill | 95000, 0, bill, no mark", "the card's in between: the bill is back at once, with its mark");

  // Where the bank's file came first, its row is taken out for auto-pay's payment, which stands for it then.
  // September's 2,000 is paid on 15 October and October's 700 on 15 November, both by the bank.
  const PURCHASE = { sep: "Date,Note,Amount\n2026-09-05,Shop A,-2000\n", oct: "Date,Note,Amount\n2026-10-05,Shop C,-700\n" };
  const NOV = "2026-11-13,Power,-300\n2026-11-15,CARD BILL,-700\n";
  const FILES = {
    sep: [PURCHASE.sep, card],
    oct: [PURCHASE.oct, card],
    bank: [`Date,Note,Amount\n2026-10-01,Rent,-9000\n2026-10-15,CARD BILL,-2000\n${NOV}`, {}],
    nov: [`Date,Note,Amount\n${NOV}`, {}],
    late: [`Date,Note,Amount\n2026-10-01,Rent,-9000\n${NOV}`, {}],
    paid: ["Date,Note,Amount\n2026-11-15,PAYMENT RECEIVED,700\n", card],
    more: ["Date,Note,Amount\n2026-11-15,PAYMENT RECEIVED,700\n2026-11-20,Shop D,-50\n", card],
    one: ["Date,Note,Amount,Bank\n2026-10-05,Shop C,-700,Card\n2026-11-15,CARD BILL,-700,Salary bank\n", {}],
  } as const;
  type File = keyof typeof FILES;
  /** Import the files in order, undoing the ones with a minus: the bank's balance, the card's, and what the
   *  payments stand for ("b" a row of the bank's, "c" of the card's). */
  const run = async (steps: string, start?: (store: PortfolioStore) => Promise<void>): Promise<{ store: PortfolioStore; now: string; said: string }> => {
    const db = createMemoryStorage(SCHEMA);
    const store = await household(false, db);
    await start?.(store);
    const made = new Map<string, ImportBatch>();
    let said = "";
    for (const step of steps.split(" ")) {
      const name = step.replace("-", "") as File;
      if (step.startsWith("-")) said = await undo(store, made.get(name)!);
      else made.set(name, await bring(store, `${name}.csv`, FILES[name][0], { ...FILES[name][1], deletions: store.getState().settings.deletions }));
      await later();
    }
    const paid = store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).sort((a, b) => (a.date < b.date ? -1 : 1));
    const list = (s: PortfolioStore): string => JSON.stringify([...s.getState().transactions].sort((a, b) => (a.id < b.id ? -1 : 1)));
    eq(list(await createPortfolioStore(db)), list(store), `${steps}: what is stored is what is shown`);
    const rows = paid.map((t) => `${t.amount}${(t.importedAs ?? []).map((id) => (id.startsWith("imptxn:A1") ? "b" : "c")).join("")}`);
    return { store, now: `${balance(store)}, ${balance(store, "CC")}, ${rows.join("+")}`, said };
  };
  const after = async (steps: string, start?: (store: PortfolioStore) => Promise<void>): Promise<string> => (await run(steps, start)).now;
  eq(await after("sep bank oct"), "88000, 0, 2000b+700b", "100,000 - 9,000 - 2,000 - 300 - 700, and the bank's row that was taken out is known as the second payment");
  eq(await after("bank sep oct"), "88000, 0, 2000b+700b", "the bank first: both");
  eq(await after("sep bank oct -sep"), "88000, 2000, 2000b+700b", "September undone: both payments are in the bank's file, so the bank stays right");
  eq(await after("sep bank oct -sep -oct"), "88000, 2000, 2000b", "October undone too: its bill is back as the bank's row, and the first payment stays");
  eq(await after("sep bank oct -sep -oct -bank"), "100000, 0, ", "all undone: nothing is left");
  eq(await after("bank sep oct -bank"), "97300, 0, 2000+700", "the bank's undone: the payments follow the card again");
  eq(await after("sep bank oct -bank oct bank"), "88000, 0, 2000b+700b", "and brought in again: the same rows");
  // A bank file that starts later has the row that the card's import had taken out: it is that one's now.
  eq(await after("nov late oct -nov"), "90000, 0, 700b", "100,000 - 9,000 - 300 - 700");
  eq(await after("nov late oct -nov -oct"), "90000, 0, ", "the bill comes back, as the later bank file has it");
  eq(await after("nov late oct -nov -oct -late"), "100000, 0, ", "and goes with that one");
  eq(await after("nov late oct -nov -late"), "99300, 0, 700", "both bank files undone: only the card's payment");
  eq(await after("nov late oct -nov -late -oct"), "100000, 0, ", "and nothing comes back with the card's");
  eq(await after("nov oct late -nov -oct"), "90000, 0, ", "the same when the second bank file came after the card's");
  eq(await after("nov oct late -nov -late -oct"), "100000, 0, ", "nothing is left of these either");
  eq(await after("nov oct late -late -oct"), "99000, 0, ", "the later one undone: the first one's rows are back");
  eq(await after("nov oct -nov nov -oct"), "99000, 700, 700b", "the bank's file undone and brought in again finds the payment, and keeps it when the purchase goes");
  // A row the import took out isn't one that a person deleted.
  eq(await after("nov oct -nov -oct nov"), "99000, 0, ", "all undone, then the bank's file again: both of its rows come in");
  const again = await run("nov oct");
  eq((await deleted(again.store)).map((d) => `${d.collection} ${d.id.slice(0, 10)} ${d.undone}`).join(), "transactions imptxn:A1: true,importedAs imptxn:A1: undefined", "its deletion says so, and the payment stands for it now");
  eq(again.said, "", "(no undo yet)");
  eq(importSummary((await again.store.listImportBatches())[0]!), "1 transaction · 1 entry matched to the file · 1 entry taken out", "and the history has both");
  // The bank's file brought in again finds the payment: undone again, that row is no file's any more.
  eq(await after("nov oct -nov nov -nov"), "99300, 0, 700", "undone twice: the payment stands for no row");
  eq(await after("oct nov paid -nov nov -nov"), "99300, 0, 700c", "nor when the card's file has the payment too");
  eq(await after("nov oct -nov nov paid -nov"), "99300, 0, 700c", "whichever import had taken it out before");
  eq(await after("oct nov paid -nov nov more -nov"), "99250, 0, 700c+50", "or had the payment too");
  eq(await after("nov oct paid -nov -oct"), "100000, 0, ", "the bank's row doesn't come back because the card's file has the payment");
  // One file with the purchase and its payment.
  eq(await after("one"), "99300, 0, 700b", "the bill in it is left out, and known");
  eq(await after("one nov -one"), "99000, 700, 700b", "a bank file has it too: the payment stays");
  eq(await after("one nov -one -nov"), "100000, 0, ", "and goes with that file");
  eq(await after("nov one -nov"), "99300, 0, 700b", "the bank's file first: its row was taken out, and this file has it too");
  eq(await after("nov one -nov -one"), "100000, 0, ", "nothing is left of either");
  // While another card file has the same purchase, the bill waits and the payment stands for it.
  const twiceCard = await household(false);
  await bring(twiceCard, "bank.csv", BANK);
  await later();
  const s1 = await bring(twiceCard, "sep.csv", SEP, card);
  await later();
  const s2 = await bring(twiceCard, "oct.csv", OCT, card);
  await later();
  ok((await undo(twiceCard, s1)).endsWith("“oct.csv” has rows in its place. Undo that one to get it back."), "the bank's bill waits for the other card file");
  const pay = (store: PortfolioStore): string => store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.amount} ${t.importedAs?.length ?? 0}`).sort().join();
  eq(`${balance(twiceCard)}|${pay(twiceCard)}`, "85300|5000 1,700 0", "100,000 - 9,000 - 5,000 - 700: the payment still stands for the bank's row");
  await undo(twiceCard, s2);
  eq(`${now(twiceCard)}|${pay(twiceCard)}`, "86000, 0, no bill|", "both undone: the bank's own row");
  // A payment that only the card's file has isn't kept by it, and a bill typed by hand doesn't wait for it.
  const typedBill = async (store: PortfolioStore): Promise<void> => store.saveTransaction(txn("bill", { date: "2026-11-15", amount: 700, note: "Card bill" }));
  eq(await after("oct paid", typedBill), "99300, 0, 700c", "the card's file has the payment, and the typed bill was taken out for it");
  const alone = await run("oct paid -oct", typedBill);
  eq(`${alone.now}|${alone.store.getState().transactions.some((t) => t.id === "bill")}|${alone.said}`, "99300, 0, |true|Import undone. Took out 1 transaction. Put back 1 entry.", "the purchase undone: the payment goes and the bill is back");
  eq(await after("nov oct", typedBill), "99000, 0, 700b", "typed, and found in the bank's file: the payment stands for that row");
  eq(await after("oct paid nov -oct", typedBill), "99000, 700, 700cb", "in both files: the bank's is what keeps the payment");
  eq(await after("oct paid nov -oct -nov", typedBill), "99300, 0, ", "so the typed bill waits for that one, not for the card's");
  eq(await after("one nov -one", typedBill), "99000, 700, 700b", "the row passes to the later bank file, and the typed bill waits for it");
  eq(await after("one nov -one -nov", typedBill), "99300, 0, ", "then it is back");
  // Typed, found in the bank's file, taken out for auto-pay, and the bank's file undone.
  eq(await after("nov oct -nov", typedBill), "99300, 0, 700", "the payment stands for no row any more");
  eq(await after("nov oct -nov -oct", typedBill), "99300, 0, ", "the typed bill is back, once");
  eq(await after("nov oct -nov nov -oct", typedBill), "99000, 700, 700b", "with the bank's file in again, its payment stays and the bill waits for that file");
  eq(await after("nov oct -nov nov -oct -nov", typedBill), "99300, 0, ", "and comes back with it");
  // Matched later, in Settings, "Doubles from imports": undoing the bank's file takes its row with it.
  const joined = await household(false);
  const j1 = await bring(joined, "oct.csv", PURCHASE.oct, card);
  await later();
  const j2 = await bring(joined, "nov.csv", `Date,Note,Amount\n${NOV}`, {}, { same: "different" });
  eq(balance(joined), 98300, "said to be another payment: 300 and twice 700");
  const twin = joined.getState().transactions.find((t) => t.id.startsWith("imptxn:A1") && t.amount === 700)!;
  const theApps = joined.getState().transactions.find((t) => t.id.startsWith("autopay:"))!;
  await joined.dropDouble("transactions", twin.id, theApps.id);
  eq(`${balance(joined)}|${pay(joined)}`, "99000|700 1", "the bank's row deleted from the list of doubles");
  eq(await undo(joined, j2), "Import undone. Took out 1 transaction.", "its other row, as this one is out already");
  const left = joined.getState().transactions.find((t) => t.id.startsWith("autopay:"))!;
  eq(`${balance(joined)}|${"importedAs" in left}`, "99300|false", "the bank's file undone: the payment follows the card again");
  await undo(joined, j1);
  eq(`${balance(joined)}|${joined.getState().transactions.length}`, "100000|0", "and goes with the card's file");
  // A known row that is brought in anyway is another payment: this import doesn't have the first one.
  const anyway = await household(false);
  await bring(anyway, "oct.csv", PURCHASE.oct, card);
  await later();
  const first1 = await bring(anyway, "nov.csv", FILES.nov[0]);
  await later();
  await bring(anyway, "again.csv", FILES.nov[0], {}, { bring: [2] });
  eq(`${balance(anyway)}|${pay(anyway)}`, "98300|700 1", "300 and twice 700");
  eq((await anyway.listImportBatches())[0]!.alreadyThere?.map((id) => id.split("|")[5]).join(), "Power#0", "only the power bill was there already");
  await undo(anyway, first1);
  eq(`${balance(anyway)}|${pay(anyway)}`, "98300|700 0", "the first one undone: its power bill is in the second file, and the payment stands for no row");
  // The same with an entry typed by hand: that still is the bank's payment, so it is known the next time.
  const known = await household(false);
  await typedBill(known);
  const k1 = await bring(known, "nov.csv", `Date,Note,Amount\n${NOV}`, {}, { same: "different" });
  await known.dropDouble("transactions", known.getState().transactions.find((t) => t.id.startsWith("imptxn:A1") && t.amount === 700)!.id, "bill");
  await undo(known, k1);
  eq(known.getState().transactions.map((t) => `${t.id} ${t.importedAs?.length}`).join(), "bill 1", "a typed entry goes on standing for the row");

  // The same on 14 October, a day before auto-pay records the payment: nothing would count twice.
  // (A bill typed ahead of its day.)
  const went = { paidBy: { bill: { payment: "autopay:CC:2026-09-28", since: "2026-12-03T10:00:00.000Z" } } };
  const early = (today: string): number => planUndo(
    rec("C", 3, { removedTransactions: [txn("bill", { date: "2026-10-15", amount: 500 })], ...went }),
    [rec("B", 2, { addedTransactionIds: ["shop"] })],
    records({
      accounts: [bank("A1", "Salary bank"), bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 28, dueDay: 15, since: "2026-08-01" } })],
      transactions: [txn("shop", { accountId: "CC", date: "2026-09-05", amount: 500 })],
    }),
    undefined,
    { ...STAMP, today },
  )!.result.putBack;
  eq(`${early("2026-10-14")}|${early("2026-10-15")}`, "1|0", "a payment that isn't due yet holds nothing back");
  // What the waiting bill is filed under stays with it, also for an earlier import.
  const held = planUndo(
    rec("C", 3, { createdCategoryIds: ["food"], removedTransactions: [txn("bill", { date: "2026-10-15", amount: 500, categoryId: "food" })], ...went }),
    [rec("B", 2, { addedTransactionIds: ["shop"] })],
    records({
      accounts: [bank("A1", "Salary bank"), bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 28, dueDay: 15, since: "2026-08-01" } })],
      categories: [{ id: "food", name: "Food", kind: "expense" }],
      transactions: [txn("shop", { accountId: "CC", date: "2026-09-05", amount: 500 })],
    }),
    undefined,
    STAMP,
  )!;
  const passed = held.ops.find((o) => o.op === "put" && o.collection === Collections.importBatches) as { value: StoredImport };
  eq(`${held.after.categories.length}|${passed.value.createdCategoryIds}|${passed.value.removedTransactions!.map((t) => t.id)}`, "1|food|bill", "its category is that import's to undo now");
  // A record from before `paidBy` was written.
  const old = await household();
  await bring(old, "sep.csv", SEP, card);
  await later();
  const [had] = await old.listImportBatches();
  const { paidBy, ...without } = had!;
  const undone = planUndo(without, [without], { ...old.getState(), holdings: [], holdingEvents: [] }, undefined, STAMP)!;
  eq(`${Object.keys(paidBy!).join()}|${undone.after.transactions.map((t) => t.id).join()}`, "bill|bill", "a record without it: the bill comes back");
}

section("[undo] a card payment in each file: what was there before is there again (BUG-93)");
{
  // 100,000 in the bank. The card's statement closes on the 20th and auto-pay pays it on the 5th.
  const JUN = "Date,Note,Amount\n2026-06-10,Shoes,-1000\n";
  const ROWS = "2026-07-05,PAYMENT RECEIVED,1000\n2026-07-10,Hat,-1500\n2026-08-05,PAYMENT RECEIVED,1500\n2026-08-10,Bag,-1800\n";
  const JUL = `Date,Note,Amount\n${ROWS}`;
  const card = { defaultAccountId: "CC" };
  /** A file, or something the person changes in between. */
  type Files = Record<string, readonly [string, Partial<TxnImportContext>, Parameters<typeof bring>[4]?] | ((store: PortfolioStore, db: StorageAdapter) => Promise<unknown>)>;
  /** The entries as they are, without the time they were written. */
  const entries = (store: PortfolioStore): string => store.getState().transactions.map((t) => JSON.stringify(Object.entries({ ...t, updatedAt: "", author: "" }).sort())).sort().join("\n");
  /** Import and undo ("-") in turn. After each step: the balances, and the marks of the typed entry. What an
   *  undo brings is compared with the last time the same imports were there. An undo loses no entry: each one
   *  is in the data or in one undo record, once, or was a row of the undone file. */
  const run = async (files: Files, steps: string, start: Transaction[] = [], ...more: Account[]) => {
    const db = createMemoryStorage(SCHEMA);
    const store = await newStore(db);
    const records = async (): Promise<ImportBatch[]> => (await db.collection<StoredImport>(Collections.importBatches).getAll()).map(fromStored);
    const places = async (): Promise<Map<string, number>> => {
      const out = new Map<string, number>();
      for (const t of [...store.getState().transactions, ...(await records()).flatMap((b) => b.removedTransactions ?? [])]) if (!t.id.startsWith("autopay:")) out.set(t.id, (out.get(t.id) ?? 0) + 1);
      return out;
    };
    for (const a of more) await store.saveAccount(a);
    if (!more.some((a) => a.id === "CC")) await store.saveAccount(bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } }));
    for (const t of start) await store.saveTransaction(t);
    const made: { name: string; id: string }[] = [];
    const seen = new Map([["", entries(store)]]);
    const now: string[] = [];
    let said: string[] = [];
    for (const step of steps.split(" ")) {
      await later();
      const name = step.replace("-", "");
      if (step.startsWith("-")) {
        const at = made.findIndex((m) => m.name === name);
        const [{ id }] = made.splice(at, 1) as [{ id: string }];
        const [were, its] = [await places(), new Set((await records()).find((b) => b.id === id)!.addedTransactionIds)];
        said = [undoQuestion((await store.listImportBatches()).find((b) => b.id === id)!), text(await store.undoImportBatch(id))];
        await store.reconcileAutopay(TODAY);
        const are = await places();
        const here = store.getState().transactions.map((t) => t.id);
        const wrong = [...were].filter(([t, n]) => (are.get(t) ?? 0) > n || (!are.has(t) && !its.has(t)));
        eq([...wrong, ...here.filter((t, i) => here.indexOf(t) !== i)].join(" "), "", `${steps}, ${step}: no entry is lost, or there twice`);
        const before = seen.get(made.map((m) => m.name).join());
        if (before !== undefined && (made.length === 0 || at === made.length)) eq(entries(store), before, `${steps}, ${step}: the entries are the same as before`);
      } else {
        const file = files[name]!;
        if (typeof file === "function") {
          await file(store, db);
          await store.reconcileAutopay(TODAY);
          seen.clear();
          continue;
        }
        const [csv, over, opts] = file;
        made.push({ name, id: (await bring(store, `${name}.csv`, csv, { ...over, deletions: store.getState().settings.deletions }, opts)).id });
      }
      seen.set(made.map((m) => m.name).join(), entries(store));
      const mine = store.getState().transactions.find((t) => t.id === "bill");
      now.push(`${balance(store)} ${balance(store, "CC")}${start.length === 0 ? "" : mine ? ` bill ${mine.importedAs?.length ?? 0}` : " no bill"}`);
    }
    return { store, records, now: now.join(" | "), said, waiting: (await store.listImportBatches()).flatMap((b) => b.removedTransactions ?? []).length };
  };

  // July's file alone, its payments from the bank: the statement of 20 July owes 1,500 - 1,000 = 500, paid on
  // 5 August. That of 20 August 1,500 + 1,800 - 1,000 - 500 - 1,500 = 300. The bank: 100,000 - 1,000 - 1,500 - 500 - 300.
  // With June's 1,000 the card owes 1,000, 1,500 and 1,800, and the two payments of the file are auto-pay's.
  const files: Files = { jul: [JUL, card, { from: "A1" }], jun: [JUN, card], all: [`${JUN}${ROWS}`, card, { from: "A1" }] };
  for (const second of ["jun", "all"]) {
    const newest = await run(files, `jul ${second} -${second}`);
    eq(`${newest.now}|${newest.waiting}`, "96700 0 | 95700 0 | 96700 0|0", `${second} undone: July's file as it was, and nothing waits`);
    eq(newest.said[1], "Import undone. Took out 1 transaction. Put back 2 entries. Set 1 entry back as it was.", "June's purchase goes, July's two payments are back, and auto-pay's of 5 August is 500 again");
  }
  const other = await run(files, "jul jun -jul");
  eq(`${other.now}|${other.waiting}`, "96700 0 | 95700 0 | 99000 0|0", "July's undone first: June's 1,000 and its payment");
  ok(other.said[0]!.includes("(2 transactions)"), "the question counts its two purchases, not the two payments that are out");
  eq(other.said[1], "Import undone. Took out 2 transactions.", "and that is what goes: its payments are rows of no other file, so none waits");
  eq((await run(files, "jul jun -jul -jun")).now.split(" | ").pop(), "100000 0", "both undone: nothing is left");
  eq((await run(files, "jul all -jul -all")).now, "96700 0 | 95700 0 | 95700 0 | 100000 0", "nor when the second file had every row too");

  // June's payment typed as a transfer. July's file has that one, so the figures are the same, and 99,000 at the end.
  const bill = txn("bill", { type: "transfer", transferToAccountId: "CC", personId: "shared", date: "2026-07-05", amount: 1000 });
  eq((await run(files, "jul jun -jun -jul", [bill])).now, "96700 0 bill 1 | 95700 0 no bill | 96700 0 bill 1 | 99000 1000 bill 0", "typed as a transfer: back with its mark, then without");
  // Said to be two payments: the file's row of 5 July is money in. The bank: 100,000 - 1,000 - 1,500. The card:
  // 1,000 + 1,000 - 1,500 + 1,500 - 1,800 = 200. With June's, auto-pay's 1,000 is for the typed one, and the other
  // stays: 1,000 + 500 + 300 by auto-pay and the file's 1,500 are 3,300.
  const twice: Files = { ...files, jul: [JUL, card, { from: "A1", same: "different" }] };
  eq((await run(twice, "jul jun -jun", [bill])).now, "97500 200 bill 0 | 96700 0 no bill | 97500 200 bill 0", "a payment that was there twice is there twice again");

  // The typed one is matched in a card file, and a later one that has the row too takes it out for auto-pay.
  const known: Files = { pay: ["Date,Note,Amount\n2026-07-05,PAYMENT RECEIVED,1000\n", card], both: [`${JUN}2026-07-05,PAYMENT RECEIVED,1000\n`, card], jun: [JUN, card], bank: ["Date,Note,Amount\n2026-07-05,CARD BILL,-1000\n", {}], rent: ["Date,Note,Amount\n2026-07-01,Rent,-9000\n2026-07-05,CARD BILL,-1000\n", {}] };
  eq((await run(known, "pay both -pay -both", [bill])).now, "99000 1000 bill 1 | 99000 0 no bill | 99000 0 no bill | 99000 1000 bill 0", "the mark that the second file took over comes off with it");
  // Matched in the bank's file and in the card's, and each undone while the other still has it.
  eq((await run(known, "bank pay rent jun -bank -jun -pay -rent", [bill])).now.split(" | ").slice(-3).join(" | "), "90000 1000 bill 2 | 90000 1000 bill 2 | 99000 1000 bill 0", "two files' marks, whichever goes first: both come off");
  // A row of two bank files that a card's import took out: with the card's undone it is still the first one's.
  eq((await run({ ...known, both: [`${JUN}2026-07-05,PAYMENT RECEIVED,1000\n`, card, { from: "A1" }] }, "both bank rent -both -rent")).now, "99000 0 | 99000 0 | 90000 0 | 90000 1000 | 99000 1000", "the bank's payment stays while a bank file has it");

  // The shop gives 1,000 back in a later file: nothing is owed, and auto-pay takes its payment out. The typed one
  // stays out, as it was, and an undo of a file from before that gives it back. Once the refund is undone auto-pay
  // records the payment again. Both are there then, and the message says so: 100,000 - 1,000 - 1,000.
  const spent = txn("bill", { date: "2026-07-05", amount: 1000, note: "My bill" });
  const ALSO = `Auto-pay now records a payment for the same amount as “My bill” (₹1,000 on ${formatDate("2026-07-05")}). If they are the same payment and you keep the card's imports, delete the entry, not auto-pay's. If you will undo those imports too, wait: auto-pay's payment goes with them.`;
  const shop: Files = { ...known, first: ["Date,Note,Amount\n2026-07-01,Rent,-9000\n", {}], back: ["Date,Note,Amount\n2026-06-12,Refund,1000\n", card], more: ["Date,Note,Amount\n2026-06-14,Belt,-1000\n", card] };
  eq((await run(shop, "jun back more -more -back", [spent])).now, "99000 0 no bill | 100000 0 no bill | 99000 0 no bill | 100000 0 no bill | 99000 0 no bill", "the newest undone: as before it, also when that was without the payment");
  const again = await run(shop, "first jun back -first -back", [spent]);
  eq(`${again.now}|${again.waiting}`, "90000 0 bill 0 | 90000 0 no bill | 91000 0 no bill | 99000 0 bill 0 | 98000 0 bill 0|0", "back while nobody pays the bill, and no undo takes it out again");
  eq(again.said[1], `Import undone. Took out 1 transaction. / ${ALSO}`, "the message names it, and says what to do");
  eq((await run(shop, "first jun back -first -back -jun", [spent])).now.split(" | ").pop(), "99000 0 bill 0", "which it is");
  eq((await run(shop, "first jun back more -first -more", [spent])).now, "90000 0 bill 0 | 90000 0 no bill | 91000 0 no bill | 90000 0 no bill | 99000 0 no bill | 99000 0 bill 0", "and with something else undone in between, the one that ends the payment brings it back");

  // An older statement's file after a newer one, and something returned in between that is worth more than the
  // older bill. The bank really paid 4,000 on 5 April and 1,500 on 5 May: 94,500, and the card owes nothing. The
  // coat's 5,000 are no payment of the 4,000.
  const csv = (...rows: string[]): string => ["Date,Note,Amount", ...rows, ""].join("\n");
  const coat: Files = {
    apr: [csv("2026-04-02,Coat,-5000", "2026-04-10,Coat returned,5000", "2026-04-12,Food,-1500"), card],
    mar: [csv("2026-03-08,Travel,-4000"), card],
    bank: [csv("2026-04-05,CARD BILL,-4000", "2026-05-05,CARD BILL,-1500"), {}],
  };
  eq((await run(coat, "apr mar bank -bank -mar -apr")).now, "98500 0 | 94500 0 | 94500 0 | 94500 0 | 98500 0 | 100000 0", "newest card file first, then the bank's: each payment once");
  eq((await run(coat, "bank apr mar -mar -apr -bank")).now, "94500 0 | 94500 0 | 94500 0 | 94500 0 | 94500 0 | 100000 0", "the bank's file first");
  eq((await run(coat, "apr bank mar -mar -bank")).now, "98500 0 | 94500 0 | 94500 0 | 94500 0 | 98500 0", "and in between");

  // The same three, and the hat of February is returned in part after its statement closed. The bank really paid 400
  // on 5 March, nothing for March (250 - 300) and 450 on 5 May (500 - 50): 99,150.
  const partBack: Files = { apr: [csv("2026-04-10,Bag,-500"), card], mar: [csv("2026-03-10,Shoes,-250"), card], feb: [csv("2026-02-10,Hat,-400", "2026-02-25,Hat returned,300"), card], bank: [csv("2026-05-05,CARD BILL,-450"), {}] };
  eq((await run(partBack, "apr mar feb bank -bank -feb -mar -apr")).now, "99500 0 | 99250 0 | 99150 0 | 99150 0 | 99150 0 | 99250 0 | 99500 0 | 100000 0", "newest first: the bank's row is auto-pay's payment, not another one");
  eq((await run(partBack, "mar feb apr bank")).now.split(" | ").pop(), "99150 0", "in another order");
  // January's hat, returned in part: the bank paid 400 on 5 February, and March's 250 less the 300 returned leave the
  // card 50 ahead.
  const parted: Files = {
    mar: [csv("2026-03-10,Shoes,-250"), card], hat: [csv("2026-01-10,Hat,-400", "2026-02-22,Hat returned,300"), card],
    wrong: [csv("2026-01-10,Hat,400", "2026-02-22,Hat returned,-300"), card], right: [csv("2026-01-10,Hat,-400", "2026-02-22,Hat returned,300"), card, { turned: "turn" }],
  };
  eq((await run(parted, "mar hat -hat")).now, "99750 0 | 99600 50 | 99750 0", "January's file with the hat");
  // January's statement had a purchase already, and it was refunded: 100 - 100.
  const both100 = [txn("cap", { accountId: "CC", date: "2026-01-05", amount: 100 }), txn("cap2", { type: "income", accountId: "CC", date: "2026-01-06", amount: 100 })];
  eq((await run(parted, "mar hat -hat", both100)).now.replaceAll(" no bill", ""), "99750 0 | 99600 50 | 99750 0", "a statement that owed nothing before the file");
  // The same in February, after a January bill of 100 that is paid: 100 + 400 paid, and the card 50 ahead.
  const feb: Files = {
    mar: parted.mar!, hat: [csv("2026-02-10,Hat,-400", "2026-02-25,Hat returned,300"), card],
    // January's 550 get 400 back, so 150 are paid. February's 900 less the 50 that came in: 850. April has 100, and 200 were returned.
    apr: [csv("2026-04-10,Bag,-100"), card], all: [csv("2026-01-15,Coat returned,400", "2026-02-10,Boots,-900", "2026-02-25,Boots returned,200"), card],
  };
  const jan100 = txn("jan", { accountId: "CC", date: "2026-01-10", amount: 100 });
  eq((await run(feb, "mar hat -hat", [jan100, { ...both100[0]!, date: "2026-02-14" }, { ...both100[1]!, date: "2026-02-15" }])).now.replaceAll(" no bill", ""), "99650 0 | 99500 50 | 99650 0", "nor with what was paid for the one before it");
  eq((await run(feb, "apr all -all", [{ ...jan100, amount: 550 }, { ...both100[1]!, date: "2026-02-12", amount: 50 }])).now.replaceAll(" no bill", ""), "99400 0 | 99000 100 | 99400 0", "a statement whose purchases all come with the file, after one that is paid less now");
  // First with its amounts the wrong way round: 400 - 300 - 250 leave 150 for March's payment. Then turned.
  eq((await run(parted, "mar wrong right -right")).now, "99750 0 | 99850 0 | 99600 50 | 99850 0", "a file that turns its entries round brings them too");

  // March's 250 are paid by auto-pay. Then January's file comes, with its 400 and the payment of them, which is said
  // to be from the bank and another one than auto-pay's: 100,000 - 400 - 250. Auto-pay adds none of its own, and a
  // file of September doesn't ask about January again. Said to be auto-pay's, it is, with the same balances.
  const jan = csv("2026-01-10,Hat,-400", "2026-02-03,PAYMENT RECEIVED,400");
  const late: Files = { mar: [csv("2026-03-10,Shoes,-250"), card], jan: [jan, card, { from: "A1", older: "entry" }], out: [jan, card, { from: "A1" }], sep: [csv("2026-09-10,Bag,-90"), card] };
  const auto = ({ store }: { store: PortfolioStore }): string => store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.date} ${t.amount}`).sort().join(", ");
  eq((await run(late, "mar jan sep -sep -jan")).now, "99750 0 | 99350 0 | 99260 0 | 99350 0 | 99750 0", "January came with its payment: auto-pay adds none beside it");
  eq(auto(await run(late, "mar jan sep")), "2026-04-05 250, 2026-10-05 90", "also after another file");
  eq((await run(late, "mar out -out")).now, "99750 0 | 99350 0 | 99750 0", "taken out for auto-pay's: the same balances");
  eq(auto(await run(late, "mar out")), "2026-02-05 400, 2026-04-05 250", "and auto-pay's own payment of January");

  // The same payment as money in, and then in the bank's file too: one payment, auto-pay's. Undone, both are back
  // as they were, and nothing says that auto-pay records January's, as it doesn't.
  const both: Files = { ...late, jan: [jan, card, { older: "entry" }], bank: [csv("2026-02-05,CARD BILL,-400"), {}] };
  eq((await run(both, "mar jan bank -bank")).now, "99750 0 | 99750 0 | 99350 0 | 99750 0", "the bank's row for January is found, however late it comes");
  eq(auto(await run(both, "mar jan bank")), "2026-02-05 400, 2026-04-05 250", "and it is auto-pay's payment then");
  ok(!(await run(both, "mar jan bank -bank")).said[1]!.includes("Auto-pay"), "undone: no word of a payment that auto-pay doesn't make");
  // A payment that the bank's file has was made. It stays when the card's file is undone: 1,500 of purchases, 5,500 paid.
  eq((await run(coat, "apr mar bank -mar")).now.split(" | ").pop(), "94500 4000", "the bank's rows stay, whichever file brought the payment");
  // Nothing is recorded yet. April's 400 and May's 550 less the 400 returned: the bank's 150 are May's payment,
  // and April's comes with it: 100,000 - 400 - 150.
  const first: Files = { bank: [csv("2026-06-05,CARD BILL,-150"), {}], all: [csv("2026-04-10,Coat,-400", "2026-05-10,Hat,-550", "2026-05-12,Coat returned,400"), card] };
  eq((await run(first, "bank all -all")).now, "99850 0 | 99450 0 | 99850 0", "the statement before the one that the bank's file has a payment of");
  eq(auto(await run(first, "bank all")), "2026-05-05 400, 2026-06-05 150", "each on its own day, written with the import");
  // The bank really paid 550, 350, 100 and 50. Only the last row is there. March's 100 come with March's file, although
  // that file has the row's 50 as April's payment: 200 of April less the 150 returned after March's statement.
  const lastRow: Files = { bank: [csv("2026-05-04,CARD BILL,-50"), {}], m4: [csv("2026-04-12,Buy,-200"), card], m1: [csv("2026-01-12,Buy,-550"), card], m2: [csv("2026-02-10,Buy,-350"), card], m3: [csv("2026-03-12,Buy,-100", "2026-03-22,Refund,150"), card] };
  eq(auto(await run(lastRow, "bank m4 m1 m2 m3")), "2026-02-05 550, 2026-03-05 350, 2026-04-05 100, 2026-05-05 50", "an older payment beside one that the bank's file has");
  // What is told to auto-pay as known is only what is older than a payment on record: the newer ones it makes anyway.
  const plan = { transactions: [], paid: ["2026-03-20", "2026-05-20"].map((close) => ({ entry: close, payment: `autopay:CC:${close}`, rows: [] })) } as unknown as Parameters<typeof hintsOf>[1];
  const paidOn = (close: string): Transaction => txn(`autopay:CC:${close}`, { type: "transfer", transferToAccountId: "CC", date: close, amount: 1 });
  eq([[], [paidOn("2026-04-20")], [paidOn("2026-04-20"), paidOn("2026-03-20")]].map((transactions) => [...hintsOf({ transactions }, plan).known!].join()).join("|"), "|autopay:CC:2026-03-20|", "none on record: none; April's: March's; March's too: none");
  // Undone, a file gives back the payment it ended, and the bank's rows that it took out, for amounts from before.
  // In all 1,800 were spent, 250 returned and 600 + 350 + 350 + 250 paid.
  const five: Files = {
    m1: [csv("2026-01-16,Buy,-600", "2026-01-21,Refund,50"), card], m2: [csv("2026-02-16,Buy,-400", "2026-02-26,Refund,100"), card], m3: [csv("2026-03-14,Buy,-50", "2026-03-27,Refund,100"), card],
    m4: [csv("2026-04-15,Buy,-500"), card], m5: [csv("2026-05-17,Buy,-250"), card],
    bank: [csv("2026-02-06,CARD BILL,-600", "2026-03-06,CARD BILL,-350", "2026-05-04,CARD BILL,-350", "2026-06-05,CARD BILL,-250"), {}],
  };
  eq((await run(five, "m3 bank m2 m5 m4 m1 -m1")).now.split(" | ")[5], "98450 0", "five months in any order");
  // 1,400 spent, 200 returned, 150 + 550 + 550 paid, and nothing for April: 150 - 50 - 150. The card is 50 ahead.
  const four: Files = {
    m1: [csv("2026-01-12,Buy,-150"), card], m2: [csv("2026-02-16,Buy,-550"), card], m3: [csv("2026-03-10,Buy,-550", "2026-03-22,Refund,150"), card], m4: [csv("2026-04-11,Buy,-150", "2026-04-11,Refund,50"), card],
    bank: [csv("2026-02-04,CARD BILL,-150", "2026-03-05,CARD BILL,-550", "2026-04-04,CARD BILL,-550"), {}],
  };
  eq((await run(four, "m4 m1 m2 m3 bank -bank")).now.split(" | ").slice(-3).join(" | "), "98750 50 | 98750 50 | 98750 50", "April first: what the bank paid, before its file, with it and after its undo");
  // One of two bills of 50 was typed, and the bank's rows are entries. January's file has its own payment.
  const typed = txn("bill", { type: "transfer", transferToAccountId: "CC", personId: "shared", date: "2026-04-05", amount: 50 });
  const small: Files = {
    m1: [csv("2026-01-16,Buy,-450", "2026-01-13,Refund,150", "2026-02-05,PAYMENT RECEIVED,300"), card, { from: "A1" }], m2: [csv("2026-02-14,Buy,-50"), card], m3: [csv("2026-03-13,Buy,-50"), card],
    m4: [csv("2026-04-12,Buy,-50", "2026-04-12,Refund,100"), card], bank: [csv("2026-02-06,CARD BILL,-300", "2026-03-04,CARD BILL,-50", "2026-04-04,CARD BILL,-50"), {}],
  };
  eq((await run(small, "m4 bank m3 m2 m1 -m1", [typed])).now.split(" | ")[4]!.split(" ").slice(0, 2).join(" "), "99600 50", "600 spent, 250 returned and 400 paid: 50 ahead");

  // A refund of 50 leaves nothing to pay for April, so its payment goes with that file. Undone, it is back: May's 150
  // stay 150, although the card is 50 ahead since a refund in June.
  const ended: Files = { apr: [csv("2026-04-13,Buy,-50"), card], may: [csv("2026-05-13,Buy,-150"), card], jun: [csv("2026-05-27,Refund,50"), card], feb: [csv("2026-02-17,Buy,-100", "2026-02-18,Refund,150"), card] };
  eq((await run(ended, "apr may jun feb -feb -jun -may -apr")).now, "99950 0 | 99800 0 | 99800 50 | 99850 50 | 99800 50 | 99800 0 | 99950 0 | 100000 0", "a payment that an import ended is there again after its undo");

  // January's 350 were paid by hand on 4 February, and the bank's file has them. Its file comes with 500 returned, and April's bill of 350 + 600 - 500
  // - 350 = 100 is paid by auto-pay. February's file has 250 more back, so that ends, and auto-pay's payment of January
  // takes the place of the typed one: 100,000 - 350, and 250 ahead. Undone: 350 by hand, 100 by auto-pay.
  const byHand = (id: string, date: string, amount: number): Transaction => txn(id, { type: "transfer", transferToAccountId: "CC", personId: "shared", date, amount });
  const ends: Files = {
    apr: [csv("2026-04-27,Buy,-250"), card], mar: [csv("2026-03-27,Buy,-600"), card], may: [csv("2026-05-19,Buy,-50", "2026-05-15,Refund,400"), card],
    bank: [csv("2026-02-05,CARD BILL,-350"), {}], jan: [csv("2026-01-20,Buy,-350", "2026-01-28,Refund,500"), card, { older: "entry" }], feb: [csv("2026-02-18,Buy,-50", "2026-02-06,Refund,300"), card],
  };
  eq((await run(ends, "bank apr mar may jan feb -feb", [byHand("h", "2026-02-04", 350)])).now.replaceAll(" no bill", ""), "99650 350 | 99650 100 | 99150 0 | 99400 100 | 99550 100 | 99650 250 | 99550 100", "the typed payment comes back with the payment that was ended");
  // A card due on the 25th of the same month, and three bills paid by hand: 500, 950 and 150. With January's file
  // the first stays, and auto-pay's payments take the place of the other two. The bank's file that has the last row is
  // undone: those two stay out.
  const three: Files = {
    mar: [csv("2026-03-01,Buy,-100", "2026-03-24,Refund,450", "2026-03-26,PAYMENT RECEIVED,100"), card, { leave: true }], may: [csv("2026-05-01,Buy,-600", "2026-05-24,PAYMENT RECEIVED,150"), card, { leave: true }],
    feb: [csv("2026-02-05,Buy,-550"), card], jan: [csv("2026-01-01,Buy,-500", "2026-01-16,Buy,-400", "2026-01-27,PAYMENT RECEIVED,500"), card, { leave: true, older: "entry" }],
    b1: [csv("2026-01-27,CARD BILL,-500", "2026-02-26,CARD BILL,-950"), {}], b2: [csv("2026-03-24,CARD BILL,-100", "2026-05-24,CARD BILL,-150"), {}],
  };
  const same25 = bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 15, dueDay: 25, since: "2026-01-01" } });
  const hand3 = [byHand("h1", "2026-01-27", 500), byHand("h2", "2026-02-25", 950), byHand("h3", "2026-05-23", 150)];
  eq((await run(three, "mar may feb jan b1 b2 -b2", hand3, same25)).now.replaceAll(" no bill", "").split(" | ").slice(-3).join(" | "), "98300 0 | 98300 0 | 98300 0", "500 + 950 + 100 + 150 paid, once each");

  // Made-up cards, their files in any order, all undone again. The bank's file has what was really paid: each
  // statement's debt, less what was paid before, worked out here from the rows. At the end that is what the bank
  // paid, and the card has the rest. Each undo brings the entries of the step before (checked by `run`).
  let seed = 7;
  const n = (k: number): number => (seed = (seed * 48271) % 2147483647) % k;
  const wrong: string[] = [];
  let older = 0;
  for (let k = 0; k < 60; k++) {
    const months = [1, 2, 3, 4].map((m) => [
      ...(n(10) < 9 ? [{ date: `2026-0${m}-${10 + n(9)}`, amount: -50 * (1 + n(12)) }] : []),
      ...(n(10) < 4 ? [{ date: `2026-0${m}-${10 + n(18)}`, amount: 50 * (1 + n(4)) }] : []),
    ]);
    const all = months.flat();
    const net = (rows: typeof all): number => rows.reduce((s, r) => s + r.amount, 0);
    const paid: { date: string; amount: number }[] = [];
    for (const m of [1, 2, 3, 4, 5]) {
      const owes = -net(all.filter((r) => r.date <= `2026-0${m}-20`)) + net(paid);
      if (owes > 0) paid.push({ date: `2026-0${m + 1}-0${4 + n(3)}`, amount: -owes });
    }
    const made: Files = { bank: [csv(...paid.map((r) => `${r.date},CARD BILL,${r.amount}`)), {}] };
    months.forEach((rows, i) => rows.length > 0 && (made[`m${i + 1}`] = [csv(...rows.map((r) => `${r.date},Shop,${r.amount}`)), card]));
    const order = Object.keys(made).filter((f) => f !== "bank" || paid.length > 0).map((f) => [n(1000), f] as const).sort((a, b) => a[0] - b[0]).map(([, f]) => f);
    const after = await run(made, [...order, ...[...order].reverse().map((f) => `-${f}`)].join(" "));
    const end = after.now.split(" | ");
    const want = `${100000 + net(paid)} ${net(all) - net(paid)}`;
    if (end[order.length - 1] !== want) wrong.push(`${order.join(" ")}: ${end[order.length - 1]}, not ${want}`);
    if (order.some((f, i) => order.slice(0, i).some((g) => g !== "bank" && f !== "bank" && g > f))) older++;
  }
  eq(wrong.join(" / "), "", "60 made-up cards: whatever the order, the bank paid what it really paid");
  ok(older > 30, `(an older file came after a newer one in ${older} of them)`);

  // The payment of a card file's row, and that row again in a file from while the payment was gone. With the refund
  // the card owes nothing: 1,000 - 1,000. The row itself puts it 1,000 ahead, and auto-pay's payment stays that way.
  eq((await run(shop, "both back -back")).now, "99000 0 | 100000 0 | 99000 0", "the payment is there again, with the row it stands for");
  eq((await run(shop, "jun pay back -back")).now, "99000 0 | 99000 0 | 100000 0 | 99000 0", "also when that row was a file's own");
  const double = await run({ ...shop, pay: [known.pay![0], card, { from: "A1" }] }, "both back pay -back");
  eq(`${double.now}|${sureDoubles(double.store.getState().transactions).length}`, "99000 0 | 100000 0 | 99000 1000 | 98000 1000|1", "the row is an entry by then: the two are shown as one row that is there twice");
  // November's, and then the card is set to pay on the 28th: that is five days from now, so nothing is written yet.
  const nov: Files = { nov: ["Date,Note,Amount\n2026-11-10,Shoes,-1000\n2026-12-05,PAYMENT RECEIVED,1000\n", card], back: ["Date,Note,Amount\n2026-11-12,Refund,1000\n", card] };
  const undoneOn = (day: string): Promise<string> =>
    onDay(day, async () => {
      const { store: moved } = await run(nov, "nov back");
      await moved.saveAccount({ ...moved.getState().accounts.find((a) => a.id === "CC")!, autopay: { fromAccountId: "A1", statementDay: 20, dueDay: 28, dueNextMonth: true, since: "2026-01-01" } });
      await moved.undoImportBatch((await moved.listImportBatches())[0]!.id);
      return moved.getState().transactions.map((t) => t.date).join();
    });
  eq(await undoneOn(TODAY), "2026-11-10", "a payment that isn't due yet is not written by an undo");
  eq(await undoneOn("2026-12-28"), "2026-11-10,2026-12-28", "on the 28th it is due, and written");

  // A statement in parts. 600 and 400 are the 1,000 that was typed. While auto-pay records that payment, for
  // whatever amount, the typed one stays out: next to 400 it would pay the bill a second time.
  const parts: Files = {
    s6: ["Date,Note,Amount\n2026-06-10,Shoes,-600\n", card], s4: ["Date,Note,Amount\n2026-06-12,Socks,-400\n", card], s12: ["Date,Note,Amount\n2026-06-10,Shoes,-1200\n", card], minus: ["Date,Note,Amount\n2026-06-12,Refund,200\n", card],
    n: ["Date,Note,Amount\n2026-06-10,Shoes,-600\n2026-06-12,Socks,-400\n", card], x: ["Date,Note,Amount\n2026-06-10,Shoes,-600\n2026-07-10,Hat,-1500\n", card],
    w: ["Date,Note,Amount\n2026-06-10,Shoes,-600\n2026-07-11,Cap,-100\n", card], y: ["Date,Note,Amount\n2026-06-12,Socks,-400\n2026-07-12,Tie,-200\n", card], belt: ["Date,Note,Amount\n2026-06-14,Belt,-1000\n", card], hat: ["Date,Note,Amount\n2026-07-10,Hat,-1500\n", card],
  };
  eq((await run(parts, "s6 s4 -s6 -s4", [spent])).now, "98400 0 bill 0 | 99000 0 no bill | 99600 0 no bill | 99000 0 bill 0", "the first part undone: auto-pay pays 400, and the bill is back with the second");
  // The bank's file has the 1,000, so that was really paid: it comes back, also next to auto-pay's 600 for the file
  // that is left. 100,000 - 1,000 - 600 - 1,500. The 600 doesn't stand for the bank's row, which would keep it at 600.
  const real = await run({ ...parts, bank: known.bank! }, "bank n x -n");
  eq(`${real.now}|${real.store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.amount} ${t.importedAs}`).join()}`, "99000 0 | 99000 0 | 97500 0 | 96900 0|600 undefined,1500 undefined", "the row of a bank's file is not left out for another amount");
  // Owed 1,200, and 1,000 after a refund of 200, which is the typed amount. With the 1,200 undone nothing is owed.
  eq((await run(parts, "s12 minus -s12 -minus", [spent])).now, "97800 0 bill 0 | 99000 0 no bill | 99000 200 bill 0 | 99000 0 bill 0", "no payment any more: back, though the import that took it out is still there");
  // Taken out by the first of four. It waits for the last (400), then the second and the third (600), all later than that.
  eq((await run(parts, "n x w y -n -y -x -w", [spent])).now, "99000 0 no bill | 97500 0 no bill | 97400 0 no bill | 97200 0 no bill | 97200 0 no bill | 97800 0 no bill | 99300 0 no bill | 99000 0 bill 0", "handed on twice, it is still known when it went out");
  // 2,000 typed, 1,000 owed: both there. With 1,000 more it is that payment. July's purchase is another statement's.
  const large = { ...spent, amount: 2000 };
  eq((await run({ ...parts, ...files }, "jun belt hat -belt", [large])).now, "97000 0 bill 0 | 98000 0 no bill | 96500 0 no bill | 95500 0 bill 0", "a later file for another statement holds nothing back");
  // Two typed, a transfer of 1,500 for June and 1,000 for July. June's purchase was in the first file only: its
  // transfer is back, which covers July's 1,000 too. So auto-pay pays neither, and both are back.
  const [forJune, forJuly] = [{ ...bill, id: "june", amount: 1500 }, { ...spent, date: "2026-08-05" }];
  const two: Files = { n: ["Date,Note,Amount\n2026-06-10,Shoes,-1500\n2026-07-10,Hat,-1000\n", card], y: ["Date,Note,Amount\n2026-07-10,Hat,-1000\n2026-09-10,Pin,-50\n", card] };
  eq((await run(two, "n y -n -y", [forJune, forJuly])).now, "97500 0 no bill | 97450 0 no bill | 97500 450 bill 0 | 97500 1500 bill 0", "decided with the other entries back");

  // One payment as a row of a card file, of two bank files and of another card file. It belongs to each of them.
  const cap = "2026-07-25,Cap,-50\n";
  const rows: Files = { ...known, pay: [known.pay![0], card, { from: "A1" }], cap: [`Date,Note,Amount\n2026-07-05,PAYMENT RECEIVED,1000\n${cap}`, card], more: [`${JUN}2026-07-05,PAYMENT RECEIVED,1000\n${cap}`, card], pen: ["Date,Note,Amount\n2026-07-05,PAYMENT RECEIVED,1000\n2026-07-26,Pen,-5\n", card], jun2: [`${JUN}2026-07-26,Pen,-5\n`, card] };
  eq((await run(rows, "pay bank rent both -pay -both -rent -bank")).now, "99000 1000 | 99000 1000 | 90000 1000 | 90000 0 | 90000 0 | 90000 1000 | 99000 1000 | 100000 0", "it stays until the last bank file is undone");
  eq((await run(rows, "pay jun more -pay -jun -more")).now, "99000 1000 | 99000 0 | 98950 0 | 98950 0 | 98950 0 | 100000 0", "a row of the third file: gone with that one, not back");
  eq((await run(rows, "pay jun more pen -pay -jun -more -pen")).now, "99000 1000 | 99000 0 | 98950 0 | 98945 0 | 98945 0 | 98945 0 | 99000 995 | 100000 0", "handed on to a file without the purchase: back once auto-pay has no payment, and gone with that file");
  const { store: last } = await run(rows, "pay jun more jun2 -pay -jun -more");
  eq(`${balance(last)} ${last.getState().transactions.find((t) => t.id.startsWith("autopay:"))!.importedAs}`, "98995 undefined", "and the payment lets go of its row, when another file still has the purchase");
  eq((await run(known, "pay both rent -pay -both -rent", [bill])).now.split(" | ").slice(-2).join(" | "), "90000 1000 no bill | 99000 1000 bill 0", "auto-pay's stays while the bank's file, imported last, has it, and the typed one is back after that");
  eq((await run({ ...known, cap: rows.cap! }, "pay both cap -pay -both -cap", [bill])).now.split(" | ").slice(-2).join(" | "), "99000 950 bill 1 | 99000 1000 bill 0", "and so does the mark that a third card file has");
  const kept = (await run(rows, "rent jun jun2 -jun", [bill])).said[1]!;
  ok(!kept.includes("Set") && kept.includes("1 entry this import had taken out isn't back yet: “jun2.csv”"), "the bill waits, and the payment that goes on standing for its row isn't called set back");
  // The bank's row was out for the payment, and its file is undone and imported again, now as another payment.
  eq((await run({ ...shop, bank2: [known.bank![0], {}, { same: "different" }] }, "bank jun -bank bank2 back -back")).now, "99000 0 | 99000 0 | 99000 0 | 98000 0 | 99000 0 | 98000 0", "both are there again: what the old row was out for is over");
  // The card's row is back while nothing is owed, and only the second file still has it. It stays when auto-pay pays
  // again: it is only in that file, so once it is out, no undo record would have it.
  const own = await run({ ...shop, pay: rows.pay! }, "first pay both back -first -pay -back");
  eq(`${own.now}|${own.said[1]}`, `91000 0 | 90000 1000 | 90000 0 | 91000 0 | 99000 1000 | 99000 1000 | 98000 1000|Import undone. Took out 1 transaction. / ${ALSO.replace("My bill", "PAYMENT RECEIVED")}`, "a file's own row stays too, and is named");
  // The refund ends June's payment, so a later file with the row of 5 July brings that again. With June's file undone
  // the row was there all along, from the first file: the later one no longer has it to take out. The card:
  // 1,000 + 1,000 - 700 = 1,300, then 2,000, 1,000 and 0.
  const twiceIn: Files = {
    ...shop, pay: rows.pay!, back2: ["Date,Note,Amount\n2026-06-13,Second refund,1000\n", card],
    hat: ["Date,Note,Amount\n2026-07-05,PAYMENT RECEIVED,1000\n2026-07-10,Hat,-700\n", card, { from: "A1" }], pin: ["Date,Note,Amount\n2026-07-05,PAYMENT RECEIVED,1000\n2026-09-10,Pin,-50\n", card, { from: "A1" }],
  };
  const since = await run(twiceIn, "pay jun back hat -jun -hat");
  eq(since.now, "99000 1000 | 99000 0 | 100000 0 | 99000 300 | 99000 1300 | 99000 2000", "the payment stays: the first file is still there");
  ok(since.said[0]!.includes("(1 transaction)") && since.said[1] === "Import undone. Took out 1 transaction.", "and only the hat is what the question and the message count");
  eq((await run(twiceIn, "pay jun back hat -jun -pay -hat -back")).now.split(" | ").slice(-4).join(" | "), "99000 1300 | 99000 1300 | 100000 1000 | 100000 0", "the first one undone before it: the row is the later one's again, and goes with that");
  eq((await run(twiceIn, "pay jun back hat -pay -jun -hat")).now.split(" | ").slice(-3).join(" | "), "99000 300 | 99000 1300 | 100000 1000", "it was the later one's already when June's is undone: gone with it too");
  // The belt's file takes the row out again, the second refund ends that payment too, and a third file brings the row.
  // With both refunds and June's purchase undone auto-pay pays the belt, so without the third file the row is out for
  // that, as before it: 100,000 - 1,000 - 700 for the hat.
  eq((await run(twiceIn, "pay jun back hat more back2 pin -back2 -back -jun -pin")).now.split(" | ").pop(), "98300 0", "a file that brought it after another one took it out still has it to take out");
  // The same when the record of the first file is gone: that import is over 30 days old, or was made on another device.
  const forget: Files[string] = async (_, db) => {
    const all = await db.collection<StoredImport>(Collections.importBatches).getAll();
    await db.batch([{ collection: Collections.importBatches, op: "delete", id: all.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0]!.id }]);
  };
  for (const order of ["-hat -jun", "-jun -hat"]) {
    eq((await run({ ...twiceIn, forget }, `pay jun back hat forget ${order}`)).now.split(" | ").pop(), "99000 2000", `${order}: the payment is still there`);
  }
  // Then the belt's file takes the payment out again. It isn't there when June's is undone, but the second time it
  // went out is in a record, so it was there all along: the hat's file isn't what brought it, and leaves it.
  eq((await run({ ...twiceIn, forget }, "pay forget jun back hat more -jun -back -hat")).now.split(" | ").slice(-3).join(" | "), "99000 300 | 98000 300 | 98000 1000", "and still when it was taken out twice: 100,000 less that one and auto-pay's for the belt");
  // What a person made of an entry that is back stays, whatever auto-pay records later. The bank: 100,000 - 1,000
  // for auto-pay's payment, and - 1,000 for the entry where it is still money out of it.
  const change = (id: string, fields: Partial<Transaction>) => (store: PortfolioStore) => store.saveTransaction({ ...store.getState().transactions.find((t) => t.id.startsWith(id))!, ...fields });
  const card2 = "imptxn:CC:2026-07-05";
  for (const [what, fields, left, asked] of [
    ["another note", { note: "My own words" }, 98000, true],
    ["another day", { date: "2026-11-20" }, 98000, false],
    ["another bank", { accountId: "A2" }, 99000, false],
    ["money in", { type: "income" }, 100000, false],
    ["money moved to the other bank", { type: "transfer", transferToAccountId: "A2", personId: "shared" }, 98000, false],
    ["another amount", { amount: 1200 }, 97800, false],
    ["not counted in the balance", { excludeFromBalance: true }, 99000, false],
  ] as const) {
    for (const [steps, start, id] of [["first jun back -first edit -back", [spent], "bill"], ["first pay both back -first -pay edit -back", [], card2]] as const) {
      const own = id === card2;
      const { store, records, said, waiting } = await run({ ...shop, pay: rows.pay!, edit: change(id, fields) }, steps, [...start], bank("A2", "Other bank"));
      const t = store.getState().transactions.find((x) => x.id.startsWith(id));
      eq(`${JSON.stringify({ ...t, ...fields }) === JSON.stringify(t)} ${waiting}`, "true 0", `${what}: the ${own ? "file's row" : "typed entry"} stays, with what was changed`);
      if (!own) eq(balance(store), left, `${what}: the bank`);
      if (!own) eq(said[1]!.includes("Auto-pay now records"), asked, `${what}: ${asked ? "named, as it can be the same payment" : "not the same payment"}`);
      await later();
      await store.undoImportBatch((await records()).find((b) => b.label === (own ? "both.csv" : "jun.csv"))!.id);
      eq(store.getState().transactions.some((x) => x.id.startsWith(id)), !own, `${what}: ${own ? "gone with its file, once that is undone" : "there when its import is undone as well"}`);
    }
  }
  // Two refunds. "Both are different payments", said for the belt's file, holds when the second one is undone. The
  // card owes 1,000 again: 100,000 - 1,000 - 1,000.
  const keeps = await run({ ...shop, more: [shop.more![0], card, { covered: "keep" }], again: ["Date,Note,Amount\n2026-06-15,Second refund,1000\n", card] }, "first jun back -first more again -again", [spent]);
  eq(`${keeps.now.split(" | ").slice(-3).join(" | ")}|${keeps.waiting}`, "98000 0 bill 0 | 99000 0 bill 0 | 98000 0 bill 0|0", "an answer given later isn't overruled by an undo");
  eq((await run({ ...shop, jun: [JUN, card, { covered: "keep" }] }, "jun first -first", [spent])).said[1], "Import undone. Took out 1 transaction.", "two that are both right are named only by an undo that changes the payment");
  // The card is paid from another bank since: its payment there is another one than the entry on the first bank.
  const payer = await run({ ...shop, payer: (store) => store.saveAccount({ ...store.getState().accounts.find((a) => a.id === "CC")!, autopay: { fromAccountId: "A2", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } }) }, "first jun back -first payer -back -jun", [spent], bank("A2", "Other bank"));
  eq(payer.now.split(" | ").slice(-3).join(" | "), "99000 0 bill 0 | 99000 0 bill 0 | 99000 0 bill 0", "the paying account changed in between: the bill stays, to the end");
  // A card row in its own file, out for a payment, and in a second file while the payment was gone: out twice then.
  const outTwice = { ...rows, first: shop.first!, back: shop.back!, hat: ["Date,Note,Amount\n2026-07-05,PAYMENT RECEIVED,1000\n2026-07-10,Hat,-700\n", card, { from: "A1" }], belt: shop.more!, second: ["Date,Note,Amount\n2026-06-15,Second refund,1000\n", card], note: change(card2, { note: "My own words" }) } satisfies Files;
  // 100,000 - 1,000 for that row. The card: 1,000 - 700.
  eq((await run(outTwice, "pay jun back hat belt -back -jun -belt -pay -hat")).now.split(" | ").slice(-3).join(" | "), "99000 300 | 99000 300 | 100000 0", "it comes back once");
  eq((await run(outTwice, "pay jun back hat belt -back -belt -jun")).now.split(" | ").pop(), "99000 300", "also when it was left to the one that had it already");
  // The row's own file is undone while the row is out. The hat's file has it too, so June's record keeps it for that one.
  eq((await run(outTwice, "pay jun back hat belt -back -belt -pay -jun -hat")).now.split(" | ").slice(-3).join(" | "), "98300 0 | 99000 300 | 100000 0", "it is back for the hat's file, and goes with it");
  // Undone first, the hat's file leaves the row to nobody: the ones that took it out don't have it.
  eq((await run(outTwice, "pay jun back hat belt -pay -hat -belt")).now.split(" | ").pop(), "100000 0", "no file is left that has it");
  eq((await run(outTwice, "hat jun -hat belt hat back -belt belt -hat -jun")).now.split(" | ").pop(), "100000 0", "nor when it had come back once in between");
  const twiceOut = await run(outTwice, "first pay jun back hat note belt second -first");
  eq(`${twiceOut.now.split(" | ").pop()} ${twiceOut.store.getState().transactions.find((t) => t.id.startsWith(card2))!.note}`, "99000 300 My own words", "and as it was when it went out last");
  // June's statement in two parts, 400 with the payment of 1,000 and then 600, which are typed too. With the second
  // file undone auto-pay still pays 1,000, so the first file's own row stays out. It is in that file's record and
  // among the payment's rows, and there again when an undo ends the payment.
  const part: Files = {
    socks: ["Date,Note,Amount\n2026-06-12,Socks,-400\n2026-07-05,PAYMENT RECEIVED,1000\n", card, { from: "A1" }], shoes: ["Date,Note,Amount\n2026-06-10,Shoes,-600\n", card],
    typed: (store) => store.saveTransaction(txn("mine", { accountId: "CC", date: "2026-06-11", amount: 600 })), first: shop.first!, back: shop.back!,
  };
  const { store: partly, records: held, said: partSaid } = await run(part, "socks shoes typed -shoes");
  eq(partSaid[1], "Import undone. Took out 1 transaction.", "nobody is told to undo the first file to get it back");
  const stands = partly.getState().transactions.find((t) => t.id.startsWith("autopay:"))!;
  eq(`${balance(partly)} ${stands.importedAs!.map((id) => id.slice(7, 20)).join()} ${(await held()).map((b) => b.removedTransactions!.map((t) => t.id.slice(7, 20)).join()).join()}`, "99000 CC:2026-07-05 CC:2026-07-05", "a file's own row is out for the payment, and kept");
  const [socks] = await partly.listImportBatches();
  eq(undoQuestion(socks!), "Undo the import “socks.csv”? This takes out what it added (1 transaction), including rows you edited since. Rows that a later import on this device has too stay, until you undo that one.", "it goes with its file, so the question doesn't promise it");
  await partly.undoImportBatch(socks!.id);
  await partly.reconcileAutopay(TODAY);
  eq(`${balance(partly)} ${partly.getState().transactions.map((t) => t.amount).join()}`, "99400 600,600", "gone with it: the typed 600 and its payment are left");
  // A refund of 1,000 ends the payment, and the undo of an older file sees that. The card: 1,000 + 1,000 - 1,000.
  // With the refund undone, 1,000 is there and paid again. Then 600 is left of it.
  eq((await run(part, "first socks shoes typed -shoes back -first -back -socks")).now.split(" | ").slice(-3).join(" | "), "99000 1000 | 98000 1000 | 99400 0", "back when nobody pays that money, and gone with its file");
  // Paid from a third account, which is deleted once its only entry is out. Nothing comes back into an account that is gone.
  const third = await run(shop, "first jun", [{ ...bill, accountId: "A3" }], bank("A3", "Old bank"));
  await third.store.deleteAccount("A3");
  await later();
  await bring(third.store, "back.csv", shop.back![0], card);
  await third.store.undoImportBatch((await third.store.listImportBatches()).at(-1)!.id);
  eq(third.store.getState().transactions.map((t) => t.accountId).join(), "CC,CC", "only the purchase and the refund");
  // The bank's file undone: the payment follows the card again, so it stands for the card's row only.
  const { store: lets } = await run(known, "pay bank -pay both -bank", [bill]);
  eq(lets.getState().transactions.find((t) => t.id.startsWith("autopay:"))!.importedAs!.map((id) => id.slice(7, 9)).join(), "CC", "a payment lets go of an undone file's row");
}

section("[undo] on two devices: a card payment the app recorded goes with the import on both");
{
  // 100,000 in the bank. Shoes for 1,000 on 10 June: the statement of the 20th, paid on 5 July. The bank's
  // file has 9,000 of rent and that payment.
  const CARD = "Date,Note,Amount\n2026-06-10,Shoes,-1000\n";
  const BANK = "Date,Note,Amount\n2026-07-01,Rent,-9000\n2026-07-05,CARD BILL,-1000\n";
  const pair = async (): Promise<[Device, Device]> => {
    const google = pretendGoogle();
    const who = google.account("asha@example.com");
    google.folder("F1", "Family", who);
    const connect = async (): Promise<Device> => {
      const d = await device(google);
      d.window.signsIn(who);
      d.picker.picks("F1");
      await d.sync.connectFolder(API_KEY);
      await d.sync.setupVault("pass word 1");
      await d.sync.startupCheck();
      return d;
    };
    const phone = await connect();
    await phone.store.savePerson({ id: "p1", name: "Asha" });
    await phone.store.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await phone.store.saveAccount(bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } }));
    await sync(phone);
    const tablet = await connect();
    await sync(tablet);
    return [phone, tablet];
  };
  /** One sync, with every suggestion of the merge taken. Returns the card payments it wants to delete. */
  const sync = async (d: Device): Promise<string> => {
    await later();
    let gone = "";
    if ((await d.sync.startupCheck()).kind === "review") {
      const remote = (await d.sync.checkRemote())!;
      const merge = await d.sync.previewMerge(remote.doc, remote.fileId);
      const payments = (list: readonly { id: string; suggestion: string }[]): string => list.filter((x) => x.id.startsWith("autopay:")).map((x) => x.suggestion).join();
      gone = `${payments(remote.deletions)}|${payments(merge.plan.deletions)}`;
      await d.sync.commitMerge(merge, {});
    }
    await d.store.reconcileAutopay(TODAY); // the app does this after every change
    if (d.store.getState().dirty) await d.sync.syncNow();
    return gone;
  };
  const now = (d: Device): string => `${balance(d.store)}, ${balance(d.store, "CC")}, ${d.store.getState().transactions.length}`;
  const inOrder = { card: ["card.csv", CARD, { defaultAccountId: "CC" }], bank: ["bank.csv", BANK, {}] } as const;
  type File = keyof typeof inOrder;
  const both = async (order: readonly File[]): Promise<{ phone: Device; tablet: Device; undo: (f: File) => Promise<string> }> => {
    const [phone, tablet] = await pair();
    const made = new Map<File, ImportBatch>();
    for (const f of order) made.set(f, await bring(phone.store, ...inOrder[f]));
    await sync(phone);
    await sync(tablet);
    eq(`${now(phone)}|${now(tablet)}`, "90000, 0, 3|90000, 0, 3", `(${order.join(", then ")}: rent, shoes and one payment, on both)`);
    const undo = async (f: File): Promise<string> => {
      const said = text(await phone.store.undoImportBatch(made.get(f)!.id));
      await phone.store.reconcileAutopay(TODAY);
      return said;
    };
    return { phone, tablet, undo };
  };
  /** Both have changes: `last` syncs after the other one, and so merges. */
  const settled = async (phone: Device, tablet: Device, last: Device): Promise<string> => {
    await tablet.store.saveTransaction(txn("lunch", { date: "2026-08-01", amount: 100 }));
    const other = last === phone ? tablet : phone;
    await sync(other);
    const asked = await sync(last);
    await sync(other);
    await sync(last);
    return `${now(phone)}|${now(tablet)}|${asked}`;
  };

  // A typed payment that is back after one undo, and stays. Auto-pay's is there too after the next, and gone after
  // the last. The other device has another change each time. 100,000 - 9,000 of rent - 1,000 for the bill (the refund
  // ended auto-pay's) - 100 for lunch, then without the rent, then with both payments.
  for (const merges of ["tablet", "phone"] as const) {
    const [phone, tablet] = await pair();
    const last = { phone, tablet }[merges];
    const typed = (d: Device): string => `${balance(d.store)} ${balance(d.store, "CC")} ${d.store.getState().transactions.some((t) => t.id === "bill") ? "bill" : "no bill"}`;
    await phone.store.saveTransaction(txn("bill", { date: "2026-07-05", amount: 1000 }));
    const made: ImportBatch[] = [];
    for (const [name, csv, over] of [["rent.csv", "Date,Note,Amount\n2026-07-01,Rent,-9000\n", {}], inOrder.card, ["refund.csv", "Date,Note,Amount\n2026-06-12,Refund,1000\n", { defaultAccountId: "CC" }]] as const) {
      await later();
      made.push(await bring(phone.store, name, csv, over));
    }
    await settled(phone, tablet, last);
    const seen = [`${typed(phone)}, ${typed(tablet)}`];
    for (const at of [0, 2, 1]) {
      await phone.store.undoImportBatch(made[at]!.id);
      await phone.store.reconcileAutopay(TODAY);
      await settled(phone, tablet, last);
      seen.push(`${typed(phone)}, ${typed(tablet)}`);
    }
    eq(seen.join(" | "), "90900 0 no bill, 90900 0 no bill | 98900 0 bill, 98900 0 bill | 97900 0 bill, 97900 0 bill | 98900 0 bill, 98900 0 bill", `merged on the ${merges}: both devices have the same, whoever records the payment`);
  }

  for (const merges of ["tablet", "phone"] as const) {
    const { phone, tablet, undo } = await both(["bank", "card"]);
    eq(await undo("card"), "Import undone. Took out 1 transaction. Put back 1 entry.", "the card's file undone on the phone: the bank's own row is back, for the payment that stood for it");
    eq(await settled(phone, tablet, { phone, tablet }[merges]), "89900, 0, 3|89900, 0, 3|delete|delete", `merged on the ${merges}: the tablet's copy of the payment goes too: 100,000 - 9,000 - 1,000, once, and 100 for lunch`);
  }
  for (const [order, back] of [[["bank", "card"], ["card", "bank"]], [["card", "bank"], ["bank", "card"]], [["card", "bank"], ["card", "bank"]]] as const) {
    const { phone, tablet, undo } = await both(order);
    for (const f of back) await undo(f);
    eq(now(phone), "100000, 0, 0", `${order.join(", then ")} imported; ${back.join(", then ")} undone: nothing left on the phone`);
    eq(await settled(phone, tablet, tablet), "99900, 0, 1|99900, 0, 1|delete|delete", "only lunch on the tablet, and then on both");
  }
  {
    // Without the bank's file the payment follows the card on both, so there is nothing to ask about it.
    const [phone, tablet] = await pair();
    const mine = await bring(phone.store, ...inOrder.card);
    await sync(phone);
    await sync(tablet);
    await phone.store.undoImportBatch(mine.id);
    eq(await settled(phone, tablet, tablet), "99900, 0, 1|99900, 0, 1||", "a payment no file has goes on both without a word");
  }
  for (const merges of ["tablet", "phone"] as const) {
    // The bank's file found the payment on the tablet only, while the phone undid the card's: that money left the bank.
    const [phone, tablet] = await pair();
    const mine = await bring(phone.store, ...inOrder.card);
    await sync(phone);
    await sync(tablet);
    await bring(tablet.store, ...inOrder.bank);
    await phone.store.undoImportBatch(mine.id);
    await phone.store.reconcileAutopay(TODAY);
    eq(now(phone), "100000, 0, 0", "(undone on the phone)");
    eq(await settled(phone, tablet, { phone, tablet }[merges]), "89900, 1000, 3|89900, 1000, 3||", `merged on the ${merges}: a payment that a file on the tablet has stays: the bank paid it, and the card is 1,000 ahead`);
  }
  {
    // The bill was typed, and the phone's card file took it out for auto-pay's payment. The bank's file on the tablet
    // finds that payment. With the card's file undone both are there: 100,000 - 9,000 - 1,000 - 1,000.
    const [phone, tablet] = await pair();
    await phone.store.saveTransaction(txn("bill", { date: "2026-07-06", amount: 1000, note: "My bill" }));
    const mine = await bring(phone.store, ...inOrder.card);
    await sync(phone);
    await sync(tablet);
    await bring(tablet.store, ...inOrder.bank);
    await sync(tablet);
    await sync(phone);
    const said = text(await phone.store.undoImportBatch(mine.id));
    await phone.store.reconcileAutopay(TODAY);
    eq(now(phone), "89000, 1000, 3", "the payment stays, as the tablet's file has it, and so does the bill, which a person typed");
    eq(said, `Import undone. Took out 1 transaction. Put back 1 entry. / Auto-pay now records a payment for the same amount as “My bill” (₹1,000 on ${formatDate("2026-07-06")}). If they are the same payment and you keep the card's imports, delete the entry, not auto-pay's. If you will undo those imports too, wait: auto-pay's payment goes with them.`, "and the undo names the two");
  }
}

section("[undo] BUG-100: a deletion made by hand is still remembered after a large undo");
const MANY = 4000;
const manyRows = `Date,Note,Amount\n${Array.from({ length: MANY }, (_, i) => `2026-01-05,row ${i},-1`).join("\n")}\n`;
const byHand = async (store: PortfolioStore): Promise<void> => {
  await store.saveTransaction(txn("typed"));
  await store.deleteTransaction("typed");
  await later();
};
{
  const store = await newStore();
  await byHand(store);
  const b = await bring(store, "big.csv", manyRows);
  eq(balance(store), 96000, "4,000 rows of 1");
  await store.undoImportBatch(b.id);
  eq(`${balance(store)}|${(await deleted(store)).map((d) => d.id).join()}`, "100000|typed", "never in a snapshot: only the hand deletion is on the list");
  eq(store.getState().settings.deletionsForgottenBefore, undefined, "and nothing was cut from it");
}
{
  const store = await newStore();
  await byHand(store);
  const b = await bring(store, "big.csv", manyRows);
  eq((await store.exportForPublish()).data.transactions!.length, MANY, "the rows go into a snapshot, whether or not the upload arrives");
  await store.undoImportBatch(b.id);
  const list = await deleted(store);
  eq(`${list.length}|${list.some((d) => d.id === "typed")}`, "3000|true", "the list is full, with the hand deletion on it");
  ok(list.every((d, i) => i === 0 || d.at <= list[i - 1]!.at), "newest first, as before");
  eq(list.some((d) => d.undone), false, "many with one time say by themselves that they are an undo");
  const undone = list.find((d) => d.id !== "typed")!.at;
  eq(store.getState().settings.deletionsForgottenBefore, undone, "some of the undo's own rows were cut, so its time is the one deletions may be forgotten up to");
}
{
  // The same rows brought in, published, undone and brought in again: another device may hold them.
  const store = await newStore();
  const one = await bring(store, "jan.csv", JAN);
  await store.exportForPublish();
  await store.undoImportBatch(one.id);
  eq((await deleted(store)).length, 2, "published, so remembered");
  const two = await bring(store, "jan.csv", JAN);
  eq(`${two.version}|${(await deleted(store)).length}`, "undefined|0", "brought in again: they exist, and the record doesn't claim they never left");
  await store.undoImportBatch(two.id);
  eq((await deleted(store)).length, 2, "undone again before the next upload: still remembered");
}
{
  // A merge, a load or a restore writes data that is elsewhere too; a backup file takes data away.
  for (const [what, share] of [
    ["a backup", async (s: PortfolioStore) => void (await s.exportDocument())],
    ["a merge", async (s: PortfolioStore) => s.applyDocument({ ...(await s.exportWithFingerprint()).doc, version: 1 }, { dirty: true, seenRemoteVersion: 1 })],
    ["an upload an older tab made", async (s: PortfolioStore) => void (await s.markSynced(s.getState().version))],
  ] as [string, (s: PortfolioStore) => Promise<void>][]) {
    const store = await newStore();
    const b = await bring(store, "jan.csv", JAN);
    await share(store);
    await store.undoImportBatch(b.id);
    eq((await deleted(store)).length, 2, `after ${what} the undone rows are remembered`);
  }
  // A row an earlier, published import brought, passed on to one that never left.
  const store = await newStore();
  const jan = await bring(store, "jan.csv", JAN);
  await store.exportForPublish();
  const feb = await bring(store, "feb.csv", FEB);
  await store.undoImportBatch(jan.id);
  await store.undoImportBatch(feb.id);
  eq((await deleted(store)).filter((d) => d.id.includes("2026-01-")).length, 2, "the two published rows are remembered, whichever import took them out");
}
{
  // When it isn't known whether one of two imports' rows left the device, it isn't known of both.
  const version = (a?: number, b?: number): string => {
    const [A, B] = [rec("A", 1, { addedTransactionIds: ["r"], version: a }), rec("B", 2, { addedTransactionIds: ["s"], alreadyThere: ["r"], version: b })];
    const op = planUndo(A, [A, B], records({ transactions: [txn("r"), txn("s")] }), undefined, STAMP)!.ops.find((o) => o.op === "put");
    return String((op as unknown as { value: ImportBatch }).value.version);
  };
  eq([version(3, 5), version(undefined, 5), version(3)].join(), "3,undefined,undefined", "the older of the two, or unknown");
  const store = await newStore();
  await store.saveSettings({ deletionsForgottenBefore: "2026-01-01T00:00:00.000Z" });
  eq((await bring(store, "jan.csv", JAN)).version, undefined, "nor on a device whose list was cut: what these ids did before is forgotten");
}
{
  // Saving a backup or publishing changes neither the version nor what is waiting to be uploaded.
  const store = await newStore();
  const before = (await store.exportWithFingerprint()).fingerprint;
  await store.exportForPublish();
  await store.exportDocument();
  eq(JSON.stringify((await store.exportWithFingerprint()).fingerprint), JSON.stringify(before), "remembering that data left the device is no change to the data");
}
{
  // The list itself. Hand deletions newest first, then the undone rows, and the time says what was cut.
  const at = (n: number): string => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
  const hand = (n: number, id = `t${n}`): Deletion => ({ collection: "transactions", id, at: at(n) });
  const many = (n: number): Deletion[] => Array.from({ length: n }, (_, i) => hand(i));
  const undo = (count: number, n: number): Deletion[] => Array.from({ length: count }, (_, i) => ({ collection: "transactions", id: `${importTxnIdPrefix("A1")}r${i}#0`, at: at(n) }));
  const size = (l: Deletion[], imported: boolean): number => l.filter((d) => d.id.startsWith("imptxn:") === imported).length;
  const some = combineDeletionsCut([[...many(100), ...undo(DELETION_CAP, 5000)]]);
  eq(`${some.list.length}|${size(some.list, false)}|${size(some.list, true)}|${some.cutAt}`, `3000|100|2900|${at(5000)}`, "100 made by hand, older than the undo, all stay");
  const full = combineDeletionsCut([[...many(DELETION_CAP + 1), ...undo(10, 1)]]);
  eq(`${size(full.list, false)}|${size(full.list, true)}|${full.cutAt}`, `3000|0|${at(1)}`, "more made by hand than fit: the oldest one goes, and the ten undone rows, the newest thing cut");
  const single = combineDeletionsCut([[hand(9000, `${importTxnIdPrefix("A1")}x#0`), hand(9001, `${importEventIdPrefix("H")}y#0`), ...many(DELETION_CAP)]]);
  eq(single.list.slice(0, 2).map((d) => d.id).join(), `${importEventIdPrefix("H")}y#0,${importTxnIdPrefix("A1")}x#0`, "an imported row or trade deleted on its own was deleted by hand");
  const trades = Array.from({ length: 5 }, (_, i): Deletion => ({ collection: "holdingEvents", id: `${importEventIdPrefix("H")}${i}#0`, at: at(9000) }));
  eq(combineDeletionsCut([[...trades, ...many(DELETION_CAP)]]).list.filter((d) => d.collection === "holdingEvents").length, 0, "five trades of one undo make room for deletions made by hand");
  const marked = combineDeletionsCut([[{ ...hand(9000), undone: true }, ...many(DELETION_CAP)]]);
  eq(`${marked.list.some((d) => d.undone)}|${marked.cutAt}`, `false|${at(9000)}`, "and so does a single one an undo deleted");
}

section("[undo] one row undone doesn't look like one deleted by hand");
{
  const ONE = "Date,Note,Amount\n2026-01-05,Fuel,-300\n";
  const store = await newStore();
  const b = await bring(store, "one.csv", ONE);
  const id = store.getState().transactions[0]!.id;
  await store.exportForPublish();
  await store.undoImportBatch(b.id);
  const list = await deleted(store);
  eq(`${list.length}|${list[0]!.undone}|${deletedByHand(list, "transactions").size}`, "1|true|0", "the only row of an import, undone: marked, so the next import of the file has it as new");
  eq((await store.exportForPublish()).deletions![0]!.undone, true, "and the mark travels in the snapshot");
  await bring(store, "one.csv", ONE);
  await store.deleteTransaction(id);
  const byHandNow = await deleted(store);
  eq(`${byHandNow.length}|${byHandNow[0]!.undone}|${[...deletedByHand(byHandNow, "transactions")].join()}`, `1|undefined|${id}`, "brought in again and deleted by hand: not marked, so it stays out");
  // Two rows undone, one of them brought in again with another file: the other is still an undone one.
  const s2 = await newStore();
  const jan = await bring(s2, "jan.csv", JAN);
  await s2.exportForPublish();
  await s2.undoImportBatch(jan.id);
  eq((await deleted(s2)).some((d) => d.undone), false, "two rows undone need no mark");
  await bring(s2, "feb.csv", FEB);
  const rest = await deleted(s2);
  eq(`${rest.length}|${rest[0]!.undone}|${deletedByHand(rest, "transactions").size}`, "1|true|0", "alone now, the fuel is marked");
  // The same entry from a device that dropped the mark, in either order.
  const [bare, full] = [{ ...list[0]! }, list[0]!];
  delete bare.undone;
  eq([[[bare], [full]], [[full], [bare]]].map((l) => combineDeletionsCut(l).list[0]!.undone).join(), "true,true", "a copy of the list without the mark doesn't take it away");
}

section("[undo] read from what is stored, not from what this tab shows");
{
  const db = createMemoryStorage(SCHEMA);
  const tab = await newStore(db);
  const b = await bring(tab, "jan.csv", OTHER_BANK, CREATE);
  const other = await createPortfolioStore(db);
  const hdfc = other.getState().accounts.find((a) => a.name === "HDFC")!;
  await other.saveAccount({ ...hdfc, openingBalance: 500000 });
  await other.saveTransaction(txn("theirs", { categoryId: other.getState().categories.find((c) => c.name === "Dining")!.id }));
  eq(tab.getState().transactions.length, 1, "(the first tab doesn't show the other tab's entry)");
  const r = (await tab.undoImportBatch(b.id))!;
  eq(`${r.keptChanged.join()}|${r.keptUsed.sort().join()}`, "HDFC|Dining,Food,Ravi", "what another tab changed or uses stays");
  eq(balance(tab, hdfc.id), 500000, "and this tab shows it");
  eq(tab.getState().transactions.map((t) => t.id).join(), "theirs", "with the other tab's entry");
  const x = await bring(tab, "feb.csv", FEB);
  const twice = await Promise.all([tab.undoImportBatch(x.id), tab.undoImportBatch(x.id)]);
  eq([...twice, await other.undoImportBatch(x.id)].map((u) => u?.transactions ?? "null").join(), "2,null,null", "tapped twice, and again in the other tab: undone once");
}

section("[undo] a record written by v1.1.0 is undone as v1.1.0 did, but what a person changed since stays");
{
  const asOld = async (db: StorageAdapter, b: ImportBatch): Promise<void> => {
    const old: ImportBatch = { ...b };
    delete old.createdRecords;
    delete old.version;
    delete old.alreadyThere;
    delete old.previousAliases;
    await db.batch([{ collection: Collections.importBatches, op: "put", value: old }]);
  };
  const db = createMemoryStorage(SCHEMA);
  const store = await newStore(db);
  const a = await bring(store, "jan.csv", OTHER_BANK, CREATE);
  await asOld(db, a);
  await new Promise((r) => setTimeout(r, 15)); // no one edits as soon as this
  await store.saveAccount({ ...store.getState().accounts.find((x) => x.name === "HDFC")!, openingBalance: 500000 });
  const r = (await store.undoImportBatch(a.id))!;
  eq(`${r.transactions}|${r.accounts}|${r.categories}|${r.people}|${r.keptChanged}|${r.keptUsed}`, "1|0|2|0|HDFC|Ravi", "the account has a later edit time than the import, so it stays, with its owner");
  eq(balance(store, store.getState().accounts.find((x) => x.name === "HDFC")!.id), 500000, "and with its 500,000");
  eq((await deleted(store)).length, 3, "it can't tell that the records never left, so they are remembered");
  // Every kind of record that an import creates, changed since or not.
  const again = await bring(store, "jan.csv", OTHER_BANK.replaceAll("HDFC", "ICICI").replaceAll("Ravi", "Meera"), { accountMap: { ICICI: NEW_ENTITY }, personMap: { Meera: NEW_ENTITY } });
  await asOld(db, again);
  const [infyIn, tcsIn] = [await bringHoldings(store, "a.csv", [buy("INFY", "2024-01-10", 60, 1500)]), await bringHoldings(store, "b.csv", [buy("TCS", "2024-01-10", 5, 3000)])];
  for (const b of [infyIn, tcsIn]) await asOld(db, b);
  await new Promise((r) => setTimeout(r, 15));
  const s = store.getState();
  await store.saveCategory({ ...s.categories.find((c) => c.name === "Dining")!, name: "Eating out" });
  await store.savePerson({ ...s.people.find((p) => p.name === "Meera")!, name: "Meera K" });
  await store.saveHolding({ ...s.holdings.find((h) => h.name === "INFY")!, name: "Infosys" });
  const kept = [];
  for (const b of [again, infyIn, tcsIn]) kept.push(...(await store.undoImportBatch(b.id))!.keptChanged);
  const left = store.getState();
  eq(kept.sort().join(), "Eating out,Infosys,Meera K", "a category, a person and a holding with a new name stay too");
  eq(`${names(left.accounts)}|${names(left.categories)}|${names(left.holdings)}`, "HDFC,Salary bank|Eating out,Food|Infosys", "and what no one touched goes: the other account and holding");
  for (const h of left.holdings) await store.deleteHolding(h.id);
  const [jan, feb] = [await bring(store, "jan.csv", JAN), await bring(store, "feb.csv", FEB)];
  await asOld(db, jan);
  await asOld(db, feb);
  await store.undoImportBatch(jan.id);
  eq(balance(store), 99100, "a shared row goes with the first: 100,000 - 900");
  await store.saveHolding(infy);
  await store.saveHoldingEvent(estimate);
  const h = await bringHoldings(store, "broker.csv", TRADES, { mineChoices: { H: "replace" } });
  await asOld(db, { ...h, kind: undefined });
  await store.undoImportBatch(h.id);
  eq(store.getState().holdingEvents.map((e) => `${e.id} ${e.amount}`).join(), "e1 146000", "a holdings import without a kind: the estimate is back");
}

section("[undo] a tab that still runs v1.1.0 can't undo an import of this version (BUG-93)");
{
  // It has the same undo records, and doesn't know that an import takes entries out or changes them. Its undo starts
  // from `kind` and `createdHoldingIds` in the record itself. Without them it stops before it writes anything. Its
  // list and its clean-up need the other fields.
  const db = createMemoryStorage(SCHEMA);
  const store = await newStore(db);
  const stored = async (): Promise<string> =>
    ((await db.collection(Collections.importBatches).getAll()) as (Partial<ImportBatch> & StoredImport)[])
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((b) => `${b.label} ${"kind" in b || "createdHoldingIds" in b ? "can be undone" : "refused"} ${typeof b.counts.events}${typeof b.counts.holdings}`)
      .join(", ");
  const jan = await bring(store, "jan.csv", JAN);
  await bring(store, "feb.csv", FEB);
  const broker = await bringHoldings(store, "broker.csv", [buy("INFY", "2024-01-10", 60, 1500)]);
  eq(await stored(), "jan.csv refused numbernumber, feb.csv refused numbernumber, broker.csv refused numbernumber", "an import of either kind");
  await store.undoImportBatch(jan.id);
  eq(await stored(), "feb.csv refused numbernumber, broker.csv refused numbernumber", "and one that an undo passed rows to");
  const [last, first] = await store.listImportBatches();
  eq(`${last!.kind} ${last!.createdHoldingIds.length}|${first!.kind} ${first!.addedTransactionIds!.length}`, "holdings 1|transactions 2", "here each is read as it was written");
  const r = (await store.undoImportBatch(broker.id))!;
  await store.undoImportBatch(first!.id);
  eq(`${r.events} ${r.holdings}|${store.getState().holdings.length} ${store.getState().transactions.length} ${await stored()}`, "1 1|0 0 ", "and undone in full");
}

section("[undo] what the history and the question say");
{
  const both = rec("A", 1, {
    addedTransactionIds: ["a", "b"],
    createdAccountIds: ["x"],
    changedTransactions: [{ id: "t", from: { type: "income" }, to: { type: "expense" } }, { id: "u", from: {}, to: { importedAs: ["r"] } }, { id: "v", from: {}, to: { excludeFromBalance: null } }],
    removedTransactions: [txn("c")],
  });
  eq(importSummary(both), "2 transactions · 1 new account · 1 entry turned round · 1 entry changed · 1 entry matched to the file · 1 entry taken out", "everything an import did");
  eq(
    undoQuestion(both),
    "Undo the import “A.csv”? This takes out what it added (2 transactions and 1 new account), including rows you edited since, puts back what it took out and sets back what it changed. Something it created stays if you changed it since or still use it. Rows that a later import on this device has too stay, until you undo that one.",
    "the question",
  );
  const out = rec("B", 1, { replacedOpenings: [estimate, { ...estimate, id: "e2" }] });
  eq(`${importSummary(out)}|${undoQuestion(out)}`, "2 entries taken out|Undo the import “B.csv”? This puts back what it took out.", "an import that only took entries out");
  const changed = rec("C", 1, { changedEvents: [{ id: "t", from: {}, to: { importedAs: ["r"] } }] });
  eq(`${importSummary(changed)}|${undoQuestion(changed)}`, "1 entry matched to the file|Undo the import “C.csv”? This sets back what it changed.", "and one that only matched one");
  const result = { transactions: 0, events: 0, holdings: 0, accounts: 0, categories: 0, people: 0, putBack: 0, changedBack: 0, madeOther: 0, keptChanged: [], keptUsed: [], handedOver: [], newerOpening: [], rests: [] };
  eq(
    text({ ...result, alsoPaid: [1, 2, 3, 4, 5, 6, 7].map((n) => txn(`t${n}`, { date: `2026-0${n}-05`, amount: n * 100.5, note: n === 2 ? undefined : `Bill ${n}` })) }),
    `Import undone. / Auto-pay now records payments for the same amounts as “Bill 1” (₹100.50 on ${formatDate("2026-01-05")}), “No note” (₹201 on ${formatDate("2026-02-05")}), “Bill 3” (₹301.50 on ${formatDate("2026-03-05")}), “Bill 4” (₹402 on ${formatDate("2026-04-05")}), “Bill 5” (₹502.50 on ${formatDate("2026-05-05")}) and 2 more. If you keep the card's imports, delete the ones that are the same payment, not auto-pay's. If you will undo those imports too, wait: auto-pay's payments go with them.`,
    "entries next to auto-pay's payments: the first five",
  );
  const paid = rec("D", 1, { removedTransactions: [txn("c")], paidBy: { c: { payment: "autopay:CC:2026-09-28", since: "2026-12-01T10:00:00.000Z" } } });
  eq(undoQuestion(paid), "Undo the import “D.csv”? This puts back what it took out. What it took out for a card's payment stays out while a later import still makes auto-pay record that payment.", "one that took out a card's payment");
  eq(`${importSummary(rec("E", 1))}|${undoQuestion(rec("E", 1))}`, "nothing it added is here now|Undo the import “E.csv”? Nothing it added is here now.", "one whose rows are all gone");
  eq(text(null), "There was nothing left to undo.", "nothing left");
  eq(`${UNDO_DAYS}|${UNDO_IMPORTS}|${UNDO_LIMITS}`, "30|100|your last 100 imports, for 30 days each", "BUG-63: both limits, from the numbers the store uses");
}

/** Two devices in one folder, with what `setup` puts there on both. */
const devices = async (setup: (s: PortfolioStore) => Promise<void>): Promise<[Device, Device, FakeGoogle]> => {
  const google = pretendGoogle();
  const who = google.account("asha@example.com");
  google.folder("F1", "Family", who);
  const connect = async (): Promise<Device> => {
    const d = await device(google);
    d.window.signsIn(who);
    d.picker.picks("F1");
    await d.sync.connectFolder(API_KEY);
    await d.sync.setupVault("pass word 1");
    await d.sync.startupCheck();
    return d;
  };
  const phone = await connect();
  await setup(phone.store);
  await syncs(phone);
  const laptop = await connect();
  await syncs(laptop);
  await later();
  return [phone, laptop, google];
};
/** One sync with every suggestion taken: what the merge asked, with the suggestion. */
const syncs = async (d: Device): Promise<string> => {
  await later();
  let asked = "";
  if ((await d.sync.startupCheck()).kind === "review") {
    const remote = (await d.sync.checkRemote())!;
    if (remote.hasLocalChanges) {
      const merge = await d.sync.previewMerge(remote.doc, remote.fileId);
      asked = [...merge.plan.conflicts.map((c) => `${c.changedFields.join("+")} ${c.suggestion}`), ...merge.plan.deletions.map((x) => `${x.id.slice(0, 7)} ${x.suggestion}`)].join();
      await d.sync.commitMerge(merge, {});
    } else await d.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
  }
  if (d.store.getState().dirty) await d.sync.syncNow();
  return asked;
};
const shopping: Transaction = { id: "t", date: "2026-01-20", type: "expense", accountId: "A1", personId: "p1", amount: 500, currency: "INR", note: "Shop", updatedAt: "" };
const SHOP = "Date,Note,Amount\n2026-01-20,SHOP 123 POS,-500\n";
/** The balance of each device. */
const money = (...d: Device[]): string => d.map((x) => balance(x.store)).join();
const plain = async (s: PortfolioStore): Promise<void> => {
  await s.savePerson({ id: "p1", name: "Asha" });
  await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
};
const typedShop = async (s: PortfolioStore): Promise<void> => {
  await plain(s);
  await s.saveTransaction(shopping);
};
/** Every device syncs until nothing is left to send, `first` first. What the merges asked. */
const allSync = async (first: Device, second: Device): Promise<string> => {
  const asked = [];
  for (const d of [first, second, first, second]) asked.push(await syncs(d));
  return asked.filter(Boolean).join(", ");
};

section("[marks] an import that only knows an entry or a holding again never wins over an edit on another device");
for (const first of ["phone", "laptop"] as const) {
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await s.saveCategory({ id: "gifts", name: "Gifts" });
    await s.saveTransaction(shopping);
    await s.saveHolding({ id: "H", name: "INFY", personId: "p1", accountId: "A1", assetClass: "equity", currency: "INR" });
    await s.saveHoldingEvent({ id: "e", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  });
  const shop = (d: Device): Transaction => d.store.getState().transactions[0]!;
  await laptop.store.saveTransaction({ ...shop(laptop), categoryId: "gifts", note: "Birthday" });
  await laptop.store.saveHolding({ ...laptop.store.getState().holdings[0]!, name: "Infosys", ticker: "NSE:INFY" });
  await laptop.store.saveHoldingEvent({ ...laptop.store.getState().holdingEvents[0]!, note: "interim" });
  await later();
  const was = shop(phone);
  await bring(phone.store, "jan.csv", SHOP);
  await bringHoldings(phone.store, "broker.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }], { alikeChoices: { H: "same" } });
  const { transactions, holdings, holdingEvents } = phone.store.getState();
  eq(`${transactions.length}|${transactions[0]!.importedAs?.length}|${transactions[0]!.updatedAt === was.updatedAt}|${holdingEvents.length}|${holdingEvents[0]!.importedAs?.length}|${holdings[0]!.importSymbols?.join()}`, "1|1|true|1|1|INFY", "(the phone's files only match what is there, and that is no edit)");
  const order = first === "phone" ? [phone, laptop, phone] : [laptop, phone, laptop];
  const asked = [];
  for (const d of order) asked.push(await syncs(d));
  eq(asked.join(), first === "phone" ? ",categoryId+note mine,name+ticker mine,note mine," : ",categoryId+note theirs,name+ticker theirs,note theirs,", `${first} first: the merge names only what the laptop changed, and suggests that`);
  for (const d of [phone, laptop]) {
    const s = d.store.getState();
    eq(`${shop(d).note}|${shop(d).categoryId}|${s.holdings[0]!.name}|${s.holdings[0]!.ticker}|${s.holdingEvents[0]!.note}`, "Birthday|gifts|Infosys|NSE:INFY|interim", "every edit is there");
    eq(`${shop(d).importedAs?.length}|${s.holdings[0]!.importSymbols?.join()}|${s.holdingEvents[0]!.importedAs?.length}`, "1|INFY|1", "with the marks");
    await bring(d.store, "again.csv", SHOP);
    eq(`${balance(d.store)}|${d.store.getState().holdingEvents.length}`, "99500|1", "so the file brings nothing twice: 100,000 - 500, and one dividend");
  }
}
{
  // Nothing else differs: nothing to ask. And an undo takes the mark off without an edit time.
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await s.saveTransaction(shopping);
  });
  const b = await bring(phone.store, "jan.csv", SHOP);
  await laptop.store.savePerson({ id: "p2", name: "Ravi" });
  const at = laptop.store.getState().transactions[0]!.updatedAt;
  eq([await syncs(laptop), await syncs(phone), await syncs(laptop)].join("|"), "||", "a mark that only one device has isn't asked about");
  eq(laptop.store.getState().transactions[0]!.importedAs?.length, 1, "and both have it");
  await phone.store.undoImportBatch(b.id);
  eq(`${phone.store.getState().transactions[0]!.importedAs}|${phone.store.getState().transactions[0]!.updatedAt === at}`, "undefined|true", "undone: the mark goes, and the edit time stays");
}

section("[undo] BUG-23: a sale deleted by hand stays out of the next import, also with a value typed for the rest");
{
  const sold: CanonicalRow = { action: "sell", date: "2026-05-01", symbol: "LAKE", amount: 60000 };
  const flatCost: CanonicalRow = { action: "opening", date: "2025-01-10", symbol: "LAKE", amount: 100000 };
  const saleIn = (s: PortfolioStore): HoldingEvent => s.getState().holdingEvents.find((e) => e.type === "sell")!;
  const flat = async (s: PortfolioStore, rows: CanonicalRow[]): Promise<ImportBatch> => {
    await s.saveHolding({ id: "L", name: "Lake Flat", personId: "p1", accountId: "A1", assetClass: "realestate", currency: "INR", incomeMode: "accumulating", ticker: "LAKE", cashAccountId: "A1", cashLinkFrom: "2026-01-01" });
    const b = await bringHoldings(s, "broker.csv", rows, { mineChoices: { L: "add" } });
    await s.saveHoldingEvent({ id: newRestId(saleIn(s).id), holdingId: "L", type: "valuation", date: TODAY, amount: 40000 });
    await later();
    return b;
  };
  /** The next file with the same rows: what the review has as new and as left out, and what is there after. */
  const next = async (s: PortfolioStore, rows: CanonicalRow[]): Promise<string> => {
    await later();
    const x = s.getState();
    const plan = planImport(rows, { targetAccountId: "A1", targetPersonId: "p1", defaultAssetClass: "equity", defaultCurrency: "INR", holdings: x.holdings, events: x.holdingEvents, deletions: x.settings.deletions, asOf: TODAY, mineChoices: { L: "add" } });
    const h = plan.holdings[0]!;
    await s.applyImport(plan, { label: "broker.csv" });
    const { accounts, transactions, fx, holdings, holdingEvents } = s.getState();
    return `${h.newEvents.map((e) => e.type).join()}|${h.left.map((l) => `${l.entry.type} ${l.why}`).join()}|${accountBalances(accounts, transactions, fx, TODAY, cashMovements(holdings, holdingEvents, accounts, TODAY)).get("A1")}`;
  };
  const two = [flatCost, sold];
  const s = await newStore();
  await flat(s, two);
  await s.deleteHoldingEvent(saleIn(s).id);
  eq(await next(s, two), "|opening known,sell deleted|100000", "the sale stays out and is listed as deleted, and the bank account doesn't move");
  // Two equal ones made one, and the one that stayed deleted: neither row comes back.
  const s2 = await newStore();
  await flat(s2, two);
  await s2.saveHoldingEvent({ id: "typed", holdingId: "L", type: "sell", date: "2026-05-01", amount: 60000 });
  await later();
  ok(await s2.dropDouble("holdingEvents", saleIn(s2).id, "typed"), "the imported one goes, its value to the other");
  eq(await next(s2, two), "|opening known,sell known|160000", "its row is the one that stays");
  await s2.deleteHoldingEvent("typed");
  eq(await next(s2, two), "|opening known,sell deleted|100000", "that one deleted with its value: the row stays out");
  // The undo of an import takes the value along too, and its rows can come in again.
  for (const [what, rows, text] of [["one sale", [sold], "sell||160000"], ["two rows", two, "opening,sell||160000"]] as const) {
    const s3 = await newStore();
    if (rows.length === 1) await s3.saveHoldingEvent({ id: "cost", holdingId: "L", type: "opening", date: "2025-01-10", amount: 100000 });
    const b = await flat(s3, [...rows]);
    await s3.exportForPublish();
    eq((await s3.undoImportBatch(b.id))!.rests.length, 1, `an import of ${what}, undone: the value goes too`);
    eq(await next(s3, [...rows]), text, "and the next one has the rows as new");
  }
  // After a sync the other device knows it as well.
  const [phone, laptop] = await devices(async (x) => {
    await plain(x);
    await flat(x, two);
  });
  await phone.store.deleteHoldingEvent(saleIn(phone.store).id);
  await allSync(phone, laptop);
  const before = laptop.store.getState().holdingEvents.length;
  eq(`${(await next(laptop.store, two)).split("|")[1]}|${laptop.store.getState().holdingEvents.length - before}`, "opening known,sell deleted|0", "deleted on the phone: the laptop's next import leaves it out");
}

section("[marks] BUG-23: two equal sales made one on one device or on both: what is left is there once, as corrected last");
for (const other of ["the same", "the rest corrected"] as const) {
  for (const phoneFirst of [true, false]) {
    const sold: CanonicalRow = { action: "sell", date: "2026-05-01", symbol: "LAKE", amount: 60000 };
    const [phone, laptop] = await devices(async (s) => {
      await plain(s);
      await s.saveHolding({ id: "L", name: "Lake Flat", personId: "p1", accountId: "A1", assetClass: "realestate", currency: "INR", incomeMode: "accumulating", ticker: "LAKE" });
      await s.saveHoldingEvent({ id: "cost", holdingId: "L", type: "opening", date: "2025-01-10", amount: 100000 });
      await s.saveTogether({ holdingEvents: [{ id: "mine", holdingId: "L", type: "sell", date: "2026-05-01", amount: 60000 }, { id: newRestId("mine"), holdingId: "L", type: "valuation", date: TODAY, amount: 40000 }] });
      await bringHoldings(s, "broker.csv", [sold], { mineChoices: { L: "add" }, alikeChoices: { L: "different" } });
    });
    const join = async ({ store }: Device): Promise<unknown> => store.dropDouble("holdingEvents", "mine", store.getState().holdingEvents.find((e) => e.type === "sell" && e.id !== "mine")!.id);
    await join(phone);
    await later();
    if (other === "the same") await join(laptop);
    else await laptop.store.saveHoldingEvent({ ...laptop.store.getState().holdingEvents.find((e) => saleOfRest(e))!, amount: 45000 });
    await (phoneFirst ? allSync(phone, laptop) : allSync(laptop, phone));
    const shows = [phone, laptop].map((d) => d.store.getState().holdingEvents).map((e) => `${e.filter((x) => x.type === "valuation").length} ${currentHoldingValue(e)} ${lostSaleText(e) !== undefined}`);
    if (other === "the same") eq(shows.join("|"), "1 40000 false|1 40000 false", `made one on both (${phoneFirst ? "phone" : "laptop"} first): the 40,000 once`);
    else eq(shows.join("|"), "2 45000 true|2 45000 true", `corrected to 45,000 on the other (${phoneFirst ? "phone" : "laptop"} first): that one counts, and the holding says that its sale isn't here`);
  }
}

section("[marks] BUG-23: a sale deleted with its rest on one device goes from the other one with it");
for (const corrected of [false, true]) {
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await s.saveHolding({ id: "L", name: "Lake Flat", personId: "p1", assetClass: "realestate", currency: "INR", incomeMode: "accumulating" });
    await s.saveHoldingEvent({ id: "cost", holdingId: "L", type: "opening", date: "2025-01-10", amount: 100000 });
    await s.saveTogether({ holdingEvents: [{ id: "sale", holdingId: "L", type: "sell", date: "2026-05-01", amount: 60000 }, { id: newRestId("sale"), holdingId: "L", type: "valuation", date: TODAY, amount: 40000 }] });
  });
  const here = (d: Device): string => d.store.getState().holdingEvents.map((e) => `${e.type} ${e.amount}`).sort().join(", ");
  eq(here(laptop), "opening 100000, sell 60000, valuation 40000", "both have all three");
  await phone.store.deleteHoldingEvent("sale");
  await later();
  // The laptop has something of its own, so it is asked. Or it has just corrected the rest.
  if (corrected) await laptop.store.saveHoldingEvent({ ...laptop.store.getState().holdingEvents.find((e) => saleOfRest(e))!, amount: 45000 });
  else await laptop.store.savePerson({ id: "p2", name: "Ravi" });
  const asked = await allSync(phone, laptop);
  if (!corrected) {
    eq(asked, "sale delete,rest-" + asked.split("rest-")[1]!, "the merge asks about both");
    eq(asked.split(" ").pop(), "delete", "and suggests to delete the rest too");
    eq(`${here(phone)}|${here(laptop)}`, "opening 100000|opening 100000", "neither has a value of a rest without its sale");
  } else {
    // Corrected after the deletion, so it is suggested kept. It says that its sale isn't here.
    eq(`${here(phone)}|${here(laptop)}`, "opening 100000, valuation 45000|opening 100000, valuation 45000", "a rest corrected later is kept, as every later edit");
    ok(lostSaleText(laptop.store.getState().holdingEvents) !== undefined, "and the holding says that its sale isn't here any more");
  }
}

{
  // The sale came from a file, and both devices have it with its rest. The import is undone on one.
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await s.saveHolding({ id: "L", name: "Lake Flat", personId: "p1", accountId: "A1", assetClass: "realestate", currency: "INR", incomeMode: "accumulating", ticker: "LAKE" });
    await s.saveHoldingEvent({ id: "cost", holdingId: "L", type: "opening", date: "2025-01-10", amount: 100000 });
    await bringHoldings(s, "broker.csv", [{ action: "sell", date: "2026-05-01", symbol: "LAKE", amount: 60000 }], { mineChoices: { L: "add" } });
    const sale = s.getState().holdingEvents.find((e) => e.type === "sell")!;
    await s.saveTogether({ holdingEvents: [sale, { id: newRestId(sale.id), holdingId: "L", type: "valuation", date: TODAY, amount: 40000 }] });
  });
  await phone.store.undoImportBatch((await phone.store.listImportBatches())[0]!.id);
  await laptop.store.savePerson({ id: "p2", name: "Ravi" });
  await allSync(phone, laptop);
  eq([phone, laptop].map((d) => d.store.getState().holdingEvents.map((e) => e.type).join()).join("|"), "opening|opening", "an import undone on one device: the sale and its rest go from both");
}

section("[marks] the same file on two devices, and an edit in between: the edit is suggested over the later import");
{
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
  });
  await bring(laptop.store, "jan.csv", OTHER_BANK, CREATE);
  await bringHoldings(laptop.store, "broker.csv", [buy("INFY", "2024-01-10", 60, 1500)]);
  await later();
  const s = laptop.store.getState();
  await laptop.store.saveTransaction({ ...s.transactions[0]!, note: "Birthday" });
  await laptop.store.saveAccount({ ...s.accounts.find((a) => a.name === "HDFC")!, openingBalance: 7000 });
  await laptop.store.savePerson({ ...s.people.find((p) => p.name === "Ravi")!, name: "Ravi K" });
  await laptop.store.saveCategory({ ...s.categories.find((c) => c.name === "Dining")!, name: "Eating out" });
  await laptop.store.saveHolding({ ...s.holdings[0]!, name: "Infosys" });
  await laptop.store.saveHoldingEvent({ ...s.holdingEvents[0]!, fees: 20 });
  await later();
  await bring(phone.store, "jan.csv", OTHER_BANK, CREATE);
  await bringHoldings(phone.store, "broker.csv", [buy("INFY", "2024-01-10", 60, 1500)]);
  await syncs(laptop);
  eq(await syncs(phone), "name theirs,openingBalance theirs,name theirs,note theirs,name theirs,fees theirs", "the phone imported later and edited nothing: the laptop's copy of each");
  await syncs(laptop);
  for (const d of [phone, laptop]) {
    const now = d.store.getState();
    eq(`${names(now.people)}|${names(now.categories)}|${names(now.holdings)}|${now.transactions.map((t) => t.note)}|${now.holdingEvents.map((e) => e.fees)}`, "Asha,Ravi K|Eating out,Food|Infosys|Birthday|20", "all six edits are there");
  }
  // What an import writes is still newer than a deletion made before it.
  await laptop.store.deleteTransaction(laptop.store.getState().transactions[0]!.id);
  await later();
  await phone.store.undoImportBatch((await phone.store.listImportBatches()).find((b) => b.kind === "transactions")!.id);
  await later();
  await bring(phone.store, "jan.csv", OTHER_BANK, { accountMap: { HDFC: phone.store.getState().accounts.find((a) => a.name === "HDFC")!.id }, personMap: { Ravi: phone.store.getState().people.find((p) => p.name === "Ravi K")!.id } });
  await syncs(laptop);
  eq(await syncs(phone), "imptxn: keep", "brought again after it was deleted on the laptop: suggested to stay");
}

section("[marks] what an undo puts back never wins over an edit on another device");
for (const shared of [false, true]) {
  // The phone's file takes out the shopping, as a payment into a card that it changes it to. The laptop edits it meanwhile.
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await s.saveHolding(infy);
    await s.saveHoldingEvent({ ...estimate, note: "typed" });
  });
  const typedAt = phone.store.getState().holdingEvents[0]!.editedAt;
  await laptop.store.saveHoldingEvent({ ...laptop.store.getState().holdingEvents[0]!, note: "from the old statement" });
  await later();
  const b = await bringHoldings(phone.store, "broker.csv", TRADES, { mineChoices: { H: "replace" } });
  if (shared) await syncs(phone);
  await phone.store.undoImportBatch(b.id);
  const back = phone.store.getState().holdingEvents[0]!;
  eq(`${phone.store.getState().holdingEvents.length}|${back.editedAt === typedAt}|${editTime(back) === Date.parse(typedAt!)}`, shared ? "1|false|true" : "1|true|true", shared ? "synced meanwhile: written again, and last edited when it was typed" : "never synced: exactly as it was");
  await syncs(phone);
  eq(await syncs(laptop), "note mine", "the laptop's note is the later edit");
  await syncs(phone);
  eq([phone, laptop].map((d) => d.store.getState().holdingEvents[0]!.note).join(), "from the old statement,from the old statement", "and both have it");
}
{
  // An entry read the wrong way round, edited, then turned round by a second import, and the undo that turns it back.
  const store = await newStore();
  await store.saveSettings({ author: "Ravi" });
  await bring(store, "wrong.csv", SHOP, {}, { expenseIsNegative: false });
  await store.saveTransaction({ ...store.getState().transactions[0]!, note: "Birthday" });
  const was = store.getState().transactions[0]!;
  await store.saveSettings({ author: "Asha" });
  await later();
  const b = await bring(store, "right.csv", SHOP, {}, { turned: "turn" });
  const turned = store.getState().transactions[0]!;
  eq(`${was.type} ${turned.type}|${turned.updatedAt > was.updatedAt}`, "income expense|true", "(turned round on purpose: an edit)");
  await store.undoImportBatch(b.id);
  const back = store.getState().transactions[0]!;
  eq(`${back.type}|${back.updatedAt === was.updatedAt}|${back.author}`, "income|true|Ravi", "back with the edit time and the author it had");
  // Edited once more after it was turned round: that edit's time stays.
  await later();
  const again = await bring(store, "right.csv", SHOP, {}, { turned: "turn" });
  await later();
  await store.saveTransaction({ ...store.getState().transactions[0]!, note: "Birthday gift" });
  const edit = store.getState().transactions[0]!.updatedAt;
  await store.undoImportBatch(again.id);
  eq(store.getState().transactions.map((t) => `${t.type} ${t.note} ${t.updatedAt === edit}`).join(), "income Birthday gift true", "an edit since keeps its own time");
}

for (const first of ["phone", "laptop"] as const) {
  // The other device has the entry turned round when that import is undone: the undo is the newer write there too.
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await bring(s, "wrong.csv", SHOP, {}, { expenseIsNegative: false });
  });
  const b = await bring(phone.store, "right.csv", SHOP, {}, { turned: "turn" });
  await allSync(phone, laptop);
  eq(money(phone, laptop), "99500,99500", "(turned round on both)");
  await laptop.store.saveTransaction({ ...shopping, id: "lunch", amount: 20 });
  await phone.store.undoImportBatch(b.id);
  await allSync(...(first === "phone" ? [phone, laptop] as const : [laptop, phone] as const));
  eq(money(phone, laptop), "100480,100480", `${first} first: money in again on both, 100,000 + 500 - 20`);
}

section("[marks] two copies that say the same keep the earlier time they were recorded, so a typed value stays (BUG-86)");
for (const first of ["phone", "laptop"] as const) {
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await s.saveHolding(infy);
  });
  await bringHoldings(phone.store, "broker.csv", TRADES);
  await later();
  await phone.store.saveHoldingEvent({ id: "v", holdingId: "H", type: "valuation", date: TODAY, amount: 200000, createdAt: new Date().toISOString() });
  await later();
  await bringHoldings(laptop.store, "broker.csv", TRADES);
  const value = (d: Device): number | null => currentHoldingValue(d.store.getState().holdingEvents);
  const early = phone.store.getState().holdingEvents.map((e) => `${e.id} ${e.createdAt}`).sort().join();
  const order = first === "phone" ? [phone, laptop, phone] : [laptop, phone, laptop];
  for (const d of order) eq(await syncs(d), "", `${first} first: nothing to ask`);
  eq([phone, laptop].map(value).join(), "200000,200000", "the typed 200,000 still shows on both");
  const time = (d: Device): string => d.store.getState().holdingEvents.map((e) => `${e.id} ${e.createdAt}`).sort().join();
  eq(`${time(phone) === early}|${time(laptop) === early}`, "true|true", "and both have the phone's times");
}
{
  // The other device runs v1.1.0, which keeps the later time. Its snapshot loads here without a review.
  // Its times are the ones of a value typed there before the file came (BUG-127), so nothing tells the two apart:
  // both ask for a value, as v1.1.0 does by itself.
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank"));
    await s.saveHolding(infy);
    await bringHoldings(s, "broker.csv", TRADES);
    await later();
    await s.saveHoldingEvent({ id: "v", holdingId: "H", type: "valuation", date: TODAY, amount: 200000, createdAt: new Date().toISOString() });
  });
  await later();
  const at = new Date().toISOString();
  const doc = (await laptop.store.exportWithFingerprint()).doc;
  const events = (doc.data.holdingEvents as HoldingEvent[]).map((e) => (e.id === "v" ? e : { ...e, createdAt: at }));
  await laptop.store.applyDocument({ ...doc, data: { ...doc.data, holdingEvents: events } }, { dirty: true });
  await laptop.store.savePerson({ id: "p2", name: "Ravi" });
  eq(currentHoldingValue(laptop.store.getState().holdingEvents), null, "(the laptop has the later times, and a dash)");
  await syncs(laptop);
  eq((await phone.sync.startupCheck()).kind, "applied", "(only times and one more person: loaded by itself)");
  eq(`${names(phone.store.getState().people)}|${currentHoldingValue(phone.store.getState().holdingEvents)}|${phone.store.getState().dirty}`, "Asha,Ravi|null|false", "the phone takes the later times, and asks for a value too");
  await later();
  await phone.store.saveHoldingEvent({ id: "v2", holdingId: "H", type: "valuation", date: TODAY, amount: 200000, createdAt: new Date().toISOString() });
  await phone.sync.syncNow();
  await syncs(laptop);
  eq([phone, laptop].map((d) => `${currentHoldingValue(d.store.getState().holdingEvents)} ${d.store.getState().dirty}`).join(), "200000 false,200000 false", "typed once more, it shows on both, and that is the end of it");
}

section("[marks] a value typed before the file came to that device isn't the value of what the file added (BUG-127)");
for (const first of ["phone", "laptop"] as const) {
  const [ten, five] = [buy("INFY", "2025-06-01", 10, 100), buy("INFY", "2025-12-01", 5, 100)];
  // 10 units on both. The phone imports 5 more. The laptop, not knowing, gets 1,100 typed for its 10, and then the same file.
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await s.saveHolding(infy);
    await bringHoldings(s, "june.csv", [ten]);
  });
  await bringHoldings(phone.store, "december.csv", [ten, five]);
  await later();
  await laptop.store.saveHoldingEvent({ id: "v", holdingId: "H", type: "valuation", date: TODAY, amount: 1100, createdAt: new Date().toISOString() });
  await later();
  await bringHoldings(laptop.store, "december.csv", [ten, five]);
  const value = (d: Device): string => String(currentHoldingValue(d.store.getState().holdingEvents));
  eq(value(laptop), "null", "(the laptop asks for a new value: 1,100 was before the file)");
  for (const d of first === "phone" ? [phone, laptop, phone] : [laptop, phone, laptop]) eq(await syncs(d), "", `${first} first: nothing to ask`);
  eq([phone, laptop].map(value).join(), "null,null", "and it still does after the sync, on both");
  await later();
  await phone.store.saveHoldingEvent({ id: "v2", holdingId: "H", type: "valuation", date: TODAY, amount: 1650, createdAt: new Date().toISOString() });
  await syncs(phone);
  await syncs(laptop);
  eq([phone, laptop].map(value).join(), "1650,1650", "a value typed now is the one of all units, on both");
}
{
  // The same when a file is loaded, not merged: `held` is on the device that loads, `came` in the file.
  const loaded = async (held: string, heldValue: string | null, came: string, cameValue: string | null, valued = "H"): Promise<string> => {
    const at = (h: string): string => `2026-01-06T${h}:00:00.000Z`;
    const events = (buy: string, value: string | null): HoldingEvent[] => [
      { id: "ten", holdingId: "H", type: "buy", date: "2025-06-01", units: 10, amount: 1000, createdAt: "2025-06-01T10:00:00.000Z" },
      { id: "five", holdingId: "H", type: "buy", date: "2025-12-01", units: 5, amount: 500, createdAt: at(buy) },
      ...(value === null ? [] : [{ id: "v", holdingId: valued, type: "valuation" as const, date: "2026-01-06", amount: 1100, createdAt: at(value) }]),
    ];
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.savePerson({ id: "p1", name: "Asha" });
    await store.saveHolding(infy);
    for (const e of events(held, heldValue)) await store.saveHoldingEvent(e);
    const { doc } = await store.exportWithFingerprint();
    await store.applyDocument({ ...doc, data: { ...doc.data, holdingEvents: events(came, cameValue) } });
    const now = store.getState();
    return `${now.holdingEvents.find((e) => e.id === "five")!.createdAt!.slice(11, 13)} ${currentHoldingValue(now.holdingEvents)} ${now.dirty}`;
  };
  eq(await loaded("09", null, "11", "10"), "11 null false", "the file's later time stays: its value was typed before the 5 units came there");
  eq(await loaded("09", null, "11", "12"), "09 1100 true", "typed after both: the earlier time, and the value shows");
  eq(await loaded("09", "10", "11", "10"), "09 1100 true", "saved again here, where the 5 units already were: it is the value of all 15");
  eq(await loaded("11", null, "09", "10"), "09 1100 false", "and so when the file has the earlier time");
  eq((await loaded("09", null, "11", "10", "gold")).slice(0, 2), "09", "a value of another holding says nothing about this one");
}

{
  // The laptop's value goes to Drive before the file comes to the laptop: the phone has it too then.
  const [ten, five] = [buy("INFY", "2025-06-01", 10, 100), buy("INFY", "2025-12-01", 5, 100)];
  const [phone, laptop] = await devices(async (s) => {
    await s.savePerson({ id: "p1", name: "Asha" });
    await s.saveAccount(bank("A1", "Salary bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }));
    await s.saveHolding(infy);
    await bringHoldings(s, "june.csv", [ten]);
  });
  await bringHoldings(phone.store, "december.csv", [ten, five]);
  await later();
  await laptop.store.saveHoldingEvent({ id: "v", holdingId: "H", type: "valuation", date: TODAY, amount: 1100, createdAt: new Date().toISOString() });
  await syncs(laptop);
  await syncs(phone);
  await later();
  await bringHoldings(laptop.store, "december.csv", [ten, five]);
  await syncs(laptop);
  await syncs(phone);
  eq([phone, laptop].map((d) => currentHoldingValue(d.store.getState().holdingEvents)).join(), ",", "synced before the file came: both ask for a value of the 15 units");
}

section("[marks] an entry deleted on one device while a file on the other one finds it: the row isn't lost");
for (const first of ["phone", "laptop"] as const) {
  const [phone, laptop] = await devices(typedShop);
  const [a, b] = first === "phone" ? [phone, laptop] : [laptop, phone];
  await laptop.store.deleteTransaction("t");
  await later();
  await bring(phone.store, "jan.csv", SHOP);
  eq(`${money(phone, laptop)}|${phone.store.getState().transactions.map((t) => t.id).join()}`, "99500,100000|t", "(the phone's file only marks it, and the laptop hasn't heard)");
  eq(await allSync(a, b), "t keep", `${first} first: suggested to stay`);
  eq(money(phone, laptop), "99500,99500", "100,000 less the 500 that the bank has, on both");
  // Deleted once more, now that both know the row: that is what the person wants.
  await laptop.store.deleteTransaction("t");
  await phone.store.saveTransaction({ ...shopping, id: "lunch", amount: 20 });
  eq(await allSync(a, b), "t delete", "deleted knowing it: suggested to go");
  eq(money(phone, laptop), "99980,99980", "and it does, on both");
  await bring(phone.store, "again.csv", SHOP, { deletions: await deleted(phone.store) });
  eq(money(phone), "99980", "and the file doesn't bring it back, as with any row deleted by hand");
}
{
  // Delete chosen against the suggestion: a third time isn't asked, as the list then has the row.
  const [phone, laptop] = await devices(typedShop);
  await laptop.store.deleteTransaction("t");
  await later();
  await bring(phone.store, "jan.csv", SHOP);
  await syncs(phone);
  await laptop.sync.startupCheck();
  const remote = (await laptop.sync.checkRemote())!;
  const merge = await laptop.sync.previewMerge(remote.doc, remote.fileId);
  await laptop.sync.commitMerge(merge, {}, { [conflictKey(merge.plan.deletions[0]!)]: "delete" });
  await laptop.sync.syncNow();
  await phone.store.saveTransaction({ ...shopping, id: "lunch", amount: 20 });
  eq(await allSync(phone, laptop), "t delete", "delete chosen on the laptop: the phone's merge suggests the same");
  eq(money(phone, laptop), "99980,99980", "and it is gone on both");
}
for (const first of ["phone", "laptop"] as const) {
  // The same for a trade, deleted with its whole holding.
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await s.saveHolding(infy);
    await s.saveHoldingEvent({ id: "e", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  });
  const divs = [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 } as CanonicalRow];
  await laptop.store.deleteHolding("H");
  await later();
  await bringHoldings(phone.store, "broker.csv", divs, { alikeChoices: { H: "same" } });
  eq(phone.store.getState().holdingEvents.map((e) => `${e.id} ${e.importedAs?.length}`).join(), "e 1", "(the phone's file marks the dividend)");
  eq(await allSync(...(first === "phone" ? [phone, laptop] as const : [laptop, phone] as const)), "H keep,e keep", `${first} first: the dividend stays, and with it the holding it belongs to`);
  eq([phone, laptop].map((d) => `${d.store.getState().holdings.length} ${d.store.getState().holdingEvents.length}`).join(), "1 1,1 1", "on both");
  await laptop.store.deleteHolding("H");
  await phone.store.saveTransaction({ ...shopping, id: "lunch" });
  await allSync(phone, laptop);
  eq([phone, laptop].map((d) => `${d.store.getState().holdings.length} ${d.store.getState().holdingEvents.length}`).join(), "0 0,0 0", "deleted knowing it: gone on both");
}
{
  // Each device drops another one of the two entries of one payment: the row was in the other one each time.
  const row = importTxnIdPrefix("A1");
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await bring(s, "jan.csv", SHOP);
    const x = s.getState().transactions[0]!;
    await s.saveTransaction({ ...shopping, importedAs: [x.id] });
  });
  const x = phone.store.getState().transactions.find((t) => t.id.startsWith(row))!.id;
  await phone.store.deleteTransaction(x);
  await laptop.store.deleteTransaction("t");
  eq(await deleted(laptop.store).then((l) => l.find((d) => d.id === "t")!.rows), undefined, "(the row is still an entry there: it isn't deleted with this one)");
  await allSync(phone, laptop);
  eq(money(phone, laptop), "99500,99500", "one of the two stays: 100,000 less 500, once");
}
{
  // A backup from before the entry, restored on a device that knew the row.
  const [phone, laptop] = await devices(plain);
  const backup = await phone.store.exportDocument();
  await phone.store.saveTransaction(shopping);
  await bring(phone.store, "jan.csv", SHOP);
  await allSync(phone, laptop);
  await phone.store.applyDocument(backup, { dirty: true, recordRemoved: true });
  eq((await deleted(phone.store)).filter((d) => d.id === "t").map((d) => d.rows?.length).join(), "1", "the backup takes it out with the row");
  eq(marksOff(await deleted(phone.store)).size, 1, "and the row is off everywhere");
  await laptop.store.saveTransaction({ ...shopping, id: "lunch", amount: 20 });
  eq(await allSync(laptop, phone), "t delete", "known there: suggested to go");
  eq(money(phone, laptop), "99980,99980", "on both");
}

const plainCard = async (s: PortfolioStore): Promise<void> => {
  await plain(s);
  await s.saveAccount(bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } }));
};
const LUNCH: Transaction = { ...shopping, id: "c", accountId: "CC", date: "2026-06-10", amount: 281, note: "Lunch" };
/** A card's lunch for 281 on 10 June: the statement of the 20th, which auto-pay pays on 5 July. */
const cardLunch = async (s: PortfolioStore): Promise<void> => {
  await plainCard(s);
  await s.saveTransaction(LUNCH);
  await s.reconcileAutopay(TODAY);
};
/** The bank's file with that payment. */
const CARD_BILL = "Date,Note,Amount\n2026-07-05,CARD BILL,-281\n";
/** Each device's bank and card, and its entries but the lunch: amount, and how many rows of files it stands for. */
const books = (...d: Device[]): string =>
  d.map(({ store }) => `${balance(store)} ${balance(store, "CC")} ${[...store.getState().transactions].filter((t) => t.id !== "c").sort((a, b) => (a.id < b.id ? -1 : 1)).map((t) => `${t.id.startsWith("autopay:") ? "payment" : t.id.startsWith("imptxn:") ? "row" : t.id} ${t.amount}${t.importedAs ? `*${t.importedAs.length}` : ""}`).join()}`).join("|");
/** As the app does it: each device works its card payments out again after every change. */
const cardSync = async (first: Device, second: Device): Promise<string> => {
  const asked = [];
  for (const d of [first, second, first, second]) {
    asked.push(await syncs(d));
    await d.store.reconcileAutopay(TODAY);
  }
  return asked.filter(Boolean).join(", ");
};
const lunchIs = async (d: Device, amount: number): Promise<void> => {
  await d.store.saveTransaction({ ...d.store.getState().transactions.find((t) => t.id === "c")!, amount });
  await d.store.reconcileAutopay(TODAY);
};

section("[marks] both devices import one file and one of them undoes it, not knowing of the other's: that one's rows stay");
for (const first of ["phone", "laptop"] as const) {
  for (const when of ["after the undo", "before it"] as const) {
    // The bank paid 281. On the phone the lunch turns out to be 200, so a payment without the mark would be 200.
    const [phone, laptop] = await devices(cardLunch);
    const order = first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const);
    if (when === "before it") await bring(laptop.store, "bank.csv", CARD_BILL);
    await later();
    const made = await bring(phone.store, "bank.csv", CARD_BILL);
    if (when === "after the undo") await syncs(phone); // the laptop isn't open, so it doesn't hear of it
    await phone.store.undoImportBatch(made.id);
    await lunchIs(phone, 200);
    await later();
    if (when === "after the undo") await bring(laptop.store, "bank.csv", CARD_BILL);
    eq(books(phone, laptop), "99800 0 payment 200|99719 0 payment 281*1", `(imported on the laptop ${when} on the phone, which it doesn't know of)`);
    await cardSync(...order);
    eq(books(phone, laptop), "99719 81 payment 281*1|99719 81 payment 281*1", `${first} first, ${when}: what the bank paid stays, 100,000 - 281, and the card has 81 too much`);
    // The laptop's own import undone, now that both know of it: nothing holds the 281 any more.
    await laptop.store.undoImportBatch((await laptop.store.listImportBatches())[0]!.id);
    await laptop.store.reconcileAutopay(TODAY);
    await phone.store.saveTransaction({ ...shopping, id: "x", amount: 1 });
    await cardSync(...order);
    eq(books(phone, laptop), "99799 0 payment 200,x 1|99799 0 payment 200,x 1", "and with that one undone as well it is what the card owes: 100,000 - 200 - 1");
  }
  // A typed entry that the phone deletes, once it no longer stands for the row there.
  const [phone, laptop] = await devices(typedShop);
  const made = await bring(phone.store, "jan.csv", SHOP);
  await syncs(phone);
  await phone.store.undoImportBatch(made.id);
  await phone.store.deleteTransaction("t");
  await later();
  await bring(laptop.store, "jan.csv", SHOP);
  eq(await allSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const))), "t keep", `${first} first: an entry deleted after the undo is suggested to stay`);
  eq(books(phone, laptop), "99500 0 t 500*1|99500 0 t 500*1", "100,000 less the 500 that the laptop's file has, on both");
}

section("[undo] BUG-157: two devices import one file, and the undo takes out what it created on either of them");
{
  const TWO_BANKS = "Date,Note,Amount,Bank,Cat,Sub,Who\n2026-01-05,Shop,-500,HDFC,Food,Dining,Ravi\n2026-01-06,Wage,900,HDFC,Pay,,Ravi\n2026-01-07,Bus,-20,Salary bank,Travel,,Asha\n";
  /** Both import a bank's and a broker's file, not knowing of the other's, and are then combined. */
  const imported = async (first: "phone" | "laptop"): Promise<[Device, Device]> => {
    const [phone, laptop] = await devices(plain);
    for (const [i, d] of [phone, laptop].entries()) {
      await bring(d.store, "bank.csv", TWO_BANKS, CREATE);
      await bringHoldings(d.store, "broker.csv", [buy("GOLD", "2026-11-02", 5, 20)]);
      await d.store.savePerson({ id: `own${i}`, name: `Own ${i}` }); // so that there is something to combine
      await later();
    }
    await allSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const)));
    return [phone, laptop];
  };
  const undoBoth = async (d: Device): Promise<string> => {
    const said = [];
    for (const { id } of await d.store.listImportBatches()) said.push(text((await d.store.undoImportBatch(id))!));
    return said.sort().join(" ");
  };
  const left = ({ store }: Device): string => {
    const { accounts, people, categories, holdings, holdingEvents, transactions } = store.getState();
    return [names(accounts), names(people), names(categories), names(holdings), holdingEvents.length + transactions.length].join("|");
  };
  const NOTHING_KEPT = "Import undone. Took out 1 investment transaction and 1 holding. Import undone. Took out 3 transactions, 1 account, 4 categories and 1 person.";
  for (const first of ["phone", "laptop"] as const) {
    for (const on of [0, 1] as const) {
      const both = await imported(first);
      eq(both.map(left).join(" "), Array(2).fill("HDFC,Salary bank|Asha,Own 0,Own 1,Ravi|Dining,Food,Pay,Travel|GOLD|4").join(" "), "(combined: everything is there once)");
      const name = `${first} first, undone on the ${["phone", "laptop"][on]}`;
      eq(await undoBoth(both[on]), NOTHING_KEPT, `${name}: nobody changed anything, so nothing is kept`);
      await allSync(both[on], both[1 - on]!);
      eq(both.map(left).join(" "), Array(2).fill("Salary bank|Asha,Own 0,Own 1|||0").join(" "), `${name}: and it is gone from both`);
    }
  }
  // A change by a person on either device still keeps each of them, also when it has the time of the merge.
  for (const by of [0, 1] as const) {
    const [phone, laptop] = await imported("phone");
    const { store } = [phone, laptop][by];
    const s = store.getState();
    const [bankMade, person, category, gold] = [s.accounts.find((a) => a.name === "HDFC")!, s.people.find((p) => p.name === "Ravi")!, s.categories.find((c) => c.name === "Pay")!, s.holdings[0]!];
    const RealDate = Date;
    const at = RealDate.parse(gold.editedAt!);
    globalThis.Date = class extends RealDate {
      constructor(...a: unknown[]) {
        super(...((a.length === 0 ? [at] : a) as [number]));
      }
      static now = (): number => at;
    } as DateConstructor;
    try {
      await store.saveAccount({ ...bankMade, openingBalance: 7000, openingBalanceDate: "2025-12-31" });
      await store.savePerson({ ...person, name: "Ravi K" });
      await store.saveCategory({ ...category, name: "Wages" });
      await store.saveHolding({ ...gold, notes: "In the safe" });
    } finally {
      globalThis.Date = RealDate;
    }
    eq(store.getState().holdings[0]!.editedAt, gold.editedAt, "(saved at the very time that the merge gave it)");
    await allSync(laptop, phone);
    const said = await undoBoth(phone);
    eq(left(phone), "HDFC,Salary bank|Asha,Own 0,Own 1,Ravi K|Wages|GOLD|0", `changed on the ${["phone", "laptop"][by]}: each of the four stays, and the other three categories go`);
    ok(/you changed it after the import/.test(said) && /“HDFC”/.test(said) && /“Ravi K”/.test(said) && /“Wages”/.test(said) && /“GOLD”/.test(said), "and each is named");
    eq(balance(phone.store, bankMade.id), 7000, "with the 7,000 that was typed for the account");
  }
}

section("[marks] both import one file, and one loads the other's snapshot, as nothing differs: it still says that it imported it");
{
  const [phone, laptop] = await devices(cardLunch);
  const made = await bring(phone.store, "bank.csv", CARD_BILL);
  await later();
  await bring(laptop.store, "bank.csv", CARD_BILL);
  /** The review with nothing in it, which only offers to load. */
  const loads = async (d: Device): Promise<string> => {
    await later();
    const look = (await d.sync.startupCheck()).kind;
    if (look === "review") {
      const remote = (await d.sync.checkRemote())!;
      eq(remote.diff.summary.changed, false, "(nothing differs)");
      await d.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
    }
    const { dirty } = d.store.getState();
    if (dirty) await d.sync.syncNow();
    return `${look} ${dirty}`;
  };
  eq([await loads(phone), await loads(laptop), await loads(phone), await loads(laptop)].join(), "up-to-date true,review true,applied false,up-to-date false", "the laptop sends its import after loading, once, and the phone has nothing to add");
  await phone.store.undoImportBatch(made.id);
  await lunchIs(phone, 200);
  await cardSync(phone, laptop);
  eq(books(phone, laptop), "99800 0 payment 200|99800 0 payment 200", "the phone knew of both imports then, and undid the marks of both: 100,000 - 200");
}
{
  // Only of what is loaded: a snapshot without the entry leaves nothing to say.
  const loaded = async (keep: boolean, knows: boolean, then: "" | "closed" | "sent" | "other tab" = ""): Promise<boolean> => {
    const db = createMemoryStorage(SCHEMA);
    let store = await newStore(db);
    await store.saveTransaction(shopping);
    const other = await createPortfolioStore(db);
    await other.markSynced((await other.exportForPublish()).version);
    if (then !== "other tab") store = await createPortfolioStore(db);
    await bring(store, "jan.csv", SHOP);
    if (then === "other tab") store = other;
    if (then === "closed") store = await createPortfolioStore(db);
    if (then === "sent") await store.markSynced((await store.exportForPublish()).version);
    const doc = await store.exportDocument();
    const data = keep ? doc.data : { ...doc.data, transactions: [] };
    await store.applyDocument({ ...doc, version: doc.version + 1, data }, { learnDeletions: knows ? await deleted(store) : [] });
    return store.getState().dirty;
  };
  eq([await loaded(true, false), await loaded(true, true), await loaded(false, false)].join(), "true,false,false", "there and not heard of, heard of, and not there");
  eq([await loaded(true, false, "closed"), await loaded(true, false, "other tab"), await loaded(true, false, "sent")].join(), "true,true,false", "the same when the app was closed in between, or loads in another tab. Sent once is enough: version 1.1.0 leaves it out of each of its snapshots");
}
for (const [first, closed] of [["phone", false], ["laptop", false], ["phone", true], ["laptop", true]] as const) {
  // The same, but the phone undoes before it hears of the laptop's.
  const [phone, before, google] = await devices(cardLunch);
  const made = await bring(phone.store, "bank.csv", CARD_BILL);
  await later();
  await bring(before.store, "bank.csv", CARD_BILL);
  await syncs(phone);
  const laptop = closed ? await openAgain(google, before) : before;
  const remote = (await laptop.sync.checkRemote())!;
  await laptop.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
  await phone.store.undoImportBatch(made.id);
  await lunchIs(phone, 200);
  await cardSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const)));
  eq(books(phone, laptop), "99719 81 payment 281*1|99719 81 payment 281*1", `${first} first${closed ? ", the laptop's app closed after its import" : ""}: the laptop's import stands, 100,000 - 281, and the card has 81 too much`);
}

{
  // Rows that are entries themselves. The phone undoes, and the laptop, which didn't hear of that, imports the file later.
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await s.saveHolding(infy);
  });
  const trades = (d: Device): Promise<ImportBatch> => bringHoldings(d.store, "broker.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }]);
  const made = [await bring(phone.store, "jan.csv", SHOP), await trades(phone)];
  await syncs(phone);
  for (const b of made) await phone.store.undoImportBatch(b.id);
  await later();
  await bring(laptop.store, "jan.csv", SHOP);
  await trades(laptop);
  const written = laptop.store.getState().transactions[0]!.updatedAt;
  const remote = (await laptop.sync.checkRemote())!;
  eq(remote.diff.summary.changed, false, "(the snapshot from before the undo: nothing differs)");
  await laptop.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
  eq(`${laptop.store.getState().transactions[0]!.updatedAt === written} ${laptop.store.getState().dirty}`, "true true", "loaded, it keeps the time of the import here, and has that to send");
  await allSync(laptop, phone);
  eq([phone, laptop].map((d) => `${books(d)} ${d.store.getState().holdingEvents.length}`).join("|"), "99500 0 row 500 1|99500 0 row 500 1", "so the undo, which came first, doesn't take the rows: 100,000 - 500, and the dividend");
  eq(phone.store.getState().dirty, false, "and nobody has anything more to send");
}
{
  // What a load takes: the snapshot's copy, but for the time of a row that says the same and was written here later.
  const [OLD, NEW] = ["2026-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z"];
  const load = async (over: object, trade: object = {}): Promise<string> => {
    const store = await newStore();
    await store.saveTransaction(shopping);
    await store.saveHolding(infy);
    await bring(store, "bus.csv", "Date,Note,Amount\n2026-01-21,BUS,-70\n");
    await bringHoldings(store, "broker.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }]);
    const doc = await store.exportDocument();
    const [t, e] = [doc.data.transactions!, doc.data.holdingEvents!].map((rows) => rows.at(-1) as unknown as Transaction & HoldingEvent);
    const data = { ...doc.data, transactions: doc.data.transactions!.map((r) => ({ ...r, ...over })), holdingEvents: doc.data.holdingEvents!.map((r) => ({ ...r, ...trade })) };
    await store.applyDocument({ ...doc, version: doc.version + 1, data }, { learnDeletions: [] });
    const now = store.getState();
    const [typed, row] = ["t", t!.id].map((id) => now.transactions.find((x) => x.id === id)!);
    const time = (x: string | undefined, own: string | undefined): string => (x === own ? "own" : x === OLD ? "old" : "new");
    return `${time(typed!.updatedAt, doc.data.transactions!.find((x) => x.id === "t")!.updatedAt as string)} ${time(row!.updatedAt, t!.updatedAt)} ${row!.note} ${time(now.holdingEvents[0]!.editedAt, e!.editedAt)} ${time(now.holdingEvents[0]!.createdAt, e!.createdAt)} ${now.dirty}`;
  };
  eq(await load({ updatedAt: OLD }), "old own BUS own own true", "an older row: this device's time. An older typed entry: the snapshot's");
  eq(await load({ updatedAt: NEW }), "new new BUS own own false", "a later one: the snapshot's, and nothing to send");
  eq(await load({ updatedAt: OLD, note: "Bus" }), "old old Bus own own false", "one that says something else: as the snapshot has it");
  eq(await load({}, { editedAt: OLD, createdAt: OLD }), "own own BUS own old true", "a trade: the later write, and first recorded when the earlier one was");
}

section("[marks] a list full of deletions, as after the undo of a big file, has room for what becomes of marks");
for (const first of ["phone", "laptop"] as const) {
  const [phone, laptop] = await devices(cardLunch);
  const many = Array.from({ length: DELETION_CAP }, (_, i): Deletion => ({ collection: "transactions", id: `gone${i}`, at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() }));
  for (const d of [phone, laptop]) {
    const doc = await d.store.exportDocument();
    await d.store.applyDocument({ ...doc, version: doc.version + 1 }, { learnDeletions: many });
  }
  const made = await bring(phone.store, "bank.csv", CARD_BILL);
  await cardSync(phone, laptop);
  eq(books(phone, laptop), "99719 0 payment 281*1|99719 0 payment 281*1", "(the bank's 281 is the payment on both)");
  await phone.store.undoImportBatch(made.id);
  await lunchIs(phone, 200);
  await laptop.store.saveTransaction({ ...shopping, id: "tea", amount: 1 });
  await cardSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const)));
  eq(books(phone, laptop), "99799 0 payment 200,tea 1|99799 0 payment 200,tea 1", `${first} first: undone on the phone, so the payment is the lunch's 200 on both: 100,000 - 200 - 1`);
  eq((await deleted(laptop.store)).filter((d) => d.collection === "transactions").length, DELETION_CAP, "and no deletion is forgotten for it");
  const there = (await laptop.store.exportForPublish()).deletions!.filter((d) => typeof d.at === "string");
  eq(`${there.length} ${there.some((d) => d.collection === ROW_MARK)}`, `${DELETION_CAP} false`, "nor by version 1.1.0, which reads only the entries whose time is a text, and keeps 3,000");
}

section("[marks] an entry deleted on a device that knew the row, and the file imported later on one that didn't hear of it");
for (const first of ["phone", "laptop"] as const) {
  const [phone, laptop] = await devices(typedShop);
  await bring(phone.store, "jan.csv", SHOP);
  await phone.store.deleteTransaction("t");
  await later();
  await bring(laptop.store, "jan.csv", SHOP);
  eq(money(phone, laptop), "100000,99500", "(deleted on the phone with its row, marked on the laptop)");
  await syncs(phone);
  const seen = first === "laptop" ? (await laptop.sync.checkRemote())!.deletions.map((d) => `${d.suggestion} ${d.reason}`).join() : "keep in-file";
  eq(seen, "keep in-file", "the start-up check says why");
  eq(await allSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const))), "t keep", `${first} first: suggested to stay, as the laptop's import wasn't known`);
  eq(money(phone, laptop), "99500,99500", "100,000 less the 500 that the laptop's file has");
}

section("[marks] the row is an entry on one device, and an entry stands for it on the other: once in the end where nothing else holds it");
for (const first of ["phone", "laptop"] as const) {
  // The laptop deletes the lunch and with it its payment, so there the file's row is an entry.
  const [phone, laptop] = await devices(cardLunch);
  const order = first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const);
  await bring(phone.store, "bank.csv", CARD_BILL);
  await laptop.store.deleteTransaction("c");
  await laptop.store.reconcileAutopay(TODAY);
  await later();
  await bring(laptop.store, "bank.csv", CARD_BILL);
  eq(books(phone, laptop), "99719 0 payment 281*1|99719 0 row 281", "(the payment stands for the row, or the row is an entry)");
  eq(await cardSync(...order), "c delete", `${first} first: the lunch goes`);
  eq(books(phone, laptop), "99719 0 row 281|99719 0 row 281", "and its payment with it: 100,000 - 281, once");
}
{
  // The lunch was only on the phone. Then its payment is still due, and only the person can tell.
  const [phone, laptop] = await devices(async (s) => {
    await cardLunch(s);
    await s.deleteTransaction("c");
    await s.reconcileAutopay(TODAY);
  });
  await phone.store.saveTransaction(LUNCH);
  await phone.store.reconcileAutopay(TODAY);
  await bring(phone.store, "bank.csv", CARD_BILL);
  await bring(laptop.store, "bank.csv", CARD_BILL);
  await cardSync(phone, laptop);
  eq(books(phone, laptop), "99438 0 payment 281*1,row 281|99438 0 payment 281*1,row 281", "both stay, 100,000 - 2 x 281");
  eq(balanceChecks(phone.store.getState().accounts, phone.store.getState().transactions, []).filter((c) => c.kind === "file-rows").map((c) => `${c.count} ${c.amount}`).join(), "1 -281", "and the Dashboard says that one row is there twice");
  await lunchIs(phone, 300);
  await cardSync(phone, laptop);
  eq(books(phone, laptop), "99419 0 payment 281*1,payment 19,row 281|99419 0 payment 281*1,payment 19,row 281", "the payment stays what the bank says, and the 19 more are the next one's: 100,000 - 2 x 281 - 19");
  eq(await onceAgain(phone, laptop), "1 1 | 99700 0 payment 281*1,payment 19|99700 0 payment 281*1,payment 19", "still listed as one, and right without the row: 100,000 - 281 - 19");
}
/** The pairs listed as sure on each device. The row's entry is deleted there on the first one, and both sync. */
async function onceAgain(first: Device, second: Device): Promise<string> {
  const listed = [first, second].map((d) => sureDoubles(d.store.getState().transactions));
  if (!listed[0]![0]) return "not listed";
  const { first: stays, second: goes } = listed[0]![0];
  eq(await first.store.dropDouble("transactions", goes.id, stays.id), true, "(the payment stands for the row, so the row's entry can go)");
  await cardSync(first, second);
  await cardSync(second, first);
  return `${listed.map((l) => l.length).join(" ")} | ${books(first, second)}`;
}
for (const first of ["phone", "laptop"] as const) {
  // The lunch is 200, but the bank paid 281, and the phone's payment stands for that. The laptop hasn't heard of
  // the lunch, or has changed it: there the row of the same file is an entry.
  for (const when of ["before the laptop's import", "after it", "on the laptop"] as const) {
    const [phone, laptop] = await devices(plainCard);
    const order = first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const);
    await phone.store.saveTransaction(LUNCH);
    await phone.store.reconcileAutopay(TODAY);
    if (when === "on the laptop") await cardSync(phone, laptop);
    await bring(phone.store, "bank.csv", CARD_BILL);
    await later();
    if (when !== "after it") await lunchIs(when === "on the laptop" ? laptop : phone, 200);
    await bring(laptop.store, "bank.csv", CARD_BILL);
    eq(books(laptop), when === "on the laptop" ? "99519 0 payment 200,row 281" : "99719 0 row 281", "(the laptop took the row for one of its own)");
    await cardSync(...order);
    if (when === "after it") {
      await lunchIs(phone, 200);
      await cardSync(...order);
    }
    eq(books(phone, laptop), "99438 81 payment 281*1,row 281|99438 81 payment 281*1,row 281", `${first} first, the lunch ${when}: both count, 100,000 - 2 x 281, and the card has 81 too much`);
    eq(await onceAgain(...order), "1 1 | 99719 81 payment 281*1|99719 81 payment 281*1", "and both are listed as one: without the row 100,000 - 281");
  }
}
for (const edited of [false, true]) {
  // Deleted on the phone, kept in the laptop's merge for its row, which the phone has imported as an entry since.
  const [phone, laptop] = await devices(typedShop);
  await phone.store.deleteTransaction("t");
  await syncs(phone);
  await later();
  await bring(laptop.store, "jan.csv", SHOP);
  await bring(phone.store, "jan.csv", SHOP, { deletions: await deleted(phone.store) });
  eq(money(phone, laptop), "99500,99500", "(once on each)");
  eq(await syncs(laptop), "t keep", "the laptop doesn't know of the phone's row yet: its own entry is suggested to stay");
  if (edited) {
    await laptop.store.saveTransaction({ ...laptop.store.getState().transactions[0]!, note: "Birthday" });
    await syncs(laptop);
  }
  eq(await allSync(phone, laptop), edited ? "t keep" : "t delete", edited ? "an entry that a person edited since is suggested to stay" : "the phone has the row as an entry: the one it deleted is suggested to go");
  eq(money(phone, laptop), edited ? "99000,99000" : "99500,99500", edited ? "both are there, 100,000 - 2 x 500" : "100,000 - 500, once");
  if (edited) eq(balanceChecks(phone.store.getState().accounts, phone.store.getState().transactions, []).filter((c) => c.kind === "file-rows").length, 1, "and the Dashboard says so");
}

for (const first of ["phone", "laptop"] as const) {
  // The row stays on the laptop alone, the phone has let go of its mark for it, and then the laptop undoes its import.
  const [phone, laptop] = await devices(cardLunch);
  await bring(phone.store, "bank.csv", CARD_BILL);
  await laptop.store.deleteTransaction("c");
  await laptop.store.reconcileAutopay(TODAY);
  const made = await bring(laptop.store, "bank.csv", CARD_BILL);
  await cardSync(laptop, laptop);
  await cardSync(phone, phone);
  eq(books(phone), "99719 0 row 281", "(the phone has heard of the row, the laptop not yet of the phone's import)");
  await laptop.store.undoImportBatch(made.id);
  eq(await cardSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const))), "imptxn: keep", `${first} first: the phone's import has the row too, so it is suggested to stay`);
  eq(books(phone, laptop), "99719 0 row 281|99719 0 row 281", "and what the bank paid is there on both");
}
for (const first of ["phone", "laptop"] as const) {
  // The other way round: the phone's payment stood for the row, and the phone undoes. It never had the row as an entry.
  const [phone, laptop] = await devices(cardLunch);
  const made = await bring(phone.store, "bank.csv", CARD_BILL);
  await laptop.store.deleteTransaction("c");
  await laptop.store.reconcileAutopay(TODAY);
  await bring(laptop.store, "bank.csv", CARD_BILL);
  await syncs(phone);
  await phone.store.undoImportBatch(made.id);
  eq((await deleted(phone.store)).map((d) => `${d.collection} ${d.undone}`).join(), "importedAs true", "the undo says that the mark is off, and of no entry that it is deleted");
  eq(await cardSync(...(first === "phone" ? ([phone, laptop] as const) : ([laptop, phone] as const))), first === "phone" ? "c delete" : "c delete, c delete", `${first} first: only the lunch goes`);
  eq(books(phone, laptop), "99719 0 row 281|99719 0 row 281", "the laptop's import stands: 100,000 - 281 on both");
}
{
  // A row imported anew as an entry, after its mark was taken off. Dropped as a double, the other entry stands for it.
  const [phone, laptop] = await devices(typedShop);
  const made = await bring(phone.store, "jan.csv", SHOP);
  await allSync(phone, laptop);
  await phone.store.undoImportBatch(made.id);
  await later();
  await bring(phone.store, "jan.csv", SHOP, {}, { same: "different" });
  eq(books(phone), "99000 0 row 500,t 500", "(both, 100,000 - 2 x 500)");
  await phone.store.dropDouble("transactions", phone.store.getState().transactions.find((t) => t.id !== "t")!.id, "t");
  await laptop.store.saveTransaction({ ...shopping, id: "lunch", amount: 20 });
  await allSync(phone, laptop);
  eq(books(phone, laptop), "99480 0 lunch 20,t 500*1|99480 0 lunch 20,t 500*1", "that is the person's word, later than the undo: the mark is there on both");
  // The same for a trade.
  const store = await newStore();
  await store.saveHolding(infy);
  await store.saveHoldingEvent({ id: "e", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  const divs = async (choice: "same" | "different"): Promise<ImportBatch> => bringHoldings(store, "broker.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }], { alikeChoices: { H: choice } });
  const one = await divs("same");
  await store.exportDocument();
  await store.undoImportBatch(one.id);
  await later();
  await divs("different");
  const row = store.getState().holdingEvents.find((x) => x.id !== "e")!.id;
  await store.dropDouble("holdingEvents", row, "e");
  eq(`${store.getState().holdingEvents.map((x) => `${x.id} ${x.importedAs?.length}`).join()}|${marksOff(await deleted(store)).size}`, "e 1|0", "and of a holding");
}

{
  // Only an import, an undo, a backup or a person's answer to a double says in the list that an entry stands for a row.
  const store = await newStore();
  await store.saveTransaction(shopping);
  await bring(store, "jan.csv", SHOP);
  const says = async (): Promise<string> => (await deleted(store)).map((d) => `${d.collection} ${d.undone ? "off" : "on"}`).join();
  const [t] = store.getState().transactions;
  eq(`${t!.importedAs?.length}|${await says()}`, "1|importedAs on", "the import");
  await store.deleteTransaction("t");
  await store.saveTransaction(t!);
  await store.saveTransaction({ ...t!, note: "Birthday" });
  eq(`${store.getState().transactions[0]!.importedAs?.length}|${await says()}`, "1|importedAs on", "deleted by hand, put back and edited: nothing more");
}

section("[marks] a tab that is behind doesn't bring back a mark that another tab took off");
{
  // Undone in a tab that was opened before the import: what it takes off is what is stored.
  const [phone, laptop] = await devices(cardLunch);
  const behind = await createPortfolioStore(phone.database);
  const made = await bring(phone.store, "bank.csv", CARD_BILL);
  await allSync(phone, laptop);
  await behind.undoImportBatch(made.id);
  await phone.store.reloadIfChangedElsewhere();
  await lunchIs(phone, 200);
  await laptop.store.saveTransaction({ ...shopping, id: "x", amount: 1 });
  await cardSync(phone, laptop);
  eq(books(phone, laptop), "99799 0 payment 200,x 1|99799 0 payment 200,x 1", "undone in the old tab: the laptop hears of it, 100,000 - 200 - 1");
}
{
  const [phone, laptop] = await devices(cardLunch);
  const made = await bring(phone.store, "bank.csv", CARD_BILL);
  await allSync(phone, laptop);
  await laptop.store.saveTransaction({ ...shopping, id: "x", amount: 1 });
  const behind = await createPortfolioStore(phone.database);
  await phone.store.undoImportBatch(made.id);
  await behind.saveTransaction({ ...shopping, id: "y", amount: 1 });
  await phone.store.reloadIfChangedElsewhere();
  eq(marksOff(await deleted(phone.store)).size, 1, "an entry saved there says nothing of the mark");
  await lunchIs(phone, 200);
  await cardSync(phone, laptop);
  eq(books(phone, laptop), "99798 0 payment 200,x 1,y 1|99798 0 payment 200,x 1,y 1", "the payment is what the card owes on both: 100,000 - 200 - 2");
}
{
  // The file imported in that tab too, with a row more: the entry stood for its row already.
  const [phone] = await devices(async (s) => {
    await typedShop(s);
    await s.saveHolding(infy);
    await s.saveHoldingEvent({ id: "e", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  });
  const div = (date: string) => ({ action: "dividend", date, symbol: "INFY", amount: 100 }) as const;
  const [behind, other] = [await createPortfolioStore(phone.database), await createPortfolioStore(phone.database)];
  await bring(phone.store, "jan.csv", SHOP);
  await bringHoldings(phone.store, "broker.csv", [div("2024-03-01")], { alikeChoices: { H: "same" } });
  await later();
  await bring(behind, "jan.csv", `${SHOP}2026-01-21,BUS,-70\n`);
  await bringHoldings(behind, "broker.csv", [div("2024-03-01"), div("2024-09-01")], { alikeChoices: { H: "same" } });
  await phone.store.reloadIfChangedElsewhere();
  eq(books(phone), "99430 0 row 70,t 500*1", "(100,000 - 500 - 70)");
  eq((await deleted(phone.store)).filter((d) => d.collection === "importedAs").map((d) => d.id.split(":")[0]).sort().join(), "import,imptxn", "one import gave each row, the second didn't");
  await bring(other, "feb.csv", "Date,Note,Amount\n2026-02-01,CAB,-30\n");
  await phone.store.reloadIfChangedElsewhere();
  eq(`${books(phone)}|${marksOff(await deleted(phone.store)).size}`, "99400 0 row 70,row 30,t 500*1|0", "and a file without those rows, in such a tab, takes nothing off");
}
{
  // The entry itself, saved as that tab shows it.
  const [phone, laptop] = await devices(typedShop);
  const made = await bring(phone.store, "jan.csv", SHOP);
  await allSync(phone, laptop);
  const behind = await createPortfolioStore(phone.database);
  await phone.store.undoImportBatch(made.id);
  await behind.saveTransaction({ ...behind.getState().transactions[0]!, note: "Birthday" });
  await phone.store.reloadIfChangedElsewhere();
  const t = (d: PortfolioStore): string => d.getState().transactions.map((x) => `${x.note} ${x.importedAs?.length ?? 0}`).join();
  eq(`${t(behind)}|${t(phone.store)}`, "Birthday 0|Birthday 0", "the edit without the old mark, in both tabs");
  await later();
  await bring(phone.store, "jan.csv", SHOP);
  await laptop.store.saveTransaction({ ...shopping, id: "lunch", amount: 20 });
  await allSync(phone, laptop);
  eq(phone.store.getState().transactions.find((x) => x.id === "t")!.importedAs?.length, 1, "so the file gives it again, and it stays after a merge");
}

section("[marks] a mark that an undo took off stays off, and importing the file again gives it again");
for (const first of ["phone", "laptop"] as const) {
  // Lunch for 281 on the card on 10 June: the statement of the 20th, paid on 5 July. The bank's file has that payment.
  const [phone, laptop] = await devices(async (s) => {
    await plain(s);
    await s.saveAccount(bank("CC", "Card", { type: "creditcard", autopay: { fromAccountId: "A1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } }));
    await s.saveTransaction({ ...shopping, id: "c", accountId: "CC", date: "2026-06-10", amount: 281, note: "Lunch" });
    await s.reconcileAutopay(TODAY);
  });
  const [a, b] = first === "phone" ? [phone, laptop] : [laptop, phone];
  const BILL = "Date,Note,Amount\n2026-07-05,CARD BILL,-281\n";
  const paid = (): string => [phone, laptop].map((d) => d.store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.amount} ${t.importedAs?.length ?? 0}`).join()).join("|");
  /** As the app does it: each device works its card payments out again after every change. */
  const sync = async (): Promise<string> => {
    const asked = [];
    for (const d of [a, b, a, b]) {
      asked.push(await syncs(d));
      await d.store.reconcileAutopay(TODAY);
    }
    return asked.filter(Boolean).join(", ");
  };
  const charge = async (d: Device, amount: number): Promise<void> => {
    await d.store.saveTransaction({ ...d.store.getState().transactions.find((t) => t.id === "c")!, amount });
    await d.store.reconcileAutopay(TODAY);
  };
  const made = await bring(phone.store, "bank.csv", BILL);
  await sync();
  eq(`${paid()}|${money(phone, laptop)}`, "281 1|281 1|99719,99719", "(both have the payment, marked as the bank's row)");
  await phone.store.undoImportBatch(made.id);
  await charge(phone, 200);
  await laptop.store.saveTransaction({ ...shopping, id: "x", amount: 1 });
  await sync();
  eq(`${paid()}|${money(phone, laptop)}`, "200 0|200 0|99799,99799", `${first} first: undone on the phone, so the payment is what the card owes on both: 100,000 - 200 - 1`);
  await charge(laptop, 150);
  await phone.store.saveTransaction({ ...shopping, id: "y", amount: 1 });
  await sync();
  eq(`${paid()}|${money(phone, laptop)}`, "150 0|150 0|99848,99848", "and it goes on following the card: 100,000 - 150 - 2");
  // The file again, on the other device. Its row wins over the undo, whoever syncs first.
  await charge(laptop, 281);
  await later();
  await bring(laptop.store, "bank.csv", BILL);
  await phone.store.saveTransaction({ ...shopping, id: "z", amount: 1 });
  await sync();
  eq(`${paid()}|${money(phone, laptop)}`, "281 1|281 1|99716,99716", "imported again on the laptop: the bank's amount and its row, on both");
  await charge(phone, 400);
  await laptop.store.saveTransaction({ ...shopping, id: "w", amount: 1 });
  await sync();
  eq(`${paid()}|${money(phone, laptop)}`, "281 1,119 0|281 1,119 0|99596,99596", "and they stay when the card owes something else: the other 119 are paid with the next statement");
}
for (const first of ["phone", "laptop"] as const) {
  // The same for a typed entry, also when the other device edited it meanwhile.
  const [phone, laptop] = await devices(typedShop);
  const [a, b] = first === "phone" ? [phone, laptop] : [laptop, phone];
  const marks = (): string => [phone, laptop].map((d) => d.store.getState().transactions.filter((t) => t.id === "t").map((t) => `${t.note} ${t.importedAs?.length ?? 0}`).join()).join("|");
  const made = await bring(phone.store, "jan.csv", SHOP);
  await allSync(a, b);
  eq(marks(), "Shop 1|Shop 1", "(marked on both)");
  await phone.store.undoImportBatch(made.id);
  await laptop.store.saveTransaction({ ...laptop.store.getState().transactions[0]!, note: "Birthday" });
  await allSync(a, b);
  eq(marks(), "Birthday 0|Birthday 0", `${first} first: the laptop's edit, without the mark that the phone took off`);
  eq([marksOff(await deleted(phone.store)).size, marksOff(await deleted(laptop.store)).size].join(), "1,1", "and both tell the next device");
  await later();
  await bring(phone.store, "jan.csv", SHOP);
  await laptop.store.saveTransaction({ ...laptop.store.getState().transactions[0]!, note: "Birthday cake" });
  await allSync(a, b);
  eq(`${marks()}|${money(phone, laptop)}`, "Birthday cake 1|Birthday cake 1|99500,99500", "imported again: marked again on both");
}
{
  // A backup from before the import, and then the file on a store whose list has the row.
  const store = await newStore();
  await store.saveTransaction(shopping);
  const list = async (): Promise<string> => (await deleted(store)).map((d) => `${d.collection} ${d.undone ? "off" : "on"}`).join();
  const undo = async (b: ImportBatch): Promise<unknown> => store.undoImportBatch(b.id);
  await undo(await bring(store, "jan.csv", SHOP));
  eq(await list(), "", "undone before anything left the device: nothing to tell another one");
  const backup = await store.exportDocument();
  const b = await bring(store, "jan.csv", SHOP);
  await store.exportDocument();
  await undo(b);
  eq(await list(), "importedAs off", "undone after it left: the row is off everywhere");
  await later();
  const again = await bring(store, "jan.csv", SHOP);
  eq(await list(), "importedAs on,importedAs off", "imported again: on, by this import");
  await later();
  await undo(again);
  eq(await list(), "importedAs off,importedAs off", "and undone again: both imports are");
  await later();
  await bring(store, "jan.csv", SHOP);
  const with3 = await store.exportDocument();
  await store.applyDocument(backup, { dirty: true, recordRemoved: true });
  eq(`${store.getState().transactions[0]!.importedAs}|${await list()}`, "undefined|importedAs off,importedAs off,importedAs off", "a backup from before the import takes it off too");
  await later();
  await store.applyDocument(with3, { dirty: true, recordRemoved: true });
  eq(`${store.getState().transactions[0]!.importedAs?.length}|${marksOff(await deleted(store)).size}`, "1|0", "and one from after it gives it again");
  await store.applyDocument(backup, { dirty: true, recordRemoved: true });
  // The same for a trade.
  await store.saveHolding(infy);
  await store.saveHoldingEvent({ id: "e", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  const said = (await deleted(store)).length;
  const trades = async (): Promise<ImportBatch> => bringHoldings(store, "broker.csv", [{ action: "dividend", date: "2024-03-01", symbol: "INFY", amount: 100 }], { alikeChoices: { H: "same" } });
  const first = await trades();
  await store.exportDocument();
  await undo(first);
  await later();
  const second = await trades();
  await later();
  await undo(second);
  eq((await deleted(store)).slice(0, -said).map((d) => `${d.collection} ${d.id.startsWith("import:H:")} ${d.undone}`).join(), "importedAs true true,importedAs true true", "a trade: off after it was on, too");
}

section("[marks] an amount changed on one device while a file on the other one finds the entry");
for (const first of ["phone", "laptop"] as const) {
  const [phone, laptop] = await devices(typedShop);
  await laptop.store.saveTransaction({ ...laptop.store.getState().transactions[0]!, amount: 1500 });
  await later();
  const made = await bring(phone.store, "jan.csv", SHOP);
  await allSync(...(first === "phone" ? [phone, laptop] as const : [laptop, phone] as const));
  const seen = (d: Device): string => d.store.getState().transactions.map((t) => `${t.amount} ${t.importedAs?.length ?? 0}`).sort().join();
  eq([phone, laptop].map(seen).join("|"), "1500 0|1500 0", `${first} first: the laptop's amount, which isn't the file's row any more`);
  const again = await bring(laptop.store, "jan.csv", SHOP);
  eq(`${seen(laptop)}|${money(laptop)}`, "1500 0,500 0|98000", "so the file brings its row when it is imported again: 100,000 - 1,500 - 500");
  await allSync(laptop, phone);
  eq(money(phone, laptop), "98000,98000", "on both");
  await laptop.store.undoImportBatch(again.id);
  await phone.store.undoImportBatch(made.id);
  await allSync(phone, laptop);
  eq([phone, laptop].map(seen).join("|"), "1500 0|1500 0", "both undone: only the laptop's entry");
}

done();
