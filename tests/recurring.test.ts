// Tests for recurring expenses and income (domain/recurring, domain/recurring-rules). Dates and figures
// were worked out by hand with a calendar, not with the code under test.

import { archivingStops, checkedRule, currencyHeld, namedByRules } from "../src/features/portfolio/domain/recurring-rules";
import {
  dueDates,
  goingOn,
  hasPayments,
  isRecurringTransaction,
  isUntouched,
  joinSettled,
  nextDue,
  parseRecurringId,
  pausedFrom,
  paymentOn,
  perMonth,
  planRecurring,
  recurringState,
  recurringTxnId,
  settledAs,
  stoppedAfter,
  termsOn,
  tidyPauses,
  withDueRecurring,
  withoutPayments,
} from "../src/features/portfolio/domain/recurring";
import type { Account, Category, Person, RecurringRule, Transaction } from "../src/features/portfolio/model/types";
import { editTime } from "../src/lib/sync/merge";
import { done, eq, near, ok, section } from "./_harness";

const AT = "2027-03-07T08:00:00.000Z";
const LATER = "2027-03-08T09:00:00.000Z";

const people: Person[] = [{ id: "asha", name: "Asha" }, { id: "ravi", name: "Ravi" }];
const accounts: Account[] = [
  { id: "hdfc", name: "HDFC", type: "bank", currency: "INR", personId: "asha" },
  { id: "icici", name: "ICICI", type: "bank", currency: "INR", personId: "ravi" },
  { id: "wise", name: "Wise", type: "bank", currency: "EUR", personId: "ravi" },
  { id: "old", name: "Old", type: "bank", currency: "INR", personId: "asha", archived: true },
];
const categories: Category[] = [{ id: "fun", name: "Entertainment" }];

const netflix = (more: Partial<RecurringRule> = {}): RecurringRule => ({
  id: "recurring:nf",
  name: "Netflix",
  type: "expense",
  currency: "INR",
  every: "month",
  start: "2027-01-05",
  terms: [{ from: "2027-01-05", amount: 649, accountId: "hdfc", personId: "ravi", categoryId: "fun" }],
  editedAt: "2027-01-01T00:00:00.000Z",
  ...more,
});
const entry = (id: string, date: string, more: Partial<Transaction> = {}): Transaction => ({ id, date, type: "expense", accountId: "hdfc", personId: "asha", amount: 649, currency: "INR", updatedAt: "2027-02-01T00:00:00.000Z", ...more });
const days = (r: Partial<RecurringRule>, upTo: string): string => dueDates(netflix(r), upTo).join(" ");
const dates = (list: readonly Transaction[]): string => list.map((t) => t.date).join(" ");
const refused = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return "(not refused)";
};

section("[recurring] the days on which it is due");
{
  eq(days({}, "2027-04-04"), "2027-01-05 2027-02-05 2027-03-05", "every month on the 5th, until the day before the next one");
  eq(days({}, "2027-04-05"), "2027-01-05 2027-02-05 2027-03-05 2027-04-05", "…and with it on its day");
  eq(days({}, "2027-01-04"), "", "nothing before the first one");
  eq(days({ start: "2027-01-31" }, "2027-06-30"), "2027-01-31 2027-02-28 2027-03-31 2027-04-30 2027-05-31 2027-06-30", "the 31st: the last day of a shorter month, and the 31st again after it");
  eq(days({ start: "2027-12-30" }, "2028-03-30"), "2027-12-30 2028-01-30 2028-02-29 2028-03-30", "the 30th in a leap year's February");
  eq(days({ every: "year", start: "2028-02-29" }, "2032-12-31"), "2028-02-29 2029-02-28 2030-02-28 2031-02-28 2032-02-29", "February 29 every year");
  eq(days({ every: "quarter", start: "2027-11-30" }, "2028-12-31"), "2027-11-30 2028-02-29 2028-05-30 2028-08-30 2028-11-30", "every 3 months from November 30");
  // December 25, 2026 is a Friday.
  eq(days({ every: "week", start: "2026-12-25" }, "2027-01-15"), "2026-12-25 2027-01-01 2027-01-08 2027-01-15", "every week across the new year");
  eq(days({ end: "2027-02-05" }, "2027-12-31"), "2027-01-05 2027-02-05", "stopped: the last day counts too");
  eq(days({ end: "2027-02-04" }, "2027-12-31"), "2027-01-05", "…and the day before leaves it out");
  eq(days({ end: "2026-12-31" }, "2027-12-31"), "", "stopped before the first one: none");
  eq(days({ pauses: [{ from: "2027-02-05", to: "2027-03-04" }] }, "2027-04-30"), "2027-01-05 2027-03-05 2027-04-05", "a pause, both ends included");
  eq(days({ pauses: [{ from: "2027-02-06", to: "2027-03-05" }] }, "2027-04-30"), "2027-01-05 2027-02-05 2027-04-05", "…and another one");
  eq(days({ pauses: [{ from: "2027-02-06" }] }, "2027-12-31"), "2027-01-05 2027-02-05", "still paused");
  eq(dueDates(netflix({ every: "week", start: "1950-01-06" }), "2027-01-01").length, 4018, "77 years of weeks (28,119 days, 4,017 weeks after the first)");
  eq(days({ start: "2027-13-40" }, "2027-12-31") + days({ every: "day" as never }, "2027-12-31"), "", "a damaged start, or a rhythm this version doesn't know: nothing");
}

