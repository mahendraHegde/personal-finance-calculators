// Entering a sale (BUG-23): in units or as an amount, everything or a part, never more units than
// there were, and putting right a holding that is below 0 units. Every figure is worked out by hand.

import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { cashMovements, withPayoutOrAccrual } from "../src/features/portfolio/domain/cash-link";
import { currentHoldingValue, dataQuality, holdingPnl, holdingXirr, isClosed, netUnits, portfolioReturn, withFdAccrual } from "../src/features/portfolio/domain/holdings";
import { holdingFigures, lostSaleText } from "../src/features/portfolio/domain/holding-figures";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import { amountOfSale, asksWhatIsLeft, belowZero, checkUnits, entriesSaved, newRestId, plainUnits, restsOf, restsText, saleOfRest, saleWays, unitsText, unitsToSell } from "../src/features/portfolio/domain/sale";
import { Collections, SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, Holding, HoldingEvent } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { SyncController } from "../src/features/portfolio/state/sync-controller";
import { formatDate } from "../src/lib/util/format";
import { done, eq, near, ok, section } from "./_harness";

let n = 0;
const ev = (type: HoldingEvent["type"], date: string, x: Partial<HoldingEvent>): HoldingEvent => ({ id: `e${++n}`, holdingId: "h", type, date, createdAt: `${date}T10:00:00.000Z`, ...x });
const holding = (x: Partial<Holding> = {}): Holding => ({ id: "h", name: "Lake Flat", personId: "shared", assetClass: "realestate", currency: "INR", incomeMode: "accumulating", ...x });
const WALLET: Holding["onchain"] = { kind: "aave", chain: "base" };
const FD = { ratePct: 7, compounding: "quarterly", maturityDate: "2027-06-01" } as const;
const inr = { base: "INR", rates: { INR: 1 } };

const cost = ev("opening", "2025-01-10", { amount: 100000 });
const bought = ev("buy", "2025-01-10", { units: 10, price: 100 });

section("[23] a holding with no quantity is sold as an amount, one with units in units");
{
  eq(saleWays(holding(), [cost]).join(), "amount", "a flat entered with its cost: an amount only");
  eq(saleWays(holding(), [cost, ev("valuation", "2026-01-01", { amount: 150000 })]).join(), "amount", "a value changes nothing");
  eq(saleWays(holding(), [bought]).join(), "units", "bought in units: units only");
  eq(saleWays(holding(), [ev("opening", "2025-01-10", { units: 3 })]).join(), "units", "a quantity set without a cost too");
  eq(saleWays(holding(), [bought, cost]).join(), "units,amount", "part of it without a quantity: either");
  eq(saleWays(holding({ fd: FD }), [cost, ev("buy", "2026-02-01", { units: 1, price: 5000 })]).join(), "amount", "a deposit, topped up through the units box: an amount");
  eq(saleWays(holding({ onchain: WALLET }), []).join(), "units,amount", "a wallet's: either, as its units come from the wallet");
  eq(saleWays(holding(), [bought], ev("sell", "2026-01-01", { amount: 500 })).join(), "amount,units", "a sale stored as an amount opens as one, so saving it changes nothing");
  eq(saleWays(holding(), [cost], ev("sell", "2026-01-01", { units: 1, price: 500 })).join(), "units,amount", "and one stored in units as units");
}

