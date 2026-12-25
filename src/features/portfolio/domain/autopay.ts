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
// were made under them (BUG-93). A recorded payment's amount still follows the card's
// real transactions (a charge or refund entered later), and it goes only when its
// statement owes nothing at all. One that a file of the paying account has too is what
// was really paid: it keeps its amount and stays, unless the file's row is an entry too.
//
// The payoff amount is the statement balance AS OF THE CLOSING DATE — not the
// card's live balance — so charges made after the statement closed (next cycle's)
// aren't paid early, and the payer's cash keeps earning interest until the due
// date. Netting across cycles uses an explicit running total of prior payoffs
// (NOT the payoff dates), so a due date that lands after the next statement closes
// (e.g. "pay the 15th of the next month") can't double-pay.

import { roundCents, type FxTable } from "../../../lib/money/currency";
import { isoFromParts } from "../../../lib/util/date";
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

/**
 * The transfers that SHOULD exist for every card: the payments already recorded
 * (history, kept with their paying account and date, the amount brought up to date),
 * then, while auto-pay is on, one per other CLOSED billing cycle that owes something
 * (before the last recorded payment: see the top), moving that cycle's statement balance
 * from the payer to the card, dated at the due date. Deterministic from the stored rows, the card's
 * config and its REAL (non-autopay) transactions.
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
 * place of. Those don't count in the statements after it, as if they weren't there.
 */
export function desiredAutopayTransfers(
  accounts: Account[],
  transactions: Transaction[],
  asOf: string,
  fx?: FxTable,
  replaces?: (payment: Transaction, close: string) => readonly Transaction[],
): Transaction[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const real = transactions.filter((t) => !isAutopayTransaction(t));
  const out: Transaction[] = [];
  // The payments already recorded, by card, oldest statement first.
  const recorded = new Map<ID, { close: string; t: Transaction }[]>();
  // Ids held by stored rows: a new payment never takes one, or the reconcile would write over a row
  // this function promises to leave alone, or over a payment of card 5 for card "5", and back again.
  const taken = new Set<string>();
  for (const t of transactions) {
    if (!isAutopayTransaction(t)) continue;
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

  const replaced = new Set<Transaction>();
  for (const card of accounts) {
    const history = (recorded.get(card.id) ?? []).sort((a, b) => (a.close < b.close ? -1 : a.close > b.close ? 1 : 0));
    const lastClose = history.length > 0 ? history[history.length - 1].close : undefined;
    // The latest date a recorded payment fell on: a new one never falls on or before it, so after
    // a statement day change the first new statement can't be paid back in the past (its money is
    // carried to the next one by the running total).
    const lastDue = history.reduce<string | undefined>((m, h) => (m === undefined || h.t.date > m ? h.t.date : m), undefined);
    const terms = card.autopay;
    const payer = terms ? byId.get(terms.fromAccountId) : undefined;
    const canPay = terms !== undefined && !card.archived && payer !== undefined && payer.id !== card.id && payer.currency === card.currency;
    const closed = canPay && terms ? closedCycles(terms, asOf) : [];
    // A statement before the last recorded payment gets one of its own when it owes something now, as a
    // file imported after a newer one brings its charges (BUG-93). Not when the payments next to it
    // were made under other settings.
    const dueOf = new Map(closed.map((c) => [c.close, c.due]));
    const asNow = (h: { close: string; t: Transaction } | undefined): boolean => h === undefined || (h.t.accountId === payer?.id && dueOf.get(h.close) === h.t.date);
    const fresh = closed.filter((c) => {
      if (taken.has(autopayId(card.id, c.close))) return false;
      if (lastClose === undefined || lastDue === undefined) return true;
      if (c.close > lastClose) return c.due > lastDue;
      const next = history.findIndex((h) => h.close >= c.close);
      return history[next]!.close !== c.close && asNow(history[next]) && asNow(history[next - 1]);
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

    let priorPaid = 0;
    let i = 0;
    let running = 0;
    const pay = (payment: Transaction, close: string): void => {
      out.push(payment);
      for (const t of replaces?.(payment, close) ?? []) replaced.add(t);
    };
    for (const { close, due, kept } of cycles) {
      for (; i < deltas.length && deltas[i].date <= close; i++) if (!replaced.has(deltas[i].t!)) running += deltas[i].amt;
      // Amount still owed on this statement = the debt at close, less what earlier
      // cycles' payoffs already covered.
      // To the cent, so tiny float residue in the summed balance doesn't churn the reconcile diff.
      const owed = roundCents(Math.max(0, -(running + priorPaid)));
      if (kept && inPayersFile(kept) && !goes(kept, owed)) {
        priorPaid += kept.amount;
        pay(kept, close);
        continue;
      }
      if (owed <= 0) continue;
      priorPaid += owed;
      if (kept) {
        // The amount (and the card's currency, which the statement is in) follow the statement;
        // the date and the account it was paid from are history.
        pay({ ...kept, amount: owed, currency: card.currency }, close);
        continue;
      }
      if (!payer) continue;
      pay({
        id: autopayId(card.id, close),
        date: due,
        type: "transfer",
        accountId: payer.id,
        transferToAccountId: card.id,
        personId: SHARED, // like manual transfers; net worth by person credits each leg to its account's owner
        amount: owed,
        currency: card.currency,
        note: "Statement auto-pay",
        updatedAt: "",
      }, close);
    }
  }
  return out;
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
