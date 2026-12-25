// Import historical investments from a broker / mutual-fund CSV export. This is the
// PURE core: it turns mapped CSV rows into a detailed, reviewable PLAN — never
// touches the store. The store applies the plan atomically (see applyImportPlan).
//
// Design goals (data-loss / corruption are the enemy):
//  - IDEMPOTENT re-import: every imported event and every created holding gets a
//    DETERMINISTIC id, so re-importing the same file (or an overlapping range) adds
//    nothing new, on another device or in another tab either. Rows that are already there,
//    or that were deleted by hand, are listed and can be imported anyway.
//  - What may be the same but isn't surely so is asked: a row that looks like an earlier
//    import's under another id (BUG-14), and a security that may be one of several holdings
//    (BUG-16).
//  - NO double-count on merge: an imported security is matched to an existing
//    holding (by ticker, then name, scoped to the target account). If that holding has
//    entries typed by hand (buys, sales, openings, adjustments) and the file adds trades,
//    nothing here can tell whether they are the same trades, so the plan carries a
//    question, "replace mine with the file" or "add to mine", with both totals (BUG-02,
//    BUG-18), and can't be applied until it is answered.
//  - Full transparency: the plan carries each holding's before/after units, cost,
//    and value so the UI can show an exact diff and the user confirms before write.
//    One entry per TARGET holding, however many of the file's symbols go into it.

import type { CsvTable } from "../../../../lib/util/csv";
import {
  currenciesIn,
  deletedByHand,
  detectDayFirst,
  IGNORE_VALUE,
  madeId,
  NEW_ENTITY,
  norm as normalise,
  parseImportDate,
  parseImportNumber,
  pick,
  SKIP_ROWS,
} from "./common";
// Re-exported so existing importers/tests can keep importing them from here while the
// implementations live once in import-common.
export { detectDayFirst, IGNORE_VALUE, NEW_ENTITY, parseImportDate, parseImportNumber };
import type { CurrencyCode } from "../../../../lib/money/currency";
import { headingWords } from "./layout";
import { Collections } from "../../model/schema";
import type { Account, AssetClass, Holding, HoldingEvent, ID, Owner, PriceSource } from "../../model/types";
import type { Deletion } from "../../../../lib/sync/deletions";
import { formatDate, formatMoney } from "../../../../lib/util/format";
import { TWIN_DAYS } from "../balance-checks";
import { withPayoutOrAccrual } from "../cash-link";
import { currentHoldingValue, grossAmount, holdingPnl, isClosed, netUnits, overtakenBy, withFdAccrual } from "../holdings";
import { isAutoMark } from "../marks";
import { restsOf } from "../sale";

/** A record time after any real one: what the preview gives the records an import adds. */
const RECORDED_LAST = "9999-12-31T23:59:59.999Z";

// --- Canonical row --------------------------------------------------------

/** A source-agnostic transaction row, produced from the CSV + the user's column /
 *  action mapping. `action` is already normalised to an event type. */
export interface CanonicalRow {
  /** ISO yyyy-mm-dd. */
  date: string;
  action: "buy" | "sell" | "dividend";
  /** Security identifier from the file (ticker / scheme code / name); used to group
   *  rows and match to an existing holding. */
  symbol: string;
  name?: string;
  units?: number;
  price?: number;
  amount?: number;
  fee?: number;
  /** `amount` already holds the fee (BUG-47): it is the money that moved. */
  feeInAmount?: boolean;
  /** Units that cost nothing: a split, or bonus shares. Stored as a buy at a price of 0. */
  free?: boolean;
  currency?: CurrencyCode;
  /** The broker's own transaction/order reference, if the file has one — the most
   *  reliable dedup key. */
  ref?: string;
  /** Raw security-type / asset-class text from the file (e.g. "Equity", "Fixed
   *  Income", "ETF") — used to GUESS a new holding's asset class. Never stored. */
  assetType?: string;
  /** 1-based data row of the file (header excluded), for "row 42" messages. */
  row?: number;
}

// --- Column / action mapping (CSV -> canonical) ---------------------------

export interface ColumnMap {
  date: string; // header names
  /** Without it the sign of the quantity decides: above 0 is a buy, below 0 a sale. */
  action?: string;
  symbol: string;
  name?: string;
  units?: string;
  price?: string;
  amount?: string;
  fee?: string;
  /** Added to `fee` (BUG-104). */
  fee2?: string;
  currency?: string;
  ref?: string;
  assetType?: string;
  /** Whether the row was carried out. Rows with a status in `skipStatus` are left out. */
  status?: string;
}
/** What a value of the action column means. A cancelled buy or sale isn't a trade: it takes the
 *  earlier trade it cancels out of the import. "free" is units at no cost. "reinvest" is one row that
 *  is both a dividend and the purchase it paid for. */
export type RowAction = CanonicalRow["action"] | "free" | "reinvest" | "cancel-buy" | "cancel-sell" | "ignore";
/** Maps a raw action cell value (lower-cased) to what it means. */
export type ActionMap = Record<string, RowAction>;

/** What the rows with one action value have, which its words alone don't say. */
export interface ActionRows {
  /** Every row that has a quantity or amount has one below 0. */
  negative?: boolean;
  /** Some row has a quantity. */
  units?: boolean;
  /** No row has a quantity or an amount. */
  empty?: boolean;
}

const SELLS = /\b(sell|sells|selling|sold|sld|sale|redeem\w*|redempt\w*|withdraw\w*|buy ?backs?|switch ?(over )?out|merged into|debit)\b|^s$/;
const BUYS = /\b(buy|buys|buying|bought|bot|purchase\w*|sip|switch ?(over )?in|merged from|reinvest\w*|rights)\b|^b$/;
const INCOME = "(?:div\\w*|idcw|income distribution|(?:cap|capital) gains?|interest)";
/** The dividend named as what is reinvested, not a fund that has the word in its name. */
const REINVESTED = new RegExp(`\\b${INCOME}(?: \\w+)? reinvest|\\breinvest\\w* (?:of )?${INCOME}\\b`);
/** Where a word of `re` first stands in `s`. */
const at = (re: RegExp, s: string): number => {
  const i = s.search(re);
  return i < 0 ? Infinity : i;
};

/** Guess what an action value means from its words, whole ones only. Null: not known, so the person
 *  says (BUG-98). */
export function guessAction(v: string, rows: ActionRows = {}): RowAction | null {
  const s = headingWords(v);
  // The first of the two decides: a broker writes the security's name after it ("YOU BOUGHT SOLD CO").
  const sell = at(SELLS, s);
  const buy = at(BUYS, s);
  const side = sell === Infinity && buy === Infinity ? null : sell <= buy ? "sell" : "buy";
  // A cancelled or reversed trade takes the trade it cancels out (BUG-43). A rejected one may never
  // have been carried out (an order book lists those too), so it only counts as a reversal when
  // its figures are below 0. Neither is ever read as a trade of its own.
  if (/cancel|revers(?!e split)|reject/.test(s)) {
    if (side === null || (/reject/.test(s) && !rows.negative)) return "ignore";
    return side === "sell" ? "cancel-sell" : "cancel-buy";
  }
  // A dividend that bought units. Some brokers write it as two rows ("Reinvest Dividend" and
  // "Reinvest Shares"): the one without a quantity is the income.
  if (/reinvest/.test(s)) return rows.units === false ? "dividend" : REINVESTED.test(s) ? "reinvest" : "buy";
  // IDCW spelled out ("Income Distribution cum capital Withdrawal") contains "withdrawal": it is a
  // dividend, so it is tested before the sales.
  if (/idcw|income distribution/.test(s)) return "dividend";
  if (/\b(split|bonus|sub ?division|(stock|scrip) dividend)\b/.test(s) && side === null) return "free";
  // Before the dividend words: a fund can have "Dividend" in its name.
  if (side !== null) return side;
  if (/\b(div\w*|payout|interest|(cap|capital) gains?)\b/.test(s)) return "dividend";
  return rows.empty || /\b(fees?|charges?|tax|tds|stt|stamp duty|address|nominee|kyc)\b/.test(s) ? "ignore" : null;
}

/** Guess an asset class from a broker's raw "security type" text (e.g. Schwab's
 *  "Equity", "ETFs & Closed End Funds", "Fixed Income"). Returns null when the text
 *  is absent or ambiguous (e.g. a bare "Mutual Fund") so the caller falls back to the
 *  import default rather than guess wrong. Order matters: check debt before equity so
 *  "bond fund" → debt, not equity. */
export function guessAssetClass(raw: string | undefined): AssetClass | null {
  const s = (raw ?? "").toLowerCase();
  if (!s.trim()) return null;
  if (/crypto|digital asset|coin|token/.test(s)) return "crypto";
  if (/gold|silver|bullion|commodit|sgb|sovereign gold/.test(s)) return "gold"; // before debt: an SGB is gold, not "bond"→debt
  if (/reit|real estate|realty|property/.test(s)) return "realestate";
  if (/bond|fixed income|debt|treasury|gilt|debenture|g-sec|govt sec|money market|liquid fund|overnight fund/.test(s)) return "debt";
  if (/equity|stock|share|etf|index|equit/.test(s)) return "equity"; // before cash: "Equity Savings" is equity, not cash
  if (/\bcash\b|cash fund|cash management/.test(s)) return "cash";
  return null; // bare "mutual fund", "other", unknown → let the default decide
}

/** The default live-price source for a new imported holding. Google Finance covers
 *  stocks, ETFs AND mutual funds, so it's the default for everything EXCEPT crypto
 *  (CoinGecko). The user can change the source per holding afterward. */
export function defaultPriceSource(assetClass: AssetClass): PriceSource | undefined {
  return assetClass === "crypto" ? "coingecko" : "googlefinance";
}

/** A row that couldn't become an event, with the reason and a few identifying raw
 *  cells — surfaced in the review UI so nothing is silently dropped. Never persisted. */
export interface SkippedRow {
  /** 1-based data row of the file; 0 when it isn't known. */
  row: number;
  reason: string;
  cells: { date: string; action: string; symbol: string; units: string; amount: string };
}

/** The cells that identify a row in the file, as they stand in it. */
export function rowCells(r: Record<string, string>, cols: ColumnMap): SkippedRow["cells"] {
  const cell = (key?: string): string => (key ? (r[key] ?? "").trim() : "");
  return { date: cell(cols.date), action: cell(cols.action), symbol: cell(cols.symbol), units: cell(cols.units), amount: cell(cols.amount) };
}

/** Same figure, give or take rounding in the file. */
const close = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));

/** Does `reversal` cancel `trade`, a row of the same security: the same side and quantity, dated on
 *  or before it, and the same amount or price where both say one? */
function cancels(reversal: CanonicalRow, trade: CanonicalRow): boolean {
  if (trade.action !== reversal.action || trade.date > reversal.date) return false;
  if ((trade.units === undefined) !== (reversal.units === undefined)) return false;
  if (trade.units !== undefined && !close(trade.units, reversal.units!, 1e-9)) return false;
  const amounts = trade.amount !== undefined && reversal.amount !== undefined;
  const prices = trade.price !== undefined && reversal.price !== undefined;
  if (!amounts && !prices) return trade.units !== undefined;
  return (amounts && close(trade.amount!, reversal.amount!, 0.01)) || (prices && close(trade.price!, reversal.price!, 0.01));
}

