// Tests for settling a fixed deposit (domain/fd-settle) and for how a settled deposit counts in
// the returns (BUG-10). Expected figures are worked out by hand in the comments, never taken
// from the code's output. Run with tsx (see package.json).

import {
  closingSale,
  countsInReturns,
  keptSaleFields,
  fdValueOn,
  holdingNativeFlows,
  holdingPnl,
  holdingXirr,
  isClosed,
  portfolioReturn,
  settlementCredits,
  withFdAccrual,
} from "../src/features/portfolio/domain/holdings";
import {
  creditCandidates,
  crossRate,
  defaultRepairDate,
  defaultSettleDate,
  linkedTxnIds,
  markSaleError,
  maturityToRecord,
  planMarkSale,
  planRepairSale,
  planSettle,
  renewRest,
  repairCandidates,
  repairError,
  settleDateError,
  settleErrors,
  type SettleContext,
  type SettleRequest,
} from "../src/features/portfolio/domain/fd-settle";
import { totalReturn } from "../src/features/portfolio/domain/networth";
import type { Account, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { done, eq, near, ok, section } from "./_harness";

const TODAY = "2026-12-13";
const INR: FxTable = { base: "INR", rates: { INR: 1 } };
const inrAt = (): FxTable => INR;

/** 100,000 at 8% compounded yearly from 2024-01-01, maturing 2026-01-01 (the acceptance case). */
const fd = (over: Partial<Holding> = {}): Holding => ({
  id: "FD",
  name: "Bank FD",
  personId: "p1",
  accountId: "BANK",
  assetClass: "debt",
  currency: "INR",
  incomeMode: "accumulating",
  fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" },
  ...over,
});
const opening: HoldingEvent = { id: "o1", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 100000 };
const bank: Account = { id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1" };
const usdBank: Account = { id: "USDB", name: "Dollar account", type: "bank", currency: "USD", personId: "p1" };
const card: Account = { id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1" };
const txn = (over: Partial<Transaction>): Transaction => ({
  id: "t1",
  date: "2026-01-01",
  type: "income",
  accountId: "BANK",
  personId: "p1",
  amount: 116665,
  currency: "INR",
  updatedAt: "",
  ...over,
});
const ctx = (over: Partial<SettleContext> = {}): SettleContext => ({
  holding: fd(),
  events: [opening],
  allEvents: [opening],
  accounts: [bank, usdBank, card],
  transactions: [],
  today: TODAY,
  ...over,
});
let seq = 0;
const tools = () => ({ newId: () => `id${++seq}`, now: "2026-12-13T10:00:00.000Z", author: "Tester" });

// Hand maths. 2024-01-01 to 2026-01-01 is 731 days (2024 is a leap year). Yearly compounding over
// a part year, actual/365: 100,000 x 1.08^(731/365) = 116,664.60, which the bank pays as 116,665.
const MATURITY_VALUE = 100000 * Math.pow(1.08, 731 / 365);

section("[fd-settle] the acceptance case: value at maturity, and the XIRR settled and unsettled");
{
  near(fdValueOn(fd(), [opening], "2026-01-01")!, 116664.6, 1e-6, "value at maturity: 100,000 x 1.08^(731/365) = 116,664.60");
  near(fdValueOn(fd(), [opening], "2026-06-01")!, MATURITY_VALUE, 1e-9, "after maturity the value stays at the maturity value");
  // 2024-01-01 to 2025-01-01 is 366 days: 100,000 x 1.08^(366/365) = 108,022.77.
  near(fdValueOn(fd(), [opening], "2025-01-01")!, 108022.77, 1e-6, "value on 2025-01-01: 108,022.77");
  eq(fdValueOn(fd(), [opening, { ...opening, id: "o2", date: "2025-06-01" }], "2025-01-01") !== null, true, "a deposit after the date is ignored");
  near(fdValueOn(fd(), [opening, { ...opening, id: "o2", date: "2025-06-01" }], "2025-01-01")!, 108022.77, 1e-6, "…so the value on the date is the first deposit's alone");

  // Unsettled, the FD's value freezes at maturity but the XIRR keeps counting days, so it shrinks:
  // (116,665 / 100,000)^(365/912) - 1 = 6.36% on 2026-07-01 (912 days), and ^(365/1096) = 5.27%
  // on 2027-01-01 (1,096 days).
  const unsettled = (asOf: string): number => holdingXirr(withFdAccrual(fd(), [opening], asOf), { asOf })!;
  near(unsettled("2026-07-01"), Math.pow(MATURITY_VALUE / 100000, 365 / 912) - 1, 1e-6, "unsettled after six months: 6.36%");
  near(unsettled("2026-07-01"), 0.0636, 1e-3, "…which is 6.36%");
  near(unsettled("2027-01-01"), 0.0527, 1e-3, "unsettled after a year: 5.27%");

  // Settled on maturity for 116,665: flows -100,000 on 2024-01-01 and +116,665 on 2026-01-01.
  // XIRR = (1.16665)^(365/731) - 1 = 8.0002%, and no later date changes it.
  const sale: HoldingEvent = { id: "s1", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116665, closes: true };
  const settled = [opening, sale];
  ok(isClosed(settled), "a closing sale closes an amount-only deposit");
  eq(closingSale(settled)?.id, "s1", "closingSale finds it");
  const x1 = holdingXirr(withFdAccrual(fd({ archived: true }), settled, "2026-07-01"), { asOf: "2026-07-01" })!;
  const x2 = holdingXirr(withFdAccrual(fd({ archived: true }), settled, "2030-01-01"), { asOf: "2030-01-01" })!;
  near(x1, Math.pow(1.16665, 365 / 731) - 1, 1e-9, "settled: XIRR (1.16665)^(365/731) - 1");
  near(x1, 0.08, 1e-4, "…which is 8.00%");
  near(x2, x1, 1e-12, "and it doesn't shrink on later dates");
  const pnl = holdingPnl(settled);
  eq(pnl.value, null, "a settled deposit has no value left (its money moved)");
  near(pnl.absoluteGain!, 16665, 1e-12, "gain: 116,665 - 100,000 = 16,665");

  // Portfolio return keeps it (BUG-10: settling used to drop it entirely).
  const events = new Map([["FD", settled]]);
  const r = portfolioReturn([fd({ archived: true })], events, "INR", inrAt, "2027-01-01");
  near(r.xirr!, x1, 1e-9, "portfolio return includes the settled deposit at its realized 8.00%");
  near(r.absoluteGain!, 16665, 1e-12, "and its gain of 16,665");
  eq(r.value, 0, "and adds nothing to the portfolio's current value");
  eq(r.included, 1, "it counts as an included holding");
}

section("[fd-settle] which settled holdings count in returns");
{
  const sale: HoldingEvent = { id: "s1", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116665, closes: true };
  eq(countsInReturns(fd(), [opening]), true, "a deposit still held counts");
  eq(countsInReturns(fd({ archived: true }), [opening]), false, "settled with no sale: out (its accrual would be a value it no longer has)");
  eq(countsInReturns(fd({ archived: true }), [opening, sale]), true, "settled with its closing sale: in");
  eq(countsInReturns(fd({ archived: true }), [opening, { ...sale, closes: undefined }]), false, "a sale not marked as closing doesn't close an amount-only deposit");
  // A wallet holding the user stopped tracking stays out even when sold out, as before.
  const wallet: Holding = { id: "W", name: "Token", personId: "p1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", archived: true };
  const soldOut: HoldingEvent[] = [
    { id: "b", holdingId: "W", date: "2025-01-01", type: "buy", units: 2, price: 50 },
    { id: "s", holdingId: "W", date: "2025-06-01", type: "sell", units: 2, price: 60 },
  ];
  ok(isClosed(soldOut), "(the wallet holding is sold out)");
  eq(countsInReturns(wallet, soldOut), false, "an archived holding that isn't a deposit stays out");
  // Money put back in after the closing sale reopens the position.
  const reopened = [opening, sale, { ...opening, id: "o2", date: "2026-02-01", type: "buy" as const }];
  eq(closingSale(reopened), undefined, "a deposit after the closing sale reopens it");
  eq(isClosed(reopened), false, "…so it isn't closed");
  // holdingNativeFlows applies the same rule: the unsettled archived one isn't even counted in total.
  const nf = holdingNativeFlows(
    [fd({ id: "A", archived: true }), fd({ id: "B", archived: true })],
    new Map([
      ["A", [{ ...opening, holdingId: "A" }]],
      ["B", [{ ...opening, holdingId: "B" }, { ...sale, holdingId: "B" }]],
    ]),
    "2027-01-01",
  );
  eq(nf.included.map((x) => x.holding.id).join(), "B", "only the deposit with its closing sale is included");
  eq(nf.total, 1, "and the other isn't counted in the total either");
}

section("[fd-settle] total return: the money arriving in the account is not new money");
{
  // Settled on 2026-01-01 into a bank account that earns nothing. Holding flows: -100,000 on
  // 2024-01-01 and +116,665 on 2026-01-01. Account flows: the credit is -116,665 on 2026-01-01
  // and the balance +116,665 at the end. The two 2026-01-01 flows cancel, leaving -100,000 on
  // 2024-01-01 and +116,665 on 2027-01-01 (1,096 days): (1.16665)^(365/1096) - 1 = 5.27%.
  const credit = txn({ excludeFromReports: true });
  const sale: HoldingEvent = { id: "s1", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116665, closes: true, txnId: "t1" };
  const r = totalReturn([fd({ archived: true })], new Map([["FD", [opening, sale]]]), [bank], [credit], "INR", inrAt, "2027-01-01");
  near(r.xirr!, Math.pow(1.16665, 365 / 1096) - 1, 1e-6, "total return: 5.27%, the 2026 flows cancel");
  near(r.value, 116665, 1e-12, "value: the bank balance only");
  // Before the fix the deposit was left out, so the credit read as 116,665 of new money with no
  // gain on it: 0%.
  const old = totalReturn([fd({ archived: true })], new Map([["FD", [opening]]]), [bank], [credit], "INR", inrAt, "2027-01-01");
  near(old.xirr ?? 0, 0, 1e-9, "(without the sale it is the old 0%: the interest vanished)");
}

section("[fd-settle] total return: a credit in another currency cancels the sale at any rate");
{
  // A 1,000 USD deposit opened 2024-01-01, settled 2025-01-01 into a rupee account: 91,300 INR
  // arrived at 83 INR per USD, so the sale is 91,300 / 83 = 1,100 USD. The returns convert at
  // 85 INR per USD every day (a different rate from the bank's). The holding's flows are then
  // -85,000 and +93,500 INR; the credit must convert as -1,100 USD = -93,500 INR, not -91,300,
  // or 2,200 INR of gain that never happened appears. Left: -85,000 on 2024-01-01 and the
  // balance +91,300 on 2025-01-01 (366 days): (91,300 / 85,000)^(365/366) - 1.
  const usdFd = fd({ currency: "USD", archived: true, fd: { ratePct: 10, compounding: "annually", maturityDate: "2025-01-01" } });
  const open: HoldingEvent = { id: "o", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 1000 };
  const credit = txn({ date: "2025-01-01", amount: 91300, excludeFromReports: true });
  const sale: HoldingEvent = {
    id: "s",
    holdingId: "FD",
    date: "2025-01-01",
    type: "sell",
    amount: 91300 / 83,
    closes: true,
    txnId: "t1",
    received: { amount: 91300, currency: "INR", rate: 83 },
  };
  const events = new Map([["FD", [open, sale]]]);
  const credits = settlementCredits([usdFd], events);
  near(credits.get("t1")!.amount, 1100, 1e-12, "settlementCredits: 91,300 / 83 = 1,100 USD");
  eq(credits.get("t1")!.currency, "USD", "in the deposit's currency");
  const at85: FxTable = { base: "INR", rates: { INR: 1, USD: 1 / 85 } };
  const r = totalReturn([usdFd], events, [bank], [credit], "INR", () => at85, "2025-01-01");
  near(r.xirr!, Math.pow(91300 / 85000, 365 / 366) - 1, 1e-6, "total return: (91,300/85,000)^(365/366) - 1, no phantom gain");
  // A same-currency settlement needs no conversion: nothing is recorded for it.
  eq(settlementCredits([fd({ archived: true })], new Map([["FD", [opening, { id: "s", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 1, closes: true, txnId: "t1" } as HoldingEvent]]])).size, 0, "same currency: no entry");
}

section("[fd-settle] settle date: default and limits");
{
  eq(defaultSettleDate(fd(), [opening], TODAY), "2026-01-01", "maturity passed: the maturity date");
  eq(defaultSettleDate(fd({ fd: { ratePct: 8, compounding: "annually", maturityDate: "2027-06-01" } }), [opening], TODAY), TODAY, "maturity ahead: today");
  eq(defaultSettleDate(fd({ fd: { ratePct: 8, compounding: "annually" } }), [opening], TODAY), TODAY, "no maturity: today");
  eq(settleDateError("2026-01-01", [opening], TODAY), undefined, "the maturity date is fine");
  eq(settleDateError(TODAY, [opening], TODAY), undefined, "today is fine");
  ok(settleDateError("2026-12-14", [opening], TODAY) !== undefined, "tomorrow is refused");
  ok(settleDateError("2023-12-31", [opening], TODAY) !== undefined, "before the deposit started is refused");
  ok(settleDateError("2024-06-01", [opening, { ...opening, id: "o2", date: "2024-07-01", type: "buy" }], TODAY) !== undefined, "before a later top-up is refused");
  ok(settleDateError("2026-02-30", [opening], TODAY) !== undefined, "an impossible date is refused");
  // A top-up after maturity: settling on the maturity date would come before it, so today.
  eq(defaultSettleDate(fd(), [opening, { ...opening, id: "o3", date: "2026-02-01", type: "buy" }], TODAY), TODAY, "topped up after maturity: today");
  // The cent tolerance is a cent, not a rupee: 1 short is a rest of 1.
  eq(renewRest(116665, [{ amount: 116664 }]), 1, "a rupee short is a rest");
}

section("[fd-settle] Record maturity: offered only when the maturity date can be the settle date");
{
  const due = (maturityDate?: string) => fd({ fd: { ratePct: 8, compounding: "annually", maturityDate } });
  // TODAY is 2026-12-13; the deposit (opening) started 2024-01-01.
  eq(maturityToRecord(due("2026-01-01"), [opening], TODAY), "2026-01-01", "matured in January: that date");
  eq(maturityToRecord(due(TODAY), [opening], TODAY), TODAY, "maturing today: today is the maturity date");
  eq(maturityToRecord(due("2026-12-14"), [opening], TODAY), null, "maturing tomorrow: not yet");
  eq(maturityToRecord(due(), [opening], TODAY), null, "no maturity date: nothing to record");
  eq(maturityToRecord(due("2026-02-30"), [opening], TODAY), null, "an impossible date: nothing to record");
  eq(maturityToRecord(fd({ fd: undefined }), [opening], TODAY), null, "not a deposit: nothing to record");
  // Money added after the maturity date: settling on the maturity date would come before it.
  const topUp: HoldingEvent = { ...opening, id: "o4", date: "2026-02-01", type: "buy" };
  eq(maturityToRecord(due("2026-01-01"), [opening, topUp], TODAY), null, "topped up after maturity: not offered");
  // Added on the maturity date itself: settling that day is allowed (settleDateError agrees).
  const sameDay: HoldingEvent = { ...opening, id: "o5", date: "2026-01-01", type: "buy" };
  eq(maturityToRecord(due("2026-01-01"), [opening, sameDay], TODAY), "2026-01-01", "topped up on the maturity date: still offered");
  eq(settleDateError("2026-01-01", [opening, sameDay], TODAY), undefined, "and that date is a valid settle date");
  // A valuation or a dividend after maturity is not money put in.
  const later: HoldingEvent[] = [opening, { id: "v", holdingId: "FD", date: "2026-06-01", type: "valuation", amount: 1 }];
  eq(maturityToRecord(due("2026-01-01"), later, TODAY), "2026-01-01", "a later valuation doesn't block it");
  // Whenever it is offered, the dialog starts at that same date.
  for (const [h, ev] of [[due("2026-01-01"), [opening]], [due(TODAY), [opening]], [due("2026-01-01"), [opening, sameDay]]] as const) {
    eq(defaultSettleDate(h, ev, TODAY), maturityToRecord(h, ev, TODAY), `dialog starts at the maturity date (${h.fd?.maturityDate})`);
  }
}

section("[fd-settle] withdraw: the sale, the entry, the archive");
{
  seq = 0;
  const req: SettleRequest = { mode: "withdraw", date: "2026-01-01", accountId: "BANK", amount: 115000, rate: 1 };
  const plan = planSettle(req, ctx(), tools());
  eq(plan.holding.archived, true, "the deposit is archived");
  eq(plan.holding.name, "Bank FD", "and otherwise unchanged");
  eq(plan.sale.type, "sell", "a sale is recorded");
  eq(plan.sale.closes, true, "that ends the position");
  eq(plan.sale.date, "2026-01-01", "dated the settle date");
  eq(plan.sale.amount, 115000, "for the amount received (after tax: 116,665 less 1,665 TDS)");
  eq(plan.sale.received, undefined, "same currency: no rate recorded");
  eq(plan.txn?.date, "2026-01-01", "the bank entry gets the settle date, not today");
  eq(plan.txn?.amount, 115000, "the bank entry is the amount received");
  eq(plan.txn?.currency, "INR", "in the account's currency");
  eq(plan.txn?.excludeFromReports, true, "left out of income reports");
  eq(plan.txn?.personId, "p1", "owned by the deposit's owner");
  eq(plan.txn?.note, "FD settled: Bank FD", "with the usual note");
  eq(plan.sale.txnId, plan.txn?.id, "the sale names the entry");
  eq(plan.newHoldings.length + plan.newEvents.length, 0, "no new deposits");
}

section("[fd-settle] withdraw into another currency records the rate");
{
  // 1,400 USD arrived at 0.012 USD per rupee: the sale is 1,400 / 0.012 = 116,666.67 INR.
  const plan = planSettle({ mode: "withdraw", date: "2026-01-01", accountId: "USDB", amount: 1400, rate: 0.012 }, ctx(), tools());
  near(plan.sale.amount!, 116666.6667, 1e-9, "sale = 1,400 / 0.012 rupees");
  eq(plan.sale.received?.amount, 1400, "what arrived is kept");
  eq(plan.sale.received?.currency, "USD", "with its currency");
  eq(plan.sale.received?.rate, 0.012, "and the rate used");
  eq(plan.txn?.currency, "USD", "the entry is in the account's currency");
  near(crossRate("INR", "USD", { base: "USD", rates: { USD: 1, INR: 80 } })!, 1 / 80, 1e-12, "crossRate: 1 INR = 1/80 USD when 1 USD = 80 INR");
  eq(crossRate("INR", "EUR", { base: "USD", rates: { USD: 1, INR: 80 } }), null, "no rate: null");
}

section("[fd-settle] withdraw: refused inputs");
{
  const base: SettleRequest = { mode: "withdraw", date: "2026-01-01", accountId: "BANK", amount: 115000, rate: 1 };
  const errs = (r: Partial<Extract<SettleRequest, { mode: "withdraw" }>>, c: Partial<SettleContext> = {}) => settleErrors({ ...base, ...r } as SettleRequest, ctx(c));
  eq(Object.keys(errs({})).length, 0, "a good request has no errors");
  ok(errs({ accountId: "NOPE" }).account !== undefined, "missing account");
  ok(errs({ accountId: "CARD" }).account !== undefined, "a credit card can't take the money");
  ok(errs({ amount: 0 }).amount !== undefined, "zero amount");
  ok(errs({ amount: Number.NaN }).amount !== undefined, "no amount");
  ok(errs({ amount: Number.POSITIVE_INFINITY }).amount !== undefined, "infinite amount");
  ok(errs({ rate: 83 }).rate !== undefined, "a rate other than 1 for the same currency");
  ok(errs({ accountId: "USDB", rate: 0 }).rate !== undefined, "no rate for another currency");
  ok(errs({ date: "2027-01-01" }).date !== undefined, "a future date");
  ok(errs({}, { holding: fd({ archived: true }) }).form !== undefined, "already settled");
  ok(errs({}, { holding: fd({ fd: undefined }) }).form !== undefined, "not a deposit");
  let threw = false;
  try {
    planSettle({ ...base, amount: -5 }, ctx(), tools());
  } catch {
    threw = true;
  }
  ok(threw, "planSettle throws on a refused request");
}

section("[fd-settle] item 4: matching a credit already recorded");
{
  // Expected 100,000. The window is 30 days either side and 90% to 101% of it.
  const t = (id: string, date: string, amount: number, over: Partial<Transaction> = {}): Transaction => txn({ id, date, amount, ...over });
  const all = [
    t("in-low", "2026-01-05", 90000),
    t("in-high", "2026-01-05", 101000),
    t("out-low", "2026-01-05", 89999),
    t("out-high", "2026-01-05", 101001),
    t("in-30", "2026-01-31", 99000),
    t("out-31", "2026-02-01", 99000),
    t("in-before", "2025-12-02", 99500),
    t("exact", "2026-01-03", 100000),
    t("expense", "2026-01-01", 100000, { type: "expense" }),
    t("other-acc", "2026-01-01", 100000, { accountId: "USDB" }),
    t("not-in-balance", "2026-01-01", 100000, { excludeFromBalance: true }),
    t("taken", "2026-01-01", 100000),
  ];
  const got = creditCandidates("BANK", all, new Set(["taken"]), "2026-01-01", 100000).map((x) => x.id);
  // Off by: exact 0, in-before 500, in-high 1,000 (4 days away), in-30 1,000 (30 days), in-low 10,000.
  eq(got.join(), "exact,in-before,in-high,in-30,in-low", "inside the window, closest amount first, then closest date");
  eq(creditCandidates("BANK", all, new Set(), "2026-01-01", 0).length, 0, "no expected amount: no candidates");
  const owners = [t("mine", "2026-01-01", 100000), t("shared", "2026-01-01", 100000, { personId: "shared" }), t("theirs", "2026-01-01", 100000, { personId: "p2" })];
  eq(creditCandidates("BANK", owners, new Set(), "2026-01-01", 100000, "p1").map((x) => x.id).sort().join(), "mine,shared", "with an owner: theirs and shared entries, not another person's");
  eq(linkedTxnIds([{ id: "s", holdingId: "X", date: "2026-01-01", type: "sell", txnId: "abc" }, opening]).has("abc"), true, "linkedTxnIds reads sales' entries");

  // Linking: no new entry; the picked one is flagged and named on the sale.
  const credit = t("c1", "2026-01-04", 114999, { note: "Interest and principal" });
  const c = ctx({ transactions: [credit] });
  const plan = planSettle({ mode: "withdraw", date: "2026-01-04", accountId: "BANK", amount: 114999, rate: 1, linkTxnId: "c1" }, c, tools());
  eq(plan.txn?.id, "c1", "the linked entry is the one updated, no new one");
  eq(plan.txn?.excludeFromReports, true, "it is now left out of income reports");
  eq(plan.txn?.note, "Interest and principal", "and otherwise kept as it was");
  eq(plan.sale.txnId, "c1", "the sale names it");
  eq(plan.sale.amount, 114999, "the sale is its amount");
  eq(plan.sale.date, "2026-01-04", "on its date");
  ok(settleErrors({ mode: "withdraw", date: "2026-01-01", accountId: "BANK", amount: 114999, rate: 1, linkTxnId: "c1" }, c).link !== undefined, "a link with another date is refused");
  ok(settleErrors({ mode: "withdraw", date: "2026-01-04", accountId: "BANK", amount: 115000, rate: 1, linkTxnId: "c1" }, c).link !== undefined, "a link with another amount is refused");
  const linkTo = (over: Partial<Transaction>, accountId = "BANK") =>
    settleErrors({ mode: "withdraw", date: "2026-01-04", accountId, amount: 114999, rate: 1, linkTxnId: "c1" }, ctx({ transactions: [{ ...credit, ...over }] })).link;
  ok(linkTo({ type: "expense" }) !== undefined, "a link to an expense is refused");
  ok(linkTo({ accountId: "OTHER" }) !== undefined, "a link to another account's entry is refused");
  ok(linkTo({ excludeFromBalance: true }) !== undefined, "a link to an entry left out of the balance is refused");
  ok(linkTo({ personId: "p2" }) !== undefined, "a link to another person's entry is refused");
  eq(linkTo({ personId: "shared" }), undefined, "a shared entry can be linked");
  // A shared deposit can pay into one person's account.
  const sharedCtx = (over: Partial<Transaction>) =>
    settleErrors({ mode: "withdraw", date: "2026-01-04", accountId: "BANK", amount: 114999, rate: 1, linkTxnId: "c1" }, ctx({ holding: fd({ personId: "shared" }), transactions: [{ ...credit, ...over }] })).link;
  eq(sharedCtx({ personId: "p2" }), undefined, "a shared deposit: a named person's entry can be linked");
  eq(creditCandidates("BANK", owners, new Set(), "2026-01-01", 100000, "shared").map((x) => x.id).sort().join(), "mine,shared,theirs", "a shared deposit: every owner's entry is offered");
  const takenCtx = ctx({ transactions: [credit], allEvents: [opening, { id: "s", holdingId: "OTHER", date: "2026-01-04", type: "sell", txnId: "c1" }] });
  ok(settleErrors({ mode: "withdraw", date: "2026-01-04", accountId: "BANK", amount: 114999, rate: 1, linkTxnId: "c1" }, takenCtx).link !== undefined, "an entry tied to another deposit is refused");
  // Linking into another currency: the rate converts the entry's amount.
  const usdCredit = t("u1", "2026-01-04", 1380, { accountId: "USDB", currency: "USD" });
  const p2 = planSettle({ mode: "withdraw", date: "2026-01-04", accountId: "USDB", amount: 1380, rate: 0.012, linkTxnId: "u1" }, ctx({ transactions: [usdCredit] }), tools());
  near(p2.sale.amount!, 115000, 1e-9, "1,380 USD / 0.012 = 115,000 INR");
  eq(p2.sale.received?.amount, 1380, "the entry's amount is recorded as received");
}

section("[fd-settle] item 3: renew into new deposits, with a rest");
{
  seq = 0;
  // Payout 116,665 into 60,000 and 50,000: rest 116,665 - 110,000 = 6,665 to the bank.
  const deposit = (name: string, amount: number, startDate = "2026-01-01") => ({
    name,
    amount,
    ratePct: 7.5,
    compounding: "quarterly" as const,
    startDate,
    maturityDate: "2027-01-01",
  });
  const req: SettleRequest = {
    mode: "renew",
    date: "2026-01-01",
    payout: 116665,
    deposits: [deposit("Bank FD (renewed 1)", 60000), deposit("Bank FD (renewed 2)", 50000, "2026-01-03")],
    rest: { accountId: "BANK", rate: 1 },
  };
  eq(renewRest(116665, req.deposits), 6665, "rest: 116,665 - 60,000 - 50,000 = 6,665");
  const plan = planSettle(req, ctx(), tools());
  eq(plan.holding.archived, true, "the old deposit is archived");
  eq(plan.sale.amount, 116665, "its sale is the whole payout");
  eq(plan.sale.closes, true, "and ends it");
  eq(plan.newHoldings.length, 2, "two new deposits");
  const [a, b] = plan.newHoldings;
  eq(`${a.personId}|${a.accountId}|${a.currency}|${a.assetClass}|${a.incomeMode}`, "p1|BANK|INR|debt|accumulating", "they keep the owner, account, currency, class and interest mode");
  eq(a.fd?.ratePct, 7.5, "with the new rate");
  eq(a.fd?.maturityDate, "2027-01-01", "and maturity");
  eq(a.archived, undefined, "and are active");
  eq(b.name, "Bank FD (renewed 2)", "named as typed");
  eq(plan.newEvents.map((e) => `${e.holdingId === a.id ? "a" : "b"}:${e.type}:${e.date}:${e.amount}`).join(), "a:opening:2026-01-01:60000,b:opening:2026-01-03:50000", "each opens with its amount on its start date");
  eq(plan.txn?.amount, 6665, "the rest is credited to the bank");
  eq(plan.txn?.excludeFromReports, true, "left out of income reports");
  eq(plan.sale.txnId, plan.txn?.id, "and named on the sale");

  // Total return over the renewal: -100,000 on 2024-01-01; on 2026-01-01 the sale +116,665, the
  // new deposit -60,000 and the rest's credit -6,665; on 2026-01-03 -50,000. Those sum to 0 over
  // the two days, so net worth doesn't dip and no new money appears.
  const sumOnRenewal = 116665 - 60000 - 6665 - 50000;
  eq(sumOnRenewal, 0, "(hand check: the renewal's flows sum to zero)");

  // Within a cent the parts count as equal; more than the payout is refused; a rest needs an account.
  eq(renewRest(116665, [{ amount: 116664.995 }]), 0, "a difference under a cent is no rest");
  const noRest = planSettle({ ...req, deposits: [deposit("X", 116664.99)], rest: undefined }, ctx(), tools());
  eq(noRest.txn, undefined, "no rest: no entry");
  ok(settleErrors({ ...req, deposits: [deposit("X", 120000)] }, ctx()).rest !== undefined, "deposits over the payout are refused");
  ok(settleErrors({ ...req, rest: undefined }, ctx()).rest !== undefined, "a rest with no account is refused");
  ok(settleErrors({ ...req, deposits: [] }, ctx()).form !== undefined, "no new deposit is refused");
  const bad = settleErrors({ ...req, deposits: [deposit("", 60000, "2025-12-31"), { ...deposit("Y", 50000), maturityDate: "2026-01-01" }] }, ctx());
  ok(bad.deposits?.[0]?.name !== undefined, "a deposit needs a name");
  ok(bad.deposits?.[0]?.startDate !== undefined, "a deposit can't start before the settle date");
  ok(bad.deposits?.[1]?.maturityDate !== undefined, "maturity must be after the start");
  ok(settleErrors({ ...req, deposits: [deposit("Z", 116665, "2026-12-14")], rest: undefined }, ctx()).deposits?.[0]?.startDate !== undefined, "a deposit can't start in the future");
  // A rest paid into another currency: 6,665 x 0.012 = 79.98 USD.
  const usdRest = planSettle({ ...req, rest: { accountId: "USDB", rate: 0.012 } }, ctx(), tools());
  eq(usdRest.txn?.amount, 79.98, "rest in dollars: 6,665 x 0.012 = 79.98");
  eq(usdRest.sale.received?.rate, 0.012, "the rate is recorded on the sale");
  eq(usdRest.sale.amount, 116665, "the sale is still the whole payout");
}

section("[fd-settle] repair: settled deposits with no sale");
{
  const old = fd({ archived: true });
  const other = fd({ id: "FD2", name: "Bank FD", personId: "p2", archived: true, fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" } });
  const renewedOld = fd({ id: "FD3", name: "Old renewal", archived: true });
  const open = (holdingId: string): HoldingEvent => ({ ...opening, id: `o-${holdingId}`, holdingId });
  const events = new Map([
    ["FD", [open("FD")]],
    ["FD2", [open("FD2")]],
    ["FD3", [open("FD3")]],
  ]);
  const all = [...events.values()].flat();
  const txns = [
    txn({ id: "near", date: "2026-01-02", note: "FD settled: Bank FD" }),
    txn({ id: "far", date: "2026-03-01", note: "FD settled: Bank FD" }),
    txn({ id: "wrong-owner", date: "2026-01-01", personId: "p9", note: "FD settled: Bank FD" }),
  ];
  const got = repairCandidates([old, other, renewedOld, fd({ id: "LIVE" })], events, txns, [bank], all, TODAY, inrAt);
  eq(got.map((c) => c.holding.id).sort().join(), "FD,FD2,FD3", "only archived deposits with no sale are listed");
  const first = got.find((c) => c.holding.id === "FD")!;
  eq(first.txn?.id, "near", "matched by note and owner, the entry closest to maturity");
  eq(first.amount, 116665, "sale amount: the entry's");
  // The old settle dated the entry the day it was pressed; the deposit matured on 2026-01-01,
  // before the entry, so the sale suggests the maturity date.
  eq(first.date, "2026-01-01", "the entry came after maturity: dated the maturity day");
  const second = got.find((c) => c.holding.id === "FD2")!;
  eq(second.txn, undefined, "another owner's entry is not matched");
  const third = got.find((c) => c.holding.id === "FD3")!;
  eq(third.txn, undefined, "a renewal with no entry has none");
  eq(third.date, "2026-01-01", "it suggests the maturity date");
  near(third.amount!, MATURITY_VALUE, 1e-9, "and the value then");
  eq(repairCandidates([old], events, txns, [bank], [...all, { id: "s", holdingId: "X", date: "2026-01-02", type: "sell", txnId: "near" }], TODAY, inrAt)[0]?.txn?.id, "far", "an entry tied elsewhere is skipped");

  const c = ctx({ holding: old, events: [open("FD")], allEvents: all, transactions: txns });
  const fixed = planRepairSale({ date: "2026-01-01", amount: Number.NaN, txnId: "near", rate: 1 }, c, tools());
  eq(fixed.sale.date, "2026-01-01", "with the entry: the date given");
  eq(fixed.sale.amount, 116665, "and its amount");
  eq(fixed.sale.closes, true, "the sale ends the position");
  eq(fixed.sale.txnId, "near", "and names the entry");
  eq(fixed.txn?.excludeFromReports, true, "the entry is flagged out of reports if it wasn't");
  const flagged = planRepairSale({ date: "2026-01-02", amount: 0, txnId: "near", rate: 1 }, ctx({ ...c, transactions: [{ ...txns[0], excludeFromReports: true }] }), tools());
  eq(flagged.txn, undefined, "already flagged: the entry isn't rewritten");
  const typed = planRepairSale({ date: "2026-01-01", amount: 116665 }, ctx({ holding: renewedOld, events: [open("FD3")], allEvents: all }), tools());
  eq(`${typed.sale.date}|${typed.sale.amount}|${typed.sale.txnId}`, "2026-01-01|116665|undefined", "without an entry: the typed date and amount");
  ok(repairError({ date: "2026-01-01", amount: 1 }, ctx({ holding: fd() })) !== undefined, "a deposit still held is refused");
  const closed: HoldingEvent = { id: "s", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 1, closes: true };
  ok(repairError({ date: "2026-01-01", amount: 1 }, ctx({ holding: old, events: [open("FD"), closed] })) !== undefined, "one with a settlement sale already is refused");
  const part: HoldingEvent = { id: "p", holdingId: "FD", date: "2025-06-01", type: "sell", amount: 20000 };
  eq(repairError({ date: "2025-05-31", amount: 1 }, ctx({ holding: old, events: [open("FD"), part] })), "There's a sale on 01/06/2025, so the settlement can't come before it", "with a part withdrawal on record: not before it");
  eq(repairError({ date: "2026-01-01", amount: 1 }, ctx({ holding: old, events: [open("FD"), part] })), undefined, "on or after it: fine");
  ok(repairError({ date: "2026-01-01", amount: 0 }, ctx({ holding: old })) !== undefined, "a zero amount is refused");
  ok(repairError({ date: "2023-01-01", amount: 5 }, ctx({ holding: old })) !== undefined, "a date before the deposit is refused");
  ok(repairError({ date: "2026-01-03", amount: Number.NaN, txnId: "near", rate: 1 }, c) !== undefined, "a sale after the money arrived is refused");
  // An entry that came before maturity (settled early) keeps its own date.
  const early = repairCandidates([old], events, [txn({ id: "early", date: "2025-12-01", note: "FD settled: Bank FD" })], [bank], all, TODAY, inrAt)[0];
  eq(early.date, "2025-12-01", "settled early: dated the entry's day");
  // The entry's checks: not left out of the balance, not another person's, inside the dates.
  const only = (t: Transaction) => repairCandidates([old], events, [t], [bank], all, TODAY, inrAt)[0]?.txn?.id;
  eq(only(txn({ id: "x", note: "FD settled: Bank FD", excludeFromBalance: true })), undefined, "an entry left out of the balance isn't matched");
  eq(only(txn({ id: "x", date: "2023-06-01", note: "FD settled: Bank FD" })), undefined, "an entry before the deposit isn't matched");
  eq(only(txn({ id: "x", date: "2026-12-14", note: "FD settled: Bank FD" })), undefined, "an entry in the future isn't matched");
  eq(only(txn({ id: "x", note: "FD settled: Bank FD", accountId: "GONE" })), undefined, "an entry on a missing account isn't matched");
  // Two deposits with the same name can't both claim one entry.
  const twin = fd({ id: "TWIN", archived: true });
  const twins = repairCandidates([old, twin], new Map([...events, ["TWIN", [open("TWIN")]]]), [txns[0]], [bank], all, TODAY, inrAt);
  eq(twins.filter((x) => x.txn?.id === "near").length, 1, "one entry, one deposit");
  ok(repairError({ date: "2026-01-02", amount: 1, txnId: "w", rate: 1 }, ctx({ holding: old, events: [open("FD")], transactions: [txn({ id: "w", personId: "p9" })] })) !== undefined, "another person's entry is refused");
  ok(repairError({ date: "2026-01-01", amount: 1, txnId: "w", rate: 1 }, ctx({ holding: old, events: [open("FD")], transactions: [txn({ id: "w", excludeFromBalance: true })] })) !== undefined, "an entry left out of the balance is refused");
  // From an entry in dollars: 1,400 USD at 0.012 USD per rupee is 1,16,666.67 INR.
  const usdRepair = planRepairSale(
    { date: "2026-01-01", amount: Number.NaN, txnId: "u", rate: 0.012 },
    ctx({ holding: old, events: [open("FD")], transactions: [txn({ id: "u", accountId: "USDB", currency: "USD", amount: 1400 })] }),
    tools(),
  );
  near(usdRepair.sale.amount!, 1400 / 0.012, 1e-9, "repair from a dollar entry: 1,400 / 0.012");
  eq(usdRepair.sale.received?.amount, 1400, "and records what arrived");
}

section("[fd-settle] review fixes: older copies, payout renewals, small rests, edited entries");
{
  seq = 0;
  // An older copy edits the closing sale. Its form rebuilds the event from what it knows, so
  // `closes`, `txnId`, `received` and `note` are gone (the same as keptSaleFields() giving nothing).
  const settled = planSettle({ mode: "withdraw", date: "2026-01-01", accountId: "BANK", amount: 116665, rate: 1 }, ctx(), tools());
  const olderEdit: HoldingEvent = { ...settled.sale, ...{ closes: undefined, txnId: undefined, received: undefined, note: undefined } };
  const h = settled.holding;
  eq(countsInReturns(h, [opening, olderEdit]), false, "after the older copy's edit the deposit leaves the returns");
  const offered = repairCandidates([h], new Map([["FD", [opening, olderEdit]]]), [], [bank], [opening, olderEdit], TODAY, inrAt);
  eq(offered[0]?.sale?.id, olderEdit.id, "it is offered for repair, as a sale to mark");
  const marked = planMarkSale(h, [opening, olderEdit], olderEdit.id);
  eq(marked.closes, true, "marking it ends the position again");
  eq(`${marked.date}|${marked.amount}`, "2026-01-01|116665", "with its date and amount as they were");
  eq(countsInReturns(h, [opening, marked]), true, "and the deposit is back in the returns");
  const reopened: HoldingEvent = { id: "b", holdingId: "FD", date: "2026-02-01", type: "buy", amount: 1000 };
  const putBack = repairCandidates([h], new Map([["FD", [opening, olderEdit, reopened]]]), [], [bank], [], TODAY, inrAt);
  eq(`${putBack.length}|${putBack[0]?.sale?.id}`, "1|undefined", "money put back in after the sale: offered to add a settlement, not to mark that sale");
  ok(markSaleError(h, [opening, olderEdit, reopened], olderEdit.id) !== undefined, "and can't be marked");
  ok(markSaleError(h, [opening, settled.sale], settled.sale.id) !== undefined, "a sale already marked isn't marked again");
  // The current form keeps the fields when a closing sale is corrected; not when it changes type.
  eq(JSON.stringify(keptSaleFields(settled.sale, "sell")), JSON.stringify({ closes: true, txnId: settled.txn!.id, note: "Settled" }), "a corrected sale keeps them");
  eq(JSON.stringify(keptSaleFields(settled.sale, "valuation")), "{}", "a sale turned into something else doesn't");
  eq(JSON.stringify(keptSaleFields(opening, "sell")), "{}", "nothing to keep from a non-sale");

  // Renewing a payout deposit: it doesn't accrue by itself, so it opens with a valuation of its
  // principal and net worth doesn't drop.
  const payout = planSettle(
    {
      mode: "renew",
      date: "2026-01-01",
      payout: 100000,
      deposits: [{ name: "Payout FD", amount: 100000, ratePct: 7, compounding: "quarterly", startDate: "2026-01-01", maturityDate: "2027-01-01" }],
    },
    ctx({ holding: fd({ incomeMode: "payout" }) }),
    tools(),
  );
  eq(payout.newEvents.map((e) => `${e.type}:${e.amount}`).join(), "opening:100000,valuation:100000", "a payout deposit opens with a valuation");
  const newH = payout.newHoldings[0];
  eq(holdingPnl(withFdAccrual(newH, payout.newEvents, "2026-06-01")).value, 100000, "so it is worth its principal");

  // A rest that rounds to nothing in the account's currency is refused: 0.30 INR x 0.012 = 0.0036 USD.
  const tiny: SettleRequest = {
    mode: "renew",
    date: "2026-01-01",
    payout: 100000.3,
    deposits: [{ name: "X", amount: 100000, ratePct: 7, compounding: "quarterly", startDate: "2026-01-01", maturityDate: "2027-01-01" }],
    rest: { accountId: "USDB", rate: 0.012 },
  };
  ok(settleErrors(tiny, ctx()).rest !== undefined, "a rest that rounds to 0.00 is refused");
  eq(settleErrors({ ...tiny, rest: { accountId: "BANK", rate: 1 } }, ctx()).rest, undefined, "the same rest in rupees is fine (0.30)");

  // An edited entry no longer cancels the sale exactly: it converts at the day's rate like any
  // other income, as in the same currency. 91,300 INR at 83 = 1,100 USD; the entry edited to
  // 95,000. Returns at 85 INR per USD. Holding: -85,000 then +93,500. Account: -95,000 in and
  // 95,000 balance. Together: -85,000 on 2024-01-01, then +93,500 - 95,000 + 95,000 = +93,500
  // on 2025-01-01: (93,500 / 85,000)^(365/366) - 1. (Before the fix the entry converted as
  // -93,500 while the balance held 95,000: (95,000 / 85,000)^(365/366) - 1, a phantom 1,500.)
  const usdFd = fd({ currency: "USD", archived: true, fd: { ratePct: 10, compounding: "annually", maturityDate: "2025-01-01" } });
  const open: HoldingEvent = { id: "o", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 1000 };
  const sale: HoldingEvent = { id: "s", holdingId: "FD", date: "2025-01-01", type: "sell", amount: 1100, closes: true, txnId: "t1", received: { amount: 91300, currency: "INR", rate: 83 } };
  const at85: FxTable = { base: "INR", rates: { INR: 1, USD: 1 / 85 } };
  const edited = totalReturn([usdFd], new Map([["FD", [open, sale]]]), [bank], [txn({ date: "2025-01-01", amount: 95000, excludeFromReports: true })], "INR", () => at85, "2025-01-01");
  near(edited.xirr!, Math.pow(93500 / 85000, 365 / 366) - 1, 1e-6, "an edited entry adds new money, not a gain");
}

section("[fd-settle] repair: a part withdrawal is not the settlement");
{
  // 100,000 in; 20,000 taken out on 2025-12-01; settled by the old flow as an 85,000 entry.
  const h = fd({ archived: true });
  const part: HoldingEvent = { id: "e2", holdingId: "FD", date: "2025-12-01", type: "sell", amount: 20000 };
  const evs = [opening, part];
  const entry = txn({ id: "settled", date: "2026-01-05", amount: 85000, note: "FD settled: Bank FD" });
  const got = repairCandidates([h], new Map([["FD", evs]]), [entry], [bank], evs, TODAY, inrAt);
  eq(`${got.length}|${got[0]?.sale?.id}|${got[0]?.txn?.id}|${got[0]?.amount}|${got[0]?.date}`, "1|e2|settled|85000|2026-01-01", "offered with both choices: the sale to mark, and the entry to add as the settlement");
  const asMarked = holdingPnl(evs.map((e) => (e.id === "e2" ? { ...e, closes: true } : e)));
  eq(asMarked.absoluteGain, -80000, "marked, the part withdrawal would read as an 80,000 loss (the dialog says so)");
  const c = ctx({ holding: h, events: evs, allEvents: evs, transactions: [entry] });
  const added = planRepairSale({ date: "2026-01-01", amount: Number.NaN, txnId: "settled", rate: 1 }, c, tools());
  eq(`${added.sale.amount}|${added.sale.closes}|${added.sale.txnId}`, "85000|true|settled", "added: the settlement from the entry");
  const after = [...evs, added.sale];
  eq(countsInReturns(h, after), true, "the deposit is back in the returns");
  eq(holdingPnl(after).absoluteGain, 5000, "gain: 20,000 + 85,000 - 100,000");
  eq(repairCandidates([h], new Map([["FD", after]]), [entry], [bank], after, TODAY, inrAt).length, 0, "and it is no longer listed");
  ok(repairError({ date: "2025-11-30", amount: 1 }, ctx({ holding: h, events: evs })) !== undefined, "a settlement before the part withdrawal is refused");
  const early = fd({ archived: true, fd: { ...h.fd!, maturityDate: "2025-06-01" } });
  eq(defaultRepairDate(early, evs, TODAY), "2025-12-01", "the suggested date moves up to the last sale when maturity came before it");
  const early2 = repairCandidates([early], new Map([["FD", evs]]), [txn({ id: "x", date: "2025-11-01", amount: 85000, note: "FD settled: Bank FD" })], [bank], evs, TODAY, inrAt);
  eq(early2[0]?.txn, undefined, "an entry dated before the part withdrawal isn't matched");
}

section("[fd-settle] repair: a deposit reopened after its settlement");
{
  // Settled on 2025-01-01, money put back in on 2025-03-01, then a plain sale: the old closing sale no longer ends it.
  const h = fd({ archived: true });
  const first: HoldingEvent = { id: "c1", holdingId: "FD", date: "2025-01-01", type: "sell", amount: 106000, closes: true };
  const again: HoldingEvent = { id: "b2", holdingId: "FD", date: "2025-03-01", type: "buy", amount: 50000 };
  const last: HoldingEvent = { id: "s3", holdingId: "FD", date: "2025-09-01", type: "sell", amount: 52000 };
  const evs = [opening, first, again, last];
  const got = repairCandidates([h], new Map([["FD", evs]]), [], [bank], evs, TODAY, inrAt);
  eq(`${got.length}|${got[0]?.sale?.id}`, "1|s3", "listed, with its last sale offered to mark");
  eq(repairError({ date: "2025-09-01", amount: 52000 }, ctx({ holding: h, events: evs })), undefined, "adding a settlement is allowed");
  eq(repairError({ date: "2025-09-01", amount: 52000 }, ctx({ holding: h, events: [opening, first, again, { ...last, closes: true }] })), "This deposit already has a settlement sale", "once the last sale is marked, it is refused");
}

done();
