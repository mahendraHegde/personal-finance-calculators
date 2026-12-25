// UI pieces every CSV importer needs: "which column is which", "what does this value
// mean", and "here's what we couldn't use". Shared by the holdings and transaction
// importers so the mapping experience (and its accessibility/layout fixes) lives once.

import { useId, type ReactNode } from "react";
import { Badge, Field, Select } from "./components";
import { plural } from "./helpers";
import type { CsvTable } from "../../../lib/util/csv";
import { isCreate, namedFrom, newNamed, NEW_ENTITY, pick, type SkippedImportRow } from "../domain/import/common";
import { examples } from "../domain/import/layout";

export interface ColumnSpec<K extends string> {
  key: K;
  label: string;
  hint?: string;
}

/** Grid of "field → which CSV column" dropdowns, one per spec, each with two values of the column
 *  under it. `onChange` receives the field key so a caller can react to a specific field. */
export function ColumnMapGrid<K extends string>({
  specs,
  table,
  value,
  onChange,
}: {
  specs: Array<ColumnSpec<K>>;
  table: CsvTable;
  value: Record<K, string>;
  onChange: (key: K, column: string) => void;
}) {
  const options = [{ value: "", label: "(none)" }, ...table.headers.map((h) => ({ value: h, label: h }))];
  return (
    // One column on a phone (two cramped selects per row is unusable), widening with space.
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {specs.map((s) => (
        <Field key={s.key} label={s.label} hint={value[s.key] ? `In the file: ${examples(table, value[s.key])}` : s.hint}>
          <Select value={value[s.key] ?? ""} onChange={(v) => onChange(s.key, v)} options={options} />
        </Field>
      ))}
    </div>
  );
}

/** Rows of "this value in your file → what it means here", used for mapping a type
 *  column (buy/sell, debit/credit) and for mapping banks / owners / categories onto
 *  existing records (or new ones). `count` shows how many rows carry each value, so the
 *  user can see what matters. */
