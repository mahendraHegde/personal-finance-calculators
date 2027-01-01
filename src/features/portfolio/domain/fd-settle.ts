// Settling a fixed deposit: the pure planning behind the Settle dialog and the store.
//
// Settling records a closing sale on the deposit, dated the day the money came out, for the
// amount paid out. The deposit becomes a closed position, so its gain stays in the returns
// (BUG-10), and it is archived, so it leaves net worth and the active list. The money then
// either lands in an account (withdraw: a new income entry, or one already recorded that the
// user links) or goes into new deposits (renew), with any rest paid into an account. Every
// entry made here is flagged out of the income and expense reports: the money moved, nobody
// earned it. The store applies a plan in one commit, so nothing is half done.

import { tryConvert, type CurrencyCode, type FxTable } from "../../../lib/money/currency";
import { daysBetweenIso, isoToDdmmyyyy } from "../../../lib/util/date";
import { hash53 } from "../../../lib/util/hash";
import { SHARED, type Account, type FdCompounding, type Holding, type HoldingEvent, type ID, type Owner, type Transaction } from "../model/types";
import { closingSale, fdValueOn, firstDepositDate, isValidIsoDate, lastDepositDate, unmarkedSale } from "./holdings";
import { isAssetAccount } from "./networth";
import { linkedAccountOn } from "./cash-link";

/** A sum that differs from another by at most this much is equal: the parts of a renewed
 *  payout may each be rounded to the cent. */
export const CENT_TOLERANCE = 0.01;

/** Which income entries on the account can be the deposit's money arriving: within `days` of
 *  the settle date, and between `low` and `high` times the expected amount. Banks deduct tax
 *  (TDS in India) from the interest, at 10% or 20% without a PAN. Interest is under half of a
 *  deposit's value for any term up to about ten years at 7%, so 20% of it takes at most 10% off
 *  the payout: 90% covers that. The 1% above covers the bank's own day count and rounding. A
 *  month either side covers a payout that took a while to arrive, or a settle date typed a few
 *  days off. */
export const CREDIT_MATCH = { days: 30, low: 0.9, high: 1.01 } as const;

/** Units of `to` for one unit of `from` in the table, 1 for the same currency, null without a
 *  usable rate. */
export function crossRate(from: CurrencyCode, to: CurrencyCode, fx: FxTable): number | null {
  if (from === to) return 1;
  const r = tryConvert({ amount: 1, currency: from }, to, fx);
  return r !== null && Number.isFinite(r) && r > 0 ? r : null;
}

/** The maturity date, when the deposit can be settled on it: a real date, today or before, and
 *  not before money was last added. Null otherwise, also when there is no maturity date. The
 *  Dashboard offers "Record maturity" only then, so its dialog always starts at that date. */
export function maturityToRecord(holding: Holding, events: readonly HoldingEvent[], today: string): string | null {
  const m = holding.fd?.maturityDate;
  const last = lastDepositDate(events);
  return m && isValidIsoDate(m) && m <= today && (!last || m >= last) ? m : null;
}

/** The settle date to suggest: the maturity date once it has passed, else today. */
export function defaultSettleDate(holding: Holding, events: readonly HoldingEvent[], today: string): string {
  return maturityToRecord(holding, events, today) ?? today;
}

/** Why `date` can't be the day the deposit was settled, or undefined when it can. */
export function settleDateError(date: string, events: readonly HoldingEvent[], today: string): string | undefined {
  if (!isValidIsoDate(date)) return "Enter the date (dd/mm/yyyy)";
  if (date > today) return "The date can't be in the future";
  const first = firstDepositDate(events);
  if (first && date < first) return `The deposit started on ${isoToDdmmyyyy(first)}`;
  const last = lastDepositDate(events);
  if (last && date < last) return `Money was last added on ${isoToDdmmyyyy(last)}`;
  return undefined;
}

