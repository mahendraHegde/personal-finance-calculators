// Tests for EVM wallet holdings (Base, OP Mainnet): the hand-written ABI encoding (checked against a
// real answer captured from Base on 2026-12-05), the wallet read driven by a stub network that
// decodes the real Multicall3 calls, Aave v3 net positions, failures, and the refresh end to end.
// No network here.

import {
  addressWord,
  callWithAddress,
  decodeAddressAt,
  decodeAddressList,
  decodeAggregate3,
  decodeString,
  decodeUint,
  encodeAggregate3,
  isEvmAddress,
  SELECTOR,
} from "../src/lib/evm/abi";
import { DEFAULT_EVM_TOKENS, EVM_CHAINS, isEvmChain, isReadableEvmToken, NATIVE, trackedEvmTokens } from "../src/features/portfolio/domain/evm";
import { linkKey, planWalletRefresh, source, walletAccounts, walletChainOf, walletHoldingId, walletKey, walletReaders, walletTag, type WalletRead } from "../src/features/portfolio/domain/wallets";
import { unreadHoldings } from "../src/features/portfolio/domain/wallet-watch";
import { AAVE_POOL, CALLS_PER_REQUEST, EVM_RPC, lookupEvmToken, MULTICALL3, PRICE_API, PRICES_PER_REQUEST, readEvmWallets } from "../src/features/portfolio/services/evm-service";
import { rawDigits, units } from "../src/features/portfolio/services/wallet-net";
import { planWallets } from "../src/features/portfolio/services/wallet-service";
import type { Account, EvmChain, EvmToken, Holding, HoldingEvent, OnchainLink } from "../src/features/portfolio/model/types";
import { done, eq, near, ok, section } from "./_harness";

// Made-up wallets (well-formed addresses that belong to nobody we know of).
const W1 = `0x${"11".repeat(20)}`;
/** The default Aave market's deposit and debt tokens (a stub chain with no Aave of its own). */
const IDLE_A = `0x${"b1".repeat(20)}`;
const IDLE_D = `0x${"b2".repeat(20)}`;
const W2 = `0x${"22".repeat(20)}`;
const tokenOn = (chain: EvmChain, symbol: string): EvmToken => DEFAULT_EVM_TOKENS.find((t) => t.chain === chain && t.symbol === symbol)!;
const USDC_BASE = tokenOn("base", "USDC").address;
const WETH = tokenOn("base", "WETH").address; // the same address on both chains
const OP = tokenOn("optimism", "OP").address;

// ---- Encoding written out independently of the source, for the stub network ----
const word = (n: bigint | number): string => BigInt(n).toString(16).padStart(64, "0");
const bare = (h: string): string => (h.startsWith("0x") ? h.slice(2) : h);
const padded = (h: string): string => h.padEnd(Math.ceil(h.length / 64) * 64, "0");
const uintData = (n: bigint): string => `0x${word(n)}`;
const stringData = (s: string): string => {
  const hex = Buffer.from(s, "utf8").toString("hex");
  return `0x${word(0x20)}${word(hex.length / 2)}${padded(hex)}`;
};
const addressListData = (list: string[]): string => `0x${word(0x20)}${word(list.length)}${list.map((a) => bare(a).padStart(64, "0")).join("")}`;
/** Multicall3's answer: (bool success, bytes returnData)[]. */
function encodeResults(results: { ok: boolean; data: string }[]): string {
  const els = results.map((r) => {
    const d = bare(r.data);
    return word(r.ok ? 1 : 0) + word(0x40) + word(d.length / 2) + padded(d);
  });
  let at = results.length * 32;
  const offsets: string[] = [];
  for (const e of els) {
    offsets.push(word(at));
    at += e.length / 2;
  }
  return `0x${word(0x20)}${word(results.length)}${offsets.join("")}${els.join("")}`;
}
/** The calls inside aggregate3 calldata. */
function decodeCalls(data: string): { target: string; data: string }[] {
  const h = bare(data).slice(8);
  const at = (byte: number): number => Number(BigInt(`0x${h.slice(byte * 2, byte * 2 + 64)}`));
  const list = at(0);
  const n = at(list);
  const start = list + 32;
  return Array.from({ length: n }, (_, i) => {
    const el = start + at(start + 32 * i);
    const dataAt = el + at(el + 64);
    return { target: `0x${h.slice(el * 2 + 24, el * 2 + 64)}`, data: `0x${h.slice((dataAt + 32) * 2, (dataAt + 32 + at(dataAt)) * 2)}` };
  });
}

interface StubToken {
  decimals: number;
  symbol: string;
  balances?: Record<string, bigint>;
}
interface StubChain {
  eth?: Record<string, bigint>;
  tokens?: Record<string, StubToken>;
  aave?: { asset: string; aToken: string; debt: string }[];
  /** An asset whose Aave record comes back one word short. */
  shortRecord?: string;
  /** Tokens whose balanceOf reverts. */
  failBalance?: string[];
}

/** A stub network: each chain's nodes answer Multicall3 calls from the tables; DefiLlama prices. */
function stubEvm(opts: {
  chains: Partial<Record<EvmChain, StubChain>>;
  prices?: Record<string, number>;
  down?: string[];
  garble?: string[];
  noContract?: string[];
  /** Nodes that answer with an empty result ("0x"). */
  emptyResult?: string[];
  /** Nodes that answer with one result fewer than the calls sent. */
  shortAnswer?: string[];
}) {
  // Every built-in token is a deployed contract holding nothing, unless the test says otherwise,
  // and Aave has one market on each chain (WETH), holding nothing.
  for (const chain of EVM_CHAINS) {
    const c = (opts.chains[chain] ??= {});
    const tokens: Record<string, StubToken> = {};
    for (const t of DEFAULT_EVM_TOKENS) if (t.chain === chain && t.address !== NATIVE && !opts.noContract?.includes(t.address)) tokens[t.address] = { decimals: t.decimals, symbol: t.symbol };
    c.aave ??= [{ asset: WETH, aToken: IDLE_A, debt: IDLE_D }];
    tokens[IDLE_A] = { decimals: 18, symbol: "aWETH" };
    tokens[IDLE_D] = { decimals: 18, symbol: "dWETH" };
    c.tokens = { ...tokens, ...c.tokens };
  }
  const log = { rpc: [] as { url: string; calls: number }[], prices: [] as string[] };
  const lower = (r: Record<string, bigint> | undefined, a: string): bigint => {
    for (const [k, v] of Object.entries(r ?? {})) if (k.toLowerCase() === a.toLowerCase()) return v;
    return 0n;
  };
  const answer = (chain: StubChain, pool: string, c: { target: string; data: string }): { ok: boolean; data: string } => {
    const sel = c.data.slice(0, 10);
    const arg = c.data.length >= 74 ? `0x${c.data.slice(-40)}` : "";
    const target = c.target.toLowerCase();
    if (target === MULTICALL3 && sel === SELECTOR.getEthBalance) return { ok: true, data: uintData(lower(chain.eth, arg)) };
    if (target === pool && sel === SELECTOR.getReservesList) return { ok: true, data: addressListData((chain.aave ?? []).map((m) => m.asset)) };
    if (target === pool && sel === SELECTOR.getReserveData) {
      const m = (chain.aave ?? []).find((x) => x.asset.toLowerCase() === arg.toLowerCase());
      if (!m) return { ok: false, data: "0x" };
      const words = Array.from({ length: 15 }, (_, i) => (i === 8 ? bare(m.aToken).padStart(64, "0") : i === 10 ? bare(m.debt).padStart(64, "0") : word(i + 1)));
      return { ok: true, data: `0x${(chain.shortRecord?.toLowerCase() === m.asset.toLowerCase() ? words.slice(0, 14) : words).join("")}` };
    }
    const t = Object.entries(chain.tokens ?? {}).find(([a]) => a.toLowerCase() === target)?.[1];
    if (!t) return { ok: true, data: "0x" }; // no contract at the address: "succeeds" with nothing
    // A reverted call may still carry data (an error that happens to be one word): never a balance.
    if (sel === SELECTOR.balanceOf) return chain.failBalance?.some((a) => a.toLowerCase() === target) ? { ok: false, data: uintData(123n) } : { ok: true, data: uintData(lower(t.balances, arg)) };
    if (sel === SELECTOR.decimals) return { ok: true, data: uintData(BigInt(t.decimals)) };
    if (sel === SELECTOR.symbol) return { ok: true, data: stringData(t.symbol) };
    return { ok: false, data: "0x" };
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const reply = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body }) as unknown as Response;
    if (opts.down?.includes(url)) return reply({}, 503);
    if (url.startsWith(PRICE_API)) {
      log.prices.push(url);
      const ids = url.slice(PRICE_API.length).split(",");
      return reply({ coins: Object.fromEntries(ids.filter((id) => opts.prices?.[id] !== undefined).map((id) => [id, { price: opts.prices![id], decimals: 18, symbol: "?", timestamp: 1, confidence: 0.99 }])) });
    }
    const chain = EVM_CHAINS.find((c) => EVM_RPC[c].includes(url));
    if (!chain) return reply({}, 404);
    const body = JSON.parse(String(init?.body)) as { method: string; params: [{ to: string; data: string }] };
    const calls = decodeCalls(body.params[0].data);
    log.rpc.push({ url, calls: calls.length });
    if (opts.garble?.includes(url)) return reply({ jsonrpc: "2.0", id: 1, result: "0x1234" });
    if (opts.emptyResult?.includes(url)) return reply({ jsonrpc: "2.0", id: 1, result: "0x" });
    if (body.method !== "eth_call" || body.params[0].to.toLowerCase() !== MULTICALL3) return reply({ error: "bad call" });
    const state = opts.chains[chain] ?? {};
    const results = calls.map((c) => answer(state, AAVE_POOL[chain], c));
    return reply({ jsonrpc: "2.0", id: 1, result: encodeResults(opts.shortAnswer?.includes(url) ? results.slice(0, -1) : results) });
  };
  return { fetchImpl, wait: async () => {}, log };
}

