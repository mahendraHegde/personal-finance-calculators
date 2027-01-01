// The last step of the bank and card import: what the file holds, what it does to the balances, the
// questions only the person can answer, and every row with a tick. Nothing is saved here: the
// wizard writes `reviewedPlan(plan, answers)` when Import is tapped.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import { formatDate, formatMoneyExact, todayIso } from "../../../lib/util/format";
import { tradeTwins } from "../domain/balance-checks";
import { cashMovements } from "../domain/cash-link";
import type { BalanceProof } from "../domain/import/direction";
import { notInFile } from "../domain/import/not-in-file";
import { alikeAgain, hintsOf, isApartAgain, leavingOut, lessPaid, NO_ANSWERS, questions, reportingOnly, reviewedPlan, withPlan, type CountAnswer, type Covered, type ReviewState, type TurnedAnswer } from "../domain/import/review";
import type { ImportedTxnKind, TxnCanonicalRow, TxnImportPlan } from "../domain/import/transactions";
import type { ID, ImportBatch, Transaction } from "../model/types";
import { usePortfolio } from "../state/context";
import { Badge, Button } from "./components";
import { AgainQuestion, CoveredQuestion, NotInFileNotice, OlderQuestion, PairsQuestion, PaymentsQuestion, SameQuestion } from "./ImportMatches";
import { Question, SkippedRowsPanel } from "./ImportShared";
import { categoryPath, ownerLabel, plural } from "./helpers";
import { effectText, importEffect, lessPaidText, likelyAnswer, type ImportEffect } from "./import-figures";
import { useSettled } from "./use-settled";

const PAGE = 20;

const inWords = (type: Transaction["type"]): string => (type === "income" ? "money in" : type === "transfer" ? "transfer" : "money out");

/** The first few of a list, and all of them on a tap. */
function Lines<T>({ list, children }: { list: readonly T[]; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className="mt-1 list-disc space-y-1 pl-4">{(all ? list : list.slice(0, 5)).map(children)}</ul>
      {!all && list.length > 5 && (
        <button type="button" className="min-h-11 text-blue-700" onClick={() => setAll(true)}>
          Show all {list.length}
        </button>
      )}
    </>
  );
}

/** One row of the file, which way it is read, and a button to turn it round. */
function TurnRow({ row, money, onTurn, children }: { row: TxnCanonicalRow; money: string; onTurn: (row: number, kind: ImportedTxnKind) => void; children?: ReactNode }) {
  const other = row.kind === "income" ? "expense" : "income";
  return (
    <>
      {row.note || "No note"}, {money} on {formatDate(row.date)}, is read as {inWords(row.kind)}. {children}
      <button type="button" className="flex min-h-11 items-center font-medium text-blue-700" onClick={() => onTurn(row.row, other)}>
        Read it as {inWords(other)}
      </button>
    </>
  );
}

/** The rows left out because they are here already, or were deleted here, each with a tick to bring
 *  it in anyway (BUG-51, BUG-70). */
