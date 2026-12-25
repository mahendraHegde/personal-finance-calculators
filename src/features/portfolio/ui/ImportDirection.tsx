// "Which way did the money go?", on the column step of the bank and card import: what settled it
// (domain/import/direction.ts), one real row of each kind to check it by, the question when
// nothing did, and the choices to read the file another way.

import { useState, type ReactNode } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import type { CsvTable } from "../../../lib/util/csv";
import { formatDate } from "../../../lib/util/format";
import { parseImportDate, parseImportNumber } from "../domain/import/common";
import { isProved, marked, type BalanceProof, type Reading, type ReadingGuess } from "../domain/import/direction";
import type { ImportedTxnKind, TxnAmountMode, TxnCanonicalRow, TxnColumnMap } from "../domain/import/transactions";
import { Field, Select } from "./components";
import { plural } from "./helpers";
import { firstOf } from "./import-figures";
import { Question, ValueMapRows, type Answer } from "./ImportShared";

const AMOUNT_MODES: Array<{ value: TxnAmountMode; label: string }> = [
  { value: "single", label: "One column, all the same way" },
  { value: "sign", label: "One column, the +/− sign says" },
  { value: "debitCredit", label: "Separate columns for out and in" },
  { value: "typeColumn", label: "A type column says" },
];
const BY_BALANCE = { value: "balance" as const, label: "One column, the balance shows it" };
const KINDS = [
  { value: "expense", label: "Money out (expense)" },
  { value: "income", label: "Money in (income)" },
];

const HELP =
  "The same sign means opposite things in two files: a bank writes money out with a minus, and many cards write a purchase without one. So the app checks. If the file has a running balance, the right way to read it is the one whose amounts add up to the changes in that balance (on a card or loan that can be what you owe or the credit left). Some banks print an overdrawn balance without a minus: when the file also says debit or credit, the app finds that too, and asks if it can be read both ways. Without a balance, separate columns or words such as DR and CR settle it. With words and signs together, a minus can mean money out, or a purchase that was taken back, and the app takes the way that fits the rows clearly best. When two ways fit about as well, or nothing in the file says it, you are asked about one row. The next file for this account is read the same way, unless its own balance shows otherwise.";

