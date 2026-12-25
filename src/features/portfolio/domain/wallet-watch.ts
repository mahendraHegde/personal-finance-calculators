// Wallet holdings whose money is in doubt, and what the owner's answers write. Two cases:
// - no account reads the holding any more (BUG-21): the address was removed or changed to one of the
//   other kind, the account was archived, or another account has the same address. Worked out from
//   the accounts and holdings, so every screen and device sees it without a refresh;
// - the wallet was read and didn't list the position (BUG-34): only the device that read it knows,
//   so it keeps that itself (ui/price-news).
// Until the owner answers, the last value stays in net worth. Pure: the screens ask, and the store
// writes the answer (`PortfolioStore.answerWallet`).
//
// In both cases another holding may count the same money. Whenever two holdings of one position count
// and one of them isn't read, or wasn't found, the owner is asked, unless they were shown exactly these
// two and kept both. The answer names the holdings it was given beside (`HoldingEvent.keptWith`), as
// the times of reads and answers don't say what someone saw. Two holdings read from different wallets
// (`HoldingEvent.readFrom`) hold different money: SOL is in every wallet.

import type { Account, Holding, HoldingEvent } from "../model/types";
import { currentHoldingValue, latestValuation } from "./holdings";
import { isKeptMark, isWalletReading, WALLET_ANSWER_NOTE, type WalletAnswer, walletAnswerId, walletAnswerOf } from "./marks";
import { ASK_USD, asksUnread, keptAs, linkFamily, linkKey, stoppedUnread, walletHoldingId, walletKey, walletReaders, walletReadFrom, walletReadsHolding, walletTag } from "./wallets";

/** Why no account reads a wallet holding. */
export type UnreadWhy =
  /** Its account is archived. */
  | "archived"
  /** Its account has no wallet address. */
  | "no-address"
  /** Its account's address isn't a well-formed one. */
  | "bad-address"
  /** It has no account, or one that is gone. */
  | "no-account"
  /** Its account's address is of the other kind now (Solana or EVM). */
  | "other-kind"
  /** Another account has the same address, and is the one that is read. */
  | "other-account"
  /** Its account has another holding of the same position, and that one is read. */
  | "second"
  /** Its value is from another wallet than the one its account has now, as the address was changed since.
   *  Only when another holding counts that money: the next read settles the rest. */
  | "earlier"
  /** The same, but it isn't known: an older copy of the app saved it last, which doesn't note the wallet. */
  | "unsure"
  /** A loan that was found in another wallet since, while its account's wallet couldn't be read for it. */
  | "moved";

/** Another holding that counts for the same position. */
export interface Twin {
  holding: Holding;
  account?: Account;
  /** What it counts for, in its currency. */
  value: number;
  /** It is the same money: read from the same wallet. False when it isn't known from which wallet one
   *  of the two was read (`HoldingEvent.readFrom`), so it may be. */
  same: boolean;
}

export interface UnreadHolding {
  holding: Holding;
  why: UnreadWhy;
  account?: Account;
  /** The account that reads the wallet it was read from, when another one does. When that wallet isn't
   *  noted: the one that has the address its archived account names. */
  reader?: Account;
  /** What it counts for, in the holding's currency. */
  value: number;
  /** The date of the last value before the owner kept it. */
  valueOn: string;
  /** The other holdings that count for the same position, so the money is in net worth twice, or may
   *  be: the ones that surely are first. */
  twins: Twin[];
  /** The owner said to keep it, beside every one of `twins`, and nothing changed since. */
  kept: boolean;
}

/** Is the account's wallet read for it, so that the next refresh gives it a new value? */
export const isStillRead = (why: UnreadWhy): boolean => why === "earlier" || why === "unsure" || why === "moved";

type Events = ReadonlyMap<string, readonly HoldingEvent[]>;