section("[recurring] the next one, and whether it is active");
{
  eq(nextDue(netflix(), "2027-03-05"), "2027-04-05", "the day after one of them: the one after");
  eq(nextDue(netflix(), "2027-03-04"), "2027-03-05", "…and the day before: that one");
  eq(nextDue(netflix(), "2026-01-01"), "2027-01-05", "before the start: the first one");
  eq(nextDue(netflix({ end: "2027-04-30" }), "2027-04-05"), undefined, "none after the last one");
  eq(nextDue(netflix({ pauses: [{ from: "2027-04-01", to: "2027-05-31" }] }), "2027-03-05"), "2027-06-05", "the first after a pause that ends");
  eq(nextDue(netflix({ pauses: [{ from: "2027-04-06" }] }), "2027-03-05"), "2027-04-05", "paused from the day after: that one still comes");
  eq(nextDue(netflix({ pauses: [{ from: "2027-04-05" }] }), "2027-03-05"), undefined, "paused from that day: none");

  const today = "2027-03-07";
  eq(recurringState(netflix(), today), "active", "nothing said: active");
  eq(recurringState(netflix({ start: "2028-01-05" }), today), "active", "…also before it starts");
  eq(recurringState(netflix({ end: "2027-04-05" }), today), "active", "one more to come: active");
  eq(recurringState(netflix({ end: "2027-04-04" }), today), "stopped", "none to come: stopped, also with the end in some weeks");
  eq(recurringState(netflix({ end: "2027-03-07" }), today), "stopped", "stopped today: at once");
  eq(recurringState(netflix({ start: "2028-01-05", end: "2027-03-07" }), today), "stopped", "stopped before it started");
  eq(recurringState(netflix({ pauses: [{ from: "2027-03-08" }] }), today), "paused", "paused from tomorrow: paused");
  eq(recurringState(netflix({ pauses: [{ from: "2027-03-08" }], end: "2027-12-31" }), today), "paused", "paused, with an end that is far away: still paused");
  eq(recurringState(netflix({ pauses: [{ from: "2027-03-08" }], end: "2027-03-31" }), today), "stopped", "paused and then stopped: stopped");
  eq(recurringState(netflix({ pauses: [{ from: "2027-01-06", to: "2027-02-10" }] }), today), "active", "a pause that is over: active");
}

section("[recurring] pausing, going on and stopping");
{
  const r = netflix();
  const paused = pausedFrom(r, "2027-03-08");
  eq(JSON.stringify(paused.pauses), '[{"from":"2027-03-08"}]', "paused on March 7, from the 8th on");
  eq(JSON.stringify(goingOn(paused, "2027-03-07")), JSON.stringify(r), "resumed the same day: as if nothing had been");
  eq(JSON.stringify(goingOn(paused, "2027-03-08")), JSON.stringify(r), "…and the next day: no day was without");
  const on = goingOn(paused, "2027-05-05");
  eq(JSON.stringify(on.pauses), '[{"from":"2027-03-08","to":"2027-05-04"}]', "resumed on May 5: paused until the 4th");
  eq(dueDates(on, "2027-06-30").join(" "), "2027-01-05 2027-02-05 2027-03-05 2027-05-05 2027-06-05", "…so April is never added, and May's, due that day, is");
  const again = goingOn(pausedFrom(on, "2027-05-05"), "2027-06-10");
  eq(JSON.stringify(again.pauses), '[{"from":"2027-03-08","to":"2027-06-09"}]', "paused again on the day after the last pause: one pause");
  const stopped = stoppedAfter(r, "2027-03-07");
  eq(stopped.end, "2027-03-07", "stopped");
  eq(stoppedAfter(stopped, "2027-08-01").end, "2027-03-07", "stopping it again later moves nothing");
  eq(stoppedAfter(stopped, "2027-02-01").end, "2027-02-01", "…and earlier it does");
  const started = goingOn(stopped, "2027-07-20");
  eq(started.end, undefined, "started again: no end");
  eq(JSON.stringify(started.pauses), '[{"from":"2027-03-08","to":"2027-07-19"}]', "…and the time between is a pause");
  eq(dueDates(started, "2027-08-31").join(" "), "2027-01-05 2027-02-05 2027-03-05 2027-08-05", "…so April to July are never added");
  eq(JSON.stringify(goingOn(stopped, "2027-03-07")), JSON.stringify(r), "started again on the day it was stopped: as before");
  const both = goingOn(stoppedAfter(pausedFrom(r, "2027-02-10"), "2027-04-20"), "2027-07-20");
  eq(JSON.stringify([both.end, both.pauses]), '[null,[{"from":"2027-02-10","to":"2027-07-19"}]]', "paused, then stopped, then started again: one pause");
  eq(goingOn(pausedFrom(netflix({ end: "2027-12-31" }), "2027-03-08"), "2027-05-05").end, "2027-12-31", "resumed after a pause, a later end stays");
  eq(JSON.stringify(tidyPauses([{ from: "2027-05-01", to: "2027-05-31" }, { from: "2027-01-01", to: "2027-01-31" }, { from: "2027-02-01", to: "2027-02-10" }, { from: "2027-01-15", to: "2027-01-20" }, { from: "2027-09-02", to: "2027-09-01" }])), '[{"from":"2027-01-01","to":"2027-02-10"},{"from":"2027-05-01","to":"2027-05-31"}]', "in order, those that meet as one, and an empty one is none");
  eq(JSON.stringify(tidyPauses([{ from: "2027-05-01" }, { from: "2027-06-01", to: "2027-06-30" }])), '[{"from":"2027-05-01"}]', "nothing after a pause that is still on");
}

