// Read-only bridge from the Portfolio tab to the retirement calculator.
//
// The Portfolio keeps its data in its own IndexedDB database and exposes no
// API outside its component tree, and it must not be modified.  So this
// module (1) opens that database strictly read-only (never creating or
// upgrading it, closing the connection immediately), and (2) values the
// holdings and account balances with the Portfolio's own pure functions (the
// same ones its Dashboard uses), grouping them into retirement buckets.
// Nothing here writes anywhere.

import {
  currentHoldingValue,
  dataQuality,
  holdingCashflows,
  holdingPnl,
  overtakenReading,
  usedFallbackRate,
} from "../features/portfolio/domain/holdings";
import { lastKnown, listedCurrencies, tableNow } from "../features/portfolio/domain/known-rates";
import { rateIsExact, snapshotDates, snapshotsUpTo, sortedByDate, withRateHistory, type RateHistory } from "../features/portfolio/domain/fx-history";
import { loadRateCache } from "../features/portfolio/services/fx-history-service";
import { daysBetweenIso } from "../lib/util/date";
import { xirr, type Cashflow } from "../lib/money/xirr";
import { accountBalances } from "../features/portfolio/domain/networth";
import { cashMovements, withPayoutOrAccrual } from "../features/portfolio/domain/cash-link";
import { isLentAccount } from "../features/portfolio/domain/lent";
import { Collections, DB_NAME } from "../features/portfolio/model/schema";
import {
  SHARED,
  type Account,
  type AccountType,
  type AppSettings,
  type AssetClass,
  type FxRateSnapshot,
  type Holding,
  type HoldingEvent,
  type Person,
  type Transaction,
} from "../features/portfolio/model/types";
import { makeFxAt } from "../features/portfolio/ui/helpers";
import { tryConvert, type FxTable } from "../lib/money/currency";
import { compoundValue, effectiveRatePct, type Compounding } from "../lib/money/interest";
import { settingOn, storedSchedule } from "../features/portfolio/domain/interest-terms";
import { clampNum, finiteOr } from "./retirement";

export interface PortfolioSnapshot {
  holdings: Holding[];
  holdingEvents: HoldingEvent[];
  people: Person[];
  fxRates: FxRateSnapshot[];
  settings?: AppSettings;
  // Optional so older callers (and tests) without accounts still work.
  accounts?: Account[];
  transactions?: Transaction[];
  // Past exchange rates the Portfolio fetched for its returns (its rate
  // cache), per date and currency per 1 USD.  Optional: without them a past
  // date uses the nearest cached snapshot, as the Portfolio does.
  rateHistory?: RateHistory;
}

// "bank": balances of bank accounts, and of cash and brokerage accounts
// with an interest rate, kept apart from invested holdings so an emergency
// fund is easy to leave out.  "idlecash": cash in hand and brokerage cash
// with no rate set, which earns nothing.
export type ImportGroupKey = AssetClass | "fd" | "bank" | "idlecash";

// Which import group an account's positive balance belongs to.  Credit cards
// and loans are debts, not retirement money, so they're left out (null).
// Cash and brokerage accounts with no interest rate go to "idlecash"
// instead (see `accountGroup`).
// Every account type is listed, so a new type in the Portfolio is a compile
// error here until someone decides where it goes.
const ACCOUNT_GROUP: Record<AccountType, ImportGroupKey | null> = {
  bank: "bank",
  cash: "bank",
  brokerage: "bank",
  fd: "fd",
  crypto: "crypto",
  realestate: "realestate",
  creditcard: null,
  liability: null,
};

export interface ImportGroup {
  key: ImportGroupKey;
  label: string;
  amount: number; // INR
  // Names of the holdings and accounts in the group.
  items: string[];
  // Suggested long-run return after tax and volatility for the bucket.
  suggestedReturn: number;
  suggestedVolatility: number;
  // Real estate is usually not money you draw on in retirement.
  includeByDefault: boolean;
  // Items of an interest group with no rate set in Portfolio, which count at
  // the group's assumed rate (bank group only).
  assumedRate?: string[];
  // Market groups: what the group's holdings actually returned (see
  // `ActualReturn`).  Absent when no holding has a known cost or it can't be
  // worked out.
  actual?: ActualReturn;
}

