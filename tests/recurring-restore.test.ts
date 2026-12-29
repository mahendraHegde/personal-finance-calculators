// Recurring payments and what comes back from a backup: a damaged one, a restore on one of two devices, and what a
// person picks in the merge after it. Each figure is worked out by hand: 10,000 in the bank, Netflix is 649.

import { Book, goTo, later, ruleOf, typedBy } from "./_book";
import { Household, sampleRule } from "./_recurring"; // after _book: its days follow the clock that one sets
import type { Device } from "./_fake-google";
import { conflictKey } from "../src/lib/sync/merge";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { Entity } from "../src/lib/storage/types";
import { dueDates, isUntouched, planRecurring } from "../src/features/portfolio/domain/recurring";
import { checkedRule } from "../src/features/portfolio/domain/recurring-rules";
import { isWholeRule } from "../src/features/portfolio/model/rule-shape";
import { readDocument, UNUSABLE } from "../src/features/portfolio/model/read-document";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { RecurringRule, SnapshotDoc } from "../src/features/portfolio/model/types";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { reviewRestore } from "../src/features/portfolio/ui/restore-review";
import { done, eq, section } from "./_harness";

const NF = "recurring:nf";
const LUNCH = "2027-03-09";
/** A backup as a file: written, and read again. */
const copyOf = async (d: { store: Device["store"] }): Promise<SnapshotDoc> => readDocument(JSON.parse(JSON.stringify(await d.store.exportDocument())), "backup");
const refusedBy = (f: () => unknown): string => {
  try {
    return String(f());
  } catch (e) {
    return (e as Error).message;
  }
};
const restores = async (d: { store: Device["store"] }, doc: SnapshotDoc): Promise<void> => {
  later();
  await (await reviewRestore(d.store, doc)).restore();
  await d.store.reconcileAutopay(new Date().toISOString().slice(0, 10));
  later();
};

