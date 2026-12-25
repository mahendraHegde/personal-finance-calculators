// "Set quantity held": it starts from what a holding's starting positions come to together, and makes one
// entry of them without losing units, cost, fees, notes or the rows of files they stand for. Every
// figure is worked out by hand.

import { currentHoldingValue, holdingPnl, netUnits, openingsTogether, withFdAccrual } from "../src/features/portfolio/domain/holdings";
import { quantityEffect, quantitySet, type TypedQuantity } from "../src/features/portfolio/domain/set-quantity";
import { planImport, type CanonicalRow } from "../src/features/portfolio/domain/import/holdings";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { AUTO_VALUATION_NOTE, isWalletMark, WALLET_VALUATION_NOTE } from "../src/features/portfolio/domain/marks";
import type { Holding, HoldingEvent } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { formatDate, formatMoney } from "../src/lib/util/format";
import { done, eq, ok, section } from "./_harness";

const TODAY = "2026-12-24";
const opening = (id: string, date: string, x: Partial<HoldingEvent>): HoldingEvent => ({ id, holdingId: "H", type: "opening", date, ...x });
const holding: Holding = { id: "H", name: "River Fund", personId: "shared", accountId: "A", assetClass: "equity", currency: "INR", incomeMode: "accumulating", ticker: "RIVER" };
const newStore = async (...events: HoldingEvent[]): Promise<PortfolioStore> => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveAccount({ id: "A", name: "River Broker", type: "brokerage", currency: "INR", personId: "shared" });
  await store.saveHolding(holding);
  for (const e of events) await store.saveHoldingEvent(e);
  return store;
};
const all = (s: PortfolioStore): HoldingEvent[] => s.getState().holdingEvents;
const openings = (s: PortfolioStore): HoldingEvent[] => all(s).filter((e) => e.type === "opening");
/** What the window saves when nothing in it is changed, but for `change`. */
const save = async (s: PortfolioStore, change: Partial<TypedQuantity> = {}): Promise<void> => {
  const { units, cost, date } = openingsTogether(openings(s));
  await s.setOpeningPosition("H", { units: units!, cost, date: date!, ...change }, openings(s));
};
const totals = (s: PortfolioStore): string => `${netUnits(all(s))} units, ${holdingPnl(all(s)).invested} paid`;

section("[quantity] what the window starts from");
{
  const [a, b, c] = [opening("a", "2025-03-01", { units: 10, amount: 1000, fee: 5 }), opening("b", "2025-01-01", { units: 20, price: 60 }), opening("c", "2025-02-01", { units: 0.1, amount: 0.1 })];
  const said = (list: HoldingEvent[]): string => {
    const t = openingsTogether(list);
    return [t.units, t.cost, t.costMissing, t.fee, t.date].join("|");
  };
  eq(said([a, b, c]), "30.1|2200.1|false|5|2025-01-01", "10 + 20 + 0.1 units, 1,000 + 20 x 60 + 0.10 paid, the 5 of fees apart, from the first day");
  eq(said([]), "||false|0|", "none: empty");
  eq(said([c, opening("d", "2025-02-02", { units: 0.2, amount: 0.2 })]), "0.3|0.3|false|0|2025-02-01", "0.1 + 0.2 is 0.3, not 0.30000000000000004");
  eq(said([opening("d", "2025-02-02", { units: 0.1 + 0.2, amount: 0 })]), "0.30000000000000004|0|false|0|2025-02-02", "one alone is as it is on record, a cost of 0 too");
  eq(said([a, opening("e", "2025-02-02", { amount: 700 })]), "|1700|false|5|2025-02-02", "one without a quantity: the 10 of the other aren't all there is, so it is asked");
  eq(said([a, opening("e", "2025-02-02", { units: 3 })]), "13|1000|true|5|2025-02-02", "one without a cost: said");
}

