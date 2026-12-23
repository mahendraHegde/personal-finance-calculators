// Money lent to someone (backlog B27): a cash account with `Account.lentTo` set, whose balance is
// what they still owe. Lending and repayments are transfers with your own accounts; for cash the
// app doesn't track, an entry on the lent account alone that moves its balance but stays out of
// income and expense reports (the shape Correct balance writes). Forgiving what is left is an
// expense in a category the user picks: the one point where the money is lost, so it counts in
// spending and lowers net worth.
//
// An account marked as a record only (`Account.lentRecordOnly`, B29) keeps its balance and stays
// listed, but net worth leaves it out: money lent from an account lowers net worth as it leaves,
// a repayment into one raises it, and cash the app doesn't track or forgiving changes nothing.

import type { Account, ID, Transaction } from "../model/types";
import { SHARED } from "../model/types";

/** Whether `a` is a money-lent account: a cash account with a borrower's name. */
export function isLentAccount(a: Pick<Account, "type" | "lentTo">): boolean {
  return a.type === "cash" && typeof a.lentTo === "string" && a.lentTo.trim() !== "";
}

/** Whether `a` is money lent that is kept as a record only: listed with what is owed, but left out
 *  of net worth and everything worked out from it. Never true for any other account. */
export function isRecordOnly(a: Pick<Account, "type" | "lentTo" | "lentRecordOnly">): boolean {
  return a.lentRecordOnly === true && isLentAccount(a);
}

/** What `lentTo` to store from the account form: the name trimmed, or nothing when it is blank.
 *  Only on a cash account, unless the account already had a name (`kept`): then the form shows
 *  the field whatever the type, so the name stays until it is cleared there. */
export function lentToSave(type: Account["type"], name: string, kept = false): string | undefined {
  const trimmed = name.trim();
  return (type === "cash" || kept) && trimmed !== "" ? trimmed : undefined;
}

/** What `lentRecordOnly` to store from the form: the tick, only beside the name being saved. */
export const recordOnlyToSave = (lentTo: string | undefined, ticked: boolean): true | undefined =>
  ticked && lentTo !== undefined ? true : undefined;

/** The account a form starts on: the first that isn't money lent, so a payout or a new entry never
 *  lands on what someone owes you because its name comes first. Money lent only when there is no
 *  other. */
export const firstOwnAccount = (accounts: readonly Account[]): Account | undefined =>
  accounts.find((a) => !isLentAccount(a)) ?? accounts[0];

/** "lend": more money goes to them. "repay": they paid some back. "forgive": what is left is
 *  written off. */
export type LentAction = "lend" | "repay" | "forgive";

/** The other side of a loan or repayment: one of your accounts, or cash the app doesn't track. */
export const UNTRACKED_CASH = "untracked-cash";

/** The note an entry gets unless the user writes another. */
export function lentNote(action: LentAction, other: "account" | "untracked", lentTo: string): string {
  if (action === "forgive") return `Forgiven: what ${lentTo} still owed`;
  if (other === "account") return action === "lend" ? `Lent to ${lentTo}` : `Repaid by ${lentTo}`;
  return action === "lend" ? `Lent to ${lentTo} in cash` : `Repaid by ${lentTo} in cash`;
}

/** The entry that records `action` on the money-lent account `lent`:
 *  - lend from an account: a transfer from it to `lent`; repay into an account: a transfer from
 *    `lent` to it. Transfers stay out of reports, and net worth doesn't change (`lentEffect` says
 *    what each does when the account is a record only).
 *  - lend or repay in cash the app doesn't track (`UNTRACKED_CASH`): income (lend) or an expense
 *    (repay) on `lent` that stays out of reports, marked `lentCash` so it is never taken for a
 *    balance correction, which has the same shape. Lending raises net worth by the debt the app
 *    now sees; a repayment in cash lowers it, as the money leaves what the app tracks.
 *  - forgive: an expense on `lent` in `categoryId`, counted in reports.
 *  `other` must be in the lent account's currency (the caller offers only those). Undefined for
 *  an amount that isn't a positive number. */