section("[recurring] what each payment is");
{
  const r = netflix({ terms: [{ from: "2027-01-05", amount: 649, accountId: "hdfc", personId: "ravi", categoryId: "fun" }, { from: "2027-03-05", amount: 699, accountId: "icici", personId: "shared", sharedWith: ["asha", "ravi"] }] });
  eq(termsOn(r, "2027-02-05").amount, 649, "the old price in February");
  eq(termsOn(r, "2027-03-05").amount, 699, "…the new one from March 5 on");
  eq(termsOn(r, "2026-12-05").amount, 649, "…and the first one for any day before");
  eq(JSON.stringify(paymentOn(r, "2027-02-05")), JSON.stringify({ id: "recurring:nf:2027-02-05", date: "2027-02-05", type: "expense", accountId: "hdfc", personId: "ravi", amount: 649, currency: "INR", categoryId: "fun", note: "Netflix", updatedAt: "" }), "an ordinary expense of Ravi from Asha's account, dated the day it is due");
  eq(JSON.stringify(paymentOn(r, "2027-03-05")), JSON.stringify({ id: "recurring:nf:2027-03-05", date: "2027-03-05", type: "expense", accountId: "icici", personId: "shared", sharedWith: ["asha", "ravi"], amount: 699, currency: "INR", note: "Netflix", updatedAt: "" }), "…split between two, without a category");
  eq(recurringTxnId("recurring:nf", "2027-02-05"), "recurring:nf:2027-02-05", "its id");
  eq(JSON.stringify(parseRecurringId("recurring:nf:2027-02-05")), '{"ruleId":"recurring:nf","due":"2027-02-05"}', "…read back");
  for (const id of ["t1", "recurring:nf", "recurring:nf:2027-02-30", "recurring:2027-02-05", "xrecurring:nf:2027-02-05", "autopay:c:2027-02-05", ""]) ok(parseRecurringId(id) === undefined, `"${id}" is no payment of a rule`);
  ok(hasPayments(r, [entry("recurring:nf:2027-02-05", "2027-02-05")]), "the rule has a payment");
  ok(!hasPayments(r, [entry("t1", "2027-02-05"), entry("recurring:nf2:2027-02-05", "2027-02-05")]), "…another rule's, or one typed by hand, isn't its own");
  near(perMonth(649, "month"), 649, 1e-12, "a month's price a month");
  near(perMonth(1200, "year"), 100, 1e-12, "a yearly bill of 1,200: 100 a month");
  near(perMonth(300, "quarter"), 100, 1e-12, "300 every 3 months: 100 a month");
  near(perMonth(30, "week"), 130, 1e-12, "30 a week: 52 of them are 1,560 a year, 130 a month");
}

/** Added by the app and never touched. */
const added = (r: RecurringRule, due: string): Transaction => withDueRecurring([{ ...r, start: due, end: due }], accounts, [], due, AT)!.transactions[0]!;

section("[recurring] what is added: each with the day it was due");
{
  const plan = planRecurring([netflix()], accounts, [], "2027-03-07");
  eq(dates(plan.toAdd), "2027-01-05 2027-02-05 2027-03-05", "opened on March 7 after three months: all three, dated the 5th");
  const due = withDueRecurring([netflix()], accounts, [], "2027-03-07", AT)!;
  eq(due.added.join(" "), "recurring:nf:2027-01-05 recurring:nf:2027-02-05 recurring:nf:2027-03-05", "their ids");
  ok(due.transactions.every((t) => t.updatedAt === AT && t.author === `app ${AT}` && editTime(t) === undefined && isUntouched(t) && isRecurringTransaction(t)), "written by the app: nobody's edit");
  eq(withDueRecurring([netflix()], accounts, due.transactions, "2027-03-07", LATER), undefined, "a second pass has nothing to do");
  eq(withDueRecurring([netflix()], accounts, due.transactions, "2027-04-04", LATER), undefined, "…nor any day before the next one");
  eq(withDueRecurring([netflix()], accounts, due.transactions, "2027-04-05", LATER)?.added.join(), "recurring:nf:2027-04-05", "…and on that day it adds one");
  const list = [entry("t1", "2027-02-20")];
  eq(withDueRecurring([netflix()], accounts, list, "2027-03-07", AT)!.transactions[0], list[0], "the entries that were there stay as they are");
  eq(planRecurring([], accounts, [entry("recurring:gone:2027-02-05", "2027-02-05")], "2027-03-07").strays.length, 0, "no rule, nothing to do");
  eq(dates(planRecurring([netflix({ type: "income", name: "Salary" })], accounts, [], "2027-01-31").toAdd), "2027-01-05", "income too");
  eq(planRecurring([netflix({ type: "income" })], accounts, [], "2027-01-31").toAdd[0]?.type, "income", "…as income");
}

