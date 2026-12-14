// Expenses/income ledger: filters, client-paginated list, and an add/edit form.

import { useDeferredValue, useMemo, useState } from "react";
import type { BadgeTone } from "./components";
import { formatDate, formatMoney, todayIso } from "../../../lib/util/format";
import { tryConvert } from "../../../lib/money/currency";
import { newId } from "../../../lib/util/id";
import {
  compileTxnFilter,
  flowSummary,
  ledgerView,
  LEDGER_CUSTOM as CUSTOM,
  ledgerFilter,
  secondaryFilterCount,
  sortTransactions,
  type TxnFilter,
  type TxnSort,
} from "../domain/transactions";
import { NO_CATEGORY, paidCurrency, sharedMembers } from "../domain/choice";
import { formatRate, fxEntry, postedAmounts } from "../domain/fx-entry";
import { isAutopayTransaction } from "../domain/autopay";
import { usePortfolio } from "../state/context";
import type { Category, Transaction, TxnType } from "../model/types";
import { SHARED } from "../model/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  FiltersButton,
  FiltersPanel,
  Modal,
  MultiSelect,
  type MultiOption,
  NumberInput,
  Select,
  TextInput,
} from "./components";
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
  ledgerOrderNote,
  peopleChoices,
  subcategoryOptions,
  txnOwnerLabel,
} from "./helpers";

const PAGE = 25;
/** Owner-select value for "split between some people" (never a person id). */
const SPLIT = "__split__";
const TYPE_OPTIONS: MultiOption[] = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
  { value: "transfer", label: "Transfer" },
];
const TYPE_TONE: Record<TxnType, BadgeTone> = { income: "green", expense: "red", transfer: "blue" };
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

