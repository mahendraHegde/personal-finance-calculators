// Rows of a file that are here already, whoever put them there: typed by hand, read from another
// file, the other side of a transfer, a payment auto-pay records (BUG-14, 15, 17, 51, 70, 86, 87, 89,
// 90, 93, 102). Every expected figure is worked out by hand from the rows in the test.

import { parseCsvTable } from "../src/lib/util/csv";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { alignFor, createPortfolioStore, withFirstTime } from "../src/features/portfolio/state/store";
import { correctionContext, txnKind } from "../src/features/portfolio/domain/corrections";
import { alignMarks, balanceChecks, sureDoubles } from "../src/features/portfolio/domain/balance-checks";
import { deletedByHand, isMadeFrom, NEW_ENTITY } from "../src/features/portfolio/domain/import/common";
import { cantGo, doubledEvents, doubledTransactions, rowsPassedOn } from "../src/features/portfolio/domain/import/doubles";
import { cardPayments } from "../src/features/portfolio/domain/import/matches";
import { alikeAgain, answeredPlan, answerSame, coveredByAutopay, type Covered, hintsOf, itIsThisOne, leavingOut, joinable, lookAlikes, lessPaid, NO_ANSWERS, olderAnswers, questions, reportingOnly, reviewedPlan, sameGroup, withPlan, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { importEffect } from "../src/features/portfolio/ui/import-figures";
import { afterAutopay } from "../src/features/portfolio/ui/merge-figures";
import { planTransactionImport, toCanonicalTxnRows, type TxnColumnMap, type TxnImportContext, type TxnImportPlan } from "../src/features/portfolio/domain/import/transactions";
import { lessPaidText } from "../src/features/portfolio/ui/import-figures";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { combineDeletions, DELETION_CAP } from "../src/lib/sync/deletions";
import type { Keyed } from "../src/lib/sync/diff";
import { editTime, keptAt, planMerge, writtenByApp } from "../src/lib/sync/merge";
import { layoutKey, recallLayout, rememberLayout, skippedStatuses, statusesToKeep } from "../src/features/portfolio/ui/import-layouts";
import type { Account, AccountType, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import { done, eq, ok, section } from "./_harness";
import { formatDate } from "../src/lib/util/format";

const TODAY = "2026-12-23";
type Store = Awaited<ReturnType<typeof createPortfolioStore>>;
const NONE: ReadonlySet<number> = new Set();
const all = <T extends string>(answer: T): { answer: T; except: ReadonlySet<number> } => ({ answer, except: NONE });

const account = (id: string, type: AccountType = "bank", over: Partial<Account> = {}): Account => ({ id, name: id, type, currency: "INR", personId: "p1", ...over });
const newStore = async (accounts: Account[], disk = createMemoryStorage(SCHEMA)): Promise<Store> => {
  const store = await createPortfolioStore(disk);
  await store.saveSettings({ displayCurrency: "INR" });
  await store.savePerson({ id: "p1", name: "Asha" });
  for (const a of accounts) await store.saveAccount(a);
  return store;
};
const typed = (id: string, date: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id, date, type: "expense", accountId: "Bank", personId: "p1", amount, currency: "INR", updatedAt: "", ...over,
});
/** The plan for a file against what the store holds: a minus is money out. */
const planOn = (store: Store, csv: string, over: Partial<TxnImportContext> = {}, map: Partial<TxnColumnMap> = {}): TxnImportPlan => {
  const s = store.getState();
  const ctx = correctionContext(s.accounts, s.holdingEvents);
  const { rows, skipped } = toCanonicalTxnRows(parseCsvTable(csv), { date: "Date", amount: "Amount", note: "Note", ...map }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
  return planTransactionImport(rows, {
    defaultAccountId: "Bank", defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank",
    accounts: s.accounts, people: s.people, categories: s.categories, transactions: s.transactions,
    deletions: s.settings.deletions, isCorrection: (t) => txnKind(t, ctx) === "correction", parseSkipped: skipped, ...over,
  });
};
const say = (over: Partial<ReviewState> = {}): ReviewState => ({ ...NO_ANSWERS, count: "yes", ...over });
const covered = (store: Store, plan: TxnImportPlan, r: ReviewState): Covered =>
  coveredByAutopay(store.getState(), withPlan(store.getState(), reviewedPlan(plan, r)), TODAY, hintsOf(store.getState(), reviewedPlan(plan, r)), r.older);
/** Import the way the wizard does: answers, then one write. The app then records the payments that
 *  card auto-pay works out. */
const bring = async (store: Store, csv: string, r: ReviewState, over: Partial<TxnImportContext> = {}, map: Partial<TxnColumnMap> = {}) => {
  const plan = planOn(store, csv, over, map);
  const ready = answeredPlan(plan, r, covered(store, plan, r));
  if (!ready) throw new Error("a question is open");
  const res = await store.applyTransactionImport(ready, { label: "x.csv" });
  await store.reconcileAutopay(TODAY);
  return res;
};
const balance = (store: Store, id = "Bank"): number => figuresOf(store.getState(), TODAY).balances.get(id) ?? 0;
/** Reports: money out and in, transfers aside. */
const reports = (store: Store): string => {
  const sum = (k: string): number => store.getState().transactions.filter((t) => t.type === k && !t.excludeFromReports).reduce((s, t) => s + t.amount, 0);
  return `out ${sum("expense")}, in ${sum("income")}`;
};
const found = (p: TxnImportPlan): string => `new ${p.transactions.length}, same ${p.same.length}, pairs ${p.pairs.length}, payments ${p.payments.length}, left out ${p.leftOut.length}`;

const JAN = "Date,Note,Amount\n11/01/2026,NEFT RENT,-25000\n12/01/2026,Shop,-500\n";

section("[same] a rent typed by hand that is also in the file is asked about, and counts once (BUG-87)");
{
  const start = async (): Promise<Store> => {
    const store = await newStore([account("Bank", "bank", { openingBalance: 100000, openingBalanceDate: "2026-01-01" })]);
    await store.saveTransaction(typed("mine", "2026-01-10", 25000, { note: "Rent" }));
    return store;
  };
  const store = await start();
  const plan = planOn(store, JAN);
  eq(found(plan), "new 2, same 1, pairs 0, payments 0, left out 0", "the rent of the 11th looks like the one typed for the 10th");
  eq(`${plan.same[0]!.row.note} / ${plan.same[0]!.stored.note}`, "NEFT RENT / Rent", "both are shown");
  eq(answeredPlan(plan, say()), null, "nothing is written before the question is answered");
  const res = await bring(store, JAN, say({ same: all("same") }));
  // 100,000 - 25,000 - 500.
  eq(`${res.transactions}|${res.changed}|${balance(store)}|${store.getState().transactions.length}`, "1|1|74500|2", "the same: 74,500, and one rent");
  eq(store.getState().transactions.find((t) => t.id === "mine")!.note, "Rent", "the typed one stays as it was typed");
  eq(found(planOn(store, JAN)), "new 0, same 0, pairs 0, payments 0, left out 2", "the same file again: both rows are known, nothing is asked");
  await store.undoImportBatch(res.batch!.id);
  eq(`${found(planOn(store, JAN))}|${balance(store)}`, "new 2, same 1, pairs 0, payments 0, left out 0|75000", "undone: the shop goes, and the rent is asked about again");

  const two = await start();
  await bring(two, JAN, say({ same: all("different") }));
  eq(balance(two), 49500, "a different payment: both count, 100,000 - 25,000 - 25,000 - 500");
  const one = await start();
  await bring(one, JAN, say({ same: { answer: "same", except: new Set([1]) } }));
  eq(balance(one), 49500, "unticked in the group: imported too");
  // Both rows left out: there is nothing to ask.
  eq([...questions(plan, say({ leaveOut: new Set([1]) }))].join() + "|" + [...questions(plan, say())].join(), "count|same,count", "the rent's row unticked: its question goes");
  // Two rows that look like typed ones. One is unticked, and then "the same" is said of the rest.
  const some = await newStore([account("Bank", "bank", { openingBalance: 1000 })]);
  await some.saveTransaction(typed("a", "2026-03-01", 100));
  await some.saveTransaction(typed("b", "2026-03-10", 200));
  const twoRows = "Date,Note,Amount\n01/03/2026,x,-100\n10/03/2026,y,-200\n";
  await bring(some, twoRows, say({ same: all("same"), leaveOut: new Set([1]) }));
  eq(some.getState().transactions.map((t) => `${t.id}:${t.importedAs?.length ?? 0}`).sort().join(), "a:0,b:1", "the unticked row leaves its entry as it was");
  eq(found(planOn(some, twoRows)), "new 1, same 1, pairs 0, payments 0, left out 1", "so the next import asks about it again");
  // The same money read a third way: every row it stood for is kept.
  await bring(store, JAN, say({ same: all("same") }));
  const other = JAN.replace("NEFT RENT", "RENT JAN");
  await bring(store, other, say({ same: all("same") }));
  eq(`${store.getState().transactions.length}|${found(planOn(store, JAN))}|${found(planOn(store, other))}`, "2|new 0, same 0, pairs 0, payments 0, left out 2|new 0, same 0, pairs 0, payments 0, left out 2", "the typed rent stands for the rows of both files");
}

section("[same] how close is close: a few days for a typed entry, the same day for another file's row, each used once");
{
  const store = await newStore([account("Bank"), account("Other")]);
  await store.saveTransaction(typed("a", "2026-01-10", 100));
  await store.saveTransaction(typed("b", "2026-01-12", 100));
  const at = (days: string[], amount = -100): string => `Date,Note,Amount\n${days.map((d) => `${d}/01/2026,x,${amount}`).join("\n")}\n`;
  const pairs = (csv: string): string => planOn(store, csv).same.map((m) => `${m.row.date.slice(8)}-${m.stored.date.slice(8)}`).sort().join(" ") || "none";
  eq(pairs(at(["10", "12"])), "10-10 12-12", "two of 100, two typed: each with its own day");
  eq(pairs(at(["12", "13"])), "12-12 13-10", "the closest day goes first, the other takes what is left");
  eq(pairs(at(["16"])), "16-12", "four days after");
  eq(pairs(at(["17"])), "none", "five days after: another payment");
  eq(pairs(at(["10"], 100)), "none", "money in is not money out");
  // An entry that stands for a file's row goes by the day in that file, not by the day typed.
  await store.saveTransaction(typed("c", "2026-03-10", 100, { importedAs: ["imptxn:Bank:2026-03-12|x#0"] }));
  const march = (day: string): string => planOn(store, `Date,Note,Amount\n${day}/03/2026,y,-100\n`).same.map((m) => m.stored.id).join() || "none";
  eq(["10", "11", "12"].map(march).join(), "none,none,c", "typed for the 10th, on the bank's 12th: only the 12th is the same payment");
  eq(pairs(at(["10"], -100.01)), "none", "one cent off is another amount");
  eq(planOn(store, at(["10"]), { defaultAccountId: "Other" }).same.length, 0, "another account's entry isn't it");
  await bring(store, at(["20"]), say());
  eq(pairs(at(["21"]).replace("x", "y")), "none", "a row of another file, one day apart: another payment");
  eq(pairs(at(["20"]).replace("x", "y")), "20-20", "the same day: asked, whatever its text says (BUG-102)");
  eq(planOn(store, `${at(["20"])}20/01/2026,y,-100\n`).same.length, 0, "but not when the stored one is a row of this very file");
  await store.saveTransaction(typed("fix", "2026-01-25", 100, { type: "correction", lowersBalance: true }));
  eq(pairs(at(["25"])), "none", "a balance correction is no payment");
}

section("[same] two typed by hand of one amount: a row with the words of one is asked about with that one (BUG-181)");
for (const notes of [["Rent", "Parents"], ["Parents", "Rent"]]) {
  // Typed for March 1: the rent, and 25,000 to the parents. The bank took the rent a day later.
  const store = await newStore([account("Bank", "bank", { openingBalance: 100000, openingBalanceDate: "2026-01-01" })]);
  for (const note of notes) await store.saveTransaction(typed(note, "2026-03-01", 25000, { note }));
  const asked = (...rows: string[]): string => planOn(store, `Date,Note,Amount\n${rows.map((r) => `${r},-25000`).join("\n")}\n`).same.map((m) => `${m.row.note} = ${m.stored.note}`).sort().join(", ");
  eq(asked("01/03/2026,NEFT PARENTS 7", "02/03/2026,NEFT SHARMA 88"), "NEFT PARENTS 7 = Parents, NEFT SHARMA 88 = Rent", `${notes.join()}: the words go before the order in which they are stored`);
  eq(asked("01/03/2026,NEFT SHARMA 88", "05/03/2026,NEFT PARENTS 7"), "NEFT PARENTS 7 = Parents, NEFT SHARMA 88 = Rent", "…also four days off");
  eq(asked("01/03/2026,NEFT 88", "06/03/2026,NEFT PARENTS 7"), `NEFT 88 = ${notes[0]}`, "five days are too many: the words of that row say nothing");
  eq(asked("28/02/2026,NEFT RENT 9", "01/03/2026,NEFT 88"), "NEFT 88 = Parents, NEFT RENT 9 = Rent", "the row without words is asked about with the one that is left");
}
{
  // The bank's row has less than what was typed.
  const store = await newStore([account("Bank")]);
  await store.saveTransaction(typed("a", "2026-03-01", 500, { note: "Tea" }));
  await store.saveTransaction(typed("b", "2026-03-01", 500, { note: "Dinner at Swagat with Ravi" }));
  eq(planOn(store, "Date,Note,Amount\n01/03/2026,SWAGAT,-500\n").same.map((m) => m.stored.id).join(), "b", "the entry has the words of the row");
  // A metro ticket of the same amount on the day that was typed, and the dinner two days later.
  await store.saveTransaction(typed("c", "2026-11-14", 700, { note: "Dinner" }));
  eq(planOn(store, "Date,Note,Amount\n14/11/2026,METRO,-700\n16/11/2026,DINNER,-700\n").same.map((m) => `${m.row.note} = ${m.stored.note}, or ${m.also.map((t) => t.note).join()}`).join(), "DINNER = Dinner, or METRO", "the row with its words is asked about, and the one of the day is offered");
}

section("[again] two of one amount, and nothing says which row is which: each is asked about with the other too (BUG-181, BUG-188)");
{
  const DAYS = "Date,Note,Amount\n01/03/2026,NEFT 7,-25000\n02/03/2026,NEFT 88,-25000\n";
  const two = async (over: Partial<Transaction> = {}): Promise<Store> => {
    const store = await newStore([account("Bank", "bank", { openingBalance: 100000, openingBalanceDate: "2026-01-01" }), account("Other")]);
    await store.saveTransaction(typed("rent", "2026-03-01", 25000, { note: "Rent" }));
    await store.saveTransaction(typed("parents", "2026-03-01", 25000, { note: "Parents", ...over }));
    return store;
  };
  const again = (p: TxnImportPlan, r: ReviewState): string => alikeAgain(p, r).map((m) => `${m.n}:${m.row.note} = ${m.stored.note}`).join(", ");
  const open = (p: TxnImportPlan, r: ReviewState): string => [...questions(p, r)].join();
  const NO = say({ same: all("different") });

  // NEFT 7 of the 1st went to the parents, and NEFT 88 of the 2nd is the rent. The first question has them the other way round.
  const store = await two();
  const plan = planOn(store, DAYS);
  eq(plan.same.map((m) => `${m.row.note} = ${m.stored.note}`).join(", "), "NEFT 7 = Rent, NEFT 88 = Parents", "asked first by the days alone");
  eq(`${again(plan, say())}|${open(plan, say())}`, "|same,count", "nothing more is asked before that is answered");
  eq(`${again(plan, say({ same: all("same") }))}|${open(plan, say({ same: all("same") }))}`, "|same", "nor after \"the same\"");
  eq(`${again(plan, NO)}|${open(plan, NO)}|${answeredPlan(plan, NO)}`, "1:NEFT 7 = Parents, 2:NEFT 88 = Rent|same,again,count|null", "\"different\" is true of both: each is asked about with the other, and the import waits for it");
  const yes = { ...NO, again: all("same") } as const;
  eq(`${open(plan, yes)}|${[...reviewedPlan(plan, yes).apart!.keys()].join()}`, "same,again|", "the same: no row comes in, and no entry is said to be another payment");
  await bring(store, DAYS, yes);
  eq(`${balance(store)}|${store.getState().transactions.map((t) => `${t.note} ${t.importedAs?.length ?? 0}`).sort().join()}`, "50000|Parents 1,Rent 1", "each counts once: 100,000 - 2 x 25,000");
  eq(found(planOn(store, DAYS)), "new 0, same 0, pairs 0, payments 0, left out 2", "and is remembered: the same file has nothing new");
  for (const [r, is, says] of [
    [{ again: all("different") }, "0|NEFT 7,NEFT 88|parents,rent", "two other payments: both come in"],
    [{ again: { answer: "same", except: new Set([2]) } }, "25000|NEFT 88|rent", "unticked under \"the same\": that one comes in"],
  ] as const) {
    const s = await two();
    const p = planOn(s, DAYS), a = { ...NO, ...r } as ReviewState;
    const new_ = answeredPlan(p, a)!;
    await bring(s, DAYS, a);
    eq(`${balance(s)}|${new_.transactions.map((t) => t.note).join()}|${[...new_.apart!.keys()].sort().join()}`, is, says);
  }

  // BUG-188: "It is this one" leaves the row that was asked about first with nothing.
  const late = await newStore([account("Bank", "bank", { openingBalance: 100000 })]);
  await late.saveTransaction(typed("rent", "2026-03-01", 25000, { note: "Rent" }));
  await late.saveTransaction(typed("parents", "2026-02-26", 25000, { note: "Parents" }));
  // The rent's row is of the 3rd. The one of the 1st went to the parents, who were typed for February 26.
  const rows = "Date,Note,Amount\n01/03/2026,NEFT 7,-25000\n03/03/2026,NEFT 88,-25000\n";
  const asks = planOn(late, rows);
  eq(asks.same.map((m) => `${m.row.note} = ${m.stored.note}, or ${m.also.map((t) => t.note).join()}`).join("; "), "NEFT 7 = Rent, or NEFT 88", "the parents are asked about with no row");
  const pick = itIsThisOne(asks, say(), 1, asks.same[0]!.also[0]!);
  eq(`${pick.same.answer}|${again(asks, pick)}|${open(asks, pick)}`, "same|1:NEFT 7 = Parents|same,again,count", "NEFT 88 is the rent: now NEFT 7 is asked about with them");
  await bring(late, rows, { ...pick, again: all("same") });
  eq(balance(late), 50000, "each counts once");

  // Only once the whole first question is answered.
  const phone = await newStore([account("Bank")]);
  for (const [id, day, amount, note] of [["rent", "2026-03-01", 25000, "Rent"], ["parents", "2026-02-26", 25000, "Parents"], ["phone", "2026-03-01", 300, "Phone"]] as const) await phone.saveTransaction(typed(id, day, amount, { note }));
  const bill = planOn(phone, `${rows}01/03/2026,PHONE,-300\n`);
  const half = itIsThisOne(bill, say(), 1, bill.same.find((m) => m.also.length > 0)!.also[0]!);
  eq(`${half.same.answer}|${again(bill, half)}|${again(bill, answerSame(bill, half, all("different")))}`, "null||1:NEFT 7 = Parents", "\"It is this one\" for one of them, and the phone is still open: not yet");

  // Several of one amount: by the words first, and each row and entry once.
  const many = await newStore([account("Bank")]);
  for (const [id, day, note] of [["a", "2026-03-01", "Parents"], ["b", "2026-03-03", "Gift"], ["c", "2026-03-03", "Parents"]] as const) await many.saveTransaction(typed(id, day, 25000, { note }));
  const three = planOn(many, "Date,Note,Amount\n01/03/2026,NEFT PARENTS 7,-25000\n03/03/2026,NEFT 88,-25000\n");
  const days = (r: ReviewState): string => alikeAgain(three, r).map((m) => `${m.row.note} = ${m.stored.note} ${m.stored.date.slice(8)}`).join(", ");
  eq(three.same.map((m) => `${m.row.note} = ${m.stored.note} ${m.stored.date.slice(8)}`).join(", "), "NEFT PARENTS 7 = Parents 01, NEFT 88 = Gift 03", "(asked first)");
  eq(days(NO), "NEFT PARENTS 7 = Parents 03, NEFT 88 = Parents 01", "the words go before the days here too");
  // A row that was picked with "It is this one", and is another payment after all.
  const gift = await newStore([account("Bank")]);
  await gift.saveTransaction(typed("rent", "2026-03-01", 25000, { note: "Rent" }));
  await gift.saveTransaction(typed("gift", "2026-03-05", 25000, { note: "Gift" }));
  const picks = planOn(gift, "Date,Note,Amount\n01/03/2026,NEFT 7,-25000\n03/03/2026,NEFT 88,-25000\n05/03/2026,NEFT 99,-25000\n");
  const first = picks.same.find((m) => m.stored.id === "rent")!;
  eq(again(picks, { ...itIsThisOne(picks, NO, 1, first.also[0]!), known: NONE }), "2:NEFT 88 = Gift, 3:NEFT 99 = Rent", "it is asked about with the entry that is left near it");

  // A row or an entry that the question about transfers has isn't in this one.
  const moves = await newStore([account("Bank"), account("Other")]);
  await moves.saveTransaction(typed("mine", "2026-11-14", 500, { note: "Eating out" }));
  await moves.saveTransaction(typed("in", "2026-11-16", 500, { type: "income", accountId: "Other" }));
  const moved = planOn(moves, "Date,Note,Amount\n14/11/2026,METRO,-500\n16/11/2026,DINNER,-500\n");
  eq(`${moved.pairs.map((x) => x.row.note).join()}|${again(moved, NO)}`, "DINNER|", "DINNER can be money moved to the other account: not asked about as Eating out as well");
  const backs = await newStore([account("Bank"), account("Other")]);
  await backs.saveTransaction(typed("in", "2026-11-16", 500, { type: "income", accountId: "Other" }));
  await backs.saveTransaction(typed("in2", "2026-11-13", 500, { type: "income", accountId: "Other", note: "Refund" }));
  const both = planOn(backs, "Date,Note,Amount,Account\n17/11/2026,OUT,-500,Bank\n13/11/2026,BACK,500,Other\n", {}, { account: "Account" });
  eq(`${both.same.map((m) => `${m.row.note} = ${m.stored.id}`).join()}|${both.pairs.map((x) => `${x.row.note} = ${x.other.id}`).join()}|${again(both, NO)}`, "BACK = in2|OUT = in|", "and the entry on its other side isn't offered");
  // A transfer in the app, and the file has both of its sides.
  const sides = await newStore([account("Bank"), account("Other")]);
  await sides.saveTransaction(typed("move", "2026-03-05", 500, { type: "transfer", transferToAccountId: "Other", personId: "shared", note: "To savings" }));
  const xy = planOn(sides, "Date,Note,Amount,Account\n05/03/2026,X,-500,Bank\n05/03/2026,Y,500,Other\n", {}, { account: "Account" });
  eq(`${xy.same.map((m) => `${m.row.note} = ${m.stored.id}`).join()}|${again(xy, NO)}|${answeredPlan(xy, NO)?.transactions.length}`, "X = move,Y = move||2", "said to be other payments, both sides: not asked once more");

  // What takes it back, and what isn't asked.
  const reset = (r: ReviewState): string => `${r.again.answer} ${r.again.except.size}`;
  const said = { ...NO, again: { answer: "same", except: new Set([1]) } } as ReviewState;
  eq(`${reset(answerSame(plan, said, all("same")))}|${reset(answerSame(plan, said, { answer: "different", except: new Set([1]) }))}`, "null 0|null 0", "another answer to the first question, or a row unticked in it: asked anew");
  eq(reset(itIsThisOne(asks, { ...said, same: all("same") }, 1, asks.same[0]!.also[0]!)), "null 0", "…or \"It is this one\"");
  eq(again(plan, { ...NO, leaveOut: new Set([1]) }), "2:NEFT 88 = Rent", "a row that is left out isn't asked about");
  eq(again(plan, { ...NO, leaveOut: new Set([1, 2]) }), "", "nor when all of them are");
  // One field of the answers after another, as the last result is kept.
  const known = new Set([1]), same = all("different");
  eq([say({ same }), say({ same, known })].map((r) => again(plan, r)).join(" | "), "1:NEFT 7 = Parents, 2:NEFT 88 = Rent | ", "each goes by the answers of now: NEFT 7 is the rent after all");
  eq([say({ same, known }), say({ same, known, instead: new Map([[1, 2]]) })].map((r) => again(asks, r)).join(" | "), " | 1:NEFT 7 = Parents", "and then NEFT 88 is");
  const saidSame: ReviewState = { ...NO, again: { answer: "same", except: new Set([1]) } };
  const off = leavingOut(plan, saidSame, new Set([1]));
  eq(`${reset(off)}, ${reset(leavingOut(plan, { ...off, again: all("same") }, new Set()))}`, "same 1, null 0", "a row of the question is left out: the answer for the other one stays. Ticked again: asked anew");
  const tea = planOn(await two(), `${DAYS}05/03/2026,TEA,-20\n`);
  eq(`${again(tea, saidSame)} | ${reset(leavingOut(tea, saidSame, new Set([3])))} | ${[...leavingOut(tea, saidSame, new Set([3])).leaveOut].join()}`, "1:NEFT 7 = Parents, 2:NEFT 88 = Rent | same 1 | 3", "another row is left out: the answer stays");
  // Four rows, two of each amount, and one of them is another payment.
  const four = await two();
  for (const [id, day, note] of [["books", "2026-03-11", "Books"], ["maid", "2026-03-12", "Maid"]] as const) await four.saveTransaction(typed(id, day, 700, { note }));
  const lines = planOn(four, `${DAYS}11/03/2026,CARD 3,-700\n12/03/2026,CARD 4,-700\n`);
  const most: ReviewState = { ...NO, again: { answer: "same", except: new Set([1]) } };
  const left = leavingOut(lines, most, new Set([1]));
  eq(`${again(lines, most)} | ${again(lines, left)} | ${reset(left)}`, "1:NEFT 7 = Parents, 2:NEFT 88 = Rent, 3:CARD 3 = Maid, 4:CARD 4 = Books | 2:NEFT 88 = Rent, 3:CARD 3 = Maid, 4:CARD 4 = Books | same 1", "the row that is another payment is left out: the answers for the others stay");
  eq(reset(leavingOut(lines, left, new Set())), "null 0", "ticked again: that one is asked about anew, and with it all");
  // Without ALPHA, the lunch is left for BETA.
  const swap = await newStore([account("Bank")]);
  for (const [day, note] of [["2026-03-01", "Alpha"], ["2026-03-05", "Lunch"], ["2026-03-08", "Beta"], ["2026-03-10", "Gift"]] as const) await swap.saveTransaction(typed(note, day, 88, { note }));
  const rides = planOn(swap, "Date,Note,Amount\n04/03/2026,ALPHA,-88\n07/03/2026,BETA,-88\n");
  const swapped = leavingOut(rides, saidSame, new Set([1]));
  eq(`${again(rides, NO)} | ${again(rides, swapped)} | ${reset(swapped)}`, "1:ALPHA = Lunch, 2:BETA = Gift | 2:BETA = Lunch | null 0", "a row that was asked about, and now with another entry: asked anew");
  eq(again(plan, say({ same: { answer: "same", except: new Set([1]) } })), "", "unticked under \"the same\": the entry it could be is another row");
  eq(again(plan, answerSame(plan, NO, { answer: "different", except: new Set([1]) })), "", "unticked under \"different\": the same");
  const far = await two({ date: "2026-03-06" });
  eq(again(planOn(far, DAYS), NO), "2:NEFT 88 = Rent", "five days apart: too far for NEFT 7 and the parents, as in the first question");
  const other = await two({ accountId: "Other" });
  eq(again(planOn(other, DAYS), NO), "", "nor an entry of another account");
  // The other entry is a row of another file: only the same day is the same payment.
  const row = async (date: string): Promise<string> => {
    const s = await newStore([account("Bank")]);
    await s.saveTransaction(typed("rent", "2026-03-01", 25000, { note: "Rent" }));
    await s.saveTransaction(typed(`imptxn:Bank:${date}:9:-2500000`, date, 25000, { note: "Parents" }));
    return again(planOn(s, "Date,Note,Amount\n01/03/2026,NEFT 7,-25000\n"), NO);
  };
  eq(`${await row("2026-03-02")}|${await row("2026-03-01")}`, "|1:NEFT 7 = Parents", "a row of another file: of the same day only");
}

section("[same] a row of the same amount that isn't the entry: the question names the one that could be (BUG-128)");
{
  // Dinner typed for the 14th, not in the words of the bank. That has a metro ticket of the same 500 on the 14th, and the
  // dinner on the 16th.
  const start = async (over: Partial<Transaction> = {}): Promise<Store> => {
    const store = await newStore([account("Bank", "bank", { openingBalance: 10000, openingBalanceDate: "2026-01-01" })]);
    await store.saveTransaction(typed("mine", "2026-11-14", 500, { note: "Eating out", ...over }));
    return store;
  };
  const file = (...rows: string[]): string => `Date,Note,Amount\n${rows.join("\n")}\n`;
  const nov = file("14/11/2026,METRO,-500", "16/11/2026,DINNER,-500");
  const asked = (store: Store, csv: string): string => planOn(store, csv).same.map((m) => `${m.row.note}: ${m.also.map((t) => t.note).join() || "-"}`).join(" ") || "none";
  const store = await start();
  eq(asked(store, nov), "METRO: DINNER", "the metro is asked about, with the dinner beside it");
  const plan = planOn(store, nov);
  const dinner = plan.same[0]!.also[0]!;
  const shown = (r: ReviewState, p = plan): string =>
    `${lookAlikes(p, r).map((m) => `${m.n}:${m.row.note}=${m.stored.note}(${m.others.map((t) => t.note).join()})`).join(" ")} ${r.same.answer} ${[...sameGroup(r).except].join()}`;
  /** What a tap on one of the two answers does. */
  const tap = (p: TxnImportPlan, r: ReviewState, answer: "same" | "different"): ReviewState => answerSame(p, r, { ...sameGroup(r), answer });
  /** A tap on the tick of a row. */
  const flip = (p: TxnImportPlan, r: ReviewState, n: number): ReviewState => {
    const g = sameGroup(r);
    return answerSame(p, r, { ...g, except: new Set(g.except.has(n) ? [...g.except].filter((x) => x !== n) : [...g.except, n]) });
  };
  eq(shown(say()), "1:METRO=Eating out(DINNER) null ", "as it is asked first");
  const it = itIsThisOne(plan, say(), 1, dinner);
  eq(shown(it), "1:DINNER=Eating out(METRO) same ", "\"It is this one\" about the only row: that is the answer too, and the metro can be picked again");
  eq(shown(itIsThisOne(plan, say({ same: all("different") }), 1, dinner)), "1:DINNER=Eating out(METRO) same ", "said after \"a different payment\": it is no other payment any more");
  eq(shown(itIsThisOne(plan, it, 1, plan.same[0]!.row)), "1:METRO=Eating out(DINNER) same ", "and back");
  eq(`${shown(tap(plan, it, "different"))}|${answeredPlan(plan, tap(plan, it, "different"))!.transactions.length}`, "1:DINNER=Eating out(METRO) different |2", "\"A different payment\" after it takes it back: both rows come in");
  const q = (leaveOut: number): boolean => questions(plan, { ...it, leaveOut: new Set([leaveOut]) }).has("same");
  eq(`${q(1)}|${q(2)}`, "true|false", "it goes by the row that was picked, not the one asked about first");
  eq(`${shown({ ...it, leaveOut: new Set([1]) })}|${shown({ ...it, leaveOut: new Set([2]) })}|${shown(say({ leaveOut: new Set([2]) }))}`, "1:DINNER=Eating out() same | same |1:METRO=Eating out() null ", "a row that is left out isn't offered, and isn't asked about");
  const res = await bring(store, nov, it);
  // 10,000 - 500 for the dinner - 500 for the metro.
  eq(`${res.transactions}|${balance(store)}|${store.getState().transactions.map((t) => t.note).sort().join()}`, "1|9000|Eating out,METRO", "each counts once");
  eq(found(planOn(store, nov)), "new 0, same 0, pairs 0, payments 0, left out 2", "and is remembered: the same file has nothing new");
  await store.undoImportBatch(res.batch!.id);
  eq(`${balance(store)}|${asked(store, nov)}`, "9500|METRO: DINNER", "undone: the typed dinner alone, and the file asks again");

  // The same among other look-alikes. Typed: 1,000 + 300 + 500. The file has those three, and the metro.
  const many = async (): Promise<[Store, TxnImportPlan]> => {
    const s = await start();
    await s.saveTransaction(typed("rent", "2026-11-01", 1000, { note: "Rent" }));
    await s.saveTransaction(typed("phone", "2026-11-05", 300, { note: "Phone" }));
    return [s, planOn(s, bill)];
  };
  const bill = file("01/11/2026,RENT,-1000", "05/11/2026,PHONE,-300", "14/11/2026,METRO,-500", "16/11/2026,DINNER,-500");
  const [a, asks] = await many();
  const other = asks.same.find((m) => m.also.length > 0)!.also[0]!;
  const open = itIsThisOne(asks, say(), 3, other);
  eq(shown(open, asks), "3:DINNER=Eating out(METRO) 1:RENT=Rent() 2:PHONE=Phone() null ", "with others in the question, it stays open for them");
  await bring(a, bill, { ...open, same: all("same") });
  eq(balance(a), 7700, "the same, all three: 10,000 - 1,000 - 300 - 500 - 500");
  const [c4] = await many();
  await bring(c4, bill, { ...open, same: { answer: "same", except: new Set([3]) } });
  eq(balance(c4), 7200, "the dinner unticked after that: a dinner of its own, another 500");
  // The other two are different payments: 10,000 - 1,000 - 300 - 500 - 500 - 1,000 - 300. Said before or after the pick.
  for (const order of ["pick, different", "different, pick", "pick, same, different", "same, pick, different", "pick, different, same, different"]) {
    const [b, again] = await many();
    const it3 = again.same.find((m) => m.also.length > 0)!.also[0]!;
    const r = order.split(", ").reduce((x, step) => (step === "pick" ? itIsThisOne(again, x, 3, it3) : tap(again, x, step as "same" | "different")), say());
    eq(shown(r, again), "3:DINNER=Eating out(METRO) 1:RENT=Rent() 2:PHONE=Phone() different 3", `${order}: the dinner is unticked, as it is the entry`);
    await bring(b, bill, r);
    eq(`${balance(b)}|${found(planOn(b, bill))}`, "6400|new 0, same 0, pairs 0, payments 0, left out 4", "it counts once and is remembered, the others come in");
  }
  {
    const [b, again] = await many();
    const it3 = again.same.find((m) => m.also.length > 0)!.also[0]!;
    const picked = tap(again, itIsThisOne(again, say(), 3, it3), "different");
    eq(answeredPlan(again, flip(again, picked, 3))!.transactions.length, 4, "ticked again: all four rows come in");
    eq(shown(flip(again, flip(again, picked, 3), 3), again), shown(picked, again), "and unticked again");
    const rent = flip(again, picked, 1);
    eq(`${shown(rent, again)}|${answeredPlan(again, rent)!.transactions.map((t) => t.note).join()}`, "3:DINNER=Eating out(METRO) 1:RENT=Rent() 2:PHONE=Phone() different 3,1|PHONE,METRO", "the rent unticked as well: it isn't added either");
    const kept = flip(again, tap(again, say(), "same"), 1);
    eq(shown(tap(again, tap(again, kept, "different"), "same"), again), shown(kept, again), "unticked under \"the same\": still so after a tap on the other answer and back");
    eq(shown(tap(again, flip(again, tap(again, itIsThisOne(again, say(), 3, it3), "same"), 3), "different"), again), "3:DINNER=Eating out(METRO) 1:RENT=Rent() 2:PHONE=Phone() different ", "a pick that was unticked again is no entry under \"different\"");
    const other = flip(again, tap(again, kept, "different"), 1);
    eq(shown(tap(again, other, "same"), again), "3:METRO=Eating out(DINNER) 1:RENT=Rent() 2:PHONE=Phone() same ", "unticked under \"the same\", then said to be the entry under \"different\": it is the same under both");
    // The rent and the phone left out in the list of rows first: a pick is no answer for them.
    const alone = (answer: "different" | null): ReviewState => itIsThisOne(again, say({ leaveOut: new Set([1, 2]), same: { answer, except: NONE } }), 3, it3);
    eq(`${shown(alone(null), again)}|${shown(alone("different"), again)}`, "3:DINNER=Eating out(METRO) null |3:DINNER=Eating out(METRO) different 3", "the answer stays open, or as it was");
    eq(shown({ ...alone("different"), leaveOut: NONE }, again), "3:DINNER=Eating out(METRO) 1:RENT=Rent() 2:PHONE=Phone() different 3", "ticked again in the list: still different payments");
    const last = { ...picked, leaveOut: new Set([1, 2]) };
    eq(`${shown(last, again)}|${answeredPlan(again, last)!.transactions.map((t) => t.note).join()}`, "3:DINNER=Eating out(METRO) different 3|METRO", "the last row left still shows what was said of it");
    await bring(b, bill, rent);
    eq(balance(b), 7400, "10,000 - 1,000 - 300 - 500 - 300 - 500");
  }
  eq(shown(itIsThisOne(asks, say({ same: { answer: "same", except: new Set([2, 3]) } }), 3, other), asks), "3:DINNER=Eating out(METRO) 1:RENT=Rent() 2:PHONE=Phone() same 2", "unticked before: ticked with it, the others as they were");

  // Two typed of 500 and three rows: one row can't be both.
  const pair = await start();
  await pair.saveTransaction(typed("second", "2026-11-15", 500, { note: "Shoes" }));
  const three = planOn(pair, file("14/11/2026,A,-500", "15/11/2026,B,-500", "16/11/2026,C,-500"));
  const c = three.same[0]!.also[0]!;
  const both = itIsThisOne(three, itIsThisOne(three, say(), 1, c), 2, three.same[1]!.row);
  eq(shown(both, three), "1:C=Eating out(A) 2:B=Shoes() same ", "said of each of them: that is the answer");
  eq(`${shown(say(), three)}|${shown(itIsThisOne(three, say(), 1, c), three)}`, "1:A=Eating out(C) 2:B=Shoes(C) null |1:C=Eating out(A) 2:B=Shoes() null ", "a row picked for one entry isn't offered for the other");
  // A row that is money moved to an account of your own: that question is about it already.
  const moves = await newStore([account("Bank"), account("Other")]);
  await moves.saveTransaction(typed("mine", "2026-11-14", 500, { note: "Eating out" }));
  await moves.saveTransaction(typed("in", "2026-11-16", 500, { type: "income", accountId: "Other" }));
  eq(`${asked(moves, nov)}|${planOn(moves, nov).pairs.map((x) => x.row.note).join()}`, "METRO: -|DINNER", "a row of another question isn't offered here");
  const card = await newStore([account("Card", "creditcard")]);
  await card.saveTransaction(typed("back", "2026-11-14", 500, { type: "income", accountId: "Card", note: "Refund" }));
  const paid = planOn(card, file("14/11/2026,REFUND,500", "16/11/2026,PAYMENT,500"), { defaultAccountId: "Card" });
  eq(`${paid.same.map((m) => `${m.row.note}: ${m.also.length}`).join()}|${paid.payments.map((t) => t.note).join()}`, "REFUND: 0|PAYMENT", "nor one that is asked about as a payment of the card");

  const fresh = await start();
  const four = ["18/11/2026,after,-500", "10/11/2026,before,-500"];
  eq(asked(fresh, file("14/11/2026,on,-500", ...four)), "on: before,after", "four days before and four days after can be it");
  eq(asked(fresh, file("14/11/2026,on,-500", "19/11/2026,x,-500", "9/11/2026,x,-500")), "on: -", "five days can't");
  eq(asked(fresh, file("14/11/2026,on,-500", "15/11/2026,x,-499.99", "15/11/2026,x,500")), "on: -", "nor another amount, or money in");
  eq(asked(fresh, file("14/11/2026,on,-500", "17/11/2026,far,-500", "15/11/2026,near,-500", "14/11/2026,too,-500")), "on: too,near,far", "the nearest day first");
  await fresh.saveTransaction(typed("other", "2026-11-16", 500, { note: "Shoes" }));
  eq(asked(fresh, nov), "METRO: - DINNER: -", "a row that looks like an entry of its own isn't named for another one");
  const known = await start({ importedAs: ["imptxn:Bank:2026-11-14|x#0"] });
  eq(asked(known, nov), "METRO: -", "an entry that stands for a file's row: only a row of that very day could be it");
}

section("[same] the same file with a column read differently, or a category changed by the bank (BUG-14, BUG-102)");
{
  const store = await newStore([account("Bank", "bank", { openingBalance: 100000 })]);
  await bring(store, JAN, say());
  const bare = planOn(store, JAN, {}, { note: undefined });
  eq(found(bare), "new 2, same 2, pairs 0, payments 0, left out 0", "without the description column every row is asked about");
  await bring(store, JAN, say({ same: all("same") }), {}, { note: undefined });
  eq(`${balance(store)}|${found(planOn(store, JAN, {}, { note: undefined }))}|${found(planOn(store, JAN))}`, "74500|new 0, same 0, pairs 0, payments 0, left out 2|new 0, same 0, pairs 0, payments 0, left out 2", "told once, both ways of reading it are known from then on");
}

section("[here] rows here for reporting only can be made to count (BUG-90)");
{
  const store = await newStore([account("Bank", "bank", { openingBalance: 100000 })]);
  await bring(store, JAN, say({ count: "no" }));
  eq(balance(store), 100000, "for reporting only: the balance stays");
  const plan = planOn(store, JAN);
  eq(answeredPlan(plan, NO_ANSWERS)!.changes!.length, 0, "the file again: nothing changes by itself, and nothing has to be answered");
  const res = await bring(store, JAN, { ...NO_ANSWERS, makeCount: true });
  eq(`${res.changed}|${balance(store)}`, "2|74500", "made to count: 100,000 - 25,000 - 500");
  await store.undoImportBatch(res.batch!.id);
  eq(balance(store), 100000, "undo makes them reporting only again");
  // A transfer for reporting only has two accounts: it isn't offered with one account's rows.
  const two = await newStore([account("Bank"), account("Other")]);
  await two.saveTransaction(typed("t", "2026-01-11", 25000, { type: "transfer", transferToAccountId: "Other", excludeFromBalance: true, personId: "shared" }));
  await bring(two, JAN, say({ count: "no", same: all("same") }));
  eq(reportingOnly(planOn(two, JAN)).map((t) => t.note).join(), "Shop", "the shop can be made to count, the transfer can't");
}

section("[here] a second purchase just like the first can be brought in anyway (BUG-51)");
{
  const store = await newStore([account("Bank")]);
  await bring(store, JAN, say());
  const plan = planOn(store, JAN);
  eq(plan.leftOut.map((l) => `${plan.rowOf.get(l.row.id)}:${l.stored?.note}`).join(), "1:NEFT RENT,2:Shop", "the rows left out are listed with what stands for them");
  await bring(store, JAN, say({ bring: new Set([2]) }));
  eq(`${store.getState().transactions.map((t) => t.note).sort().join()}|${balance(store)}`, "NEFT RENT,Shop,Shop|-26000", "the shop is there twice, the rent once");
  eq(found(planOn(store, JAN)), "new 0, same 0, pairs 0, payments 0, left out 2", "and the file adds nothing by itself after that");
}

section("[here] a row deleted by hand stays deleted unless asked for, an undone import can come back (BUG-70)");
{
  const store = await newStore([account("Bank")]);
  const res = await bring(store, JAN, say());
  await store.deleteTransaction(store.getState().transactions.find((t) => t.note === "Shop")!.id);
  const plan = planOn(store, JAN);
  eq(`${found(plan)}|${plan.leftOut.filter((l) => !l.stored).map((l) => l.row.note)}`, "new 0, same 0, pairs 0, payments 0, left out 2|Shop", "the deleted shop is left out, and said so");
  await bring(store, JAN, say({ bring: new Set([2]) }));
  eq(balance(store), -25500, "ticked: it is back, once");
  await store.undoImportBatch(res.batch!.id);
  ok(planOn(store, JAN).leftOut.every((l) => l.stored) , "nothing an undo took out counts as deleted by hand");
  const list = [{ collection: "transactions", id: "a", at: "2026-01-01T00:00:00.000Z" }, { collection: "transactions", id: "b", at: "2026-01-02T00:00:00.000Z" }, { collection: "accounts", id: "c", at: "2026-01-02T00:00:00.000Z" }];
  eq([...deletedByHand(list, "transactions")].join(), "a", "one alone is by hand, one deleted with its account isn't");
}

section("[here] a row deleted by hand stays deleted in another folder and from a backup (BUG-70)");
{
  // -25,000 rent and -500 shop. The shop was deleted by hand: -25,000 stays, whatever comes between.
  const store = await newStore([account("Bank")]);
  await bring(store, JAN, say());
  await store.deleteTransaction(store.getState().transactions.find((t) => t.note === "Shop")!.id);
  const backup = JSON.parse(JSON.stringify(await store.exportDocument())) as Awaited<ReturnType<Store["exportDocument"]>>;
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const res = await bring(store, JAN + "13/01/2026,Tea,-20\n", say());
  eq(balance(store), -25020, "connected to a folder: the next file adds only what is new, 20");
  await store.undoImportBatch(res.batch!.id);
  await store.pointSyncAt({ folder: { id: "F2", name: "Elsewhere" } });
  await bring(store, JAN + "13/01/2026,Tea,-20\n", say());
  eq(balance(store), -25020, "an import that was undone comes in again after a move, the shop doesn't");
  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await fresh.saveSettings({ displayCurrency: "INR" });
  await fresh.applyDocument(backup, { dirty: true, recordRemoved: true });
  await bring(fresh, JAN, say());
  eq(balance(fresh), -25000, "restored on a new device");
  const plan = planOn(fresh, JAN);
  eq(plan.leftOut.filter((l) => !l.stored).map((l) => l.row.note).join(), "Shop", "and the review lists it");
  const back = await bring(fresh, JAN, say({ bring: new Set([2]) }));
  eq(balance(fresh), -25500, "ticked: it is back");
  await fresh.undoImportBatch(back.batch!.id);
  await bring(fresh, JAN, say());
  eq(balance(fresh), -25500, "and that undone: it can come in again");
}

section("[here] an import undone, made again in another folder and undone there at once: other devices can still have it (BUG-70)");
{
  // What an import that never left the device wrote is on no list when it is undone (BUG-100). The first folder has these rows.
  const store = await newStore([account("Bank")]);
  const undo = async (id: string): Promise<string> => {
    await store.undoImportBatch(id);
    return (store.getState().settings.deletions ?? []).filter((d) => d.collection === "transactions").map((d) => d.at === store.getState().settings.deletions![0]!.at).join();
  };
  const first = await bring(store, JAN, say());
  await store.exportForPublish();
  eq(await undo(first.batch!.id), "true,true", "undone after it was sent: both rows are on the list");
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const again = await bring(store, JAN, say());
  eq(balance(store), -25500, "(it comes in again without a question)");
  eq(await undo(again.batch!.id), "true,true", "undone before anything was sent there: listed all the same");
  const other = await bring(store, "Date,Note,Amount\n20/01/2026,Tea,-20\n", say());
  eq(await undo(other.batch!.id), "true,true", "a file that no device ever had: nothing is added to the list");

  // The first folder's list had no room left for them.
  const full = await newStore([account("Bank")]);
  const one = await bring(full, JAN, say());
  await full.exportForPublish();
  await full.undoImportBatch(one.batch!.id);
  const later = Array.from({ length: DELETION_CAP }, (_, i) => ({ collection: "transactions", id: `old${i}`, at: new Date(Date.now() + 60_000 + i).toISOString() }));
  await full.applyDocument(await full.exportDocument(), { dirty: true, learnDeletions: later });
  await full.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  const two = await bring(full, JAN, say());
  await full.undoImportBatch(two.batch!.id);
  eq(full.getState().settings.deletions!.filter((d) => d.collection === "transactions").length, 2, "nor may it be left out when the list before the move was cut");
}

section("[here] a typed entry matched to a row and then deleted by hand: the row stays out too (BUG-70)");
{
  const store = await newStore([account("Bank")]);
  await store.saveTransaction(typed("mine", "2026-01-05", 500, { note: "Groceries" }));
  const csv = "Date,Note,Amount\n05/01/2026,SHOP UPI 12,-500\n";
  await bring(store, csv, say({ same: all("same") }));
  const rows = store.getState().transactions[0]!.importedAs!;
  await store.deleteTransaction("mine");
  const [one] = store.getState().settings.deletions!;
  eq(`${rows.length}|${one!.id}|${one!.rows?.join() === rows.join()}`, "1|mine|true", "the deletion says which row the entry stood for");
  eq(`${found(planOn(store, csv))}`, "new 0, same 0, pairs 0, payments 0, left out 1", "so the next import of the file leaves it out, and lists it");
  await bring(store, csv, say({ bring: new Set([1]) }));
  eq(`${store.getState().transactions.map((t) => t.id).join()}`, rows[0]!, "ticked: it is back, as a row of the file");
  // Two devices' lists as one, and what an entry deleted with others says.
  const at = "2026-02-01T00:00:00.000Z";
  eq(combineDeletions([[{ collection: "transactions", id: "a", at, rows: ["r", 5] }], [{ collection: "transactions", id: "b", at: "x", rows: ["q"] }]]).map((d) => `${d.id}:${d.rows}`).join(), "a:r", "kept when lists are joined, without what isn't a row");
  const [full, bare] = [{ collection: "transactions", id: "a", at, rows: ["r"] }, { collection: "transactions", id: "a", at }];
  eq([combineDeletions([[full], [bare]]), combineDeletions([[bare], [full]])].map((l) => l.map((d) => d.rows).join()).join("|"), "r|r", "and when a copy of version 1.1.0 dropped them from one of the lists");
}

section("[made] the same file on two devices makes the same records (BUG-86)");
{
  const csv = "Date,Note,Amount,Bank,Who,Cat,Sub\n01/02/2026,a,-10,New Bank,Ravi,Travel,Flights\n02/02/2026,b,-20,New Bank,Ravi,Travel,\n";
  const map = { account: "Bank", person: "Who", category: "Cat", subcategory: "Sub" };
  const over = { accountMap: { "New Bank": NEW_ENTITY }, personMap: { Ravi: NEW_ENTITY }, fileCurrency: "INR" };
  const [one, two] = [await newStore([account("Bank")]), await newStore([account("Bank")])];
  for (const s of [one, two]) await bring(s, csv, say(), over, map);
  const ids = (s: Store): string => [s.getState().accounts, s.getState().people, s.getState().categories, s.getState().transactions].flatMap((l) => l.map((x) => x.id)).sort().join("\n");
  eq(ids(one), ids(two), "the same ids on both");
  // Asha and Ravi, Bank and New Bank, Travel and Flights, two rows.
  eq(`${ids(one).split("\n").length}|${new Set(ids(one).split("\n")).size}`, "8|8", "and each record once");

  // Renamed since: the link from the file's name is remembered with the import (BUG-15).
  const made = one.getState().accounts.find((a) => a.name === "New Bank")!;
  await one.saveAccount({ ...made, name: "Salary account" });
  eq(JSON.stringify(one.getState().settings.importAliases?.["account:new bank"]), JSON.stringify({ id: made.id, name: "New Bank" }), "the file's name leads to the account that was made");
  eq(isMadeFrom(made.id, "acc", ["new bank", "INR", made.personId]), true, "and its id says which name it was made from");
  eq(found(planOn(one, csv, { ...over, accountMap: { "New Bank": made.id }, personMap: {} }, map)), "new 0, same 0, pairs 0, payments 0, left out 2", "so the file adds nothing");
  const another = planOn(one, csv, over, map);
  eq(another.newAccounts.map((a) => a.id === made.id).join(), "false", "creating one on purpose makes another account, not the renamed one again");
}

const BANK = "Date,Note,Amount\n05/02/2026,CC BILLPAY,-20000\n";
const CARD = "Date,Note,Amount\n10/01/2026,Restaurant,-20000\n06/02/2026,PAYMENT RECEIVED,20000\n";
const onCard = { defaultAccountId: "Card" };
const bankAndCard = (over: Partial<Account> = {}): Promise<Store> => newStore([account("Bank", "bank", { openingBalance: 100000 }), account("Card", "creditcard", over)]);
const after = (s: Store): string => `Bank ${balance(s)}, Card ${balance(s, "Card")}, ${reports(s)}, ${s.getState().transactions.length} entries`;

section("[transfers] a card bill in the bank's file and in the card's is one transfer (BUG-17)");
{
  const right = "Bank 80000, Card 0, out 20000, in 0, 2 entries";
  for (const [order, first, second] of [["bank first", BANK, CARD], ["card first", CARD, BANK]] as const) {
    const store = await bankAndCard();
    const ctx = (csv: string): Partial<TxnImportContext> => (csv === CARD ? onCard : {});
    await bring(store, first, say({ payments: { ...all("money"), from: "" } }), ctx(first));
    const plan = planOn(store, second, ctx(second));
    eq(`${plan.pairs.length}|${[...questions(plan, say())].join()}`, "1|count,pairs", `${order}: the second file's side is asked about`);
    const before = after(store);
    const res = await bring(store, second, say({ pairs: all("transfer") }), ctx(second));
    eq(after(store), right, `${order}: 100,000 - 20,000, the card at 0, spending 20,000 and no income`);
    eq([found(planOn(store, BANK)), found(planOn(store, CARD, onCard))].join("|"), "new 0, same 0, pairs 0, payments 0, left out 1|new 0, same 0, pairs 0, payments 0, left out 2", `${order}: both files again add nothing`);
    await store.undoImportBatch(res.batch!.id);
    eq(after(store), before, `${order}: undo puts back what the first import had`);
  }
  // Both sides in one file.
  const store = await bankAndCard();
  const csv = "Date,Note,Amount,Acc\n10/01/2026,Restaurant,-20000,Card\n05/02/2026,CC BILLPAY,-20000,Bank\n06/02/2026,PAYMENT RECEIVED,20000,Card\n";
  await bring(store, csv, say({ pairs: all("transfer") }), {}, { account: "Acc" });
  eq(after(store), right, "both in one file: one transfer");
  eq(found(planOn(store, csv, {}, { account: "Acc" })), "new 0, same 0, pairs 0, payments 0, left out 3", "and all three rows are known afterwards");
  // Two bills in one file: each pair by itself, by the number of its row.
  const bills = "Date,Note,Amount,Acc\n05/02/2026,BILL A,-300,Bank\n05/02/2026,GOT A,300,Card\n20/02/2026,BILL B,-400,Bank\n20/02/2026,GOT B,400,Card\n";
  const joined = async (over: Partial<ReviewState>): Promise<string> => {
    const s = await bankAndCard();
    const r = say({ payments: { ...all("money"), from: "" }, ...over });
    await bring(s, bills, r, {}, { account: "Acc" });
    return s.getState().transactions.map((t) => `${t.note} ${t.type === "transfer" ? "moved" : t.type}`).sort().join(", ");
  };
  eq(await joined({ pairs: all("transfer") }), "BILL A moved, BILL B moved", "both joined");
  eq(await joined({ pairs: { answer: "transfer", except: new Set([3]) } }), "BILL A moved, BILL B expense, GOT B income", "one unticked in the group: it stays two entries");
  eq(await joined({ pairs: all("transfer"), leaveOut: new Set([4]) }), "BILL A moved, BILL B expense", "the card's side of one left out: the bank's stays money out, not a transfer");
  // Kept apart, or not a pair at all.
  const apart = await bankAndCard();
  await bring(apart, csv, say({ pairs: all("separate") }), {}, { account: "Acc" });
  eq(after(apart), "Bank 80000, Card 0, out 40000, in 20000, 3 entries", "kept as two entries: spending and income, as the files say");
  eq(planOn(apart, "Date,Note,Amount\n20/02/2026,x,-20000\n").pairs.length, 0, "14 days apart is no pair");
  eq(planOn(apart, "Date,Note,Amount\n20/03/2026,x,-7\n21/03/2026,y,7\n").pairs.length, 0, "out and back in on one account is no pair");
  // 300 typed as paid from a third account, and a file with 300 out of the bank and 300 into the card.
  const third = await newStore([account("Bank"), account("Card", "creditcard"), account("Third")]);
  await third.saveTransaction(typed("t", "2026-02-05", 300, { accountId: "Third" }));
  const both = planOn(third, "Date,Note,Amount,Acc\n05/02/2026,OUT,-300,Bank\n05/02/2026,IN,300,Card\n", {}, { account: "Acc" });
  eq(both.pairs.map((p) => `${p.row.note}+${p.other.id === "t" ? "typed" : p.other.note}`).join(), "IN+typed", "a row is in one pair at most");
  // 100 rupees out and 100 dollars in are not one transfer.
  const usd = await newStore([account("Bank"), account("Dollars", "bank", { currency: "USD" })]);
  await usd.saveTransaction(typed("r", "2026-02-05", 100));
  eq(planOn(usd, "Date,Note,Amount\n05/02/2026,IN,100\n", { defaultAccountId: "Dollars", defaultCurrency: "USD" }).pairs.length, 0, "the same figure in another currency is no pair");
  // A transfer typed by hand, and the file of the account it went to.
  const moved = await newStore([account("Bank"), account("Dollars", "bank", { currency: "USD" })]);
  await moved.saveTransaction(typed("t", "2026-02-05", 800, { type: "transfer", transferToAccountId: "Dollars", transferToAmount: 10, personId: "shared" }));
  eq(planOn(moved, "Date,Note,Amount\n06/02/2026,IN,10\n", { defaultAccountId: "Dollars", defaultCurrency: "USD" }).same.map((m) => m.stored.id).join(), "t", "10 dollars arrived: that is the transfer");
}

section("[transfers] sides that don't both count can't be one transfer");
{
  const store = await bankAndCard();
  await bring(store, CARD, say({ count: "no", payments: { ...all("money"), from: "" } }), onCard);
  const plan = planOn(store, BANK);
  eq(`${questions(plan, say()).has("pairs")}|${questions(plan, say({ count: "no" })).has("pairs")}`, "false|true", "the card's side is for reporting only: asked only when the bank's is too");
  await bring(store, BANK, say({ count: "no", pairs: all("transfer") }));
  eq(after(store), "Bank 100000, Card 0, out 20000, in 0, 2 entries", "both for reporting only: no balance moves, and reports have the meal alone");
}

section("[transfers] an entry that is turned round isn't one side of a transfer any more");
{
  // Stored as 300 out of the bank; the file has that row as 300 in, and 300 into the card.
  const store = await bankAndCard();
  await bring(store, "Date,Note,Amount\n05/02/2026,BILL,-300\n", say());
  const plan = planOn(store, "Date,Note,Amount,Acc\n05/02/2026,BILL,300,Bank\n06/02/2026,GOT,300,Card\n", {}, { account: "Acc" });
  eq(`${plan.turnedRows.length}|${plan.pairs.length}`, "1|1", "the same entry is in both questions");
  eq((["leave", "add", "turn"] as const).map((turned) => questions(plan, say({ turned })).has("pairs")).join(), "true,true,false", "turned to money in, it can't have paid the card");
  const r = reviewedPlan(plan, say({ turned: "turn", pairs: all("transfer") }));
  eq(`${r.changes!.map((c) => c.fields.type).join()}|${r.transactions.length}`, "income|1", "it is turned, and the card's 300 stays an entry of its own");
}

section("[transfers] an entry that is made to count, and a row that doesn't, or the reverse");
{
  // The bill is here for reporting only. The next file has it again, and the card's side of it.
  const store = await bankAndCard();
  await bring(store, BANK, say({ count: "no" }));
  const plan = planOn(store, "Date,Note,Amount,Acc\n05/02/2026,CC BILLPAY,-20000,Bank\n06/02/2026,PAYMENT RECEIVED,20000,Card\n", {}, { account: "Acc" });
  eq(found(plan), "new 1, same 0, pairs 1, payments 0, left out 1", "the bill is here already, and could be one transfer with the card's row");
  const can = (count: "yes" | "no", makeCount: boolean): number => joinable(plan, say({ count, makeCount })).length;
  eq(`${can("yes", false)}${can("no", false)}${can("yes", true)}${can("no", true)}`, "0110", "only when both count or neither does, with what the tick says about the bill");
  const joined = reviewedPlan(plan, say({ makeCount: true, pairs: all("transfer") }));
  await store.applyTransactionImport(joined, { label: "both.csv" });
  eq(after(store), "Bank 80000, Card 20000, out 0, in 0, 1 entries", "both count: 20,000 moved from the bank to the card");
}

section("[same] one entry for reporting only that stands for two rows of the file");
{
  const store = await bankAndCard();
  const two = "Date,Note,Amount\n05/02/2026,RENT A,-100\n05/02/2026,RENT B,-100\n";
  const ids = planOn(store, two).transactions.map((t) => t.id);
  await store.saveTransaction(typed("rent", "2026-02-05", 100, { excludeFromBalance: true, importedAs: ids }));
  const plan = planOn(store, two);
  eq(`${found(plan)}|${reportingOnly(plan).map((t) => t.id).join()}`, "new 0, same 0, pairs 0, payments 0, left out 2|rent", "one entry to make count, not two");
  await store.applyTransactionImport(reviewedPlan(plan, say({ makeCount: true })), { label: "two.csv" });
  eq(balance(store), 99900, "100 out, once");
}

section("[transfers] undone after a person's change: no link to an owner or category that is gone");
{
  const store = await bankAndCard();
  await store.saveCategory({ id: "bills", name: "Bills" });
  await store.savePerson({ id: "p2", name: "Ravi" });
  await store.saveTransaction(typed("t", "2026-02-05", 20000, { categoryId: "bills", personId: "p2", sharedWith: ["p1", "p2"] }));
  const res = await bring(store, CARD, say({ pairs: all("transfer") }), onCard);
  eq(store.getState().transactions.find((t) => t.id === "t")!.type, "transfer", "the typed bill and the card's row are one transfer");
  await store.deleteCategory("bills");
  await store.deletePerson("p2");
  await store.undoImportBatch(res.batch!.id);
  const t = store.getState().transactions.find((x) => x.id === "t")!;
  eq(`${t.type}|${t.categoryId}|${t.personId}|${t.sharedWith?.join()}`, "expense|undefined|shared|p1", "money out again, without the category and person that were deleted since");
}

section("[payments] only the card's file: the payment can come from an account you choose");
{
  const store = await bankAndCard();
  const plan = planOn(store, CARD, onCard);
  eq(`${plan.payments.map((t) => t.note)}|${answeredPlan(plan, say())}|${answeredPlan(plan, say({ payments: { ...all("from"), from: "" } }))}`, "PAYMENT RECEIVED|null|null", "asked, and an account has to be chosen");
  await bring(store, CARD, say({ payments: { ...all("from"), from: "Bank" } }), onCard);
  eq(after(store), "Bank 80000, Card 0, out 20000, in 0, 2 entries", "a transfer from the bank");
  eq(found(planOn(store, BANK)), "new 1, same 1, pairs 0, payments 0, left out 0", "the bank's own file then finds it");
  await bring(store, BANK, say({ same: all("same") }));
  eq(`${after(store)}|${found(planOn(store, BANK))}`, "Bank 80000, Card 0, out 20000, in 0, 2 entries|new 0, same 0, pairs 0, payments 0, left out 1", "and it is still one payment, known from both sides");
  const note = (n: string, type: "income" | "expense" = "income"): boolean => cardPayments([typed("x", "2026-01-01", 5, { type, accountId: "Card", note: n })], [account("Card", "creditcard")]).length > 0;
  eq(["PAYMENT - THANK YOU", "Autopay", "NEFT CR 123", "Refund of payment", "Cashback", "AMAZON"].map((n) => note(n)).join(), "true,true,true,false,false,false", "what reads like a payment, and what like a refund");
  eq(`${note("PAYMENT", "expense")}|${cardPayments([typed("x", "2026-01-01", 5, { type: "income", note: "PAYMENT" })], [account("Bank")]).length}`, "false|0", "only money into a card or loan");
  // Two payments, one of them not from there.
  const twice = "Date,Note,Amount\n06/02/2026,PAYMENT A,300\n07/02/2026,PAYMENT B,400\n";
  const some = await bankAndCard();
  eq(`${questions(planOn(some, twice, onCard), say({ leaveOut: new Set([1, 2]) })).has("payments")}|${questions(planOn(some, twice, onCard), say({ leaveOut: new Set([1]) })).has("payments")}`, "false|true", "with both rows unticked there is nothing to ask");
  await bring(some, twice, say({ payments: { answer: "from", except: new Set([2]), from: "Bank" } }), onCard);
  eq(some.getState().transactions.map((t) => `${t.note} ${t.type}`).sort().join(), "PAYMENT A transfer,PAYMENT B income", "one unticked in the group: it stays money in");
  // Nothing new to write but an account, which only the changed entry needs (and its owner).
  const fresh = await bankAndCard();
  await fresh.saveTransaction(typed("bill", "2026-02-05", 300, { note: "Card bill" }));
  const before = JSON.stringify([fresh.getState().accounts, fresh.getState().people, after(fresh)]);
  const csv = "Date,Note,Amount,Acc,Who\n06/02/2026,GOT IT,300,New card,Ravi\n";
  const res = await bring(fresh, csv, say({ pairs: all("transfer") }), { accountMap: { "New card": NEW_ENTITY }, personMap: { Ravi: NEW_ENTITY }, fileCurrency: "INR" }, { account: "Acc", person: "Who" });
  const { transactions, accounts, people } = fresh.getState();
  const made = accounts.find((a) => a.id === transactions[0]!.transferToAccountId);
  eq(`${transactions.length}|${transactions[0]!.type}|${made?.name}|${people.find((p) => p.id === made?.personId)?.name}|${made ? balance(fresh, made.id) : "none"}`, "1|transfer|New card|Ravi|300", "the typed bill goes to an account the file named: the account and its owner are made");
  // Two typed bills, each paid to an account the file names. One is deleted while the review is open:
  // its account would have nothing in it.
  const late = await bankAndCard();
  await late.saveTransaction(typed("bill", "2026-02-05", 300, { note: "Card bill" }));
  await late.saveTransaction(typed("two", "2026-02-05", 400, { note: "Other bill" }));
  const both = `${csv}06/02/2026,GOT IT,400,Second card,Meera\n`;
  const maps = { accountMap: { "New card": NEW_ENTITY, "Second card": NEW_ENTITY }, personMap: { Ravi: NEW_ENTITY, Meera: NEW_ENTITY }, fileCurrency: "INR" };
  const open = answeredPlan(planOn(late, both, maps, { account: "Acc", person: "Who" }), say({ pairs: all("transfer") }))!;
  await late.deleteTransaction("bill");
  await late.applyTransactionImport(open);
  eq([late.getState().accounts, late.getState().people].map((l) => l.map((x) => x.name).sort().join()).join("|"), "Bank,Card,Second card|Asha,Meera", "then no account and no person is made for that one");
  await fresh.undoImportBatch(res.batch!.id);
  eq(JSON.stringify([fresh.getState().accounts, fresh.getState().people, after(fresh)]), before, "undo takes the account and its owner out again");
}

section("[auto-pay] a card that pays itself is paid once, in either order (BUG-93)");
{
  // 20,000 on 10 January: statement of the 20th, paid by the app on 5 February.
  const auto = { autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } };
  const right = "Bank 80000, Card 0, out 20000, in 0, 2 entries";
  const store = await bankAndCard(auto);
  const card = planOn(store, CARD, onCard);
  eq(found(card), "new 2, same 0, pairs 0, payments 1, left out 0", "the card's file: its payment row is asked about");
  await bring(store, CARD, say({ payments: { ...all("leave"), from: "" } }), onCard);
  eq(after(store), right, "left out: the app's own payment is the only one");
  eq(found(planOn(store, BANK)), "new 1, same 1, pairs 0, payments 0, left out 0", "the bank's file finds the app's payment");
  await bring(store, BANK, say({ same: all("same") }));
  eq(`${after(store)}|${found(planOn(store, BANK))}`, `${right}|new 0, same 0, pairs 0, payments 0, left out 1`, "still one payment, and the bank's row is known");

  const other = await bankAndCard(auto);
  await bring(other, BANK, say());
  const plan = planOn(other, CARD, onCard);
  const leave = say({ payments: { ...all("leave"), from: "" } });
  const twice = covered(other, plan, leave);
  eq(`${[...twice.keys()].map((t) => t.note)}|${answeredPlan(plan, leave, twice)}`, "CC BILLPAY|null", "the bank first: its payment is the one auto-pay now adds, so it is asked about");
  const res = await bring(other, CARD, { ...leave, covered: "out" }, onCard);
  eq(`${res.removed}|${after(other)}`, `1|${right}`, "taken out: the balances are right");
  // Two card files and the bank's, in every order. January's 1,000 is paid on 5 February, February's 500
  // on 5 March, by the bank: 98,500 left, and nothing owed.
  {
    const [janCard, febCard, theBank] = ["10/01/2026,Shoes,-1000", "10/02/2026,Fuel,-500", "05/02/2026,CARD BILL,-1000\n05/03/2026,CARD BILL,-500"].map((l) => `Date,Note,Amount\n${l}\n`) as [string, string, string];
    for (const order of ["jfb", "jbf", "fjb", "fbj", "bjf", "bfj"]) {
      const one = await bankAndCard(auto);
      for (const f of order) await bring(one, { j: janCard, f: febCard, b: theBank }[f]!, say({ same: all("same"), payments: { ...all("leave"), from: "" }, covered: "out" }), f === "b" ? {} : onCard);
      const paidOn = one.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.date} ${t.amount}`).sort().join(", ");
      eq(`${after(one)}|${paidOn}`, "Bank 98500, Card 0, out 1500, in 0, 4 entries|2026-02-05 1000, 2026-03-05 500", `${[...order].map((f) => ({ j: "January", f: "February", b: "the bank" })[f]).join(", ")}: each month is paid once, on its day`);
    }
  }

  const kept = await bankAndCard(auto);
  await bring(kept, BANK, say());
  await bring(kept, CARD, { ...leave, covered: "keep" }, onCard);
  eq(balance(kept), 60000, "kept: the bank pays twice, as asked");
  eq(covered(kept, planOn(kept, "Date,Note,Amount\n01/03/2026,x,-5\n", onCard), say()).size, 0, "and the next file for the card doesn't ask about that payment again");
  // Auto-pay was switched on in March: the payment of 6 February isn't one the app records.
  const march = await bankAndCard({ autopay: { ...auto.autopay, since: "2026-03-01" } });
  await bring(march, BANK, say());
  eq(found(planOn(march, CARD, onCard)), "new 2, same 0, pairs 1, payments 0, left out 0", "a payment from before auto-pay is paired with the bank's row");
  eq(covered(other, planOn(other, "Date,Note,Amount\n01/03/2026,x,-5\n"), say()).size, 0, "a file with nothing to do with the card asks nothing");
  // The bank's file has the payment twice over: as a new row, and next to one here for reporting only.
  const both = await bankAndCard(auto);
  const csv = "Date,Note,Amount,Acc\n10/01/2026,Restaurant,-20000,Card\n05/02/2026,CC BILLPAY,-20000,Bank\n";
  const one = planOn(both, csv, {}, { account: "Acc" });
  eq([...covered(both, one, say()).keys()].map((t) => t.note).join(), "CC BILLPAY", "the purchase and its payment in one file: the payment is asked about");
  await bring(both, csv, say({ covered: "out" }), {}, { account: "Acc" });
  eq(after(both), right, "taken out: it isn't written, and auto-pay's payment is the only one");
  eq(found(planOn(both, csv, {}, { account: "Acc" })), "new 0, same 0, pairs 0, payments 0, left out 2", "and it is known the next time");
  // An entry changed in another tab while the review was open stays, so no payment stands for its row.
  const open = await bankAndCard(auto);
  await bring(open, BANK, say());
  const openPlan = planOn(open, CARD, onCard);
  const ready = answeredPlan(openPlan, { ...leave, covered: "out" }, covered(open, openPlan, leave))!;
  const bill = open.getState().transactions.find((t) => t.note === "CC BILLPAY")!;
  await open.saveTransaction({ ...bill, amount: 19000 });
  const wrote = await open.applyTransactionImport(ready, { label: "card.csv" });
  await open.reconcileAutopay(TODAY);
  eq(`${wrote.removed}|${wrote.dropped.length}|${open.getState().transactions.filter((t) => t.importedAs).length}`, "0|1|0", "it wasn't taken out, and the payment doesn't say it is that row");
  // A payment that is matched in the card's file, and moved to a typed bill's amount by the same file: undo
  // takes both rows back. (700 owed. The file has 300 more, bought before, and 700 received.)
  const odd = await bankAndCard(auto);
  await bring(odd, "Date,Note,Amount\n10/01/2026,Shoes,-700\n", say(), onCard);
  await bring(odd, "Date,Note,Amount\n05/02/2026,CARD BILL,-1000\n", say());
  const twoRows = await bring(odd, "Date,Note,Amount\n11/01/2026,Hat,-300\n05/02/2026,PAYMENT RECEIVED,700\n", say({ same: all("same"), covered: "out" }), onCard);
  const marks = (store: Store): string => store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.amount} ${(t.importedAs ?? []).map((id) => id.split(":")[1]).join()}`).join();
  eq(`${balance(odd)}|${marks(odd)}`, "99000|1000 Card,Bank", "one payment of 1,000 for both rows");
  eq(twoRows.batch!.changedTransactions?.map((c) => `${c.id.split(":")[0]} ${(c.to.importedAs as string[]).length}`).join(), "autopay 2", "written down as one change");
  await odd.undoImportBatch(twoRows.batch!.id);
  await odd.reconcileAutopay(TODAY);
  eq(`${balance(odd)}|${marks(odd)}`, "98300|700 ", "undone: 700 and the bank's 1,000, as before");
  const past = await bankAndCard(auto);
  await bring(past, BANK, say({ count: "no" }));
  eq(covered(past, planOn(past, CARD, onCard), leave).size, 0, "one for reporting only moves no money, so nothing is paid twice");
  // A payment due after today isn't recorded yet, so nothing can be there twice.
  const soon = await bankAndCard(auto);
  await soon.saveTransaction(typed("next", "2027-01-05", 700, { note: "Card bill" }));
  eq(covered(soon, planOn(soon, "Date,Note,Amount\n10/12/2026,Shoes,-700\n", onCard), say()).size, 0, "the payment of 5 January is still to come");
  // An entry this import would change as well is taken out as it was stored, once.
  const changed = await bankAndCard(auto);
  await changed.saveTransaction(typed("mine", "2026-02-05", 20000, { note: "Card bill" }));
  const mixed = `${csv.replace("CC BILLPAY", "BILLPAY 7")}`;
  const mixedPlan = planOn(changed, mixed, {}, { account: "Acc" });
  const r = say({ same: all("same"), covered: "out" });
  const written = reviewedPlan(mixedPlan, r, covered(changed, mixedPlan, r));
  eq(`${written.changes!.length}|${written.remove!.map((t) => `${t.id}:${t.importedAs}`)}`, "0|mine:undefined", "not changed and removed at once, and undo gets the entry as it was");
}

section("[auto-pay] every payment it will record is found, also when one was entered as a transfer (BUG-93)");
{
  // 1,000 in January, 1,500 in February and 1,800 in March, each paid on the 5th two weeks after the
  // statement of the 20th: 4,300 in all. A transfer already here makes the next statement look smaller,
  // so those payments are found one after another.
  const auto = { autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } };
  const cardFile = "Date,Note,Amount\n10/01/2026,Shoes,-1000\n10/02/2026,Fuel,-1500\n10/03/2026,Trip,-1800\n";
  const bankFile = "Date,Note,Amount\n05/02/2026,CARD BILL,-1000\n05/03/2026,CARD BILL,-1500\n05/04/2026,CARD BILL,-1800\n";
  const paid = (id: string, date: string, amount: number, over: Partial<Transaction> = {}): Transaction => typed(id, date, amount, { type: "transfer", transferToAccountId: "Card", personId: "shared", ...over });
  const months = [["2026-02-05", 1000], ["2026-03-05", 1500], ["2026-04-05", 1800]] as const;
  const right = "Bank 95700, Card 0, out 4300, in 0, 6 entries";
  const out = say({ same: all("same"), payments: { ...all("leave"), from: "" }, covered: "out" });

  const three = await bankAndCard(auto);
  for (const [date, amount] of months) await three.saveTransaction(paid(`t${amount}`, date, amount));
  const plan = planOn(three, cardFile, onCard);
  eq([...covered(three, plan, out).keys()].map((t) => t.amount).join(), "1000,1500,1800", "three transfers entered by hand: all three are named");
  await bring(three, cardFile, out, onCard);
  eq(after(three), right, "taken out: each month is paid once");

  const one = await bankAndCard(auto);
  await one.saveTransaction(paid("t1000", "2026-02-05", 1000));
  await bring(one, bankFile, out);
  await bring(one, cardFile, out, onCard);
  eq(after(one), right, "one entered as a transfer, the others from the bank's file");

  // An old payment of 500 from another card bill: January's statement is 1,000, and only looks like 500
  // until that is out. The 500 of 6 March is something else.
  const other = await bankAndCard(auto);
  await other.saveTransaction(paid("t1000", "2026-02-05", 1000));
  await other.saveTransaction(typed("shop", "2026-03-06", 500));
  eq([...covered(other, planOn(other, cardFile, onCard), out).keys()].map((t) => t.id).join(), "t1000", "an entry of the amount a statement only seems to owe isn't taken for its payment");
  await other.saveTransaction(typed("gift", "2026-02-06", 1000));
  eq([...covered(other, planOn(other, cardFile, onCard), out).keys()].map((t) => t.id).join(), "t1000", "nor a second one of the same amount, once a payment has its entry");
}

