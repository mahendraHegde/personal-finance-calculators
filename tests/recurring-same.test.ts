// Is an entry the payment of a rule? The app asks when it may be, before it adds one, and also when both are there:
// the rule's own from one device, and the bank's row or a typed one from another. One payment, or a question.
// Figures by hand: 100,000 in the bank (10,000 on the two devices), Netflix is 649 a month.

import { account, Book, goTo, group, later, ruleOf, typedBy, type Row } from "./_book";
import { Household } from "./_recurring"; // after _book: its days follow the clock that one sets
import { hasName } from "../src/features/portfolio/domain/names";
import { autopayId } from "../src/features/portfolio/domain/autopay";
import { editedFields, planRecurring, saidNoOther } from "../src/features/portfolio/domain/recurring";
import { addedAgain, showValue } from "../src/features/portfolio/ui/merge-labels";
import type { RecurringRule, Transaction } from "../src/features/portfolio/model/types";
import { editTime, updatedAt, writtenByApp } from "../src/lib/sync/merge";
import { addDaysIso } from "../src/lib/util/date";
import type { Device } from "./_fake-google";
import { mock } from "node:test";
import { done, eq, section } from "./_harness";

const refused = async (f: () => Promise<unknown>): Promise<string> => f().then(() => "(not refused)", (e: Error) => e.message);

section("[the same payment] a name in a bank's words");
for (const [name, note, is] of [
  ["Netflix", "NETFLIX.COM", true],
  ["Netflix", "UPI-NETFLIX-8841@okbank", true],
  ["Netflix", "netflix", true],
  ["Netflix Family", "NETFLIX.COM", false],
  ["Car loan", "EMI CAR LOAN 0042", true],
  ["Car loan", "LOAN FOR A CAR", false],
  ["Rent", "CURRENT ACCOUNT FEE", false],
  ["Rent", "RENT MARCH", true],
  ["Ola", "CHOCOLATE", false],
  ["Ola", "OLA MONEY", true],
  ["Salary", "SALARY0327", true],
  ["Disney+", "DISNEY PLUS", true],
  ["दूध", "UPI दूध 40", true],
  ["दू", "UPI दूध 40", false],
  ["5G", "JIO 5G", false], // too short to say anything
  ["", "ANYTHING", false],
  ["...", "...", false],
] as [string, string, boolean][]) eq(hasName(note, name), is, `"${name}" ${is ? "is" : "isn't"} in "${note}"`);
eq(hasName(undefined, "Netflix"), false, "no words, no name");

const NF = (amount = 649, start = "2027-01-05"): RecurringRule => ruleOf("Netflix", amount, start);
const OWN = "recurring:netflix:2027-01-05";
/** The 6th of January, and the payment of the 5th is on record. */
const withPayment = async (): Promise<Book> => {
  const b = await Book.on("2027-01-06");
  await b.rule(NF());
  return b;
};

section("[the same payment] typed by hand after the app had added it");
{
  const b = await withPayment();
  await b.type(typedBy("typed", "2027-01-05", 649, { note: "TV" }));
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "01-05 Netflix 649, 01-05 TV 649 | 98702 | stray Netflix 2027-01-05 alike", "both are there, and it is asked");
  eq(b.recurring().strays[0]!.other?.id, "typed", "…about that one");
  const v = b.state.version;
  await b.store.answerRecurringStray(OWN, "delete", "typed");
  eq(b.state.version, v + 1, "yes, the same: one write");
  await b.look();
  eq(`${b.entries()} | ${b.balance()} | ${b.settled()} | ${b.asks()}`, '01-05 TV 649 | 99351 | {"2027-01-05":"typed"} | ', "the typed one is the payment");
  await b.store.deleteTransaction("typed");
  await b.look();
  eq(`${b.entries()} | ${b.settled()}`, ' | {"2027-01-05":""}', "deleted: so is the payment");
}
{
  const b = await withPayment();
  await b.type(typedBy("typed", "2027-01-05", 649, { note: "TV" }));
  await b.store.answerRecurringStray(OWN, "keep", "typed");
  await b.look();
  eq(`${b.entries()} | ${b.balance()} | ${b.settled()} | ${b.asks()}`, `01-05 Netflix 649, 01-05 TV 649 | 98702 | {"2027-01-05":"${OWN}"} | `, "no, another one: both stay, and nothing is asked again");
  await b.price("recurring:netflix", 699, "2027-01-05");
  eq(b.entries(), "01-05 Netflix 699, 01-05 TV 649", "the kept one still follows a new price");
  await b.store.deleteTransaction(OWN);
  await b.look();
  eq(`${b.entries()} | ${b.settled()} | ${b.asks()}`, '01-05 TV 649 | {"2027-01-05":""} | ', "deleted later: that holds");
}
{
  // Answered on a screen that is behind.
  const b = await withPayment();
  await b.type(typedBy("typed", "2027-01-05", 649));
  await b.store.saveTransaction({ ...b.state.transactions.find((t) => t.id === "typed")!, amount: 80 });
  eq(await refused(() => b.store.answerRecurringStray(OWN, "delete", "typed")), "That entry was changed or deleted meanwhile, so nothing was changed.", "the other one is something else by now");
  await b.store.deleteTransaction("typed");
  eq(await refused(() => b.store.answerRecurringStray(OWN, "delete", "typed")), "That entry was changed or deleted meanwhile, so nothing was changed.", "…or gone");
  await b.type(typedBy("another", "2027-01-05", 649));
  eq(await refused(() => b.store.answerRecurringStray(OWN, "delete", "typed")), "That entry was changed or deleted meanwhile, so nothing was changed.", "…or the question would be about a third one");
  eq(`${b.entries()} | ${b.settled()}`, "01-05 another 649, 01-05 Netflix 649 | {}", "and nothing was changed");
}
{
  const b = await Book.on("2027-01-06");
  await b.type(typedBy("typed", "2027-01-04", 649));
  await b.rule(NF());
  eq(`${b.entries()} | ${b.asks()}`, "01-04 typed 649 | ask Netflix 2027-01-05", "typed before: asked before it is added, as always");
  await b.store.answerRecurring("recurring:netflix", "2027-01-05", "add");
  await b.look();
  eq(`${b.entries()} | ${b.settled()} | ${b.asks()}`, `01-04 typed 649, 01-05 Netflix 649 | {"2027-01-05":"${OWN}"} | `, "no, add it: added, and not asked a second time now that both are there");
}

