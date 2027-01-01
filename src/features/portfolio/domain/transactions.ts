// Pure transaction queries & rollups for the ledger and dashboard. Filtering is
// in-memory (the store keeps the working set loaded); the repo's cursor
// pagination remains available for very large sets.

import type { CurrencyCode, FxTable } from "../../../lib/money/currency";
import { tryConvert } from "../../../lib/money/currency";
import { monthKey } from "../../../lib/util/format";
import { missingLast, rankable } from "../../../lib/util/sort";
import type { Account, Category, Transaction, TxnType } from "../model/types";
import { SHARED } from "../model/types";
import { effectiveChoice, NO_ACCOUNT, NO_CATEGORY, paidCurrency, picker, sharedMembers, type Choice } from "./choice";

/** In the recurring filter: any rule, also one that comes later. An entry whose rule is gone has it too. */
export const RECURRING = "__recurring__";
/** In the recurring filter: an entry of no rule. */
export const NOT_RECURRING = "__none__";

export interface TxnFilter {
  /** Expense / income / transfer / correction, as `compileTxnFilter`'s `kindOf` says (an old
   *  balance correction is a "correction" there, B28). */
  types?: Choice;
  /** Whose transaction it is: a person id or SHARED (shared by everyone). A transaction SPLIT
   *  between some people (`sharedWith`) is matched through its members, and counts only the
   *  picked members' equal shares; see `txnShare`. */
  owners?: Choice;
  /** Whose NAME the account is in (`Account.personId`), which can differ from the owner. A
   *  transfer matches if EITHER of its accounts is held by a picked person, since the money
   *  moved through that person's account. Needs `accounts`. */
  holders?: Choice;
  /** Account ids; a transfer matches on either end. */
  accounts?: Choice;
  /** Category ids, with NO_CATEGORY for a transaction that has none. */
  categories?: Choice;
  /** The currency PAID in: the merchant's when it differs from the account's. */
  currencies?: Choice;
  /** Recurring rules by id, with RECURRING for any of them and NOT_RECURRING for an entry of none. */
  recurring?: Choice;
  /** Only these entries, by id: what a line on the screen is about. */
  ids?: readonly string[];
  /** Inclusive ISO date bounds. */
  from?: string;
  to?: string;
  /** Month-of-year "01".."12" — keeps only txns in that calendar month. Composes with
   *  from/to (e.g. year bounds + month = that month of that year; no bounds + month =
   *  that month across all years). */
  month?: string;
  /** Case-insensitive substring match on the note. */
  text?: string;
}

/** The share of `t` the filter's owner pick accounts for: 1 with no owner filter or a single
 *  picked owner, the picked fraction of an equal split (two of four members picked → 0.5), and
 *  0 when nothing about it is picked. Totals multiply by it, so per-person views add up. */
export type ShareOf = (t: Transaction) => number;

function ownerShare(owners: Choice | undefined): ShareOf {
  if (!owners) return () => 1;
  const isPicked = picker(owners);
  return (t) => {
    const members = sharedMembers(t);
    if (!members) return isPicked(t.personId) ? 1 : 0;
    let n = 0;
    for (const m of members) if (isPicked(m)) n++;
    return n / members.length;
  };
}

/** Whether a transaction touches an account `ok` accepts: its own account, or a transfer's
 *  receiving one. The account filter and one account's ledger both go by it. */
export function touchesAccount(t: Pick<Transaction, "type" | "accountId" | "transferToAccountId">, ok: (accountId: string) => boolean): boolean {
  return ok(t.accountId) || (t.type === "transfer" && t.transferToAccountId !== undefined && ok(t.transferToAccountId));
}

/** Whether the filter has a period at all: any of the fields `inPeriod` goes by. */
export const hasPeriod = (f: Pick<TxnFilter, "from" | "to" | "month">): boolean => !!(f.from || f.to || f.month);

/** Whether `date` is in the filter's period: its inclusive bounds and its month of the year. */
export const inPeriod = (f: Pick<TxnFilter, "from" | "to" | "month">, date: string): boolean =>
  !(f.from && date < f.from) && !(f.to && date > f.to) && !(f.month && date.slice(5, 7) !== f.month);

/** The filter as one predicate plus the share function, built ONCE per pass: every pick turns
 *  into a Set lookup and the account→holder map is built a single time, so a pass over the
 *  whole ledger stays O(transactions) whatever is ticked. `kindOf` is what the type pick is
 *  matched against: the ledger passes `txnKind`, so a correction still in the old form is a
 *  correction there too (B28). `ruleOf` says which rule an entry belongs to (RECURRING for one that
 *  is gone). */