/** The ids of account entries already tied to a deposit's closing sale. */
export function linkedTxnIds(allEvents: readonly HoldingEvent[]): Set<ID> {
  const out = new Set<ID>();
  for (const e of allEvents) if (e.type === "sell" && e.txnId) out.add(e.txnId);
  return out;
}

/** Income entries on `accountId` that look like the deposit's money arriving (see
 *  `CREDIT_MATCH`), closest amount first, then closest date. `expected` is in the account's
 *  currency. Entries left out of the balance, or already tied to another sale, never match;
 *  with `owner`, neither does an entry of another person (a shared one still does). */
export function creditCandidates(
  accountId: ID,
  transactions: readonly Transaction[],
  linked: ReadonlySet<ID>,
  date: string,
  expected: number,
  owner?: Owner,
): Transaction[] {
  if (!(expected > 0) || !isValidIsoDate(date)) return [];
  const lo = expected * CREDIT_MATCH.low;
  const hi = expected * CREDIT_MATCH.high;
  const days = (t: Transaction): number => Math.abs(daysBetweenIso(date, t.date));
  return transactions
    .filter(
      (t) =>
        t.accountId === accountId &&
        t.type === "income" &&
        !t.excludeFromBalance &&
        (owner === undefined || ownerMatches(t.personId, owner)) &&
        !linked.has(t.id) &&
        isValidIsoDate(t.date) &&
        t.amount >= lo &&
        t.amount <= hi &&
        days(t) <= CREDIT_MATCH.days,
    )
    .sort((a, b) => Math.abs(a.amount - expected) - Math.abs(b.amount - expected) || days(a) - days(b) || (a.id < b.id ? -1 : 1));
}

/** One new deposit opened with a renewed payout. */
export interface RenewDeposit {
  name: string;
  /** In the old deposit's currency. */
  amount: number;
  ratePct: number;
  compounding: FdCompounding;
  startDate: string;
  maturityDate: string;
}

/** What the user chose in the Settle dialog. `rate` is units of the account's currency for one
 *  unit of the deposit's (1 when they match). */
export type SettleRequest =
  | {
      mode: "withdraw";
      date: string;
      accountId: ID;
      /** What arrived, in the account's currency. */
      amount: number;
      rate: number;
      /** An income entry already on the account to tie the sale to, instead of a new one. */
      linkTxnId?: ID;
      note?: string;
    }
  | {
      mode: "renew";
      date: string;
      /** What the deposit paid out, in its own currency. */
      payout: number;
      deposits: RenewDeposit[];
      /** Where the part of the payout not put into new deposits went. */
      rest?: { accountId: ID; rate: number; note?: string };
    };

/** The records a settle reads, as they are now. */
export interface SettleContext {
  holding: Holding;
  /** This holding's events. */
  events: readonly HoldingEvent[];
  /** Every holding's events, to find entries already tied to a sale. */
  allEvents: readonly HoldingEvent[];
  accounts: readonly Account[];
  transactions: readonly Transaction[];
  today: string;
}

export type DepositErrors = Partial<Record<"name" | "amount" | "ratePct" | "startDate" | "maturityDate", string>>;

export interface SettleErrors {
  form?: string;
  date?: string;
  account?: string;
  amount?: string;
  rate?: string;
  link?: string;
  payout?: string;
  rest?: string;
  deposits?: DepositErrors[];
}

/** The part of a renewed payout not put into new deposits, in the deposit's currency; 0 when
 *  the parts add up to the payout within a cent. Negative when they add up to more. */
export function renewRest(payout: number, deposits: readonly Pick<RenewDeposit, "amount">[]): number {
  let sum = 0;
  for (const d of deposits) sum += Number.isFinite(d.amount) ? d.amount : 0;
  const rest = payout - sum;
  return Math.abs(rest) <= CENT_TOLERANCE ? 0 : rest;
}

/** The amount credited to the rest's account, in its currency, to the cent. */
export const restCredit = (rest: number, rate: number): number => Math.round(rest * rate * 100) / 100;

