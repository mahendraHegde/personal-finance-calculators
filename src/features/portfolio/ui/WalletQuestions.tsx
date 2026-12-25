// The questions about wallet holdings whose money is in doubt (domain/wallet-watch): ones no account
// reads any more (BUG-21), and ones their wallet didn't list (BUG-34). Investments shows them over
// the list with the amounts, Home only says that there are some, and Manage asks before it saves an
// account that would leave holdings unread. Nothing is picked for the owner, and until they answer
// the last value stays in net worth.

import { useMemo, useState, type ReactNode } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import { formatDate, formatMoney } from "../../../lib/util/format";
import { holdingPnl } from "../domain/holdings";
import { isStillRead, type UnlistedAnswer, type UnlistedHolding, type UnreadAnswer, type UnreadHolding } from "../domain/wallet-watch";
import type { Account } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, Modal } from "./components";
import { eventsByHolding, plural } from "./helpers";
import { Question } from "./ImportShared";
import { failedText } from "./use-saving";
import { backButton, behindText, doubtOf, goneText, keepUnlistedText, keepUnreadText, moneyOf, readAgain, sentText, staysText, together, twiceText, twinText, unreadBecause, type WalletDoubts } from "./wallet-doubts";
import { answerUnlisted, answerUnread } from "./wallet-refresh";

/** The other holdings that count for the same position, each with its amount. */
export function TwinLines({ of: { twins, account } }: { of: Pick<UnreadHolding, "twins" | "account"> }) {
  return twins.map((t) => (
    <span key={t.holding.id} className="block text-amber-800">
      {twinText(t, account)}
    </span>
  ));
}

/** Which holdings, and what each counts for. One that may count twice is never left out: the answer is
 *  about what was shown. */
function HoldingLines({ list }: { list: readonly UnreadHolding[] }) {
  const plain = list.filter((u) => u.twins.length === 0);
  const cut = list.length > 6 && plain.length > 2 ? new Set(plain.slice(Math.max(1, 5 - (list.length - plain.length)))) : new Set<UnreadHolding>();
  const shown = list.filter((u) => !cut.has(u));
  return (
    <ul className="space-y-1">
      {shown.map((u) => (
        <li key={u.holding.id} className="flex justify-between gap-3">
          <span className="min-w-0">
            {u.holding.name}
            <span className="block text-slate-400">value of {formatDate(u.valueOn)}</span>
            <TwinLines of={u} />
          </span>
          <span className="shrink-0">{formatMoney(u.value, u.holding.currency)}</span>
        </li>
      ))}
      {list.length > shown.length && (
        <li className="flex justify-between gap-3">
          <span>and {plural(list.length - shown.length, "more", "more")}</span>
        </li>
      )}
    </ul>
  );
}

/** "Stop counting them, or keep them at this value?", for holdings no account reads (any more, or once
 *  the change being made is saved). */
export function UnreadQuestion({
  list,
  title,
  value,
  onAnswer,
}: {
  list: readonly UnreadHolding[];
  title: string;
  value: UnreadAnswer | null;
  onAnswer: (a: UnreadAnswer) => void;
}) {
  const { state } = usePortfolio();
  const total = together(state, moneyOf(list));
  const one = list.length === 1;
  const it = one ? "it" : "them";
  const twins = list.flatMap((u) => u.twins);
  // Only its own account brings a stopped one back, and only when it has one that can be read for it.
  const names = [...new Set(list.flatMap((u) => (u.why === "second" ? [] : (u.account?.name ?? []))))].join(" or ");
  const comesBack = `${one ? "It counts" : "They count"} again when you tap ${backButton(list)} in the holding${names ? `, or by ${one ? "itself" : "themselves"} when ${names} reads the wallet and finds ${it}` : ""}.`;
  return (
    <Question<UnreadAnswer>
      title={title}
      value={value}
      onAnswer={onAnswer}
      answers={[
        {
          value: "stop",
          label: `Stop counting ${it}`,
          detail: `Net worth goes ${total.sum < 0 ? "up" : "down"} by ${total.text.replace(/-/g, "")} today, and ${one ? "it leaves" : "they leave"} the return figures. Nothing is deleted: the buys and past values stay, so what ${one ? "it was" : "they were"} worth before today is still on record.${staysText(twins, list[0]!.account)} ${comesBack}`,
        },
        {
          value: "keep",
          label: `Keep ${it} at this value`,
          detail: keepUnreadText(state, list),
        },
      ]}
    >
      <HoldingLines list={list} />
      <p className="font-medium text-slate-700">Together {total.text}, counted in net worth now.</p>
    </Question>
  );
}

