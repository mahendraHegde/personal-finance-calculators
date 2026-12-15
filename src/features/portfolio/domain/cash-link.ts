// Money a holding moves in and out of the account it is linked to (`Holding.cashAccountId`).
// Derived when balances are worked out, from the holding's own events dated on or after
// `cashLinkFrom`; nothing is stored per trade. Events before that day are left out, so a balance
// the user already corrected by hand for them isn't reduced twice.

import type { Account, Holding, HoldingEvent, ID, Owner } from "../model/types";
import { grossAmount, isValidIsoDate } from "./holdings";

/** One movement on a linked account, in the account's currency (the holding's: only links in the
 *  same currency count). */
export interface CashMovement {
  accountId: ID;
  holdingId: ID;
  eventId: ID;
  /** The holding's owner: the money moved is theirs. */
  personId: Owner;
  date: string;
  amount: number;
}

const isDebtAccount = (a: Account): boolean => a.type === "creditcard" || a.type === "liability";

/** Why `holding` can't be linked to `account`, or undefined when it can. */
export function cashLinkError(holding: Pick<Holding, "currency" | "onchain">, account: Account | undefined): string | undefined {
  if (!account) return "Choose the account";
  if (holding.onchain) return "A wallet holding's money isn't in an account";
  if (isDebtAccount(account)) return "Choose a bank, cash or brokerage account, not a card or loan";
  if (account.currency !== holding.currency) {
    return `That account is in ${account.currency}: only an account in the holding's currency (${holding.currency}) can be linked for now`;
  }
  return undefined;
}

/** The account a holding's money moves through on `date`, when its link holds then: the account
 *  exists, the link is allowed (`cashLinkError`) and `date` is on or after `cashLinkFrom`. */
export function linkedAccountOn(holding: Holding, accounts: readonly Account[], date: string): Account | undefined {
  if (!holding.cashAccountId || !holding.cashLinkFrom || !isValidIsoDate(holding.cashLinkFrom)) return undefined;
  if (date < holding.cashLinkFrom) return undefined;
  const account = accounts.find((a) => a.id === holding.cashAccountId);
  return account && cashLinkError(holding, account) === undefined ? account : undefined;
}

/** Where a buy of `holding` dated `date` takes its money from, for the buy form:
 *  - "linked": the holding's cash link counts that day, so `account` pays for it.
 *  - "before": the link starts later (`from`), so this buy moves no money.
 *  - "open": no link yet, so the form can link an account from this buy's day.
 *  - "none": a wallet holding, an archived holding with no link, or a link that no longer works:
 *    no choice here (the holding's Edit details shows why). An archived holding that is linked
 *    still moves money (balances count it), so its buys are "linked" or "before" like any other. */
export type BuySource =
  | { kind: "linked"; account: Account }
  | { kind: "before"; account: Account; from: string }
  | { kind: "open" }
  | { kind: "none" };

export function buySource(holding: Holding, accounts: readonly Account[], date: string): BuySource {
  if (holding.onchain) return { kind: "none" };
  if (!holding.cashAccountId) return holding.archived ? { kind: "none" } : { kind: "open" };
  const account = accounts.find((a) => a.id === holding.cashAccountId);
  const from = holding.cashLinkFrom;
  if (!account || cashLinkError(holding, account) !== undefined || !from || !isValidIsoDate(from)) return { kind: "none" };
  if (!isValidIsoDate(date) || date < from) return { kind: "before", account, from };
  return { kind: "linked", account };
}

/** The accounts a buy of an unlinked holding can be paid from: open accounts the holding could
 *  be linked to (in its currency, not a card or loan). */
export function buyPayers(holding: Holding, accounts: readonly Account[]): Account[] {
  return accounts.filter((a) => !a.archived && cashLinkError(holding, a) === undefined);
}

/** How many of the holding's other events a link from `date` would also count (dated on or after
 *  it, and moving money), leaving out `exceptId`: the buy being edited. */
export function alsoLinkedFrom(holding: Holding, events: readonly HoldingEvent[], date: string, exceptId?: ID): number {
  return events.filter((e) => e.holdingId === holding.id && e.id !== exceptId && isValidIsoDate(e.date) && e.date >= date && cashEffect(holding, e) !== 0).length;
}

/** What one event does to the linked account: a buy takes its cost and fee out (unless it is
 *  marked `cashElsewhere`: the user unticked "Take it out of"), a sale puts its
 *  proceeds less the fee in, a dividend (or a deposit's interest payout) puts its amount in
 *  (unless it is marked `cashElsewhere`: the user unticked "Put it into", as the credit is already
 *  an entry), and a fixed deposit's opening takes its amount out. Anything else moves nothing: a valuation, an
 *  adjustment, the opening of any other holding (money invested before it was tracked), and a sale
 *  tied to an entry (`txnId`: a settled deposit's "FD settled" entry, which already put the money
 *  in; an older copy of the app writes one even for a linked deposit) or marked `cashElsewhere`
 *  (its money is on record some other way). */
export function cashEffect(holding: Pick<Holding, "fd">, e: HoldingEvent): number {
  switch (e.type) {
    case "buy":
      return e.cashElsewhere ? 0 : -(grossAmount(e) + (e.fee ?? 0));
    case "sell":
      return e.txnId || e.cashElsewhere ? 0 : grossAmount(e) - (e.fee ?? 0);
    case "dividend":
      return e.cashElsewhere ? 0 : (e.amount ?? 0);
    case "opening":
      return holding.fd ? -(grossAmount(e) + (e.fee ?? 0)) : 0;
    default:
      return 0;
  }
}

/** Whether a dividend saved from the form is marked `cashElsewhere` (moves nothing in the linked
 *  account). The "Put it into" box decides when it shows (the holding's link counts on the
 *  dividend's day), and so does the user's own tick or untick in this form when a date change hid
 *  it afterwards, so that choice isn't lost and a link moved earlier later still respects it.
 *  Otherwise an edited dividend keeps the mark it had, and a new one has none. */
export function dividendMarked(input: { boxShown: boolean; payIn: boolean; touched: boolean; wasMarked: boolean }): boolean {
  return input.boxShown || input.touched ? !input.payIn : input.wasMarked;
}

/** Every movement linked holdings make on their accounts, oldest first. Archived holdings count
 *  too: a sold or settled holding's money still arrived. */
export function cashMovements(
  holdings: readonly Holding[],
  events: readonly HoldingEvent[],
  accounts: readonly Account[],
): CashMovement[] {
  const linked = new Map<ID, { holding: Holding; account: Account }>();
  for (const h of holdings) {
    const account = linkedAccountOn(h, accounts, "9999-12-31");
    if (account) linked.set(h.id, { holding: h, account });
  }
  if (linked.size === 0) return [];
  const out: CashMovement[] = [];
  for (const e of events) {
    const l = linked.get(e.holdingId);
    if (!l || !isValidIsoDate(e.date) || e.date < l.holding.cashLinkFrom!) continue;
    const amount = cashEffect(l.holding, e);
    if (amount === 0 || !Number.isFinite(amount)) continue;
    out.push({ accountId: l.account.id, holdingId: l.holding.id, eventId: e.id, personId: l.holding.personId, date: e.date, amount });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** How many movements each account has, for "includes N investment movements". */
export function movementCounts(movements: readonly CashMovement[]): Map<ID, number> {
  const out = new Map<ID, number>();
  for (const m of movements) out.set(m.accountId, (out.get(m.accountId) ?? 0) + 1);
  return out;
}
