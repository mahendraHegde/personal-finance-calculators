// Entries that may be there twice because of a past import (B35): a file read a second time with its
// columns matched another way, or an entry typed by hand that a file brought in as well. The import
// asks about these now. This finds the ones already stored, for a list the person goes through:
// nothing is changed here.

import { isAutopayTransaction } from "../autopay";
import { rowIsIn, sureDoubles, TWIN_DAYS } from "../balance-checks";
import { isValidIsoDate } from "../holdings";
import type { Account, HoldingEvent, ID, Transaction } from "../../model/types";
import { currencies, importTxnIdPrefix, sidesOf } from "./matches";

/** Two entries that may be one. `first` is the one that isn't from a file, when one isn't, or the one
 *  that stands for the row the second is. */
export interface Double<T> {
  first: T;
  second: T;
}

interface Entry<T> {
  record: T;
  /** What has to be equal, as text. */
  key: string;
  day: number;
  /** The ids of the file rows it stands for, without the number that tells equal rows apart. */
  rows: string[];
  /** One of them is a row of this account's file. A transfer can be matched to the bank's file alone: its
   *  other side is then like an entry typed by hand (BUG-129). */
  here: boolean;
  note: string;
  /** When it was last written. Two rows of one file are written together. */
  at: string | undefined;
}

const rowKeys = (r: { id: ID; importedAs?: ID[] }): string[] =>
  [r.id, ...(r.importedAs ?? [])].filter((id) => /^(imptxn|import):/.test(id)).map((id) => id.replace(/#\d+$/, ""));
/** A text by its letters and digits alone, to compare it with another. */
const plain = (s: string | undefined): string => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Two texts for the same row: one is empty, or says what the other says and more. */
const alike = (a: string, b: string): boolean => a.includes(b) || b.includes(a);

function maybeOne<T>(a: Entry<T>, b: Entry<T>): boolean {
  if (a.rows.length > 0 && b.rows.length > 0) {
    // Both are in a file, and are not two rows of one import. In this account's file: the very same day, read two ways.
    if ((a.at !== undefined && a.at === b.at) || a.rows.some((r) => b.rows.includes(r))) return false;
    return a.here !== b.here || (a.day === b.day && alike(a.note, b.note));
  }
  return a.rows.length > 0 || b.rows.length > 0;
}

/** Why `goes` can't be the one of the two that is deleted, or null. */
export function cantGo(goes: Transaction, stays: Transaction): "autopay" | "transfer" | null {
  if (isAutopayTransaction(goes)) return "autopay"; // the app writes it again by itself
  // A transfer moves money in two accounts: only the same transfer can take its place.
  const same = stays.type === "transfer" && stays.accountId === goes.accountId && stays.transferToAccountId === goes.transferToAccountId;
  return goes.type === "transfer" && !same ? "transfer" : null;
}

/** The rows of files that `stays` stands for once `goes` is deleted: the ones `goes` was or stood for,
 *  in an account or holding of `stays`. Not a row that is an entry itself. */
export function rowsPassedOn<T extends Transaction | HoldingEvent>(goes: T, stays: T, records: readonly T[]): ID[] {
  const rows = [goes.id, ...(goes.importedAs ?? [])].filter((id) => rowIsIn(id, stays));
  const others = new Set(records.flatMap((r) => (r === goes ? [] : [r.id])));
  return [...new Set(rows)].filter((id) => !others.has(id) && !stays.importedAs?.includes(id));
}

/** `stays` as it is once `goes` is deleted, as the two are one: it stands for those rows too, so importing such a file
 *  again brings nothing back. */
export function standingFor<T extends Transaction | HoldingEvent>(stays: T, goes: T, records: readonly T[]): T {
  const rows = rowsPassedOn(goes, stays, records);
  return rows.length > 0 ? { ...stays, importedAs: [...(stays.importedAs ?? []), ...rows] } : stays;
}

/** The pairs that are sure first, then the nearest of the rest, each entry in one pair at most. */
function pairs<T extends { id: ID; importedAs?: ID[] }>(records: readonly T[], entriesOf: (r: T) => Entry<T>[]): Double<T>[] {
  const sure = sureDoubles(records);
  const paired = new Set(sure.flatMap((d) => [d.first, d.second]));
  const entries = records.flatMap((r) => (paired.has(r) ? [] : entriesOf(r)));
  const groups = new Map<string, Entry<T>[]>();
  for (const e of entries) {
    const g = groups.get(e.key);
    if (g) g.push(e);
    else groups.set(e.key, [e]);
  }
  const found: { a: Entry<T>; b: Entry<T>; gap: number }[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => a.day - b.day);
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length && g[j]!.day - g[i]!.day <= TWIN_DAYS; j++) {
        if (g[i]!.record !== g[j]!.record && maybeOne(g[i]!, g[j]!)) found.push({ a: g[i]!, b: g[j]!, gap: g[j]!.day - g[i]!.day });
      }
    }
  }
  found.sort((x, y) => x.gap - y.gap);
  const used = new Set<T>();
  const out: (Double<T> & { day: number })[] = [];
  for (const { a, b } of found) {
    if (used.has(a.record) || used.has(b.record)) continue;
    used.add(a.record).add(b.record);
    const [first, second] = b.rows.length === 0 || (a.here && !b.here) ? [b, a] : [a, b];
    out.push({ first: first.record, second: second.record, day: b.day });
  }
  return [...sure, ...out.sort((x, y) => y.day - x.day).map(({ first, second }) => ({ first, second }))];
}

/** Transactions that may be there twice, newest first: the same account, direction and amount, on the
 *  same day when both come from files, a few days apart when one was typed. */
export function doubledTransactions(transactions: readonly Transaction[], accounts: readonly Account[]): Double<Transaction>[] {
  const ccy = currencies(accounts);
  return pairs(transactions, (t) => {
    const rows = rowKeys(t);
    return sidesOf(t, ccy).map((s) => ({
      record: t,
      key: `${s.accountId}|${s.cents}`,
      day: s.day,
      rows,
      here: rows.some((id) => id.startsWith(importTxnIdPrefix(s.accountId))),
      note: plain(t.note),
      at: t.updatedAt,
    }));
  });
}

/** The same for the trades and dividends of an investment: the same kind, units and money. */
export function doubledEvents(events: readonly HoldingEvent[]): Double<HoldingEvent>[] {
  return pairs(events, (e) => {
    if (e.type === "valuation" || !isValidIsoDate(e.date)) return [];
    const money = Math.round((e.amount ?? (e.units ?? 0) * (e.price ?? 0)) * 100);
    const rows = rowKeys(e);
    return [{ record: e, key: `${e.holdingId}|${e.type}|${e.units ?? ""}|${money}`, day: Date.parse(e.date) / 86_400_000, rows, here: rows.length > 0, note: "", at: e.createdAt }];
  });
}