section("[23] everything: the holding closes, and its gain counts");
{
  const sold = [cost, ev("valuation", "2026-01-01", { amount: 150000 }), ev("sell", "2026-06-01", { amount: 160000, fee: 1000, closes: true })];
  ok(isClosed(sold), "sold out");
  eq(currentHoldingValue(sold), null, "worth nothing any more: the old value of 150,000 doesn't stay in net worth");
  eq(holdingPnl(sold).absoluteGain, 59000, "160,000 less the fee of 1,000 and the cost of 100,000: 59,000");
  // 159,000 / 100,000 over 507 days: 1.59 ^ (365 / 507) - 1.
  near(holdingXirr(sold, { asOf: "2026-12-24" })!, Math.pow(1.59, 365 / 507) - 1, 1e-6, "its yearly return");
  const r = portfolioReturn([holding()], new Map([["h", sold]]), "INR", () => inr, "2026-12-24");
  eq(`${r.included}|${r.absoluteGain}|${r.value}`, "1|59000|0", "in the returns: the gain, and no value");
  eq(holdingPnl([cost, ev("sell", "2026-06-01", { amount: 0, closes: true })]).absoluteGain, -100000, "everything lost: a sale of 0 closes it at -100,000");
  // What the same sale was before: 1 unit out of a holding that has none.
  const before = [cost, ev("sell", "2026-06-01", { units: 1, price: 160000 })];
  eq(`${netUnits(before)}|${isClosed(before)}|${holdingPnl(before).absoluteGain}`, "-1|false|null", "as 1 unit it was at -1 units, open, with no gain");
}

section("[23] a part: the rest is worth what the owner says, or needs a value");
{
  const old = ev("valuation", "2026-01-01", { amount: 150000 });
  const part = ev("sell", "2026-06-01", { amount: 60000 });
  const open = [cost, old, part];
  ok(!isClosed(open), "still held");
  eq(`${currentHoldingValue(open)}|${dataQuality(open)}`, "null|needs-valuation", "with no new value it says needs value: the old one was for all of it");
  const valued = [...open, ev("valuation", "2026-06-01", { amount: 55000, createdAt: part.createdAt })];
  eq(currentHoldingValue(valued), 55000, "with the rest valued in the same save: 55,000");
  eq(holdingPnl(valued).absoluteGain, 15000, "55,000 left + 60,000 got - 100,000 put in = 15,000");
}

section("[23] who is asked: not a wallet's holding, a settled deposit, or one already sold");
{
  ok(asksWhatIsLeft(holding(), [cost]), "a flat is");
  ok(asksWhatIsLeft(holding({ fd: FD }), [cost]), "a deposit still held is");
  ok(!asksWhatIsLeft(holding({ fd: FD, archived: true }), [cost]), "a settled deposit isn't: settling asked");
  ok(!asksWhatIsLeft(holding({ onchain: WALLET }), [cost]), "a wallet's isn't: a refresh says what is left");
  ok(!asksWhatIsLeft(holding(), [cost, ev("sell", "2026-06-01", { amount: 1, closes: true })]), "one that another sale closed isn't");
  ok(asksWhatIsLeft(holding(), [cost, ev("sell", "2026-06-01", { amount: 1, closes: true }), ev("buy", "2026-07-01", { units: 1, price: 5 })]), "unless money went in again");
}

section("[23] more units than were held on that day are refused, with how many there were");
{
  const two = [bought, ev("buy", "2026-03-01", { units: 5, price: 110 })];
  eq(checkUnits(two, "2026-02-01", 10).is, "ok", "10 of the 10 there were on 1 February");
  const over = checkUnits(two, "2026-02-01", 12);
  eq(`${over.is}|${over.held}`, "refused|10", "12: refused, though 15 are held today");
  eq(unitsText(over, "Feb 1, 2026", false), "10 were held on Feb 1, 2026.", "and it says 10");
  eq(checkUnits(two, "2026-03-01", 15).is, "ok", "units bought the same day can be sold");
  eq(checkUnits(two, "2024-12-31", 1).held, 0, "before the first buy there were none");
  eq(unitsText(checkUnits(two, "2024-12-31", 1), "Dec 31, 2024", false), "None were held on Dec 31, 2024.", "said as none");
  // A sale put in before one that is there already: 10 held, 7 sold in May, so in April only 3.
  const later = [bought, ev("sell", "2026-05-01", { units: 7, price: 120 })];
  const early = checkUnits(later, "2026-04-01", 4);
  eq(`${early.is}|${early.held}|${early.free}`, "refused|10|3", "10 held in April, but 7 are sold in May: 3 can go");
  eq(unitsText(early, "Apr 1, 2026", false), "10 were held on Apr 1, 2026, and 7 of them are sold later, so at most 3 can be sold that day.", "and why");
  // Sold in May, bought back in June: the April sale still can't take what May needs.
  eq(unitsToSell([...later, ev("buy", "2026-06-01", { units: 20, price: 1 })], "2026-04-01").free, 3, "a buy after that doesn't free any");
}