section("[quantity] three starting positions: saved as shown they stay, with another date they are one entry and nothing is lost");
{
  const store = await newStore(
    opening("a", "2025-03-01", { units: 10, amount: 1000, fee: 5, note: "Old app" }),
    opening("import:H:h:2025-01-01|opening|20|60|#0", "2025-01-01", { units: 20, price: 60, fee: 2.5, note: "Imported" }),
    opening("c", "2025-02-01", { units: 30, amount: 3000, note: "Old app", importedAs: ["import:H:x#1"] }),
    { id: "sale", holdingId: "H", type: "sell", date: "2026-01-01", units: 4, price: 100 },
  );
  // 10 + 20 + 30 - 4 = 56 units. 1,000 + 1,200 + 3,000 = 5,200, and 7.50 of fees.
  eq(totals(store), "56 units, 5207.5 paid", "before");
  const [version, before] = [store.getState().version, JSON.stringify(all(store))];
  await save(store);
  eq(`${store.getState().version - version}|${JSON.stringify(all(store)) === before}`, "0|true", "nothing changed in the window: nothing is written");
  await save(store, { date: "2024-12-31" });
  eq(totals(store), "56 units, 5207.5 paid", "another date: the same units, and the same paid");
  const [one, ...more] = openings(store);
  eq(`${more.length}|${one!.id}|${one!.date}|${one!.fee}|${one!.note}`, "0|c|2024-12-31|7.5|Imported; Old app", "one entry, under a typed one's id, from the new date, with the fees together and each note once");
  eq(one!.importedAs!.join(), "import:H:h:2025-01-01|opening|20|60|#0,import:H:x#1", "it stands for the rows of all three");
  eq(`${store.getState().version - version}|${all(store).length}`, "1|2", "in one write, and the sale is untouched");
}

section("[quantity] a file's rows aren't added again, and undoing the import leaves the entry");
{
  const row = (date: string, units: number): CanonicalRow => ({ action: "buy", date, symbol: "RIVER", units, price: 100 });
  const plan = (s: PortfolioStore, rows: CanonicalRow[]) => planImport(rows, { targetAccountId: "A", targetPersonId: "shared", defaultAssetClass: "equity", defaultCurrency: "INR", holdings: s.getState().holdings, events: all(s), asOf: TODAY, mineChoices: { H: "add" } });
  for (const typedToo of [true, false]) {
    const store = await newStore(...(typedToo ? [opening("mine", "2025-05-01", { units: 7, amount: 700 })] : []));
    const file = [row("2025-01-01", 10), row("2025-02-01", 20)];
    const { batch } = await store.applyImport(plan(store, file));
    // Older data has such rows as starting positions.
    for (const e of all(store).filter((x) => x.type === "buy")) await store.saveHoldingEvent({ ...e, type: "opening" });
    const units = typedToo ? 37 : 30;
    eq(totals(store), `${units} units, ${units * 100} paid`, typedToo ? "7 typed and 30 of a file" : "30 of a file, and none typed");
    await save(store, { date: "2024-12-31" });
    eq(`${openings(store).length}|${openings(store)[0]!.id}|${openings(store)[0]!.importedAs!.length}`, `1|${typedToo ? "mine" : "opening-H"}|2`, "one entry, that isn't the file's, and stands for both rows");
    eq(plan(store, file).holdings[0]!.newEvents.length, 0, "the file again: nothing to add");
    await store.undoImportBatch(batch!.id);
    eq(totals(store), `${units} units, ${units * 100} paid`, "the import undone: the quantity set by hand stays");
  }
}
{
  // A mark that was taken off by an undo, and the row imported again: joined, the mark counts again.
  const id = "import:H:h:2025-01-01|buy|10|100|#0";
  const store = await newStore(opening("mine", "2025-01-01", { units: 7, amount: 700 }), opening(id, "2025-01-01", { units: 10, amount: 1000 }));
  await store.saveSettings({ deletions: [{ collection: "importedAs", id, at: "2026-12-01T10:00:00.000Z", undone: true }] });
  await save(store, { cost: 1750 });
  eq(openings(store)[0]!.importedAs?.join(), id, "the row stays known, so the next import doesn't add its 10 units again");
}

