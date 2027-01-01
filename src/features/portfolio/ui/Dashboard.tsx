// Dashboard. Everything is COLLAPSED by default and computed lazily: the heavy
// transaction/holding scans run only when you open a section (so the default
// load is O(1)). Net-worth-derived sections (net worth, allocation, by-account,
// holdings) share ONE scan; the monthly trend and the category breakdown each
// scan only when opened. Net-worth figures hide behind an eye (privacy); charts
// expand with a chevron. Charts show values on hover, or on a tap on a phone.

import { useMemo, useState } from "react";
import { formatCompactMoney, formatDate, formatMoney, formatMoneyExact, formatPercent, monthKey, todayIso, withoutResidue } from "../../../lib/util/format";
import { useNavigate } from "./navigation";
import { tryConvert } from "../../../lib/money/currency";
import { withAutoPayout } from "../domain/cash-link";
import { maturityToRecord } from "../domain/fd-settle";
import { exposureOwners, exposureParts, exposureRows, UNASSIGNED, type ExposureKind } from "../domain/exposure";
import { balanceChecks, sureDoubles, type BalanceCheck } from "../domain/balance-checks";
import { accountReturnFlows, netWorth, totalReturn, type AccountFlows } from "../domain/networth";
import { historyPoints, historyRatePoints, monthEnds } from "../domain/networth-history";
import { currentHoldingValue, dataQuality, fdMaturityWatch, holdingNativeFlows, holdingXirr, portfolioReturn, settlementCredits, withFdAccrual, type NativeHoldingFlows, type PortfolioReturn } from "../domain/holdings";
import { isRecordOnly } from "../domain/lent";
import { listedNames } from "./merge-figures";
import { UI } from "../../../config";
import { categoryTotals, flowSummary, monthlyTotals, type CategoryTotal } from "../domain/transactions";
import { creditedInterest, interestInYear, interestYears, withInterest, yearChoices } from "../domain/account-view";
import type { InterestCredit } from "../../../lib/money/interest";
import { accountRatePoints, holdingRatePoints, monthEndRates, type RateHistory } from "../domain/fx-history";
import { returnsFx, useRateHistory } from "./useRateHistory";
import type { PortfolioState } from "../state/store";
import type { AssetClass, Transaction } from "../model/types";
import { usePortfolio } from "../state/context";
import { ApproxRatesNote, Badge, BarTrend, Button, Donut, EmptyState, LeftOutNote, OWN_DAY_HELP, RevealCard, Select, StatCard } from "./components";
import {
  accountLabel,
  accountLabelById,
  approxSub,
  displayFx,
  fdMaturityStatus,
  keptRates,
  entryNameIn,
  ownDayRates,
  ownerLabel,
  PALETTE,
  toPutRight,
  QUALITY_LABEL,
  QUALITY_TONE,
  holdingValuesToday,
  scanBalances,
  NO_RETURN_NOTE,
  XIRR_HELP,
} from "./helpers";
import { forgetKept, HOLDINGS_LIST_KEYS, useKeptState } from "./screen-memory";
import { NetWorthHistory } from "./NetWorthHistory";
import { OwedQuestions } from "./OwedQuestion";
import { usePriceNews } from "./price-news";
import { useWalletDoubts } from "./wallet-doubts";
import { WalletQuestionsNote } from "./WalletQuestions";
import { SettleFdModal } from "./SettleFd";
import { InfoTip } from "../../../components/retirement/ui";

type Scan = ReturnType<typeof scanBalances>;

/** How many months the income and expense chart shows, the last ones there are. */
const TREND_MONTHS = 12;

/** How the allocation names each slice. */
const ALLOCATION_LABELS: Record<AssetClass, string> = {
  equity: "Equity",
  debt: "Debt",
  cash: "Cash",
  crypto: "Crypto",
  gold: "Gold",
  realestate: "Real estate",
  other: "Other",
};

/** What a return leaves out for want of an exchange rate, by name (BUG-147). */
function NoRateNote({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
      Left out, as the app has no exchange rate for a day it needs: {listedNames(names)}.
    </p>
  );
}

/** Why some holdings aren't in the portfolio return. */
function skippedText({ total, included, noRate }: PortfolioReturn): string {
  const rest = total - included - noRate.length;
  const why = [rest > 0 && `${rest} with no cost basis or no fresh value`, noRate.length > 0 && `${noRate.length} with no exchange rate for a day it needs`].filter(Boolean);
  return why.length > 0 ? ` (${total - included} skipped: ${why.join(", ")})` : "";
}

/** The full net-worth-derived view, from the shared scan: net worth, allocation, by-account,
 *  holdings and the returns. Pure, run only when at least one of those sections is open.
 *  `holdingFlows` is what the returns convert from the active holdings; `accountFlows` is what
 *  Total return converts from accounts (null when it isn't open). Both are built once and shared
 *  with the past-rate planner. */
