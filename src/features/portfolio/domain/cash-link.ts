// Money a holding moves in and out of the account it is linked to (`Holding.cashAccountId`).
// Derived when balances are worked out, from the holding's own events dated on or after
// `cashLinkFrom`; nothing is stored per trade. Events before that day are left out, so a balance
// the user already corrected by hand for them isn't reduced twice. A holding with "Pay it into
// this account at maturity" (`Holding.autoPayout`) also counts as sold into that account on its
// maturity date, until the real payout is recorded (`autoPayoutOf`); nothing is stored for that
// either.

import { roundCents } from "../../../lib/money/currency";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import type { Account, Holding, HoldingEvent, ID, Owner } from "../model/types";
import {
  fdValueOn,
  grossAmount,
  holdingMaturityDate,
  isValidIsoDate,
  lastDepositDate,
  maturityOpen,
  netUnits,
  paidSinceValue,
  unitsIncomplete,
  withFdAccrual,
} from "./holdings";
import { entriesSaved } from "./sale";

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

/** The id of the sale an automatic payout stands for. It is never stored: `autoPayoutSale` makes
 *  it when the data is read, and the store refuses to save an event with this id. */
const AUTO_PAYOUT_ID = "auto-payout:";

/** Whether `e` is the read-time sale of an automatic payout (`autoPayoutSale`), not a stored event. */
export function isAutoPayout(e: Pick<HoldingEvent, "id">): boolean {
  return e.id.startsWith(AUTO_PAYOUT_ID);
}

/** An automatic payout: on `date` (the maturity date), `amount` in the holding's currency went
 *  into `account`. */
export interface AutoPayout {
  date: string;
  amount: number;
  account: Account;
}

/** Why a holding with "Pay it into this account at maturity" switched on isn't paid out on
 *  `asOf`, or what it pays. "off": the switch is off, or the holding is archived or a wallet
 *  holding. "not-yet": no valid maturity date, or it is after `asOf`. "done": its maturity is
 *  no longer open (settled, sold out, or for a bond or bill a sale on or after that day: the
 *  real payout is on record). "sold": not a deposit, a sale dated before that day is recorded, and
 *  what is left can't be told: part of it was entered or sold as an amount, without a quantity,
 *  or more units were sold than put in (a sale of all of it would otherwise be paid out again). "added": money was put in on
 *  or after that day (a renewal by hand). "link": its cash link doesn't count on that day.
 *  "amount": the amount isn't known (a deposit whose value on that day can't be worked out from
 *  its terms, or that paid something out after its typed value; or no typed amount). `events` are
 *  the holding's stored events; a read-time payout among them is ignored. */
export function autoPayoutState(
  holding: Holding,
  events: readonly HoldingEvent[],
  accounts: readonly Account[],
  asOf: string,
): AutoPayout | "off" | "not-yet" | "done" | "sold" | "added" | "link" | "amount" {
  if (!holding.autoPayout || holding.archived || holding.onchain) return "off";
  const date = holdingMaturityDate(holding);
  if (!date || !isValidIsoDate(date) || date > asOf) return "not-yet";
  const own = events.filter((e) => !isAutoPayout(e));
  if (!maturityOpen(holding, own)) return "done";
  // A sale of part of it before that day leaves units to pay out. With part of it entered or sold
  // as an amount, or more sold than put in, nothing says what is left, so nothing is paid: a sale
  // of all of it would otherwise count twice.
  if (!holding.fd && own.some((e) => e.type === "sell" && e.date < date) && (!((netUnits(own) ?? 0) > 0) || unitsIncomplete(own))) {
    return "sold";
  }
  // A deposit on the day itself too: a payout ordered before it would read as reopened.
  const last = lastDepositDate(own);
  if (last && last >= date) return "added";
  const account = linkedAccountOn(holding, accounts, date);
  if (!account) return "link";
  const amount = !holding.fd ? holding.autoPayout.amount : paidSinceValue(own.filter((e) => e.date <= date)) ? null : fdValueOn(holding, own, date);
  if (amount === null || amount === undefined || !Number.isFinite(amount) || !(amount > 0)) return "amount";
  return { date, amount, account };
}

