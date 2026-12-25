// Which way imported money went (BUG-12, BUG-42, BUG-99), and the answers given on the review
// (BUG-50, BUG-91, BUG-107). Every expected figure is worked out by hand from the rows in the test.

import { parseCsvTable } from "../src/lib/util/csv";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import {
  chooseReading,
  directionOfWord,
  guessReading,
  isProved,
  pastReading,
  proveByBalance,
  signByBalance,
  turnable,
  withKinds,
  type PastReading,
  type Reading,
} from "../src/features/portfolio/domain/import/direction";
import { answeredPlan, NO_ANSWERS, reviewedPlan, withPlan, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { onlyInMarked, tidyNumbers } from "../src/features/portfolio/domain/import/common";
import {
  NEW_ENTITY,
  planTransactionImport,
  toCanonicalTxnRows,
  type TxnColumnMap,
  type TxnTypeMap,
  type TxnImportContext,
} from "../src/features/portfolio/domain/import/transactions";
import { effectText, importEffect, likelyAnswer } from "../src/features/portfolio/ui/import-figures";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import type { Account, AccountType, Category, Person } from "../src/features/portfolio/model/types";
import { done, eq, ok, section } from "./_harness";

const TODAY = "2026-12-23";
const MAP: TxnColumnMap = { date: "Date", amount: "Amount", note: "Note", balance: "Balance" };
type Guess = ReturnType<typeof guessReading>;
/** The file read the way the app picks by itself: "how it knows | out, in | what fits". */
const guess = (csv: string, debt: boolean | null = false, map: Partial<TxnColumnMap> = {}): Guess =>
  guessReading(parseCsvTable(csv), { ...MAP, ...map }, { dayFirst: true, debt });
const read = (csv: string, debt: boolean | null = false, map: Partial<TxnColumnMap> = {}): string => {
  const g = guess(csv, debt, map);
  const cols = { ...MAP, ...map };
  const table = g.reading.mode === "balance" ? signByBalance(parseCsvTable(csv), cols, { dayFirst: true }) : parseCsvTable(csv);
  const { rows } = toCanonicalTxnRows(table, cols, { dayFirst: true, ...g.reading });
  const sum = (k: string): number => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.amount, 0);
  return `${g.by ?? "ask"} | ${sum("expense")} out, ${sum("income")} in | ${g.proof ? `${g.proof.agree} of ${g.proof.steps}` : "no balance"}`;
};
/** One file after another on one account: what is read, and what is remembered. */
const next = (csv: string, past: PastReading | null, said: Reading | null = null, map: TxnColumnMap = { date: "Date", amount: "Amount", note: "Note" }, types: TxnTypeMap = {}, debt = true) => {
  const file = parseCsvTable(csv);
  const table = tidyNumbers(file, [map.amount], false, onlyInMarked(file, map.amount, past?.marks === "in") ? map.amount : undefined);
  const about = { dayFirst: true, debt };
  const g = guessReading(table, map, { ...about, last: past?.reading });
  const chosen = chooseReading(table, map, about, g, said, types, past);
  const { rows } = toCanonicalTxnRows(table, map, { dayFirst: true, ...chosen.reading });
  const sum = (k: string): number => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.amount, 0);
  return { text: `${g.by ?? (said || chosen.asLast ? "known" : "ask")} | ${sum("expense")} out, ${sum("income")} in`, past: pastReading(file, table, map, g, chosen, said, types, past), ask: g.ask, filled: chosen.filled, below: chosen.reading.belowZero ?? false };
};
const reversed = (csv: string): string => {
  const [head, ...rows] = csv.trim().split("\n");
  return [head, ...rows.reverse()].join("\n") + "\n";
};

section("[direction] the running balance says which way each row went, in both file orders");
{
  // 5,025 before; rent 1,200 out, pay 5,000 in, groceries 60 out, 25 back.
  const bank = "Date,Note,Amount,Balance\n2026-03-14,Rent,-1200,3825\n2026-03-15,Pay,5000,8825\n2026-03-16,Grocer,-60,8765\n2026-03-17,Refund,25,8790\n";
  for (const [order, csv] of [["oldest first", bank], ["newest first", reversed(bank)]]) {
    eq(read(csv!), "balance | 1260 out, 5025 in | 3 of 3", `a bank file, ${order}: minus is out`);
    const g = guess(csv!);
    eq(`${g.proof!.newestFirst}|${g.proof!.last!.date}|${g.proof!.last!.balance}`, `${order === "newest first"}|2026-03-17|8790`, `the balance after its last row, ${order}`);
  }
  // The same bank writing money out without a minus, and money in with one.
  const odd = "Date,Note,Amount,Balance\n2026-03-14,Rent,1200,3825\n2026-03-15,Pay,-5000,8825\n2026-03-16,Grocer,60,8765\n";
  // An overdrawn account whose balance has no minus looks just like it, so it is asked, once.
  eq(guess(odd).ask?.balance, true, "a bank that writes money in with a minus: asked");
  const said = guess(odd).ask!.answers[guess(odd).ask!.row === 1 ? "income" : "expense"].reading;
  const first = next(odd, null, said, MAP, {}, false);
  eq(first.text, "known | 1260 out, 5000 in", "and read right with the answer");
  eq(next("Date,Note,Amount,Balance\n2026-04-14,Rent,1200,7565\n2026-04-15,Pay,-5000,12565\n", first.past, null, MAP, {}, false).text, "known | 1200 out, 5000 in", "April isn't asked about");
  // Every amount plain, no type column: all out, and the balance proves it.
  const plain = "Date,Note,Amount,Balance\n2026-03-14,Rent,1200,3800\n2026-03-15,Shop,300,3500\n2026-03-16,Shop,60,3440\n";
  eq(read(plain), "balance | 1560 out, 0 in | 2 of 2", "plain amounts with a falling balance: all money out");
  eq(read("Date,Note,Amount,Balance\n2026-03-14,Pay,1200,3800\n2026-03-15,Pay,300,4100\n2026-03-16,Pay,60,4160\n"), "balance | 0 out, 1560 in | 2 of 2", "with a rising balance: all money in");
}

section("[direction] a card's balance is what is owed");
{
  // 0 owed; cafe 12.50, fuel 60, shoes 140, then 212.50 paid.
  const card = "Date,Note,Amount,Balance\n2026-03-14,CAFE,12.50,12.50\n2026-03-15,FUEL,60,72.50\n2026-03-18,SHOES,140,212.50\n2026-03-20,PAYMENT,-212.50,0\n";
  for (const csv of [card, reversed(card)]) eq(read(csv, true), "balance | 212.5 out, 212.5 in | 3 of 3", "purchases are spending, the payment is money in");
  eq(guess(card, true).proof!.last!.balance, -0, "nothing owed at the end");
  // Out and in differ here, so a file read backwards shows: 72.50 spent, 50 paid, 22.50 owed.
  const part = "Date,Note,Amount,Balance\n2026-03-14,CAFE,12.50,12.50\n2026-03-15,FUEL,60,72.50\n2026-03-20,PAYMENT,-50,22.50\n";
  eq(read(part, true), "balance | 72.5 out, 50 in | 2 of 2", "a balance that grows with a purchase is what is owed");
  eq(guess(part, true).proof!.last!.balance, -22.5, "22.50 owed after the last row");
  eq(read(part, false), "balance | 50 out, 72.5 in | 2 of 2", "the same file for a bank account goes the other way");
  // A card file whose balance is written below zero is read as money you have.
  const below = "Date,Note,Amount,Balance\n2026-03-14,CAFE,-12.50,-12.50\n2026-03-15,FUEL,-60,-72.50\n2026-03-20,PAYMENT,50,-22.50\n";
  eq(read(below, true), "balance | 72.5 out, 50 in | 2 of 2", "a balance written below zero");
  eq(guess(below, true).proof!.last!.balance, -22.5, "22.50 still owed");
  // The file has rows of several accounts, not all of one kind: the balance proves nothing.
  eq(read(card, null), "ask | 212.5 out, 212.5 in | no balance", "kind of account not known: ask instead of trusting the balance");
}

section("[direction] a type column is settled by the balance, then by whole words, else asked");
{
  const typed = "Kind,Date,Note,Amount,Balance\nACH_DEBIT,2026-03-14,Rent,-1200,3825\nACH_CREDIT,2026-03-15,Pay,5000,8825\nDEBIT_CARD,2026-03-16,Grocer,-60,8765\nMISC,2026-03-17,Refund,25,8790\n";
  eq(read(typed, false, { type: "Kind" }), "balance | 1260 out, 5025 in | 3 of 3", "signed amounts next to a type column (the defaults used to make them all spending)");
  // No signs: only the type says it, and one of the words means nothing by itself.
  const words = "Kind,Date,Note,Amount,Balance\nPOS,2026-03-14,Shop,40,960\nPOS,2026-03-15,Shop,60,900\nNEFT,2026-03-16,Pay,500,1400\nPOS,2026-03-17,Shop,10,1390\n";
  const g = guess(words, false, { type: "Kind" });
  eq(`${g.by}|${JSON.stringify(g.reading.typeMap)}`, 'balance|{"POS":"expense","NEFT":"income"}', "each value's direction comes from the balance");
  eq(read(words, false, { type: "Kind" }), "balance | 110 out, 500 in | 3 of 3", "40 + 60 + 10 out, 500 in");
  // Without the balance those two words can't be known: both are left for the person.
  const open = guess(words, false, { type: "Kind", balance: undefined });
  eq(`${open.by}|${open.reading.mode}|${JSON.stringify(open.reading.typeMap)}`, "undefined|single|{}", "no balance and no known word: ask");
  const half = guess("Kind,Date,Note,Amount\nDebit,2026-03-14,Shop,40\nNEFT,2026-03-16,Pay,500\n", false, { type: "Kind", balance: undefined });
  eq(`${half.by}|${half.reading.mode}|${JSON.stringify(half.reading.typeMap)}`, 'undefined|typeColumn|{"Debit":"expense"}', "one known word: the other has to be answered");
  const crdr = guess("Kind,Date,Note,Amount\nDR,2026-03-14,Shop,40\nCR,2026-03-16,Pay,500\n", false, { type: "Kind", balance: undefined });
  eq(`${crdr.by}|${JSON.stringify(crdr.reading.typeMap)}`, 'words|{"DR":"expense","CR":"income"}', "DR and CR settle it");

  const said = (v: string): string => directionOfWord(v) ?? "?";
  eq(["Credit Card", "Debit Card", "Credit Card Payment", "Transfer", "POS", "Interest", "Interest Paid"].map(said).join(","), "?,?,?,?,?,?,?", "these don't say a direction");
  eq(["Purchase Reversal", "Debit Return", "Cancelled purchase", "Fee adjustment", "Chargeback", "Charge back"].map(said).join(","), "?,?,?,?,?,?", "nor do these, as they turn the other word round");
  eq(["Income Tax", "ATM Withdrawal", "Debit", "DR", "D", "Card Purchase", "Annual Fee", "Interest Charge"].map(said).join(","), "expense,expense,expense,expense,expense,expense,expense,expense", "money out");
  eq(["Direct Deposit", "Interest Credit", "POS Refund", "Purchase refund", "Dividend", "CR", "C", "Salary"].map(said).join(","), "income,income,income,income,income,income,income,income", "money in");
}

const kindsOf = (rows: string, debt = false): string => read(`Date,Kind,Note,Amount\n${rows}`, debt, { type: "Kind", balance: undefined });