section("[evm] ABI: calls encoded by hand, answers decoded, against a real answer from Base");
{
  const T1 = `0x${"ab".repeat(20)}`;
  const T2 = `0x${"cd".repeat(20)}`;
  const balanceCall = `0x70a08231${"0".repeat(24)}${"11".repeat(20)}`;
  // Worked out by hand: the array (2 offsets), then each (target, allowFailure, offset 0x60,
  // length, data padded to 32 bytes). The first element is 5 words, so the second starts at 0xe0.
  const expected =
    "0x82ad56cb" +
    word(0x20) + word(2) + word(0x40) + word(0xe0) +
    "ab".repeat(20).padStart(64, "0") + word(1) + word(0x60) + word(4) + "313ce567".padEnd(64, "0") +
    "cd".repeat(20).padStart(64, "0") + word(1) + word(0x60) + word(36) + padded(bare(balanceCall));
  eq(encodeAggregate3([{ target: T1, data: SELECTOR.decimals }, { target: T2, data: balanceCall }]), expected, "aggregate3 calldata matches the hand-built encoding");
  eq(callWithAddress(SELECTOR.balanceOf, W1.toUpperCase().replace("0X", "0x")), balanceCall, "an address argument is one lower-case word, whatever case it was typed in");
  // Captured live: [USDC.decimals(), USDC.symbol(), Multicall3.getEthBalance(WETH contract), a
  // decimals() call to a contract without one].
  const live =
    "0x" +
    "000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000080000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000001c0" +
    "00000000000000000000000000000000000000000000000000000000000002400000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000006" +
    "00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000004" +
    "555344430000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000406af4f93ea13abdfd9e" +
    "000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000";
  const res = decodeAggregate3(live);
  eq(res.length, 4, "four answers");
  ok(res[0]!.success && decodeUint(res[0]!.data) === 6n, "USDC has 6 decimals");
  ok(res[1]!.success && decodeString(res[1]!.data) === "USDC", "and is called USDC");
  ok(res[2]!.success && decodeUint(res[2]!.data) === 0x406af4f93ea13abdfd9en, "an ETH balance in wei");
  ok(!res[3]!.success && res[3]!.data === "0x", "a call that reverted is marked failed, with no data");
  eq(decodeUint("0x"), null, "no data is not a number (a call to an address with no contract), never 0");
  eq(decodeString(`0x${Buffer.from("MKR").toString("hex").padEnd(64, "0")}`), "MKR", "an old-style bytes32 symbol reads too");
  eq(decodeAddressList(addressListData([W1, W2]))?.join(), `${W1},${W2}`, "an address list");
  eq(decodeAddressAt(`0x${word(1)}${bare(W2).padStart(64, "0")}`, 1), W2, "a struct field address");
  eq(decodeAddressAt(`0x${"f".repeat(64)}`, 0), null, "a word with bits above 160 isn't an address");
  let threw = 0;
  for (const bad of [`0x${word(0x20)}${word(5)}`, `0x${word(0x1000)}`, "0x12345", "nothex"]) {
    try {
      decodeAggregate3(bad);
    } catch {
      threw++;
    }
  }
  eq(threw, 4, "an answer that points outside itself, is cut short, or isn't hex is refused, not read as garbage");
  ok(isEvmAddress(W1) && isEvmAddress(` ${USDC_BASE.toUpperCase().replace("0X", "0x")} `), "0x and 40 hex digits, any case, spaces from a paste ignored");
  ok(!isEvmAddress(`0x${"ab".repeat(32)}`), "a private key (64 hex digits) is refused");
  ok(!isEvmAddress("abandon ability able about above absent absorb abstract absurd abuse access accident"), "a seed phrase is refused");
  ok(!isEvmAddress("11".repeat(20)) && !isEvmAddress(`0x${"g1".repeat(20)}`), "no 0x, or a letter that isn't hex, is refused");
  let encThrew = false;
  try {
    addressWord("0x1234");
  } catch {
    encThrew = true;
  }
  ok(encThrew, "a malformed address is never encoded");
}

section("[evm] wallets and tokens: which address is which, and what is checked");
{
  eq(walletChainOf(W1), "evm", "0x... is an EVM wallet");
  eq(walletChainOf("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), "solana", "base58 is a Solana wallet");
  eq(walletChainOf("not an address"), null, "anything else is neither");
  eq(walletKey({ chain: "evm", address: W1.toUpperCase().replace("0X", "0x") }), walletKey({ chain: "evm", address: ` ${W1} ` }), "an EVM address in any case is the same wallet");
  eq(walletKey({ chain: "evm", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }), null, "a Solana address stored as EVM isn't read");
  const acct = (over: Partial<Account>): Account => ({ id: "e1", name: "Rabby", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "evm", address: W1 }, ...over });
  eq(walletAccounts([acct({}), acct({ id: "e2", wallet: { chain: "evm", address: W1.toUpperCase().replace("0X", "0x") } })], []).length, 1, "the same EVM address on two accounts (different case) is read once");
  const tracked = trackedEvmTokens(
    [
      { chain: "base", address: `0x${"ee".repeat(20)}`, symbol: "NEW", decimals: 18 },
      { chain: "base", address: USDC_BASE.toUpperCase().replace("0X", "0x"), symbol: "NOTUSDC", decimals: 6 },
      { chain: "base", address: "0x1234", symbol: "BAD", decimals: 18 },
      { chain: "arbitrum" as EvmChain, address: `0x${"ef".repeat(20)}`, symbol: "ARB", decimals: 18 },
      { chain: "base", address: `0x${"ed".repeat(20)}`, symbol: "HUGE", decimals: 77 },
    ],
    [{ onchain: { kind: "evm-token", chain: "optimism", address: `0x${"dd".repeat(20)}`, symbol: "FROMHOLDING", decimals: 9 } }, { onchain: { kind: "aave", chain: "base" } }, {}],
  );
  eq(tracked.length, DEFAULT_EVM_TOKENS.length + 2, "built in + one added + one from a holding; malformed, unknown-chain and absurd-decimal entries are left out");
  eq(tracked.find((t) => t.address === USDC_BASE)!.symbol, "USDC", "a built-in token can't be renamed by an addition (same address in another case)");
  ok(DEFAULT_EVM_TOKENS.every((t) => t.address === NATIVE || t.address === t.address.toLowerCase()), "built-in addresses are stored in lower case");
  eq(new Set(DEFAULT_EVM_TOKENS.map((t) => `${t.chain}:${t.address}`)).size, DEFAULT_EVM_TOKENS.length, "no built-in token is listed twice");
}

section("[evm] reading wallets: balances on both chains in one call each, prices only for what's held");
{
  const net = stubEvm({
    chains: {
      base: { eth: { [W1]: 1_500_000_000_000_000_000n }, tokens: { [USDC_BASE]: { decimals: 6, symbol: "USDC", balances: { [W1]: 1_234_560_000n } }, [WETH]: { decimals: 18, symbol: "WETH" } } },
      optimism: { tokens: { [OP]: { decimals: 18, symbol: "OP", balances: { [W1]: 10n * 10n ** 18n } }, [WETH]: { decimals: 18, symbol: "WETH" } } },
    },
    prices: { "coingecko:ethereum": 2000, [`base:${USDC_BASE}`]: 0.9998, [`optimism:${OP}`]: 0.5 },
  });
  const [r] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...net, parts: new Set(["evm-tokens"]) });
  const pos = (name: string) => r!.positions.find((p) => p.name === name);
  eq(pos("ETH · Base")?.valueUsd, 3000, "ETH on Base: 1.5 ETH × $2,000");
  near(pos("USDC · Base")!.valueUsd!, 1234.313088, 1e-9, "a token: its balance in its own decimals (1,234.56 USDC) × its price");
  eq(pos("OP · OP Mainnet")?.valueUsd, 5, "OP on OP Mainnet: 10 × $0.50");
  eq(pos("ETH · OP Mainnet")?.valueUsd, 0, "no ETH on OP Mainnet reads as 0");
  eq(pos("DAI · Base")?.valueUsd, 0, "a token the wallet doesn't hold reads as 0");
  ok(DEFAULT_EVM_TOKENS.every((t) => r!.answered.has(`evm-token:${t.chain}:${t.address}`) && r!.complete.has(`evm-token:${t.chain}:${t.address}`)), "every token on both chains answered, completely");
  eq(r!.problems.length, 0, "no problems");
  eq(net.log.rpc.length, 2, "one node call per chain for every balance");
  eq(net.log.prices.length, 1, "one price call");
  eq(net.log.prices[0]!.slice(PRICE_API.length).split(",").sort().join(","), ["coingecko:ethereum", `base:${USDC_BASE}`, `optimism:${OP}`].sort().join(","), "prices are asked only for what's held");
  ok(r!.positions.every((p) => p.link.kind === "evm-token"), "with only token reads asked for, nothing else is read");
}
{
  // WETH has the same address on both chains, and each chain has its own price for it.
  const one = { [WETH]: { decimals: 18, symbol: "WETH", balances: { [W1]: 10n ** 18n } } };
  const values = async (prices: Record<string, number>): Promise<string> => {
    const net = stubEvm({ chains: { base: { tokens: one }, optimism: { tokens: one } }, prices });
    const [r] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...net, parts: new Set(["evm-tokens"]) });
    return ["WETH · Base", "WETH · OP Mainnet"].map((name) => String(r!.positions.find((p) => p.name === name)?.valueUsd)).join(" and ");
  };
  eq(await values({ [`base:${WETH}`]: 2000, [`optimism:${WETH}`]: 1990 }), "2000 and 1990", "one address on two chains: each at the price of its own chain");
  eq(await values({ [`base:${WETH}`]: 2000 }), "2000 and null", "priced on Base only: the other has no value, and not Base's price");
  eq(await values({ [`optimism:${WETH}`]: 1990 }), "null and 1990", "priced on OP Mainnet only: the other has no value");
}

