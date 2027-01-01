// Recurring expenses and income: a subscription, rent, a salary. A rule (`RecurringRule`) says what
// falls due when, and the app adds an ordinary entry for each due date once that day has come. There
// is no server, so nothing happens while the app is closed: the next opening adds what fell due since,
// each with its own due date and not the day of the opening.
//
// The entry's id is made from the rule and the due date, so two devices that add the same payment have
// one entry after a merge. The rest follows from the stored rules and entries alone, so every device
// comes to the same:
//  - An entry that nobody has touched follows the rule (`toAlign`): when a new price arrives from another
//    device, or is set from an earlier date, the payments it goes for change with it. One that a person
//    edited, or that a file has too, was really paid like that and stays.
//  - Nothing is deleted here. An untouched entry that isn't due any more, as the rule was stopped on another
//    device, is a question (`strays`).
//  - An entry that looks like the same payment, typed by hand or from a file, is a question too, or the money
//    would count twice: before one is added (`asks`), and when both are there, as from two devices (`strays`).
//  - What a person deleted stays deleted (`RecurringRule.settled`).
//  - A payment that a person left to a card's auto-pay (the review of an import asks) is auto-pay's for as
//    long as auto-pay records it, or will. When it no longer does, as the statement owes nothing any more, the
//    rule's own is due again: one payment, never none.

import { roundCents, type FxTable } from "../../../lib/money/currency";
import { deletedByHand, IMPORTED_ROW, type Deletion } from "../../../lib/sync/deletions";
import { updatedAt, editTime, writtenByApp } from "../../../lib/sync/merge";
import { addDaysIso, addMonthsIso, daysBetweenIso } from "../../../lib/util/date";
import { isWholeRule } from "../model/rule-shape";
import { Collections, RECURRING_PREFIX } from "../model/schema";
import { SHARED, type Account, type Category, type ID, type Person, type RecurringEvery, type RecurringRule, type RecurringTerms, type Transaction } from "../model/types";
import { desiredAutopayTransfers, isAutopayTransaction, parseAutopayId } from "./autopay";
import { TWIN_DAYS } from "./balance-checks";
import { isValidIsoDate } from "./holdings";
import { hasName, named } from "./names";

export { RECURRING_PREFIX };

/** PERSISTED, as RECURRING_PREFIX. */
export const recurringTxnId = (ruleId: ID, due: string): ID => `${ruleId}:${due}`;

/** The rule and the due date that an entry's id names, or undefined for any other entry. */
export function parseRecurringId(id: ID): { ruleId: ID; due: string } | undefined {
  if (typeof id !== "string" || !id.startsWith(RECURRING_PREFIX)) return undefined;
  const cut = id.lastIndexOf(":");
  const due = id.slice(cut + 1);
  return cut >= RECURRING_PREFIX.length && isValidIsoDate(due) ? { ruleId: id.slice(0, cut), due } : undefined;
}

/** Was this entry added for a rule? */
export const isRecurringTransaction = (t: Pick<Transaction, "id">): boolean => parseRecurringId(t.id) !== undefined;

/** Has nobody changed this entry since the app added it, and no file named it as really paid? */
export const isUntouched = (t: Transaction): boolean => isRecurringTransaction(t) && updatedAt(t) !== undefined && editTime(t) === undefined && !t.importedAs?.length;

/** Has the rule any payment on record? Then how often, its first date, its currency and whether it is an
 *  expense stay as they are, and it can be stopped, not deleted. An entry that is only said to be one of
 *  its payments doesn't count: that one is the person's own. */
export const hasPayments = (r: Pick<RecurringRule, "id">, transactions: readonly Transaction[]): boolean => transactions.some((t) => t.id.startsWith(`${r.id}:`) && parseRecurringId(t.id)?.ruleId === r.id);

const MONTHS: Record<Exclude<RecurringEvery, "week">, number> = { month: 1, quarter: 3, year: 12 };

/** The `n`th due date, 0 for the first, counted from the start: the 31st stays the last day of a shorter month. */
const dueDate = (r: Pick<RecurringRule, "every" | "start">, n: number): string => (r.every === "week" ? addDaysIso(r.start, 7 * n) : addMonthsIso(r.start, MONTHS[r.every] * n));

/** More due dates than this are a damaged rule, never a real one (a hundred years of weeks). */
const MOST = 5_300;

const canFallDue = (r: Pick<RecurringRule, "every" | "start">): boolean => isValidIsoDate(r.start) && (r.every === "week" || r.every in MONTHS);

const inPause = (r: Pick<RecurringRule, "pauses">, day: string): boolean => (r.pauses ?? []).some((p) => day >= p.from && (p.to === undefined || day <= p.to));

type Dated = Pick<RecurringRule, "every" | "start" | "end" | "pauses">;

/** The days on which `r` falls due, up to and with `upTo`: none in a pause, none after it was stopped. */
export function dueDates(r: Dated, upTo: string): string[] {
  const out: string[] = [];
  if (!canFallDue(r)) return out;
  const last = r.end !== undefined && r.end < upTo ? r.end : upTo;
  for (let n = 0; n < MOST; n++) {
    const day = dueDate(r, n);
    if (day > last) break;
    if (!inPause(r, day)) out.push(day);
  }
  return out;
}

/** Does `r` fall due on `day`? */
const isDueOn = (r: Dated, day: string): boolean => dueDates(r, day).includes(day);

/** The first day after `after` on which `r` falls due, or undefined when it is paused or stopped by then. */
export function nextDue(r: Dated, after: string): string | undefined {
  if (!canFallDue(r)) return undefined;
  // Every day from an open pause on is in it.
  const open = (r.pauses ?? []).reduce<string | undefined>((m, p) => (p.to === undefined && (m === undefined || p.from < m) ? p.from : m), undefined);
  for (let n = 0; n < MOST; n++) {
    const day = dueDate(r, n);
    if ((r.end !== undefined && day > r.end) || (open !== undefined && day >= open)) return undefined;
    if (day > after && !inPause(r, day)) return day;
  }
  return undefined;
}

