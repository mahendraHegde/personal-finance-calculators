// Net worth at each month end, and the money put in (B05). The figures of the first section are worked out
// by hand. The last one compares the walk through the records with working out each month on its own.

import { cashMovements, withAutoPayouts } from "../src/features/portfolio/domain/cash-link";
import { makeFxAt, monthEndRates, snapshotDates, withRateHistory, type RateHistory } from "../src/features/portfolio/domain/fx-history";
import { currentHoldingValue, withFdAccrual } from "../src/features/portfolio/domain/holdings";
import { AUTO_VALUATION_NOTE, WALLET_ANSWER_NOTE, WALLET_VALUATION_NOTE, walletAnswerId } from "../src/features/portfolio/domain/marks";
import { accountBalances, netWorth } from "../src/features/portfolio/domain/networth";
import { historyPoints, historyRatePoints, monthEnds, type HistoryPoint } from "../src/features/portfolio/domain/networth-history";
import type { Account, FxRateSnapshot, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import { moneyLabel, moneyTicks, monthTicks } from "../src/features/portfolio/ui/chart-ticks";
import { groupByHolding } from "../src/features/portfolio/ui/helpers";
import { rebase, type FxTable } from "../src/lib/money/currency";
import { done, eq, ok, section } from "./_harness";

const TODAY = "2026-06-20";
const saved = (date: string, INR: number, more: Record<string, number> = {}): FxRateSnapshot => ({ id: `fx-${date}`, date, base: "USD", rates: { USD: 1, INR, ...more } });
/** A dollar was 80 rupees until March, 100 from April, and is 125 now. */
const RATES = [saved("2026-01-01", 80), saved("2026-04-01", 100), saved("2026-06-01", 125)];

const account = (id: string, over: Partial<Account> = {}): Account => ({ id, name: id, type: "bank", currency: "INR", personId: "p", ...over });
let n = 0;
const entry = (type: Transaction["type"], date: string, amount: number, accountId: string, over: Partial<Transaction> = {}): Transaction =>
  ({ id: `t${++n}`, date, type, amount, currency: "INR", accountId, personId: "p", description: "", ...over }) as Transaction;
const holding = (id: string, over: Partial<Holding> = {}): Holding => ({ id, name: id, personId: "p", assetClass: "equity", currency: "INR", incomeMode: "accumulating", ...over });
const event = (holdingId: string, type: HoldingEvent["type"], date: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: `e${++n}`, holdingId, type, date, ...over });

interface Book {
  accounts?: Account[];
  transactions?: Transaction[];
  holdings?: Holding[];
  events?: HoldingEvent[];
  rates?: FxRateSnapshot[];
  base?: string;
  today?: string;
  exact?: (date: string, currency: string) => boolean;
  /** Past rates that were fetched. */
  fetched?: RateHistory;
}

/** The app's own figures of today, and the points, as the Dashboard makes them. */
function history(book: Book) {
  const { accounts = [], transactions = [], holdings = [], events = [], rates = RATES, base = "INR", today = TODAY, exact, fetched = {} } = book;
  const newest = rates[rates.length - 1]!;
  const fx: FxTable = rebase({ base: "USD", rates: newest.rates }, base);
  const fxAt = makeFxAt(rates, base, fx, today);
  const byHolding = groupByHolding(withAutoPayouts(holdings, events, accounts, today));
  const movements = cashMovements(holdings, events, accounts, today);
  const values = new Map(holdings.map((h) => [h.id, currentHoldingValue(withFdAccrual(h, byHolding.get(h.id) ?? [], today))]));
  const now = netWorth({ accounts, balances: accountBalances(accounts, transactions, fxAt, today, movements), holdings, holdingValues: values, fx });
  const walked = monthEnds({ accounts, transactions, holdings, byHolding, movements, fx, fxAt, today });
  const points = historyPoints(walked, withRateHistory(monthEndRates(rates, base, fx, today), fetched, base, snapshotDates(rates), today), { netWorth: now, holdingValues: values }, exact);
  return { now, walked, points, on: (date: string): HistoryPoint => points.find((p) => p.date === date)! };
}
const figures = (p: HistoryPoint): string => [p.total, p.cash, p.investments, p.debts, p.putIn].map((v) => (v === null ? "none" : String(Math.round(v * 100) / 100))).join(" ");

section("Each month end as worked out by hand (B05)");
{
  const h = history({
    accounts: [account("bank", { openingBalance: 100_000, openingBalanceDate: "2026-01-10" }), account("card", { type: "creditcard" }), account("dollars", { currency: "USD", openingBalance: 100, openingBalanceDate: "2026-02-15" })],
    transactions: [
      entry("expense", "2026-01-20", 10_000, "bank"),
      entry("income", "2026-02-05", 50_000, "bank"),
      entry("expense", "2026-02-20", 5_000, "card"),
      entry("transfer", "2026-03-05", 5_000, "bank", { transferToAccountId: "card" }),
      entry("expense", "2026-04-10", 2_000, "bank", { excludeFromBalance: true }),
    ],
    holdings: [holding("fund", { currency: "USD" })],
    events: [event("fund", "buy", "2026-02-10", { units: 10, price: 20, fee: 1 }), event("fund", "valuation", "2026-04-15", { amount: 260 })],
  });
  eq(h.points.map((p) => p.date).join(" "), "2026-01-31 2026-02-28 2026-03-31 2026-04-30 2026-05-31 2026-06-20", "a point at each month end from the first record, and one for today");
  // total, cash, investments, debts, money put in
  eq(figures(h.on("2026-01-31")), "90000 90000 0 0 90000", "January: 100,000 less 10,000 spent");
  // 140,000 in the bank, 100 dollars and 200 dollars of the fund at 80, and 5,000 on the card. The fee of 1 dollar is put in, and gone.
  eq(figures(h.on("2026-02-28")), "159000 148000 16000 5000 159080", "February: the fund counts at what was paid for it");
  eq(figures(h.on("2026-03-31")), "159000 143000 16000 0 159080", "March: paying the card moves money, and adds none");
  // 260 dollars and 100 dollars at 100 rupees now.
  eq(figures(h.on("2026-04-30")), "171000 145000 26000 0 159080", "April: the saved value, at April's rate. An entry for reports only changes nothing");
  eq(figures(h.on("2026-05-31")), "171000 145000 26000 0 159080", "May: nothing happened, so nothing moves");
  eq(figures(h.on(TODAY)), "180000 147500 32500 0 159080", "today: at today's 125");
  eq(h.on(TODAY).total, h.now.total, "the last point is today's net worth");
  eq(h.points.map((p) => p.atCost.join()).join("|"), "|fund|fund|||", "February and March rest on what was paid");
}

