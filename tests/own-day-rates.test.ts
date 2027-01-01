// One exchange-rate rule for what came in and went out (B07): the monthly chart, the category list, the
// ledger totals and "This month" convert each entry at the rate of its own day. Figures worked out by hand.

import { creditedInterest, interestInYear, withInterest } from "../src/features/portfolio/domain/account-view";
import { makeFxAt, ownDayRates } from "../src/features/portfolio/domain/fx-history";
import { categoryTotals, flowSummary, monthlyTotals } from "../src/features/portfolio/domain/transactions";
import type { FxRateSnapshot, Transaction } from "../src/features/portfolio/model/types";
import { rebase, tryConvert, type FxTable } from "../src/lib/money/currency";
import { done, eq, near, ok, section } from "./_harness";

const TODAY = "2026-03-20";
const day = (date: string, rates: Record<string, number>): FxRateSnapshot => ({ id: `fx-${date}`, date, base: "USD", rates: { USD: 1, ...rates } });
/** What one US dollar was: 80 rupees from 10 January, 100 from 10 February, 120 from 1 March. */
const RATES = [day("2026-01-10", { INR: 80, EUR: 0.8 }), day("2026-02-10", { INR: 100, EUR: 0.8 }), day("2026-03-01", { INR: 120, EUR: 0.96, GBP: 0.75 })];
const now = (rates: Record<string, number> = {}): FxTable => ({ base: "USD", rates: { ...RATES[2]!.rates, ...rates } });

let n = 0;
const entry = (type: "income" | "expense", date: string, amount: number, currency: string, categoryId: string, over: Partial<Transaction> = {}): Transaction =>
  ({ id: `t${++n}`, date, type, amount, currency, accountId: "a", personId: "p", description: "", categoryId, ...over }) as Transaction;

const TXNS = [
  entry("expense", "2026-01-12", 10, "USD", "food"), // 10 x 80 = 800
  entry("expense", "2026-02-15", 10, "USD", "food"), // 10 x 100 = 1,000
  entry("expense", "2026-02-20", 8, "EUR", "travel"), // 8 / 0.8 = 10 dollars, x 100 = 1,000
  entry("income", "2026-02-21", 5000, "INR", "salary"),
  entry("income", "2026-03-05", 10, "USD", "salary"), // 10 x 120 = 1,200
  entry("expense", "2026-01-02", 1, "USD", "travel"), // before the first saved rate: that one, 80
  entry("income", "2026-02-22", 700, "INR", "salary", { excludeFromReports: true }),
];
/** A dollar account credited 2 dollars of interest at the end of January: 160 rupees. */
const CREDITS = new Map([["a", [{ date: "2026-01-31", amount: 2, credited: true }]]]);
const ACCOUNTS = [{ id: "a", currency: "USD" }];

/** The same year, added up three ways: by month, by category, and as the ledger does. */
function threeWays(txns: Transaction[], current: FxTable, base = "INR", today = TODAY) {
  const fxAt = ownDayRates(RATES, current, today);
  const [categories, ledger] = [new Set<string>(), new Set<string>()];
  const into = (s: Set<string>) => (currency: string): void => void s.add(currency);
  const months = withInterest(monthlyTotals(txns, base, fxAt), creditedInterest(CREDITS, ACCOUNTS, base, fxAt));
  const expense = categoryTotals(txns, [], "expense", base, fxAt, into(categories));
  const income = categoryTotals(txns, [], "income", base, fxAt, into(categories));
  const interest = interestInYear(creditedInterest(CREDITS, ACCOUNTS, base, fxAt), "2026");
  const flow = flowSummary(txns, base, fxAt, undefined, into(ledger));
  const sum = (list: number[]): number => list.reduce((t, v) => t + v, 0);
  return {
    months: Object.fromEntries(months.map((m) => [m.month, [Math.round(m.income * 100) / 100, Math.round(m.expense * 100) / 100]])),
    food: expense.find((c) => c.categoryId === "food")?.total ?? 0,
    income: { bars: sum(months.map((m) => m.income)), categories: sum(income.map((c) => c.total)) + interest, ledger: flow.income + interest },
    expense: { bars: sum(months.map((m) => m.expense)), categories: sum(expense.map((c) => c.total)), ledger: flow.expense },
    left: [months.flatMap((m) => m.unrated ?? []), categories, ledger].map((s) => [...new Set(s)].sort().join()),
    leftIn: months.filter((m) => m.unrated).map((m) => `${m.month} ${m.unrated!.join()}`).join(", "),
  };
}