section("[recurring] an untouched payment follows the rule, a touched one stays");
{
  const r = netflix();
  const three = withDueRecurring([r], accounts, [], "2027-03-07", AT)!.transactions;
  const dearer = netflix({ terms: [...r.terms, { ...r.terms[0]!, from: "2027-02-05", amount: 699 }] });
  const mine = three.map((t) => (t.date === "2027-03-05" ? { ...t, amount: 700, updatedAt: LATER } : t));
  const next = withDueRecurring([dearer], accounts, mine, "2027-03-07", LATER)!;
  eq(next.transactions.map((t) => t.amount).join(" "), "649 699 700", "699 from February 5 on: February changes, January's price is the old one, and March was changed by hand");
  eq(next.added.length, 0, "…nothing is added");
  eq(next.put.transactions.length, 1, "…and one is written");
  ok(isUntouched(next.transactions[1]!) && next.transactions[1]!.updatedAt === LATER, "…by the app again");
  const inFile = three.map((t) => (t.date === "2027-02-05" ? { ...t, importedAs: ["txn:hdfc:x"] } : t));
  eq(withDueRecurring([netflix({ terms: [{ ...r.terms[0]!, amount: 699 }] })], accounts, inFile, "2027-03-07", LATER)!.transactions.map((t) => t.amount).join(" "), "699 649 699", "one that the bank's file has too was really 649");
  const renamed = three.map((t) => ({ ...t, note: "Netflix" }));
  eq(withDueRecurring([netflix({ name: "Netflix HD" })], accounts, renamed, "2027-03-07", LATER), undefined, "a new name leaves the notes of old payments alone");
  const moved = withDueRecurring([netflix({ terms: [{ ...r.terms[0]!, accountId: "icici", categoryId: undefined, personId: "shared", sharedWith: ["asha", "ravi"] }] })], accounts, three, "2027-03-07", LATER)!;
  ok(moved.transactions.every((t) => t.accountId === "icici" && !("categoryId" in t) && t.personId === "shared" && t.sharedWith?.join() === "asha,ravi" && t.date === t.id.slice(-10) && t.note === "Netflix"), "the account, the owner, the split and the category follow, the date and the note stay");
  eq(withDueRecurring([netflix({ terms: [{ ...r.terms[0]!, accountId: "wise" }] })], accounts, three, "2027-03-07", LATER), undefined, "never onto an account in another currency");
  eq(withDueRecurring([netflix({ terms: [{ ...r.terms[0]!, accountId: "nowhere" }] })], accounts, three, "2027-03-07", LATER), undefined, "…or one that is gone");
  eq(withDueRecurring([r], accounts, three, "2027-03-07", LATER, { categories: [] })!.transactions.filter((t) => t.categoryId).length, 0, "a category that is gone goes from them");
}

section("[recurring] an entry that is there already is asked about, and nothing is added until then");
{
  const r = netflix({ start: "2027-02-05", terms: [{ from: "2027-02-05", amount: 649, accountId: "hdfc", personId: "ravi" }] });
  /** With this entry alone, is the payment of March 5 a question? */
  const asked = (t: Transaction, every: RecurringRule["every"] = "month"): boolean => planRecurring([{ ...r, start: "2027-03-05", every }], accounts, [t], "2027-03-10").asks.length === 1;
  for (const [says, t, is] of [
    ["the same day", {}, true],
    ["4 days before", { date: "2027-03-01" }, true],
    ["4 days after", { date: "2027-03-09" }, true],
    ["5 days before", { date: "2027-02-28" }, false],
    ["5 days after", { date: "2027-03-10" }, false],
    ["a cent more", { amount: 649.01 }, false],
    ["the same to the cent", { amount: 649.0000001 }, true],
    ["another account", { accountId: "icici" }, false],
    ["income", { type: "income" as const }, false],
    ["for reporting only", { excludeFromBalance: true }, false],
    ["another owner and category", { personId: "asha", categoryId: "fun" }, true],
  ] as [string, Partial<Transaction>, boolean][]) eq(asked(entry("t1", "2027-03-05", t)), is, `${says}: ${is ? "may be it" : "isn't"}`);
  eq(asked(entry("t1", "2027-03-09"), "week"), false, "every week: 4 days off is nearer to the next one");
  eq(asked(entry("t1", "2027-03-08"), "week"), true, "…3 days off is this one");
  eq(asked(entry("recurring:other:2027-03-05", "2027-03-05")), false, "another rule's payment never is");

  const typed = [entry("t1", "2027-02-06"), entry("t2", "2027-03-07")];
  const plan = planRecurring([r], accounts, typed, "2027-03-07");
  eq(plan.toAdd.length, 0, "typed by hand in February and March: nothing is added");
  eq(plan.asks.map((a) => `${a.due} ${a.alike.id} ${a.payment.amount}`).join(", "), "2027-02-05 t1 649, 2027-03-05 t2 649", "…each is a question about its own entry");
  eq(planRecurring([r], accounts, [entry("t1", "2027-02-04"), entry("t0", "2027-02-06"), entry("t2", "2027-02-08")], "2027-02-10").asks.map((a) => a.alike.id).join(), "t0", "the nearest one is asked about; of two as near the first by id");
  const answered = settledAs(settledAs(r, "2027-02-05", "t1", LATER), "2027-03-05", "t2", LATER);
  eq(JSON.stringify(answered.settled), '{"2027-02-05":"t1","2027-03-05":"t2"}', "answered: the same");
  eq(editTime(answered), Date.parse("2027-01-01T00:00:00.000Z"), "…which is no edit of the rule");
  const after = planRecurring([answered], accounts, typed, "2027-03-07");
  eq(after.toAdd.length + after.asks.length + after.strays.length, 0, "…then nothing is asked or added");
  eq(dates(planRecurring([answered], accounts, [typed[0]!], "2027-03-07").toAdd), "2027-03-05", "the entry is gone, as when an import is undone: due again");
  const deleted = settledAs(answered, "2027-03-05", "", LATER);
  eq(planRecurring([deleted], accounts, [typed[0]!], "2027-03-07").toAdd.length, 0, "deleted by the person: not");
  const both = planRecurring([settledAs(answered, "2027-03-05", "recurring:nf:2027-03-05", LATER)], accounts, typed, "2027-03-07");
  eq(`${dates(both.toAdd)} ${both.asks.length}`, "2027-03-05 0", "a payment beside that entry, as the person said, which went with a restore on another device: added, and not asked about again");
  // Two rules of 649 from the same account, one entry.
  const other = { ...r, id: "recurring:mx", name: "Max", start: "2027-02-06" };
  const two = planRecurring([other, r], accounts, [typed[0]!], "2027-02-10");
  eq(two.asks.map((a) => `${a.rule.name} ${a.alike.id}`).join(", "), "Netflix t1, Max t1", "two rules that it may be: both ask, and neither is added until it is said which");
  eq(planRecurring([other, settledAs(r, "2027-02-05", "t1", LATER)], accounts, [typed[0]!], "2027-02-10").toAdd.map((t) => t.note).join(), "Max", "…it was the first one: the other is added");
  eq(planRecurring([other, r], accounts, [typed[0]!, entry("t9", "2027-02-04")], "2027-02-10").asks.map((a) => `${a.rule.name} ${a.alike.id}`).join(", "), "Netflix t9, Max t1", "with two entries each asks about its own: t1 is of Max's own day, and t9 a day before Netflix's");
}

