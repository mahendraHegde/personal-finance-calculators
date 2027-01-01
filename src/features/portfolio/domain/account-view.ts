// What an account holds today and what its balance is made of: the Accounts list (cash, holdings
// and total per account), an account's own ledger (the money linked investments and the interest
// estimate moved, which are not entries), and the interest estimate in the reports. Everything is
// worked out from the records and the balance scan (`accountBalancesByPerson`); nothing is stored.

import { tryConvert, type CurrencyCode, type FxTable } from "../../../lib/money/currency";
import type { InterestCredit } from "../../../lib/money/interest";
import { monthKey, withoutResidue } from "../../../lib/util/format";
import type { Account, Holding, HoldingEvent, HoldingEventType, ID, Transaction } from "../model/types";
import { isAutoPayout, type CashMovement } from "./cash-link";
import { isHeld } from "./holdings";
import { transferEnds, type FxSource } from "./networth";
import { hasPeriod, leavesOut, touchesAccount, type MonthlyPoint, type TxnFilter } from "./transactions";

/** One account on the Accounts list. Amounts in the display currency are at today's rates, as in
 *  net worth. */
export interface AccountSummary {
  /** The balance in the account's own currency: opening balance, entries, money linked
   *  investments moved, and the interest estimate. Below 0 when overdrawn or owed. */
  cash: number;
  /** The interest estimate inside `cash`, in the account's currency (0 when none). */
  interest: number;
  /** `cash` in the display currency; null when the account's currency has no rate. */
  cashBase: number | null;
  /** How many investments still held are filed under the account (`heldByAccount`). */
  holdings: number;
  /** Their value in the display currency: null when any of them has no value today (`noValue`)
   *  or no rate for its currency (`noRate`), 0 when there are none. */
  holdingsBase: number | null;
  noValue: number;
  noRate: number;
  /** Cash and holdings together in the display currency; null when either is. */
  totalBase: number | null;
}

/** The investments filed under each account (`Holding.accountId`) that are still held: not
 *  archived, and not sold out or settled (`isClosed`), the Investments tab's open list. A closed
 *  one is worth nothing now (net worth counts nothing for it), so it isn't one of them. In id
 *  order, so a sum over them never depends on the order they are stored in. */
export function heldByAccount(holdings: readonly Holding[], byHolding: ReadonlyMap<ID, readonly HoldingEvent[]>): Map<ID, Holding[]> {
  const filed = new Map<ID, Holding[]>();
  for (const h of holdings) {
    if (!h.accountId || !isHeld(h, byHolding.get(h.id) ?? [])) continue;
    const list = filed.get(h.accountId) ?? [];
    list.push(h);
    filed.set(h.accountId, list);
  }
  for (const list of filed.values()) list.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return filed;
}

/** Each account's summary, from the balance scan (`balances`, `interestByAccount`) and the held
 *  investments' values today in their own currency (`holdingValues`). */
export function accountSummaries(input: {
  accounts: readonly Account[];
  balances: ReadonlyMap<ID, number>;
  interestByAccount: ReadonlyMap<ID, number>;
  holdings: readonly Holding[];
  byHolding: ReadonlyMap<ID, readonly HoldingEvent[]>;
  holdingValues: ReadonlyMap<ID, number | null>;
  fx: FxTable;
}): Map<ID, AccountSummary> {
  const { fx } = input;
  const filed = heldByAccount(input.holdings, input.byHolding);
  const out = new Map<ID, AccountSummary>();
  for (const a of input.accounts) {
    const cash = input.balances.get(a.id) ?? 0;
    const cashBase = finiteOrNull(tryConvert({ amount: cash, currency: a.currency }, fx.base, fx));
    const held = filed.get(a.id) ?? [];
    let sum = 0;
    let noValue = 0;
    let noRate = 0;
    for (const h of held) {
      const native = input.holdingValues.get(h.id);
      if (native == null || !Number.isFinite(native)) {
        noValue++;
        continue;
      }
      const v = finiteOrNull(tryConvert({ amount: native, currency: h.currency }, fx.base, fx));
      if (v === null) noRate++;
      else sum += v;
    }
    const holdingsBase = noValue + noRate > 0 ? null : sum;
    out.set(a.id, {
      cash,
      interest: input.interestByAccount.get(a.id) ?? 0,
      cashBase,
      holdings: held.length,
      holdingsBase,
      noValue,
      noRate,
      totalBase: cashBase === null || holdingsBase === null ? null : cashBase + holdingsBase,
    });
  }
  return out;
}

const finiteOrNull = (v: number | null): number | null => (v === null || !Number.isFinite(v) ? null : v);

