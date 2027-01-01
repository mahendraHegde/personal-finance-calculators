// Net worth at the end of each month, back to the first record, and the money put in (B05). Worked out from
// the records when it is looked at; nothing is stored. Two steps: `monthEnds` walks the records once, in each
// one's own currency, and `historyPoints` converts, again when more past exchange rates come in.
//
// The records are read as they are now. So a month changes when an entry of it is corrected, and a payout the
// app counts by itself is in the month it was due. What a month end counts is what net worth counts today
// (`netWorth` decides that in both), with these rules for what is only known for today:
//  - an opening balance counts from its "As of" day, or from the account's first entry when that is earlier or
//    there is no such day, as the balance adds both up. With neither, it counts all along.
//  - an investment counts at its last value saved by then, plus what was bought and less what was sold since
//    (`worthBy`). Before the first one, at what was paid for it, and the month says so.

import { tryConvert, type CurrencyCode, type FxTable } from "../../../lib/money/currency";
import { accruedInterest, type BalanceDelta } from "../../../lib/money/interest";
import { isoFromParts, isValidIsoDate } from "../../../lib/util/date";
import { withoutResidue } from "../../../lib/util/format";
import type { Account, Holding, HoldingEvent, ID, Transaction } from "../model/types";
import type { CashMovement } from "./cash-link";
import type { RatePair } from "./fx-history";
import {
  currentHoldingValue,
  eventsInOrder,
  grossAmount,
  hasCost,
  holdingCashflows,
  isAfterValue,
  isClosed,
  isDepositEvent,
  isWalletValued,
  latestValuation,
  netUnits,
  overtakenReading,
  priceOfNothing,
  settlementCredits,
  withFdAccrual,
  type RateExact,
} from "./holdings";
import { interestSchedule } from "./interest-terms";
import { isRecordOnly } from "./lent";
import { isKeptMark, isWalletMark } from "./marks";
import { accountBalances, accountTxnDelta, depositMoney, netWorth, transferEnds, type NetWorthResult } from "./networth";

/** The longest line, in months. What is older is in the first point, so that a year typed wrong can't make a
 *  line of a thousand years. */
const MOST_MONTHS = 600;

/** What an investment is worth at a month end, in its own currency. `cost`: no value was saved by then, so it
 *  is what was paid. `unknown`: held, with neither a value nor a cost. */
type Worth = { kind: "none" | "unknown" } | { kind: "value" | "cost"; amount: number };

interface Investment {
  holding: Holding;
  /** At each month end but the last point, which goes by the value net worth has today. */
  worth: Worth[];
  /** The money put into it in each month, less what came out: buys with their fees, sales, payouts. Undefined
   *  when nobody knows what all of it cost. Then its value counts as put in, so it shows no growth. */
  put?: number[];
  /** Whether it is held now, whatever net worth can count it for. */
  held: boolean;
  /** Whether a buy, sale and so on is dated after today: no value counts before that day, except a wallet's. */
  ahead: boolean;
  /** Whether its wallet was last read before a record that was added. */
  overtaken: boolean;
}

interface MonthEnd {
  /** The last day of the month, or today. */
  date: string;
  balances: Map<ID, number>;
  /** The money put into the accounts in this month, by currency: income, less spending, and so on. */
  put: Map<CurrencyCode, number>;
  /** The currencies that this month has to convert. */
  currencies: Set<CurrencyCode>;
}

export interface MonthEnds {
  base: CurrencyCode;
  fx: FxTable;
  accounts: Account[];
  investments: Investment[];
  months: MonthEnd[];
  /** Investments that were stopped without a sale on record. No month counts them, as net worth doesn't. */
  stopped: ID[];
}

export interface HistoryInput {
  accounts: readonly Account[];
  transactions: readonly Transaction[];
  holdings: readonly Holding[];
  /** The events to read for the figures of today, with each automatic payout's sale. */
  byHolding: ReadonlyMap<ID, readonly HoldingEvent[]>;
  movements: readonly CashMovement[];
  /** Today's rates in the display currency, and those of a day for transfers, as net worth uses them. */
  fx: FxTable;
  fxAt: (date: string) => FxTable;
  today: string;
}

