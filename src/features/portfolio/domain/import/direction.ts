// Which way each row of a bank or card file went (BUG-12, BUG-42). A file can say it with a sign,
// with two columns or with a word, and the same sign means opposite things in two files. So the
// app doesn't trust a guess: when the file has a running balance, each way of reading the rows is
// tried, and the right one is the one whose amounts add up to the change in that balance. When it
// has none, two columns or known words settle it, and anything else is a question for the person.
// Pure: nothing here writes anything.

import type { CsvTable } from "../../../../lib/util/csv";
import { markOf, norm, onlyInMarked, parseImportNumber, pick } from "./common";
import {
  distinctValues,
  toCanonicalTxnRows,
  type ImportedTxnKind,
  type TxnAmountMode,
  type TxnCanonicalRow,
  type TxnColumnMap,
  type TxnParseOptions,
  type TxnTypeMap,
} from "./transactions";

/** How a file's rows are read: the amount rules, without the dates. */
export interface Reading {
  mode: TxnAmountMode;
  singleKind: ImportedTxnKind;
  expenseIsNegative: boolean;
  /** Only the values whose meaning is known: a value missing here has to be asked about. */
  typeMap: TxnTypeMap;
  takesBack?: TxnParseOptions["takesBack"];
  minusIsReversal?: boolean;
  columnsTurned?: true;
  /** The file prints a balance below zero without its minus: it goes with `ReadingGuess.signed`. */
  belowZero?: true;
}

/** How well a reading fits the file's running balance. */
export interface BalanceProof {
  /** The changes from one balance to the next that could be checked, and how many the rows add up to. */
  steps: number;
  agree: number;
  /** The file lists its newest row first. */
  newestFirst: boolean;
  /** Changes that are exactly what the rows add up to, the other way round: read backwards. */
  against: number;
  /** Where the balance moved by something else than the rows say, by `off`: a row is missing from
   *  the file, or one was read wrong. `turned`: this one row went the other way. */
  gaps: { row: number; off: number; turned?: true }[];
  /** The rows no change in the balance shows: an account's oldest one, with nothing before it. */
  unchecked: number[];
  /** The balance after the file's latest row, as money you have (below 0 = owed), when the file is
   *  about one account. */
  last?: { date: string; balance: number };
}

const HALF_CENT = 0.005;

/** Is the balance column of a card or loan file what is owed? Most are: then it is written without
 *  a minus. One mostly below zero reads as a bank account's does, or the card was overpaid. */
function writtenAsOwed(table: CsvTable, map: TxnColumnMap): boolean {
  let above = 0;
  let below = 0;
  for (const r of table.rows) {
    const b = parseImportNumber((r[map.balance ?? ""] ?? "").trim()) ?? 0;
    if (b > 0) above++;
    else if (b < 0) below++;
  }
  return above >= below;
}

interface Line {
  /** The row in the file, from 0. */
  i: number;
  balance: number | null;
  /** What the row does to the money, null when it has an amount that wasn't read. */
  money: number | null;
  date?: string;
}

/** From one balance to the next (as money you have), and the rows between them, oldest first. */
interface Step {
  from: number;
  /** The row that has the balance `from`. The last of `lines` has `to`. */
  after: number;
  to: number;
  lines: Line[];
}

const same = (a: number, b: number): boolean => Math.abs(a - b) < HALF_CENT + Math.abs(a) * 1e-12;

/** The file's changes from one balance to the next. Each account in it has a balance of its own.
 *  The dates say which end is newest; when they are all one day, the order in which more of the
 *  amounts are what the balance moved by does. A row without a balance belongs to the next one that
 *  has it (some banks print one balance a day). Null with no balance to check against. */
function steps(
  table: CsvTable,
  map: TxnColumnMap,
  rows: readonly TxnCanonicalRow[],
  owed: boolean,
): { list: Step[]; newestFirst: boolean; last?: BalanceProof["last"] } | null {
  if (!map.balance) return null;
  const text = (i: number, col: string | undefined): string => (col ? (table.rows[i]?.[col] ?? "").trim() : "");
  const nothing = (raw: string): boolean => raw === "" || parseImportNumber(raw) === 0;
  const read = new Map(rows.map((r) => [r.row - 1, r]));
  const accounts = new Map<string, Line[]>();
  for (let i = 0; i < table.rows.length; i++) {
    const raw = text(i, map.balance);
    const balance = raw === "" ? null : parseImportNumber(raw);
    const r = read.get(i);
    const money = r ? (r.kind === "income" ? r.amount : -r.amount) : nothing(text(i, map.amount)) && nothing(text(i, map.credit)) ? 0 : null;
    const line: Line = { i, balance, money, ...(r ? { date: r.date } : {}) };
    const key = text(i, map.account);
    const list = accounts.get(key);
    if (list) list.push(line);
    else accounts.set(key, [line]);
  }
  const sign = owed ? -1 : 1;
  const walk = (lines: Line[]): Step[] => {
    const out: Step[] = [];
    let from: { to: number; i: number } | null = null;
    let between: Line[] = [];
    for (const l of lines) {
      between.push(l);
      if (l.balance === null) continue;
      const to = l.balance * sign;
      if (from !== null) out.push({ from: from.to, after: from.i, to, lines: between });
      from = { to, i: l.i };
      between = [];
    }
    return out;
  };
  // By size first: the order of the rows is the same whichever way they are read. With sizes that
  // fit both orders (two rows of the same amount), by the reading being tried.
  const fits = (list: Step[], size: (n: number) => number): number => list.filter((s) => same(size(s.to - s.from), size(moneyOf(s) ?? NaN))).length;
  const signed = (n: number): number => n;

  let list: Step[] = [];
  let newestFirst = false;
  let last: BalanceProof["last"];
  for (const lines of accounts.values()) {
    const dates = lines.flatMap((l) => (l.date === undefined ? [] : [l.date]));
    const up = walk(lines);
    const down = walk([...lines].reverse());
    const [first, end] = [dates[0] ?? "", dates[dates.length - 1] ?? ""];
    const oneDay = (): boolean => (fits(down, Math.abs) - fits(up, Math.abs) || fits(down, signed) - fits(up, signed)) > 0;
    const turned = first === end ? oneDay() : first > end;
    list = list.concat(turned ? down : up);
    newestFirst ||= turned;
    // The newest balance, and the date of its row (or of the newest dated row before it).
    const newestFirstLines = turned ? lines : [...lines].reverse();
    const at = newestFirstLines.findIndex((l) => l.balance !== null);
    const date = newestFirstLines.slice(at).find((l) => l.date !== undefined)?.date;
    if (at >= 0 && date !== undefined) last = { date, balance: newestFirstLines[at]!.balance! * sign };
  }
  if (list.length === 0) return null;
  return { list, newestFirst, ...(accounts.size === 1 && last ? { last } : {}) };
}

