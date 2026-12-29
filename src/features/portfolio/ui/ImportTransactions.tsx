// Import past income/expense transactions from any CSV (bank statement, card export, a
// spreadsheet you kept by hand). Four steps: say which account and pick the file → say which
// column is which and which way the money went → say which bank/owner/category each value means →
// review exactly what will be written.
//
// This component is only the WIZARD: all parsing, matching and dedup logic is the pure
// engine in domain/import/transactions, and the write is one atomic store commit
// (undoable from Settings → Import history).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import { correctionContext, FILE_PAYMENTS_FROM, txnKind } from "../domain/corrections";
import {
  bestNameMatch,
  aliasKey,
  dateOrder,
  hasDecimalComma,
  IGNORE_VALUE,
  isCreate,
  isMadeFrom,
  namedFrom,
  NEW_ENTITY,
  norm,
  onlyInMarked,
  parseImportNumber,
  pick,
  SKIP_ROWS,
  tidyNumbers,
} from "../domain/import/common";
import { examples, guessTransactionColumns, type ImportFile } from "../domain/import/layout";
import { chooseReading, guessReading, pastReading, proveByBalance, signByBalance, turnable, withKinds, type Reading } from "../domain/import/direction";
import { answeredPlan, coveredByAutopay, hintsOf, NO_ANSWERS, reviewedPlan, withPlan, type Covered, type ReviewState } from "../domain/import/review";
import {
  distinctSubPairs,
  distinctValues,
  planTransactionImport,
  subMapKey,
  toCanonicalTxnRows,
  type ImportedTxnKind,
  type TxnColumnMap,
  type TxnTypeMap,
  type ValueMap,
} from "../domain/import/transactions";
import type { Account, AccountType, AppSettings, Category, ID, Owner, Person } from "../model/types";
import { isAssetAccount } from "../domain/networth";
import { SHARED } from "../model/types";
import { usePortfolio } from "../state/context";
import { AccountForm } from "./Accounts";
import { Button, Field, Modal, Select, Stepper, type DialogHandle } from "./components";
import { DateOrder, FileChoice, HeaderLine, NumberStyle, StatusChoice } from "./ImportFile";
import { ImportDirection } from "./ImportDirection";
import { ColumnMapGrid, UndoneLines, ValueMapRows, type ColumnSpec } from "./ImportShared";
import { ImportTransactionsReview } from "./ImportTransactionsReview";
import { accountLabel, CURRENCY_CHOICES, personOptions, plural } from "./helpers";
import { firstOf, notSaved } from "./import-figures";
import { failedText } from "./use-saving";
import { layoutKey, recallLayout, rememberLayout, skippedStatuses, statusesToKeep, type Layout } from "./import-layouts";
import { useNavigate } from "./navigation";
import { UNDO_LIMITS, undoneText } from "./import-undo";
import { olderDevicesText } from "./sync-readings";
import { useBackButton } from "./use-back-button";
import { useStepTop } from "./use-step-top";
import { todayIso } from "../../../lib/util/format";

type Step = "upload" | "map" | "values" | "review";
type ColKey = keyof TxnColumnMap;

const COLUMN_SPECS: Array<ColumnSpec<ColKey>> = [
  { key: "date", label: "Date *", hint: "When the transaction happened." },
  { key: "amount", label: "Amount *", hint: "The money column (the money-OUT column when your file has two)." },
  { key: "credit", label: "Credit / money in", hint: "Only for files with separate debit and credit columns." },
  { key: "type", label: "Type / Dr-Cr", hint: "A column saying whether the row is money in or out (mapped below)." },
  { key: "balance", label: "Balance", hint: "The account's balance after each row. It isn't imported: it shows which way each row went." },
  { key: "note", label: "Description / note", hint: "The narration or memo. Kept as the transaction's note." },
  { key: "category", label: "Category", hint: "Mapped to your categories in the next step (or created)." },
  { key: "subcategory", label: "Subcategory", hint: "Created under the matched category when present." },
  { key: "account", label: "Bank / account", hint: "Which account each row belongs to. Unmapped banks can be created." },
  { key: "person", label: "Owner", hint: "Who the row belongs to. Without it, the owner chosen on step 1." },
  { key: "currency", label: "Currency", hint: "Only checked against the account's currency. It never overrides it." },
  { key: "status", label: "Status", hint: "Whether a row is final. Pending and rejected ones are left out." },
];

const ABOUT =
  "Reads the rows of a CSV file and adds them as transactions, so you don't type them. You see every row before anything is saved. Rows that are here already are left out, and rows that look like something you typed are asked about. Recurring payments that the file should have and doesn't are named.";
const NAMES =
  "The names the file uses, and what each one is here. A name you have used before is matched by itself. What you choose is remembered, so the next file doesn't ask again.";

const NEW_ACCOUNT_TYPES: Array<{ value: AccountType; label: string }> = [
  { value: "bank", label: "Bank accounts" },
  { value: "cash", label: "Cash" },
  { value: "creditcard", label: "Credit cards" },
];
const FILE_CURRENCIES = [{ value: "", label: "Choose…" }, ...CURRENCY_CHOICES.map((c) => ({ value: c, label: c }))];
/** Not an account id: opens the form to add one. */
const ADD_ACCOUNT = "__add__";

const NO_KINDS: ReadonlyMap<number, ImportedTxnKind> = new Map();

const NO_COLUMNS: Record<ColKey, string> = {
  date: "", amount: "", credit: "", type: "", balance: "", note: "", category: "", subcategory: "", account: "", person: "", currency: "", status: "",
};

/** Did an import make this account, person or category from that name of a file? */
const madeOf = (e: Account | Person | Category, name: string): boolean =>
  "currency" in e
    ? isMadeFrom(e.id, "acc", [norm(name), e.currency, e.personId])
    : isMadeFrom(e.id, "per", [norm(name)]) || isMadeFrom(e.id, "cat", ["parentId" in e ? (e.parentId ?? "") : "", norm(name)]);

/** Resolve a remembered alias to exactly one record, or nothing.
 *
 *  Never "the first one with that name": duplicate display names are legal here (two "IBKR"
 *  accounts under different owners, a "Misc" subcategory under two parents), and silently
 *  picking one changes which record a repeat import targets. For accounts that changes the
 *  `imptxn:<accountId>` prefix, so the same statement imports again instead of deduping. */
function resolveAlias<T extends { id: string; name: string }>(
  alias: { id?: string; name: string; parent?: string } | undefined,
  list: T[],
  parentNameOf?: (rec: T) => string | undefined,
): T | undefined {
  if (!alias) return undefined;
  if (alias.id) {
    const byId = list.find((e) => e.id === alias.id);
    if (byId) return byId; // exact identity, survives renames
  }
  const matches = list.filter(
    (e) => norm(e.name) === norm(alias.name) && (!alias.parent || norm(parentNameOf?.(e) ?? "") === norm(alias.parent)),
  );
  return matches.length === 1 ? matches[0] : undefined; // ambiguous: fall back to matching
}

/** The heading of a group of names, with what the step is for. */
function Names({ children }: { children: ReactNode }) {
  return (
    <p className="mb-1 flex items-center text-sm font-medium text-slate-600">
      {children}
      <InfoTip large label="Names in the file" text={NAMES} />
    </p>
  );
}

/** Pre-fill each value with the best existing match, else "create it": where it was filed last
 *  time, then the exact name, then the record an earlier import made from that name and that was
 *  renamed since, then a close one ("HDFC-BANK Ltd" for "HDFC Bank"). Only a suggestion: every
 *  value is shown on step 3 and can be changed there. Two accounts of the exact name (one per
 *  person): left empty, for the person to choose (BUG-15). `sure`: every name is a known one, so
 *  nobody has to look at them. */
