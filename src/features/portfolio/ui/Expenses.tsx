// Expenses/income ledger: filters, client-paginated list, and an add/edit form.

import { useDeferredValue, useMemo, useState } from "react";
import type { BadgeTone } from "./components";
import { formatDate, formatMoney, formatMoneyExact, todayIso, withoutResidue } from "../../../lib/util/format";
import { roundCents, tryConvert, type FxTable } from "../../../lib/money/currency";
import { readNumber } from "../../../lib/util/number";
import { newId } from "../../../lib/util/id";
import { accountExtraRows, extraRowsShown, ledgerAccount, ledgerFacts, listNarrowedBy, transferDirection, yearChoices, type AccountExtraRow } from "../domain/account-view";
import { InfoTip } from "../../../components/retirement/ui";
import {
  compileTxnFilter,
  flowSummary,
  inPeriod,
  ledgerView,
  LEDGER_CUSTOM as CUSTOM,
  ledgerFilter,
  NOT_RECURRING,
  RECURRING,
  recurringPick,
  secondaryFilterCount,
  sortTransactions,
  type TxnFilter,
  type TxnSort,
} from "../domain/transactions";
import { NO_CATEGORY, paidCurrency, sharedMembers } from "../domain/choice";
import { formatRate, fxEntry, movedAmount, postedAmounts, transferEntry, type TransferEntry } from "../domain/fx-entry";
import { isAutopayTransaction } from "../domain/autopay";
import { correctionContext, txnKind } from "../domain/corrections";
import { newestOnOrBefore, snapshotDates, sortedByDate } from "../domain/fx-history";
import { isRenewal } from "../domain/fd-settle";
import { firstOwnAccount, isRecordOnly } from "../domain/lent";
import { usePortfolio } from "../state/context";
import type { Category, Holding, HoldingEvent, HoldingEventType, RecurringRule, Transaction, TxnType } from "../model/types";
import { SHARED } from "../model/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  FiltersButton,
  FiltersPanel,
  FormButtons,
  Modal,
  MultiSelect,
  type MultiOption,
  LeftOutNote,
  NumberInput,
  OWN_DAY_HELP,
  SaveError,
  Select,
  TextInput,
} from "./components";
import { DeleteHoldingQuestion } from "./DeleteHoldingQuestion";
import { ImportTransactions } from "./ImportTransactions";
import {
  accountLabel,
  accountLabelById,
  accountOptions,
  categoryOptions,
  categoryPath,
  accountFilterChoices,
  CURRENCY_CHOICES,
  displayFx,
  rateDay,
  ledgerOrderNote,
  makeFxAt,
  ownDayRates,
  peopleChoices,
  scanBalances,
  shownBalance,
  SPLIT,
  subcategoryOptions,
  txnOwnerLabel,
} from "./helpers";
import { deletingText, everyText, savedText } from "./recurring-form";
import { isLeftOut, RECURRING_FILTER_KEY, ruleNames, ruleOf, type RuleFilter } from "./recurring-view";
import { RECURRING_HELP } from "./recurring-help";
import { RecurringForm } from "./RecurringForm";
import { keptValue, useKeptState } from "./screen-memory";
import { SplitBetween } from "./SplitBetween";
import { useSaving } from "./use-saving";
import { useTooSoon } from "./use-too-soon";

const PAGE = 25;
const TYPE_OPTIONS: MultiOption[] = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
  { value: "transfer", label: "Transfer" },
];
// The Type filter also offers balance corrections (B28), which Correct balance records, not
// this form.
const FILTER_TYPE_OPTIONS: MultiOption[] = [...TYPE_OPTIONS, { value: "correction", label: "Balance corrections" }];
const TYPE_TONE: Record<TxnType, BadgeTone> = { income: "green", expense: "red", transfer: "blue", correction: "slate" };
const TYPE_LABEL: Record<TxnType, string> = { income: "income", expense: "expense", transfer: "transfer", correction: "balance correction" };
// A Record, so a new order can't be added without a label.
const SORT_LABELS: Record<TxnSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  largest: "Largest amount first",
  smallest: "Smallest amount first",
};
const SORT_OPTIONS = Object.entries(SORT_LABELS).map(([value, label]) => ({ value, label }));
const MONTH_OPTIONS: { value: string; label: string }[] = [
  ["01", "January"], ["02", "February"], ["03", "March"], ["04", "April"],
  ["05", "May"], ["06", "June"], ["07", "July"], ["08", "August"],
  ["09", "September"], ["10", "October"], ["11", "November"], ["12", "December"],
].map(([value, label]) => ({ value, label }));

