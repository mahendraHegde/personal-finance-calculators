// Reading live prices and wallets and saving what they found, shared by the Refresh prices button,
// the quiet refresh after a holding's records change, and the automatic refresh when the app opens
// and no refresh has run for 30 days (B11).

import { todayIso } from "../../../lib/util/format";
import type { PriceProviderRegistry } from "../../../lib/prices/types";
import { walletAccounts, walletReadsHolding } from "../domain/wallets";
import { isHeld } from "../domain/holdings";
import { fetchPrices } from "../services/price-service";
import type { PortfolioState, PortfolioStore } from "../state/store";
import { reportFailedWrite } from "../state/failed-writes";
import { humanError } from "./sync-readings";
import { eventsByHoldingOn } from "./helpers";
import { KEPT_TODAY } from "../domain/prices";
import { refreshCanValue } from "../domain/holding-figures";
import { autoRefreshDue, beginRun, markTried, priceChecks, recordRun, type RunOutcome } from "./price-news";
import type { StartupCheck, SyncPhase } from "../state/sync-controller";
import { refreshWallets, walletReport, type WalletRefreshResult } from "./wallet-refresh";

export interface PriceRun {
  tickers: {
    /** Values saved (as the store persisted them). */
    updated: number;
    /** Holdings whose value was already right: nothing saved. */
    unchanged: string[];
    skipped: Array<{ id: string; name: string; reason: string }>;
  };
  wallets: WalletRefreshResult;
  /** Per holding: read, or not and why. */
  outcome: RunOutcome;
}

/** Each holding read, or not and why, from a run's results: `tickerWritten` and the wallets'
 *  `done.written` are the holdings the store really wrote a value for. A wallet line about a
 *  holding carries its id (a line about one not added yet has none). Today's own value kept
 *  because it was typed or edited by hand isn't a failure: there is nothing to put right.
 *  `walletsRead`: the wallets answered in full, so the run read what there was to read. */
export function runOutcome(state: Pick<PortfolioState, "holdings" | "accounts">, tickers: PriceRun["tickers"], tickerWritten: readonly string[], wallets: WalletRefreshResult, walletIds: ReadonlySet<string> | null): RunOutcome {
  const checked = new Set([...tickerWritten, ...tickers.unchanged]);
  const unlisted: string[] = [];
  const failed: RunOutcome["failed"] = tickers.skipped.filter((s) => !KEPT_TODAY.has(s.reason)).map((s) => ({ id: s.id, reason: s.reason }));
  const onchain = state.holdings.filter((h) => h.onchain && !h.archived && (walletIds === null || walletIds.has(h.id)));
  const w = wallets.wallets;
  if (w && "failed" in w) {
    // Only holdings a wallet read would have read: one no account reads keeps no such reason.
    const readers = walletAccounts(state.accounts, state.holdings);
    for (const h of onchain) if (walletReadsHolding(readers, h)) failed.push({ id: h.id, reason: `wallets couldn't be read (${w.failed})` });
  } else if (w) {
    for (const id of wallets.done.written) checked.add(id);
    for (const id of w.plan.unchanged) checked.add(id);
    const asked = new Set(onchain.map((h) => h.id));
    for (const s of w.plan.skipped) {
      if (s.id === undefined || KEPT_TODAY.has(s.reason) || !asked.has(s.id) || checked.has(s.id)) continue;
      if (s.unlisted) unlisted.push(s.id);
      else failed.push({ id: s.id, reason: s.reason });
    }
  }
  return { checked: [...checked], failed, unlisted, walletsRead: Boolean(w && "plan" in w && w.problems.length === 0) };
}

/** Read live prices and wallets and save what was found: for every holding, or with `ids` just
 *  those (wallet holdings bring the ones linked to them). Null when there is nothing to read.
 *  What was found is kept for the screens (price-news). */
export async function readPrices(store: PortfolioStore, providers: PriceProviderRegistry, ids?: string[]): Promise<PriceRun | null> {
  // A tab that is behind another one would ask for a ticker or an address that was corrected there (BUG-137).
  await store.reloadIfChangedElsewhere();
  // Read LIVE store state (not a render's copy) so a refresh fired right after saving sees the
  // new holding or event at once.
  const s = store.getState();
  const targets = ids ? s.holdings.filter((h) => ids.includes(h.id)) : s.holdings;
  // Nothing to price, unless a full refresh has wallets to read (they may hold the first holdings).
  if (targets.length === 0 && (ids || walletAccounts(s.accounts, s.holdings).length === 0)) return null;
  const today = todayIso();
  // A holding sold out, settled or paid out at maturity holds nothing to price: its price isn't
  // asked for, so it gets no reason either.
  const byHolding = eventsByHoldingOn(s, today);
  const held = targets.filter((h) => isHeld(h, byHolding.get(h.id) ?? []));
  const tickerWritten: string[] = [];
  // Tickers and wallets are read side by side; one failing doesn't hold up the other.
  const [tickers, wallets] = await Promise.all([
    // Report the count the store actually PERSISTED: it may drop valuations for holdings deleted
    // mid-fetch or positions no longer held, so the fetched count can over-report.
    fetchPrices(held, byHolding, providers, s.fx, today).then(async (res) => ({
      skipped: res.skipped.map((sk) => ({ id: sk.holding.id, name: sk.holding.name, reason: sk.reason })),
      unchanged: res.unchanged.map((h) => h.id),
      updated: res.valuations.length > 0 ? await store.addValuations(res.valuations, today, tickerWritten) : 0,
    })),
    // Waits for any wallet refresh already running in this tab, then plans from the state then.
    refreshWallets(store, ids),
  ]);
  const outcome = runOutcome(s, tickers, tickerWritten, wallets, ids ? new Set(ids) : null);
  return { tickers, wallets, outcome };
}