export function ImportDirection({
  table,
  columns,
  ready,
  noAmounts,
  rows,
  reading,
  guess,
  said,
  proof,
  debt,
  loan,
  dayFirst,
  asking,
  unsettled,
  typeValues,
  typeCounts,
  onReading,
  onType,
}: {
  table: CsvTable;
  columns: TxnColumnMap;
  /** The columns that this way of reading needs are there. */
  ready: boolean;
  noAmounts: boolean;
  /** The rows as read now. */
  rows: readonly TxnCanonicalRow[];
  reading: Reading;
  guess: ReadingGuess;
  /** The person said how to read it. */
  said: boolean;
  proof: BalanceProof | null;
  debt: boolean | null;
  loan: boolean;
  dayFirst: boolean;
  /** The question about one row, while it has no answer. */
  asking: ReadingGuess["ask"];
  /** Still open which way the money went. */
  unsettled: boolean;
  typeValues: string[];
  typeCounts: Record<string, number>;
  onReading: (r: Reading) => void;
  onType: (raw: string, kind: ImportedTxnKind | "ignore") => void;
}) {
  const [changing, setChanging] = useState(false);
  const { mode } = reading;

  const cell = (column: string | undefined, row = asking?.row): string => (row !== undefined && column ? (table.rows[row]?.[column] ?? "").trim() : "");
  const answer = (value: ImportedTxnKind, label: string): Answer<ImportedTxnKind> => {
    const { reading: read, out, in: inn, open, kinds } = asking!.answers[value];
    const all = open === 0 && (out === 0 || inn === 0) ? `Every row is then money ${out === 0 ? "in" : "out"}.` : `${plural(out, "row")} ${out === 1 ? "is" : "are"} then money out, and ${inn} money in.`;
    const rest = open === 0 ? "" : ` ${open === 1 ? "One more has" : `${open} more have`} ${asking!.words ? "another word, and you say next what that means" : "nothing that shows it, and the review names it"}.`;
    const { other: at } = asking!;
    // The two answers can come to the same numbers of rows: one with the other sign tells them apart.
    const other = at !== undefined && `${cell(columns.note, at) || `Row ${at + 1}`}, ${cell(columns.amount, at)}, is then money ${kinds.get(at + 1) === "income" ? "in" : "out"}. `;
    const below = read.belowZero ? " The balances in the file are then below zero." : "";
    return { value, label, detail: `${other || ""}${all}${rest}${below}` };
  };
  const question = (): ReactNode => {
    const spent = answer("expense", loan ? "It adds to what I owe (money out)" : "I spent it (money out)");
    if (debt === true && !loan && !asking!.words && !asking!.unlike) spent.likely = "on a card, most rows are purchases.";
    else if (debt === false && !asking!.words && cell(columns.amount).startsWith("-")) spent.likely = "a bank usually writes money out with a minus.";
    const day = parseImportDate(cell(columns.date), dayFirst);
    // Many banks print 0.00 in the column that isn't used.
    const amount = [columns.amount, columns.credit].map((c) => cell(c)).find((a) => parseImportNumber(a)) ?? "";
    return (
      <Question<ImportedTxnKind>
        title={`${cell(columns.note) || "One row"}, ${amount}${day ? ` on ${formatDate(day)}` : ""}. ${loan ? "Does this add to the loan, or pay it off?" : "Did you spend this or receive it?"}`}
        value={null}
        onAnswer={(kind) => onReading(asking!.answers[kind].reading)}
        answers={[spent, answer("income", loan ? "It pays the loan off (money in)" : "I received it (money in)")]}
      >
        <p>
          {asking!.balance
            ? `The ${columns.credit ? "columns" : asking!.words ? "words" : "minus signs"} in the file say one thing and its balance another, unless the account is overdrawn and the bank leaves out the minus. One answer sets it for all rows.`
            : asking!.unlike
            ? "It looks the other way round than your last file for this account, and its balance fits both. One answer sets it for all rows, and for the next files."
            : asking!.words
            ? "The words in the file and the minus signs fit together in two ways, so one answer sets it for all of them."
            : "Nothing in the file says for sure which way its rows went, so one answer sets it for all of them."}
        </p>
        {mode === "single" && proof && proof.against > 0 && proof.agree > 0 && (
          <p>Its balance shows that they didn't all go the same way. The review names the ones that went the other way, and you can turn them round there.</p>
        )}
      </Question>
    );
  };

  // An example is a row the balance shows, when there is one.
  const shown = rows.filter((r) => !proof?.unchecked.includes(r.row));
  const example = (kind: ImportedTxnKind): string => firstOf(shown, kind) ?? firstOf(rows, kind) ?? "none in this file";

  const by = said ? undefined : guess.by;

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3 [overflow-wrap:anywhere]">
      <p className="flex items-center text-sm font-medium text-slate-700">
        Which way did the money go?
        <InfoTip large label="Which way did the money go?" text={HELP} />
      </p>

      {noAmounts && (
        <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          No row has an amount in the “{columns.amount}” column. Choose the column that has the amounts.
        </p>
      )}
      {ready && !unsettled && !noAmounts && (
        <div className={`rounded-lg p-3 text-xs ${by === "balance" ? "bg-emerald-50 text-emerald-800" : "bg-slate-50 text-slate-600"}`}>
          {by === "balance" && proof && (
            <p className="font-medium">
              The file's own balance shows it: {proof.agree} of {proof.steps} change{proof.steps === 1 ? "" : "s"} in the balance {proof.steps === 1 ? "adds" : "add"} up.
            </p>
          )}
          {by === "columns" && <p className="font-medium">Money out and money in have their own columns.</p>}
          {by === "words" && <p className="font-medium">{mode === "typeColumn" ? `The words in the “${columns.type}” column say it.` : marked(table, columns) ? "The CR and DR next to the amounts say it." : `The words in the “${columns.type}” column say what a minus means: money ${reading.expenseIsNegative ? "out" : "in"}.`}</p>}
          <p>Money out: {example("expense")}</p>
          <p>Money in: {example("income")}</p>
        </div>
      )}
      {ready && !unsettled && proof && !isProved(proof, mode) && (
        <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          Read this way, the rows add up to the file's balance in only {proof.agree} of {proof.steps} places. Check the two rows above, or the columns.
        </p>
      )}

      {asking && question()}

      {mode === "typeColumn" && columns.type && ((unsettled && !asking) || changing) && (
        <div>
          <p className="mb-1 text-sm font-medium text-slate-600">What does each type mean?</p>
          <ValueMapRows
            values={typeValues}
            counts={typeCounts}
            labels={{ "": "(nothing)" }}
            options={[{ value: "", label: "Choose…" }, ...KINDS, { value: "ignore", label: "🚫 Skip these rows" }]}
            value={reading.typeMap}
            onChange={(raw, v) => v !== "" && onType(raw, v as ImportedTxnKind | "ignore")}
            emptyLabel="That column has no values. Pick a different column."
          />
        </div>
      )}

      {changing ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="How does the file say it?">
            <Select value={mode} onChange={(v) => onReading({ ...reading, mode: v as TxnAmountMode, minusIsReversal: undefined, columnsTurned: undefined, takesBack: undefined })} options={columns.balance ? [...AMOUNT_MODES, BY_BALANCE] : AMOUNT_MODES} />
          </Field>
          {mode === "single" && (
            <Field label="Every row is" hint="One with a minus is the other way round.">
              <Select value={reading.singleKind} onChange={(v) => onReading({ ...reading, singleKind: v as ImportedTxnKind })} options={KINDS} />
            </Field>
          )}
          {(mode === "sign" || mode === "balance") && (
            <Field label={mode === "sign" ? "A minus means" : "When the balance goes down, it was"}>
              <Select
                value={reading.expenseIsNegative ? "expense" : "income"}
                onChange={(v) => onReading({ ...reading, expenseIsNegative: v === "expense" })}
                options={KINDS}
              />
            </Field>
          )}
          {mode === "debitCredit" && (
            <Field label="The two columns are" hint="In a file written from the bank's side, a debit is money in.">
              <Select
                value={reading.columnsTurned ? "turned" : "named"}
                onChange={(v) => onReading({ ...reading, columnsTurned: v === "turned" ? true : undefined })}
                options={[
                  { value: "named", label: "Money out, then money in, as you picked them" },
                  { value: "turned", label: "The other way round" },
                ]}
              />
            </Field>
          )}
          {mode === "debitCredit" && (
            <Field label="A minus in these columns means" hint="It matters only when every amount in a column has one. Where only some do, it is always a reversal.">
              <Select
                value={reading.minusIsReversal ? "reversal" : "nothing"}
                onChange={(v) => onReading({ ...reading, minusIsReversal: v === "reversal" })}
                options={[
                  { value: "nothing", label: "Nothing, it's how the bank writes it" },
                  { value: "reversal", label: "A reversal: the money came back" },
                ]}
              />
            </Field>
          )}
        </div>
      ) : (
        <button type="button" className="min-h-11 text-sm text-blue-600" onClick={() => setChanging(true)}>
          Read it another way
        </button>
      )}
    </div>
  );
}