function prefill<T extends Account | Person | Category>(
  values: string[],
  list: T[],
  current: ValueMap,
  kind: "account" | "person" | "category",
  aliases: NonNullable<AppSettings["importAliases"]>,
  /** What was chosen for the whole file. A column with one unknown value (a card number, the
   *  cardholder's name) only says the same in the bank's words. */
  chosen?: string,
): { map: ValueMap; sure: boolean } {
  const next = { ...current };
  let sure = true;
  for (const v of values) {
    if (pick(next, v) !== undefined) continue;
    const known = resolveAlias(aliases[aliasKey(kind, v)], list);
    const named = list.filter((e) => norm(e.name) === norm(v));
    if (!known && kind === "account" && named.length > 1) {
      next[v] = "";
      sure = false;
      continue;
    }
    const made = list.filter((e) => madeOf(e, v));
    const match = known ?? named[0] ?? (made.length === 1 ? made[0] : undefined);
    const alike = match ? undefined : bestNameMatch(v, list, (e) => e.name);
    next[v] = (match ?? alike)?.id ?? ((values.length === 1 && chosen) || NEW_ENTITY);
    if (alike || next[v] === NEW_ENTITY) sure = false;
  }
  return { map: next, sure };
}

/** The rows just imported, for the ledger to show. */
export interface ImportedRows {
  accounts: ID[];
  from: string;
  to: string;
}

