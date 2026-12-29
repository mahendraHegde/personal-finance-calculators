// What a merge does to the money (item F): net worth, and each account balance the merge changes,
// as they are now on this device and as they will be once the merge is written, with the choices
// made so far. Worked out the way the dashboard works them out (`scanBalances`, `netWorth`), from
// what the merge writes (`mergeResult`), so the dialog shows what the dashboard will show after the
// merge. Nothing here writes anything.

import { tryConvert } from "../../../lib/money/currency";
import type { Keyed } from "../../../lib/sync/diff";
import type { ConflictChoice, DeletionChoice, MergePlan } from "../../../lib/sync/merge";
import { desiredAutopayTransfers, isAutopayTransaction, planAutopayReconcile, type AutopayHints } from "../domain/autopay";
import type { CashMovement } from "../domain/cash-link";
import { isClosed } from "../domain/holdings";
import { isRecordOnly } from "../domain/lent";
import { netWorth } from "../domain/networth";
import { parseRecurringId, withDueRecurring } from "../domain/recurring";
import { Collections } from "../model/schema";
import type { Account, Category, Holding, HoldingEvent, Person, RecurringRule, Transaction } from "../model/types";
import { countedAfter } from "../domain/other-currency";
import { mergeResult } from "../state/merge-result";
import type { PortfolioState } from "../state/store";
import { formatMoney, formatMoneyExact } from "../../../lib/util/format";
import { accountLabel, accountNameIn, displayFx, entryNameIn, holdingValuesToday, makeFxAt, ownerLabel, scanBalances, shownBalance, toPutRight } from "./helpers";

/** One account whose balance the merge changes, in the account's own currency. `before` is absent
 *  for an account the merge adds, `after` for one it removes. A balance that can't be worked out
 *  (NaN) is passed on as is, for the "no value" mark. */
export interface BalanceChange {
  id: string;
  /** The account's name and owner, as the rest of the app labels it. */
  name: string;
  /** The account's type, for the app's "owed" and "overdrawn" wording. */
  type: Account["type"];
  /** The currency of `after` (of `before`, for an account the merge removes). */
  currency: string;
  /** The currency of `before`, when the merge changes the account's currency. */
  currencyBefore?: string;
  before?: number;
  after?: number;
  /** Money lent kept as a record only, after the merge: its balance isn't in net worth. */
  recordOnly?: boolean;
}

export interface MergeFigures {
  /** The display currency net worth is in. */
  base: string;
  /** Net worth now and after; or, when it can't be worked out, why: the currencies with no exchange
   *  rate, the accounts (named) whose balance can't be worked out, the investments (named) whose
   *  value is known on one side of the merge only, or those with no known value that the merge moves
   *  money into or out of (a buy from a linked account, a sale into one, an investment bought that
   *  way added or deleted, a link changed). The dashboard counts those as 0, and a before and after
   *  figure that leave something out could show a change that isn't there (money moved into an
   *  investment it doesn't count reads as a loss), or hide one that is. Investments with no known
   *  value that the merge moves no money into or out of don't change the difference: the figures are
   *  given, and `leftOut` names them, as the dashboard leaves them out. */
  netWorth:
    | { before: number; after: number; leftOut?: string[] }
    | { missingRates: string[] }
    | { unknownBalances: string[] }
    | { unknownValues: string[] }
    | { movedUnvalued: string[] };
  /** The accounts whose balance changes, in the order the accounts are listed after the merge,
   *  then those the merge removes. */
  changed: BalanceChange[];
}

/** A balance change smaller than this is rounding left over from adding, not a change (as the
 *  dashboard's `withoutResidue`). */
const RESIDUE = 0.005;

/** `state` with the collections a merge writes replaced by `data`. Settings, exchange rates and the
 *  rest stay this device's own: a merge doesn't change them. */