/** Problems with one new deposit of a renewal. */
export function depositErrors(d: RenewDeposit, settleDate: string, today: string): DepositErrors {
  const e: DepositErrors = {};
  if (!d.name.trim()) e.name = "Give the new deposit a name";
  if (!(Number.isFinite(d.amount) && d.amount > 0)) e.amount = "Enter the amount put in";
  if (!(Number.isFinite(d.ratePct) && d.ratePct > 0)) e.ratePct = "Enter the interest rate, e.g. 7.1";
  else if (d.ratePct > 100) e.ratePct = "Rate is a yearly percentage; over 100 looks like a typo";
  if (!isValidIsoDate(d.startDate)) e.startDate = "Enter the start date (dd/mm/yyyy)";
  else if (isValidIsoDate(settleDate) && d.startDate < settleDate) e.startDate = "It can't start before the old one was settled";
  else if (d.startDate > today) e.startDate = "The start date can't be in the future";
  if (!isValidIsoDate(d.maturityDate)) e.maturityDate = "Enter a tenure or maturity date";
  else if (isValidIsoDate(d.startDate) && d.maturityDate <= d.startDate) e.maturityDate = "Maturity must be after the start date";
  return e;
}

const accountError = (accounts: readonly Account[], id: ID): string | undefined => {
  const a = accounts.find((x) => x.id === id);
  if (!a) return "Choose an account";
  if (!isAssetAccount(a)) return "Choose a bank or other asset account, not a card or loan";
  return undefined;
};

/** Can an entry owned by `entry` hold the money of a deposit owned by `deposit`? The same
 *  person, or either side shared (a shared deposit can pay into one person's account). */
export const ownerMatches = (entry: Owner, deposit: Owner): boolean => entry === deposit || entry === SHARED || deposit === SHARED;

export const rateError = (rate: number, same: boolean): string | undefined => {
  if (same) return rate === 1 ? undefined : "The account is in the deposit's currency";
  return Number.isFinite(rate) && rate > 0 ? undefined : "Enter the exchange rate used";
};

/** Every problem with a settle request, by field. Empty when it can be applied. */
export function settleErrors(req: SettleRequest, ctx: SettleContext): SettleErrors {
  const { holding } = ctx;
  if (!holding.fd) return { form: "Only a fixed deposit can be settled" };
  if (holding.archived) return { form: "This fixed deposit is already settled" };
  const e: SettleErrors = {};
  const dateErr = settleDateError(req.date, ctx.events, ctx.today);
  if (dateErr) e.date = dateErr;

  // A deposit linked to an account (cash-link) pays into it through its sale: no entry is
  // written or tied, and a rest stays there.
  const cashLink = linkedAccountOn(holding, ctx.accounts, req.date);

  if (req.mode === "withdraw") {
    e.account =
      cashLink && req.accountId !== cashLink.id
        ? `This deposit is linked to ${cashLink.name}, so its payout goes there`
        : accountError(ctx.accounts, req.accountId);
    if (cashLink && req.linkTxnId !== undefined) e.link = "A linked deposit's payout counts from its sale, so there is no entry to tie";
    const account = ctx.accounts.find((a) => a.id === req.accountId);
    if (!(Number.isFinite(req.amount) && req.amount > 0)) e.amount = "Enter the amount that arrived";
    if (account) e.rate = rateError(req.rate, account.currency === holding.currency);
    if (req.linkTxnId !== undefined) {
      const t = ctx.transactions.find((x) => x.id === req.linkTxnId);
      if (!t || t.type !== "income" || t.accountId !== req.accountId || t.excludeFromBalance) {
        e.link = "That entry isn't an income entry on this account any more";
      } else if (!ownerMatches(t.personId, holding.personId)) e.link = "That entry belongs to someone else";
      else if (linkedTxnIds(ctx.allEvents).has(t.id)) e.link = "That entry is already tied to another deposit";
      else if (t.amount !== req.amount || t.date !== req.date) e.link = "The date and amount must be the entry's own";
    }
  } else {
    if (!(Number.isFinite(req.payout) && req.payout > 0)) e.payout = "Enter what the deposit paid out";
    if (req.deposits.length === 0) e.form = "Add at least one new deposit, or choose Withdrew";
    const each = req.deposits.map((d) => depositErrors(d, req.date, ctx.today));
    if (each.some((x) => Object.keys(x).length > 0)) e.deposits = each;
    if (!e.payout) {
      const rest = renewRest(req.payout, req.deposits);
      if (rest < 0) e.rest = "The new deposits add up to more than the payout";
      else if (rest > 0 && !cashLink) {
        if (!req.rest) e.rest = "Choose the account the rest went to";
        else {
          e.account = accountError(ctx.accounts, req.rest.accountId);
          const account = ctx.accounts.find((a) => a.id === req.rest?.accountId);
          if (account) e.rate = rateError(req.rest.rate, account.currency === holding.currency);
          // A rest that rounds to nothing in the account's currency would record a 0 entry.
          if (!e.rate && restCredit(rest, req.rest.rate) <= 0) {
            e.rest = "The rest is too small to record in that account's currency. Add it to a new deposit instead";
          }
        }
      }
    }
  }
  for (const k of Object.keys(e) as Array<keyof SettleErrors>) if (e[k] === undefined) delete e[k];
  return e;
}