section("The opening balance counts from its day, or from the first entry (B05)");
{
  const at = (a: Partial<Account>, ...transactions: Transaction[]): string =>
    history({ accounts: [account("a", { openingBalance: 500, ...a }), account("b", { openingBalance: 1, openingBalanceDate: "2026-02-01" })], transactions })
      .points.map((p) => p.cash - (p.date >= "2026-02" ? 1 : 0))
      .join(" ");
  eq(at({ openingBalanceDate: "2026-04-15" }), "0 0 500 500 500", "from its As of date");
  eq(at({ openingBalanceDate: "2026-04-15" }, entry("income", "2026-03-10", 20, "a")), "0 520 520 520 520", "from an entry before it, as the balance counts both");
  eq(at({ openingBalanceDate: "2026-04-15" }, entry("income", "2026-03-10", 20, "a", { excludeFromBalance: true })), "0 0 500 500 500", "not from one that only counts in reports");
  eq(at({ openingBalanceDate: "2026-04-15" }, entry("transfer", "2026-03-10", 20, "a", { transferToAccountId: "gone" })), "0 0 500 500 500", "nor from a transfer that the balance leaves out");
  const linked = history({ accounts: [account("a", { openingBalance: 500, openingBalanceDate: "2026-04-15" })], holdings: [holding("x", { cashAccountId: "a", cashLinkFrom: "2026-01-01" })], events: [event("x", "buy", "2026-03-10", { amount: 20 })] });
  eq(linked.points.map((p) => p.cash).join(" "), "480 480 480 480", "from the money of an investment before it too");
  eq(at({}, entry("income", "2026-05-10", 20, "a")), "0 0 0 520 520", "without a date, from the first entry");
  eq(at({}), "500 500 500 500 500", "with neither, all along: there is no day to start it on");
}

