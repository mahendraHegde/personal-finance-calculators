// A recurring payment for a card's bill ("Card bill", 900 on the 5th) and the card's own auto-pay, which records the
// same payment once the card's file is imported. The import asks, and the answer is "Auto-pay's: take the other out".
// From then on there is one payment, whatever happens: never none, and never two without a question.
// Figures by hand: 100,000 in the bank, a bill of 900.

import { account, answers, Book, goTo, group, later, ruleOf, typedBy, type Row } from "./_book";
import { Household } from "./_recurring"; // after _book: its days follow the clock that one sets
import { importEffect, lessPaidText } from "../src/features/portfolio/ui/import-figures";
import { hintsOf, lessPaid, reviewedPlan, withPlan } from "../src/features/portfolio/domain/import/review";
import type { Account, RecurringRule, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import { planRecurring } from "../src/features/portfolio/domain/recurring";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { done, eq, section } from "./_harness";

const AUTOPAY: NonNullable<Account["autopay"]> = { fromAccountId: "Bank", statementDay: 20, dueDay: 5, since: "2027-01-01" };
const card = (over: Partial<Account> = {}): Account => account("Card", { type: "creditcard", autopay: AUTOPAY, ...over });
const FILE: Row[] = [["2027-01-10", "SHOES", -900], ["2027-02-07", "TEA", -20]];
const OUT = { covered: "out" as const };
const AP = "autopay:Card:2027-01-20";
const ONE = "02-05 Statement auto-pay 900";

/** The 8th of February, with the bill of the 5th on record. */
const withBill = async (): Promise<Book> => {
  const b = await Book.on("2027-02-08", [account("Bank"), card()]);
  await b.rule(ruleOf("Card bill", 900, "2027-02-05"));
  return b;
};
const broughtIn = async (): Promise<Book & { import: string }> => {
  const b = await withBill();
  return Object.assign(b, { import: await b.brings(FILE, OUT, "Card") });
};
/** Something that costs 900 is returned before the statement closed, so it owes nothing. */
const returned = typedBy("back", "2027-01-15", 900, { type: "income", accountId: "Card" });

section("[card bill] the import takes the recurring one out for auto-pay's: one payment");
{
  const b = await withBill();
  eq(`${b.entries()} | ${b.balance()}`, "02-05 Card bill 900 | 99100", "before: 100,000 - 900");
  eq([...b.covered(b.plan(FILE, "Card"), answers()).values()].join(), AP, "(the review asks about it)");
  eq(b.promised(FILE, OUT, "Card"), 99_100, "the review says that the bank stays at 99,100");
  await b.store.applyTransactionImport(reviewedPlan(b.plan(FILE, "Card"), answers(OUT), b.covered(b.plan(FILE, "Card"), answers(OUT))), { label: "card.csv" });
  eq(`${b.entries()} | ${b.balance()}`, `${ONE} | 99100`, "written with the import: not even for a moment none or two");
  await b.look();
  eq(`${b.entries()} | ${b.balance()} | ${b.balance("Card")}`, `${ONE} | 99100 | -20`, "and so it is after the app has looked. The card owes 900 - 900 + 20");
  eq(`${b.settled()} | ${b.asks()}`, `{"2027-02-05":"${AP}"} | `, "the rule knows whose it is, and nothing is asked");
  await b.open("2027-03-10");
  eq(`${b.entries()} | ${b.balance()}`, `${ONE}, 03-05 Statement auto-pay 20, 03-05 Card bill 900 | 98180`, "March's: the rule adds its own as always, and auto-pay pays the 20");
}

section("[card bill] auto-pay is switched off or the card archived later: the payment is made, and stays the one");
for (const [what, over] of [["off", { autopay: undefined }], ["archived", { archived: true }], ["from another account", { autopay: { ...AUTOPAY, fromAccountId: "Other" } }]] as [string, Partial<Account>][]) {
  const b = await broughtIn();
  await b.store.saveAccount(account("Other"));
  await b.store.saveAccount(card(over));
  await b.look();
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, `${ONE} | 99100 | `, what);
}