section("[recurring] entries that aren't due any more are asked about, never deleted");
{
  const r = netflix();
  const three = withDueRecurring([r], accounts, [], "2027-03-07", AT)!.transactions;
  const why = (rule: RecurringRule, list: Transaction[] = three, today = "2027-03-07"): string => planRecurring([rule], accounts, list, today).strays.map((s) => `${s.due} ${s.why}`).join(", ");
  eq(why(r), "", "none while all is as the rule says");
  eq(why(stoppedAfter(r, "2027-02-10")), "2027-03-05 stopped", "stopped in February: March's");
  eq(why(netflix({ pauses: [{ from: "2027-02-01", to: "2027-03-31" }] })), "2027-02-05 paused, 2027-03-05 paused", "paused for these months");
  eq(why(netflix({ settled: { "2027-02-05": "" } })), "2027-02-05 deleted", "deleted on another device");
  eq(why(netflix({ start: "2027-02-05" })), "2027-01-05 off", "the rule has none that day");
  eq(why(netflix({ settled: { "2027-02-05": "t1" } }), [...three, entry("t1", "2027-02-06")]), "2027-02-05 same", "said to be another entry, on another device: it is there twice");
  eq(why(netflix({ settled: { "2027-02-05": "t1" } })), "", "…that entry is gone: this is the payment");
  const april = [...three, added(r, "2027-04-05")];
  eq(why(r, april, "2027-04-03"), "2027-04-05 early", "dated the day after tomorrow, by a device with a wrong date");
  eq(why(r, april, "2027-04-04"), "", "dated tomorrow: another device can be there already, as in the east");
  eq(planRecurring([r], accounts, three, "2027-04-04").toAdd.length, 0, "…but here it isn't added before its day");
  eq(why(r, april, "2027-04-05"), "", "on its day it is as it should be");
  const touched = three.map((t) => ({ ...t, updatedAt: LATER }));
  eq(why(stoppedAfter(r, "2026-12-31"), touched), "", "one that a person saved is theirs");
  const again = withDueRecurring([stoppedAfter(r, "2027-02-10")], accounts, three, "2027-03-07", LATER);
  eq(again, undefined, "the app writes nothing about a stray");
}

section("[recurring] what can't be added says why");
{
  const waits = (r: RecurringRule, more = {}): string => planRecurring([r], accounts, [], "2027-03-07", { people, categories, ...more }).blocked.map((b) => `${b.why} ${b.accountId}: ${b.dues.join(" ")}`).join("; ");
  const on = (accountId: string): RecurringRule => netflix({ terms: [{ ...netflix().terms[0]!, accountId }] });
  eq(waits(netflix()), "", "nothing");
  eq(waits(on("nowhere")), "gone nowhere: 2027-01-05 2027-02-05 2027-03-05", "the account is gone: once, with its days");
  eq(waits(on("old")), "archived old: 2027-01-05 2027-02-05 2027-03-05", "archived");
  eq(waits(on("wise")), "currency wise: 2027-01-05 2027-02-05 2027-03-05", "in another currency by now");
  eq(waits(netflix(), { people: [people[0]!] }), "person hdfc: 2027-01-05 2027-02-05 2027-03-05", "the person is gone");
  eq(planRecurring([on("nowhere")], accounts, [], "2027-03-07").toAdd.length, 0, "…and nothing is added");
  const p = planRecurring([netflix()], accounts, [], "2027-01-10", { people, categories: [] });
  ok(p.toAdd.length === 1 && !("categoryId" in p.toAdd[0]!), "a category that is gone: added without it");
}

