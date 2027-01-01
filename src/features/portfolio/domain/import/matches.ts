// What a file's new rows look like next to the entries already there (BUG-14, 17, 87, 89, 93, 102):
// the same payment typed by hand or read from another file, the other side of a transfer between two
// of the person's own accounts, a card payment. Only looks: the review asks, nothing is decided here.

import { isValidIsoDate } from "../holdings";
import { TWIN_DAYS } from "../balance-checks";
import { named } from "../names";
import { isAssetAccount } from "../networth";
import { isBankDay, isNamedFor, NAMED_DAYS, ruleByEntry } from "../recurring";
import type { Account, ID, RecurringRule, Transaction } from "../../model/types";

/** A new row, and the stored entry that looks like the same money. */
export interface LookAlike {
  row: Transaction;
  stored: Transaction;
  /** Other new rows that could be `stored` just as well, and look like nothing else: the person can say that
   *  it is one of these (`ReviewState.instead`, BUG-128). The nearest day first. */
  also: Transaction[];
}

/** The new rows that a question about `LookAlike`s shows, and the stored entries that one of them could be by account,
 *  amount and day. For a second look, once a person has said which of them aren't the same (`stillAlike`). */
export interface Comparable {
  rows: Side[];
  entries: Side[];
}

/** A new row, and an entry for the same amount the other way in another account. */
export interface TransferPair {
  row: Transaction;
  other: Transaction;
  /** `other` is a stored entry; if not, it is a new row of the file too. */
  stored: boolean;
}

/** The start of every row of a bank or card file. */
export const IMPORTED_TXN = "imptxn:";
/** Prefix marking a transaction as owned by an import of `accountId`. Keyed on the
 *  ACCOUNT (not the file) so re-importing the same statement dedups even if the file is
 *  renamed, and so a row's id is stable as long as it lands in the same account. */
export function importTxnIdPrefix(accountId: string): string {
  return `${IMPORTED_TXN}${accountId}:`;
}

/** What an entry does to one account. A transfer has two sides. */
export interface Side {
  t: Transaction;
  accountId: ID;
  cents: number;
  day: number;
  /** A file's row already stands for this side: only the very same day is the same payment. */
  exact: boolean;
  /** Of an entry that is a recurring payment (`sameEntries`). */
  rule?: RecurringRule;
}

const cents = (n: number): number => Math.round(n * 100);
const dayNumber = (iso: string): number => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

export function sidesOf(t: Transaction, currencyOf: ReadonlyMap<ID, string>): Side[] {
  if (t.type === "correction" || !isValidIsoDate(t.date)) return [];
  const side = (accountId: ID, amount: number): Side => {
    const prefix = importTxnIdPrefix(accountId);
    const seen = [t.id, ...(t.importedAs ?? [])].find((id) => id.startsWith(prefix))?.slice(prefix.length, prefix.length + 10);
    const exact = seen !== undefined && isValidIsoDate(seen);
    return { t, accountId, cents: cents(amount), day: dayNumber(exact ? seen : t.date), exact };
  };
  if (t.type !== "transfer") return [side(t.accountId, t.type === "income" ? t.amount : -t.amount)];
  const out = [side(t.accountId, -t.amount)];
  const to = t.transferToAccountId;
  const arrives = t.transferToAmount ?? (to !== undefined && currencyOf.get(to) === t.currency ? t.amount : undefined);
  if (to !== undefined && arrives !== undefined) out.push(side(to, arrives));
  return out;
}

/** Each of `rows` with the nearest of `others` that has the same key, at most `days` apart.
 *  The closest days go first, and each is used once, so a run of equal amounts stays in step. */
function nearest(rows: readonly Side[], others: readonly Side[], keyOf: (s: Side) => string, wants: (s: Side) => string, fits: (a: Side, b: Side) => boolean, days = TWIN_DAYS): [Side, Side][] {
  const at = new Map<string, Side[]>();
  for (const o of others) {
    const k = `${keyOf(o)}|${o.day}`;
    const list = at.get(k);
    if (list) list.push(o);
    else at.set(k, [o]);
  }
  const used = new Set<Side>();
  const found: [Side, Side][] = [];
  let open = rows;
  for (let gap = 0; gap <= days && open.length > 0; gap++) {
    open = open.filter((r) => {
      for (const day of gap === 0 ? [r.day] : [r.day - gap, r.day + gap]) {
        const o = at.get(`${wants(r)}|${day}`)?.find((x) => !used.has(x) && (gap === 0 || !x.exact) && fits(r, x));
        if (!o) continue;
        used.add(o);
        found.push([r, o]);
        return false;
      }
      return true;
    });
  }
  return found;
}

