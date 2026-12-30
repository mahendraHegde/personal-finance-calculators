// Tests for Solana wallet holdings: address maths (checked against real on-chain accounts), the
// API parsers, the wallet read driven by a stub network, the refresh plan, and the store's atomic
// apply. No network here. The fixtures have the shape of real responses (seen on 2026-12-05), with
// the public tokens, vaults and prices of that day. The wallets, positions and amounts are made up.

import { associatedTokenAddress, base58Decode, base58Encode, isSolanaAddress, TOKEN_2022_PROGRAM } from "../src/lib/solana/address";
import { DEFAULT_SOLANA_TOKENS, SOL_MINT, trackedSolanaTokens } from "../src/features/portfolio/domain/solana";
import {
  DUST_USD,
  linkKey,
  MAX_PLAUSIBLE_USD,
  planWalletRefresh,
  walletAccounts,
  walletHoldingId,
  walletReaders, walletTag,
  type WalletRead,
} from "../src/features/portfolio/domain/wallets";
import { AUTO_VALUATION_NOTE, isAutoMark, refreshBlockedOn, WALLET_VALUATION_NOTE } from "../src/features/portfolio/domain/prices";
import {
  JUPITER_API,
  JUPITER_GAP_MS,
  KAMINO_API,
  lookupMint,
  parseJupiterBorrow,
  parseJupiterEarn,
  parseKamino,
  readSolanaWallets as readWallets,
  RPC_BATCH,
  SOLANA_RPC,
} from "../src/features/portfolio/services/solana-service";
import { unreadHoldings } from "../src/features/portfolio/domain/wallet-watch";
import { planWallets } from "../src/features/portfolio/services/wallet-service";
import { editTime } from "../src/lib/sync/merge";
import { createPacer, nextSlot } from "../src/lib/util/pacer";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { deleteHolding, hasWalletNews, NO_WALLET_NEWS, refreshWallets, toggleTracking, walletReport, walletsUnread } from "../src/features/portfolio/ui/wallet-refresh";
import { currentHoldingValue } from "../src/features/portfolio/domain/holdings";
import type { Account, Holding, HoldingEvent, SolanaToken } from "../src/features/portfolio/model/types";
import { formatDate } from "../src/lib/util/format";
import { done, eq, near, ok, section } from "./_harness";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const JL_USDC = "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D";
// Made-up wallets (valid addresses that belong to nobody we know of).
const W1 = base58Encode(new Uint8Array(32).fill(7));
const W2 = base58Encode(new Uint8Array(32).fill(9));
// Made-up positions: a loan and two Kamino obligations.
const LOAN = base58Encode(new Uint8Array(32).fill(11));
const LENDING = base58Encode(new Uint8Array(32).fill(12));
const MULTIPLY = base58Encode(new Uint8Array(32).fill(13));

section("[solana] addresses: base58, public-address check, token account derivation");
{
  ok(isSolanaAddress(W1) && isSolanaAddress(USDC), "a 32-byte base58 address is accepted");
  eq(base58Encode(base58Decode(USDC)!), USDC, "base58 round-trips");
  // Addresses carry no checksum, so a dropped character can still decode to 32 bytes (43-character
  // addresses are normal); what's checked is the byte length.
  ok(!isSolanaAddress("EPjFWdd5AufqSSqeM2qN1xzybapC8G4w"), "a truncated address (about 23 bytes) is refused");
  ok(isSolanaAddress(`  ${USDC}  `), "surrounding spaces from a paste are fine");
  ok(!isSolanaAddress("0PjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), "0 isn't base58");
  ok(!isSolanaAddress("abandon ability able about above absent absorb abstract absurd abuse access accident"), "a seed phrase is refused");
  ok(!isSolanaAddress(base58Encode(new Uint8Array(64).fill(5))), "a 64-byte private key is refused");
  ok(isSolanaAddress("11111111111111111111111111111111"), "the shortest address (32 zero bytes, the system program: 32 characters) is accepted");
  ok(!isSolanaAddress("1111111111111111111111111111111"), "31 ones (31 bytes) isn't an address");
  eq(Array.from(base58Decode("11111111111111111111111111111111")!).join(""), "0".repeat(32), "each leading 1 decodes to a zero byte");
  eq(base58Encode(Uint8Array.of(0, 0, 1)), "112", "each leading zero byte encodes as a 1");
  eq(base58Encode(base58Decode("1112")!), "1112", "leading zeros round-trip");
  // Ground truth: these token accounts exist on-chain with exactly this owner and mint (checked
  // with getMultipleAccounts on 2026-12-05). Owners: Circle's USDC mint authority; Kamino's main
  // market (an off-curve owner); and the PYUSD mint itself, on Token-2022.
  eq(await associatedTokenAddress("BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG", USDC), "8FYfTEy8nEXpnJmvayEFF51socCF3aYnvMxT2VpGG9ZD", "USDC token account of a regular owner");
  eq(await associatedTokenAddress("7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF", USDC), "HZNfRWaeL7vzwibnq3CkEfCqFvJC7K6VJjCTUPrfsVYB", "USDC token account of a program-owned address");
  eq(await associatedTokenAddress(PYUSD, PYUSD, TOKEN_2022_PROGRAM), "DpfSwESEAEr7eaVD7SyaZSYUgw8dY83jZvwBnQs4uag9", "a Token-2022 token account (PYUSD)");
  ok((await associatedTokenAddress(PYUSD, PYUSD)) !== "DpfSwESEAEr7eaVD7SyaZSYUgw8dY83jZvwBnQs4uag9", "the program matters: the classic program gives a different address");
  let threw = false;
  try {
    await associatedTokenAddress("not-an-address", USDC);
  } catch {
    threw = true;
  }
  ok(threw, "a bad owner throws rather than deriving garbage");
}

section("[solana] parsers: Jupiter Earn, Jupiter Borrow, Kamino");
{
  const earn = parseJupiterEarn([
    { token: { address: JL_USDC, symbol: "jlUSDC", decimals: 6, asset: { address: USDC, symbol: "USDC", decimals: 6, price: "0.999605054445" } }, ownerAddress: W1, shares: "2310987654", underlyingAssets: "2480123457" },
    { token: { address: "Cmn4v2wipYV41dkakDvCgFJpxhtaaKt11NyWV8pjSE8A", symbol: "jlUSDT", decimals: 6, asset: { symbol: "USDT", decimals: 6, price: "1" } }, ownerAddress: W1, shares: "0", underlyingAssets: "0" },
    { token: { address: "x" }, ownerAddress: W1, shares: "5", underlyingAssets: "5" },
  ]);
  eq(earn.found.length, 1, "only deposits with shares; an empty one (0 shares) is skipped");
  eq(earn.unreadable, 1, "a malformed row is counted as unreadable, never silently dropped");
  // 2,480.123457 USDC × $0.999605054445 = $2,479.143943264807: the price is $0.000394945555 under a
  // dollar, and 2,480.123457 times that is $0.979513735193.
  near(earn.found[0]!.position.valueUsd!, 2479.143943264807, 1e-12, "Earn value = underlying assets × the asset's price");
  eq(linkKey(earn.found[0]!.position.link), `jupiter-earn:${JL_USDC}`, "keyed by the receipt token");
  eq(earn.found[0]!.position.receipts?.join(), `token:${JL_USDC}`, "and marks the receipt token so it isn't counted again as a balance");
  const numeric = parseJupiterEarn([{ token: { address: JL_USDC, asset: { symbol: "USDC", decimals: 6, price: "1" } }, ownerAddress: W1, shares: 2310987654, underlyingAssets: 2480123457 }]);
  ok(numeric.unreadable === 0 && numeric.found[0]?.position.valueUsd === 2480.123457, "amounts sent as whole numbers instead of strings still read (a format change doesn't zero anything)");
  const noAsset = parseJupiterEarn([{ token: { address: JL_USDC }, ownerAddress: W1, shares: "5", underlyingAssets: "5" }, { token: { address: JL_USDC, asset: { decimals: 6 } }, ownerAddress: W1, shares: "5" }]);
  ok(noAsset.found.length === 0 && noAsset.unreadable === 2, "a deposit without its asset, or without its amount, is unreadable");

  const borrow = parseJupiterBorrow([
    {
      id: 900000001, address: LOAN, ownerAddress: W1, supply: "12345678901", borrow: "321987654",
      vault: { supplyToken: { symbol: "WSOL", uiSymbol: "SOL", decimals: 9, price: "57.022466036011" }, borrowToken: { symbol: "USDC", uiSymbol: "USDC", decimals: 6, price: "0.999519976384" } },
    },
    { id: 1, address: "closed1111111111111111111111111111111111111", ownerAddress: W1, supply: "0", borrow: "0", vault: { supplyToken: { decimals: 9, price: "1" }, borrowToken: { decimals: 6, price: "1" } } },
  ]);
  ok(borrow.found.length === 1 && borrow.unreadable === 0, "a closed position (nothing supplied or borrowed) is skipped, not unreadable");
  // 12.345678901 SOL × $57.022466036011 = $703.981055823770, and 321.987654 USDC × $0.999519976384 =
  // $321.833092322020. The first minus the second is $382.147963501750.
  near(borrow.found[0]!.position.valueUsd!, 382.14796350175, 1e-12, "Borrow value = collateral minus debt, each in its own decimals and price");
  eq(borrow.found[0]!.position.name, "Jupiter Borrow SOL/USDC #900000001", "named by its pair and position number");
  eq(parseJupiterBorrow([{ id: 3, address: "B3", ownerAddress: W1, supply: "1", vault: { supplyToken: { decimals: 9 }, borrowToken: { decimals: 6 } } }, { address: "B4" }]).unreadable, 2, "a loan without its debt amount, or without its vault, is unreadable");

  const kamino = parseKamino({
    sections: {
      lending: { indexed: true, errors: [] },
      staking: { indexed: true, errors: [] },
      liquidity: { indexed: true, errors: [] },
      multiply: { indexed: true, errors: ["prices unavailable"] },
      earn: { indexed: false, errors: [] },
    },
    lending: [
      { obligation: LENDING, netValue: "3086.69134691246913469", totalDepositValue: "4321.12345678901234567", totalBorrowValue: "1234.43210987654321098", deposits: [{ symbol: "SOL" }, { symbol: "JitoSOL" }], borrows: [{ symbol: "USDC" }] },
      { netValue: "5" },
      { obligation: "OBnull", netValue: null, value: "10000", totalDepositValue: "10000", totalBorrowValue: "9000" },
    ],
    staking: [{ mint: "KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS", symbol: "KMNO", farm: "2sFZDpBn4sA42uNbAD6QzQ98rPSmqnPyksYe6SJKVvay", value: "210.98765432109876543" }],
    liquidity: [{ strategy: "CEz5keL9hBCUbtVbmcwenthRMwmZLupxJ6YtYAgzp4ex", shareMint: "H8wNfbUU5E4gmkMdgvwH9AeDJhvxzrea3FdJes5sFNY", netValue: "65.43210987654321098" }],
    // Kamino answered these with errors or before indexing: a missing price can read as "0".
    multiply: [{ obligation: MULTIPLY, netValue: "0" }],
    earn: [{ vault: "Vau1t111111111111111111111111111111111111111", netValue: "50" }],
  });
  eq(kamino.positions.length, 3, "every readable position in the sections Kamino fully answered");
  // 4,321.12345678901234567 deposited − 1,234.43210987654321098 borrowed = 3,086.69134691246913469.
  near(kamino.positions.find((p) => p.link.kind === "kamino" && p.link.section === "lending")!.valueUsd!, 3086.691346912469, 1e-12, "lending at its net value (deposits minus borrows)");
  eq(kamino.positions[0]!.name, "Kamino Lending SOL+JitoSOL/USDC", "named by what's deposited and borrowed");
  eq(kamino.positions.find((p) => p.name.includes("Staking"))!.name, "Kamino Staking KMNO", "staking named by its token");
  eq(kamino.unreadable, 2, "a position without an address, and one whose net value is missing, are unreadable, not invented");
  ok(!kamino.positions.some((p) => p.link.kind === "kamino" && p.link.key === "OBnull"), "a missing net value is never replaced by the gross value (10,000 deposited against 9,000 borrowed isn't worth 10,000)");
  eq(kamino.answered.sort().join(","), "kamino:lending,kamino:liquidity,kamino:staking", "only sections Kamino indexed without errors count as answered");
  ok(!kamino.positions.some((p) => p.link.kind === "kamino" && (p.link.section === "multiply" || p.link.section === "earn")), "a section with errors, or not indexed yet, gives no positions at all");
  eq(kamino.unread.join(","), "Multiply,Earn", "and is reported by name");
  eq(kamino.complete.sort().join(","), "kamino:liquidity,kamino:staking", "a section with an unreadable entry answered, but isn't complete (nothing in it may be set to 0)");
  const nulled = parseKamino({ sections: { lending: { indexed: true, errors: [] }, staking: { indexed: false, errors: [] } }, lending: null, staking: [] });
  ok(nulled.answered.length === 0 && nulled.unread.join() === "Lending", "an indexed section whose list is missing hasn't answered (it isn't 'no positions'), and says so; an empty unindexed one is normal and silent");
  const hex = parseKamino({ sections: { lending: { indexed: true, errors: [] } }, lending: [{ obligation: "OBH", netValue: "0x10" }] });
  ok(hex.positions.length === 0 && hex.unreadable === 1, "a hex string isn't read as a number");
  const odd = parseKamino(JSON.parse('{"sections":{"toString":{"indexed":true,"errors":[]},"constructor":{"indexed":true,"errors":[]}},"toString":[{"vault":"V1","netValue":"1"}]}'));
  ok(odd.positions.length === 1 && odd.positions[0]!.name === "Kamino toString V1", "an unexpected section name is used as is, never matched against built-in object properties");
  eq(kamino.positions.find((p) => p.name.startsWith("Kamino Liquidity"))!.receipts?.join(), "token:H8wNfbUU5E4gmkMdgvwH9AeDJhvxzrea3FdJes5sFNY", "a liquidity share token is marked as a receipt");
  let threw = 0;
  for (const bad of [null, { not: "a list" }]) {
    try {
      parseJupiterEarn(bad);
    } catch {
      threw++;
    }
  }
  try {
    parseKamino([1]);
  } catch {
    threw++;
  }
  eq(threw, 3, "a malformed answer throws (the source counts as failed, never as 'no positions')");
}

/** A stub network: the node, Jupiter and Kamino, each answering from the given tables. */
async function stubNet(opts: {
  lamports?: Record<string, number>;
  tokens?: Record<string, { owner: string; mint: string; amount: string; decimals: number; uiAmountString?: string }>;
  prices?: Record<string, number>;
  failChunk?: number;
  shortChunk?: number;
  earn?: unknown;
  borrow?: unknown;
  kamino?: Record<string, unknown>;
  down?: string[];
}) {
  const log = { rpc: [] as string[][], urls: [] as string[], waits: [] as number[], jupiterAt: [] as number[] };
  // A fake clock that the waits move forward stands in for real time.
  let clock = 1_000_000;
  const jupiterPace = createPacer(JUPITER_GAP_MS, () => clock);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    log.urls.push(url);
    if (url.startsWith(JUPITER_API)) log.jupiterAt.push(clock);
    const reply = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body }) as unknown as Response;
    if (opts.down?.some((d) => url.includes(d))) throw new TypeError("Failed to fetch");
    if (url === SOLANA_RPC) {
      const addrs = (JSON.parse(String(init?.body)) as { params: [string[]] }).params[0];
      log.rpc.push(addrs);
      if (opts.failChunk === log.rpc.length) return reply({}, 500);
      const value = addrs.map((a) => {
        if (opts.lamports?.[a] !== undefined) return { lamports: opts.lamports[a], owner: "11111111111111111111111111111111" };
        const t = opts.tokens?.[a];
        return t
          ? { data: { parsed: { type: "account", info: { mint: t.mint, owner: t.owner, tokenAmount: { amount: t.amount, decimals: t.decimals, ...(t.uiAmountString ? { uiAmountString: t.uiAmountString } : {}) } } } } }
          : null;
      });
      // A short answer (one account missing) can't be matched to what was asked.
      return reply({ result: { value: opts.shortChunk === log.rpc.length ? value.slice(1) : value } });
    }
    if (url.startsWith(`${JUPITER_API}/price/v3?ids=`)) {
      const ids = url.split("ids=")[1]!.split(",");
      return reply(Object.fromEntries(ids.filter((m) => opts.prices?.[m] !== undefined).map((m) => [m, { usdPrice: opts.prices![m] }])));
    }
    if (url.startsWith(`${JUPITER_API}/lend/v1/earn/positions`)) return opts.earn === undefined ? reply({}, 429) : reply(opts.earn);
    if (url.startsWith(`${JUPITER_API}/lend/v1/borrow/positions`)) return opts.borrow === undefined ? reply({}, 429) : reply(opts.borrow);
    if (url.startsWith(`${KAMINO_API}/portfolio/`)) {
      const k = opts.kamino?.[url.split("/portfolio/")[1]!];
      return k === undefined ? reply({}, 404) : reply(k);
    }
    return reply({}, 404);
  };
  const wait = async (ms: number): Promise<void> => {
    log.waits.push(ms);
    clock += ms;
  };
  return { fetchImpl, wait, log, jupiterPace };
}

