// EVM wallet tokens: the chains an EVM address is read on, the built-in token list per chain, and
// which tokens a refresh checks. Everything that is the same for every chain (which accounts are
// read, the refresh plan) is in domain/wallets.

import { isEvmAddress } from "../../../lib/evm/abi";
import type { EvmChain, EvmToken, Holding } from "../model/types";
import { mergeTokenLists } from "./token-list";

/** Every chain an EVM wallet is read on. */
export const EVM_CHAINS: readonly EvmChain[] = ["base", "optimism"];

export const EVM_CHAIN_LABEL: Readonly<Record<EvmChain, string>> = { base: "Base", optimism: "OP Mainnet" };

/** Where to look up a token's contract address on each chain. */
export const EVM_EXPLORER: Readonly<Record<EvmChain, string>> = { base: "Basescan", optimism: "Optimistic Etherscan" };

/** "Base and OP Mainnet": every chain an EVM address is read on, for explanations. */
export const EVM_CHAINS_TEXT = EVM_CHAINS.map((c) => EVM_CHAIN_LABEL[c]).join(" and ");

export const isEvmChain = (v: unknown): v is EvmChain => (EVM_CHAINS as readonly unknown[]).includes(v);

/** The token address that stands for the chain's own ETH (not a contract). */
export const NATIVE = "native";

/** Checked in every EVM wallet without being added. Addresses, symbols and decimals checked
 *  against each chain on 2026-12-05. WETH is its own token, separate from ETH. */
export const DEFAULT_EVM_TOKENS: readonly EvmToken[] = [
  { chain: "base", address: NATIVE, symbol: "ETH", decimals: 18 },
  { chain: "base", address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
  { chain: "base", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 },
  { chain: "base", address: "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca", symbol: "USDbC", decimals: 6 },
  { chain: "base", address: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", symbol: "USDT", decimals: 6 },
  { chain: "base", address: "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", symbol: "DAI", decimals: 18 },
  { chain: "base", address: "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42", symbol: "EURC", decimals: 6 },
  { chain: "base", address: "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf", symbol: "cbBTC", decimals: 8 },
  { chain: "base", address: "0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22", symbol: "cbETH", decimals: 18 },
  { chain: "base", address: "0xc1cba3fcea344f92d9239c08c0568f6f2f0ee452", symbol: "wstETH", decimals: 18 },
  { chain: "base", address: "0x04c0599ae5a44757c0af6f9ec3b93da8976c150a", symbol: "weETH", decimals: 18 },
  { chain: "base", address: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", symbol: "AERO", decimals: 18 },
  { chain: "optimism", address: NATIVE, symbol: "ETH", decimals: 18 },
  { chain: "optimism", address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
  { chain: "optimism", address: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", symbol: "USDC", decimals: 6 },
  { chain: "optimism", address: "0x7f5c764cbc14f9669b88837ca1490cca17c31607", symbol: "USDC.e", decimals: 6 },
  { chain: "optimism", address: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", symbol: "USDT", decimals: 6 },
  { chain: "optimism", address: "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1", symbol: "DAI", decimals: 18 },
  { chain: "optimism", address: "0x4200000000000000000000000000000000000042", symbol: "OP", decimals: 18 },
  { chain: "optimism", address: "0x68f180fcce6836688e9084f035309e29bf0a2095", symbol: "WBTC", decimals: 8 },
  { chain: "optimism", address: "0x1f32b1c2345538c0c6f582fcb022739c4a194ebb", symbol: "wstETH", decimals: 18 },
  { chain: "optimism", address: "0x9560e827af36c94d2ac33a39bce1fe78631088db", symbol: "VELO", decimals: 18 },
];

/** One key per token: its chain and address (an address in any letter case is the same token). A
 *  malformed address (a hand-edited backup) gets a key that matches nothing, never an error. */
export const evmTokenKey = (t: Pick<EvmToken, "chain" | "address">): string =>
  `${String(t.chain)}:${typeof t.address === "string" ? t.address.toLowerCase() : "?"}`;

/** The token a token link reads (the link minus its kind), address in lower case. */
export const evmTokenOf = (t: EvmToken): EvmToken => ({ chain: t.chain, address: t.address.toLowerCase(), symbol: t.symbol, decimals: t.decimals });

/** A token that can be read: a supported chain, ETH or a well-formed contract address, a name,
 *  and decimals a token can have. */
export const isReadableEvmToken = (t: unknown): t is EvmToken => {
  const r = t as Partial<EvmToken> | null;
  return (
    !!r &&
    typeof r === "object" &&
    isEvmChain(r.chain) &&
    typeof r.address === "string" &&
    (r.address === NATIVE || isEvmAddress(r.address)) &&
    typeof r.symbol === "string" &&
    r.symbol.trim() !== "" &&
    typeof r.decimals === "number" &&
    Number.isInteger(r.decimals) &&
    r.decimals >= 0 &&
    r.decimals <= 36
  );
};

/** The tokens to check (see `mergeTokenLists`): built in, the user's additions, then tokens that
 *  already have tracked holdings (a holding the user stopped tracking isn't read). */
export function trackedEvmTokens(custom: readonly EvmToken[] | undefined, holdings: readonly Pick<Holding, "onchain" | "archived">[]): EvmToken[] {
  const held = holdings.flatMap((h) => (h.onchain?.kind === "evm-token" && !h.archived ? [h.onchain] : []));
  return mergeTokenLists([DEFAULT_EVM_TOKENS, custom ?? [], held], isReadableEvmToken, evmTokenKey, evmTokenOf);
}
