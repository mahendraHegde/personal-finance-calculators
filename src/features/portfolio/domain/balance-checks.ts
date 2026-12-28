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
//  - A row of a file that is an entry of its own, beside an entry that stands for the same row:
//    two devices imported the file with different answers, and a sync brought both together.
//  - Not the same money twice, but a wrong figure too: entries in another currency than their account,
//    whose balance counts the bare number (BUG-154).

import { isValidIsoDate } from "./holdings";
import { interestSchedule } from "./interest-terms";
import type { Account, Category, ID, Transaction } from "../model/types";
import type { CashMovement } from "./cash-link";

export interface BalanceCheck {
  accountId: ID;
  kind: "interest-entries" | "before-opening" | "trade-entries" | "file-rows" | "other-currency";
  /** How many entries. */
  count: number;
  /** "before-opening": how many linked holdings' trades (cash movements) are also before it. */
  trades?: number;
  /** Their net effect on the balance (entries and trades), in the account's currency. */
  amount: number;
  /** "other-currency": the entries themselves, by date. */
  entries?: Transaction[];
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

/** The rows of files that both stand for: `first` by its marks (`importedAs`), `second` by its marks or
 *  as the row itself. */
export function sharedRows(first: { importedAs?: ID[] }, second: { id: ID; importedAs?: ID[] }): ID[] {
  return (first.importedAs ?? []).filter((id) => id === second.id || second.importedAs?.includes(id));
}

type Place = { accountId?: ID; transferToAccountId?: ID; holdingId?: ID };
type Money = { type?: string; amount?: number; currency?: string; transferToAmount?: number; units?: number; price?: number };
type Marked = Place & Money & { id: ID; importedAs?: ID[] };
const places = (r: Place): (ID | undefined)[] => [r.accountId, r.transferToAccountId, r.holdingId];

/** Is this row of a file one of an account or a holding that `r` is in? */
export const rowIsIn = (id: ID, r: Place): boolean => places(r).some((p) => p && (id.startsWith(`imptxn:${p}:`) || id.startsWith(`import:${p}:`)));

/** What an entry says of the money that row `id` of a file is about. Of a transfer, on the side of the
 *  row's account. */
const moneyOf = (r: Marked, id: ID): string => {
  if (r.holdingId) return [r.type, r.units, r.price, r.amount].join("|");
  return rowIsIn(id, { accountId: r.accountId }) ? `${r.type === "income" ? "" : "-"}${r.amount}` : `${r.transferToAmount ?? r.amount}`;
};
/** Does `r` say of its money what row `id` itself says, as far as the id tells (`rowContentKey`, `rowBaseKey`)? */
const saysRow = (r: Marked, id: ID): boolean => {
  const [kind, ...said] = /[:|]\d{4}-\d\d-\d\d\|(.*)#\d+$/.exec(id)?.[1]!.split("|") ?? [];
  if (r.holdingId) return kind === r.type && [r.units, r.price, r.amount].every((x, i) => x === undefined || `${x}` === said[i]);
  return kind !== undefined && moneyOf(r, id) === `${kind === "income" ? "" : "-"}${said[0]}`;
};

/** For a merge (`MergeContext.align`): the two copies of one entry, each with the rows of files that
 *  either stands for. Lost with the copy that isn't kept, a row would come in again with the next import
 *  of its file; and when it is an entry too, as the other device imported it, the two are found as one
 *  row (`sureDoubles`). A copy gets a row of the other one only while it says the same of its money as that
 *  one or the row, or that money would be in no entry; a card's `payment` by auto-pay gets the amount too.
 *  A row that only one copy stands for goes from both when its own entry says that it is another payment
 *  (`keepDoubles`, or its import was undone), or another entry stands for it on both devices.
 *  When the copies are in different accounts, each gets only the rows of its own. */
export function alignMarks(
  mine: readonly Marked[],
  theirs: readonly Marked[],
  payment: (r: Marked) => boolean = () => false,
): <T extends Marked>(a: T, b: T) => [T, T] {
  /** On each device, by row: the entries that are it or stand for it. */
  let sides: Map<ID, Marked[]>[] | undefined;
  const read = (records: readonly Marked[]): Map<ID, Marked[]> => {
    const out = new Map<ID, Marked[]>();
    for (const r of records) for (const id of new Set([r.id, ...(r.importedAs ?? [])])) out.set(id, [...(out.get(id) ?? []), r]);
    return out;
  };
  return (a, b) => {
    const had = [a.importedAs ?? [], b.importedAs ?? []] as const;
    if (had[0].join("\n") === had[1].join("\n")) return [a, b];
    const [here, there] = (sides ??= [read(mine), read(theirs)]);
    const off = (id: ID): boolean => {
      if (id === a.id) return false;
      const others = [here!, there!].map((side) => (side.get(id) ?? []).filter((r) => r.id !== a.id));
      return others.flat().some((r) => r.id === id && r.importedAs?.includes(id)) || others.every((list) => list.some((r) => r.id !== id));
    };
    const samePlace = places(a).join("|") === places(b).join("|");
    const fits = (id: ID, r: Marked): boolean => id === r.id || ((samePlace || rowIsIn(id, r)) && (payment(r) || (a.currency === b.currency && (moneyOf(a, id) === moneyOf(b, id) || saysRow(r, id)))));
    const both = <T extends Marked>(r: T, own: readonly ID[], other: readonly ID[]): T => {
      const rows = [...own, ...other.filter((id) => fits(id, r))].filter((id) => (own.includes(id) && other.includes(id)) || !off(id));
      // In one order, as two devices can have been told the same in another one.
      const out: T = { ...r, importedAs: [...new Set(rows)].sort() };
      if (rows.length === 0) delete out.importedAs;
      return out;
    };
    return [both(a, had[0], had[1]), both(b, had[1], had[0])];
  };
}

/** Entries that stand for a row of a file (`importedAs`), each with the entry that is that row, or
 *  that stands for it too. On one device the row was imported, on another it was answered to be the
 *  entry already there, and the sync kept both. They needn't be equal in anything else. Each entry
 *  is in one pair at most. */
export function sureDoubles<T extends { id: ID; importedAs?: ID[] }>(records: readonly T[]): { first: T; second: T }[] {
  const standing = records.filter((r) => r.importedAs?.length);
  if (standing.length === 0) return [];
  const byId = new Map(records.map((r) => [r.id, r]));
  const holder = new Map<ID, T>();
  const used = new Set<T>();
  const out: { first: T; second: T }[] = [];
  for (const first of standing) {
    for (const id of first.importedAs!) {
      const second = byId.get(id) ?? holder.get(id);
      holder.set(id, first);
      if (!second || second === first || used.has(first) || used.has(second)) continue;
      used.add(first).add(second);
      out.push({ first, second });
    }
  }
  return out;
}

const names = new Intl.Collator(undefined, { numeric: true });
/** The order of a list of entries that a person reads through: by date, then by name. */
export const byDayAndName = (a: Transaction, b: Transaction): number =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : names.compare(a.note ?? "", b.note ?? "") || (a.id < b.id ? -1 : 1);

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
  const currency = new Map(accounts.map((a) => [a.id, a.currency]));
  const foreign: Transaction[] = [];
  for (const t of transactions) {
    if (!counts(t)) continue;
    if (t.currency !== currency.get(t.accountId)) foreign.push(t);
    for (const id of new Set([t.accountId, t.transferToAccountId].filter((x): x is ID => Boolean(x)))) {
      const arr = touching.get(id);
      if (arr) arr.push(t);
      else touching.set(id, [t]);
    }
  }
  const again = new Set(sureDoubles(transactions).filter((d) => counts(d.first)).map((d) => d.second));
  const out: BalanceCheck[] = [];
  for (const a of accounts) {
    const txns = touching.get(a.id) ?? [];
    const asOf = a.openingBalanceDate && isValidIsoDate(a.openingBalanceDate) ? a.openingBalanceDate : undefined;
    const effect = (t: Transaction): number => entryEffect(t, a.id);
    const entries = foreign.filter((t) => t.accountId === a.id).sort(byDayAndName);
    if (entries.length > 0) out.push({ accountId: a.id, kind: "other-currency", count: entries.length, amount: entries.reduce((s, t) => s + effect(t), 0), entries });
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
    const twice = again.size === 0 ? [] : txns.filter((t) => again.has(t));
    if (twice.length > 0) out.push({ accountId: a.id, kind: "file-rows", count: twice.length, amount: twice.reduce((s, t) => s + effect(t), 0) });
    const twins = tradeTwins(a.id, txns, movements, accounts);
    if (twins.length > 0) {
      out.push({ accountId: a.id, kind: "trade-entries", count: twins.length, amount: twins.reduce((s, t) => s + effect(t), 0) });
    }
  }
  return out;
}
