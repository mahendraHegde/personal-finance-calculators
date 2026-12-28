// What a bank's or broker's file looks like: which line has the column names, which column is
// which, and rows it marks as not final. Only suggestions, shown on the "Columns" step, where all
// of them can be changed. Pure and unit-tested.

import { csvLines, csvTable, decodeText, notText, type CsvTable } from "../../../../lib/util/csv";
import { CURRENCY_CODES, parseImportDate, parseImportNumber, usesDecimalComma } from "./common";
import type { ColumnMap } from "./holdings";
import type { TxnColumnMap } from "./transactions";

/** A file (or pasted cells) as it was opened. */
export interface ImportFile {
  name: string;
  lines: string[][];
  /** The line with the column names, counted from 0 without blank lines. -1: there is none. */
  header: number;
  table: CsvTable;
}

const EXCEL = "This is an Excel file, and only CSV can be read. Open it and save it as CSV, or copy its cells and paste them below.";

/** Read a file, or say why it can't be. */
export function openImport(name: string, content: Uint8Array | string): ImportFile | string {
  if (typeof content !== "string") {
    const kind = notText(content);
    if (kind === "excel") return EXCEL;
    if (kind === "pdf") return "This is a PDF, and only CSV can be read. Your bank's or broker's site usually offers the same list as CSV or Excel.";
  }
  const text = typeof content === "string" ? content : decodeText(content);
  if (/^\s*<(!doctype|html|table|\?xml)/i.test(text)) return "This is a web page saved with another name, as some banks do. Open it in a spreadsheet and save it as CSV, or copy its cells and paste them below.";
  const lines = csvLines(text);
  const header = headerLine(lines);
  const file = { name, lines, header, table: csvTable(lines, header) };
  if (file.table.rows.length === 0) return lines.length === 0 ? "There is nothing in it." : "It has one line only, so there are no rows to import.";
  return file.table.headers.length < 2 ? "It has one column only. A CSV file has a date, an amount and more, with commas, semicolons or tabs between them." : file;
}

/** The same file with another line as the column names. */
export const withHeader = (file: ImportFile, header: number): ImportFile => ({ ...file, header, table: csvTable(file.lines, header) });

/** A heading as plain words: "tradeDate", "trade_date" and "Trade Date" are "trade date". */
export const headingWords = (h: string): string => h.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").trim().toLowerCase();

const DATE_WORD = /\b(date|dt|day)\b/;
const OTHER_WORD =
  /\b(amount|amt|debit|credit|dr|cr|withdrawal|deposit|paid|balance|description|narration|particulars|details|remarks?|note|memo|category|payee|merchant|type|action|symbol|ticker|scheme|security|instrument|stock|quantity|qty|units|shares|price|nav)\b/;
const isDate = (c: string): boolean => parseImportDate(c, true) !== null || parseImportDate(c, false) !== null;
const isNumber = (c: string): boolean => parseImportNumber(c) !== null || usesDecimalComma(c) === true;
const isValue = (c: string): boolean => isDate(c) || isNumber(c);

/** Which line has the column names: the first with a word for a date, a word for something else a
 *  statement or trade list has, and no dates or numbers. Banks write the account's details above
 *  it. Without one it is the first line, unless that is a row already (-1). */
export function headerLine(lines: string[][]): number {
  const cellsOf = (l: string[]): string[] => l.map((c) => c.trim()).filter((c) => c !== "");
  const found = lines.slice(0, 60).findIndex((l) => {
    const cells = cellsOf(l);
    if (cells.length < 2 || cells.some(isValue)) return false;
    const words = cells.map(headingWords);
    return words.some((w) => DATE_WORD.test(w)) && words.some((w) => !DATE_WORD.test(w) && OTHER_WORD.test(w));
  });
  if (found >= 0) return found;
  return cellsOf(lines[0] ?? []).some(isValue) ? -1 : 0;
}

/** How to recognise a field's column: the words of its heading, the best first. */
export interface ColumnGuess<K extends string> {
  key: K;
  words: RegExp[];
  not?: RegExp;
  /** What its cells must look like. */
  cells?: (cells: string[]) => boolean;
}

/** Give each field its column, in the order of `guesses`. A column is given once. */
export function guessColumns<K extends string>(table: CsvTable, guesses: Array<ColumnGuess<K>>): Partial<Record<K, string>> {
  const free = new Set(table.headers);
  const out: Partial<Record<K, string>> = {};
  for (const { key, words, not, cells } of guesses) {
    const possible = [...free].filter((h) => !not?.test(headingWords(h)) && (!cells || cells(sampleOf(table, h, 200))));
    const found = words.map((w) => possible.find((h) => w.test(headingWords(h)))).find((h) => h !== undefined);
    if (found === undefined) continue;
    out[key] = found;
    free.delete(found);
  }
  return out;
}

/** The first `n` different filled cells of a column. */
export function sampleOf(table: CsvTable, column: string, n: number): string[] {
  const out = new Set<string>();
  for (const r of table.rows) {
    const v = (r[column] ?? "").trim();
    if (v !== "") out.add(v);
    if (out.size === n) break;
  }
  return [...out];
}

