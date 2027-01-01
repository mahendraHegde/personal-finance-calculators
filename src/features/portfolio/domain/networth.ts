// Pure net-worth & rollup compute. Converts every native-currency balance and
// holding value into the base currency, then aggregates: total, assets vs
// liabilities, per-person, and asset-class allocation. Anything contributing a
// negative base value counts as a liability, whatever the account's type: a card or
// loan is a debt only while it is below 0, and money you have above it (owed.ts).

import type { CurrencyCode, FxTable } from "../../../lib/money/currency";
import { tryConvert } from "../../../lib/money/currency";
import { accruedInterest, type BalanceDelta, type InterestCredit } from "../../../lib/money/interest";
import { interestSchedule } from "./interest-terms";
import { xirr, type Cashflow } from "../../../lib/money/xirr";
import { holdingReturnFlows, settlementCredits, usedFallbackRate, type NativeHoldingFlows, type RateExact, type SettlementCredit } from "./holdings";
import { sharedMembers } from "./choice";
import type { CashMovement } from "./cash-link";
import { isLentAccount, isRecordOnly } from "./lent";
import type { Account, AccountType, AssetClass, Holding, HoldingEvent, ID, InterestPeriod, Owner, Transaction } from "../model/types";

/** An account that holds assets: everything but cards and loans. Counted in the total return, and
 *  the accounts a holding (or a settled FD's money) can sit in. */
export const isAssetAccount = (a: { readonly type: string }): boolean => a.type !== "creditcard" && a.type !== "liability";

/** How a cash ACCOUNT's positive balance maps into the asset-class allocation
 *  (holdings bring their own `assetClass`). `bank`/`cash`/`brokerage` are liquid
 *  cash; an `fd` account is fixed-income (debt). `creditcard`/`liability` are
 *  omitted — their balance is a liability, not an asset slice. */
const ACCOUNT_ASSET_CLASS: Partial<Record<AccountType, AssetClass>> = {
  bank: "cash",
  cash: "cash",
  brokerage: "cash",
  fd: "debt",
  crypto: "crypto",
  realestate: "realestate",
};

/** Amount credited to a transfer's DESTINATION account, in that account's own
 *  currency (converts when the transfer currency differs). `null` when a
 *  cross-currency transfer has no FX rate — callers then skip the whole transfer
 *  rather than credit a mis-scaled amount. Centralised so the conversion rule lives
 *  in one place (the balance rollup and `accountTxnDelta`). */
function transferCredit(t: Transaction, dest: Account, fx?: FxTable): number | null {
  // An explicit destination amount (cross-currency transfer where the user gave the
  // target amount / rate) is the truth — credit it verbatim in the dest currency, no FX
  // needed (so it also never goes null for want of a rate).
  if (t.transferToAmount !== undefined && Number.isFinite(t.transferToAmount)) {
    return t.transferToAmount;
  }
  if (fx && dest.currency !== t.currency) {
    return tryConvert({ amount: t.amount, currency: t.currency }, dest.currency, fx);
  }
  return t.amount;
}

/** Where a transfer's money lands, or why the balances leave the whole transfer out: an end
 *  account that is gone ("account"), or a cross-currency transfer with no rate that day ("rate").
 *  One rule for the balances and for an account's ledger, which marks what they leave out. */
export function transferEnds(
  t: Transaction,
  byId: ReadonlyMap<ID, Account>,
  fx?: FxTable,
): { dest: Account; credit: number } | { skip: "account" | "rate" } {
  const toId = t.transferToAccountId;
  if (!toId || !byId.has(t.accountId)) return { skip: "account" };
  const dest = byId.get(toId);
  if (!dest) return { skip: "account" };
  const credit = transferCredit(t, dest, fx);
  return credit === null ? { skip: "rate" } : { dest, credit };
}

/** Signed effect of transaction `t` on `account`'s own-currency balance: income
 *  into it → +amount, expense on it → −amount, a correction on it → ±amount (minus when
 *  `lowersBalance`), a transfer's source leg → −amount
 *  and its destination leg → +credit (converted). 0 when `t` doesn't touch the
 *  account or is `excludeFromBalance`. This is the TOTAL effect on the account
 *  (both legs if a transfer somehow targets it twice); the sign rules live here so
 *  the balance rollup and the autopay statement-balance share them. */
