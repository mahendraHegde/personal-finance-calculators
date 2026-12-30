// What the form of a recurring expense or income makes of what was typed, and what saving it will do, in
// words. No React: the screen is RecurringForm.tsx.

import { roundCents } from "../../../lib/money/currency";
import { addDaysIso, addMonthsIso, daysBetweenIso, isValidIsoDate } from "../../../lib/util/date";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import { readNumber } from "../../../lib/util/number";
import { dueDates, FOLLOWS_RULE, goingOn, isUntouched, movesLike, nextDue, parseRecurringId, paymentOn, planRecurring, recurringState, recurringTxnId, termsOn, wasDue, type RecurringPlan } from "../domain/recurring";
import { isAutopayTransaction, parseAutopayId, paymentsChanged } from "../domain/autopay";
import { archivedAhead, earliestStart } from "../domain/recurring-rules";
import { sharedMembers } from "../domain/choice";
import { correctedOn, mayBeCorrection } from "../domain/corrections";
import { accountTxnDelta, isAssetAccount } from "../domain/networth";
import { SHARED, type Account, type ID, type RecurringEvery, type RecurringRule, type RecurringTerms, type Transaction } from "../model/types";
import type { PortfolioState } from "../state/store";
import { accountNameIn, plural, SPLIT } from "./helpers";

/** What can change from one payment on: the price, the account, the category, and whose it is. */
export type TermField = "amount" | "accountId" | "categoryId" | "personId";

export interface RuleDraft {
  type: RecurringRule["type"];
  name: string;
  /** As typed. */
  amount: string;
  every: RecurringEvery;
  /** ISO dates, "" while there is none. */
  start: string;
  end: string;
  accountId: ID;
  categoryId?: ID;
  /** A person, SHARED, or SPLIT between `members`. "" when the one it had is gone, as with the account. */
  personId: string;
  members: readonly ID[];
  /** The due date from which on a change goes. The form shows the terms of that payment, */
  from: string;
  /** besides what the person has changed in it: only these fields are changed by saving. */
  typed: readonly TermField[];
}

export interface DraftProblem {
  field: "name" | "amount" | "start" | "end" | "account" | "person";
  /** What to do about it. */
  text: string;
}

/** Why it can't be saved yet, in the order of the form. `fixed`: the first payment can't be changed any more.
 *  `was`: the rule as it is stored: one that was stopped before its first payment can still get another name. */
export function draftProblems(d: RuleDraft, today: string, fixed = false, was?: RecurringRule): DraftProblem[] {
  const out: DraftProblem[] = [];
  const say = (field: DraftProblem["field"], text: string): void => void out.push({ field, text });
  const amount = readNumber(d.amount);
  if (!d.name.trim()) say("name", "Give it a name.");
  if (amount === null || !Number.isFinite(amount) || roundCents(amount) <= 0) say("amount", "Type the amount of one payment, above 0.");
  if (!d.start) say("start", "Type the day of the first payment.");
  else if (!fixed && d.start < earliestStart(today)) say("start", `The first payment can be at most a year back: ${formatDate(earliestStart(today))} or later. Add older payments by hand under Entries.`);
  if (d.start && d.end && d.end < d.start && !(was?.start === d.start && was.end === d.end)) say("end", "The last payment is before the first one.");
  if (!d.accountId) say("account", "Pick the account.");
  if (!d.personId) say("person", "Pick whose it is.");
  if (d.personId === SPLIT && d.members.length < 2) say("person", "Pick at least two people for the split.");
  return out;
}

/** Why a rule can't be saved on the account it has, or undefined. */
export function archivedText(rule: RecurringRule, accounts: readonly Account[], today: string): string | undefined {
  const a = archivedAhead(rule, accounts, today);
  return a && `${a.name} is archived, so nothing can be added to it. Pick another account, or unarchive it under Manage.`;
}

type Terms = Omit<RecurringTerms, "from">;

const GOES_WITH: Record<TermField, (keyof Terms)[]> = { amount: ["amount"], accountId: ["accountId"], categoryId: ["categoryId"], personId: ["personId", "sharedWith"] };

const sameSplit = (a: Terms, b: Terms): boolean => a.personId === b.personId && [...(a.sharedWith ?? [])].sort().join() === [...(b.sharedWith ?? [])].sort().join();

/** What differs between two terms. */
const changesOf = (a: Terms, b: Terms): TermField[] => [
  ...(a.amount !== b.amount ? ["amount" as const] : []),
  ...(a.accountId !== b.accountId ? ["accountId" as const] : []),
  ...((a.categoryId || undefined) !== (b.categoryId || undefined) ? ["categoryId" as const] : []),
  ...(sameSplit(a, b) ? [] : ["personId" as const]),
];

/** `onto` with this field as `from` has it, and none that is empty. */
function take(onto: RecurringTerms, field: TermField, from: Terms): RecurringTerms {
  const { sharedWith, categoryId, ...out } = { ...onto, ...Object.fromEntries(GOES_WITH[field].map((f) => [f, from[f]])) } as RecurringTerms;
  return { ...out, ...(sharedWith?.length ? { sharedWith } : {}), ...(categoryId ? { categoryId } : {}) };
}

/** `terms` when each of the fields `typed` is as in `now` from the due date `from` on. What wasn't typed stays as it
 *  is for every payment: another category takes no price along. A change that is set for a day after the next payment
 *  (`next`) stays too, and what comes after it. */
function changedTerms(terms: readonly RecurringTerms[], { from, next, typed, now }: { from: string; next: string; typed: readonly TermField[]; now: Terms }): RecurringTerms[] {
  const shown = termsOn({ terms: [...terms] }, next);
  let all = [...terms.filter((t) => t.from < from), { ...termsOn({ terms: [...terms] }, from), from }, ...terms.filter((t) => t.from > from)];
  for (const field of typed) {
    let on = true;
    all = all.map((t) => {
      if (t.from > next && changesOf(t, shown).includes(field)) on = false;
      return on && t.from >= from ? take(t, field, now) : t;
    });
  }
  return all.filter((t, i) => i === 0 || changesOf(all[i - 1]!, t).length > 0);
}

/** The form of the rule `was` with the payment of `from` picked: it shows what counts for that one, and what the
 *  person has typed stays. What was deleted has to be picked anew, and never by itself: "". */
