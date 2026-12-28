// Primitives shared by EVERY CSV importer (holdings, transactions, …): tolerant
// number/date parsing, day-first sniffing, and header guessing. Pure and unit-tested.
//
// The parsing rule throughout: REJECT (return null) anything ambiguous rather than
// guess — a mis-read amount or date corrupts the ledger, and a rejected row is
// surfaced to the user with a reason instead of being silently dropped.

import type { CsvTable } from "../../../../lib/util/csv";
import { byHand, ROW_DELETED, type Deletion } from "../../../../lib/sync/deletions";
import { isoFromParts } from "../../../../lib/util/date";
import { hash53 } from "../../../../lib/util/hash";
import type { ID } from "../../model/types";

/** Sentinel for "create a new entity for this value" in a mapping dropdown. */
export const NEW_ENTITY = "__new__";
/** Sentinel for "don't attach anything for this value" — for a CATEGORY it means "import
 *  the rows uncategorised"; for a type column it means "skip these rows". */
export const IGNORE_VALUE = "__ignore__";
/** Sentinel for "skip every row carrying this value" — the row is not imported at all
 *  (e.g. transfer narrations you don't want as expenses). Always reported as skipped. */
export const SKIP_ROWS = "__skip__";
/** Prefix for "create it, but under THIS name" — `__new__:Arecanut (Chali)`.
 *
 *  `NEW_ENTITY` creates the record named exactly as the file spells it, which is often not how
 *  you want it filed ("CM-Groceries", "chali suldid"). Carrying the chosen name in the mapping
 *  VALUE keeps the whole mapping a plain `raw -> string` map, so nothing else in the pipeline
 *  changes. Import ids are derived from the file's own text, never from a category or account
 *  name, so renaming here cannot break duplicate detection on a later re-import. */
export const NEW_NAMED_PREFIX = "__new__:";
/** The mapping value that says "create it, named `name`". */
export const newNamed = (name: string): string => `${NEW_NAMED_PREFIX}${name}`;
/** The chosen name from such a value, or undefined when it isn't one. Trimmed; an all-blank
 *  name is treated as absent so the caller falls back to the file's own text. */
export function namedFrom(value: string | undefined): string | undefined {
  if (!value || !value.startsWith(NEW_NAMED_PREFIX)) return undefined;
  const name = value.slice(NEW_NAMED_PREFIX.length).trim();
  return name || undefined;
}
/** True for either flavour of "create": the plain sentinel or a named one. */
export const isCreate = (value: string | undefined): boolean =>
  value === NEW_ENTITY || (!!value && value.startsWith(NEW_NAMED_PREFIX));

export const norm = (s: string): string => s.trim().toLowerCase();

/** Key for `settings.importAliases` — what a file's own spelling was filed under last time. */
export const aliasKey = (kind: "account" | "person" | "category" | "sub", raw: string): string =>
  `${kind}:${norm(raw)}`;

/** The value `key` has in a plain object used as a map, or undefined. A cell of the file can be any
 *  text, also the name of something every object has ("constructor"). */