section("[direction] words and signs in one file: the words say what a minus means");
{
  const kinds = kindsOf;
  eq(kinds("2026-01-01,Purchase,Shop,-40\n2026-01-02,Payment,Pay,500\n2026-01-03,Interest,Bank,5\n"), "words | 40 out, 505 in | no balance", "purchases have the minus, so interest without one came in");
  eq(kinds("2026-01-01,Debit,Shop,-40\n2026-01-02,Credit,Pay,500\n2026-01-03,Interest,Bank,-5\n"), "words | 45 out, 500 in | no balance", "a word of each side, money out with the minus: interest with one was paid");
  eq(kinds("2026-01-01,Debit,Shop,40\n2026-01-02,Credit,Pay,-500\n2026-01-03,Interest,Bank,-5\n"), "words | 40 out, 505 in | no balance", "and money in with it");
  // A card: purchases plain, money in with a minus. 40 + 60 + 8 + 5 of interest charged, 12 and 100 back.
  const card = "2026-01-01,Purchase,Shop,40\n2026-01-02,Purchase,Shop,60\n2026-01-02,Purchase,Cafe,8\n2026-01-03,Purchase,Shop back,-12\n2026-01-04,Interest,Card,5\n2026-01-05,Payment,Paid,-100\n";
  eq(kinds(card, true), "words | 113 out, 112 in | no balance", "one purchase with a minus was taken back, and interest is a cost here");
  eq(kinds("2026-01-01,Refund,Shop,-12\n2026-01-02,Interest,Card,5\n", true), "words | 5 out, 12 in | no balance", "only a refund is known: its minus is money in");
  eq(kinds("2026-01-01,Purchase,Shop,40\n2026-01-02,Annual Fee,Card,-20\n").split(" | ")[0], "ask", "a purchase without a minus and a fee with one: asked");
  /** `n` rows of a word, each of the same amount. */
  const times = (n: number, word: string, amount: number): string => Array.from({ length: n }, (_, i) => `2026-02-${String(i + 1).padStart(2, "0")},${word},${word} ${i + 1},${amount}\n`).join("");
  eq(kinds(times(9, "Purchase", -10) + times(9, "Refund", -1)), "words | 90 out, 9 in | no balance", "all of both sides with a minus: it means nothing, and the words count");
  eq(kinds(times(5, "Debit", -10) + times(5, "Credit", -1)), "words | 50 out, 5 in | no balance", "and debit and credit need fewer rows for it");
  eq(kinds(`${times(12, "Purchase", -10)}${times(12, "Refund", -1)}2026-03-01,Purchase,Back,4\n`), "words | 120 out, 16 in | no balance", "there a row without one was taken back");
  eq(kinds("2026-01-01,Purchase,Shop,-40\n2026-01-02,Refund,Shop,-12\n").split(" | ")[0], "ask", "one of each could as well be a refund that was taken back: asked");
  // Purchases of 40, 60 and 5 and one of -15 taken back; a refund of 10, also without a minus.
  eq(kinds("2026-01-01,Purchase,Shop,40\n2026-01-02,Purchase,Shop,60\n2026-01-02,Purchase,Cafe,5\n2026-01-03,Purchase,Shop,-15\n2026-01-04,Refund,Shop,10\n"), "words | 105 out, 25 in | no balance", "by the words, a row whose sign isn't its word's usual one went the other way");
  const nothing = guess("Date,Kind,Note,Amount\n2026-01-01,Interest,x,40\n2026-01-02,Payment,y,60\n", true, { type: "Kind", balance: undefined });
  eq(`${nothing.by}|${nothing.reading.mode}`, "undefined|typeColumn", "no known word, but words about how money moves: each is asked about");
  const topics = guess("Date,Kind,Note,Amount\n2026-01-01,Food,x,40\n2026-01-02,Rent,y,60\n", false, { type: "Kind", balance: undefined });
  eq(`${topics.by}|${topics.reading.mode}`, "undefined|single", "what it was for says nothing about the way it went");
}

section("[direction] a word with a minus on some of its rows: one row is asked about, and each answer reads the whole file");
{
  /** The row asked about, and the money out and in with each answer. */
  const asks = (rows: string, debt = false, over: Partial<TxnColumnMap> = { balance: undefined }): string => {
    const csv = `Date,Kind,Note,Amount${over.balance ? ",Balance" : ""}\n${rows}`;
    const g = guess(csv, debt, { type: "Kind", ...over });
    if (g.by !== undefined || !g.ask) return `not asked: ${g.by}`;
    const cols = { ...MAP, type: "Kind", ...over };
    const { row, words, other, answers } = g.ask;
    const both: string[] = [];
    const said = (["expense", "income"] as const).map((kind) => {
      const { reading, out, in: inn, open, kinds } = answers[kind];
      if (other !== undefined) both.push(kinds.get(other + 1)![0]!);
      const table = reading.mode === "balance" ? signByBalance(parseCsvTable(csv), cols, { dayFirst: true }) : parseCsvTable(csv);
      const read = toCanonicalTxnRows(table, cols, { dayFirst: true, ...reading }).rows;
      const sum = (k: string): number => read.filter((r) => r.kind === k).reduce((s, r) => s + r.amount, 0);
      return `${sum("expense")} out (${out}), ${sum("income")} in (${inn})${open ? `, ${open} open` : ""}`;
    });
    const name = (i: number): string => parseCsvTable(csv).rows[i]!.Note!;
    return `${name(row)} [${words ? "words" : ""}${other === undefined ? "" : `: ${name(other)} ${both.join("/")}`}] spent: ${said[0]} | received: ${said[1]}`;
  };
  // Shoes for 4,000, 1,500 of it taken back, a salary of 60,000. Spent: 4,000 out, 1,500 + 60,000 in.
  // Received: a minus is money out in this file, so 1,500 out and 64,000 in.
  eq(asks("2026-11-01,Debit,Shoes,4000\n2026-11-05,Debit,Part back,-1500\n2026-11-30,Credit,Salary,60000\n"), "Shoes [words: Part back i/e] spent: 4000 out (1), 61500 in (2) | received: 1500 out (1), 64000 in (2)", "one Debit with a minus and one without");
  // A deposit of 5,000 that was returned, next to spending of 300.
  eq(kindsOf("2026-11-01,Debit,Shop,300\n2026-11-05,Credit,Cheque,5000\n2026-11-08,Credit,Returned,-5000\n"), "words | 5300 out, 5000 in | no balance", "one Credit with a minus and one without, and a Debit without: the minus took it back");
  // Money in has a minus here, so the sign of a purchase says it too.
  eq(asks("2026-11-01,Purchase,Shop,40\n2026-11-05,Purchase,Part back,-12\n2026-11-30,Payment received,Paid,-100\n", true), "Part back [words: Shop i/e] spent: 112 out (2), 40 in (1) | received: 40 out (1), 112 in (2)", "a card that writes money in with a minus");
  eq(kindsOf("2026-11-01,Purchase,Shop,40\n2026-11-02,Purchase,Shop,50\n2026-11-03,Purchase,Shop,60\n2026-11-05,Purchase,Part back,-12\n2026-11-30,Payment,Paid,-100\n", true), "words | 150 out, 112 in | no balance", "with a few more purchases it isn't asked");
  const two = "2026-11-01,Purchase,Shop,-40\n2026-11-05,Purchase,Shop,-60\n2026-11-30,Purchase,Part back,10\n";
  eq(asks(two, true), "Shop [words: Part back i/e] spent: 100 out (2), 10 in (1) | received: 10 out (1), 100 in (2)", "a card, two with a minus and one without: asked");
  eq(kindsOf(two), "words | 100 out, 10 in | no balance", "a bank that has them so: a minus is money out there");
  eq(asks(`${two}2026-11-06,Purchase,Shop,-5\n`, true), "not asked: words", "three to one is clear on a card too");
  // Two words that disagree. Spent: the minus takes the fee back. Received: a minus is money out.
  eq(asks("2026-01-01,Purchase,Shop,40\n2026-01-02,Annual Fee,Card,-20\n"), "Shop [words: Card i/e] spent: 40 out (1), 20 in (1) | received: 20 out (1), 40 in (1)", "a purchase without a minus and a fee with one");
  // Two with a minus and two without. Spent: 10 + 5 out, 20 + 30 taken back. Received: the sign says it.
  eq(asks("2026-11-01,Purchase,Odd,10\n2026-11-02,Purchase,a,-20\n2026-11-03,Purchase,b,-30\n2026-11-04,Annual Fee,Card,5\n"), "Odd [words: a i/e] spent: 15 out (2), 50 in (2) | received: 50 out (2), 15 in (2)", "as many with a minus as without");
  eq(kindsOf("2026-11-01,Debit,a,10\n2026-11-02,Debit,b,-20\n2026-11-03,Withdrawal,c,-1\n2026-11-04,Withdrawal,d,-2\n2026-11-05,Withdrawal,e,-3\n"), "words | 26 out, 10 in | no balance", "a word with one of each, beside one that always has a minus: that one says it");
  // One fee against five purchases was taken back: 40 + 60 + 8 + 5 + 7 = 120 out.
  const five = [40, 60, 8, 5, 7].map((n, i) => `2026-01-0${i + 1},Purchase,Shop,${n}\n`).join("");
  eq(kindsOf(`${five}2026-01-09,Annual Fee,Waived,-20\n`, true), "words | 120 out, 20 in | no balance", "one fee with a minus beside five purchases without: it was taken back");
  // Three of five Debits have a minus, and the balance shows that those three came in.
  eq(read("Date,Kind,Note,Amount,Balance\n2026-11-01,Debit,a,100,900\n2026-11-02,Debit,b,-20,920\n2026-11-03,Debit,c,-30,950\n2026-11-04,Debit,d,-10,960\n2026-11-05,Debit,e,40,920\n2026-11-06,Credit,f,500,1420\n", false, { type: "Kind" }), "balance | 140 out, 560 in | 5 of 5", "with a balance nothing is asked: a minus takes a Debit back");
  // Purchases go out and one came back; what "Payment" is, nothing says: it has no minus either.
  const card = guess("Date,Kind,Note,Amount\n2026-01-01,Purchase,a,40\n2026-01-02,Purchase,b,60\n2026-01-03,Purchase,c,8\n2026-01-04,Purchase,back,-12\n2026-01-05,Payment,paid,100\n", true, { type: "Kind", balance: undefined });
  eq(`${card.by}|${card.ask}|${card.reading.mode}|${JSON.stringify(card.reading.typeMap)}`, 'undefined|undefined|typeColumn|{"Purchase":"expense"}', "a word that isn't known and has the same sign is asked about by itself");
  eq(kindsOf("2026-01-01,Purchase,a,40\n2026-01-02,Payment,paid,-100\n", true), "words | 40 out, 100 in | no balance", "one with the other sign isn't");
  // The same card: "Payment" is known as money in there only for what the signs mean.
  eq(kindsOf("2026-01-01,POS,a,40\n2026-01-02,POS,b,60\n2026-01-03,Payment,paid,-100\n", true), "words | 100 out, 100 in | no balance", "no other word is known: the payment shows what a minus means");
  eq(kindsOf("2026-01-01,POS,a,40\n2026-01-02,POS,b,60\n2026-01-03,Payment,paid,-100\n").split(" | ")[0], "ask", "at a bank it can be money out: asked");
  eq(kindsOf("2026-01-01,POS,a,-40\n2026-01-02,Payment,b,100\n").split(" | ")[0], "ask", "nor does it say there what a minus means");

  // One waived fee is the only word that is known, and it isn't enough to turn the whole card round.
  const waived = "2026-11-01,POS,Grocer,2000\n2026-11-02,POS,Fuel,1500\n2026-11-03,POS,Shoes,900\n2026-11-04,POS,Cafe,100\n2026-11-18,Fee,Reversed,-500\n";
  eq(asks(waived, true), "Grocer [words: Reversed i/e] spent: 4500 out (4), 500 in (1) | received: 500 out (1), 4500 in (4)", "a card where only a fee is known, and it has a minus: asked");
  eq(kindsOf(`${waived}2026-11-20,Payment,Paid,-5000\n`, true).split(" | ").slice(1, 2).join(), "4500 out, 5500 in", "with a payment too it starts from the right reading");
  // A bank: 20 and 30 paid by card, a charge of 5 refunded, 90 received. One word is known, and its row is the odd one.
  eq(asks("2026-11-01,Card payment,a,-20\n2026-11-02,Card payment,b,-30\n2026-11-07,Charges,Refunded,5\n2026-11-20,Transfer,c,90\n"), "a [words: Refunded i/e] spent: 50 out (2), 95 in (2) | received: 95 out (2), 50 in (2)", "a bank file whose one known word is a charge that came back: asked");
  // A salary, spending with a minus, and a charge with one of each: the salary and the rest agree.
  eq(kindsOf("2026-11-01,Salary,Pay,900\n2026-11-02,Card payment,a,-20\n2026-11-03,Card payment,b,-30\n2026-11-04,Charges,c,-5\n2026-11-05,Charges,d,5\n2026-11-06,Withdrawal,e,-40\n2026-11-07,Withdrawal,f,-50\n"), "words | 145 out, 905 in | no balance", "a word with one of each sign, where the others all agree: not asked");

  // The balance is what is left of a limit of 100,000. Purchases of 2,000, 1,500, 3,000 and 100, and
  // 5,000 paid. The words aren't known, and the balance reads them backwards.
  const left = "2026-02-01,POS,Grocer,2000,98000\n2026-02-03,POS,Fuel,1500,96500\n2026-02-05,POS,Shoes,3000,93500\n2026-02-07,NEFT,Paid,5000,98500\n2026-02-09,POS,Cafe,100,98400\n";
  eq(asks(left, true, { balance: "Balance" }), "Fuel [] spent: 6600 out (4), 5000 in (1) | received: 5000 out (1), 6600 in (4)", "a card with the credit left and a column of words: asked");
  // Overpaid: 9,000 paid first, then 2,000 + 1,500 + 500 + 700 spent and 100 back. No balance shows
  // which way the 9,000 went, so it isn't the row to ask about, and isn't counted.
  const over = "2026-02-01,,Paid,9000,-9000\n2026-02-02,,Grocer,2000,-7000\n2026-02-03,,Fuel,1500,-5500\n2026-02-04,,Refund,100,-5600\n2026-02-05,,Shoes,500,-5100\n2026-02-06,,Cafe,700,-4400\n";
  eq(asks(over, true, { type: undefined, balance: "Balance" }), "Grocer [] spent: 13700 out (4), 100 in (1), 1 open | received: 100 out (1), 13700 in (4), 1 open", "plain amounts on an overpaid card: asked about a row the balance shows");
  eq(asks(over.replace("Grocer", ""), true, { type: undefined, balance: "Balance" }).split(" [")[0], "Fuel", "a row with a name rather than one without");
  // The same, with a balance that jumps at the second row and adds up at the four after it.
  let owed = -7050;
  const jump = `2026-02-01,,Paid,9000,-9000\n2026-02-02,,Grocer,2000,-7050\n${Array.from({ length: 4 }, (_, i) => `2026-02-${14 + i},,Shop ${i},10,${(owed += 10)}\n`).join("")}`;
  eq(asks(jump, true, { type: undefined, balance: "Balance" }).split(" [")[0], "Shop 0", "nor about the row where the balance jumps");
  // 900 paid, 120 spent and 120 back. What the balance is shows only on the last two, one each way, so
  // the 900 has no say in whether the file is mostly money in.
  const few = "2026-05-06,,Paid,900,2000\n2026-05-13,,Shop,120,1880\n2026-05-20,,Shop back,120,2000\n";
  eq(asks(few, true, { type: undefined, balance: "Balance" }).split(" [")[0], "Shop back", "a card with one row each way that the balance shows: asked");
  // A bank: a fee of 500 came back (the oldest row), 2,490 received, 500 paid. The balance shows the
  // last two, and the signs say the same of the first; the word Fee would have it as money out.
  const waivedFee = "2026-05-23,Direct Debit,Bill,-500,217730.70\n2026-05-19,Transfer in,Received,2490,218230.70\n2026-05-13,Fee,Waived,500,215740.70\n";
  eq(read(`Date,Kind,Note,Amount,Balance\n${waivedFee}`, false, { type: "Kind" }), "balance | 500 out, 2990 in | 2 of 2", "the signs the balance proves go for the oldest row too");
  // Two deposits of 500 on one day, newest first, 500 before. Oldest first it would be two payments out.
  const day = "2026-03-14,,B,500,1500\n2026-03-14,,A,500,1000\n";
  eq(asks(day, false, { type: undefined, balance: "Balance" }).split(" | ").length, 2, "one day and equal amounts: both orders add up, so it is asked");
  eq(asks("2026-03-14,,B,500,1500\n2026-03-15,,A,500,1000\n", false, { type: undefined, balance: "Balance" }), "not asked: balance", "on two days the dates say which is first");
}