const aWETH = `0x${"a1".repeat(20)}`;
const dWETH = `0x${"d1".repeat(20)}`;
const aUSDC = `0x${"a2".repeat(20)}`;
const dUSDC = `0x${"d2".repeat(20)}`;
const aaveBase = (balances: { aWETH?: bigint; dUSDC?: bigint; aUSDC?: bigint } = {}, w = W1): StubChain => ({
  aave: [{ asset: WETH, aToken: aWETH, debt: dWETH }, { asset: USDC_BASE, aToken: aUSDC, debt: dUSDC }],
  tokens: {
    [aWETH]: { decimals: 18, symbol: "aBasWETH", balances: { [w]: balances.aWETH ?? 0n } },
    [dWETH]: { decimals: 18, symbol: "variableDebtBasWETH" },
    [aUSDC]: { decimals: 6, symbol: "aBasUSDC", balances: { [w]: balances.aUSDC ?? 0n } },
    [dUSDC]: { decimals: 6, symbol: "variableDebtBasUSDC", balances: { [w]: balances.dUSDC ?? 0n } },
  },
});
const PRICES = { "coingecko:ethereum": 2000, [`base:${WETH}`]: 2000, [`base:${USDC_BASE}`]: 1, [`optimism:${OP}`]: 0.5 };

section("[evm] Aave v3: one position per chain, supplied minus borrowed");
{
  const net = stubEvm({ chains: { base: aaveBase({ aWETH: 2n * 10n ** 18n, dUSDC: 1_000_000_000n }) }, prices: PRICES });
  const [r] = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...net, parts: new Set(["aave"]) });
  const aave = r!.positions.find((p) => p.link.kind === "aave" && p.link.chain === "base")!;
  eq(aave.valueUsd, 3000, "2 WETH × $2,000 supplied minus 1,000 USDC × $1 borrowed = $3,000");
  eq(aave.name, "Aave · Base", "named by protocol and chain");
  eq(aave.detail, "2 WETH supplied minus 1,000 USDC borrowed on Base", "the note says what it's made of");
  ok(aave.receipts?.includes(`evm-token:base:${aWETH}`) && aave.receipts?.includes(`evm-token:base:${dUSDC}`), "its deposit and debt tokens are marked, so they're never counted again as balances");
  ok(!r!.positions.some((p) => p.link.kind === "aave" && p.link.chain === "optimism"), "nothing in Aave on OP Mainnet: no position there");
  ok(r!.answered.has("aave:optimism") && r!.complete.has("aave:optimism"), "…but OP Mainnet answered, so an Aave holding there would go to 0");
  eq(net.log.rpc.filter((x) => EVM_RPC.base.includes(x.url)).length, 3, "three node calls per chain: the market list, the markets, the balances");
  const supplyOnly = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...stubEvm({ chains: { base: aaveBase({ aUSDC: 500_000_000n }) }, prices: PRICES }), parts: new Set(["aave"]) });
  eq(supplyOnly[0]!.positions.find((p) => p.link.kind === "aave")?.detail, "500 USDC supplied on Base", "a deposit with no loan");
  const noPrice = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n, dUSDC: 1_000_000n }) }, prices: { [`base:${WETH}`]: 2000 } }), parts: new Set(["aave"]) });
  eq(noPrice[0]!.positions.find((p) => p.link.kind === "aave")?.valueUsd, null, "a missing price for anything in it means no value, never a value without the debt");
  // Two wallets read in the same calls, each with its own position.
  const two = stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), tokens: { ...aaveBase({ aWETH: 10n ** 18n }).tokens, [aUSDC]: { decimals: 6, symbol: "aBasUSDC", balances: { [W2]: 7_000_000n } } } } }, prices: PRICES });
  const [x, y] = await readEvmWallets([{ accountId: "e1", address: W1 }, { accountId: "e2", address: W2 }], [], { ...two, parts: new Set(["aave"]) });
  ok(x!.positions.find((p) => p.link.kind === "aave")?.valueUsd === 2000 && y!.positions.find((p) => p.link.kind === "aave")?.valueUsd === 7, "two wallets in the same calls, each valued on its own");
}