section("[card bill] the statement changes later");
{
  const b = await broughtIn();
  await b.type({ ...returned, amount: 100 });
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "02-05 Statement auto-pay 800 | 99200 | ", "100 returned: auto-pay's becomes 800, and it is still the one");
  await b.type(returned);
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, "02-05 Card bill 900 | 99100 | ", "all of it returned: auto-pay pays nothing, so the recurring one is there again");
  await b.look();
  eq(b.entries(), "02-05 Card bill 900", "…and stays");
  await b.store.deleteTransaction("back");
  await b.look();
  eq(`${b.entries()} | ${b.asks()}`, `${ONE}, 02-05 Card bill 900 | stray Card bill 2027-02-05 autopay`, "not returned after all: auto-pay's is back beside it, and the app asks");
  await b.store.answerRecurringStray("recurring:card bill:2027-02-05", "delete");
  await b.look();
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, `${ONE} | 99100 | `, "the recurring one deleted: one payment again");
}
{
  const b = await broughtIn();
  await b.type(returned);
  await b.store.deleteTransaction("recurring:card bill:2027-02-05");
  await b.look();
  eq(`${b.entries()} | ${b.balance()}`, " | 100000", "a person deletes the one that came back: that holds");
}
{
  const b = await broughtIn();
  await b.store.saveAccount(card({ autopay: undefined }));
  await b.store.deleteTransaction(AP);
  await b.look();
  eq(`${b.entries()} | ${b.settled()}`, ` | {"2027-02-05":""}`, "auto-pay off, and a person deletes its payment: neither comes");
}
{
  // A later file says that the shoes went back. The review of it says what happens to the payment.
  const b = await broughtIn();
  const file: Row[] = [["2027-01-15", "SHOES RETURNED", 900]];
  const back = { payments: { ...group("money"), from: "" } };
  const plan = reviewedPlan(b.plan(file, "Card"), answers(back));
  const batches = await b.store.listImportBatches();
  eq(
    lessPaid(b.state, withPlan(b.state, plan), batches, b.day, hintsOf(b.state, plan)).map(lessPaidText).join(),
    "With this file auto-pay no longer records its payment of ₹900 on Feb 5, 2027. “Card bill” (₹900 on Feb 5, 2027) was taken out earlier because auto-pay recorded it. It is a recurring payment, so the app adds it again.",
    "the review says so",
  );
  eq(importEffect(b.state, withPlan(b.state, plan), b.day, hintsOf(b.state, plan)).moves.map((m) => `${m.account.id} ${m.before} ${m.after}`).join(), "", "…and that no balance moves: 900 came back to the card, and auto-pay no longer pays the 900");
  await b.brings(file, back, "Card");
  eq(`${b.entries()} | ${b.balance()} | ${b.balance("Card")}`, "02-05 Card bill 900 | 99100 | -20", "and so it is");
}

section("[card bill] undone");
{
  const b = await broughtIn();
  await b.undo(b.import);
  eq(`${b.entries()} | ${b.balance()} | ${b.balance("Card")} | ${b.settled()} | ${b.asks()}`, "02-05 Card bill 900 | 99100 | 0 | {} | ", "the recurring one once, as before the import. Nobody said that another payment is one of its own, so the rule doesn't either");
}
{
  const b = await broughtIn();
  await b.type(returned);
  await b.undo(b.import);
  eq(`${b.entries()} | ${b.settled()}`, "02-05 Card bill 900 | {}", "undone when it was there again already: once, and the rule names no other any more");
  await b.store.deleteTransaction("back");
  await b.look();
  const again = await b.brings(FILE, OUT, "Card");
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, `${ONE} | 99100 | `, "the file once more");
  await b.undo(again);
  eq(`${b.entries()} | ${b.balance()}`, "02-05 Card bill 900 | 99100", "…and undone once more");
}

{
  const b = await broughtIn();
  const opened = b.state.recurring[0]!;
  await b.undo(b.import);
  await b.rule({ ...opened, name: "Bill" });
  eq(`${b.entries()} | ${b.balance()} | ${b.settled()}`, "02-05 Card bill 900 | 99100 | {}", "a form that was opened before the undo doesn't bring its word back");
}

