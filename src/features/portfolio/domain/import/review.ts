// The answers given on the review of a bank or card import, and what the import writes with them.
// Pure: the store writes `answeredPlan`, and the review works out its figures from `withPlan`.

import type { FxTable } from "../../../../lib/money/currency";
import { desiredAutopayTransfers, isAutopayTransaction, olderPayments, type AutopayHints } from "../autopay";
import { SHARED, type Account, type Category, type ID, type ImportBatch, type Person, type Transaction } from "../../model/types";
import { entriesFor, IMPORTED_TXN, stillAlike, type LookAlike, type TransferPair } from "./matches";
import type { EntryChange, TxnImportPlan } from "./transactions";

/** Entries for payments that auto-pay will record as well, each with the id of that payment. `older`: the
 *  payments among them, for older statements, that auto-pay makes only if the person says so. `brought`: the
 *  import has the statement's purchases or its payment. `whole`: each entry is of the payment's amount. */
export type Covered = ReadonlyMap<Transaction, ID> & { readonly older?: ReadonlyMap<ID, { brought: boolean; whole: boolean }> };

/** What to do with rows stored earlier the other way round: turn the stored ones, leave them, or
 *  add the file's rows as well (they are different payments that look alike). */
export type TurnedAnswer = "turn" | "leave" | "add";

/** Do the rows change the account's balance? "no": they are "reporting only"
 *  (`excludeFromBalance`): they count as income and spending, but the balance and net worth stay,
 *  which is right for a past that today's balance already includes. "correct": yes, and the balance
 *  corrections that stood for the same money (`TxnImportPlan.corrections`) are taken out. */
export type CountAnswer = "yes" | "no" | "correct";

/** One answer for a group of rows, and the rows it doesn't go for. */
export interface Group<T extends string> {
  answer: T | null;
  except: ReadonlySet<number>;
}

/** The answers so far. Null: not given yet. Nothing is picked for the person. Rows go by their
 *  number in the file. */
export interface ReviewState {
  /** Rows unticked on the review. */
  leaveOut: ReadonlySet<number>;
  /** Rows of `TxnImportPlan.leftOut` ticked to bring in anyway. */
  bring: ReadonlySet<number>;
  turned: TurnedAnswer | null;
  /** `plan.same`: the entry there already, or another payment. */
  same: Group<"same" | "different">;
  /** Another row that is the entry instead (one of `LookAlike.also`), by the number of the row that was asked
   *  about first. That one is a new entry then. */
  instead: ReadonlyMap<number, number>;
  /** Rows said to be the entry by themselves, with "It is this one" or unticked under "different". That holds
   *  whichever answer the other rows get. By the same number, and never one of `same.except`. */
  known: ReadonlySet<number>;
  /** `alikeAgain`: the same question once more, about the rows that `same` left with another entry. By the numbers of
   *  those rows. Another answer to `same` takes this one back. */
  again: Group<"same" | "different">;
  count: CountAnswer | null;
  /** `plan.pairs`: one transfer, or two entries. */
  pairs: Group<"transfer" | "separate">;
  /** `plan.payments`: left out (auto-pay records them), a transfer from the account `from`, or
   *  money in as the file says. */
  payments: Group<"leave" | "from" | "money"> & { from: ID };
  /** Entries for payments that auto-pay will record as well: take them out, or keep both. */
  covered: "out" | "keep" | null;
  /** The same for `Covered.older`: auto-pay's payment takes the entry's place, the entry stays and auto-pay
   *  adds nothing, or both, as the entry is other money. */
  older: "out" | "entry" | "both" | null;
  /** Make the rows that are here for reporting only count in the balance. */
  makeCount: boolean;
}

const NONE: ReadonlySet<number> = new Set();
export const NO_ANSWERS: ReviewState = {
  leaveOut: NONE,
  bring: NONE,
  turned: null,
  same: { answer: null, except: NONE },
  instead: new Map(),
  known: NONE,
  again: { answer: null, except: NONE },
  count: null,
  pairs: { answer: null, except: NONE },
  payments: { answer: null, except: NONE, from: "" },
  covered: null,
  older: null,
  makeCount: false,
};

