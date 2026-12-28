// What a holding's value is after a trade recorded late (BUG-22), where a refresh writes its value
// when a value or trade is dated after the refresh's day (BUG-20), and the refresh writing
// nothing when the value hasn't changed or one was typed for the day (B11). Every expected
// figure below is worked out by hand in the comment next to it.

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, madeAgain } from "../src/features/portfolio/state/store";
import { findDeletions } from "../src/lib/sync/merge";
import type { Holding, HoldingEvent } from "../src/features/portfolio/model/types";
import { currentHoldingValue, dataQuality, holdingPnl, withFdAccrual } from "../src/features/portfolio/domain/holdings";
import { AUTO_VALUATION_NOTE, EDITED_TODAY, ENTERED_TODAY, WALLET_VALUATION_NOTE, buildValuations, refreshTarget } from "../src/features/portfolio/domain/prices";
import { formatDate, formatSmallMoney } from "../src/lib/util/format";
import { afterRun, autoRefreshDue, dismissAutoNews, lastReads, loadPriceChecks, priceChecks, PRICE_CHECKS_KEY, recordRun, type PriceChecks } from "../src/features/portfolio/ui/price-news";
import { autoRefresh, autoRefreshLive, autoRefreshMayStart, readPrices, runOutcome } from "../src/features/portfolio/ui/price-refresh";
import { eventsByHoldingOn } from "../src/features/portfolio/ui/helpers";
import { isHeld } from "../src/features/portfolio/domain/holdings";
import { markTried } from "../src/features/portfolio/ui/price-news";
import { NoPriceSheetError, SheetsOracle } from "../src/lib/google/sheets-oracle";
import { overtakenBy } from "../src/features/portfolio/domain/holdings";
import { overtakenText, shownFailure } from "../src/features/portfolio/domain/holding-figures";
import { OVERTAKEN_TODAY } from "../src/features/portfolio/domain/prices";
import { planImport } from "../src/features/portfolio/domain/import/holdings";
import { fetchPrices } from "../src/features/portfolio/services/price-service";
import { googleFinanceProvider } from "../src/lib/prices/googlefinance";
import type { PriceProviderRegistry } from "../src/lib/prices/types";
import { todayIso } from "../src/lib/util/format";
import { holdingFigures, refreshCanValue, stillFailing, valueAge } from "../src/features/portfolio/domain/holding-figures";
import { done, eq, ok, section } from "./_harness";

const H = "h";
const ev = (id: string, e: Omit<HoldingEvent, "id" | "holdingId">): HoldingEvent => ({ id, holdingId: H, ...e });
const at = (day: string, hour = 10): string => `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const holding: Holding = { id: H, name: "Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating", ticker: "X", priceSource: "mfapi" };

section("[values] BUG-22: a sale dated before a live-price value but recorded after it");
{
  // Buy 100 at 10 on 1 Dec. A refresh on 8 Dec saves 100 x 15 = 1,500 with its price, 15.
  // On 9 Dec a sale of 50 at 12, dated 1 Dec, is recorded.
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 100, price: 10, createdAt: at("2026-12-01") });
  const mark = ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 1500, price: 15, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-08") });
  const sale = ev("s", { date: "2026-12-01", type: "sell", units: 50, price: 12, createdAt: at("2026-12-09") });
  const events = [buy, mark, sale];
  // 50 units held now x 15 = 750 (it showed 1,500 before).
  eq(currentHoldingValue(events), 750, "the value is the units held now (50) times the saved price (15): 750");
  // Invested 100 x 10 = 1,000; the sale brought 50 x 12 = 600; gain 750 + 600 - 1,000 = 350.
  const pnl = holdingPnl(events);
  eq(`${pnl.invested}|${pnl.value}|${pnl.income}|${pnl.absoluteGain}`, "1000|750|600|350", "gain 350 (it was 1,250)");
  eq(dataQuality(events), "complete", "and the holding still counts as complete");
  // A buy of 20 recorded later, dated 2 Dec: 70 units x 15 = 1,050.
  eq(currentHoldingValue([...events, ev("b2", { date: "2026-12-02", type: "buy", units: 20, price: 11, createdAt: at("2026-12-10") })]), 1050, "a later-recorded buy of 20: 70 x 15 = 1,050");
  // A buy dated after the value still leaves it needing a value, as before.
  eq(currentHoldingValue([...events, ev("b3", { date: "2026-12-09", type: "buy", units: 1, price: 15, createdAt: at("2026-12-09") })]), null, "a buy dated after the value: needs a value, as before");
  // Part of the position has no quantity (an amount-only buy): units x price would drop it, so
  // the saved figure stays (1,500, not 100 x 14 = 1,400 from the price it carries).
  eq(currentHoldingValue([buy, ev("b4", { date: "2026-12-01", type: "buy", amount: 500, createdAt: at("2026-12-01") }), { ...mark, price: 14 }]), 1500, "with part of it lacking a quantity, the saved figure stays (1,500, not 100 x 14)");
  // Review r3, finding 2: when the units held now can't price it, a trade recorded after the
  // value leaves the holding needing a value, rather than the 1,500 that no longer matches it.
  eq(currentHoldingValue([buy, mark, { ...sale, units: 120 }]), null, "oversold by a sale recorded later (100 - 120 = -20 units): needs a value");
  eq(currentHoldingValue([buy, mark, ev("b5", { date: "2026-12-01", type: "buy", amount: 500, createdAt: at("2026-12-09") })]), null, "a buy with no units recorded later: needs a value");
  // A value without its price (a wallet's) keeps the saved figure.
  const wallet = ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 1500, note: `${WALLET_VALUATION_NOTE} · 100 X`, createdAt: at("2026-12-08") });
  eq(currentHoldingValue([buy, wallet, sale]), 1500, "a wallet's value (no price, it is what the wallet held) stays 1,500");
}

section("[values] BUG-22: a value entered by hand, then a trade with units recorded after it");
{
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 10, price: 100, createdAt: at("2026-12-01") });
  const typed = ev("v", { date: "2026-12-08", type: "valuation", amount: 1200, createdAt: at("2026-12-08") });
  const saleLate = ev("s", { date: "2026-12-02", type: "sell", units: 5, price: 110, createdAt: at("2026-12-09") });
  eq(currentHoldingValue([buy, typed]), 1200, "the typed value shows: 1,200");
  eq(currentHoldingValue([buy, typed, saleLate]), null, "a sale dated 2 Dec recorded on 9 Dec, after the value: needs a value");
  eq(dataQuality([buy, typed, saleLate]), "needs-valuation", "and the badge says so");
  eq(currentHoldingValue([buy, typed, { ...saleLate, createdAt: at("2026-12-07") }]), 1200, "the same sale recorded before the value: 1,200 stays");
  eq(currentHoldingValue([buy, { ...typed, editedAt: at("2026-12-10") }, saleLate]), 1200, "the value typed again after the sale: 1,200 stays");
  eq(currentHoldingValue([buy, typed, { ...saleLate, createdAt: undefined }]), 1200, "a sale with no record time (older data): the date rule alone, 1,200");
  eq(currentHoldingValue([buy, typed, ev("d", { date: "2026-12-03", type: "dividend", amount: 40, createdAt: at("2026-12-09") })]), 1200, "a dividend recorded later changes no units: 1,200");
  // Review r3: a buy with no units changes what is held as much as one with units, so the 1,200
  // typed before it no longer matches the holding either.
  eq(currentHoldingValue([buy, typed, ev("a", { date: "2026-12-03", type: "buy", amount: 300, createdAt: at("2026-12-09") })]), null, "a buy with no units recorded later: needs a value too");
  // A holding with no units at all is valued by hand: a buy recorded late keeps the date rule.
  const amountOnly = [ev("o", { date: "2026-01-01", type: "opening", amount: 1000, createdAt: at("2026-01-01") }), typed];
  eq(currentHoldingValue([...amountOnly, ev("a", { date: "2026-12-03", type: "buy", amount: 300, createdAt: at("2026-12-09") })]), 1200, "no units anywhere: a buy dated before the value, recorded later, leaves 1,200");
  // An opening isn't a trade: it says what was held all along, and the 1,200 was the whole holding's.
  eq(currentHoldingValue([buy, typed, ev("o", { date: "2026-11-01", type: "opening", units: 3, amount: 300, createdAt: at("2026-12-09") })]), 1200, "an opening with units recorded later: 1,200 stays");
  // A live-price value edited by hand loses its mark: it is the user's value now.
  const edited = ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 1300, price: 130, note: "checked", createdAt: at("2026-12-08") });
  eq(currentHoldingValue([buy, edited]), 1300, "a refresh's value edited by hand shows as typed (1,300), not 10 x 130");
  eq(currentHoldingValue([buy, edited, saleLate]), null, "and a sale recorded after it leaves it needing a value");
}

section("[values] BUG-160: a live price when no trade is left");
{
  // 2 units at 3,200 were 6,400 on 8 Dec, and the buy has been taken out since.
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 2, price: 2500, createdAt: at("2026-12-01") });
  const mark = ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 6400, price: 3200, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-08") });
  const typed = (date: string) => ev(`v${date}`, { date, type: "valuation", amount: 700, createdAt: at(date) });
  const paid = ev("d", { date: "2026-12-05", type: "dividend", amount: 40, createdAt: at("2026-12-05") });
  eq(currentHoldingValue([buy, mark]), 6400, "with its buy: 2 x 3,200");
  for (const [events, what] of [
    [[mark], "the price alone"],
    [[mark, paid], "with a dividend"],
    [[mark, { ...paid, date: "2026-12-10" }], "with a dividend after it"],
    [[{ ...mark, id: "auto-h-2026-12-02", date: "2026-12-02" }, mark], "with an older price"],
    [[typed("2026-12-02"), mark], "with a value typed before it, which may have been for the units too"],
  ] as const) {
    const list = [...events];
    const pnl = holdingPnl(list);
    eq(`${currentHoldingValue(list)}|${pnl.value}|${pnl.absoluteGain}|${dataQuality(list)}|${valueAge(true, list, "2026-12-08")}`, "null|null|null|needs-valuation|null", `${what}: no value`);
    ok(overtakenText(list)?.startsWith(`The price of ${formatDate("2026-12-08")} doesn't count, as no buy or starting position is left`) === true, "and the reason is there");
  }
  // What a person typed is ordinary for something that has no units, and so is what a wallet held.
  eq(currentHoldingValue([typed("2026-12-02")]), 700, "a value typed, and nothing bought: 700");
  eq(currentHoldingValue([mark, typed("2026-12-09")]), 700, "typed after the price: 700");
  eq(currentHoldingValue([{ ...mark, note: `${WALLET_VALUATION_NOTE} \u00B7 2 X`, price: undefined }]), 6400, "read from a wallet: 6,400");
  eq(currentHoldingValue([{ ...mark, note: undefined, price: undefined }]), 6400, "a live price that a person saved again: theirs, 6,400");
  // The price is still good for what is bought anew: 5 x 3,200.
  eq(currentHoldingValue([mark, { ...buy, id: "b2", units: 5, createdAt: at("2026-12-20") }]), 16000, "five bought instead: 5 x 3,200 = 16,000");
  // Made a fixed deposit after its units were gone: 6,400 isn't money that earns interest.
  const deposit: Holding = { ...holding, assetClass: "debt", fd: { ratePct: 7, compounding: "simple" } };
  eq(currentHoldingValue(withFdAccrual(deposit, [mark], "2026-12-20")), null, "a deposit doesn't grow from it");
  ok(currentHoldingValue(withFdAccrual(deposit, [typed("2026-12-02")], "2026-12-20"))! > 700, "and still does from a value typed");
}