section("What an investment counts for between its values (B05)");
{
  const worth = (h: Partial<Holding>, ...events: HoldingEvent[]) => {
    const all = history({ holdings: [holding("x", h)], events });
    return { values: all.points.map((p) => Math.round(p.investments * 100) / 100).join(" "), cost: all.points.filter((p) => p.atCost.length > 0).length, without: all.points.filter((p) => p.without.length > 0).length, put: all.points.map((p) => Math.round(p.putIn! * 100) / 100).join(" "), atValue: all.points.filter((p) => p.atValue.length > 0).length, all };
  };
  const buy = (date: string, units: number, price: number) => event("x", "buy", date, { units, price });
  const a = worth({}, buy("2026-02-03", 10, 10), event("x", "valuation", "2026-02-20", { amount: 150 }), buy("2026-03-10", 5, 20), event("x", "sell", "2026-04-10", { units: 3, price: 25 }), event("x", "valuation", "2026-06-02", { amount: 400 }));
  // 150, and 100 for 5 more: 250 for 15 units. Selling 3 of the 15 leaves 200.
  eq(a.values, "150 250 200 200 400", "the last saved value, plus what was bought, less the part sold");
  eq(a.cost, 0, "it rests on a saved value all along");
  eq(a.put, "100 200 125 125 125", "put in: what was paid less what came back");
  eq(a.atValue, 0, "what it cost is known");
  eq(a.all.on(TODAY).overtaken.join(), "", "and its growth");
  const day = worth({}, event("x", "opening", "2026-02-03", { amount: 100 }), event("x", "valuation", "2026-03-10", { amount: 150, createdAt: "2026-03-10T09:00:00Z" }), { ...buy("2026-03-10", 1, 50), createdAt: "2026-03-10T11:00:00Z" }, event("x", "valuation", "2026-06-02", { amount: 210 }));
  eq(day.values, "100 200 200 200 210", "a buy entered after the value of the same day comes on top");
  const back = worth({}, event("x", "buy", "2026-02-03", { amount: 1000 }), event("x", "adjustment", "2026-03-03", { amount: 100 }));
  eq(`${back.values}, ${back.put}`, "1000 900 900 900 0, 1000 900 900 900 0", "an adjustment takes off what it says");
  // 12 units at 50 are 600. Selling 3 of them leaves 450.
  const late = worth({}, buy("2026-02-03", 10, 40), event("x", "valuation", "2026-03-10", { amount: 500, price: 50, note: AUTO_VALUATION_NOTE, createdAt: "2026-03-10T09:00:00Z" }), { ...buy("2026-03-05", 2, 40), createdAt: "2026-06-01T10:00:00Z" }, event("x", "sell", "2026-04-10", { units: 3, price: 60 }));
  eq(late.values.split(" ").slice(0, 4).join(" "), "400 600 450 450", "a live price goes for all units of that day, those entered later too");
  const b = worth({}, event("x", "buy", "2026-02-03", { amount: 1000 }), event("x", "sell", "2026-03-03", { amount: 400 }), event("x", "valuation", "2026-05-02", { amount: 900 }));
  eq(b.values, "1000 600 600 900 900", "without units, a sale takes off what it brought");
  eq(b.cost, 3, "and it is marked until it has a value");
  eq(worth({}, event("x", "buy", "2026-02-03", { amount: 1000 }), event("x", "sell", "2026-03-03", { amount: 1500 })).all.points.map((p) => p.total).join(" "), "1000 0 0 0 0", "and at most all there is");
  // 10 units for 1,000: 8 are left at 800, then 4 at 400.
  eq(worth({}, buy("2026-02-03", 10, 100), event("x", "sell", "2026-03-03", { units: 2, price: 100 }), event("x", "sell", "2026-04-03", { units: 4, price: 100 })).values, "1000 800 400 400 0", "one sale after the other, each from what was left");
  // 1,000 went in without a quantity, and 10 units came on top. The 5 sold are half of those, not of it all.
  const whole = event("x", "opening", "2026-02-03", { amount: 1000 });
  const some = (date: string) => event("x", "sell", date, { units: 5, price: 12 });
  eq(worth({}, whole, buy("2026-03-03", 10, 10), some("2026-04-03")).values, "1000 1100 1040 1040 0", "where part has no quantity, a sale in units takes off what it brought");
  eq(worth({}, whole, buy("2026-02-04", 10, 10), event("x", "valuation", "2026-03-03", { amount: 1200 }), some("2026-04-03")).values, "1100 1200 1140 1140 0", "after a saved value too");
  eq(worth({}, event("x", "valuation", "2026-02-03", { amount: 1000 }), buy("2026-03-03", 10, 10), some("2026-04-03")).values, "1000 1100 1040 1040 0", "or after a value alone, without a buy");
  eq(worth({}, buy("2026-02-03", 10, 100), event("x", "sell", "2026-03-03", { amount: 400 }), some("2026-04-03")).values, "1000 600 540 540 0", "and after a sale without a quantity");
  eq(worth({}, whole, event("x", "sell", "2026-03-03", { amount: 900, closes: true }), buy("2026-04-03", 10, 10), some("2026-05-03")).values.split(" ").slice(0, 4).join(" "), "1000 0 100 50", "but not once all of that was sold");
  // 10 units at 200 are 2,000. 8 of them are sold, so 400 are left.
  eq(worth({}, whole, event("x", "sell", "2026-02-20", { amount: 1100, closes: true }), buy("2026-03-03", 10, 100), event("x", "valuation", "2026-04-03", { amount: 2000 }), event("x", "sell", "2026-05-03", { units: 8, price: 260 })).values, "0 1000 2000 400 0", "also when a value was saved after buying again");
  // Selling the last unit closes the whole holding, also the part without a quantity, as the form says.
  const all = [event("x", "opening", "2026-02-02", { amount: 1000 }), buy("2026-02-03", 10, 100), event("x", "sell", "2026-02-20", { units: 10, price: 120 })];
  eq(worth({}, ...all, buy("2026-03-03", 5, 100), event("x", "valuation", "2026-06-02", { amount: 520 })).values, "0 500 500 500 520", "nor once no unit was left");
  // 0.1 + 0.2 - 0.3 units are 0.00000000000000006.
  eq(worth({}, all[0]!, buy("2026-02-03", 0.1, 100), buy("2026-02-04", 0.2, 100), event("x", "sell", "2026-02-20", { units: 0.3, price: 120 }), buy("2026-03-03", 5, 100)).values, "0 500 500 500 0", "in parts of a unit as well");
  eq(worth({}, ...all, buy("2026-03-03", 10, 100), event("x", "valuation", "2026-04-03", { amount: 2000 }), event("x", "sell", "2026-05-03", { units: 8, price: 260 })).values, "0 1000 2000 400 0", "with a value in between too");
  eq(worth({}, ...all, event("x", "valuation", "2026-03-10", { amount: 77 }), buy("2026-04-03", 5, 100), event("x", "sell", "2026-05-03", { units: 2, price: 150 })).values, "0 0 500 300 0", "or one saved while there was nothing");
  eq(worth({}, ...all, buy("2026-04-03", 5, 100), event("x", "sell", "2026-05-03", { units: 2, price: 150 })).values, "0 0 500 300 0", "and the units of what is bought after it are all known");
  eq(worth({}, event("x", "valuation", "2026-02-02", { amount: 1000 }), ...all.slice(1), buy("2026-03-03", 5, 100)).values, "0 500 500 500 0", "whatever is known of its cost");
  eq(worth({}, ...all, event("x", "buy", "2026-03-03", { amount: 900 }), event("x", "valuation", "2026-03-10", { amount: 950 }), buy("2026-04-03", 2, 100)).values, "0 0 1150 1150 0", "a value saved after more went in without a quantity stands");
  eq(worth({}, event("x", "valuation", "2026-02-03", { amount: 1000 }), event("x", "sell", "2026-03-03", { units: 5, price: 10 })).values, "1000 950 950 950 0", "more units sold than there are on record isn't all of it");
  const sold = worth({}, buy("2026-02-03", 10, 10), event("x", "sell", "2026-04-10", { units: 10, price: 30 }));
  eq(sold.values, "100 100 0 0 0", "sold out, it is worth nothing");
  eq(sold.put, "100 100 -200 -200 -200", "and what it made stays: 300 came back for 100");
  const closed = worth({}, event("x", "buy", "2026-02-03", { amount: 1000 }), event("x", "sell", "2026-04-03", { amount: 400, closes: true }));
  eq(closed.values, "1000 1000 0 0 0", "all of it sold for less than it cost, without units");
  eq(closed.cost, 2, "and nothing rests on a cost any more");
  const again = worth({}, event("x", "buy", "2026-02-03", { amount: 1000 }), event("x", "sell", "2026-03-03", { amount: 400, closes: true }), buy("2026-04-03", 1, 500), event("x", "valuation", "2026-06-02", { amount: 510 }));
  eq(again.values, "1000 0 500 500 510", "bought again after that, only the new buy counts");
  eq(again.put, "1000 600 1100 1100 1100", "and what the sale lost stays lost");
  for (const [what, ...saved] of [["the units it ended with don't count: one of five is sold"], ["nor does a value saved while it was over", event("x", "valuation", "2026-03-10", { amount: 77 })]] as [string, ...HoldingEvent[]][]) {
    const left = worth({}, buy("2026-02-03", 10, 100), event("x", "sell", "2026-03-03", { amount: 400, closes: true }), ...saved, buy("2026-04-03", 5, 100), event("x", "sell", "2026-05-03", { units: 1, price: 90 }));
    eq(left.values.split(" ").slice(0, 4).join(" "), "1000 0 500 400", what);
  }
  eq(worth({}, event("x", "opening", "2026-05-03", { units: 10, amount: 0 })).cost, 1, "what came for nothing is marked too, as it may be worth something");
  // The value of a wallet is read. A buy or sale typed there counts from the next reading on, for today. In a month
  // that is over it is known when the money went in.
  const read = (date: string, amount: number, over: Partial<HoldingEvent> = {}) => event("x", "valuation", date, { amount, note: WALLET_VALUATION_NOTE, createdAt: `${date}T10:00:00Z`, ...over });
  const wallet = worth({}, read("2026-02-03", 500), event("x", "valuation", "2026-03-03", { amount: 600 }), event("x", "buy", "2026-04-03", { amount: 100 }));
  eq(wallet.values, "500 600 700 700 600", "a buy since the wallet was read comes on top, and today counts as net worth does");
  eq(wallet.put, wallet.values, "nobody knows what was paid for what was there before the buy");
  eq(wallet.atValue, 5, "and each month says so");
  eq(wallet.all.on(TODAY).overtaken.join(), "", "so there is no growth that it could make wrong");
  const typed = (type: "buy" | "sell", date: string, over: Partial<HoldingEvent>) => ({ ...event("x", type, date, over), createdAt: "2026-06-19T10:00:00Z" });
  const cost = typed("buy", "2026-02-02", { units: 2, price: 250 });
  const more = worth({}, cost, read("2026-02-20", 500), typed("buy", "2026-03-28", { units: 1, price: 300 }), typed("sell", "2026-04-28", { units: 1, price: 350 }), read("2026-05-05", 470));
  eq(more.values, "500 800 450 470 470", "bought and sold between two readings. What the wallet held isn't known in units, so the sale takes off what it brought");
  eq(more.put, "500 800 450 450 450", "so neither looks like a loss or a gain");
  eq(worth({}, cost, read("2026-02-20", 500), typed("buy", "2026-03-28", { units: 1 })).values, "500 500 500 500 500", "a buy without a price leaves the reading");
  eq(worth({}, read("2026-02-20", 500), typed("buy", "2026-02-20", { units: 2, price: 200 }), read("2026-05-05", 510)).all.points.map((p) => `${p.investments}/${p.putIn}`).join(" "), "500/400 500/400 500/400 510/400 510/400", "one of the same day says what was paid for what was read");
  eq(worth({}, cost, read("2026-02-20", 500), event("x", "valuation", "2026-03-03", { amount: 600 }), typed("sell", "2026-04-28", { units: 1, price: 100 }), read("2026-06-05", 480)).values, "500 600 500 500 480", "also after a value that was typed instead of read");
  // Half a coin was there before the first record, for 1,000. A tenth is bought and sold, and one more bought.
  const tenth = (type: "buy" | "sell", date: string) => typed(type, date, { units: 0.1, price: 2000 });
  eq(worth({}, read("2026-02-03", 1000), tenth("buy", "2026-03-22"), tenth("sell", "2026-03-24"), tenth("buy", "2026-03-28"), read("2026-04-05", 1200)).values, "1000 1200 1200 1200 1200", "selling the coins that were typed doesn't sell those that never were");
  eq(worth({}, read("2026-02-03", 1000), tenth("buy", "2026-03-22"), tenth("sell", "2026-03-24"), read("2026-03-25", 1000), tenth("buy", "2026-03-28"), read("2026-04-05", 1200)).values, "1000 1200 1200 1200 1200", "also when it was read in between");
  eq(worth({}, cost, read("2026-02-20", 500), typed("sell", "2026-03-22", { units: 2, price: 200 }), typed("buy", "2026-03-28", { units: 1, price: 300 }), read("2026-04-05", 310)).values, "500 300 310 310 310", "but it does where all of them were");
  // On 1 April the wallet doesn't list it, and the owner keeps the value: that of 20 February, once more.
  const kept = (amount: number) => read("2026-04-01", amount, { id: walletAnswerId("unlisted", "x", "2026-04-01"), note: WALLET_ANSWER_NOTE.unlisted });
  eq(worth({}, cost, read("2026-02-20", 500), typed("buy", "2026-03-28", { units: 1, price: 300 }), kept(500), read("2026-06-05", 800)).values, "500 800 800 800 800", "a value that was kept knows nothing of a buy before it");
  eq(worth({}, cost, read("2026-02-20", 500), typed("buy", "2026-03-28", { units: 1, price: 300 }), kept(790), read("2026-06-05", 800)).values, "500 800 790 790 800", "unless its amount was put right by hand");
  const w = "w-1";
  const unread = history({ holdings: [holding(w)], events: [event(w, "buy", "2026-05-02", { units: 1 }), event(w, "buy", "2026-06-25", { units: 1, price: 5 })] });
  eq(`${unread.on("2026-05-31").without}|${unread.on("2026-05-31").atCost}|${unread.on(TODAY).without}|${unread.on(TODAY).ahead}`, "w-1||w-1|", "one that was never read, with a buy without a price, is left out, and a value that is typed today counts");
  const since = worth({}, cost, read("2026-05-05", 500), typed("buy", "2026-06-10", { units: 1, price: 300 })).all;
  eq(`${figures(since.on("2026-05-31"))}, ${figures(since.on(TODAY))}`, "500 0 500 0 500, 500 0 500 0 800", "until it is read again, today has the old value and the new money");
  eq(since.points.map((p) => p.overtaken.join()).join("|"), "||||x", "which is no loss, so today says that it can't tell");
  // The buys that this price was for are gone from the records.
  const gone = worth({}, event("x", "valuation", "2026-02-03", { amount: 500, price: 50, note: AUTO_VALUATION_NOTE }), event("x", "buy", "2026-03-03", { units: 2, price: 40 }));
  eq(gone.values, "0 80 80 80 0", "a price of nothing is worth nothing");
  eq(gone.atValue, 3, "and nothing is said about nothing");
  const free = worth({}, event("x", "opening", "2026-03-03", { units: 10, amount: 0 }), event("x", "valuation", "2026-04-10", { amount: 70 }), event("x", "valuation", "2026-06-10", { amount: 90 }));
  eq(`${free.put}, ${free.atValue}`, "0 70 70 90, 3", "a cost of nothing may be one that nobody knew");
  const shares = worth({}, event("x", "opening", "2026-02-03", { units: 10 }), event("x", "valuation", "2026-04-10", { amount: 70 }), event("x", "valuation", "2026-06-10", { amount: 90 }));
  eq(shares.values, "0 0 70 70 90", "neither a cost nor a value: nothing to count");
  eq(shares.without, 2, "and those months say so");
  eq(shares.put, "0 0 70 70 90", "its value counts as money put in, as nobody knows what was paid");
  eq(shares.atValue, 3, "which is said from its first value on");
  const old = worth({}, buy("2026-02-03", 10, 10), event("x", "valuation", "2026-04-10", { amount: 150, createdAt: "2026-04-10T10:00:00Z" }), { ...buy("2026-03-10", 5, 20), createdAt: "2026-06-01T10:00:00Z" });
  eq(old.values, "100 200 150 150 0", "a buy entered later doesn't change the value saved after its day");
  eq(old.all.on(TODAY).without.join(), "x", "today it needs a new value, and the last point leaves it out as net worth does");
  eq(old.all.on(TODAY).ahead.join(), "", "which can be added");
  const ahead = worth({}, buy("2026-02-03", 10, 10), event("x", "valuation", "2026-06-19", { amount: 150 }), buy("2026-06-25", 1, 20)).all;
  eq(`${ahead.on(TODAY).without}|${ahead.on(TODAY).ahead}|${ahead.on("2026-05-31").ahead}`, "x|x|", "but not before the day of a buy that is dated after today");
  const same = worth({}, buy("2026-02-03", 10, 10), buy(TODAY, 1, 20)).all.on(TODAY);
  eq(`${same.without}|${same.ahead}`, "x|", "a buy of today is no such one");
  const gift = worth({}, event("x", "opening", "2026-02-03", { units: 10 }), buy("2026-06-25", 1, 20)).all.on("2026-05-31");
  eq(`${gift.without}|${gift.ahead}`, "x|", "which is no reason in a month that is over");
  const coins = worth({}, cost, read("2026-05-05", 500), typed("buy", "2026-06-25", { units: 1, price: 300 })).all.on(TODAY);
  eq(`${coins.total}|${coins.without}|${coins.ahead}|${coins.overtaken}`, "500|||x", "and a wallet's value goes on counting");
  const paid = worth({}, buy("2026-02-03", 10, 10), event("x", "dividend", "2026-06-25", { amount: 5 })).all.on(TODAY);
  eq(`${paid.without}|${paid.ahead}`, "x|", "a payment to come is in nobody's way");
  eq(old.all.on(TODAY).putIn, 0, "with what was put in, so it doesn't look like a loss");
}

