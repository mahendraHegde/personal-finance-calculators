// What the "Recurring" screen shows, worked out from the stored rules.

import { roundCents, tryConvert, type CurrencyCode, type FxTable } from "../../../lib/money/currency";
import { effectiveChoice, type Choice } from "../domain/choice";
import { correctedOn } from "../domain/corrections";
import { isAssetAccount } from "../domain/networth";
import { editedFields, isUntouched, nextDue, parseRecurringId, paymentOn, perMonth, planRecurring, recurringState, ruleByEntry, termsOn, type RecurringAsk, type RecurringBlocked, type RecurringState, type RecurringStray } from "../domain/recurring";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import { IMPORTED_TXN } from "../domain/import/matches";
import { compileTxnFilter, RECURRING } from "../domain/transactions";
import { SHARED, type Account, type ID, type RecurringRule, type RecurringTerms, type Transaction } from "../model/types";
import type { PortfolioState } from "../state/store";
import { accountLabelById, txnOwnerLabel } from "./helpers";
import { describeChanges } from "./merge-labels";
import { autopayOf, balancesSet, dateList, offText, type EntryChange, type SetBalance } from "./recurring-form";

/** Which rule an entry belongs to: one that the app added for it, or one that the person said is its
 *  payment (`settled`). RECURRING when its rule is gone. */
export function ruleOf(rules: readonly RecurringRule[]): (t: Pick<Transaction, "id">) => ID | undefined {
  const of = ruleByEntry(rules);
  return (t) => of(t)?.id ?? (parseRecurringId(t.id) && RECURRING);
}

export interface RuleRow {
  rule: RecurringRule;
  state: RecurringState;
  /** The next day it is due. None while it is paused, and once it is stopped. */
  next?: string;
  /** What the next payment is, or what the last one was. */
  terms: RecurringTerms;
  /** Another price that is set from a later day. */
  later?: RecurringTerms;
  /** The part of it that the owners picked pay (`ShareOf`): 1 with no owner picked. */
  share: number;
}

export interface MonthTotal {
  /** In the display currency at today's rates. null: there is something, but no rate for any of it. */
  amount: number | null;
  /** Those with no exchange rate: they aren't in the amount. */
  noRate: RuleRow[];
}

export interface RuleList {
  active: RuleRow[];
  paused: RuleRow[];
  stopped: RuleRow[];
  expense: MonthTotal;
  income: MonthTotal;
  /** A split counts in part, as only some of its people are picked. */
  byShare: boolean;
}

function rowOf(rule: RecurringRule, today: string): RuleRow {
  const state = recurringState(rule, today);
  const next = state === "active" ? nextDue(rule, today) : undefined;
  const day = next ?? (state === "stopped" && rule.end !== undefined ? rule.end : today);
  const terms = termsOn(rule, day);
  return { rule, state, next, terms, later: rule.terms.find((t) => t.from > day && t.from !== terms.from && t.amount !== terms.amount), share: 1 };
}

const byName = (a: RuleRow, b: RuleRow): number => a.rule.name.localeCompare(b.rule.name) || (a.rule.id < b.rule.id ? -1 : 1);

/** The list under "Recurring" with these filters, and what its active ones come to in a month. An owner and an
 *  account match as they do for an entry under Entries, so a split counts with the picked people's share. */
export function listRules(
  rules: readonly RecurringRule[],
  accounts: readonly Account[],
  people: readonly ID[],
  filter: { owners?: Choice; accounts?: Choice },
  today: string,
  base: CurrencyCode,
  fx: FxTable,
): RuleList {
  const owners = effectiveChoice(filter.owners, [SHARED, ...people]);
  const { matches, share } = compileTxnFilter({ owners, accounts: effectiveChoice(filter.accounts, accounts.map((a) => a.id)) });
  const total = (): MonthTotal & { counted: number } => ({ amount: 0, noRate: [], counted: 0 });
  const sums = { expense: total(), income: total() };
  const lists: Record<RecurringState, RuleRow[]> = { active: [], paused: [], stopped: [] };
  let byShare = false;
  // In one fixed order: a sum of decimals depends on it.
  for (const rule of [...rules].filter((r) => r.terms.length > 0).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const row = rowOf(rule, today);
    const payment = paymentOn(rule, row.terms.from);
    if (!matches(payment)) continue;
    row.share = share(payment);
    lists[row.state].push(row);
    if (row.state !== "active") continue;
    if (row.share < 1) byShare = true;
    const sum = sums[rule.type];
    const amount = tryConvert({ amount: perMonth(row.terms.amount, rule.every), currency: rule.currency }, base, fx);
    if (amount === null) sum.noRate.push(row);
    else {
      sum.amount! += amount * row.share;
      sum.counted++;
    }
  }
  const said = ({ amount, noRate, counted }: MonthTotal & { counted: number }): MonthTotal => ({ amount: counted === 0 && noRate.length > 0 ? null : amount, noRate });
  return {
    active: lists.active.sort((a, b) => ((a.next ?? "") < (b.next ?? "") ? -1 : (a.next ?? "") > (b.next ?? "") ? 1 : byName(a, b))),
    paused: lists.paused.sort(byName),
    stopped: lists.stopped.sort(byName),
    expense: said(sums.expense),
    income: said(sums.income),
    byShare,
  };
}