section("[direction] rows that no answer settles are said, and ones left out by status say nothing");
{
  // POS isn't a word that says it, and the balance shows what it is, but not for the oldest row.
  const upi = "Date,Kind,Note,Amount,Balance\n2026-03-01,UPI,From a friend,500,1500\n2026-03-02,UPI,Shop,40,1460\n2026-03-03,UPI,Shop,60,1400\n2026-03-04,Salary,Pay,900,2300\n";
  const g = guess(upi, false, { type: "Kind" });
  eq(`${g.by}|${g.shown?.join()}|${JSON.stringify(g.reading.typeMap)}`, 'balance|UPI|{"Salary":"income","UPI":"expense"}', "UPI is money out by the balance alone");
  const says = (row: number): boolean => !g.shown!.includes(parseCsvTable(upi).rows[row - 1]!.Kind!);
  eq([turnable(g.proof, "typeColumn", (row) => !says(row)).join(), turnable(g.proof, "typeColumn").join()].join("|"), "1|", "so its oldest row can be turned round, and one whose own word says it can't");
  eq(guess(upi.replace("UPI,From", "Credit,From"), false, { type: "Kind" }).shown?.join(), "UPI", "only the words that say nothing themselves");

  // A purchase of 40, one of -12, and a Swap. "Spent": the word says it and the minus takes it back.
  // "Received": no minus is money in, so 40 and 7 came in and 12 went out.
  const ask = guess("Date,Kind,Note,Amount\n2026-01-01,Purchase,a,40\n2026-01-02,Purchase,back,-12\n2026-01-03,Swap,x,7\n", true, { type: "Kind", balance: undefined }).ask!;
  eq((["expense", "income"] as const).map((k) => `${ask.answers[k].out}/${ask.answers[k].in}/${ask.answers[k].open}`).join(" "), "1/1/1 1/2/0", "by the words, what a Swap is stays open; by the sign it doesn't");

  // A purchase of 30 with a minus is pending. Without it nothing in the file has a minus.
  const pending = "Date,Kind,Note,Amount,State\n2026-01-01,Purchase,a,40,Done\n2026-01-02,Purchase,b,-30,Pending\n2026-01-03,Refund,c,5,Done\n";
  const cols = { ...MAP, type: "Kind", balance: undefined, status: "State" };
  const by = (...skip: string[]): string => guessReading(parseCsvTable(pending), cols, { dayFirst: true, debt: true, skipStatus: new Set(skip) }).by ?? "ask";
  eq(`${by()}|${by("Pending")}`, "ask|words", "a row that is left out isn't asked about, and doesn't count");
}

section("[direction] a column that marks one side only");
{
  const side = (word: string, rest = ""): string => read(`Date,Note,Amount,Sign\n2026-01-01,CAFE,250,\n2026-01-02,PAYMENT,1000,${word}\n2026-01-03,FUEL,60,${rest}\n`, true, { type: "Sign", balance: undefined });
  eq(side("CR"), "words | 310 out, 1000 in | no balance", "CR or nothing: nothing is money out");
  eq(side("DR"), "words | 1000 out, 310 in | no balance", "DR or nothing: nothing is money in");
  // An empty cell beside both words is a row nothing is known about: it is left out and named.
  eq(side("CR", "DR"), "words | 60 out, 1000 in | no balance", "CR, DR and nothing: nothing stays unknown");
  eq(side("Payment"), "ask | 0 out, 0 in | no balance", "another word marks no side");
}

section("[direction] plain amounts both ways: each row goes by the change in the balance");
{
  // 5,000 before. Salary 5,000 in, rent 1,200 out, groceries 60 out, 25 back, 40 out: 8,725 at the end.
  const csv = "Date,Note,Amount,Balance\n2026-03-13,Salary,5000,10000\n2026-03-14,Rent,1200,8800\n2026-03-15,Grocer,60,8740\n2026-03-16,Refund,25,8765\n2026-03-17,Shop,40,8725\n";
  for (const [order, file, oldest] of [["oldest first", csv, 1], ["newest first", reversed(csv), 5]] as const) {
    // Nothing is known about the oldest row, so it goes like most of the others, and is named.
    eq(read(file), "balance | 6300 out, 25 in | 4 of 4", `${order}: 1,200 + 60 + 40 and the oldest 5,000 out, 25 in`);
    eq(guess(file).proof!.unchecked.join(), `${oldest}`, `${order}: row ${oldest} is named as the one to check`);
  }
  // What is owed on a card goes up with a purchase and down with a payment.
  const card = "Date,Note,Amount,Balance\n2026-03-14,CAFE,12.50,12.50\n2026-03-15,FUEL,60,72.50\n2026-03-18,SHOES,140,212.50\n2026-03-20,PAYMENT,100,112.50\n";
  eq(read(card, true), "balance | 212.5 out, 100 in | 3 of 3", "a card: 212.50 spent, 100 paid");
  // Two rows between two balances: which of them went which way isn't known, also when one alone is the 30 it went up by.
  const pair = signByBalance(parseCsvTable("Date,Note,Amount,Balance\n2026-03-14,a,10,100\n2026-03-15,b,30,\n2026-03-15,c,20,130\n2026-03-16,d,60,70\n2026-03-17,e,5,65\n"), MAP, { dayFirst: true });
  eq(pair.rows.map((r) => r["Amount"]).join(), "-10,-30,-20,-60,-5", "rows the balance can't tell apart go like most of the others");
  const table = parseCsvTable("Date,Note,Amount,Balance\n2026-03-14,a,10,100\n");
  eq(signByBalance(table, MAP, { dayFirst: true }), table, "one row: no change to go by, the same table");
}

