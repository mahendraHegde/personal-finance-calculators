// The review's questions about rows that look like something already there (BUG-14, 17, 87, 93, 102):
// the same entry, the other side of a transfer, a card payment, a payment auto-pay records too. Each
// shows both sides, takes one answer for the group, and a tick for the rows it doesn't go for.

import { useState, type ReactNode } from "react";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import { isAutopayTransaction, parseAutopayId } from "../domain/autopay";
import { isRecurringTransaction } from "../domain/recurring";
import { autopays, importTxnIdPrefix } from "../domain/import/matches";
import { alikeAgain, answerSame, itIsThisOne, joinable, lookAlikes, olderAnswers, sameGroup, type Covered, type Group, type ReviewState } from "../domain/import/review";
import type { NotInFile } from "../domain/import/not-in-file";
import type { TxnImportPlan } from "../domain/import/transactions";
import { isAssetAccount } from "../domain/networth";
import type { Account, ID, Transaction } from "../model/types";
import type { PortfolioState } from "../state/store";
import { Field, Select } from "./components";
import { accountLabel, categoryPath, plural } from "./helpers";
import { Question, type Answer } from "./ImportShared";
import { daysText, notInFileText } from "./import-figures";

const FEW = 5;

/** One thing the question is about, in lines, and its row in the file. */
interface Item {
  n: number;
  lines: ReactNode[];
  /** Shown under the lines, outside the tick. */
  after?: ReactNode;
}

/** A question about a group of rows. With an answer in `perRow` and more than one row, each can be
 *  unticked. The last one left keeps its tick while it is unticked, as that still counts. */
function GroupQuestion<T extends string>({
  title,
  intro,
  items,
  group,
  perRow,
  answers,
  onChange,
  children,
}: {
  title: string;
  intro: ReactNode;
  items: Item[];
  group: Group<T>;
  /** The answers rows can be taken out of, and what happens with such a row. */
  perRow: Partial<Record<T, string>>;
  answers: Answer<T>[];
  onChange: (g: Group<T>) => void;
  /** Shown under the answers: what the chosen one still needs. */
  children?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FEW);
  const exceptions = group.answer !== null && (items.length > 1 || items.some((i) => group.except.has(i.n))) ? perRow[group.answer] : undefined;
  const tick = (n: number, on: boolean): void => {
    const except = new Set(group.except);
    if (on) except.delete(n);
    else except.add(n);
    onChange({ ...group, except });
  };
  return (
    <Question title={title} value={group.answer} onAnswer={(answer) => onChange({ ...group, answer })} answers={answers} after={children}>
      <p>{intro}</p>
      <ul className="divide-y divide-slate-200">
        {shown.map(({ n, lines, after }) => {
          const text = (
            <span className="min-w-0 flex-1">
              {lines.map((l, i) => (
                <span key={i} className="block">
                  {l}
                </span>
              ))}
            </span>
          );
          return (
            <li key={n}>
              {exceptions === undefined ? (
                <div className="py-2">{text}</div>
              ) : (
                <label className={`flex min-h-11 cursor-pointer items-start gap-3 py-2 ${group.except.has(n) ? "opacity-60" : ""}`}>
                  <input type="checkbox" checked={!group.except.has(n)} onChange={(e) => tick(n, e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
                  {text}
                </label>
              )}
              {after}
            </li>
          );
        })}
      </ul>
      {items.length > shown.length && (
        <button type="button" className="min-h-11 text-sm text-blue-600" onClick={() => setAll(true)}>
          Show the other {items.length - shown.length}
        </button>
      )}
      {exceptions !== undefined && <p>{exceptions}</p>}
    </Question>
  );
}

/** "Rent, €250.00 out of HDFC on 3 Jan 2026". */
function sentence(t: Transaction, name: (id: ID | undefined) => string): ReactNode {
  const where =
    t.type === "transfer" ? `from ${name(t.accountId)} to ${name(t.transferToAccountId)}` : `${t.type === "income" ? "into" : "out of"} ${name(t.accountId)}`;
  return (
    <>
      <b className="font-medium text-slate-700">{t.note ?? "No note"}</b>, {formatMoneyExact(t.amount, t.currency)} {where} on {formatDate(t.date)}
    </>
  );
}

/** Where a stored entry came from, and what else tells it apart. */
function origin(state: PortfolioState, t: Transaction): string {
  const from = isAutopayTransaction(t)
    ? "recorded by the card's auto-pay"
    : isRecurringTransaction(t)
      ? "added as a recurring payment"
    : t.id.startsWith(importTxnIdPrefix(t.accountId))
      ? "from an earlier import"
      : t.type === "transfer"
        ? "a transfer in the app"
        : "entered in the app";
  return [from, t.categoryId ? categoryPath(state, t.categoryId) : "", t.excludeFromBalance ? "for reporting only" : ""].filter(Boolean).join(", ");
}

interface Props {
  state: PortfolioState;
  plan: TxnImportPlan;
  answers: ReviewState;
  onAnswers: (r: ReviewState) => void;
  /** Accounts by id, the ones the import creates included. */
  accounts: ReadonlyMap<ID, Account>;
}

const nameIn =
  (accounts: Props["accounts"]) =>
  (id: ID | undefined): string =>
    (id !== undefined && accounts.get(id)?.name) || "an account that is gone";

/** The other rows of the file that could be an entry already here, the first few and all of them on a tap. */
function OtherRows({ rows, line, onPick }: { rows: Transaction[]; line: (t: Transaction) => ReactNode; onPick: (t: Transaction) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 3);
  return (
    <div className="mb-2 rounded-md bg-slate-50 px-3 py-2">
      <p>
        {rows.length === 1 ? "Another row of the file could be your entry instead. If it is, tap “It is this one”, or it is taken" : "Other rows of the file could be your entry instead. If one of them is, tap “It is this one”, or it is taken"} for
        another payment.
      </p>
      <ul>
        {shown.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1">{line(t)}</span>
            <button type="button" className="min-h-11 shrink-0 font-medium text-blue-700" onClick={() => onPick(t)}>
              It is this one
            </button>
          </li>
        ))}
      </ul>
      {rows.length > shown.length && (
        <button type="button" className="min-h-11 text-blue-700" onClick={() => setAll(true)}>
          Show the other {rows.length - shown.length}
        </button>
      )}
    </div>
  );
}