section("[the same payment] typed after the answer (BUG-187)");
{
  const ASKS = "stray Netflix 2027-01-05 alike";
  /** "TV" is typed on the day of the payment, and the person says that it is another one. A minute goes by after each. */
  const answered = async (before?: (b: Book) => Promise<unknown>, note = "TV"): Promise<Book> => {
    const b = await withPayment();
    await before?.(b);
    later();
    await b.type(typedBy("tv", "2027-01-05", 649, { note }));
    later();
    await b.store.answerRecurringStray(OWN, "keep", "tv");
    later();
    await b.look();
    eq(b.asks(), "", "(answered)");
    return b;
  };
  const types = async (b: Book, over: Partial<Transaction> = {}): Promise<void> => {
    await b.type(typedBy("late", "2027-01-06", 649, { note: "Netflix", ...over }));
    later();
  };
  {
    const b = await answered();
    await types(b);
    eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, `${ASKS} | late`, "asked, about the new one");
    await b.store.answerRecurringStray(OWN, "delete", "late");
    await b.look();
    eq(`${b.entries()} | ${b.balance()} | ${b.settled()} | ${b.asks()}`, '01-05 TV 649, 01-06 Netflix 649 | 98702 | {"2027-01-05":"late"} | ', "yes, the same: 100,000 - 2 x 649");
  }
  {
    const b = await answered();
    await types(b);
    await b.store.answerRecurringStray(OWN, "keep", "late");
    later();
    await b.look();
    eq(`${b.balance()} | ${b.asks()}`, "98053 | ", "no, keep both: 100,000 - 3 x 649, and that ends it");
    // A known limit: an entry has the time of its last edit only.
    await b.type({ ...b.state.transactions.find((t) => t.id === "tv")!, note: "TV, January" });
    later();
    eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, `${ASKS} | tv`, "one of the two answered ones is changed: asked about that one once more");
    await b.store.answerRecurringStray(OWN, "keep", "tv");
    await b.look();
    eq(b.asks(), "", "no: that ends it again");
  }
  {
    const b = await answered();
    await b.type({ ...b.state.transactions.find((t) => t.id === "tv")!, note: "TV, January" });
    eq(b.asks(), "", "the answered entry is changed: not asked about it again");
    await b.store.deleteTransaction("tv");
    await types(b);
    eq(b.asks(), "", "that one is deleted and a new one typed: it can be the same one again, so nothing is asked");
  }
  for (const [over, is, says] of [
    [{ date: "2027-01-09", note: "Films" }, true, "4 days later, in other words"],
    [{ date: "2027-01-10", note: "Films" }, false, "5 days later"],
    [{ date: "2027-01-15" }, true, "10 days later, with the name"],
    [{ amount: 699 }, true, "another amount, with the name"],
    [{ amount: 699, note: "Films" }, false, "another amount"],
    [{ id: "imptxn:Bank:2027-01-06:7:-64900" }, false, "a row of a file: the review of that file asks"],
  ] as [Partial<Transaction>, boolean, string][]) {
    const b = await answered();
    await types(b, over);
    eq(b.asks(), is ? ASKS : "", `${says}: ${is ? "asked" : "not asked"}`);
  }
  {
    // The bank's file has the payment, and "TV" is another one.
    const b = await answered((x) => x.brings([["2027-01-06", "NETFLIX.COM", -649]], { same: group("same") }));
    await types(b);
    eq(b.asks(), ASKS, "a payment that a file has too: asked as well");
  }
  {
    // Typed before the app had added it, and "no, add it".
    const b = await Book.on("2027-01-06");
    await b.type(typedBy("tv", "2027-01-04", 649));
    later();
    await b.rule(NF());
    later();
    await b.store.answerRecurring("recurring:netflix", "2027-01-05", "add");
    later();
    await b.look();
    eq(b.asks(), "", "(added)");
    await types(b);
    eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, `${ASKS} | late`, 'after "No, add it" too');
  }
  {
    // The bug as it was found: 1,237 on Feb 28, "SHOP 7" of a file is said to be another payment, and Netflix is typed for March 3.
    const b = await Book.on("2027-03-03");
    await b.rule(ruleOf("Netflix", 1237, "2027-02-28"));
    later();
    await b.brings([["2027-02-20", "TEA", -20], ["2027-02-27", "SHOP 7", -1237]], { same: group("different") });
    later();
    eq(`${b.balance()} | ${b.asks()}`, "97506 | ", "(100,000 - 2 x 1,237 - 20, and nothing is asked)");
    await b.type(typedBy("late", "2027-03-03", 1237, { note: "Netflix" }));
    eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, "stray Netflix 2027-02-28 alike | late", 'after "a different payment" in an import too');
  }
  {
    // Known limits. No time of an answer is kept, but the rule is written with each one: the last one counts.
    const b = await answered();
    await types(b);
    await b.price("recurring:netflix", 649, "2027-02-05");
    const rule = b.state.recurring[0]!;
    await b.store.saveRecurring({ ...rule, name: "Netflix 4K" }, rule);
    later();
    await b.look();
    eq(b.asks(), "", "the rule is changed before that is answered: the question goes");
  }
  for (const [days, minutes, says] of [[0, 5, "five minutes"], [0, 720, "twelve hours"], [7, 0, "a week"]] as const) {
    // Typed on a device whose clock is ahead. Until that time has come here too, the answer could not be the later one.
    const b = await answered();
    const now = Date.now(), typedAt = now + (days * 1440 + minutes) * 60_000;
    mock.timers.setTime(typedAt);
    await b.store.saveTransaction(typedBy("late", "2027-01-06", 649, { note: "Netflix" }));
    goTo("2027-01-06");
    mock.timers.setTime(now + 60_000);
    eq(b.asks(), "", `typed on a device that is ${says} ahead: not asked before that time`);
    mock.timers.setTime(typedAt + 60_000);
    eq(b.asks(), ASKS, "then it is");
    await b.store.answerRecurringStray(OWN, "keep", "late");
    later();
    eq(b.asks(), "", "…and one answer ends it");
  }
  for (const [day, days] of [["2027-01-01", 4], ["2027-01-02", 3]] as const) {
    // Every week. The review of a file asks about a row up to 4 days off, and Transactions about one up to 3 days off.
    const b = await Book.on("2027-01-06");
    await b.rule(ruleOf("Gym", 500, "2027-01-05", { every: "week" }));
    later();
    await b.brings([["2027-01-01", "TEA", -20], [day, "NEFT 7", -500], ["2027-01-06", "TEA", -21]], { same: group("different") });
    later();
    eq(b.asks(), "", "(answered)");
    await b.type(typedBy("late", "2027-01-05", 500, { note: "Flat" }));
    eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, "stray Gym 2027-01-05 alike | late", `every week, after "a different payment" about a row ${days} days before: asked`);
  }
  {
    // A known limit: nothing tells a row that a file brings after the answer from one that a merge wrote anew.
    const b = await answered();
    await b.brings([["2027-01-01", "TEA", -20], ["2027-01-09", "SHOP 7", -649]], { same: group("different"), again: group("different") });
    later();
    await b.type({ ...b.state.transactions.find((t) => t.id === "tv")!, note: "TV, January" });
    later();
    eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, `${ASKS} | tv`, "a file brings another one after the answer, and the answered entry is changed: asked about that one once more");
    await b.store.answerRecurringStray(OWN, "keep", "tv");
    later();
    await b.look();
    eq(b.asks(), "", "no: that ends it");
  }
  for (const again of [false, true]) {
    // An import is undone, and its answer still counts for the payment.
    const b = await withPayment();
    later();
    const rows: Row[] = [["2027-01-01", "TEA", -20], ["2027-01-06", "SHOP 7", -649]];
    const id = await b.brings(rows, { same: group("different") });
    later();
    await b.undo(id);
    later();
    if (again) await b.brings(rows, { same: group("different") });
    later();
    await types(b);
    eq(b.asks(), again ? ASKS : "", again ? "the file is undone and read again: an entry typed after that is asked about" : "a known limit: the file is undone, and an entry typed after that isn't asked about");
  }
  {
    // The app writes the answered entry itself: a file has it too.
    const b = await answered(undefined, "Television");
    await types(b);
    await b.store.answerRecurringStray(OWN, "keep", "late");
    later();
    await b.brings([["2027-01-01", "TEA", -20], ["2027-01-05", "TELEVISION 7", -649]], { same: group("same") });
    eq(`${b.entries()} | ${b.asks()}`, "01-01 TEA 20, 01-05 Netflix 649, 01-05 Television 649*, 01-06 Netflix 649 | ", "written by the app and by no person: not asked again");
  }
  {
    // A card's auto-pay isn't typed by hand, also when a person changed what it had recorded.
    const b = await answered();
    const { recurring, accounts, transactions } = b.state;
    const asks = (t: Transaction): number => planRecurring(recurring, accounts, [...transactions, t], b.day, b.state).strays.length;
    const paid = typedBy("late", "2027-01-05", 649, { updatedAt: new Date().toISOString() });
    eq(`${asks(paid)} ${asks({ ...paid, id: autopayId("Card", "2027-01-05") })}`, "1 0", "auto-pay's own payment isn't asked about");
  }
}

