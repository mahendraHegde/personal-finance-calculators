// Tests for a holding's cash link (domain/cash-link): money a linked holding moves in and out of
// its account. Expected figures are worked out by hand in the comments, never taken from the
// code's output. Run with tsx (see package.json).

import { alsoLinkedFrom, buyPayers, buySource, cashEffect, cashLinkError, cashMovements, dividendMarked, linkedAccountOn, movementCounts } from "../src/features/portfolio/domain/cash-link";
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
import { keptSaleFields } from "../src/features/portfolio/domain/holdings";
import { balanceBeforeBuy } from "../src/features/portfolio/domain/balance-correction";
import { accountBalances, accountBalancesByPerson, totalReturn } from "../src/features/portfolio/domain/networth";
import type { Account, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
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
  const m = cashMovements([stock()], events, [broker]);
  eq(m.map((x) => `${x.date}:${x.amount}`).join(" "), "2025-02-01:-10020 2025-06-01:5990 2025-07-01:300", "three movements, oldest first; the buy before the link and the valuation are left out");
  eq(movementCounts(m).get("BRK"), 3, "counted for the account row");
  eq(cashMovements([stock({ archived: true })], events, [broker]).length, 3, "a sold (archived) holding's money still arrived");
  eq(cashMovements([stock({ cashAccountId: undefined })], events, [broker]).length, 0, "not linked: nothing");
  eq(cashMovements([stock({ cashLinkFrom: "bad" })], events, [broker]).length, 0, "a broken start date: nothing");
  eq(cashMovements([stock({ cashAccountId: "USDB" })], events, [broker, usdBroker]).length, 0, "an account in another currency is ignored, not converted");
  eq(cashMovements([stock({ cashAccountId: "CARD" })], events, [broker, card]).length, 0, "a card is ignored");
  eq(cashMovements([stock({ cashAccountId: "GONE" })], events, [broker]).length, 0, "a deleted account is ignored");
  eq(cashMovements([stock({ onchain: { chain: "solana", address: "x" } as Holding["onchain"] })], events, [broker]).length, 0, "a wallet holding is ignored");
  eq(cashMovements([stock({ cashLinkFrom: "2025-06-01" })], events, [broker]).length, 2, "events from the start day on count, that day included");
  const nan = ev({ id: "n", date: "2025-03-01", type: "buy", units: Number.NaN, price: 1 });
  eq(cashMovements([stock()], [...events, nan], [broker]).length, 3, "a broken amount moves nothing");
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
  const m = cashMovements([stock()], events, [broker]);
  // 100,000 - 10,020 + 5,990 + 300 = 96,270.
  eq(accountBalances([broker], [], undefined, undefined, m).get("BRK"), 96270, "the account: 100,000 - 10,020 + 5,990 + 300");
  eq(accountBalances([broker], [], undefined, undefined).get("BRK"), 100000, "without the movements, as before");
  // The holding is p2's: the money moved is p2's, the opening balance stays p1's.
  const m2 = cashMovements([stock({ personId: "p2" })], events, [broker]);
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
  const m = cashMovements([stock()], [before, buy, sell, marked, value], [broker]);
  eq(m.map((x) => x.eventId).join(","), "b1,s1", "the movements leave it out");
  // 100,000 - 10,020 + 5,990 = 95,980: the 300 is the entry the bank statement brought in.
  const credit: Transaction = { id: "t1", date: "2025-07-02", type: "income", accountId: "BRK", personId: "p1", amount: 300, currency: "INR", updatedAt: "" };
  eq(accountBalances([broker], [credit], undefined, undefined, m).get("BRK"), 96270, "with the bank's own entry, the 300 counts once: 100,000 - 10,020 + 5,990 + 300");
  // A deposit's interest payout is a dividend too: the same rule.
  const fd = stock({ id: "FD", fd: { ratePct: 7, compounding: "annually", maturityDate: "2027-01-01" } });
  const payout = ev({ id: "d2", holdingId: "FD", date: "2025-08-01", type: "dividend", amount: 1750, cashElsewhere: true });
  eq(cashMovements([fd], [payout], [broker]).length, 0, "a deposit's interest payout marked the same way moves nothing");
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
  const m = cashMovements([stock()], evs, [broker]);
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

  eq(accountBalances([bank], [], undefined, undefined, cashMovements([fd], [opening], [bank])).get("BANK"), 100000, "the opening came out of the bank: 200,000 - 100,000");

  const withdraw = { mode: "withdraw" as const, date: "2026-01-01", accountId: "BANK", amount: 116665, rate: 1 };
  eq(Object.keys(settleErrors(withdraw, ctx)).length, 0, "withdraw into the linked account: fine");
  ok(settleErrors({ ...withdraw, accountId: "USDB" }, ctx).account?.includes("linked to Bank") === true, "another account is refused");
  ok(settleErrors({ ...withdraw, linkTxnId: "t1" }, ctx).link !== undefined, "tying an entry is refused: the sale is the credit");
  const w = planSettle(withdraw, ctx, tools);
  eq(`${w.txn}|${w.sale.amount}|${w.sale.closes}`, "undefined|116665|true", "no entry written; the sale carries the payout");
  const after = cashMovements([w.holding], [opening, w.sale], [bank]);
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
  const moved = cashMovements([r.holding, ...r.newHoldings], all, [bank]);
  // 200,000 - 100,000 + 116,665 - 100,000 = 116,665: the 16,665 rest is in the bank.
  eq(accountBalances([bank], [], undefined, undefined, moved).get("BANK"), 116665, "the bank: the payout in, the new deposit out, the rest stays");

  const unlinked = { ...ctx, holding: { ...fd, cashAccountId: undefined, cashLinkFrom: undefined } };
  ok(settleErrors(renew, unlinked).rest !== undefined, "unlinked, the rest still needs an account");
  ok(planSettle(withdraw, unlinked, tools).txn !== undefined, "unlinked, the withdraw still writes its entry");
  // An older copy settled it the old way: archived, with an "FD settled" entry and no sale. The
  // repair ties the entry to the new sale, and the bank counts the 116,665 once, from the entry.
  const entry: Transaction = { id: "old", date: "2026-01-01", type: "income", accountId: "BANK", personId: "p1", amount: 116665, currency: "INR", note: "FD settled: Bank FD", updatedAt: "" };
  const tiedSale: HoldingEvent = { id: "rs", holdingId: "FD", date: "2026-01-01", type: "sell", amount: 116665, closes: true, txnId: "old" };
  const repaired = cashMovements([{ ...fd, archived: true }], [opening, tiedSale], [bank]);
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
    accountBalances([bank], txns, undefined, undefined, cashMovements(holdings, events, [bank])).get("BANK");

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
    cashMovements([{ ...linked, archived: true }], [{ id: "ab", holdingId: "F", date: "2026-03-01", type: "buy", units: 1, price: 100 }], accounts)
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
    cashMovements([linked], [...events, unticked], accounts)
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

done();