export function compileTxnFilter(
  f: TxnFilter,
  accounts: readonly Pick<Account, "id" | "personId">[] = [],
  kindOf: (t: Transaction) => TxnType = (t) => t.type,
  ruleOf: (t: Transaction) => string | undefined = () => undefined,
): { matches: (t: Transaction) => boolean; share: ShareOf } {
  const text = f.text?.trim().toLowerCase();
  const type = f.types ? picker(f.types) : null;
  const account = f.accounts ? picker(f.accounts) : null;
  const category = f.categories ? picker(f.categories) : null;
  const currency = f.currencies ? picker(f.currencies) : null;
  const holder = f.holders ? picker(f.holders) : null;
  const recurring = f.recurring ? picker(f.recurring) : null;
  const ids = f.ids ? new Set(f.ids) : null;
  const holderOf = holder ? new Map(accounts.map((a) => [a.id, a.personId])) : null;
  const share = ownerShare(f.owners);
  // An account that's gone has no holder: it is "No account", as on the Investments tab, so an
  // "all except" pick keeps it and an "only" pick doesn't.
  const held = (id: string): boolean => holder!(holderOf!.get(id) ?? NO_ACCOUNT);
  const matches = (t: Transaction): boolean => {
    if (ids && !ids.has(t.id)) return false;
    if (recurring && !recurring(ruleOf(t) ?? NOT_RECURRING)) return false;
    if (type && !type(kindOf(t))) return false;
    if (!inPeriod(f, t.date)) return false;
    if (category && !category(t.categoryId ?? NO_CATEGORY)) return false;
    if (currency && !currency(paidCurrency(t))) return false;
    if (account && !touchesAccount(t, account)) return false;
    if (holder && !touchesAccount(t, held)) return false;
    if (f.owners && share(t) === 0) return false;
    if (text && !(t.note ?? "").toLowerCase().includes(text)) return false;
    return true;
  };
  return { matches, share };
}

export function filterTransactions(
  txns: Transaction[],
  f: TxnFilter,
  accounts: readonly Pick<Account, "id" | "personId">[] = [],
): Transaction[] {
  const { matches } = compileTxnFilter(f, accounts);
  return txns.filter(matches);
}

/** Year-select value in the ledger toolbar meaning "custom From/To range" (never a real year). */
export const LEDGER_CUSTOM = "custom";

/** What the ledger toolbar has selected, before it is checked against the current data. */
export interface LedgerSelection {
  /** Types, text, owners, holders, accounts, categories and currencies as picked. */
  filter: TxnFilter;
  /** "" = all years, "YYYY", or LEDGER_CUSTOM. */
  year: string;
  /** "01".."12" or "". Ignored for a custom range. */
  month: string;
  /** Inclusive ISO bounds for a custom range; "" = open on that side. */
  rangeFrom: string;
  rangeTo: string;
}

/** The values each pick is checked against: what exists NOW. */
export interface LedgerContext {
  /** Paid currencies present in the ledger; the currency filter hides when there is only one. */
  currencies: readonly string[];
  /** Person ids. SHARED is always a valid owner and holder on top of these. */
  people: readonly string[];
  /** Account ids. The account and holder filters only exist when there are accounts. */
  accounts: readonly string[];
  /** Category ids. NO_CATEGORY is always valid on top of these. */
  categories: readonly string[];
  /** Whether the ledger has a balance correction (B28). With no type picked they are then left
   *  out, except in one account's own view, where its running balance needs them. Missing: none. */
  hasCorrections?: boolean;
  /** Ids of the recurring rules. Their filter only exists when there are some. Missing: none. */
  recurring?: readonly string[];
}

const TXN_TYPES: readonly TxnType[] = ["expense", "income", "transfer", "correction"];

/** The type pick with none made, when the ledger has corrections and shows more than one account. */
export const WITHOUT_CORRECTIONS: Choice = { except: true, values: ["correction"] };

/** The pick of rules as it was made in a window that lists `rules` under "Any recurring", tidied: any is
 *  any, also a rule that comes later, once each one is ticked, and no longer once one isn't. The other way
 *  round for a pick of what to leave out. The only rule there is, picked by its name, stays that one. */
export function recurringPick(c: Choice, rules: readonly string[]): Choice {
  const picked = c.values.filter((v) => v !== RECURRING);
  const all = rules.length > 0 && rules.every((r) => picked.includes(r)) && (rules.length > 1 || c.values.includes(RECURRING));
  return { except: c.except, values: all ? [...picked, RECURRING] : picked };
}