/** An entry's fields as a transfer. One has no owner, category or paid-in currency of its own. */
const asTransfer = (from: ID, to: ID): Partial<Transaction> => ({
  type: "transfer",
  accountId: from,
  transferToAccountId: to,
  personId: SHARED,
  sharedWith: undefined,
  categoryId: undefined,
  originalAmount: undefined,
  originalCurrency: undefined,
});

/** `plan.same` as the person has it: `row` is the one said to be the entry, `n` the number of the row asked
 *  about first, which `ReviewState.same.except`, `instead` and `known` go by. `others`: the rows it could be instead.
 *  Without those whose row is left out. */
export function lookAlikes(plan: TxnImportPlan, r: ReviewState): { n: number; row: Transaction; stored: Transaction; others: Transaction[] }[] {
  const num = (t: Transaction): number => plan.rowOf.get(t.id)!;
  const taken = new Set(r.instead.values());
  return plan.same.flatMap(({ row: first, stored, also }: LookAlike) => {
    const n = num(first);
    const row = also.find((t) => num(t) === r.instead.get(n)) ?? first;
    if (r.leaveOut.has(num(row))) return [];
    const others = [first, ...also].filter((t) => t !== row && !r.leaveOut.has(num(t)) && !taken.has(num(t)));
    return [{ n, row, stored, others }];
  });
}

/** Was the row that `n` stands for said to be another payment than its entry? */
export const isApart = (r: ReviewState, n: number): boolean => (r.same.answer === "same" ? r.same.except.has(n) : r.same.answer === "different" && !r.known.has(n));

/** The same for the second question, about `alikeAgain`. */
export const isApartAgain = (r: ReviewState, n: number): boolean => r.again.answer === "different" || r.again.except.has(n);

type Again = readonly { n: number; row: Transaction; stored: Transaction }[];
/** What `alikeAgain` found last. One tap asks for it about ten times, for one and the same state of the answers. */
const lastAgain = new WeakMap<TxnImportPlan, { r: ReviewState; found: Again }>();

/** The rows that come in as new by the answer about `plan.same`, and that look like another entry that no row is. Of
 *  two payments of one amount on nearly the same day the first look can take each for the other, and a truthful "no" to
 *  both, or "It is this one" for one of them, would bring in what is there (BUG-181, BUG-188). Asked once: with three
 *  or more of one amount, a pair that was never shown can be left. */
export function alikeAgain(plan: TxnImportPlan, r: ReviewState): Again {
  if (r.same.answer === null) return [];
  const last = lastAgain.get(plan);
  if (last && (["same", "instead", "known", "leaveOut"] as const).every((k) => last.r[k] === r[k])) return last.found;
  const found = findAgain(plan, r);
  lastAgain.set(plan, { r, found });
  return found;
}

function findAgain(plan: TxnImportPlan, r: ReviewState): Again {
  // Not the ones that were only offered: one of them can be in another question, as one side of a transfer.
  const asked = new Set(plan.same.map((m) => m.row.id));
  /** The rows and entries that are the same by now, and by entry the rows it was shown with, of both sides of a transfer. */
  const done = new Set<ID>();
  const shown = new Map<ID, Set<ID>>();
  for (const { n, row, stored, others } of lookAlikes(plan, r)) {
    asked.add(row.id);
    if (isApart(r, n)) shown.set(stored.id, new Set([...(shown.get(stored.id) ?? []), ...[row, ...others].map((t) => t.id)]));
    else done.add(row.id).add(stored.id);
  }
  const num = (t: Transaction): number => plan.rowOf.get(t.id)!;
  const rows = plan.comparable.rows.filter((s) => asked.has(s.t.id) && !done.has(s.t.id) && !r.leaveOut.has(num(s.t)));
  if (rows.length === 0) return [];
  const entries = plan.comparable.entries.filter((s) => !done.has(s.t.id));
  return stillAlike({ rows, entries }, (row, stored) => shown.get(stored)?.has(row) === true).map((m) => ({ n: num(m.row), ...m }));
}

const without = (from: ReadonlySet<number>, these: ReadonlySet<number>): ReadonlySet<number> => new Set([...from].filter((n) => !these.has(n)));

/** "It is this one": `row` is the entry, not the row that `n` stands for so far. That says "the same" of this
 *  one, before or after an answer for all of them, and nothing new of the others. Said of every one, it is the
 *  answer. A row that is left out for now counts as one of the others: it can be ticked again. */