section("[the same payment] by the times of the rule and the entries");
{
  goTo("2027-03-10");
  const at = (minute: number): string => new Date(Date.UTC(2027, 2, 9, 9, minute)).toISOString();
  const DUE = "2027-03-01", RENT = "recurring:rent:2027-03-01", ROW = "imptxn:Bank:2027-03-02:7:-2500000";
  /** The rule, written by the app at minute 30 as the person said that the payment is no other one. */
  const said: RecurringRule = writtenByApp({ ...ruleOf("Rent", 25_000, DUE), settled: { [DUE]: RENT }, editedAt: at(0) }, at(30));
  const own = (over: Partial<Transaction> = {}, minute = 1): Transaction => writtenByApp(typedBy(RENT, DUE, 25_000, { note: "Rent", updatedAt: "", ...over }), at(minute));
  const typed = (id: string, minute: number, over: Partial<Transaction> = {}): Transaction => typedBy(id, "2027-03-02", 25_000, { updatedAt: at(minute), ...over });
  const about = (rule: RecurringRule, ...entries: Transaction[]): string => planRecurring([rule], [account("Bank")], entries, "2027-03-10").strays.map((s) => `${s.why} ${s.other?.id}`).join() || "nothing";
  const tv = typed("tv", 10), late = typed("late", 40);
  eq(about(said, own(), tv, late), "alike late", "typed after the answer");
  eq(about(said, own(), tv, writtenByApp(typed("two", 11), at(40))), "nothing", "typed before it, and written by the app after it, as an undo does");
  eq(about(said, own(), writtenByApp(tv, at(40)), typed("late", 41)), "alike late", "the answered one is written by the app after it: still the one that the answer was about");
  eq(about({ ...said, editedAt: undefined }, own(), typedBy("old", DUE, 25_000), late), "nothing", "a rule without a time doesn't say what came later");
  // A bank's row that the payment stands for, and that is here by itself too, as after a merge.
  const both = [own({ importedAs: [ROW] }), typed(ROW, 20)];
  eq(`${about({ ...said, settled: undefined }, ...both, tv)}, ${about(said, ...both, tv)}`, `alike ${ROW}, nothing`, "one answer ends that question");
  // Every week: a file's row counts as answered up to 4 days off, as far as its review asks, and a typed entry up to 3.
  const weekly: RecurringRule = { ...said, every: "week", end: DUE };
  const off = (date: string, over: Partial<Transaction> = {}): string => ["other", ROW].map((id) => about(weekly, own(), typed(id, 10, { date, ...over }), late)).join(", ");
  eq([off("2027-02-26"), off("2027-02-25"), off("2027-02-24"), off("2027-02-25", { amount: 24_000 }), off("2027-02-25", { type: "income" })].join(" | "), "alike late, alike late | nothing, alike late | nothing, nothing | nothing, nothing | nothing, nothing", "3, 4 and 5 days before, and 4 days with another amount or the other way");
  eq(about(weekly, own(), typed(ROW, 35, { date: "2027-02-25" }), late), "alike late", "a row that was written after the answer, as a merge does");
  // What the review of a file heard in this session. A payment that isn't there yet waits for its own question, or
  // the screen and the app's own look at what is due would differ.
  const heard = new Map([[RENT, new Set([ROW])]]), open: RecurringRule = { ...said, settled: undefined };
  const plan = (...entries: Transaction[]) => planRecurring([open], [account("Bank")], entries, "2027-03-10", { apart: heard });
  eq(`${plan(own(), typed(ROW, 20), tv).strays.map((s) => s.other?.id).join()} | ${plan(own(), typed(ROW, 20)).strays.length} | ${plan(typed(ROW, 20)).asks.map((x) => x.alike.id).join()}`, `tv | 0 | ${ROW}`, "a row that the review asked about isn't asked about again beside its payment");
}