/** The smallest gap between two consecutive Jupiter calls. */
const minGap = (at: number[]): number => Math.min(...at.slice(1).map((t, i) => t - at[i]!));

const KAMINO_EMPTY = { sections: { lending: { indexed: true, errors: [] } }, lending: [] };

section("[solana] reading a wallet: balances in batches of 10, prices only for what's held, every source");
{
  const solAta = await associatedTokenAddress(W1, SOL_MINT);
  const usdcAta = await associatedTokenAddress(W1, USDC);
  const net = await stubNet({
    lamports: { [W1]: 2_500_000_000 },
    tokens: { [solAta]: { owner: W1, mint: SOL_MINT, amount: "500000000", decimals: 9 }, [usdcAta]: { owner: W1, mint: USDC, amount: "1234560000", decimals: 6 } },
    prices: { [SOL_MINT]: 56.9, [USDC]: 0.9994 },
    earn: [],
    borrow: [],
    kamino: { [W1]: KAMINO_EMPTY },
  });
  const [r] = await readWallets([{ accountId: "a1", address: W1 }], DEFAULT_SOLANA_TOKENS, net);
  const pos = (name: string) => r!.positions.find((p) => p.name === name);
  // 2.5 SOL of its own + 0.5 wrapped = 3 SOL × $56.90 = $170.70.
  near(pos("SOL")!.valueUsd!, 170.7, 1e-12, "SOL = the wallet's own balance plus wrapped SOL, at the SOL price");
  near(pos("USDC")!.valueUsd!, 1233.819264, 1e-12, "a token = its balance (in its own decimals) × its price");
  ok(pos("BONK") === undefined && !r!.empty.has(`token:${DEFAULT_SOLANA_TOKENS.find((t) => t.symbol === "BONK")!.mint}`), "a token the node has no account for isn't listed: neither a balance nor a 0 (BUG-34)");
  eq(net.log.rpc.length, Math.ceil((1 + DEFAULT_SOLANA_TOKENS.length) / RPC_BATCH), `the wallet and its ${DEFAULT_SOLANA_TOKENS.length} token accounts take 2 balance calls`);
  ok(net.log.rpc.every((c) => c.length <= RPC_BATCH), "no call asks for more than the node's 10 accounts");
  const priceUrl = net.log.urls.find((u) => u.includes("/price/v3"))!;
  eq(priceUrl.split("ids=")[1]!.split(",").sort().join(","), [SOL_MINT, USDC].sort().join(","), "prices are asked only for tokens actually held");
  eq(net.log.jupiterAt.length, 3, "three Jupiter calls: Earn, Borrow, prices");
  ok(JUPITER_GAP_MS >= 2000 && minGap(net.log.jupiterAt) >= JUPITER_GAP_MS, `Jupiter calls are at least its keyless 2 seconds apart (smallest gap ${minGap(net.log.jupiterAt)} ms)`);
  ok(DEFAULT_SOLANA_TOKENS.every((t) => r!.answered.has(`token:${t.mint}`)) && r!.answered.has("jupiter-earn") && r!.answered.has("jupiter-borrow") && r!.answered.has("kamino:lending"), "every source that answered is recorded");
  ok([...r!.answered].every((a) => r!.complete.has(a)), "and, everything in it being readable, as complete");
  eq(r!.problems.length, 0, "no problems");
}

section("[solana] reading a wallet: each failing source costs only its own positions");
{
  const usdcAta = await associatedTokenAddress(W1, USDC);
  const net = await stubNet({
    lamports: { [W1]: 1_000_000_000 },
    tokens: { [usdcAta]: { owner: W2, mint: USDC, amount: "5000000", decimals: 6 } }, // someone else's account
    prices: { [SOL_MINT]: 50 },
    failChunk: 2,
    borrow: [],
    down: [`${KAMINO_API}/portfolio/`],
  });
  const [r] = await readWallets([{ accountId: "a1", address: W1 }], DEFAULT_SOLANA_TOKENS, net);
  ok(r!.answered.has(`token:${SOL_MINT}`), "the first balance call's tokens are read");
  ok(!r!.answered.has("token:jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v") && !r!.positions.some((p) => p.name === "JupSOL"), "the failed call's tokens (JupSOL onward) are unknown, not 0");
  ok(!r!.answered.has(`token:${USDC}`) && !r!.positions.some((p) => p.name === "USDC"), "an account that isn't this wallet's is not taken as its balance");
  ok(!r!.answered.has("jupiter-earn") && r!.answered.has("jupiter-borrow"), "Jupiter Earn refusing (429) doesn't affect Borrow");
  ok(![...r!.answered].some((a) => a.startsWith("kamino")), "Kamino offline: nothing from it counts as answered");
  eq(r!.problems.sort().join(" | "), ["Jupiter Earn unavailable", "Kamino unavailable", "USDC, JupSOL, INF, bSOL, BONK, WIF, PYTH, JTO, RAY on Solana couldn't be read"].sort().join(" | "), "and each problem is reported");
}

section("[solana] reading a wallet: answers that don't match what was asked are not believed");
{
  const usdcAta = await associatedTokenAddress(W1, USDC);
  const pyAta = await associatedTokenAddress(W1, PYUSD, TOKEN_2022_PROGRAM);
  const base = { prices: { [SOL_MINT]: 50, [USDC]: 0, [PYUSD]: 1 }, earn: [], borrow: [], kamino: { [W1]: KAMINO_EMPTY } };
  const wrongMint = await stubNet({ ...base, lamports: { [W1]: 1_000_000_000 }, tokens: { [usdcAta]: { owner: W1, mint: PYUSD, amount: "5000000", decimals: 6 } } });
  const [m] = await readWallets([{ accountId: "a1", address: W1 }], DEFAULT_SOLANA_TOKENS, wrongMint);
  ok(!m!.answered.has(`token:${USDC}`) && !m!.positions.some((p) => p.name === "USDC"), "this wallet's account, but for another token, isn't taken as the USDC balance");
  const short = await stubNet({ ...base, lamports: { [W1]: 1_000_000_000 }, shortChunk: 1 });
  const [sh] = await readWallets([{ accountId: "a1", address: W1 }], DEFAULT_SOLANA_TOKENS, short);
  ok(!sh!.answered.has(`token:${SOL_MINT}`) && !sh!.answered.has(`token:${USDC}`) && sh!.answered.has("token:5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm"),
    "a balance answer one account short is unknown for that whole call (never shifted onto the wrong tokens); the next call still counts");
  const priced = await stubNet({ ...base, lamports: { [W1]: 0 }, tokens: { [usdcAta]: { owner: W1, mint: USDC, amount: "5000000", decimals: 6 }, [pyAta]: { owner: W1, mint: PYUSD, amount: "1000000", decimals: 6, uiAmountString: "2.5" } } });
  const [pr] = await readWallets([{ accountId: "a1", address: W1 }], DEFAULT_SOLANA_TOKENS, priced);
  eq(pr!.positions.find((p) => p.name === "USDC")?.valueUsd, null, "a price of 0 is no price: the balance stays unvalued rather than worth $0");
  eq(pr!.positions.find((p) => p.name === "PYUSD")?.valueUsd, 2.5, "the node's display amount is used when given (a scaled Token-2022 balance: 2.5, not the raw 1)");
  // USDY (Ondo US Dollar Yield): mint and classic Token program checked against the chain and Ondo's
  // address list on 2026-12-06. A wrong mint or program would read a real balance as 0, silently.
  const USDY = "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6";
  const usdyAta = await associatedTokenAddress(W1, USDY);
  const usdy = await stubNet({ ...base, prices: { ...base.prices, [USDY]: 1.15 }, lamports: { [W1]: 0 }, tokens: { [usdyAta]: { owner: W1, mint: USDY, amount: "100000000", decimals: 6 } } });
  const [uy] = await readWallets([{ accountId: "a1", address: W1 }], DEFAULT_SOLANA_TOKENS, usdy);
  near(uy!.positions.find((p) => p.name === "USDY")?.valueUsd ?? NaN, 115, 1e-9, "USDY from the built-in list reads its classic token account (100 USDY at $1.15 = $115)");
  const neg = parseJupiterEarn([{ token: { address: JL_USDC, asset: { symbol: "USDC", decimals: 6, price: "-1" } }, ownerAddress: W1, shares: "5", underlyingAssets: "5000000" }]);
  eq(neg.found[0]!.position.valueUsd, null, "a negative Earn price is no price");
  const zeroB = parseJupiterBorrow([{ id: 2, address: "B2", ownerAddress: W1, supply: "1000000000", borrow: "0", vault: { supplyToken: { decimals: 9, price: "0" }, borrowToken: { decimals: 6, price: "1" } } }]);
  eq(zeroB.found[0]!.position.valueUsd, null, "a zero collateral price is no price");
  // One unreadable stored address costs only its own wallet.
  const two = await stubNet({ ...base, lamports: { [W1]: 1_000_000_000 } });
  const [good, bad] = await readWallets([{ accountId: "a1", address: W1 }, { accountId: "a2", address: "not-an-address" }], DEFAULT_SOLANA_TOKENS, two);
  ok(good!.answered.has(`token:${SOL_MINT}`) && good!.positions.some((p) => p.name === "SOL"), "a bad address on another account doesn't stop this wallet's read");
  ok(![...bad!.answered].some((a) => a.startsWith("token:")) && bad!.problems.includes("Solana balances couldn't be read"), "the bad one reads nothing and says so");
}