section("[recurring] a payment that an older version of the app deleted stays deleted");
{
  const r = netflix();
  const three = withDueRecurring([r], accounts, [], "2027-03-07", AT)!.transactions;
  const gone = (id: string, at: string): object => ({ settings: { deletions: [{ collection: "transactions", id, at }] } });
  const without = three.filter((t) => t.date !== "2027-02-05");
  const due = withDueRecurring([r], accounts, without, "2027-03-07", LATER, gone("recurring:nf:2027-02-05", "2027-02-20T10:00:00.000Z"))!;
  eq(due.added.length, 0, "deleted on February 20: not added again");
  eq(JSON.stringify(due.rules[0]!.settled), '{"2027-02-05":""}', "…and the rule says so from now on");
  eq(due.put.rules.length, 1, "…stored");
  eq(editTime(due.rules[0]!), Date.parse("2027-01-01T00:00:00.000Z"), "…which is no edit of it");
  const early = withDueRecurring([r], accounts, without, "2027-03-07", LATER, gone("recurring:nf:2027-02-05", "2027-01-20T10:00:00.000Z"))!;
  eq(early.added.join(), "recurring:nf:2027-02-05", "deleted in January, before it was due: it comes on its day");
}

section("[recurring] deleting a payment");
{
  const r = netflix({ settled: { "2027-03-05": "t9" } });
  const two = withDueRecurring([netflix()], accounts, [], "2027-02-10", AT)!.transactions;
  const t9 = entry("t9", "2027-03-06");
  const all = [...two, t9, entry("t1", "2027-02-20")];
  const says = (gone: string[], today = "2027-03-07", list = all, rule = r, by?: Map<string, string>): string => JSON.stringify(withoutPayments([rule], list, new Set(gone), today, LATER, by)[0]?.settled ?? null);
  eq(says(["t1"]), "null", "an entry of no rule: nothing to say");
  eq(says(["recurring:nf:2027-02-05"]), '{"2027-03-05":"t9","2027-02-05":""}', "its own: deleted");
  eq(says(["t9"]), '{"2027-03-05":""}', "one that is said to be its payment: deleted too");
  eq(says(["recurring:nf:2027-01-05", "recurring:nf:2027-02-05"]), '{"2027-03-05":"t9","2027-01-05":"","2027-02-05":""}', "two at once");
  eq(says(["recurring:nf:2027-02-05"], "2027-02-03"), "null", "dated the day after tomorrow by a wrong clock: it is still to come");
  eq(says(["recurring:nf:2027-02-05"], "2027-02-04"), '{"2027-03-05":"t9","2027-02-05":""}', "dated tomorrow: it isn't");
  const march = [...all, added(netflix(), "2027-03-05")];
  eq(says(["recurring:nf:2027-03-05"], "2027-03-07", march), "null", "there twice, and its own goes: the other one stays its payment");
  eq(says(["t9"], "2027-03-07", march), '{"2027-03-05":"recurring:nf:2027-03-05"}', "…or the other one goes: its own is the payment, and the rule says so");
  eq(JSON.stringify(withoutPayments([r], march, new Set(["t9"]), "2027-03-07", LATER)[0]!.resettled), '{"2027-03-05":2}', "…as its second word about that day");
  const itself = netflix({ settled: { "2027-02-05": "recurring:nf:2027-02-05" } });
  eq(says(["recurring:nf:2027-02-05"], "2027-03-07", all, itself), '{"2027-02-05":""}', "one that the rule names itself goes: deleted");
  eq(says(["recurring:nf:2027-02-05"], "2027-02-03", all, itself), "null", "…but not one that is still to come");
  eq(says(["t9"], "2027-03-07", all, r, new Map([["t9", "t1"]])), '{"2027-03-05":"t1"}', "one of two doubles goes: the one that stays is the payment");
}

