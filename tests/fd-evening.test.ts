// A deposit's worked-out value in every time zone (BUG-24). A record's `date` is the owner's day, its
// `createdAt` is UTC, so west of UTC what is typed in the evening is stamped the next day, and east of
// UTC what is typed after midnight is stamped the day before. The clock and the zone are set here.

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { todayIso } from "../src/lib/util/format";
import { currentHoldingValue, dataQuality, fdValue, fdValueOn, holdingPnl, holdingXirr, isClosed, latestValuation, overtakenBy, withFdAccrual } from "../src/features/portfolio/domain/holdings";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { FdTerms, Holding, HoldingEvent } from "../src/features/portfolio/model/types";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { done, eq, near, ok, section } from "./_harness";

const terms: FdTerms = { ratePct: 7, compounding: "quarterly", maturityDate: "2027-06-01" };
const fd: Holding = { id: "fd", name: "Hill Deposit", personId: "shared", assetClass: "debt", currency: "INR", incomeMode: "accumulating", fd: terms };
const RealDate = Date;

/** Run `f` with the clock at `utc` in `zone`. */
async function at<T>(utc: string, zone: string, f: () => Promise<T> | T): Promise<T> {
  const was = process.env.TZ;
  process.env.TZ = zone;
  const now = RealDate.parse(utc);
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) {
      super(...((a.length === 0 ? [now] : a) as [number]));
    }
    static override now(): number {
      return now;
    }
  } as DateConstructor;
  try {
    return await f();
  } finally {
    globalThis.Date = RealDate;
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

// Both sides of midnight in each place, on 24 and 25 December, and the middle of the day.
const PLACES = [
  { zone: "America/New_York", times: [["2026-12-24T17:00:00Z", "2026-12-24"], ["2026-12-25T00:30:00Z", "2026-12-24"], ["2026-12-25T04:59:00Z", "2026-12-24"], ["2026-12-25T05:01:00Z", "2026-12-25"]] },
  { zone: "America/Santiago", times: [["2026-12-24T12:00:00Z", "2026-12-24"], ["2026-12-25T02:59:00Z", "2026-12-24"], ["2026-12-25T03:01:00Z", "2026-12-25"]] },
  { zone: "Pacific/Honolulu", times: [["2026-12-25T09:59:00Z", "2026-12-24"], ["2026-12-25T10:01:00Z", "2026-12-25"]] },
  { zone: "UTC", times: [["2026-12-24T23:59:59Z", "2026-12-24"], ["2026-12-25T00:00:01Z", "2026-12-25"]] },
  { zone: "Asia/Kolkata", times: [["2026-12-24T18:29:00Z", "2026-12-24"], ["2026-12-24T18:31:00Z", "2026-12-25"]] },
  { zone: "Pacific/Auckland", times: [["2026-12-24T10:59:00Z", "2026-12-24"], ["2026-12-24T11:01:00Z", "2026-12-25"]] },
] as const;

const opening: HoldingEvent = { id: "o", holdingId: "fd", date: "2026-01-01", type: "opening", amount: 100000, createdAt: "2026-01-01T10:00:00.000Z" };
// 100,000 at 7% a year, quarterly, for 357 days: 100,000 × 1.0175 ^ (4 × 357 / 365).
const grown = (days: number): number => 100000 * Math.pow(1 + 0.07 / 4, (4 * days) / 365);

section("[24] (the figures below are worked out the same way as the app's)");
near(fdValue(100000, terms, "2026-01-01", "2026-12-24"), grown(357), 1e-4, "100,000 for 357 days");

for (const { zone, times } of PLACES) {
  section(`[24] ${zone}`);
  for (const [utc, day] of times) {
    await at(utc, zone, async () => {
      eq(todayIso(), day, `${utc} is ${day} there`);
      const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
      await store.saveHolding(fd);
      await store.saveHoldingEvent(opening);
      const value = (asOf = todayIso()): number | null => currentHoldingValue(withFdAccrual(fd, store.getState().holdingEvents, asOf));
      const base = fdValue(100000, terms, "2026-01-01", day);
      near(value()!, base, 1e-12, "the deposit shows its value");
      // A top-up typed now.
      await store.saveHoldingEvent({ id: "top", holdingId: "fd", date: todayIso(), type: "buy", units: 1, price: 5000 });
      near(value() ?? -1, base + 5000, 1e-12, "with 5,000 put in just now: 5,000 more, at once");
      ok(dataQuality(withFdAccrual(fd, store.getState().holdingEvents, day)) !== "needs-valuation", "and it doesn't ask for a value");
      ok(holdingXirr(withFdAccrual(fd, store.getState().holdingEvents, day), { asOf: day }) !== null, "its return shows too");
      near(fdValueOn(fd, store.getState().holdingEvents, day) ?? -1, base + 5000, 1e-12, "settled that evening, it pays that");
      // A value typed now, from the bank's page, then another top-up a moment later.
      await store.saveHoldingEvent({ id: "typed", holdingId: "fd", date: todayIso(), type: "valuation", amount: 112000 });
      eq(value(), 112000, "a value typed the same evening is the value: 112,000");
    });
    // The top-up after the typed value, one second on.
    await at(new RealDate(RealDate.parse(utc) + 1000).toISOString(), zone, async () => {
      const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
      await store.saveHolding(fd);
      const stamp = new RealDate(RealDate.parse(utc)).toISOString();
      await store.saveTogether({ holdingEvents: [opening, { id: "typed", holdingId: "fd", date: day, type: "valuation", amount: 112000, createdAt: stamp }] });
      if (todayIso() !== day) return;
      await store.saveHoldingEvent({ id: "top", holdingId: "fd", date: todayIso(), type: "buy", units: 1, price: 5000 });
      eq(currentHoldingValue(withFdAccrual(fd, store.getState().holdingEvents, day)), 117000, "5,000 put in after that: 117,000");
      // Money taken out: no worked-out value any more, and the typed one is older than it.
      await store.saveHoldingEvent({ id: "out", holdingId: "fd", date: todayIso(), type: "sell", amount: 20000 });
      eq(currentHoldingValue(withFdAccrual(fd, store.getState().holdingEvents, day)), null, "20,000 taken out: it needs a value");
    });
  }
}

section("[24] a new deposit, made this evening");
await at("2026-12-25T00:30:00Z", "America/New_York", async () => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveTogether({ holdings: [fd], holdingEvents: [{ id: "o", holdingId: "fd", date: todayIso(), type: "opening", amount: 50000 }] });
  eq(currentHoldingValue(withFdAccrual(fd, store.getState().holdingEvents, todayIso())), 50000, "worth its 50,000 at once, not a dash until tomorrow");
});

