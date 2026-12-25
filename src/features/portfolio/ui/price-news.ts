// What the price refreshes found, kept for the screens (B11) in browser storage, never synced (a
// refresh that finds nothing new writes nothing to the shared data): the reason a holding wasn't
// refreshed (until a later refresh reads it), when this device last read each holding, when it
// last refreshed or tried to, and what the automatic refresh did. Also when the automatic
// refresh is due, worked out here so it can be tested.

import { useSyncExternalStore } from "react";
import { PRICES } from "../../../config";
import { walletAnswerOf } from "../domain/marks";
import { isAutoMark } from "../domain/prices";
import { localDay, type RefreshFailure } from "../domain/holding-figures";
import type { Missing } from "../domain/wallet-watch";
import type { HoldingEvent } from "../model/types";
import type { WalletLine } from "./wallet-refresh";

/** Browser storage key: per device, one small record. */
export const PRICE_CHECKS_KEY = "pf-price-checks-v1";

/** What this device keeps between visits. */
export interface PriceChecks {
  /** When a refresh of every holding (the button, or the automatic one) last read at least one
   *  price or wallet here (ISO time). A refresh of one holding after its records change doesn't
   *  count: the others weren't read. */
  lastRun?: string;
  /** The day the automatic refresh last started here: it tries at most once a day. */
  lastTry?: string;
  /** Per holding, when a refresh here last read it (ISO time): a value written, or the value
   *  shown found already right. */
  checked: Record<string, string>;
  /** Per holding, why the last refresh here that tried it didn't read it, and when; dropped once
   *  a refresh reads it. */
  failed?: Record<string, RefreshFailure>;
  /** Per wallet holding its wallet was read without (BUG-34): since which day, and when last. The
   *  screens ask about it (`unlistedHoldings`); dropped once a refresh reads it. */
  missing?: Record<string, Missing>;
  /** What the last automatic refresh did, kept until it is dismissed (a note about the wallets
   *  is said once, so it must not be lost to a reload before the Investments screen is opened). */
  news?: AutoNews;
}

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isText = (v: unknown): v is string => typeof v === "string";
const isLine = (v: unknown): v is WalletLine => typeof v === "object" && v !== null && isText((v as WalletLine).name) && isText((v as WalletLine).reason);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isFailure = (v: unknown): v is RefreshFailure => typeof v === "object" && v !== null && isTime((v as RefreshFailure).at) && isText((v as RefreshFailure).reason);
const isMissing = (v: unknown): v is Missing => typeof v === "object" && v !== null && isTime((v as Missing).at) && isDay((v as Missing).since);
/** A reason is kept to this length: an error's text can be long, and the record stays small. */
const REASON_CHARS = 300;

/** A stored automatic refresh's news, or undefined when it isn't one this version wrote. */
function readNews(v: unknown): AutoNews | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const n = v as Partial<AutoNews>;
  if (!isDay(n.day) || !isCount(n.updated) || !isCount(n.unchanged) || !isCount(n.failed)) return undefined;
  if (!(n.error === null || isText(n.error))) return undefined;
  if (!Array.isArray(n.found) || !n.found.every(isText)) return undefined;
  if (!Array.isArray(n.problems) || !n.problems.every(isText) || !Array.isArray(n.notes) || !n.notes.every(isLine)) return undefined;
  return { day: n.day, updated: n.updated, unchanged: n.unchanged, failed: n.failed, error: n.error, found: n.found, problems: n.problems, notes: n.notes };
}

/** The record from browser storage; empty when absent, unreadable, malformed or blocked. */
export function loadPriceChecks(storage?: Pick<Storage, "getItem"> | null): PriceChecks {
  try {
    const raw = (storage === undefined ? globalThis.localStorage : storage)?.getItem(PRICE_CHECKS_KEY);
    if (!raw) return { checked: {} };
    const v = JSON.parse(raw) as Partial<PriceChecks>;
    const checked: Record<string, string> = {};
    if (v.checked && typeof v.checked === "object") for (const [id, at] of Object.entries(v.checked)) if (isTime(at)) checked[id] = at;
    const failed: Record<string, RefreshFailure> = {};
    if (v.failed && typeof v.failed === "object") for (const [id, f] of Object.entries(v.failed)) if (isFailure(f)) failed[id] = { at: f.at, reason: f.reason };
    const missing: Record<string, Missing> = {};
    if (v.missing && typeof v.missing === "object") for (const [id, m] of Object.entries(v.missing)) if (isMissing(m)) missing[id] = { since: m.since, at: m.at };
    const news = readNews(v.news);
    return {
      ...(isTime(v.lastRun) ? { lastRun: v.lastRun } : {}),
      ...(isDay(v.lastTry) ? { lastTry: v.lastTry } : {}),
      checked,
      ...(Object.keys(failed).length > 0 ? { failed } : {}),
      ...(Object.keys(missing).length > 0 ? { missing } : {}),
      ...(news ? { news } : {}),
    };
  } catch {
    return { checked: {} };
  }
}