section("Deposits grow, and pay out (B05)");
{
  const fd = { fd: { ratePct: 10, compounding: "simple" as const, maturityDate: "2026-05-04" }, assetClass: "debt" as const };
  const h = history({
    accounts: [account("bank", { openingBalance: 100_000, openingBalanceDate: "2026-01-01" })],
    holdings: [holding("dep", { ...fd, cashAccountId: "bank", cashLinkFrom: "2026-01-01", autoPayout: {} })],
    events: [event("dep", "opening", "2026-02-03", { amount: 36_500 })],
  });
  // 10 rupees a day from 3 February: 25 days to the 28th, 56 to 31 March, 86 to 30 April, 90 to 4 May.
  eq(h.points.map((p) => Math.round(p.investments * 100) / 100).join(" "), "0 36750 37060 37360 0 0", "the deposit at each month end");
  eq(h.points.map((p) => Math.round(p.cash * 100) / 100).join(" "), "100000 63500 63500 63500 100900 100900", "its money leaves the bank and comes back");
  eq(h.points.map((p) => p.putIn).join(" "), "100000 100000 100000 100000 100000 100000", "none of it is new money");
  eq(h.points.some((p) => p.atCost.length > 0), false, "its value is worked out, not what was paid");
}

section("What net worth leaves out, the past leaves out (B05)");
{
  const record = account("loan", { type: "cash", lentTo: "Ravi", lentRecordOnly: true, currency: "INR" });
  const h = history({
    accounts: [account("bank", { openingBalance: 1000, openingBalanceDate: "2026-03-01" }), record],
    transactions: [entry("transfer", "2026-04-02", 300, "bank", { transferToAccountId: "loan" }), entry("transfer", "2026-05-02", 100, "loan", { transferToAccountId: "bank" }), entry("transfer", "2026-05-03", 50, "bank", { transferToAccountId: "gone" })],
    holdings: [holding("stopped", { archived: true }), holding("done", { archived: true })],
    events: [event("stopped", "valuation", "2026-01-05", { amount: 77 }), event("done", "buy", "2026-03-05", { units: 1, price: 10 }), event("done", "sell", "2026-05-05", { units: 1, price: 12 })],
  });
  eq(h.points.map((p) => p.total).join(" "), "1010 710 800 800", "money lent as a record only is out, and an archived investment counts until its sale");
  eq(h.points.map((p) => p.putIn).join(" "), "1010 710 798 798", "money lent and paid back leaves and comes back, and the sale brought 12 for 10");
  eq(h.walked.stopped.join(), "stopped", "one stopped without a sale isn't counted in any month, and is named");
}