const add = <K>(map: Map<K, number>, key: K, amount: number): void => void map.set(key, (map.get(key) ?? 0) + amount);
const pushTo = <K, T>(map: Map<K, T[]>, key: K, item: T): void => {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
};

/** `f`, worked out once for each date: many records share one. */
const once = <T>(f: (date: string) => T): ((date: string) => T) => {
  const known = new Map<string, T>();
  return (date) => {
    if (!known.has(date)) known.set(date, f(date));
    return known.get(date)!;
  };
};

/** The sales of everything: those that say so, and those that leave no units, which end the whole holding too
 *  (`isClosed`). What is bought after one is held anew. `counted`: whether the units on record can say so. */
function sellOuts(events: readonly HoldingEvent[], counted: boolean): Set<HoldingEvent> {
  const out = new Set<HoldingEvent>();
  let units = 0;
  for (const e of events) {
    if (isDepositEvent(e)) units += e.units ?? 0;
    if (e.type !== "sell") continue;
    units -= e.units ?? 0;
    // As small a rest as `netUnits` takes for none.
    if (e.closes || (counted && e.units !== undefined && Math.abs(units) < 1e-9)) out.add(e);
  }
  return out;
}

/** What a holding with these events is worth on `date`, the last day they are from. A value saved by then
 *  stands until the next one: a buy since adds what it cost, and a sale takes off its part of the units, or
 *  what it brought where not all units are known. After a sale of everything only what was bought since counts.
 *
 *  A wallet's records don't say how many units it held, nor that none are left, unless all that went in is on
 *  record (`known`). A buy or sale of the day it was read is taken for one that the reading has: "Add buys here
 *  for your cost" is what the app says there, and offers that day. */
function worthBy(holding: Holding, events: HoldingEvent[], date: string, known: boolean): Worth {
  if (events.length === 0) return { kind: "none" };
  const all = withFdAccrual(holding, events, date);
  if (isClosed(all)) return { kind: "none" };
  const latest = latestValuation(all);
  const value = latest?.amount === undefined ? undefined : latest;
  const wallet = isWalletValued(all);
  const since = all.filter((e) => e.type !== "valuation" && (!value || (wallet ? e.date > value.date : isAfterValue(e, value))));
  const own = currentHoldingValue(all);
  if (own !== null && !(wallet && since.length > 0)) return { kind: "value", amount: own };
  const before = value ? all.filter((e) => !since.includes(e)) : [];
  const ends = sellOuts(all, known || !wallet);
  const held = before.slice(before.map((e) => ends.has(e)).lastIndexOf(true) + 1);
  const over = before.some((e) => ends.has(e)) && !held.some(isDepositEvent);
  let amount = value && !over && !priceOfNothing(before, value) ? (currentHoldingValue(before) ?? value.amount!) : 0;
  let units = netUnits(held) ?? 0;
  // Whether some of it has no quantity, so that the units known say nothing about the share of a sale (BUG-07).
  const noQuantity = (e: HoldingEvent): boolean => (isDepositEvent(e) || e.type === "sell") && e.units === undefined && (e.amount ?? 0) > 0;
  let partly = held.some(noQuantity) || (amount > 0 && !(units > 0));
  for (const e of since) {
    if (isDepositEvent(e)) {
      if (!hasCost(e)) {
        if (wallet && value) continue;
        return { kind: "unknown" };
      }
      amount += grossAmount(e);
      units += e.units ?? 0;
    } else if (e.type === "sell") {
      const share = !wallet && !partly && units > 0 && e.units !== undefined;
      const part = share ? amount * Math.max(0, 1 - e.units! / units) : Math.max(0, amount - grossAmount(e));
      amount = ends.has(e) ? 0 : part;
      units = ends.has(e) ? 0 : units - (e.units ?? 0);
    } else if (e.type === "adjustment") amount = Math.max(0, amount - (e.amount ?? 0));
    partly = !ends.has(e) && (partly || noQuantity(e));
  }
  return value || since.some(isDepositEvent) ? { kind: value ? "value" : "cost", amount } : { kind: "unknown" };
}