/** Each rule's name, with whose it is, and then also its account, where another one has the same name. */
export function ruleNames(state: Pick<PortfolioState, "people" | "accounts">, rules: readonly RecurringRule[], today: string): Map<ID, string> {
  const names = new Map(rules.map((r) => [r.id, r.name]));
  const full = state as PortfolioState;
  const steps = [
    (r: RecurringRule): string => txnOwnerLabel(full, rowOf(r, today).terms),
    (r: RecurringRule): string => accountLabelById(full, rowOf(r, today).terms.accountId, { vsOwner: rowOf(r, today).terms.personId }),
  ];
  for (const more of steps) {
    const count = new Map<string, number>();
    for (const n of names.values()) count.set(n, (count.get(n) ?? 0) + 1);
    for (const r of rules) if ((count.get(names.get(r.id)!) ?? 0) > 1) names.set(r.id, `${names.get(r.id)!} · ${more(r)}`);
  }
  return names;
}

/** What a change of the entries does to each balance that was corrected later, in a sentence or two. `act`: what the
 *  person would do. */
export const correctedNote = (sets: readonly SetBalance[], act: string): string =>
  sets
    .filter((b) => b.corrected)
    .map((b) => {
      const when = `was corrected on ${formatDate(b.day)}. If it is right as it is, ${act} makes it wrong by ${offText(b)}.`;
      return b.bills[0] ? ` ${b.account} pays ${b.bills[0].card}'s bills. Its balance ${when}` : ` ${b.account}'s balance ${when}`;
    })
    .join("");

/** `correctedNote` for one question after the other over the same books: each is worked out once (`key`), when it is
 *  shown. `changes` can be worked out then too, and gets `correctedOn`. `unarchived`: see `balancesSet`. */
export type BalanceNotes = (key: string, changes: readonly EntryChange[] | ((corrected: ReadonlyMap<ID, string>) => readonly EntryChange[]), act: string, unarchived?: ID) => string;
export function balanceNotes(state: Pick<PortfolioState, "accounts" | "recurring" | "transactions" | "holdingEvents"> & Partial<PortfolioState>, today: string): BalanceNotes {
  const said = new Map<string, string>();
  let on: ReadonlyMap<ID, string> | undefined;
  return (key, changes, act, unarchived) => {
    on ??= correctedOn(state.transactions, state.accounts, state.holdingEvents);
    const text = said.get(key) ?? (on.size === 0 ? "" : correctedNote(balancesSet(typeof changes === "function" ? changes(on) : changes, state, state.transactions, today, on, unarchived), act));
    said.set(key, text);
    return text;
  };
}

/** What unarchiving an account does to such a balance, when payments wait for it. Those that look like an entry become a
 *  question then and aren't added, so it is planned as it would be: only when the account was corrected, or for a card
 *  any other one, as that can be the one that pays its bills. */
export function unarchivingNote(noteOf: BalanceNotes, state: Pick<PortfolioState, "accounts" | "recurring" | "transactions"> & Partial<PortfolioState>, today: string, id: ID): string {
  const account = state.accounts.find((a) => a.id === id);
  if (!account) return "";
  const added = (corrected: ReadonlyMap<ID, string>): EntryChange[] => {
    if (isAssetAccount(account) && !corrected.has(id)) return [];
    const accounts = state.accounts.map((a) => (a.id === id ? { ...a, archived: undefined } : a));
    return planRecurring(state.recurring, accounts, state.transactions, today, state).toAdd.flatMap((now) => (now.accountId === id ? [{ now }] : []));
  };
  return noteOf(`unarchive ${id}`, added, `unarchiving ${account.name}`, id);
}

