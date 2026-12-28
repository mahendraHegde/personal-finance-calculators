// The screens' wallet refresh, and the changes to what is tracked (Track again / Stop tracking,
// deleting a wallet holding): when a refresh plans and in what order refreshes land decide whether
// money is counted once, so this is kept out of the React components where it can be tested.

import { createSerial } from "../../../lib/util/serial";
import { todayIso } from "../../../lib/util/format";
import { countAgain, keepValue, keptBeside, stopCounting, unlistedAnswers, type UnlistedAnswer, type UnlistedHolding, unreadAnswers, type UnreadAnswer, type UnreadHolding, withoutPairs } from "../domain/wallet-watch";
import { refreshTargets, usd, walletAccounts, walletReadsHolding } from "../domain/wallets";
import type { Account, Holding } from "../model/types";
import { planWallets } from "../services/wallet-service";
import { errorWords, isFailedWrite } from "../state/failed-writes";
import type { PortfolioStore } from "../state/store";
import { eventsByHolding, groupByHolding } from "./helpers";

// Wallet refreshes in this tab run one at a time, each planned from the state it starts with: a
// refresh planned before a Track again / Stop tracking and saved after it would undo it (counting a
// deposit twice). Wallet reads all time out, so a refresh waiting its turn is never stuck.
const inTurn = createSerial();

type Planned = Awaited<ReturnType<typeof planWallets>>;

export interface WalletRefreshResult {
  /** What the read planned, or why it failed; null when there was nothing to read. */
  wallets: Planned | { failed: string };
  /** What the store saved: the holdings created (names), how many others got a value, every holding
   *  that got one, and every one that counts again after it was stopped as unread (ids). */
  done: { created: string[]; updated: number; written: string[]; resumed?: string[] };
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
    ).catch((e: unknown) => ({ failed: errorWords(e) }));
    const done = wallets && "plan" in wallets ? await store.applyWalletRefresh(wallets.plan) : { created: [], updated: 0, written: [], resumed: [] };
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

/** A refresh that couldn't run at all, or whose values couldn't be saved, as a report. */
export const walletsUnread = (why: unknown): WalletReport => ({ ...NO_WALLET_NEWS, problems: [`${isFailedWrite(why) ? "what was read wasn't saved" : "wallets couldn't be read"} (${errorWords(why)})`] });

/** The report of a refresh (nothing to say when there was nothing to read). Money it took out of net
 *  worth or put back in comes first, as far as it was saved (`done`). A position the wallet didn't list isn't
 *  in it: the screen asks about it (WalletQuestions). */
export function walletReport(wallets: WalletRefreshResult["wallets"], done?: WalletRefreshResult["done"]): WalletReport {
  if (!wallets) return NO_WALLET_NEWS;
  if ("failed" in wallets) return walletsUnread(wallets.failed);
  const { notes, skipped } = wallets.plan;
  return { problems: wallets.problems, notes: [...movedMoney(wallets, done), ...notes], skipped: skipped.filter((s) => !s.unlisted) };
}

/** The money a refresh took out of net worth or put back in, as far as it was saved (`done`). Said also
 *  by the reads after a record is added or changed, which have nothing else to say. */
export function movedMoney(wallets: WalletRefreshResult["wallets"], done?: WalletRefreshResult["done"]): WalletLine[] {
  if (!wallets || "failed" in wallets) return [];
  const { moved = [], resume = [] } = wallets.plan;
  return [
    ...moved
      .filter((m) => done?.written.includes(m.id))
      .map(({ name, was, now }) => ({ name, reason: now === 0 ? `the wallet holds none of it now, so it went from ${usd(was)} to $0.00` : `is in the wallet again, so it counts as ${usd(now)} again` })),
    ...resume
      .filter((r) => done?.resumed?.includes(r.id))
      .map(({ name, value, typed }) => ({ name, reason: `the wallet was read and has it, so it counts again, ${typed ? `at the value you entered, ${usd(value)}` : `as ${usd(value)}`}` })),
  ];
}

export const hasWalletNews = (r: WalletReport): boolean => r.problems.length + r.notes.length + r.skipped.length > 0;

