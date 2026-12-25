// Reading EVM wallets (Base and OP Mainnet) by PUBLIC address, with no API keys:
//  - balances: one Multicall3 call per chain on a free public node (the chain's own public node
//    as a fallback), for ETH and every tracked token of every wallet at once;
//  - Aave v3: the pool's list of markets, each market's deposit and debt tokens, then every
//    wallet's balance of those, the same way (two more calls per chain);
//  - prices: DefiLlama's keyless price API, one call for everything held.
// Only wallet and token addresses leave the device. Everything runs once per Refresh prices.

import {
  callWithAddress,
  decodeAddressAt,
  decodeAddressList,
  decodeAggregate3,
  decodeString,
  decodeUint,
  encodeAggregate3,
  isEvmAddress,
  SELECTOR,
  type Call,
} from "../../../lib/evm/abi";
import { EVM_CHAIN_LABEL, EVM_CHAINS, evmTokenOf, isReadableEvmToken, NATIVE } from "../domain/evm";
import { emptyRead, evmTokenLinkKey, linkKey, source, type WalletPart, type WalletPosition, type WalletRead } from "../domain/wallets";
import type { EvmChain, EvmToken } from "../model/types";
import { getJson, isRecord, sleep } from "../../../lib/util/http";
import { fmtUnits, fmtUsd, positive, RPC_GAP_MS, rpcResult, type ReadOptions, type WalletTarget } from "./wallet-net";

/** Free public nodes per chain, tried in order: PublicNode first (it takes large calls), then the
 *  chain's own public node. */
export const EVM_RPC: Readonly<Record<EvmChain, readonly string[]>> = {
  base: ["https://base-rpc.publicnode.com", "https://mainnet.base.org"],
  optimism: ["https://optimism-rpc.publicnode.com", "https://mainnet.optimism.io"],
};
/** Multicall3: the same address on every chain. */
export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
/** Aave v3's lending pool per chain (checked 2026-12-05: 15 markets on Base, 14 on OP Mainnet). */
export const AAVE_POOL: Readonly<Record<EvmChain, string>> = {
  base: "0xa238dd80c259a72e81d7e4664a9801593f98d1c5",
  optimism: "0x794a61358d6845594f94dc1db02a252b5b4814ad",
};
export const PRICE_API = "https://coins.llama.fi/prices/current/";
/** Contract reads per node call: well inside public nodes' limits. */
export const CALLS_PER_REQUEST = 100;
export const PRICES_PER_REQUEST = 60;
/** Aave's market record (getReserveData) is 15 words; the deposit token is word 8, the variable
 *  debt token word 10. A record of another size means the layout changed: nothing is guessed. */
const RESERVE_WORDS = 15;
const NATIVE_PRICE_ID = "coingecko:ethereum";

export interface EvmReadOptions extends ReadOptions {
  /** Only these chains (a refresh of one holding). */
  chains?: ReadonlySet<EvmChain>;
}

/** One eth_call to Multicall3, read with `read`: on the first node whose answer reads. A node
 *  that is down, or answers with something that doesn't read (an empty result, a list of the
 *  wrong length), passes the call on to the next. */
