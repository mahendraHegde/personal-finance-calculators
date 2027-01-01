// A recurring payment and the bank's file, to the end: what the review asks and says, what the person does about it,
// and that there is one entry and the right balance after that. 100,000 in the bank, figures by hand.

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { account, answers, Book, group, later, ruleOf, typedBy, type Row } from "./_book";
import { alikeAgain, itIsThisOne, lookAlikes, reviewedPlan, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { PortfolioContext } from "../src/features/portfolio/state/context";
import type { TxnImportPlan } from "../src/features/portfolio/domain/import/transactions";
import type { RecurringRule } from "../src/features/portfolio/model/types";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { ImportTransactionsReview } from "../src/features/portfolio/ui/ImportTransactionsReview";
import { addDaysIso } from "../src/lib/util/date";
import { done, eq, section } from "./_harness";

const TODAY = "2027-03-10";
const NF = "recurring:netflix";
const own = (due: string, id = NF): string => `${id}:${due}`;
const SAME = { same: group("same") };
const DIFFERENT = { same: group("different") };
/** March, with the payment under the bank's name for it. */
const march = (amount = -699, note = "NETFLIX.COM"): Row[] => [["2027-03-01", "SHOP", -500], ["2027-03-06", note, amount], ["2027-03-10", "TEA", -20]];
/** Netflix at 649 since January 5: three payments by March 10, 98,053 left. */
const netflix = async (over: Parameters<typeof ruleOf>[3] = {}): Promise<Book> => {
  const b = await Book.on(TODAY);
  await b.rule(ruleOf("Netflix", 649, "2027-01-05", over));
  return b;
};
const edit = async (b: Book, id: string, over: object): Promise<void> => b.type({ ...b.state.transactions.find((t) => t.id === id)!, ...over });

const TITLE = "Not in this file: Netflix, \u20B9649 on Mar 5, 2027";
const LINE = "The file has NETFLIX.COM, \u20B9699 on Mar 6, 2027.";
const DO = "If the two are one payment, both would count. Change your entry to \u20B9699 under Transactions first, then read the file again.";
const PRICE = "If that is the new price, change it under Recurring too.";

section("[a price rise] what the review says works, to the end");
/** Changes the entry as the review says, and reads the file again. */
const followed = async (b: Book, what: string): Promise<void> => {
  await edit(b, own("2027-03-05"), { amount: 699 });
  eq(b.says(march()).join(), "", `${what}: changed under Transactions, nothing is said any more`);
  eq(b.alike(march()), `NETFLIX.COM 03-06 = ${b.state.transactions.find((t) => t.id === own("2027-03-05"))!.note} 03-05`, `${what}: the file has it now`);
  await b.brings(march(), SAME);
};
{
  const b = await netflix();
  eq(b.says(march()).join("\n---\n"), [TITLE, LINE, `${DO} ${PRICE}`].join("\n"), "the price isn't changed yet");
  await followed(b, "not changed yet");
  eq(`${b.entries("2027-03-01")} | ${b.balance()}`, "03-01 SHOP 500, 03-05 Netflix 699*, 03-10 TEA 20 | 97483", "one entry: 100,000 - 2 x 649 - 699 - 500 - 20");
  await b.price(NF, 699, "2027-04-05");
  await b.open("2027-04-05");
  eq(`${b.entries("2027-03-11")} | ${b.balance()} | ${b.asks()}`, "04-05 Netflix 699 | 96784 | ", "and April's is the new price");
}
{
  const b = await netflix();
  await b.price(NF, 699, "2027-04-05");
  eq(b.says(march()).join("\n---\n"), [TITLE, LINE, DO].join("\n"), "changed from the next payment on: nothing more to do under Recurring");
  await followed(b, "from the next one on");
  await b.open("2027-04-05");
  eq(`${b.entries("2027-03-02")} | ${b.balance()} | ${b.asks()}`, "03-05 Netflix 699*, 03-10 TEA 20, 04-05 Netflix 699 | 96784 | ", "one entry each");
}
{
  const b = await netflix();
  await followed(b, "one odd month");
  await b.open("2027-04-10");
  await b.brings([["2027-04-01", "SHOP", -500], ["2027-04-06", "NETFLIX.COM", -649], ["2027-04-10", "TEA", -20]], SAME);
  eq(`${b.entries("2027-03-02")} | ${b.balance()} | ${b.asks()}`, "03-05 Netflix 699*, 03-10 TEA 20, 04-01 SHOP 500, 04-05 Netflix 649*, 04-10 TEA 20 | 96314 | ", "the rule stays as it is: 97,483 - 649 - 520");
}
{
  const b = await netflix();
  await edit(b, own("2027-03-05"), { note: "Films, March" });
  eq(b.says(march()).join("\n---\n"), [TITLE, LINE, `${DO} ${PRICE}`].join("\n"), "an entry that a person edited: the same advice");
  await followed(b, "edited");
  eq(`${b.entries("2027-03-01")} | ${b.balance()}`, "03-01 SHOP 500, 03-05 Films, March 699*, 03-10 TEA 20 | 97483", "one entry, with their words");
}
{
  const ended = await netflix({ end: "2027-03-31" });
  eq(ended.says(march()).join(), [TITLE, LINE, DO].join("\n"), "no payment comes after it: no new price");
  const other = await netflix();
  await other.price(NF, 749, "2027-04-05");
  eq(other.says(march()).join(), [TITLE, LINE, DO].join("\n"), "a third price from the next one on: that is the person's");
  const none = await netflix();
  const without: Row[] = [["2027-03-01", "SHOP", -500], ["2027-03-10", "TEA", -20]];
  eq(none.says(without).join(), [TITLE, `If the bank has it with another amount, both would count. Change your entry to that amount under Transactions first, then read the file again. ${PRICE}`].join("\n"), "no row with its name");
  await none.rule(ruleOf("Gym", 510, "2027-03-02"));
  eq(none.says(march()).join(), ["Not in this file: 2 recurring payments", `Netflix, \u20B9649 on Mar 5, 2027. ${LINE}`, "Gym, \u20B9510 on Mar 2, 2027.", `If the bank has one of them with another amount, both would count. Change that entry to the bank's amount under Transactions first, then read the file again. ${PRICE}`].join("\n"), "two of them");
}

section("[the bank's row is here already] of the same amount by now");
{
  const start = async (): Promise<Book> => {
    const b = await netflix();
    await b.brings(march()); // whatever it said
    eq(`${b.balance()} ${b.asks()}`, "96834 stray Netflix 2027-03-05 alike", "both count, and it is asked: 100,000 - 3 x 649 - 699 - 520");
    await b.price(NF, 699, "2027-03-05");
    return b;
  };
  const TWICE = ["Maybe here twice: Netflix, \u20B9699 on Mar 5, 2027", "The file has NETFLIX.COM, \u20B9699 on Mar 6, 2027, which is here as an entry of its own.", "Both count now. If they are one payment, delete one of them under Transactions."].join("\n");
  const row = (b: Book): string => b.state.transactions.find((t) => t.note === "NETFLIX.COM")!.id;
  const ONE = "97483 | ";
  {
    const b = await start();
    eq(`${b.says(march()).join()} | ${b.asks()}`, `${TWICE} | stray Netflix 2027-03-05 alike`, "the next file says so");
    await b.store.deleteTransaction(own("2027-03-05"));
    await b.look();
    eq(`${b.entries("2027-03-02")} | ${b.balance()} | ${b.asks()}${b.says(march()).join()}`, `03-06 NETFLIX.COM 699, 03-10 TEA 20 | ${ONE}`, "the recurring one is deleted: the bank's stays, and nothing is said or added");
  }
  {
    const b = await start();
    await b.store.deleteTransaction(row(b));
    await b.look();
    eq(`${b.entries("2027-03-02")} | ${b.balance()} | ${b.asks()}${b.says(march()).join()}`, `03-05 Netflix 699, 03-10 TEA 20 | ${ONE}`, "the bank's one is deleted: the same");
  }
  {
    const b = await start();
    await b.store.answerRecurringStray(own("2027-03-05"), "delete", row(b));
    await b.look();
    eq(`${b.entries("2027-03-02")} | ${b.balance()} | ${b.asks()}${b.says(march()).join()}`, `03-06 NETFLIX.COM 699, 03-10 TEA 20 | ${ONE}`, '"Yes, the same" under Transactions: the same');
  }
  {
    const b = await start();
    await b.store.answerRecurringStray(own("2027-03-05"), "keep", row(b));
    await b.look();
    eq(`${b.balance()} | ${b.asks()}${b.says(march()).join()}`, "96784 | ", "another payment: both stay, and no later file says anything: 100,000 - 2 x 649 - 2 x 699 - 520");
  }
  {
    const b = await netflix();
    await b.brings(march());
    eq(b.says(march()).join(), ["Maybe here twice: Netflix, \u20B9649 on Mar 5, 2027", "The file has NETFLIX.COM, \u20B9699 on Mar 6, 2027, which is here as an entry of its own.", `Both count now. If they are one payment, delete the recurring one under Transactions. ${PRICE}`].join("\n"), "with another amount the bank's is the right one");
    await b.store.deleteTransaction(own("2027-03-05"));
    await b.look();
    eq(`${b.entries("2027-03-02")} | ${b.balance()} | ${b.asks()}${b.says(march()).join()}`, `03-06 NETFLIX.COM 699, 03-10 TEA 20 | ${ONE}`, "one entry");
  }
}

{
  // Another entry of the same amount is here already, and the file has one with the name.
  const b = await netflix();
  const cardRow: Row[] = [["2027-03-04", "CARD 4411", -649]];
  await b.brings(cardRow, DIFFERENT);
  const rule: RecurringRule = { ...b.state.recurring[0]!, settled: undefined };
  await b.adapter!.batch([{ collection: "recurring", op: "put", value: rule }]);
  const c = new Book(await createPortfolioStore(b.adapter!), TODAY, b.adapter);
  eq(c.missing([...cardRow, ...march()]).map((m) => `${m.row?.note} ${m.here ?? false}`).join(), "NETFLIX.COM false", "the row with the name is pointed at, not the nearer one without");
}

section("[booked later] six days after it is due, with its name");
{
  const file = (day: string, note = "UPI RENT MR RAO"): Row[] => [["2027-02-05", "SHOP", -500], [day, note, -25_000], ["2027-02-20", "TEA", -20]];
  const rent = async (over: Parameters<typeof ruleOf>[3] = {}): Promise<Book> => {
    const b = await Book.on("2027-02-20");
    await b.rule(ruleOf("Rent", 25_000, "2027-02-01", over));
    return b;
  };
  const b = await rent();
  eq(b.alike(file("2027-02-07")), "UPI RENT MR RAO 02-07 = Rent 02-01", "asked whether it is the same");
  await b.brings(file("2027-02-07"), SAME);
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "02-01 Rent 25000*, 02-05 SHOP 500, 02-20 TEA 20 | 74480 | ", "one entry: 100,000 - 25,000 - 520");
  eq(`${b.alike(file("2027-02-07"))}${b.says(file("2027-02-07")).join()}`, "", "and the next file knows it");
  eq(b.alike(file("2027-02-11")), "", "(that row is another one)");
  const r = await rent();
  eq(r.alike(file("2027-02-11")), "UPI RENT MR RAO 02-11 = Rent 02-01", "ten days");
  eq(r.alike(file("2027-02-12")), "", "eleven: not");
  // The bank's words are often a person's name, so the amount alone will do for a payment that is late.
  eq(r.alike(file("2027-02-07", "UPI MR RAO")), "UPI MR RAO 02-07 = Rent 02-01", "six days without its name: asked as well");
  eq(`${r.alike(file("2027-02-11", "UPI MR RAO"))} / ${r.alike(file("2027-02-12", "UPI MR RAO"))}`, "UPI MR RAO 02-11 = Rent 02-01 / ", "ten days, and eleven: not");
  eq(r.alike(file("2027-02-05", "UPI MR RAO")), "UPI MR RAO 02-05 = Rent 02-01", "four days, with the amount alone, as before");
  const weekly = await rent({ every: "week", end: "2027-02-01" });
  eq(["04", "07", "08"].map((d) => weekly.alike(file(`2027-02-${d}`))).join(" / "), "UPI RENT MR RAO 02-04 = Rent 02-01 / UPI RENT MR RAO 02-07 = Rent 02-01 / ", "one that is weekly: three days, and six, but not a week");
  const typed = await Book.on("2027-02-20");
  await typed.type(typedBy("Rent", "2027-02-01", 25_000));
  eq(typed.alike(file("2027-02-07")), "", "an entry that is no recurring payment: as before");
  await typed.rule(ruleOf("Rent", 25_000, "2027-02-01"));
  await typed.store.answerRecurring("recurring:rent", "2027-02-01", { same: "Rent" });
  eq(typed.alike(file("2027-02-07")), "UPI RENT MR RAO 02-07 = Rent 02-01", "one that the rule names as its payment");
}

