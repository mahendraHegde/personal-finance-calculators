// Tests for how recurring payments are stored: in the store of the settings (`CollectionSpec.within`), by the
// store's methods, in a merge, a backup and a load.

import { openIndexedDB } from "../src/lib/storage/indexeddb-adapter";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { BatchOp, Entity, StorageAdapter } from "../src/lib/storage/types";
import { addDaysIso, addMonthsIso } from "../src/lib/util/date";
import { todayIso } from "../src/lib/util/format";
import { editTime } from "../src/lib/sync/merge";
import { isUntouched, nextDue, planRecurring, recurringState } from "../src/features/portfolio/domain/recurring";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { planTransactionImport, toCanonicalTxnRows, NEW_ENTITY, type TxnImportContext } from "../src/features/portfolio/domain/import/transactions";
import { NO_ANSWERS, reviewedPlan } from "../src/features/portfolio/domain/import/review";
import type { AppSettings, RecurringRule, Transaction } from "../src/features/portfolio/model/types";
import { changedMeanwhile } from "../src/features/portfolio/state/changed-meanwhile";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { parseCsvTable } from "../src/lib/util/csv";
import { pretendIndexedDb } from "./_fake-indexeddb";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { ruleFrom, startChoices, type RuleDraft } from "../src/features/portfolio/ui/recurring-form";
import { done, eq, ok, section } from "./_harness";

const TODAY = todayIso();
const back = (months: number): string => addMonthsIso(TODAY, -months);
const refused = async (f: () => Promise<unknown>): Promise<string> => {
  try {
    await f();
  } catch (e) {
    return (e as Error).message;
  }
  return "(not refused)";
};

/** The same database again, as after a reload of the page. */
const browser = async (): Promise<{ open: () => Promise<StorageAdapter> }> => {
  (globalThis as { indexedDB?: unknown }).indexedDB = pretendIndexedDb();
  return { open: () => openIndexedDB("t", SCHEMA) };
};

for (const [name, make] of [
  ["in memory", async () => createMemoryStorage(SCHEMA)],
  ["IndexedDB", async () => (await browser()).open()],
] as [string, () => Promise<StorageAdapter>][]) {
  section(`[recurring storage, ${name}] the rules and the settings share a store, and neither sees the other`);
  const a = await make();
  const settings = a.collection<Entity>("settings");
  const rules = a.collection<Entity>("recurring");
  const ids = async (c: { getAll: (r?: object) => Promise<Entity[]> }, r?: object): Promise<string> => (await c.getAll(r)).map((x) => x.id).join(" ");
  const put = (collection: string, id: string): BatchOp => ({ collection, op: "put", value: { id } });
  await a.batch([put("recurring", "recurring:b"), put("settings", "app"), put("recurring", "recurring:a"), put("transactions", "t1")]);
  eq(await ids(settings), "app", "reading the settings gives no rule");
  eq(await ids(rules), "recurring:a recurring:b", "…and reading the rules gives no settings");
  eq(`${await settings.count()} ${await rules.count()}`, "1 2", "counted apart");
  eq(`${(await settings.get("app"))?.id} ${(await settings.get("recurring:a"))?.id} ${(await rules.get("app"))?.id} ${(await rules.get("recurring:a"))?.id}`, "app undefined undefined recurring:a", "one record at a time");
  eq(`${await ids(settings, { lower: "a" })}|${await ids(rules, { lower: "a" })}|${await ids(rules, { upper: "recurring:a" })}|${await ids(rules, { equals: "app" })}|${await ids(settings, { equals: "app" })}|${await ids(settings, { lower: "recurring:a" })}|${await rules.count({ lower: "z" })}`, "app|recurring:a recurring:b|recurring:a||app||0", "a range of ids stays within its own");
  await settings.delete("recurring:a");
  await rules.delete("app");
  await a.batch([{ collection: "settings", op: "delete", id: "recurring:b" }, { collection: "recurring", op: "delete", id: "app" }]);
  eq(`${await ids(settings)} ${await ids(rules)}`, "app recurring:a recurring:b", "a delete of the other's record deletes nothing");
  const text = "this record's id belongs to another collection";
  eq(await refused(() => settings.put({ id: "recurring:c" })), text, "a rule isn't stored as settings");
  eq(await refused(() => rules.putMany([{ id: "recurring:c" }, { id: "app" }])), text, "…nor the settings as a rule");
  eq(await refused(() => a.batch([put("transactions", "t2"), put("recurring", "app")])), text, "…also not in a write of several");
  eq(`${await ids(a.collection("transactions"))} ${await ids(rules)}`, "t1 recurring:a recurring:b", "…and nothing of those writes is there");
  const all = await a.exportAll();
  eq(`${all.settings!.map((r) => r.id).join()} ${all.recurring!.map((r) => r.id).sort().join()}`, "app recurring:a,recurring:b", "everything read at once: apart too");
  if (a.lookAgain) eq(`${(await a.lookAgain("recurring"))?.map((r) => r.id).join()} ${(await a.lookAgain("settings"))?.map((r) => r.id).join()}`, "recurring:a,recurring:b app", "…and looked at with a connection of its own");
  await a.importAll({ recurring: [{ id: "recurring:z" }], transactions: [] }, "replace", { preserve: ["settings"], alsoPut: [put("settings", "app")] });
  eq(`${await ids(settings)} ${await ids(rules)}`, "app recurring:z", "a load that keeps the settings replaces the rules");
  await a.importAll({ transactions: [] }, "replace", { preserve: ["settings"] });
  eq(`${await ids(settings)}|${await ids(rules)}`, "app|", "…and one without rules leaves none");
  await a.batch([put("recurring", "recurring:a")]);
  await rules.clear();
  eq(`${await ids(settings)}|${await ids(rules)}`, "app|", "clearing the rules leaves the settings");
  await a.batch([put("recurring", "recurring:a")]);
  await settings.clear();
  eq(`${await ids(settings)}|${await ids(rules)}`, "|recurring:a", "…and the other way round");
  const list = await a.collection<Entity>("recurring").page({ limit: 5 }).catch(() => undefined);
  ok(list === undefined || list.items.map((x) => x.id).join() === "recurring:a", "a page of them too");
  await a.close();
}