section("[23] fractions of units");
{
  const f = [ev("buy", "2025-01-01", { units: 0.1, price: 1 }), ev("buy", "2025-01-02", { units: 0.2, price: 1 })];
  eq(checkUnits(f, "2025-02-01", 0.3).is, "ok", "0.1 + 0.2 is 0.3 to the person selling it");
  eq(plainUnits(unitsToSell(f, "2025-02-01").free), "0.3", "and is offered as 0.3");
  eq(checkUnits([ev("buy", "2025-01-01", { units: 0.3, price: 1 }), ev("sell", "2025-01-02", { units: 0.1, price: 1 })], "2025-02-01", 0.2).is, "ok", "0.3 less 0.1 leaves 0.2 to sell, though a computer makes it 0.19999999999999998");
  eq(checkUnits(f, "2025-02-01", 0.30000001).is, "refused", "a hundred-millionth more is more");
  // Sell all of them: what the button fills in must leave none, also for a long count.
  for (const units of [1234567.891234567, 0.123456789012345, 98765.4321000001]) {
    const b = [ev("buy", "2025-01-01", { units, price: 2 })];
    ok(isClosed([...b, ev("sell", "2025-02-01", { units: Number(plainUnits(unitsToSell(b, "2025-02-01").free)), price: 3 })]), `all ${units} sold leaves none`);
  }
}

section("[23] a stored sale of too many can still be saved, but not made worse");
{
  const stored = ev("sell", "2026-05-01", { units: 15, price: 120 });
  eq(checkUnits([bought], "2026-05-01", 15, stored).is, "short", "15 of 10, as an import left it: a new fee can be saved");
  eq(checkUnits([bought], "2026-05-01", 12, stored).is, "short", "12 is better, and still said");
  eq(checkUnits([bought], "2026-05-01", 10, stored).is, "ok", "10 puts it right");
  eq(checkUnits([bought], "2026-05-01", 16, stored).is, "refused", "16 is worse");
  eq(checkUnits([bought], "2024-05-01", 15, stored).is, "refused", "so is a day on which there were none");
  eq(checkUnits([bought], "2026-05-01", 11, ev("sell", "2026-05-01", { units: 10, price: 120 })).is, "refused", "a stored sale that was right gets no such leave");
}

section("[23] below 0 already: which sale, and what puts it right");
{
  const unitSale = ev("sell", "2026-05-01", { units: 1, price: 90000.1 });
  const flat = belowZero(holding(), [cost, unitSale])!;
  eq(`${flat.kind}|${flat.short}|${flat.sale.id}`, `no-units|1|${unitSale.id}`, "a flat sold as 1 unit");
  eq(amountOfSale(unitSale), "90000.1", "as an amount: the same money");
  eq(amountOfSale(ev("sell", "2026-05-01", { units: 3, price: 0.1 })), "0.3", "without the tail of a multiplication");
  const right = [cost, { ...unitSale, units: undefined, price: undefined, amount: Number(amountOfSale(unitSale)), closes: true }];
  ok(isClosed(right) && belowZero(holding(), right) === null, "put right as everything: closed, nothing more to say");
  near(holdingPnl(right).absoluteGain!, -9999.9, 1e-9, "a loss of 9,999.90");
  eq(holdingFigures(right).units, null, "and no units");
  const over = belowZero(holding(), [bought, ev("sell", "2026-05-01", { units: 15, price: 120 })])!;
  eq(`${over.kind}|${over.short}`, "oversold|5", "15 of 10 sold: 5 too many");
  eq(belowZero(holding({ fd: FD }), [cost, ev("buy", "2026-02-01", { units: 1, price: 5000 }), ev("sell", "2026-05-01", { units: 2, price: 100 })])!.kind, "no-units", "a deposit's belongs in an amount");
  ok(belowZero(holding({ onchain: WALLET }), [unitSale]) === null, "a wallet's units are the wallet's");
  ok(belowZero(holding(), [cost, unitSale, ev("sell", "2026-06-01", { amount: 1, closes: true })]) === null, "one that another sale closed needs nothing");
  ok(belowZero(holding(), [bought]) === null && belowZero(holding(), [cost]) === null, "nothing to say otherwise");
}