section("[direction] what is remembered of an account's last file");
{
  const reading = (over: Partial<Reading>): Reading => ({ mode: "sign", singleKind: "expense", expenseIsNegative: true, typeMap: {}, ...over });
  // A card that marks what comes in: January has a payment, February has none.
  const jan = next("Date,Note,Amount\n2026-01-02,CAFE,250.00\n2026-01-09,PAYMENT,1000.00 Cr\n", null);
  eq(jan.text, "words | 250 out, 1000 in", "January: no mark is money out");
  const plain = "Date,Note,Amount\n2026-02-02,CAFE,300.00\n2026-02-09,SHOES,40.00\n";
  eq(next(plain, jan.past).text, "known | 340 out, 0 in", "February without any mark is read the same: spending");
  eq(next(plain, null).text.split(" | ")[0], "ask", "without January it would be asked");
  eq(next(plain, next(plain, jan.past).past).text, "known | 340 out, 0 in", "and March, after a February without a mark");
  // A card that marks both sides: a file without marks isn't read by the signs those gave.
  const both = next("Date,Note,Amount\n2026-01-02,CAFE,250.00 Dr\n2026-01-09,PAYMENT,1000.00 Cr\n", null);
  eq(`${both.text}|${both.past.marks}`, "words | 250 out, 1000 in|all", "both sides marked");
  eq(next(plain, both.past).text.split(" | ")[0], "ask", "the next one has none: asked");
  eq(next("Date,Note,Amount\n2026-02-02,CAFE,-300.00\n", jan.past).past.marks ?? "none", "none", "a file with a minus isn't one that marks what comes in");

  // Said once that a minus is money in: the next file is read so, unless its balance shows otherwise.
  const said = next("Date,Note,Amount\n2026-01-02,a,40\n2026-01-03,b,-10\n", null, reading({ expenseIsNegative: false }));
  eq(next("Date,Note,Amount\n2026-02-02,a,70\n2026-02-03,b,-20\n", said.past).text, "known | 70 out, 20 in", "as last time");
  const withBalance: TxnColumnMap = { date: "Date", amount: "Amount", note: "Note", balance: "Balance" };
  const shown = "Date,Note,Amount,Balance\n2026-02-02,a,-70,-70\n2026-02-03,b,20,-50\n2026-02-04,c,-5,-55\n";
  eq(next(shown, said.past, null, withBalance).text, "ask | 75 out, 20 in", "what was said about a file without a balance doesn't settle one whose balance fits both ways");
  eq(next(shown, null, null, withBalance).text, "balance | 75 out, 20 in", "by itself it would be read as money out with a minus");
  eq(next(shown, { reading: reading({ expenseIsNegative: false }), over: "balance" }, null, withBalance).text, "known | 20 out, 75 in", "what was said with the balance there does");
  // Plain amounts next to a balance: which way they went is this file's own.
  const all = "Date,Note,Amount,Balance\n2026-01-02,a,40,40\n2026-01-03,b,60,100\n2026-01-04,c,5,105\n";
  eq(next(all, null, null, withBalance).past.reading, undefined, "all of January was spending: not remembered for February");
  eq(next(all, null, reading({ mode: "single", singleKind: "income" }), withBalance).past.reading, undefined, "nor when the person said so");
  eq(next(plain, null, reading({ mode: "single" })).past.reading?.mode, "single", "without a balance it is");
  // A card's Debit rows had no minus in January, so in February one with a minus was taken back: 30 + 5
  // back, 60 spent. What is owed goes 140, 110, 105, 165.
  const worded: TxnColumnMap = { ...withBalance, type: "Kind" };
  const wordedFile = (rows: string): string => `Date,Kind,Note,Amount,Balance\n${rows}`;
  const debits = next(wordedFile("2026-01-05,Debit,Shop,40,140\n"), null, null, worded);
  const back = wordedFile("2026-02-01,Debit,Back,-30,110\n2026-02-10,Debit,Back,-5,105\n2026-02-20,Debit,Shop,60,165\n");
  eq(`${debits.text} then ${next(back, debits.past, null, worded).text}`, "words | 40 out, 0 in then known | 60 out, 35 in", "a Debit without a minus is the usual one, as last time");
  eq(next(back, null, null, worded).text.split(" | ")[0], "ask", "without January it is asked");
  // Only a Credit in January: that says nothing about a Debit with a minus.
  const credit = next(wordedFile("2026-01-05,Credit,Paid,10,90\n"), null, null, worded);
  eq(`${credit.text} then ${next(back, credit.past, null, worded).text.split(" | ")[0]}`, "words | 0 out, 10 in then ask", "money in alone doesn't say how money out is written");
  // Most of January's money out has no minus: the 7 that has one was taken back, and so are February's.
  const mostly = next(wordedFile("2026-01-05,Debit,Shop,40,140\n2026-01-06,Debit,Shop,50,190\n2026-01-07,Debit,Back,-7,183\n"), null, reading({ mode: "typeColumn", typeMap: { Debit: "expense" } }), worded);
  eq(`${mostly.text} then ${next(back, mostly.past, null, worded).text}`, "balance | 90 out, 7 in then known | 60 out, 35 in", "nor does one that was taken back");
  // Most of it with a minus: there the minus is how money out is written, so it takes nothing back.
  const minuses = next(wordedFile("2026-01-05,Debit,Shop,-40,140\n2026-01-06,Debit,Shop,-50,190\n2026-01-07,Debit,Shop,7,197\n"), null, reading({ mode: "typeColumn", typeMap: { Debit: "expense" } }), worded);
  eq(minuses.past.reading!.takesBack, undefined, "a minus on most of the money out isn't remembered as taken back");
  // A card's balance fits two ways: as the credit left with a minus on what was spent, and as what is owed
  // with a minus on what was paid. January is asked about, and February's three rows (a payment, a coffee, shoes sent
  // back) look rather like the other way. What was said in January stays.
  const bal: TxnColumnMap = { date: "Date", amount: "Amount", note: "Note", balance: "Balance" };
  const month = (rows: string): string => `Date,Note,Amount,Balance\n${rows}`;
  const janFile = month("2026-01-04,GROCER,-120,4880\n2026-01-09,FUEL,-60,4820\n2026-01-15,PAYMENT,180,5000\n2026-01-20,CAFE,-15,4985\n2026-01-26,SHOES,-300,4685\n");
  const febFile = month("2026-02-10,PAYMENT,315,5000\n2026-02-14,CAFE,-20,4980\n2026-02-18,SHOES REFUND,150,5130\n");
  const marFile = month("2026-03-02,GROCER,-90,5040\n2026-03-09,FUEL,-55,4985\n2026-03-14,CINEMA,-22,4963\n2026-03-20,GROCER,-130,4833\n");
  eq(next(janFile, null, null, bal).text.split(" | ")[0], "ask", "January: asked");
  const one = next(janFile, null, reading({ expenseIsNegative: true }), bal);
  const two = next(febFile, one.past, null, bal);
  eq(two.text, "known | 20 out, 465 in", "a quiet February is read as was said in January");
  eq(next(marFile, two.past, null, bal).text, "known | 297 out, 0 in", "and so is March");
  // The other way round: February is the first file, and is read by what is likely. That isn't something the
  // person said, so March is asked about, and what they say there holds from then on.
  const first = next(febFile, null, null, bal);
  eq(first.text, "balance | 465 out, 20 in", "February alone looks like purchases with one payment");
  const march = next(marFile, first.past, null, bal);
  eq(march.text.split(" | ")[0], "ask", "March isn't read like that without a question");
  const told = next(marFile, first.past, reading({ expenseIsNegative: true }), bal);
  eq(next(janFile, told.past, null, bal).text, "known | 495 out, 180 in", "once said, the next file isn't asked about");
  // A file that by itself looks clear the other way than the last one was read: asked too.
  const clear = next(febFile, { reading: reading({ expenseIsNegative: true }) }, null, bal);
  eq(`${clear.text.split(" | ")[0]}|${clear.ask?.unlike}`, "ask|true", "a file that looks the other way round than the last one, with a balance that fits both");
  // Also when it has words: a purchase with a minus isn't in January's file. 377 owed at its end.
  const kinds = { ...MAP, type: "Kind" };
  const mayFile = "Date,Note,Kind,Amount,Balance\n2026-05-10,a,Purchase,110,357\n2026-05-11,b,Cr,40,317\n2026-05-12,c,Purchase,20,337\n2026-05-13,d,Purchase,40,377\n";
  const june = next("Date,Note,Kind,Amount,Balance\n2026-06-10,a,Cr,70,307\n2026-06-11,b,Purchase,-30,277\n", next(mayFile, null, null, kinds).past, null, kinds);
  eq(`${june.text.split(" | ")[0]}|${june.ask?.unlike}`, "ask|true", "or when a word now has a minus and the balance fits both ways");
  // A word that wasn't in January's file and says it by itself isn't asked about: 60 out, 35 + 20 in.
  eq(next(`${back}2026-02-21,Credit,Paid,20,145\n`, debits.past, null, worded).text, "known | 60 out, 55 in", "a new word that says it by itself");
  // One with a minus was taken back like a Debit: 60 + 20 out.
  eq(next(`${back}2026-02-21,Credit,Bounced,-20,185\n`, debits.past, null, worded).text, "known | 80 out, 35 in", "also when it has a minus");
  const table = parseCsvTable(back);
  const saidWord = chooseReading(table, worded, { dayFirst: true, debt: true }, guessReading(table, worded, { dayFirst: true, debt: true }), null, { Debit: "income" }, debits.past).reading;
  eq(`${saidWord.typeMap.Debit}|${saidWord.takesBack!.values.length}`, "income|0", "what the person says about a word goes for its amounts as they are");
  // Two columns. January's Debit has no minus, so a February of nothing but -30 and -5 came back.
  const cols: TxnColumnMap = { date: "Date", amount: "Debit", credit: "Credit", note: "Note", balance: "Balance" };
  const colFile = (rows: string): string => `Date,Note,Debit,Credit,Balance\n${rows}`;
  const bare = colFile("2026-02-01,Back,-30,,110\n2026-02-10,Back,-5,,105\n");
  const jan2 = next(colFile("2026-01-05,Shop,40,,140\n"), null, null, cols);
  eq(`${next(bare, null, null, cols).text.split(" | ")[0]} | ${next(bare, jan2.past, null, cols).text}`, "ask | known | 0 out, 35 in", "two columns: as last time, a minus is a reversal");
  const paid = next(colFile("2026-01-05,Paid,,40,140\n"), null, null, cols);
  eq(next(bare, paid.past, null, cols).text.split(" | ")[0], "ask", "a January without any money out says nothing about it");

  // What was said about one word doesn't hold against a later balance. "Deposit" was said to be money out
  // once; February shows 100 paid in and 40 spent: 1,000, 1,100, 1,060.
  const bankWords = (csv: string, last: PastReading | null, said: Reading | null = null, types: TxnTypeMap = {}) => next(csv, last, said, worded, types, false);
  const once = bankWords(wordedFile("2026-01-05,Deposit,Shop,40,\n2026-01-06,Card,Shop,50,\n"), null, null, { Deposit: "expense", Card: "expense" });
  const shows = wordedFile("2026-02-01,Deposit,Pay,300,1000\n2026-02-02,Deposit,Pay,100,1100\n2026-02-03,Card,Shop,40,1060\n");
  eq(`${once.text} then ${bankWords(shows, once.past).text}`, "ask | 90 out, 0 in then balance | 40 out, 400 in", "the balance of the next file goes before a word answered last time");
  // Said against what the file's own balance showed: that is kept, as before.
  const against = bankWords(shows, null, null, { Deposit: "expense" });
  eq(against.past.over, "balance", "a word given a meaning that the balance contradicts was meant");
  // Also when last month's answer was given against a balance: this one is the file's own.
  const turnedAround: PastReading = { reading: reading({ expenseIsNegative: false }), over: "balance" };
  eq(next(shown, turnedAround, null, withBalance, {}, false).text, "balance | 75 out, 20 in", "a bank file whose balance adds up only one way is read that way");
  // An answer that nothing in the file goes against doesn't count against the next one's balance.
  const agreed = bankWords(wordedFile("2026-01-05,Debit,Shop,30,500\n2026-01-06,Credit,Pay,100,600\n2026-01-07,ZX9,Shop,9,\n"), null, null, { ZX9: "expense" });
  eq(`${agreed.text}|${agreed.past.over ?? "nothing"}`, "balance | 39 out, 100 in|nothing", "what the balance didn't show was answered: nothing was contradicted");
  // A word that this file can't show keeps its meaning, and one that was left out stays out.
  const taught: PastReading = { reading: reading({ mode: "typeColumn", typeMap: { ZX9: "expense", QQ7: "ignore" } }) };
  const later = bankWords(wordedFile("2026-02-01,Debit,Shop,30,500\n2026-02-02,Credit,Pay,100,600\n2026-02-03,Debit,Shop,50,550\n2026-02-04,QQ7,Info,8,542\n2026-02-05,ZX9,Shop,9,\n"), taught);
  eq(`${[...later.filled].sort().join()}|${later.text}`, "QQ7,ZX9|balance | 89 out, 100 in", "a word only the last file explained, and one left out then, need no new answer");
  // January above zero, February overdrawn: the same words, and the balance found below zero.
  const above = bankWords(wordedFile("2026-01-05,Dr,Shop,40,460\n2026-01-06,Cr,Pay,100,560\n"), null);
  const under = bankWords(wordedFile("2026-02-01,Dr,Rent,700,140\n2026-02-02,Dr,Shop,60,200\n2026-02-03,Cr,Pay,50,150\n"), above.past);
  eq(`${under.text}|${under.below}|${under.past.reading?.belowZero ?? "not kept"}`, "known | 760 out, 50 in|true|not kept", "read as in January, with the balance below zero; that isn't remembered for March");
  // Two columns, both with a minus on every amount in January: a minus says nothing by itself.
  const signedBoth = next(colFile("2026-01-05,Shop,-40,,140\n2026-01-06,Paid,,-15,125\n"), null, null, cols);
  eq(signedBoth.past.reading?.minusIsReversal ?? false, false, "a minus on all the money out isn't a reversal");
  const signedIn = next(colFile("2026-01-05,Shop,40,,140\n2026-01-06,Paid,,-15,125\n"), null, null, cols);
  eq(signedIn.past.reading?.minusIsReversal ?? false, false, "nor when only what came in has one");

  // "All spending", and then a file with a column of words: those are asked about.
  const typed = guessReading(parseCsvTable("Date,Note,Amount,Kind\n2026-02-02,a,40,Purchase\n2026-02-03,b,60,Interest\n"), { ...MAP, balance: undefined, type: "Kind" }, { dayFirst: true, debt: true });
  const words = chooseReading(parseCsvTable(plain), { ...MAP, balance: undefined, type: "Kind" }, { dayFirst: true, debt: true }, typed, null, { Interest: "expense" }, { reading: reading({ mode: "single" }) });
  eq(`${words.asLast}|${words.reading.mode}|${JSON.stringify(words.reading.typeMap)}`, 'false|typeColumn|{"Purchase":"expense","Interest":"expense"}', "a file with words goes by its words, with what was answered about them");
}

section("[direction] a file sorted again in a spreadsheet: \"Debit\" and \"Credit\" stand");
{
  // 30 and 10 out, then 10 and 10 in: 970, 960, 970, 980. The bank printed the newest first. Sorted by
  // date in a spreadsheet, the two of 4 March are the wrong way round: 960, 980, 970. The two changes
  // that still add up, -10 and -10, would have the last one go out.
  const sorted = "Date,Kind,Note,Amount,Balance\n2026-03-02,Debit,Shop,30,970\n2026-03-03,Debit,Shop,10,960\n2026-03-04,Credit,Pay,10,980\n2026-03-04,Credit,Pay,10,970\n";
  eq(read(sorted, false, { type: "Kind" }).split(" | ").slice(0, 2).join(" | "), "words | 40 out, 20 in", "a balance that is out of step doesn't turn the words round");
  // The same words the other way round, and every change in the balance says so: one of the two is wrong.
  const card = "Date,Kind,Note,Amount,Balance\n2026-03-02,Credit,Shop,30,970\n2026-03-03,Credit,Shop,10,960\n2026-03-04,Debit,Pay,50,1010\n";
  eq(read(card, false, { type: "Kind" }).split(" | ")[0], "ask", "words that every change in the balance goes against are asked about");
}