export function itIsThisOne(plan: TxnImportPlan, r: ReviewState, n: number, row: Transaction): ReviewState {
  const known = new Set(r.known).add(n);
  const next = { ...r, again: NO_ANSWERS.again, instead: new Map(r.instead).set(n, plan.rowOf.get(row.id)!), known, same: { ...r.same, except: without(r.same.except, new Set([n])) } };
  return plan.same.every((m) => known.has(plan.rowOf.get(m.row.id)!)) ? { ...next, same: { ...next.same, answer: "same" } } : next;
}

/** The answer about `plan.same` with the rows it doesn't go for, as the question shows them. */
export const sameGroup = (r: ReviewState): ReviewState["same"] => (r.same.answer === "different" ? { answer: "different", except: r.known } : r.same);

/** `sameGroup` changed by the person: another answer, or a row ticked or unticked. "Different" after each row
 *  was said to be the entry takes that back, as there is no other row it could be about. */
export function answerSame(plan: TxnImportPlan, r: ReviewState, g: ReviewState["same"]): ReviewState {
  const tick = g.answer === r.same.answer;
  if (g.answer === "different") {
    const known = tick ? g.except : lookAlikes(plan, r).every((m) => r.known.has(m.n)) ? NONE : r.known;
    return { ...r, again: NO_ANSWERS.again, known, same: { answer: "different", except: without(r.same.except, known) } };
  }
  const except = tick ? g.except : r.same.except;
  return { ...r, again: NO_ANSWERS.again, known: without(r.known, except), same: { answer: g.answer, except } };
}

/** Other rows are left out. That can pair the rows and entries for the second question in another way. With a pair that
 *  wasn't asked about before, it is asked anew. */
export function leavingOut(plan: TxnImportPlan, r: ReviewState, leaveOut: ReadonlySet<number>): ReviewState {
  const next = { ...r, leaveOut };
  const asked = new Map(alikeAgain(plan, r).map((m) => [m.row, m.stored]));
  return alikeAgain(plan, next).every((m) => asked.get(m.row) === m.stored) ? next : { ...next, again: NO_ANSWERS.again };
}

/** The stored entries that are here for reporting only and are a row of the file again: each once,
 *  also when it stands for two rows. */
export const reportingOnly = (plan: TxnImportPlan): Transaction[] => [
  ...new Set(plan.leftOut.flatMap(({ stored }) => (stored?.excludeFromBalance && stored.type !== "transfer" ? [stored] : []))),
];

/** The pairs that can be one transfer. Not when the stored side counts in the balance (or is made
 *  to) and the new one doesn't, or the reverse: a transfer moves both accounts or neither. Nor when
 *  the stored side is turned round: both sides then went the same way. */
export const joinable = (plan: TxnImportPlan, r: ReviewState): TransferPair[] => {
  const turned = new Set(r.turned === "turn" ? plan.turnedRows.map((t) => t.stored.id) : []);
  const counted = new Set(r.makeCount ? reportingOnly(plan).map((t) => t.id) : []);
  const quiet = (t: Transaction): boolean => !!t.excludeFromBalance && !counted.has(t.id);
  return plan.pairs.filter((p) => !p.stored || (quiet(p.other) === (r.count === "no") && !turned.has(p.other.id)));
};

/** The answers that make sense for `Covered.older`. Auto-pay's payment takes the place only of entries of its
 *  amount, and comes beside one only with the import that brings its statement. */
export function olderAnswers(covered: Covered): NonNullable<ReviewState["older"]>[] {
  const all = [...(covered.older?.values() ?? [])];
  return [...(all.every((o) => o.whole) ? ["out" as const] : []), "entry", ...(all.every((o) => o.brought) ? ["both" as const] : [])];
}

/** The plan with the answers so far applied: what the import will write. A question still open
 *  changes nothing. An account, category or person that only left-out rows needed isn't created. */
