// Small view-model helpers shared across screens: display FX, owner/account/
// category option lists, and per-holding event grouping.

import type { CurrencyCode, FxTable } from "../../../lib/money/currency";
import { CURRENCY_CHOICES, rebase } from "../../../lib/money/currency";
import { readNumber } from "../../../lib/util/number";
import type { BadgeTone } from "./components";
import type { PortfolioState } from "../state/store";
import { SHARED } from "../model/types";
import type {
  Account,
  AutopayTerms,
  DataQuality,
  Holding,
  HoldingEvent,
  InterestFrequency,
  Owner,
  RecurringTerms,
  Transaction,
} from "../model/types";
import { isAutopayTransaction } from "../domain/autopay";
import { sharedMembers } from "../domain/choice";
import { correctionContext, txnKind } from "../domain/corrections";
import { makeFxAt, ownDayRates } from "../domain/fx-history";
import type { KeptRate } from "../domain/known-rates";
import { accountBalancesByPerson, isAssetAccount, sumAccountBalances } from "../domain/networth";
import { formatDate, withoutResidue } from "../../../lib/util/format";
import { cashMovements, withAutoPayouts } from "../domain/cash-link";
import { currentHoldingValue, withFdAccrual } from "../domain/holdings";
import type { InterestCredit } from "../../../lib/money/interest";
import { isAmountOrder, type TxnSort } from "../domain/transactions";
import { openingToSave, type OpeningSide } from "../domain/owed";
import { isValueOrder, type HoldingSort } from "../domain/holding-filter";

/** Fields two beside each other, or one under the other where two have no room: a narrow phone, large text. */
export const TWO_UP = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,max(8.5rem,40%)),1fr))]";

/** When a yearly return is a dash although the cost and the value are known: the two limits of
 *  `yearlyReturn`, and a loss so steep that `xirr` finds no rate (worth 0, or 90% down in 45 days). */
export const NO_RETURN_NOTE = "The return is a dash with fewer than 30 days to count, above 1,000% a year, and after a total or very steep loss.";

/** What the yearly return of an investment says, wherever it is shown. */
export const XIRR_HELP =
  "XIRR is the return per year. It counts what you paid, what you got back and when, and the last value, up to today. " +
  "The older that value is, the less exact the return: add a new one from time to time. " +
  "Once everything is sold or settled, it goes up to the last payment. " +
  `${NO_RETURN_NOTE} Have you had the investment for longer? Then check the date of its first entry. ` +
  "It is a dash too when the cost or the value isn't known.";

export { makeFxAt, ownDayRates };

/** Badge styling + label for a holding's data-quality classification. */
export const QUALITY_TONE: Record<DataQuality, BadgeTone> = {
  complete: "green",
  "cost-estimate": "amber",
  "value-only": "slate",
  "needs-valuation": "red",
};
export const QUALITY_LABEL: Record<DataQuality, string> = {
  complete: "exact",
  "cost-estimate": "estimate",
  "value-only": "value-only",
  "needs-valuation": "needs value",
};

/** Relative maturity wording for an FD, from whole days until maturity:
 *  "Matured 3 days ago" / "Matures today" / "Matures tomorrow" / "Matures in 12 days". */
export function fdMaturityStatus(daysUntil: number): string {
  if (daysUntil < 0) {
    const ago = -daysUntil;
    return ago === 1 ? "Matured yesterday" : `Matured ${ago} days ago`;
  }
  if (daysUntil === 0) return "Matures today";
  if (daysUntil === 1) return "Matures tomorrow";
  return `Matures in ${daysUntil} days`;
}

/** Interest / statement crediting frequencies, in menu order. Shared by the
 *  savings-interest and FD forms (the FD form appends a "simple" option). */
export const INTEREST_FREQUENCY_OPTIONS: Array<{ value: InterestFrequency; label: string }> = [
  { value: "quarterly", label: "Quarterly" },
  { value: "monthly", label: "Monthly" },
  { value: "halfyearly", label: "Half-yearly" },
  { value: "annually", label: "Annually" },
];

/**
 * Maps the AccountForm's raw string state into the persisted Account fields. It
 * exists to make the three fiddly rules that are easy to break in a refactor pure
 * and unit-testable:
 *  - opening-balance parsing: blank/NaN/±Infinity → undefined (never reaches store), and on a
 *    card or loan the sign from the side the user picked (BUG-01);
 *  - drop a stray opening-DATE when there's neither a balance nor interest to anchor;
 *  - PRESERVE the auto-pay `since` anchor across edits (via `existingSince`) so
 *    tweaking the cycle doesn't silently re-backfill past statements.
 * Callers pass the already-evaluated section gates (they depend on live state, e.g.
 * a same-currency payer), so this stays a pure function of its inputs.
 */