/** Track again / Stop tracking for a wallet holding. Tracking changes what counts: a position
 *  tracked again comes back next to the tokens it counts, and one stopped leaves them counted
 *  nowhere. So this holding and the ones linked to it are refreshed straight after (a stopped
 *  holding isn't read, but its tokens are; one tracked again brings its linked holdings in
 *  itself), and the totals settle at once. Gives back what `refresh` did.
 *
 *  One no account reads (BUG-21) is stopped and tracked again as its question would do it: stopped,
 *  it comes back by itself when its wallet is read again; tracked again, it counts at its last
 *  value, and that is the owner's "keep it", so it isn't asked about again. `beside`: the ids of the
 *  holdings that count the same position and that the owner was shown first (`twinsIfCounted`). */
export async function toggleTracking<R>(
  store: Pick<PortfolioStore, "getState" | "answerWallet">,
  holding: Holding,
  refresh: (ids: string[]) => R | Promise<R>,
  beside: readonly string[] = [],
): Promise<R> {
  const linked = refreshTargets([holding], store.getState().holdings).map((h) => h.id);
  const nowIso = new Date().toISOString();
  const day = todayIso();
  await store.answerWallet(({ accounts, holdings, holdingEvents }) => {
    const stored = holdings.find((h) => h.id === holding.id);
    if (!stored) return {};
    const counting = countAgain(stored);
    const read = walletReadsHolding(walletAccounts(accounts, holdings.map((h) => (h.id === stored.id ? counting : h))), counting);
    // From `counting`: v1.1.0 tracks a holding again without clearing the day it stopped counting, and
    // with that day still on it, one stopped by hand here would come back at the next read.
    if (!holding.archived) return { holdings: [read ? { ...counting, archived: true } : stopCounting(stored, day)] };
    const events = groupByHolding(holdingEvents);
    // One that is read has no answer of its own: the ones it now counts beside name it instead.
    const kept = read ? keptBeside(stored.id, beside, holdings, events, day, nowIso) : [keepValue(stored, events.get(stored.id) ?? [], "unread", day, nowIso, beside)].filter((e) => e !== null);
    // What was said before it was stopped doesn't count any more. The new answers come last: one can
    // have the id of an earlier one from today.
    return { holdings: [counting], holdingEvents: [...withoutPairs(holdingEvents, new Set([stored.id])), ...kept] };
  });
  return refresh(linked);
}

/** Save the owner's answer about holdings no account reads any more: `asked` as they were shown, with
 *  what counts beside them. With `after`, the change of the account that they were asked about, in
 *  the same commit: the money never counts in a way they didn't choose. `before`: that account as it
 *  was when it was opened (`changed-meanwhile`). */
export async function answerUnread(
  store: Pick<PortfolioStore, "answerWallet">,
  asked: readonly Pick<UnreadHolding, "holding" | "twins">[],
  answer: UnreadAnswer,
  after?: Account,
  before?: { was: Account; only?: true },
): Promise<void> {
  const nowIso = new Date().toISOString();
  await store.answerWallet(({ accounts, holdings, holdingEvents }) => {
    const next = after ? [...accounts.filter((a) => a.id !== after.id), after] : accounts;
    return { ...(after ? { accounts: [after] } : {}), ...unreadAnswers(asked, answer, next, holdings, groupByHolding(holdingEvents), todayIso(), nowIso) };
  }, before);
}

/** Save the owner's answers about positions the wallet didn't list. One that is gone no longer
 *  counts the tokens it may have been held as, so the holdings linked to it are read again. */
export async function answerUnlisted(
  store: Pick<PortfolioStore, "getState" | "answerWallet">,
  asked: readonly UnlistedHolding[],
  answers: ReadonlyMap<string, UnlistedAnswer>,
  refresh: (ids: string[]) => unknown,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await store.answerWallet(({ holdings, holdingEvents }) => unlistedAnswers(answers, asked, holdings, groupByHolding(holdingEvents), todayIso(), nowIso));
  const gone = asked.filter((u) => answers.get(u.holding.id) === "gone").map((u) => u.holding);
  const linked = refreshTargets(gone, store.getState().holdings).map((h) => h.id);
  if (linked.length > gone.length) await refresh(linked);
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
