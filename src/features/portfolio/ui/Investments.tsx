// Investments: holdings with XIRR/value/quality, legacy onboarding (opening +
// valuation), and per-holding event management.

import { useDeferredValue, useMemo, useRef, useState } from "react";
import { formatCompactMoney, formatDate, formatMoney, formatPercent, formatSmallMoney, todayIso } from "../../../lib/util/format";
import { newId } from "../../../lib/util/id";
import {
  currentHoldingValue,
  dataQuality,
  eventsInOrder,
  fdMaturityInfo,
  fdValue,
  firstDepositDate,
  holdingNativeFlows,
  subsetNativeFlows,
  holdingPnl,
  holdingXirr,
  closingSale,
  countsInReturns,
  isHeld,
  isFdDueSoon,
  maturityOpen,
  keptSaleFields,
  isValidIsoDate,
  portfolioReturn,
  maturityDateToSave,
  autoPayoutToSave,
  offersMaturityDate,
  validateFdInput,
  withFdAccrual,
  holdingMaturityDate,
  type FdFormErrors,
  type FdMaturity,
} from "../domain/holdings";
import { addTenureIso, type TenureUnit } from "../../../lib/util/date";
import { PRICES, UI } from "../../../config";
import { tryConvert } from "../../../lib/money/currency";
import { usePortfolio, useSyncStatus } from "../state/context";
import { useNavigate } from "./navigation";
import { createPriceProviders } from "../services/price-service";
import { keepRun, readPrices as readLivePrices } from "./price-refresh";
import { beginRun, dismissAutoNews, usePriceNews, type AutoNews } from "./price-news";
import { holdingFigures, overtakenText, refreshCanValue, shownFailure, stillFailing, valueAge, type HoldingFigures, type ValueAge } from "../domain/holding-figures";
import { InfoTip } from "../../../components/retirement/ui";
import { lookupTreasuryMaturity } from "../services/treasury-maturity";
import type {
  Account,
  AssetClass,
  FdCompounding,
  FdTerms,
  Holding,
  HoldingEvent,
  HoldingEventType,
  ID,
  IncomeMode,
  OnchainLink,
  PriceSource,
} from "../model/types";
import { SOL_MINT } from "../domain/solana";
import { EVM_CHAIN_LABEL, isEvmChain, NATIVE } from "../domain/evm";
import { linkFamily, walletAccounts } from "../domain/wallets";
import { SHARED } from "../model/types";
import {
  compileHoldingFilter,
  effectiveHoldingFilter,
  holdingSecondaryCount,
  NO_ACCOUNT,
  sortHoldings,
  type HoldingFilter,
  type HoldingSort,
} from "../domain/holding-filter";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  FiltersButton,
  FiltersPanel,
  ApproxRatesNote,
  Modal,
  MultiSelect,
  type MultiOption,
  NumberInput,
  Select,
  StatCard,
  TextInput,
} from "./components";
import { FdRepairNotice, SettleFdModal } from "./SettleFd";
import { repairCandidates } from "../domain/fd-settle";
import {
  alsoLinkedFrom,
  autoPayoutOf,
  autoPayoutState,
  buyPayers,
  buySource,
  cashLinkError,
  cashMovements,
  dividendMarked,
  linkedAccountOn,
  withPayoutOrAccrual,
} from "../domain/cash-link";
import { balanceBeforeBuy } from "../domain/balance-correction";
import { firstOwnAccount } from "../domain/lent";
import { isAssetAccount } from "../domain/networth";
import {
  accountFilterChoices,
  accountLabel,
  canHoldHoldings,
  accountLabelById,
  approxSub,
  holdingAccountOptions,
  CURRENCY_CHOICES,
  displayFx,
  eventsByHolding,
  eventsByHoldingOn,
  fdMaturityStatus,
  INTEREST_FREQUENCY_OPTIONS,
  makeFxAt,
  missingRateNote,
  ownerLabel,
  peopleChoices,
  personOptions,
  QUALITY_LABEL,
  QUALITY_TONE,
} from "./helpers";
import { createLatestOnly } from "../../../lib/util/latest";
import { humanError } from "./sync-readings";
import {
  deleteHolding,
  hasWalletNews,
  toggleTracking,
  walletReport,
  walletsUnread,
  type WalletLine,
  type WalletReport,
} from "./wallet-refresh";
import { ImportHoldings } from "./ImportHoldings";
import { returnsFx, useRateHistory } from "./useRateHistory";
import { holdingRatePoints } from "../domain/fx-history";
import { HOLDINGS_LIST_KEYS, useKeptState } from "./screen-memory";

/** Maturity text for an FD card: the Dashboard's relative wording plus the date
 *  ("Matures in 14 days (10 Oct 2026)", "Matured 3 days ago (…)") once it's due,
 *  or just "Matures …" when far off. */
function fdMaturityText(m: FdMaturity): string {
  const d = formatDate(m.date);
  return isFdDueSoon(m, UI.FD_MATURITY_SOON_DAYS) ? `${fdMaturityStatus(m.daysUntil)} (${d})` : `Matures ${d}`;
}
/** Amber styling once an FD is matured or maturing within the "soon" window. */
function fdMaturityTone(m: FdMaturity): string {
  return isFdDueSoon(m, UI.FD_MATURITY_SOON_DAYS) ? "text-amber-700" : "text-slate-400";
}

const ASSET_CLASSES: AssetClass[] = ["equity", "debt", "cash", "crypto", "gold", "realestate", "other"];
const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  equity: "Equity / ETF",
  debt: "Debt / bonds / FD",
  cash: "Cash",
  crypto: "Crypto",
  gold: "Gold",
  realestate: "Real estate",
  other: "Other",
};

// Live-price sources. CoinGecko + mfapi.in are keyless/browser-direct; Google
// Finance needs Drive connected (it drives the user's own Sheet) but covers
// stocks, ETFs AND mutual funds.
const PRICE_SOURCE_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "None — I'll enter values manually" },
  { value: "coingecko", label: "CoinGecko — crypto" },
  { value: "mfapi", label: "mfapi.in — Indian mutual-fund NAV" },
  { value: "googlefinance", label: "Google Finance — stocks, ETFs & funds" },
];
const TICKER_HINT: Record<string, string> = {
  coingecko: 'CoinGecko id (lowercase), e.g. "bitcoin", "ethereum"',
  mfapi: 'AMFI scheme code, e.g. "118550" — find it on mfapi.in',
  googlefinance:
    'GOOGLEFINANCE symbol, e.g. "VOO", "NSE:INFY", "MUTF_IN:…" — needs Google Drive connected',
};
/** Sensible default source for an asset class (the user can override). */
function defaultSource(assetClass: AssetClass): string {
  if (assetClass === "crypto") return "coingecko";
  if (assetClass === "debt") return "mfapi"; // Indian MFs are usually debt/equity funds
  if (assetClass === "equity") return "googlefinance";
  return "";
}

/** Shared ticker + source inputs. Live value = units held × fetched price, so
 *  it only helps holdings whose buys are recorded with units. */
function LivePriceFields({
  priceSource,
  setPriceSource,
  ticker,
  setTicker,
}: {
  priceSource: string;
  setPriceSource: (v: string) => void;
  ticker: string;
  setTicker: (v: string) => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="rounded-lg bg-slate-50 p-3">
      <div className="mb-2 text-xs font-medium text-slate-500">
        Live price (optional) — auto-updates value from units × latest price
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Field label="Source">
          <Select value={priceSource} onChange={setPriceSource} options={PRICE_SOURCE_OPTIONS} />
        </Field>
        <div className="col-span-2">
          <Field label="Ticker / code">
            <TextInput value={ticker} onChange={setTicker} placeholder={priceSource ? "e.g. NSE:INFY, VOO, MUTF_IN:…" : "—"} />
          </Field>
        </div>
      </div>
      {priceSource && (
        <p className="mt-1 text-xs text-slate-400">
          {TICKER_HINT[priceSource]}
          {priceSource === "googlefinance" && (
            <>
              {" ("}
              <button
                type="button"
                onClick={() => navigate("settings")}
                className="text-blue-600 underline"
              >
                Settings
              </button>
              {")"}
            </>
          )}
        </p>
      )}
    </div>
  );
}
// `opening` is created by the legacy-onboarding flow, not added manually here.
const EVENT_TYPES: HoldingEventType[] = ["buy", "sell", "dividend", "valuation", "adjustment"];
// A Record, so a new order can't be added without a label.
const SORT_LABELS: Record<HoldingSort, string> = {
  "value-desc": "Sort: Highest value",
  "value-asc": "Sort: Lowest value",
  "return-desc": "Sort: Best return",
  "return-asc": "Sort: Worst return",
  name: "Sort: Name",
  type: "Sort: Type",
};
const SORT_OPTIONS = Object.entries(SORT_LABELS).map(([value, label]) => ({ value, label }));
const EVENT_TYPE_LABELS: Record<HoldingEventType, string> = {
  buy: "Buy",
  sell: "Sell",
  dividend: "Dividend received",
  valuation: "Update current value",
  adjustment: "Adjustment",
  opening: "Opening (cost basis)",
};