export function savePriceChecks(c: PriceChecks, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    (storage === undefined ? globalThis.localStorage : storage)?.setItem(PRICE_CHECKS_KEY, JSON.stringify(c));
  } catch {
    // Storage full or blocked: the next refresh is simply tried sooner, nothing is lost.
  }
}

/** When each holding was last read by a refresh, from the shared data: the time its newest
 *  refresh value was written, on any device. The owner's answer about a wallet holding isn't a read. */
export function lastReads(events: readonly HoldingEvent[]): Map<string, string> {
  const last = new Map<string, string>();
  for (const e of events) {
    if (!e.createdAt || !isAutoMark(e) || walletAnswerOf(e) !== undefined) continue;
    const seen = last.get(e.holdingId);
    if (seen === undefined || e.createdAt > seen) last.set(e.holdingId, e.createdAt);
  }
  return last;
}

/** The automatic refresh is due when there is something to read (`live`: the holdings a refresh
 *  can value, not archived; `wallets`: a wallet is set on an account, which can bring holdings of its
 *  own), it hasn't been tried on this device today, no refresh of every holding has read anything
 *  here for `PRICES.AUTO_REFRESH_DAYS` days, and one of those holdings hasn't been read for that
 *  long, on any device (its newest refresh value) or here (`checks.checked`, which also counts a
 *  value found unchanged). With wallets and no such holding yet, the device's own last full
 *  refresh decides alone. */
export function autoRefreshDue(input: { live: readonly string[]; wallets: boolean; events: readonly HoldingEvent[]; checks: PriceChecks; now: number; today: string }): boolean {
  const { live, checks, now } = input;
  if ((live.length === 0 && !input.wallets) || checks.lastTry === input.today) return false;
  const limit = PRICES.AUTO_REFRESH_DAYS * 86_400_000;
  const old = (at: string | undefined): boolean => {
    const t = at === undefined ? NaN : Date.parse(at);
    return Number.isNaN(t) || now - t >= limit;
  };
  if (!old(checks.lastRun)) return false;
  if (live.length === 0) return true;
  const reads = lastReads(input.events);
  return live.some((id) => {
    const shared = reads.get(id);
    const here = checks.checked[id];
    return old(shared === undefined || (here !== undefined && here > shared) ? here : shared);
  });
}

/** One refresh's outcome, per holding. */
export interface RunOutcome {
  /** Read: a value written, or found already right. */
  checked: string[];
  /** Not refreshed, and why. */
  failed: Array<{ id: string; reason: string }>;
  /** Wallet holdings whose wallet was read and didn't list them: the last value stays, and the
   *  screens ask about it. */
  unlisted?: string[];
  /** The wallets answered in full (`runOutcome`): with nothing tracked to read there, a refresh
   *  of every holding still counts as this device's last one. */
  walletsRead?: boolean;
}

/** The record after a refresh at `nowIso`: each holding read is checked then and its failure
 *  dropped, each one not read gets its reason, and each one its wallet didn't list the first day that
 *  was so; a refresh of every holding (`full`) counts as the
 *  last run when it read anything. Holdings that are gone are dropped, so the record stays small. */
export function afterRun(checks: PriceChecks, run: RunOutcome, holdingIds: ReadonlySet<string>, nowIso: string, full: boolean): PriceChecks {
  const checked: Record<string, string> = {};
  for (const [id, at] of Object.entries(checks.checked)) if (holdingIds.has(id)) checked[id] = at;
  for (const id of run.checked) if (holdingIds.has(id)) checked[id] = nowIso;
  const failed: Record<string, RefreshFailure> = {};
  for (const [id, f] of Object.entries(checks.failed ?? {})) if (holdingIds.has(id)) failed[id] = f;
  for (const id of run.checked) delete failed[id];
  for (const f of run.failed) if (holdingIds.has(f.id)) failed[f.id] = { at: nowIso, reason: f.reason.slice(0, REASON_CHARS) };
  const missing: Record<string, Missing> = {};
  for (const [id, m] of Object.entries(checks.missing ?? {})) if (holdingIds.has(id)) missing[id] = m;
  for (const id of run.checked) delete missing[id];
  for (const id of run.unlisted ?? []) {
    if (!holdingIds.has(id)) continue;
    delete failed[id]; // its wallet was read: an older reason no longer applies
    missing[id] = { since: missing[id]?.since ?? localDay(nowIso), at: nowIso };
  }
  const rest: PriceChecks = { ...checks };
  delete rest.failed;
  delete rest.missing;
  return { ...rest, ...(full && (run.checked.length > 0 || run.walletsRead) ? { lastRun: nowIso } : {}), checked, ...(Object.keys(failed).length > 0 ? { failed } : {}), ...(Object.keys(missing).length > 0 ? { missing } : {}) };
}

