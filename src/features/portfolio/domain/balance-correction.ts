// Bringing an account's balance in line with the bank's: the app works the balance out on a day,
// the user types what the bank shows, and one dated entry records the difference. The entry moves
// the balance but stays out of income and expense reports (`excludeFromReports`), as an internal
// fix rather than earnings or spending. Nothing else is touched, and the entry can be edited or
// deleted like any other.

import type { FxTable } from "../../../lib/money/currency";
import type { Account, Holding, HoldingEvent, ID, Transaction } from "../model/types";
import { cashMovements } from "./cash-link";
import { accountBalances } from "./networth";

/** The note a correction entry gets unless the user writes another. */
export const CORRECTION_NOTE = "Balance correction";

/** The account's balance at the end of `date`, as the app works it out: its opening balance,
 *  the entries and linked holdings' movements dated on or before that day, and the estimated
 *  interest up to it. */
export function balanceOn(
  account: Account,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; holdings: readonly Holding[]; holdingEvents: readonly HoldingEvent[] },
  fxAt: (date: string) => FxTable,
  date: string,
): number {
  const txns = state.transactions.filter((t) => t.date <= date);
  const moved = cashMovements(state.holdings, state.holdingEvents, state.accounts).filter((m) => m.date <= date);
  return accountBalances([...state.accounts], txns, fxAt, date, moved).get(account.id) ?? 0;
}

/** What `payer` holds at the end of `date` before a buy of `holdingId`, for the buy form's
 *  shortfall warning: `balanceOn` without the buy being edited (`exceptEventId`). With `linkNew`,
 *  the holding counts as linked to `payer` from `date`, as saving the buy will make it, so its
 *  other trades from that day on count too. */
export function balanceBeforeBuy(
  payer: Account,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; holdings: readonly Holding[]; holdingEvents: readonly HoldingEvent[] },
  fxAt: (date: string) => FxTable,
  date: string,
  holdingId: ID,
  opts: { exceptEventId?: ID; linkNew?: boolean } = {},
): number {
  const holdings = opts.linkNew
    ? state.holdings.map((h) => (h.id === holdingId ? { ...h, cashAccountId: payer.id, cashLinkFrom: date } : h))
    : state.holdings;
  const holdingEvents = opts.exceptEventId ? state.holdingEvents.filter((e) => e.id !== opts.exceptEventId) : state.holdingEvents;
  return balanceOn(payer, { ...state, holdings, holdingEvents }, fxAt, date);
}

/** Entries and linked holdings' movements on the account dated after `date`: how many, and what
 *  they add to its balance together (in its currency). The balance shown elsewhere counts them,
 *  so a correction for an earlier day leaves that much between the two. */
export function laterOn(
  account: Account,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; holdings: readonly Holding[]; holdingEvents: readonly HoldingEvent[] },
  fxAt: (date: string) => FxTable,
  date: string,
): { count: number; net: number } {
  const txns = state.transactions.filter(
    (t) => t.date > date && !t.excludeFromBalance && (t.accountId === account.id || t.transferToAccountId === account.id),
  );
  const moved = cashMovements(state.holdings, state.holdingEvents, state.accounts).filter((m) => m.date > date && m.accountId === account.id);
  if (txns.length + moved.length === 0) return { count: 0, net: 0 };
  // The account without its opening balance and interest, so only these entries count.
  const bare = state.accounts.map((a) => (a.id === account.id ? { ...a, openingBalance: undefined, interest: undefined } : a));
  const net = accountBalances(bare, txns, fxAt, undefined, moved).get(account.id) ?? 0;
  return { count: txns.length + moved.length, net };
}

/** The difference to record, rounded to the cent: what the bank shows less what the app has.
 *  0 when they already agree. */
export function correctionAmount(appBalance: number, actual: number): number {
  return Math.round((actual - appBalance) * 100) / 100;
}

/** The entry that records `difference` on `account` on `date`: income when money is missing from
 *  the app's balance, an expense when the app has too much. Undefined for no difference. */
export function correctionEntry(account: Account, difference: number, date: string, note: string, id: ID): Transaction | undefined {
  if (!Number.isFinite(difference) || difference === 0) return undefined;
  return {
    id,
    date,
    type: difference > 0 ? "income" : "expense",
    accountId: account.id,
    personId: account.personId,
    amount: Math.abs(difference),
    currency: account.currency,
    note: note.trim() || CORRECTION_NOTE,
    excludeFromReports: true,
    updatedAt: "",
  };
}