section("[the same payment] which entries it asks about");
{
  const of = async (t: Partial<Transaction>, also: (b: Book) => Promise<unknown> = async () => undefined): Promise<string> => {
    const b = await withPayment();
    await b.store.saveAccount(account("Other"));
    await also(b);
    await b.type(typedBy("t", "2027-01-05", 649, { note: "TV", ...t }));
    return b.asks();
  };
  const ASKS = "stray Netflix 2027-01-05 alike";
  for (const [t, is, says] of [
    [{ date: "2027-01-09" }, true, "4 days later"],
    [{ date: "2027-01-10" }, false, "5 days later"],
    [{ date: "2027-01-15", note: "NETFLIX.COM" }, true, "10 days later, with the name"],
    [{ date: "2027-01-16", note: "NETFLIX.COM" }, false, "11 days"],
    [{ amount: 699 }, false, "another amount"],
    [{ amount: 699, note: "NETFLIX.COM" }, true, "another amount, with the name"],
    [{ amount: 699, note: "NETFLIX.COM", date: "2027-01-09" }, true, "…4 days later"],
    [{ amount: 699, note: "NETFLIX.COM", date: "2027-01-10" }, false, "…5 days later"],
    [{ amount: 1298, note: "NETFLIX.COM" }, true, "double"],
    [{ amount: 1299, note: "NETFLIX.COM" }, false, "more than double"],
    [{ amount: 324.5, note: "NETFLIX.COM" }, true, "half"],
    [{ amount: 324, note: "NETFLIX.COM" }, false, "less than half"],
    [{ type: "income", note: "NETFLIX.COM" }, false, "money in"],
    [{ accountId: "Other", note: "NETFLIX.COM" }, false, "another account"],
    [{ currency: "USD", note: "NETFLIX.COM" }, false, "another currency, as in an account whose currency was changed since"],
    [{ excludeFromBalance: true, note: "NETFLIX.COM" }, false, "for reporting only: it doesn't count"],
    [{ importedAs: ["imptxn:Bank:x"] }, true, "one that a file has too"],
  ] as [Partial<Transaction>, boolean, string][]) eq(await of(t), is ? ASKS : "", `${says}: ${is ? "asked" : "not asked"}`);
  // One that a person changed, and that nobody answered for, goes by its own amount and date.
  for (const [mine, t, is, says] of [
    [{ note: "January" }, {}, true, "with a note of the person's own"],
    [{ amount: 700 }, { amount: 700 }, true, "corrected to the other one's amount"],
    [{ amount: 700 }, {}, false, "of another amount by now"],
    [{ amount: 700 }, { amount: 699, note: "NETFLIX.COM" }, true, "…with the name"],
    [{ date: "2027-01-12" }, { date: "2027-01-05" }, false, "moved a week on"],
    [{ date: "2027-01-12" }, { date: "2027-01-12" }, true, "…to the day of the other one"],
    [{ type: "transfer", transferAccountId: "Other" }, {}, false, "a transfer by now"],
    [{ type: "transfer", transferAccountId: "Other" }, { type: "transfer", transferAccountId: "Other" }, false, "…beside another transfer"],
    [{ excludeFromBalance: true }, {}, false, "for reporting only"],
  ] as [Partial<Transaction>, Partial<Transaction>, boolean, string][]) {
    eq(await of(t, (b) => b.store.saveTransaction({ ...b.state.transactions[0]!, ...mine })), is ? ASKS : "", `the payment, ${says}: ${is ? "asked" : "not asked"}`);
  }
  eq(await of({ note: "Films" }, (b) => b.rule(ruleOf("Films", 649, "2027-01-05"))), "stray Films 2027-01-05 alike", "another rule has the entry's name, so it is that one's question alone");
  // The bank's file has the payment. An entry that no file has can still be the same one, by the same measure.
  const confirmed = async (t: Partial<Transaction>): Promise<string> => of({ note: "TV", ...t }, (b) => b.brings([["2027-01-06", "NETFLIX.COM", -649]], { same: group("same") }));
  for (const [t, is, says] of [
    [{}, true, "one that is typed"],
    [{ date: "2027-01-09" }, true, "4 days later"],
    [{ date: "2027-01-10" }, false, "5 days later"],
    [{ amount: 699 }, false, "another amount"],
    [{ importedAs: ["imptxn:Bank:2027-01-05:7:-64900"] }, false, "one that a file has as well: the bank took both"],
    [{ id: "imptxn:Bank:2027-01-05:7:-64900" }, false, "a row of a file"],
  ] as [Partial<Transaction>, boolean, string][]) eq(await confirmed(t), is ? ASKS : "", `a file has the payment, and ${says}: ${is ? "asked" : "not asked"}`);
}
{
  // Added while the device's date was ahead, and the person keeps it. An entry of that day is the same one.
  const b = await Book.on("2027-01-10");
  await b.rule(ruleOf("Netflix", 649, "2027-01-05"));
  await b.open("2026-12-20");
  eq(b.asks(), "stray Netflix 2027-01-05 early", "(the date is right again)");
  await b.store.answerRecurringStray("recurring:netflix:2027-01-05", "keep");
  await b.type(typedBy("t", "2027-01-05", 649, { note: "TV" }));
  eq(b.asks(), "stray Netflix 2027-01-05 alike", "kept, and asked about");
  await b.store.answerRecurringStray("recurring:netflix:2027-01-05", "delete", "t");
  await b.open("2027-01-10");
  eq(`${b.entries("2027-01-01")} | ${b.balance()} | ${b.asks()}`, "01-05 TV 649 | 99351 | ", "the entry is the payment, also once its day has come: 100,000 - 649");
}
{
  // A small payment and a large one within the same days, each with a look-alike.
  const b = await Book.on("2027-01-13");
  for (const [name, amount, day] of [["Paper", 20, "2027-01-04"], ["Rent", 9000, "2027-01-05"], ["Milk", 50, "2027-01-06"]] as const) {
    await b.rule(ruleOf(name, amount, day));
    await b.type(typedBy(`a ${name}`, day, amount, { note: "Shop" }));
  }
  eq(b.asks(), "stray Paper 2027-01-04 alike, stray Rent 2027-01-05 alike, stray Milk 2027-01-06 alike", "each is asked about");
}
{
  // Every week: the ones before and after are 7 days off.
  const b = await Book.on("2027-01-13");
  await b.rule(ruleOf("Milk", 50, "2027-01-04", { every: "week" }));
  await b.type(typedBy("a", "2027-01-07", 50, { note: "MILK" }));
  eq(b.asks(), "stray Milk 2027-01-04 alike", "3 days after one, 4 before the next: the first one's");
  await b.store.answerRecurringStray("recurring:milk:2027-01-04", "keep");
  await b.look();
  eq(b.asks(), "", "no: it is 4 days from the next one, so that isn't asked about");
}
{
  // Two payments, one entry: one question at a time.
  const b = await Book.on("2027-01-10");
  await b.rule(ruleOf("Music", 649, "2027-01-03"));
  await b.rule(ruleOf("Films", 649, "2027-01-06"));
  await b.type(typedBy("t", "2027-01-04", 649));
  eq(b.asks(), "stray Music 2027-01-03 alike", "the nearer one asks");
  await b.store.answerRecurringStray("recurring:music:2027-01-03", "keep");
  await b.look();
  eq(b.asks(), "stray Films 2027-01-06 alike", "no: then the other one");
  await b.store.answerRecurringStray("recurring:films:2027-01-06", "delete");
  await b.look();
  eq(`${b.asks()} | ${b.entries()}`, " | 01-03 Music 649, 01-04 t 649", "yes");
}