section("[damaged rules] a backup or a snapshot with one can't be used, and says so");
{
  const good: RecurringRule = {
    ...ruleOf("Netflix", 649, "2027-01-05"),
    end: "2027-12-31", pauses: [{ from: "2027-02-01", to: "2027-02-28" }, { from: "2027-06-01" }], settled: { "2027-01-05": "typed", "2027-04-05": "" }, resettled: { "2027-01-05": 2 }, editedAt: "2027-01-05T10:00:00.000Z", author: "me",
  };
  const term = good.terms[0]!;
  const read = (r: unknown): string => {
    try {
      const doc = readDocument({ schemaVersion: 5, version: 1, data: { recurring: [JSON.parse(JSON.stringify(r))] } }, "backup");
      return `read ${doc.data.recurring!.length}`;
    } catch (e) {
      return (e as Error).message === UNUSABLE.backup.records ? "damaged" : (e as Error).message;
    }
  };
  for (const [what, over] of Object.entries({
    "every field": {},
    "no pause, end or answer": { end: undefined, pauses: undefined, settled: undefined, resettled: undefined, editedAt: undefined, author: undefined },
    "all of them empty": { pauses: [], settled: {}, resettled: {} },
    "one that ended before it began": { end: "2020-01-01" },
    "money in": { type: "income" },
    "every week": { every: "week" },
    "every quarter": { every: "quarter" },
    "every year": { every: "year" },
    "a split and a category": { terms: [{ ...term, personId: "shared", sharedWith: ["p1", "p2"], categoryId: "fun" }] },
    "two prices": { terms: [term, { ...term, from: "2027-03-05", amount: 699.99 }] },
    "a first price from after the second one, as after a later start": { terms: [{ ...term, from: "2027-05-05" }, { ...term, from: "2027-03-05" }, { ...term, from: "2027-04-05" }] },
    "a field of a later version": { color: "red" },
    "a start in 1970": { start: "1970-01-01" },
  })) eq(read({ ...good, ...over }), "read 1", `${what}: read`);
  for (const [what, over] of Object.entries({
    "pauses: {}": { pauses: {} }, 'pauses: "x"': { pauses: "x" }, "pauses: [null]": { pauses: [null] }, "pauses: [{}]": { pauses: [{}] }, "a pause to no day": { pauses: [{ from: "2027-02-01", to: "soon" }] },
    'settled: "x"': { settled: "x" }, "settled: []": { settled: [] }, "settled: null": { settled: null }, "settled with a number": { settled: { "2027-01-05": 5 } }, "settled on no day": { settled: { soon: "" } },
    "resettled with a text": { resettled: { "2027-01-05": "2" } }, "resettled: null": { resettled: null },
    "a start in the year 1000": { start: "1000-01-05" }, "no start": { start: undefined }, "a start that is no day": { start: "2027-02-30" }, "a start that is a number": { start: 20270105 },
    "end: 5": { end: 5 }, "end: null": { end: null },
    "every day": { every: "day" }, "no every": { every: undefined }, "every: toString": { every: "toString" },
    "a transfer": { type: "transfer" }, "no currency": { currency: undefined }, "no name": { name: undefined },
    "terms: []": { terms: [] }, "terms: null": { terms: null }, "terms: [null]": { terms: [null] }, "terms: [{}]": { terms: [{}] },
    "no amount": { terms: [{ ...term, amount: undefined }] }, "an amount that is no number": { terms: [{ ...term, amount: null }] }, "an amount as text": { terms: [{ ...term, amount: "649" }] },
    "a minus": { terms: [{ ...term, amount: -649 }] }, "nothing": { terms: [{ ...term, amount: 0.004 }] }, "prices in no order": { terms: [term, { ...term, from: "2027-04-05" }, { ...term, from: "2027-03-05" }] }, "no first day of an amount": { terms: [{ ...term, from: undefined }] },
    "no account": { terms: [{ ...term, accountId: undefined }] }, "no person": { terms: [{ ...term, personId: undefined }] }, "a split that is a text": { terms: [{ ...term, sharedWith: "p1" }] }, "a category that is a number": { terms: [{ ...term, categoryId: 5 }] },
    "the wrong id": { id: "app" }, "an id with nothing in it": { id: "recurring:" },
    editedAt: { editedAt: 5 }, author: { author: 5 },
  })) eq(read({ ...good, ...over }), "damaged", `${what}: damaged`);
}

section("[damaged rules] what the form lets through can always be read");
{
  const known = { accounts: [{ id: "Bank", name: "Bank", type: "bank" as const, currency: "INR", personId: "p1" }], people: [{ id: "p1", name: "Asha" }], categories: [], transactions: [] };
  const was = ruleOf("Netflix", 649, "2027-01-05");
  const term = was.terms[0]!;
  const passes = (over: Partial<RecurringRule>, before?: RecurringRule): boolean => isWholeRule(checkedRule({ ...was, ...over }, before, known, "2027-03-10"));
  const priced = { ...was, terms: [term, { ...term, from: "2027-02-05", amount: 699 }, { ...term, from: "2027-03-05", amount: 749 }] };
  eq(passes({ start: "2027-04-05", terms: priced.terms }, priced), true, "the first payment moved to after two new prices");
  eq(passes({ terms: [...priced.terms].reverse() }), true, "prices given in another order");
  eq(passes({ end: "2027-01-01" }, was), true, "stopped before it began");
  eq(passes({ pauses: [{ from: "2027-04-01" }, { from: "2027-02-01", to: "2027-02-28" }] }), true, "two pauses");
  // A backup with a number as the id of an account or a person is read as it is.
  const cant = "Netflix can't be saved like this. Check the day of the first payment, and try another account, person and category.";
  const odd = { ...known, accounts: [...known.accounts, { ...known.accounts[0]!, id: 5 as unknown as string }], people: [...known.people, { id: 7 as unknown as string, name: "Ravi" }] };
  const says = (over: Partial<RecurringRule>, today = "2027-03-10"): string => refusedBy(() => isWholeRule(checkedRule({ ...was, ...over }, undefined, odd, today)));
  eq(says({ terms: [{ ...term, accountId: 5 as unknown as string }] }), cant, "an account with a number as its id: refused, as the rule would be gone at the next start");
  eq(says({ terms: [{ ...term, personId: 7 as unknown as string }] }), cant, "a person with one");
  eq(says({ start: "1969-12-05", terms: [{ ...term, from: "1969-12-05" }] }, "1970-01-10"), cant, "a start before 1970, on a device with that date");
  eq(refusedBy(() => passes({ terms: [{ ...term, amount: 0.004 }] })), "Type the amount of one payment, above 0.", "nothing, to the cent: refused");
}