/** What the last automatic refresh did, for a line on the Investments screen. */
export interface AutoNews {
  /** The local day it ran. */
  day: string;
  updated: number;
  unchanged: number;
  failed: number;
  /** The run couldn't start at all (the reason), or null. */
  error: string | null;
  /** Holdings it added from the wallets. */
  found: string[];
  /** What the wallet read had to say, as the button's banner says it. */
  problems: string[];
  notes: WalletLine[];
}

interface News {
  /** Refreshes running in this tab (the button shows it while the automatic one runs). */
  running: number;
  checks: PriceChecks;
  auto: AutoNews | null;
}

let news: News = { running: 0, checks: { checked: {} }, auto: null };
let loaded = false;
let savedText = JSON.stringify(news.checks);
const listeners = new Set<() => void>();
const publish = (next: News): void => {
  news = next;
  for (const l of listeners) l();
};
const current = (): News => {
  if (!loaded) {
    loaded = true;
    const checks = loadPriceChecks();
    savedText = JSON.stringify(checks);
    news = { ...news, checks, auto: checks.news ?? null };
  }
  return news;
};
/** Show `checks` on the screens; the same record as now keeps its object, so the screens'
 *  worked-out figures aren't worked out again for nothing. */
const showChecks = (checks: PriceChecks): PriceChecks => {
  const text = JSON.stringify(checks);
  const now = current();
  const same = text === savedText;
  savedText = text;
  publish({ ...now, checks: same ? now.checks : checks, auto: checks.news ?? null });
  return same ? now.checks : checks;
};

/** The screens' view of the refreshes; re-renders on each change. */
export function usePriceNews(): News {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    current,
  );
}

/** The automatic refresh's try today in this tab, kept here as well: with storage full or
 *  blocked, it would otherwise start again each time the app is looked at again. */
let triedHere: string | undefined;
/** The record from storage, with this tab's try when storage didn't keep it. */
const fromStorage = (): PriceChecks => {
  const c = loadPriceChecks();
  return triedHere !== undefined && (c.lastTry === undefined || c.lastTry < triedHere) ? { ...c, lastTry: triedHere } : c;
};

/** This device's record, read from storage again: another tab of the app may have refreshed, or
 *  tried to, since this one read it. */
export function priceChecks(): PriceChecks {
  return showChecks(fromStorage());
}

/** A refresh starts: the button shows it is running. Returns the call that ends it. */
export function beginRun(): () => void {
  publish({ ...current(), running: current().running + 1 });
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    publish({ ...current(), running: Math.max(0, current().running - 1) });
  };
}

/** The automatic refresh is starting today: recorded first, so a reload or a second tab doesn't
 *  start another one the same day, whatever happens to this one. */
export function markTried(today: string): void {
  triedHere = today;
  const checks = { ...fromStorage(), lastTry: today };
  savePriceChecks(checks);
  showChecks(checks);
}

/** Keep what a refresh found: `full` for a refresh of every holding. With `auto`, also what to
 *  say about it, kept until dismissed. */
export function recordRun(run: RunOutcome, holdingIds: ReadonlySet<string>, nowIso: string, opts: { full: boolean; auto?: AutoNews }): void {
  // From storage again: another tab may have recorded its own run meanwhile.
  const after = afterRun(fromStorage(), run, holdingIds, nowIso, opts.full);
  const checks = opts.auto ? { ...after, news: opts.auto } : after;
  savePriceChecks(checks);
  showChecks(checks);
}

/** The automatic refresh's line was read and closed. */
export function dismissAutoNews(): void {
  const checks = fromStorage();
  delete checks.news;
  savePriceChecks(checks);
  showChecks(checks);
}