/** What the payment of `due` is: the last terms that count by then, the first ones for any day before. */
export function termsOn(r: Pick<RecurringRule, "terms">, due: string): RecurringTerms {
  let found = r.terms[0]!;
  for (const t of r.terms) if (t.from <= due) found = t;
  return found;
}

export type RecurringState = "active" | "paused" | "stopped";

/** Stopped when nothing can fall due any more after `today`. A rule that ends later is still active, or
 *  paused, and so is one that starts later. */
export function recurringState(r: Dated, today: string): RecurringState {
  if (r.end !== undefined && nextDue({ ...r, pauses: undefined }, today) === undefined) return "stopped";
  return (r.pauses ?? []).some((p) => p.to === undefined) ? "paused" : "active";
}

/** `amount` per month: a yearly bill is a twelfth, a week's 52 of them a twelfth. Not rounded. */
export function perMonth(amount: number, every: RecurringEvery): number {
  return every === "week" ? (amount * 52) / 12 : amount / MONTHS[every];
}

// -- pausing and stopping ------------------------------------------------------

/** In order, without the empty ones, and those that meet as one. */
export function tidyPauses(pauses: NonNullable<RecurringRule["pauses"]>): RecurringRule["pauses"] {
  const out: { from: string; to?: string }[] = [];
  for (const p of pauses.filter((x) => x.to === undefined || x.to >= x.from).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    const last = out[out.length - 1];
    if (last && (last.to === undefined || p.from <= addDaysIso(last.to, 1))) {
      if (last.to !== undefined && (p.to === undefined || p.to > last.to)) out[out.length - 1] = { from: last.from, ...(p.to === undefined ? {} : { to: p.to }) };
    } else out.push({ ...p });
  }
  return out.length > 0 ? out : undefined;
}

const withPauses = (r: RecurringRule, pauses: NonNullable<RecurringRule["pauses"]>): RecurringRule => {
  const out: RecurringRule = { ...r, pauses: tidyPauses(pauses) };
  if (!out.pauses) delete out.pauses;
  return out;
};

/** `r` paused: `from` is the first day without a payment. */
export const pausedFrom = (r: RecurringRule, from: string): RecurringRule => withPauses(r, [...(r.pauses ?? []), { from }]);

/** `r` going on from `today`, after a pause or after it was stopped. Nothing falls due for the time between. */
export function goingOn(r: RecurringRule, today: string): RecurringRule {
  const until = addDaysIso(today, -1);
  const pauses = (r.pauses ?? []).map((p) => (p.to === undefined ? { from: p.from, to: until } : p));
  if (recurringState(r, today) !== "stopped") return withPauses(r, pauses);
  const { end, ...rest } = r;
  return withPauses(rest, [...pauses, { from: addDaysIso(end!, 1), to: until }]);
}

/** `r` with `last` as the last day on which a payment can be due. One that ends before stays so. */
export const stoppedAfter = (r: RecurringRule, last: string): RecurringRule => (r.end !== undefined && r.end <= last ? r : { ...r, end: last });

const same = (a: unknown, b: unknown): boolean => (Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a ?? []) === JSON.stringify(b ?? []) : (a ?? undefined) === (b ?? undefined));

// -- what the app does by itself ------------------------------------------------

/** An entry that may be the payment `r` is due for on `due`: the person says whether it is. */
export interface RecurringAsk {
  rule: RecurringRule;
  due: string;
  /** What the app would add. */
  payment: Transaction;
  /** The nearest entry that looks like it. */
  alike: Transaction;
}

/** An entry of a rule that the person has to say something about: one that nobody touched and that isn't due by the
 *  rule as it is now, or one that is there twice. */
export interface RecurringStray {
  rule: RecurringRule;
  due: string;
  entry: Transaction;
  /** `early`: dated after tomorrow, as a device with a wrong date added it. `deleted`: the person deleted that
   *  payment on another device. `same`: `other` is this payment, so it is there twice. The person said so on
   *  another device, or left it to a card's auto-pay, which records it again (`isAutopayTransaction`). `alike`:
   *  `other` may be this payment, and both are there. `off`: the rule has no payment that day. */
  why: "stopped" | "paused" | "deleted" | "early" | "same" | "alike" | "off";
  /** For `same` and `alike`: the entry beside it. */
  other?: Transaction;
}

/** Payments that can't be added until the person changes the rule or brings back the account. */
export interface RecurringBlocked {
  rule: RecurringRule;
  accountId: ID;
  /** The account is gone, archived, or in another currency by now, or a person named by the rule is gone. */
  why: "gone" | "archived" | "currency" | "person";
  /** The due dates that wait, the oldest first. */
  dues: string[];
}

export interface RecurringPlan {
  /** Due and not there yet, as the app adds them, without the time of the write (`updatedAt` is ""). */
  toAdd: Transaction[];
  /** Untouched entries as the rule says they are now. */
  toAlign: Transaction[];
  asks: RecurringAsk[];
  strays: RecurringStray[];
  blocked: RecurringBlocked[];
  /** Payments that were deleted in an older version of the app, which can't note it in the rule (`settled`). */
  toSettle: { ruleId: ID; due: string }[];
}

/** The entry for `due`. */
export function paymentOn(r: RecurringRule, due: string): Transaction {
  const t = termsOn(r, due);
  return {
    id: recurringTxnId(r.id, due),
    date: due,
    type: r.type,
    accountId: t.accountId,
    personId: t.personId,
    ...(t.sharedWith?.length ? { sharedWith: [...t.sharedWith] } : {}),
    amount: t.amount,
    currency: r.currency,
    ...(t.categoryId ? { categoryId: t.categoryId } : {}),
    note: r.name,
    updatedAt: "",
  };
}

/** The fields of an untouched entry that follow the rule. */
export const FOLLOWS_RULE: ReadonlySet<string> = new Set(["type", "accountId", "personId", "sharedWith", "amount", "currency", "categoryId"]);

