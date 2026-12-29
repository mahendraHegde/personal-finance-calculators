// A bank's or card's file that lacks a recurring payment the app has added, as after a price rise: the app has
// 649 and the file 699, and both would count. The review says so before the import, and how to put it right.
// Every expected figure is worked out by hand from the rows in the test. The day is always 10 March 2027.

import { mock } from "node:test";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { parseCsvTable } from "../src/lib/util/csv";
import { addDaysIso } from "../src/lib/util/date";
import { notInFile, type NotInFile } from "../src/features/portfolio/domain/import/not-in-file";
import { answeredPlan, NO_ANSWERS, reviewedPlan, type Covered, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { planTransactionImport, toCanonicalTxnRows, type TxnImportPlan } from "../src/features/portfolio/domain/import/transactions";
import { withDueRecurring } from "../src/features/portfolio/domain/recurring";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, RecurringRule, Transaction } from "../src/features/portfolio/model/types";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { notInFileText } from "../src/features/portfolio/ui/import-figures";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { ruleFrom, startChoices } from "../src/features/portfolio/ui/recurring-form";
import { done, eq, section } from "./_harness";

mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-03-10T10:00:00.000Z") });
const TODAY = "2027-03-10";
const account = (id: string, over: Partial<Account> = {}): Account => ({ id, name: id, type: "bank", currency: "INR", personId: "p1", openingBalance: 10_000, openingBalanceDate: "2027-01-01", ...over });
const ACCOUNTS = [account("Bank"), account("Ravi"), account("Card", { type: "creditcard" })];
const PEOPLE = [{ id: "p1", name: "Asha" }];
const rule = (over: Partial<RecurringRule> = {}, amount = 649, accountId = "Bank"): RecurringRule => ({
  id: "recurring:nf", name: "Netflix", type: "expense", currency: "INR", every: "month", start: "2027-01-05",
  terms: [{ from: "2027-01-05", amount, accountId, personId: "p1" }], ...over,
});
const typed = (id: string, date: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id, date, type: "expense", accountId: "Bank", personId: "p1", amount, currency: "INR", updatedAt: "2027-03-01T10:00:00.000Z", ...over,
});

/** The entries that the app has by `rules`, after `others` and with what `also` does to them. */
const entriesBy = (rules: RecurringRule[], others: Transaction[] = []): Transaction[] =>
  withDueRecurring(rules, ACCOUNTS, others, TODAY, "2027-03-05T08:00:00.000Z")?.transactions ?? others;