/** Whether the events say what all of the holding cost: money went in, each time with an amount, and no value
 *  is older than the first of it. */
function costKnown(ordered: readonly HoldingEvent[]): boolean {
  const deposits = ordered.filter(isDepositEvent);
  return deposits.some((e) => grossAmount(e) > 0) && deposits.every(hasCost) && !ordered.some((e) => e.type === "valuation" && e.date < deposits[0]!.date);
}

export function monthEnds(input: HistoryInput): MonthEnds {
  const { fx, today, transactions } = input;
  const fxAt = once(input.fxAt);
  const base = fx.base;
  // Net worth leaves these out today, so the whole line does: money lent as a record only, and what has no
  // exchange rate now. The Dashboard says which currencies have none.
  const rated = (c: CurrencyCode): boolean => tryConvert({ amount: 1, currency: c }, base, fx) !== null;
  const accounts = input.accounts.filter((a) => !isRecordOnly(a) && rated(a.currency));
  const counted = new Map(accounts.map((a) => [a.id, a]));
  const byId = new Map(input.accounts.map((a) => [a.id, a]));
  const eventsOf = (h: Holding): readonly HoldingEvent[] => input.byHolding.get(h.id) ?? [];
  const stoppedEarly = (h: Holding): boolean => h.archived === true && !isClosed(eventsOf(h));
  const holdings = input.holdings.filter((h) => rated(h.currency) && !stoppedEarly(h));

  // The entries that move a balance, and the day each account's own records start.
  const moving = transactions.filter((t) => !t.excludeFromBalance && !(t.type === "transfer" && "skip" in transferEnds(t, byId, fxAt(t.date))));
  const placed = once((date) => isValidIsoDate(date) && date <= today);
  const firstOf = new Map<ID, string>();
  const seen = (id: ID | undefined, date: string): void => {
    if (id !== undefined && placed(date) && !(firstOf.get(id)! <= date)) firstOf.set(id, date);
  };
  for (const t of moving) {
    seen(t.accountId, t.date);
    seen(t.transferToAccountId, t.date);
  }
  for (const m of input.movements) seen(m.accountId, m.date);
  const opensOn = (a: Account): string | undefined => {
    const [asOf, first] = [a.openingBalanceDate, firstOf.get(a.id)];
    return asOf && isValidIsoDate(asOf) ? (first !== undefined && first < asOf ? first : asOf) : first;
  };

  let start = today;
  const earlier = (date: string | undefined): void => {
    if (date !== undefined && placed(date) && date < start) start = date;
  };
  for (const a of accounts) earlier(a.openingBalance ? opensOn(a) : firstOf.get(a.id));
  for (const h of holdings) for (const e of eventsOf(h)) earlier(e.date);
  const monthNo = (date: string): number => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  const last = Math.min(monthNo(today) - monthNo(start), MOST_MONTHS - 1);
  const firstMonth = monthNo(today) - last;
  const dates = Array.from({ length: last + 1 }, (_, i) => (i === last ? today : isoFromParts(Math.floor((firstMonth + i) / 12), ((firstMonth + i) % 12) + 1, 31)));
  /** Which point a record is first in. Net worth counts days to come and dates that aren't real too: today's. */
  const at = (date: string): number => (placed(date) ? Math.max(0, monthNo(date) - firstMonth) : last);

  const months: MonthEnd[] = dates.map((date) => ({ date, balances: new Map(), put: new Map(), currencies: new Set() }));
  const into = <T extends { date: string }>(rows: readonly T[]): T[][] => {
    const lists: T[][] = dates.map(() => []);
    for (const r of rows) lists[at(r.date)]!.push(r);
    return lists;
  };

  // The accounts: each month's own entries through the rule of the balances, added up from month to month.
  const plain = input.accounts.map((a) => ({ ...a, openingBalance: undefined }));
  const [entries, moves] = [into(moving), into(input.movements)];
  const opened = new Map<number, Account[]>();
  for (const a of accounts) if (a.openingBalance) pushTo(opened, opensOn(a) === undefined ? 0 : at(opensOn(a)!), a);
  const interest = interestBy(accounts, moving, { ...input, fxAt }, dates);
  const running = new Map<ID, number>();
  months.forEach((m, i) => {
    for (const a of opened.get(i) ?? []) {
      add(running, a.id, a.openingBalance!);
      add(m.put, a.currency, a.openingBalance!);
    }
    for (const [id, moved] of accountBalances(plain, entries[i]!, fxAt, undefined, moves[i]!)) if (moved !== 0) add(running, id, moved);
    for (const a of accounts) {
      const balance = (running.get(a.id) ?? 0) + (interest.get(a.id)?.get(m.date) ?? 0);
      m.balances.set(a.id, balance);
      if (withoutResidue(balance) !== 0) m.currencies.add(a.currency);
    }
  });

  // The money put in. What moves between two things that count is none: a transfer, a buy an account pays
  // for (its movement and the buy cancel), and a settled deposit's money, in whatever currency it came.
  const settled = settlementCredits(holdings, input.byHolding);
  entries.forEach((list, i) => {
    const { put } = months[i]!;
    for (const t of list) {
      if (t.type === "transfer") {
        const ends = transferEnds(t, byId, fxAt(t.date));
        const [from, to] = [counted.get(t.accountId), counted.get(t.transferToAccountId ?? "")];
        if ("skip" in ends || (from && to)) continue;
        if (from) add(put, from.currency, -t.amount);
        if (to) add(put, to.currency, ends.credit);
        continue;
      }
      const a = counted.get(t.accountId);
      if (!a) continue;
      const credit = depositMoney(t, a, settled);
      if (credit) add(put, credit.currency, credit.amount);
      else add(put, a.currency, accountTxnDelta(t, a));
    }
  });
  moves.forEach((list, i) => {
    for (const m of list) if (counted.has(m.accountId)) add(months[i]!.put, counted.get(m.accountId)!.currency, m.amount);
  });

  const investments = holdings.filter((h) => eventsOf(h).length > 0).map((h) => investment(h, eventsOf(h), months, at));
  for (const m of months) for (const [c, amount] of m.put) if (withoutResidue(amount) !== 0) m.currencies.add(c);
  return { base, fx, accounts, investments, months, stopped: input.holdings.filter((h) => stoppedEarly(h) && eventsOf(h).length > 0).map((h) => h.id) };
}

