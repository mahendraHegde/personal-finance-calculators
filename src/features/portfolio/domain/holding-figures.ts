// The figures a holding's card and detail view show beside its value (B11): how old the value is
// and where it came from, units held, price per unit, average buy price, the gain split into what
// came from the price and what was paid out, and since when it is held. All worked out from the
// holding's events, nothing stored.

import { PRICES } from "../../../config";
import { daysBetweenIso } from "../../../lib/util/date";
import type { Account, Holding, HoldingEvent } from "../model/types";
import { currentHoldingValue, FD_ACCRUAL_PREFIX, grossAmount, holdingPnl, latestValuation, netUnits, overtakenBy, overtakenReading, priceOfNothing, unitsIncomplete } from "./holdings";
import { formatDate } from "../../../lib/util/format";
import { isKeptMark, isPricedMark, isWalletMark, WALLET_VALUATION_NOTE, walletAnswerOf } from "./marks";
import { OVERTAKEN_TODAY } from "./prices";
import { restWithoutSale } from "./sale";
import { COUNTED_IN, walletReadsHolding } from "./wallets";

/** Where a value came from: a live price, a wallet read, a wallet's last value that the owner kept
 *  (or set to 0), typed by hand, or worked out by the app (a fixed deposit's interest to date). */
export type ValueSource = "live" | "wallet" | "kept" | "gone" | "typed" | "computed";

export interface ValueAge {
  /** The date of the value shown. */
  date: string;
  source: ValueSource;
  /** A later day a refresh on this device found the same value (nothing was written then). */
  checked?: string;
  /** Older than the limit for its kind: PRICES.LIVE_OLD_DAYS for a holding a refresh can value
   *  (`refreshCanValue`), PRICES.TYPED_OLD_DAYS otherwise (also for a value the owner kept: a refresh
   *  has nothing to put in its place). A worked-out value is never old. */
  old: boolean;
  /** Whole days since the value (or the later check). */
  days: number;
}

/** A holding a refresh can value from what is recorded (`events`, today's: with any payout at
 *  maturity counted): a wallet holding that one of `readers` (`walletAccounts`) reads, or one with
 *  a ticker and a price source whose units are all recorded and above 0 (`buildValuations` skips
 *  the rest, so tapping Refresh prices won't help them). The 30-day automatic refresh, how soon a
 *  value is old, and the hint to tap Refresh prices all go by it. */
export function refreshCanValue(
  h: Pick<Holding, "ticker" | "priceSource" | "onchain" | "accountId" | "archived">,
  events: readonly HoldingEvent[],
  readers: readonly Account[],
): boolean {
  if (h.onchain) return walletReadsHolding(readers, h);
  if (!h.ticker?.trim() || !h.priceSource) return false;
  const units = netUnits(events);
  return units !== null && units > 0 && !unitsIncomplete(events);
}

/** A refresh's reason for not reading a holding, and when (ISO time). */
export interface RefreshFailure {
  at: string;
  reason: string;
}

/** The reason to show beside a holding's value, or undefined once a value was saved or edited
 *  after the failure (on any device): the reason was about the value before it. */
export function stillFailing(f: RefreshFailure | undefined, events: readonly HoldingEvent[]): string | undefined {
  if (!f) return undefined;
  const v = latestValuation(events);
  const saved = v ? [v.createdAt, v.editedAt].filter((t): t is string => t !== undefined).sort().pop() : undefined;
  return saved !== undefined && saved > f.at ? undefined : f.reason;
}

/** The last refresh's reason as the screens show it: left out when it is the refresh's "no longer
 *  counts" and the line naming what overtook the value is shown, which says the same. */
export const shownFailure = (failure: string | undefined, overtaken: string | undefined): string | undefined =>
  failure === OVERTAKEN_TODAY && overtaken ? undefined : failure;

/** The local day of a moment (an ISO time), as stored days are written. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** How old the value of `events` (the holding's, with any worked-out value added) is on `today`,
 *  or null when there is no value to date. `refreshable`: a refresh can value the holding
 *  (`refreshCanValue`), which sets how soon the value is old. `checkedAt` is when a refresh on this
 *  device last read the holding (ISO time): it counts only for the value as it was then, so not
 *  when that value was saved or edited after it, nor when it is dated after today (BUG-136). */
export function valueAge(refreshable: boolean, events: HoldingEvent[], today: string, checkedAt?: string): ValueAge | null {
  if (currentHoldingValue(events) === null) return null;
  const v = latestValuation(events);
  if (!v) return null;
  const source: ValueSource = v.id.startsWith(FD_ACCRUAL_PREFIX)
    ? "computed"
    : isPricedMark(v)
      ? "live"
      : v.note?.startsWith(WALLET_VALUATION_NOTE) !== true
        ? "typed" // also an answer whose amount was edited by hand
        : isKeptMark(v)
          ? "kept"
          : walletAnswerOf(v) === "gone"
            ? "gone"
            : "wallet";
  const saved = [v.createdAt, v.editedAt].filter((t): t is string => t !== undefined).sort().pop();
  const day = checkedAt !== undefined && (saved === undefined || checkedAt > saved) ? localDay(checkedAt) : undefined;
  const later = day !== undefined && day > v.date && day <= today ? day : undefined;
  const days = Math.max(0, daysBetweenIso(later ?? v.date, today));
  const limit = refreshable && source !== "kept" ? PRICES.LIVE_OLD_DAYS : PRICES.TYPED_OLD_DAYS;
  return { date: v.date, source, ...(later ? { checked: later } : {}), old: source !== "computed" && days > limit, days };
}