section("[23] money taken out of a deposit is an amount, and doesn't close it");
{
  const fd = holding({ fd: FD, assetClass: "debt" });
  const events = [ev("opening", "2026-01-01", { amount: 100000 }), ev("buy", "2026-02-01", { units: 1, price: 5000 }), ev("sell", "2026-06-01", { amount: 20000 })];
  ok(!isClosed(events), "20,000 out of 105,000: still open. As 1 unit it met the 1 unit of the top-up and read as closed");
  eq(currentHoldingValue(withFdAccrual(fd, events, "2026-12-24")), null, "its interest isn't worked out after that: it needs a value");
  const valued = [...events, ev("valuation", "2026-06-01", { amount: 88000, createdAt: events[2].createdAt })];
  eq(currentHoldingValue(withFdAccrual(fd, valued, "2026-12-24")), 88000, "the one typed with it: 88,000");
}

section("[23] a sale marked as everything stops a payout at maturity from paying again");
{
  const bank: Account = { id: "b", name: "Rupee Bank", type: "bank", currency: "INR", personId: "shared" };
  const bond = holding({ assetClass: "debt", maturityDate: "2026-08-01", cashAccountId: "b", cashLinkFrom: "2025-01-01", autoPayout: { amount: 110000 } });
  const sold = [cost, ev("sell", "2026-05-01", { amount: 104000, closes: true })];
  eq(withPayoutOrAccrual(bond, sold, [bank], "2026-12-24").length, 2, "sold in May: no payout in August");
  eq(withPayoutOrAccrual(bond, [cost], [bank], "2026-12-24").length, 2, "(not sold, there is one)");
  eq(cashMovements([bond], sold, [bank], "2026-12-24").reduce((s, m) => s + m.amount, 0), 104000, "the account gets the 104,000 of the sale, once");
}

section("[23] saved: the sale and what is left in one write, the money in the account, and back");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "b", name: "Rupee Bank", type: "bank", currency: "INR", personId: "shared", openingBalance: 500000, openingBalanceDate: "2025-01-01" });
  await store.saveHolding(holding({ cashAccountId: "b", cashLinkFrom: "2025-01-01" }));
  await store.saveHoldingEvent({ ...cost, id: "cost" });
  const balance = (): number => {
    const s = store.getState();
    return accountBalances(s.accounts, s.transactions, undefined, undefined, cashMovements(s.holdings, s.holdingEvents, s.accounts, "2026-12-24")).get("b")!;
  };
  const events = (): HoldingEvent[] => store.getState().holdingEvents;
  eq(balance(), 500000, "500,000 in the account");
  const sale: HoldingEvent = { id: "sale", holdingId: "h", date: "2026-12-24", type: "sell", amount: 60000, fee: 500 };
  const rest = newRestId("sale");
  await store.saveTogether({ holdingEvents: [sale, { id: rest, holdingId: "h", date: "2026-12-24", type: "valuation", amount: 55000 }] });
  eq(balance(), 559500, "a part sold for 60,000 less 500: 559,500");
  eq(currentHoldingValue(events()), 55000, "the rest is worth 55,000: the sale saved with it doesn't make it old");
  // The same sale corrected: it was everything.
  await store.saveHoldingEvent({ ...events().find((e) => e.id === "sale")!, amount: 160000, closes: true });
  eq(`${balance()}|${currentHoldingValue(events())}|${holdingPnl(events()).absoluteGain}`, "659500|null|59500", "corrected to everything, for 160,000: 659,500, no value, 59,500 gained");
  await store.saveHoldingEvent({ ...events().find((e) => e.id === "sale")!, amount: 60000, closes: undefined });
  eq(`${balance()}|${currentHoldingValue(events())}`, "559500|55000", "and back to a part: as before, the value of the rest too");
  const saleNow = events().find((e) => e.id === "sale")!;
  eq(restsOf(events(), saleNow).map((e) => e.id).join(), rest, "the value of the rest is this sale's, also after the sale was corrected");
  eq(restsOf(events(), events().find((e) => e.id === "cost")!).length, 0, "(a cost has none)");
  await store.deleteHoldingEvent("sale");
  eq(balance(), 500000, "the sale deleted: 500,000 again");
  eq(`${isClosed(events())}|${events().length}`, "false|1", "and the holding is held, without a value that was only the rest's");
}

