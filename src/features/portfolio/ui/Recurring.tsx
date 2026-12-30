// "Recurring" in Transactions: what repeats, one line each, with what it comes to in a month. A tap on one
// opens its window: its payments, and changing, pausing or stopping it.

import { useMemo, useState, type ReactNode } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import { addDaysIso } from "../../../lib/util/date";
import { formatDate, formatMoney, formatMoneyExact, todayIso } from "../../../lib/util/format";
import { hasPayments, type RecurringPlan, type RecurringState } from "../domain/recurring";
import type { RecurringRule, Transaction } from "../model/types";
import { usePortfolio } from "../state/context";
import { Badge, Button, Card, EmptyState, Field, FormButtons, Modal, MultiSelect, SaveError, TextInput } from "./components";
import { accountFilterChoices, accountLabelById, categoryPath, displayFx, peopleChoices, plural, TWO_UP, txnOwnerLabel } from "./helpers";
import { everyText, resumedText, resumeNote, savedText, stoppedText, whatStoppingDoes, type RuleEffect } from "./recurring-form";
import { RECURRING_HELP } from "./recurring-help";
import { balanceNotes, blockedText, isLeftOut, listRules, RECURRING_FILTER_KEY, ruleOf, type MonthTotal, type RuleFilter, type RuleRow, unarchivingNote } from "./recurring-view";
import { RecurringForm } from "./RecurringForm";
import { useKeptState } from "./screen-memory";
import { useSaving } from "./use-saving";
import { useTooSoon } from "./use-too-soon";

const SECTIONS: { state: RecurringState; title: string }[] = [
  { state: "active", title: "Active" },
  { state: "paused", title: "Paused" },
  { state: "stopped", title: "Stopped" },
];