section("[booked later] without its name");
{
  // 100,000, the rent of 25,000 on December 1, and the bank takes it on the 7th.
  const file: Row[] = [["2026-12-02", "BIG BAZAAR", -400], ["2026-12-07", "NEFT-R SHARMA-8812", -25_000], ["2026-12-13", "SWIGGY", -300]];
  const start = async (today = "2026-12-14"): Promise<Book> => {
    const b = await Book.on(today);
    await b.rule(ruleOf("Rent", 25_000, "2026-12-01"));
    return b;
  };
  const b = await start();
  eq(`${b.alike(file)} | ${b.says(file).join()}`, "NEFT-R SHARMA-8812 12-07 = Rent 12-01 | ", "asked, and nothing is said to be missing");
  await b.brings(file, SAME);
  eq(`${b.entries("2026-12-01")} | ${b.balance()} | ${b.asks()}`, "12-01 Rent 25000*, 12-02 BIG BAZAAR 400, 12-13 SWIGGY 300 | 74300 | ", "the same: 100,000 - 25,000 - 700");
  const no = await start();
  await no.brings(file, DIFFERENT);
  eq(`${no.balance()} | ${no.asks()}`, "49300 | ", "another payment: both count, and Transactions doesn't ask it again");
  // Without the review's question, as when the file came in first.
  const first = await Book.on("2026-12-14");
  await first.brings(file);
  await first.rule(ruleOf("Rent", 25_000, "2026-12-01"));
  eq(`${first.balance()} | ${first.asks()}`, "74300 | ask Rent 2026-12-01", "the file came first: asked before the payment is added");
  await first.store.answerRecurring("recurring:rent", "2026-12-01", { same: first.state.transactions.find((t) => t.amount === 25_000)!.id });
  eq(`${first.balance()} | ${first.asks()}`, "74300 | ", "…and it is the payment");
  const typed = await Book.on("2026-12-14");
  await typed.type(typedBy("R Sharma", "2026-12-07", 25_000));
  await typed.rule(ruleOf("Rent", 25_000, "2026-12-01"));
  eq(`${typed.balance()} | ${typed.asks()}`, "50000 | ", "typed by hand six days later, in other words: another payment");

  // Up to ten days before or after, and only what nothing nearer has.
  const at = (day: string, note = "NEFT-R SHARMA-8812"): Row => [`2026-12-${day}`, note, -25_000];
  const late = await Book.on("2026-12-31");
  await late.rule(ruleOf("Rent", 25_000, "2026-12-15"));
  eq(["04", "05", "25", "26"].map((d) => late.alike([["2026-12-02", "SHOP", -400], at(d)])).join(" / "), " / NEFT-R SHARMA-8812 12-05 = Rent 12-15 / NEFT-R SHARMA-8812 12-25 = Rent 12-15 / ", "ten days before and ten after, and not eleven");
  eq(late.alike([at("18", "MR RAO"), at("21")]), "MR RAO 12-18 = Rent 12-15", "a row that is three days off has it, not one that is six");
  await late.type(typedBy("Deposit for the flat", "2026-12-24", 25_000));
  eq(late.alike([["2026-12-02", "SHOP", -400], at("23")]), "NEFT-R SHARMA-8812 12-23 = Deposit for the flat 12-24", "the row is nearer to another entry: that one's");
  eq(late.alike([["2026-12-02", "SHOP", -400], ["2026-12-21", "NEFT-R SHARMA-8812", 25_000]]) + late.alike([["2026-12-02", "SHOP", -400], ["2026-12-20", "SALE", -2_500]]), "", "money in, or another amount: not");
}
for (const days of [5, 6]) {
  // Every week from January 4 to 18, and the bank takes each payment days later: nearer to the next one's day.
  const b = await Book.on("2027-01-30");
  await b.rule(ruleOf("Gym", 300, "2027-01-04", { every: "week", end: "2027-01-18" }));
  const row = (due: number): Row => [`2027-01-${String(due + days).padStart(2, "0")}`, "UPI 4471", -300];
  const file: Row[] = [["2027-01-02", "SHOP", -120], row(4), row(11), row(18), ["2027-01-30", "SHOP", -80]];
  const [a, c, e] = file.slice(1, 4).map(([day]) => day.slice(5));
  eq(b.alike(file), `UPI 4471 ${a} = Gym 01-04, UPI 4471 ${c} = Gym 01-11, UPI 4471 ${e} = Gym 01-18`, `every week, ${days} days late: each with the payment before it`);
  await b.brings(file, SAME);
  eq(`${b.balance()} | ${b.asks()}`, "98900 | ", "100,000 - 3 x 300 - 200");
  const first = await Book.on("2027-01-30");
  await first.brings(file);
  await first.rule(ruleOf("Gym", 300, "2027-01-04", { every: "week", end: "2027-01-18" }));
  eq(first.recurring().asks.map((x) => `${x.due.slice(5)} ${x.alike.date.slice(5)}`).join(), `01-04 ${a},01-11 ${c},01-18 ${e}`, "the file came first: asked in the same step");
  for (const { due, alike } of first.recurring().asks) await first.store.answerRecurring("recurring:gym", due, { same: alike.id });
  eq(`${first.balance()} | ${first.asks()}`, "98900 | ", "…and the same three payments");
}

{
  // Every week, from January 4 to 11. The file came first: one on its day, and the next one a day early.
  const b = await Book.on("2027-01-16");
  await b.brings([["2027-01-04", "UPI 4471", -300], ["2027-01-10", "UPI 4471", -300]]);
  await b.rule(ruleOf("Gym", 300, "2027-01-04", { every: "week", end: "2027-01-11" }));
  eq(b.recurring().asks.map((x) => `${x.due.slice(5)} ${x.alike.date.slice(5)}`).join(), "01-04 01-04,01-11 01-10", "the first one has its row, so the second row stays with the second one");
  // Three weeks. The first row is four days late, and nearer to the second payment, for which the bank took more.
  const cost = await Book.on("2027-03-31");
  await cost.rule(ruleOf("Gym", 300, "2027-03-01", { every: "week", end: "2027-03-15" }));
  const weeks: Row[] = [["2027-02-27", "SHOP", -100], ["2027-03-05", "UPI 1", -300], ["2027-03-10", "GYM", -320], ["2027-03-15", "UPI 2", -300], ["2027-03-30", "TEA", -20]];
  eq(cost.alike(weeks), "UPI 2 03-15 = Gym 03-15, UPI 1 03-05 = Gym 03-01", "a bank isn't three days early every week");
  // The app came first, and the bank takes both five days late and more: the 6th and 7th for the 1st and 8th.
  const late = await Book.on("2027-02-20");
  await late.rule(ruleOf("Gym", 300, "2027-02-01", { every: "week", end: "2027-02-08" }));
  const file: Row[] = [["2027-02-01", "SHOP", -100], ["2027-02-06", "UPI 4471", -300], ["2027-02-07", "UPI 4471", -300], ["2027-02-19", "TEA", -20]];
  eq(late.alike(file), "UPI 4471 02-07 = Gym 02-08, UPI 4471 02-06 = Gym 02-01", "both rows have a payment");
  await late.brings(file, SAME);
  eq(late.balance(), 99_280, "100,000 - 2 x 300 - 120");
}
{
  // Every week again. The second payment was typed two days before it was due, and the bank takes the first one six days
  // late, a day after that. Then each row belongs to the payment before the nearest one.
  const b = await Book.on("2027-01-30");
  await b.type(typedBy("Gym by card", "2027-01-09", 300));
  await b.rule(ruleOf("Gym", 300, "2027-01-04", { every: "week", end: "2027-01-18" }));
  await b.store.answerRecurring("recurring:gym", "2027-01-11", { same: "Gym by card" });
  await b.look();
  const file: Row[] = [["2027-01-02", "SHOP", -120], ["2027-01-10", "UPI 4471", -300], ["2027-01-11", "UPI 4471", -300], ["2027-01-18", "UPI 4471", -300], ["2027-01-30", "SHOP", -80]];
  eq(b.alike(file), "UPI 4471 01-18 = Gym 01-18, UPI 4471 01-10 = Gym 01-04, UPI 4471 01-11 = Gym by card 01-09", "six days late, beside one that was typed early: no row is left over");
  await b.brings(file, SAME);
  eq(b.balance(), 98_900, "100,000 - 3 x 300 - 200");
  const less = await Book.on("2027-01-30");
  await less.rule(ruleOf("Gym", 300, "2027-01-04", { every: "week", end: "2027-01-18" }));
  eq(less.alike([["2027-01-02", "SHOP", -120], ["2027-01-11", "UPI 4471", -300], ["2027-01-18", "UPI 4471", -300], ["2027-01-30", "SHOP", -80]]), "UPI 4471 01-11 = Gym 01-11, UPI 4471 01-18 = Gym 01-18", "on time, and the first one was never taken: nothing moves");
}