section("[recurring storage] the version of the database stays, and there is no new store");
{
  eq(SCHEMA.version, 3, "version 3, which v1.0 to v1.3 open");
  ok("app" < "recurring:", "the settings row is read first");
  const made: string[] = [];
  const db = pretendIndexedDb();
  (globalThis as { indexedDB?: unknown }).indexedDB = db;
  await (await openIndexedDB("t", SCHEMA)).close();
  await new Promise<void>((resolve) => {
    const req = db.open("t");
    req.onsuccess = () => {
      for (const c of SCHEMA.collections) if (req.result.objectStoreNames.contains(c.name)) made.push(c.name);
      resolve();
    };
  });
  eq(made.join(" "), "people accounts categories transactions holdings holdingEvents fxRates settings importBatches", "the stores of v1.3.0");
}

const NF: RecurringRule = {
  id: "recurring:nf",
  name: "Netflix",
  type: "expense",
  currency: "INR",
  every: "month",
  start: back(2),
  terms: [{ from: back(2), amount: 649, accountId: "hdfc", personId: "ravi", categoryId: "fun" }],
};
const base = async (adapter: StorageAdapter = createMemoryStorage(SCHEMA)): Promise<PortfolioStore> => {
  const s = await createPortfolioStore(adapter);
  await s.savePerson({ id: "asha", name: "Asha" });
  await s.savePerson({ id: "ravi", name: "Ravi" });
  await s.saveAccount({ id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha", openingBalance: 10000 });
  await s.saveAccount({ id: "icici", name: "ICICI", type: "bank", currency: "INR", personId: "ravi" });
  await s.saveCategory({ id: "fun", name: "Entertainment" });
  return s;
};
const typed = (id: string, date: string, more: Partial<Transaction> = {}): Transaction => ({ id, date, type: "expense", accountId: "hdfc", personId: "asha", amount: 649, currency: "INR", updatedAt: "", ...more });
const rule = (s: PortfolioStore, id = "recurring:nf"): RecurringRule => s.getState().recurring.find((r) => r.id === id)!;
const payments = (s: PortfolioStore): string => s.getState().transactions.filter((t) => t.id.startsWith("recurring:")).map((t) => t.date).sort().join(" ");
/** Memory and storage say the same. */
const same = async (s: PortfolioStore, adapter: StorageAdapter): Promise<boolean> => {
  const sorted = (l: readonly Entity[]): string => JSON.stringify([...l].sort((a, b) => (a.id < b.id ? -1 : 1)));
  return sorted(s.getState().recurring) === sorted(await adapter.collection("recurring").getAll()) && sorted(s.getState().transactions) === sorted(await adapter.collection("transactions").getAll());
};

section("[recurring store] a new one adds what is due, in one write");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s = await base(adapter);
  const v = s.getState().version;
  await s.saveRecurring(NF);
  eq(payments(s), [back(2), back(1), TODAY].sort().join(" "), "two months back, monthly: three payments, today's with it");
  eq(s.getState().version, v + 1, "…in one write");
  ok(s.getState().transactions.every(isUntouched), "…by the app");
  ok(editTime(rule(s)) !== undefined, "the rule is the person's edit");
  eq(s.getState().recurringAdded, undefined, "no line about it: the person has just asked for them");
  ok(await same(s, adapter), "stored as shown");
  await s.reconcileAutopay(TODAY);
  eq(s.getState().version, v + 1, "a pass afterwards writes nothing");
  const again = await createPortfolioStore(adapter);
  eq(`${again.getState().recurring.length} ${again.getState().transactions.length}`, "1 3", "there after a reload");
  eq(again.getState().settings.deviceId, s.getState().settings.deviceId, "…with the settings");
  eq(await refused(() => s.saveRecurring({ ...NF, id: "recurring:x", name: "" })), "Give it a name.", "one without a name isn't stored");
  eq(await refused(() => s.saveRecurring({ ...NF, every: "week" }, rule(s))), "Netflix has payments on record, so how often it is due, its first payment, its currency and whether it is an expense stay as they are. Stop it and add another one instead.", "nor another rhythm once there are payments");
  await s.saveRecurring({ ...rule(s), terms: [NF.terms[0]!, { ...NF.terms[0]!, from: back(1), amount: 699 }] }, rule(s));
  eq(s.getState().transactions.slice().sort((a, b) => (a.date < b.date ? -1 : 1)).map((t) => t.amount).join(" "), "649 699 699", "a new price from last month on: those two change, the older one stays");
  ok(await same(s, adapter), "stored as shown");
}

section("[recurring store] another price from a payment on, as the form has it, with one set already for a later day");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s = await base(adapter);
  await s.saveRecurring(NF);
  const save = async (amount: string, from: string): Promise<void> => {
    const { start, name, type, every } = NF;
    const draft: RuleDraft = { name, type, every, start, end: "", amount, accountId: "hdfc", categoryId: "fun", personId: "ravi", members: [], from, typed: ["amount"] };
    const was = rule(s);
    await s.saveRecurring(ruleFrom(draft, { id: was.id, accounts: s.getState().accounts, was, recorded: true, today: TODAY })!, was);
  };
  const amounts = (): string => s.getState().transactions.slice().sort((a, b) => (a.date < b.date ? -1 : 1)).map((t) => t.amount).join(" ");
  const choices = (): string[] => startChoices(rule(s), s.getState().transactions, TODAY);
  const [next, , last] = choices() as [string, string, string]; // the next one, today's, and the one of last month
  eq(`${choices().length} ${last}`, `4 ${back(1)}`, "the next one and three on record");
  await save("699", next);
  eq(amounts(), "649 649 649", "699 from the next payment on: what is there stays");
  await save("699", last);
  eq(amounts(), "649 699 699", "then from last month's on: these two change");
  eq(String(figuresOf(s.getState(), TODAY).balances.get("hdfc")), "7953", "10,000 less 649, 699 and 699");
  eq(rule(s).terms.map((t) => `${t.from} ${t.amount}`).join(", "), `${NF.start} 649, ${last} 699`, "and it is one price from there on");
  const later = nextDue(rule(s), next)!;
  await s.saveRecurring({ ...rule(s), terms: [NF.terms[0]!, { ...NF.terms[0]!, from: next, amount: 699 }, { ...NF.terms[0]!, from: later, amount: 749 }] }, rule(s));
  eq(amounts(), "649 649 649", "649, 699 from the next one on, 749 from the one after it");
  await save("649", last);
  eq(`${amounts()} | ${rule(s).terms.map((t) => `${t.from} ${t.amount}`).join(", ")}`, `649 649 649 | ${NF.start} 649, ${later} 749`, "649 from last month's on: the next one is 649 too, and the one after it keeps the price set for it");
  ok(await same(s, adapter), "stored as shown");
}