export function stateAfterMerge(state: PortfolioState, data: Record<string, Keyed[]>): PortfolioState {
  const take = <T>(collection: string, mine: T[]): T[] => (data[collection] as unknown as T[] | undefined) ?? mine;
  return {
    ...state,
    people: take<Person>(Collections.people, state.people),
    accounts: take<Account>(Collections.accounts, state.accounts),
    categories: take<Category>(Collections.categories, state.categories),
    transactions: take<Transaction>(Collections.transactions, state.transactions),
    holdings: take<Holding>(Collections.holdings, state.holdings),
    holdingEvents: take<HoldingEvent>(Collections.holdingEvents, state.holdingEvents),
    recurring: take<RecurringRule>(Collections.recurring, state.recurring),
  };
}

/** The most auto-pay passes worked out after a merge. Each pass settles more of what the last one
 *  left; in practice two do. */
const AUTOPAY_PASSES = 10;

/** Card auto-pay after the merge, as the app runs it once the review is over: a pass after every
 *  change until one changes nothing (`store.reconcileAutopay`, from `AutopayReconciler`). The merge
 *  itself only adds or updates due payments, so a pass can still remove one the merged data no
 *  longer owes (a refund that came with the other device's records), and the next pass can then
 *  record another (under card terms the merge changed). The figures are of the data once that has
 *  settled, which is what the dashboard then shows. When a payment goes that a recurring rule was left to,
 *  the rule's own is added again. `hints`: what an
 *  import tells auto-pay, for the pass it is written with. */
export function afterAutopay(state: PortfolioState, asOf: string, hints?: AutopayHints): PortfolioState {
  let s = state;
  for (let pass = 0; pass < AUTOPAY_PASSES; pass++) {
    const desired = desiredAutopayTransfers(s.accounts, s.transactions, asOf, s.fx, undefined, pass === 0 ? hints : undefined);
    const { toPut, toDeleteIds } = planAutopayReconcile(s.transactions.filter(isAutopayTransaction), desired, asOf);
    if (toPut.length === 0 && toDeleteIds.length === 0) return s;
    // As the store rebuilds the list: updated payments in place, new ones at the end.
    const gone = new Set(toDeleteIds);
    const puts = new Map<string, Transaction>(toPut.map((t) => [t.id, t]));
    const next: Transaction[] = [];
    for (const t of s.transactions) {
      if (gone.has(t.id)) continue;
      const updated = puts.get(t.id);
      if (updated) puts.delete(t.id);
      next.push(updated ?? t);
    }
    next.push(...puts.values());
    s = { ...s, transactions: next };
    if (s.recurring.some((r) => Object.values(r.settled ?? {}).some((id) => gone.has(id)))) {
      s = { ...s, transactions: withDueRecurring(s.recurring, s.accounts, next, asOf, "", s)?.transactions ?? next };
    }
  }
  return s;
}

/** Net worth and the balances, as the dashboard works them out for one state on one day. */
export interface Figures {
  total: number;
  balances: Map<string, number>;
  /** The interest estimate inside each balance. */
  interest: ReadonlyMap<string, number>;
  /** The investments net worth leaves out because their value isn't known (none saved, or a trade
   *  after the last one), by id, with their names. One fully sold holds nothing, and isn't here. */
  unvalued: Map<string, string>;
  /** The investments net worth counts: a known value, or fully sold (worth nothing). */
  valued: Set<string>;
  /** The money linked holdings move in and out of their accounts, as the balances take it in, and
   *  each holding's events: what `moneyLines` reads. */
  movements: readonly CashMovement[];
  byHolding: ReadonlyMap<string, HoldingEvent[]>;
  /** `moneyLines` worked out so far, by holding id: kept with the figures, so the "now" side is
   *  worked out once however often the choices change. */
  lines: Map<string, string>;
}

