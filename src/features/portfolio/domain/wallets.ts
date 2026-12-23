// Wallet holdings, pure part, the same for every chain: which accounts' wallets are read, how a
// position found in a wallet matches its holding, and the plan a refresh turns into writes (new
// holdings, today's values). Token lists live in domain/solana and domain/evm, fetching in the
// services, and the store applies the plan in one commit.
//
// Values are written as VALUATIONS only: units, buys and sells stay the user's own records, so
// the cost basis and the return are never rewritten by a refresh.

import { isEvmAddress } from "../../../lib/evm/abi";
import { isSolanaAddress } from "../../../lib/solana/address";
import { roundCents } from "../../../lib/money/currency";
import type { Account, EvmChain, EvmToken, Holding, HoldingEvent, OnchainLink } from "../model/types";
import { DEFAULT_EVM_TOKENS, evmTokenKey } from "./evm";
import { currentHoldingValue, isClosed } from "./holdings";
import { refreshTarget, shownAlready, WALLET_VALUATION_NOTE } from "./prices";
import { DEFAULT_SOLANA_TOKENS } from "./solana";

/** A balance worth less than this (in USD) doesn't get a new holding: dust is not an asset. */
export const DUST_USD = 0.01;

/** A value this large (in USD) is a garbled answer, never a position. */
export const MAX_PLAUSIBLE_USD = 1e12;

type Wallet = NonNullable<Account["wallet"]>;

/** Which wallet an address is, or null when it isn't a well-formed address for its chain. An
 *  EVM address in any letter case is the same wallet. */
export function walletKey(w: Wallet | undefined): string | null {
  if (!w || typeof w.address !== "string") return null;
  const a = w.address.trim();
  if (w.chain === "solana") return isSolanaAddress(a) ? `solana:${a}` : null;
  if (w.chain === "evm") return isEvmAddress(a) ? `evm:${a.toLowerCase()}` : null;
  return null;
}

/** The chain a pasted address belongs to, from its format: an EVM address starts with 0x, which
 *  can never begin a Solana one (0 isn't in its alphabet). Null when it is neither. */
export function walletChainOf(address: string): Wallet["chain"] | null {
  return isEvmAddress(address) ? "evm" : isSolanaAddress(address) ? "solana" : null;
}

export interface WalletReaders {
  /** The accounts whose wallet is read: one per wallet. */
  readers: Account[];
  /** Other accounts with the same wallet. They aren't read: they would count the same money
   *  twice. */
  shadowed: { account: Account; reader: Account }[];
}

/**
 * Which account reads each wallet: among the accounts (not archived) with the same well-formed
 * address, the one that already has wallet holdings (so a second set is never made), then the
 * smallest id. The same choice on every device, in every tab, and after every reload.
 */
