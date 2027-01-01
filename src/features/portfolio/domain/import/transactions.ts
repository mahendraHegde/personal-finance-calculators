// Import historical income/expense transactions from an arbitrary CSV (bank statement,
// credit-card export, a hand-kept spreadsheet). This is the PURE core: it turns mapped
// CSV rows into a reviewable PLAN — it never touches the store (the store applies the
// plan atomically; see applyTransactionImport).
//
// Sibling of import/holdings.ts, sharing all parsing primitives via import/common.ts.
//
// Design goals (data loss / corruption are the enemy):
//  - IDEMPOTENT re-import: every imported transaction gets a DETERMINISTIC id derived
//    from its account + content, so re-importing the same file (or an overlapping date
//    range) adds nothing new instead of double-counting.
//  - NOTHING SILENTLY DROPPED: a row that can't be imported lands in `skippedRows` with
//    a reason and its raw cells, shown in the review step.
//  - MAPPING, not assumptions: every file names its columns, banks, owners and
//    categories differently, so the caller supplies explicit column + value mappings.
//    Unmapped banks/categories can be CREATED as part of the import (and are removed
//    again by undo).
//  - CURRENCY IS THE ACCOUNT'S: a transaction posts in its account's currency (the
//    app-wide invariant — balances debit the amount directly). A file currency that
//    disagrees with the resolved account skips the row rather than mis-posting it.

import type { CsvTable } from "../../../../lib/util/csv";
import type { CurrencyCode } from "../../../../lib/money/currency";
import type { Deletion } from "../../../../lib/sync/deletions";
import type { Account, AccountType, AppSettings, Category, ID, Owner, Person, RecurringRule, Transaction } from "../../model/types";
import { SHARED } from "../../model/types";
import {
  aliasKey,
  currenciesIn,
  deletedByHand,
  IGNORE_VALUE,
  isCreate,
  madeId,
  namedFrom,
  NEW_ENTITY,
  norm,
  parseImportDate,
  parseImportNumber,
  pick,
  newNamed,
  SKIP_ROWS,
  type SkippedImportRow,
} from "./common";
import type { Apart } from "../recurring";
import { cardPayments, IMPORTED_TXN, importTxnIdPrefix, sameEntries, transferPairs, type Comparable, type LookAlike, type TransferPair } from "./matches";

export { importTxnIdPrefix };
export { IGNORE_VALUE, NEW_ENTITY, newNamed, SKIP_ROWS };

/** What a row of the file says by itself: money out or money in. A transfer needs a second account,
 *  which one row doesn't name: the review offers it when the other side is found (import/matches.ts). */
export type ImportedTxnKind = "expense" | "income";

// --- Column & value mapping ------------------------------------------------

export interface TxnColumnMap {
  /** Required: the date column. */
  date: string;
  /** Required: the amount column (the DEBIT column in `debitCredit` mode). */
  amount: string;
  /** `debitCredit` mode: the money-IN column. */
  credit?: string;
  /** `typeColumn` mode: the column whose values are mapped by `typeMap`. */
  type?: string;
  /** Optional descriptive columns. */
  note?: string;
  category?: string;
  subcategory?: string;
  /** Optional per-row entity columns; when absent the import's defaults apply. */
  person?: string;
  account?: string;
  /** The account's balance after each row. Never imported: it proves which way the rows went
   *  (import/direction.ts). */
  balance?: string;
  /** Optional currency column — only used to VALIDATE against the account (and to set a
   *  newly-created account's currency), never to override it. */
  currency?: string;
  /** Optional: whether the row is final. Rows with a status in `skipStatus` are left out. */
  status?: string;
}

/** How to read each row's direction (expense vs income) and magnitude:
 *  - `single`: one unsigned amount column; every row is `singleKind` (a plain expense
 *    sheet). A sign, if present, is respected as an inversion.
 *  - `sign`: one signed amount column; the sign decides (see `expenseIsNegative`).
 *  - `debitCredit`: two columns — `amount` is money out, `credit` money in.
 *  - `typeColumn`: magnitude in `amount`, direction from the mapped `type` column. A row whose sign
 *    isn't the usual one of its type is a reversal, and went the other way (`takesBack`).
 *  - `balance`: as `sign`, on a table that got its signs from the running balance (`signByBalance`
 *    in import/direction.ts). */
export type TxnAmountMode = "single" | "sign" | "debitCredit" | "typeColumn" | "balance";

/** Raw value of the type column → the kind it means (or "ignore" to skip those rows,
 *  e.g. a statement's TRANSFER / REVERSAL rows). */
export type TxnTypeMap = Record<string, ImportedTxnKind | "ignore">;

export interface TxnParseOptions {
  mode: TxnAmountMode;
  /** `single` mode: the kind every row gets. */
  singleKind?: ImportedTxnKind;
  /** `sign` and `balance` mode: is a NEGATIVE amount an expense? (Bank statements: usually yes.
   *  Some card exports list charges as positive — then set this false.) */
  expenseIsNegative?: boolean;
  /** `debitCredit` mode: the two columns are the other way round, as in a ledger kept from the bank
   *  account's side, where a debit is money that came in. */
  columnsTurned?: true;
  /** `debitCredit` mode: read a minus as a reversal also in a column that has a minus on every
   *  amount, which is otherwise read without the sign. */
  minusIsReversal?: boolean;
  /** `typeColumn` mode: the value → kind mapping. "" is a row with nothing in that column. */
  typeMap?: TxnTypeMap;
  /** `typeColumn` mode: for these values, a row with this sign is a reversal and went the other way.
   *  For the others it is the sign that fewer of their rows have. */
  takesBack?: { sign: "+" | "-"; values: readonly string[] };
  /** Numeric dd/mm vs mm/dd disambiguation (see detectDayFirst). */
  dayFirst: boolean;
  /** Latest plausible date (ISO). A row dated after this is REPORTED as a skip rather than
   *  imported, because it's almost always a typo in the source ("2205" for "2025") — and a
   *  transaction 180 years out silently skews every all-time chart. Omit to accept any date. */
  maxDate?: string;
  /** Statuses whose rows are left out, as written in the file ("Pending"). */
  skipStatus?: ReadonlySet<string>;
}