/** A row of the file and the entry that it looks like, in two lines. */
const twoSides = (state: PortfolioState, { row, stored }: { row: Transaction; stored: Transaction }, name: (id: ID | undefined) => string): ReactNode[] => [
  <>In the file: {sentence(row, name)}</>,
  <>Already here: {sentence(stored, name)} ({origin(state, stored)})</>,
];

/** The two answers for `n` rows that look like entries. `sameDay`: all of them are on the day of the entry. */
const sameOrNot = (n: number, sameDay: boolean): Answer<"same" | "different">[] => [
  {
    value: "same",
    label: n === 1 ? "The same: don't add it again" : "The same: don't add them again",
    detail: `Your ${n === 1 ? "entry stays as it is" : "entries stay as they are"}. The app remembers it, so this file won't ask again.`,
    ...(sameDay ? { likely: "account, amount and day all match." } : {}),
  },
  { value: "different", label: n === 1 ? "A different payment: import it too" : "Different payments: import them too", detail: "Both the entry you have and the file's row are then there." },
];

/** "These rows look like entries you already have": typed by hand, or read from another file. */
export function SameQuestion({ state, plan, answers, onAnswers, accounts }: Props) {
  const name = nameIn(accounts);
  const rows = lookAlikes(plan, answers);
  const n = rows.length;
  const sameDay = rows.every((m) => m.row.date === m.stored.date);
  /** The other rows that could be the same entry (BUG-128), each with a button that says it is that one. */
  const orThese = ({ n: asked, others }: (typeof rows)[number]): ReactNode => {
    if (others.length === 0) return undefined;
    return <OtherRows rows={others} line={(t) => sentence(t, name)} onPick={(t) => onAnswers(itIsThisOne(plan, answers, asked, t))} />;
  };
  return (
    <GroupQuestion<"same" | "different">
      title={n === 1 ? "1 row looks like an entry you already have. Is it the same one?" : `${n} rows look like entries you already have. Are they the same?`}
      intro={`The account, the amount and the direction are the same, and ${daysText(rows)}.`}
      items={rows.map((m) => ({
        n: m.n,
        lines: twoSides(state, m, name),
        after: orThese(m),
      }))}
      group={sameGroup(answers)}
      perRow={{ same: "Untick one that is a different payment: it is imported too.", different: "Untick one that is the entry you have: it isn't added again." }}
      onChange={(g) => onAnswers(answerSame(plan, answers, g))}
      answers={sameOrNot(n, sameDay)}
    />
  );
}

