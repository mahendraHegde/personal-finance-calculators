// What the screens for recurring expenses and income work out: the filter in the ledger, the list with
// what it costs a month, and what the form is about to do. Expected figures are worked out by hand.
// Run with tsx (see package.json).

import { extraRowsShown, listNarrowedBy } from "../src/features/portfolio/domain/account-view";
import type { Choice } from "../src/features/portfolio/domain/choice";
import {
  compileTxnFilter,
  flowSummary,
  ledgerFilter,
  NOT_RECURRING,
  RECURRING,
  recurringPick,
  secondaryFilterCount,
  type LedgerContext,
  type LedgerSelection,
  type TxnFilter,
} from "../src/features/portfolio/domain/transactions";
import { SHARED, type Account, type RecurringRule, type Transaction } from "../src/features/portfolio/model/types";
import type { PortfolioState } from "../src/features/portfolio/state/store";
import { addedAgain, collectionLabel, deletionNote, describe, describeChanges, label, makeNameResolver, missingText, showValue, writtenAgainNote, type RecordResolver } from "../src/features/portfolio/ui/merge-labels";
import { daysText, notInFileText } from "../src/features/portfolio/ui/import-figures";
import { currencyInUse, referenceSummary, SPLIT } from "../src/features/portfolio/ui/helpers";
import { alikeText, askText, balanceNotes, blockedText, bothTexts, isLeftOut, originText, listRules, ruleNames, ruleOf, sameText, strayText, unarchivingNote, type RuleList, type RuleRow } from "../src/features/portfolio/ui/recurring-view";
import {
  archivedText,
  askTitle,
  dateList,
  dayNote,
  deletingText,
  draftProblems,
  effectOf,
  entriesFor,
  isAskedFirst,
  othersFirst,
  pickFrom,
  priceThen,
  resumedText,
  resumeNote,
  ruleFrom,
  savedText,
  startAfter,
  startChoices,
  startNote,
  stoppedText,
  thereNotes,
  waitingFrom,
  whatSavingDoes,
  whatStoppingDoes,
  type RuleDraft,
} from "../src/features/portfolio/ui/recurring-form";
import { RECURRING_HELP } from "../src/features/portfolio/ui/recurring-help";
import { archivedAhead, checkedRule } from "../src/features/portfolio/domain/recurring-rules";
import { paymentsChanged, withDuePayments } from "../src/features/portfolio/domain/autopay";
import { correctedOn } from "../src/features/portfolio/domain/corrections";
import { planRecurring, withDueRecurring } from "../src/features/portfolio/domain/recurring";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import { balanceOn, correctionAmount, dueToCome } from "../src/features/portfolio/domain/balance-correction";
import type { FxTable } from "../src/lib/money/currency";
import { writtenByApp } from "../src/lib/sync/merge";
import { addDaysIso } from "../src/lib/util/date";
import { done, eq, near, ok, section } from "./_harness";

const only = (...values: string[]): Choice => ({ except: false, values });
const except = (...values: string[]): Choice => ({ except: true, values });

const rule = (id: string, over: Partial<RecurringRule> = {}, terms: Partial<RecurringRule["terms"][number]> = {}): RecurringRule => ({
  id: `recurring:${id}`,
  name: id,
  type: "expense",
  currency: "INR",
  every: "month",
  start: "2026-10-05",
  terms: [{ from: over.start ?? "2026-10-05", amount: 649, accountId: "hdfc", personId: "asha", ...terms }],
  ...over,
});
const entry = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id,
  date: "2026-12-05",
  type: "expense",
  accountId: "hdfc",
  personId: "asha",
  amount: 100,
  currency: "INR",
  updatedAt: "2026-12-05T08:00:00.000Z",
  ...over,
});

section("[recurring] the filter in the ledger");
{
  // The November payment of Netflix was typed by hand, and the person said that it is the same one.
  const netflix = rule("netflix", { settled: { "2026-11-05": "typed", "2026-12-05": "" } });
  const rent = rule("rent");
  const rules = [netflix.id, rent.id];
  const book = [
    entry(`${netflix.id}:2026-10-05`, { date: "2026-10-05", amount: 649 }),
    entry("typed", { date: "2026-11-04", amount: 649 }),
    entry(`${rent.id}:2026-10-05`, { date: "2026-10-05", amount: 20000 }),
    entry(`${rent.id}:2026-11-05`, { date: "2026-11-05", amount: 20000 }),
    entry("recurring:gone:2026-10-05", { amount: 50 }),
    entry("groceries", { amount: 1200 }),
    entry("autopay:card:2026-10-05", { type: "transfer", amount: 900 }),
  ];
  const ctx: LedgerContext = { currencies: ["INR"], people: ["asha"], accounts: ["hdfc", "visa"], categories: [], recurring: rules };
  const sel = (filter: TxnFilter): LedgerSelection => ({ filter, year: "", month: "", rangeFrom: "", rangeTo: "" });
  const eff = (c: Choice | undefined, over: Partial<LedgerContext> = {}): TxnFilter => ledgerFilter(sel({ recurring: c }), { ...ctx, ...over });
  const of = ruleOf([netflix, rent]);
  const rows = (c: Choice | undefined, over: Partial<LedgerContext> = {}): string => {
    const { matches } = compileTxnFilter(eff(c, over), [], undefined, of);
    return book.filter(matches).map((t) => t.id.replace("recurring:", "").replace(/:2026-(\d\d)-05/, " $1")).join(", ");
  };
  eq(rows(undefined), "netflix 10, typed, rent 10, rent 11, gone 10, groceries, autopay:card 10", "nothing picked: everything");
  eq(rows(only(netflix.id)), "netflix 10, typed", "one rule: each of its payments, also the one typed by hand that is one of them");
  eq(rows(only(RECURRING)), "netflix 10, typed, rent 10, rent 11, gone 10", "any recurring: of every rule, and of one that is gone, not a card's auto-pay");
  eq(rows(only(NOT_RECURRING)), "groceries, autopay:card 10", "not recurring");
  eq(rows(except(netflix.id)), "rent 10, rent 11, gone 10, groceries, autopay:card 10", "all but one rule keeps the ordinary entries");
  eq(rows(only()), "", "none ticked: nothing");

  eq(ruleOf([{ ...netflix, settled: { "2026-12-05": "" } }])({ id: "" }), undefined, "a payment that was deleted (an empty name) is no entry's");
  const { matches } = compileTxnFilter(eff(only(netflix.id)), [], undefined, of);
  const fx: FxTable = { base: "INR", rates: { INR: 1 } };
  eq(flowSummary(book.filter(matches), "INR", () => fx).expense, 1298, "the total is of the rows shown: 2 x 649");

  // What is stored is what was picked, also when another rule comes later.
  eq(rows(recurringPick(only(RECURRING, netflix.id), [netflix.id])), "netflix 10, typed, rent 10, rent 11, gone 10", "any recurring, picked when Netflix was the only one, has Rent too");
  eq(rows(recurringPick(except(RECURRING, netflix.id), [netflix.id])), "groceries, autopay:card 10", "and leaving all of them out leaves out Rent too");
  eq(eff(only("recurring:deleted")).recurring, undefined, "a rule that is gone: no filter, not an empty list");
  eq(eff(only(netflix.id), { recurring: [] }).recurring, undefined, "no rules, no filter: its field isn't there");
  eq(eff(only(RECURRING), { recurring: [] }).recurring, undefined, "nor any recurring, once the last rule is deleted");
  eq(eff(only(netflix.id), { recurring: undefined }).recurring, undefined, "a list that doesn't know rules has no such filter");
  eq(secondaryFilterCount(eff(only(netflix.id))), 1, "it counts on the Filters button");
  ok(!extraRowsShown(eff(only(netflix.id))) && listNarrowedBy(eff(only(netflix.id))) === "filters", "an account's investment and interest rows are no payment of a rule");

  // What a tap in the window makes of it.
  const pick = (c: Choice, all = rules): string => `${c.except ? "except " : ""}${recurringPick(c, all).values.map((v) => v.replace("recurring:", "")).join("+")}`;
  eq(pick(only(RECURRING, ...rules)), `netflix+rent+${RECURRING}`, "Only any recurring");
  eq(pick(only(RECURRING, rent.id)), "rent", "then Netflix unticked: only Rent is left, not any");
  eq(pick(only(rent.id, netflix.id)), `rent+netflix+${RECURRING}`, "each one ticked by itself is any");
  eq(pick(except(netflix.id, rent.id)), `except netflix+rent+${RECURRING}`, "each one unticked: all that isn't recurring");
  eq(pick(except(RECURRING, rent.id)), "except rent", "then Netflix ticked again");
  eq(pick(only(netflix.id), [netflix.id]), "netflix", "the only rule there is, picked by name, stays that one");
  eq(pick(only(RECURRING, netflix.id), [netflix.id]), `netflix+${RECURRING}`, "and any recurring stays any");

  // The line after an opening shows exactly the entries that it is about.
  const ids = [`${rent.id}:2026-11-05`, "typed"];
  const some = compileTxnFilter(ledgerFilter(sel({ ids }), ctx), [], undefined, of);
  eq(book.filter(some.matches).map((t) => t.id).join(), `typed,${rent.id}:2026-11-05`, "only these entries, and no other of the same days");
  ok(!extraRowsShown({ ids }), "and nothing that is no entry");
}