{
  // The same at the end of a file: the bank's row for the typed one is in the next file.
  const b = await Book.on("2027-01-26");
  await b.type(typedBy("Gym by card", "2027-01-23", 300));
  await b.rule(ruleOf("Gym", 300, "2027-01-18", { every: "week", end: "2027-01-25" }));
  await b.store.answerRecurring("recurring:gym", "2027-01-25", { same: "Gym by card" });
  await b.look();
  const first: Row[] = [["2027-01-02", "SHOP", -120], ["2027-01-24", "UPI 4471", -300], ["2027-01-26", "FUEL", -50]];
  eq(`${b.alike(first)} | ${b.missing(first, SAME).length}`, "UPI 4471 01-24 = Gym 01-18 | 0", "the row goes to the one that is due a week, as the typed one can still come");
  await b.brings(first, SAME);
  await b.open("2027-02-05");
  const second: Row[] = [["2027-01-28", "TAXI", -30], ["2027-01-29", "UPI 4471", -300], ["2027-02-05", "TEA", -20]];
  eq(b.alike(second), "UPI 4471 01-29 = Gym by card 01-23", "and in the next file it does");
  await b.brings(second, SAME);
  eq(b.balance(), 99_180, "100,000 - 2 x 300 - 220");
}

/** "Rent 01-31 for UPI/RAVI KUMAR 8400 01-31": what isn't in the file, and the row that is pointed at. */
const named = (b: Book, rows: Row[], over: Partial<ReviewState> = {}): string =>
  b.missing(rows, over).map((m) => `${m.name} ${m.entry.date.slice(5)}${m.row ? ` for ${m.row.note} ${m.row.amount} ${m.row.date.slice(5)}` : ""}`).join(", ");
/** The bank's file of a month: something on the 2nd and on the 28th, and `more`. */
const monthOf = (month: string, ...more: Row[]): Row[] => [[`${month}-02`, `SHOP ${month}`, -100], [`${month}-28`, `FUEL ${month}`, -50], ...more];