/** What the rows of a step add up to, null when one of them wasn't read. */
const moneyOf = (s: Step): number | null => s.lines.reduce<number | null>((sum, l) => (sum === null || l.money === null ? null : sum + l.money), 0);

function check(table: CsvTable, map: TxnColumnMap, rows: readonly TxnCanonicalRow[], owed: boolean): BalanceProof | null {
  const found = steps(table, map, rows, owed);
  if (!found) return null;
  const proof: BalanceProof = { steps: 0, agree: 0, against: 0, newestFirst: found.newestFirst, gaps: [], unchecked: [], ...(found.last ? { last: found.last } : {}) };
  const checked = new Set<number>();
  for (const s of found.list) {
    const money = moneyOf(s);
    if (money === null) continue;
    proof.steps++;
    for (const l of s.lines) checked.add(l.i + 1);
    if (same(s.to - s.from, money)) {
      proof.agree++;
      continue;
    }
    const turned = same(s.to - s.from, -money);
    if (turned) proof.against++;
    const moved = s.lines.filter((l) => l.money !== 0);
    const one = turned && moved.length === 1 ? moved[0] : undefined;
    proof.gaps.push({ row: (one ?? s.lines[s.lines.length - 1]!).i + 1, off: s.to - s.from - money, ...(one ? { turned: true } : {}) });
  }
  proof.unchecked = rows.filter((r) => !checked.has(r.row)).map((r) => r.row);
  return proof.steps === 0 ? null : proof;
}

/** Some banks print a balance below zero without a minus. Then the changes add up to the rows the wrong
 *  way round, and one that crosses zero to neither. The table with a minus on each balance that the
 *  rows, read by what the file says beside them (`read`), show to be below zero, or null when none is.
 *  `sure`: a balance of the same account is above it. Otherwise it could as well be the words that are
 *  the other way round. Beside an account that is above it, one that is always below counts when the
 *  words are about nothing but the direction (`plainly`): those mean the same in the whole file. A
 *  "Fee" can have been given back. `owed` as in `steps`. */
function withItsMinus(table: CsvTable, map: TxnColumnMap, read: readonly TxnCanonicalRow[], owed: boolean, plainly: boolean): { table: CsvTable; sure: boolean } | null {
  const col = map.balance;
  if (!col || table.rows.some((r) => (parseImportNumber((r[col] ?? "").trim()) ?? 0) < 0)) return null;
  const below = new Set<number>();
  /** The rows of accounts that are never above zero. */
  let always: number[] = [];
  let above = false;
  const lastRow = (s: Step): number => s.lines[s.lines.length - 1]!.i;
  /** One account: each balance as printed (0) or below zero (1), the way that leaves the fewest changes
   *  that don't add up. It crosses zero only where the rows say that it does. */
  const settle = (run: readonly Step[]): void => {
    let off = [0, 0];
    const came: number[][] = [];
    for (const s of run) {
      const money = moneyOf(s) ?? NaN;
      const fits = (was: number, k: number): boolean => same((k ? -s.to : s.to) - (was ? -s.from : s.from), money);
      const stays = [0, 1].map((k) => off[k]! + (fits(k, k) ? 0 : 1));
      const crosses = [0, 1].map((k) => (fits(1 - k, k) ? off[1 - k]! : Infinity));
      came.push([0, 1].map((k) => (crosses[k]! < stays[k]! ? 1 - k : k)));
      off = [0, 1].map((k) => Math.min(stays[k]!, crosses[k]!));
    }
    let k = off[1]! < off[0]! ? 1 : 0;
    const under: number[] = [];
    let over = false;
    for (let n = run.length; n >= 0; n--) {
      const [row, balance] = n === 0 ? [run[0]!.after, run[0]!.from] : [lastRow(run[n - 1]!), run[n - 1]!.to];
      if (balance !== 0 && k === 1) under.push(row);
      if (balance !== 0 && k === 0) over = true;
      if (n > 0) k = came[n - 1]![k]!;
    }
    above ||= over;
    if (over) for (const row of under) below.add(row);
    else always = always.concat(under);
  };
  let run: Step[] = [];
  for (const s of steps(table, map, read, owed)?.list ?? []) {
    if (run.length > 0 && lastRow(run[run.length - 1]!) !== s.after) {
      settle(run);
      run = [];
    }
    run.push(s);
  }
  if (run.length > 0) settle(run);
  if (plainly || !above) for (const row of always) below.add(row);
  return below.size === 0 ? null : { table: { ...table, rows: table.rows.map((r, i) => (below.has(i) ? { ...r, [col]: `-${r[col]!.trim()}` } : r)) }, sure: above };
}

