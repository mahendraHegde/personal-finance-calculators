// Records that make an account's balance count the same money twice, found so the Dashboard can
// say so. Nothing here changes data: the user decides what to fix.
//  - Interest estimated by the app (`Account.interest`) and interest credits also entered as
//    income: the interest is in the balance twice.
//  - Entries, and linked holdings' trades (domain/cash-link), dated before the opening balance's
//    "As of" date: a balance as of that date already includes them, so they count twice (the form
//    asks for the balance before the first entry, but an import of older statements adds entries
//    before it, and a back-dated buy or cash link start adds trades before it).
//  - Entries that match a linked holding's trade (same signed amount, within TWIN_DAYS days of it):
//    the trade already moves the account, so an entry for the same money (typically a bank
//    statement imported into the account the holding's cash is linked to) moves it again.

import { isValidIsoDate } from "./holdings";
import { interestSchedule } from "./interest-terms";
import type { Account, Category, ID, Transaction } from "../model/types";
import type { CashMovement } from "./cash-link";

export interface BalanceCheck {
  accountId: ID;
  kind: "interest-entries" | "before-opening" | "trade-entries";
  /** How many entries. */
  count: number;
  /** "before-opening": how many linked holdings' trades (cash movements) are also before it. */
  trades?: number;
  /** Their net effect on the balance (entries and trades), in the account's currency. */
  amount: number;
}

/** Bank narrations for interest: "SB interest", "Int.Pd", "INT CR", "credit interest". A fixed
 *  deposit's interest paid out into the account is that deposit's, not this account's. */
const INTEREST_NOTE = /\binterest\b|\bint[\s.:-]*(pd|paid|cr|credit)\b/i;
/** Interest that isn't this account's own: a fixed, recurring or sweep-in deposit's, a bond's,
 *  or interest on a tax refund. */
const NOT_ACCOUNT_INTEREST = /\bfd\b|fixed deposit|term deposit|\brd\b|recurring deposit|sweep|\bbonds?\b|refund/i;

const counts = (t: Transaction): boolean => !t.excludeFromBalance;

/** The effect of one entry on account `id` (a transfer's arriving amount is approximate here when
 *  currencies differ; the count is what matters). */
export function entryEffect(t: Transaction, id: ID): number {
  return t.type === "transfer"
    ? (t.transferToAccountId === id ? (t.transferToAmount ?? t.amount) : 0) - (t.accountId === id ? t.amount : 0)
    : t.type === "income" || (t.type === "correction" && !t.lowersBalance)
      ? t.amount
      : -t.amount;
}

/** How far apart a trade and the bank's line for it can be: a settlement takes a day or two, and
 *  a weekend can add two more. */
export const TWIN_DAYS = 4;

const dayNumber = (iso: string): number => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const cents = (n: number): number => Math.round(n * 100);

/** The entries on account `id` that look like a linked holding's trade entered again: each trade
 *  (movement) on the account, oldest first, takes the nearest unmatched entry with the same signed
 *  effect, to the cent, at most TWIN_DAYS days away. Each entry and each trade is used once, so
 *  an awkward run of equal amounts can be undercounted, never overcounted. Skipped, as the
 *  balance skips or can't compare them: entries that don't move the balance ("For reporting
 *  only"), transfers with an end in no account of `accounts`, and transfers in from another
 *  currency with no arriving amount. */