/** The filter the ledger actually applies, rows AND totals alike.
 *
 *  Every pick is reduced to what it means against the values that exist now (`effectiveChoice`),
 *  and dropped when its control is hidden, so the list and the Income/Expense/Net figures can
 *  never stay SILENTLY scoped to something the toolbar no longer shows: a currency pick once only
 *  one currency remains, a deleted person (an ARCHIVED one still resolves and stays pickable),
 *  account or holder picks when there are no accounts. The period becomes inclusive bounds; a
 *  custom range ignores the month. */
export function ledgerFilter(sel: LedgerSelection, ctx: LedgerContext): TxnFilter {
  const raw = sel.filter;
  const owners = [SHARED, ...ctx.people];
  const hasAccounts = ctx.accounts.length > 0;
  const accounts = hasAccounts ? effectiveChoice(raw.accounts, ctx.accounts) : undefined;
  // One account on its own (`ledgerAccount`'s rule) lists its corrections, so the entries add up
  // to its balance.
  const oneAccount = accounts ? !accounts.except && accounts.values.length === 1 : ctx.accounts.length === 1;
  const f: TxnFilter = {
    text: raw.text,
    types: effectiveChoice(raw.types ?? (ctx.hasCorrections && !oneAccount ? WITHOUT_CORRECTIONS : undefined), TXN_TYPES),
    owners: effectiveChoice(raw.owners, owners),
    holders: hasAccounts ? effectiveChoice(raw.holders, owners) : undefined,
    accounts,
    categories: effectiveChoice(raw.categories, [NO_CATEGORY, ...ctx.categories]),
    currencies: ctx.currencies.length > 1 ? effectiveChoice(raw.currencies, ctx.currencies) : undefined,
    recurring: effectiveRecurring(raw.recurring, ctx.recurring ?? []),
    ids: raw.ids,
  };
  if (sel.year === LEDGER_CUSTOM) return { ...f, from: sel.rangeFrom || undefined, to: sel.rangeTo || undefined };
  if (sel.year) {
    f.from = `${sel.year}-01-01`;
    f.to = `${sel.year}-12-31`;
  }
  return sel.month ? { ...f, month: sel.month } : f;
}

/** "Any recurring" as each rule there is now, and one that is gone. */
function effectiveRecurring(c: Choice | undefined, rules: readonly string[]): Choice | undefined {
  if (!c || rules.length === 0) return undefined;
  return effectiveChoice(c.values.includes(RECURRING) ? { ...c, values: [...c.values, ...rules] } : c, [RECURRING, NOT_RECURRING, ...rules]);
}

/** How many of the ledger's SECONDARY filters (the ones behind its Filters button) a filter from
 *  `ledgerFilter` applies. Counted from the effective filter, so a dropped pick can't leave a
 *  phantom count with nothing visible to clear. Types and the period live in the main row. */
export function secondaryFilterCount(f: TxnFilter): number {
  return [f.categories, f.owners, f.holders, f.accounts, f.currencies, f.recurring].filter((v) => v !== undefined).length;
}

/** The orders the ledger can be listed in. */
export type TxnSort = "newest" | "oldest" | "largest" | "smallest";

/** Whether an order ranks by amount, and so compares amounts in the display currency. */
export const isAmountOrder = (order: TxnSort): boolean => order === "largest" || order === "smallest";

/** What the ledger orders by: an entry, or a row an account's ledger lists beside them. */
type Sortable = Pick<Transaction, "id" | "date" | "amount" | "currency">;