export function lentEntry(input: {
  action: LentAction;
  lent: Account;
  other: Account | typeof UNTRACKED_CASH;
  amount: number;
  date: string;
  note: string;
  id: ID;
  categoryId?: ID;
}): Transaction | undefined {
  const { action, lent, other, amount, date, id } = input;
  if (!Number.isFinite(amount) || !(amount > 0)) return undefined;
  const lentTo = lent.lentTo?.trim() ?? "";
  const base = { id, date, amount, currency: lent.currency, updatedAt: "" };
  if (action === "forgive") {
    const note = input.note.trim() || lentNote("forgive", "untracked", lentTo);
    return { ...base, type: "expense", accountId: lent.id, personId: lent.personId, note, ...(input.categoryId ? { categoryId: input.categoryId } : {}) };
  }
  if (other === UNTRACKED_CASH) {
    const note = input.note.trim() || lentNote(action, "untracked", lentTo);
    return { ...base, type: action === "lend" ? "income" : "expense", accountId: lent.id, personId: lent.personId, note, excludeFromReports: true, lentCash: true };
  }
  const note = input.note.trim() || lentNote(action, "account", lentTo);
  // A transfer belongs to no one person, as the transaction form files it.
  return action === "lend"
    ? { ...base, type: "transfer", accountId: other.id, transferToAccountId: lent.id, personId: SHARED, note }
    : { ...base, type: "transfer", accountId: lent.id, transferToAccountId: other.id, personId: SHARED, note };
}

/** What recording `action` does, in words, for the dialog: the entry it writes and what net worth
 *  does. `other` is the name of your account, or undefined for cash the app doesn't track (and for
 *  forgiving, which has no other side). `amount` is written out already. */
export function lentEffect(lent: Account, action: LentAction, other: string | undefined, amount: string): string {
  const who = lent.lentTo?.trim() ?? "";
  const only = isRecordOnly(lent);
  const same = `Net worth doesn't change: it leaves out ${lent.name}.`;
  if (action === "forgive") {
    return `Records ${amount} as spending from ${lent.name}. ${only ? same : "Net worth goes down by it: that money won't come back."}`;
  }
  if (other === undefined) {
    if (action === "lend") {
      return `Records ${amount} on ${lent.name} only, kept out of income and spending. ${only ? same : `Net worth goes up by it: the app now sees what ${who} owes, but never saw the cash.`}`;
    }
    return `Records ${amount} out of ${lent.name} only, kept out of income and spending. ${only ? same : "Net worth goes down by it, as the cash leaves what the app tracks."}`;
  }
  if (action === "lend") {
    return `Records a transfer of ${amount} from ${other} to ${lent.name}. ${only ? `Net worth goes down by it: the money leaves ${other}, and net worth leaves out ${lent.name}.` : "Net worth doesn't change."}`;
  }
  return `Records a transfer of ${amount} from ${lent.name} to ${other}. ${only ? `Net worth goes up by it: the money is back in ${other}, and net worth leaves out ${lent.name}.` : "Net worth doesn't change."}`;
}

/** The latest day `lentId` was paid back, or "" when never: a transfer out of it, or an entry
 *  lowering it that stays out of reports (a repayment in cash, or a correction). A forgiven
 *  amount isn't a repayment. Entries ticked "For reporting only" don't move it, so don't count. */
export function lastRepayment(lentId: ID, transactions: readonly Transaction[]): string {
  return lastRepayments([lentId], transactions).get(lentId) ?? "";
}

/** `lastRepayment` for each of `lentIds`, in one pass over the entries. An id never paid back
 *  is missing from the map. */
export function lastRepayments(lentIds: readonly ID[], transactions: readonly Transaction[]): Map<ID, string> {
  const ids = new Set(lentIds);
  const last = new Map<ID, string>();
  if (ids.size === 0) return last;
  for (const t of transactions) {
    if (!ids.has(t.accountId) || t.excludeFromBalance) continue;
    const repaid =
      t.type === "transfer" || (t.type === "expense" && t.excludeFromReports === true) || (t.type === "correction" && t.lowersBalance === true);
    if (repaid && t.date > (last.get(t.accountId) ?? "")) last.set(t.accountId, t.date);
  }
  return last;
}