export const pick = <T>(map: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;

// --- Ids made from content ---------------------------------------------------
// A record an import creates gets an id made from what the file says, so the same file on two
// devices, or in two tabs, creates one record and not two (BUG-86). The id stays when the record is
// renamed later. It is a hash, as it stands in every entry of the record, twice: shorter than the
// random ids it replaces. It is ordinary text to every version of the app.

type Made = "acc" | "cat" | "per" | "hold";
/** The id of an account, category, person or holding an import creates. `n` above 0 is for another
 *  one of the same content, made on purpose. */
export const madeId = (kind: Made, parts: readonly string[], n = 0): ID => `imp${kind}-${hash53(JSON.stringify(parts))}${n > 0 ? `-${n}` : ""}`;

/** Did `madeId` make this id from these parts? */
export function isMadeFrom(id: ID, kind: Made, parts: readonly string[]): boolean {
  const first = madeId(kind, parts);
  return id === first || id.startsWith(`${first}-`);
}

/** The records of `collection` that a person deleted one by one, going by the list of deletions (`byHand`):
 *  others can come in again. With each go the rows of files it stood for, and the rows that are known from
 *  before this device moved to another folder, or from a backup (`ROW_DELETED`). */
export function deletedByHand(deletions: readonly Deletion[] | undefined, collection: string): ReadonlySet<ID> {
  return new Set(byHand(deletions ?? []).filter((d) => d.collection === collection || d.collection === ROW_DELETED).map((d) => d.id));
}

const DOLLARS = ["USD", "SGD", "CLP", "AUD", "CAD", "HKD", "NZD"];
/** Currency signs and words, longest first, with every currency each can stand for. */
const SIGNS: Array<[sign: string, currencies: string[]]> = [
  ["us$", ["USD"]], ["s$", ["SGD"]], ["$", DOLLARS], ["₹", ["INR"]], ["rs.", ["INR"]], ["rs", ["INR"]], ["€", ["EUR"]],
  ["£", ["GBP"]], ["¥", ["JPY", "CNY"]], ["฿", ["THB"]], ["dhs", ["AED"]], ["dh", ["AED"]],
];
export const CURRENCY_CODES = "AED|AUD|BHD|BRL|CAD|CHF|CLP|CNY|DKK|EUR|GBP|HKD|IDR|INR|JPY|KRW|KWD|LKR|MXN|MYR|NOK|NPR|NZD|OMR|PHP|PKR|PLN|QAR|SAR|SEK|SGD|THB|TRY|TWD|USD|VND|ZAR";
/** A word needs a character that isn't a letter before it ($1, kept) and after it. */
const CURRENCY = new RegExp(`(^|[^a-z])(?:us\\$|s\\$|(?:rs\\.?|dhs?|${CURRENCY_CODES})(?![a-z]))|[$₹€£¥฿]`, "gi");
const NO_CURRENCY: readonly string[] = [];

/** The currencies a cell or a heading names: "INR" for "Rs. 500" or "Amount (INR)", each dollar for
 *  "$500". Empty when it names none, or more than one. */
export function currenciesIn(text: string): readonly string[] {
  if (/^[\d\s.,()+-]*$/.test(text)) return NO_CURRENCY; // nearly every amount: skip the search
  const found = new Set((text.match(CURRENCY) ?? []).map((m) => m.toLowerCase().replace(/^[^a-z$₹€£¥฿]/, "")));
  if (found.size !== 1) return NO_CURRENCY;
  const [sign] = [...found] as [string];
  return SIGNS.find(([x]) => x === sign)?.[1] ?? [sign.toUpperCase()];
}

/** "CR" (money in) or "DR" (money out) written next to an amount. */
export function markOf(raw: string): "cr" | "dr" | undefined {
  const m = /(?:^|[\s\d.)])(cr|dr)\.?$|^(cr|dr)\.?\s*\d/i.exec(raw.trim());
  return (m?.[1] ?? m?.[2])?.toLowerCase() as "cr" | "dr" | undefined;
}

const GROUPED = /^[1-9]\d{0,2}((,\d{3})+|(,\d{2})+,\d{3})$/;

/** Parse a money/quantity cell. Accepts plain, EN (1,234.56) and Indian lakh (1,23,456.78)
 *  grouping, a currency sign or code, a plus, a minus before or after, (1,234) as -1234, and
 *  "500 Dr" as -500 (money out) next to "500 Cr" as 500.
 *  REJECTS (null) anything ambiguous: EU decimals ("1.234,56", turned round beforehand for a file
 *  that uses them, see tidyNumbers), scientific ("1e3") or any other letters, because a mis-parsed
 *  amount corrupts the ledger. */