// --- Canonical row ---------------------------------------------------------

/** A source-agnostic transaction row: direction + positive magnitude + the RAW text of
 *  every entity column, still unresolved (mapping to ids happens in the plan). */
export interface TxnCanonicalRow {
  /** 1-based index of the source DATA row, for "row 42" messages. */
  row: number;
  /** ISO yyyy-mm-dd. */
  date: string;
  kind: ImportedTxnKind;
  /** Always positive — direction lives in `kind`. */
  amount: number;
  note?: string;
  categoryRaw?: string;
  subcategoryRaw?: string;
  personRaw?: string;
  accountRaw?: string;
  currencyRaw?: string;
  /** The currencies the row can be in, going by its currency cell, a sign on the amount or the
   *  amount's heading: several for "$". Missing when nothing says it. */
  currencies?: readonly string[];
}

const cell = (rec: Record<string, string>, col: string | undefined): string =>
  col ? (rec[col] ?? "").trim() : "";

/** Distinct non-empty values of a column, in first-seen order — drives the value-mapping
 *  dropdowns (which bank/owner/category is which) without scanning the file twice. */
export function distinctValues(table: CsvTable, column: string | undefined): string[] {
  if (!column) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rec of table.rows) {
    const v = cell(rec, column);
    if (v === "" || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/** Distinct (category, subcategory) pairs in the file, first-seen order — the unit the
 *  subcategory mapping works in, since one sub name can sit under several parents. */
export function distinctSubPairs(
  table: CsvTable,
  categoryColumn: string | undefined,
  subColumn: string | undefined,
): Array<{ category: string; subcategory: string; key: string }> {
  if (!subColumn) return [];
  const seen = new Set<string>();
  const out: Array<{ category: string; subcategory: string; key: string }> = [];
  for (const rec of table.rows) {
    const subcategory = cell(rec, subColumn);
    if (subcategory === "") continue;
    const category = cell(rec, categoryColumn);
    const key = subMapKey(category || undefined, subcategory);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ category, subcategory, key });
  }
  return out;
}

/** Turn a parsed CSV into canonical rows using the column mapping + amount rules.
 *  Every unusable row is reported in `skipped` WITH a reason — never dropped. */