/** Check `rows` (the file read one way) against its running balance. `debt`: the account is a card
 *  or loan, and `owed`: its balance is what is owed (`ReadingGuess.owed`). When nothing says how the
 *  balance is written, it is taken the way that fits the rows. A step with a row that wasn't read
 *  isn't counted. Null when there is nothing to check. */
export function proveByBalance(table: CsvTable, map: TxnColumnMap, rows: readonly TxnCanonicalRow[], debt: boolean, owed?: boolean): BalanceProof | null {
  if (!debt) return check(table, map, rows, false);
  if (owed !== undefined) return check(table, map, rows, owed);
  const usual = writtenAsOwed(table, map);
  const proof = check(table, map, rows, usual);
  return proof && proof.against > proof.agree ? check(table, map, rows, !usual) : proof;
}

/** A reading is proved when the balance agrees with most of the file and next to no row goes the
 *  other way. In a file of plain amounts "all of it out" agrees with every row that went out, so
 *  there one row that came in is enough to show it wrong. */
export const isProved = (p: BalanceProof | null, mode: TxnAmountMode): boolean =>
  p !== null && p.agree > 0 && p.agree * 2 >= p.steps && (mode === "single" ? p.against === 0 : p.against * 10 <= p.agree);

/** The rows a person can turn round one by one: those the balance shows went the other way, and
 *  those only the balance could tell and doesn't (`BalanceProof.unchecked`). With a type column those
 *  are the rows whose word says nothing by itself (`saysNothing`). */
export const turnable = (p: BalanceProof | null, mode: TxnAmountMode, saysNothing: (row: number) => boolean = () => false): number[] =>
  p === null ? [] : [...p.gaps.filter((g) => g.turned).map((g) => g.row), ...p.unchecked.filter((n) => mode === "single" || mode === "balance" || (mode === "typeColumn" && saysNothing(n)))];

/** The rows with what the person said about single ones (`kinds`, by row number). */
export function withKinds(rows: TxnCanonicalRow[], kinds: ReadonlyMap<number, ImportedTxnKind>, can: readonly number[]): TxnCanonicalRow[] {
  const said = new Map(can.flatMap((n) => (kinds.has(n) ? [[n, kinds.get(n)!] as const] : [])));
  return said.size === 0 ? rows : rows.map((r) => ({ ...r, kind: said.get(r.row) ?? r.kind }));
}

// Whole words, each one side only. "Payment" is on neither: on a card it is money in.
const OUT_WORDS = new Set(["dr", "debit", "debited", "withdrawal", "withdraw", "withdrawn", "paid", "expense", "purchase", "spent", "spend", "out", "sent", "charge", "charged", "charges", "fee", "fees", "tax", "sale"]);
const IN_WORDS = new Set(["cr", "credit", "credited", "deposit", "deposited", "received", "receipt", "income", "salary", "in", "dividend", "cashback", "refund", "refunded"]);

// These turn the word beside them round ("Purchase reversal"), so such a value says nothing sure.
const TURNING_WORDS = new Set(["reversal", "reversed", "reverse", "revert", "return", "returned", "chargeback", "cancelled", "canceled", "cancellation", "adjustment"]);

/** A column with such words is about how the money moved, not about what it was for ("Food", "Rent"). */
const MOVING_WORDS = new Set([...TURNING_WORDS, "interest", "payment", "transfer"]);

/** What a value of a type column says about the direction, or undefined when it doesn't say.
 *  "Credit card" and "debit card" name how it was paid, not which way the money went, and a value
 *  with words of both sides says nothing sure. A refund is money in whatever it is a refund of
 *  ("POS purchase refund"). "Interest", also "Interest paid", is money in on savings and money out
 *  on a card. */
export function directionOfWord(value: string): ImportedTxnKind | undefined {
  const s = norm(value).replace(/[^a-z]+/g, " ").replace(/\bcharge back\b/g, "chargeback").replace(/\b(credit|debit) card\b/g, " ").replace(/\bincome tax\b/g, "tax");
  const all = s.split(" ").filter(Boolean);
  if (all.some((w) => TURNING_WORDS.has(w))) return undefined;
  if (all.some((w) => w === "refund" || w === "refunded")) return "income";
  if (all.length === 1 && (all[0] === "c" || all[0] === "d")) return all[0] === "c" ? "income" : "expense";
  const words = all.includes("interest") ? all.filter((w) => w !== "paid") : all;
  const out = words.some((w) => OUT_WORDS.has(w));
  const inn = words.some((w) => IN_WORDS.has(w));
  return out === inn ? undefined : out ? "expense" : "income";
}

/** What each value of the type column means, going by the running balance: a row whose amount is
 *  exactly the change in the balance shows its own direction, whatever the word is. A value whose
 *  rows show both, or none, is left out. */
function typesByBalance(table: CsvTable, map: TxnColumnMap, base: Pick<TxnParseOptions, "dayFirst" | "maxDate">, owed: boolean): TxnTypeMap {
  const all = toCanonicalTxnRows(table, map, { ...base, mode: "single", singleKind: "expense" }).rows;
  const seen = new Map<string, Set<ImportedTxnKind>>();
  for (const { from, to, lines } of steps(table, map, all, owed)?.list ?? []) {
    if (lines.length !== 1) continue;
    const type = (table.rows[lines[0]!.i]?.[map.type!] ?? "").trim();
    const size = Math.abs(lines[0]!.money ?? 0);
    if (type === "" || size === 0 || !same(Math.abs(to - from), size)) continue;
    const kinds = seen.get(type) ?? new Set<ImportedTxnKind>();
    kinds.add(to > from ? "income" : "expense");
    seen.set(type, kinds);
  }
  return Object.fromEntries([...seen].filter(([, k]) => k.size === 1).map(([v, k]) => [v, [...k][0]!]));
}