/** Newest first by date. Equal dates go by id, so every render and every device agree. */
function newestFirst(a: Sortable, b: Sortable): number {
  return a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** The ledger in the order picked; "oldest" is exactly "newest" reversed.
 *
 *  The amount orders rank what hit the account (`amount`, in the account's currency) after
 *  converting it to `base` at the rates in `fx`, so 100 EUR ranks above 100 INR. Only the size
 *  counts: a 500 refund and a 500 purchase rank together (the type filter separates them). Equal
 *  sizes stay newest first. A transaction with no rate to `base` has no size to rank by, so it goes
 *  after all the others in both amount orders, newest first among themselves. */
export function sortTransactions<T extends Sortable>(
  txns: readonly T[],
  order: TxnSort,
  base: CurrencyCode,
  fx: FxTable,
): T[] {
  if (order === "newest") return [...txns].sort(newestFirst);
  if (order === "oldest") return [...txns].sort((a, b) => newestFirst(b, a));
  // Each size is worked out once, not once per comparison.
  const sized = txns.map((t) => {
    const v = rankable(tryConvert({ amount: t.amount, currency: t.currency }, base, fx));
    return { t, size: v === null ? null : Math.abs(v) };
  });
  const dir = order === "largest" ? -1 : 1;
  sized.sort((a, b) => missingLast(a.size, b.size, dir) || newestFirst(a.t, b.t));
  return sized.map((s) => s.t);
}

/** The ledger for one filter: `shown` in the order picked, and `counted`, the same rows newest
 *  first, for the totals. Adding up decimals gives slightly different results in different orders,
 *  so totals added in the order shown could move by a rounding step (US$1,667 against US$1,668)
 *  when only the order changes. Added up newest first, as they always were, they can't.
 *  `byDate` is the whole ledger newest first and `ordered` the whole ledger in the order picked. */
export function ledgerView(
  byDate: readonly Transaction[],
  ordered: readonly Transaction[],
  matches: (t: Transaction) => boolean,
): { shown: Transaction[]; counted: Transaction[] } {
  const counted = byDate.filter(matches);
  return { counted, shown: ordered === byDate ? counted : ordered.filter(matches) };
}

/** Told of the currency of an amount that a total counts as 0, as its day has no exchange rate: the screen
 *  says so. */
export type OnUnrated = (currency: CurrencyCode) => void;

/** What an entry counts for in `base`, at the rate of its own day: refreshing rates today must not
 *  retroactively re-price last January. The one rule for every total below (B07), so that the same
 *  entries add up to the same figure in each. */
function inBase(t: Transaction, base: CurrencyCode, fxAt: (date: string) => FxTable, unrated?: OnUnrated): number {
  const v = tryConvert({ amount: t.amount, currency: t.currency }, base, fxAt(t.date));
  if (v === null && t.amount !== 0) unrated?.(t.currency);
  return v ?? 0;
}

export interface MonthlyPoint {
  month: string; // YYYY-MM
  income: number;
  expense: number;
  /** The currencies of amounts that this month leaves out, as their day has no exchange rate. */
  unrated?: CurrencyCode[];
}

/** `point` leaves out an amount in this currency. */
export function leavesOut(point: MonthlyPoint, currency: CurrencyCode): void {
  if (!point.unrated?.includes(currency)) point.unrated = [...(point.unrated ?? []), currency];
}

/** Income & expense totals per month, in `base`, ascending by month. `fxAt` gives the rates of a
 *  day (`ownDayRates`). */
export function monthlyTotals(
  txns: Transaction[],
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
): MonthlyPoint[] {
  const map = new Map<string, MonthlyPoint>();
  for (const t of txns) {
    if (t.type === "transfer" || t.type === "correction") continue;
    if (t.excludeFromReports) continue; // internal asset move (e.g. FD settlement) — not earnings/spend
    const m = monthKey(t.date);
    const point = map.get(m) ?? { month: m, income: 0, expense: 0 };
    const v = inBase(t, base, fxAt, (c) => leavesOut(point, c));
    if (t.type === "income") point.income += v;
    else point.expense += v;
    map.set(m, point);
  }
  return [...map.values()].sort((a, b) => (a.month < b.month ? -1 : 1));
}

export interface CategoryTotal {
  categoryId: string;
  name: string;
  total: number;
}

/** Spend (or income) grouped by category, in `base`, largest first. `fxAt` as in
 *  `monthlyTotals`. */
export function categoryTotals(
  txns: Transaction[],
  categories: Category[],
  type: "expense" | "income",
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
  unrated?: OnUnrated,
): CategoryTotal[] {
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const map = new Map<string, number>();
  for (const t of txns) {
    if (t.type !== type) continue;
    if (t.excludeFromReports) continue; // internal asset move (e.g. FD settlement) — not earnings/spend
    const key = t.categoryId ?? "uncategorized";
    map.set(key, (map.get(key) ?? 0) + inBase(t, base, fxAt, unrated));
  }
  return [...map.entries()]
    .map(([categoryId, total]) => ({
      categoryId,
      name: categoryId === "uncategorized" ? "Uncategorized" : (names.get(categoryId) ?? "Unknown"),
      total,
    }))
    .sort((a, b) => b.total - a.total);
}

export interface FlowSummary {
  income: number;
  expense: number;
  net: number;
}

/** `share` scales each transaction (an owner filter's equal split, see `ShareOf`); omit it to
 *  count every transaction in full. `fxAt` as in `monthlyTotals`. */
export function flowSummary(
  txns: Transaction[],
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
  share?: ShareOf,
  unrated?: OnUnrated,
): FlowSummary {
  let income = 0;
  let expense = 0;
  for (const t of txns) {
    if (t.excludeFromReports) continue; // internal asset move (e.g. FD settlement) — not earnings/spend
    if (t.type !== "income" && t.type !== "expense") continue;
    const v = inBase(t, base, fxAt, unrated) * (share ? share(t) : 1);
    if (t.type === "income") income += v;
    else expense += v;
  }
  return { income, expense, net: income - expense };
}