section("[auto-pay] the review names a payment that the file ends, and the entry that is out for it (BUG-93)");
{
  // Three bills typed on the bank. June's card file makes auto-pay record the one of July, and the typed one is out.
  const store = await newStore([
    account("Bank", "bank", { openingBalance: 100000, openingBalanceDate: "2025-12-31" }),
    account("Card", "creditcard", { autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } }),
  ]);
  for (const [id, date, amount] of [["may", "2026-05-05", 1200], ["june", "2026-06-05", 100], ["july", "2026-07-05", 1000]] as const) await store.saveTransaction(typed(id, date, amount, { note: `Bill of ${id}` }));
  const card = { defaultAccountId: "Card" };
  await bring(store, "Date,Note,Amount\n10/06/2026,Shoes,-1000\n", say({ covered: "out" }), card);
  eq(balance(store), 97700, "100,000 less the three bills, one of them auto-pay's now");
  const named = async (csv: string, over: Partial<ReviewState> = {}): Promise<string> => {
    const plan = planOn(store, csv, card);
    const r = say({ covered: "out", ...over });
    const after = withPlan(store.getState(), reviewedPlan(plan, r, covered(store, plan, r)));
    return lessPaid(store.getState(), after, await store.listImportBatches(), TODAY).map(lessPaidText).join(" / ");
  };
  // May's file. Its payment of 1,200 as money in puts the card 1,100 ahead, so June's 1,000 is paid already.
  const may = "Date,Note,Amount\n05/05/2026,PAYMENT RECEIVED,1200\n12/05/2026,Hat,-100\n";
  const money = { payments: { ...all("money" as const), from: "" } };
  const out = `“Bill of july” (₹1,000 on ${formatDate("2026-07-05")}) was taken out earlier because auto-pay recorded it, and it stays out.`;
  eq(await named(may, money), `With this file auto-pay no longer records its payment of ₹1,000 on ${formatDate("2026-07-05")}. ${out}`, "the payment that ends, and the entry that was out for it");
  eq(await named(may, { payments: { ...all("leave" as const), from: "" } }), "", "nothing to say when the payment stays");
  // 1,000 - 400.
  eq(await named("Date,Note,Amount\n12/06/2026,Refund,400\n"), `With this file auto-pay's payment of ₹1,000 on ${formatDate("2026-07-05")} becomes ₹600. ${out}`, "a payment that gets lower");
  eq(await named("Date,Note,Amount\n12/06/2026,Belt,-400\n"), "", "one that gets higher is not a payment that is missing");
  await bring(store, may, say(money), card);
  eq(balance(store), 98700, "what the review said: 1,000 more in the bank, with neither of the two there");
  eq(await named("Date,Note,Amount\n13/06/2026,Refund,50\n"), "", "it is said once, by the import that does it");
  // March's bill of 250 is out for auto-pay's payment. January's file, with 400 bought and 300 returned later, ends that.
  const older = await bankAndCard({ autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } });
  await older.saveTransaction(typed("march", "2026-04-05", 250, { note: "Bill of March" }));
  await bring(older, "Date,Note,Amount\n10/03/2026,Shoes,-250\n", say({ covered: "out" }), card);
  const plan = reviewedPlan(planOn(older, "Date,Note,Amount\n10/01/2026,Hat,-400\n22/02/2026,Hat returned,300\n", card), say());
  eq(lessPaid(older.getState(), withPlan(older.getState(), plan), await older.listImportBatches(), TODAY, hintsOf(older.getState(), plan)).map(lessPaidText).join(), `With this file auto-pay no longer records its payment of ₹250 on ${formatDate("2026-04-05")}. “Bill of March” (₹250 on ${formatDate("2026-04-05")}) was taken out earlier because auto-pay recorded it, and it stays out.`, "also when an older statement's payment is why");
}