/** Net worth and the balances, as the dashboard works them out for `state` on `today`. */
export function figuresOf(state: PortfolioState, today: string): Figures {
  const scan = scanBalances(state, today);
  const active = state.holdings.filter((h) => !h.archived);
  const values = holdingValuesToday(active, scan.byHolding, today);
  const nw = netWorth({
    accounts: state.accounts,
    balances: scan.balances,
    balancesByPerson: scan.balancesByPerson,
    holdings: active,
    holdingValues: values,
    fx: scan.fx,
  });
  const unvalued = new Map<string, string>();
  const valued = new Set<string>();
  for (const h of active) {
    const v = values.get(h.id);
    if ((v !== null && v !== undefined && Number.isFinite(v)) || isClosed(scan.byHolding.get(h.id) ?? [])) valued.add(h.id);
    else unvalued.set(h.id, h.name);
  }
  return { total: nw.total, balances: scan.balances, interest: scan.interestByAccount, unvalued, valued, movements: scan.movements, byHolding: scan.byHolding, lines: new Map() };
}

/** For each of `ids`, a text of all the money that holding moves on its way into or out of an
 *  account: what it moves through its link (account, the account's currency, day, amount), and
 *  each buy, opening, adjustment and sale, a sale with the entry it is tied to (a settled
 *  deposit's "FD settled" entry, which put the money in). Every one is in it, linked or not: money paid into an
 *  investment by an entry, or from another investment sold, moves even when no link records it,
 *  and settling or renewing a deposit ends it with a sale and can start new deposits. Two sides
 *  with the same text move the same money. Worked out once per holding and kept in `f.lines`. */
export function moneyLines(s: PortfolioState, f: Figures, ids: ReadonlySet<string>): ReadonlyMap<string, string> {
  const wanted = new Set([...ids].filter((id) => !f.lines.has(id)));
  if (wanted.size === 0) return f.lines;
  const lines = new Map<string, string[]>([...wanted].map((id) => [id, []]));
  const currency = new Map(s.accounts.map((a) => [a.id, a.currency]));
  for (const m of f.movements) {
    if (wanted.has(m.holdingId)) lines.get(m.holdingId)!.push(`moves|${m.accountId}|${currency.get(m.accountId) ?? ""}|${m.date}|${m.amount}`);
  }
  let entries: Map<string, Transaction> | null = null;
  for (const id of wanted) {
    for (const e of f.byHolding.get(id) ?? []) {
      if (e.type !== "sell" && e.type !== "buy" && e.type !== "opening" && e.type !== "adjustment") continue;
      const trade = [e.id, e.date, e.units, e.price, e.amount, e.fee, e.closes, e.cashElsewhere, e.txnId, e.received?.amount, e.received?.currency, e.received?.rate];
      lines.get(id)!.push(`${e.type}|${trade.join("|")}`);
      if (e.type !== "sell" || e.txnId === undefined) continue;
      entries ??= new Map(s.transactions.map((t) => [t.id, t]));
      const t = entries.get(e.txnId);
      const entry = t ? [t.type, t.accountId, currency.get(t.accountId) ?? "", t.date, t.amount, t.currency, t.transferToAccountId, t.transferToAmount] : ["none"];
      lines.get(id)!.push(`entry|${e.id}|${entry.join("|")}`);
    }
  }
  for (const [id, l] of lines) f.lines.set(id, l.sort().join("\n"));
  return f.lines;
}

/** The currencies in `state` that can't be turned into the display currency (as the dashboard's
 *  warning works them out). */
function unconvertible(state: PortfolioState, out: Set<string>): void {
  const { fx, base } = displayFx(state);
  const seen = new Set<string>();
  for (const a of state.accounts) seen.add(a.currency);
  for (const h of state.holdings) if (!h.archived) seen.add(h.currency);
  for (const t of state.transactions) seen.add(t.currency);
  for (const c of seen) if (tryConvert({ amount: 1, currency: c }, base, fx) === null) out.add(c);
}

const changedBetween = (before: number | undefined, after: number | undefined, sameCurrency: boolean): boolean => {
  if (before === undefined || after === undefined || !sameCurrency) return true;
  const known = Number.isFinite(before) && Number.isFinite(after);
  if (!known) return Number.isFinite(before) !== Number.isFinite(after);
  return Math.abs(after - before) >= RESIDUE;
};