// The money-weighted yearly return (XIRR, before tax) of a market group's
// holdings with a known cost: every buy, sale and dividend and today's value,
// each converted to INR at its own date.
export interface ActualReturn {
  ratePct: number; // % a year, 1 decimal
  years: number; // from the first buy to today
  // How long the money has been invested, on average, weighted by amount: a
  // small buy years ago and a large one last month average out at about a
  // month. Money taken out (a sale, a payout) counts against it for as long as
  // it has been out, so a holding sold years ago and bought again last month
  // doesn't read as invested all along. Below 0 when more came out earlier.
  avgYears: number;
  coveredPct: number; // share of the group's value with a known cost, 0 to 100
  // A past exchange rate was missing and the nearest one was used.
  approximate: boolean;
  // It became the suggested return (enough history and coverage); otherwise
  // `whyNot` says why the long-run figure was kept.
  used: boolean;
  whyNot?: string;
  // The long-run figure the group suggests otherwise (% a year).
  longRunPct: number;
}

// When an actual return becomes the suggestion: at least this much history,
// the money in it this long on average, this share of the group's value with
// a known cost, and a figure inside the band a long plan can sensibly assume.
export const ACTUAL_MIN_YEARS = 5;
export const ACTUAL_MIN_AVG_YEARS = 3;
export const ACTUAL_MIN_COVERED_PCT = 80;
export const ACTUAL_BAND_PCT = { min: -5, max: 30 };

export interface ImportPreview {
  groups: ImportGroup[];
  // Holdings and accounts that couldn't be valued (no current value, no FX
  // rate, or an account type this calculator doesn't know).
  skipped: { name: string; reason: string }[];
  // People to offer in the owner filter: everyone active, plus archived
  // people who still own something with a value or that was left out (their
  // money would otherwise be in no owner view), plus "Unknown" for an owner
  // id that isn't in the people list.
  people: { id: string; name: string; archived?: boolean }[];
}

// Owner filter: "all", "shared", or a person id.
export type OwnerFilter = string;

// Listed in the order the groups are shown.  `ret` is the suggested return
// (% a year); for FD and bank groups it is the rate assumed for anything
// without an interest rate in Portfolio, before tax.
// `short` names a market group in "Your equity: 10.2% a year"; only market
// groups (priced holdings) have one, and only they get an actual return.
const GROUP_INFO: Record<
  ImportGroupKey,
  { label: string; ret: number; vol: number; include: boolean; short?: string }
> = {
  equity: { label: "Equity (shares & equity funds)", ret: 11, vol: 16, include: true, short: "equity" },
  debt: { label: "Debt funds & bonds", ret: 6.5, vol: 3, include: true, short: "debt funds" },
  fd: { label: "Fixed deposits", ret: 6, vol: 0, include: true },
  bank: { label: "Bank & cash accounts", ret: 3, vol: 0, include: true },
  idlecash: { label: "Cash earning nothing", ret: 0, vol: 0, include: true },
  cash: { label: "Cash-type holdings (liquid funds etc.)", ret: 3.5, vol: 0.5, include: true, short: "liquid funds" },
  gold: { label: "Gold", ret: 8, vol: 15, include: true, short: "gold" },
  crypto: { label: "Crypto", ret: 12, vol: 60, include: true, short: "crypto" },
  other: { label: "Other investments", ret: 8, vol: 10, include: true, short: "other investments" },
  realestate: { label: "Real estate", ret: 6, vol: 10, include: false },
};

// "Your equity" and so on, for the preview line; undefined for groups with
// no actual return.
export const groupShortName = (key: ImportGroupKey): string | undefined => GROUP_INFO[key].short;

// Derived, so a group can't be added to GROUP_INFO and then never shown.
const GROUP_ORDER = Object.keys(GROUP_INFO) as ImportGroupKey[];