export function accountTxnDelta(t: Transaction, account: Account, fx?: FxTable): number {
  if (t.excludeFromBalance) return 0;
  if (t.type === "income") return t.accountId === account.id ? t.amount : 0;
  if (t.type === "expense") return t.accountId === account.id ? -t.amount : 0;
  if (t.type === "correction") return t.accountId === account.id ? (t.lowersBalance ? -t.amount : t.amount) : 0;
  let d = 0;
  if (t.accountId === account.id) d -= t.amount;
  if (t.transferToAccountId === account.id) {
    // An unconvertible cross-currency credit contributes 0 rather than a mis-scaled
    // raw amount (mirrors the balance rollup skipping such a transfer).
    const credit = transferCredit(t, account, fx);
    if (credit !== null) d += credit;
  }
  return d;
}

/** FX for cross-currency transfer credits: either a fixed table, or a per-date
 *  resolver `(date) => FxTable`. Pass the resolver to credit a cross-currency
 *  transfer at ITS OWN date's rate (a stable historical figure) instead of
 *  re-deriving it from the source amount at today's rate on every read (which makes
 *  a transfer-funded foreign balance "breathe" with the current rate). A fixed
 *  table keeps the old behaviour and is fine for same-currency data. */
export type FxSource = FxTable | ((date: string) => FxTable);

const fxFor = (fx: FxSource | undefined, date: string): FxTable | undefined =>
  typeof fx === "function" ? fx(date) : fx;

/** Running balance per account, in that account's own currency (opening balance +
 *  transactions, plus read-time interest when `asOf` is given). A convenience over
 *  `accountBalancesByPerson`; see it for the transfer/currency/attribution rules. */
export function accountBalances(
  accounts: Account[],
  transactions: Transaction[],
  fx?: FxSource,
  asOf?: string,
  /** Linked holdings' movements (cash-link `cashMovements`); see accountBalancesByPerson. */
  movements?: readonly CashMovement[],
): Map<ID, number> {
  // Derive the per-account total by summing the per-person breakdown, so the two
  // can never diverge (the per-person rollup must add up to the account total).
  return sumAccountBalances(accountBalancesByPerson(accounts, transactions, fx, asOf, movements));
}

/** Collapse a per-account per-person breakdown to per-account totals. Exposed so a
 *  caller that already built the byPerson map (e.g. the dashboard, which needs
 *  both) can derive the totals without a SECOND transaction scan + interest pass. */
export function sumAccountBalances(byPerson: Map<ID, Map<Owner, number>>): Map<ID, number> {
  const bal = new Map<ID, number>();
  for (const [id, persons] of byPerson) {
    let sum = 0;
    for (const v of persons.values()) sum += v;
    bal.set(id, sum);
  }
  return bal;
}

/**
 * Per-account, per-person native-currency balance. Each transaction's effect is
 * attributed to its OWN `personId` (NOT the account's owner) — so a personal
 * expense/income booked on a SHARED account counts toward that person, not
 * "shared". Summing the persons of an account gives its total balance. Skips
 * `excludeFromBalance` (historical) transactions entirely.
 *
 * An account's `openingBalance` (money it already held) is seeded to the ACCOUNT
 * OWNER — not a transaction, so it never appears in income reports. When `asOf` is
 * supplied, any account with `interest` config also accrues READ-TIME interest on
 * its daily balance up to `asOf` (added to the owner) — an estimate; omit `asOf`
 * to get the plain balance with no interest.
 */