section("[recurring store] the pass at an opening");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s = await base(adapter);
  await s.saveRecurring({ ...NF, start: addDaysIso(TODAY, 3), terms: [{ ...NF.terms[0]!, from: addDaysIso(TODAY, 3) }] });
  eq(payments(s), "", "it starts in three days: nothing yet");
  const v = s.getState().version;
  await s.reconcileAutopay(addDaysIso(TODAY, 2));
  eq(s.getState().version, v, "nor two days later, and nothing is written");
  await s.reconcileAutopay(addDaysIso(TODAY, 5));
  eq(payments(s), addDaysIso(TODAY, 3), "opened two days after: added with the day it was due");
  eq(s.getState().recurringAdded?.join(), `recurring:nf:${addDaysIso(TODAY, 3)}`, "…and the state says which it added");
  await s.reconcileAutopay(addMonthsIso(addDaysIso(TODAY, 3), 1));
  eq(s.getState().recurringAdded?.length, 2, "one more a month later, with the app still open: both");
  s.dismissRecurringAdded();
  eq(s.getState().recurringAdded, undefined, "dismissed");
  ok(await same(s, adapter), "stored as shown");
}

section("[recurring store] a payment on a card with auto-pay counts in the statement of the same pass");
{
  const s = await base();
  // The statement closes on the 1st and is paid on the 10th.
  await s.saveAccount({ id: "card", name: "Card", type: "creditcard", currency: "INR", personId: "asha", autopay: { fromAccountId: "hdfc", statementDay: 1, dueDay: 10, since: TODAY } });
  await s.saveRecurring({ ...NF, start: addDaysIso(TODAY, 1), terms: [{ ...NF.terms[0]!, accountId: "card", from: addDaysIso(TODAY, 1) }] });
  const on = addMonthsIso(TODAY, 4);
  await s.reconcileAutopay(on);
  const list = s.getState().transactions;
  const auto = list.filter((t) => t.id.startsWith("autopay:"));
  ok(auto.length >= 2, "the card's statements are paid");
  ok(auto.every((t) => t.amount === 649), "…each with the 649 that fell due on it");
  const v = s.getState().version;
  await s.reconcileAutopay(on);
  eq(s.getState().version, v, "in one pass: a second one has nothing to do");
}