/** The first problem in `e`, as a sentence, or undefined when there is none. */
export function firstSettleError(e: SettleErrors): string | undefined {
  const flat = [e.form, e.date, e.account, e.amount, e.rate, e.link, e.payout, e.rest];
  for (const d of e.deposits ?? []) flat.push(...Object.values(d));
  return flat.find((x) => x !== undefined);
}

/** What one settle writes. */
export interface SettlePlan {
  /** The deposit, archived. */
  holding: Holding;
  /** Its closing sale. */
  sale: HoldingEvent;
  /** Renew: the new deposits and their opening events. */
  newHoldings: Holding[];
  newEvents: HoldingEvent[];
  /** The account entry: a new one, or the linked one flagged out of the reports. */
  txn?: Transaction;
}

/** The ids of what settling the deposit `holdingId` writes, made from the deposit's own: two devices that
 *  record the same payout or renewal then write one record in two versions, which a merge compares, and
 *  not two that it keeps (BUG-130), as an opening does (BUG-03). The payout's entry and the entry for the
 *  rest of a renewal share one: a deposit pays into an account once. A new deposit has a hash of the old
 *  one's id, not the id, which would grow with every renewal of a renewed deposit. */
export const settledIds = (holdingId: ID, deposits = 0): { sale: ID; entry: ID; deposits: ID[] } => ({
  sale: `settled-${holdingId}`,
  entry: `payout-${holdingId}`,
  deposits: Array.from({ length: deposits }, (_, i) => `${renewedInto(holdingId)}${i + 1}`),
});
/** What the ids of the deposits that `holdingId` was renewed into start with. */
export const renewedInto = (holdingId: ID): string => `renewed-${hash53(holdingId)}-`;
/** The first two entries of a new deposit. */
export const firstEntryIds = (holdingId: ID): { opening: ID; value: ID } => ({ opening: `opening-${holdingId}`, value: `value-${holdingId}` });
/** Whether settling a deposit wrote the record `id`, on whichever device. */
export const isSettledId = (id: ID): boolean => /^(settled|payout|((opening|value)-)?renewed)-/.test(id);

export interface PlanTools {
  /** The id for a new record: `fixed` (`settledIds`), or a random one when that can't be used. */
  newId: (fixed: ID) => ID;
  /** ISO timestamp for createdAt / updatedAt. */
  now: string;
  author?: string;
}

