// What a recurring rule has to say before it is stored, and what it holds on to: an account, a person or a
// category that a rule names is in use. The store asks here inside the write itself, whatever the screen
// has checked before. Every message can be shown as it is, also after "Not saved: ".

import { roundCents } from "../../../lib/money/currency";
import { addDaysIso, addMonthsIso } from "../../../lib/util/date";
import { SHARED, type Account, type Category, type ID, type Person, type RecurringRule, type RecurringTerms, type Transaction } from "../model/types";
import { isWholeRule } from "../model/rule-shape";
import { isValidIsoDate } from "./holdings";
import { hasPayments, nextDue, RECURRING_PREFIX, recurringState, termsOn, tidyPauses } from "./recurring";

/** The furthest back that the first payment of a new rule can be. */
export const earliestStart = (today: string): string => addMonthsIso(today, -12);

interface Known {
  accounts: readonly Account[];
  people: readonly Person[];
  categories: readonly Category[];
  transactions: readonly Transaction[];
}

/** The terms of the payments that are still to come, today's too. Of a paused one, those once it goes on. */
function ahead(r: RecurringRule, today: string): RecurringTerms[] {
  if (recurringState(r, today) === "stopped") return [];
  const next = nextDue({ ...r, pauses: undefined }, addDaysIso(today, -1)) ?? today;
  return [termsOn(r, next), ...r.terms.filter((t) => t.from > next)];
}

/** The archived account that a payment still to come would go to, or undefined. */
export const archivedAhead = (r: RecurringRule, accounts: readonly Account[], today: string): Account | undefined =>
  ahead(r, today).map((t) => accounts.find((a) => a.id === t.accountId)).find((a) => a?.archived);

/** `r` as it is stored, or an Error that says what to do. `was`: the rule under this id as it is stored now. */
export function checkedRule(r: RecurringRule, was: RecurringRule | undefined, known: Known, today: string): RecurringRule {
  const refuse = (text: string): never => {
    throw new Error(text);
  };
  if (!r.id.startsWith(RECURRING_PREFIX) || r.id.length === RECURRING_PREFIX.length) refuse("This isn't a recurring payment.");
  const name = r.name.trim();
  if (!name) refuse("Give it a name.");
  if (!isValidIsoDate(r.start)) refuse("Type the day of the first payment.");
  const terms = [...r.terms].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  if (terms.length === 0 || !terms.every((t) => Number.isFinite(t.amount) && roundCents(t.amount) > 0)) refuse("Type the amount of one payment, above 0.");
  if (!terms.every((t) => isValidIsoDate(t.from))) refuse("Type the day from which the change counts.");
  if (was && hasPayments(was, known.transactions) && (was.every !== r.every || was.start !== r.start || was.currency !== r.currency || was.type !== r.type)) {
    refuse(`${was.name} has payments on record, so how often it is due, its first payment, its currency and whether it is an expense stay as they are. Stop it and add another one instead.`);
  }
  if (was?.start !== r.start && r.start < earliestStart(today)) refuse("The first payment can be a year back at most. Add older ones by hand.");
  if (r.end !== undefined && !isValidIsoDate(r.end)) refuse("Type the day of the last payment.");
  // One that is there can be stopped before it starts.
  if (r.end !== undefined && r.end < r.start && was?.start !== r.start) refuse("The last payment is before the first one.");
  const next: RecurringRule = { ...r, name, terms: [{ ...terms[0]!, from: r.start }, ...terms.slice(1)] };
  const { pauses, end, ...rest } = next;
  const tidy = pauses && tidyPauses(pauses);
  const out: RecurringRule = { ...rest, ...(end !== undefined ? { end } : {}), ...(tidy ? { pauses: tidy } : {}) };

  const people = new Set(known.people.map((p) => p.id));
  const coming = new Set(ahead(out, today));
  for (const t of out.terms) {
    const account = known.accounts.find((a) => a.id === t.accountId);
    if (!account) throw new Error(`The account of ${name} was deleted. Pick another one.`);
    if (account.currency !== out.currency) refuse(`${account.name} is in ${account.currency} and ${name} is in ${out.currency}. Pick an account in ${out.currency}.`);
    if (account.archived && coming.has(t)) refuse(`${account.name} is archived. Pick another account for ${name}, or unarchive it under Manage.`);
    if (t.sharedWith?.length && (t.personId !== SHARED || new Set(t.sharedWith).size < 2)) refuse("Pick at least two people for the split.");
    if (![t.personId, ...(t.sharedWith ?? [])].every((id) => id === SHARED || people.has(id))) refuse(`A person of ${name} was deleted. Pick another one.`);
    if (t.categoryId && !known.categories.some((c) => c.id === t.categoryId)) refuse(`The category of ${name} was deleted. Pick another one.`);
  }
  // Or it would be saved, and left out as damaged at the next start.
  if (!isWholeRule(out)) refuse(`${name} can't be saved like this. Check the day of the first payment, and try another account, person and category.`);
  return out;
}

/** "Netflix", "Netflix and Rent", "Netflix, Rent and 3 more" */
function named(rules: readonly RecurringRule[]): string {
  const names = rules.map((r) => r.name);
  const all = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return all.length < 2 ? all.join() : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]!}`;
}

const inWords = (rules: readonly RecurringRule[]): { what: string; use: string; there: string } =>
  rules.length === 1 ? { what: `The recurring payment ${named(rules)}`, use: "uses", there: "in it" } : { what: `The recurring payments ${named(rules)}`, use: "use", there: "in them" };

type Named = { accountId: ID } | { personId: ID } | { categoryId: ID };

/** The rules that name this account, person or category, in earlier terms too. */
function rulesNaming(rules: readonly RecurringRule[], what: Named): RecurringRule[] {
  const names = (t: RecurringTerms): boolean =>
    "accountId" in what ? t.accountId === what.accountId
    : "personId" in what ? t.personId === what.personId || (t.sharedWith?.includes(what.personId) ?? false)
    : t.categoryId === what.categoryId;
  return rules.filter((r) => r.terms.some(names));
}

/** Why it can't be deleted, or undefined. */
export function namedByRules(rules: readonly RecurringRule[], what: Named): string | undefined {
  const by = rulesNaming(rules, what);
  if (by.length === 0) return undefined;
  const { what: they, use, there } = inWords(by);
  if ("accountId" in what) return `${they} ${use} this account. Pick another account ${there} first, for all payments.`;
  if ("personId" in what) return `${they} ${use} this person. Pick someone else ${there} first, for all payments.`;
  return `${they} ${use} this category. Pick another category ${there} first, for all payments.`;
}

/** Why this account can't be archived, or undefined: payments are still to come on it. */
export function archivingStops(rules: readonly RecurringRule[], accountId: ID, today: string): string | undefined {
  const by = rules.filter((r) => ahead(r, today).some((t) => t.accountId === accountId));
  if (by.length === 0) return undefined;
  const { what, use, there } = inWords(by);
  return `${what} still ${use} this account. Pick another account ${there}, or stop ${by.length === 1 ? "it" : "them"}, first.`;
}

/** Why the currency of this account can't change, or undefined. */
export function currencyHeld(rules: readonly RecurringRule[], account: Account): string | undefined {
  const by = rulesNaming(rules, { accountId: account.id }).filter((r) => r.currency !== account.currency);
  if (by.length === 0) return undefined;
  const { what, use, there } = inWords(by);
  return `${what} ${use} this account in ${by[0]!.currency}, so its currency can't change. Pick another account ${there} first, for all payments.`;
}