section("[auto-pay] a payment that is in the bank's file and in the card's: both are named (BUG-93)");
{
  // 1,000 on 10 June: the statement of the 20th, paid on 5 July. The bank's file has it on the 6th, the card's on
  // the 5th. 100,000 - 9,000 - 1,000 = 90,000, with a text that is known as a payment and with one that isn't.
  const auto = { autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } };
  const bankFile = "Date,Note,Amount\n01/07/2026,RENT,-9000\n06/07/2026,CARD BILL,-1000\n";
  const cardFile = (note: string, more = ""): string => `Date,Note,Amount\n10/06/2026,SHOES,-1000\n05/07/2026,${note},1000\n${more}`;
  const out = (over: Partial<ReviewState> = {}): ReviewState => say({ same: all("same"), covered: "out", ...over });
  const from = out({ payments: { ...all("from"), from: "Bank" } });
  const named = (store: Store, csv: string, r: ReviewState): string => [...covered(store, planOn(store, csv, onCard), r).keys()].map((t) => `${t.date.slice(5)} ${t.note ?? t.id}`).sort().join(", ");
  for (const [note, r, how] of [["AUTO DEBIT RECD", out(), "not known as a payment"], ["PAYMENT RECEIVED", out({ payments: { ...all("money"), from: "" } }), "as money in"], ["PAYMENT RECEIVED", from, "from the bank"]] as const) {
    const store = await bankAndCard(auto);
    await bring(store, bankFile, out());
    eq(named(store, cardFile(note), r), `07-05 ${note}, 07-06 CARD BILL`, `${how}: the card's row and the bank's`);
    await bring(store, cardFile(note), r, onCard);
    eq(after(store), "Bank 90000, Card 0, out 10000, in 0, 3 entries", `${how}: paid once`);
  }

  // What is something else isn't named, however near: it would be taken out. The bank also sent 1,000 to the
  // second card on 5 July, and the card's file has a second 1,000 on the 7th.
  const two = await bankAndCard(auto);
  await two.saveAccount(account("Second card", "creditcard"));
  await two.saveTransaction(typed("sent", "2026-07-05", 1000, { type: "transfer", transferToAccountId: "Second card", personId: "shared" }));
  eq(named(two, cardFile("PAYMENT RECEIVED", "07/07/2026,PAYMENT RECEIVED,1000\n"), from), "07-05 PAYMENT RECEIVED", "not the money sent elsewhere, nor the second row");
  // A transfer from the bank to the card is both sides, so the refund of the 7th isn't the payment.
  const typedOne = await bankAndCard(auto);
  await typedOne.saveTransaction(typed("paid", "2026-07-06", 1000, { type: "transfer", transferToAccountId: "Card", personId: "shared" }));
  await typedOne.saveTransaction(typed("refund", "2026-07-07", 1000, { type: "income", accountId: "Card" }));
  eq(named(typedOne, "Date,Note,Amount\n10/06/2026,SHOES,-1000\n", out()), "07-06 paid", "an entry that has the bank and the card");
  await typedOne.saveTransaction(typed("refund", "2026-07-05", 1000, { type: "income", accountId: "Card" }));
  eq(named(typedOne, "Date,Note,Amount\n10/06/2026,SHOES,-1000\n", out()), "07-05 refund", "nor is the transfer named beside a nearer entry on the card: it would be the card's side twice");
  // Paid two days after the statement: 1,000 bought, 500 paid on the 19th, so 500 is owed on the 20th and paid on
  // the 22nd. The 500 of the 19th is in that already, and is another payment.
  const quick = await bankAndCard({ autopay: { ...auto.autopay, dueDay: 22, dueNextMonth: false } });
  await quick.saveTransaction(typed("early", "2026-06-19", 500, { type: "transfer", transferToAccountId: "Card", personId: "shared" }));
  eq(named(quick, "Date,Note,Amount\n10/06/2026,SHOES,-1000\n", out()), "", "a payment that the statement counted already");

  // Three years of transfers typed by hand, 1,000 to 1,035, each for the purchase of the 10th before it.
  const years = await bankAndCard({ autopay: { ...auto.autopay, since: "2023-01-01" } });
  const month = (n: number, day: string): string => `${2023 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}-${day}`;
  for (let n = 0; n < 36; n++) await years.saveTransaction(typed(`p${n}`, month(n + 1, "05"), 1000 + n, { type: "transfer", transferToAccountId: "Card", personId: "shared" }));
  const file = `Date,Note,Amount\n${Array.from({ length: 36 }, (_, n) => `${month(n, "10").split("-").reverse().join("/")},SHOP,-${1000 + n}`).join("\n")}\n`;
  const list = [...covered(years, planOn(years, file, onCard), out())];
  eq(`${list.length}|${list.every(([t, payment]) => payment === `autopay:Card:${month(Number(t.id.slice(1)), "20")}`)}`, "36|true", "each one for the statement that it paid");
}

