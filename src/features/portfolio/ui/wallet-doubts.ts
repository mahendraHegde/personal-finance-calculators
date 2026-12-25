// What is in doubt about the wallet holdings, worked out once for the screens that say it
// (WalletQuestions, Investments, Home, Manage), and the words and amounts they say it with.

import { useMemo } from "react";
import { tryConvert } from "../../../lib/money/currency";
import { formatDate, formatMoney } from "../../../lib/util/format";
import { currentHoldingValue } from "../domain/holdings";
import { isStillRead, unlistedHoldings, unreadHoldings, type Missing, type Twin, type UnlistedHolding, type UnreadHolding } from "../domain/wallet-watch";
import type { Account, Holding } from "../model/types";
import type { PortfolioState } from "../state/store";
import { displayFx, groupByHolding, plural } from "./helpers";

export interface WalletDoubts {
  /** Every wallet holding with money that no account reads, by id. */
  unread: ReadonlyMap<string, UnreadHolding>;
  /** Every one its wallet didn't list and that still counts, by id. */
  unlisted: ReadonlyMap<string, UnlistedHolding>;
}

const NONE: WalletDoubts = { unread: new Map(), unlisted: new Map() };

/** What is in doubt now. `missing` is this device's record of what its refreshes didn't find. */
export function useWalletDoubts(state: PortfolioState, missing: Readonly<Record<string, Missing>> | undefined): WalletDoubts {
  const { accounts, holdings, holdingEvents } = state;
  return useMemo(() => {
    // Most people have no wallet: nothing is grouped or worked out for them.
    const ids = new Set(holdings.flatMap((h) => (h.onchain && !h.archived ? [h.id] : [])));
    if (ids.size === 0) return NONE;
    const events = groupByHolding(holdingEvents.filter((e) => ids.has(e.holdingId)));
    return {
      unread: new Map(unreadHoldings(accounts, holdings, events, missing).map((u) => [u.holding.id, u])),
      unlisted: new Map(unlistedHoldings(missing, accounts, holdings, events).map((u) => [u.holding.id, u])),
    };
  }, [accounts, holdings, holdingEvents, missing]);
}

/** Said when an account that is changed reads holdings again that stopped counting (`readAgainBy`). */
export const comeBackText = (list: readonly Holding[]): string =>
  `${plural(list.length, "wallet holding")} of this account ${list.length === 1 ? "isn't" : "aren't"} counted now. Refresh prices (Investments) reads the wallet again, and ${list.length === 1 ? "it counts again if it is" : "the ones"} still in it${list.length === 1 ? "" : " count again"}.`;

/** What is wrong with a holding of `unread`, before "..., as ": nothing reads it, or its account's wallet is
 *  read, but its value isn't known to be from that one. */
export const doubtOf = ({ why }: Pick<UnreadHolding, "why">): string => (isStillRead(why) ? "to check" : "not read any more");

/** Why a holding isn't read, as the end of "..., as ". */
export function unreadBecause({ why, account, reader }: Pick<UnreadHolding, "why" | "account" | "reader">): string {
  const name = account?.name ?? "its account";
  switch (why) {
    case "archived":
      return `${name} is archived`;
    case "no-address":
      return `${name} has no wallet address`;
    case "bad-address":
      return `the wallet address of ${name} isn't a valid one`;
    case "no-account":
      return "it is in no account";
    case "other-kind":
      return `${name} has an address of the other kind now (Solana or EVM)`;
    case "other-account":
      return `${reader?.name ?? "another account"} has the same address as ${name}, and is the one that is read`;
    case "second":
      return `${name} has another holding for the same position, and that one is read`;
    case "earlier":
      return `the last value is from another wallet than the one ${name} has now`;
    case "unsure":
      return `it isn't known which wallet the last value is from, maybe an earlier one of ${name}`;
    case "moved":
      return "the loan was found in another wallet since";
  }
}

/** Where another holding of the same position is: "Ledger", or "another holding in Ledger" when that
 *  is the account the question is about. */