section("[a file for each month] a payment of its last days is looked for in the next one");
{
  // The rent of 8,000 on the last day, and since December the bank takes 8,400 for it in other words.
  const b = await Book.on("2026-12-31");
  await b.rule(ruleOf("Rent", 8_000, "2026-12-31"));
  const says: string[] = [];
  for (const [month, day] of [["2026-12", "31"], ["2027-01", "31"], ["2027-02", "28"], ["2027-03", "31"]] as const) {
    await b.open(`${month}-${day}`);
    const file = monthOf(month, [`${month}-${day}`, "UPI/RAVI KUMAR", -8_400]);
    says.push(named(b, file) || "nothing");
    await b.brings(file);
  }
  eq(says.join(" | "), "nothing | Rent 12-31 | Rent 01-31 | Rent 02-28", "each is named once, in the file after it: there the bank can still have it");
}
{
  // Due on the 31st, and booked on February 5 or 6 for the same amount, without the name.
  for (const day of ["05", "06"]) {
    const b = await Book.on("2027-01-31");
    await b.rule(ruleOf("Rent", 25_000, "2027-01-31"));
    const january = monthOf("2027-01");
    eq(named(b, january) + b.alike(january), "", "January's file says nothing yet");
    await b.brings(january);
    await b.open("2027-02-27");
    const february = monthOf("2027-02", [`2027-02-${day}`, "NEFT R SHARMA 8812", -25_000]);
    eq(`${b.alike(february)} | ${named(b, february)}`, `NEFT R SHARMA 8812 02-${day} = Rent 01-31 | `, `booked on February ${Number(day)}: asked`);
    await b.brings(february, SAME);
    eq(b.balance(), 74_700, "100,000 - 25,000 - 2 x 150");
  }
}
{
  // Due on the 1st, and the first row of the file is the bank's own for it, on the 2nd.
  const b = await Book.on("2027-01-31");
  await b.rule(ruleOf("Rent", 8_000, "2027-01-01"));
  await b.brings([["2026-12-28", "FUEL", -50]]);
  eq(named(b, [["2027-01-02", "UPI/RAVI KUMAR", -8_400], ["2027-01-28", "FUEL", -50]]), "Rent 01-01", "due a day before the file's first row");
}
{
  // How far back: right after the days that the last file spoke for, a month at most.
  const at = async (...before: Row[][]): Promise<string> => {
    const b = await Book.on("2027-03-31");
    await b.rule(ruleOf("Milk", 70, "2026-12-07", { every: "week", end: "2027-03-08" }));
    for (const rows of before) await b.brings(rows, DIFFERENT);
    return b.missing([["2027-03-02", "SHOP", -100], ["2027-03-12", "FUEL", -50]]).map((m) => m.entry.date.slice(5)).join();
  };
  eq(await at(), "03-08", "no earlier file: from the first row on");
  eq(await at([["2027-02-26", "TAXI", -30]]), "03-01,03-08", "the last one ended on February 26, and spoke for the days to the 22nd");
  eq(await at([["2027-02-25", "TAXI", -30]]), "02-22,03-01,03-08", "…on the 25th: to the 21st");
  eq(await at([["2026-12-20", "TAXI", -30]]), "02-01,02-08,02-15,02-22,03-01,03-08", "months without a file: 31 days back, not all of them");
  eq(await at([["2027-02-20", "TAXI", -30], ["2027-03-02", "SHOP", -100]]), "03-01,03-08", "the last one had the first row of this one, March 2, and spoke for the days to February 26");
  eq(await at([["2027-02-20", "TAXI", -30], ["2027-03-02", "SHOP", -100], ["2027-03-12", "FUEL", -50]]), "03-08", "the same file again: from its first row on");
}
{
  // The last row of January's file is the rent itself, so that file spoke for the days to the 27th.
  const b = await Book.on("2027-01-31");
  await b.rule(ruleOf("Rent", 8_000, "2027-01-31"));
  await b.rule(ruleOf("School", 500, "2027-01-25"));
  await b.brings([["2027-01-02", "SHOP", -100], ["2027-01-31", "RENT", -8_000]], SAME);
  await b.open("2027-02-28");
  eq(named(b, [["2027-02-02", "SHOP", -100], ["2027-02-22", "FUEL", -50]]), "", "February's says nothing of January 25");
}
{
  // Another account's file says nothing about this one's days.
  const b = await Book.on("2027-02-28", [account("Bank"), account("Till")]);
  await b.rule(ruleOf("Rent", 8_000, "2027-01-31"));
  await b.brings([["2027-01-28", "FUEL", -50]], {}, "Till");
  eq(named(b, monthOf("2027-02")), "", "the only earlier file was another account's");
}
{
  // Nothing is said when the bank has every payment, 0 to 3 days late, with a file for each month.
  const wrong: string[] = [];
  for (const due of [26, 27, 28, 29, 30, 31, 1, 2]) for (const late of [0, 1, 2, 3]) {
    const start = due > 2 ? `2026-10-${due}` : `2026-11-0${due}`;
    const b = await Book.on("2026-10-02");
    await b.rule(ruleOf("Rent", 8_000, start));
    const booked = [0, 1, 2, 3, 4].map((n) => {
      const on = new Date(Date.UTC(2026, Number(start.slice(5, 7)) - 1 + n + 1, 0)).getUTCDate();
      return new Date(Date.UTC(2026, Number(start.slice(5, 7)) - 1 + n, Math.min(due, on) + late)).toISOString().slice(0, 10);
    });
    for (const month of ["2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]) {
      const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
      await b.open(end);
      const rows = monthOf(month, ...booked.filter((d) => d.startsWith(month)).map((d): Row => [d, "UPI/RAVI KUMAR", -8_000]));
      const says = named(b, rows, SAME);
      if (says) wrong.push(`due on ${due}, ${late} late, ${month}: ${says}`);
      await b.brings(rows, SAME);
    }
  }
  eq(wrong.join("; "), "", "due on the 26th to the 2nd, booked 0 to 3 days later: 160 files, and nothing is named");
}

section("[taken early] before the day it is due, in the bank's own words");
{
  // A salary of 50,000 due on January 31, and paid on the 24th.
  const file = monthOf("2027-01", ["2027-01-24", "NEFT ACME PVT LTD", 50_000]);
  const on = async (day: string): Promise<Book> => {
    const b = await Book.on(day);
    await b.rule(ruleOf("Salary", 50_000, "2027-01-31", { type: "income" }));
    return b;
  };
  const b = await on("2027-02-02");
  eq(`${b.alike(file)} | ${named(b, file, SAME)}`, "NEFT ACME PVT LTD 01-24 = Salary 01-31 | ", "the file is read after it was due: asked");
  await b.brings(file, SAME);
  eq(`${b.balance()} | ${b.asks()}`, "149850 | ", "once: 100,000 + 50,000 - 150");
  const before = await on("2027-01-28");
  eq(before.alike(file), "", "read on January 28: nothing is due yet");
  await before.brings(file);
  await before.open("2027-01-30");
  eq(`${before.balance()} | ${before.asks()}`, "149850 | ", "…nor on the 30th");
  await before.open("2027-01-31");
  eq(`${before.balance()} | ${before.asks()}`, "149850 | ask Salary 2027-01-31", "its day comes: asked before it is added");
  await before.store.answerRecurring("recurring:salary", "2027-01-31", { same: before.state.transactions.find((t) => t.amount === 50_000)!.id });
  await before.open("2027-02-27");
  eq(`${before.balance()} | ${before.asks()} | ${named(before, monthOf("2027-02"))}`, "149850 |  | ", "the row is the payment, and February's file doesn't miss it");
}
{
  // Of a file's row only: ten days before, not eleven. What a person typed is another payment from five days on.
  const asked = async (day: string, typed: boolean): Promise<string> => {
    const b = await Book.on("2027-01-14");
    if (typed) await b.type(typedBy("Films", day, 649));
    else await b.brings([[day, "UPI 4471", -649]]);
    await b.open("2027-01-15");
    await b.rule(ruleOf("Netflix", 649, "2027-01-15"));
    return `${b.asks() ? "asked" : "added"} ${b.balance()}`;
  };
  eq([await asked("2027-01-05", false), await asked("2027-01-04", false), await asked("2027-01-11", true), await asked("2027-01-10", true)].join(), "asked 99351,added 98702,asked 99351,added 98702", "before the payment is added");
}
{
  // Every payment once, whatever day the bank takes it on: 10 days before it is due to 10 after. Due on the 1st, the
  // 15th or the last day, three times, 8,000 each. The file is read every 31, 15 or 10 days, with the days since the last
  // one, so before a payment is due as well. Each question is answered by what the row is, and there is one for each payment.
  const wrong: string[] = [];
  let asked = 0;
  for (const dues of [["2027-01-01", "2027-02-01", "2027-03-01"], ["2027-01-15", "2027-02-15", "2027-03-15"], ["2027-01-31", "2027-02-28", "2027-03-31"]]) for (let off = -10; off <= 10; off++) for (const every of [31, 15, 10]) {
    const taken = dues.map((due, i): Row => [addDaysIso(due, off), `UPI ${i}`, -8_000]);
    const b = await Book.on("2026-12-15");
    await b.rule(ruleOf("Rent", 8_000, dues[0]!, { end: dues[2]! }));
    const says = (what: string): void => void wrong.push(`due on ${dues[0]!.slice(8)}, ${off} days, read every ${every}: ${what}`);
    const answered = async (): Promise<void> => {
      for (let ask; (ask = b.recurring().asks[0]); await b.look()) {
        asked++;
        if (ask.alike.note !== `UPI ${dues.indexOf(ask.due)}`) says(`${ask.due} is asked about with ${ask.alike.note}`);
        await b.store.answerRecurring("recurring:rent", ask.due, { same: ask.alike.id });
      }
    };
    for (let last = "2026-12-15"; last < "2027-04-15"; ) {
      const day = addDaysIso(last, every);
      await b.open(day);
      await answered();
      const file = [[addDaysIso(last, 1), `SHOP ${day}`, -10] as Row, ...taken.filter(([d]) => d > last && d <= day)];
      for (const m of lookAlikes(b.plan(file), answers())) {
        asked++;
        if (m.row.note !== `UPI ${dues.indexOf(m.stored.date)}`) says(`${m.row.note} is asked about with ${m.stored.date}`);
      }
      await b.brings(file, SAME);
      await answered();
      last = day;
    }
    const files = b.state.transactions.filter((t) => t.note?.startsWith("SHOP")).length;
    if (b.balance() !== 76_000 - files * 10 || b.recurring().strays.length > 0) says(`${b.balance()} with ${files} files, ${b.asks()}`);
  }
  eq(wrong.slice(0, 4).join("; "), "", `189 books of three payments: 100,000 - 3 x 8,000 in each (${wrong.length} wrong)`);
  eq(asked, 567, "each payment is asked about once");
}
{
  // Two payments of one amount, 14 days apart, and each row can be either. What is nearer goes first, and at the same
  // distance the row that is late.
  const b = await Book.on("2027-01-31");
  await b.rule(ruleOf("Rent", 25_000, "2027-01-01"));
  await b.rule(ruleOf("Parents", 25_000, "2027-01-15"));
  const file = monthOf("2027-01", ["2027-01-08", "NEFT 1", -25_000]);
  eq(b.alike(file), "NEFT 1 01-08 = Rent 01-01", "seven days after one and seven before the other: the one that was due");
  const first = await Book.on("2027-01-31");
  await first.brings(file);
  await first.rule(ruleOf("Parents", 25_000, "2027-01-15"));
  await first.rule(ruleOf("Rent", 25_000, "2027-01-01"));
  eq(first.recurring().asks.map((a) => a.rule.name).join(), "Rent,Parents", "(the file first: both wait for the answer)");
  await first.type({ ...typedBy("x", "2027-01-01", 25_000), id: "recurring:rent:2027-01-01", note: "Rent" });
  await first.type({ ...typedBy("y", "2027-01-15", 25_000), id: "recurring:parents:2027-01-15", note: "Parents" });
  eq(first.asks(), "stray Rent 2027-01-01 alike", "…and with both there, the same one is asked about");
}
{
  // The file first. One in the bank's own words is five days late, and one with the name seven.
  const b = await Book.on("2027-01-31");
  await b.brings(monthOf("2027-01", ["2027-01-06", "NEFT 1", -25_000], ["2027-01-08", "RENT JAN", -25_000]));
  await b.rule(ruleOf("Rent", 25_000, "2027-01-01"));
  eq(b.recurring().asks[0]?.alike.note, "RENT JAN", "the name says more than the days");
}

section("[two rules of one amount] rows without a name, and nearer to the other rule's day");
{
  // 649 each, due on March 25 and April 3. The bank takes them on March 30 and April 9.
  const two = async (): Promise<Book> => {
    const b = await Book.on("2027-04-14");
    await b.rule(ruleOf("Gym", 649, "2027-03-25", { end: "2027-03-25" }));
    await b.rule(ruleOf("Films", 649, "2027-04-03", { end: "2027-04-03" }));
    return b;
  };
  const file = (first: string, ...more: Row[]): Row[] => [["2027-03-20", "SHOP", -100], ["2027-03-30", first, -649], ...more];
  const b = await two();
  eq(b.alike(file("UPI 1", ["2027-04-09", "UPI 2", -649])), "UPI 1 03-30 = Gym 03-25, UPI 2 04-09 = Films 04-03", "each row has a payment");
  await b.brings(file("UPI 1", ["2027-04-09", "UPI 2", -649]), SAME);
  eq(b.balance(), 98_602, "100,000 - 2 x 649 - 100");
  const c = await two();
  eq(c.alike(file("UPI 1", ["2027-04-02", "TEA", -20])), "UPI 1 03-30 = Gym 03-25", "a file that ends on April 2: the next one has the other payment");
  eq(c.alike(file("FILMS", ["2027-04-09", "UPI 2", -649])), "FILMS 03-30 = Films 04-03", "a row with the name stays with its rule");
  // Both are due in the last days of the file, so the next one can still have a row for either.
  const end = async (first: string, second: string, ...days: string[]): Promise<string> => {
    const b = await Book.on("2027-03-31");
    await b.rule(ruleOf("Gym", 649, first, { end: first }));
    await b.rule(ruleOf("Films", 649, second, { end: second }));
    return b.alike([...days.map((d, i): Row => [d, `UPI ${i + 1}`, -649]), ["2027-03-31", "TEA", -20]]);
  };
  eq(await end("2027-03-28", "2027-03-29", "2027-03-22"), "UPI 1 03-22 = Gym 03-28", "one row, six days before one and seven before the other: the nearer one keeps it");
  eq(await end("2027-03-25", "2027-03-30", "2027-03-16", "2027-03-29"), "UPI 2 03-29 = Films 03-30, UPI 1 03-16 = Gym 03-25", "two rows: neither is left over");
  // A rent has a row five days before its day and one five days after.
  const either = await Book.on("2027-04-14");
  await either.rule(ruleOf("Rent", 8_000, "2027-03-20", { end: "2027-03-20" }));
  eq(either.alike([["2027-03-15", "UPI 1", -8_000], ["2027-03-25", "UPI 2", -8_000], ["2027-04-12", "TEA", -20]]), "UPI 2 03-25 = Rent 03-20", "the later one, as a bank is late more often than early");
  // Each is taken on any day from nine before it is due to nine after. Said to be the same, both count once.
  const wrong: string[] = [];
  for (const due of [11, 14, 17, 20, 23]) for (let gym = -9; gym <= 9; gym += 3) for (let films = -9; films <= 9; films += 3) {
    const any = await Book.on("2027-04-14");
    await any.rule(ruleOf("Gym", 649, "2027-03-10", { end: "2027-03-10" }));
    await any.rule(ruleOf("Films", 649, `2027-03-${due}`, { end: `2027-03-${due}` }));
    await any.brings([["2027-02-20", "SHOP", -100], [addDaysIso("2027-03-10", gym), "UPI 1", -649], [addDaysIso(`2027-03-${due}`, films), "UPI 2", -649], ["2027-04-12", "TEA", -20]], SAME);
    if (any.balance() !== 98_582) wrong.push(`Films on the ${due}th, ${gym} and ${films} days off: ${any.balance()}`);
  }
  eq(wrong.slice(0, 4).join("; "), "", `245 books: 100,000 - 2 x 649 - 120 (${wrong.length} wrong)`);
}

section("[it is this one] another row can be as far off as the one that is asked about");
{
  // Rent of 25,000 on March 1. The nearer row is something else.
  for (const [meera, sharma] of [["2027-02-25", "2027-03-06"], ["2027-03-03", "2027-02-22"]] as const) {
    const b = await Book.on("2027-03-20");
    await b.rule(ruleOf("Rent", 25_000, "2027-03-01"));
    const file: Row[] = [["2027-02-20", "SHOP", -100], [meera, "NEFT MEERA", -25_000], [sharma, "NEFT R SHARMA", -25_000], ["2027-03-15", "TEA", -20]];
    const plan = b.plan(file);
    const [is] = lookAlikes(plan, answers());
    eq(`${is!.row.note} = ${is!.stored.note}, or ${is!.others.map((t) => t.note).join()}`, "NEFT MEERA = Rent, or NEFT R SHARMA", `${meera.slice(5)} is asked about, and ${sharma.slice(5)} is offered`);
    if (is!.others[0]) await b.brings(file, itIsThisOne(plan, answers(), is!.n, is!.others[0]));
    eq(`${b.balance()} | ${b.settled()}${b.asks()}`, "49880 | {}", "100,000 - 25,000 - 25,000 - 120");
  }
  // Every week: four days before to six after.
  const b = await Book.on("2027-03-20");
  await b.rule(ruleOf("Gym", 300, "2027-03-01", { every: "week", end: "2027-03-01" }));
  const others = (day: string): string => lookAlikes(b.plan([["2027-03-01", "UPI 1", -300], [day, "UPI 2", -300]]), answers())[0]!.others.map((t) => t.date.slice(5)).join();
  eq(["2027-02-24", "2027-02-25", "2027-03-07", "2027-03-08"].map(others).join(" / "), " / 02-25 / 03-07 / ", "every week: four days before to six after");
  // An entry that is no recurring payment: four days, as the question.
  const typed = await Book.on("2027-03-20");
  await typed.type(typedBy("Films", "2027-03-01", 300));
  eq(["2027-02-24", "2027-02-25", "2027-03-05", "2027-03-06"].map((day) => lookAlikes(typed.plan([["2027-03-01", "UPI 1", -300], [day, "UPI 2", -300]]), answers())[0]!.others.map((t) => t.date.slice(5)).join()).join(" / "), " / 02-25 / 03-05 / ", "one that is typed by hand: four days");
}

section("[on another day] the same amount, too far off to be asked about");
{
  // Rent on the 15th. The bank has 25,000 on a day that can't be told to be it.
  const b = await Book.on("2027-01-31");
  await b.rule(ruleOf("Rent", 25_000, "2027-01-15"));
  const file = (...days: string[]): Row[] => monthOf("2027-01", ...days.map((d): Row => [`2027-01-${d}`, "NEFT R SHARMA", -25_000]));
  eq(["26", "04", "30", "31"].map((d) => named(b, file(d))).join(" / "), "Rent 01-15 for NEFT R SHARMA 25000 01-26 / Rent 01-15 for NEFT R SHARMA 25000 01-04 / Rent 01-15 for NEFT R SHARMA 25000 01-30 / Rent 01-15", "eleven days later, eleven before, fifteen at most");
  eq(named(b, file("27", "04")), "Rent 01-15 for NEFT R SHARMA 25000 01-04", "the nearer one of two");
  eq(["05", "25"].map((d) => `${b.alike(file(d))}: ${named(b, file(d), SAME)}`).join(" / "), "NEFT R SHARMA 01-05 = Rent 01-15:  / NEFT R SHARMA 01-25 = Rent 01-15: ", "ten days off is asked about, and then nothing is missing");
  eq(named(b, file("20", "27"), SAME), "", "one that is the payment, and another one: nothing is missing");
  const rows = file("27");
  /** The review with the rows of `dates` left out. */
  const without = (book: Book, of: Row[], ...dates: string[]): Partial<ReviewState> => {
    const plan = book.plan(of);
    return { leaveOut: new Set(plan.transactions.filter((t) => dates.includes(t.date)).map((t) => plan.rowOf.get(t.id)!)) };
  };
  eq(named(b, rows, without(b, rows, "2027-01-27")), "", "left out, as the notice says: the file has the payment, and it counts once");
  eq(named(b, file("20"), without(b, file("20"), "2027-01-20")), "", "…also one that was asked about");
  eq(named(b, file("27", "04"), without(b, file("27", "04"), "2027-01-04")), "Rent 01-15 for NEFT R SHARMA 25000 01-27", "one of two left out: the other one comes in, and may be the payment as well");
  eq(named(b, file("31"), without(b, file("31"), "2027-01-31")), "Rent 01-15", "one that is sixteen days off says nothing about it");
  await b.brings(rows, without(b, rows, "2027-01-27"));
  eq(b.balance(), 74_850, "and it counts once: 100,000 - 25,000 - 150");
  await b.type(typedBy("Deposit", "2027-01-26", 25_000));
  eq(named(b, file("27")), "Rent 01-15", "one that is another entry isn't either");
  // Nor one that is here already, as another entry that a file brought in.
  await b.brings([["2027-01-26", "DEPOSIT 7", -25_000]], DIFFERENT);
  eq(named(b, [...monthOf("2027-01"), ["2027-01-26", "DEPOSIT 7", -25_000]]), "Rent 01-15", "nor is one that came in before");
  // Two payments of one amount, and one row that can be either.
  const two = await Book.on("2027-01-31");
  await two.rule(ruleOf("Rent", 25_000, "2027-01-15"));
  await two.rule(ruleOf("School", 25_000, "2027-01-16"));
  eq(named(two, file("27")), "School 01-16 for NEFT R SHARMA 25000 01-27, Rent 01-15", "a row is pointed at once, for the nearer one");
  eq(named(two, file("27"), without(two, file("27"), "2027-01-27")), "Rent 01-15", "…and left out, it is one of the two payments, not both");
  eq(named(two, file("27", "28"), without(two, file("27", "28"), "2027-01-27", "2027-01-28")), "", "two rows left out are both");
  // A salary that comes twelve days early.
  const early = await Book.on("2026-12-10");
  await early.rule(ruleOf("Salary", 90_000, "2026-12-01", { type: "income" }));
  const pay: Row[] = [["2026-11-15", "SHOP", -100], ["2026-11-19", "ACME PAYROLL", 90_000], ["2026-12-09", "FUEL", -50]];
  eq(named(early, pay), "Salary 12-01 for ACME PAYROLL 90000 11-19", "on November 19 for December 1: pointed at");
  eq(named(early, pay, without(early, pay, "2026-11-19")), "", "…and nothing is said once that row is left out");
  await early.brings(pay, without(early, pay, "2026-11-19"));
  eq(early.balance(), 189_850, "it counts once: 100,000 + 90,000 - 150");
  // Money that came in isn't the rent.
  eq(named(b, monthOf("2027-01", ["2027-01-26", "R SHARMA", 25_000])), "Rent 01-15", "money in isn't pointed at");
  // A row in the file's last days has a payment of its own to come.
  const soon = await Book.on("2027-01-31");
  await soon.rule(ruleOf("Rent", 25_000, "2027-01-29"));
  eq(named(soon, monthOf("2027-01", ["2027-01-18", "NEFT R SHARMA", -25_000])), "", "a payment of the last days isn't named for one that is eleven days off");
  eq(soon.alike(monthOf("2027-01", ["2027-01-19", "NEFT R SHARMA", -25_000])), "NEFT R SHARMA 01-19 = Rent 01-29", "ten days off is asked about, also for a payment of the last days");
}

section("[two of one amount] the name goes before the days");
{
  const b = await Book.on("2027-02-20");
  await b.rule(ruleOf("Music", 649, "2027-02-03"));
  await b.rule(ruleOf("Films", 649, "2027-02-06"));
  const file: Row[] = [["2027-02-06", "MUSIC APP", -649], ["2027-02-07", "FILMS CO", -649], ["2027-02-20", "TEA", -20]];
  eq(b.alike(file), "FILMS CO 02-07 = Films 02-06, MUSIC APP 02-06 = Music 02-03", "Music is three days late, on the day of Films");
  await b.brings(file, SAME);
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "02-03 Music 649*, 02-06 Films 649*, 02-20 TEA 20 | 98682 | ", "100,000 - 2 x 649 - 20");
}

