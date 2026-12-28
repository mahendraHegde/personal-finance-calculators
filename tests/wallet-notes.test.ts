// Wallet holdings whose money is in doubt: BUG-21 (no account reads them any more), BUG-34 (the wallet
// was read and didn't list them) and BUG-35 (a record added after the reading). Made-up addresses and
// amounts; the services are stubs, nothing is sent anywhere. Figures are worked out by hand from:
//   SOL 100 x $100 = $10,000; USDC 2,500 x $1 = $2,500; Jupiter Earn 7,000 USDC = $7,000;
//   a Kamino loan position at $25,000. Together $44,500.

import { readFileSync } from "node:fs";
import { associatedTokenAddress, base58Encode } from "../src/lib/solana/address";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { conflictKey, editTime, planMerge, type ConflictChoice } from "../src/lib/sync/merge";
import { createPacer } from "../src/lib/util/pacer";
import { SOL_MINT } from "../src/features/portfolio/domain/solana";
import { currentHoldingValue, holdingNativeFlows, holdingPnl, holdingXirr, overtakenBy, overtakenReading } from "../src/features/portfolio/domain/holdings";
import { emptiedText, overtakenReadingText, refreshCanValue, valueAge } from "../src/features/portfolio/domain/holding-figures";
import { isAutoMark, isKeptMark, isWalletReading, WALLET_VALUATION_NOTE, walletAnswerId, walletAnswerOf } from "../src/features/portfolio/domain/marks";
import { refreshTarget } from "../src/features/portfolio/domain/prices";
import { alignWalletMarks, goneValue, keepValue, keptBeside, keptWalletFields, readAgainBy, twinsIfCounted, unlistedHoldings, unreadBy, unreadHoldings, withoutPairs, type Twin, type UnreadAnswer } from "../src/features/portfolio/domain/wallet-watch";
import { ASK_USD, linkKey, planWalletRefresh, stoppedUnread, walletAccounts, walletHoldingId, walletReaders, walletReadFrom, walletTag, type WalletRead } from "../src/features/portfolio/domain/wallets";
import type { Account, Holding, HoldingEvent, OnchainLink } from "../src/features/portfolio/model/types";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { parseJupiterBorrow, parseJupiterEarn } from "../src/features/portfolio/services/solana-service";
import { buildImportPreview, type PortfolioSnapshot } from "../src/utils/portfolioImport";
import { alignFor, createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { SyncController } from "../src/features/portfolio/state/sync-controller";
import { eventsByHolding } from "../src/features/portfolio/ui/helpers";
import { afterRun, autoRefreshDue, lastReads, loadPriceChecks, PRICE_CHECKS_KEY, type PriceChecks } from "../src/features/portfolio/ui/price-news";
import { autoRefreshLive, runOutcome } from "../src/features/portfolio/ui/price-refresh";
import { backButton, behindText, doubtOf, goneText, keepUnlistedText, keepUnreadText, readAgain, sentText, twiceText, unreadBecause } from "../src/features/portfolio/ui/wallet-doubts";
import { answerUnlisted, answerUnread, movedMoney, refreshWallets, toggleTracking, walletReport } from "../src/features/portfolio/ui/wallet-refresh";
import { formatDate, todayIso } from "../src/lib/util/format";
import { done, eq, near, ok, section } from "./_harness";

const W1 = base58Encode(new Uint8Array(32).fill(7));
const EVM1 = `0x${"ab".repeat(20)}`;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JL = base58Encode(new Uint8Array(32).fill(9));
const usdcAta = await associatedTokenAddress(W1, USDC);
const wsolAta = await associatedTokenAddress(W1, SOL_MINT);
const solLink: OnchainLink = { kind: "token", mint: SOL_MINT, symbol: "SOL" };

/** What the stubbed services say of the one wallet. `null`: the node has no such account. */
interface World {
  sol: number | null;
  wsol?: number | null;
  usdc: number | null;
  earn: unknown[];
  borrow?: unknown[];
  kamino: unknown[];
  solPrice?: number;
  down?: boolean;
}
const earnRow = (shares: string, assets: string) => ({ ownerAddress: W1, shares, underlyingAssets: assets, token: { address: JL, asset: { symbol: "USDC", decimals: 6, price: "1" } } });
const GOOD: World = { sol: 100, usdc: 2500, earn: [earnRow("1", "7000000000")], kamino: [{ obligation: "OB1", netValue: "25000" }] };
/** 200 OK everywhere, and nothing in it. */
const BLANK: World = { sol: null, usdc: null, earn: [], kamino: [] };

const net = (w: World) => {
  const token = (mint: string, amount: number, decimals: number) => ({ data: { parsed: { info: { mint, owner: W1, tokenAmount: { amount: String(Math.round(amount * 10 ** decimals)), decimals } } } } });
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    if (w.down) throw new TypeError("Failed to fetch");
    const url = String(input);
    const reply = (v: unknown): Response => new Response(JSON.stringify(v), { status: 200 });
    if (url.includes("solana-rpc")) {
      const asked = (JSON.parse(String(init!.body)) as { params: [string[]] }).params[0];
      return reply({
        result: {
          value: asked.map((a) =>
            a === W1 ? (w.sol === null ? null : { lamports: w.sol * 1e9 }) : a === usdcAta && w.usdc !== null ? token(USDC, w.usdc, 6) : a === wsolAta && w.wsol != null ? token(SOL_MINT, w.wsol, 9) : null,
          ),
        },
      });
    }
    if (url.includes("price/v3")) return reply({ [SOL_MINT]: { usdPrice: w.solPrice ?? 100 }, [USDC]: { usdPrice: 1 } });
    if (url.includes("earn/positions")) return reply(w.earn);
    if (url.includes("borrow/positions")) return reply(w.borrow ?? []);
    if (url.includes("/portfolio/")) return reply({ sections: { lending: { indexed: true, errors: [] } }, lending: w.kamino });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, wait: async () => {}, jupiterPace: createPacer(0) };
};

const acct = (over: Partial<Account> = {}): Account => ({ id: "a1", name: "Phantom", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "solana", address: W1 }, ...over });
const refresh = (store: PortfolioStore, w: World, day: string, ids?: string[]) => refreshWallets(store, ids, { net: net(w), date: day, nowIso: `${day}T10:00:00.000Z` });
const eventsOf = (store: PortfolioStore, id: string): HoldingEvent[] => store.getState().holdingEvents.filter((e) => e.holdingId === id);
/** What the totals count: every holding that isn't archived. */
const counted = (store: PortfolioStore): number =>
  store.getState().holdings.filter((h) => !h.archived).reduce((s, h) => s + (currentHoldingValue(eventsOf(store, h.id)) ?? 0), 0);
const named = (store: PortfolioStore, start: string): Holding => store.getState().holdings.find((h) => h.name.startsWith(start))!;
/** A store whose wallet was read in full on 1 Dec 2026: $44,500 in four holdings. */
const start = async (): Promise<PortfolioStore> => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  await store.saveAccount(acct());
  await refresh(store, GOOD, "2026-12-01");
  return store;
};
const planOf = (r: Awaited<ReturnType<typeof refresh>>) => (r.wallets as { plan: ReturnType<typeof planWalletRefresh> }).plan;
/** This device's record after a full refresh, as the app keeps it. */
const recorded = (store: PortfolioStore, r: Awaited<ReturnType<typeof refresh>>, checks: PriceChecks, at: string): PriceChecks =>
  afterRun(checks, runOutcome(store.getState(), { updated: 0, unchanged: [], skipped: [] }, [], r, null), new Set(store.getState().holdings.map((h) => h.id)), at, true);
const asked = (store: PortfolioStore, checks: PriceChecks) => {
  const s = store.getState();
  return unlistedHoldings(checks.missing, s.accounts, s.holdings, eventsByHolding(s), checks);
};
const unreadOf = (store: PortfolioStore) => {
  const s = store.getState();
  return unreadHoldings(s.accounts, s.holdings, eventsByHolding(s));
};
const unanswered = (store: PortfolioStore): string => unreadOf(store).filter((u) => !u.kept).map((u) => `${u.holding.name}|${u.why}|${u.value}`).sort().join("; ");
/** The owner's answer about these holdings, given with what the question shows beside each. */
const answer = (store: PortfolioStore, holdings: readonly Holding[], a: UnreadAnswer, after?: Account): Promise<void> => {
  const s = store.getState();
  const accounts = after ? [...s.accounts.filter((x) => x.id !== after.id), after] : s.accounts;
  const list = unreadHoldings(accounts, s.holdings, eventsByHolding(s));
  return answerUnread(store, holdings.map((holding) => list.find((u) => u.holding.id === holding.id) ?? { holding, twins: [] }), a, after);
};
/** What a backup of the store holds. */
const docOf = async (store: PortfolioStore) => (await new SyncController(store).previewBackup(await new SyncController(store).exportBackup())).doc;
const tomorrow = (day: string): string => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

section("BUG-35: a record added after the reading leaves the reading in net worth");
{
  const buy = (over: Partial<HoldingEvent>): HoldingEvent => ({ id: "b1", holdingId: "", date: "2026-12-01", type: "buy", units: 100, price: 90, createdAt: "2026-12-01T11:00:00.000Z", ...over });
  for (const [what, over] of [
    ["a buy dated the same day", {}],
    ["a buy dated later", { date: "2026-12-20" }],
    ["a sale of part", { type: "sell", units: 10 }],
    ["a dividend", { type: "dividend", units: undefined, price: undefined, amount: 50 }],
    ["an adjustment", { type: "adjustment", units: undefined, price: undefined, amount: -20 }],
    ["the quantity set", { id: "opening-x", type: "opening", units: 100, price: undefined, amount: 9000 }],
  ] as [string, Partial<HoldingEvent>][]) {
    const store = await start();
    const sol = named(store, "SOL");
    if (over.type === "sell") await store.saveHoldingEvent(buy({ id: "b0", holdingId: sol.id, date: "2026-01-01", createdAt: "2026-01-01T00:00:00.000Z" }));
    await store.saveHoldingEvent(buy({ ...over, holdingId: sol.id }));
    await refresh(store, { ...GOOD, down: true }, "2026-12-01");
    eq(currentHoldingValue(eventsOf(store, sol.id)), 10000, `${what}, and the wallet can't be read: SOL still counts $10,000`);
    eq(counted(store), 44500, "…and the total stays $44,500");
    // A payment too (BUG-131): the money may have left the wallet with it.
    eq(overtakenReading(eventsOf(store, sol.id))?.value.amount, 10000, "…known to be from before that record, so the return isn't worked out from it");
  }

  const store = await start();
  const sol = named(store, "SOL");
  await store.saveHoldingEvent(buy({ holdingId: sol.id }));
  let ev = eventsOf(store, sol.id);
  ok(overtakenReading(ev)?.record.id === "b1" && overtakenReading(ev)?.value.amount === 10000, "the reading is known to be from before the buy");
  eq(overtakenReadingText(ev), `The value is from ${formatDate("2026-12-01")}, before a buy dated ${formatDate("2026-12-01")} was added. It counts until the wallet is read after it, or you add a new value, and the return isn't worked out until then`, "and the card says so");
  // The buy cost 100 x $90 = $9,000. Set against the reading before it, the gain would be a guess.
  eq(holdingPnl(ev).absoluteGain, null, "no gain is worked out from a value that may not have the buy in it");
  eq(holdingXirr(ev, { asOf: "2026-12-02" }), null, "…and no yearly return");
  eq(holdingNativeFlows([sol], new Map([[sol.id, ev]]), "2026-12-02").included.length, 0, "…and the holding stays out of the portfolio's return");
  eq(overtakenBy(ev), undefined, "the card doesn't ask for a new value to be typed");

  // The retirement planner's import takes the actual return from the same records.
  const actual = (events: HoldingEvent[]) => buildImportPreview({ holdings: [sol], holdingEvents: events, people: [{ id: "p1", name: "A" }], fxRates: [{ id: "x", date: "2026-12-02", base: "USD", rates: { USD: 1, INR: 80 } }] } as unknown as PortfolioSnapshot, "all", "2026-12-02").groups[0]!;
  const early = { ...ev.find((e) => e.id === "b1")!, id: "old", date: "2023-12-01", createdAt: "2023-12-01T10:00:00.000Z" };
  const reading = ev.find((e) => e.type === "valuation")!;
  ok(actual([early, reading]).actual !== undefined && actual([early, reading]).amount === 800000, "the planner's import: a purchase before the reading gives an actual return ($10,000 x 80 = 8,00,000)");
  ok(actual([early, reading, { ...early, id: "b1", date: "2026-12-01", createdAt: "2026-12-01T11:00:00.000Z" }]).actual === undefined, "…and one after the reading gives none");

  const r2 = await refresh(store, GOOD, "2026-12-02");
  ev = eventsOf(store, sol.id);
  ok(r2.done.written.includes(sol.id) && ev.some((e) => e.id === `auto-${sol.id}-2026-12-02` && e.amount === 10000), "read again with the same $10,000: written, as it is now a value from after the buy");
  eq(holdingPnl(ev).absoluteGain, 1000, "gain: $10,000 now minus the $9,000 paid");
  ok(overtakenReading(ev) === undefined && holdingNativeFlows([sol], new Map([[sol.id, ev]]), "2026-12-02").included.length === 1, "and the holding is back in the return");
  const r3 = await refresh(store, GOOD, "2026-12-03");
  ok(!r3.done.written.includes(sol.id) && planOf(r3).unchanged.includes(sol.id), "the day after, unchanged: nothing written");

  // A buy dated 20 Dec: no reading before then is newer than it, so the same amount isn't written daily.
  await store.saveHoldingEvent(buy({ id: "b2", holdingId: sol.id, date: "2026-12-20", units: 1 }));
  const r4 = await refresh(store, GOOD, "2026-12-04");
  ok(!r4.done.written.includes(sol.id) && planOf(r4).unchanged.includes(sol.id), "a buy dated later and the same amount read: nothing written every day");
  const r5 = await refresh(store, { ...GOOD, solPrice: 95 }, "2026-12-05");
  ok(r5.done.written.includes(sol.id) && currentHoldingValue(eventsOf(store, sol.id)) === 9500, "another amount read: written and shown ($9,500), whatever is dated later");
  eq(counted(store), 44000, "…and in the total ($44,500 minus $500)");

  // Sold out: 101 bought, 101 sold.
  await store.saveHoldingEvent(buy({ id: "s1", holdingId: sol.id, type: "sell", units: 101, price: 95, date: "2026-12-21" }));
  eq(currentHoldingValue(eventsOf(store, sol.id)), null, "everything sold on record: no value, as before");
  // Paid 100 x $90 + 1 x $90 = $9,090; sold for 101 x $95 = $9,595.
  eq(holdingPnl(eventsOf(store, sol.id)).absoluteGain, 505, "…and its gain is the $505 made, though the last reading is from before the sale");
  eq(holdingNativeFlows([sol], new Map([[sol.id, eventsOf(store, sol.id)]]), "2026-12-31").included.length, 1, "…in the return too");

  // A hand-typed value on a wallet holding, then a buy.
  const h = "w-a1-1";
  const typed: HoldingEvent[] = [
    { id: "o", holdingId: h, date: "2026-11-01", type: "opening", units: 5, createdAt: "2026-11-01T00:00:00.000Z" },
    { id: "v", holdingId: h, date: "2026-12-10", type: "valuation", amount: 700, createdAt: "2026-12-10T10:00:00.000Z" },
    { id: "b", holdingId: h, date: "2026-12-01", type: "buy", units: 1, price: 9, createdAt: "2026-12-11T10:00:00.000Z" },
  ];
  eq(currentHoldingValue(typed), 700, "a value typed on a wallet holding stays too, when a buy is recorded after it");
  eq(currentHoldingValue(typed.map((e) => ({ ...e, holdingId: "uuid" }))), null, "on a holding that isn't from a wallet, the same records still leave it without a value (BUG-22)");
  ok(overtakenReading(typed.map((e) => ({ ...e, holdingId: "uuid" }))) === undefined && overtakenReadingText(typed.map((e) => ({ ...e, holdingId: "uuid" }))) === undefined && overtakenBy(typed.map((e) => ({ ...e, holdingId: "uuid" }))) !== undefined, "…and it is still told that a new value is needed");
  // The kind of source a card names (a live price stored without its price per unit reads as typed, as before).
  const live = (note: string): string => valueAge(true, [{ id: "auto-x-2026-12-01", holdingId: "x", date: "2026-12-01", type: "valuation", amount: 5, note }], "2026-12-02")!.source;
  eq([live("auto: live price"), live("auto: wallet · 5 SOL")].join(), "typed,wallet", "a live price isn't taken for a wallet's value");
  const marked = typed.map((e) => (e.id === "v" ? { ...e, holdingId: "uuid", note: WALLET_VALUATION_NOTE } : { ...e, holdingId: "uuid" }));
  eq(currentHoldingValue([...marked, { ...marked[2]!, id: "b9", date: "2026-12-30" }]), 700, "an older wallet holding, with an id of its own, is known by its readings");
}

section("BUG-35: where a refresh writes, for a wallet holding only");
{
  const h = "w-a1-1";
  const v = (id: string, date: string, note?: string, at = `${date}T10:00:00.000Z`): HoldingEvent => ({ id, holdingId: h, date, type: "valuation", amount: 100, note, createdAt: at });
  const later: HoldingEvent = { id: "b", holdingId: h, date: "2026-12-20", type: "buy", units: 1, price: 1, createdAt: "2026-12-02T00:00:00.000Z" };
  const reading = v("auto-w-a1-1-2026-12-01", "2026-12-01", WALLET_VALUATION_NOTE);
  eq(JSON.stringify(refreshTarget([reading, later], h, "2026-12-05", true)), JSON.stringify({ id: `auto-${h}-2026-12-05`, date: "2026-12-05" }), "a buy dated later doesn't stop the wallet's value from being written");
  ok("reason" in refreshTarget([reading, later], h, "2026-12-05"), "(it still stops a live price's)");
  // A value typed today, then a buy: the fresh reading replaces what the buy overtook.
  const typed = v("t", "2026-12-05");
  const after: HoldingEvent = { ...later, date: "2026-12-05", createdAt: "2026-12-05T11:00:00.000Z" };
  ok("reason" in refreshTarget([typed], h, "2026-12-05", true), "a value typed today is kept");
  ok("id" in refreshTarget([typed, after], h, "2026-12-05", true), "…until a record is added after it: then the wallet's is written");
  ok("reason" in refreshTarget([typed, later], h, "2026-12-05", true), "…but not for a record dated after today, which today's reading isn't newer than either");
  const edited = { ...reading, id: `auto-${h}-2026-12-05`, date: "2026-12-05", note: undefined };
  eq((refreshTarget([edited, after], h, "2026-12-05", true) as { reason: string }).reason, "today's value was edited manually, not overwritten", "today's own record edited by hand stays, and it still counts, so no new value is asked for");
  // The owner's answer, dated a day ahead by a device in another time zone, and then a reading today.
  const answer = keepValue({ id: h } as Holding, [reading], "unlisted", "2026-12-06", "2026-12-05T20:00:00.000Z")!;
  const beside = refreshTarget([reading, answer], h, "2026-12-05", true) as { id: string; date: string };
  eq(`${beside.id}|${beside.date}`, `auto-${h}-2026-12-06|2026-12-06`, "an answer dated tomorrow isn't written over: the reading goes beside it, on that day");
  const after5: HoldingEvent[] = [reading, answer, { ...reading, ...beside, amount: 130, createdAt: "2026-12-05T21:00:00.000Z" }];
  ok(currentHoldingValue(after5) === 130 && valueAge(true, after5, "2026-12-06")!.source === "wallet", "…where it is the value shown, as one read from the wallet");
  ok("reason" in refreshTarget([reading, answer, { ...edited, id: beside.id, date: beside.date, createdAt: "2026-12-05T19:00:00.000Z" }], h, "2026-12-05", true), "…unless the refresh's own record of that day was edited by hand: that one stays too");
}