section("[recurring store] pausing, going on, stopping, starting again");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s = await base(adapter);
  await s.saveRecurring(NF);
  const v = s.getState().version;
  await s.pauseRecurring(NF.id, addDaysIso(TODAY, 1));
  eq(recurringState(rule(s), TODAY), "paused", "paused");
  const edited = editTime(rule(s));
  ok(edited !== undefined && Date.now() - edited < 60_000, "…by the person, now");
  await s.pauseRecurring(NF.id, addDaysIso(TODAY, 1));
  eq(s.getState().version, v + 1, "…once more: nothing is written");
  const later = addMonthsIso(TODAY, 2);
  await s.reconcileAutopay(later);
  eq(payments(s).split(" ").length, 3, "two months on: nothing was added");
  await s.resumeRecurring(NF.id, TODAY);
  eq(rule(s).pauses, undefined, "resumed the same day: no pause is left");
  await s.resumeRecurring(NF.id, TODAY);
  eq(s.getState().version, v + 2, "…and once more writes nothing");
  await s.stopRecurring(NF.id, TODAY);
  eq(recurringState(rule(s), TODAY), "stopped", "stopped today");
  eq(payments(s).split(" ").length, 3, "…the payments stay");
  eq(await refused(() => s.pauseRecurring(NF.id, addDaysIso(TODAY, 1))), "Netflix is stopped, so there is nothing to pause.", "a stopped one can't be paused");
  await s.resumeRecurring(NF.id, addDaysIso(TODAY, 40));
  eq(`${rule(s).end} ${JSON.stringify(rule(s).pauses)}`, `undefined ${JSON.stringify([{ from: addDaysIso(TODAY, 1), to: addDaysIso(TODAY, 39) }])}`, "started again 40 days later: the time between is left out");
  ok(await same(s, adapter), "stored as shown");
  await s.stopRecurring(NF.id, addDaysIso(back(1), -1));
  eq(planRecurring(s.getState().recurring, s.getState().accounts, s.getState().transactions, TODAY).strays.map((x) => x.why).join(), "stopped,stopped", "stopped on an earlier day: the two after it are asked about");
  eq(await refused(() => s.pauseRecurring("recurring:none", TODAY)), "It was deleted in another tab or on another device, so nothing was changed.", "one that isn't there");
}