// Groups whose suggested return is the interest they earn, after tax.
const INTEREST_GROUPS: ReadonlySet<ImportGroupKey> = new Set<ImportGroupKey>(["fd", "bank"]);

// Account types whose money earns nothing unless an interest rate is set
// (the Portfolio can't store a 0% rate): cash in hand and brokerage cash.
// Without a rate they go to "idlecash"; with one, to "bank" at that rate.
const EARNS_ONLY_WITH_A_RATE: ReadonlySet<AccountType> = new Set<AccountType>(["cash", "brokerage"]);

// The import group of an account with a positive balance.
const accountGroup = (a: Account): ImportGroupKey | null | undefined =>
  EARNS_ONLY_WITH_A_RATE.has(a.type) && !a.interest ? "idlecash" : ACCOUNT_GROUP[a.type];

// The assumed rates (% a year, before tax), for the help text.
export const ASSUMED_INTEREST = {
  bank: GROUP_INFO.bank.ret,
  fd: GROUP_INFO.fd.ret,
};

// The tax rate (%) actually applied to interest: 0 to 100, anything that
// isn't a number counts as 0.
export const clampTaxRate = (pct: number): number => clampNum(finiteOr(pct, 0), 0, 100);

// The yearly growth a nominal interest rate gives once compounding is
// counted (7% compounded quarterly grows 7.19% a year), using the
// Portfolio's own interest maths over one 365-day year.  The calculator's
// returns are yearly growth rates, so this is what it needs.  A non-number
// rate gives undefined (treated as unknown).
/** The rate an interest account's balance earns today, before compounding: its single rate,
 *  or for tiered bands the interest they pay on `balance` divided by it (4.6% for 30L on
 *  1L at 3%, 1L to 25L at 5%, above at 3%, each rate on its own part). */
const rateToday = (a: Account, balance: number, asOf: string): number => {
  const s = storedSchedule(a);
  // No usable terms (a NaN rate in a hand-edited backup): NaN, which counts as unknown.
  return s ? effectiveRatePct(balance, settingOn(s, asOf)) : Number.NaN;
};

const effectiveAnnualPct = (ratePct: number, compounding: Compounding): number | undefined =>
  Number.isFinite(ratePct)
    ? (compoundValue(1, ratePct, compounding, "2001-01-01", "2002-01-01") - 1) * 100
    : undefined;

// The Portfolio's FX table: newest cached snapshot, the last known rate of a
// currency it lacks, and the user's manual overrides (same rule as its store).
const portfolioFx = (snapshot: PortfolioSnapshot): FxTable => {
  const listed = listedCurrencies(snapshot.accounts ?? [], snapshot.holdings);
  const kept = lastKnown(sortedByDate(snapshot.fxRates), listed);
  return tableNow(snapshot.fxRates, kept, listed, snapshot.settings?.fxOverrides ?? {});
};

const QUALITY_REASON: Record<string, string> = {
  "needs-valuation": "no up-to-date value in Portfolio (refresh prices or add a valuation)",
};

