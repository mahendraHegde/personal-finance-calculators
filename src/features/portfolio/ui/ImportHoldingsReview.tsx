// The last step of the holdings import: what will change, before anything is saved. One card per
// holding, the questions only the person can answer, and every balance the trades move.

import { useState, type ReactNode } from "react";
import { formatMoney } from "../../../lib/util/format";
import { InfoTip } from "../../../components/retirement/ui";
import type { CurrencyCode } from "../../../lib/money/currency";
import type { AssetClass, Holding } from "../model/types";
import {
  changesSomething,
  type AlikeChoice,
  type AmbiguousMatch,
  type HoldingCandidate,
  type ImportPlan,
  type LeftRow,
  type MineChoice,
  type PlannedHolding,
} from "../domain/import/holdings";
import { NEW_ENTITY, SKIP_ROWS } from "../domain/import/common";
import { Badge, Button, Field, Select } from "./components";
import { Question } from "./ImportShared";
import { daysText, entryText, totalText, unitsText } from "./holdings-review";
import { effectText, type ImportEffect } from "./import-figures";
import { plural } from "./helpers";

/** Cards, entries and rows drawn at a time. */
const CARDS = 20;
const ENTRIES = 5;
const NOTES = 3;
const ROWS = 50;

/** The entries a "replace or add" question is about, a few at first. */
function TypedEntries({ p, currency }: { p: PlannedHolding; currency: CurrencyCode }) {
  const [all, setAll] = useState(false);
  const mine = p.mine!;
  const shown = all ? mine.entries : mine.entries.slice(0, ENTRIES);
  return (
    <>
      <p className="font-medium text-slate-700">You typed:</p>
      <ul className="list-disc space-y-0.5 pl-4">
        {shown.map((e) => (
          <li key={e.id}>{entryText(e, currency)}</li>
        ))}
      </ul>
      {shown.length < mine.entries.length && (
        <button type="button" onClick={() => setAll(true)} className="min-h-11 text-blue-600 hover:underline">
          Show the other {mine.entries.length - shown.length}
        </button>
      )}
      {mine.entries.length > 1 && <p>Together: {totalText(mine, currency)}.</p>}
    </>
  );
}

