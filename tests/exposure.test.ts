// Tests for the Dashboard's "By account / broker" split (domain/exposure). Expected figures are
// worked out by hand in the comments. Run with tsx (see package.json).

import { balanceChecks, tradeTwins } from "../src/features/portfolio/domain/balance-checks";
import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { balanceOn, correctionAmount, correctionEntry, laterOn } from "../src/features/portfolio/domain/balance-correction";
import { exposureOwners, exposureParts, exposureRows, UNASSIGNED } from "../src/features/portfolio/domain/exposure";
import { accountBalances, accountBalancesByPerson, netWorth, totalReturn } from "../src/features/portfolio/domain/networth";
import type { Account, Category, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { done, eq, near, ok, section } from "./_harness";

// Display in INR; 1 USD = 85 INR.
const fx: FxTable = { base: "INR", rates: { INR: 1, USD: 1 / 85 } };
const broker: Account = { id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1" };
const bank: Account = { id: "BANK", name: "Bank", type: "bank", currency: "INR", personId: "p1" };
const usd: Account = { id: "USD", name: "Dollars", type: "bank", currency: "USD", personId: "p2" };
const h = (id: string, over: Partial<Holding> = {}): Holding => ({
  id,
  name: id,
  personId: "p1",
  accountId: "BRK",
  assetClass: "equity",
  currency: "INR",
  incomeMode: "payout",
  ...over,
});
const buy = (holdingId: string): HoldingEvent => ({ id: `b-${holdingId}`, holdingId, date: "2025-01-01", type: "buy", units: 1, price: 100 });
const valueOnly = (holdingId: string): HoldingEvent => ({ id: `v-${holdingId}`, holdingId, date: "2025-01-01", type: "valuation", amount: 100 });

// Cash: broker 1,00,000 (p1); bank 50,000 of p1's and -20,000 of p2's (30,000 in all); $1,000 of p2's.
const balancesByPerson = new Map([
  ["BRK", new Map([["p1", 100000]])],
  ["BANK", new Map([["p1", 50000], ["p2", -20000]])],
  ["USD", new Map([["p2", 1000]])],
]);
// Holdings: shares 11,000 in the broker (p1, bought); a fund 4,000 in the broker (p2, value only);
// a dollar ETF $100 = 8,500 with no account (p2).
const holdings = [h("EQ"), h("MF", { personId: "p2" }), h("ETF", { personId: "p2", accountId: undefined, currency: "USD" })];
const holdingValues = new Map<string, number | null>([["EQ", 11000], ["MF", 4000], ["ETF", 100]]);
const events = new Map<string, HoldingEvent[]>([["EQ", [buy("EQ")]], ["MF", [valueOnly("MF")]], ["ETF", [buy("ETF")]]]);
const input = { accounts: [broker, bank, usd], balancesByPerson, holdings, holdingValues, eventsByHolding: events, fx };
const parts = exposureParts(input);
const show = (rows: ReturnType<typeof exposureRows>): string => rows.map((r) => `${r.id}:${Math.round(r.value)}`).join(" ");

section("[exposure] everyone, cash and holdings");
{
  const rows = exposureRows(parts, "all", "all");
  // Broker 1,00,000 + 11,000 + 4,000 = 1,15,000; dollars 85,000; bank 30,000; unassigned 8,500.
  eq(show(rows), `BRK:115000 USD:85000 BANK:30000 ${UNASSIGNED}:8500`, "each account's cash plus its holdings, largest first");
  eq(`${rows[0].cash}|${rows[0].holdings}`, "100000|15000", "the broker's split: cash 1,00,000, holdings 15,000");
  near(rows.reduce((t, r) => t + r.pct, 0), 100, 1e-9, "the shares add up to 100%");
  // The same assets net worth counts (no account is negative in all here).
  const nw = netWorth({
    accounts: [broker, bank, usd],
    balances: new Map([["BRK", 100000], ["BANK", 30000], ["USD", 1000]]),
    balancesByPerson,
    holdings,
    holdingValues,
    fx,
  });
  near(rows.reduce((t, r) => t + r.value, 0), nw.assets, 1e-6, "in all, the net-worth assets split by account");
}

section("[exposure] an emptied account has no row, though its cents don't add up to 0 exactly (BUG-202)");
{
  // 250.30 less 100.10 and 150.20 leaves 0.00000000000003. The joint bank account: 0.10 and 0.20 against -0.30.
  const left = 250.3 - 100.1 - 150.2;
  ok(left > 0 && 0.1 + 0.2 - 0.3 > 0, "(both leave a little above 0)");
  const emptied = exposureParts({
    ...input,
    balancesByPerson: new Map([
      ["BRK", new Map([["p1", left]])],
      ["BANK", new Map([["p1", 0.1 + 0.2], ["p2", -0.3]])],
      ["USD", new Map([["p3", left]])],
    ]),
  });
  const rows = exposureRows(emptied, "all", "all");
  eq(show(rows), `BRK:15000 ${UNASSIGNED}:8500`, "only what has something in it");
  eq(`${rows[0].cash} ${rows[0].cashNative}`, "0 0", "the broker has its holdings and no cash");
  eq(emptied.unlinked.size, 0, "so nobody is asked to link the shares to it");
  eq(exposureRows(emptied, "all", "cash").length, 0, "no cash anywhere");
  eq(exposureOwners(emptied).join(","), "p1,p2", "and p3, who has nothing, isn't one to choose");
  const cent = exposureParts({ ...input, balancesByPerson: new Map([["BRK", new Map([["p1", 0.01]])]]) });
  eq(exposureRows(cent, "all", "cash").map((r) => `${r.id} ${r.cash}`).join(), "BRK 0.01", "one paisa is still money");
}

section("[exposure] filters");
{
  eq(show(exposureRows(parts, "all", "holdings")), `BRK:15000 ${UNASSIGNED}:8500`, "holdings only: what Investments shows per account");
  eq(show(exposureRows(parts, "all", "cash")), "BRK:100000 USD:85000 BANK:30000", "cash only");
  // p1: broker 1,00,000 + 11,000; bank 50,000 (their own share, before p2's overdraft).
  eq(show(exposureRows(parts, "p1", "all")), "BRK:111000 BANK:50000", "one person: their cash share and their holdings");
  // p2: dollars 85,000; unassigned ETF 8,500; broker fund 4,000; bank share -20,000 counts as 0.
  eq(show(exposureRows(parts, "p2", "all")), `USD:85000 ${UNASSIGNED}:8500 BRK:4000`, "a negative share is not exposure");
  eq(exposureOwners(parts).join(","), "p1,p2", "the owners to choose from");
  const overdrawn = exposureParts({ ...input, balancesByPerson: new Map([["BRK", new Map([["p1", -100]])]]) });
  eq(show(exposureRows(overdrawn, "p1", "all")), "BRK:11000", "and a debt takes nothing off the holdings beside it");
}

section("[exposure] cash that may still hold money spent on holdings");
{
  ok(parts.unlinked.has("BRK"), "the broker has cash beside bought shares that aren't linked to it");
  eq(parts.unlinked.size, 1, "the dollar ETF has no account, and the bank has no holdings");
  const linked = exposureParts({ ...input, holdings: [h("EQ", { cashAccountId: "BRK", cashLinkFrom: "2025-01-01" }), holdings[1], holdings[2]] });
  eq(linked.unlinked.size, 0, "linked: no warning (the value-only fund spent nothing)");
  const empty = exposureParts({ ...input, balancesByPerson: new Map([["BRK", new Map([["p1", 0]])]]) });
  eq(empty.unlinked.size, 0, "no cash in the account: nothing to count twice");
  // Filed under the broker but paid from the bank, and linked there: its money already moves.
  const paidFromBank = exposureParts({ ...input, holdings: [h("EQ", { cashAccountId: "BANK", cashLinkFrom: "2025-01-01" }), holdings[1], holdings[2]] });
  eq(paidFromBank.unlinked.size, 0, "linked to the bank it was paid from: the broker isn't flagged");
  // A plain holding's opening with an amount: a link wouldn't move it, so nothing to fix.
  const openingOnly = exposureParts({
    ...input,
    eventsByHolding: new Map([["EQ", [{ id: "o", holdingId: "EQ", date: "2025-01-01", type: "opening", amount: 10000 }]], ["MF", []], ["ETF", []]]),
  });
  eq(openingOnly.unlinked.size, 0, "an opening of a holding that isn't a deposit moves no cash: not flagged");
  // A deposit's opening does move cash once linked: flagged.
  const fdOpening = exposureParts({
    ...input,
    holdings: [h("EQ", { assetClass: "debt", fd: { ratePct: 7, compounding: "quarterly" } }), holdings[1], holdings[2]],
    eventsByHolding: new Map([["EQ", [{ id: "o", holdingId: "EQ", date: "2025-01-01", type: "opening", amount: 10000 }]], ["MF", []], ["ETF", []]]),
  });
  ok(fdOpening.unlinked.has("BRK"), "a deposit's opening would come out of the cash: flagged");
  // Another currency than the account: it can't be linked there, so the hint would be advice nobody can follow.
  const otherCcy = exposureParts({ ...input, holdings: [h("EQ", { currency: "USD" }), holdings[1], holdings[2]] });
  eq(otherCcy.unlinked.size, 0, "a dollar holding in a rupee broker can't be linked there: not flagged");
  // A link that no longer holds (no start date) is no link: flagged again.
  const broken = exposureParts({ ...input, holdings: [h("EQ", { cashAccountId: "BRK" }), holdings[1], holdings[2]] });
  ok(broken.unlinked.has("BRK"), "a link with no start date doesn't move anything: flagged");
}

section("[exposure] currency and the interest estimate");
{
  const withInterest = exposureParts({ ...input, interestByAccount: new Map([["BANK", 2000], ["USD", 10]]) });
  const rows = exposureRows(withInterest, "all", "all");
  const usdRow = rows.find((r) => r.id === "USD")!;
  eq(`${usdRow.currency}|${usdRow.cashNative}|${Math.round(usdRow.cash)}`, "USD|1000|85000", "the dollar account: $1,000, shown as 85,000");
  eq(Math.round(usdRow.interest), 850, "its $10 of estimated interest, 850 in rupees");
  eq(rows.find((r) => r.id === "BANK")!.interest, 2000, "the bank's 2,000 of estimated interest");
  eq(rows.find((r) => r.id === UNASSIGNED)!.currency, undefined, "unassigned holdings have no account currency");
  // The estimate is the account owner's (the bank is p1's): p2's view of the bank shows none.
  eq(exposureRows(withInterest, "p2", "cash").find((r) => r.id === "BANK"), undefined, "p2's bank share is overdrawn: no row");
  eq(exposureRows(withInterest, "p1", "cash").find((r) => r.id === "BANK")!.interest, 2000, "p1 sees the bank's estimate");
}

section("[home screen] the cards add up the same money");
{
  // A bank earning 4% a year credited yearly: 1,00,000 from 2025-01-01, 20,000 out on 2025-07-02.
  const sav: Account = { id: "SAV", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2025-01-01", interest: { ratePct: 4, frequency: "annually" } };
  const out: Transaction = { id: "x1", date: "2025-07-02", type: "expense", accountId: "SAV", personId: "p1", amount: 20000, currency: "INR", updatedAt: "" };
  const interest = new Map<string, number>();
  const byPerson = accountBalancesByPerson([sav], [out], undefined, "2026-01-01", undefined, interest);
  // 2025-01-01 to 2025-07-02 is 182 days on 1,00,000, then 183 days on 80,000, at 4% / 365:
  // 1,994.52 + 1,604.38 = 3,598.90.
  near(interest.get("SAV")!, 100000 * 0.04 * 182 / 365 + 80000 * 0.04 * 183 / 365, 1e-6, "the estimate by hand: 3,598.90");
  near(byPerson.get("SAV")!.get("p1")!, 80000 + interest.get("SAV")!, 1e-6, "the balance is the entries plus the estimate, once");
  near(accountBalances([sav], [out], undefined, "2026-01-01").get("SAV")! - accountBalances([sav], [out]).get("SAV")!, interest.get("SAV")!, 1e-6, "and the estimate is the only difference interest makes");
  // Net worth, its owners and its classes, and the by-account rows, all from the same figures.
  const eqH = h("EQ", { accountId: "SAV" });
  const balances = new Map([["SAV", byPerson.get("SAV")!.get("p1")!]]);
  const nw = netWorth({ accounts: [sav], balances, balancesByPerson: byPerson, holdings: [eqH], holdingValues: new Map([["EQ", 5000]]), fx });
  const people = Object.values(nw.byPerson).reduce((t, v) => t + v, 0);
  const classes = Object.values(nw.byAssetClass).reduce((t, v) => t + (v ?? 0), 0);
  const rows = exposureRows(exposureParts({ accounts: [sav], balancesByPerson: byPerson, holdings: [eqH], holdingValues: new Map([["EQ", 5000]]), eventsByHolding: new Map(), fx }), "all", "all");
  near(people, nw.total, 1e-6, "the owners add up to net worth");
  near(classes, nw.assets, 1e-6, "the allocation adds up to the assets");
  near(rows.reduce((t, r) => t + r.value, 0), nw.assets, 1e-6, "the by-account rows add up to the assets");
}

section("[home screen] records that count money twice");
{
  const sav: Account = { id: "SAV", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2025-01-01", interest: { ratePct: 4, frequency: "quarterly" } };
  const cats: Category[] = [{ id: "c-int", name: "Interest" } as Category, { id: "c-sal", name: "Salary" } as Category];
  const t = (id: string, date: string, over: Partial<Transaction> = {}): Transaction => ({ id, date, type: "income", accountId: "SAV", personId: "p1", amount: 1000, currency: "INR", updatedAt: "", ...over });
  const txns = [
    t("i1", "2025-03-31", { note: "SB INTEREST CREDIT" }),
    t("i2", "2025-06-30", { note: "Int.Pd:01-04-2025 to 30-06-2025" }),
    t("i3", "2025-09-30", { categoryId: "c-int" }),
    t("f1", "2025-10-01", { note: "FD interest payout" }), // a deposit's interest, not this account's
    t("s1", "2025-10-05", { note: "Salary", categoryId: "c-sal", amount: 50000 }),
    t("r1", "2025-12-31", { note: "Interest", excludeFromBalance: true }), // reporting only: fine
    t("e1", "2024-12-15", { type: "expense", amount: 3000 }), // before the opening date
    t("e2", "2024-12-20", { note: "interest", amount: 500 }), // before: not after the estimate starts
  ];
  const checks = balanceChecks([sav], txns, cats);
  eq(checks.map((c) => `${c.kind}:${c.count}:${c.amount}`).join(" "), "interest-entries:3:3000 before-opening:2:-2500", "three interest credits beside the estimate; two entries before the opening date");
  eq(balanceChecks([{ ...sav, interest: undefined }], txns, cats).map((c) => c.kind).join(), "before-opening", "no estimate: interest entries are the only interest, fine");
  // A linked holding's buy dated before the "As of" date is counted twice the same way.
  const brk: Account = { id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2026-01-01" };
  const fund: Holding = { id: "F", name: "Fund", personId: "p1", accountId: "BRK", assetClass: "equity", currency: "INR", incomeMode: "accumulating", cashAccountId: "BRK", cashLinkFrom: "2025-06-01" };
  const buys: HoldingEvent[] = [
    { id: "b1", holdingId: "F", date: "2025-06-01", type: "buy", units: 10, price: 1000, fee: 20 },
    { id: "b2", holdingId: "F", date: "2026-02-01", type: "buy", units: 1, price: 1000 },
  ];
  const moves = cashMovements([fund], buys, [brk], "2026-12-31");
  eq(
    balanceChecks([brk], [], cats, moves).map((c) => `${c.kind}:${c.count}:${c.trades}:${c.amount}`).join(" "),
    "before-opening:0:1:-10020",
    "a linked buy before the opening balance's date is flagged (the February one isn't)",
  );
  eq(balanceChecks([brk], [], cats).length, 0, "without the movements nothing is flagged, as before");
  // A statement imported into the account a holding's cash is linked to: the bank's line for a
  // linked buy moves the balance a second time.
  {
    const bank: Account = { id: "A1", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 50000, openingBalanceDate: "2026-02-01" };
    const eqH: Holding = { id: "EQ", name: "Shares", personId: "p1", accountId: "A1", assetClass: "equity", currency: "INR", incomeMode: "accumulating", cashAccountId: "A1", cashLinkFrom: "2026-02-01" };
    const evs: HoldingEvent[] = [{ id: "eb1", holdingId: "EQ", date: "2026-02-10", type: "buy", units: 10, price: 2000 }];
    const bt = (id: string, date: string, type: Transaction["type"], amount: number, over: Partial<Transaction> = {}): Transaction => ({ id, date, type, accountId: "A1", personId: "p1", amount, currency: "INR", updatedAt: "", ...over });
    const rows = [
      bt("h1", "2026-02-05", "expense", 700),
      bt("x1", "2026-01-20", "expense", 3000),
      bt("x2", "2026-02-10", "expense", 20000, { note: "Broker" }),
      bt("x3", "2026-02-15", "income", 10000),
      bt("x4", "2026-02-16", "expense", 450),
    ];
    const mv = cashMovements([eqH], evs, [bank], "2026-12-31");
    const usd: Account = { id: "U1", name: "US Bank", type: "bank", currency: "USD", personId: "p1" };
    const accs = [bank, { ...bank, id: "B2", name: "Other bank" }, usd];
    eq(
      balanceChecks([bank], rows, cats, mv).map((c) => `${c.kind}:${c.count}:${c.amount}`).join(" "),
      "before-opening:1:-3000 trade-entries:1:-20000",
      "the bank's line for the linked buy is flagged beside the row before the opening date",
    );
    eq(balanceChecks([bank], rows.map((r) => (r.id === "x2" ? { ...r, excludeFromBalance: true } : r)), cats, mv).map((c) => c.kind).join(), "before-opening", "marked For reporting only: no longer flagged");
    eq(balanceChecks([bank], rows.filter((r) => r.id !== "x2"), cats, mv).map((c) => c.kind).join(), "before-opening", "no such line: nothing flagged");
    const at = (date: string, extra: Partial<Transaction> = {}) => tradeTwins("A1", [bt("y", date, "expense", 20000, extra)], mv, accs).length;
    eq(`${at("2026-02-14")}${at("2026-02-06")}${at("2026-02-15")}${at("2026-02-05")}`, "1100", "within 4 days either side, not 5");
    eq(tradeTwins("A1", [bt("y", "2026-02-10", "income", 20000)], mv, accs).length, 0, "money in doesn't match a buy");
    eq(tradeTwins("A1", [bt("y", "2026-02-10", "expense", 20000.01)], mv, accs).length, 0, "a different amount doesn't match");
    eq(tradeTwins("A1", [bt("y", "2026-02-10", "transfer", 20000, { transferToAccountId: "B2" })], mv, accs).length, 1, "a transfer out for the same money matches");
    eq(tradeTwins("A1", [bt("y", "2026-02-10", "transfer", 20000, { transferToAccountId: "GONE" })], mv, accs).length, 0, "a transfer to a deleted account doesn't move the balance, so it isn't flagged");
    // The correction dialog asks with every account and keeps this one's checks: a transfer to the
    // broker for the buy's money is flagged there as on the Dashboard.
    const toBroker = [...rows.filter((r) => r.id !== "x2"), bt("x5", "2026-02-11", "transfer", 20000, { transferToAccountId: "B2" })];
    eq(
      balanceChecks(accs, toBroker, cats, mv).filter((c) => c.accountId === "A1").map((c) => `${c.kind}:${c.count}`).join(" "),
      "before-opening:1 trade-entries:1",
      "a transfer out for the buy's money is flagged when every account is passed",
    );
    const inSale = cashMovements([eqH], [...evs, { id: "es9", holdingId: "EQ", date: "2026-03-02", type: "sell", units: 5, price: 2200, fee: 15 }], [bank], "2026-12-31");
    const fromUsd = (over: Partial<Transaction>) => [bt("y", "2026-03-03", "transfer", 10985, { accountId: "U1", transferToAccountId: "A1", currency: "USD", ...over })];
    eq(tradeTwins("A1", fromUsd({}), inSale, accs).length, 0, "dollars in with no arriving amount aren't compared with rupees");
    eq(tradeTwins("A1", fromUsd({ amount: 131, transferToAmount: 10985 }), inSale, accs).length, 1, "with the arriving amount they are");
    eq(
      tradeTwins("A1", [bt("far", "2026-02-13", "expense", 20000), bt("near", "2026-02-11", "expense", 20000)], mv, accs).map((t) => t.id).join(),
      "near",
      "two lines, one trade: only the nearer is flagged",
    );
    const two: HoldingEvent[] = [...evs, { id: "eb2", holdingId: "EQ", date: "2026-02-12", type: "buy", units: 10, price: 2000 }];
    eq(tradeTwins("A1", [bt("y", "2026-02-11", "expense", 20000)], cashMovements([eqH], two, [bank], "2026-12-31"), accs).length, 1, "two trades, one line: flagged once");
    const sold: HoldingEvent[] = [...evs, { id: "es1", holdingId: "EQ", date: "2026-03-02", type: "sell", units: 5, price: 2200, fee: 15 }];
    eq(tradeTwins("A1", [bt("y", "2026-03-04", "income", 10985)], cashMovements([eqH], sold, [bank], "2026-12-31"), accs).length, 1, "a sale's proceeds less the fee match the credit");
    eq(tradeTwins("A1", [bt("y", "2026-02-10", "expense", 20000, { accountId: "B2" })], mv, accs).length, 0, "a line on another account isn't this one's");
  }
  eq(balanceChecks([{ ...sav, openingBalance: 0 }], txns, cats).map((c) => c.kind).join(), "interest-entries", "no opening balance: nothing to count twice before it");
  eq(balanceChecks([{ ...sav, openingBalanceDate: undefined }], txns.filter((x) => !x.id.startsWith("e")), cats).length, 1, "no date: the estimate starts at the first entry, later interest entries still count");
  // Interest that isn't this account's own, and words that only contain "interest".
  const others = [
    t("o1", "2025-03-01", { note: "Pinterest ad refund" }),
    t("o2", "2025-03-02", { note: "Interest on IT refund" }),
    t("o3", "2025-03-03", { note: "Bond interest" }),
    t("o4", "2025-03-04", { note: "RD INTEREST" }),
    t("o5", "2025-03-05", { note: "Sweep-in deposit interest" }),
    t("o6", "2025-03-06", { note: "SB Interest" }),
  ];
  eq(balanceChecks([sav], others, cats).map((c) => `${c.kind}:${c.count}`).join(), "interest-entries:1", "only the savings interest is flagged");
  // A rate history that ends at 0%: the estimate still adds interest for the months at 4%, so it is still checked.
  const stopped: Account = { ...sav, interest: { ratePct: 0, frequency: "quarterly" }, interestHistory: [{ from: "", ratePct: 4 }, { from: "2025-07-01", ratePct: 0 }] };
  eq(balanceChecks([stopped], [t("i1", "2025-03-31", { note: "SB INTEREST CREDIT" })], cats).map((c) => c.kind).join(), "interest-entries", "a rate that later stopped still estimates interest");
}

section("[balance correction] set an account to the bank's figure");
{
  const inr = (): FxTable => fx;
  const sav: Account = { id: "SAV", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2025-01-01", interest: { ratePct: 4, frequency: "quarterly" } };
  const plain: Account = { ...sav, id: "CUR", interest: undefined };
  const t = (id: string, date: string, amount: number, accountId = "CUR"): Transaction => ({ id, date, type: "expense", accountId, personId: "p1", amount, currency: "INR", updatedAt: "" });
  const state = { accounts: [sav, plain], transactions: [t("a", "2025-03-01", 5000), t("b", "2025-08-01", 7000)], holdings: [], holdingEvents: [] };
  // No interest: 1,00,000 - 5,000 by 2025-06-30; the August entry isn't there yet.
  eq(balanceOn(plain, state, inr, "2025-06-30"), 95000, "the balance on a day counts entries up to that day only");
  eq(balanceOn(plain, state, inr, "2025-12-31"), 88000, "and at year end, both");
  eq(correctionAmount(88000, 87650.254), -349.75, "the difference, rounded to the cent (87,650.254 less 88,000 is -349.746)");
  eq(correctionAmount(88000, 88000.001), 0, "a difference under half a cent is no difference");
  const e = correctionEntry(plain, -349.75, "2025-12-31", "  ", "fix1", false)!;
  eq(`${e.type}|${e.amount}|${e.excludeFromReports}|${e.excludeFromBalance}|${e.note}|${e.personId}|${e.currency}`, "expense|349.75|true|undefined|Balance correction|p1|INR", "too much in the app: an expense out of reports, in the balance, owned by the account's owner");
  eq(correctionEntry(plain, 120, "2025-12-31", "Bank fee refund", "fix2", false)?.type, "income", "too little: income");
  eq(correctionEntry(plain, 0, "2025-12-31", "", "fix3", false), undefined, "no difference: no entry");
  // Round trip with interest on: after the entry, the app shows the bank's figure on that day.
  const before = balanceOn(sav, state, inr, "2025-12-31");
  ok(before > 100000, "the savings balance includes its interest estimate");
  const bank = 103210.5;
  const fix = correctionEntry(sav, correctionAmount(before, bank), "2025-12-31", "", "fix4", false)!;
  const after = { ...state, transactions: [...state.transactions, fix] };
  near(balanceOn(sav, after, inr, "2025-12-31"), bank, 0.005, "after the correction the app shows the bank's 1,03,210.50 on that day");
  near(balanceOn(sav, after, inr, "2025-06-30"), balanceOn(sav, state, inr, "2025-06-30"), 1e-9, "and earlier days are unchanged");
}


section("[balance correction] entries dated after the day");
{
  const inr = (): FxTable => fx;
  const cur: Account = { id: "CUR", name: "Current", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2025-01-01" };
  const other: Account = { id: "OTH", name: "Other", type: "bank", currency: "INR", personId: "p1" };
  const tx = (id: string, date: string, over: Partial<Transaction>): Transaction => ({ id, date, type: "expense", accountId: "CUR", personId: "p1", amount: 0, currency: "INR", updatedAt: "", ...over });
  const state = {
    accounts: [cur, other],
    transactions: [
      tx("a", "2025-06-01", { amount: 500 }),
      tx("b", "2025-12-28", { amount: 200 }), // rent typed ahead
      tx("c", "2025-12-30", { type: "transfer", accountId: "OTH", transferToAccountId: "CUR", amount: 50 }),
      tx("d", "2025-12-29", { amount: 999, excludeFromBalance: true }), // reporting only: not in the balance
    ],
    holdings: [],
    holdingEvents: [],
  };
  const l = laterOn(cur, state, inr, "2025-12-15", "2026-12-31");
  // -200 + 50 = -150, from two entries.
  eq(`${l.count}|${l.net}`, "2|-150", "two entries after the 15th, -150 together");
  eq(balanceOn(cur, state, inr, "2025-12-15") + l.net, balanceOn(cur, state, inr, "2099-01-01"), "the day's balance plus them is the balance with everything");
  eq(laterOn(cur, state, inr, "2025-12-31", "2026-12-31").count, 0, "none after the 31st");
}

section("[balance correction] in the total return it is money in or out, not a gain or loss");
{
  const inr = (): FxTable => fx;
  // 1,00,000 on 2025-01-01, no interest, nothing else: worth 1,00,000 a year later, 0% a year.
  const cur: Account = { id: "CUR", name: "Current", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2025-01-01" };
  const before = totalReturn([], new Map(), [cur], [], "INR", inr, "2026-01-01");
  near(before.xirr ?? NaN, 0, 1e-9, "before: 0% a year");
  // The bank shows 95,000 on 2025-07-01: 5,000 of spending was never entered. The correction takes
  // it out as money that left, so the account still earned 0%: -1,00,000, +5,000 out, +95,000 now.
  const fix = correctionEntry(cur, correctionAmount(100000, 95000), "2025-07-01", "", "fix", false)!;
  const after = totalReturn([], new Map(), [cur], [fix], "INR", inr, "2026-01-01");
  near(after.xirr ?? NaN, 0, 1e-9, "after a correction of -5,000: still 0% a year");
  near(after.value, 95000, 1e-9, "and the account is worth 95,000");
  // With interest: 4% a year, credited quarterly, on the corrected balance after the correction.
  const sav: Account = { ...cur, id: "SAV", interest: { ratePct: 4, frequency: "quarterly" } };
  const r0 = totalReturn([], new Map(), [sav], [], "INR", inr, "2026-01-01").xirr ?? NaN;
  const fix2 = correctionEntry(sav, -5000, "2025-07-01", "", "fix2", false)!;
  const r1 = totalReturn([], new Map(), [sav], [fix2], "INR", inr, "2026-01-01").xirr ?? NaN;
  // The estimate's own rate, 4% compounded quarterly, is about 4.06%: the correction leaves it there.
  ok(Math.abs(r0 - r1) < 0.0005 && r1 > 0.039 && r1 < 0.042, `the interest estimate's return stays about the same: ${(r0 * 100).toFixed(3)}% then ${(r1 * 100).toFixed(3)}%`);
}

done();