section("[the same payment] a file has the app's one, and the question stays");
{
  // 100,000. Rent of 25,000 on December 31, and the same typed in other words. The person leaves the question for later.
  const file: Row[] = [["2026-12-28", "SHOP", -100], ["2027-01-01", "NEFT RENT SHARMA", -25_000], ["2027-01-08", "TEA", -50]];
  const more: Row[] = [...file.slice(1), ["2027-01-09", "FUEL", -20]];
  const RENT = "recurring:rent:2026-12-31", TWO = "stray Rent 2026-12-31 alike";
  const start = async (typedFirst = true): Promise<Book & { file: string }> => {
    const b = await Book.on("2026-12-31");
    await b.rule(ruleOf("Rent", 25_000, "2026-12-31"));
    const types = (): Promise<void> => b.type(typedBy("typed", "2026-12-31", 25_000, { note: "for the flat" }));
    if (typedFirst) {
      await types();
      eq(b.asks(), TWO, "(asked, and left for later)");
    }
    await b.open("2027-01-10");
    eq(b.alike(file), "NEFT RENT SHARMA 01-01 = Rent 12-31", "(the file has the app's one)");
    const id = await b.brings(file, { same: group("same") });
    if (!typedFirst) await types();
    return Object.assign(b, { file: id });
  };
  for (const typedFirst of [true, false]) {
    const b = await start(typedFirst);
    eq(`${b.balance()} | ${b.asks()}`, `49850 | ${TWO}`, `typed ${typedFirst ? "before" : "after"} the file: both count, and it is asked. 100,000 - 2 x 25,000 - 150`);
    const v = b.state.version;
    await b.store.answerRecurringStray(RENT, "delete", "typed");
    eq(b.state.version, v + 1, "yes, the same: one write");
    await b.look();
    eq(`${b.entries("2026-12-29")} | ${b.balance()} | ${b.settled()} | ${b.asks()}`, '12-31 for the flat 25000*, 01-08 TEA 50 | 74850 | {"2026-12-31":"typed"} | ', "the typed one is the payment, and stands for the bank's row: 100,000 - 25,000 - 150");
    eq(`${b.plan(file).transactions.length} ${b.plan(more).transactions.map((t) => t.note).join()} | ${b.alike(more)}${b.says(more).join()}`, "0 FUEL | ", "the same file has nothing new, and the next one only its own row");
    await b.undo(b.file);
    eq(`${b.entries("2026-12-01")} | ${b.balance()} | ${b.asks()}`, "12-31 for the flat 25000* | 75000 | ", "the import is undone: the typed one stays, and so does what the person said of it");
    await b.brings(more);
    eq(`${b.balance()} | ${b.asks()}`, "74930 | ", "…so the rent doesn't come in with another file: 50 and 20 less");
  }
  const no = await start();
  await no.store.answerRecurringStray(RENT, "keep", "typed");
  await no.look();
  eq(`${no.balance()} | ${no.asks()}`, "49850 | ", "no, keep both");
  await no.brings(more);
  eq(`${no.balance()} | ${no.asks()}`, "49830 | ", "…and so it stays with another file: 20 less");
}

