// The Investments tab's multi-select filters, as pure functions so they can be tested
// without a renderer.

import type { Account, Holding } from "../model/types";
import { SHARED } from "../model/types";
import { effectiveChoice, NO_ACCOUNT, picker, type Choice } from "./choice";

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