section("BUG-34: listed with nothing in it is 0, and it is said");
{
  const store = await start();
  const r = await refresh(store, { sol: 0, usdc: 0, earn: [earnRow("0", "0")], kamino: [{ obligation: "OB1", netValue: "0" }] }, "2026-12-02");
  eq(counted(store), 0, "every position listed as empty: the total goes to 0");
  eq(r.done.written.length, 4, "a 0 for each of the four");
  const notes = walletReport(r.wallets, r.done).notes.map((n) => `${n.name.split(" ·")[0]}: ${n.reason}`).sort();
  eq(notes.join("\n"), ["Jupiter Earn USDC: the wallet holds none of it now, so it went from $7,000.00 to $0.00", "Kamino Lending OB1: the wallet holds none of it now, so it went from $25,000.00 to $0.00", "SOL: the wallet holds none of it now, so it went from $10,000.00 to $0.00", "USDC: the wallet holds none of it now, so it went from $2,500.00 to $0.00"].join("\n"), "the banner says each one, with what it was");
  eq(walletReport(r.wallets, { ...r.done, written: [] }).notes.length, 0, "but not a 0 that wasn't saved");
  const sol = named(store, "SOL");
  eq(emptiedText(eventsOf(store, sol.id), (n) => `$${n}`), `It was $10000 on ${formatDate("2026-12-01")}; the wallet held none of it on ${formatDate("2026-12-02")}`, "the card says what it was and since when");
  // 0 written once more because a buy was added after it: nothing left net worth then.
  await store.saveHoldingEvent({ id: "b0", holdingId: sol.id, date: "2026-12-02", type: "buy", units: 1, price: 1, createdAt: "2026-12-02T11:00:00.000Z" });
  const zeroAgain = await refresh(store, { sol: 0, usdc: 0, earn: [earnRow("0", "0")], kamino: [{ obligation: "OB1", netValue: "0" }] }, "2026-12-02");
  ok(zeroAgain.done.written.join() === sol.id && planOf(zeroAgain).moved!.length === 0, "read as 0 again after a buy: written, and nothing is said to have left");
  await store.saveHoldingEvent({ id: "b0", holdingId: sol.id, date: "2027-01-20", type: "buy", units: 1, price: 1, createdAt: "2026-12-02T11:00:00.000Z" });
  await store.saveHoldingEvent({ id: "auto-x", holdingId: sol.id, date: "2026-12-03", type: "valuation", amount: 0, createdAt: "2026-12-02T12:00:00.000Z" });
  const nextMonth = await refresh(store, { ...BLANK, earn: [earnRow("0", "0")], kamino: [{ obligation: "OB1", netValue: "0" }] }, "2026-12-03");
  ok(nextMonth.done.written.length === 0 && planOf(nextMonth).skipped.length === 0, "a 0 typed today and a buy dated next month: 0 it is, with nothing to report");
  await store.deleteHoldingEvent("b0");
  await store.deleteHoldingEvent("auto-x");
  const again = await refresh(store, { sol: 0, usdc: 0, earn: [earnRow("0", "0")], kamino: [{ obligation: "OB1", netValue: "0" }] }, "2026-12-03");
  ok(again.done.written.length === 0 && planOf(again).moved!.length === 0, "said and written once, not every day");
  eq(emptiedText([...eventsOf(store, sol.id), { ...eventsOf(store, sol.id).find((e) => e.amount === 0)!, id: "later", date: "2026-12-06" }], (n) => `$${n}`), `It was $10000 on ${formatDate("2026-12-01")}; the wallet held none of it on ${formatDate("2026-12-06")}`, "a second 0 after the first: the card still names the last real value");
  const zeroes = eventsOf(store, sol.id);
  eq(emptiedText(zeroes.map((e) => (e.amount === 0 ? { ...e, id: "t", note: undefined } : e)), String), undefined, "a 0 that was typed needs no such line");
  eq(emptiedText(zeroes.map((e) => (e.amount === 0 ? { ...e, note: `${WALLET_VALUATION_NOTE} · counted in Jupiter Earn USDC` } : e)), String), undefined, "nor a token that another position counts");
  ok(asked(store, recorded(store, r, { checked: {} }, "2026-12-02T10:01:00.000Z")).length === 0, "nothing to ask");

  const bought = await refresh(store, { ...GOOD, usdc: 0, earn: [], kamino: [] }, "2026-12-04");
  ok(bought.done.written.join() === sol.id && planOf(bought).moved!.length === 0, "bought again after a 0 that was read: valued, with nothing special to say");

  const earn = parseJupiterEarn([earnRow("0", "0"), { shares: "0" }]);
  ok(earn.found.length === 0 && earn.unreadable === 0 && earn.empty.map((e) => `${e.owner}|${e.key}`).join() === `${W1}|jupiter-earn:${JL}`, "Jupiter Earn: a row with no shares is an empty position; one that doesn't name its token is none");
  const side = (decimals: number) => ({ decimals, price: "1", symbol: "X" });
  const borrow = parseJupiterBorrow([{ ownerAddress: W1, address: "POS", supply: "0", borrow: "0", vault: { supplyToken: side(6), borrowToken: side(6) } }]);
  ok(borrow.found.length === 0 && borrow.empty[0]?.key === "jupiter-borrow:POS", "Jupiter Borrow: no supply and no debt is an empty position");
}

section("BUG-34: not listed at all: the last value stays and the owner is asked");
{
  const store = await start();
  const before = store.getState().version;
  const r = await refresh(store, BLANK, "2026-12-02");
  eq(counted(store), 44500, "200 OK with nothing in it: the $44,500 still count (before: $0, with nothing said)");
  ok(r.done.written.length === 0 && store.getState().version === before, "nothing is written");
  eq(planOf(r).skipped.filter((s) => s.unlisted).length, 4, "all four are reported as not found");
  const report = walletReport(r.wallets, r.done);
  ok(report.skipped.length === 0 && report.notes.length === 0, "the banner leaves them to the question over the list");
  const outcome = runOutcome(store.getState(), { updated: 0, unchanged: [], skipped: [] }, [], r, null);
  ok(outcome.unlisted!.length === 4 && outcome.failed.length === 0 && outcome.checked.length === 0 && outcome.walletsRead === true, "neither read nor failed: not found");

  const c1 = recorded(store, r, { checked: {} }, "2026-12-02T10:01:00.000Z");
  eq(asked(store, c1).map((u) => `${u.holding.name.split(" ·")[0]}|${u.value}|${u.valueOn}|${u.since}`).sort().join(), "Jupiter Earn USDC|7000|2026-12-01|2026-12-02,Kamino Lending OB1|25000|2026-12-01|2026-12-02,SOL|10000|2026-12-01|2026-12-02,USDC|2500|2026-12-01|2026-12-02", "asked about each, with its value and the day it wasn't found");
  const c2 = recorded(store, await refresh(store, BLANK, "2026-12-05"), c1, "2026-12-05T10:01:00.000Z");
  ok(asked(store, c2).every((u) => u.since === "2026-12-02") && c2.missing![named(store, "SOL").id]!.at === "2026-12-05T10:01:00.000Z", "three days later still from the first day it wasn't found");

  // The answers: SOL gone, USDC kept, the other two not answered.
  const [sol, usdc] = [named(store, "SOL"), named(store, "USDC")];
  const relinked: string[][] = [];
  await answerUnlisted(store, asked(store, c2), new Map([[sol.id, "gone"], [usdc.id, "keep"]]), (ids) => void relinked.push(ids));
  eq(counted(store), 34500, "SOL gone, USDC kept: $44,500 - $10,000");
  const gone = eventsOf(store, sol.id).find((e) => walletAnswerOf(e) === "gone")!;
  ok(gone.date === "2026-12-02" && gone.amount === 0 && isAutoMark(gone) && gone.editedAt === undefined, "0 from 2 Dec, the first day it wasn't found, and marked as the wallet's, not as an edit");
  const kept = eventsOf(store, usdc.id).find((e) => isKeptMark(e))!;
  ok(kept.date === todayIso() && kept.amount === 2500 && kept.id === walletAnswerId("unlisted", usdc.id, todayIso()), "USDC: its $2,500 once more, on the day of the answer");
  eq(relinked.length, 0, "a built-in token is linked to nothing else: nothing more is read");
  eq(asked(store, c2).map((u) => u.holding.name.split(" ·")[0]).sort().join(), "Jupiter Earn USDC,Kamino Lending OB1", "only the two without an answer are still asked about");
  eq(emptiedText(eventsOf(store, sol.id), (n) => `$${n}`), `It was $10000 on ${formatDate("2026-12-01")}; you said it's gone, as the wallet didn't list it on ${formatDate("2026-12-02")}`, "the card says why it is 0");
  eq([sol, usdc].map((h) => valueAge(true, eventsOf(store, h.id), todayIso())!.source).join(), "gone,kept", "…and where each value is from");

  // A month of daily refreshes: neither asked again nor written.
  let checks = c2;
  let day = tomorrow(todayIso());
  const events = store.getState().holdingEvents.length;
  for (let i = 0; i < 30; i++, day = tomorrow(day)) {
    checks = recorded(store, await refresh(store, BLANK, day), checks, `${day}T10:01:00.000Z`);
    if (asked(store, checks).some((u) => u.holding.id === sol.id || u.holding.id === usdc.id)) break;
  }
  ok(!asked(store, checks).some((u) => u.holding.id === sol.id || u.holding.id === usdc.id) && store.getState().holdingEvents.length === events, "30 daily refreshes later: the answered ones aren't asked about, and nothing was written");

  // Found again: SOL 100 x $100, USDC the same $2,500 as was kept.
  const back = await refresh(store, GOOD, day);
  eq(counted(store), 44500, "listed again: everything counts once more, $44,500");
  ok(walletReport(back.wallets, back.done).notes.some((n) => n.name === sol.name && n.reason === "is in the wallet again, so it counts as $10,000.00 again"), "the money that comes back is said");
  ok(back.done.written.includes(usdc.id), "USDC is written though it is the same amount: from now on it is a value that was read");
  checks = recorded(store, back, checks, `${day}T10:01:00.000Z`);
  eq(checks.missing, undefined, "and nothing is missing any more");
  day = tomorrow(day);
  checks = recorded(store, await refresh(store, BLANK, day), checks, `${day}T10:01:00.000Z`);
  eq(asked(store, checks).length, 4, "lost once more after that: asked again, all four");
  ok(asked(store, checks).every((u) => u.since === day), "…from the new day");
}