section("Money lent as a record only, in another currency (B05)");
{
  const h = history({
    accounts: [account("bank", { openingBalance: 1000, openingBalanceDate: "2026-04-01" }), account("loan", { type: "cash", lentTo: "Ravi", lentRecordOnly: true, currency: "USD" })],
    transactions: [entry("transfer", "2026-05-02", 10, "loan", { currency: "USD", transferToAccountId: "bank", transferToAmount: 900 })],
  });
  eq(h.points.map((p) => p.putIn).join(" "), "1000 1900 1900", "what comes back is what the bank got for it");
}

section("A card, and money going to it (B05)");
{
  const h = history({ accounts: [account("card", { type: "creditcard", openingBalance: -200, openingBalanceDate: "2026-05-02" })], transactions: [entry("expense", "2026-05-10", 50, "card")] });
  eq(figures(h.on("2026-05-31")), "-250 0 0 250 -250", "what you owe is below zero, and nothing is lost by it");
}

section("Entries of days to come, and ones without a real date, are only in today's point (B05)");
{
  const h = history({ accounts: [account("a")], transactions: [entry("income", "2026-05-10", 10, "a"), entry("income", "2026-06-25", 5, "a"), entry("income", "2027-02-01", 7, "a"), entry("income", "2026-02-31", 9, "a")] });
  eq(h.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "10/10 31/31", "as net worth counts them");
  const odd = history({ holdings: [holding("x")], events: [event("x", "buy", "2026-02-03", { units: 10, price: 10 }), event("x", "dividend", "2026-02-31", { amount: 5 }), event("x", "valuation", "2026-03-10", { amount: 150 }), event("x", "sell", "2026-05-10", { units: 10, price: 20 })] });
  eq(odd.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "100/100 150/100 150/100 0/-100 0/-105", "an investment's too, and what comes after it isn't held up");
  const early = history({ accounts: [account("a")], transactions: [entry("income", "1026-05-10", 10, "a"), entry("income", "2026-05-10", 1, "a")] });
  eq(early.points.length, 600, "a year typed wrong doesn't make a line of 1,000 years");
  eq(early.points[0]!.total, 10, "what is older is in the first point");
}