/** `entry` with those fields as `from` has them. */
export function following(entry: Transaction, from: Transaction): Transaction {
  const out: Record<string, unknown> = { ...entry };
  for (const f of FOLLOWS_RULE) {
    const v = from[f as keyof Transaction];
    if (v === undefined) delete out[f];
    else out[f] = v;
  }
  return out as unknown as Transaction;
}

/** Is a payment due on `due` still to come? Not on the day before: another device can be there already, as
 *  the day begins earlier in the east. */
const isEarly = (due: string, today: string): boolean => due > addDaysIso(today, 1);

/** Did a deletion at `at` (ISO) go for a payment that was due? One deleted before that was dated ahead by a
 *  device with a wrong date, and is still to come. A time ahead of `today` doesn't tell. */
export const wasDue = (due: string, at: string, today: string): boolean => !isEarly(due, at.slice(0, 10)) && !isEarly(at.slice(0, 10), today);

/** What is known of the entries that can be a payment: those there are, and those that a person deleted. */
interface Known {
  isThere: (id: ID) => boolean;
  isDeleted: (id: ID) => boolean;
  /** One that isn't there, and that auto-pay will record by itself. */
  isComing?: (id: ID) => boolean;
}
const ALL_THERE: Known = { isThere: () => true, isDeleted: () => false };

/**
 * What became of the payment of `due`. The plan, a merge and a restore all go by this.
 * "deleted": a person deleted it, so nothing is added for it. `settled` says so, or, as an older version doesn't
 * tell the rule, the list of deletions.
 * "other": the entry that `settled` names is the payment.
 * "itself": the rule's own entry is, and a person said that no other one is.
 * "open": nobody said anything, or what was said counts no more, as that entry went without a person deleting it: with
 * an import that was undone, or a restore. The rule's own entry is there, or is due, and one like it is asked about.
 */
export function becameOf(rule: Said, due: string, { isThere, isDeleted, isComing }: Known): "deleted" | "other" | "itself" | "open" {
  const own = recurringTxnId(rule.id, due);
  const by = rule.settled?.[due];
  if (by === "") return "deleted";
  if (by !== undefined && by !== own && isThere(by)) return "other";
  if (isThere(own)) return by === own ? "itself" : "open";
  if (by !== undefined && isComing?.(by)) return "other";
  return isDeleted(own) || (by !== undefined && isDeleted(by)) ? "deleted" : by === own ? "itself" : "open";
}

/**
 * What a deletion means for a copy of a rule's payment that nobody touched, on a device that didn't know of it.
 * "deleted", also when the app added it there later. Or "again", when it isn't what was deleted: a device with a
 * wrong date had added it too early, that one was deleted, and now it is due; or it had gone for another entry, which
 * isn't there any more. `at`: when a person deleted it, if one did. `rules`: the copies of the rule. When one of
 * them says that nothing is due that day, the deletion holds.
 */
export function afterDeletion(t: Transaction, at: string | undefined, rules: readonly RecurringRule[], today: string, known: Known): "deleted" | "again" | undefined {
  const of = isUntouched(t) ? parseRecurringId(t.id) : undefined;
  if (!of) return undefined;
  const isOld = at !== undefined && wasDue(of.due, at, today);
  return dueByAll(of.due, rules, today, { isThere: (id) => id !== t.id && known.isThere(id), isDeleted: (id) => (id === t.id ? isOld : known.isDeleted(id)) }) ? "again" : "deleted";
}

/** Is there a payment on `due` by each of the copies of a rule, and is it the rule's own entry? Then that gets
 *  what the rule says, whichever of them stays. */
export function dueByAll(due: string, rules: readonly RecurringRule[], today: string, known = ALL_THERE): boolean {
  if (rules.length === 0 || isEarly(due, today) || !rules.every((r) => isDueOn(r, due))) return false;
  return ["itself", "open"].includes(becameOf({ id: rules[0]!.id, ...said(rules, known) }, due, known));
}

/** What of a rule's payment both copies of it get in a merge, so that nothing is asked: with only one that
 *  a person edited, or that a file has, what that one says. The other says what the rule said. */
export function touchedWins(mine: Transaction, theirs: Transaction): [Transaction, Transaction] {
  if (!isRecurringTransaction(mine) || isUntouched(mine) === isUntouched(theirs)) return [mine, theirs];
  const as = (t: Transaction, from: Transaction): Transaction => {
    const out: Transaction = { ...from, updatedAt: t.updatedAt, author: t.author };
    if (t.author === undefined) delete out.author;
    delete out.importedAs; // the marks of files have their own rule (`alignMarks`)
    return out;
  };
  return isUntouched(mine) ? [as(mine, theirs), theirs] : [mine, as(theirs, mine)];
}

/** Tells of each entry of `list` whether a person deleted it (`deletedByHand`). Of an undone import that isn't said,
 *  nor of what the app took away by itself, as a card's payment by auto-pay. */
export const deletedPayment = (list: readonly Deletion[]): ((d: Deletion) => boolean) => {
  const byHand = deletedByHand(list, isRecurringTransaction);
  return (d) => d.collection === Collections.transactions && !isAutopayTransaction(d) && byHand(d);
};

/** The payments that a person deleted, going by `list`: entries of rules once they were due (`wasDue`), and those
 *  that a rule names (`named`). */
function deletedPayments(list: readonly Deletion[] = [], named: ReadonlySet<ID>, today: string): Set<ID> {
  const isOne = deletedPayment(list);
  const out = new Set<ID>();
  for (const d of list) {
    const of = parseRecurringId(d.id);
    if ((of ? wasDue(of.due, d.at, today) : named.has(d.id)) && isOne(d)) out.add(d.id);
  }
  return out;
}

/** How far from a due date an entry can be that is the same payment. Not as far as the next due date's. */
const near = (every: RecurringEvery): number => (every === "week" ? 3 : TWIN_DAYS);