/** The date of the last value that wasn't written by the owner's "keep it". */
const lastValueOn = (events: readonly HoldingEvent[]): string =>
  (latestValuation(events.filter((e) => !isKeptMark(e))) ?? latestValuation(events))?.date ?? "";

const byId = <T extends { id: string }>(list: readonly T[]): Map<string, T> => new Map(list.map((x) => [x.id, x]));

function whyUnread(h: Holding, account: Account | undefined, readers: readonly Account[]): UnreadWhy {
  if (!account) return "no-account";
  if (account.archived) return "archived";
  if (!account.wallet?.address?.trim()) return "no-address";
  if (walletKey(account.wallet) === null) return "bad-address";
  if (account.wallet.chain !== linkFamily(h.onchain!)) return "other-kind";
  return readers.includes(account) ? "second" : "other-account";
}

/** A wallet holding that counts for something (ASK_USD or more, either side of 0), and what is known
 *  of its value. */
interface Counted {
  holding: Holding;
  /** Its position (`linkKey`). */
  key: string;
  account?: Account;
  events: HoldingEvent[];
  /** When its last wallet value was read or answered ("" when never). */
  lastAt: string;
  value: number;
  /** Its account's wallet is read for it. */
  reads: boolean;
  /** The owner's answer about it, when no value was read since. */
  answer?: WalletAnswer;
  /** The wallet its value was read from (`walletTag`), when known. */
  from?: string;
  /** Read, but its value isn't from its account's wallet as that is now. */
  behind?: "earlier" | "unsure" | "moved";
  /** With an unknown `from`: the wallets that its values before were read from, without the present one. */
  had?: ReadonlySet<string>;
  /** This device read its wallet and didn't find it, and nothing was read or answered since. */
  missing?: Missing;
  /** The holdings the owner saw beside it when they kept it, by id. */
  keptWith: ReadonlySet<string>;
}

/** The holdings named in the owner's last answer, when no value was read since. Not the ones of an answer
 *  before it: one that still counted was shown again, so one that wasn't had stopped. */
const shownBeside = (own: readonly HoldingEvent[]): readonly string[] => latestValuation(own.filter(isWalletReading))?.keptWith ?? [];

/** The wallet holdings that count, by id, in the holdings' order, without the ones nothing can be asked
 *  about: read, not missed here, and the only holding of their position. `missing`: see `unlistedHoldings`. */
