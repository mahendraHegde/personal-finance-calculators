// Credit-card statement auto-pay (opt-in, per card). We DON'T invent a new kind
// of record: a statement payment is just a `transfer` (payer → card), the same
// shape a user would enter by hand. This module derives the SET of transfers that
// *should* exist from each card's AutopayTerms, the payments already recorded and
// its real transactions; the store reconciles the stored transfers to match
// (create / update / delete by id). So the ledger, reports, and the
// savings-interest engine all see ordinary transfers with no special-casing.
//
// A payment once recorded is history (BUG-11): a change of settings (auto-pay off,
// card archived, another paying account, statement or due day) never deletes it,
// moves it to another account or re-dates it. The settings in force apply only to
// statements after the last recorded payment, and to an older one that owes something
// now, as when a file imported later brings its charges, if the payments next to it
// were made under them (BUG-93). By itself such a payment is only ever a part of what is
// paid anyway: every payment made by now still has something to pay after it, all of them
// together pay the same, and no entry looks like that payment already (`doubtOf`). When none of
// them has anything left to pay, the statement is a new one, and no entry counts (BUG-28). An import
// that brings the statement's purchases, or has its payment, makes it as the bank did: the
// review shows the balances, and asks when an entry looks like that payment. A recorded
// payment's amount still follows the card's real transactions (a charge or refund entered
// later), and it goes only when its statement owes nothing at all. One that a file of the
// paying account has too is what was really paid: it keeps its amount and stays, unless the
// file's row is an entry too.
//
// The payoff amount is the statement balance AS OF THE CLOSING DATE — not the
// card's live balance — so charges made after the statement closed (next cycle's)
// aren't paid early, and the payer's cash keeps earning interest until the due
// date. Netting across cycles uses an explicit running total of prior payoffs
// (NOT the payoff dates), so a due date that lands after the next statement closes
// (e.g. "pay the 15th of the next month") can't double-pay.
//
// What a transfer from an account in another currency brings is part of the statement, so it has to
// be the same on every device: a transfer that doesn't say what arrived gets that amount saved with
// the payment (`withArrived`, BUG-162). Until it has one (there is no rate for it here), the payments
// that are recorded for the card stay as they are.

import { roundCents, tryConvert, type FxTable } from "../../../lib/money/currency";
import { writtenByApp } from "../../../lib/sync/merge";
import { daysBetweenIso, isoFromParts } from "../../../lib/util/date";
import { TWIN_DAYS } from "./balance-checks";
import { isValidIsoDate } from "./holdings";
import type { Account, AutopayTerms, ID, Transaction } from "../model/types";
import { SHARED } from "../model/types";
import { importTxnIdPrefix } from "./import/matches";
import { accountTxnDelta } from "./networth";

/** Deterministic id for a card's payoff of the cycle closing on `closeDate`. Stable
 *  across devices (same cycle → same id → sync merges to one) and across reconciles
 *  (idempotent). The prefix marks a transaction as autopay-managed.
 *
 *  ⚠️ PERSISTED SCHEMA CONTRACT — treat this format like a DB migration. Everything
 *  hangs on two invariants: (a) this `autopay:{cardId}:{closeDate}` shape never
 *  changes, and (b) no hand-entered transaction id ever starts with `autopay:`.
 *  Change the format and every existing autopay transfer is orphaned under its old
 *  id on EVERY synced device — reconcile deletes each old-id row and recreates it
 *  under the new id, churning versions and briefly double-counting money-moving
 *  rows. Reuse the prefix for a second managed family and `isAutopayTransaction`
 *  will sweep those too. */
const AUTOPAY_PREFIX = "autopay:";
export function autopayId(cardId: ID, closeDate: string): string {
  return `${AUTOPAY_PREFIX}${cardId}:${closeDate}`;
}
export function isAutopayTransaction(t: Pick<Transaction, "id">): boolean {
  return t.id.startsWith(AUTOPAY_PREFIX);
}
/** The card and the statement's closing date an auto-pay id names, or undefined when it
 *  doesn't parse (`autopay:{cardId}:{closeDate}`; a card id may itself contain ":"). */