export function Investments() {
  const { state, store, sync } = usePortfolio();
  const [showHoldingForm, setShowHoldingForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [addFor, setAddFor] = useState<string | null>(null); // quick "add transaction" target

  const byHolding = useMemo(() => eventsByHolding(state), [state]);
  const today = todayIso(); // stable per calendar day → doesn't churn the memos below
  // The events the figures read: with the sale of each automatic payout at maturity that applies
  // today, so a holding paid into its account reads as sold, as that account has the money.
  const figures = useMemo(() => eventsByHoldingOn(state, today), [state, today]);
  // Display currency + a per-date FX resolver, rebuilt only when rates/settings change.
  const fxCtx = useMemo(
    () => {
      const { fx, base } = displayFx(state);
      return { base, fxAt: makeFxAt(state.fxRates, base, fx) };
    },
    // displayFx reads only fxRates + settings (display currency + overrides).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.fxRates, state.settings],
  );
  // Real past exchange rates for the blended return (fetched once in the background, then cached
  // on this device), and the rate lookup the return uses with them.
  // The dated foreign amounts the return converts, from the same flows it converts. Planned for
  // every holding that counts in returns (held ones, and settled fixed deposits with their
  // closing sale), not just the filtered ones the summary shows: changing a filter then never
  // starts a fetch, and the rates are there for whichever subset is picked.
  const returnFlows = useMemo(() => holdingNativeFlows(state.holdings, figures, today), [state.holdings, figures, today]);
  const ratePoints = useMemo(() => holdingRatePoints(returnFlows.included, fxCtx.base, today), [returnFlows, fxCtx.base, today]);
  const rateHistory = useRateHistory(ratePoints, fxCtx.base, state.fxRates, today);
  const retFx = useMemo(
    () => returnsFx(fxCtx.fxAt, rateHistory.history, fxCtx.base, state.fxRates, today),
    [fxCtx, rateHistory.history, state.fxRates, today],
  );

  // Per-holding value / display-currency value / XIRR / quality — computed ONCE per data
  // change. This is the only place the iterative per-holding XIRR runs; sort/search/filter
  // never recompute it (they read this map), so typing never re-runs a per-holding root-find.
  const rows = useMemo(() => {
    const nowFx = fxCtx.fxAt(today);
    return new Map(
      state.holdings.map((h) => {
        const archived = !!h.archived;
        const raw = figures.get(h.id) ?? [];
        const events = withFdAccrual(h, raw, today);
        // A settled (archived) holding has NO ongoing value: its worth was realized at
        // settlement and now lives in an account or new deposits. Presenting its FD accrual
        // would keep "growing" after settlement and double-count, so its value is "—" like a
        // sold-out position's. Its XIRR is the realized one once its closing sale is on record
        // (from the sale, as for a sold-out position); without that sale it is "—" too.
        const value = archived ? null : currentHoldingValue(events);
        const xirr = countsInReturns(h, raw) ? holdingXirr(events) : null;
        const baseValue = value === null ? null : tryConvert({ amount: value, currency: h.currency }, fxCtx.base, nowFx);
        // A holding is "inactive" (out of the Active view) when it's a fully-exited
        // position OR has been settled/archived:
        //  - closed: units tracked, netted to zero, AND a sell on record (a sold-out
        //    stock or matured T-bill). Reuses the domain's `isHeld` so the definitions
        //    can't drift; value-only and still-held holdings stay active.
        //  - archived: an FD that was withdrawn/renewed (its cash moved to an account).
        const inactive = !isHeld(h, events);
        // Its maturity line goes once it's settled, sold out, or a bond's payout is on record (or
        // counted as paid automatically).
        const maturityShown = maturityOpen(h, raw);
        // Paid into its account at maturity by the app (nothing recorded): said on the card.
        const paidOut = autoPayoutOf(h, byHolding.get(h.id) ?? [], state.accounts, today);
        return [h.id, { value, baseValue, xirr, quality: dataQuality(events), inactive, archived, maturityShown, paidOut }] as const;
      }),
    );
  }, [state.holdings, state.accounts, byHolding, figures, fxCtx, today]);
  // How old each value is and where it came from, and why the last refresh didn't read it (B11).
  // Apart from the rows: a refresh's record changing doesn't work out every XIRR again.
  const priceNews = usePriceNews();
  const checks = priceNews.checks;
  const readers = useMemo(() => walletAccounts(state.accounts, state.holdings), [state.accounts, state.holdings]);
  const valueNotes = useMemo(
    () =>
      new Map(
        state.holdings.map((h) => {
          const row = rows.get(h.id);
          if (!row || row.archived) return [h.id, { age: null, failure: undefined, overtaken: undefined }] as const;
          const events = withFdAccrual(h, figures.get(h.id) ?? [], today);
          const age = row.paidOut ? null : valueAge(refreshCanValue(h, events, readers), events, today, checks.checked[h.id]);
          // No value shown because a trade recorded after the value overtook it (BUG-22): say so.
          const overtaken = row.value === null && !row.inactive ? overtakenText(events) : undefined;
          // Sold out or paid out: nothing to read, so an older reason no longer applies.
          const failure = row.inactive ? undefined : shownFailure(stillFailing(checks.failed?.[h.id], events), overtaken);
          return [h.id, { age, failure, overtaken }] as const;
        }),
      ),
    [state.holdings, rows, figures, today, checks, readers],
  );

  // Settled deposits with no sale on record (settled before settling recorded one), each with
  // the sale to suggest: the user adds them one by one from the notice under the summary.
  const repairs = useMemo(
    () => repairCandidates(state.holdings, byHolding, state.transactions, state.accounts, state.holdingEvents, today, fxCtx.fxAt),
    [state.holdings, byHolding, state.transactions, state.accounts, state.holdingEvents, today, fxCtx],
  );

  // Whole-portfolio value (display currency) — the denominator for each card's
  // "% of total" weight, so allocation stays a stable property regardless of the filter.
  // Archived (settled) holdings are excluded: their cash has moved to an account, so
  // they're no longer part of the portfolio the percentages describe.
  const portfolioTotal = useMemo(() => {
    let t = 0;
    for (const r of rows.values()) if (!r.archived) t += r.baseValue ?? 0;
    return t;
  }, [rows]);

  // --- sort / filter / search ---
  const [search, setSearch] = useKeptState(HOLDINGS_LIST_KEYS.search, "");
  // Multi-select picks for types, accounts, owners, account holders and currencies.
  const [hFilter, setHFilter] = useKeptState<HoldingFilter>(HOLDINGS_LIST_KEYS.filter, {});
  const [showFilters, setShowFilters] = useKeptState("investments.showFilters", false);
  const [statusFilter, setStatusFilter] = useKeptState<"active" | "closed" | "all">(HOLDINGS_LIST_KEYS.status, "active"); // default: hide fully-exited positions
  const [sortBy, setSortBy] = useKeptState<HoldingSort>("investments.sort", "value-desc");

  // Distinct currencies across holdings — drives the currency filter (only shown when
  // there's more than one, like the account/owner filters).
  const currencies = useMemo(() => [...new Set(state.holdings.map((h) => h.currency))].sort(), [state.holdings]);

  // The filter actually applied: picks reduced to the values that exist now and dropped when
  // their control is hidden (see effectiveHoldingFilter), so a stale or hidden pick can neither
  // blank the list nor leave a phantom "filtered" badge. `status: "active"` is the DEFAULT
  // view, so it doesn't count as filtering.
  // Only accounts a holding can sit in: the picker lists exactly these, so "every account" here
  // and there is the same set (counting cards too left a phantom filter after ticking them all).
  const holdingAccounts = useMemo(() => state.accounts.filter(canHoldHoldings), [state.accounts]);
  const effH = useMemo(
    () =>
      effectiveHoldingFilter(hFilter, {
        classes: ASSET_CLASSES,
        accounts: holdingAccounts.map((a) => a.id),
        people: state.people.map((p) => p.id),
        currencies,
      }),
    [hFilter, holdingAccounts, state.people, currencies],
  );
  const peopleShown = state.people.length > 1;
  const holderShown = peopleShown && holdingAccounts.length > 0;
  const secondaryCount = holdingSecondaryCount(effH);
  const filtersActive = search.trim() !== "" || effH.types !== undefined || secondaryCount > 0 || statusFilter !== "active";
  // Shared + people (archived ones kept and labelled, as in the ledger's filters), for both the
  // owner and the account-holder filters.
  const ownerChoices = useMemo<MultiOption[]>(() => peopleChoices(state, undefined, true), [state]);
  const holderChoices = useMemo<MultiOption[]>(
    () => [...ownerChoices, { value: NO_ACCOUNT, label: "No account" }],
    [ownerChoices],
  );
  const accountChoices = useMemo<MultiOption[]>(
    () => [{ value: NO_ACCOUNT, label: "No account" }, ...accountFilterChoices(state, holdingAccounts)],
    [state, holdingAccounts],
  );
  // Whether the Filters panel would hold anything at all; with one person and one currency
  // and no accounts there is nothing to put in it, so the button stays out of the way.
  const hasSecondary = holdingAccounts.length > 0 || peopleShown || currencies.length > 1;
  const patchH = (patch: Partial<HoldingFilter>): void => setHFilter((f) => ({ ...f, ...patch }));
  const clearSecondary = (): void => patchH({ accounts: undefined, owners: undefined, holders: undefined, currencies: undefined });
  const clearFilters = (): void => {
    setSearch("");
    setStatusFilter("active");
    setHFilter({});
  };

  // The matching set (pre-sort), recomputed on a filter/search change — cheap array work.
  const appliedH = useDeferredValue(effH); // keeps ticking in a filter sheet instant
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = compileHoldingFilter(appliedH, state.accounts);
    return state.holdings.filter((h) => {
      if (statusFilter !== "all" && (rows.get(h.id)?.inactive ?? false) !== (statusFilter === "closed")) return false;
      if (!matches(h)) return false;
      if (q && !`${h.name} ${h.ticker ?? ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [state.holdings, state.accounts, rows, statusFilter, appliedH, search]);

  // Summary reflects the FILTERED set, so filtering to (say) equity / one account shows
  // that subset's value, cost and return. Only ONE blended XIRR root-find runs here, and
  // only when the matching SET changes — sorting doesn't recompute it. Per-holding XIRRs
  // stay in `rows` (never recomputed on filter).
  const summary = useMemo(() => {
    // The flows were built once for every holding that counts in returns (above); the filtered
    // set reuses them. A settled fixed deposit counts through its closing sale (its realized
    // gain); one with no sale on record, or another archived holding, is left out there.
    const agg = portfolioReturn(filtered, figures, fxCtx.base, retFx.fxAt, today, retFx.exact, subsetNativeFlows(returnFlows, filtered));
    let totalValue = 0;
    let missingFx = 0; // filtered holdings with a value we couldn't convert to base (no FX rate)
    for (const h of filtered) {
      const r = rows.get(h.id);
      if (!r) continue;
      totalValue += r.baseValue ?? 0;
      if (r.value !== null && r.baseValue === null) missingFx++;
    }
    return { agg, totalValue, missingFx, base: fxCtx.base };
  }, [filtered, figures, fxCtx, retFx, today, rows, returnFlows]);

  // Value is in the display currency at today's rate and return is the card's XIRR. A holding
  // without the figure sorted on comes last either way: one showing a dash, or one whose
  // currency has no exchange rate (the note above the list says how many).
  const visible = useMemo(() => sortHoldings(filtered, sortBy, (h) => rows.get(h.id)), [filtered, rows, sortBy]);
  const detail = state.holdings.find((h) => h.id === detailId) ?? null;
  const addForHolding = state.holdings.find((h) => h.id === addFor) ?? null;

  // Include the Google Finance provider only when Drive is configured (it needs
  // the OAuth/Sheets client). Rebuild when the client id changes OR when sync
  // state transitions (e.g. after connecting Drive makes the auth available).
  const status = useSyncStatus();
  const clientId = state.settings.drive?.clientId;
  const providers = useMemo(
    () => createPriceProviders({ googleFinance: sync.priceOracle() ?? undefined }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sync, clientId, status.phase],
  );
  const hasLivePriced = state.holdings.some((h) => h.ticker && h.priceSource) || walletAccounts(state.accounts, state.holdings).length > 0;
  const [refreshing, setRefreshing] = useState(false);
  const [priceResult, setPriceResult] = useState<PriceResult | null>(null);
  // The wallet part of the banner comes from whichever refresh STARTED last among those that
  // report: a manual refresh, or the one that follows a change to what is tracked. Advice worked
  // out before such a change ("stop tracking this token, its position counts it") is wrong after
  // it, so an older refresh that finishes later never puts its own back.
  const [walletNews, setWalletNews] = useState<WalletReport | null>(null);
  const [newsDesk] = useState(() => createLatestOnly<WalletReport>(setWalletNews));

  /** Read live prices and wallets and save what was found (price-refresh), and keep what each
   *  holding's read found (price-news): for every holding, or with `ids` just those. */
  const readPrices = async (ids?: string[]) => {
    const run = await readLivePrices(store, providers, ids);
    // Only a refresh of every holding counts as this device's last refresh: one holding read
    // after its records changed says nothing about the others (the 30-day automatic refresh).
    if (run) keepRun(store, run, { full: ids === undefined });
    return run;
  };
  const busy = refreshing || priceNews.running > 0;

  // The Refresh prices button: everything, with a spinner and a banner saying what happened.
  const refreshPrices = async (): Promise<void> => {
    setRefreshing(true);
    setPriceResult(null);
    const tellWallets = newsDesk.begin();
    const end = beginRun();
    try {
      const run = await readPrices();
      if (!run) return;
      const { created, updated } = run.wallets.done;
      const walletsUnchanged = run.wallets.wallets && "plan" in run.wallets.wallets ? run.wallets.wallets.plan.unchanged.length : 0;
      setPriceResult({
        updated: run.tickers.updated + updated + created.length,
        unchanged: run.tickers.unchanged.length + walletsUnchanged,
        skipped: run.tickers.skipped,
        found: created,
      });
      tellWallets(walletReport(run.wallets.wallets));
    } catch (e) {
      setPriceResult({ error: String(e) });
    } finally {
      end();
      setRefreshing(false);
    }
  };

  // Re-value holdings right after their own records change (a transaction added, edited or
  // removed), so the user never has to hit the global button. Quiet: the value updating in place
  // IS the feedback, and a read that fails leaves its reason on the holding (price-news).
  const revalue = (ids: string[]): Promise<void> =>
    readPrices(ids).then(
      () => undefined,
      () => undefined,
    );

  // After Track again / Stop tracking / deleting a wallet holding. What counts has changed, so the
  // holdings linked to it are read again at once, and that read's report replaces any wallet
  // advice on screen: quiet when all went well, but never silent about a read that failed (the
  // money would then be counted twice, or nowhere, with nothing saying so).
  const settleTracking = async (ids: string[]): Promise<WalletReport> => {
    const tellWallets = newsDesk.begin();
    const report = await readPrices(ids).then((run) => walletReport(run?.wallets.wallets ?? null), walletsUnread);
    tellWallets(report);
    return report;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-end gap-2">
        {hasLivePriced && (
          <Button variant="ghost" onClick={() => void refreshPrices()} disabled={busy}>
            {busy ? "Refreshing…" : "↻ Refresh prices"}
          </Button>
        )}
        <Button variant="ghost" onClick={() => setShowImport(true)}>Import CSV</Button>
        <Button onClick={() => setShowHoldingForm(true)}>+ Add holding</Button>
      </div>

      {priceNews.auto && <AutoRefreshLine news={priceNews.auto} onDismiss={dismissAutoNews} />}
      <RefreshBanner
        result={priceResult}
        wallets={walletNews}
        onDismiss={() => {
          setPriceResult(null);
          setWalletNews(null);
        }}
      />

      {state.holdings.length === 0 ? (
        <EmptyState>No holdings yet. Add your existing investments with their cost basis.</EmptyState>
      ) : (
        <>
          {/* Portfolio summary — money-weighted (XIRR) blend, in your display currency. Reflects
              the ACTIVE filter/search (all holdings when nothing is filtered). */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard
              label={filtersActive ? "Value (filtered)" : "Total value"}
              value={formatCompactMoney(summary.totalValue, summary.base)}
              title={formatMoney(summary.totalValue, summary.base)}
              sub={`${filtered.length} holding${filtered.length === 1 ? "" : "s"}${filtersActive ? ` of ${state.holdings.length}` : ""}`}
            />
            <StatCard
              label="Invested"
              value={formatCompactMoney(summary.agg.invested, summary.base)}
              title={formatMoney(summary.agg.invested, summary.base)}
              sub={approxSub("at each buy's rate", summary.agg.approximate)}
            />
            <StatCard
              label="Total gain"
              value={
                summary.agg.absoluteGain === null
                  ? "—"
                  : `${summary.agg.absoluteGain > 0 ? "+" : ""}${formatCompactMoney(summary.agg.absoluteGain, summary.base)}`
              }
              title={summary.agg.absoluteGain === null ? undefined : formatMoney(summary.agg.absoluteGain, summary.base)}
              valueClass={
                summary.agg.absoluteGain === null || summary.agg.absoluteGain === 0
                  ? "text-slate-800"
                  : summary.agg.absoluteGain > 0
                    ? "text-emerald-600"
                    : "text-red-600"
              }
              sub={approxSub(
                summary.agg.absoluteGain !== null && summary.agg.invested > 0 ? formatPercent(summary.agg.absoluteGain / summary.agg.invested) : undefined,
                summary.agg.approximate,
              )}
            />
            <StatCard
              label="Blended XIRR"
              value={formatPercent(summary.agg.xirr)}
              valueClass={
                summary.agg.xirr === null || summary.agg.xirr === 0 ? "text-slate-800" : summary.agg.xirr > 0 ? "text-emerald-600" : "text-red-600"
              }
              sub={approxSub(`${summary.agg.included} of ${summary.agg.total} holdings`, summary.agg.approximate)}
            />
          </div>

          {/* Foreign-currency returns are in the display currency, converting each buy, sale and
              dividend at the exchange rate of its own day. Say so when any of those days had no
              known rate and a later one stood in. */}
          <ApproxRatesNote count={summary.agg.approximate} what={["holding", "holdings"]} fetching={rateHistory.fetching} />

          {/* Honest scoping: return metrics can only cover holdings with a cost basis + a
              price; value-only / unpriced holdings count toward Total value but not returns. */}
          {summary.agg.included < summary.agg.total && (
            <p className="-mt-1 text-xs text-slate-400">
              Invested, gain &amp; XIRR cover the {summary.agg.included} of {summary.agg.total} holdings with a recorded cost basis, a
              current price and a usable exchange rate. Value-only or unpriced holdings count toward{" "}
              {filtersActive ? "Value" : "Total value"} only{summary.missingFx > 0 ? "; those with no exchange rate are excluded (see below)" : ""}.
            </p>
          )}
          {summary.missingFx > 0 && (
            <p className="-mt-1 text-xs text-amber-700">
              {missingRateNote(summary.missingFx, sortBy)}
            </p>
          )}
          <FdRepairNotice candidates={repairs} />

          {/* Search / filter / sort — pure UI over the memoized figures (no recompute). */}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <div className="col-span-2 sm:w-52">
              <TextInput value={search} onChange={setSearch} placeholder="Search name or ticker…" />
            </div>
            <div className="sm:w-44">
              <MultiSelect
                title="Types"
                allLabel="All types"
                options={ASSET_CLASSES.map((c) => ({ value: c, label: ASSET_CLASS_LABELS[c] }))}
                value={effH.types}
                onChange={(c) => patchH({ types: c })}
              />
            </div>
            <div className="sm:w-44">
              <Select
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as "active" | "closed" | "all")}
                options={[
                  { value: "active", label: "Active (held)" },
                  { value: "closed", label: "Closed (sold/matured/settled)" },
                  { value: "all", label: "All (incl. closed)" },
                ]}
              />
            </div>
            <div className="sm:w-48">
              <Select
                value={sortBy}
                onChange={(v) => setSortBy(v as HoldingSort)}
                options={SORT_OPTIONS}
                ariaLabel="Order of the holdings"
              />
            </div>
            {hasSecondary && (
              <FiltersButton open={showFilters} onToggle={() => setShowFilters((o) => !o)} count={secondaryCount} />
            )}
            <span className="col-span-2 text-right text-xs text-slate-400 sm:ml-auto">
              {visible.length} of {state.holdings.length}
            </span>
          </div>

          {hasSecondary && showFilters && (
            <FiltersPanel onClear={secondaryCount > 0 ? clearSecondary : undefined}>
              {holdingAccounts.length > 0 && (
                <Field label="Account">
                  <MultiSelect
                    title="Accounts"
                    allLabel="All accounts"
                    options={accountChoices}
                    value={effH.accounts}
                    onChange={(c) => patchH({ accounts: c })}
                  />
                </Field>
              )}
              {/* Two different people: whose holding it is, and whose name its account is in. */}
              {peopleShown && (
                <Field label="Owner">
                  <MultiSelect
                    title="Owners"
                    allLabel="All owners"
                    options={ownerChoices}
                    value={effH.owners}
                    onChange={(c) => patchH({ owners: c })}
                  />
                </Field>
              )}
              {holderShown && (
                <Field label="Account holder">
                  <MultiSelect
                    title="Account holders"
                    allLabel="All holders"
                    options={holderChoices}
                    value={effH.holders}
                    onChange={(c) => patchH({ holders: c })}
                  />
                </Field>
              )}
              {currencies.length > 1 && (
                <Field label="Currency">
                  <MultiSelect
                    title="Currencies"
                    allLabel="All currencies"
                    options={currencies.map((c) => ({ value: c, label: c }))}
                    value={effH.currencies}
                    onChange={(c) => patchH({ currencies: c })}
                  />
                </Field>
              )}
            </FiltersPanel>
          )}

          {visible.length === 0 ? (
            filtersActive ? (
              <EmptyState>
                No holdings match your filters.{" "}
                <button className="font-medium text-blue-600 hover:underline" onClick={clearFilters}>
                  Clear filters
                </button>
              </EmptyState>
            ) : (
              // Not filtered, yet nothing shows → every holding is closed (hidden by the
              // default Active view). Offer the way out rather than blaming filters.
              <EmptyState>
                All {state.holdings.length} holding{state.holdings.length === 1 ? " is" : "s are"} closed (sold, matured or settled).{" "}
                <button className="font-medium text-blue-600 hover:underline" onClick={() => setStatusFilter("all")}>
                  Show all
                </button>
              </EmptyState>
            )
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {visible.map((h) => {
                const m = rows.get(h.id);
                const notes = valueNotes.get(h.id);
                const value = m?.value ?? null;
                const xirr = m?.xirr ?? null;
                const quality = m?.quality ?? "value-only";
                // A settled (archived) holding isn't part of the live portfolio, so a
                // "% of total" against the active denominator would be misleading — omit it.
                const alloc = !m?.archived && portfolioTotal > 0 && m?.baseValue != null ? m.baseValue / portfolioTotal : null;
                // A settled FD, or a bond sold out or paid out, has no maturity to advertise (F5).
                const maturity = m?.maturityShown ? fdMaturityInfo(h, today) : null;
                return (
                  <Card key={h.id} className="hover:border-blue-300">
                    <div className="cursor-pointer" onClick={() => setDetailId(h.id)}>
                      <div className="flex items-start justify-between">
                        <div>
                          <div className="font-medium text-slate-800">{h.name}</div>
                          <div className="text-xs text-slate-400">
                            {ownerLabel(state, h.personId)} · <span className="capitalize">{h.assetClass}</span>
                            {h.accountId && <> · {accountLabelById(state, h.accountId, { vsOwner: h.personId })}</>}
                          </div>
                          {maturity && <div className={`mt-0.5 text-xs ${fdMaturityTone(maturity)}`}>{fdMaturityText(maturity)}</div>}
                          {m?.paidOut && (
                            <div className="mt-0.5 text-xs text-slate-500">
                              Paid into {m.paidOut.account.name} on {formatDate(m.paidOut.date)}
                            </div>
                          )}
                        </div>
                        {m?.archived ? (
                          <Badge tone="slate">{h.onchain ? "not tracked" : "settled"}</Badge>
                        ) : m?.paidOut ? (
                          <Badge tone="slate">paid out</Badge>
                        ) : (
                          <span className="shrink-0 whitespace-nowrap">
                            <Badge tone={QUALITY_TONE[quality]}>{QUALITY_LABEL[quality]}</Badge>
                          </span>
                        )}
                      </div>
                      <div className="mt-3 flex items-end justify-between">
                        <div className="text-lg font-semibold text-slate-800">
                          {value === null ? "—" : formatMoney(value, h.currency)}
                          {alloc !== null && (
                            <span className="ml-2 text-xs font-normal text-slate-400">{(alloc * 100).toFixed(1)}% of total</span>
                          )}
                        </div>
                        <div className="text-sm text-slate-500">XIRR {formatPercent(xirr)}</div>
                      </div>
                      {notes?.age && <ValueAgeLine age={notes.age} />}
                      {notes?.overtaken && <div className="mt-1 text-xs text-amber-700">{notes.overtaken}.</div>}
                      {notes?.failure && <div className="mt-1 text-xs text-amber-700">Last refresh: {notes.failure}.</div>}
                    </div>
                    <div className="mt-3 flex justify-between border-t border-slate-100 pt-2">
                      <button onClick={() => setDetailId(h.id)} className="text-xs text-slate-500 hover:underline">
                        View &amp; history
                      </button>
                      {/* A settled deposit takes no more money: a deposit after its closing sale would
                          reopen it and quietly take its gain out of the returns. */}
                      {!(h.fd && h.archived && closingSale(byHolding.get(h.id) ?? [])) && (
                        <button onClick={() => setAddFor(h.id)} className="text-xs font-medium text-blue-600 hover:underline">
                          + Add transaction
                        </button>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {showImport && <ImportHoldings onClose={() => setShowImport(false)} />}
      {showHoldingForm && (
        <HoldingForm
          onClose={() => setShowHoldingForm(false)}
          onSaved={(hadLiveSource) => {
            setShowHoldingForm(false);
            // Auto-fetch the price immediately so a live-priced holding shows a
            // value without a separate click — matching the "it should just
            // fetch" expectation.
            if (hadLiveSource) void refreshPrices();
          }}
        />
      )}
      {detail && (
        <HoldingDetail
          holding={detail}
          events={byHolding.get(detail.id) ?? []}
          onClose={() => setDetailId(null)}
          onLivePriceSaved={() => void revalue([detail.id])}
          onTrackingChanged={settleTracking}
          // Closed only once the holding is gone: a delete that wasn't saved leaves the dialog
          // open, with somewhere to say so. The linked holdings are read again in the background.
          onDelete={async (cashChange) => {
            await deleteHolding(store, detail, (ids) => void settleTracking(ids), { cashChange });
            setDetailId(null);
          }}
        />
      )}
      {addForHolding && (
        <EventForm
          holdingId={addForHolding.id}
          currency={addForHolding.currency}
          incomeMode={addForHolding.incomeMode}
          holding={addForHolding}
          onClose={() => setAddFor(null)}
          onSave={async (ev, link) => {
            // Once the write has persisted, refetch just that holding's price. A refused save
            // throws, and the form stays open to say why.
            await (link ? store.saveHoldingEventWithLink(ev, link) : store.saveHoldingEvent(ev));
            setAddFor(null);
            void revalue([addForHolding.id]);
          }}
        />
      )}
    </div>
  );
}

function HoldingForm({
  initial,
  onClose,
  onSaved,
}: {
  initial?: Holding | null;
  onClose: () => void;
  onSaved: (hadLiveSource: boolean) => void;
}) {
  const { state, store } = usePortfolio();
  const [name, setName] = useState(initial?.name ?? "");
  const [personId, setPersonId] = useState(initial?.personId ?? state.people[0]?.id ?? SHARED);
  const [accountId, setAccountId] = useState(initial?.accountId ?? ""); // broker/account this lot sits in
  // An existing FD must be debt (the "fd ⇒ debt" invariant). A legacy holding with
  // fd terms on a non-debt class (from the old fd-account trigger) opens AS debt, so
  // the checked FD box matches what Save will keep — instead of silently dropping fd.
  const [assetClass, setAssetClass] = useState<AssetClass>(
    initial?.fd && initial.assetClass !== "debt" ? "debt" : (initial?.assetClass ?? "equity"),
  );
  const [currency, setCurrency] = useState(initial?.currency ?? state.settings.displayCurrency);

  // Picking the broker account defaults the currency + owner to it (a holding
  // usually trades in its account's currency); both stay overridable.
  // A holding's amounts are plain numbers in its currency, so once it has history its currency
  // is locked, as an account's is: changing it would re-label every amount without converting
  // it (BUG-09). For the same reason picking an account fills in the currency and owner only
  // for a new holding.
  const currencyLocked = initial ? state.holdingEvents.some((e) => e.holdingId === initial.id) : false;
  const pickAccount = (id: string): void => {
    setAccountId(id);
    const acc = state.accounts.find((a) => a.id === id);
    if (acc && !initial) {
      setCurrency(acc.currency);
      setPersonId(acc.personId);
    }
  };
  const [incomeMode, setIncomeMode] = useState<IncomeMode>(initial?.incomeMode ?? "accumulating");
  // Cash link (cash-link.ts): the account this holding's money moves through, and from when.
  const [cashAccountId, setCashAccountId] = useState(initial?.cashAccountId ?? "");
  const [cashLinkFrom, setCashLinkFrom] = useState(initial?.cashLinkFrom ?? todayIso());
  // "Pay it into this account at maturity" (cash-link `autoPayoutOf`), and what a holding that
  // isn't a deposit pays then.
  const [autoPay, setAutoPay] = useState(Boolean(initial?.autoPayout));
  const [autoPayAmount, setAutoPayAmount] = useState(initial?.autoPayout?.amount !== undefined ? String(initial.autoPayout.amount) : "");
  const [priceSource, setPriceSource] = useState<string>(
    initial?.priceSource ?? defaultSource(initial?.assetClass ?? "equity"),
  );
  const [ticker, setTicker] = useState(initial?.ticker ?? "");
  // Onboarding (NEW holdings only). Raw strings; parsed at save. Editing an
  // existing holding manages its lots via the transaction history instead.
  const [quantity, setQuantity] = useState("");
  const [invested, setInvested] = useState("");
  const [startDate, setStartDate] = useState("");
  const [currentValue, setCurrentValue] = useState("");
  // Fixed-deposit auto-accrual (opt-in). Offered for a debt holding or an FD-type
  // account; the value is then computed from the deposit principal by compound
  // interest, and a manual valuation re-bases (overrides) it.
  const [fdEnabled, setFdEnabled] = useState(Boolean(initial?.fd));
  const [fdRate, setFdRate] = useState(initial?.fd ? String(initial.fd.ratePct) : "");
  const [fdCompounding, setFdCompounding] = useState<FdCompounding>(initial?.fd?.compounding ?? "quarterly");
  const [fdMaturity, setFdMaturity] = useState(initial?.fd?.maturityDate ?? "");
  // A bond's or bill's own maturity date (not a deposit's), and the US Treasury lookup that can
  // fill it in. The CUSIP typed for the lookup isn't stored.
  const [maturity, setMaturity] = useState(initial?.maturityDate ?? "");
  const [cusipText, setCusipText] = useState("");
  const [lookup, setLookup] = useState<{ busy: boolean; found?: string; error?: string }>({ busy: false });
  const lookupRun = useRef(0);
  // An answer still on its way no longer applies: the CUSIP or the date was changed, or the
  // lookup was hidden (another class, or ticked as a deposit), so Save isn't held for it.
  const stopLookup = (): void => {
    lookupRun.current++;
    setLookup({ busy: false });
  };
  // Tenure is a helper that fills the maturity date (banks quote "1 year" / "444
  // days"); typing a maturity date directly clears it, so the two never disagree.
  const [tenure, setTenure] = useState("");
  // The maturity as it was before a tenure started driving it, so clearing the
  // tenure puts it back instead of leaving the tenure-derived date behind.
  const [maturityBeforeTenure, setMaturityBeforeTenure] = useState("");
  const [tenureUnit, setTenureUnit] = useState<TenureUnit>("months");
  // Errors show only after a Save attempt, so a fresh form isn't covered in red.
  const [triedSave, setTriedSave] = useState(false);
  // When editing, the FD's deposit date is its earliest recorded deposit (the form
  // doesn't edit lots); it anchors the tenure helper and the maturity check.
  const existingDepositDate = useMemo(
    () => (initial ? firstDepositDate(state.holdingEvents.filter((e) => e.holdingId === initial.id)) : ""),
    [initial, state.holdingEvents],
  );

  // Default the price source to match the asset class until the user touches it.
  const pickAssetClass = (v: AssetClass): void => {
    setPriceSource((cur) => (cur === defaultSource(assetClass) ? defaultSource(v) : cur));
    setAssetClass(v);
    if (v !== "debt") stopLookup(); // only debt offers the lookup
    // Leaving the debt class means it's no longer an FD — drop the FD toggle so it
    // can't linger (stale "Deposit amount" label, or FD terms saved on, say, gold).
    if (v !== "debt") setFdEnabled(false);
  };

  const num = (s: string): number | null => {
    const n = Number(s);
    return s.trim() !== "" && Number.isFinite(n) ? n : null;
  };

  // Asset accounts a holding can sit in (bank / FD / real estate / brokerage /
  // crypto / cash) — but ALWAYS include the holding's CURRENT account even if it
  // falls outside that filter (e.g. one set earlier on a now-archived or debt
  // account), so the Select's value always matches an option and editing other
  // fields can never silently blank/drop the existing account link.
  const accountChoices = holdingAccountOptions(state);
  if (initial?.accountId && !accountChoices.some((o) => o.value === initial.accountId)) {
    const a = state.accounts.find((x) => x.id === initial.accountId);
    if (a) accountChoices.push({ value: a.id, label: accountLabel(state, a, { currency: true }) });
  }
  // Field visibility follows the asset class, so each kind of holding shows only
  // what applies to it:
  //  - FD auto-accrual: a debt holding (or an existing FD being edited).
  //  - Live pricing (ticker + price source) AND a unit quantity: only classes that
  //    are valued by units × price — equity, crypto, and debt mutual funds — and
  //    NOT an FD (its value accrues, it has no ticker). Gold / real estate / cash /
  //    other are amount-based: no ticker, no units, just cost + current value.
  // A wallet holding's value is read from the wallet, never calculated as a fixed deposit.
  const showFd = !initial?.onchain && (assetClass === "debt" || Boolean(initial?.fd));
  // A wallet holding's value comes from its wallet, so it takes no ticker; its account (the
  // wallet) and currency (the USD the values are written in) are fixed for the same reason.
  const walletLinked = Boolean(initial?.onchain);
  const showLivePricing =
    !walletLinked && (assetClass === "equity" || assetClass === "crypto" || assetClass === "debt") && !fdEnabled;
  const livePriced = showLivePricing && Boolean(priceSource && ticker.trim());
  // Enabling FD means it's a debt instrument — auto-select the class so the user
  // doesn't have to set it separately (answers "when I pick FD, choose debt").
  const toggleFd = (on: boolean): void => {
    setFdEnabled(on);
    if (on) stopLookup(); // a deposit has its own date, and no lookup
    if (on && assetClass !== "debt") setAssetClass("debt");
    // Re-derive the maturity on (re)enabling, in case the deposit date changed
    // while the FD box was hidden.
    if (on) applyTenure(depositDate, tenure, tenureUnit);
  };

  const isFd = assetClass === "debt" && fdEnabled;
  const depositDate = initial ? existingDepositDate : startDate;
  // Recompute the maturity from the tenure whenever either end of it changes.
  const applyTenure = (start: string, n: string, unit: TenureUnit): void => {
    if (n.trim() === "") return;
    const end = start ? addTenureIso(start, Number(n), unit) : null;
    setFdMaturity(end ?? "");
  };
  const changeTenure = (n: string): void => {
    if (tenure.trim() === "" && n.trim() !== "") setMaturityBeforeTenure(fdMaturity);
    setTenure(n);
    if (n.trim() === "") setFdMaturity(maturityBeforeTenure);
    else applyTenure(depositDate, n, tenureUnit);
  };
  const changeTenureUnit = (u: TenureUnit): void => {
    setTenureUnit(u);
    applyTenure(depositDate, tenure, u);
  };
  // Applied even while the FD box is hidden (unticked / another class), so a tenure
  // kept in state can never be shown against a stale maturity when it comes back.
  const changeStartDate = (d: string): void => {
    setStartDate(d);
    applyTenure(d, tenure, tenureUnit);
  };
  const changeMaturity = (d: string): void => {
    setFdMaturity(d);
    setTenure("");
  };
  const fdErrors: FdFormErrors = isFd
    ? validateFdInput({
        isNew: !initial,
        principal: num(invested),
        startDate: depositDate,
        ratePct: num(fdRate),
        tenure,
        maturityDate: fdMaturity,
        today: todayIso(),
        stored: initial?.fd,
      })
    : {};
  const shownFdErrors: FdFormErrors = triedSave ? fdErrors : {};
  // Live estimate for a new FD, once the terms are complete enough to compute.
  const fdPreview = ((): { today: number; atMaturity: number | null } | null => {
    if (!isFd || initial) return null;
    const p = num(invested);
    const r = num(fdRate);
    if (p === null || !(p > 0) || r === null || !(r > 0) || fdErrors.startDate) return null;
    const terms: FdTerms = { ratePct: r, compounding: fdCompounding, maturityDate: fdErrors.maturityDate ? undefined : fdMaturity || undefined };
    return {
      today: fdValue(p, terms, startDate, todayIso()),
      atMaturity: terms.maturityDate ? fdValue(p, terms, startDate, terms.maturityDate) : null,
    };
  })();

  // Linkable: asset accounts in the holding's currency (and the current link, so editing never
  // drops it silently). A wallet holding's money isn't in an account. A settled or untracked
  // holding offers no new link: its history is done, and a link could count money twice.
  const showCashLink = !walletLinked && (!initial?.archived || Boolean(initial?.cashAccountId));
  // A settled holding's link can only be kept or removed: moving it to another account or an
  // earlier day would rewrite money that already arrived.
  const cashLocked = Boolean(initial?.archived && initial.cashAccountId);
  const cashChoices = state.accounts
    .filter((a) =>
      cashLocked ? a.id === initial?.cashAccountId : a.id === cashAccountId || (isAssetAccount(a) && !a.archived && a.currency === currency),
    )
    .map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) }));
  // A link to an account that was deleted still shows, so the select says what is stored.
  const cashAccountGone = cashAccountId !== "" && !state.accounts.some((a) => a.id === cashAccountId);
  if (cashAccountGone) cashChoices.push({ value: cashAccountId, label: "An account that no longer exists" });
  const cashDateLocked = cashLocked && cashAccountId === initial?.cashAccountId && isValidIsoDate(initial?.cashLinkFrom ?? "");
  const cashLinkProblem = !showCashLink || !cashAccountId
    ? undefined
    : cashAccountGone
      ? "The linked account no longer exists. Choose another account, or Not linked."
      : (cashLinkError({ currency, onchain: initial?.onchain }, state.accounts.find((a) => a.id === cashAccountId)) ??
        (isValidIsoDate(cashLinkFrom) ? undefined : "Enter the date the link starts (dd/mm/yyyy)"));
  // A fixed deposit's opening counts as money out of the linked account; a plain holding's doesn't.
  const fdSwitchMovesCash = Boolean(initial?.cashAccountId && cashAccountId && Boolean(initial?.fd) !== fdEnabled);

  // Any holding of a class that matures (a bond, a treasury bill, a gold bond) can have a date,
  // except a deposit (it has its own above) and a wallet holding.
  const showMaturity = offersMaturityDate(assetClass, isFd, walletLinked);
  const maturityError = showMaturity && maturity !== "" && !isValidIsoDate(maturity) ? "Enter a valid maturity date (dd/mm/yyyy)" : undefined;
  // Paying out at maturity needs a linked account and a maturity date (a deposit's, or a bond's
  // or bill's). A settled holding is done, so it isn't offered, nor is a deposit that pays its
  // interest out: its value on the day can't be worked out from its terms.
  const payoutDate = isFd ? fdMaturity : showMaturity ? maturity : "";
  const payoutAccount = state.accounts.find((a) => a.id === cashAccountId);
  const showAutoPay =
    showCashLink && !initial?.archived && payoutAccount !== undefined && isValidIsoDate(payoutDate) && !(isFd && incomeMode === "payout");
  const autoPayError =
    showAutoPay && autoPay && !isFd && !((num(autoPayAmount) ?? 0) > 0) ? "Enter what it pays at maturity, like 10000" : undefined;
  const runLookup = async (): Promise<void> => {
    const run = ++lookupRun.current;
    setLookup({ busy: true });
    const r = await lookupTreasuryMaturity(cusipText);
    if (run !== lookupRun.current) return; // a newer lookup, or an edit of the CUSIP, came since
    if (r.ok) {
      setMaturity(r.maturityDate);
      setLookup({ busy: false, found: `${r.label} found: its maturity date is filled in above.` });
    } else {
      setLookup({ busy: false, error: r.error });
    }
  };
  const changeCusip = (v: string): void => {
    stopLookup(); // an answer for the old text no longer applies
    setCusipText(v);
  };

  // The holding as Save would store it: shared with the at-maturity hint, so the hint says what
  // the app will really do with it.
  const holdingDraft = (id: ID): Holding => {
    // FD terms only for a DEBT holding with FD enabled and a valid rate — the
    // `assetClass === "debt"` gate enforces the "fd ⇒ debt" invariant, so
    // reclassifying off debt (even for an existing FD) drops the FD instead of
    // leaving e.g. a gold holding that auto-accrues interest.
    const rate = num(fdRate);
    const fd: FdTerms | undefined =
      assetClass === "debt" && fdEnabled && rate !== null && rate > 0
        ? { ratePct: rate, compounding: fdCompounding, maturityDate: fdMaturity || undefined }
        : undefined;
    return {
      ...initial, // preserve fields not edited here (e.g. archived)
      id,
      name: name.trim(),
      personId,
      accountId: accountId || undefined,
      assetClass,
      currency,
      incomeMode,
      // Only store live-pricing on a priceable holding — an FD / gold / cash etc.
      // carries no ticker (and clearing it means changing the class drops a stale one).
      ticker: showLivePricing ? ticker.trim() || undefined : undefined,
      priceSource: showLivePricing && priceSource ? (priceSource as PriceSource) : undefined,
      fd,
      // Only where the form offers it: becoming a deposit, or a class that doesn't mature, drops it.
      maturityDate: maturityDateToSave(assetClass, isFd, walletLinked, maturity),
      // Not editable here (a wallet holding, or a settled one with no link): kept as it was.
      cashAccountId: showCashLink ? cashAccountId || undefined : initial?.cashAccountId,
      cashLinkFrom: showCashLink ? (cashAccountId ? cashLinkFrom : undefined) : initial?.cashLinkFrom,
      // Only where it's offered and ticked: without a link or a date it couldn't pay anything.
      autoPayout: autoPayoutToSave(showAutoPay, autoPay, isFd, num(autoPayAmount)),
    };
  };

  // The event a new holding starts with (Save records it), or null when nothing was typed.
  const firstEvent = (holdingId: ID, id: ID): HoldingEvent | null => {
    // Only honour a unit quantity when the Quantity field was actually shown
    // (live-priceable class). Otherwise a value typed for equity then reclassified
    // to FD/gold/cash would leak in as phantom units on an amount-based holding.
    const qty = showLivePricing ? num(quantity) : null;
    const cost = num(invested);
    const date = startDate || todayIso();
    // Quantity AND cost → a real BUY (units × price): live-priceable AND a true
    // cost basis for XIRR/gain.
    if (qty !== null && qty > 0 && cost !== null && cost > 0) return { id, holdingId, date, type: "buy", units: qty, price: cost / qty };
    // Quantity but NO cost → an UNKNOWN-BASIS opening (units, no amount). Still
    // live-priceable (netUnits counts opening units), but NOT a zero-cost buy,
    // so it shows as "cost-estimate", not "complete", and a later sale doesn't
    // report the whole proceeds as a (fake) gain.
    if (qty !== null && qty > 0) return { id, holdingId, date, type: "opening", units: qty };
    // Cost but no quantity → amount-only cost basis. Can't be live-priced (no
    // units); value comes from the manual "current value" valuation below.
    if (cost !== null && cost > 0) return { id, holdingId, date, type: "opening", amount: cost };
    return null;
  };

  // What the app will do at maturity with the holding as it would be saved: its stored events,
  // or for a new one the event Save starts it with. "off" when the switch isn't ticked.
  const payoutPreview = ((): ReturnType<typeof autoPayoutState> => {
    if (!showAutoPay || !autoPay) return "off";
    const id = initial?.id ?? "holding-being-entered";
    const first = initial ? null : firstEvent(id, "event-being-entered");
    const events = initial ? state.holdingEvents.filter((e) => e.holdingId === id) : first ? [first] : [];
    return autoPayoutState(holdingDraft(id), events, state.accounts, todayIso());
  })();

  const save = async (): Promise<void> => {
    if (!name.trim() || cashLinkProblem) return;
    if (Object.keys(fdErrors).length > 0 || maturityError || autoPayError) {
      setTriedSave(true);
      return;
    }
    const holding = holdingDraft(initial?.id ?? newId());
    await store.saveHolding(holding);

    // Editing an existing holding only updates its properties; its lots/events
    // are managed in the detail view, so skip the onboarding-event creation.
    if (initial) {
      onSaved(livePriced);
      return;
    }

    const first = firstEvent(holding.id, newId());
    if (first) await store.saveHoldingEvent(first);
    // A manual current value only makes sense when there's no live source to
    // fetch it; otherwise the refresh provides it (units × live price). A new FD is
    // valued by its interest, so the field is hidden and any value typed before
    // ticking "fixed deposit" is ignored (it would override the accrual from day one).
    const valueNum = num(currentValue);
    if (!livePriced && !isFd && valueNum !== null && valueNum >= 0) {
      await store.saveHoldingEvent({
        id: newId(),
        holdingId: holding.id,
        date: todayIso(),
        type: "valuation",
        amount: valueNum,
      });
    }
    onSaved(livePriced);
  };

  return (
    <Modal title={initial ? "Edit holding" : "Add holding"} onClose={onClose} wide>
      <div className="space-y-3">
        <Field label="Name">
          <TextInput value={name} onChange={setName} placeholder="e.g. Nifty 50 Index Fund" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Owner">
            <Select value={personId} onChange={setPersonId} options={personOptions(state, true, personId)} />
          </Field>
          <Field label="Account / broker" hint={walletLinked ? "Fixed: this holding's value is read from this wallet." : undefined}>
            <Select
              value={accountId}
              onChange={pickAccount}
              disabled={walletLinked}
              options={[{ value: "", label: "— none —" }, ...accountChoices]}
            />
          </Field>
          <Field
            label="Currency"
            hint={
              walletLinked
                ? "Fixed: wallet values are recorded in US dollars."
                : currencyLocked
                  ? `Locked: this holding's history is in ${initial?.currency}, and changing it would mis-state those amounts. Add a new holding for another currency.`
                  : undefined
            }
          >
            <Select
              value={currency}
              onChange={setCurrency}
              disabled={walletLinked || currencyLocked}
              options={CURRENCY_CHOICES.map((c) => ({ value: c, label: c }))}
            />
          </Field>
          <Field label="Asset class">
            <Select
              value={assetClass}
              onChange={(v) => pickAssetClass(v as AssetClass)}
              options={ASSET_CLASSES.map((c) => ({ value: c, label: ASSET_CLASS_LABELS[c] }))}
            />
          </Field>
          {!isFd && (
            <Field label="Dividends">
              <Select
                value={incomeMode}
                onChange={(v) => setIncomeMode(v as IncomeMode)}
                options={[
                  { value: "accumulating", label: "Reinvested (growth)" },
                  { value: "payout", label: "Paid out (income)" },
                ]}
              />
            </Field>
          )}
        </div>
        {!isFd && (
          <p className="text-xs text-slate-400">
            {incomeMode === "accumulating"
              ? "Growth funds reinvest dividends into the price, so you don't log them separately."
              : "Income funds pay cash dividends — you'll log each payout, and it counts toward returns."}
          </p>
        )}

        {showFd && (
          <div className="rounded-lg bg-slate-50 p-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input type="checkbox" checked={fdEnabled} onChange={(e) => toggleFd(e.target.checked)} />
              This is a fixed deposit (value is calculated from the interest)
            </label>
            {isFd && (
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {!initial && (
                    <>
                      <Field label="Deposit amount" error={shownFdErrors.principal}>
                        <NumberInput value={invested} onChange={setInvested} placeholder="e.g. 100000" />
                      </Field>
                      <Field label="Deposit date" error={shownFdErrors.startDate}>
                        <TextInput value={startDate} onChange={changeStartDate} type="date" />
                      </Field>
                    </>
                  )}
                  <Field label="Interest rate (% p.a.)" error={shownFdErrors.ratePct}>
                    <NumberInput value={fdRate} onChange={setFdRate} placeholder="e.g. 7.1" />
                  </Field>
                  <Field label="Compounding">
                    <Select
                      value={fdCompounding}
                      onChange={(v) => setFdCompounding(v as FdCompounding)}
                      // Same crediting frequencies as savings interest, plus an FD-only "simple".
                      options={[...INTEREST_FREQUENCY_OPTIONS, { value: "simple", label: "Simple (no compounding)" }]}
                    />
                  </Field>
                  {/* Editing an FD with no recorded deposit: there's no date to count a
                      tenure from, so offer only the maturity date. */}
                  {(!initial || depositDate) && (
                    <Field
                      label="Tenure"
                      hint={depositDate ? undefined : "Enter the deposit date first"}
                      error={shownFdErrors.tenure}
                    >
                      <div className="flex gap-2">
                        <NumberInput value={tenure} onChange={changeTenure} placeholder="e.g. 12" />
                        <Select
                          value={tenureUnit}
                          onChange={(v) => changeTenureUnit(v as TenureUnit)}
                          options={[
                            { value: "days", label: "days" },
                            { value: "months", label: "months" },
                            { value: "years", label: "years" },
                          ]}
                        />
                      </div>
                    </Field>
                  )}
                  <Field
                    label={initial ? "Maturity date (optional)" : "Maturity date"}
                    hint={tenure.trim() !== "" && fdMaturity ? "Filled in from the tenure" : "Or type it directly"}
                    error={shownFdErrors.maturityDate}
                  >
                    <TextInput value={fdMaturity} onChange={changeMaturity} type="date" />
                  </Field>
                  <Field label="Interest">
                    <Select
                      value={incomeMode}
                      onChange={(v) => setIncomeMode(v as IncomeMode)}
                      options={[
                        { value: "accumulating", label: "Cumulative (reinvested)" },
                        { value: "payout", label: "Paid out to my account" },
                      ]}
                    />
                  </Field>
                </div>
                {incomeMode === "payout" ? (
                  <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800">
                    A payout FD isn't valued automatically: log each interest payout as a dividend and update its
                    value from its detail view. Choose "Cumulative" if the bank adds the interest to the deposit.
                  </p>
                ) : fdPreview ? (
                  <p className="text-sm text-slate-700">
                    Estimated value today{" "}
                    <span className="font-semibold">{formatMoney(fdPreview.today, currency)}</span>
                    {fdPreview.atMaturity !== null && (
                      <>
                        {" "}
                        · at maturity ({formatDate(fdMaturity)}){" "}
                        <span className="font-semibold">{formatMoney(fdPreview.atMaturity, currency)}</span>
                      </>
                    )}
                  </p>
                ) : null}
                <p className="text-xs text-slate-400">
                  {initial
                    ? "Value accrues from your deposit (or latest manual valuation) to today. "
                    : "The value grows from the deposit date to today. "}
                  It's an estimate (banks round and deduct TDS); add a valuation from the holding's detail view any time
                  to match your bank statement.
                </p>
              </div>
            )}
          </div>
        )}

        {showMaturity && (
          <div className="rounded-lg bg-slate-50 p-3">
            {/* Typing a date here, even half of one, wins over a lookup still running. */}
            <div onInput={stopLookup}>
              <Field
                label="Maturity date (optional)"
                hint="For a bond or bill: the Dashboard reminds you when it's due"
                error={triedSave ? maturityError : undefined}
                info={
                  `The day it pays back. The holding shows it, and the Dashboard lists it from ${UI.FD_MATURITY_SOON_DAYS} days before until you record its payout: a sale dated on or after that day. ` +
                  "One entered with a quantity also goes once all of it is sold. If you sell one entered without a quantity before then, clear this date. " +
                  "Nothing is calculated from it unless you link an account under Cash and tick Pay it into ... at maturity: then the app counts the payout into that account from this day, and the Dashboard stops listing it. " +
                  (assetClass === "debt"
                    ? "A US Treasury bill, note or bond can be looked up below; for others, Indian ones included, type it in from your statement."
                    : "Type it in from your statement.")
                }
              >
                <TextInput value={maturity} onChange={setMaturity} type="date" />
              </Field>
            </div>
            {assetClass === "debt" && (
              <div className="mt-2">
                <div className="flex items-end gap-2">
                  <div
                    className="min-w-0 flex-1"
                    // Enter here looks the date up. Left to the dialog, it would press Save instead.
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (!lookup.busy && cusipText.trim() !== "") void runLookup();
                    }}
                  >
                    <Field label="US Treasury? Look the date up by CUSIP or ISIN">
                      <TextInput value={cusipText} onChange={changeCusip} placeholder="e.g. 912797WQ6" />
                    </Field>
                  </div>
                  <Button variant="ghost" className="min-h-11 shrink-0" disabled={lookup.busy || cusipText.trim() === ""} onClick={() => void runLookup()}>
                    {lookup.busy ? "Looking up…" : "Look up"}
                  </Button>
                </div>
                {lookup.found && (
                  <p className="mt-1 text-xs text-emerald-700" role="status">
                    {lookup.found}
                  </p>
                )}
                {lookup.error && (
                  <p className="mt-1 text-xs text-red-600" role="alert">
                    {lookup.error}
                  </p>
                )}
                <p className="mt-1 text-xs text-slate-400">Sends only the CUSIP to the US Treasury's public data service.</p>
              </div>
            )}
          </div>
        )}

        {showLivePricing && (
          <LivePriceFields
            priceSource={priceSource}
            setPriceSource={setPriceSource}
            ticker={ticker}
            setTicker={setTicker}
          />
        )}

        {/* Onboarding (NEW, non-FD holdings only; an FD collects its deposit above).
            For an existing one, lots are edited in its transaction history. */}
        {!initial && !isFd && (
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="mb-2 text-xs font-medium text-slate-500">
              Already hold this? Enter your quantity and what you paid (optional).
            </div>
            <div className="grid grid-cols-2 gap-2">
              {showLivePricing && (
                <Field label="Quantity (units held)">
                  <NumberInput value={quantity} onChange={setQuantity} placeholder="e.g. 0.085" />
                </Field>
              )}
              <Field label="Total cost (what you paid)">
                <NumberInput value={invested} onChange={setInvested} placeholder="cost basis" />
              </Field>
              <Field label="Since">
                <TextInput value={startDate} onChange={changeStartDate} type="date" />
              </Field>
              {!livePriced && (
                <Field label="Current value">
                  <NumberInput value={currentValue} onChange={setCurrentValue} placeholder="value now" />
                </Field>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {livePriced
                ? "Current value is fetched automatically (quantity × latest price) — enter your quantity so it can be valued."
                : showLivePricing
                  ? "Enter quantity to track units (needed for live prices), or just a cost + current value."
                  : "Enter what you paid and its current value."}
            </p>
          </div>
        )}

        {showCashLink && (
          <fieldset className="min-w-0 space-y-2 rounded-lg border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium text-slate-700">Cash</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field
                label="Its money moves through"
                info="Link the account this holding is bought from and paid back into (your broker's cash, or the bank account a fixed deposit comes from). Its balance then counts each buy and its fee as money out (except a buy you unticked under Paid from), each sale less its fee and each dividend or interest payout as money in, and a fixed deposit's opening as money out; with Pay it into ... at maturity ticked, also its payout from its maturity date on. Nothing is stored for each trade: it is worked out from this holding's history. Only an account in the same currency can be linked for now. Set it back to Not linked and the account goes back to its own entries alone. A device with an older version of the app ignores the link, so there the account still shows the money it spent."
              >
                <Select
                  value={cashAccountId}
                  onChange={setCashAccountId}
                  options={[{ value: "", label: "Not linked" }, ...cashChoices]}
                />
              </Field>
              {cashAccountId && (
                <Field
                  label="Counts from"
                  info={
                    cashDateLocked
                      ? "Entries before this day are left out. This holding is settled, so its link can be kept or set to Not linked, but not moved."
                      : "Entries before this day are left out, so a balance you already corrected by hand for them isn't reduced twice. Set it to the day you started recording this holding's trades here."
                  }
                >
                  {cashDateLocked ? (
                    <p className="py-2 text-sm text-slate-700">{formatDate(cashLinkFrom)}</p>
                  ) : (
                    <TextInput type="date" value={cashLinkFrom} onChange={setCashLinkFrom} ariaLabel="Link counts from" />
                  )}
                </Field>
              )}
            </div>
            {cashLinkProblem && <p className="text-sm text-red-600">{cashLinkProblem}</p>}
            {showAutoPay && (
              <Field
                label="At maturity"
                info={`From its maturity date on, the app counts this holding as paid into ${payoutAccount.name} on that day, until you record the real payout (${isFd ? "settle it" : "add a sale dated on or after that day"}). ${payoutAccount.name}'s balance goes up by what it pays, and the holding moves to Closed. Nothing is stored for the payout: it is worked out each time, so unticking this takes it away again. ${isFd ? "A fixed deposit pays its value on that day, worked out from its terms. Not for a deposit the bank renews by itself: renew it here instead." : "It pays the amount you type below."} Don't also enter the credit as income on ${payoutAccount.name}, or import it from a statement: it would count twice. So would a balance correction you already made to cover it: delete that one. Nothing is paid if money was put in on or after that day, or the link doesn't count on it${isFd ? "" : ", or, for one entered without a quantity, any of it was sold before"}. A device with an older version of the app ignores this, so there the holding stays held until the payout is recorded.`}
              >
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="h-4 w-4" checked={autoPay} onChange={(e) => setAutoPay(e.target.checked)} />
                  {`Pay it into ${accountLabel(state, payoutAccount)} at maturity`}
                </label>
              </Field>
            )}
            {showAutoPay && autoPay && !isFd && (
              <Field
                label={`It pays at maturity (${currency})`}
                error={triedSave ? autoPayError : undefined}
                info="What it pays on its maturity date: for a bond or bill, its face value and any last coupon. If you sell part of it before then, change this. If part of it was entered or sold as an amount, without a quantity, any sale before then stops the automatic payout, as the app can't tell what is left."
              >
                <NumberInput value={autoPayAmount} onChange={setAutoPayAmount} placeholder="e.g. 10000" />
              </Field>
            )}
            {showAutoPay && autoPay && (
              <AutoPayoutHint
                state={payoutPreview}
                currency={currency}
                isFd={isFd}
                canMoveLink={!cashDateLocked}
                sinceEmpty={!initial && !isFd && !startDate && firstEvent("holding-being-entered", "event-being-entered") !== null}
              />
            )}
            {fdSwitchMovesCash && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
                {fdEnabled
                  ? "With fixed-deposit terms, this holding's opening counts as money out of the linked account, so its balance falls by that amount."
                  : "Without fixed-deposit terms, this holding's opening no longer counts as money out of the linked account, so its balance rises by that amount."}
              </p>
            )}
          </fieldset>
        )}

        {triedSave && Object.keys(fdErrors).length > 0 && (
          <p className="text-sm text-red-600">Fill in the highlighted fixed-deposit fields to save.</p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {/* Not while a lookup runs: its answer would come after the save and be lost. */}
          <Button onClick={() => void save()} disabled={!name.trim() || cashLinkProblem !== undefined || lookup.busy}>
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const SOLD_BEFORE =
  "a sale dated before its maturity date is recorded, and the app can't tell what is left: part of it was entered or sold as an amount, without a quantity, or more was sold than put in. If that sale wasn't the payout, record the payout as a sale";

/** The holding form's line under "Pay it into ... at maturity": what the app will count once the
 *  holding is saved, or why it won't, when its maturity date has come (`state` is
 *  `autoPayoutState` for the holding as it would be saved). Nothing before that day. */
function AutoPayoutHint({
  state,
  currency,
  isFd,
  canMoveLink,
  sinceEmpty,
}: {
  state: ReturnType<typeof autoPayoutState>;
  currency: Holding["currency"];
  isFd: boolean;
  /** Whether the form lets the link's start change. */
  canMoveLink: boolean;
  /** A new holding with something to record and no "Since" date: Save dates it today. */
  sinceEmpty: boolean;
}) {
  if (typeof state !== "string") {
    return (
      <p className="text-xs text-slate-600">
        Its maturity date has come: once saved, it counts as paid into {state.account.name} on {formatDate(state.date)}:{" "}
        {formatMoney(state.amount, currency)}.
      </p>
    );
  }
  if (state === "done") {
    return <p className="text-xs text-slate-600">Nothing is counted: it is already settled or sold out, or its payout is recorded.</p>;
  }
  const why =
    state === "sold"
      ? SOLD_BEFORE
      : state === "added"
        ? sinceEmpty
          ? `with "Since" empty it counts as bought today, on or after its maturity date. Set "Since" to the day you bought it`
          : "money was put in on or after its maturity date. Record the payout yourself"
        : state === "link"
          ? `its cash link doesn't count on its maturity date${canMoveLink ? `. Set "Counts from" to that day or earlier` : ""}`
          : state === "amount" && isFd
            ? "its value on its maturity date can't be worked out from its terms (money was taken out or paid out, or no deposit is recorded). Settle it to record the payout"
            : null;
  if (!why) return null;
  return (
    <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
      Its maturity date has come, but once saved it isn't paid out automatically: {why}.
    </p>
  );
}

/** What "Pay it into this account at maturity" did or will do for the holding in its detail:
 *  the payout the app counts, when it will count one, or why it can't once the date has passed.
 *  Nothing when the switch is off or the real payout is on record. */
function AutoPayoutNote({
  holding,
  events,
  state,
  accounts,
}: {
  holding: Holding;
  events: readonly HoldingEvent[];
  state: ReturnType<typeof autoPayoutState>;
  accounts: readonly Account[];
}) {
  const date = holdingMaturityDate(holding);
  const record = holding.fd ? "settle it" : `add a sale dated ${date ? formatDate(date) : "on its maturity date"} or later`;
  if (typeof state !== "string") {
    // A sale before maturity leaves less to pay than a typed amount for all of it.
    const soldBefore = !holding.fd && events.some((e) => e.type === "sell" && e.date < state.date);
    return (
      <p className="mb-2 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600" role="status">
        Paid into {state.account.name} on {formatDate(state.date)}: {formatMoney(state.amount, holding.currency)}. The app counts it because
        "Pay it into {state.account.name} at maturity" is on; nothing is recorded. To record what really arrived, {record}, and this stops.
        {soldBefore && ` Part of it was sold before it matured: check that ${formatMoney(state.amount, holding.currency)} is still what it pays, under Edit details.`}
      </p>
    );
  }
  if (state === "not-yet" && date && isValidIsoDate(date)) {
    const later = autoPayoutState(holding, events, accounts, date);
    if (typeof later === "string") return null;
    return (
      <p className="mb-2 text-xs text-slate-500">
        On {formatDate(date)} it counts as paid into {later.account.name}
        {holding.fd ? " at its value that day" : `: ${formatMoney(later.amount, holding.currency)}`}.
      </p>
    );
  }
  const why =
    state === "sold"
      ? SOLD_BEFORE
      : state === "link"
      ? "its cash link doesn't count on its maturity date. Under Edit details, link its cash from that day or earlier"
      : state === "added"
        ? "money was put in on or after its maturity date. Record the payout yourself"
        : state === "amount"
          ? holding.fd
            ? "its value on its maturity date can't be worked out from its terms (it pays its interest out, money was taken out or paid out, or no deposit is recorded). Settle it to record the payout"
            : "no amount to pay is set. Add one under Edit details, or record the payout as a sale"
          : null;
  if (!why) return null;
  return (
    <p className="mb-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
      Its maturity date has come, but it isn't paid out automatically: {why}.
    </p>
  );
}

/** Plain words for where a wallet holding's value comes from. */
function walletSourceText(l: OnchainLink): string {
  const chain = (c: unknown): string => (isEvmChain(c) ? EVM_CHAIN_LABEL[c] : "its chain");
  switch (l.kind) {
    case "token":
      return l.mint === SOL_MINT ? "the SOL balance, including wrapped SOL" : `the ${l.symbol} balance`;
    case "jupiter-earn":
      return "a Jupiter Lend deposit, at what it can be withdrawn for";
    case "jupiter-borrow":
      return "a Jupiter Lend loan: collateral minus what is borrowed";
    case "kamino":
      return "a Kamino position, net of anything borrowed";
    case "evm-token":
      return l.address === NATIVE ? `the ETH balance on ${chain(l.chain)}` : `the ${l.symbol} balance on ${chain(l.chain)}`;
    case "aave":
      return `everything in Aave on ${chain(l.chain)}: what's supplied minus what's borrowed`;
  }
}

/** The detail line for a wallet holding: whether Refresh prices reads it, and if not, why. `reader`
 *  is its account when that account's wallet is the one read. */
function walletHoldingText(holding: Holding, link: OnchainLink, reader: Account | undefined): string {
  if (holding.archived) return "Not tracked: Refresh prices leaves this holding alone and it doesn't count in your totals. Track again to resume.";
  if (!reader) {
    return "Not read any more: its account has no wallet address now (or is archived, or another account has the same address), so the value stays as last read and still counts. Add the address back to the account, or use Stop tracking.";
  }
  if (reader.wallet?.chain !== linkFamily(link)) {
    return "Not read any more: its account's wallet address was changed to the other kind (Solana or EVM), so this holding from the earlier address isn't read. The value stays as last read and still counts. Put that address on its own account, or use Stop tracking.";
  }
  return `Value read from the wallet on each Refresh prices (${walletSourceText(link)}). Add buys here for your cost; the refresh only ever writes today's value. To stop following it, use Stop tracking: a deleted wallet holding comes back on the next refresh while the wallet still holds it.`;
}

/** What the Refresh prices button did: how many values were saved, which ticker holdings were
 *  skipped and why, and the holdings found new in a wallet. Or why it failed outright. */
type PriceResult = { updated: number; unchanged: number; skipped: WalletLine[]; found: string[] } | { error: string };

/** A price per unit: as money normally is from 1 up, and with four significant figures below 1
 *  (a token at $0.0001234 would read $0.00). */
const perUnit = (n: number, currency: Holding["currency"]): string => formatSmallMoney(n, currency);

/** Where a value came from, in the detail view. */
const VALUE_SOURCE: Record<ValueAge["source"], string> = {
  live: "live price",
  wallet: "read from the wallet",
  typed: "typed by hand",
  computed: "worked out from the rate",
};

/** One figure of the detail view: a label over its value. */
function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="text-slate-800">{children}</dd>
    </div>
  );
}

/** The figures beside a holding's value (B11), each worked out from its records. */
function HoldingFiguresBlock({
  holding,
  fig,
  age,
  lastFailure,
  overtaken,
  settled,
  canRefresh,
  showGain,
}: {
  holding: Holding;
  fig: HoldingFigures;
  age: ValueAge | null;
  lastFailure?: string;
  /** Why no value shows: a trade recorded after it (`overtakenText`). */
  overtaken?: string;
  settled: boolean;
  /** A refresh can value it (`refreshCanValue`): an old value then says to tap Refresh prices. */
  canRefresh: boolean;
  showGain: boolean;
}) {
  const ccy = holding.currency;
  const tip = [
    `Value as of: the date of the value shown and where it came from. It is marked old after ${PRICES.LIVE_OLD_DAYS} days for a holding the price refresh can value, ${PRICES.TYPED_OLD_DAYS} days for one you value by hand. A refresh that finds the same value saves nothing, and this device notes when it checked instead (another device doesn't see that note, and it no longer counts once the value is edited).`,
    "Units held: units bought, including an opening quantity, minus units sold. When part of the holding was entered as an amount with no units, the units and the price per unit aren't known.",
    "Price per unit: a live price as read, or else the value divided by the units held.",
    "Average buy price: what you paid per unit over all buys and the opening quantity, fees included. Units entered without a cost are left out, and sales don't change it. It isn't shown when a buy or the opening has a cost but no units.",
    "Gain: value now, plus money from sales and dividends, minus what you paid. Paid out is the dividends and interest paid to you; the rest is from the price, sales included (and any adjustment). With no cost recorded, or no value to date, the gain isn't known. A settled deposit with no sale on record, or a holding you stopped tracking, shows none.",
    "Held since: the first buy or opening.",
  ].join(" ");
  const signed = (n: number): string => (n > 0 ? `+${formatMoney(n, ccy)}` : formatMoney(n, ccy));
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm">
      <div className="mb-2 flex items-center gap-1 text-xs font-medium text-slate-500">
        Figures <InfoTip text={tip} label="Figures" large />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        {age && (
          <Figure label="Value as of">
            {formatDate(age.date)}
            <span className="block text-xs text-slate-500">{VALUE_SOURCE[age.source]}</span>
            {age.checked && <span className="block text-xs text-slate-500">unchanged on {formatDate(age.checked)}</span>}
            {age.old && (
              <span className="block text-xs text-amber-700">
                {age.days} days old{canRefresh ? ": tap Refresh prices" : ": add a new value"}
              </span>
            )}
          </Figure>
        )}
        {fig.partNoUnits ? (
          <Figure label="Units held">
            not known
            <span className="block text-xs text-slate-500">part has no quantity</span>
          </Figure>
        ) : (
          fig.units !== null && <Figure label="Units held">{fig.units.toLocaleString(undefined, { maximumFractionDigits: 8 })}</Figure>
        )}
        {!settled && fig.pricePerUnit !== null && <Figure label="Price per unit">{perUnit(fig.pricePerUnit, ccy)}</Figure>}
        {fig.averageBuyPrice !== null && <Figure label="Average buy price">{perUnit(fig.averageBuyPrice, ccy)}</Figure>}
        {showGain && <Figure label="Gain">{fig.gain === null ? "not known" : signed(fig.gain)}</Figure>}
        {showGain && fig.fromPrice !== null && fig.paidOut !== 0 && (
          <>
            <Figure label="From the price">{signed(fig.fromPrice)}</Figure>
            <Figure label="Paid out">{formatMoney(fig.paidOut, ccy)}</Figure>
          </>
        )}
        {fig.heldSince && <Figure label="Held since">{formatDate(fig.heldSince)}</Figure>}
      </dl>
      {overtaken && <p className="mt-2 text-xs text-amber-700">{overtaken}.</p>}
      {lastFailure && <p className="mt-2 text-xs text-amber-700">Last price refresh: {lastFailure}.</p>}
    </div>
  );
}

/** Where a value came from, as a line's opening words. */
const VALUE_FROM: Record<ValueAge["source"], string> = {
  live: "Price of",
  wallet: "Wallet read on",
  typed: "Value typed for",
  computed: "Interest worked out to",
};

/** A value's date and source on a card, with "N days old" past the limit for its kind (B11). */
function ValueAgeLine({ age }: { age: ValueAge }) {
  return (
    <div className={`mt-1 text-xs ${age.old ? "text-amber-700" : "text-slate-400"}`}>
      {VALUE_FROM[age.source]} {formatDate(age.date)}
      {age.checked && <> · unchanged on {formatDate(age.checked)}</>}
      {age.old && <> · {age.days} days old</>}
    </div>
  );
}

/** What a wallet read has to say: holdings it added, services it couldn't read, things worth a
 *  look (some are said only once, by the refresh that found them). */
function WalletNews({ found, problems, notes }: { found: readonly string[]; problems: readonly string[]; notes: readonly WalletLine[] }) {
  return (
    <>
      {found.length > 0 && (
        <p className="text-xs text-green-700">
          New from your wallets: {found.join(", ")}. Each is a holding you can rename or re-class, or stop tracking from
          its details.
        </p>
      )}
      {problems.length > 0 && (
        <p className="text-xs text-amber-700">Wallets: {problems.join("; ")}. Those values were left as they were; try again later.</p>
      )}
      {notes.length > 0 && (
        <ul className="text-xs text-amber-700">
          {notes.map((n, i) => (
            <li key={i}>
              <span className="font-medium">{n.name}</span>: {n.reason}.
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** What the automatic refresh did when the app opened (B11), kept on this device until dismissed:
 *  it runs by itself, so the person may not know it happened. */
function AutoRefreshLine({ news, onDismiss }: { news: AutoNews; onDismiss: () => void }) {
  const day = formatDate(news.day);
  return (
    <div className="space-y-1 rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <span className="text-slate-700">
          {news.error !== null ? (
            <>
              Prices weren't refreshed by themselves on {day}: {news.error}. Tap Refresh prices to try again.
            </>
          ) : (
            <>
              Prices were refreshed by themselves on {day}, as some hadn't been for {PRICES.AUTO_REFRESH_DAYS} days: {news.updated} updated, {news.unchanged} unchanged
              {news.failed > 0 && <>, {news.failed} not refreshed (the reason is on each one)</>}.
            </>
          )}
        </span>
        <button onClick={onDismiss} className="min-h-11 shrink-0 px-2 text-xs text-slate-400 hover:underline">
          dismiss
        </button>
      </div>
      <WalletNews found={news.found} problems={news.problems} notes={news.notes} />
    </div>
  );
}

/** The result of the last refresh. Its wallet part (`wallets`) can also stand alone: a change to
 *  what is tracked reads the wallets again without the button being pressed. */
function RefreshBanner({
  result,
  wallets,
  onDismiss,
}: {
  result: PriceResult | null;
  wallets: WalletReport | null;
  onDismiss: () => void;
}) {
  const news = wallets && hasWalletNews(wallets) ? wallets : null;
  if (!result && !news) return null;
  if (result && "error" in result) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
        <span className="text-red-600">Price refresh failed: {result.error}</span>
      </div>
    );
  }
  const skipped = [...(result?.skipped ?? []), ...(news?.skipped ?? [])];
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <span className="text-slate-700">
            {result ? (
              <>
                Updated <b>{result.updated}</b>
                {result.unchanged > 0 && <> · {result.unchanged} unchanged</>}
                {skipped.length > 0 && <> · skipped {skipped.length}</>}
              </>
            ) : (
              "Wallet holdings checked again after your change"
            )}
          </span>
          <button onClick={onDismiss} className="shrink-0 text-xs text-slate-400 hover:underline">
            dismiss
          </button>
        </div>
        <WalletNews found={result?.found ?? []} problems={news?.problems ?? []} notes={news?.notes ?? []} />
        {skipped.length > 0 && (
          <ul className="text-xs text-slate-500">
            {skipped.map((sk, i) => (
              <li key={i}>
                <span className="text-slate-600">{sk.name}</span>: {sk.reason}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function HoldingDetail({
  holding,
  events,
  onClose,
  onLivePriceSaved,
  onTrackingChanged,
  onDelete,
}: {
  holding: Holding;
  events: HoldingEvent[];
  onClose: () => void;
  onLivePriceSaved: () => void;
  /** After Track again / Stop tracking: read these wallet holdings again (see toggleTracking), and
   *  say what that read couldn't do. */
  onTrackingChanged: (ids: string[]) => Promise<WalletReport>;
  /** Delete this holding. Rejects when the delete wasn't saved. */
  /** `cashChange`: the user confirmed that the linked account's balance changes. */
  onDelete: (cashChange?: boolean) => Promise<void>;
}) {
  const { state, store } = usePortfolio();
  const [adding, setAdding] = useState(false);
  const [editEvent, setEditEvent] = useState<HoldingEvent | null>(null);
  const [showQuantity, setShowQuantity] = useState(false);
  const [newestFirst, setNewestFirst] = useState(true); // the history list's order
  const [editing, setEditing] = useState(false); // edit holding PROPERTIES via the form
  const [settling, setSettling] = useState(false); // FD settle/redeem flow
  // What the last Track again / Stop tracking or Delete left to say: the change wasn't saved, or
  // the wallet couldn't be read straight after it (the totals are then off until the next refresh).
  const [trackingNote, setTrackingNote] = useState<string | null>(null);
  // Deleting a holding whose cash is linked takes its movements out of the account too: say by
  // how much and ask first (the store refuses it otherwise).
  const [confirmCash, setConfirmCash] = useState(false);
  const moved = cashMovements([holding], state.holdingEvents.filter((e) => e.holdingId === holding.id), state.accounts, todayIso());
  const movedAccount = moved.length > 0 ? state.accounts.find((a) => a.id === moved[0].accountId) : undefined;
  const movedNet = moved.reduce((s, m) => s + m.amount, 0);
  const remove = (): void => {
    setTrackingNote(null);
    if (moved.length > 0 && !confirmCash) {
      setConfirmCash(true);
      return;
    }
    onDelete(moved.length > 0).catch((e: unknown) => setTrackingNote(`This holding wasn't deleted: ${humanError(e)}`));
  };
  const changeTracking = (): void => {
    setTrackingNote(null);
    toggleTracking(store, holding, onTrackingChanged).then(
      (report) => {
        if (report.problems.length > 0) {
          setTrackingNote("Saved, but the wallet couldn't be read just now, so your totals may be off until the next Refresh prices.");
        }
      },
      (e: unknown) => setTrackingNote(`That change wasn't saved: ${humanError(e)}`),
    );
  };
  // Accrue an FD to today for value/return, or read it as sold when it was paid into its account
  // at maturity automatically; the event LIST still shows raw events (the synthetic FD valuation
  // and payout are read-time figures, not real ledger entries).
  const payout = autoPayoutState(holding, events, state.accounts, todayIso());
  const paidOut = typeof payout === "string" ? null : payout;
  const accrued = withPayoutOrAccrual(holding, events, state.accounts, todayIso());
  const pnl = holdingPnl(accrued);
  const xirr = holdingXirr(accrued);
  // B11: the figures beside the value, how old it is, and why the last refresh didn't read it.
  const priceNews = usePriceNews();
  const fig = holdingFigures(accrued);
  const readers = walletAccounts(state.accounts, state.holdings);
  const canRefresh = refreshCanValue(holding, accrued, readers);
  const age = holding.archived || paidOut ? null : valueAge(canRefresh, accrued, todayIso(), priceNews.checks.checked[holding.id]);
  const overtaken = holding.archived || !isHeld(holding, accrued) ? undefined : overtakenText(accrued);
  const lastFailure = isHeld(holding, accrued) ? shownFailure(stillFailing(priceNews.checks.failed?.[holding.id], accrued), overtaken) : undefined;
  // A settled (archived) holding has no ONGOING value: its worth was realized and now lives
  // in an account or new deposits, so its value shows "—" like a sold-out position's. Its
  // XIRR is the realized one once its closing sale is on record, else "—" too.
  const settled = !!holding.archived;
  // A settled deposit's closing sale: it takes no more transactions (one after it would reopen it).
  const settledSale = settled && holding.fd ? closingSale(events) : undefined;
  const sorted = eventsInOrder(events, newestFirst);
  const existingOpening = events.find((e) => e.type === "opening");

  return (
    <Modal title={holding.name} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-slate-50 p-2">
            <div className="text-xs text-slate-400">
              {settled ? (holding.onchain ? "Value (not tracked)" : "Value (settled)") : paidOut ? "Value (paid out)" : "Value"}
            </div>
            <div className="font-semibold text-slate-800">
              {settled || pnl.value === null ? "—" : formatMoney(pnl.value, holding.currency)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <div className="text-xs text-slate-400">Invested</div>
            <div className="font-semibold text-slate-800">{formatMoney(pnl.invested, holding.currency)}</div>
          </div>
          <div className="rounded-lg bg-slate-50 p-2">
            <div className="text-xs text-slate-400">XIRR</div>
            <div className="font-semibold text-slate-800">{settled && !countsInReturns(holding, events) ? "—" : formatPercent(xirr)}</div>
          </div>
        </div>
        <HoldingFiguresBlock
          holding={holding}
          fig={fig}
          age={age}
          lastFailure={lastFailure}
          overtaken={overtaken}
          settled={settled}
          canRefresh={canRefresh}
          // The gain is shown where the top row counts a return (XIRR): a settled deposit with no
          // sale on record, or a holding no longer tracked, has none.
          showGain={countsInReturns(holding, events)}
        />

        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-slate-600">
              Transaction history
              {sorted.length > 1 && (
                // Shows the order in use; a tap flips it.
                <button
                  type="button"
                  onClick={() => setNewestFirst((n) => !n)}
                  aria-label={newestFirst ? "Newest first. Tap to show oldest first" : "Oldest first. Tap to show newest first"}
                  className="-my-1 py-1 text-xs font-normal text-blue-600 hover:underline"
                >
                  {newestFirst ? "Newest first" : "Oldest first"} ⇅
                </button>
              )}
            </span>
            {settledSale ? (
              <span className="shrink-0 text-xs text-slate-500">Settled on {settledSale.date.split("-").reverse().join("/")}</span>
            ) : (
              <Button variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => setAdding(true)}>
                + Add transaction
              </Button>
            )}
          </div>
          <AutoPayoutNote holding={holding} events={events} state={payout} accounts={state.accounts} />
          {sorted.length === 0 ? (
            <EmptyState>No events yet.</EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {sorted.map((e) => (
                <li
                  key={e.id}
                  // Click to edit. Openings represent the position/quantity, so
                  // they're edited through the quantity form (pre-filled) instead.
                  onClick={() => (e.type === "opening" ? setShowQuantity(true) : setEditEvent(e))}
                  className="flex cursor-pointer items-center justify-between py-2 hover:bg-slate-50"
                >
                  <span>
                    <Badge>{EVENT_TYPE_LABELS[e.type]}</Badge>{" "}
                    <span className="ml-2 text-slate-400">{formatDate(e.date)}</span>
                    {(() => {
                      // A buy, sale or dividend the link would count but that is marked as on
                      // record elsewhere (`cashElsewhere`): say so, or it looks like any other.
                      if (!e.cashElsewhere || (e.type !== "buy" && e.type !== "sell" && e.type !== "dividend")) return null;
                      const linked = linkedAccountOn(holding, state.accounts, e.date);
                      if (!linked) return null;
                      return (
                        <span className="block text-xs text-slate-400">
                          {e.type === "buy" ? `Not taken from ${linked.name}` : `Not paid into ${linked.name}`}
                        </span>
                      );
                    })()}
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="text-right text-slate-700">
                      {e.units !== undefined && e.price !== undefined
                        ? `${e.units} × ${e.price}`
                        : formatMoney(e.amount ?? 0, holding.currency)}
                      {/* A refresh's value keeps its price: the value shown is the units held now
                          times it (BUG-22), which can differ from the amount saved then. */}
                      {e.type === "valuation" && e.units === undefined && e.price !== undefined && (
                        <span className="block whitespace-nowrap text-xs text-slate-400">{perUnit(e.price, holding.currency)} a unit</span>
                      )}
                    </span>
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation(); // don't open the editor
                        void store.deleteHoldingEvent(e.id).then(onLivePriceSaved);
                      }}
                      className="text-xs text-red-500 hover:underline"
                    >
                      remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Holding properties (name, owner, broker, currency, dividends, ticker /
            price source) are all edited in the prefilled form. */}
        <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500">
          <span className="capitalize text-slate-600">{holding.assetClass}</span>
          {holding.accountId && <> · {accountLabelById(state, holding.accountId)}</>}
          {holding.ticker && <> · {holding.ticker}</>}
          <span className="ml-1">· {holding.currency}</span>
          {holding.onchain && (
            <p className="mt-1">
              {walletHoldingText(holding, holding.onchain, walletAccounts(state.accounts, state.holdings).find((a) => a.id === holding.accountId))}
            </p>
          )}
          {(() => {
            // A settled FD, or a bond sold out or paid out (by hand, or counted as paid into its
            // account at maturity), has no maturity to advertise.
            if (!maturityOpen(holding, accrued)) return null;
            const m = fdMaturityInfo(holding, todayIso());
            return m ? <span className={`ml-1 ${fdMaturityTone(m)}`}>· {fdMaturityText(m)}</span> : null;
          })()}
        </div>

        {trackingNote && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
            {trackingNote}
          </p>
        )}
        {confirmCash && movedAccount && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
            {movedAccount.name}'s balance includes {moved.length === 1 ? "1 movement" : `${moved.length} movements`} from this
            holding, together {formatMoney(movedNet, movedAccount.currency)}. Deleting the holding takes{" "}
            {moved.length === 1 ? "it" : "them"} out, so the balance {Math.abs(movedNet) < 0.005 ? "stays the same" : `goes ${movedNet > 0 ? "down" : "up"} by ${formatMoney(Math.abs(movedNet), movedAccount.currency)}`}. If that money
            really moved, keep the holding. Tap Delete holding again to delete it anyway.
          </p>
        )}
        <div className="flex flex-wrap justify-between gap-2 pt-2">
          <Button variant="danger" onClick={remove}>
            Delete holding
          </Button>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {holding.onchain && (
              <Button variant="ghost" onClick={changeTracking}>
                {holding.archived ? "Track again" : "Stop tracking"}
              </Button>
            )}
            {holding.fd &&
              (holding.archived ? (
                <span className="text-xs text-slate-400">Settled</span>
              ) : (
                <Button variant="ghost" onClick={() => setSettling(true)}>
                  Settle FD
                </Button>
              ))}
            <Button variant="ghost" onClick={() => setEditing(true)}>
              Edit details
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>

      {settling && (
        <SettleFdModal
          holding={holding}
          onClose={() => setSettling(false)}
          onSettled={() => {
            setSettling(false);
            onLivePriceSaved(); // refresh derived views
            onClose(); // the FD leaves the Active list — close the (now-settled) detail
          }}
        />
      )}

      {editing && (
        <HoldingForm
          initial={holding}
          onClose={() => setEditing(false)}
          onSaved={(live) => {
            setEditing(false);
            if (live) onLivePriceSaved(); // re-fetch if a live source is configured
          }}
        />
      )}

      {adding && (
        <EventForm
          holdingId={holding.id}
          currency={holding.currency}
          incomeMode={holding.incomeMode}
          holding={holding}
          onClose={() => setAdding(false)}
          onSave={async (ev, link) => {
            await (link ? store.saveHoldingEventWithLink(ev, link) : store.saveHoldingEvent(ev));
            setAdding(false);
            onLivePriceSaved();
          }}
        />
      )}
      {editEvent && (
        <EventForm
          holdingId={holding.id}
          currency={holding.currency}
          incomeMode={holding.incomeMode}
          holding={holding}
          initial={editEvent}
          onClose={() => setEditEvent(null)}
          onSave={async (ev, link) => {
            await (link ? store.saveHoldingEventWithLink(ev, link) : store.saveHoldingEvent(ev));
            setEditEvent(null);
            onLivePriceSaved();
          }}
          onDelete={() => {
            void store.deleteHoldingEvent(editEvent.id).then(onLivePriceSaved);
            setEditEvent(null);
          }}
        />
      )}
      {showQuantity && (
        <QuantityForm
          holding={holding}
          existingOpening={existingOpening}
          onClose={() => setShowQuantity(false)}
          onSaved={() => {
            setShowQuantity(false);
            onLivePriceSaved(); // re-fetch so the new quantity is valued
          }}
        />
      )}
    </Modal>
  );
}

function EventForm({
  holdingId,
  currency,
  incomeMode,
  holding,
  initial,
  onClose,
  onSave,
  onDelete,
}: {
  holdingId: string;
  currency: string;
  incomeMode: IncomeMode;
  /** For a buy: where its money comes from (the holding's cash link, see `buySource`). */
  holding?: Holding;
  initial?: HoldingEvent | null;
  onClose: () => void;
  /** `link`: link the holding's cash to that account from the buy's day, in the same save. When
   *  the save is refused it throws, and the form stays open with the reason. */
  onSave: (e: HoldingEvent, link?: { accountId: string; from: string }) => Promise<void>;
  onDelete?: () => void;
}) {
  const { state } = usePortfolio();
  const str = (n: number | undefined): string => (n !== undefined ? String(n) : "");
  // Accumulating funds reinvest dividends into NAV, so a manual dividend would
  // double-count — only offer it for payout holdings. Always include the event's
  // own type so editing an existing one never lands on an option that's missing.
  const availableTypes = EVENT_TYPES.filter(
    (t) => t !== "dividend" || incomeMode === "payout" || t === initial?.type,
  );
  const [type, setType] = useState<HoldingEventType>(initial?.type ?? "buy");
  const [date, setDate] = useState(initial?.date ?? todayIso());
  const [units, setUnits] = useState(str(initial?.units));
  const [price, setPrice] = useState(str(initial?.price));
  const [amount, setAmount] = useState(str(initial?.amount));
  const [fee, setFee] = useState(str(initial?.fee));

  const usesUnits = type === "buy" || type === "sell";
  const fin = (v: string) => v.trim() !== "" && Number.isFinite(Number(v));
  // Validate per type so no sign-flipped/Infinity/zero-information event saves:
  //  buy/sell → units>0, price≥0; dividend → amount>0; valuation → amount≥0;
  //  adjustment → finite, non-zero (it's a signed reconciliation plug).
  let canSave: boolean;
  if (usesUnits) canSave = fin(units) && Number(units) > 0 && fin(price) && Number(price) >= 0;
  else if (type === "adjustment") canSave = fin(amount) && Number(amount) !== 0;
  else if (type === "dividend") canSave = fin(amount) && Number(amount) > 0;
  else canSave = fin(amount) && Number(amount) >= 0; // valuation / opening
  if (date === "") canSave = false; // an event must be dated (the date field can hold a partial)
  const okFee = fee.trim() === "" || (Number.isFinite(Number(fee)) && Number(fee) >= 0);

  // Paid from: a ticked buy takes its cost and fee out of the account the holding's cash is
  // linked to; an unticked one is marked `cashElsewhere` and moves nothing. With no link yet, a
  // ticked buy names the account, which links the holding from the buy's day. A new buy starts
  // ticked, on the account the holding is filed under (usually the broker) when it can be linked.
  // An edited buy starts as it was stored.
  const source = holding && type === "buy" ? buySource(holding, state.accounts, date) : ({ kind: "none" } as const);
  const payers = holding && source.kind === "open" ? buyPayers(holding, state.accounts) : [];
  const [payFrom, setPayFrom] = useState(() =>
    !initial && holding?.accountId && buyPayers(holding, state.accounts).some((a) => a.id === holding.accountId) ? holding.accountId : "",
  );
  const [takeOut, setTakeOut] = useState(() =>
    initial ? Boolean(holding?.cashAccountId) && initial.cashElsewhere !== true : Boolean(holding?.cashAccountId) || payFrom !== "",
  );
  const payer = !takeOut
    ? undefined
    : source.kind === "linked"
      ? source.account
      : source.kind === "open"
        ? payers.find((a) => a.id === payFrom)
        : undefined;
  // Whether the user changed the box in this form. Only a choice they made marks a buy of a
  // holding with no link yet: a box that merely starts unticked (an edited buy, or no account of
  // the holding's own to preselect) leaves the buy as it was.
  const [touched, setTouched] = useState(false);
  const tick = (on: boolean): void => {
    setTakeOut(on);
    setTouched(true);
    if (on && source.kind === "open" && !payers.some((a) => a.id === payFrom)) {
      setPayFrom(payers.find((a) => a.id === holding?.accountId)?.id ?? firstOwnAccount(payers)?.id ?? "");
    }
  };
  const cost = type === "buy" && fin(units) && fin(price) && okFee ? Number(units) * Number(price) + (fee.trim() !== "" ? Number(fee) : 0) : null;
  const before = useMemo(() => {
    if (!payer || !isValidIsoDate(date)) return null;
    const { fx, base } = displayFx(state);
    // What the account holds on that day without this buy (an edited buy is left out). A new
    // link counts from the buy's day, so the holding's other trades from then on count too.
    return balanceBeforeBuy(payer, state, makeFxAt(state.fxRates, base, fx), date, holdingId, {
      exceptEventId: initial?.id,
      linkNew: source.kind === "open",
    });
  }, [payer, date, state, initial?.id, source.kind, holdingId]);
  const shortBy = before !== null && cost !== null && before - cost < -0.005 ? cost - before : 0;
  // Paid into: a dividend (or a deposit's interest payout) of a holding linked on its day goes
  // into that account, unless the box is unticked because the credit is already an entry there
  // (marked `cashElsewhere`). A new one starts ticked; an edited one as it was stored.
  const paidTo = holding && type === "dividend" && isValidIsoDate(date) ? linkedAccountOn(holding, state.accounts, date) : undefined;
  const [payIn, setPayIn] = useState(() => !(initial?.type === "dividend" && initial.cashElsewhere === true));
  const [payTouched, setPayTouched] = useState(false);
  const alsoCounted = holding && source.kind === "open" && payer && isValidIsoDate(date) ? alsoLinkedFrom(holding, state.holdingEvents, date, initial?.id) : 0;

  const [saveError, setSaveError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    if (!canSave || !okFee) return;
    const link = source.kind === "open" && payer && isValidIsoDate(date) ? { accountId: payer.id, from: date } : undefined;
    // An unticked buy is on record elsewhere (see `cashEffect`). On a linked holding the box shows
    // the stored state, so what it shows is saved, and so it is for a new buy wherever the box
    // shows. Elsewhere only the user's own untick marks the buy (a holding with no link yet
    // included, so a link made later doesn't take it out after all, and a box hidden after the
    // untick by a date before the link start); an untouched box leaves an edited buy's mark as it
    // was.
    const mark = { cashElsewhere: true };
    const kept = initial?.type === "buy" && initial.cashElsewhere ? mark : {};
    const boxShown = source.kind === "linked" || (source.kind === "open" && payers.length > 0);
    const asShown = source.kind === "linked" || touched || (initial?.type !== "buy" && boxShown);
    const dividendMark = dividendMarked({
      boxShown: paidTo !== undefined,
      payIn,
      touched: payTouched,
      wasMarked: initial?.type === "dividend" && initial.cashElsewhere === true,
    });
    const elsewhere = type === "buy" ? (asShown ? (takeOut ? {} : mark) : kept) : type === "dividend" && dividendMark ? mark : {};
    setSaveError(null);
    try {
      await onSave({
        // Editing keeps the same id (upsert) and its original createdAt (so the
        // same-day ordering of valuations doesn't shift on a correction).
        id: initial?.id ?? newId(),
        holdingId,
        date,
        type,
        units: usesUnits ? Number(units) : undefined,
        price: usesUnits ? Number(price) : undefined,
        amount: !usesUnits ? Number(amount) : undefined,
        fee: fee.trim() !== "" ? Number(fee) : undefined,
        createdAt: initial?.createdAt,
        // A settled deposit's closing sale stays one when corrected.
        ...keptSaleFields(initial, type),
        ...elsewhere,
      }, link);
    } catch (e) {
      setSaveError(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <Modal title={initial ? "Edit transaction" : "Add transaction"} onClose={onClose} wide>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            <Select
              value={type}
              onChange={(v) => setType(v as HoldingEventType)}
              options={availableTypes.map((t) => ({ value: t, label: EVENT_TYPE_LABELS[t] }))}
            />
          </Field>
          <Field label="Date">
            <TextInput value={date} onChange={setDate} type="date" />
          </Field>
        </div>
        {isValidIsoDate(date) && date > todayIso() && (
          // BUG-20: a date after today hides every value before it, and a refresh can't help.
          <p className="text-xs text-amber-700">
            {type === "valuation"
              ? "This date is after today. Until that day this value is the one shown, and Refresh prices won't replace it."
              : "This date is after today. Until that day the holding shows no value (needs value), and Refresh prices can't fill one in."}
          </p>
        )}
        {usesUnits ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Units">
                <NumberInput value={units} onChange={setUnits} />
              </Field>
              <Field label={`Price per unit (${currency})`}>
                <NumberInput value={price} onChange={setPrice} />
              </Field>
            </div>
            {/* Spell out that price is per-unit (not the total paid) by showing
                the running total — removes the most common data-entry mistake. */}
            {fin(units) && fin(price) ? (
              <p className="-mt-1 text-xs text-slate-500">
                {units} × {formatMoney(Number(price), currency)} ={" "}
                <span className="font-medium">
                  {formatMoney(Number(units) * Number(price), currency)}
                </span>
                {fee.trim() !== "" && okFee ? ` + ${formatMoney(Number(fee), currency)} fee` : ""}{" "}
                total {type === "buy" ? "paid" : "received"}
              </p>
            ) : (
              <p className="-mt-1 text-xs text-slate-400">
                Enter the price for a single unit, not the total amount paid.
              </p>
            )}
          </>
        ) : (
          <Field label={`Amount (${currency})`}>
            <NumberInput value={amount} onChange={setAmount} />
          </Field>
        )}
        <Field label="Fee (optional)">
          <NumberInput value={fee} onChange={setFee} />
        </Field>
        {(source.kind === "linked" || (source.kind === "open" && payers.length > 0)) && (
          <Field
            label="Paid from"
            info="Tick it to take this buy's cost, fee included, out of the account the holding's money moves through, usually your broker's cash. Untick it when the money came from somewhere you don't track, or when the balance you typed already allows for this buy (say, an older buy you're adding to fill in history). A holding has one such account: the first buy you tick links the holding's cash to it from that buy's day, so its later buys, sales and dividends move that account too. Nothing else is stored for each trade. The link can be changed in the holding's Edit details, Cash."
          >
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" className="h-4 w-4" checked={takeOut} onChange={(e) => tick(e.target.checked)} />
              {source.kind === "linked" ? `Take it out of ${accountLabel(state, source.account)}` : "Take it out of an account"}
            </label>
            {source.kind === "open" && takeOut && (
              <Select
                value={payFrom}
                onChange={setPayFrom}
                options={payers.map((a) => ({ value: a.id, label: accountLabel(state, a, { currency: true }) }))}
              />
            )}
          </Field>
        )}
        {paidTo && (
          <Field
            label="Paid into"
            info={`Tick it to put this payout into ${paidTo.name}, the account this holding's money moves through, so its balance goes up by it. Untick it when the credit is already an entry on that account, for example from a bank statement import, so it isn't counted twice. Either way it counts in this holding's return.`}
          >
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={payIn}
                onChange={(e) => {
                  setPayIn(e.target.checked);
                  setPayTouched(true);
                }}
              />
              {`Put it into ${accountLabel(state, paidTo)}`}
            </label>
          </Field>
        )}
        {paidTo && (
          <p className="text-xs text-slate-600">
            {payIn
              ? `${paidTo.name}'s balance goes up by this payout. Don't also enter it as income there.`
              : `${paidTo.name} stays as it is: the credit is already an entry there.`}
          </p>
        )}
        {source.kind === "open" && payers.length === 0 && (
          <p className="text-xs text-slate-500">
            Paid from: not recorded. No open bank, cash or brokerage account in {currency} to take it from.
          </p>
        )}
        {source.kind === "linked" && (
          <p className="text-xs text-slate-600">
            {takeOut
              ? `${source.account.name}'s balance goes down by what this buy costs, fee included.`
              : `${source.account.name} stays as it is: the balance you typed for it already allows for this buy, or the money came from somewhere else.`}
          </p>
        )}
        {source.kind === "before" && (
          <p className="text-xs text-slate-500">
            Paid from: not recorded. This holding's cash link to {source.account.name} counts from {formatDate(source.from)}.
          </p>
        )}
        {source.kind === "open" && payer && (
          <p className="text-xs text-slate-600">
            Saving links this holding's cash to {payer.name} from {isValidIsoDate(date) ? formatDate(date) : "the buy's day"}: from then
            on its buys come out of {payer.name} and its sales and dividends go into it, so don't also enter those as transactions
            there.
            {alsoCounted > 0
              ? ` ${alsoCounted === 1 ? "1 trade" : `${alsoCounted} trades`} already recorded on or after that day will move its balance too.`
              : ""}
          </p>
        )}
        {payer && (payer.openingBalance ?? 0) !== 0 && payer.openingBalanceDate && isValidIsoDate(payer.openingBalanceDate) && isValidIsoDate(date) && date < payer.openingBalanceDate && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {payer.name}'s opening balance is as of {formatDate(payer.openingBalanceDate)}, so a buy before that day is probably in
            it already. Untick "Take it out of" unless that balance left this buy out.
          </p>
        )}
        {shortBy > 0 && payer && before !== null && cost !== null && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {payer.name} holds {formatMoney(before, payer.currency)} on {formatDate(date)}, less than this buy's{" "}
            {formatMoney(cost, payer.currency)}. You can still save it: the balance goes {formatMoney(shortBy, payer.currency)} below
            zero. Add the money you moved in, or correct the balance, if it's missing.
          </p>
        )}
        {saveError && <p className="text-sm text-red-600">{saveError}</p>}
        <div className="flex items-center justify-between pt-2">
          {onDelete ? (
            <Button variant="danger" onClick={onDelete}>
              Delete
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void save()} disabled={!canSave || !okFee}>
              Save
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** Reconcile a holding to a known quantity (writes a single units-bearing
 *  opening). Used to fix a holding that was onboarded as an amount, so live
 *  pricing can value it. Pre-fills from the existing opening when there is one. */
function QuantityForm({
  holding,
  existingOpening,
  onClose,
  onSaved,
}: {
  holding: Holding;
  existingOpening: HoldingEvent | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { store } = usePortfolio();
  const [quantity, setQuantity] = useState(
    existingOpening?.units !== undefined ? String(existingOpening.units) : "",
  );
  const [cost, setCost] = useState(
    existingOpening?.amount !== undefined ? String(existingOpening.amount) : "",
  );
  const [date, setDate] = useState(existingOpening?.date ?? todayIso());

  const qty = Number(quantity);
  const costNum = Number(cost);
  const canSave = quantity.trim() !== "" && Number.isFinite(qty) && qty > 0 && date !== "";
  const save = async (): Promise<void> => {
    if (!canSave) return;
    await store.setOpeningPosition(holding.id, {
      units: qty,
      cost: cost.trim() !== "" && Number.isFinite(costNum) && costNum > 0 ? costNum : undefined,
      date,
    });
    onSaved();
  };

  return (
    <Modal title="Set quantity held" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          Sets your starting position in units (replacing any earlier cost-basis entry). Buys and
          sells you record still add to or subtract from this.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantity (units held)">
            <NumberInput value={quantity} onChange={setQuantity} placeholder="e.g. 0.085" />
          </Field>
          <Field label="Total cost (optional)">
            <NumberInput value={cost} onChange={setCost} placeholder="what you paid" />
          </Field>
        </div>
        <Field label="Since">
          <TextInput value={date} onChange={setDate} type="date" />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}
