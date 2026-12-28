// The Investments tab's multi-select filters and sort orders, as pure functions so they can be
// tested without a renderer.

import type { Account, Holding } from "../model/types";
import { SHARED } from "../model/types";
import { effectiveChoice, NO_ACCOUNT, picker, type Choice } from "./choice";
import { missingLast, rankable } from "../../../lib/util/sort";

export { NO_ACCOUNT };

export interface HoldingFilter {
  /** Asset classes. */
  types?: Choice;
  /** Account ids, plus NO_ACCOUNT. */
  accounts?: Choice;
  /** Whose holding it is: a person id or SHARED. */
  owners?: Choice;
  /** Whose NAME its account is in, plus NO_ACCOUNT for a holding with none. */
  holders?: Choice;
  currencies?: Choice;
}

/** What exists now, and so which controls are on screen. */
export interface HoldingFilterContext {
  classes: readonly string[];
  accounts: readonly string[];
  people: readonly string[];
  currencies: readonly string[];
}

/** The filter actually applied: each pick reduced to what it means against the values that
 *  exist now, and DROPPED when its control is hidden (owner and holder need two or more people,
 *  account and holder need an account, currency needs two or more currencies), so the list and
 *  its totals can never stay narrowed by something no longer on screen. */
export function effectiveHoldingFilter(raw: HoldingFilter, ctx: HoldingFilterContext): HoldingFilter {
  const hasAccounts = ctx.accounts.length > 0;
  const manyPeople = ctx.people.length > 1;
  const owners = [SHARED, ...ctx.people];
  return {
    types: effectiveChoice(raw.types, ctx.classes),
    accounts: hasAccounts ? effectiveChoice(raw.accounts, [NO_ACCOUNT, ...ctx.accounts]) : undefined,
    owners: manyPeople ? effectiveChoice(raw.owners, owners) : undefined,
    holders: manyPeople && hasAccounts ? effectiveChoice(raw.holders, [NO_ACCOUNT, ...owners]) : undefined,
    currencies: ctx.currencies.length > 1 ? effectiveChoice(raw.currencies, ctx.currencies) : undefined,
  };
}

/** The panel filters (everything but types) that are actually narrowing the list. */
export function holdingSecondaryCount(f: HoldingFilter): number {
  return [f.accounts, f.owners, f.holders, f.currencies].filter((v) => v !== undefined).length;
}

/** One predicate, built once per pass: every pick is a Set lookup and the holder map is built a
 *  single time, so filtering stays O(holdings). */
export function compileHoldingFilter(
  f: HoldingFilter,
  accounts: readonly Pick<Account, "id" | "personId">[],
): (h: Holding) => boolean {
  const type = f.types ? picker(f.types) : null;
  const account = f.accounts ? picker(f.accounts) : null;
  const owner = f.owners ? picker(f.owners) : null;
  const holder = f.holders ? picker(f.holders) : null;
  const currency = f.currencies ? picker(f.currencies) : null;
  const holderOf = holder ? new Map(accounts.map((a) => [a.id, a.personId])) : null;
  return (h) => {
    if (type && !type(h.assetClass)) return false;
    if (account && !account(h.accountId ?? NO_ACCOUNT)) return false;
    if (owner && !owner(h.personId)) return false;
    // A holding in no account (or one whose account is gone) is held by "No account".
    if (holder && !holder((h.accountId && holderOf!.get(h.accountId)) || NO_ACCOUNT)) return false;
    if (currency && !currency(h.currency)) return false;
    return true;
  };
}

/** The orders the Investments list can be shown in. */
export type HoldingSort = "value-desc" | "value-asc" | "return-desc" | "return-asc" | "name" | "type";

/** Whether an order ranks by value (in the display currency). */
export const isValueOrder = (order: HoldingSort): boolean => order === "value-desc" || order === "value-asc";

/** What a holding is ranked by, from the tab's per-holding figures: its value in the display
 *  currency and its since-inception XIRR. A null value: no price, a closed or settled holding
 *  (the card shows a dash), or a value in a currency with no exchange rate (the card shows the
 *  value in its own currency, but there is nothing to compare it with). A null XIRR: no cost on
 *  record, a return that can't be worked out or isn't shown (`yearlyReturn`: under 30 days, or above
 *  1,000% a year), or a settled holding; a sold-out holding keeps the return it made. */
export interface HoldingRank {
  baseValue: number | null;
  xirr: number | null;
}

/** By name the way a person reads it ("Fund 2" before "Fund 10", case ignored), then by id so
 *  two holdings with the same name keep one order on every render. */
function byName(a: Holding, b: Holding): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The holdings in the order picked. Value and return go either way, and holdings without that
 *  figure always come last, in name order, so "lowest first" opens on real figures and not on a
 *  run of dashes. Equal figures go by name. Type groups by asset class, by name within each. */
export function sortHoldings(
  holdings: readonly Holding[],
  order: HoldingSort,
  rank: (h: Holding) => HoldingRank | undefined,
): Holding[] {
  if (order === "name") return [...holdings].sort(byName);
  if (order === "type") {
    return [...holdings].sort((a, b) => (a.assetClass < b.assetClass ? -1 : a.assetClass > b.assetClass ? 1 : byName(a, b)));
  }
  const pick = isValueOrder(order) ? "baseValue" : "xirr";
  const dir = order === "value-desc" || order === "return-desc" ? -1 : 1;
  const ranked = holdings.map((h) => ({ h, v: rankable(rank(h)?.[pick]) }));
  ranked.sort((a, b) => missingLast(a.v, b.v, dir) || byName(a.h, b.h));
  return ranked.map((r) => r.h);
}