/** `onSaid`: what was done, to be said over the list. */
export function Expenses({ startImport = false, onSaid }: { startImport?: boolean; onSaid: (text: string) => void }) {
  const { state, store } = usePortfolio();
  const [filter, setFilter] = useKeptState<TxnFilter>("expenses.filter", {});
  // Default to the current year; "" = all years; CUSTOM = the From/To range below.
  const [year, setYear] = useKeptState<string>("expenses.year", () => todayIso().slice(0, 4));
  // Month-of-year "01".."12"; "" = all months (the default). Ignored for a custom range.
  const [month, setMonth] = useKeptState<string>("expenses.month", "");
  // Inclusive ISO bounds for a custom range; "" = open on that side.
  const [rangeFrom, setRangeFrom] = useKeptState("expenses.rangeFrom", "");
  const [rangeTo, setRangeTo] = useKeptState("expenses.rangeTo", "");
  const [showFilters, setShowFilters] = useKeptState("expenses.showFilters", false);
  const [sortOrder, setSortOrder] = useKeptState<TxnSort>("expenses.sortOrder", "newest");
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(startImport);
  // "Make it recurring": the entry that it starts from.
  const [repeating, setRepeating] = useState<Transaction | null>(null);

  // Currencies PAID in across the ledger (the merchant's when it differs from the account's).
  const currencies = useMemo(
    () => [...new Set(state.transactions.map(paidCurrency))].sort(),
    [state.transactions],
  );

  // The display currency and today's rates: the totals are in it, and the amount orders compare in it.
  // displayFx reads only the rates table and the display currency.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rates = useMemo(() => displayFx(state), [state.fx, state.settings.displayCurrency]);
  // Sorted ONCE per data or order change; filtering keeps the order, so a filter change is an
  // O(n) pass rather than a fresh sort of the result. Newest first is kept whatever the order
  // picked: the totals are added up in it (see ledgerView).
  const byDate = useMemo(
    () => sortTransactions(state.transactions, "newest", rates.base, rates.fx),
    [state.transactions, rates],
  );
  const sorted = useMemo(
    () => (sortOrder === "newest" ? byDate : sortTransactions(state.transactions, sortOrder, rates.base, rates.fx)),
    [byDate, state.transactions, sortOrder, rates],
  );
  const accountsById = useMemo(() => new Map(state.accounts.map((a) => [a.id, a])), [state.accounts]);

  // Picker options. Archived people, accounts and categories stay listed (labelled) so old
  // transactions tagged with them remain filterable.
  const peopleOptions = useMemo<MultiOption[]>(() => peopleChoices(state, undefined, true), [state]);
  const accountFilterOptions = useMemo<MultiOption[]>(() => accountFilterChoices(state), [state]);
  // Categories as a two-level tree: ticking a category ticks its subcategories with it. A
  // subcategory whose parent is gone is listed on its own. "No category" keeps "all except
  // Rent" from quietly dropping uncategorised transactions and transfers.
  const categoryFilterOptions = useMemo<MultiOption[]>(() => {
    const name = (c: Category): string => (c.archived ? `${c.name} (archived)` : c.name);
    const byName = (a: Category, b: Category): number => a.name.localeCompare(b.name);
    const ids = new Set(state.categories.map((c) => c.id));
    const tops = state.categories.filter((c) => !c.parentId || !ids.has(c.parentId)).sort(byName);
    return [
      ...tops.map((c) => ({
        value: c.id,
        label: name(c),
        children: state.categories
          .filter((k) => k.parentId === c.id)
          .sort(byName)
          .map((k) => ({ value: k.id, label: name(k) })),
      })),
      { value: NO_CATEGORY, label: "No category" },
    ];
  }, [state.categories]);
  const currencyOptions = useMemo<MultiOption[]>(() => currencies.map((c) => ({ value: c, label: c })), [currencies]);
  const ruleIds = useMemo(() => state.recurring.map((r) => r.id), [state.recurring]);
  const names = useMemo(() => ruleNames(state, state.recurring, todayIso()), [state]);
  const recurringOptions = useMemo<MultiOption[]>(
    () => [
      { value: RECURRING, label: "Any recurring", bare: true, children: [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)) },
      { value: NOT_RECURRING, label: "Not recurring" },
    ],
    [names],
  );
  const recurringOf = useMemo(() => ruleOf(state.recurring), [state.recurring]);

  // What each entry is in the Type filter and its badge: a balance correction still in the old
  // form is a correction too (B28).
  const kindOf = useMemo(() => {
    const ctx = correctionContext(state.accounts, state.holdingEvents);
    return (t: Transaction) => txnKind(t, ctx);
  }, [state.accounts, state.holdingEvents]);
  const hasCorrections = useMemo(() => state.transactions.some((t) => kindOf(t) === "correction"), [state.transactions, kindOf]);
  // The filter actually applied (rows and totals): each pick reduced to what it means against
  // the data that exists now, hidden controls dropped, the period turned into date bounds.
  const effFilter = useMemo<TxnFilter>(
    () =>
      ledgerFilter(
        { filter, year, month, rangeFrom, rangeTo },
        {
          currencies,
          people: state.people.map((p) => p.id),
          accounts: state.accounts.map((a) => a.id),
          categories: state.categories.map((c) => c.id),
          hasCorrections,
          recurring: ruleIds,
        },
      ),
    [filter, year, month, rangeFrom, rangeTo, currencies, state.people, state.accounts, state.categories, hasCorrections, ruleIds],
  );
  // Ticking boxes in a filter sheet must stay instant even on a long ledger on a slow phone:
  // the list and totals follow the filter at lower priority and catch up as soon as React is idle.
  const appliedFilter = useDeferredValue(effFilter);
  const compiled = useMemo(() => compileTxnFilter(appliedFilter, state.accounts, kindOf, recurringOf), [appliedFilter, state.accounts, kindOf, recurringOf]);
  // `rows` is the list as shown; `counted` is the same rows newest first, for the totals.
  const { shown: rows, counted } = useMemo(() => ledgerView(byDate, sorted, compiled.matches), [byDate, sorted, compiled]);
  // An owner filter counts each split transaction by the picked members' equal shares.
  const share = appliedFilter.owners ? compiled.share : undefined;
  // Explain share-based totals only when a split row is actually being counted in part.
  const anySplitShare = useMemo(() => !!share && counted.some((r) => share(r) < 1), [counted, share]);
  // A From after To matches nothing; say so instead of showing an unexplained empty list.
  const rangeInverted = year === CUSTOM && !!rangeFrom && !!rangeTo && rangeFrom > rangeTo;
  // Secondary filters live behind the Filters button; count the EFFECTIVE ones, so a value that
  // no longer resolves can't leave a phantom count with nothing to clear.
  const secondaryCount = secondaryFilterCount(effFilter);

  // One account on its own (picked, or the only one): its balance today, and the money its linked
  // investments and its interest estimate moved, which aren't entries. Those rows are listed among
  // the entries in the order picked, unless a filter they can't match is set; they never count in
  // the totals. One balance scan, only in this view.
  const soleId = ledgerAccount(appliedFilter, state.accounts.map((a) => a.id));
  const sole = soleId ? accountsById.get(soleId) : undefined;
  const accountView = useMemo(() => {
    if (!sole) return null;
    const today = todayIso();
    const scan = scanBalances(state, today);
    const types = new Map(state.holdingEvents.map((e) => [e.id, e.type]));
    const extra = accountExtraRows(sole, scan.movements, scan.credits.get(sole.id), (id) => types.get(id));
    return {
      shown: shownBalance(sole, scan.balances.get(sole.id) ?? 0),
      interest: withoutResidue(scan.interestByAccount.get(sole.id) ?? 0),
      extra,
      // Transfers the balance leaves out (marked in the list), and what it counts from after today.
      ...ledgerFacts(sole, state.transactions, extra, state.accounts, scan.fxAt, today),
    };
  }, [sole, state]);
  // The years with something to list: entries, and one account's investment and interest rows.
  const years = useMemo(
    () => yearChoices([state.transactions, accountView?.extra ?? NO_EXTRA], [todayIso().slice(0, 4), year]),
    [state.transactions, accountView, year],
  );
  const extraShown = accountView !== null && extraRowsShown(appliedFilter);
  // The extra rows in the period picked; listed only when no other filter rules them out.
  const periodExtra = useMemo(
    () => (accountView ? accountView.extra.filter((r) => inPeriod(appliedFilter, r.date)) : []),
    [accountView, appliedFilter],
  );
  const extra = extraShown ? periodExtra : NO_EXTRA;
  const narrowed = listNarrowedBy(appliedFilter);
  const listed = useMemo<Array<Transaction | AccountExtraRow>>(
    () => (extra.length === 0 ? rows : sortTransactions<Transaction | AccountExtraRow>([...rows, ...extra], sortOrder, rates.base, rates.fx)),
    [rows, extra, sortOrder, rates],
  );
  const extraCounts = { investment: extra.filter((r) => r.kind === "investment").length, interest: extra.filter((r) => r.kind === "interest").length };
  const holdingsById = useMemo(() => new Map(state.holdings.map((h) => [h.id, h])), [state.holdings]);
  const visible = listed.slice(0, limit);

  // Income/expense totals for the current view (year + any other filters), in the
  // display currency. Counts `excludeFromBalance` transactions (reporting-only — real
  // spending/income for analysis even if they don't move a balance) but NOT
  // `excludeFromReports` ones (internal asset moves like an FD settlement: a real
  // balance change that isn't earnings/spending). flowSummary enforces the latter.
  const totals = useMemo(() => {
    const { fx, base } = rates;
    // Each entry at the rate of its own day, as in the Dashboard's chart and categories (B07).
    const unrated = new Set<string>();
    return { ...flowSummary(counted, base, ownDayRates(state.fxRates, fx), share, (c) => unrated.add(c)), base, unrated };
  }, [counted, share, rates, state.fxRates]);
  // The amount orders compare at today's rates, so a currency without one today can't be ranked.
  const orderNote = useMemo(() => {
    const unranked = [...new Set(counted.map((r) => r.currency))].filter((c) => tryConvert({ amount: 1, currency: c }, rates.base, rates.fx) === null);
    return ledgerOrderNote(sortOrder, counted, rates.base, unranked.sort());
  }, [counted, sortOrder, rates]);

  // Any filter change resets pagination to the first page (uniform with the year
  // selector), so you don't keep an inflated "load more" count after narrowing.
  const updateFilter = (patch: Partial<TxnFilter>): void => {
    setFilter((f) => ({ ...f, ...patch }));
    setLimit(PAGE);
  };
  const clearSecondary = (): void =>
    updateFilter({ categories: undefined, owners: undefined, holders: undefined, accounts: undefined, currencies: undefined, recurring: undefined });
  // What a link elsewhere asked for, said over the list, with the way back to everything.
  const onlyRule = effFilter.recurring && !effFilter.recurring.except && effFilter.recurring.values.length === 1 ? names.get(effFilter.recurring.values[0]!) : undefined;
  const onlyThese = filter.ids ? "Only the recurring payments the app just added." : onlyRule ? `Only the payments of ${onlyRule}.` : undefined;
  const showAll = (): void => {
    setFilter({});
    setYear(todayIso().slice(0, 4));
    setMonth("");
    setLimit(PAGE);
  };

  const openNew = (): void => {
    setEditing(null);
    setShowForm(true);
  };
  const openEdit = (t: Transaction): void => {
    setEditing(t);
    setShowForm(true);
  };

  const monthName = month ? (MONTH_OPTIONS.find((m) => m.value === month)?.label ?? "") : "";
  const periodLabel =
    year === CUSTOM
      ? rangeFrom && rangeTo
        ? `${formatDate(rangeFrom)} to ${formatDate(rangeTo)}`
        : rangeFrom
          ? `From ${formatDate(rangeFrom)}`
          : rangeTo
            ? `Up to ${formatDate(rangeTo)}`
            : "All time"
      : year && month
        ? `${monthName} ${year}`
        : year
          ? year
          : month
            ? `${monthName} (all years)`
            : "All time";

  return (
    <div className="space-y-4">
      {/* Everyday controls only; the rest sit behind Filters. Two per row on a phone. */}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        {/* Full width on a phone in custom mode: the date pair below can't sit beside it. */}
        <div className={`sm:w-36 ${year === CUSTOM ? "col-span-2 sm:col-auto" : ""}`}>
          <Select
            value={year}
            onChange={(v) => {
              setYear(v);
              setLimit(PAGE);
            }}
            options={[
              { value: "", label: "All years" },
              ...years.map((y) => ({ value: y, label: y })),
              { value: CUSTOM, label: "Custom range…" },
            ]}
          />
        </div>
        {year === CUSTOM ? (
          <div className="col-span-2 grid grid-cols-2 gap-2 sm:col-auto sm:flex sm:items-center">
            <div className="sm:w-36">
              <TextInput
                type="date"
                value={rangeFrom}
                onChange={(v) => {
                  setRangeFrom(v);
                  setLimit(PAGE);
                }}
                placeholder="From date"
                ariaLabel="From date"
              />
            </div>
            <div className="sm:w-36">
              <TextInput
                type="date"
                value={rangeTo}
                onChange={(v) => {
                  setRangeTo(v);
                  setLimit(PAGE);
                }}
                placeholder="To date"
                ariaLabel="To date"
              />
            </div>
          </div>
        ) : (
          <div className="sm:w-32">
            <Select
              value={month}
              onChange={(v) => {
                setMonth(v);
                setLimit(PAGE);
              }}
              options={[{ value: "", label: "All months" }, ...MONTH_OPTIONS]}
            />
          </div>
        )}
        <div className="sm:w-44">
          <MultiSelect
            title="Types"
            allLabel="All types"
            options={FILTER_TYPE_OPTIONS}
            value={effFilter.types}
            // "All except Balance corrections", the pick with none made, doesn't fit on a phone.
            shortSummary={effFilter.types?.except && effFilter.types.values.join() === "correction" ? "All but corrections" : undefined}
            onChange={(c) => updateFilter({ types: c })}
          />
        </div>
        <div className="sm:min-w-[8rem] sm:flex-1">
          <TextInput
            value={filter.text ?? ""}
            onChange={(v) => updateFilter({ text: v || undefined })}
            placeholder="Search notes…"
          />
        </div>
        <div className="col-span-2 flex gap-2 sm:contents">
          <FiltersButton open={showFilters} onToggle={() => setShowFilters((o) => !o)} count={secondaryCount} />
          <Button variant="ghost" className="flex-1 whitespace-nowrap sm:flex-none" onClick={() => setShowImport(true)}>
            Import CSV
          </Button>
          <Button className="flex-1 whitespace-nowrap sm:flex-none" onClick={openNew}>
            + Add
          </Button>
        </div>
      </div>

      {showFilters && (
        <FiltersPanel onClear={secondaryCount > 0 ? clearSecondary : undefined}>
          <Field label="Category">
            <MultiSelect
              title="Categories"
              allLabel="All categories"
              options={categoryFilterOptions}
              value={effFilter.categories}
              onChange={(c) => updateFilter({ categories: c })}
            />
          </Field>
          {/* Two different people: whose transaction it is, and whose name the account is in. */}
          <Field label="Owner">
            <MultiSelect
              title="Owners"
              allLabel="All owners"
              options={peopleOptions}
              value={effFilter.owners}
              onChange={(c) => updateFilter({ owners: c })}
            />
          </Field>
          {state.accounts.length > 0 && (
            <Field label="Account holder">
              <MultiSelect
                title="Account holders"
                allLabel="All holders"
                options={peopleOptions}
                value={effFilter.holders}
                onChange={(c) => updateFilter({ holders: c })}
              />
            </Field>
          )}
          {state.accounts.length > 0 && (
            <Field label="Account">
              <MultiSelect
                title="Accounts"
                allLabel="All accounts"
                options={accountFilterOptions}
                value={effFilter.accounts}
                onChange={(c) => updateFilter({ accounts: c })}
              />
            </Field>
          )}
          {currencies.length > 1 && (
            <Field label="Paid in">
              <MultiSelect
                title="Paid in"
                allLabel="All currencies"
                options={currencyOptions}
                value={effFilter.currencies}
                onChange={(c) => updateFilter({ currencies: c })}
              />
            </Field>
          )}
          {state.recurring.length > 0 && (
            <Field label="Recurring" info={RECURRING_HELP.filter}>
              <MultiSelect
                title="Recurring"
                allLabel="All entries"
                options={recurringOptions}
                value={effFilter.recurring}
                onChange={(c) => updateFilter({ recurring: c && recurringPick(c, ruleIds) })}
              />
            </Field>
          )}
        </FiltersPanel>
      )}

      {onlyThese && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg bg-blue-50 px-3 py-1 text-sm text-blue-800" role="status">
          <span className="min-w-0 py-1 [overflow-wrap:anywhere]">{onlyThese}</span>
          <button
            type="button"
            className="min-h-11 rounded-md text-sm font-medium underline"
            onClick={(e) => {
              e.currentTarget.closest<HTMLElement>('[role="tabpanel"]')?.focus({ preventScroll: true }); // the button goes
              showAll();
            }}
          >
            Show all entries
          </button>
        </div>
      )}

      {rangeInverted && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
          The From date is after the To date, so nothing can match. Swap them to see transactions.
        </p>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-2 py-3">
        <span className="flex items-center text-sm font-medium text-slate-600">
          {periodLabel}
          {/* Corrections left out with no type picked (B28) aren't a filter the user set: the Type
              button says so. */}
          {(filter.types && effFilter.types) || filter.text || filter.ids || secondaryCount > 0 ? " (filtered)" : ""}
          <InfoTip
            large
            label="Income, expenses and net"
            text={`What the entries in this list add up to. Entries marked "not in reports", transfers and corrections aren't counted. ${OWN_DAY_HELP}`}
          />
        </span>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span className="text-green-600">Income {formatMoney(totals.income, totals.base)}</span>
          <span className="text-red-600">Expenses {formatMoney(totals.expense, totals.base)}</span>
          <span className="font-semibold text-slate-800">Net {formatMoney(totals.net, totals.base)}</span>
        </div>
        {anySplitShare && (
          <p className="w-full text-xs text-slate-400">
            Transactions split between people count only the selected owners' equal share.
          </p>
        )}
        <LeftOutNote total="these totals" currencies={totals.unrated} none={state.fxRates.length === 0} />
      </Card>

      {sole && accountView && (
        <Card className="space-y-1 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="flex items-center text-sm font-medium text-slate-600">
              Balance of {sole.name}
              <InfoTip
                label="Balance"
                large
                text={`What the app counts in ${sole.name}: its opening balance, its entries (balance corrections and those marked "not in reports" too, but not those marked "reporting only")${sole.interest ? ", the money its linked investments moved, and the interest the app estimates up to today" : ", and the money its linked investments moved"}. It counts every date, whatever period or filters the list shows, and entries dated after today too. ${sole.interest ? "A period's interest that rounds to 0.00 counts but isn't listed. " : ""}${isRecordOnly(sole) ? "Net worth leaves it out: the account is set to keep only a record of it." : "The same figure as in net worth."} A transfer marked "not in balance" is left out, as its other account is gone or it has no exchange rate. Investments filed under the account are not in it: they are valued in Investments.`}
              />
            </span>
            <span className={`text-sm font-semibold ${accountView.shown.below ? "text-red-600" : "text-slate-800"}`}>
              {formatMoney(accountView.shown.amount, sole.currency)}
              {accountView.shown.word}
            </span>
          </div>
          {(sole.openingBalance ?? 0) !== 0 && (
            <p className="text-xs text-slate-500">
              It starts from an opening balance of {formatMoney(sole.openingBalance ?? 0, sole.currency)}
              {shownBalance(sole, sole.openingBalance ?? 0).word}
              {sole.openingBalanceDate ? ` on ${formatDate(sole.openingBalanceDate)}` : ""}, which is not in the list.
            </p>
          )}
          {narrowed && (
            <p className="text-xs text-slate-500">
              {narrowed === "period"
                ? "The list shows only the period picked. The balance counts every date."
                : narrowed === "filters"
                  ? "The list shows only what the filters let through. The balance ignores the filters."
                  : "The list shows only what the period and the filters let through. The balance ignores both."}
            </p>
          )}
          {accountView.interest > 0 && (
            <p className="text-xs text-slate-500">Of it {formatMoney(accountView.interest, sole.currency)} is the app's interest estimate.</p>
          )}
          {accountView.laterEntries + accountView.laterMoves > 0 && (
            <p className="text-xs text-slate-500">
              It counts{" "}
              {[
                accountView.laterEntries > 0 ? (accountView.laterEntries === 1 ? "1 entry" : `${accountView.laterEntries} entries`) : "",
                accountView.laterMoves > 0 ? (accountView.laterMoves === 1 ? "1 investment movement" : `${accountView.laterMoves} investment movements`) : "",
              ]
                .filter(Boolean)
                .join(" and ")}{" "}
              dated after today.
            </p>
          )}
          {periodExtra.length > 0 && (() => {
            const kinds = new Set(periodExtra.map((r) => r.kind));
            const what =
              kinds.size === 2
                ? "the money its linked investments moved and the interest the app estimates"
                : kinds.has("investment")
                  ? "the money its linked investments moved"
                  : "the interest the app estimates";
            return (
              <p className="text-xs text-slate-500">
                {extraShown
                  ? `The list also shows ${what}, marked as such. ${kinds.size === 2 ? "They count" : "It counts"} in the balance but not in the totals above, and ${kinds.size === 2 ? "they aren't entries" : "isn't an entry"}: change ${kinds.size === 2 ? "them" : "it"} ${kinds.size === 2 ? "in Investments or under the account's Earns interest" : kinds.has("investment") ? "in Investments" : "under the account's Earns interest"}.`
                  : `Other filters hide ${what}. Clear them to see ${kinds.size === 2 ? "those" : "it"} in the list.`}
              </p>
            );
          })()}
        </Card>
      )}

      {/* The order sits with the list it changes, out of the way of the filters above. */}
      {listed.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-400">
              {rows.length} transaction{rows.length === 1 ? "" : "s"}
              {extraCounts.investment > 0 ? `, ${extraCounts.investment} investment movement${extraCounts.investment === 1 ? "" : "s"}` : ""}
              {extraCounts.interest > 0 ? `, ${extraCounts.interest} interest estimate${extraCounts.interest === 1 ? "" : "s"}` : ""}
            </span>
            <div className="w-48">
              <Select
                value={sortOrder}
                onChange={(v) => {
                  setSortOrder(v as TxnSort);
                  setLimit(PAGE);
                }}
                options={SORT_OPTIONS}
                ariaLabel="Order of the list"
              />
            </div>
          </div>
          {orderNote && <p className="text-xs text-slate-400">{orderNote}</p>}
        </div>
      )}

      {visible.length === 0 ? (
        state.transactions.length === 0 ? (
          <EmptyState>
            <p>No transactions yet. Add one by hand, or bring in many at once from a file of your bank or card.</p>
            <Button variant="ghost" className="mt-3 min-h-11" onClick={() => setShowImport(true)}>
              Import a bank or card file
            </Button>
          </EmptyState>
        ) : (
          <EmptyState>No transactions match. Change the filters or the dates to see others.</EmptyState>
        )
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-slate-100">
            {visible.map((t) => {
              if ("kind" in t) return <ExtraRow key={t.id} row={t} holdingName={t.kind === "investment" ? holdingsById.get(t.holdingId)?.name : undefined} />;
              const account = accountsById.get(t.accountId);
              const catPath = categoryPath(state, t.categoryId);
              // Managed auto-pay transfers are kept by the reconciler (their amount follows
              // the card's statement), so they're read-only and badged here. Settings
              // changes apply only to payments not made yet (BUG-11).
              const managed = isAutopayTransaction(t);
              // In one account's view a transfer says which way it went: into this account, or out.
              const way = sole ? transferDirection(t, sole.id) : undefined;
              const kind = kindOf(t);
              const lowers = t.type === "expense" || way === "out" || (t.type === "correction" && t.lowersBalance === true);
              const sign = lowers ? "−" : t.type === "income" || t.type === "correction" || way === "in" ? "+" : "";
              const skip = accountView?.skipped.get(t.id);
              const part = share ? share(t) : 1;
              return (
                <li
                  key={t.id}
                  onClick={managed ? undefined : () => openEdit(t)}
                  title={managed ? "Made by the card's auto-pay. Its amount follows the card's statement; auto-pay settings apply to later payments only." : undefined}
                  className={`flex items-center justify-between gap-3 px-4 py-3 ${
                    managed ? "" : "cursor-pointer hover:bg-slate-50"
                  }`}
                >
                  <div className="min-w-0">
                    {/* Wraps, so several badges on a phone don't squeeze each other or the note. */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Badge tone={TYPE_TONE[kind]}>{TYPE_LABEL[kind]}</Badge>
                      {managed && <Badge>auto-pay</Badge>}
                      {recurringOf(t) && <Badge>recurring</Badge>}
                      {/* A correction is never in reports: its badge says enough. */}
                      {t.excludeFromReports && kind !== "correction" && <Badge>not in reports</Badge>}
                      {t.excludeFromBalance && <Badge>reporting only</Badge>}
                      {skip && <Badge tone="amber">{skip === "rate" ? "not in balance: no rate" : "not in balance"}</Badge>}
                      <span className="min-w-0 max-w-full truncate text-sm font-medium text-slate-700">
                        {t.note || catPath || account?.name || "—"}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {formatDate(t.date)} · {accountLabelById(state, t.accountId, { vsOwner: t.personId })} · {txnOwnerLabel(state, t)}
                      {catPath && t.note ? ` · ${catPath}` : ""}
                    </div>
                  </div>
                  <div
                    className={`shrink-0 text-right text-sm font-semibold ${
                      t.type === "income" && kind !== "correction" ? "text-green-600" : "text-slate-800"
                    }`}
                  >
                    {/* What was paid (the merchant's currency when it differs), then what the
                        account was charged, then the selected owners' share of a split. */}
                    {sign}
                    {t.originalAmount !== undefined && t.originalCurrency
                      ? formatMoney(t.originalAmount, t.originalCurrency)
                      : formatMoney(t.amount, t.currency)}
                    {t.type === "transfer" && t.transferToAmount !== undefined
                      ? (() => {
                          const d = accountsById.get(t.transferToAccountId ?? "");
                          return d ? (
                            <span className="font-normal text-slate-400"> → {formatMoney(t.transferToAmount, d.currency)}</span>
                          ) : null;
                        })()
                      : null}
                    {t.originalAmount !== undefined && t.originalCurrency && (
                      <span className="block text-xs font-normal text-slate-400">
                        {formatMoney(t.amount, t.currency)} charged
                      </span>
                    )}
                    {part < 1 && (
                      <span className="block text-xs font-normal text-slate-400">
                        share {formatMoney(t.amount * part, t.currency)}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {listed.length > limit && (
        <div className="text-center">
          <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
            Load more ({listed.length - limit} more)
          </Button>
        </div>
      )}

      {showImport && (
        <ImportTransactions
          onClose={() => setShowImport(false)}
          onShow={(rows) => {
            // Their accounts and dates and nothing else, so no filter left on hides one.
            setFilter({ accounts: { except: false, values: rows.accounts } });
            setYear(CUSTOM);
            setRangeFrom(rows.from);
            setRangeTo(rows.to);
            setLimit(PAGE);
            setShowImport(false);
          }}
        />
      )}

      {showForm && (
        <TransactionForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSave={(t) => store.saveTransaction(t, editing ?? undefined)}
          onDelete={editing ? () => store.deleteTransaction(editing.id) : undefined}
          rule={editing ? state.recurring.find((r) => r.id === recurringOf(editing)) : undefined}
          onRepeat={
            editing && !recurringOf(editing)
              ? () => {
                  setShowForm(false);
                  setRepeating(editing);
                }
              : undefined
          }
        />
      )}
      {repeating && (
        <RecurringForm
          entry={repeating}
          onClose={() => setRepeating(null)}
          onSaved={(r, e) => {
            setRepeating(null);
            onSaid(savedText(r, e, todayIso(), { hidden: isLeftOut(r, state, keptValue<RuleFilter>(RECURRING_FILTER_KEY, {}), todayIso()), madeOf: true }));
          }}
        />
      )}
    </div>
  );
}

/** How a linked investment's money row is named, by the event behind it. */
const EXTRA_EVENT_LABEL: Partial<Record<HoldingEventType, string>> = {
  buy: "Buy of",
  sell: "Sale of",
  dividend: "Payout from",
  opening: "Money put into",
};

const NO_EXTRA: AccountExtraRow[] = [];

/** A row of an account's ledger that is not an entry (`accountExtraRows`): money a linked
 *  investment moved, or the interest the app estimates. Read-only: it is changed where it comes
 *  from, so it opens no form. */
function ExtraRow({ row, holdingName }: { row: AccountExtraRow; holdingName?: string }) {
  const what =
    row.kind === "interest"
      ? row.credited
        ? "Interest (estimated)"
        : "Interest so far (estimated)"
      : row.auto
        ? `Paid out at maturity: ${holdingName ?? "an investment"}`
        : `${(row.eventType && EXTRA_EVENT_LABEL[row.eventType]) ?? "Money moved by"} ${holdingName ?? "an investment"}`;
  const how =
    row.kind === "interest"
      ? row.credited
        ? "credited on this day, as the app works it out"
        : "earned up to today, credited at the end of the period"
      : row.auto
        ? "counted by the app until the real payout is recorded, not an entry"
        : "from Investments, not an entry";
  return (
    <li className="flex items-center justify-between gap-3 bg-slate-50/60 px-4 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="blue">{row.kind === "interest" ? "estimated" : "investment"}</Badge>
          {row.kind === "investment" && <Badge>not in reports</Badge>}
          <span className="min-w-0 break-words text-sm font-medium text-slate-700">{what}</span>
        </div>
        <div className="mt-0.5 text-xs text-slate-400">
          {formatDate(row.date)} · {how}
        </div>
      </div>
      <div className={`shrink-0 text-right text-sm font-semibold ${row.delta > 0 ? "text-green-600" : "text-slate-800"}`}>
        {row.delta > 0 ? "+" : "−"}
        {formatMoney(row.amount, row.currency)}
      </div>
    </li>
  );
}

/** On the form of a payment: what it belongs to, and what a change here does and doesn't do. */
function PaymentNote({ rule, entry }: { rule: RecurringRule; entry: Transaction }) {
  return (
    <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600 [overflow-wrap:anywhere]">
      This is a payment of <b>{rule.name}</b>, {everyText(rule.every)}. What you change here is for this payment only, and it then stays as you saved it. {deletingText(rule, entry, todayIso())} To change the
      others too, open {rule.name} under Recurring.
    </p>
  );
}

/** A settled deposit, and its closing sale, which names the entry that its money arrived as. */
interface Payout {
  deposit: Holding;
  sale: HoldingEvent;
}

/** What the deposit has on record as paid out. A sale worked out from another currency has more decimals. */
const paidOut = ({ deposit, sale }: Payout): string => formatMoneyExact(roundCents(sale.amount ?? 0), deposit.currency);

/** On the form of such an entry: the deposit has its own record of the payout, and a change here doesn't
 *  reach it (BUG-146). The entry is the whole payout, or, after a renewal, what the new deposits didn't take.
 *  `simple`: a payout that is right again once the same amount is typed in both places. */
function PayoutNote({ payout, simple }: { payout: Payout; simple: boolean }) {
  const { deposit, sale } = payout;
  const renewed = isRenewal(sale);
  return (
    <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600 [overflow-wrap:anywhere]">
      {renewed ? "This money was left over when the deposit " : "This money is the payout of the deposit "}
      <b>{deposit.name}</b>
      {renewed && " was renewed"}. The deposit keeps its own record of {renewed ? "its whole payout" : "it"}, {paidOut(payout)} on {formatDate(sale.date)}: a change here, or deleting this
      entry, doesn't touch that, and Total return can then be wrong.
      {simple && !renewed && ` If the amount is wrong, change it here and also in the Sell of ${formatDate(sale.date)} in the deposit's history, under Investments, Closed.`}
    </p>
  );
}

/** The question before such an entry is deleted. */
function deletePayoutQuestion(payout: Payout): { title: string; says: string[] } {
  const { deposit, sale } = payout;
  const renewed = isRenewal(sale);
  return {
    title: renewed ? `Delete what was left over when ${deposit.name} was renewed?` : `Delete the payout of ${deposit.name} from this account?`,
    says: [
      `${deposit.name} stays settled, with ${paidOut(payout)} on record as ${renewed ? "its whole payout" : "paid out"} on ${formatDate(sale.date)}. Total return can then be wrong.`,
      "This can't be undone.",
    ],
  };
}

/** A typed rate, or the amount it follows from, that is far from today's. */
function RateWarning({ kind, from, to, liveRate, source }: { kind: "inverted" | "far"; from: string; to: string; liveRate: number; source: string }) {
  return (
    <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800" role="status">
      {kind === "inverted"
        ? `This looks like the rate the other way round (${from} per ${to}). Here 1 ${from} is about ${formatRate(liveRate)} ${to}.`
        : `This is far from the ${source} (1 ${from} ≈ ${formatRate(liveRate)} ${to}). Check it before saving.`}
    </p>
  );
}

/** Where a transfer's amount received comes from, and what changing the amount sent does to it. */
function transferHint(t: TransferEntry, twoCurrencies: boolean, source: string): string {
  if (t.by === "none") {
    return t.shownRate === ""
      ? "No amount received is saved, and no rate is known for that day, so balances leave this transfer out. Type what arrived."
      : "No amount received is saved: balances use the rate of that day, as shown. Type what arrived to save it.";
  }
  if (!twoCurrencies) return "What arrived, as saved with this transfer. It changes with the amount sent.";
  if (t.by === "stored") return "The rate this transfer was saved with. Change the amount sent and what arrived follows. Or edit the rate or the amount received; the other follows.";
  if (t.by === "live" && t.shownRate === "") return "No live rate for these two currencies: type the rate, or what arrived.";
  if (t.by === "live") return `From the ${source}. Banks usually differ a little: type your bank's rate, or what arrived.`;
  return "Edit the rate or the amount received; the other follows.";
}

function TransactionForm({
  initial,
  onClose,
  onSave,
  onDelete,
  rule,
  onRepeat,
}: {
  initial: Transaction | null;
  onClose: () => void;
  onSave: (t: Transaction) => Promise<void>;
  onDelete?: () => Promise<void>;
  /** What repeats, when the entry is one of its payments. */
  rule?: RecurringRule;
  /** Make something recurring of the entry. Not for one that is already. */
  onRepeat?: () => void;
}) {
  const { state } = usePortfolio();
  const { saving, failed, save: write, forget } = useSaving();
  const tooSoon = useTooSoon(true); // Delete or Save can come up right under the tap on the entry
  // The settled deposit whose money this entry is, with the sale that says so.
  const payout = useMemo(() => {
    const sale = initial ? state.holdingEvents.find((e) => e.type === "sell" && e.txnId === initial.id) : undefined;
    const deposit = sale && state.holdings.find((h) => h.id === sale.holdingId);
    return deposit && { deposit, sale };
  }, [initial, state.holdingEvents, state.holdings]);
  const [askDelete, setAskDelete] = useState(false); // only for such an entry
  // One id for the whole time the form is open, so saving again after a failure can't add a second
  // entry (BUG-33).
  const [id] = useState(() => initial?.id ?? newId());
  const firstAccount = firstOwnAccount(state.accounts);
  const [type, setType] = useState<TxnType>(initial?.type ?? "expense");
  // Income and expenses have a category, a person and a paid-in currency; transfers and balance
  // corrections (B28) don't.
  const flow = type === "income" || type === "expense";
  // A correction's direction. Corrections are recorded by Correct balance, so only edited here.
  const [lowers, setLowers] = useState(initial?.lowersBalance === true);
  const [date, setDate] = useState(initial?.date ?? todayIso());
  const [accountId, setAccountId] = useState(initial?.accountId ?? firstAccount?.id ?? "");
  const initialMembers = initial ? sharedMembers(initial) : null;
  // Owner select: a person, SHARED (everyone), or SPLIT (between the people ticked below).
  const [personId, setPersonId] = useState<string>(
    initialMembers ? SPLIT : (initial?.personId ?? firstAccount?.personId ?? SHARED),
  );
  const [members, setMembers] = useState<string[]>(initialMembers ?? []);
  // A correction is edited in its account's currency (it has no paid-in field), whatever it was
  // paid in before it was converted (B28).
  const foreignInitial =
    initial?.type !== "correction" && initial?.originalAmount !== undefined && initial.originalCurrency !== undefined;
  // The amount PAID, in the paid currency (the merchant's, when it differs from the account's).
  const [amount, setAmount] = useState<string>(
    foreignInitial ? String(initial!.originalAmount) : initial?.amount !== undefined ? String(initial.amount) : "",
  );
  // A transaction POSTS to one account in THAT account's currency: `amount`/`currency` on the
  // record are always what the account was charged, so balances and net worth never mix
  // currencies. Paying in another currency (AED at a merchant on a USD card) is recorded on top:
  // the paid currency + amount, and the charged amount in the account's currency.
  const account = state.accounts.find((a) => a.id === accountId);
  const currency =
    account?.currency ?? (initial && accountId === initial.accountId ? initial.currency : undefined) ?? firstAccount?.currency ?? state.settings.displayCurrency;
  // False once a stored entry is moved to an account in another currency. Also when its own account
  // got another one on another device, where nothing was recorded on it yet.
  const inOwnCurrency = !initial || currency === initial.currency;
  // The currency `amount` is in, when it isn't the account's: what the merchant charged, or the
  // stored entry's own (BUG-132). "" = the account's, whichever that is.
  const [payCcy, setPayCcy] = useState<string>(foreignInitial ? initial!.originalCurrency! : inOwnCurrency ? "" : initial!.currency);
  // A bank rarely charges exactly the live rate, so the user can fix EITHER the rate or the charged
  // total; the other follows. Only one is held at a time, as typed (null = not set), so neither
  // field rewrites itself mid-keystroke. With neither set, `fxEntry` follows the stored purchase, or
  // the live rate for a new one.
  const [chargedOverride, setChargedOverride] = useState<string | null>(null);
  const [rateOverride, setRateOverride] = useState<string | null>(null);
  // Category is stored as a single leaf id; the form edits it as parent + sub.
  const initialCat = state.categories.find((c) => c.id === initial?.categoryId);
  const [parentCat, setParentCat] = useState(
    initialCat ? (initialCat.parentId ?? initialCat.id) : "",
  );
  const [subCat, setSubCat] = useState(initialCat?.parentId ? initialCat.id : "");
  const [transferTo, setTransferTo] = useState(initial?.transferToAccountId ?? "");
  // Transfer between two currencies: the rate or the amount received as typed (null = not typed;
  // only one is held at a time). With neither, `transferEntry` follows the stored transfer, or the
  // live rate for a new one. Given up when an account in another currency is picked.
  const [transferRate, setTransferRate] = useState<string | null>(null);
  const storedTo = state.accounts.find((a) => a.id === initial?.transferToAccountId)?.currency;
  const [received, setReceived] = useState<string | null>(() => {
    const arrived = initial?.transferToAmount ?? (storedTo === initial?.currency ? initial?.amount : undefined);
    return inOwnCurrency || initial?.type !== "transfer" || arrived === undefined ? null : String(arrived);
  });
  const forgetReceived = (): void => {
    setTransferRate(null);
    setReceived(null);
  };
  const [note, setNote] = useState(initial?.note ?? "");
  const [touched, setTouched] = useState(false);
  const [excludeFromBalance, setExcludeFromBalance] = useState(initial?.excludeFromBalance ?? false);
  // Ticked at some point in this form: a transfer then has the box too, also once it is unticked.
  const [wasExcluded, setWasExcluded] = useState(excludeFromBalance);

  // Stored category = the most specific chosen (sub if set, else parent).
  const leafCategoryId = subCat || parentCat || undefined;

  const selectAccount = (id: string): void => {
    setAccountId(id);
    const acc = state.accounts.find((a) => a.id === id);
    // Default the owner to the account's, but never undo a split the user has set up.
    if (acc && personId !== SPLIT) setPersonId(acc.personId);
    // A typed rate or statement charge stays valid on another account in the SAME currency
    // (moving a payment between two USD cards); only a different currency re-suggests it.
    if (acc?.currency !== currency) {
      forgetReceived();
      setChargedOverride(null);
      setRateOverride(null);
      // A stored entry is money that moved, so its amount stays in the currency it is in and the new
      // account's side is worked out. What a transfer brought to the other account stays too. In a new
      // entry the amount is only a number so far.
      if (initial && payCcy === "") setPayCcy(currency);
      if (initial && type === "transfer" && acc?.currency !== initial.currency) setReceived((transfer ? transfer.shownReceived : amountShown) || null);
    }
  };
  // Leaving a foreign payment (back to the account's currency, or to a transfer) keeps the
  // money that actually moved: the amount becomes what the account was charged, rather than
  // the merchant's number silently relabelled in the account's currency (AED 150 → USD 150). While
  // the charge isn't known, it has to be typed.
  const toAccountCurrency = (): void => {
    if (isForeign) setAmount(fx.shownCharge);
    setPayCcy("");
    setChargedOverride(null);
    setRateOverride(null);
  };

  // Any other account can receive a transfer; a different-currency destination makes it a
  // CROSS-CURRENCY transfer (the target amount / rate is entered below). Sorted by name.
  const transferTargets = state.accounts
    .filter((a) => a.id !== accountId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) }));

  const { fx: shownFx, base: shownBase } = displayFx(state);
  // The rate to suggest, and where it is from: the newest one, or, for a stored entry in an account in
  // another currency, that of its own day, when the money moved: from the last list by then, else the
  // first one there is.
  const lists = sortedByDate(state.fxRates);
  const newest = lists[lists.length - 1];
  const list = inOwnCurrency ? newest : lists[Math.max(newestOnOrBefore(snapshotDates(state.fxRates), date), 0)];
  const ofDay = (l: { date: string } | undefined): string => (l && l.date !== todayIso() ? `app's rate of ${formatDate(l.date)}` : "live rate");
  const suggested = (from: string, to: string): { rate: number | null; source: string } => {
    const one = { amount: 1, currency: from };
    const then = list !== newest ? tryConvert(one, to, list) : null;
    if (then !== null) return { rate: then, source: ofDay(list) };
    const byHand = from in state.settings.fxOverrides || to in state.settings.fxOverrides;
    return { rate: tryConvert(one, to, state.fx), source: byHand ? "rate you set in Settings" : ofDay(rateDay(newest, state.fx, from, to)) };
  };

  const dest = state.accounts.find((a) => a.id === transferTo);
  // A transfer or correction has no paid-in currency: moved to an account in another one, its amount
  // is worked out in that. When a transfer is within that currency now, it is what arrived.
  const moved = !flow && payCcy !== "" && payCcy !== currency;
  const amountShown = !moved
    ? amount
    : type === "transfer" && dest?.currency === currency && received !== null
      ? received
      : movedAmount(amount, suggested(payCcy, currency).rate);
  const amountNum = readNumber(amountShown) ?? Number.NaN;
  const wasAmount = moved ? readNumber(amount) : null;

  // --- Paid in another currency (income/expense only; transfers have their own target amount) ---
  const paidIn = flow && payCcy ? payCcy : currency;
  const isForeign = paidIn !== currency;
  // Not where another currency is or was involved: the sale also has what arrived in it (`received`), and
  // no form changes that.
  const simplePayout = payout !== undefined && !payout.sale.received && [initial!.currency, currency, paidIn].every((c) => c === payout.deposit.currency);
  // Live rate: 1 paid-currency unit = ? account-currency units (null when no rate is known).
  const { rate: liveRate, source } = suggested(paidIn, currency);
  // What the stored purchase cost, when the form is at its two currencies, or back at them.
  const storedPurchase = foreignInitial && currency === initial!.currency && paidIn === initial!.originalCurrency ? { paid: initial!.originalAmount!, charged: initial!.amount } : undefined;
  // Rate and charge, either of which the user may fix (see fxEntry).
  const fx = fxEntry({ amount, rateOverride, chargedOverride, liveRate, stored: storedPurchase });
  // What would be saved: null while a foreign payment has no valid charge.
  const posted = postedAmounts(amountNum, paidIn, currency, fx.charged);
  const payOptions = [...new Set([currency, ...CURRENCY_CHOICES, paidIn])].map((c) => ({
    value: c === currency ? "" : c,
    label: c === currency ? `${c} (account)` : c,
  }));

  // --- Split between some people: the live people, plus any archived member already on it ---
  // An archived member already on the split stays listed even once unticked, so it can be re-ticked.
  const people = state.people
    .filter((p) => !p.archived || members.includes(p.id) || (initialMembers?.includes(p.id) ?? false))
    .sort((a, b) => a.name.localeCompare(b.name));
  const isSplit = flow && personId === SPLIT;
  const ownerOptions = [
    ...peopleChoices(state, personId === SPLIT ? undefined : personId),
    ...(people.length >= 2 || isSplit ? [{ value: SPLIT, label: "Split between…" }] : []),
  ];
  // --- Transfer between two currencies: the rate and the amount received (see transferEntry) ---
  const isCrossCurrency = type === "transfer" && !!dest && dest.currency !== currency;
  const storedTransfer =
    initial?.type === "transfer" && storedTo !== undefined
      ? { from: initial.currency, to: storedTo, sent: initial.amount, received: initial.transferToAmount }
      : undefined;
  // One currency on both sides needs no amount received, unless this transfer has one stored: it is
  // what the account it went to was credited, so it is shown, and kept.
  const sameWithReceived =
    type === "transfer" && !!dest && dest.currency === currency && storedTransfer?.received !== undefined && storedTransfer.from === currency && storedTransfer.to === currency;
  const rateOn = (table: FxTable): number | null => (dest ? tryConvert({ amount: 1, currency }, dest.currency, table) : null);
  const transferLive = suggested(currency, dest?.currency ?? currency);
  const transfer =
    dest && (isCrossCurrency || sameWithReceived)
      ? transferEntry({
          amount: amountShown,
          from: currency,
          to: dest.currency,
          rateTyped: transferRate,
          receivedTyped: received,
          stored: storedTransfer,
          liveRate: transferLive.rate,
          dayRate: rateOn(makeFxAt(state.fxRates, shownBase, shownFx)(date)),
        })
      : null;
  const canSave =
    accountId !== "" &&
    date !== "" && // a transaction must be dated (the date field holds a partial silently)
    amountShown.trim() !== "" &&
    Number.isFinite(amountNum) && // rejects "", Infinity, NaN ("1e999", "1.2.3")
    amountNum > 0 &&
    (type !== "transfer" || (transferTo !== "" && transferTo !== accountId)) &&
    // A transfer between two currencies must say what arrived (one stored without it may stay so).
    (transfer === null || transfer.ok) &&
    // Paid in another currency: the account's charge is what moves its balance, so it's required.
    posted !== null &&
    // A split needs at least two people (one person is just an owner).
    (!isSplit || members.length >= 2);
  // A correction keeps the owner, split, category and paid-in amount it has: the form doesn't show
  // them (B28). Moved to another account, it takes that account's owner, as Correct balance gives
  // it; with another amount, what was paid no longer applies.
  const kept = type === "correction" ? (initial ?? undefined) : undefined;
  const stays = kept !== undefined && accountId === kept.accountId;
  const paidKept = stays && posted !== null && posted.amount === kept.amount && posted.currency === kept.currency;
  const save = (): void => {
    if (!canSave || !posted) return;
    const entry: Transaction = {
      id,
      date,
      type,
      accountId,
      // Transfers aren't owned by a person (they net across accounts), so we
      // don't carry a hidden personId that would leak into per-person filters.
      personId: kept ? (stays ? kept.personId : (account?.personId ?? SHARED)) : type === "transfer" || isSplit ? SHARED : personId,
      sharedWith: kept ? (stays ? kept.sharedWith : undefined) : isSplit ? [...members].sort() : undefined,
      // `amount`/`currency` are always the ACCOUNT's side; a foreign payment adds what was paid.
      ...posted!,
      ...(paidKept ? { originalAmount: kept.originalAmount, originalCurrency: kept.originalCurrency } : {}),
      categoryId: kept ? kept.categoryId : flow ? leafCategoryId : undefined,
      transferToAccountId: type === "transfer" ? transferTo || undefined : undefined,
      // Between two currencies: the exact amount that arrived, so the credit bypasses FX. Kept as it
      // is while the account it went to isn't on this device (any more).
      transferToAmount: transfer ? transfer.received : type === "transfer" && !dest && transferTo === initial?.transferToAccountId ? initial.transferToAmount : undefined,
      note: note || undefined,
      // Reporting-only (historical) transactions don't move account balances. One that is made a
      // transfer keeps its mark (BUG-145), as does a transfer an import made from two such rows.
      excludeFromBalance: type !== "correction" && excludeFromBalance ? true : undefined,
      importedAs: initial?.importedAs,
      lowersBalance: type === "correction" && lowers ? true : undefined,
      // The MIRROR flag (in balance, out of income/expense reports) is set
      // programmatically by FD settlement and has NO form field — preserve it on
      // edit so a plain re-save can't silently drop it and turn the settled corpus
      // back into "income" (which there's then no UI path to undo).
      excludeFromReports: initial?.excludeFromReports || undefined,
      // Set by the Record dialog of a money-lent account, with no form field: kept the same way.
      lentCash: (flow && initial?.lentCash) || undefined,
      updatedAt: new Date().toISOString(),
    };
    setAskDelete(false);
    write(() => onSave(entry), onClose);
  };
  const remove = (): void => {
    if (onDelete) write(onDelete, onClose, "Not deleted");
  };

  if (state.accounts.length === 0) {
    return (
      <Modal title="No accounts yet" onClose={onClose}>
        <p className="text-sm text-slate-600">Add an account in the Accounts tab first.</p>
      </Modal>
    );
  }

  return (
    <Modal title={initial ? "Edit transaction" : "Add transaction"} onClose={onClose} leave={saving ? "busy" : undefined} ownNote wide>
      <div className="space-y-3" onChange={() => setTouched(true)}>
        {rule && initial && <PaymentNote rule={rule} entry={initial} />}
        {payout && <PayoutNote payout={payout} simple={simplePayout} />}
        <Field label="Type">
          <Select
            value={type}
            onChange={(v) => {
              // A transfer has no paid-in currency of its own (it has a target amount instead).
              if (v === "transfer" && isForeign) toAccountCurrency();
              setType(v as TxnType);
            }}
            // Categories are shared across income & expense now, so switching type keeps
            // the chosen category (transfers ignore it — save() drops categoryId for them).
            // A correction stays one: it is the only type it is offered.
            options={type === "correction" ? [{ value: "correction", label: "Balance correction" }] : TYPE_OPTIONS}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <TextInput value={date} onChange={setDate} type="date" />
          </Field>
          <Field
            label={`Amount (${paidIn})`}
            hint={wasAmount === null ? undefined : `Was ${formatMoneyExact(wasAmount, payCcy)}. ${amountShown === "" ? `No rate is known, so type it in ${currency}.` : "Type the exact amount if you know it."}`}
          >
            <NumberInput
              currency={paidIn}
              value={amountShown}
              onChange={(v) => {
                setAmount(v);
                if (moved) setPayCcy("");
              }}
              placeholder="0.00"
            />
          </Field>
        </div>
        <Field label="Account">
          <Select value={accountId} onChange={selectAccount} options={accountOptions(state, accountId)} />
        </Field>
        {flow && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Paid in" hint={isForeign ? undefined : "Change it if the merchant charged another currency."}>
              <Select
                value={isForeign ? paidIn : ""}
                onChange={(v) => {
                  if (v === "") return toAccountCurrency();
                  setPayCcy(v);
                  setChargedOverride(null); // re-suggested for a new currency
                  setRateOverride(null);
                }}
                options={payOptions}
              />
            </Field>
            {isForeign && (
              <Field label={`Rate (1 ${paidIn} = ? ${currency})`}>
                <NumberInput
                  value={fx.shownRate}
                  onChange={(v) => {
                    setRateOverride(v);
                    setChargedOverride(null); // the charge now follows the rate
                  }}
                  placeholder="rate"
                />
              </Field>
            )}
            {isForeign && (
              <div className="col-span-2">
                <Field
                  label={`Charged to account (${currency})`}
                  hint={
                    fx.stored
                      ? "By the rate this entry was saved with. Change the amount and this follows. Or edit the rate or this amount; the other follows."
                      : liveRate === null && rateOverride === null && chargedOverride === null
                        ? `No live ${paidIn}→${currency} rate: enter the rate, or the amount from your statement.`
                        : rateOverride === null && chargedOverride === null
                          ? `From the ${source}. Banks usually differ a little: enter your bank's rate above, or the exact amount here.`
                          : "Edit the rate or this amount; the other follows."
                  }
                >
                  <NumberInput
                    currency={currency}
                    value={fx.shownCharge}
                    onChange={(v) => {
                      setChargedOverride(v);
                      setRateOverride(null); // the rate now follows the charge
                    }}
                    placeholder="amount charged"
                  />
                </Field>
                {fx.warning && liveRate !== null && <RateWarning kind={fx.warning} from={paidIn} to={currency} liveRate={liveRate} source={source} />}
              </div>
            )}
          </div>
        )}
        {type === "transfer" ? (
          <>
            <Field label="To account">
              <Select
                value={transferTo}
                onChange={(v) => {
                  setTransferTo(v);
                  // Another currency: what was typed is about the old one.
                  if (state.accounts.find((a) => a.id === v)?.currency !== dest?.currency) forgetReceived();
                }}
                options={[{ value: "", label: "Select destination…" }, ...transferTargets]}
              />
            </Field>
            {transfer && dest && (
              <div>
                <div className="grid grid-cols-2 gap-3">
                  {isCrossCurrency && (
                    <Field label={`Rate (1 ${currency} = ? ${dest.currency})`}>
                      <NumberInput
                        value={transfer.shownRate}
                        onChange={(v) => {
                          setTransferRate(v);
                          setReceived(null); // the amount received now follows the rate
                        }}
                        placeholder="rate"
                      />
                    </Field>
                  )}
                  <Field label={`Amount received (${dest.currency})`}>
                    <NumberInput
                      currency={dest.currency}
                      value={transfer.shownReceived}
                      onChange={(v) => {
                        setReceived(v);
                        setTransferRate(null); // the rate now follows the amount received
                      }}
                      placeholder="amount received"
                    />
                  </Field>
                </div>
                <p className="mt-1 text-xs text-slate-400">{transferHint(transfer, isCrossCurrency, transferLive.source)}</p>
                {transfer.warning && transferLive.rate !== null && (
                  <RateWarning kind={transfer.warning} from={currency} to={dest.currency} liveRate={transferLive.rate} source={transferLive.source} />
                )}
              </div>
            )}
          </>
        ) : type === "correction" ? (
          <Field
            label="The correction"
            hint="The difference Correct balance recorded between the app's balance and the bank's. It moves the balance, and is never income or spending."
          >
            <Select
              value={lowers ? "lowers" : "raises"}
              onChange={(v) => setLowers(v === "lowers")}
              options={[
                { value: "raises", label: "Raises the balance" },
                { value: "lowers", label: "Lowers the balance" },
              ]}
            />
          </Field>
        ) : (
          <>
            <Field label="Person">
              <Select value={personId} onChange={setPersonId} options={ownerOptions} />
            </Field>
            {isSplit && <SplitBetween people={people} members={members} onChange={(m) => (setMembers(m), setTouched(true))} amount={amountNum} currency={paidIn} />}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Category">
                <Select
                  value={parentCat}
                  onChange={(v) => {
                    setParentCat(v);
                    setSubCat(""); // subcategories belong to a parent
                  }}
                  options={categoryOptions(state, parentCat)}
                />
              </Field>
              <Field label="Subcategory">
                <Select
                  value={subCat}
                  onChange={setSubCat}
                  options={subcategoryOptions(state, parentCat, subCat)}
                />
              </Field>
            </div>
          </>
        )}
        <Field label="Note">
          <TextInput value={note} onChange={setNote} placeholder="Optional" />
        </Field>
        {(flow || (type === "transfer" && wasExcluded)) && (
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={excludeFromBalance}
              onChange={(e) => {
                setExcludeFromBalance(e.target.checked);
                if (e.target.checked) setWasExcluded(true);
              }}
            />
            <span>
              For reporting only — don't change account balance
              <span className="block text-xs text-slate-400">
                {flow
                  ? "Use for past/imported transactions already reflected in your current balance, so they don't double-count against net worth. They still appear in income/expense totals."
                  : "Ticked, this transfer is only listed: neither account's balance changes. Untick it if the money still has to move from one balance to the other."}
              </span>
            </span>
          </label>
        )}
        {flow && !initial && <p className="text-xs text-slate-500">Does it come back every month? Set it up once under Recurring, and the app adds it from then on.</p>}
        {onRepeat && initial && flow && !initial.excludeFromReports && !initial.lentCash && (
          <div className="flex items-center gap-3">
            <Button variant="ghost" className="min-h-11 shrink-0" onClick={onRepeat} disabled={touched || saving || tooSoon}>
              Make it recurring
            </Button>
            <p className="min-w-0 text-xs text-slate-500">
              {/* No more than two lines each: nothing moves when it changes. */}
              {touched ? "Save your changes first, then open the entry again." : "The app then adds the next ones. This entry stays as it is."}
            </p>
          </div>
        )}
        {payout && askDelete ? (
          <DeleteHoldingQuestion
            question={deletePayoutQuestion(payout)}
            deleting={saving}
            failed={failed}
            onDelete={remove}
            onKeep={() => setAskDelete(false)}
          />
        ) : (
          <SaveError text={failed} />
        )}
        <FormButtons>
          {onDelete && (
            <Button
              variant="danger"
              className="order-first min-h-11"
              onClick={() => {
                if (!payout) return remove();
                forget();
                setAskDelete(true);
              }}
              disabled={saving || tooSoon || (payout !== undefined && askDelete)}
            >
              Delete
            </Button>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button className="min-h-11" onClick={save} disabled={!canSave || saving || tooSoon}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </FormButtons>
      </div>
    </Modal>
  );
}