section("[recurring] the list, and what it is a month");
{
  const today = "2026-12-28";
  const accounts: Account[] = [
    { id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha" },
    { id: "icici", name: "ICICI", type: "bank", currency: "INR", personId: "ravi" },
    { id: "chase", name: "Chase", type: "bank", currency: "USD", personId: "asha" },
    { id: "enbd", name: "ENBD", type: "bank", currency: "AED", personId: "ravi" },
  ];
  const people = ["asha", "ravi", "meera"];
  const fx: FxTable = { base: "INR", rates: { USD: 0.0125 } }; // 1 USD is 80 INR; nothing is known of AED
  const rules = [
    rule("netflix"), // 649 a month, next on Jan 5
    rule("insurance", { every: "year", start: "2026-03-10" }, { amount: 1200 }), // 100 a month
    rule("rent", {}, { amount: 30000, accountId: "icici", personId: "shared", sharedWith: ["asha", "ravi"] }),
    rule("gym", { every: "week", start: "2026-12-01" }, { amount: 120, personId: "ravi" }), // 120 x 52 / 12 = 520
    rule("water", { every: "quarter", start: "2026-10-20" }, { amount: 900, personId: "shared" }), // 300 a month
    rule("cloud", { currency: "USD" }, { amount: 10, accountId: "chase" }), // 800
    rule("salary", { type: "income", start: "2026-10-31" }, { amount: 50000 }),
    rule("phone", { pauses: [{ from: "2026-12-10" }] }, { amount: 299 }),
    rule("paper", { end: "2026-12-05" }, { amount: 99 }),
  ];
  const list = (f: { owners?: Choice; accounts?: Choice } = {}, of: RecurringRule[] = rules): RuleList => listRules(of, accounts, people, f, today, "INR", fx);
  const names = (rows: readonly RuleRow[]): string => rows.map((r) => r.rule.name).join();
  const l = list();
  eq(names(l.active), "gym,salary,cloud,netflix,rent,water,insurance", "active: the next one due first, and by name on the same day");
  eq(l.active.map((r) => r.next).join(), "2026-12-29,2026-12-31,2027-01-05,2027-01-05,2027-01-05,2027-01-20,2027-03-10", "when each is due next");
  eq(`${names(l.paused)}|${names(l.stopped)}`, "phone|paper", "paused and stopped apart");
  eq(`${l.paused[0]?.next}|${l.stopped[0]?.next}`, "undefined|undefined", "with no next payment");
  // 649 + 1200/12 + 30000 + 120*52/12 + 900/3 + 10*80 = 649 + 100 + 30000 + 520 + 300 + 800
  near(l.expense.amount ?? 0, 32369, 1e-9, "a month: a yearly 1,200 is 100, a week's 120 is 520, three months' 900 is 300, 10 dollars are 800");
  eq(l.income.amount, 50000, "income by itself");
  eq(l.byShare, false, "no split counts in part");

  // The owner's share, as the entries of a split count under Entries.
  const asha = list({ owners: only("asha") });
  eq(names(asha.active), "salary,cloud,netflix,rent,insurance", "whose expense it is, whoever holds the account");
  near(asha.expense.amount ?? 0, 649 + 100 + 15000 + 800, 1e-9, "half of the rent that two people share");
  eq(asha.active.find((r) => r.rule.name === "rent")?.share, 0.5, "said on its line");
  eq(asha.byShare, true, "and over the list");
  eq(names(list({ owners: only("meera") }).active), "", "nobody's share of a split between others");
  eq(names(list({ owners: only("shared") }).active), "water", "shared by everyone is a pick of its own, as under Entries");
  near(list({ owners: only("asha", "ravi") }).expense.amount ?? 0, 649 + 100 + 30000 + 520 + 800, 1e-9, "both of them: the whole rent");
  eq(names(list({ accounts: only("icici") }).active), "rent", "by the account it is paid from");
  eq(names(list({ accounts: only("gone") }).active).split(",").length, 7, "an account that is gone is no filter");
  eq(names(list({ owners: only("asha"), accounts: only("icici") }).active), "rent", "both filters together");

  // No rate for the dirham: left out and named, never 0.
  const dewa = rule("dewa", { currency: "AED" }, { amount: 400, accountId: "enbd" });
  const some = list({}, [...rules, dewa]);
  near(some.expense.amount ?? 0, 32369, 1e-9, "one without an exchange rate isn't in the total");
  eq(names(some.expense.noRate), "dewa", "and is named");
  const alone = list({}, [dewa]);
  eq(alone.expense.amount, null, "when none has one there is no total, not 0");
  eq(alone.income.amount, 0, "income: there is none, so 0");
  eq(list({}, [rule("stopped", { end: "2026-11-05", currency: "AED" }, { accountId: "enbd" })]).expense.noRate.length, 0, "a stopped one counts nowhere, so its rate isn't missed");

  // Another price from a later day.
  const dearer = rule("tv", { terms: [{ from: "2026-10-05", amount: 500, accountId: "hdfc", personId: "asha" }, { from: "2026-12-05", amount: 600, accountId: "hdfc", personId: "asha" }, { from: "2027-03-05", amount: 700, accountId: "icici", personId: "asha" }] });
  const [tv] = list({}, [dearer]).active;
  eq(`${tv?.terms.amount}|${tv?.later?.amount} from ${tv?.later?.from}`, "600|700 from 2027-03-05", "the price of the next payment counts, and the one after it is told");
  eq(list({}, [rule("same", { terms: [{ from: "2026-10-05", amount: 500, accountId: "hdfc", personId: "asha" }, { from: "2027-03-05", amount: 500, accountId: "icici", personId: "asha" }] })]).active[0]?.later, undefined, "another account at the same price isn't one");
  eq(list({}, [rule("later", { start: "2027-06-01" })]).active[0]?.next, "2027-06-01", "one that starts later is active, with its first payment");

  // The sum doesn't depend on the order in which they are stored.
  const cents = [0.1, 0.2, 0.3, 0.7, 1.1, 2.3].map((amount, i) => rule(`c${i}`, {}, { amount }));
  eq(list({}, cents).expense.amount, list({}, [...cents].reverse()).expense.amount, "the same total to the last digit in any order");

  // Names that say which one it is.
  const state = { people: [{ id: "asha", name: "Asha" }, { id: "ravi", name: "Ravi" }], accounts } as unknown as PortfolioState;
  const twins = [rule("a", { name: "Netflix" }), rule("b", { name: "Netflix" }, { personId: "ravi" }), rule("c", { name: "Rent" }), rule("d", { name: "Gym" }), rule("e", { name: "Gym" }, { accountId: "icici" })];
  eq([...ruleNames(state, twins, today).values()].join(" | "), "Netflix · Asha | Netflix · Ravi | Rent | Gym · Asha · HDFC | Gym · Asha · ICICI · Ravi", "two of one name are told apart by whose they are, then by the account");
}

section("[recurring] what the form is about to do");
{
  const today = "2026-12-28";
  const accounts: Account[] = [
    { id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha" },
    { id: "visa", name: "Visa", type: "creditcard", currency: "INR", personId: "asha" },
  ];
  const known = { accounts, recurring: [] as RecurringRule[] };
  const draft = (over: Partial<RuleDraft> = {}): RuleDraft => ({ type: "expense", name: " Netflix ", amount: "649", every: "month", start: "2027-01-05", end: "", accountId: "hdfc", personId: "asha", members: [], from: "", typed: (["amount", "accountId", "categoryId", "personId"] as const).filter((f) => f in over), ...over });
  const made = (over: Partial<RuleDraft> = {}, was?: RecurringRule): RecurringRule => ruleFrom(draft(over), { id: "recurring:n", accounts, was, recorded: was !== undefined, today })!;
  const problems = (over: Partial<RuleDraft>): string => draftProblems(draft(over), today).map((p) => p.field).join();
  const does = (r: RecurringRule, entries: Transaction[] = [], was?: RecurringRule): string => whatSavingDoes(r, effectOf(r, known, entries, today, was), accounts, today, was).join(" ");

  const plain = made();
  eq(`${plain.name}|${plain.currency}|${plain.terms.length}|${plain.terms[0]?.from}|${plain.end}`, "Netflix|INR|1|2027-01-05|undefined", "a new rule: its name without the blanks, in the account's currency");
  const split = made({ personId: SPLIT, members: ["ravi", "asha"] }).terms[0]!;
  eq(`${split.personId}|${split.sharedWith?.join()}`, "shared|asha,ravi", "a split, as an entry stores it");

  eq(problems({}), "", "nothing is wrong with it");
  eq(problems({ name: "  ", amount: "", start: "" }), "name,amount,start", "what is missing");
  eq(problems({ amount: "0" }), "amount", "nothing is paid with 0");
  eq(problems({ amount: "-5" }), "amount", "nor with less");
  eq(problems({ personId: SPLIT, members: ["asha"] }), "person", "a split has at least two people");
  eq(problems({ start: "2025-12-28" }), "", "a year back is the most");
  eq(problems({ start: "2025-12-27" }), "start", "a day more isn't");
  eq(problems({ end: "2027-01-04" }), "end", "the last payment before the first one");
  eq(problems({ end: "2027-01-05" }), "", "on the same day there is one");

  eq(does(plain), "Adds ₹649 as an expense on Jan 5, 2027 and then every month. HDFC goes down by it each time.", "a start to come: nothing now");
  eq(does(made({ start: today })), "Adds ₹649 as an expense now, dated today, and then every month, next on Jan 28, 2027. HDFC goes down by it each time.", "a start today");
  eq(
    does(made({ start: "2026-10-31" })),
    "Adds 2 payments now, ₹649 each: Oct 31, 2026 and Nov 30, 2026. Then every month, next on Dec 31, 2026. HDFC goes down by it each time.",
    "a start in the past: each payment by its own date, the 31st on the last day of a shorter month",
  );
  eq(does(made({ start: "2026-12-05", end: "2027-02-10" })), "Adds 1 payment of ₹649 now, dated Dec 5, 2026. Then every month, next on Jan 5, 2027. The last one is on Feb 5, 2027. HDFC goes down by it each time.", "with an end");
  eq(does(made({ end: "2027-01-31" })), "Adds ₹649 as an expense on Jan 5, 2027, and nothing after that. HDFC goes down by it.", "a single one");
  eq(does(made({ start: "2026-12-15", every: "week" })), "Adds 2 payments now, ₹649 each: Dec 15, 2026 and Dec 22, 2026. Then every week, next on Dec 29, 2026. HDFC goes down by it each time.", "every week");
  ok(does(made({ accountId: "visa" })).endsWith("What you owe on Visa goes up by it each time."), "from a card");
  ok(does(made({ type: "income" })).includes("as income on Jan 5, 2027") && does(made({ type: "income" })).endsWith("HDFC goes up by it each time."), "income");

  // One was typed by hand already.
  const typed = entry("typed", { date: "2026-12-04", amount: 649, note: "netflix dec" });
  const late = made({ start: "2026-12-05" });
  const with1 = effectOf(late, known, [typed], today);
  eq(`${with1.adds.length}|${with1.there.map((t) => `${t.due}=${t.entry.id}`).join()}|${with1.startWith}`, "0|2026-12-05=typed|2027-01-05", "this month's payment is there: nothing is added, and the next date is offered");
  eq(effectOf(plain, known, [entry("early", { date: "2027-01-03", amount: 649 })], today).startWith, "2027-02-05", "also when the first payment is still to come");
  eq(effectOf(made({ start: today }), known, [entry("t", { date: "2026-12-16", amount: 649 })], today).startWith, "2027-01-28", "and when it was on another day of the month");
  eq(effectOf(made({ start: today }), known, [entry("t", { date: "2026-12-12", amount: 649 })], today).startWith, undefined, "not when it is nearer to the one before (16 days)");
  eq(effectOf(made({ start: today }), known, [entry("t", { date: "2026-12-16", amount: 648 })], today).startWith, undefined, "nor with another amount");
  eq(effectOf(made({ start: today }), known, [entry("t", { date: "2026-12-16", amount: 649, excludeFromBalance: true })], today).startWith, undefined, "nor one for reporting only");
  const gym = rule("gym", { settled: { "2026-12-16": "t" } });
  eq(effectOf(made({ start: today }), { ...known, recurring: [gym] }, [entry("t", { date: "2026-12-16", amount: 649 })], today).startWith, undefined, "nor one that is another one's payment");
  eq(effectOf(late, { ...known, recurring: [rule("gym", { settled: { "2026-12-04": "typed" } })] }, [typed], today).adds.length, 1, "that one isn't asked about either: the payment is added");
  const jan31 = made({ start: "2027-01-31" });
  eq(effectOf(jan31, known, [entry("t", { date: "2027-01-31", amount: 649 })], today).startWith, undefined, "no date is offered that would move the later ones: from Feb 28 it is no longer the last day of March");
  const three = effectOf(made({ start: "2026-10-05" }), known, [entry("oct", { date: "2026-10-05", amount: 649 }), typed], today);
  eq(`${three.adds.map((t) => t.date).join()}|${three.there.map((t) => t.due).join()}|${three.startWith}`, "2026-11-05|2026-10-05,2026-12-05|2027-01-05", "one of three is missing: it is added, and the others are asked about");

  // Rent that is due on the 1st and was typed by hand on the 7th: each one of them would be there twice.
  const rent = (start = "2026-10-01", over: Partial<RuleDraft> = {}): RecurringRule => made({ name: "Rent", amount: "28500", start, ...over });
  const onDays = (...days: string[]): Transaction[] => days.map((date) => entry(`rent ${date}`, { date, amount: 28500, note: "To the landlord" }));
  const said = (e: ReturnType<typeof effectOf>, most?: number): string => thereNotes(e, most).map((n) => `${n.title} ${n.items.join("; ")}. ${n.then}`).join(" / ");
  const all3 = effectOf(rent(), known, onDays("2026-10-07", "2026-11-07", "2026-12-07"), today);
  eq(all3.there.map((t) => `${t.due}=${t.entry.date} ${t.asked}`).join(), "2026-10-01=2026-10-07 false,2026-11-01=2026-11-07 false,2026-12-01=2026-12-07 false", "all three are found, not only the first");
  eq(`${all3.startWith}|${all3.skips.join()}`, "2027-01-01|", "and it can start with the next one after them");
  eq(
    said(all3),
    'These 3 payments may be in your entries already: For Oct 1, 2026: "To the landlord" of Oct 7, 2026; For Nov 1, 2026: "To the landlord" of Nov 7, 2026; For Dec 1, 2026: "To the landlord" of Dec 7, 2026. Each one that is the same payment would count twice.',
    "and all three are named",
  );
  ok(isAskedFirst(all3), "Save asks first");
  eq(startNote(all3), "If you start with Jan 1, 2027, nothing is added before that day.", "what starting later does");
  const last = effectOf(rent("2026-12-01"), known, onDays("2026-12-07"), today);
  eq(said(last), 'This payment may be in your entries already: For Dec 1, 2026: "To the landlord" of Dec 7, 2026. If it is the same payment, it would count twice.', "one of them: only if it is the same");
  eq(said(effectOf(rent("2026-12-01"), known, [entry("bare", { date: "2026-12-07", amount: 28500 })], today)).split(": ").pop()?.split(". ")[0], "an entry of Dec 7, 2026", "one without a note");
  const gap = effectOf(rent(), known, onDays("2026-11-07", "2026-12-07"), today);
  eq(`${gap.there.map((t) => t.due).join()}|${gap.startWith}|${gap.skips.join()}`, "2026-11-01,2026-12-01|2027-01-01|2026-10-01", "October is missing: starting later leaves it out too");
  eq(startNote(gap), "If you start with Jan 1, 2027, nothing is added before that day, so the payment of Oct 1, 2026 isn't either. Add it by hand if it is missing.", "and that is said");
  const mixed = effectOf(rent(), known, onDays("2026-10-01", "2026-11-07", "2026-12-07"), today);
  eq(
    said(mixed),
    'These 2 payments may be in your entries already: For Nov 1, 2026: "To the landlord" of Nov 7, 2026; For Dec 1, 2026: "To the landlord" of Dec 7, 2026. Each one that is the same payment would count twice. / This payment may be there too: For Oct 1, 2026: "To the landlord" of Oct 1, 2026. The app asks you whether it is the same one before it adds it.',
    "one that the app asks about and two that it doesn't: each with what is true for it",
  );
  const near4 = effectOf(rent(), known, onDays("2026-10-05", "2026-11-05", "2026-12-05"), today);
  ok(!isAskedFirst(near4) && near4.there.length === 3 && near4.there.every((t) => t.asked), "within four days the app asks later, so Save doesn't");
  ok(said(near4).endsWith("The app asks you about each of them before it adds it."), "and says so");
  eq(
    said(all3, 2).split(": ").slice(1).join(": "),
    'For Oct 1, 2026: "To the landlord" of Oct 7, 2026; For Nov 1, 2026: "To the landlord" of Nov 7, 2026; and 1 more until Dec 1, 2026. Each one that is the same payment would count twice.',
    "a long list is cut in the form",
  );
  const between = effectOf(rent(), known, onDays("2026-11-16"), today);
  eq(between.there.map((t) => t.due).join(), "2026-11-01", "an entry is one payment only: 15 days after the one of November and 15 before the one of December");
  eq(effectOf(rent(), known, onDays("2026-10-20"), today).there.map((t) => t.due).join(), "2026-11-01", "the nearest one: 12 days before November's, 19 after October's");
  eq(effectOf(rent("2027-01-01"), known, onDays("2026-12-27"), today).there.map((t) => `${t.due} ${t.asked}`).join(), "2027-01-01 false", "paid five days early, before the first one: it would be added on its day");
  eq(effectOf(rent("2026-10-31"), known, onDays("2026-11-09"), today).startWith, undefined, "no date is offered that would move the later ones to the 30th");
  eq(startNote(effectOf(rent("2026-10-31"), known, onDays("2026-11-01"), today)), "", "nothing when the app asks about it in any case");
  eq(startNote(effectOf(rent("2026-10-31"), known, onDays("2026-11-09"), today)), "If it counts twice after saving, delete the one that is too many. It doesn't come back.", "so it says what else to do");
  // With the name of what repeats the app finds them further off, and with another amount: the form says what the app will do.
  const byName = (date: string, amount = 28500): Transaction => entry(`named ${date}`, { date, amount, note: "Rent December" });
  eq(said(effectOf(rent("2026-12-01"), known, [byName("2026-12-07")], today)), 'This payment may be in your entries already: For Dec 1, 2026: "Rent December" of Dec 7, 2026. The app asks you whether it is the same one before it adds it.', "six days off, with its name");
  eq(said(effectOf(rent("2026-12-01"), known, [byName("2026-12-03", 29000)], today)), 'This payment may be in your entries already: For Dec 1, 2026: "Rent December" of Dec 3, 2026, ₹29,000 instead of ₹28,500. The app asks you whether it is the same one before it adds it.', "with another amount: both");
  eq(effectOf(rent("2027-01-01"), known, [byName("2026-12-27")], today).there.map((t) => `${t.due} ${t.asked}`).join(), "2027-01-01 true", "one still to come: what the app will do on its day");
  // The first payment is held against what is there as the app does on that day, and nothing of it is said to be added now.
  eq(effectOf(rent("2027-01-01"), known, [byName("2026-12-27")], today).adds.length, 0, "and nothing is added today");
  // "No, add it" was answered once: the rule names its own entry, which nobody typed.
  const answered = rule("n", { name: "Netflix", settled: { "2026-12-05": "recurring:n:2026-12-05" } });
  const own = writtenByApp(entry("recurring:n:2026-12-05", { date: "2026-12-05", amount: 649, note: "Netflix", updatedAt: "" }), "2026-12-05T08:00:00.000Z");
  const raised = effectOf(made({ name: "Netflix", start: "2026-10-05", amount: "749", from: "2026-12-05" }, answered), known, [own], today, answered);
  eq(`${raised.change.join()}|${raised.stay.join()}`, "2026-12-05|", "a payment that the rule itself names changes with it");
  // One entry for the oldest month only: the later ones are added at once, whichever of the two is picked. 5 rents
  // instead of 3 when the form says to add them by hand.
  const oldest = effectOf(rent(), known, onDays("2026-10-12"), today);
  eq(`${oldest.startWith}|${oldest.skips.join()}|${oldest.rest.join()}`, "2026-11-01||2026-11-01,2026-12-01", "what is due from the new date on isn't left out");
  eq(startNote(oldest), "If you start with Nov 1, 2026, nothing is added before that day. The payments of Nov 1, 2026 and Dec 1, 2026 are added at once.", "it says that they are added");
  const middle = effectOf(rent(), known, onDays("2026-11-07"), today);
  eq(startNote(middle), "If you start with Dec 1, 2026, nothing is added before that day, so the payment of Oct 1, 2026 isn't either. Add it by hand if it is missing. The payment of Dec 1, 2026 is added at once.", "one before and one after");
  // The next one was paid early: that is found now, or the same question would come up again after "Start with".
  const ahead = effectOf(rent("2026-12-01"), known, onDays("2026-12-07", "2026-12-27"), today);
  eq(`${ahead.there.map((t) => `${t.due}=${t.entry.date}`).join()}|${ahead.startWith}|${ahead.skips.join()}|${ahead.adds.length}`, "2026-12-01=2026-12-07,2027-01-01=2026-12-27|2027-02-01||1", "the next one that is due as well");
  const typo = effectOf(rent("2026-12-01"), known, onDays("2026-12-07", "2062-12-27"), today);
  eq(`${typo.there.map((t) => t.due).join()}|${typo.startWith}`, "2026-12-01|2027-01-01", "only as long as each next one is there: one that is dated years ahead moves nothing");
  eq(effectOf(rent("2026-12-01"), known, onDays("2026-11-16"), today).there.length, 0, "as near to the day before the first one as to the first one: it isn't one of this rule's");
  eq(effectOf(rent("2026-12-01"), known, onDays("2026-11-17"), today).there.length, 1, "nearer to the first one");

  // Before the opening balance of its account: that balance has them already. 50,000 as of Dec 1 and one rent since is
  // 21,500, and not -2,92,000.
  const opened = (openingBalanceDate: string, openingBalance = 50000): Account[] => [{ ...accounts[0]!, openingBalance, openingBalanceDate }];
  const from = (day: string, entries: Transaction[] = [], start = "2026-01-05", balance?: number): ReturnType<typeof effectOf> => effectOf(rent(start), { accounts: opened(day, balance), recurring: [] }, entries, today);
  const year = from("2026-12-01");
  eq(`${year.adds.length}|${year.before.map((b) => `${b.account} ${b.day} ${b.dues.length} ${b.dues[0]} ${b.dues[10]}`).join()}|${year.startWith}|${year.skips.join()}|${year.rest.join()}`, "12|HDFC 2026-12-01 11 2026-01-05 2026-11-05|2026-12-05||2026-12-05", "11 of 12 are from before it");
  eq(said(year), "11 payments are from before HDFC's opening balance of Dec 1, 2026: Jan 5, 2026, Feb 5, 2026, Mar 5, 2026 and 8 more until Nov 5, 2026. They are probably in that balance already, and would count twice.", "in words");
  eq(startNote(year), "If you start with Dec 5, 2026, nothing is added before that day. The payment of Dec 5, 2026 is added at once.", "the first one after it");
  ok(isAskedFirst(year), "Save asks first");
  eq(`${askTitle(year)}|${askTitle(from("2026-01-06"))}|${askTitle(all3)}|${askTitle(last)}`, "Are they in the balance already?|Is it in the balance already?|Are they there already?|Is it there already?", "the question's title");
  eq(said(from("2026-01-06")), "1 payment is from before HDFC's opening balance of Jan 6, 2026: Jan 5, 2026. It is probably in that balance already, and would count twice.", "one of them");
  eq(`${from("2026-02-05").before[0]?.dues.join()}|${from("2026-02-05").startWith}`, "2026-01-05|2026-02-05", "one on the day itself isn't before it");
  eq(from("2026-12-20").startWith, "2027-01-05", "all of them are: it starts with the next one");
  eq(`${from("2026-12-01", [], undefined, 0).before.length}|${from("2026-02-31").before.length}|${from("").before.length}|${isAskedFirst(from("2026-01-05"))}`, "0|0|0|false", "with a balance of 0, no real date, none, or none before it: nothing");
  const both = from("2026-11-01", onDays("2026-11-12"));
  eq(`${both.before[0]?.dues.length}|${both.there.map((t) => t.due).join()}|${both.startWith}|${both.skips.join()}|${both.rest.join()}`, "10|2026-11-05|2026-12-05||2026-12-05", "for both reasons: one date after all of them");
  eq(said(both).split(" / ").length, 2, "each in words of its own");
  const mostly = from("2026-06-01", onDays("2026-03-12"));
  eq(`${mostly.startWith}|${mostly.skips.join()}|${mostly.rest.length}`, "2026-06-05||7", "the opening day is the later one");
  const late2 = from("2026-03-01", onDays("2026-06-12"));
  eq(`${late2.startWith}|${late2.skips.join()}`, "2026-07-05|2026-03-05,2026-04-05,2026-05-05", "the last entry is the later one: what is between is left out, and nothing of before the opening day is to be added by hand");
  eq(from("2026-12-01", [], "2026-01-31").startWith, "2026-12-31", "the 31st");
  const noDate = from("2026-11-01", [], "2026-01-31");
  eq(`${noDate.startWith}|${startNote(noDate)}`, "undefined|If one of them counts twice after saving, delete the one that is too many. It doesn't come back.", "no date that would move the later ones to the 30th");

  // Made-up rules and entries: what the form says about starting later is what the app then does.
  let seed = 7;
  const pick = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  let [seen, wrong, corrected] = [0, 0, 0];
  for (let i = 0; i < 4000; i++) {
    const every = (["week", "month", "month", "quarter", "year"] as const)[pick(5)]!;
    const r = rent(addDaysIso(today, -pick(360)), { every });
    const entries = [...new Set(Array.from({ length: pick(5) }, () => addDaysIso(today, 25 - pick(400))))].flatMap((d) => (pick(4) === 0 ? [byName(d, 28000 + pick(2) * 500)] : onDays(d)));
    const there = { accounts: opened(addDaysIso(today, -pick(500)), pick(3) * 1000), recurring: [] as RecurringRule[] };
    if (pick(3) === 0) entries.push(entry("corrected", { date: addDaysIso(today, -pick(400)), type: "correction", amount: 5 }));
    const e = effectOf(r, there, entries, today);
    if (e.startWith === undefined) continue;
    seen++;
    if (e.before.some((b) => b.corrected)) corrected++;
    const then = effectOf({ ...r, start: e.startWith, terms: [{ ...r.terms[0]!, from: e.startWith }] }, there, entries, today);
    const added = then.adds.map((t) => t.date);
    const known2 = new Set([...e.there.map((t) => t.due), ...e.before.flatMap((b) => b.dues)]);
    const left = e.adds.map((t) => t.date).filter((d) => !added.includes(d) && !known2.has(d));
    const note = startNote(e);
    const says = (of: RegExp): string => of.exec(note)?.[1] ?? "";
    const fits =
      says(/, so the payments? of (.*?) (?:isn't|aren't) either/) === dateList(left) &&
      says(/ The payments? of (.*?) (?:is|are) added at once\.$/) === dateList(added) &&
      added.every((d) => d >= e.startWith!) &&
      then.there.length + then.before.length === 0;
    if (!fits && wrong++ < 3) console.log(`    ${every} from ${r.start}, entries of ${entries.map((t) => t.date).join()}, opened ${there.accounts[0]!.openingBalanceDate}: "${note}" It adds ${added.join()}, and asks about ${then.there.length + then.before.length}.`);
  }
  ok(seen > 1000 && corrected > 300, "it was offered often enough, also for a balance that was corrected");
  eq(wrong, 0, "each time the sentence is true, and nothing is asked a second time");

  // Another account's opening balance says nothing about this one's payments.
  const elsewhere: Account[] = [...opened("2025-11-01"), { ...opened("2026-12-01")[0]!, id: "icici", name: "ICICI" }];
  eq(effectOf(rent("2026-10-05"), { accounts: elsewhere, recurring: [] }, [], today).before.length, 0, "only the opening balance of its own account counts");

  // A card's bill that its auto-pay records: a transfer out of the same account, of the same amount.
  const pays = (cardId: string, date: string, amount = 900): Transaction => entry(`autopay:${cardId}:${date}`, { date, type: "transfer", transferToAccountId: cardId, personId: SHARED, amount, note: "Statement auto-pay" });
  const cards = (autopay?: Account["autopay"]): typeof known => ({ accounts: [accounts[0]!, { id: "blue", name: "Blue Card", type: "creditcard", currency: "INR", personId: "asha", ...(autopay ? { autopay } : {}) }], recurring: [] });
  const on = cards({ fromAccountId: "hdfc", statementDay: 20, dueDay: 5 });
  const bill = (start: string): RecurringRule => made({ name: "Card bill", amount: "900", start });
  const paidBy = effectOf(bill("2026-12-05"), on, entriesFor([pays("blue", "2026-12-15")], undefined, today), today);
  eq(`${paidBy.there.map((t) => `${t.due}=${t.entry.date} ${t.asked} ${t.card}`).join()}|${paidBy.startWith}|${isAskedFirst(paidBy)}`, "2026-12-05=2026-12-15 false Blue Card|undefined|true", "auto-pay's payment ten days off is seen, and no later start is offered, as auto-pay goes on");
  eq(said(paidBy), "It looks as if Blue Card's auto-pay records this payment already: For Dec 5, 2026: ₹900 on Dec 15, 2026. It goes on with the next bills by itself, so you don't need a recurring one for them.", "with the card's name, and that it isn't needed");
  eq(startNote(paidBy), "If you save it anyway, both go on, and each bill can count twice.", "and what comes of both");
  const near1 = effectOf(bill("2026-12-05"), on, entriesFor([pays("blue", "2026-12-05")], undefined, today), today);
  eq(`${near1.there.map((t) => `${t.due} ${t.asked} ${t.card}`).join()}|${near1.adds.length}|${isAskedFirst(near1)}`, "2026-12-05 true Blue Card|0|true", "on the same day the app asks later, and Save asks first all the same: both would go on");
  const twoOf = effectOf(bill("2026-11-05"), on, [pays("blue", "2026-11-05"), pays("blue", "2026-12-15")], today);
  ok(said(twoOf).startsWith("It looks as if Blue Card's auto-pay records these 2 payments already: For Nov 5, 2026: ₹900 on Nov 5, 2026; For Dec 5, 2026: ₹900 on Dec 15, 2026."), "two of them in one list, whether the app asks later or not");
  const off = effectOf(bill("2026-12-05"), cards(), [pays("blue", "2026-12-15")], today);
  eq(`${off.there[0]?.card}|${off.startWith}|${said(off)}`, 'undefined|2027-01-05|This payment may be in your entries already: For Dec 5, 2026: "Statement auto-pay" of Dec 15, 2026. If it is the same payment, it would count twice.', "with auto-pay off by now it is an entry like others");
  const archivedCard = { ...on, accounts: on.accounts.map((a) => (a.id === "blue" ? { ...a, archived: true } : a)) };
  eq(`${effectOf(bill("2026-12-05"), archivedCard, [pays("blue", "2026-12-15")], today).there[0]?.card}`, "undefined", "nor does auto-pay go on for an archived card");
  eq(effectOf(bill("2026-12-05"), on, [pays("blue", "2026-12-15", 901)], today).there.length, 0, "not one of another amount");
  eq(effectOf(bill("2026-12-05"), on, [{ ...pays("blue", "2026-12-15"), id: "typed" }], today).there.length, 0, "nor another transfer");
  eq(effectOf(made({ name: "Refund", type: "income", amount: "900", start: "2026-12-05" }), on, [pays("blue", "2026-12-15")], today).there.length, 0, "nor for income");
  const has = rule("bill", { name: "Card bill", start: "2026-10-05", terms: [{ from: "2026-10-05", amount: 900, accountId: "hdfc", personId: "asha" }] });
  const paidBill = ["2026-10-05", "2026-11-05"].map((date) => writtenByApp(entry(`${has.id}:${date}`, { date, amount: 900, updatedAt: "" }), "2026-12-05T08:00:00.000Z"));
  const edited = effectOf({ ...has, name: "Bill" }, on, [...paidBill, pays("blue", "2026-12-05")], today, has);
  eq(`${edited.there.map((t) => t.card).join()}|${isAskedFirst(edited)}`, "Blue Card|false", "a change of one that is there says it, and Save doesn't ask: the app does already");
  eq(effectOf({ ...has, name: "Bill" }, known, [...paidBill, entry("dec", { date: "2026-12-05", amount: 900 }), entry("jan", { date: "2026-12-27", amount: 900 })], today, has).there.map((t) => t.due).join(), "2026-12-05", "nor does a change look at payments that are still to come");

  // One that ended and goes on: the payments since are added, also those that were typed meanwhile.
  const ended = rule("n", { name: "Rent", start: "2026-10-01", end: "2026-10-31", terms: [{ from: "2026-10-01", amount: 28500, accountId: "hdfc", personId: "asha" }] });
  const first = writtenByApp(entry(`${ended.id}:2026-10-01`, { date: "2026-10-01", amount: 28500, updatedAt: "" }), "2026-12-05T08:00:00.000Z");
  const goes = effectOf(made({ name: "Rent", amount: "28500", from: "2027-01-01" }, ended), known, [first, ...onDays("2026-11-10")], today, ended);
  eq(`${goes.adds.map((t) => t.date).join()}|${goes.there.map((t) => `${t.due} ${t.asked}`).join()}|${goes.startWith}`, "2026-11-01,2026-12-01|2026-11-01 false|undefined", "an edit that adds payments is held against the entries as well");
  const goes2 = effectOf(made({ name: "Rent", amount: "28500", from: "2027-01-01" }, ended), { accounts: opened("2026-11-15"), recurring: [] }, [first], today, ended);
  eq(`${goes2.before[0]?.dues.join()}|${goes2.startWith}|${isAskedFirst(goes2)}`, "2026-11-01|undefined|true", "and against the opening balance: what is recorded already isn't asked about");
  eq(startNote(goes2), "If it counts twice after saving, delete the one that is too many. It doesn't come back.", "what is left to do then");

  // Long lists.
  eq(
    does(made({ start: "2025-12-29", every: "week" })),
    "Adds 53 payments now, ₹649 each: Dec 29, 2025, Jan 5, 2026, Jan 12, 2026 and 50 more until Dec 28, 2026. Then every week, next on Jan 4, 2027. HDFC goes down by it each time.",
    "a year of weeks: not all of the dates are told",
  );
  ok(does(made({ start: "2026-07-28" })).includes("each: Jul 28, 2026, Aug 28, 2026, Sep 28, 2026, Oct 28, 2026, Nov 28, 2026 and Dec 28, 2026."), "six are");
  eq(does(made({ amount: "1250.5" })), "Adds ₹1,250.50 as an expense on Jan 5, 2027 and then every month. HDFC goes down by it each time.", "an amount to the cent, also above 1,000");
  eq(problems({ amount: "0.004" }), "amount", "less than a cent is nothing");
  eq(problems({ amount: "0.005" }), "", "what rounds to a cent isn't");

  // Changing one that has payments.
  const old = rule("n", { name: "Netflix", start: "2026-10-05" });
  const paid = ["2026-10-05", "2026-11-05", "2026-12-05"].map((date) => writtenByApp(entry(`${old.id}:${date}`, { date, amount: 649, note: "Netflix", updatedAt: "" }), "2026-12-05T08:00:00.000Z"));
  const change = (over: Partial<RuleDraft>, was = old): RecurringRule => made({ name: was.name, start: was.start, from: "2027-01-05", ...over }, was);
  const terms = (r: RecurringRule): string => r.terms.map((t) => `${t.from} ${t.amount} ${t.accountId}${t.categoryId ? ` ${t.categoryId}` : ""}`).join(" | ");
  eq(terms(change({})), "2026-10-05 649 hdfc", "nothing changed: the terms stay as they are");
  eq(terms(change({ amount: "749" })), "2026-10-05 649 hdfc | 2027-01-05 749 hdfc", "a new price from the next payment on");
  eq(does(change({ amount: "749" }), paid, old), "From the payment of Jan 5, 2027 on it is ₹749. The payments before that stay as they are.", "it says so");
  const back = change({ amount: "749", from: "2026-11-05" });
  eq(terms(back), "2026-10-05 649 hdfc | 2026-11-05 749 hdfc", "from a recorded one");
  eq(does(back, paid, old), "From the payment of Nov 5, 2026 on it is ₹749. The payments before that stay as they are. 2 recorded payments change with it: Nov 5, 2026 and Dec 5, 2026. Balances and reports change too.", "and names the payments that change");
  const byHand = [paid[0]!, { ...paid[1]!, author: undefined }, paid[2]!];
  ok(does(back, byHand, old).includes("1 recorded payment changes with it: Dec 5, 2026.") && does(back, byHand, old).endsWith("1 stays as it is, as you typed or changed it yourself or your bank's file has it: Nov 5, 2026."), "one that was changed by hand stays, and is named too");
  const linked = rule("n", { name: "Netflix", start: "2026-10-05", settled: { "2026-12-05": "typed" } });
  ok(does(change({ amount: "749", from: "2026-11-05" }, linked), [paid[0]!, paid[1]!, typed], linked).endsWith("1 stays as it is, as you typed or changed it yourself or your bank's file has it: Dec 5, 2026."), "and one that was typed by hand and is the same payment");

  const planned = rule("n", { name: "Netflix", terms: [{ from: "2026-10-05", amount: 649, accountId: "hdfc", personId: "asha" }, { from: "2027-03-05", amount: 799, accountId: "hdfc", personId: "asha" }] });
  eq(terms(change({ categoryId: "fun" }, planned)), "2026-10-05 649 hdfc | 2027-01-05 649 hdfc fun | 2027-03-05 799 hdfc fun", "a price already set for March stays when only the category changes");
  eq(terms(change({ amount: "699" }, planned)), "2026-10-05 649 hdfc | 2027-01-05 699 hdfc | 2027-03-05 799 hdfc", "and when the price until then changes");
  const twice = rule("n", { name: "Netflix", terms: [{ from: "2026-10-05", amount: 599, accountId: "hdfc", personId: "asha" }, { from: "2026-12-05", amount: 649, accountId: "hdfc", personId: "asha" }] });
  eq(terms(change({ amount: "700", from: "2026-10-05" }, twice)), "2026-10-05 700 hdfc", "from the first payment on, all of it is the new price, once");
  eq(terms(change({ accountId: "visa", from: "2026-11-05" }, twice)), "2026-10-05 599 hdfc | 2026-11-05 599 visa | 2026-12-05 649 visa", "another account keeps the price each payment had");

  // Another price is set already from the next payment on, and now an older one is picked (649, and 699 from January).
  const price = (from: string, amount: number): RecurringRule["terms"][number] => ({ from, amount, accountId: "hdfc", personId: "asha" });
  const january = rule("n", { name: "Netflix", terms: [price("2026-10-05", 649), price("2027-01-05", 699)] });
  const december = change({ amount: "699", from: "2026-12-05" }, january);
  eq(terms(december), "2026-10-05 649 hdfc | 2026-12-05 699 hdfc", "699 for the payment of December too");
  eq(does(december, paid, january), "From the payment of Dec 5, 2026 on it is ₹699. The payments before that stay as they are. 1 recorded payment changes with it: Dec 5, 2026. Balances and reports change too.", "and says which one changes");
  const march = rule("n", { name: "Netflix", terms: [price("2026-10-05", 649), price("2027-01-05", 699), price("2027-03-05", 749)] });
  const undone = change({ amount: "649", from: "2026-12-05" }, march);
  eq(terms(undone), "2026-10-05 649 hdfc | 2027-03-05 749 hdfc", "649 from December on: January's price goes, the one set for March stays");
  eq(does(undone, paid, march), "From the payment of Jan 5, 2027 on it is ₹649. The payments before that stay as they are. From Mar 5, 2027 on it is ₹749, as set before.", "and says what becomes of the later ones");
  const steps = rule("n", { name: "Netflix", terms: [price("2026-10-05", 549), price("2026-11-05", 599), price("2026-12-05", 649), price("2027-01-05", 699), price("2027-03-05", 749), price("2027-05-05", 699)] });
  eq(terms(change({ amount: "500", from: "2026-11-05" }, steps)), "2026-10-05 549 hdfc | 2026-11-05 500 hdfc | 2027-03-05 749 hdfc | 2027-05-05 699 hdfc", "all prices from the picked payment to the next one, and none that is set for later");
  const paidSteps = paid.map((t, i) => ({ ...t, amount: [549, 599, 649][i]! }));
  eq(does(change({ amount: "500", from: "2026-11-05" }, steps), paidSteps, steps), "From the payment of Nov 5, 2026 on it is ₹500. The payments before that stay as they are. 2 recorded payments change with it: Nov 5, 2026 and Dec 5, 2026. Balances and reports change too. From Mar 5, 2027 on it is ₹749, as set before. From May 5, 2027 on it is ₹699, as set before.", "each of them is named");
  eq(terms(change({ categoryId: "fun", from: "2026-11-05" }, steps)), "2026-10-05 549 hdfc | 2026-11-05 599 hdfc fun | 2026-12-05 649 hdfc fun | 2027-01-05 699 hdfc fun | 2027-03-05 749 hdfc fun | 2027-05-05 699 hdfc fun", "another category takes no price along");
  eq(does(change({ categoryId: "fun", from: "2026-11-05" }, steps), paidSteps, steps), "From the payment of Nov 5, 2026 on it has another category. The payments before that stay as they are. 2 recorded payments change with it: Nov 5, 2026 and Dec 5, 2026. Balances and reports change too.", "and says nothing of prices");

  // The form shows what counts for the payment that is picked. What was typed stays as typed.
  const world = { ...known, people: [{ id: "asha", name: "Asha" }] } as unknown as Pick<PortfolioState, "accounts" | "people">;
  const opens = draft({ name: "Netflix", amount: "699", start: "2026-10-05", from: "2027-01-05", typed: [] });
  const older = pickFrom(opens, "2026-12-05", january, world);
  eq(`${older.from} ${older.amount}`, "2026-12-05 649", "the payment of December was 649, and the form shows that");
  eq(terms(ruleFrom(older, { id: "recurring:n", accounts, was: january, recorded: true, today })!), "2026-10-05 649 hdfc | 2027-01-05 699 hdfc", "which changes nothing by itself");
  eq(pickFrom({ ...opens, typed: ["amount"] }, "2026-12-05", january, world).amount, "699", "typed before the payment was picked: it stays");
  eq(`${pickFrom({ ...older, accountId: "visa", typed: ["accountId"] }, "2027-01-05", january, world).accountId} ${pickFrom({ ...older, accountId: "visa", typed: ["accountId"] }, "2027-01-05", january, world).amount}`, "visa 699", "each field for itself");
  eq(JSON.stringify(priceThen(older, january, today)), '{"then":649,"next":699,"due":"2027-01-05"}', "it offers the price of the next one for this one too");
  eq(`${priceThen(opens, january, today)} ${priceThen({ ...older, typed: ["amount"] }, january, today)} ${priceThen({ ...older, from: "2026-11-05" }, old, today)}`, "undefined undefined undefined", "not for the next one, once a price was typed, or when they are the same");

  // Someone of a split was deleted on another device: the form shows the split between the others, and saves that.
  const ofThree = rule("n", { name: "Netflix", terms: [{ ...price("2026-10-05", 900), personId: SHARED, sharedWith: ["asha", "gone", "ravi"] }] });
  const left = pickFrom(opens, "2027-01-05", ofThree, { ...world, people: [...world.people, { id: "ravi", name: "Ravi" }] as PortfolioState["people"] });
  eq(`${left.personId} ${left.members.join()} ${ruleFrom(left, { id: "recurring:n", accounts, was: ofThree, recorded: true, today })!.terms.map((t) => t.sharedWith?.join()).join(" | ")}`, `${SPLIT} asha,ravi asha,gone,ravi | asha,ravi`, "a split with one who is gone");

  eq(does(change({ end: "2026-11-20" }), paid, old), "The last payment is on Nov 5, 2026. 1 recorded payment is after that: Dec 5, 2026. It stays for now, and the app asks whether to delete it. It is stopped, so nothing more is added.", "an end before a recorded payment");
  eq(does(change({ name: "Netflix family" }), paid, old), "The payments stay as they are, next on Jan 5, 2027.", "only the name");
  const paused = { ...old, pauses: [{ from: "2026-12-10" }] };
  eq(does(change({ amount: "749" }, paused), paid, paused), "From the payment of Jan 5, 2027 on it is ₹749. The payments before that stay as they are. It is paused, so nothing is added until you resume it.", "one that is paused");
  const over = { ...old, end: "2026-12-20" };
  eq(does(change({ name: "Netflix family", end: "2026-12-20" }, over), paid, over), "The payments stay as they are. It is stopped, so nothing more is added.", "one that is stopped");
  const unpaid = { ...plain, pauses: [{ from: "2026-12-20" }] };
  eq(does(unpaid), "It is paused, so nothing is added until you resume it. Then it adds ₹649 as an expense every month. HDFC goes down by it each time.", "one that is paused before its first payment");
  const never = { ...plain, end: "2026-12-28" };
  eq(does(never), "It is stopped, so nothing is added.", "and one that is stopped before it");
  eq(draftProblems(draft({ name: "Netflix HD", end: "2026-12-28" }), today, false, never).length, 0, "which can still be given another name");
  eq(draftProblems(draft({ start: "2027-01-06", end: "2026-12-28" }), today, false, never)[0]?.field, "end", "but not another first payment after its last");

  // Which payments a change can start with.
  eq(startChoices(old, paid, today).join(), "2027-01-05,2026-12-05,2026-11-05,2026-10-05", "the next one, then the recorded ones, the newest first");
  eq(startChoices(rule("n", { pauses: [{ from: "2026-12-20" }] }), paid.slice(0, 2), today).join(), "2027-01-05,2026-11-05,2026-10-05", "a paused one has a next one too, once it goes on");

  // What is fixed stays, whatever the form holds, and an end that is taken out is gone.
  const kept = change({ every: "year", start: "2026-11-05", type: "income", end: "" }, rule("n", { name: "Netflix", start: "2026-10-05", end: "2027-03-05" }));
  eq([kept.every, kept.start, kept.type, String(kept.end)].join(), "month,2026-10-05,expense,undefined", "how often, the first payment and the type of one with payments stay, and it has no last payment any more");

  // Payments that wait, as another device deleted or archived what they name.
  const waits = (over: Partial<RecurringRule>, is: Partial<typeof known> = {}): string => String(waitingFrom(rule("n", { name: "Netflix", start: "2026-10-05", ...over }), { people: [{ id: "asha", name: "Asha" }], ...known, ...is }, paid.slice(0, 2), today));
  const moved = [{ from: "2026-10-05", amount: 649, accountId: "hdfc", personId: "asha" }, { from: "2026-12-05", amount: 649, accountId: "gone", personId: "asha" }];
  eq(waits({}), "undefined", "nothing waits");
  eq(waits({ terms: [{ from: "2026-10-05", amount: 649, accountId: "gone", personId: "asha" }] }), "2026-10-05", "its account was deleted: a change goes back to the first payment that names it");
  const later = [{ from: "2026-10-05", amount: 649, accountId: "hdfc", personId: "asha" }, { from: "2027-01-05", amount: 649, accountId: "gone", personId: "asha" }];
  eq(String(waitingFrom(rule("n", { name: "Netflix", start: "2026-10-05", terms: later }), known, paid, today)), "undefined", "one that is gone from a later payment on: nothing waits yet");
  eq(waits({ terms: moved }), "2026-12-05", "or to the later one from which it does");
  eq(waits({ terms: [{ from: "2026-10-05", amount: 649, accountId: "hdfc", personId: "kiran" }] }), "2026-10-05", "the same for a person");
  eq(waits({}, { accounts: [{ ...accounts[0]!, archived: true }] }), "2026-12-05", "its account was archived: the oldest payment that waits, as the ones before are fine");
  eq(startChoices(rule("n", { start: "2026-10-05", terms: moved }), paid.slice(0, 2), today, "2026-12-05").join(), "2027-01-05,2026-12-05,2026-11-05,2026-10-05", "that payment can be picked");
  eq(problems({ personId: "", accountId: "" }), "account,person", "what is gone has to be picked anew");

  // On an account that was archived nothing can be added, so it can't be saved like that.
  const shut = [{ ...accounts[0]!, archived: true }, accounts[1]!];
  const why = (r: RecurringRule): string => String(archivedText(r, shut, today));
  eq(why(plain), "HDFC is archived, so nothing can be added to it. Pick another account, or unarchive it under Manage.", "its account is archived");
  eq(why({ ...plain, end: "2026-12-28" }), "undefined", "which doesn't matter once it is stopped");
  eq(why(change({ accountId: "visa" })), "undefined", "nor once the next payment is on another account");
  eq(archivedAhead(change({ accountId: "visa" }), shut, today), undefined, "nor for the store");
  const refused = (r: RecurringRule, was?: RecurringRule, by: Account[] = accounts): string => {
    try {
      checkedRule(r, was, { accounts: by, people: [{ id: "asha", name: "Asha" }], categories: [], transactions: [] } as unknown as Parameters<typeof checkedRule>[2], today);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  eq(refused(change({ accountId: "visa" }), old, shut), "", "it takes the account that was picked from the next payment on");
  eq(refused(plain, undefined, shut), "HDFC is archived. Pick another account for Netflix, or unarchive it under Manage.", "and names the place as the screens do");
  eq(refused(rule("x", {}, { amount: 0.004 })), "Type the amount of one payment, above 0.", "the store refuses less than a cent too");
  eq(refused(rule("x", {}, { amount: 0.005 })), "", "and takes a cent");

  // "Make it recurring".
  eq(
    String(dayNote("2026-10-31", "2026-11-30", "month")),
    "Your entry is from the 31st. Starting on Nov 30, 2026, each payment is on the 30th. For the last day of every month, pick Dec 31, 2026 as the first payment and add the one before it by hand.",
    "from the 31st to a month without one",
  );
  eq(
    String(dayNote("2027-01-30", "2027-02-28", "month")),
    "Your entry is from the 30th. Starting on Feb 28, 2027, each payment is on the 28th. For the 30th, pick Mar 30, 2027 as the first payment and add the one before it by hand.",
    "from the 30th to February",
  );
  eq(String(dayNote("2026-10-31", "2026-12-31", "month")), "undefined", "to a month that has one: nothing moves");
  eq(String(dayNote("2026-12-29", "2027-01-05", "week")), "undefined", "a week later is another day of the month anyway");
  eq(String(dayNote("2024-02-29", "2025-02-28", "year")), "Your entry is from the 29th. Starting on Feb 28, 2025, each payment is on the 28th.", "Feb 29, every year");
  eq(startAfter("2026-12-05", "month", today), "2027-01-05", "an entry of this month: a month later");
  eq(startAfter("2026-08-05", "month", today), "2027-01-05", "an old one: the first day that is still to come");
  eq(startAfter("2026-08-31", "month", today), "2026-12-31", "counted from its own day, so the 31st stays the last day");
  eq(startAfter(today, "week", today), "2027-01-04", "today's: a week later");
  eq(startAfter("2027-01-10", "month", today), "2027-02-10", "one dated ahead: a month after it");
  eq(startAfter("2025-06-30", "year", today), "2027-06-30", "every year");
}

section("[recurring] a balance that was corrected since has the payments already");
{
  // Correct balance sets what the account had at the end of a day, so all that was due by then is in it.
  const hdfc: Account = { id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha", openingBalance: 200000, openingBalanceDate: "2026-10-01" };
  const icici: Account = { ...hdfc, id: "icici", name: "ICICI", openingBalance: undefined, openingBalanceDate: undefined };
  const accounts = [hdfc, icici];
  const corrected = (date: string, amount: number, over: Partial<Transaction> = {}): Transaction => entry(`corrected ${date} ${amount}`, { date, type: "correction", lowersBalance: true, amount, note: "Balance correction", ...over });
  const effect = (r: RecurringRule, book: Transaction[], today: string, was?: RecurringRule, more: Partial<Parameters<typeof effectOf>[1]> = {}): ReturnType<typeof effectOf> =>
    effectOf(r, { accounts, recurring: was ? [was] : [], holdingEvents: [], ...more }, entriesFor(book, was, today), today, was);
  const brief = (e: ReturnType<typeof effectOf>): string =>
    e.before
      .map((b) => {
        const parts = [["adds", b.adds], ["changes", b.changes], ...b.bills.map((x) => [`${x.card} takes ${x.more === undefined ? "other" : x.more ? "more" : "less"}`, x.days])] as [string, string[]][];
        return `${b.account} ${b.corrected ? "corrected" : "opened"} ${b.day}, ${parts.flatMap(([how, days]) => (days.length > 0 ? [`${how} ${days.map((d) => d.slice(5)).join(" ")}`] : [])).join(", ")}: ${b.off}`;
      })
      .join(" | ");
  const said = (e: ReturnType<typeof effectOf>): string => thereNotes(e).map((n) => `${n.title} ${n.items.join("; ")}. ${n.then}`).join(" / ");
  const OUT = " If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.";
  /** The balance once it is saved: the entries that change in place of what they were, and those that are added. */
  const balance = (r: RecurringRule, book: Transaction[], e: ReturnType<typeof effectOf>, id = "hdfc", of = accounts): number | undefined => {
    const price = (t: Transaction): Transaction => (e.change.some((due) => t.id === `${r.id}:${due}`) ? { ...t, amount: r.terms.filter((x) => x.from <= t.date).pop()!.amount, accountId: r.terms.filter((x) => x.from <= t.date).pop()!.accountId } : t);
    return accountBalances(of, [...book.map(price), ...e.adds]).get(id);
  };

  // A new one. 200,000 less three rents of 25,000 that nobody typed: the bank had 125,000, so 75,000 were taken off.
  const today = "2027-03-10";
  const rent = (start = "2027-01-01", over: Partial<RecurringRule> = {}): RecurringRule => rule("rent", { name: "Rent", start, ...over }, { amount: 25000 });
  const three = [corrected("2027-03-10", 75000)];
  const a = effect(rent(), three, today);
  eq(brief(a), "HDFC corrected 2027-03-10, adds 01-01 02-01 03-01: 75000", "three payments that were due by then");
  eq(`${accountBalances(accounts, three).get("hdfc")} ${balance(rent(), three, a)}`, "125000 50000", "which is what they would take off once more");
  ok(isAskedFirst(a), "Save asks first");
  eq(askTitle(a), "Are they in the balance already?", "the question's title");
  eq(
    said(a),
    "3 payments were due by Mar 10, 2027, when HDFC's balance was corrected: Jan 1, 2027, Feb 1, 2027 and Mar 1, 2027. They are probably in that balance already, so adding them makes it wrong by ₹75,000. If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.",
    "in words, with both ways to have each rent once",
  );
  eq(`${a.startWith}|${startNote(a)}`, "2027-04-01|If you start with Apr 1, 2027, nothing is added before that day.", "and the date to start with");
  eq(brief(effect(rent("2027-04-01"), three, today)), "", "nothing is asked with that date");
  const one = effect(rent("2027-03-01"), three, today);
  eq(`${askTitle(one)} ${said(one)}`, "Is it in the balance already? 1 payment was due by Mar 10, 2027, when HDFC's balance was corrected: Mar 1, 2027. It is probably in that balance already, so adding it makes it wrong by ₹25,000. If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.", "one of them");
  eq(brief(effect(rent(), [corrected("2027-03-01", 75000)], today)), "HDFC corrected 2027-03-01, adds 01-01 02-01 03-01: 75000", "the balance at the end of a day has that day's payment");
  const until = effect(rent(), [corrected("2027-02-28", 50000)], today);
  eq(brief(until), "HDFC corrected 2027-02-28, adds 01-01 02-01: 50000", "not the one of the day after");
  eq(startNote(until), "If you start with Mar 1, 2027, nothing is added before that day. The payment of Mar 1, 2027 is added at once.", "that one is still to be added");
  const twice = [corrected("2027-02-15", 50000), corrected("2027-01-15", 25000)];
  for (const order of [twice, [...twice].reverse()]) eq(brief(effect(rent(), order, today)), "HDFC corrected 2027-02-15, adds 01-01 02-01: 50000", "of two the later one, in whatever order they are");
  eq(brief(effect(rule("pay", { type: "income", start: "2027-03-01" }, { amount: 900 }), three, today)), "HDFC corrected 2027-03-10, adds 03-01: 900", "income as well");

  // Before corrections had a type of their own: income or an expense that is left out of reports. A deposit's payout looks the same.
  const inOldForm = (over: Partial<Transaction> = {}): Transaction[] => [corrected("2027-03-10", 75000, { type: "expense", excludeFromReports: true, lowersBalance: undefined, id: "old", ...over })];
  eq(brief(effect(rent(), inOldForm(), today)), "HDFC corrected 2027-03-10, adds 01-01 02-01 03-01: 75000", "one in the old form");
  eq(brief(effect(rent(), inOldForm({ type: "income", note: "FD settled: SBI" }), today)), "", "a deposit's payout isn't one");
  eq(brief(effect(rent(), inOldForm({ type: "income" }), today, undefined, { holdingEvents: [{ id: "e", holdingId: "h", type: "sell", date: "2027-03-10", units: 1, price: 1, txnId: "old" }] as unknown as PortfolioState["holdingEvents"] })), "", "nor what a sale paid out");

  // Nothing to ask about.
  for (const [why, book] of [
    ["no correction", []],
    ["one from before the first payment", [corrected("2026-12-31", 5)]],
    ["one on another account", [corrected("2027-03-10", 75000, { accountId: "icici" })]],
    ["one for reporting only, which moves no balance", [corrected("2027-03-10", 75000, { excludeFromBalance: true })]],
  ] as [string, Transaction[]][]) {
    const e = effect(rent(), book, today);
    eq(`${brief(e)}|${isAskedFirst(e)}|${e.adds.length}`, "|false|3", why);
  }

  // The opening balance and a correction: the later day says what the balance has, and on one day the correction.
  eq(brief(effect(rent("2026-09-01"), [corrected("2026-10-01", 25000)], today)).split(", ")[0], "HDFC corrected 2026-10-01", "a correction on the opening balance's own day has the payment of that day");
  eq(brief(effect(rent("2026-09-01"), three, today)), "HDFC corrected 2027-03-10, adds 09-01 10-01 11-01 12-01 01-01 02-01 03-01: 175000", "one from before the opening balance too is named once");
  const openedLater = effect(rent(), [corrected("2027-02-01", 5)], today, undefined, { accounts: [{ ...hdfc, openingBalanceDate: "2027-02-15" }] });
  eq(`${brief(openedLater)}|${openedLater.startWith}`, "HDFC opened 2027-02-15, adds 01-01 02-01: 50000|2027-03-01", "an opening balance of a later day counts and not the correction");
  const from0 = [{ ...hdfc, openingBalance: 0, openingBalanceDate: "2027-03-09" }];
  eq(`${brief(effect(rent(), [], today, undefined, { accounts: from0 }))}|${brief(effect(rent(), three, today, undefined, { accounts: from0 }))}`, "|HDFC corrected 2027-03-10, adds 01-01 02-01 03-01: 75000", "an opening balance of 0 says nothing, and a correction on that account does");

  // One with payments. 10,000 less three of 649 is 8,053. The bank took 699 each time and had 7,903: corrected by 150.
  const day = "2027-02-10";
  const plain = [{ ...hdfc, openingBalance: 10000, openingBalanceDate: undefined }, icici];
  const was = rule("netflix", { name: "Netflix", start: "2026-12-05" });
  const paid = (r: RecurringRule, dues: string[], over: (due: string) => Partial<Transaction> = () => ({})): Transaction[] =>
    dues.map((due) => writtenByApp(entry(`${r.id}:${due}`, { date: due, amount: r.terms[0]!.amount, note: r.name, updatedAt: "", ...over(due) }), `${due}T08:00:00.000Z`));
  const months = ["2026-12-05", "2027-01-05", "2027-02-05"];
  const book = [...paid(was, months), corrected("2027-02-10", 150)];
  const more = { accounts: plain };
  const termsFrom = (from: string, over: Partial<RecurringRule["terms"][number]>): RecurringRule => {
    const next = { ...was.terms[0]!, ...over, from };
    return { ...was, terms: from === was.start ? [next] : [was.terms[0]!, next] };
  };
  const dearer = termsFrom("2026-12-05", { amount: 699 });
  const b = effect(dearer, book, day, was, more);
  eq(brief(b), "HDFC corrected 2027-02-10, changes 12-05 01-05 02-05: 150", "a new price from an earlier payment on: only the difference");
  eq(`${accountBalances(plain, book).get("hdfc")} ${balance(dearer, book, b, "hdfc", plain)}`, "7903 7753", "by which the balance is off then");
  ok(isAskedFirst(b), "Save asks first here too");
  eq(
    `${askTitle(b)} ${said(b)}`,
    "Is the balance right already? This changes 3 payments that were due by Feb 10, 2027, when HDFC's balance was corrected: Dec 5, 2026, Jan 5, 2027 and Feb 5, 2027. If the balance is right as it is, it is wrong by ₹150 after saving. If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.",
    "in words",
  );
  eq(`${b.startWith}|${startNote(b)}`, "2027-03-05|If you start with the payment of Mar 5, 2027, the ones before it stay as they are.", "and what to start with instead");
  const draft = { ...pickFrom({ type: "expense", name: was.name, every: was.every, start: was.start, end: "", amount: "", accountId: "", personId: "", members: [], from: "", typed: [] }, "2026-12-05", was, { accounts: plain, people: [{ id: "asha", name: "Asha" }] }), amount: "699", typed: ["amount"] } as RuleDraft;
  const later = ruleFrom(pickFrom(draft, b.startWith!, was, { accounts: plain, people: [{ id: "asha", name: "Asha" }] }), { id: was.id, accounts: plain, was, recorded: true, today: day })!;
  const thenOn = effect(later, book, day, was, more);
  eq(`${later.terms.map((t) => `${t.from} ${t.amount}`).join()}|${thenOn.change.length}|${isAskedFirst(thenOn)}`, "2026-12-05 649,2027-03-05 699|0|false", "with that nothing recorded changes, the new price is kept, and nothing is asked");
  const inJanuary = effect(dearer, [...paid(was, months), corrected("2027-01-10", 100)], day, was, more);
  eq(`${brief(inJanuary)}|${inJanuary.startWith}`, "HDFC corrected 2027-01-10, changes 12-05 01-05: 100|2027-02-05", "the one of February is from after the correction, so it can start with that");
  eq(brief(effect(termsFrom("2027-03-05", { amount: 699 }), book, day, was, more)), "", "a new price from the next payment on changes nothing recorded");
  eq(brief(effect(termsFrom("2026-12-05", { categoryId: "fun", personId: "ravi" }), book, day, was, more)), "", "another category and another person move no balance");
  eq(brief(effect({ ...was, name: "Netflix HD" }, book, day, was, more)), "", "nor does another name");
  const byHand = (due: string): Partial<Transaction> => (due === "2027-01-05" ? { importedAs: ["import:txn:hdfc|1"] } : due === "2027-02-05" ? { amount: 700, updatedBy: "asha" } : {});
  const kept = [...paid(was, months, byHand).map((t) => (t.date === "2027-02-05" ? { ...t, author: undefined, updatedAt: "2027-02-06T08:00:00.000Z" } : t)), corrected("2027-02-10", 150)];
  eq(brief(effect(dearer, kept, day, was, more)), "HDFC corrected 2027-02-10, changes 12-05: 50", "one that the bank's file confirmed stays as it is, and so does one changed by hand");

  // Another account from the first payment on: 3 x 649 = 1,947 come back to the one and go from the other.
  const moved = termsFrom("2026-12-05", { accountId: "icici" });
  const both = [...book, corrected("2027-01-31", 40, { accountId: "icici" })];
  eq(brief(effect(moved, both, day, was, more)), "HDFC corrected 2027-02-10, changes 12-05 01-05 02-05: 1947 | ICICI corrected 2027-01-31, changes 12-05 01-05: 1298", "each account by its own correction");
  eq(brief(effect(moved, book, day, was, more)), "HDFC corrected 2027-02-10, changes 12-05 01-05 02-05: 1947", "or only the one that was corrected");
  const intoOpened = effect(moved, paid(was, months), day, was, { accounts: [plain[0]!, { ...icici, openingBalance: 5000, openingBalanceDate: "2027-01-01" }] });
  eq(
    `${brief(intoOpened)}|${intoOpened.startWith}|${askTitle(intoOpened)} ${said(intoOpened)}`,
    "ICICI opened 2027-01-01, changes 12-05: 649|2027-01-05|Is it in the balance already? This moves 1 payment to ICICI from before its opening balance of Jan 1, 2027: Dec 5, 2026. It is probably in that balance already, and would count twice.",
    "one that goes to an account whose opening balance is from after it",
  );
  eq(brief(effect(dearer, paid(was, months), day, was, { accounts: [{ ...plain[0]!, openingBalanceDate: "2027-01-01" }] })), "", "a new price for one from before the opening balance isn't new there");

  // A correction from long before the last year, for one that is older.
  const since25 = rule("old", { name: "Gym", start: "2025-01-05" });
  const early = [...paid(since25, ["2025-01-05", "2025-02-05", "2025-03-05"]), corrected("2025-02-20", 9)];
  eq(brief(effect({ ...since25, terms: [{ ...since25.terms[0]!, amount: 700 }] }, early, day, since25, { accounts: [icici, { ...hdfc, openingBalance: 0 }] })).split(" | ")[0], "HDFC corrected 2025-02-20, changes 01-05 02-05: 102", "an old correction is found, though only a year of the other entries is looked at");

  // What an edit adds: a later last day, and payments that couldn't be added.
  const ended = { ...was, end: "2026-12-31" };
  const longer = effect(was, [...paid(was, ["2026-12-05"]), corrected("2027-02-10", 1298)], day, ended, more);
  eq(`${brief(longer)}|${longer.startWith}|${startNote(longer)}`, "HDFC corrected 2027-02-10, adds 01-05 02-05: 1298|undefined|If one of them counts twice after saving, delete the one that is too many. It doesn't come back.", "a later last day adds them, whatever payment the change starts with");
  const waits = rule("netflix", { name: "Netflix", start: "2026-12-05" }, { accountId: "gone" });
  eq(brief(effect(was, [corrected("2027-02-10", 1947)], day, waits, more)), "HDFC corrected 2027-02-10, adds 12-05 01-05 02-05: 1947", "those that waited for another account");
  // 3 x 49 less for those that are recorded, and two of 600 more: 1,200 - 147.
  const cheaper = { ...termsFrom("2026-12-05", { amount: 600 }), end: undefined };
  const addsToo = effect(cheaper, [...paid(was, months), corrected("2027-04-10", 1298)], "2027-04-10", { ...was, end: "2027-02-28" }, more);
  eq(
    `${brief(addsToo)}|${addsToo.startWith}|${askTitle(addsToo)} ${said(addsToo)}|${startNote(addsToo)}`,
    `HDFC corrected 2027-04-10, adds 03-05 04-05, changes 12-05 01-05 02-05: 1053|undefined|Are they in the balance already? HDFC's balance was corrected on Apr 10, 2027, and this moves it up to that day: Added: Mar 5, 2027 and Apr 5, 2027; Changed: Dec 5, 2026, Jan 5, 2027 and Feb 5, 2027. If the balance is right as it is, it is wrong by ₹1,053 after saving.${OUT}|If one of them counts twice after saving, delete the one that is too many. It doesn't come back.`,
    "some are added and others change: one figure for the account",
  );
  // The one that is added is from after the correction. "Start with" would add it at the old price.
  const addsLater = effect({ ...dearer, end: undefined }, [...paid(was, ["2026-12-05"]), corrected("2026-12-20", 50)], "2027-01-10", ended, more);
  eq(`${brief(addsLater)}|${addsLater.adds.map((t) => `${t.date} ${t.amount}`).join()}|${addsLater.startWith}`, "HDFC corrected 2026-12-20, changes 12-05: 50|2027-01-05 699|undefined", "no other start for a change that adds a payment, wherever that one is");

  // It goes on on a day when one is due, and the balance was corrected that day.
  const paused = { ...was, pauses: [{ from: "2027-01-01" }] };
  const goesOn = (on: string, more2: Transaction[]): string => resumeNote(paused, { accounts: plain, recurring: [paused], holdingEvents: [] }, [...paid(was, ["2026-12-05"]), ...more2], on);
  eq(goesOn("2027-02-05", [corrected("2027-02-05", 1298)]), "The payment of today is added then. HDFC's balance was corrected on Feb 5, 2027: if it has that payment already, wait until Feb 6, 2027.", "today's payment is added, and the balance may have it");
  eq(resumeNote(paused, { accounts: [{ ...plain[0]!, openingBalanceDate: "2027-02-06" }], recurring: [paused], holdingEvents: [] }, paid(was, ["2026-12-05"]), "2027-02-05"), "", "an opening balance of the day after isn't a correction, and waiting a day doesn't help there");
  eq(`${goesOn("2027-02-05", [corrected("2027-02-04", 1298)])}|${goesOn("2027-02-06", [corrected("2027-02-06", 1298)])}|${goesOn("2027-02-05", [])}`, "||", "not when it was corrected before, when none is due, or without a correction");

  // The questions over the entries.
  const on = correctedOn([...both, ...inOldForm({ accountId: "visa" })], accounts, []);
  eq([...on].map((x) => x.join(" ")).sort().join(), "hdfc 2027-02-10,icici 2027-01-31,visa 2027-03-10", "the day of each account's last correction");
  const [payment] = paid(was, ["2027-02-05"]);
  const visa: Account = { ...icici, id: "visa", name: "Visa", type: "creditcard" };
  const books = (transactions: Transaction[], over: Partial<Account> = {}): PortfolioState => ({ accounts: [{ ...plain[0]!, ...over }, icici, visa], transactions, recurring: [was], holdingEvents: [], people: [{ id: "asha", name: "Asha" }], categories: [], settings: {}, fx: { base: "INR", rates: { INR: 1 } } }) as unknown as PortfolioState;
  const noteFor = (over: Partial<Transaction>, by = books(both), text = ""): string => `${balanceNotes(by, day)("a", [{ now: { ...payment!, ...over } }], '"No, add it"')}${text}`;
  eq(noteFor({}), ` HDFC's balance was corrected on Feb 10, 2027. If it is right as it is, "No, add it" makes it wrong by ₹649.`, "what an answer does to a balance that was corrected after it");
  eq(balanceNotes(books(both), day)("a", [{ was: payment }], '"Delete it"'), ` HDFC's balance was corrected on Feb 10, 2027. If it is right as it is, "Delete it" makes it wrong by ₹649.`, "deleting one too");
  ok(noteFor({ date: "2027-02-10" }) !== "", "also for one of the very day of the correction, which has it");
  eq(`${noteFor({ date: "2027-02-11" })}|${noteFor({ accountId: "visa" })}|${noteFor({ excludeFromBalance: true })}|${noteFor({}, books(paid(was, months)))}`, "|||", "nothing for one from after it, on another account, for reporting only, or without a correction");
  ok(noteFor({}, books(both, { interest: { ratePct: 6, frequency: "quarterly" } as unknown as Account["interest"] })).endsWith("makes it wrong by about ₹649."), "with interest it is about that much, as that changes a little too");
  const blockedBy = (r: RecurringRule, ...dues: string[]) => ({ rule: r, accountId: "hdfc", why: "archived" as const, dues });
  eq(blockedText(blockedBy(was, "2027-03-05"), books(both, { archived: true })), "Netflix: the payment of Mar 5, 2027 isn't added, as HDFC is archived. Unarchive it under Manage, or stop Netflix.", "one that waits for an archived account");
  /** What waits for HDFC on 10 March, and what unarchiving it does to its balance. */
  const waitingWith = (more: Transaction[], ...others: RecurringRule[]): string => {
    const shut = { ...books([...paid(was, ["2026-12-05"]), ...more], { archived: true }), recurring: [was, ...others] };
    const waiting = planRecurring(shut.recurring, shut.accounts, shut.transactions, "2027-03-10", shut).blocked.flatMap((b) => b.dues.map((due) => due.slice(5)));
    return `${waiting.join(" ")}|${unarchivingNote(balanceNotes(shut, "2027-03-10"), shut, "2027-03-10", "hdfc")}`;
  };
  const inFebruary = corrected("2027-02-10", 1298);
  eq(waitingWith([inFebruary]), "01-05 02-05 03-05| HDFC's balance was corrected on Feb 10, 2027. If it is right as it is, unarchiving HDFC makes it wrong by ₹1,298.", "two of three were due by then");
  eq(waitingWith([inFebruary], rule("gym", { start: "2027-02-05" }, { amount: 100 })).split("wrong by ")[1], "₹1,398.", "with what another recurring one adds then");
  eq(waitingWith([corrected("2027-01-04", 649)]), "01-05 02-05 03-05|", "and none of those was");
  const typed = (date: string): Transaction => entry(`typed ${date}`, { date, amount: 649, note: "Films" });
  eq(waitingWith([inFebruary, typed("2027-02-04")]).split("wrong by ")[1], "₹649.", "one of the two looks like an entry: that is asked about then, and not added");
  eq(waitingWith([inFebruary, typed("2027-01-04"), typed("2027-02-04")]), "01-05 02-05 03-05|", "both do: nothing moves");
  const elsewhere = waitingWith([inFebruary, corrected("2027-02-10", 5, { accountId: "icici" })], rule("water", { start: "2027-02-05" }, { accountId: "icici" }));
  eq(elsewhere, waitingWith([inFebruary]), "nor is one that the app is about to add to another account, corrected as well");
  eq(waitingWith([corrected("2027-02-10", 5, { accountId: "icici" })]), "01-05 02-05 03-05|", "another account's correction is nothing to it");
  ok(/unless that is 0, and the ones due by the day its balance was last corrected/.test(RECURRING_HELP.start) && [RECURRING_HELP.from, RECURRING_HELP.questions].every((text) => /balance was corrected/.test(text)), "the help says when it asks");
}

section("[recurring] a card that auto-pay settles, and a balance that was corrected since");
{
  // The statement closes on the 20th and HDFC pays it on the 5th. Three bills of 100 were paid, so it has 9,700. The bank
  // took 649 more for Netflix each time, and has 7,753.
  const today = "2027-03-10";
  const hdfc: Account = { id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha", openingBalance: 10000 };
  const visa: Account = { id: "visa", name: "Visa", type: "creditcard", currency: "INR", personId: "asha", autopay: { fromAccountId: "hdfc", statementDay: 20, dueDay: 5, dueNextMonth: true, since: "2026-12-01" } };
  const accounts = [hdfc, visa];
  const fx: FxTable = { base: "INR", rates: { INR: 1 } };
  const state = (transactions: Transaction[], over: Partial<PortfolioState> = {}): PortfolioState =>
    ({ accounts, transactions, recurring: [], holdings: [], holdingEvents: [], people: [{ id: "asha", name: "Asha" }], categories: [], settings: {}, fx, ...over }) as unknown as PortfolioState;
  const stamp = { updatedAt: "2027-03-10T08:00:00.000Z" };
  /** With what the app does by itself: the payments that are due, and then the bills. */
  const then = (s: PortfolioState): Transaction[] => withDuePayments(s.accounts, withDueRecurring(s.recurring, s.accounts, s.transactions, today, stamp.updatedAt, s)?.transactions ?? s.transactions, today, s.fx, stamp);
  const shops = ["2026-12-10", "2027-01-10", "2027-02-10"].map((date, i) => entry(`shop ${i}`, { date, accountId: "visa" }));
  const corrected = (accountId: string, amount: number, date = today): Transaction => entry(`corrected ${accountId} ${date}`, { date, type: "correction", lowersBalance: true, accountId, amount, note: "Balance correction" });
  const has = (list: Transaction[], id: string): number => accountBalances(accounts, list, fx).get(id)!;
  const netflix = rule("netflix", { name: "Netflix", start: "2026-12-05" }, { accountId: "visa" });
  /** What the form says, and by how much each balance really moves once it is saved. */
  const saved = (r: RecurringRule, s: PortfolioState, was?: RecurringRule): { e: ReturnType<typeof effectOf>; says: string; does: string } => {
    const e = effectOf(r, s, entriesFor(s.transactions, was, today), today, was);
    const [a, b] = [then(s), then({ ...s, recurring: [r] })];
    const by = (id: string): number => has(b, id) - has(a, id);
    return {
      e,
      says: e.before.map((x) => `${x.account} ${x.off}${x.bills.map((c) => ` ${c.card} ${c.more ? "more" : "less"} ${c.days.map((d) => d.slice(5)).join(" ")}`)}`).join(" | "),
      does: `${by("hdfc")} ${by("visa")}`,
    };
  };
  const bank = [...then(state(shops)), corrected("hdfc", 1947)];
  eq(`${has(bank, "hdfc")} ${has(bank, "visa")}`, "7753 0", "as the bank and the card have it");

  const a = saved(netflix, state(bank));
  eq(`${a.does}|${a.says}|${a.e.before[0]?.dues.join()}`, "-1947 -649|HDFC 1947 Visa more 01-05 02-05 03-05|2026-12-05,2027-01-05,2027-02-05", "four payments on the card, and three of them are in bills that HDFC pays once more");
  const words = (e: ReturnType<typeof effectOf>): string => `${isAskedFirst(e) ? askTitle(e) : "-"} ${thereNotes(e).map((n) => `${n.title} ${n.items.join("; ")}. ${n.then}`).join(" / ")}`;
  eq(
    words(a.e),
    "Is the balance right already? Visa's auto-pay then takes more from HDFC, also in 3 payments by Mar 10, 2027, when HDFC's balance was corrected: Jan 5, 2027, Feb 5, 2027 and Mar 5, 2027. If the balance is right as it is, it is wrong by ₹1,947 after saving. If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.",
    "Save asks first, in words",
  );
  eq(`${a.e.startWith}|${startNote(a.e)}`, "2027-03-05|If you start with Mar 5, 2027, nothing is added before that day. The payment of Mar 5, 2027 is added at once.", "it can start with the one that no paid bill has");
  const fromMarch = saved({ ...netflix, start: "2027-03-05", terms: [{ ...netflix.terms[0]!, from: "2027-03-05" }] }, state(bank));
  eq(`${fromMarch.does}|${fromMarch.says}`, "0 -649|", "and then HDFC keeps what it has");

  // The card has one of 649 on it that no bill has yet, and was corrected by that. Auto-pay brings the other three.
  const both = [...bank, corrected("visa", 649)];
  const b = saved(netflix, state(both));
  eq(`${b.does}|${b.says}|${b.e.startWith}`, "-1947 -649|HDFC 1947 Visa more 01-05 02-05 03-05 | Visa 649|2027-04-05", "a card that was corrected is off by the one only, and not by all four");
  eq(
    words(b.e).split(" / ").pop(),
    "4 payments were due by Mar 10, 2027, when Visa's balance was corrected: Dec 5, 2026, Jan 5, 2027, Feb 5, 2027 and Mar 5, 2027. They are probably in that balance already, so adding them makes it wrong by ₹649, as auto-pay pays the rest. If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.",
    "which the text explains",
  );
  eq(words(b.e).split("then delete each").length - 1, 1, "what to do about a correction is said once for both accounts");

  // One with payments, and its price or its account changes from the first one on.
  const paid = then(state(shops, { recurring: [netflix] }));
  const change = (over: Partial<RecurringRule["terms"][number]>): RecurringRule => ({ ...netflix, terms: [{ ...netflix.terms[0]!, ...over }] });
  const dearer = saved(change({ amount: 699 }), state([...paid, corrected("hdfc", 150)], { recurring: [netflix] }), netflix);
  eq(`${dearer.does}|${dearer.says}|${dearer.e.startWith}`, "-150 -50|HDFC 150 Visa more 01-05 02-05 03-05|2027-03-05", "50 more in each of three bills");
  const cheaper = saved(change({ amount: 600 }), state([...paid, corrected("hdfc", 150)], { recurring: [netflix] }), netflix);
  eq(`${cheaper.does}|${cheaper.says}`, "147 49|HDFC 147 Visa less 01-05 02-05 03-05", "or less");
  const direct = saved(change({ accountId: "hdfc" }), state([...paid, corrected("hdfc", 150)], { recurring: [netflix] }), netflix);
  eq(`${direct.does}|${direct.says}`, "-649 649|HDFC 649 Visa less 01-05 02-05 03-05", "from the card to the account that pays it: four of 649 go, and the bills are 1,947 less");
  eq(
    words(direct.e).split(". If")[0],
    "Is the balance right already? HDFC's balance was corrected on Mar 10, 2027, and this moves it up to that day: Changed: Dec 5, 2026, Jan 5, 2027, Feb 5, 2027 and Mar 5, 2027; Visa's auto-pay takes less: Jan 5, 2027, Feb 5, 2027 and Mar 5, 2027",
    "both in one note, with one figure",
  );

  // Nothing moves there, so nothing is asked.
  const cards = (autopay?: Partial<NonNullable<Account["autopay"]>>, over: Partial<Account> = {}): Partial<PortfolioState> => ({ accounts: [{ ...hdfc, ...over }, { ...visa, autopay: autopay && { ...visa.autopay!, ...autopay } }] });
  for (const [why, r, s] of [
    ["a card without auto-pay", netflix, state([...shops, corrected("hdfc", 5)], cards())],
    ["auto-pay that starts with a later statement", netflix, state([...shops, corrected("hdfc", 5)], cards({ since: "2027-03-01" }))],
    ["payments that the person has linked to entries of their own", { ...netflix, settled: { "2026-12-05": "shop 0", "2027-01-05": "shop 1", "2027-02-05": "shop 2" } }, state(bank)],
    ["bills that a file of HDFC has: they were paid as they are", netflix, state(bank.map((t) => (t.type === "transfer" ? { ...t, importedAs: [`imptxn:hdfc:${t.date}|-100|card bill`] } : t)))],
  ] as [string, RecurringRule, PortfolioState][]) {
    const x = saved(r, s);
    eq(`${x.does.split(" ")[0]}|${x.says}|${isAskedFirst(x.e)}`, "0||false", why);
  }
  for (const [why, more] of [["without a correction", []], ["with one from before the first bill", [corrected("hdfc", 5, "2027-01-04")]]] as [string, Transaction[]][]) {
    const x = saved(netflix, state([...then(state(shops)), ...more]));
    eq(`${x.does}|${x.says}`, "-1947 -649|", `${why} the bills get higher, as they should`);
  }
  const oneInFile = saved(netflix, state(bank.map((t) => (t.date === "2027-01-05" && t.type === "transfer" ? { ...t, importedAs: ["imptxn:hdfc:2027-01-05|-100|card bill"] } : t))));
  eq(`${oneInFile.does}|${oneInFile.says}`, "-1947 -649|HDFC 1947 Visa more 02-05 03-05", "with the first bill in the file the next one takes what it lacks");
  // The bill of 20 January that a person dated 2 January, and HDFC corrected on the 4th.
  const early = then(state(shops)).map((t) => (t.id === "autopay:visa:2027-01-20" ? { ...t, date: "2027-01-02" } : t));
  eq(saved({ ...netflix, start: "2027-01-10", terms: [{ ...netflix.terms[0]!, from: "2027-01-10" }] }, state([...early, corrected("hdfc", 5, "2027-01-04")])).says, "HDFC 649 Visa more 01-02", "a bill that has an earlier day than what is in it");
  const offNow = saved(netflix, state(bank, cards()));
  eq(`${offNow.does}|${offNow.says}`, "-1947 -649|HDFC 1947 Visa more 01-05 02-05 03-05", "auto-pay that is off by now: the bills it paid follow the card still");
  const openedLater = saved(netflix, state(then(state(shops)), cards({}, { openingBalanceDate: "2027-02-10" })));
  eq(
    `${openedLater.does}|${openedLater.says}|${words(openedLater.e)}`,
    "-1947 -649|HDFC 1298 Visa more 01-05 02-05|Is the balance right already? Visa's auto-pay then takes more from HDFC, also in 2 payments from before its opening balance of Feb 10, 2027: Jan 5, 2027 and Feb 5, 2027. If the balance is right as it is, it is wrong by ₹1,298 after saving.",
    "an opening balance of a later day has the bills from before it as well",
  );
  const newPrice = saved(change({ amount: 699 }), state(paid, { ...cards({}, { openingBalanceDate: "2027-03-08" }), recurring: [netflix] }), netflix);
  eq(`${newPrice.does}|${newPrice.says}`, "-150 -50|", "a new price of ones from before it isn't asked about, as on the account itself");
  const cardOnly = saved(netflix, state([...then(state(shops)), corrected("visa", 649)]));
  eq(`${cardOnly.does}|${cardOnly.says}`, "-1947 -649|Visa 649", "only the card was corrected: the bills count for it, and nobody set HDFC's balance");
  // The card got 100 by hand and nothing was bought with it: the first bill is 549 and not 649. It was 100
  // ahead, and owes 649 then.
  const byHand = entry("by hand", { type: "transfer", date: "2026-12-15", transferToAccountId: "visa", amount: 100 });
  const ahead = saved(netflix, state([byHand, corrected("hdfc", 1847)]));
  eq(`${ahead.does}|${ahead.says}`, "-1847 -749|HDFC 1847 Visa more 01-05 02-05 03-05", "what a person paid for the card counts in the bills");
  const twins = { ...visa, id: "visa2", personId: "ravi" };
  eq(effectOf(netflix, state(bank, { accounts: [...accounts, twins], people: [{ id: "asha", name: "Asha" }, { id: "ravi", name: "Ravi" }] as PortfolioState["people"] }), entriesFor(bank, undefined, today), today).before[0]!.bills[0]!.card, "Visa · Asha", "of two with one name it says whose");

  // The questions over the entries, and what waits for an archived card.
  const [second] = paid.filter((t) => t.id === "recurring:netflix:2027-01-05");
  const note = (s: PortfolioState, c: { was?: Transaction; now?: Transaction }): string => balanceNotes(s, today)("a", [c], '"No, add it"');
  eq(note(state(bank), { now: second }), ` HDFC pays Visa's bills. Its balance was corrected on Mar 10, 2027. If it is right as it is, "No, add it" makes it wrong by ₹649.`, "an answer about a payment on a card");
  eq(note(state(both), { now: second }), note(state(bank), { now: second }), "that is in a bill is nothing to the card itself");
  const last = { ...second!, id: "recurring:netflix:2027-03-05", date: "2027-03-05" };
  eq(note(state(both), { now: last }), ` Visa's balance was corrected on Mar 10, 2027. If it is right as it is, "No, add it" makes it wrong by ₹649.`, "and one that is in none is nothing to HDFC");
  eq(note(state([...paid, corrected("hdfc", 5)]), { was: second }).split("wrong by ")[1], "₹649.", "deleting one");
  eq(note(state([...then(state(shops)), corrected("visa", 5, "2026-12-01")], cards({}, { openingBalanceDate: "2027-03-08" })), { now: second }), "", "an opening balance is no correction");
  // The statement of 20 March is due on 5 April. A person has paid that one early in the second book.
  const lunch = entry("lunch", { date: "2027-03-01", accountId: "visa", amount: 50 });
  const bills = (list: Transaction[], ...more: Transaction[]): string => paymentsChanged({ card: visa, entries: list }, { card: visa, entries: [...list, ...more] }, [hdfc], "2027-03-25", fx).map((x) => `${x.close} ${x.was?.amount ?? 0} ${x.now?.amount ?? 0}`).join(" | ");
  eq(bills(then(state(shops)), second!, lunch), "2027-01-20 100 749", "only the bills with another amount, and not one that isn't due yet");
  const next = { ...then(state(shops))[3]!, id: "autopay:visa:2027-03-20", date: "2027-04-05", amount: 100 };
  eq(bills([...then(state(shops)), entry("tea", { date: "2027-03-02", accountId: "visa" }), next], lunch), "2027-03-20 100 150", "one that is recorded already counts, also with a later day");
  const shut = state([shops[0]!, corrected("hdfc", 2047)], { accounts: [hdfc, { ...visa, archived: true }] });
  const unarchived = (more: Transaction[] = []): { says: string; by: number } => {
    const s = { ...shut, transactions: [...shut.transactions, ...more], recurring: [netflix] };
    return { says: unarchivingNote(balanceNotes(s, today), s, today, "visa"), by: has(then({ ...s, accounts }), "hdfc") - has(then(s), "hdfc") };
  };
  eq(unarchived().by, -2047, "three bills with 649 each, and the 100");
  eq(unarchived().says, " HDFC pays Visa's bills. Its balance was corrected on Mar 10, 2027. If it is right as it is, unarchiving Visa makes it wrong by ₹2,047.", "unarchiving the card: its bills are paid again, with the 100 that is on it too");
  const alike = unarchived(["2026-12-06", "2027-01-06", "2027-02-06", "2027-03-06"].map((date) => entry(`typed ${date}`, { date, accountId: "visa", amount: 649, note: "Films" })));
  eq(`${alike.by}|${alike.says.split("wrong by ")[1]}`, "-2047|₹2,047.", "all four are asked about then: the bills are for the entries that are there, and nothing is added to them");
}

section("[recurring] a balance corrected before the app has added what fell due");
{
  // Opened after 68 days: three payments of 649 were due, and the app hasn't added them yet. The bank has 8,053.
  const hdfc: Account = { id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha", openingBalance: 10000, openingBalanceDate: "2026-10-01" };
  const accounts: Account[] = [hdfc, { ...hdfc, id: "icici", name: "ICICI" }];
  const netflix = rule("netflix", { start: "2026-12-05" });
  const today = "2027-02-10";
  const book = (transactions: Transaction[] = [], over: { accounts?: Account[]; recurring?: RecurringRule[] } = {}) =>
    ({ accounts, recurring: [netflix], transactions, holdings: [], holdingEvents: [], people: [{ id: "asha", name: "Asha" }], categories: [], settings: {}, fx: { base: "INR", rates: { INR: 1 } }, ...over });
  const due = (state = book(), date = today, a = hdfc): Transaction[] => dueToCome(a, state, date, today);
  const days = (list: Transaction[]): string => list.map((t) => `${t.date} ${t.amount}`).join(", ");
  const has = (transactions: Transaction[]): number => balanceOn(hdfc, book(transactions), () => ({ base: "INR", rates: { INR: 1 } }), today);

  eq(days(due()), "2026-12-05 649, 2027-01-05 649, 2027-02-05 649", "the three that the app is about to add");
  eq(`${has([])} ${correctionAmount(has([]), 8053)}`, "10000 -1947", "without them a correction would take them off, and they would be added after that: 6,106");
  eq(`${has(due())} ${correctionAmount(has(due()), 8053)}`, "8053 0", "once they are in, there is nothing to correct");
  eq(days(due(book(due()))), "", "and nothing to wait for");
  eq(days(due(book(due().slice(0, 2)))), "2027-02-05 649", "two of them came from another device, under the same ids: only the third is waited for");
  eq([due(book(), "2027-01-05"), due(book(), "2027-01-04"), due(book(), "2026-12-04")].map((l) => l.length).join(), "2,1,0", "for an earlier day only what was due by then, that day included");
  eq(days(due(book(), today, accounts[1])), "", "not on another account");
  eq(days(due(book([entry("films", { date: "2027-02-04", amount: 649, note: "Films" })]))), "2026-12-05 649, 2027-01-05 649", "nor one that waits for an answer: it may never be added");
  eq(days(due(book([], { accounts: [{ ...hdfc, archived: true }] }))), "", "nor those that wait for an archived account");
  eq(days(due(book([], { recurring: [] }))), "", "nor anything without a recurring one");
}

section("[recurring] when the form says to update the other devices first");
{
  const drive = { folderId: "folder", folderName: "Family" };
  const says = (recurring: RecurringRule[], settings: Partial<PortfolioState["settings"]>): boolean => othersFirst({ recurring, settings: settings as PortfolioState["settings"] });
  ok(says([], { drive }), "the first one, with a folder that other devices may read");
  ok(!says([], {}) && !says([], { drive: { clientId: "x" } as PortfolioState["settings"]["drive"] }), "not without sync, nor before a folder is picked");
  ok(!says([rule("n")], { drive }), "not once there is one: the others have met it already");
  ok(!says([rule("n", { end: "2026-06-05" })], { drive }), "also when that one is stopped");
}

section("[recurring] what stopping one does");
{
  const today = "2026-12-28";
  const old = rule("n", { name: "Netflix", start: "2026-10-05" });
  const paid = ["2026-10-05", "2026-11-05", "2026-12-05"].map((date) => writtenByApp(entry(`${old.id}:${date}`, { date, amount: 649, note: "Netflix", updatedAt: "" }), "2026-12-05T08:00:00.000Z"));
  const stop = (last: string, entries: Transaction[] = paid, r = old): string => whatStoppingDoes(r, last, entries, today).join(" ");
  eq(stop(today), "Nothing is added after Dec 28, 2026. The recorded payments stay.", "today");
  eq(stop(today, []), "Nothing is added after Dec 28, 2026.", "one with no payments");
  eq(stop("2027-01-05"), "1 payment is still added until then: Jan 5, 2027. Nothing is added after Jan 5, 2027. The recorded payments stay.", "on the day of the next payment that one is still added");
  eq(stop("2027-02-28"), "2 payments are still added until then: Jan 5, 2027 and Feb 5, 2027. Nothing is added after Feb 28, 2027. The recorded payments stay.", "a later day");
  eq(stop("2027-12-31"), "12 payments are still added until then: Jan 5, 2027, Feb 5, 2027, Mar 5, 2027 and 9 more until Dec 5, 2027. Nothing is added after Dec 31, 2027. The recorded payments stay.", "a day far off: not all dates are told");
  eq(stop("2026-11-20"), "Nothing is added after Nov 20, 2026. 1 recorded payment is after that: Dec 5, 2026. It stays for now, and the app asks whether to delete it.", "a day before a recorded payment");
  eq(stop("2026-10-31"), "Nothing is added after Oct 31, 2026. 2 recorded payments are after that: Nov 5, 2026 and Dec 5, 2026. They stay for now, and the app asks whether to delete each of them.", "before two of them");
  eq(
    stop("2026-10-31", [paid[0]!, { ...paid[1]!, author: undefined }, paid[2]!]),
    "Nothing is added after Oct 31, 2026. 1 recorded payment is after that: Dec 5, 2026. It stays for now, and the app asks whether to delete it. 1 more after that stays, as you typed or changed it yourself or your bank's file has it: Nov 5, 2026.",
    "one that was changed by hand stays without a question",
  );
  eq(
    stop("2026-10-31", [paid[0]!, paid[1]!, entry("typed", { date: "2026-12-03", amount: 649 })], rule("n", { name: "Netflix", start: "2026-10-05", settled: { "2026-12-05": "typed" } })),
    "Nothing is added after Oct 31, 2026. 1 recorded payment is after that: Nov 5, 2026. It stays for now, and the app asks whether to delete it. 1 more after that stays, as you typed or changed it yourself or your bank's file has it: Dec 5, 2026.",
    "so does one that was typed by hand and is the same payment",
  );
  eq(stop("2027-01-20", paid, rule("n", { name: "Netflix", start: "2026-10-05", pauses: [{ from: "2026-12-20" }] })), "Nothing is added after Jan 20, 2027. The recorded payments stay.", "a paused one adds nothing until then either");
  eq(stop("2027-06-30", paid, rule("n", { name: "Netflix", start: "2026-10-05", end: "2027-01-31" })), "It ends on Jan 31, 2027 already. Edit it for a later day. 1 payment is still added until then: Jan 5, 2027. Nothing is added after Jan 31, 2027. The recorded payments stay.", "one that ends before that day isn't made longer");
}

section("[recurring] what is said once it is done");
{
  const today = "2026-12-28";
  const accounts: Account[] = [{ id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha" }];
  const known = { accounts, recurring: [] as RecurringRule[] };
  const old = rule("n", { name: "Netflix", start: "2026-10-05" });
  const pay = (r: RecurringRule, ...days: string[]): Transaction[] => days.map((date) => writtenByApp(entry(`${r.id}:${date}`, { date, amount: 649, note: r.name, updatedAt: "" }), "2026-12-05T08:00:00.000Z"));
  const paid = pay(old, "2026-10-05", "2026-11-05", "2026-12-05");
  const stopped = (last: string, entries = paid, r = old): string => stoppedText(r, last, entries, today);
  eq(stopped(today), "Netflix is stopped. Its payments stay.", "stopped today");
  eq(stopped("2026-10-31"), "Netflix is stopped. The app asks below whether to delete the 2 payments after Oct 31, 2026.", "with an earlier day it doesn't say that they stay");
  eq(stopped("2026-11-20"), "Netflix is stopped. The app asks below whether to delete the payment after Nov 20, 2026.", "one of them");
  eq(stopped("2026-11-20", [paid[0]!, paid[1]!, { ...paid[2]!, author: undefined }]), "Netflix is stopped. Its payments stay.", "one that was edited by hand stays, and nothing is asked");
  eq(stopped(today, []), "Netflix is stopped.", "none there");
  eq(stopped("2027-02-28"), "Netflix stops after Feb 28, 2027.", "a later day");

  // Going on, on a day it is due and on another one.
  const due = rule("n", { name: "Netflix", start: "2026-10-28", pauses: [{ from: "2026-11-01" }] });
  const goes = (r: RecurringRule, entries: Transaction[], again = false): string => resumedText(r, known, entries, today, again);
  eq(goes(due, pay(due, "2026-10-28")), "Netflix goes on. The payment of today, Dec 28, 2026, is added. The next one is on Jan 28, 2027.", "resumed on a due day: the payment of today is told");
  eq(goes({ ...due, start: "2026-10-05" }, pay(due, "2026-10-05")), "Netflix goes on. The next payment is on Jan 5, 2027.", "on another day only the next one");
  eq(goes(due, [...pay(due, "2026-10-28"), entry("typed", { date: "2026-12-27", amount: 649 })]), "Netflix goes on. A payment is due today, and the app asks below whether it is there already. The next one is on Jan 28, 2027.", "it looks to be there");
  eq(goes(rule("n", { name: "Netflix", start: "2026-10-28", end: "2026-11-30" }), pay(due, "2026-10-28", "2026-11-28"), true), "Netflix is active again. The payment of today, Dec 28, 2026, is added. The next one is on Jan 28, 2027.", "started again");

  const waited = rule("n", { name: "Netflix", start: "2026-08-28", pauses: [{ from: "2026-12-01" }] });
  eq(goes(waited, pay(waited, "2026-08-28", "2026-09-28")), "Netflix goes on. 3 payments are added, from Oct 28 to Dec 28, 2026. The next one is on Jan 28, 2027.", "with two that couldn't be added before the pause");
  ok(/A later day: [^.]*stays under Active/.test(RECURRING_HELP.last) && !/It moves to Stopped, on/.test(RECURRING_HELP.last), "the help of the last day: with a later one it doesn't move to Stopped yet");

  // Saved.
  const made = rule("n", { name: "Netflix", start: "2026-12-05" });
  const saved = (r: RecurringRule, entries: Transaction[], hidden = false, was?: RecurringRule): string => savedText(r, effectOf(r, known, entries, today, was), today, { hidden });
  const next = rule("n", { name: "Netflix", start: "2027-01-05" });
  eq(saved(next, []), "Netflix is saved.", "saved, with nothing added now");
  eq(saved(made, []), "Netflix is saved, and the payment of Dec 5, 2026 is added.", "one is");
  eq(saved(rule("n", { name: "Netflix", start: "2026-01-01" }), []), "Netflix is saved, and 12 payments are added, from Jan 1 to Dec 1, 2026.", "a year of them");
  eq(saved(rule("n", { name: "Netflix", start: "2025-12-29" }), []), "Netflix is saved, and 12 payments are added, from Dec 29, 2025 to Nov 29, 2026.", "over the end of a year");
  eq(saved({ ...old, end: undefined }, paid.slice(0, 1), false, { ...old, end: "2026-10-31" }), "Netflix is saved, and 2 payments are added, from Nov 5 to Dec 5, 2026.", "after a change that adds some");
  eq(saved(next, [], true), "Netflix is saved. It isn't in the list below: the owner or the account picked there leaves it out.", "the filter hides it");
  eq(saved(made, [entry("typed", { date: "2026-12-04", amount: 649 })]), "Netflix is saved. The app asks below whether the payment of Dec 5, 2026 is there already.", "a question came of it");
  eq(saved({ ...old, end: "2026-11-20" }, paid, false, old), "Netflix is saved. The app asks below whether to delete the payment after its last day.", "or one about a payment after its new end");
  eq(saved(rule("n", { name: "Netflix", start: "2027-01-05" }), [entry("typed", { date: "2027-01-04", amount: 649 })]), "Netflix is saved.", "not yet, when that day is still to come");

  const madeOf = (entries: Transaction[], hidden: boolean): string => savedText(made, effectOf(made, known, entries, today), today, { hidden, madeOf: true });
  eq(madeOf([], false), "Netflix is added every month from Dec 5, 2026 on. The payment of Dec 5, 2026 is added now. You find it under Recurring.", "made from an entry");
  eq(madeOf([], true), "Netflix is added every month from Dec 5, 2026 on. The payment of Dec 5, 2026 is added now. You find it under Recurring, once you pick all owners and all accounts there.", "with a filter there that leaves it out");
  const world = { accounts, people: [{ id: "asha", name: "Asha" }, { id: "ravi", name: "Ravi" }] as PortfolioState["people"] };
  eq(`${isLeftOut(made, world, {}, today)} ${isLeftOut(made, world, { owners: only("asha") }, today)} ${isLeftOut(made, world, { owners: only("ravi") }, today)}`, "false false true", "is it left out");

  // On the form of a payment.
  const early = pay(old, "2026-12-29")[0]!;
  const note = (r: RecurringRule, t: Transaction): string => deletingText(r, t, today);
  const tomorrow = rule("n", { name: "Netflix", start: "2026-10-29" });
  eq(note(tomorrow, early), "When you delete it, it doesn't come back. The later ones are still added.", "dated tomorrow it counts as due, so it doesn't come back");
  eq(note(rule("n", { name: "Netflix", start: "2026-10-30" }), pay(old, "2026-12-30")[0]!), "Its day is still to come: when you delete it, the app adds it again on that day.", "two days ahead it does");
  eq(note(rule("n", { name: "Netflix", start: "2026-10-30", end: "2026-12-01" }), pay(old, "2026-12-30")[0]!), "When you delete it, it doesn't come back. Netflix is stopped, so nothing more is added.", "but not of one that is stopped");
  eq(note({ ...tomorrow, pauses: [{ from: "2026-12-20" }] }, paid[0]!), "When you delete it, it doesn't come back. Netflix is paused, so nothing more is added until you resume it.", "nor are later ones added while it is paused");
  eq(note({ ...tomorrow, settled: { "2026-12-29": "typed" } }, entry("typed", { date: "2026-12-31" })), "When you delete it, it doesn't come back. The later ones are still added.", "an entry of the person's own that is its payment");

  // The question about one that was added before it was stopped and started again.
  const price2 = (from: string, amount: number): RecurringRule["terms"][number] => ({ from, amount, accountId: "hdfc", personId: "asha" });
  const like = (amount: number, note?: string): Parameters<typeof askText>[0] => ({ rule: rule("nf", { name: "Netflix", start: "2026-10-05" }), due: "2026-12-05", payment: entry("p", { date: "2026-12-05", amount: 649 }), alike: entry("a", { date: "2026-12-07", amount, note }) });
  eq(askText(like(649, "NETFLIX COM"), "HDFC", today, accounts), 'There is an entry already: "NETFLIX COM", ₹649 on Dec 7, 2026, HDFC. If it is the same, nothing is added for Dec 5, 2026.', "the question");
  eq(askText(like(699.5, "Netflix"), "HDFC", today, accounts), 'There is an entry already, with another amount: "Netflix", ₹699.50 on Dec 7, 2026, HDFC. The app would add ₹649. If it is the same, nothing is added for Dec 5, 2026, and your entry keeps its ₹699.50.', "with another amount: both are named, and what yes does");
  eq(sameText(like(649), "2026-12-28", accounts), "Netflix: nothing is added for Dec 5, 2026, as your entry is that payment.", "after yes");
  eq(sameText(like(699.5), "2026-12-28", accounts), "Netflix: nothing is added for Dec 5, 2026, as your entry is that payment. It keeps its ₹699.50. The next one, on Jan 5, 2027, is still ₹649: change it under Recurring if the price has changed.", "with another amount: the next one too");
  eq(sameText({ ...like(699.5), rule: rule("nf", { name: "Netflix", start: "2026-10-05", terms: [price2("2026-10-05", 649), price2("2027-01-05", 699.5)] }) }, "2026-12-28", accounts), "Netflix: nothing is added for Dec 5, 2026, as your entry is that payment. It keeps its ₹699.50.", "not when the next one has that price already");
  eq(sameText({ ...like(699.5), rule: rule("nf", { name: "Netflix", start: "2026-10-05", end: "2026-12-05" }) }, "2026-12-28", accounts), "Netflix: nothing is added for Dec 5, 2026, as your entry is that payment. It keeps its ₹699.50.", "nor when there is no next one");
  const other = { ...like(699.5, "Netflix"), entry: entry("a", { date: "2026-12-07", amount: 699.5, note: "Netflix" }) };
  eq(thereNotes({ there: [{ due: other.due, entry: other.entry, asked: true, amount: 649 }], before: [] })[0]!.items.join(), 'For Dec 5, 2026: "Netflix" of Dec 7, 2026, ₹699.50 instead of ₹649', "in the form too");

  const stray = strayText({ rule: old, due: "2026-11-05", entry: paid[1]!, why: "paused" }, today, accounts);
  const bank = entry("other", { date: "2026-12-07", amount: 699, note: "NETFLIX.COM" });
  const said2 = (why: "alike" | "same", other: Transaction, of = paid[2]!, by = accounts): string => strayText({ rule: old, due: "2026-12-05", entry: of, why, other }, today, by);
  eq(said2("alike", bank), "Both are in your entries, and both count now. If they are the same payment, the one the app added is deleted and the other one stays as it is.", "two that may be one: what yes does");
  // The bank's file has the app's one, and the same payment was typed by hand: the typed one takes the bank's row over.
  const inBank = { ...paid[2]!, importedAs: ["x"] };
  const takesOver = (stays: string): string => `Both are in your entries, and both count now. The app's one is in your bank's file too. If your entry is the same payment, the app's one is deleted, and your entry stays as it is${stays} and stands for the bank's row from then on. If your entry is another payment, say No, or the bank's payment is missing.`;
  eq(said2("alike", { ...bank, amount: 649 }, inBank), takesOver(""), "one that the bank's file has too: what yes does, and what a wrong yes would do");
  eq(said2("alike", bank, inBank), takesOver(", with its ₹699,"), "with another amount: the one that stays is named");
  eq([{ ...bank, id: "x" }, { ...bank, importedAs: ["y", "x"] }].map((t) => said2("alike", t, inBank) === said2("alike", bank)).join(), "true,true", "two that are the same row of the file, from two devices: none is missing after yes");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: inBank, why: "alike", other: { ...bank, amount: 649 } }, today, accounts), "Netflix: the payment that the app added for Dec 5, 2026 is deleted, as your entry of Dec 7, 2026 is the same. It stands for the bank's row from now on.", "after yes: what became of the bank's row");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: inBank, why: "alike", other: bank }, today, accounts), "Netflix: the payment that the app added for Dec 5, 2026 is deleted, as your entry of Dec 7, 2026 is the same. It stands for the bank's row from now on. It keeps its ₹699. The next one, on Jan 5, 2027, is still ₹649: change it under Recurring if the price has changed.", "with another amount");
  eq(said2("same", { ...bank, amount: 649 }), 'On another device you said that another entry is this payment, so it is there twice: "NETFLIX.COM", ₹649 on Dec 7, 2026.', "one that is there twice");
  eq(said2("same", entry("autopay:card:2026-12-05", { date: "2026-12-05", type: "transfer", amount: 900 })), "The card's auto-pay records this payment too, ₹900 on Dec 5, 2026, so it is there twice.", "or by a card's auto-pay: nobody said anything");
  eq(said2("same", bank, { ...paid[2]!, note: "With Ravi", categoryId: "fun", author: undefined }).split(". ").pop(), "What you changed in this one would go with it: the note and category.", "and what of the person's own goes with it");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: paid[2]!, why: "alike", other: { ...bank, amount: 649 } }, today, accounts), "Netflix: the payment that the app added for Dec 5, 2026 is deleted, as your entry of Dec 7, 2026 is the same.", "after yes");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: paid[2]!, why: "alike", other: bank }, today, accounts), "Netflix: the payment that the app added for Dec 5, 2026 is deleted, as your entry of Dec 7, 2026 is the same. It keeps its ₹699. The next one, on Jan 5, 2027, is still ₹649: change it under Recurring if the price has changed.", "with another amount");
  eq([paid[2]!, bank, entry("imptxn:hdfc:1", {}), { ...bank, importedAs: ["x"] }, entry("autopay:card:2026-12-05", {})].map((t) => originText(t, accounts)).join(" | "), "added by the app | typed by hand | from a file | typed by hand, and in a file too | recorded by the card's auto-pay", "where each came from");
  eq([{ ...paid[2]!, importedAs: ["x"] }, { ...paid[2]!, importedAs: ["x"], author: undefined }].map((t) => originText(t, accounts)).join(" | "), "added by the app, and in a file too | added by the app and changed by you, and in a file too", "one of the app's that a file has as well");
  // The app added 649, the bank's file has 700, and the person corrected the app's entry to 700: name, amount and day are the same.
  const mine = (over: Partial<Transaction> = {}): Transaction => ({ ...paid[2]!, amount: 700, author: undefined, updatedAt: "2026-12-10T08:00:00.000Z", ...over });
  const inFile = entry("imptxn:hdfc:9", { date: "2026-12-05", amount: 700, note: "Netflix" });
  const two = { rule: old, due: "2026-12-05", entry: mine(), why: "alike" as const, other: inFile };
  eq(bothTexts(two, () => "HDFC", accounts).join(" / "), '"Netflix", ₹700 on Dec 5, 2026, HDFC, added by the app and changed by you / "Netflix", ₹700 on Dec 5, 2026, HDFC, from a file', "which one is which");
  const goesWith = (over: Partial<Transaction>): string | undefined => strayText({ ...two, entry: mine(over) }, today, accounts).split("stays as it is.")[1];
  eq(goesWith({}), " What you changed in the app's one would go with it: the amount.", "its amount goes");
  eq(goesWith({ amount: 649, note: "With Ravi", categoryId: "fun", date: "2026-12-07" }), " What you changed in the app's one would go with it: the date, note and category.", "or the date, the note and the category");
  eq(strayText({ ...two, entry: paid[2]! }, today, accounts), said2("alike", bank), "nothing is said of one that nobody changed");
  eq(strayText({ ...two, rule: { ...old, name: "Netflix HD" }, entry: { ...paid[2]!, importedAs: ["x"] } }, today, accounts), takesOver(", with its ₹700,"), "nor of one with the name that the rule had before, also when a file has it");
  eq(alikeText(two, today, accounts), "Netflix: the payment that the app added for Dec 5, 2026 is deleted, as your entry of Dec 5, 2026 is the same. It keeps its ₹700. The next one, on Jan 5, 2027, is still ₹649: change it under Recurring if the price has changed.", "after yes: the next one still has the old price, though both had 700");
  // A card's bill that auto-pay records: both go on, so the card says how to end that.
  const blue: Account = { id: "card", name: "Blue Card", type: "creditcard", currency: "INR", personId: "asha", autopay: { fromAccountId: "hdfc", statementDay: 20, dueDay: 5 } };
  const auto = entry("autopay:card:2026-11-20", { date: "2026-12-05", type: "transfer", transferToAccountId: "card", amount: 649, note: "Statement auto-pay" });
  const billed = { rule: old, due: "2026-12-05", payment: entry("p", { date: "2026-12-05", amount: 649 }), alike: auto };
  const with2 = [...accounts, blue];
  const ends = " Auto-pay goes on with the next bills by itself, so stop Netflix under Recurring, or they can count twice. The app asks only when the two look alike.";
  eq(askText(billed, "HDFC", today, with2), `There is an entry already: "Statement auto-pay", ₹649 on Dec 5, 2026, HDFC, recorded by Blue Card's auto-pay. If it is the same, nothing is added for Dec 5, 2026.${ends}`, "asked before it is added");
  eq(sameText(billed, today, with2), `Netflix: nothing is added for Dec 5, 2026, as Blue Card's auto-pay recorded it.${ends}`, "after yes");
  eq(said2("alike", auto, paid[2]!, with2), `Both are in your entries, and both count now. If they are the same payment, the recurring one is deleted and auto-pay's stays.${ends}`, "both are there: the app added both, so it says which one goes");
  eq(said2("alike", auto, inBank, with2), `Both are in your entries, and both count now. The recurring one is in your bank's file too. If auto-pay's is the same payment, the recurring one is deleted, and auto-pay's stays as it is and stands for the bank's row from then on. If auto-pay's is another payment, say No, or the bank's payment is missing.${ends}`, "and when the bank's file has the recurring one");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: inBank, why: "alike", other: auto }, today, with2), `Netflix: the recurring payment for Dec 5, 2026 is deleted, as Blue Card's auto-pay recorded it. Auto-pay's stands for the bank's row from now on.${ends}`, "after yes");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: inBank, why: "alike", other: { ...bank, id: "x", amount: 649 } }, today, accounts), "Netflix: the payment that the app added for Dec 5, 2026 is deleted, as your entry of Dec 7, 2026 is the same.", "no word of the row when the other one is that row");
  eq(alikeText({ rule: old, due: "2026-12-05", entry: paid[2]!, why: "alike", other: auto }, today, with2), `Netflix: the recurring payment for Dec 5, 2026 is deleted, as Blue Card's auto-pay recorded it.${ends}`, "after yes");
  eq(said2("same", auto, paid[2]!, with2), `Blue Card's auto-pay records this payment too, ₹649 on Dec 5, 2026, so it is there twice.${ends}`, "both again after an import");
  eq(originText(auto, with2), "recorded by Blue Card's auto-pay", "named in the list of both too");
  eq(sameText({ ...billed, rule: { ...old, end: "2026-12-05" } }, today, with2), "Netflix: nothing is added for Dec 5, 2026, as Blue Card's auto-pay recorded it.", "one that has ended doesn't need to be stopped");
  eq(sameText(billed, today, [...accounts, { ...blue, autopay: undefined }]), "Netflix: nothing is added for Dec 5, 2026, as Blue Card's auto-pay recorded it.", "nor when auto-pay is off by now");
  eq(sameText({ ...billed, alike: { ...auto, amount: 700 } }, today, [...accounts, { ...blue, autopay: undefined }]), "Netflix: nothing is added for Dec 5, 2026, as Blue Card's auto-pay recorded it. It keeps its ₹700. The next one, on Jan 5, 2027, is still ₹649: change it under Recurring if the price has changed.", "then its amount matters");
  eq(stray, "Netflix was paused or stopped on that day, so nothing was due.", "true for a pause and for a stop");
}