export function pickFrom(d: RuleDraft, from: string, was: RecurringRule, { accounts, people }: Pick<PortfolioState, "accounts" | "people">): RuleDraft {
  const t = termsOn(was, from);
  const isThere = (id: ID): boolean => id === SHARED || people.some((p) => p.id === id);
  const split = sharedMembers(t);
  const members = split?.filter(isThere);
  const shown: Record<TermField, Partial<RuleDraft>> = {
    amount: { amount: String(t.amount) },
    accountId: { accountId: accounts.some((a) => a.id === t.accountId && a.currency === was.currency) ? t.accountId : "" },
    categoryId: { categoryId: t.categoryId },
    personId: { personId: members ? SPLIT : isThere(t.personId) ? t.personId : "", members: members ?? [] },
  };
  const rest = (Object.keys(shown) as TermField[]).filter((f) => !d.typed.includes(f)).map((f) => shown[f]);
  // A split between those who are left differs from the stored one already.
  const less = members !== undefined && members.length < split!.length && !d.typed.includes("personId");
  return { ...d, from, ...Object.assign({}, ...rest), ...(less ? { typed: [...d.typed, "personId"] } : {}) };
}

/** When the picked payment had another price than the next one, and none was typed: both, for a button that takes
 *  the next one's price back to it. */
export function priceThen(d: RuleDraft, was: RecurringRule, today: string): { then: number; next: number; due: string } | undefined {
  const due = nextAnyway(was, today);
  const [then, next] = [termsOn(was, d.from).amount, termsOn(was, due).amount];
  return d.typed.includes("amount") || then === next ? undefined : { then, next, due };
}

/** The next due date, also of a rule that is paused or stopped: when it would be, once it goes on. */
const nextAnyway = (r: RecurringRule, today: string): string => nextDue({ ...r, end: undefined, pauses: undefined }, today) ?? r.start;

/** The rule as Save stores it, or undefined while something is missing. `recorded`: `was` has payments, so its
 *  first date and how often it is due are fixed, and a change goes from `from` on. */
export function ruleFrom(d: RuleDraft, { id, accounts, was, recorded, today }: { id: ID; accounts: readonly Account[]; was?: RecurringRule; recorded: boolean; today: string }): RecurringRule | undefined {
  const fixed = recorded && was !== undefined;
  if (draftProblems(d, today, fixed, was).length > 0) return undefined;
  const now: Terms = {
    amount: readNumber(d.amount)!,
    accountId: d.accountId,
    personId: d.personId === SPLIT ? SHARED : d.personId,
    ...(d.personId === SPLIT ? { sharedWith: [...d.members].sort() } : {}),
    ...(d.categoryId ? { categoryId: d.categoryId } : {}),
  };
  const rest: Partial<RecurringRule> = { ...was };
  delete rest.end;
  return {
    ...rest,
    id,
    name: d.name.trim(),
    type: fixed ? was.type : d.type,
    currency: fixed ? was.currency : (accounts.find((a) => a.id === d.accountId)?.currency ?? was?.currency ?? ""),
    every: fixed ? was.every : d.every,
    start: fixed ? was.start : d.start,
    terms: fixed ? changedTerms(was.terms, { from: d.from, next: nextAnyway(was, today), typed: d.typed, now }) : [{ from: d.start, ...now }],
    ...(d.end ? { end: d.end } : {}),
  };
}

/** The card whose auto-pay recorded `t`, by name, and whether it goes on with the next bills. */
export function autopayOf(t: Pick<Transaction, "id">, accounts: readonly Account[]): { card?: string; on: boolean } | undefined {
  const of = parseAutopayId(t.id);
  const card = of && accounts.find((a) => a.id === of.cardId);
  return of && { card: card?.name, on: card?.autopay !== undefined && !card.archived };
}

/** The entries that a form of the rule `id` has to look at: those of the last year, all of its own, and every balance
 *  correction and payment by auto-pay. Once, when it opens: what is typed is then held against these few. */
export function entriesFor(transactions: readonly Transaction[], rule: RecurringRule | undefined, today: string): Transaction[] {
  const since = addDaysIso(earliestStart(today), -31);
  const named = new Set(Object.values(rule?.settled ?? {}));
  return transactions.filter((t) => (t.date >= since && (t.type === "expense" || t.type === "income")) || mayBeCorrection(t) || isAutopayTransaction(t) || (rule !== undefined && (named.has(t.id) || parseRecurringId(t.id)?.ruleId === rule.id)));
}

/** The due dates that a change can start with: the next one, then the recorded ones, the newest first, and
 *  with them the one from which payments wait (`waitingFrom`). */
export function startChoices(r: RecurringRule, entries: readonly Transaction[], today: string, waiting?: string): string[] {
  const recorded = entries.map((t) => parseRecurringId(t.id)).filter((of) => of?.ruleId === r.id).map((of) => of!.due);
  const next = nextAnyway(r, today);
  return [next, ...[...new Set(waiting ? [...recorded, waiting] : recorded)].filter((due) => due < next).sort().reverse()];
}

/** Where a change has to start for the payments that can't be added (`RecurringPlan.blocked`): with the first
 *  terms that name what is gone, else with the oldest one that waits. Undefined when none does. */
export function waitingFrom(r: RecurringRule, known: Known, entries: readonly Transaction[], today: string): string | undefined {
  const { blocked } = planRecurring([r], known.accounts, entries, today, { ...known, only: r.id });
  if (blocked.length === 0) return undefined;
  const people = known.people && new Set([SHARED, ...known.people.map((p) => p.id)]);
  const gone = r.terms.find((t) => known.accounts.find((a) => a.id === t.accountId)?.currency !== r.currency || (people && ![t.personId, ...(t.sharedWith ?? [])].every((id) => people.has(id))));
  return gone?.from ?? blocked.flatMap((b) => b.dues).sort()[0];
}

/** Is this the first recurring payment of somebody whose other devices may still have an app that doesn't know
 *  them? Such a one can't load the data any more (RECURRING_DOC_VERSION), so the form says it before the first Save. */
export const othersFirst = ({ recurring, settings }: Pick<PortfolioState, "recurring" | "settings">): boolean => recurring.length === 0 && Boolean(settings.drive?.folderId);

