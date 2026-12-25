// What turning the sign of a card's or loan's opening balance does to the money (BUG-01): said
// before the owner answers "do you owe this?", and in the account form when a save would do it.
// Worked out as the merge screen works out its figures: the data as it is and as it would be, each
// after card auto-pay has caught up, so past card payments the change adds or raises are counted.
// Nothing here writes anything.

import { tryConvert } from "../../../lib/money/currency";
import { formatDate, formatMoney } from "../../../lib/util/format";
import { isAutopayTransaction } from "../domain/autopay";
import type { Account } from "../model/types";
import type { PortfolioState } from "../state/store";
import { displayFx, shownBalance } from "./helpers";
import { afterAutopay, figuresOf, type Figures } from "./merge-figures";

/** A difference smaller than this is rounding left over from adding. */
const RESIDUE = 0.005;

export interface OpeningEffect {
  /** The account's type and currency before and after (the form can change them too), and its balance
   *  today, before and after. */
  typeBefore: Account["type"];
  type: Account["type"];
  currencyBefore: string;
  currency: string;
  before: number;
  after: number;
  /** The display currency, and how much net worth moves in it; null when there is no rate to it from
   *  the account's currency, before or after, so net worth leaves the account out. */
  base: string;
  netWorth: number | null;
  /** How much of the change in the account's own balance is its interest estimate (the form can turn
   *  interest on, or move the date it starts from, in the same save). */
  interest: number;
  /** The currency with no rate, when only one of the two has none. */
  unrated?: { currency: string; now: boolean };
  /** Card payments auto-pay adds (their dates, in order), changes and removes. */
  added: string[];
  changed: { date: string; from: number; to: number }[];
  removed: string[];
  /** The other accounts whose balance moves: the ones the payments come from. `interest` is how much
   *  of that is the interest estimate. */
  payers: { name: string; currency: string; before: number; after: number; interest: number }[];
  /** The account auto-pay takes the next card payment from, when no recorded payment changes. */
  nextFrom?: string;
}

/** What replacing the stored account with `next` does, on the data auto-pay leaves on `today`. */
export function openingEffect(state: PortfolioState, next: Account, today: string): OpeningEffect {
  const old = afterAutopay(state, today);
  const fresh = afterAutopay({ ...state, accounts: state.accounts.map((a) => (a.id === next.id ? next : a)) }, today);
  const before = figuresOf(old, today);
  const after = figuresOf(fresh, today);
  const balance = (f: Figures, id: string): number => f.balances.get(id) ?? 0;

  const left = new Map(old.transactions.filter(isAutopayTransaction).map((t) => [t.id, t]));
  const added: string[] = [];
  const changed: OpeningEffect["changed"] = [];
  for (const t of fresh.transactions.filter(isAutopayTransaction)) {
    const was = left.get(t.id);
    left.delete(t.id);
    if (!was) added.push(t.date);
    else if (was.amount !== t.amount) changed.push({ date: t.date, from: was.amount, to: t.amount });
  }
  const removed = [...left.values()].map((t) => t.date);

  const { base, fx } = displayFx(state);
  const payer = next.archived ? undefined : state.accounts.find((a) => a.id === next.autopay?.fromAccountId && a.currency === next.currency);
  const owes = balance(after, next.id) <= -RESIDUE;
  const stored = state.accounts.find((a) => a.id === next.id) ?? next;
  const rated = (currency: string): boolean => tryConvert({ amount: 1, currency }, base, fx) !== null;
  const [ratedBefore, ratedAfter] = [rated(stored.currency), rated(next.currency)];
  return {
    typeBefore: stored.type,
    type: next.type,
    currencyBefore: stored.currency,
    currency: next.currency,
    before: balance(before, next.id),
    after: balance(after, next.id),
    base,
    netWorth: !ratedBefore && !ratedAfter ? null : after.total - before.total,
    interest: (after.interest.get(next.id) ?? 0) - (before.interest.get(next.id) ?? 0),
    ...(ratedBefore === ratedAfter ? {} : { unrated: { currency: ratedBefore ? next.currency : stored.currency, now: !ratedBefore } }),
    added: added.sort(),
    changed: changed.sort((a, b) => (a.date < b.date ? -1 : 1)),
    removed: removed.sort(),
    payers: state.accounts
      .filter((a) => a.id !== next.id && Math.abs(balance(after, a.id) - balance(before, a.id)) >= RESIDUE)
      .map((a) => ({
        name: a.name,
        currency: a.currency,
        before: balance(before, a.id),
        after: balance(after, a.id),
        interest: (after.interest.get(a.id) ?? 0) - (before.interest.get(a.id) ?? 0),
      })),
    ...(payer && owes && added.length + changed.length + removed.length === 0 ? { nextFrom: payer.name } : {}),
  };
}

