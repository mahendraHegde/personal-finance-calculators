// What an import does to the balances and to net worth, said on its review before anything is saved.
// Worked out as the merge screen works out its figures: the data as it is and as it would be, each
// after card auto-pay has caught up. Nothing here writes anything.

import { roundCents, tryConvert } from "../../../lib/money/currency";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import type { AutopayHints } from "../domain/autopay";
import { correctionContext, txnKind } from "../domain/corrections";
import type { CountAnswer, LessPaid } from "../domain/import/review";
import type { ImportedTxnKind, TxnCanonicalRow } from "../domain/import/transactions";
import type { Account, Transaction } from "../model/types";
import type { PortfolioState } from "../state/store";
import { errorWords } from "../state/failed-writes";
import { displayFx, shownBalance } from "./helpers";
import { entryText } from "./import-undo";
import { afterAutopay, figuresOf } from "./merge-figures";

/** A difference smaller than this is rounding left over from adding. */
const RESIDUE = 0.005;

/** An account whose balance the import moves. `before` is absent for an account it creates. */
export interface BalanceMove {
  account: Account;
  before?: number;
  after: number;
}

export interface ImportEffect {
  /** The accounts whose balance moves, in the order they are stored. */
  moves: BalanceMove[];
  /** The display currency, and how much net worth moves in it; null when an account that moves has
   *  no rate to it, so net worth leaves it out. */
  base: string;
  netWorth: number | null;
}

/** What turning `state` into `after` does to the balances, on `today`. `hints`: what the import tells
 *  auto-pay (`hintsOf`). */
export function importEffect(state: PortfolioState, after: PortfolioState, today: string, hints?: AutopayHints): ImportEffect {
  const was = figuresOf(afterAutopay(state, today), today);
  const settled = afterAutopay(after, today, hints);
  const will = figuresOf(settled, today);
  const known = new Set(state.accounts.map((a) => a.id));
  const moves: BalanceMove[] = [];
  for (const account of settled.accounts) {
    const before = known.has(account.id) ? (was.balances.get(account.id) ?? 0) : undefined;
    const now = will.balances.get(account.id) ?? 0;
    if (before !== undefined && Math.abs(now - before) < RESIDUE) continue;
    moves.push({ account, ...(before === undefined ? {} : { before }), after: now });
  }
  const { base, fx } = displayFx(state);
  const rated = moves.every((m) => tryConvert({ amount: 1, currency: m.account.currency }, base, fx) !== null);
  return { moves, base, netWorth: rated ? will.total - was.total : null };
}

/** The effect as lines to read: each balance now and after, and net worth. */
export function effectText(e: ImportEffect): string[] {
  const money = (a: Account, n: number): string => {
    const s = shownBalance(a, n);
    return `${formatMoneyExact(roundCents(s.word === " owed" ? -s.amount : s.amount), a.currency)}${s.word}`;
  };
  const lines = e.moves.map((m) =>
    m.before === undefined
      ? `${m.account.name} (new): ${money(m.account, m.after)}`
      : `${m.account.name}: ${money(m.account, m.before)} now, ${money(m.account, m.after)} after`,
  );
  if (e.netWorth !== null && Math.abs(e.netWorth) >= RESIDUE) {
    lines.push(`Net worth ${e.netWorth > 0 ? "goes up" : "goes down"} by ${formatMoneyExact(roundCents(Math.abs(e.netWorth)), e.base)}`);
  }
  return lines;
}

/** Why a balance moves by a payment that isn't in the file (`lessPaid`). */
export function lessPaidText({ entry, payment, now }: LessPaid): string {
  const what = `payment of ${formatMoneyExact(payment.amount, payment.currency)} on ${formatDate(payment.date)}`;
  const then = now === 0 ? `auto-pay no longer records its ${what}` : `auto-pay's ${what} becomes ${formatMoneyExact(now, payment.currency)}`;
  return `With this file ${then}. ${entryText(entry)} was taken out earlier because auto-pay recorded it, and it stays out.`;
}

/** Why an import wasn't saved, in words that say what to do. It is one write: nothing of it is there. */
export function notSaved(e: unknown): string {
  if (e instanceof Error && e.name === "QuotaExceededError") return "Your browser has no room left on this device. Nothing was imported. Free some space, then press Import again.";
  return `Nothing was imported: ${errorWords(e)}`;
}

/** One row of that kind, "Rent, 25000": to check by eye which way the file was read. */
export function firstOf(rows: readonly TxnCanonicalRow[], kind: ImportedTxnKind): string | undefined {
  const r = rows.find((x) => x.kind === kind && x.note) ?? rows.find((x) => x.kind === kind);
  return r && `${r.note ?? `Row ${r.row}`}, ${r.amount}`;
}

/** Which answer to "Should these rows change your balance?" is the likely one, and why. Only said,
 *  never picked. `last` is the balance the statement ends on, the rest is the account's balance with
 *  each answer. */
export function likelyAnswer(
  state: Pick<PortfolioState, "accounts" | "transactions" | "holdingEvents">,
  account: Account,
  rows: readonly Pick<Transaction, "date">[],
  figures: Record<"no" | "yes", number> & { correct?: number; last?: { date: string; balance: number } },
): { count: CountAnswer; why: string } | undefined {
  const { last } = figures;
  if (last) {
    const line = `the statement's last balance, ${formatMoneyExact(Math.abs(last.balance), account.currency)} on ${formatDate(last.date)}`;
    const fits = (["yes", "correct", "no"] as const).filter((k) => Math.abs((figures[k] ?? NaN) - last.balance) < RESIDUE);
    if (fits.length === 1) return { count: fits[0]!, why: `your balance ${fits[0] === "no" ? "already" : "then"} matches ${line}.` };
  }
  // The day the balance was last set: the opening balance, or a correction since.
  const ctx = correctionContext(state.accounts, state.holdingEvents);
  let set = account.openingBalanceDate ? { date: account.openingBalanceDate, what: "the opening balance" } : undefined;
  for (const t of state.transactions) {
    if (t.accountId === account.id && (!set || t.date > set.date) && txnKind(t, ctx) === "correction") set = { date: t.date, what: "the last balance correction" };
  }
  if (!set || rows.length === 0) return undefined;
  const day = `${set.what} of ${formatDate(set.date)}`;
  if (rows.every((t) => t.date < set.date)) return { count: "no", why: `every row is from before ${day}, which already includes them.` };
  if (rows.every((t) => t.date > set.date)) return { count: "yes", why: `every row is from after ${day}.` };
  return undefined;
}