/** A row with an amount, and which way it says it went, by its word or by its mark. */
interface Seen {
  /** Its number, from 1. */
  row: number;
  minus: boolean;
  says?: ImportedTxnKind;
  /** The word is "debit" or "deposit", say, so it is about nothing but the direction. */
  plainly?: boolean;
}

/** A way of reading the file, and what speaks against it. */
interface Way {
  reading: Reading;
  /** Which way each row then went. A row that has to be asked about first is missing. */
  kinds: ReadonlyMap<number, ImportedTxnKind>;
  points: number;
  proof?: BalanceProof;
  owed?: boolean;
}

// What speaks against a way of reading a file, in points. A row whose own word says otherwise is a
// refund or a fee that was taken back: there are some, but a wrong reading has many.
const AGAINST_ITS_WORD = 2;
/** The sign says it, and not the word "debit" or "credit": why would the file have both? */
const AGAINST_DEBIT = 4;
/** On a card, more than a third of the rows without such a word came in. */
const MANY_IN = 2;
/** A bank that writes the money going out without a minus. */
const BANK_PLUS_OUT = 2;
/** A card balance that is the credit left, or that was overpaid. On a loan there is no such thing. */
const NOT_OWED = { card: 1, loan: 3 };
/** Every amount has a minus, and it says nothing. */
const ALL_MINUS = 6;
/** The words say it, but most of the rows of one side were taken back. */
const MOSTLY_BACK = 4;
/** The best way is taken when the next one has this many points more, and three times as many. */
const CLEAR = 2;

const isClear = (best: Way, next: Way): boolean => next.points >= best.points + CLEAR && next.points >= 3 * best.points;

/** The rows that the balance says nothing about, or that don't add up to it. */
const unshown = (p: BalanceProof | undefined): Set<number> => new Set(p ? [...p.unchecked, ...p.gaps.map((g) => g.row)] : []);

/** The rows of which two ways say something different. */
const differ = (a: Way, b: Way): number[] => [...a.kinds].flatMap(([row, kind]) => (b.kinds.has(row) && b.kinds.get(row) !== kind ? [row] : []));

/** A file of plain amounts, with the signs its running balance shows: a minus on each amount the
 *  balance went down by. An amount no change in the balance shows (the oldest row's) gets the sign
 *  most of the others have. The same table when the balance shows none. */
export function signByBalance(table: CsvTable, map: TxnColumnMap, base: Pick<TxnParseOptions, "dayFirst" | "maxDate">): CsvTable {
  const all = toCanonicalTxnRows(table, map, { ...base, mode: "single", singleKind: "expense" }).rows;
  const down = new Map<number, boolean>();
  for (const { from, to, lines } of steps(table, map, all, false)?.list ?? []) {
    const moved = lines.filter((l) => l.money !== 0);
    if (moved.length === 1 && same(Math.abs(to - from), Math.abs(moved[0]!.money ?? NaN))) down.set(moved[0]!.i, to < from);
  }
  if (down.size === 0) return table;
  const most = [...down.values()].filter(Boolean).length * 2 > down.size;
  const minus = (r: Record<string, string>): Record<string, string> => ((parseImportNumber(r[map.amount] ?? "") ?? 0) > 0 ? { ...r, [map.amount]: `-${r[map.amount]!.trim()}` } : r);
  return { ...table, rows: table.rows.map((r, i) => ((down.get(i) ?? most) ? minus(r) : r)) };
}

export interface ReadingGuess {
  reading: Reading;
  /** What settled it: the running balance, the file's own columns, or its words. Undefined: nothing
   *  did, and `reading` is only where the question starts. */
  by?: "balance" | "columns" | "words";
  proof: BalanceProof | null;
  /** On a card or loan: is the file's balance what is owed? Undefined while nothing says so. */
  owed?: boolean;
  /** The table with a minus on the balances below zero, when the file prints them without one. */
  signed?: CsvTable;
  /** Values of the type column that say nothing by themselves: what they mean is what the balance
   *  shows for them. */
  shown?: readonly string[];
  /** When one answer about one row settles it: the row, and the reading that follows from each. */
  ask?: {
    /** The row in the file, from 0. */
    row: number;
    /** The file has words that say it, but with its signs they can be read in two ways. */
    words: boolean;
    /** Its words or columns say one thing and its balance another, unless that is below zero without a
     *  minus. */
    balance?: true;
    /** The rows can go the way they did in the last file too, which isn't the likely one here. */
    unlike?: true;
    /** With `words`, the first row with the other sign that the two answers read differently. */
    other?: number;
    answers: Record<ImportedTxnKind, Answered>;
  };
}

/** How the file reads after an answer, and how many of its rows then went out and came in. */
export interface Answered {
  reading: Reading;
  out: number;
  in: number;
  /** The rows it doesn't settle: their word has to be asked about, or nothing shows it. */
  open: number;
  /** Which way each row then goes, by its number (from 1). */
  kinds: ReadonlyMap<number, ImportedTxnKind>;
}

/** The same rows, each the other way. */
const turnedRound = (r: Reading): Reading => ({
  ...r,
  ...(r.mode === "debitCredit" ? { columnsTurned: true } : {}),
  singleKind: r.singleKind === "expense" ? "income" : "expense",
  expenseIsNegative: !r.expenseIsNegative,
  typeMap: Object.fromEntries(Object.entries(r.typeMap).map(([k, v]) => [k, v === "expense" ? "income" : v === "income" ? "expense" : v])),
});

/** Do the amounts have "CR" or "DR" written next to them? */
export const marked = (table: CsvTable, map: TxnColumnMap): boolean => !map.credit && table.rows.some((r) => markOf(r[map.amount] ?? "") !== undefined);

/** More values than this in a type column aren't a list of directions. */
const MOST_TYPES = 12;

/** On a card or loan this word alone is money in. As a purchase can be called that too, it counts
 *  as a sign of how the file reads, not as an answer. */