export function parseAutopayId(id: string): { cardId: ID; close: string } | undefined {
  if (!id.startsWith(AUTOPAY_PREFIX)) return undefined;
  const rest = id.slice(AUTOPAY_PREFIX.length);
  const cut = rest.lastIndexOf(":");
  if (cut <= 0) return undefined;
  const close = rest.slice(cut + 1);
  return isValidIsoDate(close) ? { cardId: rest.slice(0, cut), close } : undefined;
}

/** A payment auto-pay manages and brings up to date on every pass (`desiredAutopayTransfers`): an
 *  id that parses, and a transfer dated on a real day into the card its id names. Any other row
 *  with the prefix is left exactly as stored. */
export function isWorkedOutPayment(t: Pick<Transaction, "id" | "type" | "transferToAccountId" | "date">): boolean {
  const named = parseAutopayId(t.id);
  return named !== undefined && t.type === "transfer" && String(t.transferToAccountId) === named.cardId && isValidIsoDate(t.date);
}

/** A row of an imported file of the paying account was found to be this payment (`importedAs`), so its
 *  amount is what was really paid: it no longer follows the card's charges, and the payment stays. A
 *  row of the card's own file doesn't say which account paid, so with only that one it can still be
 *  replaced by a payment entered by hand. */
export const inPayersFile = (t: Pick<Transaction, "accountId" | "importedAs">): boolean => t.importedAs?.some((id) => id.startsWith(importTxnIdPrefix(t.accountId))) === true;

/** The fields of such a payment that the next pass writes again from the card's own charges (or it
 *  deletes the payment, when its statement owes nothing). Its date and paying account are history
 *  and are kept as they are. */
export const AUTOPAY_WORKED_OUT: ReadonlySet<string> = new Set(["amount", "currency"]);

/** Sorts before any real ISO date, so an opening balance with no explicit date is
 *  counted from the very start of the prefix-sum (not skipped). */
const EPOCH_SENTINEL = "0000-01-01";

interface Cycle {
  /** ISO date the statement closes. */
  close: string;
  /** ISO date payment is due (always strictly after `close`). */
  due: string;
}

/** The month after (year, month 1-12), rolling the year over at December. */
function nextMonth(year: number, month: number): [number, number] {
  return month >= 12 ? [year + 1, 1] : [year, month + 1];
}

/** Billing cycles whose statement has CLOSED (close in [since, asOf]), one per
 *  month, OLDEST FIRST. Day-of-month clamps to each month's length; the due date is
 *  pushed a month when it would otherwise fall on/before the close. Note this does
 *  NOT filter by due date — a closed statement not yet due is still returned (the
 *  store decides when to materialise it); that decoupling keeps the "should this
 *  payoff exist" decision independent of any one device's clock. */
function closedCycles(terms: AutopayTerms, asOf: string): Cycle[] {
  const sDay = terms.statementDay;
  const dDay = terms.dueDay;
  // Defensive: config from imported/older data might be out of range or malformed.
  // Bad days/months would flow into isoFromParts → Date.UTC(NaN) → a thrown
  // RangeError, so bail to "no cycles" instead.
  if (!Number.isInteger(sDay) || sDay < 1 || sDay > 31) return [];
  if (!Number.isInteger(dDay) || dDay < 1 || dDay > 31) return [];
  const [sy, sm] = terms.since.slice(0, 7).split("-").map(Number);
  const [ay, am] = asOf.slice(0, 7).split("-").map(Number);
  if (![sy, sm, ay, am].every(Number.isFinite)) return [];

  const out: Cycle[] = [];
  let y = sy;
  let m = sm;
  // The 1200-month cap is a pathological-input backstop, never hit in practice.
  for (let guard = 0; guard < 1200; guard++) {
    if (y > ay || (y === ay && m > am)) break;
    const close = isoFromParts(y, m, sDay);
    const [dueY, dueM] = terms.dueNextMonth ? nextMonth(y, m) : [y, m];
    let due = isoFromParts(dueY, dueM, dDay);
    // A due date on/before the close is impossible — roll it a month on.
    if (due <= close) {
      const [ny, nm] = nextMonth(dueY, dueM);
      due = isoFromParts(ny, nm, dDay);
    }
    if (close >= terms.since && close <= asOf) out.push({ close, due });
    [y, m] = nextMonth(y, m);
  }
  return out;
}

/** What an import, or the undo of one, knows about payments for older statements besides the entries. */
export interface AutopayHints {
  /** Payments that were made, by id: a file has them, or they were there before. They count as recorded. */
  known?: ReadonlySet<ID>;
  /** The import's entries that weren't counted before, by id. */
  added?: ReadonlySet<ID>;
  /** Its rows for payments into a card that are left out because auto-pay records them. */
  left?: readonly Transaction[];
}