const NO_UNITS_ADDED =
  "a split or bonus without the number of units it added. If the file gives only a ratio, work the units out and add them to the holding as a buy at a price of 0";
const UNITS_TAKEN = "part of a split that takes units away (a reverse split). Take them off the holding by hand: a sale of the difference at a price of 0";
const dividendKey = (r: CanonicalRow): string => `${r.symbol.toUpperCase()}|${r.date}|${(r.amount ?? r.units! * r.price!).toFixed(2)}`;

/** Turn a parsed CSV table into canonical rows using the column + action mapping.
 *  Rows that can't become an event (unparseable/missing date, unmapped/ignored
 *  action, no usable quantity/amount) are collected in `skippedRows` WITH a reason,
 *  never silently dropped; `skipped` is their count (kept for existing callers).
 *
 *  A cancelled buy or sale (its action says so, or a buy with a quantity below 0) is paired with
 *  the latest earlier trade it matches and both are left out; with no match it is left out alone
 *  (BUG-43). `voided` lists what an earlier import may have stored for those rows, so the plan
 *  can take it out.
 *
 *  A reinvested dividend becomes two rows, the income and the purchase, as in the files that write
 *  it as two: the cost goes up by the dividend and so does the income, the gain stays right, and
 *  what the two do to a linked account cancels out. */
export function toCanonicalRows(
  table: CsvTable,
  cols: ColumnMap,
  actions: ActionMap,
  opts: {
    dayFirst?: boolean;
    /** Latest plausible date (ISO): a trade dated after it is a typo in the file, and skipped. */
    maxDate?: string;
    /** Statuses whose rows are left out, as written in the file ("Rejected"). */
    skipStatus?: ReadonlySet<string>;
    /** What a "$" stands for when it can be this one. */
    defaultCurrency?: CurrencyCode;
  } = {},
): { rows: CanonicalRow[]; skipped: number; skippedRows: SkippedRow[]; voided: CanonicalRow[] } {
  const rows: CanonicalRow[] = [];
  const skippedRows: SkippedRow[] = [];
  const reversals: Array<{ row: CanonicalRow; cells: SkippedRow["cells"]; buyBelowZero: boolean }> = [];
  const cellsOf = new Map<CanonicalRow, SkippedRow["cells"]>();
  const reinvested = new Set<CanonicalRow>(); // the income half of each
  const unitsTaken = new Set<string>(); // days on which a split took a security's units away
  const cell = (r: Record<string, string>, key?: string): string => (key ? (r[key] ?? "") : "");
  // The currency a row states: its own cell, a sign on its amount or price, or their headings.
  const currencyOf = (r: Record<string, string>): CurrencyCode | undefined => {
    const own = cell(r, cols.currency).trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(own)) return own;
    const named = [own, cell(r, cols.amount), cell(r, cols.price), cols.amount ?? "", cols.price ?? ""].map(currenciesIn).find((c) => c.length > 0);
    return named && opts.defaultCurrency && named.includes(opts.defaultCurrency) ? opts.defaultCurrency : named?.[0];
  };
  // Some files write every fee below 0 (BUG-47). In one that has both, a fee below 0 is a rebate.
  const feeColumns = [cols.fee, cols.fee2]
    .filter((c) => c !== undefined)
    .map((c) => ({ c, sign: table.rows.some((r) => (parseImportNumber(r[c] ?? "") ?? 0) > 0) ? 1 : -1 }));
  const feeOf = (r: Record<string, string>): number | undefined => {
    const fees = feeColumns.map(({ c, sign }) => (parseImportNumber(r[c] ?? "") ?? NaN) * sign).filter((n) => n >= 0);
    return fees.length > 0 ? fees.reduce((a, b) => a + Math.abs(b), 0) : undefined;
  };
  table.rows.forEach((r, index) => {
    const rawDate = cell(r, cols.date);
    const rawAction = cell(r, cols.action);
    const rawUnits = cols.units ? cell(r, cols.units) : "";
    const rawAmount = cols.amount ? cell(r, cols.amount) : "";
    const symbol = cell(r, cols.symbol).trim();
    const cells = rowCells(r, cols);
    const skip = (reason: string): void => {
      skippedRows.push({ row: index + 1, reason, cells });
    };

    const bad = table.bad?.get(index + 1);
    if (bad) {
      skip(bad);
      return;
    }
    const status = cell(r, cols.status).trim();
    if (opts.skipStatus?.has(status)) {
      skip(`its status is "${status}"`);
      return;
    }
    const date = parseImportDate(rawDate, opts.dayFirst ?? true);
    const rawUnitsN = cols.units ? parseImportNumber(rawUnits) : null;
    const mapped = cols.action ? pick(actions, rawAction.trim().toLowerCase()) : rawUnitsN ? (rawUnitsN > 0 ? "buy" : "sell") : undefined;
    if (!date) {
      skip("couldn't read the date");
      return;
    }
    if (opts.maxDate && date > opts.maxDate) {
      skip(`its date is far in the future (${formatDate(date)}), which looks like a typo`);
      return;
    }
    if (!mapped || mapped === "ignore") {
      skip(!cols.action ? "no quantity to tell a buy from a sale" : rawAction.trim() ? `action "${rawAction.trim()}" is not mapped (ignored)` : "no transaction type");
      return;
    }
    if (symbol === "") {
      skip("no security / symbol");
      return;
    }
    if (mapped === "free" && !(rawUnitsN !== null && rawUnitsN > 0)) {
      if (rawUnitsN !== null && rawUnitsN < 0) unitsTaken.add(`${symbol.toUpperCase()}|${date}`);
      skip(rawUnitsN !== null && rawUnitsN < 0 ? UNITS_TAKEN : NO_UNITS_ADDED);
      return;
    }
    const action: CanonicalRow["action"] =
      mapped === "cancel-buy" || mapped === "free" || mapped === "reinvest" ? "buy" : mapped === "cancel-sell" ? "sell" : mapped;
    // Direction comes from the mapped ACTION, not the number's sign, so money magnitudes
    // are taken absolute: a BUY's amount is often signed negative (cash out; Schwab) and a
    // SELL's units+amount are often signed negative (units leaving a folio; a CAS
    // statement marks redemptions & switch-outs that way): |value| is the true
    // cost/proceeds/quantity. TWO sign exceptions: a BUY with a quantity below 0 is the
    // reversal of an earlier buy (BUG-43), so the row takes that buy out and is never a
    // trade itself; and a DIVIDEND's AMOUNT keeps its sign (a negative dividend is a
    // reversal we don't represent → fails >0 → skipped, not doubled into income). Price is
    // always a magnitude.
    const rawPriceN = cols.price ? parseImportNumber(cell(r, cols.price)) : null;
    const rawAmountN = cols.amount ? parseImportNumber(rawAmount) : null;
    const buyBelowZero = mapped === "buy" && rawUnitsN !== null && rawUnitsN < 0;
    const reversal = mapped === "cancel-buy" || mapped === "cancel-sell" || buyBelowZero;
    const units = rawUnitsN === null ? null : action === "sell" || reversal ? Math.abs(rawUnitsN) : rawUnitsN;
    const price = rawPriceN === null ? null : Math.abs(rawPriceN);
    const amount = rawAmountN === null ? null : action === "dividend" ? rawAmountN : Math.abs(rawAmountN);
    // A dividend with an explicit NON-POSITIVE amount is a reversal/adjustment we don't
    // represent — skip it OUTRIGHT (before the units×price fallback below could rescue it
    // and book it as positive income, which would be a sign error). N6/F2 invariant.
    if (action === "dividend" && rawAmountN !== null && rawAmountN <= 0) {
      skip("dividend with a non-positive amount (a reversal or adjustment), not imported");
      return;
    }
    // A row is usable with a POSITIVE quantity OR a positive amount; direction comes
    // from `action`, so a zero/negative number is a reversal/blank we skip (+count),
    // never inject as a nonsensical negative event. CRUCIALLY: units are kept whenever
    // they're positive, EVEN IF the price cell is blank/unparseable/zero — a common
    // broker export shape (bonus/corporate-action/transfer rows) — so units are never
    // silently lost. A price is attached only when POSITIVE (a 0 price is meaningless
    // and would zero the cost basis — mirror prices.ts); otherwise the amount (if any)
    // is carried as the cost basis (grossAmount falls back to it), units still track.
    const hasUnits = units !== null && units > 0;
    const hasPrice = price !== null && price > 0;
    const hasAmount = amount !== null && amount > 0;
    // A dividend is an income AMOUNT, not a unit change — it needs a value (an explicit
    // amount, or units×price). A units-only "dividend" is noise → skip it (with reason)
    // rather than store a 0-amount event that drops both the shares and the cash.
    const usable = action === "dividend" ? hasAmount || (hasUnits && hasPrice) : hasUnits || hasAmount;
    if (!usable) {
      skip(action === "dividend" ? "dividend with no amount (or price)" : "no positive quantity or amount");
      return;
    }
    if (mapped === "reinvest" && !(hasUnits && (hasAmount || hasPrice))) {
      skip(hasUnits ? "a reinvested dividend with no amount or price" : "a reinvested dividend with no quantity");
      return;
    }
    // M4: adopt the file's currency only when it's a plausible ISO code; a junk token
    // ("Rupees") would otherwise be stored and silently drop the holding from all FX
    // totals. An unrecognised token → undefined → the import default is used instead.
    const currency = currencyOf(r);
    const row: CanonicalRow = {
      date,
      action,
      symbol,
      name: cols.name ? cell(r, cols.name).trim() || undefined : undefined,
      units: hasUnits ? units : undefined,
      price: hasUnits && hasPrice ? price : undefined,
      amount: hasAmount ? amount : undefined,
      fee: feeOf(r),
      currency,
      ref: cols.ref ? cell(r, cols.ref).trim() || undefined : undefined,
      assetType: cols.assetType ? cell(r, cols.assetType).trim() || undefined : undefined,
      row: index + 1,
    };
    if (mapped === "free") row.free = true;
    if (mapped === "reinvest") {
      const income: CanonicalRow = { ...row, action: "dividend", fee: undefined };
      rows.push(income);
      reinvested.add(income);
      cellsOf.set(income, cells);
    }
    if (reversal) reversals.push({ row, cells, buyBelowZero });
    else {
      rows.push(row);
      cellsOf.set(row, cells);
    }
  });

  // --- the fee: does the amount hold it already? Rows with all four figures tell ---
  let inside = 0;
  for (const row of rows) {
    if (row.action === "dividend" || !row.units || !row.price || !row.amount || !row.fee) continue;
    const gross = row.units * row.price;
    if (row.amount / gross > 3 || gross / row.amount > 3) continue; // a price in another unit
    const withFee = row.action === "buy" ? gross + row.fee : gross - row.fee;
    inside += Math.abs(row.amount - withFee) < Math.abs(row.amount - gross) ? 1 : -1;
  }
  if (inside >= 0) for (const row of rows) if (row.fee && row.amount && row.action !== "dividend") row.feeInAmount = true;

  const out = new Set<CanonicalRow>();
  // The file has the dividend as a row of its own too: it is one dividend.
  const paid = new Set(rows.filter((r) => r.action === "dividend" && !reinvested.has(r)).map(dividendKey));
  for (const row of reinvested) if (paid.has(dividendKey(row))) out.add(row);
  // A split that takes the old units away and gives the new ones: only half of it would be wrong.
  for (const row of rows) {
    if (!row.free || !unitsTaken.has(`${row.symbol.toUpperCase()}|${row.date}`)) continue;
    out.add(row);
    skippedRows.push({ row: row.row!, reason: UNITS_TAKEN, cells: cellsOf.get(row)! });
  }

  // --- pair each reversal with the trade it cancels, the latest one before it ---
  const bySymbol = new Map<string, CanonicalRow[]>();
  for (const row of rows) {
    const list = bySymbol.get(row.symbol.toUpperCase());
    if (list) list.push(row);
    else bySymbol.set(row.symbol.toUpperCase(), [row]);
  }
  const voided: CanonicalRow[] = [];
  for (const { row, cells, buyBelowZero } of reversals.sort((a, b) => (a.row.date < b.row.date ? -1 : a.row.date > b.row.date ? 1 : a.row.row! - b.row.row!))) {
    let match: CanonicalRow | undefined;
    for (const t of bySymbol.get(row.symbol.toUpperCase()) ?? []) {
      if (out.has(t) || !cancels(row, t)) continue;
      // On one day the nearest row: a file can run newest first.
      const nearer = match && t.date === match.date && Math.abs(t.row! - row.row!) < Math.abs(match.row! - row.row!);
      if (!match || t.date > match.date || nearer) match = t;
    }
    const what = row.action === "sell" ? "sale" : "purchase";
    if (match) {
      out.add(match);
      voided.push(match);
      skippedRows.push({ row: match.row!, reason: `this ${what} is cancelled by row ${row.row}, so both are left out`, cells: cellsOf.get(match)! });
      skippedRows.push({ row: row.row!, reason: `cancels the ${what} in row ${match.row}, so both are left out`, cells });
    } else {
      skippedRows.push({ row: row.row!, reason: `a cancelled ${what}, but no earlier ${what} in this file has the same security, quantity and amount`, cells });
    }
    // Before BUG-43 was fixed, a buy with a quantity below 0 was stored as a buy of its amount.
    if (buyBelowZero && row.amount !== undefined) voided.push({ ...row, units: undefined, price: undefined });
  }
  skippedRows.sort((a, b) => a.row - b.row);
  return { rows: out.size > 0 ? rows.filter((r) => !out.has(r)) : rows, skipped: skippedRows.length, skippedRows, voided };
}