const PAYMENT = /^payments?( thank you)?$/;

/** What the accounts and dates of the file say about reading it. */
export interface GuessOptions extends Pick<TxnParseOptions, "dayFirst" | "maxDate" | "skipStatus"> {
  /** The account is a card or loan. Null when it isn't known (the file has rows of both kinds):
   *  its balance then can't say which way the money went. */
  debt: boolean | null;
  /** The account is a loan, where most rows are repayments. On a card most are purchases. */
  loan?: boolean;
  /** How the account's last file was read (`PastReading.reading`): when the balance fits that too, it
   *  isn't passed over without a question. */
  last?: Reading;
}

/** The way of reading the file that its own balance, columns or words settle. Each way it can be read
 *  is weighed by what speaks against it; when two that differ come out close, the person is asked. */
export function guessReading(table: CsvTable, map: TxnColumnMap, opts: GuessOptions): ReadingGuess {
  const base = { dayFirst: opts.dayFirst, maxDate: opts.maxDate, skipStatus: opts.skipStatus };
  const debt = opts.debt ?? false;
  if (opts.debt === null) map = { ...map, balance: undefined };
  let plain: Reading = { mode: "single", singleKind: "expense", expenseIsNegative: !debt, typeMap: {} };
  const read = new Map<string, TxnCanonicalRow[]>();
  const rowsOf = (r: Reading): TxnCanonicalRow[] => {
    const key = JSON.stringify(r);
    let rows = read.get(key);
    if (!rows) read.set(key, (rows = toCanonicalTxnRows(r.mode === "balance" ? signByBalance(table, map, base) : table, map, { ...base, ...r }).rows));
    return rows;
  };

  // --- what the file says by itself ---
  const byMark = marked(table, map);
  const values = distinctValues(table, map.type);
  const byWord: TxnTypeMap = {};
  for (const v of values) {
    const kind = directionOfWord(v);
    if (kind) byWord[v] = kind;
  }
  const knownWords = Object.keys(byWord).length;
  // A column that marks one side only ("CR", or nothing): no mark is the other side.
  const [only, ...others] = values;
  if (only !== undefined && others.length === 0 && /^(cr|dr|credit|debit|c|d)\.?$/i.test(only) && table.rows.some((r) => (r[map.type!] ?? "").trim() === "")) {
    byWord[""] = byWord[only] === "income" ? "expense" : "income";
  }
  const seen: Seen[] = map.credit
    ? []
    : rowsOf(plain).map(({ row }) => {
        const cells = table.rows[row - 1]!;
        const minus = (parseImportNumber((cells[map.amount] ?? "").trim()) ?? 0) < 0;
        const word = (cells[map.type ?? ""] ?? "").trim();
        const known = pick(byWord, word) as ImportedTxnKind | undefined;
        const says = byMark ? (minus ? "expense" : "income") : map.type ? (known ?? (debt && PAYMENT.test(norm(word)) ? "income" : undefined)) : undefined;
        return { row, minus, ...(says ? { says } : {}), ...(/^(debit(ed)?|credit(ed)?|withdrawal|deposit|dr|cr|d|c)\.?$/i.test(word) ? { plainly: true } : {}) };
      });
  const hasMinus = seen.some((s) => s.minus) || (map.credit !== undefined && table.rows.some((r) => [map.amount, map.credit!].some((col) => (parseImportNumber((r[col] ?? "").trim()) ?? 0) < 0)));
  const evidence = seen.some((s) => s.says);
  const bySign = (minusIsOut: boolean): Reading => ({ ...plain, mode: "sign", expenseIsNegative: minusIsOut });
  const usual = debt && writtenAsOwed(table, map);
  /** The rows as the file's own columns, marks or words say. */
  const told: Reading | null = map.credit ? { ...plain, mode: "debitCredit" } : byMark ? bySign(true) : knownWords > 0 ? { ...plain, mode: "typeColumn", typeMap: byWord } : null;
  // On a bank account a minus says it as well as a word: money out. It does so on every row, and a word like
  // "Charges" only on a few. Where the money going out mostly has none, a minus takes a row back.
  const outs = seen.filter((s) => (s.minus ? s.says !== "income" : s.says === "expense"));
  const own = opts.debt === false && outs.filter((s) => s.minus).length * 2 > outs.length ? bySign(true) : told;
  const below = own && withItsMinus(table, map, rowsOf(own), usual, seen.every((s) => !s.says || s.plainly === true || byMark));
  // On a card or loan, a balance that is all on the other side is the credit left, which is tried below.
  const signed = below && (below.sure || !debt) ? { signed: below.table } : {};
  if (below?.sure) {
    table = below.table;
    plain = { ...plain, belowZero: true };
  }

  // --- weighing one way against another ---
  const weigh = (reading: Reading, extra: number, more: Pick<Way, "proof" | "owed"> = {}): Way => {
    const kinds = new Map(rowsOf(reading).map((r) => [r.row, r.kind]));
    const guessed = reading.mode === "single" || reading.mode === "balance" ? unshown(more.proof) : new Set();
    let points = extra;
    /** The rows with no such word, and those that went the way theirs says, less those that didn't. */
    const rest = { expense: 0, income: 0 };
    const right = { expense: 0, income: 0 };
    for (const s of seen) {
      const kind = kinds.get(s.row);
      if (kind === undefined) {
        // Where the words say it, that sign only takes a row back. On another word it is unexplained.
        if (reading.takesBack && s.minus === (reading.takesBack.sign === "-")) points += AGAINST_ITS_WORD;
      } else if (!s.says) rest[kind] += guessed.has(s.row) ? 0 : 1;
      else if (s.says === kind) right[kind]++;
      else {
        right[s.says]--;
        points += s.plainly && !reading.takesBack ? AGAINST_DEBIT : AGAINST_ITS_WORD;
      }
    }
    if (reading.takesBack && Math.min(right.expense, right.income) < 0) points += MOSTLY_BACK;
    if (debt && !opts.loan && rest.income * 2 > rest.expense) points += MANY_IN;
    return { reading, kinds, points, ...more };
  };
  /** The two ways the file can be read, as a question about one row of which they differ. */
  const askAbout = (best: Way, next: Way): NonNullable<ReadingGuess["ask"]> => {
    const rows = differ(best, next);
    const noted = new Map(rowsOf(best.reading).map((r) => [r.row, r.note]));
    // One the balance doesn't show, or shows to be another way, would say nothing about the rest.
    const odd = unshown(best.proof);
    const good = rows.filter((r) => !odd.has(r));
    const list = good.length > 0 ? good : rows;
    const outs = list.filter((r) => best.kinds.get(r) === "expense");
    const like = outs.length * 2 >= list.length ? outs : list.filter((r) => best.kinds.get(r) === "income");
    const row = like.find((r) => noted.get(r)) ?? like[0]!;
    const answered = (w: Way): Answered => {
      const nothing = new Set(w.reading.mode === "balance" ? w.proof?.unchecked : []);
      const kinds = new Map([...w.kinds].filter(([r]) => !nothing.has(r)));
      const out = [...kinds.values()].filter((k) => k === "expense").length;
      return { reading: w.reading, out, in: kinds.size - out, open: (map.credit ? kinds.size : seen.length) - kinds.size, kinds };
    };
    const [a, b] = best.kinds.get(row) === "expense" ? [best, next] : [next, best];
    const signOf = new Map(seen.map((s) => [s.row, s.minus]));
    const other = evidence ? rows.find((r) => signOf.get(r) !== signOf.get(row)) : undefined;
    return { row: row - 1, words: evidence, ...(other !== undefined ? { other: other - 1 } : {}), answers: { expense: answered(a), income: answered(b) } };
  };
  /** The best of `ways`, and the next one that differs from it when it isn't clear. */
  const decide = (ways: readonly Way[]): { best: Way; next?: Way } => {
    const [best, ...rest] = [...ways].sort((a, b) => a.points - b.points);
    return { best: best!, next: rest.find((w) => !isClear(best!, w) && differ(best!, w).length > 0) };
  };
  const worded = (sign: "+" | "-"): Reading => ({ ...plain, mode: "typeColumn", typeMap: byWord, takesBack: { sign, values: Object.keys(byWord) } });
  /** What speaks against a way of writing a file, whatever its rows say. */
  const unusual = (r: Reading): number => (r.takesBack?.sign === "+" ? ALL_MINUS : opts.debt === false && r.mode === "sign" && !r.expenseIsNegative ? BANK_PLUS_OUT : 0);

  // --- by the running balance ---
  if (map.balance) {
    const candidates = (owed: boolean): Reading[] => {
      // A bank account in a ledger has its columns the other way round: a debit is money in.
      const ledger = told && !debt ? [turnedRound(told)] : [];
      if (map.credit) return [{ ...plain, mode: "debitCredit" }, { ...plain, mode: "debitCredit", minusIsReversal: true }, ...ledger];
      if (byMark) return [bySign(true), ...ledger];
      return [
        ...(hasMinus ? [bySign(true), bySign(false)] : []),
        ...(map.type && values.length <= MOST_TYPES ? [{ ...plain, mode: "typeColumn", typeMap: { ...byWord, ...typesByBalance(table, map, base, owed) } } as const] : []),
        ...(hasMinus && knownWords > 0 ? [worded("-"), worded("+")] : []),
        ...(hasMinus ? [] : ([{ ...plain, singleKind: "expense" }, { ...plain, singleKind: "income" }, { ...plain, mode: "balance", expenseIsNegative: !owed }] as const)),
      ];
    };
    const ways: Way[] = [];
    // A card's balance fits a way of reading and its opposite alike, one as what is owed and the
    // other as the credit left, so both are weighed.
    for (const owed of debt ? [usual, !usual] : [false]) {
      const extra = (r: Reading): number => unusual(r) + (owed === usual ? 0 : opts.loan ? NOT_OWED.loan : NOT_OWED.card);
      const tried = candidates(owed).map((reading) => ({ reading, proof: check(table, map, rowsOf(reading), owed) }));
      // The first of the best: the list is in the order to prefer them when two read alike. What the
      // words say is weighed too, as the two can differ on a row that no change in the balance shows.
      const most = tried.reduce((n, { proof }) => Math.max(n, proof?.agree ?? 0), 0);
      const good = tried.filter(({ reading, proof }) => proof?.agree === most && isProved(proof, reading.mode));
      good.forEach(({ reading, proof }, i) => {
        if (i > 0 && !reading.takesBack) return;
        ways.push(weigh(reading, extra(reading), { proof: proof!, owed }));
        // On one day with the same amount twice, it can also add up the other way, in the other order.
        if (map.credit || byMark || reading.mode === "sign" || reading.takesBack) return;
        const other = turnedRound(reading);
        const also = check(table, map, rowsOf(other), owed);
        if (also && also.agree >= most && isProved(also, other.mode)) ways.push(weigh(other, extra(other), { proof: also, owed }));
      });
    }
    const found = (w: Way): Pick<ReadingGuess, "reading" | "proof" | "shown" | "signed"> => {
      const shown = Object.keys(w.reading.typeMap).filter((word) => !pick(byWord, word));
      return { reading: w.reading, proof: w.proof!, ...(shown.length > 0 ? { shown } : {}), ...signed };
    };
    if (below && !below.sure && !debt) {
      // All of them can be below zero. The words can also be the other way round, which the file doesn't say.
      const typeMap = own!.mode === "typeColumn" ? { ...typesByBalance(below.table, map, base, false), ...byWord } : {};
      const reading: Reading = { ...own!, typeMap, belowZero: true };
      const proof = check(below.table, map, rowsOf(reading), false);
      const way = weigh(reading, 0, { proof: proof ?? undefined });
      const other = ways.length > 0 ? decide(ways).best : undefined;
      if (isProved(proof, reading.mode)) {
        if (!other) return { ...found(way), by: "balance" };
        if (differ(way, other).length > 0) return { ...found(way), ask: { ...askAbout(way, other), balance: true } };
      }
    }
    // A balance that goes against the word "debit" or "credit" however it is read is out of step, as in a
    // file sorted again by date in a spreadsheet: only some of its changes still add up.
    // Two columns or "Dr" and "Cr" marks turned round, as in a ledger, need nearly all of its changes.
    const few = (p: BalanceProof): boolean => (p.steps - p.agree) * 10 > p.agree;
    const wordsStand = map.credit || byMark
      ? ways.every((w) => (map.credit ? w.reading.columnsTurned : !w.reading.expenseIsNegative) && few(w.proof!))
      : !hasMinus && seen.every((s) => s.plainly) && ways.every((w) => seen.some((s) => (w.kinds.get(s.row) ?? s.says) !== s.says));
    if (ways.length > 0 && !wordsStand) {
      const { best, next } = decide(ways);
      if (next) return { ...found(best), ask: askAbout(best, next) };
      const before = opts.last && weigh(opts.last, 0);
      const asBefore = before && differ(best, before).length > 0 ? ways.find((w) => differ(w, before).length === 0) : undefined;
      if (asBefore) return { ...found(best), ask: { ...askAbout(best, asBefore), unlike: true } };
      return { ...found(best), by: "balance", ...(debt ? { owed: best.owed } : {}) };
    }
  }

  // --- by columns, marks and words ---
  /** Settled by what the file says, with the balance as it fits that. */
  const settled = (reading: Reading, by?: ReadingGuess["by"]): ReadingGuess => {
    const owed = opts.loan ? usual : undefined;
    return { reading, by, proof: proveByBalance(table, map, rowsOf(reading), debt, owed), ...(owed === undefined ? {} : { owed }), ...signed };
  };
  if (map.credit) return settled({ ...plain, mode: "debitCredit" }, "columns");
  // "200.00 Cr", or "500.00 Dr": the amount says it itself (tidyNumbers gives the rest a minus).
  if (byMark) return settled(bySign(true), "words");
  if (hasMinus && evidence) {
    // Beside words, a minus can say which way the money went, or take back what the word says.
    const ways = [...(knownWords > 0 ? [worded("-")] : []), bySign(true), bySign(false), ...(knownWords > 0 ? [worded("+")] : [])];
    const { best, next } = decide(ways.map((r) => weigh(r, unusual(r))));
    if (next) return { ...settled(best.reading), ask: askAbout(best, next) };
    return settled(best.reading, best.reading.mode === "sign" || values.every((v) => pick(byWord, v)) ? "words" : undefined);
  }
  const asking = (reading: Reading): ReadingGuess => {
    const ways = [reading, turnedRound(reading)].map((r) => weigh(r, 0));
    return { ...settled(reading), ...(ways[0]!.kinds.size > 0 ? { ask: askAbout(ways[0]!, ways[1]!) } : {}) };
  };
  if (hasMinus) return asking({ ...plain, mode: "sign" });
  const moving = values.length <= MOST_TYPES && values.some((v) => norm(v).split(/[^a-z]+/).some((w) => MOVING_WORDS.has(w)));
  if (knownWords > 0 || moving) return settled({ ...plain, mode: "typeColumn", typeMap: byWord }, knownWords === values.length ? "words" : undefined);
  return asking(plain);
}