section("[card bill] a recurring payment for a bill that auto-pay records already");
{
  // Three bills of 900. 100,000 - 3 x 900 = 97,300.
  const shoes = ["2027-01-10", "2027-02-10", "2027-03-10"].map((d, i) => typedBy(`shoes ${i}`, d, 900, { accountId: "Card" }));
  const RULE = ruleOf("Card bill", 900, "2027-02-06");
  const yesToAll = async (b: Book): Promise<number> => {
    for (let n = 0; ; n++) {
      const p = b.recurring();
      if (p.asks[0]) await b.store.answerRecurring(p.asks[0].rule.id, p.asks[0].due, { same: p.asks[0].alike.id });
      else if (p.strays[0]) await b.store.answerRecurringStray(p.strays[0].entry.id, "delete", p.strays[0].other!.id);
      else return n;
      await b.look();
    }
  };
  const AUTO = ["02-05 Statement auto-pay 900", "03-05 Statement auto-pay 900", "04-05 Statement auto-pay 900"].join(", ");
  const b = await Book.on("2027-04-10", [account("Bank"), card()]);
  for (const t of shoes) await b.type(t);
  await b.look();
  eq(`${b.entries()} | ${b.balance()}`, `${AUTO} | 97300`, "auto-pay's three");
  await b.rule(RULE);
  eq(`${b.entries()} | ${b.balance()} | ${b.asks()}`, `${AUTO} | 97300 | ask Card bill 2027-02-06, ask Card bill 2027-03-06, ask Card bill 2027-04-06`, "with a recurring one for the same bill: asked before any is added");
  eq(await yesToAll(b), 3, "Yes, the same, three times");
  eq(`${b.entries()} | ${b.balance()} | ${b.settled()}`, `${AUTO} | 97300 | {"2027-02-06":"${AP}","2027-03-06":"autopay:Card:2027-02-20","2027-04-06":"autopay:Card:2027-03-20"}`, "each payment is auto-pay's: the bank stays as it was");

  const c = await Book.on("2027-04-10", [account("Bank"), card({ autopay: undefined })]);
  for (const t of shoes) await c.type(t);
  await c.rule(RULE);
  eq(c.balance(), 97_300, "auto-pay is off, and the recurring one pays the bill: 100,000 - 3 x 900");
  await c.store.saveAccount(card());
  await c.look();
  eq(`${c.balance()} | ${c.asks()}`, "94600 | stray Card bill 2027-02-06 autopay, stray Card bill 2027-03-06 autopay, stray Card bill 2027-04-06 autopay", "auto-pay is switched on: both are there, and the app asks about each. 100,000 - 6 x 900");
  await yesToAll(c);
  eq(`${c.entries()} | ${c.balance()}`, `${AUTO} | 97300`, "Yes, the same: auto-pay's stay");
  await c.open("2027-05-10");
  eq(`${c.balance()} | ${c.asks()}`, "96400 | ", "in May auto-pay has nothing to pay, and the recurring one is added: 97,300 - 900");

  const d = await Book.on("2027-02-10", [account("Bank"), card()]);
  await d.type(shoes[0]!);
  await d.rule(RULE);
  eq(`${d.entries()} | ${d.asks()}`, "02-05 Statement auto-pay 900 | ask Card bill 2027-02-06", "(January's bill)");
  await d.store.answerRecurring(RULE.id, "2027-02-06", "add");
  await d.look();
  eq(`${d.entries()} | ${d.balance()} | ${d.asks()}`, "02-05 Statement auto-pay 900, 02-06 Card bill 900 | 98200 | ", "No, another one: both, and not asked again");
}
{
  // What isn't one: 1,234 of another amount, five days off, income, another account, another kind of transfer.
  const isAsked = async (what: string, over: Partial<Transaction> = {}, rule: RecurringRule = ruleOf("Card bill", 900, "2027-02-05")): Promise<void> => {
    const paid = typedBy(AP, "2027-02-05", 900, { type: "transfer", transferToAccountId: "Card", note: "Statement auto-pay", ...over });
    const { asks, toAdd } = planRecurring([rule], [account("Bank"), account("Other"), card()], [paid], "2027-02-10");
    eq(`${asks.length} asked, ${toAdd.length} added`, "0 asked, 1 added", what);
  };
  eq(planRecurring([ruleOf("Card bill", 900, "2027-02-09")], [account("Bank"), card()], [typedBy(AP, "2027-02-05", 900, { type: "transfer", transferToAccountId: "Card" })], "2027-02-10").asks.length, 1, "four days apart: asked");
  await isAsked("another amount", { amount: 1234 });
  await isAsked("five days apart", {}, ruleOf("Card bill", 900, "2027-02-10"));
  await isAsked("an income of that amount", {}, ruleOf("Salary", 900, "2027-02-05", { type: "income" }));
  await isAsked("out of another account", { accountId: "Other" });
  await isAsked("in another currency", { currency: "USD" });
  await isAsked("a transfer that a person made", { id: "typed" });
  // Once it was said that this rule is the card's bill, auto-pay's payments of that card have its name.
  const known: RecurringRule = { ...ruleOf("Card bill", 900, "2027-01-05"), settled: { "2027-01-05": "autopay:Card:2026-12-20" } };
  const march = (over: Partial<Transaction> = {}): string => {
    const { asks, toAdd } = planRecurring([known], [account("Bank"), card()], [typedBy("autopay:Card:2026-12-20", "2027-01-05", 900, { type: "transfer", transferToAccountId: "Card" }), typedBy(AP, "2027-02-05", 1234, { type: "transfer", transferToAccountId: "Card", ...over })], "2027-02-10");
    return `${asks.map((a) => a.due).join()} asked, ${toAdd.length} added`;
  };
  eq(march(), "2027-02-05 asked, 0 added", "the month after it was said, with another amount: asked again");
  eq(march({ amount: 1801 }), " asked, 1 added", "…not with more than double");
  eq(march({ date: "2027-02-10" }), " asked, 1 added", "…nor five days later");
  eq(march({ id: "autopay:Second:2027-01-20" }), " asked, 1 added", "…nor of another card");
}