export function reviewedPlan(plan: TxnImportPlan, r: ReviewState, covered: Covered = new Map()): TxnImportPlan {
  const num = (t: Transaction): number => plan.rowOf.get(t.id)!;
  const changes = new Map<ID, EntryChange>();
  const change = (stored: Transaction, fields: Partial<Transaction>): void =>
    void changes.set(stored.id, { stored, fields: { ...changes.get(stored.id)?.fields, ...fields } });
  /** The stored entry stands for this row from now on. */
  const standsFor = (stored: Transaction, row: Transaction): void =>
    change(stored, { importedAs: [...(changes.get(stored.id)?.fields.importedAs ?? stored.importedAs ?? []), row.id] });
  /** New rows that aren't an entry of their own, and the ones that are another kind of entry. */
  const gone = new Set<ID>();
  const as = new Map<ID, Partial<Transaction>>();
  const apart = new Map<ID, ReadonlySet<ID>>();
  const saidApart = (stored: Transaction, row: Transaction): void => void apart.set(stored.id, new Set([...(apart.get(stored.id) ?? []), row.id]));
  const quiet = r.count === "no" ? true : undefined;

  if (r.turned === "turn") for (const { stored, row } of plan.turnedRows) change(stored, { type: row.type });
  if (r.makeCount) for (const stored of reportingOnly(plan)) change(stored, { excludeFromBalance: undefined });
  if (r.same.answer !== null) {
    for (const { n, row, stored } of lookAlikes(plan, r)) {
      if (isApart(r, n)) {
        saidApart(stored, row);
        continue;
      }
      gone.add(row.id);
      standsFor(stored, row);
    }
  }
  if (r.again.answer !== null) {
    for (const { n, row, stored } of alikeAgain(plan, r)) {
      if (isApartAgain(r, n)) {
        saidApart(stored, row);
        continue;
      }
      apart.delete(stored.id);
      gone.add(row.id);
      standsFor(stored, row);
    }
  }
  if (r.pairs.answer === "transfer") {
    for (const { row, other, stored } of joinable(plan, r)) {
      if (r.pairs.except.has(num(row)) || r.leaveOut.has(num(row)) || (!stored && r.leaveOut.has(num(other)))) continue;
      const fields = row.type === "expense" ? asTransfer(row.accountId, other.accountId) : asTransfer(other.accountId, row.accountId);
      if (stored) {
        gone.add(row.id);
        change(other, fields);
        standsFor(other, row);
      } else {
        gone.add(other.id);
        as.set(row.id, { ...fields, importedAs: [other.id] });
      }
    }
  }
  const left: Transaction[] = [];
  for (const row of plan.payments) {
    if (r.payments.except.has(num(row))) continue;
    if (r.payments.answer === "leave") {
      gone.add(row.id);
      if (!r.leaveOut.has(num(row)) && !quiet) left.push(row);
    }
    if (r.payments.answer === "from") as.set(row.id, asTransfer(r.payments.from, row.accountId));
  }
  const remove: Transaction[] = r.count === "correct" ? [...plan.corrections] : [];
  const rows = [
    ...[...plan.transactions, ...(r.turned === "add" ? plan.turnedRows.map((t) => t.row) : [])].filter((t) => !r.leaveOut.has(num(t))),
    ...plan.leftOut.map((l) => l.row).filter((t) => r.bring.has(num(t))),
  ];
  const paid: NonNullable<TxnImportPlan["paid"]> = [];
  const beside = new Set<ID>();
  const older = r.older !== null && olderAnswers(covered).includes(r.older) ? r.older : null;
  if (covered.size > 0) {
    const added = new Set(rows.map((t) => t.id));
    for (const [t, payment] of covered) {
      const doubt = covered.older?.get(payment);
      if (doubt && older === "both") beside.add(payment);
      if ((doubt ? older : r.covered) !== "out") continue;
      const { id } = t;
      paid.push({ entry: id, payment, rows: [...new Set([id, ...(t.importedAs ?? [])].filter((x) => x.startsWith(IMPORTED_TXN)))] });
      if (added.has(id)) gone.add(id);
      else {
        // As it is stored: `covered` has it with this plan's changes.
        const stored = changes.get(id)?.stored ?? t;
        changes.delete(id);
        remove.push(stored);
      }
    }
  }
  const transactions = rows
    .filter((t) => !gone.has(t.id))
    .map((t) => ({ ...t, ...as.get(t.id), excludeFromBalance: quiet }));
  const otherPayments = new Set([
    ...(r.turned === "add" ? plan.turnedRows.map((t) => t.stored.id) : []),
    ...plan.leftOut.flatMap((l) => (l.stored && r.bring.has(num(l.row)) ? [l.stored.id] : [])),
  ]);
  const usedAccounts = new Set(transactions.flatMap((t) => [t.accountId, t.transferToAccountId]));
  for (const c of changes.values()) usedAccounts.add(c.fields.accountId).add(c.fields.transferToAccountId);
  const newAccounts = plan.newAccounts.filter((a) => usedAccounts.has(a.id));
  const usedPeople = new Set([...transactions.map((t) => t.personId), ...newAccounts.map((a) => a.personId)]);
  const newPeople = plan.newPeople.filter((p) => usedPeople.has(p.id));
  const usedCategories = new Set(transactions.map((t) => t.categoryId));
  // A parent is needed by the subcategory it holds (two levels only).
  for (const c of plan.newCategories) if (usedCategories.has(c.id)) usedCategories.add(c.parentId);
  const newCategories = plan.newCategories.filter((c) => usedCategories.has(c.id));
  return {
    ...plan,
    newAccounts,
    newPeople,
    newCategories,
    transactions,
    // Added as other payments: the stored ones aren't these rows.
    duplicateIds: plan.duplicateIds.filter((id) => !otherPayments.has(id) && !r.bring.has(plan.rowOf.get(id) ?? NaN)),
    apart,
    changes: [...changes.values()],
    remove,
    paid,
    beside: [...beside],
    left,
    totals: {
      ...plan.totals,
      imported: transactions.length,
      expense: transactions.filter((t) => t.type === "expense").length,
      income: transactions.filter((t) => t.type === "income").length,
      newAccounts: newAccounts.length,
      newCategories: newCategories.length,
      newPeople: newPeople.length,
    },
  };
}

