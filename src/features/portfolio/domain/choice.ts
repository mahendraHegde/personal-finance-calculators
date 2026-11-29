// Multi-select filter picks, and the transaction facts those filters read.
//
// A pick is stored as "only these" or "all except these" rather than as a plain list of
// ticked values. "All except USD" then keeps meaning that when a new currency (or category,
// or person) appears later, instead of silently dropping the newcomer from the view.

import type { ID, Transaction } from "../model/types";
import { SHARED } from "../model/types";

export interface Choice {
  /** true: every value EXCEPT `values`. false: ONLY `values`. */
  except: boolean;
  values: readonly string[];
}

/** Everything, which is the same as no filter at all. */
export const ALL: Choice = { except: true, values: [] };

/** Is `v` picked? Build once per filter pass (a Set lookup per call, never a list scan). */
export type Picker = (v: string) => boolean;

export function picker(c: Choice): Picker {
  const set = new Set(c.values);
  return c.except ? (v) => !set.has(v) : (v) => set.has(v);
}

/** The pick as it applies to the values that exist NOW, or undefined when it excludes none
 *  of them (no filter). Stale values are dropped. An "only" pick whose every value has gone
 *  collapses to no filter rather than to an empty view nobody can explain. An explicit "only
 *  nothing" (the user cleared every box) is kept: the view is empty and the summary says so. */
export function effectiveChoice(c: Choice | undefined, present: readonly string[]): Choice | undefined {
  if (!c) return undefined;
  const has = new Set(present);
  const values = [...new Set(c.values)].filter((v) => has.has(v));
  if (c.except) return values.length === 0 ? undefined : { except: true, values };
  if (c.values.length > 0 && values.length === 0) return undefined; // every pick went stale
  if (values.length === has.size && has.size > 0) return undefined; // picks everything present
  return { except: false, values };
}

/** A pick as the user made it in a picker listing `all` values, tidied so that it means what it
 *  shows: one that names EVERY listed value is "All" when they were ticked (so a value added
 *  later is included rather than quietly hidden) and "None" when they were all left out (so the
 *  summary says None rather than "All except 6"). */
export function normalizeChoice(c: Choice, all: readonly string[]): Choice {
  if (all.length === 0) return c;
  const picks = new Set(c.values);
  if (!all.every((v) => picks.has(v))) return c;
  return c.except ? { except: false, values: [] } : ALL;
}

/** Flip one value in a pick, keeping its mode. */
export function toggleChoice(c: Choice, v: string): Choice {
  const values = c.values.includes(v) ? c.values.filter((x) => x !== v) : [...c.values, v];
  return { except: c.except, values };
}

/** Pick (or unpick) several values at once, keeping the mode: how a category ticks its
 *  subcategories along with it. */
export function setPicked(c: Choice, vals: readonly string[], picked: boolean): Choice {
  const set = new Set(c.values);
  // "except" lists what is LEFT OUT, so picking removes from it; "only" lists what is IN.
  const add = c.except ? !picked : picked;
  for (const v of vals) {
    if (add) set.add(v);
    else set.delete(v);
  }
  return { except: c.except, values: [...set] };
}

/** One-line summary of a pick for its trigger button. `labelOf` names a value; `all` is the
 *  wording for "everything" (e.g. "All currencies"). Reads the pick as given, so pass the
 *  effective one (`effectiveChoice`) to keep the wording honest about stale values. */
export function choiceSummary(c: Choice | undefined, all: string, labelOf: (v: string) => string): string {
  if (!c || (c.except && c.values.length === 0)) return all;
  const names = c.values.map(labelOf);
  if (c.except) return names.length <= 2 ? `All except ${names.join(", ")}` : `All except ${names.length}`;
  if (names.length === 0) return "None";
  return names.length <= 2 ? names.join(", ") : `${names.length} selected`;
}

/** Category key for a transaction with no category, so "all except Rent" keeps those. */
export const NO_CATEGORY = "__none__";

/** Account / holder key for a record in no account, or one whose account is gone, so
 *  "all except Ravi" keeps those instead of dropping them for having nobody to match. */
export const NO_ACCOUNT = "__none__";

/** The people a transaction is SPLIT between, or null when it has a single owner or is shared
 *  by everyone. Fewer than two listed people is not a split (one person is just an owner). */
export function sharedMembers(t: Pick<Transaction, "personId" | "sharedWith">): ID[] | null {
  return t.personId === SHARED && t.sharedWith && t.sharedWith.length >= 2 ? t.sharedWith : null;
}

/** The currency the money was paid in: the merchant's when it differs from the account's. */
export function paidCurrency(t: Pick<Transaction, "currency" | "originalCurrency">): string {
  return t.originalCurrency ?? t.currency;
}