section("[the same payment] there early or late with another amount, before the app adds it");
{
  // A salary of 30,000 on the 1st. The bank pays 32,000 on Feb 26.
  const b = await Book.on("2027-02-26");
  const pay = ruleOf("Salary", 30_000, "2027-02-01", { type: "income" });
  await b.rule(pay);
  await b.brings([["2027-02-26", "ACME SALARY FEB", 32_000]]);
  await b.open("2027-03-01");
  eq(`${b.entries("2027-02-02")} | ${b.balance()} | ${b.asks()}`, "02-26 ACME SALARY FEB 32000 | 162000 | ask Salary 2027-03-01", "100,000 + 30,000 + 32,000: not added, but asked");
  await b.store.answerRecurring("recurring:salary", "2027-03-01", { same: b.state.transactions.find((t) => t.amount === 32_000)!.id });
  await b.open("2027-03-31");
  eq(`${b.entries("2027-02-02")} | ${b.asks()}`, "02-26 ACME SALARY FEB 32000 | ", "yes, the same: nothing is added for March 1, and it isn't asked again");
}
{
  // Typed a day early at the new price.
  const b = await Book.on("2027-01-04");
  await b.rule(NF());
  await b.type(typedBy("t", "2027-01-04", 699, { note: "Netflix" }));
  await b.open("2027-01-05");
  eq(`${b.entries()} | ${b.asks()}`, "01-04 Netflix 699 | ask Netflix 2027-01-05", "asked");
  await b.store.answerRecurring("recurring:netflix", "2027-01-05", "add");
  await b.look();
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "01-04 Netflix 699, 01-05 Netflix 649 | 98652 | ", "no: 100,000 - 699 - 649");
}

section("[the same payment] a ledger full of similar names");
{
  // Groceries every other day, 400 to 900, and a rule "Groceries" for a box of 650 each month.
  const b = await Book.on("2027-06-30");
  const days = [...Array(90)].map((_, i) => ({ date: new Date(Date.UTC(2027, 0, 1 + 2 * i)).toISOString().slice(0, 10), amount: 400 + ((i * 137) % 500) }));
  for (const [i, d] of days.entries()) await b.store.saveTransaction(typedBy(`g${i}`, d.date, d.amount, { note: "Groceries" }));
  eq(days.filter((d) => d.amount === 650).length, 0, "(none of 650)");
  await b.rule(ruleOf("Groceries", 650, "2027-01-15"));
  eq(`${b.asks()} | ${b.state.transactions.filter((t) => t.id.startsWith("recurring:")).length}`, " | 6", "more than one of them is as near: the name says nothing then. Six payments, and no question");
}

{
  // The same with an answer: a bank's row of 650 is said to be another payment, and Groceries of any amount go on (BUG-187).
  const b = await Book.on("2027-01-16");
  await b.type(typedBy("g1", "2027-01-14", 480, { note: "Groceries" }));
  await b.type(typedBy("g2", "2027-01-15", 720, { note: "Groceries" }));
  await b.rule(ruleOf("Groceries", 650, "2027-01-15"));
  later();
  await b.brings([["2027-01-10", "TEA", -20], ["2027-01-15", "SHOP 7", -650]], { same: group("different") });
  later();
  await b.type(typedBy("g3", "2027-01-16", 510, { note: "Groceries" }));
  eq(b.asks(), "", "one more of the name, with another amount: the ones from before the answer say too that the name tells nothing");
  await b.type(typedBy("g4", "2027-01-16", 650, { note: "Groceries" }));
  eq(`${b.asks()} | ${b.recurring().strays[0]?.other?.id}`, "stray Groceries 2027-01-15 alike | g4", "one of its amount is asked about");
}