/** The interest the app estimates for each account that earns it, up to each date. */
function interestBy(
  accounts: readonly Account[],
  moving: readonly Transaction[],
  { fxAt, movements, today }: HistoryInput,
  dates: readonly string[],
): Map<ID, ReadonlyMap<string, number>> {
  const earning = new Map(accounts.filter((a) => a.interest && interestSchedule(a)).map((a) => [a.id, a]));
  const deltas = new Map<ID, BalanceDelta[]>();
  const change = (id: ID | undefined, t: Transaction): void => {
    const a = id === undefined ? undefined : earning.get(id);
    if (a) pushTo(deltas, a.id, { date: t.date, amount: accountTxnDelta(t, a, fxAt(t.date)) });
  };
  if (earning.size > 0) {
    for (const t of moving) {
      change(t.accountId, t);
      if (t.type === "transfer" && t.transferToAccountId !== t.accountId) change(t.transferToAccountId, t);
    }
    for (const m of movements) if (earning.has(m.accountId)) pushTo(deltas, m.accountId, { date: m.date, amount: m.amount });
  }
  return new Map(
    [...earning.values()].map((a) => {
      const by = new Map(dates.map((d) => [d, 0]));
      accruedInterest(a.openingBalance ?? 0, a.openingBalanceDate, deltas.get(a.id) ?? [], interestSchedule(a)!, a.interest!.frequency, today, undefined, by);
      return [a.id, by];
    }),
  );
}