export function parseImportNumber(raw: string): number | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (s === "") return null;
  let neg = false;
  const mark = markOf(s);
  if (mark) s = s.replace(/^(cr|dr)\.?\s*|\s*(cr|dr)\.?$/i, "");
  s = s.replace(CURRENCY, "$1").replace(/\s/g, "");
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  const sign = /^[-+\u2212]|[-\u2212]$/.exec(s);
  if (sign) {
    neg ||= sign[0] !== "+";
    s = sign.index === 0 ? s.slice(1) : s.slice(0, -1);
  }
  const hasComma = s.includes(",");
  if (hasComma && s.includes(".")) {
    // Whichever separator is LAST is the decimal. Last-comma = EU decimal → reject.
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) return null;
    s = s.replace(/,/g, ""); // EN: comma is thousands
  } else if (hasComma) {
    // Only commas: accept ONLY genuine EN/INR grouping, where the FINAL group is
    // always exactly 3 digits — all-3-digit (US: 1,234,567) or Indian lakh
    // (2-digit groups then a 3-digit tail: 1,23,456). A 2-digit final group ("12,50",
    // "1,234,56") is an EU decimal → reject rather than mangle it ×100. So is "0,125".
    if (!GROUPED.test(s)) return null;
    s = s.replace(/,/g, "");
  }
  if (!/^\d*\.?\d+$/.test(s)) return null; // must now be plain digits(.digits)
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return (mark ? mark === "dr" : neg) && n !== 0 ? -n : n;
}

/** Does a cell use the comma for decimals? Null when it can't tell ("12.500" and "1,234" are a
 *  number either way) or isn't a number. */
export function usesDecimalComma(raw: string): boolean | null {
  const cell = raw.replace(/rs\./gi, "");
  if (parseImportNumber(cell.replace(/[.,]/g, "")) === null) return null; // "Ref No./Cheque No."
  const s = cell.replace(/[^\d.,]/g, "");
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) return comma > dot;
  if (comma >= 0) return GROUPED.test(s) ? null : true;
  if (dot < 0) return null;
  if (s.indexOf(".") !== dot) return /^[1-9]\d{0,2}(\.\d{3})+$/.test(s) ? true : null; // 1.234.567, and not 01.03.2026
  return /^[1-9]\d{0,2}\.\d{3}$/.test(s) ? null : false;
}

/** Is the file written with a comma for decimals (1.234,56)? One such number says so for all of
 *  them, unless another says the opposite. Null when none of them says it. */
export function hasDecimalComma(table: CsvTable, columns: string[]): boolean | null {
  let yes: true | null = null;
  for (const rec of table.rows) {
    for (const c of columns) {
      const raw = rec[c] ?? "";
      const comma = raw === "" ? null : usesDecimalComma(raw);
      if (comma === false) return false;
      if (comma) yes = true;
    }
  }
  return yes;
}

/** "1.234,56" as "1234.56". A cell whose points aren't between thousands ("3.50", "01.03.2026") isn't
 *  written that way and stays as it is. */
function plainDecimals(cell: string): string {
  const v = cell.replace(/rs\./gi, "");
  return v.includes(".") && !/^\D*\d{1,3}(\.\d{3})+(,\d*)?\D*$/.test(v) ? cell : v.replace(/\./g, "").replace(",", ".");
}

/** Is only the money coming in marked in this column ("200.00 Cr"), so that a number without a mark is
 *  money out? `before`: it was so in the last file like this one. A month with nothing coming in has
 *  no mark at all, and is read the same. */
export function onlyInMarked(table: CsvTable, amount: string, before = false): boolean {
  const marks = new Set(table.rows.map((r) => markOf(r[amount] ?? "") ?? ((parseImportNumber(r[amount] ?? "") ?? 0) < 0 ? "minus" : undefined)));
  return !marks.has("dr") && (marks.has("cr") || (before && !marks.has("minus")));
}

/** The table with the numbers of `columns` written the plain way: "1.234,56" as "1234.56" in a file
 *  with decimal commas, and a lone dash as an empty cell. In `outUnmarked`, one column for both ways
 *  where only the money coming in is marked (`onlyInMarked`), a number without a mark gets a minus.
 *  The same table when nothing changes. */