section("[recurring] a file that has the payment on another day");
{
  const nf = { entry: entry("e", { date: "2027-01-15", amount: 25000 }), name: "Rent", ahead: true };
  const row = entry("imptxn:hdfc:1", { date: "2027-01-27", amount: 25000, note: "NEFT R SHARMA" });
  const says = (...list: Parameters<typeof notInFileText>[0][number][]): string => notInFileText(list).map((b) => [b.title, ...b.lines, b.advice].join(" | ")).join(" || ");
  eq(says({ ...nf, row }), "On another day in this file: Rent, ₹25,000 on Jan 15, 2027 | The file has NEFT R SHARMA, ₹25,000 on Jan 27, 2027. | If the two are one payment, both would count. Untick that row further down, and your entry stays.", "the same amount: not to change it to what it is, and no new price");
  const two = says({ ...nf, row }, { ...nf, name: "Gym", row });
  ok(two.startsWith("On another day in this file: 2 recurring payments | Rent, ₹25,000 on Jan 15, 2027. The file has NEFT R SHARMA") && two.endsWith("| If two of them are one payment, both would count. Untick the file's row further down, and your entry stays."), "two of them");
  eq(notInFileText([{ ...nf, row: { ...row, amount: 26000 } }, { ...nf, row }, { ...nf, row, here: true }, nf]).map((b) => b.title).join(" / "), "Maybe here twice: Rent, ₹25,000 on Jan 15, 2027 / On another day in this file: Rent, ₹25,000 on Jan 15, 2027 / Not in this file: 2 recurring payments", "a box for each thing to do");
  ok(says({ ...nf, row: { ...row, amount: 26000 } }).includes("Change your entry to ₹26,000 under Transactions first"), "with another amount as before");
}