/** Why an older statement's payment isn't made by itself. */
export interface AutopayDoubt {
  /** The import brings the statement's purchases or has its payment, so only `alike` speaks against it. */
  brought: boolean;
  /** The entries that can be that payment: one of its amount, or transfers that come to it. */
  alike: readonly Transaction[];
}

/**
 * The transfers that SHOULD exist for every card: the payments already recorded
 * (history, kept with their paying account and date, the amount brought up to date),
 * then, while auto-pay is on, one per other CLOSED billing cycle that owes something
 * (before the last recorded payment only when nothing speaks against it: see the top), moving that cycle's
 * statement balance from the payer to the card, dated at the due date. Deterministic from the stored rows,
 * the card's config and its REAL (non-autopay) transactions.
 *
 * The card's balance at each cycle close is a single O(deltas) prefix-sum over the
 * card's own transactions (reusing `accountTxnDelta` for the sign rules) — NOT a
 * per-cycle full-ledger scan — so cost is linear in the ledger, not (cycles ×
 * ledger), which matters as history grows over years.
 *
 * `owed(cycle) = max(0, -(realBalanceAtClose + priorPaid))`, where `priorPaid` is
 * the running sum of earlier cycles' payoffs, recorded ones included. Using a
 * running total (rather than the payoffs' dates) is what makes multi-cycle netting
 * correct even when a payoff is due after the next statement closes, and what stops
 * a statement being paid twice when auto-pay is turned on again after payments were
 * kept. A cycle owing nothing generates no transfer (a recorded one owing nothing
 * goes). `updatedAt` is blank for a new one: the store stamps it on persist and
 * ignores it when diffing. New payments are skipped for cards with no config /
 * archived / a missing / different-currency / self-referential payer (a transfer
 * can't be mis-scaled or self-paid); their recorded payments stay. A managed row
 * whose id doesn't parse, or that doesn't pay its own card, is returned unchanged.
 *
 * `replaces`: asked for each payment, a card's oldest first, which of `transactions` it takes the
 * place of. Those don't count in the statements after it, as if they weren't there. A payment with a
 * `doubt` is made only when this returns a list, which can be empty.
 */