export function tidyNumbers(table: CsvTable, columns: string[], decimalComma: boolean, outUnmarked?: string): CsvTable {
  let changed = false;
  const rows = table.rows.map((rec) => {
    let out = rec;
    for (const c of columns) {
      const raw = rec[c] ?? "";
      if (raw === "") continue;
      let v = raw;
      if (/^[-\u2212\u2013\u2014]+$/.test(v)) v = "";
      if (decimalComma) v = plainDecimals(v);
      if (c === outUnmarked && markOf(v) === undefined && (parseImportNumber(v) ?? 0) > 0) v = `-${v}`;
      if (v === raw) continue;
      if (out === rec) out = { ...rec };
      out[c] = v;
      changed = true;
    }
    return out;
  });
  return changed ? { ...table, rows } : table;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** A time after the date, which is left out. */
const TIME = "(?:(?:T|[\\s,]+)\\d{1,2}[:.]\\d{2}.*|[;,\\s]\\s*\\d{6})?$";
const WEEKDAY = "^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\\s+)?";
const ISO_DATE = new RegExp(`^(\\d{4})([-/.]?)(\\d{1,2})\\2(\\d{1,2})${TIME}`);
const DAY_MONTH = new RegExp(`${WEEKDAY}(\\d{1,2})(?:st|nd|rd|th)?[-\\s/.]*([a-z]{3,9})[-\\s/.,']*(\\d{4}|\\d{2})${TIME}`, "i");
const MONTH_DAY = new RegExp(`${WEEKDAY}([a-z]{3,9})[-\\s/.]*(\\d{1,2})(?:st|nd|rd|th)?[-\\s/.,']+(\\d{4}|\\d{2})${TIME}`, "i");
const NUMERIC_DATE = new RegExp(`^(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4}|\\d{2})${TIME}`);

/** Parse a date cell to ISO yyyy-mm-dd, or null. The whole cell must be a date, with or without a
 *  time behind it. Handles ISO (yyyy-mm-dd, yyyymmdd), a month by name (14 Mar 2024, Mar 14, 2024),
 *  and numeric d/m/y or m/d/y separated by / - or a dot. The numeric case uses `dayFirst` to resolve
 *  the d-vs-m ambiguity. */
export function parseImportDate(raw: string, dayFirst = true): string | null {
  if (raw == null) return null;
  const s = raw.trim();
  if (s === "") return null;
  const iso = ISO_DATE.exec(s);
  if (iso) return iso[2] === "" && !/^\d{8}/.test(s) ? null : validIso(Number(iso[1]), Number(iso[3]), Number(iso[4]));
  const num = NUMERIC_DATE.exec(s);
  if (num) {
    const a = Number(num[1]);
    const b = Number(num[2]);
    const [dd, mm] = dayFirst ? [a, b] : [b, a];
    return validIso(fullYear(Number(num[3])), mm, dd);
  }
  const named = DAY_MONTH.exec(s);
  const [day, name, year] = named ? named.slice(1) : ((m) => (m ? [m[2], m[1], m[3]] : []))(MONTH_DAY.exec(s));
  const month = name && pick(MONTHS, name.slice(0, 3).toLowerCase());
  return month ? validIso(fullYear(Number(year)), month, Number(day)) : null;
}
function fullYear(y: number): number {
  return y < 100 ? (y >= 70 ? 1900 + y : 2000 + y) : y;
}
function validIso(y: number, m: number, d: number): string | null {
  if (![y, m, d].every(Number.isInteger)) return null;
  if (y < 1900 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = isoFromParts(y, m, d);
  // isoFromParts clamps an out-of-range day; reject rather than silently shift.
  return iso.endsWith(`-${String(d).padStart(2, "0")}`) ? iso : null;
}

/** Sniff whether a column of numeric dates is day-first (DD/MM) or month-first
 *  (MM/DD) by finding a component that can ONLY be a day (>12). Returns true
 *  (day-first), false (month-first), or null when every value is ambiguous (both
 *  parts ≤12) or the signals conflict — the caller then keeps the user's choice.
 *  ISO and dd-Mon-yyyy values are unambiguous and ignored here. This lets a US
 *  bank/broker export (MM/DD) import correctly without the user flipping a toggle. */
export function detectDayFirst(samples: string[]): boolean | null {
  let dayFirst = false; // saw a first component > 12 → must be day-first
  let monthFirst = false; // saw a second component > 12 → must be month-first
  for (const raw of samples) {
    const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec((raw ?? "").trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[2]) > 12) monthFirst = true;
  }
  if (dayFirst && !monthFirst) return true;
  if (monthFirst && !dayFirst) return false;
  return null; // all ambiguous, or contradictory (bad data) → leave the choice to the user
}

/** Are the numeric dates of a file day first? `sure` is false when both readings make sense, so
 *  the person has to say. Besides a number above 12, a statement's own order tells: read the wrong
 *  way its dates jump back and forth. A date after today rules nothing out, as a statement can have a
 *  payment that is booked ahead (BUG-126). But an order that only fits with such a date isn't sure. */
export function dateOrder(samples: string[], today: string): { dayFirst: boolean; sure: boolean } {
  const sniffed = detectDayFirst(samples);
  if (sniffed !== null) return { dayFirst: sniffed, sure: true };
  const both = samples.flatMap((x) => {
    const [d, m] = [parseImportDate(x, true), parseImportDate(x, false)];
    return d === m ? [] : [{ d, m }]; // the same either way: 05/05/2024, or not a numeric date
  });
  if (both.length === 0) return { dayFirst: true, sure: true };
  const fits = (dates: Array<string | null>): boolean => {
    if (dates.some((x) => x === null)) return false;
    if (new Set(dates).size < 3) return true; // too few to have an order
    const steps = dates.slice(1).map((x, i) => (x! === dates[i]! ? 0 : x! > dates[i]! ? 1 : -1));
    return !(steps.some((x) => x > 0) && steps.some((x) => x < 0));
  };
  const [d, m] = [fits(both.map((x) => x.d)), fits(both.map((x) => x.m))];
  if (d === m || both.some((x) => (d ? x.d : x.m)! > today)) return { dayFirst: true, sure: false };
  return { dayFirst: d, sure: true };
}

// --- Fuzzy name matching --------------------------------------------------
// Files name the same bank/category a dozen ways ("HDFC-BANK", "hdfc savings a/c",
// "Hdfc Bank Ltd."). Matching is a SUGGESTION: it pre-fills the mapping step, which the
// user always sees and can override — so a wrong guess costs a click, never data.

/** Comparison key: lowercased, punctuation collapsed to single spaces, trimmed.
 *  "HDFC-Bank (Savings)" → "hdfc bank savings". */
export function nameKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Words too generic to make two different names "similar" on their own.
 *  NOT included: "bank" / "card" / "credit" / "savings" — those DISCRIMINATE ("Axis Bank"
 *  is a different account from "Axis Card", and treating them as noise scored that pair
 *  0.9, pre-filling an asset statement onto a liability). */
const NOISE = new Set(["a", "c", "ac", "the", "ltd", "limited", "pvt", "inc", "my", "and", "of"]);

/** Words naming a distinct PRODUCT CLASS. Present on only one side (or differing), the two
 *  names are different accounts however much text they share — "HDFC Bank" vs "HDFC Bank
 *  Credit Card" must never be suggested for each other, or a bank statement gets pre-filled
 *  onto a liability. */
const PRODUCT_CLASS = new Set([
  "card", "credit", "debit", "loan", "wallet", "prepaid", "emi", "overdraft", "fd", "deposit",
]);
/** Sub-types of the SAME product. Harmless one-sided ("HDFC Bank" ≈ "HDFC Bank Savings" —
 *  a savings account IS the bank account), but two DIFFERENT ones mean different accounts
 *  ("HDFC Savings" vs "HDFC Current"). */
const SUBTYPE = new Set(["savings", "current", "salary", "joint"]);

const tokenSet = (tokens: string[], vocab: Set<string>): string =>
  [...new Set(tokens.filter((w) => vocab.has(w)))].sort().join(" ");

function bigrams(key: string): string[] {
  const t = key.replace(/\s+/g, "");
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Sørensen–Dice similarity over character bigrams, 0..1 — cheap, dependency-free and
 *  forgiving of the abbreviations and punctuation real exports contain.
 *
 *  Whole-token containment ("hdfc" ⊂ "hdfc savings") gets a boost, because bigrams alone
 *  under-score a name that is simply longer. The boost is DICE-WEIGHTED (0.9 + dice/100)
 *  rather than a flat 0.9, so when several candidates contain the token the closest name
 *  wins instead of whichever happened to come first in the list. */
export function nameSimilarity(a: string, b: string): number {
  const ka = nameKey(a);
  const kb = nameKey(b);
  if (ka === "" || kb === "") return 0;
  if (ka === kb) return 1;

  const A = bigrams(ka);
  const B = bigrams(kb);
  if (A.length === 0 || B.length === 0) return 0;
  const pool = new Map<string, number>();
  for (const g of B) pool.set(g, (pool.get(g) ?? 0) + 1);
  let hits = 0;
  for (const g of A) {
    const n = pool.get(g) ?? 0;
    if (n > 0) {
      hits++;
      pool.set(g, n - 1);
    }
  }
  const dice = (2 * hits) / (A.length + B.length);

  const ta = ka.split(" ").filter((w) => !NOISE.has(w));
  const tb = kb.split(" ").filter((w) => !NOISE.has(w));
  if (ta.length > 0 && tb.length > 0) {
    const setA = new Set(ta);
    const setB = new Set(tb);
    // A different PRODUCT CLASS ⇒ different accounts of the same brand ("Axis Bank" vs
    // "Axis Bank Card", "ICICI" vs "ICICI FD"). Character overlap is huge for those, so
    // dropping the containment bonus isn't enough — cap below any usable threshold, since
    // suggesting one for the other files a statement into the wrong account (an asset onto
    // a liability). Two DIFFERENT sub-types are likewise different accounts, but a sub-type
    // on one side only is fine ("HDFC Bank" ≈ "HDFC Bank Savings").
    if (tokenSet(ta, PRODUCT_CLASS) !== tokenSet(tb, PRODUCT_CLASS)) return Math.min(dice, 0.5);
    const subA = tokenSet(ta, SUBTYPE);
    const subB = tokenSet(tb, SUBTYPE);
    if (subA !== "" && subB !== "" && subA !== subB) return Math.min(dice, 0.5);

    const shared = ta.filter((w) => setB.has(w));
    // Every meaningful word of one side appears in the other ("hdfc" vs "hdfc bank"),
    // as opposed to merely overlapping ("axis bank" vs "axis card").
    if (shared.length === setA.size || shared.length === setB.size) return Math.min(1, 0.9 + dice / 100);
  }
  return dice;
}

/** The candidate whose name best matches `raw`, or undefined when nothing clears
 *  `minScore`.
 *
 *  Fully ORDER-INDEPENDENT: the best score wins, and an exact score tie is broken by the
 *  shorter name then alphabetically — never by the candidate list's order (which is the
 *  user's account-creation order, so the same data would otherwise pre-fill differently on
 *  another device). */
export function bestNameMatch<T>(
  raw: string,
  candidates: T[],
  nameOf: (c: T) => string,
  minScore = 0.62,
): T | undefined {
  let best: T | undefined;
  let bestScore = 0;
  for (const c of candidates) {
    const score = nameSimilarity(raw, nameOf(c));
    if (score > bestScore) {
      bestScore = score;
      best = c;
      continue;
    }
    if (best !== undefined && score === bestScore && score > 0) {
      const a = nameKey(nameOf(c));
      const b = nameKey(nameOf(best));
      if (a.length < b.length || (a.length === b.length && a < b)) best = c;
    }
  }
  return bestScore >= minScore ? best : undefined;
}

/** A row an importer could not use, with the reason and the identifying raw cells —
 *  surfaced in the review UI so nothing is ever silently dropped. Never persisted. */
export interface SkippedImportRow {
  /** 1-based index of the DATA row (header excluded), for "row 42" messages. */
  row: number;
  reason: string;
  /** A few raw cells, labelled, for recognising the row in the file. */
  cells: Record<string, string>;
}