/** The plan for a file. A minus is money out. */
const planOn = (transactions: Transaction[], csv: string, accountId = "Bank"): TxnImportPlan => {
  const { rows, skipped } = toCanonicalTxnRows(parseCsvTable(`Date,Note,Amount,Account\n${csv}`), { date: "Date", amount: "Amount", note: "Note", account: "Account" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
  return planTransactionImport(rows, { defaultAccountId: accountId, defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank", accounts: ACCOUNTS, people: PEOPLE, categories: [], transactions, parseSkipped: skipped });
};
const say = (over: Partial<ReviewState> = {}): ReviewState => ({ ...NO_ANSWERS, count: "yes", ...over });
const group = <T extends string>(answer: T, ...except: number[]): { answer: T; except: ReadonlySet<number> } => ({ answer, except: new Set(except) });
const look = (rules: RecurringRule[], transactions: Transaction[], plan: TxnImportPlan, r = say(), covered: Covered = new Map()): NotInFile[] =>
  notInFile(plan, r, reviewedPlan(plan, r, covered), { transactions, recurring: rules }, TODAY);
/** Each as "name amount day", what the file has instead, and whether it is here. */
const said = (list: NotInFile[]): string =>
  list.map((m) => `${m.name} ${m.entry.amount} ${m.entry.date.slice(5)}${m.row ? ` / ${m.row.note} ${m.row.amount} ${m.row.date.slice(5)}` : ""}${m.here ? " here" : ""}`).join(", ");

const FEBRUARY = "01/02/2027,SALARY,30000,\n06/02/2027,NETFLIX.COM,-699,\n20/02/2027,SHOP,-500,\n";

section("[not in the file] a price rise: the app has 649, the bank 699");
{
  const rules = [rule()];
  const has = entriesBy(rules);
  eq(has.map((t) => `${t.amount} ${t.date}`).join(), "649 2027-01-05,649 2027-02-05,649 2027-03-05", "(the app added three)");
  const plan = planOn(has, FEBRUARY);
  eq(`${plan.transactions.length} new, ${plan.same.length} the same`, "3 new, 0 the same", "(nothing else would tell: the file's row is a new one)");
  eq(said(look(rules, has, plan)), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "February's is named, with the row that has its name. January and March are not in the days of this file");
}

/** A store with the bank and Netflix, and what the review of February's file says there. */
async function withNetflix() {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ displayCurrency: "INR" });
  await store.savePerson(PEOPLE[0]!);
  await store.saveAccount(ACCOUNTS[0]!);
  await store.saveRecurring(rule());
  const now = (): string => said(look(store.getState().recurring, store.getState().transactions, planOn(store.getState().transactions, FEBRUARY), say({ same: group("same") })));
  const bring = async (): Promise<string | undefined> => {
    const plan = answeredPlan(planOn(store.getState().transactions, FEBRUARY), say({ same: group("same") }));
    return (await store.applyTransactionImport(plan!, { label: "february.csv" })).batch?.id;
  };
  /** The price from a day on, by the form of the rule. */
  const price = async (from: string, amount: number): Promise<void> => {
    const { accounts, recurring, transactions } = store.getState();
    const is = recurring[0]!;
    eq(startChoices(is, transactions, TODAY).includes(from), true, `(the form offers ${from})`);
    const draft = { type: is.type, name: is.name, amount: String(amount), every: is.every, start: is.start, end: is.end ?? "", accountId: "Bank", personId: "p1", members: [], from, typed: ["amount" as const] };
    const now = ruleFrom(draft, { id: is.id, accounts, was: is, recorded: true, today: TODAY });
    await store.saveRecurring(now!, is);
  };
  const february = (): string =>
    store.getState().transactions.filter((t) => t.date.startsWith("2027-02-0") && t.type === "expense").map((t) => `${t.amount} ${t.date} ${t.importedAs?.length ?? 0}`).join();
  return { store, now, bring, price, february, bank: (): number => figuresOf(store.getState(), TODAY).balances.get("Bank") ?? 0 };
}

section("[not in the file] the way out: the new price from that payment on, and the file once more");
{
  const { store, now, bring, price, february, bank } = await withNetflix();
  eq(`${bank()} ${now()}`, "8053 Netflix 649 02-05 / NETFLIX.COM 699 02-06", "10,000 - 3 x 649, and February's is on the list");
  await price("2027-02-05", 699);
  eq(store.getState().transactions.map((t) => t.amount).sort().join(), "649,699,699", "the new price from February on");
  eq(now(), "", "the file has February's now: nothing to say");
  await bring();
  eq(bank(), 37_453, "10,000 - 649 - 699 - 699 + 30,000 - 500");
  eq(february(), "699 2027-02-05 1", "one entry of 699 for February, and it has the bank's row");
  eq(now(), "", "read a third time: still nothing");
}
{
  const { store, now, bring, price, february, bank } = await withNetflix();
  await store.stopRecurring("recurring:nf", TODAY);
  eq(now(), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "a rule that was stopped since");
  await price("2027-02-05", 699);
  await bring();
  eq(`${bank()} ${february()}`, "37453 699 2027-02-05 1", "the same way out");
}

section("[not in the file] brought in all the same: the money is there twice, and the review says so the next time");
{
  const { store, now, bring, price, february, bank } = await withNetflix();
  await bring();
  eq(bank(), 36_854, "8,053 + 30,000 - 699 - 500: 649 too little");
  eq(now(), "Netflix 649 02-05 / NETFLIX.COM 699 02-06 here", "the bank's row is here by now, beside the one of the app");
  await store.deleteTransaction("recurring:nf:2027-02-05");
  await price("2027-03-05", 699);
  eq(`${bank()} ${february()}`, "37453 699 2027-02-06 0", "without the app's own, and with the new price from March on: 10,000 - 649 - 699 - 699 + 30,000 - 500");
  eq(now(), "", "nothing to say then");
}

section("[not in the file] what the person answers counts");
{
  const rules = [rule()];
  const has = entriesBy(rules);
  const plan = planOn(has, "01/02/2027,SALARY,30000,\n06/02/2027,NETFLIX.COM,-649,\n20/02/2027,SHOP,-500,\n");
  eq(plan.same.length, 1, "(the row looks like February's payment, and is asked about)");
  const answered = (over: Partial<ReviewState>): string => said(look(rules, has, plan, say(over)));
  eq(answered({}), "", "not answered yet: the question is enough");
  eq(answered({ same: group("same") }), "", "the same one");
  // The row of the same amount isn't the reason: the person has just said that it is another payment.
  eq(answered({ same: group("different") }), "Netflix 649 02-05", "another payment: then the file doesn't have it");
  eq(answered({ same: group("same", 2) }), "Netflix 649 02-05", "the same, but for this one");
  eq(answered({ same: group("different"), known: new Set([2]) }), "", "different, but for this one");
  eq(answered({ same: group("different"), leaveOut: new Set([2]) }), "", "its row is unticked: nothing of it comes in");
}
{
  // Two accounts in one file. The rent is paid to Ravi: out of one and into the other.
  const rules = [rule({ id: "recurring:rent", name: "Rent" }, 25_000)];
  const has = entriesBy(rules);
  const plan = planOn(has, "01/02/2027,SHOP,-500,Bank\n05/02/2027,FROM ASHA,25000,Ravi\n20/02/2027,SHOP,-70,Bank\n");
  eq(plan.pairs.map((p) => `${p.row.note} ${p.other.note} ${p.stored}`).join(), "FROM ASHA Rent true", "(asked about as a transfer)");
  const answered = (over: Partial<ReviewState>): string => said(look(rules, has, plan, say(over)));
  eq(answered({}), "", "not answered yet");
  eq(answered({ pairs: group("transfer") }), "", "a transfer: the entry is the other side of the file's row");
  eq(answered({ pairs: group("separate") }), "Rent 25000 02-05", "two entries: the bank's rows lack the rent");
  eq(answered({ pairs: group("transfer", 2) }), "Rent 25000 02-05", "a transfer, but for this one");
  eq(answered({ pairs: group("transfer"), leaveOut: new Set([2]) }), "Rent 25000 02-05", "Ravi's row is unticked: it isn't made one");
  const ravis = planOn(has, "01/02/2027,SHOP,-500,Ravi\n20/02/2027,SHOP,-70,Ravi\n");
  eq(said(look(rules, has, ravis)), "", "a file of another account says nothing about it");
}
{
  // Money that the file itself moves to another account isn't the payment, whichever row comes first.
  const has = entriesBy([rule()]);
  for (const [a, b] of [["Bank", "Ravi"], ["Ravi", "Bank"]]) {
    const plan = planOn(has, `01/02/2027,SHOP,-500,Bank\n06/02/2027,NETFLIX SHARE,${a === "Bank" ? "-" : ""}700,${a}\n06/02/2027,NETFLIX SHARE,${b === "Bank" ? "-" : ""}700,${b}\n20/02/2027,SHOP,-70,Bank\n`);
    eq(plan.pairs.length, 1, `(${a} first: asked about as a transfer)`);
    eq(`${said(look([rule()], has, plan, say({ pairs: group("transfer") })))}|${said(look([rule()], has, plan, say({ pairs: group("separate") })))}`, "Netflix 649 02-05|Netflix 649 02-05 / NETFLIX SHARE 700 02-06", "a transfer isn't pointed at, and one of two entries is");
  }
}
{
  // The same for money that comes in.
  const rules = [rule({ id: "recurring:job", name: "Salary", type: "income", start: "2027-01-05" }, 30_000)];
  const has = entriesBy(rules);
  const plan = planOn(has, "01/02/2027,SHOP,-500,Bank\n06/02/2027,SALARY OF ASHA,-700,Ravi\n06/02/2027,SALARY OF ASHA,700,Bank\n20/02/2027,SHOP,-70,Bank\n");
  eq(`${said(look(rules, has, plan, say({ pairs: group("transfer") })))}|${said(look(rules, has, plan, say({ pairs: group("separate") })))}`, "Salary 30000 02-05|Salary 30000 02-05 / SALARY OF ASHA 700 02-06", "money that comes in from another account of one's");
}
{
  // Auto-pay records the same payment, and the person takes the entry out.
  const rules = [rule()];
  const has = entriesBy(rules);
  const plan = planOn(has, "01/02/2027,SALARY,30000,\n20/02/2027,SHOP,-500,\n");
  const covered: Covered = new Map([[has.find((t) => t.date === "2027-02-05")!, "autopay:Card:2027-02-05"]]);
  eq(`${said(look(rules, has, plan, say({ covered: "keep" }), covered))}|${said(look(rules, has, plan, say({ covered: "out" }), covered))}`, "Netflix 649 02-05|", "an entry that this import takes out isn't there to count twice");
}

section("[not in the file] which days a file speaks for");
{
  const rules = [rule()];
  const has = entriesBy(rules);
  const days = (first: string, last: string, more = ""): string => said(look(rules, has, planOn(has, `${first}/02/2027,SHOP,-500,\n${more}${last}/02/2027,TEA,-20,\n`)));
  eq(days("01", "09"), "Netflix 649 02-05", "due on the 5th, and the file goes on to the 9th: four days for the bank to book it");
  eq(days("01", "08"), "", "to the 8th: it may still come");
  eq(days("05", "20"), "Netflix 649 02-05", "from the day itself on");
  eq(days("06", "20"), "", "from the day after: an earlier file may have it");
  // With a row of that name nothing has to be waited for.
  eq(days("01", "06", "06/02/2027,NETFLIX.COM,-699,\n"), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "the file ends on the day of a row with its name");
  eq(days("01", "04", "04/02/2027,NETFLIX.COM,-699,\n"), "Netflix 649 02-05 / NETFLIX.COM 699 02-04", "…on the day before it is due");
  eq(said(look(rules, has, planOn(has, ""))), "", "a file without rows");
  eq(days("07", "20", "09/02/2027,NETFLIX.COM,-699,\n"), "Netflix 649 02-05 / NETFLIX.COM 699 02-09", "…or starts after the due day and has one");
}

section("[not in the file] a first file over three months");
{
  const rules = [rule()];
  const has = entriesBy(rules);
  const months = "03/01/2027,SHOP,-10,\n06/01/2027,NETFLIX.COM,-649,\n06/02/2027,NETFLIX.COM,-699,\n06/03/2027,NETFLIX.COM,-699,\n09/03/2027,TEA,-20,\n";
  const plan = planOn(has, months);
  eq(said(look(rules, has, plan, say({ same: group("same") }))), "Netflix 649 02-05 / NETFLIX.COM 699 02-06, Netflix 649 03-05 / NETFLIX.COM 699 03-06", "January's is there. The other two each have their own row, in the order of the days");
  // One the file has under another name comes after those with a row to point at.
  const two = [...rules, rule({ id: "recurring:gym", name: "Gym", start: "2027-01-08", terms: [{ from: "2027-01-08", amount: 500, accountId: "Bank", personId: "p1" }] })];
  const both = entriesBy(two).reverse(); // in any order
  eq(said(look(two, both, planOn(both, months), say({ same: group("same") }))), "Netflix 649 02-05 / NETFLIX.COM 699 02-06, Netflix 649 03-05 / NETFLIX.COM 699 03-06, Gym 500 01-08, Gym 500 02-08", "the gym's of 8 March is less than four days before the end");
}
{
  // Every week, and from the third week on dearer: no row stands for two payments.
  const rules = [rule({ name: "Milk", every: "week", start: "2027-02-01", terms: [{ from: "2027-02-01", amount: 50, accountId: "Bank", personId: "p1" }], end: "2027-02-22" })];
  const has = entriesBy(rules);
  const plan = planOn(has, "01/02/2027,MILK CO,-50,\n08/02/2027,MILK CO,-50,\n15/02/2027,MILK CO,-60,\n26/02/2027,SHOP,-5,\n");
  eq(said(look(rules, has, plan, say({ same: group("same") }))), "Milk 50 02-15 / MILK CO 60 02-15, Milk 50 02-22", "the 15th has the dearer row, and the 22nd none");
  // One row that two of them are near to.
  const one = (day: string): string => said(look(rules, has.slice(1, 3), planOn(has.slice(1, 3), `01/02/2027,SHOP,-5,\n${day}/02/2027,MILK CO,-60,\n26/02/2027,SHOP,-5,\n`)));
  eq(one("11"), "Milk 50 02-08 / MILK CO 60 02-11, Milk 50 02-15", "three days from the 8th and four from the 15th");
  eq(one("12"), "Milk 50 02-15 / MILK CO 60 02-12, Milk 50 02-08", "and the other way round");
}

section("[not in the file] paused and stopped");
{
  const has = entriesBy([rule()]);
  const plan = planOn(has, FEBRUARY);
  const whole = planOn(has, "02/01/2027,SHOP,-10,\n20/02/2027,SHOP,-500,\n");
  const stopped = [rule({ end: "2027-01-31" })];
  eq(said(look(stopped, has, plan)), "", "stopped before February: the app asks about that one under Transactions already");
  eq(said(look(stopped, has, whole)), "Netflix 649 01-05", "…and January's, from before, counts like any other");
  eq(said(look([rule({ pauses: [{ from: "2027-02-01", to: "2027-02-28" }] })], has, whole)), "Netflix 649 01-05", "the same in a pause");
  eq(said(look([rule({ pauses: [{ from: "2027-03-01" }] })], has, plan)), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "paused since: February's was due");
  // Kept, or changed by hand: it goes by itself from then on, whatever the rule says.
  const kept = has.map((t) => (t.date === "2027-02-05" ? { ...t, updatedAt: "2027-03-06T10:00:00.000Z", author: "me" } : t));
  eq(said(look(stopped, kept, plan)), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "one that the person kept is their");
  eq(said(look([], has, plan)), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "a rule that is gone: by the note of the entry");
}

section("[not in the file] a card's file, income, and entries of the person's");
{
  const rules = [rule({}, 649, "Card"), rule({ id: "recurring:job", name: "Salary", type: "income", start: "2027-01-01", terms: [{ from: "2027-01-01", amount: 30_000, accountId: "Bank", personId: "p1" }] })];
  const has = entriesBy(rules);
  eq(said(look(rules, has, planOn(has, "01/02/2027,SHOP,-500,\n07/02/2027,NETFLIX,-699,\n20/02/2027,SHOP,-500,\n", "Card"))), "Netflix 649 02-05 / NETFLIX 699 02-07", "a card's file, for what is paid with the card");
  eq(said(look(rules, has, planOn(has, "01/02/2027,SHOP,-500,\n03/02/2027,ACME SALARY FEB,32000,\n20/02/2027,SHOP,-500,\n"))), "Salary 30000 02-01 / ACME SALARY FEB 32000 02-03", "a rise in the bank's file, and nothing about the card there");
  eq(said(look(rules, has, planOn(has, "01/02/2027,SHOP,-500,\n03/02/2027,SALARY REVERSED,-32000,\n20/02/2027,SHOP,-500,\n"))), "Salary 30000 02-01", "money that goes the other way isn't it");
}
{
  // Typed by hand, and said to be February's payment.
  const mine = typed("t1", "2027-02-04", 649, { note: "Netflix by card" });
  const rules = [rule({ settled: { "2027-02-05": "t1" } })];
  const has = entriesBy(rules, [mine]);
  eq(has.map((t) => t.id).join(), "t1,recurring:nf:2027-01-05,recurring:nf:2027-03-05", "(it stands for February's)");
  const file = (amount: number): TxnImportPlan => planOn(has, `01/02/2027,SHOP,-500,\n06/02/2027,NETFLIX.COM,-${amount},\n20/02/2027,SHOP,-70,\n`);
  eq(`${said(look(rules, has, file(649)))}|${said(look(rules, has, file(649), say({ same: group("same") })))}`, "|", "the file has it: not listed");
  eq(said(look(rules, has, file(699))), "Netflix 649 02-04 / NETFLIX.COM 699 02-06", "with another amount in the file it would count twice as well");
  eq(said(look([rule()], [mine], file(699))), "", "one that is typed by hand and nothing else is no recurring payment");
  const wide = say({ same: group("same"), leaveOut: new Set([2]) });
  eq(said(look(rules, has, file(699), wide)), "", "and not once its row is unticked: then only one of them is there");
  const fromFile = { ...mine, id: "imptxn:Bank:2027-02-04|649|expense|x#0" };
  const linked = [rule({ settled: { "2027-02-05": fromFile.id } })];
  eq(said(look(linked, entriesBy(linked, [fromFile]), planOn(entriesBy(linked, [fromFile]), FEBRUARY))), "", "one from an earlier file is confirmed");
}
{
  const rules = [rule()];
  const has = entriesBy(rules).map((t) => (t.date === "2027-02-05" ? { ...t, importedAs: ["imptxn:Bank:2027-02-06|649|expense|netflix#0"] } : t));
  eq(said(look(rules, has, planOn(has, "01/02/2027,SHOP,-500,\n20/02/2027,SHOP,-70,\n"))), "", "so is the app's own with a row of one");
}

{
  // The bank's row was deleted here before, for the app's own: it doesn't come in, so nothing counts twice.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveSettings({ displayCurrency: "INR" });
  await store.savePerson(PEOPLE[0]!);
  await store.saveAccount(ACCOUNTS[0]!);
  const plan = answeredPlan(planOn([], FEBRUARY), say())!;
  await store.applyTransactionImport(plan, { label: "february.csv" });
  const row = store.getState().transactions.find((t) => t.note === "NETFLIX.COM")!;
  await store.deleteTransaction(row.id);
  await store.saveRecurring(rule());
  const { transactions, recurring, settings } = store.getState();
  const { rows, skipped } = toCanonicalTxnRows(parseCsvTable(`Date,Note,Amount,Account\n${FEBRUARY}`), { date: "Date", amount: "Amount", note: "Note", account: "Account" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
  const again = planTransactionImport(rows, { defaultAccountId: "Bank", defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank", accounts: ACCOUNTS, people: PEOPLE, categories: [], transactions, parseSkipped: skipped, deletions: settings.deletions });
  eq(again.leftOut.filter((l) => !l.stored).length, 1, "(the file's row was deleted here)");
  eq(said(look(recurring, transactions, again)), "", "it stays out");
  eq(said(look(recurring, transactions, again, say({ bring: new Set([2]) }))), "Netflix 649 02-05 / NETFLIX.COM 699 02-06", "ticked to come in after all: then both would count");
  const dearer = recurring.map((r) => ({ ...r, terms: r.terms.map((t) => ({ ...t, amount: 699 })) }));
  const priced = transactions.map((t) => (t.id.startsWith("recurring:") ? { ...t, amount: 699 } : t));
  eq(said(look(dearer, priced, { ...again })), "", "of the same amount: the file has it");
}

section("[not in the file] the row it points at");
{
  const has = entriesBy([rule()]);
  const named = (name: string, ...rows: string[]): string => {
    const [entry] = look([rule({ name })], has, planOn(has, ["01/02/2027,SHOP,-500,", ...rows, "20/02/2027,SHOP,-70,", ""].join("\n")));
    return entry?.row ? `${entry.row.note} ${entry.row.amount}` : "none";
  };
  eq(named("Netflix", "06/02/2027,Upi/netflix-com/8831,-699,"), "Upi/netflix-com/8831 699", "the name is somewhere in the row's, in other letters");
  eq(named("Netflix Family Plan", "06/02/2027,NETFLIX,-699,"), "NETFLIX 699", "or the other way round");
  eq(named("TV licence", "06/02/2027,TV,-699,"), "none", "two letters are in too many names");
  eq(named("Netflix", "06/02/2027,,-699,"), "none", "a row without a name");
  eq(named("Netflix", "09/02/2027,NETFLIX A,-699,", "10/02/2027,NETFLIX B,-701,"), "NETFLIX A 699", "four days off, and not five");
  eq(named("Netflix", "10/02/2027,NETFLIX B,-701,"), "none", "five days off");
  eq(named("Netflix", "08/02/2027,NETFLIX A,-699,", "04/02/2027,NETFLIX B,-701,"), "NETFLIX B 701", "the nearest day");
  const both = planOn(has, "01/02/2027,SHOP,-500,\n06/02/2027,NETFLIX A,-699,\n08/02/2027,NETFLIX B,-701,\n20/02/2027,SHOP,-70,\n");
  eq(said(look([rule()], has, both, say({ leaveOut: new Set([2]) }))), "Netflix 649 02-05 / NETFLIX B 701 02-08", "one that comes in, before a nearer one that is unticked");
  const moved = has.map((t) => (t.date === "2027-02-05" ? { ...t, type: "transfer" as const, transferToAccountId: "Ravi", updatedAt: "2027-03-06T10:00:00.000Z", author: "me" } : t));
  eq(said(look([rule()], moved, both)), "Netflix 649 02-05 / NETFLIX A 699 02-06", "an entry that was made a transfer is still money out");
  // Stored the other way round by an earlier import: it is here, whatever is done about that.
  const file = "01/02/2027,SHOP,-500,\n06/02/2027,NETFLIX.COM,-699,\n20/02/2027,SHOP,-70,\n";
  const wrong = [...has, ...planOn(has, file).transactions.map((t) => (t.note === "NETFLIX.COM" ? { ...t, id: t.id.replace("|expense|", "|income|"), type: "income" as const } : t))];
  eq(planOn(wrong, file).turnedRows.length, 1, "(the file says that it went out)");
  eq(said(look([rule()], wrong, planOn(wrong, file))), "Netflix 649 02-05 / NETFLIX.COM 699 02-06 here", "a row that is stored the other way round");
  // A row that is another entry already isn't this payment.
  const other = [...has, typed("t9", "2027-02-06", 99, { note: "Netflix gift" })];
  const plan = planOn(other, "01/02/2027,SHOP,-500,\n06/02/2027,NETFLIX GIFT,-99,\n20/02/2027,SHOP,-70,\n");
  eq(`${said(look([rule()], other, plan, say({ same: group("same") })))}|${said(look([rule()], other, plan, say({ same: group("different") })))}`, "Netflix 649 02-05|Netflix 649 02-05 / NETFLIX GIFT 99 02-06", "a row that is another entry, and one that isn't");
  const [gift] = plan.transactions.filter((t) => t.note === "NETFLIX GIFT");
  const marked = other.map((t) => (t.id === "t9" ? { ...t, importedAs: [gift!.id] } : t));
  const again = planOn(marked, "01/02/2027,SHOP,-500,\n06/02/2027,NETFLIX GIFT,-99,\n20/02/2027,SHOP,-70,\n");
  eq(said(look([rule()], marked, again)), "Netflix 649 02-05", "the same in the next file: the row was said to be the gift");
  // An entry of an earlier file that the person said is a payment of another rule.
  const rules = [rule(), rule({ id: "recurring:extra", name: "Extra", start: "2027-02-06", terms: [{ from: "2027-02-06", amount: 99, accountId: "Bank", personId: "p1" }], settled: { "2027-02-06": gift!.id } })];
  const linked = [...entriesBy(rules, [gift!])];
  eq(said(look(rules, linked, planOn(linked, "01/02/2027,SHOP,-500,\n06/02/2027,NETFLIX GIFT,-99,\n20/02/2027,SHOP,-70,\n"))), "Netflix 649 02-05", "nor is one that is a payment of another rule");
}

section("[not in the file] what the review says");
{
  const rules = [rule()];
  const has = entriesBy(rules);
  const words = (list: NotInFile[]): string => notInFileText(list).map((g) => [g.title, ...g.lines, g.advice].join(" | ")).join(" || ");
  const PRICE = " If that is the new price, change it under Recurring too.";
  const ONE = "Not in this file: Netflix, \u20B9649 on Feb 5, 2027 | The file has NETFLIX.COM, \u20B9699 on Feb 6, 2027. | If the two are one payment, both would count. Change your entry to \u20B9699 under Transactions first, then read the file again.";
  const HERE = "Maybe here twice: Netflix, \u20B9649 on Feb 5, 2027 | The file has NETFLIX.COM, \u20B9699 on Feb 6, 2027, which is here as an entry of its own. | Both count now. If they are one payment, delete the recurring one under Transactions.";
  const [nf] = look(rules, has, planOn(has, FEBRUARY)) as [NotInFile];
  eq(words([nf]), ONE + PRICE, "one of them");
  eq(words([{ ...nf, ahead: false }]), ONE, "the rule has another amount after it already, or no payment");
  const gym = { ...nf, name: "Gym", row: undefined };
  const TWO = "Not in this file: 2 recurring payments | Netflix, \u20B9649 on Feb 5, 2027. The file has NETFLIX.COM, \u20B9699 on Feb 6, 2027. | Gym, \u20B9649 on Feb 5, 2027. | If the bank has one of them with another amount, both would count. Change that entry to the bank's amount under Transactions first, then read the file again.";
  eq(words([nf, gym]), TWO + PRICE, "two: a line each");
  eq(words([{ ...nf, ahead: false }, gym]), TWO + PRICE, "one of the two may need the new price as well");
  eq(words([{ ...gym, ahead: false }]), "Not in this file: Gym, \u20B9649 on Feb 5, 2027 | If the bank has it with another amount, both would count. Change your entry to that amount under Transactions first, then read the file again.", "without a row to point at");
  eq(words([{ ...nf, here: true }]), HERE + PRICE, "the bank's row came in with an earlier import");
  const equal: NotInFile = { ...nf, entry: { ...nf.entry, amount: 699 }, here: true };
  eq(words([equal]), "Maybe here twice: Netflix, \u20B9699 on Feb 5, 2027 | The file has NETFLIX.COM, \u20B9699 on Feb 6, 2027, which is here as an entry of its own. | Both count now. If they are one payment, delete one of them under Transactions.", "of the same amount: no new price");
  eq(notInFileText([equal, { ...nf, here: true }])[0]!.advice, `Both count now. If they are one payment, delete the recurring one under Transactions.${PRICE}`, "one of each");
  eq(notInFileText([gym, nf, { ...nf, here: true }]).map((b) => b.title).join(), "Maybe here twice: Netflix, \u20B9649 on Feb 5, 2027,Not in this file: 2 recurring payments", "a box for each thing to do, and first what counts twice already");
  eq(words([]), "", "nothing to say");
}

section("[not in the file] long lists");
{
  const rules = Array.from({ length: 40 }, (_, i) => rule({ id: `recurring:r${i}`, name: `Payment ${i}` }, 100 + i));
  const many = Array.from({ length: 200_000 }, (_, i) => typed(`t${i}`, addDaysIso("2020-01-01", i % 2_600), (i % 900) + 1));
  const has = entriesBy(rules, many);
  const plan = planOn(has, Array.from({ length: 2_000 }, (_, i) => `${String((i % 28) + 1).padStart(2, "0")}/02/2027,PAYMENT ${i % 60} X,-${2_000 + i},`).join("\n"));
  const r = say();
  const reviewed = reviewedPlan(plan, r);
  let best = Infinity;
  let n = 0;
  for (let i = 0; i < 5; i++) {
    const from = performance.now();
    n = notInFile(plan, r, reviewed, { transactions: has, recurring: rules }, TODAY).length;
    best = Math.min(best, performance.now() - from);
  }
  eq(`${n} ${best < 1000}`, "40 true", `40 payments against 200,000 entries and 2,000 rows: ${best.toFixed(0)} ms`);
}

done();