section("[card bill] the bank's file has the recurring one, and auto-pay records it after that");
{
  const file: Row[] = [["2027-02-01", "SHOP", -100], ["2027-02-05", "ACH D 1", -900]];
  const TWO = "stray Card bill 2027-02-05 autopay";
  const start = async (): Promise<Book> => {
    const b = await withBill();
    await b.brings(file, { same: group("same") });
    eq(`${b.entries()} | ${b.balance()}`, "02-01 SHOP 100, 02-05 Card bill 900* | 99000", "(one payment, and the bank has it: 100,000 - 100 - 900)");
    await b.type(typedBy("Shoes", "2027-01-10", 900, { accountId: "Card" }));
    return b;
  };
  const b = await start();
  eq(`${b.entries("2027-02-02")} | ${b.balance()} | ${b.asks()}`, `${ONE}, 02-05 Card bill 900* | 98100 | ${TWO}`, "the shoes are typed on the card, so auto-pay pays them: asked");
  await b.store.answerRecurringStray("recurring:card bill:2027-02-05", "delete", AP);
  await b.look();
  eq(`${b.entries("2027-02-02")} | ${b.balance()} | ${b.asks()}`, `${ONE}* | 99000 | `, "yes: auto-pay's is the payment, and stands for the bank's row");
  eq(b.plan(file).transactions.length, 0, "the file has nothing new");
  await b.store.deleteTransaction("Shoes");
  await b.look();
  eq(`${b.entries("2027-02-02")} | ${b.balance()}`, `${ONE}* | 99000`, "no shoes: the bank has taken it all the same");
  const no = await start();
  await no.store.answerRecurringStray("recurring:card bill:2027-02-05", "keep", AP);
  await no.look();
  eq(`${no.balance()} | ${no.asks()}`, "98100 | ", "no: two payments");
}