/** How far off it can be when it has the rule's name as well: a rent of the 1st that the bank takes on the 7th. */
export const NAMED_DAYS = 10;
const nearNamed = (every: RecurringEvery): number => (every === "week" ? near(every) : NAMED_DAYS);

/** May a bank take `rule`'s payment `days` after it is due, or before with a minus? Its words are often a person's
 *  name, so for a file's row of the same amount that is enough. The next payment of a month is 28 days on at least, so
 *  no row is near two of them. One of every week can only be late: a week off is another one. */
export const isBankDay = (rule: RecurringRule, days: number): boolean => (rule.every === "week" ? days >= 0 && days <= 6 : Math.abs(days) <= NAMED_DAYS);

/** The rule that an entry is a payment of: one the app added for it, or another one that it names. */
export function ruleByEntry(rules: readonly RecurringRule[]): (t: { id: ID }) => RecurringRule | undefined {
  const byId = new Map(rules.map((r) => [r.id, r]));
  const linked = new Map(rules.flatMap((r) => Object.values(r.settled ?? {}).filter((id) => id !== "").map((id) => [id, r] as const)));
  return (t) => linked.get(t.id) ?? byId.get(parseRecurringId(t.id)?.ruleId ?? "");
}

/** Has a file's row `t` the name of `rule`, near enough to be its payment `entry`? */
export const isNamedFor = (rule: RecurringRule, t: Transaction, entry: Transaction): boolean =>
  Math.abs(daysBetweenIso(t.date, entry.date)) <= nearNamed(rule.every) && hasName(t.note, rule.name);

/** Does `t` move the money of `payment`'s account the way that payment does? A transfer isn't an expense, but for
 *  what a card's auto-pay records: a recurring payment for the card's bill is the same money. */
export const movesLike = (t: Transaction, payment: Transaction): boolean =>
  t.accountId === payment.accountId &&
  t.currency === payment.currency &&
  !t.excludeFromBalance &&
  (t.type === payment.type || (payment.type === "expense" && isAutopayTransaction(t)));

/** Whether an entry has the name of `rule`. Auto-pay's payments have none: those of a card do once the person said
 *  that one of them is a payment of the rule. */
function namedBy(rule: RecurringRule): (t: Transaction) => boolean {
  const isNamed = named(rule.name);
  const cards = new Set(Object.values(rule.settled ?? {}).flatMap((id) => parseAutopayId(id)?.cardId ?? []));
  return (t) => isNamed(t.note) || (cards.size > 0 && cards.has(parseAutopayId(t.id)?.cardId ?? ""));
}

/** How sure it is that `t`, an entry of no rule, is this payment. 0: the name and the amount. 1: the name, with an
 *  amount between half and double, as after a price rise. 2: the amount alone, in a file's row on any `isBankDay`. In
 *  an entry typed by hand other words, days off, are most likely something else. `after`: the days from the payment
 *  to `t`. The amount is looked at first, as it rules out the most, and the name last, as it takes the longest. */
function likeness(t: Transaction, payment: Transaction, after: number, rule: RecurringRule, isNamed: (t: Transaction) => boolean): 0 | 1 | 2 | undefined {
  if (t.amount * 2 < payment.amount || t.amount > payment.amount * 2) return undefined;
  const days = Math.abs(after);
  const same = roundCents(t.amount) === roundCents(payment.amount);
  if ((!same && days > near(rule.every)) || !movesLike(t, payment)) return undefined;
  const has = isNamed(t);
  if (!has && !same) return undefined;
  if (days <= (has && same ? nearNamed : near)(rule.every)) return !has ? 2 : same ? 0 : 1;
  return same && IMPORTED_ROW.test(t.id) && isBankDay(rule, after) ? 2 : undefined;
}

/** Can the review of a file have asked whether its row `t` is `payment`? It asks up to 4 days off, also for a rule of
 *  every week, where `likeness` goes 3. */
const isComparable = (t: Transaction, payment: Transaction, after: number): boolean =>
  Math.abs(after) <= TWIN_DAYS && roundCents(t.amount) === roundCents(payment.amount) && movesLike(t, payment) && IMPORTED_ROW.test(t.id);

/** Is `t` one of `rows`, or does it stand for one? */
const isApart = (t: Transaction, rows: ReadonlySet<ID> | undefined): boolean => rows !== undefined && [t.id, ...(t.importedAs ?? [])].some((id) => rows.has(id));

/** A payment that is due, and that is still to be added or is there (`entry`). `payment`: as the rule has it, or
 *  that entry when a person changed it. `rows`: the rows of files that it stands for. Another row is another payment
 *  then, but what is typed by hand can still be the same one. An entry that is or stands for one of `rows` is: the file
 *  came in on two devices, and each said something else of it. `saidAt`: a person said that no other entry is this
 *  payment, and this is when the rule was last written, as the app does with each such answer. Only an entry that is
 *  typed after that can still be it. */
interface Watched {
  rule: RecurringRule;
  payment: Transaction;
  entry?: Transaction;
  rows?: readonly ID[];
  saidAt?: number;
}

/** Was `t` typed by hand after `at`? Not a file's row: the review of its file asks about it. A time that is still to
 *  come, of a device whose clock is ahead, doesn't tell: an answer that is given now would be before it. */
function typedAfter(t: Transaction, at: number): boolean {
  const typed = IMPORTED_ROW.test(t.id) || isAutopayTransaction(t) ? undefined : editTime(t);
  return typed !== undefined && typed > at && typed <= Date.now();
}

/** A payment of every week that is taken 4 to 6 days late is nearer to the next one. With each entry a week off, the
 *  first payment would have none, and the last entry no payment. So an entry before its payment goes to the one of
 *  the week before, while that has none. Changes `found`, and says whether it did. A file's review has its own
 *  (`import/matches.ts`), as that also knows which days the file has. */