section("[direction] an overdrawn account whose balance has no minus");
{
  const kinds: Partial<TxnColumnMap> = { type: "Kind" };
  const file = (rows: string): string => `Date,Kind,Note,Amount,Balance\n${rows}`;
  const below = (g: Guess): string => `${g.reading.belowZero ?? false}|${g.ask?.balance ?? false}|${g.signed?.rows.map((r) => r.Balance).join() ?? ""}`;
  // 300 there. Rent of 500 leaves -200 and a shop -300, printed 200 and 300. Pay of 1,000 makes 700.
  const crossing = file("2026-03-14,Dr,Rent,500,200\n2026-03-15,Dr,Shop,100,300\n2026-03-16,Cr,Pay,1000,700\n");
  for (const [order, csv] of [["oldest first", crossing], ["newest first", reversed(crossing)]] as const) {
    eq(read(csv, false, kinds), "balance | 600 out, 1000 in | 2 of 2", `${order}: read by its words, and the balance adds up`);
    eq(below(guess(csv, false, kinds)), `true|false|${order === "oldest first" ? "-200,-300,700" : "700,-300,-200"}`, `${order}: the two balances below zero are found`);
  }
  // Below zero all the way: 200, 300, 250 owed to the bank, or the words the other way round.
  const under = guess(file("2026-03-14,Dr,Rent,500,200\n2026-03-15,Dr,Shop,100,300\n2026-03-16,Cr,Pay,50,250\n"), false, kinds);
  eq(`${under.by}|${under.ask!.balance}|${under.signed!.rows.map((r) => r.Balance).join()}`, "undefined|true|-200,-300,-250", "nothing says which: it is asked, once");
  const answer = (k: "expense" | "income"): string => `${under.ask!.answers[k].out} out, ${under.ask!.answers[k].in} in, ${under.ask!.answers[k].reading.belowZero ? "below zero" : "as printed"}, ${under.ask!.answers[k].open} open`;
  eq(`${under.ask!.row}|${answer("expense")}|${answer("income")}`, "1|2 out, 1 in, below zero, 0 open|1 out, 2 in, as printed, 0 open", "the shop went out: the words are right and the balance is below zero; it came in: the words are the other way round");
  // An ordinary file with signs, and "Charges" as the only word that is known: 50,000, less 250, less 15, the 15 back,
  // less 400, and 1,000 in. The charge given back is no sign that the account is overdrawn.
  const upi = file("2026-03-02,UPI,GROCER,-250,49750\n2026-03-03,Charges,SMS FEE,-15,49735\n2026-03-04,Charges,SMS FEE BACK,15,49750\n2026-03-05,POS,FUEL,-400,49350\n2026-03-06,UPI,GIFT,1000,50350\n");
  eq(`${read(upi, false, kinds)}|${below(guess(upi, false, kinds))}`, "balance | 665 out, 1015 in | 4 of 4|false|false|", "signs beside a few words: the balance proves the signs, and nothing is asked");
  // The same 665 out and 1,015 in of an account that owes 2,000: 2,250, 2,265, 2,250, 2,650, then 1,650.
  const owes = guess(file("2026-03-02,UPI,GROCER,-250,2250\n2026-03-03,Charges,SMS FEE,-15,2265\n2026-03-04,Charges,SMS FEE BACK,15,2250\n2026-03-05,POS,FUEL,-400,2650\n2026-03-06,UPI,GIFT,1000,1650\n"), false, kinds);
  eq(`${owes.by}|${below(owes)}`, "undefined|true|true|-2250,-2265,-2250,-2650,-1650", "overdrawn all the way, with no minus on the balance: asked");
  // Two amount columns, and marks on the amounts, are such words too.
  const two = "Date,Note,Debit,Credit,Balance\n2026-03-14,Rent,500,,200\n2026-03-15,Shop,100,,300\n2026-03-16,Pay,,1000,700\n";
  eq(`${read(two, false, { amount: "Debit", credit: "Credit" })}|${guess(two, false, { amount: "Debit", credit: "Credit" }).reading.belowZero}`, "balance | 600 out, 1000 in | 2 of 2|true", "two columns");
  // Another account in the same file, 1,000 to 900, is above zero and stays as printed.
  const accounts = guess("Date,Kind,Note,Amount,Balance,Acc\n2026-03-14,Dr,Rent,500,200,A\n2026-03-15,Dr,Shop,100,300,A\n2026-03-14,Dr,Food,50,1000,B\n2026-03-15,Dr,Food,100,900,B\n", false, { ...kinds, account: "Acc" });
  eq(below(accounts), "true|false|-200,-300,1000,900", "each account by itself");
  // The second account is below zero all the way: 200, 300, 250 owed. Its Dr and Cr mean what they do in the first.
  const both = (word: (kind: "Dr" | "Cr") => string): Guess =>
    guess(`Date,Kind,Note,Amount,Balance,Acc\n2026-03-14,${word("Dr")},Food,50,1000,A\n2026-03-15,${word("Dr")},Food,100,900,A\n2026-03-14,${word("Dr")},Rent,500,200,B\n2026-03-15,${word("Dr")},Shop,100,300,B\n2026-03-16,${word("Cr")},Pay,50,250,B\n`, false, { ...kinds, account: "Acc" });
  eq(below(both((k) => k)), "true|false|1000,900,-200,-300,-250", "an account that is always below zero, next to one that isn't");
  eq(below(both((k) => (k === "Dr" ? "Withdrawal" : "Deposit"))), "true|false|1000,900,-200,-300,-250", "the same with the words Withdrawal and Deposit");
  // A fee can be given back: 5 of it came into the second account, which has 5,500 to 5,655. That is no sign
  // that all of it is below zero. (2,955 - 2,055 = 900 out, 5,505 - 5,405 = 100 out, the rest came in.)
  const fee = "Date,Note,Kind,Amount,Balance,Acc\n2026-03-02,GROCER,Card,40,960,Main\n2026-03-03,ACCOUNT FEE,Fee,5,955,Main\n2026-03-09,SALARY,Transfer,2000,2955,Main\n2026-03-12,RENT,Transfer,900,2055,Main\n2026-03-02,FROM MAIN,Transfer,500,5500,Savings\n2026-03-03,FEE GIVEN BACK,Fee,5,5505,Savings\n2026-03-09,TO MAIN,Transfer,100,5405,Savings\n2026-03-12,FROM MAIN,Transfer,250,5655,Savings\n";
  const kept = guess(fee, false, { ...kinds, account: "Acc" });
  const table = parseCsvTable(fee);
  const went = toCanonicalTxnRows(signByBalance(table, { ...MAP, ...kinds, account: "Acc" }, { dayFirst: true }), { ...MAP, ...kinds, account: "Acc" }, { dayFirst: true, ...kept.reading }).rows;
  eq(`${below(kept)}|${went.filter((r) => [2, 3, 4, 6, 7, 8].includes(r.row)).map((r) => (r.kind === "income" ? "in" : "out")).join()}`, "false|false||out,in,out,in,out,in", "a fee given back doesn't turn an account round");
  // A bank account in a ledger: a debit is money in. 1,000 less 40 is 960, less 55 is 905, and so on. It could
  // also be an overdrawn account whose balance has no minus, so it is asked, as with a column of words.
  const ledger = "Date,Note,Debit,Credit,Balance\n2026-03-02,GROCER,,40,960\n2026-03-05,FUEL,,55,905\n2026-03-09,SALARY,2000,,2905\n2026-03-12,RENT,,900,2005\n";
  const marks = "Date,Note,Amount,Balance\n2026-03-02,GROCER,40 Cr,960\n2026-03-05,FUEL,55 Cr,905\n2026-03-09,SALARY,2000 Dr,2905\n2026-03-12,RENT,900 Cr,2005\n";
  for (const [what, csv, map] of [["two columns", ledger, { ...MAP, amount: "Debit", credit: "Credit" }], ["marks", marks, MAP]] as const) {
    const t = tidyNumbers(parseCsvTable(csv), [map.amount], false);
    const g = guessReading(t, map, { dayFirst: true, debt: false });
    eq(`${g.by}|${g.ask?.balance}`, "undefined|true", `${what} that go against the balance: asked`);
    // The question is about the row that both answers agree is there: which one doesn't matter, the figures do.
    const spent = g.ask!.answers[t.rows[g.ask!.row]!.Note === "SALARY" ? "income" : "expense"];
    const money = (r: Reading): string => { const { rows } = toCanonicalTxnRows(t, map, { dayFirst: true, ...r }); return ["expense", "income"].map((k) => rows.filter((x) => x.kind === k).reduce((n, x) => n + x.amount, 0)).join(" out, "); };
    eq(`${money(spent.reading)} in, ${spent.out}+${spent.in}, ${spent.open} open`, "995 out, 2000 in, 3+1, 0 open", `${what}: a true answer reads all four rows right`);
    const next = pastReading(t, t, map, g, chooseReading(t, map, { dayFirst: true, debt: false }, g, spent.reading, {}, null), spent.reading, {}, null);
    eq(chooseReading(t, map, { dayFirst: true, debt: false }, g, null, {}, next).asLast, true, `${what}: the next file isn't asked about`);
  }
  // Below zero all the way, with words that aren't only about the direction, and no other account: asked too.
  const other = guess(file("2026-03-14,Purchase,Rent,500,200\n2026-03-15,Purchase,Shop,100,300\n2026-03-16,Refund,Shop,50,250\n"), false, kinds);
  eq(`${other.by}|${below(other)}`, "undefined|true|true|-200,-300,-250", "always below zero, with the words Purchase and Refund: asked");
  // A ledger once read right by its balance is a ledger the next month, when no balance is below zero.
  const seenBefore = "Date,Note,Amount,Balance\n2026-02-02,GROCER,40 Cr,60\n2026-02-05,FUEL,80 Cr,-20\n2026-02-09,SALARY,2000 Dr,1980\n";
  const [t1, t2] = [seenBefore, marks].map((csv) => tidyNumbers(parseCsvTable(csv), ["Amount"], false));
  const g1 = guessReading(t1!, MAP, { dayFirst: true, debt: false });
  const past = pastReading(t1!, t1!, MAP, g1, chooseReading(t1!, MAP, { dayFirst: true, debt: false }, g1, null, {}, null), null, {}, null);
  const g2 = guessReading(t2!, MAP, { dayFirst: true, debt: false, last: past.reading });
  const c2 = chooseReading(t2!, MAP, { dayFirst: true, debt: false }, g2, null, {}, past);
  eq(`${g1.by}|${g2.by}|${c2.asLast}|${toCanonicalTxnRows(t2!, MAP, { dayFirst: true, ...c2.reading }).rows.map((r) => (r.kind === "income" ? "in" : "out")).join()}`, "balance|undefined|true|out,out,in,out", "marks of a ledger: February's balance shows them, and March's file isn't asked about");
  // With a minus on a balance the bank writes them, so the balance alone shows a ledger's columns.
  const real = "Date,Note,Debit,Credit,Balance\n2026-03-02,GROCER,,40,60\n2026-03-05,FUEL,,80,-20\n2026-03-09,SALARY,2000,,1980\n";
  eq(read(real, false, { amount: "Debit", credit: "Credit" }), "balance | 120 out, 2000 in | 2 of 2", "a ledger with a balance below zero: read right without a question");
  // A minus on one balance: this bank writes them, so 200 to 300 is not below zero.
  const writes = guess(file("2026-03-14,Dr,Rent,500,200\n2026-03-15,Dr,Shop,100,300\n2026-03-16,Dr,Shop,50,350\n2026-03-17,Cr,Pay,1000,650\n2026-03-18,Dr,Shop,700,-50\n"), false, kinds);
  eq(below(writes), "false|false|", "a file that writes a minus on a balance is taken at its word");
  const signs = guess(file("2026-03-14,Dr,Rent,-500,200\n2026-03-15,Dr,Shop,-100,300\n2026-03-16,Cr,Pay,1000,700\n"), false, kinds);
  eq(below(signs), "true|false|-200,-300,700", "a minus on the amounts says nothing about the balance: 300 there, 500 out, 100 out, 1,000 in");
  // A card: 200 owed, 300 owed, then paid down to 250. That is the usual balance of a card.
  eq(guess(file("2026-03-14,Dr,Shop,500,200\n2026-03-15,Dr,Shop,100,300\n2026-03-16,Cr,Paid,50,250\n"), true, kinds).reading.belowZero ?? false, false, "a card's balance is what is owed, not below zero");
  // Its minus can stand for a payment: 10 owed, then 70 paid, which leaves 60 in favour. As spending, 10 in
  // favour and then 60 owed would fit as well.
  eq(guess("Date,Note,Amount,Balance\n2026-03-14,Paid,-20,10\n2026-03-15,Paid,-70,60\n", true).by, undefined, "a minus on a card says nothing by itself: asked");
  // And one that shows the credit left: 800, 700, 750.
  const left = guess(file("2026-03-14,Dr,Shop,50,800\n2026-03-15,Dr,Shop,100,700\n2026-03-16,Cr,Paid,50,750\n"), true, kinds);
  eq(`${left.by}|${left.owed}|${below(left)}`, "balance|false|false|false|", "nor is the credit it has left");
}