section("[the same payment] from two devices");
{
  goTo("2027-03-10");
  const { back } = Household;
  const both = async (h: Household): Promise<void> => {
    for (let i = 0; i < 3; i++) for (const d of [h.phone, h.tablet]) {
      later();
      await h.syncs(d);
      await d.store.reconcileAutopay("2027-03-10");
    }
  };
  const nf: RecurringRule = { ...NF(), id: "recurring:nf", start: back(2), terms: [{ from: back(2), amount: 649, accountId: "BANK", personId: "p1" }] };
  const book = (d: Device): Book => new Book(d.store, "2027-03-10");
  const asked = (d: Device): string => book(d).asks();
  const file: Row[] = [[back(2), "NETFLIX.COM", -649], [back(1), "NETFLIX.COM", -649], [back(0), "NETFLIX.COM", -649]];
  const three = [back(2), back(1), back(0)].map((due) => `stray Netflix ${due} alike`).join(", ");
  {
    const h = await Household.start();
    await book(h.tablet).brings(file, {}, "BANK");
    await h.phone.store.saveRecurring(nf);
    await both(h);
    eq(`${asked(h.phone)} / ${asked(h.tablet)}`, `${three} / ${three}`, "the bank's file on one, the rule on the other: each of the three is asked about, on both");
    for (const s of book(h.phone).recurring().strays) await h.phone.store.answerRecurringStray(s.entry.id, "delete", s.other!.id);
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)} | ${h.differences()}`, "8053 8053 |  | ", "yes, three times, on the phone: 10,000 - 3 x 649 on both");
  }
  {
    const h = await Household.start();
    await h.phone.store.saveRecurring(nf);
    await both(h);
    await h.phone.store.saveTransaction(h.expense("lunch", back(1), 100, "Lunch"));
    await h.tablet.store.saveTransaction(h.expense("typed", back(0), 649, "TV"));
    await both(h);
    const one = `stray Netflix ${back(0)} alike`;
    eq(`${asked(h.phone)} / ${asked(h.tablet)}`, `${one} / ${one}`, "typed on one of them");
    // Answered on both before they hear of each other.
    await h.phone.store.answerRecurringStray(`recurring:nf:${back(0)}`, "keep", "typed");
    await h.tablet.store.answerRecurringStray(`recurring:nf:${back(0)}`, "delete", "typed");
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)} | ${h.differences()}`, "7953 7953 |  | ", '"No" on one and "Yes, the same" on the other: one payment. 10,000 - 100 - 3 x 649');
  }
  {
    const h = await Household.start();
    await h.phone.store.saveRecurring(nf);
    await h.phone.store.saveTransaction(h.expense("typed", back(0), 649, "TV"));
    await both(h);
    await h.tablet.store.answerRecurringStray(`recurring:nf:${back(0)}`, "keep", "typed");
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)} | ${h.differences()}`, "7404 7404 |  | ", '"No" on the tablet: not asked on the phone either. 10,000 - 4 x 649');
    await h.phone.store.deleteTransaction(`recurring:nf:${back(0)}`);
    await h.tablet.store.saveTransaction(h.expense("lunch", back(1), 100, "Lunch"));
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${JSON.stringify(h.rule(h.phone).settled)} | ${h.differences()}`, `7953 7953 | {"${back(0)}":""} | `, "deleted after that on one: gone from both");
  }
  {
    // "No" on the phone, and another entry is typed on the tablet after that (BUG-187).
    const h = await Household.start();
    const own = `recurring:nf:${back(0)}`, one = `stray Netflix ${back(0)} alike`;
    await h.phone.store.saveRecurring(nf);
    await h.phone.store.saveTransaction(h.expense("typed", back(0), 649, "TV"));
    later();
    await both(h);
    await h.phone.store.answerRecurringStray(own, "keep", "typed");
    await both(h);
    await h.tablet.store.saveTransaction(h.expense("late", back(0), 649, "Netflix"));
    await both(h);
    eq(`${asked(h.phone)} / ${asked(h.tablet)}`, `${one} / ${one}`, "typed on the tablet after a \"No\" on the phone: asked on both");
    await h.tablet.store.answerRecurringStray(own, "keep", "late");
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)} | ${h.differences()}`, "6755 6755 |  | ", '"No" once more, on the tablet: it ends on both. 10,000 - 5 x 649');
    eq(JSON.stringify(h.rule(h.phone).resettled), `{"${back(0)}":2}`, "it is the second word about that day");
    // And one more. The phone has sent something else when the tablet answers, so the two copies of the rule meet.
    await h.phone.store.saveTransaction(h.expense("later", back(0), 649, "Netflix 2"));
    await both(h);
    await h.phone.store.saveTransaction(h.expense("tea", back(1), 12, "Tea"));
    later();
    await h.syncs(h.phone);
    await h.tablet.store.answerRecurringStray(own, "keep", "later");
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)} | ${h.differences()}`, "6094 6094 |  | ", "the answer isn't lost: it ends on both. 10,000 - 6 x 649 - 12");
  }
  for (const [first, second] of [["phone", "tablet"], ["tablet", "phone"]] as const) {
    // Both read the same file before they sync, and the person says "a different payment" on the phone. The merge writes
    // the row anew, after that answer.
    const h = await Household.start();
    await h.phone.store.saveRecurring({ ...nf, start: back(0), terms: [{ ...nf.terms[0]!, from: back(0) }] });
    later();
    const rows: Row[] = [[addDaysIso(back(0), 1), "SHOP 7", -649]];
    await book(h.phone).brings(rows, { same: group("different") }, "BANK");
    later();
    await book(h.tablet).brings(rows, {}, "BANK");
    later();
    for (const d of [first, second, first]) await h.syncs(h[d]);
    later();
    await h.phone.store.saveTransaction(h.expense("late", back(0), 649, "Netflix"));
    await both(h);
    eq([h.phone, h.tablet].map((d) => book(d).recurring().strays.map((s) => s.other?.note).join()).join(" / "), "Netflix / Netflix", `the same file on both, and the ${first} syncs first: an entry typed after the answer is asked about`);
    await h.phone.store.answerRecurringStray(`recurring:nf:${back(0)}`, "delete", "late");
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)}`, "8702 8702 | ", "yes, the same: 10,000 - 2 x 649");
  }
  for (const note of ["NETFLIX.COM", "CARD 4471"]) {
    // The rule is made on the phone. The tablet doesn't know of it yet and reads the bank's file, so its review asks
    // nothing. An entry that was typed is further off than the bank's row.
    const h = await Household.start();
    await h.phone.store.saveRecurring({ ...nf, start: back(0), terms: [{ ...nf.terms[0]!, from: back(0) }] });
    later();
    await book(h.tablet).brings([[back(1), "TEA", -20], [addDaysIso(back(0), 1), note, -649]], {}, "BANK");
    later();
    await h.phone.store.saveTransaction(h.expense("shop", addDaysIso(back(0), -2), 649, "Shop"));
    await both(h);
    eq(book(h.phone).recurring().strays.map((s) => s.other?.note).join(), note, `${note}: Transactions asks about the bank's row first`);
    await h.phone.store.answerRecurringStray(`recurring:nf:${back(0)}`, "delete", book(h.phone).recurring().strays[0]!.other!.id);
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)}`, "8682 8682 | ", "yes, the same: 10,000 - 2 x 649 - 20");
  }
  {
    // Said to be the bank's on one device, while a person typed a note into it on the other.
    const h = await Household.start();
    await h.phone.store.saveRecurring(nf);
    await both(h);
    const own = `recurring:nf:${back(0)}`;
    await h.phone.store.saveTransaction(h.expense("typed", back(0), 649, "TV"));
    await h.phone.store.answerRecurringStray(own, "delete", "typed");
    later();
    await h.tablet.store.saveTransaction({ ...h.txn(h.tablet, own)!, note: "Netflix, March" });
    await both(h);
    const same = `stray Netflix ${back(0)} same`;
    eq(`${asked(h.phone)} / ${asked(h.tablet)}`, `${same} / ${same}`, "both are there: asked on both");
    const s = book(h.phone).recurring().strays[0]!;
    eq(`${s.other?.id} ${editedFields(s.rule, s.entry).join()}`, "typed note", "…with the other one, and what a person typed into this one");
    await h.phone.store.answerRecurringStray(own, "keep", "typed");
    await both(h);
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)} | ${asked(h.phone)}${asked(h.tablet)} | ${h.differences()}`, "7404 7404 |  | ", "both kept: 10,000 - 4 x 649, and not asked again");
  }
}