export function accountBalancesByPerson(
  accounts: Account[],
  transactions: Transaction[],
  fx?: FxSource,
  asOf?: string,
  /** Money linked holdings moved in and out of their accounts (cash-link `cashMovements`), each
   *  attributed to the holding's owner and counted in interest from its date. Omitted: none. */
  movements?: readonly CashMovement[],
  /** When given, filled with each account's read-time interest (the estimate already in the
   *  balances), so a caller can show how much of a balance it is. */
  interestOut?: Map<ID, number>,
  /** When given, filled with each interest-earning account's interest per crediting period
   *  (`accruedInterest`'s `creditsOut`): what that interest adds up from. */
  creditsOut?: Map<ID, InterestCredit[]>,
): Map<ID, Map<Owner, number>> {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out = new Map<ID, Map<Owner, number>>();
  for (const a of accounts) out.set(a.id, new Map());
  const bump = (accId: ID, who: Owner, delta: number): void => {
    const m = out.get(accId);
    if (m) m.set(who, (m.get(who) ?? 0) + delta);
  };
  // A transaction split between some people moves each member's part equally; anything else
  // goes to its own personId (a person, or the everyone-"Shared" bucket). Parts sum to `delta`.
  const bumpTxn = (accId: ID, t: Transaction, delta: number): void => {
    const members = sharedMembers(t);
    if (!members) return bump(accId, t.personId, delta);
    const part = delta / members.length;
    for (const m of members) bump(accId, m, part);
  };

  // Seed opening balances (attributed to the account owner — not a transaction, so
  // it stays out of income/expense reports).
  for (const a of accounts) if (a.openingBalance) bump(a.id, a.personId, a.openingBalance);

  // For interest-bearing accounts (only when we know the as-of date) collect the
  // dated balance changes so we can accrue interest on the fluctuating balance.
  const interestAccts = asOf
    ? new Map(accounts.flatMap((a) => {
        const s = interestSchedule(a);
        return s ? [[a.id, s] as const] : [];
      }))
    : new Map<ID, InterestPeriod[]>();
  const deltas = new Map<ID, BalanceDelta[]>();
  const track = (accId: ID, date: string, amount: number): void => {
    if (!interestAccts.has(accId)) return;
    const arr = deltas.get(accId);
    if (arr) arr.push({ date, amount });
    else deltas.set(accId, [{ date, amount }]);
  };

  for (const t of transactions) {
    if (t.excludeFromBalance) continue; // historical / reporting-only → not in balances
    if (t.type === "transfer") {
      // All-or-nothing on endpoint presence: a transfer nets to zero, so if EITHER
      // account is missing (an incomplete import / cross-device snapshot whose
      // Account rows didn't all land) skip the WHOLE transfer rather than applying
      // one leg — half-applying silently loses money from net worth (missing dest)
      // or fabricates it (missing source). Same for an unconvertible cross-currency
      // transfer (transferCredit → null).
      // Credit at the transfer's OWN date when a resolver is supplied — so the
      // dest-currency amount is locked to the transfer-date rate, not re-derived at
      // today's rate on every read.
      const ends = transferEnds(t, byId, fxFor(fx, t.date));
      if ("skip" in ends) continue;
      const { dest, credit } = ends;
      const toId = dest.id;
      // Each leg goes to the owner of its own account, so money moved between two people's
      // accounts moves between them, as it does between the accounts (BUG-06). Transfers are
      // stored as "Shared", so going by the entry's person would leave the sender with the
      // money and the receiver with none. Between one owner's accounts it nets to zero.
      bump(t.accountId, byId.get(t.accountId)!.personId, -t.amount); // source leg, in t.currency
      bump(toId, dest.personId, credit); // dest leg (both endpoints confirmed present)
      track(t.accountId, t.date, -t.amount);
      track(toId, t.date, credit);
      continue;
    }
    // income / expense / correction: a single leg on t.accountId (no-op if that account is gone).
    // fx is irrelevant here (no transfer leg), but resolve it to a table for the type.
    const acct = byId.get(t.accountId);
    if (!acct) continue;
    const delta = accountTxnDelta(t, acct, fxFor(fx, t.date));
    bumpTxn(t.accountId, t, delta);
    track(t.accountId, t.date, delta);
  }

  for (const m of movements ?? []) {
    if (!byId.has(m.accountId)) continue;
    bump(m.accountId, m.personId, m.amount);
    track(m.accountId, m.date, m.amount);
  }

  // Read-time interest on the accrued daily balance (added to the account owner).
  if (asOf) {
    for (const a of accounts) {
      const schedule = interestAccts.get(a.id);
      if (!schedule || !a.interest) continue;
      const credits: InterestCredit[] | undefined = creditsOut ? [] : undefined;
      const interest = accruedInterest(
        a.openingBalance ?? 0,
        a.openingBalanceDate,
        deltas.get(a.id) ?? [],
        schedule,
        a.interest.frequency,
        asOf,
        credits,
      );
      if (interest) {
        bump(a.id, a.personId, interest);
        interestOut?.set(a.id, interest);
        if (credits && credits.length > 0) creditsOut?.set(a.id, credits);
      }
    }
  }
  return out;
}