section("Money between two currencies (B05)");
{
  const two = [account("rupees", { openingBalance: 10_000, openingBalanceDate: "2026-02-01" }), account("dollars", { currency: "USD" })];
  const h = history({ accounts: two, transactions: [entry("transfer", "2026-03-10", 8000, "rupees", { transferToAccountId: "dollars", transferToAmount: 90 })] });
  eq(h.points.map((p) => p.total).join(" "), "10000 9200 11000 11000 13250", "90 dollars at each month's rate");
  eq(h.points.map((p) => p.putIn).join(" "), "10000 10000 10000 10000 10000", "moving money puts none in: the rest is what the bank and the rate did");
  const settled = history({
    accounts: two,
    transactions: [entry("income", "2026-06-10", 110, "dollars", { id: "came", currency: "USD", excludeFromReports: true })],
    holdings: [holding("dep", { archived: true, fd: { ratePct: 0, compounding: "simple" }, assetClass: "debt" })],
    events: [event("dep", "opening", "2026-04-01", { amount: 9000 }), event("dep", "sell", "2026-06-10", { amount: 11_000, closes: true, txnId: "came", received: { amount: 110, currency: "USD", rate: 0.01 } })],
  });
  eq(settled.points.map((p) => p.putIn).join(" "), "10000 10000 19000 19000 19000", "a deposit settled into another currency is no new money either");
}

section("A month without a rate has no point, and says why (B05)");
{
  const rates = [saved("2026-02-01", 80, { GBP: 0.5 }), saved("2026-04-15", 100), saved("2026-05-15", 100, { GBP: 0.5 })];
  const pounds = account("pounds", { currency: "GBP", openingBalance: 10, openingBalanceDate: "2026-03-01" });
  const h = history({ rates, accounts: [pounds], transactions: [entry("income", "2026-04-20", 5, "pounds", { currency: "GBP" })] });
  eq(h.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "1600/1600 null/null 3000/2600 3000/2600", "April has no rate for pounds. What came in then counts from the next month that has one");
  eq(h.on("2026-04-30").unrated.join(), "GBP", "the currency is named");
  const bare = history({ rates, holdings: [holding("x", { currency: "GBP" }), holding("y"), holding("z")], events: [event("x", "valuation", "2026-04-20", { amount: 5 }), event("y", "buy", "2026-04-20", { amount: 5 }), event("z", "opening", "2026-04-20", { units: 5 })] }).on("2026-04-30");
  eq([bare.atCost, bare.atValue, bare.without].map((ids) => ids.length).join(), "0,0,0", "and nothing is said about figures that aren't there");
  const fund = history({ rates, holdings: [holding("x", { currency: "GBP" })], events: [event("x", "buy", "2026-04-20", { units: 10, price: 1 }), event("x", "valuation", "2026-05-20", { amount: 11 })] });
  eq(fund.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "null/null 2200/2000 2200/2000", "nor is what was paid for an investment that month lost");
  // The display currency itself: the rupee is left out for 11 days around the end of April, and back at 125.
  const without = (date: string): FxRateSnapshot => ({ id: `fx-${date}`, date, base: "USD", rates: { USD: 1, EUR: 0.8 } });
  const two = [account("rupees", { openingBalance: 1000, openingBalanceDate: "2026-03-10" }), account("dollars", { currency: "USD", openingBalance: 10, openingBalanceDate: "2026-03-10" }), account("euros", { currency: "EUR", openingBalance: 8, openingBalanceDate: "2026-04-25" })];
  const day = (date: string, INR: number): FxRateSnapshot => saved(date, INR, { EUR: 0.8 });
  const book = { rates: [day("2026-03-01", 80), day("2026-04-19", 100), without("2026-04-20"), without("2026-04-27"), day("2026-05-20", 125)], accounts: two };
  const rupee = history(book);
  eq(rupee.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "1800/1800 null/null 3500/3050 3500/3050", "without a rate for the display currency a month is a gap too, and never at today's rate");
  eq(rupee.on("2026-04-30").unrated.join(), "INR", "it is the one that is named, not those that have a rate");
  eq(history({ ...book, base: "USD" }).on("2026-04-30").unrated.join(), "INR", "as with another display currency");
  // The last saved day is more than 6 days before the month's end, so its past rates are asked for.
  const far = { ...book, rates: book.rates.filter((r) => r.date !== "2026-04-27") };
  eq(history(far).on("2026-04-30").unrated.join(), "INR", "also until its past rate is there");
  eq(figures(history({ ...far, fetched: { "2026-04-30": { INR: 90, EUR: 0.9 } } }).on("2026-04-30")), "2700 2700 0 0 2600", "which then counts: 1,000 and 10 dollars at 90 and 8 euros at 100");
  const quick = history({ rates, holdings: [holding("x", { currency: "GBP" })], events: [event("x", "buy", "2026-03-20", { units: 10, price: 1 }), event("x", "buy", "2026-04-20", { units: 10, price: 1 }), event("x", "sell", "2026-04-25", { units: 20, price: 2 })] });
  eq(quick.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "1600/1600 null/null 0/-4400 0/-4400", "sold in that month, what it made counts from the next one with a rate too");
  const still = history({ rates: rates.slice(0, 2).concat(saved("2026-06-10", 100, { GBP: 0.5 })), holdings: [holding("x", { currency: "GBP" })], events: [event("x", "buy", "2026-04-20", { units: 10, price: 1 }), event("x", "sell", "2026-04-25", { units: 10, price: 2 })] });
  eq(still.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "null/null null/null 0/-2000", "and a month in which it still waits has no figures");
  // 10 pounds come in in April and go to rupees in May. They count from June on, the first month with a rate.
  const moved = history({
    rates: rates.slice(0, 2).concat(saved("2026-06-10", 100, { GBP: 0.5 })),
    accounts: [account("till", { currency: "GBP" }), account("bank")],
    transactions: [entry("income", "2026-04-20", 10, "till", { currency: "GBP" }), entry("transfer", "2026-05-20", 10, "till", { currency: "GBP", transferToAccountId: "bank", transferToAmount: 1500 })],
  });
  eq(moved.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "null/null null/null 1500/2000", "nor what came into an account that is empty again by then");
  const fundOnly = history({ rates: [saved("2026-01-01", 80)], accounts: [account("a", { openingBalance: 7, openingBalanceDate: "2026-05-01" })], holdings: [holding("x", { currency: "GBP" })], events: [event("x", "valuation", "2026-05-02", { amount: 5 })] });
  eq(fundOnly.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "7/7 7/7", "an investment in a currency without a rate today is out of the whole line");
  const none = history({ rates: [saved("2026-01-01", 80)], accounts: [pounds, account("a", { openingBalance: 7, openingBalanceDate: "2026-05-01" })], transactions: [entry("transfer", "2026-05-02", 2, "a", { transferToAccountId: "pounds", transferToAmount: 1 })] });
  eq(none.points.map((p) => `${p.total}/${p.putIn}`).join(" "), "5/5 5/5", "a currency without a rate today is out of the whole line, as it is out of net worth");
}

