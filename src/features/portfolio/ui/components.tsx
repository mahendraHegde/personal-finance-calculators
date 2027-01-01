// Small, reusable UI primitives + dependency-free SVG charts. Mobile-first
// Tailwind. Kept generic so every screen composes from the same vocabulary.

import { useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChangeEvent, KeyboardEvent, ReactNode, Ref } from "react";
import { ChevronDown, ChevronUp, Eye, EyeOff, SlidersHorizontal } from "lucide-react";
import { ddmmyyyyToIso, formatDdmmyyyy, isoToDdmmyyyy, typedDateToIso } from "../../../lib/util/date";
import { withoutResidue } from "../../../lib/util/format";
import { hasNoDecimals } from "../../../lib/money/currency";
import { numberProblem } from "../../../lib/util/number";
import { ALL, choiceSummary, normalizeChoice, picker, setPicked, type Choice } from "../domain/choice";
import { InfoTip } from "../../../components/retirement/ui";
import { monthAbbr, monthLong } from "./chart-ticks";
import { InDialog } from "./in-dialog";
import { DATE_ID, FieldAround, ReportToDialog, TypedPoints, UnreadableFields, unreadableText, unreadBesideSave, useProblems } from "./number-fields";

export function Button({
  children,
  onClick,
  variant = "primary",
  type = "button",
  disabled,
  atEnd,
  label,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  /** For a screen reader, when the words on the button don't say what it is about. */
  label?: string;
  variant?: "primary" | "ghost" | "danger";
  type?: "button" | "submit";
  disabled?: boolean;
  /** For a button that steps through a row and has come to its end: it looks and reads as disabled, but keeps
   *  the focus of the keyboard. What it does must then change nothing. */
  atEnd?: boolean;
  className?: string;
}) {
  // The primary button saves the dialog it is in: off while a number or a date in it can't be read.
  const cantRead = useContext(UnreadableFields).size > 0 && variant === "primary";
  const styles: Record<string, string> = {
    primary: "bg-blue-600 text-white hover:bg-blue-700 disabled:bg-blue-300",
    ghost: "bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-60 aria-disabled:opacity-60",
    danger: "bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-60",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || cantRead}
      aria-disabled={atEnd || undefined}
      aria-label={label}
      // Exposes the variant so Modal can find the PRIMARY action button for
      // Enter-to-submit (and deliberately never the "danger"/"ghost" ones).
      data-variant={variant}
      className={`rounded-lg px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed ${styles[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
      {children}
    </div>
  );
}

/** A horizontal step indicator for multi-step flows (e.g. the CSV importer).
 *  Highlights the current step, marks completed ones, and stays readable on a phone
 *  (the connector lines collapse, labels stay). Purely presentational. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <>
    {/* On a phone the names don't fit beside each other. */}
    <p className="text-sm font-medium text-slate-600 sm:hidden">
      Step {current + 1} of {steps.length}: {steps[current]}
    </p>
    <ol className="hidden items-center gap-1 text-xs sm:flex sm:gap-2" aria-label="Progress">
      {steps.map((label, i) => {
        const state = i < current ? "done" : i === current ? "active" : "todo";
        return (
          <li key={i} className="flex min-w-0 flex-1 items-center gap-1 sm:gap-2" aria-current={state === "active" ? "step" : undefined}>
            <span
              aria-hidden="true"
              className={
                "flex h-6 w-6 flex-none items-center justify-center rounded-full text-[11px] font-semibold " +
                (state === "active"
                  ? "bg-blue-600 text-white"
                  : state === "done"
                    ? "bg-blue-100 text-blue-700"
                    : "bg-slate-100 text-slate-400")
              }
            >
              {state === "done" ? "✓" : i + 1}
            </span>
            <span className={`truncate ${state === "todo" ? "text-slate-400" : "font-medium text-slate-600"}`}>
              {state === "done" && <span className="sr-only">Completed: </span>}
              {label}
            </span>
            {i < steps.length - 1 && <span className="mx-0.5 hidden h-px flex-1 bg-slate-200 sm:block" />}
          </li>
        );
      })}
    </ol>
    </>
  );
}

/** A card whose body is hidden until the user reveals it. The body is rendered
 *  only when `open`, so callers can gate expensive computation behind it (nothing
 *  runs until you open the section). `variant="eye"` reads as privacy/disclose
 *  (for sensitive figures); "chevron" as expand (for charts/tables). Controlled,
 *  so the parent owns `open` and can lazily compute the data it needs. */
export function RevealCard({
  title,
  subtitle,
  open,
  onToggle,
  variant = "chevron",
  children,
}: {
  title: string;
  subtitle?: string;
  open: boolean;
  onToggle: () => void;
  variant?: "chevron" | "eye";
  children: ReactNode;
}) {
  const Icon = variant === "eye" ? (open ? EyeOff : Eye) : open ? ChevronUp : ChevronDown;
  return (
    <Card>
      <button onClick={onToggle} aria-expanded={open} className="flex w-full items-center justify-between gap-3 text-left">
        <div>
          <h2 className="text-lg font-semibold text-slate-800">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
        </div>
        <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-slate-400">
          <span className="hidden sm:inline">{open ? "Hide" : "Show"}</span>
          <Icon size={18} />
        </span>
      </button>
      {open && <div className="mt-4">{children}</div>}
    </Card>
  );
}

/** Toolbar toggle for a screen's secondary filters, so the toolbar keeps only the everyday
 *  controls. `count` is how many secondary filters are set, shown on the button so a
 *  narrowed list is never a mystery while the panel is closed. */
export function FiltersButton({ open, onToggle, count }: { open: boolean; onToggle: () => void; count: number }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-medium transition ${
        open || count > 0
          ? "border-blue-200 bg-blue-50 text-blue-700"
          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
      }`}
    >
      <SlidersHorizontal size={16} aria-hidden="true" />
      Filters
      {count > 0 && (
        <span className="rounded-full bg-blue-600 px-1.5 text-xs font-semibold text-white">{count}</span>
      )}
    </button>
  );
}