// --- Merge plan -----------------------------------------------------------

export interface ImportSummary {
  units: number | null;
  invested: number;
  value: number | null;
  /** All sold or paid out, so there is nothing to value: `value` is null, and it is worth 0. */
  closed: boolean;
}
/** Whether the file stands in for the entries typed by hand, or is added to them. */
export type MineChoice = "replace" | "add";

/** The question a holding with entries typed by hand asks when the file adds trades to it. */
export interface MineQuestion {
  /** What was typed that carries units or cost: buys, sales, openings and adjustments, oldest
   *  first. Values stay whatever the answer. */
  entries: HoldingEvent[];
  units: number | null;
  invested: number;
  /** Dividends typed by hand. Replace takes them out too when the file has dividends of its own
   *  (`replacesDividends`): it can't stand in for something it doesn't have. */
  dividends: HoldingEvent[];
  replacesDividends: boolean;
  /** Which rows look like entries there (`AlikeQuestion`) depends on this answer. */
  comesFirst: boolean;
  /** The trades the file adds, and what they come to on their own. */
  adds: { buys: number; sells: number; from: string; to: string; units: number | null; invested: number };
  ifReplace: ImportSummary;
  ifAdd: ImportSummary;
  /** What Replace writes: the new rows, each with what only a person knows of the trade it is (`withMarks`). */
  replacing: HoldingEvent[];
  /** Set only where the figures make one answer plain. It is said, never picked. */
  likely: { answer: MineChoice; why: string } | null;
  /** What to know before answering. */
  notes: string[];
  choice: MineChoice | null;
}

/** Are the rows that look like entries there are the same ones? */
export type AlikeChoice = "same" | "different";

/** The question a holding asks when new rows have the day, action and units or amount of entries it
 *  has, and this file has no other row for those (BUG-14): the same file with a column matched
 *  differently looks like that, and so does a dividend typed by hand. (Trades typed by hand are
 *  `MineQuestion`.) */
export interface AlikeQuestion {
  pairs: Array<{ row: HoldingEvent; line: number; stored: HoldingEvent }>;
  /** With the pairs taken as one, and with the rows added too. */
  ifSame: ImportSummary;
  ifDifferent: ImportSummary;
  /** Set only where nothing in the pairs differs. It is said, never picked. */
  likely: AlikeChoice | null;
  choice: AlikeChoice | null;
}

/** A row that isn't imported unless the person ticks it. */
export interface LeftRow {
  /** The id it has, or had. */
  id: ID;
  line: number;
  entry: HoldingEvent;
  /** "known": it is stored already (BUG-51). "deleted": an earlier import brought it, and it was
   *  deleted by hand (BUG-70). */
  why: "known" | "deleted";
  /** Ticked (`ImportContext.anyway`). */
  anyway: boolean;
}

/** What has to be answered before a holding can be imported. */
export type OpenQuestion = "mine" | "currency" | "alike";

/** What the import does to one holding, whichever of the file's symbols go into it. */
export interface PlannedHolding {
  /** Stays the same while the plan is worked out again: the holding's id, or `new:` and the
   *  symbol for one that doesn't exist yet (its id is made anew each time). */
  key: string;
  /** The first of `symbols`. */
  symbol: string;
  /** The file's symbols that go into this holding. */
  symbols: string[];
  name: string;
  /** The holding's own currency (existing holding's, or the new draft's): the
   *  before/after amounts are in THIS currency, so the diff must format with it. Null while it
   *  isn't known (`open` holds "currency"). */
  currency: CurrencyCode | null;
  /** The currencies the file gives for a new holding, when there are several to choose from. */
  currencyOptions: CurrencyCode[];
  /** A new holding whose rows state no currency: `ImportContext.defaultCurrency` is used. */
  currencyFromDefault: boolean;
  /** The resolved asset class: an existing holding's own class, or the class a NEW
   *  holding will be created with (override → file guess → import default). */
  assetClass: AssetClass;
  /** id of the existing holding this merges into, or null when a new one is created. */
  existingHoldingId: string | null;
  /** The holding to create (only when existingHoldingId is null). It isn't without a new entry. */
  draft: Holding | null;
  newEvents: HoldingEvent[];
  /** First and last day of `newEvents`. */
  from: string | null;
  to: string | null;
  /** Rows skipped because that exact event already exists (idempotent re-import). */
  duplicates: number;
  /** The stored entries of those rows, for undo (`ImportBatch.alreadyThere`). */
  duplicateIds: ID[];
  /** Those, and the ones deleted by hand, each with what the person said about it. */
  left: LeftRow[];
  /** Stored entries that stand for a row of the file from now on (`HoldingEvent.importedAs`). */
  links: Array<{ eventId: ID; rowId: ID }>;
  /** Names of the file to keep on the existing holding (`Holding.importSymbols`). */
  remember: string[];
  /** Null when there is nothing to ask. */
  alike: AlikeQuestion | null;
  /** Stored entries this import takes out: the typed ones the file replaces, and what an earlier
   *  import stored for rows this file shows as cancelled (`voided`). Undo brings them back. */
  removedEventIds: string[];
  /** Entries of an earlier import that this file shows as cancelled, and the values typed for what such a
   *  sale left. */
  voided: HoldingEvent[];
  /** Null when there is nothing to ask. */
  mine: MineQuestion | null;
  /** Unanswered questions. The store refuses a plan that has any. */
  open: OpenQuestion[];
  before: ImportSummary;
  /** With the answers given so far; while `mine` is unanswered nothing typed is taken out. */
  after: ImportSummary;
  warnings: string[];
}
/** One of the holdings a security of the file may be. */
export interface HoldingCandidate {
  id: ID;
  name: string;
  accountId?: ID;
  archived: boolean;
  currency: CurrencyCode;
  units: number | null;
  invested: number;
  /** How many of the file's rows for this security it already has. */
  has: number;
}
/** A security that may be one of the holdings there are: several match its symbol or name, or
 *  another holding already has some of its rows (BUG-16). The person says which. */
export interface AmbiguousMatch {
  symbol: string;
  name: string;
  rows: number;
  candidates: HoldingCandidate[];
  /** The one that is plainly it. It is said, never picked. */
  likely: ID | null;
  /** A holding's id, NEW_ENTITY, SKIP_ROWS, or null until it is answered: its rows are in no
   *  holding of the plan then. */
  choice: string | null;
}
export interface ImportPlan {
  holdings: PlannedHolding[];
  ambiguous: AmbiguousMatch[];
  /** Rows left out here, on top of the ones `toCanonicalRows` couldn't use: in another currency
   *  than their holding. Their cells are the figures as read: `rowCells` has the file's own. */
  skippedRows: SkippedRow[];
  totals: {
    newHoldings: number;
    existingHoldings: number;
    newEvents: number;
    duplicates: number;
    /** Stored entries taken out. */
    removedEvents: number;
  };
}

export interface ImportContext {
  targetAccountId: string; // "" = no account
  targetPersonId: Owner;
  defaultAssetClass: AssetClass;
  /** For a new holding whose rows state no currency. Null: not known, so the plan asks. */
  defaultCurrency: CurrencyCode | null;
  holdings: Holding[];
  events: HoldingEvent[];
  /** The accounts an automatic payout at maturity can go to: a holding already paid out is worth
   *  0, as on the rest of the app. Without them, payouts aren't read. */
  accounts?: readonly Account[];
  /** From `toCanonicalRows`: rows that are not trades, as an earlier import may have stored them. */
  voided?: CanonicalRow[];
  /** holding id -> the answer to its `MineQuestion`. */
  mineChoices?: Record<string, MineChoice>;
  /** holding id -> the answer to its `AlikeQuestion`. */
  alikeChoices?: Record<string, AlikeChoice>;
  /** `LeftRow.id` of the rows to import after all. */
  anyway?: ReadonlySet<ID>;
  /** What was deleted (`AppSettings.deletions`). */
  deletions?: readonly Deletion[];
  /** `PlannedHolding.key` -> the currency picked for a new holding whose rows state several. */
  currencyChoices?: Record<string, CurrencyCode>;
  /** symbol (UPPER) -> existing holdingId, NEW_ENTITY to force a new holding, or SKIP_ROWS. */
  matchOverrides?: Record<string, string>;
  /** symbol (UPPER) -> asset class for a NEW holding, overriding the file guess /
   *  default. Ignored for merges (an existing holding keeps its own class). */
  assetClassOverrides?: Record<string, AssetClass>;
  /** Optional Google Finance exchange prefix (e.g. "NSE", "BSE") prepended to a new
   *  googlefinance-priced holding's ticker when the symbol has no exchange yet — so an
   *  Indian broker's "INFY" becomes "NSE:INFY" and prices out of the box. */
  googleFinanceExchange?: string;
  asOf: string;
}