const whereIs = (t: Twin, account: Account | undefined): string =>
  !t.account ? "a holding in no account" : t.account.id === account?.id ? `another holding in ${t.account.name}` : t.account.name;

/** The places of these holdings, each once ("Ledger and Phone wallet"). */
const placesOf = (twins: readonly Twin[], account: Account | undefined): string => [...new Set(twins.map((t) => whereIs(t, account)))].join(" and ");

/** What stays when the holding asked about no longer counts. */
export const staysText = (twins: readonly Twin[], account: Account | undefined): string => {
  if (twins.length === 0) return "";
  const places = placesOf(twins, account);
  return ` What ${places} ${places.includes(" and ") ? "count" : "counts"} stays.`;
};

/** The button that brings back a stopped holding. A second one of a position its account reads has no
 *  wallet to wait for (`unreadAnswers`), so it isn't tracked, rather than not counted. */
export const backButton = (list: readonly Pick<UnreadHolding, "why">[]): string => (list.every((u) => u.why === "second") ? "Track again" : "Count again");

export const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** One holding that counts beside another: where, how much, and whether it is the same money. */
export const twinText = (t: Twin, account: Account | undefined): string => {
  const amount = formatMoney(t.value, t.holding.currency);
  return t.same ? `${capital(whereIs(t, account))} counts the same money: ${amount}` : `${capital(whereIs(t, account))} has the same kind of holding, ${amount}: it may be the same money`;
};

/** Of holdings in doubt: how much surely counts twice, and how much may, as sentences ("" for none). */
export function twiceText(state: PortfolioState, list: readonly (UnreadHolding | UnlistedHolding)[], when: "now" | "then"): string {
  const sure = list.filter((u) => u.twins.some((t) => t.same));
  const maybe = list.filter((u) => u.twins.length > 0 && !u.twins.some((t) => t.same));
  const say = (some: typeof sure, counts: string): string => {
    if (some.length === 0) return "";
    const where = [...new Set(some.flatMap((u) => u.twins.map((t) => whereIs(t, u.account))))].join(" and ");
    // The same money can be in three holdings, say after an address moved twice.
    const often = some.some((u) => u.twins.length > 1) ? "more than once" : "twice";
    return ` ${together(state, moneyOf(some)).text} ${counts} ${often} ${when}, here and in ${where}.`;
  };
  return `${say(sure, "counts")}${say(maybe, "may count")}`;
}

/** What to do to have it read again instead of answering, or once another account reads its wallet. */
export function readAgain({ why, account, reader }: Pick<UnreadHolding, "why" | "account" | "reader">, one: boolean): string {
  const name = account?.name ?? "its account";
  const it = one ? "it" : "them";
  const say = one ? "it counts" : "they count";
  if (why === "second") return "One position needs only one holding, so one of the two can stop counting.";
  if (isStillRead(why)) return `Refresh prices may settle it without an answer: once the wallet of ${name} is read, ${one ? "it gets" : "they get"} the value found there, or the app asks whether ${one ? "it is" : "they are"} gone.`;
  if (reader && why !== "other-account") return `${reader.name} has the wallet address now that ${name} had. Once ${say} there, stop counting ${it} here, or ${say} twice.`;
  if (!account) return "To have that wallet read again, put its address on an account in Manage and tap Refresh prices: what it holds gets new holdings there, and the ones here can stop counting.";
  return `To have ${it} read again instead of answering, ${name} must not be archived in Manage, and must be the only account with the wallet address ${one ? "this value is" : "these values are"} from.`;
}

const NO_NAG = " The app won't ask again while nothing changes.";

/** What "Keep" does for holdings that no account reads, or whose value isn't surely their wallet's. All of
 *  one account and one reason. A refresh gives them a value only through that account, and never to a
 *  second holding of a position: the first one gets it. */