export function desiredAutopayTransfers(
  accounts: Account[],
  transactions: Transaction[],
  asOf: string,
  fx?: FxTable,
  replaces?: (payment: Transaction, close: string, doubt: AutopayDoubt | undefined) => readonly Transaction[] | undefined,
  { known, added, left }: AutopayHints = {},
): Transaction[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const real = transactions.filter((t) => !isAutopayTransaction(t));
  const out: Transaction[] = [];
  // The payments already recorded, by card, oldest statement first.
  const recorded = new Map<ID, { close: string; t: Transaction }[]>();
  // Ids held by stored rows: a new payment never takes one, or the reconcile would write over a row
  // this function promises to leave alone, or over a payment of card 5 for card "5", and back again.
  const taken = new Set<string>();
  /** Cards with a transfer that doesn't say what arrived. */
  const unsaid = new Set<ID>();
  for (const t of transactions) {
    if (!isAutopayTransaction(t)) {
      const to = t.type === "transfer" && t.transferToAccountId !== undefined ? byId.get(t.transferToAccountId) : undefined;
      if (to && noneSaved(t, to)) unsaid.add(to.id);
      continue;
    }
    taken.add(t.id);
    const named = parseAutopayId(t.id);
    const cardId = t.transferToAccountId; // not the text in the id: a card's id may be a number (BUG-29)
    if (!named || cardId === undefined || !isWorkedOutPayment(t)) {
      out.push(t); // not ours to judge: left exactly as stored
      continue;
    }
    const list = recorded.get(cardId);
    if (list) list.push({ close: named.close, t });
    else recorded.set(cardId, [{ close: named.close, t }]);
  }

  // The rows that a payment stands for can be entries too, as another device imported them (`sureDoubles`
  // lists the two). The payment then goes when its statement owes nothing: the money is in those entries. With
  // anything owed it stays as it was paid, or both would count and not be listed. With `replaces` such an
  // entry can be one that the payment takes the place of.
  const ids = new Set(replaces ? [] : transactions.map((t) => t.id));
  const goes = (t: Transaction, owed: number): boolean => owed <= 0 && t.importedAs!.every((id) => ids.has(id));

  const knownOf = new Map<string, string[]>();
  for (const id of known ?? []) {
    const named = parseAutopayId(id);
    if (named) knownOf.set(String(named.cardId), [...(knownOf.get(String(named.cardId)) ?? []), named.close]);
  }

  const replaced = new Set<Transaction>();
  /** Entries that already speak against a payment: they don't against the next one. */
  const spokenFor = new Set<Transaction>();
  for (const card of accounts) {
    const history = (recorded.get(card.id) ?? []).sort((a, b) => (a.close < b.close ? -1 : a.close > b.close ? 1 : 0));
    // The last statement with a payment, recorded or known.
    const lastClose = [...history.map((h) => h.close), ...(knownOf.get(String(card.id)) ?? [])].reduce<string | undefined>((m, c) => (m === undefined || c > m ? c : m), undefined);
    // The latest date a recorded payment fell on: a new one never falls on or before it, so after
    // a statement day change the first new statement can't be paid back in the past (its money is
    // carried to the next one by the running total).
    const lastDue = history.reduce<string | undefined>((m, h) => (m === undefined || h.t.date > m ? h.t.date : m), undefined);
    const terms = card.autopay;
    const payer = terms ? byId.get(terms.fromAccountId) : undefined;
    const closed = terms && canPay(card, payer) ? closedCycles(terms, asOf) : [];
    // A statement before the last recorded payment gets one of its own when it owes something now, as a
    // file imported after a newer one brings its charges (BUG-93). Not when the payments next to it
    // were made under other settings.
    const dueOf = new Map(closed.map((c) => [c.close, c.due]));
    const asNow = (h: { close: string; t: Transaction } | undefined): boolean => h === undefined || (h.t.accountId === payer?.id && dueOf.get(h.close) === h.t.date);
    const fresh = closed.filter((c) => {
      if (taken.has(autopayId(card.id, c.close))) return false;
      if (lastClose === undefined) return true;
      if (c.close > lastClose) return lastDue === undefined || c.due > lastDue;
      const before = history.filter((h) => h.close < c.close).length;
      return asNow(history[before - 1]) && asNow(history[before]);
    });
    const cycles: { close: string; due: string; kept?: Transaction }[] = [
      ...history.map((h) => ({ close: h.close, due: h.t.date, kept: h.t })),
      ...fresh,
    ].sort((a, b) => (a.close < b.close ? -1 : 1));
    if (cycles.length === 0) continue;

    // Build the card's dated balance changes once (opening balance + every real
    // transaction that touches it), then sweep them against the ascending cycle
    // closes to get the balance at each close in one linear pass.
    const deltas: { date: string; amt: number; t?: Transaction }[] = [];
    if (card.openingBalance) {
      deltas.push({ date: card.openingBalanceDate ?? EPOCH_SENTINEL, amt: card.openingBalance });
    }
    for (const t of real) {
      const d = accountTxnDelta(t, card, fx);
      if (d !== 0) deltas.push({ date: t.date, amt: d, t });
    }
    deltas.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    // At each close: the card's balance without auto-pay's payments, how much of it the import at hand brings,
    // and how many of `deltas` are in it.
    const balances: number[] = [];
    const news: number[] = [];
    const upTo: number[] = [];
    const isNew = (t: Transaction | undefined): boolean => t !== undefined && added !== undefined && added.has(t.id);
    let [running, brought] = [0, 0];
    let i = 0;
    for (const { close } of cycles) {
      for (; i < deltas.length && deltas[i].date <= close; i++) {
        const { amt, t } = deltas[i];
        if (t && replaced.has(t)) continue; // it paid another card
        running += amt;
        if (isNew(t)) brought += amt;
      }
      balances.push(running);
      news.push(brought);
      upTo.push(i);
    }
    // What statement `k` still owes when `paid` was paid for those before it: the debt at its close, less that.
    // To the cent, so tiny float residue in the summed balance doesn't churn the reconcile diff.
    const owes = (k: number, paid: number): number => roundCents(Math.max(0, -(balances[k] + paid)));
    /** The amount of a recorded payment that isn't worked out again: a file of the paying account has it, so it
     *  was really paid, or what the card owed can't be said (`noneSaved`). */
    const fixed = (kept: Transaction | undefined, owed: number): number | undefined =>
      kept && (unsaid.has(card.id) || (inPayersFile(kept) && !goes(kept, owed))) ? kept.amount : undefined;
    const isOlder = (k: number): boolean => !cycles[k].kept && lastClose !== undefined && cycles[k].close < lastClose;
    const isKnown = (k: number): boolean => known !== undefined && known.has(autopayId(card.id, cycles[k].close));
    /** The payments made by `asOf` for the statements after `k`, with `paid` paid so far: how many have something
     *  to pay, and all that is paid by then, with what is still owed. */
    const rest = (k: number, paid: number): { made: number; all: number } => {
      let [made, sum, last] = [0, paid, k];
      for (let j = k + 1; j < cycles.length && (cycles[j].close <= lastClose! || cycles[j].due <= asOf); j++) {
        if (isOlder(j) && !isKnown(j)) continue;
        const owed = owes(j, sum);
        const amount = fixed(cycles[j].kept, owed) ?? owed;
        if (amount > 0) made++;
        sum += amount;
        last = j;
      }
      return { made, all: sum + owes(last, sum) };
    };
    /** Whether the import at hand brings older statement `k`: what it owes, or all of its purchases. */
    const brings = (k: number, paid: number): boolean => {
      if (!added?.size) return false;
      if (roundCents(balances[k] - news[k] + paid) >= 0) return true;
      const bought = deltas.slice(k > 0 ? upTo[k - 1] : 0, upTo[k]).filter((d) => d.amt < 0);
      return bought.length > 0 && bought.every((d) => isNew(d.t));
    };
    /** What speaks against a payment of the `owed` that older statement `k` still owes (see the top). */
    const doubtOf = (k: number, paid: number, owed: number): AutopayDoubt | undefined => {
      const without = rest(k, paid);
      if (without.made === 0) return undefined; // every one after it goes, so it is a new one
      const { due } = cycles[k];
      const brought = brings(k, paid) || !!left?.some((t) => t.accountId === card.id && roundCents(t.amount) === owed && Math.abs(daysBetweenIso(t.date, due)) <= TWIN_DAYS);
      if (!brought) {
        const beside = rest(k, paid + owed);
        if (beside.made < without.made || roundCents(beside.all - without.all) !== 0) return { brought, alike: [] };
      }
      // An entry for that amount, or transfers that come to it, until the first statement closed after the due
      // date: that can be how it was paid. Other money that came in, as for something returned, says nothing.
      const until = closed.find((c) => c.close >= due)?.close ?? asOf;
      const sent: Transaction[] = [];
      let sum = 0;
      for (let j = upTo[k]; j < deltas.length && deltas[j].date <= until; j++) {
        const { amt, t } = deltas[j];
        if (amt <= 0 || !t || replaced.has(t) || spokenFor.has(t)) continue;
        if (roundCents(amt) === owed) return { brought, alike: [t] };
        if (t.type !== "transfer") continue;
        sent.push(t);
        sum += amt;
      }
      return roundCents(sum) >= owed ? { brought, alike: sent } : undefined;
    };

    let priorPaid = 0;
    for (const [k, { close, due, kept }] of cycles.entries()) {
      const owed = owes(k, priorPaid);
      const amount = fixed(kept, owed);
      if (amount === undefined && owed <= 0) continue;
      if (!kept && !payer) continue;
      const payment: Transaction =
        kept && amount !== undefined
          ? kept
          : kept
            ? // The amount (and the card's currency, which the statement is in) follow the statement;
              // the date and the account it was paid from are history.
              { ...kept, amount: owed, currency: card.currency }
            : {
                id: autopayId(card.id, close),
                date: due,
                type: "transfer",
                accountId: payer!.id,
                transferToAccountId: card.id,
                personId: SHARED, // like manual transfers; net worth by person credits each leg to its account's owner
                amount: owed,
                currency: card.currency,
                note: "Statement auto-pay",
                updatedAt: "",
              };
      const against = isOlder(k) ? doubtOf(k, priorPaid, owed) : undefined;
      for (const t of against?.alike ?? []) spokenFor.add(t);
      const doubt = isKnown(k) ? undefined : against;
      const rows = replaces?.(payment, close, doubt);
      if (doubt && !rows) continue;
      out.push(payment);
      priorPaid += amount ?? owed;
      for (const t of rows ?? []) {
        replaced.add(t);
        const amt = accountTxnDelta(t, card, fx);
        for (let j = k + 1; amt !== 0 && j < cycles.length; j++) if (cycles[j].close >= t.date) balances[j] -= amt;
      }
    }
  }
  return out;
}

