// Balance corrections as their own entry type (backlog B28).
//
// Correct balance used to record the difference as income (money missing from the app) or an
// expense (too much in the app), kept out of reports. Money lent in cash and a deposit's payout
// have that same shape, so the ledger could not tell them apart. A correction now has its own
// type, "correction", with `lowersBalance` for the direction. The amounts and every figure stay
// what they were: a converted entry keeps its account, date, amount and "not in reports" mark
// (which an older copy reads), and only its type changes.
//
// Older copies don't know the type, and count it as money leaving. So nothing is written in the
// new form until the owner converts (Settings, Balance corrections), after the app has checked
// that every device syncing the data runs a version that reads it. Until then the ledger still
// finds the old ones by their shape (`isOldCorrection`).

import { writtenByApp } from "../../../lib/sync/merge";
import type { SnapshotMeta } from "../../../lib/sync/types";
import type { Account, HoldingEvent, ID, Transaction, TxnType } from "../model/types";
import { CORRECTION_NOTE } from "./balance-correction";
import { isLentAccount } from "./lent";

/** What `isOldCorrection` needs besides the entry: the money-lent accounts, and the entries a
 *  holding's sale is tied to. */
export interface CorrectionContext {
  lent: ReadonlySet<ID>;
  tied: ReadonlySet<ID>;
}

export function correctionContext(
  accounts: readonly Pick<Account, "id" | "type" | "lentTo">[],
  events: readonly Pick<HoldingEvent, "txnId">[],
): CorrectionContext {
  const lent = new Set<ID>();
  for (const a of accounts) if (isLentAccount(a)) lent.add(a.id);
  const tied = new Set<ID>();
  for (const e of events) if (e.txnId) tied.add(e.txnId);
  return { lent, tied };
}

/** The notes a deposit's payouts get unless the user writes others (`fd-settle.ts`): settling it,
 *  and the rest paid out when it is renewed for less. */
const FD_PAYOUT_NOTES = ["FD settled:", "FD renewed:"];

/** Whether `t` is a correction Correct balance wrote before corrections had their own type: income
 *  or an expense that moves the balance but stays out of reports. Not when it is
 *  - a deposit's or a sale's payout: tied to a holding's sale, or still carrying a payout's note
 *    (the deposit may have been deleted, which deletes its sales, or the sale not tied yet). A
 *    payout whose deposit was deleted and whose note was typed in place of the app's can't be told
 *    from a correction, and converts: its figures stay the same;
 *  - money lent or repaid in cash (B27): marked `lentCash`, whatever became of its account since;
 *    or, without the mark (an older copy drops it when it edits the entry), on a money-lent
 *    account, unless it has Correct balance's own note.
 *  An entry that isn't found stays as it is and counts the same either way. */
export function isOldCorrection(t: Transaction, ctx: CorrectionContext): boolean {
  if (t.type !== "income" && t.type !== "expense") return false;
  if (t.excludeFromReports !== true || t.excludeFromBalance || t.lentCash) return false;
  const note = t.note ?? "";
  if (ctx.tied.has(t.id) || FD_PAYOUT_NOTES.some((p) => note.startsWith(p))) return false;
  if (ctx.lent.has(t.accountId)) return note === CORRECTION_NOTE;
  return true;
}

/** What `t` is in the ledger's Type filter and badge: its type, or "correction" for an old one. */
export function txnKind(t: Transaction, ctx: CorrectionContext): TxnType {
  return t.type !== "correction" && isOldCorrection(t, ctx) ? "correction" : t.type;
}

/** Can `t` be a correction? For a first pass over many entries: `txnKind` says whether it is. */
export const mayBeCorrection = (t: Pick<Transaction, "type" | "excludeFromReports">): boolean => t.type === "correction" || t.excludeFromReports === true;

/** The day of each account's last correction. It set what the account had at the end of that day, so a payment
 *  that was due by then is in the balance already, whether it is among the entries or not. */
export function correctedOn(transactions: readonly Transaction[], accounts: readonly Account[], events: readonly HoldingEvent[]): Map<ID, string> {
  const out = new Map<ID, string>();
  let ctx: CorrectionContext | undefined;
  for (const t of transactions) {
    if (!mayBeCorrection(t) || t.excludeFromBalance || t.date <= (out.get(t.accountId) ?? "")) continue;
    if (txnKind(t, (ctx ??= correctionContext(accounts, events))) === "correction") out.set(t.accountId, t.date);
  }
  return out;
}

