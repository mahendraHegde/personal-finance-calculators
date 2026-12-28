// Import historical investments from a broker / mutual-fund CSV. Everything runs
// in the browser. Flow: account, then file → map columns/actions → REVIEW what each
// holding becomes, answer what only the person can, and see every balance it moves → apply.
// The merge/dedup logic is the pure engine in domain/import/holdings and the review is
// ImportHoldingsReview; this is the steps and the mapping.

import { useMemo, useRef, useState } from "react";
import { todayIso } from "../../../lib/util/format";
import { dateOrder, hasDecimalComma, parseImportNumber, pick, tidyNumbers } from "../domain/import/common";
import { guessHoldingColumns, type ImportFile } from "../domain/import/layout";
import {
  guessAction,
  planImport,
  rowCells,
  toCanonicalRows,
  changesSomething,
  withoutHoldings,
  type ActionMap,
  type ActionRows,
  type AlikeChoice,
  type CanonicalRow,
  type ColumnMap,
  type ImportPlan,
  type MineChoice,
  type RowAction,
  type SkippedRow,
} from "../domain/import/holdings";
import { usePortfolio } from "../state/context";
import type { CurrencyCode } from "../../../lib/money/currency";
import type { AssetClass, ID, Owner } from "../model/types";
import { Button, Field, Modal, Select, Stepper, type DialogHandle } from "./components";
import { AccountForm } from "./Accounts";
import { useNavigate } from "./navigation";
import { DateOrder, FileChoice, HeaderLine, NumberStyle, StatusChoice } from "./ImportFile";
import { ColumnMapGrid, SkippedRowsPanel, UndoneLines, type ColumnSpec } from "./ImportShared";
import { HoldingsReview } from "./ImportHoldingsReview";
import { afterHoldingsImport, payoutsStopped, rowText, whatIsMissing } from "./holdings-review";
import { importEffect, notSaved } from "./import-figures";
import { failedText } from "./use-saving";
import { layoutKey, recallLayout, rememberLayout, skippedStatuses, statusesToKeep, type Layout } from "./import-layouts";
import { UNDO_LIMITS, undoneText } from "./import-undo";
import { useBackButton } from "./use-back-button";
import { useStepTop } from "./use-step-top";
import { useSettled } from "./use-settled";
import { accountLabelById, canHoldHoldings, CURRENCY_CHOICES, holdingAccountOptions, ownerLabel, personOptions, plural } from "./helpers";