section("[auto-pay] an older statement's file, and an entry that looks like its payment: asked, each answer with its own figures (BUG-93)");
{
  // March's 650 are paid on 5 April by auto-pay, then January's file comes with 400. All figures by hand from 100,000.
  const auto = { autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } };
  const janFile = "Date,Note,Amount\n10/01/2026,Hat,-400\n";
  const toCard = { type: "transfer", transferToAccountId: "Card", personId: "shared" } as const;
  const start = async (march: number, ...rows: Transaction[]): Promise<Store> => {
    const store = await bankAndCard(auto);
    for (const t of rows) await store.saveTransaction(t);
    await bring(store, `Date,Note,Amount\n10/03/2026,Shoes,-${march}\n`, say(), onCard);
    return store;
  };
  const paid = (store: Store): string => store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.date.slice(5)} ${t.amount}`).sort().join(", ");
  const now = (store: Store): string => `${balance(store)} ${balance(store, "Card")}: ${paid(store)}`;
  const asked = (store: Store, csv: string, over = onCard as Partial<TxnImportContext>): string => {
    const plan = planOn(store, csv, over);
    const names = covered(store, plan, say());
    return `${[...questions(plan, say(), names)].sort().join()}: ${[...names.keys()].map((t) => t.id.replace(/^imptxn:.*/, "the row")).sort().join()}: ${names.size > 0 ? olderAnswers(names).join() : ""}`;
  };
  /** Each answer on a store of its own: what is there then, that the review showed it, and that undo takes it back. */
  const each = async (make: () => Promise<Store>, csv: string, over: Partial<TxnImportContext>, want: Partial<Record<"out" | "entry" | "both", string>>): Promise<void> => {
    for (const [older, figures] of Object.entries(want) as ["out" | "entry" | "both", string][]) {
      const store = await make();
      const was = now(store);
      const r = say({ older });
      const plan = planOn(store, csv, over);
      const ready = answeredPlan(plan, r, covered(store, plan, r))!;
      const moves = importEffect(store.getState(), withPlan(store.getState(), ready), TODAY, hintsOf(store.getState(), ready)).moves;
      const shown = ["Bank", "Card"].map((id) => moves.find((m) => m.account.id === id)?.after ?? balance(store, id)).join(" ");
      const { batch } = await bring(store, csv, r, over);
      eq(`${now(store)}|${shown}`, `${figures}|${figures.split(":")[0]}`, `${older}: as worked out by hand, and as the review showed`);
      eq(asked(store, "Date,Note,Amount\n10/09/2026,Bag,-90\n").split(":")[0], "count", `${older}: a later file doesn't ask about January again`);
      await store.undoImportBatch(batch!.id);
      await store.reconcileAutopay(TODAY);
      eq(now(store), was, `${older}, undone: as before the import`);
    }
  };

  // 400 came in on the card on 3 February. January's payment, or something returned? March's 650 less that: 250.
  const got = (): Promise<Store> => start(650, typed("got", "2026-02-03", 400, { type: "income", accountId: "Card" }));
  eq(now(await got()), "99750 0: 04-05 250", "(before January's file)");
  eq(asked(await got(), janFile), "count,older: got: out,entry,both", "an entry of the bill's amount: three answers");
  await each(got, janFile, onCard, {
    out: "98950 0: 02-05 400, 04-05 650", // the bank paid both bills, 400 + 650
    entry: "99350 0: 04-05 650", // someone else paid January's 400
    both: "99350 0: 02-05 400, 04-05 250", // January's 400, and March's 650 less the 400 returned
  });
  // The file also has 500 of March's shoes returned, so each answer has its own balance. March's bill is 400 + 650 less
  // the 500, less what paid January's 400, and less the 400 that came in if that stays and is other money.
  await each(got, `${janFile}15/03/2026,Shoes returned,500\n`, onCard, { out: "99450 0: 02-05 400, 04-05 150", entry: "99850 0: 04-05 150", both: "99600 250: 02-05 400" });
  // Sent from a dollar account, 5 dollars that came in as 400: that is the bill's amount.
  const dollars = async (): Promise<Store> => {
    const s = await start(650);
    await s.saveAccount(account("Dollars", "bank", { currency: "USD" }));
    await s.saveTransaction(typed("usd", "2026-02-03", 5, { ...toCard, accountId: "Dollars", currency: "USD", transferToAmount: 400 }));
    await s.reconcileAutopay(TODAY);
    return s;
  };
  eq(asked(await dollars(), janFile), "count,older: usd: out,entry,both", "what came in counts, not what was sent");
  // What the later statements then owe, and so which entry is a second one of their payment, depends on the answer.
  const names = (store: Store, csv: string, r: ReviewState): string => [...covered(store, planOn(store, csv, onCard), r)].map(([t, payment]) => `${t.id} ${payment.slice(-5)}`).sort().join();
  const withBill = await start(650, typed("got", "2026-02-03", 400, { type: "income", accountId: "Card" }), typed("bill", "2026-04-05", 650));
  eq((["out", "entry", "both"] as const).map((older) => names(withBill, janFile, say({ older }))).join(" | "), "bill 03-20,got 01-20 | bill 03-20,got 01-20 | got 01-20", "March's bill is 650, and 250 when the 400 are other money");
  // The same as two transfers, 150 from the bank and 250 from the bank: 400 in all. None is the payment by itself.
  const two = (): Promise<Store> => start(650, typed("a", "2026-02-01", 150, toCard), typed("b", "2026-02-10", 250, toCard));
  eq(asked(await two(), janFile), "count,older: a,b: entry,both", "transfers that come to the bill: auto-pay's can't take their place");
  await each(two, janFile, onCard, { entry: "98950 0: 04-05 650", both: "98950 0: 02-05 400, 04-05 250" });
  // An answer that isn't offered here, given for another set of ticks, is none.
  const store = await two();
  const plan = planOn(store, janFile, onCard);
  const stale = say({ older: "out" });
  eq(`${answeredPlan(plan, stale, covered(store, plan, stale))}|${reviewedPlan(plan, stale, covered(store, plan, stale)).remove?.length ?? 0}`, "null|0", "an answer that isn't offered leaves the question open and takes nothing out");
  // One of them alone is not the bill, nor is other money: nothing to ask.
  eq(asked(await start(650, typed("a", "2026-02-01", 150, toCard)), janFile), "count: : ", "150 of the 400: not asked");
  eq(asked(await start(650, typed("got", "2026-02-03", 500, { type: "income", accountId: "Card" })), janFile), "count: : ", "500 that came in: not asked");
  // January's 400 were typed after March's 250 were paid, with 250 that came in: February's statement pays the 150
  // left. The bank's file now has 400 on 5 February. As January's payment it leaves nothing for the two after it:
  // 400 + 250 = 250 + 400. As something else it goes out beside them.
  const typedLate = async (): Promise<Store> => {
    const s = await start(250);
    await s.saveTransaction(typed("back", "2026-02-05", 250, { type: "income", accountId: "Card" }));
    await s.saveTransaction(typed("hat", "2026-01-10", 400, { accountId: "Card" }));
    await s.reconcileAutopay(TODAY);
    return s;
  };
  const bankRow = "Date,Note,Amount\n05/02/2026,CARD BILL,-400\n";
  eq(now(await typedLate()), "99600 0: 03-05 150, 04-05 250", "(before the bank's file)");
  eq(asked(await typedLate(), bankRow, {}), "count,older: the row: out,entry", "the bank's row for a bill that is here: both can't be");
  await each(typedLate, bankRow, {}, { out: "99600 0: 02-05 400", entry: "99200 0: 03-05 150, 04-05 250" });
  // A purchase that was here for reporting only counts from this file on, so the file brings January's statement:
  // 400 paid, and March's 250 less the 300 returned leave nothing to pay.
  const record = await start(250);
  await bring(record, janFile, say({ count: "no" }), onCard);
  eq(now(record), "99750 0: 04-05 250", "(for reporting only: no payment for it)");
  await bring(record, `${janFile}22/02/2026,Hat returned,300\n`, say({ makeCount: true }), onCard);
  eq(now(record), "99600 50: 02-05 400", "an entry that counts from now on is one that the file brings");
  // The same two were typed after March's payment, which then took all: 400 + 250 - 300. The card's file has January's
  // payment, and the answer is that auto-pay records it, so it does: 400, and March owes nothing.
  const noPayment = await start(250);
  await noPayment.saveTransaction(typed("hat", "2026-01-10", 400, { accountId: "Card" }));
  await noPayment.saveTransaction(typed("back", "2026-02-22", 300, { type: "income", accountId: "Card" }));
  await noPayment.reconcileAutopay(TODAY);
  eq(now(noPayment), "99650 0: 04-05 350", "(before that file)");
  // It also has 90 bought in September. The card is 50 ahead by then, so 40 are paid on 5 October.
  const withRow = (day: string, amount: number): string => `Date,Note,Amount\n${day}/02/2026,PAYMENT RECEIVED,${amount}\n10/09/2026,Bag,-90\n`;
  const leave = say({ payments: { ...all("leave"), from: "" } });
  const shown = (csv: string, r = leave): string => {
    const plan = answeredPlan(planOn(noPayment, csv, onCard), r)!;
    const s = afterAutopay(withPlan(noPayment.getState(), plan), TODAY, hintsOf(noPayment.getState(), plan));
    return s.transactions.filter((t) => t.id.startsWith("autopay:")).map((t) => `${t.date.slice(5)} ${t.amount}`).sort().join(", ");
  };
  const without = "04-05 350, 10-05 90";
  eq(shown(withRow("09", 400), { ...leave, count: "no" }), "04-05 350", "nor one of a file that counts for reporting only");
  eq(shown(withRow("10", 400)), without, "a payment five days from the due date is not January's");
  eq(shown(withRow("09", 390)), without, "nor one of another amount");
  const first = planOn(noPayment, withRow("09", 400), onCard);
  eq(shown(withRow("09", 400), { ...leave, leaveOut: new Set([first.rowOf.get(first.payments[0]!.id)!]) }), without, "nor a row that is unticked");
  eq(shown(withRow("09", 400)), "02-05 400, 10-05 40", "four days from it, for that amount: it is");
  await bring(noPayment, withRow("09", 400), leave, onCard);
  eq(now(noPayment), "99560 0: 02-05 400, 10-05 40", "left out for auto-pay's payment: auto-pay makes it");

  // Statements of the 1st, paid on the 10th of the month after, so a transfer of 9 March can be the payment of two. The
  // card had 300 back in January. Bills: 450 - 300 = 150 on 1 February, 100 on 1 March, 800 - 200 = 600 on 1 April.
  const slow = async (): Promise<Store> => {
    const s = await bankAndCard({ autopay: { ...auto.autopay, statementDay: 1, dueDay: 10 } });
    await s.saveTransaction(typed("back", "2026-01-05", 300, { type: "income", accountId: "Card" }));
    await s.saveTransaction(typed("sent", "2026-03-09", 200, toCard));
    await bring(s, "Date,Note,Amount\n14/03/2026,Desk,-800\n", say(), onCard);
    await bring(s, "Date,Note,Amount\n25/02/2026,Pen,-100\n", say(), onCard);
    return s;
  };
  // 100,000 - 200 sent - 400: the card was 200 ahead on 1 March, so April's bill was 800 + 100 - 300 - 200.
  eq(now(await slow()), "99400 0: 05-10 400", "(before January's file)");
  const chair = "Date,Note,Amount\n06/01/2026,Chair,-450\n";
  const slowBill = await slow();
  await slowBill.saveTransaction(typed("bill", "2026-04-10", 250));
  eq(names(slowBill, chair, say()), "bill 03-01,sent 02-01", "before an answer: the transfers stay, so the second bill is 250");
  // One entry of the first bill's 150 on 9 March, after the second statement. As the payment itself it leaves that one
  // with 150 to pay. With auto-pay's payment in its place there is nothing.
  const single = await bankAndCard({ autopay: { ...auto.autopay, statementDay: 1, dueDay: 10 } });
  await single.saveTransaction(typed("x", "2026-03-09", 150, { type: "income", accountId: "Card" }));
  await bring(single, "Date,Note,Amount\n14/03/2026,Desk,-800\n", say(), onCard);
  await single.saveTransaction(typed("bill", "2026-04-10", 150));
  eq((["out", "entry"] as const).map((older) => names(single, chair.replace("450", "150"), say({ older }))).join(" | "), "x 02-01 | bill 03-01,x 02-01", "the second bill, as each answer leaves it");
  // Two entries of 150 after the first bill of 150, on 5 February and 9 March, which is the day before it was due. The
  // one near the due date is asked about, and it isn't asked about for the second bill as well.
  const twin = async (): Promise<Store> => {
    const s = await bankAndCard({ autopay: { ...auto.autopay, statementDay: 1, dueDay: 10 } });
    for (const [id, date] of [["y", "2026-02-05"], ["x", "2026-03-09"]] as const) await s.saveTransaction(typed(id, date, 150, { type: "income", accountId: "Card" }));
    await bring(s, "Date,Note,Amount\n14/03/2026,Desk,-800\n", say(), onCard);
    await s.saveTransaction(typed("bill", "2026-05-10", 800));
    return s;
  };
  // Both bills are 150, and x and y paid them. April's is 800.
  const bills = "Date,Note,Amount\n06/01/2026,Chair,-150\n25/02/2026,Pen,-150\n";
  eq(names(await twin(), bills, say({ older: "entry" })), "bill 04-01,x 02-01", "each entry for one bill");
  // 150, then 300 less the 150 of y, and 800. x is out for the first, so it doesn't pay the second.
  eq(names(await twin(), bills.replace("Pen,-150", "Pen,-300"), say({ older: "out" })), "bill 04-01,x 02-01", "an entry that is out pays nothing else");
  await each(slow, chair, onCard, {
    both: "98950 0: 03-10 150, 04-10 100, 05-10 600", // it was asked about for the first bill, so it isn't the second one's
    entry: "98950 0: 04-10 250, 05-10 600", // the first bill's 150 were paid with it, so March's still has 250 on it
  });
}