/** The note on the closing sale of a deposit that was renewed. */
const RENEWED = "Renewed";
/** Whether a deposit's closing sale is of a renewal: an entry it names is then only the rest of its amount.
 *  Every version that ties a sale to an entry writes this note, no form shows it, and an edit keeps both. */
export const isRenewal = (sale: Pick<HoldingEvent, "note">): boolean => sale.note === RENEWED;

/** The records to write for `req`. Throws with the first problem when it can't be applied. */
export function planSettle(req: SettleRequest, ctx: SettleContext, tools: PlanTools): SettlePlan {
  const problem = firstSettleError(settleErrors(req, ctx));
  if (problem) throw new Error(problem);
  const { holding } = ctx;
  const cashLink = linkedAccountOn(holding, ctx.accounts, req.date);
  const archived: Holding = { ...holding, archived: true };
  const ids = settledIds(holding.id, req.mode === "renew" ? req.deposits.length : 0);
  const sale: HoldingEvent = {
    id: tools.newId(ids.sale),
    holdingId: holding.id,
    date: req.date,
    type: "sell",
    amount: 0,
    closes: true,
    createdAt: tools.now,
  };
  const newHoldings: Holding[] = [];
  const newEvents: HoldingEvent[] = [];
  let txn: Transaction | undefined;
  const credit = (accountId: ID, amount: number, rate: number, note: string): Transaction => {
    const account = ctx.accounts.find((a) => a.id === accountId)!;
    if (account.currency !== holding.currency) sale.received = { amount, currency: account.currency, rate };
    return {
      id: tools.newId(ids.entry),
      date: req.date,
      type: "income",
      accountId,
      personId: holding.personId, // the money belongs to the deposit's owner
      amount,
      // Always the account's currency: an entry in another one would corrupt its balance.
      currency: account.currency,
      note,
      excludeFromReports: true,
      updatedAt: tools.now,
      author: tools.author,
    };
  };

  if (req.mode === "withdraw") {
    const account = ctx.accounts.find((a) => a.id === req.accountId)!;
    const same = account.currency === holding.currency;
    sale.amount = same ? req.amount : req.amount / req.rate;
    sale.note = "Settled";
    // Linked: the sale itself puts the payout in the account (cash-link); no entry.
    if (cashLink) return { holding: archived, sale, newHoldings, newEvents };
    if (req.linkTxnId !== undefined) {
      const existing = ctx.transactions.find((t) => t.id === req.linkTxnId)!;
      if (!same) sale.received = { amount: existing.amount, currency: account.currency, rate: req.rate };
      txn = { ...existing, excludeFromReports: true, updatedAt: tools.now };
    } else {
      txn = credit(account.id, req.amount, same ? 1 : req.rate, req.note?.trim() || `FD settled: ${holding.name}`);
    }
  } else {
    sale.amount = req.payout;
    sale.note = RENEWED;
    for (const [i, d] of req.deposits.entries()) {
      const h: Holding = {
        id: tools.newId(ids.deposits[i]!),
        name: d.name.trim(),
        personId: holding.personId,
        accountId: holding.accountId,
        assetClass: holding.assetClass,
        currency: holding.currency,
        incomeMode: holding.incomeMode,
        fd: { ratePct: d.ratePct, compounding: d.compounding, maturityDate: d.maturityDate },
        // A linked deposit's renewals stay linked from the renewal day: the old one's payout
        // goes into the account through its sale, each new opening comes out of it, and any
        // rest simply stays there.
        ...(cashLink ? { cashAccountId: cashLink.id, cashLinkFrom: req.date } : {}),
      };
      newHoldings.push(h);
      const first = firstEntryIds(h.id);
      newEvents.push({ id: tools.newId(first.opening), holdingId: h.id, date: d.startDate, type: "opening", amount: d.amount, createdAt: tools.now });
      // Only an accumulating deposit's value accrues by itself (fdAccrualValuation). One that
      // pays its interest out is worth its principal, so it starts with a valuation of that,
      // or net worth would drop by the whole amount until one was typed in.
      if (holding.incomeMode !== "accumulating") {
        newEvents.push({ id: tools.newId(first.value), holdingId: h.id, date: d.startDate, type: "valuation", amount: d.amount, createdAt: tools.now });
      }
    }
    const rest = renewRest(req.payout, req.deposits);
    if (rest > 0 && req.rest && !cashLink) {
      const account = ctx.accounts.find((a) => a.id === req.rest?.accountId)!;
      const rate = account.currency === holding.currency ? 1 : req.rest.rate;
      txn = credit(account.id, restCredit(rest, rate), rate, req.rest.note?.trim() || `FD renewed: ${holding.name} (rest)`);
    }
  }
  if (txn) sale.txnId = txn.id;
  return { holding: archived, sale, newHoldings, newEvents, txn };
}

