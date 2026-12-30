// What the app asks about recurring payments, over the lists of Transactions: whether an entry that is there
// is the payment that fell due (`RecurringAsk`), and what becomes of one that shouldn't be there
// (`RecurringStray`). Nothing is added or deleted before the answer.

import { useMemo, useState } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import { formatDate, formatMoneyExact, todayIso } from "../../../lib/util/format";
import type { RecurringPlan } from "../domain/recurring";
import type { Transaction } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, SaveError } from "./components";
import { accountLabelById } from "./helpers";
import { RECURRING_HELP } from "./recurring-help";
import { alikeText, askText, balanceNotes, blockedText, bothTexts, sameText, strayText, unarchivingNote } from "./recurring-view";
import { useSaving } from "./use-saving";
import { useTooSoon } from "./use-too-soon";

/** Shown at once; the rest behind a button, so that the list below stays in reach. */
const FIRST = 3;

interface Item {
  key: string;
  name: string;
  due: string;
  amount: string;
  title: string;
  /** The entries it is about, when there is more than one. */
  entries?: string[];
  text: string;
  /** What an answer does to a balance that was corrected later. Only asked for when it is shown. */
  note: () => string;
  /** To sort by. */
  day: string;
  answers: { label: string; act: () => Promise<void>; said: string }[];
}

/** `onSaid`: what came of an answer, to be said under them. */
export function RecurringQuestions({ plan, onSaid }: { plan: RecurringPlan; onSaid: (text: string) => void }) {
  const { state, store } = usePortfolio();
  const { saving, failed, save, forget } = useSaving();
  const [answered, setAnswered] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const accountOf = (t: Transaction): string => accountLabelById(state, t.accountId, { vsOwner: t.personId });
  const today = todayIso();
  const noteOf = useMemo(() => balanceNotes(state, today), [state, today]);
  const items: Item[] = [
    ...plan.asks.map((ask): Item => {
      const { rule, due, payment, alike } = ask;
      const on = formatDate(due);
      return {
        key: `ask ${payment.id}`,
        name: rule.name,
        due: on,
        amount: formatMoneyExact(payment.amount, payment.currency),
        title: "Is this the same payment?",
        text: askText(ask, accountOf(alike), today, state.accounts),
        note: () => noteOf(`add ${payment.id}`, [{ now: payment }], '"No, add it"'),
        day: due,
        answers: [
          { label: "Yes, the same", act: () => store.answerRecurring(rule.id, due, { same: alike.id }), said: sameText(ask, today, state.accounts) },
          { label: "No, add it", act: () => store.answerRecurring(rule.id, due, "add"), said: `${rule.name}: the payment of ${on} is added.` },
        ],
      };
    }),
    ...plan.strays.map((stray): Item => {
      const { rule, due, entry, why, other } = stray;
      const on = formatDate(due);
      const answer = (how: "delete" | "keep") => (): Promise<void> => store.answerRecurringStray(entry.id, how, other?.id);
      if (why === "alike") {
        return {
          key: `alike ${entry.id}`,
          name: rule.name,
          due: on,
          amount: formatMoneyExact(entry.amount, entry.currency),
          title: "Is this the same payment?",
          entries: bothTexts(stray, accountOf, state.accounts),
          text: strayText(stray, today, state.accounts),
          note: () => noteOf(`same ${entry.id}`, [{ was: entry }], '"Yes, the same"'),
          day: due,
          answers: [
            { label: "Yes, the same", act: answer("delete"), said: alikeText(stray, today, state.accounts) },
            { label: "No, keep both", act: answer("keep"), said: `${rule.name}: both stay, and the app doesn't ask about these two again.` },
          ],
        };
      }
      return {
        key: `stray ${entry.id}`,
        name: rule.name,
        due: on,
        amount: formatMoneyExact(entry.amount, entry.currency),
        title: "Delete this payment?",
        text: `${strayText(stray, today, state.accounts)} It counts until you delete it.`,
        note: () => noteOf(`delete ${entry.id}`, [{ was: entry }], '"Delete it"'),
        day: due,
        answers: [
          { label: "Delete it", act: answer("delete"), said: `${rule.name}: the payment of ${on} is deleted.` },
          { label: "Keep it", act: answer("keep"), said: `${rule.name}: the payment of ${on} stays.` },
        ],
      };
    }),
  ].sort((a, b) => (a.day > b.day ? -1 : a.day < b.day ? 1 : 0)); // the latest is what the person still knows
  const shown = all ? items : items.slice(0, FIRST);
  // An answer moves the next question up, under the same finger.
  const tooSoon = useTooSoon(false, shown.map((i) => i.key).join());

  if (items.length + plan.blocked.length === 0) return null;
  return (
    <section aria-label="Recurring payments to check" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
      <div className="flex items-center font-medium">
        Recurring payments to check
        <InfoTip large label="Recurring payments to check" text={RECURRING_HELP.questions} />
      </div>
      {plan.blocked.map((b) => (
        <p key={`${b.rule.id} ${b.accountId} ${b.why}`} className="py-1.5 [overflow-wrap:anywhere]">
          {blockedText(b, state)}
          {plan.blocked.filter((x) => x.accountId === b.accountId && x.why === "archived").pop() === b && unarchivingNote(noteOf, state, today, b.accountId)}
        </p>
      ))}
      {items.length > 0 && (
        <ul aria-label="Questions about recurring payments" className="divide-y divide-amber-100">
          {shown.map((i) => (
            <li key={i.key} className="space-y-1.5 py-2 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 font-medium">
                  {i.name}, {i.due}
                </span>
                <span className="font-medium">{i.amount}</span>
              </div>
              <p className="font-medium">{i.title}</p>
              {i.entries?.map((text) => (
                <p key={text} className="border-l-2 border-amber-200 pl-2 text-xs">
                  {text}
                </p>
              ))}
              <p className="text-xs">{i.text + i.note()}</p>
              <div className="flex flex-wrap gap-2">
                {i.answers.map((a) => (
                  <Button
                    key={a.label}
                    variant="ghost"
                    className="min-h-11 bg-white"
                    disabled={saving || tooSoon}
                    onClick={() => {
                      setAnswered(i.key);
                      save(a.act, () => onSaid(a.said), "Your answer wasn't saved");
                    }}
                  >
                    {a.label}
                  </Button>
                ))}
              </div>
              {answered === i.key && <SaveError text={failed} />}
            </li>
          ))}
        </ul>
      )}
      {items.length > FIRST && (
        <button
          type="button"
          className="min-h-11 text-xs font-medium underline"
          onClick={() => {
            forget();
            setAll(!all);
          }}
        >
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}