const DAY = "2026-12-24";
const at = (time: string): string => `${DAY}T${time}:00.000Z`;
const flat = async (...events: HoldingEvent[]): Promise<PortfolioStore> => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding(holding());
  for (const e of events) await store.saveHoldingEvent(e);
  return store;
};
const all = (s: PortfolioStore): HoldingEvent[] => s.getState().holdingEvents;
const kinds = (s: PortfolioStore): string => all(s).map((e) => `${e.type} ${e.amount}`).sort().join(", ");
const flatCost: HoldingEvent = { id: "cost", holdingId: "h", type: "opening", date: "2025-01-10", amount: 100000 };

section("[23] whose rest a value is: its id says so, by its fixed parts");
{
  // Ids of rows of files: the first is the start of the second, and one has a line break in its reference.
  const sales = ["s", "import:h:h:2026-05-01|sell|||60000#1", "import:h:h:2026-05-01|sell|||60000#10", "import:h:r:A\nB|2026-05-01|sell|||5#0", "rest-of-it"].map((id) => ({ ...ev("sell", "2026-05-01", { amount: 5 }), id }));
  const rests = sales.map((s) => ({ ...ev("valuation", DAY, { amount: 1 }), id: newRestId(s.id) }));
  eq(sales.map((s) => restsOf([...sales, ...rests], s).map((r) => rests.indexOf(r)).join()).join("|"), "0|1|2|3|4", "each sale has its own, and only that");
  ok(newRestId("s") !== newRestId("s"), "a new id each time, so an earlier one is never written over");
  eq([{ ...rests[0]!, type: "dividend" as const }, { ...rests[0]!, id: "rest-1:s" }, { ...rests[0]!, id: `x${rests[0]!.id}` }, ev("valuation", DAY, { amount: 1 })].map((e) => saleOfRest(e)).join(), ",,,", "no other record is one");
  eq(restsOf(rests, { ...sales[0]!, type: "buy" }).length, 0, "and only a sale has any");
}