const NEW = NEW_ENTITY; // "create a new holding" sentinel (shared across importers)
const norm = normalise;
/** A ticker's core with any EXCHANGE prefix ("NSE:", "MUTF_IN:") stripped, normalised.
 *  Lets a stored "NSE:INFY" match a file's raw "INFY" (and vice-versa) when matching.
 *  Only a real exchange-code-shaped prefix (letters/underscore, no spaces) is stripped,
 *  so a colon inside a fund NAME ("Franklin Feeder: US Opportunities") is left intact and
 *  can't collapse two different schemes together. */
const tickerCore = (t: string): string => {
  const m = /^([A-Za-z_]{1,10}):(.+)$/.exec(t.trim());
  return norm(m ? m[2] : t);
};

/** The name in `Holding.importSymbols` of a security in the files of account `accountId`, for a
 *  holding that isn't in that account: the same name in other files can be another holding. */
const nameFrom = (accountId: ID, symbolUpper: string): string => `${accountId}/${symbolUpper}`;

/** The base dedup key for a row: the broker ref when present (most reliable), else
 *  the row's content. A per-key counter (added by the caller) then disambiguates
 *  genuine collisions WITHIN one file — critically including rows that SHARE a ref
 *  (partial fills, or a non-unique column like a folio number mapped as ref), which
 *  otherwise produce identical ids and silently overwrite each other on apply. */
function rowBaseKey(row: CanonicalRow): string {
  // Always include the row's content, even when a ref is present: the per-key
  // counter then only ever disambiguates BYTE-IDENTICAL rows (which are
  // interchangeable), so a later export that reorders same-ref/same-date fills or
  // adds one can't positionally mismap an id (silent double-count / drop).
  const content = `${row.date}|${row.action}|${row.units ?? ""}|${row.price ?? ""}|${row.amount ?? ""}`;
  return row.ref ? `r:${row.ref}|${content}` : `h:${content}`;
}
/** Deterministic id, scoped to the HOLDING (not the account) + base key + a per-key
 *  counter. Keying on the holding id — rather than account+symbol — means moving a
 *  holding to another account (or unassigning it) can't change its imported events'
 *  ids, so re-importing the same file still dedups instead of double-counting. The
 *  `import:` prefix marks the event as import-owned and can't collide with a UUID. */
export function importEventIdPrefix(holdingId: string): string {
  return `import:${holdingId}:`;
}
function eventId(holdingId: string, baseKey: string, counter: number): string {
  return `${importEventIdPrefix(holdingId)}${baseKey}#${counter}`;
}
export function isImportedEvent(e: Pick<HoldingEvent, "id">): boolean {
  return e.id.startsWith("import:");
}

function rowToEvent(row: CanonicalRow, holdingId: string, id: string): HoldingEvent {
  const e: HoldingEvent = { id, holdingId, date: row.date, type: row.action };
  if (row.action === "dividend") {
    e.amount = row.amount ?? (row.units !== undefined && row.price !== undefined ? row.units * row.price : 0);
  } else {
    // Buy / sell. Keep units whenever present (H1) so a blank-price row still tracks
    // quantity. For the cost basis: prefer the per-unit price, BUT when units×price
    // grossly disagrees with the actual cash amount (>3×) the price is in a different
    // unit than the amount — classically bonds quoted per 100 face (qty 10000 × 98.83 =
    // 988k vs a real 9.9k amount) — so trust the amount instead (avoids a 100× blowup).
    if (row.units !== undefined) e.units = row.units;
    // The amount as traded, without a fee it already holds (BUG-47): the two are added again in the cost.
    const fee = row.feeInAmount ? (row.action === "buy" ? -row.fee! : row.fee!) : 0;
    const gross = row.amount !== undefined && row.amount + fee > 0 ? row.amount + fee : row.amount;
    const up = row.units !== undefined && row.price !== undefined ? Math.abs(row.units * row.price) : null;
    const amt = row.amount !== undefined ? Math.abs(row.amount) : null;
    const grossMismatch = up !== null && amt !== null && amt > 0 && (up / amt > 3 || amt / up > 3);
    if (row.free) {
      e.price = 0; // a known cost of nothing, not a missing one (BUG-46)
    } else if (grossMismatch) {
      e.amount = gross; // the cash amount is the reliable cost basis
    } else if (row.units !== undefined && row.price !== undefined) {
      e.price = row.price;
    } else if (row.amount !== undefined) {
      e.amount = gross;
    }
  }
  if (row.fee !== undefined) e.fee = row.fee;
  e.note = "Imported";
  return e;
}

/** Units and cost as traded, and the value with an automatic payout counted. */
function summarise(holding: Holding, events: HoldingEvent[], accounts: readonly Account[], asOf: string): ImportSummary {
  const read = withPayoutOrAccrual(holding, events, accounts, asOf);
  return {
    units: netUnits(events),
    invested: holdingPnl(events).invested,
    value: currentHoldingValue(read),
    closed: isClosed(read),
  };
}

const byDate = (a: { date: string }, b: { date: string }): number => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** A figure that differs from quantity times price by more than this isn't rounding or a fee. */
const AMOUNT_TOLERANCE = 0.03;

/** How far a buy or sale's quantity times price is from its amount: "far" (over 3 times, a price in
 *  another unit, see `rowToEvent`), "off" (more than a few percent, with its fee allowed for either
 *  way), or null when they agree or the row lacks one of the three. */
function amountGap(row: CanonicalRow): "far" | "off" | null {
  if (row.action === "dividend" || row.free || row.units === undefined || row.price === undefined || !row.amount) return null;
  const gross = row.units * row.price;
  const amount = Math.abs(row.amount);
  if (gross / amount > 3 || amount / gross > 3) return "far";
  const fee = row.fee ?? 0;
  const gap = Math.min(Math.abs(amount - gross), Math.abs(amount - gross - fee), Math.abs(amount - gross + fee));
  return gap / gross > AMOUNT_TOLERANCE ? "off" : null;
}

const rowsSay = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);

/** What the rows into one holding leave unsure about its units or cost. */
function rowWarnings(rows: readonly CanonicalRow[], tracksUnits: boolean, currency: CurrencyCode | null): string[] {
  const out: string[] = [];
  const say = (n: number): string => (currency ? formatMoney(n, currency) : n.toLocaleString());
  const far = rows.filter((r) => amountGap(r) === "far");
  if (far.length > 0) {
    const r = far[0]!;
    out.push(
      `${rowsSay(far.length, "A row's", "rows'")} quantity times price disagrees with ${far.length === 1 ? "its amount" : "their amounts"} (${formatDate(r.date)}: ${say(r.units! * r.price!)} against ${say(r.amount!)}), as with bonds quoted per 100 of face value. The amount is used.`,
    );
  }
  const off = rows.filter((r) => amountGap(r) === "off");
  if (off.length > 0) {
    const r = off[0]!;
    out.push(
      `${rowsSay(off.length, "A row's", "rows'")} quantity times price is not ${off.length === 1 ? "its amount" : "their amounts"} (${formatDate(r.date)}: ${say(r.units! * r.price!)} against ${say(r.amount!)}). Quantity times price is used: check the columns.`,
    );
  }
  const noPrice = rows.filter((r) => r.action !== "dividend" && !r.free && r.units !== undefined && r.price === undefined);
  if (noPrice.length > 0) {
    out.push(`${rowsSay(noPrice.length, "A row has", "rows have")} a quantity but no price: the cost is the row's amount, or not known without one.`);
  }
  if (tracksUnits) {
    for (const action of ["sell", "buy"] as const) {
      const bare = rows.filter((r) => r.action === action && r.units === undefined);
      if (bare.length === 0) continue;
      const what = action === "sell" ? rowsSay(bare.length, "A sale has", "sales have") : rowsSay(bare.length, "A purchase has", "purchases have");
      out.push(
        `${what} an amount but no quantity (${formatDate(bare[0]!.date)}, ${say(bare[0]!.amount ?? 0)}), so the units here don't include ${bare.length === 1 ? "it" : "them"} and prices can't refresh this holding. Add the quantity after importing.`,
      );
    }
  }
  return out;
}

/** Typed by hand, and only that: one that stands for a row of a file is that row (`importedAs`). */
const isTyped = (e: HoldingEvent): boolean => !isImportedEvent(e) && !isAutoMark(e) && !e.importedAs?.length;
/** An entry that carries units or cost. */
const isPosition = (e: HoldingEvent): boolean => e.type === "buy" || e.type === "sell" || e.type === "opening" || (e.type === "adjustment" && (e.amount ?? 0) !== 0);

/** How far off a typed quantity or amount may be, as a rounded one is. */
const ROUNDED = 0.005;
/** How far off the money of a trade may be when its quantity is the same: a rounded price. */
const SAME_MONEY = 0.01;
/** The same money, but for the cents that a price with few digits leaves. */
const EXACT = 0.0001;
/** More rows of a kind than this within a few days are not told apart. It would only take long. */
const MANY = 200;
const dayOf = (e: HoldingEvent): number => Math.round(Date.parse(e.date) / 86_400_000);
const sum = (list: readonly HoldingEvent[], of: (e: HoldingEvent) => number | undefined): number => list.reduce((n, e) => n + (of(e) ?? 0), 0);

/** What these rows moved, without their fees and with them. Nothing when they state no amount. */
function moneyOf(rows: readonly HoldingEvent[]): number[] {
  const gross = sum(rows, grossAmount);
  const fees = sum(rows, (e) => e.fee);
  return gross > 0 ? [gross, rows[0]!.type === "buy" ? gross + fees : gross - fees] : [];
}
const sameMoneyOf = (typed: HoldingEvent, rows: readonly HoldingEvent[], tolerance: number): boolean =>
  moneyOf([typed]).some((a) => moneyOf(rows).some((b) => close(a, b, tolerance)));
/** How far apart their money is. */
const moneyApart = (typed: HoldingEvent, { rows }: Pick<Twin, "rows">): number => Math.min(...moneyOf([typed]).flatMap((a) => moneyOf(rows).map((b) => Math.abs(a - b))));
/** Do these rows together have the quantity of a typed trade or dividend, or its amount when it has none? */
const saysSame = (typed: HoldingEvent, rows: readonly HoldingEvent[]): boolean =>
  typed.units === undefined ? sameMoneyOf(typed, rows, ROUNDED) : rows.every((r) => r.units !== undefined) && close(sum(rows, (r) => r.units), typed.units, ROUNDED);

/** What a typed entry is in the file, or may be. "new": rows this file adds (several: one order carried out
 *  in parts). "here": an entry that an earlier import brought. "deleted": a row left out as it was deleted by
 *  hand. `sure`: nothing else it could be. If not, it is the closest there is, maybe another trade. */
interface Twin {
  is: "new" | "here" | "deleted";
  date: string;
  rows: HoldingEvent[];
  sure: boolean;
}

/** Could these rows be the typed entry? They say the same, and on another day the money agrees too: equal
 *  quantities bought a few days apart are told apart by their price. */