section("[correction] rows a balance correction stood for don't count twice (BUG-89)");
{
  const store = await newStore([account("Bank", "bank", { openingBalance: 100000, openingBalanceDate: "2026-01-01" })]);
  await store.saveTransaction(typed("fix", "2026-01-31", 25500, { type: "correction", lowersBalance: true }));
  eq(balance(store), 74500, "corrected to what the bank said");
  const plan = planOn(store, JAN);
  eq(plan.corrections.map((t) => t.id).join(), "fix", "the review names the correction");
  eq(["yes", "correct", "no"].map((count) => figuresOf(withPlan(store.getState(), reviewedPlan(plan, say({ count: count as "yes" }))), TODAY).balances.get("Bank")).join(), "49000,74500,74500", "counted with it 49,000, in its place 74,500, for reporting only 74,500");
  const res = await bring(store, JAN, say({ count: "correct" }));
  eq(`${balance(store)}|${res.removed}|${store.getState().transactions.map((t) => t.note).sort().join()}`, "74500|1|NEFT RENT,Shop", "the rows are there and the correction is not");
  eq(planOn(store, "Date,Note,Amount\n01/03/2026,x,-5\n").corrections.length, 0, "rows from after a correction have nothing to do with it");
}

section("[write] an entry changed while the review was open isn't changed over the hand's work");
{
  const store = await newStore([account("Bank")]);
  await store.saveTransaction(typed("mine", "2026-01-10", 25000, { note: "Rent" }));
  const ready = answeredPlan(planOn(store, JAN), say({ same: all("same") }))!;
  await store.saveTransaction(typed("mine", "2026-01-10", 26000, { note: "Rent" }));
  const res = await store.applyTransactionImport(ready);
  eq(`${res.transactions}|${res.changed}|${res.dropped.length}`, "1|0|1", "the shop is written, and the rent that no longer matches is named");
  eq(planOn(store, JAN).transactions.map((t) => t.note).join(), "NEFT RENT", "the next import offers that row again");
}
{
  // The bill entered by hand is to go for auto-pay's payment, and auto-pay is switched off meanwhile.
  const store = await bankAndCard({ autopay: { fromAccountId: "Bank", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-01-01" } });
  await store.saveTransaction(typed("bill", "2026-02-05", 1000));
  const plan = planOn(store, "Date,Note,Amount\n10/01/2026,Shoes,-1000\n", onCard);
  const r = say({ covered: "out" });
  const ready = answeredPlan(plan, r, covered(store, plan, r))!;
  eq(ready.remove?.map((t) => t.id).join(), "bill", "(the bill is to be taken out)");
  await store.saveAccount(account("Card", "creditcard"));
  const said = await store.applyTransactionImport(ready).then(() => "written", (e: Error) => e.message);
  ok(said.startsWith("a card's auto-pay was changed while this import was open"), "refused, as nothing would pay the card then");
  eq(store.getState().transactions.map((t) => t.id).join(), "bill", "and nothing is written");
}

section("[doubles] entries a past import put in twice are listed, and one goes at a time");
{
  const list = (rows: Transaction[], accounts = [account("Bank"), account("Card", "creditcard")]): string =>
    doubledTransactions(rows, accounts).map((d) => `${d.first.id}+${d.second.id}`).join(" ") || "none";
  const row = (key: string, date: string, amount: number, note: string, at: string, over: Partial<Transaction> = {}): Transaction =>
    typed(`imptxn:Bank:${key}#0`, date, amount, { note, updatedAt: at, ...over });
  const [jan, feb] = ["2026-01-31T10:00:00.000Z", "2026-02-28T10:00:00.000Z"];
  const rent = row("a", "2026-01-11", 100, "NEFT RENT", jan);
  eq(list([rent, typed("mine", "2026-01-08", 100)]), `mine+${rent.id}`, "typed three days before the bank's row: the typed one is named first");
  eq(list([rent, typed("mine", "2026-01-06", 100)]), "none", "five days: another payment");
  eq(list([typed("x", "2026-01-08", 100), typed("y", "2026-01-08", 100)]), "none", "two typed by hand are the person's own business");
  eq(list([rent, row("b", "2026-01-11", 100, "Neft-Rent / HDFC", feb)]), `${rent.id}+imptxn:Bank:b#0`, "read twice with more in the note");
  eq(list([rent, row("b", "2026-01-11", 100, "", feb)]), `${rent.id}+imptxn:Bank:b#0`, "read again without the note");
  eq(list([rent, row("b", "2026-01-11", 100, "Shop", feb)]), "none", "another note: another payment");
  eq(list([rent, row("b", "2026-01-12", 100, "NEFT RENT", feb)]), "none", "another day in the file: another payment");
  eq(list([rent, row("b", "2026-01-11", 100, "NEFT RENT 2", jan)]), "none", "two rows of one import");
  eq(list([rent, { ...rent, id: "imptxn:Bank:a#1", updatedAt: feb }]), "none", "the second of two equal rows of a file");
  eq(list([rent, typed("mine", "2026-01-11", 100), typed("later", "2026-01-13", 100)]), `mine+${rent.id}`, "the closest one, once");
  eq(list([rent, typed("mine", "2026-01-11", 100, { importedAs: [rent.id.replace("#0", "#1")] })]), "none", "it stands for a row like it already");
  eq(list([row("p", "2026-01-11", 100, "BILLPAY", jan), typed("autopay:Card:2026-01-01", "2026-01-11", 100, { type: "transfer", transferToAccountId: "Card" })]), "autopay:Card:2026-01-01+imptxn:Bank:p#0", "the bank's row for a payment auto-pay recorded");

  // BUG-129. A card bill typed as a transfer and matched to the bank's row; the card's own row came from
  // another device. Seen from the card, the transfer is typed: a few days and any note will do.
  const bill = (over: Partial<Transaction> = {}): Transaction => typed("bill", "2026-01-10", 100, { type: "transfer", transferToAccountId: "Card", note: "card bill", updatedAt: feb, importedAs: ["imptxn:Bank:2026-01-10|p#0"], ...over });
  const paid = (date = "2026-01-12", over: Partial<Transaction> = {}): Transaction => typed("imptxn:Card:q#0", date, 100, { type: "income", accountId: "Card", note: "Payment received", updatedAt: jan, ...over });
  eq(list([bill(), paid()]), "bill+imptxn:Card:q#0", "the transfer first, as the one that isn't in the card's file");
  eq(list([paid(), bill()]), "bill+imptxn:Card:q#0", "whichever is stored first");
  eq(list([bill(), paid("2026-01-08")]), "bill+imptxn:Card:q#0", "and whichever has the earlier day");
  eq(list([bill(), paid("2026-01-15")]), "none", "five days: another payment");
  eq(list([bill(), paid(undefined, { updatedAt: feb })]), "none", "two rows of one import");
  eq(list([bill({ importedAs: ["imptxn:Bank:2026-01-10|p#0", "imptxn:Card:2026-01-10|r#0"] }), paid()]), "none", "matched to the card's file too, on another day: another payment");
  eq(list([bill({ importedAs: ["imptxn:Card:2026-01-12|r#0"] }), row("b", "2026-01-13", 100, "BILLPAY", jan)]), "bill+imptxn:Bank:b#0", "the same the other way round, for the bank's row");
  eq(list([bill(), row("b", "2026-01-11", 100, "BILLPAY", jan)]), "none", "on the bank's side both are rows of its file, on two days");

  const buy = (id: string, date: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id, holdingId: "h", type: "buy", date, units: 10, price: 12, createdAt: jan, ...over });
  const events = (rows: HoldingEvent[]): string => doubledEvents(rows).map((d) => `${d.first.id}+${d.second.id}`).join(" ") || "none";
  eq(events([buy("import:h:k#0", "2026-01-05", { price: undefined, amount: 120 }), buy("mine", "2026-01-06")]), "mine+import:h:k#0", "10 at 12 typed, 10 for 120 from the broker");
  eq(events([buy("import:h:k#0", "2026-01-05", { price: undefined, amount: 120 }), buy("m", "2026-01-06", { price: undefined, amount: 120, units: 9 })]), "none", "9 for 120 isn't 10 for 120");
  eq([buy("m", "2026-01-06", { type: "sell" }), buy("m", "2026-01-06", { units: 9 }), buy("m", "2026-01-06", { holdingId: "g" }), buy("m", "2026-01-06", { price: 13 })].map((e) => events([buy("import:h:k#0", "2026-01-05"), e])).join(), "none,none,none,none", "a sale, other units, another holding, another price: not the same");
  eq(events([buy("import:h:v#0", "2026-01-05", { type: "valuation" }), buy("m", "2026-01-05", { type: "valuation" })]), "none", "values are not trades");

  // Two devices: on one the row was imported, on the other it was answered to be the typed entry, and
  // the sync brought both together. Typed as 5 Jan and 99.50, so nothing but the row's id says it.
  const mine = typed("mine", "2026-01-05", 99.5, { importedAs: [rent.id] });
  eq(list([rent, mine]), `mine+${rent.id}`, "an entry that stands for a row, and the row itself: whatever its day and amount");
  eq(list([rent, typed("near", "2026-01-10", 100), mine]), `mine+${rent.id}`, "the sure pair goes before a likely one");
  eq(list([mine, typed("also", "2026-01-20", 100, { importedAs: ["x", rent.id] })]), "also+mine", "two entries that stand for one row");
  eq(events([buy("import:h:k#0", "2026-01-05"), buy("m", "2026-01-25", { units: 9, importedAs: ["import:h:k#0"] })]), "m+import:h:k#0", "the same for a trade");
  eq(sureDoubles([mine, typed("x", "2026-01-05", 99.5)]).length, 0, "an entry that stands for a row that isn't here is no double");
  // The Home screen says so, with what the second one does to the balance: 100 out.
  const twice = (rows: Transaction[]): string => balanceChecks([account("Bank"), account("Other")], rows, []).map((c) => `${c.accountId}:${c.kind}:${c.count}:${c.amount}`).join();
  eq(twice([rent, mine]), "Bank:file-rows:1:-100", "told on the Home screen, for the account it is on");
  eq(twice([rent, { ...mine, excludeFromBalance: true }]), "", "not when only one of the two moves the balance");
  eq(twice([{ ...rent, excludeFromBalance: true }, mine]), "", "whichever one that is");

  // One goes; the file then finds the other.
  const disk = createMemoryStorage(SCHEMA);
  const store = await newStore([account("Bank")], disk);
  await bring(store, JAN, say());
  await store.saveTransaction(typed("mine", "2026-01-10", 25000, { note: "Rent" }));
  const [d] = doubledTransactions(store.getState().transactions, store.getState().accounts);
  eq(`${d!.first.note}+${d!.second.note}|${balance(store)}`, "Rent+NEFT RENT|-50500", "the rent is there twice");
  await store.saveHolding({ id: "fd", name: "FD", assetClass: "fd", currency: "INR", personId: "p1" });
  await store.saveHoldingEvent({ id: "end", holdingId: "fd", type: "sell", date: "2026-01-10", amount: 1, closes: true, txnId: d!.second.id });
  const [entryAt, saleAt] = [d!.first.updatedAt, editTime(store.getState().holdingEvents[0] as unknown as Keyed)];
  await new Promise((r) => setTimeout(r, 3));
  eq(`${await store.dropDouble("transactions", d!.second.id, "mine")}|${balance(store)}|${store.getState().holdingEvents[0]!.txnId}`, "true|-25500|mine", "the file's one goes, and a deposit that named it names the one that stays");
  eq(`${store.getState().transactions.find((t) => t.id === "mine")!.updatedAt === entryAt}|${editTime(store.getState().holdingEvents[0] as unknown as Keyed) === saleAt}`, "true|true", "and neither is edited by that");
  eq((await createPortfolioStore(disk)).getState().holdingEvents[0]!.txnId, "mine", "and so it is on the disk");
  eq(found(planOn(store, JAN)), "new 0, same 0, pairs 0, payments 0, left out 2", "importing the file again brings nothing back");
  eq(`${await store.dropDouble("transactions", d!.second.id, "mine")}|${await store.dropDouble("transactions", "mine", "gone")}|${store.getState().transactions.length}`, "false|false|2", "one that is gone: nothing happens");
  await store.saveHoldingEvent({ id: "e1", holdingId: "fd", type: "buy", date: "2026-01-01", amount: 5 });
  await store.saveHoldingEvent({ id: "import:fd:k#0", holdingId: "fd", type: "buy", date: "2026-01-01", amount: 5 });
  const typedAt = store.getState().holdingEvents.find((e) => e.id === "e1")!.editedAt;
  await new Promise((r) => setTimeout(r, 3));
  await store.dropDouble("holdingEvents", "import:fd:k#0", "e1");
  eq(store.getState().holdingEvents.find((e) => e.id === "e1")!.editedAt, typedAt, "the one that stays isn't edited by that");
  eq(store.getState().holdingEvents.filter((e) => e.type === "buy").map((e) => `${e.id}:${e.importedAs}`).join(), "e1:import:fd:k#0", "the same for a trade");

  // Two marked as one row, and both are right: the mark goes, and the other rows it stands for stay.
  const marks = await newStore([account("Bank")]);
  await marks.saveTransaction(rent);
  await marks.saveTransaction({ ...mine, importedAs: ["other", rent.id] });
  await marks.saveHolding({ id: "h", name: "H", assetClass: "equity", currency: "INR", personId: "p1" });
  await marks.saveHoldingEvent(buy("import:h:k#0", "2026-01-05"));
  await marks.saveHoldingEvent(buy("m", "2026-01-25", { importedAs: ["import:h:k#0"] }));
  const sure = (): string => [sureDoubles(marks.getState().transactions), sureDoubles(marks.getState().holdingEvents)].map((l) => l.length).join();
  eq(sure(), "1,1", "one pair of entries, one of trades");
  const times = (): string => [...marks.getState().transactions.map((t) => t.updatedAt), ...marks.getState().holdingEvents.map((e) => e.editedAt)].join();
  const edited = times();
  await new Promise((r) => setTimeout(r, 3));
  await marks.keepDoubles("transactions", "mine", rent.id);
  await marks.keepDoubles("holdingEvents", "m", "import:h:k#0");
  eq(times(), edited, "that answer is no edit of them");
  eq(`${sure()}|${marks.getState().transactions.find((t) => t.id === "mine")!.importedAs}|${marks.getState().holdingEvents.find((e) => e.id === "m")!.importedAs}`, "0,0|other|undefined", "neither is said to be one any more, on this device or after a sync");
  eq(`${marks.getState().transactions.length}|${marks.getState().holdingEvents.length}`, "2|2", "and nothing is deleted");
  const saved = marks.getState().version;
  await marks.keepDoubles("transactions", "mine", rent.id);
  await marks.keepDoubles("transactions", "gone", rent.id);
  eq(marks.getState().version, saved, "said again, or of one that is gone: nothing is written");
  eq(marks.getState().transactions.find((t) => t.id === rent.id)!.importedAs?.join(), rent.id, "the row's own entry says that it is that row, for a device that still has the mark");
  // Two transfers, each joined to the other's row on its own device: one tap says it of both.
  const crossed = await newStore([account("Bank")]);
  await crossed.saveTransaction({ ...rent, importedAs: ["mine", "other"] });
  await crossed.saveTransaction({ ...mine, importedAs: [rent.id, "third"] });
  await crossed.keepDoubles("transactions", rent.id, "mine");
  eq(crossed.getState().transactions.map((t) => t.importedAs?.join()).join("|"), `other,${rent.id}|third,mine`, "each stands for itself, and for the other rows it had");
  eq(sureDoubles(crossed.getState().transactions).length, 0, "nothing is left to ask");
  // Neither is the row itself: two typed entries that each device matched to it.
  await marks.saveTransaction({ ...mine, id: "a", importedAs: ["imptxn:x#0"] });
  await marks.saveTransaction({ ...mine, id: "b", importedAs: ["imptxn:x#0"] });
  eq(sure(), "1,0", "two that both stand for one row are a pair");
  await marks.keepDoubles("transactions", "b", "a");
  eq(`${sure()}|${marks.getState().transactions.find((t) => t.id === "a")!.importedAs}`, "0,0|imptxn:x#0", "and can be told apart: one of them still stands for the row");
}

section("[doubles] a transfer and one side of it: only the side can go");
{
  // On one device the card bill was typed as a transfer and matched to both files; on the other both
  // rows were imported. After the sync 5,000 left the bank twice.
  const store = await newStore([account("Bank"), account("Card", "creditcard")]);
  const [out, inn] = [typed("imptxn:Bank:b#0", "2026-01-10", 5000), typed("imptxn:Card:c#0", "2026-01-10", 5000, { type: "income", accountId: "Card" })];
  const moved = typed("moved", "2026-01-09", 5000, { type: "transfer", transferToAccountId: "Card", personId: "shared", importedAs: [out.id, inn.id] });
  for (const t of [out, inn, moved]) await store.saveTransaction(t);
  const both = (): string => `${balance(store)} ${balance(store, "Card")}`;
  eq(both(), "-10000 10000", "counted twice in both accounts");
  eq(`${cantGo(moved, out)}|${cantGo(out, moved)}|${await store.dropDouble("transactions", "moved", out.id)}|${both()}`, "transfer|null|false|-10000 10000", "the transfer can't go for the bank's row: the card would keep 5,000 too much");
  eq(`${await store.dropDouble("transactions", out.id, "moved")}|${await store.dropDouble("transactions", inn.id, "moved")}|${both()}`, "true|true|-5000 5000", "the two rows go: 5,000 moved once");
  eq(store.getState().transactions.map((t) => `${t.id}=${t.importedAs?.join()}`).join(), "moved=imptxn:Bank:b#0,imptxn:Card:c#0", "and the transfer stands for both");
  eq([{ ...moved, id: "again" }, { ...moved, id: "again", accountId: "Other" }, { ...moved, id: "again", transferToAccountId: "Other" }].map((t) => String(cantGo(moved, t))).join(), "null,transfer,transfer", "one of two equal transfers can go, not one between other accounts");
  eq(cantGo(typed("autopay:Card:2026-01-01", "2026-01-11", 100, { type: "transfer", transferToAccountId: "Card" }), moved), "autopay", "auto-pay would record its own again");

  eq(rowsPassedOn(inn, { ...moved, importedAs: [out.id] }, [inn, moved]).join(), inn.id, "the row of the account it went to is its row as well");
  // What the one that stays stands for: rows of its own accounts, and none that is an entry itself.
  const [kept, other] = [typed("kept", "2026-01-10", 5000), typed("imptxn:Bank:z#0", "2026-01-10", 7)];
  const goes = { ...out, importedAs: ["imptxn:Card:q#0", other.id, "imptxn:Bank:y#0", "x"] };
  eq(rowsPassedOn(goes, kept, [goes, kept, other]).join(), "imptxn:Bank:b#0,imptxn:Bank:y#0", "not the card's row, nor one that is here as an entry");
  eq(rowsPassedOn({ ...goes, id: "imptxn:Card:m#0" }, { ...kept, importedAs: ["imptxn:Bank:y#0"] }, [goes, kept, other]).length, 0, "nor one it stands for already");
}

section("[doubles] a sync keeps the mark of a row whichever copy of the entry is kept");
{
  const X = "imptxn:Bank:x#0";
  const [early, late] = ["2026-02-01T00:00:00.000Z", "2026-02-02T00:00:00.000Z"];
  const typedHere = typed("t", "2026-01-10", 700, { updatedAt: early, importedAs: [X] }); // here: "it is that row"
  const there = (over: Partial<Transaction> = {}): Transaction => typed("t", "2026-01-10", 700, { updatedAt: late, ...over });
  const row = typed(X, "2026-01-10", 700, { updatedAt: early, note: "BIGMART" }); // there: imported
  const merge = (mine: Transaction[], theirs: Transaction[]): string => {
    const [l, r] = [{ transactions: mine as unknown as Keyed[] }, { transactions: theirs as unknown as Keyed[] }];
    const p = planMerge(l, r, { align: alignFor(l, r) });
    const rows = p.merged.transactions as unknown as Transaction[];
    const t = rows.find((x) => x.id === "t")!;
    return `${p.conflicts.map((c) => c.changedFields.filter((f) => f !== "updatedAt").join("+")).join()}|${t.categoryId ?? "-"} ${t.importedAs?.length ?? 0}|sure ${sureDoubles(rows).length}`;
  };
  eq(merge([typedHere], [there(), row]), "|- 1|sure 1", "nothing else differs: nothing is asked, and the two are found as one row");
  eq(merge([typedHere], [there({ categoryId: "food" }), row]), "categoryId|food 1|sure 1", "their later copy with a category is kept, with the mark");
  eq(merge([there({ categoryId: "food" }), row], [typedHere]), "categoryId|food 1|sure 1", "the same from the other device");
  eq(merge([typedHere], [there()]), "|- 1|sure 0", "the row isn't here as an entry: nothing is asked, and the next import of the file still knows it");
  eq(merge([typedHere], [there(), { ...row, importedAs: [X] }]), "|- 0|sure 0", "said to be two payments on the other device: not asked again");
  eq(merge([there(), { ...row, importedAs: [X] }], [typedHere]), "|- 0|sure 0", "the same from there");
  eq(merge([typedHere], [there({ accountId: "Card" }), row]).split("|").slice(1).join("|"), "- 0|sure 0", "moved to another account there: it isn't that row");
  eq(merge([typedHere, row], [there({ importedAs: [X] }), { ...row, importedAs: [X], updatedAt: late }]).split("|")[2], "sure 1", "the mark in both copies stays");
  const [a, b] = alignMarks([typedHere, row], [])({ ...typedHere, importedAs: ["w", X] }, { ...typedHere, importedAs: ["w"] });
  eq(`${a.importedAs}|${b.importedAs}`, `imptxn:Bank:x#0,w|imptxn:Bank:x#0,w`, "both copies the same, so there is nothing to choose between");
  const kept = alignMarks([{ ...typedHere, importedAs: ["w", X] }, row], [there({ importedAs: [X] }), { ...row, importedAs: [X] }])({ ...typedHere, importedAs: ["w", X] }, there({ importedAs: [X] }));
  eq(kept.map((t) => t.importedAs!.includes(X)).join(), "true,true", "a row that both copies stand for stays, also when they differ in another one");
  // Told the same on both devices, in another order.
  const order = (mine: string[], theirs: string[]): string => merge([{ ...typedHere, importedAs: mine }], [there({ importedAs: theirs })]);
  eq(`${order(["w", "v"], ["v", "w"])} ${order(["w", "v"], ["v"])}`, "|- 2|sure 0 |- 2|sure 0", "the same rows in another order aren't a difference, and neither is one row more");
  // Marks alone never make a conflict, also without `align`.
  eq(planMerge({ transactions: [typedHere] as unknown as Keyed[] }, { transactions: [there({ importedAs: ["w"] })] as unknown as Keyed[] }).conflicts.length, 0, "nor are they a choice of their own");
  eq(planMerge({ holdings: [{ id: "H", name: "Infosys", importSymbols: ["INFY"] } as Keyed] }, { holdings: [{ id: "H", name: "Infosys" }] }).conflicts.length, 0, "nor is a name that files use for a holding");
  // Here two entries were told apart, so only `u` stands for the row. There both still do.
  const u = typed("u", "2026-01-10", 700, { importedAs: [X] });
  eq(alignMarks([typedHere, u], [there(), u])(typedHere, there()).map((t) => t.importedAs?.join() ?? "-").join("|"), "-|-", "another entry stands for the row on both devices: this one doesn't");
  // The account was changed on one device, with a row of each account on the copies: each keeps its own.
  const places = alignFor({ transactions: [typedHere] as unknown as Keyed[] }, {})("transactions", { ...typedHere, importedAs: [X] } as unknown as Keyed, there({ accountId: "Card", importedAs: ["imptxn:Card:y#0"] }) as unknown as Keyed, () => false);
  eq(places.map((t) => (t as unknown as Transaction).importedAs!.join()).join("|"), `${X}|imptxn:Card:y#0`, "copies in two accounts: neither gets the other's row");
  // One device made a transfer of it: it is still the money of the bank's row, but it wasn't the card's.
  const Z = "imptxn:Card:2026-01-10|income|700|||THANK YOU#0";
  const moved = alignMarks([], [])({ ...typedHere, importedAs: [X, Z] }, there({ type: "transfer", transferToAccountId: "Card" }));
  eq(moved.map((t) => t.importedAs?.join() ?? "-").join("|"), `${[X, Z].sort().join()}|${[X, Z].sort().join()}`, "a transfer there: it gets both rows, one for each side of it");
  eq(alignMarks([], [])({ ...typedHere, importedAs: [X] }, there({ type: "transfer", accountId: "Cash", transferToAccountId: "Card" })).map((t) => t.importedAs?.join() ?? "-").join("|"), `${X}|-`, "a transfer between two others: it doesn't");
  // The amount was changed on one device: the other copy gets no row that is about other money.
  const only = (a: Transaction, b: Transaction): string => alignMarks([], [])(a, b).map((t) => `${t.amount} ${t.importedAs?.length ?? 0}`).join("|");
  const R = "imptxn:Bank:2026-01-10|expense|700|||SHOP#0";
  eq(only({ ...typedHere, importedAs: [R] }, there({ amount: 1700 })), "700 1|1700 0", "another amount there: the row stays with the copy that says what it says");
  eq(only({ ...typedHere, importedAs: [R] }, there({ currency: "USD" })), "700 1|700 0", "nor for another currency");
  eq(only({ ...typedHere, importedAs: [R] }, there({ type: "income" })), "700 1|700 0", "nor for money the other way");
  eq(only({ ...typedHere, amount: 1700, importedAs: [R] }, there()), "1700 1|700 1", "changed after the import, and the other copy says what the row says: both have it");
  eq(only({ ...typedHere, type: "transfer", transferToAccountId: "Card", transferToAmount: 8, importedAs: [Z] }, there({ type: "transfer", transferToAccountId: "Card", transferToAmount: 9 })), "700 1|700 0", "the other side of a transfer: by what arrived there");
  const trade = (units: number, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "e", holdingId: "H", type: "buy", date: "2026-01-05", units, price: 10, ...over });
  eq([trade(5), trade(6), trade(5, { price: 11 }), trade(5, { type: "sell" })].map((b) => alignMarks([], [])(trade(5, { importedAs: ["import:H:h:x#0"] }), b)[1].importedAs?.length ?? 0).join(), "1,0,0,0", "a trade: by its kind, units and price");
  // Edited on one device after the import, and only a note on the other one: that copy says what the row says.
  const [BUY, DIV] = ["import:H:h:2026-01-05|buy|5|10|50#0", "import:H:r:N1|2026-01-05|dividend|||50#0"];
  const div = (amount: number, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "e", holdingId: "H", type: "dividend", date: "2026-01-05", amount, ...over });
  const other = (edited: HoldingEvent, noted: HoldingEvent): number => alignMarks([], [])(edited, noted)[1].importedAs?.length ?? 0;
  eq([other(trade(6, { importedAs: [BUY] }), trade(5)), other(trade(6, { importedAs: [BUY] }), trade(4)), other(trade(6, { importedAs: [BUY] }), trade(5, { type: "sell" })), other(div(90, { importedAs: [DIV] }), div(50)), other(div(90, { importedAs: [DIV] }), div(40))].join(), "1,0,0,1,0", "so it stands for it: 5 at 10 and 50 are the row's, and not when it says something else");
  // The row is an entry too on one device and stands for another entry on that device only: still a pair to look at.
  const IN = "imptxn:Bank:2026-01-10|income|700|||PAY#0";
  eq(only({ ...typedHere, type: "income", importedAs: [IN] }, there({ type: "income", accountId: "Card" })), "700 1|700 0", "nor for the same money in another account");
  const twoOfIt = alignMarks([], [])({ ...row, importedAs: [X] }, { ...row, amount: 900 });
  eq(twoOfIt.map((t) => t.importedAs?.join()).join("|"), `${X}|${X}`, "but that a row is another payment is said of the entry, whatever its amount");
  eq(alignMarks([typedHere, u], [there()])(typedHere, there()).map((t) => t.importedAs?.join() ?? "-").join("|"), `${X}|${X}`, "another entry stands for it on one device only: both copies keep it, and the two are listed as one row");
  eq(alignMarks([], [])({ ...typedHere, importedAs: ["w", "v"] }, { ...typedHere, importedAs: ["v", "w"] }).map((x) => x.importedAs!.join()).join("|"), "v,w|v,w", "and both have one order from then on");
}