section("Every total converts an entry at the rate of its own day (B07)");
{
  const y = threeWays(TXNS, now());
  // January: 800 + 80 out, 160 interest in. February: 2,000 out, 5,000 in. March: 1,200 in.
  eq(JSON.stringify(y.months), JSON.stringify({ "2026-01": [160, 880], "2026-02": [5000, 2000], "2026-03": [1200, 0] }), "each month as worked out by hand");
  near(y.food, 1800, 1e-9, "food is 800 in January and 1,000 in February");
  for (const [where, v] of Object.entries(y.expense)) near(v, 2880, 1e-9, `the year's expenses are 2,880 in the ${where}`);
  for (const [where, v] of Object.entries(y.income)) near(v, 6360, 1e-9, `the year's income is 6,360 in the ${where}`);
  eq(y.left.join("|"), "||", "nothing is left out");
}

section("Today's rate doesn't change a month that is over (B07)");
{
  const before = threeWays(TXNS, now());
  const after = threeWays([...TXNS, entry("income", TODAY, 1, "USD", "salary")], now({ INR: 200 }));
  eq(JSON.stringify([after.months["2026-01"], after.months["2026-02"]]), JSON.stringify([before.months["2026-01"], before.months["2026-02"]]), "January and February stay as they were");
  near(after.food, before.food, 1e-9, "so does a category that has entries only then");
  // The newest saved day goes by the rates that count now: 10 x 200 on 5 March, and 1 x 200 today.
  eq(after.months["2026-03"]![0], 2200, "the current rate counts from the newest saved day on");
  for (const v of Object.values(after.income)) near(v, 7360, 1e-9, "and the three still agree");
}

section("An entry whose day has no rate is left out, and said, in every total (B07)");
{
  // Pounds have a rate only from 1 March. The older days don't borrow it.
  const y = threeWays([...TXNS, entry("expense", "2026-02-25", 30, "GBP", "food"), entry("expense", "2026-03-02", 3, "GBP", "food")], now());
  eq(y.left.join("|"), "GBP|GBP|GBP", "all three name the currency");
  eq(y.leftIn, "2026-02 GBP", "and the chart knows in which month, as it shows only some of them");
  for (const v of Object.values(y.expense)) near(v, 2880 + 480, 1e-9, "only the pounds of March count: 3 / 0.75 x 120");
  // The display currency itself without a rate that day: today's rate isn't used instead.
  const pounds = threeWays(TXNS, now(), "GBP");
  eq(pounds.left.join("|"), "EUR,INR,USD|EUR,INR,USD|EUR,INR,USD", "nothing before March can be told in pounds");
  eq(JSON.stringify(pounds.months["2026-02"]), "[0,0]", "so February counts nothing, rather than a figure that moves with today's rate");
  near(pounds.income.ledger, 7.5, 1e-9, "March does: 10 x 0.75");
  // Without any other currency there is nothing to look up.
  const own = flowSummary([entry("expense", "2026-02-25", 30, "GBP", "food")], "GBP", ownDayRates([], { base: "USD", rates: {} }, TODAY));
  eq(own.expense, 30, "an amount in the display currency always counts");
  eq(threeWays([entry("expense", "2026-02-25", 0, "GBP", "food")], now()).left.join("|"), "||", "nothing is left out of an entry of 0");
  // Interest of an account in a currency without a rate that day.
  const interestOf = (amount: number) => creditedInterest(new Map([["a", [{ date: "2026-01-31", amount, credited: true }]]]), [{ id: "a", currency: "GBP" }], "INR", ownDayRates(RATES, now(), TODAY));
  eq(JSON.stringify(interestOf(2)), JSON.stringify([{ date: "2026-01-31", amount: 0, unrated: "GBP" }]), "estimated interest is said to be left out as well");
  eq(JSON.stringify(withInterest([], interestOf(2))), JSON.stringify([{ month: "2026-01", income: 0, expense: 0, interest: 0, unrated: ["GBP"] }]), "in a month of its own when it has nothing else");
  eq(JSON.stringify(interestOf(0.004)), JSON.stringify([{ date: "2026-01-31", amount: 0 }]), "but not what prints as 0.00");
}