function inStep(found: Map<Watched, Transaction>, pairs: readonly { w: Watched; t: Transaction }[]): boolean {
  const weekly = pairs.filter(({ w, t }) => w.rule.every === "week" && w.payment.date <= t.date);
  let changed = false;
  if (weekly.length === 0) return changed;
  const before = new Map(weekly.map(({ w, t }) => [`${w.rule.id}|${t.id}`, w]));
  for (const [w, t] of [...found].sort(([, a], [, b]) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const last = w.payment.date > t.date ? before.get(`${w.rule.id}|${t.id}`) : undefined;
    if (!last || found.has(last)) continue;
    found.delete(w);
    found.set(last, t);
    changed = true;
  }
  return changed;
}

/** For the payments in `watched`, the entry of nobody (`isTaken`) that may be the same one. An entry is one payment
 *  at most: of the surest and nearest first. For a payment that isn't there yet the best one in any case, also when
 *  another payment has it: until the person said which it is, neither is added. After an answer (`saidAt`) an entry is
 *  only asked about when a person typed it later, and another one is there that the answer can have been about: else it
 *  is that one, and a person has changed it since. Reads each entry once. */
function alikes(watched: readonly Watched[], transactions: readonly Transaction[], isTaken: (id: ID) => boolean, apart?: Apart): Map<Watched, Transaction> {
  const out = new Map<Watched, Transaction>();
  if (watched.length === 0) return out;
  const days = new Map<string, { from: string; to: string; day: number }>();
  /** By account, in the order of their dates, with the days on which an entry can be one. `on`: those of a day, as
   *  many entries have the same one, and the amounts between which an entry can be one of them. */
  type Near = { w: Watched; isNamed: (t: Transaction) => boolean; from: string; to: string; day: number };
  type Day = { found: Near[]; least: number; most: number; day: number };
  const by = new Map<ID, { list: Near[]; on: Map<string, Day> }>();
  const names = new Map<RecurringRule, (t: Transaction) => boolean>();
  const byRow = new Map(watched.flatMap((w) => (w.rows ?? []).map((id) => [id, w] as const)));
  for (const w of [...watched].sort((a, b) => (a.payment.date < b.payment.date ? -1 : a.payment.date > b.payment.date ? 1 : 0))) {
    const { date, accountId } = w.payment;
    const range = days.get(date) ?? { from: addDaysIso(date, -NAMED_DAYS), to: addDaysIso(date, NAMED_DAYS), day: daysBetweenIso("1970-01-01", date) };
    days.set(date, range);
    const isNamed = names.get(w.rule) ?? namedBy(w.rule);
    names.set(w.rule, isNamed);
    const account = by.get(accountId);
    if (account) account.list.push({ w, isNamed, ...range });
    else by.set(accountId, { list: [{ w, isNamed, ...range }], on: new Map() });
  }
  const nearOn = (list: readonly Near[], date: string): Day => {
    // The last one whose days have begun by then, and from there back.
    let [lo, hi] = [0, list.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.from <= date) lo = mid + 1;
      else hi = mid;
    }
    const found: Near[] = [];
    for (let i = lo - 1; i >= 0 && list[i]!.to >= date; i--) found.push(list[i]!);
    const amounts = found.map((n) => n.w.payment.amount);
    return { found, least: Math.min(...amounts) / 2, most: Math.max(...amounts) * 2, day: daysBetweenIso("1970-01-01", date) };
  };
  const pairs: { w: Watched; t: Transaction; rank: number; after: number }[] = [];
  // With two of its name and other amounts, as for "Groceries", the name says nothing.
  const priced = new Map<Watched, number>();
  /** Of those with an answer, the ones that have an entry which that can have been about. A row of a file always can:
   *  a merge writes it anew, and so does reading the file again. */
  const answeredFor = new Set<Watched>();
  for (const t of transactions) {
    const account = by.get(t.accountId);
    if (byRow.size > 0) {
      const row = byRow.get(t.id) ?? t.importedAs?.map((id) => byRow.get(id)).find((w) => w);
      if (row && !isTaken(t.id) && !isRecurringTransaction(t) && row.saidAt === undefined) pairs.push({ w: row, t, rank: 0, after: 0 });
    }
    if (!account) continue;
    let day = account.on.get(t.date);
    if (!day) account.on.set(t.date, (day = nearOn(account.list, t.date)));
    if (t.amount < day.least || t.amount > day.most || isTaken(t.id) || isRecurringTransaction(t)) continue;
    for (const { w, isNamed, day: due } of day.found) {
      if (w.rows && (t.importedAs?.length || IMPORTED_ROW.test(t.id))) continue;
      const after = day.day - due;
      const rank = likeness(t, w.payment, after, w.rule, isNamed);
      if (rank === undefined) {
        if (w.saidAt !== undefined && isComparable(t, w.payment, after)) answeredFor.add(w);
        continue;
      }
      if (rank === 1) priced.set(w, (priced.get(w) ?? 0) + 1);
      if (w.saidAt !== undefined && !typedAfter(t, w.saidAt)) answeredFor.add(w);
      else if (!w.entry || !isApart(t, apart?.get(w.payment.id))) pairs.push({ w, t, rank, after });
    }
  }
  const left = pairs
    .filter(({ w, rank }) => (rank !== 1 || priced.get(w) === 1) && (w.saidAt === undefined || answeredFor.has(w)))
    // The nearest day, and of two that are as near the later one, as a bank is late more often than early.
    .sort((a, b) => a.rank - b.rank || Math.abs(a.after) - Math.abs(b.after) || b.after - a.after || (a.w.payment.id < b.w.payment.id ? -1 : a.w.payment.id > b.w.payment.id ? 1 : a.t.id < b.t.id ? -1 : 1));
  const used = new Set<ID>();
  const nearestFirst = (): void => {
    for (const { w, t } of left) {
      if (out.has(w) || used.has(t.id)) continue;
      out.set(w, t);
      used.add(t.id);
    }
  };
  nearestFirst();
  if (inStep(out, left)) nearestFirst();
  for (const { w, t } of left) if (!w.entry && !out.has(w)) out.set(w, t);
  return out;
}

/** By the id of a payment, the entries that a person said are another one. */
export type Apart = ReadonlyMap<ID, ReadonlySet<ID>>;