export interface RuleEffect {
  /** The entries that saving adds now. */
  adds: Transaction[];
  /** Payments that may be in the entries already, each with the entry that looks like it: those that are due, and
   *  of a new rule the next ones, as long as each is there. `asked`: the app asks about it before it adds that
   *  payment (`planRecurring`). The others are added, and nothing asks about them afterwards. `card`: the one whose
   *  auto-pay recorded the entry, and goes on with the next bills. */
  there: { due: string; amount: number; entry: Transaction; asked: boolean; card?: string }[];
  /** Is it a new rule for a bill that a card's auto-pay records in any case? Then it is one too many altogether. */
  auto: boolean;
  /** The accounts whose balance was set for a later day than something that saving moves there (`balancesSet`). */
  before: SetBalance[];
  /** For a new rule, the first date that is after all in `there` and `before`. Not one that would move the later
   *  ones, and none for `auto`. For a change of recorded payments, the first one after those in `before` that the
   *  change can start with. None when it also adds payments: they are added whatever it starts with, and those before
   *  that one with the amount and account they had. */
  startWith?: string;
  /** What starting with that date does to the payments that saving adds: those that it leaves out, though nothing says
   *  that they are there already, and those that it adds all the same. */
  skips: string[];
  rest: string[];
  /** Due dates of recorded payments that change with the rule, of those that would but stay as they were
   *  typed or edited by hand or are in a file, and of those that aren't due by it any more. */
  change: string[];
  stay: string[];
  over: string[];
}

/** A balance that was set for the day `day`, and what a change of the entries does to it. */
export interface SetBalance {
  /** The account's name, with its owner when another one has the same name. */
  account: string;
  day: string;
  /** By a balance correction, and not as the opening balance. It has the payments of `day` itself too. */
  corrected: boolean;
  /** The payments that move it, by their due dates: those on the account itself, and those behind `bills`. */
  dues: string[];
  /** Of those on the account itself, the ones that are added, and the ones that are recorded and change. */
  adds: string[];
  changes: string[];
  /** The account pays for these cards by auto-pay, which takes other amounts from it then: on which days, and whether
   *  each time more (true) or less (false). */
  bills: { card: string; days: string[]; more?: boolean }[];
  /** On a card: auto-pay brings another amount to it, too. */
  paid: boolean;
  /** Nothing moves it that is due after this day. */
  until: string;
  /** By how much it moves in all, in the account's currency. `about`: without the interest on that. */
  off: number;
  about: boolean;
  currency: string;
}

/** An entry that is changed (`was` and `now`), added or deleted. */
export interface EntryChange {
  was?: Transaction;
  now?: Transaction;
}

const dayOf = ({ was, now }: EntryChange): string => (now ?? was)!.date;

/** How far from its day a payment typed by hand may be, in days: not as far as the one before it. The app itself
 *  asks only about those nearer than that (`planRecurring`), as most of these are something else. */
const NEAR: Record<RecurringEvery, number> = { week: 3, month: 15, quarter: 15, year: 15 };

/** What the effect of a rule goes by, besides the entries. */
export type Known = Pick<PortfolioState, "accounts" | "recurring"> & Partial<Pick<PortfolioState, "people" | "categories" | "settings" | "fx" | "holdingEvents" | "transactions">>;

/** The payments among `payments` that may be in the entries already, though the app doesn't ask about them, each with
 *  the nearest entry of the same amount. One entry is one payment only: the nearest, and of a rule that starts
 *  later (`start`) still the one that would have been due before it. Reads each entry once. `not`: entries that are
 *  other payments. One that the app asks about is too far from any other payment to come up here. */
function alikeOf(payments: readonly Transaction[], entries: readonly Transaction[], { every, start }: RecurringRule, not: ReadonlySet<ID>): RuleEffect["there"] {
  const amounts = new Set(payments.map((p) => roundCents(p.amount)));
  const best = new Map<string, { entry: Transaction; days: number }>();
  const earlier = every === "month" ? addMonthsIso(start, -1) : undefined; // only months are nearer to each other than twice `NEAR`
  for (const t of payments.length === 0 ? [] : entries) {
    if (!amounts.has(roundCents(t.amount)) || not.has(t.id) || parseRecurringId(t.id)) continue;
    let near: { payment: Transaction; days: number } | undefined;
    const most = earlier === undefined ? Infinity : Math.abs(daysBetweenIso(t.date, earlier));
    for (const p of payments) {
      const days = Math.abs(daysBetweenIso(t.date, p.date));
      if (days <= NEAR[every] && days < (near?.days ?? most) && movesLike(t, p) && roundCents(t.amount) === roundCents(p.amount)) near = { payment: p, days };
    }
    if (!near) continue;
    const is = best.get(near.payment.date);
    if (!is || near.days < is.days || (near.days === is.days && t.id < is.entry.id)) best.set(near.payment.date, { entry: t, days: near.days });
  }
  return payments.flatMap((p) => {
    const by = best.get(p.date)?.entry;
    return by ? [{ due: p.date, amount: p.amount, entry: by, asked: false }] : [];
  });
}

/** What `changes` does to the payments that auto-pay makes for the cards they are on (`paymentsChanged`). Only for a card
 *  where that can move a balance that was set, its own or that of an account that pays its bills: the others cost no
 *  look over all `transactions`. `setSince`: was the balance of an account set on that day or later? */
function billsOf(changes: readonly EntryChange[], { accounts, transactions, fx }: Pick<Known, "accounts" | "fx"> & { transactions: readonly Transaction[] }, entries: readonly Transaction[], today: string, setSince: (a: Account, day: string) => boolean, unarchived?: ID): { card: Account; bills: ReturnType<typeof paymentsChanged> }[] {
  const on = new Set([unarchived, ...changes.flatMap(({ was, now }) => [was?.accountId, now?.accountId])]);
  const cards = accounts.filter((a) => on.has(a.id) && (a.autopay !== undefined || !isAssetAccount(a)));
  if (cards.length === 0) return [];
  // Of one whose auto-pay is off by now too: the payments it made follow the bills still.
  const payers = new Map(cards.map((a) => [a.id, new Set(a.autopay && [a.autopay.fromAccountId])]));
  /** The first day on which something can move. A bill comes after what is in it, unless a person gave it an earlier day. */
  let from = unarchived ? "" : changes.map(dayOf).sort()[0]!;
  for (const t of entries) {
    if (!isAutopayTransaction(t) || !payers.has(t.transferToAccountId ?? "")) continue;
    payers.get(t.transferToAccountId!)!.add(t.accountId);
    if (t.date < from && (parseAutopayId(t.id)?.close ?? "") >= from) from = t.date;
  }
  return cards.flatMap((card) => {
    const pay = accounts.filter((a) => payers.get(card.id)!.has(a.id));
    if (pay.length === 0 || ![card, ...pay].some((a) => setSince(a, from))) return [];
    const book = transactions.filter((t) => t.accountId === card.id || t.transferToAccountId === card.id);
    const gone = new Set(changes.map(({ was }) => was?.id));
    const then = [...book.filter((t) => !gone.has(t.id)), ...changes.flatMap(({ now }) => now ?? [])];
    return [{ card, bills: paymentsChanged({ card, entries: book }, { card: card.id === unarchived ? { ...card, archived: undefined } : card, entries: then }, pay, today, fx) }];
  });
}