section("[recurring store] deleting a payment, and a rule");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s = await base(adapter);
  await s.saveRecurring(NF);
  const v = s.getState().version;
  const before = editTime(rule(s));
  await s.deleteTransaction(`recurring:nf:${back(1)}`);
  eq(s.getState().version, v + 1, "the entry and the word about it in one write");
  eq(JSON.stringify(rule(s).settled), JSON.stringify({ [back(1)]: "" }), "the rule says that the person deleted it");
  eq(editTime(rule(s)), before, "…which is no edit of the rule");
  await s.reconcileAutopay(TODAY);
  eq(payments(s), [back(2), TODAY].join(" "), "it doesn't come back");
  {
    // The form was opened before the payment was deleted, in another tab or on this screen.
    await s.saveRecurring({ ...NF, name: "Netflix Family" }, NF);
    eq(`${rule(s).name} ${JSON.stringify(rule(s).settled)}`, `Netflix Family ${JSON.stringify({ [back(1)]: "" })}`, "a form that was opened before that doesn't undo it");
    eq(payments(s), [back(2), TODAY].join(" "), "…nor does saving it add the payment again");
  }
  eq(await refused(() => s.deleteRecurring(NF.id)), "Netflix Family has payments on record, so it can't be deleted. Stop it instead: the payments stay.", "a rule with payments can't be deleted");
  await s.deleteTransaction(`recurring:nf:${back(2)}`);
  await s.deleteTransaction(`recurring:nf:${TODAY}`);
  await s.deleteRecurring(NF.id);
  eq(s.getState().recurring.length, 0, "…without any it can");
  ok((s.getState().settings.deletions ?? []).some((d) => d.collection === "recurring" && d.id === NF.id), "…and that is remembered for the other devices");
  const w = s.getState().version;
  await s.deleteRecurring(NF.id);
  eq(s.getState().version, w, "once more: nothing");
  ok(await same(s, adapter), "stored as shown");
}

section("[recurring store] the questions: is this the same payment, and what isn't due any more");
{
  const adapter = createMemoryStorage(SCHEMA);
  const s = await base(adapter);
  await s.saveTransaction(typed("t1", addDaysIso(back(2), 1)));
  await s.saveTransaction(typed("t2", addDaysIso(back(1), -2)));
  await s.saveRecurring(NF);
  eq(payments(s), TODAY, "two were typed by hand: only today's is added");
  const asks = (): string => planRecurring(s.getState().recurring, s.getState().accounts, s.getState().transactions, TODAY).asks.map((a) => `${a.due} ${a.alike.id}`).join(", ");
  eq(asks(), `${back(2)} t1, ${back(1)} t2`, "…and the two are questions");
  const edited = editTime(rule(s));
  await s.answerRecurring(NF.id, back(2), { same: "t1" });
  eq(JSON.stringify(rule(s).settled), JSON.stringify({ [back(2)]: "t1" }), "yes, the same");
  eq(editTime(rule(s)), edited, "…which is no edit of the rule");
  await s.saveRecurring({ ...NF, name: "Netflix Family" }, NF);
  eq(`${rule(s).name} ${JSON.stringify(rule(s).settled)}`, `Netflix Family ${JSON.stringify({ [back(2)]: "t1" })}`, "a form that was opened before the answer keeps it");
  eq(await refused(() => s.answerRecurring(NF.id, back(1), { same: "t1" })), "That entry is another recurring payment already, so nothing was changed.", "one entry can't be two payments");
  eq(await refused(() => s.answerRecurring(NF.id, back(1), { same: "nope" })), "That entry isn't there any more, so nothing was changed.", "nor one that is gone");
  await s.answerRecurring(NF.id, back(1), "add");
  eq(payments(s), [back(1), TODAY].join(" "), "no, add it: added with its day");
  eq(asks(), "", "nothing is asked any more");
  const v = s.getState().version;
  await s.answerRecurring(NF.id, back(1), "add");
  await s.answerRecurring(NF.id, back(2), "add");
  eq(s.getState().version, v, "a second tap, or one after it was answered elsewhere: nothing is written");
  await s.deleteTransaction("t1");
  eq(rule(s).settled?.[back(2)], "", "the entry that was the payment is deleted: the payment is");
  await s.stopRecurring(NF.id, addDaysIso(back(1), -1));
  const strays = (): string => planRecurring(s.getState().recurring, s.getState().accounts, s.getState().transactions, TODAY).strays.map((x) => `${x.due} ${x.why}`).join(", ");
  eq(strays(), `${back(1)} stopped, ${TODAY} stopped`, "stopped earlier: two are asked about");
  await s.answerRecurringStray(`recurring:nf:${back(1)}`, "keep");
  const kept = s.getState().transactions.find((t) => t.id === `recurring:nf:${back(1)}`)!;
  ok(kept !== undefined && !isUntouched(kept) && editTime(kept) !== undefined, "kept: under its id, and the person's own");
  await s.answerRecurringStray(`recurring:nf:${TODAY}`, "delete");
  eq(payments(s), back(1), "deleted: gone");
  eq(strays(), "", "nothing is asked any more");
  ok(await same(s, adapter), "stored as shown");
  await s.answerRecurringStray(`recurring:nf:${TODAY}`, "keep");
  eq(payments(s), back(1), "an answer about one that is gone: nothing");
}