// --- Repair: deposits settled before settling recorded a sale -----------------------------

/** A settled deposit with no settlement sale on record, and the sale to suggest for it. */
export interface RepairCandidate {
  holding: Holding;
  /** The deposit's last sale when nothing marks it as the settlement (`unmarkedSale`). Either
   *  it was the settlement and a device with an older version of the app dropped the mark (the
   *  repair marks it), or it was a part withdrawal and the settlement was never recorded (the
   *  repair adds one after it, from `txn`, `date`, `rate` and `amount`). The user decides. */
  sale?: HoldingEvent;
  /** The "FD settled: <name>" entry its money most likely arrived as, when one is found. */
  txn?: Transaction;
  /** Suggested sale date: with an entry, the maturity date when the entry came on or after it
   *  (the old settle dated the entry the day it was pressed), else the entry's date; without
   *  one, the maturity date once passed, else today. */
  date: string;
  /** Units of the entry's account currency for one unit of the deposit's, from that day's
   *  table: 1 for the same currency, null when no rate is known. Only with `txn`. */
  rate?: number | null;
  /** Suggested sale amount in the deposit's currency, null when it can't be worked out. */
  amount: number | null;
}

/** The latest sale date on record, if any. */
function lastSaleDate(events: readonly HoldingEvent[]): string | undefined {
  let d: string | undefined;
  for (const e of events) if (e.type === "sell" && (d === undefined || e.date > d)) d = e.date;
  return d;
}

/** Why `date` can't be the date of a settlement sale added by the repair: as for settling, and
 *  not before a sale already on record (a part withdrawal stays before the settlement). */
export function repairDateError(date: string, events: readonly HoldingEvent[], today: string): string | undefined {
  const err = settleDateError(date, events, today);
  if (err) return err;
  const sold = lastSaleDate(events);
  return sold && date < sold ? `There's a sale on ${isoToDdmmyyyy(sold)}, so the settlement can't come before it` : undefined;
}

/** The repair's suggested sale date without an entry: as for settling, moved up to the last
 *  sale on record when that is later. */
export function defaultRepairDate(holding: Holding, events: readonly HoldingEvent[], today: string): string {
  const d = defaultSettleDate(holding, events, today);
  const sold = lastSaleDate(events);
  return sold && sold > d && sold <= today ? sold : d;
}

/** Settled (archived) deposits with no closing sale (`closingSale`: no sale marked `closes`, or money put back in after it), oldest
 *  maturity first, each matched to at most one "FD settled: <name>" income entry with the same
 *  owner that no other sale (or earlier candidate) has taken, the one dated closest to the
 *  maturity date. */
