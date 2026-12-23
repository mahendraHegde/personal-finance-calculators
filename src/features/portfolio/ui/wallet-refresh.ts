// The screens' wallet refresh, and the changes to what is tracked (Track again / Stop tracking,
// deleting a wallet holding): when a refresh plans and in what order refreshes land decide whether
// money is counted once, so this is kept out of the React components where it can be tested.

import { createSerial } from "../../../lib/util/serial";
import { todayIso } from "../../../lib/util/format";
import { refreshTargets } from "../domain/wallets";
import type { Holding } from "../model/types";
import { planWallets } from "../services/wallet-service";
import type { PortfolioStore } from "../state/store";
import { eventsByHolding } from "./helpers";

// Wallet refreshes in this tab run one at a time, each planned from the state it starts with: a
// refresh planned before a Track again / Stop tracking and saved after it would undo it (counting a
// deposit twice). Wallet reads all time out, so a refresh waiting its turn is never stuck.
const inTurn = createSerial();

type Planned = Awaited<ReturnType<typeof planWallets>>;

export interface WalletRefreshResult {
  /** What the read planned, or why it failed; null when there was nothing to read. */
  wallets: Planned | { failed: string };
  /** What the store saved: the holdings created (names), how many others got a value, and every
   *  holding that got one (ids). */
  done: { created: string[]; updated: number; written: string[] };
}

/** Refresh the wallets (everything, or with `ids` those holdings and the ones linked to them):
 *  wait for any wallet refresh already running in this tab, then plan from the store as it is
 *  and save the plan. `opts` stands in for the network and the clock in tests. */
export function refreshWallets(
  store: Pick<PortfolioStore, "getState" | "applyWalletRefresh">,
  ids?: readonly string[],
  opts: { net?: Parameters<typeof planWallets>[1]; date?: string; nowIso?: string } = {},
): Promise<WalletRefreshResult> {
  return inTurn(async () => {
    const s = store.getState();
    const wallets = await planWallets(
      {
        accounts: s.accounts,
        holdings: s.holdings,
        eventsByHolding: eventsByHolding(s),
        solanaTokens: s.settings.solanaTokens,
        evmTokens: s.settings.evmTokens,
        date: opts.date ?? todayIso(),
        nowIso: opts.nowIso ?? new Date().toISOString(),
        holdingIds: ids,
      },
      opts.net,
    ).catch((e: unknown) => ({ failed: String(e) }));
    const done = wallets && "plan" in wallets ? await store.applyWalletRefresh(wallets.plan) : { created: [], updated: 0, written: [] };
    return { wallets, done };
  });
}

/** A line about one holding or account: which, and what about it. */
export interface WalletLine {
  name: string;
  reason: string;
}

/** What a wallet refresh has to tell the user: services that couldn't be read, things worth a
 *  look, and holdings whose value wasn't written. */
export interface WalletReport {
  problems: string[];
  notes: WalletLine[];
  skipped: WalletLine[];
}

export const NO_WALLET_NEWS: WalletReport = { problems: [], notes: [], skipped: [] };

/** A refresh that couldn't run at all, as a report. */
export const walletsUnread = (why: unknown): WalletReport => ({ ...NO_WALLET_NEWS, problems: [`wallets couldn't be read (${String(why)})`] });

/** The report of a refresh (nothing to say when there was nothing to read). */
export function walletReport(wallets: WalletRefreshResult["wallets"]): WalletReport {
  if (!wallets) return NO_WALLET_NEWS;
  if ("failed" in wallets) return walletsUnread(wallets.failed);
  return { problems: wallets.problems, notes: wallets.plan.notes, skipped: wallets.plan.skipped };
}

export const hasWalletNews = (r: WalletReport): boolean => r.problems.length + r.notes.length + r.skipped.length > 0;

/** Track again / Stop tracking for a wallet holding. Tracking changes what counts: a position
 *  tracked again comes back next to the tokens it counts, and one stopped leaves them counted
 *  nowhere. So this holding and the ones linked to it are refreshed straight after (a stopped
 *  holding isn't read, but its tokens are; one tracked again brings its linked holdings in
 *  itself), and the totals settle at once. Gives back what `refresh` did. */
export async function toggleTracking<R>(
  store: Pick<PortfolioStore, "getState" | "saveHolding">,
  holding: Holding,
  refresh: (ids: string[]) => R | Promise<R>,
): Promise<R> {
  const linked = refreshTargets([holding], store.getState().holdings).map((h) => h.id);
  await store.saveHolding({ ...holding, archived: holding.archived ? undefined : true });
  return refresh(linked);
}

/** Delete a holding. Deleting a tracked wallet holding changes what counts just as Stop tracking
 *  does (a position that is gone no longer counts its tokens), so the holdings linked to it are
 *  refreshed straight after. They are looked up from the holding as passed in, so it makes no
 *  difference that it is gone by then. Any other holding has none, and nothing is read. */
export async function deleteHolding(
  store: Pick<PortfolioStore, "getState" | "deleteHolding">,
  holding: Holding,
  refresh: (ids: string[]) => unknown,
  opts: { cashChange?: boolean } = {},
): Promise<void> {
  const linked = refreshTargets([holding], store.getState().holdings)
    .map((h) => h.id)
    .filter((id) => id !== holding.id);
  await store.deleteHolding(holding.id, opts);
  if (linked.length > 0) await refresh(linked);
}