/** What to know before answering, what Replace would lose first (`MineQuestion.notes`). */
export function Notes({ notes }: { notes: readonly string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? notes : notes.slice(0, NOTES);
  return (
    <>
      {shown.map((n) => (
        <p key={n} className="text-amber-800">
          {n}
        </p>
      ))}
      {shown.length < notes.length && (
        <button type="button" onClick={() => setAll(true)} className="min-h-11 text-blue-600 hover:underline">
          {notes.length - shown.length} more {notes.length - shown.length === 1 ? "note" : "notes"}
        </button>
      )}
    </>
  );
}

function MineQuestion({ p, currency, onAnswer }: { p: PlannedHolding; currency: CurrencyCode; onAnswer: (v: MineChoice) => void }) {
  const mine = p.mine!;
  const { adds } = mine;
  const brings = [adds.buys > 0 ? plural(adds.buys, "buy") : "", adds.sells > 0 ? plural(adds.sells, "sale") : ""].filter(Boolean).join(" and ");
  const dividends = plural(mine.dividends.length, "dividend");
  return (
    <Question<MineChoice>
      title={`${p.name} has entries you typed. Does the file replace them, or add to them?`}
      value={mine.choice}
      onAnswer={onAnswer}
      answers={[
        {
          value: "replace",
          label: "Replace mine with the file",
          detail: (
            <>
              <b className="font-medium text-slate-700">{totalText(mine.ifReplace, currency)}</b> after the import. Your {plural(mine.entries.length, "entry", "entries")}{" "}
              above {mine.entries.length === 1 ? "is" : "are"} taken out{mine.replacesDividends ? `, and so ${mine.dividends.length === 1 ? "is" : "are"} your ${dividends}, as the file has its own` : ""}
              {!mine.replacesDividends && mine.dividends.length > 0 ? `. Your ${dividends} stay${mine.dividends.length === 1 ? "s" : ""}, as the file has none` : ""}. Undoing the import puts {mine.entries.length === 1 && !mine.replacesDividends ? "it" : "them"} back.
            </>
          ),
          likely: mine.likely?.answer === "replace" ? mine.likely.why : undefined,
        },
        {
          value: "add",
          label: "Add to mine",
          detail: (
            <>
              <b className="font-medium text-slate-700">{totalText(mine.ifAdd, currency)}</b> after the import. Right when the file has trades you didn't type. A trade in both
              counts twice.
            </>
          ),
          likely: mine.likely?.answer === "add" ? mine.likely.why : undefined,
        },
      ]}
    >
      <TypedEntries p={p} currency={currency} />
      <p>
        <span className="font-medium text-slate-700">The file adds:</span> {brings}, {daysText(adds.from, adds.to)}: {totalText(adds, currency)}.
      </p>
      <Notes notes={mine.notes} />
      <p className="flex items-center">
        More about the two answers
        <InfoTip
          large
          label="More about the two answers"
          text="Replace deletes the entries listed here, as if you had removed each one yourself: if one took money out of a linked account or put some in, that money moves back, and the file's trades move theirs. Where the file has the same trade, its row keeps your note, and what you marked: that it was everything, or that its money is on record elsewhere. Values you entered for the holding stay. Undo, here or in Settings, Import history, brings the entries back."
        />
      </p>
    </Question>
  );
}

/** Which of the holdings there are a security of the file is, if any. */
function WhereQuestion({ a, accountId, accountName, onAnswer }: { a: AmbiguousMatch; accountId: string; accountName: (id: string | undefined) => string; onAnswer: (v: string) => void }) {
  const inAccount = accountName(accountId || undefined);
  const detail = (c: HoldingCandidate): ReactNode => (
    <>
      In {accountName(c.accountId)}
      {(c.accountId ?? "") === accountId ? "" : `, not in ${inAccount}, which you chose for this import`}
      {c.archived ? ". It is settled or not tracked any more, so it doesn't count in your totals" : ""}. It has {totalText(c, c.currency)}.{" "}
      {c.has === 0
        ? `${a.rows === 1 ? "The row isn't" : `None of the ${plural(a.rows, "row")} is`} in it yet.`
        : c.has === a.rows
          ? `${a.rows === 1 ? "The row is" : `${a.rows === 2 ? "Both rows" : `All ${plural(a.rows, "row")}`} are`} in it already, so nothing is added.`
          : `${c.has} of the ${plural(a.rows, "row")} ${c.has === 1 ? "is" : "are"} in it already, so only the other ${a.rows - c.has} ${a.rows - c.has === 1 ? "is" : "are"} added.`}
    </>
  );
  return (
    <Question<string>
      title={`Is ${a.name} in the file ${a.candidates.length === 1 ? "a holding you already have" : "one of these holdings"}?`}
      value={a.choice}
      onAnswer={onAnswer}
      answers={[
        ...a.candidates.map((c) => ({
          value: c.id,
          label: `Yes, it is ${c.name}`,
          detail: detail(c),
          likely: a.likely === c.id ? "it already has rows with the same day, units and price." : undefined,
        })),
        {
          value: NEW_ENTITY,
          label: "No, it is a separate one",
          detail: `A new holding in ${inAccount} with ${a.rows === 1 ? "this row" : a.rows === 2 ? "both rows" : `all ${plural(a.rows, "row")}`}. Right when you hold the same thing twice, such as in two accounts. If it is ${a.candidates.length === 1 ? "the one above" : "one of the above"}, it counts twice.`,
        },
        { value: SKIP_ROWS, label: "Leave it out", detail: `${a.rows === 1 ? "Its row isn't" : "Its rows aren't"} imported this time.` },
      ]}
    />
  );
}

/** Rows that look like entries the holding has: the same ones, or others? */
function AlikeQuestion({ p, currency, onAnswer }: { p: PlannedHolding; currency: CurrencyCode; onAnswer: (v: AlikeChoice) => void }) {
  const [all, setAll] = useState(false);
  const { pairs, ifSame, ifDifferent, likely, choice } = p.alike!;
  const shown = all ? pairs : pairs.slice(0, ENTRIES);
  const one = pairs.length === 1;
  return (
    <Question<AlikeChoice>
      title={one ? "Is this row an entry you already have?" : `Are these ${pairs.length} rows entries you already have?`}
      value={choice}
      onAnswer={onAnswer}
      answers={[
        {
          value: "same",
          label: one ? "Yes, it is the same" : "Yes, they are the same",
          detail: (
            <>
              <b className="font-medium text-slate-700">{totalText(ifSame, currency)}</b> after the import. {one ? "The row isn't" : "The rows aren't"} added, and what you have stays as it is. The
              app remembers it, so this file won't ask again.
            </>
          ),
          likely: likely === "same" ? "nothing in them differs, and the file has no other row for what you have." : undefined,
        },
        {
          value: "different",
          label: one ? "No, it is another one" : "No, they are others",
          detail: (
            <>
              <b className="font-medium text-slate-700">{totalText(ifDifferent, currency)}</b> after the import. {one ? "The row is" : "The rows are"} added too. If {one ? "it is" : "they are"} the same,{" "}
              {one ? "it counts" : "they count"} twice.
            </>
          ),
        },
      ]}
    >
      <p>
        {one ? "It has" : "They have"} the same day and units, or amount, as {one ? "one" : "ones"} in this holding, but not all the same details. That happens when a column was matched differently in an
        earlier import, or when you typed {one ? "it" : "them"} in yourself.
      </p>
      <ul className="space-y-1">
        {shown.map(({ row, line, stored }) => (
          <li key={row.id}>
            <span className="font-medium text-slate-700">Row {line}:</span> {entryText({ ...row, note: undefined }, currency)}
            <br />
            <span className="font-medium text-slate-700">You have:</span> {entryText({ ...stored, note: stored.note === "Imported" ? undefined : stored.note }, currency)}
          </li>
        ))}
      </ul>
      {shown.length < pairs.length && (
        <button type="button" onClick={() => setAll(true)} className="min-h-11 text-blue-600 hover:underline">
          Show the other {pairs.length - shown.length}
        </button>
      )}
    </Question>
  );
}

/** Rows that aren't imported, each with a tick to import it after all. */
function LeftRows({ title, hint, action, rows, currency, open: startOpen, onTick }: {
  title: string;
  hint: string;
  /** What a tick does, for a screen reader. */
  action: string;
  rows: LeftRow[];
  currency: CurrencyCode;
  open: boolean;
  onTick: (id: string, on: boolean) => void;
}) {
  // A ticked row stays in sight when the card is drawn anew.
  const [open, setOpen] = useState(startOpen || rows.some((l) => l.anyway));
  const [cap, setCap] = useState(ROWS);
  if (rows.length === 0) return null;
  return (
    <div className="text-xs text-slate-500">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-11 w-full items-center justify-between gap-2 text-left">
        <span>{title}</span>
        <span className="shrink-0 text-blue-600">{open ? "hide" : "show"}</span>
      </button>
      {open && (
        <>
          <p>{hint}</p>
          <ul>
            {rows.slice(0, cap).map((l) => (
              <li key={l.id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-slate-700">
                  <input type="checkbox" checked={l.anyway} onChange={(e) => onTick(l.id, e.target.checked)} className="h-5 w-5 shrink-0" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="sr-only">{action} </span>Row {l.line}: {entryText(l.entry, currency)}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {rows.length > cap && (
            <button type="button" onClick={() => setCap((n) => n + ROWS)} className="min-h-11 text-blue-600 hover:underline">
              Show {Math.min(ROWS, rows.length - cap)} more of {rows.length}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** The rows of one holding that aren't imported: the ones it has, and the ones that were deleted. */
function LeftOfHolding({ p, onAnyway }: { p: PlannedHolding; onAnyway: (id: string, on: boolean) => void }) {
  if (p.currency === null) return null;
  const known = p.left.filter((l) => l.why === "known");
  const deleted = p.left.filter((l) => l.why === "deleted");
  const ticked = (rows: LeftRow[]): number => rows.filter((l) => l.anyway).length;
  const [again, back] = [ticked(known), ticked(deleted)];
  return (
    <>
      <LeftRows
        title={`${plural(known.length, "row")} already imported before${again > 0 ? `, ${again} ticked to import again` : `, left as ${known.length === 1 ? "it is" : "they are"}`}.`}
        hint="Tick one only if it is another trade with the very same figures, such as the same purchase in a second folio. It then counts too."
        action="Import it anyway:"
        rows={known}
        currency={p.currency}
        open={false}
        onTick={onAnyway}
      />
      <LeftRows
        title={`${plural(deleted.length, "row")} you deleted after an earlier import${back > 0 ? `, ${back} ticked to bring back` : ", left out"}.`}
        hint="Tick one to bring it back."
        action="Bring it back:"
        rows={deleted}
        currency={p.currency}
        open
        onTick={onAnyway}
      />
    </>
  );
}

/** "Was → will be", with one side only when they are the same or there was none (a new holding). */
function Change({ label, before, after }: { label: string; before: string | null; after: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 sm:block">
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="text-right tabular-nums text-slate-700 sm:text-left">
        {before === null || before === after ? (
          after
        ) : (
          <>
            <span className="text-slate-400">{before} →</span> {after}
          </>
        )}
      </dd>
    </div>
  );
}

function HoldingCard({
  p,
  ticked,
  onTick,
  classOptions,
  onClass,
  onMine,
  onCurrency,
  onAlike,
  onAnyway,
  elsewhere,
}: {
  p: PlannedHolding;
  ticked: boolean;
  onTick: (on: boolean) => void;
  classOptions: Array<{ value: AssetClass; label: string }>;
  onClass: (c: AssetClass) => void;
  onMine: (v: MineChoice) => void;
  onCurrency: (c: CurrencyCode) => void;
  onAlike: (v: AlikeChoice) => void;
  onAnyway: (id: string, on: boolean) => void;
  /** What to know about where the holding is: in another account, or not tracked. */
  elsewhere: string | null;
}) {
  // Without a currency the figures are only numbers: no sign is shown that nobody chose.
  const money = (v: number | null): string => (v === null ? "not known" : p.currency ? formatMoney(v, p.currency) : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));
  const units = (v: number | null): string => (v === null ? "none" : unitsText(v));
  const waiting = p.open.includes("mine") || p.open.includes("alike");
  const unsure = "answer below";
  const isNew = p.existingHoldingId === null;
  const symbols = p.symbols.filter((s) => s.toUpperCase() !== p.name.toUpperCase());
  return (
    <li className={`rounded-lg border border-slate-200 p-3 ${ticked ? "" : "bg-slate-50"}`}>
      <label className="-my-1 flex min-h-11 cursor-pointer items-center gap-3">
        <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} className="h-5 w-5 shrink-0" />
        <span className={`min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere] ${ticked ? "text-slate-800" : "text-slate-500"}`}>{p.name}</span>
        <Badge tone={isNew ? "green" : "slate"}>{isNew ? "new" : "yours already"}</Badge>
      </label>
      {!ticked ? (
        <p className="text-xs text-slate-500">Left out: nothing is imported into it.</p>
      ) : (
        <div className="space-y-2">
          {symbols.length > 0 && <p className="text-xs text-slate-500 [overflow-wrap:anywhere]">In the file: {symbols.join(", ")}</p>}
          {elsewhere !== null && <p className="text-xs text-amber-800 [overflow-wrap:anywhere]">{elsewhere}</p>}
          {p.currencyOptions.length > 0 && (
            <Question<CurrencyCode>
              title={`Which currency is ${p.name} in?`}
              value={p.currency}
              onAnswer={onCurrency}
              answers={p.currencyOptions.map((c) => ({ value: c, label: c, detail: `Only its ${c} rows are imported. The others are left out, as amounts aren't converted.` }))}
            >
              <p>The file has rows for it in {p.currencyOptions.join(" and ")}. A holding has one currency.</p>
            </Question>
          )}
          <dl className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-3 sm:gap-3">
            <Change label="Units" before={isNew ? null : units(p.before.units)} after={waiting ? unsure : units(p.after.units)} />
            <Change label="Invested" before={isNew ? null : money(p.before.invested)} after={waiting ? unsure : money(p.after.invested)} />
            <Change label="Value" before={isNew ? null : money(p.before.closed ? 0 : p.before.value)} after={waiting ? unsure : money(p.after.closed ? 0 : p.after.value)} />
          </dl>
          {isNew && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="shrink-0">Type</span>
              <div className="w-full sm:w-56">
                <Select value={p.assetClass} onChange={(v) => onClass(v as AssetClass)} options={classOptions} ariaLabel={`Type of ${p.name}`} />
              </div>
            </div>
          )}
          <p className="text-xs text-slate-500">
            {p.newEvents.length > 0 ? `Adds ${plural(p.newEvents.length, "transaction")}, ${daysText(p.from!, p.to!)}.` : p.open.includes("alike") ? "Adds nothing before you answer below." : "Adds nothing new."}
          </p>
          <LeftOfHolding p={p} onAnyway={onAnyway} />
          {p.voided.length > 0 && (
            <div className="text-xs text-amber-800">
              <p>The file shows these as cancelled, and an earlier import saved them. They are taken out:</p>
              <ul className="list-disc pl-4">
                {p.voided.map((e) => (
                  <li key={e.id}>
                    {entryText({ ...e, note: undefined }, p.currency!)}
                    {e.type === "valuation" && ", typed for what was left after that sale"}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {p.warnings.map((w) => (
            <p key={w} className="text-xs text-amber-800">
              {w}
            </p>
          ))}
          {p.mine && <MineQuestion p={p} currency={p.currency!} onAnswer={onMine} />}
          {p.alike && <AlikeQuestion p={p} currency={p.currency!} onAnswer={onAlike} />}
        </div>
      )}
    </li>
  );
}

export interface HoldingsReviewProps {
  /** Every holding, ticked or not. */
  plan: ImportPlan;
  /** What gets written: the plan without the unticked ones. */
  chosen: ImportPlan;
  leftOut: ReadonlySet<string>;
  onTick: (key: string, on: boolean) => void;
  fileName: string;
  /** The account of this import, "" for none, and what each account is called. */
  accountId: string;
  accountName: (id: string | undefined) => string;
  /** The holdings there are, for where one is that isn't in this account. */
  holdings: ReadonlyMap<string, Holding>;
  ownerName: string;
  /** What the file states nothing for is stored in this currency; null until it is chosen. */
  currency: CurrencyCode | null;
  currencyOptions: Array<{ value: string; label: string }>;
  onCurrency: (c: CurrencyCode) => void;
  /** Null while it is worked out, or while a question is open. */
  effect: ImportEffect | null;
  payouts: string[];
  onOverride: (symbol: string, value: string) => void;
  classOptions: Array<{ value: AssetClass; label: string }>;
  onClass: (symbol: string, c: AssetClass) => void;
  onMine: (holdingId: string, v: MineChoice) => void;
  onHoldingCurrency: (key: string, c: CurrencyCode) => void;
  onAlike: (holdingId: string, v: AlikeChoice) => void;
  onAnyway: (rowId: string, on: boolean) => void;
}

function Panel({ title, info, children }: { title: string; info?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 p-3 text-sm">
      <h4 className="flex items-center text-xs font-medium text-slate-500">
        {title}
        {info !== undefined && <InfoTip text={info} label={title} large />}
      </h4>
      <div className="mt-1 space-y-1 text-slate-700">{children}</div>
    </section>
  );
}

export function HoldingsReview(r: HoldingsReviewProps) {
  const [cards, setCards] = useState(CARDS);
  const { plan, chosen } = r;
  const t = chosen.totals;
  // The ones that ask something first, answered or not, so a card doesn't move once it is answered.
  const asks = (p: PlannedHolding): boolean => p.alike !== null || p.mine !== null || p.currencyOptions.length > 0;
  // Nothing new but what was ticked in it: it stays where it is on the screen when that is done.
  const nothingNew = (p: PlannedHolding): boolean => p.alike === null && p.voided.length === 0 && p.newEvents.length === p.left.filter((l) => l.anyway).length;
  const changing = plan.holdings.filter((p) => !nothingNew(p));
  const ordered = [...changing.filter(asks), ...changing.filter((p) => !asks(p))];
  const same = plan.holdings.filter(nothingNew);
  const dated = chosen.holdings.filter((p) => p.from !== null);
  const from = dated.reduce<string | null>((min, p) => (min === null || p.from! < min ? p.from : min), null);
  const to = dated.reduce<string | null>((max, p) => (max === null || p.to! > max ? p.to : max), null);
  const adding = chosen.holdings.filter(changesSomething);
  const unstated = chosen.holdings.filter((p) => p.currencyFromDefault);
  const open = chosen.holdings.some((p) => p.open.length > 0) || chosen.ambiguous.some((a) => a.choice === null);
  const card = (p: PlannedHolding): ReactNode => {
    const h = p.existingHoldingId ? r.holdings.get(p.existingHoldingId) : undefined;
    const where: string[] = [];
    if (h && (h.accountId ?? "") !== r.accountId) where.push(`This one is in ${r.accountName(h.accountId)}, and its rows go there.`);
    if (h?.archived) where.push("This one is settled or not tracked any more: it doesn't count in your totals, and neither do the rows added to it.");
    return (
      <HoldingCard
        key={p.key}
        p={p}
        ticked={!r.leftOut.has(p.key)}
        onTick={(on) => r.onTick(p.key, on)}
        classOptions={r.classOptions}
        onClass={(c) => r.onClass(p.symbol, c)}
        onMine={(v) => r.onMine(p.key, v)}
        onCurrency={(c) => r.onHoldingCurrency(p.key, c)}
        onAlike={(v) => r.onAlike(p.key, v)}
        onAnyway={r.onAnyway}
        elsewhere={where.length > 0 ? where.join(" ") : null}
      />
    );
  };
  return (
    <>
      <Panel title="What this import does">
        <p>
          <b className="font-medium">{r.fileName}</b> into <b className="font-medium">{r.accountName(r.accountId || undefined)}</b>. New holdings belong to {r.ownerName}.
        </p>
        <p>
          {plural(t.newEvents, "transaction")}
          {from !== null && to !== null ? `, ${daysText(from, to)},` : ""} in{" "}
          {t.newHoldings === adding.length && t.newHoldings > 0
            ? plural(t.newHoldings, "new holding")
            : `${plural(adding.length, "holding")}${t.newHoldings > 0 ? `, ${t.newHoldings} of them new` : ""}`}
          .
        </p>
        {t.removedEvents > 0 && <p>{plural(t.removedEvents, "entry", "entries")} of yours taken out. Undo puts {t.removedEvents === 1 ? "it" : "them"} back.</p>}
        {t.duplicates > 0 && <p className="text-xs text-slate-500">{plural(t.duplicates, "row")} already imported before: not added again, and listed below.</p>}
        <p className="text-xs text-slate-500">Nothing is saved until you press Import.</p>
      </Panel>

      {unstated.length > 0 && (
        <div className={`rounded-lg border p-3 ${r.currency === null ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}>
          <Field
            label={r.currency === null ? "Which currency are these amounts in?" : "Currency of the new holdings"}
            hint={`The file doesn't state one for ${unstated
              .slice(0, 3)
              .map((p) => p.name)
              .join(", ")}${unstated.length > 3 ? ` and ${unstated.length - 3} more` : ""}. The amounts are saved as they are, in this currency.`}
          >
            <Select value={r.currency ?? ""} onChange={(v) => v && r.onCurrency(v)} options={r.currencyOptions} />
          </Field>
        </div>
      )}

      {plan.ambiguous.map((a) => (
        <WhereQuestion key={a.symbol} a={a} accountId={r.accountId} accountName={r.accountName} onAnswer={(v) => r.onOverride(a.symbol, v)} />
      ))}

      <Panel
        title="Balances and net worth"
        info="A holding can be linked to the account its money comes from and goes to (Edit details on the holding). Its trades then move that account's balance. Holdings without a link move none. These are the balances after the import, worked out as the rest of the app does."
      >
        {open ? (
          <p className="text-xs text-slate-500">Shown once the questions are answered.</p>
        ) : r.effect === null ? (
          <p className="text-xs text-slate-500">Working it out…</p>
        ) : (
          <>
            {r.effect.moves.length === 0 && <p>No account balance changes.</p>}
            {effectText(r.effect).map((l) => (
              <p key={l} className="tabular-nums [overflow-wrap:anywhere]">
                {l}
              </p>
            ))}
            {r.payouts.map((w) => (
              <p key={w} className="text-xs text-amber-800">
                {w}
              </p>
            ))}
            {r.effect.netWorth !== null && Math.abs(r.effect.netWorth) < 0.005 && <p>Net worth stays the same.</p>}
            <p className="text-xs text-slate-500">A holding counts in net worth once it has a value: refresh prices or enter one after importing.</p>
          </>
        )}
      </Panel>

      {ordered.length > 0 && (
        <>
          <p className="flex items-center text-xs text-slate-500">
            Untick a holding to leave it out.
            <InfoTip
              large
              label="How the units and the money invested are worked out"
              text="Units are the quantities in your rows. Invested is what all the buys cost together, also of units sold since. A buy costs quantity times price plus the fee, or the row's amount when there is no price or the two are more than 3 times apart. A fee the amount already holds isn't added again: with no price to tell, the amount is taken as the total you paid or received. A row the app isn't sure about is named on its card. New holdings get their live price from the file's symbol: check the ticker on each one before relying on it (a mutual fund needs its MUTF_IN: code for Google Finance)."
            />
          </p>
          <ul className="space-y-3">
            {ordered.slice(0, cards).map(card)}
          </ul>
          {ordered.length > cards && (
            <Button variant="ghost" className="min-h-11 w-full" onClick={() => setCards((n) => n + CARDS)}>
              Show {Math.min(CARDS, ordered.length - cards)} more of {ordered.length} holdings
            </Button>
          )}
        </>
      )}
      {same.length > 0 && (
        <>
          <p className="text-xs text-slate-500">
            The file has nothing new for {plural(same.length, "holding")}. {same.length === 1 ? "Its rows are" : "Their rows are"} listed here.
          </p>
          <ul className="space-y-3">
            {same.slice(0, cards).map((p) =>
              changesSomething(p) ? (
                card(p)
              ) : (
                <li key={p.key} className="rounded-lg border border-slate-200 px-3 py-1">
                  <p className="pt-1 text-sm text-slate-700 [overflow-wrap:anywhere]">{p.name}</p>
                  <LeftOfHolding p={p} onAnyway={r.onAnyway} />
                </li>
              ),
            )}
          </ul>
          {same.length > cards && (
            <Button variant="ghost" className="min-h-11 w-full" onClick={() => setCards((n) => n + CARDS)}>
              Show {Math.min(CARDS, same.length - cards)} more of {same.length} holdings
            </Button>
          )}
        </>
      )}
    </>
  );
}