export function repairCandidates(
  holdings: readonly Holding[],
  eventsByHolding: ReadonlyMap<string, readonly HoldingEvent[]>,
  transactions: readonly Transaction[],
  accounts: readonly Account[],
  allEvents: readonly HoldingEvent[],
  today: string,
  fxAt: (date: string) => FxTable,
): RepairCandidate[] {
  const taken = linkedTxnIds(allEvents);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const settled = holdings
    .filter((h) => h.fd && h.archived && !closingSale(eventsByHolding.get(h.id) ?? []))
    .sort((a, b) => (a.fd?.maturityDate ?? "").localeCompare(b.fd?.maturityDate ?? "") || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  const out: RepairCandidate[] = [];
  for (const h of settled) {
    const events = eventsByHolding.get(h.id) ?? [];
    const sale = unmarkedSale(events);
    const target = h.fd?.maturityDate && isValidIsoDate(h.fd.maturityDate) ? h.fd.maturityDate : today;
    const note = `FD settled: ${h.name}`;
    const matches = transactions
      .filter(
        (t) =>
          t.type === "income" &&
          (t.note ?? "").trim() === note &&
          t.personId === h.personId &&
          !t.excludeFromBalance &&
          !taken.has(t.id) &&
          byId.has(t.accountId) &&
          repairDateError(t.date, events, today) === undefined,
      )
      .sort((a, b) => Math.abs(daysBetweenIso(target, a.date)) - Math.abs(daysBetweenIso(target, b.date)) || (a.id < b.id ? -1 : 1));
    const txn = matches[0];
    if (txn) {
      taken.add(txn.id);
      const rate = crossRate(h.currency, byId.get(txn.accountId)!.currency, fxAt(txn.date));
      const m = h.fd?.maturityDate;
      const date = m && isValidIsoDate(m) && m <= txn.date && repairDateError(m, events, today) === undefined ? m : txn.date;
      out.push({ holding: h, sale, txn, date, rate, amount: rate === null ? null : rate === 1 ? txn.amount : txn.amount / rate });
    } else {
      const date = defaultRepairDate(h, events, today);
      out.push({ holding: h, sale, date, amount: fdValueOn(h, events, date) });
    }
  }
  return out;
}

/** The sale the user confirmed for a settled deposit with none. With `txnId` the amount comes
 *  from that entry (`rate` converts it) and the date is on or before the entry's; without, both
 *  are the user's. */
export interface RepairRequest {
  date: string;
  /** In the deposit's currency; ignored when `txnId` is set. */
  amount: number;
  txnId?: ID;
  /** Units of the entry's account currency for one unit of the deposit's; with `txnId` only. */
  rate?: number;
  /** Without `txnId`, for a deposit linked to an account on `date` (`repairLinkedAccount`): true
   *  when the payout is already on record (an entry under another note, or new deposits added by
   *  hand), so the sale moves nothing in that account; false puts the payout into it. */
  cashElsewhere?: boolean;
}

/** The account a sale added by the repair on `date` would pay into through the holding's cash
 *  link, when it has one that day. A sale tied to an entry moves nothing there either way. */
export function repairLinkedAccount(holding: Holding, accounts: readonly Account[], date: string): Account | undefined {
  return isValidIsoDate(date) ? linkedAccountOn(holding, accounts, date) : undefined;
}

/** Why `req` can't be recorded as the sale of a settled deposit, or undefined when it can. */
export function repairError(req: RepairRequest, ctx: SettleContext): string | undefined {
  const { holding } = ctx;
  if (!holding.fd) return "Only a fixed deposit can have a settle sale";
  if (!holding.archived) return "This fixed deposit isn't settled; use Settle FD instead";
  // The closing sale, not any sale marked `closes`: one followed by money put back in no longer ends it.
  if (closingSale(ctx.events)) return "This deposit already has a settlement sale";
  if (req.txnId !== undefined) {
    const t = ctx.transactions.find((x) => x.id === req.txnId);
    if (!t || t.type !== "income" || t.excludeFromBalance) return "That entry isn't there any more";
    if (!ownerMatches(t.personId, holding.personId)) return "That entry belongs to someone else";
    if (linkedTxnIds(ctx.allEvents).has(t.id)) return "That entry is already tied to another deposit";
    const account = ctx.accounts.find((a) => a.id === t.accountId);
    if (!account) return "That entry's account isn't there any more";
    const dateErr = repairDateError(req.date, ctx.events, ctx.today);
    if (dateErr) return dateErr;
    if (req.date > t.date) return "The sale can't come after the money arrived";
    if (!(t.amount > 0)) return "That entry has no amount";
    return rateError(req.rate ?? Number.NaN, account.currency === holding.currency);
  }
  const dateErr = repairDateError(req.date, ctx.events, ctx.today);
  if (dateErr) return dateErr;
  if (!(Number.isFinite(req.amount) && req.amount > 0)) return "Enter the amount it paid out";
  return undefined;
}

/** Why a sale can't be marked as the one that settled the deposit, or undefined. */
export function markSaleError(holding: Holding, events: readonly HoldingEvent[], saleId: ID): string | undefined {
  if (!holding.fd || !holding.archived) return "Only a settled fixed deposit's sale can be marked";
  const sale = unmarkedSale(events);
  if (!sale || sale.id !== saleId) return "That sale isn't the deposit's last one any more";
  return undefined;
}

/** The account the sale `saleId` pays into through the holding's cash link, when it has no entry
 *  and the link counts on its day: marking it then asks whether its money is on record elsewhere. */
export function markSaleLinkedAccount(holding: Holding, events: readonly HoldingEvent[], saleId: ID, accounts: readonly Account[]): Account | undefined {
  const sale = events.find((e) => e.id === saleId);
  return sale && !sale.txnId ? repairLinkedAccount(holding, accounts, sale.date) : undefined;
}

/** The sale marked as the one that settled the deposit (`closes`), for a confirmed repair.
 *  `cash` answers, for a sale paying into a linked account (markSaleLinkedAccount), whether its
 *  money is already on record elsewhere: an older copy that dropped the mark drops
 *  `cashElsewhere` too. Without it the sale keeps what it has. Throws with the problem when it
 *  can't be marked. */
export function planMarkSale(
  holding: Holding,
  events: readonly HoldingEvent[],
  saleId: ID,
  cash?: { accounts: readonly Account[]; elsewhere: boolean },
): HoldingEvent {
  const problem = markSaleError(holding, events, saleId);
  if (problem) throw new Error(problem);
  const sale: HoldingEvent = { ...events.find((e) => e.id === saleId)!, closes: true };
  if (cash && markSaleLinkedAccount(holding, events, saleId, cash.accounts)) {
    if (cash.elsewhere) sale.cashElsewhere = true;
    else delete sale.cashElsewhere;
  }
  return sale;
}

/** The sale (and the linked entry, flagged out of the reports) for a confirmed repair. Throws
 *  with the problem when it can't be recorded. */
export function planRepairSale(req: RepairRequest, ctx: SettleContext, tools: PlanTools): { sale: HoldingEvent; txn?: Transaction } {
  const problem = repairError(req, ctx);
  if (problem) throw new Error(problem);
  const sale: HoldingEvent = {
    id: tools.newId(settledIds(ctx.holding.id).sale),
    holdingId: ctx.holding.id,
    date: req.date,
    type: "sell",
    amount: req.amount,
    closes: true,
    note: "Settled",
    createdAt: tools.now,
  };
  if (req.txnId === undefined) {
    if (req.cashElsewhere && repairLinkedAccount(ctx.holding, ctx.accounts, req.date)) sale.cashElsewhere = true;
    return { sale };
  }
  const t = ctx.transactions.find((x) => x.id === req.txnId)!;
  const account = ctx.accounts.find((a) => a.id === t.accountId)!;
  const same = account.currency === ctx.holding.currency;
  const rate = same ? 1 : req.rate!;
  sale.amount = same ? t.amount : t.amount / rate;
  sale.txnId = t.id;
  if (!same) sale.received = { amount: t.amount, currency: account.currency, rate };
  const txn = t.excludeFromReports ? undefined : { ...t, excludeFromReports: true, updatedAt: tools.now };
  return { sale, txn };
}