section("BUG-34: small amounts, part of a balance, one holding, linked tokens");
{
  const store = await start();
  await refresh(store, { ...GOOD, usdc: 0.99 }, "2026-12-02");
  const r = await refresh(store, { ...GOOD, usdc: null }, "2026-12-03");
  ok(ASK_USD === 1 && currentHoldingValue(eventsOf(store, named(store, "USDC").id)) === 0 && planOf(r).skipped.length === 0, "an account that held 99 cents and is closed: 0, not asked about");
  ok(walletReport(r.wallets, r.done).notes.some((n) => n.reason.includes("$0.99 to $0.00")), "…and still said");
  await refresh(store, { ...GOOD, usdc: 1 }, "2026-12-04");
  ok(planOf(await refresh(store, { ...GOOD, usdc: null }, "2026-12-05")).skipped.some((s) => s.unlisted), "one that held $1 is asked about");

  // A loan position worth less than its debt, not listed: money would enter net worth.
  const s1 = await start();
  await refresh(s1, { ...GOOD, kamino: [{ obligation: "OB1", netValue: "-500" }] }, "2026-12-02");
  const debt = await refresh(s1, { ...GOOD, kamino: [] }, "2026-12-03");
  ok(planOf(debt).skipped.some((s) => s.unlisted) && currentHoldingValue(eventsOf(s1, named(s1, "Kamino").id)) === -500, "a position at -$500 that isn't listed: kept and asked about too");

  // The wallet's own SOL account isn't there, only 0.5 wrapped SOL ($50).
  const s2 = await start();
  const sol = named(s2, "SOL");
  const part = await refresh(s2, { ...GOOD, sol: null, wsol: 0.5 }, "2026-12-02");
  ok(currentHoldingValue(eventsOf(s2, sol.id)) === 10000 && planOf(part).skipped.some((x) => x.id === sol.id && x.unlisted), "only its wrapped SOL found: $10,000 doesn't silently become $50");
  await answerUnlisted(s2, asked(s2, recorded(s2, part, { checked: {} }, "2026-12-02T10:01:00.000Z")), new Map([[sol.id, "gone"]]), () => {});
  await refresh(s2, { ...GOOD, sol: null, wsol: 0.5 }, "2026-12-03");
  eq(currentHoldingValue(eventsOf(s2, sol.id)), 50, "after \"it's gone\" the $50 that is there counts");
  await refresh(s2, { ...GOOD, sol: null, wsol: 0.6 }, "2026-12-04");
  eq(currentHoldingValue(eventsOf(s2, sol.id)), 60, "and more of it than before is no doubt: $60");
  const s3 = await start();
  const both = await refresh(s3, { ...GOOD, sol: 99, wsol: 1 }, "2026-12-02");
  ok(planOf(both).skipped.length === 0 && planOf(both).unchanged.includes(named(s3, "SOL").id), "99 SOL of its own and 1 wrapped: 100, as before");

  // A refresh of one holding asks in the same way.
  const s4 = await start();
  const one = await refresh(s4, BLANK, "2026-12-02", [named(s4, "Kamino").id]);
  eq(planOf(one).skipped.map((s) => `${s.name}|${s.unlisted}`).join(), `${named(s4, "Kamino").name}|true`, "refreshing one holding reports just that one");

  // A share token of a position that wasn't listed: the money must not count twice.
  const share: OnchainLink = { kind: "token", mint: JL, symbol: "jlUSDC" };
  const earn: OnchainLink = { kind: "jupiter-earn", mint: JL };
  const H = (id: string, onchain: OnchainLink): Holding => ({ id, name: id, personId: "p1", accountId: "a1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain });
  const V = (id: string, amount: number, date = "2026-12-01"): [string, HoldingEvent[]] => [id, [{ id: `auto-${id}-${date}`, holdingId: id, date, type: "valuation", amount, note: WALLET_VALUATION_NOTE, createdAt: `${date}T10:00:00.000Z` }]];
  const read = (over: Partial<WalletRead>): WalletRead => ({ accountId: "a1", positions: [], answered: new Set([linkKey(share), "jupiter-earn"]), complete: new Set([linkKey(share), "jupiter-earn"]), empty: new Set(), problems: [], ...over });
  const tokenPos = { link: share, name: "jlUSDC", valueUsd: 7000, detail: "" };
  const events = new Map([V("hE", 7000), V("hT", 0)]);
  const p = planWalletRefresh([read({ positions: [tokenPos] })], [acct()], [H("hE", earn), H("hT", share)], events, "2026-12-02", "2026-12-02T10:00:00.000Z");
  ok(p.valuations.length === 0 && p.skipped.some((s) => s.id === "hT" && s.reason.includes("hE wasn't found in the wallet and still counts")), "its deposit still counts $7,000, so the share token isn't valued beside it");
  const keptE = keepValue(H("hE", earn), events.get("hE")!, "unlisted", "2026-12-02", "2026-12-02T11:00:00.000Z")!;
  const p2 = planWalletRefresh([read({ positions: [tokenPos] })], [acct()], [H("hE", earn), H("hT", share)], new Map([["hE", [...events.get("hE")!, keptE]], V("hT", 0)]), "2026-12-03", "2026-12-03T10:00:00.000Z");
  ok(p2.valuations.length === 0 && !p2.skipped.some((s) => s.unlisted), "kept by the owner: still not beside it, and not asked again");
  const p3 = planWalletRefresh([read({ positions: [{ link: earn, name: "E", valueUsd: 7000, detail: "", receipts: [linkKey(share)] }] })], [acct()], [H("hE", earn), H("hT", share)], new Map([V("hE", 7000), V("hT", 6000)]), "2026-12-02", "2026-12-02T10:00:00.000Z");
  ok(p3.valuations.find((e) => e.holdingId === "hT")?.amount === 0 && !p3.skipped.some((s) => s.unlisted) && p3.moved!.length === 0, "the token's account is gone and its deposit was read: counted there, 0 here, and no question");
  // "It's gone" lets the linked tokens be read again.
  const s5 = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await s5.saveAccount(acct());
  await s5.saveHolding(H("hE", earn));
  await s5.saveHolding(H("hT", share));
  for (const [, [e]] of events) await s5.addValuations([e!]);
  const ids: string[][] = [];
  await answerUnlisted(s5, [{ holding: H("hE", earn), value: 7000, valueOn: "2026-12-01", since: "2026-12-02", twins: [] }], new Map([["hE", "gone"]]), (x) => void ids.push([...x].sort()));
  eq(ids.join("|"), "hE,hT", "the deposit gone: its share token is read again at once");
  const s5b = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await s5b.saveAccount(acct());
  await s5b.saveHolding(H("hE", earn));
  await s5b.saveHolding(H("hT", share));
  await s5b.addValuations([events.get("hE")![0]!]);
  ids.length = 0;
  await answerUnlisted(s5b, [{ holding: H("hE", earn), value: 7000, valueOn: "2026-12-01", since: "2026-12-02", twins: [] }], new Map([["hE", "keep"]]), (x) => void ids.push(x));
  eq(ids.length, 0, "the deposit kept: nothing changed for its token, so nothing is read");
  // Another tab changed the value while the question was open.
  const s6 = await start();
  const u = asked(s6, recorded(s6, await refresh(s6, BLANK, "2026-12-02"), { checked: {} }, "2026-12-02T10:01:00.000Z")).find((x) => x.holding.name.startsWith("USDC"))!;
  await refresh(s6, { ...GOOD, usdc: 900 }, "2026-12-02");
  await answerUnlisted(s6, [u], new Map([[u.holding.id, "gone"]]), () => {});
  eq(currentHoldingValue(eventsOf(s6, u.holding.id)), 900, "read again meanwhile at $900: the answer about $2,500 changes nothing");
  await s6.saveHolding({ ...u.holding, archived: true });
  await answerUnlisted(s6, [{ ...u, value: 900 }], new Map([[u.holding.id, "gone"]]), () => {});
  eq(currentHoldingValue(eventsOf(s6, u.holding.id)), 900, "stopped by hand meanwhile: nor does an answer about $900");

  // What is asked, from this device's record alone.
  const s7 = await start();
  const usdc = named(s7, "USDC");
  const miss = (since: string, at: string): PriceChecks => ({ checked: {}, missing: { [usdc.id]: { since, at } } });
  await s7.saveHoldingEvent({ id: "t", holdingId: usdc.id, date: "2026-12-04", type: "valuation", amount: 0.5 });
  eq(asked(s7, miss("2026-12-05", "2099-01-01T00:00:00.000Z")).length, 0, "typed down to 50 cents since: not asked any more");
  await s7.saveHoldingEvent({ id: "t", holdingId: usdc.id, date: "2026-12-04", type: "valuation", amount: 2000 });
  eq(asked(s7, miss("2026-12-02", "2099-01-01T00:00:00.000Z")).map((x) => `${x.value}|${x.valueOn}|${x.since}`).join(), "2000|2026-12-04|2026-12-04", "a value from after the first day it wasn't found: the question names that later day");
  await answerUnlisted(s7, asked(s7, miss("2026-12-02", "2099-01-01T00:00:00.000Z")), new Map([[usdc.id, "keep"]]), () => {});
  eq(asked(s7, miss("2026-12-02", "2099-01-01T00:00:00.000Z")).length, 0, "answered on another device before this one looked: not asked");
  // A value dated a day ahead (a device in another time zone): an answer goes on that day, or it would be hidden.
  const ahead: HoldingEvent[] = [{ id: "auto-a", holdingId: usdc.id, date: "2026-12-06", type: "valuation", amount: 2500, note: WALLET_VALUATION_NOTE, createdAt: "2026-12-05T20:00:00.000Z" }];
  eq([keepValue(usdc, ahead, "unlisted", "2026-12-05", "2026-12-05T21:00:00.000Z")!, goneValue(usdc, ahead, "2026-12-05", "2026-12-05T21:00:00.000Z")].map((e) => `${e.date}:${currentHoldingValue([...ahead, e])}`).join(), "2026-12-06:2500,2026-12-06:0", "an answer never goes before the value it is about");
}

section("An answer counts, whatever the clocks of the devices say");
{
  const h = { id: "h" } as Holding;
  const read = (createdAt?: string): HoldingEvent => ({ id: "auto-h-2026-12-05", holdingId: "h", date: "2026-12-05", type: "valuation", amount: 300, note: WALLET_VALUATION_NOTE, ...(createdAt ? { createdAt } : {}) });
  const NOW = "2026-12-05T10:00:00.000Z";
  // The other device's clock is four minutes ahead: its reading is of 10:04.
  const ahead = read("2026-12-05T10:04:00.000Z");
  const gone = goneValue(h, [ahead], "2026-12-05", NOW);
  eq(`${gone.createdAt}|${currentHoldingValue([ahead, gone])}`, "2026-12-05T10:04:00.001Z|0", "a reading of 10:04 and \"It's gone\" at 10:00: $0, not $300");
  eq(walletAnswerOf([ahead, keepValue(h, [ahead], "unread", "2026-12-05", NOW)!].sort((a, b) => (a.createdAt! < b.createdAt! ? 1 : -1))[0]), "unread", "and a kept value is the last word too");
  eq([keepValue(h, [read("2026-12-05T09:00:00.000Z")], "unread", "2026-12-05", NOW)!, keepValue(h, [read()], "unread", "2026-12-05", NOW)!, keepValue(h, [read("zzz")], "unread", "2026-12-05", NOW)!].map((e) => e.createdAt).join(), [NOW, NOW, NOW].join(), "else it has the time it was given, also after a reading with no time, or one that isn't a time");
}

section("BUG-34: this device's record, and a second device");
{
  const now = "2026-12-05T10:00:00.000Z";
  const c = afterRun({ checked: {}, failed: { a: { at: now, reason: "x" } }, missing: { gone: { since: "2026-12-01", at: now }, b: { since: "2026-12-01", at: now } } }, { checked: ["b"], failed: [], unlisted: ["a", "zz"] }, new Set(["a", "b"]), now, true);
  eq(JSON.stringify(c.missing), JSON.stringify({ a: { since: "2026-12-05", at: now } }), "a read holding, and one that no longer exists, leave the record; a new one joins it");
  eq(c.failed, undefined, "its older failure is dropped: the wallet was read");
  const storage = (v: unknown) => ({ getItem: (k: string) => (k === PRICE_CHECKS_KEY ? JSON.stringify(v) : null) });
  eq(JSON.stringify(loadPriceChecks(storage(c)).missing), JSON.stringify(c.missing), "kept between visits");
  eq(loadPriceChecks(storage({ checked: {}, missing: { a: { since: "soon", at: now }, b: 5, c: { since: "2026-12-01", at: "x" } } })).missing, undefined, "a damaged record is left out");
  eq(loadPriceChecks(storage({ checked: {}, missing: "x" })).missing, undefined, "…also one that isn't a list");

  // Device B has the same data (a sync) and its own record.
  const a = await start();
  const rA = await refresh(a, BLANK, "2026-12-02");
  const cA = recorded(a, rA, { checked: {} }, "2026-12-02T10:01:00.000Z");
  const b = await start();
  eq(asked(b, { checked: {} }).length, 0, "the other device doesn't know until it reads the wallet itself");
  const cB = recorded(b, await refresh(b, BLANK, "2026-12-03"), { checked: {} }, "2026-12-03T10:01:00.000Z");
  eq(asked(b, cB).length, 4, "then it asks by itself");
  const sol = named(a, "SOL");
  await answerUnlisted(a, asked(a, cA), new Map(asked(a, cA).map((u) => [u.holding.id, u.holding.id === sol.id ? "gone" : "keep"])), () => {});
  // The answers are values of the holdings: a sync brings them over like any other.
  for (const e of a.getState().holdingEvents.filter((x) => walletAnswerOf(x))) await b.addValuations([e]);
  eq(asked(b, cB).length, 0, "answered on one device: the other stops asking once it has the answers");
  eq(counted(b), 34500, "…and counts the same, $34,500");
  // The answers differ: kept on one, then called gone on the other.
  const usdc = named(b, "USDC");
  const later = "2099-01-01T00:00:00.000Z";
  await b.addValuations([{ id: walletAnswerId("gone", usdc.id, "2026-12-02"), holdingId: usdc.id, date: "2026-12-02", type: "valuation", amount: 0, note: WALLET_VALUATION_NOTE, createdAt: later }]);
  eq(asked(b, cB).map((u) => u.holding.id).join(), "", "(the kept value is the newer day's, and this device last looked before it was kept)");
  const cB2 = recorded(b, await refresh(b, BLANK, tomorrow(todayIso())), cB, "2099-02-01T00:00:00.000Z");
  eq(asked(b, cB2).map((u) => u.holding.id).join(), usdc.id, "kept on one device and called gone later on another: asked again rather than decided unseen");
  eq(counted(b), 34500, "…with the money still counted meanwhile");
}

section("BUG-21: who isn't read any more, and why");
{
  const store = await start();
  const s = store.getState();
  const ev = eventsByHolding(s);
  const why = (accounts: Account[], holdings = s.holdings) => {
    const list = unreadHoldings(accounts, holdings, ev);
    return `${[...new Set(list.map((u) => u.why))].join()}|${list.length}|${list.reduce((t, u) => t + u.value, 0)}|${list.filter((u) => u.kept).length}`;
  };
  eq(why([acct()]), "|0|0|0", "the wallet is read: nothing to say");
  eq(why([acct({ wallet: undefined })]), "no-address|4|44500|0", "the address removed: four holdings, $44,500");
  eq(why([acct({ wallet: { chain: "solana", address: "  " } })]), "no-address|4|44500|0", "…or left blank");
  eq(why([acct({ archived: true })]), "archived|4|44500|0", "the account archived");
  eq(why([]), "no-account|4|44500|0", "the account gone");
  eq(why([acct({ wallet: { chain: "evm", address: EVM1 } })]), "other-kind|4|44500|0", "the address changed to an EVM one");
  eq(why([acct({ wallet: { chain: "solana", address: "not an address" } })]), "bad-address|4|44500|0", "an address that isn't one");
  eq(why([acct({ wallet: undefined })], s.holdings.map((h) => ({ ...h, archived: true }))), "|0|0|0", "stopped holdings count nothing");
  eq(why([acct({ wallet: undefined })], s.holdings.map((h) => ({ ...h, onchain: undefined }))), "|0|0|0", "holdings that aren't from a wallet aren't looked at");
  // Below $1, and a loan worth less than its debt.
  const small = (amount: number) => unreadHoldings([], [named(store, "SOL")], new Map([[named(store, "SOL").id, [{ id: "v", holdingId: named(store, "SOL").id, date: "2026-12-01", type: "valuation", amount }]]])).length;
  eq([small(0.99), small(1), small(-1), small(-0.5)].join(), "0,1,1,0", "99 cents isn't asked about; $1 is, and so is a debt of $1");

  // Another account has the same address and wallet holdings: the smallest id reads.
  const twin: Holding = { ...named(store, "SOL"), id: "hTwin", accountId: "a0" };
  const evT = new Map(ev).set("hTwin", [{ id: "auto-hTwin-2026-12-01", holdingId: "hTwin", date: "2026-12-01", type: "valuation", amount: 10000, note: WALLET_VALUATION_NOTE, createdAt: "2026-12-01T10:00:00.000Z" }]);
  const two = unreadHoldings([acct(), acct({ id: "a0", name: "Copy" })], [...s.holdings, twin], evT);
  ok(two.length === 4 && two.every((u) => u.why === "other-account" && u.reader?.id === "a0"), "the same address on two accounts with holdings: the other's four aren't read");
  eq(two.filter((u) => u.twins.length > 0).map((u) => `${u.holding.name.split(" ·")[0]}|${u.twins.map((t) => `${t.account!.name} ${t.value} ${t.same}`)}`).join(), "SOL|Copy 10000 false", "…and SOL is the one that may count twice (the other reading doesn't say from which wallet it is)");
  const none = new Map(evT).set("hTwin", evT.get("hTwin")!.map((e) => ({ ...e, amount: 0 })));
  ok(unreadHoldings([acct(), acct({ id: "a0", name: "Copy" })], [...s.holdings, twin], none).every((u) => u.twins.length === 0), "…unless the other one is at 0");
  const keptSol = (beside: string[]) => new Map(evT).set(named(store, "SOL").id, [...evT.get(named(store, "SOL").id)!, keepValue(named(store, "SOL"), evT.get(named(store, "SOL").id)!, "unread", "2026-12-02", "2026-12-02T10:00:00.000Z", beside)!]);
  const keptIn = (events: typeof evT) => unreadHoldings([acct(), acct({ id: "a0", name: "Copy" })], [...s.holdings, twin], events).filter((u) => u.kept).length;
  eq([keptIn(keptSol(["hTwin"])), keptIn(keptSol([])), keptIn(keptSol(["hOther"]))].join(), "1,0,0", "kept, and shown with the other one: not asked again; not shown with it, or with a third one: asked, whatever the times of the readings");
  // The refresh says that an account isn't read, unless the screens already ask about its holdings.
  const copies = [acct(), acct({ id: "a0", name: "Copy" })];
  const note = (amount: number) => planWalletRefresh([], copies, [named(store, "SOL"), twin], new Map(evT).set(named(store, "SOL").id, evT.get("hTwin")!.map((e) => ({ ...e, holdingId: named(store, "SOL").id, amount }))), "2026-12-02", "2026-12-02T10:00:00.000Z").notes.filter((n) => n.name === "Phantom").length;
  eq([note(10000), note(0.5)].join(), "0,1", "an account that isn't read, with $10,000: asked about on the screens; with 50 cents: a line in the refresh");
}

section("BUG-21: asked before the change is saved, and saved with it");
{
  const store = await start();
  const s = store.getState();
  const by = (after: Account) => unreadBy(after, s.accounts, s.holdings, eventsByHolding(s)).map((u) => u.value).sort((x, y) => x - y).join();
  eq(by(acct({ wallet: undefined })), "2500,7000,10000,25000", "removing the address asks about all four");
  eq(by(acct({ archived: true })), "2500,7000,10000,25000", "so does archiving");
  eq(by(acct({ name: "New name" })), "", "renaming asks nothing");
  eq(by(acct({ wallet: { chain: "solana", address: base58Encode(new Uint8Array(32).fill(8)) } })), "", "another Solana address: the holdings go on with that wallet, nothing is left unread");
  const bare = acct({ wallet: undefined });
  eq(unreadBy({ ...bare, name: "New name" }, [bare], s.holdings, eventsByHolding(s)).length, 0, "an account whose holdings are unread already: a rename doesn't ask");
  eq(by(acct({ id: "new", wallet: undefined })), "", "an account that doesn't exist yet leaves nothing unread");

  // An answer that no longer fits changes nothing: the wallet is read after all, or the owner stopped one by hand.
  await answer(store, [named(store, "SOL")], "stop");
  await answer(store, [named(store, "USDC")], "keep");
  ok(counted(store) === 44500 && store.getState().holdingEvents.length === 4, "answered while the address was put back in another tab: nothing is stopped or kept");
  const hand = await start();
  await hand.saveHolding({ ...named(hand, "SOL"), archived: true });
  await answer(hand, [named(hand, "SOL")], "stop", acct({ wallet: undefined }));
  eq(named(hand, "SOL").stoppedCountingOn, undefined, "one stopped by hand meanwhile stays that way");

  // Stop counting, with the archiving.
  await answer(store, s.holdings, "stop", acct({ archived: true }));
  eq(counted(store), 0, "stopped: $0");
  ok(store.getState().accounts[0]!.archived === true && store.getState().holdings.every((h) => h.archived === true && h.stoppedCountingOn === todayIso() && h.editedAt !== undefined), "the account is archived and each holding says since when it is stopped");
  eq(store.getState().holdingEvents.length, 4, "no value was changed or added");
  eq(unreadOf(store).length, 0, "nothing left to ask");

  // Unarchived and read again: back to normal, no doubles.
  const now = store.getState();
  const again = (after: Account): number => readAgainBy(after, now.accounts, now.holdings).length;
  eq([again(acct()), again(acct({ archived: true, name: "New name" })), again(acct({ wallet: { chain: "evm", address: EVM1 } }))].join(), "4,0,0", "unarchiving says that four wait for a refresh; a rename, or an address of the other kind, doesn't");
  eq(readAgainBy(acct(), now.accounts, now.holdings.map((h) => ({ ...h, stoppedCountingOn: undefined }))).length, 0, "nor do holdings stopped by hand");
  eq(readAgainBy(acct(), [acct()], now.holdings).length, 0, "nor an account that is read already");
  await store.saveAccount(acct());
  eq(counted(store), 0, "unarchiving alone counts nothing yet");
  const stoppedAt = named(store, "SOL").editedAt!;
  await new Promise((r) => setTimeout(r, 5));
  const r = await refresh(store, { ...GOOD, solPrice: 110 }, tomorrow(todayIso()));
  eq(counted(store), 45500, "read again: SOL 100 x $110 + the other $34,500");
  ok(store.getState().holdings.length === 4 && r.done.created.length === 0 && store.getState().holdings.every((h) => h.archived === undefined && h.stoppedCountingOn === undefined), "the same four holdings, no second set");
  eq(r.done.resumed!.length, 4, "(all four came back)");
  ok(named(store, "SOL").editedAt! > stoppedAt && editTime(named(store, "SOL")) === Date.parse(stoppedAt), "marked as the app's doing, so a merge doesn't take it for a later edit of the owner");
  const notes = walletReport(r.wallets, r.done).notes;
  ok(notes.length === 4 && notes.some((n) => n.name.startsWith("SOL") && n.reason === "the wallet was read and has it, so it counts again, as $11,000.00"), "and the banner says so, with the amounts");
  eq(walletReport(r.wallets, { ...r.done, resumed: [] }).notes.length, 0, "but not when it wasn't saved");
}

section("BUG-21: kept at its value");
{
  const store = await start();
  const s = store.getState();
  await answer(store, s.holdings, "keep", acct({ wallet: undefined }));
  eq(counted(store), 44500, "kept: $44,500 still");
  eq(unanswered(store), "", "and not asked again");
  const sol = named(store, "SOL");
  const ev = eventsOf(store, sol.id);
  const age = valueAge(refreshCanValue(sol, ev, walletAccounts(store.getState().accounts, store.getState().holdings)), ev, todayIso())!;
  eq(`${age.source}|${age.date}|${age.old}`, `kept|${todayIso()}|false`, "the card says it was kept, and when");
  eq(valueAge(true, ev, new Date(Date.parse(todayIso()) + 40 * 86_400_000).toISOString().slice(0, 10))!.old, false, "after 40 days not old yet: a refresh has nothing to put in its place");
  // The owner types a new value a month later.
  const typedDay = "2099-01-01";
  await store.saveHoldingEvent({ id: "t", holdingId: sol.id, date: typedDay, type: "valuation", amount: 12000 });
  ok(unanswered(store) === "" && counted(store) === 46500, "a value typed later counts ($46,500) and brings no question");
  // The amount of the answer itself corrected by hand: its note goes, the answer stays.
  await store.deleteHoldingEvent("t");
  const mark = eventsOf(store, sol.id).find(isKeptMark)!;
  await store.saveHoldingEvent({ ...mark, amount: 11000, note: undefined });
  ok(unanswered(store) === "" && counted(store) === 45500, "the kept value corrected by hand: still an answer");
  eq(valueAge(false, eventsOf(store, sol.id), todayIso())!.source, "typed", "…and shown as typed");
  // A new reason is a new question.
  const now = store.getState();
  eq(unreadBy({ ...now.accounts[0]!, archived: true }, now.accounts, now.holdings, eventsByHolding(now)).length, 4, "archiving the account later asks once more");
  // The address put back.
  await store.saveAccount(acct());
  const back = await refresh(store, GOOD, tomorrow(todayIso()));
  ok(counted(store) === 44500 && back.done.written.length === 4 && store.getState().holdings.length === 4, "the address back and read: each kept value is replaced by a reading, even the ones that are the same");
  await store.saveAccount(acct({ wallet: undefined }));
  eq(unreadOf(store).filter((u) => !u.kept).length, 4, "removed once more after that (on another device, say): asked again");
  // A buy recorded before keeping: the kept value isn't a reading, so the return stays out.
  const b = await start();
  const usdc = named(b, "USDC");
  await b.saveHoldingEvent({ id: "b1", holdingId: usdc.id, date: "2026-12-02", type: "buy", units: 500, price: 1, createdAt: "2026-12-02T10:00:00.000Z" });
  await answer(b, [usdc], "keep", acct({ wallet: undefined }));
  const evU = eventsOf(b, usdc.id);
  ok(currentHoldingValue(evU) === 2500 && holdingPnl(evU).absoluteGain === null && holdingXirr(evU, { asOf: todayIso() }) === null, "kept with a buy recorded after the last reading: $2,500 counts, and no gain is made up");
}

section("BUG-21: moving the address to another account");
{
  // The answer decides whether the money counts once or twice, and twice is never silent.
  const moved = async (a: UnreadAnswer) => {
    const store = await start();
    await answer(store, store.getState().holdings, a, acct({ wallet: undefined }));
    await store.saveAccount(acct({ id: "a2", name: "Ledger" }));
    await refresh(store, GOOD, tomorrow(todayIso()));
    return store;
  };
  const stop = await moved("stop");
  eq(counted(stop), 44500, "stopped in the old account, read in the new one: counted once");
  eq(unanswered(stop), "", "no question");
  eq(stop.getState().holdings.filter((h) => !h.archived).map((h) => h.accountId).join(), "a2,a2,a2,a2", "by the new account's holdings");
  // Both accounts have the address again: the one that counts goes on reading.
  await stop.saveAccount(acct());
  eq(walletAccounts(stop.getState().accounts, stop.getState().holdings).map((a) => a.id).join(), "a2", "the address back on the old one too: the new one still reads");
  await refresh(stop, GOOD, "2099-01-02");
  eq(counted(stop), 44500, "…and the stopped ones stay stopped: counted once");
  const keep = await moved("keep");
  eq(counted(keep), 89000, "kept in the old account and read in the new one: twice the money, as the owner chose");
  const q = unreadOf(keep);
  ok(q.length === 4 && q.every((u) => !u.kept && u.twins.map((t) => `${t.account!.name}|${t.value === u.value}|${t.same}`).join() === "Ledger|true|true"), "but they answered before the new account had it: asked again, and told that the money counts twice, for sure");
  const first = keep.getState().holdings.filter((h) => h.accountId === "a1");
  // The reading of the other account is dated a day after this answer: what was shown is what counts.
  await answer(keep, first, "keep");
  eq(unanswered(keep), "", "kept once more, knowing that: quiet");
  await refresh(keep, { ...GOOD, solPrice: 120 }, "2099-01-05");
  eq(unanswered(keep), "", "…also after the other account's next reading");
  await answer(keep, first, "stop");
  eq(counted(keep), 46500, "or stopped: counted once (SOL at $120 by then: $12,000 + $34,500)");

  // Two accounts, holdings stopped in one: it is the one that reads when nothing else says so.
  const h = (accountId: string, over: Partial<Holding>): Holding => ({ id: `h${accountId}`, name: "x", personId: "p1", accountId, assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: solLink, ...over });
  const pair = [acct({ id: "a1" }), acct({ id: "a2" })];
  eq(walletReaders(pair, [h("a2", { archived: true, stoppedCountingOn: "2026-12-01" })]).readers[0]!.id, "a2", "the account whose holdings can come back reads, before the smallest id");
  eq(walletReaders(pair, [h("a2", { archived: true })]).readers[0]!.id, "a1", "holdings stopped by hand don't make it the reader");
  eq(walletReaders(pair, [h("a2", {}), h("a2", { id: "old", archived: true })]).readers[0]!.id, "a2", "an account with one that counts and one stopped by hand is still the reader");
  eq(walletReaders(pair, [h("a1", { archived: true, stoppedCountingOn: "2026-12-01" }), h("a2", {})]).readers[0]!.id, "a2", "holdings that count go before ones that could come back");
}

section("BUG-21: what comes back, and what doesn't");
{
  const share: OnchainLink = { kind: "token", mint: JL, symbol: "jlUSDC" };
  const earn: OnchainLink = { kind: "jupiter-earn", mint: JL };
  const H = (id: string, onchain: OnchainLink, over: Partial<Holding> = {}): Holding => ({ id, name: id, personId: "p1", accountId: "a1", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain, ...over });
  const off = { archived: true, stoppedCountingOn: "2026-12-01" };
  const pos = (link: OnchainLink, valueUsd: number | null, receipts?: string[]) => ({ link, name: "n", valueUsd, detail: "d", ...(receipts ? { receipts } : {}) });
  const read = (positions: WalletRead["positions"], sources: string[], complete = sources): WalletRead => ({ accountId: "a1", positions, answered: new Set(sources), complete: new Set(complete), empty: new Set(), problems: [] });
  const plan = (r: WalletRead, holdings: Holding[], only?: Set<string>) => planWalletRefresh([r], [acct()], holdings, new Map(), "2026-12-05", "2026-12-05T10:00:00.000Z", only);
  const says = (p: ReturnType<typeof plan>) => `${p.resume!.map((x) => `${x.id}=${x.value}`).join()}|${p.valuations.map((v) => `${v.holdingId}=${v.amount}`).join()}|${p.create.length}`;
  const T = linkKey(solLink);
  eq(says(plan(read([pos(solLink, 50)], [T]), [H("h", solLink, off)])), "h=50|h=50|0", "found again: it counts again, with today's value");
  eq(says(plan(read([pos(solLink, 50)], [T]), [H("h", solLink, { archived: true })])), "||0", "one stopped by hand (Stop tracking) stays stopped");
  eq(says(plan(read([pos(solLink, 0.009)], [T]), [H("h", solLink, off)])), "||0", "less than a cent doesn't bring it back");
  eq(says(plan(read([pos(solLink, 0.01)], [T]), [H("h", solLink, off)])), "h=0.01|h=0.01|0", "a cent does");
  eq(says(plan(read([pos(solLink, 2e12)], [T]), [H("h", solLink, off)])), "||0", "a garbled amount doesn't");
  eq(says(plan(read([pos(solLink, 50)], []), [H("h", solLink, off)])), "||0", "nor a position from a source that didn't answer");
  eq(says(plan(read([], [T]), [H("h", solLink, off)])), "||0", "not in the wallet: stays stopped, and nothing is asked");
  const unpriced = plan(read([pos(solLink, null)], [T]), [H("h", solLink, off)]);
  ok(says(unpriced) === "||0" && unpriced.skipped[0]!.reason === "doesn't count again yet: no price for d", "no price: not yet, and it says so");
  eq(says(plan(read([pos(solLink, 50)], [T]), [H("h", solLink, off)], new Set(["other"]))), "||0", "a refresh of one other holding brings nothing back");
  eq(says(plan(read([pos(solLink, 50)], [T]), [H("h", solLink, off), H("new", solLink)])), "|new=50|0", "another holding already counts the position: no second one");
  eq(says(plan(read([pos(solLink, 50)], [T]), [H("b", solLink, off), H("a", solLink, off)])), "a=50|a=50|0", "two stopped for one position: only one comes back");
  // A deposit and its share token, both stopped.
  const S = [linkKey(share), "jupiter-earn"];
  eq(says(plan(read([pos(share, 7000), pos(earn, 7000, [linkKey(share)])], S), [H("t", share, off), H("e", earn, off)])), "e=7000|e=7000|0", "a deposit and its share token: the deposit comes back, the token it counts doesn't");
  eq(says(plan(read([pos(share, 7000), pos(earn, 7000, [linkKey(share)])], S), [H("a", share, off), H("z", earn, off)])), "z=7000|z=7000|0", "…whichever of the two has the smaller id: $7,000 counts once, in the deposit");
  const waiting = plan(read([pos(share, 7000)], S, [linkKey(share)]), [H("t", share, off), H("e", earn)]);
  ok(says(waiting) === "||0" && waiting.skipped.some((x) => x.name === "t" && x.reason.startsWith("doesn't count again yet: e couldn't be read this time")), "its deposit can't be read: the token waits");

  // A value typed in today is what counts, so that is the one the banner names.
  const typedToday = (date: string) => new Map([["h", [{ id: "t", holdingId: "h", date, type: "valuation" as const, amount: 4671.4 }]]]);
  const line = (date: string): string => {
    const p = planWalletRefresh([read([pos(solLink, 9486.85)], [T])], [acct()], [H("h", solLink, off)], typedToday(date), "2026-12-05", "2026-12-05T10:00:00.000Z");
    return movedMoney({ plan: p, problems: [] }, { created: [], updated: 0, written: [], resumed: ["h"] }).map((n) => n.reason).join();
  };
  eq(line("2026-12-05"), "the wallet was read and has it, so it counts again, at the value you entered, $4,671.40", "$9,486.85 read, but $4,671.40 was typed today and counts: the banner says $4,671.40");
  eq(line("2026-12-04"), "the wallet was read and has it, so it counts again, as $9,486.85", "typed yesterday: today's reading counts, and is the one named");
  eq(movedMoney({ failed: "x" }).length + movedMoney(null).length, 0, "a refresh that failed, or had nothing to read, moved nothing");

  // The store decides again from what is stored.
  const store = await start();
  const sol = named(store, "SOL");
  const resume = [{ id: sol.id, name: sol.name, value: 1 }];
  const apply = (over: object = {}) => store.applyWalletRefresh({ date: "2026-12-05", create: [], valuations: [], resume, ...over });
  eq((await apply()).resumed.length, 0, "one that counts isn't brought back");
  await store.saveHolding({ ...sol, stoppedCountingOn: "2026-12-01" });
  eq((await apply()).resumed.length, 0, "…nor one v1.1.0 tracked again, with the day still on it");
  await store.saveHolding({ ...sol, archived: true });
  eq((await apply()).resumed.length, 0, "one stopped by hand meanwhile stays stopped");
  await store.saveHolding({ ...sol, archived: true, stoppedCountingOn: "2026-12-01" });
  await store.saveAccount(acct({ archived: true }));
  eq((await apply()).resumed.length, 0, "nor when its account was archived meanwhile");
  await store.saveAccount(acct());
  const v = store.getState().version;
  eq((await apply()).resumed.join(), sol.id, "else it counts again");
  ok(store.getState().version === v + 1 && named(store, "SOL").archived === undefined, "in one write");
}

section("BUG-21: Stop counting and Count again on one holding");
{
  const store = await start();
  const sol = () => named(store, "SOL");
  const none = (): void => {};
  await toggleTracking(store, sol(), none);
  ok(sol().archived === true && sol().stoppedCountingOn === undefined, "Stop tracking on one that is read: as before, no more than archived");
  await toggleTracking(store, sol(), none);
  ok(sol().archived === undefined && eventsOf(store, sol().id).length === 1, "Track again: as before, no value written");
  // v1.1.0 tracked it again and left the day on it.
  await store.saveHolding({ ...sol(), stoppedCountingOn: "2026-12-01" });
  await toggleTracking(store, sol(), none);
  await refresh(store, GOOD, "2026-12-05");
  ok(sol().archived === true && sol().stoppedCountingOn === undefined, "stopped by hand with an old day left on it: a read doesn't bring it back");
  await toggleTracking(store, sol(), none);
  await store.saveAccount(acct({ wallet: undefined }));
  await toggleTracking(store, sol(), none);
  ok(sol().archived === true && sol().stoppedCountingOn === todayIso(), "stopped while nothing reads it: it comes back by itself when it is read again");
  eq(unanswered(store).split("; ").length, 3, "the other three are still asked about");
  await toggleTracking(store, sol(), none);
  ok(sol().archived === undefined && sol().stoppedCountingOn === undefined && counted(store) === 44500, "Count again: at its last value");
  eq(unanswered(store).split("; ").length, 3, "…which is the owner's answer, so it isn't asked about");
  await store.deleteHoldingEvent(walletAnswerId("unread", sol().id, todayIso()));
  eq(unanswered(store).split("; ").length, 4, "the answer removed from the history: asked again");
}

// -- the same money in two holdings ------------------------------------------
// Two made-up wallets. W1 holds SOL at $1,000 and a loan position OB1 at $25,000; W2 holds SOL at $50,000.
const W2 = base58Encode(new Uint8Array(32).fill(8));
const loanLink = (key: string): OnchainLink => ({ kind: "kamino", section: "lending", key });
type Held = Record<string, readonly (readonly [OnchainLink, number])[]>;
const HELD: Held = { [W1]: [[solLink, 1000], [loanLink("OB1"), 25000]], [W2]: [[solLink, 50000]] };
const at = (id: string, address?: string, over: Partial<Account> = {}): Account => ({ id, name: `Acc ${id}`, type: "crypto", currency: "USD", personId: "p1", ...(address ? { wallet: { chain: "solana", address } } : {}), ...over });
/** Every wallet read on `day`; for the accounts of `down`, no service answered. */
const readHeld = async (store: PortfolioStore, held: Held, day: string, down: readonly string[] = [], hour = 10) => {
  const s = store.getState();
  const reads = walletAccounts(s.accounts, s.holdings).map((a): WalletRead => {
    const sources = new Set(down.includes(a.id) ? [] : [linkKey(solLink), "kamino:lending", "jupiter-borrow"]);
    return { accountId: a.id, positions: down.includes(a.id) ? [] : (held[a.wallet!.address] ?? []).map(([link, valueUsd]) => ({ link, name: link.kind, valueUsd, detail: "" })), answered: sources, complete: sources, empty: new Set(), problems: [] };
  });
  const plan = planWalletRefresh(reads, s.accounts, s.holdings, eventsByHolding(s), day, `${day}T${hour}:00:00.000Z`);
  return { plan, done: await store.applyWalletRefresh(plan) };
};
const storeOf = async (...accounts: Account[]): Promise<PortfolioStore> => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "A" });
  for (const a of accounts) await store.saveAccount(a);
  return store;
};
const beside = (twins: readonly Twin[]): string => twins.map((t) => `${t.account?.name ?? "none"} ${t.value} ${t.same ? "same" : "maybe"}`).join(" + ");
/** The open questions: holding, why, and what counts beside it. */
const open = (store: PortfolioStore, checks?: PriceChecks): string => {
  const s = store.getState();
  const ev = eventsByHolding(s);
  return [
    ...unreadHoldings(s.accounts, s.holdings, ev, checks?.missing).filter((u) => !u.kept).map((u) => `${u.holding.accountId}/${u.holding.name.split(" ·")[0]} ${u.why} [${beside(u.twins)}]`),
    ...unlistedHoldings(checks?.missing, s.accounts, s.holdings, ev).map((u) => `${u.holding.accountId}/${u.holding.name.split(" ·")[0]} ${u.again ? "again" : "unlisted"} [${beside(u.twins)}]`),
  ].sort().join("; ");
};
const inAccount = (store: PortfolioStore, id: string, kind = "token"): Holding => store.getState().holdings.find((h) => h.accountId === id && h.onchain!.kind === kind)!;
const DAY = [1, 2, 3, 4, 5].map((n) => new Date(Date.parse(todayIso()) + n * 86_400_000).toISOString().slice(0, 10)) as [string, string, string, string, string];