export function toCanonicalTxnRows(
  table: CsvTable,
  map: TxnColumnMap,
  opts: TxnParseOptions,
): { rows: TxnCanonicalRow[]; skipped: SkippedImportRow[] } {
  const rows: TxnCanonicalRow[] = [];
  const skipped: SkippedImportRow[] = [];
  // Debit/credit mode: a column whose every non-zero value is negative is a bank writing all
  // its debits (or a card all its credits) with a minus sign, not a column of reversals, so its
  // values are read without the sign. Only a column that mixes signs has reversals (BUG-13).
  const allNegative = (column: string | undefined): boolean => {
    let any = false;
    for (const rec of table.rows) {
      const raw = cell(rec, column);
      if (raw === "") continue;
      const n = parseImportNumber(raw);
      if (n === null || n === 0) continue;
      if (n > 0) return false;
      any = true;
    }
    return any;
  };
  const unsign = opts.mode === "debitCredit" && !opts.minusIsReversal;
  const unsignedDebit = unsign && allNegative(map.amount);
  const unsignedCredit = unsign && allNegative(map.credit);

  /** `typeColumn` mode: how many more rows of a type have a minus than not. */
  const minuses = new Map<string, number>();
  if (opts.mode === "typeColumn") {
    for (const rec of table.rows) {
      const n = opts.skipStatus?.has(cell(rec, map.status)) ? null : parseImportNumber(cell(rec, map.amount));
      if (n) minuses.set(cell(rec, map.type), (minuses.get(cell(rec, map.type)) ?? 0) + (n < 0 ? 1 : -1));
    }
  }
  const usual = (rawType: string, n: number): boolean => {
    const back = opts.takesBack?.values.includes(rawType) ? opts.takesBack.sign : (minuses.get(rawType) ?? 0) > 0 ? "+" : "-";
    return back !== (n < 0 ? "-" : "+");
  };

  const heading = [currenciesIn(map.amount), currenciesIn(map.credit ?? "")];

  table.rows.forEach((rec, i) => {
    const row = i + 1;
    const rawDate = cell(rec, map.date);
    const rawAmount = cell(rec, map.amount);
    const rawCredit = cell(rec, map.credit);
    const rawType = cell(rec, map.type);
    const cells: Record<string, string> = { date: rawDate, amount: rawAmount };
    if (map.credit) cells.credit = rawCredit;
    if (map.type) cells.type = rawType;
    const note = cell(rec, map.note);
    if (note) cells.note = note;
    const skip = (reason: string): void => void skipped.push({ row, reason, cells });

    // A fully-blank row (e.g. a spacer) is not an error. Every MAPPED column must be
    // empty — a footer that only fills, say, the category column is still reported.
    const anyMapped = [map.date, map.amount, map.credit, map.type, map.note, map.category, map.subcategory, map.account, map.person, map.currency]
      .some((c) => cell(rec, c) !== "");
    if (!anyMapped) return;
    const bad = table.bad?.get(row);
    if (bad) {
      skip(bad);
      return;
    }
    const status = cell(rec, map.status);
    if (opts.skipStatus?.has(status)) {
      skip(`Its status is "${status}"`);
      return;
    }

    const date = parseImportDate(rawDate, opts.dayFirst);
    if (!date) {
      skip(rawDate === "" ? "No date" : `Unrecognised date "${rawDate}"`);
      return;
    }
    if (opts.maxDate && date > opts.maxDate) {
      skip(`Date "${rawDate}" is far in the future (${date}) — looks like a typo, so it wasn't imported`);
      return;
    }

    // Direction + magnitude, per mode.
    let kind: ImportedTxnKind;
    let magnitude: number;
    if (opts.mode === "debitCredit") {
      const debit = rawAmount === "" ? null : parseImportNumber(rawAmount);
      const credit = rawCredit === "" ? null : parseImportNumber(rawCredit);
      if (rawAmount !== "" && debit === null) {
        skip(`Couldn't read the amount "${rawAmount}"`);
        return;
      }
      if (rawCredit !== "" && credit === null) {
        skip(`Couldn't read the credit "${rawCredit}"`);
        return;
      }
      const d = unsignedDebit ? Math.abs(debit ?? 0) : (debit ?? 0);
      const c = unsignedCredit ? Math.abs(credit ?? 0) : (credit ?? 0);
      if (d === 0 && c === 0) {
        skip("No amount in either the debit or credit column");
        return;
      }
      // Both filled (some exports put 0.00 in the unused one) → a true both-nonzero row is
      // ambiguous, so skip it rather than guess which leg is real.
      if (d !== 0 && c !== 0) {
        skip(`Both debit (${rawAmount}) and credit (${rawCredit}) are filled — split it by hand`);
        return;
      }
      // In a column that mixes signs, the SIGN still matters: a negative debit is a reversal
      // (money back IN), and a negative credit is money OUT. Taking |value| would book a refund
      // as a charge. A column that is negative throughout was made unsigned above.
      const signed = d !== 0 ? d : -c; // >0 = money out, <0 = money in
      kind = signed > 0 === !opts.columnsTurned ? "expense" : "income";
      magnitude = Math.abs(signed);
    } else {
      const n = parseImportNumber(rawAmount);
      if (n === null) {
        skip(rawAmount === "" ? "No amount" : `Couldn't read the amount "${rawAmount}"`);
        return;
      }
      if (n === 0) {
        skip("Amount is zero");
        return;
      }
      magnitude = Math.abs(n);
      if (opts.mode === "typeColumn") {
        const mapped = pick(opts.typeMap, rawType);
        if (!mapped) {
          skip(rawType === "" ? "No transaction type" : `Unmapped type "${rawType}"`);
          return;
        }
        if (mapped === "ignore") {
          skip(`Type "${rawType}" is set to ignore`);
          return;
        }
        kind = usual(rawType, n) ? mapped : mapped === "expense" ? "income" : "expense";
      } else if (opts.mode === "sign" || opts.mode === "balance") {
        const negIsExpense = opts.expenseIsNegative !== false;
        const isNegative = n < 0;
        kind = isNegative === negIsExpense ? "expense" : "income";
      } else {
        // `single`: every row is one kind; a negative value still inverts it (a refund
        // line in an expense sheet), which is strictly more faithful than dropping it.
        const base = opts.singleKind ?? "expense";
        const other: ImportedTxnKind = base === "expense" ? "income" : "expense";
        kind = n < 0 ? other : base;
      }
    }

    const fromCredit = opts.mode === "debitCredit" && (parseImportNumber(rawAmount) ?? 0) === 0;
    const currencies = [cell(rec, map.currency), fromCredit ? rawCredit : rawAmount].map(currenciesIn).concat([heading[fromCredit ? 1 : 0]!]).find((c) => c.length > 0);
    rows.push({
      row,
      date,
      kind,
      amount: magnitude,
      note: note || undefined,
      categoryRaw: cell(rec, map.category) || undefined,
      subcategoryRaw: cell(rec, map.subcategory) || undefined,
      personRaw: cell(rec, map.person) || undefined,
      accountRaw: cell(rec, map.account) || undefined,
      currencyRaw: cell(rec, map.currency) || undefined,
      ...(currencies ? { currencies } : {}),
    });
  });

  return { rows, skipped };
}

// --- Planning --------------------------------------------------------------

/** raw CSV value → target id, or a sentinel (NEW_ENTITY / IGNORE_VALUE). */
export type ValueMap = Record<string, string>;

export interface TxnImportContext {
  /** Fallback account when there's no account column (or a value maps to ""). */
  defaultAccountId: string;
  /** Fallback owner for rows with no person column. */
  defaultPersonId: Owner;
  /** Currency for accounts this import CREATES, when the file doesn't say. */
  defaultCurrency: CurrencyCode;
  /** Type for accounts this import CREATES. */
  newAccountType: AccountType;
  /** Live entities to match against / merge into. */
  accounts: Account[];
  people: Person[];
  categories: Category[];
  transactions: Transaction[];
  /** The recurring payments: a row with the name of one can be further off its day. */
  recurring?: readonly RecurringRule[];
  /** Value mappings from the review UI (keys are the RAW cell values). */
  accountMap?: ValueMap;
  personMap?: ValueMap;
  categoryMap?: ValueMap;
  /** Subcategory mapping, keyed by `subMapKey(categoryRaw, subcategoryRaw)` — the same
   *  sub name can appear under different parents ("Misc" under Food and under Travel), so
   *  the PAIR is the unit of mapping. */
  subcategoryMap?: ValueMap;
  /** Currency of the WHOLE file, when it has no currency column. Treated exactly like a
   *  per-row currency: validated against the row's account, and used for accounts this
   *  import creates. */
  fileCurrency?: CurrencyCode;
  /** What was deleted here (`AppSettings.deletions`): a row deleted by hand isn't added again unless
   *  the person asks for it. */
  deletions?: readonly Deletion[];
  /** Rows whose direction the file doesn't show (`turnable`): one that is stored, or was deleted here,
   *  the other way round is that same row, and is read like it. */
  unsure?: ReadonlySet<number>;
  /** Is a stored entry a balance correction? Those made after the first of the rows may stand for
   *  the very same money (BUG-89). */
  isCorrection?: (t: Transaction) => boolean;
  /** Skips from the PARSE stage (toCanonicalTxnRows), carried through so the plan's
   *  `skippedRows` / `totals.skipped` describe the whole file, not just this stage. */
  parseSkipped?: SkippedImportRow[];
}