section("[recurring store] what a rule names is in use");
{
  const s = await base();
  await s.savePerson({ id: "meera", name: "Meera" });
  await s.saveRecurring({ ...NF, start: addMonthsIso(TODAY, 1), terms: [{ ...NF.terms[0]!, personId: "meera", from: addMonthsIso(TODAY, 1) }] });
  const st = s.getState();
  eq(await refused(() => s.deleteAccount("hdfc")), "The recurring payment Netflix uses this account. Pick another account in it first, for all payments.", "its account can't be deleted");
  eq(await refused(() => s.deletePerson("meera")), "The recurring payment Netflix uses this person. Pick someone else in it first, for all payments.", "nor its person");
  eq(await refused(() => s.deleteCategory("fun")), "The recurring payment Netflix uses this category. Pick another category in it first, for all payments.", "nor its category");
  eq(await refused(() => s.setArchived("accounts", st.accounts[0]!, true)), "The recurring payment Netflix still uses this account. Pick another account in it, or stop it, first.", "nor can the account be archived");
  eq(await refused(() => s.saveAccount({ ...st.accounts[0]!, archived: true }, st.accounts[0]!)), "The recurring payment Netflix still uses this account. Pick another account in it, or stop it, first.", "…also not by its form");
  eq(await refused(() => s.saveAccount({ ...st.accounts[0]!, currency: "USD" }, st.accounts[0]!)), "The recurring payment Netflix uses this account in INR, so its currency can't change. Pick another account in it first, for all payments.", "…or its currency changed");
  await s.saveAccount({ ...st.accounts[0]!, name: "HDFC Bank" }, st.accounts[0]!);
  eq(s.getState().accounts.find((a) => a.id === "hdfc")?.name, "HDFC Bank", "its name can");
  await s.saveCategory({ id: "tv", name: "TV" });
  await s.mergeCategories("fun", "tv");
  eq(rule(s).terms[0]!.categoryId, "tv", "a category that is merged into another one: the rule goes with it");
  await s.stopRecurring(NF.id, TODAY);
  await s.setArchived("accounts", s.getState().accounts.find((a) => a.id === "hdfc")!, true);
  ok(s.getState().accounts.find((a) => a.id === "hdfc")!.archived === true, "stopped: the account can be archived");
  eq(await refused(() => s.resumeRecurring(NF.id, TODAY)), "HDFC Bank is archived. Pick another account for Netflix, or unarchive it under Manage.", "…and the rule can't go on from it");
  eq(nextDue(rule(s), TODAY), undefined, "…so it stays stopped");
}

section("[recurring store] a category merged into another one isn't an edit of the payments in it");
{
  const s = await base();
  await s.saveCategory({ id: "tv", name: "TV" });
  await s.saveRecurring(NF);
  const id = `recurring:nf:${back(1)}`;
  await s.saveTransaction({ ...s.getState().transactions.find((t) => t.id === id)!, amount: 655 });
  await s.mergeCategories("fun", "tv");
  eq(s.getState().transactions.map((t) => `${t.categoryId} ${isUntouched(t)}`).sort().join(), "tv false,tv true,tv true", "the payments are in the other one, and only the one that the person edited is theirs");
  const r = rule(s);
  await s.saveRecurring({ ...r, terms: [{ ...r.terms[0]!, amount: 700 }] }, r);
  eq(s.getState().transactions.map((t) => t.amount).sort().join(), "655,700,700", "…so a new price still reaches the others");
}