const fits = (typed: HoldingEvent, { date, rows }: Twin): boolean =>
  saysSame(typed, rows) &&
  (date === typed.date || sameMoneyOf(typed, rows, SAME_MONEY)) &&
  // A sale paid as an account entry (`txnId`) is one row: that entry stands for all of its money.
  !(typed.txnId && rows.length > 1);

/** By day, and on one day by money. */
const inOrder = (a: readonly HoldingEvent[], b: readonly HoldingEvent[]): number => (a[0]!.date === b[0]!.date ? sum(a, grossAmount) - sum(b, grossAmount) : a[0]!.date < b[0]!.date ? -1 : 1);

/** Which rows the typed entries are: trades or dividends of the same kind, a few days off at most, that fit.
 *  First by day and money, then by day alone, then the rest. Entries and rows that fit each other in more than
 *  one way, as in a plan that buys the same every week, are one run. It is sure only when it has as many
 *  entries as rows and they fit in order, by day and by money: with one of them missing, any of them can be the
 *  one, and a price can tell that they were typed in another order. And only when none of them has its row on
 *  its very day: then the days were typed as they are, and one that is off may be another trade.
 *  Then the starting positions, and what is closest to the rest. */
function twinsOf(typed: readonly HoldingEvent[], added: readonly HoldingEvent[], here: readonly HoldingEvent[], deleted: readonly HoldingEvent[]): Map<HoldingEvent, Twin> {
  const days = new Map<string, Twin[]>();
  for (const [is, rows] of [["new", added], ["here", here], ["deleted", deleted]] as const) {
    for (const row of rows) {
      const k = `${row.type}|${dayOf(row)}`;
      if (!days.has(k)) days.set(k, []);
      days.get(k)!.push({ is, date: row.date, rows: [row], sure: true });
    }
  }
  /** The rows of its kind around an entry, the nearest first. */
  const around = (e: HoldingEvent): Twin[] => {
    const at = (gap: number): Twin[] => days.get(`${e.type}|${dayOf(e) + gap}`) ?? [];
    return Array.from({ length: TWIN_DAYS + 1 }, (_, gap) => (gap === 0 ? at(0) : [...at(-gap), ...at(gap)])).flat();
  };
  const fitting = (e: HoldingEvent): Twin[] => {
    const list = around(e);
    return list.length > MANY ? [] : list.filter((t) => fits(e, t));
  };
  // One order carried out in parts: the new rows of a day that are no typed entry on their own.
  const alone = new Set(typed.flatMap(fitting));
  for (const list of days.values()) {
    const parts = list.filter((t) => t.is === "new" && !alone.has(t)).flatMap((t) => t.rows);
    if (parts.length > 1) list.push({ is: "new", date: parts[0]!.date, rows: parts, sure: true });
  }

  const twins = new Map<HoldingEvent, Twin>();
  const found = new Map(typed.map((e) => [e, fitting(e)]));
  const onDay = (e: HoldingEvent, t: Twin): boolean => t.date === e.date;
  const exactly = (e: HoldingEvent, t: Twin): boolean => onDay(e, t) && sameMoneyOf(e, t.rows, EXACT);
  let precise = false;
  for (const how of [exactly, null]) {
    const rowsOf = new Map(typed.map((e) => [e, found.get(e)!.filter((t) => !how || how(e, t))]));
    const entriesOf = new Map<Twin, HoldingEvent[]>();
    for (const [e, list] of rowsOf) for (const t of list) entriesOf.set(t, entriesOf.get(t) ?? []).get(t)!.push(e);
    const seen = new Set<HoldingEvent>();
    for (const first of typed) {
      if (seen.has(first)) continue;
      const run = new Set([first]);
      const rows = new Set<Twin>();
      for (const e of run) {
        seen.add(e);
        for (const t of rowsOf.get(e)!) {
          if (rows.has(t)) continue;
          rows.add(t);
          for (const other of entriesOf.get(t)!) run.add(other);
        }
      }
      const entries = [...run].sort((a, b) => inOrder([a], [b]));
      const inFile = [...rows].sort((a, b) => inOrder(a.rows, b.rows));
      // Of new rows that are all alike, some may be left over.
      const alike = how === exactly && inFile.every((t) => t.is === "new");
      if (!alike && entries.length !== inFile.length) continue;
      if (entries.some((e, i) => twins.has(e) || !rowsOf.get(e)!.includes(inFile[i]!) || (precise && !onDay(e, inFile[i]!) && !sameMoneyOf(e, inFile[i]!.rows, EXACT)))) continue;
      const place = new Map(inFile.map((t, i) => [t, i]));
      const otherWay = entries.some((e, i) =>
        rowsOf.get(e)!.some((t) => {
          const [mine, other] = [inFile[i]!, entries[place.get(t)!]];
          return other && moneyApart(e, t) + moneyApart(other, mine) < moneyApart(e, mine) + moneyApart(other, t) - 0.005;
        }),
      );
      if (!otherWay) entries.forEach((e, i) => twins.set(e, inFile[i]!));
    }
    precise = twins.size > 0;
  }

  // A starting position stands for what was bought and sold up to its day. It is those rows only when they
  // leave its quantity at its cost: the same quantity alone can be a later purchase, in a file that begins
  // after it. Not with an earlier import here, which it was typed or kept beside.
  for (const e of here.length > 0 ? [] : typed) {
    if (e.type !== "opening") continue;
    const rows = upTo(e, added, twins);
    const cost = grossAmount(e) + (e.fee ?? 0);
    const left = costLeft(rows);
    const same = e.units === undefined ? close(cost, left, ROUNDED) : unitsAgree(e, rows) && close(cost, left, SAME_MONEY);
    if (cost > 0 && same) twins.set(e, { is: "new", date: e.date, rows, sure: true });
  }

  const taken = new Set([...twins.values()].flatMap((t) => t.rows));
  for (const e of typed) {
    if (twins.has(e)) continue;
    const left = around(e).slice(0, MANY).filter((t) => !t.rows.some((r) => taken.has(r)) && (t.is === "new" || saysSame(e, t.rows)));
    // What says the same goes first, then the nearest money, then the nearest day.
    const same = left.filter((t) => saysSame(e, t.rows));
    const best = same.length > 0 ? same : left;
    if (best.length > 0) twins.set(e, { ...best.reduce((a, t) => (moneyApart(e, t) < moneyApart(e, a) ? t : a)), sure: false });
  }
  return twins;
}

/** The trades up to the day of a starting position that are no other typed entry. */
const upTo = (opening: HoldingEvent, added: readonly HoldingEvent[], twins: ReadonlyMap<HoldingEvent, Twin>): HoldingEvent[] => {
  const taken = new Set([...twins.values()].flatMap((t) => (t.sure ? t.rows : [])));
  return added.filter((r) => r.type !== "dividend" && r.date <= opening.date && !taken.has(r));
};
const unitsAgree = (opening: HoldingEvent, rows: readonly HoldingEvent[]): boolean =>
  opening.units !== undefined && rows.every((r) => r.units !== undefined) && close(netUnits(rows)!, opening.units, ROUNDED);
/** What the part that is still held had cost, on average. 0 when it can't be said. */
function costLeft(rows: readonly HoldingEvent[]): number {
  const buys = rows.filter((r) => r.type === "buy");
  const cost = sum(buys, (r) => grossAmount(r) + (r.fee ?? 0));
  if (buys.length === rows.length) return cost;
  return rows.every((r) => r.units !== undefined) ? (cost * netUnits(rows)!) / sum(buys, (r) => r.units) : 0;
}

/** The new rows as Replace writes them. One that is surely an entry typed here keeps what a file never says:
 *  the note, that its money is on record elsewhere, and of a sale that it was everything (`closes`) and the
 *  account entry it was paid as. Without `closes` a holding that was sold would count again, which is said;
 *  on another sale it would hide what is still held, with no word. So never on a row that may be it. */
function withMarks(added: readonly HoldingEvent[], twins: ReadonlyMap<HoldingEvent, Twin>): HoldingEvent[] {
  const marked = new Map<HoldingEvent, HoldingEvent>();
  for (const [e, { rows, sure }] of twins) {
    if (e.type === "opening" || !sure) continue;
    const { note, cashElsewhere, closes, txnId, received } = e;
    rows.forEach((r, i) => {
      const last = i === rows.length - 1;
      marked.set(r, { ...r, ...(note ? { note } : {}), ...(cashElsewhere ? { cashElsewhere } : {}), ...(last && closes ? { closes } : {}), ...(last && txnId ? { txnId } : {}), ...(last && received ? { received } : {}) });
    });
  }
  return added.map((r) => marked.get(r) ?? r);
}

const count = (units: number): string => `${units.toLocaleString(undefined, { maximumFractionDigits: 4 })} unit${units === 1 ? "" : "s"}`;
const WORD: Record<HoldingEvent["type"], string> = { buy: "buy", sell: "sale", opening: "starting position", adjustment: "adjustment", dividend: "dividend", valuation: "value" };
/** "the buy of 10 units on 1 Mar 2026", three of them at most. */
function named(list: readonly HoldingEvent[], currency: CurrencyCode, also?: (e: HoldingEvent) => string): string {
  const texts = list.slice(0, 3).map((e) => {
    const what = e.units !== undefined ? ` of ${count(e.units)}` : grossAmount(e) !== 0 ? ` of ${formatMoney(grossAmount(e), currency)}` : "";
    return `the ${WORD[e.type]}${what} on ${formatDate(e.date)}${also?.(e) ?? ""}`;
  });
  if (list.length > 3) texts.push(`${list.length - 3} more`);
  return texts.length > 1 ? `${texts.slice(0, -1).join(", ")} and ${texts[texts.length - 1]}` : texts[0]!;
}

/** The question a holding asks when the file adds trades to entries typed by hand (BUG-02, BUG-18),
 *  or null when there is nothing to ask. `deleted`: the file's rows that are left out as they were deleted. */