section("[card bill] a device that has the rule, but not auto-pay's payment");
{
  // The rule fell due on the 3rd, auto-pay's on the 5th. Another device had both, and its date is ahead.
  const rule: RecurringRule = { ...ruleOf("Card bill", 900, "2027-02-03"), settled: { "2027-02-03": AP } };
  const at = async (day: string, c: Account): Promise<Book> => {
    const b = await Book.on(day, [account("Bank"), c]);
    await b.type(typedBy("shoes", "2027-01-10", 900, { accountId: "Card" }));
    await b.adapter!.batch([{ collection: "recurring", op: "put", value: rule }]);
    return new Book(await createPortfolioStore(b.adapter!), day, b.adapter);
  };
  const b = await at("2027-02-04", card());
  await b.look();
  eq(`${b.entries()} | ${b.asks()}`, " | ", "on the 4th auto-pay's is still to come: the recurring one isn't added in its place");
  await b.open("2027-02-05");
  eq(`${b.entries()} | ${b.balance()}`, `${ONE} | 99100`, "on the 5th it is there");
  for (const [what, c] of [["auto-pay is off", card({ autopay: undefined })], ["the card is archived", card({ archived: true })], ["the paying account is another", card({ autopay: { ...AUTOPAY, fromAccountId: "Gone" } })]] as [string, Account][]) {
    const off = await at("2027-02-04", c);
    await off.look();
    eq(`${off.entries()} | ${off.balance()} | ${off.asks()}`, "02-03 Card bill 900 | 99100 | ", `${what}, so nobody will: the recurring one is added`);
  }
}

{
  // A day before the statement closes by this device's date, and the rule has it due already.
  const rule: RecurringRule = { ...ruleOf("Card bill", 900, "2027-01-19"), settled: { "2027-01-19": AP } };
  const accounts = [account("Bank"), card({ autopay: { ...AUTOPAY, dueDay: 21 } })];
  const shoes = typedBy("shoes", "2027-01-10", 900, { accountId: "Card" });
  eq(planRecurring([rule], accounts, [shoes], "2027-01-19").toAdd.length, 0, "the statement hasn't closed yet: auto-pay will make it");
  eq(planRecurring([rule], [account("Bank"), card({ autopay: undefined })], [shoes], "2027-01-19").toAdd.length, 1, "…and without auto-pay the rule does");
}