function countedHoldings(accounts: readonly Account[], holdings: readonly Holding[], events: Events, readers: readonly Account[], missing?: MissingList): Map<string, Counted> {
  const out = new Map<string, Counted>();
  const tracked = holdings.filter((h) => h.onchain && !h.archived);
  if (tracked.length === 0) return out;
  const accountOf = byId(accounts);
  // Of two holdings of one position in one account, only one is read, as `planWalletRefresh` picks it.
  const place = (h: Holding): string => `${h.accountId ?? ""}|${linkKey(h.onchain!)}`;
  const first = new Map<string, string>();
  const ofKey = new Map<string, number>();
  for (const h of tracked) ofKey.set(linkKey(h.onchain!), (ofKey.get(linkKey(h.onchain!)) ?? 0) + 1);
  for (const h of tracked) if (!first.has(place(h)) || h.id === walletHoldingId(h.accountId ?? "", h.onchain!)) first.set(place(h), h.id);
  for (const holding of tracked) {
    const key = linkKey(holding.onchain!);
    const account = holding.accountId === undefined ? undefined : accountOf.get(holding.accountId);
    const reads = walletReadsHolding(readers, holding) && first.get(place(holding)) === holding.id;
    const m = reads && missing && Object.prototype.hasOwnProperty.call(missing, holding.id) ? missing[holding.id]! : undefined;
    if (reads && !m && ofKey.get(key) === 1) continue;
    const own = [...(events.get(holding.id) ?? [])];
    const value = currentHoldingValue(own) ?? 0;
    if (Math.abs(value) < ASK_USD) continue;
    const last = latestValuation(own.filter(isWalletReading));
    const answer = walletAnswerOf(last);
    const lastAt = last?.createdAt ?? "";
    const now = reads ? walletTag(account!.wallet) : undefined;
    const from = walletReadFrom(own);
    // An older copy of the app doesn't note the wallet. When the last one noted is the one its account
    // has now, that copy most likely read it too, so nothing is asked. Not by when the account was edited:
    // a new name is an edit too. It isn't sure, so `from` stays unknown.
    const noted = reads && from === undefined ? own.filter((e) => e.readFrom !== undefined) : [];
    const unsure = reads && from === undefined && (answer === "unread" || (latestValuation(noted)?.readFrom ?? now) !== now);
    const had = noted.map((e) => e.readFrom!).filter((w) => w !== now);
    out.set(holding.id, {
      holding,
      key,
      ...(account ? { account } : {}),
      events: own,
      lastAt,
      value,
      reads,
      ...(answer ? { answer } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(unsure ? { behind: "unsure" as const } : reads && from !== undefined && from !== now ? { behind: "earlier" as const } : {}),
      ...(had.length > 0 ? { had: new Set(had) } : {}),
      ...(m && !keptAs("unlisted", own) && lastAt <= m.at ? { missing: m } : {}),
      keptWith: new Set(shownBeside(own)),
    });
  }
  // An older copy of the app read `c` last, and another holding's value is from a wallet that `c` had
  // before. Had that copy known of the change, it would have read both, and noted neither.
  for (const c of out.values()) {
    if (c.reads && !c.behind && c.had && [...out.values()].some((o) => o !== c && o.key === c.key && o.from !== undefined && c.had!.has(o.from))) c.behind = "unsure";
  }
  // One loan that two wallets had: the one found last has it now.
  for (const c of out.values()) {
    if (!movable(c) || !c.reads || c.behind || wasUnlisted(c)) continue;
    const at = c.answer ? "" : c.lastAt;
    if ([...out.values()].some((o) => o !== c && o.key === c.key && isFresh(o) && o.lastAt > at)) c.behind = "moved";
  }
  return out;
}

/** A Jupiter loan is one position in whatever wallet it is, as it can be sent to another. */
const movable = (c: Counted): boolean => c.holding.onchain!.kind === "jupiter-borrow";

/** Its value is what its account's wallet held when it was last read, and no answer stands instead. */
const isFresh = (c: Counted): boolean => c.reads && !c.behind && c.answer === undefined && !c.missing;

/** Its account's wallet is read for it and didn't list it, as far as this device or the owner's last
 *  answer says. */
const wasUnlisted = (c: Counted): boolean => c.reads && (c.missing !== undefined || c.answer === "unlisted" || c.answer === "gone");

/** The holdings that count for the same position as `c`. Not when both are read (then they are of two
 *  wallets, as one account reads each), and not one surely read from another wallet. */
function twinsOf(c: Counted, counted: ReadonlyMap<string, Counted>): Twin[] {
  const out: Twin[] = [];
  for (const o of counted.values()) {
    if (o === c || o.key !== c.key || (isFresh(c) && isFresh(o))) continue;
    const same = movable(c) || (c.from !== undefined && c.from === o.from);
    if (!same && c.from !== undefined && o.from !== undefined) continue;
    out.push({ holding: o.holding, ...(o.account ? { account: o.account } : {}), value: o.value, same });
  }
  return out.sort((a, b) => Number(b.same) - Number(a.same) || Math.abs(b.value) - Math.abs(a.value) || (a.holding.id < b.holding.id ? -1 : 1));
}

/** Were these two shown together, and both kept? */
const keptTogether = (a: Counted, b: Counted): boolean => a.keptWith.has(b.holding.id) || b.keptWith.has(a.holding.id);

/** The wallet holdings that count for something (ASK_USD or more, either side of 0) and that no
 *  account reads, in the holdings' order; and the ones that are read, but whose value isn't from the
 *  wallet as it is now, while another holding counts it too. `missing`: see `unlistedHoldings`, which asks about
 *  those. */
export function unreadHoldings(accounts: readonly Account[], holdings: readonly Holding[], events: Events, missing?: MissingList): UnreadHolding[] {
  const { readers } = walletReaders(accounts, holdings);
  const counted = countedHoldings(accounts, holdings, events, readers, missing);
  return [...counted.values()].flatMap((c): UnreadHolding[] => {
    if (c.reads && (!c.behind || wasUnlisted(c))) return [];
    const { holding, account } = c;
    const twins = twinsOf(c, counted);
    const open = twins.filter((t) => !keptTogether(c, counted.get(t.holding.id)!));
    // Read, but not yet from the wallet as it is now: asked about only when nothing else asks about the two.
    const asks = (o: Counted): boolean => !o.reads || wasUnlisted(o) || (o.behind !== undefined && o.holding.id < holding.id);
    if (c.reads && open.every((t) => asks(counted.get(t.holding.id)!))) return [];
    const why = c.behind ?? whyUnread(holding, account, readers);
    // The wallet its value is from. When that isn't noted: of an archived account, the one it still names.
    const own = why === "archived" || why === "other-account" ? walletTag(account!.wallet) : undefined;
    const wallet = c.reads ? undefined : why === "other-account" ? own : (c.from ?? own);
    const reader = wallet === undefined ? undefined : readers.find((a) => a !== account && walletTag(a.wallet) === wallet);
    return [
      {
        holding,
        why,
        ...(account ? { account } : {}),
        ...(reader ? { reader } : {}),
        value: c.value,
        valueOn: lastValueOn(c.events),
        twins,
        kept: !c.reads && !asksUnread(c.events) && open.length === 0,
      },
    ];
  });
}

/** The holdings to ask about before `after` is saved over the stored copy of that account: the ones
 *  no account reads from then on, in this account or in another one that had the same address. One
 *  the owner kept is asked about again only when the reason is a new one. */
export function unreadBy(after: Account, accounts: readonly Account[], holdings: readonly Holding[], events: Events, missing?: MissingList): UnreadHolding[] {
  const before = new Map(unreadHoldings(accounts, holdings, events, missing).map((u) => [u.holding.id, u]));
  const next = accounts.map((a) => (a.id === after.id ? after : a));
  return unreadHoldings(next, holdings, events, missing).filter((u) => {
    const was = before.get(u.holding.id);
    return was === undefined || was.why !== u.why;
  });
}

/** The holdings that stopped counting because nothing read them, and that an account reads again once
 *  `after` is saved. They count again only with a refresh that finds them, so the screen says that. */
export function readAgainBy(after: Account, accounts: readonly Account[], holdings: readonly Holding[]): Holding[] {
  const stopped = holdings.filter(stoppedUnread);
  if (stopped.length === 0) return [];
  const before = walletReaders(accounts, holdings).readers;
  const next = walletReaders(accounts.map((a) => (a.id === after.id ? after : a)), holdings).readers;
  return stopped.filter((h) => !walletReadsHolding(before, countAgain(h)) && walletReadsHolding(next, countAgain(h)));
}

/** What this device knows of a position the wallet didn't list. */
export interface Missing {
  /** The first day it wasn't listed. */
  since: string;
  /** The last refresh here that found it missing (ISO). */
  at: string;
}

type MissingList = Readonly<Record<string, Missing>>;

export interface UnlistedHolding {
  holding: Holding;
  account?: Account;
  value: number;
  /** The date of its last value. */
  valueOn: string;
  /** The day it wasn't found (on a device that doesn't know it: of the owner's answer). */
  since: string;
  /** The other holdings that count for the same position, as in `UnreadHolding`. */
  twins: Twin[];
  /** The accounts of the other holdings here that count the same position, from whatever wallet: where the
   *  owner can look when they sent it to another account. */
  others: Account[];
  /** Its value is from another wallet than the one that was read, as its account's address was changed
   *  since ("unsure": that isn't known). It may still be in that one. */
  behind?: "earlier" | "unsure";
  /** The owner answered already, and one of `twins` counts that they weren't shown then. */
  again: boolean;
}

/** The holdings the owner has to say about: their wallet was read and didn't list them, and they
 *  still count. Not one that was read or answered since, here or on another device, unless another
 *  holding of the same position counts that they weren't shown (on any device), and not one no
 *  account reads any more (`unreadHoldings` asks about that one). */
export function unlistedHoldings(missing: MissingList | undefined, accounts: readonly Account[], holdings: readonly Holding[], events: Events): UnlistedHolding[] {
  const { readers } = walletReaders(accounts, holdings);
  const counted = countedHoldings(accounts, holdings, events, readers, missing);
  return [...counted.values()].flatMap((c): UnlistedHolding[] => {
    if (!wasUnlisted(c)) return [];
    const twins = twinsOf(c, counted);
    if (!c.missing && twins.every((t) => keptTogether(c, counted.get(t.holding.id)!))) return [];
    const valueOn = lastValueOn(c.events);
    const since = c.missing?.since ?? latestValuation(c.events)!.date;
    return [
      {
        holding: c.holding,
        ...(c.account ? { account: c.account } : {}),
        value: c.value,
        valueOn,
        since: later(since, valueOn),
        twins,
        others: [...counted.values()].flatMap((o) => (o.key === c.key && o.account && o.account !== c.account ? [o.account] : [])),
        ...(c.behind === "earlier" || c.behind === "unsure" ? { behind: c.behind } : {}),
        again: !c.missing,
      },
    ];
  });
}

/** The holdings that count for the same position as a stopped one, if it counted again too: said
 *  before it does, as the money would then be, or may be, in net worth twice. */
export function twinsIfCounted(h: Holding, accounts: readonly Account[], holdings: readonly Holding[], events: Events, missing?: MissingList): Twin[] {
  const next = holdings.map((x) => (x.id === h.id ? countAgain(x) : x));
  const counted = countedHoldings(accounts, next, events, walletReaders(accounts, next).readers, missing);
  const c = counted.get(h.id);
  return c ? twinsOf(c, counted) : [];
}

// -- the owner's answers -----------------------------------------------------

const later = (a: string, b: string): string => (a > b ? a : b);

/** "Stop counting" a holding no account reads: out of the totals from `day`, with its records kept.
 *  It counts again when its wallet is read again (`planWalletRefresh`), or by `countAgain`. */
export const stopCounting = (h: Holding, day: string): Holding => ({ ...h, archived: true, stoppedCountingOn: day });

/** Back in the totals, whether it was stopped by hand or because it wasn't read. */
export const countAgain = (h: Holding): Holding => ({ ...h, archived: undefined, stoppedCountingOn: undefined });

/** The time of an answer: now, or just after the value it is about, which another device's clock can
 *  have put a little ahead. Behind it, the answer wouldn't count. */
function answeredAt(events: readonly HoldingEvent[], nowIso: string): string {
  const last = latestValuation(events)?.createdAt ?? "";
  const next = last < nowIso ? NaN : Date.parse(last) + 1;
  return Number.isNaN(next) ? nowIso : new Date(next).toISOString();
}

/** The record of an answer. It carries on which wallet the value was read from. */
const answered = (h: Holding, answer: WalletAnswer, date: string, amount: number, nowIso: string, events: readonly HoldingEvent[], beside: Iterable<string> = []): HoldingEvent => {
  const readFrom = walletReadFrom(events);
  const keptWith = [...new Set(beside)].sort();
  return {
    id: walletAnswerId(answer, h.id, date),
    holdingId: h.id,
    date,
    type: "valuation",
    amount,
    note: WALLET_ANSWER_NOTE[answer],
    createdAt: answeredAt(events, nowIso),
    ...(readFrom === undefined ? {} : { readFrom }),
    ...(keptWith.length === 0 ? {} : { keptWith }),
  };
};

/** "Keep it at this value": the value it shows, stored once more on `day`, with the holdings of the same
 *  position that were shown beside it (`beside`, ids). Null when it shows no value. */
export function keepValue(h: Holding, events: readonly HoldingEvent[], why: "unread" | "unlisted", day: string, nowIso: string, beside: Iterable<string> = []): HoldingEvent | null {
  const value = currentHoldingValue([...events]);
  // Not before the latest value (another device's date can be a day ahead): that one would hide it.
  return value === null ? null : answered(h, why, later(day, latestValuation(events)!.date), value, nowIso, events, beside);
}

/** "It's gone": 0 from `since`, the day the wallet didn't list it, and not before its last value. */
export const goneValue = (h: Holding, events: readonly HoldingEvent[], since: string, nowIso: string): HoldingEvent =>
  answered(h, "gone", later(since, latestValuation(events)?.date ?? since), 0, nowIso, events);

/** The owner counts `id` again, and saw the holdings of `beside` (ids) that count the same position. The
 *  ones they had kept are kept once more, now beside `id`: a new record, so a merge has nothing to ask. */
export function keptBeside(id: string, beside: readonly string[], holdings: readonly Holding[], events: Events, day: string, nowIso: string): HoldingEvent[] {
  return holdings.flatMap((t): HoldingEvent[] => {
    if (!beside.includes(t.id) || t.archived) return [];
    const own = events.get(t.id) ?? [];
    const why = walletAnswerOf(latestValuation(own.filter(isWalletReading)));
    const kept = why === "unread" || why === "unlisted" ? keepValue(t, own, why, day, nowIso, [...shownBeside(own), id]) : null;
    return kept ? [kept] : [];
  });
}

/** What a wallet value corrected by hand keeps: which wallet it was read from, and beside what it was kept. */
export const keptWalletFields = (e: HoldingEvent | null | undefined, type: HoldingEvent["type"]): Pick<HoldingEvent, "readFrom" | "keptWith"> =>
  type !== "valuation" || !e ? {} : { ...(e.readFrom ? { readFrom: e.readFrom } : {}), ...(e.keptWith ? { keptWith: e.keptWith } : {}) };

/** The holdings among the values `recs` of a refresh that the owner had called gone, and that it found. */
export const foundAgain = (recs: readonly HoldingEvent[], events: Events): string[] =>
  recs.filter((e) => walletAnswerOf(latestValuation([...(events.get(e.holdingId) ?? [])])) === "gone").map((e) => e.holdingId);

/** The answers that are out of date once the holdings `ids` are added, or count again after they were
 *  stopped or gone: no answer from before was about these. Given back without them, to save with it. */
export function withoutPairs(events: readonly HoldingEvent[], ids: ReadonlySet<string>): HoldingEvent[] {
  if (ids.size === 0) return [];
  return events.flatMap((e): HoldingEvent[] => {
    if (!e.keptWith) return [];
    const keptWith = ids.has(e.holdingId) ? [] : e.keptWith.filter((id) => !ids.has(id));
    return keptWith.length === e.keptWith.length ? [] : [{ ...e, keptWith: keptWith.length > 0 ? keptWith : undefined }];
  });
}

/** Two devices' copies of one wallet value, before a merge compares them. The wallet an amount is from,
 *  and what it was kept beside, are true of that amount only: each copy keeps its own, so they are right
 *  for the one a merge ends with, and nobody is asked about them (`MARKS`, lib/sync/diff). Two cases say
 *  one thing in both copies:
 *  - one answer, of which one device ended a pair since (`withoutPairs`): it has ended;
 *  - one amount, written twice: what the later one says. An older copy of the app doesn't note the
 *    wallet, so then the one the other copy names. */
export function alignWalletMarks(a: HoldingEvent, b: HoldingEvent): [HoldingEvent, HoldingEvent] {
  const once = a.createdAt === b.createdAt;
  const both = (a.keptWith ?? []).filter((id) => b.keptWith?.includes(id));
  const last = (a.createdAt ?? "") > (b.createdAt ?? "") ? a : b;
  const same = a.amount === b.amount;
  const own = (e: HoldingEvent): HoldingEvent => {
    const readFrom = same ? (last.readFrom ?? a.readFrom ?? b.readFrom) : e.readFrom;
    const keptWith = once ? (both.length > 0 ? both : undefined) : same ? last.keptWith : e.keptWith;
    return readFrom === e.readFrom && keptWith === e.keptWith ? e : { ...e, readFrom, keptWith };
  };
  return [own(a), own(b)];
}

export type UnreadAnswer = "stop" | "keep";
export type UnlistedAnswer = "gone" | "keep";

/** What an answer writes, over what is stored. */
export interface WalletWrites {
  accounts?: Account[];
  holdings?: Holding[];
  holdingEvents?: HoldingEvent[];
}

/** What the owner was shown about a holding: which, and what counts for the same position. */
type Shown = Pick<UnreadHolding, "holding" | "twins">;
const shownIds = (u: Shown): string[] => u.twins.map((t) => t.holding.id);

/** The writes of one answer about the unread holdings `asked`: only for one that still counts and
 *  still isn't read (`accounts` as they will be), as another tab may have changed it meanwhile. One
 *  kept is kept beside exactly the holdings that were shown with it. */
export function unreadAnswers(
  asked: readonly Shown[],
  answer: UnreadAnswer,
  accounts: readonly Account[],
  holdings: readonly Holding[],
  events: Events,
  day: string,
  nowIso: string,
): WalletWrites {
  const { readers } = walletReaders(accounts, holdings);
  const counted = countedHoldings(accounts, holdings, events, readers);
  const out = { holdings: [] as Holding[], holdingEvents: [] as HoldingEvent[] };
  for (const u of asked) {
    const c = counted.get(u.holding.id);
    if (!c || (c.reads && !c.behind)) continue;
    // A second holding of a position its account does read has no wallet to wait for.
    if (answer === "stop") out.holdings.push(walletReadsHolding(readers, c.holding) && !c.reads ? { ...countAgain(c.holding), archived: true } : stopCounting(c.holding, day));
    else {
      const kept = keepValue(c.holding, c.events, "unread", day, nowIso, shownIds(u));
      if (kept) out.holdingEvents.push(kept);
    }
  }
  return out;
}

/** The writes of the answers about positions the wallet didn't list, by holding id. `asked` is what
 *  the owner saw: one whose value is another by now (read or answered in another tab) is left alone. */
export function unlistedAnswers(
  answers: ReadonlyMap<string, UnlistedAnswer>,
  asked: readonly (Shown & Pick<UnlistedHolding, "value" | "since">)[],
  holdings: readonly Holding[],
  events: Events,
  day: string,
  nowIso: string,
): WalletWrites {
  const stored = byId(holdings);
  const holdingEvents = asked.flatMap((u): HoldingEvent[] => {
    const { holding, value, since } = u;
    const answer = answers.get(holding.id);
    const h = stored.get(holding.id);
    const own = [...(events.get(holding.id) ?? [])];
    if (!answer || !h || h.archived || currentHoldingValue(own) !== value) return [];
    const rec = answer === "gone" ? goneValue(h, own, since, nowIso) : keepValue(h, own, "unlisted", day, nowIso, shownIds(u));
    return rec ? [rec] : [];
  });
  return { holdingEvents };
}