export const joinApart = (a: Apart, b: Apart): Apart => new Map([...a, ...[...b].map(([id, others]) => [id, new Set([...(a.get(id) ?? []), ...others])] as const)]);

/** `apart` without the rows that none of `entries` is or stands for: their import was undone, and its answers with it. */
export function stillApart(apart: Apart, entries: readonly Transaction[]): Apart {
  const there = new Set(entries.flatMap((t) => [t.id, ...(t.importedAs ?? [])]));
  return new Map([...apart].map(([id, rows]) => [id, new Set([...rows].filter((r) => there.has(r)))] as const));
}

/** What else the plan goes by. The app's state has all of it. Left out, a name that is gone isn't noticed. */
interface RecurringMore {
  people?: readonly Person[];
  categories?: readonly Category[];
  settings?: { deletions?: readonly Deletion[] };
  fx?: FxTable;
  /** Only this rule. The others still say which entries are theirs. */
  only?: ID;
  /** What the reviews of files heard already of payments that were there. Transactions doesn't ask it again. */
  apart?: Apart;
}

/** What the rules have the app do by `today` (see the top). Reads each entry once. */
export function planRecurring(all: readonly RecurringRule[], accounts: readonly Account[], transactions: readonly Transaction[], today: string, more: RecurringMore = {}): RecurringPlan {
  const plan: RecurringPlan = { toAdd: [], toAlign: [], asks: [], strays: [], blocked: [], toSettle: [] };
  const rules = all.filter(isWholeRule);
  if (rules.length === 0) return plan;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const people = more.people && new Set([SHARED, ...more.people.map((p) => p.id)]);
  const categories = more.categories && new Set(more.categories.map((c) => c.id));
  const ruleIds = new Set(rules.map((r) => r.id));
  const named = new Set(rules.flatMap((r) => Object.values(r.settled ?? {})).filter((id) => id !== ""));
  const deleted = deletedPayments(more.settings?.deletions, named, today);
  /** The entries of rules that there are, by rule and due date, and with them those that `settled` names. */
  const there = new Map<ID, Map<string, Transaction>>();
  const present = new Map<ID, Transaction>();
  for (const t of transactions) {
    const of = parseRecurringId(t.id);
    if (of || named.has(t.id)) present.set(t.id, t);
    if (!of || !ruleIds.has(of.ruleId)) continue;
    const list = there.get(of.ruleId);
    if (list) list.set(of.due, t);
    else there.set(of.ruleId, new Map([[of.due, t]]));
  }
  /** Why the payment can't be recorded as the rule says. */
  const whyNot = (p: Transaction): RecurringBlocked["why"] | undefined => {
    const account = byId.get(p.accountId);
    if (!account) return "gone";
    if (account.currency !== p.currency) return "currency";
    if (people && ![p.personId, ...(p.sharedWith ?? [])].every((id) => people.has(id))) return "person";
    return account.archived ? "archived" : undefined;
  };
  const paymentFor = (rule: RecurringRule, due: string): Transaction => {
    const p = paymentOn(rule, due);
    if (p.categoryId !== undefined && categories && !categories.has(p.categoryId)) delete p.categoryId;
    return p;
  };

  /** What auto-pay records by a day. */
  const paidBy = new Map<string, ReadonlySet<ID>>();
  const known: Known = {
    isThere: (id) => present.has(id),
    isDeleted: (id) => deleted.has(id),
    // Now, or once its day has come.
    isComing: (id) => {
      const close = parseAutopayId(id)?.close;
      if (close === undefined) return false;
      const by = close > today ? close : today;
      const ids = paidBy.get(by) ?? new Set(desiredAutopayTransfers([...accounts], [...transactions], by, more.fx).map((t) => t.id));
      paidBy.set(by, ids);
      return ids.has(id);
    },
  };

  const soon = addDaysIso(today, 1);
  const missing: Watched[] = [];
  const standing: Watched[] = [];
  for (const rule of rules) {
    if (more.only !== undefined && rule.id !== more.only) continue;
    const have = there.get(rule.id) ?? new Map<string, Transaction>();
    const dues = dueDates(rule, soon);
    const isDue = new Set(dues);
    for (const [due, entry] of have) {
      const is = becameOf(rule, due, known);
      const other = is === "other" ? present.get(rule.settled![due]!) : undefined;
      const answered = is === "itself" ? { saidAt: updatedAt(rule) ?? Infinity } : {};
      if (!isUntouched(entry)) {
        if (other) plan.strays.push({ rule, due, entry, why: "same", other });
        // By what the person made of it, and whatever the rule says of that day by now. Also when it was deleted on
        // another device, and a merge kept this one.
        else if (!entry.excludeFromBalance && entry.type !== "transfer") standing.push({ rule, payment: entry, entry, ...(entry.importedAs?.length ? { rows: entry.importedAs } : {}), ...answered });
        continue;
      }
      const why =
        isEarly(due, today) ? "early"
        : is === "deleted" ? "deleted"
        : other ? "same"
        : isDue.has(due) ? undefined
        : rule.end !== undefined && due > rule.end ? "stopped"
        : inPause(rule, due) ? "paused"
        : "off";
      if (why) {
        plan.strays.push({ rule, due, entry, why, ...(why === "same" ? { other } : {}) });
        continue;
      }
      const now = paymentFor(rule, due);
      if (is === "open" || is === "itself") standing.push({ rule, payment: now, entry, ...answered });
      const why2 = whyNot(now);
      if ((why2 === undefined || why2 === "archived") && [...FOLLOWS_RULE].some((f) => !same(entry[f as keyof Transaction], now[f as keyof Transaction]))) plan.toAlign.push(following(entry, now));
    }
    for (const due of dues) {
      if (due > today || have.has(due)) continue;
      const is = becameOf(rule, due, known);
      if (is === "other") continue;
      if (is === "deleted") {
        if (rule.settled?.[due] !== "") plan.toSettle.push({ ruleId: rule.id, due });
        continue;
      }
      const payment = paymentFor(rule, due);
      const why = whyNot(payment);
      if (!why) {
        if (is === "open") missing.push({ rule, payment });
        else plan.toAdd.push(payment);
        continue;
      }
      const listed = plan.blocked.find((b) => b.rule === rule && b.accountId === payment.accountId && b.why === why);
      if (listed) listed.dues.push(due);
      else plan.blocked.push({ rule, accountId: payment.accountId, why, dues: [due] });
    }
  }

  const alike = alikes([...missing, ...standing], transactions, (id) => named.has(id), more.apart);
  for (const w of standing) {
    const other = alike.get(w);
    if (other) plan.strays.push({ rule: w.rule, due: parseRecurringId(w.entry!.id)!.due, entry: w.entry!, why: "alike", other });
  }
  plan.strays.sort((a, b) => (a.due !== b.due ? (a.due < b.due ? -1 : 1) : a.entry.id < b.entry.id ? -1 : 1));
  for (const w of missing) {
    const t = alike.get(w);
    if (t) plan.asks.push({ rule: w.rule, due: w.payment.date, payment: w.payment, alike: t });
    else plan.toAdd.push(w.payment);
  }
  // The oldest payment first.
  const inOrder = (a: Transaction, b: Transaction): number => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1);
  plan.toAdd.sort(inOrder);
  plan.asks.sort((a, b) => inOrder(a.payment, b.payment));
  return plan;
}