/** The balances that were set for a later day than something that `changes` moves: by the opening balance (one of 0 says
 *  nothing) or the last correction, whichever is later. An opening balance has none of the entries from before it, so
 *  only a payment that is new on the account counts there. A correction was made for the entries as they were, so what
 *  counts is by how much they change: nothing for another category or person. A payment on a card with auto-pay moves
 *  the account that pays its bills as well, by what the bills change (`paymentsChanged`).
 *  `corrected`: see `correctedOn`. `unarchived`: an account that is brought back with it. */
export function balancesSet(changes: readonly EntryChange[], known: Known, entries: readonly Transaction[], today: string, corrected?: ReadonlyMap<ID, string>, unarchived?: ID): SetBalance[] {
  if (changes.length === 0 && !unarchived) return [];
  const { accounts, holdingEvents = [], fx } = known;
  const corrections = corrected ?? correctedOn(entries, accounts, holdingEvents);
  const setOn = (a: Account): { day: string; corrected: boolean } => {
    const opened = (a.openingBalance ?? 0) !== 0 && a.openingBalanceDate && isValidIsoDate(a.openingBalanceDate) ? a.openingBalanceDate : "";
    const last = corrections.get(a.id) ?? "";
    return last !== "" && last >= opened ? { day: last, corrected: true } : { day: opened, corrected: false };
  };
  const cards = billsOf(changes, { ...known, transactions: known.transactions ?? entries }, entries, today, (a, from) => setOn(a).day !== "" && setOn(a).day >= from, unarchived);
  const movedBy = ({ was, now }: EntryChange, a: Account): number => roundCents((now ? accountTxnDelta(now, a, fx) : 0) - (was ? accountTxnDelta(was, a, fx) : 0));
  const name = known.people ? accountNameIn(known as PortfolioState) : (a: Account): string => a.name;
  return accounts.flatMap((a) => {
    const { day, corrected: byCorrection } = setOn(a);
    if (day === "") return [];
    const has = (date: string): boolean => (byCorrection ? date <= day : date < day);
    const isNew = ({ was }: EntryChange, on: Account): boolean => !was || accountTxnDelta(was, on, fx) === 0;
    const own = changes.flatMap((c) => {
      const [due, by] = [dayOf(c), movedBy(c, a)];
      return by !== 0 && has(due) && (byCorrection || isNew(c, a)) ? [{ due, by, change: c.was !== undefined }] : [];
    });
    const billed = cards.map(({ card, bills }) => ({
      card,
      bills: bills.flatMap((b) => {
        const [date, by] = [dayOf(b), movedBy(b, a)];
        const counts = byCorrection || (card !== a && changes.some((c) => dayOf(c) <= b.close && movedBy(c, card) !== 0 && isNew(c, card)));
        return by !== 0 && has(date) && counts ? [{ date, by, close: b.close }] : [];
      }),
    }));
    const off = Math.abs(roundCents([...own, ...billed.flatMap((b) => b.bills)].reduce((sum, m) => sum + m.by, 0)));
    if (off === 0) return [];
    const pays = billed.filter((b) => b.card !== a && b.bills.length > 0);
    const closes = pays.map((b) => ({ card: b.card, close: b.bills.map((m) => m.close).sort().pop()! }));
    const behind = closes.flatMap(({ card, close }) => changes.filter((c) => dayOf(c) <= close && movedBy(c, card) !== 0).map(dayOf));
    return [
      {
        account: name(a),
        day,
        corrected: byCorrection,
        dues: [...new Set([...own.map((m) => m.due), ...behind])].sort(),
        adds: own.filter((m) => !m.change).map((m) => m.due).sort(),
        changes: own.filter((m) => m.change).map((m) => m.due).sort(),
        bills: pays.map(({ card, bills }) => ({ card: name(card), days: bills.map((m) => m.date).sort(), more: bills.every((m) => m.by < 0) ? true : bills.every((m) => m.by > 0) ? false : undefined })),
        paid: billed.some((b) => b.card === a && b.bills.length > 0),
        until: [...(own.length > 0 ? [byCorrection ? day : addDaysIso(day, -1)] : []), ...closes.map((c) => c.close)].sort().pop()!,
        off,
        about: a.interest !== undefined,
        currency: a.currency,
      },
    ];
  });
}

/** What saving does to the entries by itself. */
function entryChanges({ toAdd, toAlign }: RecurringPlan, entries: readonly Transaction[]): EntryChange[] {
  const ids = new Set(toAlign.map((t) => t.id));
  const were = new Map((ids.size > 0 ? entries.filter((t) => ids.has(t.id)) : []).map((t) => [t.id, t]));
  return [...toAdd.map((now) => ({ now })), ...toAlign.map((now) => ({ was: were.get(now.id), now }))];
}