/** `onSaid`: what was done, to be said over the lists. */
export function Recurring({ plan, onSaid, onShowPayments }: { plan: RecurringPlan; onSaid: (text: string) => void; onShowPayments: (rule: RecurringRule) => void }) {
  const { state } = usePortfolio();
  const [filter, setFilter] = useKeptState<RuleFilter>(RECURRING_FILTER_KEY, {});
  /** The one whose window is open, as it was last: what is typed there stays when another tab deletes it. */
  const [open, setOpen] = useState<RecurringRule | null>(null);
  const [adding, setAdding] = useState(false);
  const today = todayIso();

  // displayFx reads only the rates table and the display currency.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { fx, base } = useMemo(() => displayFx(state), [state.fx, state.settings.displayCurrency]);
  const people = useMemo(() => state.people.map((p) => p.id), [state.people]);
  const list = useMemo(() => listRules(state.recurring, state.accounts, people, filter, today, base, fx), [state.recurring, state.accounts, people, filter, today, base, fx]);
  const ownerOptions = useMemo(() => peopleChoices(state, undefined, true), [state]);
  const accountOptions = useMemo(() => accountFilterChoices(state), [state]);

  const rows = [...list.active, ...list.paused, ...list.stopped];
  // Also when a change took it out of the filters: its window stays.
  const now = open && state.recurring.find((r) => r.id === open.id);
  if (now && now !== open) setOpen(now);
  const blocked = new Set(plan.blocked.map((b) => b.rule.id));
  const add = (
    <Button
      className="min-h-11 sm:whitespace-nowrap"
      onClick={() => setAdding(true)}
    >
      + Add recurring
    </Button>
  );
  const done = (text: string): void => {
    setOpen(null);
    setAdding(false);
    onSaid(text);
  };
  const saved = (rule: RecurringRule, e: RuleEffect): void => done(savedText(rule, e, today, { hidden: isLeftOut(rule, state, filter, today) }));

  return (
    <div className="space-y-4">
      {state.recurring.length === 0 ? (
        <EmptyState>
          <p className="font-medium text-slate-700">Nothing repeats yet</p>
          <p className="mx-auto mt-2 max-w-md">
            For what comes back with the same amount: a subscription, rent, a salary. Say, for example, "Netflix, 649 every month from Jan 5, paid from HDFC". When you open the app on that day or later, the payment is there as an ordinary entry, dated the 5th.
          </p>
          <p className="mx-auto mt-2 mb-4 max-w-md">Entries you typed before stay as they are, and you can pause or stop it at any time.</p>
          {add}
        </EmptyState>
      ) : (
        <>
          <div className={`${TWO_UP} items-end gap-2 sm:flex [&_button]:min-h-11`}>
            <div className="min-w-0 sm:w-52">
              <Field label="Owner" info={RECURRING_HELP.owner}>
                <MultiSelect title="Owners" allLabel="All owners" options={ownerOptions} value={filter.owners} onChange={(owners) => setFilter((f) => ({ ...f, owners }))} />
              </Field>
            </div>
            <div className="min-w-0 sm:w-52">
              <Field label="Account" info={RECURRING_HELP.account}>
                <MultiSelect title="Accounts" allLabel="All accounts" options={accountOptions} value={filter.accounts} onChange={(accounts) => setFilter((f) => ({ ...f, accounts }))} />
              </Field>
            </div>
            <div className="col-span-full grid sm:ml-auto sm:block">{add}</div>
          </div>

          <Card className="py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <MonthLine what="Expenses" total={list.expense} base={base} tone="text-red-600" />
                <MonthLine what="Income" total={list.income} base={base} tone="text-green-600" />
              </div>
              <InfoTip large label="Total a month" text={RECURRING_HELP.total} />
            </div>
            {list.byShare && <p className="mt-1 text-xs text-slate-500">What is split between people counts only with the selected owners' equal share.</p>}
            <NoRate rows={[...list.expense.noRate, ...list.income.noRate]} base={base} />
          </Card>

          {rows.length === 0 && <EmptyState>Nothing recurring matches. Change the owner or the account to see others.</EmptyState>}
          {SECTIONS.map(({ state: of, title }) =>
            list[of].length === 0 ? null : (
              <section key={of} aria-label={title} className="space-y-2">
                <h2 className="flex items-center text-sm font-semibold text-slate-700">
                  {title}
                  {of === "active" && <InfoTip large label="This list" text={RECURRING_HELP.list} />}
                </h2>
                <Card className="p-0">
                  <ul aria-label={title} className="divide-y divide-slate-100">
                    {list[of].map((row) => (
                      <Row
                        key={row.rule.id}
                        row={row}
                        blocked={blocked.has(row.rule.id)}
                        onOpen={() => setOpen(row.rule)}
                      />
                    ))}
                  </ul>
                </Card>
              </section>
            ),
          )}
        </>
      )}
      {adding && <RecurringForm onClose={() => setAdding(false)} onSaved={saved} />}
      {open && <RuleDialog key={open.id} rule={open} gone={!now} plan={plan} today={today} onClose={() => setOpen(null)} onDone={done} onSaved={saved} onShowPayments={() => onShowPayments(open)} />}
    </div>
  );
}

function MonthLine({ what, total, base, tone }: { what: string; total: MonthTotal; base: string; tone: string }) {
  return (
    <span className={total.amount === null ? "text-slate-500" : tone}>
      {what} {total.amount === null ? "—" : formatMoney(total.amount, base)} a month
    </span>
  );
}

function NoRate({ rows, base }: { rows: readonly RuleRow[]; base: string }) {
  if (rows.length === 0) return null;
  const currencies = [...new Set(rows.map((r) => r.rule.currency))].sort().join(", ");
  return (
    <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700 [overflow-wrap:anywhere]">
      Not in the total: {rows.map((r) => r.rule.name).join(", ")}. There is no exchange rate from {currencies} to {base}. Set one in Settings.
    </p>
  );
}

/** What a rule does next, or did last, and where. */
function rowText(row: RuleRow, account: string, owner: string): string {
  const { rule, state, next } = row;
  const openPause = rule.pauses?.find((p) => p.to === undefined);
  const when =
    state === "active"
      ? `Next on ${next ? formatDate(next) : "a later day"}${rule.end ? `, until ${formatDate(rule.end)}` : ""}`
      : state === "paused"
        ? `Paused from ${formatDate(openPause!.from)} on`
        : `Stopped, last day ${formatDate(rule.end!)}`;
  return [when, account, owner].join(" · ");
}

function Row({ row, blocked, onOpen }: { row: RuleRow; blocked: boolean; onOpen: () => void }) {
  const { state } = usePortfolio();
  const { rule, terms, later, share } = row;
  const faded = row.state !== "active";
  return (
    // The button's area is the whole line, so its name can be the rule's alone.
    <li className="relative flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-slate-50">
      <div className="min-w-0 flex-1 basis-32">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone={rule.type === "income" ? "green" : "red"}>{rule.type}</Badge>
          <button
            type="button"
            onClick={onOpen}
            className={`min-w-0 text-left text-sm font-medium outline-none [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-blue-500 ${faded ? "text-slate-500" : "text-slate-700"}`}
          >
            {rule.name}
          </button>
        </div>
        <div className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">{rowText(row, accountLabelById(state, terms.accountId, { vsOwner: terms.personId }), txnOwnerLabel(state, terms))}</div>
        {later && (
          <div className="mt-0.5 text-xs text-slate-500">
            {formatMoney(later.amount, rule.currency)} from {formatDate(later.from)} on
          </div>
        )}
        {blocked && <div className="mt-0.5 text-xs text-amber-700">Can't be added at the moment. Tap to see why.</div>}
      </div>
      <div className={`ml-auto text-right text-sm font-semibold ${faded ? "text-slate-500" : rule.type === "income" ? "text-green-600" : "text-slate-800"}`}>
        {formatMoney(terms.amount, rule.currency)}
        <span className="block text-xs font-normal text-slate-500">{everyText(rule.every)}</span>
        {share < 1 && <span className="block text-xs font-normal text-slate-500">share {formatMoney(terms.amount * share, rule.currency)}</span>}
      </div>
    </li>
  );
}

/** One thing to do in the window of a rule, and what it does. */
function Action({ label, text, onClick, disabled, variant = "ghost" }: { label: string; text: string; onClick: () => void; disabled?: boolean; variant?: "ghost" | "danger" }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
      <Button variant={variant} className="min-h-11 w-36 max-w-full shrink-0" onClick={onClick} disabled={disabled}>
        {label}
      </Button>
      <p className="min-w-0 flex-1 basis-28 text-xs text-slate-500">{text}</p>
    </div>
  );
}

function RuleDialog({
  rule,
  gone,
  plan,
  today,
  onClose,
  onDone,
  onSaved,
  onShowPayments,
}: {
  rule: RecurringRule;
  /** It was deleted meanwhile. What is open over this window stays, and says so when it is saved. */
  gone: boolean;
  plan: RecurringPlan;
  today: string;
  onClose: () => void;
  onDone: (said: string) => void;
  onSaved: (rule: RecurringRule, e: RuleEffect) => void;
  onShowPayments: () => void;
}) {
  const { state, store } = usePortfolio();
  const { saving, failed, save } = useSaving();
  const tooSoon = useTooSoon(); // Pause can come up right under the tap that opened it
  const [over, setOver] = useState<"edit" | "stop" | "delete" | null>(null);
  // One pass over the ledger while the window is open, and one more when an entry changes.
  const payments = useMemo(() => {
    const of = ruleOf([rule]);
    return state.transactions.filter((t) => of(t) === rule.id);
  }, [state.transactions, rule]);
  // The same as its line, whatever the filters over the list are.
  const row = useMemo(() => {
    const { active, paused, stopped } = listRules([rule], state.accounts, [], {}, today, rule.currency, { base: rule.currency, rates: {} });
    return [...active, ...paused, ...stopped][0]!;
  }, [rule, state.accounts, today]);
  const noteOf = useMemo(() => balanceNotes(state, today), [state, today]);
  const again = useMemo(() => (row.state === "active" ? "" : `${RECURRING_HELP.again} ${resumeNote(rule, state, state.transactions, today)}`.trim()), [row.state, rule, state, today]);
  const { terms, next, later } = row;
  const recorded = hasPayments(rule, payments);
  // Also with only an entry of the person's own as its payment, or one that was deleted: see the form.
  const fixed = recorded || Object.keys(rule.settled ?? {}).length > 0;
  const last = payments.reduce((d, t) => (t.date > d ? t.date : d), "");
  const off = saving || tooSoon || gone;
  const goOn = (again: boolean, failedAs: string): void => {
    const says = resumedText(rule, state, state.transactions, today, again); // by the entries as they are before it
    save(() => store.resumeRecurring(rule.id, today), () => onDone(says), failedAs);
  };
  const income = rule.type === "income";
  const category = categoryPath(state, terms.categoryId);
  const lines: [string, ReactNode][] = [
    ["Amount", `${formatMoneyExact(terms.amount, rule.currency)} ${everyText(rule.every)}${later ? `, ${formatMoneyExact(later.amount, rule.currency)} from ${formatDate(later.from)} on` : ""}`],
    [income ? "Goes to" : "Paid from", accountLabelById(state, terms.accountId)],
    [income ? "Whose income" : "Whose expense", txnOwnerLabel(state, terms)],
    ...(category ? [["Category", category] as [string, ReactNode]] : []),
    ["First payment", formatDate(rule.start)],
    ...(next ? [["Next payment", formatDate(next)] as [string, ReactNode]] : []),
    ...(row.state === "paused" ? [["Paused", `from ${formatDate(rule.pauses!.find((x) => x.to === undefined)!.from)} on`] as [string, ReactNode]] : []),
    ...(rule.end ? [["Last payment by", formatDate(rule.end)] as [string, ReactNode]] : []),
    ["Recorded", payments.length === 0 ? "No payment yet" : `${plural(payments.length, "payment")}, the last on ${formatDate(last)}`],
  ];

  return (
    <Modal title={rule.name} onClose={onClose} leave={saving ? "busy" : undefined} autoFocus={false}>
      <div className="space-y-3 text-sm">
        {gone && over !== "delete" && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
            It was deleted in another tab or on another device, so nothing can be changed here any more. To have it again, close this and add it anew.
          </p>
        )}
        {plan.blocked
          .filter((b) => b.rule.id === rule.id)
          .map((b) => (
            <p key={`${b.accountId} ${b.why}`} className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 [overflow-wrap:anywhere]">
              {blockedText(b, state)}
              {b.why === "archived" && unarchivingNote(noteOf, state, today, b.accountId)}
            </p>
          ))}
        <dl className="grid grid-cols-[fit-content(40%)_1fr] gap-x-4 gap-y-1 text-slate-700">
          {lines.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-slate-500">{name}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        <SaveError text={failed} />
        <div className="border-t border-slate-100 pt-1.5">
          {payments.length > 0 && <Action label="Show payments" text="Lists them under Entries, of all years." onClick={onShowPayments} disabled={saving} />}
          <Action label="Edit" text={fixed ? "A new price, another account, another person. You pick from which payment on it counts." : "Change anything about it."} onClick={() => setOver("edit")} disabled={off} />
          {row.state === "active" && (
            <Action
              label="Pause"
              text={RECURRING_HELP.pause}
              disabled={off}
              onClick={() => save(() => store.pauseRecurring(rule.id, addDaysIso(today, 1)), () => onDone(`${rule.name} is paused. Nothing is added until you resume it.`), "Not paused")}
            />
          )}
          {row.state === "paused" && (
            <Action label="Resume" text={again} disabled={off} onClick={() => goOn(false, "Not resumed")} />
          )}
          {row.state !== "stopped" && <Action label="Stop" text={RECURRING_HELP.stop} onClick={() => setOver("stop")} disabled={off} />}
          {row.state === "stopped" && (
            <Action label="Start again" text={again} disabled={off} onClick={() => goOn(true, "Not started again")} />
          )}
          {!recorded && <Action label="Delete" variant="danger" text={payments.length > 0 ? "The app itself added no payment, so it can go. The entries you typed stay." : "It has no payments, so it can go completely."} onClick={() => setOver("delete")} disabled={off} />}
        </div>
        {recorded && (
          <p className="text-xs text-slate-500">
            It has recorded payments, so it can't be deleted. {row.state === "stopped" ? "It is stopped, so nothing more is added. It stays in this list, so that you still know what they were." : "Stop it instead: the payments stay, and nothing more is added."}
          </p>
        )}
      </div>
      {over === "edit" && <RecurringForm rule={rule} onClose={() => setOver(null)} onSaved={onSaved} />}
      {over === "stop" && <StopDialog rule={rule} payments={payments} today={today} onClose={() => setOver(null)} onDone={onDone} />}
      {over === "delete" && <DeleteDialog rule={rule} typed={payments.length > 0} onClose={() => setOver(null)} onDone={onDone} />}
    </Modal>
  );
}

function StopDialog({ rule, payments, today, onClose, onDone }: { rule: RecurringRule; payments: readonly Transaction[]; today: string; onClose: () => void; onDone: (said: string) => void }) {
  const { store } = usePortfolio();
  const { saving, failed, save } = useSaving();
  const [last, setLast] = useState(today);
  const tooSoon = useTooSoon(true);
  return (
    <Modal title={`Stop ${rule.name}?`} onClose={onClose} leave={saving ? "busy" : undefined} autoFocus={false} ownNote>
      <div className="space-y-3">
        <Field label="Last payment on or before" info={RECURRING_HELP.last}>
          <TextInput type="date" value={last} onChange={setLast} />
        </Field>
        <div role="status" aria-label="What this does" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600 [overflow-wrap:anywhere]">
          {last ? whatStoppingDoes(rule, last, payments, today).join(" ") : "Type the last day on which a payment can be due."}
        </div>
        <SaveError text={failed} />
        <FormButtons>
          <div className="flex gap-2">
            <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              className="min-h-11"
              disabled={saving || tooSoon || !last}
              onClick={() =>
                save(
                  () => store.stopRecurring(rule.id, last),
                  () => onDone(stoppedText(rule, last, payments, today)),
                  "Not stopped",
                )
              }
            >
              {saving ? "Saving…" : "Stop it"}
            </Button>
          </div>
        </FormButtons>
      </div>
    </Modal>
  );
}

/** `typed`: entries of the person's own are payments of it. They stay, as ordinary entries. */
function DeleteDialog({ rule, typed, onClose, onDone }: { rule: RecurringRule; typed: boolean; onClose: () => void; onDone: (said: string) => void }) {
  const { store } = usePortfolio();
  const { saving, failed, save } = useSaving();
  const tooSoon = useTooSoon();
  return (
    <Modal title={`Delete ${rule.name}?`} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3 text-sm text-slate-600">
        <p>{typed ? "The entries you typed stay as ordinary ones" : "It has no payments"}, so no balance or report changes. It goes from your other devices too, and this can't be undone.</p>
        <SaveError text={failed} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="danger" className="min-h-11" disabled={saving || tooSoon} onClick={() => save(() => store.deleteRecurring(rule.id), () => onDone(`${rule.name} is deleted.`), "Not deleted")}>
            Delete
          </Button>
        </div>
      </div>
    </Modal>
  );
}