section("[solana] reading wallets: Jupiter's pace holds across reads running at once, and across price batches");
{
  // 60 extra tokens held: two price calls (50 per call).
  const extra: SolanaToken[] = Array.from({ length: 60 }, (_, i) => ({ mint: base58Encode(new Uint8Array(32).fill(i + 20)), symbol: `T${i}` }));
  const tokens: Record<string, { owner: string; mint: string; amount: string; decimals: number }> = {};
  for (const t of extra) tokens[await associatedTokenAddress(W1, t.mint)] = { owner: W1, mint: t.mint, amount: "1000000", decimals: 6 };
  const net = await stubNet({ lamports: { [W1]: 0 }, tokens, prices: Object.fromEntries(extra.map((t) => [t.mint, 1])), earn: [], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const [r] = await readWallets([{ accountId: "a1", address: W1 }], extra, net);
  eq(net.log.urls.filter((u) => u.includes("/price/v3")).length, 2, "60 held tokens: two price calls");
  ok(minGap(net.log.jupiterAt) >= JUPITER_GAP_MS, `every Jupiter call, price batches included, is spaced (smallest gap ${minGap(net.log.jupiterAt)} ms)`);
  eq(r!.positions.filter((p) => p.valueUsd === 1).length, 60, "and every token is priced");
  // A full refresh and a one-holding refresh at the same moment share one pace.
  const both = await stubNet({ lamports: { [W1]: 0, [W2]: 0 }, earn: [], borrow: [], kamino: { [W1]: KAMINO_EMPTY, [W2]: KAMINO_EMPTY } });
  await Promise.all([
    readWallets([{ accountId: "a1", address: W1 }], [], both),
    readWallets([{ accountId: "a2", address: W2 }], [], both),
  ]);
  eq(both.log.jupiterAt.length, 4, "two reads: four Jupiter Lend calls");
  ok(minGap(both.log.jupiterAt) >= JUPITER_GAP_MS, `none of them at the same moment (smallest gap ${minGap(both.log.jupiterAt)} ms)`);
}

section("[solana] token list: built in, the user's additions, and tokens that already have holdings");
{
  const ABC = base58Encode(new Uint8Array(32).fill(3));
  const DEF = base58Encode(new Uint8Array(32).fill(4));
  const t = trackedSolanaTokens([{ mint: ABC, symbol: "ABC" }, { mint: USDC, symbol: "NOTUSDC" }, { mint: "not a mint", symbol: "BAD" }], [
    { onchain: { kind: "token", mint: DEF, symbol: "DEF", program: "token-2022" } },
    { onchain: { kind: "jupiter-earn", mint: JL_USDC } },
    {},
  ]);
  eq(t.length, DEFAULT_SOLANA_TOKENS.length + 2, `${DEFAULT_SOLANA_TOKENS.length} built in + 1 added + 1 from a holding; Earn links aren't tokens`);
  eq(t.find((x) => x.mint === USDC)!.symbol, "USDC", "a built-in token can't be renamed by an addition");
  eq(t.find((x) => x.symbol === "DEF")!.program, "token-2022", "a holding brings its token's program");
  ok(!t.some((x) => x.symbol === "BAD"), "a malformed mint is left out rather than read");
}

const acct = (over: Partial<Account> = {}): Account => ({ id: "a1", name: "Phantom", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "solana", address: W1 }, ...over });
// Complete unless said otherwise: a source that answered with everything readable.
const read = (over: Partial<WalletRead>): WalletRead => ({ accountId: "a1", positions: [], answered: new Set(), empty: new Set(), problems: [], ...over, complete: over.complete ?? new Set(over.answered ?? []) });
const tok = (symbol: string, mint: string) => ({ kind: "token" as const, mint, symbol });
const DATE = "2026-12-05";
const NOW = "2026-12-05T10:00:00.000Z";

section("[solana] the refresh plan: new holdings, today's values, gone positions, and what it leaves alone");
{
  const sol = tok("SOL", SOL_MINT);
  const plan = planWalletRefresh(
    [read({
      positions: [
        { link: sol, name: "SOL", valueUsd: 170.704, detail: "3 SOL at $56.90" },
        { link: tok("BONK", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"), name: "BONK", valueUsd: 0.004, detail: "300 BONK" },
        { link: tok("USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"), name: "USDT", valueUsd: 0, detail: "0 USDT" },
        { link: tok("JUP", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), name: "JUP", valueUsd: null, detail: "10 JUP" },
      ],
      answered: new Set([SOL_MINT, "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"].map((m) => `token:${m}`)),
    })],
    [acct()], [], new Map(), DATE, NOW,
  );
  eq(plan.create.length, 1, "one new holding: SOL. Dust (under a cent), zero and unpriced balances aren't created");
  const h = plan.create[0]!;
  ok(h.name === "SOL · Phantom" && h.accountId === "a1" && h.personId === "p1" && h.currency === "USD" && h.assetClass === "crypto" && linkKey(h.onchain!) === `token:${SOL_MINT}`,
    "named by token and wallet, owned like its account, in USD, linked to its token");
  const v = plan.valuations[0]!;
  ok(v.id === `auto-${h.id}-${DATE}` && v.type === "valuation" && v.amount === 170.7 && v.note === `${WALLET_VALUATION_NOTE} · 3 SOL at $56.90` && v.units === undefined && v.price === undefined,
    "its value is a valuation for today, in cents, noting what it's made of; units and price are never written");
  eq(h.id, walletHoldingId("a1", sol), "its id comes from the account and the position");
  const elsewhere = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 171, detail: "" }], answered: new Set([`token:${SOL_MINT}`]) })], [acct()], [], new Map(), DATE, "2026-12-05T11:00:00.000Z");
  eq(elsewhere.create[0]?.id, h.id, "so another device or tab finding the same position makes the same holding, not a second one");
  ok(walletHoldingId("a2", sol) !== h.id && walletHoldingId("a1", tok("USDC", USDC)) !== h.id, "a different account or token gets a different id");
  ok(DUST_USD === 0.01, "dust threshold is one cent");

  // Existing holdings: updated, protected, archived, gone.
  const mk = (id: string, link: Holding["onchain"], archived = false): Holding => ({ id, name: id, personId: "p1", accountId: "a1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: link, ...(archived ? { archived } : {}) });
  const holdings = [
    mk("hSol", sol),
    mk("hUsdc", tok("USDC", USDC)),
    mk("hEarn", { kind: "jupiter-earn", mint: JL_USDC }),
    mk("hKam", { kind: "kamino", section: "lending", key: "OB1" }),
    mk("hZero", { kind: "kamino", section: "lending", key: "OB0" }),
    mk("hOld", tok("JTO", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"), true),
    { ...mk("hManual", undefined), onchain: undefined },
  ];
  const events = new Map<string, HoldingEvent[]>([
    ["hUsdc", [{ id: `auto-hUsdc-${DATE}`, holdingId: "hUsdc", date: DATE, type: "valuation", amount: 999 }]], // edited by hand today: note dropped
    ["hZero", [{ id: "z", holdingId: "hZero", date: "2026-12-01", type: "valuation", amount: 0, note: WALLET_VALUATION_NOTE }]],
  ]);
  const p2 = planWalletRefresh(
    [read({
      positions: [
        { link: sol, name: "SOL", valueUsd: 50, detail: "1 SOL" },
        { link: tok("USDC", USDC), name: "USDC", valueUsd: 10, detail: "10 USDC" },
        { link: tok("JTO", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"), name: "JTO", valueUsd: 20, detail: "5 JTO" },
        { link: tok("jlUSDC", JL_USDC), name: "jlUSDC", valueUsd: 99, detail: "receipt" },
        { link: { kind: "jupiter-earn", mint: JL_USDC }, name: "Jupiter Earn USDC", valueUsd: 100, detail: "100 USDC", receipts: [`token:${JL_USDC}`] },
      ],
      answered: new Set([`token:${SOL_MINT}`, `token:${USDC}`, "token:jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", `token:${JL_USDC}`, "jupiter-earn", "kamino:lending"]),
    })],
    [acct()], holdings, events, DATE, NOW,
  );
  const byHolding = new Map(p2.valuations.map((e) => [e.holdingId, e]));
  eq(byHolding.get("hSol")?.amount, 50, "an existing holding gets today's value");
  ok(!byHolding.has("hUsdc") && p2.skipped.some((s) => s.name === "hUsdc" && s.reason.includes("edited manually")), "a value the user edited today is left alone, and they're told");
  ok(p2.create.length === 0 && !byHolding.has("hOld") && !p2.skipped.some((s) => s.name === "hOld"), "a holding the user stopped tracking is left alone: not re-created, not valued, no message on every refresh");
  ok(!p2.create.some((h) => h.onchain?.kind === "token" && h.onchain.mint === JL_USDC) && byHolding.get("hEarn")?.amount === 100, "a Jupiter Earn receipt token isn't counted again as a token balance");
  eq(byHolding.get("hKam")?.amount, 0, "a Kamino position no longer listed, with Kamino answering, is now worth 0");
  ok(!byHolding.has("hZero"), "…written once: a holding already at 0 gets no new 0 every day");
  ok(!byHolding.has("hManual"), "a holding the user made by hand in the wallet's account is never touched");

  // A source that didn't answer zeroes nothing.
  const p3 = planWalletRefresh([read({ answered: new Set() })], [acct()], holdings, new Map(), DATE, NOW);
  eq(p3.valuations.length, 0, "nothing answered: no values written");
  eq(p3.skipped.filter((s) => s.reason.includes("couldn't be read")).length, 5, "each of the 5 active wallet holdings is reported as not read this time");

  // Unpriced existing holding; one-holding refresh; account without a wallet.
  const p4 = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: null, detail: "2 SOL" }], answered: new Set([`token:${SOL_MINT}`, "kamino:lending"]) })], [acct()], holdings, new Map(), DATE, NOW, new Set(["hSol"]));
  ok(p4.valuations.length === 0 && p4.skipped.length === 1 && p4.skipped[0]!.reason.includes("no price"), "no price: the old value stays and the user is told; a one-holding refresh touches nothing else (hKam isn't zeroed)");
  const solAnswered = new Set([`token:${SOL_MINT}`]);
  eq(planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 5, detail: "" }], answered: solAnswered })], [acct({ wallet: undefined })], [], new Map(), DATE, NOW).create.length, 0, "an account whose wallet was removed creates nothing");
  const NEW = "New1111111111111111111111111111111111111111";
  eq(planWalletRefresh([read({ positions: [{ link: tok("NEW", NEW), name: "NEW", valueUsd: 5, detail: "" }], answered: new Set([`token:${NEW}`]) })], [acct()], holdings, new Map(), DATE, NOW, new Set(["hSol"])).create.length, 0, "a one-holding refresh never creates holdings");

  // Only a source that answered is believed: a position from one that didn't writes nothing.
  const kamMult = mk("hMult", { kind: "kamino", section: "multiply", key: "OBM" });
  const pU = planWalletRefresh([read({
    positions: [
      { link: { kind: "kamino", section: "multiply", key: "OBM" }, name: "Kamino Multiply", valueUsd: 0, detail: "" },
      { link: { kind: "kamino", section: "multiply", key: "OBX" }, name: "Kamino Multiply X", valueUsd: 500, detail: "" },
    ],
    answered: new Set(["kamino:lending"]),
  })], [acct()], [kamMult], new Map(), DATE, NOW);
  ok(pU.valuations.length === 0 && pU.create.length === 0, "a position from a section that didn't answer neither values its holding (no $0 for a $5,000 position) nor creates one");
  ok(pU.skipped.some((x) => x.name === "hMult" && x.reason.includes("couldn't be read")), "its holding is reported as not read this time");

  // Values: a negative net position is real, NaN or absurd ones are not.
  const all = new Set(["kamino:lending", "jupiter-borrow"]);
  const pV = planWalletRefresh([read({
    positions: [
      { link: { kind: "jupiter-borrow", position: "P1" }, name: "Jupiter Borrow SOL/USDC", valueUsd: -500, detail: "underwater" },
      { link: { kind: "jupiter-borrow", position: "P2" }, name: "Jupiter Borrow dust", valueUsd: -0.004, detail: "" },
      { link: { kind: "kamino", section: "lending", key: "OB1" }, name: "Kamino Lending", valueUsd: Number.NaN, detail: "NaN" },
      { link: { kind: "kamino", section: "lending", key: "OB0" }, name: "Kamino Lending 0", valueUsd: 1e307, detail: "huge" },
    ],
    answered: all,
  })], [acct()], holdings, new Map(), DATE, NOW);
  ok(pV.create.length === 1 && pV.create[0]!.onchain?.kind === "jupiter-borrow" && pV.valuations.some((e) => e.holdingId === pV.create[0]!.id && e.amount === -500),
    "a loan worth less than its debt (-$500) is a real position and gets a holding; -$0.004 is dust");
  ok(!pV.valuations.some((e) => e.holdingId === "hKam") && pV.skipped.some((x) => x.name === "hKam" && x.reason.includes("no price")), "a value that isn't a number is never written");
  ok(!pV.valuations.some((e) => e.holdingId === "hZero") && pV.skipped.some((x) => x.name === "hZero" && x.reason.includes("implausible")), "nor one too large to record");
  ok(pV.valuations.every((e) => Number.isFinite(e.amount)), "every value written is a finite number");

  // A position the user recorded as fully sold isn't zeroed again every day.
  const closed = mk("hClosed", { kind: "kamino", section: "lending", key: "OBC" });
  const pC = planWalletRefresh([read({ answered: new Set(["kamino:lending"]) })], [acct()], [closed], new Map([["hClosed", [
    { id: "b", holdingId: "hClosed", date: "2026-01-01", type: "buy", units: 1, price: 100 },
    { id: "s", holdingId: "hClosed", date: "2026-06-01", type: "sell", units: 1, price: 120 },
  ]]]), DATE, NOW);
  eq(pC.valuations.length, 0, "a closed position (buys and sells net to nothing) gets no 0 value");

  // Two holdings for one position (older data): the derived one is updated, the other reported.
  const derived = { ...mk(walletHoldingId("a1", sol), sol), name: "SOL · Phantom" };
  const pD = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 60, detail: "" }], answered: solAnswered })], [acct()], [mk("dupA", sol), derived], new Map(), DATE, NOW);
  ok(pD.valuations.length === 1 && pD.valuations[0]!.holdingId === derived.id, "only one of two holdings for the same position is valued");
  ok(pD.skipped.some((x) => x.name === "dupA" && x.reason.includes("stop tracking one")), "and the other is pointed out so it doesn't sit there counting an old value");

  // The same address on two accounts is read once, by the same account everywhere.
  eq(walletAccounts([acct(), acct({ id: "a2", name: "Copy" }), acct({ id: "a3", wallet: { chain: "solana", address: `  ${W1} ` } })], []).map((a) => a.id).join(","), "a1", "one account per address (spaces ignored)");
  eq(planWalletRefresh([read({ accountId: "a2", positions: [{ link: sol, name: "SOL", valueUsd: 5, detail: "" }], answered: solAnswered })], [acct(), acct({ id: "a2", name: "Copy" })], [], new Map(), DATE, NOW).create.length, 0,
    "a second account with the same address creates nothing (the money would count twice)");
  eq(walletAccounts([acct({ archived: true }), acct({ id: "a2" })], []).map((a) => a.id).join(","), "a2", "an archived account doesn't claim the address");
}

section("[solana] auto values: one rule for what a refresh wrote");
{
  ok(isAutoMark({ type: "valuation", note: AUTO_VALUATION_NOTE }) && isAutoMark({ type: "valuation", note: `${WALLET_VALUATION_NOTE} · 2 SOL` }), "live-price and wallet values are automatic");
  ok(!isAutoMark({ type: "valuation" }) && !isAutoMark({ type: "valuation", note: "my estimate" }) && !isAutoMark({ type: "buy", note: AUTO_VALUATION_NOTE }), "an edited value (note dropped), a user's own note, or a non-valuation is not");
}