export function ImportTransactions({ onClose, onShow }: { onClose: () => void; onShow: (rows: ImportedRows) => void }) {
  const { state, store, sync } = usePortfolio();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("upload");
  /** About devices that can change what this import brings in. Looked up once, when it opens. */
  const [older, setOlder] = useState<string | null>(null);
  useEffect(() => {
    void sync.olderDevices(FILE_PAYMENTS_FROM).then((devices) => setOlder(olderDevicesText(devices)));
  }, [sync]);
  const top = useRef<HTMLDivElement>(null);
  const dialog = useRef<DialogHandle>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<ImportFile | null>(null);
  const [editColumns, setEditColumns] = useState(false);
  const [done, setDone] = useState<{
    transactions: number;
    changed: number;
    removed: number;
    counted: boolean;
    /** Where the rows landed. */
    where: ImportedRows;
    accounts: number;
    categories: number;
    people: number;
    dropped: string[];
    batchId: string | null;
  } | null>(null);
  const [addingAccount, setAddingAccount] = useState(false);

  // Step 1: the account the file is for, and whose rows they are. Nothing is picked for the person
  // unless there is only one account. The owner is the account's until another is chosen.
  const [chosenAccountId, setChosenAccountId] = useState<string | null>(null);
  const defaultAccountId = chosenAccountId ?? (state.accounts.length === 1 ? state.accounts[0]!.id : "");
  const defaultAccount = state.accounts.find((a) => a.id === defaultAccountId);
  const [chosenPersonId, setChosenPersonId] = useState<Owner | null>(null);
  const defaultPersonId = chosenPersonId ?? defaultAccount?.personId ?? SHARED;
  const [newAccountType, setNewAccountType] = useState<AccountType>("bank");
  /** Currency of the whole file, for files with no currency column. "" = each account's own. */
  const [fileCurrency, setFileCurrency] = useState<string>("");

  // Step-2 column mapping + how to read the amount.
  const [col, setCol] = useState(NO_COLUMNS);
  /** How the person said the rows read, when the file didn't settle it or they changed it. */
  const [said, setSaid] = useState<Reading | null>(null);
  /** Meanings given by hand to values of the type column. */
  const [typeMap, setTypeMap] = useState<TxnTypeMap>({});
  /** Said by the person: the day comes first, a comma is the decimal mark, statuses left out. */
  const [saidDayFirst, setSaidDayFirst] = useState<boolean | null>(null);
  const [saidComma, setSaidComma] = useState<boolean | null>(null);
  const [saidStatus, setSaidStatus] = useState<ReadonlySet<string> | null>(null);
  /** How this account's last file with these columns was read, on this device. */
  const [last, setLast] = useState<Layout | null>(null);
  /** Going on by itself, as far as nothing has to be asked: the file reads as the last one did. */
  const [onward, setOnward] = useState(false);
  /** And nobody has looked at how it is read since. */
  const [asLast, setAsLast] = useState(false);

  // Step-3 value mappings (raw file value → id / sentinel): only what was picked by hand. The
  // rest is suggested below, so it follows the account and the records there are.
  const [accountMap, setAccountMap] = useState<ValueMap>({});
  const [personMap, setPersonMap] = useState<ValueMap>({});
  const [categoryMap, setCategoryMap] = useState<ValueMap>({});
  const [subcategoryMap, setSubcategoryMap] = useState<ValueMap>({});

  // Step 4: the answers and ticks on the review.
  const [answers, setAnswers] = useState<ReviewState>(NO_ANSWERS);
  /** What single rows are, by row number, where the person turned one round. */
  const [rowKinds, setRowKinds] = useState<ReadonlyMap<number, ImportedTxnKind>>(NO_KINDS);

  /** Read `f`, a file for the account `into`, as the last one like it was read, or by its own names. */
  const read = (f: ImportFile, into: ID): typeof NO_COLUMNS => {
    const { headers } = f.table;
    const known = recallLayout(layoutKey("bank", into, headers), headers) ?? recallLayout(layoutKey("bank", "", headers), headers);
    // The columns are the file's own, whatever the account.
    const guessed = { ...NO_COLUMNS, ...(known?.col ?? (f === file ? col : guessTransactionColumns(f))) };
    setLast(known ?? null);
    setOnward(known !== undefined);
    setAsLast(known !== undefined);
    setCol(guessed);
    setSaid(null);
    setTypeMap({});
    setSaidDayFirst(null);
    setSaidComma(null);
    setSaidStatus(null);
    setAccountMap({});
    return guessed;
  };
  const intoAccount = (id: ID): void => {
    setChosenAccountId(id);
    // Another account's last file was read its own way, and the names were matched for the one
    // before. A file with a column for the account isn't read by the one picked here.
    if (file && !col.account) read(file, id);
    else setAccountMap({});
  };
  const open = (f: ImportFile): void => {
    const guessed = read(f, defaultAccountId);
    setFile(f);
    setEditColumns(f.header < 0);
    setPersonMap({});
    setCategoryMap({});
    setSubcategoryMap({});
    setAnswers(NO_ANSWERS);
    setRowKinds(NO_KINDS);
    setFileCurrency("");
    // Rows can't be read before the app knows which account they are for: a card file means the
    // opposite of a bank file. A file with a column for it says so itself.
    if (defaultAccountId || guessed.account) setStep("map");
  };

  // A year mistyped as 2205 instead of 2025 would otherwise import silently and skew every
  // all-time chart. Anything more than a year out is reported in the skipped list, so the typo is
  // visible and fixable instead of buried.
  const today = todayIso();
  const maxDate = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;

  const dates = useMemo(() => (file?.table.rows ?? []).map((r) => (r[col.date] ?? "").trim()).filter((v) => v !== ""), [file, col.date]);
  const order = useMemo(() => dateOrder(dates, today), [dates, today]);
  const dayFirst = saidDayFirst ?? (order.sure ? undefined : last?.dayFirst) ?? order.dayFirst;
  /** Both ways of reading the dates make sense: the person has to say. */
  const datesOpen = saidDayFirst === null && !order.sure && last?.dayFirst === undefined;

  const numbers = useMemo(() => [col.amount, col.credit, col.balance].filter((c) => c !== ""), [col.amount, col.credit, col.balance]);
  const commaFound = useMemo(() => !!file && hasDecimalComma(file.table, numbers), [file, numbers]);
  /** The numbers of this file go first: the last one can have had none that say it. */
  const commaKnown = saidComma ?? commaFound ?? last?.comma;
  const comma = commaKnown ?? false;
  /** The file with its numbers written the plain way. */
  const tidy = useMemo(() => {
    if (!file) return null;
    const outUnmarked = !col.credit && col.amount && onlyInMarked(file.table, col.amount, last?.past?.marks === "in") ? col.amount : undefined;
    return tidyNumbers(file.table, numbers, comma, outUnmarked);
  }, [file, numbers, comma, col.credit, col.amount, last]);

  const statuses = useMemo(() => (tidy ? distinctValues(tidy, col.status) : []), [tidy, col.status]);
  const skipStatus = useMemo(() => saidStatus ?? skippedStatuses(statuses, last), [saidStatus, statuses, last]);

  /** The columns as mapped, once there are enough of them to read a row. */
  const columns: TxnColumnMap | null = useMemo(() => {
    if (!col.date || !col.amount) return null;
    const some = (v: string): string | undefined => v || undefined;
    return {
      date: col.date,
      amount: col.amount,
      credit: some(col.credit),
      type: some(col.type),
      balance: some(col.balance),
      note: some(col.note),
      category: some(col.category),
      subcategory: some(col.subcategory),
      account: some(col.account),
      person: some(col.person),
      currency: some(col.currency),
      status: some(col.status),
    };
  }, [col]);

  const aliases = useMemo(() => state.settings.importAliases ?? {}, [state.settings.importAliases]);
  /** Which account each of the file's banks is: what was picked on step 3, else the suggestion. */
  const accountNames = useMemo(
    () => prefill(tidy ? distinctValues(tidy, col.account) : [], state.accounts, accountMap, "account", aliases, defaultAccountId),
    [tidy, col.account, state.accounts, accountMap, aliases, defaultAccountId],
  );

  const accountChoices = accountNames.map;
  /** What was chosen for the accounts to be created. It says nothing about rows for one that is here. */
  const givenCurrency = Object.values(accountChoices).some(isCreate) ? fileCurrency : "";

  // Is the file about a card or loan? Its balance is then what is owed. Null when its accounts are
  // of both kinds, or not known: the balance can't say which way the money went.
  const debt = useMemo((): boolean | null => {
    if (!col.account) return defaultAccount ? !isAssetAccount(defaultAccount) : null;
    const kinds = new Set<boolean | null>();
    for (const [raw, choice] of Object.entries(accountChoices)) {
      if (choice === SKIP_ROWS) continue;
      if (isCreate(choice)) kinds.add(newAccountType === "creditcard");
      else {
        // Not chosen yet: the accounts of that name may still all be of one kind.
        const those = state.accounts.filter((x) => (choice === "" ? norm(x.name) === norm(raw) : x.id === choice));
        if (those.length === 0) kinds.add(null);
        for (const a of those) kinds.add(!isAssetAccount(a));
      }
    }
    return kinds.size === 1 ? [...kinds][0]! : null;
  }, [col.account, defaultAccount, accountChoices, newAccountType, state.accounts]);
  const loan = useMemo(() => {
    const ids = new Set(col.account ? Object.values(accountChoices) : [defaultAccountId]);
    const used = state.accounts.filter((a) => ids.has(a.id));
    return used.length > 0 && used.every((a) => a.type === "liability");
  }, [col.account, accountChoices, defaultAccountId, state.accounts]);

  const about = useMemo(() => ({ dayFirst, maxDate, skipStatus, debt, loan }), [dayFirst, maxDate, skipStatus, debt, loan]);
  const guess = useMemo(() => (tidy && columns ? guessReading(tidy, columns, { ...about, last: last?.past?.reading }) : null), [tidy, columns, about, last]);
  const chosen = useMemo(
    () => (tidy && columns && guess ? chooseReading(tidy, columns, about, guess, said, typeMap, last?.past ?? null) : null),
    [tidy, columns, about, guess, said, typeMap, last],
  );
  const reading = chosen?.reading ?? null;
  const mode = reading?.mode ?? "single";
  /** The file as it is read: a minus on a balance below zero that has none, and on the amounts when
   *  only the balance tells the rows apart. */
  const written = reading?.belowZero ? (guess?.signed ?? tidy) : tidy;
  const table = useMemo(() => (written && columns && mode === "balance" ? signByBalance(written, columns, { dayFirst, maxDate }) : written), [written, columns, mode, dayFirst, maxDate]);
  const typeValues = useMemo(() => {
    const words = tidy ? distinctValues(tidy, col.type) : [];
    // A row with nothing there can have a meaning too, in a column that marks one side only.
    return pick(reading?.typeMap, "") && tidy?.rows.some((r) => (r[col.type] ?? "").trim() === "") ? [...words, ""] : words;
  }, [tidy, col.type, reading]);
  /** The mapping, once the columns the reading needs are there too. */
  const columnMap = columns && (mode !== "debitCredit" || columns.credit) && (mode !== "typeColumn" || columns.type) ? columns : null;
  const unsaidTypes = mode === "typeColumn" ? typeValues.filter((v) => !pick(reading?.typeMap, v)) : [];
  /** The question about one row that settles how the file reads, while it has no answer. */
  const asking = said === null && !chosen?.asLast ? guess?.ask : undefined;
  /** Is it still open which way the money went? */
  const unsettled = asking !== undefined || unsaidTypes.length > 0;
  /** No row has an amount: another column has them. */
  const noAmounts = !!table && !!columns && !table.rows.some((r) => [columns.amount, columns.credit ?? ""].some((c) => parseImportNumber(r[c] ?? "")));

  const asRead = useMemo(
    () => (table && columnMap && reading ? toCanonicalTxnRows(table, columnMap, { ...reading, dayFirst, maxDate, skipStatus }) : null),
    [table, columnMap, reading, dayFirst, maxDate, skipStatus],
  );
  const proof = useMemo(
    () => (table && columnMap && asRead && debt !== null ? proveByBalance(table, columnMap, asRead.rows, debt, chosen?.owed) : null),
    [table, columnMap, asRead, debt, chosen],
  );
  const canTurn = useMemo(() => {
    // A word that says nothing by itself, as "UPI", can have rows of both kinds. What the person said stays.
    const shown = new Set(chosen?.asLast ? [] : [...(guess?.shown ?? []), ...(chosen?.filled ?? [])].filter((w) => !pick(typeMap, w)));
    return turnable(proof, mode, (n) => shown.has((table?.rows[n - 1]?.[col.type] ?? "").trim()));
  }, [proof, mode, chosen, guess, typeMap, table, col.type]);
  /** The rows to import, with the ones the person turned round. */
  const parsed = useMemo(() => asRead && { ...asRead, rows: withKinds(asRead.rows, rowKinds, canTurn) }, [asRead, rowKinds, canTurn]);
  /** The rows that nothing in the file is sure about, and the person hasn't said. */
  const unsure = useMemo(() => new Set(canTurn.filter((n) => !rowKinds.has(n))), [canTurn, rowKinds]);
  /** Did the person say how the rows read, about this file? */
  const saidReading = said !== null || Object.keys(typeMap).length > 0;

  // Distinct account / owner / category values + (category, subcategory) pairs, for mapping.
  const valueSets = useMemo(() => {
    if (!table) return { accounts: [], people: [], categories: [], subPairs: [] };
    return {
      accounts: distinctValues(table, col.account),
      people: distinctValues(table, col.person),
      categories: distinctValues(table, col.category),
      subPairs: distinctSubPairs(table, col.category, col.subcategory),
    };
  }, [table, col.account, col.person, col.category, col.subcategory]);
  const counts = useMemo(() => {
    const tally = (column: string): Record<string, number> => {
      const out = Object.create(null) as Record<string, number>; // a value can be "constructor"
      if (!table || !column) return out;
      for (const r of table.rows) {
        const v = (r[column] ?? "").trim();
        if (v || column === col.type) out[v] = (out[v] ?? 0) + 1;
      }
      return out;
    };
    return { accounts: tally(col.account), people: tally(col.person), categories: tally(col.category), types: tally(col.type), statuses: tally(col.status) };
  }, [table, col.account, col.person, col.category, col.type, col.status]);

  const personNames = useMemo(
    () => prefill(valueSets.people, state.people, personMap, "person", aliases, defaultPersonId),
    [valueSets.people, state.people, personMap, aliases, defaultPersonId],
  );
  const personChoices = personNames.map;
  const categoryNames = useMemo(() => {
    // With no subcategory column, a category value can legitimately BE one of your
    // subcategories, so match against both levels (top-level first — a value that names a
    // parent should map to the parent, not to one of its children).
    const tops = state.categories.filter((c) => !c.parentId);
    const list = col.subcategory ? tops : [...tops, ...state.categories.filter((c) => c.parentId)];
    return prefill(valueSets.categories, list, categoryMap, "category", aliases);
  }, [valueSets.categories, state.categories, categoryMap, aliases, col.subcategory]);
  const categoryChoices = categoryNames.map;
  /** Subcategories match within their mapped PARENT first (that's where they'll be
   *  created), then against any subcategory — so "Food › Dinning" finds "Food › Dining". */
  const subcategoryNames = useMemo(() => {
    const next = { ...subcategoryMap };
    let sure = true;
    const subs = state.categories.filter((c) => c.parentId);
    for (const p of valueSets.subPairs) {
      if (p.key in next) continue;
      const parentNameOf = (c: Category): string | undefined =>
        state.categories.find((x) => x.id === c.parentId)?.name;
      const aliased = resolveAlias(aliases[aliasKey("sub", p.key)], subs, parentNameOf);
      if (aliased) {
        next[p.key] = aliased.id;
        continue;
      }
      const parentId = p.category ? pick(categoryChoices, p.category) : undefined;
      const parentIsExisting = !!parentId && parentId !== NEW_ENTITY && parentId !== IGNORE_VALUE && parentId !== SKIP_ROWS;
      const exact = (list: Category[]): Category | undefined =>
        list.find((c) => c.name.trim().toLowerCase() === p.subcategory.trim().toLowerCase());
      let match: Category | undefined;
      let alike: Category | undefined;
      if (parentIsExisting) {
        // Search ONLY inside the mapped parent: that's where this sub belongs, and a global
        // search would happily suggest a same-named child of an unrelated parent
        // ("Weird Stuff › Misc" → "Food › Misc"), silently merging two different things.
        const inParent = subs.filter((c) => c.parentId === parentId);
        match = exact(inParent);
        alike = match ? undefined : bestNameMatch(p.subcategory, inParent, (c) => c.name);
      } else if (!p.category) {
        // No parent context at all (file has no category column) → any subcategory is fair game.
        match = exact(subs);
        alike = match ? undefined : bestNameMatch(p.subcategory, subs, (c) => c.name);
      }
      // Parent is being created / ignored / skipped → create the sub under it too.
      next[p.key] = (match ?? alike)?.id ?? NEW_ENTITY;
      sure &&= match !== undefined;
    }
    return { map: next, sure };
  }, [valueSets.subPairs, state.categories, subcategoryMap, categoryChoices, aliases]);
  const subcategoryChoices = subcategoryNames.map;
  const goToValues = (): void => {
    const names = [accountNames, personNames, categoryNames, subcategoryNames];
    // Nothing to look at when the file reads as the last one did and every name is known.
    setStep(names.every((n) => Object.keys(n.map).length === 0) || (onward && names.every((n) => n.sure)) ? "review" : "values");
    setOnward(false);
  };
  /** The rows can change, so the questions about them are asked again. */
  const askAgain = (): void => setAnswers((a) => ({ ...NO_ANSWERS, leaveOut: a.leaveOut }));
  const leaveReview = (to: Step): void => {
    askAgain();
    setStep(to);
  };
  const turnRow = (row: number, kind: ImportedTxnKind): void => {
    setRowKinds((m) => new Map(m).set(row, kind));
    askAgain();
  };

  const plan = useMemo(() => {
    if (step !== "review" || !parsed) return null;
    const corrections = correctionContext(state.accounts, state.holdingEvents);
    return planTransactionImport(parsed.rows, {
      defaultAccountId,
      defaultPersonId,
      // Only a placeholder while the file's currency isn't known: `needsFileCurrency` then keeps
      // Import off until it is chosen.
      defaultCurrency: defaultAccount?.currency ?? state.settings.displayCurrency,
      newAccountType,
      accounts: state.accounts,
      people: state.people,
      categories: state.categories,
      transactions: state.transactions,
      recurring: state.recurring,
      accountMap: accountChoices,
      personMap: personChoices,
      categoryMap: categoryChoices,
      subcategoryMap: subcategoryChoices,
      fileCurrency: givenCurrency || undefined,
      unsure,
      deletions: state.settings.deletions,
      isCorrection: (t) => txnKind(t, corrections) === "correction",
      parseSkipped: parsed.skipped,
    });
    // Depend on the SLICES the plan reads, not the whole state object: any unrelated emit (the
    // hourly FX cache, an autopay reconcile, an autosave) replaced `state` and re-planned the
    // entire file synchronously, which on a large CSV blocks the UI for no reason.
  }, [
    step, parsed, defaultAccountId, defaultAccount?.currency, defaultPersonId, newAccountType, accountChoices, personChoices, categoryChoices,
    subcategoryChoices, givenCurrency, unsure,
    state.accounts, state.people, state.categories, state.transactions, state.recurring, state.holdingEvents, state.settings.displayCurrency, state.settings.deletions,
  ]);
  /** The rows as the plan has them: one that is stored the other way round is read like it. */
  const reviewed = useMemo(() => withKinds(parsed?.rows ?? [], plan?.readAs ?? NO_KINDS, [...(plan?.readAs.keys() ?? [])]), [parsed, plan]);
  /** Several accounts have the name in the file: the person chooses. */
  const unchosen = Object.values(accountChoices).includes("");
  const accountOpts = useMemo(
    () => [
      ...(unchosen ? [{ value: "", label: "Choose an account…" }] : []),
      ...[...state.accounts]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) })),
      { value: NEW_ENTITY, label: "➕ Create this account" },
      { value: SKIP_ROWS, label: "🚫 Skip these rows" },
    ],
    [state, unchosen],
  );
  const personOpts = useMemo(
    // `includeArchived` — the prefill matches against ALL people, so an archived one must be
    // selectable here or the dropdown would silently show "Shared" while assigning them.
    () => [
      ...personOptions(state, true, undefined, true),
      { value: NEW_ENTITY, label: "➕ Create this person" },
      { value: SKIP_ROWS, label: "🚫 Skip these rows" },
    ],
    [state],
  );
  // When the file has NO subcategory column, its single category value may well name one of
  // YOUR subcategories ("Flight Charges" is a sub of Travel), so offer subcategories too —
  // labelled "Parent › Sub" — and let it be stored as the leaf. When the file DOES have a
  // subcategory column the parent must stay top-level, or the sub would need a third level.
  /** Where each subcategory pair will END UP, and whether the category choice matters for it.
   *
   *  The subcategory DRIVES the outcome: mapped to an existing sub, it carries its own parent and
   *  the category pick plays no part. That used to be invisible — you could map the category to
   *  Housing, the sub to Petrol (a child of Utilities), and the row would file under Utilities
   *  with nothing on screen saying your Housing pick had been dropped. */
  const subDestinations = useMemo(() => {
    const byId = new Map(state.categories.map((c) => [c.id, c]));
    const nameOf = (id: string | undefined): string | undefined => (id ? byId.get(id)?.name : undefined);
    /** What the CATEGORY choice resolves to, mirroring the engine exactly. Reading only existing
     *  ids here made the hint contradict the importer in the cases it exists to explain: a
     *  category mapped to Create/Leave-uncategorised/Skip left the name undefined, so the row
     *  claimed "top level" while the engine was creating under the new parent, dropping the
     *  subcategory, or skipping the row entirely. */
    const catTarget = (raw: string | undefined): { kind: "existing" | "create" | "ignore" | "skip" | "none"; name?: string; isSub?: boolean } => {
      if (!raw) return { kind: "none" };
      const choice = pick(categoryChoices, raw);
      if (choice === SKIP_ROWS) return { kind: "skip" };
      if (choice === IGNORE_VALUE) return { kind: "ignore" };
      if (isCreate(choice)) return { kind: "create", name: namedFrom(choice) ?? raw };
      const existing = choice ? byId.get(choice) : undefined;
      if (existing) return { kind: "existing", name: existing.name, isSub: !!existing.parentId };
      return { kind: "none" };
    };
    const hints: Record<string, ReactNode> = {};
    const catDriven = new Set<string>();
    const catUsed = new Set<string>();
    for (const p of valueSets.subPairs) {
      const choice = subcategoryChoices[p.key];
      const cat = catTarget(p.category || undefined);
      const existing = choice && !isCreate(choice) && choice !== IGNORE_VALUE && choice !== SKIP_ROWS
        ? byId.get(choice)
        : undefined;
      if (cat.kind === "skip") {
        // The category's own choice wins over everything: those rows never reach the engine.
        hints[p.key] = <>these rows aren't imported — the category above is set to skip</>;
        if (p.category) catUsed.add(p.category);
        continue;
      }
      if (existing) {
        const parent = nameOf(existing.parentId);
        const path = parent ? `${parent} › ${existing.name}` : existing.name;
        const overridden = cat.kind === "existing" && !!parent && parent !== cat.name;
        hints[p.key] = overridden ? (
          <>
            files under <b>{path}</b> — this subcategory brings its own category, so the “{cat.name}”
            choice below isn't used for these rows
          </>
        ) : (
          <>
            files under <b>{path}</b>
          </>
        );
        if (p.category) catDriven.add(p.category);
      } else if (choice === SKIP_ROWS) {
        hints[p.key] = <>these rows aren't imported</>;
      } else if (choice === IGNORE_VALUE) {
        hints[p.key] =
          cat.kind === "existing" || cat.kind === "create" ? (
            <>
              files under <b>{cat.name}</b> only
            </>
          ) : (
            <>left uncategorised</>
          );
        if (p.category) catUsed.add(p.category);
      } else {
        // Creating (or falling back to creating) the subcategory: the parent comes from the
        // category choice, so every one of its outcomes has to be spelled out.
        const named = namedFrom(choice) ?? p.subcategory;
        if (cat.kind === "existing" && cat.isSub) {
          hints[p.key] = (
            <>
              files under <b>{cat.name}</b> — that category choice is itself a subcategory, so it stays
              the leaf and “{p.subcategory}” isn't recorded
            </>
          );
        } else if (cat.kind === "existing" || cat.kind === "create") {
          hints[p.key] = (
            <>
              creates <b>{cat.name} › {named}</b>
              {cat.kind === "create" ? " (both new)" : ""}
            </>
          );
        } else if (cat.kind === "ignore") {
          hints[p.key] = (
            <>
              left uncategorised — the category above is set to “leave uncategorised”, so “{named}” isn't
              created either
            </>
          );
        } else {
          hints[p.key] = (
            <>
              creates <b>{named}</b> as a top-level category (nothing is mapped for these rows'
              category)
            </>
          );
        }
        if (p.category) catUsed.add(p.category);
      }
    }
    // A category's pick is unused only when EVERY row under it is decided by its own subcategory —
    // including rows whose subcategory cell is BLANK, which have nothing but the category to go on.
    const withBlankSub = new Set<string>();
    if (table && col.category && col.subcategory) {
      for (const r of table.rows) {
        const c = (r[col.category] ?? "").trim();
        if (c && !(r[col.subcategory] ?? "").trim()) withBlankSub.add(c);
      }
    }
    const unused = new Set(
      [...catDriven].filter((c) => !catUsed.has(c) && !withBlankSub.has(c)),
    );
    return { hints, unused };
  }, [state.categories, valueSets.subPairs, subcategoryChoices, categoryChoices, table, col.category, col.subcategory]);

  const categoryHints = useMemo(() => {
    const out: Record<string, ReactNode> = {};
    for (const v of valueSets.categories) {
      if (subDestinations.unused.has(v)) {
        out[v] = <>not used — every row with this category has a subcategory that carries its own</>;
      }
    }
    return out;
  }, [valueSets.categories, subDestinations.unused]);

  const categoryOpts = useMemo(() => {
    const hasSubColumn = !!col.subcategory;
    const parentName = (id: string | undefined): string => state.categories.find((c) => c.id === id)?.name ?? "?";
    const tops = [...state.categories]
      .filter((c) => !c.parentId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({ value: c.id, label: c.name }));
    const subs = hasSubColumn
      ? []
      : [...state.categories]
          .filter((c) => c.parentId)
          .map((c) => ({ value: c.id, label: `${parentName(c.parentId)} › ${c.name}`, sort: `${parentName(c.parentId)} ${c.name}` }))
          .sort((a, b) => a.sort.localeCompare(b.sort))
          .map(({ value, label }) => ({ value, label }));
    return [
      ...tops,
      ...subs,
      { value: NEW_ENTITY, label: "➕ Create this category" },
      { value: IGNORE_VALUE, label: "Leave uncategorised" },
      { value: SKIP_ROWS, label: "🚫 Skip these rows" },
    ];
  }, [state, col.subcategory]);
  /** Existing subcategories, labelled "Parent › Sub" so the same sub name under different
   *  parents is distinguishable, plus create/keep-parent/skip. */
  const subcategoryOpts = useMemo(() => {
    const parentName = (id: string | undefined): string => state.categories.find((c) => c.id === id)?.name ?? "?";
    return [
      ...state.categories
        .filter((c) => c.parentId)
        .map((c) => ({ value: c.id, label: `${parentName(c.parentId)} › ${c.name}`, sort: `${parentName(c.parentId)} ${c.name}` }))
        .sort((a, b) => a.sort.localeCompare(b.sort))
        .map(({ value, label }) => ({ value, label })),
      { value: NEW_ENTITY, label: "➕ Create under its category" },
      { value: IGNORE_VALUE, label: "Use the category only" },
      { value: SKIP_ROWS, label: "🚫 Skip these rows" },
    ];
  }, [state]);
  const subLabels = useMemo(() => {
    const out: Record<string, string> = {};
    for (const p of valueSets.subPairs) out[p.key] = p.category ? `${p.category} › ${p.subcategory}` : p.subcategory;
    return out;
  }, [valueSets.subPairs]);
  const subCounts = useMemo(() => {
    const out: Record<string, number> = {};
    if (!table || !col.subcategory) return out;
    for (const r of table.rows) {
      const sub = (r[col.subcategory] ?? "").trim();
      if (!sub) continue;
      const k = subMapKey((col.category ? (r[col.category] ?? "").trim() : "") || undefined, sub);
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  }, [table, col.subcategory, col.category]);

  const runImport = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await store.applyTransactionImport(ready, { label: file?.name ?? "" });
      if (file && tidy && columns && guess && chosen) {
        rememberLayout(layoutKey("bank", col.account ? "" : defaultAccountId, file.table.headers), {
          col,
          comma: commaKnown,
          past: pastReading(file.table, tidy, columns, guess, chosen, said, typeMap, last?.past ?? null),
          status: statusesToKeep(statuses, skipStatus, last),
          dayFirst: order.sure ? last?.dayFirst : dayFirst,
        });
      }
      const landed = [...ready.transactions, ...(ready.changes ?? []).map((c) => c.stored)];
      const days = landed.map((t) => t.date).sort();
      setDone({
        transactions: res.transactions,
        changed: res.changed,
        removed: res.removed,
        counted: answers.count !== "no",
        where: { accounts: [...new Set(landed.map((t) => t.accountId))], from: days[0] ?? "", to: days[days.length - 1] ?? "" },
        accounts: res.accounts,
        categories: res.categories,
        people: res.people,
        dropped: res.dropped,
        batchId: res.batch?.id ?? null,
      });
      setStep("review");
    } catch (e) {
      setError(notSaved(e));
      top.current?.scrollIntoView({ block: "start" });
    } finally {
      setBusy(false);
    }
  };

  /** What the undo did, and what stayed and why. */
  const [undone, setUndone] = useState<string[] | null>(null);
  const justCame = useStepTop(top, undone ? "undone" : done ? "done" : step);
  const undo = async (): Promise<void> => {
    if (!done?.batchId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await store.undoImportBatch(done.batchId);
      setUndone(undoneText(result));
    } catch (e) {
      setError(failedText(e, "The import wasn't undone"));
    } finally {
      setBusy(false);
    }
  };

  // A created account needs a currency, and NOTHING in the file states one: no currency
  // column, no file currency. Any value we pick would be a silent guess that RE-TAGS every
  // amount (₹94,000 stored as US$94,000 — no conversion happens). So refuse to proceed and
  // make the user state it. This is the one place the import can corrupt money invisibly.
  const currencyUnstated = !fileCurrency && !!parsed && parsed.rows.some((x) => x.currencies?.length !== 1);
  const covered = useMemo<Covered>(() => {
    if (!plan) return new Map();
    const said = reviewedPlan(plan, answers);
    return coveredByAutopay(state, { ...withPlan(state, said), fx: state.fx }, today, hintsOf(state, said), answers.older);
  }, [plan, answers, state, today]);
  const answered = useMemo(() => (plan ? answeredPlan(plan, answers, covered) : null), [plan, answers, covered]);
  const needsFileCurrency = !!plan && (answered ?? plan).newAccounts.some((a) => plan.assumedCurrency.has(a.id));
  const toChange = (answered?.changes?.length ?? 0) + (answered?.remove?.length ?? 0);
  const toWrite = (answered?.transactions.length ?? 0) + toChange;
  /** What Import writes: null while something is still open. */
  const ready = answered && toWrite > 0 && !needsFileCurrency && !unsettled ? answered : null;

  /** Is something about how to read the file still open? */
  const readable = !!columnMap && !datesOpen && !unsettled && !noAmounts;
  if (onward && step === "map") {
    if (readable) goToValues();
    else {
      setOnward(false);
      setAsLast(false);
    }
  }

  const whichWay = tidy && columns && reading && guess && (
    <ImportDirection
      table={tidy}
      columns={columns}
      ready={columnMap !== null}
      noAmounts={noAmounts}
      rows={parsed?.rows ?? []}
      reading={reading}
      guess={guess}
      said={said !== null || chosen?.asLast === true}
      proof={proof}
      debt={debt}
      loan={loan}
      dayFirst={dayFirst}
      asking={asking}
      unsettled={unsettled}
      typeValues={typeValues}
      typeCounts={counts.types}
      onReading={setSaid}
      onType={(raw, v) => setTypeMap((m) => ({ ...m, [raw]: v }))}
    />
  );

  /** One step back: the Back button of a step, and the phone's own. */
  const back = (): void => {
    if (addingAccount) setAddingAccount(false);
    else if (busy || done || step === "upload") dialog.current?.close();
    else if (step === "map") setStep("upload");
    else if (step === "values") setStep("map");
    else leaveReview(valueSets.accounts.length + valueSets.people.length + valueSets.categories.length + valueSets.subPairs.length > 0 ? "values" : "map");
  };
  useBackButton(back);

  if (state.accounts.length === 0 || addingAccount) {
    // The wizard stays as it is under the form: the account just added is the one picked.
    if (addingAccount) return <AccountForm onClose={() => setAddingAccount(false)} onSaved={(a) => intoAccount(a.id)} />;
    return (
      <Modal ref={dialog} title="Import a bank or card file" onClose={onClose}>
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            First add the account the file is for: your bank account or card. The rows you import go into it.
          </p>
          <Button className="min-h-11" onClick={() => setAddingAccount(true)}>
            Add an account
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      ref={dialog}
      title="Import a bank or card file"
      info={ABOUT}
      onClose={onClose}
      wide
      waits={justCame}
      leave={busy ? "busy" : table && !done ? "Leave this import? Nothing has been saved, and what you chose here is lost." : undefined}
    >
      <div ref={top} tabIndex={-1} className="scroll-mt-20 space-y-4 outline-none">
        {!done && (
          <Stepper
            steps={["File", "Columns", "Names", "Review"]}
            current={step === "upload" ? 0 : step === "map" ? 1 : step === "values" ? 2 : 3}
          />
        )}
        {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}

        {/* ---------- done ---------- */}
        {undone ? (
          <div className="space-y-3">
            <UndoneLines lines={undone} />
            <div className="flex justify-end">
              <Button className="min-h-11" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : done ? (
          <div className="space-y-3">
            {done.transactions + done.changed + done.removed === 0 ? (
              <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
                {/* "already imported" is only true when nothing was DROPPED — otherwise this sat
                    directly above the list of rows that couldn't be written, telling the user
                    two different stories about the same import. */}
                {done.dropped.length > 0
                  ? "Nothing was added: none of the rows could be written. See why below."
                  : "Nothing was added: every row was already imported before."}
              </p>
            ) : (
              <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">
                {done.transactions > 0 && (
                  <>
                    Imported <b>{plural(done.transactions, "transaction")}</b>
                  </>
                )}
                {done.changed > 0 && `${done.transactions > 0 ? ", changed" : "Changed"} ${done.changed} ${done.changed === 1 ? "entry" : "entries"} already here`}
                {done.removed > 0 && `${done.transactions + done.changed > 0 ? ", took out" : "Took out"} ${done.removed}`}
                {done.accounts > 0 ? `, created ${done.accounts} account${done.accounts === 1 ? "" : "s"}` : ""}
                {done.categories > 0 ? `, ${done.categories} categor${done.categories === 1 ? "y" : "ies"}` : ""}
                {done.people > 0 ? `, ${done.people} ${done.people === 1 ? "person" : "people"}` : ""}.
                {done.transactions > 0 && !done.counted ? " They count in income and spending, and don't change your balances." : ""}
              </p>
            )}
            {done.dropped.length > 0 && (
              <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                <p className="font-medium">
                  {done.dropped.length} row{done.dropped.length === 1 ? "" : "s"} couldn't be written, as something
                  changed while the import was open:
                </p>
                <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-4 text-xs">
                  {done.dropped.slice(0, 20).map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                  {done.dropped.length > 20 && <li>+{done.dropped.length - 20} more…</li>}
                </ul>
              </div>
            )}
            {done.batchId && (
              <p className="text-xs text-slate-500">
                Wrong? Undo it now, or later on this device in Settings, Import history ({UNDO_LIMITS}).
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              {done.batchId && (
                <Button variant="danger" className="min-h-11 sm:mr-auto" disabled={busy} onClick={() => void undo()}>
                  {busy ? "Undoing…" : "Undo this import"}
                </Button>
              )}
              {done.batchId && done.where.from !== "" && (
                <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => onShow(done.where)}>
                  Show them
                </Button>
              )}
              <Button className="min-h-11" disabled={busy} onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* ---------- 1. upload ---------- */}
            {step === "upload" && (
              <div className="space-y-3">
                <p className="text-sm text-slate-600">
                  Bring in the rows of a CSV file: a statement downloaded from your bank or card, or your own sheet saved
                  as CSV. The file is read on this device. What you import is saved with the rest of your data, so with
                  sync on it also goes to your own Google Drive.
                </p>
                {older && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800 [overflow-wrap:anywhere]">{older}</p>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Which account is the file for?" info="The rows go into this account. It also tells the app how to read the file: a bank writes money out with a minus, and many cards do the opposite." hint="If the file names several banks, you match them on a later step.">
                    <Select
                      value={defaultAccountId}
                      onChange={(v) => {
                        if (v === ADD_ACCOUNT) setAddingAccount(true);
                        else intoAccount(v);
                      }}
                      options={[
                        { value: "", label: "Choose an account…" },
                        ...[...state.accounts]
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) })),
                        { value: ADD_ACCOUNT, label: "➕ Add an account" },
                      ]}
                    />
                  </Field>
                  <Field label="Whose transactions are they?" info="Each transaction belongs to a person, or is shared. That is what the lists and reports by person go by." hint="The account's owner, unless you pick someone else.">
                    <Select value={defaultPersonId} onChange={setChosenPersonId} options={personOptions(state, true, defaultPersonId)} />
                  </Field>
                </div>
                <details className="rounded-lg border border-slate-200 px-3 text-sm text-slate-600">
                  <summary className="flex min-h-11 cursor-pointer items-center text-blue-600">Where do I get this file?</summary>
                  <p className="pb-3 text-xs">
                    On the website of your bank or card (its phone app often can't do it), open the account and look for Statements, Transactions or Export. Choose the dates and download
                    them as <b>CSV</b>. If it only offers Excel, open that file and save it as CSV, or copy its cells and paste them below. A PDF can't be read.
                  </p>
                </details>
                <FileChoice file={file} onFile={open} />
                {/* Not with a file open: going there closes the import. */}
                {!table && (
                  <p className="text-xs text-slate-500">
                    Did an earlier import go wrong?{" "}
                    <button type="button" className="min-h-11 text-blue-600" onClick={() => navigate("settings")}>
                      Undo it in Settings
                    </button>
                    , under Import history: {UNDO_LIMITS}, on the device you imported on.
                  </p>
                )}
                {table && !defaultAccountId && !col.account && (
                  <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                    Choose the account first. A card file is read the other way round from a bank file, so the app has to know which one it is.
                  </p>
                )}
                {/* Coming back here from a later step must not force picking the file again, which
                    would discard the column mapping. */}
                {table && (
                  <div className="flex justify-end">
                    <Button className="min-h-11" disabled={!defaultAccountId && !col.account} onClick={() => setStep("map")}>
                      Next
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* ---------- 2. columns ---------- */}
            {step === "map" && file && table && (
              <div className="space-y-3">
                {columns && !editColumns ? (
                  <div className="rounded-lg bg-slate-50 p-3 text-sm">
                    <p className="font-medium text-slate-700">Your file's columns{file.header > 0 ? `, named on line ${file.header + 1}` : ", going by their names"}</p>
                    <dl className="mt-1 space-y-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">
                      {COLUMN_SPECS.filter((c) => col[c.key]).map((c) => (
                        <div key={c.key} className="flex gap-2">
                          <dt className="w-28 shrink-0">{c.label.replace(" *", "")}</dt>
                          <dd className="min-w-0">
                            <span className="text-slate-700">{col[c.key]}</span>: {examples(file.table, col[c.key])}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {(() => {
                      const unused = file.table.headers.filter((h) => !Object.values(col).includes(h));
                      return unused.length > 0 && <p className="mt-1 text-xs text-slate-500 [overflow-wrap:anywhere]">Not used: {unused.join(", ")}</p>;
                    })()}
                    <button type="button" className="min-h-11 text-sm text-blue-600" onClick={() => setEditColumns(true)}>
                      Change the columns
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="rounded-lg bg-blue-50 p-3 text-sm text-slate-600">
                      <p className="font-medium text-slate-700">Which column in your file is which?</p>
                      <p className="mt-1 text-xs text-slate-500">
                        These are guesses. Check the ones with a <b>*</b>, and leave anything your file doesn't have as “none”.
                      </p>
                    </div>
                    <HeaderLine file={file} onFile={open} />
                    <ColumnMapGrid
                      specs={COLUMN_SPECS}
                      table={file.table}
                      value={col}
                      onChange={(key, v) => {
                        setCol((c) => ({ ...c, [key]: v }));
                        setAsLast(false);
                        if (key === "type") setTypeMap({});
                        // How the rows read was said about these columns.
                        if (key === "type" || key === "amount" || key === "credit") setSaid(null);
                        // Changing which column feeds a mapping invalidates that mapping's keys.
                        // Critically: mapping a category onto one of YOUR SUBcategories is only
                        // offered while the file has NO subcategory column — once one is mapped,
                        // that choice is no longer a valid option, so the dropdown would show a
                        // different category than the one still applied (and the file's own
                        // subcategory value would be silently dropped by the two-level guard).
                        if (key === "category") {
                          setCategoryMap({});
                          setSubcategoryMap({});
                        }
                        if (key === "subcategory") {
                          setSubcategoryMap({});
                          const subIds = new Set(state.categories.filter((c) => c.parentId).map((c) => c.id));
                          setCategoryMap((m) => Object.fromEntries(Object.entries(m).filter(([, id]) => !subIds.has(id))));
                        }
                        if (key === "account") setAccountMap({});
                        if (key === "person") setPersonMap({});
                        if (key === "date") setSaidDayFirst(null);
                        if (key === "status") setSaidStatus(null);
                      }}
                    />
                  </>
                )}
                {datesOpen && <DateOrder samples={dates} dayFirst={null} onChange={setSaidDayFirst} />}
                <div className="grid gap-3 sm:grid-cols-2">
                  {!datesOpen && <DateOrder samples={dates} dayFirst={dayFirst} onChange={setSaidDayFirst} />}
                  {col.amount && tidy && <NumberStyle file={file.table} read={tidy} column={col.amount} comma={comma} onChange={setSaidComma} />}
                </div>
                {statuses.length > 0 && <StatusChoice counts={counts.statuses} skipped={skipStatus} onChange={setSaidStatus} />}
                {whichWay}
                {!columnMap && (
                  <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
                    To go on, choose the column for {[!col.date && "the date", !col.amount && "the amount", mode === "debitCredit" && !col.credit && "the money in", mode === "typeColumn" && !col.type && "the type"].filter(Boolean).join(" and ")}.
                  </p>
                )}
                <div className="flex items-center justify-between gap-3">
                  <Button variant="ghost" className="min-h-11" onClick={back}>
                    Back
                  </Button>
                  <Button className="min-h-11" disabled={!readable} onClick={goToValues}>
                    {columnMap && noAmounts ? "Choose the amount first" : columnMap && !readable ? "Answer the question first" : "Next"}
                  </Button>
                </div>
              </div>
            )}

            {/* ---------- 3. value mapping ---------- */}
            {step === "values" && table && (
              <div className="space-y-4">
                <div className="rounded-lg bg-blue-50 p-3 text-sm text-slate-600">
                  <p className="font-medium text-slate-700">Match the names in your file to your records.</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Anything that doesn't exist yet can be created as part of this import. Undoing the import removes it again, unless you changed it since.
                  </p>
                </div>
                {valueSets.accounts.length > 0 && (
                  <div>
                    <Names>Banks / accounts</Names>
                    <ValueMapRows values={valueSets.accounts} counts={counts.accounts} options={accountOpts} value={accountChoices} allowRename onChange={(raw, v) => setAccountMap((m) => ({ ...m, [raw]: v }))} />
                    {valueSets.accounts.some((v) => isCreate(pick(accountChoices, v))) && (
                      <div className="mt-2 grid gap-3 sm:grid-cols-2">
                        <Field label="The new accounts are" info="The type sets how the balance is read. On a card, spending raises what you owe; on a bank or cash account, it lowers what you have." hint="On a card, the file's balance is what you owe, or the credit you have left.">
                          <Select
                            value={newAccountType}
                            onChange={(v) => setNewAccountType(v as AccountType)}
                            options={NEW_ACCOUNT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
                          />
                        </Field>
                        {(currencyUnstated || fileCurrency !== "") && (
                          <Field label="Currency of this file" info="Asked when the file has no currency on its rows. A new account needs one, and a wrong one would change what every amount is worth." hint="The new accounts get it. Amounts are never converted: a row for an account in another currency is skipped.">
                            <Select value={fileCurrency} onChange={setFileCurrency} options={FILE_CURRENCIES} />
                          </Field>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {valueSets.people.length > 0 && (
                  <div>
                    <Names>Owners</Names>
                    <ValueMapRows values={valueSets.people} counts={counts.people} options={personOpts} value={personChoices} allowRename onChange={(raw, v) => setPersonMap((m) => ({ ...m, [raw]: v }))} />
                  </div>
                )}
                {valueSets.subPairs.length > 0 && (
                  <div>
                    <Names>
                      Subcategories <span className="ml-1 text-xs font-normal text-slate-400">these decide where a row files</span>
                    </Names>
                    <ValueMapRows
                      values={valueSets.subPairs.map((p) => p.key)}
                      labels={subLabels}
                      counts={subCounts}
                      options={subcategoryOpts}
                      value={subcategoryChoices}
                      hints={subDestinations.hints}
                      allowRename
                      onChange={(key, v) => setSubcategoryMap((m) => ({ ...m, [key]: v }))}
                    />
                  </div>
                )}
                {valueSets.categories.length > 0 && (
                  <div>
                    <Names>
                      Categories
                      {valueSets.subPairs.length > 0 && (
                        <span className="ml-1 min-w-0 text-xs font-normal text-slate-400">the parent for new subcategories, and the category of rows without one</span>
                      )}
                    </Names>
                    <ValueMapRows
                      values={valueSets.categories}
                      counts={counts.categories}
                      options={categoryOpts}
                      value={categoryChoices}
                      hints={categoryHints}
                      allowRename
                      onChange={(raw, v) => {
                        setCategoryMap((m) => ({ ...m, [raw]: v }));
                        // The parent changed → its subcategories are suggested anew, under the new parent.
                        setSubcategoryMap((m) => {
                          const next = { ...m };
                          for (const p of valueSets.subPairs) if (p.category === raw) delete next[p.key];
                          return next;
                        });
                      }}
                    />
                  </div>
                )}
                <div className="flex justify-between">
                  <Button variant="ghost" className="min-h-11" onClick={back}>
                    Back
                  </Button>
                  <Button className="min-h-11" disabled={unchosen} onClick={() => setStep("review")}>
                    {unchosen ? "Choose the account first" : "Next"}
                  </Button>
                </div>
              </div>
            )}

            {/* ---------- 4. review ---------- */}
            {step === "review" && plan && (
              <div className="space-y-3">
                {asLast && !saidReading && saidDayFirst === null && saidComma === null && saidStatus === null && (
                  <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">
                    {chosen?.asLast ? "Read the same way as your last file like this:" : "The same columns as in your last file like this, and here its rows show which way the money went:"}{" "}
                    {(["expense", "income"] as const)
                      .flatMap((kind) => {
                        const one = firstOf(reviewed, kind);
                        return one ? [`“${one}” is money ${kind === "expense" ? "out" : "in"}`] : [];
                      })
                      .join(", ")}
                    .{" "}
                    <button type="button" className="min-h-11 text-blue-600" onClick={() => (leaveReview("map"), setAsLast(false))}>
                      Read it another way
                    </button>
                  </p>
                )}
                <ImportTransactionsReview plan={plan} proof={proof} rows={reviewed} canTurn={canTurn} turned={rowKinds} onTurn={turnRow} answers={answers} onAnswers={setAnswers} covered={covered}>
                  {/* A new account can turn out to be a card on the step before, which reads the file anew. */}
                  {unsettled && whichWay}
                  {needsFileCurrency && (
                    <div className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
                      <p className="font-medium">Which currency is this file in?</p>
                      <p className="mt-1 text-xs">
                        This import creates {plan.newAccounts.length === 1 ? "an account" : `${plan.newAccounts.length} accounts`}, and nothing in the file says what
                        currency its amounts are in. They are saved as they are, never converted.
                      </p>
                      <div className="mt-2 max-w-[12rem]">
                        <Select value={fileCurrency} onChange={setFileCurrency} options={FILE_CURRENCIES} ariaLabel="Currency of this file" />
                      </div>
                    </div>
                  )}
                </ImportTransactionsReview>
                <div className="flex items-center justify-between gap-3">
                  <Button variant="ghost" className="min-h-11" disabled={busy} onClick={back}>
                    Back
                  </Button>
                  <Button className="min-h-11" disabled={busy || !ready} onClick={() => void runImport()}>
                    {busy
                      ? "Importing…"
                      : needsFileCurrency
                        ? "Choose the file's currency first"
                        : !answered || unsettled
                          ? "Answer the question first"
                          : toWrite === 0
                            ? "Nothing to import"
                            : answered.transactions.length === 0
                              ? `Save ${plural(toWrite, "change")}`
                              : `Import ${plural(answered.transactions.length, "transaction")}`}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