section("[damaged rules] one that is in the browser's storage all the same");
{
  const adapter = createMemoryStorage(SCHEMA);
  const book = new Book(await createPortfolioStore(adapter), "2027-03-10", adapter);
  await book.store.saveSettings({ displayCurrency: "INR" });
  await book.store.savePerson({ id: "p1", name: "Asha" });
  await book.store.saveAccount({ id: "Bank", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 100_000, openingBalanceDate: "2027-01-01" });
  await book.rule(ruleOf("Netflix", 649, "2027-01-05"));
  await book.rule(ruleOf("Gym", 500, "2027-01-08"));
  const bad = { ...book.state.recurring.find((r) => r.name === "Gym")!, pauses: {} } as unknown as RecurringRule;
  await adapter.collection<Entity>("recurring").put(bad as unknown as Entity);
  const again = new Book(await createPortfolioStore(adapter), "2027-03-10", adapter);
  await again.open("2027-04-10");
  eq(again.state.recurring.map((r) => r.name).join(), "Netflix", "the app opens, without that one");
  eq(`${again.state.transactions.length} ${again.balance()}`, "7 95904", "its payments stay, and the other one goes on: 100,000 - 4 x 649 - 3 x 500");
  eq((await copyOf(again)).data.recurring!.length, 1, "a backup leaves it out, as no device could read it");
  eq(dates(planRecurring([bad, ruleOf("Netflix", 649, "2027-04-05")], again.state.accounts, [], "2027-04-10").toAdd), "2027-04-05", "and so does the plan");
}
function dates(list: readonly { date: string }[]): string {
  return list.map((t) => t.date).join();
}
{
  // The app wasn't opened for three years: all of them are due.
  const b = await Book.on("2027-01-06");
  await b.rule(ruleOf("Milk", 10, "2027-01-04", { every: "week" }));
  await b.open("2030-01-07");
  eq(`${dueDates(b.state.recurring[0]!, "2030-01-07").length} ${b.state.transactions.length} ${b.balance()}`, "158 158 98420", "three years of weeks and a day, 1,099 days: 158 payments of 10");
}

const both = async (h: Household): Promise<void> => {
  for (let i = 0; i < 3; i++) for (const d of [h.phone, h.tablet]) {
    later();
    await h.syncs(d);
    await d.store.reconcileAutopay("2027-03-10");
  }
};
const on = (h: Household, d: Device): string => `${h.amounts(d)} | ${h.bank(d)}`;
const lunch = (h: Household) => h.expense("lunch", LUNCH, 100, "Lunch");

section("[after a restore] what the person picks in the merge is done");
{
  goTo("2027-03-10");
  const h = await Household.start();
  const before = await copyOf(h.tablet);
  await h.phone.store.saveRecurring(sampleRule());
  await both(h);
  await restores(h.tablet, before);
  eq(on(h, h.tablet), " | 10000", "(the tablet has a backup from before the rule)");
  await h.tablet.sync.syncNow();
  await h.phone.store.saveTransaction(lunch(h));
  const p = await h.preview(h.phone);
  eq(p.plan.deletions.map((d) => d.id.slice(NF.length)).sort().join(), ",:2027-01-10,:2027-02-10,:2027-03-10", "(the phone asks about the rule and its three payments)");
  const picked = Object.fromEntries(p.plan.deletions.map((d) => [conflictKey(d), d.id.endsWith("02-10") ? "delete" as const : "keep" as const]));
  await h.phone.sync.commitMerge(p, {}, picked);
  await h.phone.store.reconcileAutopay("2027-03-10");
  eq(`${on(h, h.phone)} ${JSON.stringify(h.rule(h.phone).settled)}`, '649 649 | 8602 {"2027-02-10":""}', '"Delete" for February: gone, and not added again. 10,000 - 2 x 649 - 100');
  await both(h);
  eq(`${on(h, h.phone)} / ${on(h, h.tablet)}`, "649 649 | 8602 / 649 649 | 8602", "on both");
}