section("[solana] store: one atomic apply that never duplicates and respects edits");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.saveAccount(acct());
  const before = store.getState().version;
  const sol = tok("SOL", SOL_MINT);
  const answered = new Set([`token:${SOL_MINT}`, `token:${USDC}`]);
  const plan = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 100, detail: "2 SOL" }, { link: tok("USDC", USDC), name: "USDC", valueUsd: 7, detail: "7 USDC" }], answered })], [acct()], [], new Map(), DATE, NOW);
  const res = await store.applyWalletRefresh(plan);
  const s = store.getState();
  ok(res.created.length === 2 && s.holdings.length === 2 && s.holdingEvents.length === 2, "both holdings and their values are written");
  eq(res.created.sort().join(","), "SOL · Phantom,USDC · Phantom", "and the names of the ones created are returned");
  eq(s.version, before + 1, "in one commit (one version)");
  eq(s.holdings.map((h) => String(editTime(h))).join(), "undefined,undefined", "no person edited them, so a rename on another device that found them too is suggested in a merge");

  // A second refresh planned BEFORE the first landed (stale state) must not duplicate.
  const stale = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 101, detail: "2 SOL" }], answered })], [acct()], [], new Map(), DATE, NOW);
  const res2 = await store.applyWalletRefresh(stale);
  const s2 = store.getState();
  const solH = s2.holdings.find((h) => h.onchain?.kind === "token" && h.onchain.mint === SOL_MINT)!;
  ok(res2.created.length === 0 && s2.holdings.length === 2 && res2.updated === 1, "the same position planned twice reuses the holding (reported as updated, not new)");
  eq(s2.holdingEvents.find((e) => e.id === `auto-${solH.id}-${DATE}`)?.amount, 101, "and its value lands on the existing holding (today's mark replaced)");

  // The user corrects today's value by hand; a later refresh leaves it.
  await store.saveHoldingEvent({ id: `auto-${solH.id}-${DATE}`, holdingId: solH.id, date: DATE, type: "valuation", amount: 90 });
  const again = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 102, detail: "2 SOL" }], answered })], [acct()], s2.holdings, new Map(), DATE, NOW);
  // Plan built from a state that doesn't know about the edit: the store re-checks inside the lock.
  await store.applyWalletRefresh({ create: [], valuations: again.valuations });
  eq(store.getState().holdingEvents.find((e) => e.id === `auto-${solH.id}-${DATE}`)?.amount, 90, "a hand-edited value isn't overwritten, even by a plan that didn't see the edit");

  // Archived, deleted, or empty.
  await store.saveHolding({ ...solH, archived: true });
  const v0 = store.getState().version;
  const res3 = await store.applyWalletRefresh(planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 103, detail: "" }], answered })], [acct()], [], new Map(), DATE, NOW));
  ok(res3.created.length === 0 && store.getState().holdings.length === 2, "a position whose holding was archived meanwhile isn't re-created");
  eq(store.getState().version, v0, "and a plan that ends up writing nothing doesn't bump the version");
  const r4 = await store.applyWalletRefresh({ create: [], valuations: [{ id: "auto-gone-x", holdingId: "gone", date: DATE, type: "valuation", amount: 1, note: WALLET_VALUATION_NOTE }] });
  ok(r4.updated === 0 && !store.getState().holdingEvents.some((e) => e.holdingId === "gone"), "a value for a deleted holding is dropped (no orphan)");
  // Archived meanwhile, with no edit of its own today: its value is dropped.
  const usdcH = store.getState().holdings.find((h) => h.onchain?.kind === "token" && h.onchain.mint === USDC)!;
  const planU = planWalletRefresh([read({ positions: [{ link: tok("USDC", USDC), name: "USDC", valueUsd: 8, detail: "" }], answered })], [acct()], store.getState().holdings, new Map(), DATE, NOW);
  const usdcBefore = store.getState().holdingEvents.find((e) => e.id === `auto-${usdcH.id}-${DATE}`)?.amount;
  await store.saveHolding({ ...usdcH, archived: true });
  const r5 = await store.applyWalletRefresh(planU);
  ok(planU.valuations.some((e) => e.holdingId === usdcH.id && e.amount === 8) && r5.updated === 0 && store.getState().holdingEvents.find((e) => e.id === `auto-${usdcH.id}-${DATE}`)?.amount === usdcBefore,
    "a value for a holding archived while the wallet was read is dropped");
}

section("[solana] store: two tabs on one database");
{
  const db = createMemoryStorage(SCHEMA);
  const setup = await createPortfolioStore(db);
  await setup.savePerson({ id: "p1", name: "A" });
  await setup.saveAccount(acct());
  await setup.saveAccount({ ...acct({ id: "a2", name: "Other", wallet: { chain: "solana", address: W2 } }) });
  const tabA = await createPortfolioStore(db);
  const tabB = await createPortfolioStore(db);
  const sol = tok("SOL", SOL_MINT);
  const answered = new Set([`token:${SOL_MINT}`]);
  const found = (v: number) => planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: v, detail: "" }], answered })], [acct()], [], new Map(), DATE, NOW);
  // Both tabs find the new position before either has seen the other's write.
  await tabA.applyWalletRefresh(found(100));
  const rB = await tabB.applyWalletRefresh(found(101));
  const stored = await (await createPortfolioStore(db)).getState().holdings;
  eq(stored.filter((h) => h.onchain?.kind === "token").length, 1, "one holding, not two");
  ok(rB.created.length === 0 && rB.updated === 1, "the second tab updates the holding the first created");
  ok(tabB.getState().holdings.some((h) => h.id === walletHoldingId("a1", sol)), "and now shows it, rather than a value for a holding it doesn't know");
  const hid = walletHoldingId("a1", sol);
  // Tab A corrects today's value by hand; tab B's memory doesn't know. Its refresh leaves the edit.
  await tabA.saveHoldingEvent({ id: `auto-${hid}-${DATE}`, holdingId: hid, date: DATE, type: "valuation", amount: 55 });
  await tabB.applyWalletRefresh(planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 123, detail: "" }], answered })], [acct()], tabB.getState().holdings, new Map(), DATE, NOW));
  eq((await createPortfolioStore(db)).getState().holdingEvents.find((e) => e.id === `auto-${hid}-${DATE}`)?.amount, 55, "an edit made in another tab is not overwritten");
  // Tab A stops tracking it; tab B writes no new value to it.
  const next = "2026-12-06";
  const planB = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 130, detail: "" }], answered })], [acct()], tabB.getState().holdings, new Map(), next, NOW);
  await tabA.saveHolding({ ...tabA.getState().holdings.find((h) => h.id === hid)!, archived: true });
  await tabB.applyWalletRefresh(planB);
  ok(!(await createPortfolioStore(db)).getState().holdingEvents.some((e) => e.id === `auto-${hid}-${next}`), "a holding another tab stopped tracking gets no value");
  // Tab A removes the second account; tab B's plan for it writes nothing.
  const usdc2 = planWalletRefresh([read({ accountId: "a2", positions: [{ link: tok("USDC", USDC), name: "USDC", valueUsd: 9, detail: "" }], answered: new Set([`token:${USDC}`]) })], [acct(), acct({ id: "a2", name: "Other", wallet: { chain: "solana", address: W2 } })], [], new Map(), DATE, NOW);
  eq(usdc2.create.length, 1, "(a plan for the second account's USDC)");
  await tabA.saveAccount({ ...acct({ id: "a2", name: "Other", wallet: { chain: "solana", address: W2 } }), archived: true });
  const r = await tabB.applyWalletRefresh(usdc2);
  ok(r.created.length === 0 && !(await createPortfolioStore(db)).getState().holdings.some((h) => h.accountId === "a2"), "an account archived in another tab gets no new holdings");
}

section("[solana] planWallets: everything, or one holding's own source only");
{
  const usdcAta = await associatedTokenAddress(W1, USDC);
  const net = await stubNet({ lamports: { [W1]: 0 }, tokens: { [usdcAta]: { owner: W1, mint: USDC, amount: "2000000", decimals: 6 } }, prices: { [USDC]: 1 }, earn: [], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const h: Holding = { id: "hU", name: "USDC · Phantom", personId: "p1", accountId: "a1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: tok("USDC", USDC) };
  const one = await planWallets({ accounts: [acct()], holdings: [h], eventsByHolding: new Map(), date: DATE, nowIso: NOW, holdingIds: ["hU"] }, net);
  eq(one?.plan.valuations[0]?.amount, 2, "the holding is re-valued");
  ok(net.log.rpc.length === 1 && net.log.rpc[0]!.length === 2, "only its own balance is read (the wallet and one token account)");
  ok(!net.log.urls.some((u) => u.includes("/lend/") || u.includes(KAMINO_API)), "no Jupiter Lend or Kamino calls for a token holding");
  eq(await planWallets({ accounts: [acct({ wallet: undefined })], holdings: [], eventsByHolding: new Map(), date: DATE, nowIso: NOW }, net), null, "no wallets: nothing read");
  eq(await planWallets({ accounts: [acct({ archived: true })], holdings: [], eventsByHolding: new Map(), date: DATE, nowIso: NOW }, net), null, "an archived wallet account isn't read");
  eq(await planWallets({ accounts: [acct()], holdings: [h], eventsByHolding: new Map(), date: DATE, nowIso: NOW, holdingIds: ["other"] }, net), null, "a one-holding refresh of a non-wallet holding reads nothing");
}

section("[solana] adding a token: its program from the chain");
{
  const answer = (v: unknown): typeof fetch => async () => ({ ok: true, status: 200, json: async () => ({ result: { value: [v] } }) }) as unknown as Response;
  eq(JSON.stringify(await lookupMint(PYUSD, answer({ owner: TOKEN_2022_PROGRAM, data: { parsed: { type: "mint", info: { decimals: 6 } } } }))), JSON.stringify({ program: "token-2022" }), "a Token-2022 mint is recorded with its program");
  eq(JSON.stringify(await lookupMint(USDC, answer({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "mint", info: { decimals: 6 } } } }))), JSON.stringify({}), "a classic mint needs no program note");
  eq(await lookupMint(W1, answer({ lamports: 5, owner: "11111111111111111111111111111111" })), null, "a wallet address isn't a token");
  eq(await lookupMint(W1, answer(null)), null, "nothing at the address isn't a token");
  eq(await lookupMint(W1, answer({ owner: "Other1111111111111111111111111111111111111", data: { parsed: { type: "mint", info: { decimals: 6 } } } })), null, "a 'mint' under an unknown program isn't trusted");
}

const hold = (id: string, link: Holding["onchain"], over: Partial<Holding> = {}): Holding => ({ id, name: id, personId: "p1", accountId: "a1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: link, ...over });
const valued = (id: string, amount: number): [string, HoldingEvent[]] => [id, [{ id: `v-${id}`, holdingId: id, date: "2026-12-01", type: "valuation", amount, note: WALLET_VALUATION_NOTE, readFrom: walletTag(acct().wallet) }]];

section("[solana] an unreadable row never sets anything to 0");
{
  const ob1 = hold("hOB1", { kind: "kamino", section: "lending", key: "OB1" });
  const events = new Map([valued("hOB1", 10000)]);
  const kaminoRead = (json: unknown): WalletRead => {
    const k = parseKamino(json);
    return { accountId: "a1", positions: k.positions, answered: new Set(k.answered), complete: new Set(k.complete), empty: new Set(), problems: [] };
  };
  // (A) still listed, but its net value can't be read.
  const pA = planWalletRefresh([kaminoRead({ sections: { lending: { indexed: true, errors: [] } }, lending: [{ obligation: "OB1", netValue: null }] })], [acct()], [ob1], events, DATE, NOW);
  ok(pA.valuations.length === 0 && pA.skipped.some((x) => x.name === "hOB1" && x.reason.includes("couldn't be read")), "a listed position whose value can't be read keeps its $10,000 (reported), never $0");
  // (B) the section answered, but without a list.
  const pB = planWalletRefresh([kaminoRead({ sections: { lending: { indexed: true, errors: [] } }, lending: null })], [acct()], [ob1], events, DATE, NOW);
  ok(pB.valuations.length === 0 && pB.skipped.some((x) => x.name === "hOB1"), "a section with no list zeroes nothing");
  // Another entry unreadable: the readable ones are valued, the missing one isn't zeroed.
  const ob2 = hold("hOB2", { kind: "kamino", section: "lending", key: "OB2" });
  const pP = planWalletRefresh([kaminoRead({ sections: { lending: { indexed: true, errors: [] } }, lending: [{ obligation: "OB2", netValue: "7" }, { netValue: "5" }] })], [acct()], [ob1, ob2], events, DATE, NOW);
  ok(pP.valuations.length === 1 && pP.valuations[0]!.holdingId === "hOB2" && pP.valuations[0]!.amount === 7, "with one row unreadable, what did read is still valued, and nothing missing is zeroed");
  // (C) and (D), end to end: a Jupiter Earn row without its asset, then with whole-number amounts.
  const hEarn = hold("hEarn", { kind: "jupiter-earn", mint: JL_USDC });
  const earnEvents = new Map([valued("hEarn", 500)]);
  const broken = await stubNet({ lamports: { [W1]: 0 }, earn: [{ token: { address: JL_USDC }, ownerAddress: W1, shares: "5", underlyingAssets: "5" }], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const c = await planWallets({ accounts: [acct()], holdings: [hEarn], eventsByHolding: earnEvents, date: DATE, nowIso: NOW }, broken);
  ok(!c!.plan.valuations.some((e) => e.holdingId === "hEarn") && c!.problems.includes("1 Jupiter Earn position couldn't be read"), "a Jupiter Earn row it can't read leaves the Earn holdings alone, and says so");
  const numbers = await stubNet({ lamports: { [W1]: 0 }, earn: [{ token: { address: JL_USDC, asset: { symbol: "USDC", decimals: 6, price: 1 } }, ownerAddress: W1, shares: 5, underlyingAssets: 480000000 }], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const d = await planWallets({ accounts: [acct()], holdings: [hEarn], eventsByHolding: earnEvents, date: DATE, nowIso: NOW }, numbers);
  eq(d!.plan.valuations.find((e) => e.holdingId === "hEarn")?.amount, 480, "amounts sent as numbers are read, not taken as 'no deposit'");
  // One malformed mint costs only itself.
  const one = await stubNet({ lamports: { [W1]: 1_000_000_000 }, prices: { [SOL_MINT]: 50 }, earn: [], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const [r] = await readWallets([{ accountId: "a1", address: W1 }], [{ mint: "bad!", symbol: "BAD" }, ...DEFAULT_SOLANA_TOKENS], one);
  ok(r!.answered.has(`token:${USDC}`) && r!.answered.has(`token:${SOL_MINT}`) && !r!.answered.has("token:bad!"), "a malformed mint costs only its own read, not every token's");
}

section("[solana] receipts: counted once, never mistaken for a real balance");
{
  const sol = tok("SOL", SOL_MINT);
  const pR = planWalletRefresh([read({
    positions: [
      { link: sol, name: "SOL", valueUsd: 50, detail: "1 SOL" },
      { link: { kind: "kamino", section: "liquidity", key: "S1" }, name: "Kamino Liquidity X", valueUsd: 10, detail: "", receipts: [`token:${SOL_MINT}`] },
    ],
    answered: new Set([`token:${SOL_MINT}`, "kamino:liquidity"]),
  })], [acct()], [hold("hSol", sol)], new Map([valued("hSol", 40)]), DATE, NOW);
  eq(pR.valuations.find((e) => e.holdingId === "hSol")?.amount, 50, "a built-in token named as a receipt by some answer is still valued as the real balance (never zeroed)");
  const RCPT = base58Encode(new Uint8Array(32).fill(11));
  const pR2 = planWalletRefresh([read({
    positions: [
      { link: tok("jlX", RCPT), name: "jlX", valueUsd: 99, detail: "" },
      { link: { kind: "jupiter-earn", mint: RCPT }, name: "Jupiter Earn X", valueUsd: 100, detail: "", receipts: [`token:${RCPT}`] },
    ],
    answered: new Set([`token:${RCPT}`, "jupiter-earn"]),
  })], [acct()], [hold("hR", tok("jlX", RCPT))], new Map([valued("hR", 99)]), DATE, NOW);
  ok(pR2.create.some((h) => h.onchain?.kind === "jupiter-earn") && pR2.valuations.find((e) => e.holdingId === "hR")?.amount === 0 &&
    pR2.notes.some((x) => x.name === "hR" && x.reason.includes("already counts")),
    "a holding for a receipt token goes to 0 once the deposit has a holding that counts it, and the user is told");
  // The deposit has no price, so no holding: the receipt's holding keeps the only count of the money.
  const pR3 = planWalletRefresh([read({
    positions: [
      { link: tok("jlX", RCPT), name: "jlX", valueUsd: 99, detail: "" },
      { link: { kind: "jupiter-earn", mint: RCPT }, name: "Jupiter Earn X", valueUsd: null, detail: "", receipts: [`token:${RCPT}`] },
    ],
    answered: new Set([`token:${RCPT}`, "jupiter-earn"]),
  })], [acct()], [hold("hR", tok("jlX", RCPT))], new Map([valued("hR", 99)]), DATE, NOW);
  ok(!pR3.valuations.some((e) => e.holdingId === "hR") && pR3.skipped.some((x) => x.name === "hR" && x.reason.includes("already counted in Jupiter Earn X")),
    "while the deposit has no holding, the receipt's holding keeps its value (not 0) and the user is told");
}

section("[solana] which account reads a wallet, and what a full refresh points out");
{
  const sol = tok("SOL", SOL_MINT);
  const later = acct({ id: "zY", name: "Later" });
  const earlier = acct({ id: "bX", name: "Earlier" });
  eq(walletAccounts([later, earlier], []).map((a) => a.id).join(), "bX", "no wallet holdings yet: the smallest id reads");
  eq(walletAccounts([earlier, later], []).map((a) => a.id).join(), "bX", "whatever order the accounts are in (in memory, or after a reload)");
  const hz = hold("hz", sol, { accountId: "zY" });
  eq(walletAccounts([earlier, later], [hz]).map((a) => a.id).join(), "zY", "an account that already has wallet holdings keeps reading, so a second set is never made");
  const r = walletReaders([later, earlier], [hz]);
  ok(r.shadowed.length === 1 && r.shadowed[0]!.account.id === "bX" && r.shadowed[0]!.reader.id === "zY", "the other account is set aside");
  const pS = planWalletRefresh([], [later, earlier], [hz], new Map(), DATE, NOW);
  ok(pS.notes.some((n) => n.name === "Earlier" && n.reason.includes("same wallet address as Later")), "and a full refresh says so");
  eq(planWalletRefresh([], [later, earlier], [hz], new Map(), DATE, NOW, new Set(["hz"])).notes.length, 0, "a one-holding refresh doesn't repeat it");
  // Both have wallet holdings (two devices each linked it): one note for the set-aside account, with the real reason.
  const hb = hold("hb", sol, { accountId: "bX" });
  const both = planWalletRefresh([], [later, earlier], [hz, hb], new Map([valued("hz", 10), valued("hb", 10)]), DATE, NOW).notes;
  const events = new Map([valued("hz", 10), valued("hb", 10)]);
  const twice = unreadHoldings([later, earlier], [hz, hb], events);
  ok(both.length === 0 && twice.length === 1 && twice[0]!.holding.id === "hz" && twice[0]!.why === "other-account" && twice[0]!.reader!.name === "Earlier" && twice[0]!.twins.map((t) => t.holding.id).join() === "hb", "two accounts that both have wallet holdings: the smallest id reads, and the other's holdings are asked about on the screens instead of noted by a refresh (BUG-21)");
  // Wallet holdings whose account isn't read any more still count: said by the screens, with why.
  const old = hold("hOld", sol, { accountId: "o1" });
  const stale = (account: Account, value = 500) => {
    eq(planWalletRefresh([], [account], [old], new Map([valued("hOld", value)]), DATE, NOW).notes.length, 0, "a refresh doesn't say it too");
    return unreadHoldings([account], [old], new Map([valued("hOld", value)])).map((u) => `${u.account!.name}|${u.why}|${u.value}`).join();
  };
  eq(stale(acct({ id: "o1", name: "Old wallet", archived: true })), "Old wallet|archived|500", "an archived account's wallet holding, still counting, is pointed out");
  eq(stale(acct({ id: "o1", name: "Old wallet", wallet: undefined })), "Old wallet|no-address|500", "so is one whose account lost its address");
  eq(stale(acct({ id: "o1", wallet: undefined }), 0), "", "one already at 0 counts nothing and isn't mentioned");
  // A wallet value the holding can't show because its own records net to nothing.
  const hC = hold("hC", sol);
  const pCl = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 569, detail: "10 SOL" }], answered: new Set([`token:${SOL_MINT}`]) })], [acct()], [hC], new Map([["hC", [
    { id: "b", holdingId: "hC", date: "2026-01-01", type: "buy", units: 1, price: 100 },
    { id: "s", holdingId: "hC", date: "2026-06-01", type: "sell", units: 1, price: 120 },
  ]]]), DATE, NOW);
  ok(pCl.valuations.some((e) => e.holdingId === "hC" && e.amount === 569) && pCl.notes.some((n) => n.name === "hC" && n.reason.includes("$569.00") && n.reason.includes("shows as sold")),
    "a value written to a holding whose buys and sells net to nothing is pointed out (it would show as sold)");
  // Crypto entered by hand in the same account, when wallet holdings appear.
  const manual = hold("hand", undefined, { name: "My SOL" });
  const found = read({ positions: [{ link: sol, name: "SOL", valueUsd: 50, detail: "" }], answered: new Set([`token:${SOL_MINT}`]) });
  const pM = planWalletRefresh([found], [acct()], [manual], new Map(), DATE, NOW);
  ok(pM.create.length === 1 && pM.notes.some((n) => n.name === "Phantom" && n.reason.includes("My SOL")), "new wallet holdings next to crypto entered by hand: pointed out once");
  eq(planWalletRefresh([found], [acct()], [manual, hold(walletHoldingId("a1", sol), sol)], new Map(), DATE, NOW).notes.length, 0, "not on later refreshes that create nothing");
  // Absurd values.
  ok(MAX_PLAUSIBLE_USD === 1e12, "values from $1 trillion up are garbled answers");
  const pX = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 2e12, detail: "huge" }], answered: new Set([`token:${SOL_MINT}`]) })], [acct()], [hold("hX", sol)], new Map(), DATE, NOW);
  ok(pX.valuations.length === 0 && pX.skipped.some((x) => x.reason.includes("implausible")), "and are never written");
}