/** The questions the review still has to ask, in the order it shows them. */
export type OpenQuestion = "turned" | "same" | "again" | "count" | "pairs" | "payments" | "covered" | "older";

/** Which questions matter with the answers so far: one about rows that are all left out doesn't. */
export function questions(plan: TxnImportPlan, r: ReviewState, covered: Covered = new Map()): Set<OpenQuestion> {
  const ticked = (t: Transaction): boolean => !r.leaveOut.has(plan.rowOf.get(t.id)!);
  const out = new Set<OpenQuestion>();
  if (plan.turnedRows.length > 0) out.add("turned");
  if (lookAlikes(plan, r).length > 0) out.add("same");
  if (alikeAgain(plan, r).length > 0) out.add("again");
  if (reviewedPlan(plan, r).transactions.length > 0) out.add("count");
  if (joinable(plan, r).some((p) => ticked(p.row))) out.add("pairs");
  if (plan.payments.some(ticked)) out.add("payments");
  for (const payment of covered.values()) out.add(covered.older?.has(payment) ? "older" : "covered");
  return out;
}

/** The plan as answered, or null while a question that matters is open. */
export function answeredPlan(plan: TxnImportPlan, r: ReviewState, covered: Covered = new Map()): TxnImportPlan | null {
  const answer: Record<OpenQuestion, unknown> = {
    turned: r.turned,
    same: r.same.answer,
    again: r.again.answer,
    count: r.count,
    pairs: r.pairs.answer,
    payments: r.payments.answer === "from" && r.payments.from === "" ? null : r.payments.answer,
    covered: r.covered,
    older: r.older !== null && olderAnswers(covered).includes(r.older) ? r.older : null,
  };
  for (const q of questions(plan, r, covered)) if (answer[q] === null) return null;
  return reviewedPlan(plan, r, covered);
}

/** The data as it is once a reviewed plan is written, for the figures the review shows. */
export function withPlan<S extends { accounts: Account[]; people: Person[]; categories: Category[]; transactions: Transaction[] }>(state: S, plan: TxnImportPlan): S {
  const changed = new Map((plan.changes ?? []).map((c) => [c.stored.id, c.fields]));
  const removed = new Set((plan.remove ?? []).map((t) => t.id));
  return {
    ...state,
    accounts: [...state.accounts, ...plan.newAccounts],
    people: [...state.people, ...plan.newPeople],
    categories: [...state.categories, ...plan.newCategories],
    transactions: [
      ...state.transactions.filter((t) => !removed.has(t.id)).map((t) => (changed.has(t.id) ? { ...t, ...changed.get(t.id) } : t)),
      ...plan.transactions,
    ],
  };
}