/** The payout of a holding with "Pay it into this account at maturity" switched on
 *  (`Holding.autoPayout`) when it applies on `asOf` (`autoPayoutState`), else null. */
export function autoPayoutOf(holding: Holding, events: readonly HoldingEvent[], accounts: readonly Account[], asOf: string): AutoPayout | null {
  const p = autoPayoutState(holding, events, accounts, asOf);
  return typeof p === "string" ? null : p;
}

/** The sale an automatic payout stands for (`autoPayoutOf`), to read with the holding's stored
 *  events: on the maturity date, for the payout's amount, ending the position (`closes`; a
 *  holding tracked in units sells all of them). It moves the money into the linked account like
 *  any sale of a linked holding. Null when no payout applies. */
export function autoPayoutSale(holding: Holding, events: readonly HoldingEvent[], accounts: readonly Account[], asOf: string): HoldingEvent | null {
  const p = autoPayoutOf(holding, events, accounts, asOf);
  if (!p) return null;
  const units = netUnits(events.filter((e) => !isAutoPayout(e)));
  return {
    id: `${AUTO_PAYOUT_ID}${holding.id}`,
    holdingId: holding.id,
    date: p.date,
    type: "sell",
    ...(units !== null && units > 0 ? { units, price: p.amount / units } : {}),
    amount: p.amount,
    closes: true,
    // After anything else recorded that day, so it is the one that ends the position.
    createdAt: `${p.date}T23:59:59.998Z`,
  };
}

/** Every event to read for the holdings' figures on `asOf`: the stored ones, plus the sale of each
 *  automatic payout that applies (`autoPayoutSale`). The same array when there is none. A payout
 *  sale already in `events` isn't added twice. */
export function withAutoPayouts(
  holdings: readonly Holding[],
  events: readonly HoldingEvent[],
  accounts: readonly Account[],
  asOf: string,
): readonly HoldingEvent[] {
  const on = holdings.filter((h) => h.autoPayout && !h.archived && !h.onchain);
  if (on.length === 0) return events;
  const ids = new Set(on.map((h) => h.id));
  const own = new Map<ID, HoldingEvent[]>();
  let already = false;
  for (const e of events) {
    if (!ids.has(e.holdingId)) continue;
    if (isAutoPayout(e)) {
      already = true;
      continue;
    }
    const list = own.get(e.holdingId) ?? [];
    list.push(e);
    own.set(e.holdingId, list);
  }
  if (already) return events;
  const sales: HoldingEvent[] = [];
  for (const h of on) {
    const sale = autoPayoutSale(h, own.get(h.id) ?? [], accounts, asOf);
    if (sale) sales.push(sale);
  }
  return sales.length === 0 ? events : [...events, ...sales];
}

/** One holding's events with its automatic payout's sale when one applies on `asOf`
 *  (`autoPayoutSale`). The same array when none does, or when it is already there. */
export function withAutoPayout(holding: Holding, events: HoldingEvent[], accounts: readonly Account[], asOf: string): HoldingEvent[] {
  if (events.some(isAutoPayout)) return events;
  const sale = autoPayoutSale(holding, events, accounts, asOf);
  return sale ? [...events, sale] : events;
}

/** One holding's events to read for its figures on `asOf`: with its automatic payout's sale when
 *  one applies (`withAutoPayout`), and a deposit grown to `asOf` (`withFdAccrual`, which adds
 *  nothing once a sale is on record). */
export function withPayoutOrAccrual(holding: Holding, events: HoldingEvent[], accounts: readonly Account[], asOf: string): HoldingEvent[] {
  return withFdAccrual(holding, withAutoPayout(holding, events, accounts, asOf), asOf);
}

/** Every movement linked holdings make on their accounts, oldest first, on `asOf` (today): their
 *  stored events and each automatic payout that applies then (`withAutoPayouts`). Archived
 *  holdings count too: a sold or settled holding's money still arrived. */