section("[direction] overdrawn, with no minus on the balance, month after month");
{
  // 5,100 owed to the bank: 40, 55 and 30 out leave 5,225 owed, 1,100 of pay leaves 4,125.
  const cols: TxnColumnMap = { ...MAP, amount: "Debit", credit: "Credit" };
  const file = (rows: string): string => `Date,Note,Debit,Credit,Balance\n${rows}`;
  const jan = file("2026-01-02,GROCER,40,,5140\n2026-01-05,FUEL,55,,5195\n2026-01-16,PHONE,30,,5225\n2026-01-20,PAY,,1100,4125\n");
  // 20 and 25 out, the 25 given back as a debit with a minus, 30 out, 1,100 of pay.
  const feb = file("2026-02-02,GROCER,20,,4145\n2026-02-05,CHARGE,25,,4170\n2026-02-06,CHARGE REVERSED,-25,,4145\n2026-02-16,PHONE,30,,4175\n2026-02-20,PAY,,1100,3075\n");
  const mar = file("2026-03-02,GROCER,25,,3100\n2026-03-05,FUEL,60,,3160\n2026-03-20,PAY,,1100,2060\n");
  /** The same file with a column of words in place of the second column of amounts. */
  const worded = (csv: string): string => "Date,Kind,Note,Amount,Balance\n" + csv.trim().split("\n").slice(1).map((l) => { const [d, n, out, inn, b] = l.split(","); return [d, out ? "DR" : "CR", n, out || inn, b].join(",") + "\n"; }).join("");
  for (const [what, as, map] of [["two columns", (x: string) => x, cols], ["a column of words", worded, { ...MAP, type: "Kind" }]] as const) {
    const month = (csv: string, past: PastReading | null, said: Reading | null = null) => next(as(csv), past, said, map, {}, false);
    const g = month(jan, null);
    ok(g.ask?.balance === true, `${what}, January: asked, as the rows go against the balance as printed`);
    const answered = month(jan, null, g.ask!.answers[g.ask!.row === 3 ? "income" : "expense"].reading);
    eq(answered.text, "known | 125 out, 1100 in", `${what}: the answer reads all of January right`);
    const second = month(feb, answered.past);
    eq(`${second.text}|${second.below}`, "known | 75 out, 1125 in|true", `${what}: February follows it, and the charge given back is money in`);
    eq(month(mar, second.past).text, "known | 85 out, 1100 in", `${what}: and so does March`);
    ok(month(feb, null).ask?.balance === true, `${what}: February alone is asked, reversal or not`);
  }
  // A credit taken back in February: 20 out, 100 taken back, 110 in. January has a charge given back.
  const words = { ...MAP, type: "Kind" };
  const kinds = (rows: string): string => `Date,Kind,Note,Amount,Balance\n${rows}`;
  const before = kinds("2026-01-10,Dr,Shop,90,197\n2026-01-11,Cr,Pay,40,157\n2026-01-12,Dr,Shop back,-20,137\n");
  const g0 = guess(before, false, words);
  const told = next(before, null, g0.ask!.answers[g0.ask!.row === 0 ? "expense" : "income"].reading, words, {}, false);
  const after = next(kinds("2026-02-10,Dr,Shop,20,157\n2026-02-11,Cr,Pay taken back,-100,257\n2026-02-12,Cr,Pay,110,147\n"), told.past, null, words, {}, false);
  eq(`${told.text}|${after.text}`, "known | 90 out, 60 in|known | 120 out, 110 in", "the answer about January's balance holds for a minus that takes money in back");
  // Picked by hand under "Read it another way": the balance goes with it.
  const g = guess(jan, false, cols);
  const byHand = (over: Partial<Reading>): string => {
    const { reading } = chooseReading(parseCsvTable(jan), cols, { dayFirst: true, debt: false }, g, { mode: "debitCredit", singleKind: "expense", expenseIsNegative: false, typeMap: {}, ...over }, {}, null);
    return `${reading.columnsTurned ?? false}|${reading.belowZero ?? false}`;
  };
  eq(`${byHand({})} ${byHand({ columnsTurned: true })} ${byHand({ belowZero: true, columnsTurned: true })}`, "false|true true|false true|false", "the columns as named are below zero, the other way round they fit as printed");
  // Words only, and in February nothing but "Dr", one of them with a minus: 20 out, 25 out, 25 back.
  const only = next(worded(file("2026-02-02,GROCER,20,,4145\n2026-02-05,CHARGE,25,,4170\n2026-02-06,CHARGE REVERSED,-25,,4145\n")), next(worded(jan), null, guess(worded(jan), false, { type: "Kind" }).ask!.answers.expense.reading, { ...MAP, type: "Kind" }, {}, false).past, null, { ...MAP, type: "Kind" }, {}, false);
  eq(only.text, "known | 45 out, 25 in", "a month with only one of the two words follows the answer too");

  // Signs on the amounts. January stays above zero: 1,000, then 40 and 55 out, 500 in, 1,400 out.
  const signed = "Date,Note,Amount,Balance\n2026-01-02,GROCER,-40,960\n2026-01-05,FUEL,-55,905\n2026-01-09,PAY,500,1405\n2026-01-12,RENT,-1400,5\n";
  // February goes below zero: 5 there, 40, 55 and 30 out, 20 in: 35, 90, 120 and 100 owed.
  const under = "Date,Note,Amount,Balance\n2026-02-02,GROCER,-40,35\n2026-02-05,FUEL,-55,90\n2026-02-09,PHONE,-30,120\n2026-02-12,GIFT,20,100\n";
  const first = next(signed, null, null, MAP, {}, false);
  const then = next(under, first.past, null, MAP, {}, false);
  eq(`${first.text}|${then.text}|${then.below}`, "balance | 1495 out, 500 in|known | 125 out, 20 in|true", "signs that January's balance proved hold in February");
  ok(guess(under).ask?.balance === true, "February alone: asked, as a bank could also write money in with a minus");
  const turned = next(signed, null, { mode: "sign", singleKind: "expense", expenseIsNegative: false, typeMap: {} }, MAP, {}, false);
  eq(turned.text, "balance | 500 out, 1495 in", "what the person picks is kept, also when the balance says otherwise");
}

section("[direction] a file whose rows of one day are out of order is read by its columns");
{
  // Newest first, but the two of 1 March the wrong way round: 637.12, 137.12, -362.88, then -412.88.
  const swapped = "Date,Note,Debit,Credit,Balance\n2026-03-03,SHOP,50,,-412.88\n2026-03-01,SHOP,500,,137.12\n2026-03-01,SHOP,500,,-362.88\n";
  eq(read(swapped, false, { amount: "Debit", credit: "Credit" }).split(" | ").slice(0, 2).join(" | "), "columns | 1050 out, 0 in", "one change that fits the other way doesn't make it a ledger");
}

section("[direction] two amount columns, and a minus in them");
{
  const two = (rows: string): string => `Date,Note,Debit,Credit,Balance\n${rows}`;
  const map = { amount: "Debit", credit: "Credit" };
  eq(read(two("2026-01-05,Rent,-25000,,75000\n2026-01-06,Shop,-3200.5,,71799.5\n2026-01-07,Pay,,150000,221799.5\n"), false, map), "balance | 28200.5 out, 150000 in | 2 of 2", "every debit with a minus: still money out");
  // Two reversed charges and nothing else in the debit column: they came back (the gap BUG-13 left), or it
  // is an account that owes 75,500 and then 75,700. The question says which.
  const back = two("2026-01-05,Shop back,-500,,75500\n2026-01-06,Shop back,-200,,75700\n");
  const g = guess(back, false, map);
  const by = (k: "expense" | "income"): string => next(back, null, g.ask!.answers[k].reading, { ...MAP, ...map }, {}, false).text;
  eq(`${g.ask?.balance}|${by("income")}|${by("expense")}`, "true|known | 0 out, 700 in|known | 700 out, 0 in", "a file of reversals only: asked, and each answer reads both rows");
  eq(read(two("2026-01-05,Rent,25000,,\n2026-01-07,Pay,,150000,\n"), false, map), "columns | 25000 out, 150000 in | no balance", "no balance: the two columns say it");
}

section("[direction] with nothing to go by, the app asks");
{
  // BUG-12's file: rent 25,000, groceries 3,200, shoes 4,000, and the shoes returned.
  const sheet = "Date,Note,Amount\n2026-01-01,Rent,25000\n2026-01-02,Groceries,3200\n2026-01-03,Shoes,4000\n2026-01-04,Shoes returned,-4000\n";
  const g = guess(sheet, false, { balance: undefined });
  eq(`${g.by}|${g.reading.mode}`, "undefined|sign", "one minus amount doesn't settle it any more");
  const answered = toCanonicalTxnRows(parseCsvTable(sheet), { ...MAP, balance: undefined }, { dayFirst: true, ...g.reading, expenseIsNegative: false }).rows;
  eq(answered.map((r) => `${r.kind}:${r.amount}`).join(" | "), "expense:25000 | expense:3200 | expense:4000 | income:4000", "'Rent: I spent this' reads the whole file right");
  eq(guess("Date,Note,Amount\n2026-01-01,Rent,25000\n", false, { balance: undefined }).by, undefined, "plain amounts only: asked too");
  // Plain amounts, 40 and 60 out, 500 and 10 in: "all out" is right for two of the four changes and
  // backwards for the other two, so it isn't proof. Nor is "all in". Each row by its own change is.
  const mixed = "Date,Note,Amount,Balance\n2026-03-13,z,1,1000\n2026-03-14,a,40,960\n2026-03-15,b,60,900\n2026-03-16,c,500,1400\n2026-03-17,d,10,1410\n";
  const m = guess(mixed);
  eq(`${m.by}|${m.proof!.agree}|${m.proof!.against}|${isProved(m.proof, "single")}`, "balance|4|0|true", "rows both ways: each goes by the balance");
  eq(m.reading.mode, "balance", "and not all one way");
  // One row in eleven the other way: still proved, and the row is named.
  const one = "Date,Note,Amount,Balance\n" + Array.from({ length: 11 }, (_, i) => `2026-03-${10 + i},n,-10,${1000 - 10 * i}\n`).join("") + "2026-03-21,back,-10,910\n";
  const o = guess(one);
  eq(`${o.by}|${o.proof!.agree}|${o.proof!.against}|${JSON.stringify(o.proof!.gaps)}`, 'balance|10|1|[{"row":12,"off":20,"turned":true}]', "one odd row out of eleven doesn't undo the proof, and it is said to have gone the other way");
  // Two of ten the other way is too many: 1,000, eight times 10 out, then two rows of -10 that came in.
  const twoOdd = "Date,Note,Amount,Balance\n" + Array.from({ length: 9 }, (_, i) => `2026-03-${10 + i},n,-10,${1000 - 10 * i}\n`).join("") + "2026-03-21,back,-10,930\n2026-03-22,back,-10,940\n";
  eq(`${guess(twoOdd).by}|${guess(twoOdd).proof!.agree}|${guess(twoOdd).proof!.against}`, "undefined|8|2", "two odd rows out of ten: ask");
  // The same without signs: "all money out" is then a guess, and one row that came in shows it wrong.
  const unsigned = one.replace(/,-10,/g, ",10,");
  eq(read(unsigned), "balance | 110 out, 10 in | 11 of 11", "plain amounts and one row that came in: that one is money in");
  const allOut = proveByBalance(parseCsvTable(unsigned), MAP, toCanonicalTxnRows(parseCsvTable(unsigned), MAP, { dayFirst: true, mode: "single" }).rows, false);
  eq([isProved(allOut, "single"), isProved(allOut, "sign")].join(), "false,true", "one row against is enough only where nothing in the row says its direction");
  // One change of three adds up, the other two are off by something else: not most of the file.
  const poor = "Date,Note,Amount,Balance\n2026-01-01,a,-10,500\n2026-01-02,b,-20,480\n2026-01-03,c,-5,300\n2026-01-04,d,-7,900\n";
  eq(`${guess(poor).by}|${guess(poor).proof!.agree} of ${guess(poor).proof!.steps}`, "undefined|1 of 3", "a third of the file isn't enough");
  // A balance column that agrees with no reading proves nothing.
  const junk = "Date,Note,Amount,Balance\n2026-01-01,a,-10,500\n2026-01-02,b,20,900\n2026-01-03,c,-5,17\n";
  eq(`${guess(junk).by}|${isProved(guess(junk).proof, "sign")}`, "undefined|false", "a balance that never adds up isn't proof");
}

section("[direction] rows that don't add up are named, and the odd shapes don't mislead");
{
  // 1,000 before. The row of 3 March is missing (40 out).
  const gap = "Date,Note,Amount,Balance\n2026-03-01,a,-100,900\n2026-03-02,b,-50,850\n2026-03-04,d,-10,800\n2026-03-05,e,-1,799\n";
  const g = guess(gap);
  eq(`${g.by}|${g.proof!.agree} of ${g.proof!.steps}|${JSON.stringify(g.proof!.gaps)}`, 'balance|2 of 3|[{"row":3,"off":-40}]', "40 more went out before row 3 than the rows say");
  // One balance a day: 100 and 50 on the first day, 30 on the next.
  eq(read("Date,Note,Amount,Balance\n2026-03-01,a,-100,\n2026-03-01,b,-50,850\n2026-03-02,c,-30,\n2026-03-02,d,20,840\n2026-03-03,e,-40,800\n"), "balance | 220 out, 20 in | 2 of 2", "a balance only on the last row of a day");
  // Two accounts in one file, each with its own balance.
  const both = "Bank,Date,Note,Amount,Balance\nA,2026-03-01,x,-100,900\nB,2026-03-01,y,-5,45\nA,2026-03-02,x,-50,850\nB,2026-03-03,y,10,55\n";
  const b = guess(both, false, { account: "Bank" });
  eq(`${b.by}|${b.proof!.agree} of ${b.proof!.steps}|${b.proof!.last}`, "balance|2 of 2|undefined", "two accounts: each row is checked against its own balance, and there is no single last one");
  // An unreadable amount leaves its step out instead of failing it, and a total line is no row.
  const bad = "Date,Note,Amount,Balance\n2026-03-01,a,-100,900\n2026-03-02,b,oops,850\n2026-03-03,c,-10,840\nTotal,,,\n";
  eq(guess(bad).proof!.steps, 1, "only the step that could be read is counted");
  // Every row on one day, newest first: the order that adds up is used.
  eq(guess("Date,Note,Amount,Balance\n2026-03-01,c,-10,840\n2026-03-01,b,-50,850\n2026-03-01,a,-100,900\n").proof!.newestFirst, true, "one day only: the balance says the file is newest first");
  eq(proveByBalance(parseCsvTable(gap), { ...MAP, balance: undefined }, [], false), null, "no balance column: nothing to prove");
  // The oldest row has no balance before it: nothing shows which way it went.
  const three = "Date,Note,Amount,Balance\n2026-03-14,Pay,1200,3800\n2026-03-15,Shop,300,3500\n2026-03-16,Shop,60,3440\n";
  eq(`${guess(three).proof!.unchecked}|${guess(reversed(three)).proof!.unchecked}`, "1|3", "the oldest row is named as the one the balance can't check, in both file orders");
  // The step of an unread amount shows nothing about its rows either: rows 1 and 2, and 3 is checked.
  eq(guess(bad).proof!.unchecked.join(), "1", "a row that wasn't read isn't one to check");
}