/** What the plan tells auto-pay about older statements' payments. `before`: the data without the plan. */
export function hintsOf(before: { transactions: readonly Transaction[] }, plan: TxnImportPlan): AutopayHints {
  const made = [...(plan.paid ?? []).map((p) => p.payment), ...(plan.beside ?? [])];
  const counted = (plan.changes ?? []).filter(({ stored, fields }) => ("excludeFromBalance" in fields && stored.excludeFromBalance) || fields.type !== undefined);
  return {
    known: new Set(made.length > 0 ? made.filter(olderPayments(before.transactions)) : []),
    added: new Set([...plan.transactions.map((t) => t.id), ...counted.map((c) => c.stored.id)]),
    left: plan.left,
  };
}

/** The entries for payments that card auto-pay records as well, once the plan is written (BUG-93):
 *  the file brings the card's purchases, so auto-pay now adds the payment that the bank's file, or
 *  this one, also has. A payment can have two, a row of the bank's file and one of the card's. `after`
 *  is the data with the plan written, and `hints` are the plan's (`hintsOf`). With them, an older statement's
 *  payment that is in doubt is asked about too, when the import brings that statement or an entry for the
 *  payment. What the statements after it owe depends on the `answer` to that. */
export function coveredByAutopay(
  before: { transactions: readonly Transaction[] },
  after: { accounts: Account[]; transactions: Transaction[]; fx?: FxTable },
  today: string,
  hints?: AutopayHints,
  answer: ReviewState["older"] = null,
): Covered {
  if (!after.accounts.some((a) => a.autopay)) return new Map();
  const known = new Map(before.transactions.map((t) => [t.id, t.amount]));
  const out = new Map<Transaction, ID>();
  const older = new Map<ID, { brought: boolean; whole: boolean }>();
  const entries = after.transactions.filter((t) => !isAutopayTransaction(t) && !t.excludeFromBalance);
  const find = entriesFor(entries, after.accounts, (t) => !known.has(t.id));
  // An entry that pays into the card changes what the statements after it owe once it is out, so they
  // are worked out without it.
  desiredAutopayTransfers(
    after.accounts,
    after.transactions,
    today,
    after.fx,
    (payment, close, doubt) => {
      if (known.get(payment.id) === payment.amount || payment.date > today) return [];
      if (doubt && !hints) return undefined;
      const found = find(payment, close);
      if (doubt && !doubt.brought && found.every((t) => known.has(t.id))) return undefined;
      const list = found.length > 0 || !doubt ? found : doubt.alike.filter((t) => !out.has(t));
      if (list.length === 0) return doubt ? undefined : [];
      for (const t of list) out.set(t, payment.id);
      if (!doubt) return list;
      const whole = list.some((t) => t.type !== "transfer" || (t.transferToAmount ?? t.amount) === payment.amount);
      older.set(payment.id, { brought: doubt.brought, whole });
      if (answer === "both") return [];
      return whole && answer !== "entry" ? list : undefined;
    },
    hints,
  );
  return Object.assign(out, { older });
}

/** An entry that an earlier import took out for a payment of auto-pay, and that payment, which is lower (0:
 *  gone) once the plan is written, as when the file has other money for the card. The entry stays out: only
 *  an undo brings it back. So the review says why the balances move. */
export interface LessPaid {
  entry: Transaction;
  payment: Transaction;
  now: number;
}

export function lessPaid(
  before: { transactions: readonly Transaction[] },
  after: { accounts: Account[]; transactions: Transaction[]; fx?: FxTable },
  imports: readonly ImportBatch[],
  today: string,
  hints?: AutopayHints,
): LessPaid[] {
  const stored = new Map(before.transactions.map((t) => [t.id, t]));
  const out = imports.flatMap((b) =>
    (b.removedTransactions ?? []).flatMap((entry) => {
      const payment = stored.get(b.paidBy?.[entry.id]?.payment ?? "");
      return payment ? [{ entry, payment }] : [];
    }),
  );
  if (out.length === 0) return [];
  const paid = new Map(desiredAutopayTransfers(after.accounts, after.transactions, today, after.fx, undefined, hints).map((t) => [t.id, t.amount]));
  return out.map((o) => ({ ...o, now: paid.get(o.payment.id) ?? 0 })).filter((o) => o.now < o.payment.amount);
}