section("[two of one amount] an entry typed by hand beside the payment (BUG-181, BUG-188)");
for (const typedFirst of [false, true]) {
  const says = typedFirst ? "typed first" : "the payment first";
  /** A rule and a typed entry of one amount, on one day or close, and the person said before that they are two. */
  const two = async (day: string, today: string, rule: string, note: string, amount: number, typedOn = day): Promise<Book> => {
    const b = await Book.on(today);
    const type = (): Promise<void> => b.type(typedBy("typed", typedOn, amount, { note }));
    if (typedFirst) await type();
    await b.rule(ruleOf(rule, amount, day));
    if (typedFirst) await b.store.answerRecurring(b.state.recurring[0]!.id, day, "add");
    else {
      await type();
      await b.store.answerRecurringStray(own(day, b.state.recurring[0]!.id), "keep");
    }
    await b.look();
    eq(`${b.balance()} | ${b.asks()}`, `${100_000 - 2 * amount} | `, `(${says}: both are there, and nothing is asked)`);
    return b;
  };
  {
    // Rent of 25,000 is due on March 1, and 25,000 went to the parents on that day. The bank took the rent on the 2nd.
    const b = await two("2027-03-01", TODAY, "Rent", "Parents", 25_000);
    const file: Row[] = [["2027-03-01", "NEFT PARENTS 7", -25_000], ["2027-03-02", "NEFT SHARMA 88", -25_000], ["2027-03-10", "TEA", -20]];
    eq(b.alike(file), "NEFT PARENTS 7 03-01 = Parents 03-01, NEFT SHARMA 88 03-02 = Rent 03-01", `${says}: each row is asked about with its own entry`);
    await b.brings(file, SAME);
    eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "03-01 Rent 25000*, 03-01 Parents 25000*, 03-10 TEA 20 | 49980 | ", "both are the same: 100,000 - 2 x 25,000 - 20");
  }
  {
    // "SHOP 9" of 1,237 is typed on January 25, the day on which Netflix is due. The bank took Netflix on the 30th.
    const b = await two("2027-01-25", "2027-01-31", "Netflix", "SHOP 9", 1237);
    const file: Row[] = [["2027-01-24", "FUEL", -300], ["2027-01-25", "SHOP 9", -1237], ["2027-01-30", "CARD 5512", -1237]];
    eq(b.alike(file), "SHOP 9 01-25 = SHOP 9 01-25, CARD 5512 01-30 = Netflix 01-25", `${says}: the shop is asked about with the shop, and Netflix with the row that is left`);
    await b.brings(file, SAME);
    eq(b.balance(), 97_226, "100,000 - 2 x 1,237 - 300");
  }
  {
    // No words to go by.
    const b = await two("2027-03-01", TODAY, "Rent", "Parents", 25_000);
    eq(b.alike([["2027-03-01", "NEFT 7", -25_000], ["2027-03-03", "NEFT 88", -25_000], ["2027-03-10", "TEA", -20]]), typedFirst ? "NEFT 7 03-01 = Parents 03-01, NEFT 88 03-03 = Rent 03-01" : "NEFT 7 03-01 = Rent 03-01, NEFT 88 03-03 = Parents 03-01", `${says}: by the days alone, the one that is there longer first`);
    eq(b.alike([["2027-02-26", "TEA", -20], ["2027-03-01", "NEFT RENT 7", -25_000], ["2027-03-03", "NEFT 88", -25_000]]), "NEFT RENT 7 03-01 = Rent 03-01, NEFT 88 03-03 = Parents 03-01", "a row with the name of the recurring payment is asked about with that one");
    eq(b.alike([["2027-02-26", "TEA", -20], ["2027-03-01", "RENT PARENTS FLAT", -25_000]]), "RENT PARENTS FLAT 03-01 = Rent 03-01", "…also when it has the words of the typed one as well");
    await b.type({ ...b.state.transactions.find((t) => t.note === "Rent")!, note: "Sharma" });
    eq(b.alike([["2027-03-01", "NEFT 7", -25_000], ["2027-03-02", "NEFT SHARMA 88", -25_000]]), "NEFT SHARMA 88 03-02 = Sharma 03-01, NEFT 7 03-01 = Parents 03-01", "a payment whose note a person changed goes by that too");
    await b.store.deleteTransaction("typed");
    eq(b.alike([["2027-03-01", "NEFT 7", -25_000], ["2027-03-02", "NEFT SHARMA 88", -25_000]]), "NEFT SHARMA 88 03-02 = Sharma 03-01", "…and before the day");
  }
  {
    // The parents are typed for the day before the rent is due, and the bank has both a day or two later. No words to go
    // by, and by the days each row is nearer to the other one's entry.
    const file: Row[] = [["2027-02-25", "TEA", -20], ["2027-03-01", "NEFT 7", -25_000], ["2027-03-02", "NEFT 88", -25_000], ["2027-03-10", "FUEL", -50]];
    const start = (): Promise<Book> => two("2027-03-01", TODAY, "Rent", "Parents", 25_000, "2027-02-28");
    const b = await start();
    eq(b.alike(file), "NEFT 7 03-01 = Rent 03-01, NEFT 88 03-02 = Parents 02-28", `${says}: asked the wrong way round`);
    await b.brings(file, { ...DIFFERENT, again: group("same") });
    eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "02-25 TEA 20, 02-28 Parents 25000*, 03-01 Rent 25000*, 03-10 FUEL 50 | 49930 | ", "a different payment, twice, and then the same: 100,000 - 2 x 25,000 - 70");
    eq(b.settled(), `{"2027-03-01":"${own("2027-03-01", b.state.recurring[0]!.id)}"}`, "the rent stays the payment of its day");
    const c = await start();
    await c.brings(file, { ...DIFFERENT, again: group("different") });
    eq(`${c.balance()} | ${c.asks()}`, "-70 | ", "other payments, both of them: 100,000 - 4 x 25,000 - 70, and Transactions doesn't ask it once more");
    // Nobody has said yet that the rent is another payment than the parents.
    const d = await Book.on(TODAY);
    await d.rule(ruleOf("Rent", 25_000, "2027-03-01"));
    await d.type(typedBy("typed", "2027-02-28", 25_000, { note: "Parents" }));
    const missing = (over: Partial<ReviewState>, rows = file): string => d.missing(rows, over).map((m) => `${m.name}${m.row ? ` for ${m.row.note}` : ""}`).join();
    eq([{}, { again: group("same") }, { again: group("same", 3) }, { again: group("different") }].map((over) => missing({ ...DIFFERENT, ...over })).join("|"), "||Rent|Rent", "the review names the rent as not in the file once no row is said to be it");
  }
  {
    // The rent is due a day before its row, and the parents are typed for the day after that. No words to go by.
    const b = await two("2027-03-01", TODAY, "Rent", "Parents", 25_000, "2027-03-03");
    eq(b.alike([["2027-03-02", "NEFT SHARMA 88", -25_000], ["2027-03-04", "NEFT 12", -25_000]]), "NEFT SHARMA 88 03-02 = Rent 03-01, NEFT 12 03-04 = Parents 03-03", `${says}: of two that are as near, the earlier one, as the bank is late more often than early`);
    eq(b.alike([["2027-02-28", "TEA", -20], ["2027-03-02", "NEFT SHARMA 88", -25_000]]), "NEFT SHARMA 88 03-02 = Rent 03-01", "…also when the file ends before the other one's row");
  }
}