/** What a person has changed in an entry of `rule`: the fields that aren't as the app adds it. */
export function editedFields(rule: RecurringRule, entry: Transaction): string[] {
  const of = parseRecurringId(entry.id);
  if (!of) return [];
  const was = paymentOn(rule, of.due);
  return ["date", "note", ...FOLLOWS_RULE].filter((f) => !same(entry[f as keyof Transaction], was[f as keyof Transaction]));
}

/** What the app writes by itself for the rules. */
interface RecurringDue {
  rules: RecurringRule[];
  transactions: Transaction[];
  /** Of these, the records that are new or other than before. */
  put: { rules: RecurringRule[]; transactions: Transaction[] };
  /** The ids of the payments that weren't there. */
  added: ID[];
}

/** The rules and entries with what is due by `today` added and what follows a rule brought up to date,
 *  written by the app at `at`. Undefined when there is nothing to do. */
export function withDueRecurring(rules: RecurringRule[], accounts: readonly Account[], transactions: Transaction[], today: string, at: string, more?: RecurringMore): RecurringDue | undefined {
  const { toAdd, toAlign, toSettle } = planRecurring(rules, accounts, transactions, today, more);
  if (toAdd.length + toAlign.length + toSettle.length === 0) return undefined;
  const aligned = new Map(toAlign.map((t) => [t.id, writtenByApp({ ...t, updatedAt: "" }, at)]));
  const added = toAdd.map((t) => writtenByApp(t, at));
  const settled = new Map<ID, RecurringRule>();
  for (const { ruleId, due } of toSettle) settled.set(ruleId, settling(settled.get(ruleId) ?? rules.find((x) => x.id === ruleId)!, due, ""));
  const changed = new Map([...settled].map(([id, r]) => [id, writtenByApp(r, at)]));
  return {
    rules: changed.size > 0 ? rules.map((r) => changed.get(r.id) ?? r) : rules,
    transactions: added.length + aligned.size > 0 ? [...transactions.map((t) => aligned.get(t.id) ?? t), ...added] : transactions,
    put: { rules: [...changed.values()], transactions: [...aligned.values(), ...added] },
    added: added.map((t) => t.id),
  };
}

// -- what `settled` says ----------------------------------------------------------

type Said = Pick<RecurringRule, "id" | "settled" | "resettled">;

/** How often something was said of `due` in `r`. */
const timesSaid = (r: Said, due: string): number => r.resettled?.[due] ?? (r.settled?.[due] === undefined ? 0 : 1);

/** `r` with what is said of its payments, and nothing else of them. */
export function saying(r: RecurringRule, { settled = {}, resettled = {} }: Omit<Said, "id">): RecurringRule {
  const out = { ...r, settled, resettled };
  if (Object.keys(settled).length === 0) delete (out as RecurringRule).settled;
  if (Object.keys(resettled).length === 0) delete (out as RecurringRule).resettled;
  return out;
}

/** `r` as it says that `by` is the payment of `due`, or without a word of it: taken back. `r` itself when it
 *  says so already. */
function settling(r: RecurringRule, due: string, by: ID | undefined): RecurringRule {
  if (r.settled?.[due] === by) return r;
  const settled = { ...r.settled };
  if (by === undefined) delete settled[due];
  else settled[due] = by;
  const times = timesSaid(r, due) + 1;
  return saying(r, { settled, resettled: times > 1 ? { ...r.resettled, [due]: times } : r.resettled });
}

/** The ids of the rule's own entries for the days on which another entry is the payment. */
export const leftToAnother = (r: RecurringRule): ID[] =>
  Object.entries(r.settled ?? {}).flatMap(([due, by]) => {
    const own = recurringTxnId(r.id, due);
    return by !== "" && by !== own ? [own] : [];
  });

/** `r` with `due` answered: the entry that is this payment, or "" as the person deleted it. Not an edit of
 *  the rule: beside a new price typed on another device this must not make it the older copy. */
export const settledAs = (r: RecurringRule, due: string, by: ID, at: string): RecurringRule => writtenByApp(settling(r, due, by), at);

/** `r` with "no, that is another payment" said of `due`. It counts as one more word also when `r` says so already, of an
 *  entry that was there before. Only the time tells that this answer is newer (`Watched.saidAt`), and a sync takes two
 *  copies that differ in nothing else for the same: it could keep the older one, and the question would come back. */
export function saidNoOther(r: RecurringRule, due: string, at: string): RecurringRule {
  const own = recurringTxnId(r.id, due);
  if (r.settled?.[due] !== own) return settledAs(r, due, own, at);
  return writtenByApp(saying(r, { settled: r.settled, resettled: { ...r.resettled, [due]: timesSaid(r, due) + 1 } }), at);
}