/** Why the payments of a rule can't be added, and what to do about it. */
export function blockedText({ rule, accountId, why, dues }: RecurringBlocked, state: Pick<PortfolioState, "accounts">): string {
  const account = state.accounts.find((a) => a.id === accountId);
  const what = `${rule.name}: ${dues.length === 1 ? `the payment of ${dateList(dues)} isn't` : dues.length > 3 ? `${dues.length} payments since ${formatDate(dues[0]!)} aren't` : `the payments of ${dateList(dues)} aren't`} added, as`;
  const pick = "Open it under Recurring, tap Edit and pick";
  switch (why) {
    case "gone":
      return `${what} its account was deleted. ${pick} another account.`;
    case "archived":
      return `${what} ${account?.name ?? "its account"} is archived. Unarchive it under Manage, or stop ${rule.name}.`;
    case "currency":
      return `${what} ${account?.name ?? "its account"} is in ${account?.currency ?? "another currency"} by now, and ${rule.name} is in ${rule.currency}. ${pick} an account in ${rule.currency}.`;
    case "person":
      return `${what} a person it is for was deleted. ${pick} somebody else.`;
  }
}

/** `"Netflix", ₹649 on Dec 5, 2026`, and the account in words. */
const entryText = (t: Transaction, account?: string): string => `${t.note ? `"${t.note}", ` : ""}${formatMoneyExact(t.amount, t.currency)} on ${formatDate(t.date)}${account ? `, ${account}` : ""}`;

/** "Blue Card's auto-pay", or "the card's auto-pay" when that card is gone. Undefined when it recorded none of this. */
const autopayName = (t: Transaction | undefined, accounts: readonly Account[]): string | undefined => {
  const auto = t && autopayOf(t, accounts);
  return auto && `${auto.card ?? "the card"}'s auto-pay`;
};

/** After what is said about one entry of a card's auto-pay: how to have each bill once from now on. */
function endText(rule: RecurringRule, t: Transaction | undefined, today: string, accounts: readonly Account[]): string {
  if (!t || !autopayOf(t, accounts)?.on || nextDue(rule, today) === undefined) return "";
  return ` Auto-pay goes on with the next bills by itself, so stop ${rule.name} under Recurring, or they can count twice. The app asks only when the two look alike.`;
}

/** Is it a row of a file that was imported, too? */
const inFile = (t: Transaction): boolean => Boolean(t.importedAs?.length);

/** Has only the first of two a row of the bank's file? Then the other one takes it over when the first is deleted. */
const takesRow = (first: Transaction, other?: Transaction): boolean => inFile(first) && other !== undefined && ![other.id, ...(other.importedAs ?? [])].some((id) => first.importedAs!.includes(id));

/** Has nobody changed it since the app added it? Also when a file has it too. */
const isAsAdded = (t: Transaction): boolean => isUntouched({ ...t, importedAs: undefined });

/** Where an entry came from. */
export function originText(t: Transaction, accounts: readonly Account[]): string {
  const auto = autopayName(t, accounts);
  if (auto) return `recorded by ${auto}`;
  if (t.id.startsWith(IMPORTED_TXN)) return "from a file";
  const by = !parseRecurringId(t.id) ? "typed by hand" : isAsAdded(t) ? "added by the app" : "added by the app and changed by you";
  return `${by}${inFile(t) ? ", and in a file too" : ""}`;
}

/** Both of two that may be one payment, a line each. */
export const bothTexts = ({ entry, other }: RecurringStray, accountOf: (t: Transaction) => string, accounts: readonly Account[]): string[] =>
  [entry, ...(other ? [other] : [])].map((t) => `${entryText(t, accountOf(t))}, ${originText(t, accounts)}`);

const isSameAmount = (a: Transaction, b: Transaction): boolean => roundCents(a.amount) === roundCents(b.amount);

/** The question whether an entry is the payment that fell due. `account`: the entry's, in words. Its amount can be
 *  another one, when the entry has the name of what repeats. */
export function askText({ rule, due, payment, alike }: RecurringAsk, account: string, today: string, accounts: readonly Account[]): string {
  const money = (t: Transaction): string => formatMoneyExact(t.amount, t.currency);
  const same = isSameAmount(payment, alike);
  const auto = autopayName(alike, accounts);
  return (
    `There is an entry already${same ? "" : ", with another amount"}: ${entryText(alike, account)}${auto ? `, recorded by ${auto}` : ""}.` +
    `${same ? "" : ` The app would add ${money(payment)}.`} If it is the same, nothing is added for ${formatDate(due)}${same ? "" : `, and ${auto ? "that" : "your"} entry keeps its ${money(alike)}`}.${endText(rule, alike, today, accounts)}`
  );
}