/** The payments that auto-pay changes for a card when its entries become `now`, by what it wants before and after (one
 *  of the two is missing when it is new, or gone), each with the last day of its statement. Of those that aren't
 *  recorded yet only the ones due by `asOf`, as only those are made (`planAutopayReconcile`). `was` and `now`: the card
 *  and everything booked on it, its payments too. */
export function paymentsChanged(was: CardBook, now: CardBook, payers: readonly Account[], asOf: string, fx?: FxTable): { close: string; was?: Transaction; now?: Transaction }[] {
  const made = new Set(was.entries.map((t) => t.id));
  const [before, after] = [was, now].map(
    ({ card, entries }) =>
      new Map(
        desiredAutopayTransfers([card, ...payers.filter((a) => a.id !== card.id)], entries, asOf, fx)
          .filter((t) => isWorkedOutPayment(t) && t.transferToAccountId === card.id && (t.date <= asOf || made.has(t.id)))
          .map((t) => [t.id, t]),
      ),
  ) as [Map<ID, Transaction>, Map<ID, Transaction>];
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const [a, b] = [before.get(id), after.get(id)];
    return a?.amount === b?.amount ? [] : [{ close: parseAutopayId(id)!.close, was: a, now: b }];
  });
}
/** A card with everything booked on it. */
export interface CardBook {
  card: Account;
  entries: Transaction[];
}