/** "Is this row another entry you already have?" After the answer to `SameQuestion`, about what it left (BUG-181). */
export function AgainQuestion({ state, plan, answers, onAnswers, accounts }: Props) {
  const rows = alikeAgain(plan, answers);
  const n = rows.length;
  return (
    <GroupQuestion<"same" | "different">
      title={n === 1 ? "Is this row another entry you already have?" : `Are these ${n} rows other entries you already have?`}
      intro={`By your answers, ${n === 1 ? "this row isn't the entry it was compared with. It looks like another one you have" : "these rows aren't the entries they were compared with. They look like others you have"}: the account, the amount and the direction are the same, and ${daysText(rows)}.`}
      items={rows.map((m) => ({ n: m.n, lines: twoSides(state, m, nameIn(accounts)) }))}
      group={answers.again}
      perRow={{ same: "Untick one that is a different payment: it is imported too." }}
      onChange={(again) => onAnswers({ ...answers, again })}
      answers={sameOrNot(n, false)}
    />
  );
}

/** "Not in this file: Netflix, ₹649 on Feb 5, 2027." Only said: no answer is needed. */
export function NotInFileNotice({ list }: { list: readonly NotInFile[] }) {
  return (
    <>
      {notInFileText(list).map((box) => (
        <NoticeBox key={box.advice} {...box} />
      ))}
    </>
  );
}