section("[direction] single rows that a person turns round");
{
  // Plain amounts and a balance: nothing says what was there before the 1,200.
  const { proof } = guess("Date,Note,Amount,Balance\n2026-03-14,Pay,1200,3800\n2026-03-15,Shop,300,3500\n2026-03-16,Shop,60,3440\n");
  eq((["single", "balance", "sign", "debitCredit", "typeColumn"] as const).map((m) => turnable(proof, m).join()).join("|"), "1|1|||", "the oldest row, where only the balance says which way it went");
  // Row 3 is written as 40 out, and the balance goes up by 40. Before row 5, 25 more went out than
  // the rows say: a row is missing there, so none is turned.
  const file = parseCsvTable("Date,Note,Amount,Balance\n2026-03-01,a,-100,900\n2026-03-02,b,-50,850\n2026-03-03,c,-40,890\n2026-03-04,d,-10,880\n2026-03-05,e,-5,850\n");
  const { rows } = toCanonicalTxnRows(file, MAP, { dayFirst: true, mode: "sign", singleKind: "expense", expenseIsNegative: true, minusIsReversal: false, typeMap: {} });
  eq(`${turnable(proveByBalance(file, MAP, rows, false), "sign")}|${turnable(null, "single").length}`, "3|0", "the row the balance shows went the other way, not the one with something missing before it");
  const kinds = (said: [number, "income" | "expense"][], can: number[]): string => withKinds(rows, new Map(said), can).map((r) => r.kind[0]).join("");
  eq(`${kinds([], [3])} ${kinds([[3, "income"]], [3])} ${kinds([[3, "expense"]], [3])} ${kinds([[3, "income"]], [])} ${kinds([[3, "income"], [2, "income"]], [3])}`, "eeeee eeiee eeeee eeeee eeiee", "only the row that was said to be money in, and only while it can be turned");
  ok(withKinds(rows, new Map([[3, "income"]]), []) === rows, "nothing said: the same rows");
}

section("[direction] a card that was overpaid, a loan, and the credit still available");
{
  // Nothing owed, 5,000 paid, then 250 + 1,200 + 900 = 2,350 spent: overpaid by 2,650 at the end.
  // The file writes what is owed, so every balance is below zero.
  const signs = "Date,Note,Amount,Balance\n2026-02-01,PAYMENT,-5000,-5000\n2026-02-03,CAFE,250,-4750\n2026-02-04,FUEL,1200,-3550\n2026-02-05,SHOES,900,-2650\n";
  eq(guess(signs, true).by, undefined, "signs only: three of four rows would be money in, so it is asked");
  const marks = signs.replace("-5000,-5000", "5000 Cr,-5000").replace("250,", "250 Dr,").replace("1200,", "1200 Dr,").replace("900,", "900 Dr,");
  const columns = "Date,Note,Debit,Credit,Balance\n2026-02-01,PAYMENT,,5000,-5000\n2026-02-03,CAFE,250,,-4750\n2026-02-04,FUEL,1200,,-3550\n2026-02-05,SHOES,900,,-2650\n";
  const words = "Date,Note,Kind,Amount,Balance\n2026-02-01,PAYMENT,Credit,5000,-5000\n2026-02-03,CAFE,Debit,250,-4750\n2026-02-04,FUEL,Debit,1200,-3550\n2026-02-05,SHOES,Debit,900,-2650\n";
  for (const [what, csv, map] of [["CR and DR", marks, {}], ["two columns", columns, { amount: "Debit", credit: "Credit" }], ["a type column", words, { type: "Kind" }]] as const) {
    eq(read(csv, true, map), "balance | 2350 out, 5000 in | 3 of 3", `${what}: the file says it, so the balance is read as what is owed`);
    const g = guess(csv, true, map);
    eq(`${g.owed}|${g.proof!.last!.balance}`, "true|2650", `${what}: 2,650 is with the card`);
  }
  // A limit of 50,000: what is left of it falls with each purchase, like money you have.
  const left = "Date,Note,Amount,Balance\n2026-02-01,A,100,49900\n2026-02-03,CAFE,250,49650\n2026-02-04,FUEL,1200,48450\n";
  eq(guess(left, true).by, undefined, "a column with the credit still available: asked, not read backwards");
  // A loan: 10,000 repaid each month, and the balance owed goes down.
  const loan = "Date,Note,Amount,Balance\n2026-01-05,EMI,10000,490000\n2026-02-05,EMI,10000,480000\n2026-03-05,EMI,10000,470000\n";
  const asLoan = guessReading(parseCsvTable(loan), MAP, { dayFirst: true, debt: true, loan: true });
  eq(`${asLoan.by}|${asLoan.reading.singleKind}|${asLoan.proof!.last!.balance}`, "balance|income|-470000", "repayments are money into the loan, 470,000 still owed");
  eq(guess(loan, true).by, undefined, "the same rows on a card: all money in, so it is asked");
  // One change of three adds up, so nothing is settled. What a loan's balance is, is known all the same.
  const off = "Date,Note,Amount,Balance\n2026-01-05,EMI,10000,490000\n2026-02-05,EMI,10000,480000\n2026-03-05,EMI,10000,471111\n2026-04-05,EMI,10000,462222\n";
  const open = (loan: boolean): string => { const g = guessReading(parseCsvTable(off), MAP, { dayFirst: true, debt: true, loan }); return `${g.by}|${g.owed}`; };
  eq(`${open(true)} ${open(false)}`, "undefined|true undefined|undefined", "a loan's is what is owed, a card's isn't known while nothing adds up");
  // What is owed is known by the words here, and going by them the file agrees; the other way round none does.
  const table = parseCsvTable(columns);
  const map: TxnColumnMap = { ...MAP, amount: "Debit", credit: "Credit" };
  const { rows } = toCanonicalTxnRows(table, map, { dayFirst: true, mode: "debitCredit" });
  eq([undefined, true, false].map((o) => proveByBalance(table, map, rows, true, o)!.agree).join(), "3,3,0", "checked the way that is known, or the way that fits when it isn't");
}

section("[direction] a file of one day: its order comes from the sizes of the amounts");
{
  // Overpaid by 1,000: shop 100, cafe 30, then 200 paid. 1,000 - 100 - 30 + 200 = 1,070. Newest first.
  const day = "Date,Note,Kind,Amount,Balance\n2026-01-28,PAYMENT,Credit,200,-1070\n2026-01-28,CAFE,Debit,30,-870\n2026-01-28,SHOP,Debit,100,-900\n";
  eq(read(day, true, { type: "Kind" }), "balance | 130 out, 200 in | 2 of 2", "a card file of one day, read before it is known what its balance is");
  eq(`${guess(day, true, { type: "Kind" }).proof!.newestFirst}`, "true", "newest first");
  // Read the wrong way round, the order is the same, so both changes are said to go against it.
  const file = parseCsvTable(day);
  const wrong = toCanonicalTxnRows(file, { ...MAP, type: "Kind" }, { dayFirst: true, mode: "typeColumn", typeMap: { Credit: "expense", Debit: "income" } }).rows;
  const against = proveByBalance(file, { ...MAP, type: "Kind" }, wrong, true, true)!;
  eq(`${against.newestFirst}|${against.agree}|${against.against}`, "true|0|2", "newest first also when it is read the wrong way round");
  // Two rows of 100: the sizes fit both orders, and a minus is money out until something says otherwise.
  eq(read("Date,Note,Amount,Balance\n2026-03-14,B,-100,32594.96\n2026-03-14,A,-100,32694.96\n"), "balance | 200 out, 0 in | 1 of 1", "two equal amounts, newest first");
}

// ---------------------------------------------------------------------------
const person = (id: string, name: string): Person => ({ id, name });
const account = (id: string, type: AccountType = "bank", extra: Partial<Account> = {}): Account => ({ id, name: id, type, currency: "INR", personId: "p1", ...extra });
const newStore = async (accounts: Account[], categories: Category[] = []) => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 80 } });
  await store.saveSettings({ displayCurrency: "INR" });
  await store.savePerson(person("p1", "Asha"));
  for (const a of accounts) await store.saveAccount(a);
  for (const c of categories) await store.saveCategory(c);
  return store;
};
type Store = Awaited<ReturnType<typeof newStore>>;
const planOn = (store: Store, csv: string, over: Partial<TxnImportContext> = {}, map: Partial<TxnColumnMap> = {}, extra = {}) => {
  const s = store.getState();
  const { rows, skipped } = toCanonicalTxnRows(parseCsvTable(csv), { ...MAP, balance: undefined, ...map }, { dayFirst: true, mode: "sign", expenseIsNegative: true, ...extra });
  return planTransactionImport(rows, {
    defaultAccountId: "Bank", defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank",
    accounts: s.accounts, people: s.people, categories: s.categories, transactions: s.transactions, parseSkipped: skipped, ...over,
  });
};
const answers = (over: Partial<ReviewState> = {}): ReviewState => ({ ...NO_ANSWERS, count: "yes", turned: "leave", ...over });
const balance = (store: Store, id = "Bank"): number => figuresOf(store.getState(), TODAY).balances.get(id) ?? 0;

section("[review] the balance shown is the balance after the import, and a row left out isn't written");
{
  const store = await newStore([account("Bank", "bank", { openingBalance: 100000, openingBalanceDate: "2026-01-01" })]);
  const csv = "Date,Note,Amount\n2026-02-01,Rent,-25000\n2026-02-02,Shop,-3200\n2026-02-03,Pay,4000\n";
  const plan = planOn(store, csv);
  const shop = plan.rowOf.get(plan.transactions.find((t) => t.note === "Shop")!.id)!;
  eq(shop, 2, "the shop is row 2 of the file");
  const kept = reviewedPlan(plan, answers({ leaveOut: new Set([shop]) }));
  const shown = importEffect(store.getState(), withPlan(store.getState(), kept), TODAY);
  // 100,000 - 25,000 + 4,000.
  eq(`${shown.moves.map((m) => `${m.account.name}:${m.before}>${m.after}`)}|${shown.netWorth}|${shown.base}`, "Bank:100000>79000|-21000|INR", "the review: 100,000 to 79,000");
  await store.applyTransactionImport(kept);
  eq(balance(store), 79000, "and that is the balance after the import");
  const norate = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await norate.saveAccount(account("Bank"));
  eq(importEffect(norate.getState(), withPlan(norate.getState(), plan), TODAY).netWorth, null, "no rate to the display currency: no net worth figure, not a 0");
  eq(store.getState().transactions.map((t) => t.note).sort().join(","), "Pay,Rent", "the shop row wasn't written");
  // Importing the file again offers the row left out, and only that one.
  eq(planOn(store, csv).transactions.map((t) => t.note).join(","), "Shop", "the row left out can still be imported later");

  // Only in reports: the balance stays, on the review and after.
  const other = await newStore([account("Bank", "bank", { openingBalance: 100000 })]);
  const reports = reviewedPlan(planOn(other, csv), answers({ count: "no" }));
  eq(importEffect(other.getState(), withPlan(other.getState(), reports), TODAY).moves.length, 0, "reports only: no balance moves on the review");
  await other.applyTransactionImport(reports);
  eq(`${balance(other)}|${other.getState().transactions.every((t) => t.excludeFromBalance === true)}`, "100000|true", "reports only: 100,000 stays");
}