section("[recurring store] an import of the bank's file, and its undo");
{
  const day = (iso: string): string => iso.split("-").reverse().join("/");
  /** Imports `lines` (date, note, amount) into HDFC, with `answer` for the rows that look like an entry there is. */
  const bring = async (s: PortfolioStore, lines: [string, string, number][], answer: "same" | "different" = "same", over: Partial<TxnImportContext> = {}, cat = ""): Promise<string> => {
    const { accounts, people, categories, transactions } = s.getState();
    const table = parseCsvTable(`Date,Note,Amount,Cat\n${lines.map(([d, n, a]) => `${day(d)},${n},${a},${cat}`).join("\n")}\n`);
    const { rows } = toCanonicalTxnRows(table, { date: "Date", amount: "Amount", note: "Note", category: "Cat" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
    const plan = planTransactionImport(rows, { defaultAccountId: "hdfc", defaultPersonId: "asha", defaultCurrency: "INR", newAccountType: "bank", accounts, people, categories, transactions, ...over });
    const { batch } = await s.applyTransactionImport(reviewedPlan(plan, { ...NO_ANSWERS, count: "yes", same: { answer, except: new Set() } }), { label: "hdfc.csv" });
    return batch!.id;
  };
  const amounts = (s: PortfolioStore): string => s.getState().transactions.slice().sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1)).map((t) => `${t.amount}${t.importedAs ? "*" : ""}`).join(" ");
  {
    // The bank has it a day after it was due: that row is the payment.
    const adapter = createMemoryStorage(SCHEMA);
    const s = await base(adapter);
    await s.saveRecurring(NF);
    const id = await bring(s, [[addDaysIso(back(1), 1), "NETFLIX COM", -649]]);
    eq(amounts(s), "649 649* 649", "the row is the payment that is there: no second one");
    ok(!isUntouched(s.getState().transactions.find((t) => t.importedAs)!), "…which the bank has said was really paid");
    const r = rule(s);
    await s.saveRecurring({ ...r, terms: [{ ...r.terms[0]!, amount: 700 }] }, r);
    eq(amounts(s), "700 649* 700", "a new price for all of them leaves that one");
    await s.undoImportBatch(id);
    eq(amounts(s), "700 649 700", "the import undone: the payment stays, without the bank's word for it");
    await s.reconcileAutopay(TODAY);
    eq(amounts(s), "700 700 700", "…so it follows the rule again");
    ok(await same(s, adapter), "stored as shown");
  }
  {
    // The bank's row was there first, and the person said that it is the payment.
    const adapter = createMemoryStorage(SCHEMA);
    const s = await base(adapter);
    const id = await bring(s, [[back(1), "NETFLIX COM", -649], [back(3), "Shop", -80]]);
    await s.saveRecurring(NF);
    eq(amounts(s), "80 649 649 649", "(two added, one asked about)");
    const row = s.getState().transactions.find((t) => t.note === "NETFLIX COM")!.id;
    await s.answerRecurring("recurring:nf", back(1), { same: row });
    await s.reconcileAutopay(TODAY);
    eq(amounts(s), "80 649 649 649", "answered: that row is the payment, and none is added");
    await s.undoImportBatch(id);
    eq(amounts(s), "649 649", "(the import undone: its rows are gone)");
    await s.reconcileAutopay(TODAY);
    eq(payments(s), [back(2), back(1), TODAY].join(" "), "…and the payment is due again");
    ok(await same(s, adapter), "stored as shown");
    await bring(s, [[back(1), "NETFLIX COM", -649], [back(3), "Shop", -80]]);
    eq(amounts(s), "80 649 649* 649", "imported once more: the row is that payment");
  }
  {
    // A row that an older version of the app, which knows no rules, deleted by hand.
    const adapter = createMemoryStorage(SCHEMA);
    const s = await base(adapter);
    await s.saveTransaction(typed("t1", back(1)));
    await s.saveRecurring(NF);
    await s.answerRecurring("recurring:nf", back(1), { same: "t1" });
    const row = (await adapter.collection<AppSettings>("settings").get("app"))!;
    await adapter.batch([
      { collection: "transactions", op: "delete", id: "t1" },
      { collection: "settings", op: "put", value: { ...row, deletions: [...(row.deletions ?? []), { collection: "transactions", id: "t1", at: new Date().toISOString() }], localVersion: row.localVersion! + 1, dataSeq: row.dataSeq! + 1 } as AppSettings },
    ]);
    const again = await createPortfolioStore(adapter);
    await again.reconcileAutopay(TODAY);
    eq(`${payments(again)} ${JSON.stringify(rule(again).settled)}`, `${back(2)} ${TODAY} {"${back(1)}":""}`, "the entry that is the payment was deleted there: it doesn't come back");
  }
  {
    // What a rule names stays when the import that made it is undone.
    const s = await base();
    const id = await bring(s, [[back(1), "Cinema", -80]], "same", { categoryMap: { Films: NEW_ENTITY } }, "Films");
    const films = s.getState().categories.find((c) => c.name === "Films")!;
    await s.saveRecurring({ ...NF, terms: [{ ...NF.terms[0]!, categoryId: films.id }] });
    await s.reconcileAutopay(TODAY);
    for (const t of s.getState().transactions.filter((x) => x.id.startsWith("recurring:"))) await s.saveTransaction({ ...t, categoryId: undefined });
    const out = (await s.undoImportBatch(id))!;
    eq(`${out.transactions} ${out.categories} ${out.keptUsed.join()}`, "1 0 Films", "a category that only a rule names is still used");
    ok(s.getState().categories.some((c) => c.id === films.id), "…and stays");
  }
}