section("[solana] store: values only where usable, counts that add up, a token list two tabs share");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.saveAccount(acct());
  const sol = tok("SOL", SOL_MINT);
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const answered = new Set([`token:${SOL_MINT}`, `token:${USDC}`, `token:${JUP}`]);
  const first = await store.applyWalletRefresh(planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 10, detail: "" }, { link: tok("USDC", USDC), name: "USDC", valueUsd: 5, detail: "" }], answered })], [acct()], [], new Map(), DATE, NOW));
  ok(first.created.length === 2 && first.updated === 0, "new holdings aren't counted again as updated");
  const second = await store.applyWalletRefresh(planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 11, detail: "" }, { link: tok("JUP", JUP), name: "JUP", valueUsd: 3, detail: "" }], answered: new Set([`token:${SOL_MINT}`, `token:${JUP}`]) })], [acct()], store.getState().holdings, new Map(), DATE, NOW));
  ok(second.created.length === 1 && second.updated === 1, "one new, one updated: each counted once");
  const solId = walletHoldingId("a1", sol);
  const planned = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 77, detail: "" }], answered })], [acct()], store.getState().holdings, new Map(), DATE, NOW);
  await store.saveAccount({ ...acct(), archived: true });
  const third = await store.applyWalletRefresh(planned);
  ok(third.updated === 0 && store.getState().holdingEvents.find((e) => e.id === `auto-${solId}-${DATE}`)?.amount === 11, "a value for a holding whose account was archived meanwhile is dropped");

  const db = createMemoryStorage(SCHEMA);
  const tabA = await createPortfolioStore(db);
  const tabB = await createPortfolioStore(db);
  await tabA.saveSettings((st) => ({ solanaTokens: [...(st.solanaTokens ?? []), { mint: "A", symbol: "A" }] }));
  await tabB.saveSettings((st) => ({ solanaTokens: [...(st.solanaTokens ?? []), { mint: "B", symbol: "B" }] }));
  eq((await createPortfolioStore(db)).getState().settings.solanaTokens?.map((t) => t.mint).join(), "A,B", "a token added in one tab survives an add in another (worked out from what's stored)");
}

section("[solana] one-holding refresh, Jupiter's pace, and token lookups at their edges");
{
  const hK = hold("hK", { kind: "kamino", section: "lending", key: "OB1" });
  const net = await stubNet({ lamports: { [W1]: 0 }, earn: [], borrow: [], kamino: { [W1]: { sections: { lending: { indexed: true, errors: [] } }, lending: [{ obligation: "OB1", netValue: "10" }, { obligation: "OB2", netValue: "20" }] } } });
  const one = await planWallets({ accounts: [acct()], holdings: [hK], eventsByHolding: new Map(), date: DATE, nowIso: NOW, holdingIds: ["hK"] }, net);
  ok(one!.plan.create.length === 0 && one!.plan.valuations.length === 1 && one!.plan.valuations[0]!.amount === 10, "a one-holding refresh values that holding and creates nothing, even when it finds another position");

  let clock = 1_000;
  const waits: number[] = [];
  const back = createPacer(JUPITER_GAP_MS, () => clock);
  back.last = 1e12;
  await nextSlot(back, async (ms) => {
    waits.push(ms);
    clock += ms;
  });
  ok(waits.length === 1 && waits[0]! <= JUPITER_GAP_MS, `a clock set back waits one gap at most, never stalls (waited ${waits[0]} ms)`);
  const jam = createPacer(JUPITER_GAP_MS, () => clock);
  jam.last = clock;
  let rejected = false;
  await nextSlot(jam, async () => {
    throw new Error("timer failed");
  }).catch(() => {
    rejected = true;
  });
  let ran = false;
  try {
    await nextSlot(jam, async (ms) => {
      clock += ms;
    });
    ran = true;
  } catch {
    ran = false;
  }
  ok(rejected && ran, "a slot that fails doesn't jam the ones after it");

  const answer = (v: unknown): typeof fetch => async () => ({ ok: true, status: 200, json: async () => ({ result: { value: [v] } }) }) as unknown as Response;
  eq(await lookupMint(W1, answer({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "mint", info: {} } } })), null, "a 'mint' without decimals isn't trusted");
}

section("[solana] a Jupiter share added by hand waits while Jupiter can't be read; tokens need a name");
{
  const SHARE = base58Encode(new Uint8Array(32).fill(21));
  const share = tok("jlUSDC", SHARE);
  const earnH = hold("hEarn", { kind: "jupiter-earn", mint: SHARE });
  const pos = { link: share, name: "jlUSDC", valueUsd: 100, detail: "100 jlUSDC" };
  // Jupiter didn't answer: its Earn holding still counts the deposit, so the share isn't added.
  const waiting = planWalletRefresh([read({ positions: [pos], answered: new Set([`token:${SHARE}`]) })], [acct()], [earnH], new Map([valued("hEarn", 100)]), DATE, NOW);
  ok(waiting.create.length === 0 && waiting.skipped.some((x) => x.name === "jlUSDC · Phantom" && x.reason.includes("not added yet: hEarn couldn't be read")),
    "Jupiter unreadable: a token that may be its share isn't added, and the reason names the Earn holding");
  // Jupiter answered completely and lists the deposit as withdrawn: a plain token, added.
  const fine = planWalletRefresh([read({ positions: [pos], answered: new Set([`token:${SHARE}`, "jupiter-earn"]), empty: new Set([`jupiter-earn:${SHARE}`]) })], [acct()], [earnH], new Map([valued("hEarn", 100)]), DATE, NOW);
  ok(fine.create.some((h) => h.name === "jlUSDC · Phantom"), "Jupiter read in full: the token is added");
  // Built-in tokens are never held back.
  const usdc = DEFAULT_SOLANA_TOKENS.find((t) => t.symbol === "USDC")!;
  const builtIn = planWalletRefresh([read({ positions: [{ link: tok("USDC", usdc.mint), name: "USDC", valueUsd: 5, detail: "5 USDC" }], answered: new Set([`token:${usdc.mint}`]) })], [acct()], [earnH], new Map([valued("hEarn", 100)]), DATE, NOW);
  ok(builtIn.create.some((h) => h.name === "USDC · Phantom"), "a built-in token is added even while Jupiter can't be read");
  // A token with no name (a hand-edited backup) isn't read: its holding would be called "undefined".
  const NONAME = base58Encode(new Uint8Array(32).fill(23));
  const list = trackedSolanaTokens([{ mint: NONAME, symbol: "" }, { mint: NONAME, symbol: undefined as unknown as string }], []);
  ok(!list.some((t) => t.mint === NONAME), "a token with no name is left out");
  ok(!trackedSolanaTokens([{ mint: NONAME, symbol: "X", program: "spl-9" as unknown as "token-2022" }], []).some((t) => t.mint === NONAME), "and so is one with an unknown token program");
  // Two wallets: the first's new Earn holding never stands in for the second's (unpriced) one.
  const other = acct({ id: "a2", name: "Backpack", wallet: { chain: "solana", address: W2 } });
  const earn = { kind: "jupiter-earn" as const, mint: SHARE };
  const shareH = hold("hShare2", share, { accountId: "a2" });
  const twoWallets = planWalletRefresh(
    [
      read({ positions: [{ link: earn, name: "Jupiter Earn USDC", valueUsd: 100, detail: "", receipts: [`token:${SHARE}`] }], answered: new Set(["jupiter-earn"]) }),
      read({ accountId: "a2", positions: [pos, { link: earn, name: "Jupiter Earn USDC", valueUsd: null, detail: "", receipts: [`token:${SHARE}`] }], answered: new Set([`token:${SHARE}`, "jupiter-earn"]) }),
    ],
    [acct(), other], [shareH], new Map([valued("hShare2", 99)]), DATE, NOW,
  );
  ok(twoWallets.create.some((h) => h.accountId === "a1" && h.onchain?.kind === "jupiter-earn") && !twoWallets.valuations.some((v) => v.holdingId === "hShare2"),
    "another wallet's Earn holding doesn't zero this wallet's share: it keeps its value while its own Earn has no holding");
}