export function tradeTwins(
  id: ID,
  entries: readonly Transaction[],
  movements: readonly CashMovement[],
  accounts: readonly Account[],
): Transaction[] {
  const moves = movements
    .filter((m) => m.accountId === id && cents(m.amount) !== 0 && isValidIsoDate(m.date))
    .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.eventId < y.eventId ? -1 : x.eventId > y.eventId ? 1 : 0));
  if (moves.length === 0) return [];
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const comparable = (t: Transaction): boolean => {
    if (t.type !== "transfer") return true;
    const from = byId.get(t.accountId);
    const to = t.transferToAccountId ? byId.get(t.transferToAccountId) : undefined;
    if (!from || !to) return false;
    const arrives = to.id === id && from.id !== id;
    return !arrives || (t.transferToAmount !== undefined && Number.isFinite(t.transferToAmount)) || t.currency === to.currency;
  };
  // Entries by their effect in cents, each with its day, so a trade only looks at its own amount.
  const byAmount = new Map<number, { t: Transaction; day: number }[]>();
  for (const t of entries) {
    if (!counts(t) || !isValidIsoDate(t.date) || (t.accountId !== id && t.transferToAccountId !== id) || !comparable(t)) continue;
    const key = cents(entryEffect(t, id));
    const list = byAmount.get(key);
    const item = { t, day: dayNumber(t.date) };
    if (list) list.push(item);
    else byAmount.set(key, [item]);
  }
  const used = new Set<ID>();
  const out: Transaction[] = [];
  for (const m of moves) {
    const day = dayNumber(m.date);
    let best: Transaction | undefined;
    let bestGap = Infinity;
    for (const { t, day: tDay } of byAmount.get(cents(m.amount)) ?? []) {
      if (used.has(t.id)) continue;
      const gap = Math.abs(tDay - day);
      if (gap > TWIN_DAYS) continue;
      if (gap < bestGap || (gap === bestGap && best !== undefined && (t.date < best.date || (t.date === best.date && t.id < best.id)))) {
        best = t;
        bestGap = gap;
      }
    }
    if (best) {
      used.add(best.id);
      out.push(best);
    }
  }
  return out;
}

/** Every check that applies, accounts in the given order. Pass every account, not only the ones
 *  of interest: a transfer to an account not in the list is skipped by the trade check (the
 *  balance skips a transfer with a missing end), so filter the result instead. */
export function balanceChecks(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  categories: readonly Category[],
  /** Linked holdings' movements (`cashMovements`), for trades before an opening balance. */
  movements: readonly CashMovement[] = [],
): BalanceCheck[] {
  const byCat = new Map(categories.map((c) => [c.id, c]));
  const interestCategory = (id: ID | undefined): boolean => {
    const c = id ? byCat.get(id) : undefined;
    if (!c) return false;
    const parent = c.parentId ? byCat.get(c.parentId) : undefined;
    return /interest/i.test(c.name) || (parent !== undefined && /interest/i.test(parent.name));
  };
  const touching = new Map<ID, Transaction[]>();
  for (const t of transactions) {
    if (!counts(t)) continue;
    for (const id of new Set([t.accountId, t.transferToAccountId].filter((x): x is ID => Boolean(x)))) {
      const arr = touching.get(id);
      if (arr) arr.push(t);
      else touching.set(id, [t]);
    }
  }
  const out: BalanceCheck[] = [];
  for (const a of accounts) {
    const txns = touching.get(a.id) ?? [];
    const asOf = a.openingBalanceDate && isValidIsoDate(a.openingBalanceDate) ? a.openingBalanceDate : undefined;
    const effect = (t: Transaction): number => entryEffect(t, a.id);
    // The same test the estimate uses: a rate history or bands can earn with a 0% base rate.
    if (interestSchedule(a) !== undefined) {
      // The estimate runs from the "As of" date, or else from the first entry.
      const start = asOf ?? txns.reduce<string | undefined>((m, t) => (m === undefined || t.date < m ? t.date : m), undefined);
      const dup = txns.filter(
        (t) =>
          t.type === "income" &&
          t.accountId === a.id &&
          start !== undefined &&
          t.date > start &&
          !NOT_ACCOUNT_INTEREST.test(t.note ?? "") &&
          (INTEREST_NOTE.test(t.note ?? "") || interestCategory(t.categoryId)),
      );
      if (dup.length > 0) out.push({ accountId: a.id, kind: "interest-entries", count: dup.length, amount: dup.reduce((s, t) => s + t.amount, 0) });
    }
    if (asOf && (a.openingBalance ?? 0) !== 0) {
      const early = txns.filter((t) => t.date < asOf);
      const earlyMoves = movements.filter((m) => m.accountId === a.id && m.date < asOf);
      if (early.length + earlyMoves.length > 0) {
        out.push({
          accountId: a.id,
          kind: "before-opening",
          count: early.length,
          ...(earlyMoves.length > 0 ? { trades: earlyMoves.length } : {}),
          amount: early.reduce((s, t) => s + effect(t), 0) + earlyMoves.reduce((s, m) => s + m.amount, 0),
        });
      }
    }
    const twins = tradeTwins(a.id, txns, movements, accounts);
    if (twins.length > 0) {
      out.push({ accountId: a.id, kind: "trade-entries", count: twins.length, amount: twins.reduce((s, t) => s + effect(t), 0) });
    }
  }
  return out;
}