const failed = (e: unknown): string => failedText(e, "Your answer wasn't saved");

/** The holdings of one account that aren't read for one reason: asked about together. */
interface UnreadGroup {
  key: string;
  list: UnreadHolding[];
}

const groupsOf = <T extends UnreadHolding | UnlistedHolding>(list: Iterable<T>, keyOf: (u: T) => string): { key: string; list: T[] }[] => {
  const by = new Map<string, T[]>();
  for (const u of list) by.set(keyOf(u), [...(by.get(keyOf(u)) ?? []), u]);
  return [...by].map(([key, l]) => ({ key, list: l }));
};

/** Over the list on Investments: what needs an answer, with a button to give it. `refresh` reads
 *  holdings again after an answer changed what their linked tokens count for. */
export function WalletQuestions({ doubts, refresh }: { doubts: WalletDoubts; refresh: (ids: string[]) => unknown }) {
  const { state } = usePortfolio();
  const [open, setOpen] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const unread = groupsOf([...doubts.unread.values()].filter((u) => !u.kept), (u) => `unread|${u.account?.id ?? ""}|${u.why}|${u.reader?.id ?? ""}`);
  const unlisted = groupsOf(doubts.unlisted.values(), (u) => `unlisted|${u.account?.id ?? ""}|${u.again}`);
  const openUnread = unread.find((g) => g.key === open);
  const openUnlisted = unlisted.find((g) => g.key === open);
  // Answered elsewhere meanwhile (another tab, a sync): the question must not open again by itself.
  if (open !== null && !openUnread && !openUnlisted) setOpen(null);
  const done = (text: string): void => {
    setOpen(null);
    setSaid(text);
  };
  const row = (key: string, account: Account | undefined, text: ReactNode): ReactNode => (
    <li key={key} className="flex items-center justify-between gap-3 py-1.5">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium">{account?.name ?? "No account"}</span>
        <span className="block text-xs">{text}</span>
      </span>
      <button
        type="button"
        aria-label={`Answer for ${account?.name ?? "holdings in no account"}`}
        className="min-h-11 shrink-0 rounded-md border border-amber-300 bg-white px-4 text-xs font-medium text-amber-900 hover:bg-amber-100"
        onClick={() => {
          setSaid(null);
          setOpen(key);
        }}
      >
        Answer
      </button>
    </li>
  );
  if (unread.length + unlisted.length === 0 && said === null) return null;
  return (
    <>
      {said !== null && (
        <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 [overflow-wrap:anywhere]" role="status">
          {said}
        </p>
      )}
      {unread.length + unlisted.length > 0 && (
        <section aria-label="Wallet holdings to check" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          <div className="flex items-center font-medium">
            Wallet holdings to check
            <InfoTip
              large
              label="Wallet holdings to check"
              text="Holdings whose value the app can't be sure of; each line says why. Either nothing reads them any more (say, the address of their account was removed or changed, or the account was archived), or the last value may be from another wallet than the one the account has now, or the wallet was read and didn't list them: they may be sold, moved or closed, or the service gave only part of its answer. When another holding here counts the same position, the money may be in net worth twice, and both amounts are shown. You are asked about two such holdings once, and again only when one of them changes. Their last value stays in net worth until you answer, or until a refresh finds them with a new one. Nothing is archived or deleted without your answer, or set to 0 because the wallet didn't list it. Holdings worth less than $1 aren't asked about: one that isn't read keeps its value, and one the wallet doesn't list goes to 0."
            />
          </div>
          <p className="text-xs">Until you answer, their last values still count in net worth.</p>
          <ul className="mt-1 divide-y divide-amber-100">
            {unread.map(({ key, list }) =>
              row(
                key,
                list[0]!.account,
                <>
                  {plural(list.length, "holding")}, {together(state, moneyOf(list)).text}, {doubtOf(list[0]!)}, as {unreadBecause(list[0]!)}.{twiceText(state, list, "now")}
                </>,
              ),
            )}
            {unlisted.map(({ key, list }) =>
              row(
                key,
                list[0]!.account,
                <>
                  {plural(list.length, "holding")}, {together(state, moneyOf(list)).text}, not found in the wallet.{twiceText(state, list, "now")}
                </>,
              ),
            )}
          </ul>
        </section>
      )}
      {openUnread && <UnreadDialog group={openUnread} onDone={done} onClose={() => setOpen(null)} />}
      {openUnlisted && <UnlistedDialog list={openUnlisted.list} refresh={refresh} onDone={done} onClose={() => setOpen(null)} />}
    </>
  );
}