{
  // Rent of March 1, and the parents typed for the 7th. No words to go by, and too far apart for a question by the app.
  const start = async (): Promise<Book> => {
    const b = await Book.on(TODAY);
    await b.rule(ruleOf("Rent", 25_000, "2027-03-01"));
    await b.type(typedBy("typed", "2027-03-07", 25_000, { note: "Parents" }));
    eq(b.asks(), "", "(nothing is asked)");
    return b;
  };
  const again = (b: Book, rows: Row[]): string => alikeAgain(b.plan(rows), answers(DIFFERENT)).map((m) => `${m.row.note} = ${m.stored.note}`).join();
  const b = await start();
  eq(again(b, [["2027-02-25", "TEA", -20], ["2027-03-07", "NEFT 88", -25_000]]), "NEFT 88 = Rent", "the bank can take a rent six days late: the second question goes as far");
  const near: Row[] = [["2027-02-25", "TEA", -20], ["2027-03-05", "NEFT 7", -25_000]];
  eq(`${b.alike(near)} | ${again(b, near)}`, "NEFT 7 03-05 = Parents 03-07 | NEFT 7 = Rent", "(asked about with the parents, and then with the rent)");
  await b.brings(near, { ...DIFFERENT, again: group("different") });
  eq(`${b.settled()} | ${b.asks()}`, `{"2027-03-01":"${own("2027-03-01", b.state.recurring[0]!.id)}"} | `, "another payment than both: the rule notes it, and Transactions doesn't ask it once more");
  // A gym of another amount isn't in the file. The row with that name is the rent, by the second answer.
  const c = await start();
  await c.rule(ruleOf("Gym", 900, "2027-03-02"));
  const lane: Row[] = [["2027-02-25", "TEA", -20], ["2027-03-05", "NEFT GYM LANE", -25_000], ["2027-03-12", "TEA", -21]];
  const says = (over: Partial<ReviewState>): string => c.missing(lane, over).map((m) => `${m.name}${m.row ? ` for ${m.row.note}` : ""}`).join();
  eq(`${says({ ...DIFFERENT, again: group("different") })}|${says({ ...DIFFERENT, again: group("same") })}`, "Gym for NEFT GYM LANE,Rent|Gym", "a row that is the rent isn't pointed at as the gym");
}