section("[values] BUG-22: correcting the opening leaves the value typed");
{
  // Gold: 10 units held since 1 Jan at a cost of 50,000, valued by hand at 80,000 on 1 Dec.
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding({ id: "G", name: "Gold", personId: "shared", assetClass: "gold", currency: "INR", incomeMode: "accumulating" });
  const opening = { id: "o", holdingId: "G", date: "2026-01-01", type: "opening" as const, units: 10, amount: 50000, createdAt: at("2026-11-01") };
  await store.saveHoldingEvent(opening);
  await store.saveHoldingEvent({ id: "v", holdingId: "G", date: "2026-12-01", type: "valuation", amount: 80000, createdAt: at("2026-12-01") });
  // The value as last saved on 1 Dec: the store stamps this run's time on what it saves.
  const evs = () => store.getState().holdingEvents.filter((e) => e.holdingId === "G").map((e) => (e.id === "v" ? { ...e, editedAt: undefined } : e));
  const now = () => `${currentHoldingValue(evs())}|${holdingPnl(evs()).invested}|${overtakenBy(evs())?.trade.type ?? "none"}|${evs().length}`;
  eq(now(), "80000|50000|none|2", "80,000 at a cost of 50,000");
  await store.setOpeningPosition("G", { units: 10, cost: 51000, date: "2026-01-01" });
  eq(evs().find((e) => e.id === "o")?.createdAt, at("2026-11-01"), "a corrected opening keeps its time, before the value's");
  eq(now(), "80000|51000|none|2", "the cost corrected to 51,000: the value stays 80,000");
  await store.setOpeningPosition("G", { units: 10, cost: 51000, date: "2026-02-01" });
  eq(now(), "80000|51000|none|2", "the date corrected: 80,000");
  await store.setOpeningPosition("G", { units: 12, cost: 51000, date: "2026-02-01" });
  eq(now(), "80000|51000|none|2", "the quantity corrected: 80,000, what the whole of it was said to be worth");
  // A sale recorded after the value still takes it away, and is the one named.
  await store.saveHoldingEvent({ id: "s", holdingId: "G", date: "2026-11-20", type: "sell", units: 2, price: 8000 });
  eq(now(), "null|51000|sell|3", "a sale recorded after it, dated 20 Nov: needs a value, and the sale is named");
  await store.setOpeningPosition("G", { units: 12, cost: 52000, date: "2026-02-01" });
  eq(now(), "null|52000|sell|3", "the opening saved last of all: the sale is still the one named");
  // Held by amount alone, then its quantity is set for the first time.
  const amountOnly = [{ ...opening, units: undefined }, evs().find((e) => e.id === "v")!];
  eq(currentHoldingValue(amountOnly), 80000, "no quantity yet: 80,000");
  eq(currentHoldingValue([{ ...opening, createdAt: at("2026-12-10") }, amountOnly[1]!]), 80000, "its quantity set for the first time on 10 Dec: 80,000");
  // The same day follows the date rule, as before: which came first can matter there.
  eq(currentHoldingValue([{ ...opening, date: "2026-12-01", createdAt: at("2026-12-01", 15) }, amountOnly[1]!]), null, "an opening dated the value's own day and saved after it: needs a value, as before");
}

section("[values] BUG-22: an opening against a refresh's price the units can't work out again");
{
  // 100 units, 50 sold on 1 Dec, and a refresh on 8 Dec: 50 x 15 = 750. On 9 Dec the opening is
  // corrected to 40 units: 40 - 50 is less than none, so the units can't price it and 750 is wrong.
  const mark = ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 750, price: 15, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-08") });
  const sale = ev("s", { date: "2026-12-01", type: "sell", units: 50, price: 12, createdAt: at("2026-12-01") });
  const opening = ev("o", { date: "2026-01-01", type: "opening", units: 100, amount: 1000, createdAt: at("2026-01-01") });
  eq(currentHoldingValue([opening, sale, mark]), 750, "50 held x 15 = 750");
  eq(currentHoldingValue([{ ...opening, units: 90, createdAt: at("2026-12-09") }, sale, mark]), 600, "corrected to 90: 40 held x 15 = 600");
  eq(currentHoldingValue([{ ...opening, units: 40, createdAt: at("2026-12-09") }, sale, mark]), null, "corrected to 40, fewer than were sold: needs a value, not 750");
}