section("[24] settled or renewed in the evening, right after a top-up");
for (const [utc, zone] of [["2026-12-25T00:30:00Z", "America/New_York"], ["2026-12-24T18:31:00Z", "Asia/Kolkata"], ["2026-12-24T11:01:00Z", "Pacific/Auckland"]] as const) {
  for (const mode of ["withdraw", "renew"] as const) {
    await at(utc, zone, async () => {
      const day = todayIso();
      const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
      await store.saveAccount({ id: "b", name: "Rupee Bank", type: "bank", currency: "INR", personId: "shared" });
      await store.saveHolding(fd);
      const earlier = new RealDate(RealDate.parse(utc) - 1000).toISOString();
      await store.saveTogether({ holdingEvents: [opening, { id: "top", holdingId: "fd", date: day, type: "buy", units: 1, price: 5000, createdAt: earlier }] });
      const pays = Math.round(fdValueOn(fd, store.getState().holdingEvents, day)! * 100) / 100;
      near(pays, fdValue(100000, terms, "2026-01-01", day) + 5000, 1e-6, `${zone}, ${mode}: it pays its value with the top-up`);
      if (mode === "withdraw") await store.settleFd("fd", { mode, date: day, accountId: "b", amount: pays, rate: 1 });
      else await store.settleFd("fd", { mode, date: day, payout: pays, deposits: [{ name: "New Deposit", amount: pays, ratePct: 6, compounding: "quarterly", startDate: day, maturityDate: "2027-12-24" }] });
      const s = store.getState();
      const of = (id: string): HoldingEvent[] => s.holdingEvents.filter((e) => e.holdingId === id);
      ok(isClosed(of("fd")) && s.holdings.find((h) => h.id === "fd")!.archived === true, "the old one is closed, not opened again by that top-up");
      near(holdingPnl(of("fd")).absoluteGain!, pays - 105000, 1e-9, "with its gain");
      const next = s.holdings.find((h) => h.id !== "fd");
      if (next) near(currentHoldingValue(withFdAccrual(next, of(next.id), day)) ?? -1, pays, 1e-9, "the new one is worth what went into it, once, that same evening");
    });
  }
}

section("[24] what still isn't shown, and which value goes first");
{
  const later: HoldingEvent = { id: "f", holdingId: "fd", date: "2026-12-26", type: "buy", units: 1, price: 5000, createdAt: "2026-12-24T10:00:00.000Z" };
  const events = withFdAccrual(fd, [opening, later], "2026-12-24");
  eq(currentHoldingValue(events), null, "a record dated after today still hides the value until that day");
  eq(overtakenBy(events), undefined, "and the app doesn't ask for a value then: it comes back by itself");
  const typed: HoldingEvent = { id: "zz", holdingId: "fd", date: "2026-12-24", type: "valuation", amount: 112000, createdAt: "2026-12-25T01:00:00.000Z" };
  ok(latestValuation(withFdAccrual(fd, [opening, typed], "2026-12-24"))!.id.startsWith("fd-accrual:"), "the worked-out value goes before a typed one of its day, which it is made from");
  ok(latestValuation([...withFdAccrual(fd, [opening], "2026-12-24"), typed])!.id.startsWith("fd-accrual:"), "in either order");
  // Any other holding: order of the day goes by the time, as before.
  const plain = (createdAt: string): HoldingEvent[] => [{ ...opening, date: "2026-12-24", createdAt }, { ...typed, createdAt: "2026-12-24T12:00:00.000Z" }];
  eq(currentHoldingValue(plain("2026-12-24T11:00:00.000Z")), 112000, "a value typed after a record of the same day shows");
  eq(currentHoldingValue(plain("2026-12-24T13:00:00.000Z")), null, "one typed before it doesn't");
}

done();