section("[solana] a share token isn't valued while a position that may count it can't be read");
{
  const RCPT = base58Encode(new Uint8Array(32).fill(11));
  const share = tok("jlX", RCPT);
  const earnH = hold("hE", { kind: "jupiter-earn", mint: RCPT });
  const kamH = hold("hK", { kind: "kamino", section: "lending", key: "OB1" });
  const shareH = hold("hR", share);
  const withdrawn = new Set([`jupiter-earn:${RCPT}`]);
  const tokenOnly = (extra: string[] = [], complete?: string[], empty = new Set<string>()) =>
    read({ empty, positions: [{ link: share, name: "jlX", valueUsd: 99, detail: "" }], answered: new Set([`token:${RCPT}`, ...extra]), complete: complete ? new Set(complete) : undefined });
  const p1 = planWalletRefresh([tokenOnly()], [acct()], [earnH, shareH], new Map([valued("hE", 100), valued("hR", 0)]), DATE, NOW);
  ok(!p1.valuations.some((e) => e.holdingId === "hR") && p1.skipped.some((x) => x.name === "hR" && x.reason.includes("hE couldn't be read")),
    "Jupiter Earn unread: the share token's holding isn't valued next to the Earn holding, and the user is told");
  const p2 = planWalletRefresh([tokenOnly(["kamino:lending"], [`token:${RCPT}`])], [acct()], [kamH, shareH], new Map([valued("hK", 100), valued("hR", 0)]), DATE, NOW);
  ok(!p2.valuations.some((e) => e.holdingId === "hR") && p2.skipped.some((x) => x.name === "hR" && x.reason.includes("hK couldn't be read")),
    "a Kamino section that answered with an unreadable row holds it back the same way");
  const p3 = planWalletRefresh([tokenOnly(["jupiter-earn"], undefined, withdrawn)], [acct()], [earnH, shareH], new Map([valued("hE", 100), valued("hR", 0)]), DATE, NOW);
  eq(p3.valuations.find((e) => e.holdingId === "hR")?.amount, 99, "Earn read in full, the deposit withdrawn: the token is a plain balance and is valued");
  const p3b = planWalletRefresh([tokenOnly(["jupiter-earn"])], [acct()], [earnH, shareH], new Map([valued("hE", 100), valued("hR", 0)]), DATE, NOW);
  ok(p3b.valuations.length === 0 && p3b.skipped.some((x) => x.name === "hR" && x.reason.includes("hE wasn't found in the wallet and still counts")) && p3b.skipped.some((x) => x.id === "hE" && x.unlisted),
    "Earn doesn't list it at all: Earn's $100 stays until the owner answers, and the token isn't added to it (BUG-34)");
  const p4 = planWalletRefresh([tokenOnly()], [acct()], [{ ...earnH, archived: true }, shareH], new Map([valued("hE", 100), valued("hR", 0)]), DATE, NOW);
  eq(p4.valuations.find((e) => e.holdingId === "hR")?.amount, 99, "an Earn holding the user stopped tracking holds nothing back");
  const sol = tok("SOL", SOL_MINT);
  const p5 = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 50, detail: "" }], answered: new Set([`token:${SOL_MINT}`]) })], [acct()], [earnH, hold("hSol", sol)], new Map([valued("hE", 100), valued("hSol", 40)]), DATE, NOW);
  eq(p5.valuations.find((e) => e.holdingId === "hSol")?.amount, 50, "a built-in token is valued whatever else couldn't be read");
  // Refreshing only the share token's holding reads Jupiter Earn too (not Borrow or Kamino).
  const net = await stubNet({ lamports: { [W1]: 0 }, earn: [{ token: { address: RCPT }, ownerAddress: W1, shares: "0" }], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const one = await planWallets({ accounts: [acct()], holdings: [earnH, shareH], eventsByHolding: new Map([valued("hE", 100), valued("hR", 0)]), date: DATE, nowIso: NOW, holdingIds: ["hR"] }, net);
  ok(net.log.urls.filter((u) => u.includes("/lend/v1/earn/")).length === 1 && !net.log.urls.some((u) => u.includes("/borrow/") || u.includes(KAMINO_API)),
    "refreshing the share token's holding also reads Jupiter Earn, and nothing else besides its balance");
  ok(one!.plan.valuations.length === 1 && one!.plan.valuations[0]!.holdingId === "hE" && one!.plan.valuations[0]!.amount === 0 && !one!.plan.skipped.some((x) => x.name === "hR"),
    "Earn lists the deposit with no shares left, so the Earn holding is settled at 0 in the same refresh; the token (0, already shown) needs nothing");
  // Tokens of holdings the user stopped tracking aren't read; a malformed token is never read.
  const DEF = base58Encode(new Uint8Array(32).fill(4));
  ok(!trackedSolanaTokens([], [{ onchain: tok("DEF", DEF), archived: true }]).some((t) => t.mint === DEF) && trackedSolanaTokens([], [{ onchain: tok("DEF", DEF) }]).some((t) => t.mint === DEF),
    "a token that only a stopped holding has isn't checked; one a tracked holding has is");
  const bad = await stubNet({ lamports: { [W1]: 1_000_000_000 }, prices: { [SOL_MINT]: 50 }, earn: [], borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
  const [r] = await readWallets([{ accountId: "a1", address: W1 }], [{ mint: SOL_MINT, symbol: "SOL" }, { mint: "not a mint", symbol: "BAD" }, { mint: DEF, symbol: "" }], { ...bad, parts: new Set(["tokens"]) });
  ok(r!.positions.length === 1 && r!.positions[0]!.name === "SOL" && r!.problems.length === 0, "a token with a malformed mint or no name is left out before anything is read");
}

section("[solana] which positions can hold a token back, and refreshing one token settles them too");
{
  const RCPT = base58Encode(new Uint8Array(32).fill(11));
  const OTHER = base58Encode(new Uint8Array(32).fill(12));
  const share = tok("jlX", RCPT);
  const shareH = hold("hR", share);
  const withdrawn = new Set([`jupiter-earn:${RCPT}`]);
  const tokenRead = (answered: string[], complete: string[], accountId = "a1") =>
    read({ accountId, empty: complete.includes("jupiter-earn") ? withdrawn : new Set(), positions: [{ link: share, name: "jlX", valueUsd: 99, detail: "" }], answered: new Set([`token:${RCPT}`, ...answered]), complete: new Set([`token:${RCPT}`, ...complete]) });
  // A Jupiter Earn position counts only its own share token.
  const otherEarn = hold("hO", { kind: "jupiter-earn", mint: OTHER });
  const q1 = planWalletRefresh([tokenRead([], [])], [acct()], [otherEarn, shareH], new Map([valued("hO", 100), valued("hR", 0)]), DATE, NOW);
  eq(q1.valuations.find((e) => e.holdingId === "hR")?.amount, 99, "Earn unread, but its position is for another token: this token is valued");
  // A position in another account never holds this account's token back.
  const earnElsewhere = hold("hE2", { kind: "jupiter-earn", mint: RCPT }, { accountId: "a2" });
  const a2 = acct({ id: "a2", name: "Other", wallet: { chain: "solana", address: W2 } });
  const q2 = planWalletRefresh([tokenRead([], [])], [acct(), a2], [earnElsewhere, shareH], new Map([valued("hE2", 100), valued("hR", 0)]), DATE, NOW);
  eq(q2.valuations.find((e) => e.holdingId === "hR")?.amount, 99, "an unread Earn holding in another account doesn't hold this account's token back");
  // Two positions could count it; one read in full without it, the other unread: still held back.
  const earnH = hold("hE", { kind: "jupiter-earn", mint: RCPT });
  const kamH = hold("hK", { kind: "kamino", section: "lending", key: "OB1" });
  const q3 = planWalletRefresh([tokenRead(["jupiter-earn", "kamino:lending"], ["jupiter-earn"])], [acct()], [earnH, kamH, shareH], new Map([valued("hE", 100), valued("hK", 50), valued("hR", 0)]), DATE, NOW);
  ok(!q3.valuations.some((e) => e.holdingId === "hR") && q3.skipped.some((x) => x.name === "hR" && x.reason.includes("hK couldn't be read")),
    "Earn read in full but Kamino not: the token still waits (any one unread position is enough)");
  // Refreshing only the token settles the positions that could count it in the same go.
  const q4 = planWalletRefresh([tokenRead(["jupiter-earn"], ["jupiter-earn"])], [acct()], [earnH, shareH], new Map([valued("hE", 99), valued("hR", 0)]), DATE, NOW, new Set(["hR"]));
  const q4v = new Map(q4.valuations.map((e) => [e.holdingId, e.amount]));
  ok(q4v.get("hE") === 0 && q4v.get("hR") === 99 && q4.valuations.length === 2,
    "Earn answered in full, the deposit withdrawn: refreshing the token alone also sets the Earn holding to 0, so the $99 counts once, not twice");
  const q5 = planWalletRefresh([read({ positions: [{ link: share, name: "jlX", valueUsd: 99, detail: "" }, { link: { kind: "jupiter-earn", mint: RCPT }, name: "Jupiter Earn X", valueUsd: 99, detail: "", receipts: [`token:${RCPT}`] }], answered: new Set([`token:${RCPT}`, "jupiter-earn"]) })],
    [acct()], [earnH, shareH], new Map([valued("hE", 90), valued("hR", 99)]), DATE, NOW, new Set(["hR"]));
  const q5v = new Map(q5.valuations.map((e) => [e.holdingId, e.amount]));
  ok(q5v.get("hE") === 99 && q5v.get("hR") === 0, "and when Earn still counts it: Earn is re-valued and the token set to 0");
  // Tracked again after a while untracked: the Earn holding comes back with its old value while its
  // share token was valued on its own meanwhile. Refreshing just the Earn holding settles both.
  const back = planWalletRefresh([read({ positions: [{ link: share, name: "jlX", valueUsd: 100, detail: "" }, { link: { kind: "jupiter-earn", mint: RCPT }, name: "Jupiter Earn X", valueUsd: 100, detail: "", receipts: [`token:${RCPT}`] }], answered: new Set([`token:${RCPT}`, "jupiter-earn"]) })],
    [acct()], [earnH, shareH], new Map([valued("hE", 100), valued("hR", 100)]), DATE, NOW, new Set(["hE"]));
  const backV = new Map(back.valuations.map((e) => [e.holdingId, e.amount]));
  ok(!backV.has("hE") && back.unchanged.includes("hE") && backV.get("hR") === 0,
    "refreshing only the Earn holding also sets its share token's holding to 0: $100 counted once, not twice (the Earn holding already shows $100, so nothing is written for it)");
  // And through a chain of links: refreshing token A brings in Kamino, which brings in token B.
  const B = base58Encode(new Uint8Array(32).fill(13));
  const shareB = tok("kB", B);
  const chain = planWalletRefresh([read({
    positions: [
      { link: share, name: "jlX", valueUsd: 5, detail: "" },
      { link: shareB, name: "kB", valueUsd: 40, detail: "" },
      { link: { kind: "kamino", section: "liquidity", key: "S1" }, name: "Kamino Liquidity B", valueUsd: 40, detail: "", receipts: [`token:${B}`] },
    ],
    answered: new Set([`token:${RCPT}`, `token:${B}`, "kamino:liquidity"]),
  })], [acct()], [shareH, hold("hB", shareB), hold("hKL", { kind: "kamino", section: "liquidity", key: "S1" })], new Map([valued("hR", 5), valued("hB", 40), valued("hKL", 0)]), DATE, NOW, new Set(["hR"]));
  const chainV = new Map(chain.valuations.map((e) => [e.holdingId, e.amount]));
  ok(!chainV.has("hR") && chain.unchanged.includes("hR") && chainV.get("hKL") === 40 && chainV.get("hB") === 0 && chain.valuations.length === 2,
    "refreshing token A also settles Kamino (which could count A) and token B (which Kamino does count): $40 counted once");
  // A receipt whose day the user valued by hand isn't set to 0, and isn't said to be.
  const handDay: [string, HoldingEvent[]] = ["hR", [{ id: "hand", holdingId: "hR", date: DATE, type: "valuation", amount: 99 }]];
  const kept = planWalletRefresh([read({ positions: [{ link: share, name: "jlX", valueUsd: 99, detail: "" }, { link: { kind: "jupiter-earn", mint: RCPT }, name: "Jupiter Earn X", valueUsd: 99, detail: "", receipts: [`token:${RCPT}`] }], answered: new Set([`token:${RCPT}`, "jupiter-earn"]) })],
    [acct()], [earnH, shareH], new Map([valued("hE", 99), handDay]), DATE, NOW);
  ok(!kept.valuations.some((e) => e.holdingId === "hR") && !kept.notes.some((x) => x.name === "hR") && kept.skipped.some((x) => x.name === "hR" && x.reason.includes("entered by hand")),
    "a receipt the user valued by hand today keeps that value: no 0, no 'set to 0' note, and the skip says why");
  // Jupiter's pace is shared by every read in the tab, not per read.
  const waits: number[] = [];
  const sharedNet = await stubNet({ lamports: { [W1]: 0 }, earn: [], borrow: [] });
  const opts = { fetchImpl: sharedNet.fetchImpl, wait: async (ms: number) => void waits.push(ms), parts: new Set(["jupiter-earn" as const]) };
  await Promise.all([readWallets([{ accountId: "a1", address: W1 }], [], opts), readWallets([{ accountId: "a1", address: W1 }], [], opts)]);
  ok(waits.some((ms) => ms > JUPITER_GAP_MS - 200), `two reads at once share Jupiter's spacing: the second Jupiter call waits about ${JUPITER_GAP_MS} ms (waited ${waits.join(", ") || "nothing"})`);
}

section("[solana] Track again and Stop tracking settle the linked holdings at once, even mid-refresh");
{
  // The detail view's button (toggleTracking) and the screens' wallet refresh (refreshWallets), on
  // a real store. Earn holds $100 of USDC; the wallet holds the matching $100 of share tokens.
  const RCPT = base58Encode(new Uint8Array(32).fill(14));
  const shareAta = await associatedTokenAddress(W1, RCPT);
  const earnRow = [{ token: { address: RCPT, asset: { symbol: "USDC", decimals: 6, price: "1" } }, ownerAddress: W1, shares: "100000000", underlyingAssets: "100000000" }];
  // The network: answers at once, or holds every request until `held` resolves.
  const network = async (held?: Promise<void>) => {
    const n = await stubNet({ lamports: { [W1]: 0 }, tokens: { [shareAta]: { owner: W1, mint: RCPT, amount: "100000000", decimals: 6 } }, prices: { [RCPT]: 1 }, earn: earnRow, borrow: [], kamino: { [W1]: KAMINO_EMPTY } });
    const fetchImpl: typeof fetch = async (input, init) => {
      if (held) await held;
      return n.fetchImpl(input, init);
    };
    return { ...n, fetchImpl };
  };
  const gate = () => {
    let release = (): void => {};
    const held = new Promise<void>((r) => (release = r));
    return { held, release };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0)); // let a started refresh reach the network
  const setup = async (earnArchived: boolean, earn: number, share: number) => {
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.savePerson({ id: "p1", name: "A" });
    await store.saveAccount(acct());
    await store.saveHolding(hold("hE", { kind: "jupiter-earn", mint: RCPT }, earnArchived ? { archived: true } : {}));
    await store.saveHolding(hold("hR", tok("jlY", RCPT)));
    await store.addValuations([{ id: "e0", holdingId: "hE", date: "2026-12-01", type: "valuation", amount: earn, note: WALLET_VALUATION_NOTE }]);
    await store.addValuations([{ id: "r0", holdingId: "hR", date: "2026-12-01", type: "valuation", amount: share, note: WALLET_VALUATION_NOTE }]);
    return store;
  };
  type Store = Awaited<ReturnType<typeof setup>>;
  const opts = (net: Awaited<ReturnType<typeof network>>) => ({ net, date: DATE, nowIso: NOW });
  const earnOf = (store: Store) => store.getState().holdings.find((h) => h.id === "hE")!;
  // What the totals count: every tracked holding's current value.
  const counted = (store: Store) => {
    const s = store.getState();
    return s.holdings.filter((h) => !h.archived).reduce((sum, h) => sum + (currentHoldingValue(s.holdingEvents.filter((e) => e.holdingId === h.id)) ?? 0), 0);
  };

  // Plain toggles, nothing else running.
  {
    const store = await setup(false, 100, 0);
    const asked: string[] = [];
    const net = await network();
    const refresh = async (ids: string[]) => {
      asked.push([...ids].sort().join());
      await refreshWallets(store, ids, opts(net));
    };
    await toggleTracking(store, earnOf(store), refresh);
    ok(earnOf(store).archived === true, "(Stop tracking saved)");
    eq(asked[0], "hE,hR", "Stop tracking refreshes Earn and its share token's holding, picked before the change");
    eq(counted(store), 100, "after Stop tracking the share token's holding carries the $100 at once: still counted, once");
    ok(!net.log.urls.some((u) => u.includes("/lend/")), "(Earn isn't read for a holding the user stopped)");
    await toggleTracking(store, earnOf(store), refresh);
    ok(earnOf(store).archived === undefined, "(Track again saved)");
    eq(asked[1], "hE", "Track again refreshes the Earn holding (that refresh brings its share token in)");
    eq(counted(store), 100, "after Track again Earn carries the $100 and its share token 0: counted once, not twice");
  }

  // Track again while a full refresh is still reading: the full refresh planned with Earn stopped,
  // so it values the share token; the toggle's refresh must land after it, not before.
  {
    const store = await setup(true, 90, 100);
    const g = gate();
    const full = refreshWallets(store, undefined, opts(await network(g.held)));
    await settle();
    const free = await network();
    const quiet: Promise<unknown>[] = [];
    await toggleTracking(store, earnOf(store), (ids) => void quiet.push(refreshWallets(store, ids, opts(free))));
    ok(!free.log.urls.length, "the toggle's refresh waits while the full refresh is still running");
    g.release();
    await full;
    await Promise.all(quiet);
    eq(counted(store), 100, "Track again during a full refresh: $100 counted once after both land, not twice");
  }

  // Two quick toggles, the first one's refresh still reading when the second is pressed.
  for (const [label, earnArchived, earn, share] of [["Stop, then Track again", false, 100, 0], ["Track again, then Stop", true, 90, 100]] as const) {
    const store = await setup(earnArchived, earn, share);
    const g = gate();
    const held = await network(g.held);
    const free = await network();
    const runs: Promise<unknown>[] = [];
    await toggleTracking(store, earnOf(store), (ids) => void runs.push(refreshWallets(store, ids, opts(held))));
    await settle();
    await toggleTracking(store, earnOf(store), (ids) => void runs.push(refreshWallets(store, ids, opts(free))));
    g.release();
    await Promise.all(runs);
    eq(counted(store), 100, `${label} quickly, the first refresh slow: $100 counted once after both land`);
  }

  // A failed read is reported, and doesn't hold up the next refresh.
  {
    const store = await setup(false, 100, 0);
    const broken = { ...(await network()), fetchImpl: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch };
    const r = await refreshWallets(store, undefined, opts(broken));
    ok(r.wallets !== null && "plan" in r.wallets && r.wallets.problems.length > 0 && r.done.updated === 0, "a refresh whose reads all fail writes nothing and says what couldn't be read");
    const next = await refreshWallets(store, undefined, opts(await network()));
    ok(next.wallets !== null && "plan" in next.wallets && next.wallets.problems.length === 0, "the next refresh runs as usual");
    // A refresh that breaks part-way (bad state here) is reported as failed rather than thrown, so
    // the screen still shows the ticker prices next to it.
    const odd = { getState: () => ({ ...store.getState(), accounts: null as unknown as Account[] }), applyWalletRefresh: (plan: Parameters<Store["applyWalletRefresh"]>[0]) => store.applyWalletRefresh(plan) };
    const broke = await refreshWallets(odd, undefined, opts(await network()));
    ok(broke.wallets !== null && "failed" in broke.wallets && broke.done.updated === 0, "a refresh that breaks part-way comes back as failed, writing nothing");
  }
}

section("[solana] one rule for a day the user valued by hand");
{
  const hid = "h1";
  const day = "2026-12-05";
  const own = (over: Partial<HoldingEvent>): HoldingEvent => ({ id: `auto-${hid}-${day}`, holdingId: hid, date: day, type: "valuation", amount: 1, note: WALLET_VALUATION_NOTE, ...over });
  eq(refreshBlockedOn([own({})], hid, day), null, "the refresh's own value for the day: free to replace");
  eq(refreshBlockedOn([own({ note: AUTO_VALUATION_NOTE })], hid, day), null, "a live-price value: free to replace");
  eq(refreshBlockedOn([own({ note: undefined })], hid, day), "edited", "the refresh's record edited by hand: blocked");
  eq(refreshBlockedOn([own({ type: "dividend", note: undefined })], hid, day), "edited", "turned into another kind of record: blocked");
  eq(refreshBlockedOn([{ id: "x", holdingId: hid, date: day, type: "valuation", amount: 5 }], hid, day), "entered", "a value entered by hand that day: blocked");
  eq(refreshBlockedOn([{ id: "x", holdingId: hid, date: "2026-12-04", type: "valuation", amount: 5 }], hid, day), null, "one entered on another day doesn't block this one");
  eq(refreshBlockedOn([{ id: "b", holdingId: hid, date: day, type: "buy", units: 1, amount: 5 }], hid, day), null, "a buy that day doesn't block the value");
}

section("[solana] store: a value entered by hand in another tab is never superseded");
{
  const db = createMemoryStorage(SCHEMA);
  const setup = await createPortfolioStore(db);
  await setup.savePerson({ id: "p1", name: "A" });
  await setup.saveAccount(acct());
  const sol = tok("SOL", SOL_MINT);
  const answered = new Set([`token:${SOL_MINT}`]);
  const hid = walletHoldingId("a1", sol);
  const found = (v: number, day: string, holdings: Holding[]) => planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: v, detail: "" }], answered })], [acct()], holdings, new Map(), day, NOW);
  await setup.applyWalletRefresh(found(100, "2026-12-04", []));
  const tabA = await createPortfolioStore(db);
  const tabB = await createPortfolioStore(db);
  // Tab B enters today's value by hand, as an event of its own.
  await tabB.saveHoldingEvent({ id: "hand-1", holdingId: hid, date: DATE, type: "valuation", amount: 42 });
  // Tab A hasn't seen it, so its plan has a value for today.
  const planA = found(500, DATE, tabA.getState().holdings);
  eq(planA.valuations.length, 1, "(tab A's plan has a value for today)");
  const r = await tabA.applyWalletRefresh(planA);
  const after = (await createPortfolioStore(db)).getState().holdingEvents;
  ok(r.updated === 0 && !after.some((e) => e.id === `auto-${hid}-${DATE}`), "the refresh writes nothing for that day: the $42 entered by hand stays the value");
  await tabA.applyWalletRefresh(found(510, "2026-12-06", tabA.getState().holdings));
  ok((await createPortfolioStore(db)).getState().holdingEvents.some((e) => e.id === `auto-${hid}-2026-12-06` && e.amount === 510), "the next day's value is written as usual");
  // Tab B turns that day's refresh value into another kind of record by hand (a dividend, say);
  // tab A's next refresh for that day must not replace the user's record.
  await tabB.saveHoldingEvent({ id: `auto-${hid}-2026-12-06`, holdingId: hid, date: "2026-12-06", type: "dividend", amount: 7 });
  await tabA.applyWalletRefresh(found(520, "2026-12-06", tabA.getState().holdings));
  const kept = (await createPortfolioStore(db)).getState().holdingEvents.find((e) => e.id === `auto-${hid}-2026-12-06`);
  ok(kept?.type === "dividend" && kept.amount === 7, "a record the user edited under the refresh's id is never overwritten, whatever its kind");
}