/** The panel a `FiltersButton` opens: labelled fields, two per row on a phone and more as the
 *  screen widens, with an optional "Clear" action. */
export function FiltersPanel({ children, onClear }: { children: ReactNode; onClear?: () => void }) {
  return (
    <Card className="py-3">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3 lg:grid-cols-4">{children}</div>
      {onClear && (
        <div className="mt-2 flex justify-end">
          <button type="button" onClick={onClear} className="text-xs font-medium text-blue-600 hover:underline">
            Clear filters
          </button>
        </div>
      )}
    </Card>
  );
}

/** One choice in a `MultiSelect`. `children` are values ticked and unticked together with
 *  this one (a category's subcategories), listed right below it, indented. `short` is a
 *  shorter name for the trigger's summary, where space is tight on a phone. */
export interface MultiOption {
  value: string;
  label: string;
  short?: string;
  children?: { value: string; label: string }[];
  /** The children's names say enough in the summary, without this one's before them. */
  bare?: true;
}

/** A filter that can pick several values: a select-style button whose text summarises the pick
 *  ("All currencies", "INR, AED", "All except USD"), opening a sheet (a bottom sheet on a phone)
 *  with All / None, an "Only" shortcut per row and, for long lists, a search box. "All except
 *  one" is All, then untick that one. Changes apply as they are made; Done just closes. */