function LeftOutPanel({ plan, bring, onTick }: { plan: TxnImportPlan; bring: ReadonlySet<number>; onTick: (n: number, on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const rows = useMemo(() => [...plan.leftOut].sort((a, b) => Number(!!a.stored) - Number(!!b.stored)), [plan]);
  if (rows.length === 0) return null;
  const deleted = rows.filter((r) => !r.stored).length;
  const here = rows.length - deleted;
  return (
    <div className="rounded-lg border border-slate-200">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm">
        <span className="text-slate-600">
          {[here > 0 ? `${plural(here, "row")} already here` : "", deleted > 0 ? `${plural(deleted, "row")} you deleted before` : ""].filter(Boolean).join(" and ")}
          : left out, so nothing is added twice
        </span>
        <span className="shrink-0 text-xs text-blue-600">{open ? "hide" : "show"}</span>
      </button>
      {open && (
        <>
          <p className="border-t border-slate-100 px-3 pt-2 text-xs text-slate-500">
            Tick a row to import it anyway, such as a second purchase just like the first one.
          </p>
          <ul className="divide-y divide-slate-100 text-sm">
            {rows.slice(0, limit).map(({ row, stored }) => {
              const n = plan.rowOf.get(row.id)!;
              const other = stored !== undefined && (stored.note !== row.note || stored.date !== row.date);
              return (
                <li key={row.id}>
                  <label className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2">
                    <input type="checkbox" checked={bring.has(n)} onChange={(e) => onTick(n, e.target.checked)} className="mt-1 h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-slate-700">{row.note ?? "No note"}</span>
                      <span className="block text-xs text-slate-500">
                        {formatDate(row.date)} · {!stored ? "you deleted it here" : other ? `here as “${stored.note ?? "no note"}” on ${formatDate(stored.date)}` : "already here"}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-slate-800">{formatMoneyExact(row.amount, row.currency)}</span>
                      <Badge tone={row.type === "income" ? "green" : "red"}>{inWords(row.type)}</Badge>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {rows.length > limit && (
            <button type="button" className="min-h-11 w-full border-t border-slate-100 text-sm text-blue-600" onClick={() => setLimit((l) => l + PAGE)}>
              Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} left)
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** "€10 + $5": a total per currency, as rows of two currencies don't add up. */
function sums(rows: readonly Transaction[]): string {
  const by = new Map<string, number>();
  for (const t of rows) by.set(t.currency, (by.get(t.currency) ?? 0) + t.amount);
  return by.size === 0 ? "none" : [...by].map(([c, n]) => formatMoneyExact(n, c)).join(" + ");
}

export function ImportTransactionsReview({
  plan,
  proof,
  rows: fileRows,
  canTurn,
  turned: turnedHere,
  onTurn,
  answers,
  onAnswers,
  covered,
  children,
}: {
  plan: TxnImportPlan;
  proof: BalanceProof | null;
  /** The file's rows as they are read now, and the ones that can be turned round here (`turnable`). */
  rows: readonly TxnCanonicalRow[];
  canTurn: readonly number[];
  /** The rows the person turned round, or back. */
  turned: ReadonlyMap<number, ImportedTxnKind>;
  onTurn: (row: number, kind: ImportedTxnKind) => void;
  answers: ReviewState;
  onAnswers: (r: ReviewState) => void;
  /** Entries for payments that auto-pay will record as well (`coveredByAutopay`). */
  covered: Covered;
  /** Shown under the totals: a question the wizard itself still has (the currency, the direction). */
  children?: ReactNode;
}) {
  const { state, store } = usePortfolio();
  const today = todayIso();
  const [limit, setLimit] = useState(PAGE);
  const [showSkipped, setShowSkipped] = useState(false);
  const { leaveOut, count, turned } = answers;
  const set = (patch: Partial<ReviewState>): void => onAnswers({ ...answers, ...patch });
  const asked = questions(plan, answers, covered);

  const accounts = useMemo(() => [...state.accounts, ...plan.newAccounts], [state.accounts, plan.newAccounts]);
  const named = useMemo(() => ({ ...state, categories: [...state.categories, ...plan.newCategories] }), [state, plan.newCategories]);
  const accountsById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  // The rows on offer, oldest first, and the ones still ticked.
  const rows = useMemo(() => {
    // The second question is about the rows that are ticked, so its answer is taken from there.
    const again = new Set(answers.again.answer === null ? [] : alikeAgain(plan, answers).flatMap((m) => (isApartAgain(answers, m.n) ? [] : [m.row.id])));
    const all = reviewedPlan(plan, { ...answers, again: NO_ANSWERS.again, leaveOut: new Set(), bring: new Set() }, covered).transactions.filter((t) => !again.has(t.id));
    return all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : plan.rowOf.get(a.id)! - plan.rowOf.get(b.id)!));
  }, [plan, answers, covered]);
  const each = useMemo(() => {
    const as = (c: CountAnswer): TxnImportPlan => reviewedPlan(plan, { ...answers, count: c }, covered);
    return { yes: as("yes"), no: as("no"), ...(plan.corrections.length > 0 ? { correct: as("correct") } : {}), now: reviewedPlan(plan, answers, covered) };
  }, [plan, answers, covered]);
  const kept = each.yes.transactions;
  const missing = useMemo(() => notInFile(plan, answers, each.now, state, today), [plan, answers, each, state, today]);

  // The balances with each answer. They add up every entry, so they wait for a pause.
  const settled = useSettled(each);
  const effects = useMemo<(Record<"yes" | "no" | "now", ImportEffect> & { correct?: ImportEffect }) | null>(() => {
    if (settled === null) return null;
    const of = (p: TxnImportPlan): ImportEffect => importEffect(state, withPlan(state, p), today, hintsOf(state, p));
    const yes = of(settled.yes);
    // Without new rows there is no question about the balance, and one figure says it.
    const now = settled.now.transactions.length > 0 ? yes : of(settled.now);
    return { yes, no: of(settled.no), now, ...(settled.correct ? { correct: of(settled.correct) } : {}) };
  }, [settled, state, today]);
  const figures = settled === each ? effects : null;
  const [earlier, setEarlier] = useState<ImportBatch[]>([]);
  useEffect(() => void store.listImportBatches().then(setEarlier), [store]);
  const less = useMemo(() => (settled ? lessPaid(state, withPlan(state, settled.now), earlier, today, hintsOf(state, settled.now)) : []), [settled, state, earlier, today]);

  const usedAccounts = useMemo(() => [...new Set([...rows, ...kept].map((t) => t.accountId))].flatMap((id) => accountsById.get(id) ?? []), [rows, kept, accountsById]); // a payment has none until its account is chosen
  const only = usedAccounts.length === 1 ? usedAccounts[0]! : undefined;
  const likely = useMemo(() => {
    if (!figures || !only) return undefined;
    const move = (e: ImportEffect | undefined) => e?.moves.find((m) => m.account.id === only.id);
    const yes = move(figures.yes);
    if (!yes) return undefined;
    return likelyAnswer(state, only, kept, {
      no: yes.before ?? 0,
      yes: yes.after,
      ...(figures.correct ? { correct: move(figures.correct)?.after ?? yes.before ?? 0 } : {}),
      ...(proof?.last ? { last: proof.last } : {}),
    });
  }, [figures, only, state, kept, proof]);

  // Rows that look like the bank's line for a trade a linked holding already takes from, or pays
  // into, the account (`tradeTwins`): counted in the balance, that money would count twice.
  const twins = useMemo(() => {
    const moves = rows.length === 0 ? [] : cashMovements(state.holdings, state.holdingEvents, state.accounts, today);
    if (moves.length === 0) return [];
    const planned = new Set(rows.map((t) => t.id));
    const all = [...state.transactions, ...rows.map((t) => ({ ...t, excludeFromBalance: undefined }))];
    const ids = new Set<ID>(rows.map((t) => t.accountId));
    return [...ids].flatMap((id) => tradeTwins(id, all, moves, accounts).filter((t) => planned.has(t.id)));
  }, [rows, state.transactions, state.holdings, state.holdingEvents, state.accounts, accounts, today]);
  const twinRows = twins.map((t) => plan.rowOf.get(t.id)!);
  const twinsOut = twinRows.length > 0 && twinRows.every((n) => leaveOut.has(n));

  const bring = (n: number, on: boolean): void => {
    const next = new Set(answers.bring);
    if (on) next.add(n);
    else next.delete(n);
    set({ bring: next });
  };
  const tick = (numbers: readonly number[], on: boolean): void => {
    const next = new Set(leaveOut);
    for (const n of numbers) if (on) next.delete(n);
    else next.add(n);
    onAnswers(leavingOut(plan, answers, next));
  };

  const money = (kind: Transaction["type"]): Transaction[] => kept.filter((t) => t.type === kind);
  const [out, inn, moved] = [money("expense"), money("income"), money("transfer")];
  const days = kept.map((t) => t.date).sort();
  const ticked = rows.filter((t) => !leaveOut.has(plan.rowOf.get(t.id)!)).length;
  const detail = (e: ImportEffect | undefined, none: string): ReactNode => {
    if (!e) return "Working out the balance…";
    const lines = effectText(e);
    return lines.length === 0 ? none : lines.map((l) => <span key={l} className="block">{l}</span>);
  };
  const reversedAll = plan.turnedRows.length > 1 && plan.turnedRows.length === plan.duplicates;
  const quietOnes = reportingOnly(plan);

  // Rows that can be turned round one by one: those the balance shows went the other way, and those
  // it can't tell about (only the ones to import, and the ones that were turned here).
  const byRow = new Map(kept.map((t) => [plan.rowOf.get(t.id)!, t]));
  const rowsByNumber = new Map(canTurn.length > 0 ? fileRows.map((r) => [r.row, r]) : []);
  const inGaps = new Set(proof?.gaps.map((g) => g.row));
  const alone = canTurn.flatMap((n) => (!inGaps.has(n) && (byRow.has(n) || turnedHere.has(n)) && rowsByNumber.has(n) ? [rowsByNumber.get(n)!] : []));
  const righted = (g: BalanceProof["gaps"][number]): boolean => !!g.turned && rowsByNumber.get(g.row)?.kind === (g.off > 0 ? "income" : "expense");
  const wrong = proof ? proof.gaps.filter((g) => !righted(g)).length : 0;
  const amountOf = (r: TxnCanonicalRow): string => formatMoneyExact(r.amount, byRow.get(r.row)?.currency ?? only?.currency ?? state.settings.displayCurrency);
  const ccy = (n: number): string => formatMoneyExact(n, only?.currency ?? state.settings.displayCurrency);
  const shared = { state, plan, answers, onAnswers, accounts: accountsById };
  const corrected = plan.corrections.length === 1 ? "the balance correction" : `the ${plan.corrections.length} balance corrections`;

  return (
    <div className="space-y-3 [overflow-wrap:anywhere]">
      <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
        <p className="font-medium text-slate-800">
          {usedAccounts.length === 0
            ? "Nothing new in this file"
            : usedAccounts.length <= 3
              ? usedAccounts.map((a) => a.name).join(", ")
              : `${usedAccounts.length} accounts`}
        </p>
        {days.length > 0 && (
          <p className="text-xs text-slate-500">
            {days[0] === days[days.length - 1] ? formatDate(days[0]!) : `${formatDate(days[0]!)} to ${formatDate(days[days.length - 1]!)}`}
          </p>
        )}
        <dl className="mt-2 grid grid-cols-2 gap-2">
          {(
            [
              ["Money out", sums(out), out.length],
              ["Money in", sums(inn), inn.length],
            ] as const
          ).map(([label, total, n]) => (
            <div key={label}>
              <dt className="text-xs text-slate-500">{label}</dt>
              <dd className="font-semibold text-slate-800">{total}</dd>
              <dd className="text-xs text-slate-500">{plural(n, "row")}</dd>
            </div>
          ))}
        </dl>
        {moved.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            And {plural(moved.length, "transfer")} between your accounts: {sums(moved)}
          </p>
        )}
      </div>

      {children}

      {proof && proof.gaps.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          {wrong === 0 ? (
            <p className="font-medium">With what you turned round, the file's own balance adds up.</p>
          ) : (
            <>
              <p className="font-medium">The file's own balance doesn't add up in {plural(wrong, "place")}</p>
              <p className="mt-1">A row may be missing from the file, or one was read wrong. The import doesn't change the rows for it unless you say so here.</p>
            </>
          )}
          <Lines list={proof.gaps}>
            {(g) => {
              const r = g.turned && rowsByNumber.get(g.row);
              return (
                <li key={g.row}>
                  {r ? (
                    <TurnRow row={r} money={amountOf(r)} onTurn={onTurn}>
                      {righted(g) ? "" : `The balance shows that it ${g.off > 0 ? "came in" : "went out"}.`}
                    </TurnRow>
                  ) : (
                    `Up to row ${g.row}, ${ccy(Math.abs(g.off))} more ${g.off > 0 ? "came in" : "went out"} than the rows say`
                  )}
                </li>
              );
            }}
          </Lines>
        </div>
      )}

      {alone.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          {alone.every((r) => turnedHere.has(r.row)) ? (
            <p className="font-medium">Read the way you said</p>
          ) : (
            <>
              <p className="font-medium">Check {alone.length === 1 ? "this row" : "these rows"}: did the money go out or come in?</p>
              <p className="mt-1">
                Only the file's balance says which way its rows went, and there is none from before {alone.length === 1 ? "this one, so it was" : "these, so they were"} read like the rest.
              </p>
            </>
          )}
          <Lines list={alone}>
            {(r) => (
              <li key={r.row}>
                <TurnRow row={r} money={amountOf(r)} onTurn={onTurn} />
              </li>
            )}
          </Lines>
        </div>
      )}

      {(each.yes.newAccounts.length > 0 || each.yes.newCategories.length > 0 || each.yes.newPeople.length > 0) && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          <p className="font-medium">This import will also create:</p>
          <ul className="mt-1 space-y-0.5 text-xs">
            {each.yes.newAccounts.length > 0 && (
              <li>
                {plural(each.yes.newAccounts.length, "account")}:{" "}
                {/* The owner may be a person this import creates. */}
                {each.yes.newAccounts
                  .map((a) => `${a.name} (${a.currency}, ${plan.newPeople.find((p) => p.id === a.personId)?.name ?? ownerLabel(state, a.personId)})`)
                  .join(", ")}
              </li>
            )}
            {each.yes.newCategories.length > 0 && (
              <li>
                {plural(each.yes.newCategories.length, "category", "categories")}: {each.yes.newCategories.map((c) => c.name).join(", ")}
              </li>
            )}
            {each.yes.newPeople.length > 0 && (
              <li>
                {plural(each.yes.newPeople.length, "person", "people")}: {each.yes.newPeople.map((p) => p.name).join(", ")}
              </li>
            )}
          </ul>
        </div>
      )}

      {asked.has("turned") && (
        <Question<TurnedAnswer>
          title={
            plan.turnedRows.length === 1
              ? "1 row is already here, the other way round. What should happen?"
              : `${plan.turnedRows.length} rows are already here, the other way round. What should happen?`
          }
          value={turned}
          onAnswer={(v) => set({ turned: v })}
          answers={[
            {
              value: "turn",
              label: plan.turnedRows.length === 1 ? "Turn the stored one round" : "Turn the stored ones round",
              detail: "They stay the same entries, with their category and note. Only the direction changes, and undoing this import turns them back.",
              ...(reversedAll ? { likely: `all ${plan.turnedRows.length} rows of this file that were imported before are the other way round.` } : {}),
            },
            { value: "leave", label: plan.turnedRows.length === 1 ? "Leave it as it is" : "Leave them as they are", detail: "Nothing changes for them." },
            {
              value: "add",
              label: plan.turnedRows.length === 1 ? "It's a different payment: add it too" : "They're different payments: add them too",
              detail: "A refund on the same day as the purchase, for example. Both the stored entry and this file's row are then there.",
            },
          ]}
        >
          <ul className="space-y-1">
            {plan.turnedRows.slice(0, 5).map(({ stored, row }) => (
              <li key={stored.id}>
                <b className="font-medium text-slate-700">{row.note ?? "No note"}</b>, {formatMoneyExact(row.amount, row.currency)} on {formatDate(row.date)}: saved as{" "}
                {inWords(stored.type)}, this file says {inWords(row.type)}
              </li>
            ))}
            {plan.turnedRows.length > 5 && <li>and {plan.turnedRows.length - 5} more like these</li>}
          </ul>
        </Question>
      )}

      {asked.has("same") && <SameQuestion {...shared} />}
      {asked.has("again") && <AgainQuestion {...shared} />}

      <NotInFileNotice list={missing} />

      {twins.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          <p className="text-sm font-medium">
            {twins.length === 1 ? "1 row looks like a trade" : `${twins.length} rows look like trades`} already taken into account
          </p>
          <p className="mt-1">
            An investment linked to this account already moved the same amount within a few days. If {twins.length === 1 ? "this is" : "these are"} the
            bank's line for {twins.length === 1 ? "that trade" : "those trades"}, leave {twins.length === 1 ? "it" : "them"} out: counted here too, the money
            would move twice.
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {twins.slice(0, 5).map((t) => (
              <li key={t.id}>
                {t.note ?? "No note"}, {formatMoneyExact(t.amount, t.currency)} on {formatDate(t.date)}
              </li>
            ))}
            {twins.length > 5 && <li>and {twins.length - 5} more</li>}
          </ul>
          <Button variant="ghost" className="mt-2 min-h-11" onClick={() => tick(twinRows, twinsOut)}>
            {twinsOut ? (twins.length === 1 ? "Put it back" : "Put them back") : twins.length === 1 ? "Leave this row out" : `Leave these ${twins.length} rows out`}
          </Button>
        </div>
      )}

      {asked.has("count") && (
        <Question<CountAnswer>
          title="Should these rows change your balance?"
          value={count}
          onAnswer={(v) => set({ count: v })}
          answers={[
            {
              value: "yes" as const,
              label: "Yes, count them in the balance",
              detail: detail(figures?.yes, "The balance ends up the same."),
            },
            ...(plan.corrections.length > 0
              ? [
                  {
                    value: "correct" as const,
                    label: `Yes, and take out ${corrected}`,
                    detail: detail(figures?.correct, "The balance ends up the same."),
                  },
                ]
              : []),
            {
              value: "no" as const,
              label: "No, only in income and spending",
              detail: detail(figures?.no, "Balances and net worth stay as they are. The rows are saved as “for reporting only”."),
            },
          ].map((a) => ({ ...a, ...(likely?.count === a.value ? { likely: likely.why } : {}) }))}
        >
          <p>
            Yes for a new statement. No for a past that your balance already includes, such as years from before you added the account.
            {proof?.last && only ? ` The statement ends at ${formatMoneyExact(Math.abs(proof.last.balance), only.currency)}${proof.last.balance < 0 ? " owed" : ""} on ${formatDate(proof.last.date)}.` : ""}
          </p>
          {plan.corrections.length > 0 && (
            <>
              <p>
                You corrected the balance since the first of these rows. A correction stands for money the app didn't know about yet, which may be these very rows. Both together would count it twice:
              </p>
              <ul className="list-disc space-y-0.5 pl-4">
                {plan.corrections.slice(0, 5).map((t) => (
                  <li key={t.id}>
                    {accountsById.get(t.accountId)?.name}, {formatDate(t.date)}: {t.type === "expense" || t.lowersBalance ? "−" : "+"}
                    {formatMoneyExact(t.amount, t.currency)}
                  </li>
                ))}
                {plan.corrections.length > 5 && <li>and {plan.corrections.length - 5} more</li>}
              </ul>
            </>
          )}
        </Question>
      )}

      {asked.has("pairs") && <PairsQuestion {...shared} />}
      {asked.has("payments") && <PaymentsQuestion {...shared} />}
      {asked.has("covered") && <CoveredQuestion {...shared} covered={[...covered].flatMap(([t, payment]) => (covered.older?.has(payment) ? [] : [t]))} />}
      {asked.has("older") && <OlderQuestion {...shared} covered={covered} />}

      {quietOnes.length > 0 && (
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm">
          <input type="checkbox" checked={answers.makeCount} onChange={(e) => set({ makeCount: e.target.checked })} className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 text-slate-700">
            Make {plural(quietOnes.length, "row")} that {quietOnes.length === 1 ? "is" : "are"} already here count in the balance
            <span className="mt-0.5 block text-xs text-slate-500">
              {quietOnes.length === 1 ? "It was" : "They were"} saved “for reporting only”: in income and spending, but not in the balance. They come to {sums(quietOnes.filter((t) => t.type === "expense"))} out
              and {sums(quietOnes.filter((t) => t.type === "income"))} in.
            </span>
          </span>
        </label>
      )}
      {!asked.has("count") && (each.now.changes?.length ?? 0) + (each.now.remove?.length ?? 0) > 0 && (
        <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{detail(figures?.now, "No balance changes.")}</div>
      )}

      {less.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          <Lines list={less}>{(l) => <li key={l.entry.id}>{lessPaidText(l)}</li>}</Lines>
        </div>
      )}

      {rows.length > 0 && (
        <div className="rounded-lg border border-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-x-3 border-b border-slate-100 px-3 py-1">
            <p className="flex items-center text-sm text-slate-600">
              {rows.length === ticked ? plural(rows.length, "row") : `${ticked} of ${plural(rows.length, "row")}`} to import
              <InfoTip
                large
                label="Rows to import"
                text="Untick a row to leave it out: it isn't saved, and importing the same file later offers it again. The totals and the balance above follow the ticks."
              />
            </p>
            <button type="button" className="min-h-11 text-sm text-blue-600" onClick={() => tick(rows.map((t) => plan.rowOf.get(t.id)!), ticked === 0)}>
              {ticked === 0 ? "Tick all" : "Untick all"}
            </button>
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {rows.slice(0, limit).map((t) => {
              const n = plan.rowOf.get(t.id)!;
              const on = !leaveOut.has(n);
              const extras = [
                t.type === "transfer" ? `to ${accountsById.get(t.transferToAccountId ?? "")?.name}` : "",
                t.categoryId ? categoryPath(named, t.categoryId) : "",
                usedAccounts.length > 1 ? (accountsById.get(t.accountId)?.name ?? "") : "",
              ].filter(Boolean);
              return (
                <li key={t.id}>
                  <label className={`flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2 ${on ? "" : "opacity-50"}`}>
                    <input type="checkbox" checked={on} onChange={(e) => tick([n], e.target.checked)} className="mt-1 h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-slate-700">{t.note ?? "No note"}</span>
                      <span className="block text-xs text-slate-500">{[formatDate(t.date), ...extras].join(" · ")}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className={`block ${t.type === "income" ? "text-emerald-700" : "text-slate-800"}`}>{formatMoneyExact(t.amount, t.currency)}</span>
                      <Badge tone={t.type === "income" ? "green" : t.type === "transfer" ? "blue" : "red"}>{inWords(t.type)}</Badge>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {rows.length > limit && (
            <button type="button" className="min-h-11 w-full border-t border-slate-100 text-sm text-blue-600" onClick={() => setLimit((l) => l + PAGE)}>
              Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} left)
            </button>
          )}
        </div>
      )}
      <LeftOutPanel plan={plan} bring={answers.bring} onTick={bring} />
      <SkippedRowsPanel rows={plan.skippedRows} open={showSkipped} onToggle={() => setShowSkipped((s) => !s)} />
    </div>
  );
}