export function walletReaders(accounts: readonly Account[], holdings: readonly Pick<Holding, "accountId" | "onchain" | "archived">[]): WalletReaders {
  const withHoldings = new Set(holdings.flatMap((h) => (h.onchain && !h.archived && h.accountId ? [h.accountId] : [])));
  const groups = new Map<string, Account[]>();
  for (const a of accounts) {
    const k = a.archived ? null : walletKey(a.wallet);
    if (k) groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const out: WalletReaders = { readers: [], shadowed: [] };
  for (const group of groups.values()) {
    const [reader, ...rest] = [...group].sort(
      (x, y) => Number(withHoldings.has(y.id)) - Number(withHoldings.has(x.id)) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
    out.readers.push(reader!);
    for (const account of rest) out.shadowed.push({ account, reader: reader! });
  }
  return out;
}

/** The accounts whose wallet is read (see `walletReaders`). */
export const walletAccounts = (accounts: readonly Account[], holdings: readonly Pick<Holding, "accountId" | "onchain" | "archived">[]): Account[] =>
  walletReaders(accounts, holdings).readers;

/** The other accounts (not archived, not `exceptId`) whose wallet is `key`. */
export const accountsWithWallet = (accounts: readonly Account[], key: string, exceptId?: string): Account[] =>
  accounts.filter((a) => a.id !== exceptId && !a.archived && walletKey(a.wallet) === key);

/** Is wallet holding `h` read by one of `readers` (`walletAccounts`): its own account, with a
 *  wallet of the holding's kind (Solana or EVM)? One that isn't keeps its last value (BUG-21). */
export const walletReadsHolding = (readers: readonly Account[], h: Pick<Holding, "accountId" | "onchain" | "archived">): boolean =>
  !h.archived && h.onchain !== undefined && readers.some((a) => a.id === h.accountId && a.wallet?.chain === linkFamily(h.onchain!));

/** The account that reads wallet `key` among `accounts`, if any (see `walletReaders`). */
export const readerOf = (
  accounts: readonly Account[],
  holdings: readonly Pick<Holding, "accountId" | "onchain" | "archived">[],
  key: string,
): Account | undefined => walletReaders(accounts, holdings).readers.find((a) => walletKey(a.wallet) === key);

/** One key per position, matching a position found in a wallet to its holding. */
export function linkKey(l: OnchainLink): string {
  switch (l.kind) {
    case "token":
      return `token:${l.mint}`;
    case "jupiter-earn":
      return `jupiter-earn:${l.mint}`;
    case "jupiter-borrow":
      return `jupiter-borrow:${l.position}`;
    case "kamino":
      return `kamino:${l.section}:${l.key}`;
    case "evm-token":
      return `evm-token:${evmTokenKey(l)}`;
    case "aave":
      return `aave:${l.chain}`;
  }
}

/** The key of a token balance's position, for marking it as a receipt another position counts. */
export const solanaTokenKey = (mint: string): string => linkKey({ kind: "token", mint, symbol: "" });
export const evmTokenLinkKey = (t: Pick<EvmToken, "chain" | "address">): string => linkKey({ kind: "evm-token", ...t, symbol: "", decimals: 0 });

/** The sources a read answers for. A source that answered and doesn't list a position means the
 *  position is gone (its value is now 0); a source that failed means "unknown". The services
 *  build their keys with these, so the two sides can't drift apart. */
export const source = {
  solanaToken: (mint: string): string => `token:${mint}`,
  jupiter: (part: "jupiter-earn" | "jupiter-borrow"): string => part,
  kamino: (section: string): string => `kamino:${section}`,
  evmToken: (t: Pick<EvmToken, "chain" | "address">): string => `evm-token:${evmTokenKey(t)}`,
  aave: (chain: EvmChain): string => `aave:${chain}`,
};

function sourceOf(l: OnchainLink): string {
  switch (l.kind) {
    case "token":
      return source.solanaToken(l.mint);
    case "jupiter-earn":
    case "jupiter-borrow":
      return source.jupiter(l.kind);
    case "kamino":
      return source.kamino(l.section);
    case "evm-token":
      return source.evmToken(l);
    case "aave":
      return source.aave(l.chain);
  }
}

/** Which reads a refresh needs for a link: limits a refresh of one holding to its own source. */
export type WalletPart = "tokens" | "jupiter-earn" | "jupiter-borrow" | "kamino" | "evm-tokens" | "aave";
export function partOf(l: OnchainLink): WalletPart {
  switch (l.kind) {
    case "token":
      return "tokens";
    case "evm-token":
      return "evm-tokens";
    default:
      return l.kind;
  }
}

/** The EVM chain a link is on, or null for a Solana link. */
export const chainOf = (l: OnchainLink): EvmChain | null => (l.kind === "evm-token" || l.kind === "aave" ? l.chain : null);

/** Which kind of wallet address reads a link. */
export const linkFamily = (l: OnchainLink): Wallet["chain"] => (chainOf(l) === null ? "solana" : "evm");

/** Could `parent` hold `token` as its receipt (a deposit or debt token it already counts)? A
 *  Jupiter Earn position only its own share token (the mint its link names). Aave's tokens and
 *  Kamino's share tokens aren't in their links, so any token the user added on Aave's chain, or
 *  on Solana for Kamino, might be one. */
const mayHoldAsReceipt = (parent: OnchainLink, token: OnchainLink): boolean =>
  (token.kind === "evm-token" && parent.kind === "aave" && parent.chain === token.chain) ||
  (token.kind === "token" && ((parent.kind === "jupiter-earn" && parent.mint === token.mint) || parent.kind === "kamino"));

export interface WalletPosition {
  link: OnchainLink;
  /** e.g. "SOL", "Jupiter Earn USDC", "ETH · Base", "Aave · OP Mainnet". */
  name: string;
  /** In USD, net of any debt; null when the amount is known but not its price. */
  valueUsd: number | null;
  /** What the value is made of, for the valuation note ("12.5 SOL at $56.90"). */
  detail: string;
  /** Token balances (their `linkKey`s) this position is held as: a lending receipt or debt token.
   *  The same token read as a plain balance would count the money twice, so it is skipped. */
  receipts?: string[];
  /** When `valueUsd` is null: what has no price ("sUSD on OP Mainnet"); `detail` otherwise. */
  missingPrice?: string;
}

export interface WalletRead {
  accountId: string;
  positions: WalletPosition[];
  /** Sources that answered for this wallet: positions from them are believed. */
  answered: Set<string>;
  /** Sources that answered with everything readable: only these may set a missing position to 0.
   *  A source with an unreadable row answered, but its list can't be trusted to be complete. */
  complete: Set<string>;
  /** Plain-language problems ("Kamino unavailable"). */
  problems: string[];
}

export const emptyRead = (accountId: string): WalletRead => ({ accountId, positions: [], answered: new Set(), complete: new Set(), problems: [] });

export interface WalletPlan {
  /** The refresh's day: the store checks each value's record against storage for it. */
  date: string;
  create: Holding[];
  valuations: HoldingEvent[];
  /** Holdings whose value is already what the wallet holds: nothing written for them. */
  unchanged: string[];
  /** Holdings whose value wasn't written this time, and why: `id` when it is about a holding
   *  (not one that would be added). */
  skipped: { name: string; reason: string; id?: string }[];
  /** Things worth a look that didn't stop anything (money that may count twice, a value that
   *  stopped updating or can't show). */
  notes: { name: string; reason: string }[];
}

/** A value as written (always to the cent); prices in notes use the services' finer format. */
const usd = (v: number): string => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** A value a wallet can really hold, to the cent. */
const plausible = (v: number): boolean => Number.isFinite(roundCents(v)) && Math.abs(roundCents(v)) < MAX_PLAUSIBLE_USD;
const FAMILY_LABEL: Readonly<Record<Wallet["chain"], string>> = { solana: "Solana", evm: "EVM" };

/** A short stable hash (53 bits, base 36) of a string: cyrb53. */
function hash53(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The id of the holding for a wallet position: the same on every device and tab, so two
 *  refreshes that both find a new position (here and on another device before a sync, or in two
 *  tabs) write ONE holding, not two. */
export const walletHoldingId = (accountId: string, link: OnchainLink): string => `w-${accountId}-${hash53(linkKey(link))}`;

/** Built-in tokens are real balances, never taken for another position's receipt. */
const BUILT_IN = new Set([
  ...DEFAULT_SOLANA_TOKENS.map((t) => solanaTokenKey(t.mint)),
  ...DEFAULT_EVM_TOKENS.map((t) => evmTokenLinkKey(t)),
]);

/** Of `candidates`, the tracked holdings that could already count `link`'s token as their receipt
 *  (none for a built-in token). Until those are read, the token can't be told apart from a plain
 *  balance, so it is neither valued nor added. Pass the holdings of the token's own account. */
const receiptParents = (link: OnchainLink, candidates: readonly Holding[]): Holding[] =>
  BUILT_IN.has(linkKey(link)) ? [] : candidates.filter((x) => x.onchain && !x.archived && mayHoldAsReceipt(x.onchain, link));

/** What a refresh of `targets` alone must cover so the money is settled as a full refresh would
 *  settle it: the targets, and every tracked holding in the same account linked to one of them,
 *  directly or through another, as a position and a token it could count (a token's possible
 *  positions, a position's possible tokens). Refreshed apart, a token could be counted next to a
 *  position that still counts it, or left at 0 next to one that no longer does. */
export function refreshTargets(targets: readonly Holding[], holdings: readonly Holding[]): Holding[] {
  const out = new Map(targets.map((h) => [h.id, h]));
  const queue = [...targets];
  for (let t = queue.pop(); t; t = queue.pop()) {
    if (!t.onchain || t.archived) continue;
    const mine = holdings.filter((x) => x.accountId === t.accountId && x.onchain && !x.archived && !out.has(x.id));
    const linked = [...receiptParents(t.onchain, mine), ...mine.filter((x) => receiptParents(x.onchain!, [t]).length > 0)];
    for (const x of linked) {
      if (out.has(x.id)) continue;
      out.set(x.id, x);
      queue.push(x);
    }
  }
  return [...out.values()];
}

/**
 * From what each wallet read found, the writes: a holding for each new position worth at least
 * DUST_USD, today's value for each existing one, and 0 for one whose source answered completely
 * without it. Only a source that answered is believed, for values as much as for zeros. A
 * holding the user stopped tracking (archived) is left alone, and so is a value the user entered
 * for today by hand. With `onlyHoldings`, nothing is created and only those holdings are touched
 * (a refresh after one holding's records changed), together with the holdings linked to them as
 * a position and a token it could count, in either direction (`refreshTargets`). A full refresh
 * also points out wallet holdings that would count money twice or whose value has stopped
 * updating.
 *
 * A token another position already counts (an Aave deposit token, a Jupiter Earn share) is never
 * valued twice: its holding is set to 0 once that position has a holding, and it is neither
 * valued nor added while a tracked position that could count it can't be read (it can't be told
 * apart from a plain token then). A position that was read settles its receipt even when the
 * token's own balance couldn't be read. A position the user stopped tracking counts nothing, so
 * its tokens are plain balances again.
 */
export function planWalletRefresh(
  reads: readonly WalletRead[],
  accounts: readonly Account[],
  holdings: readonly Holding[],
  eventsByHolding: ReadonlyMap<string, readonly HoldingEvent[]>,
  date: string,
  nowIso: string,
  onlyHoldings?: ReadonlySet<string>,
): WalletPlan {
  const plan: WalletPlan = { date, create: [], valuations: [], unchanged: [], skipped: [], notes: [] };
  const only = onlyHoldings && new Set(refreshTargets(holdings.filter((h) => onlyHoldings.has(h.id)), holdings).map((h) => h.id));
  const eventsOf = (id: string): HoldingEvent[] => [...(eventsByHolding.get(id) ?? [])];
  /** Already showing 0 (its value is 0, or its buys and sells net to nothing): a 0 isn't written
   *  again, so an empty balance doesn't add a value every day. */
  const settledAtZero = (h: Holding): boolean => {
    const events = eventsOf(h.id);
    return currentHoldingValue(events) === 0 || isClosed(events);
  };
  /** Write today's value; false when it isn't written (and why is reported, or it is the value
   *  already shown). */
  const value = (h: Holding, amount: number, detail: string): boolean => {
    const events = eventsOf(h.id);
    const slot = refreshTarget(events, h.id, date);
    if ("reason" in slot) {
      plan.skipped.push({ name: h.name, reason: slot.reason, id: h.id });
      return false;
    }
    if (!plausible(amount)) {
      plan.skipped.push({ name: h.name, reason: `implausible value for ${detail}`, id: h.id });
      return false;
    }
    const rounded = roundCents(amount);
    if (shownAlready(events, rounded)) {
      plan.unchanged.push(h.id);
      return false;
    }
    plan.valuations.push({
      id: slot.id,
      holdingId: h.id,
      date: slot.date,
      type: "valuation",
      amount: rounded,
      note: `${WALLET_VALUATION_NOTE} · ${detail}`,
      createdAt: nowIso,
    });
    // Units recorded as fully sold make a holding show as sold, whatever its value.
    if (rounded !== 0 && isClosed(events)) {
      plan.notes.push({
        name: h.name,
        reason: `the wallet holds ${usd(rounded)} of it, but the buys and sells recorded here net to nothing, so it shows as sold. Record the missing buy, or remove the sells`,
      });
    }
    return true;
  };
  const { readers, shadowed } = walletReaders(accounts, holdings);
  const readable = new Map(readers.map((a) => [a.id, a]));
  for (const read of reads) {
    const account = readable.get(read.accountId);
    if (!account) continue;
    const mine = holdings.filter((h) => h.accountId === account.id && h.onchain);
    // Holdings from the account's earlier address of the other kind (it was switched between
    // Solana and EVM): this wallet can't read them, so their last value still counts.
    const family = account.wallet!.chain;
    const leftBehind = mine.filter((h) => !h.archived && linkFamily(h.onchain!) !== family);
    // One holding per position. Should two exist for the same position (data from before ids
    // were derived from the position), the one with the derived id wins and the other is
    // reported, so it is never left counting a stale value unnoticed.
    const active = new Map<string, Holding>();
    for (const h of mine) {
      if (h.archived || linkFamily(h.onchain!) !== family) continue;
      const k = linkKey(h.onchain!);
      const other = active.get(k);
      if (!other) active.set(k, h);
      else {
        const [keep, extra] = h.id === walletHoldingId(account.id, h.onchain!) ? [h, other] : [other, h];
        active.set(k, keep);
        plan.skipped.push({ name: extra.name, reason: `is a second holding for the same wallet position as ${keep.name}: archive one of them`, id: extra.id });
      }
    }
    const archived = new Set(mine.filter((h) => h.archived).map((h) => linkKey(h.onchain!)));
    // Token balances another position is held as: counted once, in that position. A position
    // the user stopped tracking counts nothing, so its tokens aren't receipts here.
    const receipts = new Map<string, WalletPosition>();
    for (const p of read.positions) {
      const pk = linkKey(p.link);
      if (archived.has(pk) && !active.has(pk)) continue;
      for (const r of p.receipts ?? []) if (!BUILT_IN.has(r) && !receipts.has(r)) receipts.set(r, p);
    }
    const counted: { h: Holding; parent: WalletPosition }[] = [];
    const seen = new Set<string>();
    let created = false;
    for (const p of read.positions) {
      const k = linkKey(p.link);
      if (seen.has(k)) continue;
      const h = active.get(k);
      const parent = receipts.get(k);
      if (parent !== undefined) {
        seen.add(k); // settled below, once it's known whether the parent has a holding
        if (h && (!only || only.has(h.id))) counted.push({ h, parent });
        continue;
      }
      // A position from a source that didn't answer is not believed (its holding is reported as
      // unread below, and no holding is created from it).
      if (!read.answered.has(sourceOf(p.link))) continue;
      seen.add(k);
      if (only && !(h && only.has(h.id))) continue;
      const newName = `${p.name} · ${account.name}`;
      if (p.valueUsd === null || !Number.isFinite(p.valueUsd)) {
        const what = p.missingPrice ?? p.detail;
        if (h) plan.skipped.push({ name: h.name, reason: `no price for ${what}`, id: h.id });
        else if (!archived.has(k)) plan.skipped.push({ name: newName, reason: `not added: no price for ${what}` });
        continue;
      }
      if (!h && (Math.abs(p.valueUsd) < DUST_USD || archived.has(k))) continue;
      // A token the user added could be the receipt of a position that couldn't be read this time
      // (its receipts are unknown then): wait for it rather than count the money twice. A 0
      // can't count anything twice, so it still goes through.
      if (roundCents(p.valueUsd) !== 0) {
        const unread = receiptParents(p.link, [...active.values()]).find((x) => !read.complete.has(sourceOf(x.onchain!)));
        if (unread) {
          const why = `${unread.name} couldn't be read this time, and this may be a token it already counts`;
          plan.skipped.push(h ? { name: h.name, reason: `not valued: ${why}; value left as it was`, id: h.id } : { name: newName, reason: `not added yet: ${why}` });
          continue;
        }
      }
      if (h) {
        if (roundCents(p.valueUsd) !== 0 || !settledAtZero(h)) value(h, p.valueUsd, p.detail);
        else plan.unchanged.push(h.id); // read as 0, and 0 already shows
        continue;
      }
      if (!plausible(p.valueUsd)) {
        plan.skipped.push({ name: newName, reason: `implausible value for ${p.detail}` });
        continue;
      }
      const fresh: Holding = {
        id: walletHoldingId(account.id, p.link),
        name: newName,
        personId: account.personId,
        accountId: account.id,
        assetClass: "crypto",
        currency: "USD",
        incomeMode: "accumulating",
        onchain: p.link,
      };
      plan.create.push(fresh);
      created = true;
      value(fresh, p.valueUsd, p.detail);
    }
    // Positions that are gone: 0 when their source answered completely (once: not again while
    // the value is already 0, or the recorded buys and sells already net to nothing), and a note
    // when it didn't, so a failed source or an unreadable row never zeroes anything.
    for (const [k, h] of active) {
      if (seen.has(k) || (only && !only.has(h.id))) continue;
      if (!read.complete.has(sourceOf(h.onchain!))) {
        // Its own balance couldn't be read, but a position that was read says it is held as this
        // token: the money is counted there whatever the balance is, so it is settled like a
        // receipt that was read (left alone, it would count the same money a second time).
        const parent = receipts.get(k);
        if (parent && read.answered.has(sourceOf(parent.link))) counted.push({ h, parent });
        else plan.skipped.push({ name: h.name, reason: "couldn't be read this time; value left as it was", id: h.id });
        continue;
      }
      if (!settledAtZero(h)) value(h, 0, "none left in the wallet");
      else plan.unchanged.push(h.id); // read as gone, and 0 already shows
    }
    // A receipt's holding: 0 once its parent position has a holding that counts the money (else
    // it keeps its last value, the only place the money is counted). Written whenever it doesn't
    // already show 0, so a receipt whose value went blank (a buy was just added) reads 0 again.
    for (const { h, parent } of counted) {
      const pk = linkKey(parent.link);
      const parentHolding = active.get(pk) ?? plan.create.find((c) => c.accountId === account.id && linkKey(c.onchain!) === pk);
      if (parentHolding && !settledAtZero(h)) {
        if (value(h, 0, `counted in ${parentHolding.name}`)) {
          plan.notes.push({ name: h.name, reason: `is a token ${parentHolding.name} already counts, so it's set to 0 here. Stop tracking it` });
        }
      } else {
        plan.skipped.push({ name: h.name, reason: `is already counted in ${parent.name}, so it isn't valued on its own: stop tracking it`, id: h.id });
      }
    }
    const behind = leftBehind.filter((h) => (currentHoldingValue(eventsOf(h.id)) ?? 0) !== 0);
    if (!only && behind.length > 0) {
      const n = behind.length;
      plan.notes.push({
        name: account.name,
        reason: `${n === 1 ? "1 wallet holding is" : `${n} wallet holdings are`} from its earlier ${FAMILY_LABEL[family === "evm" ? "solana" : "evm"]} address, so ${n === 1 ? "it isn't" : "they aren't"} read any more and ${n === 1 ? "its" : "their"} last value still counts. Stop tracking ${n === 1 ? "it" : "them"}, or put that address on its own account`,
      });
    }
    // The same coins may already be in this account, entered by hand before the wallet was added.
    const manual = holdings.filter((h) => h.accountId === account.id && !h.onchain && !h.archived && h.assetClass === "crypto");
    if (created && manual.length > 0) {
      plan.notes.push({
        name: account.name,
        reason: `also has crypto entered by hand (${manual.map((h) => h.name).join(", ")}). If it's the same coins as the new wallet holdings, stop tracking or delete it so nothing counts twice`,
      });
    }
  }
  if (!only) {
    for (const { account, reader } of shadowed) {
      plan.notes.push({
        name: account.name,
        reason: `has the same wallet address as ${reader.name}, which is the one read. Remove the address from one of them: wallet holdings in both would count the same money twice`,
      });
    }
    // Wallet holdings whose account isn't read any more: their last value still counts.
    const readerIds = new Set(readers.map((a) => a.id));
    const shadowedIds = new Set(shadowed.map((s) => s.account.id));
    const stale = new Map<string, number>();
    for (const h of holdings) {
      const id = h.accountId ?? "";
      if (!h.onchain || h.archived || readerIds.has(id) || shadowedIds.has(id)) continue;
      const v = currentHoldingValue(eventsOf(h.id));
      if (v !== null && v !== 0) stale.set(id, (stale.get(id) ?? 0) + 1);
    }
    for (const [id, n] of stale) {
      const a = accounts.find((x) => x.id === id);
      const why = !a ? "it has no account" : a.archived ? "the account is archived" : "the account has no wallet address now";
      plan.notes.push({
        name: a?.name ?? "Wallet holdings",
        reason: `${n === 1 ? "1 wallet holding isn't" : `${n} wallet holdings aren't`} read any more (${why}), so ${n === 1 ? "its" : "their"} last value still counts. Stop tracking ${n === 1 ? "it" : "them"}, or add the address back`,
      });
    }
  }
  return plan;
}