section("[doubles] a sync, and a card's payment that one device knows from the bank's file");
{
  const X = "imptxn:Bank:x#0";
  const pay = (over: Partial<Transaction> = {}): Transaction => typed("autopay:Card:2026-01-05", "2026-01-05", 1000, { type: "transfer", transferToAccountId: "Card", personId: "shared", updatedAt: "2026-01-06T00:00:00.000Z", ...over });
  const row = typed(X, "2026-01-05", 1000);
  const after = (mine: Transaction[], theirs: Transaction[]): string => {
    const align = alignFor({ transactions: mine as unknown as Keyed[] }, { transactions: theirs as unknown as Keyed[] });
    return align("transactions", mine[0] as unknown as Keyed, theirs[0] as unknown as Keyed).map((t) => `${(t as unknown as Transaction).amount} ${(t as unknown as Transaction).importedAs?.length ?? 0}`).join("|");
  };
  eq(after([pay({ importedAs: [X] })], [pay({ amount: 700 })]), "1000 1|1000 1", "the amount of the bank's file goes with its row, whichever copy is kept");
  eq(after([pay({ amount: 700 })], [pay({ importedAs: [X] })]), "1000 1|1000 1", "the same from the other device");
  eq(after([pay({ importedAs: [X] })], [pay({ amount: 700 }), row]), "1000 1|1000 1", "the row is an entry there: the payment still stands for it, or nothing would say that the two are one");
}