section("[recurring] what two devices said about its payments, together");
{
  type Said = Record<string, string>;
  const join = (a?: Said, b?: Said, there?: string[], again: [number?, number?] = []) =>
    joinSettled({ id: "recurring:nf", settled: a, ...(again[0] ? { resettled: { d: again[0] } } : {}) }, { id: "recurring:nf", settled: b, ...(again[1] ? { resettled: { d: again[1] } } : {}) }, there && ((id) => there.includes(id)));
  const both = (a?: Said, b?: Said, there?: string[]): string => JSON.stringify(join(a, b, there).settled ?? null);
  eq(both(), "null", "neither said anything");
  eq(both({ a: "" }), '{"a":""}', "only one did");
  eq(both({ a: "t1" }, { a: "" }, ["t1"]) + both({ a: "" }, { a: "t1" }, ["t1"]), '{"a":""}{"a":""}', "deleted on one device counts for more than an entry that is there");
  eq(both({ "2027-02-05": "t1" }, { "2027-01-05": "" }), '{"2027-01-05":"","2027-02-05":"t1"}', "each about another day");
  eq(both({ d: "t1" }, { d: "" }) + both({ d: "" }, { d: "t1" }), '{"d":""}{"d":""}', "deleted wins");
  eq(both({ d: "t2" }, { d: "t1" }) + both({ d: "t1" }, { d: "t2" }), '{"d":"t1"}{"d":"t1"}', "two entries: the same one on both devices");
  eq(both({ d: "t2" }, { d: "t1" }, ["t2"]) + both({ d: "t1" }, { d: "t2" }, ["t2"]), '{"d":"t2"}{"d":"t2"}', "…the one that is there");
  const itself = "recurring:nf:d";
  /** Both ways round. Without an entry: it was said and taken back since. */
  const each = (a: string | undefined, m: number, b: string | undefined, n: number, there = ["t1"]): string => {
    const [x, y] = [a, b].map((id) => (id === undefined ? undefined : { d: id }));
    return [join(x, y, there, [m, n]), join(y, x, there, [n, m])].map((r) => `${r.settled?.d ?? "nothing"} ${r.resettled?.d}`).join(" | ");
  };
  eq(each("t1", 1, itself, 2), `${itself} 2 | ${itself} 2`, "the later word: a person said that both are payments");
  eq(each("t1", 3, itself, 2), "t1 3 | t1 3", "…and later than that, the other one again");
  eq(each("t1", 2, itself, 2), "t1 2 | t1 2", "said at once: the other one is the same payment, so not both");
  eq(each("t1", 1, itself, 1, []), `${itself} undefined | ${itself} undefined`, "…and when that one isn't here, its own, not none");
  eq(each("t1", 1, undefined, 2), "nothing 2 | nothing 2", "taken back by an undo, which is later: nothing is said any more");
  eq(each("t1", 3, undefined, 2), "t1 3 | t1 3", "…and said once more since");
  eq(each("t1", 2, undefined, 2), "t1 2 | t1 2", "taken back while the other device said it again: that one is the payment");
  eq(each("t1", 2, undefined, 2, []), "nothing 2 | nothing 2", "…but not when it isn't here");
  eq(each(itself, 2, undefined, 2), `${itself} 2 | ${itself} 2`, "…and when a person said there that both are payments, that holds");
  eq(each(undefined, 4, undefined, 2), "nothing 4 | nothing 4", "taken back on both, as often as was said");
  eq(each("", 1, itself, 2) + each("", 1, "t1", 3) + each("", 1, undefined, 2), " 2 |  2 3 |  3 2 |  2", "deleted wins, whatever came later");
  eq(each("t1", 1, "t1", 3), "t1 3 | t1 3", "the same word: as often as was said");
  eq(JSON.stringify([join({ d: "t1" }), join(undefined, { d: "t1" }, [], [undefined, 2])]), '[{"settled":{"d":"t1"}},{"settled":{"d":"t1"},"resettled":{"d":2}}]', "only one says anything: that, with how often");
  eq(JSON.stringify([join({ a: "t1" }, undefined, ["t1"], [undefined, 2]), join(undefined, undefined, [], [2])]), '[{"settled":{"a":"t1"},"resettled":{"d":2}},{"resettled":{"d":2}}]', "what was taken back is kept, also beside another day and when nothing else is said");
}