function computeHeavy(
  state: PortfolioState,
  history: RateHistory,
  scan: Scan,
  holdingFlows: NativeHoldingFlows,
  accountFlows: AccountFlows[] | null,
  today: string,
) {
  const { fx, base, fxAt, balancesByPerson, balances, byHolding, interestByAccount } = scan;
  // Settled/redeemed holdings (archived) are out of the live picture: their value has
  // already moved into an account (net worth is preserved by that deposit). netWorth also
  // drops them defensively, but excluding here keeps the exposure and holdings-list scans
  // consistent with it in one place. The returns below are the exception: a settled fixed
  // deposit with its closing sale keeps its realized gain in them.
  const activeHoldings = state.holdings.filter((h) => !h.archived);
  const holdingValues = holdingValuesToday(activeHoldings, byHolding, today);
  const nw = netWorth({
    accounts: state.accounts,
    balances,
    balancesByPerson,
    holdings: activeHoldings,
    holdingValues,
    fx,
  });

  const thisMonth = monthKey(todayIso());
  const monthTxns = state.transactions.filter((t) => monthKey(t.date) === thisMonth);
  // This month's income counts the interest the app estimates as credited this month, as the
  // monthly chart does (`creditedInterest`), and both go by the rate of each day, as there.
  const dayRates = ownDayRates(state.fxRates, fx, today);
  const unrated = new Set<string>();
  const entries = flowSummary(monthTxns, base, dayRates, undefined, (c) => unrated.add(c));
  let monthInterest = 0;
  for (const i of creditedInterest(scan.credits, state.accounts, base, dayRates)) {
    if (monthKey(i.date) !== thisMonth) continue;
    monthInterest += i.amount;
    if (i.unrated) unrated.add(i.unrated);
  }
  const flow = { income: entries.income + monthInterest, expense: entries.expense, net: entries.net + monthInterest, interest: monthInterest, unrated };

  const holdings = activeHoldings
    .map((h) => {
      const events = withFdAccrual(h, byHolding.get(h.id) ?? [], today);
      const native = currentHoldingValue(events);
      return {
        holding: h,
        value: native === null ? null : tryConvert({ amount: native, currency: h.currency }, base, fx),
        xirr: holdingXirr(events, { asOf: today }),
        quality: dataQuality(events),
      };
    })
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

  // Money lent (`Account.lentTo`) is its own slice: an asset, but not cash on hand.
  const allocation = [
    ...Object.entries(nw.byAssetClass).map(([cls, value]) => [ALLOCATION_LABELS[cls as AssetClass] ?? cls, value] as const),
    ["Owed to you", nw.owedToYou] as const,
  ]
    // Not what adding up cents leaves of an emptied account (BUG-202).
    .filter(([, value]) => withoutResidue(value) !== 0)
    .map(([label, value], i) => ({ label, value, color: PALETTE[i % PALETTE.length] }))
    .sort((a, b) => b.value - a.value);
  // The same money by currency, each with how much of that currency it is.
  const currencies = [...nw.byCurrency]
    .filter(([, c]) => withoutResidue(c.value) !== 0)
    .sort(([, a], [, b]) => b.value - a.value)
    .map(([label, c], i) => ({
      label,
      value: c.value,
      native: label === base ? undefined : formatCompactMoney(c.amount, label),
      color: PALETTE[i % PALETTE.length],
    }));

  const people = Object.entries(nw.byPerson)
    .map(([owner, value]) => ({ owner, label: ownerLabel(state, owner), value }))
    .sort((a, b) => b.value - a.value);

  // Exposure per account/broker (concentration): each account's cash plus the value of the
  // holdings filed under it, split by owner and kind so the section can be filtered.
  const exposure = exposureParts({
    accounts: state.accounts,
    balancesByPerson,
    holdings: activeHoldings,
    holdingValues,
    eventsByHolding: byHolding,
    fx,
    interestByAccount,
  });
  // Records that count an account's money twice (interest estimated and also entered, entries
  // before the opening balance's date): said on the cards that show balances.
  const checks = balanceChecks(state.accounts, state.transactions, state.categories, scan.movements);
  const doubled = new Set(sureDoubles(state.holdingEvents).map((d) => d.second.holdingId));
  const twice = state.holdings.filter((h) => doubled.has(h.id)).map((h) => h.name);

  // Returns convert each cashflow at the real rate of its own day (past rates fetched in the
  // background); balances and net worth above keep the plain lookup, unchanged.
  const rf = returnsFx(fxAt, history, base, state.fxRates, today);
  // The returns take every holding: `holdingFlows` already holds the ones that count, which
  // includes a settled fixed deposit with its closing sale (its gain was real and stays in).
  const ret = portfolioReturn(state.holdings, byHolding, base, rf.fxAt, today, rf.exact, holdingFlows);
  // Personal rate of return on ALL assets ex-liabilities (holdings + accounts,
  // incl. cash & savings interest): the blended figure, idle cash counts as drag.
  // Reuse the `balances` and account flows already built (same fxAt + today) so totalReturn
  // doesn't repeat the full transaction scan + interest pass.
  const totalRet = totalReturn(
    state.holdings,
    byHolding,
    state.accounts,
    state.transactions,
    base,
    fxAt,
    today,
    balances,
    rf,
    accountFlows ?? undefined,
    holdingFlows,
    scan.movements,
  );

  // In net worth, and in no return: nothing says what was paid.
  const counted = new Set(holdingFlows.included.map((x) => x.holding.id));
  const costless = holdings.filter((x) => x.value && !counted.has(x.holding.id)).map((x) => x.holding.name);

  return { base, costless, nw, holdingValues, flow, holdings, allocation, currencies, people, exposure, checks, twice, ret, totalRet };
}