section("[the same payment] a second no counts, and changes nothing else of the rule");
{
  const at = "2027-03-10T10:00:00.000Z";
  const r: RecurringRule = { ...NF(), editedAt: "2027-01-01T10:00:00.000Z", settled: { "2027-01-05": OWN, "2027-02-05": "" }, resettled: { "2027-02-05": 3 } };
  const once = saidNoOther(r, "2027-01-05", at), twice = saidNoOther(once, "2027-01-05", at);
  eq(JSON.stringify([once.settled, once.resettled, twice.resettled]), JSON.stringify([r.settled, { "2027-02-05": 3, "2027-01-05": 2 }, { "2027-02-05": 3, "2027-01-05": 3 }]), "the other day that was answered stays as it is");
  eq(`${new Date(updatedAt(twice)!).toISOString()} ${new Date(editTime(twice)!).toISOString()}`, `${at} ${r.editedAt}`, "written by the app then, and no edit of the rule");
  eq(JSON.stringify(saidNoOther(r, "2027-03-05", at).settled), JSON.stringify({ ...r.settled, "2027-03-05": OWN.replace("2027-01-05", "2027-03-05") }), "a first no names the payment itself");
}

section("[the same payment] what a review says of the answers");
{
  const r: RecurringRule = { ...NF(), settled: { "2027-01-05": OWN, "2027-02-05": "typed", "2027-03-05": "" }, resettled: { "2027-01-05": 2 } };
  const ctx = { records: {} } as unknown as Parameters<typeof showValue>[3];
  eq(showValue("settled", r.settled, r, ctx), "Jan 5, 2027 is a payment of its own; Feb 5, 2027 is another entry; Mar 5, 2027 deleted", "each in words");
  eq(showValue("resettled", r.resettled, r, ctx), "Jan 5, 2027 answered 2 times", "how often");
  const removed = ["2027-01-05", "2027-02-05", "2027-03-05"].map((due) => ({ id: `${r.id}:${due}` }));
  eq(addedAgain(removed, new Set(), () => r as never, "2027-03-10"), 1, "a load that takes the three out: the app adds the one again that is no other entry");
}
eq(planRecurring([], [], [typedBy("t", "2027-01-05", 649)], "2027-01-06").strays.length, 0, "without a rule nothing is asked");

done();
