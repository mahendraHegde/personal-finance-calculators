// How much sits with each account or broker (the Dashboard's "By account / broker"): each
// account's cash plus the value of the holdings filed under it, in the display currency, kept
// apart by owner and by kind so the section can be filtered. The totals are the net-worth assets
// split another way: nothing here is counted that net worth doesn't count.

import { tryConvert, type FxTable } from "../../../lib/money/currency";
import { withoutResidue } from "../../../lib/util/format";
import type { Account, Holding, HoldingEvent, ID, Owner } from "../model/types";
import { cashEffect, cashLinkError, linkedAccountOn } from "./cash-link";
import { isRecordOnly } from "./lent";

/** Where a holding with no (or a deleted) account is filed. */
export const UNASSIGNED = "__none";

export type ExposureKind = "all" | "holdings" | "cash";

export interface ExposureParts {
  /** Account id (or UNASSIGNED) → owner → cash in the display currency (may be negative). */
  cash: Map<string, Map<Owner, number>>;
  /** Account id (or UNASSIGNED) → owner → holdings' value in the display currency. */
  holdings: Map<string, Map<Owner, number>>;
  /** Accounts with cash beside holdings filed under them whose money moves through no account
   *  (no working cash link anywhere), that could be linked to this one (same currency, not a
   *  wallet) and have a buy or deposit opening the link would take out of it: that cash may
   *  still hold the money spent on them, and linking them would fix it. */
  unlinked: Set<string>;
  /** Account id → its currency and owner, and the cash in its own currency by owner. */
  native: Map<string, { currency: string; owner: Owner; cash: Map<Owner, number> }>;
  /** Account id → the interest the app estimated (in the balance already), display currency.
   *  It belongs to the account's owner. */
  interest: Map<string, number>;
}

export interface ExposureRow {
  id: string;
  cash: number;
  holdings: number;
  /** What the row shows for the chosen kind: cash plus holdings, or one of them. */
  value: number;
  /** The account's currency (absent for unassigned holdings) and its cash in that currency. */
  currency?: string;
  cashNative: number;
  /** The part of `cash` that is the app's interest estimate (display currency). */
  interest: number;
  /** Share of all rows' values, 0 to 100. */
  pct: number;
}

const bump = (m: Map<string, Map<Owner, number>>, id: string, who: Owner, v: number): void => {
  const inner = m.get(id) ?? new Map<Owner, number>();
  inner.set(who, (inner.get(who) ?? 0) + v);
  m.set(id, inner);
};

/** Split cash and holdings by account and owner, the same figures net worth adds up: cash from
 *  `balancesByPerson` (each person's share of each account), holdings at their current value
 *  for their owner, each converted at `fx`. A figure that can't be converted is left out, and so
 *  is the balance of money lent that is kept as a record only, as in net worth. */