section("[solana] a share token whose own balance can't be read is settled by the position that counts it");
{
  // Track again while the node is down: Jupiter Earn answers and names its share token, but the
  // token's own balance can't be read. The share token used to keep its last value next to the
  // Earn holding's, counting the same money twice until the next full refresh.
  const RCPT = base58Encode(new Uint8Array(32).fill(15));
  const share = tok("jlZ", RCPT);
  const shareH = hold("hR", share);
  const earnLink = { kind: "jupiter-earn" as const, mint: RCPT };
  const earnH = hold("hE", earnLink);
  const earnPos = { link: earnLink, name: "Jupiter Earn Z", valueUsd: 100, detail: "", receipts: [`token:${RCPT}`] };
  const amounts = (p: ReturnType<typeof planWalletRefresh>) => new Map(p.valuations.map((e) => [e.holdingId, e.amount]));
  const before = () => new Map([valued("hE", 90), valued("hR", 100)]);

  const p1 = planWalletRefresh([read({ positions: [earnPos], answered: new Set(["jupiter-earn"]) })], [acct()], [earnH, shareH], before(), DATE, NOW);
  ok(amounts(p1).get("hE") === 100 && amounts(p1).get("hR") === 0, "Earn read, the token's balance not: Earn is valued and the share token set to 0, so the $100 counts once");
  ok(p1.notes.some((x) => x.name === "hR" && x.reason.includes("already counts")), "…and the user is told why it reads 0");
  ok(!p1.skipped.some((x) => x.name === "hR"), "…not that it couldn't be read");
  const p1only = planWalletRefresh([read({ positions: [earnPos], answered: new Set(["jupiter-earn"]) })], [acct()], [earnH, shareH], before(), DATE, NOW, new Set(["hE"]));
  ok(amounts(p1only).get("hE") === 100 && amounts(p1only).get("hR") === 0, "the same when only the Earn holding is refreshed (what Track again does)");

  // Everything below must leave the share token's value alone: a 0 written on a guess would
  // drop money from the totals.
  const p2 = planWalletRefresh([read({ positions: [], answered: new Set() })], [acct()], [earnH, shareH], before(), DATE, NOW);
  ok(p2.valuations.length === 0 && p2.skipped.some((x) => x.name === "hR" && x.reason.includes("couldn't be read")), "neither could be read: nothing is written, and it says so");
  const p3 = planWalletRefresh([read({ positions: [earnPos], answered: new Set() })], [acct()], [earnH, shareH], before(), DATE, NOW);
  ok(!p3.valuations.some((e) => e.holdingId === "hR") && p3.skipped.some((x) => x.name === "hR" && x.reason.includes("couldn't be read")), "a position from a service that didn't answer is not believed: the token keeps its value");
  const p4 = planWalletRefresh([read({ positions: [earnPos], answered: new Set(["jupiter-earn"]) })], [acct()], [{ ...earnH, archived: true }, shareH], before(), DATE, NOW);
  ok(!p4.valuations.some((e) => e.holdingId === "hR") && p4.skipped.some((x) => x.name === "hR" && x.reason.includes("couldn't be read")), "Earn stopped by the user counts nothing: the token keeps its value");
  const p5 = planWalletRefresh([read({ positions: [{ ...earnPos, valueUsd: null }], answered: new Set(["jupiter-earn"]) })], [acct()], [shareH], new Map([valued("hR", 100)]), DATE, NOW);
  ok(!p5.valuations.some((e) => e.holdingId === "hR") && p5.create.length === 0, "Earn has no price, so no holding of its own: the token's $100 is the only count of the money and stays");
  const sol = tok("SOL", SOL_MINT);
  const pool = { link: { kind: "kamino" as const, section: "liquidity" as const, key: "S1" }, name: "Kamino Liquidity X", valueUsd: 10, detail: "", receipts: [`token:${SOL_MINT}`] };
  const p6 = planWalletRefresh([read({ positions: [pool], answered: new Set(["kamino:liquidity"]) })], [acct()], [hold("hSol", sol), hold("hKL", pool.link)], new Map([valued("hSol", 40), valued("hKL", 10)]), DATE, NOW);
  ok(!p6.valuations.some((e) => e.holdingId === "hSol") && p6.skipped.some((x) => x.name === "hSol" && x.reason.includes("couldn't be read")), "a built-in token (SOL) some position names is a real balance: never set to 0 unread");
}