section("[23] a rest typed later, while a stored sale is corrected, is that sale's too");
{
  // 100,000 put in, and valued at 90,000 in March. A part sold for 60,000 on 1 May, saved without a rest. Today the
  // sale is opened again and the rest is typed: 40,000. The sale keeps the time it was first saved.
  const store = await flat(flatCost, { id: "march", holdingId: "h", type: "valuation", date: "2026-03-01", amount: 90000 }, { id: "sale", holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000, createdAt: "2026-05-01T10:00:00.000Z" });
  eq(currentHoldingValue(all(store)), null, "after the sale no value is known");
  await store.saveTogether({ holdingEvents: [all(store).find((e) => e.id === "sale")!, { id: newRestId("sale"), holdingId: "h", type: "valuation", date: DAY, amount: 40000 }] });
  eq(currentHoldingValue(all(store)), 40000, "40,000 is left");
  ok(all(store).find((e) => e.id === "sale")!.createdAt !== restsOf(all(store), { id: "sale", type: "sell" })[0]!.createdAt, "(the two were first saved at different times)");
  const before = store.getState().version;
  await store.deleteHoldingEvent("sale");
  eq(`${kinds(store)}|${currentHoldingValue(all(store))}`, "opening 100000, valuation 90000|90000", "the sale deleted: the 40,000 goes too, and the 90,000 of March is the whole flat's again");
  eq(store.getState().version - before, 1, "in one write");
}
{
  // Saved, out of date by a move to a later day, saved again: two rests, and both are the sale's.
  const sale: HoldingEvent = { id: "sale", holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 };
  const [one, two] = [newRestId("sale"), newRestId("sale")];
  const store = await flat(flatCost, sale, { id: two, holdingId: "h", type: "valuation", date: DAY, amount: 45000 }, { id: one, holdingId: "h", type: "valuation", date: "2026-05-02", amount: 40000 }, { id: "typed", holdingId: "h", type: "valuation", date: "2026-05-02", amount: 7 });
  eq(restsText(restsOf(all(store), sale), "INR"), `₹40,000 for ${formatDate("2026-05-02")} and ₹45,000 for ${formatDate(DAY)}`, "both are named, the oldest first");
  await store.deleteHoldingEvent("sale");
  eq(kinds(store), "opening 100000, valuation 7", "both go with it, and a value typed by itself stays");
}
{
  const saved = { ...ev("valuation", DAY, { amount: 40000 }), createdAt: at("10:00") };
  const said = (x: Partial<HoldingEvent> & { author?: string }): string => restsText([{ ...saved, ...x }], "INR").replace(formatDate(DAY), "today");
  eq(said({ editedAt: `${DAY}T10:00:00.004Z` }), "₹40,000 for today", "saved once");
  eq(said({ editedAt: at("11:00"), amount: 45000.5 }), "₹45,000.50 for today (edited since)", "corrected an hour later: as it is now, and said");
  eq(said({ editedAt: at("11:00"), author: `app ${at("11:00")} ${at("10:00")}` }), "₹40,000 for today", "put back by an undo of an import: nobody edited it");
}

section("[23] a sale made into something else takes its rest along, in the same write");
for (const type of ["dividend", "adjustment", "valuation", "buy"] as const) {
  const sale: HoldingEvent = { id: "sale", holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 };
  const store = await flat(flatCost, { id: "march", holdingId: "h", type: "valuation", date: "2026-07-01", amount: 90000 }, sale, { id: newRestId("sale"), holdingId: "h", type: "valuation", date: DAY, amount: 40000 });
  const before = store.getState().version;
  await store.saveHoldingEvent({ ...all(store).find((e) => e.id === "sale")!, type });
  eq(`${all(store).filter((e) => saleOfRest(e)).length}|${currentHoldingValue(all(store))}|${store.getState().version - before}`, "0|90000|1", `a ${type}: the 40,000 was only of what a sale left, so the 90,000 stands`);
  ok((await store.exportWithFingerprint()).deletions.some((d) => d.collection === Collections.holdingEvents && d.id.startsWith("rest-")), "and other devices hear that it went");
}
{
  // Made into a buy that links the holding's cash, which is a save of its own.
  const store = await flat(flatCost, { id: "sale", holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 }, { id: newRestId("sale"), holdingId: "h", type: "valuation", date: DAY, amount: 40000 });
  await store.saveAccount({ id: "b", name: "Rupee Bank", type: "bank", currency: "INR", personId: "shared" });
  await store.saveHoldingEventWithLink({ id: "sale", holdingId: "h", type: "buy", date: "2026-05-01", units: 1, price: 60000 }, { accountId: "b", from: "2026-05-01" });
  eq(all(store).map((e) => e.type).join(), "opening,buy", "into a buy paid from an account: the same");
  ok((await store.exportWithFingerprint()).deletions.some((d) => d.collection === Collections.holdingEvents && d.id.startsWith("rest-")), "in storage too");
}
{
  const store = await flat(flatCost, { id: "sale", holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 }, { id: newRestId("sale"), holdingId: "h", type: "valuation", date: DAY, amount: 40000 });
  await store.saveHoldingEvent({ ...all(store).find((e) => e.id === "sale")!, amount: 50000 });
  eq(kinds(store), "opening 100000, sell 50000, valuation 40000", "a sale that stays one keeps it");
  await store.saveHoldingEvent({ ...all(store).find((e) => e.type === "valuation")!, amount: 42000 });
  await store.deleteHoldingEvent(all(store).find((e) => e.type === "valuation")!.id);
  eq(kinds(store), "opening 100000, sell 50000", "and the rest can go alone");
}