async function ethCall<T>(chain: EvmChain, data: string, fetchImpl: typeof fetch, read: (result: string) => T): Promise<T> {
  let last: unknown = new Error("no node");
  for (const url of EVM_RPC[chain]) {
    try {
      const result = await rpcResult(fetchImpl, url, "eth_call", [{ to: MULTICALL3, data }, "latest"]);
      if (typeof result !== "string" || !/^0x[0-9a-fA-F]*$/.test(result)) throw new Error("unexpected answer");
      return read(result);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Many contract reads on one chain: per call, what it returned, or null when that call failed.
 *  Throws when the chain can't be read at all. */
async function multicall(chain: EvmChain, calls: readonly Call[], fetchImpl: typeof fetch, wait: (ms: number) => Promise<void>): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  for (let i = 0; i < calls.length; i += CALLS_PER_REQUEST) {
    if (i > 0) await wait(RPC_GAP_MS);
    const chunk = calls.slice(i, i + CALLS_PER_REQUEST);
    const res = await ethCall(chain, encodeAggregate3(chunk), fetchImpl, (hex) => {
      const r = decodeAggregate3(hex);
      // One answer per call, in order, or answers would land on the wrong token or wallet.
      if (r.length !== chunk.length) throw new Error("mismatched answer");
      return r;
    });
    for (const r of res) out.push(r.success ? r.data : null);
  }
  return out;
}

/** A raw amount in whole units. */
const toUnits = (raw: bigint, decimals: number): number => Number(raw) / 10 ** decimals;

/** DefiLlama's id for a token's price. */
const priceId = (chain: EvmChain, address: string): string => (address === NATIVE ? NATIVE_PRICE_ID : `${chain}:${address.toLowerCase()}`);

/** USD prices by DefiLlama id (lower case); ids it doesn't price are left out. */
async function readPrices(ids: readonly string[], fetchImpl: typeof fetch): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  for (let i = 0; i < ids.length; i += PRICES_PER_REQUEST) {
    const json = await getJson(fetchImpl, `${PRICE_API}${ids.slice(i, i + PRICES_PER_REQUEST).join(",")}`);
    if (!isRecord(json) || !isRecord(json.coins)) throw new Error("unexpected answer");
    for (const [id, q] of Object.entries(json.coins)) {
      const p = isRecord(q) ? positive(q.price) : null;
      if (p !== null) prices.set(id.toLowerCase(), p);
    }
  }
  return prices;
}

interface AaveMarket {
  asset: string;
  symbol: string;
  decimals: number;
  aToken: string;
  debtToken: string;
}

/** Aave v3's markets on a chain: each asset with its deposit and debt tokens. Throws unless
 *  every market reads cleanly (a missing one could hide a deposit or a debt). */
async function aaveMarkets(chain: EvmChain, fetchImpl: typeof fetch, wait: (ms: number) => Promise<void>): Promise<AaveMarket[]> {
  const pool = AAVE_POOL[chain];
  const [list] = await multicall(chain, [{ target: pool, data: SELECTOR.getReservesList }], fetchImpl, wait);
  const assets = list ? decodeAddressList(list) : null;
  // Aave always has markets: an empty list is a broken answer, not "no Aave" (it would zero it).
  if (!assets || assets.length === 0) throw new Error("no market list");
  const meta = await multicall(
    chain,
    assets.flatMap((a) => [
      { target: pool, data: callWithAddress(SELECTOR.getReserveData, a) },
      { target: a, data: SELECTOR.decimals },
      { target: a, data: SELECTOR.symbol },
    ]),
    fetchImpl,
    wait,
  );
  return assets.map((asset, i) => {
    const record = meta[3 * i];
    const dec = meta[3 * i + 1] ? decodeUint(meta[3 * i + 1]!) : null;
    const symbol = meta[3 * i + 2] ? decodeString(meta[3 * i + 2]!) : null;
    const known = record !== null && record !== undefined && (record.length - 2) / 64 === RESERVE_WORDS;
    const aToken = known ? decodeAddressAt(record, 8) : null;
    const debtToken = known ? decodeAddressAt(record, 10) : null;
    if (!aToken || !debtToken || /^0x0+$/.test(aToken) || /^0x0+$/.test(debtToken) || dec === null || dec > 36n) throw new Error("unreadable market");
    return { asset, symbol: symbol ?? "?", decimals: Number(dec), aToken, debtToken };
  });
}

const sumText = (parts: { units: number; symbol: string }[]): string => parts.map((p) => `${fmtUnits(p.units)} ${p.symbol}`).join(" + ");

/**
 * Read every EVM wallet on every chain: ETH and token balances, and Aave v3 (everything supplied
 * minus everything borrowed, one position per chain), valued at DefiLlama prices. A chain or a
 * source that fails costs only its own positions (they are reported, not zeroed). About three
 * node calls per chain for all wallets together, and one price call.
 */
export async function readEvmWallets(wallets: readonly WalletTarget[], tokens: readonly EvmToken[], opts: EvmReadOptions = {}): Promise<WalletRead[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const wait = opts.wait ?? sleep;
  const want = (p: WalletPart): boolean => !opts.parts || opts.parts.has(p);
  const out = new Map<string, WalletRead>(wallets.map((w) => [w.accountId, emptyRead(w.accountId)]));
  if (wallets.length === 0) return [];
  // One malformed address costs only its own wallet.
  const good = wallets.filter((w) => isEvmAddress(w.address));
  for (const w of wallets) if (!isEvmAddress(w.address)) out.get(w.accountId)!.problems.push("a wallet address couldn't be read");
  const usable = tokens.filter((t) => isReadableEvmToken(t)).map(evmTokenOf);
  const chains = EVM_CHAINS.filter((c) => !opts.chains || opts.chains.has(c));

  const held: { chain: EvmChain; accountId: string; token: EvmToken; units: number }[] = [];
  const aave: { chain: EvmChain; accountId: string; markets: AaveMarket[]; supplied: bigint[]; borrowed: bigint[] }[] = [];
  await Promise.all(
    chains.map(async (chain) => {
      const label = EVM_CHAIN_LABEL[chain];
      const mine = usable.filter((t) => t.chain === chain);
      if (want("evm-tokens") && mine.length > 0 && good.length > 0) {
        try {
          const calls = good.flatMap((w) =>
            mine.map((t): Call =>
              t.address === NATIVE
                ? { target: MULTICALL3, data: callWithAddress(SELECTOR.getEthBalance, w.address) }
                : { target: t.address, data: callWithAddress(SELECTOR.balanceOf, w.address) },
            ),
          );
          const res = await multicall(chain, calls, fetchImpl, wait);
          good.forEach((w, i) => {
            const read = out.get(w.accountId)!;
            const failed: string[] = [];
            mine.forEach((t, j) => {
              const raw = res[i * mine.length + j];
              // A token with no contract at its address "succeeds" with no data: unknown, not 0.
              const v = raw ? decodeUint(raw) : null;
              if (v === null) {
                failed.push(t.symbol);
                return;
              }
              read.answered.add(source.evmToken(t));
              read.complete.add(source.evmToken(t));
              held.push({ chain, accountId: w.accountId, token: t, units: toUnits(v, t.decimals) });
            });
            if (failed.length > 0) read.problems.push(`${failed.join(", ")} on ${label} couldn't be read (check the token's address in Settings)`);
          });
        } catch {
          for (const w of good) out.get(w.accountId)!.problems.push(`${label} balances couldn't be read`);
        }
      }
      if (want("aave") && good.length > 0) {
        try {
          const markets = await aaveMarkets(chain, fetchImpl, wait);
          const res = await multicall(
            chain,
            good.flatMap((w) =>
              markets.flatMap((m) => [
                { target: m.aToken, data: callWithAddress(SELECTOR.balanceOf, w.address) },
                { target: m.debtToken, data: callWithAddress(SELECTOR.balanceOf, w.address) },
              ]),
            ),
            fetchImpl,
            wait,
          );
          good.forEach((w, i) => {
            const base = i * markets.length * 2;
            const supplied = markets.map((_, j) => (res[base + 2 * j] ? decodeUint(res[base + 2 * j]!) : null));
            const borrowed = markets.map((_, j) => (res[base + 2 * j + 1] ? decodeUint(res[base + 2 * j + 1]!) : null));
            const read = out.get(w.accountId)!;
            if (supplied.includes(null) || borrowed.includes(null)) {
              read.problems.push(`Aave on ${label} couldn't be fully read`);
              return;
            }
            read.answered.add(source.aave(chain));
            read.complete.add(source.aave(chain));
            aave.push({ chain, accountId: w.accountId, markets, supplied: supplied as bigint[], borrowed: borrowed as bigint[] });
          });
        } catch {
          for (const w of good) out.get(w.accountId)!.problems.push(`Aave on ${label} unavailable`);
        }
      }
    }),
  );

  // Prices for everything actually held, in one call.
  const ids = new Set<string>();
  for (const h of held) if (h.units > 0) ids.add(priceId(h.chain, h.token.address));
  for (const a of aave) {
    a.markets.forEach((m, j) => {
      if (a.supplied[j]! + a.borrowed[j]! > 0n) ids.add(priceId(a.chain, m.asset));
    });
  }
  let prices: Map<string, number> | null = new Map();
  if (ids.size > 0) {
    try {
      prices = await readPrices([...ids], fetchImpl);
    } catch {
      prices = null;
      for (const r of out.values()) r.problems.push("EVM token prices unavailable");
    }
  }
  const priceOf = (chain: EvmChain, address: string): number | undefined => prices?.get(priceId(chain, address));

  for (const h of held) {
    const label = EVM_CHAIN_LABEL[h.chain];
    const price = priceOf(h.chain, h.token.address);
    out.get(h.accountId)!.positions.push({
      link: { kind: "evm-token", ...h.token },
      name: `${h.token.symbol} · ${label}`,
      valueUsd: h.units === 0 ? 0 : price !== undefined ? h.units * price : null,
      detail: `${fmtUnits(h.units)} ${h.token.symbol} on ${label}${h.units > 0 && price !== undefined ? ` at ${fmtUsd(price)}` : ""}`,
    });
  }
  for (const a of aave) {
    const label = EVM_CHAIN_LABEL[a.chain];
    const side = (amounts: bigint[]) =>
      a.markets.flatMap((m, j) => (amounts[j]! > 0n ? [{ units: toUnits(amounts[j]!, m.decimals), symbol: m.symbol, price: priceOf(a.chain, m.asset) }] : []));
    const supplied = side(a.supplied);
    const borrowed = side(a.borrowed);
    if (supplied.length === 0 && borrowed.length === 0) {
      // Every balance was read, and all are 0: nothing in Aave on this chain.
      out.get(a.accountId)!.empty.add(linkKey({ kind: "aave", chain: a.chain }));
      continue;
    }
    const all = [...supplied, ...borrowed];
    // One unpriced asset leaves the whole position unvalued: valuing the rest would overstate it
    // (an unpriced debt) or understate it (an unpriced deposit).
    const unpriced = [...new Set(all.filter((p) => p.price === undefined).map((p) => p.symbol))];
    const value =
      unpriced.length === 0 ? supplied.reduce((s, p) => s + p.units * p.price!, 0) - borrowed.reduce((s, p) => s + p.units * p.price!, 0) : null;
    const position: WalletPosition = {
      link: { kind: "aave", chain: a.chain },
      name: `Aave · ${label}`,
      valueUsd: value,
      detail: `${supplied.length > 0 ? `${sumText(supplied)} supplied` : "nothing supplied"}${borrowed.length > 0 ? ` minus ${sumText(borrowed)} borrowed` : ""} on ${label}`,
      ...(unpriced.length > 0 ? { missingPrice: `${unpriced.join(", ")} in Aave on ${label}` } : {}),
      // Aave's deposit and debt tokens, if added as plain tokens, would count it all again.
      receipts: a.markets.flatMap((m) => [evmTokenLinkKey({ chain: a.chain, address: m.aToken }), evmTokenLinkKey({ chain: a.chain, address: m.debtToken })]),
    };
    out.get(a.accountId)!.positions.push(position);
  }
  return wallets.map((w) => out.get(w.accountId)!);
}

/** A token's symbol and decimals from its contract, for adding it to the list; null when the
 *  address doesn't answer like a token. */
export async function lookupEvmToken(chain: EvmChain, address: string, fetchImpl: typeof fetch = fetch): Promise<{ symbol: string | null; decimals: number } | null> {
  if (!isEvmAddress(address)) return null;
  const [dec, sym] = await multicall(chain, [{ target: address, data: SELECTOR.decimals }, { target: address, data: SELECTOR.symbol }], fetchImpl, sleep);
  const d = dec ? decodeUint(dec) : null;
  if (d === null || d > 36n) return null;
  return { symbol: sym ? decodeString(sym) : null, decimals: Number(d) };
}
