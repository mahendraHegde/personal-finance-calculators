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
import { hash53 } from "../../../lib/util/hash";
import type { Account, EvmChain, EvmToken, Holding, HoldingEvent, OnchainLink } from "../model/types";
import { DEFAULT_EVM_TOKENS, evmTokenKey } from "./evm";
import { currentHoldingValue, isClosed, latestValuation, overtakenReading } from "./holdings";
import { isWalletReading, WALLET_HOLDING_PREFIX, walletAnswerOf } from "./marks";
import { readAlready, refreshTarget, WALLET_VALUATION_NOTE } from "./prices";
import { DEFAULT_SOLANA_TOKENS } from "./solana";

/** A balance worth less than this (in USD) doesn't get a new holding: dust is not an asset. */
export const DUST_USD = 0.01;

/** The least a last value must be worth (in USD, either side of 0) for a question about it: a
 *  position the wallet doesn't list any more, or a holding no account reads. Closing an emptied
 *  token account is normal on Solana, and next to nothing isn't worth an answer. */
export const ASK_USD = 1;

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

/** What of a holding says which account reads its wallet. */
type Placed = Pick<Holding, "accountId" | "onchain" | "archived" | "stoppedCountingOn">;

/** Not counted because no account read its wallet any more (`Holding.stoppedCountingOn`): it comes
 *  back when its wallet is read again. */
export const stoppedUnread = (h: Pick<Holding, "archived" | "stoppedCountingOn">): boolean =>
  h.archived === true && h.stoppedCountingOn !== undefined;

/**
 * Which account reads each wallet: among the accounts (not archived) with the same well-formed
 * address, the one that already has wallet holdings (so a second set is never made), then one whose
 * holdings come back when it is read again, then the smallest id. The same choice on every device,
 * in every tab, and after every reload.
 */