/** What this device remembers of how an account's last file was read, for the next one like it. */
export interface PastReading {
  reading?: Reading;
  /** What in the file said otherwise when the person chose it: their choice goes before the same
   *  evidence in the next file, not before a stronger one. */
  over?: ReadingGuess["by"];
  /** The amounts had CR or DR next to them: "in" when only the money coming in had. */
  marks?: "in" | "all";
}

/** How much a guess is worth: the balance proves it, columns and words only say it. */
const weight = (by: ReadingGuess["by"]): number => (by === undefined ? 0 : by === "balance" ? 2 : 1);

/** Beside words or two columns: is it known what an amount with the other sign is? */
const saysWhatMinusIs = (r: Reading): boolean => r.takesBack !== undefined || r.minusIsReversal !== undefined;

/** The last file's reading, with the words this one has beside them that say it by themselves. */
function withKnownWords(table: CsvTable, map: TxnColumnMap, r: Reading): Reading {
  if (r.mode !== "typeColumn") return r;
  const more: TxnTypeMap = {};
  for (const v of distinctValues(table, map.type)) {
    const kind = pick(r.typeMap, v) ? undefined : directionOfWord(v);
    if (kind) more[v] = kind;
  }
  return { ...r, typeMap: { ...r.typeMap, ...more }, ...(r.takesBack ? { takesBack: { ...r.takesBack, values: [...r.takesBack.values, ...Object.keys(more)] } } : {}) };
}