section("[solana] a share token with no current value reads 0 once its position counts it");
{
  // A buy recorded after the last value makes that value stale, so the holding shows a dash rather
  // than a figure. For a share token another holding counts, the honest figure is 0.
  const RCPT = base58Encode(new Uint8Array(32).fill(16));
  const share = tok("jlQ", RCPT);
  const shareH = hold("hR", share);
  const earnLink = { kind: "jupiter-earn" as const, mint: RCPT };
  const earnH = hold("hE", earnLink);
  const both = read({
    positions: [{ link: share, name: "jlQ", valueUsd: 100, detail: "" }, { link: earnLink, name: "Jupiter Earn Q", valueUsd: 100, detail: "", receipts: [`token:${RCPT}`] }],
    answered: new Set([`token:${RCPT}`, "jupiter-earn"]),
  });
  const plan = (shareEvents: HoldingEvent[]) => planWalletRefresh([both], [acct()], [earnH, shareH], new Map([valued("hE", 100), ["hR", shareEvents]]), DATE, NOW);
  const zero = valued("hR", 0)[1];
  const buy: HoldingEvent = { id: "b1", holdingId: "hR", date: "2026-12-03", type: "buy", units: 5, amount: 5 };
  eq(currentHoldingValue([...zero, buy]), 0, "(a buy after the last reading leaves it counting, BUG-35)");
  eq(plan([...zero, buy]).valuations.find((e) => e.holdingId === "hR")?.amount, 0, "the refresh writes 0 again, so it is read since the buy");
  ok(!plan(zero).valuations.some((e) => e.holdingId === "hR"), "one already at 0 isn't written again every refresh");
  const sell: HoldingEvent = { id: "s1", holdingId: "hR", date: "2026-12-04", type: "sell", units: 5, amount: 5 };
  ok(!plan([...zero, buy, sell]).valuations.some((e) => e.holdingId === "hR"), "nor one whose buys and sells net to nothing (it already shows as sold)");
}

section("[solana] changing what is tracked while a service is down: counted once when it can be known, and said when it can't");
{
  const RCPT = base58Encode(new Uint8Array(32).fill(17));
  const shareAta = await associatedTokenAddress(W1, RCPT);
  const earnRow = [{ token: { address: RCPT, asset: { symbol: "USDC", decimals: 6, price: "1" } }, ownerAddress: W1, shares: "100000000", underlyingAssets: "100000000" }];
  const network = (down: string[] = []) =>
    stubNet({ lamports: { [W1]: 0 }, tokens: { [shareAta]: { owner: W1, mint: RCPT, amount: "100000000", decimals: 6 } }, prices: { [RCPT]: 1 }, earn: earnRow, borrow: [], kamino: { [W1]: KAMINO_EMPTY }, down });
  const setup = async (earnArchived: boolean, earn: number, share: number) => {
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.savePerson({ id: "p1", name: "A" });
    await store.saveAccount(acct());
    await store.saveHolding(hold("hE", { kind: "jupiter-earn", mint: RCPT }, earnArchived ? { archived: true } : {}));
    await store.saveHolding(hold("hR", tok("jlY", RCPT)));
    await store.saveHolding(hold("plain", undefined, { assetClass: "equity" }));
    await store.addValuations([{ id: "e0", holdingId: "hE", date: "2026-12-01", type: "valuation", amount: earn, note: WALLET_VALUATION_NOTE }]);
    await store.addValuations([{ id: "r0", holdingId: "hR", date: "2026-12-01", type: "valuation", amount: share, note: WALLET_VALUATION_NOTE }]);
    return store;
  };
  type Store = Awaited<ReturnType<typeof setup>>;
  const holdingOf = (store: Store, id: string) => store.getState().holdings.find((h) => h.id === id)!;
  const counted = (store: Store) => {
    const s = store.getState();
    return s.holdings.filter((h) => !h.archived).reduce((sum, h) => sum + (currentHoldingValue(s.holdingEvents.filter((e) => e.holdingId === h.id)) ?? 0), 0);
  };

  // Track again with the node down: Earn (stopped at an old $90) comes back; its share token,
  // valued at $100 on its own meanwhile, can't be read.
  {
    const store = await setup(true, 90, 100);
    const net = await network([SOLANA_RPC]);
    const result = await toggleTracking(store, holdingOf(store, "hE"), (ids) => refreshWallets(store, ids, { net, date: DATE, nowIso: NOW }));
    eq(counted(store), 100, "Track again with the token service down: $100 counted once, not $200");
    const report = walletReport(result.wallets);
    ok(report.problems.length > 0 && hasWalletNews(report), `the refresh it started is handed back, and reports what couldn't be read: "${report.problems.join("; ")}"`);
  }
  // Stop tracking with the node down: Earn stops counting, and the share token (at 0) can't be
  // read to take the money over. Nothing can be known, so nothing is written, and it is SAID.
  {
    const store = await setup(false, 100, 0);
    const net = await network([SOLANA_RPC]);
    const result = await toggleTracking(store, holdingOf(store, "hE"), (ids) => refreshWallets(store, ids, { net, date: DATE, nowIso: NOW }));
    eq(counted(store), 0, "Stop tracking with the token service down: the token can't take the $100 over yet");
    ok(walletReport(result.wallets).problems.length > 0, "…and the report says a service couldn't be read, so the screen can warn that totals may be off");
    await refreshWallets(store, undefined, { net: await network(), date: DATE, nowIso: NOW });
    eq(counted(store), 100, "the next refresh that can read it counts the $100 again");
  }
  // A change that isn't saved starts no refresh, and the failure reaches the caller.
  {
    const store = await setup(false, 100, 0);
    let refreshed = false;
    const failing = { getState: () => store.getState(), answerWallet: async () => { throw new Error("database is full"); } };
    const outcome = await toggleTracking(failing, holdingOf(store, "hE"), () => void (refreshed = true)).then(() => "saved", (e: unknown) => String(e));
    ok(outcome.includes("database is full") && !refreshed, "a tracking change that fails to save is reported to the caller, and nothing is refreshed");
  }

  // Deleting a wallet holding changes what counts, just as Stop tracking does.
  {
    const store = await setup(false, 100, 0);
    const asked: string[] = [];
    const net = await network();
    await deleteHolding(store, holdingOf(store, "hE"), async (ids) => {
      asked.push([...ids].sort().join());
      await refreshWallets(store, ids, { net, date: DATE, nowIso: NOW });
    });
    ok(!store.getState().holdings.some((h) => h.id === "hE"), "(the Earn holding is deleted)");
    eq(asked.join("|"), "hR", "deleting the Earn holding refreshes its share token's holding, and not the holding that is gone");
    eq(counted(store), 100, "…which takes the $100 over at once, instead of the money vanishing until the next refresh");
  }
  {
    const store = await setup(false, 0, 100);
    const asked: string[] = [];
    await deleteHolding(store, holdingOf(store, "plain"), (ids) => void asked.push(ids.join()));
    ok(!store.getState().holdings.some((h) => h.id === "plain") && asked.length === 0, "deleting a holding that isn't a wallet holding reads nothing");
    const failing = { getState: () => store.getState(), deleteHolding: async () => { throw new Error("database is full"); } };
    const outcome = await deleteHolding(failing, holdingOf(store, "hE"), (ids) => void asked.push(ids.join())).then(() => "deleted", (e: unknown) => String(e));
    ok(outcome.includes("database is full") && asked.length === 0, "a delete that fails is reported, and nothing is refreshed for it");
  }
}

section("[wallets] what a refresh has to tell the user");
{
  ok(!hasWalletNews(NO_WALLET_NEWS), "nothing to say is nothing to show");
  ok(!hasWalletNews(walletReport(null)), "no wallets to read: nothing to say");
  const failed = walletReport({ failed: "TypeError: Failed to fetch" });
  ok(hasWalletNews(failed) && failed.problems.length === 1 && failed.problems[0]!.includes("couldn't be read"), `a refresh that couldn't run at all is one problem: "${failed.problems[0]}"`);
  eq(JSON.stringify(walletsUnread("x")), JSON.stringify(walletReport({ failed: "x" })), "…worded the same wherever it comes from");
  const line = { name: "SOL", reason: "why" };
  const empty = { create: [], valuations: [], skipped: [], notes: [] };
  const planned = (over: { problems?: string[]; notes?: typeof line[]; skipped?: typeof line[] }) =>
    walletReport({ plan: { ...empty, notes: over.notes ?? [], skipped: over.skipped ?? [] }, problems: over.problems ?? [] } as unknown as Parameters<typeof walletReport>[0]);
  ok(!hasWalletNews(planned({})), "a clean refresh has nothing to say");
  ok(hasWalletNews(planned({ problems: ["Jupiter couldn't be read"] })), "a service that couldn't be read is news");
  ok(hasWalletNews(planned({ notes: [line] })), "…so is something worth a look");
  ok(hasWalletNews(planned({ skipped: [line] })), "…and a holding whose value wasn't written");
  eq(JSON.stringify(planned({ problems: ["p"], notes: [line], skipped: [line] })), JSON.stringify({ problems: ["p"], notes: [line], skipped: [line] }), "the report carries each of the three through unchanged");
}

section("[solana] BUG-20: a value dated after the refresh's day (another device's date, or a typo)");
{
  // Refresh on 5 Dec. SOL has a wallet value of 1,000 dated 6 Dec (written by a device whose date
  // was already 6 Dec); the wallet now holds 500 of it. USDC has 5,000 typed by hand for 6 Dec, and
  // the wallet holds none.
  const sol = tok("SOL", SOL_MINT);
  const usdc = tok("USDC", USDC);
  const answered = new Set([`token:${SOL_MINT}`, `token:${USDC}`]);
  const later: [string, HoldingEvent[]][] = [
    ["hS", [{ id: "auto-hS-2026-12-06", holdingId: "hS", date: "2026-12-06", type: "valuation", amount: 1000, note: WALLET_VALUATION_NOTE }]],
    ["hU", [{ id: "typed", holdingId: "hU", date: "2026-12-06", type: "valuation", amount: 5000 }]],
  ];
  const plan = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 500, detail: "5 SOL" }, { link: usdc, name: "USDC", valueUsd: 0, detail: "0 USDC" }], answered })], [acct()], [hold("hS", sol), hold("hU", usdc)], new Map(later), DATE, NOW);
  eq(plan.valuations.map((v) => `${v.id}|${v.date}|${v.amount}`).join(), "auto-hS-2026-12-06|2026-12-06|500", "SOL: the 6 Dec record gets 500 (before: a 5 Dec record nobody saw, and 1,000 stayed)");
  ok(plan.skipped.some((x) => x.name === "hU" && x.reason.includes(formatDate("2026-12-06")) && x.reason.includes("entered by hand")), "USDC: the typed 6 Dec value is kept, and the banner names its date (before: \"Updated\" and 5,000 stayed)");
  // The store decides again inside its lock, from storage.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.saveAccount(acct());
  await store.saveHolding(hold("hS", sol));
  await store.addValuations([{ id: "auto-hS-2026-12-01", holdingId: "hS", date: "2026-12-01", type: "valuation", amount: 1000, note: WALLET_VALUATION_NOTE }]);
  const planned = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 500, detail: "5 SOL" }], answered })], [acct()], store.getState().holdings, new Map([["hS", store.getState().holdingEvents]]), DATE, NOW);
  eq(planned.valuations.map((v) => v.id).join(), "auto-hS-2026-12-05", "planned for 5 Dec");
  // While the wallet was read, a 6 Dec value synced in.
  await store.addValuations([{ id: "auto-hS-2026-12-06", holdingId: "hS", date: "2026-12-06", type: "valuation", amount: 900, note: WALLET_VALUATION_NOTE }]);
  eq((await store.applyWalletRefresh(planned)).updated, 1, "one value written");
  const evs = () => store.getState().holdingEvents.filter((e) => e.holdingId === "hS");
  eq(evs().map((e) => `${e.id}|${e.amount}`).sort().join(), "auto-hS-2026-12-01|1000,auto-hS-2026-12-06|500", "into the 6 Dec record (500), no 5 Dec record");
  // Planned again; meanwhile a value typed by hand for 7 Dec: nothing written over it.
  const again = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 400, detail: "4 SOL" }], answered })], [acct()], store.getState().holdings, new Map([["hS", evs()]]), DATE, NOW);
  await store.saveHoldingEvent({ id: "typed7", holdingId: "hS", date: "2026-12-07", type: "valuation", amount: 650 });
  eq((await store.applyWalletRefresh(again)).updated, 0, "a value typed for 7 Dec during the read: nothing written");
  eq(currentHoldingValue(evs()), 650, "and 650 shows");
  // The same amount as shown: nothing planned, reported unchanged.
  const same = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 1000, detail: "10 SOL" }], answered })], [acct()], [hold("hS", sol)], new Map([["hS", [{ id: "auto-hS-2026-12-01", holdingId: "hS", date: "2026-12-01", type: "valuation", amount: 1000, note: WALLET_VALUATION_NOTE, readFrom: walletTag(acct().wallet) }]]]), DATE, NOW);
  ok(same.valuations.length === 0 && same.unchanged.join() === "hS" && same.skipped.length === 0, "the wallet holds what shows (1,000): nothing written, reported unchanged");
  // Review r1, finding 4: a holding already at 0, read as 0 again (or not held at all): nothing
  // written, and reported unchanged so it isn't marked old.
  const zero: [string, HoldingEvent[]][] = [["hS", [{ id: "auto-hS-2026-12-01", holdingId: "hS", date: "2026-12-01", type: "valuation", amount: 0, note: WALLET_VALUATION_NOTE }]]];
  const readZero = planWalletRefresh([read({ positions: [{ link: sol, name: "SOL", valueUsd: 0, detail: "0 SOL" }], answered })], [acct()], [hold("hS", sol)], new Map(zero), DATE, NOW);
  ok(readZero.valuations.length === 0 && readZero.unchanged.join() === "hS", "read as 0 with 0 showing: unchanged");
  const gone = planWalletRefresh([read({ positions: [], answered })], [acct()], [hold("hS", sol)], new Map(zero), DATE, NOW);
  ok(gone.valuations.length === 0 && gone.unchanged.join() === "hS", "none left, with 0 showing: unchanged");
}

done();
