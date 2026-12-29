// What an import does to the balances and to net worth, said on its review before anything is saved.
// Worked out as the merge screen works out its figures: the data as it is and as it would be, each
// after card auto-pay has caught up. Nothing here writes anything.

import { roundCents, tryConvert } from "../../../lib/money/currency";
import { daysBetweenIso } from "../../../lib/util/date";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import type { AutopayHints } from "../domain/autopay";
import { TWIN_DAYS } from "../domain/balance-checks";
import { correctionContext, txnKind } from "../domain/corrections";
import type { NotInFile } from "../domain/import/not-in-file";
import type { CountAnswer, LessPaid } from "../domain/import/review";
import type { ImportedTxnKind, TxnCanonicalRow } from "../domain/import/transactions";
import { isRecurringTransaction } from "../domain/recurring";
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

/** How far off the days of rows are that look like entries already here. A recurring payment can be further from
 *  its row than any other entry, before it or after it, and then it says how far. */
export function daysText(pairs: readonly { row: Transaction; stored: Transaction }[]): string {
  const far = pairs.reduce((most, { row, stored }) => Math.max(most, Math.abs(daysBetweenIso(row.date, stored.date))), 0);
  return `the days are ${far === 0 ? "the same too" : far <= TWIN_DAYS ? "close" : `${pairs.length === 1 ? "" : "up to "}${far} apart`}`;
}

/** Why a balance moves by a payment that isn't in the file (`lessPaid`). */
export function lessPaidText({ entry, payment, now }: LessPaid): string {
  const what = `payment of ${formatMoneyExact(payment.amount, payment.currency)} on ${formatDate(payment.date)}`;
  const then = now === 0 ? `auto-pay no longer records its ${what}` : `auto-pay's ${what} becomes ${formatMoneyExact(now, payment.currency)}`;
  const out = `With this file ${then}. ${entryText(entry)} was taken out earlier because auto-pay recorded it`;
  return now === 0 && isRecurringTransaction(entry) ? `${out}. It is a recurring payment, so the app adds it again.` : `${out}, and it stays out.`;
}

/** What the review says about recurring payments that the file doesn't have, in up to three boxes, as what to do
 *  about them differs. With one payment the title names it, with more there is a line for each. */
export function notInFileText(list: readonly NotInFile[]): { title: string; lines: string[]; advice: string }[] {
  const money = (t: Transaction): string => `${formatMoneyExact(t.amount, t.currency)} on ${formatDate(t.date)}`;
  const box = (title: string, some: NotInFile[], advice: string): { title: string; lines: string[]; advice: string }[] => {
    if (some.length === 0) return [];
    const row = (m: NotInFile): string[] => (m.row ? [`The file has ${m.row.note}, ${money(m.row)}${m.here ? ", which is here as an entry of its own" : ""}.`] : []);
    const named = (m: NotInFile): string => `${m.name}, ${money(m.entry)}`;
    const one = some.length === 1 ? some[0]! : undefined;
    return [
      one
        ? { title: `${title}: ${named(one)}`, lines: row(one), advice }
        : { title: `${title}: ${some.length} recurring payments`, lines: some.map((m) => [`${named(m)}.`, ...row(m)].join(" ")), advice },
    ];
  };
  const price = (some: readonly NotInFile[]): string => {
    const to = some.filter((m) => m.ahead && (!m.row || roundCents(m.row.amount) !== roundCents(m.entry.amount)));
    return to.length > 0 ? " If that is the new price, change it under Recurring too." : "";
  };
  const isEqual = (m: NotInFile): boolean => m.row !== undefined && roundCents(m.row.amount) === roundCents(m.entry.amount);
  const [here, rest] = [list.filter((m) => m.here), list.filter((m) => !m.here)];
  const [moved, not] = [rest.filter(isEqual), rest.filter((m) => !isEqual(m))];
  const equal = here.every(isEqual);
  const to = not[0]?.row && formatMoneyExact(not[0].row.amount, not[0].row.currency);
  return [
    ...box("Maybe here twice", here, `Both count now. If they are one payment, delete ${equal ? "one of them" : "the recurring one"} under Transactions.${price(here)}`),
    ...box("On another day in this file", moved, `If ${moved.length === 1 ? "the two are one payment, both would count. Untick that" : "two of them are one payment, both would count. Untick the file's"} row further down, and your entry stays.`),
    ...box(
      "Not in this file",
      not,
      `${not.length > 1 ? "If the bank has one of them with another amount, both would count. Change that entry to the bank's amount" : to ? `If the two are one payment, both would count. Change your entry to ${to}` : "If the bank has it with another amount, both would count. Change your entry to that amount"} under Transactions first, then read the file again.${price(not)}`,
    ),
  ];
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