function mineQuestion(
  holding: Holding,
  existing: HoldingEvent[],
  added: HoldingEvent[],
  deleted: HoldingEvent[],
  fileHasDividends: boolean,
  asked: boolean,
  choice: MineChoice | null,
  summary: (events: HoldingEvent[], added: HoldingEvent[]) => ImportSummary,
): MineQuestion | null {
  const trades = added.filter((e) => e.type !== "dividend");
  const typed = existing.filter(isTyped).sort(byDate);
  const entries = typed.filter(isPosition);
  if (trades.length === 0 || entries.length === 0) return null;
  const dividends = typed.filter((e) => e.type === "dividend");
  const replacesDividends = fileHasDividends && dividends.length > 0;
  const goes = replacesDividends ? [...entries, ...dividends] : entries;
  const out = new Set(goes);
  const twins = twinsOf(goes, added, existing.filter((e) => !isTyped(e) && (isPosition(e) || e.type === "dividend")), deleted);
  const replacing = withMarks(added, twins);
  const ifReplace = summary(existing.filter((e) => !out.has(e)), replacing);
  const ifAdd = summary(existing, added);
  const units = netUnits(entries);
  const invested = holdingPnl(entries).invested;
  const from = trades.reduce((min, e) => (e.date < min ? e.date : min), trades[0]!.date);
  const to = trades.reduce((max, e) => (e.date > max ? e.date : max), trades[0]!.date);
  const adds = {
    buys: trades.filter((e) => e.type === "buy").length,
    sells: trades.filter((e) => e.type === "sell").length,
    from,
    to,
    units: netUnits(trades),
    invested: holdingPnl(trades).invested,
  };

  // Replace is said to be right only for an entry that the file surely has: a new row fits, with its money when
  // it was typed (0 is money that no row has). Dated outside the file's trades it never is, as the file may not cover that day.
  const inDates = (e: HoldingEvent): boolean => e.date >= from && e.date <= to;
  const kept = goes.filter((e) => twins.get(e)?.sure && twins.get(e)!.is === "new");
  const inFile = kept.filter((e) => {
    const { date, rows } = twins.get(e)!;
    return e.type === "opening" || ((inDates(e) || date === e.date) && ((e.price ?? e.amount) === undefined || sameMoneyOf(e, rows, SAME_MONEY)));
  });
  const openings = inFile.filter((e) => e.type === "opening");
  const notInFile = goes.filter((e) => !inFile.includes(e));
  // Sold entirely, as the owner said on a sale, and held again after Replace, though the file adds nothing
  // bought after that sale.
  const closing = goes.filter((e) => e.closes).pop();
  const reopens = closing !== undefined && summary(existing, []).closed && !ifReplace.closed && !trades.some((e) => e.type === "buy" && e.date > closing.date);
  let likely: MineQuestion["likely"] = null;
  if (notInFile.length === 0 && deleted.length === 0 && !reopens) {
    const upToDay = openings.length > 0 ? `the file's trades up to ${formatDate(openings[openings.length - 1]!.date)} come to the ${openings.some((e) => e.units !== undefined) ? "units and " : ""}cost of your starting position` : "";
    const each = "the file has each trade you typed, about the same day and with the same quantity or amount";
    likely = { answer: "replace", why: `${openings.length === 0 ? each : openings.length === goes.length ? upToDay : `${upToDay}, and it has the other trades you typed`}.` };
  } else if (ifReplace.units !== null && ifReplace.units < -1e-9 && ifAdd.units !== null && ifAdd.units >= -1e-9 && goes.every((e) => e.date < from && !twins.has(e))) {
    likely = { answer: "add", why: "the file sells more than it buys, so it leaves out purchases you typed." };
  }

  const notes: string[] = [];
  const say = (list: readonly HoldingEvent[], also?: (e: HoldingEvent) => string): string => named(list, holding.currency, also);
  const it = (list: readonly unknown[]): string => (list.length === 1 ? "it" : "them");
  // What Replace loses comes first, as the review shows three notes. The first one names each entry that it
  // takes out and that isn't surely in the file, whatever the reason is, those with nothing like them in front.
  if (notInFile.length > 0) {
    const money = (rows: readonly HoldingEvent[]): string => (rows[0]!.units !== undefined && moneyOf(rows).length > 0 ? ` for ${formatMoney(moneyOf(rows)[0]!, holding.currency)}` : "");
    const like = (e: HoldingEvent): string => {
      const twin = twins.get(e);
      const rows = e.type === "opening" ? upTo(e, trades, twins) : (twin?.rows ?? []);
      if (rows.length === 0) return `${money([e])} (nothing close in the file)`;
      if (!twin) return `${money([e])} (the file's new trades up to then: ${[netUnits(rows) === null ? "" : count(netUnits(rows)!), `${formatMoney(holdingPnl(rows).invested, holding.currency)} invested`].filter(Boolean).join(", ")})`;
      return `${money([e])} (${{ new: "closest", here: "closest, from an earlier import", deleted: "closest, deleted by you" }[twin.is]}: ${rows.length > 1 ? `${rows.length} rows on ${formatDate(rows[0]!.date)}` : say(rows)}${money(rows)})`;
    };
    const dated = (list: readonly HoldingEvent[], when: string, why: string): string =>
      list.length === 0 ? "" : ` ${list.length < notInFile.length ? `${list.length} of them ${list.length === 1 ? "is" : "are"}` : list.length === 1 ? "It is" : "They are"} dated ${when}, so the file may not have ${it(list)}${why}.`;
    // A file's trades say nothing about the days of its dividends, and a starting position is about the time before it.
    const before = notInFile.filter((e) => e.date < from && e.type !== "dividend");
    const after = notInFile.filter((e) => e.date > to && e.type !== "dividend" && e.type !== "opening");
    notes.push(
      `Replace loses ${say([...notInFile].sort((a, b) => Number(twins.has(a)) - Number(twins.has(b))), like)} if the file doesn't have ${it(notInFile)}.` +
        dated(before, `before the file's first trade (${formatDate(from)})`, "") +
        dated(after, `after the file's last trade (${formatDate(to)})`, " yet"),
    );
  }
  if (reopens) {
    notes.push(
      `You marked ${say([closing])} as everything sold. Replace opens this holding again${ifReplace.value === null ? "" : `, at its last value of ${formatMoney(ifReplace.value, holding.currency)}`}. If the file has that sale, edit it after the import and choose "Everything".`,
    );
  }
  // What deleting an entry by hand leaves behind, and what a row that isn't surely that entry can't know.
  const dropped = goes.filter((e) => e.type === "opening" || !kept.includes(e));
  const paid = dropped.filter((e) => e.txnId !== undefined);
  if (paid.length > 0) {
    notes.push(
      `You settled this deposit with ${say(paid)}. Replace takes it out, and the entry it paid into your account stays, as when you delete the sale by hand.${holding.cashAccountId ? " If the file has that sale, its row pays into the linked account a second time. See the balances above." : ""}`,
    );
  }
  const moved = dropped.filter((e) => e.cashElsewhere);
  if (holding.cashAccountId && moved.length > 0) {
    notes.push(`You marked ${say(moved)} as not moving money in the linked account. Replace drops that mark: if the file has ${it(moved)}, its row moves the money. See the balances above.`);
  }
  if (deleted.length > 0) {
    notes.push(`The file's ${say(deleted).replace(/^the /, "")} ${deleted.length === 1 ? "is" : "are"} left out, as you deleted ${it(deleted)} after an earlier import. To bring ${it(deleted)} back, tick ${it(deleted)} in the list of rows you deleted.`);
  }
  // Costs, not units: an estimate typed as an amount has no units to compare.
  if (likely === null && invested > 0 && ifReplace.invested < 0.8 * invested) {
    notes.push(
      `The file comes to ${formatMoney(ifReplace.invested, holding.currency)} of the ${formatMoney(invested, holding.currency)} you typed, so it may hold only part of the history. If so, neither answer is exact: Replace loses the rest, and Add counts the part in the file twice.`,
    );
  }
  const noted = dropped.filter((e) => e.note && twins.has(e));
  if (noted.length > 0) notes.push(`Replace drops your note on ${say(noted)}.`);
  const fees = sum(kept.filter((e) => e.type !== "opening" && !twins.get(e)!.rows.some((r) => r.fee)), (e) => e.fee);
  if (fees > 0) notes.push(`You typed ${formatMoney(fees, holding.currency)} in fees that the file's rows don't have. Replace leaves them out.`);
  if (likely === null) {
    if (inFile.length > 0) notes.push(`The file has ${say(inFile)} too, so Add counts ${it(inFile)} twice.`);
    if (notInFile.some((e) => (twins.get(e)?.is ?? "new") === "new") && (units !== null ? adds.units !== null && close(units, adds.units, 1e-6) : invested > 0 && close(invested, adds.invested, ROUNDED))) {
      notes.push(`All you typed comes to the same ${units !== null ? "units" : "cost"} as the file adds, so they may still be the same trades, typed as one or on other days.`);
    }
  }
  return { entries, units, invested, dividends, replacesDividends, comesFirst: asked && dividends.length > 0, adds, ifReplace, ifAdd, replacing, likely, notes, choice };
}

const totalsOf = (planned: readonly PlannedHolding[]): ImportPlan["totals"] => ({
  newHoldings: planned.filter((p) => p.draft !== null && p.newEvents.length > 0).length,
  existingHoldings: planned.filter((p) => p.existingHoldingId !== null).length,
  newEvents: planned.reduce((n, p) => n + p.newEvents.length, 0),
  duplicates: planned.reduce((n, p) => n + p.duplicates, 0),
  removedEvents: planned.reduce((n, p) => n + p.removedEventIds.length, 0),
});

/** Does importing this holding change anything? */
export const changesSomething = (p: PlannedHolding): boolean => p.newEvents.length + p.removedEventIds.length + p.links.length + p.remember.length > 0;

/** The plan without the holdings the person unticked (`PlannedHolding.key`): what gets written. */
export function withoutHoldings(plan: ImportPlan, keys: ReadonlySet<string>): ImportPlan {
  if (keys.size === 0) return plan;
  const holdings = plan.holdings.filter((p) => !keys.has(p.key));
  return { ...plan, holdings, totals: totalsOf(holdings) };
}

/** One holding the file writes into, while its rows are gathered. */
interface Target {
  key: string;
  existing: Holding | null;
  holding: Holding;
  /** The person was asked which holding this is: the answer is kept. */
  asked: boolean;
  currency: CurrencyCode | null;
  currencyOptions: CurrencyCode[];
  currencyFromDefault: boolean;
  symbols: string[];
  /** `ticked`: a row the person brought in after all. */
  added: Array<{ row: CanonicalRow; event: HoldingEvent; ticked: boolean }>;
  left: Array<{ row: CanonicalRow; id: ID; why: LeftRow["why"]; anyway: boolean }>;
  /** The ids of all its rows in this file. */
  ids: Set<ID>;
  /** How many rows of the file have a base key so far. */
  counts: Map<string, number>;
  hasDividends: boolean;
  voided: Set<string>;
}

const sameUnits = (a: HoldingEvent, b: HoldingEvent): boolean => a.units !== undefined && b.units !== undefined && close(a.units, b.units, 1e-9);
const sameMoney = (a: HoldingEvent, b: HoldingEvent): boolean => grossAmount(a) > 0 && Math.abs(grossAmount(a) - grossAmount(b)) < 0.01;
/** The broker's reference in an imported entry's id, or "". */
const refOf = (e: HoldingEvent): string => {
  const base = e.id.slice(importEventIdPrefix(e.holdingId).length);
  return base.startsWith("r:") ? base.slice(2, base.indexOf(`|${e.date}|`)) : "";
};

/** Each new row that has the day, action and units or amount of one of `stored`, with that one
 *  (BUG-14). An entry is paired once, best with a row that has both figures the same. */
function alikePairs(added: Target["added"], stored: HoldingEvent[]): AlikeQuestion["pairs"] {
  const free = new Map<string, HoldingEvent[]>();
  for (const e of stored) {
    const k = `${e.date}|${e.type}`;
    const list = free.get(k);
    if (list) list.push(e);
    else free.set(k, [e]);
  }
  const pairs: AlikeQuestion["pairs"] = [];
  for (const { row, event, ticked } of added) {
    const list = ticked ? undefined : free.get(`${event.date}|${event.type}`);
    if (!list) continue;
    const found = list.find((e) => sameUnits(e, event) && sameMoney(e, event)) ?? list.find((e) => sameUnits(e, event) || sameMoney(e, event));
    if (!found) continue;
    list.splice(list.indexOf(found), 1);
    pairs.push({ row: event, line: row.row ?? 0, stored: found });
  }
  return pairs;
}