section("A rate of another day is said (B05)");
{
  const some = (exact: (date: string, currency: string) => boolean): string =>
    history({ exact, accounts: [account("a", { openingBalance: 5, openingBalanceDate: "2026-02-02" }), account("b", { currency: "USD", openingBalance: 5, openingBalanceDate: "2026-03-02" })] })
      .points.map((p) => (p.approximate ? "approximate" : "exact"))
      .join(" ");
  eq(some(() => false), "exact approximate approximate approximate exact", "a month with rupees only needs none, and today goes by today's");
  eq(some((date) => date > "2026-04"), "exact approximate exact exact exact", "from the day on that has its own");
  eq(some((_, currency) => currency !== "INR"), "exact approximate approximate approximate exact", "it takes the rates of both currencies");
  // Pounds have no rate at the end of April. What came in then counts at the rate of May, a later one.
  const rates = [saved("2026-02-01", 80, { GBP: 0.5 }), saved("2026-04-15", 100), saved("2026-05-15", 100, { GBP: 0.5 })];
  const gap = (book: Book): string => history({ rates, exact: (date) => date.slice(0, 7) !== "2026-04", ...book }).points.map((p) => (p.approximate ? "approximate" : "exact")).join(" ");
  const pounds = account("pounds", { currency: "GBP", openingBalance: 10, openingBalanceDate: "2026-03-01" });
  eq(gap({ accounts: [pounds] }), "exact exact exact exact", "a month without figures isn't approximate");
  eq(gap({ accounts: [pounds], transactions: [entry("income", "2026-04-20", 5, "pounds", { currency: "GBP" })] }), "exact exact approximate exact", "the month in which it counts at last is");
  eq(gap({ holdings: [holding("x", { currency: "GBP" })], events: [event("x", "buy", "2026-04-20", { units: 10, price: 1 })] }), "exact approximate exact", "for an investment as well");
}

section("Cents that adding up leaves are no money (B05)");
{
  // 10.10 + 20.20 - 30.30 is -0.000000000000004 in floating point.
  const parts = [["income", 10.1], ["income", 20.2], ["expense", 30.3]] as const;
  const empty = history({ exact: () => false, rates: [saved("2026-02-01", 80), saved("2026-06-01", 80, { EUR: 0.5 })], accounts: [account("a", { openingBalance: 5, openingBalanceDate: "2026-02-02" }), account("e", { currency: "EUR" })], transactions: parts.map(([type, amount]) => entry(type, "2026-03-02", amount, "e", { currency: "EUR" })) });
  eq(historyRatePoints(empty.walked).length, 0, "an empty account asks for no rate");
  eq(empty.points.map((p) => `${Math.round(p.total! * 100) / 100}${p.approximate}${p.unrated}`).join(" "), "5false 5false 5false 5false 5false", "and makes no month a gap, nor approximate");
  const h = [holding("x", { currency: "EUR" })];
  const flat = history({ holdings: h, rates: [saved("2026-02-01", 80, { EUR: 0.5 })], events: [event("x", "opening", "2026-03-02", { units: 1, amount: 10.1 }), event("x", "buy", "2026-03-03", { units: 1, amount: 20.2 }), event("x", "sell", "2026-03-04", { units: 2, amount: 30.3 })] });
  eq(historyRatePoints(flat.walked).length, 0, "nor does an investment that came and went for the same");
  // 0.1 + 0.2 - 0.3 is 0.00000000000000006.
  const cents = history({ holdings: h, rates: [saved("2026-02-01", 80, { EUR: 0.5 })], events: [event("x", "buy", "2026-03-02", { amount: 0.1 }), event("x", "buy", "2026-03-03", { amount: 0.2 }), event("x", "sell", "2026-03-04", { amount: 0.3 })] });
  eq(historyRatePoints(cents.walked).length, 0, "also where its records have no units");
  const gain = history({ holdings: h, events: [event("x", "buy", "2026-03-03", { units: 1, amount: 20 }), event("x", "sell", "2026-03-04", { units: 1, amount: 30 })], rates: [saved("2026-02-01", 80, { EUR: 0.5 })] });
  eq(historyRatePoints(gain.walked).map((p) => p.date).join(), "2026-03-31", "what it made in that month needs the rate");
}

section("The rates it asks for (B05)");
{
  const h = history({ accounts: [account("a", { currency: "USD", openingBalance: 5, openingBalanceDate: "2026-03-02" }), account("b", { openingBalance: 5, openingBalanceDate: "2026-02-02" })], transactions: [entry("expense", "2026-04-20", 5, "a", { currency: "USD" }), entry("income", "2026-06-02", 5, "a", { currency: "USD" })] });
  eq(historyRatePoints(h.walked).map((p) => `${p.date} ${p.currency}`).join(", "), "2026-03-31 USD, 2026-04-30 USD", "only month ends that are over, with money in another currency");
}