/** How a file is read, and what of that comes from the last one. */
export interface ChosenReading {
  reading: Reading;
  /** It is read as the last file was. */
  asLast: boolean;
  /** Values of the type column that mean what they did in the last file, as this one doesn't show it. */
  filled: readonly string[];
  /** As `ReadingGuess.owed`, for this reading. */
  owed?: boolean;
}

/** The reading of a file: as the person said for it, else as its account's last file was read, else
 *  as it shows itself. One that shows it goes by its own rows, unless the person had said otherwise
 *  about the same kind of evidence, and always when its balance adds up better than read as the last
 *  one. `table` is the file as it was tidied with `past`. */
export function chooseReading(table: CsvTable, map: TxnColumnMap, opts: GuessOptions, guess: ReadingGuess, said: Reading | null, types: TxnTypeMap, past: PastReading | null): ChosenReading {
  // Without the marks its amounts had, the last file's signs say nothing about this one. Nor does
  // "all the same way" when this file has words for it.
  const lost = (past?.marks === "all" && !marked(table, map)) || (past?.reading?.mode === "single" && guess.reading.mode === "typeColumn");
  // Nor does one that doesn't say what a minus is, when that is what is asked.
  const silent = past?.reading && guess.ask && !guess.ask.balance && (past.reading.mode === "typeColumn" || past.reading.mode === "debitCredit") && !saysWhatMinusIs(past.reading);
  // A balance can fit both ways, a card's as what is owed and as the credit left. Without words or
  // two columns, how the last file looked doesn't settle that, only what the person said about it: so it
  // is asked once.
  const both = guess.ask && !guess.ask.balance && past?.over !== "balance" && (guess.ask.unlike || (!guess.ask.words && !map.credit && isProved(guess.proof, guess.reading.mode)));
  let last = past?.reading && !lost && !silent && !both && weight(guess.by) <= weight(past.over) ? withKnownWords(table, map, past.reading) : undefined;
  let base = said ?? last ?? guess.reading;
  if (base !== guess.reading && base.mode !== "balance" && opts.debt !== null && guess.proof) {
    const { rows } = toCanonicalTxnRows(table, map, { ...opts, ...base });
    const owed = opts.loan ? guess.owed : undefined;
    const off = (t: CsvTable | undefined): number => {
      const proof = t && proveByBalance(t, map, rows, opts.debt!, owed);
      return proof ? proof.steps - proof.agree : Infinity;
    };
    const [printed, signed] = [off(table), off(guess.signed)];
    if (said === null && Math.min(printed, signed) > guess.proof.steps - guess.proof.agree && isProved(guess.proof, guess.reading.mode)) [last, base] = [undefined, guess.reading];
    else if (signed !== printed) base = { ...base, belowZero: signed < printed || undefined };
  }
  const filled: TxnTypeMap = {};
  if ((said !== null || last === undefined) && base.mode === "typeColumn" && past?.reading?.mode === "typeColumn" && !lost) {
    for (const v of distinctValues(table, map.type)) {
      const kind = pick(past.reading.typeMap, v);
      // Rows the person left out last time stay out, whatever this file shows of them.
      if (kind && (kind === "ignore" || !pick(base.typeMap, v))) filled[v] = kind;
    }
  }
  // What the person says about a word goes for its amounts as they are, with a minus or without.
  const back = base.takesBack && { ...base.takesBack, values: base.takesBack.values.filter((v) => !pick(types, v)) };
  const asLast = said === null && last !== undefined;
  return {
    reading: { ...base, typeMap: { ...base.typeMap, ...filled, ...types }, ...(back ? { takesBack: back } : {}) },
    asLast,
    filled: Object.keys(filled).filter((v) => !pick(types, v)),
    ...(guess.owed === undefined || (asLast && !opts.loan) ? {} : { owed: guess.owed }),
  };
}