section("[after a restore] a payment that a person had changed isn't brought back unasked");
{
  const start = async (backup: (h: Household) => Promise<void>, then: (h: Household) => Promise<void> = async () => undefined) => {
    goTo("2027-03-09");
    const h = await Household.start();
    await h.phone.store.saveRecurring({ ...sampleRule(), start: "2027-01-10", terms: [{ from: "2027-01-10", amount: 649, accountId: "BANK", personId: "p1" }] });
    await backup(h);
    const doc = await copyOf(h.phone);
    await then(h);
    goTo("2027-03-10");
    await h.phone.store.reconcileAutopay("2027-03-10");
    return { h, doc, march: h.txn(h.phone, `${NF}:2027-03-10`)! };
  };
  {
    const { h, doc, march } = await start(async () => undefined);
    await h.phone.store.saveTransaction({ ...march, amount: 700 }, march);
    await both(h);
    eq(on(h, h.tablet), "649 649 700 | 8002", "(the tablet has March at 700)");
    await restores(h.phone, doc);
    eq(on(h, h.phone), "649 649 649 | 8053", "the backup is from before March's: the rule has it due at 649");
    await h.phone.sync.syncNow();
    await h.tablet.store.saveTransaction(lunch(h));
    const p = await h.preview(h.tablet);
    eq(p.plan.conflicts.map((c) => `${c.collection}:${c.differences.map((f) => f.field).join()}:${c.suggestion}`).join(), "transactions:amount:theirs", "the tablet asks, and starts on the restored one (BUG-155)");
    await h.tablet.sync.commitMerge(p, {}, {});
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)}`, "649 649 649 | 7953 / 649 649 649 | 7953", "10,000 - 3 x 649 - 100 on both");
  }
  {
    // One that nobody changed: the pass adds it again, and it goes on with its rule.
    const { h, doc } = await start(async () => undefined);
    await both(h);
    await (await reviewRestore(h.phone.store, doc)).restore();
    eq(`${h.amounts(h.phone)} ${JSON.stringify(h.phone.store.getState().settings.deletions ?? [])}`, "649 649 []", "before the pass: March's isn't there yet, and isn't listed as deleted either");
    await restores(h.phone, doc);
    eq(`${on(h, h.phone)} ${h.phone.store.getState().transactions.filter(isUntouched).length}`, "649 649 649 | 8053 3", "nobody changed it: added again as the app's own");
    await h.tablet.store.saveTransaction(lunch(h));
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} ${h.differences()}`, "649 649 649 | 7953 / 649 649 649 | 7953 ", "and the two agree");
  }
  for (const edited of [true, false]) {
    // The backup has the rule stopped; it was started again since.
    const { h, doc, march } = await start((x) => x.phone.store.stopRecurring(NF, "2027-02-28"), async (x) => {
      await x.phone.store.saveRecurring({ ...x.rule(x.phone), end: undefined }, x.rule(x.phone));
    });
    if (edited) await h.phone.store.saveTransaction({ ...march, amount: 700 }, march);
    await both(h);
    await restores(h.phone, doc);
    eq(on(h, h.phone), "649 649 | 8702", "stopped in the backup: March's goes");
    await h.phone.sync.syncNow();
    await h.tablet.store.saveTransaction(lunch(h));
    const p = await h.preview(h.tablet);
    if (edited) eq(p.plan.deletions.map((d) => `${d.id.slice(NF.length)}:${d.suggestion}`).join(), ":2027-03-10:delete", "the tablet asks about March's");
    await h.tablet.sync.commitMerge(p, {}, {});
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)}`, "649 649 | 8602 / 649 649 | 8602", `${edited ? "edited" : "not edited"}: 10,000 - 2 x 649 - 100 on both`);
  }
  {
    // The restore put a stopped rule back, and it goes on again after that, on the other device.
    const { h, doc } = await start((x) => x.phone.store.stopRecurring(NF, "2027-02-28"), async (x) => {
      await x.phone.store.saveRecurring({ ...x.rule(x.phone), end: undefined }, x.rule(x.phone));
    });
    await both(h);
    await restores(h.phone, doc);
    await both(h);
    await h.tablet.store.saveTransaction(lunch(h));
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)}`, "649 649 | 8602 / 649 649 | 8602", "(stopped on both)");
    await h.tablet.store.saveRecurring({ ...h.rule(h.tablet), end: undefined }, h.rule(h.tablet));
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)}`, "649 649 649 | 7953 / 649 649 649 | 7953", "March's is added again: nobody had deleted it. 10,000 - 3 x 649 - 100");
  }
  {
    // Changed, and typed by hand as well by the time of the backup: the question comes back with the restore.
    const { h, doc, march } = await start((x) => x.phone.store.saveTransaction(x.expense("typed", LUNCH, 649, "TV")));
    eq(`${march}`, "undefined", "(asked, not added)");
    await h.phone.store.answerRecurring(NF, "2027-03-10", "add");
    const added = h.txn(h.phone, `${NF}:2027-03-10`)!;
    await h.phone.store.saveTransaction({ ...added, amount: 700 }, added);
    await restores(h.phone, doc);
    const s = h.phone.store.getState();
    eq(`${on(h, h.phone)} | ${planRecurring(s.recurring, s.accounts, s.transactions, "2027-03-10", s).asks.map((a) => a.due).join()}`, "649 649 | 8053 | 2027-03-10", "asked again, as at the time of the backup: 10,000 - 2 x 649 - 649");
  }
}

section("[after a restore] payments go on with their rule");
{
  goTo("2027-03-10");
  const h = await Household.start();
  const without = await copyOf(h.phone);
  await h.phone.store.saveRecurring(sampleRule());
  const withRule = await copyOf(h.phone);
  await restores(h.phone, without);
  await restores(h.phone, withRule);
  eq(`${on(h, h.phone)} ${h.phone.store.getState().transactions.filter(isUntouched).length}`, "649 649 649 | 8053 3", "the wrong backup first, then the right one: the three are the app's still");
  const r = h.rule(h.phone);
  await h.phone.store.saveRecurring({ ...r, terms: [{ ...r.terms[0]!, amount: 699 }] }, r);
  eq(on(h, h.phone), "699 699 699 | 7903", "a new price reaches them: 10,000 - 3 x 699");
  // One that the person had deleted, and gets back with a backup: that is their word, also on another device (BUG-155).
  const all = await copyOf(h.phone);
  await h.phone.store.deleteTransaction(`${NF}:2027-02-10`);
  await restores(h.phone, all);
  eq(`${on(h, h.phone)} ${isUntouched(h.txn(h.phone, `${NF}:2027-02-10`)!)}`, "699 699 699 | 7903 false", "one that was deleted by hand is back as the person's own");
}

section("[saved without a change] a payment stays the app's");
{
  const b = await Book.on("2027-01-06");
  await b.rule(ruleOf("Netflix", 649, "2027-01-05"));
  const is = b.state.transactions[0]!;
  const v = b.state.version;
  await b.store.saveTransaction({ ...is, sharedWith: undefined, categoryId: undefined }, is);
  eq(`${b.state.version - v} ${isUntouched(b.state.transactions[0]!)}`, "0 true", "nothing is written");
  await b.store.saveTransaction({ ...is, note: "Films" }, is);
  eq(`${b.state.version - v} ${isUntouched(b.state.transactions[0]!)}`, "1 false", "a new note is");
  await b.type(typedBy("typed", "2027-01-02", 5));
  const typed = b.state.transactions.find((t) => t.id === "typed")!;
  later();
  await b.store.saveTransaction({ ...typed }, typed);
  eq(b.state.version - v, 3, "(an entry of the person's own is written as ever)");
}

done();