section("The lines and labels of the chart (B05)");
{
  const ticks = (...values: number[]): string => moneyTicks(values).join(" ");
  eq(ticks(12, 390), "0 100 200 300 400", "round amounts around all of them");
  eq(ticks(-250, 900), "-500 0 500 1000", "below zero too");
  eq(ticks(1_000_000, 1_030_000), "1000000 1010000 1020000 1030000", "close to the values, so that a small change shows");
  eq(ticks(500, 500), "450 500 550", "a line that stays flat has room above and below");
  eq(ticks(0, 0), "-1 -0.5 0 0.5 1", "also at nothing");
  eq(ticks(), "0 1", "and with no figure at all");
  const labels = (currency: string, ...values: number[]): string => moneyTicks(values).map((t) => moneyLabel(t, currency)).join(" ");
  eq(labels("USD", 12, 39_000), "$0 $10K $20K $30K $40K", "short amounts beside them");
  eq(labels("USD", 1_205_000, 1_236_000), "$1.2M $1.21M $1.22M $1.23M $1.24M", "with the decimals it takes to tell them apart");
  eq(labels("INR", 1_230_000, 1_250_000), "₹12.3L ₹12.35L ₹12.4L ₹12.45L ₹12.5L", "in lakhs");
  eq(labels("INR", -12_691_356, -12_300_000), "-₹1.27Cr -₹1.26Cr -₹1.25Cr -₹1.24Cr -₹1.23Cr", "in crores, and below zero");
  eq(labels("USD", 1_000_000, 1_000_900), "$1M $1.0005M $1.001M", "for a line that hardly moved too");
  eq(labels("USD", 955_000, 1_050_000), "$950K $1M $1.05M", "each with its own decimals");
  eq(labels("USD", 0.01, 0.05), "$0.01 $0.02 $0.03 $0.04 $0.05", "and for cents");
  ok(moneyTicks(Array.from({ length: 300_000 }, (_, i) => i)).length > 2, "a very long line is no problem");
  const from = (year: number, month: number, count: number): string[] => Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month + i, 0)).toISOString().slice(0, 10));
  const below = (dates: string[], most: number): string => monthTicks(dates, most).map((t) => `${t.at}:${t.text}`).join(" ");
  eq(below(from(2025, 11, 2), 4), "0:Nov 25 1:Dec 25", "two months");
  eq(below(from(2025, 11, 13), 4), "0:Nov 25 4:Mar 26 8:Jul 26 12:Nov 26", "a year, as many as there is room for");
  eq(below(from(2023, 11, 36), 4), "2:2024 14:2025 26:2026", "years at their January");
  eq(below(from(2000, 1, 300), 4), "0:2000 84:2007 168:2014 252:2021", "some of the years");
}

/** Every month worked out on its own, from the records up to its last day. */
function onItsOwn(book: Required<Pick<Book, "accounts" | "transactions" | "holdings" | "events">>, date: string) {
  const { accounts, transactions, holdings } = book;
  const fx = rebase({ base: "USD", rates: RATES[2]!.rates }, "INR");
  const fxAt = makeFxAt(RATES, "INR", fx, TODAY);
  const movements = cashMovements(holdings, book.events, accounts, TODAY).filter((m) => m.date <= date);
  const upTo = transactions.filter((t) => t.date <= date);
  const started = accounts.map((a) => {
    const first = [...transactions.filter((t) => !t.excludeFromBalance && t.transferToAccountId !== "gone" && (t.accountId === a.id || t.transferToAccountId === a.id)), ...cashMovements(holdings, book.events, accounts, TODAY).filter((m) => m.accountId === a.id)].map((x) => x.date).sort()[0];
    const from = [a.openingBalanceDate, first].filter((d) => d !== undefined).sort()[0];
    return from !== undefined && from > date ? { ...a, openingBalance: 0 } : a;
  });
  return { balances: accountBalances(started, upTo, fxAt, date, movements), fxAt };
}

section("The walk gives what each month gives on its own (B05)");
{
  // Made-up books, the same ones on every run.
  let seed = 20261231;
  const random = (): number => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const date = (): string => `202${pick([4, 5, 5, 6])}-${String(1 + Math.floor(random() * 6)).padStart(2, "0")}-${String(1 + Math.floor(random() * 28)).padStart(2, "0")}`;
  let worst = 0;
  let months = 0;
  let lost = 0;
  for (let round = 0; round < 40; round++) {
    const accounts = ["a", "b", "c", "d"].map((id, i) =>
      account(id, {
        currency: pick(["INR", "USD"]),
        type: i === 3 ? "creditcard" : "bank",
        openingBalance: pick([0, 1000, -50, 250]),
        openingBalanceDate: pick([undefined, date()]),
        ...(i < 2 ? { interest: { ratePct: 6, frequency: pick(["monthly", "quarterly", "annually"] as const) } } : {}),
      }),
    );
    const transactions = Array.from({ length: 60 }, () => {
      const type = pick(["income", "expense", "expense", "transfer", "correction"] as const);
      const from = pick(accounts);
      return entry(type, date(), Math.round(random() * 10_000) / 100, from.id, {
        currency: from.currency,
        ...(type === "transfer" ? { transferToAccountId: pick(["a", "b", "c", "d", "gone"]) } : {}),
        ...(type === "correction" ? { lowersBalance: random() < 0.5 } : {}),
        ...(random() < 0.1 ? { excludeFromBalance: true } : {}),
      });
    });
    const holdings = ["h", "i"].map((id) => holding(id, { currency: accounts[0]!.currency, cashAccountId: "a", cashLinkFrom: "2025-01-15" }));
    const events = Array.from({ length: 16 }, () => event(pick(["h", "i"]), pick(["buy", "buy", "sell", "dividend", "valuation"] as const), date(), { amount: 1 + Math.floor(random() * 500) }));
    const book = { accounts, transactions, holdings, events };
    const h = history(book);
    for (const [i, p] of h.points.entries()) {
      if (p.date === TODAY) continue;
      const own = onItsOwn(book, p.date);
      for (const a of accounts) worst = Math.max(worst, Math.abs((h.walked.months[i]!.balances.get(a.id) ?? 0) - (own.balances.get(a.id) ?? 0)));
      months++;
    }
    const last = h.points[h.points.length - 1]!;
    if (last.total !== h.now.total) lost++;
  }
  ok(months > 500, `${months} month ends compared`);
  ok(worst < 1e-6, `every balance is the same (largest difference ${worst})`);
  eq(lost, 0, "and every last point is today's net worth");
}

done();