section("[refresh] BUG-20: where a refresh on 22 Dec writes, or why it doesn't");
{
  const D = "2026-12-22";
  const slot = (events: HoldingEvent[]) => {
    const t = refreshTarget(events, H, D);
    return "reason" in t ? `skip: ${t.reason}` : `${t.id} on ${t.date}`;
  };
  eq(slot([]), "auto-h-2026-12-22 on 2026-12-22", "nothing dated after today: today's own record");
  const base = ev("b", { date: "2026-12-01", type: "buy", units: 10, price: 100, createdAt: at("2026-12-01") });
  eq(slot([base, ev("auto-h-2026-12-22", { date: D, type: "valuation", amount: 999, note: "mine" })]), "skip: today's value was edited manually, not overwritten", "today's own record edited by hand: kept");
  eq(slot([base, ev("v", { date: D, type: "valuation", amount: 999 })]), "skip: a value for today was entered by hand, not overwritten", "a value typed for today: kept");
  const ahead = ev("auto-h-2026-12-23", { date: "2026-12-23", type: "valuation", amount: 1100, price: 110, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-22", 20) });
  eq(slot([base, ahead]), "auto-h-2026-12-23 on 2026-12-23", "a refresh's value dated 23 Dec (another device's day): written over");
  const handAhead = ev("v23", { date: "2026-12-23", type: "valuation", amount: 1100 });
  eq(slot([base, handAhead]), `skip: a value entered by hand is dated ${formatDate("2026-12-23")}, after today, so today's wasn't saved. Correct its date if it's wrong`, "a typed value dated 23 Dec: kept, and the date is named");
  eq(slot([base, handAhead, { ...ahead, id: "auto-h-2026-12-24", date: "2026-12-24" }]), "auto-h-2026-12-24 on 2026-12-24", "a typed 23 Dec value under a refresh's 24 Dec one: the shown 24 Dec one is written over");
  eq(slot([base, ev("s", { date: "2026-12-30", type: "sell", units: 1, price: 100 })]), `skip: a sale is dated ${formatDate("2026-12-30")}, after today, so no value can show before then and today's wasn't saved`, "a sale dated 30 Dec: skipped, the date named");
  eq(slot([base, ev("a1", { date: "2026-12-24", type: "adjustment", amount: 5 }), ev("a2", { date: "2026-12-28", type: "adjustment", amount: 5 })]), `skip: an adjustment is dated ${formatDate("2026-12-28")}, after today, so no value can show before then and today's wasn't saved`, "two later adjustments: the last date is named (28 Dec)");
  eq(slot([base, ev("d", { date: "2026-12-28", type: "dividend", amount: 5 })]), "auto-h-2026-12-22 on 2026-12-22", "a dividend dated later hides no value (BUG-131): today's is written");
  eq(slot([base, ahead, ev("b23", { date: "2026-12-23", type: "buy", units: 1, price: 110 })]), "auto-h-2026-12-23 on 2026-12-23", "a buy on the same day as the 23 Dec value: the value is written over (written later, it shows)");
  eq(slot([base, ahead, ev("b24", { date: "2026-12-24", type: "buy", units: 1, price: 110 })]), `skip: a buy is dated ${formatDate("2026-12-24")}, after today, so no value can show before then and today's wasn't saved`, "a buy dated after the 23 Dec value: skipped");
}

section("[refresh] the price refresh: unchanged, typed today, a value dated after today");
{
  const D = "2026-12-22";
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 10, price: 100, createdAt: at("2026-12-01") });
  const run = (events: HoldingEvent[], price: number) => buildValuations([holding], new Map([[H, events]]), new Map([[H, price]]), D);
  const first = run([buy], 120);
  eq(first.valuations.map((v) => `${v.id}|${v.date}|${v.amount}|${v.price}`).join(), "auto-h-2026-12-22|2026-12-22|1200|120", "10 x 120 = 1,200 written for today");
  const shown = ev("auto-h-2026-12-01", { date: "2026-12-01", type: "valuation", amount: 1200, price: 120, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-01", 12) });
  const same = run([buy, shown], 120);
  ok(same.valuations.length === 0 && same.unchanged.length === 1 && same.skipped.length === 0, "the same price as shown (1,200): nothing written, reported unchanged, not skipped");
  eq(run([buy, shown], 120.0004).unchanged.length, 1, "10 x 120.0004 = 1,200.004 is 1,200.00 to the cent: unchanged");
  eq(run([buy, shown], 120.004).valuations[0]?.amount, 1200.04, "10 x 120.004 = 1,200.04 differs by a cent: written");
  const typedToday = ev("v", { date: D, type: "valuation", amount: 1111, createdAt: at(D, 8) });
  const kept = run([buy, typedToday], 130);
  ok(kept.valuations.length === 0 && kept.skipped[0]?.reason === "a value for today was entered by hand, not overwritten", "a value typed for today survives the price refresh (it was replaced before)");
  eq(currentHoldingValue([buy, typedToday]), 1111, "and it is the one shown: 1,111");
  const ahead = ev("auto-h-2026-12-23", { date: "2026-12-23", type: "valuation", amount: 1100, price: 110, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-22", 20) });
  eq(run([buy, ahead], 125).valuations.map((v) => `${v.id}|${v.date}|${v.amount}`).join(), "auto-h-2026-12-23|2026-12-23|1250", "a refresh's value dated 23 Dec: its record gets 10 x 125 = 1,250");
  const blocked = run([buy, ev("v23", { date: "2026-12-23", type: "valuation", amount: 1100 })], 125);
  ok(blocked.valuations.length === 0 && blocked.skipped[0]?.reason.includes(formatDate("2026-12-23")) === true, "a typed value dated 23 Dec: skipped with its date");
}

section("[store] the refresh's checks inside the store's lock (things changed during the fetch)");
{
  const D = "2026-12-22";
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding({ id: "H1", name: "VOO", personId: "shared", assetClass: "equity", currency: "USD", incomeMode: "accumulating" });
  await store.saveHoldingEvent({ id: "o1", holdingId: "H1", date: "2026-01-01", type: "opening", units: 10, amount: 1000 });
  const planned = { id: "auto-H1-2026-12-22", holdingId: "H1", date: D, type: "valuation" as const, amount: 500, price: 50, note: AUTO_VALUATION_NOTE };
  // During the fetch the user typed today's value.
  await store.saveHoldingEvent({ id: "typed", holdingId: "H1", date: D, type: "valuation", amount: 777 });
  eq(await store.addValuations([planned], D), 0, "a value typed for today during the fetch: nothing written");
  eq(currentHoldingValue(store.getState().holdingEvents.filter((e) => e.holdingId === "H1")), 777, "and 777 still shows");
  // Another holding: a refresh's value dated 23 Dec arrived (a sync) during the fetch.
  await store.saveHolding({ id: "H2", name: "VTI", personId: "shared", assetClass: "equity", currency: "USD", incomeMode: "accumulating" });
  await store.saveHoldingEvent({ id: "o2", holdingId: "H2", date: "2026-01-01", type: "opening", units: 4, amount: 400 });
  await store.addValuations([{ id: "auto-H2-2026-12-23", holdingId: "H2", date: "2026-12-23", type: "valuation", amount: 480, price: 120, note: AUTO_VALUATION_NOTE }]);
  eq(await store.addValuations([{ ...planned, id: "auto-H2-2026-12-22", holdingId: "H2", amount: 500, price: 125 }], D), 1, "written once");
  const h2 = store.getState().holdingEvents.filter((e) => e.holdingId === "H2" && e.type === "valuation");
  // 4 units x 125 = 500, written over the 23 Dec record; no 22 Dec record.
  eq(h2.map((e) => `${e.id}|${e.date}|${e.amount}`).sort().join(), "auto-H2-2026-12-23|2026-12-23|500", "into the 23 Dec record (4 x 125 = 500), no record for 22 Dec");
  eq(currentHoldingValue(store.getState().holdingEvents.filter((e) => e.holdingId === "H2")), 500, "and 500 shows");
  // Without the day (any other caller) nothing changes: the record goes where it says.
  eq(await store.addValuations([{ ...planned, id: "auto-H1-2026-12-21", date: "2026-12-21" }]), 1, "without a day, a value is written as given");
}

section("[auto refresh] due when a holding hasn't been read for 30 days and no full refresh ran here (B11)");
{
  const today = "2026-12-22";
  const now = Date.parse("2026-12-22T10:00:00.000Z");
  const mark = (holdingId: string, createdAt: string, note = AUTO_VALUATION_NOTE): HoldingEvent => ({ id: `m${holdingId}${createdAt}`, holdingId, date: createdAt.slice(0, 10), type: "valuation", amount: 1, note, createdAt });
  const none: PriceChecks = { checked: {} };
  const due = (events: HoldingEvent[], checks: PriceChecks = none, live: string[] = ["a"], wallets = false) => autoRefreshDue({ live, wallets, events, checks, now, today });
  ok(due([]), "a holding to read and never read: due");
  ok(!due([], none, []), "nothing a refresh reads: never");
  ok(due([], none, [], true), "only a wallet, never refreshed here: due");
  ok(!due([], { lastRun: "2026-12-20T09:00:00.000Z", checked: {} }, [], true), "only a wallet, refreshed here 2 days ago: not due");
  ok(due([mark("a", "2026-11-20T10:00:00.000Z")]), "read 32 days ago: due");
  ok(!due([mark("a", "2026-11-25T10:00:00.000Z")]), "27 days ago: not due");
  ok(due([mark("a", "2026-11-22T10:00:00.000Z")]), "exactly 30 days (30 x 24 hours) ago: due");
  ok(!due([mark("a", "2026-11-22T10:00:01.000Z")]), "one second short of 30 days: not due");
  ok(due([mark("a", "2026-11-20T10:00:00.000Z"), mark("a", "2026-12-20T10:00:00.000Z", "my value")]), "a value typed by hand 2 days ago isn't a read: due");
  ok(!due([mark("a", "2026-11-20T10:00:00.000Z"), mark("a", "2026-12-01T10:00:00.000Z", `${WALLET_VALUATION_NOTE} · 2 SOL`)]), "a wallet value 21 days ago is a read (from any device): not due");
  ok(!due([mark("a", "2026-11-01T10:00:00.000Z")], { lastRun: "2026-12-20T09:00:00.000Z", checked: {} }), "every holding refreshed here 2 days ago: not due");
  ok(due([mark("a", "2026-11-01T10:00:00.000Z")], { lastRun: "2026-11-21T09:00:00.000Z", checked: {} }), "every holding refreshed here 31 days ago, a read 51 days ago: due");
  ok(!due([], { lastTry: today, checked: {} }), "already tried here today: not again today, even never read");
  ok(due([], { lastTry: "2026-12-21", checked: {} }), "tried yesterday (it failed): due again today");
  // Review r1, finding 1: Fund A is read each time a buy is saved; Fund B was last read 60 days ago.
  ok(due([mark("a", "2026-12-17T10:00:00.000Z"), mark("b", "2026-10-23T10:00:00.000Z")], none, ["a", "b"]), "one holding read 5 days ago, another 60 days ago: due");
  ok(!due([mark("a", "2026-12-17T10:00:00.000Z"), mark("b", "2026-10-23T10:00:00.000Z")], none, ["a"]), "the 60-day one no longer refreshed (archived or not live): not due");
  ok(!due([mark("a", "2026-12-17T10:00:00.000Z"), mark("b", "2026-10-23T10:00:00.000Z")], { checked: { b: "2026-12-19T10:00:00.000Z" } }, ["a", "b"]), "the 60-day one found unchanged here 3 days ago: not due");
  ok(!due([mark("a", "2026-12-17T10:00:00.000Z"), mark("b", "2026-12-17T10:00:00.000Z")], { checked: { b: "2026-11-01T10:00:00.000Z" } }, ["a", "b"]), "an older check here doesn't hide a newer read on any device: b read 5 days ago, not due");
  ok(due([mark("a", "2026-12-17T10:00:00.000Z")], none, ["a", "c"]), "a holding never read at all (a new one, or one whose price never comes): due");
  ok(!due([mark("a", "2026-12-17T10:00:00.000Z")], { lastRun: "2026-12-12T10:00:00.000Z", checked: {} }, ["a", "c"]), "but not again within 30 days of a full refresh here: once in 30 days, not every day");
  // BUG-136: with the date behind, all that was read lies ahead. Nobody asked for a refresh, and it
  // would write over the newest values, on every device.
  for (const [what, later] of [["five days", "2026-12-27T10:00:00.000Z"], ["a year", "2027-12-22T10:00:00.000Z"]] as const) {
    ok(!due([mark("a", later)]), `the date is ${what} behind the newest value: not due`);
    ok(!due([mark("a", "2026-11-01T10:00:00.000Z")], { lastRun: later, checked: {} }), `${what} behind the last refresh here: not due`);
    ok(!due([mark("a", "2026-11-01T10:00:00.000Z")], { checked: { a: later } }), `${what} behind the last look at that holding here: not due`);
    ok(!due([], { lastRun: later, checked: {} }, [], true), `${what} behind the last refresh, with only a wallet: not due`);
  }
  const reads = lastReads([mark("a", "2026-12-01T10:00:00.000Z"), mark("a", "2026-12-05T10:00:00.000Z"), mark("b", "2026-12-03T10:00:00.000Z"), mark("b", "2026-12-09T10:00:00.000Z", "typed")]);
  eq(JSON.stringify([...reads].sort()), '[["a","2026-12-05T10:00:00.000Z"],["b","2026-12-03T10:00:00.000Z"]]', "each holding's newest refresh value, a typed one not counted");
}

section("[auto refresh] this device's record");
{
  const store = (raw: string | null) => ({ getItem: (k: string) => (k === PRICE_CHECKS_KEY ? raw : null) });
  eq(JSON.stringify(loadPriceChecks(store(null))), '{"checked":{}}', "nothing kept: empty");
  eq(JSON.stringify(loadPriceChecks(store("{bad"))), '{"checked":{}}', "unreadable: empty");
  eq(
    JSON.stringify(loadPriceChecks(store(JSON.stringify({ lastRun: "nope", lastTry: "2026-12-2", checked: { a: "2026-12-01T10:00:00.000Z", b: 5, c: "yesterday" } })))),
    '{"checked":{"a":"2026-12-01T10:00:00.000Z"}}',
    "a bad time, a bad day and bad entries are dropped; the good entry is kept",
  );
  const news = { day: "2026-12-22", updated: 1, unchanged: 2, failed: 0, error: null, found: ["X · Phantom"], problems: [], notes: [{ name: "Y", reason: "is a token Z already counts" }] };
  eq(JSON.stringify(loadPriceChecks(store(JSON.stringify({ checked: {}, news }))).news), JSON.stringify(news), "the automatic refresh's news is kept as written");
  eq(loadPriceChecks(store(JSON.stringify({ checked: {}, news: { ...news, notes: [{ name: 1 }] } }))).news, undefined, "news in another shape is dropped");
  eq(loadPriceChecks(store(JSON.stringify({ checked: {}, news: { ...news, updated: -1 } }))).news, undefined, "a count below 0 is dropped");
  const before: PriceChecks = { lastTry: "2026-12-22", checked: { gone: "2026-12-01T10:00:00.000Z", a: "2026-12-01T10:00:00.000Z" } };
  const nowIso = "2026-12-22T10:00:00.000Z";
  const after = afterRun(before, { checked: ["a", "b"], failed: [{ id: "c", reason: "x" }] }, new Set(["a", "b", "c"]), nowIso, true);
  eq(JSON.stringify(after), `{"lastTry":"2026-12-22","checked":{"a":"${nowIso}","b":"${nowIso}"},"lastRun":"${nowIso}","failed":{"c":{"at":"${nowIso}","reason":"x"}}}`, "read holdings checked now, a holding that is gone dropped, the full run kept, c's reason kept");
  eq(afterRun(before, { checked: [], failed: [{ id: "a", reason: "x" }] }, new Set(["a"]), nowIso, true).lastRun, undefined, "a full run that read nothing doesn't count as a refresh");
  // Review r4, LOW 2: wallets that answered in full with nothing tracked to read count, so a
  // wallet of dust doesn't bring the automatic refresh back every day.
  eq(afterRun(before, { checked: [], failed: [], walletsRead: true }, new Set(["a"]), nowIso, true).lastRun, nowIso, "the wallets read in full, nothing tracked there: a refresh");
  eq(afterRun(before, { checked: [], failed: [], walletsRead: true }, new Set(["a"]), nowIso, false).lastRun, before.lastRun, "but not from a refresh of one holding");
  const partial = afterRun(before, { checked: ["a"], failed: [] }, new Set(["a"]), nowIso, false);
  eq(`${partial.lastRun}|${partial.checked.a}`, `undefined|${nowIso}`, "one holding read after its records changed: checked, but not this device's last refresh (review r1, finding 1)");
  // Review r2, finding 2: the reason a holding wasn't read is kept in the record, so it is still
  // on its card after a reload, until a refresh reads it.
  const earlier = "2026-12-20T10:00:00.000Z";
  const withFail: PriceChecks = { checked: {}, failed: { a: { at: earlier, reason: "no quote returned" }, gone: { at: earlier, reason: "x" } } };
  const f1 = afterRun(withFail, { checked: [], failed: [{ id: "b", reason: "y".repeat(400) }] }, new Set(["a", "b"]), nowIso, false);
  eq(`${f1.failed?.a?.reason}|${f1.failed?.a?.at}|${f1.failed?.b?.reason.length}|${f1.failed?.b?.at}|${"gone" in (f1.failed ?? {})}`, `no quote returned|${earlier}|300|${nowIso}|false`, "an earlier reason kept, a new one added (cut to 300 characters), a holding that is gone dropped");
  const f2 = afterRun(f1, { checked: ["a", "b"], failed: [] }, new Set(["a", "b"]), nowIso, true);
  eq(JSON.stringify(f2.failed), undefined, "both read: no reasons left, and the record carries none");
  eq(
    JSON.stringify(loadPriceChecks(store(JSON.stringify({ checked: {}, failed: { a: { at: earlier, reason: "no quote" }, b: { at: "nope", reason: "x" }, c: { at: earlier }, d: "x" } }))).failed),
    `{"a":{"at":"${earlier}","reason":"no quote"}}`,
    "a stored reason with a bad time, no reason or another shape is dropped",
  );
}

section("[auto refresh] the record is read again from storage, and the news kept until dismissed");
{
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: Pick<Storage, "getItem" | "setItem"> }).localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
  eq(priceChecks().lastTry, undefined, "nothing tried yet");
  // Another tab of the app tries today, writing the record behind this tab's back.
  kept.set(PRICE_CHECKS_KEY, JSON.stringify({ lastTry: "2026-12-22", checked: {} }));
  eq(priceChecks().lastTry, "2026-12-22", "this tab sees the other tab's try (review r1, finding 8)");
  const news = { day: "2026-12-22", updated: 0, unchanged: 0, failed: 0, error: null, found: ["X · Phantom"], problems: [], notes: [] };
  recordRun({ checked: ["a"], failed: [] }, new Set(["a"]), "2026-12-22T10:00:00.000Z", { full: true, auto: news });
  eq(JSON.stringify(loadPriceChecks().news), JSON.stringify(news), "the automatic refresh's news is saved on this device");
  eq(loadPriceChecks().lastTry, "2026-12-22", "and the other tab's try is kept");
  dismissAutoNews();
  eq(loadPriceChecks().news, undefined, "dismissed: gone from the record");
  eq(loadPriceChecks().checked.a, "2026-12-22T10:00:00.000Z", "and the rest kept");
  // Review r2: the screens keep the same record object when nothing changed in storage, so
  // looking at the shared folder again doesn't work out every holding's figures again.
  const first = priceChecks();
  ok(priceChecks() === first, "read again with nothing changed: the same object");
  recordRun({ checked: [], failed: [{ id: "a", reason: "no quote returned" }] }, new Set(["a"]), "2026-12-22T11:00:00.000Z", { full: false });
  const second = priceChecks();
  ok(second !== first && second.failed?.a?.reason === "no quote returned", "a run recorded: a new object, with the reason");
  eq(loadPriceChecks().failed?.a?.reason, "no quote returned", "the reason is in storage, so it outlives a reload");
  delete (globalThis as { localStorage?: unknown }).localStorage;
}

section("[auto refresh] when it may start after the look at the shared folder");
{
  const cases: Array<[Parameters<typeof autoRefreshMayStart>, boolean, string]> = [
    [["up-to-date", true, "ready"], true, "full look, nothing newer, vault open"],
    [["applied", true, "syncing"], true, "full look loaded what was newer"],
    [["no-folder", false, "locked"], true, "no folder: nothing to catch up with"],
    [["up-to-date", false, "ready"], false, "the look a locked vault makes doesn't count"],
    [["applied", false, "ready"], false, "nor its loads"],
    [["up-to-date", true, "locked"], false, "locked again since: no"],
    [["review", true, "ready"], false, "a review is waiting"],
    [["unavailable", true, "ready"], false, "the folder couldn't be read"],
    [["locked-behind", true, "ready"], false, "newer files behind the password"],
    [["skipped", true, "ready"], false, "no look was made"],
  ];
  for (const [args, want, what] of cases) eq(autoRefreshMayStart(...args), want, what);
}

section("[auto refresh] what each holding's read found");
{
  const hs: Holding[] = [
    { ...holding, id: "t1", name: "Fund A" },
    { ...holding, id: "t2", name: "Fund B" },
    { id: "w1", name: "SOL · Phantom", personId: "p", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", accountId: "PH", onchain: { kind: "token", mint: "So1", symbol: "SOL" } },
    { id: "w2", name: "USDC · Phantom", personId: "p", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", accountId: "PH", onchain: { kind: "token", mint: "Us1", symbol: "USDC" } },
    { id: "w3", name: "JUP · Phantom", personId: "p", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", accountId: "PH", onchain: { kind: "token", mint: "Ju1", symbol: "JUP" } },
    // Its account no longer has a wallet (BUG-21): no wallet read reads it.
    { id: "w4", name: "BONK · Old", personId: "p", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", accountId: "OLD", onchain: { kind: "token", mint: "Bo1", symbol: "BONK" } },
  ];
  const accounts = [
    { id: "PH", name: "Phantom", type: "brokerage" as const, currency: "USD" as const, personId: "p", wallet: { chain: "solana" as const, address: "So11111111111111111111111111111111111111112" } },
    { id: "OLD", name: "Old", type: "brokerage" as const, currency: "USD" as const, personId: "p" },
  ];
  const tickers = { updated: 1, unchanged: ["t2"], skipped: [] as Array<{ id: string; name: string; reason: string }> };
  const planned = (holdingId: string) => ({ ...ev("v", { date: "2026-12-22", type: "valuation", amount: 5 }), holdingId });
  const plan = { date: "2026-12-22", create: [], valuations: [planned("w1"), planned("w3")], unchanged: [], skipped: [{ name: "USDC · Phantom", reason: "couldn't be read this time; value left as it was", id: "w2" }], notes: [] };
  // The store wrote w1 only (w3's value was dropped inside its lock).
  const out = runOutcome({ holdings: hs, accounts }, tickers, ["t1"], { wallets: { plan, problems: [] }, done: { created: [], updated: 1, written: ["w1"] } }, null);
  eq(out.checked.sort().join(), "t1,t2,w1", "a ticker written, a ticker unchanged and a wallet holding written are read; a planned value the store dropped isn't (review r1, finding 5)");
  eq(out.failed.map((f) => `${f.id}: ${f.reason}`).join(), "w2: couldn't be read this time; value left as it was", "the wallet line is matched to its holding by name");
  const down = runOutcome({ holdings: hs, accounts }, { updated: 0, unchanged: [], skipped: [{ id: "t1", name: "Fund A", reason: "mfapi.in unavailable" }] }, [], { wallets: { failed: "TypeError: Failed to fetch" }, done: { created: [], updated: 0, written: [] } }, new Set(["t1", "w1"]));
  eq(down.failed.map((f) => `${f.id}: ${f.reason}`).join(" | "), "t1: mfapi.in unavailable | w1: wallets couldn't be read (TypeError: Failed to fetch)", "offline: the ticker's reason, and every wallet holding asked about");
  // Review r4, NIT 2: a full refresh offline gives no reason to a wallet holding no wallet reads.
  const downAll = runOutcome({ holdings: hs, accounts }, { updated: 0, unchanged: [], skipped: [] }, [], { wallets: { failed: "offline" }, done: { created: [], updated: 0, written: [] } }, null);
  eq(downAll.failed.map((f) => f.id).join(), "w1,w2,w3", "offline, every holding: the three Phantom reads, not the one no wallet reads");
  // Review r4, LOW 2: whether the wallets answered in full.
  ok(out.walletsRead === true && down.walletsRead === false, "the wallets answered in full; offline they didn't");
  const partly = runOutcome({ holdings: hs, accounts }, tickers, [], { wallets: { plan, problems: ["Kamino didn't answer"] }, done: { created: [], updated: 0, written: [] } }, null);
  ok(partly.walletsRead === false, "a service that didn't answer: not in full");
  const kept = runOutcome(
    { holdings: hs, accounts },
    { updated: 0, unchanged: [], skipped: [{ id: "t1", name: "Fund A", reason: ENTERED_TODAY }, { id: "t2", name: "Fund B", reason: EDITED_TODAY }] },
    [],
    { wallets: { plan: { ...plan, valuations: [], skipped: [{ name: "SOL · Phantom", reason: ENTERED_TODAY, id: "w1" }] }, problems: [] }, done: { created: [], updated: 0, written: [] } },
    null,
  );
  eq(kept.failed.length, 0, "today's value typed or edited by hand is kept, and that isn't a failure (review r1, finding 9)");
  // Review r5, LOW 2: the refresh's own record edited by hand that no longer counts is a failure.
  const stale = runOutcome({ holdings: hs, accounts }, { updated: 0, unchanged: [], skipped: [{ id: "t1", name: "Fund A", reason: OVERTAKEN_TODAY }] }, [], { wallets: { plan: { ...plan, valuations: [], skipped: [] }, problems: [] }, done: { created: [], updated: 0, written: [] } }, null);
  eq(stale.failed.map((f) => f.id).join(), "t1", "an edited value that no longer counts is a failure, kept on the card");
  // Review r2: two wallet holdings with the same name. The line about the second one carries its
  // id, so only it gets the reason; a line about one not added yet (no id) is about no holding.
  const twins: Holding[] = [{ ...hs[2]!, id: "x1", name: "SOL · Phantom" }, { ...hs[2]!, id: "x2", name: "SOL · Phantom" }];
  const lines = [
    { name: "SOL · Phantom", reason: "is a second holding for the same wallet position as SOL · Phantom: stop tracking one of them", id: "x2" },
    { name: "Fund A", reason: "not added: no price for 3 FOO" },
  ];
  const dup = runOutcome({ holdings: [...hs, ...twins], accounts }, { updated: 0, unchanged: [], skipped: [] }, [], { wallets: { plan: { ...plan, valuations: [], skipped: lines }, problems: [] }, done: { created: [], updated: 0, written: ["x1"] } }, null);
  eq(dup.failed.map((f) => f.id).join(), "x2", "the reason goes to the holding the line names by id, not to its twin or a holding of the same name");
}

section("[figures] how old a value is (B11): 7 days for a live price, 90 for a typed value");
{
  const today = "2026-12-22";
  const buy = ev("b", { date: "2026-06-01", type: "buy", units: 10, price: 100, createdAt: at("2026-06-01") });
  const priced = (date: string) => ev(`auto-h-${date}`, { date, type: "valuation", amount: 1200, price: 120, note: AUTO_VALUATION_NOTE, createdAt: at(date) });
  const typed = (date: string) => ev(`t${date}`, { date, type: "valuation", amount: 1200, createdAt: at(date) });
  const live = { ticker: "X", priceSource: "mfapi" };
  const byHand = { ticker: undefined, priceSource: undefined };
  const refreshable = true;
  const handOnly = false;
  const show = (a: ReturnType<typeof valueAge>) => (a === null ? "none" : `${a.date} ${a.source} ${a.days}d${a.old ? " old" : ""}${a.checked ? ` checked ${a.checked}` : ""}`);
  eq(show(valueAge(refreshable, [buy, priced("2026-12-15")], today)), "2026-12-15 live 7d", "a live price 7 days old: not old yet");
  eq(show(valueAge(refreshable, [buy, priced("2026-12-14")], today)), "2026-12-14 live 8d old", "8 days: old");
  // 23 Sep to 22 Dec: 7 + 31 + 30 + 22 = 90 days.
  eq(show(valueAge(handOnly, [buy, typed("2026-09-23")], today)), "2026-09-23 typed 90d", "a typed value 90 days old: not old yet");
  eq(show(valueAge(handOnly, [buy, typed("2026-09-22")], today)), "2026-09-22 typed 91d old", "91 days: old");
  eq(show(valueAge(refreshable, [buy, typed("2026-12-01")], today)), "2026-12-01 typed 21d old", "a value typed on a holding a refresh can value: the live limit (7 days)");
  // Review r2: a ticker holding a refresh can't value (its units aren't recorded) is valued by
  // hand, so the hand limit (90 days) applies and the hint doesn't send you to Refresh prices.
  const amountOnly = ev("o2", { date: "2026-01-01", type: "opening", amount: 900, createdAt: at("2026-01-01") });
  eq(show(valueAge(handOnly, [amountOnly, typed("2026-12-01")], today)), "2026-12-01 typed 21d", "a holding a refresh can't value: the hand limit, 21 days isn't old");
  ok(!refreshCanValue(live, [amountOnly], []) && refreshCanValue(live, [buy], []) && !refreshCanValue(live, [buy, ev("s9", { date: "2026-07-01", type: "sell", units: 10, price: 1 })], []), "a refresh can value units recorded and above 0, not none, nor all sold");
  ok(!refreshCanValue(live, [buy, ev("b9", { date: "2026-07-01", type: "buy", amount: 50 })], []), "nor part with no units");
  ok(!refreshCanValue(byHand, [buy], []) && !refreshCanValue({ ticker: "X", priceSource: undefined }, [buy], []), "nor a holding without a ticker and a price source");
  // Review r3, finding 1: a wallet holding is valued only while an account reads its wallet,
  // and a wallet of its kind (a Solana token from a Solana wallet).
  const sol = { onchain: { kind: "token" as const, mint: "m", symbol: "S" }, accountId: "W" };
  const solReader = { id: "W", name: "Phantom", type: "brokerage" as const, currency: "USD" as const, wallet: { chain: "solana" as const, address: "A" } };
  ok(refreshCanValue(sol, [], [solReader]), "a Solana token its account's Solana wallet reads: yes");
  ok(!refreshCanValue(sol, [], []), "no account reads it (BUG-21): no, so it never keeps the refresh due");
  ok(!refreshCanValue(sol, [], [{ ...solReader, id: "other" }]), "another account's wallet: no");
  ok(!refreshCanValue(sol, [], [{ ...solReader, wallet: { chain: "evm" as const, address: "0x1" } }]), "its account switched to an EVM wallet: no");
  ok(!refreshCanValue({ ...sol, archived: true }, [], [solReader]), "no longer tracked: no");
  // A refresh's reason stands until a value is saved or edited after it.
  const fail = { at: "2026-12-10T10:00:00.000Z", reason: "no quote returned" };
  eq(stillFailing(fail, [buy, priced("2026-12-01")]), "no quote returned", "the value shown was saved before the failure: the reason stands");
  eq(stillFailing(fail, [buy, priced("2026-12-11")]), undefined, "a value saved after it (another device's refresh, or typed): no reason");
  eq(stillFailing(fail, [buy, { ...priced("2026-12-01"), editedAt: "2026-12-12T08:00:00.000Z" }]), undefined, "the value edited after it: no reason");
  eq(stillFailing(fail, [buy]), "no quote returned", "no value at all: the reason stands");
  eq(stillFailing(undefined, [buy]), undefined, "no failure: nothing");
  eq(show(valueAge(refreshable, [ev("auto-h-2026-12-12", { date: "2026-12-12", type: "valuation", amount: 5, note: `${WALLET_VALUATION_NOTE} · 1 S` })], today)), "2026-12-12 wallet 10d old", "a wallet value 10 days old: the live limit, old");
  eq(show(valueAge(handOnly, [ev("fd-accrual:h", { date: "2026-09-01", type: "valuation", amount: 5 }), ev("o", { date: "2020-01-01", type: "opening", amount: 4 })], today)), "2026-09-01 computed 112d", "a worked-out value is never old, even 112 days on");
  eq(show(valueAge(refreshable, [buy, priced("2026-11-01")], today, "2026-12-20T12:00:00.000Z")), "2026-11-01 live 2d checked 2026-12-20", "found unchanged on 20 Dec on this device: 2 days, not old");
  eq(show(valueAge(refreshable, [buy, priced("2026-11-01")], today, "2026-10-01T12:00:00.000Z")), "2026-11-01 live 51d old", "a check before the value's date is ignored");
  eq(show(valueAge(refreshable, [buy, priced("2026-11-01")], today, "2027-12-20T12:00:00.000Z")), "2026-11-01 live 51d old", "and so is one from while this device's date was ahead (BUG-136)");
  // Review r1, finding 5: found unchanged on 20 Dec, then the value edited by hand on 21 Dec. The
  // check was about the value before the edit, so it no longer counts.
  const edited = { ...priced("2026-11-12"), amount: 1300, price: undefined, note: undefined, editedAt: "2026-12-21T09:00:00.000Z" };
  eq(show(valueAge(refreshable, [buy, edited], today, "2026-12-20T12:00:00.000Z")), "2026-11-12 typed 40d old", "edited after this device's check: the check doesn't count");
  eq(show(valueAge(refreshable, [buy, priced("2026-11-12")], today, "2026-11-12T09:00:00.000Z")), "2026-11-12 live 40d old", "a check from before the value was saved doesn't count");
  const noon = new Date(2026, 11, 20, 12).toISOString(); // midday on 20 Dec, wherever the tests run
  eq(show(valueAge(refreshable, [buy, { ...priced("2026-12-20"), createdAt: new Date(2026, 11, 20, 9).toISOString() }], today, noon)), "2026-12-20 live 2d", "checked later on the value's own day: nothing to add");
  eq(show(valueAge(refreshable, [ev("auto-h-2026-12-20", { date: "2026-12-20", type: "valuation", amount: 5, note: `${WALLET_VALUATION_NOTE} · 1 S` })], today)), "2026-12-20 wallet 2d", "a wallet value");
  eq(show(valueAge(handOnly, [ev("fd-accrual:h", { date: today, type: "valuation", amount: 5 }), ev("o", { date: "2020-01-01", type: "opening", amount: 4 })], today)), "2026-12-22 computed 0d", "a deposit's worked-out value");
  eq(show(valueAge(refreshable, [buy, priced("2026-12-01"), ev("s", { date: "2026-12-10", type: "sell", units: 2, price: 120 })], today)), "none", "no value shown (needs value): no date");
}

section("[figures] units, prices, the gain split, held since");
{
  // Buy 100 at 10 with a fee of 5 (1 Dec), buy 50 at 16 (3 Dec), sell 30 at 20 (5 Dec), dividend
  // 40 (6 Dec), live price 18 on 8 Dec.
  const trades = [
    ev("b1", { date: "2026-12-01", type: "buy", units: 100, price: 10, fee: 5, createdAt: at("2026-12-01") }),
    ev("b2", { date: "2026-12-03", type: "buy", units: 50, price: 16, createdAt: at("2026-12-03") }),
    ev("s1", { date: "2026-12-05", type: "sell", units: 30, price: 20, createdAt: at("2026-12-05") }),
    ev("d1", { date: "2026-12-06", type: "dividend", amount: 40, createdAt: at("2026-12-06") }),
  ];
  const f = holdingFigures([...trades, ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 2000, price: 18, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-08") })]);
  // Units 100 + 50 - 30 = 120. Value 120 x 18 = 2,160. Paid 1,005 + 800 = 1,805. Got 600 + 40.
  // Gain 2,160 + 640 - 1,805 = 995, of which 40 paid out and 955 from the price.
  // Average buy price (1,005 + 800) / 150 = 12.0333.
  eq(`${f.units}|${f.pricePerUnit}|${f.gain}|${f.paidOut}|${f.fromPrice}|${f.heldSince}`, "120|18|995|40|955|2026-12-01", "units 120, price 18, gain 995 = 955 from the price + 40 paid out, held since 1 Dec");
  eq(f.averageBuyPrice?.toFixed(4), "12.0333", "average buy price 1,805 / 150 = 12.0333");
  // Typed 2,400 after every trade: the price per unit is 2,400 / 120 = 20.
  eq(holdingFigures([...trades, ev("t", { date: "2026-12-08", type: "valuation", amount: 2400, createdAt: at("2026-12-08") })]).pricePerUnit, 20, "a typed value: 2,400 / 120 units = 20 a unit");
  const valueOnly = holdingFigures([ev("o", { date: "2020-01-01", type: "opening", amount: 5000 }), ev("v", { date: "2026-12-01", type: "valuation", amount: 6000 })]);
  eq(`${valueOnly.units}|${valueOnly.pricePerUnit}|${valueOnly.averageBuyPrice}|${valueOnly.gain}|${valueOnly.fromPrice}`, "null|null|null|1000|1000", "no units: no unit figures; gain 6,000 - 5,000 = 1,000");
  const noCost = holdingFigures([ev("o", { date: "2026-01-01", type: "opening", units: 10 }), ev("t", { date: "2026-12-01", type: "valuation", amount: 900 })]);
  eq(`${noCost.units}|${noCost.pricePerUnit}|${noCost.averageBuyPrice}|${noCost.gain}|${noCost.fromPrice}`, "10|90|null|null|null", "a quantity with no cost: price 90 a unit, no average, gain not known");
  // A price of 14 saved while a buy of 500 has no units: the value is the 1,500 saved. With part
  // of it having no units, units, price per unit and average can't be worked out.
  const partUnits = holdingFigures([
    ev("b", { date: "2026-01-01", type: "buy", units: 10, price: 100 }),
    ev("b2", { date: "2026-02-01", type: "buy", amount: 500 }),
    ev("auto-h-2026-12-01", { date: "2026-12-01", type: "valuation", amount: 1500, price: 14, note: AUTO_VALUATION_NOTE }),
  ]);
  eq(`${partUnits.partNoUnits}|${partUnits.units}|${partUnits.pricePerUnit}|${partUnits.averageBuyPrice}`, "true|null|null|null", "units not complete: units, price per unit and average not known (review r2, finding 1)");
  // The review's case: opened as 5,000 with no units (really 50), then 10 bought at 100, value
  // typed as 6,600. Counting the 10 units seen would show 10 units at 660 and an average of 100;
  // the truth is 60 at 110. None of the three is shown. The gain needs no units: 6,600 - 6,000 = 600.
  const opened = holdingFigures([
    ev("o", { date: "2025-01-01", type: "opening", amount: 5000 }),
    ev("b", { date: "2026-01-01", type: "buy", units: 10, price: 100 }),
    ev("v", { date: "2026-12-01", type: "valuation", amount: 6600 }),
  ]);
  eq(`${opened.partNoUnits}|${opened.units}|${opened.pricePerUnit}|${opened.averageBuyPrice}|${opened.gain}`, "true|null|null|null|600", "an opening by amount only: no unit figures, gain 600");
  // A sale entered by amount only: units held aren't known, but the buys say what was paid a
  // unit (1,000 / 10 = 100), and sales don't change that.
  const soldByAmount = holdingFigures([
    ev("b", { date: "2026-01-01", type: "buy", units: 10, price: 100 }),
    ev("s", { date: "2026-02-01", type: "sell", amount: 300 }),
    ev("v", { date: "2026-12-01", type: "valuation", amount: 900 }),
  ]);
  eq(`${soldByAmount.partNoUnits}|${soldByAmount.units}|${soldByAmount.pricePerUnit}|${soldByAmount.averageBuyPrice}`, "true|null|null|100", "a sale by amount only: no units or price per unit, the average 100 stands");
  // Sold 15 of 10 (a mistake in the records) with a value of 100 after: -5 units, no price per unit.
  const oversold = holdingFigures([ev("b", { date: "2026-01-01", type: "buy", units: 10, price: 10 }), ev("s", { date: "2026-02-01", type: "sell", units: 15, price: 12 }), ev("v", { date: "2026-03-01", type: "valuation", amount: 100 })]);
  eq(`${oversold.units}|${oversold.pricePerUnit}`, "-5|null", "fewer than no units: no price per unit");
  eq(holdingFigures([ev("b", { date: "2026-01-01", type: "buy", units: 10, price: 0 }), ev("v", { date: "2026-03-01", type: "valuation", amount: 50 })]).averageBuyPrice, null, "bought at 0: no average");
  // 10 units set with no cost, then 10 bought at 100: the average is 100, not 1,000 / 20 = 50.
  const partCost = holdingFigures([ev("o", { date: "2026-01-01", type: "opening", units: 10 }), ev("b", { date: "2026-02-01", type: "buy", units: 10, price: 100 })]);
  eq(partCost.averageBuyPrice, 100, "units with no cost leave the average alone: 100");
  // Held since: the first buy OR opening, here an opening a year before the first buy.
  eq(holdingFigures([ev("b", { date: "2026-03-01", type: "buy", units: 5, price: 10 }), ev("o", { date: "2025-03-01", type: "opening", units: 5, amount: 40 })]).heldSince, "2025-03-01", "held since the opening, a year before the first buy");
}

section("[figures] a price per unit below 1 keeps four significant figures (review r1, finding 6)");
{
  eq(formatSmallMoney(0.00001234, "USD"), "$0.00001234", "a token at 0.00001234");
  eq(formatSmallMoney(1.234e-7, "USD"), "$0.0000001234", "at 0.0000001234");
  eq(formatSmallMoney(0.123456, "USD"), "$0.1235", "0.123456 to four figures");
  eq(formatSmallMoney(0.5, "USD"), "$0.50", "0.5 with at least two figures");
  eq(formatSmallMoney(0.99995, "USD"), "$1.00", "0.99995 rounds to 1, shown as money from 1 up");
  eq(formatSmallMoney(16, "USD"), "$16.00", "from 1 up, as money always is");
  eq(formatSmallMoney(0, "USD"), "$0.00", "0 as money always is");
}

section("[values] a value overtaken by a trade recorded after it says so (review r4, finding 1)");
{
  // 100 units bought on 1 Dec; 1,500 typed for 22 Dec at 09:00; at 10:00 a buy of 10 dated
  // 15 Dec is saved. The 1,500 was typed for 100 units, so it no longer counts.
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 100, price: 10, createdAt: at("2026-12-01") });
  const typed = ev("t", { date: "2026-12-22", type: "valuation", amount: 1500, createdAt: at("2026-12-22", 9) });
  const late = ev("b2", { date: "2026-12-15", type: "buy", units: 10, price: 14, createdAt: at("2026-12-22", 10) });
  const o = overtakenBy([buy, typed, late]);
  eq(`${o?.value.id}|${o?.trade.id}`, "t|b2", "the value and the buy that overtook it");
  eq(overtakenText([buy, typed, late]), `The value of ${formatDate("2026-12-22")} no longer counts: a buy was recorded after it. Add a new value`, "the line on the card and in the detail");
  eq(overtakenText([buy, typed]), undefined, "the value counts: no line");
  eq(overtakenText([buy, ev("t2", { date: "2026-12-10", type: "valuation", amount: 1500, createdAt: at("2026-12-10") }), ev("s", { date: "2026-12-12", type: "sell", units: 10, price: 15, createdAt: at("2026-12-12") })]), undefined, "a sale dated after the value: the history shows why, no line");
  eq(overtakenText([buy, typed, { ...late, type: "sell" }]), `The value of ${formatDate("2026-12-22")} no longer counts: a sale was recorded after it. Add a new value`, "a sale names a sale");
  // The refresh on 22 Dec: the typed value no longer counts, so nothing it would hide counts, and
  // it writes today's value (review r5, finding 1).
  eq(JSON.stringify(refreshTarget([buy, typed, late], H, "2026-12-22")), JSON.stringify({ id: "auto-h-2026-12-22", date: "2026-12-22" }), "the refresh: it no longer counts, so today's value is written");
  eq(JSON.stringify(refreshTarget([buy, typed], H, "2026-12-22")), JSON.stringify({ reason: ENTERED_TODAY }), "still counting: kept, as before");
  // A value from an earlier day that no longer counts isn't today's: the refresh writes today's.
  const older = ev("t0", { date: "2026-12-18", type: "valuation", amount: 1500, createdAt: at("2026-12-18") });
  ok(overtakenBy([buy, older, late]) !== undefined, "(the buy dated 15 Dec, recorded on 22 Dec, overtakes the value of 18 Dec)");
  eq(JSON.stringify(refreshTarget([buy, older, late], H, "2026-12-22")), JSON.stringify({ id: "auto-h-2026-12-22", date: "2026-12-22" }), "an earlier day's value overtaken: the refresh writes today's value");
  // Two trades recorded after the value: the line names the latest one recorded.
  const sale = ev("s2", { date: "2026-12-14", type: "sell", units: 5, price: 14, createdAt: at("2026-12-22", 11) });
  eq(overtakenBy([buy, typed, late, sale])?.trade.id, "s2", "a sale recorded at 11:00 after a buy at 10:00: the sale is named");
  // Review r4, LOW 3: a deposit's worked-out value is rebuilt from its deposits on every read, so
  // a top-up recorded after it (late in the evening west of UTC) doesn't overtake it.
  const accrual = ev("fd-accrual:h", { date: "2026-12-22", type: "valuation", amount: 10500, createdAt: "2026-12-22T23:59:59.999Z" });
  const topUp = ev("d2", { date: "2026-12-01", type: "buy", units: 1, price: 500, createdAt: "2026-12-23T04:00:00.000Z" });
  eq(currentHoldingValue([ev("d1", { date: "2026-01-01", type: "buy", units: 1, price: 10000, createdAt: at("2026-01-01") }), topUp, accrual]), 10500, "a deposit's worked-out value counts after a top-up recorded later: 10,500");
}

section("[values] BUG-131: a payment received leaves the value counting");
{
  const D = "2026-12-22";
  const flat = ev("o", { date: "2026-12-01", type: "opening", amount: 50000, createdAt: at("2026-12-01") });
  const typed = ev("v", { date: "2026-12-10", type: "valuation", amount: 60000, createdAt: at("2026-12-10", 9) });
  const rent = (date: string, over: Partial<HoldingEvent> = {}) => ev(`r-${date}`, { date, type: "dividend", amount: 250, createdAt: at(date, 12), ...over });
  const value = (...after: HoldingEvent[]) => currentHoldingValue([flat, typed, ...after]);
  eq(value(rent("2026-12-12")), 60000, "a flat typed at 60,000 and a rent two days later: 60,000");
  eq(value(rent("2026-12-10")), 60000, "a rent recorded later the same day");
  eq(value(rent("2026-12-10", { createdAt: undefined })), 60000, "one of that day without a time, as an old import wrote it");
  eq(value(rent("2027-03-01")), 60000, "one dated after today");
  eq(value(...["2027-01-05", "2027-02-05", "2027-03-05"].map((d) => rent(d))), 60000, "a rent every month");
  eq(currentHoldingValue([flat, { ...typed, amount: 0 }, rent("2026-12-12")]), 0, "a value typed as 0 stays 0");
  eq(currentHoldingValue([flat, rent("2026-12-12")]), null, "none typed: still none");
  // 60,000 now + 250 paid out - 50,000 paid = 10,250.
  const pnl = holdingFigures([flat, typed, rent("2026-12-12")]);
  eq(`${pnl.gain}|${pnl.fromPrice}|${pnl.paidOut}`, "10250|10000|250", "and the gain has both: 10,000 from the price, 250 paid out");
  eq(overtakenText([flat, typed, rent("2026-12-10")]), undefined, "the card asks for no new value");
  // Money that goes in or out of the holding still makes it old, before or after a rent.
  for (const [what, over] of [
    ["a buy", { type: "buy", units: undefined, amount: 100 }],
    ["a sale of part", { type: "sell", amount: 100 }],
    ["an opening", { type: "opening", amount: 100 }],
    ["an adjustment", { type: "adjustment", amount: 100 }],
  ] as [string, Partial<HoldingEvent>][]) {
    eq(value(rent("2026-12-12", { id: "x", ...over })), null, `${what} two days later: needs a value`);
    eq(value(rent("2026-12-14"), rent("2026-12-10", { id: "x", ...over })), null, `${what} later the same day, and a rent after it: needs a value`);
  }

  // A value typed today, and a payment today: a refresh leaves the value alone.
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 100, price: 10, createdAt: at("2026-12-01") });
  const today = ev("t", { date: D, type: "valuation", amount: 1500, createdAt: at(D, 9) });
  eq(JSON.stringify(refreshTarget([buy, today, rent(D)], H, D)), JSON.stringify({ reason: ENTERED_TODAY }), "typed today, then a dividend: a refresh doesn't replace it");
  const run = buildValuations([holding], new Map([[H, [buy, today, rent(D)]]]), new Map([[H, 16]]), D);
  eq(`${run.valuations.length}|${run.skipped.map((s) => s.reason).join()}`, `0|${ENTERED_TODAY}`, "nothing is written over it");
  const edited = ev("auto-h-2026-12-22", { date: D, type: "valuation", amount: 1500, createdAt: at(D, 9), editedAt: at(D, 9) });
  eq(JSON.stringify(refreshTarget([buy, edited, rent(D)], H, D)), JSON.stringify({ reason: EDITED_TODAY }), "the refresh's own value corrected by hand, then a dividend: kept, and not called out of date");
  // A price from a refresh goes on too, until the next one: 100 x 15.
  const mark = ev("auto-h-2026-12-08", { date: "2026-12-08", type: "valuation", amount: 1500, price: 15, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-08") });
  eq(currentHoldingValue([buy, mark, rent("2026-12-12")]), 1500, "a live price of 8 Dec and a dividend on 12 Dec: 1,500");
  eq(JSON.stringify(refreshTarget([buy, mark, rent("2026-12-12")], H, D)), JSON.stringify({ id: "auto-h-2026-12-22", date: D }), "and today's refresh writes a new one");
}

section("[values] a record added later the same day as today's typed value (review r5, finding 1)");
{
  // 100 units; 1,500 typed for 22 Dec at 09:00; at 10:00 a buy of 10 dated 22 Dec (the form's
  // default date). The 1,500 no longer counts. The refresh at 16 writes 110 x 16 = 1,760.
  const buy = ev("b", { date: "2026-12-01", type: "buy", units: 100, price: 10, createdAt: at("2026-12-01") });
  const typed = ev("t", { date: "2026-12-22", type: "valuation", amount: 1500, createdAt: at("2026-12-22", 9) });
  const today = ev("b2", { date: "2026-12-22", type: "buy", units: 10, price: 15, createdAt: at("2026-12-22", 10) });
  eq(currentHoldingValue([buy, typed, today]), null, "(the 1,500 no longer counts)");
  eq(overtakenText([buy, typed, today]), `The value of ${formatDate("2026-12-22")} no longer counts: a buy was recorded after it. Add a new value`, "the card and the detail say why");
  eq(JSON.stringify(refreshTarget([buy, typed, today], H, "2026-12-22")), JSON.stringify({ id: "auto-h-2026-12-22", date: "2026-12-22" }), "the refresh writes today's value");
  const run = buildValuations([holding], new Map([[H, [buy, typed, today]]]), new Map([[H, 16]]), "2026-12-22");
  eq(run.valuations.map((v) => `${v.id}:${v.amount}`).join(), "auto-h-2026-12-22:1760", "110 x 16 = 1,760 written");
  const written = { ...run.valuations[0]!, createdAt: at("2026-12-22", 11) };
  eq(currentHoldingValue([buy, typed, today, written]), 1760, "and it shows 1,760");
  eq(overtakenText([buy, typed, today, written]), undefined, "with no line");
  // An adjustment recorded after it the same day: named as one, and the refresh writes.
  const adj = ev("d", { date: "2026-12-22", type: "adjustment", amount: 30, createdAt: at("2026-12-22", 10) });
  eq(overtakenText([buy, typed, adj]), `The value of ${formatDate("2026-12-22")} no longer counts: an adjustment was recorded after it. Add a new value`, "an adjustment names an adjustment");
  eq(JSON.stringify(refreshTarget([buy, typed, adj], H, "2026-12-22")), JSON.stringify({ id: "auto-h-2026-12-22", date: "2026-12-22" }), "and the refresh writes today's value");
  // A buy dated 23 Dec: the reason names its date, no longer hidden by "kept".
  const tomorrow = ev("b3", { date: "2026-12-23", type: "buy", units: 10, price: 15, createdAt: at("2026-12-22", 10) });
  eq(JSON.stringify(refreshTarget([buy, typed, tomorrow], H, "2026-12-22")), JSON.stringify({ reason: `a buy is dated ${formatDate("2026-12-23")}, after today, so no value can show before then and today's wasn't saved` }), "a buy dated tomorrow: its date named");
  eq(overtakenText([buy, typed, tomorrow]), undefined, "a record dated after the value: the history shows why, no line");
  // Same day, order not known (a record with no time): no line, as it can't say "after".
  eq(overtakenText([buy, typed, { ...today, createdAt: undefined }]), undefined, "same day, order unknown: no line");
  // Two records added after it: the latest recorded is named, whichever rule it falls under.
  const adj11 = { ...adj, createdAt: at("2026-12-22", 11) };
  eq(overtakenBy([buy, typed, today, adj11])?.trade.id, "d", "same day: a buy at 10:00, an adjustment at 11:00: the adjustment");
  const weekAgo = (hour: number) => ev("b4", { date: "2026-12-15", type: "buy", units: 5, price: 14, createdAt: at("2026-12-22", hour) });
  eq(overtakenBy([buy, typed, today, weekAgo(11)])?.trade.id, "b4", "a buy dated today at 10:00, one dated 15 Dec at 11:00: the 15 Dec one");
  eq(overtakenBy([buy, typed, adj11, weekAgo(10)])?.trade.id, "d", "one dated 15 Dec at 10:00, an adjustment today at 11:00: the adjustment");
  // Sold out by a sale recorded after it: no line (review r5, LOW 2).
  eq(overtakenBy([buy, typed, ev("s", { date: "2026-12-15", type: "sell", units: 100, price: 15, createdAt: at("2026-12-22", 10) })]), undefined, "sold out: nothing held, no line");
  // The refresh's own record edited by hand: never written over. Kept while it counts, a failure
  // once it doesn't.
  const edited = ev("auto-h-2026-12-22", { date: "2026-12-22", type: "valuation", amount: 1500, createdAt: at("2026-12-22", 9), editedAt: at("2026-12-22", 9) });
  eq(JSON.stringify(refreshTarget([buy, edited], H, "2026-12-22")), JSON.stringify({ reason: EDITED_TODAY }), "edited and counting: kept");
  eq(JSON.stringify(refreshTarget([buy, edited, today], H, "2026-12-22")), JSON.stringify({ reason: OVERTAKEN_TODAY }), "edited and no longer counting: a failure, not written over");
  // Sold out, with a value typed today: kept, as before (no value shows for it either way).
  const out = ev("s9", { date: "2026-12-10", type: "sell", units: 100, price: 15, createdAt: at("2026-12-10") });
  eq(JSON.stringify(refreshTarget([buy, out, typed], H, "2026-12-22")), JSON.stringify({ reason: ENTERED_TODAY }), "sold out: kept");
  // The card and the detail leave out the refresh's "no longer counts" when the line says it.
  eq(shownFailure(OVERTAKEN_TODAY, "the line"), undefined, "said by the line: left out");
  eq(shownFailure(OVERTAKEN_TODAY, undefined), OVERTAKEN_TODAY, "no line: the reason shows");
  eq(shownFailure("no quote returned", "the line"), "no quote returned", "another reason: it shows");
  // The refresh's own record edited into a buy: not "today's value" any more, so the old reason.
  const intoBuy = ev("auto-h-2026-12-22", { date: "2026-12-22", type: "buy", units: 10, price: 15, createdAt: at("2026-12-22", 8), editedAt: at("2026-12-22", 9) });
  const dec18 = ev("t18", { date: "2026-12-18", type: "valuation", amount: 1400, createdAt: at("2026-12-18") });
  eq(JSON.stringify(refreshTarget([buy, dec18, intoBuy], H, "2026-12-22")), JSON.stringify({ reason: EDITED_TODAY }), "edited into a buy: not written over, with the reason it always had");
  // Review r6, LOW 1: the refresh's own record edited by hand, and a buy dated 23 Dec: the buy's
  // date is the reason, as a new value today wouldn't show either.
  eq(JSON.stringify(refreshTarget([buy, edited, tomorrow], H, "2026-12-22")), JSON.stringify({ reason: `a buy is dated ${formatDate("2026-12-23")}, after today, so no value can show before then and today's wasn't saved` }), "edited, and a buy dated tomorrow: its date named");
  // Review r6, LOW 3: 1,500 typed for 22 Dec and 1,600 typed for 23 Dec, both counting: the later
  // one hides today's, so its date is named, not "kept".
  const typed23ok = ev("t4", { date: "2026-12-23", type: "valuation", amount: 1600, createdAt: at("2026-12-22", 9) });
  eq(currentHoldingValue([buy, typed, typed23ok]), 1600, "(the 23 Dec value shows)");
  eq(JSON.stringify(refreshTarget([buy, typed, typed23ok], H, "2026-12-22")), JSON.stringify({ reason: `a value entered by hand is dated ${formatDate("2026-12-23")}, after today, so today's wasn't saved. Correct its date if it's wrong` }), "both counting: the later one's date named");
  // A second refresh the same day, after one wrote beside a stale typed value: it writes again,
  // 110 x 17 = 1,870.
  const first = { ...run.valuations[0]!, createdAt: at("2026-12-22", 11) };
  const again = buildValuations([holding], new Map([[H, [buy, typed, today, first]]]), new Map([[H, 17]]), "2026-12-22");
  eq(again.valuations.map((v) => `${v.id}:${v.amount}`).join(), "auto-h-2026-12-22:1870", "a second refresh at 17: 1,870 written over the first");
  // An adjustment recorded after it is named as one.
  eq(overtakenText([buy, typed, ev("a", { date: "2026-12-22", type: "adjustment", amount: -20, createdAt: at("2026-12-22", 10) })]), `The value of ${formatDate("2026-12-22")} no longer counts: an adjustment was recorded after it. Add a new value`, "an adjustment names an adjustment");
  // Review r6, NIT 1: a deposit's worked-out value with a deposit saved later that day (the evening
  // west of UTC): it comes back by itself, so no "add a new value".
  const fdAccrual = ev("fd-accrual:h", { date: "2026-12-22", type: "valuation", amount: 10500, createdAt: "2026-12-22T23:59:59.999Z" });
  const lateDeposit = ev("d3", { date: "2026-12-22", type: "buy", units: 1, price: 500, createdAt: "2026-12-23T02:00:00.000Z" });
  eq(overtakenText([ev("d1", { date: "2026-01-01", type: "buy", units: 1, price: 10000, createdAt: at("2026-01-01") }), lateDeposit, fdAccrual]), undefined, "a deposit's worked-out value: no line");
  eq(OVERTAKEN_TODAY, "today's value, edited by hand, no longer counts as something was recorded after it: add a new value", "its words");
  // Review r5, NIT: a refresh value dated 23 Dec (a clock running ahead) next to 1,500 typed for
  // 22 Dec: the 23 Dec value is the one shown, so the refresh writes over it.
  const ahead = ev("auto-h-2026-12-23", { date: "2026-12-23", type: "valuation", amount: 1400, price: 14, note: AUTO_VALUATION_NOTE, createdAt: at("2026-12-22", 8) });
  eq(JSON.stringify(refreshTarget([buy, typed, ahead], H, "2026-12-22")), JSON.stringify({ id: "auto-h-2026-12-23", date: "2026-12-23" }), "the later refresh value shown: written over");
  // The refresh's own record for 22 Dec edited by hand, and a refresh value dated 23 Dec (a clock
  // running ahead): the 23 Dec one is shown and written over; the edited record isn't touched.
  eq(JSON.stringify(refreshTarget([buy, edited, ahead], H, "2026-12-22")), JSON.stringify({ id: "auto-h-2026-12-23", date: "2026-12-23" }), "edited, and a later refresh value: that one is written over");
  // A value typed for 23 Dec overtaken, next to one typed for 22 Dec: its date is named.
  const typed23 = ev("t3", { date: "2026-12-23", type: "valuation", amount: 1600, createdAt: at("2026-12-22", 9) });
  eq(JSON.stringify(refreshTarget([buy, typed, typed23, today], H, "2026-12-22")), JSON.stringify({ reason: `a value entered by hand is dated ${formatDate("2026-12-23")}, after today, so today's wasn't saved. Correct its date if it's wrong` }), "a typed value dated tomorrow: its date named, not \"today's value\"");
}

section("[values] a value the app wrote is a person's once they saved it, whichever way it is saved");
{
  const [DAY, NEXT] = ["2026-12-09", "2026-12-10"];
  type Store = Awaited<ReturnType<typeof createPortfolioStore>>;
  const ways: Record<string, (s: Store, e: HoldingEvent) => Promise<unknown>> = {
    alone: (s, e) => s.saveHoldingEvent(e),
    "with others": (s, e) => s.saveTogether({ holdingEvents: [e] }),
    "with a link": (s, e) => s.saveHoldingEventWithLink(e, { accountId: "A", from: "2026-01-01" }),
  };
  const id = `auto-h-${DAY}`;
  const live = ev(id, { date: DAY, type: "valuation", amount: 77, price: 7.7, note: AUTO_VALUATION_NOTE, createdAt: at(DAY) });
  const start = async (...events: HoldingEvent[]): Promise<Store> => {
    const db = createMemoryStorage(SCHEMA);
    await (await createPortfolioStore(db)).saveTogether({ accounts: [{ id: "A", name: "Broker", type: "brokerage", currency: "INR", personId: "shared" }], holdings: [holding], holdingEvents: [ev("b", { date: "2026-01-05", type: "buy", units: 10, price: 5 })] });
    await db.batch(events.map((value) => ({ collection: "holdingEvents", op: "put", value }))); // as a refresh wrote them
    return createPortfolioStore(db);
  };
  const values = (s: Store): HoldingEvent[] => s.getState().holdingEvents.filter((e) => e.type === "valuation");
  const refreshed = async (s: Store, day: string, price: number): Promise<string> => {
    await s.addValuations([ev(`auto-h-${day}`, { date: day, type: "valuation", amount: 10 * price, price, note: AUTO_VALUATION_NOTE })], day);
    return values(s).map((e) => `${e.date} ${e.amount}`).sort().join(", ");
  };
  for (const [how, saved] of Object.entries(ways)) {
    const s = await start(live);
    const now = Date.now();
    await saved(s, { ...values(s)[0]!, amount: 60 });
    const e = values(s)[0]!;
    eq(`${e.id}|${e.amount}|${e.note}|${e.price}|${e.createdAt}|${Date.parse(e.editedAt ?? "") >= now}`, `${id}|60|undefined|undefined|${at(DAY)}|true`, `${how}: 60 over the live 77 has no mark, no price a unit, and the time of the edit`);
    // Read as the live price it was, it would be 10 units x 7.70.
    eq(currentHoldingValue(s.getState().holdingEvents), 60, `${how}: the holding is worth 60`);
    eq([await refreshed(s, DAY, 7.8), await refreshed(s, NEXT, 8.1)].join(" | "), `${DAY} 60 | ${DAY} 60, ${NEXT} 81`, `${how}: a refresh later that day leaves the 60, and the next day's writes 10 x 8.10 for its own day`);
  }
  // Moved to another day: today is free again, and the 60 stays on the day it was given.
  const moved = await start(live);
  await moved.saveHoldingEvent({ ...live, amount: 60, date: "2026-05-15" });
  eq(await refreshed(moved, DAY, 7.8), "2026-05-15 60", "with another date it isn't pulled back to today");
  // Saved without a change, it is confirmed: the next refresh of that day leaves it.
  const same = await start(live);
  await same.saveHoldingEvent(values(same)[0]!);
  eq(`${await refreshed(same, DAY, 7.8)}|${values(same)[0]!.note}`, `${DAY} 77|undefined`, "saved as it is, 77 stays for the day");
  // A wallet's value, and an answer about a wallet. What they were read from stays, as it is still about that.
  const [wallet, answer] = [`${WALLET_VALUATION_NOTE} · 10 SOL at $100`, "auto: wallet · you kept this value: the wallet isn't read any more"];
  for (const [key, note] of [[id, wallet], [`keep-unread-h-${DAY}`, answer]] as const) {
    const s = await start(ev(key, { date: DAY, type: "valuation", amount: 1000, note, readFrom: "tag", keptWith: ["other"], createdAt: at(DAY) }));
    await s.saveHoldingEvent({ ...values(s)[0]!, amount: 900 });
    const e = values(s)[0]!;
    eq(`${e.id}|${e.amount}|${e.note}|${e.readFrom}|${e.keptWith}|${e.editedAt !== undefined}`, `${key}|900|undefined|tag|other|true`, `${note}: corrected to 900`);
    eq(JSON.stringify(refreshTarget(s.getState().holdingEvents, H, DAY)), JSON.stringify({ reason: key === id ? EDITED_TODAY : ENTERED_TODAY }), "and no refresh of that day writes over it");
  }
  // Into a buy: the price typed for it stays.
  const buys = await start(live);
  await buys.saveHoldingEvent({ ...live, type: "buy", amount: undefined, units: 2, price: 7 });
  const b = buys.getState().holdingEvents.find((e) => e.id === id)!;
  eq(`${b.type}|${b.units}|${b.price}|${b.note}`, "buy|2|7|undefined", "made into a buy of 2 at 7");
  // Any other note is a person's or a file's.
  const noted = await start(ev("v", { date: DAY, type: "valuation", amount: 70, note: "From the statement", createdAt: at(DAY) }));
  await noted.saveHoldingEvent({ ...values(noted)[0]!, amount: 71 });
  eq(`${values(noted)[0]!.amount}|${values(noted)[0]!.note}`, "71|From the statement", "another note stays");
  // The other device deleted the live value before the 60 was typed here: a merge suggests to keep the 60, and
  // that device is asked before it loads it. As the app's own value it was suggested to delete.
  const typed = await start(live);
  await typed.saveHoldingEvent({ ...live, amount: 60 });
  const deleted = [{ collection: "holdingEvents", id, at: at(DAY, 11) }];
  const sixty = values(typed)[0]!;
  const kept = [...findDeletions({ holdingEvents: [sixty] }, { holdingEvents: [] }, { there: deleted }).values()];
  eq(`${kept.map((d) => `${d.suggestion} ${d.reason}`)}|${madeAgain("holdingEvents", sixty, Date.parse(deleted[0]!.at))}`, "keep edited-after|false", "a merge doesn't take it for a value nobody touched");
}

section("[import] the preview reads the imported records as recorded last (review r4, LOW 1)");
{
  // An opening of 1,000 with no units and 1,500 typed on 1 Dec; then a broker's buys of 60 and 40.
  // They replace the opening and give the holding units, so the 1,500 no longer counts.
  const h: Holding = { ...holding, id: "H", name: "Acme Fund", accountId: "A", ticker: "ACME", priceSource: undefined };
  const existing = [
    { id: "o1", holdingId: "H", date: "2025-06-01", type: "opening" as const, amount: 1000, createdAt: "2025-06-01T10:00:00.000Z" },
    { id: "v1", holdingId: "H", date: "2026-12-01", type: "valuation" as const, amount: 1500, createdAt: "2026-12-01T10:00:00.000Z" },
  ];
  const plan = planImport(
    [
      { date: "2025-05-01", action: "buy", symbol: "ACME", units: 60, price: 10 },
      { date: "2025-09-01", action: "buy", symbol: "ACME", units: 40, price: 10 },
    ],
    { targetAccountId: "A", targetPersonId: "shared", defaultAssetClass: "equity", defaultCurrency: "INR", holdings: [h], events: existing, asOf: "2026-12-22" },
  );
  const p = plan.holdings[0]!;
  eq(`${p.before.value}|${p.after.value}`, "1500|null", "before 1,500; after the import no value, as once it is applied");
  ok(p.warnings.some((w) => w.startsWith("The value already entered won't count once these are added")), "and the preview says so");
  ok(p.newEvents.every((e) => e.createdAt === undefined), "the records to add are unchanged (the store stamps them)");
  eq(p.warnings.find((w) => w.startsWith("The value already entered")), "The value already entered won't count once these are added, as they are recorded after it: add a new value after importing.", "its words");
  // Review r5, LOW 2: rows that sell it out, or a buy dated after the value: no value afterwards,
  // for a reason the history shows, so no warning.
  const units = [
    { id: "b1", holdingId: "H", date: "2025-06-01", type: "buy" as const, units: 100, price: 10, createdAt: "2025-06-01T10:00:00.000Z" },
    { id: "v1", holdingId: "H", date: "2026-12-01", type: "valuation" as const, amount: 1500, createdAt: "2026-12-01T10:00:00.000Z" },
  ];
  const plan2 = (rows: Parameters<typeof planImport>[0]) =>
    planImport(rows, { targetAccountId: "A", targetPersonId: "shared", defaultAssetClass: "equity", defaultCurrency: "INR", holdings: [h], events: units, asOf: "2026-12-22" }).holdings[0]!;
  const soldOut = plan2([{ date: "2026-11-01", action: "sell", symbol: "ACME", units: 100, price: 14 }]);
  eq(`${soldOut.before.value}|${soldOut.after.value}`, "1500|null", "(sold out: no value)");
  ok(!soldOut.warnings.some((w) => w.startsWith("The value already entered")), "sold out: no warning");
  const later = plan2([{ date: "2026-12-10", action: "buy", symbol: "ACME", units: 10, price: 15 }]);
  eq(`${later.before.value}|${later.after.value}`, "1500|null", "(a buy dated after the value: no value)");
  ok(!later.warnings.some((w) => w.startsWith("The value already entered")), "a buy dated after the value: no warning");
}

section("[auto refresh] holdings a refresh can't read don't keep it due (review r3, finding 1)");
{
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: Pick<Storage, "getItem" | "setItem"> }).localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
  const asked: string[] = [];
  const providers = (): PriceProviderRegistry =>
    new Map([["mfapi", { id: "mfapi", label: "mfapi", quote: async (qs) => qs.map((q) => (asked.push(q.ticker), { ticker: q.ticker, price: 11, currency: "INR" })) }]]);
  const today = todayIso();
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "shared" });
  await store.saveAccount({ id: "WA", name: "Old wallet", type: "brokerage", currency: "USD", personId: "shared" });
  const fund = { personId: "shared", assetClass: "debt" as const, currency: "INR" as const, incomeMode: "accumulating" as const, priceSource: "mfapi" };
  // Paid into the broker at maturity 5 days ago, by the app (nothing recorded).
  await store.saveHolding({ id: "P", name: "Target fund", ...fund, ticker: "P1", accountId: "BRK", cashAccountId: "BRK", cashLinkFrom: "2025-01-01", maturityDate: daysAgo(5).slice(0, 10), autoPayout: { amount: 1100 } });
  await store.saveHoldingEvent({ id: "p1", holdingId: "P", date: "2025-03-01", type: "buy", units: 100, price: 10, cashElsewhere: true });
  // Bought 10 and sold all 10.
  await store.saveHolding({ id: "S", name: "Sold fund", ...fund, ticker: "S1" });
  await store.saveHoldingEvent({ id: "s1", holdingId: "S", date: "2025-01-01", type: "buy", units: 10, price: 10 });
  await store.saveHoldingEvent({ id: "s2", holdingId: "S", date: "2025-06-01", type: "sell", units: 10, price: 12 });
  // A Solana token whose account no longer has a wallet (BUG-21), last read in January.
  await store.saveHolding({ id: "W", name: "SOL", personId: "shared", assetClass: "crypto", currency: "USD", incomeMode: "accumulating", accountId: "WA", onchain: { kind: "token", mint: "m", symbol: "SOL" } });
  await store.addValuations([{ id: "auto-W-2026-01-01", holdingId: "W", date: "2026-01-01", type: "valuation", amount: 50, note: `${WALLET_VALUATION_NOTE} · 1 SOL`, createdAt: "2026-01-01T10:00:00.000Z" }]);
  const s0 = store.getState();
  ok(!isHeld(s0.holdings.find((h) => h.id === "P")!, eventsByHoldingOn(s0, today).get("P") ?? []), "the target fund reads as paid out today");
  await autoRefresh(store, providers);
  eq(`${asked.length}|${loadPriceChecks().lastTry}`, "0|undefined", "paid out, sold out and an unread wallet only: not due, so nothing asked and no try recorded");
  // A fund still held, last priced 40 days ago: due (30 days). Only it is asked for.
  await store.saveHolding({ id: "L", name: "Live fund", ...fund, ticker: "L1" });
  await store.saveHoldingEvent({ id: "l1", holdingId: "L", date: "2025-01-01", type: "buy", units: 10, price: 100 });
  const old = daysAgo(40);
  await store.addValuations([{ id: `auto-L-${old.slice(0, 10)}`, holdingId: "L", date: old.slice(0, 10), type: "valuation", amount: 1200, price: 120, note: AUTO_VALUATION_NOTE, createdAt: old }]);
  await autoRefresh(store, providers);
  const rec = loadPriceChecks();
  eq(asked.join(), "L1", "due: only the fund still held is asked for, not the sold or paid-out ones");
  eq(`${rec.lastTry}|${Object.keys(rec.checked).join()}|${rec.failed === undefined}|${rec.lastRun !== undefined}`, `${today}|L|true|true`, "tried today, the fund read, no reason kept for the others, a full refresh recorded");
  eq(`${rec.news?.updated}|${rec.news?.unchanged}|${rec.news?.failed}`, "1|0|0", "the line: 1 updated, none unchanged, none not refreshed");
  // 10 units x 11 = 110.
  eq(currentHoldingValue(eventsByHoldingOn(store.getState(), today).get("L") ?? []), 110, "the fund's value: 10 x 11 = 110");
  // Refresh prices (every holding) asks for the held fund alone too.
  asked.length = 0;
  const run = await readPrices(store, providers());
  eq(`${asked.join()}|${run?.outcome.failed.length}`, "L1|0", "Refresh prices: the held fund asked for, nothing failed");
  delete (globalThis as { localStorage?: unknown }).localStorage;
}

section("[auto refresh] a Google Sheet price counts only on a device with a price sheet (review r4, NIT 3)");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding({ ...holding, id: "GF", name: "VOO", currency: "USD", ticker: "VOO", priceSource: "googlefinance" });
  await store.saveHoldingEvent({ id: "g1", holdingId: "GF", date: "2025-01-01", type: "buy", units: 1, price: 400 });
  await store.saveHolding({ ...holding, id: "MF", ticker: "M1" });
  await store.saveHoldingEvent({ id: "m1", holdingId: "MF", date: "2025-01-01", type: "buy", units: 10, price: 10 });
  const today = todayIso();
  eq(autoRefreshLive(store.getState(), today).join(), "MF", "no price sheet here: the automatic refresh can't read it, so it doesn't count");
  await store.saveSettings({ priceSheetId: "sheet-1" });
  eq(autoRefreshLive(store.getState(), today).join(), "GF,MF", "with this device's sheet: it counts");
}

section("[auto refresh] a try is kept when storage can't save it (review r3, NIT 2)");
{
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: Pick<Storage, "getItem" | "setItem"> }).localStorage = {
    getItem: (k) => kept.get(k) ?? null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  markTried("2026-12-22");
  eq(`${kept.size}|${priceChecks().lastTry}`, "0|2026-12-22", "nothing saved, and this tab still knows it tried today");
  delete (globalThis as { localStorage?: unknown }).localStorage;
}