section("BUG-21: the same money in two holdings: which wallet a value is from");
{
  const store = await storeOf(at("a", W1), at("c", W2));
  await readHeld(store, HELD, "2026-12-01");
  eq(counted(store), 76000, "(W1: $1,000 + $25,000; W2: $50,000)");
  eq([walletReadFrom(eventsOf(store, inAccount(store, "a").id)), walletReadFrom(eventsOf(store, inAccount(store, "c").id))].join(), [walletTag({ chain: "solana", address: W1 }), walletTag({ chain: "solana", address: W2 })].join(), "each reading says which wallet it is from");
  ok(!JSON.stringify(store.getState().holdingEvents).includes(W1) && walletTag({ chain: "solana", address: "x" }) === undefined, "…with a mark, not the address");
  const s = store.getState();
  const archived = at("c", W2, { archived: true });
  eq(unreadBy(archived, s.accounts, s.holdings, eventsByHolding(s)).map((u) => `${u.value} [${beside(u.twins)}]`).join(), "50000 []", "archiving c asks about its $50,000 and doesn't name a: that SOL is in another wallet");
  await answer(store, [inAccount(store, "c")], "keep", archived);
  await store.saveAccount(at("b", W2));
  await readHeld(store, HELD, DAY[0]);
  eq(counted(store), 126000, "c kept, and its address on the new account b: the $50,000 is there twice");
  eq(open(store), "c/token archived [Acc b 50000 same]", "asked, with b named: surely the same money. a isn't named");
  await answer(store, [inAccount(store, "c")], "keep");
  await readHeld(store, { ...HELD, [W2]: [[solLink, 51000]] }, DAY[1]);
  eq(`${open(store)}|${counted(store)}`, "|127000", "both kept, having seen that: not asked again, also after b's next reading");
  await answer(store, [inAccount(store, "c")], "stop");
  eq(counted(store), 77000, "or stopped: $1,000 + $25,000 + b's $51,000");

  // The account gets another wallet that holds the same amount: that is other money.
  const swap = await storeOf(at("a", W1));
  await readHeld(swap, { [W1]: [[solLink, 500]] }, "2026-12-01");
  await swap.saveAccount(at("a", W2));
  const r = await readHeld(swap, { [W2]: [[solLink, 500]] }, "2026-12-02");
  eq(`${r.done.updated}|${walletReadFrom(eventsOf(swap, inAccount(swap, "a").id)) === walletTag({ chain: "solana", address: W2 })}`, "1|true", "$500 in the new wallet as in the old one: written, as it is from another wallet");
  eq((await readHeld(swap, { [W2]: [[solLink, 500]] }, "2026-12-03")).done.updated, 0, "…and not written again the next day");
}

section("BUG-21: one EVM address, pasted in another letter case");
{
  const eth: OnchainLink = { kind: "evm-token", chain: "base", address: "native", symbol: "ETH", decimals: 18 };
  const evmAt = (id: string, address: string): Account => ({ ...at(id), wallet: { chain: "evm", address } });
  const lower = evmAt("a", EVM1);
  const upper = evmAt("b", `0x${"AB".repeat(20)}`);
  eq(`${walletTag(lower.wallet) === walletTag(upper.wallet)}|${walletAccounts([lower, upper], []).map((a) => a.id)}`, "true|a", "one wallet: one mark, and one account reads it");
  const h = (id: string): Holding => ({ id: walletHoldingId(id, eth), name: `ETH · ${id}`, personId: "p1", accountId: id, assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: eth });
  const read = (a: Account): [string, HoldingEvent[]] => [h(a.id).id, [{ id: `auto-${a.id}`, holdingId: h(a.id).id, date: "2026-12-01", type: "valuation", amount: 700, note: WALLET_VALUATION_NOTE, readFrom: walletTag(a.wallet) }]];
  const list = unreadHoldings([lower, upper], [h("a"), h("b")], new Map([read(lower), read(upper)]));
  eq(list.map((u) => `${u.account!.id} ${u.why} ${u.reader?.id} [${beside(u.twins)}]`).join(), "b other-account a [Acc a 700 same]", "the $700 in both is asked about, as surely the same");
}

section("BUG-21: the same money in two holdings: values that don't say from which wallet");
{
  const bare = async () => {
    const store = await storeOf(at("a", W1), at("c", W2));
    await readHeld(store, HELD, "2026-12-01");
    return store;
  };
  /** As an older copy of the app writes a reading. */
  const unmarked = async (store: PortfolioStore, id: string): Promise<void> => {
    const last = eventsOf(store, id).at(-1)!;
    await store.addValuations([{ ...last, id: `auto-${id}-2026-12-02`, date: "2026-12-02", createdAt: "2026-12-02T10:00:00.000Z", readFrom: undefined }]);
  };
  const asks = (store: PortfolioStore, after: Account): string => {
    const s = store.getState();
    return unreadBy(after, s.accounts, s.holdings, eventsByHolding(s)).map((u) => beside(u.twins)).join();
  };
  const gone = at("c", W2, { archived: true });
  // c's own last reading has no mark, and none before it: nothing says which wallet it was.
  const old = await bare();
  for (const e of old.getState().holdingEvents) await old.addValuations([{ ...e, readFrom: undefined }]);
  eq(asks(old, gone), "Acc a 1000 maybe", "values from before this version: a's SOL may be the same money");
  await answer(old, [inAccount(old, "c")], "keep", gone);
  await readHeld(old, HELD, DAY[0]);
  eq(open(old), "", "kept beside it once: not asked about that pair again");
  // a was read by an older copy of the app since, which may not have had a change of a's address yet.
  const mixed = await bare();
  await unmarked(mixed, inAccount(mixed, "a").id);
  eq(asks(mixed, gone), "Acc a 1000 maybe", "a's last reading by an older copy doesn't say from which wallet: it may be the same money");

  // More than one: the ones that surely are the same first, then by amount.
  const many = await storeOf(at("a", W1), at("c", W2), at("d", base58Encode(new Uint8Array(32).fill(11))), at("e", base58Encode(new Uint8Array(32).fill(12))));
  const wide: Held = { ...HELD, [many.getState().accounts[2]!.wallet!.address]: [[solLink, 90000]], [many.getState().accounts[3]!.wallet!.address]: [[solLink, 70]] };
  await readHeld(many, wide, "2026-12-01");
  for (const id of ["a", "d", "e"]) for (const e of eventsOf(many, inAccount(many, id).id)) await many.addValuations([{ ...e, readFrom: undefined }]);
  await answer(many, [inAccount(many, "c")], "keep", gone);
  await many.saveAccount(at("b", W2));
  await readHeld(many, wide, DAY[0], ["a", "d", "e"]);
  const twins = unreadOf(many).find((u) => u.holding.accountId === "c")!.twins;
  eq(beside(twins), "Acc b 50000 same + Acc d 90000 maybe + Acc a 1000 maybe + Acc e 70 maybe", "b's is the same for sure and comes first, though d's is larger");
}