section("[card bill] two devices");
{
  goTo("2027-03-10");
  const { back } = Household;
  eq(back(0), "2027-03-10", "(the day)");
  const start = async (bill = 900, first = "2027-03-05"): Promise<Household> => {
    const h = await Household.start();
    await h.phone.store.saveAccount({ ...card({ name: "Card", openingBalanceDate: back(12) }), id: "CARD", autopay: { ...AUTOPAY, fromAccountId: "BANK" } });
    await h.phone.store.saveRecurring({ ...ruleOf("Card bill", bill, first), terms: [{ from: first, amount: bill, accountId: "BANK", personId: "p1" }] });
    await both(h);
    return h;
  };
  /** With the bill of March, or February's as well. */
  const startWith = (bills: number): Promise<Household> => start(900, bills === 1 ? undefined : "2027-02-05");
  const TWO: Row[] = [["2027-01-10", "SHOES", -900], ["2027-02-10", "BAG", -900], ["2027-03-07", "TEA", -20]];
  /** Some time goes by, and each syncs and looks, more often than it takes. */
  const both = async (h: Household): Promise<void> => {
    for (let i = 0; i < 3; i++) for (const d of [h.phone, h.tablet]) {
      later();
      await h.syncs(d);
      await d.store.reconcileAutopay("2027-03-10");
    }
  };
  const file: Row[] = [["2027-02-10", "SHOES", -900], ["2027-03-07", "TEA", -20]];
  const on = (h: Household, d: Household["phone"]): string => `${new Book(d.store, "2027-03-10").entries("2027-03-01", "BANK")} | ${h.bank(d)} | ${h.strays(d)}`;
  const one = "03-05 Statement auto-pay 900 | 9100 | ";
  const own = "03-05 Card bill 900 | 9100 | ";
  {
    const h = await start();
    eq(on(h, h.tablet), own, "before: 10,000 - 900");
    const phone = new Book(h.phone.store, "2027-03-10");
    const id = await phone.brings(file, OUT, "CARD");
    eq(on(h, h.phone), one, "the phone imports the card's file");
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${one} / ${one} / `, "one payment on both, and nothing asked");
    await phone.undo(id);
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${own} / ${own} / `, "undone: once on both");
    await phone.brings(file, OUT, "CARD");
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${one} / ${one} / `, "the file once more: auto-pay's on both");
  }
  for (const [what, busy] of [["the tablet has nothing of its own", false], ["the tablet has work of its own each time", true]] as [string, boolean][]) {
    // The bill is 920, and a tea of 20 is on the statement already: auto-pay has a payment before and after.
    const h = await start(920);
    const phone = new Book(h.phone.store, "2027-03-10");
    const works = async (n: number): Promise<void> => {
      if (busy) await h.tablet.store.saveTransaction(h.expense(`work ${n}`, "2027-01-02", 1, "Work"));
    };
    const says = async (due: string, bank: number, label: string): Promise<void> => {
      await both(h);
      const left = bank - (busy ? h.tablet.store.getState().transactions.filter((t) => t.note === "Work").length : 0);
      eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${due} | ${left} |  / ${due} | ${left} |  / `, `${what}: ${label}`);
    };
    await h.phone.store.saveTransaction({ ...typedBy("tea", "2027-02-12", 20), accountId: "CARD" });
    await says("03-05 Statement auto-pay 20, 03-05 Card bill 920", 9060, "before: 10,000 - 920 - 20");
    const id = await phone.brings(file, OUT, "CARD");
    await works(1);
    await says("03-05 Statement auto-pay 920", 9080, "imported: auto-pay pays the shoes and the tea");
    await phone.undo(id);
    await works(2);
    await says("03-05 Statement auto-pay 20, 03-05 Card bill 920", 9060, "undone: the bill is there again, on both");
    const again = await phone.brings(file, OUT, "CARD");
    await works(3);
    await says("03-05 Statement auto-pay 920", 9080, "the file once more");
    await phone.undo(again);
    await works(4);
    await says("03-05 Statement auto-pay 20, 03-05 Card bill 920", 9060, "…and undone once more");
    await h.tablet.store.deleteTransaction("recurring:card bill:2027-03-05");
    await h.phone.store.saveTransaction(h.expense("lunch", "2027-01-03", 100, "Lunch"));
    await says("03-05 Statement auto-pay 20", 9880, "a person deletes the bill on the tablet then: gone from both. 10,000 - 20 - 100 for a lunch");
  }
  for (const [who, first] of [["phone", false], ["tablet", false], ["phone", true], ["tablet", true]] as ["phone" | "tablet", boolean][]) {
    // Both import the card's file and take the bill out, and one undoes it. `first`: before it heard of the other's.
    const h = await start();
    const [d, other] = who === "phone" ? [h.phone, h.tablet] : [h.tablet, h.phone];
    const [mine, theirs] = [new Book(d.store, "2027-03-10"), new Book(other.store, "2027-03-10")];
    const id = await mine.brings(file, OUT, "CARD");
    later();
    await theirs.brings(file, OUT, "CARD");
    if (!first) await both(h);
    if (!first) eq(`${on(h, d)} / ${on(h, other)} / ${h.differences()}`, `${one} / ${one} / `, `both import the card's file: one payment`);
    later();
    await mine.undo(id);
    eq(on(h, d), own, `the ${who} undoes its import${first ? " before it hears of the other's" : ""}: the bill's own there once more`);
    await both(h);
    if (!first) {
      eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${own} / ${own} / `, "…and on both: the other device had nothing new, so it loads what the undo left");
      continue;
    }
    // The rows stay, as the other device's import of them wasn't undone. So auto-pay pays them, and the bill is there too.
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, Array(2).fill("03-05 Statement auto-pay 900, 03-05 Card bill 900 | 8200 | 2027-03-05:alike").join(" / ") + " / ", "…and on both, with a question about the two: 10,000 - 2 x 900");
    await other.store.answerRecurringStray("recurring:card bill:2027-03-05", "delete", "autopay:CARD:2027-02-20");
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${one} / ${one} / `, "…Yes, the same: 10,000 - 900 on both");
  }
  {
    // The tablet has work of its own each time, so the two are merged.
    const h = await start();
    const phone = new Book(h.phone.store, "2027-03-10");
    await phone.brings(file, OUT, "CARD");
    await h.tablet.store.saveTransaction(h.expense("lunch", "2027-03-09", 100, "Lunch"));
    await both(h);
    const lunch = (s: string, bank: number): string => s.replace(" | 9100", `, 03-09 Lunch 100 | ${bank}`);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${lunch(one, 9000)} / ${lunch(one, 9000)} / `, "merged: one payment");
    // The shoes go back on the phone, while the tablet works on.
    await h.phone.store.saveTransaction({ ...returned, date: "2027-02-15", accountId: "CARD" });
    await h.phone.store.reconcileAutopay("2027-03-10");
    eq(on(h, h.phone), lunch(own, 9000), "returned on the phone: the recurring one again");
    await h.tablet.store.saveTransaction(h.expense("tea", "2027-03-10", 10, "Tea"));
    await both(h);
    const tea = (s: string): string => lunch(s, 8990).replace("Lunch 100", "Lunch 100, 03-10 Tea 10");
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${tea(own)} / ${tea(own)} / `, "…and on both after a merge");
  }
  {
    // Two bills go in one import, and the tablet has work of its own.
    const h = await startWith(2);
    await new Book(h.phone.store, "2027-03-10").brings(TWO, OUT, "CARD");
    await h.tablet.store.saveTransaction(h.expense("lunch", "2027-03-09", 100, "Lunch"));
    await both(h);
    const settled = (d: Household["phone"]): string => Object.values(d.store.getState().recurring[0]!.settled ?? {}).join();
    eq(`${settled(h.phone)} / ${settled(h.tablet)}`, "autopay:CARD:2027-01-20,autopay:CARD:2027-02-20 / autopay:CARD:2027-01-20,autopay:CARD:2027-02-20", "both are auto-pay's, on both");
    eq(`${h.bank(h.phone)} ${h.bank(h.tablet)}`, "8100 8100", "10,000 - 2 x 900 - 100");
  }
  {
    // Auto-pay is switched off on the tablet while the phone imports.
    const h = await start();
    await new Book(h.phone.store, "2027-03-10").brings(file, OUT, "CARD");
    await h.tablet.store.saveAccount({ ...h.tablet.store.getState().accounts.find((a) => a.id === "CARD")!, autopay: undefined });
    await both(h);
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)} / ${h.differences()}`, `${one} / ${one} / `, "switched off there: the payment that is made stays the one");
  }
  for (const bills of [1, 2]) {
    // An older version of the app on the tablet: it drops the rules, and auto-pay's payment too once the shoes went back.
    const h = await startWith(bills);
    await new Book(h.phone.store, "2027-03-10").brings(bills === 1 ? file : TWO, OUT, "CARD");
    await both(h);
    const back = (id: string, d: Household["phone"]): Promise<void> =>
      d.store.saveTogether({ transactions: ["2027-01-15", "2027-02-15"].slice(-bills).map((date) => ({ ...returned, id: `${id} ${date}`, date, accountId: "CARD" })) });
    await back("back", h.phone);
    await h.phone.store.reconcileAutopay("2027-03-10");
    await h.phone.store.saveTransaction(h.expense("lunch", "2027-03-09", 100, "Lunch"));
    await back("back too", h.tablet);
    await h.tablet.sync.syncNow();
    await h.rewrites(h.tablet, (doc) => {
      const data: SnapshotDoc["data"] = { ...doc.data, transactions: doc.data.transactions!.filter((t) => !t.id.startsWith("autopay:")) };
      delete data.recurring;
      return { ...doc, data };
    });
    await both(h);
    const left = `03-05 Card bill 900, 03-09 Lunch 100 | ${9900 - bills * 900} | `;
    eq(`${on(h, h.phone)} / ${on(h, h.tablet)}`, `${left} / ${left}`, `neither has auto-pay's, ${bills} taken out for it: the recurring one is there, not none`);
  }
}

done();