section("[recurring] rows of a file that look like entries: how far off their days are");
{
  const pairs = (...days: [string, string][]) => days.map(([row, stored]) => ({ row: entry("r", { date: row }), stored: entry("s", { date: stored }) }));
  eq(daysText(pairs(["2027-01-05", "2027-01-05"], ["2027-02-05", "2027-02-05"])), "the days are the same too", "all on the same day");
  eq(daysText(pairs(["2027-01-05", "2027-01-05"], ["2027-02-09", "2027-02-05"])), "the days are close", "four days at most, as for entries that no recurring one added");
  eq(daysText(pairs(["2027-01-06", "2027-01-05"], ["2027-03-10", "2027-03-01"], ["2027-02-10", "2027-02-05"])), "the days are up to 9 apart", "the furthest of them: Mar 1 to 10");
  eq(daysText(pairs(["2027-02-22", "2027-03-01"])), "the days are 7 apart", "one alone, and before its day: Feb 22 to Mar 1");
  eq(daysText(pairs(["2027-01-10", "2027-01-05"])), "the days are 5 apart", "from five on");
  ok(!RECURRING_HELP.questions.includes("some days later"), "the help doesn't say that the bank is always the later one");
}

section("[recurring] what a rule points at is in use");
{
  const r = rule("rent", { name: "Rent", terms: [{ from: "2026-01-05", amount: 20000, accountId: "hdfc", personId: SHARED, sharedWith: ["asha", "ravi"], categoryId: "home" }, { from: "2026-06-05", amount: 21000, accountId: "icici", personId: "meera" }] });
  const state = { accounts: [], holdings: [], transactions: [], categories: [], people: [], recurring: [r] } as unknown as PortfolioState;
  const used = (kind: "person" | "account" | "category", id: string): string => referenceSummary(state, kind, id).summary;
  eq(used("account", "hdfc"), "1 recurring payment (Rent)", "the account it was paid from first");
  eq(used("account", "icici"), "1 recurring payment (Rent)", "and the one it is paid from now");
  eq(used("account", "sbi"), "", "not another one");
  eq(`${used("person", "asha")}|${used("person", "meera")}|${used("person", "kiran")}`, "1 recurring payment (Rent)|1 recurring payment (Rent)|", "people, also one of a split");
  eq(used("category", "home"), "1 recurring payment (Rent)", "the category");
  ok(currencyInUse(state, { id: "hdfc", currency: "INR" }) && !currencyInUse(state, { id: "sbi", currency: "INR" }), "so its account's currency stays");
}