/** Two values of a column, as they are in the file. */
export const examples = (table: CsvTable, column: string): string =>
  sampleOf(table, column, 2).map((v) => (v.length > 40 ? `${v.slice(0, 40)}…` : v)).join(", ") || "empty in this file";

export const areNumbers = (cells: string[]): boolean => cells.length > 0 && cells.filter(isNumber).length * 2 > cells.length;

/** For a file without column names: the first column of dates, the first of numbers, and the one
 *  with the longest texts. */
export function guessByCells(table: CsvTable): { date?: string; amount?: string; note?: string } {
  const columns = table.headers.map((h) => ({ h, cells: sampleOf(table, h, 200) })).filter((c) => c.cells.length > 0);
  const date = columns.find((c) => c.cells.filter(isDate).length * 2 > c.cells.length)?.h;
  const amount = columns.find((c) => c.h !== date && areNumbers(c.cells))?.h;
  const letters = (c: { cells: string[] }): number => c.cells.join("").replace(/[^A-Za-z]/g, "").length / c.cells.length;
  const texts = columns.filter((c) => c.h !== date && !areNumbers(c.cells) && letters(c) > 0).sort((a, b) => letters(b) - letters(a));
  return { date, amount, note: texts[0]?.h };
}

const NOT_FINAL = /\b(reject|cancel|fail|declin|pending|expired|revert|revers|void|unpaid|authori[sz]ed|on hold|in progress|processing)/;
const FINAL = /\b(complete|completed|success|successful|settled|posted|executed|filled|done|cleared|booked|paid|approved|processed|confirmed)\b/;

/** Does a status say that the row didn't happen, or hasn't yet: a rejected order, a hotel's hold? */
export const isNotFinal = (status: string): boolean => NOT_FINAL.test(headingWords(status));
/** Do these cells look like a status column's? */
export const areStatuses = (cells: string[]): boolean => cells.length > 0 && cells.length <= 12 && cells.some((c) => isNotFinal(c) || FINAL.test(headingWords(c)));

/** How to know the columns by their names, the ones that are easy to confuse first: "Account
 *  Balance" is the balance and not the account, "Value Date" is no value. */
const TRANSACTION: Array<ColumnGuess<keyof TxnColumnMap>> = [
  { key: "date", words: [/date/, /\b(dt|day)\b/], not: /update/ },
  // "Available" is another figure: on a card it is what can still be spent.
  { key: "balance", words: [/balance/, /\bbal\b/], not: /avail|limit|opening/ },
  { key: "subcategory", words: [/sub ?category/, /sub ?head/] },
  { key: "status", words: [/status/, /\bstate\b/], cells: areStatuses },
  { key: "amount", words: [/debit|withdraw|paid out|money out/, /\bdr\b/], not: /credit|\bcr\b|card|limit/ },
  { key: "credit", words: [/credit|deposit|paid in|money in/, /\bcr\b/], not: /debit|\bdr\b|card|limit|score/ },
  { key: "type", words: [/type|direction|debit credit|credit debit|\bdr ?cr\b|\bcr ?dr\b/, /\bsign$/], not: /account|card/, cells: (c) => !areNumbers(c) },
  { key: "currency", words: [/currency|\bccy\b/], not: /amount/ },
  { key: "account", words: [/account|bank|card|source|wallet/], not: /holder|member|type|balance/ },
  // NOT a bare "who": a real sheet had a "To Whom" column (the PAYEE), which that
  // matched — turning shop names into family members. Owner columns say owner/person/
  // member/paid-by, never "to whom".
  { key: "person", words: [/owner|person|member|holder|paid by|spent by|user/] },
  {
    key: "note",
    words: [/description|narration|particulars/, /note|details|memo|remark|summary|comment|purpose|reason|towards|vendor|payee|merchant/],
  },
  { key: "category", words: [/main ?category/, /category|\bhead\b|group/] },
];
const areAmounts = (cells: string[]): boolean => areNumbers(cells) && cells.some((v) => /[1-9]/.test(v));
/** One amount for both ways, when the file has no pair of columns for them. */
const SINGLE_AMOUNT: ColumnGuess<"amount"> = { key: "amount", words: [/amount|\bamt\b/, /\bnet\b/, /value|total|gross/, /debit|credit/], not: /date|type|balance|currency|original|foreign|\bintl\b|international|fee|tax|\bsign$/, cells: areAmounts };

const MONEY = `( (in )?(us|s|rs|rupees|${CURRENCY_CODES}))?`;
/** Headings that are nothing but the amount, nothing but a balance, or the number or reference of
 *  something. With more words it can be another figure: "Amount due", "Amount (excl. tax)". */
const ONLY_AMOUNT = new RegExp(`^((transaction|trans|tran|txn) )?(amount|amt)(${MONEY}| dr cr| cr dr)$`, "i");
const ONLY_BALANCE = new RegExp(`^(\\w+ )?(balance|bal)${MONEY}$`, "i");
const REFERENCE = /\b(no|number|id|ref|reference)$/;
/** What is still to be paid, or can be spent: hardly what a row moved (BUG-171). */
const STILL = /\b(due|outstanding|owed|overdue|left|remaining|to pay|to be paid|payable|unpaid|owing|pending|available|limit)\b/;