export function MultiSelect({
  title,
  allLabel,
  options,
  value,
  onChange,
  shortSummary,
}: {
  /** Sheet heading, e.g. "Currencies". */
  title: string;
  /** Summary when nothing is filtered out, e.g. "All currencies". */
  allLabel: string;
  options: MultiOption[];
  /** The effective pick (undefined = everything). */
  value: Choice | undefined;
  onChange: (c: Choice) => void;
  /** Said on the button in place of the summary, for a pick whose summary doesn't fit there. The
   *  sheet still shows the summary. */
  shortSummary?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = value ?? ALL;
  const isPicked = picker(current);
  // Names for the summary: the short name, with a subcategory shown under its parent so
  // "All except Food, Groceries" can't be read as the whole Food group.
  const names = new Map<string, string>();
  const allValues: string[] = [];
  for (const o of options) {
    names.set(o.value, o.short ?? o.label);
    allValues.push(o.value);
    for (const c of o.children ?? []) {
      names.set(c.value, o.bare ? c.label : `${o.short ?? o.label} › ${c.label}`);
      allValues.push(c.value);
    }
  }
  // A category picked or left out together with ALL its subcategories reads as just the
  // category ("All except Food", not "All except 3").
  const grouped = (vals: readonly string[]): string[] => {
    const set = new Set(vals);
    const used = new Set<string>();
    const out: string[] = [];
    for (const o of options) {
      if (o.children?.length && set.has(o.value) && o.children.every((c) => set.has(c.value))) {
        out.push(o.value);
        used.add(o.value);
        for (const c of o.children) used.add(c.value);
      }
    }
    for (const v of vals) if (!used.has(v)) out.push(v);
    return out;
  };
  const summary = choiceSummary(value && { ...value, values: grouped(value.values) }, allLabel, (v) => names.get(v) ?? v);
  // Store what the pick SHOWS: every option ticked is "All", every one left out is "None".
  const emit = (c: Choice): void => onChange(normalizeChoice(c, allValues));
  const close = (): void => {
    setOpen(false);
    setQuery("");
  };
  const q = query.trim().toLowerCase();
  // A search keeps a parent whose name OR any child's name matches, and in it only the matching
  // children (all of them when the parent itself matched). Ticking the parent still ticks its
  // WHOLE group, matching or not, as the checkbox's state says.
  const shown = q
    ? options.flatMap((o) => {
        const self = o.label.toLowerCase().includes(q);
        const kids = self ? o.children : o.children?.filter((c) => c.label.toLowerCase().includes(q));
        return self || (kids && kids.length > 0) ? [{ option: o, kids: kids ?? [] }] : [];
      })
    : options.map((o) => ({ option: o, kids: o.children ?? [] }));
  const rowCls = "flex min-h-11 items-center gap-3 rounded-lg px-2 hover:bg-slate-50";
  const onlyBtn = (vals: string[], label: string) => (
    <button
      type="button"
      onClick={() => emit({ except: false, values: vals })}
      className="min-h-11 shrink-0 rounded px-3 text-xs font-medium text-blue-600 hover:bg-blue-50"
      aria-label={`Only ${label}`}
    >
      Only
    </button>
  );
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={`${inputCls} flex items-center justify-between gap-2 bg-white text-left ${value ? "border-blue-300 text-blue-800" : "text-slate-700"}`}
      >
        <span className="truncate">{shortSummary ?? summary}</span>
        <ChevronDown size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
      </button>
      {/* Portalled to <body>: these triggers often sit inside a <label> (Field), and a sheet
          rendered inside it inherits the label's activation, so a backdrop tap that closed it
          was re-delivered to the trigger and opened it straight back up. */}
      {open &&
        createPortal(
          <Modal title={title} onClose={close} autoFocus={false}>
            <div className="mb-2 flex items-center gap-2">
              <Button variant="ghost" onClick={() => emit(ALL)}>
                All
              </Button>
              <Button variant="ghost" onClick={() => emit({ except: false, values: [] })}>
                None
              </Button>
              <span className="ml-auto min-w-0 text-right text-xs text-slate-400">{summary}</span>
            </div>
            {allValues.length > 8 && (
              <div className="mb-2">
                <TextInput value={query} onChange={setQuery} placeholder="Search…" ariaLabel={`Search ${title}`} />
              </div>
            )}
            <ul className="max-h-[50vh] overflow-y-auto">
              {shown.map(({ option: o, kids }) => {
                const group = [o.value, ...(o.children ?? []).map((c) => c.value)];
                const pickedCount = group.filter(isPicked).length;
                const all = pickedCount === group.length;
                return (
                  <li key={o.value}>
                    <div className={rowCls}>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2">
                        <input
                          type="checkbox"
                          className="h-4 w-4 shrink-0"
                          checked={all}
                          ref={(el) => {
                            if (el) el.indeterminate = pickedCount > 0 && !all;
                          }}
                          onChange={() => emit(setPicked(current, group, !all))}
                        />
                        <span className="truncate text-sm text-slate-700">{o.label}</span>
                      </label>
                      {onlyBtn(group, o.label)}
                    </div>
                    {kids.length > 0 && (
                      <ul>
                        {kids.map((c) => (
                          <li key={c.value} className={`${rowCls} pl-8`}>
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2">
                              <input
                                type="checkbox"
                                className="h-4 w-4 shrink-0"
                                checked={isPicked(c.value)}
                                onChange={() => emit(setPicked(current, [c.value], !isPicked(c.value)))}
                              />
                              <span className="truncate text-sm text-slate-600">{c.label}</span>
                            </label>
                            {onlyBtn([c.value], c.label)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
              {shown.length === 0 && <li className="px-2 py-3 text-sm text-slate-400">No matches.</li>}
            </ul>
            <p className="mt-2 text-xs text-slate-400">Tip: tap All, then untick what you want to leave out.</p>
            <div className="mt-3 flex justify-end">
              <Button onClick={close}>Done</Button>
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}

/** The amber note under a return when some foreign-currency amount had no exchange rate for its
 *  own day, so another day's rate stood in. One wording for every screen that shows a return. */
export function ApproxRatesNote({ count, what, fetching }: { count: number; what: [string, string]; fetching: boolean }) {
  if (count <= 0) return null;
  return (
    <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700" role="status">
      Approximate: {count} {count === 1 ? what[0] : what[1]} {count === 1 ? "has" : "have"} a past amount in another currency
      with no exchange rate known for its day, so another day's rate stands in and the currency's gain or loss isn't fully counted.
      {fetching
        ? " Fetching past rates now…"
        : " Past rates are fetched automatically when online; a date or currency the rate source doesn't cover stays approximate."}
    </p>
  );
}

/** What to know about amounts in another currency, for the ⓘ of every total of income and expenses (B07). */
export const OWN_DAY_HELP =
  "An amount in another currency counts at the exchange rate of its own day, so a month that is over stays the same when " +
  "today's rate changes. The app saves the rates on the days you use it, on this device. A day you didn't use it goes by the " +
  "last ones saved before, and the time before the first saved ones goes by those first ones. If a day's rates lack a currency, " +
  "its last rate of up to 6 days before counts, and for today its last known one. Without one, amounts that need it are left out, and a note says so. A rate you typed in Settings counts only since the day the app last got new ones.";

/** The amber line under a total of income or expenses that leaves amounts out, as their day has no
 *  exchange rate (`OnUnrated`). `total` names it, as other figures around it may leave nothing out.
 *  `none`: this device has no rates at all yet, so getting them helps. */
export function LeftOutNote({ total, currencies, none }: { total: string; currencies: ReadonlySet<string>; none: boolean }) {
  if (currencies.size === 0) return null;
  return (
    <p className="mt-2 w-full rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
      Not counted in {total}: amounts in {[...currencies].sort().join(", ")} from days without an exchange rate.
      {none && " This device has no exchange rates yet: get them with Refresh rates in Settings."}
    </p>
  );
}

/** A card's heading. `info` adds an ⓘ after it that explains the card, opened by a tap; `label`
 *  names the heading for that ⓘ when `children` is not plain text. */
export function SectionTitle({ children, info, label }: { children: ReactNode; info?: ReactNode; label?: string }) {
  return (
    <h2 className="mb-3 flex items-center text-lg font-semibold text-slate-800">
      {children}
      {info !== undefined && <InfoTip text={info} label={label ?? (typeof children === "string" ? children : undefined)} large />}
    </h2>
  );
}

const BADGE_TONES = {
  slate: "bg-slate-100 text-slate-600",
  green: "bg-green-100 text-green-700",
  amber: "bg-amber-100 text-amber-700",
  red: "bg-red-100 text-red-700",
  blue: "bg-blue-100 text-blue-700",
} as const;

/** The tones a `Badge` can be painted. Exported so the tables that FEED it are checked against
 *  the same list — as `Record<K, string>` they were checked against nothing. */
export type BadgeTone = keyof typeof BADGE_TONES;

/** Typed rather than `tone?: string`: as a plain string a caller's table of tones was checked
 *  against nothing, and an unknown one fell back to slate in silence. */
export function Badge({
  children,
  tone = "slate",
  title,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  title?: string;
}) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${BADGE_TONES[tone]}`} title={title}>
      {children}
    </span>
  );
}

/** A labelled form control. `error` (shown in red, replacing the hint) marks a
 *  field that blocks Save, so the user sees which input is missing and why. `info` adds an ⓘ
 *  after the label that explains the field, opened by a tap. */
export function Field({
  label,
  children,
  hint,
  error,
  info,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  error?: string;
  info?: ReactNode;
}) {
  // A number in it that can't be read is said first: until it can, the other message is about
  // something the user didn't type. A date only turns the field red ("") and is said beside Save.
  const [problems, report] = useProblems();
  const around = useMemo(() => ({ label, report }), [label, report]);
  error = [...problems.values()][0] || error;
  const name = `mb-1 text-xs font-medium ${error || problems.size > 0 ? "text-red-600" : "text-slate-500"}`;
  const body = (
    <>
      <FieldAround value={around}>{children}</FieldAround>
      {error ? (
        <span className="mt-1 block text-xs font-normal text-red-600" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="mt-1 block text-xs font-normal text-slate-400">{hint}</span>
      ) : null}
    </>
  );
  if (info === undefined) {
    return (
      <label className="block">
        <span className={`flex items-center ${name}`}>{label}</span>
        {body}
      </label>
    );
  }
  // The ⓘ is a button. Inside the label it would be what the label names, and the box would have no
  // name for a screen reader: so it sits beside the label, in the same line.
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center">
      <label className="contents">
        <span className={name}>{label}</span>
        <span className="col-span-2 row-start-2 min-w-0">{body}</span>
      </label>
      <span className="col-start-2 row-start-1 mb-1 flex items-center text-xs font-medium text-slate-500">
        <InfoTip text={info} label={label} large />
      </span>
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none";
/** The box of a field whose text can't be read. */
const inputClsWrong = inputCls.replace("border-slate-300", "border-red-400");

export function TextInput({
  value,
  onChange,
  placeholder,
  type = "text",
  ariaLabel,
  clearWhilePartial,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  /** Dates only: shown, and can't be changed. */
  disabled?: boolean;
  /** For a field with no visible label (the placeholder disappears once it is filled). */
  ariaLabel?: string;
  /** Dates only: while the text isn't a whole real date, emit "" instead of holding the last
   *  date, so a form whose date has a default can't save that default by mistake. */
  clearWhilePartial?: boolean;
}) {
  // A native <input type="date"> renders its display format from the BROWSER's
  // locale (Chrome ignores the element `lang`), so DD/MM can't be forced there.
  // Use an explicit DD/MM/YYYY text field instead — storage stays ISO yyyy-mm-dd.
  if (type === "date") {
    return <DateInput value={value} onChange={onChange} placeholder={placeholder} ariaLabel={ariaLabel} clearWhilePartial={clearWhilePartial} disabled={disabled} />;
  }
  return (
    <input
      type={type}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      className={inputCls}
    />
  );
}

// --- Date field (DD/MM/YYYY display, ISO storage) --------------------------
/** DD/MM/YYYY date field. Emits an ISO `yyyy-mm-dd` string (or `""` when cleared)
 *  via `onChange` once the input parses to a real date; holds partial/invalid input
 *  locally so keystrokes aren't lost. While it does, the parent still has the last good date, so in a
 *  dialog Save is off, and the line beside it says why once the field is left (BUG-133). Leaving it
 *  never changes the form: what moves then is under the next tap. */
function DateInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  clearWhilePartial,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  clearWhilePartial?: boolean;
  disabled?: boolean;
}) {
  const [text, setText] = useState(() => isoToDdmmyyyy(value));
  const [left, setLeft] = useState(false);
  const id = `${DATE_ID}${useId()}`;
  const field = useContext(FieldAround);
  const inDialog = useContext(ReportToDialog) !== null;
  const emitted = useRef(value);
  useEffect(() => {
    // Resync the display only when `value` changes from OUTSIDE (e.g. an edit form
    // opens) — not from our own emit, which would clobber the user mid-typing.
    if (value !== emitted.current) {
      setText(isoToDdmmyyyy(value));
      emitted.current = value;
    }
  }, [value]);
  const handle = (raw: string): void => {
    const formatted = formatDdmmyyyy(raw);
    setText(formatted);
    setLeft(false);
    const iso = typedDateToIso(formatted) ?? (clearWhilePartial ? "" : null);
    if (iso !== null && iso !== emitted.current) {
      emitted.current = iso;
      onChange(iso);
    }
  };
  const dirty = typedDateToIso(text) === null; // non-empty but not yet a real date
  // Not said on every key: each date is half typed for a while. A whole one (dd/mm/yyyy) that is
  // wrong is, at once.
  const said = inDialog && dirty && (left || text.length === 10);
  useUnreadable(id, said ? "" : undefined, dirty ? (said ? (field?.label ?? ariaLabel ?? "") : "") : undefined);
  const commit = (): void => {
    setLeft(true);
    if (dirty && inDialog) return; // the text stays, for the person to correct
    // The range above a list has no Save to keep off. There 20 is 2020 now, and text that isn't a
    // date goes back to the one in use.
    const iso = ddmmyyyyToIso(text);
    if (iso !== null && iso !== emitted.current) {
      emitted.current = iso;
      onChange(iso);
    }
    setText(isoToDdmmyyyy(emitted.current)); // the year in full
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    // The Enter goes on to the Modal, which saves if Save is on: not with half a date.
    if (e.key === "Enter") commit();
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      placeholder={placeholder ?? "dd/mm/yyyy"}
      aria-label={ariaLabel}
      aria-invalid={said ? true : undefined}
      aria-description={said ? "Type it like 31/12/2026" : undefined}
      value={text}
      disabled={disabled}
      onChange={(e: ChangeEvent<HTMLInputElement>) => handle(e.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      className={`${said ? inputClsWrong : inputCls}${disabled ? " cursor-not-allowed opacity-60" : ""}`}
    />
  );
}

/** Tells the `Field` around a field what to say under it, and the dialog that Save has to wait for
 *  it: `named` is what the line beside Save calls it. Before the next key can be pressed, so Enter
 *  right after a comma finds Save off. */
function useUnreadable(id: string, problem: string | undefined, named: string | undefined): void {
  const toField = useContext(FieldAround)?.report;
  const toDialog = useContext(ReportToDialog);
  useLayoutEffect(() => {
    toField?.(id, problem);
    toDialog?.(id, named);
  }, [id, problem, named, toField, toDialog]);
  useLayoutEffect(
    () => () => {
      toField?.(id, undefined);
      toDialog?.(id, undefined);
    },
    [id, toField, toDialog],
  );
}

// Holds the RAW string so partial input ("1.", "-", "1.5") survives keystrokes: callers read it
// with `readNumber` at validation and save. inputMode gives a numeric keypad on mobile without the
// type="number" coercion quirks. Text that isn't a plain number (a comma, above all) is said under
// the field, and keeps the dialog's Save off (number-fields).
export function NumberInput({
  value,
  onChange,
  onBlur,
  placeholder,
  label,
  currency,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  /** What an amount of money is in. Not for a rate or a price per unit: those have decimals in
   *  every currency. */
  currency?: string;
  /** For a field with no `Field` around it to name it. */
  label?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const field = useContext(FieldAround);
  const typedPoints = useContext(TypedPoints);
  const noDecimals = currency !== undefined && hasNoDecimals(currency);
  const whole = noDecimals && (value.includes(",") || typedPoints?.get(value) === true);
  const problem = numberProblem(value, whole);
  useUnreadable(id, problem, problem === undefined ? undefined : (field?.label ?? label ?? ""));
  // Where decimals are written with a comma, a phone's number pad has a comma and no point. Once
  // one was typed, the field asks for the whole keyboard, which has both.
  const [wholeKeyboard, setWholeKeyboard] = useState(false);
  const input = (
    <input
      type="text"
      inputMode={wholeKeyboard ? "text" : "decimal"}
      value={value}
      placeholder={noDecimals ? placeholder?.replace(/\.\d+/, "") : placeholder}
      aria-label={field ? undefined : label}
      aria-invalid={problem ? true : undefined}
      aria-describedby={problem && !field ? `${id}-problem` : undefined}
      disabled={disabled}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        if (e.target.value.includes(",")) setWholeKeyboard(true);
        const note = (text: string, byHand: boolean): void => {
          if (currency && text.includes(".") && !typedPoints?.has(text)) typedPoints?.set(text, byHand);
        };
        note(value, false);
        note(e.target.value, true);
        onChange(e.target.value);
      }}
      onBlur={onBlur}
      className={problem ? inputClsWrong : inputCls}
    />
  );
  if (field || !problem) return input;
  return (
    <span className="block w-full min-w-0">
      {input}
      <span id={`${id}-problem`} className="mt-1 block text-xs font-normal text-red-600" role="alert">
        {problem}
      </span>
    </span>
  );
}

/** The buttons can be in view while the end of the form isn't (`FormButtons`). */
const intoView = (e: HTMLElement | null): void => e?.scrollIntoView({ block: "nearest" });

/** Why a save failed, beside the button that asked for it (`useSaving`), or what it asks first. Nothing
 *  when it went through. */
export function SaveError({ text }: { text: ReactNode }) {
  return typeof text !== "string" ? text : (
    <p ref={intoView} className="break-words text-sm text-red-600" role="alert">
      {text}
    </p>
  );
}

/** Why the dialog's Save is off, when a number in it can't be read: which field it is, as it may be
 *  scrolled out of sight. Nothing otherwise. `Modal` shows it under its content. For a form with a date
 *  there is `FormButtons`. */
function UnreadableNote({ className }: { className: string }) {
  const names = useContext(UnreadableFields);
  if (names.size === 0) return null;
  return <p className={`text-sm text-red-600 ${className}`}>{unreadableText([...names.values()])}</p>;
}

/** The buttons of a form with a date in it, always at the bottom of the dialog (its `Modal` has
 *  `ownNote`), and beside them why Save is off. That comes when the date is left, and must not make
 *  the row higher: the form would move, and a second tap on the same spot could tick a box. A button
 *  on the other side of it has `order-first`. A screen reader is told of a date here, and of a number
 *  at its field. `why`: another reason, which the form says where it belongs, and that can be out of view. */
export function FormButtons({ children, why }: { children: ReactNode; why?: string }) {
  const { dates, number } = unreadBesideSave(useContext(UnreadableFields));
  return (
    <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-white px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="relative min-h-11 min-w-[4.75rem] flex-1">
        {(dates || number || why) && (
          <p className="absolute inset-x-0 top-1/2 line-clamp-4 -translate-y-1/2 text-right text-xs leading-tight text-red-600">
            {dates ? <span role="alert">{dates}</span> : number || why}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

export function Select({
  value,
  onChange,
  options,
  disabled,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
  /** For a select with no visible label, e.g. a sort order. */
  ariaLabel?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`${inputCls}${disabled ? " cursor-not-allowed opacity-60" : ""}`}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** Tab goes round inside the dialog instead of out to the page behind it, also from a place that is no
 *  stop itself, and stays where it is while nothing in the dialog is on. */
function keepInside(e: KeyboardEvent<HTMLDivElement>, dialog: HTMLDivElement | null): void {
  const stops = [...(dialog?.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]") ?? [])].filter(
    (el) => !el.matches(":disabled, [tabindex='-1']") && el.getClientRects().length > 0,
  );
  const onward = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const at = document.activeElement;
  if (!at || stops.some((el) => at.compareDocumentPosition(el) & onward)) return;
  e.preventDefault();
  stops[e.shiftKey ? stops.length - 1 : 0]?.focus();
}

/** What a wizard can do with its dialog. */
export interface DialogHandle {
  close: () => void;
}

export function Modal({
  title,
  children,
  onClose,
  wide = false,
  autoFocus = true,
  scrollPaddingBottom,
  info,
  leave,
  ownNote = false,
  waits,
  ref,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** True while what is in it has only just come up (`useTooSoon`): all of it is off, but not ×. Nor does
   *  a tap outside close it, as the one before can have made it smaller. */
  waits?: boolean;
  /** For a dialog whose buttons are `FormButtons`: they show why Save is off. */
  ownNote?: boolean;
  /** For a dialog that holds work a stray tap must not lose. "busy": it can't be closed, as something
   *  is being saved. A text: a tap outside, or on ×, asks with that text before it closes. */
  leave?: "busy" | string;
  /** For a wizard that closes the dialog itself, asking first as × does (`useBackButton`). */
  ref?: Ref<DialogHandle>;
  /** An ⓘ after the title that explains the dialog, opened by a tap. */
  info?: ReactNode;
  /** Roomier dialog for multi-field forms (holdings, transactions). */
  wide?: boolean;
  /** The height of a bar stuck to the dialog's bottom, in px, so a control focused by keyboard is
   *  scrolled into view above the bar instead of under it. */
  scrollPaddingBottom?: number;
  /** Focus the first field on open. Off for pickers, where it would pop a phone's keyboard
   *  over the list the user came to tap. */
  autoFocus?: boolean;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  const [unread, reportUnread] = useProblems();
  const [typedPoints] = useState(() => new Map<string, boolean>());
  const close = (): void => {
    if (leave === "busy") return;
    if (leave === undefined) return onClose();
    setAsking(true);
    contentRef.current?.scrollTo({ top: 0 });
  };
  useImperativeHandle(ref, () => ({ close }));
  const primary = (): HTMLButtonElement | null | undefined => contentRef.current?.querySelector<HTMLButtonElement>('button[data-variant="primary"]:not([disabled])');

  // Autofocus the first field when the dialog opens, so you can start typing
  // immediately (standard form UX). Without one the dialog itself gets the focus, so the keyboard
  // and a screen reader are in it. When it closes, the focus goes back to where it was.
  useEffect(() => {
    const content = contentRef.current;
    const before = content?.contains(document.activeElement) ? null : document.activeElement;
    const first = autoFocus
      ? content?.querySelector<HTMLElement>(
          "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([disabled]), select:not([disabled]), textarea:not([disabled])",
        )
      : null;
    first?.focus();
    if (!content?.contains(document.activeElement)) content?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && before.isConnected) return before.focus({ preventScroll: true });
      // What opened it is gone (saving took it away): the dialog under this one, so Escape and Tab
      // still work there.
      [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].pop()?.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, []);

  // Enter from a text input triggers the PRIMARY action (Add/Save) — but NOT
  // Delete (danger) or Cancel (ghost), so a stray Enter can never destroy data.
  // Ignored on textarea (newline), <select>/buttons (native behaviour), with a
  // modifier held, during IME composition, or when the primary button is disabled
  // (an invalid form) — matching exactly what a manual click would do.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Tab" || e.key === "Escape") {
      // Dialogs nest: only the one the key was pressed in answers.
      if (e.nativeEvent.isComposing || (e.target as HTMLElement).closest('[role="dialog"]') !== contentRef.current) return;
      if (e.key === "Tab") return keepInside(e, contentRef.current);
      // An open ⓘ closes first, by itself.
      if (!contentRef.current?.querySelector('[role="tooltip"]')) close();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.nativeEvent.isComposing) return;
    const t = e.target as HTMLElement;
    if (t.tagName !== "INPUT") return;
    const inputType = (t as HTMLInputElement).type;
    if (inputType === "checkbox" || inputType === "radio" || inputType === "button" || inputType === "submit") return;
    // This Enter belongs to THIS dialog's field. Dialogs can nest (the holding
    // editor / event form open INSIDE the holding-detail dialog, DOM-nested), so
    // stop it bubbling — otherwise a parent dialog's handler would also fire on the
    // same keystroke and double-trigger its primary action.
    e.stopPropagation();
    const button = primary();
    if (button) {
      e.preventDefault();
      button.click();
    }
  };

  return (
    <div
      // m-0: a parent's space-y would otherwise give the overlay a bottom margin, leaving a strip
      // of the page under it uncovered and tappable.
      className="fixed inset-0 z-50 m-0 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      onClick={waits ? undefined : close}
    >
      <div
        ref={contentRef}
        className={`max-h-[90vh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl outline-none sm:rounded-2xl ${wide ? "max-w-2xl" : "max-w-lg"} ${ownNote ? "scroll-pb-32" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={scrollPaddingBottom ? { scrollPaddingBottom } : undefined}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="flex min-w-0 items-center break-words text-lg font-semibold text-slate-800">
            <span id={titleId} className="min-w-0">{title}</span>
            {info !== undefined && <InfoTip text={info} label={title} large />}
          </h3>
          {/* 44 px square, the size a finger can hit; pulled into the padding so the title row
              keeps its height. */}
          <button
            type="button"
            onClick={close}
            disabled={leave === "busy"}
            aria-label="Close"
            className="-my-2 -mr-3 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
          >
            ×
          </button>
        </div>
        {asking && leave !== undefined && leave !== "busy" && (
          <div className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800" role="alertdialog" aria-label={leave}>
            <p>{leave}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {/* Not the primary button: Enter in a field presses that one, and it must stay the form's. */}
              <Button variant="ghost" className="min-h-11" onClick={() => setAsking(false)}>
                Keep going
              </Button>
              <Button variant="danger" className="min-h-11" onClick={onClose}>
                Leave
              </Button>
            </div>
          </div>
        )}
        <ReportToDialog value={reportUnread}>
          <UnreadableFields value={unread}>
            <InDialog value={{ close: onClose, save: primary }}>
              <TypedPoints value={typedPoints}>
                {waits === undefined ? children : <fieldset disabled={waits} className="contents">{children}</fieldset>}
              </TypedPoints>
            </InDialog>
            {!ownNote && <UnreadableNote className="mt-3 text-right" />}
          </UnreadableFields>
        </ReportToDialog>
      </div>
    </div>
  );
}

export function StatCard({
  label,
  value,
  sub,
  valueClass = "text-slate-800",
  title,
}: {
  label: ReactNode;
  value: string;
  sub?: ReactNode;
  /** Override the value colour (e.g. green/red for a gain). */
  valueClass?: string;
  /** Full-precision figure shown on hover when `value` is abbreviated. */
  title?: string;
}) {
  return (
    <Card>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`mt-1 truncate text-2xl font-semibold ${valueClass}`} title={title}>
        {value}
      </div>
      {sub && <div className="mt-1 text-sm text-slate-500">{sub}</div>}
    </Card>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
      {children}
    </div>
  );
}

export interface Segment {
  label: string;
  value: number;
  color: string;
}

/** Donut chart from segments (dependency-free SVG). */
export function Donut({
  segments,
  size = 160,
  format,
}: {
  segments: Segment[];
  size?: number;
  /** Formats a segment value for the hover label (e.g. money). */
  format?: (v: number) => string;
}) {
  const [hi, setHi] = useState<number | null>(null);
  const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0);
  const r = size / 2 - 12;
  const c = 2 * Math.PI * r;
  const fmt = format ?? ((v: number) => String(v));
  const active = hi !== null ? segments[hi] : null;
  let offset = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <g transform={`translate(${size / 2},${size / 2}) rotate(-90)`}>
          {total > 0 &&
            segments.map((seg, i) => {
              const frac = Math.max(0, seg.value) / total;
              const dash = frac * c;
              const el = (
                <circle
                  key={seg.label}
                  r={r}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={hi === i ? 20 : 16}
                  strokeDasharray={`${dash} ${c - dash}`}
                  strokeDashoffset={-offset}
                  opacity={hi === null || hi === i ? 1 : 0.35}
                  className="cursor-pointer transition-[stroke-width,opacity]"
                  onMouseEnter={() => setHi(i)}
                  onMouseLeave={() => setHi(null)}
                />
              );
              offset += dash;
              return el;
            })}
          {total === 0 && <circle r={r} fill="none" stroke="#e2e8f0" strokeWidth={16} />}
        </g>
      </svg>
      {/* Center read-out: the hovered slice, or the total at rest. */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center leading-tight">
        {active ? (
          <>
            <span className="text-xs text-slate-500">{active.label}</span>
            <span className="text-sm font-semibold text-slate-800">{fmt(Math.max(0, active.value))}</span>
            <span className="text-xs text-slate-400">
              {total > 0 ? Math.round((Math.max(0, active.value) / total) * 100) : 0}%
            </span>
          </>
        ) : (
          <>
            <span className="text-[10px] uppercase tracking-wide text-slate-400">Total</span>
            <span className="text-sm font-semibold text-slate-700">{fmt(total)}</span>
          </>
        )}
      </div>
    </div>
  );
}

/** Grouped income/expense bars, one pair for each month given (dependency-free SVG). */
export function BarTrend({
  data,
  width = 360,
  height = 140,
  format,
}: {
  /** `interest`: the part of `income` that is the app's interest estimate, said in the read-out. */
  data: Array<{ month: string; income: number; expense: number; interest?: number }>;
  width?: number;
  height?: number;
  /** Formats income/expense for the hover read-out (e.g. money). */
  format?: (v: number) => string;
}) {
  const [hi, setHi] = useState<number | null>(null);
  if (data.length === 0) return <EmptyState>No activity yet.</EmptyState>;
  const max = Math.max(1, ...data.flatMap((d) => [d.income, d.expense]));
  const fmt = format ?? ((v: number) => String(v));
  const groupW = width / data.length;
  const barW = Math.min(groupW / 3, 18);
  const active = hi !== null ? data[hi] : null;
  return (
    <div>
      {/* Legend at rest; the hovered month's figures when hovering. */}
      <div className="mb-2 flex min-h-[1.25rem] flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex gap-3 text-slate-500">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-green-600" /> Income
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-red-600" /> Expense
          </span>
        </div>
        {active && (
          <span className="text-slate-600">
            <span className="font-medium">{monthLong(active.month)}</span> ·{" "}
            <span className="text-green-600">+{fmt(active.income)}</span> /{" "}
            <span className="text-red-600">−{fmt(active.expense)}</span>
            {withoutResidue(active.interest ?? 0) > 0 && <span className="text-slate-400"> (income with {fmt(active.interest ?? 0)} estimated interest)</span>}
          </span>
        )}
      </div>
      <svg width="100%" viewBox={`0 0 ${width} ${height + 30}`} preserveAspectRatio="none">
        {data.map((d, i) => {
          const cx = i * groupW + groupW / 2;
          const ih = (d.income / max) * height;
          const eh = (d.expense / max) * height;
          // Label the year under the first bar of each year (data may skip months
          // and cross year boundaries), so "Mar" is never ambiguous on the axis.
          const showYear = i === 0 || d.month.slice(0, 4) !== data[i - 1].month.slice(0, 4);
          return (
            <g key={d.month} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} onClick={() => setHi(i)}>
              {/* full-height hit area so hovering anywhere in the column works */}
              <rect x={i * groupW} y={0} width={groupW} height={height} fill="transparent" />
              <rect x={cx - barW - 1} y={height - ih} width={barW} height={ih} fill="#16a34a" rx={2}
                opacity={hi === null || hi === i ? 1 : 0.4} />
              <rect x={cx + 1} y={height - eh} width={barW} height={eh} fill="#dc2626" rx={2}
                opacity={hi === null || hi === i ? 1 : 0.4} />
              <text x={cx} y={height + 14} textAnchor="middle"
                className={hi === i ? "fill-slate-700 text-[9px] font-medium" : "fill-slate-400 text-[9px]"}>
                {monthAbbr(d.month)}
              </text>
              {showYear && (
                <text x={cx} y={height + 25} textAnchor="middle" className="fill-slate-300 text-[8px]">
                  {d.month.slice(0, 4)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