export function keepUnreadText(state: PortfolioState, list: readonly UnreadHolding[]): string {
  const [these, change] = list.length === 1 ? ["This value", "changes"] : ["These values", "change"];
  const { account, why } = list[0]!;
  const read = account && why !== "second" ? `, or when a refresh reads the wallet of ${account.name}` : "";
  return `Net worth stays as it is. ${these} ${change} only when you type a new one${read}.${twiceText(state, list, "then")}${NO_NAG}`;
}

/** Of holdings that weren't found: what to pick when they were sent to another account here. The app can't
 *  tell whether that one counts them by now: its value can be typed, restored or from before the move. So
 *  the owner looks, and this holds whatever they find. */
export function sentText(list: readonly UnlistedHolding[]): string {
  const names = [...new Set(list.flatMap((u) => u.others.map((a) => a.name)))].join(", ");
  return `If you sent ${list.length === 1 ? "it" : "any of them"} to another account here, look whether it counts there by now${names ? ` (${names})` : ""}. If it does, pick It's gone, or it counts twice. If it doesn't yet, answer later. Keep it if it is still where it was and counts nowhere else.`;
}

/** Said when the value isn't, or may not be, from the wallet that was read. */
export const behindText = ({ behind, account }: UnlistedHolding): string =>
  behind ? ` That value ${behind === "earlier" ? "is" : "may be"} from the wallet ${account?.name ?? "its account"} had before its address was changed, which only an account with that address can read.` : "";

/** What "It's gone" does. `cost`: what was paid for it is on record. */
export const goneText = (u: UnlistedHolding, cost: boolean): string =>
  `It counts as 0 from ${formatDate(u.since)}: net worth goes ${u.value < 0 ? "up" : "down"} by ${formatMoney(Math.abs(u.value), u.holding.currency)}.${staysText(u.twins, u.account)}${cost ? " If you sold it, record the sale too, or its return shows the whole cost as lost." : ""} If a later refresh finds it, it counts again.`;

/** What "Keep" does for a holding its wallet didn't list. */
export const keepUnlistedText = (state: PortfolioState, u: UnlistedHolding): string => `Net worth stays as it is.${twiceText(state, [u], "then")}${NO_NAG}`;

export interface Money {
  value: number;
  currency: string;
}
export const moneyOf = (list: readonly (UnreadHolding | UnlistedHolding)[]): Money[] => list.map((u) => ({ value: u.value, currency: u.holding.currency }));

/** The amounts added up by currency, and about how much that is in the display currency when there is
 *  a rate for each. */
export function together(state: PortfolioState, list: readonly Money[]): { text: string; sum: number } {
  const by = new Map<string, number>();
  for (const m of list) by.set(m.currency, (by.get(m.currency) ?? 0) + m.value);
  const { fx, base } = displayFx(state);
  let sum: number | null = 0;
  for (const [currency, value] of by) {
    const v = tryConvert({ amount: value, currency }, base, fx);
    sum = v === null || sum === null ? null : sum + v;
  }
  const own = [...by].map(([currency, value]) => formatMoney(value, currency)).join(" + ");
  const same = by.size === 1 && by.has(base);
  return { text: `${own}${sum !== null && !same ? ` (about ${formatMoney(sum, base)})` : ""}`, sum: sum ?? list.reduce((s, m) => s + m.value, 0) };
}

/** What an account's wallet holdings count for now ("4 holdings, $1,200.00"), or undefined when none do. */
export function walletMoney(state: PortfolioState, accountId: string): string | undefined {
  const mine = new Map(state.holdings.flatMap((h) => (h.onchain && !h.archived && h.accountId === accountId ? [[h.id, h] as const] : [])));
  const events = groupByHolding(state.holdingEvents.filter((e) => mine.has(e.holdingId)));
  const money = [...mine.values()].flatMap((h): Money[] => {
    const value = currentHoldingValue(events.get(h.id) ?? []);
    return value ? [{ value, currency: h.currency }] : [];
  });
  return money.length === 0 ? undefined : `${plural(money.length, "holding")}, ${together(state, money).text}`;
}
