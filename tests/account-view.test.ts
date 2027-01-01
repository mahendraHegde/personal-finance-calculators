// Tests for what an account holds and what its balance is made of (domain/account-view), and the
// interest estimate per crediting period it is built on (lib/money/interest `creditsOut`).
// Expected figures are worked out by hand here (simple interest per day count, closed form),
// never taken from the code's output. Run with tsx (see package.json).

import { accruedInterest, type InterestCredit } from "../src/lib/money/interest";
import {
  accountExtraRows,
  accountSummaries,
  creditedInterest,
  extraRowsShown,
  heldByAccount,
  interestInYear,
  interestYears,
  ledgerAccount,
  ledgerFacts,
  listNarrowedBy,
  transferDirection,
  withInterest,
  yearChoices,
} from "../src/features/portfolio/domain/account-view";
import { holdingValuesToday, scanBalances, shownBalance } from "../src/features/portfolio/ui/helpers";
import type { PortfolioState } from "../src/features/portfolio/state/store";
import { cashMovements, type CashMovement } from "../src/features/portfolio/domain/cash-link";
import { accountBalancesByPerson, sumAccountBalances, transferEnds } from "../src/features/portfolio/domain/networth";
import { inPeriod, sortTransactions } from "../src/features/portfolio/domain/transactions";
import type { Account, Holding, HoldingEvent, HoldingEventType, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { formatMoney, withoutResidue } from "../src/lib/util/format";
import { done, eq, near, ok, section } from "./_harness";

const R = 0.12; // 12% a year, simple per segment: balance x 0.12 x days / 365
const seg = (balance: number, days: number): number => (balance * R * days) / 365;
const shape = (cs: InterestCredit[]): string => cs.map((c) => `${c.date}:${c.credited}`).join(",");

section("[account-view] interest per crediting period");
{
  // 10,000 from 1 Jan 2026, credited monthly, up to 16 Mar.
  const p1 = seg(10000, 31); // 1 Jan to 1 Feb
  const p2 = seg(10000 + p1, 28); // 1 Feb to 1 Mar, on the balance with January's interest
  const p3 = seg(10000 + p1 + p2, 15); // 1 Mar to 16 Mar, not credited yet
  const cs: InterestCredit[] = [];
  const total = accruedInterest(10000, "2026-01-01", [], 12, "monthly", "2026-03-16", cs);
  eq(shape(cs), "2026-02-01:true,2026-03-01:true,2026-03-16:false", "two credits, then the period still running, dated the day asked for");
  near(cs[0].amount, p1, 1e-12, "January: 10,000 x 12% x 31/365");
  near(cs[1].amount, p2, 1e-12, "February: on 10,000 plus January's interest, 28 days");
  near(cs[2].amount, p3, 1e-12, "March so far: 15 days");
  near(total, p1 + p2 + p3, 1e-12, "the total is the three added up");

  // A deposit on 11 Jan: 10 days on 10,000, then 21 on 15,000.
  const cs2: InterestCredit[] = [];
  accruedInterest(10000, "2026-01-01", [{ date: "2026-01-11", amount: 5000 }], 12, "monthly", "2026-02-01", cs2);
  eq(shape(cs2), "2026-02-01:true", "asked on a crediting day: one period, credited that day");
  near(cs2[0].amount, seg(10000, 10) + seg(15000, 21), 1e-12, "10 days on 10,000 and 21 on 15,000");

  // Overdrawn from 11 Jan to 11 Feb: nothing earned then.
  const cs3: InterestCredit[] = [];
  const t3 = accruedInterest(1000, "2026-01-01", [{ date: "2026-01-11", amount: -2000 }, { date: "2026-02-11", amount: 3000 }], 12, "monthly", "2026-02-21", cs3);
  const q1 = seg(1000, 10); // 1 to 11 Jan, then below 0 to 1 Feb
  const q2 = seg(-1000 + q1 + 3000, 10); // below 0 from 1 to 11 Feb, then 11 to 21 Feb on what is left
  eq(shape(cs3), "2026-02-01:true,2026-02-21:false", "a credit for January, then February so far");
  near(cs3[0].amount, q1, 1e-12, "January: only the 10 days above 0");
  near(cs3[1].amount, q2, 1e-12, "February: only the 10 days after the deposit");
  near(t3, q1 + q2, 1e-12, "the total is the two");

  // A period that earns nothing has no entry.
  const cs4: InterestCredit[] = [];
  accruedInterest(0, "2026-01-01", [{ date: "2026-02-15", amount: 1000 }], 12, "monthly", "2026-03-10", cs4);
  eq(shape(cs4), "2026-03-01:true,2026-03-10:false", "January earned nothing, so no entry for it");
  near(cs4[0].amount, seg(1000, 14), 1e-12, "February: 14 days on 1,000");
  const cs5: InterestCredit[] = [];
  eq(`${accruedInterest(-500, "2026-01-01", [], 12, "monthly", "2026-03-10", cs5)}|${cs5.length}`, "0|0", "always overdrawn: nothing, and no entries");
  const cs6: InterestCredit[] = [{ date: "2025-01-01", amount: 1, credited: true }];
  accruedInterest(10000, "2026-01-01", [], 0, "monthly", "2026-03-10", cs6);
  eq(cs6.length, 1, "a rate of 0 adds nothing, and leaves what was there");
  // On a crediting date itself the period it ends is credited, not "so far"; the day before and the
  // day after it is the other way round. 10,000 for January's 31 days, then that plus February.
  const on = (asOf: string): InterestCredit[] => {
    const cs: InterestCredit[] = [];
    accruedInterest(10000, "2026-01-01", [], 12, "monthly", asOf, cs);
    return cs;
  };
  eq(shape(on("2026-01-31")), "2026-01-31:false", "the day before: still running");
  eq(shape(on("2026-02-01")), "2026-02-01:true", "on the crediting day: credited");
  eq(shape(on("2026-03-01")), "2026-02-01:true,2026-03-01:true", "on a later one: both credited, once each");
  eq(shape(on("2026-03-02")), "2026-02-01:true,2026-03-01:true,2026-03-02:false", "the day after: credited, and a new period running");
  near(on("2026-02-01")[0].amount, (10000 * 0.12 * 31) / 365, 1e-9, "the credited amount is January's 31 days");
  // Opened on the 31st: a credit on the last day of every month, and the 31st again where there is one.
  const ends: InterestCredit[] = [];
  const endsTotal = accruedInterest(10000, "2026-01-31", [], 12, "monthly", "2026-05-31", ends);
  eq(shape(ends), "2026-02-28:true,2026-03-31:true,2026-04-30:true,2026-05-31:true", "from 31 Jan: the end of each month");
  const e1 = seg(10000, 28); // 31 Jan to 28 Feb
  const e2 = seg(10000 + e1, 31); // to 31 Mar
  const e3 = seg(10000 + e1 + e2, 30); // to 30 Apr
  const e4 = seg(10000 + e1 + e2 + e3, 31); // to 31 May
  near(ends[0].amount, e1, 1e-9, "February: 28 days");
  near(ends[1].amount, e2, 1e-9, "March: 31 days, on the balance with February's interest");
  near(ends[2].amount, e3, 1e-9, "April: 30 days");
  near(endsTotal, e1 + e2 + e3 + e4, 1e-9, "the total is the four");
  // So the monthly chart has interest in every month of the year, none skipped.
  const year: InterestCredit[] = [];
  accruedInterest(10000, "2026-01-31", [], 12, "monthly", "2026-12-15", year);
  eq(
    withInterest([], year.filter((c) => c.credited)).map((p) => p.month.slice(5)).join(" "),
    "02 03 04 05 06 07 08 09 10 11",
    "the chart: interest in each month from February to November",
  );
  // The other frequencies, from days a later month doesn't have.
  const days = (opened: string, f: "quarterly" | "halfyearly" | "annually", asOf: string): string => {
    const cs: InterestCredit[] = [];
    accruedInterest(10000, opened, [], 12, f, asOf, cs);
    return cs.map((c) => c.date).join(" ");
  };
  eq(days("2025-11-30", "quarterly", "2026-11-30"), "2026-02-28 2026-05-30 2026-08-30 2026-11-30", "quarterly from 30 Nov");
  eq(days("2025-08-31", "halfyearly", "2026-08-31"), "2026-02-28 2026-08-31", "half-yearly from 31 Aug");
  eq(days("2024-02-29", "annually", "2028-02-29"), "2025-02-28 2026-02-28 2027-02-28 2028-02-29", "yearly from 29 Feb");
  // An absurd rate overflows: the total falls back to 0 and the entries it pushed go with it.
  const cs7: InterestCredit[] = [{ date: "2025-01-01", amount: 1, credited: true }];
  eq(`${accruedInterest(1e308, "2026-01-01", [], 1e308, "monthly", "2026-03-10", cs7)}|${cs7.length}`, "0|1", "an overflow gives 0 and leaves only what was there before");
}

section("[account-view] the list adds up to the balance");
{
  // An account earning 12% credited monthly: 10,000 from 1 Jan, a 2,000 expense on 11 Jan, and a
  // linked holding's dividend of 500 on 5 Feb. Opening + entries + the extra rows = the balance.
  const acc: Account = { id: "B", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01", interest: { ratePct: 12, frequency: "monthly" } };
  const spend: Transaction = { id: "t1", date: "2026-01-11", type: "expense", accountId: "B", personId: "p1", amount: 2000, currency: "INR", updatedAt: "" };
  const holding = { id: "H", name: "Fund", personId: "p1", currency: "INR", assetClass: "equity", incomeMode: "payout", cashAccountId: "B", cashLinkFrom: "2026-01-01" } as Holding;
  const payout: HoldingEvent = { id: "d1", holdingId: "H", date: "2026-02-05", type: "dividend", amount: 500 };
  const moves = cashMovements([holding], [payout], [acc], "2026-12-31");
  const interestOut = new Map<string, number>();
  const creditsOut = new Map<string, InterestCredit[]>();
  const balance = sumAccountBalances(accountBalancesByPerson([acc], [spend], undefined, "2026-03-16", moves, interestOut, creditsOut)).get("B")!;
  const rows = accountExtraRows(acc, moves, creditsOut.get("B"), () => "dividend");
  eq(rows.map((r) => r.id).join(","), "int:2026-02-01,inv:d1,int:2026-03-01,int:2026-03-16", "the payout and three interest rows, by date");
  const extra = rows.reduce((t, r) => t + r.delta, 0);
  near(balance, 10000 - 2000 + extra, 1e-9, "opening 10,000, less the 2,000 entry, plus every extra row, is the balance");
  // By hand: January 10 days on 10,000 and 21 on 8,000; February 4 days on 8,000 + Jan, 24 on 8,500 + Jan.
  const j = seg(10000, 10) + seg(8000, 21);
  const f = seg(8000 + j, 4) + seg(8500 + j, 24);
  const m = seg(8500 + j + f, 15);
  near(balance, 8500 + j + f + m, 1e-9, "and that is 8,500 plus January, February and March so far, worked out by hand");
  near(interestOut.get("B")!, j + f + m, 1e-9, "the interest estimate is what the interest rows add up to");
}

section("[account-view] each account's cash, holdings and total");
{
  const fx: FxTable = { base: "INR", rates: { INR: 1, USD: 1 / 64 } }; // 1 USD = 64 INR (exact in binary), no EUR
  const acc = (id: string, currency: string, type: Account["type"] = "bank"): Account => ({ id, name: id, type, currency, personId: "p1" });
  const accounts = [acc("B", "INR"), acc("K", "INR", "brokerage"), acc("U", "USD", "brokerage"), acc("C", "INR", "creditcard"), acc("E", "EUR"), acc("X", "EUR", "brokerage")];
  const h = (id: string, accountId: string, currency: string, archived = false): Holding =>
    ({ id, name: id, personId: "p1", accountId, currency, assetClass: "equity", incomeMode: "growth", ...(archived ? { archived } : {}) }) as unknown as Holding;
  // h6 under K is sold out (bought 10, sold 10) but not archived, as sold-out holdings usually stay.
  const holdings = [h("h1", "K", "INR"), h("h2", "K", "USD"), h("h3", "K", "INR", true), h("h6", "K", "INR"), h("h4", "U", "INR"), h("h5", "E", "EUR"), h("h7", "X", "INR"), h("h8", "X", "EUR")];
  const byHolding = new Map<string, HoldingEvent[]>([
    ["h6", [{ id: "b", holdingId: "h6", date: "2025-01-01", type: "buy", units: 10, price: 5 }, { id: "s", holdingId: "h6", date: "2025-06-01", type: "sell", units: 10, price: 6 }]],
  ]);
  const values = new Map<string, number | null>([["h1", 600000], ["h2", 1000], ["h3", 5], ["h6", null], ["h4", null], ["h5", 10], ["h7", 300], ["h8", Number.NaN]]);
  const balances = new Map([["B", 1000], ["K", 40000], ["U", 100], ["C", -2500], ["E", 50], ["X", 70]]);
  const s = accountSummaries({ accounts, balances, interestByAccount: new Map([["B", 12.5]]), holdings, byHolding, holdingValues: values, fx });
  const line = (id: string): string => {
    const x = s.get(id)!;
    return `${x.cash}|${x.interest}|${x.cashBase}|${x.holdings}|${x.holdingsBase}|${x.noValue}|${x.noRate}|${x.totalBase}`;
  };
  eq(line("B"), "1000|12.5|1000|0|0|0|0|1000", "a bank account: its balance, the interest in it, no holdings");
  eq(line("K"), "40000|0|40000|2|664000|0|0|704000", "a broker: 600,000 plus 1,000 USD at 64 = 664,000; the archived and the sold-out one left out; 704,000 in all");
  eq(line("U"), "100|0|6400|1|null|1|0|null", "a dollar account: 100 USD is 6,400; its holding has no value, so no holdings or total figure");
  eq(line("C"), "-2500|0|-2500|0|0|0|0|-2500", "a card: owed, below 0");
  eq(line("E"), "50|0|null|1|null|0|1|null", "no rate for EUR: no figure in rupees for its cash, and its EUR holding has no rate");
  eq(line("X"), "70|0|null|2|null|1|0|null", "cash with no rate and holdings that can't all be valued (one is not a number): no total");
  const onlyRate = accountSummaries({ accounts: [acc("X", "EUR", "brokerage")], balances, interestByAccount: new Map(), holdings: [h("h7", "X", "INR")], byHolding, holdingValues: values, fx }).get("X")!;
  eq(`${onlyRate.cashBase}|${onlyRate.holdingsBase}|${onlyRate.totalBase}`, "null|300|null", "holdings valued but the cash has no rate: still no total, never the holdings alone");
  eq([...(heldByAccount(holdings, byHolding).get("K") ?? [])].map((x) => x.id).join(","), "h1,h2", "held under K: not the archived one, not the sold-out one");
  // Adding 0.1, 0.2 and 0.3 gives a different last digit in different orders: id order fixes it.
  const tiny = [h("a1", "K", "INR"), h("a2", "K", "INR"), h("a3", "K", "INR")];
  const tinyValues = new Map<string, number | null>([["a1", 0.1], ["a2", 0.2], ["a3", 0.3]]);
  const sumOf = (list: Holding[]) => accountSummaries({ accounts: [acc("K", "INR")], balances, interestByAccount: new Map(), holdings: list, byHolding, holdingValues: tinyValues, fx }).get("K")!.holdingsBase;
  eq(`${sumOf(tiny)}|${sumOf([...tiny].reverse())}`, `${0.1 + 0.2 + 0.3}|${0.1 + 0.2 + 0.3}`, "the same total, in id order, whatever order they are stored in");
}

section("[account-view] the shared balance scan and holding values");
{
  // The scan the Accounts list, an account's ledger and the Home reports share must carry the
  // per-period interest: 10,000 at 12% from 1 Jan 2026, credited monthly, up to 16 Mar.
  const acc: Account = { id: "B", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01", interest: { ratePct: 12, frequency: "monthly" } };
  const state = { accounts: [acc], transactions: [], holdings: [], holdingEvents: [], fxRates: [], fx: { base: "INR", rates: { INR: 1 } }, settings: { displayCurrency: "INR" } } as unknown as PortfolioState;
  const scan = scanBalances(state, "2026-03-16");
  eq(shape(scan.credits.get("B") ?? []), "2026-02-01:true,2026-03-01:true,2026-03-16:false", "the scan carries the interest per period");
  near(scan.balances.get("B")!, 10000 + (scan.interestByAccount.get("B") ?? 0), 1e-9, "and the balance is the opening plus that interest");
  // A linked holding's trades move its account in the shared scan: 50,000 opening, a buy of
  // 10 at 1,000 plus 20 fee (out 10,020), a dividend of 300 (in): 40,280.
  const broker: Account = { id: "K", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 50000, openingBalanceDate: "2026-01-01" };
  const shares = { id: "S", name: "Shares", personId: "p1", accountId: "K", currency: "INR", assetClass: "equity", incomeMode: "payout", cashAccountId: "K", cashLinkFrom: "2026-01-01" } as unknown as Holding;
  const linked = {
    ...state,
    accounts: [broker],
    holdings: [shares],
    holdingEvents: [
      { id: "b", holdingId: "S", date: "2026-02-01", type: "buy", units: 10, price: 1000, fee: 20 },
      { id: "d", holdingId: "S", date: "2026-03-01", type: "dividend", amount: 300 },
    ],
  } as unknown as PortfolioState;
  // A transfer of 100 USD into a rupee account on 10 Jan, with no received amount stored, is
  // credited at that day's rate (64 from the 1 Jan snapshot: 6,400), not today's (128: 12,800).
  const usdAcc: Account = { id: "U", name: "Dollars", type: "bank", currency: "USD", personId: "p1", openingBalance: 500, openingBalanceDate: "2026-01-01" };
  const inr: Account = { id: "R", name: "Rupees", type: "bank", currency: "INR", personId: "p1" };
  const dated = {
    ...state,
    accounts: [usdAcc, inr],
    transactions: [{ id: "x", date: "2026-01-10", type: "transfer", accountId: "U", transferToAccountId: "R", personId: "p1", amount: 100, currency: "USD", updatedAt: "" }],
    fxRates: [
      { id: "s1", date: "2026-01-01", base: "INR", rates: { INR: 1, USD: 1 / 64 } },
      { id: "s2", date: "2026-03-01", base: "INR", rates: { INR: 1, USD: 1 / 128 } },
    ],
    fx: { base: "INR", rates: { INR: 1, USD: 1 / 128 } },
  } as unknown as PortfolioState;
  const ds = scanBalances(dated, "2026-03-16");
  eq(`${ds.balances.get("U")}|${ds.balances.get("R")}`, "400|6400", "the dollar account sent 100; the rupee account got 6,400 at the transfer day's rate");
  const ks = scanBalances(linked, "2026-03-16");
  eq(`${ks.balances.get("K")}|${ks.movements.map((m) => `${m.eventId}:${m.amount}`).join(",")}`, "40280|b:-10020,d:300", "the buy and the dividend move the broker's balance");
  // A cumulative deposit of 100,000 at 7% compounded yearly is worth 107,000 a year later.
  const fd = { id: "F", name: "Deposit", personId: "p1", currency: "INR", assetClass: "debt", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "annually", maturityDate: "2028-01-01" } } as unknown as Holding;
  const opening: HoldingEvent = { id: "o", holdingId: "F", date: "2025-01-01", type: "opening", amount: 100000 };
  near(holdingValuesToday([fd], new Map([["F", [opening]]]), "2026-01-01").get("F")!, 107000, 1e-12, "a deposit's value today has grown: 100,000 x 1.07");
}

section("[account-view] a balance that prints as 0.00 is settled, not a debt");
{
  // A card: 938.08 + 59.48 + 285.30 = 1,282.86 spent, then 1,282.86 paid from the bank. Nothing is
  // owed, but the cents added in floating point leave a tiny amount below 0.
  const bank: Account = { id: "B", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 5000, openingBalanceDate: "2026-01-01" };
  const card: Account = { id: "C", name: "Card", type: "creditcard", currency: "INR", personId: "p1" };
  const spend = (id: string, day: string, amount: number) => ({ id, date: `2026-01-${day}`, type: "expense", accountId: "C", personId: "p1", amount, currency: "INR", updatedAt: "" });
  const state = {
    accounts: [bank, card],
    transactions: [spend("a", "05", 938.08), spend("b", "06", 59.48), spend("c", "07", 285.3), { ...spend("d", "20", 1282.86), type: "transfer", accountId: "B", transferToAccountId: "C" }],
    holdings: [], holdingEvents: [], fxRates: [], fx: { base: "INR", rates: { INR: 1 } }, settings: { displayCurrency: "INR" },
  } as unknown as PortfolioState;
  const raw = scanBalances(state, "2026-02-01").balances.get("C")!;
  ok(raw < 0 && raw > -1e-9, "(the sum does end a hair below 0, or this test shows nothing)");
  const v = shownBalance(card, raw);
  eq(`${v.amount}|${v.below}|${v.word}|${Object.is(v.amount, 0)}`, "0|false||true", "a card paid in full shows 0: not red, not owed, no minus");
  // The line is where the printed figure stops being 0.00, on both sides of 0.
  eq([0.0049, -0.0049, 0.005, -0.005, -0.01, 1234.5].map(withoutResidue).join(","), "0,0,0.005,-0.005,-0.01,1234.5", "under half a cent is 0; from half a cent up it stays");
  for (const n of [0.0049, -0.0049, 0.005, -0.005, -0.01]) eq(withoutResidue(n) === 0, !/[1-9]/.test(formatMoney(n, "INR")), `${n}: 0 exactly when it prints as 0.00`);
  ok(Number.isNaN(withoutResidue(Number.NaN)), "a figure that is not a number is not turned into 0");
  // An emptied savings account: no interest row for a period that earned 0.00.
  const credits: InterestCredit[] = [
    { date: "2026-01-31", amount: 12.5, credited: true },
    { date: "2026-02-28", amount: 0.00002, credited: true },
    { date: "2026-03-31", amount: 0.005, credited: true },
    { date: "2026-04-10", amount: 0.00001, credited: false },
  ];
  eq(accountExtraRows(bank, [], credits, () => undefined).map((r) => r.date).join(","), "2026-01-31,2026-03-31", "periods whose interest prints as 0.00 have no row");
}

section("[account-view] the years a picker offers");
{
  const on = (...dates: string[]) => dates.map((date) => ({ date }));
  eq(yearChoices([on("2026-02-01", "2026-05-01"), on("2024-12-31", "2025-12-31")], ["2026"]).join(","), "2026,2025,2024", "years with only interest or investment rows are offered too, newest first");
  eq(yearChoices([on("2025-01-01")], ["2026", "2023"]).join(","), "2026,2025,2023", "this year and the year picked stay, with nothing dated in them");
  eq(yearChoices([], ["2026", "", "custom"]).join(","), "2026", "all years and a custom range are not years");
}

section("[account-view] what one account's ledger marks, so it adds up by eye");
{
  const fx: FxTable = { base: "INR", rates: { INR: 1 } }; // no USD rate at all
  const acc = (id: string, currency: string): Account => ({ id, name: id, type: "bank", currency, personId: "p1" });
  const accounts = [acc("B", "INR"), acc("U", "USD"), acc("K", "INR")];
  const t = (id: string, over: Partial<Transaction>): Transaction => ({ id, date: "2026-01-10", type: "expense", accountId: "B", personId: "p1", amount: 100, currency: "INR", updatedAt: "", ...over }) as Transaction;
  const txns = [
    t("ok", { type: "transfer", transferToAccountId: "K" }),
    t("norate", { type: "transfer", transferToAccountId: "U" }),
    t("gone", { type: "transfer", transferToAccountId: "Z" }),
    t("given", { type: "transfer", transferToAccountId: "U", transferToAmount: 2 }),
    t("future", { date: "2026-02-01" }),
    t("futureReporting", { date: "2026-02-01", excludeFromBalance: true }),
    t("elsewhere", { accountId: "K", date: "2026-03-01" }),
  ];
  const f = ledgerFacts({ id: "B" }, txns, [{ date: "2026-01-05" }, { date: "2026-01-20" }], accounts, fx, "2026-01-15");
  eq([...f.skipped].map(([id, why]) => `${id}:${why}`).join(","), "norate:rate,gone:account", "left out: a transfer to dollars with no rate, and one to an account that is gone; one with its amount given counts");
  eq(`${f.laterEntries}|${f.laterMoves}`, "1|1", "after today: the expense on 1 Feb, and the investment movement on 20 Jan; not the reporting-only entry, not another account's");
  // Transfers INTO the account count the same way: one from dollars with no rate is left out
  // (and so not counted after today either), one from rupees after today is counted.
  const into = [
    t("inNoRate", { type: "transfer", accountId: "U", transferToAccountId: "B", currency: "USD", date: "2026-02-01" }),
    t("inLater", { type: "transfer", accountId: "K", transferToAccountId: "B", date: "2026-02-01" }),
    t("today", { date: "2026-01-15" }),
  ];
  const g = ledgerFacts({ id: "B" }, into, [{ date: "2026-01-15" }], accounts, fx, "2026-01-15");
  eq([...g.skipped].map(([id, why]) => `${id}:${why}`).join(","), "inNoRate:rate", "a transfer in from dollars with no rate is left out");
  eq(`${g.laterEntries}|${g.laterMoves}`, "1|0", "after today: only the transfer in that counts; today's entry and movement are not after today");
  // With dated rates, each transfer uses its own day's rate, as the balances do: no dollar rate
  // before 12 Jan, one from then on (so today's table has it).
  const usd: FxTable = { base: "INR", rates: { INR: 1, USD: 1 / 64 } };
  const at = (d: string): FxTable => (d < "2026-01-12" ? fx : usd);
  const dated = [t("early", { type: "transfer", transferToAccountId: "U", date: "2026-01-10" }), t("late", { type: "transfer", transferToAccountId: "U", date: "2026-01-13" })];
  eq([...ledgerFacts({ id: "B" }, dated, [], accounts, at, "2026-01-15").skipped.keys()].join(","), "early", "the 10 Jan transfer had no rate on its day, though today has one; the 13 Jan one counts");
  const byId = new Map(accounts.map((a) => [a.id, a]));
  eq(["ok", "norate", "gone", "given"].map((id) => { const e = transferEnds(txns.find((x) => x.id === id)!, byId, fx); return "skip" in e ? e.skip : `${e.dest.id}:${e.credit}`; }).join(","), "K:100,rate,account,U:2", "the same rule the balances use");
  const tr = (accountId: string, transferToAccountId: string | undefined, type: Transaction["type"] = "transfer") => ({ type, accountId, transferToAccountId });
  eq(
    [tr("K", "B"), tr("B", "K"), tr("B", "B"), tr("K", "U"), tr("B", undefined, "expense"), tr("K", "B", "income")].map((x) => transferDirection(x, "B") ?? "none").join(","),
    "in,out,none,none,none,none",
    "into B, out of B; to itself, between two other accounts, and an entry that is not a transfer have no direction",
  );
}

section("[account-view] the rows of one account's ledger that aren't entries");
{
  const moves: CashMovement[] = [
    { accountId: "K", holdingId: "h1", eventId: "e2", personId: "p1", date: "2025-03-01", amount: -1000 },
    { accountId: "B", holdingId: "h9", eventId: "e9", personId: "p1", date: "2025-02-15", amount: 50 },
    { accountId: "K", holdingId: "h1", eventId: "e1", personId: "p1", date: "2025-02-01", amount: 300 },
  ];
  const credits: InterestCredit[] = [
    { date: "2025-02-01", amount: 5, credited: true },
    { date: "2025-03-15", amount: 2, credited: false },
  ];
  const types = new Map<string, HoldingEventType>([["e1", "dividend"], ["e2", "buy"]]);
  const rows = accountExtraRows({ id: "K", currency: "INR" }, moves, credits, (id) => types.get(id));
  eq(
    rows.map((r) => `${r.id}:${r.delta}:${r.amount}:${r.kind === "investment" ? r.eventType : r.credited}`).join(","),
    "int:2025-02-01:5:5:true,inv:e1:300:300:dividend,inv:e2:-1000:1000:buy,int:2025-03-15:2:2:false",
    "this account's only, oldest first (same day by id), a buy's size without its sign",
  );
  eq(accountExtraRows({ id: "K", currency: "INR" }, [], undefined, () => undefined).length, 0, "nothing moved and no interest: no rows");

  // Sorted with the entries by the ledger's own orders.
  const entry = { id: "a", date: "2025-02-01", amount: 50, currency: "INR" };
  const fx: FxTable = { base: "INR", rates: { INR: 1 } };
  const ids = (order: "newest" | "oldest" | "largest" | "smallest"): string => sortTransactions([entry, ...rows], order, "INR", fx).map((r) => r.id).join(",");
  eq(ids("newest"), "int:2025-03-15,inv:e2,inv:e1,int:2025-02-01,a", "newest first; on one day by id, highest first, as entries are");
  eq(ids("oldest"), "a,int:2025-02-01,inv:e1,inv:e2,int:2025-03-15", "oldest first is newest first turned round");
  eq(ids("largest"), "inv:e2,inv:e1,a,int:2025-02-01,int:2025-03-15", "largest by size: the 1,000 buy, the 300 payout, the 50 entry, then 5 and 2");
}

section("[account-view] when an account's ledger is shown, and its extra rows");
{
  const only = (values: string[], except = false) => ({ accounts: { except, values } });
  eq(ledgerAccount(only(["K"]), ["K", "B"]), "K", "one account picked");
  eq(ledgerAccount(only(["K", "B"]), ["K", "B", "C"]), undefined, "two picked: no single account");
  eq(ledgerAccount(only(["K"], true), ["K", "B"]), undefined, "all except one: not one account");
  eq(ledgerAccount({}, ["K"]), "K", "nothing picked and only one account: that one");
  eq(ledgerAccount({}, ["K", "B"]), undefined, "nothing picked and two accounts: none");
  eq(extraRowsShown({}), true, "no other filter: shown");
  eq(extraRowsShown({ from: "2025-01-01", to: "2025-12-31", month: "03" }), true, "a period: shown, as they have dates");
  eq(extraRowsShown({ text: "   " }), true, "blank search text is no search");
  const y = { from: "2025-01-01", to: "2025-12-31" };
  eq(["2024-12-31", "2025-01-01", "2025-12-31", "2026-01-01"].map((d) => inPeriod(y, d)).join(","), "false,true,true,false", "a year's bounds are inclusive at both ends");
  eq(["2025-03-01", "2025-04-01", "2026-03-01"].map((d) => inPeriod({ ...y, month: "03" }, d)).join(","), "true,false,false", "a month of that year only");
  const hidden = [{ types: { except: false, values: ["income"] } }, { categories: { except: false, values: ["c1"] } }, { owners: { except: false, values: ["p1"] } }, { holders: { except: false, values: ["p1"] } }, { currencies: { except: false, values: ["INR"] } }, { text: "rent" }];
  eq(hidden.map((f) => extraRowsShown(f)).join(","), "false,false,false,false,false,false", "a type, category, owner, holder, currency or search hides them: they have none to match");
  // The card says when the list leaves out rows its balance counts, and what does it.
  eq(listNarrowedBy({}), undefined, "no filter: the list is everything the balance counts");
  eq(listNarrowedBy(only(["K"])), undefined, "the account pick leaves nothing of that account out");
  eq([{ from: "2026-01-01" }, { to: "2026-12-31" }, { month: "03" }].map((f) => listNarrowedBy(f)).join(","), "period,period,period", "a start, an end or a month alone is a period");
  eq(hidden.map((f) => listNarrowedBy(f)).join(","), "filters,filters,filters,filters,filters,filters", "any other filter narrows it too");
  eq(hidden.map((f) => listNarrowedBy({ ...f, to: "2026-12-31" })).join(","), "both,both,both,both,both,both", "a period and a filter: both");
  eq(listNarrowedBy({ text: "  " }), undefined, "blank search text narrows nothing");
  const look = (type: Account["type"], n: number): string => {
    const v = shownBalance({ type }, n);
    return `${v.amount}${v.word}${v.below ? " red" : ""}`;
  };
  eq(
    [look("bank", -1), look("brokerage", -1), look("creditcard", -1), look("liability", -1), look("bank", 0), look("bank", 5), look("creditcard", 0), look("creditcard", 5), look("liability", 5)].join("|"),
    "-1 overdrawn red|-1 overdrawn red|-1 owed red|-1 owed red|0|5|0|5 in your favour|5 in your favour",
    "below 0: owed on a card or loan, overdrawn elsewhere; above 0: in your favour on a card or loan (BUG-01), no word elsewhere",
  );
}

section("[account-view] the interest estimate in the reports");
{
  // A quarterly account on 14 Dec: the period running since 1 Oct is in the balance, not in
  // December's income. Only credited periods count, each at the rate the report passes.
  const running = creditedInterest(new Map([["B", [{ date: "2026-10-01", amount: 50, credited: true }, { date: "2026-12-14", amount: 40, credited: false }]]]), [{ id: "B", currency: "INR" }], "INR", () => ({ base: "INR", rates: { INR: 1 } }));
  eq(running.map((i) => `${i.date}:${i.amount}`).join(","), "2026-10-01:50", "October's credit counts in October; the 40 built up since is not booked on 14 Dec");
  // U is in USD: 1 USD = 64 INR up to 2025, 128 from 2026 (exact in binary). Each credit at its own day's rate.
  const fxAt = (date: string): FxTable => ({ base: "INR", rates: { INR: 1, USD: date < "2026-01-01" ? 1 / 64 : 1 / 128 } });
  const accounts = [{ id: "U", currency: "USD" }, { id: "B", currency: "INR" }, { id: "Z", currency: "EUR" }];
  const credits = new Map<string, InterestCredit[]>([
    ["U", [{ date: "2025-12-31", amount: 10, credited: true }, { date: "2026-01-31", amount: 1, credited: false }]],
    ["B", [{ date: "2026-01-01", amount: 100, credited: true }]],
    ["Z", [{ date: "2026-03-15", amount: 7, credited: true }]],
  ]);
  const inBase = creditedInterest(credits, accounts, "INR", fxAt);
  eq(inBase.map((i) => `${i.date}:${i.amount}`).join(","), "2026-01-01:100,2025-12-31:640,2026-03-15:0", "accounts in id order; 10 USD at 64; the running period (1 USD on 31 Jan) not counted until credited; no EUR rate counts 0");
  const months = withInterest([{ month: "2026-01", income: 500, expense: 200 }, { month: "2026-02", income: 0, expense: 40 }], inBase);
  eq(
    months.map((p) => `${p.month}:${p.income}:${p.expense}:${p.interest}`).join(","),
    "2025-12:640:0:640,2026-01:600:200:100,2026-02:0:40:0,2026-03:0:0:0",
    "December gets a month of its own; January 500 + 100; March is there for the EUR that it can't count",
  );
  eq(months.map((p) => p.unrated?.join() ?? "").join("|"), "|||EUR", "and it names them (B07)");
  // An emptied savings account goes on earning a fraction of a cent: no months or years of 0.00.
  const faint = [{ date: "2023-05-31", amount: 0.00002 }, { date: "2024-05-31", amount: 0.003 }, { date: "2024-05-31", amount: 0.003 }, { date: "2026-01-31", amount: 0.00002 }, { date: "2022-01-31", amount: 7 }];
  eq(
    withInterest([{ month: "2026-01", income: 500, expense: 200 }, { month: "2026-02", income: 0, expense: 0 }], faint).map((p) => p.month).join(","),
    "2022-01,2024-05,2026-01,2026-02",
    "no month for May 2023's 0.00; two accounts' 0.003 make 0.01 in May 2024; months with entries stay",
  );
  eq([...interestYears(faint)].sort().join(","), "2022,2024", "the same for years: 2023 and 2026 have nothing to show");
  eq(interestYears(inBase).sort().join(","), "2025,2026", "each year with interest once");
  eq(interestYears([{ date: "2025-12-10", amount: 0, unrated: "CLP" }, { date: "2024-12-10", amount: 0 }]).join(","), "2025", "a year whose interest has no rate is one too, as it is named there");
  eq(`${interestInYear(inBase, "2025")}|${interestInYear(inBase, "2026")}|${interestInYear(inBase, "")}|${interestInYear(inBase, "2024")}`, "640|100|740|0", "by year, and all years");
}

section("[account-view] a holding paid into its account at maturity, in the shared scan");
{
  // A bill on the broker: bought on 1 Mar 2026 for 9,600 (10 at 960), matures 1 Jun 2026 and
  // pays 10,000 into the broker, which opened with 20,000. Today is 16 Jun 2026.
  const broker: Account = { id: "K", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 20000, openingBalanceDate: "2026-01-01" };
  const bill = {
    id: "TB",
    name: "Bill",
    personId: "p1",
    accountId: "K",
    currency: "INR",
    assetClass: "debt",
    incomeMode: "accumulating",
    cashAccountId: "K",
    cashLinkFrom: "2026-01-01",
    maturityDate: "2026-06-01",
    autoPayout: { amount: 10000 },
  } as Holding;
  const bought: HoldingEvent = { id: "b", holdingId: "TB", date: "2026-03-01", type: "buy", units: 10, price: 960 };
  const value: HoldingEvent = { id: "v", holdingId: "TB", date: "2026-05-20", type: "valuation", amount: 9950, createdAt: "2026-05-20T10:00:00.000Z" };
  const state = {
    accounts: [broker],
    transactions: [],
    holdings: [bill],
    holdingEvents: [bought, value],
    fxRates: [],
    fx: { base: "INR", rates: { INR: 1 } },
    settings: { displayCurrency: "INR" },
  } as unknown as PortfolioState;
  const scan = scanBalances(state, "2026-06-16");
  // 20,000 - 9,600 + 10,000 = 20,400.
  eq(scan.balances.get("K"), 20400, "the broker has the payout");
  eq(holdingValuesToday([bill], scan.byHolding, "2026-06-16").get("TB"), null, "and the bill is worth nothing now, so net worth counts it once");
  eq(heldByAccount([bill], scan.byHolding).get("K")?.length, undefined, "it is no longer one of the broker's holdings");
  const rows = accountExtraRows(broker, scan.movements, undefined, () => "buy");
  eq(rows.map((r) => `${r.id}:${r.kind === "investment" ? `${r.eventType}:${r.auto === true}` : ""}:${r.delta}`).join(","), "inv:b:buy:false:-9600,inv:auto-payout:TB:sell:true:10000", "the ledger lists the payout as the app's, not an entry");
  // Before its day: still held, worth its value, and the broker has only the buy.
  const may = scanBalances(state, "2026-05-31");
  eq(`${may.balances.get("K")}|${holdingValuesToday([bill], may.byHolding, "2026-05-31").get("TB")}`, "10400|9950", "on 31 May: 10,400 in the broker and the bill worth 9,950");
  eq(heldByAccount([bill], may.byHolding).get("K")?.length, 1, "and the broker still holds it");
}

done();