section("[quantity] one starting position: its own id, and what isn't asked for stays");
{
  const store = await newStore(opening("import:H:x#0", "2025-01-01", { units: 10, amount: 1000, fee: 5, note: "Imported", importedAs: ["import:H:y#0"] }));
  await store.setOpeningPosition("H", { units: 12, cost: 0, date: "2025-01-02" }, openings(store));
  const [e] = openings(store);
  eq(`${e!.id}|${e!.units}|${e!.amount}|${e!.note}|${e!.importedAs}|${openings(store).length}`, "import:H:x#0|12|0|Imported|import:H:y#0|1", "12 units, and a cost of 0 is saved as typed");
  // 12 units worth 1,300. Were the fee of 5 to stay, it would be all that was paid, and 1,295 the gain.
  const gain = async (cost?: number): Promise<string> => {
    const s = await newStore(opening("a", "2025-01-01", { units: 10, amount: 1000, fee: 5 }), { id: "v", holdingId: "H", type: "valuation", date: "2026-07-01", amount: 1300 });
    await s.setOpeningPosition("H", { units: 12, cost, date: "2025-01-01" }, openings(s));
    const { invested, absoluteGain } = holdingPnl(all(s));
    return `${openings(s)[0]!.fee}|${invested}|${absoluteGain}`;
  };
  eq([await gain(), await gain(0), await gain(1200)].join(" "), "undefined|0|null undefined|0|null 5|1205|95", "without a cost, or with 0, the fee goes too and the gain isn't known; with one it counts");
}