export function Dashboard() {
  const { state } = usePortfolio();
  const { base } = displayFx(state); // cheap (no scan): just the latest rates + display ccy

  // Fixed deposits, and bonds or bills given a maturity date, matured or maturing within the
  // "soon" window (a nudge to settle, renew or record the payout), plus active FDs with no
  // maturity date, which can't be tracked until one is added. Inactive holdings (settled, or
  // sold out) are excluded, the same rule as the Investments "Closed" view, and so is a bond or
  // bill whose payout is on record. Only holdings that
  // are due (or FDs with no maturity) get their events scanned.
  const today = todayIso();
  // With an automatic payout's sale when one applies: a holding paid out at maturity is done.
  const eventsOf = (id: string) => {
    const own = state.holdingEvents.filter((e) => e.holdingId === id);
    const h = state.holdings.find((x) => x.id === id);
    return h ? withAutoPayout(h, own, state.accounts, today) : own;
  };
  const fdWatch = fdMaturityWatch(state.holdings, eventsOf, today, UI.FD_MATURITY_SOON_DAYS);
  // Bonds and bills are paid out by a sale, not settled or renewed: the wording follows what is listed.
  const onlyDeposits = fdWatch.due.every((d) => d.holding.fd);
  const navigate = useNavigate();
  const walletDoubts = useWalletDoubts(state, usePriceNews().checks.missing);
  // "Record maturity": the Settle dialog for one due deposit, opened on the holding as it is now
  // (a sync can change it while the dialog is open). Then a line saying what happened.
  const [opened, setOpened] = useState<{ id: string; name: string } | null>(null);
  const recording = opened === null ? undefined : state.holdings.find((h) => h.id === opened.id);
  const [notice, setNotice] = useState<{ text: string; done: boolean } | null>(null);
  if (opened !== null && recording === undefined) {
    // Deleted (in another tab, or by a merge) while its dialog was open: close it and say so,
    // so it can't open again by itself if the deposit comes back.
    setOpened(null);
    setNotice({ text: `${opened.name} was removed while its Settle dialog was open, so nothing was recorded.`, done: false });
  }

  // Every section starts closed when the app opens. One opened stays open on later visits to this
  // tab until the page reloads (screen-memory).
  const [open, setOpen] = useKeptState<Set<string>>("dashboard.open", () => new Set());
  const isOpen = (k: string): boolean => open.has(k);
  const toggle = (k: string): void =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  // Shared heavy scan — computed once, and ONLY when a section that needs it is open.
  const needHeavy =
    isOpen("networth") ||
    isOpen("history") ||
    isOpen("allocation") ||
    isOpen("exposure") ||
    isOpen("holdings") ||
    isOpen("return") ||
    isOpen("totalreturn");
  const showNetWorth = isOpen("networth");
  const showHistory = isOpen("history");
  const needAccounts = isOpen("allocation") || isOpen("exposure") || isOpen("totalreturn") || showHistory;
  // Past exchange rates, fetched only once a return, or net worth over time, is actually on screen.
  const showReturn = isOpen("return");
  const showTotalReturn = isOpen("totalreturn");
  const wantRates = showReturn || showTotalReturn;
  const scan = useMemo(() => (needHeavy ? scanBalances(state, today) : null), [state, needHeavy, today]);
  // What Total return converts from accounts, built once for both the figure and the planner.
  const accountFlows = useMemo(
    () =>
      showTotalReturn && scan
        ? accountReturnFlows(
            state.accounts,
            state.transactions,
            scan.fxAt,
            today,
            scan.balances,
            settlementCredits(state.holdings, scan.byHolding),
            scan.movements,
          )
        : null,
    [showTotalReturn, scan, state.accounts, state.transactions, state.holdings, today],
  );
  // What the returns convert from the holdings that count in them (held ones, and settled
  // fixed deposits with their closing sale), built once for the figures and the planner.
  const holdingFlows = useMemo(
    () => (scan ? holdingNativeFlows(state.holdings, scan.byHolding, today) : null),
    [scan, state.holdings, today],
  );
  // Net worth at each month end, still in each account's and investment's own currency (B05).
  const { accounts, transactions, holdings } = state;
  const ends = useMemo(
    () => (showHistory && scan ? monthEnds({ ...scan, accounts, transactions, holdings, today }) : null),
    [showHistory, scan, accounts, transactions, holdings, today],
  );
  // The past rates to fetch: the dated foreign amounts the open returns convert, read from the
  // same flows they convert, so exactly those dates are asked for, and the month ends of the line.
  const ratePoints = useMemo(() => {
    if (!scan || !holdingFlows || !(wantRates || ends)) return null;
    return [
      ...(wantRates ? holdingRatePoints(holdingFlows.included, scan.base, today) : []),
      ...(accountFlows ? accountRatePoints(accountFlows, scan.base, today) : []),
      ...(ends ? historyRatePoints(ends) : []),
    ];
  }, [wantRates, scan, holdingFlows, accountFlows, ends, today]);
  const rateHistory = useRateHistory(ratePoints, base, state.fxRates, today);
  const heavy = useMemo(
    () => (scan && holdingFlows ? computeHeavy(state, rateHistory.history, scan, holdingFlows, accountFlows, today) : null),
    [state, scan, holdingFlows, rateHistory.history, accountFlows, today],
  );

  const line = useMemo(() => {
    if (!ends || !scan || !heavy) return null;
    const rates = returnsFx(monthEndRates(state.fxRates, ends.base, scan.fx, today), rateHistory.history, ends.base, state.fxRates, today);
    return historyPoints(ends, rates.fxAt, { netWorth: heavy.nw, holdingValues: heavy.holdingValues }, rates.exact);
  }, [ends, scan, heavy, rateHistory.history, state.fxRates, today]);

  // By account / broker, filtered by owner and by kind (cash, holdings or both). An owner who
  // no longer has anything there falls back to everyone.
  const [exposureOwner, setExposureOwner] = useKeptState<string>("dashboard.exposureOwner", "all");
  const [exposureKind, setExposureKind] = useKeptState<ExposureKind>("dashboard.exposureKind", "all");
  const exposureView = useMemo(() => {
    if (!heavy) return null;
    const owners = exposureOwners(heavy.exposure);
    const owner = owners.includes(exposureOwner) ? exposureOwner : "all";
    const rows = exposureRows(heavy.exposure, owner, exposureKind).map((r, i) => ({
      ...r,
      label: r.id === UNASSIGNED ? "Unassigned" : accountLabelById(state, r.id, { currency: true }),
      color: PALETTE[i % PALETTE.length],
    }));
    const unlinked = exposureKind === "holdings" ? [] : rows.filter((r) => r.cash > 0 && heavy.exposure.unlinked.has(r.id));
    return { owners, owner, rows, unlinked };
  }, [heavy, exposureOwner, exposureKind, state]);

  // Monthly trend is a separate scan (per-date FX), gated on its own section.
  const showTrend = isOpen("trend");
  // The interest the app estimates per crediting period, for the three figures that count it as
  // income (This month, the monthly chart, the category list): from the net-worth scan when that
  // ran, else one scan of its own, and only when an account earns interest.
  const showCategories = isOpen("categories");
  const credits = useMemo(() => {
    if (!(needHeavy || showTrend || showCategories) || !state.accounts.some((a) => a.interest)) return null;
    return (scan ?? scanBalances(state, today)).credits;
  }, [needHeavy, showTrend, showCategories, scan, state, today]);
  // With that interest counted as income in the month it is credited, at that day's rate.
  const trend = useMemo(() => {
    if (!showTrend) return null;
    const { fx, base: b } = displayFx(state);
    const fxAt = ownDayRates(state.fxRates, fx, today);
    const points = monthlyTotals(state.transactions, b, fxAt);
    const data = withInterest(points, credits ? creditedInterest(credits, state.accounts, b, fxAt) : []).slice(-TREND_MONTHS);
    return { data, unrated: new Set(data.flatMap((m) => m.unrated ?? [])) };
  }, [state, showTrend, credits, today]);

  // Balances and values in a currency with no rate today silently count as 0 in net worth and what
  // is made from it. The warning only matters once such a figure is actually shown (everything's
  // hidden by default). Income and expenses go by the rate of each entry's own day, so those totals
  // say themselves what they leave out (`LeftOutNote`).
  const anyMoneyShown = needHeavy || showTrend || showCategories;
  const unconvertible = useMemo(() => {
    if (!needHeavy) return [] as string[];
    const { fx, base: b } = displayFx(state);
    const ccy = new Set([...state.accounts, ...state.holdings].map((x) => x.currency));
    return [...ccy].filter((c) => tryConvert({ amount: 1, currency: c }, b, fx) === null);
  }, [state, needHeavy]);
  const [year, setYear] = useKeptState<string>("dashboard.categoryYear", () => todayIso().slice(0, 4));
  // The older rates that a figure on the screen is converted with (BUG-147). One typed in Settings counts
  // instead of it.
  const older = useMemo(() => {
    const kept = anyMoneyShown ? keptRates(state).map((k) => k.code).filter((c) => !(c in state.settings.fxOverrides)) : [];
    if (kept.length === 0) return kept; // nearly always: nothing is walked for it
    const used = new Set<string>();
    if (heavy && scan && (needAccounts || showNetWorth)) {
      for (const a of state.accounts) if (!isRecordOnly(a) && withoutResidue(scan.balances.get(a.id) ?? 0) !== 0) used.add(a.currency);
    }
    for (const { holding, value } of heavy?.holdings ?? []) if (value) used.add(holding.currency);
    // Income and expenses of a day that is over go by the rates of that day, or of the few days before it. So
    // an older one counts only in those of today or later: in this month's, in the chart, and in the year of
    // the category list.
    const month = monthKey(today);
    const nowIn = (date: string): boolean => date >= today && (showTrend || (showNetWorth && monthKey(date) === month) || (showCategories && date.startsWith(year)));
    for (const t of state.transactions) if (nowIn(t.date) && !t.excludeFromReports && (t.type === "income" || t.type === "expense")) used.add(t.currency);
    for (const a of state.accounts) if (credits?.get(a.id)?.some((c) => nowIn(c.date))) used.add(a.currency);
    // Between two currencies, both rates count.
    if (used.size === 1 && used.has(base)) return [];
    if (used.size > 0) used.add(base);
    return kept.filter((c) => used.has(c));
  }, [state, anyMoneyShown, heavy, scan, credits, needAccounts, showNetWorth, showTrend, showCategories, today, year, base]);
  const noRateTotal = heavy
    ? [...heavy.totalRet.noRate.accounts.map((a) => accountLabel(state, a)), ...heavy.totalRet.noRate.holdings.map((h) => h.name)]
    : [];
  const severalCurrencies = useMemo(
    () => new Set([...state.accounts, ...state.holdings].map((x) => x.currency)).size > 1,
    [state.accounts, state.holdings],
  );

  if (state.accounts.length === 0 && state.holdings.length === 0) {
    return (
      <EmptyState>
        <p>Your net worth, spending and investments show here once there is something to show. Start with an account, or bring in what you have from a file of your bank or broker.</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <Button className="min-h-11" onClick={() => navigate("accounts")}>
            Add an account
          </Button>
          <Button variant="ghost" className="min-h-11" onClick={() => navigate("expenses", "import")}>
            Import a bank or card file
          </Button>
          <Button variant="ghost" className="min-h-11" onClick={() => navigate("investments", "import")}>
            Import a broker or fund file
          </Button>
        </div>
        <p className="mt-4">Used the app before? Settings brings your data back from Google Drive or from a backup file.</p>
        <Button variant="ghost" className="mt-2 min-h-11" onClick={() => navigate("settings")}>
          Go to Settings
        </Button>
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      {unconvertible.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          No exchange rate for {unconvertible.join(", ")} — amounts in{" "}
          {unconvertible.length === 1 ? "it" : "them"} are counted as 0. Refresh rates in Settings.
        </div>
      )}

      {older.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          <p>
            The exchange {older.length === 1 ? "rate" : "rates"} for {older.join(", ")} couldn't be updated, so totals use the last good{" "}
            {older.length === 1 ? "one" : "ones"}.
          </p>
          <button className="min-h-11 font-medium text-amber-900 underline" onClick={() => navigate("settings")}>
            See exchange rates
          </button>
        </div>
      )}

      {notice && (
        <p className={`rounded-lg p-3 text-sm [overflow-wrap:anywhere] ${notice.done ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`} role="status">
          {notice.text}
        </p>
      )}

      {(fdWatch.due.length > 0 || fdWatch.missingMaturity.length > 0) && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          {fdWatch.due.length > 0 && (
            <>
              <div className="flex items-center font-medium">
                {onlyDeposits ? "Fixed deposits" : "Investments"} matured or maturing in the next{" "}
                {UI.FD_MATURITY_SOON_DAYS} days
                <InfoTip
                  large
                  label={`${onlyDeposits ? "Fixed deposits" : "Investments"} matured or maturing`}
                  text={`Fixed deposits, and bonds or bills given a maturity date, whose maturity date has passed or falls in the next ${UI.FD_MATURITY_SOON_DAYS} days. A bond or bill stays here until you record its payout in Investments: a sale dated on or after its maturity date. One the app pays into its account by itself (Pay it into ... at maturity, in Edit details) leaves the list on that date. It also goes once all of it is sold: for one entered without a quantity, that is a sale marked Everything. For a fixed deposit, from the maturity date on, Record maturity opens the Settle dialog with that date, the value on it and the account the money goes to already filled in: the account the deposit is linked to on that date, otherwise the account it is held in if money can be paid into it, otherwise the first such account by name. An account in another currency gets the amount at that day's rate. Change anything that differs, for example tax the bank kept, or choose Renewed. Nothing is recorded until you tap Settle. A deposit with money added after its maturity date has no such button: settle it from Investments.`}
                />
              </div>
              <ul className="mt-2 divide-y divide-amber-100">
                {fdWatch.due.map(({ holding: h, info }) => (
                  <li key={h.id} className="flex items-center justify-between gap-3 py-1.5">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-medium">{h.name}</span>
                      <span className="text-xs text-amber-700"> · {ownerLabel(state, h.personId)}</span>
                      <span className="block text-xs">
                        {formatDate(info.date)} · <span className="font-medium">{fdMaturityStatus(info.daysUntil)}</span>
                      </span>
                    </span>
                    {maturityToRecord(h, eventsOf(h.id), today) !== null && (
                      <button
                        aria-label={`Record maturity of ${h.name}`}
                        className="min-h-11 shrink-0 rounded-md border border-amber-300 bg-white px-3 text-xs font-medium text-amber-900 hover:bg-amber-100"
                        onClick={() => {
                          setNotice(null);
                          setOpened({ id: h.id, name: h.name });
                        }}
                      >
                        Record maturity
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {fdWatch.missingMaturity.length > 0 && (
            <p className={fdWatch.due.length > 0 ? "mt-2 text-xs" : "text-xs"}>
              {fdWatch.missingMaturity.length} fixed deposit{fdWatch.missingMaturity.length === 1 ? " has" : "s have"} no
              maturity date, so {fdWatch.missingMaturity.length === 1 ? "it" : "they"} can't be tracked here:{" "}
              {fdWatch.missingMaturity.map((h) => h.name).join(", ")}. Add one with Edit details.
            </p>
          )}
          <button
            className="mt-2 text-xs font-medium text-amber-900 underline"
            onClick={() => {
              // A search, filter or Closed view kept from an earlier visit could hide the deposits.
              forgetKept(Object.values(HOLDINGS_LIST_KEYS));
              navigate("investments");
            }}
          >
            {fdWatch.due.length > 0 && onlyDeposits ? "Open Investments to settle or renew" : "Open Investments"}
          </button>
        </div>
      )}

      {recording && (
        <SettleFdModal
          // A dialog of its own per deposit: one opened over another (its row's button is still
          // reachable by keyboard) must not keep the first one's date, amount and account.
          key={recording.id}
          holding={recording}
          onClose={() => setOpened(null)}
          onSettled={() => {
            setOpened(null);
            setNotice({ text: `${recording.name} is settled and now under Closed in Investments.`, done: true });
          }}
        />
      )}

      <OwedQuestions />
      <WalletQuestionsNote
        doubts={walletDoubts}
        onOpen={() => {
          forgetKept(Object.values(HOLDINGS_LIST_KEYS));
          navigate("investments");
        }}
      />

      <RevealCard
        title="Net worth"
        subtitle={isOpen("networth") ? undefined : `Tap the eye to show your balances (${base})`}
        variant="eye"
        open={isOpen("networth")}
        onToggle={() => toggle("networth")}
      >
        {heavy && (
          <div className="space-y-4">
            <BalanceChecksNote checks={heavy.checks} twice={heavy.twice} />
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard label={`Net worth (${base})`} value={formatCompactMoney(heavy.nw.total, base)} />
              <StatCard label="Assets" value={formatCompactMoney(heavy.nw.assets, base)} />
              <StatCard label="Liabilities" value={formatCompactMoney(heavy.nw.liabilities, base)} />
              <StatCard
                label={
                  <span className="flex items-center">
                    This month
                    <InfoTip large label="This month" text={`Income less expenses, from the entries dated in this month and the interest the app estimates as credited in it. Entries marked "not in reports", transfers and corrections aren't counted. ${OWN_DAY_HELP}`} />
                  </span>
                }
                value={formatMoney(heavy.flow.net, base)}
                sub={
                  <>
                    {/* Each figure keeps its sign when the line wraps on a phone. */}
                    <span className="whitespace-nowrap">+{formatMoney(heavy.flow.income, base)} /</span>{" "}
                    <span className="whitespace-nowrap">−{formatMoney(heavy.flow.expense, base)}</span>
                    {withoutResidue(heavy.flow.interest) > 0 && (
                      <span className="block text-xs text-slate-400">income with {formatMoney(heavy.flow.interest, base)} estimated interest</span>
                    )}
                  </>
                }
              />
            </div>
            <LeftOutNote total="This month" currencies={heavy.flow.unrated} none={state.fxRates.length === 0} />
            {heavy.people.length > 0 && (
              <div>
                <div className="mb-2 text-sm font-medium text-slate-600">By family member</div>
                <div className="space-y-2">
                  {heavy.people.map((p) => (
                    <div key={p.owner} className="flex items-center justify-between text-sm">
                      <span className="text-slate-600">{p.label}</span>
                      <span className="font-medium text-slate-800">{formatMoney(p.value, base)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </RevealCard>

      <RevealCard
        title="Net worth over time"
        subtitle="At the end of each month, beside the money you put in. Tap a month for its figures"
        open={showHistory}
        onToggle={() => toggle("history")}
      >
        {ends && line && (
          <NetWorthHistory
            points={line}
            base={ends.base}
            nameOf={(id) => holdings.find((h) => h.id === id)?.name ?? ""}
            stopped={ends.stopped.length}
            fetching={rateHistory.fetching}
          />
        )}
      </RevealCard>

      <RevealCard
        title="Portfolio return"
        subtitle="How your investments are actually growing (money-weighted)"
        open={isOpen("return")}
        onToggle={() => toggle("return")}
      >
        {heavy &&
          (heavy.ret.included === 0 ? (
            <>
              <EmptyState>
                {heavy.ret.noRate.length > 0
                  ? "There is nothing else to work out a return from."
                  : "Add holdings with a cost basis and a current value (via live prices or a valuation) to see your return."}
              </EmptyState>
              <NoRateNote names={heavy.ret.noRate.map((h) => h.name)} />
            </>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard label="Return p.a." value={formatPercent(heavy.ret.xirr)} sub={approxSub("money-weighted (XIRR)", heavy.ret.approximate)} />
                <StatCard label={`Current value (${base})`} value={formatCompactMoney(heavy.ret.value, base)} />
                <StatCard
                  label="Invested"
                  value={formatCompactMoney(heavy.ret.invested, base)}
                  sub={approxSub("at each buy's rate", heavy.ret.approximate)}
                />
                <StatCard
                  label="Gain"
                  value={heavy.ret.absoluteGain === null ? "—" : formatCompactMoney(heavy.ret.absoluteGain, base)}
                  sub={approxSub("incl. dividends", heavy.ret.approximate)}
                />
              </div>
              <p className="text-xs text-slate-400">
                Annualized money-weighted return since you started investing, in {base} — it includes
                dividends and currency moves, and excludes your cash &amp; salary. Based on{" "}
                {heavy.ret.included} of {heavy.ret.total} holdings
                {skippedText(heavy.ret)}
                . Compare it to your expected inflation to see your real growth.
                {heavy.ret.xirr === null && ` ${NO_RETURN_NOTE}`}
              </p>
              <NoRateNote names={heavy.ret.noRate.map((h) => h.name)} />
              <ApproxRatesNote count={heavy.ret.approximate} what={["holding", "holdings"]} fetching={rateHistory.fetching} />
            </div>
          ))}
      </RevealCard>

      <RevealCard
        title="Total return"
        subtitle="Return on all the assets net worth counts: investments plus cash and savings interest"
        open={isOpen("totalreturn")}
        onToggle={() => toggle("totalreturn")}
      >
        {heavy &&
          (heavy.totalRet.xirr === null ? (
            <>
              <EmptyState>
                {noRateTotal.length > 0
                  ? "There is nothing else to work out a return from."
                  : "Add assets with some history (holdings, or accounts with an opening balance / transactions) to see your overall return."}
              </EmptyState>
              <NoRateNote names={noRateTotal} />
            </>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <StatCard label="Return p.a." value={formatPercent(heavy.totalRet.xirr)} sub={approxSub("money-weighted (XIRR)", heavy.totalRet.approximate)} />
                <StatCard
                  label={`Assets (${base})`}
                  value={formatCompactMoney(heavy.totalRet.value, base)}
                  sub={noRateTotal.length + heavy.costless.length > 0 ? "excludes debt and what is left out" : "excludes debt"}
                />
              </div>
              <p className="text-xs text-slate-400">
                Your money-weighted return across everything net worth counts except debt
                {noRateTotal.length + heavy.costless.length > 0 && " and what is left out (below)"}: investments plus cash,
                savings interest and deposits, in {base}. Idle cash drags this down, so it usually reads
                lower than the investments-only figure above; that gap is the cost of uninvested cash.
              </p>
              {heavy.costless.length > 0 && (
                <p className="text-xs text-slate-400">Left out, with no cost on record or no fresh value: {listedNames(heavy.costless)}.</p>
              )}
              <NoRateNote names={noRateTotal} />
              <ApproxRatesNote
                count={heavy.totalRet.approximate}
                what={["holding or account", "holdings or accounts"]}
                fetching={rateHistory.fetching}
              />
            </div>
          ))}
      </RevealCard>

      <RevealCard
        title="Allocation"
        subtitle={`The assets net worth counts, by type${severalCurrencies ? " or by currency" : ""}: holdings, cash, deposits, and money owed to you`}
        open={isOpen("allocation")}
        onToggle={() => toggle("allocation")}
      >
        {heavy &&
          (heavy.allocation.length === 0 ? (
            <EmptyState>No holdings yet.</EmptyState>
          ) : (
            <AllocationSplit byType={heavy.allocation} byCurrency={severalCurrencies ? heavy.currencies : null} base={base} />
          ))}
      </RevealCard>

      <RevealCard
        title="By account / broker"
        subtitle="How much sits with each institution — spot concentration risk"
        open={isOpen("exposure")}
        onToggle={() => toggle("exposure")}
      >
        {heavy && exposureView && (
          <>
            <div className="mb-4">
              <BalanceChecksNote checks={heavy.checks} twice={heavy.twice} />
            </div>
            <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Select
                ariaLabel="Whose money"
                value={exposureView.owner}
                onChange={setExposureOwner}
                options={[
                  { value: "all", label: "Everyone" },
                  ...exposureView.owners.map((o) => ({ value: o, label: ownerLabel(state, o) })),
                ]}
              />
              <Select
                ariaLabel="What to count"
                value={exposureKind}
                onChange={(v) => setExposureKind(v as ExposureKind)}
                options={[
                  { value: "all", label: "Cash and holdings" },
                  { value: "holdings", label: "Holdings only (as in Investments)" },
                  { value: "cash", label: "Cash only" },
                ]}
              />
            </div>
            <p className="-mt-2 mb-4 text-xs text-slate-500">
              Each account counts its cash and the holdings filed under it, the same money net worth counts; Investments shows
              the holdings only. One person's view shows their own share of each account's cash (a share below zero counts as
              none) and their own holdings, so the people can add up to more than Everyone.
            </p>
            {exposureView.rows.length === 0 ? (
              <EmptyState>Nothing with a positive balance for this choice.</EmptyState>
            ) : (
              <>
                <div className="flex flex-col items-center gap-4 sm:flex-row">
                  <Donut segments={exposureView.rows} format={(v) => formatCompactMoney(v, base)} />
                  <div className="w-full flex-1 space-y-2 text-sm">
                    {exposureView.rows.map((s) => (
                      <div key={s.id} className="flex items-start gap-2">
                        <span className="mt-1 inline-block h-3 w-3 shrink-0 rounded-sm" style={{ background: s.color }} />
                        <div className="min-w-0 flex-1">
                          <div className="text-slate-600">{s.label}</div>
                          {(() => {
                            // Cash in the account's own currency when it isn't the display one,
                            // the estimated interest inside it, and the split when both count.
                            const cashText =
                              s.currency && s.currency !== base
                                ? `${formatCompactMoney(s.cashNative, s.currency)} (${formatCompactMoney(s.cash, base)})`
                                : formatCompactMoney(s.cash, base);
                            const interestText = s.interest > 0 ? `, of it ${formatCompactMoney(s.interest, base)} estimated interest` : "";
                            const parts: string[] = [];
                            if (exposureKind !== "holdings" && s.cash > 0) parts.push(`cash ${cashText}${interestText}`);
                            if (exposureKind === "all" && s.holdings > 0 && s.cash > 0) parts.push(`holdings ${formatCompactMoney(s.holdings, base)}`);
                            const show = parts.length > 1 || interestText !== "" || (s.currency !== undefined && s.currency !== base && s.cash > 0);
                            return show ? <div className="text-xs text-slate-400">{parts.join(" + ")}</div> : null;
                          })()}
                        </div>
                        <span className="tabular-nums text-slate-400">{s.pct.toFixed(0)}%</span>
                        <span className="w-20 text-right font-medium tabular-nums text-slate-800">
                          {formatCompactMoney(s.value, base)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                {exposureView.unlinked.length > 0 && (
                  <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    {exposureView.unlinked.map((r) => r.label).join(", ")}{" "}
                    {exposureView.unlinked.length === 1 ? "has" : "have"} cash beside bought holdings whose money moves through no
                    account. If that cash still includes money you spent buying them, it is counted twice, here and in net worth.
                    Link each to the account it was paid from (Investments, the holding, Edit details, Cash), counting from the day
                    you started recording its trades, and its buys come out of that cash.
                  </p>
                )}
                {exposureView.rows[0] && exposureView.rows[0].pct >= 40 && (
                  <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
                    {exposureView.rows[0].pct.toFixed(0)}% of {exposureView.owner === "all" && exposureKind === "all" ? "your assets are" : "what's shown is"}{" "}
                    with <span className="font-medium">{exposureView.rows[0].label}</span>. Spreading across more
                    institutions reduces the impact if any one freezes or fails.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </RevealCard>

      <RevealCard
        title="Monthly income vs expense"
        subtitle="Last 12 months, with the app's interest estimate as income when credited. Tap a month for the figures"
        open={isOpen("trend")}
        onToggle={() => toggle("trend")}
      >
        {trend && (
          <>
            <div className="mb-1 flex items-center text-xs text-slate-500">
              In {base}
              <InfoTip large label="Monthly income vs expense" text={TREND_HELP} />
            </div>
            <BarTrend data={trend.data} format={(v) => formatCompactMoney(v, base)} />
            <LeftOutNote total="these bars" currencies={trend.unrated} none={state.fxRates.length === 0} />
          </>
        )}
      </RevealCard>

      <RevealCard
        title="Spending & income by category"
        subtitle="Where money goes and comes from, by category"
        open={isOpen("categories")}
        onToggle={() => toggle("categories")}
      >
        <CategoryBreakdown credits={credits} year={year} setYear={setYear} today={today} />
      </RevealCard>

      <RevealCard title="Holdings" subtitle="Value, return, and data quality" open={isOpen("holdings")} onToggle={() => toggle("holdings")}>
        {heavy &&
          (heavy.holdings.length === 0 ? (
            <EmptyState>No holdings yet.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase text-slate-400">
                    <th className="pb-2">Holding</th>
                    <th className="pb-2">Owner</th>
                    <th className="pb-2 text-right">Value ({base})</th>
                    <th className="pb-2 text-right">
                      XIRR <InfoTip label="XIRR" text={XIRR_HELP} large />
                    </th>
                    <th className="pb-2 text-right">Quality</th>
                  </tr>
                </thead>
                <tbody>
                  {heavy.holdings.map((h) => (
                    <tr key={h.holding.id} className="border-t border-slate-100">
                      <td className="py-2 font-medium text-slate-700">{h.holding.name}</td>
                      <td className="py-2 text-slate-500">{ownerLabel(state, h.holding.personId)}</td>
                      <td className="py-2 text-right text-slate-700">
                        {h.value === null ? "—" : formatMoney(h.value, base)}
                      </td>
                      <td className="py-2 text-right text-slate-700">{formatPercent(h.xirr)}</td>
                      <td className="py-2 text-right">
                        <Badge tone={QUALITY_TONE[h.quality]}>{QUALITY_LABEL[h.quality]}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </RevealCard>
    </div>
  );
}

// Expense + income grouped by category for a chosen year. Mounted only when its
// card is open, so the full-transaction scans here never cost anything on the
// default dashboard load.
/** Records that make an account's balance count the same money twice (domain/balance-checks),
 *  with what to do about each. Nothing is changed for the user. */
function BalanceChecksNote({ checks: all, twice }: {
  checks: readonly BalanceCheck[];
  /** Holdings with an entry that is there twice (`sureDoubles`). */
  twice: readonly string[];
}) {
  const { state } = usePortfolio();
  if (all.length + twice.length === 0) return null;
  const checks = all.filter((c) => c.kind !== "other-currency");
  const entries = (n: number): string => (n === 1 ? "1 entry" : `${n} entries`);
  const early = (c: BalanceCheck): string =>
    [c.count > 0 ? entries(c.count) : "", (c.trades ?? 0) > 0 ? ((c.trades ?? 0) === 1 ? "1 investment trade" : `${c.trades} investment trades`) : ""]
      .filter(Boolean)
      .join(" and ");
  return (
    <div className="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
      {checks.length + twice.length > 0 && <p className="font-medium">Some balances may count the same money twice:</p>}
      <ul className="list-disc space-y-1 pl-4 empty:hidden">
        {checks.map((c) => {
          const a = state.accounts.find((x) => x.id === c.accountId);
          if (!a) return null;
          const name = accountLabel(state, a, { currency: true });
          return (
            <li key={`${c.accountId}-${c.kind}`}>
              {c.kind === "interest-entries" ? (
                <>
                  <span className="font-medium">{name}</span> adds estimated interest, and{" "}
                  {c.count === 1 ? "an entry that looks like an interest credit" : `${c.count} entries that look like interest credits`}{" "}
                  ({formatMoney(c.amount, a.currency)}) {c.count === 1 ? "is" : "are"} also recorded since the estimate starts. If the
                  bank paid that interest, it is counted twice: turn off "Earns interest" on the account (Manage), or mark{" "}
                  {c.count === 1 ? "that entry" : "those entries"} "For reporting only".
                </>
              ) : c.kind === "file-rows" ? (
                <>
                  <span className="font-medium">{name}</span> has {c.count === 1 ? "an entry that is" : `${c.count} entries that are`} there twice, changing the balance by{" "}
                  {formatMoney(c.amount, a.currency)}: one device imported {c.count === 1 ? "the row" : "the rows"} of a file, and another took {c.count === 1 ? "it" : "them"} for{" "}
                  {c.count === 1 ? "an entry" : "entries"} you already had. In Settings, Doubles from imports, delete one of {c.count === 1 ? "the two" : "each pair"}, or say that both are right.
                </>
              ) : c.kind === "trade-entries" ? (
                <>
                  <span className="font-medium">{name}</span>{" "}
                  {c.count === 1
                    ? "has an entry with the same amount as an investment trade that already moves it, within a few days of the trade"
                    : `has ${c.count} entries with the same amounts as investment trades that already move it, each within a few days of its trade`}
                  , changing the balance by {formatMoney(c.amount, a.currency)}. If{" "}
                  {c.count === 1 ? "it is the bank's line for that trade" : "they are the bank's lines for those trades"}, the
                  money is counted twice: mark {c.count === 1 ? "the entry" : "the entries"} "For reporting only" ({c.count === 1 ? "it stays" : "they stay"} in
                  your reports), or delete {c.count === 1 ? "it" : "them"}. If {c.count === 1 ? "it is" : "they are"} other money
                  that happens to match, leave {c.count === 1 ? "it" : "them"} as {c.count === 1 ? "it is" : "they are"}: this note
                  stays while the amounts match.
                </>
              ) : (
                <>
                  <span className="font-medium">{name}</span> has {early(c)} dated before its opening balance's "As of"
                  date ({formatDate(a.openingBalanceDate ?? "")}), changing the balance by {formatMoney(c.amount, a.currency)}. If
                  the opening balance already includes {c.count + (c.trades ?? 0) === 1 ? "it, it is" : "them, they are"} counted
                  twice:{" "}
                  {[
                    c.count > 0 ? `mark ${c.count === 1 ? "the entry" : "the entries"} "For reporting only"` : "",
                    (c.trades ?? 0) > 0
                      ? `start the cash link on or after that date (Investments, the holding, Edit details, Cash), or untick "Take it out of" on ${(c.trades ?? 0) === 1 ? "the trade if it is a buy" : "any buys among those trades"}`
                      : "",
                    `or set the opening balance to what the account held before ${c.count + (c.trades ?? 0) === 1 ? "it" : "the first of them"}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  .
                </>
              )}
            </li>
          );
        })}
        {twice.length > 0 && (
          <li>
            <span className="font-medium">{twice.slice(0, 5).join(", ")}</span>
            {twice.length > 5 ? ` and ${twice.length - 5} more` : ""} in Investments: a trade or dividend is there twice, as two devices imported the same file with different answers.
            In Settings, Doubles from imports, delete one of the two, or say that both are right.
          </li>
        )}
      </ul>
      {all.map((c) => c.kind === "other-currency" && <OtherCurrency key={c.accountId} accountId={c.accountId} entries={c.entries ?? []} />)}
    </div>
  );
}

/** Entries in another currency than their account (BUG-154), and what to do. The app doesn't by itself, as
 *  a balance would change with nobody having done anything. */
function OtherCurrency({ accountId, entries }: { accountId: string; entries: readonly Transaction[] }) {
  const { state } = usePortfolio();
  const a = state.accounts.find((x) => x.id === accountId);
  if (!a) return null;
  return (
    <p>
      <span className="font-medium">{accountLabel(state, a, { currency: true })}</span> has{" "}
      {entries.length === 1 ? "an entry" : `${entries.length.toLocaleString()} entries`} in another currency than the account, and its balance counts{" "}
      {entries.length === 1 ? "the amount" : "the amounts"} as if in {a.currency}:{" "}
      {entries.slice(0, 5).map((t) => `${entryNameIn(t)}, ${formatMoneyExact(t.amount, t.currency)}`).join("; ")}
      {entries.length > 5 ? `; and ${(entries.length - 5).toLocaleString()} more` : ""}.{" "}
      {toPutRight(state, entries)}
    </p>
  );
}

const BY_CURRENCY_HELP =
  "How much you hold in each currency, at the latest exchange rates the app has. An account or an investment counts under the currency it " +
  "is recorded in, whatever it owns: an Indian fund that buys US shares counts as INR, though its value also moves with the " +
  "dollar. Money in a currency without an exchange rate is left out, and what you owe is in neither split. This changes only " +
  "what the card shows.";

interface AllocationRow {
  label: string;
  value: number;
  color: string;
  /** How much it is in its own currency, when that isn't the display one. */
  native?: string;
}

/** The Allocation card: the assets by type, or by currency when there is more than one. */
function AllocationSplit({ byType, byCurrency, base }: { byType: AllocationRow[]; byCurrency: AllocationRow[] | null; base: string }) {
  const [chosen, setChosen] = useKeptState<"type" | "currency">("dashboard.allocationBy", "type");
  const by = byCurrency ? chosen : "type";
  const rows = by === "currency" && byCurrency ? byCurrency : byType;
  const total = rows.reduce((t, r) => t + Math.max(0, r.value), 0);
  const share = (value: number): string => {
    const pct = total > 0 ? (Math.max(0, withoutResidue(value)) / total) * 100 : 0;
    return pct > 0 && pct < 0.5 ? "<1%" : `${pct.toFixed(0)}%`;
  };
  return (
    <div className="space-y-4">
      {byCurrency && (
        <div className="flex items-center gap-3">
          <div role="group" aria-label="Split by" className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 sm:flex-none sm:basis-80">
            {(["type", "currency"] as const).map((o) => (
              <button
                key={o}
                type="button"
                aria-pressed={by === o}
                onClick={() => setChosen(o)}
                className={`min-h-11 rounded-md px-1 text-sm font-medium transition ${by === o ? "bg-white text-blue-600 shadow-sm" : "text-slate-600 hover:text-slate-800"}`}
              >
                By {o}
              </button>
            ))}
          </div>
          <InfoTip large label="By currency" text={BY_CURRENCY_HELP} />
        </div>
      )}
      <div className="flex flex-col items-center gap-4 sm:flex-row">
        <Donut segments={rows} format={(v) => formatCompactMoney(v, base)} />
        <ul aria-label={`Allocation by ${by}`} className="w-full flex-1 space-y-2 text-sm">
          {rows.map((r) => (
            <li key={r.label} className="flex items-start gap-2">
              <span className="mt-1 inline-block h-3 w-3 shrink-0 rounded-sm" style={{ background: r.color }} />
              <div className="min-w-0 flex-1">
                <div className="text-slate-600">{r.label}</div>
                {r.native && <div className="text-xs text-slate-400">{r.native}</div>}
              </div>
              <span className="tabular-nums text-slate-400">{share(r.value)}</span>
              <span className="w-20 text-right font-medium tabular-nums text-slate-800">{formatCompactMoney(r.value, base)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The category list's row for the interest the app estimates (no category holds it). */
const INTEREST_ROW = "__interest-estimate";

const TREND_HELP = `Income and expenses of the last ${TREND_MONTHS} months that have any. The interest the app estimates counts as income on the day it is credited. Entries marked "not in reports", transfers and corrections aren't counted. ${OWN_DAY_HELP}`;
const CATEGORY_HELP = `Income and expenses of the year, by category. The monthly chart adds up the same money, and so do the totals in Transactions, except for the interest the app estimates, which has no entry there. Entries marked "not in reports", transfers and corrections aren't counted. ${OWN_DAY_HELP}`;

interface CategoryBreakdownProps {
  credits: ReadonlyMap<string, readonly InterestCredit[]> | null;
  year: string;
  setYear: (y: string) => void;
  today: string;
}

function CategoryBreakdown({ credits, year, setYear, today }: CategoryBreakdownProps) {
  const { state } = usePortfolio();

  // The interest the app estimates as credited, at the rate of its day like the rows from entries.
  const interest = useMemo(() => {
    const { fx, base: b } = displayFx(state);
    return credits ? creditedInterest(credits, state.accounts, b, ownDayRates(state.fxRates, fx, today)) : [];
  }, [state, credits, today]);
  // The years with something to list: entries, and interest.
  const years = useMemo(
    () => yearChoices([state.transactions], [todayIso().slice(0, 4), year, ...interestYears(interest)]),
    [state.transactions, interest, year],
  );

  const data = useMemo(() => {
    const { fx, base: b } = displayFx(state);
    const txns = year
      ? state.transactions.filter((t) => t.date.slice(0, 4) === year)
      : state.transactions;
    const fxAt = ownDayRates(state.fxRates, fx, today);
    const unrated = new Set(interest.filter((i) => i.unrated && i.date.startsWith(year)).map((i) => i.unrated!));
    const income = categoryTotals(txns, state.categories, "income", b, fxAt, (c) => unrated.add(c));
    // The interest the app estimates is income with no entry: one row of its own, for what is
    // credited in the year.
    const earned = interestInYear(interest, year);
    if (withoutResidue(earned) > 0) {
      income.push({ categoryId: INTEREST_ROW, name: "Interest (estimated)", total: earned });
      income.sort((x, y) => y.total - x.total);
    }
    return {
      base: b,
      expense: categoryTotals(txns, state.categories, "expense", b, fxAt, (c) => unrated.add(c)),
      income,
      estimated: income.some((r) => r.categoryId === INTEREST_ROW),
      unrated,
    };
  }, [state, year, interest, today]);

  return (
    <div className="space-y-4">
      <div className="flex items-center">
        <div className="w-32">
          <Select
            value={year}
            onChange={setYear}
            options={[{ value: "", label: "All years" }, ...years.map((y) => ({ value: y, label: y }))]}
          />
        </div>
        <InfoTip large label="Spending and income by category" text={CATEGORY_HELP} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <CategoryList title="Expenses" rows={data.expense} base={data.base} tone="bg-rose-400" />
        <CategoryList title="Income" rows={data.income} base={data.base} tone="bg-green-400" />
      </div>
      <LeftOutNote total="these totals" currencies={data.unrated} none={state.fxRates.length === 0} />
      {data.estimated && (
        <p className="text-xs text-slate-400">
          Interest (estimated) is the interest the app works out for accounts that earn it, counted on the day each period is
          credited. What has built up since the last credit is in your balances, and shows here once credited.
        </p>
      )}
    </div>
  );
}

function CategoryList({
  title,
  rows,
  base,
  tone,
}: {
  title: string;
  rows: CategoryTotal[];
  base: string;
  tone: string;
}) {
  const total = rows.reduce((s, r) => s + r.total, 0);
  const max = rows.reduce((m, r) => Math.max(m, r.total), 0);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium text-slate-600">{title}</span>
        <span className="text-sm font-semibold text-slate-800">{formatMoney(total, base)}</span>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-400">None in this period.</p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((r) => (
            <div key={r.categoryId}>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">{r.name}</span>
                <span className="tabular-nums text-slate-700">
                  {formatCompactMoney(r.total, base)}
                  <span className="ml-2 text-xs text-slate-400">
                    {total > 0 ? Math.round((r.total / total) * 100) : 0}%
                  </span>
                </span>
              </div>
              <div className="mt-0.5 h-1.5 rounded bg-slate-100">
                <div
                  className={`h-1.5 rounded ${tone}`}
                  style={{ width: `${max > 0 ? (r.total / max) * 100 : 0}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