function UnreadDialog({ group: { list }, onDone, onClose }: { group: UnreadGroup; onDone: (said: string) => void; onClose: () => void }) {
  const { store } = usePortfolio();
  const [answer, setAnswer] = useState<UnreadAnswer | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = list[0]!;
  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await answerUnread(store, list, answer!);
      onDone(answer === "stop" ? `${plural(list.length, "holding")} no longer counted. The list shows ${list.length === 1 ? "it" : "them"} under All (incl. closed), with ${backButton(list)} in the details.` : `${plural(list.length, "holding")} kept at the last value.`);
    } catch (e) {
      setError(failed(e));
      setSaving(false);
    }
  };
  return (
    <Modal title={`${first.account?.name ?? "Holdings"}: ${doubtOf(first)}`} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3 text-sm text-slate-600 [overflow-wrap:anywhere]">
        <p>
          {isStillRead(first.why) ? `${list.length === 1 ? "This value" : "These values"} may be wrong` : `Refresh prices doesn't update ${list.length === 1 ? "this holding" : "these holdings"} any more`}, as {unreadBecause(first)}. {readAgain(first, list.length === 1)}
        </p>
        <UnreadQuestion list={list} title={`What should happen to ${list.length === 1 ? "it" : "them"}?`} value={answer} onAnswer={setAnswer} />
        {error && <p className="text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Not now
          </Button>
          <Button className="min-h-11" disabled={answer === null || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function UnlistedDialog({
  list,
  refresh,
  onDone,
  onClose,
}: {
  list: readonly UnlistedHolding[];
  refresh: (ids: string[]) => unknown;
  onDone: (said: string) => void;
  onClose: () => void;
}) {
  const { state, store } = usePortfolio();
  const [answers, setAnswers] = useState<ReadonlyMap<string, UnlistedAnswer>>(new Map());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const events = useMemo(() => eventsByHolding(state), [state]);
  const given = list.filter((u) => answers.has(u.holding.id));
  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await answerUnlisted(store, list, answers, refresh);
      const gone = given.filter((u) => answers.get(u.holding.id) === "gone").length;
      onDone([gone > 0 ? `${plural(gone, "holding")} set to 0.` : "", given.length > gone ? `${plural(given.length - gone, "holding")} kept at the last value.` : ""].filter(Boolean).join(" "));
    } catch (e) {
      setError(failed(e));
      setSaving(false);
    }
  };
  // The whole wallet missing at once is more often a service's partial answer than a real change. Not one
  // kept before, or whose value is from another wallet: those have a reason of their own.
  const counted = state.holdings.filter((h) => h.onchain && !h.archived && h.accountId === list[0]!.account?.id);
  const all = list.length > 1 && list.every((u) => !u.again && !u.behind && u.since === list[0]!.since) && counted.every((h) => list.some((u) => u.holding.id === h.id) || (holdingPnl(events.get(h.id) ?? []).value ?? 0) === 0);
  const these = list.length === 1 ? "this holding wasn't" : "these holdings weren't";
  return (
    <Modal title={`${list[0]!.account?.name ?? "Wallet"}: not found in the wallet`} onClose={onClose} leave={saving ? "busy" : undefined}>
      <div className="space-y-3 text-sm text-slate-600 [overflow-wrap:anywhere]">
        <p>
          The wallet of {list[0]!.account?.name ?? "this account"} was read, and {these} in the answer. That happens after you sell, move or close one, after the address of the account was changed, and when a service answers only in part, so check the wallet itself when unsure.
          {list.some((u) => u.again) ? " You kept a value here before, and since then another holding counts the same position." : ""}
        </p>
        <p>{sentText(list)}</p>
        {all && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">Nothing of this wallet was found at once. If you didn't empty it, the service probably gave only part of its answer: close this and tap Refresh prices again later.</p>}
        {list.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs">Same answer for all {list.length}:</span>
            <Button variant="ghost" className="min-h-11" onClick={() => setAnswers(new Map(list.map((u) => [u.holding.id, "gone"])))}>
              All gone
            </Button>
            <Button variant="ghost" className="min-h-11" onClick={() => setAnswers(new Map(list.map((u) => [u.holding.id, "keep"])))}>
              Keep all
            </Button>
          </div>
        )}
        {list.map((u) => {
          const amount = formatMoney(u.value, u.holding.currency);
          const cost = holdingPnl(events.get(u.holding.id) ?? []).invested > 0;
          return (
            <Question<UnlistedAnswer>
              key={u.holding.id}
              title={u.holding.name}
              value={answers.get(u.holding.id) ?? null}
              onAnswer={(a) => setAnswers(new Map(answers).set(u.holding.id, a))}
              answers={[
                {
                  value: "gone",
                  label: "It's gone",
                  detail: goneText(u, cost),
                },
                {
                  value: "keep",
                  label: "Keep it at this value",
                  detail: keepUnlistedText(state, u),
                },
              ]}
            >
              <p>
                {amount} on {formatDate(u.valueOn)}, {u.again ? "kept by you after it wasn't found" : `not found on ${formatDate(u.since)}`}.{behindText(u)}
                <TwinLines of={u} />
              </p>
            </Question>
          );
        })}
        {error && <p className="text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={saving}>
            Not now
          </Button>
          <Button className="min-h-11" disabled={given.length === 0 || saving} onClick={() => void save()}>
            {saving ? "Saving…" : given.length === 0 || given.length === list.length ? "Save" : `Save ${given.length} of ${list.length}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** On Home: that there is something to answer, with no amounts (Home hides those until tapped). */
export function WalletQuestionsNote({ doubts, onOpen }: { doubts: WalletDoubts; onOpen: () => void }) {
  const open = [...doubts.unread.values()].filter((u) => !u.kept);
  const check = open.filter((u) => isStillRead(u.why)).length;
  const unread = open.length - check;
  const unlisted = doubts.unlisted.size;
  const all = open.length + unlisted;
  if (all === 0) return null;
  return (
    <section aria-label="Wallet holdings to check" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
      <div className="font-medium">Wallet holdings to check</div>
      <p className="text-xs">
        {unread > 0 && `${plural(unread, "wallet holding")} ${unread === 1 ? "isn't" : "aren't"} read any more. `}
        {check > 0 && `${plural(check, "wallet holding")} may show a wrong value. `}
        {unlisted > 0 && `${plural(unlisted, "wallet holding")} ${unlisted === 1 ? "wasn't" : "weren't"} found in the wallet. `}
        The last value{all === 1 ? "" : "s"} still count{all === 1 ? "s" : ""} in net worth meanwhile.
      </p>
      <button type="button" className="mt-1 min-h-11 text-xs font-medium text-amber-900 underline" onClick={onOpen}>
        Open Investments to answer
      </button>
    </section>
  );
}