// Pure: value every active holding and every account with money (owned by
// `owner`) in INR and group them.  Each holding and account counts in full
// for its owner as set in the Portfolio.  Interest earned by FDs and bank
// accounts is taxed every year at your income-tax rate, so their suggested
// return is the yearly interest (compounding included) after
// `interestTaxRate` (%), matching the after-tax returns the calculator asks
// for.
export function buildImportPreview(
  snapshot: PortfolioSnapshot,
  owner: OwnerFilter,
  asOf: string,
  interestTaxRate = 0,
): ImportPreview {
  const afterTax = 1 - clampTaxRate(interestTaxRate) / 100;
  snapshot = { ...snapshot, fxRates: snapshotsUpTo(snapshot.fxRates, asOf) };
  const fx = portfolioFx(snapshot);
  const eventsByHolding = new Map<string, HoldingEvent[]>();
  for (const e of snapshot.holdingEvents) {
    const list = eventsByHolding.get(e.holdingId);
    if (list) list.push(e);
    else eventsByHolding.set(e.holdingId, [e]);
  }
  // "Name · Owner" (two people's "HDFC" accounts would otherwise read
  // "HDFC, HDFC").  Same wording as the Portfolio's `ownerLabel`, which needs
  // its whole store state rather than a snapshot.
  const ownerName = (id: string) =>
    id === SHARED ? "Shared" : (snapshot.people.find((p) => p.id === id)?.name ?? "Unknown");
  const label = (name: string, ownerId: string) => `${name} · ${ownerName(ownerId)}`;
  // Everyone who owns something that has a value or was left out, whatever
  // `owner` is: the owner list is built from this.  Everything is valued for
  // every owner, and only then filtered, so this can't drift from what each
  // owner's view shows.
  const owners = new Set<string>();
  const mine = (ownerId: string) => {
    owners.add(ownerId);
    return owner === "all" || ownerId === owner;
  };
  // Past-date rates for actual returns: the cached snapshots plus the
  // Portfolio's fetched past rates, the same lookup its returns use.
  const pastFx = withRateHistory(
    makeFxAt(snapshot.fxRates, fx.base, fx, asOf),
    snapshot.rateHistory ?? {},
    fx.base,
    snapshotDates(snapshot.fxRates),
    asOf,
  );
  const exact = (date: string, ccy: string) =>
    rateIsExact(snapshot.rateHistory ?? {}, snapshotDates(snapshot.fxRates), date, ccy, snapshot.fxRates);
  // Per market group: the INR flows of holdings with a known cost.
  const actualFlows = new Map<ImportGroupKey, { flows: Cashflow[]; covered: number; first: string; approximate: boolean; putIn: number; putInYears: number }>();
  const groups = new Map<ImportGroupKey, ImportGroup & { rateWeight: number; ratedAmount: number }>();
  const skipped: ImportPreview["skipped"] = [];
  // Add `inr` to a group; `ratePct` (FD or savings interest) feeds the
  // value-weighted suggested return for FD and bank groups.
  const addTo = (key: ImportGroupKey, name: string, inr: number, ratePct?: number) => {
    const info = GROUP_INFO[key];
    const g =
      groups.get(key) ??
      {
        key,
        label: info.label,
        amount: 0,
        items: [],
        suggestedReturn: info.ret,
        suggestedVolatility: info.vol,
        includeByDefault: info.include,
        ...(key === "bank" ? { assumedRate: [] as string[] } : {}),
        rateWeight: 0,
        ratedAmount: 0,
      };
    g.amount += inr;
    g.items.push(name);
    if (ratePct !== undefined && Number.isFinite(ratePct)) {
      g.rateWeight += inr * ratePct;
      g.ratedAmount += inr;
    }
    groups.set(key, g);
  };
  for (const h of snapshot.holdings) {
    if (h.archived) continue;
    // Grown to `asOf`, or read as sold once paid into its account at maturity (the account's
    // balance below has that money).
    const events = withPayoutOrAccrual(h, eventsByHolding.get(h.id) ?? [], snapshot.accounts ?? [], asOf);
    const native = currentHoldingValue(events);
    if (native === null) {
      const q = dataQuality(events);
      // A closed position (everything sold) simply isn't held any more.
      if (q === "needs-valuation" && mine(h.personId)) {
        skipped.push({ name: label(h.name, h.personId), reason: QUALITY_REASON[q] });
      }
      continue;
    }
    // Nothing to import (checked before the exchange rate, so a worthless
    // holding is never reported as left out).
    if (!(native > 0) || !Number.isFinite(native)) continue;
    const inr = tryConvert({ amount: native, currency: h.currency }, "INR", fx);
    if (inr === null) {
      if (mine(h.personId)) {
        skipped.push({ name: label(h.name, h.personId), reason: `no ${h.currency}→INR exchange rate in Portfolio yet` });
      }
      continue;
    }
    if (!(inr > 0) || !Number.isFinite(inr)) continue;
    if (!mine(h.personId)) continue;
    // An asset class this version doesn't know yet goes to "Other" rather
    // than being dropped.
    const key: ImportGroupKey = h.fd
      ? "fd"
      : Object.prototype.hasOwnProperty.call(GROUP_INFO, h.assetClass)
        ? h.assetClass
        : "other";
    // FDs: suggest the value-weighted interest rate they actually earn.  An
    // FD that pays its interest out doesn't compound.
    const fdRate = h.fd
      ? effectiveAnnualPct(h.fd.ratePct, h.incomeMode === "payout" ? "simple" : h.fd.compounding)
      : undefined;
    addTo(key, label(h.name, h.personId), inr, fdRate);
    // A market holding with a known cost adds its flows to the group's actual
    // return; one with none (a wallet tracked by value) leaves that part of
    // the group uncovered, and so does a wallet's reading from before a later
    // buy or sale.
    if (GROUP_INFO[key].short !== undefined && holdingPnl(events).invested > 0 && !overtakenReading(events)) {
      const flows: Cashflow[] = [];
      for (const cf of holdingCashflows(events, { asOf })) {
        const date = String(cf.date);
        const v = tryConvert({ amount: cf.amount, currency: h.currency }, "INR", pastFx(date));
        if (v === null || !Number.isFinite(v)) {
          flows.length = 0;
          break;
        }
        flows.push({ date, amount: v });
      }
      if (flows.length >= 2) {
        const a = actualFlows.get(key) ?? { flows: [], covered: 0, first: asOf, approximate: false, putIn: 0, putInYears: 0 };
        for (const f of flows) a.flows.push(f); // not push(...flows): too many arguments for a long history (BUG-84)
        a.covered += inr;
        for (const f of flows) {
          if (String(f.date) < a.first) a.first = String(f.date);
          // Money in adds its amount times its age; money out takes its own off. Today's value is
          // 0 years old, so it adds nothing.
          a.putInYears -= f.amount * (Math.max(0, daysBetweenIso(String(f.date), asOf)) / 365.25);
          if (f.amount < 0) a.putIn -= f.amount;
        }
        // A flow of 0 converts nothing, so its date needs no rate.
        if (usedFallbackRate(flows.filter((f) => f.amount !== 0).map((f) => ({ ...f, amount: 1, currency: h.currency })), "INR", asOf, exact)) a.approximate = true;
        actualFlows.set(key, a);
      }
    }
  }

  // Account balances, computed exactly as the Portfolio's Dashboard does
  // (opening balance + transactions + read-time savings interest).  Each
  // account counts in full for its owner, like holdings.  (Splitting by who
  // made each transaction doesn't work for this: the Portfolio files every
  // transfer as "shared", so a person's own transfers would be stranded
  // under "shared".)  Archived accounts that still hold money are included,
  // as the Portfolio's Dashboard includes them.
  const accounts = snapshot.accounts ?? [];
  if (accounts.length > 0) {
    const fxAt = makeFxAt(snapshot.fxRates, fx.base, fx, asOf);
    // Linked holdings' buys, sales and payouts move their accounts' cash, as in the Portfolio.
    const moved = cashMovements(snapshot.holdings, snapshot.holdingEvents, accounts, asOf);
    const balances = accountBalances(accounts, snapshot.transactions ?? [], fxAt, asOf, moved);
    for (const a of accounts) {
      const key: ImportGroupKey | null | undefined = accountGroup(a);
      if (key === null) continue; // credit card or loan
      const native = balances.get(a.id) ?? 0;
      if (isLentAccount(a)) {
        // Money lent to someone, counted in net worth or kept as a record only: either way it
        // isn't there to retire on.
        if (Number.isFinite(native) && Math.abs(native) >= 0.005 && mine(a.personId)) {
          const who = a.lentTo?.trim();
          skipped.push({
            name: label(a.name, a.personId),
            reason:
              native > 0
                ? `it is money lent to ${who}, owed to you rather than money to retire on`
                : `it is money lent to ${who}, paid back ${a.currency} ${(-native).toFixed(2)} more than lent, and not money to retire on`,
          });
        }
        continue;
      }
      if (Number.isFinite(native) && native <= -0.005 && key !== undefined && mine(a.personId)) {
        // Below zero, often a linked holding's buy with no money recorded coming in: say so rather
        // than drop it quietly (only money held counts here).
        skipped.push({
          name: label(a.name, a.personId),
          reason: `its balance is below zero (${a.currency} ${native.toFixed(2)}), so it isn't counted: check its entries and any investment trades linked to it`,
        });
        continue;
      }
      if (!(native > 0) || !Number.isFinite(native)) continue;
      if (key === undefined) {
        // A type from a newer Portfolio version: say so rather than drop it.
        if (mine(a.personId)) {
          skipped.push({
            name: label(a.name, a.personId),
            reason: `account type "${a.type}" isn't supported by this calculator yet`,
          });
        }
        continue;
      }
      const inr = tryConvert({ amount: native, currency: a.currency }, "INR", fx);
      if (inr === null) {
        if (mine(a.personId)) {
          skipped.push({ name: label(a.name, a.personId), reason: `no ${a.currency}→INR exchange rate in Portfolio yet` });
        }
        continue;
      }
      if (!mine(a.personId)) continue;
      const ratePct =
        INTEREST_GROUPS.has(key) && a.interest ? effectiveAnnualPct(rateToday(a, native, asOf), a.interest.frequency) : undefined;
      const name = label(a.name, a.personId);
      addTo(key, name, inr, ratePct);
      // A bank account with no rate counts at the group's assumed rate: the preview says so.
      if (key === "bank" && !a.interest) groups.get(key)!.assumedRate!.push(name);
    }
  }
  const out: ImportGroup[] = [];
  for (const key of GROUP_ORDER) {
    const g = groups.get(key);
    if (!g) continue;
    const { rateWeight, ratedAmount, ...group } = g;
    // Interest-bearing groups suggest the value-weighted rate actually
    // earned (anything without a known rate counts at the group default),
    // after income tax on the interest.
    const a = actualFlows.get(key);
    const r = a ? xirr(a.flows) : null;
    if (a && r !== null && Number.isFinite(r)) {
      const ratePct = Math.round(r * 1000) / 10;
      const years = Math.max(0, daysBetweenIso(a.first, asOf)) / 365.25;
      const avgYears = a.putIn > 0 ? a.putInYears / a.putIn : 0;
      const coveredPct = Math.min(100, (a.covered / g.amount) * 100);
      // Figures are floored, so one just short of a threshold never reads as
      // meeting it ("only 79%", not "only 80%").
      const whyNot =
        years < ACTUAL_MIN_YEARS
          ? `only ${yearsText(years)} of history; it takes about ${ACTUAL_MIN_YEARS} for a fair figure`
          : avgYears < ACTUAL_MIN_AVG_YEARS
            ? `${
                avgYears >= 1 / 12
                  ? `the money has been invested for about ${yearsText(avgYears)} on average, counting what was taken out`
                  : avgYears > 0
                    ? "the money has been invested for under a month on average, counting what was taken out"
                    : "more was taken out than stayed in, counting how long each was invested"
              }; it takes about ${ACTUAL_MIN_AVG_YEARS} years on average for a fair figure`
            : coveredPct < ACTUAL_MIN_COVERED_PCT
              ? `only ${Math.floor(coveredPct)}% of this group's value has a known cost`
              : ratePct < ACTUAL_BAND_PCT.min || ratePct > ACTUAL_BAND_PCT.max
                ? `${ratePct}% a year is too far from what a long plan can count on`
                : undefined;
      group.actual = {
        ratePct,
        years,
        avgYears,
        coveredPct,
        approximate: a.approximate,
        used: whyNot === undefined,
        ...(whyNot ? { whyNot } : {}),
        longRunPct: GROUP_INFO[key].ret,
      };
      if (whyNot === undefined) group.suggestedReturn = ratePct;
    }
    if (INTEREST_GROUPS.has(key)) {
      const blended = (rateWeight + (g.amount - ratedAmount) * GROUP_INFO[key].ret) / g.amount;
      // An absurd stored rate can overflow; fall back to the group default.
      const rate = Number.isFinite(blended) ? blended : GROUP_INFO[key].ret;
      group.suggestedReturn = Math.round(rate * afterTax * 10) / 10;
    }
    out.push(group);
  }
  const known = new Set(snapshot.people.map((p) => p.id));
  return {
    groups: out,
    skipped,
    people: [
      ...snapshot.people
        .filter((p) => !p.archived || owners.has(p.id))
        .map((p) => ({ id: p.id, name: p.name, ...(p.archived ? { archived: true } : {}) })),
      // An owner id missing from the people list (shouldn't happen: the
      // Portfolio won't delete a person who still owns things), so that
      // money still has an owner view.
      ...[...owners]
        .filter((id) => id !== SHARED && !known.has(id))
        .map((id) => ({ id, name: ownerName(id) })),
    ],
  };
}

