// Tests for the portfolio domain: holding XIRR/value/quality and net-worth
// rollups. Run with tsx (see package.json).

import {
  currentHoldingValue,
  dataQuality,
  eventsInOrder,
  fdAccrualValuation,
  fdMaturityInfo,
  fdMaturityWatch,
  fdValue,
  firstDepositDate,
  isFdDueSoon,
  holdingPnl,
  holdingXirr,
  netUnits,
  holdingNativeFlows,
  portfolioReturn,
  subsetNativeFlows,
  usedFallbackRate,
  validateFdInput,
  withFdAccrual,
  holdingMaturityDate,
  maturityOpen,
  takesMaturityDate,
  offersMaturityDate,
  maturityDateToSave,
} from "../src/features/portfolio/domain/holdings";
import { accountBalances, accountBalancesByPerson, accountReturnFlows, netWorth, sumAccountBalances, totalReturn } from "../src/features/portfolio/domain/networth";
import {
  categoryTotals,
  compileTxnFilter,
  filterTransactions,
  flowSummary,
  LEDGER_CUSTOM,
  ledgerFilter,
  monthlyTotals,
  secondaryFilterCount,
  ledgerView,
  sortTransactions,
  type LedgerContext,
  type LedgerSelection,
  type TxnFilter,
} from "../src/features/portfolio/domain/transactions";
import {
  autopayId,
  desiredAutopayTransfers,
  isAutopayTransaction,
  planAutopayReconcile,
  parseAutopayId,
  withDuePayments,
} from "../src/features/portfolio/domain/autopay";
import {
  accountOptions,
  categoryOptions,
  composeAccountExtras,
  fdMaturityStatus,
  ledgerOrderNote,
  makeFxAt,
  missingRateNote,
  personOptions,
  accountFilterChoices,
  canHoldHoldings,
  CURRENCY_CHOICES,
  peopleChoices,
  referenceSummary,
  txnOwnerLabel,
} from "../src/features/portfolio/ui/helpers";
import { formatRate, fxEntry, postedAmounts, type FxEntryInput } from "../src/features/portfolio/domain/fx-entry";
import { planSettle } from "../src/features/portfolio/domain/fd-settle";
import {
  accountRatePoints,
  HISTORY_SINCE,
  historicalPerUsd,
  holdingRatePoints,
  neededRates,
  rateIsExact,
  snapshotDates,
  sortedByDate,
  withRateHistory,
  type RateHistory,
} from "../src/features/portfolio/domain/fx-history";
import type { PortfolioState } from "../src/features/portfolio/state/store";
import { afterAutopay, balanceNote, changeText, figuresForMerge, figuresOf, listedNames, mergeFigures, netWorthNote, stateAfterMerge, type MergeFigures } from "../src/features/portfolio/ui/merge-figures";
import { planMerge, type MergePlan } from "../src/lib/sync/merge";
import type { Keyed } from "../src/lib/sync/diff";
import { accruedInterest, compoundValue } from "../src/lib/money/interest";
import { xirr, type Cashflow } from "../src/lib/money/xirr";
import { addDaysIso, addMonthsIso, addTenureIso, daysBetweenIso, daysInMonth, ddmmyyyyToIso, formatDdmmyyyy, isoFromParts, isoToDdmmyyyy, typedDateToIso } from "../src/lib/util/date";
import type { Account, Category, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { done, eq, near, ok, section } from "./_harness";
import {
  ALL,
  choiceSummary,
  effectiveChoice,
  NO_CATEGORY,
  normalizeChoice,
  paidCurrency,
  picker,
  setPicked,
  sharedMembers,
  toggleChoice,
  type Choice,
} from "../src/features/portfolio/domain/choice";
import {
  compileHoldingFilter,
  effectiveHoldingFilter,
  holdingSecondaryCount,
  NO_ACCOUNT,
  sortHoldings,
  type HoldingFilter,
  type HoldingRank,
} from "../src/features/portfolio/domain/holding-filter";

const ev = (e: Partial<HoldingEvent> & Pick<HoldingEvent, "type" | "date">): HoldingEvent => ({
  id: Math.random().toString(36).slice(2),
  holdingId: "h1",
  ...e,
});

// ---------------------------------------------------------------------------
section("[networth] unconvertible cross-currency transfer is skipped, not mis-booked");
{
  const accounts: Account[] = [
    { id: "A1", name: "USD", type: "bank", currency: "USD", personId: "shared" },
    { id: "A2", name: "INR", type: "bank", currency: "INR", personId: "shared" },
  ];
  const txns: Transaction[] = [
    {
      id: "t1",
      date: "2026-01-01",
      type: "transfer",
      accountId: "A1",
      personId: "shared",
      amount: 100,
      currency: "USD",
      transferToAccountId: "A2",
      updatedAt: "",
    },
  ];
  const noInr: FxTable = { base: "USD", rates: { USD: 1 } }; // no INR rate
  const bal = accountBalances(accounts, txns, noInr);
  eq(bal.get("A1"), 0, "source NOT debited (whole transfer skipped when unconvertible)");
  eq(bal.get("A2"), 0, "dest NOT credited a mis-scaled raw amount");
  const fx: FxTable = { base: "USD", rates: { USD: 1, INR: 80 } };
  const bal2 = accountBalances(accounts, txns, fx);
  eq(bal2.get("A1"), -100, "with a rate: source debited 100 USD");
  near(bal2.get("A2") ?? 0, 8000, 0, "dest credited 100 USD → 8000 INR");
}

section("[holding] opening units without a cost → gain unknown, not full value");
{
  const events = [
    ev({ type: "opening", date: "2025-01-01", units: 10 }), // quantity set, cost blank
    ev({ type: "valuation", date: "2026-06-28", amount: 20000 }),
  ];
  const pnl = holdingPnl(events);
  eq(pnl.invested, 0, "invested 0 (no cost recorded)");
  near(pnl.value ?? 0, 20000, 0, "value present");
  eq(pnl.absoluteGain, null, "gain null (cost unknown) — NOT 20000 as a free gain");
}

section("[holding] SELLING an unknown-basis position doesn't fake a realized gain");
{
  const events = [
    ev({ type: "opening", date: "2025-01-01", units: 10 }), // quantity only, no cost
    ev({ type: "sell", date: "2026-01-01", units: 10, price: 200 }), // proceeds 2000
  ];
  const pnl = holdingPnl(events);
  eq(pnl.invested, 0, "no cost recorded");
  near(pnl.income, 2000, 0, "proceeds counted as income");
  eq(pnl.absoluteGain, null, "gain null (basis unknown) — NOT 2000 as a fake realized gain");
}

section("[holding] closed position WITH a real basis still reports realized gain");
{
  const events = [
    ev({ type: "buy", date: "2025-01-01", units: 10, price: 100 }), // invested 1000
    ev({ type: "sell", date: "2026-01-01", units: 10, price: 150 }), // proceeds 1500
  ];
  const pnl = holdingPnl(events);
  near(pnl.invested, 1000, 0, "invested 1000");
  eq(pnl.absoluteGain, 500, "realized gain 1500 − 1000");
}

section("[holding] fully-sold FRACTIONAL position is closed (float residue snapped)");
{
  const events = [
    ev({ type: "buy", date: "2025-01-01", units: 0.1, price: 100 }),
    ev({ type: "buy", date: "2025-02-01", units: 0.2, price: 100 }),
    ev({ type: "sell", date: "2026-01-01", units: 0.3, price: 150 }),
  ];
  eq(netUnits(events), 0, "0.1 + 0.2 − 0.3 snaps to 0 (not 5.5e-17)");
  eq(currentHoldingValue(events), null, "closed → no current value");
  near(holdingPnl(events).absoluteGain ?? NaN, 15, 1e-9, "realized gain 0.3×(150−100)=15 (not null)");
}

section("[holding] a valuation AFTER a sell-out doesn't inflate value / net worth");
{
  const events = [
    ev({ type: "buy", date: "2025-01-01", units: 100, price: 100 }), // invested 10000
    ev({ type: "sell", date: "2026-01-01", units: 100, price: 150 }), // proceeds 15000, closed
    ev({ type: "valuation", date: "2026-02-01", amount: 9999 }), // stray valuation
  ];
  eq(currentHoldingValue(events), null, "closed → ignore the stray valuation (not 9999)");
  near(holdingPnl(events).absoluteGain ?? NaN, 5000, 1e-9, "realized 15000−10000 = 5000 (NOT 14999)");
}

section("[holding] netUnits counts opening units (live-priceable position)");
{
  // Amount-only opening → units untracked (can't live-price).
  eq(netUnits([ev({ type: "opening", date: "2025-01-01", amount: 5000 })]), null, "amount-only opening → null");
  // Opening with units + a later buy → summed net position.
  const units = netUnits([
    ev({ type: "opening", date: "2025-01-01", units: 0.085, amount: 5000 }),
    ev({ type: "buy", date: "2026-01-01", units: 0.01, price: 60000 }),
  ]);
  near(units ?? 0, 0.095, 0, "opening units + buy units");
}

// ---------------------------------------------------------------------------
section("[holding] legacy opening + valuation → estimated since-inception XIRR");
{
  // Invest 100k in 2020, worth 200k in 2024 → 2^(1/4) - 1 ≈ 18.92%.
  const events = [
    ev({ type: "opening", date: "2020-01-01", amount: 100_000 }),
    ev({ type: "valuation", date: "2024-01-01", amount: 200_000 }),
  ];
  const r = holdingXirr(events, { asOf: "2024-01-01" });
  // actual/365 day count over a span that includes a leap day → tol a touch loose.
  near(r ?? NaN, Math.pow(2, 0.25) - 1, 5e-3, "≈18.9% since-inception");
  eq(dataQuality(events), "cost-estimate", "data quality = cost-estimate");
  eq(currentHoldingValue(events), 200_000, "current value = latest valuation");
}

section("[holding] value-only (no cost) → XIRR null, quality value-only");
{
  const events = [ev({ type: "valuation", date: "2024-01-01", amount: 50_000 })];
  eq(holdingXirr(events, { asOf: "2024-06-01" }), null, "no cost basis → XIRR null");
  eq(dataQuality(events), "value-only", "data quality = value-only");
}

section("[holding] complete history (buys) → quality complete + accumulating skips dividends");
{
  const events = [
    ev({ type: "buy", date: "2022-01-01", units: 100, price: 100 }), // -10,000
    ev({ type: "buy", date: "2023-01-01", units: 50, price: 120 }), // -6,000
    ev({ type: "valuation", date: "2024-01-01", amount: 20_000 }),
  ];
  eq(dataQuality(events), "complete", "data quality = complete");
  const pnl = holdingPnl(events);
  near(pnl.invested, 16_000, 1e-9, "invested = 16,000");
  near(pnl.absoluteGain ?? NaN, 4_000, 1e-9, "absolute gain = 4,000 (no dividends needed)");
  const r = holdingXirr(events, { asOf: "2024-01-01" });
  ok(r !== null && r > 0, "positive XIRR computed");
}

section("[holding] same-date valuation: the most recently recorded one wins");
{
  const events = [
    ev({ type: "valuation", date: "2026-06-01", amount: 1000, createdAt: "2026-06-01T10:00:00Z" }),
    ev({ type: "valuation", date: "2026-06-01", amount: 1500, createdAt: "2026-06-01T11:00:00Z" }),
  ];
  eq(currentHoldingValue(events), 1500, "corrected (later createdAt) value wins, not the stale first");
}

section("[holding] same-DAY activity after a valuation makes it stale (createdAt order)");
{
  const events = [
    ev({ type: "buy", date: "2026-06-01", units: 100, price: 100, createdAt: "2026-06-01T09:00:00Z" }),
    ev({ type: "valuation", date: "2026-06-01", amount: 12_000, createdAt: "2026-06-01T10:00:00Z" }),
    // sell entered LATER the same calendar day → valuation is now stale
    ev({ type: "sell", date: "2026-06-01", units: 100, price: 130, createdAt: "2026-06-01T11:00:00Z" }),
  ];
  eq(currentHoldingValue(events), null, "valuation stale (same-day sell recorded after it)");
}

section("[holding] legacy same-day valuation+sell with NO createdAt → conservatively stale");
{
  // No createdAt on either (imported/legacy) → can't order → fail to honest "—"
  // instead of a UUID coin-flip that might show a fresh value for a sold position.
  const events = [
    ev({ type: "valuation", date: "2026-06-01", amount: 12_000 }),
    ev({ type: "sell", date: "2026-06-01", units: 100, price: 130 }),
  ];
  eq(currentHoldingValue(events), null, "ambiguous same-day legacy → stale (null)");
}

section("[holding] same-day valuation recorded AFTER activity is current (not stale)");
{
  const events = [
    ev({ type: "buy", date: "2026-06-01", units: 100, price: 100, createdAt: "2026-06-01T09:00:00Z" }),
    ev({ type: "valuation", date: "2026-06-01", amount: 12_000, createdAt: "2026-06-01T11:00:00Z" }),
  ];
  eq(currentHoldingValue(events), 12_000, "valuation after the buy is current");
}

section("[holding] XIRR is null for an OPEN position with a stale valuation");
{
  const events = [
    ev({ type: "buy", date: "2022-01-01", units: 200, price: 100 }), // -20,000
    ev({ type: "valuation", date: "2022-06-01", amount: 25_000 }), // stale: sell is later
    ev({ type: "sell", date: "2023-01-01", units: 100, price: 160 }), // +16,000, 100 units still held
  ];
  eq(currentHoldingValue(events), null, "value null (stale)");
  eq(holdingXirr(events, { asOf: "2023-06-01" }), null, "XIRR null too — no confident wrong number");
}

section("[holding] XIRR null for opening+adjustment with no real value");
{
  const events = [
    ev({ type: "opening", date: "2020-01-01", amount: 100_000 }),
    ev({ type: "adjustment", date: "2021-01-01", amount: 5_000 }),
  ];
  eq(holdingXirr(events, { asOf: "2022-01-01" }), null, "no closing valuation / not closed → XIRR null");
}

section("[holding] valuation stale after a sell is NOT double-counted");
{
  const events = [
    ev({ type: "buy", date: "2022-01-01", units: 100, price: 100 }), // -10,000
    ev({ type: "valuation", date: "2022-06-01", amount: 12_000 }), // stale: sell is later
    ev({ type: "sell", date: "2023-01-01", units: 100, price: 150 }), // +15,000
  ];
  eq(currentHoldingValue(events), null, "stale valuation → null current value");
  eq(holdingPnl(events).value, null, "pnl value null (no phantom closing inflow)");
  const x = holdingXirr(events, { asOf: "2024-01-01" });
  ok(x !== null && x > 0, "realized XIRR from buy+sell only");
}

section("[holding] fully-closed position reports realized gain (not —)");
{
  const events = [
    ev({ type: "buy", date: "2022-01-01", units: 100, price: 100 }), // -10,000
    ev({ type: "sell", date: "2023-01-01", units: 100, price: 150 }), // +15,000, units net 0
  ];
  const pnl = holdingPnl(events);
  eq(pnl.value, null, "no current value (position closed)");
  near(pnl.absoluteGain ?? NaN, 5_000, 1e-9, "realized gain = 15,000 − 10,000");
}

section("[holding] a dividend after the latest valuation leaves it counting (BUG-131)");
{
  const events = [
    ev({ type: "buy", date: "2022-01-01", units: 100, price: 100 }),
    ev({ type: "valuation", date: "2023-01-01", amount: 13_000 }),
    ev({ type: "dividend", date: "2023-06-01", amount: 500 }), // after valuation
  ];
  eq(currentHoldingValue(events), 13_000, "still the 13,000");
  eq(dataQuality(events), "complete", "nothing is missing");
  eq(holdingPnl(events).absoluteGain, 3_500, "gain = 13,000 + 500 paid out - 10,000 paid");
}

section("[holding] the yearly return goes up to the day it is for, not to that of the last value (BUG-176)");
{
  // A year of 365 days, so the return is what came in for what was paid.
  const bought = ev({ type: "opening", date: "2026-01-01", amount: 60_000, createdAt: "2026-01-01T09:00:00Z" });
  const day365 = { asOf: "2027-01-01" };
  const paid = (amount: number) => ev({ type: "dividend", date: "2027-01-01", amount });
  near(holdingXirr([bought, ev({ type: "valuation", date: "2026-01-01", amount: 60_000, createdAt: "2026-01-01T10:00:00Z" }), paid(1_500)], day365) ?? NaN, 0.025, 1e-9, "valued on the day it was bought: 1,500 / 60,000");
  near(holdingXirr([bought, ev({ type: "valuation", date: "2026-01-31", amount: 55_000 }), paid(2_000)], day365) ?? NaN, -0.05, 1e-9, "worth 5,000 less, 2,000 paid out: -3,000 / 60,000");
  // Sold for 66,000 after a year. It ended there: 10%, whenever it is looked at.
  const sold = [bought, ev({ type: "valuation", date: "2026-06-01", amount: 63_000 }), ev({ type: "sell", date: "2027-01-01", amount: 66_000, closes: true })];
  for (const asOf of ["2027-01-01", "2030-01-01"]) near(holdingXirr(sold, { asOf }) ?? NaN, 0.1, 1e-9, `sold, and looked at on ${asOf}`);
}

section("[holding] no yearly return in the first 30 days, nor above 1,000% a year (BUG-176)");
{
  // Bought and valued on one day, as when "Since" is left empty.
  const added = (cost: number, value: number) => [
    ev({ type: "opening", date: "2026-01-01", amount: cost, createdAt: "2026-01-01T09:00:00Z" }),
    ev({ type: "valuation", date: "2026-01-01", amount: value, createdAt: "2026-01-01T10:00:00Z" }),
  ];
  const blended = (events: HoldingEvent[], asOf: string) =>
    portfolioReturn([{ id: "h1", name: "Flat", personId: "p", assetClass: "realestate", currency: "INR", incomeMode: "accumulating" }], new Map([["h1", events]]), "INR", () => ({ base: "INR", rates: {} }), asOf);
  const shows = (events: HoldingEvent[], asOf: string, want: number | null, what: string) => {
    for (const [where, got] of [["its own", holdingXirr(events, { asOf })], ["blended", blended(events, asOf).xirr]] as const) {
      if (want === null) eq(got, null, `${what}: none (${where})`);
      else near(got ?? NaN, want, 1e-6, `${what} (${where})`);
    }
  };
  const small = added(50_000, 51_000);
  shows(small, "2026-01-02", null, "2% up after a day");
  shows(small, "2026-01-30", null, "after 29 days");
  shows(small, "2026-01-31", Math.pow(1.02, 365 / 30) - 1, "after 30 days: 1.02 ^ (365 / 30) - 1");
  shows(added(50_000, 49_000), "2026-01-30", null, "2% down after 29 days");
  shows(added(50_000, 45_000), "2026-01-31", Math.pow(0.9, 365 / 30) - 1, "10% down after 30 days: 0.9 ^ (365 / 30) - 1");
  // Worth twice its cost: 2 ^ (365 / days) - 1 is 10 at 105.5 days.
  const twice = added(3_000_000, 6_000_000);
  shows(twice, "2026-04-16", null, "twice its cost after 105 days, 1,013% a year");
  shows(twice, "2026-04-17", Math.pow(2, 365 / 106) - 1, "after 106 days, 988% a year");
  eq(blended(twice, "2026-01-02").absoluteGain, 3_000_000, "the gain shows from the first day");
  // Worth what it cost: 0 at any age, and not the -0.0% (in red) of a solver that ends just below it.
  const even = added(60_000, 60_000);
  const off = Array.from({ length: 300 }, (_, i) => new Date(Date.UTC(2026, 0, 31 + i)).toISOString().slice(0, 10)).filter((d) => holdingXirr(even, { asOf: d }) !== 0 || blended(even, d).xirr !== 0);
  eq(off.length, 0, "worth what it cost: 0 on each of 300 days");
  shows(added(60_000, 60_030), "2027-01-01", 0.0005, "30 on 60,000 in a year is a return, not 0");
  // Sold: what counts is how long it was held, not when it is looked at.
  const sold = (date: string) => [ev({ type: "opening", date: "2026-01-01", amount: 60_000 }), ev({ type: "sell", date, amount: 61_000, closes: true })];
  shows(sold("2026-01-11"), "2027-01-01", null, "sold after 10 days");
  shows(sold("2026-01-31"), "2027-01-01", Math.pow(61 / 60, 365 / 30) - 1, "sold after 30 days");
}

section("[holding] payout dividend counted as inflow");
{
  const noDiv = [
    ev({ type: "buy", date: "2022-01-01", units: 100, price: 100 }),
    ev({ type: "valuation", date: "2024-01-01", amount: 11_000 }),
  ];
  const withDiv = [
    ev({ type: "buy", date: "2022-01-01", units: 100, price: 100 }),
    ev({ type: "dividend", date: "2023-01-01", amount: 1_000 }),
    ev({ type: "valuation", date: "2024-01-01", amount: 11_000 }),
  ];
  const a = holdingXirr(noDiv, { asOf: "2024-01-01" }) ?? 0;
  const b = holdingXirr(withDiv, { asOf: "2024-01-01" }) ?? 0;
  ok(b > a, "dividend inflow raises XIRR");
}

// ---------------------------------------------------------------------------
section("[networth] account balances from transactions");
{
  const accounts: Account[] = [
    { id: "A1", name: "Checking", type: "bank", currency: "USD", personId: "p1" },
    { id: "A2", name: "Savings", type: "bank", currency: "USD", personId: "p1" },
  ];
  const txns: Transaction[] = [
    { id: "t1", date: "2024-01-01", type: "income", accountId: "A1", personId: "p1", amount: 1000, currency: "USD", updatedAt: "" },
    { id: "t2", date: "2024-01-02", type: "expense", accountId: "A1", personId: "p1", amount: 300, currency: "USD", updatedAt: "" },
    { id: "t3", date: "2024-01-03", type: "transfer", accountId: "A1", personId: "p1", amount: 200, currency: "USD", transferToAccountId: "A2", updatedAt: "" },
  ];
  const bal = accountBalances(accounts, txns);
  near(bal.get("A1") ?? NaN, 500, 1e-9, "A1 = 1000 - 300 - 200 = 500");
  near(bal.get("A2") ?? NaN, 200, 1e-9, "A2 = +200 from transfer");
}

section("[networth] expense on a SHARED account is attributed to the txn owner, not 'shared'");
{
  const accounts: Account[] = [
    { id: "A1", name: "Shared", type: "bank", currency: "USD", personId: "shared" },
  ];
  const txns: Transaction[] = [
    { id: "i1", date: "2026-01-01", type: "income", accountId: "A1", personId: "shared", amount: 1000, currency: "USD", updatedAt: "" },
    { id: "e1", date: "2026-02-01", type: "expense", accountId: "A1", personId: "p1", amount: 300, currency: "USD", updatedAt: "" },
  ];
  const fx = { base: "USD", rates: {} };
  const balances = accountBalances(accounts, txns, fx);
  near(balances.get("A1") ?? NaN, 700, 1e-9, "account total = 1000 − 300");
  const balancesByPerson = accountBalancesByPerson(accounts, txns, fx);
  const nw = netWorth({ accounts, balances, balancesByPerson, holdings: [], holdingValues: new Map(), fx });
  near(nw.byPerson["shared"] ?? NaN, 1000, 1e-9, "shared keeps the +1000 income");
  near(nw.byPerson["p1"] ?? NaN, -300, 1e-9, "p1 is charged the −300 expense (not 'shared')");
  near((nw.byPerson["shared"] ?? 0) + (nw.byPerson["p1"] ?? 0), nw.total, 1e-9, "per-person sums to total");
  near(nw.total, 700, 1e-9, "total = 700");
}

section("[networth] excludeFromBalance (historical) transactions don't move balances");
{
  const accounts: Account[] = [{ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "p1" }];
  const txns: Transaction[] = [
    { id: "i1", date: "2026-01-01", type: "income", accountId: "A1", personId: "p1", amount: 1000, currency: "USD", updatedAt: "" },
    { id: "h1", date: "2020-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 500, currency: "USD", excludeFromBalance: true, updatedAt: "" },
  ];
  near(accountBalances(accounts, txns).get("A1") ?? NaN, 1000, 1e-9, "historical expense excluded → balance unchanged");
}

section("[networth] multi-currency rollup: total / assets / liabilities / per-person / allocation");
{
  const accounts: Account[] = [
    { id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "p1" },
    { id: "L1", name: "Loan", type: "liability", currency: "USD", personId: "p1" },
  ];
  const holdings: Holding[] = [
    { id: "H1", name: "Index Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" },
  ];
  const result = netWorth({
    accounts,
    balances: new Map([["A1", 1000], ["L1", -500]]),
    holdings,
    holdingValues: new Map([["H1", 16_000]]), // 16,000 INR / 80 = 200 USD
    fx: { base: "USD", rates: { INR: 80 } },
  });
  near(result.assets, 1200, 1e-9, "assets = 1000 + 200");
  near(result.liabilities, 500, 1e-9, "liabilities = 500");
  near(result.total, 700, 1e-9, "net worth = 700");
  near(result.byPerson["p1"] ?? NaN, 700, 1e-9, "p1 net = 700");
  near(result.byAssetClass.equity ?? NaN, 200, 1e-9, "equity allocation = 200 USD");
}

section("[networth] a self-transfer (same account both legs) nets to zero");
{
  const accounts: Account[] = [{ id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "shared" }];
  const txns: Transaction[] = [
    { id: "i1", date: "2025-01-01", type: "income", accountId: "A1", personId: "shared", amount: 1000, currency: "USD", updatedAt: "" },
    // Both legs land on A1 — must net out, not double-apply (per-leg, not total-effect).
    { id: "t1", date: "2025-02-01", type: "transfer", accountId: "A1", personId: "shared", amount: 100, currency: "USD", transferToAccountId: "A1", updatedAt: "" },
  ];
  near(accountBalances(accounts, txns).get("A1") ?? NaN, 1000, 1e-9, "self-transfer leaves the balance unchanged");
}

section("[networth] a cross-currency transfer is credited at the TRANSFER-date rate, not today's");
{
  const accounts: Account[] = [
    { id: "USD", name: "US", type: "bank", currency: "USD", personId: "shared" },
    { id: "INR", name: "IN", type: "bank", currency: "INR", personId: "shared" },
  ];
  const txns: Transaction[] = [
    { id: "t1", date: "2024-01-01", type: "transfer", accountId: "USD", personId: "shared", amount: 100, currency: "USD", transferToAccountId: "INR", updatedAt: "" },
  ];
  const atTransfer: FxTable = { base: "USD", rates: { USD: 1, INR: 80 } }; // rate on the transfer day
  const atToday: FxTable = { base: "USD", rates: { USD: 1, INR: 100 } }; // INR has since depreciated
  const fxAt = (date: string): FxTable => (date <= "2024-06-01" ? atTransfer : atToday);
  // Per-date resolver → the credit is LOCKED at the transfer-date rate (100·80 = 8000 INR),
  // so the INR balance doesn't drift as today's rate changes.
  near(accountBalances(accounts, txns, fxAt).get("INR") ?? NaN, 8000, 1e-9, "credited 8000 INR (transfer-date rate)");
  near(accountBalances(accounts, txns, fxAt).get("USD") ?? NaN, -100, 1e-9, "source debited 100 USD");
  // A plain table still converts at that table — unchanged behaviour for existing callers.
  near(accountBalances(accounts, txns, atToday).get("INR") ?? NaN, 10000, 1e-9, "single table → that table's rate (10000)");
}

section("[networth] transfer to a MISSING account is skipped whole (no money LOST)");
{
  const accounts: Account[] = [
    { id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "p1" },
  ]; // dest account "A2" intentionally absent (incomplete import / cross-device snapshot)
  const txns: Transaction[] = [
    { id: "t1", date: "2024-01-01", type: "income", accountId: "A1", personId: "p1", amount: 1000, currency: "USD", updatedAt: "" },
    { id: "t2", date: "2024-01-02", type: "transfer", accountId: "A1", personId: "p1", amount: 300, currency: "USD", transferToAccountId: "A2", updatedAt: "" },
  ];
  const bal = accountBalances(accounts, txns);
  near(bal.get("A1") ?? NaN, 1000, 1e-9, "source NOT debited when dest is missing (whole transfer skipped)");
  const nw = netWorth({ accounts, balances: bal, balancesByPerson: accountBalancesByPerson(accounts, txns), holdings: [], holdingValues: new Map(), fx: { base: "USD", rates: {} } });
  near(nw.total, 1000, 1e-9, "net worth = 1000 — the 300 did not vanish");
}

section("[networth] transfer FROM a missing account is skipped whole (no money FABRICATED)");
{
  const accounts: Account[] = [
    { id: "A2", name: "Brokerage", type: "brokerage", currency: "USD", personId: "p1" },
  ]; // source account "A1" absent
  const txns: Transaction[] = [
    { id: "t1", date: "2024-01-01", type: "transfer", accountId: "A1", personId: "p1", amount: 300, currency: "USD", transferToAccountId: "A2", updatedAt: "" },
  ];
  const bal = accountBalances(accounts, txns);
  near(bal.get("A2") ?? NaN, 0, 1e-9, "dest NOT credited when source is missing (no money created)");
  const nw = netWorth({ accounts, balances: bal, balancesByPerson: accountBalancesByPerson(accounts, txns), holdings: [], holdingValues: new Map(), fx: { base: "USD", rates: {} } });
  near(nw.total, 0, 1e-9, "net worth = 0 — nothing fabricated");
}

section("[networth] valid same-currency transfer nets to zero + per-person sums to total");
{
  const accounts: Account[] = [
    { id: "A1", name: "Bank", type: "bank", currency: "USD", personId: "p1" },
    { id: "A2", name: "Brokerage", type: "brokerage", currency: "USD", personId: "p2" },
  ];
  const txns: Transaction[] = [
    { id: "t1", date: "2024-01-01", type: "income", accountId: "A1", personId: "p1", amount: 1000, currency: "USD", updatedAt: "" },
    { id: "t2", date: "2024-01-02", type: "transfer", accountId: "A1", personId: "shared", amount: 400, currency: "USD", transferToAccountId: "A2", updatedAt: "" },
  ];
  const bal = accountBalances(accounts, txns);
  near(bal.get("A1") ?? NaN, 600, 1e-9, "A1 = 1000 − 400");
  near(bal.get("A2") ?? NaN, 400, 1e-9, "A2 = +400");
  const nw = netWorth({ accounts, balances: bal, balancesByPerson: accountBalancesByPerson(accounts, txns), holdings: [], holdingValues: new Map(), fx: { base: "USD", rates: {} } });
  near(nw.total, 1000, 1e-9, "net worth = 1000 (transfer nets to zero)");
  const sumByPerson = Object.values(nw.byPerson).reduce((s, v) => s + v, 0);
  near(sumByPerson, nw.total, 1e-9, "sum(byPerson) === total");
}

section("[networth] BUG-06: money moved between two people's accounts moves between them");
{
  const fx = { base: "USD" as const, rates: {} };
  // Asha earns 1,000 into her account, moves 400 to Ravi's, Ravi spends 100 (marked as his).
  // The accounts hold 600 and 300, so that is what each person has.
  const accounts: Account[] = [
    { id: "A", name: "Asha bank", type: "bank", currency: "USD", personId: "asha" },
    { id: "R", name: "Ravi bank", type: "bank", currency: "USD", personId: "ravi" },
    { id: "J", name: "Joint", type: "bank", currency: "USD", personId: "shared" },
  ];
  const t = (id: string, type: Transaction["type"], accountId: string, personId: string, amount: number, to?: string): Transaction => ({
    id, date: "2024-01-0" + id.slice(-1), type, accountId, personId, amount, currency: "USD", updatedAt: "", ...(to ? { transferToAccountId: to } : {}),
  });
  const case1 = [t("t1", "income", "A", "asha", 1000), t("t2", "transfer", "A", "shared", 400, "R"), t("t3", "expense", "R", "ravi", 100)];
  const nw1 = netWorth({ accounts, balances: accountBalances(accounts, case1), balancesByPerson: accountBalancesByPerson(accounts, case1), holdings: [], holdingValues: new Map(), fx });
  eq(`${nw1.byPerson.asha}|${nw1.byPerson.ravi}|${nw1.byPerson.shared ?? 0}|${nw1.total}`, "600|300|0|900", "Asha 600, Ravi 300, Shared 0, total 900");
  // Asha earns 5,000, moves 2,000 to the joint account, 1,500 of shared bills are paid from it.
  const case2 = [t("t1", "income", "A", "asha", 5000), t("t2", "transfer", "A", "shared", 2000, "J"), t("t3", "expense", "J", "shared", 1500)];
  const nw2 = netWorth({ accounts, balances: accountBalances(accounts, case2), balancesByPerson: accountBalancesByPerson(accounts, case2), holdings: [], holdingValues: new Map(), fx });
  eq(`${nw2.byPerson.asha}|${nw2.byPerson.shared}|${nw2.total}`, "3000|500|3500", "Asha 3,000, Shared 500 (the joint account), total 3,500");
  // Between one owner's own accounts nothing moves between people.
  const own: Account[] = [accounts[0], { id: "A2", name: "Asha savings", type: "bank", currency: "USD", personId: "asha" }];
  const case3 = [t("t1", "income", "A", "asha", 1000), t("t2", "transfer", "A", "shared", 700, "A2")];
  const nw3 = netWorth({ accounts: own, balances: accountBalances(own, case3), balancesByPerson: accountBalancesByPerson(own, case3), holdings: [], holdingValues: new Map(), fx });
  eq(`${nw3.byPerson.asha}|${nw3.byPerson.shared ?? 0}`, "1000|0", "a transfer between one person's accounts: Asha keeps 1,000, nothing in Shared");
}

section("[portfolio] money-weighted return (XIRR) across holdings, multi-currency");
{
  const usd: FxTable = { base: "USD", rates: { USD: 1, INR: 80 } };
  const fxAt = (): FxTable => usd; // flat rates for the test
  const holdings: Holding[] = [
    { id: "H1", name: "US ETF", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
    { id: "H2", name: "IN Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" },
    { id: "H3", name: "No basis", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const events = new Map<string, HoldingEvent[]>([
    // +50% over exactly one year (buy 100 → worth 150).
    ["H1", [ev({ type: "buy", date: "2024-01-01", units: 100, price: 1 }), ev({ type: "valuation", date: "2025-01-01", amount: 150 })]],
    // INR holding, also +50% over the year (8000 INR → 12000 INR); converts to USD 1:80.
    ["H2", [ev({ type: "buy", date: "2024-01-01", units: 80, price: 100 }), ev({ type: "valuation", date: "2025-01-01", amount: 12000 })]],
    // value-only (no cost basis) → excluded from the return.
    ["H3", [ev({ type: "valuation", date: "2025-01-01", amount: 999 })]],
  ]);
  const r = portfolioReturn(holdings, events, "USD", fxAt, "2025-01-01");
  eq(r.included, 2, "the two cost-basis holdings contribute; value-only one excluded");
  eq(r.total, 3, "all three counted in the total");
  near(r.invested, 200, 1e-9, "invested = 100 USD + 8000 INR/80 = 200 USD");
  near(r.value, 300, 1e-9, "value = 150 USD + 12000 INR/80 = 300 USD");
  near(r.xirr ?? NaN, 0.5, 0.02, "~50% p.a. money-weighted (both holdings +50% over 1y)");
}

section("[fx-history] returns use the real rate of each cashflow's day, not today's");
{
  // A US fund: $10,000 bought 2020-01-15 when $1 = ₹71.4, worth $15,000 on 2026-12-05 at ₹83.5.
  // The device only has rates cached from 2026, which is what makes the old figure wrong.
  const asOf = "2026-12-05";
  const holdings: Holding[] = [{ id: "voo", name: "VOO", personId: "p", assetClass: "equity", currency: "USD", incomeMode: "accumulating" }];
  const events = new Map<string, HoldingEvent[]>([
    ["voo", [ev({ type: "buy", date: "2020-01-15", units: 100, price: 100 }), ev({ type: "valuation", date: asOf, amount: 15000 })]],
  ]);
  const snap = (date: string, inr: number) => ({ id: date, date, base: "USD", rates: { USD: 1, INR: inr, AED: 3.6725 } });
  const snaps = [snap("2026-06-01", 83.0), snap("2026-12-05", 83.5)];
  const fxAt = makeFxAt(snaps, "INR", { base: "INR", rates: { INR: 1, USD: 1 / 83.5, AED: 3.6725 / 83.5 } });
  const dates = snapshotDates(snaps);
  const years = (Date.parse(asOf) - Date.parse("2020-01-15")) / (365 * 86_400_000);

  const before = portfolioReturn(holdings, events, "INR", fxAt, asOf, (d, c) => rateIsExact({}, dates, d, c));
  eq(before.approximate, 1, "without the 2020 rate the holding is flagged approximate");
  near(before.invested, 10000 * 83.0, 1e-6, "…and its cost falls back to the earliest cached rate (₹83.0), not what was paid");

  const history: RateHistory = { "2020-01-15": { INR: 71.4 } };
  const withH = withRateHistory(fxAt, history, "INR", dates, asOf);
  const after = portfolioReturn(holdings, events, "INR", withH, asOf, (d, c) => rateIsExact(history, dates, d, c));
  near(after.xirr ?? NaN, Math.pow((15000 * 83.5) / (10000 * 71.4), 1 / years) - 1, 1e-4, "XIRR in INR includes the dollar's rise: (1,252,500 / 714,000)^(1/years) − 1 ≈ 8.49%");
  near(after.invested, 714000, 1e-6, "invested is what was actually paid in rupees then (10,000 × 71.4)");
  near(after.value, 15000 * 83.5, 1e-6, "value is today's rupee value");
  near(after.absoluteGain ?? NaN, 15000 * 83.5 - 714000, 1e-6, "gain includes the currency gain (₹538,500)");
  eq(after.approximate, 0, "nothing approximate once the 2020 rate is known");

  // A date the app saw keeps its live table untouched, so today's manual overrides still apply.
  const live = fxAt("2026-12-05");
  ok(withH("2026-12-05") === live, "a date with a live snapshot is passed through unchanged");
  // AED is pegged: known for any date since 1997 without fetching, re-expressed in INR.
  const aed = withRateHistory(fxAt, history, "INR", dates, asOf)("2020-01-15");
  near(aed.rates.AED ?? NaN, 3.6725 / 71.4, 1e-12, "AED per INR on 2020-01-15 = 3.6725 / 71.4 (peg over the day's INR rate)");
  eq(historicalPerUsd({}, "1990-01-01", "AED"), null, "before the peg there is no assumed AED rate");
  ok(historicalPerUsd({}, "1997-11-01", "AED") === 3.6725 && historicalPerUsd({}, "1997-10-31", "AED") === null, "the peg applies from 1997-11-01");
  // A home currency with no past rate that day and no USD in the table: nothing to re-express
  // through, so the table is used as it is rather than guessed at.
  const noUsd = (): FxTable => ({ base: "CLP", rates: { CLP: 1, INR: 0.1 } });
  ok(withRateHistory(noUsd, { "2020-01-15": { INR: 71.4 } }, "CLP", [], asOf)("2020-01-15").rates.INR === 0.1, "no way to re-express: the plain table stands");
}

section("[fx-history] only the missing past rates are asked for");
{
  const asOf = "2026-12-05";
  const h = (id: string, currency: string): Holding => ({ id, name: id, personId: "p", assetClass: "equity", currency, incomeMode: "accumulating" });
  // A current value, so the holding counts in the return (a holding without one is left out).
  const val = (date = asOf) => ev({ type: "valuation", date, amount: 1, createdAt: "z" });
  const buy = (date: string, units = 1) => ev({ type: "buy", date, units, price: 1, createdAt: "a" });
  // What the planner is given on screen: the points the returns convert.
  const need = (hs: Holding[], evs: Map<string, HoldingEvent[]>, base: string, hist: RateHistory, sn: string[], extra: { date: string; currency: string }[] = []) =>
    neededRates([...holdingRatePoints(holdingNativeFlows(hs, evs, asOf).included, base, asOf), ...extra], base, hist, sn, asOf);
  const holdings = [h("us", "USD"), h("in", "INR"), h("ae", "AED"), h("cl", "CLP"), h("eu", "EUR")];
  const events = new Map<string, HoldingEvent[]>([
    ["us", [buy("2020-01-15"), ev({ type: "valuation", date: "2020-02-01", amount: 1 })]],
    ["in", [buy("2021-05-05"), val()]],
    ["ae", [buy("2022-02-02"), val()]],
    ["cl", [buy("2023-03-03"), val()]],
    ["eu", [buy("2026-11-30"), buy(asOf), val()]],
  ]);
  const snaps = ["2026-11-28"];
  const show = (ps: { date: string; currency: string }[]) => ps.map((x) => `${x.date}:${x.currency}`).join(",");
  // us: USD needs nothing, but the INR home side does on 2020-01-15 (valuations never need one).
  // in: the home currency itself, nothing to convert. ae: AED is pegged, but its INR side is needed.
  // cl: CLP (from 1982 in the source) and its INR side. eu: 2026-11-30 has a snapshot 2 days
  // before; today is live.
  eq(show(need(holdings, events, "INR", {}, snaps)), "2020-01-15:INR,2022-02-02:INR,2023-03-03:CLP,2023-03-03:INR",
    "exact (date, currency) pairs: foreign cashflow dates without a nearby snapshot, only where the conversion can become exact");
  const known = need(holdings, events, "INR", { "2020-01-15": { INR: 71 }, "2022-02-02": { INR: 75 }, "2023-03-03": { INR: 82, CLP: 800 } }, snaps);
  eq(known.length, 0, "nothing is asked twice once fetched");
  eq(need(holdings, events, "INR", { "2020-01-15": { INR: 0 } }, snaps).length, 4, "an implausible stored rate (0) counts as missing");
  // Every kind of amount a return converts is asked for: buys, sells, dividends, adjustments.
  const kinds = new Map<string, HoldingEvent[]>([["k", [
    buy("2020-01-15", 10),
    ev({ type: "sell", date: "2021-01-15", units: 2, price: 3 }),
    ev({ type: "dividend", date: "2022-01-15", amount: 4 }),
    ev({ type: "adjustment", date: "2023-01-15", amount: -1 }),
    ev({ type: "dividend", date: "2024-01-15", amount: 0 }),
    val(),
  ]]]);
  eq(show(need([h("k", "USD")], kinds, "INR", {}, [])), "2020-01-15:INR,2021-01-15:INR,2022-01-15:INR,2023-01-15:INR",
    "a buy, a sell, a dividend and an adjustment each need their day's rate; a zero dividend doesn't");
  // A holding the return leaves out asks for nothing.
  eq(need([h("st", "USD")], new Map([["st", [buy("2020-01-15")]]]), "INR", {}, []).length, 0, "a holding with no current value (left out of the return) asks for nothing");
  eq(need([h("vo", "USD")], new Map([["vo", [ev({ type: "valuation", date: "2020-01-15", amount: 50 }), val()]]]), "INR", {}, []).length, 0, "nor a value-only holding (no cost recorded)");
  const inBuy = (date: string) => new Map([["in", [buy(date), val()]]]);
  // An INR holding in 1980 with a CLP home: INR exists then, CLP doesn't (1982), so the
  // conversion can't become exact and asking for INR alone would be wasted.
  eq(need([h("in", "INR")], inBuy("1980-01-15"), "CLP", {}, []).length, 0,
    "a home currency the source doesn't have yet on that date: nothing is fetched for it");
  eq(show(need([h("in", "INR")], inBuy("2020-01-15"), "CLP", {}, [])), "2020-01-15:CLP,2020-01-15:INR",
    "…while the same holding in 2020 asks for both sides");
  eq(need([h("in", "INR")], inBuy("2020-01-15"), "XYZ", {}, []).length, 0, "a home currency the source doesn't list: nothing is fetched");
  // Two USD holdings bought the same day, plus the same point again as an extra: asked once.
  const twice = new Map<string, HoldingEvent[]>([["u1", [buy("2020-01-15"), val()]], ["u2", [buy("2020-01-15", 2), val()]]]);
  eq(show(need([h("u1", "USD"), h("u2", "USD")], twice, "INR", {}, [], [{ date: "2020-01-15", currency: "USD" }])), "2020-01-15:INR",
    "the same (date, currency) is asked for once, however many amounts need it");
  eq(show(neededRates([{ date: "2020-01-15", currency: "USD" }, { date: "2020-01-15", currency: "USD" }], "INR", {}, [], asOf)), "2020-01-15:INR", "repeated points are asked for once");
  eq(need([h("us", "USD")], new Map([["us", [buy("2020-02-30"), val()]]]), "INR", {}, []).length, 0,
    "an impossible stored date is never asked for");
  eq(show(need(holdings, events, "INR", {}, snaps, [{ date: "2019-07-01", currency: "EUR" }])).split(",")[0], "2019-07-01:EUR",
    "extra points (account cashflows) count too, and only their own currency on their own date");
  // Each currency from its own first day in the source: INR from 1973-01-02, EUR from 1999.
  const usOpen = (date: string) => new Map<string, HoldingEvent[]>([["us", [ev({ type: "opening", date, amount: 1 }), val()]]]);
  eq(show(need([h("us", "USD")], usOpen("1996-04-01"), "INR", {}, [])), "1996-04-01:INR", "a 1996 date is fetchable for INR");
  eq(show(need([h("us", "USD")], usOpen("1973-01-02"), "INR", {}, [])), "1973-01-02:INR", "…from INR's first day");
  eq(need([h("us", "USD")], usOpen("1973-01-01"), "INR", {}, []).length, 0, "…but not the day before");
  eq(need([h("eu", "EUR")], new Map([["eu", [buy("1998-06-01"), val()]]]), "INR", {}, []).length, 0,
    "a EUR amount before the euro existed: nothing is fetched");
  ok(CURRENCY_CHOICES.every((c) => c === "USD" || HISTORY_SINCE[c] !== undefined), "every currency the app offers has past rates in the source");
  eq(HISTORY_SINCE.USD, undefined, "USD is never fetched (it is the base, always 1)");
  ok(rateIsExact({}, ["2026-11-28"], "2026-12-03", "INR") && !rateIsExact({}, ["2026-11-28"], "2026-12-05", "INR"), "a snapshot within 6 days counts as that day's rate; 7 days doesn't");
  ok(rateIsExact({}, ["2026-12-03"], "2026-12-03", "INR"), "a snapshot on the day itself counts");
  ok(!rateIsExact({}, ["2026-12-04"], "2026-12-03", "INR"), "a snapshot from the day after doesn't");

  // Account points come from the same flows the total return converts.
  const pAcc = (a: Partial<Account> & Pick<Account, "id" | "type" | "currency">): Account => ({ name: a.id, personId: "p", ...a });
  const pTx = (t: Partial<Transaction> & Pick<Transaction, "id" | "date" | "type" | "accountId" | "amount" | "currency">): Transaction => ({ personId: "p", updatedAt: "", ...t });
  const fxP = makeFxAt([{ id: "n", date: asOf, base: "USD", rates: { USD: 1, INR: 83, AED: 3.6725, EUR: 0.95 } }], "INR", { base: "INR", rates: { INR: 1, USD: 1 / 83, AED: 3.6725 / 83, EUR: 0.95 / 83 } });
  const pointsOf = (accts: Account[], txns: Transaction[], base = "INR") =>
    show(accountRatePoints(accountReturnFlows(accts, txns, fxP, asOf), base, asOf).sort((x, y) => (x.date + x.currency < y.date + y.currency ? -1 : 1)));
  const accts = [
    pAcc({ id: "a", type: "bank", currency: "AED", openingBalance: 100, openingBalanceDate: "2020-01-01" }),
    pAcc({ id: "c", type: "creditcard", currency: "USD" }),
    pAcc({ id: "i", type: "bank", currency: "INR" }),
    pAcc({ id: "l", type: "liability", currency: "USD", openingBalance: 500, openingBalanceDate: "2019-01-01" }),
  ];
  const txns = [
    pTx({ id: "1", date: "2021-01-01", type: "transfer", accountId: "i", transferToAccountId: "a", amount: 2260, currency: "INR", transferToAmount: 100 }),
    pTx({ id: "2", date: "2021-02-01", type: "expense", accountId: "c", amount: 40, currency: "USD" }),
    pTx({ id: "3", date: "2021-03-01", type: "transfer", accountId: "c", transferToAccountId: "a", amount: 20, currency: "USD", transferToAmount: 73.45 }),
    pTx({ id: "4", date: "2021-04-01", type: "transfer", accountId: "a", transferToAccountId: "i", amount: 50, currency: "AED", transferToAmount: 1130 }),
  ];
  eq(pointsOf(accts, txns), "2020-01-01:AED,2021-03-01:AED,2021-04-01:AED",
    "foreign asset accounts only, never cards or loans; money arriving from another included account is converted as the side that left (INR here, no rate needed), money from a card isn't; the AED leaving on 2021-04-01 is asked for once though both accounts convert it");

  // An opening balance with no date takes the account's first activity, even when that is a
  // transfer in from another included account: its date and currency are asked for.
  const accM = [
    pAcc({ id: "in", type: "bank", currency: "INR", openingBalance: 100000, openingBalanceDate: "2020-01-01" }),
    pAcc({ id: "eu", type: "bank", currency: "EUR", openingBalance: 5000 }),
  ];
  const txM = [pTx({ id: "m", date: "2021-03-01", type: "transfer", accountId: "in", transferToAccountId: "eu", amount: 50000, currency: "INR", transferToAmount: 600 })];
  eq(pointsOf(accM, txM), "2021-03-01:EUR", "an undated EUR opening balance is asked for on the account's first day");
  eq(show(neededRates(accountRatePoints(accountReturnFlows(accM, txM, fxP, asOf), "INR", asOf), "INR", {}, [], asOf)), "2021-03-01:EUR,2021-03-01:INR",
    "…along with the home currency's own rate that day");
  const runM = (hist: RateHistory) => totalReturn([], new Map(), accM, txM, "INR", fxP, asOf, undefined, {
    fxAt: withRateHistory(fxP, hist, "INR", [asOf], asOf),
    exact: (d, c) => rateIsExact(hist, [asOf], d, c),
  });
  eq(runM({ "2021-03-01": { INR: 72.9, EUR: 0.83 } }).approximate, 0, "with that day's rates, nothing is approximate");
  eq(runM({ "2021-03-01": { INR: 72.9 } }).approximate, 1, "without the EUR rate, the EUR account is (the INR one never is)");

  // A transaction left out of balances is left out of the return, and so never asked for.
  const accX = [pAcc({ id: "eu", type: "bank", currency: "EUR", openingBalance: 1000, openingBalanceDate: "2020-01-15" })];
  const txX = [
    pTx({ id: "x1", date: "2019-05-05", type: "income", accountId: "eu", amount: 300, currency: "EUR", excludeFromBalance: true }),
    pTx({ id: "x2", date: "2021-06-01", type: "income", accountId: "eu", amount: 200, currency: "EUR" }),
  ];
  eq(pointsOf(accX, txX), "2020-01-15:EUR,2021-06-01:EUR", "an excluded transaction needs no rate");
  // A transfer recorded with nothing leaving (0 EUR) but a credit on arrival: the arriving side is
  // converted as minus the leaving side, which is 0, so it needs no rate either.
  const accZ = [pAcc({ id: "eu", type: "bank", currency: "EUR", openingBalance: 1000, openingBalanceDate: "2020-01-15" }), pAcc({ id: "us", type: "bank", currency: "USD" })];
  const txZ = [pTx({ id: "z", date: "2021-02-01", type: "transfer", accountId: "eu", transferToAccountId: "us", amount: 0, currency: "EUR", transferToAmount: 50 })];
  eq(pointsOf(accZ, txZ), "2020-01-15:EUR", "a zero amount needs no rate");

  // Money arriving from an account whose currency has no rate anywhere (legacy or imported data)
  // is converted as what arrived: the receiving account stays in the return.
  const accN = [pAcc({ id: "xaf", type: "bank", currency: "XAF", openingBalance: 100000, openingBalanceDate: "2020-01-01" }), pAcc({ id: "inr", type: "bank", currency: "INR" })];
  const txN = [pTx({ id: "n", date: "2021-01-01", type: "transfer", accountId: "xaf", transferToAccountId: "inr", amount: 60000, currency: "XAF", transferToAmount: 8000 })];
  const rN = totalReturn([], new Map(), accN, txN, "INR", fxP, asOf);
  ok(rN.included === 1 && rN.value === 8000, `the INR account that received 8,000 counts (value ${rN.value}, ${rN.included} included); the XAF one can't`);

  // A point dated today or later is never asked for, even if a caller passes one.
  eq(neededRates([{ date: asOf, currency: "USD" }, { date: "2027-01-01", currency: "USD" }], "INR", {}, [], asOf).length, 0, "today and the future need no past rate");

  // A fixed deposit counts with its accrued value, so its opening date is asked for.
  const fdH: Holding = { id: "fd", name: "FD", personId: "p", assetClass: "debt", currency: "USD", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "quarterly" } };
  const fdEvents = new Map<string, HoldingEvent[]>([["fd", [ev({ type: "opening", date: "2020-01-15", amount: 1000 })]]]);
  const fdFlows = holdingNativeFlows([fdH], fdEvents, asOf).included;
  ok(fdFlows.length === 1 && String(fdFlows[0]!.flows.at(-1)!.date) === asOf && fdFlows[0]!.flows.at(-1)!.amount > 1000,
    "an FD with no value entered is in the return, at its accrued value today");
  eq(show(need([fdH], fdEvents, "INR", {}, [])), "2020-01-15:INR", "and its opening date's rate is asked for");

  // The planner's points and the "approx." count use one rule: another currency, not zero, before today.
  const inrOnly = holdingNativeFlows([h("in", "INR")], events, asOf).included;
  eq(holdingRatePoints(inrOnly, "INR", asOf).length, 0, "a holding in the home currency needs no past rate");
  ok(holdingRatePoints(inrOnly, "USD", asOf).length > 0, "the same holding viewed in another currency does");

  // Holding flows built once (for the planner) and passed in give the same return, and are used.
  const fxFlat = (): FxTable => ({ base: "INR", rates: { INR: 1, USD: 1 / 80, AED: 1 / 22, CLP: 10, EUR: 1 / 90 } });
  const built = holdingNativeFlows(holdings, events, asOf);
  const own = portfolioReturn(holdings, events, "INR", fxFlat, asOf);
  ok(JSON.stringify(portfolioReturn(holdings, events, "INR", fxFlat, asOf, undefined, built)) === JSON.stringify(own) && own.included > 0,
    "prebuilt holding flows: the same return as building them");
  eq(portfolioReturn(holdings, events, "INR", fxFlat, asOf, undefined, { included: [], total: 0 }).included, 0, "and the prebuilt flows are what is used");
  eq(totalReturn(holdings, events, [], [], "INR", fxFlat, asOf, undefined, undefined, undefined, { included: [], total: 0 }).included, 0,
    "the total return uses them too");
  eq(totalReturn(holdings, events, [], [], "INR", fxFlat, asOf, undefined, undefined, undefined, built).included, own.included,
    "with the same holdings counted as building them");
}

section("[fx-history] invested and gain convert every kind of amount at its own day's rate");
{
  // A USD holding viewed in INR, with each event on a day of a different (made-up, round) rate.
  const asOf = "2026-12-05";
  const history: RateHistory = {
    "2020-01-15": { INR: 70 }, "2021-01-15": { INR: 72 }, "2022-01-15": { INR: 74 },
    "2023-01-15": { INR: 80 }, "2024-01-15": { INR: 82 },
  };
  const fxAt = makeFxAt([{ id: "n", date: asOf, base: "USD", rates: { USD: 1, INR: 90 } }], "INR", { base: "INR", rates: { INR: 1, USD: 1 / 90 } });
  const look = withRateHistory(fxAt, history, "INR", [asOf], asOf);
  const holdings: Holding[] = [{ id: "x", name: "X", personId: "p", assetClass: "equity", currency: "USD", incomeMode: "payout" }];
  const events = new Map<string, HoldingEvent[]>([["x", [
    ev({ type: "opening", date: "2020-01-15", amount: 1000, fee: 10 }), // −1010 × 70 = −70,700
    ev({ type: "buy", date: "2021-01-15", units: 10, price: 50, fee: 5 }), // −505 × 72 = −36,360
    ev({ type: "sell", date: "2022-01-15", units: 4, price: 100, fee: 4 }), // +396 × 74 = +29,304
    ev({ type: "dividend", date: "2023-01-15", amount: 20 }), // +20 × 80 = +1,600
    ev({ type: "adjustment", date: "2024-01-15", amount: -15 }), // −15 × 82 = −1,230
    ev({ type: "valuation", date: asOf, amount: 2000 }), // 2000 × 90 = 180,000
  ]]]);
  const r = portfolioReturn(holdings, events, "INR", look, asOf, (d, c) => rateIsExact(history, [asOf], d, c));
  near(r.invested, 70700 + 36360, 1e-6, "invested = opening (with fee) at 70 + buy (with fee) at 72 = ₹107,060");
  near(r.value, 180000, 1e-6, "value at today's 90");
  near(r.absoluteGain ?? NaN, 180000 + 29304 + 1600 - 1230 - 107060, 1e-6, "gain = value + sale (net of fee) + dividend + adjustment − invested, each at its own day's rate");
  eq(r.approximate, 0, "every rate known: nothing approximate");

  // Approximate counting.
  const ex = (d: string, c: string) => rateIsExact({}, [asOf], d, c);
  const inr: Holding = { id: "i", name: "I", personId: "p", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
  const todayOnly: Holding = { id: "t", name: "T", personId: "p", assetClass: "equity", currency: "USD", incomeMode: "accumulating" };
  const evs = new Map<string, HoldingEvent[]>([
    ["i", [ev({ type: "buy", date: "2020-01-15", units: 1, price: 100 }), ev({ type: "valuation", date: asOf, amount: 120 })]],
    ["t", [ev({ type: "buy", date: asOf, units: 1, price: 100, createdAt: "a" }), ev({ type: "valuation", date: asOf, amount: 100, createdAt: "b" })]],
  ]);
  eq(portfolioReturn([inr, todayOnly], evs, "INR", fxAt, asOf, ex).approximate, 0,
    "a holding in the home currency, and one bought today, are never approximate");
  eq(portfolioReturn(holdings, events, "INR", fxAt, asOf, ex).approximate, 1, "the USD holding without its past rates is");
}

section("[fx-history] the overlay: pegs, a base without history, and today left alone");
{
  const asOf = "2026-12-05";
  // USD as the home currency: AED is known on any past date from the peg, no fetch needed.
  const usdFx = makeFxAt([{ id: "n", date: asOf, base: "USD", rates: { USD: 1, AED: 3.67 } }], "USD", { base: "USD", rates: { USD: 1, AED: 3.67 } });
  near(withRateHistory(usdFx, {}, "USD", [asOf], asOf)("2015-06-01").rates.AED ?? NaN, 3.6725, 1e-12, "AED per USD on a past date is the peg");
  // A home currency with no known past rate that day: past INR is re-expressed through the table's own USD rate.
  const clpFx = makeFxAt([{ id: "n", date: asOf, base: "USD", rates: { USD: 1, CLP: 950, INR: 90 } }], "CLP", { base: "CLP", rates: { CLP: 1, USD: 1 / 950, INR: 90 / 950 } });
  near(withRateHistory(clpFx, { "2020-01-15": { INR: 71.4 } }, "CLP", [asOf], asOf)("2020-01-15").rates.INR ?? NaN, 71.4 / 950, 1e-12,
    "INR per CLP = the day's 71.4 INR/USD over the table's 950 CLP/USD");
  // Today, even with no snapshot nearby, keeps the live table (and its manual overrides).
  const withOverride = makeFxAt([{ id: "o", date: "2026-11-01", base: "USD", rates: { USD: 1, AED: 3.6725 } }], "USD", { base: "USD", rates: { USD: 1, AED: 3.9 } });
  eq(withRateHistory(withOverride, {}, "USD", ["2026-11-01"], asOf)(asOf).rates.AED, 3.9, "today's manual AED override (3.9) still applies in returns");
}

section("[fx-history] review gaps: past live dates untouched, holdings in the total return, the 6-day edge");
{
  const asOf = "2026-12-05";
  const fxAt = makeFxAt(
    [{ id: "a", date: "2024-03-01", base: "USD", rates: { USD: 1, INR: 82.9 } }, { id: "b", date: asOf, base: "USD", rates: { USD: 1, INR: 83.5 } }],
    "INR",
    { base: "INR", rates: { INR: 1, USD: 1 / 83.5 } },
  );
  const snaps = ["2024-03-01", asOf];
  const history: RateHistory = { "2024-03-03": { INR: 70 } }; // deliberately wrong, to see if it leaks
  const look = withRateHistory(fxAt, history, "INR", snaps, asOf);
  near(look("2024-03-03").rates.USD ?? NaN, 1 / 82.9, 1e-12, "a past date 2 days after a live snapshot keeps the live rate (82.9), whatever the history says (70)");
  ok(rateIsExact({}, ["2024-03-01"], "2024-03-07", "INR"), "exactly 6 days after a snapshot still counts as that day's rate");
  ok(!rateIsExact({}, ["2024-03-01"], "2024-03-08", "INR"), "7 days doesn't");
  // totalReturn's holdings use the past-rate lookup too, not only its accounts.
  const hist2: RateHistory = { "2020-01-15": { INR: 71.4 } };
  const tr = totalReturn(
    [{ id: "v", name: "V", personId: "p", assetClass: "equity", currency: "USD", incomeMode: "accumulating" }],
    new Map([["v", [ev({ type: "buy", date: "2020-01-15", units: 100, price: 100 }), ev({ type: "valuation", date: asOf, amount: 15000 })]]]),
    [], [], "INR", fxAt, asOf, undefined, { fxAt: withRateHistory(fxAt, hist2, "INR", snaps, asOf) },
  );
  const years = (Date.parse(asOf) - Date.parse("2020-01-15")) / (365 * 86_400_000);
  near(tr.xirr ?? NaN, Math.pow((15000 * 83.5) / (10000 * 71.4), 1 / years) - 1, 1e-4, "the total return's holdings convert at the 2020 rate too");
}

section("[totalReturn / portfolioReturn] 200,000 entries in one account or one holding (BUG-84)");
{
  // One account, 200,000 incomes of 10 spread over 10 years from 2016-01-01, nothing spent and no
  // interest: 2,000,000 put in and 2,000,000 there today, so it grew by nothing: 0% a year.
  const asOf = "2026-01-01";
  const flat = (): FxTable => ({ base: "INR", rates: { INR: 1 } });
  const acc: Account = { id: "big", name: "Big", type: "bank", currency: "INR", personId: "p" };
  const txs: Transaction[] = [];
  for (let i = 0; i < 200_000; i++) {
    const date = new Date(Date.UTC(2016, 0, 1 + (i % 3650))).toISOString().slice(0, 10);
    txs.push({ id: `t${i}`, date, type: "income", accountId: "big", personId: "p", amount: 10, currency: "INR", updatedAt: "" });
  }
  const tr = totalReturn([], new Map(), [acc], txs, "INR", flat, asOf);
  eq(tr.included, 1, "the account counts");
  near(tr.value, 2_000_000, 1e-6, "its value is the 2,000,000 put in");
  near(tr.xirr ?? NaN, 0, 1e-9, "0% a year: nothing grew");

  // One holding with 200,000 buys of 1 unit at 1 over the same 10 years, worth 1 a unit today:
  // 200,000 in, 200,000 now, 0% a year.
  const h: Holding = { id: "hb", name: "Big fund", personId: "p", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
  const evs: HoldingEvent[] = [];
  for (let i = 0; i < 200_000; i++) {
    const date = new Date(Date.UTC(2016, 0, 1 + (i % 3650))).toISOString().slice(0, 10);
    evs.push({ id: `b${i}`, holdingId: "hb", date, type: "buy", units: 1, price: 1 });
  }
  evs.push({ id: "v", holdingId: "hb", date: asOf, type: "valuation", amount: 200_000 });
  const pr = portfolioReturn([h], new Map([["hb", evs]]), "INR", flat, asOf);
  eq(pr.included, 1, "the holding counts");
  near(pr.value, 200_000, 1e-6, "worth the 200,000 put in");
  near(pr.xirr ?? NaN, 0, 1e-9, "0% a year: the price never moved");
}

section("[totalReturn] past rates convert flows, while transfer credits and balances stay as they were");
{
  const asOf = "2026-12-05";
  const snaps = [{ id: "s", date: "2026-12-01", base: "USD", rates: { USD: 1, INR: 83.5 } }];
  const fxAt = makeFxAt(snaps, "INR", { base: "INR", rates: { INR: 1, USD: 1 / 83.5 } });
  const accounts: Account[] = [{ id: "u", name: "US bank", type: "bank", currency: "USD", personId: "p", openingBalance: 1000, openingBalanceDate: "2020-01-15" }];
  const history: RateHistory = { "2020-01-15": { INR: 71.4 } };
  const dates = snapshotDates(snaps);
  const plain = totalReturn([], new Map(), accounts, [], "INR", fxAt, asOf);
  const real = totalReturn([], new Map(), accounts, [], "INR", fxAt, asOf, undefined, {
    fxAt: withRateHistory(fxAt, history, "INR", dates, asOf),
    exact: (d, c) => rateIsExact(history, dates, d, c),
  });
  near(plain.value, 1000 * 83.5, 1e-6, "the account's value is today's (balances untouched)");
  near(real.value, plain.value, 1e-9, "…and the same with past rates");
  near(plain.xirr ?? NaN, 0, 1e-6, "converted at one rate, $1,000 held in a 0% account reads as a 0% return");
  const years = (Date.parse(asOf) - Date.parse("2020-01-15")) / (365 * 86_400_000);
  near(real.xirr ?? NaN, Math.pow(83.5 / 71.4, 1 / years) - 1, 1e-4, "with the 2020 rate it shows the rupee return of holding dollars: (83.5/71.4)^(1/years) − 1");
  eq(real.approximate, 0, "exact once the rate is known");
  eq(totalReturn([], new Map(), accounts, [], "INR", fxAt, asOf, undefined, { fxAt, exact: (d, c) => rateIsExact({}, dates, d, c) }).approximate, 1, "and flagged approximate when it isn't");

  // A cross-currency transfer between two of your own included accounts, with no recorded target
  // amount: the dollar side is credited at the PLAIN lookup's rate (₹71,400 / 83.0 = $860.24), as
  // balances and net worth credit it. In rupees the two sides must CANCEL (it's your own money moving),
  // so the arriving side counts as exactly the ₹71,400 that left. By the app's own records you put in
  // ₹71,400 and now hold $860.24 = ₹71,830: that is the whole return.
  const accts2: Account[] = [
    { id: "in", name: "INR bank", type: "bank", currency: "INR", personId: "p", openingBalance: 71400, openingBalanceDate: "2020-01-15" },
    { id: "us", name: "US bank", type: "bank", currency: "USD", personId: "p" },
  ];
  const fx2 = makeFxAt([{ id: "a", date: "2026-06-01", base: "USD", rates: { USD: 1, INR: 83.0 } }, ...snaps], "INR", { base: "INR", rates: { INR: 1, USD: 1 / 83.5 } });
  const dates2 = snapshotDates([{ date: "2026-06-01" }, ...snaps]);
  const txns: Transaction[] = [{ id: "t", date: "2020-01-15", type: "transfer", accountId: "in", transferToAccountId: "us", personId: "shared", amount: 71400, currency: "INR", updatedAt: "" }];
  const t2 = totalReturn([], new Map(), accts2, txns, "INR", fx2, asOf, undefined, {
    fxAt: withRateHistory(fx2, history, "INR", dates2, asOf),
    exact: (d, c) => rateIsExact(history, dates2, d, c),
  });
  const credit = 71400 / 83.0;
  near(t2.value, credit * 83.5, 1e-6, "the US account's value is the plain-lookup credit at today's rate (balances unchanged)");
  near(t2.xirr ?? NaN, Math.pow((credit * 83.5) / 71400, 1 / years) - 1, 1e-4,
    "the return: (₹71,830 now / ₹71,400 put in)^(1/years) − 1 ≈ 0.09% p.a.; no gain from the two sides being priced differently");
  // The same transfer FROM a credit card (not counted in the total return) is outside money arriving:
  // its dollar side is converted on its own, at the day's rate.
  const fromCard = totalReturn([], new Map(), [{ ...accts2[0]!, type: "creditcard" }, accts2[1]!], txns, "INR", fx2, asOf, undefined, {
    fxAt: withRateHistory(fx2, history, "INR", dates2, asOf),
  });
  near(fromCard.xirr ?? NaN, Math.pow((credit * 83.5) / (credit * 71.4), 1 / years) - 1, 1e-4,
    "money arriving from an account outside the total return is valued at its own day's rate");
  eq(t2.approximate, 0, "and nothing is approximate");

  // The arriving side of an included transfer is converted in the LEAVING currency, so that is
  // the rate whose exactness counts. EUR → USD on 2021-03-01, home INR: without the day's EUR
  // rate both accounts are approximate (checking the USD side instead would wrongly clear one).
  const accts3: Account[] = [
    { id: "eu", name: "EUR bank", type: "bank", currency: "EUR", personId: "p", openingBalance: 1000, openingBalanceDate: "2020-01-15" },
    { id: "us", name: "US bank", type: "bank", currency: "USD", personId: "p" },
  ];
  const fx3 = makeFxAt([{ id: "s", date: "2026-12-01", base: "USD", rates: { USD: 1, INR: 83.5, EUR: 0.95 } }], "INR", { base: "INR", rates: { INR: 1, USD: 1 / 83.5, EUR: 0.95 / 83.5 } });
  const dates3 = ["2026-12-01"];
  const txns3: Transaction[] = [{ id: "t3", date: "2021-03-01", type: "transfer", accountId: "eu", transferToAccountId: "us", personId: "shared", amount: 500, currency: "EUR", updatedAt: "" }];
  const run3 = (h: RateHistory) => totalReturn([], new Map(), accts3, txns3, "INR", fx3, asOf, undefined, {
    fxAt: withRateHistory(fx3, h, "INR", dates3, asOf),
    exact: (d, c) => rateIsExact(h, dates3, d, c),
  });
  const full3: RateHistory = { "2020-01-15": { INR: 71.4, EUR: 0.9 }, "2021-03-01": { INR: 72.9, EUR: 0.83 } };
  eq(run3(full3).included, 2, "both accounts are in the total return");
  eq(run3(full3).approximate, 0, "every rate known: neither account is approximate");
  eq(run3({ ...full3, "2021-03-01": { INR: 72.9 } }).approximate, 2, "without the day's EUR rate, the USD account (credited in EUR terms) is approximate too");
  eq(accountRatePoints(accountReturnFlows(accts3, txns3, fx3, asOf), "INR", asOf).map((p) => `${p.date}:${p.currency}`).join(","), "2020-01-15:EUR,2021-03-01:EUR",
    "and only the EUR side of that transfer is asked for");

  // Flows dated today use the live rate, even on a device with no cached snapshots at all; zero
  // amounts convert to zero whatever the rate.
  const noSnaps = (d: string, c: string) => rateIsExact({}, [], d, c);
  eq(usedFallbackRate([{ date: asOf, amount: 100, currency: "USD" }], "INR", asOf, noSnaps), false, "a flow dated today is never approximate");
  eq(usedFallbackRate([{ date: "2020-01-15", amount: 0, currency: "USD" }], "INR", asOf, noSnaps), false, "a zero amount is never approximate");
  eq(usedFallbackRate([{ date: "2020-01-15", amount: 5, currency: "USD" }], "INR", asOf, noSnaps), true, "a past non-zero amount without its rate is");
  eq(portfolioReturn([{ id: "td", name: "TD", personId: "p", assetClass: "equity", currency: "USD", incomeMode: "accumulating" }],
    new Map([["td", [ev({ type: "buy", date: asOf, units: 1, price: 100, createdAt: "a" }), ev({ type: "valuation", date: asOf, amount: 100, createdAt: "b" })]]]),
    "INR", fx3, asOf, noSnaps).approximate, 0, "a holding bought today, on a device with no snapshots, isn't approximate");
  const both = totalReturn([{ id: "x", name: "X", personId: "p", assetClass: "equity", currency: "USD", incomeMode: "accumulating" }],
    new Map([["x", [ev({ type: "buy", date: "2010-03-01", units: 1, price: 100 }), ev({ type: "valuation", date: asOf, amount: 120 })]]]),
    [], [], "INR", fx2, asOf, undefined, { fxAt: fx2, exact: (d, c) => rateIsExact({}, dates2, d, c) });
  eq(both.approximate, 1, "a holding's approximate count carries into the total return");
}

section("[portfolio] a holding added TODAY (0-day span) is still counted, not dropped");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  const today = "2025-06-30";
  const holdings: Holding[] = [
    { id: "H1", name: "Bought today", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const events = new Map<string, HoldingEvent[]>([
    ["H1", [
      ev({ type: "buy", date: today, units: 100, price: 1, createdAt: "2025-06-30T10:00:00Z" }),
      ev({ type: "valuation", date: today, amount: 110, createdAt: "2025-06-30T11:00:00Z" }),
    ]],
  ]);
  const r = portfolioReturn(holdings, events, "USD", fxAt, today);
  eq(r.included, 1, "same-day holding IS counted (regression: was wrongly dropped)");
  near(r.invested, 100, 1e-9, "invested counted");
  near(r.value, 110, 1e-9, "value counted");
  eq(r.xirr, null, "annualized return undefined over a 0-day span → honest —, not a fake %");
}

section("[portfolio] same-day holding + a 1-year holding → both counted, return solvable");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  const asOf = "2025-01-01";
  const holdings: Holding[] = [
    { id: "H1", name: "Today", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
    { id: "H2", name: "One year", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const events = new Map<string, HoldingEvent[]>([
    ["H1", [
      ev({ type: "buy", date: asOf, units: 100, price: 1, createdAt: "2025-01-01T10:00:00Z" }),
      ev({ type: "valuation", date: asOf, amount: 110, createdAt: "2025-01-01T11:00:00Z" }),
    ]],
    ["H2", [ev({ type: "buy", date: "2024-01-01", units: 100, price: 1 }), ev({ type: "valuation", date: asOf, amount: 150 })]],
  ]);
  const r = portfolioReturn(holdings, events, "USD", fxAt, asOf);
  eq(r.included, 2, "both holdings counted");
  near(r.invested, 200, 1e-9, "invested = 100 + 100");
  near(r.value, 260, 1e-9, "value = 110 + 150");
  ok(r.xirr !== null && r.xirr > 0, "combined return solvable + positive (the 1yr holding gives a nonzero span)");
}

// --- Fixed-deposit auto-accrual -------------------------------------------
// (1-year spans use a NON-leap base year so actual/365 gives t = 1 exactly.)
const fdHolding = (fd: Holding["fd"], incomeMode: Holding["incomeMode"] = "accumulating"): Holding => ({
  id: "h1",
  name: "FD",
  personId: "shared",
  assetClass: "debt",
  currency: "USD",
  incomeMode,
  fd,
});

section("[fd] fdValue: compounding formulas over one year");
{
  const y = (c: "annually" | "quarterly" | "monthly" | "halfyearly" | "simple", rate: number) =>
    fdValue(1000, { ratePct: rate, compounding: c }, "2023-01-01", "2024-01-01");
  near(y("annually", 10), 1100, 1e-6, "annual: 1000·1.10");
  near(y("simple", 10), 1100, 1e-6, "simple: 1000·(1+0.10)");
  near(y("quarterly", 8), 1000 * Math.pow(1.02, 4), 1e-6, "quarterly: 1000·(1+0.08/4)^4");
  near(y("monthly", 12), 1000 * Math.pow(1.01, 12), 1e-6, "monthly: 1000·(1+0.12/12)^12");
  near(y("halfyearly", 6), 1000 * Math.pow(1.03, 2), 1e-6, "half-yearly: 1000·(1+0.06/2)^2");
}

section("[fd] fdValue: before start, zero rate, and maturity cap");
{
  const t = { ratePct: 10, compounding: "annually" as const };
  eq(fdValue(1000, t, "2024-01-01", "2023-06-01"), 1000, "asOf before start → principal (no negative accrual)");
  eq(fdValue(1000, { ratePct: 0, compounding: "annually" }, "2023-01-01", "2024-01-01"), 1000, "0% → principal");
  // Matures after 1 year; asking 3 years later still only accrues to maturity.
  near(
    fdValue(1000, { ratePct: 10, compounding: "annually", maturityDate: "2024-01-01" }, "2023-01-01", "2026-01-01"),
    1100,
    1e-6,
    "accrual stops at maturity (1 year), not 3",
  );
}

section("[fd] accrues from the opening principal at read time");
{
  const h = fdHolding({ ratePct: 10, compounding: "annually" });
  const events = [ev({ type: "opening", date: "2023-01-01", amount: 1000 })];
  const augmented = withFdAccrual(h, events, "2024-01-01");
  eq(augmented.length, 2, "a synthetic valuation is injected");
  near(currentHoldingValue(augmented)!, 1100, 1e-6, "value = accrued 1-year FD");
  // The estimate feeds pnl: gain = accrued value − principal.
  const pnl = holdingPnl(augmented);
  near(pnl.value!, 1100, 1e-6, "pnl.value = accrued");
  near(pnl.absoluteGain!, 100, 1e-6, "gain = 1100 − 1000");
  ok(holdingXirr(augmented, { asOf: "2024-01-01" }) !== null, "XIRR solvable (accrued value is the closing inflow)");
}

section("[fd] a manual valuation RE-BASES (overrides) the accrual");
{
  const h = fdHolding({ ratePct: 10, compounding: "annually" });
  const events = [
    ev({ type: "opening", date: "2022-06-01", amount: 1000 }),
    ev({ type: "valuation", date: "2023-01-01", amount: 1200 }), // user reconciled to 1200
  ];
  // Accrues from the MANUAL 1200 @2023-01-01, NOT the 1000 opening → 1200·1.10.
  near(currentHoldingValue(withFdAccrual(h, events, "2024-01-01"))!, 1320, 1e-6, "re-based: 1200·1.10 = 1320");
}

section("[fd] BUG-08: a deposit after a typed value is added to it");
{
  // 10% a year, compounded annually. 1,000 on 2022-01-01, value typed as 1,100 on 2023-01-01,
  // 500 more on 2023-01-01 recorded after the typed value, and 200 on 2023-07-02 (half a year
  // before the end). On 2024-01-01: 1,100 x 1.1 = 1,210, plus 500 x 1.1 = 550, plus 200 grown
  // half a year.
  const h = fdHolding({ ratePct: 10, compounding: "annually" });
  const typed = ev({ type: "valuation", date: "2023-01-01", amount: 1100 });
  typed.createdAt = "2023-01-01T09:00:00.000Z";
  const sameDayLater = ev({ type: "buy", date: "2023-01-01", amount: 500 });
  sameDayLater.createdAt = "2023-01-01T10:00:00.000Z";
  const sameDayEarlier = ev({ type: "buy", date: "2023-01-01", amount: 300 });
  sameDayEarlier.createdAt = "2023-01-01T08:00:00.000Z";
  const july = ev({ type: "buy", date: "2023-07-02", amount: 200 });
  const opening = ev({ type: "opening", date: "2022-01-01", amount: 1000 });
  const before = currentHoldingValue(withFdAccrual(h, [opening, typed], "2024-01-01"))!;
  near(before, 1210, 1e-6, "the typed value alone: 1,100 x 1.1");
  const julyGrown = fdValue(200, { ratePct: 10, compounding: "annually" }, "2023-07-02", "2024-01-01");
  ok(julyGrown > 200 && julyGrown < 210, `200 from July grows by under 10% (${julyGrown.toFixed(2)})`);
  near(
    currentHoldingValue(withFdAccrual(h, [opening, sameDayEarlier, typed, sameDayLater, july], "2024-01-01"))!,
    1210 + 550 + julyGrown,
    1e-6,
    "the later deposits are added, each grown from its own date; the one recorded before the typed value is in it already",
  );
  // A renewal writes its opening and value with one time stamp: the value stands for the opening,
  // whichever id sorts first (it used to be counted twice when the opening's id sorted later).
  for (const [openId, valueId] of [["a-open", "z-value"], ["z-open", "a-value"]]) {
    const renewOpen: HoldingEvent = { id: openId, holdingId: h.id, type: "opening", date: "2023-01-01", amount: 1000, createdAt: "2023-01-01T09:00:00.000Z" };
    const renewValue: HoldingEvent = { id: valueId, holdingId: h.id, type: "valuation", date: "2023-01-01", amount: 1000, createdAt: "2023-01-01T09:00:00.000Z" };
    near(currentHoldingValue(withFdAccrual(h, [renewOpen, renewValue], "2024-01-01"))!, 1100, 1e-6, `same stamp, ids ${openId}/${valueId}: 1,000 x 1.1 once`);
  }
  const noStamp: HoldingEvent = { ...sameDayLater, createdAt: undefined };
  near(currentHoldingValue(withFdAccrual(h, [opening, typed, noStamp], "2024-01-01"))!, 1210, 1e-6, "a same-day deposit with no time stamp isn't added");
  // The audit's case: 1,00,000 on 2025-01-01 at 7% quarterly, typed 1,07,000 on 2026-01-01,
  // 50,000 on 2026-06-01. Its probe expected about 1,66,037.53 on 2026-12-09, against 1,14,188.50
  // before the top-up.
  const rd = fdHolding({ ratePct: 7, compounding: "quarterly" });
  const audit = [
    ev({ type: "opening", date: "2025-01-01", amount: 100000 }),
    ev({ type: "valuation", date: "2026-01-01", amount: 107000 }),
    ev({ type: "buy", date: "2026-06-01", amount: 50000 }),
  ];
  near(currentHoldingValue(withFdAccrual(rd, audit.slice(0, 2), "2026-12-09"))!, 114188.5, 0.01, "before the top-up: 1,14,188.50");
  near(currentHoldingValue(withFdAccrual(rd, audit, "2026-12-09"))!, 166037.53, 0.01, "after it: about 1,66,037.53, not 1,14,188.50");
}

section("[fd] non-FD holding is a no-op; FD without principal is null");
{
  const plain = fdHolding(undefined);
  const events = [ev({ type: "opening", date: "2023-01-01", amount: 1000 })];
  eq(withFdAccrual(plain, events, "2024-01-01"), events, "no fd terms → events unchanged (same reference)");
  const fd = fdHolding({ ratePct: 10, compounding: "annually" });
  eq(fdAccrualValuation(fd, [], "2024-01-01"), null, "FD with no principal/valuation → null (needs a deposit)");
}

section("[fd] a deposit dated TODAY still shows its value (not '—')");
{
  const h = fdHolding({ ratePct: 10, compounding: "annually" });
  // The deposit is dated the SAME day we're valuing (the create-FD-today path).
  const events = [ev({ type: "opening", date: "2024-01-01", amount: 1000, createdAt: "2024-01-01T10:00:00.000Z" })];
  near(
    currentHoldingValue(withFdAccrual(h, events, "2024-01-01"))!,
    1000,
    1e-6,
    "same-day deposit → principal (synthetic valuation isn't flagged stale by the same-date opening)",
  );
}

section("[fd] a withdrawal (sell) disables auto-accrual (no silent overstatement)");
{
  const h = fdHolding({ ratePct: 10, compounding: "annually" });
  const events = [
    ev({ type: "opening", date: "2023-01-01", amount: 1000 }),
    ev({ type: "sell", date: "2023-06-01", amount: 500 }),
  ];
  eq(fdAccrualValuation(h, events, "2024-01-01"), null, "FD with a withdrawal → no accrual (fall back to manual)");
  // Falls back to the raw events; with no manual valuation that's needs-valuation.
  eq(currentHoldingValue(withFdAccrual(h, events, "2024-01-01")), null, "value falls back to null, not an inflated figure");
}

section("[fd] multi-tranche accrues each deposit from its OWN date");
{
  const terms = { ratePct: 10, compounding: "annually" as const };
  const h = fdHolding(terms);
  const events = [
    ev({ type: "opening", date: "2023-01-01", amount: 1000 }),
    ev({ type: "buy", date: "2023-07-01", amount: 1000 }),
  ];
  const expected =
    fdValue(1000, terms, "2023-01-01", "2024-01-01") + fdValue(1000, terms, "2023-07-01", "2024-01-01");
  near(currentHoldingValue(withFdAccrual(h, events, "2024-01-01"))!, expected, 1e-6, "sum of per-tranche accruals");
  ok(expected < 2200, "less than the naive 'all principal from the earliest date' (2200) — no over-accrual");
}

section("[fd] a pathological rate can't poison net worth with Infinity");
{
  const v = fdValue(1000, { ratePct: 1e9, compounding: "monthly" }, "2000-01-01", "2030-01-01");
  eq(v, 1000, "non-finite result → principal (guarded)");
  ok(Number.isFinite(v), "value is always finite");
}

section("[fd] a PAYOUT FD does not auto-accrue (interest paid out, not compounded)");
{
  const terms = { ratePct: 10, compounding: "annually" as const };
  // Payout mode: interest is paid out (as dividends), principal doesn't compound —
  // auto-accruing would double-count (accrue on 1000 AND count the 50 payout).
  const payout = fdHolding(terms, "payout");
  const events = [
    ev({ type: "opening", date: "2023-01-01", amount: 1000 }),
    ev({ type: "dividend", date: "2023-06-01", amount: 50 }),
  ];
  eq(fdAccrualValuation(payout, events, "2024-01-01"), null, "payout FD → no synthetic accrual");
  // A dividend on an (accumulating) FD also disables accrual — it's not purely cumulative.
  const acc = fdHolding(terms, "accumulating");
  eq(fdAccrualValuation(acc, events, "2024-01-01"), null, "any dividend event → no accrual either");
  // A clean cumulative FD (no payouts) still accrues normally.
  eq(
    fdAccrualValuation(acc, [ev({ type: "opening", date: "2023-01-01", amount: 1000 })], "2024-01-01") !== null,
    true,
    "clean cumulative FD still accrues",
  );
}

// ---------------------------------------------------------------------------
// Savings-account interest (read-time, daily-balance) + opening balance.
// ---------------------------------------------------------------------------

section("[interest] compoundValue is the shared core behind fdValue");
{
  near(compoundValue(1000, 10, "annually", "2023-01-01", "2024-01-01"), 1100, 1e-6, "annual: 1000·1.10");
  near(compoundValue(1000, 8, "quarterly", "2023-01-01", "2024-01-01"), 1000 * Math.pow(1.02, 4), 1e-6, "quarterly");
  eq(compoundValue(1000, 0, "annually", "2023-01-01", "2024-01-01"), 1000, "0% → principal");
  eq(compoundValue(1000, 10, "annually", "2024-01-01", "2023-06-01"), 1000, "asOf before start → principal");
  near(
    compoundValue(1000, 10, "annually", "2023-01-01", "2026-01-01", "2024-01-01"),
    1100,
    1e-6,
    "capped at maturity (1 year, not 3)",
  );
  eq(compoundValue(1000, 1e9, "monthly", "2000-01-01", "2030-01-01"), 1000, "non-finite → principal (guarded)");
  // fdValue is a thin wrapper over compoundValue — identical results.
  eq(
    fdValue(1000, { ratePct: 8, compounding: "quarterly" }, "2023-01-01", "2024-01-01"),
    compoundValue(1000, 8, "quarterly", "2023-01-01", "2024-01-01"),
    "fdValue delegates to compoundValue (identical)",
  );
}

section("[interest] constant balance: more-frequent crediting earns more (compounding)");
{
  // Same balance/rate over 18 months — the only difference is how often interest is
  // credited (and thus compounds). More frequent ⇒ strictly more interest.
  const at = (f: "monthly" | "quarterly" | "halfyearly" | "annually") =>
    accruedInterest(1000, "2025-01-01", [], 12, f, "2026-06-30");
  // Over 18 months each has ≥1 more crediting boundary than the next, so more
  // frequent is STRICTLY greater (a >= here would pass even if compounding did
  // nothing — the point is to prove it does).
  ok(at("annually") > 0, "some interest accrues");
  ok(at("monthly") > at("quarterly"), "monthly > quarterly");
  ok(at("quarterly") > at("halfyearly"), "quarterly > half-yearly");
  ok(at("halfyearly") > at("annually"), "half-yearly > annually");
}

section("[interest] exactly one year, no crediting boundary → simple over the year");
{
  // Annually-credited, exactly 365 days: the only crediting date is asOf itself, with
  // no day after it to earn on the credit, so it's plain balance·rate·1yr.
  near(accruedInterest(1000, "2025-01-01", [], 12, "annually", "2026-01-01"), 120, 1e-9, "1000·12%·1yr = 120");
  eq(accruedInterest(1000, "2025-01-01", [], 0, "annually", "2026-01-01"), 0, "0% rate → no interest");
  eq(accruedInterest(1000, "2026-01-01", [], 12, "annually", "2025-06-01"), 0, "asOf before opening → 0");
  eq(accruedInterest(0, undefined, [], 12, "annually", "2026-01-01"), 0, "no opening date + no activity → 0");
}

section("[interest] a withdrawal reduces the balance AND its future interest");
{
  // Same-day withdrawal halves the earning balance for the whole year.
  near(
    accruedInterest(1000, "2025-01-01", [{ date: "2025-01-01", amount: -500 }], 12, "annually", "2026-01-01"),
    60,
    1e-9,
    "500 earning for a year = 60 (not 120)",
  );
  // Mid-year withdrawal: full balance until the withdrawal, then nothing.
  const wDate = "2025-07-02";
  const days = (Date.parse(wDate) - Date.parse("2025-01-01")) / 86_400_000;
  near(
    accruedInterest(1000, "2025-01-01", [{ date: wDate, amount: -1000 }], 12, "annually", "2026-01-01"),
    (1000 * 0.12 * days) / 365,
    1e-9,
    "interest only for the days the money was there",
  );
}

section("[interest] opening date falls back to earliest activity when unset");
{
  near(
    accruedInterest(0, undefined, [{ date: "2025-01-01", amount: 1000 }], 12, "annually", "2026-01-01"),
    120,
    1e-9,
    "deposit dated 2025-01-01 earns a full year to 2026-01-01",
  );
}

section("[networth] opening balance seeds balance + net worth, not income");
{
  const accounts: Account[] = [
    { id: "A1", name: "HDFC", type: "bank", currency: "USD", personId: "p1", openingBalance: 5000 },
  ];
  const fx: FxTable = { base: "USD", rates: { USD: 1 } };
  eq(accountBalances(accounts, []).get("A1"), 5000, "opening balance seeds the balance");
  // An expense draws it down.
  const txns: Transaction[] = [
    { id: "t1", date: "2025-02-01", type: "expense", accountId: "A1", personId: "p1", amount: 1000, currency: "USD", updatedAt: "" },
  ];
  eq(accountBalances(accounts, txns).get("A1"), 4000, "expense reduces the seeded balance");
  const nw = netWorth({
    accounts,
    balances: accountBalances(accounts, txns),
    balancesByPerson: accountBalancesByPerson(accounts, txns),
    holdings: [],
    holdingValues: new Map(),
    fx,
  });
  near(nw.total, 4000, 1e-9, "opening balance is real money in net worth");
  near(nw.byPerson["p1"] ?? NaN, 4000, 1e-9, "attributed to the account owner");
}

section("[networth] savings interest shows in balance/net worth only when asOf is given");
{
  const accounts: Account[] = [
    {
      id: "S1",
      name: "Savings",
      type: "bank",
      currency: "USD",
      personId: "p1",
      openingBalance: 1000,
      openingBalanceDate: "2025-01-01",
      interest: { ratePct: 12, frequency: "annually" },
    },
  ];
  eq(accountBalances(accounts, []).get("S1"), 1000, "no asOf → plain balance, no interest");
  near(
    accountBalances(accounts, [], undefined, "2026-01-01").get("S1") ?? NaN,
    1120,
    1e-9,
    "with asOf → balance + one year of interest (1000 + 120)",
  );
  // A same-day expense reduces both the balance and the interest it earns.
  const txns: Transaction[] = [
    { id: "t1", date: "2025-01-01", type: "expense", accountId: "S1", personId: "p1", amount: 500, currency: "USD", updatedAt: "" },
  ];
  near(
    accountBalances(accounts, txns, undefined, "2026-01-01").get("S1") ?? NaN,
    560,
    1e-9,
    "500 balance + 60 interest = 560",
  );
  // Net worth (with asOf-derived balances) includes the interest, attributed to the owner.
  const bal = accountBalances(accounts, [], undefined, "2026-01-01");
  const byP = accountBalancesByPerson(accounts, [], undefined, "2026-01-01");
  const nw = netWorth({ accounts, balances: bal, balancesByPerson: byP, holdings: [], holdingValues: new Map(), fx: { base: "USD", rates: { USD: 1 } } });
  near(nw.total, 1120, 1e-9, "interest is real money in net worth");
  near(nw.byPerson["p1"] ?? NaN, 1120, 1e-9, "interest attributed to the account owner");
}

section("[networth] an account WITHOUT interest config never accrues (even with asOf)");
{
  const accounts: Account[] = [
    { id: "A1", name: "Cash", type: "bank", currency: "USD", personId: "p1", openingBalance: 1000, openingBalanceDate: "2025-01-01" },
  ];
  eq(accountBalances(accounts, [], undefined, "2026-01-01").get("A1"), 1000, "no interest config → balance unchanged by asOf");
}

section("[networth] allocation folds account cash by type; keeps equity; excludes liabilities");
{
  const fx: FxTable = { base: "USD", rates: { USD: 1 } };
  const accounts: Account[] = [
    { id: "SAV", name: "Savings", type: "bank", currency: "USD", personId: "shared", openingBalance: 10000 },
    { id: "FD", name: "FD", type: "fd", currency: "USD", personId: "shared", openingBalance: 5000 },
    { id: "CC", name: "Card", type: "creditcard", currency: "USD", personId: "shared", openingBalance: -2000 },
  ];
  const holdings: Holding[] = [
    { id: "h1", name: "Stock", personId: "shared", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const holdingValues = new Map<string, number | null>([["h1", 8000]]);
  const nw = netWorth({
    accounts,
    balances: accountBalances(accounts, []),
    balancesByPerson: accountBalancesByPerson(accounts, []),
    holdings,
    holdingValues,
    fx,
  });
  near(nw.byAssetClass.cash ?? NaN, 10000, 1e-9, "bank balance → cash slice");
  near(nw.byAssetClass.debt ?? NaN, 5000, 1e-9, "fd account → debt slice");
  near(nw.byAssetClass.equity ?? NaN, 8000, 1e-9, "equity holding STILL counted (not removed)");
  eq(Object.keys(nw.byAssetClass).sort().join(","), "cash,debt,equity", "only those three classes — no credit-card slice");
  near(nw.liabilities, 2000, 1e-9, "the −2000 card is a liability, not an asset slice");
  near(nw.assets, 23000, 1e-9, "assets = 10000 cash + 5000 debt + 8000 equity");
}

section("[networth] brokerage cash and its holdings are separate slices (no double-count)");
{
  const fx: FxTable = { base: "USD", rates: { USD: 1 } };
  const accounts: Account[] = [
    { id: "BRK", name: "Broker", type: "brokerage", currency: "USD", personId: "shared", openingBalance: 3000 },
  ];
  const holdings: Holding[] = [
    { id: "h1", name: "ETF", personId: "shared", accountId: "BRK", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const holdingValues = new Map<string, number | null>([["h1", 7000]]);
  const nw = netWorth({
    accounts,
    balances: accountBalances(accounts, []),
    balancesByPerson: accountBalancesByPerson(accounts, []),
    holdings,
    holdingValues,
    fx,
  });
  near(nw.byAssetClass.cash ?? NaN, 3000, 1e-9, "uninvested brokerage cash → cash");
  near(nw.byAssetClass.equity ?? NaN, 7000, 1e-9, "the ETF holding → equity (distinct money)");
  near(nw.assets, 10000, 1e-9, "3000 cash + 7000 equity, no double-count");
}

section("[networth] the same assets split by currency");
{
  // Shown in dollars: 1 USD = 80 INR = 0.8 EUR. No rate for CLP.
  const fx: FxTable = { base: "USD", rates: { USD: 1, INR: 80, EUR: 0.8 } };
  const account = (id: string, type: Account["type"], currency: string, openingBalance: number, more: Partial<Account> = {}): Account => ({ id, name: id, type, currency, personId: "shared", openingBalance, ...more });
  const accounts: Account[] = [
    account("bank", "bank", "INR", 80000), // 1,000
    account("overdrawn", "bank", "INR", -8000), // a debt of 100
    account("card", "creditcard", "EUR", -400), // a debt of 500
    account("paid too much", "creditcard", "EUR", 80), // 100, an asset with no type
    account("broker", "brokerage", "USD", 300),
    account("lent", "cash", "EUR", 160, { lentTo: "Ravi" }), // 200, owed to you
    account("record", "cash", "EUR", 1600, { lentTo: "Mina", lentRecordOnly: true }),
    account("pesos", "bank", "CLP", 950000),
  ];
  const holding = (id: string, currency: string, more: Partial<Holding> = {}): Holding => ({ id, name: id, personId: "shared", assetClass: "equity", currency, incomeMode: "accumulating", ...more });
  const nw = netWorth({
    accounts,
    balances: accountBalances(accounts, []),
    balancesByPerson: accountBalancesByPerson(accounts, []),
    holdings: [holding("fund", "INR"), holding("etf", "USD"), holding("sold", "USD", { archived: true }), holding("no value", "GBP")],
    holdingValues: new Map<string, number | null>([["fund", 40000], ["etf", 700], ["sold", 9999], ["no value", null]]),
    fx,
  });
  const shown = [...nw.byCurrency].sort().map(([c, m]) => `${c} ${m.amount} is ${m.value}`);
  // Rupees 80,000 + 40,000 are 1,500 dollars; dollars 300 + 700; euros 160 are 200 dollars.
  eq(shown.join("; "), "EUR 160 is 200; INR 120000 is 1500; USD 1000 is 1000", "cash, holdings and money owed to you, each in its currency and in dollars");
  near(nw.assets - 100, 2700, 1e-9, "all of the assets but the card's: no debt, no money kept as a record only, none without a rate");
}

section("[totalReturn] a savings account's interest IS its money-weighted return");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  // Non-leap span (2023 = 365 days) so actual/365 accrues an exact 100.
  const accounts: Account[] = [
    { id: "SAV", name: "Savings", type: "bank", currency: "USD", personId: "p1", openingBalance: 1000, openingBalanceDate: "2023-01-01", interest: { ratePct: 10, frequency: "annually" } },
  ];
  const r = totalReturn([], new Map(), accounts, [], "USD", fxAt, "2024-01-01");
  near(r.xirr ?? NaN, 0.1, 0.005, "1000 → 1100 over a year = ~10% p.a.");
  near(r.value, 1100, 1e-9, "value = balance incl. accrued interest");
  eq(r.included, 1, "the account contributed");
}

section("[totalReturn] holdings-only matches portfolioReturn (no accounts)");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  const holdings: Holding[] = [
    { id: "H1", name: "ETF", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const events = new Map<string, HoldingEvent[]>([
    ["H1", [ev({ type: "buy", date: "2024-01-01", units: 100, price: 1 }), ev({ type: "valuation", date: "2025-01-01", amount: 150 })]],
  ]);
  const pr = portfolioReturn(holdings, events, "USD", fxAt, "2025-01-01");
  const tr = totalReturn(holdings, events, [], [], "USD", fxAt, "2025-01-01");
  near(tr.xirr ?? NaN, pr.xirr ?? NaN, 1e-9, "no accounts → identical to the investment return");
  near(tr.value, pr.value, 1e-9, "same asset value");
}

section("[totalReturn] idle cash drags the blended return below investments-only");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  const holdings: Holding[] = [
    { id: "H1", name: "ETF", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
  ];
  const events = new Map<string, HoldingEvent[]>([
    ["H1", [ev({ type: "buy", date: "2024-01-01", units: 100, price: 1 }), ev({ type: "valuation", date: "2025-01-01", amount: 150 })]],
  ]);
  // A large 0%-interest cash pile alongside the +50% holding.
  const accounts: Account[] = [
    { id: "CASH", name: "Cash", type: "bank", currency: "USD", personId: "p1", openingBalance: 10000, openingBalanceDate: "2024-01-01" },
  ];
  const pr = portfolioReturn(holdings, events, "USD", fxAt, "2025-01-01");
  const tr = totalReturn(holdings, events, accounts, [], "USD", fxAt, "2025-01-01");
  ok((tr.xirr ?? 0) > 0, "still positive (the holding gained)");
  ok((tr.xirr ?? 0) < (pr.xirr ?? 0), "but well below the 50% investment return — idle cash drags it");
}

section("[totalReturn] credit-card / liabilities are excluded (assets-only)");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  const accounts: Account[] = [
    { id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "p1", openingBalance: 1000, openingBalanceDate: "2024-01-01" },
    { id: "CC", name: "Card", type: "creditcard", currency: "USD", personId: "p1", openingBalance: -500, openingBalanceDate: "2024-01-01" },
  ];
  const r = totalReturn([], new Map(), accounts, [], "USD", fxAt, "2025-01-01");
  near(r.value, 1000, 1e-9, "value = assets only (the −500 card is excluded, not netted)");
  eq(r.included, 1, "only the bank contributed; the card is a liability");
}

section("[totalReturn] a cross-currency transfer surfaces the FX gain/loss (date-locked credit)");
{
  // 100 USD moved into INR when USD/INR = 80 (so 8000 INR credited, locked). By asOf
  // INR has depreciated to 100/USD → that 8000 INR is worth only 80 USD. So you put
  // in 100 and hold 80 → a real base-currency loss the return should show.
  const atTransfer: FxTable = { base: "USD", rates: { USD: 1, INR: 80 } };
  const atToday: FxTable = { base: "USD", rates: { USD: 1, INR: 100 } };
  const fxAt = (date: string): FxTable => (date < "2024-09-01" ? atTransfer : atToday);
  const accounts: Account[] = [
    { id: "USD", name: "US", type: "bank", currency: "USD", personId: "p1", openingBalance: 100, openingBalanceDate: "2024-01-01" },
    { id: "INR", name: "IN", type: "bank", currency: "INR", personId: "p1" },
  ];
  const txns: Transaction[] = [
    { id: "t1", date: "2024-06-01", type: "transfer", accountId: "USD", personId: "p1", amount: 100, currency: "USD", transferToAccountId: "INR", updatedAt: "" },
  ];
  const r = totalReturn([], new Map(), accounts, txns, "USD", fxAt, "2025-01-01");
  near(r.value, 80, 1e-6, "assets = 8000 INR at today's rate = 80 USD");
  ok((r.xirr ?? 0) < 0, "negative return — the INR depreciation is captured, not hidden");
}

section("[totalReturn] a transfer to a MISSING account can't create a phantom flow");
{
  const fxAt = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  const accounts: Account[] = [
    { id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "p1", openingBalance: 1000, openingBalanceDate: "2024-01-01" },
  ];
  // Transfer OUT to an account NOT in `accounts` (incomplete import). The balance
  // engine skips the whole transfer, so the return series must too — otherwise a
  // phantom +400 inflow would fabricate a ~49% return.
  const txns: Transaction[] = [
    { id: "t1", date: "2024-07-01", type: "transfer", accountId: "BANK", personId: "p1", amount: 400, currency: "USD", transferToAccountId: "GONE", updatedAt: "" },
  ];
  const r = totalReturn([], new Map(), accounts, txns, "USD", fxAt, "2025-01-01");
  near(r.value, 1000, 1e-9, "terminal = 1000 (missing-endpoint transfer skipped)");
  ok(r.xirr === null || Math.abs(r.xirr) < 0.01, "≈0% — no phantom inflow inflating the return");
}

section("[xirr] a decades-long, many-flow series returns a sane rate or null — never a ~100 artefact");
{
  // A long span overflows the bisection domain floor to a non-finite NPV; the guard
  // must reject rather than return ~hi (= 10000%).
  const flows: Cashflow[] = [];
  for (let y = 1960; y <= 2021; y++) {
    flows.push({ date: `${y}-01-01`, amount: -1000 });
    flows.push({ date: `${y}-07-01`, amount: 1001 });
  }
  const r = xirr(flows);
  ok(r === null || Math.abs(r) < 5, "sane or null, never a ~100 (10000%) artefact");
}

section("[interest] an over-drawn balance earns no (negative) interest");
{
  // 100 opening, a same-day 500 withdrawal drives it to −400: no negative interest.
  eq(
    accruedInterest(100, "2025-01-01", [{ date: "2025-01-01", amount: -500 }], 12, "annually", "2026-01-01"),
    0,
    "negative balance → 0 interest, never charged",
  );
  // A later deposit restores a positive balance → interest resumes for the rest.
  const dep = "2025-07-02";
  const days = (Date.parse("2026-01-01") - Date.parse(dep)) / 86_400_000;
  near(
    accruedInterest(0, "2025-01-01", [{ date: dep, amount: 1000 }], 12, "annually", "2026-01-01"),
    (1000 * 0.12 * days) / 365,
    1e-9,
    "interest only accrues once the balance is positive",
  );
}

section("[interest] credit-card payoff via a dated transfer keeps savings interest honest");
{
  // Savings earns interest; expenses ride a credit card during the month and are
  // paid off by a month-end transfer FROM savings. Because the cash stays in
  // savings until the dated transfer, interest accrues on the FULL balance until
  // then, and on the reduced balance after — the daily-balance method, matching
  // reality (and NOT the understated figure you'd get booking each expense to
  // savings on its own date).
  const accounts: Account[] = [
    {
      id: "SAV",
      name: "Savings",
      type: "bank",
      currency: "USD",
      personId: "shared",
      openingBalance: 1000,
      openingBalanceDate: "2025-01-01",
      interest: { ratePct: 12, frequency: "annually" },
    },
    { id: "CC", name: "Card", type: "creditcard", currency: "USD", personId: "shared" },
  ];
  const payoff = "2025-07-02";
  const txns: Transaction[] = [
    { id: "t1", date: payoff, type: "transfer", accountId: "SAV", personId: "shared", amount: 400, currency: "USD", transferToAccountId: "CC", updatedAt: "" },
  ];
  const before = (Date.parse(payoff) - Date.parse("2025-01-01")) / 86_400_000;
  const after = (Date.parse("2026-01-01") - Date.parse(payoff)) / 86_400_000;
  const expectedInterest = (1000 * 0.12 * before) / 365 + (600 * 0.12 * after) / 365;
  const bal = accountBalances(accounts, txns, undefined, "2026-01-01");
  near(
    bal.get("SAV") ?? NaN,
    600 + expectedInterest,
    1e-9,
    "600 remaining + interest (1000 until payoff, 600 after)",
  );
  eq(bal.get("CC"), 400, "the payoff lands on the card (no interest — not an interest account)");
}

// ---------------------------------------------------------------------------
// Shared date utils + credit-card statement auto-pay.
// ---------------------------------------------------------------------------

section("[date] isoFromParts clamps day to the month; daysInMonth handles Feb");
{
  eq(daysInMonth(2025, 2), 28, "Feb 2025 = 28 days");
  eq(daysInMonth(2024, 2), 29, "Feb 2024 (leap) = 29 days");
  eq(isoFromParts(2025, 2, 31), "2025-02-28", "day 31 in Feb clamps to the 28th (no rollover)");
  eq(isoFromParts(2025, 4, 31), "2025-04-30", "day 31 in April clamps to the 30th");
  eq(isoFromParts(2025, 5, 10), "2025-05-10", "a normal day is unchanged");
  eq(addMonthsIso("2025-05-10", 1), "2025-06-10", "addMonthsIso rolls the month");
}

section("[date] addMonthsIso holds to the end of a shorter month");
{
  const from = (iso: string, ...months: number[]): string => months.map((n) => addMonthsIso(iso, n)).join(" ");
  eq(from("2026-01-31", 1, 2, 3, 4), "2026-02-28 2026-03-31 2026-04-30 2026-05-31", "the 31st: the last day of a short month, the 31st again after it");
  eq(from("2024-01-30", 1, 2), "2024-02-29 2024-03-30", "the 30th in a leap year: 29 Feb, then the 30th");
  eq(from("2026-01-29", 1), "2026-02-28", "the 29th: 28 Feb");
  eq(from("2026-01-28", 1, 2), "2026-02-28 2026-03-28", "the 28th is in every month");
  eq(from("2025-11-30", 1, 2, 3), "2025-12-30 2026-01-30 2026-02-28", "over the year end");
  eq(from("2024-02-29", 12, 24, 48), "2025-02-28 2026-02-28 2028-02-29", "29 Feb by whole years: back on the 29th in the next leap year");
  eq(from("2026-03-31", 0, -1, -3, -4, -15), "2026-03-31 2026-02-28 2025-12-31 2025-11-30 2024-12-31", "none, and backwards");
  eq(from("2026-01-31T10:30:00Z", 1), "2026-02-28", "a time after the date is ignored");
}

section("[date] dd/mm/yyyy <-> ISO (the date field's parsing)");
{
  eq(isoToDdmmyyyy("2025-01-30"), "30/01/2025", "ISO → dd/mm/yyyy for display");
  eq(isoToDdmmyyyy(""), "", "empty → empty");
  eq(ddmmyyyyToIso("30/01/2025"), "2025-01-30", "dd/mm/yyyy → ISO for storage");
  eq(ddmmyyyyToIso(""), "", "cleared → empty (emits a clear)");
  eq(ddmmyyyyToIso("30/01"), null, "partial → null (held, not emitted)");
  eq(ddmmyyyyToIso("31/02/2025"), null, "31 Feb rejected (not a real date)");
  eq(ddmmyyyyToIso("00/01/2025"), null, "day 0 rejected");
  eq(ddmmyyyyToIso("01/13/2025"), null, "month 13 rejected");
  eq(ddmmyyyyToIso("29/02/2024"), "2024-02-29", "leap day accepted");
  eq(ddmmyyyyToIso("29/02/2025"), null, "29 Feb in a non-leap year rejected");
  eq(ddmmyyyyToIso("01/01/0130"), null, "an implausibly-ancient typo year (<1900) is rejected");
  // BUG-133: a year in two digits is this century's.
  eq(ddmmyyyyToIso("01/11/26"), "2026-11-01", "01/11/26 is 1 November 2026");
  eq(ddmmyyyyToIso("29/02/24"), "2024-02-29", "a leap day too");
  eq(ddmmyyyyToIso("29/02/25"), null, "which 2025 doesn't have");
  eq(ddmmyyyyToIso("01/11/202"), null, "three digits are a year half typed");
  // The field groups the digits as they come, so a day or month in one digit shifts the rest. None of
  // these may come out as some other day.
  for (const typed of ["1/11/2026", "1/1/2026", "5/12/2026", "1/12/1999", "1/11/26", "1/1/26", "11/1/26", "2026-11-01", "2019-12-10"]) eq(ddmmyyyyToIso(formatDdmmyyyy(typed)), null, `"${typed}" isn't read as another day`);
  // Nor may one come up on the way, key by key: a form changes with each date it is given.
  for (const typed of ["01/11/2026", "01/11/2019", "1/11/2026", "11/1/2026", "1/12/1999", "2026-11-01", "2012-11-01"]) {
    const onTheWay = [...typed].map((_, i) => typedDateToIso(formatDdmmyyyy(typed.slice(0, i)))).filter(Boolean);
    eq(onTheWay.join(), "", `no date on the way to "${typed}"`);
  }
  eq(typedDateToIso("01/11/2026"), "2026-11-01", "a whole date counts at its last digit");
  for (const year of ["21", "26", "49"]) eq(typedDateToIso(`01/11/${year}`), `20${year}-11-01`, `and so does ${year}, which can't be half of a year`);
  for (const year of ["02", "19", "20", "50", "98"]) eq(typedDateToIso(`01/11/${year}`), null, `${year} has to be typed in full`);
  // Auto-format: typed digits group into dd/mm/yyyy.
  eq(formatDdmmyyyy("30012025"), "30/01/2025", "8 digits grouped with slashes");
  eq(formatDdmmyyyy("3001"), "30/01", "partial grouping mid-type");
  eq(formatDdmmyyyy("30/01/2025"), "30/01/2025", "already-slashed input normalised");
  eq(ddmmyyyyToIso(formatDdmmyyyy("30012025")), "2025-01-30", "type-digits round-trips to ISO");
}

// Builders for the auto-pay scenarios (all USD unless noted).
const ccAcct = (id: string, autopay?: Account["autopay"], currency = "USD"): Account => ({
  id,
  name: id,
  type: "creditcard",
  currency,
  personId: "shared",
  autopay,
});
const bankAcct = (id: string, currency = "USD"): Account => ({
  id,
  name: id,
  type: "bank",
  currency,
  personId: "shared",
});
const charge = (id: string, cardId: string, date: string, amount: number): Transaction => ({
  id,
  date,
  type: "expense",
  accountId: cardId,
  personId: "shared",
  amount,
  currency: "USD",
  updatedAt: "",
});
const manualPay = (id: string, from: string, to: string, date: string, amount: number): Transaction => ({
  id,
  date,
  type: "transfer",
  accountId: from,
  transferToAccountId: to,
  personId: "shared",
  amount,
  currency: "USD",
  updatedAt: "",
});

section("[autopay] one payoff per due cycle: statement balance as of close, dated at due");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  // Both charges fall in the cycle closing 2025-05-10 (after 04-10, on/before 05-10).
  const txns = [charge("c1", "CC", "2025-04-15", 1000), charge("c2", "CC", "2025-05-05", 500)];
  const got = desiredAutopayTransfers(accounts, txns, "2025-06-30");
  eq(got.length, 1, "exactly one payoff (only the 05-10 cycle has charges and is due)");
  const p = got[0];
  eq(p.id, autopayId("CC", "2025-05-10"), "deterministic id keyed to the closing date");
  eq(p.amount, 1500, "pays the statement balance as of the closing date");
  // dueDay 5 ≤ statementDay 10 → the same-month 5th precedes the close, so it rolls
  // to the next month: 2025-06-05.
  eq(p.date, "2025-06-05", "due date rolled to next month (5th ≤ statement 10th)");
  eq(p.accountId, "BANK", "paid from the configured account");
  eq(p.transferToAccountId, "CC", "into the card");
  ok(isAutopayTransaction(p), "flagged as an autopay-managed transfer");
}

section("[autopay] real-world long gap: statement 10th, due 15th of NEXT month");
{
  // The user's example — statement closes 10 May, payment due 15 June.
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 15, dueNextMonth: true, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  const got = desiredAutopayTransfers(accounts, [charge("c1", "CC", "2025-05-01", 800)], "2025-06-30");
  eq(got.length, 1, "one payoff for the 05-10 cycle");
  eq(got[0].date, "2025-06-15", "due 15th of the month AFTER the statement closes");
  eq(got[0].amount, 800, "statement balance");
}

section("[autopay] no backfill: cycles closing before `since` get no payoff, carried debt sweeps into the first live cycle");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-05-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  // A charge from March (its cycle closed 2025-04-10, before `since`).
  const got = desiredAutopayTransfers(accounts, [charge("c1", "CC", "2025-03-15", 1000)], "2025-06-30");
  eq(got.length, 1, "no past-dated payoff for the pre-`since` cycle");
  eq(got[0].id, autopayId("CC", "2025-05-10"), "carried balance is paid in the first cycle closing on/after `since`");
  ok(
    got.every((t) => t.date >= "2025-05-01"),
    "no payoff is dated before auto-pay was enabled",
  );
}

section("[autopay] a recorded manual payment nets out → nothing owed → no auto-payoff");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  const txns = [
    charge("c1", "CC", "2025-05-03", 1000),
    manualPay("m1", "BANK", "CC", "2025-05-08", 1000), // paid it yourself before the close
  ];
  eq(desiredAutopayTransfers(accounts, txns, "2025-06-30").length, 0, "zero owed at close → no payoff (no double-pay)");
}

section("[autopay] multi-cycle: each payoff covers only that cycle's net new charges");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  const txns = [
    charge("c1", "CC", "2025-04-15", 1000), // cycle closing 2025-05-10
    charge("c2", "CC", "2025-05-15", 500), //  cycle closing 2025-06-10
  ];
  const got = desiredAutopayTransfers(accounts, txns, "2025-08-01").sort((a, b) => (a.date < b.date ? -1 : 1));
  eq(got.length, 2, "two payoffs");
  eq(got[0].amount, 1000, "first cycle pays 1000");
  eq(got[0].date, "2025-06-05", "first due");
  eq(got[1].amount, 500, "second cycle pays only its OWN 500 (prior payoff netted)");
  eq(got[1].date, "2025-07-05", "second due");
}

section("[autopay] a statement that hasn't CLOSED yet is not considered");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  // Charge lands in the cycle closing 2025-07-10 — after asOf, so it hasn't closed.
  const got = desiredAutopayTransfers(accounts, [charge("c1", "CC", "2025-06-15", 900)], "2025-07-01");
  eq(got.length, 0, "no closed statement covering the charge → nothing");
}

section("[autopay] a CLOSED-but-not-yet-due statement is returned (dated at its future due)");
{
  // Statement closes 2025-05-10, payment due 2025-06-15 (next month). As of 05-20
  // the statement HAS closed but isn't due — the desired set still includes it
  // (dated at the future due), so its membership doesn't depend on the clock; the
  // STORE decides not to materialise it early.
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 15, dueNextMonth: true, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  const got = desiredAutopayTransfers(accounts, [charge("c1", "CC", "2025-05-01", 800)], "2025-05-20");
  eq(got.length, 1, "the closed statement is desired");
  eq(got[0].date, "2025-06-15", "dated at the due date, which is after asOf");
  ok(got[0].date > "2025-05-20", "due is in the future relative to asOf");
}

section("[autopay] REGRESSION: due-next-month doesn't double-pay across cycles");
{
  // statement 10th, due 15th of the NEXT month (dueDay 15 > statementDay 10) — the
  // documented config. Cycle 1's payoff is due 06-15, AFTER cycle 2 closes (06-10),
  // so date-based netting would miss it and re-pay cycle 1's charges in cycle 2.
  // The running-total netting pays each cycle's OWN charges only.
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 15, dueNextMonth: true, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  const txns = [charge("c1", "CC", "2025-05-01", 800), charge("c2", "CC", "2025-06-01", 300)];
  const got = desiredAutopayTransfers(accounts, txns, "2025-08-01").sort((a, b) => (a.date < b.date ? -1 : 1));
  eq(got.length, 2, "two payoffs");
  eq(got[0].amount, 800, "cycle 1 pays its 800");
  eq(got[0].date, "2025-06-15", "due next month");
  eq(got[1].amount, 300, "cycle 2 pays only its OWN 300 (NOT 1100) — no double-pay");
  eq(got[1].date, "2025-07-15", "due next month");
}

section("[autopay] cross-currency payer is skipped (can't mis-scale a transfer)");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms, "USD"), bankAcct("BANK", "INR")];
  eq(desiredAutopayTransfers(accounts, [charge("c1", "CC", "2025-05-01", 1000)], "2025-06-30").length, 0, "payer currency ≠ card → no payoff");
}

section("[autopay] disabled / archived cards generate nothing");
{
  const noConfig = [ccAcct("CC", undefined), bankAcct("BANK")];
  eq(desiredAutopayTransfers(noConfig, [charge("c1", "CC", "2025-05-01", 1000)], "2025-06-30").length, 0, "no autopay config → nothing");
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const archived = [{ ...ccAcct("CC", terms), archived: true }, bankAcct("BANK")];
  eq(desiredAutopayTransfers(archived, [charge("c1", "CC", "2025-05-01", 1000)], "2025-06-30").length, 0, "archived card → nothing");
}

section("[autopay] planAutopayReconcile: create-gate, update-on-change, delete-by-desire");
{
  const dueSoon = manualPay("autopay:CC:2025-05-10", "BANK", "CC", "2025-06-05", 800); // desired, due <= asOf
  const notDue = manualPay("autopay:CC:2025-06-10", "BANK", "CC", "2025-07-05", 300); // desired, due > asOf
  const asOf = "2025-06-20";

  // Nothing stored yet: create only the due one; the closed-but-not-due one waits.
  const p1 = planAutopayReconcile([], [dueSoon, notDue], asOf);
  eq(p1.toPut.length, 1, "only the due payoff is created");
  eq(p1.toPut[0].id, "autopay:CC:2025-05-10", "the due one");
  eq(p1.toDeleteIds.length, 0, "nothing to delete");

  // Idempotent: an already-matching stored row (differing only in updatedAt) → no put.
  const stored = { ...dueSoon, updatedAt: "2025-06-05T10:00:00Z", author: "me" };
  const p2 = planAutopayReconcile([stored], [dueSoon, notDue], asOf);
  eq(p2.toPut.length, 0, "matching row is left alone (ignores updatedAt/author)");
  eq(p2.toDeleteIds.length, 0, "and not deleted");

  // Changed amount → update.
  const p3 = planAutopayReconcile([{ ...dueSoon, amount: 999 }], [dueSoon], asOf);
  eq(p3.toPut.length, 1, "amount change → update");
  eq(p3.toPut[0].amount, 800, "to the desired amount");

  // A peer-created payoff whose due is still in THIS clock's future is KEPT (in
  // desired → not deleted), not ping-ponged.
  const p4 = planAutopayReconcile([notDue], [dueSoon, notDue], asOf);
  eq(p4.toDeleteIds.length, 0, "peer-created future-due payoff is kept");

  // No longer desired (auto-pay off / cycle credited) → delete.
  const p5 = planAutopayReconcile([dueSoon], [], asOf);
  eq(p5.toDeleteIds.length, 1, "one undesired payoff");
  eq(p5.toDeleteIds[0], "autopay:CC:2025-05-10", "undesired stored payoff is deleted");
  eq(p5.toPut.length, 0, "nothing to put");
}

section("[autopay] withDuePayments: the payments a merge records in its own write (BUG-81)");
{
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const accounts = [ccAcct("CC", terms), bankAcct("BANK")];
  const txns = [charge("c1", "CC", "2025-05-05", 500)];
  const stamp = { updatedAt: "2025-07-01T09:00:00.000Z", author: "phone" };
  ok(withDuePayments(accounts, txns, "2025-05-31", undefined, stamp) === txns, "nothing due yet: the same list back, so the merge writes it as it is");
  const paid = withDuePayments(accounts, txns, "2025-07-01", undefined, stamp);
  eq(paid.length, 2, "once due, the payment is added");
  const payment = paid.find(isAutopayTransaction)!;
  eq(payment.amount, 500, "for the statement's charges");
  eq(payment.accountId, "BANK", "from the paying account the card has");
  eq(payment.updatedAt, stamp.updatedAt, "with the edit time the store would give it");
  eq(payment.author, "phone", "and the author");
  ok(paid[0] === txns[0], "the other records are passed through untouched");

  const more = [...paid, charge("c2", "CC", "2025-05-07", 300)];
  const later = { updatedAt: "2025-07-02T09:00:00.000Z", author: "tablet" };
  const updated = withDuePayments(accounts, more, "2025-07-02", undefined, later);
  eq(updated.filter(isAutopayTransaction).length, 1, "a charge added to the statement: still one payment");
  eq(updated.find(isAutopayTransaction)!.amount, 800, "its amount brought up to date");
  eq(updated.findIndex(isAutopayTransaction), more.findIndex(isAutopayTransaction), "in its place in the list");
  eq(updated.find(isAutopayTransaction)!.updatedAt, later.updatedAt, "and stamped as an edit");

  const moved = [ccAcct("CC", { ...terms, fromAccountId: "BANK2" }), bankAcct("BANK"), bankAcct("BANK2")];
  eq(withDuePayments(moved, txns, "2025-07-01", undefined, stamp).find(isAutopayTransaction)?.accountId, "BANK2", "a card whose payments moved pays from the new account");
  ok(withDuePayments([ccAcct("CC"), bankAcct("BANK")], txns, "2025-07-01", undefined, stamp) === txns, "a card with auto-pay off: nothing recorded");
  ok(withDuePayments(accounts, paid, "2025-07-03", undefined, later) === paid, "a payment already recorded and right is left as it is, not stamped again");
  const eur = { id: "EURACC", name: "EURACC", type: "bank" as const, currency: "EUR", personId: "p1" };
  const fx = { base: "USD", rates: { USD: 1, EUR: 0.5 } };
  const paidInEuros: Transaction = { ...manualPay("eur-pay", "EURACC", "CC", "2025-05-06", 100), currency: "EUR" };
  eq(
    withDuePayments([...accounts, eur], [...txns, paidInEuros], "2025-07-01", fx, stamp).find(isAutopayTransaction)?.amount,
    300,
    "a payment onto the card in another currency is converted with the exchange rates given: 500 less 100 EUR at 0.5 (200)",
  );
  const refunded = paid.filter((t) => t.id !== "c1");
  ok(withDuePayments(accounts, refunded, "2025-07-01", undefined, stamp) === refunded, "a payment no longer owed is left in place: removing it is the reconcile's, which records it as deleted");

  // The bank's file says 500, and the card owes 800 now.
  const [a, b] = ["imptxn:BANK:a#0", "imptxn:BANK:b#0"];
  const marked = (...importedAs: string[]): Transaction[] => more.map((t) => (isAutopayTransaction(t) ? { ...t, importedAs } : t));
  const row: Transaction = { id: a, date: "2025-06-05", type: "expense", accountId: "BANK", personId: "p1", amount: 500, currency: "USD", updatedAt: "" };
  const due = (list: Transaction[]): number | undefined => withDuePayments(accounts, list, "2025-07-02", undefined, later).find(isAutopayTransaction)?.amount;
  eq([due(marked(a)), due([...marked(a), row])].join(), "500,500", "a payment that stands for the file's row stays as it is, also when the row is an entry too: followed the 800, nothing would say that the two are one");
  const shown = (list: Transaction[]): number | undefined => afterAutopay({ accounts, transactions: list, recurring: [] } as unknown as PortfolioState, "2025-07-02").transactions.find(isAutopayTransaction)?.amount;
  eq([shown(marked(a)), shown([...marked(a), row])].join(), "500,500", "and the merge screen counts it so");
  // Without the charges the statement owes nothing.
  const free = (list: Transaction[]): Transaction[] => list.filter((t) => isAutopayTransaction(t) || t === row);
  const left = (list: Transaction[], replaces?: () => Transaction[]): number => desiredAutopayTransfers(accounts, free(list), "2025-07-02", undefined, replaces).length;
  eq([left(marked(a)), left([...marked(a), row]), left([...marked(a, b), row])].join(), "1,0,1", "nothing owed: it goes when the row is an entry, and not when it stands for a second row that isn't one");
  eq(left([...marked(a), row], () => []), 1, "asked what it takes the place of, that can be the row itself: it stays");
  eq([shown(free(marked(a))), shown(free([...marked(a), row]))].join(), "500,", "the same on the merge screen");
}

section("[autopay] BUG-11: a recorded payment is history; settings changes apply only to later statements");
{
  // The app opened every day from `from` to `to`: each day's reconcile applied, as the store does.
  const runDays = (accounts: Account[], txns: Transaction[], from: string, to: string): Transaction[] => {
    let cur = [...txns];
    for (let d = from; d <= to; d = addDaysIso(d, 1)) {
      const desired = desiredAutopayTransfers(accounts, cur, d);
      const { toPut, toDeleteIds } = planAutopayReconcile(cur.filter(isAutopayTransaction), desired, d);
      const gone = new Set([...toDeleteIds, ...toPut.map((t) => t.id)]);
      cur = [...cur.filter((t) => !gone.has(t.id)), ...toPut];
    }
    return cur;
  };
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 25, since: "2025-01-01" };
  const bank = { ...bankAcct("BANK"), openingBalance: 10000 };
  const bank2 = { ...bankAcct("BANK2"), openingBalance: 1000 };
  const card = ccAcct("CC", terms);
  const spend = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"].map((m) => charge(`s${m}`, "CC", `2025-${m}-01`, 500));
  const paid = runDays([card, bank, bank2], spend, "2025-01-01", "2025-11-01");
  const auto = (txns: Transaction[]) => txns.filter(isAutopayTransaction).sort((a, b) => (a.id < b.id ? -1 : 1));
  const show = (txns: Transaction[]) => auto(txns).map((t) => `${t.date}:${t.accountId}:${t.amount}`).join(" ");
  const bal = (accounts: Account[], txns: Transaction[]) => {
    const b = accountBalances(accounts, txns);
    return accounts.map((a) => `${a.id}:${Math.round((b.get(a.id) ?? 0) * 100) / 100}`).join(" ");
  };
  eq(auto(paid).length, 10, "ten statements paid");
  eq(bal([card, bank, bank2], paid), "CC:0 BANK:5000 BANK2:1000", "before: bank 5,000, card 0");
  const before = show(paid);

  const off = runDays([ccAcct("CC", undefined), bank, bank2], paid, "2025-11-02", "2025-12-31");
  eq(show(off), before, "auto-pay off: every past payment stays as it was");
  eq(bal([card, bank, bank2], off), "CC:0 BANK:5000 BANK2:1000", "and the balances with them");
  const archived = runDays([{ ...card, archived: true }, bank, bank2], [...paid, charge("s11", "CC", "2025-11-01", 500)], "2025-11-02", "2025-12-31");
  eq(show(archived), before, "card archived: the same, and no new payment for a later charge");

  const moved = runDays([ccAcct("CC", { ...terms, fromAccountId: "BANK2" }), bank, bank2], [...paid, charge("s11", "CC", "2025-11-01", 500)], "2025-11-02", "2025-11-30");
  eq(show(moved), `${before} 2025-11-25:BANK2:500`, "another paying account: past payments stay with BANK, the next one comes from BANK2");
  eq(bal([card, bank, bank2], moved), "CC:0 BANK:5000 BANK2:500", "old bank 5,000, new bank 1,000 less the new payment");

  const days = runDays([ccAcct("CC", { ...terms, statementDay: 20, dueDay: 28 }), bank], [...paid, charge("s11", "CC", "2025-11-01", 500)], "2025-11-02", "2025-11-30");
  eq(show(days), `${before} 2025-11-28:BANK:500`, "new statement and due days: past payments keep their dates; the next statement closes on the 20th, paid the 28th");

  // Statement day moved from the 20th to the 1st on 3 Feb, with the 20 Jan statement not due yet:
  // no new payment is dated back before the last one; that statement's money goes with the next.
  {
    const old = { fromAccountId: "BANK", statementDay: 20, dueDay: 5, since: "2025-10-01" };
    const sp = [charge("a", "CC", "2025-10-25", 100), charge("b", "CC", "2025-11-25", 200), charge("c", "CC", "2025-12-25", 300), charge("d", "CC", "2026-01-25", 400)];
    const upTo = runDays([ccAcct("CC", old), bank], sp, "2025-10-01", "2026-02-03");
    const after = runDays([ccAcct("CC", { ...old, statementDay: 1 }), bank], [...upTo, charge("e", "CC", "2026-02-10", 500)], "2026-02-03", "2026-03-31");
    eq(show(after), "2025-12-05:BANK:100 2026-01-05:BANK:200 2026-02-05:BANK:700 2026-03-05:BANK:500", "the first new payment falls after the change and carries the 20 Jan statement");
    eq(bal([ccAcct("CC", old), bank], after), "CC:0 BANK:8500", "everything spent (1,500) is paid once");
  }
  // The trap in BUG-11's status: off, two months paid by hand, then on again from 15 Jan.
  const handPaid = [...paid, charge("s11", "CC", "2025-11-01", 500), charge("s12", "CC", "2025-12-01", 500), manualPay("m1", "BANK", "CC", "2025-12-20", 1000)];
  const offAgain = runDays([ccAcct("CC", undefined), bank], handPaid, "2025-11-02", "2026-01-14");
  const onAgain = runDays(
    [ccAcct("CC", { ...terms, since: "2026-01-15" }), bank],
    [...offAgain, charge("s13", "CC", "2026-01-01", 500), charge("s14", "CC", "2026-02-01", 500)],
    "2026-01-15",
    "2026-02-28",
  );
  eq(show(onAgain), `${before} 2026-02-25:BANK:1000`, "on again: the first statement pays only what is still owed (January and February), not the whole history");
  eq(bal([card, bank], onAgain), "CC:0 BANK:3000", "card paid off, nothing paid twice");

  // A refund entered later: the March statement then owes nothing, so its payment goes; April's follows.
  const refunded = runDays([card, bank], [...paid, { ...charge("r1", "CC", "2025-03-05", 500), type: "income" }], "2025-11-02", "2025-11-02");
  eq(auto(refunded).some((t) => t.id === autopayId("CC", "2025-03-10")), false, "a statement that owes nothing loses its payment");
  eq(bal([card, bank], refunded), "CC:0 BANK:5500", "and the card is still square");
  // A charge back-dated into March: that payment grows, nothing else moves.
  const grown = runDays([ccAcct("CC", undefined), bank], [...paid, charge("late", "CC", "2025-03-02", 200)], "2025-11-02", "2025-11-02");
  eq(auto(grown).find((t) => t.id === autopayId("CC", "2025-03-10"))?.amount, 700, "with auto-pay off a recorded payment still follows its statement");

  // March had nothing to pay, and got no payment. Its charge of 300 comes later, as from an older file
  // (BUG-93): it is paid on March's own due date, and the payments after it stay as they are.
  const noMarch = spend.filter((t) => t.date !== "2025-03-01");
  const paidNoMarch = runDays([card, bank], noMarch, "2025-01-01", "2025-11-01");
  eq(auto(paidNoMarch).length, 9, "(nine payments, none for March)");
  const march = [...paidNoMarch, charge("march", "CC", "2025-03-02", 300)];
  const withMarch = show(runDays([card, bank], march, "2025-11-02", "2025-11-03"));
  eq(withMarch, before.replace("2025-03-25:BANK:500", "2025-03-25:BANK:300"), "an older statement gets its own payment");
  // Paid from another account since, or on other days: March's isn't made up under those. It goes with April's.
  for (const [how, over] of [["another paying account", { fromAccountId: "BANK2" }], ["another due day", { dueDay: 28 }], ["another statement day", { statementDay: 11 }]] as const) {
    const now = show(runDays([ccAcct("CC", { ...terms, ...over }), bank, bank2], march, "2025-11-02", "2025-11-03"));
    eq(now, before.replace("2025-03-25:BANK:500 2025-04-25:BANK:500", "2025-04-25:BANK:800"), `${how} since: the next recorded payment takes it`);
  }
  // Changed between March and April: the payments on both sides have to be as auto-pay is now.
  const switched = runDays([ccAcct("CC", { ...terms, fromAccountId: "BANK2" }), bank, bank2], runDays([card, bank, bank2], noMarch, "2025-01-01", "2025-03-31"), "2025-04-01", "2025-11-01");
  eq(show(switched).slice(0, 65), "2025-01-25:BANK:500 2025-02-25:BANK:500 2025-04-25:BANK2:500 2025", "(paid from another account from April)");
  ok(!show(runDays([ccAcct("CC", { ...terms, fromAccountId: "BANK2" }), bank, bank2], [...switched, charge("march", "CC", "2025-03-02", 300)], "2025-11-02", "2025-11-03")).includes("2025-03-25"), "the one before March was paid from the old account: none is made up");

  // And back to the first account since: now the ones after March were made under other settings.
  ok(!show(runDays([card, bank, bank2], [...switched, charge("march", "CC", "2025-03-02", 300)], "2025-11-02", "2025-11-03")).includes("2025-03-25"), "changed back since: the one after March was paid from the other account");
  // An older statement's payment is a part of the next recorded one, so the balances of today never move
  // (BUG-93). Statement on the 20th, paid on the 5th. March's 250 is recorded on 5 April, then January's
  // file comes. The figures are by hand: the card's debt at each close, and what the bank paid in all.
  const t20 = { fromAccountId: "BANK", statementDay: 20, dueDay: 5, since: "2025-01-01" };
  const card20 = ccAcct("CC", t20);
  const back = (id: string, date: string, amount: number): Transaction => ({ ...charge(id, "CC", date, amount), type: "income" });
  const mar = charge("mar", "CC", "2025-03-10", 250);
  const marPaid = runDays([card20, bank], [mar], "2025-01-01", "2025-04-10");
  eq(show(marPaid), "2025-04-05:BANK:250", "(March's own payment)");
  const late = (rows: Transaction[], from = marPaid): Transaction[] => runDays([card20, bank], [...from, ...rows], "2025-04-11", "2025-04-13");
  const jan = charge("jan", "CC", "2025-01-10", 400);
  eq(show(late([jan])), "2025-02-05:BANK:400 2025-04-05:BANK:250", "nothing paid January: its 400 are paid on its own day, not with February's statement, which only carries them");
  eq(show(late([jan, charge("feb", "CC", "2025-02-10", 100)])), "2025-02-05:BANK:400 2025-03-05:BANK:100 2025-04-05:BANK:250", "two older statements: each its own");
  for (const [how, row] of [["paid in the file", back("p", "2025-02-05", 400)], ["paid late", back("p", "2025-03-15", 400)], ["refunded", back("r", "2025-01-28", 400)], ["paid by a transfer typed by hand", manualPay("m", "BANK", "CC", "2025-02-05", 400)], ["paid with more than it was", back("p", "2025-02-05", 500)]] as const) {
    // January's 400 and March's 250, less what came in. Only the last leaves less than 250 to pay: 150.
    eq(show(late([jan, row])), `2025-04-05:BANK:${how === "paid with more than it was" ? 150 : 250}`, `${how}: no second payment, and March's stays`);
  }
  eq(bal([card20, bank], late([jan, back("p", "2025-02-05", 400)])), "CC:0 BANK:9750", "the bank paid March's 250 only");
  eq(show(late([jan, back("r", "2025-02-10", 50)])), "2025-02-05:BANK:400 2025-04-05:BANK:200", "a small refund in between: 400 + 200 = 400 - 50 + 250");
  eq(show(late([jan, back("p", "2025-02-05", 300)])), "2025-03-05:BANK:100 2025-04-05:BANK:250", "300 of it paid by hand: 400 more would be too much. February's statement still owes the 100 that are left");
  eq(show(late([jan, back("p", "2025-02-05", 150)])), "2025-02-05:BANK:400 2025-04-05:BANK:100", "150 of it: 400 + 100 = 500");
  eq(show(late([jan, back("p", "2025-02-05", 250)])), "2025-03-05:BANK:150 2025-04-05:BANK:250", "250 of it: with 400 for January March's payment would be left with nothing, and it was made. February's owes 150");
  eq(show(late([jan, back("p", "2025-03-05", 300)])), "2025-04-05:BANK:350", "300 of it paid after February's statement: what is left goes with March's");
  // Something returned that is worth more than January's bill says nothing about how that was paid: 400 + 100.
  eq(show(late([jan, charge("coat", "CC", "2025-02-08", 850), back("r", "2025-02-15", 1000)])), "2025-02-05:BANK:400 2025-04-05:BANK:100", "1,000 returned: January's own 400, and March's 850 + 250 - 1,000");
  // Transfers are payments, whatever their amounts: 150 + 250 are January's 400. March: 700 + 250.
  const parts = [manualPay("m1", "BANK", "CC", "2025-02-01", 150), manualPay("m2", "BANK2", "CC", "2025-02-10", 250), charge("more", "CC", "2025-03-11", 700)];
  eq(show(late([jan, ...parts])), "2025-04-05:BANK:950", "paid in two transfers: no other payment, and March's has all of its own");
  eq(show(late([jan, parts[0]!, parts[2]!])), "2025-02-05:BANK:400 2025-04-05:BANK:800", "one of them alone isn't all of it: 400 + 800 = 400 - 150 + 950");
  // Paid with the same amount, but only after the statement of 20 February closed: too late to be told from other money.
  eq(show(late([jan, back("p", "2025-02-20", 400), parts[2]!])), "2025-04-05:BANK:950", "paid by the 20th: counted as January's");
  eq(show(late([jan, back("p", "2025-02-21", 400), parts[2]!])), "2025-02-05:BANK:400 2025-04-05:BANK:550", "the day after: 400 + 550 = 950 all the same");
  // Money from before the statement is in it already: 800 - 400 are owed, and nothing paid them.
  eq(show(late([charge("jan", "CC", "2025-01-10", 800), back("b", "2025-01-15", 400)])), "2025-02-05:BANK:400 2025-04-05:BANK:250", "400 that came in before the statement is no payment of it");
  // Due on the day that the next statement closes: the 400 of the 25th are after both.
  {
    const same = ccAcct("CC", { ...t20, dueDay: 20, dueNextMonth: true });
    const had = runDays([same, bank], [mar], "2025-01-01", "2025-04-22");
    const now = desiredAutopayTransfers([same, bank], [...had, jan, back("p", "2025-02-25", 400), parts[2]!], "2025-04-22");
    eq(show(now), "2025-02-20:BANK:400 2025-04-20:BANK:550", "paid after the statement that closes on the due date: 400 + 550 = 950");
  }
  // Paid on the 25th of the month after, so January's payment is in the time of February's statement, for the same
  // 400. A file has it as January's: it says nothing about February's then.
  {
    const card25 = ccAcct("CC", { ...t20, dueDay: 25, dueNextMonth: true });
    const had = runDays([card25, bank], [mar], "2025-01-01", "2025-04-30");
    const row = back("row", "2025-02-25", 400);
    const now = desiredAutopayTransfers([card25, bank], [...had, jan, charge("feb", "CC", "2025-02-10", 400), row], "2025-04-30", undefined, (p) => (p.id === autopayId("CC", "2025-01-20") ? [row] : []));
    eq(show(now), "2025-02-25:BANK:400 2025-03-25:BANK:400 2025-04-25:BANK:250", "a row that is one statement's payment isn't another's");
  }
  // March's payment is in the bank's file, so its 250 stand. January's fits beside them only when both are owed.
  const marKnown = marPaid.map((t) => (isAutopayTransaction(t) ? { ...t, importedAs: ["imptxn:BANK:2025-04-05|expense|250|||CARD BILL#0"] } : t));
  eq(show(late([jan], marKnown)), "2025-02-05:BANK:400 2025-04-05:BANK:250", "in the bank's file: January's is added beside it");
  eq(show(late([jan, back("r", "2025-02-10", 50)], marKnown)), "2025-03-05:BANK:350 2025-04-05:BANK:250", "with 50 back 600 are owed: 400 beside the 250 would be 50 too much, February's 350 are right");
  eq(show(late([jan, back("r", "2025-03-15", 50)], marKnown)), "2025-04-05:BANK:250", "50 back only in March: 650 would be paid for 600, so nothing is added, and what is left goes with the next statement");
  // With April's 700 due as well there is room for it: 400 + 250 + 650 = 400 - 50 + 250 + 700. At once, not on the next pass.
  const withApr = [...marKnown, jan, back("r", "2025-03-15", 50), charge("apr", "CC", "2025-04-10", 700)];
  eq(show(desiredAutopayTransfers([card20, bank], withApr, "2025-04-25")), "2025-04-05:BANK:250 2025-05-05:BANK:1050", "in April there isn't yet: what isn't due doesn't count, and May then pays 1,300 - 250");
  const once = desiredAutopayTransfers([card20, bank], withApr, "2025-05-06");
  eq(show(once), "2025-02-05:BANK:400 2025-04-05:BANK:250 2025-05-05:BANK:650", "a payment that is made today counts as well");
  eq(show(desiredAutopayTransfers([card20, bank], [...withApr.filter((t) => !isAutopayTransaction(t)), ...once], "2025-05-06")), show(once), "and a second pass changes nothing");
  // What an import knows. February's payment is in its file: 400 - 350 + 100 = 150 of it are owed only while January's
  // 400 aren't paid by themselves, so they aren't. March's 700 follow.
  const byMar = runDays([card20, bank], [charge("mar7", "CC", "2025-03-10", 700)], "2025-01-01", "2025-04-10");
  const told = [...byMar, jan, back("r", "2025-02-10", 350), charge("feb", "CC", "2025-02-12", 100)];
  eq(show(desiredAutopayTransfers([card20, bank], told, "2025-04-12", undefined, undefined, { known: new Set([autopayId("CC", "2025-02-20")]) })), "2025-03-05:BANK:150 2025-04-05:BANK:700", "a payment that the file has keeps its own amount");
  // January's 400 typed late, and 300 returned: March's payment took all, 350. A row of the file is January's payment.
  const took = late([jan, back("r", "2025-02-22", 300)]);
  const withLeft = (accountId: string): string => show(desiredAutopayTransfers([card20, bank], took, "2025-04-12", undefined, undefined, { left: [back("row", "2025-02-05", 400)].map((t) => ({ ...t, accountId })) }));
  eq(`${withLeft("CC")} | ${withLeft("CC2")}`, "2025-02-05:BANK:400 | 2025-04-05:BANK:350", "a row that is left out for auto-pay's payment, and one of another card");
  // More purchases in a statement that owed something before the import: 250 of January's 400 were paid by hand, and
  // February's payment is what is left. With 50 more that is 200.
  const some = [...late([jan, back("p", "2025-02-05", 250)]), charge("more", "CC", "2025-01-12", 50)];
  eq(show(desiredAutopayTransfers([card20, bank], some, "2025-04-12", undefined, undefined, { added: new Set(["more"]) })), "2025-03-05:BANK:200 2025-04-05:BANK:250", "the import doesn't bring that statement");
  // Any mix of late charges and money coming in: all payments together come to the highest debt at a close
  // that had a payment already, or came after the last of them. (One that owes nothing any more has none.)
  // An older statement's payment never raises it. One pass is enough.
  {
    let seed = 93;
    const n = (k: number): number => (seed = (seed * 48271) % 2147483647) % k;
    const closes = ["01", "02", "03", "04", "05", "06", "07", "08"].map((m) => `2025-${m}-20`);
    let [wrong, moving, split] = [0, 0, 0];
    for (let k = 0; k < 1500; k++) {
      const rows = (tag: string): Transaction[] => Array.from({ length: 1 + n(4) }, (_, i) => (n(10) < 3 ? back : (id: string, d: string, a: number) => charge(id, "CC", d, a))(`${tag}${i}`, `2025-0${1 + n(8)}-${10 + n(19)}`, 50 * (1 + n(9))));
      const settled = (txns: Transaction[]): Transaction[] => [...txns.filter((t) => !isAutopayTransaction(t)), ...desiredAutopayTransfers([card20, bank], txns, "2025-09-10")];
      const had = settled(rows("a"));
      const real = [...had.filter((t) => !isAutopayTransaction(t)), ...rows("b")];
      const now = settled([...had, ...real.filter((t) => t.id.startsWith("b"))]);
      const paidAt = auto(had).map((t) => t.id.slice(-10));
      const debt = (close: string): number => real.reduce((s, t) => s + (t.date > close ? 0 : t.type === "income" ? -t.amount : t.amount), 0);
      const last = paidAt.filter((c, i) => debt(c) > Math.max(0, ...paidAt.slice(0, i).map(debt))).pop() ?? "";
      const most = Math.max(0, ...closes.filter((c) => paidAt.includes(c) || c > last).map(debt));
      if (auto(now).reduce((s, t) => s + t.amount, 0) !== most) wrong++;
      if (show(settled(now)) !== show(now)) moving++;
      if (auto(now).some((t) => !paidAt.includes(t.id.slice(-10)) && t.id.slice(-10) < last)) split++;
    }
    eq(`${wrong}|${moving}`, "0|0", "1,500 made-up histories: no total moves, and the second pass changes nothing");
    ok(split > 100, `(and older statements did get payments in ${split} of them)`);
  }

  // A payment that a file has too is what was really paid (BUG-93): 500 in April, whatever its charges.
  const row = "imptxn:BANK:2025-04-25|expense|500|||CARD BILL#0";
  const known = paid.map((t) => (t.id === autopayId("CC", "2025-04-10") ? { ...t, importedAs: [row] } : t));
  const more = runDays([card, bank], [...known, charge("x", "CC", "2025-04-02", 200)], "2025-11-02", "2025-11-02");
  eq(show(more), before.replace("2025-05-25:BANK:500", "2025-05-25:BANK:700"), "a charge added to April is paid with May's statement");
  const fewer = runDays([card, bank], known.filter((t) => t.date !== "2025-04-01"), "2025-11-02", "2025-11-02");
  eq(show(fewer), before.replace(" 2025-05-25:BANK:500", ""), "April's charge gone: its 500 were paid all the same, and May then owes nothing");
  // The card's own file doesn't say who paid, so a payment by hand on the closing date still takes its place.
  const cards = known.map((t) => (t.importedAs ? { ...t, importedAs: ["imptxn:CC:2025-04-25|income|500|||PAYMENT RECEIVED#0"] } : t));
  const byHand = manualPay("hand", "BANK2", "CC", "2025-04-10", 500);
  const withHand = (list: Transaction[]): string => show(runDays([card, bank, bank2], [...list, byHand], "2025-11-02", "2025-11-02"));
  eq(`${withHand(cards).includes("2025-04-25")}|${withHand(known).includes("2025-04-25")}`, "false|true", "paid by hand from another account: a payment found in the card's file goes, one in the bank's file stays");
  const itself = known.map((t) => (t.importedAs ? { ...t, importedAs: [t.id] } : t));
  eq(show(runDays([card, bank], [...itself, charge("x", "CC", "2025-04-02", 200)], "2025-11-02", "2025-11-02")), before.replace("2025-04-25:BANK:500", "2025-04-25:BANK:700"), "a payment that is said to be no row of a file follows its statement");

  // Not ours to judge: a managed row that doesn't parse, or pays another card, stays as stored.
  const odd = [manualPay("autopay:weird", "BANK", "CC", "2025-05-05", 10), manualPay("autopay:CC:2025-04-10", "BANK", "OTHER", "2025-04-25", 10)];
  const keptOdd = desiredAutopayTransfers([card, bank], [...spend, ...odd], "2025-11-01");
  eq(odd.every((o) => keptOdd.some((d) => d === o)), true, "odd managed rows are returned unchanged, so never deleted");
  eq(keptOdd.filter((d) => d.id === "autopay:CC:2025-04-10").length, 1, "no new payment takes an odd row's id");
  const oddPlan = planAutopayReconcile([...auto(spend), ...odd], keptOdd, "2025-11-01");
  eq(oddPlan.toPut.some((t) => odd.some((o) => o.id === t.id)) || oddPlan.toDeleteIds.some((id) => odd.some((o) => o.id === id)), false, "and the reconcile neither rewrites nor deletes them");
  // A kept payment is in its card's currency (the statement's), whatever it was stored with.
  const relabelled = desiredAutopayTransfers([card, bank], [...spend, { ...auto(paid)[0], currency: "EUR" }], "2025-11-01");
  eq(relabelled.find((t) => t.id === auto(paid)[0].id)?.currency, card.currency, "a kept payment takes its card's currency");
  eq(parseAutopayId("autopay:a:b:2025-04-10")?.cardId, "a:b", "a card id with a colon parses");
  // Upgrade: with unchanged settings the stored rows are exactly what is desired, so nothing is rewritten.
  const plan = planAutopayReconcile(auto(paid), desiredAutopayTransfers([card, bank, bank2], paid, "2025-11-01"), "2025-11-01");
  eq(`${plan.toPut.length}|${plan.toDeleteIds.length}`, "0|0", "no churn on existing data");
}

section("[autopay] composeAccountExtras: parsing, drop-stray-date, since preservation");
{
  const base = {
    type: "bank" as const,
    openingSide: "owe" as const,
    openingBalance: "",
    openingDate: "",
    interestEnabled: false,
    interestRate: "",
    interestFreq: "quarterly" as const,
    autopayEnabled: false,
    fromAccountId: "",
    statementDay: "",
    dueDay: "",
    dueNextMonth: false,
    existingSince: undefined,
    today: "2026-07-11",
  };
  // Opening-balance parsing.
  eq(composeAccountExtras({ ...base, openingBalance: "" }).openingBalance, undefined, "blank → undefined");
  eq(composeAccountExtras({ ...base, openingBalance: "abc" }).openingBalance, undefined, "NaN → undefined");
  eq(composeAccountExtras({ ...base, openingBalance: "1e999" }).openingBalance, undefined, "Infinity → undefined");
  eq(composeAccountExtras({ ...base, openingBalance: "-100" }).openingBalance, -100, "negative kept (liability/overdraft)");
  // Drop-stray-date: a date with neither balance nor interest is dropped.
  eq(composeAccountExtras({ ...base, openingDate: "2026-01-01" }).openingBalanceDate, undefined, "stray date dropped");
  eq(
    composeAccountExtras({ ...base, openingDate: "2026-01-01", openingBalance: "500" }).openingBalanceDate,
    "2026-01-01",
    "kept when there's a balance",
  );
  eq(
    composeAccountExtras({ ...base, openingDate: "2026-01-01", interestEnabled: true, interestRate: "3" }).openingBalanceDate,
    "2026-01-01",
    "kept when interest anchors it",
  );
  // Interest gate.
  eq(composeAccountExtras({ ...base, interestEnabled: true, interestRate: "0" }).interest, undefined, "0% → no interest");
  eq(composeAccountExtras({ ...base, interestEnabled: false, interestRate: "3" }).interest, undefined, "disabled → no interest");
  const withInterest = composeAccountExtras({ ...base, interestEnabled: true, interestRate: "3.5", interestFreq: "monthly" });
  eq(withInterest.interest?.ratePct, 3.5, "rate parsed");
  eq(withInterest.interest?.frequency, "monthly", "frequency carried");
  // Autopay `since` preservation vs default.
  const apBase = { ...base, autopayEnabled: true, fromAccountId: "BANK", statementDay: "10", dueDay: "5" };
  eq(composeAccountExtras(apBase).autopay?.since, "2026-07-11", "no prior since → defaults to today");
  eq(
    composeAccountExtras({ ...apBase, existingSince: "2025-01-01" }).autopay?.since,
    "2025-01-01",
    "prior since PRESERVED across edits (no re-backfill)",
  );
  eq(composeAccountExtras({ ...apBase, statementDay: "10.7" }).autopay?.statementDay, 10, "day truncated to integer");
  eq(composeAccountExtras({ ...base, autopayEnabled: false }).autopay, undefined, "disabled → no autopay");
}

section("[fdMaturityInfo] maturity date, days-until, and matured state");
{
  const fd = (maturityDate?: string): Holding => ({
    id: "F", name: "SBI FD", personId: "shared", assetClass: "debt", currency: "INR", incomeMode: "accumulating",
    fd: { ratePct: 7, compounding: "quarterly", maturityDate },
  });
  eq(fdMaturityInfo(fd("2027-03-15"), "2027-02-19")?.daysUntil, 24, "24 days until maturity");
  eq(fdMaturityInfo(fd("2027-03-15"), "2027-02-19")?.matured, false, "not matured yet");
  eq(fdMaturityInfo(fd("2027-02-19"), "2027-02-19")?.matured, true, "maturity == today → matured");
  eq(fdMaturityInfo(fd("2027-01-01"), "2027-02-19")?.matured, true, "past → matured");
  eq(fdMaturityInfo(fd("2027-01-01"), "2027-02-19")?.daysUntil, -49, "negative days once past");
  eq(fdMaturityInfo(fd(undefined), "2027-02-19"), null, "FD without a maturity date → null");
  eq(fdMaturityInfo({ id: "S", name: "AAPL", personId: "shared", assetClass: "equity", currency: "USD", incomeMode: "accumulating" }, "2027-02-19"), null, "non-FD holding → null");
  // Timezone-independent day math (UTC day-number diff, no DST drift).
  eq(fdMaturityInfo(fd("2027-03-01"), "2027-02-28")?.daysUntil, 1, "Feb→Mar boundary is exactly 1 day");
  // Malformed maturity dates (only reachable via a hand-edited/synced snapshot) are
  // rejected rather than rolled over by Date.UTC or turned into NaN — otherwise a
  // bogus value could silently fire the banner or show garbage.
  eq(fdMaturityInfo(fd("garbage"), "2027-02-19"), null, "non-date string → null");
  eq(fdMaturityInfo(fd("2027-13-45"), "2027-02-19"), null, "out-of-range parts → null (no rollover)");
  eq(fdMaturityInfo(fd("2027"), "2027-02-19"), null, "year-only → null");
  eq(fdMaturityInfo(fd("2027-3-1"), "2027-02-19"), null, "unpadded parts → null");
}

section("[networth] archived (settled) holdings are excluded from net worth");
{
  const usd: FxTable = { base: "USD", rates: { USD: 1 } };
  const holdings: Holding[] = [
    { id: "A", name: "Active", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" },
    { id: "S", name: "Settled FD", personId: "p1", assetClass: "debt", currency: "USD", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "quarterly" }, archived: true },
  ];
  const holdingValues = new Map<string, number | null>([
    ["A", 1000],
    ["S", 5000],
  ]);
  const nw = netWorth({ accounts: [], balances: new Map(), holdings, holdingValues, fx: usd });
  eq(nw.total, 1000, "only the active holding counts (settled FD excluded even though it has a value)");
  eq(nw.byAssetClass.debt ?? 0, 0, "settled FD adds nothing to the debt slice");
  eq(nw.byPerson["p1"] ?? 0, 1000, "per-person total excludes the settled FD");
}

section("[networth] settling an FD preserves net worth (value moves FD → account)");
{
  const usd: FxTable = { base: "USD", rates: { USD: 1 } };
  const fd: Holding = { id: "FD", name: "FD", personId: "p1", assetClass: "debt", currency: "USD", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "quarterly" } };
  const before = netWorth({ accounts: [], balances: new Map(), holdings: [fd], holdingValues: new Map([["FD", 5000]]), fx: usd });
  eq(before.total, 5000, "before: the FD's 5000 is the whole net worth");
  // After settlement: the FD is archived and a bank account now holds the 5000 (the deposit).
  const bank: Account = { id: "BANK", name: "Bank", type: "bank", currency: "USD", personId: "p1" };
  const after = netWorth({
    accounts: [bank],
    balances: new Map([["BANK", 5000]]),
    holdings: [{ ...fd, archived: true }],
    holdingValues: new Map([["FD", 5000]]),
    fx: usd,
  });
  eq(after.total, 5000, "after: same net worth — money moved FD → bank, neither lost nor doubled");
}

section("[transactions] excludeFromReports keeps a transaction out of income/expense reports");
{
  const usd: FxTable = { base: "USD", rates: { USD: 1 } };
  const fxAt = (): FxTable => usd;
  const txn = (over: Partial<Transaction>): Transaction => ({
    id: Math.random().toString(36).slice(2),
    date: "2026-03-10",
    type: "income",
    accountId: "A",
    personId: "p1",
    amount: 100,
    currency: "USD",
    updatedAt: "",
    ...over,
  });
  const txns: Transaction[] = [
    txn({ type: "income", amount: 200 }), // real income
    txn({ type: "expense", amount: 50 }), // real expense
    txn({ type: "income", amount: 5000, excludeFromReports: true }), // FD settlement deposit
  ];
  const flow = flowSummary(txns, "USD", () => usd);
  eq(flow.income, 200, "flowSummary income excludes the settlement deposit");
  eq(flow.expense, 50, "flowSummary expense unaffected");
  eq(flow.net, 150, "flowSummary net unaffected by the settlement deposit");
  const months = monthlyTotals(txns, "USD", fxAt);
  const some = (id: string, currency: string, type: string) => ({ id, date: "2026-01-05", amount: 10, currency, type, accountId: "a", personId: "p" }) as unknown as Transaction;
  const part = monthlyTotals([some("1", "USD", "expense"), some("2", "INR", "expense"), some("3", "INR", "transfer")], "USD", () => ({ base: "USD", rates: {} }));
  eq(`${part[0]!.expense} ${part[0]!.unrated?.join()}`, "10 INR", "an entry whose day has no rate is left out, and its currency is named");
  eq(months.length, 1, "one month present");
  eq(months[0]!.income, 200, "monthlyTotals income excludes the settlement deposit");
  const cats = categoryTotals(txns, [], "income", "USD", () => usd);
  eq(
    cats.reduce((s, c) => s + c.total, 0),
    200,
    "categoryTotals income excludes the settlement deposit",
  );
}

section("[helpers] categoryOptions: shared top-level list, alphabetical by name, sentinel first");
{
  // Stored out of alphabetical order on purpose, to prove the sort.
  const cats: Category[] = [
    { id: "zoo", name: "Zoo" },
    { id: "apple", name: "Apple" },
    { id: "mango", name: "Mango" },
    { id: "sub", name: "Sub", parentId: "apple" }, // subcategory: not a top-level option
    { id: "arch", name: "Old", archived: true }, // archived: hidden from the picker
  ];
  const state = { categories: cats } as unknown as PortfolioState;
  const opts = categoryOptions(state);
  eq(opts[0]!.value, "", "first option is Uncategorized (empty value) — sentinel stays first");
  eq(opts.slice(1).map((o) => o.label).join(","), "Apple,Mango,Zoo", "top-level categories sorted alphabetically by name");
  const vals = opts.map((o) => o.value);
  ok(!vals.includes("sub"), "subcategory is not offered as a top-level option");
  ok(!vals.includes("arch"), "archived category excluded");
  ok(categoryOptions(state, "arch").map((o) => o.value).includes("arch"), "keepId re-includes an archived category");
}

section("[transactions] filterTransactions month predicate composes with date bounds");
{
  const t = (id: string, date: string): Transaction => ({
    id, date, type: "expense", accountId: "A", personId: "p1", amount: 1, currency: "USD", updatedAt: "",
  });
  const txns = [t("a", "2026-03-10"), t("b", "2026-07-04"), t("c", "2025-03-22"), t("d", "2026-03-31")];
  const ids = (f: TxnFilter): string => filterTransactions(txns, f).map((x) => x.id).sort().join(",");
  eq(ids({ month: "03" }), "a,c,d", "month alone → that month across ALL years");
  eq(ids({ from: "2026-01-01", to: "2026-12-31", month: "03" }), "a,d", "month within a year (composes with bounds)");
  eq(ids({ from: "2026-01-01", to: "2026-12-31" }), "a,b,d", "year bounds only → all months of that year");
  eq(ids({}), "a,b,c,d", "no filter → all");
}

section("[choice] only / all-except picks, and what they mean against the values that exist");
{
  const only = (...values: string[]): Choice => ({ except: false, values });
  const except = (...values: string[]): Choice => ({ except: true, values });
  const show = (c: Choice | undefined): string => (c ? `${c.except ? "except" : "only"}:${[...c.values].sort().join(",")}` : "all");
  const present = ["INR", "AED", "USD"];

  ok(picker(only("INR"))("INR") && !picker(only("INR"))("AED"), "only: just the listed values");
  ok(!picker(except("USD"))("USD") && picker(except("USD"))("THB"), "all-except: everything else, including values not seen before");
  eq(show(effectiveChoice(undefined, present)), "all", "no pick = no filter");
  eq(show(effectiveChoice(ALL, present)), "all", "ALL = no filter");
  eq(show(effectiveChoice(except("USD"), present)), "except:USD", "all except one stays a filter");
  eq(show(effectiveChoice(except("GBP"), present)), "all", "excluding only a value that isn't there excludes nothing");
  eq(show(effectiveChoice(only("INR", "GBP"), present)), "only:INR", "stale values are dropped from an only-pick");
  eq(show(effectiveChoice(only("GBP"), present)), "all", "an only-pick whose every value went stale collapses to no filter");
  eq(show(effectiveChoice(only("INR", "AED", "USD"), present)), "all", "picking every present value is no filter");
  eq(show(effectiveChoice(only(), present)), "only:", "an explicit 'None' is kept (empty view, and the summary says None)");
  eq(show(effectiveChoice(only("INR", "INR", "AED"), present)), "only:AED,INR", "duplicates don't make a pick look like 'everything'");
  eq(show(normalizeChoice(only("INR", "AED", "USD"), present)), "except:", "ticking every listed value IS all (so later values are included)");
  eq(show(normalizeChoice(except("INR", "AED", "USD"), present)), "only:", "leaving every listed value out IS none");
  eq(show(normalizeChoice(except("USD"), present)), "except:USD", "a partial pick is left alone");
  eq(show(normalizeChoice(only("INR"), [])), "only:INR", "with nothing listed there is nothing to compare against");
  eq(show(normalizeChoice(only("INR", "AED", "USD", "GBP"), present)), "except:", "every listed value plus a stale extra is still all");

  eq(show(effectiveChoice(toggleChoice(except("USD"), "USD"), present)), "all", "un-excluding the last value returns to all");
  eq(show(toggleChoice(only("INR"), "AED")), "only:AED,INR", "ticking adds to an only-pick");
  eq(show(setPicked(except(), ["food", "dining"], false)), "except:dining,food", "unticking a parent leaves out its children too");
  eq(show(setPicked(only("food", "dining", "rent"), ["food", "dining"], false)), "only:rent", "and from an only-pick it removes them");

  const name = (v: string): string => ({ INR: "INR", AED: "AED", USD: "USD", THB: "THB" })[v] ?? v;
  eq(choiceSummary(undefined, "All currencies", name), "All currencies", "summary: all");
  eq(choiceSummary(except("USD"), "All currencies", name), "All except USD", "summary: all except one");
  eq(choiceSummary(except("USD", "AED"), "All currencies", name), "All except USD, AED", "summary: all except two names them");
  eq(choiceSummary(except("USD", "AED", "THB"), "All currencies", name), "All except 3", "summary: all except many");
  eq(choiceSummary(only("INR", "AED"), "All currencies", name), "INR, AED", "summary: two picked");
  eq(choiceSummary(only("INR", "AED", "USD"), "All currencies", name), "3 selected", "summary: many picked");
  eq(choiceSummary(only(), "All currencies", name), "None", "summary: none");
}

section("[transactions] category picks: parent + children, and 'No category'");
{
  const t = (id: string, categoryId?: string, type: Transaction["type"] = "expense"): Transaction => ({
    id, date: "2026-01-01", type, accountId: "A", personId: "p1", amount: 1, currency: "USD", categoryId, updatedAt: "",
  });
  const txns = [t("a", "food"), t("b", "dining"), t("c", "salary"), t("d", undefined), t("e", undefined, "transfer")];
  const ids = (categories: Choice): string => filterTransactions(txns, { categories }).map((x) => x.id).sort().join(",");
  eq(ids({ except: false, values: ["food", "dining"] }), "a,b", "parent + its subcategory both match");
  eq(ids({ except: false, values: ["dining"] }), "b", "a single subcategory matches exactly");
  eq(ids({ except: false, values: ["nope"] }), "", "no member matches → empty");
  eq(ids({ except: true, values: ["salary"] }), "a,b,d,e", "all except Salary keeps uncategorised rows and transfers");
  eq(ids({ except: true, values: ["salary", NO_CATEGORY] }), "a,b", "leaving out 'No category' drops them");
  eq(ids({ except: false, values: [NO_CATEGORY] }), "d,e", "'No category' alone");
}

section("[transactions] owner and account holder are separate filters");
{
  // Ravi's expense paid from an account in Asha's name: Ravi owns it, Asha holds the account.
  const accounts = [
    { id: "asha-bank", personId: "asha" },
    { id: "ravi-bank", personId: "ravi" },
    { id: "joint", personId: "shared" },
  ];
  const t = (id: string, accountId: string, personId: string, over: Partial<Transaction> = {}): Transaction => ({
    id, date: "2026-01-01", type: "expense", accountId, personId, amount: 1, currency: "INR", updatedAt: "", ...over,
  });
  const txns = [
    t("a", "asha-bank", "ravi"),
    t("b", "ravi-bank", "ravi"),
    t("c", "joint", "asha"),
    t("d", "ravi-bank", "ravi", { type: "transfer", transferToAccountId: "asha-bank" }),
    t("e", "gone", "asha"), // its account was deleted
  ];
  const only = (...values: string[]): Choice => ({ except: false, values });
  const ids = (f: TxnFilter): string => filterTransactions(txns, f, accounts).map((x) => x.id).sort().join(",");
  eq(ids({ owners: only("ravi") }), "a,b,d", "owner filter reads the transaction's own person");
  eq(ids({ holders: only("asha") }), "a,d", "holder filter reads the account's person; a transfer INTO her account counts");
  eq(ids({ holders: only("ravi") }), "b,d", "a transfer OUT of his account counts for him too");
  eq(ids({ holders: only("shared") }), "c", "a shared account is its own holder");
  eq(ids({ holders: only("asha", "shared") }), "a,c,d", "several holders: any of them");
  eq(ids({ holders: { except: true, values: ["ravi"] } }), "a,c,d,e", "all holders except Ravi: the transfer passed through Asha's account, and e's account is gone so it is 'No account', not Ravi's");
  eq(ids({ holders: { except: true, values: ["ravi", NO_ACCOUNT] } }), "a,c,d", "leaving out 'No account' too drops the orphan");
  eq(ids({ owners: only("ravi"), holders: only("asha") }), "a,d", "the two compose: Ravi's money through Asha's account");
  eq(ids({}), "a,b,c,d,e", "no holder filter leaves an account-less transaction in");
  eq(ids({ accounts: only("asha-bank") }), "a,d", "account filter: a transfer matches on either end");
  eq(
    filterTransactions([t("x", "asha-bank", "ravi", { transferToAccountId: "ravi-bank" })], { holders: only("ravi") }, accounts).length,
    0,
    "a stray destination on a NON-transfer is not read",
  );
  eq(filterTransactions(txns, { holders: only("asha") }).length, 0, "without the accounts list a holder filter matches nothing");
}

section("[transactions] a split expense counts each picked member's equal share");
{
  const t = (id: string, personId: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
    id, date: "2026-01-01", type: "expense", accountId: "A", personId, amount, currency: "USD", updatedAt: "", ...over,
  });
  // A 300 dinner split three ways, a 100 coffee Ravi alone, a 50 bill shared by everyone.
  const txns = [
    t("dinner", "shared", 300, { sharedWith: ["asha", "meera", "ravi"] }),
    t("coffee", "ravi", 100),
    t("bill", "shared", 50),
  ];
  const run = (owners: Choice) => {
    const { matches, share } = compileTxnFilter({ owners });
    const rows = txns.filter(matches);
    const fx = { base: "USD", rates: { USD: 1 } };
    return { ids: rows.map((r) => r.id).join(","), expense: flowSummary(rows, "USD", () => fx, share).expense };
  };
  let r = run({ except: false, values: ["ravi"] });
  eq(r.ids, "dinner,coffee", "Ravi's view: his own row and the split he's in, not the everyone-shared bill");
  near(r.expense, 100 + 300 / 3, 1e-12, "Ravi spent 100 + a third of 300");
  r = run({ except: false, values: ["asha", "ravi"] });
  near(r.expense, 100 + (300 * 2) / 3, 1e-12, "two of the three members picked: two thirds of the split");
  r = run({ except: false, values: ["shared"] });
  eq(r.ids, "bill", "'Shared (everyone)' is only the everyone-shared rows");
  r = run({ except: false, values: ["asha", "meera", "ravi", "shared"] });
  near(r.expense, 450, 1e-12, "everyone picked adds back to the true total (no double counting)");
  eq(sharedMembers({ personId: "shared", sharedWith: ["ravi"] }), null, "a 'split' with one person is not a split");
  eq(sharedMembers({ personId: "ravi", sharedWith: ["asha", "ravi"] }), null, "only a SHARED transaction can be split");
  near(flowSummary(txns, "USD", () => ({ base: "USD", rates: { USD: 1 } })).expense, 450, 1e-12, "with no owner filter every row counts in full");
}

section("[networth] a split transaction's balance effect is divided equally among its members");
{
  const accounts: Account[] = [{ id: "A", name: "Joint", type: "bank", currency: "USD", personId: "shared" }];
  const txns: Transaction[] = [
    { id: "i", date: "2026-01-01", type: "income", accountId: "A", personId: "shared", amount: 900, currency: "USD", updatedAt: "" },
    { id: "s", date: "2026-01-02", type: "expense", accountId: "A", personId: "shared", sharedWith: ["asha", "ravi", "meera"], amount: 300, currency: "USD", updatedAt: "" },
  ];
  const m = accountBalancesByPerson(accounts, txns).get("A")!;
  near(m.get("shared") ?? 0, 900, 1e-12, "the everyone-shared income stays in the Shared bucket");
  near(m.get("asha") ?? 0, -100, 1e-12, "each member carries -300/3");
  near(m.get("meera") ?? 0, -100, 1e-12, "…Meera too");
  near(m.get("ravi") ?? 0, -100, 1e-12, "…and Ravi");
  near(sumAccountBalances(new Map([["A", m]])).get("A") ?? 0, 600, 1e-12, "the parts still sum to the account balance (900 − 300)");
}

section("[transactions] paid in another currency: balances use the charge, the filter the paid currency");
{
  const accounts: Account[] = [{ id: "card", name: "Card", type: "creditcard", currency: "USD", personId: "ravi" }];
  // AED 150 at a merchant, charged US$41 on the card.
  const dinner: Transaction = {
    id: "x", date: "2026-03-01", type: "expense", accountId: "card", personId: "ravi",
    amount: 41, currency: "USD", originalAmount: 150, originalCurrency: "AED", updatedAt: "",
  };
  near(accountBalancesByPerson(accounts, [dinner]).get("card")!.get("ravi") ?? 0, -41, 1e-12, "the card moves by the US$ charge, never by 150");
  eq(paidCurrency(dinner), "AED", "paid currency is the merchant's");
  const only = (...values: string[]): Choice => ({ except: false, values });
  eq(filterTransactions([dinner], { currencies: only("AED") }).length, 1, "the currency filter matches the paid currency");
  eq(filterTransactions([dinner], { currencies: only("USD") }).length, 0, "…not the card's");
  near(flowSummary([dinner], "USD", () => ({ base: "USD", rates: { USD: 1, AED: 3.6725 } })).expense, 41, 1e-12, "totals count what was charged");
}

section("[helpers] split owners are named, and a split member counts as referenced");
{
  const state = {
    people: [{ id: "asha", name: "Asha" }, { id: "ravi", name: "Ravi" }, { id: "meera", name: "Meera" }],
    accounts: [],
    holdings: [],
    categories: [],
    recurring: [],
    transactions: [
      { id: "t", date: "2026-01-01", type: "expense", accountId: "A", personId: "shared", sharedWith: ["ravi", "meera"], amount: 1, currency: "USD", updatedAt: "" },
    ],
  } as unknown as PortfolioState;
  eq(txnOwnerLabel(state, { personId: "shared", sharedWith: ["ravi", "asha"] }), "Asha & Ravi", "two members: sorted, joined with &");
  eq(txnOwnerLabel(state, { personId: "shared", sharedWith: ["ravi", "meera", "asha"] }), "Asha, Meera & Ravi", "three members");
  eq(txnOwnerLabel(state, { personId: "shared" }), "Shared", "shared by everyone keeps its label");
  eq(txnOwnerLabel(state, { personId: "ravi" }), "Ravi", "a single owner");
  const meera = referenceSummary(state, "person", "meera");
  eq(meera.total, 1, "the delete dialog counts Meera's split membership (it used to say deleting was safe)");
  ok(meera.summary.includes("shared transaction"), `…and names it (${meera.summary})`);
  eq(referenceSummary(state, "person", "asha").total, 0, "someone in no split is unreferenced");
}

section("[helpers] an account a holding's cash is linked to counts as used");
{
  const state = {
    people: [], accounts: [], categories: [], transactions: [], recurring: [],
    holdings: [
      { id: "h1", name: "Fund", personId: "p1", accountId: "BROKER", cashAccountId: "BANK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" },
      { id: "h2", name: "FD", personId: "p1", accountId: "BANK", cashAccountId: "BANK", assetClass: "debt", currency: "INR", incomeMode: "accumulating" },
    ],
  } as unknown as PortfolioState;
  const bank = referenceSummary(state, "account", "BANK");
  eq(`${bank.total}|${bank.summary}`, "2|1 holding, 1 holding whose cash is linked to it", "filed under it once, linked to it once (the FD isn't counted twice)");
  eq(referenceSummary(state, "account", "BROKER").total, 1, "the broker holds one");
}

section("[fx-entry] paid in another currency: rate and charge, either one fixed by the user");
{
  const live = 1 / 3.6725; // USD per AED (the peg)
  const e = (over: Partial<FxEntryInput>) => fxEntry({ amount: "150", rateOverride: null, chargedOverride: null, liveRate: live, ...over });

  let r = e({});
  eq(r.shownCharge, "40.84", "no overrides: 150 AED at the live rate = 40.844… → 40.84");
  eq(r.shownRate, "0.27229408", "…and the rate shows the live one, to 8 significant digits (1/3.6725 = 0.2722940776…)");
  eq(r.charged, 40.84, "the SAVED charge is the shown one, not the 150 paid");
  eq(r.warning, null, "the live rate never warns about itself");

  r = e({ rateOverride: "0.25" });
  eq(`${r.shownCharge}|${r.shownRate}|${r.charged}`, "37.5|0.25|37.5", "a typed rate drives the charge (150 × 0.25)");
  r = e({ rateOverride: "0." });
  eq(`${r.shownCharge}|${r.shownRate}|${r.charged}`, "|0.|null", "a half-typed rate is kept exactly as typed, with no charge yet");
  r = e({ rateOverride: "0.25", amount: "" });
  eq(`${r.shownCharge}|${r.charged}`, "|null", "a rate with no amount yet gives no charge");

  r = e({ chargedOverride: "41.20" });
  eq(`${r.shownCharge}|${r.shownRate}|${r.charged}`, "41.20|0.27466667|41.2", "a typed charge is kept, and the rate follows (41.20 / 150 = 0.274666…)");
  r = e({ chargedOverride: "" });
  eq(`${r.shownRate}|${r.charged}`, "|null", "a cleared charge shows no rate (not the live one) and can't be saved");
  eq(e({ chargedOverride: "-5" }).charged, null, "a negative charge can't be saved");
  eq(e({ chargedOverride: "0" }).charged, null, "nor a zero one");

  r = fxEntry({ amount: "100000", rateOverride: null, chargedOverride: null, liveRate: 0.0107589 });
  eq(`${r.shownCharge}|${r.shownRate}`, "1075.89|0.0107589", "a weak currency's rate keeps its digits, so rate × amount = the charge shown");
  eq(formatRate(0.000961223), "0.000961223", "a tiny rate keeps its significant digits, not a fixed count of decimals");

  eq(e({ rateOverride: "3.6725" }).warning, "inverted", "AED-per-USD typed where USD-per-AED is asked: flagged as the other way round");
  eq(e({ rateOverride: "0.30" }).warning, null, "a bank rate ~10% off the live one is normal: no warning");
  eq(e({ rateOverride: "0.5" }).warning, "far", "nearly double the live rate: flagged as far off");
  eq(e({ chargedOverride: "550.88" }).warning, "inverted", "a charge implying the inverted rate is caught too");
  eq(fxEntry({ amount: "150", rateOverride: "3.6725", chargedOverride: null, liveRate: null }).warning, null, "no live rate: nothing to compare against");

  // Typing and rounding.
  r = e({ rateOverride: "0.2700" });
  eq(`${r.shownRate}|${r.shownCharge}`, "0.2700|40.5", "a typed rate is shown exactly as typed (no '0.27' rewrite mid-typing)");
  eq(e({ rateOverride: "0.27238" }).shownCharge, "40.86", "150 × 0.27238 = 40.857 rounds UP to 40.86");
  eq(formatRate(83.12345678), "83.123457", "a strong rate keeps its decimals too (5000 × 83.123457 ≈ the 415617.28 charge)");

  // Warning thresholds around live L = 0.27229408: far above 1.25·L = 0.340368, or below 0.8·L = 0.217835
  // (the reciprocal of +25%, so -20%).
  eq(e({ rateOverride: "0.3403" }).warning, null, "0.3403 is just inside +25%");
  eq(e({ rateOverride: "0.3404" }).warning, "far", "0.3404 is just outside +25%");
  eq(e({ rateOverride: "0.2179" }).warning, null, "0.2179 is just inside the lower bound (0.8·L)");
  eq(e({ rateOverride: "0.2178" }).warning, "far", "0.2178 is just outside it");
  eq(e({ chargedOverride: "4.08" }).warning, "far", "a charge typed ten times too small (4.08 for 40.84) is far off");
  // Inverted: within 5% of 1/L = 3.6725, i.e. 3.4889 to 3.8561.
  eq(e({ rateOverride: "3.55" }).warning, "inverted", "3.55 is within 5% of the inverse");
  eq(e({ rateOverride: "3.80" }).warning, "inverted", "3.80 too");
  eq(e({ rateOverride: "3.45" }).warning, "far", "3.45 is outside the 5% band: just far off");
  eq(e({ rateOverride: "3.90" }).warning, "far", "3.90 likewise");
  eq(e({ rateOverride: "3.490" }).warning, "inverted", "3.490 is just inside the 5% band (3.488875)");
  eq(e({ rateOverride: "3.487" }).warning, "far", "3.487 is just outside it");
  eq(e({ rateOverride: "3.855" }).warning, "inverted", "3.855 is just inside the top of the band (3.856125)");
  eq(e({ rateOverride: "3.857" }).warning, "far", "3.857 is just outside it");
  eq(e({ chargedOverride: "1e999" }).charged, null, "an infinite charge can't be saved");
  // A pair trading near 1:1, where the inverse is within 25% of the real rate.
  const eur = (rate: string) => fxEntry({ amount: "100", rateOverride: rate, chargedOverride: null, liveRate: 1.08 }).warning;
  eq(eur("0.9259"), "inverted", "EUR→USD at 1.08: typing 0.9259 (EUR per USD) is caught although only 14% off");
  eq(eur("1.10"), null, "a normal bank rate for EUR→USD doesn't warn");
  eq(fxEntry({ amount: "100", rateOverride: "1", chargedOverride: null, liveRate: 1 }).warning, null, "a 1:1 peg: the inverse IS the rate, never 'inverted'");
  const near = (live: number, rate: string) => fxEntry({ amount: "100", rateOverride: rate, chargedOverride: null, liveRate: live }).warning;
  eq(near(1, "1.03"), null, "a 1:1 peg with a 3% bank markup is a spread, not an inverted rate");
  eq(near(1, "0.97"), null, "…nor 3% under");
  eq(near(1 / 1.06, "1.06"), "inverted", "the exact inverse 12% off the live rate (live 1/1.06) is caught");
  eq(near(1 / 1.04, "1.04"), null, "but at 8% off (live 1/1.04) the inverse can't be told from a bank spread, so it isn't flagged (the documented limit near parity)");

  const foreign = postedAmounts(150, "AED", "USD", 40.84)!;
  eq(`${foreign.amount} ${foreign.currency} | ${foreign.originalAmount} ${foreign.originalCurrency}`, "40.84 USD | 150 AED", "saved: the charge moves the account, the merchant's figure rides along");
  const plain = postedAmounts(150, "USD", "USD", null)!;
  eq(`${plain.amount} ${plain.currency} | ${plain.originalAmount} ${plain.originalCurrency}`, "150 USD | undefined undefined", "same currency: no original fields at all");
  eq(postedAmounts(150, "AED", "USD", null), null, "a foreign payment with no charge can't be saved");
}

section("[helpers] filter choices: holding accounts, people, and account labels");
{
  ok(canHoldHoldings({ type: "brokerage" }) && canHoldHoldings({ type: "bank" }), "a broker or bank account can hold investments");
  ok(!canHoldHoldings({ type: "creditcard" }) && !canHoldHoldings({ type: "liability" }), "a card or a loan can't");
  const state = {
    people: [{ id: "ravi", name: "Ravi" }, { id: "asha", name: "Asha" }, { id: "old", name: "Old", archived: true }],
    accounts: [
      { id: "i1", name: "IBKR", type: "brokerage", currency: "USD", personId: "ravi" },
      { id: "i2", name: "IBKR", type: "brokerage", currency: "USD", personId: "asha" },
      { id: "h", name: "HDFC", type: "bank", currency: "INR", personId: "asha", archived: true },
      { id: "s1", name: "Savings", type: "bank", currency: "INR", personId: "ravi" },
      { id: "s2", name: "Savings", type: "bank", currency: "USD", personId: "ravi" },
    ],
  } as unknown as PortfolioState;
  const people = peopleChoices(state);
  eq(people[0]?.label, "Shared (everyone)", "Shared is spelled out as everyone");
  ok(!people.some((p) => p.value === "old"), "archived people are hidden by default");
  ok(peopleChoices(state, undefined, true).some((p) => p.value === "old"), "…and listed when asked (filters)");
  const acc = accountFilterChoices(state);
  eq(acc.map((a) => a.value).join(","), "h,i1,i2,s1,s2", "sorted by name, archived accounts included");
  ok(acc[0]!.label.endsWith("(archived)"), "an archived account is labelled");
  eq(acc[0]!.short, "HDFC", "a unique name is short on its own");
  eq(acc.filter((a) => a.short.startsWith("IBKR")).map((a) => a.short).sort().join(" | "), "IBKR · Asha | IBKR · Ravi", "same-named accounts carry their owner even in the summary");
  eq(acc.filter((a) => a.short.startsWith("Savings")).map((a) => a.short).sort().join(" | "), "Savings · Ravi · INR | Savings · Ravi · USD", "same name AND owner: the currency tells them apart");
}

section("[ledger] ledgerFilter: what the toolbar applies to rows AND totals");
{
  const ctx: LedgerContext = {
    currencies: ["INR", "AED"],
    people: ["asha", "ravi"],
    accounts: ["hdfc", "icici"],
    categories: ["food", "dining", "rent", "deposit"],
  };
  const sel = (over: Partial<LedgerSelection> = {}): LedgerSelection => ({
    filter: {}, year: "", month: "", rangeFrom: "", rangeTo: "", ...over,
  });
  const f = (over: Partial<LedgerSelection> = {}, c: Partial<LedgerContext> = {}): TxnFilter => ledgerFilter(sel(over), { ...ctx, ...c });
  const only = (...values: string[]): Choice => ({ except: false, values });

  // Period.
  let r = f({ year: "2026", month: "03" });
  eq(`${r.from}|${r.to}|${r.month}`, "2026-01-01|2026-12-31|03", "a year becomes inclusive bounds, and the month composes");
  r = f({ year: LEDGER_CUSTOM, month: "03", rangeFrom: "2026-02-01", rangeTo: "2026-05-31" });
  eq(`${r.from}|${r.to}|${r.month}`, "2026-02-01|2026-05-31|undefined", "a custom range uses its own bounds and ignores the month");
  r = f({ year: LEDGER_CUSTOM, rangeFrom: "2026-02-01" });
  eq(`${r.from}|${r.to}`, "2026-02-01|undefined", "an empty side of a custom range is open");
  r = f({ year: LEDGER_CUSTOM, filter: { from: "1999-01-01", month: "07" } });
  eq(`${r.from}|${r.month}`, "undefined|undefined", "stale bounds or month inside the raw filter never leak through");
  eq(f({ month: "03" }).from, undefined, "all years + a month: no bounds");
  r = f({ filter: { from: "1999-01-01", to: "1999-12-31" } });
  eq(`${r.from}|${r.to}`, "undefined|undefined", "stale bounds in the raw filter are stripped outside custom mode too");

  // People.
  eq(f({ filter: { holders: only("asha") } }).holders?.values.join(","), "asha", "a live holder is kept");
  eq(f({ filter: { owners: only("gone") } }).owners, undefined, "a deleted owner collapses the pick");
  eq(f({ filter: { holders: only("shared") } }).holders?.values.join(","), "shared", "Shared always resolves");
  eq(f({ filter: { holders: only("asha") } }, { accounts: [] }).holders, undefined, "no accounts: the holder filter is hidden, so its pick is dropped");
  eq(f({ filter: { accounts: only("hdfc") } }, { accounts: [] }).accounts, undefined, "…and the account filter too");
  eq(f({ filter: { accounts: only("hdfc", "icici") } }).accounts, undefined, "picking every account is no filter");
  eq(f({ filter: { accounts: only() } }, { accounts: [] }).accounts, undefined, "an explicit None behind a hidden account filter is dropped too");
  eq(f({ filter: { holders: only() } }, { accounts: [] }).holders, undefined, "…and behind a hidden holder filter");
  eq(f({ filter: { currencies: only() } }, { currencies: ["INR"] }).currencies, undefined, "…and behind a hidden currency filter");
  eq(f({ filter: { currencies: only() } }).currencies?.values.length, 0, "while a visible None stays (the empty view is explained by its 'None' summary)");
  eq(f({ filter: { text: "uber" } }).text, "uber", "the notes search passes through");
  eq(f({ filter: { types: only("expense", "income", "transfer", "correction") } }).types, undefined, "all four types is no type filter");
  eq(
    f({ filter: { types: only("expense", "income", "transfer") } }).types?.values.join(","),
    "expense,income,transfer",
    "the three other than balance corrections (B28) leave corrections out",
  );
  eq(f({ filter: { types: only("expense") } }).types?.values.join(","), "expense", "one type is kept");

  // Currency.
  eq(f({ filter: { currencies: only("AED") } }).currencies?.values.join(","), "AED", "a present currency is kept");
  eq(f({ filter: { currencies: only("USD") } }).currencies, undefined, "a currency no longer present collapses the pick");
  eq(f({ filter: { currencies: only("INR") } }, { currencies: ["INR"] }).currencies, undefined, "one currency left: its filter hides, so the pick is dropped");

  // Category.
  eq(f({ filter: { categories: only("food", "dining") } }).categories?.values.join(","), "food,dining", "category picks pass through");
  eq(f({ filter: { categories: { except: true, values: [NO_CATEGORY] } } }).categories?.values.join(","), NO_CATEGORY, "'No category' is always a valid value");

  // The count behind the Filters button reads the EFFECTIVE filter.
  eq(
    secondaryFilterCount(f({ filter: { categories: only("rent"), owners: only("ravi"), holders: only("asha"), accounts: only("hdfc"), currencies: only("AED") } })),
    5,
    "all five secondary filters count",
  );
  eq(
    secondaryFilterCount(f({ filter: { owners: only("gone"), currencies: only("USD"), types: only("expense"), text: "x" } })),
    0,
    "collapsed picks don't count, nor do the main-row types and search",
  );
  eq(secondaryFilterCount(f({ year: "2026", month: "01" })), 0, "the period is not a secondary filter");
}

section("[investments] holding filter: multi-picks, 'No account', hidden controls dropped");
{
  const accounts = [
    { id: "zerodha", personId: "asha" },
    { id: "ibkr", personId: "ravi" },
  ];
  const h = (id: string, personId: string, accountId: string | undefined, assetClass: Holding["assetClass"], currency = "INR"): Holding => ({
    id, name: id, personId, accountId, assetClass, currency, incomeMode: "accumulating",
  });
  const holdings = [
    h("nifty", "ravi", "zerodha", "equity"),
    h("ppf", "asha", "zerodha", "debt"),
    h("voo", "ravi", "ibkr", "equity", "USD"),
    h("gold", "shared", undefined, "gold"),
  ];
  const ctx = { classes: ["equity", "debt", "gold"], accounts: ["zerodha", "ibkr"], people: ["asha", "ravi"], currencies: ["INR", "USD"] };
  const ids = (raw: HoldingFilter, c = ctx): string => {
    const match = compileHoldingFilter(effectiveHoldingFilter(raw, c), accounts);
    return holdings.filter(match).map((x) => x.id).join(",");
  };
  const only = (...values: string[]): Choice => ({ except: false, values });
  eq(ids({ holders: only("asha") }), "nifty,ppf", "held in Asha's name, whoever owns it");
  eq(ids({ holders: { except: true, values: ["asha"] } }), "voo,gold", "all holders except Asha keeps the holding in no account");
  eq(ids({ holders: { except: true, values: ["asha", NO_ACCOUNT] } }), "voo", "…unless 'No account' is left out too");
  eq(ids({ accounts: only(NO_ACCOUNT) }), "gold", "'No account' as an account pick");
  eq(ids({ types: only("equity", "gold") }), "nifty,voo,gold", "several asset types");
  eq(ids({ owners: only("ravi"), holders: only("asha") }), "nifty", "owner and holder compose");
  eq(ids({ currencies: only("USD") }), "voo", "currency pick");
  eq(ids({ owners: only("ravi") }, { ...ctx, people: ["ravi"] }), "nifty,ppf,voo,gold", "one person: the owner filter is hidden, so its pick is dropped");
  eq(ids({ currencies: only("USD") }, { ...ctx, currencies: ["INR"] }), "nifty,ppf,voo,gold", "one currency: its filter is hidden too");
  eq(holdingSecondaryCount(effectiveHoldingFilter({ types: only("equity"), owners: only("ravi") }, ctx)), 1, "types live in the main row and aren't counted");
  eq(
    holdingSecondaryCount(effectiveHoldingFilter({ accounts: only("ibkr"), owners: only("ravi"), holders: only("asha"), currencies: only("INR") }, ctx)),
    4,
    "account, owner, holder and currency all count",
  );
  eq(ids({ holders: only("asha") }, { ...ctx, people: ["asha"] }), "nifty,ppf,voo,gold", "one person: the holder filter is hidden, so its pick is dropped");
  eq(ids({ holders: only("asha") }, { ...ctx, accounts: [] }), "nifty,ppf,voo,gold", "no accounts: the holder filter is hidden too");
  eq(ids({ accounts: only() }, { ...ctx, accounts: [] }), "nifty,ppf,voo,gold", "an explicit None behind a hidden account filter is dropped");
  eq(ids({ currencies: only() }, { ...ctx, currencies: ["INR"] }), "nifty,ppf,voo,gold", "…and behind a hidden currency filter");
}

section("[networth] cross-currency transfer credits the explicit transferToAmount (bypasses FX)");
{
  const accounts: Account[] = [
    { id: "usd", name: "USD", type: "bank", currency: "USD", personId: "p1" },
    { id: "thb", name: "THB", type: "bank", currency: "THB", personId: "p1" },
  ];
  // 100 USD out of the USD account; exactly 3450 THB credited to the THB account.
  const txns: Transaction[] = [
    { id: "t1", date: "2026-01-01", type: "transfer", accountId: "usd", transferToAccountId: "thb", personId: "p1", amount: 100, currency: "USD", transferToAmount: 3450, updatedAt: "" },
  ];
  // No FX table passed — the explicit target amount must still credit verbatim.
  const bal = sumAccountBalances(accountBalancesByPerson(accounts, txns));
  eq(bal.get("usd") ?? 0, -100, "source debited 100 in its own (USD) currency");
  eq(bal.get("thb") ?? 0, 3450, "dest credited the explicit 3450 THB, not an FX conversion");
  // Same-currency transfer (no transferToAmount) still credits the raw amount.
  const same: Transaction[] = [
    { id: "t2", date: "2026-01-01", type: "transfer", accountId: "usd", transferToAccountId: "thb", personId: "p1", amount: 50, currency: "USD", updatedAt: "" },
  ];
  const acc2: Account[] = [accounts[0]!, { ...accounts[1]!, currency: "USD" }];
  const bal2 = sumAccountBalances(accountBalancesByPerson(acc2, same));
  eq(bal2.get("thb") ?? 0, 50, "same-currency transfer credits the source amount as before");
}

section("[helpers] account & person dropdowns sort alphabetically (Shared sentinel first)");
{
  const state = {
    accounts: [
      { id: "z", name: "Zeta", type: "bank", currency: "USD", personId: "p1" },
      { id: "a", name: "Alpha", type: "bank", currency: "USD", personId: "p1" },
    ],
    people: [
      { id: "p2", name: "Bob" },
      { id: "p1", name: "Ann" },
    ],
  } as unknown as PortfolioState;
  eq(accountOptions(state).map((o) => o.label.split(" ")[0]).join(","), "Alpha,Zeta", "accounts sorted A→Z by name");
  const p = personOptions(state).map((o) => o.label);
  eq(p[0], "Shared", "Shared sentinel stays first");
  eq(p.slice(1).join(","), "Ann,Bob", "people sorted A→Z after Shared");
}

section("[addTenureIso] deposit tenure → maturity date");
{
  eq(addTenureIso("2025-01-15", 12, "months"), "2026-01-15", "12 months");
  eq(addTenureIso("2025-01-15", 1, "years"), "2026-01-15", "1 year == 12 months");
  eq(addTenureIso("2025-01-15", 444, "days"), "2026-04-04", "444 days");
  eq(addTenureIso("2025-01-31", 1, "months"), "2025-02-28", "31 Jan + 1 month clamps to 28 Feb (no rollover to March)");
  eq(addTenureIso("2024-02-29", 1, "years"), "2025-02-28", "leap day + 1 year clamps to 28 Feb");
  eq(addTenureIso("2025-11-30", 3, "months"), "2026-02-28", "crosses the year boundary");
  eq(addTenureIso("2025-01-15", 0, "months"), null, "zero tenure → null");
  eq(addTenureIso("2025-01-15", 1.5, "years"), null, "fractional tenure → null");
  eq(addTenureIso("", 12, "months"), null, "no start date → null");
  // Beyond a 4-digit year toISOString emits "+012025-…" or throws; return null instead.
  eq(addTenureIso("2025-01-15", 10000, "years"), null, "10000 years → null (not '+012025-01')");
  eq(addTenureIso("2025-01-15", 999999, "years"), null, "huge years → null, no RangeError");
  eq(addTenureIso("2025-01-15", 999999999, "days"), null, "huge days → null, no RangeError");
  eq(addTenureIso("2025-01-15", 7974, "years"), "9999-01-15", "year 9999 still allowed");
  eq(addTenureIso("9999-12-30", 1, "days"), "9999-12-31", "last representable day");
  eq(addTenureIso("9999-12-31", 1, "days"), null, "day into year 10000 → null (not '+010000-…')");
  eq(addTenureIso("9999-11-15", 1, "months"), "9999-12-15", "a term ending in the last month that can be stored");
  eq(addTenureIso("9999-12-15", 1, "months"), null, "month into year 10000 → null");
  eq(addTenureIso("2025-01-15", 3_000_000, "days"), null, "finite but 5-digit-year days → null");
}

section("[validateFdInput] blocks FDs that would show no value or never be tracked");
{
  const ok0 = { isNew: true, principal: 100000, startDate: "2025-01-15", ratePct: 7.1, tenure: "", maturityDate: "2026-01-15", today: "2026-09-26" };
  eq(Object.keys(validateFdInput(ok0)).length, 0, "complete new FD → no errors");
  ok(validateFdInput({ ...ok0, principal: null }).principal !== undefined, "missing principal → error");
  ok(validateFdInput({ ...ok0, principal: 0 }).principal !== undefined, "zero principal → error");
  ok(validateFdInput({ ...ok0, startDate: "" }).startDate !== undefined, "missing deposit date → error (was silently 'today')");
  ok(validateFdInput({ ...ok0, startDate: "2026-10-01" }).startDate !== undefined, "future deposit date → error");
  ok(validateFdInput({ ...ok0, ratePct: null }).ratePct !== undefined, "missing rate → error");
  ok(validateFdInput({ ...ok0, ratePct: 710 }).ratePct !== undefined, "absurd rate → error");
  ok(validateFdInput({ ...ok0, ratePct: 0 }).ratePct !== undefined, "zero rate → error");
  ok(validateFdInput({ ...ok0, ratePct: -2 }).ratePct !== undefined, "negative rate → error");
  eq(validateFdInput({ ...ok0, ratePct: 100 }).ratePct, undefined, "100% is the upper bound, still accepted");
  eq(validateFdInput({ ...ok0, startDate: "2026-09-26", maturityDate: "2027-09-26" }).startDate, undefined, "deposit dated today is fine");
  ok(validateFdInput({ ...ok0, startDate: "2025-02-30" }).startDate !== undefined, "impossible deposit date → error");
  ok(validateFdInput({ ...ok0, maturityDate: "2026-02-30" }).maturityDate !== undefined, "impossible maturity date → error");
  // An impossible deposit date must not be used to judge the maturity (it's already flagged).
  eq(validateFdInput({ ...ok0, startDate: "2027-02-30", maturityDate: "2026-01-15" }).maturityDate, undefined, "invalid start not compared");
  ok(validateFdInput({ ...ok0, tenure: "1.5" }).tenure !== undefined, "fractional tenure → tenure error");
  ok(validateFdInput({ ...ok0, tenure: "0" }).tenure !== undefined, "zero tenure → tenure error");
  ok(validateFdInput({ ...ok0, tenure: "999999", maturityDate: "" }).tenure !== undefined, "tenure that yields no date → tenure error");
  eq(validateFdInput({ ...ok0, tenure: "12" }).tenure, undefined, "valid tenure with its maturity → ok");
  // Tenure typed before the deposit date: point at the missing date, not a bogus overflow.
  const noStart = validateFdInput({ ...ok0, startDate: "", tenure: "12", maturityDate: "" });
  eq(noStart.tenure, undefined, "no deposit date yet → no tenure overflow error");
  ok(/deposit date/.test(noStart.maturityDate ?? ""), "maturity error asks for the deposit date");
  ok(/tenure or maturity/.test(validateFdInput({ ...ok0, maturityDate: "" }).maturityDate ?? ""), "no tenure → asks for a tenure or maturity");
  ok(validateFdInput({ ...ok0, maturityDate: "" }).maturityDate !== undefined, "new FD needs a maturity date");
  ok(validateFdInput({ ...ok0, maturityDate: "2025-01-15" }).maturityDate !== undefined, "maturity on the deposit date → error");
  ok(validateFdInput({ ...ok0, maturityDate: "2024-12-01" }).maturityDate !== undefined, "maturity before deposit → error");
  // Editing: principal/date are managed in the transaction history, maturity optional.
  const edit = { isNew: false, principal: null, startDate: "2025-01-15", ratePct: 7.1, tenure: "", maturityDate: "", today: "2026-09-26" };
  eq(Object.keys(validateFdInput(edit)).length, 0, "edit without maturity is allowed");
  ok(validateFdInput({ ...edit, maturityDate: "2024-01-01" }).maturityDate !== undefined, "edit still checks maturity > deposit");
  eq(Object.keys(validateFdInput({ ...edit, startDate: "", maturityDate: "2027-01-01" })).length, 0, "edit with no recorded deposit: nothing to compare");
  // Legacy data the old form could produce must not block a rename...
  const legacy = { ...edit, startDate: "2026-06-01", maturityDate: "2026-05-01", ratePct: 120, stored: { ratePct: 120, maturityDate: "2026-05-01" } };
  eq(Object.keys(validateFdInput(legacy)).length, 0, "untouched legacy maturity/rate → rename allowed");
  // ...but changing those fields is still checked.
  ok(validateFdInput({ ...legacy, maturityDate: "2026-05-02" }).maturityDate !== undefined, "edited maturity still order-checked");
  ok(validateFdInput({ ...legacy, ratePct: 130 }).ratePct !== undefined, "edited rate still range-checked");
  ok(validateFdInput({ ...legacy, ratePct: 0 }).ratePct !== undefined, "rate 0 is never OK, stored or not");
}

section("[fdMaturityWatch] Dashboard list of matured / maturing FDs");
{
  const mk = (id: string, name: string, maturityDate?: string, extra: Partial<Holding> = {}): Holding => ({
    id, name, personId: "shared", assetClass: "debt", currency: "INR", incomeMode: "accumulating",
    fd: { ratePct: 7, compounding: "quarterly", maturityDate }, ...extra,
  });
  const today = "2026-09-26";
  const holdings: Holding[] = [
    mk("far", "Far", "2027-06-01"),
    mk("soon", "Soon", "2026-10-06"),
    mk("edge", "Edge", "2026-10-26"), // exactly 30 days → included
    mk("over", "Overdue", "2026-08-01"),
    mk("today", "Today", "2026-09-26"),
    mk("none", "No maturity"),
    mk("bad", "Bad date", "2026-13-40"),
    mk("settled", "Settled", "2026-09-01", { archived: true }),
    { id: "eq", name: "Stock", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" },
  ];
  const w = fdMaturityWatch(holdings, () => [], today, 30);
  eq(w.due.map((d) => d.holding.id).join(","), "over,today,soon,edge", "overdue first, then soonest; far/settled/non-FD excluded");
  eq(w.due[0].info.daysUntil, -56, "overdue carries negative days");
  eq(w.missingMaturity.map((h) => h.id).join(","), "bad,none", "no/invalid maturity flagged (sorted by name)");
  // A sold-out FD (units netted to 0 after a sell) is inactive → not listed.
  const soldEvents: HoldingEvent[] = [
    { id: "b", holdingId: "soon", date: "2025-01-01", type: "buy", units: 1, price: 100 },
    { id: "s", holdingId: "soon", date: "2026-01-01", type: "sell", units: 1, price: 105 },
  ];
  const w2 = fdMaturityWatch(holdings, (id) => (id === "soon" ? soldEvents : []), today, 30);
  ok(!w2.due.some((d) => d.holding.id === "soon"), "closed FD excluded");
  // Same maturity → alphabetical, so the list order is stable.
  const tie = fdMaturityWatch([mk("b", "Beta", "2026-10-01"), mk("a", "Alpha", "2026-10-01")], () => [], today, 30);
  eq(tie.due.map((d) => d.holding.name).join(","), "Alpha,Beta", "same-day maturities sorted by name");
  // A closed FD with no maturity isn't nagged about either.
  const w3 = fdMaturityWatch([mk("n", "No mat")], () => soldEvents, today, 30);
  eq(w3.missingMaturity.length, 0, "closed FD without maturity not flagged");
}

section("[fdMaturityWatch] a bond or bill with a maturity date of its own");
{
  const bond = (id: string, name: string, maturityDate?: string, extra: Partial<Holding> = {}): Holding => ({
    id, name, personId: "shared", assetClass: "debt", currency: "USD", incomeMode: "accumulating", maturityDate, ...extra,
  });
  const today = "2026-12-21";
  const holdings: Holding[] = [
    bond("tbill", "T-bill Jan", "2027-01-19"), // 29 days → due
    bond("edge", "Note edge", "2027-01-20"), // exactly 30 days → due
    bond("far", "Bond 2033", "2033-08-14"), // not yet
    bond("past", "Bill matured", "2026-12-01"), // 20 days ago → due, first
    bond("nodate", "Bond, no date"), // a date is optional outside deposits: not nagged
    bond("gold", "Gold bond", "2027-01-05", { assetClass: "gold" }), // 15 days → due
    bond("eq", "Stock with a stray date", "2027-01-05", { assetClass: "equity" }), // class takes no date
    bond("arch", "Archived bill", "2027-01-05", { archived: true }),
    // A deposit reads its own terms, never the top-level date.
    bond("fd", "Deposit", "2027-01-05", { fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2027-06-01" } }),
  ];
  const sold: HoldingEvent[] = [
    { id: "b", holdingId: "sold", date: "2026-07-01", type: "buy", units: 10, price: 98 },
    { id: "s", holdingId: "sold", date: "2026-12-20", type: "sell", units: 10, price: 100 },
  ];
  holdings.push(bond("sold", "Bill paid out", "2026-12-20"));
  const scanned: string[] = [];
  const w = fdMaturityWatch(holdings, (id) => (scanned.push(id), id === "sold" ? sold : []), today, 30);
  eq(w.due.map((d) => d.holding.id).join(","), "past,gold,tbill,edge", "matured first, then soonest; far, no date, equity, archived, FD and paid out left out");
  eq(w.due[0].info.daysUntil, -20, "matured 20 days ago");
  eq(w.due.find((d) => d.holding.id === "tbill")?.info.daysUntil, 29, "the bill is 29 days off");
  eq(w.missingMaturity.length, 0, "a bond without a date isn't flagged as missing one");
  eq(scanned.sort().join(","), "edge,gold,past,sold,tbill", "events read only for the holdings that are due");
  // Selling part of it before its maturity date leaves it listed.
  const half: HoldingEvent[] = [sold[0], { ...sold[1], units: 4, date: "2026-12-10" }];
  const w2 = fdMaturityWatch([bond("sold", "Bill paid out", "2026-12-20")], () => half, today, 30);
  eq(w2.due.length, 1, "part sold before maturity: still listed");
  // A bond tracked by amount only never sells out: the sale on its maturity date is the payout.
  const amountOnly: HoldingEvent[] = [
    { id: "o", holdingId: "a", date: "2026-01-01", type: "opening", amount: 1000 },
    { id: "s", holdingId: "a", date: "2026-12-20", type: "sell", amount: 1000 },
  ];
  eq(fdMaturityWatch([bond("a", "Amount bond", "2026-12-20")], () => amountOnly, today, 30).due.length, 0, "an amount-only bond with its payout recorded on the maturity date: gone");
  // A part sold before the maturity date isn't the payout: it stays listed.
  const early: HoldingEvent[] = [amountOnly[0], { ...amountOnly[1], date: "2026-12-19", amount: 400 }];
  eq(fdMaturityWatch([bond("a", "Amount bond", "2026-12-20")], () => early, today, 30).due.length, 1, "a sale the day before maturity: still listed");
  // All of a unit bond sold before its maturity date: sold out, gone.
  const soldEarly: HoldingEvent[] = [sold[0], { ...sold[1], date: "2026-11-01" }];
  eq(fdMaturityWatch([bond("sold", "Bill paid out", "2026-12-20")], () => soldEarly, today, 30).due.length, 0, "all of it sold before maturity: gone");
  eq(maturityOpen(bond("a", "Amount bond", "2026-12-20"), amountOnly), false, "the card's line goes with the payout too");
  eq(maturityOpen(bond("a", "Amount bond", "2026-12-20"), early), true, "and stays before it");
  // Only a sale is a payout: a last coupon recorded as a dividend on the maturity date, or a
  // valuation after it, leaves the reminder up.
  const coupon: HoldingEvent[] = [
    amountOnly[0],
    { id: "d", holdingId: "a", date: "2026-12-20", type: "dividend", amount: 35 },
    { id: "v", holdingId: "a", date: "2026-12-21", type: "valuation", amount: 1000 },
  ];
  eq(fdMaturityWatch([bond("a", "Amount bond", "2026-12-20")], () => coupon, today, 30).due.length, 1, "a coupon on the maturity date and a valuation after it: still listed");
  eq(maturityOpen(bond("a", "Amount bond", "2026-12-20"), coupon), true, "and its card still shows the date");
  // Archived (a settled deposit) shows no maturity line, sale or no sale.
  eq(maturityOpen(bond("f", "Settled", undefined, { archived: true, fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2026-12-20" } }), []), false, "an archived deposit with no sale: no line");
  eq(maturityOpen(bond("t", "Archived bill", "2027-01-19", { archived: true }), []), false, "an archived bill: no line");
  // A deposit is settled, not paid out by a sale: a plain sale after its date doesn't count.
  const fdBond = bond("f", "Deposit", undefined, { fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2026-12-20" } });
  eq(maturityOpen(fdBond, amountOnly), true, "a deposit with an unmarked sale: still open (settling marks it)");

  eq(holdingMaturityDate(bond("x", "x", "2027-01-19")), "2027-01-19", "a bond's own date");
  eq(holdingMaturityDate(bond("x", "x", "2027-01-19", { assetClass: "other" })), "2027-01-19", "other takes one too");
  eq(holdingMaturityDate(bond("x", "x", "2027-01-19", { assetClass: "cash" })), undefined, "cash doesn't");
  eq(holdingMaturityDate(bond("x", "x", "2027-01-19", { fd: { ratePct: 7, compounding: "quarterly" } })), undefined, "a deposit without its own date ignores the stray one");
  eq(fdMaturityInfo(bond("x", "x", "2027-01-19"), today)?.daysUntil, 29, "the card shows the bond's date");
  eq(["equity", "debt", "cash", "crypto", "gold", "realestate", "other"].filter((c) => takesMaturityDate(c as Holding["assetClass"])).join(","), "debt,gold,other", "the classes that take a date");

  // What the holding form offers and saves (offersMaturityDate decides whether the field shows).
  eq(offersMaturityDate("debt", false, false), true, "a bond: offered");
  eq(offersMaturityDate("debt", true, false), false, "a deposit: not offered (its date is in its terms)");
  eq(offersMaturityDate("gold", false, true), false, "a wallet holding: not offered");
  eq(offersMaturityDate("equity", false, false), false, "a stock: not offered");
  eq(maturityDateToSave("debt", false, false, "2027-01-19"), "2027-01-19", "a bond keeps the date typed");
  eq(maturityDateToSave("other", false, false, ""), undefined, "an empty field saves none");
  eq(maturityDateToSave("debt", true, false, "2027-01-19"), undefined, "ticked as a deposit: the bond date goes");
  eq(maturityDateToSave("equity", false, false, "2027-01-19"), undefined, "moved to a class that doesn't mature: it goes");
  eq(maturityDateToSave("gold", false, true, "2027-01-19"), undefined, "a wallet holding never stores one");
}

section("[isFdDueSoon / firstDepositDate] shared FD rules");
{
  const m = (daysUntil: number) => ({ date: "2026-10-01", daysUntil, matured: daysUntil <= 0 });
  eq(isFdDueSoon(m(30), 30), true, "edge of the window is due");
  eq(isFdDueSoon(m(31), 30), false, "one day past the window is not");
  eq(isFdDueSoon(m(-5), 30), true, "matured is due");
  const ev = (id: string, date: string, type: HoldingEvent["type"]): HoldingEvent => ({ id, holdingId: "h", date, type, amount: 1 });
  eq(firstDepositDate([ev("1", "2025-05-01", "buy"), ev("2", "2025-01-10", "opening"), ev("3", "2024-01-01", "valuation")]), "2025-01-10", "earliest opening/buy, valuations ignored");
  eq(firstDepositDate([ev("1", "2024-01-01", "dividend")]), "", "no deposit → empty");
}

section("[fdMaturityStatus] relative maturity wording");
{
  eq(fdMaturityStatus(-3), "Matured 3 days ago", "past");
  eq(fdMaturityStatus(-1), "Matured yesterday", "yesterday");
  eq(fdMaturityStatus(0), "Matures today", "today");
  eq(fdMaturityStatus(1), "Matures tomorrow", "tomorrow");
  eq(fdMaturityStatus(12), "Matures in 12 days", "future");
}

section("[date] whole days between ISO dates, and days added, in UTC");
{
  eq(daysBetweenIso("2024-02-28", "2024-03-01"), 2, "2024 is a leap year: Feb 28 to Mar 1 is 2 days");
  eq(daysBetweenIso("2023-02-28", "2023-03-01"), 1, "2023 isn't: 1 day");
  eq(daysBetweenIso("2026-12-05", "2026-11-30"), -5, "an earlier date gives a negative count");
  eq(daysBetweenIso("2026-03-28", "2026-03-30"), 2, "across a clock change (Europe and the US move in March) it is still 2 whole days");
  eq(daysBetweenIso("2026-12-05T23:59:59.000Z", "2026-12-06"), 1, "only the date part of a timestamp counts");
  eq(addDaysIso("2024-02-28", 1), "2024-02-29", "into a leap day");
  eq(addDaysIso("2026-01-03", -7), "2025-12-27", "back across a year end");
  eq(addDaysIso("2026-12-05T10:00:00Z", 0), "2026-12-05", "a timestamp keeps its date");
  eq(fdMaturityInfo({ id: "f", name: "f", personId: "p", assetClass: "fd", currency: "INR", incomeMode: "accumulating", fd: { maturityDate: "2026-12-10" } as Holding["fd"] }, "2026-12-05T08:00:00.000Z")?.daysUntil, 5,
    "an FD's days to maturity from a timestamp: 5 (the date part is used, not a NaN)");
}

section("[fx-history] live snapshots are sorted once per list");
{
  const list = [
    { id: "b", date: "2026-02-01", base: "USD", rates: { USD: 1 } },
    { id: "a", date: "2026-01-01", base: "USD", rates: { USD: 1 } },
  ];
  const d1 = snapshotDates(list);
  eq(d1.join(), "2026-01-01,2026-02-01", "dates in order");
  ok(snapshotDates(list) === d1 && sortedByDate(list) === sortedByDate(list), "the same list gives the same sorted result, not a second sort");
  eq(sortedByDate(list).map((x) => x.id).join(), "a,b", "the snapshots themselves in date order");
  eq(list.map((x) => x.id).join(), "b,a", "the store's own list is never reordered");
  const changed = [...list, { id: "c", date: "2025-12-01", base: "USD", rates: { USD: 1 } }];
  eq(snapshotDates(changed).join(), "2025-12-01,2026-01-01,2026-02-01", "a new list (the store replaces it on every change) is sorted afresh");
}

section("[returns] a filtered view reuses the flows already built for every holding");
{
  const asOf = "2026-12-05";
  const h = (id: string): Holding => ({ id, name: id, personId: "p", assetClass: "equity", currency: "USD", incomeMode: "accumulating" });
  const hs = [h("a"), h("b"), h("c"), h("d")];
  const evs = new Map<string, HoldingEvent[]>([
    ["a", [ev({ holdingId: "a", type: "buy", date: "2024-01-01", units: 1, price: 100 }), ev({ holdingId: "a", type: "valuation", date: asOf, amount: 150 })]],
    ["b", [ev({ holdingId: "b", type: "valuation", date: "2026-01-01", amount: 50 })]], // no cost: has events, not in the return
    ["c", [ev({ holdingId: "c", type: "buy", date: "2025-06-01", units: 2, price: 10 }), ev({ holdingId: "c", type: "valuation", date: asOf, amount: 30 })]],
    // d: no events at all
  ]);
  const all = holdingNativeFlows(hs, evs, asOf);
  const pick = [hs[0]!, hs[1]!, hs[3]!];
  const sub = subsetNativeFlows(all, pick);
  const direct = holdingNativeFlows(pick, evs, asOf);
  const shape = (n: typeof sub) => JSON.stringify({ ids: n.included.map((x) => x.holding.id), flows: n.included.map((x) => x.flows), total: n.total, withEvents: [...n.withEvents].sort() });
  eq(shape(sub), shape(direct), "the same holdings, flows and counts as building them again for the view");
  eq(sub.total, 2, "two in the view have events (a and b); d has none");
  eq(sub.included.map((x) => x.holding.id).join(), "a", "only a counts in the view's return: b has no cost, c isn't in the view");
  const usd = (): FxTable => ({ base: "USD", rates: { USD: 1 } });
  eq(JSON.stringify(portfolioReturn(pick, evs, "USD", usd, asOf, undefined, sub)), JSON.stringify(portfolioReturn(pick, evs, "USD", usd, asOf)), "and the same return");
}

// ---------------------------------------------------------------------------
section("[sort] the ledger: by date either way, by size in the display currency");
{
  // Base USD. 1 USD = 64 INR and 1 USD = 0.5 EUR, both exact in binary, so the ties below are
  // real ties and not rounding luck. No rate for GBP or JPY.
  const fx: FxTable = { base: "USD", rates: { INR: 64, EUR: 0.5 } };
  const t = (id: string, date: string, type: Transaction["type"], amount: number, currency: string): Transaction => ({
    id,
    date,
    type,
    accountId: "A",
    personId: "p1",
    amount,
    currency,
    updatedAt: "",
  });
  const txns: Transaction[] = [
    t("t-a", "2026-01-05", "expense", 500, "INR"), //   7.8125 USD
    t("t-b", "2026-01-05", "income", 10, "EUR"), //    20 USD: fewer units than t-c, yet larger
    t("t-c", "2026-02-01", "transfer", 640, "INR"), // 10 USD
    t("t-d", "2026-01-20", "expense", 20, "USD"), //   20 USD, the same size as t-b
    t("t-e", "2026-03-01", "expense", 50, "GBP"), //   no rate
    t("t-f", "2025-12-31", "expense", 20, "JPY"), //   no rate
    t("t-g", "2026-01-05", "income", 500, "INR"), //   7.8125 USD, the same day and size as t-a
    t("t-h", "2026-01-01", "expense", -30, "USD"), //  a negative amount ranks by its size, 30 USD
  ];
  const before = txns.map((x) => x.id).join();
  const ids = (order: Parameters<typeof sortTransactions>[1]): string =>
    sortTransactions(txns, order, "USD", fx).map((x) => x.id.slice(2)).join("");
  // Newest first; three on 2026-01-05 go by id, highest first (g, b, a).
  eq(ids("newest"), "ecdgbahf", "newest first, same-day ties on id");
  eq(ids("oldest"), "fhabgdce", "oldest first is newest first exactly reversed");
  // 30 USD: h. 20 USD: d (Jan 20) before b (Jan 5). 7.8125 USD: g before a (same day, id).
  // No rate: e, f last.
  eq(ids("largest"), "hdbcgaef", "largest first, in USD; equal sizes newest first; no rate last");
  eq(ids("smallest"), "gacdbhef", "smallest first; the ones with no rate still come last, newest first");
  eq(txns.map((x) => x.id).join(), before, "the list passed in is left as it was");
  eq(sortTransactions([], "largest", "USD", fx).length, 0, "an empty ledger sorts to an empty list");
  // Bad data: an Infinity or a NaN amount has no size, so it neither jumps to the top nor
  // scrambles the order; both go last, newest first.
  const bad = [t("x1", "2026-01-01", "expense", Infinity, "USD"), t("x2", "2026-01-02", "expense", 5, "USD"), t("x3", "2026-01-03", "expense", Number.NaN, "USD")];
  eq(sortTransactions(bad, "largest", "USD", fx).map((x) => x.id).join(), "x2,x3,x1", "an Infinity or NaN amount goes last, not first");
}

section("[sort] the ledger's totals don't move when only the order changes");
{
  // Five expenses that add up to 1,667.50 exactly. In floating point, largest first gives
  // 1667.4999999999998 (shown as US$1,667) and smallest first 1667.5 (shown as US$1,668).
  const fx: FxTable = { base: "USD", rates: {} };
  const amounts = [281.48, 436.14, 545.65, 402.14, 2.09];
  const txns: Transaction[] = amounts.map((amount, i) => ({
    id: `t${i + 1}`,
    date: `2023-0${i + 1}-01`,
    type: "expense",
    accountId: "A",
    personId: "p1",
    amount,
    currency: "USD",
    updatedAt: "",
  }));
  const byDate = sortTransactions(txns, "newest", "USD", fx);
  const everything = (): boolean => true;
  const added = (rows: Transaction[]): number => flowSummary(rows, "USD", () => fx).expense;
  const largest = sortTransactions(txns, "largest", "USD", fx);
  const smallest = sortTransactions(txns, "smallest", "USD", fx);
  ok(added(largest) !== added(smallest), `(these amounts do add up differently in different orders: ${added(largest)} and ${added(smallest)})`);
  const total = added(byDate);
  for (const order of ["newest", "oldest", "largest", "smallest"] as const) {
    const ordered = order === "newest" ? byDate : sortTransactions(txns, order, "USD", fx);
    const view = ledgerView(byDate, ordered, everything);
    eq(view.shown.map((t) => t.id).join(), ordered.map((t) => t.id).join(), `${order}: the list is shown in that order`);
    eq(added(view.counted), total, `${order}: the total is the same to the last digit`);
  }
  // A filter narrows both lists the same way.
  const notT3 = (t: Transaction): boolean => t.id !== "t3";
  const view = ledgerView(byDate, largest, notT3);
  // Without t3: 436.14 (t2), 402.14 (t4), 281.48 (t1), 2.09 (t5).
  eq(view.shown.map((t) => t.id).join(), "t2,t4,t1,t5", "filtered, and shown largest first");
  eq(view.counted.map((t) => t.id).join(), "t5,t4,t2,t1", "filtered, and the totals' rows still newest first");
}

section("[sort] the notes that explain an order");
{
  const t = (over: Partial<Transaction>): Transaction => ({
    id: "x",
    date: "2026-01-01",
    type: "expense",
    accountId: "A",
    personId: "p1",
    amount: 10,
    currency: "USD",
    updatedAt: "",
    ...over,
  });
  const usdOnly = [t({})];
  eq(ledgerOrderNote("newest", [t({ currency: "INR" })], "USD", []), null, "a date order needs no note");
  eq(ledgerOrderNote("largest", usdOnly, "USD", []), null, "nor does an amount order when every row is in the display currency");
  eq(
    ledgerOrderNote("largest", [...usdOnly, t({ currency: "INR" })], "USD", []),
    "Ranked by the amount charged to each account, compared in USD at today's exchange rate.",
    "rows in another currency: the note says how they are compared",
  );
  eq(
    ledgerOrderNote("smallest", [...usdOnly, t({ currency: "GBP" })], "USD", ["GBP"]),
    "Ranked by the amount charged to each account, compared in USD at today's exchange rate. GBP has no rate, so those come last.",
    "one currency with no rate",
  );
  eq(
    ledgerOrderNote("largest", [t({ currency: "GBP" }), t({ currency: "JPY" })], "USD", ["GBP", "JPY"]),
    "Ranked by the amount charged to each account, compared in USD at today's exchange rate. GBP, JPY have no rate, so those come last.",
    "two currencies with no rate",
  );
  eq(
    ledgerOrderNote("largest", [t({ originalAmount: 100, originalCurrency: "AED" })], "USD", []),
    "Ranked by the amount charged to each account.",
    "paid in AED on a USD account: the row shows AED first, but ranks by what the account was charged",
  );
  eq(
    missingRateNote(1, "name"),
    "1 holding excluded from totals: no exchange rate for its currency. Add one under Settings to include it.",
    "one holding with no rate, not sorted by value",
  );
  eq(
    missingRateNote(1, "value-desc"),
    "1 holding excluded from totals: no exchange rate for its currency. Add one under Settings to include it. Sorting by value puts it at the end, with any holding that shows no value.",
    "one holding, highest value first",
  );
  eq(
    missingRateNote(2, "value-asc"),
    "2 holdings excluded from totals: no exchange rate for their currency. Add one under Settings to include them. Sorting by value puts them at the end, with any holding that shows no value.",
    "two holdings, lowest value first",
  );
  eq(
    missingRateNote(2, "return-desc"),
    "2 holdings excluded from totals: no exchange rate for their currency. Add one under Settings to include them.",
    "a return order says nothing about where they go",
  );
}

section("[sort] holdings: missing figures last either way, names read naturally");
{
  const hold = (id: string, name: string, assetClass: Holding["assetClass"]): Holding => ({
    id,
    name,
    personId: "p1",
    assetClass,
    currency: "USD",
    incomeMode: "accumulating",
  });
  const hs: Holding[] = [
    hold("h1", "Fund 10", "equity"),
    hold("h2", "fund 2", "equity"),
    hold("h3", "Bond", "debt"),
    hold("h4", "Gold", "gold"),
    hold("h5", "Alpha", "crypto"),
    hold("h6", "Zeta", "equity"),
    hold("h8", "Same", "equity"), // given before h7, so the id tie-break has work to do
    hold("h7", "Same", "equity"),
  ];
  const before = hs.map((h) => h.id).join();
  const ranks = new Map<string, HoldingRank>([
    ["h1", { baseValue: 300, xirr: 0.12 }],
    ["h2", { baseValue: 100, xirr: -0.05 }],
    ["h3", { baseValue: 300, xirr: 0.07 }], // the same value as h1
    ["h4", { baseValue: 50, xirr: null }],
    ["h5", { baseValue: null, xirr: null }], // closed: a dash on the card
    ["h6", { baseValue: Number.NaN, xirr: 0.2 }], // a broken figure counts as missing
    ["h7", { baseValue: -20, xirr: 0.12 }], // the same return as h1
    // h8: no figures at all
  ]);
  const ids = (order: Parameters<typeof sortHoldings>[1]): string =>
    sortHoldings(hs, order, (h) => ranks.get(h.id)).map((h) => h.id.slice(1)).join(",");
  // "fund 2" before "Fund 10": numbers compare as numbers and case is ignored. Two "Same" go by id.
  eq(ids("name"), "5,3,2,1,4,7,8,6", "name order: Alpha, Bond, fund 2, Fund 10, Gold, Same, Same, Zeta");
  // 300 twice: Bond before Fund 10. Missing (null, NaN, none) last, by name: Alpha, Same, Zeta.
  eq(ids("value-desc"), "3,1,2,4,7,5,8,6", "highest value first, missing values last");
  eq(ids("value-asc"), "7,4,2,3,1,5,8,6", "lowest value first starts on a real figure, missing still last");
  // 0.12 twice: Fund 10 before Same. Missing last by name: Alpha, Gold, Same.
  eq(ids("return-desc"), "6,1,7,3,2,5,4,8", "best return first, missing returns last");
  eq(ids("return-asc"), "2,3,1,7,6,5,4,8", "worst return first, missing returns still last");
  // crypto, debt, equity, gold; by name inside a class.
  eq(ids("type"), "5,3,2,1,7,8,6,4", "type groups by asset class, by name within it");
  eq(hs.map((h) => h.id).join(), before, "the list passed in is left as it was");
  // Names that differ only in case are the same name, so they go by id: c1 before c2 even though
  // a case-sensitive order would put "beta" first.
  const cased = sortHoldings([hold("c2", "beta", "equity"), hold("c1", "Beta", "equity")], "name", () => undefined);
  eq(cased.map((h) => h.id).join(), "c1,c2", "case is ignored in names, then the id decides");
}

section("[sort] a holding's history: same-day events in the order they were recorded");
{
  const e = (id: string, date: string, createdAt?: string): HoldingEvent => ({ id, holdingId: "h1", date, type: "buy", createdAt });
  const events = [
    e("e1", "2026-01-10", "2026-01-10T09:00:00Z"),
    e("e2", "2026-01-10", "2026-01-10T08:00:00Z"),
    e("e3", "2026-01-10"), // older data with no record time: before the timed ones that day
    e("e4", "2025-05-01"),
    e("e5", "2026-03-01"),
    e("e6", "2026-02-01", "2026-02-01T10:00:00Z"),
    e("e7", "2026-02-01", "2026-02-01T10:00:00Z"), // the same time as e6: by id
  ];
  const ids = (newest: boolean): string => eventsInOrder(events, newest).map((x) => x.id.slice(1)).join("");
  eq(ids(false), "4321675", "oldest first: by date, then record time, then id");
  eq(ids(true), "5761234", "newest first is the exact reverse");
  eq(events.map((x) => x.id).join(), "e1,e2,e3,e4,e5,e6,e7", "the events passed in are left as they were");
}


section("[merge figures] what a merge does to net worth and balances, as the dashboard works them out (item F)");
{
  const T1 = "2025-06-02T09:00:00.000Z";
  const T2 = "2025-06-20T09:00:00.000Z";
  const today = "2025-07-01";
  const bank = (id: string, opening: number, currency = "USD"): Account => ({ ...bankAcct(id, currency), name: `Bank ${id}`, openingBalance: opening, openingBalanceDate: "2025-01-01", editedAt: T1 });
  const spend = (id: string, accountId: string, date: string, amount: number, updatedAt = T1): Transaction => ({ ...charge(id, accountId, date, amount), updatedAt });
  const usd: FxTable = { base: "USD", rates: { USD: 1, EUR: 0.5 } };
  const stateOf = (accounts: Account[], transactions: Transaction[], fx: FxTable = usd): PortfolioState =>
    ({
      ready: true,
      people: [],
      accounts,
      categories: [],
      transactions,
      recurring: [],
      holdings: [],
      holdingEvents: [],
      fxRates: [],
      settings: { id: "app", displayCurrency: "USD", deviceId: "d1", author: "me", fxOverrides: {}, lastSyncedVersion: 0, localVersion: 1 },
      fx,
      version: 1,
      dirty: true,
    }) as PortfolioState;
  const data = (st: PortfolioState): Record<string, Keyed[]> =>
    ({ people: st.people, accounts: st.accounts, categories: st.categories, transactions: st.transactions, holdings: st.holdings, holdingEvents: st.holdingEvents }) as unknown as Record<string, Keyed[]>;
  const planOf = (mine: PortfolioState, theirs: PortfolioState, there: { collection: string; id: string; at: string }[] = []): MergePlan =>
    planMerge(data(mine), data(theirs), { there, now: "2025-07-01T09:00:00.000Z" });
  const row = (f: ReturnType<typeof mergeFigures>): string =>
    f.changed.map((c) => `${c.id} ${c.before ?? "none"}>${c.after ?? "none"}${c.currencyBefore ? ` ${c.currencyBefore}>${c.currency}` : ""}`).join(", ");
  const total = (f: ReturnType<typeof mergeFigures>): string => {
    const nw = f.netWorth;
    if ("before" in nw) return `${nw.before}>${nw.after}${nw.leftOut ? ` leaving out ${nw.leftOut.join()}` : ""}`;
    if ("missingRates" in nw) return `missing ${nw.missingRates.join()}`;
    if ("unknownBalances" in nw) return `unknown ${nw.unknownBalances.join()}`;
    if ("unknownValues" in nw) return `one side only ${nw.unknownValues.join()}`;
    return `moved ${nw.movedUnvalued.join()}`;
  };

  // This device spent 70; the other device changed it to 50 later and spent 30 more.
  const mine = stateOf([bank("BANK", 10000)], [spend("e1", "BANK", "2025-06-02", 70)]);
  const theirs = stateOf([bank("BANK", 10000)], [spend("e1", "BANK", "2025-06-02", 50, T2), spend("e2", "BANK", "2025-06-03", 30)]);
  const plan = planOf(mine, theirs);
  const byDefault = mergeFigures(mine, plan, {}, {}, today);
  eq(total(byDefault), "9930>9920", "net worth now 10,000 less 70, after 10,000 less 50 (the newer copy) and 30");
  eq(row(byDefault), "BANK 9930>9920", "the bank's balance, the only one that changes");
  eq(byDefault.base, "USD", "net worth in the display currency");
  const keepMine = mergeFigures(mine, plan, { "transactions:e1": "mine" }, {}, today);
  eq(total(keepMine), "9930>9900", "keeping this device's 70: 10,000 less 70 and 30");

  // A card payment falls due: the merge records it, and the figures include it.
  const terms = { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2025-01-01" };
  const card = { ...ccAcct("CC", terms), editedAt: T1 };
  const cardMine = stateOf([card, bank("BANK", 10000)], [spend("c1", "CC", "2025-05-05", 500)]);
  const cardTheirs = stateOf([card, bank("BANK", 10000)], [spend("c1", "CC", "2025-05-05", 500), spend("c2", "CC", "2025-05-07", 300)]);
  const cardFigures = mergeFigures(cardMine, planOf(cardMine, cardTheirs), {}, {}, today);
  eq(row(cardFigures), "CC -500>0, BANK 10000>9200", "May's 500 and 300 on the card, paid from the bank on 5 June: the card back to 0, the bank 800 less");
  eq(total(cardFigures), "9500>9200", "net worth: 10,000 less the 500 owed now; 10,000 less 800 after");

  // The other device deleted the charge, so the payment recorded for it is no longer owed: auto-pay's
  // pass after the merge removes it, and the figures are of the data after that pass.
  const [payment] = desiredAutopayTransfers([card, bank("BANK", 10000)], [spend("c1", "CC", "2025-05-05", 500)], today);
  eq(payment.amount, 500, "(the payment this device recorded for May's 500)");
  const paidHere = stateOf([card, bank("BANK", 10000)], [spend("c1", "CC", "2025-05-05", 500), { ...payment, updatedAt: T1 }]);
  const chargeGone = stateOf([card, bank("BANK", 10000)], [{ ...payment, updatedAt: T1 }]);
  const refundPlan = planOf(paidHere, chargeGone, [{ collection: "transactions", id: "c1", at: T2 }]);
  eq(refundPlan.deletions.map((d) => `${d.id} ${d.suggestion}`).join(), "c1 delete", "(the merge suggests deleting the charge the other device deleted)");
  const refund = mergeFigures(paidHere, refundPlan, {}, {}, today);
  eq(row(refund), "BANK 9500>10000", "the payment goes with its charge: the bank back to 10,000, the card at 0 before and after");
  eq(total(refund), "9500>10000", "and net worth with it");
  const keptCharge = mergeFigures(paidHere, refundPlan, {}, { "transactions:c1": "keep" }, today);
  eq(row(keptCharge), "", "keeping the charge: nothing changes");

  // Accounts the merge adds or removes, and one whose currency it changes.
  const old = bank("OLD", 100);
  const addMine = stateOf([bank("BANK", 10000), old, bank("FX", 40)], []);
  const addTheirs = stateOf([bank("BANK", 10000), bank("NEW", 200), { ...bank("FX", 40, "EUR"), editedAt: T2 }], []);
  const accountsPlan = planOf(addMine, addTheirs, [{ collection: "accounts", id: "OLD", at: T2 }]);
  const accountsFigures = mergeFigures(addMine, accountsPlan, {}, {}, today);
  eq(
    row(accountsFigures),
    "FX 40>40 USD>EUR, NEW none>200, OLD 100>none",
    "one whose currency changes (same figure, another currency), one added, one removed: in the merged list's order (this device's, then the other's new ones), the removed last",
  );
  eq(total(accountsFigures), "10140>10280", "net worth: 10,000, 100 and 40 dollars now; 10,000, 200 and 40 euros after, which is 80 dollars (the table holds 0.5 euros to the dollar)");
  const newRow = accountsFigures.changed.find((c) => c.id === "NEW")!;
  eq(`${newRow.name}|${newRow.currency}|${newRow.before}`, "Bank NEW · Shared|USD|undefined", "named as the app names accounts, with its owner");

  // Money lent (B29), 500 of it, and the other device ticked "Leave out of net worth": net worth
  // falls by the 500, and no balance changes. A balance that can't be worked out on an account
  // left out on both sides doesn't hide net worth.
  const lentAcct = (over: Partial<Account> = {}): Account => ({ ...bank("LENT", 500), type: "cash", lentTo: "Ravi", ...over });
  const lentMine = stateOf([bank("BANK", 10000), lentAcct()], []);
  const lentTheirs = stateOf([bank("BANK", 10000), lentAcct({ lentRecordOnly: true, editedAt: T2 })], []);
  const lentFigures = mergeFigures(lentMine, planOf(lentMine, lentTheirs), {}, {}, today);
  eq(`${total(lentFigures)}|${row(lentFigures)}`, "10500>10000|", "the tick alone: net worth 500 less, no balance changed");
  // The other device also recorded 100 repaid in cash: 400 owed after, marked as not in net worth.
  const repaidThere = (over: Partial<Account>): PortfolioState => stateOf([bank("BANK", 10000), lentAcct(over)], [spend("e7", "LENT", "2025-06-02", 100)]);
  const noteOf = (over: Partial<Account>): string => {
    const here = stateOf([bank("BANK", 10000), lentAcct(over)], []);
    const f = mergeFigures(here, planOf(here, repaidThere(over)), {}, {}, today);
    return `${total(f)}|${f.changed.map((c) => `${c.id}: ${balanceNote(c)}`).join()}`;
  };
  eq(noteOf({ lentRecordOnly: true }), "10000>10000|LENT: Down $100.00, not in net worth", "100 less owed on an account net worth leaves out: said on its line");
  eq(noteOf({}), "10500>10400|LENT: Down $100.00", "counted: net worth falls by it, and the line is as before");
  const broken = (over: Partial<Account>): PortfolioState => stateOf([bank("BANK", 10000), lentAcct(over)], [spend("e9", "LENT", "2025-06-02", Number.NaN)]);
  const arrives = (over: Partial<Account>): PortfolioState => {
    const st = broken(over);
    return { ...st, transactions: [...st.transactions, spend("e8", "BANK", "2025-06-03", 30)] };
  };
  const onlyBroken = mergeFigures(broken({ lentRecordOnly: true }), planOf(broken({ lentRecordOnly: true }), arrives({ lentRecordOnly: true })), {}, {}, today);
  eq(total(onlyBroken), "10000>9970", "an unknown balance on an account net worth leaves out: net worth is still given");
  eq(total(mergeFigures(broken({}), planOf(broken({}), arrives({})), {}, {}, today)), "unknown Bank LENT · Shared", "on one it counts: not given");

  // No exchange rate for a currency: net worth isn't worked out, the balances still are.
  const noEuro = stateOf([bank("BANK", 10000), bank("EU", 50, "EUR")], [], { base: "USD", rates: { USD: 1 } });
  const noEuroTheirs = stateOf([bank("BANK", 10000), bank("EU", 50, "EUR")], [spend("e3", "BANK", "2025-06-03", 30)], { base: "USD", rates: { USD: 1 } });
  const noRate = mergeFigures(noEuro, planOf(noEuro, noEuroTheirs), {}, {}, today);
  eq(total(noRate), "missing EUR", "no rate for euros: net worth isn't given, rather than one that leaves the euros out");
  eq(row(noRate), "BANK 10000>9970", "the balances, each in its own currency, still are");
  const rateOnlyAfter = stateOf([bank("BANK", 10000)], [], { base: "USD", rates: { USD: 1 } });
  const euroArrives = stateOf([bank("BANK", 10000), bank("EU", 50, "EUR")], [], { base: "USD", rates: { USD: 1 } });
  eq(total(mergeFigures(rateOnlyAfter, planOf(rateOnlyAfter, euroArrives), {}, {}, today)), "missing EUR", "nor when only the merged data has that currency");

  // A difference smaller than a cent is rounding, not a change.
  const cents = stateOf([bank("BANK", 10000)], [spend("e4", "BANK", "2025-06-02", 70)]);
  const centsTheirs = stateOf([bank("BANK", 10000)], [spend("e4", "BANK", "2025-06-02", 70.001, T2)]);
  eq(row(mergeFigures(cents, planOf(cents, centsTheirs), {}, {}, today)), "", "a balance that moves by a tenth of a cent isn't listed");
  const cent = stateOf([bank("BANK", 10000)], [spend("e4", "BANK", "2025-06-02", 70.01, T2)]);
  eq(row(mergeFigures(cents, planOf(cents, cent), {}, {}, today)), "BANK 9930>9929.99", "one that moves by a cent is");

  // A holding the other device settled (archived) leaves the live picture, as on the dashboard.
  const fund = { id: "H", name: "Fund", personId: "shared", currency: "USD", assetClass: "equity", incomeMode: "accumulating", editedAt: T1 } as unknown as Holding;
  const fundEvents = [
    { id: "hb", holdingId: "H", date: "2025-02-01", type: "buy", units: 10, price: 100, editedAt: T1 },
    { id: "hv", holdingId: "H", date: "2025-06-01", type: "valuation", amount: 1200, editedAt: T1 },
  ] as unknown as HoldingEvent[];
  const withFund = (st: PortfolioState, archived: boolean): PortfolioState => ({
    ...st,
    holdings: [archived ? { ...fund, archived: true, editedAt: T2 } : fund],
    holdingEvents: fundEvents,
  });
  const fundHere = withFund(stateOf([bank("BANK", 10000)], []), false);
  const fundSettled = withFund(stateOf([bank("BANK", 10000)], []), true);
  const settled = mergeFigures(fundHere, planOf(fundHere, fundSettled), {}, {}, today);
  eq(total(settled), "11200>10000", "net worth: the bank's 10,000 and the fund's 1,200 now; the bank alone once the merge settles the fund");
  eq(row(settled), "", "(no account balance changes)");

  // A balance that can't be worked out (an entry with no amount): listed with the no-value mark,
  // and no net worth, rather than one that leaves the account out.
  const noAmount = stateOf([bank("BANK", 10000)], [{ ...spend("e7", "BANK", "2025-06-03", 0, T2), amount: undefined } as unknown as Transaction]);
  const blank = mergeFigures(cents, planOf(cents, noAmount), { "transactions:e4": "mine" }, {}, today);
  eq(row(blank), "BANK 9930>NaN", "the bank, worked out before, can't be after");
  eq(total(blank), "unknown Bank BANK · Shared", "net worth isn't given, and the account is named");
  eq(figuresOf(stateAfterMerge(cents, data(noAmount)), today).total, 0, "(the dashboard leaves the account out, and would say 0)");

  // Card auto-pay settles over more than one pass after the merge, as the app runs it (a review
  // found the screen stopping after one). The card pays from the bank; it used to close on the
  // 10th (due the 5th of the next month), and this device moved that to the 20th (due the 2nd).
  //   c1 500 on 1 May, paid by the recorded payment for the 10 May statement on 5 June.
  //   c2 300 on 15 May: after 10 May; under the new terms its statement (20 June) is due 2 July,
  //   after today (1 July), so not paid yet.
  // Now: bank 10,000 less 500 = 9,500; card 500 and 300 owed, 500 paid = 300 owed; net worth 9,200.
  // The other device deleted c1 (a duplicate). After the merge the 10 May payment owes nothing and
  // goes; with no payment left, auto-pay looks again from `since` under the new terms, and the
  // 20 May statement (c2's 300) was due 2 June: it records 300 from the bank.
  // After: bank 9,700, card 0, net worth 9,700.
  {
    const D0 = "2026-04-01T00:00:00.000Z";
    const D1 = "2026-05-16T00:00:00.000Z";
    const payer = { ...bank("BANK", 10000), openingBalanceDate: "2026-01-01", editedAt: D0 };
    const cardOld = {
      id: "CARD", name: "Card", type: "creditcard", currency: "USD", personId: "shared",
      autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, dueNextMonth: true, since: "2026-04-01" }, editedAt: D0,
    } as unknown as Account;
    const cardNew = { ...cardOld, autopay: { ...cardOld.autopay!, statementDay: 20, dueDay: 2 }, editedAt: D1 } as Account;
    const c1 = { ...spend("c1", "CARD", "2026-05-01", 500, D0) };
    const c2 = { ...spend("c2", "CARD", "2026-05-15", 300, D1) };
    const paid = {
      id: "autopay:CARD:2026-05-10", date: "2026-06-05", type: "transfer", accountId: "BANK", transferToAccountId: "CARD",
      personId: "shared", amount: 500, currency: "USD", note: "Statement auto-pay", updatedAt: D0,
    } as unknown as Transaction;
    const cardsHere = stateOf([payer, cardNew], [c1, c2, paid]);
    const cardsThere = stateOf([payer, cardOld], [c2, paid]);
    const cardPlan = planMerge(data(cardsHere), data(cardsThere), { there: [{ collection: "transactions", id: "c1", at: "2026-06-20T09:00:00.000Z" }], now: "2026-07-01T09:00:00.000Z" });
    const twoPasses = mergeFigures(cardsHere, cardPlan, {}, {}, "2026-07-01");
    eq(row(twoPasses), "BANK 9500>9700, CARD -300>0", "the bank pays the 20 May statement's 300 once the 10 May payment goes: bank 9,500 to 9,700, card 300 owed to nothing");
    eq(total(twoPasses), "9200>9700", "net worth 9,200 to 9,700");
  }

  // An investment whose value is known on one side of the merge only: no net worth, rather than one
  // that counts its whole value as a change (a review found 11,200 to 10,000 here, with nothing lost).
  const fundBought = withFund(stateOf([bank("BANK", 10000)], []), false);
  const fundBoughtMore = { ...fundBought, holdingEvents: [...fundEvents, { id: "hb2", holdingId: "H", date: "2025-06-15", type: "buy", units: 2, price: 110, editedAt: T2 } as unknown as HoldingEvent] };
  const traded = mergeFigures(fundBought, planOf(fundBought, fundBoughtMore), {}, {}, today);
  eq(total(traded), "one side only Fund · Shared", "the other device's buy after the fund's last value: its value isn't known after, so no net worth, and the fund is named with its owner");
  eq(row(traded), "", "(no account balance changes)");
  eq(total(mergeFigures(fundBoughtMore, planOf(fundBoughtMore, { ...fundBoughtMore, holdingEvents: fundEvents.concat({ id: "hv2", holdingId: "H", date: "2025-06-20", type: "valuation", amount: 1500, editedAt: T2 } as unknown as HoldingEvent) }), {}, {}, today)), "one side only Fund · Shared", "nor the other way: a value arriving for a fund with none here");
  // The same investments with no value on both sides: the change is right, and they are named.
  const noValue = { ...stateOf([bank("BANK", 10000)], []), holdings: [fund], holdingEvents: [fundEvents[0]!] };
  const noValueTheirs = { ...noValue, transactions: [spend("e8", "BANK", "2025-06-05", 30)] };
  eq(total(mergeFigures(noValue, planOf(noValue, noValueTheirs), {}, {}, today)), "10000>9970 leaving out Fund · Shared", "a fund with no value on either side that the merge leaves as it is: net worth 10,000 to 9,970, the fund named as left out, as the dashboard leaves it out");
  eq(figuresOf(noValue, today).total, 10000, "(the dashboard's net worth leaves it out too)");
  // One with no value here that the other device settled, with no money moved: named as left out.
  const noValueSettled = { ...noValue, holdings: [{ ...fund, archived: true, editedAt: T2 }] };
  eq(total(mergeFigures(noValue, planOf(noValue, noValueSettled), {}, {}, today)), "10000>10000 leaving out Fund · Shared", "a fund with no value here, settled by the other device: net worth stays 10,000, the fund named as left out");
  const unlinkedBuy = { ...noValue, holdingEvents: [fundEvents[0]!, { id: "hb3", holdingId: "H", date: "2025-06-15", type: "buy", units: 5, price: 100, editedAt: T2 } as unknown as HoldingEvent] };
  eq(total(mergeFigures(noValue, planOf(noValue, unlinkedBuy), {}, {}, today)), "moved Fund · Shared", "a buy there into a fund linked to no account: its money came from somewhere this screen can't see (an entry, another investment sold), so no net worth");
  // A switch there: all of a fund with a value sold, and the money put into one with none. Nothing
  // is linked, so only the trades say money moved (a review found "Down 1,200" here, with nothing lost).
  const other = { ...fund, id: "A", name: "Other fund" } as unknown as Holding;
  const otherEvents = [
    { id: "ab", holdingId: "A", date: "2025-02-01", type: "buy", units: 10, price: 100, editedAt: T1 },
    { id: "av", holdingId: "A", date: "2025-05-01", type: "valuation", amount: 1200, editedAt: T1 },
  ] as unknown as HoldingEvent[];
  const beforeSwitch = { ...noValue, holdings: [fund, other], holdingEvents: [fundEvents[0]!, ...otherEvents] };
  eq(figuresOf(beforeSwitch, today).total, 11200, "(the bank's 10,000 and the other fund's 1,200: the fund with no value left out)");
  const switched = {
    ...beforeSwitch,
    holdingEvents: [
      ...beforeSwitch.holdingEvents,
      { id: "as", holdingId: "A", date: "2025-06-10", type: "sell", units: 10, price: 120, editedAt: T2 },
      { id: "hb4", holdingId: "H", date: "2025-06-10", type: "buy", units: 12, price: 100, editedAt: T2 },
    ] as unknown as HoldingEvent[],
  };
  eq(total(mergeFigures(beforeSwitch, planOf(beforeSwitch, switched), {}, {}, today)), "moved Fund · Shared", "the 1,200 switched there into the fund with no value: no net worth, rather than a fall of 1,200");
  // A top-up recorded as an adjustment (signed money in, as the returns read it), paid by an entry.
  const adjusted = {
    ...noValue,
    holdingEvents: [fundEvents[0]!, { id: "ha", holdingId: "H", date: "2025-06-10", type: "adjustment", amount: -1000, editedAt: T2 } as unknown as HoldingEvent],
    transactions: [spend("ha-entry", "BANK", "2025-06-10", 1000, T2)],
  };
  eq(total(mergeFigures(noValue, planOf(noValue, adjusted), {}, {}, today)), "moved Fund · Shared", "an adjustment there to the fund with no value, paid from the bank: no net worth, rather than a fall of 1,000");
  // One with no value that the merge moves money into or out of: that money would read as a gain
  // or a loss, so no net worth (a review found each of these shown as a change).
  const linked = { ...fund, cashAccountId: "BANK", cashLinkFrom: "2025-01-01" } as unknown as Holding;
  const linkedBuy = { id: "lb", holdingId: "H", date: "2025-02-01", type: "buy", units: 10, price: 100, editedAt: T1 } as unknown as HoldingEvent;
  const unvaluedHere = { ...stateOf([bank("BANK", 10000)], []), holdings: [linked], holdingEvents: [linkedBuy] };
  eq(figuresOf(unvaluedHere, today).total, 9000, "(a fund bought for 1,000 from the bank, with no value: net worth 9,000, as on the dashboard)");
  const boughtMore = { ...unvaluedHere, holdingEvents: [linkedBuy, { id: "lb2", holdingId: "H", date: "2025-06-15", type: "buy", units: 5, price: 100, editedAt: T2 } as unknown as HoldingEvent] };
  const more = mergeFigures(unvaluedHere, planOf(unvaluedHere, boughtMore), {}, {}, today);
  eq(total(more), "moved Fund · Shared", "the other device buys 500 more from the bank: no net worth, rather than a fall of 500");
  eq(row(more), "BANK 9000>8500", "(the bank's balance still shows the 500 going out)");
  const soldThere = { ...unvaluedHere, holdings: [{ ...linked, archived: true, editedAt: T2 }], holdingEvents: [linkedBuy, { id: "ls", holdingId: "H", date: "2025-06-15", type: "sell", units: 10, price: 130, editedAt: T2 } as unknown as HoldingEvent] };
  eq(total(mergeFigures(unvaluedHere, planOf(unvaluedHere, soldThere), {}, {}, today)), "moved Fund · Shared", "sold for 1,300 and settled there: no net worth, rather than a gain of 1,300");
  const noFund = stateOf([bank("BANK", 10000)], []);
  const newThere = { ...noFund, holdings: [{ ...linked, editedAt: T2 }], holdingEvents: [{ ...linkedBuy, editedAt: T2 }] };
  eq(total(mergeFigures(noFund, planOf(noFund, newThere), {}, {}, today)), "moved Fund · Shared", "a new fund from the other device, bought from the bank with no value yet: no net worth, rather than a fall of 1,000");
  const goneThere = planOf(unvaluedHere, noFund, [{ collection: "holdings", id: "H", at: T2 }, { collection: "holdingEvents", id: "lb", at: T2 }]);
  eq(total(mergeFigures(unvaluedHere, goneThere, {}, {}, today)), "moved Fund · Shared", "deleted there with its buy: no net worth, rather than a gain of 1,000");
  const unlinkedThere = { ...unvaluedHere, holdings: [{ ...fund, editedAt: T2 }] };
  const unlinked = mergeFigures(unvaluedHere, planOf(unvaluedHere, unlinkedThere), {}, {}, today);
  eq(row(unlinked), "BANK 9000>10000", "(unlinked from the bank there: its buy no longer comes out of the bank)");
  eq(total(unlinked), "moved Fund · Shared", "the fund itself changed, its trades not: no net worth, rather than a gain of 1,000");
  const repricedThere = { ...unvaluedHere, holdingEvents: [{ ...linkedBuy, price: 120, editedAt: T2 } as unknown as HoldingEvent] };
  const repriced = mergeFigures(unvaluedHere, planOf(unvaluedHere, repricedThere), {}, {}, today);
  eq(row(repriced), "BANK 9000>8800", "(the buy's price corrected there to 120: 1,200 out of the bank, not 1,000)");
  eq(total(repriced), "moved Fund · Shared", "a different amount moved on the same day: no net worth, rather than a fall of 200");
  const twoBanks = { ...unvaluedHere, accounts: [bank("BANK", 10000), bank("BANK2", 500)] };
  const relinkedThere = { ...twoBanks, holdings: [{ ...linked, cashAccountId: "BANK2", editedAt: T2 }] };
  eq(row(mergeFigures(twoBanks, planOf(twoBanks, relinkedThere), {}, {}, today)), "BANK 9000>10000, BANK2 500>-500", "(linked to the other bank there: the buy comes out of that one instead)");
  eq(total(mergeFigures(twoBanks, planOf(twoBanks, relinkedThere), {}, {}, today)), "moved Fund · Shared", "the same money from another account: no net worth either");
  const renamedThere = { ...unvaluedHere, holdings: [{ ...linked, name: "Fund (growth)", editedAt: T2 }], transactions: [spend("e8", "BANK", "2025-06-05", 30)] };
  eq(total(mergeFigures(unvaluedHere, planOf(unvaluedHere, renamedThere), {}, {}, today)), "9000>8970 leaving out Fund (growth) · Shared", "renamed there, no money moved: the figures given, the fund named as it will be called");
  // A deposit with no value that the other device settles or renews, as the Settle dialog writes it
  // (planSettle): its money leaves through a sale, tied to an entry or starting new deposits, not
  // through a link (a review found each of these shown as a gain of the whole deposit).
  const deposit = { id: "D", name: "Deposit", personId: "shared", currency: "USD", assetClass: "debt", incomeMode: "payout", fd: { ratePct: 6, compounding: "quarterly", maturityDate: "2025-06-15" }, editedAt: T1 } as unknown as Holding;
  const depositEvents = [
    { id: "do", holdingId: "D", date: "2025-01-15", type: "opening", amount: 10000, createdAt: T1 },
    { id: "dp", holdingId: "D", date: "2025-04-15", type: "dividend", amount: 150, createdAt: T1 },
  ] as unknown as HoldingEvent[];
  const depositHere = { ...stateOf([bank("BANK", 5000)], []), holdings: [deposit], holdingEvents: depositEvents };
  eq(figuresOf(depositHere, today).total, 5000, "(a payout deposit that no value was typed for: no value, net worth 5,000, as on the dashboard)");
  let settleIds = 0;
  const settleTools = { newId: () => `s${++settleIds}`, now: T2, author: "other" };
  const settleCtx = { holding: deposit, events: depositEvents, allEvents: depositEvents, accounts: [bank("BANK", 5000)], transactions: [], today };
  const settledThere = (p: ReturnType<typeof planSettle>): PortfolioState => ({
    ...depositHere,
    holdings: [{ ...p.holding, editedAt: T2 }, ...p.newHoldings],
    holdingEvents: [...depositEvents, { ...p.sale, editedAt: T2 }, ...p.newEvents],
    transactions: p.txn ? [p.txn] : [],
  });
  const withdrawnThere = settledThere(planSettle({ mode: "withdraw", date: "2025-06-15", accountId: "BANK", amount: 10000, rate: 1 }, settleCtx, settleTools));
  const withdrawn = mergeFigures(depositHere, planOf(depositHere, withdrawnThere), {}, {}, today);
  eq(row(withdrawn), "BANK 5000>15000", "(settled there into the bank: the 10,000 arrives as an entry tied to the deposit's sale)");
  eq(total(withdrawn), "moved Deposit · Shared", "no net worth, rather than a gain of 10,000");
  const renewedThere = (rest: boolean): PortfolioState =>
    settledThere(
      planSettle(
        {
          mode: "renew",
          date: "2025-06-15",
          payout: 10150,
          deposits: [{ name: "Deposit 2", amount: rest ? 10000 : 10150, ratePct: 6.5, compounding: "quarterly", startDate: "2025-06-15", maturityDate: "2026-06-15" }],
          ...(rest ? { rest: { accountId: "BANK", rate: 1 } } : {}),
        },
        settleCtx,
        settleTools,
      ),
    );
  eq(total(mergeFigures(depositHere, planOf(depositHere, renewedThere(true)), {}, {}, today)), "moved Deposit · Shared", "renewed there, the rest of 150 into the bank: no net worth, rather than a gain of 10,150");
  eq(total(mergeFigures(depositHere, planOf(depositHere, renewedThere(false)), {}, {}, today)), "moved Deposit · Shared", "renewed there with nothing left over, so with no entry at all: no net worth either");
  // An older copy of the app settles even a linked deposit with an entry and a sale tied to it.
  const linkedDeposit = { ...deposit, cashAccountId: "BANK", cashLinkFrom: "2025-01-01" } as unknown as Holding;
  const linkedDepositHere = { ...depositHere, holdings: [linkedDeposit] };
  const oldCopySettled = {
    ...linkedDepositHere,
    holdings: [{ ...linkedDeposit, archived: true }],
    holdingEvents: [...depositEvents, { id: "old-sale", holdingId: "D", date: "2025-06-15", type: "sell", amount: 10000, txnId: "old-entry", createdAt: T2 } as unknown as HoldingEvent],
    transactions: [{ ...spend("old-entry", "BANK", "2025-06-15", 0, T2), type: "income", amount: 10000, note: "FD settled: Deposit" } as Transaction],
  };
  eq(total(mergeFigures(linkedDepositHere, planOf(linkedDepositHere, oldCopySettled), {}, {}, today)), "moved Deposit · Shared", "a linked deposit settled there by an older copy: no net worth, rather than a gain of 10,000");
  // Settled on both sides already: the same money, so the figures are given.
  const spentThere = { ...withdrawnThere, transactions: [...withdrawnThere.transactions, spend("e9", "BANK", "2025-06-25", 30)] };
  eq(total(mergeFigures(withdrawnThere, planOf(withdrawnThere, spentThere), {}, {}, today)), "15000>14970", "a deposit settled on both sides, and a spend there: the figures given");
  // The entry it was settled into, corrected there: that money changes, so no figure.
  const entryFixed = { ...withdrawnThere, transactions: withdrawnThere.transactions.map((t) => ({ ...t, amount: 10150, updatedAt: "2025-06-28T09:00:00.000Z", editedAt: "2025-06-28T09:00:00.000Z" })) };
  const fixed = mergeFigures(withdrawnThere, planOf(withdrawnThere, entryFixed), {}, {}, today);
  eq(row(fixed), "BANK 15000>15150", "(the settled entry corrected there to 10,150)");
  eq(total(fixed), "15000>15150", "(the settled deposit holds nothing on either side: not one with no value, so the figures are given)");
  // Still open with no value here, with a sale an older copy tied to an entry: that entry
  // corrected there is money out of the deposit changing, so no figure.
  const openTied = {
    ...depositHere,
    holdingEvents: [...depositEvents, { id: "part", holdingId: "D", date: "2025-06-15", type: "sell", amount: 2000, txnId: "part-entry", createdAt: T1 } as unknown as HoldingEvent],
    transactions: [{ ...spend("part-entry", "BANK", "2025-06-15", 0, T1), type: "income", amount: 2000 } as Transaction],
  };
  const openTiedThere = { ...openTied, transactions: openTied.transactions.map((t) => ({ ...t, amount: 2100, updatedAt: "2025-06-28T09:00:00.000Z", editedAt: "2025-06-28T09:00:00.000Z" })) };
  const tied = mergeFigures(openTied, planOf(openTied, openTiedThere), {}, {}, today);
  eq(row(tied), "BANK 7000>7100", "(a part withdrawal's entry corrected there from 2,000 to 2,100)");
  eq(total(tied), "moved Deposit · Shared", "the deposit still open with no value: no net worth, rather than a gain of 100");
  // A fund linked to a bank whose currency changes there with the fund's, the same amounts: the
  // money it moved is now in another currency, so no figure.
  const euroThere = {
    ...unvaluedHere,
    accounts: [{ ...bank("BANK", 10000, "EUR"), editedAt: T2 }],
    holdings: [{ ...linked, currency: "EUR", editedAt: T2 }],
  };
  eq(total(mergeFigures(unvaluedHere, planOf(unvaluedHere, euroThere), {}, {}, today)), "moved Fund · Shared", "the bank and the fund both in euros there: no net worth from the same amounts in another currency");
  const typeFixed = { ...openTied, transactions: openTied.transactions.map((t) => ({ ...t, type: "expense", updatedAt: "2025-06-28T09:00:00.000Z", editedAt: "2025-06-28T09:00:00.000Z" })) } as unknown as PortfolioState;
  eq(total(mergeFigures(openTied, planOf(openTied, typeFixed), {}, {}, today)), "moved Deposit · Shared", "the entry turned into a spending there, the same amount: no figure either");
  const euroBank = { ...openTied, accounts: [{ ...bank("BANK", 5000, "EUR"), editedAt: T2 }] };
  eq(total(mergeFigures(openTied, planOf(openTied, euroBank), {}, {}, today)), "moved Deposit · Shared", "the entry's account moved to euros there: the same amount in another currency, so no figure");
  // A buy into a fund linked to the bank, its money already on record as an entry (the buy marked
  // so): nothing moves through the link, but money still went in.
  const elsewhereBuy = {
    ...unvaluedHere,
    holdingEvents: [linkedBuy, { id: "lb3", holdingId: "H", date: "2025-06-15", type: "buy", units: 10, price: 100, cashElsewhere: true, editedAt: T2 } as unknown as HoldingEvent],
    transactions: [spend("lb3-entry", "BANK", "2025-06-15", 1000, T2)],
  };
  const elsewhere = mergeFigures(unvaluedHere, planOf(unvaluedHere, elsewhereBuy), {}, {}, today);
  eq(row(elsewhere), "BANK 9000>8000", "(the 1,000 out of the bank as an entry)");
  eq(total(elsewhere), "moved Fund · Shared", "no net worth, rather than a fall of 1,000");
  // A payout deposit added there by hand, paid for with an entry: an opening and no value yet.
  const addedByHand = {
    ...noFund,
    holdings: [{ ...deposit, id: "D2", name: "New deposit", editedAt: T2 }],
    holdingEvents: [{ id: "d2o", holdingId: "D2", date: "2025-06-15", type: "opening", amount: 3000, createdAt: T2 } as unknown as HoldingEvent],
    transactions: [spend("d2-entry", "BANK", "2025-06-15", 3000, T2)],
  };
  eq(total(mergeFigures(noFund, planOf(noFund, addedByHand), {}, {}, today)), "moved New deposit · Shared", "a deposit added there and paid from the bank by an entry: no net worth, rather than a fall of 3,000");
  // With a current value, the settled deposit is counted now and the entry after: no change.
  const valuedEvents = [...depositEvents, { id: "dv2", holdingId: "D", date: "2025-05-01", type: "valuation", amount: 10000, createdAt: T1 } as unknown as HoldingEvent];
  const valuedHere = { ...depositHere, holdingEvents: valuedEvents };
  const valuedPlan = planSettle({ mode: "withdraw", date: "2025-06-15", accountId: "BANK", amount: 10000, rate: 1 }, { ...settleCtx, events: valuedEvents, allEvents: valuedEvents }, settleTools);
  const valuedThere = { ...valuedHere, holdings: [{ ...valuedPlan.holding, editedAt: T2 }], holdingEvents: [...valuedEvents, { ...valuedPlan.sale, editedAt: T2 }], transactions: [valuedPlan.txn!] };
  eq(total(mergeFigures(valuedHere, planOf(valuedHere, valuedThere), {}, {}, today)), "15000>15000", "a deposit with a value, settled there into the bank: net worth unchanged, as it should be");
  // Two people's funds of the same name are two investments, told apart by owner.
  const twoFunds = { ...noValue, people: [{ id: "asha", name: "Asha" }], holdings: [fund, { ...fund, id: "H2", personId: "asha" }], holdingEvents: [fundEvents[0]!, { ...fundEvents[0]!, id: "hb-2", holdingId: "H2" }] } as unknown as PortfolioState;
  const twoFundsTheirs = { ...twoFunds, transactions: [spend("e8", "BANK", "2025-06-05", 30)] };
  const both = mergeFigures(twoFunds, planOf(twoFunds, twoFundsTheirs), {}, {}, today);
  eq(total(both), "10000>9970 leaving out Fund · Asha,Fund · Shared", "two funds named Fund, each named with its owner");
  ok(netWorthNote(both).includes("Leaves out 2 investments"), "and counted as two");
  // A currency with no rate counts only for what the dashboard counts: not a settled investment.
  const settledPounds = { ...noValue, holdings: [{ ...fund, currency: "GBP", archived: true }] };
  const settledPoundsTheirs = { ...settledPounds, transactions: [spend("e8", "BANK", "2025-06-05", 30)] };
  eq(total(mergeFigures(settledPounds, planOf(settledPounds, settledPoundsTheirs), {}, {}, today)), "10000>9970", "a settled investment in pounds, with no pound rate, doesn't hold net worth back");
  // One fully sold holds nothing: not left out.
  const sold = { ...noValue, holdingEvents: [fundEvents[0]!, { id: "hs", holdingId: "H", date: "2025-05-01", type: "sell", units: 10, price: 120, editedAt: T1 } as unknown as HoldingEvent] };
  const soldTheirs = { ...sold, transactions: [spend("e8", "BANK", "2025-06-05", 30)] };
  eq(total(mergeFigures(sold, planOf(sold, soldTheirs), {}, {}, today)), "10000>9970", "a fund sold in full isn't named as left out");

  // A rate missing only now, and a balance unknown only now, withhold net worth too.
  const gbpHere = stateOf([bank("BANK", 10000), bank("GB", 50, "GBP")], []);
  const gbpGone = stateOf([bank("BANK", 10000)], []);
  eq(total(mergeFigures(gbpHere, planOf(gbpHere, gbpGone, [{ collection: "accounts", id: "GB", at: T2 }]), {}, {}, today)), "missing GBP", "a currency with no rate here now, gone after the merge");
  const blankHere = stateOf([bank("BANK", 10000)], [{ ...spend("e7", "BANK", "2025-06-03", 0, T1), amount: undefined } as unknown as Transaction]);
  const blankGone = stateOf([bank("BANK", 10000)], []);
  const mended = mergeFigures(blankHere, planOf(blankHere, blankGone, [{ collection: "transactions", id: "e7", at: T2 }]), {}, {}, today);
  eq(total(mended), "unknown Bank BANK · Shared", "a balance that can't be worked out now, only after");
  eq(row(mended), "BANK NaN>10000", "(the bank is listed)");
  // An entry in a currency with no rate counts, whatever account it is on.
  const gbpEntry = stateOf([bank("BANK", 10000)], [{ ...spend("e9", "BANK", "2025-06-04", 20, T2), currency: "GBP" }]);
  eq(total(mergeFigures(blankGone, planOf(blankGone, gbpEntry), {}, {}, today)), "missing GBP", "an entry in pounds on the dollar bank");
  // A display currency the rate table lacks: the dashboard's fallback, the table's own base.
  const rupees = { ...mine, settings: { ...mine.settings, displayCurrency: "INR" } };
  eq(mergeFigures(rupees, plan, {}, {}, today).base, "USD", "no rate for the display currency: net worth in the table's base, as on the dashboard");

  // What the screen says, word for word.
  eq(changeText(100, 150, "USD"), "Up $50.00", "a rise");
  eq(changeText(150, 100, "USD"), "Down $50.00", "a fall");
  eq(changeText(100, 100.004, "USD"), "No change", "less than a cent: no change");
  eq(changeText(-300, -100, "USD", " owed"), "$200.00 less owed", "owed on both sides, less after");
  eq(changeText(-100, -300, "USD", " owed"), "$200.00 more owed", "owed on both sides, more after");
  eq(changeText(-100, 50, "USD", " owed"), "Up $150.00", "owed now, not after: up");
  eq(listedNames(["A", "B", "C", "D"]), "A, B, C, D", "four names, all of them");
  eq(listedNames(["A", "B", "C", "D", "E"]), "A, B, C and 2 more", "five: the first three and how many more");
  const nwNote = (netWorth: MergeFigures["netWorth"]): string => netWorthNote({ base: "USD", netWorth, changed: [] });
  eq(nwNote({ before: 100, after: 80 }), "Down $20.00", "net worth's change");
  eq(nwNote({ before: 100, after: 80, leftOut: ["Fund · Asha"] }), "Down $20.00. Leaves out 1 investment with no current value, as the dashboard does: Fund · Asha.", "one investment left out");
  eq(nwNote({ before: 100, after: 100, leftOut: ["A", "B"] }), "No change. Leaves out 2 investments with no current value, as the dashboard does: A, B.", "two left out");
  eq(nwNote({ missingRates: ["GBP"] }), "No exchange rate for GBP, so net worth isn't worked out here. Refresh rates in Settings.", "a missing rate");
  eq(nwNote({ unknownBalances: ["Bank · Asha"] }), "The balance of Bank · Asha can't be worked out, so net worth isn't worked out here.", "an unknown balance");
  eq(nwNote({ unknownBalances: ["A", "B"] }), "The balances of A, B can't be worked out, so net worth isn't worked out here.", "two");
  eq(
    nwNote({ unknownValues: ["Fund · Asha"] }),
    "Fund · Asha has a current value on only one side of the merge (a trade after the last value, say), so net worth isn't worked out here: comparing would count its whole value as a change.",
    "a value on one side only",
  );
  eq(
    nwNote({ movedUnvalued: ["Fund · Asha"] }),
    "Fund · Asha has no current value, and the merge moves money into or out of it, so net worth isn't worked out here: that money could show as a gain or a loss. Updating its current value usually brings the figure back.",
    "an investment with no value that the merge moves money into or out of",
  );
  eq(
    nwNote({ movedUnvalued: ["A", "B"] }),
    "A, B have no current value, and the merge moves money into or out of them, so net worth isn't worked out here: that money could show as a gain or a loss. Updating their current values usually brings the figure back.",
    "two",
  );
  const note = (c: Partial<Parameters<typeof balanceNote>[0]>): string => balanceNote({ id: "X", name: "X", type: "bank", currency: "USD", ...c });
  eq(note({ after: 10 }), "An account the merge adds.", "an account added");
  eq(note({ before: 10 }), "An account the merge removes.", "removed");
  eq(note({ before: 10, after: 10, currencyBefore: "EUR" }), "The merge changes its currency from EUR to USD.", "its currency changed");
  eq(note({ before: 10, after: Number.NaN }), "Can't be worked out after the merge.", "unknown after");
  eq(note({ before: Number.NaN, after: 10 }), "Can't be worked out now; after the merge it can.", "unknown now");
  eq(note({ before: 10, after: 25 }), "Up $15.00", "a bank balance up");
  eq(note({ type: "creditcard", before: -300, after: -100 }), "$200.00 less owed", "a card owed less");
  eq(note({ type: "bank", before: -300, after: -100 }), "$200.00 less overdrawn", "a bank overdrawn less");

  // The "now" figures follow the day (interest earned up to today).
  {
    const saver = stateOf([{ ...bank("SAV", 1000), interest: { ratePct: 10, frequency: "annually" } } as Account], []);
    const saverTheirs = { ...saver, transactions: [spend("s1", "SAV", "2025-06-05", 10)] };
    let day = "2025-07-01";
    const askDaily = figuresForMerge(saver, planOf(saver, saverTheirs), () => day);
    const first = askDaily({}, {});
    day = "2025-12-31";
    const later = askDaily({}, {});
    ok("before" in first.netWorth && "before" in later.netWorth && later.netWorth.before > first.netWorth.before, "half a year later, \"now\" includes the interest earned meanwhile");
    eq("before" in later.netWorth ? later.netWorth.before : -1, figuresOf(saver, day).total, "(the dashboard's figure on that day)");
  }

  // What the dialog asks for: the figures for the data the review opened on, worked out again for
  // each set of choices.
  const ask = figuresForMerge(mine, plan, () => today);
  eq(total(ask({}, {})), "9930>9920", "the same figures as above");
  eq(total(ask({ "transactions:e1": "mine" }, {})), "9930>9900", "and again for other choices");
  // Choices that change which investments have no value: what each moved here is worked out when
  // it first counts, not only for the first choices.
  const third = { ...fund, id: "H3", name: "Third fund" } as unknown as Holding;
  const thirdBuy = { ...fundEvents[0]!, id: "h3b", holdingId: "H3" } as unknown as HoldingEvent;
  const shelved = { ...noValue, holdings: [{ ...fund, archived: true, editedAt: T1 }, third], holdingEvents: [fundEvents[0]!, thirdBuy] };
  const unshelved = { ...shelved, holdings: [{ ...fund, editedAt: T2 }, third], transactions: [spend("e8", "BANK", "2025-06-05", 30)] };
  const shelfPlan = planOf(shelved, unshelved);
  const askShelf = figuresForMerge(shelved, shelfPlan, () => today);
  eq(total(askShelf({ "holdings:H": "mine" }, {})), "10000>9970 leaving out Third fund · Shared", "a fund put away here and back in use there: kept put away, only the third fund left out");
  eq(total(askShelf({ "holdings:H": "theirs" }, {})), "10000>9970 leaving out Fund · Shared,Third fund · Shared", "back in use: left out too, its buy the same on both sides, so the figures are given");
  eq(total(askShelf({ "holdings:H": "theirs" }, {})), total(mergeFigures(shelved, shelfPlan, { "holdings:H": "theirs" }, {}, today)), "(the same as working it out afresh)");
  eq(figuresOf(mine, today).total, 9930, "(the dashboard's net worth for this device's data)");
}

done();