section("[doubles] a sync keeps a holding's names in files, and the earlier time an entry was recorded");
{
  const holding = { id: "H", name: "Infosys", personId: "p1", assetClass: "equity", currency: "INR" } as unknown as Keyed;
  const align = alignFor({}, {});
  const names = (x?: string[], y?: string[]): string => align("holdings", { ...holding, importSymbols: x } as Keyed, { ...holding, importSymbols: y } as Keyed).map((h) => (h as unknown as Holding).importSymbols?.join() ?? "-").join("|");
  eq([names(["INFY"], ["TCS", "INFY"]), names(undefined, ["INFY"]), names()].join(" "), "INFY,TCS|INFY,TCS INFY|INFY -|-", "both copies get the names of either");
  const e = (createdAt?: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "e", holdingId: "H", type: "buy", date: "2026-01-05", units: 1, amount: 10, createdAt, ...over });
  const times = (x: HoldingEvent, y: HoldingEvent): string => withFirstTime(x, y).map((v) => v.createdAt ?? "-").join();
  eq([times(e("1"), e("2")), times(e("2"), e("1")), times(e("1"), e()), times(e("1"), e("2", { amount: 11 }))].join(" "), "1,1 1,1 1,- 1,2", "the same entry: the earlier one; none on one copy, or another amount: as they are");
  // BUG-127. A value typed at "3" where the entry only came at "5": it is the value of the holding without it.
  const value = (createdAt: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "v", holdingId: "H", type: "valuation", date: "2026-01-06", amount: 9, createdAt, ...over });
  const withValues = (x: HoldingEvent[], y: HoldingEvent[]): string => `${withFirstTime(e("1"), e("5"), x, y).map((v) => v.createdAt).join()} ${withFirstTime(e("5"), e("1"), y, x).map((v) => v.createdAt).join()}`;
  eq(withValues([], [value("3")]), "5,5 5,5", "both get the later time, whichever device merges");
  eq(withValues([value("3")], []), "1,1 1,1", "typed where the entry already was: it is counted in it");
  eq(withValues([value("3")], [value("3")]), "5,5 5,5", "both have it, as it was synced before the entry came: still typed without it");
  eq(`${withValues([], [value("1")])} ${withValues([], [value("5")])}`, "1,1 1,1 1,1 1,1", "typed before the first, or after the second: the earlier time says the same");
  eq(withValues([], [value("0", { editedAt: "3" })]), "5,5 5,5", "a value corrected in between, by the time it was saved");
  eq(withValues([value("0")], [value("0", { editedAt: "3" })]), "5,5 5,5", "also when the other device has it as it was before");
  eq(withValues([value("0", { editedAt: "4" })], [value("0", { editedAt: "3" })]), "1,1 1,1", "not when it was corrected again there, where the entry already was");
  // Of one edit, and the app wrote one of the two again: that is no later save (BUG-174).
  const day = (n: number): string => `2026-01-0${n}T10:00:00.000Z`;
  const typed = value(day(1), { editedAt: day(4) });
  const again = (v: HoldingEvent): HoldingEvent[] => [v, keptAt(v as unknown as Keyed, day(8)) as unknown as HoldingEvent, writtenByApp(v as unknown as Keyed, day(8)) as unknown as HoldingEvent];
  const dated = (x: HoldingEvent, y: HoldingEvent): string => withFirstTime(e(day(2)), e(day(5)), [x], [y]).map((v) => v.createdAt!.slice(9, 10)).join("");
  eq(again(typed).flatMap((x) => again(typed).map((y) => dated(x, y))).join(), Array(9).fill("55").join(), "both have it, and a merge kept one of them, or the app wrote it again: still typed without it");
  eq(again({ ...typed, editedAt: day(6) }).flatMap((x) => again(typed).map((y) => dated(x, y))).join(), Array(9).fill("22").join(), "corrected again there: counted, also after that");
  const auto = { type: "valuation", note: "auto: live price" } as const;
  const price = { ...auto, price: 9 };
  const amountOnly = { units: undefined };
  const refreshed = (over: Partial<HoldingEvent>): string => withFirstTime(e("1", over), e("5", over), [], [value("3", price)]).map((v) => v.createdAt).join();
  eq(`${refreshed(amountOnly)} ${refreshed({})}`, "5,5 1,1", "a refresh's price too when the buy has no units, as no refresh can write a new one; with units it is priced with the others");
  eq(withValues([value("4", { id: "w" })], [value("3")]), "1,1 1,1", "the value typed last knew the entry: the older one doesn't matter");
  eq(withValues([value("2", { id: "w" })], [value("3")]), "5,5 5,5", "but it does when it is the last one");
  const alignValues = (mine: HoldingEvent[], theirs: HoldingEvent[]): string =>
    alignFor({ holdingEvents: mine as unknown as Keyed[] }, { holdingEvents: theirs as unknown as Keyed[] })("holdingEvents", mine[0] as unknown as Keyed, theirs[0] as unknown as Keyed).map((v) => (v as unknown as HoldingEvent).createdAt).join();
  eq([alignValues([e("1")], [e("5"), value("3")]), alignValues([e("5"), value("3")], [e("1")]), alignValues([e("1")], [e("5"), value("3", { holdingId: "other" })])].join(" "), "5,5 5,5 1,1", "in a merge, and only a value of the same holding");
  eq([alignValues([e("1", amountOnly)], [e("5", amountOnly), value("3", price)]), alignValues([e("1")], [e("5"), value("3", { type: "buy" })])].join(" "), "5,5 1,1", "a refresh's value as well, and not another trade");
  eq(`${times(e("1", auto), e("2", auto))} ${times(e("2", auto), e("1", auto))}`, "2,2 2,2", "a value that a refresh wrote again is about what was there the second time");
}