/** Could the bank have taken the payment `s` on the day of `row`? */
const onBankDay = (row: Side, s: Side): boolean => s.rule !== undefined && isBankDay(s.rule, row.day - s.day);

/** The nearest row isn't always the right one: with a payment due every week, or two rules of one amount, a row that
 *  comes days late is nearer to the next payment. The first one then has none, and a row that is left over would come
 *  in as new. So each of `payments` without a row takes the nearest one that the bank can have meant, also from
 *  another payment. That one takes another row in the same way. Or, when it is due later, it goes without: if the
 *  bank is never that early (every week), or in the last days of the file, as the next one can still have it. The
 *  app's own look at what is there already (`inStep` in domain/recurring.ts) has no file that ends. */
function inStep(found: readonly [Side, Side][], rows: readonly Side[], payments: readonly Side[]): [Side, Side][] {
  const by = new Map(found);
  const have = new Set(by.values());
  const can = new Set(payments.filter((s) => !s.exact));
  const on = new Map<string, Side[]>();
  for (const row of rows) {
    const key = `${sameAccount(row)}|${row.day}`;
    on.set(key, [...(on.get(key) ?? []), row]);
  }
  const sure = rows.reduce((last, s) => Math.max(last, s.day), 0) - TWIN_DAYS;
  const without = new Set([...can].filter((s) => !have.has(s)).sort((a, b) => a.day - b.day));
  const takes = (s: Side, tried: Set<Side>): boolean => {
    for (let gap = 0; gap <= NAMED_DAYS; gap++) {
      for (const row of [s.day + gap, s.day - gap].flatMap((day) => on.get(`${sameAccount(s)}|${day}`) ?? [])) {
        if (tried.has(row) || !onBankDay(row, s)) continue;
        tried.add(row);
        const other = by.get(row);
        // One of another rule keeps a row with that rule's name.
        if (other && (!can.has(other) || (other.rule !== s.rule && isNamedFor(other.rule!, row.t, other.t)))) continue;
        if (other && !takes(other, tried)) {
          if (other.day <= s.day || (onBankDay(row, other) && other.day <= sure)) continue;
          without.add(other);
        }
        by.set(row, s);
        return true;
      }
    }
    return false;
  };
  for (const s of without) takes(s, new Set());
  return [...by];
}

export const currencies = (accounts: readonly Account[]): Map<ID, string> => new Map(accounts.map((a) => [a.id, a.currency]));
const sameAccount = (s: Side): string => `${s.accountId}|${s.cents}`;

/** Tells of a file's row and an entry whether one has the words of the other: "Parents" is in "NEFT PARENTS 7". */
function sharedWords(): (row: Side, s: Side) => boolean {
  const tests = new Map<Side, ReturnType<typeof named>>();
  const isIn = (name: Side, text: Side): boolean => {
    const test = tests.get(name) ?? named(name.t.note ?? "");
    tests.set(name, test);
    return test(text.t.note);
  };
  return (row, s) => isIn(s, row) || isIn(row, s);
}

/** The new rows that look like an entry already there: the same account, amount and direction, on the
 *  same day for a row of another file, or a few days apart for an entry typed by hand and for a
 *  transfer. A recurring payment goes first to a row with its name, which can be further off: a rent of
 *  the 1st that the bank takes on the 7th. Then an entry goes to a row with its words, and the rest by the days alone.
 *  A recurring payment that is left then goes to a row that is as far off without the name.
 *  `here(stored, account)`: that entry already is another row of this file. */