export function cashMovements(
  holdings: readonly Holding[],
  events: readonly HoldingEvent[],
  accounts: readonly Account[],
  asOf: string,
): CashMovement[] {
  const linked = new Map<ID, { holding: Holding; account: Account }>();
  for (const h of holdings) {
    const account = linkedAccountOn(h, accounts, "9999-12-31");
    if (account) linked.set(h.id, { holding: h, account });
  }
  if (linked.size === 0) return [];
  const out: CashMovement[] = [];
  for (const e of withAutoPayouts(holdings, events, accounts, asOf)) {
    const l = linked.get(e.holdingId);
    if (!l || !isValidIsoDate(e.date) || e.date < l.holding.cashLinkFrom!) continue;
    const amount = cashEffect(l.holding, e);
    if (amount === 0 || !Number.isFinite(amount)) continue;
    out.push({ accountId: l.account.id, holdingId: l.holding.id, eventId: e.id, personId: l.holding.personId, date: e.date, amount });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** What saving a holding's entries changes in the money that its account gets at maturity (`autoPayoutOf`) or
 *  gives for the starting position, in words, from the movements its balance is made of (`cashMovements`).
 *  `now` and `then`: the entries before and after. `linked`: the holding after, when the save links it. What a
 *  buy, a sale or a dividend moves by itself, its form says. Undefined when neither changes. */
export function accountEffect(
  holding: Holding,
  now: readonly HoldingEvent[],
  then: readonly HoldingEvent[],
  accounts: readonly Account[],
  asOf: string,
  name: (a: Account) => string,
  linked: Holding = holding,
): string | undefined {
  const texts = ([
    ["gets", (e: HoldingEvent | undefined) => e === undefined, (day: string) => `from the payout on ${formatDate(day)}`],
    ["pays", (e: HoldingEvent | undefined) => e?.type === "opening", () => "for the starting position"],
  ] as const).flatMap(([verb, counts, what]) => {
    const [a, b] = ([[holding, now], [linked, then]] as const).map(([h, events]) => {
      const byId = new Map(events.map((e) => [e.id, e]));
      // A payout is in no list of stored entries.
      const own = cashMovements([h], events, accounts, asOf).filter((m) => counts(byId.get(m.eventId)));
      const sum = roundCents(Math.abs(own.reduce((s, m) => s + m.amount, 0)));
      if (sum === 0) return undefined;
      const text = formatMoneyExact(sum, h.currency);
      return { sum: text, says: `${name(accounts.find((x) => x.id === own[0]!.accountId)!)} ${verb} ${text} ${what(own[0]!.date)}` };
    });
    if (a?.sum === b?.sum) return [];
    return [`${a ? `Now ${a.says}. ` : ""}Saved like this, ${!b ? "that no longer counts" : a ? `it ${verb} ${b.sum}` : b.says}.`];
  });
  return texts.join(" ") || undefined;
}

/** `accountEffect` of what one press of Save in the transaction form writes: `entry`, with it what is left after
 *  a sale is worth (`rest`), and the account that the holding's cash goes through from a day on (`link`). `stored`:
 *  the entries on record, of any holding. */
export function savedEffect(
  holding: Holding,
  stored: readonly HoldingEvent[],
  entry: HoldingEvent,
  { rest, link }: { rest?: HoldingEvent; link?: { accountId: ID; from: string } },
  accounts: readonly Account[],
  asOf: string,
  name: (a: Account) => string,
): string | undefined {
  const { after } = entriesSaved(stored, rest ? [entry, rest] : [entry], new Date().toISOString());
  return accountEffect(holding, stored, after, accounts, asOf, name, link && { ...holding, cashAccountId: link.accountId, cashLinkFrom: link.from });
}

/** How many movements each account has, for "includes N investment movements". */
export function movementCounts(movements: readonly CashMovement[]): Map<ID, number> {
  const out = new Map<ID, number>();
  for (const m of movements) out.set(m.accountId, (out.get(m.accountId) ?? 0) + 1);
  return out;
}