export function composeAccountExtras(input: {
  type: Account["type"];
  openingBalance: string;
  /** Which way the amount goes. It counts on a card or loan only: any other type keeps the sign typed. */
  openingSide: OpeningSide;
  openingDate: string;
  interestEnabled: boolean;
  interestRate: string;
  interestFreq: InterestFrequency;
  autopayEnabled: boolean;
  fromAccountId: string;
  statementDay: string;
  dueDay: string;
  dueNextMonth: boolean;
  existingSince: string | undefined;
  today: string;
}): Pick<Account, "openingBalance" | "openingInFavour" | "openingBalanceDate" | "interest" | "autopay"> {
  const side = isAssetAccount({ type: input.type }) ? undefined : input.openingSide;
  const openingBalance = openingToSave(input.openingBalance, side);
  const openingInFavour = side === "favour" && (openingBalance ?? 0) > 0 ? true : undefined;

  const rate = readNumber(input.interestRate) ?? 0;
  const interest =
    input.interestEnabled && rate > 0
      ? { ratePct: rate, frequency: input.interestFreq }
      : undefined;

  const autopay: AutopayTerms | undefined = input.autopayEnabled
    ? {
        fromAccountId: input.fromAccountId,
        statementDay: Math.trunc(readNumber(input.statementDay) ?? NaN),
        dueDay: Math.trunc(readNumber(input.dueDay) ?? NaN),
        dueNextMonth: input.dueNextMonth,
        since: input.existingSince ?? input.today,
      }
    : undefined;

  const openingBalanceDate =
    input.openingDate && (openingBalance !== undefined || interest) ? input.openingDate : undefined;

  return { openingBalance, openingInFavour, openingBalanceDate, interest, autopay };
}

/** The currencies that count with an older rate, as the last answer had no usable one (BUG-147), and
 *  `refused`: what the service says, when that was seen since the app was opened. */
export interface ShownKeptRate extends KeptRate {
  code: CurrencyCode;
  refused?: number;
}
export const keptRates = ({ keptRates: kept = {}, refusedRates }: PortfolioState): ShownKeptRate[] =>
  Object.keys(kept).sort().map((code) => ({ code, ...kept[code], refused: refusedRates?.[code] }));

/** The day that the rate between two currencies is from: of the newest list, or an older one's. */
export const rateDay = (list: { date: string } | undefined, { keptFrom = {} }: FxTable, ...codes: CurrencyCode[]): { date: string } | undefined =>
  list && { date: codes.map((c) => keptFrom[c] ?? list.date).sort()[0] };

/** FX table re-expressed in the user's chosen display currency (falls back). */
export function displayFx(state: PortfolioState): { fx: FxTable; base: CurrencyCode } {
  const base = state.settings.displayCurrency;
  try {
    return { fx: rebase(state.fx, base), base };
  } catch {
    return { fx: state.fx, base: state.fx.base };
  }
}

export function ownerLabel(state: PortfolioState, owner: Owner): string {
  if (owner === SHARED) return "Shared";
  return state.people.find((p) => p.id === owner)?.name ?? "Unknown";
}

/** Who a transaction belongs to, naming the people when it is split between some of them
 *  ("Asha & Ravi", "Asha, Meera & Ravi"); otherwise as `ownerLabel`. */