/** A row found stored from an earlier import with the other direction. */
export interface TurnedRow {
  stored: Transaction;
  /** The transaction the row would be, as this file is read. */
  row: Transaction;
}

/** A row left out because it is stored already, or because it was deleted here by hand. */
export interface LeftOutRow {
  /** The transaction it becomes when the person brings it in anyway. */
  row: Transaction;
  /** The entry that stands for it; missing for one that was deleted. */
  stored?: Transaction;
}

/** A change to a stored entry. */
export interface EntryChange {
  stored: Transaction;
  fields: Partial<Transaction>;
}

export interface TxnImportPlan {
  /** Entities the import will CREATE (undo removes them). */
  newAccounts: Account[];
  newPeople: Person[];
  newCategories: Category[];
  /** Transactions to insert, with deterministic ids. */
  transactions: Transaction[];
  /** The file's row (from 1) behind each transaction, `turnedRows` included. */
  rowOf: ReadonlyMap<ID, number>;
  /** The rows of `unsure` read the other way than the file was, as they are stored or were deleted. */
  readAs: ReadonlyMap<number, ImportedTxnKind>;
  /** The created accounts whose currency nothing in the file says: it has to be asked. */
  assumedCurrency: ReadonlySet<ID>;
  /** Rows whose transaction id already exists (a previous import of the same file). */
  duplicates: number;
  /** The stored transactions that the file's rows already are, and the rows that one of them stands for,
   *  for undo (`ImportBatch.alreadyThere`). */
  duplicateIds: ID[];
  /** Of `duplicates`, the rows stored by an earlier import the other way round (money in rather
   *  than out, or the reverse), and still stored so. The review asks what to do with them. */
  turnedRows: TurnedRow[];
  /** The rows left out, `turnedRows` aside. */
  leftOut: LeftOutRow[];
  /** New rows that look like an entry already there. */
  same: LookAlike[];
  /** The rows that `same` shows, and the entries near them, for a second question (`alikeAgain`). */
  comparable: Comparable;
  /** New rows that look like one side of a transfer between two of the person's accounts. */
  pairs: TransferPair[];
  /** The other new rows that look like a payment into a card or loan. */
  payments: Transaction[];
  /** The balance corrections made on or after the day of an account's first new row. */
  corrections: Transaction[];
  /** Which record each name in the file went to, by `aliasKey`, when it was one record. */
  filed: NonNullable<AppSettings["importAliases"]>;
  /** The entries that new rows look like and were said to be another payment than, each with those rows. */
  apart?: Apart;
  /** What the review's answers change in stored entries, and take out (`reviewedPlan`). */
  changes?: EntryChange[];
  remove?: Transaction[];
  /** Entries left out or taken out because auto-pay records that payment, each with the rows of files it
   *  is or stands for: the payment stands for those then (`Transaction.importedAs`). */
  paid?: { entry: ID; payment: ID; rows: ID[] }[];
  /** Older statements' payments that auto-pay makes although an entry looks like them: it is other money. */
  beside?: ID[];
  /** Rows of `payments` that are left out because auto-pay records them. */
  left?: Transaction[];
  /** Rows that could not be imported, each with a reason. */
  skippedRows: SkippedImportRow[];
  totals: {
    rows: number;
    imported: number;
    duplicates: number;
    skipped: number;
    expense: number;
    income: number;
    newAccounts: number;
    newCategories: number;
    newPeople: number;
  };
}

export function isImportedTransaction(t: Pick<Transaction, "id">): boolean {
  return t.id.startsWith(IMPORTED_TXN);
}
/** Mapping key for a (category, subcategory) pair from the file. JSON-encoded so the two
 *  parts can never run together ambiguously — ("Food Out","Dining") and ("Food","Out
 *  Dining") stay distinct keys — while remaining printable and greppable (a raw NUL made
 *  tools treat this source file as binary). */
export function subMapKey(categoryRaw: string | undefined, subcategoryRaw: string): string {
  return JSON.stringify([categoryRaw ?? "", subcategoryRaw]);
}

/** Content key for a row: everything in the FILE that tells two statement lines apart.
 *  Deliberately derived ONLY from the file's own text — never from resolved ids — so
 *  re-importing the same file dedups even if the user has since remapped a category or
 *  renamed one. Embedded verbatim (not hashed) so two distinct rows can NEVER collide
 *  into one id (a hash collision would silently drop a real transaction as a duplicate);
 *  of the key only the kind and amount in front are ever read back (`saysRow`), so a `|` inside a
 *  note or category is harmless; two rows only share a key if EVERY listed field matches, and the per-account
 *  counter then separates them. */