/** The reading as it goes for the next file. When most of the money out has no minus here, that is how
 *  this account's files are written, and there a minus takes a row back. */
function forNext(table: CsvTable, map: TxnColumnMap, read: Reading): Reading {
  const r = { ...read };
  delete r.belowZero;
  if ((r.mode !== "typeColumn" && r.mode !== "debitCredit") || saysWhatMinusIs(r)) return r;
  /** Of these amounts, how many more have no minus. */
  const plain = (cells: readonly (string | undefined)[]): number => cells.reduce((n, c) => n + Math.sign(parseImportNumber((c ?? "").trim()) ?? 0), 0);
  if (r.mode === "debitCredit") {
    const [out, inn] = [map.amount, map.credit!].map((col) => plain(table.rows.map((row) => row[col])));
    // The two can be written differently. Then a minus means nothing by itself.
    return out === 0 ? r : { ...r, minusIsReversal: out! > 0 && inn! >= 0 };
  }
  const spent = table.rows.filter((row) => pick(r.typeMap, (row[map.type!] ?? "").trim()) === "expense");
  return plain(spent.map((row) => row[map.amount])) > 0 ? { ...r, takesBack: { sign: "-", values: Object.keys(r.typeMap) } } : r;
}

/** What to remember of it. In a file of plain amounts with a balance, which way the rows went is that
 *  file's own: the next one can have rows the other way. `file` is the table as it was opened, and
 *  `table` as it was tidied. `said` and `types`: what the person said, as in `chooseReading`. */
export function pastReading(file: CsvTable, table: CsvTable, map: TxnColumnMap, guess: ReadingGuess, chosen: ChosenReading, said: Reading | null, types: TxnTypeMap, past: PastReading | null): PastReading {
  const { reading } = chosen;
  const marks = map.credit ? undefined : onlyInMarked(file, map.amount, past?.marks === "in") ? "in" : marked(file, map) ? "all" : undefined;
  const own = reading.mode === "balance" || (reading.mode === "single" && map.balance !== undefined);
  // What a word means goes against the file only when the file had it otherwise.
  const against = said !== null || Object.entries(types).some(([word, kind]) => (pick(guess.reading.typeMap, word) ?? kind) !== kind);
  // A question that comes from two ways that both fit the balance is answered with the balance there.
  const by = guess.by ?? (guess.ask && isProved(guess.proof, guess.reading.mode) ? "balance" : undefined);
  return { ...(own ? {} : { reading: forNext(table, map, reading), over: against ? by : chosen.asLast ? past?.over : undefined }), ...(marks ? { marks } : {}) };
}