export interface NetWorthInput {
  accounts: Account[];
  /** account.id → native-currency balance (from accountBalances). */
  balances: Map<ID, number>;
  /** account.id → (personId → native-currency balance) from
   *  accountBalancesByPerson. When supplied, the per-person rollup attributes
   *  each transaction to ITS person (a personal expense on a shared account
   *  counts against that person). When omitted, falls back to the account owner. */
  balancesByPerson?: Map<ID, Map<Owner, number>>;
  holdings: Holding[];
  /** holding.id → native-currency current value. */
  holdingValues: Map<ID, number | null>;
  fx: FxTable;
}

export interface NetWorthResult {
  base: CurrencyCode;
  total: number;
  assets: number;
  /** The part of `assets` that is investments. The rest is in accounts. */
  investments: number;
  liabilities: number;
  byPerson: Record<Owner, number>;
  byAssetClass: Partial<Record<AssetClass, number>>;
  /** Positive balances of money-lent accounts (`isLentAccount`): an asset, but money someone
   *  owes you rather than cash on hand, so kept out of `byAssetClass` and shown as its own slice.
   *  One kept as a record only (`isRecordOnly`) is in none of these figures. */
  owedToYou: number;
  /** The assets of `byAssetClass` and `owedToYou` once more, by the currency they are held in: how
   *  much of it there is, and its value in the base currency. */
  byCurrency: ReadonlyMap<CurrencyCode, { amount: number; value: number }>;
}

export function netWorth(input: NetWorthInput): NetWorthResult {
  const { fx } = input;
  const byPerson: Record<string, number> = {};
  const byAssetClass: Partial<Record<AssetClass, number>> = {};
  const byCurrency = new Map<CurrencyCode, { amount: number; value: number }>();
  let owedToYou = 0;
  let assets = 0;
  let investments = 0;
  let liabilities = 0;

  const addPerson = (who: Owner, v: number): void => {
    byPerson[who] = (byPerson[who] ?? 0) + v;
  };
  const classify = (v: number): void => {
    if (v >= 0) assets += v;
    else liabilities += -v;
  };
  const hold = (currency: CurrencyCode, amount: number, value: number): void => {
    const c = byCurrency.get(currency);
    byCurrency.set(currency, { amount: (c?.amount ?? 0) + amount, value: (c?.value ?? 0) + value });
  };

  // A currency missing from the FX table is skipped (not fatal) — a single bad
  // code can't take down the whole net-worth computation. total/assets/liabilities
  // come from each account's TOTAL balance; the per-person rollup is attributed by
  // transaction owner when `balancesByPerson` is supplied (else by account owner).
  // Both are gated by the SAME per-account decision (one loop), so the per-person
  // rollup can never diverge from the total — if an account's total is skipped
  // (non-finite / unconvertible), none of its per-person parts are counted either.
  for (const a of input.accounts) {
    if (isRecordOnly(a)) continue; // money lent, kept as a record only
    const native = input.balances.get(a.id) ?? 0;
    if (!Number.isFinite(native)) continue; // a NaN balance would poison the total
    const v = tryConvert({ amount: native, currency: a.currency }, fx.base, fx);
    if (v === null || !Number.isFinite(v)) continue;
    classify(v);
    // Fold the account's cash into the asset-class allocation (positive balances
    // only — a negative balance is a liability, already counted in `liabilities`,
    // not an asset slice). This is what makes idle cash / deposits show up in the
    // allocation alongside holdings, instead of the donut being investments-only.
    const cls = ACCOUNT_ASSET_CLASS[a.type];
    if (v > 0 && cls) {
      hold(a.currency, native, v);
      if (isLentAccount(a)) owedToYou += v; // always a cash account, so it has a class
      else byAssetClass[cls] = (byAssetClass[cls] ?? 0) + v;
    }
    const persons = input.balancesByPerson?.get(a.id);
    if (!persons) {
      addPerson(a.personId, v); // fallback / no breakdown: attribute to the owner
      continue;
    }
    // Distribute the account's value across the people who transacted on it. Sums
    // to `v` because convert() is linear and the sub-balances sum to the total.
    for (const [who, sub] of persons) {
      if (!Number.isFinite(sub)) continue;
      const pv = tryConvert({ amount: sub, currency: a.currency }, fx.base, fx);
      if (pv === null || !Number.isFinite(pv)) continue;
      addPerson(who, pv);
    }
  }

  for (const h of input.holdings) {
    if (h.archived) continue; // settled/redeemed — no longer an asset (its cash moved to an account)
    const native = input.holdingValues.get(h.id);
    if (native === null || native === undefined || !Number.isFinite(native)) continue;
    const v = tryConvert({ amount: native, currency: h.currency }, fx.base, fx);
    if (v === null || !Number.isFinite(v)) continue;
    classify(v);
    if (v > 0) investments += v;
    addPerson(h.personId, v);
    byAssetClass[h.assetClass] = (byAssetClass[h.assetClass] ?? 0) + v;
    hold(h.currency, native, v);
  }

  return {
    base: fx.base,
    total: assets - liabilities,
    assets,
    investments,
    liabilities,
    byPerson,
    byAssetClass,
    owedToYou,
    byCurrency,
  };
}