/**
 * The rules, changed, whose payments are among the entries that go (`gone`), as a payment that a person
 * deleted must not come back. One that is still to come isn't settled by that. `by`: for an entry that goes
 * as another one is the same payment, that one. It is, whatever the day.
 */
export function withoutPayments(rules: readonly RecurringRule[], transactions: readonly Transaction[], gone: ReadonlySet<ID>, today: string, at: string, by: ReadonlyMap<ID, ID> = new Map()): RecurringRule[] {
  if (rules.length === 0 || gone.size === 0) return [];
  const own = new Map<ID, string[]>();
  for (const id of gone) {
    const of = parseRecurringId(id);
    if (of) own.set(of.ruleId, [...(own.get(of.ruleId) ?? []), of.due]);
  }
  const about = rules.filter((r) => own.has(r.id) || Object.values(r.settled ?? {}).some((id) => gone.has(id)));
  if (about.length === 0) return [];
  const stays = new Set(transactions.filter((t) => !gone.has(t.id)).map((t) => t.id));
  return about.flatMap((r) => {
    let out = r;
    for (const [due, id] of Object.entries(r.settled ?? {})) {
      const itself = recurringTxnId(r.id, due);
      // Its own entry for that day is there too, or takes its place.
      if (gone.has(id) && id !== itself) out = settling(out, due, stays.has(itself) ? itself : (by.get(id) ?? ""));
    }
    for (const due of own.get(r.id) ?? []) {
      const other = out.settled?.[due];
      const same = by.get(recurringTxnId(r.id, due));
      if ((same === undefined && isEarly(due, today)) || (other !== undefined && other !== "" && stays.has(other))) continue;
      out = settling(out, due, same ?? "");
    }
    return out === r ? [] : [writtenByApp(out, at)];
  });
}

/** The rules, changed, for which an entry of theirs in `back` is there again, as the import that took it out for
 *  another one was undone: its word goes, and nothing is said of that payment. Not that no other entry is the
 *  same one: nobody said so. The count stays (`resettled`), as another device that heard of the import would keep
 *  its word in a merge, and the payment would go there. */
export function withPaymentsBack(rules: readonly RecurringRule[], back: readonly ID[], at: string): RecurringRule[] {
  return rules.flatMap((r) => {
    let out = r;
    for (const id of back) {
      const of = parseRecurringId(id);
      if (of?.ruleId === r.id) out = settling(out, of.due, undefined);
    }
    return out === r ? [] : [writtenByApp(out, at)];
  });
}

/** `r`, from a backup that is restored over `was`: what it says of a payment is the later word, also when that is
 *  nothing. Else another device that heard of the answers since would keep them in a merge, about entries that are
 *  gone. But where the backup says nothing, a payment that a person deleted stays so, unless the backup has it
 *  (`isThere`), and another device may still know that one is no other entry: with that word nothing goes. */
export function restoredWords(r: RecurringRule, was: RecurringRule, isThere: (id: ID) => boolean): RecurringRule {
  let out = r;
  for (const due of new Set([...Object.keys(was.settled ?? {}), ...Object.keys(was.resettled ?? {})])) {
    const [now, before, own] = [r.settled?.[due], was.settled?.[due], recurringTxnId(r.id, due)];
    if (before === "" && now === undefined && !isThere(own)) out = saying(out, { settled: { ...out.settled, [due]: "" }, resettled: out.resettled });
    if (before === own && now === undefined) continue;
    const count = Math.max(timesSaid(r, due), timesSaid(was, due) + (before === "" || now === before ? 0 : 1));
    if (count > 1) out = saying(out, { settled: out.settled, resettled: { ...out.resettled, [due]: count } });
  }
  return out;
}

/** What two copies of a rule say of its payments together. "" wins, as a person deleted that payment. Else the later
 *  word (`resettled`), also when that was to take one back. Of two that are said at once, "it is that entry"
 *  counts for more than "it is no other" (the rule's own id), as with "": that device took the rule's own out for it,
 *  and what a person took out doesn't come back by itself. Only when that entry is here (`isThere`), or there would be
 *  none. Then the one that is here, else the first by id, on every device alike. A word that was taken back counts
 *  for less than one of these. */
export function joinSettled(a: Said, b: Said, isThere: (id: ID) => boolean = () => true): Omit<Said, "id"> {
  const settled: Record<string, ID> = {};
  const resettled: Record<string, number> = {};
  for (const due of [...new Set([a, b].flatMap((r) => [...Object.keys(r.settled ?? {}), ...Object.keys(r.resettled ?? {})]))].sort()) {
    const [x, y] = [a.settled?.[due], b.settled?.[due]];
    const [m, n] = [timesSaid(a, due), timesSaid(b, due)];
    /** An entry that is here, the rule's own, a word taken back, an entry that isn't here. */
    const rank = (id: ID | undefined): number => (id === undefined ? 1 : id === recurringTxnId(a.id, due) ? 2 : isThere(id) ? 3 : 0);
    const atOnce = (): ID | undefined => (rank(x) !== rank(y) ? (rank(x) > rank(y) ? x : y) : x! < y! ? x : y);
    const by = x === y ? x : x === "" || y === "" ? "" : m !== n ? (m > n ? x : y) : atOnce();
    if (by !== undefined) settled[due] = by;
    if (Math.max(m, n) > 1) resettled[due] = Math.max(m, n);
  }
  return { ...(Object.keys(settled).length > 0 ? { settled } : {}), ...(Object.keys(resettled).length > 0 ? { resettled } : {}) };
}

/** `joinSettled` of all copies of one rule. */
const said = (rules: readonly RecurringRule[], { isThere }: Known): Omit<Said, "id"> =>
  rules.slice(1).reduce<Said>((all, r) => ({ id: r.id, ...joinSettled(all, r, isThere) }), rules[0] ?? { id: "" });