section("[review] a row the file isn't sure about is matched with what is stored, whichever way that goes");
{
  // 5,000 came in, but nothing in the file shows it: read like the rest, it is money out.
  const csv = "Date,Note,Amount\n2026-01-13,NEFT,-5000\n2026-01-15,Grocer,-2000\n2026-01-16,Cafe,-500\n";
  const unsure = new Set([1]);
  const text = (p: ReturnType<typeof planOn>): string =>
    `${p.transactions.map((t) => `${t.note} ${t.type}`).join("+")}|${p.leftOut.map((r) => `${r.row.note} ${r.row.type}${r.stored ? "" : " deleted"}`).sort().join("+")}|${p.turnedRows.length}|${[...p.readAs].join()}`;
  const store = await newStore([account("Bank")]);
  const first = planOn(store, csv, { unsure });
  eq(text(first), "NEFT expense+Grocer expense+Cafe expense||0|", "nothing stored: read as the file is, in the file's order");
  // The person turned it round before importing.
  const turned = { ...first, transactions: planOn(store, csv.replace("-5000", "5000")).transactions };
  await store.applyTransactionImport(reviewedPlan(turned, answers()));
  eq(balance(store), 2500, "5,000 in, 2,000 and 500 out");
  eq(text(planOn(store, csv, { unsure })), "|Cafe expense+Grocer expense+NEFT income|0|1,income", "the same file again: it is there, and nothing is asked");
  eq(planOn(store, csv).turnedRows.length, 1, "a row the file is sure about is asked about");
  const bothWays = await newStore([account("Bank")]);
  for (const t of [first.transactions[0]!, turned.transactions[0]!]) await bothWays.saveTransaction(t);
  eq(text(planOn(bothWays, csv, { unsure })), "Grocer expense+Cafe expense|NEFT expense|0|", "stored both ways: it is the one it was read as");
  // Deleted by hand: it stays away, as any other row does.
  await store.deleteTransaction(first.transactions[0]!.id.replace("|expense|", "|income|"));
  eq(balance(store), -2500, "the 5,000 is gone");
  eq(text(planOn(store, csv, { unsure, deletions: store.getState().settings.deletions })), "|Cafe expense+Grocer expense+NEFT income deleted|0|1,income", "deleted by hand: not offered as new the other way round");

  // Two rows alike on one day, the first of them turned round: 100 in and 100 out.
  const two = "Date,Note,Amount\n2026-03-14,Ravi,-100\n2026-03-14,Ravi,-100\n2026-03-15,Shop,-30\n";
  const twins = await newStore([account("Bank")]);
  const both = planOn(twins, two.replace("Ravi,-100", "Ravi,100"));
  await twins.applyTransactionImport(reviewedPlan(both, answers()));
  eq(text(planOn(twins, two, { unsure })), "|Ravi expense+Ravi income+Shop expense|0|1,income", "each of the two is found, and none is added");
  const outs = await newStore([account("Bank")]);
  await outs.applyTransactionImport(reviewedPlan(planOn(outs, two), answers()));
  eq(text(planOn(outs, two, { unsure })), "|Ravi expense+Ravi expense+Shop expense|0|", "stored as read: nothing changes");
}

section("[review] a card's imported charge also shows the payment auto-pay takes from the bank");
{
  const store = await newStore([
    account("Bank", "bank", { openingBalance: 50000 }),
    account("Card", "creditcard", { autopay: { fromAccountId: "Bank", statementDay: 10, dueDay: 25, since: "2026-06-01" } }),
  ]);
  // 1,000 spent on 1 July: on the statement of 10 July, paid from the bank on 25 July.
  const plan = reviewedPlan(planOn(store, "Date,Note,Amount\n2026-07-01,Shop,-1000\n", { defaultAccountId: "Card" }), answers());
  const shown = importEffect(store.getState(), withPlan(store.getState(), plan), TODAY);
  eq(shown.moves.map((m) => `${m.account.name}:${m.before}>${m.after}`).join("|"), "Bank:50000>49000", "the bank pays 1,000 and the card is back at 0");
}

section("[review] what only left-out rows needed isn't created");
{
  const store = await newStore([account("Bank")], [{ id: "home", name: "Home" }]);
  const csv = "Date,Note,Amount,Bank,Who,Cat,Sub\n2026-02-01,a,-10,New Bank,Ravi,Travel,Flights\n2026-02-02,b,-20,Bank,Asha,Home,Rent\n2026-02-03,c,-30,Bank,Asha,Travel,\n";
  const plan = planOn(store, csv, { accountMap: { "New Bank": NEW_ENTITY }, personMap: { Ravi: NEW_ENTITY }, fileCurrency: "INR" }, { account: "Bank", person: "Who", category: "Cat", subcategory: "Sub" });
  const made = (p: typeof plan): string => [p.newAccounts, p.newPeople, p.newCategories].map((l) => l.map((x) => x.name).join("+")).join("|");
  eq(made(reviewedPlan(plan, answers())), "New Bank|Ravi|Travel+Flights+Rent", "all rows in: all of them");
  const [a, c] = [1, 3];
  eq(made(reviewedPlan(plan, answers({ leaveOut: new Set([a]) }))), "||Travel+Rent", "without row a: no bank, no person, no Flights; Travel stays for row c");
  eq(made(reviewedPlan(plan, answers({ leaveOut: new Set([c]) }))), "New Bank|Ravi|Travel+Flights+Rent", "without row c: Travel stays, as Flights is in it");
  eq(made(reviewedPlan(plan, answers({ leaveOut: new Set([a, c]) }))), "||Rent", "without both: Travel goes too");
}

section("[turned] a file imported backwards, then read right, is there once (BUG-99)");
{
  const csv = "Date,Note,Amount\n2026-02-01,Rent,25000\n2026-02-02,Refund,-4000\n";
  const wrong = { mode: "sign", expenseIsNegative: true };
  const right = { mode: "sign", expenseIsNegative: false };
  const backwards = async (): Promise<Store> => {
    const store = await newStore([account("Bank", "bank", { openingBalance: 100000 })]);
    await store.applyTransactionImport(reviewedPlan(planOn(store, csv, {}, {}, wrong), answers()), { label: "wrong.csv" });
    return store;
  };
  const store = await backwards();
  eq(balance(store), 121000, "read backwards: 100,000 + 25,000 - 4,000");
  const plan = planOn(store, csv, {}, {}, right);
  eq(`${plan.transactions.length}|${plan.duplicates}|${plan.turnedRows.length}`, "0|2|2", "read right: nothing new, both found the other way round");
  const turn = reviewedPlan(plan, answers({ turned: "turn" }));
  // 100,000 - 25,000 + 4,000.
  eq(importEffect(store.getState(), withPlan(store.getState(), turn), TODAY).moves.map((m) => m.after).join(), "79000", "the review shows 79,000");
  // A category added by hand since stays on the row.
  const rent = store.getState().transactions.find((t) => t.note === "Rent")!;
  await store.saveTransaction({ ...rent, note: "Rent for February" });
  const res = await store.applyTransactionImport(turn, { label: "right.csv" });
  eq(`${res.transactions}|${res.changed}|${balance(store)}|${store.getState().transactions.length}`, "0|2|79000|2", "two rows turned round, none added");
  eq(store.getState().transactions.find((t) => t.id === rent.id)!.note, "Rent for February", "an edit made in between stays");
  const third = planOn(store, csv, {}, {}, right);
  eq(`${third.turnedRows.length}|${third.transactions.length}|${third.leftOut.map((l) => l.stored?.type).join()}`, "0|0|expense,income", "a third import finds nothing left to turn, and lists both rows as here already");
  // Undoing it puts them back as they were; undoing the first import then removes them.
  const undone = await store.undoImportBatch(res.batch!.id);
  eq(`${undone!.transactions}|${balance(store)}`, "0|121000", "undo turns them back");

  const leave = reviewedPlan(plan, answers({ turned: "leave" }));
  const store2 = await backwards();
  eq(`${(await store2.applyTransactionImport(leave)).batch}|${balance(store2)}`, "null|121000", "left as they are: nothing is written");

  const store3 = await backwards();
  const res3 = await store3.applyTransactionImport(reviewedPlan(planOn(store3, csv, {}, {}, right), answers({ turned: "add" })));
  // 121,000 - 25,000 + 4,000.
  eq(`${res3.transactions}|${balance(store3)}`, "2|100000", "added as different payments: both are there");
  eq(planOn(store3, csv, {}, {}, right).transactions.length, 0, "and importing again adds nothing");

  // One of the two changed by hand while the review was open: it isn't turned over the hand's work.
  const store4 = await backwards();
  const late = reviewedPlan(planOn(store4, csv, {}, {}, right), answers({ turned: "turn" }));
  const r4 = store4.getState().transactions.find((t) => t.note === "Rent")!;
  await store4.saveTransaction({ ...r4, type: "expense" });
  const res4 = await store4.applyTransactionImport(late);
  eq(`${res4.changed}|${res4.dropped.length}|${balance(store4)}`, "1|1|79000", "the row corrected meanwhile is left alone and named");
  // Undo turns back only what still has the direction the import gave it.
  const refund = store4.getState().transactions.find((t) => t.note === "Refund")!;
  await store4.saveTransaction({ ...refund, type: "expense" });
  await store4.undoImportBatch(res4.batch!.id);
  eq(store4.getState().transactions.map((t) => t.type).join(","), "expense,expense", "a type set by hand after the import stays on undo");
}

section("[review] Import waits for the questions that matter, and says which answer is likely");
{
  const store = await newStore([account("Bank", "bank", { openingBalance: 1000, openingBalanceDate: "2026-02-01" })]);
  const plan = planOn(store, "Date,Note,Amount\n2026-02-02,a,-100\n2026-02-03,b,-50\n");
  eq(answeredPlan(plan, NO_ANSWERS), null, "no answer about the balance: nothing to write yet");
  eq(answeredPlan(plan, { ...NO_ANSWERS, count: "no" })!.transactions.map((t) => t.excludeFromBalance).join(","), "true,true", "answered no: for reports only");
  eq(answeredPlan(plan, { ...NO_ANSWERS, leaveOut: new Set([1, 2]) })!.transactions.length, 0, "every row left out: the question doesn't matter any more");
  await store.applyTransactionImport(reviewedPlan(plan, answers()));
  const other = planOn(store, "Date,Note,Amount\n2026-02-02,a,100\n");
  eq(answeredPlan(other, NO_ANSWERS), null, "a row here the other way round: that question comes first");
  eq(answeredPlan(other, { ...NO_ANSWERS, turned: "leave" })!.transactions.length, 0, "left as it is: no balance question, nothing to write");

  const s = store.getState();
  const bank = s.accounts[0]!;
  const why = (rows: string[], figures: Parameters<typeof likelyAnswer>[3]): string => {
    const l = likelyAnswer(s, bank, rows.map((date) => ({ date })), figures);
    return l ? `${l.count}: ${l.why}` : "no hint";
  };
  const plainBefore = { no: 850, yes: 600 };
  ok(/^yes: your balance then matches the statement's last balance, ₹600 on/.test(why(["2026-01-01"], { ...plainBefore, last: { date: "2026-03-01", balance: 600 } })), "the statement ends where the balance would");
  ok(/^no: your balance already matches the statement's last balance, ₹850 on/.test(why(["2026-03-01"], { ...plainBefore, last: { date: "2026-03-01", balance: 850 } })), "it ends where the balance already is");
  ok(/^no: every row is from before the opening balance of/.test(why(["2026-01-01", "2026-01-31"], plainBefore)), "all before the opening balance");
  ok(/^yes: every row is from after the opening balance of/.test(why(["2026-02-02"], plainBefore)), "all after it");
  eq(why(["2026-01-01", "2026-02-02"], plainBefore), "no hint", "some before and some after: no hint");
  eq(why(["2026-02-01"], plainBefore), "no hint", "on the very day: no hint");
  await store.saveTransaction({ id: "fix", date: "2026-05-01", type: "correction", accountId: "Bank", personId: "p1", amount: 5, currency: "INR", updatedAt: "" });
  const l = likelyAnswer(store.getState(), bank, [{ date: "2026-03-01" }], plainBefore);
  ok(l?.count === "no" && /last balance correction of/.test(l.why), "from before the last correction, which set the balance");

  // The lines the answers show. A debt reads as an amount owed.
  const debt = account("Card", "creditcard", { openingBalance: -200 });
  const both = await newStore([account("Bank", "bank", { openingBalance: 1000 }), debt]);
  const spend = reviewedPlan(planOn(both, "Date,Note,Amount\n2026-02-02,a,-100\n", { defaultAccountId: "Card" }), answers());
  eq(effectText(importEffect(both.getState(), withPlan(both.getState(), spend), TODAY)).join(" | "), "Card: ₹200 owed now, ₹300 owed after | Net worth goes down by ₹100", "a purchase of 100 on a card with 200 owed");
}

section("[review] where the file's names were filed is saved with the rows, in one write (BUG-107)");
{
  const storage = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(storage);
  await store.saveAccount(account("Bank"));
  await store.saveSettings({ importAliases: { old: { name: "Kept" } } });
  let writes = 0;
  const batch = storage.batch.bind(storage);
  storage.batch = (ops) => {
    writes++;
    return batch(ops);
  };
  const plan = planOn(store, "Date,Note,Amount,Bank\n2026-02-01,a,-10,BNK 01\n", { accountMap: { "BNK 01": "Bank" } }, { account: "Bank" });
  await store.applyTransactionImport(reviewedPlan(plan, answers()));
  eq(JSON.stringify(store.getState().settings.importAliases), '{"old":{"name":"Kept"},"account:bnk 01":{"id":"Bank","name":"Bank"}}', "the new one is added to the ones there");
  ok(writes === 1, `the rows, the undo record and the names in one write (${writes})`);
}

done();