export interface TotalReturn {
  /** Money-weighted (XIRR) return across holdings + all asset accounts (ex
   *  credit-card / liability), base currency; null when not computable. Idle cash
   *  is included, so it DRAGS the figure — this is a personal rate of return on
   *  total assets, not just investments (that's `portfolioReturn`). */
  xirr: number | null;
  /** Base-currency value of the included assets (net worth excluding liabilities), so without money
   *  lent that is kept as a record only. */
  value: number;
  /** Holdings + accounts that contributed cashflows. */
  included: number;
  /** Of those, how many had a cashflow converted at a FALLBACK rate (no real rate for its day). */
  approximate: number;
  /** The holdings and accounts left out only for want of an exchange rate, today's or that of a day
   *  with a cashflow. */
  noRate: { holdings: Holding[]; accounts: Account[] };
}

/** One cashflow of an account in the total return: in the account's currency, unless `via` gives
 *  the amount and currency to convert instead (the arriving side of an internal transfer). */
type AccountFlow = Cashflow & { via?: { amount: number; currency: string } };

/** What a flow converts into the home currency: its `via` amount, or its amount in the account's
 *  currency. One rule for the conversion, its exactness label and the past-rate planner. */
export const convertedAmount = (cf: AccountFlow, a: Pick<Account, "currency">): { amount: number; currency: string } =>
  cf.via ?? { amount: cf.amount, currency: a.currency };

/** An included account's native cashflows for the total return, its terminal balance last. */
export interface AccountFlows {
  account: Account;
  flows: AccountFlow[];
  terminal: number;
}

/** Whether an account counts in the total return: not a card or loan, and not money lent kept as a
 *  record only, so money moved to or from one of those leaves or comes into what is measured. */
const inReturn = (a: Account): boolean => isAssetAccount(a) && !isRecordOnly(a);

/** What a settled deposit paid out in its own currency, when entry `t` on account `a` is where the money arrived
 *  in another one. Only while the entry still says what the sale recorded: an entry edited since then converts at
 *  the day's rate like any other income, as it does in the same currency. */
export function depositMoney(t: Transaction, a: Pick<Account, "id" | "currency">, settled: ReadonlyMap<ID, SettlementCredit> | undefined): SettlementCredit | undefined {
  const credit = t.type === "income" && t.accountId === a.id ? settled?.get(t.id) : undefined;
  return credit && credit.received.amount === t.amount && credit.received.currency === (t.currency ?? a.currency) ? credit : undefined;
}

/** Each included account's native cashflows, exactly as `totalReturn` converts them. The past-rate
 *  planner (fx-history `accountRatePoints`) reads the same flows, so the dates and currencies it
 *  fetches can't drift from the ones converted here. */