/** Nothing in the pair says that they are two trades. */
function agrees({ row, stored }: AlikeQuestion["pairs"][number]): boolean {
  if (row.units !== undefined && stored.units !== undefined && !sameUnits(row, stored)) return false;
  if (grossAmount(row) > 0 && grossAmount(stored) > 0 && !close(grossAmount(row), grossAmount(stored), AMOUNT_TOLERANCE)) return false;
  return refOf(row) === "" || refOf(stored) === "" || refOf(row) === refOf(stored);
}

/**
 * Build a detailed, reviewable plan from canonical rows. Pure: computes what WOULD
 * change (new holdings, events to add, entries to take out, duplicates skipped,
 * before/after totals) and what has to be asked first, without mutating anything.
 */
export function planImport(rows: CanonicalRow[], ctx: ImportContext): ImportPlan {
  const byId = new Map(ctx.holdings.map((h) => [h.id, h]));
  const eventsByHolding = new Map<string, HoldingEvent[]>();
  // Every row that is stored, under its entry's own id or one the entry stands for, with that entry.
  const stored = new Map<ID, ID>();
  const holdersOf = new Map<string, Set<ID>>(); // what a row says -> the holdings that have such a row
  for (const e of ctx.events) {
    const arr = eventsByHolding.get(e.holdingId);
    if (arr) arr.push(e);
    else eventsByHolding.set(e.holdingId, [e]);
    const prefix = importEventIdPrefix(e.holdingId);
    for (const id of e.importedAs ? [e.id, ...e.importedAs] : [e.id]) {
      stored.set(id, e.id);
      if (!id.startsWith(prefix) || !byId.has(e.holdingId)) continue;
      const base = id.slice(prefix.length, id.lastIndexOf("#"));
      const holders = holdersOf.get(base);
      if (holders) holders.add(e.holdingId);
      else holdersOf.set(base, new Set([e.holdingId]));
    }
  }
  const deleted = deletedByHand(ctx.deletions, Collections.holdingEvents);

  // --- which of the account's holdings a security is ---
  const inAccount = ctx.holdings.filter((h) => (h.accountId ?? "") === ctx.targetAccountId);
  const tracked = inAccount.filter((h) => !h.archived);
  const stopped = inAccount.filter((h) => h.archived);
  // Match on the ticker CORE (exchange prefix stripped) so a holding stored as
  // "NSE:INFY" from a prior prefixed import still matches a raw "INFY" in the file:
  // otherwise the re-import previews as a bogus NEW holding (N5).
  const alike = (list: Holding[], g: Group): Holding[] => {
    const byTicker = list.filter((h) => h.ticker && tickerCore(h.ticker) === tickerCore(g.symbol));
    return byTicker.length > 0 ? byTicker : list.filter((h) => norm(h.name) === norm(g.name) || norm(h.name) === norm(g.symbol));
  };
  const hasName = (name: string) => (h: Holding): boolean => h.importSymbols?.includes(name) === true;
  const matching = (symbolUpper: string, g: Group): Holding[] => {
    // The one the person said it is, though it is in another account.
    const placed = ctx.holdings.filter(hasName(nameFrom(ctx.targetAccountId, symbolUpper)));
    if (placed.length > 0) return placed;
    // The name an import kept first: it stays right when the holding is renamed (BUG-16).
    const named = (list: Holding[]): Holding[] => list.filter(hasName(symbolUpper));
    if (named(tracked).length > 0) return named(tracked);
    const found = [...named(stopped), ...alike(tracked, g)];
    return found.length > 0 ? found : alike(stopped, g);
  };

  // Group rows by symbol, preserving first-seen name and a stable order (by date,
  // then first-seen index) so dedup counters are reproducible across re-imports.
  interface Group {
    symbol: string;
    name: string;
    rows: Array<{ row: CanonicalRow; i: number }>;
    voided: CanonicalRow[];
  }
  const groups = new Map<string, Group>();
  const groupOf = (row: CanonicalRow): Group => {
    const key = row.symbol.toUpperCase();
    let g = groups.get(key);
    if (!g) {
      g = { symbol: row.symbol, name: row.name || row.symbol, rows: [], voided: [] };
      groups.set(key, g);
    } else if (g.name === g.symbol && row.name) {
      g.name = row.name; // fill a better display name if a later row has one
    }
    return g;
  };
  rows.forEach((row, i) => groupOf(row).rows.push({ row, i }));
  for (const row of ctx.voided ?? []) groupOf(row).voided.push(row);

  const targets = new Map<string, Target>(); // by holding id, in the file's order
  const ambiguous: AmbiguousMatch[] = [];
  const skippedRows: SkippedRow[] = [];
  const skip = (row: CanonicalRow, reason: string): void => {
    skippedRows.push({
      row: row.row ?? 0,
      reason,
      cells: { date: row.date, action: row.action, symbol: row.symbol, units: row.units?.toString() ?? "", amount: row.amount?.toString() ?? "" },
    });
  };

  for (const [symbolUpper, g] of groups) {
    // A NEW holding takes the currency its rows state, and the account's only when they state
    // none. With several, or none known at all, the person says which: an amount stored under the
    // wrong currency is wrong by the exchange rate and can't be told apart later (BUG-45, BUG-85).
    const stated = [...new Set(g.rows.map((r) => r.row.currency).filter((c) => c !== undefined))];
    const picked = ctx.currencyChoices?.[`new:${symbolUpper}`];
    const newCurrency: CurrencyCode | null =
      stated.length > 1 ? (picked !== undefined && stated.includes(picked) ? picked : null) : (stated[0] ?? ctx.defaultCurrency);
    // The id a new holding for it has, on every device and in every tab (BUG-86).
    const made = (n: number): ID => madeId("hold", [ctx.targetAccountId, ctx.targetPersonId, newCurrency ?? "", symbolUpper], n);

    // --- resolve the target holding ---
    let matched = matching(symbolUpper, g);
    const before = byId.get(made(0)); // made by an import, and since renamed or moved
    if (matched.length === 0 && before) matched = [before];
    // Another holding can have rows of it that the matched one doesn't: the one it was imported
    // into before, under another account choice or name (BUG-16). Rows without units say too little
    // (the same monthly amount goes into many funds), unless most of the rows are there, or it also
    // has the name. With a match in the account, another account doesn't count: two people can buy
    // the same fund every month.
    const bases = g.rows.map(({ row }) => rowBaseKey(row));
    const elsewhere = new Map<ID, { rows: number; units: boolean }>();
    bases.forEach((base, i) => {
      const holders = holdersOf.get(base);
      if (!holders || matched.some((h) => holders.has(h.id))) return;
      for (const id of holders) {
        const had = elsewhere.get(id) ?? { rows: 0, units: false };
        elsewhere.set(id, { rows: had.rows + 1, units: had.units || g.rows[i]!.row.units !== undefined });
      }
    });
    const saysEnough = (h: Holding, e: { rows: number; units: boolean }): boolean =>
      e.units || e.rows * 2 > g.rows.length || hasName(symbolUpper)(h) || alike([h], g).length > 0;
    const others = [...elsewhere]
      .filter(([id, e]) => (matched.length === 0 ? saysEnough(byId.get(id)!, e) : e.units && inAccount.includes(byId.get(id)!)))
      .map(([id]) => byId.get(id)!);
    const override = ctx.matchOverrides?.[symbolUpper];
    const said = override === NEW || override === SKIP_ROWS || (override && byId.has(override)) ? override : null;
    const asked = matched.length > 1 || others.length > 0;
    if (asked) {
      if (g.rows.length === 0) continue; // only cancelled rows: nothing to place
      const candidates = [...matched, ...others].map((h): HoldingCandidate => {
        const events = eventsByHolding.get(h.id) ?? [];
        return {
          id: h.id,
          name: h.name,
          accountId: h.accountId,
          archived: h.archived === true,
          currency: h.currency,
          units: netUnits(events),
          invested: holdingPnl(events).invested,
          has: bases.filter((b) => holdersOf.get(b)?.has(h.id)).length,
        };
      });
      const having = candidates.filter((c) => c.has > 0);
      // Not when one matches by name and another has the rows, or when it belongs to someone else.
      const plain = matched.length !== 1 && having.length === 1 && byId.get(having[0]!.id)!.personId === ctx.targetPersonId && (having[0]!.has > 1 || g.rows.some(({ row }) => row.units !== undefined));
      ambiguous.push({ symbol: g.symbol, name: g.name, rows: g.rows.length, candidates, likely: plain ? having[0]!.id : null, choice: said });
      if (said === null || said === SKIP_ROWS) continue;
    }
    const existing: Holding | null = said === NEW ? null : ((said ? byId.get(said) : matched[0]) ?? null);
    if (!existing && g.rows.length === 0) continue; // every row was cancelled: no holding to create
    const currency: CurrencyCode | null = existing ? existing.currency : newCurrency;

    // Asset class for a NEW holding: explicit override → file "security type" guess →
    // import default. An EXISTING holding keeps its own class (never reclassified by
    // an import). The guess uses the first row whose asset-type text is recognisable.
    const guessedClass = g.rows.map((r) => guessAssetClass(r.row.assetType)).find((c) => c !== null) ?? null;
    const draftAssetClass: AssetClass = ctx.assetClassOverrides?.[symbolUpper] ?? guessedClass ?? ctx.defaultAssetClass;

    // Live-price setup for a NEW holding: source defaults from the class, ticker is the
    // file symbol — prefixed with the exchange for Google Finance when one is given and
    // the symbol lacks its own (so "INFY" → "NSE:INFY", but "NSE:INFY"/"VOO" stay put).
    const draftSource = draftAssetClass && g.symbol ? defaultPriceSource(draftAssetClass) : undefined;
    const exch = ctx.googleFinanceExchange?.trim();
    const draftTicker = !g.symbol
      ? undefined
      : draftSource === "googlefinance" && exch && !g.symbol.includes(":")
        ? `${exch}:${g.symbol}`
        : g.symbol;

    let n = 0;
    while (byId.has(made(n))) n++; // "a new one" beside the one an import made before
    const holdingId = existing ? existing.id : made(n);
    let target = targets.get(holdingId);
    if (!target) {
      target = {
        key: existing ? existing.id : `new:${symbolUpper}`,
        existing,
        holding: existing ?? {
          id: holdingId,
          name: g.name,
          personId: ctx.targetPersonId,
          accountId: ctx.targetAccountId || undefined,
          assetClass: draftAssetClass,
          // Not known yet: ISO 4217's code for "no currency". Never written, as the store refuses a
          // plan with an open question.
          currency: currency ?? "XXX",
          incomeMode: "accumulating",
          ticker: draftTicker,
          ...(draftSource && draftTicker ? { priceSource: draftSource } : {}),
          importSymbols: [symbolUpper],
        },
        asked: false,
        currency,
        currencyOptions: existing || stated.length < 2 ? [] : stated,
        currencyFromDefault: !existing && stated.length === 0,
        symbols: [],
        added: [],
        left: [],
        ids: new Set(),
        counts: new Map(),
        hasDividends: false,
        voided: new Set(),
      };
      targets.set(holdingId, target);
    }
    const t = target;
    t.asked ||= asked;
    if (g.rows.length > 0) t.symbols.push(g.symbol);

    // --- build candidate events, dedup against existing ids ---
    const ordered = [...g.rows].sort((x, y) => byDate(x.row, y.row) || x.i - y.i);
    // The counter is keyed on the FULL base key (ref or content), per TARGET HOLDING and not per
    // symbol: two symbols merged into one holding with identical rows would otherwise both get #0
    // and collide on apply (N2). Re-import stays idempotent, as identical rows are interchangeable.
    const nextId = (row: CanonicalRow): string => {
      const base = rowBaseKey(row);
      const i = t.counts.get(base) ?? 0;
      t.counts.set(base, i + 1);
      return eventId(holdingId, base, i);
    };
    for (const { row } of ordered) {
      // Taken for a skipped row too, so the ids of the others stay what an earlier import gave them.
      const id = nextId(row);
      t.ids.add(id);
      if (currency !== null && row.currency !== undefined && row.currency !== currency) {
        skip(
          row,
          existing
            ? `in ${row.currency}, and ${existing.name} is in ${currency}: amounts aren't converted${stored.has(id) ? `. An earlier import stored this row as ${currency}: check that entry` : ""}`
            : `in ${row.currency}, and you chose ${currency} for ${g.name}`,
        );
        continue;
      }
      if (t.currencyOptions.length > 0 && row.currency === undefined) {
        skip(row, `states no currency, and ${g.name} has rows in ${t.currencyOptions.join(" and ")}`);
        continue;
      }
      const why = stored.has(id) ? "known" : deleted.has(id) ? "deleted" : null;
      const anyway = why !== null && ctx.anyway?.has(id) === true;
      // The file's own, for the question about typed ones: here already, or coming in.
      if (row.action === "dividend" && (why !== "deleted" || anyway)) t.hasDividends = true;
      if (why !== null) t.left.push({ row, id, why, anyway });
      if (why === null || (why === "deleted" && anyway)) t.added.push({ row, event: rowToEvent(row, holdingId, id), ticked: anyway });
    }
    // What an earlier import stored for a row this file shows as cancelled. Identical rows are
    // interchangeable, so it is the last of them that goes.
    for (const row of g.voided) {
      const id = nextId(row);
      if (stored.has(id)) t.voided.add(id);
    }
  }

  // --- what it all comes to, per holding, however many symbols went into it (BUG-69) ---
  const planned: PlannedHolding[] = [];
  for (const [holdingId, t] of targets) {
    if (t.symbols.length === 0 && t.voided.size === 0) continue; // only cancelled rows, never stored
    const { existing, holding } = t;
    // A stored row imported once more is another trade: it takes the next number that is free (BUG-51).
    for (const { row, why, anyway } of t.left) {
      if (why !== "known" || !anyway) continue;
      const base = rowBaseKey(row);
      let i = t.counts.get(base)!;
      while (stored.has(eventId(holdingId, base, i))) i++;
      t.counts.set(base, i + 1);
      t.added.push({ row, event: rowToEvent(row, holdingId, eventId(holdingId, base, i)), ticked: true });
    }
    const existingEvents = existing ? (eventsByHolding.get(holdingId) ?? []) : [];
    // A sale that never was takes the value typed for what it left with it.
    const voided = existingEvents.filter((e) => t.voided.has(e.id)).flatMap((e) => [e, ...restsOf(existingEvents, e)]);
    const kept = voided.length > 0 ? existingEvents.filter((e) => !voided.includes(e)) : existingEvents;
    const choice = ctx.mineChoices?.[holdingId] ?? null;
    const free = kept.filter((e) => !t.ids.has(e.id) && !e.importedAs?.some((id) => t.ids.has(id)));
    const imported = alikePairs(t.added, free.filter((e) => !isTyped(e)));
    // "Replace or add" comes up whatever is said about the pairs, when a trade is in none of them.
    // Typed dividends then go with the typed trades: they are asked about when both stay. So which
    // pairs there are depends on its answer, and they are asked about after it.
    const known = new Set(imported.map((p) => p.row));
    const mineAsked = kept.some((e) => isTyped(e) && isPosition(e)) && t.added.some((a) => a.event.type !== "dividend" && !known.has(a.event));
    const pairs = mineAsked && choice !== "add" ? imported : alikePairs(t.added, free.filter((e) => !isTyped(e) || e.type === "dividend"));
    const paired = new Set(pairs.map((p) => p.row));
    const waits = choice === null && mineAsked;
    const alikeChoice = pairs.length > 0 && !waits ? (ctx.alikeChoices?.[holdingId] ?? null) : null;
    const news = alikeChoice === "different" ? t.added : t.added.filter((a) => !paired.has(a.event));
    // Applying the import stamps its records with the time it is applied, after every record here,
    // so the preview reads them as recorded last too: a value they overtake (BUG-22) shows none.
    const last = (e: HoldingEvent): HoldingEvent => ({ ...e, createdAt: RECORDED_LAST });
    const summary = (events: HoldingEvent[], adds: HoldingEvent[] = []): ImportSummary => summarise(holding, events.concat(adds.map(last)), ctx.accounts ?? [], ctx.asOf);
    const leftOut = t.left.filter((l) => l.why === "deleted" && !l.anyway).map((l) => rowToEvent(l.row, holdingId, l.id));
    const mine = existing ? mineQuestion(existing, kept, news.map((a) => a.event), leftOut, t.hasDividends, mineAsked, choice, summary) : null;
    const replaced = mine?.choice === "replace" ? (mine.replacesDividends ? [...mine.entries, ...mine.dividends] : mine.entries) : [];
    // A row that is an entry the file replaces, with what was marked on that one.
    const marked = new Map((mine?.choice === "replace" ? mine.replacing : []).map((e) => [e.id, e]));
    const written = ({ event }: Target["added"][number]): HoldingEvent => marked.get(event.id) ?? event;
    const newEvents = news.map(written);
    const out = new Set(replaced);
    const stays = out.size > 0 ? kept.filter((e) => !out.has(e)) : kept;
    const before = existing ? summary(existingEvents) : { units: null, invested: 0, value: null, closed: false };
    const afterEvents = stays.concat(newEvents.map(last));
    const after = summary(afterEvents);
    const alike: AlikeQuestion | null =
      pairs.length === 0 || waits
        ? null
        : {
            pairs,
            ifSame: summary(stays, t.added.filter((a) => !paired.has(a.event)).map(written)),
            ifDifferent: summary(stays, t.added.map(written)),
            likely: pairs.every(agrees) ? "same" : null,
            choice: alikeChoice,
          };

    const warnings = rowWarnings(news.map((a) => a.row), after.units !== null, t.currency);
    if (before.value !== null && after.value === null && overtakenBy(withFdAccrual(holding, afterEvents, ctx.asOf))) {
      warnings.push("The value already entered won't count once these are added, as they are recorded after it: add a new value after importing.");
    }
    // A typed entry that stands for a row the file now shows as cancelled: it is the person's, so it stays.
    const gone = [...t.voided].flatMap((id) => existingEvents.find((e) => e.id !== id && e.id === stored.get(id)) ?? []);
    if (gone.length > 0) {
      const e = gone[0]!;
      warnings.push(
        `${rowsSay(gone.length, "A row", "rows")} the file shows as cancelled ${gone.length === 1 ? "is an entry" : "are entries"} you typed (${e.type === "sell" ? "sale" : e.type} on ${formatDate(e.date)}). ${gone.length === 1 ? "It stays" : "They stay"}: delete ${gone.length === 1 ? "it" : "them"} in the holding if ${gone.length === 1 ? "it was" : "they were"} never carried out.`,
      );
    }
    // The same row stored as something else, by an import that read its action another way.
    const anyAction = (e: HoldingEvent): string => e.id.replace(`|${e.type}|`, "|");
    const others = new Map(kept.filter((k) => isImportedEvent(k) && !t.ids.has(k.id)).map((k) => [anyAction(k), k]));
    const readOtherwise = newEvents.flatMap((e) => {
      const was = others.get(anyAction(e));
      return was ? [{ was, e }] : [];
    });
    if (readOtherwise.length > 0) {
      const { was, e } = readOtherwise[0]!;
      const kind = (x: HoldingEvent): string => (x.type === "sell" ? "sale" : x.type);
      warnings.push(
        `${rowsSay(readOtherwise.length, "A row is", "rows are")} here already as something else: on ${formatDate(e.date)} an earlier import saved a ${kind(was)}, and this file says ${kind(e)}. Both are there after this import. If the earlier one was read wrong, delete it in the holding.`,
      );
    }
    // A sell that drives net units negative usually means missing prior buys.
    if (after.units !== null && after.units < -1e-9) {
      warnings.push("Imported sells exceed the units on record: some earlier buys may be missing.");
    }

    const links = alikeChoice === "same" ? pairs.map((p) => ({ eventId: p.stored.id, rowId: p.row.id })) : [];
    const removedEventIds = [...voided, ...replaced].map((e) => e.id);
    const dates = newEvents.map((e) => e.date).sort();
    planned.push({
      key: t.key,
      symbol: t.symbols[0] ?? holding.name,
      symbols: t.symbols,
      name: holding.name,
      currency: t.currency,
      currencyOptions: t.currencyOptions,
      currencyFromDefault: t.currencyFromDefault,
      assetClass: holding.assetClass,
      existingHoldingId: existing ? existing.id : null,
      draft: existing ? null : holding,
      newEvents,
      from: dates[0] ?? null,
      to: dates[dates.length - 1] ?? null,
      duplicates: t.left.filter((l) => l.why === "known" && !l.anyway).length,
      duplicateIds: t.left.filter((l) => l.why === "known" && !l.anyway).flatMap((l) => [...new Set([stored.get(l.id)!, l.id])]),
      left: t.left.map(({ row, id, why, anyway }) => ({ id, line: row.row ?? 0, entry: { ...rowToEvent(row, holdingId, id), note: undefined }, why, anyway })),
      links,
      // Written with the rest, or when the person was asked: not for a file that brings nothing.
      remember:
        existing && (t.asked || newEvents.length + removedEventIds.length + links.length > 0)
          ? t.symbols
              .map((s) => ((existing.accountId ?? "") === ctx.targetAccountId ? s.toUpperCase() : nameFrom(ctx.targetAccountId, s.toUpperCase())))
              .filter((s) => !hasName(s)(existing) && !hasName(nameFrom(ctx.targetAccountId, s))(existing))
          : [],
      alike,
      removedEventIds,
      voided,
      mine,
      open: [
        ...(alike && alike.choice === null ? (["alike"] as const) : []),
        ...(mine && mine.choice === null ? (["mine"] as const) : []),
        ...(t.currency === null ? (["currency"] as const) : []),
      ],
      before,
      after,
      warnings,
    });
  }

  return { holdings: planned, ambiguous, skippedRows, totals: totalsOf(planned) };
}
