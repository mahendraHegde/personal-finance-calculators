// "Do you owe this?" (BUG-01): a card or loan whose opening balance was saved above 0 counts as
// money you have, and most often it is a debt typed as a plain number. The note names each such
// account, on the Dashboard above net worth and over the list in Manage, with no amounts (Home
// hides those until tapped). Its button opens the question for that one account, which says what
// each answer changes. Nothing changes without an answer.

import { useEffect, useMemo, useState } from "react";
import { formatDate, formatMoneyExact, todayIso } from "../../../lib/util/format";
import { InfoTip } from "../../../components/retirement/ui";
import { answerStands, isUnsaid, withAnswer } from "../domain/owed";
import type { Account } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, Modal } from "./components";
import { ownerLabel } from "./helpers";
import { effectLines, openingEffect } from "./opening-effect";
import { humanError } from "./sync-readings";
import { useTooSoon } from "./use-too-soon";

/** `onWindow`: told when the question opens and closes, for the buttons of the page behind it. */
export function OwedQuestions({ onWindow }: { onWindow?: (open: boolean) => void }) {
  const { state, store } = usePortfolio();
  const asked = useMemo(() => state.accounts.filter(isUnsaid).sort((a, b) => a.name.localeCompare(b.name)), [state.accounts]);
  const [opened, setOpened] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The answer just given here, and the one still being saved. What was answered is said only for as
  // long as it is what is stored: the owner may change it in the form right after, or undo a merge.
  const [given, setGiven] = useState<{ id: string; owed: boolean } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const answered = given ? state.accounts.find((a) => a.id === given.id) : undefined;
  const said =
    !given || !answered || !answerStands(answered, given.owed)
      ? null
      : given.owed
        ? `${answered.name} now counts as money you owe. To change that, open the account in Manage.`
        : `${answered.name} stays as money in your favour, and the app won't ask about it again. To change that, open the account in Manage.`;
  const open = asked.find((a) => a.id === opened);
  if (opened !== null && open === undefined) {
    // Answered or changed elsewhere (another tab, a sync) while its question was open: close it and
    // say so, so it can't open again by itself if the account is asked about again.
    setOpened(null);
    setNotice(`${state.accounts.find((a) => a.id === opened)?.name ?? "The account"} was changed elsewhere while its question was open, so nothing was changed here.`);
  }
  const isOpen = open !== undefined;
  useEffect(() => onWindow?.(isOpen), [onWindow, isOpen]);

  const answer = async (a: Account, owed: boolean): Promise<void> => {
    setOpened(null);
    setSaving(a.id);
    try {
      if (await store.answerOpening(a.id, a.openingBalance!, owed)) setGiven({ id: a.id, owed });
      else {
        await store.reloadIfChangedElsewhere();
        setNotice(`${a.name} was changed elsewhere meanwhile, so nothing was changed here.`);
      }
    } catch (e) {
      setNotice(`${a.name} wasn't changed: ${humanError(e)}`);
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      {(notice ?? said) !== null && (
        <p className={`rounded-lg p-3 text-sm [overflow-wrap:anywhere] ${notice === null ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`} role="status">
          {notice ?? said}
        </p>
      )}
      {asked.length > 0 && (
        <section aria-label="Do you owe this?" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          <div className="flex items-center font-medium">
            Do you owe {asked.length === 1 ? "this" : "these"}?
            <InfoTip
              large
              label="Do you owe this?"
              text="The opening balance of each card or loan here was saved as a plain amount, and the app reads that as money you have. If it is what you owe, net worth is too high by twice the amount. Tap Check to see the amount and say which it is: you owe it, or it is in your favour (you paid too much, or got a refund). Nothing changes until you answer, and each one is asked only once."
            />
          </div>
          <p className="text-xs">Saved as money you have. If you owe it, net worth is too high.</p>
          <ul className="mt-1 divide-y divide-amber-100">
            {asked.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-1.5">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{a.name}</span>
                  <span className="text-xs text-amber-700">
                    {" · "}
                    {a.type === "creditcard" ? "credit card" : "loan"} · {ownerLabel(state, a.personId)}
                    {a.archived ? " · archived" : ""}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={saving === a.id ? `Saving your answer for ${a.name}` : `Check ${a.name}`}
                  disabled={saving !== null}
                  className="min-h-11 shrink-0 rounded-md border border-amber-300 bg-white px-4 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                  onClick={() => {
                    setNotice(null);
                    setGiven(null);
                    setOpened(a.id);
                  }}
                >
                  {saving === a.id ? "Saving…" : "Check"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {open && <OwedDialog key={open.id} account={open} onAnswer={(owed) => void answer(open, owed)} onClose={() => setOpened(null)} />}
    </>
  );
}

function OwedDialog({ account: a, onAnswer, onClose }: { account: Account; onAnswer: (owed: boolean) => void; onClose: () => void }) {
  const { state } = usePortfolio();
  const today = todayIso();
  const lines = useMemo(() => effectLines(openingEffect(state, withAnswer(a, true), today)), [state, a, today]);
  const card = a.type === "creditcard";
  const tooSoon = useTooSoon(); // an answer can come up right under the tap on "Check"
  return (
    <Modal title={`${a.name}: do you owe this?`} onClose={onClose}>
      <div className="space-y-4 text-sm text-slate-600 [overflow-wrap:anywhere]">
        <p>
          This {card ? "card" : "loan"}'s opening balance is{" "}
          <b className="text-slate-800">{formatMoneyExact(a.openingBalance!, a.currency)}</b>
          {a.openingBalanceDate ? ` on ${formatDate(a.openingBalanceDate)}` : ""}. It was saved as a plain amount, which the app reads as
          money you have.
        </p>
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="font-medium text-slate-800">If you owe it</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <Button variant="ghost" className="mt-3 min-h-11 w-full" disabled={tooSoon} onClick={() => onAnswer(true)}>
            Yes, I owe it
          </Button>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="font-medium text-slate-800">If it is in your favour</p>
          <p className="mt-1">
            {card ? "You had paid the card too much, or got a refund" : "You had paid back more than you owed"}, so they owe you. No figure
            changes, and the app won't ask about it again.
          </p>
          <Button variant="ghost" className="mt-3 min-h-11 w-full" disabled={tooSoon} onClick={() => onAnswer(false)}>
            No, it's in my favour
          </Button>
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Not now
          </Button>
        </div>
      </div>
    </Modal>
  );
}