/** Keep a run's outcome (per holding, and this device's last refresh): `full` for a refresh of
 *  every holding, `auto` for the automatic one, whose news is kept until it is dismissed. */
export function keepRun(store: Pick<PortfolioStore, "getState">, run: PriceRun, opts: { full: boolean; auto?: boolean }): void {
  const updated = run.tickers.updated + run.wallets.done.updated + run.wallets.done.created.length;
  const unchanged = run.tickers.unchanged.length + (run.wallets.wallets && "plan" in run.wallets.wallets ? run.wallets.wallets.plan.unchanged.length : 0);
  const report = walletReport(run.wallets.wallets, run.wallets.done);
  recordRun(run.outcome, new Set(store.getState().holdings.map((h) => h.id)), new Date().toISOString(), {
    full: opts.full,
    ...(opts.auto
      ? {
          auto: {
            day: todayIso(),
            updated,
            unchanged,
            failed: run.outcome.failed.length,
            error: null,
            found: run.wallets.done.created,
            problems: report.problems,
            notes: report.notes,
          },
        }
      : {}),
  });
}

/** Whether the automatic refresh may start after a look at the shared folder (`kind`; on start,
 *  after an unlock or a Reconnect, or on coming back after a while): with no
 *  folder; or after the full look (not the one a locked vault can make) found nothing newer or
 *  loaded it, with the vault open. Never when the folder couldn't be read, a review is waiting or
 *  newer files wait behind a locked vault: values written on a device that is behind would meet
 *  the same day's values in a newer snapshot, and the next sync would ask about each holding. */
export function autoRefreshMayStart(kind: StartupCheck["kind"] | "skipped", full: boolean, phase: SyncPhase): boolean {
  return kind === "no-folder" || (full && phase !== "locked" && (kind === "up-to-date" || kind === "applied"));
}

/** The holdings the automatic refresh goes by (`autoRefreshDue`): held today (a payout at
 *  maturity counted, from today's events) and valued by a refresh (`refreshCanValue`). A Google
 *  Sheet price on a device with no price sheet is left out: the automatic refresh doesn't make
 *  one, so it can't read it (Refresh prices does). */
export function autoRefreshLive(s: PortfolioState, today: string): string[] {
  const byHolding = eventsByHoldingOn(s, today);
  const readers = walletAccounts(s.accounts, s.holdings);
  return s.holdings
    .filter((h) => {
      if (h.priceSource === "googlefinance" && !s.settings.priceSheetId) return false;
      const events = byHolding.get(h.id) ?? [];
      return isHeld(h, events) && refreshCanValue(h, events, readers);
    })
    .map((h) => h.id);
}

/** When the app opens on a device that is up to date with the shared folder (or has none): refresh
 *  prices by themselves when `autoRefreshDue` says so (30 days, not tried here today). Quiet: the
 *  Investments screen says what it did. A source that needs Google signed in again is skipped
 *  without a sign-in window (getToken never opens one) and says so there. */
export async function autoRefresh(store: PortfolioStore, providers: () => PriceProviderRegistry): Promise<void> {
  const s = store.getState();
  const today = todayIso();
  const live = autoRefreshLive(s, today);
  const wallets = walletAccounts(s.accounts, s.holdings).length > 0;
  if (!autoRefreshDue({ live, wallets, events: s.holdingEvents, checks: priceChecks(), now: Date.now(), today })) return;
  markTried(today);
  const end = beginRun();
  try {
    const run = await readPrices(store, providers());
    if (run) keepRun(store, run, { full: true, auto: true });
  } catch (e) {
    reportFailedWrite(e, "The refreshed prices weren't saved");
    recordRun({ checked: [], failed: [] }, new Set(store.getState().holdings.map((h) => h.id)), new Date().toISOString(), {
      full: true,
      auto: { day: today, updated: 0, unchanged: 0, failed: 0, error: humanError(e), found: [], problems: [], notes: [] },
    });
  } finally {
    end();
  }
}