/** What becomes of the amounts when an entry of the person's own is the payment of `due`, with another amount. */
function amountsText(rule: RecurringRule, due: string, own: Transaction, today: string): string {
  if (isSameAmount(paymentOn(rule, due), own)) return "";
  const money = (amount: number): string => formatMoneyExact(amount, rule.currency);
  const next = nextDue(rule, today);
  const price = next === undefined ? own.amount : termsOn(rule, next).amount;
  return ` It keeps its ${money(own.amount)}.${roundCents(price) === roundCents(own.amount) ? "" : ` The next one, on ${formatDate(next!)}, is still ${money(price)}: change it under Recurring if the price has changed.`}`;
}

/** After "Yes, the same" to a `RecurringAsk`. */
export function sameText({ rule, due, alike }: RecurringAsk, today: string, accounts: readonly Account[]): string {
  const auto = autopayName(alike, accounts);
  return `${rule.name}: nothing is added for ${formatDate(due)}, as ${auto ? `${auto} recorded it` : "your entry is that payment"}.${endText(rule, alike, today, accounts) || amountsText(rule, due, alike, today)}`;
}

/** After "Yes, the same" where both were there. */
export function alikeText({ rule, due, entry, other }: RecurringStray, today: string, accounts: readonly Account[]): string {
  const auto = autopayName(other, accounts);
  return (
    `${rule.name}: the ${auto ? "recurring payment" : "payment that the app added"} for ${formatDate(due)} is deleted` +
    (other ? `, as ${auto ? `${auto} recorded it` : `your entry of ${formatDate(other.date)} is the same`}.${takesRow(entry, other) ? ` ${auto ? "Auto-pay's" : "It"} stands for the bank's row from now on.` : ""}${endText(rule, other, today, accounts) || amountsText(rule, due, other, today)}` : ".")
  );
}

/** Why the app asks about a payment that is there. */
export function strayText({ rule, due, entry, why, other }: RecurringStray, today: string, accounts: readonly Account[]): string {
  const auto = autopayName(other, accounts);
  const end = endText(rule, other, today, accounts);
  const edited = isAsAdded(entry) ? [] : editedFields(rule, entry); // one from before the rule got another name has the old one as its note
  const lost = (one: string): string => (edited.length > 0 ? ` What you changed in ${one} would go with it: ${describeChanges(edited)}.` : "");
  switch (why) {
    case "alike": {
      const one = auto ? "the recurring one" : "the app's one";
      const stays = auto ? "auto-pay's" : "your entry";
      return (
        "Both are in your entries, and both count now." +
        (takesRow(entry, other)
          ? ` ${auto ? "The recurring one" : "The app's one"} is in your bank's file too. If ${stays} is the same payment, ${one} is deleted, and ${stays} stays as it is${isSameAmount(entry, other!) ? "" : `, with its ${formatMoneyExact(other!.amount, other!.currency)},`} and stands for the bank's row from then on. If ${stays} is another payment, say No, or the bank's payment is missing.`
          : ` If they are the same payment, ${auto ? "the recurring one is deleted and auto-pay's stays" : "the one the app added is deleted and the other one stays as it is"}.`) +
        `${lost(one)}${end}`
      );
    }
    case "same":
      return (
        `${auto && other
          ? `${auto.charAt(0).toUpperCase()}${auto.slice(1)} records this payment too, ${formatMoneyExact(other.amount, other.currency)} on ${formatDate(other.date)}, so it is there twice.`
          : `On another device you said that another entry is this payment, so it is there twice${other ? `: ${entryText(other)}` : ""}.`}` +
        `${lost("this one")}${end}`
      );
    case "stopped":
      return `${rule.name} was stopped, with ${formatDate(rule.end ?? due)} as the last day, and this payment is after that.`;
    case "paused":
      // Also when it was stopped and started again later: nobody paused it then.
      return `${rule.name} was paused or stopped on that day, so nothing was due.`;
    case "deleted":
      return "You deleted this payment on another device, and this one still has it.";
    case "early":
      return "Its day is still to come: a device with a wrong date added it. When you delete it, it is added again on its day.";
    case "off":
      return `${rule.name} isn't due on that day any more.`;
  }
}

/** What is picked over the list, kept as the other settings of a screen are. */
export interface RuleFilter {
  owners?: Choice;
  accounts?: Choice;
}
export const RECURRING_FILTER_KEY = "recurring.filter";

/** Does the filter over the list leave this one out? */
export function isLeftOut(rule: RecurringRule, { accounts, people }: Pick<PortfolioState, "accounts" | "people">, filter: RuleFilter, today: string): boolean {
  const { active, paused, stopped } = listRules([rule], accounts, people.map((p) => p.id), filter, today, rule.currency, { base: rule.currency, rates: {} });
  return active.length + paused.length + stopped.length === 0;
}