// "6 years", "1 year", "8 months": how long an actual return covers. Whole
// units, rounded down, so 4.99 years reads "4 years" next to "about 5".
export const yearsText = (years: number): string => {
  if (years < 1) {
    const months = Math.max(1, Math.floor(years * 12));
    return months === 1 ? "1 month" : `${months} months`;
  }
  const y = Math.floor(years);
  return y === 1 ? "1 year" : `${y} years`;
};

const request = <T,>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

// Browser-only, strictly read-only.  Resolves null when the Portfolio has no
// data on this device.  Never creates or upgrades the database: it is opened
// without a version (so an existing one is used as-is), an open that would
// create it is aborted, and the connection is closed straight after one
// read-only transaction (and earlier if the Portfolio needs to upgrade).
export async function readPortfolioSnapshot(): Promise<PortfolioSnapshot | null> {
  if (typeof indexedDB === "undefined") return null;
  if (typeof indexedDB.databases === "function") {
    const dbs = await indexedDB.databases();
    if (!dbs.some((d) => d.name === DB_NAME)) return null;
  }
  const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      // Only fires when the database doesn't exist yet: don't create it.
      req.transaction?.abort();
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      if (req.error?.name === "AbortError") resolve(null);
      else reject(req.error);
    };
  });
  if (!db) return null;
  db.onversionchange = () => db.close();
  try {
    const wanted = [
      Collections.holdings,
      Collections.holdingEvents,
      Collections.people,
      Collections.fxRates,
      Collections.settings,
      Collections.accounts,
      Collections.transactions,
    ];
    if (!db.objectStoreNames.contains(Collections.holdings) && !db.objectStoreNames.contains(Collections.accounts)) {
      return null;
    }
    const present = wanted.filter((n) => db.objectStoreNames.contains(n));
    const tx = db.transaction(present, "readonly");
    const all = <T,>(name: string): Promise<T[]> =>
      present.includes(name as (typeof wanted)[number])
        ? request(tx.objectStore(name).getAll() as IDBRequest<T[]>)
        : Promise.resolve([]);
    const [holdings, holdingEvents, people, fxRates, settingsRows, accounts, transactions] =
      await Promise.all([
        all<Holding>(Collections.holdings),
        all<HoldingEvent>(Collections.holdingEvents),
        all<Person>(Collections.people),
        all<FxRateSnapshot>(Collections.fxRates),
        all<AppSettings>(Collections.settings),
        all<Account>(Collections.accounts),
        all<Transaction>(Collections.transactions),
      ]);
    // The Portfolio's fetched past rates live in this browser's storage; read
    // only (loadRateCache never writes).
    const rateHistory = loadRateCache().rates;
    return { holdings, holdingEvents, people, fxRates, settings: settingsRows[0], accounts, transactions, rateHistory };
  } finally {
    db.close();
  }
}