/** Sorted dates as "25 Jan 2026", or the first and last of them. */
const span = (dates: string[]): string =>
  dates.length === 1 ? formatDate(dates[0]) : `${formatDate(dates[0])} to ${formatDate(dates[dates.length - 1])}`;
const payments = (n: number): string => (n === 1 ? "1 card payment" : `${n.toLocaleString()} card payments`);

/** `e` in plain words, one line per thing that changes. */
export function effectLines(e: OpeningEffect): string[] {
  const said = (n: number, type = e.type, currency = e.currency): string => {
    const shown = shownBalance({ type }, n);
    return formatMoney(Math.abs(shown.amount), currency) + shown.word;
  };
  const lines: string[] = [];
  if (!Number.isFinite(e.before) || !Number.isFinite(e.after)) lines.push("Its balance can't be worked out today (an entry has no amount), so net worth leaves it out.");
  else {
    lines.push(Math.abs(e.after - e.before) < RESIDUE && e.currency === e.currencyBefore ? `Its balance stays ${said(e.after)}.` : `Its balance goes from ${said(e.before, e.typeBefore, e.currencyBefore)} to ${said(e.after)}.`);
    if (e.netWorth === null) lines.push(`Net worth leaves this account out, now and after: there is no exchange rate from ${e.currency} to ${e.base}.`);
    else if (Math.abs(e.netWorth) >= RESIDUE) {
      const down = e.netWorth < 0;
      // With card payments moving too, the card's own balance can stay as it is while the account
      // that pays it goes down, so "counts as a debt" wouldn't explain the figure. Nor does it when
      // the interest estimate moves, which can outweigh the amount.
      const others = [
        ...(e.payers.length > 0 ? ["the card payments below"] : []),
        ...(Math.abs(e.interest) >= RESIDUE ? ["the change in its estimated interest"] : []),
      ];
      const why = e.unrated
        ? e.unrated.now
          ? `: it left this account out until now, as there is no exchange rate from ${e.unrated.currency} to ${e.base}`
          : `: it leaves this account out from now on, as there is no exchange rate from ${e.unrated.currency} to ${e.base}`
        : others.length > 0
          ? ` in all, with ${others.join(" and ")}`
          : down
            ? ": the amount stops counting as money you have, and counts as a debt"
            : ": the amount stops counting as a debt, and counts as money you have";
      lines.push(`Net worth goes ${down ? "down" : "up"} by ${formatMoney(Math.abs(e.netWorth), e.base)}${why}.`);
    }
  }

  const moves: string[] = [];
  if (e.added.length > 0) moves.push(`adds ${payments(e.added.length)} for past statements, dated ${span(e.added)}`);
  if (e.changed.length === 1) {
    const [c] = e.changed;
    moves.push(`changes the ${e.added.length > 0 ? "one" : "card payment"} on ${formatDate(c.date)} from ${formatMoney(c.from, e.currency)} to ${formatMoney(c.to, e.currency)}`);
  } else if (e.changed.length > 1) {
    moves.push(`changes the amount of ${payments(e.changed.length)} already recorded, dated ${span(e.changed.map((c) => c.date))}`);
  }
  if (e.removed.length > 0) moves.push(`removes ${payments(e.removed.length)}, dated ${span(e.removed)}`);
  if (moves.length > 0) lines.push(`Auto-pay ${moves.join(", and ")}.`);
  for (const p of e.payers) {
    const interest =
      Math.abs(p.interest) < RESIDUE ? "" : `, with ${formatMoney(Math.abs(p.interest), p.currency)} ${p.interest < 0 ? "less" : "more"} estimated interest`;
    lines.push(`${p.name}, which pays the card, goes from ${formatMoney(p.before, p.currency)} to ${formatMoney(p.after, p.currency)}${interest}.`);
  }
  const lowered = e.payers.filter((p) => p.after < p.before).map((p) => p.name);
  if (lowered.length > 0) {
    lines.push(
      `If ${lowered.join(" and ")} already ${lowered.length === 1 ? "matches" : "match"} your bank today, you made up for this some other way (an entry, or a balance correction). Delete that one afterwards, or it counts twice.`,
    );
  }
  if (e.nextFrom) lines.push(`Auto-pay takes what is owed from ${e.nextFrom} with the next card payment.`);
  return lines;
}