section("BUG-21: the same money in two holdings: every order of answers");
{
  const one: Held = { [W1]: [[solLink, 10000], [loanLink("OB1"), 25000]] };
  const without = (id: string): Account => at(id);
  // The address goes from b to a and back, with Stop and then Keep.
  const back = await storeOf(at("b", W1), at("a"));
  await readHeld(back, one, "2026-12-01");
  await answer(back, back.getState().holdings, "stop", without("b"));
  await back.saveAccount(at("a", W1));
  await readHeld(back, one, "2026-12-02");
  eq(counted(back), 35000, "(moved to a: counted once)");
  await answer(back, back.getState().holdings.filter((h) => h.accountId === "a"), "keep", without("a"));
  await back.saveAccount(at("b", W1));
  eq(open(back), "", "(a kept while b's were stopped)");
  await readHeld(back, one, DAY[0]);
  eq(`${counted(back)}|${open(back)}`, "70000|a/kamino no-address [Acc b 25000 same]; a/token no-address [Acc b 10000 same]", "b's come back by themselves: $70,000, and both pairs are asked about");

  // Kept together, then the other one is stopped and comes back: the answer was about before.
  await answer(back, back.getState().holdings.filter((h) => h.accountId === "a"), "keep");
  eq(open(back), "", "(both pairs kept)");
  await answer(back, back.getState().holdings.filter((h) => h.accountId === "b"), "stop", without("b"));
  eq(counted(back), 35000, "(b's stopped once more)");
  await back.saveAccount(at("b", W1));
  await readHeld(back, one, DAY[1]);
  eq(open(back), "a/kamino no-address [Acc b 25000 same]; a/token no-address [Acc b 10000 same]", "they come back once more: asked again, as the last word was to count only one");
  // The same for one that was deleted, and found again.
  await answer(back, back.getState().holdings.filter((h) => h.accountId === "a"), "keep");
  await back.deleteHolding(inAccount(back, "b").id);
  eq(open(back), "", "(b's SOL deleted)");
  await readHeld(back, one, DAY[2]);
  eq(open(back), "a/token no-address [Acc b 10000 same]", "a deleted holding the wallet still has is made again: asked about, and the pair that stayed isn't");

  // An open question about a doesn't go away when b's account is archived and b's is kept.
  const sol: Held = { [W1]: [[solLink, 10000]] };
  const both = await storeOf(at("a", W1));
  await readHeld(both, sol, "2026-12-01");
  await answer(both, [inAccount(both, "a")], "keep", without("a"));
  await both.saveAccount(at("b", W1));
  await readHeld(both, sol, DAY[0]);
  const s = both.getState();
  const archived = at("b", W1, { archived: true });
  const shown = unreadBy(archived, s.accounts, s.holdings, eventsByHolding(s));
  eq(shown.map((u) => `${u.holding.accountId} ${u.value} [${beside(u.twins)}]`).join(), "b 10000 [Acc a 10000 same]", "archiving b names a's $10,000 beside b's");
  await answerUnread(both, shown.map((u) => ({ ...u, twins: [] })), "keep", archived);
  eq(open(both), "a/token no-address [Acc b 10000 same]; b/token archived [Acc a 10000 same]", "kept in a window that didn't show the pair (another tab made one of them meanwhile): both are asked about");
  await answer(both, [inAccount(both, "b")], "keep");
  eq(`${open(both)}|${counted(both)}`, "|20000", "one answer that showed the two settles it for both");
  await both.saveHoldingEvent({ id: "t2", holdingId: inAccount(both, "b").id, date: DAY[2], type: "valuation", amount: 9000 });
  eq(`${open(both)}|${counted(both)}`, "|19000", "a new value typed for the kept one, as the window says to: still not asked");
  await both.saveHoldingEvent({ id: "t", holdingId: inAccount(both, "a").id, date: DAY[3], type: "valuation", amount: 0.5 });
  eq(open(both), "", "one that is worth 50 cents by now isn't asked about");
}

section("BUG-21: Count again beside another holding of the same position");
{
  const sol: Held = { [W1]: [[solLink, 10000]] };
  const moved = async (): Promise<PortfolioStore> => {
    const store = await storeOf(at("a", W1), at("b"));
    await readHeld(store, sol, "2026-12-01");
    await answer(store, store.getState().holdings, "stop", at("a"));
    await store.saveAccount(at("b", W1));
    await readHeld(store, { [W1]: [[solLink, 11000]] }, DAY[0]);
    return store;
  };
  const twinsOf = (store: PortfolioStore, id: string): Twin[] => {
    const s = store.getState();
    return twinsIfCounted(inAccount(store, id), s.accounts, s.holdings, eventsByHolding(s));
  };
  const none = (): void => {};
  const store = await moved();
  eq(beside(twinsOf(store, "a")), "Acc b 11000 same", "before a's $10,000 counts again, the window names b's $11,000");
  await toggleTracking(store, inAccount(store, "a"), none, twinsOf(store, "a").map((t) => t.holding.id));
  eq(`${counted(store)}|${open(store)}`, "21000|", "Count both: $21,000, and no question after it");
  await readHeld(store, sol, DAY[1]);
  eq(open(store), "", "…nor after b's next reading");
  const blind = await moved();
  await toggleTracking(blind, inAccount(blind, "a"), none);
  eq(open(blind), "a/token no-address [Acc b 11000 same]", "counted again without having been shown b's: asked");
  // The other way round: a is kept, and b, which is read, was stopped by hand.
  await toggleTracking(blind, inAccount(blind, "b"), none);
  eq(`${counted(blind)}|${open(blind)}`, "10000|", "(b stopped by hand: a's $10,000 alone)");
  eq(beside(twinsOf(blind, "b")), "Acc a 10000 same", "tracking b again names a's");
  await toggleTracking(blind, inAccount(blind, "b"), none, [inAccount(blind, "a").id]);
  eq(`${counted(blind)}|${open(blind)}`, "21000|", "both counted: b has no answer of its own, so a's says it");
  await readHeld(blind, sol, DAY[1]);
  eq(open(blind), "", "…and it holds after b is read");
  // Kept beside b, then stopped and counted again after b was stopped too: the earlier answer is over.
  const twice = await moved();
  await toggleTracking(twice, inAccount(twice, "a"), none, [inAccount(twice, "b").id]);
  await toggleTracking(twice, inAccount(twice, "a"), none);
  await toggleTracking(twice, inAccount(twice, "a"), none, [inAccount(twice, "b").id]);
  eq(open(twice), "", "(stopped, and counted again beside b on the same day: the last answer holds)");
  // As if that was said some days ago.
  const said = eventsOf(twice, inAccount(twice, "a").id).find((e) => e.keptWith)!;
  await twice.deleteHoldingEvent(said.id);
  await twice.addValuations([{ ...said, id: walletAnswerId("unread", said.holdingId, "2026-12-10"), date: "2026-12-10", createdAt: "2026-12-10T10:00:00.000Z" }]);
  eq(open(twice), "", "(…some days ago)");
  await toggleTracking(twice, inAccount(twice, "a"), none);
  await toggleTracking(twice, inAccount(twice, "b"), none);
  eq(beside(twinsOf(twice, "a")), "", "(both stopped: nothing counts beside a)");
  await toggleTracking(twice, inAccount(twice, "a"), none);
  eq(`${counted(twice)}|${open(twice)}`, "10000|", "(a alone)");
  await toggleTracking(twice, inAccount(twice, "b"), none);
  eq(`${counted(twice)}|${open(twice)}`, "21000|a/token no-address [Acc b 11000 same]", "b counts again, in a window that didn't show a: asked, though the two were kept together before that");
  // b's account is archived and b's is kept beside a's; then a's is stopped, and counts again.
  const named = await moved();
  await toggleTracking(named, inAccount(named, "a"), none, [inAccount(named, "b").id]);
  await answer(named, [inAccount(named, "b")], "keep", at("b", W1, { archived: true }));
  eq(open(named), "", "(both kept, neither is read)");
  await toggleTracking(named, inAccount(named, "a"), none);
  await toggleTracking(named, inAccount(named, "a"), none);
  eq(open(named), "a/token no-address [Acc b 11000 same]; b/token archived [Acc a 10000 same]", "in a window that didn't show b's: asked, though b's answer named a's before it was stopped");
  // The same when b was called gone and is found again.
  const lost = await moved();
  await toggleTracking(lost, inAccount(lost, "a"), none, [inAccount(lost, "b").id]);
  await readHeld(lost, { [W1]: [] }, DAY[1]);
  const lostB = inAccount(lost, "b");
  const gone: PriceChecks = { checked: {}, missing: { [lostB.id]: { since: DAY[1], at: `${DAY[1]}T10:01:00.000Z` } } };
  eq(open(lost, gone), "b/token unlisted [Acc a 10000 same]", "(b's isn't found)");
  await answerUnlisted(lost, asked(lost, gone), new Map([[lostB.id, "gone"]]), none);
  eq(`${counted(lost)}|${open(lost)}`, "10000|", "(gone)");
  await readHeld(lost, sol, DAY[2]);
  eq(`${counted(lost)}|${open(lost)}`, "20000|a/token no-address [Acc b 10000 same]", "found again: asked about the two again");
  // Two different wallets: nothing to say before counting again.
  const two = await storeOf(at("a", W1), at("c", W2));
  await readHeld(two, HELD, "2026-12-01");
  await toggleTracking(two, inAccount(two, "c"), none);
  eq(beside(twinsOf(two, "c")), "", "c's SOL is in another wallet than a's: Track again doesn't ask");
}

section("BUG-34: a position kept though it wasn't found, and then counted elsewhere");
{
  // a's address changes from W1 to W2, so OB1 isn't found; it is kept, and W1 gets an account of its own.
  const held: Held = { [W1]: [[solLink, 10], [loanLink("OB1"), 25000]], [W2]: [[solLink, 40]] };
  const start2 = async () => {
    const store = await storeOf(at("a", W1));
    await readHeld(store, held, "2026-12-01");
    await store.saveAccount(at("a", W2));
    await readHeld(store, held, "2026-12-02");
    return store;
  };
  const store = await start2();
  const loan = inAccount(store, "a", "kamino");
  const missing: PriceChecks = { checked: {}, missing: { [loan.id]: { since: "2026-12-02", at: "2026-12-02T10:01:00.000Z" } } };
  eq(open(store, missing), "a/kamino unlisted []", "(OB1 isn't in W2: asked about)");
  await answerUnlisted(store, asked(store, missing), new Map([[loan.id, "keep"]]), () => {});
  await store.saveAccount(at("b", W1));
  eq(open(store, missing), "", "(kept)");
  await readHeld(store, held, DAY[0]);
  eq(counted(store), 50050, "OB1 is read in b as well: $25,000 twice, and SOL $40 + $10");
  eq(open(store, missing), "a/kamino again [Acc b 25000 same]", "asked again, with b's named; the two SOL are in two wallets");
  eq(open(store), "a/kamino again [Acc b 25000 same]", "also on a device that never saw that it wasn't found");
  const q = asked(store, { checked: {} });
  await answerUnlisted(store, q, new Map([[loan.id, "keep"]]), () => {});
  eq(open(store), "", "kept beside it: quiet");
  await readHeld(store, held, DAY[1]);
  eq(open(store), "", "…also after the next refresh");
  await answerUnlisted(store, q, new Map([[loan.id, "gone"]]), () => {});
  eq(counted(store), 25050, "or gone: once");
  // Both at once: b read in the same refresh that didn't find it in a.
  const fresh = await start2();
  await fresh.saveAccount(at("b", W1));
  await readHeld(fresh, held, "2026-12-03");
  const l2 = inAccount(fresh, "a", "kamino").id;
  eq(open(fresh, { checked: {}, missing: { [l2]: { since: "2026-12-02", at: "2026-12-03T10:01:00.000Z" } } }), "a/kamino unlisted [Acc b 25000 same]", "still unanswered when b has it: one question, with b's amount in it");
}