/** What saving `rule` does by `today`. `entries`: see `entriesFor`. `was`: the rule as it is stored, when it has payments. */
export function effectOf(rule: RecurringRule, known: Known, entries: readonly Transaction[], today: string, was?: RecurringRule): RuleEffect {
  // The other rules too: an entry that is one of their payments isn't one of this rule.
  const planOn = (day: string): RecurringPlan => planRecurring([...known.recurring.filter((r) => r.id !== rule.id), rule], known.accounts, entries, day, { ...known, only: rule.id });
  const plan = planOn(today);
  const theirs = new Set([...known.recurring, rule].flatMap((r) => Object.values(r.settled ?? {})));
  const thereIn = ({ asks, toAdd }: RecurringPlan): RuleEffect["there"] =>
    [...asks.map((a) => ({ due: a.due, amount: a.payment.amount, entry: a.alike, asked: true })), ...alikeOf(toAdd, entries, rule, theirs)]
      .map((t) => {
        const auto = autopayOf(t.entry, known.accounts);
        return auto?.on ? { ...t, card: auto.card } : t;
      })
      .sort((x, y) => (x.due < y.due ? -1 : 1));
  let there = thereIn(plan);
  // Of a new one also the next one that is due, as the app will do it on that day, and on as long as they are there:
  // one that is paid ahead would else come up only once the person has picked a later start.
  for (let due = was ? undefined : nextDue(rule, today); due !== undefined; due = there[there.length - 1]?.due === due ? nextDue(rule, due) : undefined) there = thereIn(planOn(due));
  const before = balancesSet(entryChanges(plan, entries), known, entries, today);
  /** The day after which it can start. */
  const last = [...there.map((t) => t.due), ...before.map((b) => b.until)].sort().pop();
  const next = was || last === undefined ? undefined : nextDue(rule, last);
  // From a day of a shorter month on, the later ones would be on that day too.
  const far = next === undefined ? "" : addMonthsIso(next, 24);
  const moves = next !== undefined && dueDates({ ...rule, start: next }, far).join() !== dueDates(rule, far).filter((d) => d >= next).join();

  const auto = !was && there.some((t) => t.card !== undefined);
  const changes = plan.toAdd.length === 0 ? before.flatMap((b) => b.dues) : []; // what it adds has the old terms before that day
  const startWith = was ? startChoices(was, entries, today).sort().find((due) => changes.length > 0 && changes.every((d) => d < due)) : moves || auto ? undefined : next;
  const found = new Set([...there.map((t) => t.due), ...before.flatMap((b) => b.dues)]);
  const now = plan.toAdd.map((t) => t.date);

  // Not where it names its own entry: that was said when an entry beside it was another one.
  const linked = new Map(Object.entries(was?.settled ?? {}).filter(([due, by]) => by !== recurringTxnId(rule.id, due)).map(([due, by]) => [by, due]));
  const own = was
    ? entries.flatMap((t) => {
        const of = parseRecurringId(t.id);
        const due = of?.ruleId === rule.id && !isUntouched(t) ? of.due : linked.get(t.id);
        return due === undefined ? [] : [due];
      })
    : [];
  const differs = (due: string): boolean => {
    const [a, b] = [paymentOn(was!, due), paymentOn(rule, due)] as unknown as [Record<string, unknown>, Record<string, unknown>];
    return [...FOLLOWS_RULE].some((f) => JSON.stringify(a[f] ?? "") !== JSON.stringify(b[f] ?? ""));
  };
  return {
    adds: plan.toAdd,
    there,
    auto,
    before,
    startWith,
    skips: was || startWith === undefined ? [] : now.filter((d) => d < startWith && !found.has(d)),
    rest: was || startWith === undefined ? [] : now.filter((d) => d >= startWith),
    change: plan.toAlign.map((t) => parseRecurringId(t.id)!.due).sort(),
    stay: own.filter(differs).sort(),
    over: plan.strays.filter((s) => s.why === "stopped").map((s) => s.due).sort(),
  };
}

const EVERY: Record<RecurringEvery, string> = { week: "week", month: "month", quarter: "3 months", year: "year" };
/** "every 3 months" */
export const everyText = (every: RecurringEvery): string => `every ${EVERY[every]}`;

/** "Nov 5, 2026, Dec 5, 2026 and Jan 5, 2027". Of more than six the first three, "and 49 more until Jan 5, 2027". */
export const dateList = (dates: readonly string[]): string =>
  dates.length > 6 ? `${dates.slice(0, 3).map(formatDate).join(", ")} and ${moreUntil(dates.slice(3))}` : listed(dates.map(formatDate));
const moreUntil = (dates: readonly string[]): string => `${dates.length} more until ${formatDate(dates[dates.length - 1]!)}`;
const listed = (words: readonly string[]): string => (words.length < 2 ? words.join() : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]!}`);

/** What to know about payments that may count already. `then`: what becomes of them if it is saved like this. */
interface ThereNote {
  title: string;
  items: string[];
  then: string;
}

/** What becomes of a correction that made up for what saving adds or changes. Several can have done so, each for a part. */
const OUT_AGAIN = "If you save it anyway, then delete each correction that was only for this: under Entries, with All types and All years.";

/** By how much an account's balance is off. */
export const offText = ({ off, about, currency }: Pick<SetBalance, "off" | "about" | "currency">): string => `${about ? "about " : ""}${formatMoneyExact(off, currency)}`;

/** What saving does to one balance that was set. */
function setNote(b: SetBalance): ThereNote {
  const { account, day, corrected, adds, changes, bills } = b;
  const takes = (more: boolean | undefined): string => `takes ${more === undefined ? "other amounts" : more ? "more" : "less"}`;
  const parts = [
    ...(adds.length > 0 ? [`Added: ${dateList(adds)}`] : []),
    ...(changes.length > 0 ? [`Changed: ${dateList(changes)}`] : []),
    ...bills.map(({ card, days, more }) => `${card}'s auto-pay ${takes(more)}: ${dateList(days)}`),
  ];
  const wrong = `If the balance is right as it is, it is wrong by ${offText(b)} after saving`;
  const opening = `opening balance of ${formatDate(day)}`;
  const when = `${formatDate(day)}, when ${account}'s balance was corrected:`;
  const one = adds.length + changes.length === 1;
  const there = `${one ? "It is" : "They are"} probably in that balance already`;
  const rest = b.paid ? ", as auto-pay pays the rest" : "";
  if (parts.length > 1) {
    return { title: corrected ? `${account}'s balance was corrected on ${formatDate(day)}, and this moves it up to that day:` : `This is from before ${account}'s ${opening}:`, items: parts, then: `${wrong}${rest}.` };
  }
  const [bill] = bills;
  if (bill) {
    const payments = plural(bill.days.length, "payment");
    return { title: `${bill.card}'s auto-pay then ${takes(bill.more)} from ${account}, also in ${payments} ${corrected ? `by ${when}` : `from before its ${opening}:`}`, items: [dateList(bill.days)], then: `${wrong}.` };
  }
  const payments = plural(adds.length + changes.length, "payment");
  const [is, were, it] = one ? ["is", "was", "it"] : ["are", "were", "them"];
  const items = [dateList([...adds, ...changes])];
  if (!corrected) return { title: changes.length > 0 ? `This moves ${payments} to ${account} from before its ${opening}:` : `${payments} ${is} from before ${account}'s ${opening}:`, items, then: `${there}, and would count twice.` };
  return {
    title: changes.length > 0 ? `This changes ${payments} that ${were} due by ${when}` : `${payments} ${were} due by ${when}`,
    items,
    then: changes.length > 0 ? `${wrong}${rest}.` : `${there}, so adding ${it} makes it wrong by ${offText(b)}${rest}.`,
  };
}

/** `RuleEffect.there` and `before` in words: first those that nothing asks about later. `most`: more than these are
 *  only counted. */