const ASSET_CLASS_OPTS: Array<{ value: AssetClass; label: string }> = [
  { value: "equity", label: "Equity / ETF" },
  { value: "debt", label: "Debt / bonds" },
  { value: "crypto", label: "Crypto" },
  { value: "gold", label: "Gold" },
  { value: "realestate", label: "Real estate" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

const ACTION_OPTS: Array<{ value: RowAction; label: string; hint?: string }> = [
  { value: "buy", label: "Buy" },
  { value: "sell", label: "Sell" },
  { value: "dividend", label: "Dividend" },
  {
    value: "reinvest",
    label: "Dividend, reinvested",
    hint: "A dividend that bought more units, in one row. Saved as two entries: the dividend, and a buy of the same amount. What you invested goes up by it, the gain stays right, and nothing is left to go into a linked account.",
  },
  {
    value: "free",
    label: "Units at no cost",
    hint: "A split or bonus shares: the units it added, with nothing paid. 100 units and a split that adds 150 make 250, and what you invested stays the same.",
  },
  { value: "cancel-buy", label: "Cancelled buy" },
  { value: "cancel-sell", label: "Cancelled sale" },
  { value: "ignore", label: "Ignore" },
];

const ABOUT =
  "Reads your buys, sales and dividends from a CSV file and adds them to your holdings, so you don't type them. The app then knows your units, cost and gain. You see what changes for each holding before anything is saved, and rows that are here already are left out.";

/** "No account", picked on purpose; an account not chosen yet is null. */
const NO_ACCOUNT = "";
/** Not an account id: opens the form to add one. */
const ADD_ACCOUNT = "__add__";

/** "Which column is which" for a broker/fund export — rendered by the shared grid. */
const HOLDING_COLUMN_SPECS: Array<ColumnSpec<keyof ColumnMap>> = [
  { key: "date", label: "Date *", hint: "When the transaction happened." },
  { key: "action", label: "Type / action", hint: "What the row is: buy, sell, dividend… (matched below). Without one, a quantity below 0 is a sale." },
  { key: "symbol", label: "Security / symbol *", hint: "The stock ticker or fund name. Rows are grouped into holdings by this." },
  { key: "name", label: "Name (optional)", hint: "A friendlier display name, if your file has one." },
  { key: "units", label: "Units / quantity", hint: "Shares or fund units transacted." },
  { key: "price", label: "Price / NAV", hint: "Price per share/unit." },
  { key: "amount", label: "Amount", hint: "Total money for the row. Needed if there's no price." },
  { key: "fee", label: "Fee (optional)", hint: "Brokerage/commission/tax on the row." },
  { key: "fee2", label: "Second fee (optional)", hint: "Another fee column. The two are added." },
  { key: "currency", label: "Currency (optional)", hint: "3-letter code (USD, INR). Rows in another currency than their holding are left out." },
  { key: "ref", label: "Order / reference id (optional)", hint: "Helps detect duplicates on re-import." },
  { key: "assetType", label: "Security type (optional)", hint: "e.g. Equity, Bond. Used to guess each new holding's type." },
  { key: "status", label: "Status (optional)", hint: "Whether an order was carried out. Rejected ones are left out." },
];
const NO_COLUMNS: Record<keyof ColumnMap, string> = {
  date: "", action: "", symbol: "", name: "", units: "", price: "", amount: "", fee: "", fee2: "", currency: "", ref: "", assetType: "", status: "",
};

type Step = "upload" | "map" | "review";
const TITLE = "Import a broker or fund file";

export function ImportHoldings({ onClose }: { onClose: () => void }) {
  const { state, store } = usePortfolio();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("upload");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [file, setFile] = useState<ImportFile | null>(null);
  const fileName = file?.name ?? "";
  // Set once the import is applied: the result + the undo-batch id (null = nothing new).
  const [done, setDone] = useState<{ holdings: number; events: number; removed: number; linked: number; batchId: string | null } | null>(null);
  // The account is picked in advance only when there is no other it could be: one brokerage account.
  // Null: not chosen yet, which "No account" isn't.
  const [accountId, setAccountId] = useState<string | null>(() => {
    const brokers = state.accounts.filter((a) => a.type === "brokerage" && !a.archived);
    if (brokers.length === 1) return brokers[0]!.id;
    return state.accounts.some((a) => canHoldHoldings(a) && !a.archived) ? null : NO_ACCOUNT;
  });
  const account = accountId ? state.accounts.find((a) => a.id === accountId) : undefined;
  const [addingAccount, setAddingAccount] = useState(false);
  // The owner and the currency follow the account until the person picks others.
  const [ownerPick, setOwnerPick] = useState<Owner | null>(null);
  const personId: Owner = ownerPick ?? account?.personId ?? state.people[0]?.id ?? "shared";
  const [assetClass, setAssetClass] = useState<AssetClass>("equity");
  const [currencyPick, setCurrencyPick] = useState<CurrencyCode | null>(null);
  // Null when neither the account nor the person says one: the review then asks (BUG-85).
  const currency: CurrencyCode | null = currencyPick ?? account?.currency ?? null;
  const [exchange, setExchange] = useState(""); // Google Finance exchange prefix (e.g. NSE), "" = US/as-is
  /** Said by the person: the day comes first, a comma is the decimal mark, statuses left out. */
  const [saidDayFirst, setSaidDayFirst] = useState<boolean | null>(null);
  const [saidComma, setSaidComma] = useState<boolean | null>(null);
  const [saidStatus, setSaidStatus] = useState<ReadonlySet<string> | null>(null);
  /** How this account's last file with these columns was read, on this device. */
  const [last, setLast] = useState<Layout | null>(null);
  /** It is read like that one, and nobody has looked at the columns since. */
  const [asLast, setAsLast] = useState(false);

  // Column → header mappings ("" = unmapped).
  const [col, setCol] = useState(NO_COLUMNS);
  const [actions, setActions] = useState<ActionMap>({});
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  // Per-symbol (UPPER) asset-class overrides for NEW holdings, edited in the review step.
  const [classOverrides, setClassOverrides] = useState<Record<string, AssetClass>>({});
  // The review's answers, and the holdings unticked there (`PlannedHolding.key`).
  const [mineChoices, setMineChoices] = useState<Record<string, MineChoice>>({});
  const [currencyChoices, setCurrencyChoices] = useState<Record<string, CurrencyCode>>({});
  const [alikeChoices, setAlikeChoices] = useState<Record<string, AlikeChoice>>({});
  /** Rows that would be left out, ticked to import after all (`LeftRow.id`). */
  const [anyway, setAnyway] = useState<ReadonlySet<string>>(new Set());
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [showIgnored, setShowIgnored] = useState(false);

  const body = useRef<HTMLDivElement>(null);
  const dialog = useRef<DialogHandle>(null);

  /** The answers about these holdings: "replace or add", and which rows are entries already here. */
  const forgetFor = (ids: readonly (ID | null)[]): void => {
    const rest = <T,>(m: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(m).filter(([k]) => !ids.includes(k)));
    setMineChoices(rest);
    setAlikeChoices(rest);
  };
  /** Another account or file is another review: nothing answered for the old one carries over. */
  const forgetAnswers = (): void => {
    setOverrides({});
    setClassOverrides({});
    setMineChoices({});
    setCurrencyChoices({});
    setAlikeChoices({});
    setAnyway(new Set());
    setLeftOut(new Set());
  };

  /** Read `f`, a file for the account `into`, as the last one like it was read, or by its own names. */
  const read = (f: ImportFile, into: string | null): void => {
    const known = into === null ? undefined : recallLayout(layoutKey("broker", into, f.table.headers), f.table.headers);
    setLast(known ?? null);
    setAsLast(known !== undefined);
    setCol({ ...NO_COLUMNS, ...(known?.col ?? guessHoldingColumns(f)) });
    setSaidDayFirst(null);
    setSaidComma(null);
    setSaidStatus(null);
    setActions({ ...(known?.actions as ActionMap | undefined) }); // a new file may have other action values
    forgetAnswers();
  };
  const open = (f: ImportFile): void => {
    setFile(f);
    read(f, accountId);
  };
  const intoAccount = (id: string | null): void => {
    setAccountId(id);
    setOwnerPick(null);
    setCurrencyPick(null);
    // Which holdings the rows match depends on the account, and so does the file it is like.
    if (file) read(file, id);
    else forgetAnswers();
  };

  const today = todayIso();
  const maxDate = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  const dates = useMemo(() => (file?.table.rows ?? []).map((r) => (r[col.date] ?? "").trim()).filter((v) => v !== ""), [file, col.date]);
  const order = useMemo(() => dateOrder(dates, today), [dates, today]);
  const dayFirst = saidDayFirst ?? (order.sure ? undefined : last?.dayFirst) ?? order.dayFirst;
  /** Both ways of reading the dates make sense: the person has to say. */
  const datesOpen = saidDayFirst === null && !order.sure && last?.dayFirst === undefined;
  const numbers = useMemo(() => [col.price, col.amount, col.units, col.fee, col.fee2].filter((c) => c !== ""), [col.price, col.amount, col.units, col.fee, col.fee2]);
  const commaFound = useMemo(() => !!file && hasDecimalComma(file.table, numbers), [file, numbers]);
  /** The numbers of this file go first: the last one can have had none that say it. */
  const commaKnown = saidComma ?? commaFound ?? last?.comma;
  const comma = commaKnown ?? false;
  /** The file with its numbers written the plain way. Everything below reads this one. */
  const table = useMemo(() => (file ? tidyNumbers(file.table, numbers, comma) : null), [file, numbers, comma]);
  const statuses = useMemo(() => {
    const counts = Object.create(null) as Record<string, number>; // a value can be "constructor"
    if (table && col.status) for (const r of table.rows) if (r[col.status]) counts[r[col.status]!] = (counts[r[col.status]!] ?? 0) + 1;
    return counts;
  }, [table, col.status]);
  const skipStatus = useMemo(() => saidStatus ?? skippedStatuses(Object.keys(statuses), last), [saidStatus, statuses, last]);

  // Distinct raw values in the chosen action column, how many rows each covers, and what those rows
  // have: a "rejected" purchase with a quantity below 0 takes an earlier one back, while one above 0
  // was never carried out.
  const { actionCounts, guesses } = useMemo(() => {
    const counts = new Map<string, number>();
    const has = new Map<string, Required<ActionRows>>();
    if (table && col.action) {
      for (const r of table.rows) {
        const v = (r[col.action] ?? "").trim();
        if (!v) continue;
        counts.set(v, (counts.get(v) ?? 0) + 1);
        const units = parseImportNumber(r[col.units] ?? "");
        const n = units ?? parseImportNumber(r[col.amount] ?? "");
        const was = has.get(v) ?? { negative: false, units: false, empty: true };
        if (n) has.set(v, { negative: n < 0 && (was.empty || was.negative), units: was.units || !!units, empty: false });
        else has.set(v, was);
      }
    }
    return { actionCounts: counts, guesses: new Map([...counts.keys()].map((v) => [v, guessAction(v, has.get(v))])) };
  }, [table, col.action, col.units, col.amount]);
  /** What a value means: as said, else as guessed. Undefined: the person has to say. */
  const meaning = (v: string): RowAction | undefined => pick(actions, v.toLowerCase()) ?? guesses.get(v) ?? undefined;

  const columnMap: ColumnMap | null = useMemo(() => {
    if (!col.date || !col.symbol) return null;
    if (!col.action && !col.units) return null; // nothing says what a row is
    if (!col.amount && !(col.units && col.price)) return null; // need value: amount, or units×price
    const m: ColumnMap = { date: col.date, symbol: col.symbol };
    if (col.action) m.action = col.action;
    if (col.name) m.name = col.name;
    if (col.units) m.units = col.units;
    if (col.price) m.price = col.price;
    if (col.amount) m.amount = col.amount;
    if (col.fee) m.fee = col.fee;
    if (col.fee2) m.fee2 = col.fee2;
    if (col.currency) m.currency = col.currency;
    if (col.ref) m.ref = col.ref;
    if (col.assetType) m.assetType = col.assetType;
    if (col.status) m.status = col.status;
    return m;
  }, [col]);

  // The map the ENGINE uses must equal what the UI shows (`meaning`): an untouched value is applied
  // as its guess too, otherwise the preview shows "Buy" but the row is silently skipped.
  const effectiveActions = useMemo(() => {
    const m: ActionMap = { ...actions };
    for (const [v, g] of guesses) if (g !== null && pick(m, v.toLowerCase()) === undefined) m[v.toLowerCase()] = g;
    return m;
  }, [actions, guesses]);
  const unknown = [...guesses.keys()].filter((v) => meaning(v) === undefined);
  /** Nothing about how to read the file is still open. */
  const readable = columnMap !== null && !datesOpen && unknown.length === 0;
  /** Buys and sales told by the sign of the quantity, in a file without a column for them. */
  const signs = useMemo(() => {
    if (!table || col.action || !col.units) return null;
    const n = table.rows.map((r) => parseImportNumber(r[col.units] ?? "") ?? 0);
    return { buys: n.filter((x) => x > 0).length, sales: n.filter((x) => x < 0).length };
  }, [table, col.action, col.units]);

  // Only parse/plan on the review step: a 10k+ row file would otherwise re-run the
  // whole pipeline on every column/action toggle in the mapping step.
  const canonical = useMemo(
    () =>
      step === "review" && table && columnMap
        ? toCanonicalRows(table, columnMap, effectiveActions, { dayFirst, maxDate, skipStatus, defaultCurrency: currency ?? undefined })
        : { rows: [] as CanonicalRow[], skipped: 0, skippedRows: [] as SkippedRow[], voided: [] as CanonicalRow[] },
    [step, table, columnMap, effectiveActions, dayFirst, maxDate, skipStatus, currency],
  );

  const plan: ImportPlan | null = useMemo(() => {
    if (canonical.rows.length + canonical.voided.length === 0) return null;
    return planImport(canonical.rows, {
      targetAccountId: accountId ?? NO_ACCOUNT,
      targetPersonId: personId,
      defaultAssetClass: assetClass,
      defaultCurrency: currency,
      holdings: state.holdings,
      events: state.holdingEvents,
      accounts: state.accounts,
      voided: canonical.voided,
      matchOverrides: overrides,
      assetClassOverrides: classOverrides,
      mineChoices,
      currencyChoices,
      alikeChoices,
      anyway,
      deletions: state.settings.deletions,
      googleFinanceExchange: exchange,
      asOf: today,
    });
  }, [canonical, accountId, personId, assetClass, currency, overrides, classOverrides, mineChoices, currencyChoices, alikeChoices, anyway, exchange, today, state.holdings, state.holdingEvents, state.accounts, state.settings.deletions]);
  const holdingsById = useMemo(() => new Map(state.holdings.map((h) => [h.id, h])), [state.holdings]);
  const chosen = useMemo(() => (plan ? withoutHoldings(plan, leftOut) : null), [plan, leftOut]);
  const missing = chosen ? whatIsMissing(chosen) : null;
  const skippedRows = useMemo(
    () =>
      plan && plan.skippedRows.length > 0 && table && columnMap
        ? canonical.skippedRows
            .concat(plan.skippedRows.map((s) => ({ ...s, cells: rowCells(table.rows[s.row - 1]!, columnMap) })))
            .sort((a, b) => a.row - b.row)
        : canonical.skippedRows,
    [canonical.skippedRows, plan, table, columnMap],
  );

  // The balances add up every entry, twice: once per review, when the answers have settled.
  const choices = JSON.stringify([state.version, step, accountId, personId, currency, overrides, classOverrides, mineChoices, currencyChoices, alikeChoices, [...anyway], [...leftOut]]);
  const settled = useSettled(choices) === choices;
  const figures = useMemo(() => {
    if (!settled || !chosen || missing !== null) return null;
    const after = afterHoldingsImport(state, chosen, new Date().toISOString());
    return { effect: importEffect(state, after, today), payouts: payoutsStopped(state, after, chosen, today) };
  }, [settled, chosen, missing, state, today]);

  const apply = async (): Promise<void> => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const res = await store.applyImport(chosen, { label: fileName || "CSV import" });
      if (file) {
        rememberLayout(layoutKey("broker", accountId ?? NO_ACCOUNT, file.table.headers), { col, comma: commaKnown, actions, status: statusesToKeep(Object.keys(statuses), skipStatus, last), dayFirst: order.sure ? last?.dayFirst : dayFirst });
      }
      // Show a result screen with an Undo option rather than closing immediately.
      setDone({ holdings: res.holdings, events: res.events, removed: res.removed, linked: res.linked, batchId: res.batch?.id ?? null });
    } catch (e) {
      setError(notSaved(e));
      body.current?.scrollIntoView({ block: "start" });
    } finally {
      setBusy(false);
    }
  };

  /** What the undo did, and what stayed and why. */
  const [undone, setUndone] = useState<string[] | null>(null);
  const justCame = useStepTop(body, undone ? "undone" : done ? "done" : step);

  const undo = async (): Promise<void> => {
    if (!done?.batchId) return;
    setBusy(true);
    setError(null);
    try {
      setUndone(undoneText(await store.undoImportBatch(done.batchId)));
    } catch (e) {
      setError(failedText(e, "The import wasn't undone"));
    } finally {
      setBusy(false);
    }
  };

  /** Back to how the file is read. What was answered was about the rows as they were read. */
  const readAgain = (): void => {
    forgetAnswers();
    setAsLast(false);
    setStep("map");
  };
  /** One step back: the Back button of a step, and the phone's own. */
  const back = (): void => {
    if (addingAccount) setAddingAccount(false);
    else if (busy || done || step === "upload") dialog.current?.close();
    else if (step === "map") setStep("upload");
    else readAgain();
  };
  useBackButton(back);

  // The wizard stays as it is under the form: the account just added is the one picked.
  if (addingAccount) return <AccountForm onClose={() => setAddingAccount(false)} onSaved={(a) => intoAccount(a.id)} />;

  if (undone) {
    return (
      <Modal ref={dialog} title={TITLE} onClose={onClose} waits={justCame}>
        <div ref={body} tabIndex={-1} className="scroll-mt-20 space-y-3 outline-none">
          <UndoneLines lines={undone} />
          <div className="flex justify-end">
            <Button className="min-h-11" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  // Post-apply result screen: offers an immediate, precise Undo.
  if (done) {
    const nothingNew = done.batchId === null;
    const onlyAnswers = done.holdings + done.events + done.removed === 0;
    return (
      <Modal ref={dialog} title={TITLE} onClose={onClose} leave={busy ? "busy" : undefined} waits={justCame} wide>
        <div ref={body} tabIndex={-1} className="scroll-mt-20 space-y-4 py-2 text-center outline-none">
          {nothingNew ? (
            <p className="text-sm text-slate-600">Nothing was added: every transaction in this file is already in your holdings.</p>
          ) : (
            <>
              <p className="text-base font-medium text-slate-800">
                {onlyAnswers ? (
                  "Your answers are saved. No transaction was added, and the next import of this file won't ask again."
                ) : (
                  <>
                    Imported {plural(done.events, "transaction")}
                    {done.holdings > 0 ? `, with ${plural(done.holdings, "new holding")}` : ""}.
                    {done.removed > 0 ? ` ${done.removed} of your entries ${done.removed === 1 ? "was" : "were"} taken out.` : ""}
                    {done.linked > 0 ? ` ${plural(done.linked, "row")} of the file ${done.linked === 1 ? "is" : "are"} kept as the same as what you had.` : ""}
                  </>
                )}
              </p>
              <p className="mx-auto max-w-md text-xs text-slate-500">
                <b>Undo</b> removes what this import added{done.removed > 0 ? " and puts back what it took out" : ""}. Your other holdings and entries stay as they are. You can also
                undo it later on this device, in Settings, Import history ({UNDO_LIMITS}).
              </p>
            </>
          )}
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}
          <div className="flex justify-center gap-2">
            {done.batchId && !nothingNew && (
              <Button variant="danger" className="min-h-11" disabled={busy} onClick={() => void undo()}>
                {busy ? "Undoing…" : "Undo this import"}
              </Button>
            )}
            <Button className="min-h-11" disabled={busy} onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  const currencyOptions = [
    ...(currency === null ? [{ value: "", label: "Choose…" }] : []),
    ...[...new Set([...CURRENCY_CHOICES, ...(currency ? [currency] : [])])].sort().map((c) => ({ value: c, label: c })),
  ];
  const nothingToImport = !plan || plan.holdings.length + plan.ambiguous.length === 0;
  const adds = chosen?.totals.newEvents ?? 0;
  const takesOut = chosen?.totals.removedEvents ?? 0;
  const changes = chosen?.holdings.some(changesSomething) ?? false;

  return (
    <Modal
      ref={dialog}
      title={TITLE}
      info={ABOUT}
      onClose={onClose}
      leave={busy ? "busy" : table ? "Leave this import? Nothing has been imported yet, and what you matched and answered here isn't kept." : undefined}
      waits={justCame}
      wide
    >
      {/* 44 px: what a finger can hit. */}
      <div ref={body} tabIndex={-1} className="scroll-mt-20 space-y-4 outline-none [&_select]:min-h-11">
        <Stepper steps={["File", "Columns", "Review"]} current={step === "upload" ? 0 : step === "map" ? 1 : 2} />
        {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}

        {step === "upload" && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              Bring in your buys, sales and dividends from a CSV file: the history downloaded from your broker or fund, or your own sheet saved as CSV. The file is read on this device.
              What you import is saved with the rest of your data, so with sync on it also goes to your own Google Drive.
            </p>
            <Field
              label="Into which account?"
              info="The account these holdings sit in, usually your broker. A row goes into a holding you already have in that account when the ticker or the name is the same, and makes a new holding otherwise. The same security in another account is left alone."
              hint={accountId === null ? "Choose one to continue." : undefined}
            >
              <Select
                value={accountId ?? "?"}
                onChange={(v) => {
                  if (v === ADD_ACCOUNT) setAddingAccount(true);
                  else intoAccount(v === "?" ? null : v);
                }}
                options={[
                  ...(accountId === null ? [{ value: "?", label: "Choose…" }] : []),
                  ...holdingAccountOptions(state, accountId ?? undefined),
                  { value: NO_ACCOUNT, label: "No account" },
                  { value: ADD_ACCOUNT, label: "➕ Add an account" },
                ]}
              />
            </Field>
            <details className="rounded-lg border border-slate-200 px-3 text-sm text-slate-600">
              <summary className="flex min-h-11 cursor-pointer items-center text-blue-600">Where do I get this file?</summary>
              <p className="pb-3 text-xs">
                On the website of your broker or fund (its phone app often can't do it), look for Reports, Statements, Tradebook or Transaction history. Choose the whole time you have been
                buying, and download it as <b>CSV</b>, with one line per buy, sale or dividend. A list of what you hold today isn't enough: it has no buys. If it only offers Excel, open that
                file and save it as CSV, or copy its cells and paste them below. A PDF can't be read.
              </p>
            </details>
            <FileChoice file={file} onFile={open} />
            <p className="text-xs text-slate-500">
              Did an earlier import go wrong?{" "}
              <button type="button" className="min-h-11 text-blue-600" onClick={() => navigate("settings")}>
                Undo it in Settings
              </button>
              , under Import history: {UNDO_LIMITS}, on the device you imported on.
            </p>
            <div className="space-y-3 rounded-lg border border-slate-200 p-3">
              <p className="text-xs font-medium text-slate-600">For new holdings</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Owner" hint={account && ownerPick === null ? "The account's owner." : undefined}>
                  <Select value={personId} onChange={(v) => setOwnerPick(v)} options={personOptions(state, true, personId)} />
                </Field>
                <Field label="Type" hint="When the file doesn't say. You can change it per holding on the review.">
                  <Select value={assetClass} onChange={(v) => setAssetClass(v as AssetClass)} options={ASSET_CLASS_OPTS} />
                </Field>
                <Field
                  label="Currency"
                  hint={
                    currency === null
                      ? "Only needed when the file doesn't state one. The review asks if it is."
                      : currencyPick === null
                        ? "The account's. Used only when the file doesn't state one."
                        : "Used only when the file doesn't state one."
                  }
                >
                  <Select value={currency ?? ""} onChange={(v) => setCurrencyPick(v || null)} options={currencyOptions} />
                </Field>
                <Field label="Stock exchange" hint='For live prices: with NSE, "INFY" becomes "NSE:INFY". Leave it at none for US tickers.'>
                  <Select
                    value={exchange}
                    onChange={setExchange}
                    options={[
                      { value: "", label: "None (US tickers: VOO, AAPL)" },
                      { value: "NSE", label: "NSE (India)" },
                      { value: "BSE", label: "BSE (India)" },
                      { value: "NASDAQ", label: "NASDAQ" },
                      { value: "NYSE", label: "NYSE" },
                      { value: "LON", label: "LON (London)" },
                    ]}
                  />
                </Field>
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                className="min-h-11"
                disabled={!file || accountId === null}
                onClick={() => {
                  // Nothing to look at when the file reads as the last one did and nothing in it is new.
                  if (asLast && readable) return setStep("review");
                  setAsLast(false);
                  setStep("map");
                }}
              >
                Next
              </Button>
            </div>
          </div>
        )}

        {step === "map" && file && table && (
          <div className="space-y-3">
            <div className="rounded-lg bg-blue-50 p-3 text-sm text-slate-600">
              <p className="font-medium text-slate-700">Tell us which column in your file is which.</p>
              <p className="mt-1 text-xs text-slate-500">
                They are guessed from the column names. Check the two marked <b>*</b> and fix any that look wrong.
                "Security" is the stock or fund the rows are grouped by. "Type" is what each row did (buy, sell, etc.).
              </p>
            </div>
            {(file.header !== 0 || !columnMap) && <HeaderLine file={file} onFile={open} />}
            <ColumnMapGrid
              specs={HOLDING_COLUMN_SPECS}
              table={file.table}
              value={col}
              onChange={(key, v) => {
                setCol((c) => ({ ...c, [key]: v }));
                forgetAnswers(); // other columns are other rows
                if (key === "action") setActions({});
                if (key === "date") setSaidDayFirst(null);
                if (key === "status") setSaidStatus(null);
              }}
            />
            {!columnMap && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
                To continue, map <b>Date</b>, <b>Security</b>, <b>Type</b> (or <b>Units</b>, when the file has no type), and either an <b>Amount</b> column or both{" "}
                <b>Units</b> and <b>Price</b>.
              </p>
            )}
            {datesOpen && <DateOrder samples={dates} dayFirst={null} onChange={setSaidDayFirst} />}
            <div className="grid gap-3 sm:grid-cols-2">
              {!datesOpen && <DateOrder samples={dates} dayFirst={dayFirst} onChange={setSaidDayFirst} />}
              {(col.price || col.amount) && <NumberStyle file={file.table} read={table} column={col.price || col.amount} comma={comma} onChange={setSaidComma} />}
            </div>
            {col.status && <StatusChoice counts={statuses} skipped={skipStatus} onChange={setSaidStatus} />}
            {signs && columnMap && (
              <p className={`rounded-md px-3 py-2 text-xs ${signs.sales === 0 ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-600"}`}>
                No type column is chosen, so the quantity decides: {plural(signs.buys, "row")} above 0 {signs.buys === 1 ? "is a buy" : "are buys"} and {signs.sales} below 0{" "}
                {signs.sales === 1 ? "is a sale" : "are sales"}.
                {signs.sales === 0 ? " If the file has sales or dividends, choose the column that says which rows they are." : ""}
              </p>
            )}
            {col.action && (
              <ActionChoices column={col.action} counts={actionCounts} meaning={meaning} onChange={(set) => setActions((a) => (set ? { ...a, ...set } : {}))} />
            )}
            <div className="flex justify-between gap-2">
              <Button variant="ghost" className="min-h-11" onClick={back}>← Back</Button>
              <Button className="min-h-11" disabled={!readable} onClick={() => setStep("review")}>
                {columnMap && datesOpen ? "Answer the question first" : columnMap && unknown.length > 0 ? "Say what each type means first" : "Next"}
              </Button>
            </div>
          </div>
        )}

        {step === "review" && (
          <div className="space-y-3">
            {asLast && (
              <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
                Read the same way as your last file like this
                {canonical.rows[0] ? `: row ${canonical.rows[0].row} is “${rowText(canonical.rows[0])}”` : ""}.{" "}
                <button type="button" className="min-h-11 text-blue-600" onClick={readAgain}>
                  Read it another way
                </button>
              </p>
            )}
            {nothingToImport ? (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Nothing to import: no row can be used as a buy, sale or dividend. Go back and check the "Type" matching: your buys and sales mustn't be set to Ignore.
                {skippedRows.length > 0 ? " The rows below say why each was left out." : ""}
              </p>
            ) : (
              <HoldingsReview
                plan={plan}
                chosen={chosen!}
                leftOut={leftOut}
                onTick={(key, on) =>
                  setLeftOut((s) => {
                    const next = new Set(s);
                    if (on) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
                fileName={fileName}
                accountId={accountId ?? NO_ACCOUNT}
                accountName={(id) => (!id ? "no account" : state.accounts.some((a) => a.id === id) ? accountLabelById(state, id, { vsOwner: personId }) : "an account that no longer exists")}
                holdings={holdingsById}
                ownerName={ownerLabel(state, personId)}
                currency={currency}
                currencyOptions={currencyOptions}
                onCurrency={setCurrencyPick}
                effect={figures?.effect ?? null}
                payouts={figures?.payouts ?? []}
                onOverride={(symbol, v) => {
                  setOverrides((o) => ({ ...o, [symbol.toUpperCase()]: v }));
                  // The holding it leaves and the one it goes to get other rows, so both are asked anew.
                  const were = plan?.holdings.filter((p) => p.symbols.some((s) => s.toUpperCase() === symbol.toUpperCase())).map((p) => p.existingHoldingId) ?? [];
                  forgetFor([...were, v]);
                }}
                classOptions={ASSET_CLASS_OPTS}
                onClass={(symbol, c) => setClassOverrides((o) => ({ ...o, [symbol.toUpperCase()]: c }))}
                onMine={(id, v) => {
                  if (plan?.holdings.some((p) => p.existingHoldingId === id && p.mine?.comesFirst)) forgetFor([id]);
                  setMineChoices((m) => ({ ...m, [id]: v }));
                }}
                onHoldingCurrency={(key, c) => setCurrencyChoices((m) => ({ ...m, [key]: c }))}
                onAlike={(id, v) => setAlikeChoices((m) => ({ ...m, [id]: v }))}
                onAnyway={(id, on) =>
                  setAnyway((s) => {
                    const next = new Set(s);
                    if (on) next.add(id);
                    else next.delete(id);
                    return next;
                  })
                }
              />
            )}
            <SkippedRowsPanel rows={skippedRows} open={showIgnored} onToggle={() => setShowIgnored((v) => !v)} cap={500} />
            {missing !== null && <p className="text-right text-xs text-amber-800">{missing}</p>}
            <div className="flex justify-between gap-2">
              <Button variant="ghost" className="min-h-11" disabled={busy} onClick={back}>← Back</Button>
              <Button className="min-h-11" disabled={busy || missing !== null || !changes} onClick={() => void apply()}>
                {busy ? "Importing…" : adds > 0 || !changes ? `Import ${plural(adds, "transaction")}` : takesOut > 0 ? `Take out ${takesOut} cancelled` : "Save my answers"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** What each value of the action column means, grouped by that, with the ones only the person knows
 *  first (BUG-98). `onChange(null)`: back to the guesses. */
function ActionChoices({
  column,
  counts,
  meaning,
  onChange,
}: {
  column: string;
  counts: ReadonlyMap<string, number>;
  meaning: (v: string) => RowAction | undefined;
  onChange: (set: ActionMap | null) => void;
}) {
  const values = [...counts.keys()];
  const groups = [{ value: undefined, label: "Not known yet: choose what they are", hint: undefined }, ...ACTION_OPTS]
    .map((g) => ({ ...g, values: values.filter((v) => meaning(v) === g.value) }))
    .filter((g) => g.values.length > 0);
  return (
    <div className="rounded-lg bg-slate-50 p-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500 [overflow-wrap:anywhere]">
          What does each "{column}" value mean? {values.length} different, grouped by the app's guess
        </span>
        <button type="button" className="min-h-11 shrink-0 px-2 text-xs text-blue-600 hover:underline" onClick={() => onChange(null)}>
          Back to the guesses
        </button>
      </div>
      <p className="mb-2 text-xs text-slate-500">
        Set "Ignore" for anything that isn't a trade or a dividend (fees, address changes, nominee updates). A "Cancelled" row is never imported, and the earlier trade it cancels is
        left out with it. Shares moved in from another broker are a "Buy": the cost is the price in the file, or not known without one.
      </p>
      <div className="max-h-[42vh] space-y-3 overflow-y-auto">
        {groups.map((g) => (
          <div key={g.label} className={g.value === undefined ? "rounded-lg border border-amber-300 bg-amber-50 p-2" : ""}>
            <div className="mb-1 text-xs font-semibold text-slate-600">
              {g.label}: {plural(g.values.length, "value")}, {plural(g.values.reduce((n, v) => n + counts.get(v)!, 0), "row")}
            </div>
            {g.hint !== undefined && <p className="mb-1 text-xs text-slate-500">{g.hint}</p>}
            {g.value === undefined && g.values.length > 1 && (
              <button
                type="button"
                className="min-h-11 text-left text-xs text-blue-600 hover:underline"
                onClick={() => onChange(Object.fromEntries(g.values.map((v) => [v.toLowerCase(), "ignore" as const])))}
              >
                Ignore all {g.values.length}: none of them is a trade or a dividend
              </button>
            )}
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {g.values.map((v) => (
                <div key={v} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                  <span className="min-w-0 flex-1 text-xs text-slate-600 [overflow-wrap:anywhere]">
                    {v} <span className="text-slate-400">({counts.get(v)})</span>
                  </span>
                  <div className="sm:w-44 sm:shrink-0">
                    <Select
                      value={g.value ?? ""}
                      onChange={(val) => onChange({ [v.toLowerCase()]: val as RowAction })}
                      options={[...(g.value === undefined ? [{ value: "", label: "Choose…" }] : []), ...ACTION_OPTS]}
                      ariaLabel={`What "${v}" means`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