/** Does the amount that this transfer brings to the card have to be worked out, from the rates of the device? */
const noneSaved = (t: Transaction, card: Account): boolean =>
  t.type === "transfer" && t.transferToAccountId === card.id && t.currency !== card.currency && !t.excludeFromBalance && !Number.isFinite(t.transferToAmount);

/**
 * `transactions` with the amount that arrived on each transfer that doesn't have one, from an account in another
 * currency into a card whose payments are worked out (BUG-162). Two devices with rates of their own took turns in
 * correcting such a payment. The rate is that of the transfer's day, as the card's balance shows it, so that figure
 * stays the same to the cent. Returns `transactions` itself when there is none, or no rate. `at`: the time of the
 * write, which has to be the one that brings the payments up to date.
 */
export function withArrived(accounts: readonly Account[], transactions: Transaction[], asOf: string, fxAt: (date: string) => FxTable, at: string): Transaction[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const cardOf = (t: Transaction): Account | undefined => {
    const card = t.type === "transfer" && t.transferToAccountId !== undefined ? byId.get(t.transferToAccountId) : undefined;
    return card && noneSaved(t, card) && !isAutopayTransaction(t) && byId.get(t.accountId)?.currency === t.currency ? card : undefined;
  };
  if (!transactions.some(cardOf)) return transactions;
  const paid = new Set(transactions.filter((t) => isAutopayTransaction(t) && isWorkedOutPayment(t)).map((t) => t.transferToAccountId));
  for (const card of accounts) if (card.autopay && canPay(card, byId.get(card.autopay.fromAccountId)) && closedCycles(card.autopay, asOf).length > 0) paid.add(card.id);
  let any = false;
  const next = transactions.map((t) => {
    const card = cardOf(t);
    if (!card || !paid.has(card.id)) return t;
    const arrived = roundCents(tryConvert(t, card.currency, fxAt(t.date)) ?? NaN);
    if (!Number.isFinite(arrived)) return t;
    any = true;
    return writtenByApp({ ...t, transferToAmount: arrived }, at);
  });
  return any ? next : transactions;
}

/** Does this account pay the card's statements by the settings in force? */
const canPay = (card: Account, payer: Account | undefined): boolean => card.autopay !== undefined && !card.archived && payer !== undefined && payer.id !== card.id && payer.currency === card.currency;

/** Tells the payments for older statements, by id: those that aren't among `transactions`, for a statement of
 *  the card from before the last one there that has a payment. `more`: payments that are there too. */