section("[recurring] named in the windows of a merge");
{
  const records: Record<string, Record<string, unknown>> = {
    accounts: { hdfc: { id: "hdfc", name: "HDFC", currency: "INR", personId: "asha" } },
    people: { asha: { id: "asha", name: "Asha" }, ravi: { id: "ravi", name: "Ravi" } },
    categories: { fun: { id: "fun", name: "Fun" } },
  };
  const record = ((collection: string, id: string) => records[collection]?.[id]) as RecordResolver;
  const ctx = { record, name: makeNameResolver(record) };
  const r = rule("n", {
    name: "Netflix",
    start: "2026-10-05",
    end: "2027-10-05",
    terms: [
      { from: "2026-10-05", amount: 649, accountId: "hdfc", personId: "asha", categoryId: "fun" },
      { from: "2027-03-05", amount: 1799.5, accountId: "hdfc", personId: SHARED, sharedWith: ["asha", "ravi"] },
    ],
    pauses: [{ from: "2026-11-01", to: "2026-11-30" }, { from: "2026-12-20" }],
    settled: { "2026-11-05": "", "2026-12-05": "typed" },
  });
  const shown = (field: keyof RecurringRule, of: RecurringRule = r): string => showValue(field, of[field], of, ctx);
  eq(describe("recurring", r, ctx), "Netflix · ₹1,799.50 every month · split between Asha, Ravi", "which one it is: what it is by its last terms");
  eq(`${label("recurring", 1)}|${collectionLabel("recurring")}`, "recurring payment|recurring payments", "what they are called");
  eq(shown("every"), "every month", "how often");
  eq(`${shown("start")}|${shown("end")}|${shown("end", rule("m"))}`, "Oct 5, 2026|Oct 5, 2027|none", "days as elsewhere");
  eq(shown("terms"), "from Oct 5, 2026: ₹649, HDFC (INR · Asha), Asha, Fun; from Mar 5, 2027: ₹1,799.50, split between Asha, Ravi, no category", "each change with what it changes, and not what stays the same");
  eq(`${shown("pauses")}|${shown("pauses", rule("m"))}`, "Nov 1, 2026 to Nov 30, 2026; from Dec 20, 2026 on|none", "when it was paused");
  eq(shown("settled"), "Nov 5, 2026 deleted; Dec 5, 2026 is another entry", "payments that a person answered for");
  eq(describeChanges(["every", "start", "end", "terms", "pauses", "settled"]), "the interval, first payment, last payment, payment details, pauses and answers about single payments", "the fields by name");
  // Both are written again by the app after a load, each from something else.
  eq(writtenAgainNote("recurring:n:2026-11-05"), "(follows its recurring payment)", "a payment that nobody edited goes by its rule");
  eq(writtenAgainNote("autopay:card:2026-11-05"), "(auto-pay works this out again)", "a card's goes by its statement");
  const note = (id: string): string => deletionNote({ id, reason: "with", deletedOn: "there" }, 0, true);
  eq(note("recurring:n:2026-11-05"), "Suggested: keep it. It was deleted together with its recurring payment, which stays.", "a payment that comes back with its rule");
  ok(note("lot").includes("its investment, which stays"), "a lot still comes back with its investment");

  // A restore takes payments out that the rule in the backup has the app add again.
  const today = "2026-12-28";
  const inFile = rule("n", { name: "Netflix", start: "2026-10-05", settled: { "2026-12-05": "" } });
  const file: Record<string, Record<string, unknown>> = { ...records, recurring: { [inFile.id]: inFile } };
  const shown2 = ((collection: string, id: string) => file[collection]?.[id]) as RecordResolver;
  const again = (ids: string[], there: string[] = [], by = shown2): number => addedAgain(ids.map((id) => entry(id)), new Set(there), by, today);
  eq(again(["recurring:n:2026-10-05", "recurring:n:2026-11-05", "typed"]), 2, "two payments that were due, and not the entry typed by hand");
  eq(again(["recurring:n:2026-12-05"]), 0, "not one that the backup knows as deleted");
  eq(again(["recurring:n:2026-11-06", "recurring:n:2027-01-05"]), 0, "nor one of a day on which it isn't due, or not yet");
  eq(again(["recurring:n:2026-11-05"], ["recurring:n:2026-11-05"]), 0, "nor one that another device deleted");
  eq(again(["recurring:n:2026-11-05"], [], record), 0, "nor when the backup is from before it was made");
  eq(missingText(6, 0, "Replace with this backup", "backup"), "“Replace with this backup” deletes them here, and they can't be recovered from the app afterwards.", "none comes back: as before");
  eq(missingText(1, 0, "Replace with snapshot", "snapshot"), "“Replace with snapshot” deletes it here, and it can't be recovered from the app afterwards.", "one");
  eq(missingText(6, 6, "Replace with this backup", "backup"), "“Replace with this backup” deletes them here. They are recurring payments, and this backup has what they belong to, so the app adds them again by itself, as it is set there.", "all come back");
  eq(missingText(6, 2, "Replace with this backup", "backup"), "“Replace with this backup” deletes them here, and they can't be recovered from the app afterwards, except 2 recurring payments: this backup has what they belong to, so the app adds them again by itself, as it is set there.", "some do");
  eq(missingText(6, 1, "Replace with this backup", "backup"), "“Replace with this backup” deletes them here, and they can't be recovered from the app afterwards, except 1 recurring payment: this backup has what it belongs to, so the app adds it again by itself, as it is set there.", "one does");
}

done();
