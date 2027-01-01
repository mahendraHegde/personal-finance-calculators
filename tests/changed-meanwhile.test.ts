// A form, and a button in a list, save a whole record as it was when the form was opened or the list
// was drawn. A newer change to that record, made in another tab or brought by a sync, is not undone
// that way (BUG-137): the save asks first, and what only the app wrote never makes it ask.

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { StorageAdapter } from "../src/lib/storage/types";
import { keptAt, writtenByApp } from "../src/lib/sync/merge";
import { AUTO_VALUATION_NOTE, autoValuationId } from "../src/features/portfolio/domain/marks";
import { Collections, SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, Category, Holding, HoldingEvent, Person, Transaction } from "../src/features/portfolio/model/types";
import { changedMeanwhile } from "../src/features/portfolio/state/changed-meanwhile";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { readPrices } from "../src/features/portfolio/ui/price-refresh";
import { answerUnread } from "../src/features/portfolio/ui/wallet-refresh";
import type { PriceProvider } from "../src/lib/prices/types";
import { API_KEY, device, openAgain, pretendGoogle, type Device, type KeyStore } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

const asha: Person = { id: "p1", name: "Asha" };
const bank: Account = { id: "a1", name: "City Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000 };
const lent: Account = { id: "a2", name: "Lent to Ravi", type: "cash", currency: "INR", personId: "p1", lentTo: "Ravi" };
const food: Category = { id: "c1", name: "Food" };
const fun: Category = { id: "c2", name: "Fun" };
const fund: Holding = { id: "h1", name: "Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
const shoes: Transaction = { id: "t1", date: "2026-06-01", type: "expense", accountId: "a1", personId: "p1", amount: 1200, currency: "INR", categoryId: "c1", note: "Shoes", updatedAt: "" };
const buy: HoldingEvent = { id: "e1", holdingId: "h1", date: "2026-06-01", type: "buy", units: 10, price: 50 };

/** Two tabs on one database that holds one of everything. */
async function twoTabs(): Promise<{ db: StorageAdapter; a: PortfolioStore; b: PortfolioStore }> {
  const db = createMemoryStorage(SCHEMA);
  const a = await createPortfolioStore(db);
  await a.savePerson(asha);
  for (const x of [bank, lent]) await a.saveAccount(x);
  for (const x of [food, fun]) await a.saveCategory(x);
  await a.saveTogether({ transactions: [shoes], holdings: [fund], holdingEvents: [buy] });
  return { db, a, b: await createPortfolioStore(db) };
}
const stored = async <T extends { id: string }>(db: StorageAdapter, collection: string, id: string): Promise<T | undefined> => db.collection<T>(collection).get(id);
/** So that what comes next has another time. */
const later = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
/** What a save threw, or "saved". */
const saved = (p: Promise<unknown>): Promise<unknown> => p.then(() => "saved", (e: unknown) => e);
/** What a save asks about: the fields that would go back, "deleted", or "saved" when it didn't ask. */
const asks = async (p: Promise<unknown>): Promise<string> => {
  const e = await saved(p);
  if (e === "saved") return "saved";
  const c = changedMeanwhile(e);
  return c ? c.records.map((r) => (r.now ? r.fields.join("+") : "deleted")).join("; ") : `failed: ${(e as Error).message}`;
};

section("[137] an entry changed in another tab while its form was open");
{
  const { db, a, b } = await twoTabs();
  const opened = a.getState().transactions[0]!;
  await b.saveTransaction({ ...b.getState().transactions[0]!, amount: 2200 });
  const seq = b.getState().settings.dataSeq;
  const mine = { ...opened, note: "Brown shoes" };
  eq(await asks(a.saveTransaction(mine, opened)), "amount", "saving the form asks, and says what would go back");
  const now = await stored<Transaction>(db, Collections.transactions, "t1");
  eq(`${now?.amount} ${now?.note}`, "2200 Shoes", "nothing was written");
  eq((await db.collection<{ id: string; dataSeq?: number }>(Collections.settings).getAll())[0]?.dataSeq, seq, "not even the counter");
  eq(await asks(a.saveTransaction(mine, opened)), "amount", "pressing Save again asks again");

  const e = changedMeanwhile(await saved(a.saveTransaction(mine, opened)))!;
  eq((e.records[0]!.now as Transaction).amount, 2200, "the question knows the newer copy");
  await b.saveTransaction({ ...b.getState().transactions[0]!, date: "2026-06-02" });
  e.saveMine();
  eq(await asks(a.saveTransaction(mine, opened)), "date", "\"save mine\" is about the copy that was shown: changed once more since, it asks again");
  changedMeanwhile(await saved(a.saveTransaction(mine, opened)))!.saveMine();
  eq(await asks(a.saveTransaction(mine, opened)), "saved", "and then saves");
  const after = await stored<Transaction>(db, Collections.transactions, "t1");
  eq(`${after?.amount} ${after?.date} ${after?.note}`, "1200 2026-06-01 Brown shoes", "all of the form, as the person chose");
  await b.reloadIfChangedElsewhere();
  await b.saveTransaction({ ...b.getState().transactions[0]!, amount: 5 });
  eq(await asks(a.saveTransaction(mine, opened)), "amount", "that choice was for one save, not for the next");
}

section("[137] a tab that has caught up asks as well: it is the form that is old");
{
  const { a, b } = await twoTabs();
  const opened = a.getState().transactions[0]!;
  await b.saveTransaction({ ...b.getState().transactions[0]!, categoryId: "c2" });
  await a.reloadIfChangedElsewhere();
  eq(await asks(a.saveTransaction({ ...opened, note: "Brown shoes" }, opened)), "categoryId", "looked at again, with the form still open");
}

section("[137] no question in ordinary use");
{
  const { db, a, b } = await twoTabs();
  const opened = a.getState().transactions[0]!;
  eq(await asks(a.saveTransaction({ ...opened, amount: 1300 }, opened)), "saved", "nothing changed meanwhile");
  eq(await asks(a.saveTransaction({ ...opened, amount: 1300 }, opened)), "saved", "Save pressed again after one that did go through");
  await b.reloadIfChangedElsewhere();
  const again = a.getState().transactions[0]!;
  await b.saveTransaction({ ...b.getState().transactions[0]!, amount: 1400 });
  eq(await asks(a.saveTransaction({ ...again, amount: 1400, note: "Boots" }, again)), "saved", "the other tab typed the same amount");
  const seen = a.getState().transactions[0]!;
  await db.collection<Transaction>(Collections.transactions).put({ ...seen, updatedAt: "2026-12-01T00:00:00.000Z", author: "Ravi", excludeFromBalance: false });
  eq(await asks(a.saveTransaction({ ...seen, note: "Boots, brown" }, seen)), "saved", "a sync that brought the same content with another time, and a switch written as off");
  eq(await asks(a.saveTransaction({ ...shoes, id: "t-new" })), "saved", "a new entry");
  const plain = { ...shoes, id: "t-plain", note: undefined };
  await a.saveTransaction(plain);
  await db.collection<Transaction>(Collections.transactions).put({ ...plain, note: "", updatedAt: "x" });
  eq(await asks(a.saveTransaction({ ...plain, amount: 3 }, plain)), "saved", "no note and an empty note are the same");
}

section("[137] what another tab wrote elsewhere stays, and isn't asked about");
{
  const { db, a, b } = await twoTabs();
  await b.saveTransaction({ ...shoes, id: "t2", note: "Bread" });
  const opened = a.getState().transactions[0]!;
  eq(await asks(a.saveTransaction({ ...opened, amount: 1 }, opened)), "saved", "another entry was added there");
  ok((await stored(db, Collections.transactions, "t2")) !== undefined, "which is still there");
  eq(await a.reloadIfChangedElsewhere(), true, "and this tab still finds it when it is looked at again");
}

section("[137] marks an import gave meanwhile are kept, and never asked about");
{
  const { db, a } = await twoTabs();
  const opened = a.getState().transactions[0]!;
  await db.collection<Transaction>(Collections.transactions).put({ ...opened, importedAs: ["file-row-1"] });
  eq(await asks(a.saveTransaction({ ...opened, note: "Brown shoes" }, opened)), "saved", "an entry that a file's row was matched with");
  eq((await stored<Transaction>(db, Collections.transactions, "t1"))?.importedAs?.join(), "file-row-1", "still stands for that row, so the next import knows it");
  eq(a.getState().transactions[0]!.importedAs?.join(), "file-row-1", "also in this tab's memory");
  const h = a.getState().holdings[0]!;
  await db.collection<Holding>(Collections.holdings).put({ ...h, importSymbols: ["FUND"] });
  eq(await asks(a.saveHolding({ ...h, name: "Index fund" }, h)), "saved", "a holding that a file's name was matched with");
  const now = await stored<Holding>(db, Collections.holdings, "h1");
  eq(`${now?.name} ${now?.importSymbols?.join()}`, "Index fund FUND", "has the new name and the file's");
}

section("[137] \"save mine\" keeps those marks too, or the next import of the file adds the row again");
{
  const { db, a, b } = await twoTabs();
  const { transactions: [t], holdings: [h], holdingEvents: [e] } = a.getState();
  // As the question does it: the list behind the form is read again while it is asked.
  const mine = async (save: () => Promise<unknown>, meanwhile = async (): Promise<unknown> => undefined): Promise<string> => {
    const q = changedMeanwhile(await saved(save()))!;
    await a.reloadIfChangedElsewhere();
    await meanwhile();
    q.saveMine();
    return asks(save());
  };
  await b.saveTogether({
    transactions: [{ ...t!, note: "Shoes, June", importedAs: ["row-1"] }],
    holdings: [{ ...h!, name: "World fund", importSymbols: ["FUND"] }],
    holdingEvents: [{ ...e!, price: 51, importedAs: ["row-2"] }],
  });
  const entry = async (): Promise<string> => {
    const now = await stored<Transaction>(db, Collections.transactions, "t1");
    return `${now?.amount} ${now?.note} ${now?.importedAs?.join()}`;
  };
  eq(await mine(() => a.saveTransaction({ ...t!, amount: 1100 }, t)), "saved", "an entry that was matched with a file's row and got another note there");
  eq(await entry(), "1100 Shoes row-1", "is saved as typed, and still stands for the row");
  eq(await mine(() => a.saveHoldingEvent({ ...e!, units: 11 }, e)), "saved", "a trade");
  const trade = await stored<HoldingEvent>(db, Collections.holdingEvents, "e1");
  eq(`${trade?.units} ${trade?.price} ${trade?.importedAs?.join()}`, "11 50 row-2", "too");
  eq(await mine(() => a.saveHolding({ ...h!, name: "My fund" }, h)), "saved", "a holding");
  const now = await stored<Holding>(db, Collections.holdings, "h1");
  eq(`${now?.name} ${now?.importSymbols?.join()}`, "My fund FUND", "keeps the name the file has for it");
  eq((a.getState().settings.deletions ?? []).filter((d) => d.undone).length, 0, "no import counts as undone for it");

  const again = a.getState().transactions[0]!;
  await b.reloadIfChangedElsewhere();
  await b.saveTransaction({ ...again, note: "Boots" });
  const marked = async (): Promise<void> => {
    await b.saveTransaction({ ...b.getState().transactions[0]!, importedAs: ["row-1", "row-3"] });
  };
  eq(await mine(() => a.saveTransaction({ ...again, amount: 1000 }, again), marked), "saved", "a mark that came while the question was open");
  eq(await entry(), "1000 Shoes row-1,row-3", "stays as well");
}

section("[137] what a price refresh or a wallet refresh wrote is never asked about");
{
  const { db, a, b } = await twoTabs();
  const auto: HoldingEvent = { id: autoValuationId("h1", "2026-06-05"), holdingId: "h1", date: "2026-06-05", type: "valuation", amount: 600, price: 60, note: AUTO_VALUATION_NOTE };
  await a.addValuations([auto]);
  await b.reloadIfChangedElsewhere();
  const opened = a.getState().holdingEvents.find((e) => e.id === auto.id)!;
  await b.addValuations([{ ...auto, price: 61 }]);
  eq(await asks(a.saveHoldingEvent({ ...opened, amount: 650 }, opened)), "saved", "a live price that was refreshed while it was being corrected");
  const now = await stored<HoldingEvent>(db, Collections.holdingEvents, auto.id);
  eq(`${now?.amount} ${now?.note ?? "no mark"}`, "650 no mark", "the typed value is what is stored");

  const mine = a.getState().holdingEvents.find((e) => e.id === auto.id)!;
  await b.reloadIfChangedElsewhere();
  await b.saveHoldingEvent({ ...b.getState().holdingEvents.find((e) => e.id === auto.id)!, amount: 700 });
  eq(await asks(a.saveHoldingEvent({ ...mine, amount: 660 }, mine)), "amount", "one that a person corrected there is asked about");

  // The wallet had the position again: the app lets it count again by itself.
  const stopped: Holding = { ...fund, id: "h2", name: "Token", archived: true, stoppedCountingOn: "2026-06-01" };
  await a.saveHolding(stopped);
  const was = a.getState().holdings.find((h) => h.id === "h2")!;
  const back = { ...was };
  delete back.archived;
  delete back.stoppedCountingOn;
  await db.collection<Holding>(Collections.holdings).put(writtenByApp(back, new Date(Date.now() + 5000).toISOString()));
  eq(await asks(a.saveHolding({ ...was, name: "My token" }, was)), "saved", "a holding the app brought back while it was being renamed");
  const token = await stored<Holding>(db, Collections.holdings, "h2");
  eq(`${token?.name} ${String(token?.archived)} ${String(token?.stoppedCountingOn)}`, "My token undefined undefined", "has the new name, and still counts");
}

section("[137] what the app wrote by itself over something typed, or over an edit, is asked about");
{
  const { db, a } = await twoTabs();
  const put = (t: Transaction): Promise<void> => db.collection<Transaction>(Collections.transactions).put(t);
  const later = (s: number): string => new Date(Date.now() + s * 1000).toISOString();
  const typed = a.getState().transactions[0]!;
  await put(writtenByApp({ ...typed, amount: 900 }, later(5)));
  eq(await asks(a.saveTransaction({ ...typed, amount: 1300 }, typed)), "amount", "the same figure typed here and written by the app");
  eq(await asks(a.saveTransaction({ ...typed, note: "Boots" }, typed)), "saved", "not when something else was typed (the premise)");

  // The same after a merge kept the entry (BUG-174).
  const kept = a.getState().transactions[0]!;
  await put(writtenByApp({ ...keptAt(kept, later(5)), amount: 950 }, later(6)));
  eq(await asks(a.saveTransaction({ ...kept, note: "Red boots" }, kept)), "saved", "…nor when a merge kept the entry before that");

  const edited = a.getState().transactions[0]!;
  await put(writtenByApp({ ...edited, amount: 800, updatedAt: later(6) }, later(7)));
  eq(await asks(a.saveTransaction({ ...edited, note: "x" }, edited)), "amount", "a person changed it before the app wrote it again");

  // A row of a file, which no person has edited.
  const row = writtenByApp({ ...typed, updatedAt: "" }, later(8));
  await put({ ...row, amount: 700 });
  eq(await asks(a.saveTransaction({ ...row, note: "x" }, row)), "amount", "an older copy of the app changed it, and left its time and author as they were");
  const plain = { ...row, amount: 600, updatedAt: "" };
  delete plain.author;
  await put(plain);
  eq(await asks(a.saveTransaction({ ...row, note: "x" }, row)), "amount", "a backup from before records had times brought another copy of it");
}

section("[137] an entry deleted meanwhile doesn't come back by itself");
{
  const { db, a, b } = await twoTabs();
  const opened = a.getState().transactions[0]!;
  await b.deleteTransaction("t1");
  const mine = { ...opened, note: "Brown shoes" };
  const e = changedMeanwhile(await saved(a.saveTransaction(mine, opened)));
  eq(e?.records.map((r) => r.now ?? "deleted").join(), "deleted", "saving asks, and says that it was deleted");
  eq(await stored(db, Collections.transactions, "t1"), undefined, "it is still gone");
  e!.saveMine();
  eq(await asks(a.saveTransaction(mine, opened)), "saved", "saved anyway");
  eq((await stored<Transaction>(db, Collections.transactions, "t1"))?.note, "Brown shoes", "it is back as typed");
  eq((a.getState().settings.deletions ?? []).some((d) => d.id === "t1"), false, "and not listed as deleted any more");

  // What it points at went too: back as it was, it would point at nothing.
  await b.reloadIfChangedElsewhere();
  const last = a.getState().transactions[0]!;
  await b.deleteTransaction("t1");
  await b.deleteCategory("c1");
  changedMeanwhile(await saved(a.saveTransaction(last, last)))!.saveMine();
  const why = await saved(a.saveTransaction(last, last));
  ok(/category/.test((why as Error).message) && !changedMeanwhile(why), `its category is gone as well: "${(why as Error).message}"`);
  eq(await stored(db, Collections.transactions, "t1"), undefined, "so nothing is written");
  changedMeanwhile(await saved(a.saveTransaction(last, last)))!.saveMine();
  eq(await asks(a.saveTransaction({ ...last, categoryId: "c2" }, last)), "saved", "with another category it can be saved");
}

section("[137] \"save mine\" when what it goes over is changed or deleted as well");
{
  const { db, a, b } = await twoTabs();
  const opened = a.getState().transactions[0]!;
  await b.saveTransaction({ ...b.getState().transactions[0]!, accountId: "a2" });
  await b.deleteAccount("a1");
  changedMeanwhile(await saved(a.saveTransaction(opened, opened)))!.saveMine();
  const why = await saved(a.saveTransaction({ ...opened, note: "x" }, opened));
  eq((why as Error).message, "The account it names was deleted too. Pick another one, then save again.", "an entry moved to another account, and its old one deleted");
  eq((await stored<Transaction>(db, Collections.transactions, "t1"))?.accountId, "a2", "so it doesn't go back to one that isn't there");

  await b.saveTransaction({ ...b.getState().transactions[0]!, amount: 5 });
  changedMeanwhile(await saved(a.saveTransaction(opened, opened)))!.saveMine();
  await b.deleteTransaction("t1");
  eq(await asks(a.saveTransaction({ ...opened, accountId: "a2" }, opened)), "deleted", "agreed to a change, and then it was deleted: that is another question");
  eq(await stored(db, Collections.transactions, "t1"), undefined, "and nothing is brought back before it is answered");
}

section("[137] \"save mine\" is for the form it was tapped in");
{
  const { db, a, b } = await twoTabs();
  const change = async (amount: number): Promise<void> => {
    await b.reloadIfChangedElsewhere();
    await b.saveTransaction({ ...b.getState().transactions[0]!, amount });
  };
  // Tapped in a form that then didn't save, and was closed.
  const tapped = async (opened: Transaction): Promise<void> => changedMeanwhile(await saved(a.saveTransaction({ ...opened, note: "x" }, opened)))!.saveMine();
  const first = a.getState().transactions[0]!;
  await change(200);
  await tapped(first);
  await change(300);
  await a.reloadIfChangedElsewhere();
  const later = a.getState().transactions[0]!;
  eq(await asks(a.saveTransaction({ ...later, amount: 350 }, later)), "saved", "a later form of the same entry, which nobody changed since it was opened, just saves");
  const second = a.getState().transactions[0]!;
  await change(200);
  await tapped(second);
  await change(300);
  await a.reloadIfChangedElsewhere();
  const old = a.getState().transactions[0]!;
  await change(200);
  eq(await asks(a.saveTransaction({ ...old, note: "Boots" }, old)), "amount", "one that is old itself asks, also when it was changed back to what was agreed to");
  await b.deleteTransaction("t1");
  await tapped(second);
  eq(await asks(a.saveTransaction({ ...old, note: "Boots" }, old)), "deleted", "and one of a deleted entry");
  eq(await stored(db, Collections.transactions, "t1"), undefined, "which stays deleted");
}

section("[137] a trade whose investment was deleted: nothing to choose");
{
  const { db, a, b } = await twoTabs();
  const e = a.getState().holdingEvents[0]!;
  await b.deleteHolding("h1");
  const gone = "The investment it belongs to was deleted in another tab or on another device, so it can't be saved.";
  eq(await asks(a.saveHoldingEvent({ ...e, price: 9 }, e)), `failed: ${gone}`, "it is said, and \"save mine\" isn't offered");
  eq(await stored(db, Collections.holdingEvents, "e1"), undefined, "nothing is written");
}

section("[137] every other form");
{
  const { db, a, b } = await twoTabs();
  const s = a.getState();
  await b.savePerson({ ...b.getState().people[0]!, name: "Asha K" });
  eq(await asks(a.savePerson({ ...s.people[0]!, name: "Asha B" }, s.people[0]!)), "name", "a person");
  const a1 = s.accounts[0]!;
  await b.saveAccount({ ...b.getState().accounts[0]!, openingBalance: 5000 });
  eq(await asks(a.saveAccount({ ...a1, name: "City" }, a1)), "openingBalance", "an account");
  await b.saveCategory({ ...food, name: "Groceries" });
  eq(await asks(a.saveCategory({ ...food, parentId: "c2" }, food)), "name", "a category");
  await b.saveHolding({ ...fund, currency: "USD" });
  eq(await asks(a.saveHolding({ ...fund, name: "Index" }, fund)), "currency", "a holding");
  await b.saveHoldingEvent({ ...buy, units: 20 });
  eq(await asks(a.saveHoldingEvent({ ...buy, price: 51 }, buy)), "units", "a trade");
  eq(await asks(a.saveHoldingEventWithLink({ ...buy, price: 51 }, { accountId: "a1", from: "2026-06-01" }, buy)), "failed: That account is in INR: only an account in the holding's currency (USD) can be linked for now", "a trade that links the holding's cash: the holding is in dollars by now, which this tab didn't know");
  eq((await stored<Holding>(db, Collections.holdings, "h1"))?.currency, "USD", "and stays so");
  eq(await asks(answerUnread(a, [], "keep", { ...a1, name: "City" }, { was: a1 })), "openingBalance", "an account saved with an answer about its wallet's holdings");
  eq((await stored<Account>(db, Collections.accounts, "a1"))?.openingBalance, 5000, "nothing of it went back");
}

section("[137] an edit by an older copy of the app, which leaves the time of the last edit as it was");
{
  const { db, a } = await twoTabs();
  const a1 = a.getState().accounts[0]!;
  await db.collection<Account>(Collections.accounts).put({ ...a1, openingBalance: 7000 });
  eq(await asks(a.saveAccount({ ...a1, name: "City" }, a1)), "openingBalance", "is asked about too");
}

section("[137] archive, and bring back: only that changes");
{
  const { db, a, b } = await twoTabs();
  const s = a.getState();
  await b.savePerson({ ...asha, name: "Asha K" });
  await b.saveAccount({ ...bank, openingBalance: 5000 });
  await b.saveCategory({ ...food, name: "Groceries" });
  eq(await asks(a.setArchived(Collections.people, s.people[0]!, true)), "saved", "a person, from a list that is behind");
  eq(await asks(a.setArchived(Collections.accounts, s.accounts[0]!, true)), "saved", "an account");
  eq(await asks(a.setArchived(Collections.categories, s.categories[0]!, true)), "saved", "a category");
  const now = [await stored<Person>(db, Collections.people, "p1"), await stored<Account>(db, Collections.accounts, "a1"), await stored<Category>(db, Collections.categories, "c1")] as const;
  eq(`${now[0]?.name} ${now[1]?.openingBalance} ${now[2]?.name}`, "Asha K 5000 Groceries", "each keeps what was changed in the other tab");
  ok(now.every((r) => r?.archived === true), "and is archived");
  eq(a.getState().accounts.find((x) => x.id === "a1")?.openingBalance, 5000, "this tab shows the newer one too");
  await a.setArchived(Collections.accounts, a.getState().accounts.find((x) => x.id === "a1")!, false);
  ok(!(await stored<Account>(db, Collections.accounts, "a1"))?.archived, "and it comes back");

  await b.reloadIfChangedElsewhere();
  await b.saveAccount({ ...lent, lentTo: "Ravi K" });
  await a.saveTogether({ transactions: [{ ...shoes, id: "t9" }], accounts: [{ ...lent, archived: true }] }, [{ collection: Collections.accounts, was: lent, only: true }]);
  const gone = await stored<Account>(db, Collections.accounts, "a2");
  eq(`${gone?.lentTo} ${String(gone?.archived)}`, "Ravi K true", "money lent, forgiven and archived in one go");
  await b.reloadIfChangedElsewhere();
  await b.deleteCategory("c2");
  const why = await saved(a.setArchived(Collections.categories, fun, true));
  ok(/deleted/.test((why as Error).message), `one that was deleted meanwhile: "${(why as Error).message}"`);
  eq(await stored(db, Collections.categories, "c2"), undefined, "stays deleted");
}

section("[137] what the app writes again from this tab's data, when another tab changed it");
{
  const { db, a, b } = await twoTabs();
  await b.saveTransaction({ ...shoes, amount: 2200 });
  await a.mergeCategories("c1", "c2");
  const t = await stored<Transaction>(db, Collections.transactions, "t1");
  eq(`${t?.amount} ${t?.categoryId}`, "2200 c2", "two categories merged: the entry has its new category, and the newer amount");
  eq(a.getState().transactions[0]!.amount, 2200, "which this tab now shows");

  await b.reloadIfChangedElsewhere();
  await b.saveHolding({ ...fund, name: "Index fund" });
  await a.saveHoldingEventWithLink({ ...buy, price: 51 }, { accountId: "a1", from: "2026-06-01" }, buy);
  const h = await stored<Holding>(db, Collections.holdings, "h1");
  eq(`${h?.name} ${h?.cashAccountId}`, "Index fund a1", "a holding linked to an account by its trade");

  await b.reloadIfChangedElsewhere();
  await b.deleteTransaction("t1");
  await a.saveCategory({ ...fun, id: "c3" });
  await a.mergeCategories("c2", "c3");
  eq(await stored(db, Collections.transactions, "t1"), undefined, "an entry deleted there doesn't come back with a merge of its category");

  const deposit: Holding = { ...fund, id: "fd", name: "Deposit", assetClass: "debt", fd: { ratePct: 7, compounding: "simple", maturityDate: "2026-06-30" } };
  await a.saveTogether({ holdings: [deposit], holdingEvents: [{ id: "fd-1", holdingId: "fd", date: "2026-01-01", type: "opening", amount: 1000 }] });
  await b.reloadIfChangedElsewhere();
  await b.saveHolding({ ...deposit, name: "Five year deposit" });
  await a.settleFd("fd", { mode: "withdraw", date: "2026-07-01", amount: 1035, rate: 1, accountId: "a1" }).catch((e: unknown) => ok(false, String(e)));
  const settled = await stored<Holding>(db, Collections.holdings, "fd");
  eq(`${settled?.name} ${String(settled?.archived)}`, "Five year deposit true", "a deposit settled");
}

section("[137] a price refresh in a tab that is behind doesn't write over a value corrected in another one");
{
  const { db, a, b } = await twoTabs();
  const day = "2026-06-05";
  const auto: HoldingEvent = { id: autoValuationId("h1", day), holdingId: "h1", date: day, type: "valuation", amount: 600, price: 60, note: AUTO_VALUATION_NOTE };
  await a.addValuations([auto], day);
  await b.reloadIfChangedElsewhere();
  await b.saveHoldingEvent({ ...b.getState().holdingEvents.find((e) => e.id === auto.id)!, amount: 777 });
  eq(await a.addValuations([{ ...auto, price: 61 }], day), 0, "nothing to write once the correction is seen");
  eq((await stored<HoldingEvent>(db, Collections.holdingEvents, auto.id))?.amount, 777, "the corrected value stays");
}

section("[137] nor does the app write over a record that this tab never saw");
{
  const { db, a, b } = await twoTabs();
  const day = "2026-06-05";
  const auto: HoldingEvent = { id: autoValuationId("h1", day), holdingId: "h1", date: day, type: "valuation", amount: 600, price: 60, note: AUTO_VALUATION_NOTE };
  await b.addValuations([auto], day);
  await b.saveHoldingEvent({ ...b.getState().holdingEvents.find((e) => e.id === auto.id)!, amount: 777 });
  eq(await a.addValuations([{ ...auto, price: 61 }], day), 0, "a value refreshed and then corrected in the other tab: this one's refresh has nothing to write");
  eq((await stored<HoldingEvent>(db, Collections.holdingEvents, auto.id))?.amount, 777, "the corrected value stays");

  // Twice as many units bought there: a value worked out from the units this tab knows is half.
  await b.reloadIfChangedElsewhere();
  await b.saveHoldingEvent({ ...buy, id: "e2", date: "2026-06-06" });
  const next = { ...auto, id: autoValuationId("h1", "2026-06-07"), date: "2026-06-07" };
  await b.addValuations([next], next.date);
  await a.addValuations([{ ...next, price: 61 }], next.date);
  eq((await stored<HoldingEvent>(db, Collections.holdingEvents, next.id))?.amount, 1220, "a refresh after one that knew more units counts them too");
}
{
  const db = createMemoryStorage(SCHEMA);
  const b = await createPortfolioStore(db);
  await b.savePerson(asha);
  await b.saveAccount({ ...bank, openingBalance: 100000 });
  await b.saveAccount({ id: "card", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "a1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } });
  await b.saveTransaction({ ...shoes, date: "2026-01-10", accountId: "card", amount: 700, categoryId: undefined });
  const a = await createPortfolioStore(db); // left open since before the payment was due
  await b.saveTransaction({ ...shoes, id: "hat", date: "2026-01-11", accountId: "card", amount: 300, categoryId: undefined });
  await b.reconcileAutopay("2026-02-10");
  const paid = b.getState().transactions.find((t) => t.id.startsWith("autopay:"))!;
  await b.saveTransaction({ ...paid, importedAs: ["row-1"] });
  eq(paid.amount, 1000, "a card's statement paid by the other tab, and matched with the bank's file (the premise)");
  await a.reconcileAutopay("2026-02-10");
  const now = await stored<Transaction>(db, Collections.transactions, paid.id);
  eq(`${now?.amount} ${now?.importedAs?.join()}`, "1000 row-1", "this tab's own pass leaves the amount and the mark as they are");
  eq(a.getState().transactions.find((t) => t.id === paid.id)?.amount, 1000, "and shows them");

  // It deletes the only purchase it knows: by its own data nothing is owed, and the payment would go.
  await b.reloadIfChangedElsewhere();
  const old = await createPortfolioStore(db);
  await b.saveTransaction({ ...shoes, id: "cap", date: "2026-01-12", accountId: "card", amount: 50, categoryId: undefined });
  await b.saveTransaction({ ...b.getState().transactions.find((t) => t.id === paid.id)!, note: "Paid" });
  await old.deleteTransaction("t1");
  await old.deleteTransaction("hat");
  await old.reconcileAutopay("2026-02-10");
  eq((await stored<Transaction>(db, Collections.transactions, paid.id))?.importedAs?.join(), "row-1", "nor does its pass delete a payment that is still owed by what is stored");
}

section("[137] what the app does by itself in a tab that is behind, when nothing is stored under the id yet");
{
  const day = "2026-02-10";
  const card: Account = { id: "card", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "a1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } };
  /** The payments stored after `there` in one tab, and then the pass of one left open since before. */
  const paid = async (there: (b: PortfolioStore) => Promise<unknown>): Promise<string> => {
    const { db, b } = await twoTabs();
    await b.saveAccount(card);
    await b.saveTransaction({ ...shoes, id: "charge", date: "2026-01-10", accountId: "card", amount: 700 });
    const old = await createPortfolioStore(db);
    await there(b);
    await old.reconcileAutopay(day);
    const all = await db.collection<Transaction>(Collections.transactions).getAll();
    return all.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.amount} from ${t.accountId}`).join() || "none";
  };
  eq(await paid(async () => undefined), "700 from a1", "a card's payment falls due (the premise)");
  eq(await paid((b) => b.saveAccount({ ...card, autopay: undefined })), "none", "not once auto-pay was switched off in another tab");
  eq(await paid((b) => b.saveAccount({ ...card, autopay: { ...card.autopay!, fromAccountId: "a2" } })), "700 from a2", "from the account that was picked there");
  eq(await paid((b) => b.deleteTransaction("charge")), "none", "nor for a purchase that was deleted there");

  const { db, a, b } = await twoTabs();
  const value = (date: string): HoldingEvent => ({ id: autoValuationId("h1", date), holdingId: "h1", date, type: "valuation", amount: 600, price: 60, note: AUTO_VALUATION_NOTE });
  await b.saveHoldingEvent({ ...buy, id: "e2" });
  await a.addValuations([value("2026-06-05")], "2026-06-05");
  eq((await stored<HoldingEvent>(db, Collections.holdingEvents, autoValuationId("h1", "2026-06-05")))?.amount, 1200, "a price refresh counts the units bought there");
  const old = await createPortfolioStore(db);
  await b.reloadIfChangedElsewhere();
  await b.deleteHolding("h1");
  eq(await old.addValuations([value("2026-06-06")], "2026-06-06"), 0, "and writes no value of an investment that was deleted there");
  eq((await db.collection(Collections.holdingEvents).getAll()).length, 0, "which would belong to nothing");
}
{
  // Money in, kept out of reports: a balance correction of old, unless a sale names it as its money.
  const { db, a, b } = await twoTabs();
  await a.saveTransaction({ ...shoes, id: "in", type: "income", amount: 500, categoryId: undefined, note: "Sold", excludeFromReports: true });
  await b.reloadIfChangedElsewhere();
  await b.saveHoldingEvent({ id: "sale", holdingId: "h1", date: "2026-06-02", type: "sell", units: 10, amount: 500, txnId: "in" });
  eq(await a.convertCorrections(), 0, "an entry that a sale names there isn't made into a correction");
  eq((await stored<Transaction>(db, Collections.transactions, "in"))?.type, "income", "it stays as it was");
}

section("[137] a record written in a tab that is behind, under an id that another tab has just used");
{
  const db = createMemoryStorage(SCHEMA);
  const b = await createPortfolioStore(db);
  await b.savePerson(asha);
  await b.saveTogether({
    holdings: [{ ...fund, id: "fd", name: "FD", assetClass: "debt", archived: true, fd: { ratePct: 7, compounding: "simple", maturityDate: "2026-02-01" } }],
    holdingEvents: [{ id: "f1", holdingId: "fd", date: "2025-02-01", type: "opening", amount: 1000 }],
  });
  const a = await createPortfolioStore(db);
  // Both tabs give the missing sale the same id, as when it is worked out from the deposit.
  const real = crypto.randomUUID;
  crypto.randomUUID = () => "00000000-0000-4000-8000-000000000001";
  await b.recordFdSale("fd", { date: "2026-02-01", amount: 1070 });
  const e = await saved(a.recordFdSale("fd", { date: "2026-02-01", amount: 1050 }));
  crypto.randomUUID = real;
  eq(e === "saved" ? "saved" : (e as Error).message, "This deposit already has a settlement sale", "a deposit's missing sale recorded there is found here");
  const sales = (await db.collection<HoldingEvent>(Collections.holdingEvents).getAll()).filter((x) => x.type === "sell");
  eq(sales.map((x) => x.amount).join(), "1070", "and its amount stays");
}

section("[137] what is gone already isn't deleted once more");
{
  // A second deletion with a newer time would take back what another device has recorded since.
  const { db, a, b } = await twoTabs();
  const row = async (): Promise<string> => JSON.stringify(await db.collection(Collections.settings).getAll());
  const at = (s: PortfolioStore, id: string): string => String(s.getState().settings.deletions?.find((d) => d.id === id)?.at);
  /** What a delete says, and whether it wrote anything at all. */
  const again = async (del: () => Promise<unknown>): Promise<string> => {
    await later();
    const before = await row();
    return `${await asks(del())}, ${(await row()) === before ? "nothing written" : "written"}`;
  };
  for (const id of ["t2", "t3"]) await b.saveTransaction({ ...shoes, id });
  await a.reloadIfChangedElsewhere();
  await b.deleteTransaction("t2");
  eq(await again(() => a.deleteTransaction("t2")), "saved, nothing written", "an entry, in a tab that is behind");
  eq(a.getState().transactions.map((t) => t.id).join(), "t1,t3", "which then shows what is there");
  await b.reloadIfChangedElsewhere();
  await b.deleteTransaction("t3");
  await a.reloadIfChangedElsewhere();
  eq(await again(() => a.deleteTransaction("t3")), "saved, nothing written", "one whose form was open in a tab that has caught up");

  // What goes with it is deleted now, the rest was before.
  await b.saveHoldingEvent({ ...buy, id: "e2" });
  await a.reloadIfChangedElsewhere();
  await b.deleteHoldingEvent("e1");
  const first = at(b, "e1");
  await later();
  await a.deleteHolding("h1");
  eq(`${at(a, "e1") === first} ${at(a, "e2") > first} ${at(a, "h1") > first}`, "true true true", "an investment with two trades, one of them deleted there: that one keeps its time");
  eq(await again(() => b.deleteHolding("h1")), "saved, nothing written", "and once more in the other tab");

  await a.saveTransaction({ ...shoes, id: "t4", categoryId: "c2" });
  await a.saveCategory({ id: "c3", name: "Toys", parentId: "c2" });
  await b.reloadIfChangedElsewhere();
  await b.savePerson({ ...asha, name: "Asha K" });
  await b.mergeCategories("c2", "c1");
  eq(await again(() => a.mergeCategories("c2", "c1")), "saved, nothing written", "a category that was merged into the same one there");
  await a.saveCategory({ id: "c4", name: "Gifts" });
  await b.reloadIfChangedElsewhere();
  await b.deleteCategory("c4");
  eq(await again(() => a.mergeCategories("c4", "c1")), "saved, nothing written", "an empty one that was deleted there");
  await a.saveCategory({ id: "c5", name: "Trips" });
  await a.saveTransaction({ ...shoes, id: "t5", categoryId: "c5" });
  await b.reloadIfChangedElsewhere();
  await b.mergeCategories("c5", "c3");
  eq(await again(() => a.mergeCategories("c5", "c1")), "failed: Source category not found, nothing written", "one that was merged into another is still said");
  for (const named of [false, true]) {
    await a.saveAccount({ ...bank, id: "a3" });
    await a.savePerson({ ...asha, id: "p2" });
    await a.saveCategory({ id: "c6", name: "Rent" });
    await b.reloadIfChangedElsewhere();
    await b.deleteAccount("a3");
    await b.deletePerson("p2");
    await b.deleteCategory("c6");
    if (named) await b.saveTransaction({ ...shoes, id: "t6", accountId: "a3", personId: "p2", categoryId: "c6" });
    const others = [await again(() => a.deleteAccount("a3")), await again(() => a.deletePerson("p2")), await again(() => a.deleteCategory("c6"))];
    eq([...new Set(others)].join("; "), "saved, nothing written", `an account, a person and a category${named ? " that an entry still names, as after a merge" : ""}`);
  }
}
{
  // An undo is worked out from what is stored, so it takes out rows that this tab never showed.
  const { db, a, b } = await twoTabs();
  const rows = ["import-1", "import-2", "import-3"].map((id): Transaction => ({ ...shoes, id, categoryId: "c9" }));
  const plan = { newAccounts: [], newPeople: [], newCategories: [{ id: "c9", name: "Books" }], transactions: rows, duplicateIds: [] } as unknown as Parameters<PortfolioStore["applyTransactionImport"]>[0];
  const { batch } = await b.applyTransactionImport(plan);
  await b.deleteTransaction("import-2");
  const first = b.getState().settings.deletions?.find((d) => d.id === "import-2")?.at;
  await a.undoImportBatch(batch!.id);
  const left = [...(await db.collection(Collections.transactions).getAll()), ...(await db.collection(Collections.categories).getAll())];
  eq(left.map((r) => r.id).join(), "t1,c1,c2", "an import undone in a tab that never showed it takes out all that it added");
  eq(String(a.getState().settings.deletions?.find((d) => d.id === "import-2")?.at), String(first), "and one that was deleted before keeps its time");
}

section("[137] a refresh in a tab that is behind asks for what is stored now");
{
  const { db, a, b } = await twoTabs();
  const coin: Holding = { ...fund, id: "h2", name: "Coin", assetClass: "crypto", currency: "USD", ticker: "wrong", priceSource: "coingecko" };
  await b.saveTogether({ holdings: [coin], holdingEvents: [{ ...buy, id: "e2", holdingId: "h2" }] });
  await a.reloadIfChangedElsewhere();
  await b.saveHolding({ ...coin, ticker: "right" }, coin);
  const asked: string[] = [];
  const coins: PriceProvider = { id: "coingecko", label: "Coins", quote: async (list) => list.map(({ ticker }) => (asked.push(ticker), { ticker, price: ticker === "right" ? 50 : 1, currency: "USD" })) };
  await readPrices(a, new Map([["coingecko", coins]]));
  eq(asked.join(), "right", "the ticker that was corrected there");
  eq((await db.collection<HoldingEvent>(Collections.holdingEvents).getAll()).filter((e) => e.holdingId === "h2" && e.type === "valuation").map((e) => e.amount).join(), "500", "and stores what that one is worth: 10 x 50");
}
{
  const [old, right] = ["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"];
  const wallet: Account = { id: "w1", name: "Phantom", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "solana", address: old } };
  const real = globalThis.fetch;
  /** The addresses that a refresh asks about in a tab left open while `change` was made in another. */
  const asked = async (change: Account): Promise<string> => {
    const { db, b } = await twoTabs();
    await b.saveAccount(wallet);
    const a = await createPortfolioStore(db);
    await b.saveAccount(change, wallet);
    let sent = "";
    globalThis.fetch = (async (to, init) => {
      sent += `${String(to)} ${String(init?.body)}`;
      return new Response("{}", { status: 400 });
    }) as typeof fetch;
    await readPrices(a, new Map()).finally(() => (globalThis.fetch = real));
    return [old, right].filter((x) => sent.includes(x)).map((x) => (x === old ? "old" : "right")).join() || "none";
  };
  eq(await asked({ ...wallet, wallet: { chain: "solana", address: right } }), "right", "a wallet's address that was put right there");
  eq(await asked({ ...wallet, wallet: undefined }), "none", "and none once it was removed there");
}

section("[137] a backup restored in another tab");
{
  const { db, a, b } = await twoTabs();
  const [t, h] = [a.getState().transactions[0]!, a.getState().holdings[0]!];
  const doc = await b.exportDocument();
  await b.saveTransaction({ ...b.getState().transactions[0]!, amount: 7 });
  await b.deleteHolding("h1", { cashChange: true });
  await a.reloadIfChangedElsewhere();
  const later = a.getState().transactions[0]!;
  await b.applyDocument(doc, { dirty: true, recordRemoved: true });
  eq(await asks(a.saveTransaction({ ...later, note: "x" }, later)), "amount", "a form opened before it asks about what it brought back");
  eq(await asks(a.saveTransaction({ ...t, note: "x" }, t)), "saved", "one that shows the same as the backup doesn't");
  eq(await asks(a.saveHolding({ ...h, name: "x" }, h)), "saved", "nor does one of a holding that was deleted and is back as it was");
  eq((await stored<Holding>(db, Collections.holdings, "h1"))?.name, "x", "which is saved");
}

section("[137] what the check costs");
{
  const { db, a, b } = await twoTabs();
  let gets = 0;
  let lists = 0;
  for (const c of Object.values(Collections)) {
    const col = db.collection(c);
    const [get, getAll] = [col.get.bind(col), col.getAll.bind(col)];
    col.get = (id) => (gets++, get(id));
    col.getAll = (r) => (c === Collections.settings ? 0 : lists++, getAll(r));
  }
  // The app's own writes load first in a tab that is behind, and only there.
  await a.addValuations([{ id: autoValuationId("h1", "2026-06-05"), holdingId: "h1", date: "2026-06-05", type: "valuation", amount: 600, price: 60, note: AUTO_VALUATION_NOTE }], "2026-06-05");
  eq(`${lists} ${a.getState().holdingEvents.length}`, "0 2", "a price stored in a tab that is up to date loads nothing");
  gets = 0;
  const opened = a.getState().transactions[0]!;
  await a.saveTransaction({ ...opened, note: "x" }, opened);
  const [form] = [gets];
  eq(lists, 0, "a form's save reads no list");
  gets = 0;
  await a.saveTransaction({ ...shoes, id: "t3" });
  const plain = gets;
  eq(form - plain, 1, "and one record more than a save without the check");
  await b.reloadIfChangedElsewhere();
  gets = lists = 0;
  await a.saveTransaction({ ...shoes, id: "t4" });
  await b.saveTransaction({ ...shoes, id: "t5" });
  eq(lists, 0, "a tab that is behind loads nothing to add an entry");
  const [mine] = a.getState().transactions;
  await b.saveTransaction({ ...b.getState().transactions[0]!, amount: 5 });
  lists = 0;
  eq(await asks(a.saveTransaction({ ...mine!, note: "y" }, mine)), "amount", "a form that has to ask (the premise)");
  eq(lists, 0, "loads nothing for it");
}
{
  // Thousands of single reads take a browser minutes, and a long list read for a few takes seconds.
  const { db, a, b } = await twoTabs();
  await a.saveTogether({ transactions: Array.from({ length: 1000 }, (_, i): Transaction => ({ ...shoes, id: `m${i}` })) });
  await b.reloadIfChangedElsewhere();
  const reads = { get: 0, getAll: 0 };
  const col = db.collection<Transaction>(Collections.transactions);
  const [get, getAll] = [col.get.bind(col), col.getAll.bind(col)];
  col.get = (id) => (reads.get++, get(id));
  col.getAll = (r) => (reads.getAll++, getAll(r));
  await b.savePerson({ ...asha, name: "Asha K" });
  await a.mergeCategories("c1", "c2");
  eq(`${reads.get} ${reads.getAll}`, "0 1", "a category with a thousand entries merged in a tab that is behind reads the list once");
  await b.reloadIfChangedElsewhere();
  await b.saveTransaction({ ...b.getState().transactions.find((t) => t.id === "m7")!, amount: 7 });
  await a.saveCategory({ ...food, id: "c3" });
  await a.mergeCategories("c2", "c3");
  const seven = await stored<Transaction>(db, Collections.transactions, "m7");
  eq(`${seven?.amount} ${seven?.categoryId}`, "7 c3", "and still finds an entry that was changed there");
  await b.reloadIfChangedElsewhere();
  await b.deleteTransaction("m8");
  await a.saveCategory({ ...food, id: "c4" });
  await a.mergeCategories("c3", "c4");
  eq(String((await stored<Transaction>(db, Collections.transactions, "m8"))?.categoryId), "undefined", "and one that was deleted there");
  await b.reloadIfChangedElsewhere();
  await a.saveTogether({ transactions: Array.from({ length: 4000 }, (_, i): Transaction => ({ ...shoes, id: `n${i}`, categoryId: i < 300 ? "c1" : "c4" })) });
  await a.saveCategory(food);
  await b.reloadIfChangedElsewhere();
  await b.savePerson({ ...asha, name: "Asha" });
  reads.get = reads.getAll = 0;
  await a.mergeCategories("c1", "c4");
  eq(`${reads.get} ${reads.getAll}`, "300 0", "300 entries out of thousands are read by themselves");

  // Above some thousands each single read takes longer, so then even a list of ten times as many is quicker.
  await a.saveCategory(food);
  await col.putMany(Array.from({ length: 60_000 }, (_, i): Transaction => ({ ...shoes, id: `o${i}`, categoryId: i < 5500 ? "c1" : "c4" })));
  await b.reloadIfChangedElsewhere();
  await b.savePerson(asha);
  await a.reloadIfChangedElsewhere();
  await b.savePerson({ ...asha, name: "Asha K" });
  reads.get = reads.getAll = 0;
  await a.mergeCategories("c1", "c4");
  eq(`${reads.get} ${reads.getAll}`, "0 1", "5,500 entries are not, however long the list is");
}

const google = pretendGoogle();
const owner = google.account("asha@example.com");
/** One more device that syncs with this folder. */
const connected = async (folder: string): Promise<Device> => {
  const d = await device(google);
  d.window.signsIn(owner);
  d.picker.picks(folder);
  await d.sync.connectFolder(API_KEY);
  await d.sync.setupVault("the family password");
  await d.sync.startupCheck();
  return d;
};

section("[137] a payout deleted once more in a tab that is behind, after another device recorded it again");
{
  google.folder("F0", "Family", owner);
  const laptop = await connected("F0");
  await laptop.store.savePerson(asha);
  await laptop.store.saveAccount(bank);
  await laptop.store.saveTogether({
    holdings: [{ ...fund, id: "fd", name: "FD", accountId: "a1", assetClass: "debt", fd: { ratePct: 7, compounding: "annually", maturityDate: "2026-06-01" } }],
    holdingEvents: [{ id: "f1", holdingId: "fd", date: "2025-06-01", type: "opening", amount: 1000 }],
  });
  const settle = (amount: number): Promise<void> => laptop.store.settleFd("fd", { mode: "withdraw", date: "2026-06-02", accountId: "a1", amount, rate: 1 });
  const takeBack = async (d: Device): Promise<void> => {
    for (const e of d.store.getState().holdingEvents.filter((x) => x.type === "sell")) await d.store.deleteHoldingEvent(e.id);
    for (const t of d.store.getState().transactions) await d.store.deleteTransaction(t.id);
  };
  const merge = async (d: Device): Promise<string> => {
    const { doc, fileId } = (await d.sync.checkRemote())!;
    const preview = await d.sync.previewMerge(doc, fileId);
    await d.sync.commitMerge(preview, {}, {});
    return preview.plan.deletions.map((x) => x.suggestion).join() || "nothing";
  };
  const payout = (d: Device): string => d.store.getState().transactions.map((t) => t.amount).join() || "none";
  await settle(1010);
  await laptop.sync.syncNow();
  const phone = await connected("F0");
  const behind = await openAgain(google, phone);
  await takeBack(laptop);
  await laptop.store.saveHolding({ ...laptop.store.getState().holdings[0]!, archived: false });
  await laptop.sync.syncNow();
  await merge(phone);
  await later();
  await settle(1070);
  await later();
  eq([laptop, phone, behind].map(payout).join(), "1070,none,1010", "recorded again on the laptop, gone on the phone, and still shown in its other tab (the premise)");
  await takeBack(behind);
  await behind.store.savePerson({ ...asha, name: "Asha K" });
  await behind.sync.syncNow();
  const suggested = await merge(laptop);
  eq(`${suggested} ${payout(laptop)}`, "keep,keep 1070", "the laptop's merge leaves it the payout that it recorded last");
}

section("[137] the sync status of a tab that loaded another one's merge before anyone looked at it");
{
  const card: Account = { id: "card", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "a1", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } };
  /** A tab that counts one snapshot as waiting, which another tab then merges, and what the first one says when it is looked at after `meanwhile`. */
  const says = async (folder: string, meanwhile: (tab: Device) => Promise<unknown>, deposit?: Holding): Promise<{ tab: Device; said: string }> => {
    google.folder(folder, "Family", owner);
    const tab = await connected(folder);
    await tab.store.savePerson(asha);
    for (const x of [bank, card]) await tab.store.saveAccount(x);
    if (deposit) await tab.store.saveTogether({ holdings: [deposit], holdingEvents: [{ id: "f1", holdingId: "fd", date: "2025-02-01", type: "opening", amount: 1000 }] });
    await tab.store.saveTransaction({ ...shoes, date: "2026-01-10", accountId: "card", categoryId: undefined });
    await tab.sync.syncNow();
    const tablet = await connected(folder);
    await tablet.store.saveTransaction({ ...shoes, id: "tablet", categoryId: undefined });
    await tablet.sync.syncNow();
    await tab.store.saveTransaction({ ...shoes, id: "phone", categoryId: undefined });
    const other = await openAgain(google, tab);
    await tab.sync.startupCheck();
    const remote = (await other.sync.checkRemote())!;
    await other.sync.commitMerge(await other.sync.previewMerge(remote.doc, remote.fileId), {}, {}, { asOf: "2026-01-15" });
    await meanwhile(tab);
    await tab.sync.lookedAtAgain();
    const { lastCheck, undo } = tab.sync.getStatus();
    return { tab, said: `${lastCheck && "behind" in lastCheck ? lastCheck.behind : "?"} waiting, undo ${undo ? "offered" : "not offered"}` };
  };
  const { tab, said } = await says("F1", async () => undefined);
  eq(said, "0 waiting, undo offered", "loaded when it is looked at: nothing waits any more, and the merge can be undone");
  eq((await says("F2", (t) => readPrices(t.store, new Map()))).said, "0 waiting, undo offered", "loaded before by a price refresh: the same");
  eq((await says("F3", (t) => t.store.reconcileAutopay("2026-02-10"))).said, "0 waiting, undo not offered", "loaded by a card's payment: nothing waits, and the payment ended the undo");
  const fd = { ...fund, id: "fd", name: "FD", accountId: "a1", assetClass: "debt" as const, fd: { ratePct: 7, compounding: "simple" as const, maturityDate: "2026-02-01" } };
  const settled = await says("F4", (t) => t.store.settleFd("fd", { mode: "withdraw", date: "2026-02-10", accountId: "a1", amount: 1010, rate: 1 }), fd);
  eq(settled.said, "0 waiting, undo not offered", "loaded by a deposit's payout: the same");
  const restore = async (t: Device): Promise<void> => {
    const { doc, fingerprint } = await t.store.exportWithFingerprint();
    await t.store.applyDocument(doc, { dirty: true, recordRemoved: true, expectDataSeq: fingerprint.dataSeq });
  };
  eq((await says("F5", restore)).said, "0 waiting, undo not offered", "loaded by a backup restored there: the same");

  // Another tab can be in the middle of a merge, and this would take away the copy that its undo needs.
  await tab.store.savePerson({ ...asha, name: "Asha K" });
  await tab.sync.lookedAtAgain();
  const { rows } = (globalThis as unknown as { indexedDB: KeyStore }).indexedDB;
  eq(rows.has(`copy:${tab.store.getState().settings.deviceId}`), true, "a look with nothing new to load removes no undo copy");
}

done();