export function thereNotes({ there, before }: Pick<RuleEffect, "there" | "before">, most = Infinity): ThereNote[] {
  const note = (list: RuleEffect["there"], more: boolean): ThereNote[] => {
    if (list.length === 0) return [];
    const one = list.length === 1;
    const money = (amount: number): string => formatMoneyExact(amount, list[0]!.entry.currency);
    const other = (amount: number, is: number): string => (roundCents(amount) === roundCents(is) ? "" : `, ${money(is)} instead of ${money(amount)}`);
    const items = list.slice(0, most).map(({ due, amount, entry: e }) => `For ${formatDate(due)}: ${e.note ? `"${e.note}"` : "an entry"} of ${formatDate(e.date)}${other(amount, e.amount)}`);
    if (list.length > most) items.push(`and ${moreUntil(list.slice(most).map((t) => t.due))}`);
    const then =
      list[0]!.asked ? (one ? "The app asks you whether it is the same one before it adds it." : "The app asks you about each of them before it adds it.")
      : one ? "If it is the same payment, it would count twice."
      : "Each one that is the same payment would count twice.";
    return [{ title: `${one ? "This payment" : `These ${list.length} payments`} may be ${more ? "there too" : "in your entries already"}:`, items, then }];
  };
  const lastCorrected = before.filter((b) => b.corrected).pop();
  const set = before.map((b) => ({ ...setNote(b), ...(b === lastCorrected ? { then: `${setNote(b).then} ${OUT_AGAIN}` } : {}) }));
  const auto = [...new Set(there.flatMap((t) => t.card ?? []))].map((card) => {
    const list = there.filter((t) => t.card === card);
    const items = list.slice(0, most).map(({ due, entry: e }) => `For ${formatDate(due)}: ${formatMoneyExact(e.amount, e.currency)} on ${formatDate(e.date)}`);
    if (list.length > most) items.push(`and ${moreUntil(list.slice(most).map((t) => t.due))}`);
    return {
      title: `It looks as if ${card}'s auto-pay records ${list.length === 1 ? "this payment" : `these ${list.length} payments`} already:`,
      items,
      then: "It goes on with the next bills by itself, so you don't need a recurring one for them.",
    };
  });
  const rest = there.filter((t) => t.card === undefined);
  const unasked = rest.filter((t) => !t.asked);
  return [...auto, ...note(unasked, false), ...set, ...note(rest.filter((t) => t.asked), auto.length + unasked.length > 0)];
}

/** How many payments would saving add or change that may count already, with nothing that asks about them later? */
const countedTwice = ({ there, before }: Pick<RuleEffect, "there" | "before">): number => new Set([...there.filter((t) => !t.asked).map((t) => t.due), ...before.flatMap((b) => b.dues)]).size;

/** With any of those, and for a bill that auto-pay records, Save asks first. */
export const isAskedFirst = (e: RuleEffect): boolean => e.auto || countedTwice(e) > 0;

/** The title of that question. */
export function askTitle({ there, before }: Pick<RuleEffect, "there" | "before">): string {
  if (there.length === 0 && before.every((b) => b.adds.length === 0 && (b.corrected || b.changes.length === 0))) return "Is the balance right already?";
  const one = new Set([...there.map((t) => t.due), ...before.flatMap((b) => b.dues)]).size === 1;
  return `${one ? "Is it" : "Are they"} ${there.length > 0 ? "there" : "in the balance"} already?`;
}

/** What starting with `startWith` does, or what is left to do where there is no such day. */
export function startNote(e: Pick<RuleEffect, "startWith" | "skips" | "rest" | "there" | "before" | "auto" | "change">): string {
  const { startWith, skips, rest } = e;
  if (e.auto) return "If you save it anyway, both go on, and each bill can count twice.";
  if (startWith === undefined) {
    const n = countedTwice({ there: e.there, before: e.before.map((b) => ({ ...b, dues: b.adds })) });
    return n === 0 ? "" : `If ${n === 1 ? "it" : "one of them"} counts twice after saving, delete the one that is too many. It doesn't come back.`;
  }
  if (e.change.length > 0) return `If you start with the payment of ${formatDate(startWith)}, the ones before it stay as they are.`;
  const one = skips.length === 1;
  const left = skips.length === 0 ? "" : `, so ${one ? "the payment" : "the payments"} of ${dateList(skips)} ${one ? "isn't" : "aren't"} either. Add ${one ? "it" : "them"} by hand if ${one ? "it is" : "they are"} missing`;
  const added = rest.length === 0 ? "" : ` The ${rest.length === 1 ? "payment" : "payments"} of ${dateList(rest)} ${rest.length === 1 ? "is" : "are"} added at once.`;
  return `If you start with ${formatDate(startWith)}, nothing is added before that day${left}.${added}`;
}

/** For a rule made from an entry of the day `date`, when `start` isn't on the same day of the month as that month is
 *  shorter: what that means for the later payments. */
export function dayNote(date: string, start: string, every: RecurringEvery): string | undefined {
  const [of, to] = [Number(date.slice(8)), Number(start.slice(8))];
  if (every === "week" || !(to < of)) return undefined;
  const says = `Your entry is from the ${ordinal(of)}. Starting on ${formatDate(start)}, each payment is on the ${ordinal(to)}.`;
  if (every === "year") return says;
  const missed: string[] = [];
  let next: string | undefined = start;
  while (next !== undefined && Number(next.slice(8)) < of) {
    missed.push(next);
    next = nextDue({ every, start: date }, next);
  }
  return next === undefined ? says : `${says} For the ${of === 31 ? "last day of every month" : ordinal(of)}, pick ${formatDate(next)} as the first payment and add the ${missed.length === 1 ? "one" : "ones"} before it by hand.`;
}
const ordinal = (day: number): string => `${day}${day === 31 ? "st" : "th"}`; // 28 to 31, or a day before these

/** What a payment does to its account: "HDFC goes down by it". */
function accountMoves(type: RecurringRule["type"], account: Pick<Account, "name" | "type"> | undefined): string {
  if (!account) return "";
  const up = type === "income";
  return isAssetAccount(account) ? `${account.name} goes ${up ? "up" : "down"} by it` : `What you owe on ${account.name} goes ${up ? "down" : "up"} by it`;
}

/** Recorded payments of these due dates are left, after the last one there should be. */
function leftAfter(dues: readonly string[]): string {
  const one = dues.length === 1;
  return `${plural(dues.length, "recorded payment")} ${one ? "is" : "are"} after that: ${dateList(dues)}. ${one ? "It stays" : "They stay"} for now, and the app asks whether to delete ${one ? "it" : "each of them"}.`;
}