section("[recurring] what a rule has to say before it is stored");
{
  const known = { accounts, people, categories, transactions: [] as Transaction[] };
  const today = "2027-03-07";
  const no = (more: Partial<RecurringRule>, was?: RecurringRule, transactions: Transaction[] = []): string => refused(() => checkedRule(netflix(more), was, { ...known, transactions }, today));
  const terms = (t: object): Partial<RecurringRule> => ({ terms: [{ ...netflix().terms[0]!, ...t }] });
  eq(JSON.stringify(checkedRule(netflix({ name: " Netflix " }), undefined, known, today)), JSON.stringify(netflix()), "stored as it is, without the blanks around its name");
  eq(no({ name: "  " }), "Give it a name.", "no name");
  eq(no({ id: "nf" }) + no({ id: "recurring:" }), "This isn't a recurring payment.This isn't a recurring payment.", "an id that isn't one of these");
  for (const amount of [0, -5, NaN, Infinity]) eq(no(terms({ amount })), "Type the amount of one payment, above 0.", `an amount of ${amount}`);
  eq(no({ start: "2027-02-30" }), "Type the day of the first payment.", "no such day");
  eq(no({ start: "2026-03-06" }), "The first payment can be a year back at most. Add older ones by hand.", "more than a year back");
  eq(no({ start: "2026-03-07" }), "(not refused)", "a year back");
  eq(no({ start: "2020-01-05", name: "Netflix HD" }, netflix({ start: "2020-01-05" })), "(not refused)", "an older one that is there can be changed");
  eq(no({ end: "2027-01-04" }), "The last payment is before the first one.", "the end before the start");
  eq(no({ end: "2027-02-30" }), "Type the day of the last payment.", "no such day");
  eq(no({ end: "2026-12-31" }, netflix()), "(not refused)", "…which is how one that hasn't started yet is stopped");
  eq(no(terms({ accountId: "nowhere" })), "The account of Netflix was deleted. Pick another one.", "no account");
  eq(no(terms({ accountId: "wise" })), "Wise is in EUR and Netflix is in INR. Pick an account in INR.", "another currency");
  eq(no(terms({ accountId: "old" })), "Old is archived. Pick another account for Netflix, or unarchive it under Manage.", "archived");
  eq(no({ ...terms({ accountId: "old" }), end: "2027-03-01" }), "(not refused)", "…which doesn't matter once it is stopped");
  eq(no({ terms: [{ ...netflix().terms[0]!, accountId: "old" }, { ...netflix().terms[0]!, from: "2027-03-05" }] }), "(not refused)", "…or for payments that are over");
  eq(no({ terms: [netflix().terms[0]!, { ...netflix().terms[0]!, from: "2027-08-05", accountId: "old" }] }), "Old is archived. Pick another account for Netflix, or unarchive it under Manage.", "…but does for one from August on");
  eq(no(terms({ personId: "meera" })), "A person of Netflix was deleted. Pick another one.", "no such person");
  eq(no(terms({ personId: "shared", sharedWith: ["asha", "meera"] })), "A person of Netflix was deleted. Pick another one.", "…in the split");
  eq(no(terms({ personId: "shared", sharedWith: ["asha"] })), "Pick at least two people for the split.", "a split of one");
  eq(no(terms({ personId: "shared" })), "(not refused)", "shared by all");
  eq(no(terms({ categoryId: "gone" })), "The category of Netflix was deleted. Pick another one.", "no such category");
  const paid = [entry("recurring:nf:2027-01-05", "2027-01-05")];
  const fixed = "Netflix has payments on record, so how often it is due, its first payment, its currency and whether it is an expense stay as they are. Stop it and add another one instead.";
  for (const change of [{ every: "year" as const }, { start: "2027-01-06" }, { type: "income" as const }, { currency: "EUR", ...terms({ accountId: "wise" }) }]) {
    eq(no(change, netflix(), paid), fixed, `${Object.keys(change)[0]} once there is a payment`);
    eq(no(change, netflix(), [entry("t1", "2027-01-05")]), "(not refused)", "…and before that it can change");
  }
  const sorted = checkedRule(netflix({ terms: [{ ...netflix().terms[0]!, from: "2027-05-05", amount: 699 }, { ...netflix().terms[0]!, from: "2026-01-01" }] }), undefined, known, today);
  eq(sorted.terms.map((t) => `${t.from} ${t.amount}`).join(", "), "2027-01-05 649, 2027-05-05 699", "prices in order, the first from the start");
}

section("[recurring] what a rule names is in use");
{
  const r = netflix({ terms: [{ from: "2027-01-05", amount: 649, accountId: "hdfc", personId: "ravi", categoryId: "fun" }, { from: "2027-03-05", amount: 649, accountId: "icici", personId: "shared", sharedWith: ["asha", "ravi"] }] });
  const rent = netflix({ id: "recurring:rent", name: "Rent", terms: [{ from: "2027-01-05", amount: 20000, accountId: "icici", personId: "ravi" }] });
  eq(namedByRules([r, rent], { accountId: "hdfc" }), "The recurring payment Netflix uses this account. Pick another account in it first, for all payments.", "its account, of earlier payments too");
  eq(namedByRules([r, rent], { accountId: "icici" }), "The recurring payments Netflix and Rent use this account. Pick another account in them first, for all payments.", "an account of two");
  eq(namedByRules([r], { personId: "asha" }), "The recurring payment Netflix uses this person. Pick someone else in it first, for all payments.", "someone in its split");
  eq(namedByRules([r, rent], { categoryId: "fun" }), "The recurring payment Netflix uses this category. Pick another category in it first, for all payments.", "its category");
  eq(namedByRules([r, rent], { accountId: "wise" }) ?? namedByRules([rent], { personId: "asha" }), undefined, "nothing names these");
  eq(namedByRules(["A", "B", "C", "D"].map((name) => ({ ...rent, name })), { accountId: "icici" })?.slice(0, 56), "The recurring payments A, B and 2 more use this account.", "more than three: the first two by name");
  eq(archivingStops([r], "hdfc", "2027-03-07"), undefined, "an account of earlier payments can be archived");
  eq(archivingStops([r], "icici", "2027-03-07"), "The recurring payment Netflix still uses this account. Pick another account in it, or stop it, first.", "…that of the next one can't");
  eq(archivingStops([r], "icici", "2027-02-07"), "The recurring payment Netflix still uses this account. Pick another account in it, or stop it, first.", "…nor one from next month on");
  eq(archivingStops([pausedFrom(rent, "2027-03-08")], "icici", "2027-03-07"), "The recurring payment Rent still uses this account. Pick another account in it, or stop it, first.", "…nor of a paused one");
  eq(archivingStops([stoppedAfter(rent, "2027-03-07")], "icici", "2027-03-07"), undefined, "stopped today: it can, today");
  eq(currencyHeld([r], accounts[0]!), undefined, "the currency as it is");
  eq(currencyHeld([r], { ...accounts[0]!, currency: "EUR" }), "The recurring payment Netflix uses this account in INR, so its currency can't change. Pick another account in it first, for all payments.", "another one");
  eq(currencyHeld([{ ...r, end: "2027-02-01" }], { ...accounts[0]!, currency: "EUR" }), "The recurring payment Netflix uses this account in INR, so its currency can't change. Pick another account in it first, for all payments.", "…also when it is stopped: its payments are in the old one");
}

done();