/** What the merge, with `choices` and `deletionChoices`, does to the money on this device, as of
 *  `today`. `now` is `figuresOf(state, today)`, when already worked out: it doesn't change with the
 *  choices, and it is half the work. */
export function mergeFigures(
  state: PortfolioState,
  plan: MergePlan,
  choices: Record<string, ConflictChoice>,
  deletionChoices: Record<string, DeletionChoice>,
  today: string,
  now: Figures = figuresOf(state, today),
): MergeFigures {
  // As the merge writes it (the stamp only names the payments it records, so it doesn't matter
  // here), then as auto-pay leaves it.
  const { data } = mergeResult(plan, choices, deletionChoices, {
    asOf: today,
    fx: state.fx,
    fxAt: makeFxAt(state.fxRates, state.fx.base, state.fx),
    stamp: { updatedAt: new Date().toISOString(), author: state.settings.author },
  });
  const after = afterAutopay(stateAfterMerge(state, data), today);
  const then = figuresOf(after, today);
  const missing = new Set<string>();
  unconvertible(state, missing);
  unconvertible(after, missing);

  // Accounts whose balance can't be worked out (an entry with no amount, say), now or after. Not
  // money lent kept as a record only: net worth leaves it out whatever its balance.
  const unknown = new Set<string>();
  const unknownIn = (s: PortfolioState, f: Figures): void => {
    for (const a of s.accounts) if (!isRecordOnly(a) && !Number.isFinite(f.balances.get(a.id) ?? 0)) unknown.add(accountLabel(s, a));
  };
  unknownIn(state, now);
  unknownIn(after, then);

  const changed: BalanceChange[] = [];
  const was = new Map(state.accounts.map((a) => [a.id, a]));
  const is = new Map(after.accounts.map((a) => [a.id, a]));
  const add = (a: Account, from: PortfolioState): void => {
    const old = was.get(a.id);
    const current = is.get(a.id);
    const before = old ? (now.balances.get(a.id) ?? 0) : undefined;
    const afterBalance = current ? (then.balances.get(a.id) ?? 0) : undefined;
    const sameCurrency = !old || !current || old.currency === current.currency;
    if (!changedBetween(before, afterBalance, sameCurrency)) return;
    changed.push({
      id: a.id,
      name: accountLabel(from, a),
      type: a.type,
      currency: a.currency,
      ...(sameCurrency ? {} : { currencyBefore: old!.currency }),
      before,
      after: afterBalance,
      ...(isRecordOnly(a) ? { recordOnly: true } : {}),
    });
  };
  for (const a of after.accounts) add(a, after);
  for (const a of state.accounts) if (!is.has(a.id)) add(a, state);

  // Investments net worth leaves out (no known value) on either side, by id. One counted on the
  // other side: the change would be its whole value. One counted on neither side adds nothing to
  // either figure itself, and touches them only through the money it moves into and out of
  // accounts (`moneyLines`: its link, its buys, openings, adjustments and sales, and the entries
  // sales are tied to): if the merge changes that money, it would read as a gain or a loss, so no figure; if not,
  // the difference is right, and it is named as left out. Named with their owner, as accounts are,
  // so two people's "Fund" are told apart.
  const label = (id: string): string => {
    const shownIn = after.holdings.some((x) => x.id === id) ? after : state;
    const h = shownIn.holdings.find((x) => x.id === id);
    return h ? `${h.name} · ${ownerLabel(shownIn, h.personId)}` : id;
  };
  const unvaluedIds = new Set([...now.unvalued.keys(), ...then.unvalued.keys()]);
  const movedNow = moneyLines(state, now, unvaluedIds);
  const movedThen = moneyLines(after, then, unvaluedIds);
  const oneSided = new Set<string>();
  const movedUnvalued = new Set<string>();
  const leftOutIds = new Set<string>();
  for (const id of unvaluedIds) {
    if (now.valued.has(id) || then.valued.has(id)) oneSided.add(id);
    else if ((movedNow.get(id) ?? "") === (movedThen.get(id) ?? "")) leftOutIds.add(id);
    else movedUnvalued.add(id);
  }
  const named = (ids: Set<string>): string[] => [...ids].map(label).sort();
  const leftOut = named(leftOutIds);

  return {
    base: displayFx(state).base,
    netWorth:
      missing.size > 0
        ? { missingRates: [...missing].sort() }
        : unknown.size > 0
          ? { unknownBalances: [...unknown].sort() }
          : oneSided.size > 0
            ? { unknownValues: named(oneSided) }
            : movedUnvalued.size > 0
              ? { movedUnvalued: named(movedUnvalued) }
              : { before: now.total, after: then.total, ...(leftOut.length > 0 ? { leftOut } : {}) },
    changed,
  };
}