section("[evm] failures cost only their own positions; garbled answers are never believed");
{
  // The first node fails: the chain's own node answers.
  const fallback = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: PRICES, down: [EVM_RPC.base[0]!] });
  const [f] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...fallback, parts: new Set(["evm-tokens"]) });
  ok(f!.positions.find((p) => p.name === "ETH · Base")?.valueUsd === 2000 && fallback.log.rpc.some((x) => x.url === EVM_RPC.base[1]), "a node that's down: the next one is used");
  // Every Base node down: Base unknown, OP Mainnet unaffected.
  const baseDown = stubEvm({ chains: { optimism: { tokens: { [OP]: { decimals: 18, symbol: "OP", balances: { [W1]: 10n ** 18n } } } } }, prices: PRICES, down: [...EVM_RPC.base] });
  const [d] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...baseDown, parts: new Set(["evm-tokens", "aave"]) });
  ok(![...d!.answered].some((a) => a.includes(":base")) && d!.answered.has(`evm-token:optimism:${OP}`) && d!.positions.some((p) => p.name === "OP · OP Mainnet"),
    "Base unreachable: nothing on Base counts as answered; OP Mainnet is read as usual");
  ok(d!.problems.includes("Base balances couldn't be read") && d!.problems.includes("Aave on Base unavailable"), "and both Base problems are reported");
  // A node that answers with something that isn't a Multicall3 answer.
  const garbled = stubEvm({ chains: {}, prices: PRICES, garble: [...EVM_RPC.optimism] });
  const [g] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...garbled, parts: new Set(["evm-tokens"]) });
  ok(![...g!.answered].some((a) => a.includes(":optimism")), "a garbled answer is a failure, never balances");
  // A token whose address holds no contract (a typo'd custom token): unknown, not 0.
  const missing = stubEvm({ chains: {}, prices: PRICES, noContract: [USDC_BASE] });
  const [m] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...missing, parts: new Set(["evm-tokens"]) });
  ok(!m!.answered.has(`evm-token:base:${USDC_BASE}`) && m!.answered.has(`evm-token:base:${WETH}`) && m!.problems.some((x) => x.startsWith("USDC on Base couldn't be read")),
    "a token with no contract at its address is unknown (never 0), and the others still read");
  // Aave's market record in a shape it doesn't know: Aave on that chain isn't read at all.
  const shape = stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), shortRecord: USDC_BASE } }, prices: PRICES });
  const [sh] = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...shape, parts: new Set(["aave"]) });
  ok(!sh!.answered.has("aave:base") && !sh!.positions.some((p) => p.link.kind === "aave") && sh!.answered.has("aave:optimism"), "an Aave market record of another size isn't guessed at: Aave on Base is unknown");
  // One Aave balance that can't be read: Aave on that chain isn't believed for that wallet.
  const oneFails = stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), failBalance: [dUSDC] } }, prices: PRICES });
  const [of] = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...oneFails, parts: new Set(["aave"]) });
  ok(!of!.answered.has("aave:base") && !of!.positions.some((p) => p.link.kind === "aave") && of!.problems.includes("Aave on Base couldn't be fully read"),
    "one unreadable debt balance: no Aave value on Base (a deposit without its debt would overstate it), and it's said");
  // Prices down: balances known, values not.
  const pricesDown = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, down: [] });
  const noLlama: typeof fetch = async (u, i) => (String(u).startsWith(PRICE_API) ? ({ ok: false, status: 500, json: async () => ({}) } as unknown as Response) : pricesDown.fetchImpl(u, i));
  const [pd] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { fetchImpl: noLlama, wait: async () => {}, parts: new Set(["evm-tokens"]) });
  ok(pd!.positions.find((p) => p.name === "ETH · Base")?.valueUsd === null && pd!.problems.includes("EVM token prices unavailable"), "no prices: the balance stays unvalued (and is reported), never $0");
  // A malformed wallet address costs only its own wallet.
  const both = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: PRICES });
  const [good, bad] = await readEvmWallets([{ accountId: "e1", address: W1 }, { accountId: "e2", address: "0x1234" }], DEFAULT_EVM_TOKENS, { ...both, parts: new Set(["evm-tokens"]) });
  ok(good!.positions.some((p) => p.name === "ETH · Base") && bad!.answered.size === 0 && bad!.problems.length === 1, "a malformed address on another account doesn't stop this wallet's read");
}

section("[evm] many reads are split into calls of at most 100");
{
  const custom: EvmToken[] = Array.from({ length: 60 }, (_, i) => ({ chain: "base", address: `0x${(i + 1).toString(16).padStart(40, "0")}`, symbol: `T${i}`, decimals: 6 }));
  const tokens: Record<string, StubToken> = {};
  for (const t of custom) tokens[t.address] = { decimals: 6, symbol: t.symbol, balances: { [W1]: 1_000_000n, [W2]: 2_000_000n } };
  const net = stubEvm({ chains: { base: { tokens } }, prices: Object.fromEntries(custom.map((t) => [`base:${t.address}`, 1])) });
  const [a, b] = await readEvmWallets([{ accountId: "e1", address: W1 }, { accountId: "e2", address: W2 }], custom, { ...net, parts: new Set(["evm-tokens"]) });
  const baseCalls = net.log.rpc.filter((x) => EVM_RPC.base.includes(x.url));
  ok(CALLS_PER_REQUEST === 100 && baseCalls.length === 2 && baseCalls.every((x) => x.calls <= 100) && baseCalls.reduce((s, x) => s + x.calls, 0) === 120, "2 wallets × 60 tokens = 120 reads: two calls, none over 100");
  ok(a!.positions.every((p) => p.valueUsd === 1) && b!.positions.every((p) => p.valueUsd === 2) && a!.positions.length === 60, "and every answer lands on its own wallet and token");
  eq(net.log.prices.length, 1, "60 prices fit one price call");
}

const rabby = (over: Partial<Account> = {}): Account => ({ id: "e1", name: "Rabby", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "evm", address: W1 }, ...over });

section("[evm] the refresh end to end: holdings named by token, chain and wallet; one holding reads only its own chain");
{
  const net = stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), eth: { [W1]: 5n * 10n ** 17n } } }, prices: PRICES });
  const res = await planWallets({ accounts: [rabby()], holdings: [], eventsByHolding: new Map(), date: "2026-12-05", nowIso: "2026-12-05T10:00:00.000Z" }, net);
  const names = res!.plan.create.map((h) => h.name).sort();
  eq(names.join(" | "), "Aave · Base · Rabby | ETH · Base · Rabby", "ETH on Base and the Aave position become holdings; zero balances don't");
  const eth = res!.plan.create.find((h) => h.name.startsWith("ETH"))!;
  ok(eth.id === walletHoldingId("e1", eth.onchain!) && eth.currency === "USD" && eth.assetClass === "crypto" && eth.accountId === "e1", "with derived ids, in USD, in the wallet's account");
  eq(res!.plan.valuations.find((v) => v.holdingId === eth.id)?.amount, 1000, "0.5 ETH × $2,000");
  eq(linkKey(eth.onchain!), `evm-token:base:${NATIVE}`, "linked to ETH on Base");
  // One holding: only its chain, only its token, no Aave.
  const one = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: PRICES });
  const r1 = await planWallets({ accounts: [rabby()], holdings: [eth], eventsByHolding: new Map(), date: "2026-12-05", nowIso: "2026-12-05T10:00:00.000Z", holdingIds: [eth.id] }, one);
  eq(r1!.plan.valuations[0]?.amount, 2000, "the holding is re-valued");
  ok(one.log.rpc.length === 1 && EVM_RPC.base.includes(one.log.rpc[0]!.url) && one.log.rpc[0]!.calls === 1, "one call, on Base only, for one balance (no Aave, no OP Mainnet)");
  eq(one.log.prices[0]?.slice(PRICE_API.length), "coingecko:ethereum", "and one price");
  // One Aave holding: only its chain's Aave, nothing else.
  const aaveH = res!.plan.create.find((h) => h.onchain?.kind === "aave")!;
  const oneAave = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices: PRICES });
  const r5 = await planWallets({ accounts: [rabby()], holdings: [aaveH], eventsByHolding: new Map(), date: "2026-12-05", nowIso: "2026-12-05T10:00:00.000Z", holdingIds: [aaveH.id] }, oneAave);
  ok(r5!.plan.valuations[0]?.amount === 2000 && oneAave.log.rpc.length === 3 && oneAave.log.rpc.every((x) => EVM_RPC.base.includes(x.url)), "an Aave holding on Base reads Aave on Base only (three calls, none on OP Mainnet)");
  // A custom Aave deposit token added as a plain token is counted once, in the Aave position.
  const aTok: EvmToken = { chain: "base", address: aWETH, symbol: "aBasWETH", decimals: 18 };
  const dbl = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices: { ...PRICES, [`base:${aWETH}`]: 2000 } });
  const r2 = await planWallets({ accounts: [rabby()], holdings: [], eventsByHolding: new Map(), evmTokens: [aTok], date: "2026-12-05", nowIso: "2026-12-05T10:00:00.000Z" }, dbl);
  ok(r2!.plan.create.some((h) => h.onchain?.kind === "aave") && !r2!.plan.create.some((h) => h.onchain?.kind === "evm-token" && h.onchain.address === aWETH), "an Aave deposit token added by hand isn't counted again next to the Aave position");
  // An Aave holding whose chain answered without a position goes to 0 (once).
  const gone = { ...res!.plan.create.find((h) => h.onchain?.kind === "aave")! };
  const empty = stubEvm({ chains: { base: aaveBase() }, prices: PRICES });
  const r3 = await planWallets({ accounts: [rabby()], holdings: [gone], eventsByHolding: new Map([[gone.id, [{ id: "v", holdingId: gone.id, date: "2026-12-04", type: "valuation", amount: 2000 }]]]), date: "2026-12-05", nowIso: "2026-12-05T10:00:00.000Z" }, empty);
  eq(r3!.plan.valuations.find((v) => v.holdingId === gone.id)?.amount, 0, "an Aave position closed since: 0");
  // …but not when Aave on that chain couldn't be read.
  const unread = stubEvm({ chains: { base: { ...aaveBase(), shortRecord: WETH } }, prices: PRICES });
  const r4 = await planWallets({ accounts: [rabby()], holdings: [gone], eventsByHolding: new Map([[gone.id, [{ id: "v", holdingId: gone.id, date: "2026-12-04", type: "valuation", amount: 2000 }]]]), date: "2026-12-05", nowIso: "2026-12-05T10:00:00.000Z" }, unread);
  ok(!r4!.plan.valuations.some((v) => v.holdingId === gone.id) && r4!.plan.skipped.some((s) => s.name === gone.name && s.reason.includes("couldn't be read")), "Aave unreadable: the value stays, and the user is told");
  // Solana and EVM wallets in one refresh.
  const sol: Account = { id: "s1", name: "Phantom", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "solana", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } };
  ok(walletAccounts([rabby(), sol], []).length === 2, "a Solana and an EVM wallet are both read");
  const plan = planWalletRefresh([], [rabby(), rabby({ id: "e9", name: "Copy" })], [], new Map(), "2026-12-05", "2026-12-05T10:00:00.000Z");
  ok(plan.notes.some((n) => n.name === "Copy" && n.reason.includes("same wallet address as Rabby")), "two accounts with one EVM address: the second is pointed out");
}