/** One investment at each month end. Only the months in which something happened are worked out, and a
 *  deposit's, which grows. */
function investment(holding: Holding, events: readonly HoldingEvent[], months: readonly MonthEnd[], at: (date: string) => number): Investment {
  const ordered = eventsInOrder(events, false);
  // Those of a month that is over. A date that isn't real stands among them in the order, but counts today.
  const past = ordered.filter((e) => at(e.date) < months.length - 1);
  const { currency } = holding;
  const known = costKnown(ordered);
  const put = months.map(() => 0);
  const worth: Worth[] = [];
  // Of the values only the latest matters, and that a wallet gave one: years of prices aren't read again
  // for every month.
  const trades: HoldingEvent[] = [];
  let value: HoldingEvent | undefined;
  let wallet: HoldingEvent | undefined;
  let next = 0;
  for (let i = 0; i < months.length - 1; i++) {
    const from = next;
    for (; next < past.length && at(past[next]!.date) <= i; next++) {
      const e = past[next]!;
      if (e.type !== "valuation") trades.push(e);
      // A value that the owner kept is the one before it again, so it knows nothing of a buy between the two.
      else if (!isKeptMark(e) || e.amount !== value?.amount) {
        value = value ? latestValuation([value, e]) : e;
        if (isWalletMark(e)) wallet ??= e;
      }
    }
    const same = from === next && !holding.fd && worth.length > 0;
    const w = same ? worth[i - 1]! : worthBy(holding, [...trades, ...new Set([wallet, value])].filter((e) => e !== undefined), months[i]!.date, known);
    worth.push(w);
    if ("amount" in w && withoutResidue(w.amount) !== 0) months[i]!.currencies.add(currency);
  }
  for (const f of holdingCashflows(ordered.filter((e) => e.type !== "valuation"), { asOf: "" })) {
    put[at(String(f.date))]! -= f.amount;
  }
  if (known) put.forEach((amount, i) => withoutResidue(amount) !== 0 && months[i]!.currencies.add(currency));
  const today = months[months.length - 1]!.date;
  const ahead = !isWalletValued(ordered) && ordered.some((e) => e.type !== "valuation" && e.type !== "dividend" && e.date > today);
  return { holding, worth, held: !isClosed(ordered), ahead, overtaken: overtakenReading(ordered) !== undefined, ...(known ? { put } : {}) };
}

/** The month ends that need the rates of their day: with money in another currency, and over. */
export function historyRatePoints({ base, months }: MonthEnds): RatePair[] {
  return months.slice(0, -1).flatMap((m) => [...m.currencies].filter((c) => c !== base).map((currency) => ({ date: m.date, currency })));
}

/** One point of the line, in the display currency. It has no figures, and says nothing about them, when a
 *  currency has no rate that day (`unrated`): a figure without it would look like a loss. */
export interface HistoryPoint {
  date: string;
  total: number | null;
  /** What is in accounts, in investments, and owed: `cash + investments - debts` is `total`. */
  cash: number;
  investments: number;
  debts: number;
  /** All that was put in until then, less what was taken out. `total` less this is growth. */
  putIn: number | null;
  /** Investments that count at what was paid for them, as no value was saved by then. */
  atCost: ID[];
  /** Investments whose value counts as money put in, as nobody knows what all of them cost. */
  atValue: ID[];
  /** Investments that were held but aren't counted, as neither their value nor their cost is known, or, today,
   *  as they need a new value. */
  without: ID[];
  /** Today: those of `without` that no new value can put right yet, as they have a record dated after today. */
  ahead: ID[];
  /** Today: investments from a wallet that was last read before a record that was added. Its value is the old one,
   *  as in net worth, and the money put in is the new one, so there is no growth to show. */
  overtaken: ID[];
  unrated: CurrencyCode[];
  /** Whether a rate of another day stands in for this one's, or this one's for a month that had none. */
  approximate: boolean;
}