section("[recurring store] two entries that are one payment, made one (Settings, \"Doubles from imports\")");
{
  const s = await base();
  await s.saveRecurring(NF);
  await s.saveTransaction(typed("t1", back(1)));
  ok(await s.dropDouble("transactions", `recurring:nf:${back(1)}`, "t1"), "(the rule's own goes)");
  await s.reconcileAutopay(TODAY);
  eq(`${payments(s)} ${JSON.stringify(rule(s).settled)}`, `${back(2)} ${TODAY} {"${back(1)}":"t1"}`, "it isn't added again: the other one is the payment");
  await s.saveTransaction(typed("t2", back(1)));
  await s.dropDouble("transactions", "t1", "t2");
  await s.reconcileAutopay(TODAY);
  eq(`${payments(s)} ${JSON.stringify(rule(s).settled)}`, `${back(2)} ${TODAY} {"${back(1)}":"t2"}`, "nor when that one goes for a third");
}

section("[recurring store] two tabs of one browser");
{
  const { open } = await browser();
  const one = await base(await open());
  await one.saveRecurring(NF);
  const two = await createPortfolioStore(await open());
  const was = rule(two);
  await one.saveRecurring({ ...rule(one), name: "Netflix HD" }, rule(one));
  // The other tab still shows the old name.
  let asked: unknown;
  await two.saveRecurring({ ...was, terms: [{ ...was.terms[0]!, amount: 699 }] }, was).catch((e: unknown) => (asked = e));
  eq(changedMeanwhile(asked)?.records[0]?.fields.join(), "name", "a form that was opened before a change in the other tab: it asks, and names the field");
  eq(two.getState().transactions.filter((t) => t.amount !== 649).length, 0, "…and writes nothing");
  changedMeanwhile(asked)!.saveMine();
  await two.saveRecurring({ ...was, terms: [{ ...was.terms[0]!, amount: 699 }] }, was);
  eq(`${rule(two).name} ${two.getState().transactions.map((t) => t.amount).join(" ")}`, "Netflix 699 699 699", "saved over it");
  // Paused in one, stopped in the other, which hasn't looked since.
  await two.pauseRecurring(NF.id, addDaysIso(TODAY, 1));
  await one.stopRecurring(NF.id, TODAY);
  ok(rule(one).pauses?.length === 1 && rule(one).end === TODAY && rule(one).terms[0]!.amount === 699, "a button works on the rule as it is stored, not as this tab knew it");
  await two.saveRecurring({ ...NF, id: "recurring:gym", name: "Gym", start: addDaysIso(TODAY, 5), terms: [{ ...NF.terms[0]!, from: addDaysIso(TODAY, 5), amount: 900 }] });
  await one.deleteTransaction(`recurring:nf:${TODAY}`);
  await two.reconcileAutopay(addDaysIso(TODAY, 5));
  eq(payments(two), [back(2), back(1), addDaysIso(TODAY, 5)].join(" "), "the other tab adds what is due by the rules as they are stored, and not what was deleted meanwhile");
}

done();