export function olderPayments(transactions: readonly Transaction[], more: Iterable<ID> = []): (id: ID) => boolean {
  const last = new Map<string, string>();
  const ids = new Set(transactions.filter(isAutopayTransaction).map((t) => t.id));
  for (const id of [...ids, ...more]) {
    const named = parseAutopayId(id);
    if (named && named.close > (last.get(String(named.cardId)) ?? "")) last.set(String(named.cardId), named.close);
  }
  return (id) => {
    const named = parseAutopayId(id);
    return named !== undefined && !ids.has(id) && named.close < (last.get(String(named.cardId)) ?? "");
  };
}

/** True when a stored autopay transfer already matches its desired form (so the
 *  reconcile can skip re-writing it). Compares only the meaningful fields — never
 *  `updatedAt`/`author`, which change on every persist and would defeat idempotency. */
function autopayTransferMatches(stored: Transaction, desired: Transaction): boolean {
  return (
    stored.amount === desired.amount &&
    stored.date === desired.date &&
    stored.accountId === desired.accountId &&
    stored.transferToAccountId === desired.transferToAccountId &&
    stored.currency === desired.currency &&
    stored.type === desired.type
  );
}

/**
 * The card payments `transactions` owe by `asOf`, put in: a payment not yet recorded once it is
 * due, and a recorded one whose amount the charges in `transactions` change. What the store's
 * reconcile would put, for data that isn't written yet: a merge records them in its own write,
 * from the card settings and charges it is about to write (BUG-81). Removals are left to the
 * reconcile, which records them as deletions. `stamp` is the edit time and author the store gives
 * what it puts. Returns `transactions` itself when nothing is due.
 */
export function withDuePayments(
  accounts: Account[],
  transactions: Transaction[],
  asOf: string,
  fx: FxTable | undefined,
  stamp: { updatedAt: string; author?: string },
): Transaction[] {
  const desired = desiredAutopayTransfers(accounts, transactions, asOf, fx);
  const { toPut } = planAutopayReconcile(transactions.filter(isAutopayTransaction), desired, asOf);
  if (toPut.length === 0) return transactions;
  const puts = new Map<string, Transaction>(toPut.map((d) => [d.id, { ...d, updatedAt: stamp.updatedAt, author: stamp.author }]));
  const next: Transaction[] = [];
  for (const t of transactions) {
    const updated = puts.get(t.id);
    if (updated) {
      next.push(updated);
      puts.delete(t.id); // consumed: the leftovers are new payments
    } else {
      next.push(t);
    }
  }
  for (const rec of puts.values()) next.push(rec);
  return next;
}

/**
 * The reconcile DECISION (pure): given the currently-stored managed transfers and
 * the freshly-`desired` set, what to put and what to delete. Kept out of the store
 * so this — the subtle create-gate / delete-decoupling policy — is unit-testable
 * without a store:
 *  - CREATE a desired payoff only once its due date has arrived (`date <= asOf`);
 *    materialising a future-dated transfer early would wrongly reduce today's
 *    balance.
 *  - UPDATE an existing payoff when its statement amount changed (skip when it
 *    already matches → idempotent).
 *  - DELETE a stored payoff only when it's no longer DESIRED at all (its statement
 *    owes nothing, or its card is gone), NOT merely because
 *    this device's clock hasn't reached the due date. That asymmetry (create by the
 *    clock, delete by structural desire) is what stops multi-device ping-pong: a
 *    payoff a peer created is still in `desired` here (closedCycles doesn't filter
 *    by due), so it survives even when THIS device thinks it's not due yet.
 * The store maps `toPut` to `put` ops (stamping updatedAt/author) and `toDeleteIds`
 * to `delete` ops.
 */
export function planAutopayReconcile(
  existing: Transaction[],
  desired: Transaction[],
  asOf: string,
): { toPut: Transaction[]; toDeleteIds: string[] } {
  const existingById = new Map(existing.map((t) => [t.id, t]));
  const desiredIds = new Set(desired.map((t) => t.id));
  const toPut: Transaction[] = [];
  for (const d of desired) {
    const cur = existingById.get(d.id);
    if (cur) {
      if (!autopayTransferMatches(cur, d)) toPut.push(d); // amount/date changed
    } else if (d.date <= asOf) {
      toPut.push(d); // create once due
    }
    // else: closed but not yet due, and not already present → wait
  }
  const toDeleteIds = existing.filter((e) => !desiredIds.has(e.id)).map((e) => e.id);
  return { toPut, toDeleteIds };
}
