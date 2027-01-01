// Recurring payments that a bank's or card's file should have and doesn't. After a price rise the app has
// added 649 by itself and the file has 699: nothing matches the two, and both would count. The review says
// so before the import. Pure, and only said: nothing is blocked, changed or stored for it.

import { roundCents } from "../../../../lib/money/currency";
import { addDaysIso, daysBetweenIso, isValidIsoDate } from "../../../../lib/util/date";
import type { ID, RecurringRule, Transaction } from "../../model/types";
import { TWIN_DAYS } from "../balance-checks";
import { hasName } from "../names";
import { dueByAll, isUntouched, nextDue, parseRecurringId, ruleByEntry, termsOn } from "../recurring";
import { importTxnIdPrefix } from "./matches";
import { alikeAgain, isApart, isApartAgain, joinable, lookAlikes, type ReviewState } from "./review";
import { isImportedTransaction, type TxnImportPlan } from "./transactions";

export interface NotInFile {
  entry: Transaction;
  name: string;
  /** The rule has the same amount for the payment after this one: a new price has to be set there as well. */
  ahead: boolean;
  /** A row of the file that has its name and another amount, a few days off at most. Or a new one of the same
   *  amount that no entry has, on another day that is too far off to be asked about. */
  row?: Transaction;
  /** An earlier import brought that row in, of whatever amount, so both count already. */
  here?: true;
}

/** A row that may be one of the payments. `out`: it doesn't come in, so nothing counts twice. */
interface FileRow {
  row: Transaction;
  here?: boolean;
  out?: boolean;
}

/** How far back a file's days can begin before its first row, when there was no file for the days between. */
const BACK_DAYS = 31;
/** How far off a row of the same amount can be. Further, and it is nearer to the payment of another month. */
const OTHER_DAY = 15;

/** The first day that this file speaks for in an account. The last file spoke up to TWIN_DAYS before its last row,
 *  so the days after that are left to this one, which starts later: with a file for each month, the last ones of
 *  the month before. `first`: this file's first row. */
function daysBegin(accountId: ID, first: string, rows: readonly FileRow[], stored: readonly Transaction[]): string {
  const prefix = importTxnIdPrefix(accountId);
  // Of a row of this file that is here already, the last file had the days up to it as well.
  let last = rows.reduce((max, { row, here }) => (here && row.accountId === accountId && row.date > max ? row.date : max), "");
  for (const t of stored) {
    for (const id of t.importedAs ? [t.id, ...t.importedAs] : [t.id]) {
      if (!id.startsWith(prefix)) continue;
      const day = id.slice(prefix.length, prefix.length + 10);
      if (day < first && day > last && isValidIsoDate(day)) last = day;
    }
  }
  if (last === "") return first;
  const [next, back] = [addDaysIso(last, 1 - TWIN_DAYS), addDaysIso(first, -BACK_DAYS)];
  return next > first ? first : next > back ? next : back;
}

/** The payments of `recurring` that no file has confirmed and this one doesn't have either, by the answers so
 *  far: the ones that a row points at first, then by day. The file speaks for the days from where the last one
 *  of that account ended (`daysBegin`) to TWIN_DAYS before its last row, as the bank may book a payment later, and
 *  for a day near a row that points at the payment. A question that is still open about an entry is enough by
 *  itself. Once it was said that a payment is no other entry, only a new row that points at it counts.
 *  `reviewed`: the plan by these answers. */