export function txnOwnerLabel(state: PortfolioState, t: Pick<Transaction, "personId" | "sharedWith">): string {
  const members = sharedMembers(t);
  if (!members) return ownerLabel(state, t.personId);
  const names = members.map((id) => ownerLabel(state, id)).sort((a, b) => a.localeCompare(b));
  return names.length === 2 ? names.join(" & ") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/** Display label for an account. ALWAYS appends the owner (e.g. "IBKR · Alice") so two
 *  same-named accounts (each person's IBKR) are told apart EVERYWHERE they're shown —
 *  dropdowns, filters, cards, ledgers, breakdowns. `currency: true` also appends the
 *  currency, for dropdown option lists. */
export function accountLabel(
  state: PortfolioState,
  account: Account,
  // `vsOwner`: the owner already shown ALONGSIDE this label (e.g. a holding's or a
  // transaction's owner). When given, the account-owner suffix is added only if the
  // account's owner DIFFERS — so "Bob · IBKR" doesn't become "Bob · IBKR · Bob", but a
  // shared holding in Bob's IBKR still reads "Shared · IBKR · Bob" (disambiguated).
  opts?: { currency?: boolean; vsOwner?: Owner },
): string {
  const ccy = opts?.currency ? ` (${account.currency})` : "";
  const showOwner = opts?.vsOwner === undefined || opts.vsOwner !== account.personId;
  const owner = showOwner ? ` · ${ownerLabel(state, account.personId)}` : "";
  return `${account.name}${ccy}${owner}`;
}

/** An account's name for a sentence, with its owner when another account has the same name. */
export const accountNameIn = (state: PortfolioState) => (a: Account): string => (state.accounts.some((x) => x.id !== a.id && x.name === a.name) ? accountLabel(state, a) : a.name);

/** An entry for a sentence: "Shoes on Dec 15, 2026". */
export const entryNameIn = (t: Pick<Transaction, "note" | "date">): string => `${t.note || "An entry"} on ${formatDate(t.date)}`;

/** What to do about entries in another currency than their account, whose bare numbers the balance counts (BUG-154). First
 *  that a right balance stays as it is: the numbers can be the bank's, or a correction was made for them, and then an
 *  entry that is opened and saved makes the balance wrong. A correction's form would work its amount out in the other
 *  currency. `arrived`: transfers of which what arrived counts so, which is a field of its own in the form. */
export function toPutRight(state: Pick<PortfolioState, "accounts" | "holdingEvents">, entries: readonly Transaction[], arrived: readonly Transaction[] = []): string {
  const ctx = correctionContext(state.accounts, state.holdingEvents);
  const payments = entries.some(isAutopayTransaction);
  const corrections = entries.some((t) => txnKind(t, ctx) === "correction");
  const some = entries.some((t) => txnKind(t, ctx) !== "correction" && !isAutopayTransaction(t));
  // On two accounts one balance can be right and the other one not.
  const several = new Set([...entries.map((t) => t.accountId), ...arrived.map((t) => t.transferToAccountId)]).size > 1;
  const when = several ? "Where" : "If";
  const open = `open ${entries.length + arrived.length === 1 ? "the entry" : several ? "each one of that account" : "each one"}, `;
  return [
    `${when} the balance is what the bank shows, there is nothing to do. ${when} it isn't, ${
      some ? `${open}set its amount in the account's currency to what the bank shows, and save it` : arrived.length > 0 ? `${open}type what arrived under "Amount received", and save it` : "use Correct balance on the account"
    }.`,
    some && arrived.length > 0 && 'For what arrived on a transfer, type that under "Amount received".',
    corrections && "Leave a balance correction as it is.",
    payments && "A card's automatic payment can't be opened.",
    (corrections || payments) && (some || arrived.length > 0) && "If the balance still isn't what the bank shows then, use Correct balance on the account.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Look up an account by id and label it, or a fallback ("—") when missing. */
export function accountLabelById(
  state: PortfolioState,
  id: string | undefined,
  opts?: { currency?: boolean; vsOwner?: Owner },
): string {
  const account = id ? state.accounts.find((a) => a.id === id) : undefined;
  return account ? accountLabel(state, account, opts) : "—";
}

// Archived entities are hidden from the Add/Edit pickers (declutter) but a
// `keepId` is always kept visible so an edit form pointing at an archived entity
// still shows its current selection instead of going blank.
const live = (archived: boolean | undefined, id: string, keepId?: string): boolean =>
  !archived || id === keepId;

export function personOptions(
  state: PortfolioState,
  includeShared = true,
  keepId?: string,
  // History-VIEWING affordances (e.g. the ledger filter) pass true to keep archived
  // people selectable — you can still slice old data by them. Add/Edit pickers omit
  // it so archived people are decluttered out.
  includeArchived = false,
): Array<{ value: string; label: string }> {
  const opts = state.people
    .filter((p) => includeArchived || live(p.archived, p.id, keepId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ value: p.id, label: p.archived ? `${p.name} (archived)` : p.name }));
  return includeShared ? [{ value: SHARED, label: "Shared" }, ...opts] : opts;
}

export function accountOptions(
  state: PortfolioState,
  keepId?: string,
): Array<{ value: string; label: string }> {
  return state.accounts
    .filter((a) => live(a.archived, a.id, keepId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) }));
}

/** Can a holding sit in this account? (Not a card or a loan.) One rule for the holding form's
 *  picker, the Investments account filter and that filter's notion of "every account": the same
 *  accounts the total return counts as assets. */
export const canHoldHoldings = (a: Pick<Account, "type">): boolean => isAssetAccount(a);

/** How an account's balance is shown: the figure to print, whether it is below 0 (red), and what
 *  it is called after the figure: owed on a card or loan below 0, and in your favour above it, so a
 *  debt saved with the wrong sign can be seen (BUG-01); overdrawn on any other account below 0. One
 *  that prints as 0.00 is 0 in all three, so a card paid in full never reads as a debt. */
export function shownBalance(a: Pick<Account, "type">, balance: number): { amount: number; below: boolean; word: string } {
  const amount = withoutResidue(balance);
  const below = amount < 0;
  const word = isAssetAccount(a) ? (below ? " overdrawn" : "") : below ? " owed" : amount > 0 ? " in your favour" : "";
  return { amount, below, word };
}

/** A return card's sub-label, marked "approx." when `approximate` of the figures behind it used a
 *  later exchange rate for some past day (the note under the card says which). */
export const approxSub = (sub: string | undefined, approximate: number): string | undefined =>
  approximate > 0 ? (sub ? `${sub} · approx.` : "approx.") : sub;

/** Owner-select value for "split between some people" (never a person id). */
export const SPLIT = "__split__";

/** People as owner / holder choices, with SHARED spelled out as "Shared (everyone)" so it reads
 *  differently from a split between some people. */
export function peopleChoices(
  state: PortfolioState,
  keepId?: string,
  includeArchived = false,
): Array<{ value: string; label: string }> {
  return personOptions(state, true, keepId, includeArchived).map((o) =>
    o.value === SHARED ? { ...o, label: "Shared (everyone)" } : o,
  );
}

/** Accounts as FILTER choices: archived ones included (labelled) so rows still tagged with them
 *  stay pickable, sorted by name, with the bare name as the short summary label. */
export function accountFilterChoices(
  state: PortfolioState,
  accounts: readonly Account[] = state.accounts,
): Array<{ value: string; label: string; short: string }> {
  // Two accounts with one name (each person's "IBKR") need their owner even in the short form,
  // and the currency too when the owner is the same (Ravi's INR and USD "Savings").
  const count = (key: (a: Account) => string): Map<string, number> => {
    const m = new Map<string, number>();
    for (const a of accounts) m.set(key(a), (m.get(key(a)) ?? 0) + 1);
    return m;
  };
  const byName = count((a) => a.name);
  const byNameOwner = count((a) => `${a.name}\u0000${a.personId}`);
  const short = (a: Account): string => {
    if ((byName.get(a.name) ?? 0) < 2) return a.name;
    const owned = `${a.name} · ${ownerLabel(state, a.personId)}`;
    return (byNameOwner.get(`${a.name}\u0000${a.personId}`) ?? 0) > 1 ? `${owned} · ${a.currency}` : owned;
  };
  return [...accounts]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({
      value: a.id,
      label: `${accountLabel(state, a, { currency: true })}${a.archived ? " (archived)" : ""}`,
      short: short(a),
    }));
}

/** Accounts a holding can sit in — any ASSET account: brokerage, crypto, bank,
 *  FD, real estate, cash. People hold mutual funds / bonds / fixed deposits through
 *  a BANK (or the dedicated `fd` account), property in a real-estate account, etc.,
 *  so restricting to brokerages/crypto is too narrow. Only DEBT accounts (credit
 *  card, liability) are excluded, since an asset can't be custodied in a debt. */
export function holdingAccountOptions(
  state: PortfolioState,
  keepId?: string,
): Array<{ value: string; label: string }> {
  return state.accounts
    .filter((a) => canHoldHoldings(a) && live(a.archived, a.id, keepId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) }));
}

/** Top-level categories for the primary category dropdown. Categories are shared across
 *  income & expense (the transaction's own `type` distinguishes them), so no kind filter. */
export function categoryOptions(
  state: PortfolioState,
  keepId?: string,
): Array<{ value: string; label: string }> {
  return [
    { value: "", label: "Uncategorized" },
    ...state.categories
      .filter((c) => !c.parentId && live(c.archived, c.id, keepId))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({ value: c.id, label: c.name })),
  ];
}

/** Subcategories of a given parent (for the secondary dropdown). */
export function subcategoryOptions(
  state: PortfolioState,
  parentId: string,
  keepId?: string,
): Array<{ value: string; label: string }> {
  if (!parentId) return [{ value: "", label: "—" }];
  return [
    { value: "", label: "(none)" },
    ...state.categories
      .filter((c) => c.parentId === parentId && live(c.archived, c.id, keepId))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({ value: c.id, label: c.name })),
  ];
}

/** Is anything recorded in the currency of this account: an entry, a recurring payment, a holding kept in it,
 *  or one whose cash moves through it (BUG-135)? A linked holding in another currency moves nothing in it, so an
 *  account whose currency was changed by mistake can be changed back. */
export function currencyInUse(state: Pick<PortfolioState, "transactions" | "holdings" | "recurring">, { id, currency }: Pick<Account, "id" | "currency">): boolean {
  return (
    state.transactions.some((t) => t.accountId === id || t.transferToAccountId === id) ||
    state.recurring.some((r) => r.terms.some((t) => t.accountId === id)) ||
    state.holdings.some((h) => h.accountId === id || (h.cashAccountId === id && h.currency === currency))
  );
}

/** Count what references a person / account / category, as a human summary +
 *  total — used to decide if a hard delete is safe (total 0) and to explain why
 *  it isn't (so the UI can offer Archive instead). */
export function referenceSummary(
  state: PortfolioState,
  kind: "person" | "account" | "category",
  id: string,
): { total: number; summary: string } {
  const parts: string[] = [];
  let total = 0;
  const add = (n: number, one: string, many: string): void => {
    if (n > 0) {
      total += n;
      parts.push(`${n.toLocaleString()} ${n === 1 ? one : many}`);
    }
  };
  /** Recurring payments, by name: with each the person can do something about it. */
  const addRules = (uses: (t: RecurringTerms) => boolean): void => {
    const names = state.recurring.filter((r) => r.terms.some(uses)).map((r) => r.name);
    add(names.length, `recurring payment (${names.join(", ")})`, `recurring payments (${names.join(", ")})`);
  };
  if (kind === "person") {
    add(state.accounts.filter((a) => a.personId === id).length, "account", "accounts");
    add(state.holdings.filter((h) => h.personId === id).length, "holding", "holdings");
    add(state.transactions.filter((t) => t.personId === id).length, "transaction", "transactions");
    // Same rule as the store's delete guard: being in a split references the person too.
    add(
      state.transactions.filter((t) => t.personId !== id && (t.sharedWith?.includes(id) ?? false)).length,
      "shared transaction",
      "shared transactions",
    );
    addRules((t) => t.personId === id || (t.sharedWith?.includes(id) ?? false));
  } else if (kind === "account") {
    add(
      state.transactions.filter((t) => t.accountId === id || t.transferToAccountId === id).length,
      "transaction",
      "transactions",
    );
    add(state.holdings.filter((h) => h.accountId === id).length, "holding", "holdings");
    // Same rule as the store's delete guard: a holding whose cash moves through it uses it too.
    add(
      state.holdings.filter((h) => h.cashAccountId === id && h.accountId !== id).length,
      "holding whose cash is linked to it",
      "holdings whose cash is linked to it",
    );
    addRules((t) => t.accountId === id);
  } else {
    add(state.transactions.filter((t) => t.categoryId === id).length, "transaction", "transactions");
    add(state.categories.filter((c) => c.parentId === id).length, "subcategory", "subcategories");
    addRules((t) => t.categoryId === id);
  }
  return { total, summary: parts.join(", ") };
}

/** Display path for a stored (leaf) category id: "Parent › Sub" or "Name". */
export function categoryPath(state: PortfolioState, categoryId?: string): string {
  if (!categoryId) return "";
  const c = state.categories.find((x) => x.id === categoryId);
  if (!c) return "Unknown";
  if (!c.parentId) return c.name;
  const parent = state.categories.find((x) => x.id === c.parentId);
  return `${parent?.name ?? "?"} › ${c.name}`;
}

/** Group holding events by holdingId: the stored events, for editing and settling. */
export function eventsByHolding(state: PortfolioState): Map<string, HoldingEvent[]> {
  return groupByHolding(state.holdingEvents);
}

/** Group holding events by holdingId for the figures on `today`: the stored events and the sale
 *  of each automatic payout that applies then (`withAutoPayouts`), so a holding paid into its
 *  account at maturity reads as sold, as the account's balance has the money. */
export function eventsByHoldingOn(state: PortfolioState, today: string): Map<string, HoldingEvent[]> {
  return groupByHolding(withAutoPayouts(state.holdings, state.holdingEvents, state.accounts, today));
}

export function groupByHolding(events: readonly HoldingEvent[]): Map<string, HoldingEvent[]> {
  const map = new Map<string, HoldingEvent[]>();
  for (const e of events) {
    const list = map.get(e.holdingId) ?? [];
    list.push(e);
    map.set(e.holdingId, list);
  }
  return map;
}

export { CURRENCY_CHOICES };

/** Categorical colour palette for charts/legends. */
export const PALETTE = [
  "#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed",
  "#0891b2", "#db2777", "#65a30d", "#ea580c", "#475569",
];

/** The line under the ledger's order picker, or null when there is nothing to explain: an amount
 *  order ranks what was charged to each account, converted to `base` at today's rate, which is not
 *  what the row shows first when it was paid in another currency. `noRate` lists the currencies in
 *  `rows` with no rate to `base`; those rows have no size to rank by and come last. */
export function ledgerOrderNote(
  order: TxnSort,
  rows: readonly Transaction[],
  base: CurrencyCode,
  noRate: readonly string[],
): string | null {
  if (!isAmountOrder(order)) return null;
  const converted = rows.some((r) => r.currency !== base);
  const paidInOther = rows.some((r) => r.originalAmount !== undefined && r.originalCurrency !== undefined);
  if (!converted && !paidInOther) return null;
  const how = converted ? `, compared in ${base} at today's exchange rate` : "";
  const last = noRate.length > 0 ? ` ${noRate.join(", ")} ${noRate.length === 1 ? "has" : "have"} no rate, so those come last.` : "";
  return `Ranked by the amount charged to each account${how}.${last}`;
}

/** The amber line on the Investments tab when `count` holdings have a value in a currency with no
 *  exchange rate. Under a value order they go to the end of the list, together with the holdings
 *  that show no value (all of them by name). */
export function missingRateNote(count: number, order: HoldingSort): string {
  const one = count === 1;
  const it = one ? "it" : "them";
  const excluded = `${count} holding${one ? "" : "s"} excluded from totals: no exchange rate for ${one ? "its" : "their"} currency. Add one under Settings to include ${it}.`;
  return isValueOrder(order) ? `${excluded} Sorting by value puts ${it} at the end, with any holding that shows no value.` : excluded;
}

/** The one transaction scan (+ interest pass) the net-worth sections, the returns, the past-rate
 *  planner, the Accounts list and an account's ledger share. Derives the totals by summing the
 *  per-person breakdown rather than scanning twice, and credits a cross-currency transfer at its
 *  own date's rate (`fxAt`) instead of drifting with today's. */
export function scanBalances(state: PortfolioState, today: string) {
  const { fx, base } = displayFx(state);
  const fxAt = makeFxAt(state.fxRates, base, fx);
  // Money linked holdings moved in and out of their accounts (cash-link): in the balances, net
  // worth and Total return alike.
  const movements = cashMovements(state.holdings, state.holdingEvents, state.accounts, today);
  const interestByAccount = new Map<string, number>();
  // Each interest-earning account's estimate per crediting period, for the reports and the ledger.
  const credits = new Map<string, InterestCredit[]>();
  const balancesByPerson = accountBalancesByPerson(state.accounts, state.transactions, fxAt, today, movements, interestByAccount, credits);
  return {
    fx,
    base,
    fxAt,
    movements,
    interestByAccount,
    credits,
    balancesByPerson,
    balances: sumAccountBalances(balancesByPerson),
    // With each automatic payout's sale (the money `movements` puts in the account).
    byHolding: eventsByHoldingOn(state, today),
  };
}

/** Each holding's value today in its own currency (a fixed deposit grown to today), or null when
 *  it has none. `byHolding` holds the events for the figures on `today` (`eventsByHoldingOn`), so
 *  a holding paid out at maturity has none. */
export function holdingValuesToday(
  holdings: readonly Holding[],
  byHolding: ReadonlyMap<string, HoldingEvent[]>,
  today: string,
): Map<string, number | null> {
  return new Map(holdings.map((h) => [h.id, currentHoldingValue(withFdAccrual(h, byHolding.get(h.id) ?? [], today))]));
}

/** "1 row", "20,000 rows". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