export function accountReturnFlows(
  accounts: Account[],
  transactions: Transaction[],
  fxAt: (date: string) => FxTable,
  asOf: string,
  balances?: Map<ID, number>,
  /** Entries a settled deposit's money arrived as in another currency, with that money in the
   *  deposit's currency (`settlementCredits`): converted as that, so the credit cancels the
   *  deposit's sale in the home currency, the same way a transfer's two sides cancel. */
  settled?: ReadonlyMap<ID, SettlementCredit>,
  /** Linked holdings' movements (cash-link `cashMovements`), the same ones `balances` counts.
   *  Each is a flow of the account, and the holding's own flow is its mirror, so money moved
   *  between a holding and its account cancels in the total return. */
  movements?: readonly CashMovement[],
): AccountFlows[] {
  // Terminal native balances (incl. read-time interest) for every account, crediting
  // cross-currency transfers at their own date's rate (fxAt) — matching the per-flow
  // conversion below, so terminal and flows agree. Reuse the caller's map when given.
  const balNow = balances ?? accountBalances(accounts, transactions, fxAt, asOf, movements);
  const moved = new Map<ID, CashMovement[]>();
  for (const m of movements ?? []) {
    const arr = moved.get(m.accountId);
    if (arr) arr.push(m);
    else moved.set(m.accountId, [m]);
  }
  const out: AccountFlows[] = [];
  const byId = new Map(accounts.map((x) => [x.id, x]));
  // Group each transaction under every account it touches (source + destination,
  // deduped so a self-transfer isn't counted twice).
  const touching = new Map<ID, Transaction[]>();
  const add = (accId: ID, t: Transaction): void => {
    const arr = touching.get(accId);
    if (arr) arr.push(t);
    else touching.set(accId, [t]);
  };
  for (const t of transactions) {
    add(t.accountId, t);
    if (t.transferToAccountId && t.transferToAccountId !== t.accountId) add(t.transferToAccountId, t);
  }

  for (const a of accounts) {
    if (!inReturn(a)) continue;
    const txns = touching.get(a.id) ?? [];
    const mine = moved.get(a.id) ?? [];
    const terminal = balNow.get(a.id) ?? 0;
    if (terminal === 0 && txns.length === 0 && mine.length === 0 && !a.openingBalance) continue; // empty account

    // Native cashflows: cashflow = −(balance effect). Opening balance + contributions
    // negative; withdrawals positive; terminal value positive.
    let earliest: string | undefined;
    for (const t of txns) if (earliest === undefined || t.date < earliest) earliest = t.date;
    for (const m of mine) if (earliest === undefined || m.date < earliest) earliest = m.date;
    const openDate = a.openingBalanceDate ?? earliest ?? asOf;
    // Each flow in the account's currency, unless `via` says to convert it as another amount: the
    // arriving side of a transfer from another INCLUDED account is converted as minus the leaving
    // side, in the leaving side's currency, so an internal transfer cancels exactly in the home
    // currency whatever rate credited it (an unrecorded target amount, a prefill from today's
    // rate). Converted separately, a mismatch between the two read as a gain or loss that never
    // happened.
    const native: AccountFlow[] = [];
    if (a.openingBalance) native.push({ date: openDate, amount: -a.openingBalance });
    for (const t of txns) {
      // Mirror accountBalances' all-or-nothing transfer skip so the flows agree with
      // the terminal: a transfer with a missing endpoint (or an unconvertible
      // cross-currency leg) isn't in the balance, so it must not create a phantom
      // cashflow here (which would otherwise poison the whole XIRR).
      if (t.type === "transfer") {
        const toId = t.transferToAccountId;
        if (!toId || !byId.has(t.accountId)) continue;
        const dest = byId.get(toId);
        if (!dest || transferCredit(t, dest, fxAt(t.date)) === null) continue;
      }
      const delta = accountTxnDelta(t, a, fxAt(t.date));
      if (delta === 0) continue;
      const src = t.type === "transfer" && t.transferToAccountId === a.id && t.accountId !== a.id ? byId.get(t.accountId) : undefined;
      // Only when the leaving side can be converted at all: a currency with no rate anywhere would
      // otherwise take this account out of the return with it.
      const table = fxAt(t.date);
      const fromDeposit = depositMoney(t, a, settled);
      const via =
        src && inReturn(src)
          ? { amount: -t.amount, currency: src.currency }
          : fromDeposit
            ? { amount: -fromDeposit.amount, currency: fromDeposit.currency }
            : undefined;
      native.push(
        via && tryConvert(via, table.base, table) !== null ? { date: t.date, amount: -delta, via } : { date: t.date, amount: -delta },
      );
    }
    for (const m of mine) native.push({ date: m.date, amount: -m.amount });
    native.push({ date: asOf, amount: terminal });
    // Contributes nothing (empty / excluded-only / washed to zero) → skip so it
    // neither adds a stray zero flow nor inflates `included`.
    if (native.every((cf) => cf.amount === 0)) continue;
    out.push({ account: a, flows: native, terminal });
  }
  return out;
}

