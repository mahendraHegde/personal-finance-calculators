// Bringing an account's balance in line with the bank's: the app works the balance out on a day,
// the user types what the bank shows, and one dated entry records the difference. The entry moves
// the balance but stays out of income and expense reports (`excludeFromReports`), as an internal
// fix rather than earnings or spending. Nothing else is touched, and the entry can be edited or
// deleted like any other.

import { roundCents, type FxTable } from "../../../lib/money/currency";
import { formatMoneyExact } from "../../../lib/util/format";
import type { Account, Holding, HoldingEvent, ID, RecurringRule, Transaction } from "../model/types";
import { cashMovements, type CashMovement } from "./cash-link";
import { accountBalances } from "./networth";
import { planRecurring } from "./recurring";

/** The note a correction entry gets unless the user writes another. */
export const CORRECTION_NOTE = "Balance correction";

/** The account's balance at the end of `date`, as the app works it out: its opening balance,
 *  the entries and linked holdings' movements dated on or before that day (an automatic payout
 *  at maturity among them once that day has come), and the estimated interest up to it. */
export function balanceOn(
  account: Account,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; holdings: readonly Holding[]; holdingEvents: readonly HoldingEvent[] },
  fxAt: (date: string) => FxTable,
  date: string,
): number {
  const txns = state.transactions.filter((t) => t.date <= date);
  const moved = cashMovements(state.holdings, state.holdingEvents, state.accounts, date).filter((m) => m.date <= date);
  return accountBalances([...state.accounts], txns, fxAt, date, moved).get(account.id) ?? 0;
}

/** The recurring payments that were due on `account` by `date` and that the app is about to add by itself. A correction
 *  recorded before they are in would take them off, and they would be added after that. Not those that wait for an
 *  answer or for an archived account, which may never be added. */
export function dueToCome(
  account: Pick<Account, "id">,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; recurring: readonly RecurringRule[] } & Parameters<typeof planRecurring>[4],
  date: string,
  today: string,
): Transaction[] {
  return planRecurring(state.recurring, state.accounts, state.transactions, today, state).toAdd.filter((t) => t.accountId === account.id && t.date <= date);
}

/** What `payer` holds at the end of `date` before a buy of `holdingId`, for the buy form's
 *  shortfall warning: `balanceOn` without the buy being edited (`exceptEventId`), and without an
 *  automatic payout at maturity that the buy itself stops (one dated on or after that day). With `linkNew`,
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
  const kept = opts.exceptEventId ? state.holdingEvents.filter((e) => e.id !== opts.exceptEventId) : state.holdingEvents;
  // The buy in place, at nothing: its money isn't counted, but a buy on or after the holding's
  // maturity date stops its automatic payout, so that payout mustn't count as money to pay with.
  const holdingEvents = [...kept, { id: "buy-being-entered", holdingId, date, type: "buy" as const, units: 0, price: 0 }];
  return balanceOn(payer, { ...state, holdings, holdingEvents }, fxAt, date);
}

/** By how much each account's balance goes up or down when `next` is saved in place of the holding as it is
 *  (its link, its terms, its payout at maturity), in words: the balances as they are shown today, with every
 *  movement of the holding and the estimated interest. Undefined when none changes. */
export function balanceEffect(
  next: Holding,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; holdings: readonly Holding[]; holdingEvents: readonly HoldingEvent[] },
  fxAt: (date: string) => FxTable,
  today: string,
  name: (a: Account) => string,
): string | undefined {
  const moved = (holdings: readonly Holding[]): CashMovement[] => cashMovements(holdings, state.holdingEvents, state.accounts, today);
  const [now, then] = [moved(state.holdings.filter((h) => h.id === next.id)), moved([next])];
  if (JSON.stringify(now) === JSON.stringify(then)) return undefined;
  const others = moved(state.holdings.filter((h) => h.id !== next.id));
  const [before, after] = [now, then].map((own) => accountBalances([...state.accounts], [...state.transactions], fxAt, today, [...others, ...own])) as [Map<ID, number>, Map<ID, number>];
  const parts = state.accounts.flatMap((a) => {
    const by = roundCents(after.get(a.id)! - before.get(a.id)!);
    return by === 0 ? [] : [`the balance of ${name(a)} goes ${by > 0 ? "up" : "down"} by ${formatMoneyExact(Math.abs(by), a.currency)}`];
  });
  return parts.length === 0 ? undefined : `Saved like this, ${parts.join(" and ")}.`;
}

/** Entries and linked holdings' movements on the account dated after `date`: how many, and what
 *  they add to its balance together (in its currency). The balance shown elsewhere counts them
 *  (with each automatic payout that applies on `today`), so a correction for an earlier day
 *  leaves that much between the two. */
export function laterOn(
  account: Account,
  state: { accounts: readonly Account[]; transactions: readonly Transaction[]; holdings: readonly Holding[]; holdingEvents: readonly HoldingEvent[] },
  fxAt: (date: string) => FxTable,
  date: string,
  today: string,
): { count: number; net: number } {
  const txns = state.transactions.filter(
    (t) => t.date > date && !t.excludeFromBalance && (t.accountId === account.id || t.transferToAccountId === account.id),
  );
  const moved = cashMovements(state.holdings, state.holdingEvents, state.accounts, today).filter((m) => m.date > date && m.accountId === account.id);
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

/** The entry that records `difference` on `account` on `date`: a correction (B28) once the data is
 *  converted (`converted`, see `correctionsConverted`), lowering the balance when the app has too
 *  much; before that, in the old form older copies read: income when money is missing from the
 *  app's balance, an expense when the app has too much. Either way it stays out of reports.
 *  Undefined for no difference. */
export function correctionEntry(
  account: Account,
  difference: number,
  date: string,
  note: string,
  id: ID,
  converted: boolean,
): Transaction | undefined {
  if (!Number.isFinite(difference) || difference === 0) return undefined;
  return {
    id,
    date,
    ...(converted ? { type: "correction" as const, ...(difference < 0 ? { lowersBalance: true } : {}) } : { type: difference > 0 ? ("income" as const) : ("expense" as const) }),
    accountId: account.id,
    personId: account.personId,
    amount: Math.abs(difference),
    currency: account.currency,
    note: note.trim() || CORRECTION_NOTE,
    excludeFromReports: true,
    updatedAt: "",
  };
}