/** Every column that could be the amount, also one with "500 Kr", which isn't read as a number. */
const couldBeAmounts = (table: CsvTable, headers: string[]): string[] =>
  headers.filter((h) => {
    const some = sampleOf(table, h, 200);
    return !ONLY_BALANCE.test(headingWords(h)) && some.filter((v) => /\d/.test(v) && !isDate(v)).length * 2 > some.length;
  });
const isReference = (h: string): boolean => REFERENCE.test(headingWords(h));

/** For a file whose date has a name the words above don't know, in another language or "Posted": the
 *  cells say which column it is, and the names of the others count only when it is certain which one is
 *  the amount (BUG-158). A wrong amount costs more than a question. */
function guessWithoutDate(table: CsvTable): Partial<Record<keyof TxnColumnMap, string>> {
  const cells = guessByCells(table);
  const filled = table.headers.filter((h) => h !== cells.date && sampleOf(table, h, 1).length > 0);
  const numbers = couldBeAmounts(table, filled);
  const [amount, ...more] = numbers.filter((h) => !isReference(h));
  const certain = amount !== undefined && more.length === 0 && (numbers.length === 1 || ONLY_AMOUNT.test(headingWords(amount)));
  if (!certain || !areAmounts(sampleOf(table, amount, 200))) return cells;
  const found = guessColumns({ ...table, headers: filled.filter((h) => h !== amount) }, TRANSACTION);
  delete found.credit; // half a pair
  const { note } = guessByCells({ ...table, headers: filled.filter((h) => h !== amount && !Object.values(found).includes(h)) });
  return { date: cells.date, amount, note, ...found };
}

/** The columns of a bank or card file. */
export function guessTransactionColumns(file: ImportFile): Partial<Record<keyof TxnColumnMap, string>> {
  if (file.header < 0) return guessByCells(file.table);
  const found = guessColumns(file.table, TRANSACTION);
  if (!found.date && !found.amount) return guessWithoutDate(file.table);
  if (found.amount && found.credit) return found;
  delete found.credit;
  const one = guessColumns(file.table, [SINGLE_AMOUNT]).amount ?? found.amount;
  // It can have been taken for something else on the way ("Value", "Total").
  const rest = Object.fromEntries(Object.entries(found).filter(([field, h]) => field !== "amount" && h !== one));
  if (one === undefined) return rest;
  // Beside another column that could be the amount, the person says which one it is.
  const free = file.table.headers.filter((h) => h !== one && !Object.values(rest).includes(h));
  return STILL.test(headingWords(one)) && couldBeAmounts(file.table, free).some((h) => !isReference(h)) ? rest : { ...rest, amount: one };
}

const NO_FEE = /amount|value|type|status|year/;
const HOLDING: Array<ColumnGuess<keyof ColumnMap>> = [
  { key: "date", words: [/date/, /\b(dt|day)\b/], not: /update/ },
  { key: "status", words: [/status/, /\bstate\b/], cells: areStatuses },
  { key: "assetType", words: [/(security|sec|asset|instrument|product) type|asset class/] },
  { key: "ref", words: [/order|txn id|transaction id|\bref|folio|confirmation/], not: /status|type|date|time/ },
  // "Order Type" says limit or market.
  { key: "action", words: [/(trade|transaction|txn|trans) (type|code)|\baction\b|buy sell|\bside\b/, /type/, /transaction|activity/], not: /date|time|order type|amount|\b(id|no|number)\b/ },
  { key: "symbol", words: [/symbol|ticker/, /scheme|security|instrument|stock|scrip/, /isin/, /fund|name|company/], not: /house|type|category|exchange/ },
  { key: "name", words: [/name|description|scheme|company/], not: /house|holder|account|client|broker/ },
  { key: "price", words: [/price|\bnav\b|\brate\b/], not: /exchange rate/ },
  { key: "units", words: [/unit|qty|quantity|shares/], not: /balance/ },
  { key: "currency", words: [/currency|\bccy\b/], not: /amount/ },
  // A total first: with one, the columns it adds up aren't added again.
  { key: "fee", not: NO_FEE, words: [/total.*(fee|charge|commission|tax)|(fee|charge)s? total/, /fee|charge|commission|brokerage|\btax|\bstt\b/] },
  { key: "fee2", not: NO_FEE, words: [/fee|charge|commission|brokerage|\btax|\bstt\b/] },
  { key: "amount", words: [/amount|value|\bnet\b|consideration|proceeds/], not: /face|\bdat/ },
];

/** The columns of a broker or fund file. */
export function guessHoldingColumns(file: ImportFile): Partial<Record<keyof ColumnMap, string>> {
  const found = guessColumns(file.table, HOLDING);
  if (found.fee && /total/.test(headingWords(found.fee))) delete found.fee2;
  return found.date ? found : { ...found, date: guessByCells(file.table).date };
}