section("A day whose rates lack a currency goes by the last one of up to 6 days before (B07, BUG-147)");
{
  const rows = [day("2026-02-10", { INR: 100, GBP: 0.5 }), day("2026-02-11", { INR: 100, GBP: 0.4 }), day("2026-02-14", { INR: 110 }), day("2026-02-16", { INR: 110 }), day("2026-02-19", { GBP: 0.5 }), day("2026-03-01", { INR: 120, GBP: 0.75 })];
  const saved = JSON.stringify(rows);
  const fxAt = ownDayRates(rows, now(), TODAY);
  const spent = (date: string, base = "INR"): string => {
    const left = new Set<string>();
    const { expense } = flowSummary([entry("expense", date, 10, "GBP", "food")], base, fxAt, undefined, (c) => void left.add(c));
    return `${Math.round(expense * 100) / 100}${[...left].join()}`;
  };
  // 10 pounds at 0.4 are 25 dollars, and those are 2,750 rupees at the 110 of the day itself.
  eq(["2026-02-14", "2026-02-15", "2026-02-17"].map((d) => spent(d)).join("|"), "2750|2750|2750", "at the newest of them, and at that day's own rate for the rest");
  eq(spent("2026-02-18"), "0GBP", "a week old, it is none, and that is said");
  // 10 pounds at 0.5 are 20 dollars, at the 110 of 16 February.
  eq(["2026-02-19", "2026-02-22", "2026-02-23"].map((d) => spent(d)).join("|"), "2200|2200|0GBP", "the same goes for the display currency");
  const listed = ownDayRates(rows, { ...now(), listed: ["INR"] }, TODAY);
  eq(`${listed("2026-02-14").rates.GBP}|${listed("2026-02-19").rates.INR}`, "undefined|110", "only for the currencies in use, where that is known");
  eq(ownDayRates(rows, { base: "INR", rates: { USD: 1 / 120 }, listed: ["GBP"] }, TODAY)("2026-02-19").rates.INR, 110, "and always for the display currency");
  eq(ownDayRates(rows, now(), TODAY)("2026-02-10"), rows[0], "a day that has them all is used as it is saved");
  ok(fxAt("2026-02-14") === fxAt("2026-02-14") && fxAt("2026-02-19") !== fxAt("2026-02-22"), "a day's table is made once, however many entries it has");
  eq(JSON.stringify(rows), saved, "and what is saved isn't touched");
  const zero = [day("2026-02-10", { INR: 100 }), day("2026-02-12", { INR: 0 }), day("2026-03-01", { INR: 120 })];
  eq(ownDayRates(zero, now(), TODAY)("2026-02-12").rates.INR, 100, "a rate of 0 is none");
  // Kept for now since the 4th: right for the 10th, and too old for the 11th.
  const kept = ownDayRates(RATES, { ...now({ EUR: 0.5 }), keptFrom: { EUR: "2026-03-04" } }, TODAY);
  eq(["2026-03-10", "2026-03-11", TODAY].map((d) => kept(d).rates.EUR).join("|"), "0.5||0.5", "a rate that is kept for now counts for so many days too");
  eq(kept("2026-03-11"), kept("2026-03-11"), "and that table is made once a day as well");
}

section("A rate that is only kept for now doesn't count for a day that is over (B07, BUG-147)");
{
  const kept: FxTable = { ...now({ EUR: 0.5 }), keptFrom: { EUR: "2026-02-10" } };
  const y = threeWays([entry("expense", "2026-03-10", 5, "EUR", "food"), entry("expense", TODAY, 5, "EUR", "food")], kept);
  eq(y.left.join("|"), "EUR|EUR|EUR", "10 March has no rate for euros of its own");
  for (const v of Object.values(y.expense)) near(v, 1200, 1e-9, "today's 5 euros count at the kept rate: 5 / 0.5 x 120");
}

section("Today goes by the rates of now, also when the list of tomorrow is the newest one (B07)");
{
  // After a flight west: the list was saved this morning, when it was the 21st already.
  const rows = [day("2026-03-18", { INR: 100 }), day("2026-03-21", { INR: 120 })];
  const spent = (date: string): number => flowSummary([entry("expense", date, 1, "USD", "food")], "INR", ownDayRates(rows, now({ INR: 125 }), TODAY)).expense;
  eq(spent(TODAY), 125, "with the rate typed in Settings");
  eq(spent("2026-03-19"), 100, "and yesterday goes by the list before it");
  const shown = makeFxAt(rows, "INR", rebase(now({ INR: 125 }), "INR"), TODAY);
  eq([TODAY, "2026-03-21", "2026-03-19"].map((d) => Math.round(1 / shown(d).rates.USD!)).join("|"), "125|125|100", "the returns do the same, for a day to come too");
}

section("The totals and the returns read the same rates (B07)");
{
  // `makeFxAt` gives a table in the display currency, `ownDayRates` the table as it is saved.
  const current = now({ INR: 125 });
  const [own, shown] = [ownDayRates(RATES, current, TODAY), makeFxAt(RATES, "INR", rebase(current, "INR"), TODAY)];
  let same = true;
  for (const d of ["2025-06-01", "2026-01-10", "2026-02-09", "2026-02-10", "2026-02-28", "2026-03-01", "2026-03-19", TODAY, "2026-12-31"]) {
    for (const c of ["USD", "EUR", "INR"]) {
      const [a, b] = [own(d), shown(d)].map((fx) => tryConvert({ amount: 1234.5, currency: c }, "INR", fx));
      if (a == null || b == null || Math.abs(a - b) > 1e-6) same = false;
    }
  }
  ok(same, "an amount converts to the same figure on every day");
}

done();