/**
 * Personal money-weighted rate of return on ALL assets (ex-liabilities): the
 * holding cashflows (reused from `holdingReturnFlows`) PLUS each non-liability
 * account's cashflows: money added (income / opening balance / transfer-in) is a
 * contribution (outflow), money removed (expense / transfer-out) a distribution
 * (inflow), and the current balance (incl. read-time interest) a final inflow at
 * `asOf`. One XIRR over the whole series.
 *
 * The account cashflow at each event is the NEGATIVE of its balance effect
 * (`accountTxnDelta`), so a savings account's series collapses to
 * (contributions − withdrawals + interest): its contribution to the return is
 * exactly its interest, a 0% cash account contributes 0 (a drag), and an internal
 * transfer between two included accounts cancels. An account whose currency lacks a
 * rate at some cashflow date is skipped whole (like a holding), never folded in
 * with dropped flows.
 */
export function totalReturn(
  holdings: Holding[],
  eventsByHolding: Map<string, HoldingEvent[]>,
  accounts: Account[],
  transactions: Transaction[],
  base: CurrencyCode,
  fxAt: (date: string) => FxTable,
  asOf: string,
  /** The per-account terminal balances the caller already computed with the SAME
   *  `fxAt`/`asOf` (e.g. the dashboard's `balances`). Passing it avoids a second
   *  full transaction scan + interest pass. Recomputed when omitted. */
  balances?: Map<ID, number>,
  /** How to convert each cashflow into `base`: a lookup with real past rates (fx-history) and
   *  whether a conversion was exact. Kept apart from `fxAt` on purpose: `fxAt` also credits
   *  cross-currency transfers and must match `balances`, which net worth shares. */
  convert?: { fxAt: (date: string) => FxTable; exact?: RateExact },
  /** The account flows the caller already built with `accountReturnFlows` and the SAME
   *  accounts, transactions, `fxAt`, `asOf` and balances (the dashboard shares them with the
   *  past-rate planner). Built here when omitted. */
  prebuiltFlows?: AccountFlows[],
  /** The holdings' `holdingNativeFlows`, when the caller already built them. */
  prebuiltHoldings?: NativeHoldingFlows,
  /** Linked holdings' movements, the same ones `balances` counts (cash-link `cashMovements`). */
  movements?: readonly CashMovement[],
): TotalReturn {
  const toBaseAt = convert?.fxAt ?? fxAt;
  const exact = convert?.exact;
  const h = holdingReturnFlows(holdings, eventsByHolding, base, toBaseAt, asOf, exact, prebuiltHoldings);
  const flows: Cashflow[] = [...h.flows];
  let value = h.value;
  let included = h.included;
  let approximate = h.approximate;
  const noRate: Account[] = [];

  const accFlowsList =
    prebuiltFlows ?? accountReturnFlows(accounts, transactions, fxAt, asOf, balances, settlementCredits(holdings, eventsByHolding), movements);
  for (const { account: a, flows: native, terminal } of accFlowsList) {
    // Convert each to base at its date; skip the WHOLE account if any is unconvertible.
    const accFlows: Cashflow[] = [];
    let convertible = true;
    for (const cf of native) {
      const b = tryConvert(convertedAmount(cf, a), base, toBaseAt(String(cf.date)));
      if (b === null || !Number.isFinite(b)) {
        convertible = false;
        break;
      }
      accFlows.push({ date: cf.date, amount: b });
    }
    if (!convertible) {
      noRate.push(a);
      continue;
    }

    for (const f of accFlows) flows.push(f); // not push(...accFlows): too many arguments for a long ledger (BUG-84)
    const termBase = tryConvert({ amount: terminal, currency: a.currency }, base, toBaseAt(asOf));
    if (termBase !== null && Number.isFinite(termBase)) value += termBase;
    included++;
    if (exact && usedFallbackRate(native.map((cf) => ({ date: cf.date, ...convertedAmount(cf, a) })), base, asOf, exact)) {
      approximate++;
    }
  }

  return { xirr: flows.length >= 2 ? xirr(flows) : null, value, included, approximate, noRate: { holdings: h.noRate, accounts: noRate } };
}
