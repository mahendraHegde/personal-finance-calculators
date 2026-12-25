// Reading Solana wallets by PUBLIC address, with no API keys (the app has no server):
//  - balances: a free public node, on token accounts the app derives itself (the node refuses
//    "list my tokens" calls without a personal key, and reads at most 10 accounts per call);
//  - prices: Jupiter's price API, by mint;
//  - Jupiter Lend deposits and loans, and Kamino positions: their public APIs, by wallet.
// Only the wallet address, token mints and nothing else leave the device. Everything runs once
// per Refresh prices; nothing polls.

import { associatedTokenAddress, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../../../lib/solana/address";
import { isReadableSolanaToken, SOL_MINT, tokenOf } from "../domain/solana";
import { emptyRead, linkKey, solanaTokenKey, source, type WalletPart, type WalletPosition, type WalletRead } from "../domain/wallets";
import type { OnchainLink, SolanaToken } from "../model/types";
import { getJson, isRecord, sleep } from "../../../lib/util/http";
import { createPacer, nextSlot, type Pacer } from "../../../lib/util/pacer";
import { finite, fmtUnits, fmtUsd, hasOwn, positive, rawDigits, type ReadOptions, RPC_GAP_MS, rpcResult, str, units, type WalletTarget } from "./wallet-net";

export const SOLANA_RPC = "https://solana-rpc.publicnode.com";
export const JUPITER_API = "https://api.jup.ag";
export const KAMINO_API = "https://api.kamino.finance";
/** The free node's limit on accounts per call. */
export const RPC_BATCH = 10;
/** Jupiter allows about one request every two seconds without a key. */
export const JUPITER_GAP_MS = 2100;
const KAMINO_GAP_MS = 500;
const PRICE_BATCH = 50;

/** Spaces Jupiter requests at least JUPITER_GAP_MS apart across EVERY read in this tab (a full
 *  refresh and a one-holding refresh can run at once): each request takes the next slot. */
const jupiterPacer: Pacer = createPacer(JUPITER_GAP_MS);

export interface SolanaReadOptions extends ReadOptions {
  jupiterPace?: Pacer;
}

/** The node's parsed account records for `addresses`, in order; null unless the answer has
 *  exactly one per address (anything else can't be matched to the addresses asked about). */
async function readAccounts(fetchImpl: typeof fetch, addresses: readonly string[]): Promise<unknown[] | null> {
  const result = await rpcResult(fetchImpl, SOLANA_RPC, "getMultipleAccounts", [addresses, { encoding: "jsonParsed" }]);
  const v = isRecord(result) ? result.value : undefined;
  return Array.isArray(v) && v.length === addresses.length ? v : null;
}

/** A token account's balance in whole units. The node's display amount is used when present: for
 *  a Token-2022 token whose display amount is scaled (tokenized stocks, after a split or a
 *  dividend), it is the scaled one, which the raw amount alone would miss. */
const tokenUnits = (ta: Record<string, unknown>): number | null => {
  const raw = units(ta.amount, ta.decimals);
  if (raw === null) return null;
  const ui = typeof ta.uiAmountString === "string" && /^\d+(\.\d+)?$/.test(ta.uiAmountString) ? Number(ta.uiAmountString) : null;
  return ui !== null && Number.isFinite(ui) ? ui : raw;
};

/** Token balances (and SOL) for every wallet, from the accounts the app derives, and the ones the node
 *  has no account for. */
async function readBalances(
  wallets: readonly WalletTarget[],
  tokens: readonly SolanaToken[],
  fetchImpl: typeof fetch,
  wait: (ms: number) => Promise<void>,
  out: Map<string, WalletRead>,
): Promise<{ held: Map<string, Map<string, number>>; noAccount: Set<string> }> {
  // Every account to read: each wallet itself (its SOL) and its token account per token.
  const reads: { wallet: string; accountId: string; mint: string | null; address: string }[] = [];
  const failed = new Set<string>(); // "accountId|mint" whose read failed
  const noAccount = new Set<string>(); // "accountId|mint" the node has no account for
  for (const w of wallets) {
    reads.push({ wallet: w.address, accountId: w.accountId, mint: null, address: w.address });
    // One bad address or token mint costs only its own reads, never anyone else's.
    for (const t of tokens) {
      try {
        const program = t.program === "token-2022" ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
        reads.push({ wallet: w.address, accountId: w.accountId, mint: t.mint, address: await associatedTokenAddress(w.address, t.mint, program) });
      } catch {
        failed.add(`${w.accountId}|${t.mint}`);
      }
    }
  }
  // accountId → mint → whole units held (SOL under SOL_MINT, own balance + wrapped).
  const held = new Map<string, Map<string, number>>();
  for (let i = 0; i < reads.length; i += RPC_BATCH) {
    if (i > 0) await wait(RPC_GAP_MS);
    const chunk = reads.slice(i, i + RPC_BATCH);
    let values: unknown[] | null = null;
    try {
      values = await readAccounts(fetchImpl, chunk.map((r) => r.address));
    } catch {
      values = null;
    }
    chunk.forEach((r, j) => {
      const mint = r.mint ?? SOL_MINT;
      const k = `${r.accountId}|${mint}`;
      const byMint = held.get(r.accountId) ?? new Map<string, number>();
      held.set(r.accountId, byMint);
      if (!values) {
        failed.add(k);
        return;
      }
      const acc = values[j];
      if (acc === null || acc === undefined) {
        // Holds none, or the node doesn't know: closed accounts and a node that is behind look the
        // same (BUG-34). For SOL the wallet's own account decides, not the one of its wrapped SOL.
        if (r.mint !== SOL_MINT) noAccount.add(k);
        return;
      }
      let amount: number | null = null;
      if (isRecord(acc)) {
        if (r.mint === null) amount = finite(acc.lamports) !== null ? finite(acc.lamports)! / 1e9 : null;
        else {
          const info = isRecord(acc.data) && isRecord(acc.data.parsed) && isRecord(acc.data.parsed.info) ? acc.data.parsed.info : null;
          const ta = info && isRecord(info.tokenAmount) ? info.tokenAmount : null;
          // Must be this wallet's account for this token, or it isn't the balance we asked for.
          amount = info && ta && info.mint === r.mint && info.owner === r.wallet ? tokenUnits(ta) : null;
        }
      }
      if (amount === null) failed.add(k);
      else byMint.set(mint, (byMint.get(mint) ?? 0) + amount);
    });
  }
  for (const w of wallets) {
    const read = out.get(w.accountId)!;
    const unread: string[] = [];
    for (const t of tokens) {
      if (failed.has(`${w.accountId}|${t.mint}`)) unread.push(t.symbol);
      else {
        read.answered.add(source.solanaToken(t.mint));
        read.complete.add(source.solanaToken(t.mint));
      }
    }
    if (unread.length === tokens.length) read.problems.push("Solana balances couldn't be read");
    else if (unread.length > 0) read.problems.push(`${unread.join(", ")} on Solana couldn't be read`);
  }
  return { held, noAccount };
}

/** USD prices by mint from Jupiter; mints it doesn't price are left out. */
async function readPrices(mints: readonly string[], fetchImpl: typeof fetch, slot: () => Promise<void>): Promise<Map<string, number> | null> {
  const prices = new Map<string, number>();
  for (let i = 0; i < mints.length; i += PRICE_BATCH) {
    await slot();
    const json = await getJson(fetchImpl, `${JUPITER_API}/price/v3?ids=${mints.slice(i, i + PRICE_BATCH).join(",")}`);
    if (!isRecord(json)) return null;
    for (const [mint, q] of Object.entries(json)) {
      const p = isRecord(q) ? positive(q.usdPrice) : null;
      if (p !== null) prices.set(mint, p);
    }
  }
  return prices;
}

/** What a Jupiter Lend product listed: the positions it could read, by owner, and how many rows
 *  it couldn't (any of those and the list isn't complete, so nothing is said to be missing in it).
 *  `empty`: the rows with nothing in them, by the `linkKey` of their position. */
export interface JupiterFound {
  found: { owner: string; position: WalletPosition }[];
  empty: { owner: string; key: string }[];
  unreadable: number;
}

/** Jupiter Lend deposits: each receipt token held, valued as the deposit it can be redeemed for. */
export function parseJupiterEarn(json: unknown): JupiterFound {
  if (!Array.isArray(json)) throw new Error("unexpected answer");
  const out: JupiterFound = { found: [], empty: [], unreadable: 0 };
  for (const p of json) {
    const shares = isRecord(p) ? rawDigits(p.shares) : null;
    const owner = isRecord(p) ? str(p.ownerAddress) : undefined;
    const mint = isRecord(p) && isRecord(p.token) ? str(p.token.address) : undefined;
    if (shares !== null && BigInt(shares) === 0n) {
      if (owner && mint) out.empty.push({ owner, key: linkKey({ kind: "jupiter-earn", mint }) }); // withdrawn
      continue;
    }
    const asset = isRecord(p) && isRecord(p.token) && isRecord(p.token.asset) ? p.token.asset : null;
    const amount = isRecord(p) && asset ? units(p.underlyingAssets, asset.decimals) : null;
    if (!owner || !mint || shares === null || !asset || amount === null) {
      out.unreadable++;
      continue;
    }
    const symbol = str(asset.symbol) ?? "?";
    const price = positive(asset.price);
    out.found.push({
      owner,
      position: {
        link: { kind: "jupiter-earn", mint },
        name: `Jupiter Earn ${symbol}`,
        valueUsd: price !== null ? amount * price : null,
        detail: `${fmtUnits(amount)} ${symbol}${price !== null ? ` at ${fmtUsd(price)}` : ""}`,
        receipts: [solanaTokenKey(mint)],
      },
    });
  }
  return out;
}

/** Jupiter Lend loans: collateral minus debt, each at the price the API quotes with it. */
export function parseJupiterBorrow(json: unknown): JupiterFound {
  if (!Array.isArray(json)) throw new Error("unexpected answer");
  const out: JupiterFound = { found: [], empty: [], unreadable: 0 };
  for (const p of json) {
    const vault = isRecord(p) && isRecord(p.vault) ? p.vault : null;
    const s = vault && isRecord(vault.supplyToken) ? vault.supplyToken : null;
    const b = vault && isRecord(vault.borrowToken) ? vault.borrowToken : null;
    const owner = isRecord(p) ? str(p.ownerAddress) : undefined;
    const address = isRecord(p) ? str(p.address) : undefined;
    const supply = isRecord(p) && s ? units(p.supply, s.decimals) : null;
    const debt = isRecord(p) && b ? units(p.borrow, b.decimals) : null;
    if (!isRecord(p) || !s || !b || !owner || !address || supply === null || debt === null) {
      out.unreadable++;
      continue;
    }
    if (supply === 0 && debt === 0) {
      out.empty.push({ owner, key: linkKey({ kind: "jupiter-borrow", position: address }) }); // closed
      continue;
    }
    const sp = positive(s.price);
    const bp = positive(b.price);
    const ss = str(s.uiSymbol) ?? str(s.symbol) ?? "?";
    const bs = str(b.uiSymbol) ?? str(b.symbol) ?? "?";
    const id = finite(p.id);
    out.found.push({
      owner,
      position: {
        link: { kind: "jupiter-borrow", position: address },
        name: `Jupiter Borrow ${ss}/${bs}${id !== null ? ` #${id}` : ""}`,
        valueUsd: sp !== null && bp !== null ? supply * sp - debt * bp : null,
        detail: `${fmtUnits(supply)} ${ss} minus ${fmtUnits(debt)} ${bs} borrowed`,
      },
    });
  }
  return out;
}

const KAMINO_SECTION_LABEL: Record<string, string> = {
  lending: "Lending",
  multiply: "Multiply",
  leverage: "Leverage",
  liquidity: "Liquidity",
  earn: "Earn",
  privateCredit: "Private credit",
  staking: "Staking",
};

export interface KaminoFound {
  positions: WalletPosition[];
  /** Sections Kamino indexed without errors and listed: their positions are believed. */
  answered: string[];
  /** Of those, the sections with every entry readable: only in these is a missing one really not
   *  listed. */
  complete: string[];
  unreadable: number;
  /** Sections not fully available (errors, not indexed yet), by name. */
  unread: string[];
}

/** Kamino: every position at its net value, from the sections Kamino has indexed for this wallet
 *  without errors (those count as answered). A section that isn't fully read gives nothing: its
 *  figures may be partial (a missing price reads as 0), so they are reported, not used. */
export function parseKamino(json: unknown): KaminoFound {
  if (!isRecord(json)) throw new Error("unexpected answer");
  const out: KaminoFound = { positions: [], answered: [], complete: [], unreadable: 0, unread: [] };
  const sections = isRecord(json.sections) ? json.sections : {};
  for (const [name, meta] of Object.entries(sections)) {
    const label = hasOwn(KAMINO_SECTION_LABEL, name) ? KAMINO_SECTION_LABEL[name]! : name;
    const list = hasOwn(json, name) ? json[name] : undefined;
    const ready = isRecord(meta) && meta.indexed === true && Array.isArray(meta.errors) && meta.errors.length === 0;
    if (!ready) {
      // Said only when it lists something that can't be used; an empty unindexed section is normal.
      if (Array.isArray(list) && list.length > 0) out.unread.push(label);
      continue;
    }
    if (!Array.isArray(list)) {
      out.unread.push(label); // indexed, but its list is missing: not "no positions"
      continue;
    }
    out.answered.push(source.kamino(name));
    let bad = 0;
    for (const e of list) {
      if (!isRecord(e)) {
        bad++;
        continue;
      }
      const key = str(e.obligation) ?? str(e.strategy) ?? str(e.vault) ?? str(e.farm) ?? str(e.address) ?? str(e.mint);
      // Net of debt when Kamino gives a net figure; an entry that has the field but no number in
      // it is unreadable, never valued at its gross figure.
      const value = hasOwn(e, "netValue") ? finite(e.netValue) : finite(e.value);
      if (!key || value === null) {
        bad++;
        continue;
      }
      const syms = (v: unknown): string =>
        Array.isArray(v) ? [...new Set(v.flatMap((x) => (isRecord(x) && str(x.symbol) ? [str(x.symbol)!] : [])))].join("+") : "";
      const dep = syms(e.deposits);
      const bor = syms(e.borrows);
      const what = str(e.symbol) ?? (dep ? `${dep}${bor ? `/${bor}` : ""}` : "");
      const link: OnchainLink = { kind: "kamino", section: name, key };
      const shareMint = str(e.shareMint);
      out.positions.push({
        link,
        name: `Kamino ${label}${what ? ` ${what}` : ` ${key.slice(0, 4)}`}`,
        valueUsd: value,
        detail: finite(e.totalBorrowValue)
          ? `${fmtUsd(finite(e.totalDepositValue) ?? 0)} deposited minus ${fmtUsd(finite(e.totalBorrowValue)!)} borrowed`
          : `${fmtUsd(value)} per Kamino`,
        ...(shareMint ? { receipts: [solanaTokenKey(shareMint)] } : {}),
      });
    }
    out.unreadable += bad;
    if (bad === 0) out.complete.push(source.kamino(name));
  }
  return out;
}

/**
 * Read every Solana wallet: token balances valued at Jupiter prices, Jupiter Lend deposits and
 * loans, and Kamino positions. One failing source costs only its own positions (they are
 * reported, not zeroed). Requests are few and spaced: about two balance calls per wallet, one
 * price call, one call per Jupiter Lend product for all wallets together, and one Kamino call
 * per wallet.
 */
export async function readSolanaWallets(
  wallets: readonly WalletTarget[],
  tokens: readonly SolanaToken[],
  opts: SolanaReadOptions = {},
): Promise<WalletRead[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const wait = opts.wait ?? sleep;
  const want = (p: WalletPart): boolean => !opts.parts || opts.parts.has(p);
  const out = new Map<string, WalletRead>(wallets.map((w) => [w.accountId, emptyRead(w.accountId)]));
  const byOwner = new Map(wallets.map((w) => [w.address, w.accountId]));
  if (wallets.length === 0) return [];

  const pacer = opts.jupiterPace ?? jupiterPacer;
  const slot = (): Promise<void> => nextSlot(pacer, wait);
  const jupiter = (async () => {
    const users = [...new Set(wallets.map((w) => w.address))].join(",");
    const product = async (part: "jupiter-earn" | "jupiter-borrow", path: string, parse: (json: unknown) => JupiterFound, label: string): Promise<void> => {
      if (!want(part)) return;
      await slot();
      try {
        const { found, empty, unreadable } = parse(await getJson(fetchImpl, `${JUPITER_API}/lend/v1/${path}?users=${users}`));
        for (const r of out.values()) {
          r.answered.add(source.jupiter(part));
          // A row that couldn't be read may be anyone's position: no wallet's list is complete.
          if (unreadable === 0) r.complete.add(source.jupiter(part));
          else r.problems.push(`${unreadable} ${label} position${unreadable === 1 ? "" : "s"} couldn't be read`);
        }
        for (const f of found) out.get(byOwner.get(f.owner) ?? "")?.positions.push(f.position);
        for (const e of empty) out.get(byOwner.get(e.owner) ?? "")?.empty.add(e.key);
      } catch {
        for (const r of out.values()) r.problems.push(`${label} unavailable`);
      }
    };
    await product("jupiter-earn", "earn/positions", parseJupiterEarn, "Jupiter Earn");
    await product("jupiter-borrow", "borrow/positions", parseJupiterBorrow, "Jupiter Borrow");
  })();

  const kamino = (async () => {
    if (!want("kamino")) return;
    let first = true;
    for (const w of wallets) {
      if (!first) await wait(KAMINO_GAP_MS);
      first = false;
      const read = out.get(w.accountId)!;
      try {
        const k = parseKamino(await getJson(fetchImpl, `${KAMINO_API}/portfolio/${w.address}`));
        read.positions.push(...k.positions);
        for (const a of k.answered) read.answered.add(a);
        for (const c of k.complete) read.complete.add(c);
        if (k.unreadable > 0) read.problems.push(`${k.unreadable} Kamino position${k.unreadable === 1 ? "" : "s"} couldn't be read`);
        for (const label of k.unread) read.problems.push(`Kamino ${label} isn't fully available right now`);
      } catch {
        read.problems.push("Kamino unavailable");
      }
    }
  })();

  const usable = tokens.filter((t) => isReadableSolanaToken(t)).map(tokenOf);
  if (want("tokens") && usable.length > 0) {
    const { held, noAccount } = await readBalances(wallets, usable, fetchImpl, wait, out);
    const mints = [...new Set([...held.values()].flatMap((m) => [...m].filter(([, n]) => n > 0).map(([mint]) => mint)))];
    // Price calls take Jupiter slots too (after the Lend calls, which queued first).
    let prices: Map<string, number> | null = new Map();
    if (mints.length > 0) {
      try {
        prices = await readPrices(mints, fetchImpl, slot);
      } catch {
        prices = null;
      }
      if (!prices) for (const r of out.values()) r.problems.push("token prices unavailable");
    }
    for (const w of wallets) {
      const read = out.get(w.accountId)!;
      for (const t of usable) {
        const n = held.get(w.accountId)?.get(t.mint);
        // The node has no account for it: not listed, so a value it had isn't set to 0 unasked. SOL
        // held as wrapped SOL only is a position, but `partial`.
        const none = noAccount.has(`${w.accountId}|${t.mint}`);
        if (n === undefined || !read.answered.has(source.solanaToken(t.mint))) continue;
        const price = prices?.get(t.mint);
        read.positions.push({
          link: { kind: "token", ...tokenOf(t) },
          name: t.symbol,
          valueUsd: n === 0 ? 0 : price !== undefined ? n * price : null,
          detail: `${fmtUnits(n)} ${t.symbol}${n > 0 && price !== undefined ? ` at ${fmtUsd(price)}` : ""}`,
          ...(none ? { partial: true } : {}),
        });
      }
    }
  }
  await jupiter;
  await kamino;
  return wallets.map((w) => out.get(w.accountId)!);
}

/** A token's program, from its mint account, for adding it to the list; null when the address
 *  isn't a token mint. */
export async function lookupMint(mint: string, fetchImpl: typeof fetch = fetch): Promise<{ program?: "token-2022" } | null> {
  const v = (await readAccounts(fetchImpl, [mint]))?.[0];
  if (!isRecord(v) || !isRecord(v.data) || !isRecord(v.data.parsed) || v.data.parsed.type !== "mint") return null;
  const decimals = isRecord(v.data.parsed.info) ? finite(v.data.parsed.info.decimals) : null;
  if (decimals === null) return null;
  if (v.owner === TOKEN_2022_PROGRAM) return { program: "token-2022" };
  return v.owner === TOKEN_PROGRAM ? {} : null;
}