section("[evm] adding a token: its name and decimals from the chain");
{
  const net = stubEvm({ chains: { base: { tokens: { [`0x${"ee".repeat(20)}`]: { decimals: 9, symbol: "PEPE" } } } } });
  const info = await lookupEvmToken("base", `0x${"ee".repeat(20)}`, net.fetchImpl);
  ok(info?.symbol === "PEPE" && info.decimals === 9, "a token gives its symbol and decimals");
  eq(await lookupEvmToken("base", W1, net.fetchImpl), null, "a wallet (no contract) isn't a token");
  eq(await lookupEvmToken("base", "0x1234", net.fetchImpl), null, "a malformed address isn't looked up");
  const odd = stubEvm({ chains: { base: { tokens: { [`0x${"ef".repeat(20)}`]: { decimals: 99, symbol: "ODD" } } } } });
  eq(await lookupEvmToken("base", `0x${"ef".repeat(20)}`, odd.fetchImpl), null, "absurd decimals aren't trusted");
}

section("[evm] a deposit token is never counted twice, even when Aave can't be read");
{
  const DATE = "2026-12-05";
  const NOW = "2026-12-05T10:00:00.000Z";
  const H = (id: string, link: OnchainLink, accountId = "e1"): Holding => ({ id, name: id, personId: "p1", accountId, assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: link });
  const V = (id: string, amount: number, over: Partial<HoldingEvent> = {}): [string, HoldingEvent[]] => [id, [{ id: `v-${id}`, holdingId: id, date: "2026-12-04", type: "valuation", amount, ...over }]];
  const aTok: EvmToken = { chain: "base", address: aWETH, symbol: "aBasWETH", decimals: 18 };
  const aTokLink: OnchainLink = { kind: "evm-token", ...aTok };
  const prices = { ...PRICES, [`base:${aWETH}`]: 2000 };
  const aaveH = H("aave", { kind: "aave", chain: "base" });
  // Aave fails this time while its holding still counts the deposit: the user-added deposit token
  // isn't made a holding of its own.
  const failing = stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), failBalance: [dUSDC] } }, prices });
  const d1 = await planWallets({ accounts: [rabby()], holdings: [aaveH], eventsByHolding: new Map([V("aave", 2000)]), evmTokens: [aTok], date: DATE, nowIso: NOW }, failing);
  ok(!d1!.plan.create.some((h) => h.onchain?.kind === "evm-token" && h.onchain.address === aWETH) &&
    d1!.plan.skipped.some((x) => x.name === "aBasWETH · Base · Rabby" && x.reason.includes("not added yet")),
    "Aave unreadable: a token that may be its deposit token isn't added (the Aave holding still counts it), and it's said");
  // The same token on the other chain isn't held back by Base's Aave.
  const opTok: EvmToken = { chain: "optimism", address: `0x${"c3".repeat(20)}`, symbol: "XYZ", decimals: 18 };
  const opNet = stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), failBalance: [dUSDC] }, optimism: { tokens: { [opTok.address]: { decimals: 18, symbol: "XYZ", balances: { [W1]: 10n ** 18n } } } } }, prices: { ...prices, [`optimism:${opTok.address}`]: 3 } });
  const d2 = await planWallets({ accounts: [rabby()], holdings: [aaveH], eventsByHolding: new Map([V("aave", 2000)]), evmTokens: [opTok], date: DATE, nowIso: NOW }, opNet);
  ok(d2!.plan.create.some((h) => h.name === "XYZ · OP Mainnet · Rabby"), "a token on another chain is added as usual");
  // A holding made for the deposit token before Aave had one: 0 once the Aave holding exists.
  const tokH = H("atok", aTokLink);
  const both = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices });
  const d3 = await planWallets({ accounts: [rabby()], holdings: [tokH], eventsByHolding: new Map([V("atok", 2000)]), evmTokens: [aTok], date: DATE, nowIso: NOW }, both);
  ok(d3!.plan.create.some((h) => h.onchain?.kind === "aave") && d3!.plan.valuations.find((v) => v.holdingId === "atok")?.amount === 0 &&
    d3!.plan.notes.some((n) => n.name === "atok" && n.reason.includes("already counts")),
    "the deposit token's holding goes to 0 when the Aave holding is made, so the deposit counts once");
  const total = d3!.plan.valuations.reduce((sum, v) => sum + v.amount, 0);
  eq(total, 2000, "the wallet's total is the deposit, once");
  // Already 0: nothing written again.
  const d4 = await planWallets({ accounts: [rabby()], holdings: [tokH, aaveH], eventsByHolding: new Map([V("atok", 0), V("aave", 2000)]), evmTokens: [aTok], date: DATE, nowIso: NOW }, both);
  ok(!d4!.plan.valuations.some((v) => v.holdingId === "atok"), "a deposit token's holding already at 0 isn't written again");
}

