// Tests for a holding's cash link (domain/cash-link): money a linked holding moves in and out of
// its account. Expected figures are worked out by hand in the comments, never taken from the
// code's output. Run with tsx (see package.json).

import { readFileSync } from "node:fs";
import {
  accountEffect,
  alsoLinkedFrom,
  autoPayoutOf,
  autoPayoutSale,
  autoPayoutState,
  buyPayers,
  buySource,
  cashEffect,
  cashLinkError,
  cashMovements,
  dividendMarked,
  isAutoPayout,
  linkedAccountOn,
  movementCounts,
  savedEffect,
  withAutoPayout,
  withAutoPayouts,
  withPayoutOrAccrual,
} from "../src/features/portfolio/domain/cash-link";
import {
  markSaleLinkedAccount,
  planMarkSale,
  planRepairSale,
  planSettle,
  repairCandidates,
  repairLinkedAccount,
  settleErrors,
  type SettleContext,
} from "../src/features/portfolio/domain/fd-settle";
import { autoPayoutToSave, currentHoldingValue, fdValueOn, holdingPnl, isClosed, isHeld, keptSaleFields, maturityOpen } from "../src/features/portfolio/domain/holdings";
import { balanceBeforeBuy, balanceEffect, balanceOn, laterOn } from "../src/features/portfolio/domain/balance-correction";
import { accountBalances, accountBalancesByPerson, totalReturn } from "../src/features/portfolio/domain/networth";
import type { Account, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { formatDate, formatMoneyExact } from "../src/lib/util/format";
import { accountNameIn, currencyInUse } from "../src/features/portfolio/ui/helpers";
import type { PortfolioState } from "../src/features/portfolio/state/store";
import { entriesSaved, newRestId } from "../src/features/portfolio/domain/sale";
import { done, eq, near, ok, section } from "./_harness";

const INR: FxTable = { base: "INR", rates: { INR: 1, USD: 1 / 85 } };
const inrAt = (): FxTable => INR;

const broker: Account = {
  id: "BRK",
  name: "Broker cash",
  type: "brokerage",
  currency: "INR",
  personId: "p1",
  openingBalance: 100000,
  openingBalanceDate: "2025-01-01",
};
const usdBroker: Account = { id: "USDB", name: "Dollar broker", type: "brokerage", currency: "USD", personId: "p1" };
const card: Account = { id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1" };

const stock = (over: Partial<Holding> = {}): Holding => ({
  id: "EQ",
  name: "Some shares",
  personId: "p1",
  accountId: "BRK",
  assetClass: "equity",
  currency: "INR",
  incomeMode: "payout",
  cashAccountId: "BRK",
  cashLinkFrom: "2025-01-01",
  ...over,
});
const ev = (over: Partial<HoldingEvent> & Pick<HoldingEvent, "id" | "date" | "type">): HoldingEvent => ({ holdingId: "EQ", ...over });
// Before the link starts: the user's own balance already shows it, so it must not move it again.
const before = ev({ id: "b0", date: "2024-12-01", type: "buy", units: 1, price: 900 });
const buy = ev({ id: "b1", date: "2025-02-01", type: "buy", units: 10, price: 1000, fee: 20 }); // out 10,020
const sell = ev({ id: "s1", date: "2025-06-01", type: "sell", units: 5, price: 1200, fee: 10 }); // in 5,990
const div = ev({ id: "d1", date: "2025-07-01", type: "dividend", amount: 300 }); // in 300
const value = ev({ id: "v1", date: "2025-12-31", type: "valuation", amount: 7000 }); // moves nothing
const events = [before, buy, sell, div, value];

section("[cash-link] what each event moves");
{
  eq(cashEffect({}, buy), -10020, "a buy takes 10 x 1,000 + 20 fee out");
  eq(cashEffect({}, sell), 5990, "a sale puts 5 x 1,200 - 10 fee in");
  eq(cashEffect({}, div), 300, "a dividend puts its amount in");
  eq(cashEffect({}, value), 0, "a valuation moves nothing");
  eq(cashEffect({}, { ...sell, txnId: "t9" }), 0, "a sale tied to an entry moves nothing: the entry already put the money in");
  eq(cashEffect({}, ev({ id: "o", date: "2025-01-01", type: "opening", amount: 5000 })), 0, "a share's opening is money from before tracking: nothing");
  eq(
    cashEffect({ fd: { ratePct: 7, compounding: "annually", maturityDate: "2026-01-01" } }, ev({ id: "o", date: "2025-01-01", type: "opening", amount: 5000 })),
    -5000,
    "a fixed deposit's opening comes out of the account",
  );
}

section("[cash-link] movements");
{
  const m = cashMovements([stock()], events, [broker], "2026-12-31");
  eq(m.map((x) => `${x.date}:${x.amount}`).join(" "), "2025-02-01:-10020 2025-06-01:5990 2025-07-01:300", "three movements, oldest first; the buy before the link and the valuation are left out");
  eq(movementCounts(m).get("BRK"), 3, "counted for the account row");
  eq(cashMovements([stock({ archived: true })], events, [broker], "2026-12-31").length, 3, "a sold (archived) holding's money still arrived");
  eq(cashMovements([stock({ cashAccountId: undefined })], events, [broker], "2026-12-31").length, 0, "not linked: nothing");
  eq(cashMovements([stock({ cashLinkFrom: "bad" })], events, [broker], "2026-12-31").length, 0, "a broken start date: nothing");
  eq(cashMovements([stock({ cashAccountId: "USDB" })], events, [broker, usdBroker], "2026-12-31").length, 0, "an account in another currency is ignored, not converted");
  eq(cashMovements([stock({ cashAccountId: "CARD" })], events, [broker, card], "2026-12-31").length, 0, "a card is ignored");
  eq(cashMovements([stock({ cashAccountId: "GONE" })], events, [broker], "2026-12-31").length, 0, "a deleted account is ignored");
  eq(cashMovements([stock({ onchain: { chain: "solana", address: "x" } as Holding["onchain"] })], events, [broker], "2026-12-31").length, 0, "a wallet holding is ignored");
  eq(cashMovements([stock({ cashLinkFrom: "2025-06-01" })], events, [broker], "2026-12-31").length, 2, "events from the start day on count, that day included");
  const nan = ev({ id: "n", date: "2025-03-01", type: "buy", units: Number.NaN, price: 1 });
  eq(cashMovements([stock()], [...events, nan], [broker], "2026-12-31").length, 3, "a broken amount moves nothing");
}

section("[cash-link] the link check");
{
  eq(cashLinkError({ currency: "INR" }, undefined), "Choose the account", "no account");
  ok(cashLinkError({ currency: "INR" }, card) !== undefined, "not a card");
  ok(cashLinkError({ currency: "INR" }, usdBroker) !== undefined, "not another currency");
  ok(cashLinkError({ currency: "INR", onchain: { chain: "solana", address: "x" } as Holding["onchain"] }, broker) !== undefined, "not a wallet holding");
  eq(cashLinkError({ currency: "INR" }, broker), undefined, "a brokerage account in the same currency is fine");
  eq(linkedAccountOn(stock(), [broker], "2024-12-31"), undefined, "before the start day the link doesn't hold");
  eq(linkedAccountOn(stock(), [broker], "2025-01-01")?.id, "BRK", "from the start day it does");
}

section("[cash-link] balances");
{
  const m = cashMovements([stock()], events, [broker], "2026-12-31");
  // 100,000 - 10,020 + 5,990 + 300 = 96,270.
  eq(accountBalances([broker], [], undefined, undefined, m).get("BRK"), 96270, "the account: 100,000 - 10,020 + 5,990 + 300");
  eq(accountBalances([broker], [], undefined, undefined).get("BRK"), 100000, "without the movements, as before");
  // The holding is p2's: the money moved is p2's, the opening balance stays p1's.
  const m2 = cashMovements([stock({ personId: "p2" })], events, [broker], "2026-12-31");
  const byPerson = accountBalancesByPerson([broker], [], undefined, undefined, m2).get("BRK")!;
  eq(`${byPerson.get("p1")}|${byPerson.get("p2")}`, "100000|-3730", "by person: p1 100,000, p2 -10,020 + 5,990 + 300");

  // With interest, a movement counts from its date exactly as an entry of the same amount does.
  const earning: Account = { ...broker, interest: { ratePct: 6, frequency: "monthly" } };
  const asEntries: Transaction[] = [
    { id: "x1", date: "2025-02-01", type: "expense", accountId: "BRK", personId: "p1", amount: 10020, currency: "INR", updatedAt: "" },
    { id: "x2", date: "2025-06-01", type: "income", accountId: "BRK", personId: "p1", amount: 5990, currency: "INR", updatedAt: "" },
    { id: "x3", date: "2025-07-01", type: "income", accountId: "BRK", personId: "p1", amount: 300, currency: "INR", updatedAt: "" },
  ];
  const viaLink = accountBalances([earning], [], inrAt, "2026-01-01", m).get("BRK")!;
  const viaEntries = accountBalances([earning], asEntries, inrAt, "2026-01-01").get("BRK")!;
  near(viaLink, viaEntries, 1e-9, "interest: the same as with the movements typed in as entries");
  ok(viaLink > 96270, "and some interest was earned");
}

section("[cash-link] a dividend whose credit is already an entry (unticked Put it into)");
{
  const marked = { ...div, cashElsewhere: true };
  eq(cashEffect({}, marked), 0, "marked: it moves nothing in the account");
  eq(cashEffect({}, { ...div, cashElsewhere: false }), 300, "a false mark is no mark");
  const m = cashMovements([stock()], [before, buy, sell, marked, value], [broker], "2026-12-31");
  eq(m.map((x) => x.eventId).join(","), "b1,s1", "the movements leave it out");
  // 100,000 - 10,020 + 5,990 = 95,980: the 300 is the entry the bank statement brought in.
  const credit: Transaction = { id: "t1", date: "2025-07-02", type: "income", accountId: "BRK", personId: "p1", amount: 300, currency: "INR", updatedAt: "" };
  eq(accountBalances([broker], [credit], undefined, undefined, m).get("BRK"), 96270, "with the bank's own entry, the 300 counts once: 100,000 - 10,020 + 5,990 + 300");
  // A deposit's interest payout is a dividend too: the same rule.
  const fd = stock({ id: "FD", fd: { ratePct: 7, compounding: "annually", maturityDate: "2027-01-01" } });
  const payout = ev({ id: "d2", holdingId: "FD", date: "2025-08-01", type: "dividend", amount: 1750, cashElsewhere: true });
  eq(cashMovements([fd], [payout], [broker], "2026-12-31").length, 0, "a deposit's interest payout marked the same way moves nothing");
}

section("[cash-link] what a dividend saved from the form is marked");
{
  // Every case of the four inputs, with what the form must store (true = marked, moves nothing).
  const cases: [boolean, boolean, boolean, boolean, boolean, string][] = [
    // boxShown, payIn, touched, wasMarked => marked
    [true, true, false, false, false, "box shown and ticked: goes into the account"],
    [true, true, false, true, false, "box shown ticked on a marked one: the box as shown wins"],
    [true, false, false, false, true, "box shown and unticked: marked"],
    [true, false, true, false, true, "box shown, unticked by the user: marked"],
    [true, true, true, true, false, "box shown, ticked by the user on a marked one: not marked"],
    [false, false, true, false, true, "unticked by the user, then a date before the link hid the box: still marked"],
    [false, true, true, true, false, "ticked by the user, then hidden: the user's tick holds"],
    [false, true, false, true, true, "no box and never touched: an edited marked one keeps its mark"],
    [false, true, false, false, false, "no box and never touched: a new one has no mark"],
    [false, false, false, false, false, "no box and never touched: what was stored decides, not the hidden box"],
  ];
  for (const [boxShown, payIn, touched, wasMarked, want, what] of cases) eq(dividendMarked({ boxShown, payIn, touched, wasMarked }), want, what);
}

section("[cash-link] total return: money moved between a holding and its account cancels");
{
  // 2025-01-01: 100,000 in the account. Everything else moves money between the account and the
  // shares, so on 2026-01-01 (365 days) the whole is 96,270 cash + 7,000 shares = 103,270.
  // XIRR = 103,270 / 100,000 - 1 = 3.27%. The buy before the link is left out of this case.
  const evs = [buy, sell, div, value];
  const m = cashMovements([stock()], evs, [broker], "2026-12-31");
  const r = totalReturn([stock()], new Map([["EQ", evs]]), [broker], [], "INR", inrAt, "2026-01-01", undefined, undefined, undefined, undefined, m);
  near(r.xirr!, 0.0327, 1e-6, "3.27%: what the account started with against what the two hold now");
  near(r.value, 103270, 1e-9, "value: 96,270 cash + 7,000 shares");
  // Unlinked, the buy reads as new money from outside and the cash as untouched, so the figure differs.
  const loose = totalReturn([stock({ cashAccountId: undefined })], new Map([["EQ", evs]]), [broker], [], "INR", inrAt, "2026-01-01");
  ok(Math.abs(loose.xirr! - 0.0327) > 1e-3, "without the link the same records give another figure");
}

section("[cash-link] settling a linked deposit");
{
  const bank: Account = { id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 200000, openingBalanceDate: "2024-01-01" };
  const fd: Holding = {
    id: "FD",
    name: "Bank FD",
    personId: "p1",
    accountId: "BANK",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" },
    cashAccountId: "BANK",
    cashLinkFrom: "2024-01-01",
  };
  const opening: HoldingEvent = { id: "o1", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 100000 };
  const ctx: SettleContext = { holding: fd, events: [opening], allEvents: [opening], accounts: [bank, usdBroker], transactions: [], today: "2026-12-13" };
  let n = 0;
  const tools = { newId: () => `n${++n}`, now: "2026-12-13T10:00:00.000Z", author: "Tester" };

  eq(accountBalances([bank], [], undefined, undefined, cashMovements([fd], [opening], [bank], "2026-12-31")).get("BANK"), 100000, "the opening came out of the bank: 200,000 - 100,000");

  const withdraw = { mode: "withdraw" as const, date: "2026-01-01", accountId: "BANK", amount: 116665, rate: 1 };
  eq(Object.keys(settleErrors(withdraw, ctx)).length, 0, "withdraw into the linked account: fine");
  ok(settleErrors({ ...withdraw, accountId: "USDB" }, ctx).account?.includes("linked to Bank") === true, "another account is refused");
  ok(settleErrors({ ...withdraw, linkTxnId: "t1" }, ctx).link !== undefined, "tying an entry is refused: the sale is the credit");
  const w = planSettle(withdraw, ctx, tools);
  eq(`${w.txn}|${w.sale.amount}|${w.sale.closes}`, "undefined|116665|true", "no entry written; the sale carries the payout");
  const after = cashMovements([w.holding], [opening, w.sale], [bank], "2026-12-31");
  eq(accountBalances([bank], [], undefined, undefined, after).get("BANK"), 216665, "the bank: 200,000 - 100,000 + 116,665, counted once");

  const renew = {
    mode: "renew" as const,
    date: "2026-01-01",
    payout: 116665,
    deposits: [{ name: "Bank FD 2", amount: 100000, ratePct: 7, compounding: "annually" as const, startDate: "2026-01-01", maturityDate: "2027-01-01" }],
  };
  eq(Object.keys(settleErrors(renew, ctx)).length, 0, "renew with a rest and no rest account: fine, the rest stays in the bank");
  const r = planSettle(renew, ctx, tools);
  const nh = r.newHoldings[0];
  eq(`${r.txn}|${nh.cashAccountId}|${nh.cashLinkFrom}`, "undefined|BANK|2026-01-01", "no entry; the new deposit stays linked from the renewal day");
  const all = [opening, r.sale, ...r.newEvents];
  const moved = cashMovements([r.holding, ...r.newHoldings], all, [bank], "2026-12-31");
  // 200,000 - 100,000 + 116,665 - 100,000 = 116,665: the 16,665 rest is in the bank.
  eq(accountBalances([bank], [], undefined, undefined, moved).get("BANK"), 116665, "the bank: the payout in, the new deposit out, the rest stays");

  const unlinked = { ...ctx, holding: { ...fd, cashAccountId: undefined, cashLinkFrom: undefined } };
  ok(settleErrors(renew, unlinked).rest !== undefined, "unlinked, the rest still needs an account");
  ok(planSettle(withdraw, unlinked, tools).txn !== undefined, "unlinked, the withdraw still writes its entry");
  // An older copy settled it the old way: archived, with an "FD settled" entry and no sale. The
  // repair ties the entry to the new sale, and the bank counts the 116,665 once, from the entry.
  const entry: Transaction = { id: "old", date: "2026-01-01", type: "income", accountId: "BANK", personId: "p1", amount: 116665, currency: "INR", note: "FD settled: Bank FD", updatedAt: "" };
  const tiedSale: HoldingEvent = { id: "rs", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116665, closes: true, txnId: "old" };
  const repaired = cashMovements([{ ...fd, archived: true }], [opening, tiedSale], [bank], "2026-12-31");
  eq(accountBalances([bank], [entry], undefined, undefined, repaired).get("BANK"), 216665, "repaired with its entry: 200,000 - 100,000 + 116,665, counted once");
  const early = { ...ctx, holding: { ...fd, cashLinkFrom: "2026-06-01" } };
  ok(planSettle(withdraw, early, tools).txn !== undefined, "a link that starts after the settle date doesn't hold for it");
}

section("[cash-link] repairing a linked deposit an older copy settled");
{
  const bank: Account = { id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 200000, openingBalanceDate: "2024-01-01" };
  const fd: Holding = {
    id: "FD",
    name: "Bank FD",
    personId: "p1",
    accountId: "BANK",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    fd: { ratePct: 8, compounding: "annually", maturityDate: "2026-01-01" },
    cashAccountId: "BANK",
    cashLinkFrom: "2024-01-01",
    archived: true,
  };
  const opening: HoldingEvent = { id: "o1", holdingId: "FD", date: "2024-01-01", type: "opening", amount: 100000 };
  let n = 0;
  const tools = { newId: () => `n${++n}`, now: "2026-12-13T10:00:00.000Z", author: "Tester" };
  const bal = (txns: Transaction[], events: HoldingEvent[], holdings: Holding[] = [fd]): number | undefined =>
    accountBalances([bank], txns, undefined, undefined, cashMovements(holdings, events, [bank], "2026-12-31")).get("BANK");

  eq(cashEffect(fd, { id: "s", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116640, cashElsewhere: true }), 0, "a sale whose money is on record elsewhere moves nothing");

  // Withdrawn on an older copy, whose entry the user gave their own note: the repair can't find it.
  const entry: Transaction = { id: "own", date: "2026-01-02", type: "income", accountId: "BANK", personId: "p1", amount: 116640, currency: "INR", note: "matured, thanks bank", updatedAt: "" };
  eq(bal([entry], [opening]), 216640, "before the repair: 200,000 - 100,000 + 116,640 from the entry");
  const cands = repairCandidates([fd], new Map([["FD", [opening]]]), [entry], [bank], [opening], "2026-12-13", inrAt);
  eq(`${cands.length}|${cands[0].txn}`, "1|undefined", "listed for repair, with no entry found by its note");
  const ctx: SettleContext = { holding: fd, events: [opening], allEvents: [opening], accounts: [bank], transactions: [entry], today: "2026-12-13" };
  eq(repairLinkedAccount(fd, [bank], "2026-01-01")?.id, "BANK", "the sale would pay into the linked bank");
  const kept = planRepairSale({ date: "2026-01-01", amount: 116640, cashElsewhere: true }, ctx, tools).sale;
  eq(`${kept.cashElsewhere}|${kept.closes}|${kept.txnId}`, "true|true|undefined", "money already on record: the sale says so");
  eq(bal([entry], [opening, kept]), 216640, "and the bank stays 216,640: the payout counted once");
  const moved = planRepairSale({ date: "2026-01-01", amount: 116640, cashElsewhere: false }, ctx, tools).sale;
  eq(String(moved.cashElsewhere), "undefined", "not on record: no mark");
  // 200,000 - 100,000 + 116,640 = 216,640 from the sale alone (no entry here).
  eq(bal([], [opening, moved]), 216640, "and the sale is the money in");

  // Renewed on an older copy: archived, the new deposit added by hand and not linked. Its money is in the new deposit.
  eq(bal([], [opening]), 100000, "before: 200,000 - 100,000; the payout went into the new deposit");
  const renewKept = planRepairSale({ date: "2026-01-01", amount: 116640, cashElsewhere: true }, { ...ctx, transactions: [] }, tools).sale;
  eq(bal([], [opening, renewKept]), 100000, "after a repair that says it's on record: still 100,000");

  // Unlinked on the sale date: there is nothing to move, so no mark either way.
  const late = { ...fd, cashLinkFrom: "2026-06-01" };
  eq(repairLinkedAccount(late, [bank], "2026-01-01"), undefined, "a link that starts later doesn't hold for the sale");
  const unmarked = planRepairSale({ date: "2026-01-01", amount: 116640, cashElsewhere: true }, { ...ctx, holding: late }, tools).sale;
  eq(String(unmarked.cashElsewhere), "undefined", "so the sale carries no mark");
  eq(repairLinkedAccount(fd, [bank], "not a date"), undefined, "a broken date has no link");

  // A later correction of the sale keeps the mark (an older copy's form drops it: see MIGRATION_HISTORY).
  eq(String(keptSaleFields(kept, "sell").cashElsewhere), "true", "a corrected sale keeps the mark");

  // An older copy edits that sale: its form drops `closes` and `cashElsewhere`, so the bank counts the payout twice.
  const dropped: HoldingEvent = { ...kept, closes: undefined, cashElsewhere: undefined, note: undefined };
  eq(bal([entry], [opening, dropped]), 333280, "after the older copy's edit: 216,640 + 116,640 again");
  eq(markSaleLinkedAccount(fd, [opening, dropped], dropped.id, [bank])?.id, "BANK", "marking it asks about the linked bank");
  const reMarked = planMarkSale(fd, [opening, dropped], dropped.id, { accounts: [bank], elsewhere: true });
  eq(`${reMarked.closes}|${reMarked.cashElsewhere}`, "true|true", "answered yes: marked, and on record elsewhere");
  eq(bal([entry], [opening, reMarked]), 216640, "and the bank is back to 216,640");
  const keptAsIs = planMarkSale(fd, [opening, dropped], dropped.id);
  eq(`${keptAsIs.closes}|${String(keptAsIs.cashElsewhere)}`, "true|undefined", "not asked: the sale keeps what it has");
  const saidNo = planMarkSale(fd, [opening, reMarked].map((e) => (e.id === reMarked.id ? { ...e, closes: undefined } : e)), reMarked.id, { accounts: [bank], elsewhere: false });
  eq(String(saidNo.cashElsewhere), "undefined", "answered no: the mark is taken off, the sale pays into the bank");
  const tied: HoldingEvent = { ...dropped, txnId: "own" };
  eq(markSaleLinkedAccount(fd, [opening, tied], tied.id, [bank]), undefined, "a sale tied to an entry isn't asked");
  eq(String(planMarkSale(fd, [opening, tied], tied.id, { accounts: [bank], elsewhere: true }).cashElsewhere), "undefined", "and gets no mark");
  eq(markSaleLinkedAccount(late, [opening, dropped], dropped.id, [bank]), undefined, "nor one before the link starts");
}

section("[cash-link] where a buy's money comes from");
{
  const broker: Account = { id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1" };
  const usd: Account = { id: "USD", name: "Dollars", type: "bank", currency: "USD", personId: "p1" };
  const card: Account = { id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1" };
  const old: Account = { id: "OLD", name: "Closed", type: "bank", currency: "INR", personId: "p1", archived: true };
  const accounts = [broker, usd, card, old];
  const fund: Holding = { id: "F", name: "Fund", personId: "p1", accountId: "BRK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
  eq(buySource(fund, accounts, "2026-03-01").kind, "open", "no link: the buy can name an account");
  eq(buyPayers(fund, accounts).map((a) => a.id).join(","), "BRK", "only open accounts in its currency, not a card");
  const linked: Holding = { ...fund, cashAccountId: "BRK", cashLinkFrom: "2026-01-01" };
  const on = buySource(linked, accounts, "2026-03-01");
  eq(`${on.kind}|${on.kind === "linked" ? on.account.id : ""}`, "linked|BRK", "linked on the day: the broker pays");
  const early = buySource(linked, accounts, "2025-12-31");
  eq(`${early.kind}|${early.kind === "before" ? early.from : ""}`, "before|2026-01-01", "before the link starts: not recorded");
  eq(buySource({ ...fund, archived: true }, accounts, "2026-03-01").kind, "none", "an archived holding with no link offers nothing");
  // An archived holding that is still linked keeps moving money (balances count it), so its buy
  // says where the money comes from and gets the shortfall warning like any other.
  const archivedLinked = buySource({ ...linked, archived: true }, accounts, "2026-03-01");
  eq(`${archivedLinked.kind}|${archivedLinked.kind === "linked" ? archivedLinked.account.id : ""}`, "linked|BRK", "an archived holding that is linked: the broker pays");
  eq(
    cashMovements([{ ...linked, archived: true }], [{ id: "ab", holdingId: "F", date: "2026-03-01", type: "buy", units: 1, price: 100 }], accounts, "2026-12-31")
      .map((m) => m.amount)
      .join(","),
    "-100",
    "and the balance does count it",
  );
  eq(buySource({ ...linked, archived: true }, accounts, "2025-12-31").kind, "before", "before its link starts: not recorded");
  eq(buySource({ ...fund, cashAccountId: "GONE", cashLinkFrom: "2026-01-01" }, accounts, "2026-03-01").kind, "none", "a broken link offers nothing (Edit details shows why)");
  const events: HoldingEvent[] = [
    { id: "b1", holdingId: "F", date: "2026-02-01", type: "buy", units: 1, price: 100 },
    { id: "v1", holdingId: "F", date: "2026-04-01", type: "valuation", amount: 150 },
    { id: "b2", holdingId: "F", date: "2026-05-01", type: "buy", units: 1, price: 120 },
    { id: "o1", holdingId: "F", date: "2026-06-01", type: "opening", amount: 50 },
  ];
  eq(alsoLinkedFrom(fund, events, "2026-03-01"), 1, "a link from March also counts the May buy (not the value or the opening)");
  eq(alsoLinkedFrom(fund, events, "2026-02-01", "b1"), 1, "the buy being edited isn't counted twice");
  // An unticked buy ("Take it out of" off) is marked cashElsewhere and moves nothing.
  const unticked: HoldingEvent = { id: "b3", holdingId: "F", date: "2026-07-01", type: "buy", units: 2, price: 100, fee: 5, cashElsewhere: true };
  eq(cashEffect(fund, unticked), 0, "an unticked buy moves nothing");
  eq(cashEffect(fund, { ...unticked, cashElsewhere: undefined }), -205, "ticked, it takes its cost and fee");
  eq(
    cashMovements([linked], [...events, unticked], accounts, "2026-12-31")
      .map((m) => `${m.eventId}:${m.amount}`)
      .join(","),
    "b1:-100,b2:-120",
    "the linked broker pays for the ticked buys only",
  );
  eq(alsoLinkedFrom(fund, [...events, unticked], "2026-03-01"), 1, "and a new link doesn't count the unticked one");
}

section("[cash-link] the balance a new buy is checked against counts what the new link pulls in");
{
  const inrFx = (): FxTable => ({ INR: 1 });
  const broker: Account = { id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 5000 };
  const fund: Holding = { id: "F", name: "Fund", personId: "p1", accountId: "BRK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
  // A buy of 4,000 already recorded that day, before the holding had a link.
  const earlier: HoldingEvent = { id: "b0", holdingId: "F", date: "2026-03-01", type: "buy", units: 40, price: 100 };
  const state = { accounts: [broker], transactions: [], holdings: [fund], holdingEvents: [earlier] };
  eq(balanceBeforeBuy(broker, state, inrFx, "2026-03-01", "F"), 5000, "without the link the broker still holds 5,000");
  eq(
    balanceBeforeBuy(broker, state, inrFx, "2026-03-01", "F", { linkNew: true }),
    1000,
    "linking from that day pulls in the earlier 4,000 buy: 1,000 left, so a 3,000 buy warns",
  );
  eq(
    balanceBeforeBuy(broker, state, inrFx, "2026-03-01", "F", { linkNew: true, exceptEventId: "b0" }),
    5000,
    "editing that buy itself leaves it out",
  );
  const linked = { ...state, holdings: [{ ...fund, cashAccountId: "BRK", cashLinkFrom: "2026-01-01" }] };
  eq(balanceBeforeBuy(broker, linked, inrFx, "2026-03-01", "F"), 1000, "an existing link already counts it");
  eq(balanceBeforeBuy(broker, linked, inrFx, "2026-03-01", "F", { exceptEventId: "b0" }), 5000, "and an edited buy is left out there too");
}

section("[cash-link] automatic payout at maturity: a bill tracked in units");
{
  // A treasury bill bought on 1 Mar 2025: 10 units at 960, so 9,600 out of the broker. It matures
  // on 1 Dec 2025 and pays 10,000 (its face value), typed in.
  const bill: Holding = {
    id: "TB",
    name: "Treasury bill",
    personId: "p1",
    accountId: "BRK",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    cashAccountId: "BRK",
    cashLinkFrom: "2025-01-01",
    maturityDate: "2025-12-01",
    autoPayout: { amount: 10000 },
  };
  const tb = (over: Partial<HoldingEvent> & Pick<HoldingEvent, "id" | "date" | "type">): HoldingEvent => ({ holdingId: "TB", ...over });
  const bought = tb({ id: "t1", date: "2025-03-01", type: "buy", units: 10, price: 960 });
  const own = [bought];

  eq(autoPayoutState(bill, own, [broker], "2025-11-30"), "not-yet", "the day before maturity: nothing yet");
  eq(autoPayoutOf(bill, own, [broker], "2025-11-30"), null, "so no payout");
  eq(cashMovements([bill], own, [broker], "2025-11-30").map((m) => m.amount).join(","), "-9600", "only the buy moves the broker");

  const p = autoPayoutOf(bill, own, [broker], "2025-12-01");
  eq(`${p?.date}|${p?.amount}|${p?.account.id}`, "2025-12-01|10000|BRK", "on the day: 10,000 into the broker on 1 Dec");
  const sale = autoPayoutSale(bill, own, [broker], "2025-12-05")!;
  eq(
    `${sale.id}|${sale.type}|${sale.date}|${sale.units}|${sale.price}|${sale.amount}|${sale.closes}`,
    "auto-payout:TB|sell|2025-12-01|10|1000|10000|true",
    "it reads as a sale of all 10 units at 1,000 on the maturity date, ending the position",
  );
  ok(isAutoPayout(sale) && !isAutoPayout(bought), "the payout's sale is told apart from a stored one");

  const m = cashMovements([bill], own, [broker], "2025-12-05");
  eq(m.map((x) => `${x.date}:${x.eventId}:${x.amount}`).join(","), "2025-03-01:t1:-9600,2025-12-01:auto-payout:TB:10000", "the broker gets the 10,000 on 1 Dec");
  // 100,000 opening - 9,600 + 10,000 = 100,400.
  eq(accountBalances([broker], [], undefined, undefined, m).get("BRK"), 100400, "the broker's balance: 100,000 - 9,600 + 10,000");

  const figures = withPayoutOrAccrual(bill, own, [broker], "2025-12-05");
  ok(isClosed(figures) && !isHeld(bill, figures), "the bill reads as sold: it is no longer held");
  eq(currentHoldingValue(figures), null, "and it is worth nothing now: its money is in the broker");
  const pnl = holdingPnl(figures);
  eq(`${pnl.invested}|${pnl.income}|${pnl.absoluteGain}`, "9600|10000|400", "its gain is the payout less what it cost: 400");
  ok(!maturityOpen(bill, figures), "its maturity is dealt with");

  // Recording what really arrived ends the automatic payout: a sale on or after the day.
  const real = tb({ id: "t2", date: "2025-12-03", type: "sell", units: 10, price: 1000 });
  eq(autoPayoutState(bill, [bought, real], [broker], "2025-12-05"), "done", "a sale dated after maturity is the real payout");
  eq(cashMovements([bill], [bought, real], [broker], "2025-12-05").map((x) => x.eventId).join(","), "t1,t2", "and only it moves the broker");
  const onDay = tb({ id: "t3", date: "2025-12-01", type: "sell", units: 10, price: 1000 });
  eq(autoPayoutState(bill, [bought, onDay], [broker], "2025-12-05"), "done", "a sale on the maturity date too");
  // Sold out before maturity: nothing left to pay.
  const allSold = tb({ id: "t4", date: "2025-06-01", type: "sell", units: 10, price: 970 });
  eq(autoPayoutState(bill, [bought, allSold], [broker], "2025-12-05"), "done", "sold out before maturity: nothing is paid");
  // Part sold before maturity: what is left pays the amount typed, which the user keeps up to date.
  const part = tb({ id: "t5", date: "2025-06-01", type: "sell", units: 4, price: 970 });
  const partSale = autoPayoutSale(bill, [bought, part], [broker], "2025-12-05")!;
  eq(`${partSale.units}|${partSale.amount}`, "6|10000", "part sold: the 6 units left pay the 10,000 typed");
  // More units sold than bought (a typing slip): nothing says what is left, so nothing is paid.
  const over = tb({ id: "t6", date: "2025-06-01", type: "sell", units: 12, price: 970 });
  eq(autoPayoutState(bill, [bought, over], [broker], "2025-12-05"), "sold", "more sold than bought before maturity: nothing");

  // Entered without a quantity: a 9,600 opening (a plain holding's opening moves no money).
  const opened = tb({ id: "o1", date: "2025-03-01", type: "opening", amount: 9600 });
  const amountOnly = autoPayoutSale(bill, [opened], [broker], "2025-12-05")!;
  eq(`${amountOnly.units}|${amountOnly.amount}`, "undefined|10000", "without a quantity, unsold: it pays the 10,000 typed");
  // Sold on 20 Nov for 9,900 (the sale form asks for units: 1 x 9,900). The app can't tell
  // whether that was all of it, so it pays nothing more: the broker has 100,000 + 9,900.
  const soldEarly = tb({ id: "s1", date: "2025-11-20", type: "sell", units: 1, price: 9900 });
  eq(autoPayoutState(bill, [opened, soldEarly], [broker], "2025-12-05"), "sold", "without a quantity, sold before maturity: nothing");
  eq(
    cashMovements([bill], [opened, soldEarly], [broker], "2025-12-05").map((x) => `${x.eventId}:${x.amount}`).join(","),
    "s1:9900",
    "the broker gets the sale only",
  );
  eq(autoPayoutState(bill, [opened, { ...soldEarly, date: "2025-12-01" }], [broker], "2025-12-05"), "done", "sold on the day: that is the payout");
  // Tracked in units, but a sale by amount (a statement import without a quantity) before
  // maturity: the units left can't be trusted, so nothing is paid.
  const importedSale = tb({ id: "s3", date: "2025-11-30", type: "sell", amount: 10000 });
  eq(autoPayoutState(bill, [bought, importedSale], [broker], "2025-12-05"), "sold", "in units, sold by an amount before maturity: nothing");
  const soldByAmount = tb({ id: "s2", date: "2025-11-20", type: "sell", amount: 9900 });
  eq(autoPayoutState(bill, [opened, soldByAmount], [broker], "2025-12-05"), "sold", "a sale of an amount, no units, before maturity: nothing");

  eq(autoPayoutState({ ...bill, autoPayout: undefined }, own, [broker], "2025-12-05"), "off", "switched off: nothing");
  eq(autoPayoutState({ ...bill, archived: true }, own, [broker], "2025-12-05"), "off", "settled: nothing");
  eq(autoPayoutState({ ...bill, onchain: { chain: "solana" } as Holding["onchain"] }, own, [broker], "2025-12-05"), "off", "a wallet holding: nothing");
  eq(autoPayoutState({ ...bill, maturityDate: undefined }, own, [broker], "2025-12-05"), "not-yet", "no maturity date: nothing");
  eq(autoPayoutState({ ...bill, maturityDate: "2025-13-01" }, own, [broker], "2026-12-05"), "not-yet", "a date that isn't real: nothing");
  eq(autoPayoutState({ ...bill, cashLinkFrom: "2025-12-02" }, own, [broker], "2025-12-05"), "link", "a link that starts after maturity: nothing");
  eq(autoPayoutOf({ ...bill, cashLinkFrom: "2025-12-01" }, own, [broker], "2025-12-05")?.amount, 10000, "one that starts that day counts");
  eq(autoPayoutState({ ...bill, cashAccountId: undefined }, own, [broker], "2025-12-05"), "link", "not linked: nothing");
  eq(autoPayoutState({ ...bill, cashAccountId: "CARD" }, own, [broker, card], "2025-12-05"), "link", "linked to a card: nothing");
  eq(autoPayoutState({ ...bill, autoPayout: {} }, own, [broker], "2025-12-05"), "amount", "no amount typed: nothing");
  eq(autoPayoutState({ ...bill, autoPayout: { amount: 0 } }, own, [broker], "2025-12-05"), "amount", "an amount of 0: nothing");
  eq(autoPayoutState({ ...bill, autoPayout: { amount: Number.NaN } }, own, [broker], "2025-12-05"), "amount", "a broken amount: nothing");
  eq(autoPayoutState({ ...bill, autoPayout: { amount: Number.POSITIVE_INFINITY } }, own, [broker], "2025-12-05"), "amount", "an endless amount: nothing");
  const sameDay = tb({ id: "t6", date: "2025-12-01", type: "buy", units: 1, price: 990 });
  eq(autoPayoutState(bill, [bought, sameDay], [broker], "2025-12-05"), "added", "money put in on the maturity date: nothing");
  const after = tb({ id: "t7", date: "2025-12-04", type: "buy", units: 1, price: 990 });
  eq(autoPayoutState(bill, [bought, after], [broker], "2025-12-05"), "added", "money put in after it: nothing");
  // Before the link counts, a buy moves nothing, but the payout still goes in.
  eq(cashMovements([{ ...bill, cashLinkFrom: "2025-06-01" }], own, [broker], "2025-12-05").map((x) => x.amount).join(","), "10000", "a link from June: only the payout moves the broker");

  // Reading twice adds it once; with nothing switched on, the same array comes back.
  const once = withAutoPayouts([bill], own, [broker], "2025-12-05");
  eq(autoPayoutOf(bill, once, [broker], "2025-12-05")?.amount, 10000, "asked with its own sale among the events, it still applies");
  eq(withAutoPayouts([bill], once, [broker], "2025-12-05").length, 2, "a payout already read isn't added again");
  ok(withAutoPayouts([{ ...bill, autoPayout: undefined }], own, [broker], "2025-12-05") === own, "nothing on: the events as they are");
  ok(withAutoPayout(bill, own, [broker], "2025-11-01") === own, "not due: the events as they are");
  eq(withAutoPayout(bill, once, [broker], "2025-12-05").length, 2, "one holding's: not added twice either");
  // Only the holding switched on gets one.
  const other: Holding = { ...bill, id: "TB2", autoPayout: undefined };
  const both = withAutoPayouts([bill, other], [...own, { ...bought, id: "u1", holdingId: "TB2" }], [broker], "2025-12-05");
  eq(both.filter(isAutoPayout).map((e) => e.holdingId).join(","), "TB", "one payout, for the bill switched on");

  // The balance on a day counts a payout due by then; the rows after a day count one due by today.
  const state = { accounts: [broker], transactions: [], holdings: [bill], holdingEvents: own };
  eq(balanceOn(broker, state, inrAt, "2025-11-30"), 90400, "on 30 Nov the broker has 100,000 - 9,600");
  eq(balanceOn(broker, state, inrAt, "2025-12-01"), 100400, "on 1 Dec the payout is in");
  const later = laterOn(broker, state, inrAt, "2025-11-30", "2025-12-05");
  eq(`${later.count}|${later.net}`, "1|10000", "after 30 Nov: the payout, counted in the balance shown today");
  eq(laterOn(broker, state, inrAt, "2025-11-30", "2025-11-30").count, 0, "not counted before its day has come");

  // A buy of the bill on 10 Dec stops its payout, so the buy form can't count the payout as money
  // to pay with: 100,000 - 9,600. A buy of another holding that day can.
  eq(balanceBeforeBuy(broker, state, inrAt, "2025-12-10", "TB"), 90400, "buying more of it after maturity: its payout isn't there to pay with");
  eq(balanceBeforeBuy(broker, state, inrAt, "2025-12-10", "TB2"), 100400, "buying something else: the payout counts");
  eq(balanceBeforeBuy(broker, state, inrAt, "2025-11-30", "TB"), 90400, "before maturity: as before");
}

section("[cash-link] automatic payout at maturity: a fixed deposit");
{
  // 100,000 deposited on 1 Jan 2025 at 10% a year compounded yearly, maturing on 1 Jan 2026
  // (365 days, one year): 100,000 x 1.1 = 110,000. The bank account started with 200,000.
  const bank: Account = { id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 200000, openingBalanceDate: "2024-12-01" };
  const fd: Holding = {
    id: "FD1",
    name: "Deposit",
    personId: "p1",
    assetClass: "debt",
    currency: "INR",
    incomeMode: "accumulating",
    fd: { ratePct: 10, compounding: "annually", maturityDate: "2026-01-01" },
    cashAccountId: "BANK",
    cashLinkFrom: "2025-01-01",
    autoPayout: {},
  };
  const opening: HoldingEvent = { id: "o1", holdingId: "FD1", date: "2025-01-01", type: "opening", amount: 100000 };
  const p = autoPayoutOf(fd, [opening], [bank], "2026-03-01")!;
  eq(p.date, "2026-01-01", "paid on its maturity date");
  near(p.amount, 110000, 1e-6, "its value that day: 100,000 x 1.1");
  // A typed amount is ignored for a deposit: its terms decide.
  near(autoPayoutOf({ ...fd, autoPayout: { amount: 5 } }, [opening], [bank], "2026-03-01")!.amount, 110000, 1e-6, "an amount typed for a deposit is ignored");

  // Net worth is the same with the switch on or off: the money is in the bank or in the deposit.
  const netWorthOn = (h: Holding, asOf: string): number => {
    const bal = accountBalances([bank], [], undefined, undefined, cashMovements([h], [opening], [bank], asOf)).get("BANK")!;
    return bal + (currentHoldingValue(withPayoutOrAccrual(h, [opening], [bank], asOf)) ?? 0);
  };
  near(netWorthOn({ ...fd, autoPayout: undefined }, "2026-03-01"), 210000, 1e-6, "off: 100,000 in the bank and 110,000 in the deposit");
  near(netWorthOn(fd, "2026-03-01"), 210000, 1e-6, "on: 210,000 in the bank and nothing in the deposit");
  near(netWorthOn(fd, "2025-12-31"), netWorthOn({ ...fd, autoPayout: undefined }, "2025-12-31"), 1e-9, "before maturity the switch changes nothing");
  const onFigures = withPayoutOrAccrual(fd, [opening], [bank], "2026-03-01");
  ok(isClosed(onFigures), "the deposit reads as ended");
  eq(autoPayoutSale(fd, [opening], [bank], "2026-03-01")!.units, undefined, "a deposit tracked by amount sells no units");
  // A value typed after maturity doesn't change what it paid on the day.
  const lateValue: HoldingEvent = { id: "v2", holdingId: "FD1", date: "2026-02-01", type: "valuation", amount: 111000, createdAt: "2026-02-01T10:00:00.000Z" };
  near(autoPayoutOf(fd, [opening, lateValue], [bank], "2026-03-01")!.amount, 110000, 1e-6, "a value typed after maturity: it still pays its value on the day");
  ok(!onFigures.some((e) => e.id === "fd-accrual:FD1"), "and isn't grown to today on top of its payout");
  near(fdValueOn(fd, [opening], "2026-01-01")!, 110000, 1e-6, "its value on the day itself is unchanged by the switch");

  // Settling it records the real payout: the switch then does nothing.
  eq(autoPayoutState({ ...fd, archived: true }, [opening], [bank], "2026-03-01"), "off", "settled: nothing");
  const closing: HoldingEvent = { id: "c1", holdingId: "FD1", date: "2026-01-02", type: "sell", amount: 110000, closes: true };
  eq(autoPayoutState(fd, [opening, closing], [bank], "2026-03-01"), "done", "a closing sale on record: nothing");
  // A deposit that pays its interest out has no value worked out from its terms.
  eq(autoPayoutState({ ...fd, incomeMode: "payout" }, [opening], [bank], "2026-03-01"), "amount", "a payout deposit with no value: nothing");
  // 20,000 taken out on 1 Jul 2025: its terms can't say what is left, so it isn't paid (and a
  // deposit isn't held back by the rule for bonds sold before maturity).
  const taken: HoldingEvent = { id: "w1", holdingId: "FD1", date: "2025-07-01", type: "sell", amount: 20000 };
  eq(autoPayoutState(fd, [opening, taken], [bank], "2026-03-01"), "amount", "money taken out before maturity: its value isn't known, nothing");
  const valued: HoldingEvent = { id: "v1", holdingId: "FD1", date: "2025-01-01", type: "valuation", amount: 100000, createdAt: "2025-01-01T10:00:00.000Z" };
  // Recorded after the opening the same day, so it stands for it.
  const opened: HoldingEvent = { ...opening, createdAt: "2025-01-01T09:00:00.000Z" };
  eq(autoPayoutOf({ ...fd, incomeMode: "payout" }, [opened, valued], [bank], "2026-03-01")?.amount, 100000, "with a value typed in: it pays that");
  // Interest recorded after that value: it may still have it in it, so nothing is paid by itself (BUG-131
  // keeps the value counting in net worth, and no account may change by it).
  const interest = (date: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: `i-${date}`, holdingId: "FD1", date, type: "dividend", amount: 50, createdAt: `${date}T12:00:00.000Z`, ...over });
  for (const incomeMode of ["payout", "accumulating"] as const) {
    const income: Holding = { ...fd, incomeMode };
    const how = incomeMode === "payout" ? "paid out" : "said to be reinvested";
    const state = (...more: HoldingEvent[]): string => {
      const s = autoPayoutState(income, [opened, valued, ...more], [bank], "2026-03-01");
      return typeof s === "string" ? s : String(Math.round(s.amount));
    };
    eq(state(interest("2025-07-01")), "amount", `interest ${how}, recorded after the value: nothing`);
    eq(state(interest("2025-01-01")), "amount", `interest ${how}, later the same day: nothing`);
    eq(state(interest("2025-01-01", { createdAt: undefined })), "amount", `interest ${how}, the same day, order not known: nothing`);
    eq(state(interest("2026-01-01")), "amount", `interest ${how}, on the day it matures: nothing`);
    eq(state(interest("2026-01-02")), incomeMode === "payout" ? "100000" : "110000", `interest ${how}, after that day: it pays its value`);
    const newer: HoldingEvent = { ...valued, id: "v3", date: "2025-08-01", amount: 99000, createdAt: "2025-08-01T10:00:00.000Z" };
    eq(state(interest("2025-07-01"), newer), "99000", `interest ${how}, and a value typed after it: it pays that`);
    const all = [opened, valued, interest("2025-07-01")];
    eq(cashMovements([income], all, [bank], "2026-03-01").map((m) => m.amount).join(), "-100000,50", `interest ${how}: the account has the deposit and the interest, and no payout`);
    eq(currentHoldingValue(withPayoutOrAccrual(income, all, [bank], "2026-03-01")), 100000, "and the deposit still counts with its value");
  }
  // A renewal typed in by hand: money put in on the maturity date.
  const topUp: HoldingEvent = { id: "o2", holdingId: "FD1", date: "2026-01-01", type: "opening", amount: 5000 };
  eq(autoPayoutState(fd, [opening, topUp], [bank], "2026-03-01"), "added", "money put in on the day: nothing");
}

section("[cash-link] what the holding form saves for the at-maturity switch");
{
  eq(autoPayoutToSave(false, true, false, 10000), undefined, "not offered: nothing saved, so an old setting goes");
  eq(autoPayoutToSave(true, false, false, 10000), undefined, "unticked: nothing");
  eq(JSON.stringify(autoPayoutToSave(true, true, true, 10000)), "{}", "a deposit: on, with no amount");
  eq(JSON.stringify(autoPayoutToSave(true, true, false, 10000)), '{"amount":10000}', "a bond: on, with its amount");
  eq(autoPayoutToSave(true, true, false, 0), undefined, "an amount of 0: nothing");
  eq(autoPayoutToSave(true, true, false, null), undefined, "no amount: nothing");
  eq(autoPayoutToSave(true, true, false, Number.POSITIVE_INFINITY), undefined, "a broken amount: nothing");
}

section("[cash] a save that changes what the account gets at maturity, or pays for the starting position, says so");
{
  const TODAY = "2026-12-24";
  const at = (day: string, hour = 10): string => `${day}T${hour}:00:00.000Z`;
  const river: Account = { ...broker, id: "R", name: "River Bank", type: "bank", openingBalance: 500000 };
  const lake: Account = { ...river, id: "L", name: "Lake Bank" };
  // 7% a year, compounded quarterly, one year: x 1.0175^4 = 1.071859031.
  const fd = (over: Partial<Holding> = {}): Holding => ({
    ...stock({ id: "D", assetClass: "debt", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2026-08-01" }, autoPayout: {}, cashAccountId: "R", cashLinkFrom: "2026-01-01" }), ...over,
  });
  const first = (amount: number): HoldingEvent => ({ id: "o", holdingId: "D", type: "opening", date: "2025-08-01", amount, createdAt: at("2025-08-01") });
  const more = (date: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "b", holdingId: "D", type: "buy", date, units: 1, price: 50000, createdAt: at(date), ...over });
  const name = (a: Account): string => a.name;
  const says = (h: Holding, e: HoldingEvent[], e2: HoldingEvent[], linked?: Holding): string | undefined => accountEffect(h, e, e2, [river, lake], TODAY, name, linked);
  const day = formatDate("2026-08-01");
  const [one, two] = [[first(100000)], [first(200000)]];
  const now = `Now River Bank gets ₹1,07,185.90 from the payout on ${day}.`;
  eq(says(fd(), one, two), `${now} Saved like this, it gets ₹2,14,371.81.`, "another cost: 100,000 and 200,000 x 1.071859031");
  eq(says(fd(), one, [{ ...one[0]!, note: "x" }]), undefined, "nothing of it changed: nothing to say");
  eq(says(fd(), one, [...one, more("2025-08-01")]), `${now} Saved like this, it gets ₹1,60,778.85.`, "50,000 added on the first day: 150,000 x 1.071859031");
  eq(says(fd(), one, [...one, more("2026-09-01")]), `${now} Saved like this, that no longer counts.`, "money added after the day: the app no longer pays it out");
  eq(says(fd(), [...one, more("2026-09-01")], one), `Saved like this, River Bank gets ₹1,07,185.90 from the payout on ${day}.`, "and taken back: it does again");
  // The start is counted too when the link is older than it.
  const all = fd({ cashLinkFrom: "2025-01-01" });
  eq(says(all, one, two), `${now} Saved like this, it gets ₹2,14,371.81. Now River Bank pays ₹1,00,000 for the starting position. Saved like this, it pays ₹2,00,000.`, "linked from before the start: what it paid as well");
  const alone = { ...all, autoPayout: undefined, cashAccountId: undefined, cashLinkFrom: undefined };
  eq(says(alone, one, [...one, more("2025-08-01")], { ...alone, cashAccountId: "L", cashLinkFrom: "2025-08-01" }), "Saved like this, Lake Bank pays ₹1,00,000 for the starting position.", "a buy that links the holding from its day: the start of that day counts as well");
  // A bond pays what was typed: its cost doesn't change that.
  eq(says(fd({ fd: undefined, maturityDate: "2026-08-01", autoPayout: { amount: 105000 } }), one, two), undefined, "the cost of a bond: the payout is the one typed");

  // It matures today: a part of 40,000 out, and 67,000 typed for the rest. One press of Save gives both one time.
  const due = fd({ cashLinkFrom: "2025-01-01", fd: { ratePct: 7, compounding: "quarterly", maturityDate: TODAY } });
  const start: HoldingEvent = { ...first(100000), date: "2025-12-24", createdAt: at("2025-12-24") };
  const part: HoldingEvent = { id: "s", holdingId: "D", type: "sell", date: TODAY, amount: 40000 };
  const rest: HoldingEvent = { id: newRestId("s"), holdingId: "D", type: "valuation", date: TODAY, amount: 67000 };
  const { after } = entriesSaved([start], [part, rest], at(TODAY, 12));
  eq(autoPayoutOf(due, after, [river], TODAY)?.amount, 67000, "the rest is what is paid out");
  eq(accountEffect(due, [start], after, [river], TODAY, name), `Now River Bank gets ₹1,07,185.90 from the payout on ${formatDate(TODAY)}. Saved like this, it gets ₹67,000.`, "and the form says that");
  // The transaction form's line, from what its Save writes with the entry.
  const others: HoldingEvent = { ...first(500000), id: "z", holdingId: "O" };
  eq(savedEffect(due, [start, others], part, { rest }, [river], TODAY, name), `Now River Bank gets ₹1,07,185.90 from the payout on ${formatDate(TODAY)}. Saved like this, it gets ₹67,000.`, "with the value typed for the rest");
  eq(savedEffect(due, [start, others], part, {}, [river], TODAY, name), `Now River Bank gets ₹1,07,185.90 from the payout on ${formatDate(TODAY)}. Saved like this, that no longer counts.`, "without one nobody knows what is left to pay out");
  const loose = fd({ cashAccountId: undefined, cashLinkFrom: undefined });
  const topUp: HoldingEvent = { id: "t", holdingId: "D", type: "buy", date: "2025-08-01", units: 1, price: 50000 };
  // 100,000 + 50,000 from 1 Aug 2025, paid out on 1 Aug 2026: 150,000 x 1.071859031 = 160,778.85.
  eq(savedEffect(loose, [first(100000)], topUp, { link: { accountId: "R", from: "2025-08-01" } }, [river], TODAY, name), `Saved like this, River Bank gets ₹1,60,778.85 from the payout on ${formatDate("2026-08-01")}. Saved like this, River Bank pays ₹1,00,000 for the starting position.`, "a buy that links the holding: with the account it is linked to by that");
  eq(savedEffect(loose, [first(100000)], topUp, {}, [river], TODAY, name), undefined, "not linked: no account gets anything");
  const form = readFileSync(new URL("../src/features/portfolio/ui/Investments.tsx", import.meta.url), "utf8");
  ok(form.includes("const along: SavedWith = { link, rest: sale.rest };") && form.includes("onSave(typed(), along)"), "the form saves the entry with its rest and its link");
  ok(form.includes("savedEffect(holding, state.holdingEvents, typed(), along, "), "and its line is worked out from the same");
}

section("[cash] an account's name in these sentences: with its owner when another one has the same name");
{
  const at = (id: string, name: string, personId: string): Account => ({ id, name, personId, type: "bank", currency: "INR" });
  const accounts = [at("S1", "Savings", "p1"), at("S2", "Savings", "p2"), at("R", "River Bank", "p1")];
  const named = accountNameIn({ accounts, people: [{ id: "p1", name: "Asha" }, { id: "p2", name: "Ravi" }] } as unknown as PortfolioState);
  eq(accounts.map(named).join("|"), "Savings · Asha|Savings · Ravi|River Bank", "whose it is, only where the name doesn't tell");
}

section("[cash] another link, or other terms: by how much each account's balance goes up or down");
{
  const TODAY = "2026-12-24";
  const at = (day: string): string => `${day}T10:00:00.000Z`;
  const bank = (id: string, called: string, over: Partial<Account> = {}): Account => ({ ...broker, id, name: called, type: "bank", openingBalance: 500000, ...over });
  const accounts = [bank("R", "River Bank"), bank("L", "Lake Bank"), bank("S1", "Savings"), bank("S2", "Savings", { personId: "p2" })];
  const name = (a: Account): string => (a.name === "Savings" ? `${a.name} of ${a.personId}` : a.name);
  const fd = (over: Partial<Holding> = {}): Holding => ({
    ...stock({ id: "D", assetClass: "debt", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2026-08-01" }, autoPayout: {}, cashAccountId: "R", cashLinkFrom: "2025-01-01" }), ...over,
  });
  const events: HoldingEvent[] = [
    { id: "o", holdingId: "D", type: "opening", date: "2025-08-01", amount: 100000, createdAt: at("2025-08-01") },
    { id: "b", holdingId: "D", type: "buy", date: "2025-08-01", units: 1, price: 50000, createdAt: at("2025-08-01") },
    { id: "x", holdingId: "O", type: "buy", date: "2026-02-01", units: 1, price: 777, createdAt: at("2026-02-01") },
    { id: "y", holdingId: "O", type: "sell", date: "2025-03-01", amount: 400000, createdAt: at("2025-03-01") },
  ];
  const other = stock({ id: "O", cashAccountId: "R", cashLinkFrom: "2025-01-01" });
  /** The words, and that every account's balance moves by just what they say. */
  const says = (h: Holding, next: Holding, list = accounts): string | undefined => {
    const text = balanceEffect(next, { accounts: list, transactions: [], holdings: [h, other], holdingEvents: events }, inrAt, TODAY, name);
    const bal = (x: Holding): Map<string, number> => accountBalances(list, [], inrAt, TODAY, cashMovements([x, other], events, list, TODAY));
    const [was, is] = [bal(h), bal(next)];
    const moves = list.flatMap((a) => {
      const by = Math.round((is.get(a.id)! - was.get(a.id)!) * 100) / 100;
      return by === 0 ? [] : [`the balance of ${name(a)} goes ${by > 0 ? "up" : "down"} by ${formatMoneyExact(Math.abs(by), "INR")}`];
    });
    eq(text ?? "", moves.length === 0 ? "" : `Saved like this, ${moves.join(" and ")}.`, "(just what the balances do)");
    return text;
  };
  const open = fd({ autoPayout: undefined, fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2027-08-01" } });
  eq(says(open, open), undefined, "nothing changed: nothing to say");
  eq(says(open, { ...open, cashAccountId: "L" }), "Saved like this, the balance of River Bank goes up by ₹1,50,000 and the balance of Lake Bank goes down by ₹1,50,000.", "to another account: the start and the top-up, 100,000 + 50,000");
  eq(says({ ...open, cashAccountId: "S1" }, { ...open, cashAccountId: "S2" }), "Saved like this, the balance of Savings of p1 goes up by ₹1,50,000 and the balance of Savings of p2 goes down by ₹1,50,000.", "between two accounts with one name");
  const plain = { ...open, fd: undefined };
  eq(says(plain, { ...plain, cashAccountId: undefined, cashLinkFrom: undefined }), "Saved like this, the balance of River Bank goes up by ₹50,000.", "a plain fund no longer linked: its buys");
  eq(says(plain, open), "Saved like this, the balance of River Bank goes down by ₹1,00,000.", "made a deposit: its start counts from now on");
  // 150,000 x 1.071859031 = 160,778.85; at 8%, x 1.02^4 = 1.08243216: 162,364.82.
  eq(says(fd(), fd({ fd: { ratePct: 8, compounding: "quarterly", maturityDate: "2026-08-01" } })), "Saved like this, the balance of River Bank goes up by ₹1,585.97.", "another rate on a deposit that is paid out");
  eq(says(fd(), fd({ autoPayout: undefined })), "Saved like this, the balance of River Bank goes down by ₹1,60,778.85.", "its payout switched off");
  // 10% a year on the account, credited yearly: the interest it estimates moves too.
  const earning = [bank("R", "River Bank", { interest: { ratePct: 10, frequency: "annually" } }), ...accounts.slice(1)];
  const interest = says(open, { ...open, cashAccountId: undefined, cashLinkFrom: undefined }, earning);
  const other0 = [{ ...earning[0]!, openingBalance: 0 }, ...earning.slice(1)];
  eq(says(open, { ...open, cashAccountId: undefined, cashLinkFrom: undefined }, other0), interest, "the same with money that came from another holding");
  ok(interest !== undefined && interest !== "Saved like this, the balance of River Bank goes up by ₹1,50,000.", "an account that earns interest: with what that adds");
}

section("[135] an account's currency can't be changed while a holding's money moves through it");
{
  const usedBy = (holdings: Holding[], account: Account = broker): boolean => currencyInUse({ transactions: [], recurring: [], holdings }, account);
  const linked = stock({ accountId: undefined });
  ok(usedBy([linked]), "a holding kept elsewhere, or nowhere, that takes its money from it");
  ok(usedBy([{ ...linked, archived: true }]), "an archived one too: its trades still count in the balance");
  ok(usedBy([stock({ cashAccountId: undefined })]), "one kept in it, as before");
  ok(!usedBy([stock({ accountId: "OTHER", cashAccountId: "OTHER" })]) && !usedBy([]), "not one that has nothing to do with it");
  // On v1.2.0 it could be made a dollar account. The link then counts for nothing, and going back to
  // rupees is the way out.
  const changed: Account = { ...broker, currency: "USD" };
  eq(cashMovements([linked], [ev({ id: "b", date: "2025-02-01", type: "buy", units: 1, price: 100 })], [changed], "2025-03-01").length, 0, "changed to dollars before: the holding's trades move nothing in it");
  ok(!usedBy([linked], changed), "so it can be changed back");
}

done();