/** What the merge dialog calls to work out its figures for the choices so far: `mergeFigures` for
 *  `state`, the device's data when the review opened, which is what the plan was made from, keeping
 *  the "now" figures until the day changes. Not the data as it stands later: "now" from newer data
 *  and "after" from the plan would show a change the merge doesn't make, and a merge whose data
 *  changed during the review is refused anyway. The exchange rates are the device's current ones,
 *  as the merge uses (they refresh by themselves without changing the data): the caller makes a new
 *  one with them when they change. */
export function figuresForMerge(
  state: PortfolioState,
  plan: MergePlan,
  today: () => string,
): (choices: Record<string, ConflictChoice>, deletionChoices: Record<string, DeletionChoice>) => MergeFigures {
  let kept: { day: string; now: Figures } | null = null;
  return (choices, deletionChoices) => {
    const day = today();
    if (!kept || kept.day !== day) kept = { day, now: figuresOf(state, day) };
    return mergeFigures(state, plan, choices, deletionChoices, day, kept.now);
  };
}

/** The entries that count in another currency than they are in once this merge is done (BUG-154): a line each, and
 *  what to do about them. */
export interface CountedLines {
  /** How many. */
  what: string;
  /** Written when they are shown: a file can bring thousands. */
  lines: (() => string)[];
  toDo: string;
}

/** What the merge dialog calls to name those entries for the choices so far. Undefined when both devices have
 *  every account in the same currency: then the merge makes none, and nothing is worked out. */
export function countedForMerge(
  state: PortfolioState,
  plan: MergePlan,
  today: () => string,
): ((choices: Record<string, ConflictChoice>, deletionChoices: Record<string, DeletionChoice>) => CountedLines) | undefined {
  if (!plan.conflicts.some((c) => c.collection === Collections.accounts && (c.mine as unknown as Account).currency !== (c.theirs as unknown as Account).currency)) return undefined;
  return (choices, deletionChoices) => {
    const { data } = mergeResult(plan, choices, deletionChoices, {
      asOf: today(),
      fx: state.fx,
      fxAt: makeFxAt(state.fxRates, state.fx.base, state.fx),
      stamp: { updatedAt: new Date().toISOString() },
    });
    const after = stateAfterMerge(state, data);
    const counted = countedAfter(plan, state.transactions, after.accounts, after.transactions);
    const entries = (arrived: boolean): Transaction[] => counted.flatMap((c) => (c.arrived === arrived ? [c.entry] : []));
    const accounts = new Map(after.accounts.map((a) => [a.id, accountNameIn(after)(a)]));
    return {
      what: counted.length === 1 ? "1 entry counts in another currency than it is in" : `${counted.length.toLocaleString()} entries count in another currency than they are in`,
      lines: counted.map(({ entry: t, amount, currency, as, arrived }) => () => {
        const names = [t.accountId, ...(t.type === "transfer" ? [t.transferToAccountId] : [])].flatMap((id) => (id && accounts.has(id) ? [accounts.get(id)!] : []));
        return `${entryNameIn(t)}, ${names.join(" to ")}: ${arrived ? "the " : ""}${formatMoneyExact(amount, currency)}${arrived ? " that arrived" : ""} counts as ${formatMoneyExact(amount, as)}.`;
      }),
      toDo: toPutRight(after, entries(false), entries(true)),
    };
  };
}

// What the merge screen says about the figures. Here rather than in the dialog so the words are
// tested against what they must say.