section("[23] what a save writes: one time for all of it, and the values that go with a sale");
{
  const [a, b] = ["2026-12-24T09:00:00.000Z", "2026-12-24T12:00:00.000Z"];
  const sold: HoldingEvent = { id: "s", holdingId: "h", type: "sell", date: DAY, amount: 60000, createdAt: a };
  const rest: HoldingEvent = { id: newRestId("s"), holdingId: "h", type: "valuation", date: DAY, amount: 40000, createdAt: a };
  const added = entriesSaved([flatCost], [{ ...sold, createdAt: undefined }, { ...rest, createdAt: undefined }], b);
  eq(`${added.put.map((e) => e.createdAt === b).join()}|${added.gone.length}|${added.after.map((e) => e.type).join()}`, "true,true|0|opening,sell,valuation", "both new ones at the one moment");
  const changed = entriesSaved([flatCost, sold, rest], [{ ...sold, type: "dividend" }], b);
  eq(`${changed.put[0]!.createdAt === a}|${changed.gone.map((e) => e.id === rest.id).join()}|${changed.after.map((e) => e.type).join()}`, "true|true|opening,dividend", "a sale made into something else keeps its time, and the value of its rest goes");
  eq(entriesSaved([flatCost, sold, rest], [{ ...sold, amount: 50000 }], b).after.map((e) => e.amount).join(), "100000,50000,40000", "one that stays a sale keeps it");
}

section("[23] two copies of one value: the one corrected last counts, whatever their ids");
for (const [x, y] of [["a", "b"], ["b", "a"]] as const) {
  const copy = (id: string, amount: number, editedAt: string): HoldingEvent => ({ id, holdingId: "h", type: "valuation", date: DAY, amount, createdAt: `${DAY}T10:00:00.000Z`, editedAt });
  const two = [flatCost, copy(x, 40000, `${DAY}T10:00:00.000Z`), copy(y, 45000, `${DAY}T12:00:00.000Z`)];
  eq(`${currentHoldingValue(two)}|${currentHoldingValue([...two].reverse())}`, "45000|45000", `the corrected 45,000 (its id is "${y}")`);
}

section("[23] everything sold, and money put in at the same moment (one import): correcting that doesn't open the holding again");
for (const editedAt of [undefined, `${DAY}T12:00:00.000Z`]) {
  const same = { holdingId: "h", date: DAY, createdAt: `${DAY}T10:00:00.000Z` };
  const events: HoldingEvent[] = [flatCost, { ...same, id: "a", type: "opening", amount: 5000, editedAt }, { ...same, id: "b", type: "sell", amount: 60000, closes: true }];
  eq(isClosed(events), true, editedAt ? "its note corrected later: still closed" : "closed, as the ids have the sale last");
}

section("[23] one of two equal sales goes: the rest is of the one that stays");
{
  const id = "import:h:h:2026-05-01|sell|||60000#0";
  const store = await flat(flatCost, { id: "typed", holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 }, { id: newRestId("typed"), holdingId: "h", type: "valuation", date: DAY, amount: 40000 }, { id, holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 });
  const [was] = restsOf(all(store), { id: "typed", type: "sell" });
  ok(await store.dropDouble("holdingEvents", "typed", id), "the typed one goes");
  const [now] = restsOf(all(store), { id, type: "sell" });
  eq(`${now?.amount}|${now?.date}|${now?.createdAt === was!.createdAt}|${now?.editedAt === was!.editedAt}|${all(store).length}`, `40000|${DAY}|true|true|3`, "the 40,000 is as it was, once, and the other sale's");
  eq(currentHoldingValue(all(store)), 40000, "and still what is left");
  await store.deleteHoldingEvent(id);
  eq(kinds(store), "opening 100000", "so it goes with that one");
}

