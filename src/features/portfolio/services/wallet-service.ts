// One wallet refresh across chains: read every wallet (Solana and EVM side by side) and plan the
// writes. The store applies the plan in one commit.

import { evmTokenKey, trackedEvmTokens } from "../domain/evm";
import { trackedSolanaTokens } from "../domain/solana";
import { chainOf, partOf, planWalletRefresh, refreshTargets, walletAccounts, type WalletPart, type WalletPlan } from "../domain/wallets";
import type { Account, EvmChain, EvmToken, Holding, HoldingEvent, SolanaToken } from "../model/types";
import { readEvmWallets } from "./evm-service";
import { readSolanaWallets, type SolanaReadOptions } from "./solana-service";

/**
 * Read the wallets and plan the writes. Everything, or with `holdingIds` only those wallet
 * holdings and the holdings linked to them as a position and a token it could count, in either
 * direction (`refreshTargets`): just their wallets, chains and sources, and nothing new is
 * created. Null when there is nothing to read.
 */
export async function planWallets(
  input: {
    accounts: readonly Account[];
    holdings: readonly Holding[];
    eventsByHolding: ReadonlyMap<string, readonly HoldingEvent[]>;
    solanaTokens?: readonly SolanaToken[];
    evmTokens?: readonly EvmToken[];
    date: string;
    nowIso: string;
    holdingIds?: readonly string[];
  },
  opts: Omit<SolanaReadOptions, "parts"> = {},
): Promise<{ plan: WalletPlan; problems: string[] } | null> {
  let wallets = walletAccounts(input.accounts, input.holdings);
  let solanaTokens = trackedSolanaTokens(input.solanaTokens, input.holdings);
  let evmTokens = trackedEvmTokens(input.evmTokens, input.holdings);
  let parts: Set<WalletPart> | undefined;
  let chains: Set<EvmChain> | undefined;
  let only: Set<string> | undefined;
  if (input.holdingIds) {
    const asked = input.holdings.filter((h) => input.holdingIds!.includes(h.id) && h.onchain && !h.archived);
    if (asked.length === 0) return null;
    // A token the user added may be another tracked position's receipt (and a position may count
    // tokens the user added): the linked holdings are read and settled too, so the money is
    // counted exactly once.
    const targets = refreshTargets(asked, input.holdings);
    only = new Set(asked.map((h) => h.id));
    const links = targets.map((h) => h.onchain!);
    parts = new Set(links.map(partOf));
    const ids = new Set(targets.map((h) => h.accountId));
    wallets = wallets.filter((a) => ids.has(a.id));
    const mints = new Set(links.flatMap((l) => (l.kind === "token" ? [l.mint] : [])));
    solanaTokens = solanaTokens.filter((t) => mints.has(t.mint));
    const evmKeys = new Set(links.flatMap((l) => (l.kind === "evm-token" ? [evmTokenKey(l)] : [])));
    evmTokens = evmTokens.filter((t) => evmKeys.has(evmTokenKey(t)));
    // Parts and chains narrow separately: refreshing holdings on two chains may read a little more
    // than needed (the screen asks for one holding, or one holding and those linked to it, which
    // all sit in one account, so on one chain family).
    chains = new Set(links.flatMap((l) => chainOf(l) ?? []));
  }
  if (wallets.length === 0) return null;
  const targetsOn = (chain: "solana" | "evm") =>
    wallets.filter((a) => a.wallet!.chain === chain).map((a) => ({ accountId: a.id, address: a.wallet!.address.trim() }));
  const [solana, evm] = await Promise.all([
    readSolanaWallets(targetsOn("solana"), solanaTokens, { ...opts, parts }),
    readEvmWallets(targetsOn("evm"), evmTokens, { fetchImpl: opts.fetchImpl, wait: opts.wait, parts, chains }),
  ]);
  const reads = [...solana, ...evm];
  const plan = planWalletRefresh(reads, input.accounts, input.holdings, input.eventsByHolding, input.date, input.nowIso, only);
  return { plan, problems: [...new Set(reads.flatMap((r) => r.problems))] };
}