/** `t`, an old correction, in the new form: the same entry with its own type. */
export function asCorrection(t: Transaction): Transaction {
  const { lowersBalance: _drop, ...rest } = t;
  void _drop;
  return { ...rest, type: "correction", ...(t.type === "expense" ? { lowersBalance: true } : {}) };
}

/** Whether the data is converted: it holds a correction of the new type. Correct balance then
 *  writes the new type, and an old one another device adds later (one that hadn't updated, or
 *  hadn't yet received the converted data) is converted too. */
export function correctionsConverted(transactions: readonly Pick<Transaction, "type">[]): boolean {
  return transactions.some((t) => t.type === "correction");
}

/** The old corrections in `transactions`, to convert. */
export function oldCorrections(transactions: readonly Transaction[], ctx: CorrectionContext): Transaction[] {
  return transactions.filter((t) => isOldCorrection(t, ctx));
}

/** `transactions` with every old correction converted at `stamp`'s time, when the list is
 *  converted (`correctionsConverted`); the same array when there is nothing to convert. A merge
 *  writes this (`mergeResult`): converted in a write of their own afterwards, they would end the
 *  offer to undo the merge. */
export function withCorrectionsConverted(
  transactions: Transaction[],
  ctx: CorrectionContext,
  stamp: { updatedAt: string },
): Transaction[] {
  if (!correctionsConverted(transactions) || !transactions.some((t) => isOldCorrection(t, ctx))) return transactions;
  return transactions.map((t) => (isOldCorrection(t, ctx) ? writtenByApp(asCorrection(t), stamp.updatedAt) : t));
}

/** +1 when a correction raises its account's balance, -1 when it lowers it. */
export function correctionSign(t: Pick<Transaction, "lowersBalance">): 1 | -1 {
  return t.lowersBalance ? -1 : 1;
}

/** The first release that reads corrections of their own type. */
export const CORRECTIONS_FROM = "1.1.0";

/** The first release whose card auto-pay keeps a payment that stands for a row of the paying
 *  account's imported file (`Transaction.importedAs`). An older one works it out from the charges
 *  again, and so changes or deletes it, on every device. */
export const FILE_PAYMENTS_FROM = "1.2.0";

/** Whether a sync file's `appVersion` is `from` or later. A file without one (written before
 *  v1.0.0) or from a development copy ("dev") isn't known to be. */
export function isFrom(appVersion: string | undefined, from: string): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(appVersion ?? "");
  if (!parts) return false;
  const want = from.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const have = Number(parts[i + 1]);
    if (have !== want[i]) return have > want[i];
  }
  return true;
}

/** A device whose latest sync file was written by a copy older than the version asked for. */
export interface DeviceBehind {
  /** Who the device syncs as (the name set under Google Drive sync). */
  author: string;
  /** When it last wrote to the folder, by its own clock. */
  savedAt: string;
  /** The version that wrote that file, when it recorded one. */
  appVersion?: string;
}

/** The devices in the sync folder, other than this one (`ownId`), whose LATEST file wasn't written
 *  by version `from` or later (`isFrom`). Converting corrections before they read them
 *  (`CORRECTIONS_FROM`) would have them count every correction as money leaving. Each device's latest
 *  file is its highest version. Files from copies too old to record a device are one entry. Oldest
 *  first. */
export function devicesBehind(
  files: readonly Pick<SnapshotMeta, "deviceId" | "author" | "savedAt" | "version" | "appVersion">[],
  ownId: string,
  from: string,
): DeviceBehind[] {
  const latest = new Map<string, (typeof files)[number]>();
  for (const f of files) {
    if (f.deviceId === ownId) continue;
    const key = f.deviceId.startsWith("__untagged:") ? "__untagged" : f.deviceId;
    const had = latest.get(key);
    if (!had || f.version > had.version || (f.version === had.version && f.savedAt > had.savedAt)) latest.set(key, f);
  }
  return [...latest.values()]
    .filter((f) => !isFrom(f.appVersion, from))
    .sort((a, b) => (a.savedAt < b.savedAt ? -1 : a.savedAt > b.savedAt ? 1 : 0))
    .map((f) => ({ author: f.author, savedAt: f.savedAt, ...(f.appVersion !== undefined ? { appVersion: f.appVersion } : {}) }));
}