function NoticeBox({ title, lines, advice }: ReturnType<typeof notInFileText>[number]) {
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, FEW);
  return (
    <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
      <p className="text-sm font-medium">{title}</p>
      {lines.length === 1 ? (
        <p className="mt-1">{lines[0]}</p>
      ) : (
        <ul className="mt-1 list-disc space-y-1 pl-4">
          {shown.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
      {lines.length > shown.length && (
        <button type="button" className="min-h-11 text-sm text-blue-700" onClick={() => setAll(true)}>
          Show the other {lines.length - shown.length}
        </button>
      )}
      <p className="mt-1">{advice}</p>
    </div>
  );
}

/** "These rows look like money moved between your own accounts." */
export function PairsQuestion({ plan, answers, onAnswers, accounts }: Props) {
  const name = nameIn(accounts);
  const ticked = (t: Transaction): boolean => !answers.leaveOut.has(plan.rowOf.get(t.id)!);
  const pairs = joinable(plan, answers).filter((p) => ticked(p.row) && (p.stored || ticked(p.other)));
  const n = pairs.length;
  const into = (p: (typeof pairs)[number]): Transaction => (p.row.type === "income" ? p.row : p.other);
  const card = pairs.every((p) => {
    const a = accounts.get(into(p).accountId);
    return a !== undefined && !isAssetAccount(a);
  });
  const stored = pairs.filter((p) => p.stored).length;
  return (
    <GroupQuestion<"transfer" | "separate">
      title={n === 1 ? "Is this money moved between two of your accounts?" : `Are these ${n} money moved between your own accounts?`}
      intro="A transfer, or a card bill paid from the bank, shows up in both files: once as money out and once as money in. Kept as two entries, it counts as spending and as income, and it is neither."
      items={pairs.map(({ row, other, stored: here }) => {
        const [out, inn] = row.type === "expense" ? [row, other] : [other, row];
        const at = (t: Transaction): string => (t === other && here ? " (already here)" : "");
        return { n: plan.rowOf.get(row.id)!, lines: [<>Out: {sentence(out, name)}{at(out)}</>, <>In: {sentence(inn, name)}{at(inn)}</>] };
      })}
      group={answers.pairs}
      perRow={{ transfer: "Untick one that isn't a transfer: it stays two entries." }}
      onChange={(g) => onAnswers({ ...answers, pairs: g })}
      answers={[
        {
          value: "transfer",
          label: n === 1 ? "Yes: make it one transfer" : "Yes: make each one transfer",
          detail: `Both balances move as the files say, and reports leave it out.${stored > 0 ? ` The ${stored === 1 ? "entry" : "entries"} already here become${stored === 1 ? "s" : ""} the transfer. Undoing this import puts ${stored === 1 ? "it" : "them"} back.` : ""}`,
          ...(card ? { likely: "the money goes into a card or loan, which is how a payment of it looks." } : {}),
        },
        { value: "separate", label: "No: keep two entries", detail: "For example, a purchase and a refund that happen to be the same amount." },
      ]}
    />
  );
}

/** "These rows look like payments of the card": no other side was found, or auto-pay records them. */
export function PaymentsQuestion({ state, plan, answers, onAnswers, accounts }: Props) {
  const rows = plan.payments.filter((t) => !answers.leaveOut.has(plan.rowOf.get(t.id)!));
  const n = rows.length;
  const cards = [...new Set(rows.map((t) => t.accountId))].map((id) => accounts.get(id)!);
  const card = cards.length === 1 ? cards[0]!.name : "the cards";
  const auto = rows.every((t) => autopays(accounts.get(t.accountId), t.date));
  const payer = cards.length === 1 ? cards[0]!.autopay?.fromAccountId : undefined;
  const currency = rows[0]!.currency;
  const payers = state.accounts.filter((a) => isAssetAccount(a) && !a.archived && a.currency === currency && rows.every((t) => t.currency === currency));
  const { payments } = answers;
  const it = n === 1 ? "it" : "them";
  return (
    <GroupQuestion<"leave" | "from" | "money">
      title={n === 1 ? `Is this a payment of ${card}?` : `Are these ${n} payments of ${card}?`}
      intro="Paying a card or loan is your own money moving to it. It isn't income."
      items={rows.map((t) => ({ n: plan.rowOf.get(t.id)!, lines: [sentence(t, nameIn(accounts))] }))}
      group={payments}
      perRow={{
        leave: "Untick one that isn't a payment: it is imported as money in.",
        from: "Untick one that isn't a payment: it is imported as money in.",
      }}
      onChange={(g) => onAnswers({ ...answers, payments: { ...g, from: payments.from || (payers.some((a) => a.id === payer) ? payer! : "") } })}
      answers={[
        ...(auto
          ? [
              {
                value: "leave" as const,
                label: `Leave ${it} out: auto-pay records ${it}`,
                detail: `Auto-pay is on for ${card}, so the app adds each payment by itself. Imported as well, it would be paid twice.`,
                likely: "auto-pay is on for this card.",
              },
            ]
          : []),
        ...(payers.length > 0
          ? [
              {
                value: "from" as const,
                label: `Yes, paid from one of my accounts`,
                detail: `${n === 1 ? "It becomes a transfer" : "They become transfers"} from the account you choose. When you import that account's file later, the app finds ${it} there.`,
              },
            ]
          : []),
        {
          value: "money",
          label: "No, or I don't know: import as money in",
          detail: "Reports then count it as income. If you import the file of the account that paid, the app offers to join the two.",
        },
      ]}
    >
      {payments.answer === "from" && (
        <Field label="Paid from">
          <Select
            value={payments.from}
            onChange={(from) => onAnswers({ ...answers, payments: { ...payments, from } })}
            options={[{ value: "", label: "Choose an account…" }, ...payers.map((a) => ({ value: a.id, label: accountLabel(state, a) }))]}
          />
        </Field>
      )}
    </GroupQuestion>
  );
}

/** "Auto-pay will record this payment as well": the bank's line for it is here, or in the file. */
export function CoveredQuestion({ state, plan, answers, onAnswers, accounts, covered }: Props & { covered: readonly Transaction[] }) {
  const n = covered.length;
  const name = nameIn(accounts);
  const fresh = (t: Transaction): boolean => plan.transactions.some((x) => x.id === t.id);
  return (
    <Question<"out" | "keep">
      title={n === 1 ? "Auto-pay will record this payment too. Which one should stay?" : `These ${n} entries are for payments that auto-pay will record too. Which ones should stay?`}
      value={answers.covered}
      onAnswer={(v) => onAnswers({ ...answers, covered: v })}
      answers={[
        {
          value: "out",
          label: "Auto-pay's: take the other out",
          detail: `The balances then have each payment once.${covered.some((t) => !fresh(t)) ? " Undoing this import puts back what was taken out." : ""}`,
          likely: "the amounts are the same, a few days apart at most.",
        },
        { value: "keep", label: "Both: they are different payments", detail: "The card then gets the money twice." },
      ]}
    >
      <p>With this file's purchases the card's auto-pay adds its payment by itself, and there is already an entry for the same amount:</p>
      <ul className="list-disc space-y-1 pl-4">
        {covered.slice(0, FEW).map((t) => (
          <li key={t.id}>
            {sentence(t, name)} ({fresh(t) ? "in this file" : origin(state, t)})
          </li>
        ))}
        {n > FEW && <li>and {plural(n - FEW, "more", "more")}</li>}
      </ul>
    </Question>
  );
}

/** Entries that can be the payment of an older statement that this file is about: auto-pay adds that payment
 *  only as answered here. */
export function OlderQuestion({ state, plan, answers, onAnswers, accounts, covered }: Props & { covered: Covered }) {
  const older = [...covered].filter(([, payment]) => covered.older?.has(payment));
  const closes = [...new Set(older.map(([, payment]) => payment))].map((payment) => parseAutopayId(payment)!);
  const one = closes.length === 1;
  const name = nameIn(accounts);
  const fresh = (t: Transaction): boolean => plan.transactions.some((x) => x.id === t.id);
  const payers = [...new Set(closes.map(({ cardId }) => accounts.get(cardId)?.autopay?.fromAccountId))];
  const from = payers.length === 1 ? name(payers[0]) : "the account that pays the card";
  const brought = [...(covered.older?.values() ?? [])].some((o) => o.brought);
  const that = one ? "that statement" : "those statements";
  const stays = `${older.length === 1 ? "The entry stays" : "The entries stay"} as ${older.length === 1 ? "it is" : "they are"}, and auto-pay`;
  const can = olderAnswers(covered);
  const all: Answer<"out" | "entry" | "both">[] = [
    {
      value: "out",
      label: `Yes, paid from ${from}`,
      detail: `Auto-pay's payment takes the place of ${older.length === 1 ? "the entry" : "the entries"}, so the balances have the money once.${older.some(([t]) => !fresh(t)) ? " Undoing this import puts back what was taken out." : ""}`,
      likely: older.every(([t]) => payers.includes(t.accountId)) ? "the money came from that account." : undefined,
    },
    {
      value: "entry",
      label: brought ? "Yes, but paid another way" : "No, it is something else",
      detail: `${stays} adds nothing for ${that}.`,
    },
    { value: "both", label: "No, it is other money, such as a refund", detail: `${stays} adds its own payment for ${that}.` },
  ];
  return (
    <Question<"out" | "entry" | "both">
      title={one ? "Is this how an older card statement was paid?" : "Is this how older card statements were paid?"}
      value={answers.older}
      onAnswer={(v) => onAnswers({ ...answers, older: v })}
      answers={all.filter((a) => can.includes(a.value))}
    >
      <p>
        {brought ? `This file has the purchases or the payment of ${one ? "a card statement" : "card statements"} from before the last payment that auto-pay recorded.` : `Auto-pay has no payment for ${one ? "an older statement" : "older statements"}.`}{" "}
        {older.length === 1 ? "This entry looks" : "These entries look"} like the payment:
      </p>
      <ul className="list-disc space-y-1 pl-4">
        {older.slice(0, FEW).map(([t, payment]) => (
          <li key={t.id}>
            {sentence(t, name)} ({fresh(t) ? "in this file" : origin(state, t)}), for the statement of {formatDate(parseAutopayId(payment)!.close)}
          </li>
        ))}
        {older.length > FEW && <li>and {plural(older.length - FEW, "more", "more")}</li>}
      </ul>
    </Question>
  );
}