section("[quantity] the value shown: what changing the starting positions does to it, and what the window says of it");
{
  const at = (day: string, hour = 10): string => `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const o = (id: string, day: string, hour: number, x: Partial<HoldingEvent>): HoldingEvent => opening(id, day, { createdAt: at(day, hour), ...x });
  const value = (day: string, hour: number, amount: number, x: Partial<HoldingEvent> = {}): HoldingEvent => ({ id: "v", holdingId: "H", type: "valuation", date: day, amount, createdAt: at(day, hour), ...x });
  const day = (d: string): string => formatDate(d);
  /** What is shown before and after such a save, and the words for it. The store writes the same. */
  const change = async (events: HoldingEvent[], typed: Partial<TypedQuantity>, h: Holding = holding, refreshable = false): Promise<string> => {
    const t = openingsTogether(events.filter((e) => e.type === "opening"));
    const all3 = { units: t.units!, cost: t.cost, date: t.date!, ...typed };
    const read = (list: HoldingEvent[]): HoldingEvent[] => withFdAccrual(h, list, TODAY);
    const set = quantitySet(events, "H", all3, at(TODAY, 20));
    if (!set) return "nothing to write";
    const then = [...events.filter((e) => e.type !== "opening"), { ...set.entry, id: set.entry.id ?? "x" }];
    const db = createMemoryStorage(SCHEMA);
    await (await createPortfolioStore(db)).saveHolding(h);
    await db.batch(events.map((value) => ({ collection: "holdingEvents", op: "put", value })));
    const store = await createPortfolioStore(db);
    await store.setOpeningPosition("H", all3);
    eq(currentHoldingValue(read(all(store))), currentHoldingValue(read(then)), "(what the window works out is what is shown once it is stored)");
    return `${currentHoldingValue(read(events))} > ${currentHoldingValue(read(then))}: ${quantityEffect(read(events), read(then), refreshable, (n) => formatMoney(n, "INR")) ?? "-"}`;
  };
  // 10 units, worth 1,100 on 1 Feb, and 90 more from 1 Mar.
  const between = [o("a", "2026-01-01", 10, { units: 10, amount: 1000 }), value("2026-02-01", 10, 1100), o("b", "2026-03-01", 10, { units: 90, amount: 9000 })];
  eq(await change(between, {}), "nothing to write", "unchanged: it goes on needing a value");
  eq(
    await change(between, { cost: 10500 }),
    `null > 1100: Now the holding shows “needs value”. Saved like this, it shows ₹1,100, the value of ${day("2026-02-01")}. Add a new value if that isn't what all of it is worth.`,
    "from 1 Jan, all 100 units would show the 1,100 of the first 10: said",
  );
  eq(await change(between, { cost: 10500, date: "2026-03-01" }), "null > null: -", "dated 1 Mar it still needs a value: nothing to say");
  // Two on one day, and a value of 1,800 typed an hour later.
  const sameDay = [o("a", "2026-03-01", 9, { units: 10, amount: 1000 }), o("b", "2026-03-01", 10, { units: 5, amount: 500 }), value("2026-03-01", 11, 1800)];
  eq(await change(sameDay, { cost: 1600 }), "1800 > 1800: -", "typed after both of them: the 1,800 stands");
  eq(await change(sameDay.slice(1), { cost: 600 }), "1800 > 1800: -", "of one entry too");
  eq(
    await change(sameDay, { units: 20 }),
    `1800 > 1800: The holding still shows ₹1,800, the value of ${day("2026-03-01")}. Add a new value if that isn't what all of it is worth.`,
    "another quantity: it stands, and the window asks",
  );
  eq(
    await change(sameDay, { date: "2026-03-02" }),
    `1800 > null: Now the holding shows ₹1,800, the value of ${day("2026-03-01")}. Saved like this, it shows “needs value” until you add a new value.`,
    "dated after the value: said",
  );
  const [first, second, typedValue] = sameDay as [HoldingEvent, HoldingEvent, HoldingEvent];
  eq(await change([first, { ...second, createdAt: at("2026-03-01", 12) }, typedValue], { cost: 1600 }), "null > null: -", "a value typed between the two is still from before the second");
  // A refresh's price: 15 units x 120 = 1,800, and 20 units x 120 = 2,400.
  const priced = [first, second, value("2026-03-01", 11, 1800, { id: "auto-H-2026-03-01", price: 120, note: AUTO_VALUATION_NOTE })];
  eq(
    await change(priced, { units: 20 }, holding, true),
    `1800 > 2400: Now the holding shows ₹1,800, at the price of ${day("2026-03-01")}. Saved like this, it shows ₹2,400, at the price of ${day("2026-03-01")}.`,
    "a live price: worked out anew, on its own day too",
  );
  // Part of it was bought as an amount, so units can't price it: the 1,800 was of 15 units.
  const part: HoldingEvent = { id: "p", holdingId: "H", type: "buy", date: "2026-02-01", amount: 300, createdAt: at("2026-02-01") };
  eq(
    await change([...priced, part], { units: 20 }, holding, true),
    `1800 > null: Now the holding shows ₹1,800, at the price of ${day("2026-03-01")}. Saved like this, it shows “needs value” until you add a new value or prices are refreshed.`,
    "a price that can't be used for the new quantity: not the old 1,800",
  );
  eq(await change([...priced, part], { cost: 1600 }, holding, true), "1800 > 1800: -", "the cost alone leaves it");
  eq(
    await change([...sameDay, part], { units: 20 }),
    `1800 > 1800: The holding still shows ₹1,800, the value of ${day("2026-03-01")}. Add a new value if that isn't what all of it is worth.`,
    "a typed value of such a holding stands",
  );
  // A wallet's value is the wallet's, whatever is typed here.
  const wallet = value("2026-03-01", 11, 1800, { note: WALLET_VALUATION_NOTE });
  ok(isWalletMark(wallet), "(a value read from a wallet)");
  eq(await change([first, second, wallet], { units: 20 }), "1800 > 1800: -", "a wallet's value: nothing to ask");
  // Sold below zero, and put right to exactly what was sold.
  const sold: HoldingEvent = { id: "s", holdingId: "H", type: "sell", date: "2026-03-05", units: 20, price: 100, createdAt: at("2026-03-05") };
  eq(await change([...sameDay, sold], { units: 20 }), `null > null: Now the holding shows “needs value”. Saved like this, it shows no value, as all of it is sold.`, "20 units, all sold: closed");
  // A deposit: 1,000 from 1 Mar at 0%, and corrected to 2,000.
  const fd: Holding = { ...holding, assetClass: "debt", fd: { ratePct: 0, compounding: "quarterly", maturityDate: "2028-01-01" } };
  eq(await change([first], { cost: 2000 }, fd), "1000 > 2000: Now the holding shows ₹1,000, worked out for today. Saved like this, it shows ₹2,000, worked out for today.", "a deposit grows from its new amount");
  eq(await change([first], { units: 20 }, fd), "1000 > 1000: -", "and its units don't change that");
  // Nothing there yet: the entry gets the time it is saved.
  eq(quantitySet([typedValue], "H", { units: 5, date: "2026-03-01" }, at(TODAY))!.entry.createdAt, at(TODAY), "the first quantity of a holding: the time of now");
  eq(quantitySet([first, { ...second, createdAt: undefined }], "H", { units: 5, date: "2026-03-01" }, at(TODAY))!.entry.createdAt, undefined, "one without a time (old data): the order stays unknown");
}