section("[auto refresh] the automatic refresh makes no price sheet in Drive (review r3, NIT 6)");
{
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetched++;
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  const auth = { getToken: async () => "token", invalidate: () => {} };
  let made: string | undefined;
  const sheets = { getSheetId: () => made, setSheetId: async (id: string) => void (made = id) };
  let error: unknown;
  await new SheetsOracle(auth, sheets, { create: false }).quote(["VOO"]).catch((e) => (error = e));
  ok(error instanceof NoPriceSheetError && fetched === 0, "no sheet on this device: it stops before asking Google for anything");
  const gf = googleFinanceProvider(new SheetsOracle(auth, sheets, { create: false }));
  const h: Holding = { ...holding, id: "G", ticker: "VOO", priceSource: "googlefinance" };
  const res = await fetchPrices([h], new Map([["G", [ev("b", { date: "2026-01-01", type: "buy", units: 1, price: 1 })]]]), new Map([["googlefinance", gf]]), {}, "2026-12-22");
  eq(res.skipped.map((x) => x.reason).join(), "Google Finance (Sheet): this device has no price sheet yet, tap Refresh prices to make one", "and the holding says why, and what to do");
  await new SheetsOracle(auth, sheets).quote(["VOO"]).catch(() => {});
  ok(fetched === 1, "Refresh prices may make it (it asks Google to)");
  // The sheet this device had was deleted: writing to it answers 404. The automatic refresh
  // stops there; it doesn't make a new one.
  const methods: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  error = undefined;
  await new SheetsOracle(auth, { getSheetId: () => "gone", setSheetId: async () => {} }, { create: false }).quote(["VOO"]).catch((e) => (error = e));
  ok(error instanceof NoPriceSheetError && methods.join() === "PUT", "its sheet deleted: one write that answers 404, then it stops, with no new sheet made");
  eq((error as Error).message, "this device's price sheet was deleted, tap Refresh prices to make a new one", "and the reason says it was deleted (review r4, NIT 5)");
  globalThis.fetch = realFetch;
}

done();