section("[evm] a deposit token isn't valued while a position that may count it can't be read");
{
  const DATE = "2026-12-05";
  const NOW = "2026-12-05T10:00:00.000Z";
  const H = (id: string, link: OnchainLink): Holding => ({ id, name: id, personId: "p1", accountId: "e1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: link });
  const V = (id: string, amount: number, over: Partial<HoldingEvent> = {}): [string, HoldingEvent[]] => [id, [{ id: `v-${id}`, holdingId: id, date: "2026-12-04", type: "valuation", amount, ...over }]];
  const aTok: EvmToken = { chain: "base", address: aWETH, symbol: "aBasWETH", decimals: 18 };
  const aTokLink: OnchainLink = { kind: "evm-token", ...aTok };
  const prices = { ...PRICES, [`base:${aWETH}`]: 2000 };
  const aaveH = H("aave", { kind: "aave", chain: "base" });
  const tokH = H("atok", aTokLink);
  const failing = () => stubEvm({ chains: { base: { ...aaveBase({ aWETH: 10n ** 18n }), failBalance: [dUSDC] } }, prices });
  // A full refresh: the token's holding was already set to 0 as Aave's deposit token, and Aave
  // can't be read this time (its holding keeps its $2,000).
  const f1 = await planWallets({ accounts: [rabby()], holdings: [aaveH, tokH], eventsByHolding: new Map([V("aave", 2000), V("atok", 0)]), evmTokens: [aTok], date: DATE, nowIso: NOW }, failing());
  ok(!f1!.plan.valuations.some((v) => v.holdingId === "atok") && f1!.plan.skipped.some((x) => x.name === "atok" && x.reason.includes("aave couldn't be read this time") && x.reason.includes("value left as it was")),
    "the deposit token's holding isn't given $2,000 next to Aave's $2,000: it stays at 0, and the user is told");
  ok(!f1!.plan.valuations.some((v) => v.holdingId === "aave"), "and Aave keeps its last value");
  // A 0 can't count anything twice, so it still goes through.
  const emptied = stubEvm({ chains: { base: { ...aaveBase(), failBalance: [dUSDC] } }, prices });
  const f2 = await planWallets({ accounts: [rabby()], holdings: [aaveH, tokH], eventsByHolding: new Map([V("aave", 2000), V("atok", 300)]), evmTokens: [aTok], date: DATE, nowIso: NOW }, emptied);
  eq(f2!.plan.valuations.find((v) => v.holdingId === "atok")?.amount, 0, "a deposit token the wallet no longer holds goes to 0 even while Aave can't be read");
  // Refreshing just the token's holding (after adding a transaction to it) reads Aave on its chain
  // too, so it knows the token is Aave's.
  const both = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices });
  const b1 = await planWallets({ accounts: [rabby()], holdings: [aaveH, tokH], eventsByHolding: new Map([V("aave", 2000, { readFrom: walletTag(rabby().wallet) }), V("atok", 2000)]), evmTokens: [aTok], date: DATE, nowIso: NOW, holdingIds: ["atok"] }, both);
  const b1v = Object.fromEntries(b1!.plan.valuations.map((v) => [v.holdingId, v.amount]));
  ok(JSON.stringify(b1v) === JSON.stringify({ atok: 0 }) && b1!.plan.unchanged.includes("aave"),
    "refreshing only the deposit token's holding sets it to 0 (it is Aave's), never $2,000, and re-reads the Aave holding that counts it ($2,000, as shown, so not written again): the deposit counts once");
  ok(both.log.rpc.length === 4 && both.log.rpc.every((x) => EVM_RPC.base.includes(x.url)), "four calls, all on Base: the token's balance and Aave's three");
  const b2 = await planWallets({ accounts: [rabby()], holdings: [aaveH, tokH], eventsByHolding: new Map([V("aave", 2000), V("atok", 0)]), evmTokens: [aTok], date: DATE, nowIso: NOW, holdingIds: ["atok"] }, failing());
  ok(!b2!.plan.valuations.some((v) => v.holdingId === "atok") && b2!.plan.skipped.some((x) => x.name === "atok" && x.reason.includes("value left as it was")),
    "and when Aave can't be read then, the token's holding is left as it was");
  // Built-in tokens are never receipts: refreshing one doesn't read Aave.
  const usdcH = H("usdc", { kind: "evm-token", chain: "base", address: USDC_BASE, symbol: "USDC", decimals: 6 });
  const plain = stubEvm({ chains: { base: { ...aaveBase(), tokens: { ...aaveBase().tokens, [USDC_BASE]: { decimals: 6, symbol: "USDC", balances: { [W1]: 5_000_000n } } } } }, prices });
  const b3 = await planWallets({ accounts: [rabby()], holdings: [aaveH, usdcH], eventsByHolding: new Map([V("aave", 2000)]), date: DATE, nowIso: NOW, holdingIds: ["usdc"] }, plain);
  ok(b3!.plan.valuations[0]?.amount === 5 && plain.log.rpc.length === 1, "a built-in token's holding is refreshed with one balance call, Aave or not");
  // Only a tracked Aave holding in the token's own account makes the refresh read Aave.
  const stopped = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices });
  await planWallets({ accounts: [rabby()], holdings: [{ ...aaveH, archived: true }, tokH], eventsByHolding: new Map([V("atok", 0)]), evmTokens: [aTok], date: DATE, nowIso: NOW, holdingIds: ["atok"] }, stopped);
  eq(stopped.log.rpc.length, 1, "an Aave holding the user stopped tracking: just the token's balance is read");
  const elsewhere = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices });
  const ledger = rabby({ id: "e2", name: "Ledger", wallet: { chain: "evm", address: W2 } });
  await planWallets({ accounts: [rabby(), ledger], holdings: [{ ...aaveH, accountId: "e2" }, tokH], eventsByHolding: new Map([V("atok", 0)]), evmTokens: [aTok], date: DATE, nowIso: NOW, holdingIds: ["atok"] }, elsewhere);
  eq(elsewhere.log.rpc.length, 1, "an Aave holding in another account: just the token's balance is read");
  // Refreshing the Aave holding reads its tracked tokens too, but never a stopped one.
  const aaveOnly = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices });
  await planWallets({ accounts: [rabby()], holdings: [aaveH, { ...tokH, archived: true }], eventsByHolding: new Map([V("aave", 2000)]), evmTokens: [aTok], date: DATE, nowIso: NOW, holdingIds: ["aave"] }, aaveOnly);
  eq(aaveOnly.log.rpc.length, 3, "refreshing Aave with its deposit token's holding stopped: Aave's three calls only, no token balance");
  const aaveAndTok = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices });
  await planWallets({ accounts: [rabby()], holdings: [aaveH, tokH], eventsByHolding: new Map([V("aave", 2000), V("atok", 0)]), evmTokens: [aTok], date: DATE, nowIso: NOW, holdingIds: ["aave"] }, aaveAndTok);
  eq(aaveAndTok.log.rpc.length, 4, "(with it tracked: Aave's three and the token's balance)");
  // A stopped holding passed to the plan directly settles nothing else either.
  const stoppedRead: WalletRead = {
    accountId: "e1",
    positions: [{ link: { kind: "aave", chain: "base" }, name: "Aave · Base", valueUsd: 2000, detail: "", receipts: [linkKey(aTokLink)] }, { link: aTokLink, name: "aBasWETH · Base", valueUsd: 2000, detail: "" }],
    answered: new Set([source.aave("base"), source.evmToken(aTok)]),
    complete: new Set([source.aave("base"), source.evmToken(aTok)]),
    empty: new Set(),
    problems: [],
  };
  const stoppedPlan = planWalletRefresh([stoppedRead], [rabby()], [aaveH, { ...tokH, archived: true }], new Map([V("aave", 1500), V("atok", 2000)]), DATE, NOW, new Set(["atok"]));
  eq(stoppedPlan.valuations.length, 0, "refreshing a stopped token holding writes nothing, not even the Aave holding it would bring in");
  // A position the user stopped tracking counts nothing: its deposit token is a plain balance again.
  const arch = await planWallets({ accounts: [rabby()], holdings: [{ ...aaveH, archived: true }, tokH], eventsByHolding: new Map([V("aave", 2000), V("atok", 0)]), evmTokens: [aTok], date: DATE, nowIso: NOW }, stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n }) }, prices }));
  ok(arch!.plan.valuations.find((v) => v.holdingId === "atok")?.amount === 2000 && !arch!.plan.skipped.some((x) => x.name === "atok"),
    "Aave no longer tracked: the deposit token is valued on its own ($2,000), not skipped for good as 'already counted'");
  ok(!arch!.plan.create.some((h) => h.onchain?.kind === "aave"), "and the stopped Aave position isn't made again");
  // Refreshing one holding never writes to another, even a receipt a full refresh would set to 0.
  const ethLink: OnchainLink = { kind: "evm-token", chain: "base", address: NATIVE, symbol: "ETH", decimals: 18 };
  const ethH = H("eth", ethLink);
  const answered = new Set([source.aave("base"), source.evmToken(aTok), source.evmToken({ chain: "base", address: NATIVE })]);
  const read: WalletRead = {
    accountId: "e1",
    positions: [
      { link: { kind: "aave", chain: "base" }, name: "Aave · Base", valueUsd: 2000, detail: "", receipts: [linkKey(aTokLink)] },
      { link: aTokLink, name: "aBasWETH · Base", valueUsd: 2000, detail: "" },
      { link: ethLink, name: "ETH · Base", valueUsd: 100, detail: "" },
    ],
    answered,
    complete: new Set(answered),
    empty: new Set(),
    problems: [],
  };
  const w22 = planWalletRefresh([read], [rabby()], [aaveH, tokH, ethH], new Map([V("aave", 2000), V("atok", 2000)]), DATE, NOW, new Set(["eth"]));
  ok(w22.valuations.length === 1 && w22.valuations[0]!.holdingId === "eth" && w22.notes.length === 0, "refreshing ETH writes only ETH's value");
  const full = planWalletRefresh([read], [rabby()], [aaveH, tokH, ethH], new Map([V("aave", 2000), V("atok", 2000)]), DATE, NOW);
  eq(full.valuations.find((v) => v.holdingId === "atok")?.amount, 0, "(a full refresh of the same read sets the receipt to 0)");
  // A holding the user stopped tracking: refreshing it does nothing at all.
  const quiet = stubEvm({ chains: {}, prices });
  eq(await planWallets({ accounts: [rabby()], holdings: [{ ...ethH, archived: true }], eventsByHolding: new Map(), date: DATE, nowIso: NOW, holdingIds: ["eth"] }, quiet), null, "refreshing a stopped holding plans nothing");
  eq(quiet.log.rpc.length + quiet.log.prices.length, 0, "and sends nothing");
  // An empty balance is written as 0 once, not again every day.
  const zero = () => stubEvm({ chains: { base: {} }, prices });
  const z1 = await planWallets({ accounts: [rabby()], holdings: [ethH], eventsByHolding: new Map([V("eth", 0)]), date: DATE, nowIso: NOW }, zero());
  ok(!z1!.plan.valuations.some((v) => v.holdingId === "eth"), "an empty balance whose holding already shows 0 gets no new 0");
  const z2 = await planWallets({ accounts: [rabby()], holdings: [ethH], eventsByHolding: new Map([V("eth", 40)]), date: DATE, nowIso: NOW }, zero());
  eq(z2!.plan.valuations.find((v) => v.holdingId === "eth")?.amount, 0, "one that showed $40 goes to 0");
  const sold: HoldingEvent[] = [
    { id: "b", holdingId: "eth", date: "2026-11-01", type: "buy", units: 1, amount: 100 },
    { id: "s", holdingId: "eth", date: "2026-11-20", type: "sell", units: 1, amount: 120 },
  ];
  const z3 = await planWallets({ accounts: [rabby()], holdings: [ethH], eventsByHolding: new Map([["eth", sold]]), date: DATE, nowIso: NOW }, zero());
  ok(!z3!.plan.valuations.some((v) => v.holdingId === "eth"), "and one recorded as fully sold gets no 0 either");
  // Multicall3's success flag is a bool: anything else means the answer isn't what it seems.
  const flagged = (flag: number): string => `0x${word(0x20)}${word(1)}${word(0x20)}${word(flag)}${word(0x40)}${word(32)}${word(5)}`;
  const okAnswer = decodeAggregate3(flagged(1));
  ok(okAnswer.length === 1 && okAnswer[0]!.success && decodeUint(okAnswer[0]!.data) === 5n, "(a well-formed answer: success, 5)");
  let notBool = false;
  try {
    decodeAggregate3(flagged(2));
  } catch {
    notBool = true;
  }
  ok(notBool, "a success flag of 2 is refused, never read as success or failure");
  // Tokens of holdings the user stopped tracking aren't read.
  const gone = { kind: "evm-token" as const, chain: "optimism" as const, address: `0x${"dd".repeat(20)}`, symbol: "OLD", decimals: 9 };
  ok(!trackedEvmTokens([], [{ onchain: gone, archived: true }]).some((t) => t.symbol === "OLD") && trackedEvmTokens([], [{ onchain: gone }]).some((t) => t.symbol === "OLD"),
    "a token that only a stopped holding has isn't checked; one a tracked holding has is");
}