/** A row in an account's ledger that is not an entry: money a linked investment moved, or the
 *  interest the app estimates. `delta` is its signed effect on the balance and `amount` its size,
 *  both in the account's currency, so it sorts with the entries by date or by size. */
export type AccountExtraRow =
  | {
      kind: "investment";
      id: string;
      date: string;
      delta: number;
      amount: number;
      currency: string;
      holdingId: ID;
      /** The trade or payout behind it; undefined when its event can't be found. */
      eventType?: HoldingEventType;
      /** An automatic payout at maturity (`Holding.autoPayout`): counted by the app, not a
       *  recorded sale. */
      auto?: boolean;
    }
  | {
      kind: "interest";
      id: string;
      date: string;
      delta: number;
      amount: number;
      currency: string;
      /** False for the period still running: what it has earned up to today. */
      credited: boolean;
    };

/** The rows that make up `account`'s balance besides its entries and opening balance, oldest
 *  first: its share of `movements` (cash-link), and its interest estimate per crediting period
 *  (`credits`, from the same balance scan). A period whose interest prints as 0.00 has no row: an
 *  emptied account would otherwise list one every month for ever. */
export function accountExtraRows(
  account: Pick<Account, "id" | "currency">,
  movements: readonly CashMovement[],
  credits: readonly InterestCredit[] | undefined,
  eventType: (eventId: ID) => HoldingEventType | undefined,
): AccountExtraRow[] {
  const rows: AccountExtraRow[] = [];
  for (const m of movements) {
    if (m.accountId !== account.id) continue;
    rows.push({
      kind: "investment",
      id: `inv:${m.eventId}`,
      date: m.date,
      delta: m.amount,
      amount: Math.abs(m.amount),
      currency: account.currency,
      holdingId: m.holdingId,
      ...(isAutoPayout({ id: m.eventId }) ? { eventType: "sell" as const, auto: true } : { eventType: eventType(m.eventId) }),
    });
  }
  for (const c of credits ?? []) {
    if (withoutResidue(c.amount) === 0) continue;
    rows.push({ kind: "interest", id: `int:${c.date}`, date: c.date, delta: c.amount, amount: c.amount, currency: account.currency, credited: c.credited });
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Which way a transfer moves money for `accountId`: "in" when it is the destination only, "out"
 *  when it is the source only, undefined when it is both or neither (the balances' legs, as
 *  `accountBalancesByPerson` applies them). */
export function transferDirection(t: Pick<Transaction, "type" | "accountId" | "transferToAccountId">, accountId: ID): "in" | "out" | undefined {
  if (t.type !== "transfer") return undefined;
  const from = t.accountId === accountId;
  const to = t.transferToAccountId === accountId;
  return from === to ? undefined : to ? "in" : "out";
}

/** What an account's ledger needs said so that it adds up by eye: the transfers on it that the
 *  balances leave out, with why (`transferEnds`, at the rate of the transfer's own day when `fx`
 *  is a resolver, as the balances use), and how many of the entries and of the extra rows that do
 *  count are dated after `today` (the balance counts them, as net worth does). */
export function ledgerFacts(
  account: Pick<Account, "id">,
  transactions: readonly Transaction[],
  extra: readonly Pick<AccountExtraRow, "date">[],
  accounts: readonly Account[],
  fx: FxSource | undefined,
  today: string,
): { skipped: Map<ID, "account" | "rate">; laterEntries: number; laterMoves: number } {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const skipped = new Map<ID, "account" | "rate">();
  let laterEntries = 0;
  let laterMoves = 0;
  for (const t of transactions) {
    if (!touchesAccount(t, (id) => id === account.id) || t.excludeFromBalance) continue;
    if (t.type === "transfer") {
      const ends = transferEnds(t, byId, typeof fx === "function" ? fx(t.date) : fx);
      if ("skip" in ends) {
        skipped.set(t.id, ends.skip);
        continue;
      }
    }
    if (t.date > today) laterEntries++;
  }
  for (const r of extra) if (r.date > today) laterMoves++;
  return { skipped, laterEntries, laterMoves };
}

/** The account a ledger filter shows on its own: the one account picked, or the only account
 *  there is when none is picked. Undefined when it shows more than one. */
export function ledgerAccount(f: Pick<TxnFilter, "accounts">, accountIds: readonly string[]): string | undefined {
  if (f.accounts) return !f.accounts.except && f.accounts.values.length === 1 ? f.accounts.values[0] : undefined;
  return accountIds.length === 1 ? accountIds[0] : undefined;
}

/** Whether rows that are not entries can be listed under the filter: they have no type, category,
 *  owner, holder, paid currency, recurring rule or note to match, so any of those picked hides them. The period
 *  applies to them like to entries. */
export function extraRowsShown(f: TxnFilter): boolean {
  return !f.types && !f.categories && !f.owners && !f.holders && !f.currencies && !f.recurring && !f.ids && !f.text?.trim();
}

/** The years to offer in a year picker, newest first: those of the dated rows it can list, and
 *  `also` (this year, and the year picked, so a pick never drops out of its own list). */
export function yearChoices(rows: readonly (readonly { date: string }[])[], also: readonly string[]): string[] {
  const years = new Set(also.filter((y) => /^\d{4}$/.test(y)));
  for (const list of rows) for (const r of list) years.add(r.date.slice(0, 4));
  return [...years].sort((a, b) => (a < b ? 1 : -1));
}

/** What keeps rows the balance counts out of one account's ledger: a period, other filters, both,
 *  or nothing. The balance counts every date and entry, so the account's card says when the list
 *  under it doesn't. (The account pick itself leaves nothing of the account out.) */
export function listNarrowedBy(f: TxnFilter): "period" | "filters" | "both" | undefined {
  const period = hasPeriod(f);
  const filters = !extraRowsShown(f);
  return period ? (filters ? "both" : "period") : filters ? "filters" : undefined;
}

export interface CreditedInterest {
  date: string;
  amount: number;
  unrated?: CurrencyCode;
}

/** The interest estimate as the reports count it: income on the day each period is credited, like
 *  a bank's credit entry, in the display currency at the rate of that day, as an entry of that day
 *  counts (`ownDayRates`). The period still running is left out until it is credited: it is in the balance
 *  already, and booking all of it on today would put months of interest in one month. One amount
 *  per account per credited period. Without a rate that day it counts as 0, as an entry would, and
 *  `unrated` names its currency. */
export function creditedInterest(
  credits: ReadonlyMap<ID, readonly InterestCredit[]>,
  accounts: readonly Pick<Account, "id" | "currency">[],
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
): CreditedInterest[] {
  const out: CreditedInterest[] = [];
  // Accounts in id order, so totals don't depend on the order accounts are stored in.
  const ordered = [...accounts].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  for (const a of ordered) {
    for (const c of credits.get(a.id) ?? []) {
      if (!c.credited) continue;
      const v = tryConvert({ amount: c.amount, currency: a.currency }, base, fxAt(c.date));
      const leftOut = v === null && withoutResidue(c.amount) !== 0;
      out.push({ date: c.date, amount: v !== null && Number.isFinite(v) ? v : 0, ...(leftOut ? { unrated: a.currency } : {}) });
    }
  }
  return out;
}

/** A month of the income and expense chart, with the interest estimate inside `income`. */
export interface MonthlyPointWithInterest extends MonthlyPoint {
  /** The part of `income` that is the app's interest estimate. */
  interest: number;
}

/** `points` (`monthlyTotals`) with the interest estimate added to each month's income, adding the
 *  months that have only interest, unless it prints as 0.00 (an emptied account earns a fraction of
 *  a cent every month) or can't be converted. Ascending by month. */
export function withInterest(points: readonly MonthlyPoint[], interest: readonly CreditedInterest[]): MonthlyPointWithInterest[] {
  const map = new Map<string, MonthlyPointWithInterest>(points.map((p) => [p.month, { ...p, interest: 0 }]));
  for (const i of interest) {
    if (i.amount === 0 && !i.unrated) continue;
    const m = monthKey(i.date);
    const p = map.get(m) ?? { month: m, income: 0, expense: 0, interest: 0 };
    p.income += i.amount;
    p.interest += i.amount;
    if (i.unrated) leavesOut(p, i.unrated);
    map.set(m, p);
  }
  const entered = new Set(points.map((p) => p.month));
  return [...map.values()]
    .filter((p) => entered.has(p.month) || p.unrated || withoutResidue(p.interest) !== 0)
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

/** The years whose interest estimate has something to show: more than prints as 0.00, or interest without a
 *  rate, which is named. */
export function interestYears(interest: readonly CreditedInterest[]): string[] {
  const years = [...new Set(interest.map((i) => i.date.slice(0, 4)))];
  const named = new Set(interest.filter((i) => i.unrated).map((i) => i.date.slice(0, 4)));
  return years.filter((y) => named.has(y) || withoutResidue(interestInYear(interest, y)) !== 0);
}

/** The interest estimate dated in `year` ("" for all years), in the display currency. */
export function interestInYear(interest: readonly { date: string; amount: number }[], year: string): number {
  let total = 0;
  for (const i of interest) if (!year || i.date.slice(0, 4) === year) total += i.amount;
  return total;
}