/** "Up 500", "Down 500", or for a balance owed (or overdrawn) on both sides "500 less owed". */
export function changeText(before: number, after: number, currency: string, word = ""): string {
  const d = after - before;
  if (Math.abs(d) < RESIDUE) return "No change";
  const amount = formatMoney(Math.abs(d), currency);
  if (word && before < 0 && after < 0) return `${amount} ${d > 0 ? "less" : "more"}${word}`;
  return `${d > 0 ? "Up" : "Down"} ${amount}`;
}

/** Names in a sentence: all of them up to four, else the first three and how many more. */
export const listedNames = (names: readonly string[]): string =>
  names.length <= 4 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${(names.length - 3).toLocaleString()} more`;

/** The payments that differ, and that the app works out again by itself: a card's, and a recurring one's. */
export function workedOutNote({ workedOut = [] }: Pick<MergePlan, "workedOut">): string {
  const recurring = workedOut.filter((id) => parseRecurringId(id)).length;
  const cards = workedOut.length - recurring;
  const nothing = "once the merge is written, so there's nothing to choose.";
  const said: string[] = [];
  if (cards > 0) said.push(` That includes ${cards === 1 ? "1 automatic card payment" : `${cards} automatic card payments`} whose amount or currency differs: auto-pay works both out again from the card's charges ${nothing}`);
  if (recurring === 1) said.push(` That includes 1 payment of a recurring one that differs: it goes by what is set for that recurring payment ${nothing}`);
  if (recurring > 1) said.push(` That includes ${recurring} payments of recurring ones that differ: they go by what is set for those recurring payments ${nothing}`);
  return said.join("");
}

/** The line under the net worth figure: the change, or why there is no figure. */
export function netWorthNote(f: MergeFigures): string {
  const nw = f.netWorth;
  if ("before" in nw) {
    const change = changeText(nw.before, nw.after, f.base);
    if (!nw.leftOut) return change;
    const n = nw.leftOut.length;
    return `${change}. Leaves out ${n === 1 ? "1 investment" : `${n.toLocaleString()} investments`} with no current value, as the dashboard does: ${listedNames(nw.leftOut)}.`;
  }
  if ("missingRates" in nw) return `No exchange rate for ${listedNames(nw.missingRates)}, so net worth isn't worked out here. Refresh rates in Settings.`;
  if ("unknownBalances" in nw) {
    return `${nw.unknownBalances.length === 1 ? "The balance of" : "The balances of"} ${listedNames(nw.unknownBalances)} can't be worked out, so net worth isn't worked out here.`;
  }
  if ("unknownValues" in nw) {
    const n = nw.unknownValues.length;
    return `${listedNames(nw.unknownValues)} ${n === 1 ? "has a current value" : "have current values"} on only one side of the merge (a trade after the last value, say), so net worth isn't worked out here: comparing would count ${n === 1 ? "its" : "their"} whole value as a change.`;
  }
  const n = nw.movedUnvalued.length;
  return `${listedNames(nw.movedUnvalued)} ${n === 1 ? "has" : "have"} no current value, and the merge moves money into or out of ${n === 1 ? "it" : "them"}, so net worth isn't worked out here: that money could show as a gain or a loss. Updating ${n === 1 ? "its current value" : "their current values"} usually brings the figure back.`;
}

/** The line under an account's balances. */
export function balanceNote(c: BalanceChange): string {
  if (c.before === undefined) return "An account the merge adds.";
  if (c.after === undefined) return "An account the merge removes.";
  if (c.currencyBefore !== undefined) return `The merge changes its currency from ${c.currencyBefore} to ${c.currency}.`;
  if (!Number.isFinite(c.after)) return "Can't be worked out after the merge.";
  if (!Number.isFinite(c.before)) return "Can't be worked out now; after the merge it can.";
  const change = changeText(c.before, c.after, c.currency, shownBalance({ type: c.type }, Math.min(c.before, c.after)).word);
  return c.recordOnly ? `${change}, not in net worth` : change;
}
