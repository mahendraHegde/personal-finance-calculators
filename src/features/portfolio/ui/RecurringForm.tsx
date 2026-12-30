// The form for something that repeats: a new one, one made from an entry, or a change of one there is.
// It says what saving will do before anything is saved.

import { useDeferredValue, useMemo, useRef, useState } from "react";
import { formatDate, formatMoneyExact, todayIso } from "../../../lib/util/format";
import { newId } from "../../../lib/util/id";
import { readNumber } from "../../../lib/util/number";
import { sharedMembers } from "../domain/choice";
import { firstOwnAccount } from "../domain/lent";
import { hasPayments, RECURRING_PREFIX } from "../domain/recurring";
import { SHARED, type RecurringEvery, type RecurringRule, type Transaction } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, Field, FormButtons, Modal, NumberInput, SaveError, Select, TextInput } from "./components";
import { accountOptions, categoryOptions, categoryPath, entryNameIn, peopleChoices, SPLIT, subcategoryOptions, TWO_UP } from "./helpers";
import {
  archivedText,
  askTitle,
  dayNote,
  draftProblems,
  effectOf,
  entriesFor,
  everyText,
  isAskedFirst,
  othersFirst,
  pickFrom,
  priceThen,
  ruleFrom,
  startAfter,
  startChoices,
  startNote,
  thereNotes,
  waitingFrom,
  whatSavingDoes,
  type DraftProblem,
  type RuleDraft,
  type RuleEffect,
  type TermField,
} from "./recurring-form";
import { RECURRING_HELP } from "./recurring-help";
import { SplitBetween } from "./SplitBetween";
import { useIntoView } from "./use-into-view";
import { useSaving } from "./use-saving";
import { useTooSoon } from "./use-too-soon";

const EVERY_OPTIONS = (["week", "month", "quarter", "year"] as RecurringEvery[]).map((value) => ({ value, label: everyText(value).replace("every", "Every") }));

/** In the form, more payments that may be there already than these are only counted. The question names all. */
const NAMED = 3;

