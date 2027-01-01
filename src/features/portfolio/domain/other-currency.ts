// Entries in another currency than their account (BUG-154). The app refuses to change the currency of an
// account that has entries, but one device can do it while another one, offline, adds the first entry. After a
// merge of the two the balance takes the entry's number for the account's currency. Nothing in the records says
// whether that is wrong: 40 in an account that showed dollars can be dollars that a person typed, or the rupees
// of a bank's file. So the app never works out another number. It names the entry, in the merge
// (`countedAfter`) and on the Dashboard (`balanceChecks`).

import type { CurrencyCode } from "../../../lib/money/currency";
import { editTime, newerTimes, updatedAt, writtenByApp, type MergePlan } from "../../../lib/sync/merge";
import { Collections } from "../model/schema";
import type { Account, ID, Transaction } from "../model/types";
import { isAutopayTransaction } from "./autopay";
import { byDayAndName } from "./balance-checks";

/** The currency of each account, on one device or after a merge. */
export type Currencies = ReadonlyMap<ID, CurrencyCode>;
export const currenciesOf = (accounts: readonly Account[]): Currencies => new Map(accounts.map((a) => [a.id, a.currency]));

/** An entry whose number counts in another currency than it is in. `arrived`: the number is what arrived on a transfer. */
export interface CountedAs {
  entry: Transaction;
  amount: number;
  currency: CurrencyCode;
  as: CurrencyCode;
  arrived: boolean;
}

/** The ones on the accounts that a merge gives another currency than one device has, by date. `mine`: this
 *  device's entries. What arrived on a transfer says no currency, so only the merge can tell which one it is in:
 *  the account's on the device that the transfer comes from. */
export function countedAfter({ conflicts }: Pick<MergePlan, "conflicts">, mine: readonly Transaction[], accounts: readonly Account[], transactions: readonly Transaction[]): CountedAs[] {
  const now = currenciesOf(accounts);
  const moved = new Map<ID, { here: CurrencyCode; there: CurrencyCode }>();
  for (const c of conflicts) {
    if (c.collection !== Collections.accounts) continue;
    const [here, there] = [c.mine, c.theirs].map((a) => (a as unknown as Account).currency) as [CurrencyCode, CurrencyCode];
    if (here !== there) moved.set(c.id, { here, there });
  }
  if (moved.size === 0) return [];
  const own = new Map(mine.map((t) => [t.id, t]));
  const out = transactions.flatMap((t): CountedAs[] => {
    if (t.excludeFromBalance) return [];
    const to = t.type === "transfer" ? t.transferToAccountId : undefined;
    const [as, was, is] = [now.get(t.accountId), moved.get(to ?? ""), now.get(to ?? "")];
    if (as !== undefined && t.currency !== as && (was || moved.has(t.accountId))) return [{ entry: t, amount: t.amount, currency: t.currency, as, arrived: false }];
    if (!was || is === undefined || t.transferToAmount === undefined) return [];
    const currency = own.get(t.id)?.transferToAmount === t.transferToAmount ? was.here : was.there;
    return currency === is ? [] : [{ entry: t, amount: t.transferToAmount, currency, as: is, arrived: true }];
  });
  return out.sort((a, b) => byDayAndName(a.entry, b.entry));
}

/** `transactions`, the ones a merge is about to write with `accounts`: a row of a file that both devices imported
 *  while they had its account in two currencies (`alignMoney`) is the copy in the one that the account has now. */
export function inKnownCurrency(plan: Pick<MergePlan, "aligned">, accounts: readonly Account[], transactions: Transaction[], at: string): Transaction[] {
  const copies = new Set(alikeIn(plan).flatMap(({ mine, theirs }) => (mine.currency !== theirs.currency ? [mine.id] : [])));
  if (copies.size === 0) return transactions;
  const now = currenciesOf(accounts);
  return transactions.map((t) => {
    const currency = now.get(t.accountId);
    return currency !== undefined && currency !== t.currency && copies.has(t.id) ? writtenByApp({ ...t, currency }, at) : t;
  });
}

/** The entries whose money is another on each device though no person changed it (`alignMoney`): the merge asks
 *  nothing about that. Not a card's automatic payment: it is worked out again, or known from the bank's file. */
export const alikeIn = ({ aligned }: Pick<MergePlan, "aligned">): { mine: Transaction; theirs: Transaction }[] =>
  (aligned.filter((p) => p.collection === Collections.transactions) as unknown as { mine: Transaction; theirs: Transaction }[]).filter(
    ({ mine, theirs }) => !isAutopayTransaction(mine) && (mine.currency !== theirs.currency || mine.transferToAmount !== theirs.transferToAmount),
  );

/** For a merge (`MergeContext.align`): two copies of an entry of which no person changed one and not the other, and
 *  that differ in what the app wrote by itself. Both get the same, so that nobody is asked about it. `onA`, `onB`:
 *  the currencies of the accounts on the device of each copy.
 *  - What arrived on a transfer, worked out by a device's own rates (`withArrived`, BUG-162): the later one counts.
 *  - The currency of a row of a file, which each device gave the one that it had the account in. When the merge can
 *    keep either, there is a copy in each, and which one stays is up to the account (`inKnownCurrency`). */
export function alignMoney(a: Transaction, b: Transaction, onA: Currencies, onB: Currencies): [Transaction, Transaction] {
  if (a.updatedAt === b.updatedAt || editTime(a) !== editTime(b) || a.type !== b.type || a.accountId !== b.accountId || a.transferToAccountId !== b.transferToAccountId) return [a, b]; // the first is true for nearly all
  const [atA, atB] = [updatedAt(a), updatedAt(b)];
  if (atA === undefined || atB === undefined) return [a, b];
  const [x, y] = newerTimes(a, b);
  const later = x! > y! ? a : b;
  if (a.type !== "transfer") {
    const inEach = [onA, onB].every((on) => [a, b].some((t) => t.currency === on.get(t.accountId)));
    return a.currency !== b.currency && a.amount === b.amount && inEach ? [{ ...a, currency: later.currency }, { ...b, currency: later.currency }] : [a, b];
  }
  const to = a.transferToAccountId ?? "";
  if (a.transferToAmount === b.transferToAmount || a.amount !== b.amount || a.currency !== b.currency || onA.get(to) !== onB.get(to)) return [a, b];
  const right = later.transferToAmount !== undefined ? later : later === a ? b : a;
  const like = (t: Transaction): Transaction => {
    if (t === right) return t;
    const next = { ...t, transferToAmount: right.transferToAmount };
    // The one with the later time gets one of its own: with that one, two amounts would go by one time.
    return t === (atA > atB ? a : b) ? writtenByApp(next, new Date(Math.max(atA, atB) + 1).toISOString()) : next;
  };
  return [like(a), like(b)];
}