function rowContentKey(r: TxnCanonicalRow): string {
  const clean = (s: string | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();
  const parts = [r.date, r.kind, r.amount, clean(r.categoryRaw), clean(r.subcategoryRaw), clean(r.note)];
  // The OWNER, appended only when the file states one. Two rows in a joint account that share
  // every other field were separated by the positional counter alone, so a partial or reordered
  // re-import could match one owner's row against the other's — skipping one as "already
  // imported" while importing the other again. Appending it only when present keeps the key (and
  // so every id) unchanged for files with no owner column, which must keep deduping against rows
  // imported before this change.
  const owner = clean(r.personRaw);
  if (owner) parts.push(owner);
  return parts.join("|");
}


/**
 * Resolve a raw value through its mapping to a concrete target:
 *  - an explicit id from the mapping (the user's choice in the review step)
 *  - NEW_ENTITY   → create one named after the raw value
 *  - `__new__:X`  → create one named X (the user renamed it in the mapping step)
 *  - IGNORE_VALUE → attach nothing (for a category: import uncategorised)
 *  - SKIP_ROWS    → don't import rows carrying this value at all
 *  - no mapping   → the caller falls back to an EXACT name match (never fuzzy: see matchByName)
 */
type Resolution =
  | { kind: "id"; id: string }
  /** `name` is set when the user renamed it in the mapping step; otherwise create it named
   *  exactly as the file spells it. */
  | { kind: "new"; name?: string }
  | { kind: "ignore" }
  | { kind: "skip" }
  | { kind: "fallback" };
function resolve(raw: string | undefined, map: ValueMap | undefined, key = raw): Resolution {
  if (!raw) return { kind: "fallback" };
  const choice = key === undefined ? undefined : pick(map, key);
  if (choice === SKIP_ROWS) return { kind: "skip" };
  if (choice === IGNORE_VALUE) return { kind: "ignore" };
  // BOTH create forms before the id branch: a malformed or blank-named create
  // ("__new__:   ") must never be read as a record id — that made it a lookup miss, which
  // silently degraded to "no category" and filed the row somewhere else entirely.
  if (isCreate(choice)) return { kind: "new", name: namedFrom(choice) };
  if (choice) return { kind: "id", id: choice };
  return { kind: "fallback" };
}

/**
 * Build the import plan: resolve every row's account / owner / category (creating the
 * entities the user asked to create), give each transaction a deterministic id, and
 * report duplicates + skips. Pure — the caller applies it atomically.
 */
export function planTransactionImport(rows: TxnCanonicalRow[], ctx: TxnImportContext): TxnImportPlan {
  const newAccounts: Account[] = [];
  const assumedCurrency = new Set<ID>();
  const newPeople: Person[] = [];
  const newCategories: Category[] = [];
  const transactions: Transaction[] = [];
  const skippedRows: SkippedImportRow[] = [...(ctx.parseSkipped ?? [])];
  let duplicates = 0;
  const duplicateIds: ID[] = [];

  // Live sets, extended as the plan creates entities — so two rows naming the same new
  // bank share ONE created account instead of making a duplicate per row.
  const accounts = [...ctx.accounts];
  const people = [...ctx.people];
  const categories = [...ctx.categories];
  // A stored entry also stands for the rows the person said are the same (`importedAs`).
  const existingTxns = new Map<ID, Transaction>();
  for (const t of ctx.transactions) for (const id of t.importedAs ?? []) existingTxns.set(id, t);
  for (const t of ctx.transactions) existingTxns.set(t.id, t);
  const deleted = deletedByHand(ctx.deletions, "transactions");
  // Per-account counter over identical content keys: disambiguates genuinely identical
  // rows within one file (two ₹200 coffees on the same day) while keeping re-import
  // idempotent (the same file yields the same counters in the same order).
  const counters = new Map<string, Map<string, number>>();
  const usedIds = new Set<string>();
  /** For each new row, what its id would be the other way round. */
  const maybeTurned = new Map<string, { accountId: string; prefix: string; otherKey: string; n: number }>();
  const rowOf = new Map<ID, number>();
  const leftOut: LeftOutRow[] = [];
  /** The stored entries that are a row of this file, with the account the row is for. */
  const here = new Set<string>();
  /** Rows to number once the whole file is counted: each needs an id that is free. */
  const again: { row: Transaction; stored: Transaction; key: string }[] = [];
  const filed = new Map<string, NonNullable<AppSettings["importAliases"]>[string] | null>();
  /** Remember where a name of the file went. Null once it went to two records. */
  const file = (kind: Parameters<typeof aliasKey>[0], raw: string | undefined, rec: { id: ID; name: string } | undefined, parent?: string): void => {
    if (!raw || !rec) return;
    const key = aliasKey(kind, raw);
    const had = filed.get(key);
    if (had === undefined) filed.set(key, { id: rec.id, name: rec.name, ...(parent ? { parent } : {}) });
    else if (had !== null && had.id !== rec.id) filed.set(key, null);
  };
  /** An id from the record's content that no record has yet: one is taken when the record made from
   *  it was renamed, and the person now asks for another of the first name. */
  const freeId = (kind: "acc" | "cat" | "per", parts: string[], taken: ReadonlyMap<string, unknown>): ID => {
    let n = 0;
    while (taken.has(madeId(kind, parts, n))) n++;
    return madeId(kind, parts, n);
  };

  const skip = (r: TxnCanonicalRow, reason: string): void => {
    skippedRows.push({
      row: r.row,
      reason,
      cells: { date: r.date, amount: String(r.amount), type: r.kind, note: r.note ?? "" },
    });
  };

  // Indexes over the working entity lists, kept up to date as rows create new ones. Without
  // them every row re-scanned (and re-ALLOCATED, via `categories.filter(...)`) each list — the
  // planner was O(rows × entities) on files with thousands of rows.
  // FIRST-wins, deliberately built with loops rather than `new Map(entries)`: the linear
  // `find()` these replaced returned the FIRST match in list order, while a Map constructor
  // keeps the LAST value for a repeated key. Names are not unique in this app — two family
  // accounts can both be "HDFC", two devices can each create "Food" — so last-wins silently
  // resolved rows to a DIFFERENT record. That changes the deterministic import id (it embeds the
  // account id), which breaks duplicate detection: re-importing the same file added every row
  // again and doubled the ledger.
  /** Exact-name index key, scoped by parent — the same (parent, name) grouping the engine's reuse
   *  rule has always used. */
  const catKey = (name: string, parentId: string | undefined): string => `${parentId ?? ""}\u0000${norm(name)}`;
  const firstWins = <T,>(items: readonly T[], key: (item: T) => string): Map<string, T> => {
    const map = new Map<string, T>();
    for (const item of items) {
      const k = key(item);
      if (!map.has(k)) map.set(k, item);
    }
    return map;
  };
  // Reuse is EXACT (normalised) name only, never fuzzy — deliberately. Fuzzy matching belongs in
  // the UI mapping step, where the user SEES and can change every suggestion; down here it once
  // filed an "Axis Bank" statement into an existing "Axis Card" and made an explicit "create this
  // account" choice a no-op.
  const accountsById = firstWins(accounts, (a) => a.id);
  const accountsByName = firstWins(accounts, (a) => norm(a.name));
  /** Identity for REUSE when the user asked to CREATE: an account is "the same" only if its name,
   *  currency AND owner match what we would create. Reusing on the name alone turned an explicit
   *  "Create this account" into a no-op, so in a portfolio that keeps same-named accounts apart by
   *  owner or currency the row was either dropped by the currency guard or filed into someone
   *  else's account. Matching on the full triple still keeps a RE-import idempotent: the account
   *  the first import created matches it exactly. */
  const acctTriple = (name: string, currency: string, personId: string): string =>
    `${norm(name)}\u0000${currency}\u0000${personId}`;
  const accountsByTriple = firstWins(accounts, (a) => acctTriple(a.name, a.currency, a.personId));
  const peopleById = firstWins(people, (p) => p.id);
  const peopleByName = firstWins(people, (p) => norm(p.name));
  const categoriesById = firstWins(categories, (c) => c.id);
  const categoriesByKey = firstWins(categories, (c) => catKey(c.name, c.parentId));
  const addAccount = (a: Account): void => {
    accounts.push(a);
    accountsById.set(a.id, a);
    if (!accountsByName.has(norm(a.name))) accountsByName.set(norm(a.name), a);
    const triple = acctTriple(a.name, a.currency, a.personId);
    if (!accountsByTriple.has(triple)) accountsByTriple.set(triple, a);
  };
  const addPerson = (p: Person): void => {
    people.push(p);
    peopleById.set(p.id, p);
    if (!peopleByName.has(norm(p.name))) peopleByName.set(norm(p.name), p);
  };
  const addCategory = (c: Category): void => {
    categories.push(c);
    categoriesById.set(c.id, c);
    if (!categoriesByKey.has(catKey(c.name, c.parentId))) categoriesByKey.set(catKey(c.name, c.parentId), c);
  };

  // The ones that aren't sure come last, so that a twin going the other way keeps its own number.
  const unsure = ctx.unsure ?? new Set<number>();
  const inTurn = unsure.size === 0 ? rows : [...rows.filter((r) => !unsure.has(r.row)), ...rows.filter((r) => unsure.has(r.row))];
  const readAs = new Map<number, ImportedTxnKind>();
  for (const r of inTurn) {
    // --- owner (resolved FIRST: a created account is owned by whoever its rows name) ---
    const perRes = resolve(r.personRaw, ctx.personMap);
    let personId: Owner;
    if (perRes.kind === "skip") {
      skip(r, `Owner "${r.personRaw}" is set to skip`);
      continue;
    } else if (perRes.kind === "ignore") {
      personId = SHARED; // "no particular owner" → shared, don't drop the row
    } else if (perRes.kind === "id") {
      personId = perRes.id === SHARED || peopleById.has(perRes.id) ? perRes.id : ctx.defaultPersonId;
    } else if (perRes.kind === "new" && r.personRaw) {
      const wantName = perRes.name ?? r.personRaw;
      const existing = peopleByName.get(norm(wantName));
      if (existing) {
        personId = existing.id;
      } else {
        const person: Person = { id: freeId("per", [norm(wantName)], peopleById), name: wantName.trim() };
        addPerson(person);
        newPeople.push(person);
        personId = person.id;
      }
    } else {
      // No mapping: exact name match, else the import's default owner (which
      // the wizard defaults to SHARED when the file has no owner column at all).
      personId = (r.personRaw ? peopleByName.get(norm(r.personRaw))?.id : undefined) ?? ctx.defaultPersonId;
    }

    file("person", r.personRaw, perRes.kind === "ignore" ? undefined : peopleById.get(personId));

    // --- account (the row must land somewhere: no account, no transaction) ---
    const accRes = resolve(r.accountRaw, ctx.accountMap);
    if (accRes.kind === "skip" || accRes.kind === "ignore") {
      // Both mappings drop the row here (a transaction must land in an account), but they are
      // different user choices and the reason list has to name the one actually made — otherwise
      // "set to skip" appears for a bank the user asked to IGNORE and the list can't be acted on.
      skip(
        r,
        accRes.kind === "skip"
          ? `Account "${r.accountRaw}" is set to skip`
          : `Account "${r.accountRaw}" is set to ignore, but a transaction needs an account`,
      );
      continue;
    }
    // Currency the row itself claims: its own cell, else the whole file's currency.
    // "$" on an amount can be several currencies: any of them will do.
    const named = validCurrency(r.currencyRaw);
    const claims = named ? [named] : (r.currencies ?? (ctx.fileCurrency ? [ctx.fileCurrency] : []));
    const rowCcy = claims.length === 1 ? claims[0] : ctx.fileCurrency && claims.includes(ctx.fileCurrency) ? ctx.fileCurrency : undefined;
    let account: Account | undefined;
    if (accRes.kind === "id") {
      account = accountsById.get(accRes.id);
      if (!account) {
        skip(r, "The mapped account no longer exists");
        continue;
      }
    } else if (accRes.kind === "new" && r.accountRaw) {
      // The user asked to CREATE this one. Reuse only an account that IS what we would create —
      // same name, currency and owner — which keeps a repeated bank name (and a whole re-import)
      // from yielding duplicates, while a same-named account belonging to someone else, or held in
      // another currency, no longer swallows the choice.
      const wantCurrency = rowCcy ?? (claims.length === 0 || claims.includes(ctx.defaultCurrency) ? ctx.defaultCurrency : claims[0]!);
      const wantName = accRes.name ?? r.accountRaw;
      account = accountsByTriple.get(acctTriple(wantName, wantCurrency, personId));
      if (!account) {
        account = {
          id: freeId("acc", [norm(wantName), wantCurrency, personId], accountsById),
          name: wantName.trim(),
          type: ctx.newAccountType,
          currency: wantCurrency,
          personId, // the owner THIS row names — not a blanket default
        };
        addAccount(account);
        newAccounts.push(account);
        if (!rowCcy) assumedCurrency.add(account.id);
      }
    } else if (r.accountRaw) {
      // The file names a bank but nothing maps it: exact name match, else skip —
      // silently dumping it in the default account would misfile money invisibly.
      account = accountsByName.get(norm(r.accountRaw));
      if (!account) {
        skip(r, `No account matches "${r.accountRaw}" — map it on the previous step`);
        continue;
      }
    } else {
      account = accountsById.get(ctx.defaultAccountId);
      if (!account) {
        skip(r, "No account for this row");
        continue;
      }
    }

    // --- currency guard: a transaction posts in its ACCOUNT's currency ---
    if (claims.length > 0 && !claims.includes(account.currency)) {
      const says = claims.length === 1 ? claims[0]! : "dollars";
      skip(r, `The row is in ${says} but "${account.name}" is in ${account.currency}. Amounts are never converted: import it into an account in ${says}`);
      continue;
    }

    file("account", r.accountRaw, account);

    // --- category (+ subcategory) — optional: an unresolved one just stays uncategorised ---
    let categoryId: string | undefined;
    // Distinguishes "the user chose to leave these uncategorised" from "there was no category to
    // resolve". Both leave `categoryId` undefined, and the subcategory fallback below used to
    // treat them alike — so an explicit "ignore" still created a top-level category from the sub,
    // contradicting the choice and inventing categories the user didn't ask for.
    let categoryIgnored = false;
    const catRes = resolve(r.categoryRaw, ctx.categoryMap);
    if (catRes.kind === "skip") {
      skip(r, `Category "${r.categoryRaw}" is set to skip`);
      continue;
    } else if (catRes.kind === "ignore") {
      categoryId = undefined; // "don't categorise these", NOT "drop the row"
      categoryIgnored = true;
    } else if (catRes.kind === "id") {
      categoryId = categoriesById.has(catRes.id) ? catRes.id : undefined;
    } else if (catRes.kind === "new" && r.categoryRaw) {
      categoryId = ensureCategory(catRes.name ?? r.categoryRaw, undefined);
    } else if (r.categoryRaw) {
      // No explicit mapping: reuse a matching top-level category, else create it.
      const match = categoriesByKey.get(catKey(r.categoryRaw, undefined));
      categoryId = match ? match.id : ensureCategory(r.categoryRaw, undefined);
    }
    const fileCategory = (kind: "category" | "sub", raw: string): void => {
      const c = categoryId === undefined ? undefined : categoriesById.get(categoryId);
      file(kind, raw, c, c?.parentId === undefined ? undefined : categoriesById.get(c.parentId)?.name);
    };
    if (r.categoryRaw) fileCategory("category", r.categoryRaw);
    // A subcategory becomes the stored LEAF. It's mapped per (category, subcategory) pair
    // because the same sub name can live under several parents.
    if (r.subcategoryRaw) {
      const subRes = resolve(r.subcategoryRaw, ctx.subcategoryMap, subMapKey(r.categoryRaw, r.subcategoryRaw));
      if (subRes.kind === "skip") {
        skip(r, `Subcategory "${r.subcategoryRaw}" is set to skip`);
        continue;
      } else if (subRes.kind === "id") {
        // An explicit target wins outright (it carries its own parent).
        if (categoriesById.has(subRes.id)) categoryId = subRes.id;
      } else if (subRes.kind === "ignore") {
        // Keep the parent category only — the sub is deliberately not recorded.
      } else if (categoryId && categoriesById.get(categoryId)?.parentId) {
        // The resolved "category" is itself a SUBcategory (the file's category value was
        // mapped onto one). Only two levels exist, so keep that sub as the leaf rather than
        // trying to nest a third level under it.
      } else if (categoryId) {
        // Create/reuse under the resolved parent (exact name within that parent), using the name
        // the user chose in the mapping step when they renamed it.
        const wantSub = subRes.kind === "new" ? (subRes.name ?? r.subcategoryRaw) : r.subcategoryRaw;
        const match = categoriesByKey.get(catKey(wantSub, categoryId));
        categoryId = match ? match.id : ensureCategory(wantSub, categoryId);
      } else if (!categoryIgnored) {
        // No category context at all (no column, or an unresolvable value) → keep the sub as a
        // top-level category rather than losing it. NOT done when the user explicitly mapped the
        // category to "leave uncategorised": there, uncategorised is the requested outcome.
        const wantSub = subRes.kind === "new" ? (subRes.name ?? r.subcategoryRaw) : r.subcategoryRaw;
        const match = categoriesByKey.get(catKey(wantSub, undefined));
        categoryId = match ? match.id : ensureCategory(wantSub, undefined);
      }
      if (subRes.kind !== "ignore") fileCategory("sub", subMapKey(r.categoryRaw, r.subcategoryRaw));
    }

    // --- deterministic id + duplicate detection ---
    const prefix = importTxnIdPrefix(account.id);
    const counted = counters.get(account.id) ?? new Map<string, number>();
    counters.set(account.id, counted);
    let kind = r.kind;
    let otherKind: ImportedTxnKind = kind === "expense" ? "income" : "expense";
    let key = rowContentKey(r);
    let otherKey = rowContentKey({ ...r, kind: otherKind });
    if (unsure.has(r.row)) {
      const known = (k: string): boolean => {
        const id = `${prefix}${k}#${counted.get(k) ?? 0}`;
        return existingTxns.has(id) || deleted.has(id);
      };
      if (!known(key) && known(otherKey)) {
        [kind, otherKind, key, otherKey] = [otherKind, kind, otherKey, key];
        readAs.set(r.row, kind);
      }
    }
    const n = counted.get(key) ?? 0;
    counted.set(key, n + 1);
    const id = `${prefix}${key}#${n}`;
    const txn: Transaction = {
      id,
      date: r.date,
      type: kind,
      accountId: account.id,
      personId,
      amount: r.amount,
      currency: account.currency, // ALWAYS the account's — never the file's
      categoryId,
      note: r.note,
      updatedAt: "", // stamped by the store on write
    };
    const stored = existingTxns.get(id);
    if (stored) {
      duplicates++;
      duplicateIds.push(stored.id, ...(id === stored.id ? [] : [id]));
      here.add(`${stored.id}|${account.id}`);
      rowOf.set(id, r.row);
      again.push({ row: txn, stored, key });
      continue;
    }
    usedIds.add(id);
    rowOf.set(id, r.row);
    if (deleted.has(id)) {
      leftOut.push({ row: txn });
      continue;
    }
    // Checked once the whole file is counted (below): was this row imported earlier the other way round?
    maybeTurned.set(id, { accountId: account.id, prefix, otherKey, n });
    transactions.push(txn);
  }
  if (unsure.size > 0) transactions.sort((a, b) => rowOf.get(a.id)! - rowOf.get(b.id)!);

  // Brought in anyway, a row that is stored already takes the next free number of its content.
  for (const { row, stored, key } of again) {
    let n = counters.get(row.accountId)!.get(key)!;
    const id = (): ID => `${importTxnIdPrefix(row.accountId)}${key}#${n}`;
    while (existingTxns.has(id()) || usedIds.has(id())) n++;
    usedIds.add(id());
    rowOf.set(id(), rowOf.get(row.id)!);
    leftOut.push({ row: { ...row, id: id() }, stored });
  }

  // A row stored earlier with the other direction (the file was read the wrong way round then, or
  // before BUG-13's fix) would count twice, or cancel itself out. Its stored id is the
  // other-direction key, numbered after the rows of THIS file that have that key themselves: a
  // genuine same-day reversal next to its charge owns its own number and is still imported. One
  // whose type was corrected by hand since is simply there already.
  const turnedRows: TurnedRow[] = [];
  const isNew: Transaction[] = [];
  for (const t of transactions) {
    const c = maybeTurned.get(t.id)!;
    const k = counters.get(c.accountId)?.get(c.otherKey) ?? 0;
    const id = `${c.prefix}${c.otherKey}#${k + c.n}`;
    const stored = existingTxns.get(id);
    if (!stored) {
      isNew.push(t);
      continue;
    }
    duplicates++;
    here.add(`${stored.id}|${t.accountId}`);
    duplicateIds.push(stored.id, ...(id === stored.id ? [] : [id]));
    if (stored.type !== t.type && (stored.type === "expense" || stored.type === "income")) turnedRows.push({ stored, row: t });
    else leftOut.push({ row: t, stored });
  }

  const { same: found, rows: compared, entries } = sameEntries(isNew, ctx.transactions, accounts, (id, accountId) => here.has(`${id}|${accountId}`), ctx.recurring);
  const matched = new Set(found.flatMap((m) => [m.row.id, m.stored.id]));
  const rest = isNew.filter((t) => !matched.has(t.id));
  const pairs = transferPairs(rest, ctx.transactions.filter((t) => !matched.has(t.id)), accounts);
  for (const p of pairs) matched.add(p.row.id).add(p.other.id);
  const payments = cardPayments(rest.filter((t) => !matched.has(t.id)), accounts);
  // A row that another question is about isn't offered as the entry as well: it gets one answer.
  for (const t of payments) matched.add(t.id);
  // The ones with such a row come first: a long question shows only the first few.
  const same = found.map((m) => ({ ...m, also: m.also.filter((t) => !matched.has(t.id)) })).sort((a, b) => Number(b.also.length > 0) - Number(a.also.length > 0));
  /** The day of each account's first new row. */
  const first = new Map<ID, string>();
  for (const t of isNew) {
    const f = first.get(t.accountId);
    if (f === undefined || t.date < f) first.set(t.accountId, t.date);
  }
  const corrections = ctx.transactions.filter((t) => {
    const f = first.get(t.accountId);
    return f !== undefined && t.date >= f && ctx.isCorrection?.(t) === true;
  });

  return {
    newAccounts,
    assumedCurrency,
    newPeople,
    newCategories,
    transactions: isNew,
    rowOf,
    readAs,
    duplicates,
    duplicateIds,
    turnedRows,
    leftOut,
    same,
    // An entry that another question is about isn't offered as this one as well.
    comparable: { rows: compared, entries: entries.filter((s) => !pairs.some((p) => p.other.id === s.t.id)) },
    pairs,
    payments,
    corrections,
    filed: Object.fromEntries([...filed].filter((e): e is [string, NonNullable<(typeof e)[1]>] => e[1] !== null)),
    skippedRows,
    totals: {
      rows: rows.length,
      imported: isNew.length,
      duplicates,
      skipped: skippedRows.length,
      expense: isNew.filter((t) => t.type === "expense").length,
      income: isNew.filter((t) => t.type === "income").length,
      newAccounts: newAccounts.length,
      newCategories: newCategories.length,
      newPeople: newPeople.length,
    },
  };

  /** Create (or reuse) a category by name under an optional parent. Reuse is EXACT-name
   *  only here — the fuzzy step happens in the caller, which knows whether it's looking at
   *  top-level categories or one parent's children. */
  function ensureCategory(rawName: string, parentId: string | undefined): string {
    const name = rawName.trim();
    const existing = categoriesByKey.get(catKey(name, parentId));
    if (existing) return existing.id;
    const created: Category = { id: freeId("cat", [parentId ?? "", norm(name)], categoriesById), name, parentId };
    addCategory(created);
    newCategories.push(created);
    return created.id;
  }
}

/** ISO-4217-shaped code, uppercased — anything else is treated as "not stated" so a
 *  junk currency cell can't silently retag money. */
function validCurrency(raw: string | undefined): CurrencyCode | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : undefined;
}