export interface HoldingFigures {
  /** Units held now; null when the holding isn't tracked in units, or part of it has none. */
  units: number | null;
  /** Part of a holding tracked in units has none: a buy, sale or opening entered as an amount
   *  only. Units held and the price per unit aren't known then (counting only the units recorded
   *  would show a wrong figure as a fact). */
  partNoUnits: boolean;
  /** The price per unit behind the value: a live price's own, or the value over the units held. */
  pricePerUnit: number | null;
  /** What was paid per unit on average over every buy and opening with units and a cost (fees
   *  included). Sales don't change it. Null without such a buy, and when a buy or opening has a
   *  cost but no units (its units can't be counted, so the average would be wrong). */
  averageBuyPrice: number | null;
  /** The gain (value now + money from sales and payouts - what was paid), split: `paidOut` is
   *  the dividends and interest paid out, `fromPrice` the rest (the price, sales included, and any
   *  adjustment). Both null when the cost isn't known or there is no value. */
  gain: number | null;
  fromPrice: number | null;
  paidOut: number;
  /** The first buy or opening. */
  heldSince: string | null;
}

export function holdingFigures(events: HoldingEvent[]): HoldingFigures {
  const partNoUnits = unitsIncomplete(events);
  const units = partNoUnits ? null : netUnits(events);
  const pnl = holdingPnl(events);
  const v = latestValuation(events);
  // With every unit recorded, a refresh's value is its units times its price (BUG-22), so its own
  // price is the one behind the value.
  const pricePerUnit = pnl.value === null || units === null || units <= 0 ? null : v && isPricedMark(v) ? v.price : pnl.value / units;
  let boughtUnits = 0;
  let boughtCost = 0;
  let costNoUnits = false;
  let paidOut = 0;
  let heldSince: string | null = null;
  for (const e of events) {
    if (e.type === "buy" || e.type === "opening") {
      if (heldSince === null || e.date < heldSince) heldSince = e.date;
      // Units with no cost recorded (a quantity set without a price) would pull the average down.
      if (e.units !== undefined && e.units > 0 && (e.price !== undefined || (e.amount ?? 0) > 0)) {
        boughtUnits += e.units;
        boughtCost += grossAmount(e) + (e.fee ?? 0);
      } else if (e.units === undefined && (e.amount ?? 0) > 0) costNoUnits = true;
    } else if (e.type === "dividend") paidOut += e.amount ?? 0;
  }
  const gain = pnl.absoluteGain;
  return {
    units,
    partNoUnits,
    pricePerUnit,
    averageBuyPrice: boughtUnits > 0 && boughtCost > 0 && !costNoUnits ? boughtCost / boughtUnits : null,
    gain,
    fromPrice: gain === null ? null : gain - paidOut,
    paidOut,
    heldSince,
  };
}

const TRADE_WORDS: Readonly<Record<string, string>> = {
  buy: "a buy",
  sell: "a sale",
  opening: "a starting position",
  dividend: "a dividend",
  adjustment: "an adjustment",
};

/** Why the holding shows no value, when its value was overtaken by a record added after it
 *  (`overtakenBy`; BUG-22, or the same day) or is the price of nothing (`priceOfNothing`, BUG-160):
 *  said on the card and in the detail. Undefined otherwise. */
export function overtakenText(events: HoldingEvent[]): string | undefined {
  const v = latestValuation(events);
  if (v && priceOfNothing(events, v)) return `The price of ${formatDate(v.date)} doesn't count, as no buy or starting position is left. Add what you hold, or a new value`;
  const o = overtakenBy(events);
  if (!o) return undefined;
  return `The value of ${formatDate(o.value.date)} no longer counts: ${TRADE_WORDS[o.trade.type] ?? "a record"} was recorded after it. Add a new value`;
}

/** Said beside a value that was typed for what a sale left when that sale isn't here (`restWithoutSale`).
 *  Undefined for any other. */
export function lostSaleText(events: readonly HoldingEvent[]): string | undefined {
  const rest = restWithoutSale(events);
  return rest && `The value of ${formatDate(rest.date)} was typed for what was left after a sale, and that sale isn't here any more. Add a new value if it isn't what the whole holding is worth`;
}

/** Why a wallet holding's value is from before its latest record, and what that leaves out (BUG-35).
 *  Undefined for any other value. */
export function overtakenReadingText(events: readonly HoldingEvent[]): string | undefined {
  const o = overtakenReading(events);
  if (!o) return undefined;
  return `The value is from ${formatDate(o.value.date)}, before ${TRADE_WORDS[o.record.type] ?? "a record"} dated ${formatDate(o.record.date)} was added. It counts until the wallet is read after it, or you add a new value, and the return isn't worked out until then`;
}

/** Said beside a wallet holding that shows 0 after a real value: what it was, and since when it is
 *  gone (BUG-34). Undefined for any other value, and for a token that another position counts. */
export function emptiedText(events: readonly HoldingEvent[], format: (amount: number) => string): string | undefined {
  const now = latestValuation(events);
  if (now?.amount !== 0 || !isWalletMark(now) || now.note?.includes(COUNTED_IN)) return undefined;
  const was = latestValuation(events.filter((e) => e !== now && (e.amount ?? 0) !== 0));
  if (was?.amount === undefined) return undefined;
  const why = walletAnswerOf(now) === "gone" ? "you said it's gone, as the wallet didn't list it on" : "the wallet held none of it on";
  return `It was ${format(was.amount)} on ${formatDate(was.date)}; ${why} ${formatDate(now.date)}`;
}