section("[evm] what has no price is said, and odd values or answers are never written");
{
  const DATE = "2026-12-05";
  const NOW = "2026-12-05T10:00:00.000Z";
  // Aave with one asset no price service knows: no Aave holding, and the reason names the asset.
  const noUsdc = stubEvm({ chains: { base: aaveBase({ aWETH: 10n ** 18n, aUSDC: 5_000_000n }) }, prices: { "coingecko:ethereum": 2000, [`base:${WETH}`]: 2000 } });
  const p1 = await planWallets({ accounts: [rabby()], holdings: [], eventsByHolding: new Map(), date: DATE, nowIso: NOW }, noUsdc);
  ok(!p1!.plan.create.some((h) => h.onchain?.kind === "aave") && p1!.plan.skipped.some((x) => x.name === "Aave · Base · Rabby" && x.reason === "not added: no price for USDC in Aave on Base"),
    "an Aave position with an unpriced asset isn't added, and the reason names the asset");
  // A token with no price: said too.
  const odd: EvmToken = { chain: "base", address: `0x${"c4".repeat(20)}`, symbol: "ODD", decimals: 18 };
  const noPrice = stubEvm({ chains: { base: { tokens: { [odd.address]: { decimals: 18, symbol: "ODD", balances: { [W1]: 10n ** 18n } } } } }, prices: PRICES });
  const p2 = await planWallets({ accounts: [rabby()], holdings: [], eventsByHolding: new Map(), evmTokens: [odd], date: DATE, nowIso: NOW }, noPrice);
  ok(p2!.plan.skipped.some((x) => x.name === "ODD · Base · Rabby" && x.reason.startsWith("not added: no price for 1 ODD on Base")), "a held token with no price isn't added silently");
  // A price of 0 or below is no price.
  const zeroPrice = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: { "coingecko:ethereum": 0 } });
  const [z] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...zeroPrice, parts: new Set(["evm-tokens"]) });
  eq(z!.positions.find((p) => p.name === "ETH · Base")?.valueUsd, null, "a price of 0 is no price, never a $0 value");
  // An absurd balance: no holding at all (not an empty one).
  const huge = stubEvm({ chains: { base: { eth: { [W1]: 2n ** 230n } } }, prices: PRICES });
  const p3 = await planWallets({ accounts: [rabby()], holdings: [], eventsByHolding: new Map(), date: DATE, nowIso: NOW }, huge);
  ok(!p3!.plan.create.some((h) => h.name.startsWith("ETH · Base")) && p3!.plan.skipped.some((x) => x.name === "ETH · Base · Rabby" && x.reason.startsWith("implausible")),
    "an absurd balance makes no holding, and is reported");
  // A value the user entered for today by hand stands.
  const ethLink: OnchainLink = { kind: "evm-token", chain: "base", address: NATIVE, symbol: "ETH", decimals: 18 };
  const ethH: Holding = { id: walletHoldingId("e1", ethLink), name: "ETH", personId: "p1", accountId: "e1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: ethLink };
  const byHand: HoldingEvent = { id: "mine", holdingId: ethH.id, date: DATE, type: "valuation", amount: 1234, createdAt: "2026-12-05T09:00:00.000Z" };
  const one = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: PRICES });
  const p4 = await planWallets({ accounts: [rabby()], holdings: [ethH], eventsByHolding: new Map([[ethH.id, [byHand]]]), date: DATE, nowIso: NOW }, one);
  ok(!p4!.plan.valuations.some((v) => v.holdingId === ethH.id) && p4!.plan.skipped.some((x) => x.reason === "a value for today was entered by hand, not overwritten"),
    "a value entered by hand today isn't replaced by the refresh");
  // A holding whose link is broken (a hand-edited backup) doesn't stop the refresh.
  const broken = { ...ethH, id: "broken", onchain: { kind: "evm-token", chain: "base" } as unknown as OnchainLink };
  const p5 = await planWallets({ accounts: [rabby()], holdings: [broken], eventsByHolding: new Map(), date: DATE, nowIso: NOW }, one);
  ok(p5 !== null && p5.plan.create.some((h) => h.name === "ETH · Base · Rabby"), "a broken holding link doesn't stop every wallet's refresh");
}

section("[evm] node answers that don't read pass to the next node; Aave's markets must all read");
{
  const at = (net: ReturnType<typeof stubEvm>, chain: EvmChain) => net.log.rpc.filter((x) => EVM_RPC[chain].includes(x.url)).map((x) => EVM_RPC[chain].indexOf(x.url));
  for (const [what, opt] of [["an empty result", "emptyResult"], ["a garbled result", "garble"], ["one answer too few", "shortAnswer"]] as const) {
    const net = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: PRICES, [opt]: [EVM_RPC.base[0]!] });
    const [r] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...net, parts: new Set(["evm-tokens"]), chains: new Set(["base"]) });
    ok(r!.positions.find((p) => p.name === "ETH · Base")?.valueUsd === 2000 && at(net, "base").join() === "0,1", `${what} from the first node: the second node answers`);
  }
  const allShort = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n } } }, prices: PRICES, shortAnswer: [...EVM_RPC.base] });
  const [s] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...allShort, parts: new Set(["evm-tokens"]), chains: new Set(["base"]) });
  ok(s!.answered.size === 0 && s!.positions.length === 0, "answers that don't line up with the calls are never read (a balance could land on the wrong token)");
  // A reverted balance call carrying one word of data: unknown, never that number.
  const reverts = stubEvm({ chains: { base: { tokens: { [USDC_BASE]: { decimals: 6, symbol: "USDC", balances: { [W1]: 5_000_000n } } }, failBalance: [USDC_BASE] } }, prices: PRICES });
  const [rv] = await readEvmWallets([{ accountId: "e1", address: W1 }], DEFAULT_EVM_TOKENS, { ...reverts, parts: new Set(["evm-tokens"]), chains: new Set(["base"]) });
  ok(!rv!.answered.has(`evm-token:base:${USDC_BASE}`) && !rv!.positions.some((p) => p.name === "USDC · Base"), "a reverted call's data is never read as a balance");
  // Aave answering with no markets is a broken answer: never "nothing in Aave" (that would zero it).
  const noMarkets = stubEvm({ chains: { base: { aave: [] } }, prices: PRICES });
  const [nm] = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...noMarkets, parts: new Set(["aave"]), chains: new Set(["base"]) });
  ok(!nm!.answered.has("aave:base") && nm!.problems.includes("Aave on Base unavailable"), "an empty market list: Aave on Base unknown");
  // A market whose deposit token is the zero address, or whose asset has absurd decimals: unknown.
  const ZERO = `0x${"0".repeat(40)}`;
  const zeroTok = stubEvm({ chains: { base: { aave: [{ asset: WETH, aToken: ZERO, debt: dWETH }] } }, prices: PRICES });
  const [zt] = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...zeroTok, parts: new Set(["aave"]), chains: new Set(["base"]) });
  ok(!zt!.answered.has("aave:base"), "a market with no deposit token: Aave on Base unknown");
  const BIG = `0x${"e7".repeat(20)}`;
  const bigDec = stubEvm({ chains: { base: { aave: [{ asset: BIG, aToken: aWETH, debt: dWETH }], tokens: { [BIG]: { decimals: 77, symbol: "BIG" }, [aWETH]: { decimals: 18, symbol: "a" }, [dWETH]: { decimals: 18, symbol: "d" } } } }, prices: PRICES });
  const [bd] = await readEvmWallets([{ accountId: "e1", address: W1 }], [], { ...bigDec, parts: new Set(["aave"]), chains: new Set(["base"]) });
  ok(!bd!.answered.has("aave:base"), "a market asset with absurd decimals: Aave on Base unknown");
}