section("[layout] the columns of the last file like this are remembered on the device");
{
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const headers = ["Date", "Note", "Amount"];
  const key = layoutKey("bank", "Bank", headers);
  eq(recallLayout(key, headers), undefined, "nothing remembered yet");
  rememberLayout(key, { col: { date: "Date", amount: "Amount", note: "" }, dayFirst: false, over: "balance" });
  eq(JSON.stringify(recallLayout(key, headers)), '{"col":{"date":"Date","amount":"Amount","note":""},"dayFirst":false,"over":"balance"}', "read back as it was");
  eq([recallLayout(layoutKey("bank", "Card", headers), headers), recallLayout(layoutKey("broker", "Bank", headers), headers), recallLayout(key, ["Date"])].join(), ",,", "not for another account, another kind of import, or a file without its columns");
  // Which rows to leave out by their status: as said before, and a new word goes by what it says.
  const skipped = new Set(["Held", "Pending"]);
  const status = statusesToKeep(["Done", "Held", "Pending"], skipped, { col: {}, status: { Old: false, Held: true } });
  eq(JSON.stringify(status), '{"Old":false,"Held":false,"Done":true,"Pending":false}', "each status is kept with its answer, next to those of the files before");
  eq([...skippedStatuses(["Done", "Held", "Rejected", "Fresh", "Old"], { col: {}, status })].join(), "Held,Rejected,Old", "a rejected row stays out though no file had one before");
  eq([...skippedStatuses(["Rejected"], { col: {}, status: { Rejected: true } })].join() + [...skippedStatuses(["Done", "Rejected", "constructor"], null)].join(), "Rejected", "unless the person ticked it; with no file before, the words decide");
  for (let i = 0; i < 40; i++) rememberLayout(layoutKey("bank", `a${i}`, headers), { col: {} });
  ok(recallLayout(key, headers) === undefined && recallLayout(layoutKey("bank", "a10", headers), headers) !== undefined && (JSON.parse([...kept.values()][0]!) as unknown[]).length === 30, "the newest 30 are kept");
  [...kept.keys()].forEach((k) => kept.set(k, "{broken"));
  eq(recallLayout(key, headers), undefined, "something else in storage: nothing remembered, and no error");
}

done();