export function ValueMapRows({
  values,
  options,
  value,
  onChange,
  counts,
  labels,
  hints,
  allowRename,
  emptyLabel = "Nothing to map.",
}: {
  /** The mapping KEYS (usually the raw file values; for pairs, a composite key). */
  values: string[];
  options: Array<{ value: string; label: string }>;
  value: Record<string, string>;
  onChange: (raw: string, mapped: string) => void;
  counts?: Record<string, number>;
  /** Optional display text per key, when the key isn't what the user should read
   *  (e.g. a "category › subcategory" pair keyed by a composite string). */
  labels?: Record<string, string>;
  /** Per-key note under the row, saying where this value will actually end up. The mapping
   *  choices interact (a subcategory carries its own parent), so the outcome has to be visible
   *  rather than inferred. */
  hints?: Record<string, ReactNode>;
  /** Offer a name field whenever the choice is "create": the file's own spelling
   *  ("CM-Groceries", "chali suldid") is often not how you want the record named. */
  allowRename?: boolean;
  emptyLabel?: string;
}) {
  if (values.length === 0) return <p className="text-xs text-slate-400">{emptyLabel}</p>;
  return (
    <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
      {values.map((raw) => (
        // Stacked on a phone (a full-width select is tappable); side-by-side from `sm`.
        <li key={raw} className="p-2">
          {/* Stacked on a phone (a full-width select is tappable); side-by-side from `sm`. */}
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <span className="min-w-0 flex-1 break-words text-sm text-slate-700 sm:truncate" title={raw}>
              {labels?.[raw] ?? raw}
              {pick(counts, raw) ? <span className="ml-1 text-xs text-slate-400">({pick(counts, raw)})</span> : null}
            </span>
            <div className="w-full sm:w-48 sm:shrink-0">
              {/* A renamed "create" is stored as `__new__:<name>`, so show it as "create". */}
              <Select
                value={isCreate(pick(value, raw)) ? NEW_ENTITY : (pick(value, raw) ?? "")}
                onChange={(v) => onChange(raw, v)}
                options={options}
                ariaLabel={`What “${labels?.[raw] ?? raw}” in the file is`}
              />
            </div>
          </div>
          {allowRename && isCreate(pick(value, raw)) && (
            <div className="mt-1 flex items-center gap-2 sm:justify-end">
              <label className="shrink-0 text-xs text-slate-500" htmlFor={`name-${raw}`}>
                name it
              </label>
              <input
                id={`name-${raw}`}
                className="w-full rounded-md border border-slate-200 px-2 py-1 text-sm sm:w-48"
                value={namedFrom(pick(value, raw)) ?? ""}
                placeholder={labels?.[raw] ?? raw}
                onChange={(e) => onChange(raw, e.target.value.trim() ? newNamed(e.target.value) : NEW_ENTITY)}
              />
            </div>
          )}
          {hints?.[raw] ? <p className="mt-1 text-xs text-slate-500 sm:text-right">{hints[raw]}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** Collapsible list of rows an import could NOT use, each with its reason — so nothing is
 *  ever silently dropped. Bounded so a pathological file can't blow up the DOM. */
export function SkippedRowsPanel({
  rows,
  open,
  onToggle,
  cap = 100,
}: {
  rows: SkippedImportRow[];
  open: boolean;
  onToggle: () => void;
  cap?: number;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="rounded-lg border border-slate-200">
      <button onClick={onToggle} aria-expanded={open} className="flex min-h-11 w-full items-center justify-between gap-2 p-2 text-left text-sm">
        <span className="text-slate-600">
          {plural(rows.length, "row")} skipped: nothing is imported from {rows.length === 1 ? "it" : "them"}
        </span>
        <span className="shrink-0 text-xs text-blue-600">{open ? "hide" : "show"}</span>
      </button>
      {open && (
        <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100 text-xs">
          {rows.slice(0, cap).map((r, i) => (
            <li key={`${r.row}-${i}`} className="p-2">
              <div className="flex items-center gap-2">
                <span className="shrink-0 whitespace-nowrap">
                  <Badge tone="amber">row {r.row}</Badge>
                </span>
                <span className="text-slate-600">{r.reason}</span>
              </div>
              <div className="mt-1 truncate text-slate-400">
                {Object.entries(r.cells)
                  .filter(([, v]) => v !== "")
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(" · ")}
              </div>
            </li>
          ))}
          {rows.length > cap && <li className="p-2 text-slate-400">+{rows.length - cap} more…</li>}
        </ul>
      )}
    </div>
  );
}

export interface Answer<T extends string> {
  value: T;
  label: string;
  /** What this answer does, with its figures. */
  detail?: ReactNode;
  /** Why the app thinks this is the likely answer. It is only said: the answer is never picked. */
  likely?: string;
}

/** A question the import can't answer by itself. Nothing is picked for the person: `value` is null
 *  until they tap one, and the caller keeps Import off while it matters. */
export function Question<T extends string>({
  title,
  children,
  answers,
  value,
  onAnswer,
  after,
}: {
  title: string;
  /** The rows or figures the question is about, so it can be answered without knowing the app. */
  children?: ReactNode;
  answers: Array<Answer<T>>;
  value: T | null;
  onAnswer: (v: T) => void;
  /** Shown under the answers: what the chosen one still needs. */
  after?: ReactNode;
}) {
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-labelledby={id}
      className={`rounded-lg border p-3 [overflow-wrap:anywhere] ${value === null ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}
    >
      <p id={id} className="text-sm font-medium text-slate-800">
        {title}
      </p>
      {children !== undefined && <div className="mt-1 space-y-1 text-xs text-slate-600">{children}</div>}
      <div className="mt-2 space-y-2">
        {answers.map((a) => (
          <label
            key={a.value}
            className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border bg-white p-3 text-sm ${
              value === a.value ? "border-blue-500 ring-1 ring-blue-500" : "border-slate-300"
            }`}
          >
            <input type="radio" name={id} checked={value === a.value} onChange={() => onAnswer(a.value)} className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 text-slate-700">
              {a.label}
              {a.detail !== undefined && <span className="mt-0.5 block text-xs text-slate-500">{a.detail}</span>}
              {a.likely !== undefined && <span className="mt-0.5 block text-xs text-blue-700">Likely: {a.likely}</span>}
            </span>
          </label>
        ))}
        {after}
      </div>
    </div>
  );
}

/** What an undo did is at the top of a list or dialog that can be long: show it where it was tapped from. */
const showIt = (el: HTMLElement | null): void => el?.scrollIntoView({ block: "nearest" });

/** What an undo did, and what stayed and why (`undoneText`). */
export function UndoneLines({ lines }: { lines: string[] }) {
  return (
    <div role="status" ref={showIt} className="scroll-mt-28 space-y-1 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
      {lines.map((line, i) => (
        <p key={i} className="break-words">
          {line}
        </p>
      ))}
    </div>
  );
}