export function walletReaders(accounts: readonly Account[], holdings: readonly Placed[]): WalletReaders {
  const rank = new Map<string, number>();
  for (const h of holdings) {
    if (!h.onchain || !h.accountId) continue;
    const r = !h.archived ? 2 : stoppedUnread(h) ? 1 : 0;
    if (r > (rank.get(h.accountId) ?? 0)) rank.set(h.accountId, r);
  }
  const groups = new Map<string, Account[]>();
  for (const a of accounts) {
    const k = a.archived ? null : walletKey(a.wallet);
    if (k) groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const out: WalletReaders = { readers: [], shadowed: [] };
  for (const group of groups.values()) {
    const [reader, ...rest] = [...group].sort(
      (x, y) => (rank.get(y.id) ?? 0) - (rank.get(x.id) ?? 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
    out.readers.push(reader!);
    for (const account of rest) out.shadowed.push({ account, reader: reader! });
  }
  return out;
}

/** The accounts whose wallet is read (see `walletReaders`). */
export const walletAccounts = (accounts: readonly Account[], holdings: readonly Placed[]): Account[] =>
  walletReaders(accounts, holdings).readers;

/** The other accounts (not archived, not `exceptId`) whose wallet is `key`. */
export const accountsWithWallet = (accounts: readonly Account[], key: string, exceptId?: string): Account[] =>
  accounts.filter((a) => a.id !== exceptId && !a.archived && walletKey(a.wallet) === key);

/** Is wallet holding `h` read by one of `readers` (`walletAccounts`): its own account, with a
 *  wallet of the holding's kind (Solana or EVM)? One that isn't keeps its last value, and the
 *  screens ask what to do with it (BUG-21, domain/wallet-watch). */
export const walletReadsHolding = (readers: readonly Account[], h: Pick<Holding, "accountId" | "onchain" | "archived">): boolean =>
  !h.archived && h.onchain !== undefined && readers.some((a) => a.id === h.accountId && a.wallet?.chain === linkFamily(h.onchain!));

/** The account that reads wallet `key` among `accounts`, if any (see `walletReaders`). */
export const readerOf = (
  accounts: readonly Account[],
  holdings: readonly Placed[],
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

/** The sources a read answers for. A source that failed means "unknown". One that answered and
 *  lists a position with nothing in it means it is empty: its value is 0. One that answered without
 *  the position leaves it open (closed, or a partial answer), so the owner is asked (BUG-34). The
 *  services build their keys with these, so the two sides can't drift apart. */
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

/** A short mark of a wallet, noted on each value read from it (`HoldingEvent.readFrom`): two holdings
 *  with the same one were read from the same wallet. Undefined for an address that isn't one. */
export function walletTag(w: Wallet | undefined): string | undefined {
  const k = walletKey(w);
  return k === null ? undefined : hash53(k);
}

/** The wallet (`walletTag`) a holding's last wallet value came from; undefined when that isn't noted.
 *  A reading corrected by hand still says it, and one of an older copy of the app still says that it
 *  isn't known: the wallet of the value before it may be another one. */
export const walletReadFrom = (events: readonly HoldingEvent[]): string | undefined =>
  latestValuation(events.filter((e) => e.readFrom !== undefined || isWalletReading(e)))?.readFrom;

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
  /** Part of it wasn't found (the wallet's own SOL account, only its wrapped SOL): a value lower
   *  than the last one is in doubt, like a position that isn't listed. */
  partial?: boolean;
}

export interface WalletRead {
  accountId: string;
  positions: WalletPosition[];
  /** Sources that answered for this wallet: positions from them are believed. */
  answered: Set<string>;
  /** Sources that answered with everything readable: only for these is a position that isn't there
   *  really not listed. A source with an unreadable row answered, but its list can't be trusted to
   *  be complete. */
  complete: Set<string>;
  /** Positions (their `linkKey`s) a source did list, with nothing in them, and that aren't in
   *  `positions`: a deposit withdrawn, a loan closed. These are worth 0. */
  empty: Set<string>;
  /** Plain-language problems ("Kamino unavailable"). */
  problems: string[];
}

export const emptyRead = (accountId: string): WalletRead => ({ accountId, positions: [], answered: new Set(), complete: new Set(), empty: new Set(), problems: [] });

export interface WalletPlan {
  /** The refresh's day: the store checks each value's record against storage for it. */
  date: string;
  create: Holding[];
  valuations: HoldingEvent[];
  /** Holdings whose value is already what the wallet holds: nothing written for them. */
  unchanged: string[];
  /** Holdings whose value wasn't written this time, and why: `id` when it is about a holding
   *  (not one that would be added). `unlisted`: its source answered without it, so the owner is
   *  asked whether it is gone. */
  skipped: { name: string; reason: string; id?: string; unlisted?: boolean }[];
  /** Holdings this read takes from a value to 0, or from the 0 the owner's "it's gone" gave them back
   *  to a value: said on the screen, as money leaves or enters net worth. Not a token another
   *  position counts (`notes` says that one). */
  moved?: { id: string; name: string; was: number; now: number }[];
  /** Holdings no longer counted because their wallet wasn't read (`stoppedUnread`) that this read
   *  found again: they count again, with `value`: the one found, or (`typed`) one entered by hand that
   *  a refresh doesn't write over. */
  resume?: { id: string; name: string; value: number; typed?: true }[];
  /** Things worth a look that didn't stop anything (money that may count twice, a value that
   *  stopped updating or can't show). */
  notes: { name: string; reason: string }[];
}

/** A value as written (always to the cent); prices in notes use the services' finer format. */
export const usd = (v: number): string => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** A value a wallet can really hold, to the cent. */
const plausible = (v: number): boolean => Number.isFinite(roundCents(v)) && Math.abs(roundCents(v)) < MAX_PLAUSIBLE_USD;

/** The id of the holding for a wallet position: the same on every device and tab, so two
 *  refreshes that both find a new position (here and on another device before a sync, or in two
 *  tabs) write ONE holding, not two. */
export const walletHoldingId = (accountId: string, link: OnchainLink): string => `${WALLET_HOLDING_PREFIX}${accountId}-${hash53(linkKey(link))}`;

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

/** The owner said to keep the holding at its last value for this reason, and it still stands: no
 *  value was read since, and it wasn't also called gone later (on another device, say). */
export function keptAs(why: "unread" | "unlisted", events: readonly HoldingEvent[]): boolean {
  const marks = events.filter(isWalletReading);
  const last = latestValuation(marks);
  return walletAnswerOf(last) === why && !marks.some((e) => walletAnswerOf(e) === "gone" && (e.createdAt ?? "") > (last!.createdAt ?? ""));
}

/** Does a holding no account reads need the owner's word: it counts for something, and they didn't
 *  say to keep it? */
export const asksUnread = (events: readonly HoldingEvent[]): boolean =>
  Math.abs(currentHoldingValue([...events]) ?? 0) >= ASK_USD && !keptAs("unread", events);

/** The start of a receipt token's 0 ("counted in Jupiter Earn USDC"). */
export const COUNTED_IN = "counted in ";
/** Why a position its source answered without keeps its value (BUG-34). */
const UNLISTED = "wasn't found in the wallet, so its last value still counts until you say it's gone";

/** The account's holdings that count again with this read (`Holding.stoppedCountingOn`): the wallet
 *  has them, worth at least DUST_USD, and nothing says the money may be counted already. One that
 *  is still another's receipt, or has no price, stays out; the last two are reported. */
function comingBack(
  mine: readonly Holding[],
  active: ReadonlyMap<string, Holding>,
  found: ReadonlyMap<string, WalletPosition>,
  read: WalletRead,
  plan: WalletPlan,
  unsettled: (x: Holding) => string | undefined,
  typedValue: (h: Holding) => number | undefined,
): Holding[] {
  const back = new Map<string, Holding>();
  const candidates = mine.filter((h) => stoppedUnread(h) && read.answered.has(sourceOf(h.onchain!)) && found.has(linkKey(h.onchain!)));
  // Positions before tokens: a token one of them holds as its receipt is counted there.
  const isToken = (h: Holding): boolean => h.onchain!.kind === "token" || h.onchain!.kind === "evm-token";
  for (const h of [...candidates].sort((a, b) => Number(isToken(a)) - Number(isToken(b)) || (a.id < b.id ? -1 : 1))) {
    const k = linkKey(h.onchain!);
    const p = found.get(k)!;
    if (active.has(k) || back.has(k)) continue; // counted by another holding of the same position
    const counts = (key: string): boolean => active.has(key) || back.has(key);
    if ([...found].some(([key, x]) => counts(key) && !BUILT_IN.has(k) && x.receipts?.includes(k))) continue;
    if (p.valueUsd === null || !Number.isFinite(p.valueUsd)) {
      plan.skipped.push({ name: h.name, reason: `doesn't count again yet: no price for ${p.missingPrice ?? p.detail}` });
      continue;
    }
    if (Math.abs(p.valueUsd) < DUST_USD || !plausible(p.valueUsd)) continue;
    const unread = receiptParents(p.link, [...active.values(), ...back.values()]).map(unsettled).find((x) => x !== undefined);
    if (unread !== undefined) {
      plan.skipped.push({ name: h.name, reason: `doesn't count again yet: ${unread}, and this may be a token it already counts` });
      continue;
    }
    const typed = typedValue(h);
    plan.resume!.push({ id: h.id, name: h.name, value: typed ?? roundCents(p.valueUsd), ...(typed === undefined ? {} : { typed: true as const }) });
    back.set(k, { ...h, archived: undefined, stoppedCountingOn: undefined });
  }
  return [...back.values()];
}

/**
 * From what each wallet read found, the writes: a holding for each new position worth at least
 * DUST_USD, today's value for each existing one, and 0 for one its source lists with nothing in it.
 * One its source answered without keeps its last value and is reported (`unlisted`), for the owner
 * to say whether it is gone (BUG-34); below ASK_USD it goes to 0 unasked. Only a source that
 * answered is believed, for values as much as for zeros. A
 * holding the user stopped tracking (archived) is left alone, unless it was stopped because its
 * wallet wasn't read any more and this read found it again (`resume`), and so is a value the user
 * entered for today by hand. With `onlyHoldings`, nothing is created and only those holdings are touched
 * (a refresh after one holding's records changed), together with the holdings linked to them as
 * a position and a token it could count, in either direction (`refreshTargets`). A full refresh
 * also points out an account whose wallet another account reads. Wallet holdings no account reads
 * are said on the screens without a refresh (domain/wallet-watch, BUG-21).
 *
 * A token another position already counts (an Aave deposit token, a Jupiter Earn share) is never
 * valued twice: its holding is set to 0 once that position has a holding, and it is neither
 * valued nor added while a tracked position that could count it can't be read, or wasn't listed and
 * still counts at its last value (it can't be told apart from a plain token then). A position that was read settles its receipt even when the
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
  const plan: WalletPlan = { date, create: [], valuations: [], unchanged: [], skipped: [], notes: [], moved: [], resume: [] };
  const only = onlyHoldings && new Set(refreshTargets(holdings.filter((h) => onlyHoldings.has(h.id)), holdings).map((h) => h.id));
  const eventsOf = (id: string): HoldingEvent[] => [...(eventsByHolding.get(id) ?? [])];
  /** What the holding counts for now, 0 when it shows no value. */
  const shown = (h: Holding): number => currentHoldingValue(eventsOf(h.id)) ?? 0;
  /** Already showing 0 (its value is 0, or its buys and sells net to nothing): a 0 isn't written
   *  again, so an empty balance doesn't add a value every day. */
  const settledAtZero = (h: Holding): boolean => {
    const events = eventsOf(h.id);
    return (currentHoldingValue(events) === 0 && !overtakenReading(events, date)) || isClosed(events);
  };
  /** What counts for a holding instead of a value read now, when a refresh leaves that alone. */
  const typedValue = (h: Holding): number | undefined => ("reason" in refreshTarget(eventsOf(h.id), h.id, date, true) ? shown(h) : undefined);
  /** Write today's value; false when it isn't written (and why is reported, or it is the value
   *  already shown). */
  const value = (h: Holding, amount: number, detail: string): boolean => {
    const events = eventsOf(h.id);
    const slot = refreshTarget(events, h.id, date, true);
    if ("reason" in slot) {
      plan.skipped.push({ name: h.name, reason: slot.reason, id: h.id });
      return false;
    }
    if (!plausible(amount)) {
      plan.skipped.push({ name: h.name, reason: `implausible value for ${detail}`, id: h.id });
      return false;
    }
    const rounded = roundCents(amount);
    const readFrom = walletTag(readable.get(h.accountId!)?.wallet);
    // The same amount from another wallet than the last one is a new reading: it is other money.
    if (readAlready(events, rounded, date) && walletReadFrom(events) === readFrom) {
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
      ...(readFrom === undefined ? {} : { readFrom }),
    });
    const was = roundCents(currentHoldingValue(events) ?? 0);
    const emptied = rounded === 0 && was !== 0 && !detail.startsWith(COUNTED_IN);
    const again = was === 0 && rounded !== 0 && walletAnswerOf(latestValuation(events)) === "gone";
    if (emptied || again) plan.moved!.push({ id: h.id, name: h.name, was, now: rounded });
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
    // Solana and EVM) can't be read by this wallet: left alone here, and said on the screens.
    const family = account.wallet!.chain;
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
        plan.skipped.push({ name: extra.name, reason: `is a second holding for the same wallet position as ${keep.name}: stop tracking one of them`, id: extra.id });
      }
    }
    const found = new Map<string, WalletPosition>();
    for (const p of read.positions) if (!found.has(linkKey(p.link))) found.set(linkKey(p.link), p);
    /** Its source answered completely, and neither has it nor lists it as empty, or found only a part
     *  of it (`partial`): what would go from its value, when that is worth a question. The last
     *  value stays then, until the owner says it is gone. */
    const heldBack = (h: Holding): boolean => {
      const k = linkKey(h.onchain!);
      const p = found.get(k);
      if (!read.complete.has(sourceOf(h.onchain!)) || read.empty.has(k)) return false;
      if (p) return p.partial === true && shown(h) - (p.valueUsd ?? 0) >= ASK_USD;
      return Math.abs(shown(h)) >= ASK_USD;
    };
    /** Left at its last value and reported, unless the owner said to keep it and nothing has been
     *  read of it since. */
    const ask = (h: Holding): void => {
      if (!keptAs("unlisted", eventsOf(h.id))) plan.skipped.push({ name: h.name, reason: UNLISTED, id: h.id, unlisted: true });
    };
    /** Why a token this position may hold as its receipt can't be told apart from a plain balance:
     *  the position wasn't read, or wasn't found and still counts. */
    const unsettled = (x: Holding): string | undefined =>
      heldBack(x) ? `${x.name} wasn't found in the wallet and still counts at its last value` : !read.complete.has(sourceOf(x.onchain!)) ? `${x.name} couldn't be read this time` : undefined;
    if (!only) for (const h of comingBack(mine, active, found, read, plan, unsettled, typedValue)) active.set(linkKey(h.onchain!), h);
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
        const unread = receiptParents(p.link, [...active.values()]).map(unsettled).find((x) => x !== undefined);
        if (unread !== undefined) {
          const why = `${unread}, and this may be a token it already counts`;
          plan.skipped.push(h ? { name: h.name, reason: `not valued: ${why}; value left as it was`, id: h.id } : { name: newName, reason: `not added yet: ${why}` });
          continue;
        }
      }
      if (h && heldBack(h)) {
        ask(h);
        continue;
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
    // Positions the read has nothing for: 0 when their source lists them as empty, or answered
    // completely without them and next to nothing is at stake (once: not again while the value is
    // already 0, or the recorded buys and sells already net to nothing). Otherwise the value stays,
    // and the reason is reported, so neither a failed source nor an unreadable row nor a partial
    // answer ever zeroes anything.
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
      if (heldBack(h)) {
        const parent = receipts.get(k);
        // The token's account is gone, and a position that was read says it holds that token: the
        // money is counted there.
        if (parent && read.answered.has(sourceOf(parent.link))) counted.push({ h, parent });
        else ask(h);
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
        if (value(h, 0, `${COUNTED_IN}${parentHolding.name}`)) {
          plan.notes.push({ name: h.name, reason: `is a token ${parentHolding.name} already counts, so it's set to 0 here. Stop tracking it` });
        }
      } else {
        plan.skipped.push({ name: h.name, reason: `is already counted in ${parent.name}, so it isn't valued on its own: stop tracking it`, id: h.id });
      }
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
      // Its holdings that still count are said on the screens, with what to do (domain/wallet-watch).
      if (holdings.some((h) => h.accountId === account.id && h.onchain && !h.archived && asksUnread(eventsOf(h.id)))) continue;
      // From this one: the other, no longer the reader, would hand the wallet to this account, whose values
      // can be from the wallet it had before (a merge can bring that) and would be written over.
      plan.notes.push({
        name: account.name,
        reason: `has the same wallet address as ${reader.name}, which is the one read. Remove the address from ${account.name}: wallet holdings in both would count the same money twice`,
      });
    }
  }
  return plan;
}