export function sameEntries(
  rows: readonly Transaction[],
  stored: readonly Transaction[],
  accounts: readonly Account[],
  here: (stored: ID, accountId: ID) => boolean,
  rules: readonly RecurringRule[] = [],
): { same: LookAlike[] } & Comparable {
  const ccy = currencies(accounts);
  const sides = rows.flatMap((t) => sidesOf(t, ccy));
  const inFile = new Set(sides.map(sameAccount));
  const others = stored.flatMap((t) => sidesOf(t, ccy)).filter((s) => inFile.has(sameAccount(s)) && !here(s.t.id, s.accountId));
  const ruleOf = ruleByEntry(rules);
  for (const s of others) s.rule = ruleOf(s.t);
  const payments = others.filter((s) => s.rule);
  const pairs = nearest(sides, payments, sameAccount, sameAccount, (row, s) => isNamedFor(s.rule!, row.t, s.t), NAMED_DAYS);
  for (const fits of [sharedWords(), () => true]) {
    const used = new Set(pairs.flat());
    pairs.push(...nearest(sides.filter((s) => !used.has(s)), others.filter((s) => !used.has(s)), sameAccount, sameAccount, fits));
  }
  const found = payments.length === 0 ? pairs : inStep(pairs, sides, payments);
  if (found.length === 0) return { same: [], rows: [], entries: [] };
  const taken = new Set(found.map(([a]) => a));
  const free = new Map<string, Side[]>();
  for (const s of sides) {
    if (taken.has(s)) continue;
    const key = `${sameAccount(s)}|${s.day}`;
    const list = free.get(key);
    if (list) list.push(s);
    else free.set(key, [s]);
  }
  /** The rows left over that are `days` after `s`. A person can say that it is one of those, so they go as far as the
   *  question does. */
  const on = (s: Side, days: number): Transaction[] => (free.get(`${sameAccount(s)}|${s.day + days}`) ?? []).filter((x) => Math.abs(days) <= TWIN_DAYS || onBankDay(x, s)).map((x) => x.t);
  const same = found.map(([a, b]) => {
    const also = on(b, 0);
    if (!b.exact) for (let gap = 1; gap <= NAMED_DAYS; gap++) also.push(...on(b, -gap), ...on(b, gap));
    return { row: a.t, stored: b.t, also };
  });
  const near = new Set(found.flatMap(([a]) => Array.from({ length: 2 * NAMED_DAYS + 1 }, (_, i) => `${sameAccount(a)}|${a.day + i - NAMED_DAYS}`)));
  const shown = new Set(same.flatMap((m) => [m.row, ...m.also]));
  return { same, rows: sides.filter((s) => shown.has(s.t)), entries: others.filter((s) => near.has(`${sameAccount(s)}|${s.day}`)) };
}

/** A second look, once a person has said of some rows that they aren't the entry they were shown with: each of `rows`
 *  with one of `entries` that it can be as well, by its words first and then by the days. Not one of the two that were
 *  `shown` together. */
export function stillAlike({ rows, entries }: Comparable, shown: (row: ID, stored: ID) => boolean): { row: Transaction; stored: Transaction }[] {
  const fits = (row: Side, s: Side): boolean => !shown(row.t.id, s.t.id) && (Math.abs(row.day - s.day) <= TWIN_DAYS || onBankDay(row, s));
  const shares = sharedWords();
  const worded = nearest(rows, entries, sameAccount, sameAccount, (row, s) => fits(row, s) && shares(row, s), NAMED_DAYS);
  const used = new Set(worded.flat());
  const near = nearest(rows.filter((s) => !used.has(s)), entries.filter((s) => !used.has(s)), sameAccount, sameAccount, fits, NAMED_DAYS);
  return [...worded, ...near].map(([a, b]) => ({ row: a.t, stored: b.t }));
}

/** Finds what `entries` have for a payment into a card (a transfer): the nearest entry that moves the bank
 *  by the same amount and the nearest that moves the card, a few days apart at most, wherever they came
 *  from. A transfer between the two is both. Each entry is found once. `added`: a new row of this file.
 *  `close`: the end of the statement that is paid. */