/** The payments that may be in the entries already, or in a balance that was set for a later day. */
function There({ e, most }: { e: RuleEffect; most?: number }) {
  return thereNotes(e, most).map(({ title, items, then }, i) => (
    <div key={i} className="space-y-1">
      <p className="font-medium">{title}</p>
      <ul className="list-disc space-y-0.5 pl-5">
        {items.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      <p>{then}</p>
    </div>
  ));
}

/** Save asks this first, as nothing else does later: the money would count twice from then on. The buttons
 *  stay in view, however long the list is. */
function ThereQuestion({ e, onStart, onAnyway, onClose }: { e: RuleEffect; onStart: () => void; onAnyway: () => void; onClose: () => void }) {
  const tooSoon = useTooSoon(false, e); // it comes up under the tap on Save
  return (
    <Modal title={askTitle(e)} onClose={onClose} autoFocus={false} waits={tooSoon}>
      <div className="space-y-3 text-sm text-slate-700 [overflow-wrap:anywhere]">
        <There e={e} />
        {startNote(e) && <p>{startNote(e)}</p>}
        {/* Only the buttons, or with large text they would cover what is asked. Where even those take more than half
            of the dialog, as it is less than 22.5rem high, the second `bottom` is far below: they scroll as well. */}
        <div className="sticky bottom-[min(-1.25rem,(90vh-22.5rem)*99)] -mx-5 -mb-5 flex flex-col gap-2 border-t border-slate-100 bg-white px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:flex-row-reverse">
          {e.startWith && (
            <Button className="min-h-11" onClick={onStart}>
              Start with {formatDate(e.startWith)}
            </Button>
          )}
          <Button variant="ghost" className="min-h-11" onClick={onAnyway}>
            Save it anyway
          </Button>
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function RecurringForm({
  rule: opened,
  entry,
  onClose,
  onSaved,
}: {
  /** The one to change. */
  rule?: RecurringRule;
  /** For a new one: the entry that it is made from. */
  entry?: Transaction;
  onClose: () => void;
  /** `e`: what saving it did. */
  onSaved: (rule: RecurringRule, e: RuleEffect) => void;
}) {
  const { state, store } = usePortfolio();
  const { saving, failed, save: write } = useSaving();
  const tooSoon = useTooSoon(true); // Save can come up right under the tap that opened it
  const [today] = useState(todayIso);
  const [was] = useState(opened); // as it was when the form was opened
  const [id] = useState(() => was?.id ?? `${RECURRING_PREFIX}${newId()}`); // one while the form is open, so a second try adds nothing twice
  const entries = useMemo(() => entriesFor(state.transactions, was, today), [state.transactions, was, today]);
  const [waiting] = useState(() => was && waitingFrom(was, state, entries, today));
  const choices = useMemo(() => (was ? startChoices(was, entries, today, waiting) : []), [was, entries, today, waiting]);
  // With payments, or once one was deleted, the dates are fixed: the entries' own are made from them.
  const recorded = was !== undefined && (hasPayments(was, entries) || Object.keys(was.settled ?? {}).length > 0);

  const [draft, setDraft] = useState<RuleDraft>(() => {
    const none = { amount: "", accountId: "", personId: "", members: [], from: "", typed: [] };
    if (was) return pickFrom({ ...none, type: was.type, name: was.name, every: was.every, start: was.start, end: was.end ?? "" }, waiting ?? choices[0]!, was, state);
    const account = state.accounts.find((a) => a.id === entry?.accountId) ?? firstOwnAccount(state.accounts);
    const isThere = (id: string): boolean => id === SHARED || state.people.some((p) => p.id === id);
    const members = entry && sharedMembers(entry)?.filter(isThere);
    return {
      ...none,
      type: entry?.type === "income" ? "income" : "expense",
      name: entry ? entry.note || categoryPath(state, entry.categoryId) : "",
      amount: entry ? String(entry.amount) : "",
      every: "month",
      start: entry ? startAfter(entry.date, "month", today) : "",
      end: "",
      accountId: account?.id ?? "",
      categoryId: entry?.categoryId,
      personId: members ? SPLIT : !entry ? (account?.personId ?? SHARED) : isThere(entry.personId) ? entry.personId : "",
      members: members ?? [],
    };
  });
  /** `field`: one that the person has changed now. It counts from the payment that is picked. */
  const change = (part: Partial<RuleDraft>, field?: TermField): void =>
    setDraft((d) => ({ ...d, ...part, ...(field && !d.typed.includes(field) ? { typed: [...d.typed, field] } : {}) }));
  // The date worked out from an entry follows "Repeats" until another one is typed.
  const [ownStart, setOwnStart] = useState(false);

  const account = state.accounts.find((a) => a.id === draft.accountId);
  const currency = recorded ? was.currency : (account?.currency ?? state.settings.displayCurrency);
  const category = state.categories.find((c) => c.id === draft.categoryId);
  const parentCat = category?.parentId ?? category?.id ?? "";
  const people = state.people
    .filter((p) => !p.archived || draft.members.includes(p.id) || was?.terms.some((t) => t.sharedWith?.includes(p.id)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const isSplit = draft.personId === SPLIT;

  const typed = ruleFrom(draft, { id, accounts: state.accounts, was, recorded, today });
  const archived = typed && archivedText(typed, state.accounts, today);
  const archivedProblem: DraftProblem | undefined = archived ? { field: "account", text: archived } : undefined;
  const problem = draftProblems(draft, today, recorded, was)[0] ?? archivedProblem;
  // What it does follows a moment later: it looks through a year of entries.
  const shown = useDeferredValue(draft);
  const does = useMemo(() => {
    const rule = ruleFrom(shown, { id, accounts: state.accounts, was, recorded, today });
    if (!rule) return null;
    const stored = recorded ? was : undefined;
    const effect = effectOf(rule, state, entries, today, stored);
    return { ...effect, lines: whatSavingDoes(rule, effect, state.accounts, today, stored) };
  }, [shown, id, state, was, recorded, today, entries]);
  // Payments that would count twice once it is saved, and a balance that is right already: nothing asks about them later.
  const [question, setQuestion] = useState<{ draft: RuleDraft; e: RuleEffect } | null>(null);
  const save = (of: RuleDraft, asked = false): void => {
    const rule = ruleFrom(of, { id, accounts: state.accounts, was, recorded, today });
    if (!rule) return;
    const e = effectOf(rule, state, entries, today, recorded ? was : undefined);
    if (!asked && isAskedFirst(e)) return setQuestion({ draft: of, e });
    setQuestion(null);
    write(() => store.saveRecurring(rule, was), () => onSaved(rule, e));
  };
  /** The first payment, or for a change of recorded ones the payment from which on it counts. */
  const startWith = (start: string): RuleDraft => {
    if (recorded) {
      const from = pickFrom(draft, start, was, state);
      setDraft(from);
      return from;
    }
    setOwnStart(true);
    change({ start });
    return { ...draft, start };
  };
  const twice = !problem && does !== null && does.there.length + does.before.length > 0;
  const thereRef = useIntoView<HTMLDivElement>(twice);
  const says = useRef<HTMLDivElement>(null);
  /** For a button that goes when it is pressed: Escape and Tab have to work still. */
  const toWords = (): void => says.current?.focus({ preventScroll: true });

  if (state.accounts.length === 0) {
    return (
      <Modal title="No accounts yet" onClose={onClose}>
        <p className="text-sm text-slate-600">Add an account in the Manage tab first. Each payment goes through one.</p>
      </Modal>
    );
  }

  /** Something is typed there that can't be. What is only missing isn't a mistake yet. */
  const wrong = problem !== undefined && ((problem.field === "start" && draft.start !== "") || problem.field === "end" || (problem.field === "amount" && draft.amount.trim() !== "") || problem === archivedProblem);
  const day = entry && !ownStart ? dayNote(entry.date, draft.start, draft.every) : undefined;
  const other = recorded ? priceThen(draft, was, today) : undefined;
  const money = (amount: number): string => formatMoneyExact(amount, currency);
  return (
    <Modal title={was ? "Edit recurring" : "Add recurring"} onClose={onClose} leave={saving ? "busy" : undefined} ownNote wide>
      <div className="space-y-3">
        {!was && othersFirst(state) && (
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
            Update the app on your other devices first. One with an older version can't load your data once there is something recurring. It says so, and loses nothing.
          </p>
        )}
        {entry && (
          <p className="text-xs text-slate-500">
            Filled in from {entryNameIn(entry)}. That entry stays as it is. Check how often it is due and the next date.
            {entry.originalCurrency ? ` It was paid in ${entry.originalCurrency}: each payment here is the same amount in ${entry.currency}, whatever the rate is that day.` : ""}
          </p>
        )}
        <Field label="Type" info={RECURRING_HELP.type}>
          <Select
            value={draft.type}
            onChange={(v) => change({ type: v as RuleDraft["type"] })}
            disabled={recorded}
            options={[
              { value: "expense", label: "Expense" },
              { value: "income", label: "Income" },
            ]}
          />
        </Field>
        <Field label="Name" info={RECURRING_HELP.name}>
          <TextInput value={draft.name} onChange={(name) => change({ name })} placeholder={draft.type === "income" ? "e.g. Salary" : "e.g. Netflix"} />
        </Field>
        {recorded && (
          <div className="space-y-1">
            <Field label="Starting with the payment of" info={RECURRING_HELP.from}>
              <Select value={draft.from} onChange={(from) => setDraft((d) => pickFrom(d, from, was, state))} options={choices.map((due) => ({ value: due, label: formatDate(due) }))} />
            </Field>
            <p className="text-xs text-slate-500">What you change in the amount, account, category or person counts from this payment on.</p>
            {other && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
                <p>
                  This payment is {money(other.then)}, so that is what the form shows now. The one of {formatDate(other.due)} is {money(other.next)}.
                </p>
                <Button
                  variant="ghost"
                  className="min-h-11 bg-white"
                  onClick={() => {
                    change({ amount: String(other.next) }, "amount");
                    toWords();
                  }}
                >
                  Make it {money(other.next)} from this payment on
                </Button>
              </div>
            )}
          </div>
        )}
        <div className={`${TWO_UP} gap-3`}>
          <Field label="Amount" info={RECURRING_HELP.amount}>
            <span className="flex items-center gap-2">
              <NumberInput currency={currency} value={draft.amount} onChange={(amount) => change({ amount }, "amount")} placeholder="0.00" />
              <span aria-hidden="true" className="shrink-0 text-xs text-slate-400">
                {currency}
              </span>
            </span>
          </Field>
          <Field label="Repeats" info={RECURRING_HELP.every}>
            <Select
              value={draft.every}
              onChange={(v) => {
                const every = v as RecurringEvery;
                change({ every, ...(entry && !ownStart ? { start: startAfter(entry.date, every, today) } : {}) });
              }}
              disabled={recorded}
              options={EVERY_OPTIONS}
            />
          </Field>
          <Field label="First payment" info={RECURRING_HELP.start}>
            <TextInput
              type="date"
              value={draft.start}
              onChange={(start) => {
                setOwnStart(true);
                change({ start });
              }}
              disabled={recorded}
            />
          </Field>
          <Field label="Last payment (optional)" info={RECURRING_HELP.end}>
            <TextInput type="date" value={draft.end} onChange={(end) => change({ end })} />
          </Field>
        </div>
        {day && <p className="text-xs text-amber-700">{day}</p>}
        {recorded && (
          <p className="text-xs text-slate-500">
            It has recorded payments, so the type, how often, the first payment and the currency are fixed. To change one of them, stop this one and add a new one.
          </p>
        )}
        <Field label="Account" info={RECURRING_HELP.accountField}>
          <Select
            value={draft.accountId}
            onChange={(accountId) => {
              const to = state.accounts.find((a) => a.id === accountId);
              // As on an entry's form: the owner follows the account, but never undoes a split. A stored owner stays.
              change({ accountId, ...(to && !isSplit && !was ? { personId: to.personId } : {}) }, "accountId");
            }}
            options={[
              ...(draft.accountId ? [] : [{ value: "", label: "Pick an account" }]),
              ...accountOptions(state, draft.accountId).filter((o) => !recorded || state.accounts.find((a) => a.id === o.value)?.currency === currency),
            ]}
          />
        </Field>
        <div className={`${TWO_UP} gap-3`}>
          <Field label="Category" info={RECURRING_HELP.category}>
            <Select value={parentCat} onChange={(v) => change({ categoryId: v || undefined }, "categoryId")} options={categoryOptions(state, parentCat)} />
          </Field>
          <Field label="Subcategory">
            <Select value={category?.parentId ? category.id : ""} onChange={(v) => change({ categoryId: v || parentCat || undefined }, "categoryId")} options={subcategoryOptions(state, parentCat, category?.id)} />
          </Field>
        </div>
        <Field label="Person" info={RECURRING_HELP.person}>
          <Select
            value={draft.personId}
            onChange={(personId) => change({ personId }, "personId")}
            options={[...(draft.personId ? [] : [{ value: "", label: "Pick a person" }]), ...peopleChoices(state, isSplit ? undefined : draft.personId), ...(people.length >= 2 || isSplit ? [{ value: SPLIT, label: "Split between…" }] : [])]}
          />
        </Field>
        {isSplit && <SplitBetween people={people} members={draft.members} onChange={(members) => change({ members }, "personId")} amount={readNumber(draft.amount) ?? Number.NaN} currency={currency} />}
        <div ref={says} tabIndex={-1} role="status" aria-label="What this does" className="space-y-2 text-sm outline-none [overflow-wrap:anywhere]">
          {twice && (
            // First and in view: what is under it reads as if all were well.
            <div ref={thereRef} className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-800">
              <There e={does} most={NAMED} />
              {startNote(does) && <p>{startNote(does)}</p>}
              {does.startWith && (
                <Button
                  variant="ghost"
                  className="min-h-11 bg-white"
                  onClick={() => {
                    startWith(does.startWith!);
                    toWords();
                  }}
                >
                  Start with {formatDate(does.startWith)}
                </Button>
              )}
            </div>
          )}
          {(problem ?? does) && <p className={`rounded-lg p-3 ${wrong ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-600"}`}>{problem ? problem.text : does!.lines.join(" ")}</p>}
        </div>
        <SaveError text={failed} />
        <FormButtons why={wrong ? problem.text : undefined}>
          <div className="flex gap-2">
            <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button className="min-h-11" onClick={() => save(draft)} disabled={problem !== undefined || saving || tooSoon}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </FormButtons>
      </div>
      {question && (
        <ThereQuestion
          e={question.e}
          onClose={() => setQuestion(null)}
          onAnyway={() => save(question.draft, true)}
          onStart={() => save(startWith(question.e.startWith!))} // looks once more, and finds nothing unless the entries changed meanwhile
        />
      )}
    </Modal>
  );
}