section("[another payment] while Transactions still asks about another entry (BUG-181)");
{
  // The app added the rent of March 3, and the person typed the same one. They haven't answered for the two yet, and a
  // file comes that has another payment of that amount.
  const start = async (note: string, day: string, ...more: RecurringRule[]): Promise<Book> => {
    const b = await Book.on("2027-03-12");
    for (const r of [ruleOf("Rent", 25_000, "2027-03-03"), ...more]) await b.rule(r);
    later();
    await b.type(typedBy("typed", day, 25_000, { note }));
    later();
    eq(b.asks(), "stray Rent 2027-03-03 alike", "(open)");
    return b;
  };
  const sameOneOf = async (b: Book, what: string, left: number): Promise<void> => {
    later();
    eq(`${b.asks()} ${b.recurring().strays[0]?.other?.id}`, "stray Rent 2027-03-03 alike typed", `${what}: Transactions still asks, and about the one that was typed`);
    await b.store.answerRecurringStray(b.recurring().strays[0]!.entry.id, "delete", "typed");
    await b.look();
    eq(`${b.balance()} | ${b.asks()}`, `${left} | `, "yes, the same: each counts once");
  };
  const sameOne = (b: Book, what: string): Promise<void> => sameOneOf(b, what, 100_000 - 2 * 25_000 - 41);
  const file = (...rows: Row[]): Row[] => [["2027-02-20", "TEA", -20], ...rows, ["2027-03-11", "TEA", -21]];
  const a = await start("Sharma", "2027-03-03");
  const both = file(["2027-03-04", "NEFT SHARMA 88", -25_000], ["2027-03-04", "NEFT PARENTS 7", -25_000]);
  eq(a.alike(both), "NEFT SHARMA 88 03-04 = Sharma 03-03, NEFT PARENTS 7 03-04 = Rent 03-03", "(the first is the same, the second isn't)");
  await a.brings(both, { same: group("same", 3) });
  await sameOne(a, "another payment than the rent");
  // In the first and the last of these the bank's row is nearer to the rent than what was typed.
  for (const [day, typed] of [["2027-03-04", "2027-03-05"], ["2027-03-06", "2027-03-05"], ["2027-03-05", "2027-03-06"]] as const) {
    const b = await start("Flat", typed);
    await b.brings(file([day, "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    await sameOne(b, `another payment than both, of ${day}`);
  }
  {
    // Two rows that are nearer to the rent than what was typed. The first question asks about one of them, the second about the other.
    const b = await start("Flat", "2027-03-07");
    const rows = file(["2027-03-04", "NEFT 7", -25_000], ["2027-03-05", "NEFT 8", -25_000]);
    await b.brings(rows, { ...DIFFERENT, again: group("different") });
    eq(`${b.asks()} ${b.recurring().strays[0]?.other?.id}`, "stray Rent 2027-03-03 alike typed", "two rows that aren't the rent: Transactions asks about neither");
  }
  {
    // "No" there as well: then the rule notes it, and that ends it.
    const b = await start("Flat", "2027-03-05");
    await b.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    await b.store.answerRecurringStray(b.recurring().strays[0]!.entry.id, "keep", "typed");
    await b.look();
    eq(`${b.balance()} | ${b.asks()}`, "24959 | ", "three payments: 100,000 - 3 x 25,000 - 41, and nothing more is asked");
  }
  {
    // The bank's row is the nearer one, and a note is typed into the rent before the question is answered.
    const b = await start("Sharma", "2027-03-06");
    await b.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    await b.type({ ...b.state.transactions.find((t) => t.id.startsWith("recurring:"))!, note: "Rent, March" });
    await sameOne(b, "a note is typed into the rent");
  }
  {
    // The question that is open is about an entry that came after an answer. Only the time of the rule tells that.
    const b = await Book.on("2027-03-12");
    await b.rule(ruleOf("Rent", 25_000, "2027-02-03"));
    later();
    await b.type(typedBy("typed", "2027-02-03", 25_000, { note: "Flat" }));
    await b.store.answerRecurringStray(b.recurring().strays[0]!.entry.id, "keep", "typed");
    later();
    await b.type(typedBy("late", "2027-02-05", 25_000, { note: "Sharma" }));
    later();
    const asks = (): string => b.recurring().strays.map((s) => `${s.due} ${s.other?.note}`).join(", ");
    eq(asks(), "2027-02-03 Sharma", "(open)");
    await b.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    eq(asks(), "2027-02-03 Sharma", "it stays open, and the row of March, which the review asked about, isn't asked about again");
  }
  {
    // The app is closed before the question is answered. What the review heard isn't stored, so the bank's row comes first.
    const b = await start("Flat", "2027-03-05");
    await b.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    const c = new Book(await createPortfolioStore(b.adapter!), b.day, b.adapter);
    eq(`${c.asks()} ${c.recurring().strays[0]?.other?.note}`, "stray Rent 2027-03-03 alike NEFT PARENTS 7", "the app is opened again: a known limit, the row is asked about once more");
  }
  {
    // A second file, while the question is still open: what the first one's review heard stays.
    const b = await start("Flat", "2027-03-06");
    await b.brings(file(["2027-03-03", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    await b.brings(file(["2027-03-03", "NEFT PARENTS 7", -25_000], ["2027-03-04", "NEFT MUM 8", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    eq(`${b.recurring().strays[0]?.other?.id} ${b.balance()}`, "typed -41", "two files: still about the one that was typed. 100,000 - 4 x 25,000 - 41");
  }
  {
    // The file has "Aunt", another payment, and not what was typed for the rent, which is less near.
    const b = await start("Sharma", "2027-03-01");
    await b.type(typedBy("aunt", "2027-03-03", 25_000, { note: "Aunt" }));
    later();
    const rows = file(["2027-03-04", "NEFT 104", -25_000]);
    eq(b.alike(rows), "NEFT 104 03-04 = Rent 03-03", "(the row and the rent)");
    await b.brings(rows, { ...DIFFERENT, again: group("same") });
    later();
    await b.undo(await b.brings([["2027-02-25", "TEA", -22]]));
    await sameOneOf(b, "the row isn't the rent, and it is Aunt: so Aunt isn't the rent, also once another import is undone", 100_000 - 2 * 25_000 - 41);
  }
  {
    // Two months of the rent, and a gym. Only the question about the rent of March is open.
    const b = await Book.on("2027-03-12");
    for (const r of [ruleOf("Rent", 25_000, "2027-02-03"), ruleOf("Gym", 900, "2027-03-04")]) await b.rule(r);
    later();
    await b.type(typedBy("typed", "2027-03-06", 25_000, { note: "Flat" }));
    later();
    await b.brings(file(["2027-03-05", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    await b.brings([["2027-02-01", "TEA", -22], ["2027-02-04", "NEFT PARENTS 6", -25_000], ["2027-02-05", "TEA", -23]], DIFFERENT);
    later();
    await b.brings(file(["2027-03-05", "NEFT PARENTS 7", -25_000], ["2027-03-05", "POS 7", -900]), DIFFERENT);
    eq(b.state.recurring.map((r) => `${r.name} ${Object.keys(r.settled ?? {}).join()}`).sort().join("; "), "Gym 2027-03-04; Rent 2027-02-03", "another payment than the one of February, and than the gym: both are noted");
    await sameOneOf(b, "after two more files", 100_000 - 4 * 25_000 - 2 * 900 - 86);
  }
  {
    // A question about an entry that was typed after an answer goes with any write of its rule, and of no other one.
    const b = await start("Flat", "2027-03-05", ruleOf("Gym", 900, "2027-03-04"));
    await b.store.answerRecurringStray(b.recurring().strays[0]!.entry.id, "keep", "typed");
    later();
    await b.type(typedBy("late", "2027-03-06", 25_000, { note: "Sharma" }));
    later();
    await b.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000], ["2027-03-05", "POS 7", -900]), { ...DIFFERENT, again: group("different") });
    eq(`${b.state.recurring.map((r) => `${r.name} ${Object.keys(r.settled ?? {}).join()}`).sort().join("; ")} | ${b.recurring().strays[0]?.other?.id}`, "Gym 2027-03-04; Rent 2027-03-03 | late", "another payment than the gym and the rent: noted for the gym, and the question about the rent stays");
  }
  {
    // The rent ended before that day, and the app asks whether to delete the payment. That is another question.
    const b = await Book.on("2027-03-12");
    await b.rule(ruleOf("Rent", 25_000, "2027-02-03"));
    later();
    await b.rule({ ...b.state.recurring[0]!, end: "2027-02-28" });
    later();
    eq(b.asks(), "stray Rent 2027-03-03 stopped", "(open)");
    await b.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000]), DIFFERENT);
    eq(Object.keys(b.state.recurring[0]!.settled ?? {}).join(), "2027-03-03", "another payment than one after the end: noted");
  }
  {
    // The bank's row is the rent, and "different" twice was a mistake. The import is undone, and the file is read again.
    const b = await start("Sharma", "2027-03-05");
    const rows = file(["2027-03-04", "NEFT SHARMA 88", -25_000]);
    const id = await b.brings(rows, { ...DIFFERENT, again: group("different") });
    later();
    await b.undo(id);
    later();
    eq(b.recurring().strays[0]?.other?.id, "typed", "(undone, and still open)");
    await b.brings(rows, { same: group("same") });
    await sameOneOf(b, "the row is what was typed: a wrong answer went with its import", 100_000 - 25_000 - 41);
    // One that is undone leaves what another one heard.
    const c = await start("Flat", "2027-03-06");
    await c.brings(file(["2027-03-04", "NEFT PARENTS 7", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    await c.undo(await c.brings([["2027-02-25", "TEA", -22]]));
    await sameOne(c, "another import is undone");
  }
  {
    // The rent's row was said to be the one, by mistake, and the rule names it. The import is undone, and the file is read again.
    const b = await Book.on("2027-03-12");
    const rows = file(["2027-03-04", "NEFT PARENTS 7", -25_000]);
    const id = await b.brings(rows);
    later();
    await b.rule(ruleOf("Rent", 25_000, "2027-03-03"));
    await b.store.answerRecurring("recurring:rent", "2027-03-03", { same: b.recurring().asks[0]!.alike.id });
    later();
    await b.undo(id);
    later();
    await b.type(typedBy("typed", "2027-03-06", 25_000, { note: "Sharma" }));
    later();
    await b.brings(rows, { ...DIFFERENT, again: group("different") });
    await sameOne(b, "the row that the rule had named is another payment");
  }
  {
    // Two of one amount. What was typed is the one to the parents, and the app asks about the rent first.
    const b = await start("Mum", "2027-03-03", ruleOf("Parents", 25_000, "2027-03-04"));
    await b.brings(file(["2027-03-05", "NEFT 7", -25_000]), { ...DIFFERENT, again: group("different") });
    later();
    const says = async (answer: "keep" | "delete"): Promise<string> => {
      const s = b.recurring().strays[0]!;
      await b.store.answerRecurringStray(s.entry.id, answer, s.other!.id);
      later();
      await b.look();
      return `${s.rule.name} = ${s.other!.note}`;
    };
    eq(`${await says("keep")}, ${await says("delete")} | ${b.balance()} | ${b.asks()}`, "Rent = Mum, Parents = Mum | 24959 | ", "no, and yes for the other: 100,000 - 3 x 25,000 - 41");
    // Another rule has nothing to do with a question that is open.
    const c = await start("Flat", "2027-03-05", ruleOf("Gym", 900, "2027-03-04"));
    await c.brings(file(["2027-03-05", "POS 7", -900]), DIFFERENT);
    eq(c.state.recurring.map((r) => `${r.name} ${Object.keys(r.settled ?? {}).join()}`).sort().join("; "), "Gym 2027-03-04; Rent ", "another payment than the gym: noted, while the rent is asked about");
  }
}
{
  // The review asks only about a payment that is there, and only of the same amount. So these rows still go first.
  const c = await Book.on("2027-03-12");
  await c.brings([["2027-02-20", "TEA", -20], ["2027-03-04", "NEFT 88", -25_000], ["2027-03-11", "TEA", -21]]);
  later();
  await c.rule(ruleOf("Rent", 25_000, "2027-03-03"));
  await c.type(typedBy("typed", "2027-03-05", 25_000, { note: "Flat" }));
  eq(c.recurring().asks.map((x) => x.alike.note).join(), "NEFT 88", "a file from before the rent was there: its row is the nearest");
  const d = await Book.on("2027-03-12");
  await d.rule(ruleOf("Netflix", 649, "2027-03-05"));
  later();
  await d.type(typedBy("typed", "2027-03-05", 649, { note: "TV" }));
  await d.brings([["2027-02-20", "TEA", -20], ["2027-03-05", "SHOP 9", -649], ["2027-03-06", "NETFLIX.COM", -699], ["2027-03-11", "TEA", -21]], { ...DIFFERENT, again: group("different") });
  eq(d.recurring().strays.map((x) => x.other?.note).join(), "NETFLIX.COM", "a row with the name and another amount: the review didn't ask about it");
}
{
  // The second question asks about a row and the gym, and the answer is no.
  const b = await Book.on("2027-03-20");
  await b.rule(ruleOf("Gym", 500, "2027-03-12"));
  await b.type(typedBy("typed", "2027-03-04", 500, { note: "Lunch" }));
  const rows: Row[] = [["2027-02-25", "TEA", -20], ["2027-03-01", "CARD 1", -500], ["2027-03-05", "CARD 2", -500], ["2027-03-19", "FUEL", -50]];
  const plan = b.plan(rows), first = lookAlikes(plan, answers({}))[0]!;
  const picked = itIsThisOne(plan, answers({}), first.n, first.others[0]!);
  const says = (again: ReviewState["again"]): string => `${alikeAgain(plan, picked).map((m) => `${m.row.note} = ${m.stored.note}`).join()}: ${b.missing(rows, { ...picked, again }).map((m) => `${m.name}${m.row ? ` for ${m.row.note}` : ""}`).join() || "nothing"}`;
  eq(`${says(group("different"))}, ${says(group("same"))}`, "CARD 2 = Gym: Gym, CARD 2 = Gym: nothing", "the gym isn't in the file, and the row that it isn't isn't pointed at");
}

section("[every week] booked four days later, which is nearer to the next one");
for (const note of ["GYM 24/7", "CARD 1234"]) {
  // Due on Tuesdays, March 2 to April 13, and taken on Saturdays: 7 payments of 250.
  const b = await Book.on("2027-03-31");
  await b.rule(ruleOf("Gym", 250, "2027-03-02", { every: "week", end: "2027-04-13" }));
  const first: Row[] = [["2027-03-01", "SHOP", -500], ...["06", "13", "20", "27"].map((d): Row => [`2027-03-${d}`, note, -250]), ["2027-03-31", "TEA", -20]];
  eq(b.alike(first), `${note} 03-06 = Gym 03-02, ${note} 03-13 = Gym 03-09, ${note} 03-20 = Gym 03-16, ${note} 03-27 = Gym 03-23`, `${note}: each row is asked about with the payment before it`);
  eq(b.says(first, SAME).join(), "", "none of them is missing");
  await b.brings(first, SAME);
  await b.open("2027-04-18");
  const second: Row[] = [["2027-04-01", "SHOP", -500], ["2027-04-03", note, -250], ["2027-04-10", note, -250], ["2027-04-17", note, -250], ["2027-04-18", "TEA", -20]];
  eq(b.says(second, SAME).join(), "", "nor in April");
  await b.brings(second, SAME);
  eq(`${b.entries().split(", ").filter((e) => e.includes("Gym")).join()} | ${b.balance()}`, "03-02 Gym 250*,03-09 Gym 250*,03-16 Gym 250*,03-23 Gym 250*,03-30 Gym 250*,04-06 Gym 250*,04-13 Gym 250* | 97210", "each once: 100,000 - 7 x 250 - 2 x 520");
}
{
  // On the day, and one that the bank didn't take: the others stay with theirs.
  const b = await Book.on("2027-03-31");
  await b.rule(ruleOf("Gym", 250, "2027-03-02", { every: "week" }));
  const rows: Row[] = [["2027-03-01", "SHOP", -500], ["2027-03-02", "GYM", -250], ["2027-03-16", "GYM", -250], ["2027-03-22", "GYM", -250], ["2027-03-31", "TEA", -20]];
  eq(b.alike(rows), "GYM 03-02 = Gym 03-02, GYM 03-16 = Gym 03-16, GYM 03-22 = Gym 03-23", "on the day, and a day early");
  eq(b.missing(rows, SAME).map((m) => m.entry.date).join(), "2027-03-09", "the one of March 9 is missing");
}
{
  // The entry of March 9 was given the bank's day, and March 2's was never taken.
  const b = await Book.on("2027-03-13");
  await b.rule(ruleOf("Gym", 250, "2027-03-02", { every: "week" }));
  await edit(b, own("2027-03-09", "recurring:gym"), { date: "2027-03-06" });
  eq(b.alike([["2027-03-01", "SHOP", -500], ["2027-03-06", "GYM", -250], ["2027-03-13", "TEA", -20]]), "GYM 03-06 = Gym 03-06", "the entry of that day, not the one four days before");
}
{
  // 300 from March 9 on, and the bank takes that one early.
  const b = await Book.on("2027-03-13");
  const r = ruleOf("Gym", 250, "2027-03-02", { every: "week" });
  await b.rule({ ...r, terms: [...r.terms, { ...r.terms[0]!, from: "2027-03-09", amount: 300 }] });
  eq(b.alike([["2027-03-01", "SHOP", -500], ["2027-03-06", "GYM", -300], ["2027-03-13", "TEA", -20]]), "GYM 03-06 = Gym 03-09", "the one with that amount, not the one before it");
}

section("[another payment] said in the review, and not asked again");
{
  const tv: Row[] = [["2027-03-01", "SHOP", -500], ["2027-03-05", "TV", -649], ["2027-03-10", "TEA", -20]];
  const b = await netflix();
  eq(b.alike(tv), "TV 03-05 = Netflix 03-05", "asked");
  await b.brings(tv, DIFFERENT);
  eq(`${b.settled()} | ${b.balance()} | ${b.asks()}`, `{"2027-03-05":"${own("2027-03-05")}"} | 96884 | `, "both count, and Transactions doesn't ask it once more: 100,000 - 4 x 649 - 520");
  eq(b.says(tv).join(), "", "nor does a later file say anything");
  const but = await netflix();
  await but.brings(tv, { same: group("same", 2) });
  eq(`${but.settled()} | ${but.asks()}`, `{"2027-03-05":"${own("2027-03-05")}"} | `, '"the same, but for this one"');
  const yes = await netflix();
  await yes.brings(tv, { same: group("different"), known: new Set([2]) });
  eq(`${yes.settled()} | ${yes.balance()} | ${yes.asks()}`, "{} | 97533 | ", '"different, but for this one": it is the payment');
  const out = await netflix();
  await out.brings(tv, { ...DIFFERENT, leaveOut: new Set([2]) });
  eq(`${out.settled()} | ${out.balance()}`, "{} | 97533", "a row that stays out says nothing about it");
  // One that a card's auto-pay had recorded, and that was put back.
  const batch = await b.undo((await b.store.listImportBatches())[0]!.id).then(() => b.alike(tv));
  eq(`${batch} | ${b.balance()}`, "TV 03-05 = Netflix 03-05 | 98053", "undone: the review asks again");
}
{
  // Typed as one of the rule's payments: another row beside it says nothing about the rule.
  const b = await Book.on(TODAY);
  await b.type(typedBy("Films", "2027-03-05", 649));
  await b.rule(ruleOf("Netflix", 649, "2027-03-05"));
  await b.store.answerRecurring(NF, "2027-03-05", { same: "Films" });
  await b.brings([["2027-03-06", "TV", -649], ["2027-03-10", "TEA", -20]], DIFFERENT);
  eq(`${b.settled()} | ${b.asks()}`, '{"2027-03-05":"Films"} | ', "the person's own entry stays the payment");
}
{
  // The rule names Films, and its own entry is there as well, as after a merge: that question stays open.
  const at = await Book.on(TODAY);
  await at.type(typedBy("Films", "2027-03-07", 649));
  await at.rule(ruleOf("Netflix", 649, "2027-03-05"));
  await at.store.answerRecurring(NF, "2027-03-05", "add");
  const rule: RecurringRule = { ...at.state.recurring[0]!, settled: { "2027-03-05": "Films" } };
  await at.adapter!.batch([{ collection: "recurring", op: "put", value: rule }]);
  const b = new Book(await createPortfolioStore(at.adapter!), TODAY, at.adapter);
  eq(b.asks(), "stray Netflix 2027-03-05 same", "(both are there)");
  await b.brings([["2027-03-05", "TV", -649], ["2027-03-10", "TEA", -20]], { ...DIFFERENT, again: group("different") });
  eq(`${b.settled()} | ${b.asks()}`, '{"2027-03-05":"Films"} | stray Netflix 2027-03-05 same', "an answer about the TV says nothing about Films");
}

{
  // The bank's row was the payment once. Its import is undone, and in the next review it is another payment.
  const tv: Row[] = [["2027-03-01", "SHOP", -500], ["2027-03-06", "TV", -649], ["2027-03-10", "TEA", -20]];
  const b = await Book.on(TODAY);
  const first = await b.brings(tv);
  await b.rule(ruleOf("Netflix", 649, "2027-03-05"));
  await b.store.answerRecurring(NF, "2027-03-05", { same: b.state.transactions.find((t) => t.note === "TV")!.id });
  eq(b.entries(), "03-01 SHOP 500, 03-06 TV 649, 03-10 TEA 20", "(the row is the payment)");
  await b.undo(first);
  eq(`${b.entries()} | ${b.asks()}`, "03-05 Netflix 649 | ", "undone: the app adds its own");
  await b.brings(tv, DIFFERENT);
  eq(`${b.settled()} | ${b.balance()} | ${b.asks()}`, `{"2027-03-05":"${own("2027-03-05")}"} | 98182 | `, "another payment now: both count, and it isn't asked once more. 100,000 - 2 x 649 - 520");
}

section("[whole words] a name inside another word isn't pointed at");
{
  const b = await Book.on(TODAY);
  await b.rule(ruleOf("Rent", 900, "2027-03-05"));
  await b.rule(ruleOf("Ola", 300, "2027-03-05"));
  eq(b.missing([["2027-03-01", "SHOP", -500], ["2027-03-05", "CURRENT ACCOUNT FEE", -590], ["2027-03-05", "CHOCOLATE", -120], ["2027-03-10", "TEA", -20]]).map((m) => `${m.name} ${m.row?.note}`).join(), "Rent undefined,Ola undefined", "neither has a row");
}

section("[the review's screen] goes by the person's answers");
// The build puts this in each screen by itself; run without it, a screen looks for it here.
Object.assign(globalThis, { React });
const screen = (b: Book, plan: TxnImportPlan, over: Partial<ReviewState>): string =>
  renderToStaticMarkup(
    React.createElement(
      PortfolioContext.Provider,
      { value: { store: b.store } as never },
      React.createElement(ImportTransactionsReview, { plan, proof: null, rows: [], canTurn: [], turned: new Map(), onTurn: () => undefined, answers: answers(over), onAnswers: () => undefined, covered: b.covered(plan, answers(over)) }),
    ),
  );
{
  const b = await Book.on(TODAY, [account("Bank"), account("Savings")]);
  await b.rule(ruleOf("Netflix", 649, "2027-03-05"));
  await b.rule(ruleOf("Rent", 900, "2027-03-04"));
  // Netflix is a question ("the same?"), and the rent looks like a transfer to Savings.
  const plan = b.plan([["2027-03-01", "SHOP", -500], ["2027-03-06", "TV", -649], ["2027-03-10", "TEA", -20]]);
  const other = b.plan([["2027-03-01", "SHOP", -500], ["2027-03-05", "FROM ASHA", 900], ["2027-03-10", "TEA", -20]], "Savings");
  const both = { ...plan, transactions: [...plan.transactions, ...other.transactions.filter((t) => t.note === "FROM ASHA")], pairs: other.pairs, rowOf: new Map([...plan.rowOf, ...other.rowOf]) };
  const shows = (over: Partial<ReviewState>): string => {
    const html = screen(b, both, over);
    return ["Netflix", "Rent"].filter((name) => new RegExp(`(Not in this file: |>)${name}, \u20B9`).test(html)).join();
  };
  eq(shows({}), "", "both are still asked about");
  eq(shows({ same: group("same"), pairs: group("transfer") }), "", '"the same" and "a transfer": the file has both');
  eq(shows({ same: group("different"), pairs: group("transfer") }), "Netflix", '"a different payment": Netflix is missing');
  eq(shows({ same: group("same"), pairs: group("separate") }), "Rent", '"two entries": the rent is');
  eq(shows({ same: group("different"), pairs: group("separate") }), "Netflix,Rent", "both are");
}
{
  // The list of rows, with the second question. Typed: three of 88. The file has a tea, and two of 88.
  const b = await Book.on(TODAY);
  for (const [day, note] of [["2027-03-01", "Taxi"], ["2027-03-05", "Lunch"], ["2027-03-06", "Bus"]] as const) await b.type(typedBy(note, day, 88, { note }));
  const plan = b.plan([["2027-02-25", "TEA", -20], ["2027-03-01", "SHOP X", -88], ["2027-03-06", "SHOP Y", -88]]);
  const y = plan.rowOf.get(plan.transactions.find((t) => t.note === "SHOP Y")!.id)!;
  const list = (over: Partial<ReviewState>): string => {
    const r = { ...DIFFERENT, ...over };
    const html = screen(b, plan, r);
    const rows = [...html.slice(html.indexOf(" to import<")).matchAll(/<input type="checkbox"([^>]*)>(?:<[^>]*>)+([^<]+)</g)].map((m) => `${m[2]}${m[1]!.includes("checked") ? "" : " (unticked)"}`);
    return `${rows.join(", ")} | ${alikeAgain(plan, answers(r)).map((m) => `${m.row.note} = ${m.stored.note}`).join(", ")} | ${reviewedPlan(plan, answers(r)).transactions.length}`;
  };
  eq(list({}), "TEA, SHOP X, SHOP Y | SHOP Y = Lunch | 3", "(other payments than Taxi and Bus: one of them can be the lunch)");
  eq(list({ again: group("same") }), "TEA, SHOP X | SHOP Y = Lunch | 2", "it is: that row comes in no more");
  eq(list({ again: group("different") }), "TEA, SHOP X, SHOP Y | SHOP Y = Lunch | 3", "it isn't: it comes in");
  const off = new Set([y]);
  eq(list({ leaveOut: off }), "TEA, SHOP X, SHOP Y (unticked) | SHOP X = Lunch | 2", "with SHOP Y unticked, the question is about SHOP X");
  eq(list({ leaveOut: off, again: group("same") }), "TEA, SHOP Y (unticked) | SHOP X = Lunch | 1", "and so is the answer: the list has the row that can be ticked again, not the one that is the lunch");
}

done();