export function Expenses() {
  const { state, store } = usePortfolio();
  const [filter, setFilter] = useState<TxnFilter>({});
  // Default to the current year; "" = all years; CUSTOM = the From/To range below.
  const [year, setYear] = useState<string>(todayIso().slice(0, 4));
  // Month-of-year "01".."12"; "" = all months (the default). Ignored for a custom range.
  const [month, setMonth] = useState<string>("");
  // Inclusive ISO bounds for a custom range; "" = open on that side.
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [sortOrder, setSortOrder] = useState<TxnSort>("newest");
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);

  // Years present in the data, plus the current year, newest first.
  const years = useMemo(() => {
    const set = new Set<string>([todayIso().slice(0, 4)]);
    for (const t of state.transactions) set.add(t.date.slice(0, 4));
    return [...set].sort((a, b) => (a < b ? 1 : -1));
  }, [state.transactions]);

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
        },
      ),
    [filter, year, month, rangeFrom, rangeTo, currencies, state.people, state.accounts, state.categories],
  );
  // Ticking boxes in a filter sheet must stay instant even on a long ledger on a slow phone:
  // the list and totals follow the filter at lower priority and catch up as soon as React is idle.
  const appliedFilter = useDeferredValue(effFilter);
  const compiled = useMemo(() => compileTxnFilter(appliedFilter, state.accounts), [appliedFilter, state.accounts]);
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
  const visible = rows.slice(0, limit);

  // Income/expense totals for the current view (year + any other filters), in the
  // display currency. Counts `excludeFromBalance` transactions (reporting-only — real
  // spending/income for analysis even if they don't move a balance) but NOT
  // `excludeFromReports` ones (internal asset moves like an FD settlement: a real
  // balance change that isn't earnings/spending). flowSummary enforces the latter.
  const totals = useMemo(() => {
    const { fx, base } = rates;
    // Currencies in the filtered rows with NO rate to the display base silently
    // count as 0 in flowSummary — surface them (like the Dashboard does) so the
    // totals are never quietly wrong.
    const unconvertible = [...new Set(counted.map((r) => r.currency))]
      .filter((c) => tryConvert({ amount: 1, currency: c }, base, fx) === null)
      .sort();
    return { ...flowSummary(counted, base, fx, share), base, unconvertible };
  }, [counted, share, rates]);
  const orderNote = ledgerOrderNote(sortOrder, counted, totals.base, totals.unconvertible);

  // Any filter change resets pagination to the first page (uniform with the year
  // selector), so you don't keep an inflated "load more" count after narrowing.
  const updateFilter = (patch: Partial<TxnFilter>): void => {
    setFilter((f) => ({ ...f, ...patch }));
    setLimit(PAGE);
  };
  const clearSecondary = (): void =>
    updateFilter({ categories: undefined, owners: undefined, holders: undefined, accounts: undefined, currencies: undefined });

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
        <div className="sm:w-40">
          <MultiSelect
            title="Types"
            allLabel="All types"
            options={TYPE_OPTIONS}
            value={effFilter.types}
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
        </FiltersPanel>
      )}

      {rangeInverted && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
          The From date is after the To date, so nothing can match. Swap them to see transactions.
        </p>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-2 py-3">
        <span className="text-sm font-medium text-slate-600">
          {periodLabel}
          {effFilter.types || filter.text || secondaryCount > 0 ? " (filtered)" : ""}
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
      </Card>

      {totals.unconvertible.length > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
          No exchange rate for {totals.unconvertible.join(", ")} → those transactions count as 0 in
          the totals above. Set a rate in Settings for an accurate total.
        </p>
      )}

      {/* The order sits with the list it changes, out of the way of the filters above. */}
      {rows.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-400">
              {rows.length} transaction{rows.length === 1 ? "" : "s"}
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
        <EmptyState>No transactions match. Add one to get started.</EmptyState>
      ) : (
        <Card className="p-0">
          <ul className="divide-y divide-slate-100">
            {visible.map((t) => {
              const account = accountsById.get(t.accountId);
              const catPath = categoryPath(state, t.categoryId);
              // Managed auto-pay transfers are kept by the reconciler (their amount follows
              // the card's statement), so they're read-only and badged here. Settings
              // changes apply only to payments not made yet (BUG-11).
              const managed = isAutopayTransaction(t);
              const sign = t.type === "expense" ? "−" : t.type === "income" ? "+" : "";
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
                    <div className="flex items-center gap-2">
                      <Badge tone={TYPE_TONE[t.type]}>{t.type}</Badge>
                      {managed && <Badge>auto-pay</Badge>}
                      {t.excludeFromReports && <Badge>not in reports</Badge>}
                      <span className="truncate text-sm font-medium text-slate-700">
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
                      t.type === "income" ? "text-green-600" : "text-slate-800"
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

      {rows.length > limit && (
        <div className="text-center">
          <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
            Load more ({rows.length - limit} more)
          </Button>
        </div>
      )}

      {showImport && <ImportTransactions onClose={() => setShowImport(false)} />}

      {showForm && (
        <TransactionForm
          initial={editing}
          onClose={() => setShowForm(false)}
          onSave={(t) => {
            void store.saveTransaction(t);
            setShowForm(false);
          }}
          onDelete={
            editing
              ? () => {
                  void store.deleteTransaction(editing.id);
                  setShowForm(false);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function TransactionForm({
  initial,
  onClose,
  onSave,
  onDelete,
}: {
  initial: Transaction | null;
  onClose: () => void;
  onSave: (t: Transaction) => void;
  onDelete?: () => void;
}) {
  const { state } = usePortfolio();
  const firstAccount = state.accounts[0];
  const [type, setType] = useState<TxnType>(initial?.type ?? "expense");
  const [date, setDate] = useState(initial?.date ?? todayIso());
  const [accountId, setAccountId] = useState(initial?.accountId ?? firstAccount?.id ?? "");
  const initialMembers = initial ? sharedMembers(initial) : null;
  // Owner select: a person, SHARED (everyone), or SPLIT (between the people ticked below).
  const [personId, setPersonId] = useState<string>(
    initialMembers ? SPLIT : (initial?.personId ?? firstAccount?.personId ?? SHARED),
  );
  const [members, setMembers] = useState<string[]>(initialMembers ?? []);
  const foreignInitial = initial?.originalAmount !== undefined && initial.originalCurrency !== undefined;
  // The amount PAID, in the paid currency (the merchant's, when it differs from the account's).
  const [amount, setAmount] = useState<string>(
    foreignInitial ? String(initial!.originalAmount) : initial?.amount !== undefined ? String(initial.amount) : "",
  );
  // A transaction POSTS to one account in THAT account's currency: `amount`/`currency` on the
  // record are always what the account was charged, so balances and net worth never mix
  // currencies. Paying in another currency (AED at a merchant on a USD card) is recorded on top:
  // the paid currency + amount, and the charged amount in the account's currency.
  const account = state.accounts.find((a) => a.id === accountId);
  const currency = account?.currency ?? firstAccount?.currency ?? state.settings.displayCurrency;
  // "" = paid in the account's own currency (follows the account when it changes).
  const [payCcy, setPayCcy] = useState<string>(foreignInitial ? initial!.originalCurrency! : "");
  // A bank rarely charges exactly the live rate, so the user can fix EITHER the rate or the charged
  // total; the other follows. Only one is held at a time, as typed (null = not set), so neither
  // field rewrites itself mid-keystroke. With neither set, the live rate is used.
  const [chargedOverride, setChargedOverride] = useState<string | null>(foreignInitial ? String(initial!.amount) : null);
  const [rateOverride, setRateOverride] = useState<string | null>(null);
  // Category is stored as a single leaf id; the form edits it as parent + sub.
  const initialCat = state.categories.find((c) => c.id === initial?.categoryId);
  const [parentCat, setParentCat] = useState(
    initialCat ? (initialCat.parentId ?? initialCat.id) : "",
  );
  const [subCat, setSubCat] = useState(initialCat?.parentId ? initialCat.id : "");
  const [transferTo, setTransferTo] = useState(initial?.transferToAccountId ?? "");
  // Cross-currency transfer: the destination amount, "" = follow the FX-suggested value.
  // Both the Rate and Target-amount fields write through to it; reset when either account
  // changes so the suggestion re-derives in the new destination currency.
  const [destOverride, setDestOverride] = useState<string | null>(
    initial?.transferToAmount !== undefined ? String(initial.transferToAmount) : null,
  );
  const [note, setNote] = useState(initial?.note ?? "");
  const [excludeFromBalance, setExcludeFromBalance] = useState(initial?.excludeFromBalance ?? false);

  // Stored category = the most specific chosen (sub if set, else parent).
  const leafCategoryId = subCat || parentCat || undefined;

  const selectAccount = (id: string): void => {
    setAccountId(id);
    const acc = state.accounts.find((a) => a.id === id);
    // Default the owner to the account's, but never undo a split the user has set up.
    if (acc && personId !== SPLIT) setPersonId(acc.personId);
    setDestOverride(null); // the source currency may have changed → re-suggest the target
    // A typed rate or statement charge stays valid on another account in the SAME currency
    // (moving a payment between two USD cards); only a different currency re-suggests it.
    if (acc?.currency !== currency) {
      setChargedOverride(null);
      setRateOverride(null);
    }
  };
  // Leaving a foreign payment (back to the account's currency, or to a transfer) keeps the
  // money that actually moved: the amount becomes what the account was charged, rather than
  // the merchant's number silently relabelled in the account's currency (AED 150 → USD 150).
  const toAccountCurrency = (): void => {
    if (isForeign && fx.charged !== null) setAmount(fx.shownCharge);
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

  const amountNum = Number(amount);
  const round = (n: number, dp: number): string => String(Math.round(n * 10 ** dp) / 10 ** dp);

  // --- Paid in another currency (income/expense only; transfers have their own target amount) ---
  const paidIn = type !== "transfer" && payCcy ? payCcy : currency;
  const isForeign = paidIn !== currency;
  // Live rate: 1 paid-currency unit = ? account-currency units (null when no rate is known).
  const liveRate = isForeign ? tryConvert({ amount: 1, currency: paidIn }, currency, state.fx) : null;
  // Rate and charge, either of which the user may fix (see fxEntry).
  const fx = fxEntry({ amount, rateOverride, chargedOverride, liveRate });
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
  const isSplit = type !== "transfer" && personId === SPLIT;
  const ownerOptions = [
    ...peopleChoices(state, personId === SPLIT ? undefined : personId),
    ...(people.length >= 2 || isSplit ? [{ value: SPLIT, label: "Split between…" }] : []),
  ];
  // --- Cross-currency transfer: destination amount + conversion rate, prefilled from FX ---
  const dest = state.accounts.find((a) => a.id === transferTo);
  const isCrossCurrency = type === "transfer" && !!dest && dest.currency !== currency;
  // Live rate: 1 source-unit = ? dest-units (null when no rate is available).
  const fxRate = isCrossCurrency && dest ? tryConvert({ amount: 1, currency }, dest.currency, state.fx) : null;
  // While the user hasn't overridden it, the target is source × the live rate.
  const suggestedDest =
    isCrossCurrency && fxRate !== null && Number.isFinite(amountNum) && amountNum > 0 ? amountNum * fxRate : null;
  const shownDest = destOverride ?? (suggestedDest !== null ? round(suggestedDest, 2) : "");
  const destNum = Number(shownDest);
  const shownRate =
    Number.isFinite(amountNum) && amountNum > 0 && Number.isFinite(destNum) && destNum > 0
      ? round(destNum / amountNum, 6)
      : fxRate !== null
        ? round(fxRate, 6)
        : "";
  const canSave =
    accountId !== "" &&
    date !== "" && // a transaction must be dated (the date field holds a partial silently)
    amount.trim() !== "" &&
    Number.isFinite(amountNum) && // rejects "", Infinity, NaN ("1e999", "1.2.3")
    amountNum > 0 &&
    (type !== "transfer" || (transferTo !== "" && transferTo !== accountId)) &&
    // A cross-currency transfer must have a positive destination amount.
    (!isCrossCurrency || (Number.isFinite(destNum) && destNum > 0)) &&
    // Paid in another currency: the account's charge is what moves its balance, so it's required.
    posted !== null &&
    // A split needs at least two people (one person is just an owner).
    (!isSplit || members.length >= 2);
  const save = (): void => {
    if (!canSave || !posted) return;
    onSave({
      id: initial?.id ?? newId(),
      date,
      type,
      accountId,
      // Transfers aren't owned by a person (they net across accounts), so we
      // don't carry a hidden personId that would leak into per-person filters.
      personId: type === "transfer" || isSplit ? SHARED : personId,
      sharedWith: isSplit ? [...members].sort() : undefined,
      // `amount`/`currency` are always the ACCOUNT's side; a foreign payment adds what was paid.
      ...posted!,
      categoryId: type === "transfer" ? undefined : leafCategoryId,
      transferToAccountId: type === "transfer" ? transferTo || undefined : undefined,
      // Cross-currency: store the exact destination amount so the credit bypasses FX.
      transferToAmount: isCrossCurrency ? destNum : undefined,
      note: note || undefined,
      // Reporting-only (historical) transactions don't move account balances.
      // Not applicable to transfers.
      excludeFromBalance: type !== "transfer" && excludeFromBalance ? true : undefined,
      // The MIRROR flag (in balance, out of income/expense reports) is set
      // programmatically by FD settlement and has NO form field — preserve it on
      // edit so a plain re-save can't silently drop it and turn the settled corpus
      // back into "income" (which there's then no UI path to undo).
      excludeFromReports: initial?.excludeFromReports || undefined,
      updatedAt: new Date().toISOString(),
    });
  };

  if (state.accounts.length === 0) {
    return (
      <Modal title="No accounts yet" onClose={onClose}>
        <p className="text-sm text-slate-600">Add an account in the Accounts tab first.</p>
      </Modal>
    );
  }

  return (
    <Modal title={initial ? "Edit transaction" : "Add transaction"} onClose={onClose} wide>
      <div className="space-y-3">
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
            options={TYPE_OPTIONS}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <TextInput value={date} onChange={setDate} type="date" />
          </Field>
          <Field label={`Amount (${paidIn})`}>
            <NumberInput value={amount} onChange={setAmount} placeholder="0.00" />
          </Field>
        </div>
        <Field label="Account">
          <Select value={accountId} onChange={selectAccount} options={accountOptions(state, accountId)} />
        </Field>
        {type !== "transfer" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Paid in" hint={isForeign ? undefined : "Change it if the merchant charged another currency."}>
              <Select
                value={isForeign ? paidIn : ""}
                onChange={(v) => {
                  if (v === "") return toAccountCurrency();
                  setPayCcy(v);
                  setChargedOverride(null); // re-suggest the charge for the new currency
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
                    liveRate === null && rateOverride === null && chargedOverride === null
                      ? `No live ${paidIn}→${currency} rate: enter the rate, or the amount from your statement.`
                      : rateOverride === null && chargedOverride === null
                        ? "From the live rate. Banks usually differ a little: enter your bank's rate above, or the exact amount here."
                        : "Edit the rate or this amount; the other follows."
                  }
                >
                  <NumberInput
                    value={fx.shownCharge}
                    onChange={(v) => {
                      setChargedOverride(v);
                      setRateOverride(null); // the rate now follows the charge
                    }}
                    placeholder="amount charged"
                  />
                </Field>
                {fx.warning && liveRate !== null && (
                  <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800" role="status">
                    {fx.warning === "inverted"
                      ? `This looks like the rate the other way round (${paidIn} per ${currency}). Here 1 ${paidIn} is about ${formatRate(liveRate)} ${currency}.`
                      : `This is far from today's rate (1 ${paidIn} ≈ ${formatRate(liveRate)} ${currency}). Check it before saving.`}
                  </p>
                )}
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
                  setDestOverride(null); // re-suggest the target in the new destination currency
                }}
                options={[{ value: "", label: "Select destination…" }, ...transferTargets]}
              />
            </Field>
            {isCrossCurrency && dest && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={`Rate (1 ${currency} = ? ${dest.currency})`} hint="Prefilled from live FX; edit either field.">
                  <NumberInput
                    value={shownRate}
                    onChange={(v) => {
                      const r = Number(v);
                      setDestOverride(
                        v.trim() !== "" && Number.isFinite(r) && Number.isFinite(amountNum) && amountNum > 0
                          ? round(amountNum * r, 2)
                          : "",
                      );
                    }}
                    placeholder="rate"
                  />
                </Field>
                <Field label={`Target amount (${dest.currency})`}>
                  <NumberInput value={shownDest} onChange={setDestOverride} placeholder="amount received" />
                </Field>
              </div>
            )}
          </>
        ) : (
          <>
            <Field label="Person">
              <Select value={personId} onChange={setPersonId} options={ownerOptions} />
            </Field>
            {isSplit && (
              <div>
                <span className="mb-1 block text-xs font-medium text-slate-500">Split equally between</span>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Split equally between">
                  {people.map((p) => {
                    const on = members.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setMembers((m) => (on ? m.filter((x) => x !== p.id) : [...m, p.id]))}
                        className={`min-h-10 rounded-full border px-4 text-sm font-medium transition ${
                          on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-600"
                        }`}
                      >
                        {p.name}
                      </button>
                    );
                  })}
                </div>
                <span className={`mt-1 block text-xs ${members.length >= 2 ? "text-slate-400" : "text-amber-700"}`}>
                  {members.length >= 2
                    ? `Each pays ${Number.isFinite(amountNum) && amountNum > 0 ? formatMoney(amountNum / members.length, paidIn) : "an equal share"}.`
                    : "Pick at least two people."}
                </span>
              </div>
            )}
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
        {type !== "transfer" && (
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={excludeFromBalance}
              onChange={(e) => setExcludeFromBalance(e.target.checked)}
            />
            <span>
              For reporting only — don't change account balance
              <span className="block text-xs text-slate-400">
                Use for past/imported transactions already reflected in your current balance, so
                they don't double-count against net worth. They still appear in income/expense
                totals.
              </span>
            </span>
          </label>
        )}
        <div className="flex items-center justify-between pt-2">
          {onDelete ? (
            <Button variant="danger" onClick={onDelete}>
              Delete
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} disabled={!canSave}>
              Save
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