/** What saving does, a sentence each. `was`: the rule as it is stored, when it has payments. */
export function whatSavingDoes(rule: RecurringRule, e: RuleEffect, accounts: readonly Account[], today: string, was?: RecurringRule): string[] {
  const next = nextDue(rule, today);
  const every = everyText(rule.every);
  const lines: string[] = [];
  const terms = next ? termsOn(rule, next) : rule.terms[rule.terms.length - 1]!;
  const account = accounts.find((a) => a.id === terms.accountId);
  const money = (amount: number): string => formatMoneyExact(amount, rule.currency);
  const state = recurringState(rule, today);
  /** The last day it is due, when it has an end. */
  const last = rule.end === undefined ? undefined : dueDates({ ...rule, pauses: undefined }, rule.end).pop();

  const adds = (): void => {
    const [first] = e.adds;
    if (!first) return;
    const one = e.adds.every((t) => t.amount === first.amount);
    lines.push(
      e.adds.length === 1
        ? `Adds 1 payment of ${money(first.amount)} now, dated ${formatDate(first.date)}.`
        : `Adds ${e.adds.length} payments now, ${one ? `${money(first.amount)} each: ${dateList(e.adds.map((t) => t.date))}` : listed(e.adds.map((t) => `${money(t.amount)} on ${formatDate(t.date)}`))}.`,
    );
  };

  if (!was) {
    const kind = rule.type === "income" ? "as income" : "as an expense";
    // One that is there, and was paused or stopped before its first payment.
    if (state === "paused") {
      const moves = accountMoves(rule.type, account);
      return ["It is paused, so nothing is added until you resume it.", `Then it adds ${money(terms.amount)} ${kind} ${every}.`, ...(moves ? [`${moves} each time.`] : [])];
    }
    if (rule.end !== undefined && rule.end < rule.start) return ["It is stopped, so nothing is added."];
    const only = next === undefined && e.adds.length === 0 ? undefined : last;
    const once = last !== undefined && last === rule.start;
    if (e.adds.length === 1 && e.adds[0]!.date === today) lines.push(`Adds ${money(terms.amount)} ${kind} now, dated today, and ${next ? `then ${every}, next on ${formatDate(next)}` : "nothing after that"}.`);
    else if (e.adds.length === 0 && next === rule.start) lines.push(`Adds ${money(terms.amount)} ${kind} on ${formatDate(next)}${once ? ", and nothing after that" : ` and then ${every}`}.`);
    else {
      adds();
      lines.push(next ? `${e.adds.length > 0 ? "Then" : "Repeats"} ${every}, next on ${formatDate(next)}.` : "Nothing after that.");
    }
    if (only !== undefined && !once && next !== undefined) lines.push(`The last one is on ${formatDate(only)}.`);
    const moves = accountMoves(rule.type, account);
    if (moves) lines.push(`${moves}${once ? "" : " each time"}.`);
    return lines;
  }

  const inWords = (t: RecurringTerms, fields: readonly TermField[]): string => {
    const to = accounts.find((a) => a.id === t.accountId)?.name ?? "";
    const parts: Record<TermField, string> = {
      amount: `is ${money(t.amount)}`,
      accountId: rule.type === "income" ? `goes to ${to}` : `is paid from ${to}`,
      personId: "is for someone else",
      categoryId: "has another category",
    };
    return listed((Object.keys(parts) as TermField[]).filter((f) => fields.includes(f)).map((f) => parts[f]));
  };
  const from = [...was.terms, ...rule.terms].map((t) => t.from).sort().find((d) => changesOf(termsOn(was, d), termsOn(rule, d)).length > 0);
  const changed = from === undefined ? [] : changesOf(termsOn(was, from), termsOn(rule, from));
  if (from !== undefined) {
    lines.push(`From the payment of ${formatDate(from)} on it ${inWords(termsOn(rule, from), changed)}.${from > rule.start ? " The payments before that stay as they are." : ""}`);
  }
  if (e.change.length > 0) lines.push(`${plural(e.change.length, "recorded payment")} ${e.change.length === 1 ? "changes" : "change"} with it: ${dateList(e.change)}. Balances and reports change too.`);
  if (from !== undefined && e.stay.length > 0) {
    const one = e.stay.length === 1;
    lines.push(`${e.stay.length} ${one ? "stays as it is" : "stay as they are"}, as you typed or changed ${one ? "it" : "them"} yourself or your bank's file has ${one ? "it" : "them"}: ${dateList(e.stay)}.`);
  }
  // The same was set for a later day before, and that stays.
  rule.terms.forEach((t, i) => {
    const later = from !== undefined && t.from > from ? changesOf(rule.terms[i - 1]!, t).filter((f) => changed.includes(f)) : [];
    if (later.length > 0) lines.push(`From ${formatDate(t.from)} on it ${inWords(t, later)}, as set before.`);
  });
  adds();
  if (rule.end !== was.end) lines.push(last === undefined ? (next ? `It goes on ${every} with no last payment, next on ${formatDate(next)}.` : "It has no last payment any more.") : `The last payment is on ${formatDate(last)}.`);
  if (e.over.length > 0) lines.push(leftAfter(e.over));
  if (lines.length === 0) lines.push(`The payments stay as they are${next ? `, next on ${formatDate(next)}` : ""}.`);
  if (state !== "active") lines.push(state === "paused" ? "It is paused, so nothing is added until you resume it." : "It is stopped, so nothing more is added.");
  return lines;
}

/** The first date for a rule made from an entry of the day `date`: the next one that is still to come, counted
 *  from the entry's own day. */
export function startAfter(date: string, every: RecurringEvery, today: string): string {
  return nextDue({ every, start: date }, date > today ? date : today) ?? date;
}

/** The recorded payments after `last`, by their due dates: those that the app then asks about, and those that stay,
 *  as a person typed or changed them, or a file has them. */
function afterLast(rule: RecurringRule, last: string, entries: readonly Transaction[]): { asked: string[]; stay: string[] } {
  /** Also of one typed by hand that is one of its payments. */
  const dueOf = new Map(Object.entries(rule.settled ?? {}).map(([due, id]) => [id, due]));
  const due = (t: Transaction): string => parseRecurringId(t.id)?.due ?? dueOf.get(t.id) ?? "";
  const after = entries.filter((t) => due(t) > last);
  const dues = (list: readonly Transaction[]): string[] => list.map(due).sort();
  return { asked: dues(after.filter(isUntouched)), stay: dues(after.filter((t) => !isUntouched(t))) };
}

/** The last day when `rule` is stopped with `picked`: one that ends before that day stays so (`stoppedAfter`). */
const lastDay = (rule: RecurringRule, picked: string): string => (rule.end !== undefined && rule.end < picked ? rule.end : picked);

