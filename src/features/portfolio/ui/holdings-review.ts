// What the review of a holdings import says beyond the plan itself: the data as it would be after
// it (for the balances, `importEffect`), automatic payouts it stops (BUG-92), and typed entries in
// words. Pure, so the tests can check it against what the store then writes.

import { formatDate, formatMoney } from "../../../lib/util/format";
import type { CurrencyCode } from "../../../lib/money/currency";
import type { HoldingEvent, HoldingEventType } from "../model/types";
import type { CanonicalRow, ImportPlan } from "../domain/import/holdings";
import { autoPayoutState } from "../domain/cash-link";
import { grossAmount, holdingMaturityDate } from "../domain/holdings";
import type { PortfolioState } from "../state/store";

/** `state` with the plan applied, as `applyImport` would write it at `now` (an ISO time). */
export function afterHoldingsImport(state: PortfolioState, plan: ImportPlan, now: string): PortfolioState {
  const gone = new Set(plan.holdings.flatMap((p) => p.removedEventIds));
  const added = plan.holdings.flatMap((p) => p.newEvents.map((e) => (e.createdAt ? e : { ...e, createdAt: now })));
  return {
    ...state,
    holdings: state.holdings.concat(plan.holdings.flatMap((p) => (p.draft && p.newEvents.length > 0 ? [p.draft] : []))),
    holdingEvents: (gone.size > 0 ? state.holdingEvents.filter((e) => !gone.has(e.id)) : state.holdingEvents).concat(added),
  };
}

const eventsOf = (state: PortfolioState, holdingId: string): HoldingEvent[] => state.holdingEvents.filter((e) => e.holdingId === holdingId);

/** Every holding whose automatic payout at maturity (`Holding.autoPayout`) works now and wouldn't
 *  after the import, in words. A payout still to come counts too. */
export function payoutsStopped(state: PortfolioState, after: PortfolioState, plan: ImportPlan, today: string): string[] {
  const out: string[] = [];
  for (const p of plan.holdings) {
    const holding = p.existingHoldingId ? state.holdings.find((h) => h.id === p.existingHoldingId) : undefined;
    const date = holding?.autoPayout ? holdingMaturityDate(holding) : undefined;
    if (!holding || !date || p.newEvents.length + p.removedEventIds.length === 0) continue;
    const on = date > today ? date : today;
    const was = autoPayoutState(holding, eventsOf(state, holding.id), state.accounts, on);
    if (typeof was === "string") continue;
    const will = autoPayoutState(holding, eventsOf(after, holding.id), after.accounts, on);
    if (typeof will !== "string") continue;
    const amount = formatMoney(was.amount, holding.currency);
    const why =
      will === "done"
        ? "with the file's trades it is sold or settled"
        : will === "added"
          ? `the file puts money in on or after ${formatDate(date)}`
          : will === "sold"
            ? "with the file's trades, how much is left to pay out isn't known"
            : "its value on that day can't be worked out any more";
    out.push(
      `${holding.name}: the app ${date > today ? "would pay" : "counts"} ${amount} ${date > today ? "" : "as paid "}into ${was.account.name} at maturity (${formatDate(date)}). This import stops that, as ${why}.${
        will === "done" ? "" : " Record the payout yourself as a sale when it arrives."
      }`,
    );
  }
  return out;
}

export const unitsText = (n: number): string => n.toLocaleString(undefined, { maximumFractionDigits: 4 });
const unitCount = (n: number): string => `${unitsText(n)} unit${n === 1 ? "" : "s"}`;

const KIND: Record<HoldingEventType, string> = {
  buy: "Buy",
  sell: "Sell",
  opening: "Starting position",
  adjustment: "Adjustment",
  dividend: "Dividend",
  valuation: "Value",
};

/** One entry in words: its kind, date, units and money. */
export function entryText(e: HoldingEvent, currency: CurrencyCode): string {
  const money = grossAmount(e);
  const parts: string[] = [];
  if (e.type === "buy" && e.units !== undefined && e.price === 0) parts.push(`${unitCount(e.units)} at no cost`);
  else if (e.units !== undefined && e.price !== undefined) parts.push(`${unitCount(e.units)} at ${formatMoney(e.price, currency)} = ${formatMoney(money, currency)}`);
  else if (e.units !== undefined) parts.push(unitCount(e.units));
  if (money !== 0) {
    if (e.price === undefined) parts.push(e.type === "opening" ? `cost ${formatMoney(money, currency)}` : formatMoney(money, currency));
  } else if (e.type === "opening" || (e.type === "buy" && e.price !== 0)) parts.push("cost not known");
  if (e.fee) parts.push(`fee ${formatMoney(e.fee, currency)}`);
  if (e.note) parts.push(`note "${e.note}"`);
  return `${KIND[e.type]}, ${formatDate(e.date)}: ${parts.join(", ")}`;
}

/** A row of the file as it was read, "Buy, 10 Jan 2024: ABC, 100 units": to check by eye. */
export const rowText = (r: CanonicalRow): string =>
  `${KIND[r.action]}, ${formatDate(r.date)}: ${r.symbol}${r.units === undefined ? "" : `, ${unitCount(r.units)}`}`;

/** Units and the money invested together, as both answers and both sides are compared. */
export function totalText(t: { units: number | null; invested: number }, currency: CurrencyCode): string {
  return `${t.units === null ? "no units" : unitCount(t.units)}, ${formatMoney(t.invested, currency)} invested`;
}

/** "10 Jan 2024", or "10 Jan 2024 to 10 Mar 2024". */
export const daysText = (from: string, to: string): string => (from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);

const nameList = (list: ReadonlyArray<{ name: string }>): string => `${list.slice(0, 3).map((p) => p.name).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}`;

/** Why Import is off, in words, or null. */
export function whatIsMissing(chosen: ImportPlan): string | null {
  const typed = chosen.holdings.filter((p) => p.open.includes("mine"));
  const parts: string[] = [];
  const where = chosen.ambiguous.filter((a) => a.choice === null);
  if (where.length > 0) parts.push(`say which holding ${nameList(where)} ${where.length === 1 ? "is" : "are"}`);
  if (chosen.holdings.some((p) => p.open.includes("currency") && p.currencyOptions.length === 0)) parts.push("choose the currency");
  const mixed = chosen.holdings.filter((p) => p.open.includes("currency") && p.currencyOptions.length > 0);
  if (mixed.length > 0) parts.push(`choose the currency of ${nameList(mixed)}`);
  const alike = chosen.holdings.filter((p) => p.open.includes("alike"));
  if (alike.length > 0) parts.push(`say if the rows of ${nameList(alike)} are ones you have`);
  if (typed.length > 0) parts.push(`answer "replace or add" for ${nameList(typed)}`);
  if (parts.length === 0) return null;
  const text = parts.join(", and ");
  return `To import, ${text}.`;
}