/** The points of the line. `fxOn` gives the rates of a day that is over in the display currency, `now` is net
 *  worth today and the values it counted: the last point is that figure, not one worked out again. */
export function historyPoints(
  { base, fx, accounts, investments, months }: MonthEnds,
  fxOn: (date: string) => FxTable,
  now: { netWorth: NetWorthResult; holdingValues: ReadonlyMap<ID, number | null> },
  exact?: RateExact,
): HistoryPoint[] {
  const holdings = investments.map(({ holding }) => (holding.archived ? { ...holding, archived: undefined } : holding));
  // What was put in counts at the rate of the month it was put in, and stays so. Without a rate then, it
  // waits for the next month that has one.
  let intoAccounts = 0;
  const waiting = new Map<CurrencyCode, number>();
  const intoHolding = investments.map(() => ({ sum: 0, waiting: 0 }));
  return months.map((m, i) => {
    const today = i === months.length - 1;
    const table = today ? fx : fxOn(m.date);
    const inBase = (amount: number, currency: CurrencyCode): number | null => (withoutResidue(amount) === 0 ? 0 : tryConvert({ amount, currency }, base, table));
    const late = waiting.size > 0 || intoHolding.some((own) => own.waiting !== 0);
    for (const [c, amount] of m.put) add(waiting, c, amount);
    for (const [c, amount] of waiting) {
      const v = inBase(amount, c);
      if (v === null) continue;
      intoAccounts += v;
      waiting.delete(c);
    }
    let putIn = intoAccounts;
    const point: HistoryPoint = { date: m.date, total: null, cash: 0, investments: 0, debts: 0, putIn: null, atCost: [], atValue: [], without: [], ahead: [], overtaken: [], unrated: [], approximate: false };
    const values = new Map<ID, number | null>();
    const used = new Set([...m.currencies, ...waiting.keys()]);
    investments.forEach(({ holding: h, worth, put, held, ahead, overtaken }, k) => {
      const own = intoHolding[k]!;
      if (put) {
        own.waiting += put[i]!;
        const v = inBase(own.waiting, h.currency);
        if (v !== null) {
          own.sum += v;
          own.waiting = 0;
        } else used.add(h.currency);
      }
      const valueNow = now.holdingValues.get(h.id) ?? null;
      const w: Worth = !today ? worth[i]! : valueNow !== null ? { kind: "value", amount: valueNow } : { kind: held ? "unknown" : "none" };
      const amount = "amount" in w ? w.amount : null;
      values.set(h.id, amount);
      if (w.kind === "unknown") {
        point.without.push(h.id);
        if (today && ahead) point.ahead.push(h.id);
        return;
      }
      if (put) putIn += own.sum;
      else if (amount) {
        putIn += inBase(amount, h.currency) ?? 0;
        point.atValue.push(h.id);
      }
      if (w.kind === "cost") point.atCost.push(h.id);
      if (today && put && overtaken) point.overtaken.push(h.id);
    });
    point.unrated = [...used].filter((c) => inBase(1, c) === null).sort();
    // The display currency is the one without a rate when no other has one in it.
    if (point.unrated.length > 0 && !Object.keys(table.rates).some((c) => c !== base)) point.unrated = [base];
    if (point.unrated.length > 0) return { ...point, atCost: [], atValue: [], without: [] };
    const approximate = exact !== undefined && (late || (!today && [...used].some((c) => c !== base && !(exact(m.date, c) && exact(m.date, base)))));
    const nw = today ? now.netWorth : netWorth({ accounts, balances: m.balances, holdings, holdingValues: values, fx: table });
    return { ...point, approximate, total: nw.total, cash: withoutResidue(nw.assets - nw.investments), investments: nw.investments, debts: nw.liabilities, putIn };
  });
}