/** What stopping `rule` with `last` as its last day does, a sentence each. `entries`: its own (`entriesFor`). */
export function whatStoppingDoes(rule: RecurringRule, picked: string, entries: readonly Transaction[], today: string): string[] {
  const lines: string[] = [];
  const last = lastDay(rule, picked);
  if (last !== picked) lines.push(`It ends on ${formatDate(last)} already. Edit it for a later day.`);
  const more = dueDates({ ...rule, end: last }, last).filter((d) => d > today);
  if (more.length > 0) lines.push(`${plural(more.length, "payment")} ${more.length === 1 ? "is" : "are"} still added until then: ${dateList(more)}.`);
  lines.push(`Nothing is added after ${formatDate(last)}.`);
  const { asked, stay } = afterLast(rule, last, entries);
  if (asked.length > 0) lines.push(leftAfter(asked));
  if (stay.length > 0) {
    const one = stay.length === 1;
    lines.push(`${stay.length}${asked.length > 0 ? " more" : ""} after that ${one ? "stays" : "stay"}, as you typed or changed ${one ? "it" : "them"} yourself or your bank's file has ${one ? "it" : "them"}: ${dateList(stay)}.`);
  }
  if (asked.length + stay.length === 0 && entries.length > 0) lines.push("The recorded payments stay.");
  return lines;
}

// -- once it is done ----------------------------------------------------------------

/** `payments`: its own. "below" in these texts: the questions stand under them (TransactionsTab). */
export function stoppedText(rule: RecurringRule, picked: string, payments: readonly Transaction[], today: string): string {
  const last = lastDay(rule, picked);
  if (last > today) return `${rule.name} stops after ${formatDate(last)}.`;
  const { asked } = afterLast(rule, last, payments);
  const which = asked.length === 1 ? "the payment" : `the ${asked.length} payments`;
  const more = asked.length > 0 ? ` The app asks below whether to delete ${which} after ${formatDate(last)}.` : payments.length > 0 ? " Its payments stay." : "";
  return `${rule.name} is stopped.${more}`;
}

/** "the payment of Dec 1, 2026 is added" or "12 payments are added, from Jan 1 to Dec 1, 2026". "" for none. `now`: with
 *  that word. */
function addedText(dues: readonly string[], now = false): string {
  const [first, last] = [dues[0], dues[dues.length - 1]];
  if (first === undefined || last === undefined) return "";
  const word = now ? " now" : "";
  if (dues.length === 1) return `the payment of ${formatDate(first)} is added${word}`;
  const since = first.slice(0, 4) === last.slice(0, 4) ? formatDate(first).replace(/,? \d{4}$/, "") : formatDate(first);
  return `${dues.length} payments are added${word}, from ${since} to ${formatDate(last)}`;
}
const sentence = (words: string): string => (words === "" ? "" : `${words.charAt(0).toUpperCase()}${words.slice(1)}.`);

/** `rule`: as it was before it went on. `again`: it was stopped, not paused. */
export function resumedText(rule: RecurringRule, known: Known, entries: readonly Transaction[], today: string, again: boolean): string {
  const now = goingOn(rule, today);
  const plan = planRecurring([...known.recurring.filter((r) => r.id !== rule.id), now], known.accounts, entries, today, { ...known, only: rule.id });
  const added = plan.toAdd.map((t) => t.date);
  const asks = plan.asks.some((a) => a.due === today);
  const next = nextDue(now, today);
  const lines = [
    `${rule.name} ${again ? "is active again" : "goes on"}.`,
    added.join() === today ? `The payment of today, ${formatDate(today)}, is added.` : sentence(addedText(added)),
    asks ? "A payment is due today, and the app asks below whether it is there already." : "",
    next === undefined ? "" : `The next ${added.length > 0 || asks ? "one" : "payment"} is on ${formatDate(next)}.`,
  ];
  return lines.filter(Boolean).join(" ");
}

/** What to know before `rule` goes on on a day when one is due: a balance that was corrected that day may have it. */
export function resumeNote(rule: RecurringRule, known: Known, entries: readonly Transaction[], today: string): string {
  const now = goingOn(rule, today);
  if (!dueDates(now, today).includes(today)) return "";
  const plan = planRecurring([...known.recurring.filter((r) => r.id !== rule.id), now], known.accounts, entries, today, { ...known, only: rule.id });
  const set = balancesSet(entryChanges(plan, entries), known, entries, today).find((b) => b.corrected && b.dues.includes(today));
  return set ? `The payment of today is added then. ${set.account}'s balance was corrected on ${formatDate(set.day)}: if it has that payment already, wait until ${formatDate(addDaysIso(set.day, 1))}.` : "";
}

/** `hidden`: the owner or the account picked over the list of recurring ones leaves it out. `madeOf`: it was made from
 *  an entry, so that list isn't on the screen. */
export function savedText(rule: RecurringRule, e: RuleEffect, today: string, { hidden, madeOf = false }: { hidden: boolean; madeOf?: boolean }): string {
  const asked = e.there.filter((t) => t.asked && t.due <= today).map((t) => t.due);
  const added = e.adds.map((t) => t.date);
  const lines = [
    madeOf ? `${rule.name} is added ${everyText(rule.every)} from ${formatDate(rule.start)} on. ${sentence(addedText(added, true))}`.trim() : `${rule.name} is saved${added.length > 0 ? `, and ${addedText(added)}` : ""}.`,
    asked.length === 0 ? "" : asked.length === 1 ? `The app asks below whether the payment of ${formatDate(asked[0]!)} is there already.` : `The app asks below whether ${asked.length} payments are there already.`,
    e.over.length === 0 ? "" : `The app asks below whether to delete the ${e.over.length === 1 ? "payment" : `${e.over.length} payments`} after its last day.`,
    !madeOf ? (hidden ? "It isn't in the list below: the owner or the account picked there leaves it out." : "")
    : hidden ? "You find it under Recurring, once you pick all owners and all accounts there."
    : "You find it under Recurring.",
  ];
  return lines.filter(Boolean).join(" ");
}

/** On the form of a payment: what deleting it does. */
export function deletingText(rule: RecurringRule, entry: Transaction, today: string): string {
  const due = parseRecurringId(entry.id)?.due;
  if (due !== undefined && !wasDue(due, today, today) && dueDates(rule, due).includes(due)) return "Its day is still to come: when you delete it, the app adds it again on that day.";
  const state = recurringState(rule, today);
  const later = state === "active" ? "The later ones are still added." : state === "paused" ? `${rule.name} is paused, so nothing more is added until you resume it.` : `${rule.name} is stopped, so nothing more is added.`;
  return `When you delete it, it doesn't come back. ${later}`;
}