section("[evm] two wallets in one refresh, the account that reads, and refreshing one holding");
{
  const DATE = "2026-12-05";
  const NOW = "2026-12-05T10:00:00.000Z";
  const ethLink: OnchainLink = { kind: "evm-token", chain: "base", address: NATIVE, symbol: "ETH", decimals: 18 };
  const second = rabby({ id: "e2", name: "Ledger", wallet: { chain: "evm", address: W2 } });
  const H = (account: Account): Holding => ({ id: walletHoldingId(account.id, ethLink), name: `ETH ${account.name}`, personId: "p1", accountId: account.id, assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: ethLink });
  const h1 = H(rabby());
  const h2 = H(second);
  // Only the second wallet holds USDC (and has a holding for it); the first reads 0 USDC.
  const usdcLink: OnchainLink = { kind: "evm-token", chain: "base", address: USDC_BASE, symbol: "USDC", decimals: 6 };
  const u2: Holding = { ...H(second), id: walletHoldingId("e2", usdcLink), name: "USDC Ledger", onchain: usdcLink };
  const net = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n, [W2]: 2n * 10n ** 18n }, tokens: { [USDC_BASE]: { decimals: 6, symbol: "USDC", balances: { [W2]: 250_000_000n } } } } }, prices: PRICES });
  const r = await planWallets({ accounts: [rabby(), second], holdings: [h1, h2, u2], eventsByHolding: new Map(), date: DATE, nowIso: NOW }, net);
  ok(r!.plan.valuations.find((v) => v.holdingId === h1.id)?.amount === 2000 && r!.plan.valuations.find((v) => v.holdingId === h2.id)?.amount === 4000,
    "each wallet's value lands on its own account's holding");
  ok(r!.plan.valuations.filter((v) => v.holdingId === u2.id).map((v) => v.amount).join() === "250" && r!.plan.skipped.length === 0,
    "one wallet's read never values (or zeroes) another account's holding, and nothing is reported as a duplicate");
  // Refreshing one holding reads only its own wallet.
  const one = stubEvm({ chains: { base: { eth: { [W1]: 10n ** 18n, [W2]: 2n * 10n ** 18n } } }, prices: PRICES });
  const r1 = await planWallets({ accounts: [rabby(), second], holdings: [h1, h2], eventsByHolding: new Map(), date: DATE, nowIso: NOW, holdingIds: [h2.id] }, one);
  ok(r1!.plan.valuations.length === 1 && r1!.plan.valuations[0]!.holdingId === h2.id && one.log.rpc.length === 1 && one.log.rpc[0]!.calls === 1,
    "one holding: one balance read, for its own wallet only");
  // Which account reads: archived wallet holdings don't make an account the reader.
  const a1 = rabby({ id: "a1", name: "First" });
  const b2 = rabby({ id: "b2", name: "Second" });
  const old: Holding = { ...H(b2), archived: true };
  eq(walletReaders([b2, a1], [old]).readers[0]?.id, "a1", "an account whose wallet holdings are all archived isn't preferred: the smallest id reads");
  eq(walletReaders([a1, b2], [{ ...old, archived: false }]).readers[0]?.id, "b2", "one with active wallet holdings is");
  // An account switched from Solana to EVM: its old Solana holdings aren't "unreadable this time".
  const solH: Holding = { id: "sol", name: "SOL · Rabby", personId: "p1", accountId: "e1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: { kind: "token", mint: "So11111111111111111111111111111111111111112", symbol: "SOL" } };
  const sw = await planWallets({ accounts: [rabby()], holdings: [solH], eventsByHolding: new Map([["sol", [{ id: "v", holdingId: "sol", date: "2026-12-04", type: "valuation", amount: 500 }]]]), date: DATE, nowIso: NOW }, net);
  const kind = unreadHoldings([rabby()], [solH], new Map([["sol", [{ id: "v", holdingId: "sol", date: "2026-12-04", type: "valuation", amount: 500 }]]]));
  ok(!sw!.plan.skipped.some((x) => x.name === "SOL · Rabby") && sw!.plan.notes.length === 0 && kind.length === 1 && kind[0]!.why === "other-kind" && kind[0]!.value === 500,
    "holdings from the account's earlier Solana address: asked about on the screens as not read any more (not 'couldn't be read this time')");
}

section("[evm] the small readers at their edges");
{
  const word32 = (n: bigint): string => n.toString(16).padStart(64, "0");
  eq(decodeAddressAt(`0x${word32(1)}${"ab".repeat(15)}`, 1), null, "a struct field cut short isn't read from what's there");
  // aggregate3 whose data claims more bytes than follow.
  const cut = `0x${word32(0x20n)}${word32(1n)}${word32(0x20n)}${word32(1n)}${word32(0x40n)}${word32(0x40n)}${word32(7n)}`;
  let threw = false;
  try {
    decodeAggregate3(cut);
  } catch {
    threw = true;
  }
  ok(threw, "call data longer than the answer is refused");
  eq(decodeAddressList(`0x${word32(0x20n)}${word32(1n)}${"ff".repeat(12)}${"11".repeat(20)}`), null, "an address list entry with high bits set isn't an address");
  eq(decodeString(`0x${word32(0x20n)}${word32(2n)}${"fffe".padEnd(64, "0")}`), null, "a symbol that isn't valid text is no symbol");
  eq(decodeString(`0x${"0".repeat(64)}`), null, "an empty bytes32 symbol is no symbol");
  ok(isEvmAddress(`0X${"ab".repeat(20)}`) && walletKey({ chain: "evm", address: `0X${"AB".repeat(20)}` }) === `evm:0x${"ab".repeat(20)}`, "a 0X prefix is the same address");
  // What counts as a readable token.
  const t: EvmToken = { chain: "base", address: `0x${"c5".repeat(20)}`, symbol: "T", decimals: 6 };
  ok(isReadableEvmToken(t) && isReadableEvmToken({ ...t, address: NATIVE }), "a well-formed token, and ETH");
  const bad = [{ ...t, symbol: " " }, { ...t, decimals: -1 }, { ...t, decimals: 1.5 }, { ...t, decimals: 37 }, { ...t, chain: "polygon" }, { ...t, address: "0x12" }, null, "x"];
  eq(bad.filter((b) => isReadableEvmToken(b)).length, 0, "blank names, decimals out of range or fractional, other chains, bad addresses and non-objects are refused");
  ok(EVM_CHAINS.every((c) => isEvmChain(c)) && !isEvmChain("polygon"), "the supported chains are exactly EVM_CHAINS");
  // Raw amounts.
  eq(units("12345", 2), 123.45, "a raw amount in whole units");
  eq(units(500, 1), 50, "a whole number sent as a number");
  ok([units("100", 37), units("100", -1), units("100", 1.5), units("1.5", 2), units(-5, 1), units(" 12", 0)].every((v) => v === null), "decimals out of range, fractions and signs aren't raw amounts");
  ok(rawDigits("007") === "007" && rawDigits(1.5) === null && rawDigits("0x10") === null, "only digit strings and whole numbers are raw digits");
  // More than one price call's worth of tokens.
  const many: EvmToken[] = Array.from({ length: PRICES_PER_REQUEST + 1 }, (_, i) => ({ chain: "base", address: `0x${(i + 1).toString(16).padStart(40, "0")}`, symbol: `T${i}`, decimals: 6 }));
  const tokens: Record<string, StubToken> = {};
  for (const m of many) tokens[m.address] = { decimals: 6, symbol: m.symbol, balances: { [W1]: 1_000_000n } };
  const net = stubEvm({ chains: { base: { tokens } }, prices: Object.fromEntries(many.map((m) => [`base:${m.address}`, 1])) });
  const [r] = await readEvmWallets([{ accountId: "e1", address: W1 }], many, { ...net, parts: new Set(["evm-tokens"]), chains: new Set(["base"]) });
  ok(net.log.prices.length === 2 && r!.positions.filter((p) => p.valueUsd === 1).length === PRICES_PER_REQUEST + 1, "61 prices: two price calls, every token priced");
}

done();