section("The same money in two holdings while both accounts are read");
{
  // a's address changes from W1 to W2, W1 goes to b, and a's wallet can't be read.
  const store = await storeOf(at("a", W1));
  await readHeld(store, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  await store.saveAccount(at("a", W2));
  await store.saveAccount(at("b", W1));
  eq(open(store), "", "(nothing counts twice yet)");
  await readHeld(store, HELD, "2026-12-02", ["a"]);
  eq(open(store), "a/token earlier [Acc b 1000 same]", "a still shows the $1,000 of W1, and so does b: asked");
  await answer(store, [inAccount(store, "a")], "stop");
  eq(counted(store), 26000, "stopped: b's $1,000 and $25,000");
  await readHeld(store, HELD, "2026-12-03");
  eq(`${counted(store)}|${open(store)}`, "76000|", "and it comes back with what W2 holds: $50,000 more");
  const wait = await storeOf(at("a", W1));
  await readHeld(wait, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  await wait.saveAccount(at("a", W2));
  await wait.saveAccount(at("b", W1));
  await readHeld(wait, HELD, "2026-12-02", ["a"]);
  await readHeld(wait, HELD, "2026-12-03");
  eq(`${counted(wait)}|${open(wait)}`, "76000|", "not answered: the next refresh settles it by itself");

  // Both accounts get another address before either is read again: one of the two asks.
  const third = base58Encode(new Uint8Array(32).fill(11));
  const both = await storeOf(at("a", W1));
  await readHeld(both, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  const keptA = async (store: PortfolioStore) => {
    await answer(store, [inAccount(store, "a")], "keep", at("a"));
    await store.saveAccount(at("b", W1));
    await readHeld(store, { [W1]: [[solLink, 1000]] }, DAY[0]);
  };
  await keptA(both);
  await both.saveAccount(at("a", W2));
  await both.saveAccount(at("b", third));
  eq(`${counted(both)}|${open(both)}`, "2000|a/token earlier [Acc b 1000 same]", "both $1,000 are from W1, which no account has now: one question about the two");
  await answer(both, [inAccount(both, "a")], "keep");
  eq(open(both), "", "kept: quiet");
  // a gets W1 back, and b another address: a's kept value is from the wallet it has, b's isn't.
  const swapped = await storeOf(at("a", W1));
  await readHeld(swapped, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  await keptA(swapped);
  await swapped.saveAccount(at("b", W2));
  await swapped.saveAccount(at("a", W1));
  eq(open(swapped), "b/token earlier [Acc a 1000 same]", "asked about b's, as a's is from the wallet it has now");
  await readHeld(swapped, HELD, DAY[1]);
  eq(`${counted(swapped)}|${open(swapped)}`, "76000|", "and the next refresh settles it: $1,000 and $25,000 in a, $50,000 in b");

  // A Jupiter loan is sent from W1 to W2, and the wallet it left can't be read.
  const loan: OnchainLink = { kind: "jupiter-borrow", position: "L1" };
  const sent = await storeOf(at("a", W1), at("b", W2));
  await readHeld(sent, { [W1]: [[loan, 3000]] }, "2026-12-01");
  await readHeld(sent, { [W2]: [[loan, 3000]] }, "2026-12-02", ["a"]);
  eq(open(sent), "a/jupiter-borrow moved [Acc b 3000 same]", "one loan in two holdings, from two wallets: asked about the one read earlier");
  eq(unreadOf(sent).map(unreadBecause).join(), "the loan was found in another wallet since", "…with that reason");
  const off = unreadBy(at("a", W1, { archived: true }), sent.getState().accounts, sent.getState().holdings, eventsByHolding(sent.getState()));
  eq(off.map((u) => `${u.why} [${beside(u.twins)}]`).join(), "archived [Acc b 3000 same]", "and when its account is archived");

  // Two holdings of one position in one account (from before their ids were derived from it).
  const twice = await storeOf(at("a", W1));
  await readHeld(twice, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  const extra: Holding = { ...inAccount(twice, "a"), id: "hOld" };
  await twice.saveHolding(extra);
  await twice.addValuations([{ ...eventsOf(twice, inAccount(twice, "a").id)[0]!, id: "v-old", holdingId: "hOld", amount: 900 }]);
  eq(open(twice), "a/token second [Acc a 1000 same]", "the one that isn't read is asked about");
  await answer(twice, [extra], "stop");
  const old = twice.getState().holdings.find((h) => h.id === "hOld")!;
  eq(`${old.archived}|${old.stoppedCountingOn}|${counted(twice)}`, "true|undefined|1000", "stopped for good: no wallet brings it back");
}

section("The same money in two holdings: old values, and values an older copy of the app read");
{
  const W3 = base58Encode(new Uint8Array(32).fill(11));
  /** The store with the readings of `ids` (or all) as an older copy of the app writes them. */
  const strip = async (store: PortfolioStore, ...ids: string[]): Promise<void> => {
    for (const e of store.getState().holdingEvents) if (ids.length === 0 || ids.includes(e.holdingId)) await store.addValuations([{ ...e, readFrom: undefined }]);
  };
  const none = (): void => {};
  // Two wallets read on two days, before values said from where: SOL in both is normal.
  const old = await storeOf(at("a", W1), at("c", W2));
  await readHeld(old, HELD, "2026-12-01");
  await readHeld(old, { ...HELD, [W2]: [[solLink, 50001]] }, "2026-12-02");
  await strip(old);
  eq(open(old), "", "two wallets that are both read: nothing is asked, though the values don't say from where");
  await toggleTracking(old, inAccount(old, "c"), none);
  const s = old.getState();
  eq(twinsIfCounted(inAccount(old, "c"), s.accounts, s.holdings, eventsByHolding(s)).length, 0, "and Track again asks nothing: both are read, so they are two wallets");

  // A value typed on top doesn't hide from which wallet the last reading was.
  const typed = await storeOf(at("a", W1), at("c", W2));
  await readHeld(typed, HELD, "2026-12-01");
  await typed.saveHoldingEvent({ id: "t", holdingId: inAccount(typed, "c").id, date: "2026-12-03", type: "valuation", amount: 48000 });
  await answer(typed, [inAccount(typed, "c")], "keep", at("c"));
  await typed.saveAccount(at("b", W2));
  await readHeld(typed, HELD, DAY[0]);
  eq(open(typed), "c/token no-address [Acc b 50000 same]", "typed at $48,000 after the reading, then kept: still known to be W2's money");

  // a was read here as W1, and then by an older copy, with no change of the account between: as usual.
  const usual = await storeOf(at("a", W1), at("c", W2));
  await readHeld(usual, HELD, DAY[0]);
  await readHeld(usual, { ...HELD, [W1]: [[solLink, 1001]] }, DAY[1]);
  const latest = (id: string) => usual.getState().holdingEvents.find((e) => e.holdingId === id && e.date === DAY[1])!;
  await usual.addValuations([{ ...latest(inAccount(usual, "a").id), readFrom: undefined }]);
  eq(open(usual), "", "a's last value was read by an older copy: nothing is asked");
  // The same, with a renamed since the value that was marked: an edit of the account says nothing about its address.
  await usual.applyDocument({ ...(await docOf(usual)), data: { ...(await docOf(usual)).data, accounts: usual.getState().accounts.map((a) => (a.id === "a" ? { ...a, name: "Phantom", editedAt: `${DAY[1]}T00:00:00.000Z` } : a)) } }, { dirty: true });
  eq(open(usual), "", "a was renamed after the last value that says from where: nothing is asked");
  // The older copy changed a's address itself, and read the new wallet or not: that isn't known.
  await usual.saveAccount(at("a", W3));
  eq(open(usual), "a/token unsure [Acc c 50000 maybe]", "a has another address than the last value that says from where: asked");
  eq(doubtOf(unreadOf(usual)[0]!), "to check", "…as one to check: its account is read");
  eq(unreadBecause(unreadOf(usual)[0]!), "it isn't known which wallet the last value is from, maybe an earlier one of Acc a", "and no reason is given that isn't known");

  // a's address went to b, and an older copy that hasn't heard of it reads a's earlier wallet once more.
  const late = await storeOf(at("a", W1));
  await readHeld(late, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  await late.saveAccount(at("a", W2));
  await late.saveAccount(at("b", W1));
  await readHeld(late, HELD, DAY[0]);
  eq(`${counted(late)}|${open(late)}`, "76000|", "(a: $50,000 of W2; b: $1,000 and $25,000 of W1)");
  const again = { ...eventsOf(late, inAccount(late, "a").id).find((e) => e.date === DAY[0])!, id: "auto-late", date: DAY[1], amount: 1001, createdAt: `${DAY[1]}T10:00:00.000Z`, readFrom: undefined };
  await late.addValuations([again]);
  eq(`${counted(late)}|${open(late)}`, "27001|a/token unsure [Acc b 1000 maybe]", "$1,001 in a, where W1 was before, and b's $1,000 is from W1: asked");
  await answer(late, [inAccount(late, "a")], "keep");
  eq(open(late), "", "kept: quiet");
  await readHeld(late, { ...HELD, [W1]: [[solLink, 1002]] }, DAY[2]);
  eq(`${currentHoldingValue(eventsOf(late, inAccount(late, "a").id))}|${currentHoldingValue(eventsOf(late, inAccount(late, "b").id))}|${open(late)}`, "50000|1002|", "and the next refresh here puts a's $50,000 back");
  // Another position in W1 says nothing about a's SOL: b has a loan there, and c has SOL in a third wallet.
  const apart = await storeOf(at("a", W1), at("c", W3));
  const third: Held = { ...HELD, [W1]: [[loanLink("OB1"), 25000]], [W3]: [[solLink, 700], [loanLink("OB1"), 100]] };
  await readHeld(apart, { ...third, [W1]: [[solLink, 1000]] }, "2026-12-01");
  await apart.saveAccount(at("a", W2));
  await apart.saveAccount(at("b", W1));
  await readHeld(apart, third, DAY[0]);
  await apart.addValuations([{ ...eventsOf(apart, inAccount(apart, "a").id).find((e) => e.date === DAY[0])!, id: "auto-apart", date: DAY[1], createdAt: `${DAY[1]}T10:00:00.000Z`, readFrom: undefined }]);
  eq(`${counted(apart)}|${open(apart)}`, "75800|", "(a: $50,000 of W2; b: a loan of $25,000 in W1; c: $700 and a loan of $100 in W3) nothing is asked");
  // The older copy knows of the change: it reads both, and notes neither.
  for (const id of ["a", "b"]) await late.addValuations([{ ...eventsOf(late, inAccount(late, id).id).find((e) => e.date === DAY[2])!, id: `auto-${id}`, date: DAY[3], createdAt: `${DAY[3]}T10:00:00.000Z`, readFrom: undefined }]);
  eq(open(late), "", "both read by an older copy: nothing is asked");

  // a's isn't found in its wallet, and c's value doesn't say from where it is.
  const lost = await storeOf(at("a", W1), at("c", W2));
  await readHeld(lost, HELD, "2026-12-01");
  await strip(lost, inAccount(lost, "c").id);
  const lostId = inAccount(lost, "a").id;
  const missing: PriceChecks = { checked: {}, missing: { [lostId]: { since: "2026-12-02", at: "2026-12-02T10:01:00.000Z" } } };
  eq(open(lost, missing), "a/token unlisted [Acc c 50000 maybe]", "not found in a: c's may be the same money");
  await answerUnlisted(lost, asked(lost, missing).map((u) => ({ ...u, twins: [] })), new Map([[lostId, "keep"]]), none);
  eq(open(lost), "a/token again [Acc c 50000 maybe]", "kept without having been shown c's: asked");
  await answerUnlisted(lost, asked(lost, { checked: {} }), new Map([[lostId, "keep"]]), none);
  eq(open(lost), "", "and once only");

  // Kept with an old value, then its account gets another address.
  const kept = await storeOf(at("a", W1));
  await readHeld(kept, { [W1]: [[solLink, 1000]] }, "2026-12-01");
  await strip(kept);
  await answer(kept, [inAccount(kept, "a")], "keep", at("a"));
  await kept.saveAccount(at("b", W1));
  await readHeld(kept, { [W1]: [[solLink, 1000]] }, DAY[0]);
  await kept.saveAccount(at("a", W3));
  eq(open(kept), "a/token unsure [Acc b 1000 maybe]", "a's kept value may not be from the wallet it has now, and b counts too: asked");

  // A kept holding that names one twin keeps doing so when another one counts again on the same day.
  const three = await storeOf(at("t", W1), at("x", W2));
  await readHeld(three, HELD, "2026-12-01");
  await strip(three, inAccount(three, "x").id);
  await toggleTracking(three, inAccount(three, "x"), none);
  await answer(three, three.getState().holdings.filter((h) => h.accountId === "t"), "keep", at("t"));
  await three.saveAccount(at("b", W1));
  await readHeld(three, HELD, "2026-12-03", ["x"]);
  await answer(three, three.getState().holdings.filter((h) => h.accountId === "t"), "keep");
  eq(open(three), "", "(t kept beside b)");
  await toggleTracking(three, inAccount(three, "x"), none, [inAccount(three, "t").id]);
  eq(open(three), "", "x counts again, shown beside t: t is kept beside x and still beside b");
}

section("The same money in two holdings: a loan that is sent to another wallet");
{
  const loan: OnchainLink = { kind: "jupiter-borrow", position: "L1" };
  // From b's wallet to a's, with b's not answering: the one found last has it, whichever comes first.
  const sent = await storeOf(at("a", W1), at("b", W2));
  await readHeld(sent, { [W1]: [[loan, 0.5]], [W2]: [[loan, 3000]] }, "2026-12-01");
  await readHeld(sent, { [W1]: [[loan, 3000]] }, "2026-12-02", ["b"]);
  eq(open(sent), "b/jupiter-borrow moved [Acc a 3000 same]", "asked about b's, which was read earlier");

  // Not found in a, then found in b.
  const lost = await storeOf(at("a", W1), at("b", W2));
  await readHeld(lost, { [W1]: [[loan, 3000]] }, "2026-12-01");
  await readHeld(lost, { [W2]: [[loan, 3000]] }, "2026-12-02");
  const id = inAccount(lost, "a", "jupiter-borrow").id;
  const missing: PriceChecks = { checked: {}, missing: { [id]: { since: "2026-12-02", at: "2026-12-02T10:01:00.000Z" } } };
  eq(open(lost, missing), "a/jupiter-borrow unlisted [Acc b 3000 same]", "not found in a's wallet and found in b's: one question, with b's amount");
  await answerUnlisted(lost, asked(lost, missing).map((u) => ({ ...u, twins: [] })), new Map([[id, "keep"]]), () => {});
  eq(open(lost), "a/jupiter-borrow again [Acc b 3000 same]", "kept in a window that didn't show b's: asked, on any device");

  // Kept while its account had no address, in a window that didn't show b's; then the address is back.
  const back = await storeOf(at("a", W1), at("b", W2));
  await readHeld(back, { [W1]: [[loan, 3000]] }, "2026-12-01");
  await back.saveAccount(at("a"));
  await readHeld(back, { [W2]: [[loan, 3000]] }, "2026-12-02");
  await answerUnread(back, [{ holding: inAccount(back, "a", "jupiter-borrow"), twins: [] }], "keep");
  await back.saveAccount(at("a", W1));
  eq(open(back), "a/jupiter-borrow moved [Acc b 3000 same]", "read again but not found yet: asked, though the answer is newer than b's reading");
}

section("The same money in two holdings: what the answers name");
{
  const wallet = (id: string, over: Partial<HoldingEvent>): HoldingEvent => ({ id: `auto-${id}-${over.date ?? "2026-12-01"}`, holdingId: id, date: "2026-12-01", type: "valuation", amount: 1000, note: WALLET_VALUATION_NOTE, createdAt: `${over.date ?? "2026-12-01"}T10:00:00.000Z`, readFrom: "w1", ...over });
  const hold = (id: string, accountId?: string): Holding => ({ id, name: id, personId: "p1", ...(accountId ? { accountId } : {}), assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: solLink });
  const [a, b, c] = [hold("a"), hold("b"), hold("c")];
  const keep = (h: Holding, events: HoldingEvent[], day: string, beside: string[], why: "unread" | "unlisted" = "unread"): HoldingEvent => keepValue(h, events, why, day, `${day}T12:00:00.000Z`, beside)!;
  const first = keep(a, [wallet("a", {})], "2026-12-03", ["b"]);
  const second = keep(a, [wallet("a", {}), first], "2026-12-04", ["c"]);
  const names = (own: HoldingEvent[]): string => {
    const list = unreadHoldings([], [a, b, c], new Map([["a", own], ["b", [keep(b, [wallet("b", {})], "2026-12-03", ["c"])]], ["c", [keep(c, [wallet("c", {})], "2026-12-03", [])]]]));
    return list.map((u) => `${u.holding.id} ${u.kept}`).join();
  };
  eq(names([wallet("a", {}), first, second]), "a false,b false,c true", "kept beside b, and three days later beside c only: b had stopped by then, so the two are asked about");
  eq(names([wallet("a", {}), first]), "a false,b true,c false", "beside b only: asked about a and c");
  const reread = wallet("a", { date: "2026-12-05" });
  eq(names([wallet("a", {}), first, second, reread, keep(a, [reread], "2026-12-06", [])]), "a false,b false,c false", "read since, and then kept beside none: asked about all of them");
  eq(names([wallet("a", {}), first, reread]), "a false,b false,c false", "read since: what was said before the reading no longer counts");

  // Counting x again beside kept ones: only the ones that were shown name it.
  const by = new Map<string, HoldingEvent[]>([["a", [wallet("a", {}), first]], ["b", [keep(b, [wallet("b", {})], "2026-12-03", ["z"], "unlisted")]], ["c", [wallet("c", {})]]]);
  const named = (beside: string[], list: Holding[] = [a, b, c]): string => keptBeside("x", beside, list, by, "2026-12-09", "2026-12-09T10:00:00.000Z").map((e) => `${e.id} ${e.amount} ${e.keptWith!.join("+")}`).join("; ");
  eq(named(["a"]), "keep-unread-a-2026-12-09 1000 b+x", "only the one that was shown, still beside b");
  eq(named(["a", "b", "c"]), "keep-unread-a-2026-12-09 1000 b+x; keep-unlisted-b-2026-12-09 1000 x+z", "also one kept because it wasn't found; one with no answer gets none");
  eq(named(["a"], [{ ...a, archived: true }]), "", "and none for one that doesn't count");

  // A refresh that makes or resumes b: no earlier answer was about it, nor its own about others.
  const out = withoutPairs([{ ...first, keptWith: ["b", "c"] }, keep(b, [wallet("b", {})], "2026-12-03", ["a"]), second], new Set(["b"]));
  eq(out.map((e) => `${e.id} ${e.keptWith?.join("+") ?? "none"}`).join("; "), "keep-unread-a-2026-12-03 c; keep-unread-b-2026-12-03 none", "b's name goes, and b's own answer names none any more; the rest is left as it is");

  // An answer about one that is read by the time it is saved writes nothing, also beside another one.
  const pair = await storeOf(at("a", W1), at("c", W2));
  await readHeld(pair, HELD, "2026-12-01");
  await answerUnread(pair, [{ holding: inAccount(pair, "a"), twins: [] }], "stop");
  await answerUnread(pair, [{ holding: inAccount(pair, "c"), twins: [] }], "keep");
  eq(`${counted(pair)}|${pair.getState().holdingEvents.length}`, "76000|3", "both accounts are read again (another tab): nothing is stopped, no answer is stored");

  // Said to storage too, not only to the screen.
  const disk = createMemoryStorage(SCHEMA);
  const one = await createPortfolioStore(disk);
  await one.savePerson({ id: "p1", name: "A" });
  await one.saveAccount(at("a", W1));
  await one.saveAccount(at("b"));
  const w1: Held = { [W1]: [[solLink, 1000]] };
  await readHeld(one, w1, "2026-12-01");
  await answer(one, [inAccount(one, "a")], "keep", at("a"));
  await one.saveAccount(at("b", W1));
  await readHeld(one, w1, "2026-12-02");
  await answer(one, [inAccount(one, "a")], "keep");
  await answer(one, [inAccount(one, "b")], "stop", at("b"));
  await one.saveAccount(at("b", W1));
  await readHeld(one, w1, DAY[0]);
  eq([open(one), open(await createPortfolioStore(disk))].join("|"), "a/token no-address [Acc b 1000 same]|a/token no-address [Acc b 1000 same]", "b is back and asked about, now and after the app is opened again");
}

section("The same money in two holdings: two copies of one record in a merge");
{
  const e = (over: Partial<HoldingEvent>): HoldingEvent => ({ id: "x", holdingId: "h", date: "2026-12-01", type: "valuation", amount: 5, note: WALLET_VALUATION_NOTE, ...over });
  const both = (a: Partial<HoldingEvent>, b: Partial<HoldingEvent>): string => alignWalletMarks(e(a), e(b)).map((x) => `${x.readFrom ?? "-"}/${x.keptWith?.join("+") ?? "-"}`).join(" ");
  const [t8, t9] = [{ createdAt: "2026-12-01T08:00:00.000Z" }, { createdAt: "2026-12-01T09:00:00.000Z" }];
  eq(both({ readFrom: "w1" }, {}), "w1/- w1/-", "the same amount, one read by an older copy: the wallet is known on both");
  eq(both({ ...t8, readFrom: "w1" }, t9), "w1/- w1/-", "also when the older copy read it later");
  eq(both({ readFrom: "w1" }, { amount: 6 }), "w1/- -/-", "another amount: each copy says what is known of its own");
  eq(both({ readFrom: "w1" }, { amount: 6, readFrom: "w2" }), "w1/- w2/-", "two amounts from two wallets: so too");
  eq([both({ ...t8, readFrom: "w1" }, { ...t9, readFrom: "w2" }), both({ ...t9, readFrom: "w2" }, { ...t8, readFrom: "w1" })].join("|"), "w2/- w2/-|w2/- w2/-", "one amount read from two wallets: the later one, on either device");
  eq(both({ keptWith: ["a", "b"] }, { keptWith: ["b", "c"] }), "-/b -/b", "one answer of which each device ended a pair: what both still have");
  eq(both({ keptWith: ["a"] }, {}), "-/- -/-", "one device ended the only pair: it has ended");
  eq(both({ keptWith: ["a", "b"] }, { amount: 6, keptWith: ["b"] }), "-/b -/b", "also when the amount was corrected on one of them");
  eq(both({ ...t8, keptWith: ["a"] }, { ...t9, keptWith: ["b"] }), "-/b -/b", "two answers about one amount: the later one counts");
  eq(both({ ...t8, keptWith: ["a"] }, { ...t9, amount: 6, keptWith: ["b"] }), "-/a -/b", "two answers about two amounts: each stays with its own");
  const [p, q] = [e({}), e({ amount: 7 })];
  ok(alignWalletMarks(p, q)[0] === p && alignWalletMarks(p, q)[1] === q, "records without either are left as they are");
  // One wallet read on two devices on one day, the other one an older copy of the app.
  const here = await storeOf(at("a", W1));
  await readHeld(here, HELD, "2026-12-01");
  const doc = structuredClone(await docOf(here));
  for (const x of doc.data.holdingEvents as HoldingEvent[]) delete x.readFrom;
  eq((await new SyncController(here).previewMerge(doc)).plan.conflicts.length, 0, "a merge asks nothing about where a value was read");
  // The other way round: this device has the copy that doesn't say it.
  const there = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await there.applyDocument(doc, { dirty: true });
  await there.savePerson({ id: "p2", name: "B" });
  const sync = new SyncController(there);
  await sync.commitMerge(await sync.previewMerge(await docOf(here)), {}, {});
  eq(there.getState().holdingEvents.map((x) => x.readFrom === walletTag({ chain: "solana", address: W1 })).join(), "true,true", "and what the other device knows of the same amounts is kept");

  // Kept on both devices on one day, at two values and beside different holdings: only the value is a choice.
  const keep = (amount: number, hour: number, ids: string[]): HoldingEvent => e({ id: "keep-unread-h-2026-12-01", amount, note: "auto: wallet · kept", createdAt: `2026-12-01T0${hour}:00:00.000Z`, readFrom: "w1", keptWith: ids });
  const [l, o] = [{ holdingEvents: [keep(5, 8, ["a"])] }, { holdingEvents: [keep(6, 9, ["b"])] }];
  const plan = planMerge(l, o, { align: alignFor(l, o) });
  eq(plan.conflicts.map((c) => `${c.changedFields.join()} ${(c.mine as HoldingEvent).keptWith} ${(c.theirs as HoldingEvent).keptWith}`).join(), "amount a b", "the amount is asked about, and what each was kept beside goes with it");
}

section("The same money in two holdings: an address given to another account on one device, and a merge on that day");
{
  // Both devices have today's reading of a: $1,000 from W1. The phone gives W1 to b, and W2 ($50,000) to a, and
  // reads. The laptop has an edit of its own, so it merges. What is kept of a, by hand:
  //   a has W2, $1,000 of W1: b has that money too, so it is asked about. The next refresh gives a its $50,000.
  //   a has W2, $50,000 of W2: right, $51,000.
  //   a has W1, $1,000 of W1: a and b have one address, only a is read, and b's $1,000 is the same money.
  //   a has W1, $50,000 of W2: b isn't read, and its $1,000 isn't money of W2.
  const sols: Held = { [W1]: [[solLink, 1000]], [W2]: [[solLink, 50000]] };
  const cases: [string, ((c: string) => ConflictChoice) | undefined, string][] = [
    ["the suggested choices", undefined, "a on W2|2000|a/token earlier [Acc b 1000 same]"],
    ["all of this device", () => "mine", "a on W1|2000|b/token other-account [Acc a 1000 same]"],
    ["all of the other device", () => "theirs", "a on W2|51000|"],
    ["the other device's account, this device's value", (c) => (c === "accounts" ? "theirs" : "mine"), "a on W2|2000|a/token earlier [Acc b 1000 same]"],
    ["this device's account, the other device's value", (c) => (c === "accounts" ? "mine" : "theirs"), "a on W1|51000|b/token other-account []"],
  ];
  for (const old of [false, true])
    for (const [what, pick, want] of cases) {
      const phone = await storeOf(at("a", W1));
      if (old) {
        // The values are from before the app noted the wallet.
        await readHeld(phone, sols, "2026-12-01");
        for (const e of phone.getState().holdingEvents) await phone.addValuations([{ ...e, readFrom: undefined }]);
      }
      await readHeld(phone, sols, DAY[0]);
      const laptop = await createPortfolioStore(createMemoryStorage(SCHEMA));
      await laptop.applyDocument(await docOf(phone), { dirty: true });
      await new Promise((r) => setTimeout(r, 3));
      await phone.saveAccount(at("a", W2));
      await phone.saveAccount(at("b", W1));
      await readHeld(phone, sols, DAY[0], [], 11);
      await laptop.savePerson({ id: "p2", name: "B" });
      const sync = new SyncController(laptop);
      const seen = await sync.previewMerge(await docOf(phone));
      const fields = seen.plan.conflicts.flatMap((c) => c.changedFields);
      await sync.commitMerge(seen, pick ? Object.fromEntries(seen.plan.conflicts.map((c) => [conflictKey(c), pick(c.collection)])) : {}, {});
      const state = `a on ${laptop.getState().accounts.find((a) => a.id === "a")!.wallet!.address === W1 ? "W1" : "W2"}|${counted(laptop)}|${open(laptop)}`;
      eq(state, want, `${old ? "values from before, " : ""}${what}`);
      ok(!fields.includes("readFrom") && !fields.includes("keptWith") && fields.includes("amount"), "…asked about the amount, and not about the marks");
      // The phone loads the result, or merges it: the same money and question, and nothing more to merge.
      await phone.applyDocument(await docOf(laptop), { dirty: true });
      eq(`${counted(phone)}|${open(phone)}`, `${counted(laptop)}|${open(laptop)}`, "…and the phone, which loads that, says the same");
      eq((await new SyncController(phone).previewMerge(await docOf(laptop))).plan.conflicts.length, 0, "…with nothing left to merge");
      if (want.startsWith("a on W2|2000")) {
        await readHeld(laptop, sols, DAY[1]);
        eq(`${counted(laptop)}|${open(laptop)}`, "51000|", "…and the next refresh settles it");
      }
    }
}

/** A refresh as the app runs it, and this device's record of it, made just after the read. */
const run = async (store: PortfolioStore, held: Held, day: string, checks: PriceChecks = { checked: {} }, down: readonly string[] = [], hour = 10): Promise<PriceChecks> => {
  const s = store.getState();
  const { plan, done: saved } = await readHeld(store, held, day, down, hour);
  return afterRun(checks, runOutcome(s, { updated: 0, unchanged: [], skipped: [] }, [], { wallets: { plan, problems: [] }, done: saved }, null), new Set(store.getState().holdings.map((h) => h.id)), `${day}T${hour}:00:20.000Z`, true);
};
const phantom = (over: Partial<Account> = {}): Account => at("a", W1, { name: "Phantom", ...over });
const ledger = (over: Partial<Account> = {}): Account => at("b", W2, { name: "Ledger", ...over });
const solOnly = (one: number, two: number): Held => ({ [W1]: one > 0 ? [[solLink, one]] : [], [W2]: two > 0 ? [[solLink, two]] : [] });
/** Phantom with $1,000 of SOL and Ledger with $50,000, read on 1 Dec 2026. */
const pairOf = async (...more: Account[]): Promise<PortfolioStore> => {
  const store = await storeOf(phantom(), ledger(), ...more);
  await readHeld(store, solOnly(1000, 50000), "2026-12-01");
  return store;
};
const say = async (store: PortfolioStore, checks: PriceChecks, a: "gone" | "keep"): Promise<number> => {
  const list = asked(store, checks);
  await answerUnlisted(store, list, new Map(list.map((u) => [u.holding.id, a])), () => {});
  return counted(store);
};
/** The one sentence on where it can have gone. */
const LOOK = (names = "", it = "it"): string =>
  `If you sent ${it} to another account here, look whether it counts there by now${names && ` (${names})`}. If it does, pick It's gone, or it counts twice. If it doesn't yet, answer later. Keep it if it is still where it was and counts nowhere else.`;

section("Not found: one sentence on where it can have gone, and the total after what it says");
{
  // Phantom's 1,000 went to Ledger, so the wallets hold 51,000. Whatever is known of Ledger, the words are the same.
  // Each: what the owner sees counted, and what they do when they look.
  const sent = async (what: string, now: number, store: PortfolioStore, checks: PriceChecks, inLedger: boolean): Promise<void> => {
    eq(`${counted(store)}|${sentText(asked(store, checks))}`, `${now}|${LOOK("Ledger")}`, what);
    if (inLedger) eq(await say(store, checks, "gone"), 51000, "…it counts there, so it's gone: 51,000");
  };
  const read = await pairOf();
  let checks = await run(read, solOnly(0, 51000), "2026-12-10");
  await sent("Ledger was read by the same refresh", 52000, read, checks, true);

  const later = await pairOf();
  checks = await run(later, solOnly(0, 51000), "2026-12-10", undefined, ["b"]);
  await sent("Ledger didn't answer: not there yet, so later", 51000, later, checks, false);
  checks = await run(later, solOnly(0, 51000), "2026-12-11", checks);
  await sent("…and read the next day", 52000, later, checks, true);

  const kept = await pairOf();
  await answer(kept, [inAccount(kept, "b")], "keep", ledger({ archived: true }));
  checks = await run(kept, solOnly(0, 51000), DAY[0]);
  await sent("Ledger is archived, and was kept at 50,000: not there, so later", 51000, kept, checks, false);
  await kept.saveHoldingEvent({ id: "typed", holdingId: inAccount(kept, "b").id, date: DAY[0], type: "valuation", amount: 51000, createdAt: `${DAY[0]}T12:00:00.000Z` });
  await sent("…and with its new value typed", 52000, kept, checks, true);

  // Ledger's reading of that day was corrected by hand: another refresh that day leaves it.
  const typed = await pairOf();
  await readHeld(typed, solOnly(1000, 50000), "2026-12-10");
  await typed.saveHoldingEvent({ ...eventsOf(typed, inAccount(typed, "b").id).at(-1)!, id: `auto-${inAccount(typed, "b").id}-2026-12-10`, date: "2026-12-10", note: undefined, amount: 50100 });
  checks = await run(typed, solOnly(0, 51000), "2026-12-10", undefined, [], 13);
  await sent("Ledger's value of today was typed: not there, so later", 51100, typed, checks, false);
  checks = await run(typed, solOnly(0, 51000), "2026-12-11", checks);
  await sent("…and read the next day", 52000, typed, checks, true);

  // A merge or a restored backup puts Ledger's value from before the move back, after the refresh that read it.
  const back = await pairOf();
  checks = await run(back, solOnly(0, 51000), "2026-12-10");
  await back.deleteHoldingEvent(`auto-${inAccount(back, "b").id}-2026-12-10`);
  await sent("Ledger's older value is back: not there, so later", 51000, back, checks, false);
  checks = await run(back, solOnly(0, 51000), "2026-12-11", checks);
  await sent("…and read again", 52000, back, checks, true);
}
{
  // The service answered in part: Phantom still has its 1,000, and Ledger's price moved. The wallets hold 51,100.
  const store = await pairOf();
  const checks = await run(store, solOnly(0, 50100), "2026-12-10");
  const [u] = asked(store, checks);
  eq(`${counted(store)}|${sentText([u!])}`, `51100|${LOOK("Ledger")}`, "a partial answer");
  eq(keepUnlistedText(store.getState(), u!), "Net worth stays as it is. The app won't ask again while nothing changes.", "Keep doesn't say it again");
  eq(goneText(u!, false), `It counts as 0 from ${formatDate("2026-12-10")}: net worth goes down by $1,000. If a later refresh finds it, it counts again.`, "nor does It's gone");
  eq(await say(store, checks, "keep"), 51100, "it is still where it was, so kept: 51,100");
}
{
  // Nobody else had a loan, and all of it goes to Ledger, which doesn't answer. The wallets hold 26,000.
  const store = await storeOf(phantom(), ledger());
  await readHeld(store, { ...HELD, [W2]: [] }, "2026-12-01");
  let checks = await run(store, { [W1]: [], [W2]: HELD[W1]! }, "2026-12-10", undefined, ["b"]);
  eq(`${counted(store)}|${sentText(asked(store, checks))}`, `26000|${LOOK("", "any of them")}`, "no other account has one: none is named");
  checks = await run(store, { [W1]: [], [W2]: HELD[W1]! }, "2026-12-11", checks);
  eq(`${counted(store)}|${sentText(asked(store, checks))}`, `52000|${LOOK("Ledger", "any of them")}`, "Ledger was read: it is named, once for the two");
  eq(await say(store, checks, "gone"), 26000, "both gone: 26,000");
}
{
  // Phantom's SOL and its loan are gone, and Ledger has SOL only. The wallets hold 50,000.
  const store = await storeOf(phantom(), ledger());
  await readHeld(store, HELD, "2026-12-01");
  const checks = await run(store, solOnly(0, 50000), "2026-12-10");
  const loan = asked(store, checks).find((u) => u.value === 25000)!, sol = asked(store, checks).find((u) => u.value === 1000)!;
  eq(`${counted(store)}|${sentText([loan])}|${sentText([sol])}`, `76000|${LOOK()}|${LOOK("Ledger")}`, "an account that counts another position isn't named");
  eq(sentText([loan, sol]), LOOK("Ledger", "any of them"), "asked together: the names for any of them");
  eq(await say(store, checks, "gone"), 50000, "both gone: 50,000");
}
{
  // An archived account of the same wallet counts that 1,000 too, and all of it went to Ledger. The wallets hold 51,000.
  const store = await pairOf();
  await store.saveAccount(phantom({ archived: true }));
  await store.saveAccount(at("c", W1, { name: "New" }));
  await readHeld(store, solOnly(1000, 50000), "2026-12-02");
  // A second holding in Ledger and one worth nothing: neither adds a name.
  const own = inAccount(store, "b");
  await store.saveHolding({ ...own, id: "old-one" });
  await store.addValuations([{ ...eventsOf(store, own.id)[0]!, id: "old-value", holdingId: "old-one", amount: 2 }]);
  await store.saveHolding({ ...own, id: "empty", accountId: "none" });
  const checks = await run(store, solOnly(0, 51000), "2026-12-10");
  const list = asked(store, checks);
  eq(`${counted(store)}|${beside(list[0]!.twins)}|${sentText(list)}`, `53002|Phantom 1000 same|${LOOK("Phantom, Ledger")}`, "every other account that counts the position is named once, whatever is known of it");
  eq(twiceText(store.getState(), list, "now"), " $1,000 counts twice now, here and in Phantom.", "and the line over the list says only what surely counts twice");
  eq(keepUnlistedText(store.getState(), list[0]!), "Net worth stays as it is. $1,000 counts twice then, here and in Phantom. The app won't ask again while nothing changes.", "as does Keep");
  eq(await say(store, checks, "gone"), 52002, "it counts in Phantom, so gone here");
  await answer(store, [inAccount(store, "a")], "stop");
  eq(counted(store), 51002, "and the archived one stopped: 51,000, and the old holding's 2");
}
{
  // Phantom gets another wallet, W3, and the $1,000 is still in W1. Counted 1,000 + 50,100. The wallets hold 51,100 and W3's 5.
  const W3 = base58Encode(new Uint8Array(32).fill(11));
  const store = await pairOf();
  await store.saveAccount(phantom({ wallet: { chain: "solana", address: W3 } }));
  const world: Held = { [W1]: [[solLink, 1000]], [W2]: [[solLink, 50100]], [W3]: [[loanLink("OB3"), 5]] };
  let checks = await run(store, world, "2026-12-10");
  const from = " That value is from the wallet Phantom had before its address was changed, which only an account with that address can read.";
  eq(asked(store, checks).map(behindText).join(), from, "not found in the new wallet: the question says that the value is another wallet's");
  eq(`${counted(store)}|${await say(store, checks, "keep")}`, "51105|51105", "still where it was, so kept: 51,105");
  await store.saveAccount(at("c", W1, { name: "Old" }));
  checks = await run(store, world, DAY[0], checks);
  eq(`${counted(store)}|${open(store, checks)}`, "52105|a/token again [Old 1000 same]", "an account with that address read it: asked, with that one named");
  eq(asked(store, checks).map(behindText).join(), from, "the same words");
  eq(await say(store, checks, "gone"), 51105, "gone: 51,105 again");
}
{
  // The same from a copy of the app that doesn't note the wallet: it isn't known, and said so.
  const store = await storeOf(phantom());
  await readHeld(store, solOnly(1000, 0), "2026-12-01");
  const sol = inAccount(store, "a");
  for (const e of eventsOf(store, sol.id)) await store.addValuations([{ ...e, readFrom: undefined }]);
  const checks = await run(store, solOnly(0, 0), "2026-12-10");
  eq(asked(store, checks).map(behindText).join(), "", "no address was ever changed here: nothing said");
  await store.addValuations([{ id: "x", holdingId: sol.id, date: "2026-11-01", type: "valuation", amount: 900, note: WALLET_VALUATION_NOTE, readFrom: "another", createdAt: "2026-11-01T10:00:00.000Z" }]);
  eq(asked(store, checks).map(behindText).join(), " That value may be from the wallet Phantom had before its address was changed, which only an account with that address can read.", "the last wallet that is known is another one: it may be");
}

const ONLY = "To have it read again instead of answering, Phantom must not be archived in Manage, and must be the only account with the wallet address this value is from.";
const READER = "Bank has the wallet address now that Phantom had. Once it counts there, stop counting it here, or it counts twice.";

section("Not read any more: what the owner is told, and the total after that answer");
{
  // Phantom is archived with its 1,000 still in it. Counted 51,000, and the wallets hold 51,000.
  const store = await pairOf();
  const s = store.getState();
  const off = phantom({ archived: true });
  const q = unreadBy(off, s.accounts, s.holdings, eventsByHolding(s));
  eq(keepUnreadText(s, q), "Net worth stays as it is. This value changes only when you type a new one, or when a refresh reads the wallet of Phantom. The app won't ask again while nothing changes.", "nothing was missed, so nothing is said of money sent to Ledger");
  eq(`${doubtOf(q[0]!)}|${readAgain(q[0]!, true)}`, `not read any more|${ONLY}`, "and what has it read again");
  await answer(store, [q[0]!.holding], "keep", off);
  eq(counted(store), 51000, "kept: 51,000");
}
{
  // Archived by an older copy of the app, without a question, and the address goes on Bank. The wallets hold 51,000.
  const store = await pairOf();
  await store.saveAccount(phantom({ archived: true }));
  await store.saveAccount(at("c", W1, { name: "Bank" }));
  const sol = inAccount(store, "a");
  const line = (): string => readAgain(unreadOf(store).find((u) => u.holding.id === sol.id)!, true);
  eq(`${counted(store)}|${line()}`, `51000|${READER}`, "Bank hasn't read it yet: it isn't counted there, so not stopped yet");
  await run(store, solOnly(1000, 50000), DAY[0]);
  eq(`${counted(store)}|${line()}`, `52000|${READER}`, "read: Bank counts it, and Phantom's is there twice");
  await answer(store, [sol], "stop");
  eq(counted(store), 51000, "stopped: 51,000");
  // Bank read the wallet, and the SOL isn't in it: the same words, and nothing says that it will count there.
  const empty = await pairOf();
  await empty.saveAccount(phantom({ archived: true }));
  await empty.saveAccount(at("c", W1, { name: "Bank" }));
  await run(empty, solOnly(0, 50000), DAY[0]);
  eq(`${counted(empty)}|${readAgain(unreadOf(empty)[0]!, true)}`, `51000|${READER}`, "read, and not there: true as well");
}
{
  // The address was changed from W1 to W2, which another account has, and Phantom was archived before a refresh.
  const store = await storeOf(phantom());
  await readHeld(store, solOnly(1000, 0), "2026-12-01");
  await store.saveAccount(phantom({ wallet: { chain: "solana", address: W2 } }));
  await store.saveAccount(phantom({ wallet: { chain: "solana", address: W2 }, archived: true }));
  await store.saveAccount(at("c", W2, { name: "Bank" }));
  const [u] = unreadOf(store);
  eq(`${u!.why}|${u!.reader?.name}`, "archived|undefined", "its value is from W1: Bank, which reads W2, isn't said to count it");
}
{
  // Bank gets W1, but the owner stopped tracking SOL in Bank: no refresh counts it there. The wallets hold 51,000.
  const store = await pairOf(at("c", undefined, { name: "Bank" }));
  await store.saveAccount(phantom({ archived: true }));
  await store.saveAccount(at("c", W1, { name: "Bank" }));
  await run(store, solOnly(1000, 50000), DAY[0]);
  const none = async (): Promise<void> => {};
  await toggleTracking(store, inAccount(store, "c"), none);
  const sol = inAccount(store, "a");
  const line = (): string => readAgain(unreadOf(store).find((u) => u.holding.id === sol.id)!, true);
  eq(`${counted(store)}|${line()}`, `51000|${READER}`, "not tracked in Bank: it doesn't count there, so not stopped here");
  await toggleTracking(store, inAccount(store, "c"), none);
  await answer(store, [sol], "stop");
  await run(store, solOnly(1000, 50000), DAY[1]);
  eq(counted(store), 51000, "tracked again there, and stopped here: 51,000");
}
{
  // "To have it read again ...": each way, followed. W1 holds 1,100 by then, and W2 50,000. Counted 51,000 before, and 51,100 after.
  const evm = { chain: "evm" as const, address: EVM1 };
  const readAgainBy1 = async (how: string, off: Account): Promise<void> => {
    const store = await pairOf();
    await answer(store, [inAccount(store, "a")], "keep", off);
    eq(`${counted(store)}|${readAgain(unreadOf(store).find((u) => u.holding.accountId === "a")!, true)}`, `51000|${ONLY}`, how);
    await store.saveAccount(phantom());
    await run(store, solOnly(1100, 50000), DAY[0]);
    eq(counted(store), 51100, "…and followed: 51,100");
  };
  await readAgainBy1("archived", phantom({ archived: true }));
  await readAgainBy1("no address", phantom({ wallet: undefined }));
  await readAgainBy1("an address that isn't one", phantom({ wallet: { chain: "solana", address: "x" } }));
  await readAgainBy1("an address of the other kind", phantom({ wallet: evm }));

  // An account that was archived after its address was changed or removed: unarchiving alone would put
  // another wallet's value on it, or read nothing.
  const store = await pairOf();
  const W3 = base58Encode(new Uint8Array(32).fill(11));
  await store.saveAccount(phantom({ wallet: { chain: "solana", address: W3 } }));
  for (const wallet of [{ chain: "solana" as const, address: W3 }, undefined]) {
    await store.saveAccount(phantom({ wallet, archived: true }));
    eq(readAgain(unreadOf(store)[0]!, true), ONLY, wallet ? "archived with another address by now" : "archived with no address by now");
  }
  await store.saveAccount(phantom());
  await run(store, solOnly(1100, 50000), DAY[0]);
  eq(counted(store), 51100, "…and followed: 51,100");
}
{
  // Two accounts with one address, which only a merge or an older record can bring. Phantom is the one read.
  const store = await pairOf();
  await store.saveAccount(ledger({ wallet: { chain: "solana", address: W1 } }));
  const u = unreadOf(store).find((x) => x.holding.accountId === "b")!;
  eq(
    `${unreadBecause(u)}|${readAgain(u, true)}`,
    `Phantom has the same address as Ledger, and is the one that is read|${ONLY.replace("Phantom", "Ledger")}`,
    "Ledger's 50,000 is from W2, so it needs that address: taking W1 off Phantom isn't enough",
  );
  await store.saveAccount(ledger());
  await run(store, solOnly(1000, 50100), DAY[0]);
  eq(counted(store), 51100, "followed: 1,000 + 50,100");
  // The banner says to take the address off Ledger, once its 50,000 is answered for. The wallets hold 51,000.
  const two = await pairOf();
  await two.saveAccount(ledger({ wallet: { chain: "solana", address: W1 } }));
  await answer(two, [inAccount(two, "b")], "keep");
  const plan = await run(two, solOnly(1000, 50000), DAY[0]).then(() => planWalletRefresh([], two.getState().accounts, two.getState().holdings, eventsByHolding(two.getState()), DAY[0]!, `${DAY[0]}T10:00:00.000Z`));
  eq(plan.notes.map((n) => `${n.name} ${n.reason}`).join(), "Ledger has the same wallet address as Phantom, which is the one read. Remove the address from Ledger: wallet holdings in both would count the same money twice", "the banner names the one that isn't read");
  await two.saveAccount(ledger({ wallet: undefined }));
  await run(two, solOnly(1000, 50000), DAY[1]);
  eq(counted(two), 51000, "followed: 51,000 before and after");
  const wrong = await pairOf();
  await wrong.saveAccount(ledger({ wallet: { chain: "solana", address: W1 } }));
  await answer(wrong, [inAccount(wrong, "a")], "stop", phantom({ wallet: undefined }));
  await run(wrong, solOnly(1000, 50000), DAY[0]);
  eq(counted(wrong), 1000, "(taken off Phantom instead, Ledger reads W1, and its 50,000 is written over: why neither the banner nor the form says so)");
  // One wallet on both from the start: Phantom's 1,000 and the copy's 1,000 are the same.
  const copy = await storeOf(phantom());
  await readHeld(copy, solOnly(1000, 0), "2026-12-01");
  await copy.saveAccount(phantom({ archived: true }));
  await copy.saveAccount(at("c", W1, { name: "Copy" }));
  await readHeld(copy, solOnly(1000, 0), "2026-12-02");
  await copy.saveAccount(phantom());
  const [twice] = unreadOf(copy);
  eq(`${counted(copy)}|${twice!.why}|${beside(twice!.twins)}|${readAgain(twice!, true)}`, `2000|other-account|${twice!.reader!.name} 1000 same|${ONLY.replace("Phantom", twice!.account!.name)}`, "one address on two accounts: 1,000 is there twice");
  await answer(copy, [twice!.holding], "stop");
  eq(counted(copy), 1000, "one stopped: 1,000");
}
{
  // Two holdings of one position in one account, from an old backup. The wallet holds 1,000.
  const store = await storeOf(phantom());
  await readHeld(store, solOnly(1000, 0), "2026-12-01");
  const sol = inAccount(store, "a");
  await store.saveHolding({ ...sol, id: "old-one", name: "SOL again" });
  await store.addValuations([{ ...eventsOf(store, sol.id)[0]!, id: "old-value", holdingId: "old-one" }]);
  const [u] = unreadOf(store);
  eq(`${counted(store)}|${u!.holding.id}|${u!.why}|${readAgain(u!, true)}`, "2000|old-one|second|One position needs only one holding, so one of the two can stop counting.", "a second holding of one position: there twice");
  ok(keepUnreadText(store.getState(), [u!]).startsWith("Net worth stays as it is. This value changes only when you type a new one. "), "a refresh gives its value to the first one, so Keep doesn't promise one");
  eq(u!.reader, undefined, "no other account reads that wallet");
  await answer(store, [u!.holding], "stop");
  const stopped = store.getState().holdings.find((h) => h.id === "old-one")!;
  eq(`${counted(store)}|${stopped.archived}|${stoppedUnread(stopped)}|${backButton([u!])}`, "1000|true|false|Track again", "stopped: 1,000. It has no wallet to wait for, so its button is Track again, and the window says so");
  eq(backButton([{ ...u!, why: "archived" }]), "Count again", "(one that nothing reads has Count again)");
}
{
  // Nothing of the wallet was found at once: "close this and tap Refresh prices again later". And a new
  // address for a second wallet: "give the new one its own account".
  const store = await pairOf();
  let checks = await run(store, solOnly(0, 0), "2026-12-10");
  eq(`${counted(store)}|${asked(store, checks).length}`, "51000|2", "nothing found in either wallet: 51,000 stays");
  checks = await run(store, solOnly(1000, 50000), "2026-12-11", checks);
  eq(`${counted(store)}|${asked(store, checks).length}`, "51000|0", "the next refresh finds both: 51,000, and nothing to answer");
  const W3 = base58Encode(new Uint8Array(32).fill(11));
  const world: Held = { ...solOnly(1000, 50000), [W3]: [[solLink, 20]] };
  await store.saveAccount(at("d", W3, { name: "New" }));
  await run(store, world, "2026-12-12", checks);
  eq(counted(store), 51020, "the new wallet on its own account: 1,000 + 50,000 + 20");
  const moved = await pairOf();
  await moved.saveAccount(phantom({ wallet: { chain: "solana", address: W3 } }));
  await run(moved, world, "2026-12-12");
  eq(counted(moved), 50020, "(on Phantom instead, its SOL gets the new wallet's 20, as the form says before it is saved)");
}

section("What the questions say");
{
  // Phantom has $1,000 of SOL and a loan, Ledger $50,000 in another wallet.
  const store = await storeOf(phantom(), ledger(), at("c", undefined, { name: "Bank" }));
  await readHeld(store, HELD, "2026-12-01");
  const id = inAccount(store, "a").id;
  // Phantom is archived and kept, and Bank gets its address: unarchiving Phantom wouldn't have it read.
  await answer(store, [...store.getState().holdings].filter((h) => h.accountId === "a"), "keep", phantom({ archived: true }));
  await store.saveAccount(at("c", W1, { name: "Bank" }));
  await readHeld(store, HELD, DAY[0]);
  const again = unreadOf(store).find((u) => u.holding.id === id)!;
  eq(`${again.why}|${again.reader?.name}|${beside(again.twins)}`, "archived|Bank|Bank 1000 same", "Bank reads that wallet now");
  eq(readAgain(again, true), READER, "so the owner isn't told to unarchive Phantom");
  eq(readAgain(again, false), READER.replace("Once it counts", "Once they count").replace("counting it here, or it counts", "counting them here, or they count"), "(of two)");
  ok(keepUnreadText(store.getState(), [again, again]).startsWith("Net worth stays as it is. These values change only when you type a new one, or when a refresh reads the wallet of Phantom."), "(and Keep, of two)");
  // The same when it isn't noted from which wallet Phantom's value is: its address says it.
  const s2 = store.getState();
  const bare = new Map([...eventsByHolding(s2)].map(([k, list]) => [k, list.map((e) => ({ ...e, readFrom: undefined }))]));
  eq(unreadHoldings(s2.accounts, s2.holdings, bare).filter((u) => u.holding.id === id).map((u) => `${u.why} ${u.reader?.name}`).join(), "archived Bank", "also for a value from before the app noted the wallet");
  // The address was removed instead.
  await store.saveAccount(at("a", undefined, { name: "Phantom" }));
  eq(`${unreadOf(store).find((u) => u.holding.id === id)!.why}|${readAgain(unreadOf(store).find((u) => u.holding.id === id)!, true)}`, `no-address|${READER}`, "nor to put the address back, as Bank has it");
  // Phantom gets a third wallet that isn't read yet: its value is of the earlier one.
  await store.saveAccount(at("a", base58Encode(new Uint8Array(32).fill(11)), { name: "Phantom" }));
  const next = unreadOf(store).filter((u) => u.holding.id === id);
  eq(next.map((u) => `${u.why}|${doubtOf(u)}|${unreadBecause(u)}|${u.reader?.name}`).join(), "earlier|to check|the last value is from another wallet than the one Phantom has now|undefined", "an account that is read again is to check, not 'not read any more'");
  eq(keepUnreadText(store.getState(), next), "Net worth stays as it is. This value changes only when you type a new one, or when a refresh reads the wallet of Phantom. $1,000 counts twice then, here and in Bank. The app won't ask again while nothing changes.", "and Keep names what counts twice");
  ok(readAgain(next[0]!, true).startsWith("Refresh prices may settle it without an answer"), "which may settle it");
  // As it says: kept, then read without it, it is asked about.
  await answer(store, unreadOf(store).map((u) => u.holding), "keep");
  eq(open(store), "", "(kept)");
  const missed = await run(store, HELD, DAY[1]);
  ok(asked(store, missed).some((u) => u.holding.id === id), "that refresh didn't find it: asked again");
  // In no account, there is none to change.
  ok(readAgain({ why: "no-account" }, true).startsWith("To have that wallet read again, put its address on an account in Manage"), "in no account: put on one");
  ok(keepUnreadText(store.getState(), [{ ...again, why: "no-account", account: undefined }]).startsWith("Net worth stays as it is. This value changes only when you type a new one. "), "and nothing reads it as it is");
}

section("A reading corrected by hand is still a reading");
{
  // Phantom had W1, and has W2 now. An older copy of the app read it, and the owner corrects that here.
  const store = await storeOf(phantom(), at("b", W2, { name: "Old" }));
  await readHeld(store, solOnly(300, 10000), "2026-12-01");
  await answer(store, [inAccount(store, "b")], "keep", at("b", undefined, { name: "Old" }));
  await store.saveAccount(phantom({ wallet: { chain: "solana", address: W2 } }));
  await readHeld(store, solOnly(300, 10010), DAY[0]);
  const sol = inAccount(store, "a");
  const own = (): HoldingEvent => eventsOf(store, sol.id).find((e) => e.date === DAY[0])!;
  await store.addValuations([{ ...own(), readFrom: undefined }]);
  eq(`${counted(store)}|${open(store)}`, "20010|b/token no-address [Phantom 10010 maybe]", "read by the older copy: asked, as 10,000 may be there twice");
  await store.saveHoldingEvent({ ...own(), note: undefined, amount: 10020 });
  eq(`${counted(store)}|${walletReadFrom(eventsOf(store, sol.id))}|${open(store)}`, "20020|undefined|b/token no-address [Phantom 10020 maybe]", "corrected by hand: still asked, and not taken to be from the wallet of the value before it");
  // A value typed by hand, or a live price, is no reading: what was read before still says the wallet.
  const h = "w-x";
  const mark = (over: Partial<HoldingEvent>): HoldingEvent => ({ id: `auto-${h}-2026-12-01`, holdingId: h, date: "2026-12-01", type: "valuation", amount: 5, createdAt: "2026-12-01T10:00:00.000Z", ...over });
  const read = mark({ note: `${WALLET_VALUATION_NOTE} x`, readFrom: "w1" });
  const next = { date: "2026-12-02", createdAt: "2026-12-02T10:00:00.000Z" };
  eq(
    [
      walletReadFrom([read, mark({ ...next, id: "typed" })]),
      walletReadFrom([read, mark({ ...next, id: `auto-${h}-2026-12-02`, note: "auto: live price" })]),
      walletReadFrom([read, mark({ ...next, id: `auto-${h}-2026-12-02`, type: "buy" })]),
      walletReadFrom([read, mark({ ...next, id: `auto-${h}-2026-12-02` })]),
      walletReadFrom([read, mark({ ...next, id: `auto-${h}-2026-12-02`, readFrom: "w2" })]),
    ].join(),
    "w1,w1,w1,,w2",
    "typed, live price, another record: w1. Corrected: what it says itself",
  );
}
{
  // Kept though not found, found again and corrected by hand, then lost again: asked again, as Keep says.
  const store = await pairOf();
  await say(store, await run(store, solOnly(0, 50000), "2026-12-10"), "keep");
  await readHeld(store, solOnly(1200, 50000), DAY[0]);
  const own = eventsOf(store, inAccount(store, "a").id).find((e) => e.date === DAY[0])!;
  await store.saveHoldingEvent({ ...own, note: undefined, amount: 1210 });
  eq(asked(store, await run(store, solOnly(0, 50000), DAY[1])).map((u) => u.value).join(), "1210", "a refresh found it and then lost it: asked, also when the value found was corrected");
}
{
  // Not found here, then read on another device and corrected there by hand: found.
  const store = await pairOf();
  const checks = await run(store, solOnly(0, 50000), "2026-12-10");
  await readHeld(store, solOnly(1200, 50000), "2026-12-11");
  eq(asked(store, checks).length, 0, "(read since: not asked)");
  await store.saveHoldingEvent({ ...eventsOf(store, inAccount(store, "a").id).find((e) => e.date === "2026-12-11")!, note: undefined, amount: 1210 });
  eq(asked(store, checks).length, 0, "nor when that value was corrected");
  // Kept beside b, then read again and corrected: that answer is over, for what it says of b as well.
  const h = (id: string, accountId: string): Holding => ({ id, name: id, personId: "p1", accountId, assetClass: "crypto", currency: "USD", incomeMode: "accumulating", onchain: solLink });
  const value = (id: string, holdingId: string, day: string, over: Partial<HoldingEvent>): HoldingEvent => ({ id, holdingId, date: day, type: "valuation", amount: 1000, createdAt: `${day}T10:00:00.000Z`, readFrom: walletTag(phantom().wallet), ...over });
  const corrected = value("auto-x-2026-12-04", "x", "2026-12-04", {});
  const x = [value("keep-unread-x-2026-12-03", "x", "2026-12-03", { keptWith: ["y"] }), corrected];
  const y = [value("auto-y-2026-12-01", "y", "2026-12-01", { note: WALLET_VALUATION_NOTE }), value("keep-unread-y-2026-12-02", "y", "2026-12-02", {})];
  eq(unreadHoldings([phantom(), at("b")], [h("x", "a"), h("y", "b")], new Map([["x", x], ["y", y]])).map((u) => `${u.holding.id} ${u.kept}`).join(), "y false", "y is asked about beside x");
  eq(unreadHoldings([phantom(), at("b")], [h("x", "a"), h("y", "b")], new Map([["x", x.slice(0, 1)], ["y", y]])).map((u) => `${u.holding.id} ${u.kept}`).join(), "y true", "(and not before that reading)");
  eq([keptBeside("y", ["x"], [h("x", "a")], new Map([["x", x]]), "2026-12-05", "2026-12-05T10:00:00.000Z").length, keptBeside("y", ["x"], [h("x", "a")], new Map([["x", x.slice(0, 1)]]), "2026-12-05", "2026-12-05T10:00:00.000Z").length].join(), "0,1", "nor is x kept once more when y counts again");
  eq([isWalletReading(corrected), isWalletReading({ ...corrected, type: "buy" }), isWalletReading({ ...corrected, id: "typed" }), isWalletReading({ ...corrected, note: "auto: live price" })].join(), "true,false,false,false", "what is a reading");
}
{
  // a's wallet W1 went to b, a was kept, and an older copy of the app refreshes b each day: one question, not one a day.
  // c is a third wallet, with SOL of its own.
  const W3 = base58Encode(new Uint8Array(32).fill(11));
  const store = await storeOf(at("a", W1), at("b", W2), at("c", W3));
  const world = (n: number): Held => ({ [W1]: [[solLink, 10000 + n]], [W2]: [[solLink, 50000 + n]], [W3]: [[solLink, 700 + n]] });
  await readHeld(store, world(0), "2026-12-01");
  await answer(store, [inAccount(store, "a")], "keep", at("a"));
  await store.saveAccount(at("b", W1));
  let days = 0;
  for (const [i, day] of DAY.entries()) {
    await readHeld(store, world(i + 1), day);
    // This version reads it on the first day, and the older one after that.
    for (const e of eventsOf(store, inAccount(store, "b").id)) if (i > 0 && e.date === day) await store.addValuations([{ ...e, readFrom: undefined }]);
    const list = unreadOf(store).filter((u) => !u.kept);
    if (list.length > 0) days++;
    ok(list.every((u) => u.why === "no-address"), "and never that b's value may be from another wallet than its own");
    await answer(store, list.map((u) => u.holding), "keep");
  }
  eq(days, 1, "kept on the first day, and not asked again on the four after it");
}

section("A value corrected by hand keeps what is known of it");
{
  const e: HoldingEvent = { id: "x", holdingId: "h", date: "2026-12-01", type: "valuation", amount: 5, readFrom: "w1", keptWith: ["a"] };
  eq(JSON.stringify([keptWalletFields(e, "valuation"), keptWalletFields(e, "buy"), keptWalletFields({ ...e, readFrom: undefined, keptWith: undefined }, "valuation"), keptWalletFields(null, "valuation")]), JSON.stringify([{ readFrom: "w1", keptWith: ["a"] }, {}, {}, {}]), "its wallet and what it was kept beside; nothing for a new record, or one turned into a buy");
  ok(readFileSync(new URL("../src/features/portfolio/ui/Investments.tsx", import.meta.url), "utf8").includes("...keptWalletFields(initial, type),"), "the form saves them");
}

section("Backup and restore keep the answers");
{
  // A pair kept, and one not asked about yet.
  const pair = await storeOf(at("a", W1));
  await readHeld(pair, HELD, "2026-12-01");
  await answer(pair, pair.getState().holdings, "keep", at("a"));
  await pair.saveAccount(at("b", W1));
  await readHeld(pair, HELD, DAY[0]);
  await answer(pair, [inAccount(pair, "a")], "keep");
  const copy = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await copy.applyDocument((await new SyncController(copy).previewBackup(await new SyncController(pair).exportBackup())).doc, { dirty: true });
  eq(`${open(copy)}|${counted(copy)}`, "a/kamino no-address [Acc b 25000 same]|52000", "restored: the pair that was kept is quiet, the other is still asked about ($26,000 twice)");
}
{
  const store = await start();
  const s = store.getState();
  const [sol, usdc, earn, loan] = ["SOL", "USDC", "Jupiter", "Kamino"].map((n) => named(store, n));
  // Loan gone, Earn kept, then the address removed: SOL stopped, USDC kept.
  const checks = recorded(store, await refresh(store, { ...GOOD, earn: [], kamino: [] }, "2026-12-02"), { checked: {} }, "2026-12-02T10:01:00.000Z");
  await answerUnlisted(store, asked(store, checks), new Map([[loan!.id, "gone"], [earn!.id, "keep"]]), () => {});
  await answer(store, [sol!], "stop", { ...s.accounts[0]!, wallet: undefined });
  await answer(store, [usdc!, earn!], "keep");
  eq(counted(store), 9500, "USDC $2,500 and Earn $7,000 are kept");
  const target = await createPortfolioStore(createMemoryStorage(SCHEMA));
  const { doc } = await new SyncController(target).previewBackup(await new SyncController(store).exportBackup());
  await target.applyDocument(doc, { dirty: true });
  eq(counted(target), 9500, "restored on an empty device: the same $9,500");
  eq(`${unanswered(target)}|${asked(target, checks).length}`, "|0", "nothing is asked again");
  eq(named(target, "SOL").stoppedCountingOn, todayIso(), "and SOL still knows since when it is stopped");
  await target.saveAccount(acct());
  await refresh(target, GOOD, tomorrow(todayIso()));
  ok(counted(target) === 44500 && target.getState().holdings.length === 4, "the address back: all $44,500, in the same four holdings");
}

section("The three together, and the 30-day refresh");
{
  // A buy recorded after the reading, then the position isn't listed, then its account is archived.
  const store = await start();
  const usdc = named(store, "USDC");
  await store.saveHoldingEvent({ id: "b1", holdingId: usdc.id, date: "2026-12-02", type: "buy", units: 500, price: 1, createdAt: "2026-12-02T09:00:00.000Z" });
  const r = await refresh(store, { ...GOOD, usdc: null }, "2026-12-02");
  const checks = recorded(store, r, { checked: {} }, "2026-12-02T10:01:00.000Z");
  ok(asked(store, checks).length === 1 && counted(store) === 44500, "overtaken by a buy and then not listed: it still counts, and is asked about");
  const twice = await start();
  await answerUnlisted(twice, [{ holding: named(twice, "USDC"), value: 2500, valueOn: "2026-12-01", since: "2026-12-02", twins: [] }], new Map([[named(twice, "USDC").id, "keep"]]), () => {});
  await twice.saveAccount(acct({ archived: true }));
  eq(unanswered(twice).split("; ").length, 4, "kept because it wasn't listed, then its account is archived: that is another question, for all four");
  await store.saveAccount(acct({ archived: true }));
  ok(asked(store, checks).length === 0 && unreadOf(store).length === 4, "its account archived: one question per holding, not two");

  // What is due: nothing reads the holdings, so they don't make the automatic refresh run.
  const s = store.getState();
  const now = Date.parse("2027-06-01T10:00:00.000Z");
  const live = autoRefreshLive(s, "2027-06-01");
  eq(live.length, 0, "unread wallet holdings aren't ones a refresh can value");
  eq(autoRefreshDue({ live, wallets: false, events: s.holdingEvents, checks: { checked: {} }, now, today: "2027-06-01" }), false, "so the 30-day refresh doesn't start for them, on any day");
  await store.saveAccount(acct());
  // Kept though not listed, read by nobody: due once in 30 days, not daily.
  await answerUnlisted(store, asked(store, checks), new Map([[usdc.id, "keep"]]), () => {});
  eq(lastReads(eventsOf(store, usdc.id)).get(usdc.id), "2026-12-01T10:00:00.000Z", "an answer isn't a reading");
  const day1 = "2027-06-01T10:00:00.000Z";
  const c1 = recorded(store, await refresh(store, { ...GOOD, usdc: null }, "2027-06-01"), checks, day1);
  const st = store.getState();
  const due = (iso: string) => autoRefreshDue({ live: autoRefreshLive(st, iso.slice(0, 10)), wallets: true, events: st.holdingEvents, checks: c1, now: Date.parse(iso), today: iso.slice(0, 10) });
  eq([due("2027-06-02T10:00:00.000Z"), due("2027-06-30T10:00:00.000Z"), due("2027-07-01T10:00:00.000Z")].join(), "false,false,true", "a refresh that didn't find it counts as this device's last one: the next is 30 days later");
  const blank = recorded(store, await refresh(store, BLANK, "2027-06-01"), { checked: {} }, day1);
  eq(blank.lastRun, day1, "even when nothing at all was found");

  // A made-up holding id proves that the answer ids can't be mixed up with a refresh's own.
  ok(walletAnswerOf({ type: "valuation", id: `auto-${walletHoldingId("a1", solLink)}-2026-12-01` }) === undefined && walletAnswerOf({ type: "buy", id: "gone-x-2026-12-01" }) === undefined, "a refresh's value, or another kind of record, is no answer");
  near(counted(store), 44500, 1e-9, "and after all of it $44,500 is still there");
}

done();