section("[quantity] refused when the starting position is another one by now");
for (const [what, change] of [
  ["one more", async (s: PortfolioStore) => s.saveHoldingEvent(opening("b", "2025-02-01", { units: 5 }))],
  ["another fee", async (s: PortfolioStore) => s.saveHoldingEvent(opening("a", "2025-01-01", { units: 10, amount: 1000, fee: 3 }))],
  ["other units", async (s: PortfolioStore) => s.saveHoldingEvent(opening("a", "2025-01-01", { units: 11, amount: 1000 }))],
  ["gone", async (s: PortfolioStore) => s.deleteHoldingEvent("a")],
] as const) {
  const store = await newStore(opening("a", "2025-01-01", { units: 10, amount: 1000 }));
  const seen = openings(store);
  await change(store);
  const before = JSON.stringify(all(store));
  const why = await store.setOpeningPosition("H", { units: 10, cost: 1000, date: "2025-01-01" }, seen).then(() => "saved", (e: Error) => e.message);
  ok(why.startsWith("The starting position was changed while this window was open."), `${what}: said`);
  eq(JSON.stringify(all(store)), before, "and nothing is written");
}
{
  // The same from another tab, which this one hasn't heard of yet.
  const db = createMemoryStorage(SCHEMA);
  const here = await createPortfolioStore(db);
  await here.saveHolding(holding);
  await here.saveHoldingEvent(opening("a", "2025-01-01", { units: 4, amount: 400 }));
  await here.saveHoldingEvent(opening("b", "2025-02-01", { amount: 90 }));
  const tab = await createPortfolioStore(db);
  await tab.deleteHoldingEvent("b");
  eq(openings(here).length, 2, "this tab still shows both");
  const why = await here.setOpeningPosition("H", { units: 5, cost: 490, date: "2025-01-01" }, openings(here)).then(() => "saved", (e: Error) => e.message);
  ok(why.startsWith("The starting position was changed while this window was open."), "one taken out in another tab: said");
  const stored = (): Promise<HoldingEvent[]> => db.collection<HoldingEvent>("holdingEvents").getAll();
  eq((await stored()).map((e) => `${e.id} ${e.units} ${e.amount}`).join(), "a 4 400", "and what the other tab saved stays");
  await tab.saveHoldingEvent({ ...openings(tab)[0]!, note: "From my aunt" });
  await here.setOpeningPosition("H", { units: 5, cost: 400, date: "2025-01-01" }, openings(tab));
  eq((await stored()).map((e) => `${e.id} ${e.units} ${e.note}`).join(), "a 5 From my aunt", "a note added in the other tab is kept");
}

done();