section("[23] a rest whose sale isn't here any more is said");
{
  const sale = ev("sell", "2026-05-01", { amount: 60000 });
  const rest = { ...ev("valuation", "2026-06-01", { amount: 40000 }), id: newRestId(sale.id) };
  const text = `The value of ${formatDate("2026-06-01")} was typed for what was left after a sale, and that sale isn't here any more. Add a new value if it isn't what the whole holding is worth`;
  eq(lostSaleText([cost, sale, rest]), undefined, "both here: nothing to say");
  eq(lostSaleText([cost, rest]), text, "deleted by itself, as v1.1.0 does");
  eq(lostSaleText([cost, { ...sale, type: "dividend" }, rest]), text, "or made into something else there");
  eq(lostSaleText([cost, rest, ev("valuation", "2026-06-02", { amount: 90000 })]), undefined, "a newer value: nothing to say");
  eq(lostSaleText([cost, rest, ev("adjustment", "2026-06-02", { amount: 5 })]), undefined, "nor when it doesn't count");
  eq(lostSaleText([cost, rest, ev("dividend", "2026-06-02", { amount: 5 })]), text, "a dividend after it leaves it counting (BUG-131), so it is said");
  // A deposit grows on from the value typed last, and shows that.
  const deposit = holding({ assetClass: "debt", fd: { ratePct: 7, compounding: "quarterly", maturityDate: "2028-01-01" } });
  const grown = withFdAccrual(deposit, [cost, rest], DAY);
  ok(currentHoldingValue(grown)! > rest.amount! && lostSaleText(grown) === text, "a deposit that grows from such a value: said too");
  eq(lostSaleText(withFdAccrual(deposit, [cost, rest, ev("valuation", "2026-06-02", { amount: 90000 })], DAY)), undefined, "not one that grows from a newer value");
  eq(lostSaleText(withFdAccrual(deposit, [cost], DAY)), undefined, "nor from its deposits");
}

section("[23] the id goes through a backup, and the sale still finds its rest");
{
  const id = "import:h:r:REF 1/é|2026-05-01|sell|||60000#0";
  const store = await flat(flatCost, { id, holdingId: "h", type: "sell", date: "2026-05-01", amount: 60000 }, { id: newRestId(id), holdingId: "h", type: "valuation", date: DAY, amount: 40000 });
  const copy = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await copy.applyDocument((await new SyncController(copy).previewBackup(await new SyncController(store).exportBackup())).doc, { dirty: true });
  eq(JSON.stringify(all(copy)), JSON.stringify(all(store)), "restored as it was");
  await copy.deleteHoldingEvent(id);
  eq(kinds(copy), "opening 100000", "and the two go together there");
}

section("[23] below 0 units: the sale to put right is the latest one");
{
  const [may, june] = [ev("sell", "2026-05-01", { units: 4, price: 1 }), ev("sell", "2026-06-01", { units: 9, price: 1 })];
  eq(belowZero(holding(), [bought, june, may])?.sale, june, "4 sold in May and 9 in June, of 10: June's");
  eq(belowZero(holding(), [bought, may, june])?.sale, june, "in whichever order they are read");
  const [first, second] = [ev("sell", "2026-06-01", { units: 9, price: 1, createdAt: at("09:00") }), ev("sell", "2026-06-01", { units: 4, price: 1, createdAt: at("11:00") })];
  eq(belowZero(holding(), [bought, second, first])?.sale, second, "two on one day: the one typed last");
}

done();