export function exposureParts(input: {
  accounts: readonly Account[];
  balancesByPerson: ReadonlyMap<ID, ReadonlyMap<Owner, number>>;
  /** Held (not archived) holdings. */
  holdings: readonly Holding[];
  holdingValues: ReadonlyMap<ID, number | null>;
  eventsByHolding: ReadonlyMap<ID, readonly HoldingEvent[]>;
  fx: FxTable;
  /** Each account's estimated interest in its own currency (accountBalancesByPerson's
   *  `interestOut`), already inside `balancesByPerson`. */
  interestByAccount?: ReadonlyMap<ID, number>;
}): ExposureParts {
  const { fx } = input;
  const cash = new Map<string, Map<Owner, number>>();
  const holdings = new Map<string, Map<Owner, number>>();
  const accIds = new Set(input.accounts.map((a) => a.id));
  const native = new Map<string, { currency: string; owner: Owner; cash: Map<Owner, number> }>();
  const interest = new Map<string, number>();
  for (const a of input.accounts) {
    const own = new Map<Owner, number>();
    for (const [who, sub] of (isRecordOnly(a) ? undefined : input.balancesByPerson.get(a.id)) ?? []) {
      const v = tryConvert({ amount: sub, currency: a.currency }, fx.base, fx);
      if (v === null || !Number.isFinite(v)) continue;
      bump(cash, a.id, who, v);
      own.set(who, (own.get(who) ?? 0) + sub);
    }
    native.set(a.id, { currency: a.currency, owner: a.personId, cash: own });
    const i = input.interestByAccount?.get(a.id);
    const iv = i ? tryConvert({ amount: i, currency: a.currency }, fx.base, fx) : null;
    if (iv !== null && Number.isFinite(iv) && iv > 0) interest.set(a.id, iv);
  }
  const accById = new Map(input.accounts.map((a) => [a.id, a]));
  const unlinkedCandidates = new Set<string>();
  for (const h of input.holdings) {
    if (h.archived) continue;
    const native = input.holdingValues.get(h.id);
    if (native == null || !Number.isFinite(native)) continue;
    const v = tryConvert({ amount: native, currency: h.currency }, fx.base, fx);
    if (v === null || !Number.isFinite(v)) continue;
    const key = h.accountId && accIds.has(h.accountId) ? h.accountId : UNASSIGNED;
    bump(holdings, key, h.personId, v);
    const account = accById.get(key);
    if (
      account &&
      !linkedAccountOn(h, input.accounts, "9999-12-31") &&
      cashLinkError(h, account) === undefined &&
      (input.eventsByHolding.get(h.id) ?? []).some((e) => cashEffect(h, e) < 0)
    ) {
      unlinkedCandidates.add(key);
    }
  }
  const unlinked = new Set([...unlinkedCandidates].filter((id) => cashIn(cash.get(id)) > 0));
  return { cash, holdings, unlinked, native, interest };
}

/** Sum a map's values in a fixed (key) order, so the total never depends on insertion order. */
function sum(m: ReadonlyMap<Owner, number> | undefined, only?: Owner): number {
  if (!m) return 0;
  if (only !== undefined) return m.get(only) ?? 0;
  let t = 0;
  for (const k of [...m.keys()].sort()) t += m.get(k)!;
  return t;
}

/** The cash that is there: not what adding up cents leaves of an emptied account (BUG-202), and
 *  nothing for a balance below zero. */
const cashIn = (m: ReadonlyMap<Owner, number> | undefined, only?: Owner): number => Math.max(0, withoutResidue(sum(m, only)));

/** The rows for one owner (or everyone) and one kind, largest first, positive only. An
 *  account's cash counts only when positive (a negative balance is a liability, not negative
 *  exposure), clamped after the owner filter: for everyone, the account's total; for one
 *  person, their share. */
export function exposureRows(parts: ExposureParts, owner: Owner | "all", kind: ExposureKind): ExposureRow[] {
  const only = owner === "all" ? undefined : owner;
  const ids = [...new Set([...parts.cash.keys(), ...parts.holdings.keys()])].sort();
  const rows: Omit<ExposureRow, "pct">[] = [];
  for (const id of ids) {
    const cash = cashIn(parts.cash.get(id), only);
    const holdings = sum(parts.holdings.get(id), only);
    const value = kind === "cash" ? cash : kind === "holdings" ? holdings : cash + holdings;
    const n = parts.native.get(id);
    // The estimate is the owner's: shown for everyone, or when that owner is picked, and never
    // more than the cash shown (an overdrawn share hides it with the cash).
    const ownInterest = n && (only === undefined || only === n.owner) ? (parts.interest.get(id) ?? 0) : 0;
    if (value > 0) {
      rows.push({
        id,
        cash,
        holdings,
        value,
        currency: n?.currency,
        cashNative: cashIn(n?.cash, only),
        interest: Math.min(cash, ownInterest),
      });
    }
  }
  let total = 0;
  for (const r of rows) total += r.value;
  return rows
    .sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1))
    .map((r) => ({ ...r, pct: total > 0 ? (r.value / total) * 100 : 0 }));
}

/** Everyone who has something in the section, for the owner filter. */
export function exposureOwners(parts: ExposureParts): Owner[] {
  const out = new Set<Owner>();
  for (const m of [...parts.cash.values(), ...parts.holdings.values()]) for (const [who, v] of m) if (withoutResidue(v) !== 0) out.add(who);
  return [...out].sort();
}