export function notInFile(plan: TxnImportPlan, r: ReviewState, reviewed: TxnImportPlan, data: { transactions: readonly Transaction[]; recurring: readonly RecurringRule[] }, today: string): NotInFile[] {
  const unticked = (t: Transaction): boolean => r.leaveOut.has(plan.rowOf.get(t.id)!);
  const ruleOf = ruleByEntry(data.recurring);

  /** The entries that the file has or that go with this import, and the rows that are an entry already. */
  const has = new Set<ID>((reviewed.remove ?? []).map((t) => t.id));
  const taken = new Set<ID>();
  /** The rows that were asked about: one that is another payment by the answer isn't pointed at as this one. */
  const asked = new Set<ID>();
  for (const { n, row, stored } of lookAlikes(plan, r)) {
    asked.add(row.id);
    if (isApart(r, n)) continue;
    has.add(stored.id);
    taken.add(row.id);
  }
  for (const { n, row, stored } of alikeAgain(plan, r)) {
    asked.add(row.id);
    if (isApartAgain(r, n)) continue;
    has.add(stored.id);
    taken.add(row.id);
  }
  for (const { row, other, stored } of joinable(plan, r)) {
    if (r.pairs.answer === "separate" || (r.pairs.answer === "transfer" && r.pairs.except.has(plan.rowOf.get(row.id)!)) || unticked(row)) continue;
    taken.add(row.id);
    if (stored) has.add(other.id);
    else taken.add(other.id);
  }

  const rows: FileRow[] = [
    ...plan.transactions.map((row) => ({ row, out: unticked(row) })),
    ...plan.leftOut.map(({ row, stored }) => {
      // The row of an entry that isn't one itself: it was said to be that one.
      if (stored && (!isImportedTransaction(stored) || ruleOf(stored))) taken.add(row.id);
      return stored ? { row, here: true } : { row, out: !r.bring.has(plan.rowOf.get(row.id)!) };
    }),
    ...plan.turnedRows.map(({ row }) => ({ row, here: true })),
  ];
  if (rows.length === 0) return [];
  let [first, last] = [rows[0]!.row.date, rows[0]!.row.date];
  const accounts = new Set<ID>();
  /** By account, direction and day. */
  const byDay = new Map<string, FileRow[]>();
  for (const f of rows) {
    const { accountId, type, date } = f.row;
    if (date < first) first = date;
    if (date > last) last = date;
    accounts.add(accountId);
    const key = `${accountId}|${type}|${date}`;
    const list = byDay.get(key);
    if (list) list.push(f);
    else byDay.set(key, [f]);
  }
  const begins = new Map([...accounts].map((id) => [id, daysBegin(id, first, rows, data.transactions)]));
  const [from, to] = [[addDaysIso(first, -TWIN_DAYS), ...begins.values()].sort()[0]!, addDaysIso(last, TWIN_DAYS)];
  const sure = addDaysIso(last, -TWIN_DAYS);

  const found: NotInFile[] = [];
  const pairs: { m: NotInFile; f: FileRow; named: boolean; gap: number }[] = [];
  const answered = new Set<NotInFile>();
  for (const entry of data.transactions) {
    if (entry.date < from || entry.date > to || !accounts.has(entry.accountId) || entry.importedAs?.length || has.has(entry.id)) continue;
    const own = parseRecurringId(entry.id)?.due;
    const rule = ruleOf(entry);
    if ((own === undefined && !rule) || isImportedTransaction(entry)) continue;
    // Not due any more, as after a stop: the app asks about that one under Transactions.
    if (rule && isUntouched(entry) && !dueByAll(own!, [rule], today)) continue;
    const due = own ?? Object.entries(rule!.settled!).find(([, id]) => id === entry.id)![0];
    const next = rule && nextDue(rule, due);
    const m: NotInFile = { entry, name: rule?.name ?? entry.note ?? "A recurring payment", ahead: next !== undefined && termsOn(rule!, next).amount === termsOn(rule!, due).amount };
    found.push(m);
    if (rule?.settled?.[due] === entry.id && own !== undefined) answered.add(m);
    const type = entry.type === "transfer" ? "expense" : entry.type;
    for (let gap = -TWIN_DAYS; gap <= TWIN_DAYS; gap++) {
      for (const f of byDay.get(`${entry.accountId}|${type}|${addDaysIso(entry.date, gap)}`) ?? []) {
        // Of the same amount, only one that doesn't come in or is here. A new one is asked about.
        const same = roundCents(f.row.amount) === roundCents(entry.amount);
        const named = hasName(f.row.note, m.name) || (f.row.note !== undefined && hasName(m.name, f.row.note));
        if (same ? f.out || f.here : named) pairs.push({ m, f, named, gap: Math.abs(gap) });
      }
    }
  }
  // Each row is one payment at most: one with its name, the nearest, and one that doesn't come in last of all.
  pairs.sort((a, b) => Number(!!a.f.out) - Number(!!b.f.out) || Number(b.named) - Number(a.named) || a.gap - b.gap);
  const done = new Set<NotInFile>();
  const settled = new Set<NotInFile>();
  for (const { m, f } of pairs) {
    if (taken.has(f.row.id) || done.has(m)) continue;
    taken.add(f.row.id);
    done.add(m);
    if (f.out) settled.add(m);
    else Object.assign(m, { row: f.row }, f.here ? { here: true } : {});
  }
  const missing = found.filter(
    (m) => !settled.has(m) && (answered.has(m) ? m.row && !m.here : m.row !== undefined || (m.entry.date >= begins.get(m.entry.accountId)! && m.entry.date <= sure)),
  );
  // Of the rest, a row of the same amount on another day may be the payment after all: a new one is pointed at too.
  // With one that doesn't come in the file has the payment, and it counts once.
  const others: { m: NotInFile; f: FileRow; gap: number }[] = [];
  for (const m of missing) {
    if (m.row) continue;
    for (const f of rows) {
      const { row } = f;
      if (f.here || asked.has(row.id) || roundCents(row.amount) !== roundCents(m.entry.amount) || row.accountId !== m.entry.accountId || row.type !== m.entry.type) continue;
      const gap = Math.abs(daysBetweenIso(m.entry.date, row.date));
      if (gap <= OTHER_DAY) others.push({ m, f, gap });
    }
  }
  for (const { m, f } of others.sort((a, b) => Number(!!a.f.out) - Number(!!b.f.out) || a.gap - b.gap)) {
    if (m.row || settled.has(m) || taken.has(f.row.id)) continue;
    taken.add(f.row.id);
    if (f.out) settled.add(m);
    else m.row = f.row;
  }
  return missing.filter((m) => !settled.has(m)).sort((a, b) => Number(!a.row) - Number(!b.row) || daysBetweenIso(b.entry.date, a.entry.date));
}