export function entriesFor(entries: readonly Transaction[], accounts: readonly Account[], added: (t: Transaction) => boolean): (payment: Transaction, close: string) => Transaction[] {
  const ccy = currencies(accounts);
  /** That the money of a row of the card's file came from this bank is only what was answered for it now.
   *  The bank's own row for it is another entry then. */
  const halfKnown = (t: Transaction): boolean => added(t) && t.id.startsWith(importTxnIdPrefix(t.transferToAccountId ?? "")) && !t.importedAs;
  const at = new Map<string, Transaction[]>();
  for (const t of entries) {
    for (const s of sidesOf(t, ccy)) {
      if (t.type === "transfer" && s.accountId === t.accountId && halfKnown(t)) continue;
      const key = `${sameAccount(s)}|${s.day}`;
      const list = at.get(key);
      if (list) list.push(t);
      else at.set(key, [t]);
    }
  }
  const used = new Set<Transaction>();
  return (payment, close) => {
    const card = payment.transferToAccountId;
    const found: Transaction[] = [];
    const isBoth = (t: Transaction): boolean => t.type === "transfer" && !halfKnown(t);
    const fits = (t: Transaction): boolean =>
      !used.has(t) &&
      (t.type !== "transfer" || t.transferToAccountId === card) && // money sent somewhere else
      (t.date > close || (t.accountId !== card && t.transferToAccountId !== card)) && // counted by the statement already
      !(isBoth(t) && found.length > 0);
    let open = sidesOf(payment, ccy);
    for (let gap = 0; gap <= TWIN_DAYS; gap++) {
      for (const s of open) {
        const t = [s.day - gap, s.day + gap].flatMap((day) => at.get(`${sameAccount(s)}|${day}`) ?? []).find(fits);
        if (!t) continue;
        used.add(t);
        if (isBoth(t)) return [t];
        found.push(t);
        open = open.filter((o) => o !== s);
      }
    }
    return found;
  };
}

const isFlow = (t: Transaction): boolean => (t.type === "income" || t.type === "expense") && !t.excludeFromReports && !t.lentCash;

/** Whether auto-pay records this card's payments by itself on `date`. */
export const autopays = (a: Account | undefined, date: string): boolean => a?.autopay !== undefined && !a.archived && date >= a.autopay.since;

/** The new rows with an entry for the same amount the other way in another account, a few days apart
 *  at most: money moved between two of the person's own accounts looks like that, and so does a card
 *  bill paid from the bank. The money a card with auto-pay gets isn't looked at: `cardPayments` is. */
export function transferPairs(rows: readonly Transaction[], stored: readonly Transaction[], accounts: readonly Account[]): TransferPair[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const ccy = currencies(accounts);
  const key = (s: Side, cents: number): string => `${ccy.get(s.accountId)}|${cents}`;
  const flows = (list: readonly Transaction[]): Side[] =>
    list.filter((t) => isFlow(t) && byId.has(t.accountId) && !(t.type === "income" && autopays(byId.get(t.accountId), t.date))).flatMap((t) => sidesOf(t, ccy)).map((s) => ({ ...s, exact: false }));
  const find = (a: Side[], b: Side[]): [Side, Side][] => nearest(a, b, (s) => key(s, s.cents), (s) => key(s, -s.cents), (x, y) => x.accountId !== y.accountId);
  const mine = flows(rows);
  const withStored = find(mine, flows(stored));
  const taken = new Set(withStored.map(([a]) => a));
  const left = mine.filter((s) => !taken.has(s));
  const withNew = find(left.filter((s) => s.cents < 0), left.filter((s) => s.cents > 0));
  return [...withStored.map(([a, b]) => ({ row: a.t, other: b.t, stored: true })), ...withNew.map(([a, b]) => ({ row: a.t, other: b.t, stored: false }))];
}

const PAYMENT = /\b(re)?payment\b|\bp(ay)?mt\b|\bpaid\b|thank you|auto[- ]?pay|direct debit|\bemi\b|instal|\b(neft|rtgs|imps|upi)\b|bill ?(pay|desk)|transfer|received/i;
const NOT_PAYMENT = /refund|revers|cash ?back|reward|return|charge ?back|dispute|adjust|discount/i;

/** The rows that bring money into a card or loan and read like a payment of what was owed, not like a
 *  refund. */
export function cardPayments(rows: readonly Transaction[], accounts: readonly Account[]): Transaction[] {
  const debts = new Set(accounts.filter((a) => !isAssetAccount(a)).map((a) => a.id));
  return rows.filter((t) => t.type === "income" && debts.has(t.accountId) && PAYMENT.test(t.note ?? "") && !NOT_PAYMENT.test(t.note ?? ""));
}
