// Tests for broker history imported into holdings that already exist: replace or add (BUG-02,
// BUG-18), cancelled trades (BUG-43), other currencies (BUG-45, BUG-85), what the review says
// (BUG-69) and the balances it moves (BUG-92). Then splits, reinvested dividends, fees and brokers'
// words (BUG-46, BUG-47, BUG-98, BUG-104), and the same rows once: another holding, device, tab or
// column choice, and rows deleted by hand (BUG-14, BUG-16, BUG-51, BUG-70, BUG-86). Expected figures are worked out by hand in the
// comments, never taken from the code's output.

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseCsvTable } from "../src/lib/util/csv";
import {
  changesSomething,
  guessAction,
  planImport,
  toCanonicalRows,
  withoutHoldings,
  type ActionMap,
  type CanonicalRow,
  type ImportContext,
  type ImportPlan,
} from "../src/features/portfolio/domain/import/holdings";
import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { holdingFigures } from "../src/features/portfolio/domain/holding-figures";
import { currentHoldingValue, holdingPnl, netUnits } from "../src/features/portfolio/domain/holdings";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, Holding, HoldingEvent } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { afterHoldingsImport, entryText, payoutsStopped, whatIsMissing } from "../src/features/portfolio/ui/holdings-review";
import { Notes } from "../src/features/portfolio/ui/ImportHoldingsReview";
import { importEffect } from "../src/features/portfolio/ui/import-figures";
import { scanBalances } from "../src/features/portfolio/ui/helpers";
import { showValue } from "../src/features/portfolio/ui/merge-labels";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { formatDate, formatMoney } from "../src/lib/util/format";
import { deletedByHand, isMadeFrom, madeId, NEW_ENTITY, SKIP_ROWS } from "../src/features/portfolio/domain/import/common";
import { guessHoldingColumns, openImport, type ImportFile } from "../src/features/portfolio/domain/import/layout";
import { planMerge } from "../src/lib/sync/merge";
import type { Keyed } from "../src/lib/sync/diff";
import { done, eq, near, ok, section } from "./_harness";

const TODAY = "2026-12-23";
const NOW = `${TODAY}T10:00:00.000Z`;
const inr = (n: number): string => formatMoney(n, "INR");

const ctx = (over: Partial<ImportContext> = {}): ImportContext => ({
  targetAccountId: "BRK",
  targetPersonId: "p1",
  defaultAssetClass: "equity",
  defaultCurrency: "INR",
  holdings: [],
  events: [],
  asOf: TODAY,
  ...over,
});
const row = (action: CanonicalRow["action"], date: string, over: Partial<CanonicalRow> = {}): CanonicalRow => ({ action, date, symbol: "INFY", ...over });
const infy: Holding = {
  id: "H",
  name: "Infosys",
  personId: "p1",
  accountId: "BRK",
  assetClass: "equity",
  currency: "INR",
  incomeMode: "accumulating",
  ticker: "NSE:INFY",
};
const ev = (id: string, type: HoldingEvent["type"], date: string, over: Partial<HoldingEvent> = {}): HoldingEvent => ({ id, holdingId: "H", type, date, ...over });
const totals = (events: HoldingEvent[]): string => `${netUnits(events)}|${holdingPnl(events).invested}`;
const broker: Account = { id: "BRK", name: "Broker", type: "brokerage", currency: "INR", personId: "p1" };
const freshStore = async (accounts: Account[], holdings: Holding[], events: HoldingEvent[]): Promise<PortfolioStore> => {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Asha" });
  await store.savePerson({ id: "p2", name: "Ravi" });
  for (const a of accounts) await store.saveAccount(a);
  for (const h of holdings) await store.saveHolding(h);
  for (const e of events) await store.saveHoldingEvent(e);
  return store;
};
const planOn = (store: PortfolioStore, rows: CanonicalRow[], over: Partial<ImportContext> = {}): ImportPlan =>
  planImport(rows, ctx({ holdings: store.getState().holdings, events: store.getState().holdingEvents, ...over }));

// The file of BUG-02: 60 at 1,500 = 90,000 and 40 at 1,400 = 56,000, so 100 units and 146,000.
const FILE: CanonicalRow[] = [row("buy", "2024-01-10", { units: 60, price: 1500 }), row("buy", "2024-03-10", { units: 40, price: 1400 })];

section("[replace or add] BUG-02: typed 100 units and 146,000, and the file has the same trades");
{
  // Typed as one buy of 100 at 1,460 = 146,000, with a value and a dividend typed too.
  const typed = ev("b1", "buy", "2024-04-01", { units: 100, price: 1460, note: "my shares", fee: 0 });
  const value = ev("v1", "valuation", "2024-05-01", { amount: 150000 });
  const dividend = ev("d1", "dividend", "2024-06-01", { amount: 900 });
  const store = await freshStore([broker], [infy], [typed, value, dividend]);
  const stored = new Map(store.getState().holdingEvents.map((e) => [e.id, e]));

  const asked = planOn(store, FILE);
  const p = asked.holdings[0]!;
  eq(p.open.join(","), "mine", "it asks");
  eq(p.mine!.choice, null, "and picks nothing");
  eq(p.removedEventIds.length, 0, "nothing is taken out before the answer");
  eq(`${p.mine!.units}|${p.mine!.invested}`, "100|146000", "typed: 100 units and 146,000");
  eq(`${p.mine!.adds.units}|${p.mine!.adds.invested}|${p.mine!.adds.buys}|${p.mine!.adds.sells}`, "100|146000|2|0", "the file: 2 buys, 100 units and 146,000");
  eq(`${p.mine!.ifReplace.units}|${p.mine!.ifReplace.invested}`, "100|146000", "replaced: 100 units and 146,000");
  eq(`${p.mine!.ifAdd.units}|${p.mine!.ifAdd.invested}`, "200|292000", "added: 200 units and 292,000");
  eq(p.mine!.likely, null, "no trade of the file is that one buy, so neither answer is said to be likely");
  eq(
    p.mine!.notes.join(" "),
    `Replace loses the buy of 100 units on ${formatDate("2024-04-01")} for ${inr(146000)} (nothing close in the file) if the file doesn't have it. It is dated after the file's last trade (${formatDate("2024-03-10")}), so the file may not have it yet. All you typed comes to the same units as the file adds, so they may still be the same trades, typed as one or on other days.`,
    "what speaks against Replace and for it, naming the entry",
  );
  ok(/"replace or add" for Infosys/.test(whatIsMissing(asked) ?? ""), "the review says what is missing, by name");

  let refused = "";
  await store.applyImport(asked).catch((e: Error) => (refused = e.message));
  ok(/Answer the questions/.test(refused), "the store refuses a plan with an open question");
  eq(store.getState().holdingEvents.length, 3, "and nothing was written");

  const plan = planOn(store, FILE, { mineChoices: { H: "replace" } });
  eq(plan.holdings[0]!.open.length, 0, "answered");
  eq(whatIsMissing(plan), null, "nothing is missing");
  eq(plan.holdings[0]!.removedEventIds.join(","), "b1", "only the typed buy goes: the value and the dividend stay (the file has no dividend)");
  const res = await store.applyImport(plan, { label: "trades.csv" });
  eq(`${res.events}|${res.removed}|${res.holdings}`, "2|1|0", "2 written, 1 taken out, no new holding");
  eq(totals(store.getState().holdingEvents), "100|146000", "after the import: still 100 units and 146,000");
  ok(store.getState().holdingEvents.some((e) => e.id === "v1") && store.getState().holdingEvents.some((e) => e.id === "d1"), "the value and the dividend are still there");
  eq(planOn(store, FILE).holdings[0]!.mine, null, "the same file again adds nothing, so it asks nothing");
  eq(planOn(store, FILE).totals.duplicates, 2, "both rows are known");

  await store.undoImportBatch(res.batch!.id);
  const back = store.getState().holdingEvents;
  eq(back.length, 3, "undo: the 3 typed entries, and none of the file's");
  // Everything but the time of the last save, which every save sets.
  const plain = (e: HoldingEvent | undefined): string => JSON.stringify({ ...e, editedAt: undefined }, Object.keys({ ...e }).sort());
  eq(plain(back.find((e) => e.id === "b1")), plain(stored.get("b1")), "the typed buy is back exactly: its note, fee and time included");
  eq(totals(back), "100|146000", "100 units and 146,000 again");

  const add = planOn(store, FILE, { mineChoices: { H: "add" } });
  await store.applyImport(add);
  eq(totals(store.getState().holdingEvents), "200|292000", "add: 200 units and 292,000, as the review said");
}

section("[replace or add] an entry that stands for a row of a file is that row, not a typed one");
{
  // 100 typed at 1,460, and the file's row for it answered to be the same. A longer file then adds 5 at 1,500.
  const matched = ev("t1", "buy", "2024-01-10", { units: 100, price: 1460, importedAs: ["import:H:h:2024-01-10|buy|100|1460|#0"] });
  const longer = [row("buy", "2024-01-10", { units: 100, price: 1460 }), row("buy", "2024-02-10", { units: 5, price: 1500 })];
  const store = await freshStore([broker], [infy], [matched]);
  const p = planOn(store, longer).holdings[0]!;
  eq(`${p.mine}|${p.newEvents.length}|${p.duplicates}`, "null|1|1", "nothing typed is left to replace: only the new row is added");
  await store.applyImport(planOn(store, longer));
  // 146,000 + 7,500.
  eq(totals(store.getState().holdingEvents), "105|153500", "105 units and 153,500");
  // Beside a trade that is only typed (10 at 1,000): that one can be replaced, the matched one stays.
  const both = await freshStore([broker], [infy], [matched, ev("t2", "buy", "2024-02-10", { units: 10, price: 1000 })]);
  const asked = planOn(both, longer).holdings[0]!;
  eq(asked.mine!.entries.map((e) => e.id).join(), "t2", "the question is about the typed one alone");
  await both.applyImport(planOn(both, longer, { mineChoices: { H: "replace" } }));
  eq(`${totals(both.getState().holdingEvents)}|${both.getState().holdingEvents.some((e) => e.id === "t1")}`, "105|153500|true", "replaced: the file's 105 units and 153,500");
}

section("[replace or add] BUG-18: an estimate of 500,000 and a file with one buy of 56,000");
{
  const estimate = ev("o1", "opening", "2024-06-01", { amount: 500000 });
  const rows = [row("buy", "2023-06-12", { units: 40, price: 1400 })];
  const p = planImport(rows, ctx({ holdings: [infy], events: [estimate] })).holdings[0]!;
  eq(`${p.mine!.ifReplace.invested}|${p.mine!.ifAdd.invested}`, "56000|556000", "replaced 56,000, added 556,000");
  eq(p.mine!.likely, null, "neither is said to be likely");
  eq(
    p.mine!.notes.join(" "),
    `Replace loses the starting position of ${inr(500000)} on ${formatDate("2024-06-01")} (the file's new trades up to then: 40 units, ${inr(56000)} invested) if the file doesn't have it. The file comes to ${inr(56000)} of the ${inr(500000)} you typed, so it may hold only part of the history. If so, neither answer is exact: Replace loses the rest, and Add counts the part in the file twice.`,
    "it names the estimate, with what the file has by then, says that the file may be partial, and nothing about the estimate's own date",
  );
  // 80% of 500,000 is 400,000: a file of 400,000 isn't called partial.
  const most = planImport([row("buy", "2023-06-12", { units: 400, price: 1000 })], ctx({ holdings: [infy], events: [estimate] })).holdings[0]!;
  ok(!most.mine!.notes.some((n) => /only part/.test(n)), "four fifths of the cost: no such line");
  const same = planImport([row("buy", "2023-06-12", { units: 40, price: 12500 })], ctx({ holdings: [infy], events: [estimate] })).holdings[0]!;
  eq(same.mine!.likely?.answer, "replace", "the same cost, 40 x 12,500 = 500,000: replace is likely");
}

section("[replace or add] what is asked about, and what Replace takes out");
{
  const imported = ev("import:H:h:2024-01-01|buy|10|100|#0", "buy", "2024-01-01", { units: 10, price: 100 });
  const events = [
    imported,
    ev("b1", "buy", "2024-02-01", { units: 5, price: 100 }),
    ev("s1", "sell", "2024-08-01", { units: 2, price: 120 }),
    ev("a1", "adjustment", "2024-02-03", { amount: 30 }),
    ev("a0", "adjustment", "2024-02-04", { amount: 0 }),
    ev("o1", "opening", "2023-01-01", { units: 1 }),
    ev("v1", "valuation", "2024-02-05", { amount: 999 }),
    ev("d1", "dividend", "2024-02-06", { amount: 7 }),
    ev("d2", "dividend", "2024-02-07", { amount: 8 }),
  ];
  const buys = [row("buy", "2024-03-01", { units: 3, price: 110 }), row("buy", "2024-04-01", { units: 1, price: 110 })];
  const plan = (rows: CanonicalRow[], over: Partial<ImportContext> = {}) => planImport(rows, ctx({ holdings: [infy], events, ...over })).holdings[0]!;
  eq(plan(buys).mine!.entries.map((e) => e.id).join(","), "o1,b1,a1,s1", "buys, sales, openings and adjustments typed by hand, oldest first");
  // Typed: 1 + 5 - 2 = 4 units. Kept import 10 + file 4 = 14; with the typed ones 18.
  eq(`${plan(buys).mine!.units}|${plan(buys).mine!.ifReplace.units}|${plan(buys).mine!.ifAdd.units}`, "4|14|18", "4 typed, 14 if replaced (the earlier import stays), 18 if added");
  eq(plan(buys).mine!.likely, null, "4 units typed and 4 in the file, but none of the typed ones is in it: no word on which");
  eq(plan(buys, { mineChoices: { H: "replace" } }).removedEventIds.sort().join(","), "a1,b1,o1,s1", "without dividends in the file, the typed ones stay");
  const withDividend = [...buys, row("dividend", "2024-05-01", { amount: 15 })];
  eq(plan(withDividend).mine!.replacesDividends, true, "a file with dividends of its own replaces the typed ones too");
  eq(plan(withDividend, { mineChoices: { H: "replace" } }).removedEventIds.sort().join(","), "a1,b1,d1,d2,o1,s1", "both typed dividends go, the value stays");
  eq(plan([row("dividend", "2024-05-01", { amount: 15 })]).mine, null, "only dividends to add: nothing to ask");
  // Which rows look like typed dividends is a question that the answer here can take away.
  const only = events.filter((e) => e.type !== "dividend");
  eq([plan(buys).mine!.comesFirst, plan(buys, { events: only }).mine!.comesFirst, plan(buys, { mineChoices: { H: "add" } }).mine!.comesFirst].join(), "true,false,true", "with typed dividends it comes before the question about look-alikes, also once answered");
  // The file's dividend was deleted by hand once, so it stays out: then the typed ones have no other.
  const paid = plan(withDividend).newEvents.find((e) => e.type === "dividend")!.id;
  const gone = { deletions: [{ collection: "holdingEvents", id: paid, at: NOW, record: {} }] as unknown as ImportContext["deletions"] };
  eq(plan(withDividend, gone).mine!.replacesDividends, false, "a dividend that is left out doesn't replace the typed ones");
  eq(plan(withDividend, { ...gone, mineChoices: { H: "replace" } }).removedEventIds.sort().join(","), "a1,b1,o1,s1", "they stay");
  eq(plan(withDividend, { ...gone, anyway: new Set([paid]) }).mine!.replacesDividends, true, "ticked to come in anyway: it does");
  const usd = [...buys, row("dividend", "2024-05-01", { amount: 15, currency: "USD" })];
  eq(plan(usd).mine!.replacesDividends, false, "nor does one in another currency, which is skipped");
  eq(plan(buys.concat(row("dividend", "2024-05-01", { amount: 15 })), { events: [...events, ev(paid, "dividend", "2024-05-01", { amount: 15 })] }).mine!.replacesDividends, true, "one an earlier import saved does");
  const other = plan([...buys, row("buy", "2024-05-05", { units: 9, price: 1 })]);
  eq(
    other.mine!.notes.join(" "),
    `Replace loses the starting position of 1 unit on ${formatDate("2023-01-01")} (nothing close in the file), the buy of 5 units on ${formatDate("2024-02-01")} for ${inr(500)} (nothing close in the file), the adjustment of ${inr(30)} on ${formatDate("2024-02-03")} (nothing close in the file) and 1 more if the file doesn't have them. 3 of them are dated before the file's first trade (${formatDate("2024-03-01")}), so the file may not have them. 1 of them is dated after the file's last trade (${formatDate("2024-05-05")}), so the file may not have it yet.`,
    "what the file doesn't have is named, and entries outside its dates are pointed out",
  );
  const sameDay = planImport(buys, ctx({ holdings: [infy], events: [ev("b1", "buy", "2024-03-01", { units: 50, price: 1 }), ev("b2", "buy", "2024-04-01", { units: 50, price: 1 })] })).holdings[0]!;
  ok(!sameDay.mine!.notes.some((n) => /dated/.test(n)), "typed on the days of the file's first and last trade: inside its dates");
  // A file with only the sale of 40, over a typed opening of 100: replaced, it would hold -40.
  const sale = planImport([row("sell", "2024-05-01", { units: 40, price: 10 })], ctx({ holdings: [infy], events: [ev("o9", "opening", "2020-01-01", { units: 100, price: 5 })] })).holdings[0]!;
  eq(`${sale.mine!.likely?.answer}|${sale.mine!.ifReplace.units}|${sale.mine!.ifAdd.units}`, "add|-40|60", "a file that only sells: add is likely, 60 units");
  eq(sale.mine!.notes.map((n) => n.slice(0, 13)).join(), "Replace loses", "with what Replace would lose, and no line that neither answer is exact");
  const marked = planImport(buys, ctx({ holdings: [{ ...infy, cashAccountId: "BRK", cashLinkFrom: "2023-01-01" }], events: [ev("b1", "buy", "2024-02-01", { units: 5, price: 100, cashElsewhere: true })] })).holdings[0]!;
  ok(marked.mine!.notes.includes(`You marked the buy of 5 units on ${formatDate("2024-02-01")} as not moving money in the linked account. Replace drops that mark: if the file has it, its row moves the money. See the balances above.`), "a typed buy marked as not moving money: said, and what a row of the file would do");
  const settled = planImport(buys, ctx({ holdings: [infy], events: [ev("s", "sell", "2024-02-01", { amount: 5, closes: true, txnId: "t" })] })).holdings[0]!;
  ok(settled.mine!.notes.some((n) => /settled this deposit/.test(n)), "a settled deposit's sale: its account entry stays, said");
}

/** The holding's question for typed entries and a file, with what is stored from earlier imports. */
const asks = (events: HoldingEvent[], rows: CanonicalRow[], over: Partial<ImportContext> = {}) => planImport(rows, ctx({ holdings: [infy], events, ...over })).holdings[0]!.mine!;
const day = (iso: string): string => formatDate(iso);

section("[likely] a trade that Replace would lose: nothing is recommended, and the notes name it");
{
  // February and March imported, 10 each. March is deleted and typed again at the right price, 21.50.
  const [feb, mar, apr] = [row("buy", "2026-02-01", { units: 10, price: 20 }), row("buy", "2026-03-01", { units: 10, price: 21 }), row("buy", "2026-04-01", { units: 10, price: 22 })];
  const store = await freshStore([broker], [infy], []);
  await store.applyImport(planOn(store, [feb, mar]));
  await store.deleteHoldingEvent(store.getState().holdingEvents.find((e) => e.date === "2026-03-01")!.id);
  await store.saveHoldingEvent(ev("t", "buy", "2026-03-01", { units: 10, price: 21.5 }));
  const { deletions } = store.getState().settings;
  const q = planOn(store, [feb, mar, apr], { deletions }).holdings[0]!;
  // Replace: 200 + 220. Add: 200 + 215 + 220.
  eq(`${q.mine!.ifReplace.units} ${q.mine!.ifReplace.invested}|${q.mine!.ifAdd.units} ${q.mine!.ifAdd.invested}`, "20 420|30 635", "Replace leaves 20 of the 30 units");
  eq(q.mine!.likely, null, "so it isn't recommended, though 10 were typed and 10 are added");
  eq(
    q.mine!.notes.join(" "),
    `Replace loses the buy of 10 units on ${day("2026-03-01")} for ${inr(215)} (closest, deleted by you: the buy of 10 units on ${day("2026-03-01")} for ${inr(210)}) if the file doesn't have it. It is dated before the file's first trade (${day("2026-04-01")}), so the file may not have it. The file's buy of 10 units on ${day("2026-03-01")} is left out, as you deleted it after an earlier import. To bring it back, tick it in the list of rows you deleted.`,
    "and it says why",
  );
  const ticked = planOn(store, [feb, mar, apr], { deletions, anyway: new Set([q.left.find((l) => l.why === "deleted")!.id]) }).holdings[0]!.mine!;
  // 200 + 210 + 220.
  eq(`${ticked.likely}|${ticked.ifReplace.units} ${ticked.ifReplace.invested}`, "null|30 630", "the deleted row ticked: 30 units, but at its price of 21 and not the 21.50 typed since");
  eq(
    ticked.notes[0],
    `Replace loses the buy of 10 units on ${day("2026-03-01")} for ${inr(215)} (closest: the buy of 10 units on ${day("2026-03-01")} for ${inr(210)}) if the file doesn't have it.`,
    "with both amounts",
  );

  // 10 imported in February, and a buy of 10 in March at another broker, typed. The next file only has April's new.
  const other = await freshStore([broker], [infy], []);
  await other.applyImport(planOn(other, [feb]));
  await other.saveHoldingEvent(ev("t", "buy", "2026-03-10", { units: 10, price: 21.5 }));
  const next = planOn(other, [feb, apr]).holdings[0]!.mine!;
  eq(`${next.likely}|${next.ifReplace.units}|${next.ifAdd.units}`, "null|20|30", "the same units as the file adds, and not one of its trades: nothing is recommended");
  eq(
    next.notes.join(" "),
    `Replace loses the buy of 10 units on ${day("2026-03-10")} for ${inr(215)} (nothing close in the file) if the file doesn't have it. It is dated before the file's first trade (${day("2026-04-01")}), so the file may not have it. All you typed comes to the same units as the file adds, so they may still be the same trades, typed as one or on other days.`,
    "for and against",
  );

  // Two typed, and the file has one of them: 60 in January. Add would count that one twice.
  const half = asks([ev("a", "buy", "2024-01-10", { units: 60, price: 1500 }), ev("b", "buy", "2024-02-20", { units: 7, price: 1500 })], FILE);
  eq(half.likely, null, "one of two is in the file: nothing is recommended");
  eq(
    half.notes.join(" "),
    `Replace loses the buy of 7 units on ${day("2024-02-20")} for ${inr(10500)} (nothing close in the file) if the file doesn't have it. The file has the buy of 60 units on ${day("2024-01-10")} too, so Add counts it twice.`,
    "each answer's trouble, with the entry",
  );
}

section("[likely] each typed trade in the file: the same kind, a few days off at most, the same quantity or amount");
{
  // The file has the two of FILE and 5 more: 90,000 + 56,000 + 8,000.
  const rows = [...FILE, row("buy", "2024-07-05", { units: 5, price: 1600 })];
  const q = asks([ev("a", "buy", "2024-01-11", { units: 60, price: 1500 }), ev("b", "buy", "2024-03-08", { units: 40, price: 1390 })], rows);
  eq(`${q.likely?.answer}|${q.ifReplace.units} ${q.ifReplace.invested}|${q.notes.length}`, "replace|105 154000|0", "a day or two off, and the file has one more: Replace is likely");
  eq(q.likely!.why, "the file has each trade you typed, about the same day and with the same quantity or amount.", "with the reason");
  // One typed buy, at 1,500 unless told, and its row between two others of the file, so that its day is covered.
  const [dec, feb] = [row("buy", "2023-12-01", { units: 7, price: 1400 }), row("buy", "2024-02-20", { units: 8, price: 1600 })];
  const jan = (date: string, over: Partial<CanonicalRow> = {}): CanonicalRow => row("buy", date, { units: 60, price: 1500, ...over });
  const all = (typed: HoldingEvent[], file: CanonicalRow[]) => asks(typed, [dec, ...file, feb]);
  const one = (typed: Partial<HoldingEvent> & { date: string }, file: CanonicalRow[] = [jan("2024-01-10")]): string =>
    String(all([ev("a", "buy", typed.date, { ...(typed.units ? { price: 1500 } : {}), ...typed })], file).likely?.answer);
  eq([one({ date: "2024-01-14", units: 60 }), one({ date: "2024-01-15", units: 60 }), one({ date: "2024-01-06", units: 60 }), one({ date: "2024-01-05", units: 60 })].join(), "replace,undefined,replace,undefined", "four days off, not five");
  // 0.5% of 60.3 is 0.3015, and of 60.4 it is 0.302.
  eq([one({ date: "2024-01-10", units: 60.3 }), one({ date: "2024-01-10", units: 60.4 })].join(), "replace,undefined", "a rounded quantity, not another one");
  eq(one({ date: "2024-01-10", type: "sell", units: 60 }), "undefined", "a sale isn't a buy");
  // 60 at 1,500 are 90,000. 1% of that is 900: 60 at 1,486 are 89,160, and at 1,484 they are 89,040.
  eq([one({ date: "2024-01-12", units: 60, price: 1486 }), one({ date: "2024-01-12", units: 60, price: 1484 })].join(), "replace,undefined", "on another day the money has to agree, within 1%");
  eq([one({ date: "2024-01-10", units: 60, price: 1486 }), one({ date: "2024-01-10", units: 60, price: 1484 })].join(), "replace,undefined", "on the same day as well: Replace would bring another price");
  eq([one({ date: "2024-01-12", units: 60, price: 1517 }, [jan("2024-01-10", { fee: 1000 })]), one({ date: "2024-01-12", units: 60, price: 1500, fee: 1000 }, [jan("2024-01-10", { price: 1517 })])].join(), "replace,replace", "91,020 against 90,000 and a fee of 1,000, on either side");
  eq([one({ date: "2024-01-10", units: 60, price: undefined }), one({ date: "2024-01-12", units: 60, price: undefined })].join(), "replace,undefined", "typed without a price: only on the very day");
  // One order in two parts, 25 + 35.
  const parts = [jan("2024-01-10", { units: 25 }), jan("2024-01-10", { units: 35, price: 1501 })];
  eq([one({ date: "2024-01-11", units: 60 }, parts), one({ date: "2024-01-11", units: 61 }, parts)].join(), "replace,undefined", "one order carried out in two parts");
  eq(one({ date: "2024-01-10", units: 60 }, [...parts, row("buy", "2024-01-10", { amount: 500 })]), "undefined", "not with a third row whose quantity isn't known");
  const twice = [ev("a", "buy", "2024-01-10", { units: 60, price: 1500 }), ev("b", "buy", "2024-01-10", { units: 60, price: 1500 })];
  eq(all(twice, [...parts, jan("2024-01-10")]).likely?.answer, "replace", "one whole and one in parts, on one day");
  eq([all(twice, [jan("2024-01-10")]).likely?.answer, all(twice, [jan("2024-01-10"), jan("2024-01-10")]).likely?.answer].join(), ",replace", "typed twice and once in the file: a row is one entry only");
  eq(one({ date: "2024-01-10", units: 60 }, [jan("2024-01-10"), jan("2024-01-10", { units: 40 })]), "replace", "one of two orders of that day");
  eq([one({ date: "2024-01-14", amount: 500 }, [row("buy", "2024-01-10", { amount: 500 })]), one({ date: "2024-01-15", amount: 500 }, [row("buy", "2024-01-10", { amount: 500 })])].join(), "replace,undefined", "an amount: four days off, not five");
  eq(one({ date: "2024-01-10", units: 10, price: undefined, amount: 90000 }), "undefined", "the same amount and another quantity is not the same trade");
  // Without units the money is compared, also with a fee of 10 in it.
  const money = [row("buy", "2024-01-10", { amount: 1000, fee: 10 })];
  eq([one({ date: "2024-01-10", amount: 1000 }, money), one({ date: "2024-01-10", amount: 1010 }, money), one({ date: "2024-01-10", amount: 1020 }, money)].join(), "replace,replace,undefined", "1,000, or 1,010 with the fee");
  eq(asks([ev("a", "sell", "2024-01-10", { amount: 990 })], [row("sell", "2024-01-10", { amount: 1000, fee: 10 })]).likely?.answer, "replace", "a sale is 990 without its fee");
  eq(one({ date: "2024-01-10" }, [row("buy", "2024-01-10", { units: 5 })]), "undefined", "no amount on either side is not the same amount");
  eq(one({ date: "2024-01-10", units: 10, price: 100 }, money), "undefined", "the file says no quantity, so Replace would lose the typed one");
  // Typed dividends go too when the file has one: each has to be in it.
  const paid = [...FILE, row("dividend", "2024-06-01", { amount: 90 })];
  const typed = [ev("a", "buy", "2024-01-10", { units: 60 }), ev("b", "buy", "2024-03-10", { units: 40 }), ev("d", "dividend", "2024-06-01", { amount: 90 })];
  eq(asks(typed, paid).likely?.answer, "replace", "the dividend is in the file as well, on its day");
  eq(asks([typed[0]!, typed[1]!, { ...typed[2]!, date: "2024-06-02" }], paid).likely, null, "a day off, and after the file's last trade: not sure");
  // 90 paid, and 76.50 typed, after tax.
  const net = asks([typed[0]!, typed[1]!, { ...typed[2]!, amount: 76.5 }], paid);
  eq(`${net.likely}|${net.notes[0]}`, `null|Replace loses the dividend of ${inr(76.5)} on ${day("2024-06-01")} (closest: the dividend of ${inr(90)} on ${day("2024-06-01")}) if the file doesn't have it.`, "typed after tax: the file's gross one is named, and nothing is said of dates");
  const more = asks([...typed, ev("d2", "dividend", "2023-06-02", { amount: 80 })], paid);
  ok(more.likely === null && more.notes[0] === `Replace loses the dividend of ${inr(80)} on ${day("2023-06-02")} (nothing close in the file) if the file doesn't have it.` && / and the dividend of .* too, so Add counts them twice\./.test(more.notes.join(" ")), "one that isn't is named, and so is one that Add would count twice");
  eq(asks([...typed, ev("d2", "dividend", "2023-06-02", { amount: 80 })], FILE).likely?.answer, "replace", "without dividends in the file they stay, so nothing is lost");
}

section("[likely] equal purchases a few days apart, and days the file doesn't cover");
{
  // Bought in equal parts: 10 at 500 on Mar 30, typed. April's file has 10 at 486 on the 2nd and 10 at 455 on the 20th.
  const buy = (date: string, price: number, over: Partial<CanonicalRow> = {}): CanonicalRow => row("buy", date, { units: 10, price, ...over });
  const mine = (id: string, date: string, price = 500, over: Partial<HoldingEvent> = {}): HoldingEvent => ev(id, "buy", date, { units: 10, price, ...over });
  const dip = asks([mine("a", "2026-03-30")], [buy("2026-04-02", 486), buy("2026-04-20", 455)]);
  eq(`${dip.likely}|${dip.ifReplace.units}|${dip.ifAdd.units}`, "null|20|30", "30 units are held, and Replace would leave 20: not recommended");
  eq(
    dip.notes.join("|"),
    `Replace loses the buy of 10 units on ${day("2026-03-30")} for ${inr(5000)} (closest: the buy of 10 units on ${day("2026-04-02")} for ${inr(4860)}) if the file doesn't have it. It is dated before the file's first trade (${day("2026-04-02")}), so the file may not have it.`,
    "it says which row it may be, and why it isn't sure",
  );
  // The same price and quantity, a day before the file begins or after it ends.
  const [early, late] = ["2026-04-01", "2026-04-21"].map((date) => asks([mine("a", date, 486)], [buy("2026-04-02", 486), buy("2026-04-20", 486)]));
  eq(`${early!.likely}|${late!.likely}`, "null|null", "outside the file's trades it is never sure, however well it fits");
  ok(/dated before the file's first trade/.test(early!.notes[0]!) && /dated after the file's last trade .* so the file may not have it yet/.test(late!.notes[0]!), "with the reason");
  // Between other rows of the file, from March 1 to May 1.
  const [mar, may] = [row("buy", "2026-03-01", { units: 3, price: 500 }), row("buy", "2026-05-01", { units: 4, price: 500 })];
  const within = (typed: HoldingEvent[], rows: CanonicalRow[]) => asks(typed, [mar, ...rows, may]);
  const marks = (q: { replacing: HoldingEvent[] }): string => q.replacing.map((e) => (e.note === "Imported" ? "" : e.note)).join();
  const two = within([mine("a", "2026-04-04", 500, { note: "one" })], [buy("2026-04-02", 500), buy("2026-04-06", 500)]);
  eq(`${two.likely}|${marks(two)}`, "null|,,,", "two rows fit one entry: which one isn't sure, so neither gets its note");
  ok(two.notes.includes(`Replace drops your note on the buy of 10 units on ${day("2026-04-04")}.`), "and that is said");
  eq(within([mine("a", "2026-04-02"), mine("b", "2026-04-05")], [buy("2026-04-03", 500)]).likely, null, "one row fits two entries: one of them isn't in the file");
  const week = [mine("a", "2026-04-04", 500, { note: "one" }), mine("b", "2026-04-07", 500, { note: "two" }), mine("c", "2026-04-10", 500, { note: "three" })];
  const whole = within(week, [buy("2026-04-02", 500), buy("2026-04-05", 501), buy("2026-04-08", 499)]);
  eq(`${whole.likely?.answer}|${marks(whole)}`, "replace|,one,two,three,", "three entries typed two days late and three rows: each is its own, in order, not the nearest");
  const short = within(week, [buy("2026-04-02", 500), buy("2026-04-08", 499)]);
  eq(`${short.likely}|${marks(short)}`, "null|,,,", "one of the three isn't in the file: not sure which, so no note moves");
  const apart = within([mine("a", "2026-04-04"), mine("b", "2026-04-09"), mine("c", "2026-04-09")], [buy("2026-04-01", 500), buy("2026-04-03", 500), buy("2026-04-05", 500)]);
  eq(apart.likely, null, "three and three, but in order the second is six days off");
  // Bought on the 2nd at 480 and on the 4th at 482, and typed on the 5th and the 4th: the 482 is exact, and the 480 may be another one.
  const crossed = within([mine("a", "2026-04-05", 480, { note: "480" }), mine("b", "2026-04-04", 482, { note: "482" })], [buy("2026-04-02", 480), buy("2026-04-04", 482)]);
  eq(`${crossed.likely}|${marks(crossed)}`, "null|,,482,", "a row with the day and the money of an entry is that one, and the other one isn't sure");
  // Typed on the 6th and the 5th: by day the 482 comes first, and no day is exact.
  const swapped = within([mine("a", "2026-04-06", 480, { note: "480" }), mine("b", "2026-04-05", 482, { note: "482" })], [buy("2026-04-02", 480), buy("2026-04-04", 482)]);
  eq(`${swapped.likely}|${marks(swapped)}`, "null|,,,", "the days say one order and the prices the other: neither note moves to the wrong one");
  // Typed on the 2nd, 5th, 8th and 13th, and the file has the 2nd, 8th, 11th and 13th: the 5th is in no file.
  const four = within(["02", "05", "08", "13"].map((d) => mine(d, `2026-04-${d}`, 500, { note: d })), ["02", "08", "11", "13"].map((d) => buy(`2026-04-${d}`, 500)));
  eq(`${four.likely}|${marks(four)}`, "null|,02,08,,13,", "each row with the day and the money of an entry is that one, and no neighbour's");
  ok(four.notes[0]!.startsWith(`Replace loses the buy of 10 units on ${day("2026-04-05")} for ${inr(5000)} (nothing close in the file)`), "only the 5th is named, and not with a row that is another entry");
  const shifted = within(["10", "11", "12"].map((d) => mine(d, `2026-04-${d}`, 500, { note: d })), ["11", "12", "13"].map((d) => buy(`2026-04-${d}`, 500)));
  eq(`${shifted.likely}|${marks(shifted)}`, "null|,11,12,,", "three and three that fit in order, a day off each: the two exact ones stay, and the 10th isn't the 13th");
  // One typed as it is, and another a week later: two days off, at 0.4% more or at the same price.
  const late2 = (price: number) => within([mine("a", "2026-04-02"), mine("b", "2026-04-14", price)], [buy("2026-04-02", 500), buy("2026-04-12", 500)]).likely?.answer;
  const cents = within([mine("a", "2026-04-02", 499.96), mine("b", "2026-04-14", 502)], [buy("2026-04-02", 500), buy("2026-04-12", 500)]);
  eq(cents.likely, null, "4,999.60 is still 5,000 as it is");
  eq(within([mine("a", "2026-04-02", 502), mine("b", "2026-04-14", 502)], [buy("2026-04-02", 500), buy("2026-04-12", 500)]).likely?.answer, "replace", "both at a rounded price: then the days may be off as well");
  eq(within([mine("a", "2026-04-02", 501)], [buy("2026-04-02", 500), buy("2026-04-02", 502)]).likely, null, "between two rows of its day: not sure which");
  eq([late2(502), late2(500)].join(), ",replace", "days and prices were typed as they are: one with neither the day nor the money of a row may be another trade");
  eq(within([mine("a", "2026-04-02"), mine("b", "2026-04-12", 502)], [buy("2026-04-02", 500), buy("2026-04-12", 500)]).likely?.answer, "replace", "a rounded price on the very day is enough");
  const twice = [buy("2026-04-02", 500), buy("2026-04-02", 500)];
  eq([1, 2, 3].map((n) => within(Array.from({ length: n }, (_, i) => mine(`${i}`, "2026-04-02")), twice).likely?.answer).join(), "replace,replace,", "two rows all alike: one or two typed are among them, three are not");
  // More of them than anyone types: 200 at most are told apart.
  const plenty = (n: number) => within(Array.from({ length: n }, (_, i) => mine(`${i}`, "2026-04-02")), Array.from({ length: n }, () => buy("2026-04-02", 500)));
  eq([plenty(200), plenty(201)].map((q) => q.likely?.answer).join(), "replace,", "a run of 200, and one of 201");
  ok(/ and 198 more if the file doesn't have them\./.test(plenty(201).notes[0]!), "which are named as not sure");
  // Free shares, typed at 0, and a purchase of as many on that day. Without any price the day and the quantity do.
  const free = [mine("a", "2026-04-02", 0), ev("a", "buy", "2026-04-02", { units: 10 })].map((e) => within([e], [buy("2026-04-02", 500)]).likely?.answer);
  eq(free.join(), ",replace", "a price of 0 is not the file's 5,000");
  // The first is the row of the 8th by its price, and the second is 7 days from the other row: maybe it isn't in the file.
  const odd = within([mine("a", "2026-04-05", 502), mine("b", "2026-04-09", 500)], [buy("2026-04-02", 500), buy("2026-04-08", 502)]);
  eq(odd.likely, null, "prices that say another order, also when the days rule that order out");
  // The price tells which: 486 is the row of the 6th.
  const told = within([mine("a", "2026-04-04", 486, { note: "one" })], [buy("2026-04-02", 500), buy("2026-04-06", 486)]);
  eq(`${told.likely?.answer}|${marks(told)}`, "replace|,,one,", "of two rows the one at its price");
  // Two orders of one day, typed in the other order, at 480 and at 500.
  const prices = within([mine("a", "2026-04-02", 500, { note: "500" }), mine("b", "2026-04-02", 480, { note: "480" })], [buy("2026-04-02", 480), buy("2026-04-02", 500)]);
  eq(`${prices.likely?.answer}|${marks(prices)}`, "replace|,480,500,", "and of two orders of one day");
  const rounded = within([mine("a", "2026-04-02", 500, { note: "500" }), mine("b", "2026-04-02", 480, { note: "480" })], [buy("2026-04-02", 480.4), buy("2026-04-02", 500.3)]);
  eq(`${rounded.likely?.answer}|${marks(rounded)}`, "replace|,480,500,", "also at rounded prices");
  // What the closest row is, for an entry that isn't sure.
  const near = (typed: HoldingEvent[], rows: CanonicalRow[]): string => within(typed, rows).notes[0]!;
  ok(near([mine("a", "2026-04-04")], [buy("2026-04-04", 430, { units: 12 }), buy("2026-04-06", 450)]).includes(`(closest: the buy of 10 units on ${day("2026-04-06")} for ${inr(4500)})`), "the one with its quantity goes before one that is nearer in days and money");
  const pair = (price: number): HoldingEvent[] => [mine("a", "2026-04-04", price), mine("b", "2026-04-04", price)];
  ok(near(pair(500), [buy("2026-04-05", 450), buy("2026-04-06", 500)]).includes(`(closest: the buy of 10 units on ${day("2026-04-06")} for ${inr(5000)})`), "and the one with its price too before both");
  ok(near(pair(502), [buy("2026-04-05", 500), buy("2026-04-05", 502), buy("2026-04-05", 505)]).includes(`(closest: the buy of 10 units on ${day("2026-04-05")} for ${inr(5020)})`), "of one day the nearest price");
  ok(near([...pair(500), mine("c", "2026-04-04")], [buy("2026-04-05", 502), buy("2026-04-07", 500)]).includes(`(closest: the buy of 10 units on ${day("2026-04-07")} for ${inr(5000)})`), "and the same price before a nearer day");
  // Three that the file may have, and the last one of which it has nothing.
  const last4 = within([...pair(502), mine("c", "2026-04-05", 502), mine("d", "2026-04-20", 700)], [buy("2026-04-05", 500), buy("2026-04-05", 505)]);
  ok(last4.notes[0]!.startsWith(`Replace loses the buy of 10 units on ${day("2026-04-20")} for ${inr(7000)} (nothing close in the file), `) && / and 1 more if the file/.test(last4.notes[0]!), "of four, the one with nothing like it is among the three that are named");
  ok(near([mine("a", "2026-04-04")], [buy("2026-04-05", 450, { units: 4 }), buy("2026-04-05", 450, { units: 6 })]).includes(`(closest: 2 rows on ${day("2026-04-05")} for ${inr(4500)})`), "an order in parts");
  ok(near([mine("a", "2026-04-02"), mine("b", "2026-04-03", 600)], [buy("2026-04-02", 500)]).startsWith(`Replace loses the buy of 10 units on ${day("2026-04-03")} for ${inr(6000)} (nothing close in the file) if`), "a row that is another entry is not the closest one");
  // 10 bought on Apr 2 in two parts, and 10 on Apr 3, both typed on the 4th.
  const next = within([mine("a", "2026-04-04", 500, { note: "one" }), mine("b", "2026-04-04", 502, { note: "two" })], [buy("2026-04-02", 500, { units: 4 }), buy("2026-04-02", 500, { units: 6 }), buy("2026-04-03", 502, { units: 3 }), buy("2026-04-03", 502, { units: 7 })]);
  eq(`${next.likely?.answer}|${marks(next)}`, "replace|,one,one,two,two,", "two orders in parts on two days");
}

section("[likely] Add, when the file only leaves purchases out");
{
  const sells = [row("sell", "2024-05-01", { units: 40, price: 10 })];
  const bought = ev("b", "buy", "2024-04-01", { units: 100, price: 9 });
  eq(asks([bought], sells).likely?.answer, "add", "100 bought before the file, which sells 40");
  // The starting position is from after the sale, so it may be what was left: 100, not 60.
  const later = asks([ev("o", "opening", "2024-06-01", { units: 100, price: 9 })], sells);
  eq(`${later.likely}|${later.ifAdd.units}`, "null|60", "a starting position from after the sale: Add may take the 40 out twice");
  const more = asks([bought], [row("sell", "2024-05-01", { units: 120, price: 10 })]);
  eq(`${more.likely}|${more.ifAdd.units}`, "null|-20", "the file sells 120: Add isn't right either, so more is missing");
  // The file has a buy of 10 two days after one of 10 was typed.
  eq(asks([bought, ev("c", "buy", "2024-04-28", { units: 10, price: 9 })], [row("buy", "2024-04-30", { units: 10, price: 9 }), ...sells]).likely, null, "one of the typed purchases may be in the file");
}

section("[likely] beside what an earlier import brought in");
{
  const held = ev("import:H:h:2024-01-10|buy|60|1500|#0", "buy", "2024-01-10", { units: 60, price: 1500 });
  const typed = ev("a", "buy", "2024-01-10", { units: 60, price: 1500 });
  const q = asks([held, typed], FILE);
  eq(`${q.likely}|${q.notes[0]}`, `null|Replace loses the buy of 60 units on ${day("2024-01-10")} for ${inr(90000)} (closest, from an earlier import: the buy of 60 units on ${day("2024-01-10")} for ${inr(90000)}) if the file doesn't have it. It is dated before the file's first trade (${day("2024-03-10")}), so the file may not have it.`, "both are here since then, so it may be another trade: said, not recommended");
  // The file has two of 60 that day, and one is here: the typed one is the other.
  eq(asks([held, typed], [FILE[0]!, FILE[0]!]).likely, null, "it can be the new one, or the one that is here");
  // The other one of that day was deleted by hand.
  const gone = [{ collection: "holdingEvents", id: held.id.replace("#0", "#1"), at: NOW }];
  ok(/^Replace loses .*from an earlier import: .*The file's buy of 60 units .* is left out/.test(asks([held, typed], [FILE[0]!, FILE[0]!, FILE[1]!], { deletions: gone }).notes.join(" ")), "one is here and one was deleted: both are said");
  ok(asks([held, { ...typed, units: 7 }], FILE).notes[0]!.startsWith(`Replace loses the buy of 7 units on ${day("2024-01-10")} for ${inr(10500)} (nothing close in the file) if`), "one of another quantity isn't that");
  // 10 at 5,000 imported on March 27, and 10 at 5,300 typed on the 30th.
  const march = asks([ev("import:H:h:2026-03-27|buy|10|500|#0", "buy", "2026-03-27", { units: 10, price: 500 }), ev("t", "buy", "2026-03-30", { units: 10, price: 530 })], [row("buy", "2026-04-15", { units: 10, price: 520 })]);
  eq(march.notes[0], `Replace loses the buy of 10 units on ${day("2026-03-30")} for ${inr(5300)} (closest, from an earlier import: the buy of 10 units on ${day("2026-03-27")} for ${inr(5000)}) if the file doesn't have it. It is dated before the file's first trade (${day("2026-04-15")}), so the file may not have it.`, "a trade at another price is named, with both prices");
  // The dividend came with the first file, and was typed as well.
  const cash = asks([ev("import:H:h:2024-06-01|dividend|||90#0", "dividend", "2024-06-01", { amount: 90 }), ev("b", "buy", "2024-03-10", { units: 40, price: 1400 }), ev("d", "dividend", "2024-06-01", { amount: 90 })], [...FILE, row("dividend", "2024-06-01", { amount: 90 })]);
  eq(`${cash.replacesDividends}|${cash.likely}|${cash.notes[0]}`, `true|null|Replace loses the dividend of ${inr(90)} on ${day("2024-06-01")} (closest, from an earlier import: the dividend of ${inr(90)} on ${day("2024-06-01")}) if the file doesn't have it.`, "a dividend that came with an earlier import is known as that");
  // 25 of an order of 60 came with the first file, and 35 with this one.
  const first = ev("import:H:h:2024-01-10|buy|25|1500|#0", "buy", "2024-01-10", { units: 25, price: 1500 });
  eq(asks([first, typed], [row("buy", "2024-01-10", { units: 35, price: 1500 })]).likely, null, "new rows alone make up an order: with one that is here it isn't sure");
  // April's is typed and in the file. March's was deleted by hand, whatever for.
  const [mar, apr] = [row("buy", "2024-03-10", { units: 40, price: 1400 }), row("buy", "2024-04-10", { units: 7, price: 1400 })];
  const del = [{ collection: "holdingEvents", id: "import:H:h:2024-03-10|buy|40|1400|#0", at: NOW }];
  const left = planImport([FILE[0]!, mar, apr], ctx({ holdings: [infy], events: [held, ev("t", "buy", "2024-04-10", { units: 7 })], deletions: del })).holdings[0]!;
  eq(`${left.left.map((l) => l.why).join()}|${left.mine!.likely}`, "known,deleted|null", "never with a row of the holding left out as deleted");
}

section("[likely] a starting position stands for the trades up to its day");
{
  const start = (date: string, over: Partial<HoldingEvent>): HoldingEvent => ev("o", "opening", date, over);
  const q = asks([start("2024-04-01", { units: 100, amount: 146000 })], [...FILE, row("buy", "2024-07-05", { units: 5, price: 1600 })]);
  eq(`${q.likely?.answer}|${q.likely?.why}|${q.ifReplace.units}`, `replace|the file's trades up to ${day("2024-04-01")} come to the units and cost of your starting position.|105`, "100 units and 146,000 by then: Replace is likely, and July's 5 come on top");
  // 60 + 40 - 30 = 70 units, which had cost 146,000 x 70 / 100 = 102,200.
  const sold = [...FILE, row("sell", "2024-03-20", { units: 30, price: 1600 })];
  eq([102200, 146000].map((amount) => asks([start("2024-04-01", { units: 70, amount })], sold).likely?.answer).join(), "replace,", "after a sale of 30: 70 units at what these had cost");
  eq(asks([start("2024-03-10", { units: 100, amount: 146000 })], FILE).likely?.answer, "replace", "dated on the day of the last trade it stands for");
  eq(asks([start("2024-04-01", { units: 100, amount: 146000 })], [FILE[0]!, row("buy", "2024-03-10", { units: 35, price: 1600 })]).likely, null, "95 units for 146,000 are not 100 for 146,000");
  eq(asks([start("2024-04-01", { units: 100, amount: 146000 })], [...FILE, row("dividend", "2024-02-01", { amount: 90 })]).likely?.answer, "replace", "a dividend in between is no part of it");
  // Without units the cost is compared, with its fee: 1,000 and 10.
  const plain = (over: Partial<HoldingEvent>, rows: CanonicalRow[]) => asks([start("2024-04-01", over)], rows).likely?.answer;
  eq([plain({ amount: 1000, fee: 10 }, [row("buy", "2024-01-10", { amount: 1000, fee: 10 })]), plain({ amount: 1000 }, [row("buy", "2024-01-10", { amount: 1020 })])].join(), "replace,", "an amount of the same cost, and of another");
  eq(plain({ amount: 1000 }, [row("buy", "2024-01-10", { units: 10, amount: 1000 }), row("sell", "2024-02-10", { amount: 300 })]), undefined, "a part was sold and not how much of it: what is left can't be said");
  eq(plain({ units: 10 }, [row("buy", "2024-01-10", { units: 10 })]), undefined, "no cost on either side: the quantity alone isn't enough");
  eq(asks([start("2024-04-01", { units: 100, amount: 145000, fee: 1000 })], FILE).notes.length, 0, "its fee is in the cost that was compared, so nothing is said of it");
  const noted = asks([start("2024-04-01", { units: 100, amount: 146000, note: "from the old app" })], FILE);
  eq(`${noted.notes.join()}|${noted.replacing.map((e) => e.note).join()}`, `Replace drops your note on the starting position of 100 units on ${day("2024-04-01")}.|Imported,Imported`, "its note has no row to go to: said");
  const within = asks([start("2024-04-01", { units: 100, amount: 146000 }), ev("b", "buy", "2024-03-20", { units: 5, price: 1600 })], [...FILE, row("buy", "2024-03-20", { units: 5, price: 1600 })]);
  eq(within.likely?.answer, "replace", "a trade typed beside it, from before its day, is not counted in it");
  const both = asks([start("2024-04-01", { units: 100, amount: 146000 }), ev("b", "buy", "2024-07-04", { units: 5, price: 1600 })], [...FILE, row("buy", "2024-07-05", { units: 5, price: 1600 })]);
  eq(both.likely?.why, `the file's trades up to ${day("2024-04-01")} come to the units and cost of your starting position, and it has the other trades you typed.`, "with a trade typed after it");

  // Before the file: 10 units bought at 20 once, and the file's first trade is another 10 at 20.
  const file = [row("buy", "2026-02-01", { units: 10, price: 20 })];
  const older = asks([start("2026-01-01", { units: 10, amount: 200 })], file);
  eq(
    `${older.likely}|${older.notes.slice(0, 1).join()}|${older.ifReplace.units}`,
    `null|Replace loses the starting position of 10 units on ${day("2026-01-01")} for ${inr(200)} (nothing close in the file) if the file doesn't have it. It is dated before the file's first trade (${day("2026-02-01")}), so the file may not have it.|10`,
    "from before the file: Replace would leave 10 of 20 units",
  );
  // A file that begins later, and a starting position dated the day it was typed: bought years ago at 8, or no cost given.
  for (const over of [{ amount: 80 }, {}]) {
    const later = asks([start("2026-05-01", { units: 10, ...over })], file);
    eq(`${later.likely}|${later.notes[0]}`, `null|Replace loses the starting position of 10 units on ${day("2026-05-01")}${over.amount ? ` for ${inr(80)}` : ""} (the file's new trades up to then: 10 units, ${inr(200)} invested) if the file doesn't have it.`, `the same 10 units, ${over.amount ? "at another cost" : "with no cost"}: said, not recommended`);
  }
  // 146,000 less 1% is 144,540, and 144,500 is less than that.
  eq([144600, 144500].map((amount) => asks([start("2024-04-01", { units: 100, amount })], FILE).likely?.answer).join(), "replace,", "a rounded cost, within 1%");
  const several = asks([start("2024-02-01", { units: 50, amount: 75000 }), { ...start("2024-04-01", { units: 30, amount: 42000 }), id: "o2" }], FILE);
  eq(several.notes[0], `Replace loses the starting position of 50 units on ${day("2024-02-01")} for ${inr(75000)} (the file's new trades up to then: 60 units, ${inr(90000)} invested) and the starting position of 30 units on ${day("2024-04-01")} for ${inr(42000)} (the file's new trades up to then: 100 units, ${inr(146000)} invested) if the file doesn't have them.`, "two starting positions, each with what the file has by its day");
  // 40 typed at another price a day after the file's 40, so it isn't sure which they are. The file has 60 + 40 by then.
  const beside40 = asks([start("2024-04-01", { units: 100 }), ev("b", "buy", "2024-03-09", { units: 40, price: 1000 })], FILE);
  ok(/up to then: 100 units/.test(beside40.notes[0]!), "a row that isn't surely another entry still counts in it");
  const part = asks([start("2024-02-01", { units: 100 })], FILE);
  eq(`${part.likely}|${part.notes[0]}`, `null|Replace loses the starting position of 100 units on ${day("2024-02-01")} (the file's new trades up to then: 60 units, ${inr(90000)} invested) if the file doesn't have it.`, "60 of 100 by then");
  // 24,000 by the end of January, without a quantity. The file has 5,000 a month since December: 10,000 by then.
  const months = ["2025-12-05", "2026-01-05", "2026-02-05", "2026-03-05"].map((date) => row("buy", date, { amount: 5000 }));
  const sum = asks([start("2026-01-31", { amount: 24000 }), ev("f", "buy", "2026-02-05", { amount: 5000 }), ev("m", "buy", "2026-03-05", { amount: 5000 })], months);
  eq(sum.notes[0], `Replace loses the starting position of ${inr(24000)} on ${day("2026-01-31")} (the file's new trades up to then: ${inr(10000)} invested) if the file doesn't have it.`, "one without a quantity is named as well");
  // Kept beside an import of January's 60. The new row of 40 can be what it stands for, or not.
  const beside = [ev("import:H:h:2024-01-10|buy|60|1500|#0", "buy", "2024-01-10", { units: 60, price: 1500 }), start("2024-04-01", { units: 40, amount: 56000 })];
  eq(asks(beside, FILE).likely, null, "beside an earlier import: not recommended");
  ok(/^Replace loses the starting position of .*up to then: 40 units, /.test(asks([beside[0]!, start("2024-04-01", { amount: 56000 })], FILE).notes[0]!), "but it is named, with the new row alone");
  // A file with only the sale of 40, which was typed as well: Add would take 40 out twice.
  const sale = asks([start("2024-01-01", { units: 100 }), ev("s", "sell", "2024-05-01", { units: 40 })], [row("sell", "2024-05-01", { units: 40, price: 10 })]);
  eq(`${sale.likely}|${sale.ifReplace.units}|${sale.ifAdd.units}`, "null|-40|20", "neither -40 nor 20 is right, so neither is recommended");
}

section("[likely] whatever Replace takes out and isn't surely in the file is named in the first note");
{
  let seed = 7;
  const upTo = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const date = (d: number): string => new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10);
  /** The entries a note names: three at most, and "N more". What it says of each, in brackets, is no name. */
  const names = (note: string | undefined): string[] => {
    const plain = (note ?? "").replace(/ \([^()]*\)/g, "").replace(/ if the file doesn't have .*| too, so Add .*/, "");
    return [...(plain.match(/the (buy|sale|starting position|adjustment|dividend)\b.*?(?=, the | and |$)/g) ?? []), ...Array<string>(Number(/ and (\d+) more$/.exec(plain)?.[1] ?? 0)).fill("more")];
  };
  let [wrong, asked, lost, long] = [0, 0, 0, 0];
  for (let n = 0; n < 1500; n++) {
    const trade = (): Pick<HoldingEvent, "date" | "units" | "price" | "amount"> => {
      const units = [10, 10, 10, 7, 25][upTo(5)]!;
      const price = 100 + upTo(4) / 2;
      return { date: date(10 + upTo(30)), ...(upTo(4) === 0 ? { amount: units * price } : { units, price }) };
    };
    const kind = (): "buy" | "sell" | "dividend" => (["buy", "buy", "buy", "sell", "dividend"] as const)[upTo(5)]!;
    const rows = Array.from({ length: 1 + upTo(8) }, () => row(kind(), "", trade()));
    const typed = Array.from({ length: 1 + upTo(6) }, (_, i): HoldingEvent => {
      const copied = rows[upTo(rows.length)]!;
      const { date: d, units, price, amount } = upTo(2) === 0 ? trade() : copied;
      const what = { date: d, ...(units === undefined ? { amount } : { units, price }) };
      return ev(`t${i}`, upTo(6) === 0 ? "opening" : upTo(12) === 0 ? "adjustment" : upTo(2) === 0 ? kind() : (copied.action as "buy"), d, what);
    });
    // Some rows came with an earlier import, and one of these was deleted since.
    const store = await freshStore([broker], [infy], []);
    const before = rows.filter(() => upTo(4) === 0);
    if (before.length > 0) await store.applyImport(planOn(store, before));
    const [gone] = store.getState().holdingEvents;
    if (gone && upTo(2) === 0) await store.deleteHoldingEvent(gone.id);
    const { holdings, holdingEvents, settings } = store.getState();
    const q = planImport(rows, ctx({ holdings: holdings.length > 0 ? holdings : [infy], events: [...holdingEvents, ...typed], deletions: settings.deletions })).holdings[0]?.mine;
    if (!q) continue;
    asked++;
    const goes = q.replacesDividends ? [...q.entries, ...q.dividends] : q.entries;
    const first = names(q.notes.find((x) => x.startsWith("Replace loses ")));
    const twice = names(q.notes.find((x) => x.endsWith(" twice.") && x.startsWith("The file has ")));
    if (first.length > 0) lost++;
    if (first.length > 4) long++;
    // Every entry is in one of the two, the first note is the first one, and with nothing to name Replace loses nothing.
    const right =
      q.likely?.answer === "replace" ? first.length === 0 && goes.length > 0 : first.length + twice.length === goes.length && (first.length === 0 || q.notes[0]!.startsWith("Replace loses "));
    const on = goes.map((e) => `${{ buy: "buy", sell: "sale", opening: "starting position", adjustment: "adjustment", dividend: "dividend", valuation: "" }[e.type]}|${day(e.date)}`);
    const real = [...first, ...twice].filter((x) => x !== "more").every((x) => on.some((o) => x.startsWith(`the ${o.split("|")[0]!}`) && x.includes(` on ${o.split("|")[1]!}`)));
    if (!right || !real) wrong++;
  }
  eq(wrong, 0, `${asked} random histories: each entry is named as one that Replace loses, or as one that Add counts twice`);
  ok(asked > 1000 && lost > 700 && long > 100, `Replace loses something in ${lost}, more than four entries in ${long}`);
}

section("[review] three notes at first, and the others when asked");
{
  // The build puts this in each screen by itself; run without it, a screen looks for it here.
  Object.assign(globalThis, { React });
  const drawn = (n: number): string => renderToStaticMarkup(React.createElement(Notes, { notes: Array.from({ length: n }, (_, i) => `note ${i + 1}`) })).replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");
  eq([3, 4, 6].map(drawn).join(" "), "|note 1|note 2|note 3| |note 1|note 2|note 3|1 more note| |note 1|note 2|note 3|3 more notes|", "3, 4 and 6 notes");
}

section("[replace] a sale typed as everything sold stays that, as the file's sale");
{
  const gold: Holding = { ...infy, id: "H", name: "Gold", ticker: "GOLD", assetClass: "gold" };
  const [bought, sold] = [row("buy", "2026-01-10", { symbol: "GOLD", amount: 1000 }), row("sell", "2026-06-12", { symbol: "GOLD", amount: 300 })];
  const typed = [ev("o", "buy", "2026-01-10", { amount: 1000 }), ev("v", "valuation", "2026-06-30", { amount: 1200 }), ev("s", "sell", "2026-06-10", { amount: 300, closes: true, note: "to a friend" })];
  const store = await freshStore([broker], [gold], typed);
  const plain = (s: PortfolioStore): string => JSON.stringify([...s.getState().holdingEvents].map((e) => ({ ...e, editedAt: undefined })).sort((a, b) => (a.id < b.id ? -1 : 1)));
  const was = plain(store);
  const value = (s: PortfolioStore): number | null => currentHoldingValue(s.getState().holdingEvents);
  const p = planOn(store, [bought, sold], { mineChoices: { H: "replace" } }).holdings[0]!;
  eq(`${p.mine!.likely?.answer}|${p.mine!.ifReplace.closed}|${p.after.closed}|${p.mine!.notes.length}`, "replace|true|true|0", "two days off at the same amount: it is that sale, and the holding stays sold");
  const res = await store.applyImport(planOn(store, [bought, sold], { mineChoices: { H: "replace" } }));
  const mine = store.getState().holdingEvents.find((e) => e.type === "sell")!;
  eq(`${mine.id.startsWith("import:")}|${mine.date}|${mine.closes}|${mine.note}`, "true|2026-06-12|true|to a friend", "the file's sale, with the mark and the note");
  eq(value(store), null, "the last value of 1,200 doesn't count again");
  eq(planOn(store, [bought, sold]).totals.duplicates, 2, "the same file again: both rows are here");

  // The same file on a second device, which has the same typed entries.
  const second = await freshStore([broker], [gold], typed);
  await second.applyImport(planOn(second, [bought, sold], { mineChoices: { H: "replace" } }));
  const data = (s: PortfolioStore): Record<string, Keyed[]> => ({ holdingEvents: s.getState().holdingEvents }) as unknown as Record<string, Keyed[]>;
  eq(planMerge(data(store), data(second)).summary.conflicts, 0, "replaced on both devices: the same records");
  const third = await freshStore([broker], [gold], []);
  await third.applyImport(planOn(third, [bought, sold]));
  eq(planMerge(data(store), data(third)).conflicts.map((c) => c.changedFields.join()).join("|"), "closes,note", "on a device without the typed sale: the mark is asked about");

  await store.undoImportBatch(res.batch!.id);
  eq(plain(store), was, "undo gives back exactly what was there");

  // Another amount: not surely that sale.
  const other = planOn(store, [bought, row("sell", "2026-06-12", { symbol: "GOLD", amount: 350 })]).holdings[0]!.mine!;
  eq(`${other.likely}|${other.ifReplace.closed}|${other.ifReplace.value}`, "null|false|1200", "Replace would open it again, so it isn't recommended");
  eq(
    other.notes[1],
    `You marked the sale of ${inr(300)} on ${day("2026-06-10")} as everything sold. Replace opens this holding again, at its last value of ${inr(1200)}. If the file has that sale, edit it after the import and choose "Everything".`,
    "the question says what happens, and how to put it right",
  );
  // Two sales of 300, two days before and after the typed one: on the wrong one the mark would hide what is still held.
  const both = planOn(store, [bought, { ...sold, date: "2026-06-08" }, sold], { mineChoices: { H: "replace" } }).holdings[0]!;
  eq(`${both.newEvents.some((e) => e.closes)}|${both.after.value}|${both.mine!.notes.some((n) => /everything sold/.test(n))}`, "false|1200|true", "two sales fit: neither is marked, and it is said that the holding opens again");
  // Typed two days after the file's last row, so Replace isn't recommended. Once chosen, it is that sale.
  const ended = planOn(store, [bought, { ...sold, date: "2026-06-08" }], { mineChoices: { H: "replace" } }).holdings[0]!;
  eq(`${ended.mine!.likely}|${ended.after.closed}|${ended.newEvents[1]!.note}`, "null|true|to a friend", "after the file's last trade: not recommended, but the marks go over");
  // The file has the sale and a purchase after it: the holding is open again whatever is answered.
  ok(!planOn(store, [bought, row("sell", "2026-06-10", { symbol: "GOLD", amount: 350 }), row("buy", "2026-07-01", { symbol: "GOLD", amount: 50 })]).holdings[0]!.mine!.notes.some((n) => /everything sold/.test(n)), "bought again since: nothing to say");
  // Sold and bought again before this file, which only has the first purchase: it is held now already.
  const again = [...typed, ev("b", "buy", "2026-07-01", { amount: 50 })];
  ok(!planImport([bought], ctx({ holdings: [gold], events: again })).holdings[0]!.mine!.notes.some((n) => /everything sold/.test(n)), "held again already: Replace opens nothing");
  // The file's sale is two days earlier than the typed one, and a purchase lies between them.
  const between = planOn(store, [bought, { ...sold, date: "2026-06-08" }, row("buy", "2026-06-09", { symbol: "GOLD", amount: 50 }), row("sell", "2026-07-01", { symbol: "GOLD", amount: 20 })]).holdings[0]!.mine!;
  eq(`${between.ifReplace.closed}|${between.likely}`, "false|null", "each typed trade is in the file, but it would be open again: not recommended");
  // A purchase added on the day of the sale is recorded after it.
  eq(planOn(store, [bought, row("buy", "2026-06-10", { symbol: "GOLD", amount: 50 })]).holdings[0]!.mine!.ifAdd.closed, false, "Add with a purchase of that day: held again");
  // Beside a purchase from an earlier import whose row now has the broker's reference.
  const old = ev("import:H:h:2026-01-10|buy|||1000#0", "buy", "2026-01-10", { amount: 1000 });
  const ref = planImport([{ ...bought, ref: "R1" }, sold], ctx({ holdings: [gold], events: [old, typed[2]!], mineChoices: { H: "replace" } })).holdings[0]!;
  eq(`${ref.alike!.ifSame.closed}|${ref.alike!.ifDifferent.closed}`, "true|true", "the other question's figures have the mark as well");
  // Sold in two parts of 200 and 100 on one day: the last one is the end.
  const parts = planOn(store, [bought, row("sell", "2026-06-10", { symbol: "GOLD", amount: 200 }), row("sell", "2026-06-10", { symbol: "GOLD", amount: 100 })], { mineChoices: { H: "replace" } }).holdings[0]!;
  eq(`${parts.after.closed}|${parts.newEvents.map((e) => `${e.amount}${e.closes ? " closes" : ""}`).join()}`, "true|1000,200,100 closes", "in two parts: marked once, on the last");
}

section("[replace] what else a typed entry says that a file never does");
{
  const linked: Holding = { ...infy, cashAccountId: "BRK", cashLinkFrom: "2023-01-01" };
  const q = (typed: HoldingEvent[], rows: CanonicalRow[]) => planImport(rows, ctx({ holdings: [linked], events: typed, mineChoices: { H: "replace" } })).holdings[0]!;
  const out = row("buy", "2024-01-10", { units: 60, price: 1500 });
  const kept = q([ev("a", "buy", "2024-01-10", { units: 60, price: 1500, cashElsewhere: true, note: "paid in cash" })], [out, FILE[1]!]);
  eq(kept.newEvents.map((e) => `${e.units} ${e.cashElsewhere} ${e.note}`).join("|"), "60 true paid in cash|40 undefined Imported", "money that is on record elsewhere stays there, and the note is kept: on that trade alone");
  ok(!kept.mine!.notes.some((n) => /marked/.test(n)), "so there is nothing to say about the mark");
  // 60 at 1,400 typed on the day of the file's 60 at 1,500: not recommended, but no other row can be it.
  const other = q([ev("a", "buy", "2024-01-10", { units: 60, price: 1400, cashElsewhere: true })], [out, FILE[1]!]);
  eq(`${other.mine!.likely}|${other.newEvents.map((e) => e.cashElsewhere).join()}`, "null|true,", "another price on the very day: the mark goes over once Replace is chosen");
  // 60 at 1,400 three days later: another buy, for all the app knows. Then the file's row moves its money.
  const apart = q([ev("a", "buy", "2024-01-13", { units: 60, price: 1400, cashElsewhere: true })], [out, FILE[1]!]);
  eq(`${apart.newEvents.some((e) => e.cashElsewhere)}|${apart.mine!.notes.some((n) => /^You marked the buy of 60 units .* Replace drops that mark: if the file has it, its row moves the money/.test(n))}`, "false|true", "another price on another day: the mark is lost, and said");
  ok(!asks([ev("a", "buy", "2024-01-13", { units: 60, price: 1400, cashElsewhere: true })], [out, FILE[1]!]).notes.some((n) => /^You marked/.test(n)), "with no linked account no money moves, so nothing is said");
  ok(!q([ev("a", "buy", "2024-01-13", { units: 60, price: 1400, fee: 25 })], [out, FILE[1]!]).mine!.notes.some((n) => /in fees/.test(n)), "nor of its fee, when it isn't surely that row");
  const parts = q([ev("a", "buy", "2024-01-10", { units: 60, cashElsewhere: true })], [row("buy", "2024-01-10", { units: 25, price: 1500 }), row("buy", "2024-01-10", { units: 35, price: 1500 })]);
  eq(parts.newEvents.map((e) => e.cashElsewhere).join(), "true,true", "in two parts: neither moves money");
  const settled = q([ev("s", "sell", "2024-01-10", { amount: 500, closes: true, txnId: "t", received: { amount: 6, currency: "USD", rate: 0.012 } })], [row("sell", "2024-01-11", { amount: 500 })]);
  eq(`${settled.newEvents[0]!.txnId}|${settled.newEvents[0]!.received?.amount}|${settled.mine!.notes.some((n) => /settled this deposit/.test(n))}`, "t|6|false", "the account entry a sale was paid as stays its own");
  const split = q([ev("s", "sell", "2024-01-10", { amount: 500, closes: true, txnId: "t" })], [row("sell", "2024-01-10", { amount: 200 }), row("sell", "2024-01-10", { amount: 300 })]);
  eq(`${split.newEvents.some((e) => e.txnId)}|${split.mine!.likely}|${split.mine!.notes.some((n) => /settled this deposit/.test(n))}`, "false|null|true", "but not of two rows: one of them would move its money again");
  // 500 were paid into the linked account when the deposit was settled, and Replace pays the file's 500 on top.
  const paid = (cashAccountId?: string) => {
    const linked: Holding = { ...infy, ...(cashAccountId ? { cashAccountId, cashLinkFrom: "2023-01-01" } : {}) };
    return planImport([row("sell", "2024-01-10", { amount: 200 }), row("sell", "2024-01-10", { amount: 300 })], ctx({ holdings: [linked], events: [ev("s", "sell", "2024-01-10", { amount: 500, txnId: "t" })] })).holdings[0]!.mine!.notes[1];
  };
  const stays = `You settled this deposit with the sale of ${inr(500)} on ${formatDate("2024-01-10")}. Replace takes it out, and the entry it paid into your account stays, as when you delete the sale by hand.`;
  eq(paid(), stays, "right after what is lost: the entry it paid stays");
  eq(paid("BK"), `${stays} If the file has that sale, its row pays into the linked account a second time. See the balances above.`, "and with a linked account the money is there twice, said too");
  // A fee of 25 that the file doesn't have: not made up on its row, but said.
  const fee = q([ev("a", "buy", "2024-01-10", { units: 60, price: 1500, fee: 25 })], [out]);
  eq(`${fee.after.invested}|${fee.mine!.notes.join()}`, `90000|You typed ${inr(25)} in fees that the file's rows don't have. Replace leaves them out.`, "fees the file doesn't have are said");
  eq(q([ev("a", "buy", "2024-01-10", { units: 60, price: 1500, fee: 25 })], [{ ...out, fee: 20 }]).mine!.notes.length, 0, "with a fee of its own there is nothing to say");
  const add = planImport([out], ctx({ holdings: [linked], events: [ev("a", "buy", "2024-01-10", { units: 60, cashElsewhere: true })], mineChoices: { H: "add" } })).holdings[0]!;
  eq(add.newEvents[0]!.cashElsewhere, undefined, "added beside it, the file's row is as the file has it");
}

const COLS = { date: "Date", action: "Type", symbol: "Symbol", units: "Qty", price: "Price", amount: "Amount" };
const ACTIONS: ActionMap = { buy: "buy", sell: "sell", "cancel buy": "cancel-buy", "cancel sell": "cancel-sell" };
const read = (lines: string): ReturnType<typeof toCanonicalRows> => toCanonicalRows(parseCsvTable(`Date,Type,Symbol,Qty,Price,Amount\n${lines}`), COLS, ACTIONS, { dayFirst: true });

section("[cancelled] BUG-43: a reversed buy and the buy it cancels are both left out");
{
  const r = read("10/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n12/01/2023,Buy,ABC,5,10,50\n");
  eq(r.rows.map((x) => x.units).join(","), "5", "only the buy of 5 is left");
  eq(r.skippedRows.map((s) => `${s.row}: ${s.reason}`).join("; "), "1: this purchase is cancelled by row 2, so both are left out; 2: cancels the purchase in row 1, so both are left out", "both are listed, each naming the other");
  const p = planImport(r.rows, ctx({ voided: r.voided })).holdings[0]!;
  eq(`${p.after.units}|${p.after.invested}`, "5|50", "the cancelled purchase adds 0");
  const alone = read("10/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n");
  eq(planImport(alone.rows, ctx({ voided: alone.voided })).holdings.length, 0, "a file with nothing else creates no empty holding");
}

section("[cancelled] what matches, and what doesn't");
{
  const kept = (lines: string): string => read(lines).rows.map((x) => `${x.row}`).join(",");
  eq(kept("10/01/2023,Cancel Buy,ABC,100,10,1000\n09/01/2023,Buy,ABC,100,10,-1000\n"), "", "by its action's words, in a file that runs newest first");
  eq(kept("09/01/2023,Sell,ABC,100,10,1000\n11/01/2023,Cancel Sell,ABC,100,10,1000\n10/01/2023,Buy,ABC,100,10,1000\n"), "3", "a cancelled sale takes the sale out, not the buy");
  eq(kept("12/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n"), "1", "a later buy isn't what it cancels");
  eq(kept("10/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-60,10,-600\n"), "1", "another quantity isn't either");
  eq(kept("10/01/2023,Buy,XYZ,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n"), "1", "nor another security");
  eq(kept("10/01/2023,Buy,ABC,100,20,2000\n11/01/2023,Buy,ABC,-100,10,-1000\n"), "1", "nor another amount");
  // The two buys are the same. The later one is cancelled, once.
  eq(kept("10/01/2023,Buy,ABC,100,10,1000\n12/01/2023,Buy,ABC,100,10,1000\n13/01/2023,Buy,ABC,-100,10,-1000\n"), "1", "of two alike, the latest before it goes");
  eq(kept("10/01/2023,Buy,ABC,100,10,1000\n13/01/2023,Buy,ABC,-100,10,-1000\n14/01/2023,Buy,ABC,-100,10,-1000\n"), "", "one buy can only be cancelled once");
  const twice = read("10/01/2023,Buy,ABC,100,10,1000\n13/01/2023,Buy,ABC,-100,10,-1000\n14/01/2023,Buy,ABC,-100,10,-1000\n");
  ok(/^a cancelled purchase, but no earlier purchase/.test(twice.skippedRows[2]!.reason), "the second one is skipped, saying that nothing matches");

  eq(guessAction("Cancel Buy"), "cancel-buy", "\"Cancel Buy\"");
  eq(guessAction("Redemption Reversal"), "cancel-sell", "\"Redemption Reversal\"");
  eq(guessAction("Purchase Rejected"), "ignore", "a rejected order never happened");
  eq(guessAction("Purchase Rejected", { negative: true }), "cancel-buy", "unless its figures are below 0: then it takes one back");
  eq(guessAction("Cancelled"), "ignore", "and one that says neither side is ignored");
  eq(guessAction("Dividend Yield Fund Purchase"), "buy", "a purchase stays a purchase");
}

section("[cancelled] what an earlier import saved for it is taken out, and undo brings it back");
{
  const store = await freshStore([broker], [], []);
  // First file: the buy alone. Later file: the same buy, its reversal, and one more.
  const first = read("10/01/2023,Buy,ABC,100,10,1000\n");
  await store.applyImport(planOn(store, first.rows, { voided: first.voided }));
  const later = read("10/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n12/01/2023,Buy,ABC,5,10,50\n");
  // And what the import saved for the reversal before the fix: a buy of 1,000 without units.
  const h = store.getState().holdings[0]!;
  await store.saveHoldingEvent({ id: `import:${h.id}:h:2023-01-11|buy|||1000#0`, holdingId: h.id, date: "2023-01-11", type: "buy", amount: 1000, note: "Imported" });
  eq(totals(store.getState().holdingEvents), "100|2000", "before: 100 units and 2,000, as BUG-43 left it");
  const plan = planOn(store, later.rows, { voided: later.voided });
  eq(plan.holdings[0]!.voided.length, 2, "both are named on the card");
  eq(plan.holdings[0]!.mine, null, "and nothing is asked: neither was typed");
  const res = await store.applyImport(plan);
  eq(totals(store.getState().holdingEvents), "5|50", "after: the 5 units and 50 of the last buy");
  await store.undoImportBatch(res.batch!.id);
  eq(totals(store.getState().holdingEvents), "100|2000", "undo: as it was");

  // A file that only cancels: nothing is added, and it can still be undone.
  const only = read("10/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n");
  const p2 = planOn(store, only.rows, { voided: only.voided });
  ok(changesSomething(p2.holdings[0]!), "it changes something");
  eq(p2.holdings[0]!.warnings.length, 0, "they are taken out, so there is nothing left to say about them");
  const res2 = await store.applyImport(p2);
  eq(`${res2.events}|${res2.removed}|${res2.batch !== null}`, "0|2|true", "0 added, 2 taken out, with an undo record");
  await store.undoImportBatch(res2.batch!.id);
  eq(totals(store.getState().holdingEvents), "100|2000", "undo: as it was");
  // Two identical buys, one imported before, one of them cancelled: the imported one stays.
  const store2 = await freshStore([broker], [], []);
  await store2.applyImport(planOn(store2, first.rows));
  const two = read("10/01/2023,Buy,ABC,100,10,1000\n10/01/2023,Buy,ABC,100,10,1000\n11/01/2023,Buy,ABC,-100,10,-1000\n");
  const p3 = planOn(store2, two.rows, { voided: two.voided }).holdings[0]!;
  eq(`${p3.duplicates}|${p3.newEvents.length}|${p3.removedEventIds.length}`, "1|0|0", "one of two alike is cancelled: the one already saved stays");
  // A typed buy that was said to be the file's row, which the file now shows as cancelled.
  const row0 = store2.getState().holdingEvents[0]!.id;
  const p4 = planImport(only.rows, ctx({ holdings: [{ ...store2.getState().holdings[0]! }], events: [ev("mine", "buy", "2023-01-10", { holdingId: store2.getState().holdings[0]!.id, units: 100, price: 10, importedAs: [row0] })], voided: only.voided })).holdings[0]!;
  eq(`${p4.removedEventIds.length}|${p4.warnings.join()}`, `0|A row the file shows as cancelled is an entry you typed (buy on ${formatDate("2023-01-10")}). It stays: delete it in the holding if it was never carried out.`, "the typed one stays, and the card says so");
}

section("[currency] BUG-45: rows in another currency than the holding are skipped, with the reason");
{
  const rows = [
    row("buy", "2024-01-10", { units: 10, price: 100, currency: "USD", row: 1 }),
    row("buy", "2024-01-10", { units: 10, price: 100, currency: "INR", row: 2 }),
    row("buy", "2024-01-11", { units: 1, price: 100, row: 3 }),
  ];
  const plan = planImport(rows, ctx({ holdings: [infy] }));
  const p = plan.holdings[0]!;
  eq(`${p.after.units}|${p.after.invested}`, "11|1100", "the INR row and the one with no currency: 11 units and 1,100");
  eq(plan.skippedRows.map((s) => `${s.row}: ${s.reason}`).join(), "1: in USD, and Infosys is in INR: amounts aren't converted", "the USD row is skipped, with the reason");
  // The ids an older version gave these rows: the USD one took #0. They stay, or the same file
  // would add the INR row a second time.
  eq(p.newEvents[0]!.id, "import:H:h:2024-01-10|buy|10|100|#1", "the other rows keep the ids an earlier import gave them");
  const stored = planImport(rows, ctx({ holdings: [infy], events: [ev("import:H:h:2024-01-10|buy|10|100|#0", "buy", "2024-01-10", { units: 10, price: 100 })] }));
  ok(/An earlier import stored this row as INR/.test(stored.skippedRows[0]!.reason), "a row an earlier import stored as INR is pointed out");
}

section("[currency] BUG-85: a new holding is never saved in a currency nobody chose");
{
  const bare = planImport(FILE, ctx({ defaultCurrency: null }));
  eq(`${bare.holdings[0]!.currency}|${bare.holdings[0]!.open.join()}`, "null|currency", "neither the file nor the account says it: it asks");
  eq(whatIsMissing(bare), "To import, choose the currency.", "and the review says so");
  const store = await freshStore([broker], [], []);
  let refused = "";
  await store.applyImport(bare).catch((e: Error) => (refused = e.message));
  ok(refused !== "" && store.getState().holdings.length === 0, "the store refuses it");
  eq(planImport(FILE, ctx({ defaultCurrency: "AED" })).holdings[0]!.draft!.currency, "AED", "chosen: saved in it");
  const stated = planImport(FILE.map((r) => ({ ...r, currency: "USD" })), ctx({ defaultCurrency: null })).holdings[0]!;
  eq(`${stated.currency}|${stated.open.length}|${stated.currencyFromDefault}`, "USD|0|false", "stated by the file: nothing to ask");

  const mixed = [
    row("buy", "2024-01-10", { units: 2, price: 100, currency: "USD", row: 1 }),
    row("buy", "2024-01-11", { units: 3, price: 8000, currency: "INR", row: 2 }),
    row("buy", "2024-01-12", { units: 4, price: 100, row: 3 }),
  ];
  const usd = planImport(mixed, ctx({ currencyChoices: { "new:INFY": "USD" } }));
  eq(`${usd.holdings[0]!.draft!.currency}|${usd.holdings[0]!.after.units}|${usd.holdings[0]!.after.invested}`, "USD|2|200", "USD chosen: only the USD row, 2 units and 200");
  eq(usd.skippedRows.map((s) => s.row).join(), "2,3", "the INR row and the one that doesn't say are skipped");
  eq(planImport(mixed, ctx({ currencyChoices: { "new:INFY": "EUR" } })).holdings[0]!.currency, null, "a currency the file doesn't have isn't an answer");
}

section("[review] BUG-69: figures per holding, and rows that don't add up");
{
  // INFY-EQ 60 at 1,500 = 90,000 and INFY-BE 40 at 1,400 = 56,000, both into one holding.
  const rows = [row("buy", "2024-01-10", { symbol: "INFY-EQ", units: 60, price: 1500 }), row("buy", "2024-03-10", { symbol: "INFY-BE", units: 40, price: 1400 })];
  const plan = planImport(rows, ctx({ holdings: [infy], matchOverrides: { "INFY-EQ": "H", "INFY-BE": "H" } }));
  eq(plan.holdings.length, 1, "one card for the holding");
  const p = plan.holdings[0]!;
  eq(`${p.symbols.join("+")}|${p.after.units}|${p.after.invested}|${p.from}|${p.to}`, "INFY-EQ+INFY-BE|100|146000|2024-01-10|2024-03-10", "100 units and 146,000 from both");

  const warn = (r: Partial<CanonicalRow>, over: Partial<ImportContext> = {}): string => planImport([row("buy", "2024-01-10", r)], ctx(over)).holdings[0]!.warnings.join(" ");
  // 60 x 1,500 = 90,000. 3% of it is 2,700, so 92,700 passes and 92,800 doesn't.
  eq(warn({ units: 60, price: 1500, amount: 92700 }), "", "3% off: nothing said");
  eq(warn({ units: 60, price: 1500, amount: 92800 }), `A row's quantity times price is not its amount (${formatDate("2024-01-10")}: ${inr(90000)} against ${inr(92800)}). Quantity times price is used: check the columns.`, "more: named, with both figures");
  // 1 x 100 with a fee of 20: the amount is 120 on a buy.
  eq(warn({ units: 1, price: 100, fee: 20, amount: 120 }), "", "the fee explains the difference");
  ok(/disagrees with its amount.*The amount is used/.test(warn({ units: 100, price: 98.5, amount: 98.5 })), "over 3 times apart: the amount is used, said");

  const held = { holdings: [infy], events: [ev("import:H:x#0", "buy", "2023-01-01", { units: 100, price: 10 })] };
  const sale = planImport([row("sell", "2024-04-10", { amount: 5000 })], ctx(held)).holdings[0]!;
  eq(sale.after.units, 100, "a sale without a quantity leaves the units");
  ok(sale.warnings.some((w) => w.startsWith("A sale has an amount but no quantity")), "and is named");
  eq(planImport([row("sell", "2024-04-10", { amount: 5000 })], ctx({ holdings: [infy], events: [ev("import:H:x#0", "buy", "2023-01-01", { amount: 9000 })] })).holdings[0]!.warnings.length, 0, "in a holding tracked by money alone that is normal");
}

section("[review] the value on the card");
{
  const value = ev("v1", "valuation", "2024-05-01", { amount: 12000, createdAt: "2024-05-01T10:00:00.000Z" });
  const held = [ev("import:H:x#0", "buy", "2024-01-01", { units: 100, price: 100 }), value];
  const sold = planImport([row("sell", "2024-06-01", { units: 100, price: 130 })], ctx({ holdings: [infy], events: held })).holdings[0]!;
  eq(`${sold.before.value} to ${sold.after.value}, ${sold.after.closed}`, "12000 to null, true", "the file sells all of it: nothing held after, so the card shows 0 and not \"not known\"");
  eq(sold.warnings.length, 0, "and no value to enter after");
  const part = planImport([row("sell", "2024-06-01", { units: 40, price: 130 })], ctx({ holdings: [infy], events: held })).holdings[0]!;
  eq(`${part.after.value}, ${part.after.closed}`, "null, false", "part of it sold: the typed value is for all 100 units, so it isn't known");
  const earlier = planImport([row("sell", "2024-02-01", { units: 40, price: 130 })], ctx({ holdings: [infy], events: held })).holdings[0]!;
  ok(earlier.after.value === null && earlier.warnings.some((w) => /The value already entered won't count/.test(w)), "a sale dated before the value: the card says why it doesn't count any more");
  const again = planImport([row("buy", "2024-02-01", { units: 5, price: 130 })], ctx({ holdings: [infy], events: [...held, ev("import:H:s#0", "sell", "2024-03-01", { units: 100, price: 130 })] })).holdings[0]!;
  eq(again.warnings.length, 0, "after selling out the old value already didn't count, so nothing is said about it");
}

section("[review] a holding left out isn't written");
{
  const store = await freshStore([broker], [infy], [ev("b1", "buy", "2024-04-01", { units: 100, price: 1460 })]);
  const plan = planOn(store, [...FILE, row("buy", "2024-02-10", { symbol: "XYZ", units: 10, price: 100 })]);
  const chosen = withoutHoldings(plan, new Set(["H"]));
  eq(`${chosen.totals.newEvents}|${chosen.totals.newHoldings}|${whatIsMissing(chosen)}`, "1|1|null", "without Infosys: 1 trade, 1 new holding, and its question is gone");
  await store.applyImport(chosen);
  eq(totals(store.getState().holdingEvents.filter((e) => e.holdingId === "H")), "100|146000", "Infosys is as it was");
  eq(store.getState().holdings.map((h) => h.name).sort().join(), "Infosys,XYZ", "and XYZ was added");
  eq(planOn(store, FILE).holdings[0]!.key, plan.holdings[0]!.key, "a card's key stays the same when the plan is worked out again");
  eq(planOn(store, [row("buy", "2024-02-10", { symbol: "new one", units: 1, price: 1 })]).holdings[0]!.key, "new:NEW ONE", "also for a holding that doesn't exist yet");
}

section("[balances] BUG-92: the review names every balance the trades move, and it is what the store then has");
{
  // The bank holds 100,000. A buy of 100 at 100 = 10,000 with a fee of 50 takes it to 89,950.
  const bank: Account = { id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2024-01-01" };
  const linked: Holding = { ...infy, cashAccountId: "BANK", cashLinkFrom: "2024-02-01" };
  // Typed on 1 Mar: 50 at 100 = 5,000 out of the bank, which stands at 95,000.
  const typed = ev("b1", "buy", "2024-03-01", { units: 50, price: 100 });
  const store = await freshStore([bank, broker], [linked], [typed]);
  const rows = [row("buy", "2024-03-05", { units: 100, price: 100, fee: 50 }), row("buy", "2024-01-05", { units: 1, price: 999 })];
  for (const [choice, want] of [
    // Added: 95,000 - 10,050 = 84,950. Replaced: the 5,000 comes back too, 89,950. The buy of
    // 5 Jan is before the link and moves nothing either way.
    ["add", 84950],
    ["replace", 89950],
  ] as const) {
    const state = store.getState();
    const plan = planOn(store, rows, { mineChoices: { H: choice } });
    const effect = importEffect(state, afterHoldingsImport(state, plan, NOW), TODAY);
    eq(effect.moves.map((m) => `${m.account.name}: ${m.before} to ${m.after}`).join(), `Savings: 95000 to ${want}`, `${choice}: the bank by name, 95,000 to ${want.toLocaleString("en-US")}`);
    const res = await store.applyImport(plan);
    eq(scanBalances(store.getState(), TODAY).balances.get("BANK"), want, "and the balance after the import is that");
    await store.undoImportBatch(res.batch!.id);
    eq(scanBalances(store.getState(), TODAY).balances.get("BANK"), 95000, "undo: 95,000 again");
  }
  const outside = importEffect(store.getState(), afterHoldingsImport(store.getState(), planOn(store, [row("buy", "2024-01-05", { symbol: "XYZ", units: 1, price: 999 })]), NOW), TODAY);
  eq(outside.moves.length, 0, "a new holding has no link, so it moves no balance");
}

section("[balances] an automatic payout the import stops is said");
{
  // 50,000 deposited on 1 Jan 2024 at 7% a year, compounded yearly, maturing on 1 Jan 2025
  // (366 days, so 7% and a little): the app pays about 53,510 into the bank by itself.
  const bank: Account = { id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2023-01-01" };
  const fd: Holding = { id: "H", name: "Deposit", personId: "p1", accountId: "BANK", assetClass: "debt", currency: "INR", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "annually", maturityDate: "2025-01-01" }, cashAccountId: "BANK", cashLinkFrom: "2024-01-01", autoPayout: {} };
  const store = await freshStore([bank], [fd], [ev("o1", "opening", "2024-01-01", { amount: 50000 })]);
  const state = store.getState();
  const paid = cashMovements(state.holdings, state.holdingEvents, state.accounts, TODAY).find((m) => m.amount > 0)!.amount;
  near(paid, 53510, 0.001, "the payout is about 53,510");
  const plan = planImport([{ action: "buy", date: "2025-02-01", symbol: "Deposit", amount: 1000 }], ctx({ targetAccountId: "BANK", holdings: state.holdings, events: state.holdingEvents, mineChoices: { H: "add" } }));
  const after = afterHoldingsImport(state, plan, NOW);
  // Paid out, it is worth 0. With the payout stopped it counts again: 53,510 and the new 1,000,
  // which came after it matured and earns nothing.
  const card = planImport([{ action: "buy", date: "2025-02-01", symbol: "Deposit", amount: 1000 }], ctx({ targetAccountId: "BANK", holdings: state.holdings, events: state.holdingEvents, accounts: state.accounts, mineChoices: { H: "add" } })).holdings[0]!;
  eq(`${card.before.closed}|${card.before.value}|${card.after.closed}`, "true|null|false", "the card: nothing held before, as it was paid out");
  near(card.after.value!, paid + 1000, 1e-9, "and the deposit and the 1,000 after");
  // 100,000 - 50,000 + the payout, to 100,000 - 50,000 - 1,000 = 49,000.
  const effect = importEffect(state, after, TODAY);
  near(effect.moves[0]!.before!, 50000 + paid, 1e-9, "the bank before: 50,000 and the payout");
  near(effect.moves[0]!.after, 49000, 1e-9, "after: 49,000");
  const [said, ...more] = payoutsStopped(state, after, plan, TODAY);
  eq(
    said,
    `Deposit: the app counts ${inr(paid)} as paid into Savings at maturity (${formatDate("2025-01-01")}). This import stops that, as the file puts money in on or after ${formatDate("2025-01-01")}. Record the payout yourself as a sale when it arrives.`,
    "it is said, with the amount, the account and the reason",
  );
  eq(more.length, 0, "once");
  const stops = (r: CanonicalRow): string[] => {
    const p = planImport([{ ...r, symbol: "Deposit" }], ctx({ targetAccountId: "BANK", holdings: state.holdings, events: state.holdingEvents, mineChoices: { H: "add" } }));
    return payoutsStopped(state, afterHoldingsImport(state, p, NOW), p, TODAY);
  };
  eq(stops(row("buy", "2024-06-01", { amount: 1000 })).length, 0, "more put in before it matures doesn't stop it: nothing said");
  // Interest paid out: the app no longer knows what a compounding deposit is worth.
  ok(/its value on that day can't be worked out any more/.test(stops(row("dividend", "2024-06-01", { amount: 10 }))[0] ?? ""), "interest paid out does: said, with its own reason");

  // A bond that pays 10,000 in 2027, and the file sells it out before.
  const bond: Holding = { ...infy, name: "Bond", ticker: "BOND", assetClass: "debt", maturityDate: "2027-12-01", autoPayout: { amount: 10000 }, cashAccountId: "BANK", cashLinkFrom: "2024-01-01" };
  const s2 = { ...state, holdings: [bond], holdingEvents: [ev("import:H:y#0", "buy", "2024-03-01", { units: 10, price: 960 })] };
  const sold = planImport([{ action: "sell", date: "2026-05-01", symbol: "BOND", units: 10, price: 980 }], ctx({ holdings: s2.holdings, events: s2.holdingEvents }));
  ok(/^Bond: the app would pay .* into Savings at maturity .* it is sold or settled\.$/.test(payoutsStopped(s2, afterHoldingsImport(s2, sold, NOW), sold, TODAY)[0] ?? ""), "a payout still to come is said too, before its day");
}

section("[review] a typed entry in words");
{
  eq(entryText(ev("a", "buy", "2024-04-01", { units: 100, price: 1460, note: "my shares" }), "INR"), `Buy, ${formatDate("2024-04-01")}: 100 units at ${inr(1460)} = ${inr(146000)}, note "my shares"`, "a buy: date, units, price, amount and its note");
  eq(entryText(ev("a", "opening", "2024-04-01", { units: 1 }), "INR"), `Starting position, ${formatDate("2024-04-01")}: 1 unit, cost not known`, "an opening without a cost");
  eq(entryText(ev("a", "opening", "2024-04-01", { amount: 500000 }), "INR"), `Starting position, ${formatDate("2024-04-01")}: cost ${inr(500000)}`, "an opening without units");
}

// --- units at no cost, reinvested dividends, fees, brokers' words -----------------------------

/** The file read with the app's own guesses for what each action means, as the review does. */
const guessed = (csv: string, more: Partial<Parameters<typeof toCanonicalRows>[1]> = {}): ReturnType<typeof toCanonicalRows> => {
  const table = parseCsvTable(csv);
  const actions: ActionMap = {};
  for (const x of table.rows) {
    const g = guessAction(x.Type ?? "", { units: (x.Qty ?? "") !== "" });
    if (g) actions[(x.Type ?? "").toLowerCase()] = g;
  }
  return toCanonicalRows(table, { ...COLS, ...more }, actions, { dayFirst: true });
};
const HEAD = "Date,Type,Symbol,Qty,Price,Amount";
const only = (rows: CanonicalRow[], over: Partial<ImportContext> = {}): ImportPlan["holdings"][number] => planImport(rows, ctx(over)).holdings[0]!;

section("[no cost] BUG-46: a split and bonus shares add units, and no cost");
{
  // 100 at 10 = 1,000. A 5 for 2 split adds 150: 250 units, still 1,000, so 4 a unit.
  const split = guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n10/06/2024,Stock Split,ABC,150,,\n`);
  const p = only(split.rows);
  eq(`${p.after.units}|${p.after.invested}`, "250|1000", "250 units, cost 1,000");
  near(holdingFigures(p.newEvents).averageBuyPrice!, 4, 1e-9, "4 a unit");
  eq(p.warnings.length, 0, "and no word about a missing price: nothing is missing");
  eq(entryText({ ...p.newEvents[1]!, note: undefined }, "INR"), `Buy, ${formatDate("2024-06-10")}: 150 units at no cost`, "said as units at no cost, not as an unknown cost");
  // Then all 250 sold at 6 = 1,500, which cost 1,000: a gain of 500.
  const sold = only([...split.rows, row("sell", "2024-07-01", { symbol: "ABC", units: 250, price: 6 })]);
  eq(`${sold.after.closed}|${holdingPnl(sold.newEvents).absoluteGain}`, "true|500", "all 250 sold at 6: closed, with a gain of 500");
  // The value a broker writes on a bonus row is not what was paid.
  eq(only(guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n10/06/2024,Bonus Issue,ABC,10,12,120\n`).rows).after.invested, 1000, "a bonus with a price in the file still costs nothing");
  const ratio = guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n10/06/2024,Split 5:2,ABC,,,\n`);
  eq(ratio.rows.length, 1, "a split with a ratio only is not guessed at");
  ok(/without the number of units it added.*work the units out/.test(ratio.skippedRows[0]!.reason), "it is listed, with what to do");
  // A reverse split as two rows: 100 taken away, 10 given. Only one half of it would leave 110.
  const reverse = guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n10/06/2024,Reverse Split,ABC,-100,,\n10/06/2024,Reverse Split,ABC,10,,\n`);
  eq(reverse.rows.length, 1, "a split that takes units away: neither half is imported");
  eq(reverse.skippedRows.filter((x) => /takes units away/.test(x.reason)).length, 2, "and both rows say why");
}

section("[no cost] BUG-46: a reinvested dividend is the income and the buy");
{
  // 1,000 units at 10 = 10,000. A dividend of 500 buys 50 units at 10.
  const file = guessed(`${HEAD}\n10/01/2024,Buy,FND,1000,10,10000\n10/06/2024,Dividend Reinvestment,FND,50,10,500\n`);
  const p = only(file.rows);
  const pnl = holdingPnl([...p.newEvents, ev("v", "valuation", "2024-07-01", { price: 10, amount: 10500 })]);
  eq(`${p.after.units}|${pnl.invested}|${pnl.income}`, "1050|10500|500", "1,050 units, 500 of income, and 10,500 put into units");
  // Worth 1,050 x 10 = 10,500. Paid in: 10,000. So the gain is 500, all of it income.
  eq(pnl.absoluteGain, 500, "gain 500");
  const linked: Holding = { ...infy, cashAccountId: "BRK", cashLinkFrom: "2024-01-01" };
  const moved = cashMovements([linked], p.newEvents.map((e) => ({ ...e, holdingId: "H" })), [broker]);
  near(moved.reduce((n, m) => n + m.amount, 0), -10000, 1e-9, "a linked account pays 10,000 in all");
  eq(guessed(`${HEAD}\n10/06/2024,Dividend,FND,,,500\n10/06/2024,Dividend Reinvestment,FND,50,10,500\n`).rows.map((x) => x.action).join(), "dividend,buy", "with the dividend as a row of its own too, it counts once");
  const fee = guessed(`${HEAD},Fee\n10/06/2024,Dividend Reinvestment,FND,49,10,500,10\n`, { fee: "Fee" });
  eq(fee.rows.map((x) => x.fee ?? 0).join(), "0,10", "a fee is on the buy, not on both");
  ok(/no amount or price/.test(guessed(`${HEAD}\n10/06/2024,Dividend Reinvestment,FND,50,,\n`).skippedRows[0]!.reason), "one without an amount is listed, not saved as units at an unknown cost");
}

section("[fees] BUG-47: fees below 0, and an amount that holds the fee");
{
  const FEE = `${HEAD},Fee`;
  // Bought 10 at 100 with a fee of 5 = 1,005. Sold at 120 less 5 = 1,195. Gain 190.
  const both = guessed(`${FEE}\n10/01/2024,Buy,ABC,10,100,,-5\n10/02/2024,Sell,ABC,10,120,,-5\n`, { fee: "Fee" });
  const gain = holdingPnl(only(both.rows).newEvents);
  eq(`${gain.invested}|${gain.income}|${gain.absoluteGain}`, "1005|1195|190", "every fee is written below 0: cost 1,005, proceeds 1,195, gain 190");
  eq(guessed(`${FEE}\n10/01/2024,Buy,ABC,10,100,,-5\n10/02/2024,Buy,ABC,10,120,,5\n`, { fee: "Fee" }).rows.map((x) => x.fee ?? "none").join(), "none,5", "in a file with both, the one below 0 is money back: it isn't added as a fee");

  // Bonds: 10,000 x 98.83 is 100 times the amount, so the amount is the cost. 9,888 holds the fee
  // of 5: rows that can be checked say so (10 x 100 = 1,000 and the amount is 1,005).
  const inside = guessed(`${FEE}\n10/01/2024,Buy,ABC,10,100,1005,5\n11/01/2024,Buy,BND,10000,98.83,9888,5\n`, { fee: "Fee" });
  eq(holdingPnl(planImport(inside.rows, ctx()).holdings[1]!.newEvents).invested, 9888, "the amount holds the fee: 9,888, not 9,893");
  const outside = guessed(`${FEE}\n10/01/2024,Buy,ABC,10,100,1000,5\n11/01/2024,Buy,BND,10000,98.83,9883,5\n`, { fee: "Fee" });
  eq(holdingPnl(planImport(outside.rows, ctx()).holdings[1]!.newEvents).invested, 9888, "and in a file where it doesn't: 9,883 and 5");
  // Without a price there is nothing to check: 1,005 is what was paid, and 1,195 what came in.
  const noPrice = guessed(`${FEE}\n10/01/2024,Buy,ABC,10,,1005,5\n10/02/2024,Sell,ABC,10,,1195,5\n`, { fee: "Fee" });
  const np = holdingPnl(only(noPrice.rows).newEvents);
  eq(`${np.invested}|${np.income}`, "1005|1195", "no price: the amount is the money that moved, 1,005 and 1,195");
}

section("[fees] BUG-104: two fee columns are added");
{
  const csv = `${HEAD},Commission,Fees\n10/01/2024,Buy,ABC,10,100,,5,7\n`;
  eq(holdingPnl(only(guessed(csv, { fee: "Commission", fee2: "Fees" }).rows).newEvents).invested, 1012, "1,000 + 5 + 7");
  const guess = (headers: string): string => {
    const g = guessHoldingColumns(openImport("f.csv", `${headers}\n${headers.replace(/[^,]+/g, "1")}\n`) as ImportFile);
    return `${g.fee ?? "none"}|${g.fee2 ?? "none"}`;
  };
  eq(guess("Trade Date,Action,Symbol,Quantity,Price,Commission,Fees,Amount"), "Commission|Fees", "both are found");
  eq(guess("Trade Date,Action,Symbol,Quantity,Price,Brokerage,GST tax,Total charges,Amount"), "Total charges|none", "a total is taken alone: it holds the others");
}

section("[words] BUG-98: brokers' words, the sign of the quantity, and words nobody knows");
{
  const g = (v: string, has: Parameters<typeof guessAction>[1] = { units: true }): string => String(guessAction(v, has));
  eq(["Bought", "YOU BOUGHT", "SIP Purchase", "B", "Switch In", "Rights Issue"].map((v) => g(v)).join(), "buy,buy,buy,buy,buy,buy", "buys");
  eq(["Sold", "YOU SOLD", "Redemption", "S", "Switch-Out", "Buyback", "Share Buy Back"].map((v) => g(v)).join(), "sell,sell,sell,sell,sell,sell,sell", "sales, a buyback among them");
  eq(g("YOU BOUGHT SOLD CO"), "buy", "the first word decides, not the security's name after it");
  eq(g("REINVESTMENT"), "buy", "REINVESTMENT with a quantity is the purchase");
  eq(g("REINVESTMENT", { units: false }), "dividend", "and without one the dividend");
  eq(["Dividend Reinvestment", "Reinvest Dividend"].map((v) => g(v)).join(), "reinvest,reinvest", "a dividend that bought units, in one row");
  eq(["Stock Split", "Bonus", "Stock Dividend"].map((v) => g(v)).join(), "free,free,free", "units at no cost");
  eq(["IDCW Payout", "Cash Dividend", "Income Distribution cum Capital Withdrawal"].map((v) => g(v)).join(), "dividend,dividend,dividend", "dividends");
  eq(["Journal", "Transfer In", "Conversion"].map((v) => g(v)).join(), "null,null,null", "words that say neither are asked, not ignored in silence");
  eq(["Address Change", "Service Fee"].map((v) => g(v, { units: false })).join() + `,${g("Hello", { empty: true })}`, "ignore,ignore,ignore", "what is plainly no trade is ignored");
  // No column for the type: 10 bought, 4 sold, 6 left.
  const signed = toCanonicalRows(parseCsvTable("Date,Symbol,Qty,Price\n10/01/2024,ABC,10,100\n10/02/2024,ABC,-4,110\n10/03/2024,ABC,0,1\n"), { date: "Date", symbol: "Symbol", units: "Qty", price: "Price" }, {}, { dayFirst: true });
  eq(signed.rows.map((x) => `${x.action} ${x.units}`).join(), "buy 10,sell 4", "the sign of the quantity decides");
  ok(/no quantity to tell a buy from a sale/.test(signed.skippedRows[0]!.reason), "and a row without one says so");
}

// --- the same rows once ------------------------------------------------------------------------

section("[ids] BUG-86: ids made from content, and what was deleted by hand");
{
  const parts = ["BRK", "p1", "INR", "ABC"];
  const id = madeId("hold", parts);
  // Written down once: another version that made it differently would double what is imported twice.
  eq(id, "imphold-1o0e9rqkveg", "a holding's id is short, and stays the same in every version");
  eq(madeId("hold", parts, 2), `${id}-2`, "the third beside it");
  eq([["BRK", "p1", "INR", "ABD"], ["BRKp1", "", "INR", "ABC"], ["", "p1", "INR", "ABC"]].filter((p) => madeId("hold", p) === id).length, 0, "other parts, another id");
  eq([isMadeFrom(id, "hold", parts), isMadeFrom(`${id}-2`, "hold", parts), isMadeFrom(id, "acc", parts), isMadeFrom(`${id}2`, "hold", parts), isMadeFrom("H", "hold", parts)].join(), "true,true,false,false,false", "and it can be told what it was made from");
  const d = (id: string, at: string, collection = "holdingEvents"): { collection: string; id: string; at: string } => ({ collection, id, at });
  const list = [d("a", "1"), d("b", "2"), d("c", "2"), d("d", "3"), d("H", "3", "holdings"), d("t", "4", "transactions")];
  eq([...deletedByHand(list, "holdingEvents")].join(), "a", "one alone; not two at once, nor one that went with its holding, nor another list's");
  eq(deletedByHand(undefined, "holdingEvents").size, 0, "no list yet: none");
}

// Two trades of ABC and one of XYZ: 100 at 10 less 40 at 12 is 60 units; 5 at 200 is 1,000.
const TRADES = `${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n11/01/2024,Sell,ABC,40,12,480\n12/01/2024,Buy,XYZ,5,200,1000\n`;
const at = (store: PortfolioStore): string => `${store.getState().holdings.length} holdings, ${store.getState().holdingEvents.length} entries`;

section("[same rows] BUG-86: the same file on two devices, and in two tabs");
{
  const rows = guessed(TRADES).rows;
  const one = await freshStore([broker], [], []);
  const two = await freshStore([broker], [], []);
  await one.applyImport(planOn(one, rows));
  await new Promise((r) => setTimeout(r, 5)); // another time on the second device
  await two.applyImport(planOn(two, rows));
  const data = (s: PortfolioStore): Record<string, Keyed[]> => ({ holdings: s.getState().holdings, holdingEvents: s.getState().holdingEvents }) as unknown as Record<string, Keyed[]>;
  const merged = planMerge(data(one), data(two));
  eq(`${merged.summary.totalAfter}|${merged.summary.conflicts}|${merged.summary.onlyHere}|${merged.summary.onlyOther}`, "5|0|0|0", "merged: 2 holdings and 3 entries, nothing to choose");
  ok(one.getState().holdingEvents[0]!.createdAt !== two.getState().holdingEvents[0]!.createdAt, "though each has its own time");

  // Two tabs over one storage: both plans were made before either was written.
  const storage = createMemoryStorage(SCHEMA);
  const left = await createPortfolioStore(storage);
  await left.saveAccount(broker);
  const right = await createPortfolioStore(storage);
  const [a, b] = [planOn(left, rows), planOn(right, rows)];
  await left.applyImport(a);
  const again = await right.applyImport(b);
  eq(`${again.holdings}|${again.events}|${again.batch}`, "0|0|null", "the second tab writes nothing, and no undo record for it");
  eq(at(await createPortfolioStore(storage)), "2 holdings, 3 entries", "2 holdings and 3 entries");
  // The second tab's file has one more row: only that one is added to what the first wrote.
  const more = planOn(right, [...rows, row("buy", "2024-02-01", { symbol: "ABC", units: 1, price: 10, amount: 10 })], { holdings: [], events: [] });
  eq((await right.applyImport(more)).events, 1, "one more row in it: that one is added");
}

section("[same rows] BUG-86: found by its id after a rename, and another one on purpose");
{
  const store = await freshStore([broker], [], []);
  const rows = guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n`).rows;
  await store.applyImport(planOn(store, rows));
  const made = store.getState().holdings[0]!;
  eq(made.id, madeId("hold", ["BRK", "p1", "INR", "ABC"]), "its id is its account, owner, currency and symbol");
  eq(made.importSymbols?.join(), "ABC", "and it keeps the name the file used");
  // As an older copy of the app leaves it: renamed, another ticker, the kept name dropped.
  await store.saveHolding({ ...made, name: "Alpha Beta", ticker: "NSE:ALPHA", importSymbols: undefined });
  const again = planOn(store, rows);
  eq(`${again.holdings[0]!.existingHoldingId === made.id}|${again.holdings[0]!.duplicates}|${again.ambiguous.length}`, "true|1|0", "still found, by its id");
  // Moved to another account, the file names the first one still.
  const moved = planOn(store, rows, { matchOverrides: { ABC: NEW_ENTITY }, targetAccountId: "" });
  eq(moved.ambiguous.length, 1, "for no account it is asked about: another holding has the row");
  eq(moved.holdings[0]!.draft!.id, madeId("hold", ["", "p1", "INR", "ABC"]), "a separate one gets an id of its own");
  await store.applyImport(moved);
  eq(at(store), "2 holdings, 2 entries", "and is kept beside it");
}

section("[which holding] BUG-16: renamed, archived, or in another account");
{
  const rows = guessed(TRADES).rows.filter((x) => x.symbol === "ABC");
  // Renamed, with its proper ticker: found by the name the file used, though another matches by name.
  const kept: Holding = { ...infy, name: "Alpha Beta", importSymbols: ["ABC"] };
  const other: Holding = { ...infy, id: "O", name: "ABC", ticker: undefined };
  const named = planImport(rows, ctx({ holdings: [other, kept] }));
  eq(`${named.holdings[0]!.existingHoldingId}|${named.ambiguous.length}|${named.holdings[0]!.remember.length}`, "H|0|0", "the kept name comes first, and isn't kept twice");
  const byTicker = planImport([row("buy", "2024-01-10", { units: 1, price: 1 })], ctx({ holdings: [infy] })).holdings[0]!;
  eq(byTicker.remember.join(), "INFY", "matched by its ticker: the file's name for it is kept with the import");
  const own = await freshStore([broker], [infy], []);
  const wrote = await own.applyImport(planOn(own, [row("buy", "2024-01-10", { units: 1, price: 1 })]));
  eq(`${own.getState().holdings[0]!.importSymbols?.join()}|${wrote.batch!.changedHoldings?.map((c) => c.id).join()}`, "INFY|H", "written, and in the undo record");
  // Two of one name, one of them made by an import, and the person says it is a third: a number.
  const made: Holding = { ...infy, id: madeId("hold", ["BRK", "p1", "INR", "ABC"]), name: "ABC", ticker: undefined };
  eq(planImport(rows, ctx({ holdings: [made, other], matchOverrides: { ABC: NEW_ENTITY } })).holdings[0]!.draft!.id, `${made.id}-1`, "a separate one beside the one made before gets a number");
  // Archived: it isn't made a second time.
  const archived = planImport(rows, ctx({ holdings: [{ ...infy, name: "ABC", archived: true }] }));
  eq(archived.holdings[0]!.existingHoldingId, "H", "an archived holding is found by its name");
  const two = planImport(rows, ctx({ holdings: [{ ...infy, name: "ABC", archived: true }, other] })).holdings[0]!;
  eq(two.existingHoldingId, "O", "one that is tracked comes before it");
  const both = planImport(rows, ctx({ holdings: [{ ...infy, importSymbols: ["ABC"], archived: true }, other] }));
  eq(both.ambiguous[0]?.candidates.map((c) => `${c.id} ${c.archived}`).join(), "H true,O false", "unless the archived one has the kept name: then it is asked");

  // The case of BUG-16: imported into account A, and now the same file with account B chosen.
  const store = await freshStore([broker, { ...broker, id: "B2", name: "Second" }], [], []);
  await store.applyImport(planOn(store, rows));
  const id = store.getState().holdings[0]!.id;
  const asked = planOn(store, rows, { targetAccountId: "B2" });
  const q = asked.ambiguous[0]!;
  eq(`${asked.holdings.length}|${q.candidates.length}|${q.candidates[0]!.accountId}|${q.candidates[0]!.has} of ${q.rows}`, "0|1|BRK|2 of 2", "it is asked: the holding in the other account has both rows");
  // 100 bought at 10, 40 sold: 60 units, 1,000 paid in.
  eq(`${q.candidates[0]!.units}|${q.candidates[0]!.invested}`, "60|1000", "with its units and cost");
  eq(`${q.likely === id}|${q.choice}`, "true|null", "said to be likely, and not picked");
  ok(/say which holding ABC is/.test(whatIsMissing(asked) ?? ""), "the review says what is missing");
  let refused = "";
  await store.applyImport(asked).catch((e: Error) => (refused = e.message));
  ok(/Answer the questions/.test(refused), "the store refuses it unanswered");
  const same = planOn(store, rows, { targetAccountId: "B2", matchOverrides: { ABC: id } });
  eq(`${same.holdings[0]!.newEvents.length}|${same.holdings[0]!.duplicates}|${same.ambiguous[0]!.choice === id}`, "0|2|true", "the same one: nothing to add, and the answer stays on the screen");
  const apart = planOn(store, rows, { targetAccountId: "B2", matchOverrides: { ABC: NEW_ENTITY } });
  eq(`${apart.holdings[0]!.draft?.accountId}|${apart.holdings[0]!.newEvents.length}`, "B2|2", "a separate one: a new holding in the chosen account");
  eq(planOn(store, rows, { targetAccountId: "B2", matchOverrides: { ABC: SKIP_ROWS } }).holdings.length, 0, "or left out");
  // One of the rows only, as a longer file has it: still asked, and the count says how many.
  const longer = planOn(store, [...rows, row("buy", "2024-05-01", { symbol: "ABC", units: 7, price: 11, amount: 77 })], { targetAccountId: "B2" }).ambiguous[0]!;
  eq(`${longer.candidates[0]!.has} of ${longer.rows}`, "2 of 3", "a longer file: 2 of its 3 rows are there");
  // Someone else's account with the same trades (two people, one monthly plan): asked, with no word on
  // which. And once there is a holding here for it, not asked any more.
  const theirs = planOn(store, rows, { targetAccountId: "B2", targetPersonId: "p2" }).ambiguous[0]!;
  eq(`${theirs.candidates.length}|${theirs.likely}`, "1|null", "for another person: asked, and no answer is said to be likely");
  await store.applyImport(planOn(store, rows, { targetAccountId: "B2", targetPersonId: "p2", matchOverrides: { ABC: NEW_ENTITY } }));
  const month = [row("buy", "2024-08-01", { symbol: "ABC", units: 3, price: 9, amount: 27 })];
  await store.applyImport(planOn(store, month));
  const next = planOn(store, month, { targetAccountId: "B2", targetPersonId: "p2" });
  eq(`${next.ambiguous.length}|${next.holdings[0]!.newEvents.length}`, "0|1", "the next month's file goes into their own holding");
  // Rows with amounts only: 5,000 a month into a fund, which was then moved to the second account.
  const monthly = (months: string[]): CanonicalRow[] => months.map((m) => row("buy", `2024-${m}-01`, { symbol: "FUND A", amount: 5000 }));
  const fund: Holding = { ...infy, id: "F", name: "Fund A", ticker: undefined, accountId: "B2" };
  const has = monthly(["01", "02", "03"]).map((r) => ev(`import:F:h:${r.date}|buy|||5000#0`, "buy", r.date, { holdingId: "F", amount: 5000 }));
  const moved = (rows: CanonicalRow[], over: Partial<Holding> = {}): string =>
    planImport(rows, ctx({ holdings: [{ ...fund, ...over }], events: has })).ambiguous.map((a) => `${a.candidates[0]!.id} ${a.candidates[0]!.has} of ${a.rows}`).join() || "not asked";
  eq(moved(monthly(["01", "02", "03", "04"]), { name: "Other" }), "F 3 of 4", "most of the rows are there: asked, whatever it is called");
  eq(moved(monthly(["01", "02", "03", "04", "05", "06"])), "F 3 of 6", "half of them, and the same name: asked");
  eq(moved(monthly(["01", "02", "03", "04", "05", "06"]), { name: "Other" }), "not asked", "half of them under another name: the same amount goes into many funds");
  eq(moved(monthly(["01", "02", "03", "04", "05", "06"]), { name: "Other", importSymbols: ["FUND A"] }), "F 3 of 6", "renamed, but an import kept the file's name for it: asked");
  // Once answered, the file isn't asked about again: the name is kept with the account it was said for.
  const inTwo = await freshStore([broker, { ...broker, id: "B2", name: "Second" }], [fund], has);
  await inTwo.applyImport(planOn(inTwo, monthly(["01", "02", "03", "04"]), { matchOverrides: { "FUND A": "F" } }));
  eq(`${inTwo.getState().holdings[0]!.importSymbols}|${totals(inTwo.getState().holdingEvents)}`, "BRK/FUND A|null|20000", "the fourth month is added: 20,000 in all");
  const screen = { nowMs: 0, name: (c: string, id: string) => (c === "accounts" && id === "BRK" ? "Broker" : undefined) } as unknown as Parameters<typeof showValue>[3];
  eq(showValue("importSymbols", ["BRK/FUND A", "BRK.B", "X/Y"], inTwo.getState().holdings[0]!, screen), "FUND A (in files of Broker), BRK.B, X/Y", "a merge names the account, not its id");
  const nextMonth = planOn(inTwo, monthly(["05"]));
  eq(`${nextMonth.ambiguous.length}|${nextMonth.holdings[0]!.existingHoldingId}`, "0|F", "a file with only the fifth month finds it, though it is in another account");
  const elsewhere = planOn(inTwo, monthly(["05"]), { targetAccountId: "B3" });
  eq(`${elsewhere.ambiguous.length}|${elsewhere.holdings[0]!.existingHoldingId}`, "0|null", "the same name in a third account's file isn't it");
  // The same monthly dividend in another fund says nothing about which holding this is.
  const pays = planImport([row("dividend", "2024-01-10", { symbol: "NEW", amount: 100 }), row("buy", "2024-01-11", { symbol: "NEW", units: 3, price: 5 })], ctx({ holdings: [infy], events: [ev("import:H:h:2024-01-10|dividend|||100#0", "dividend", "2024-01-10", { amount: 100 })] }));
  eq(pays.ambiguous.length, 0, "one equal amount without units isn't asked about");
}

section("[same trade?] BUG-14: a column matched differently the second time");
{
  // 60 at 1,500 and 40 at 1,400: 100 units and 146,000. Then the same file without its price.
  const lines = `${HEAD}\n10/01/2024,Buy,ABC,60,1500,90000\n10/03/2024,Buy,ABC,40,1400,56000\n`;
  const withPrice = guessed(lines).rows;
  const without = guessed(lines, { price: undefined }).rows;
  const store = await freshStore([broker], [], []);
  await store.applyImport(planOn(store, withPrice));
  const id = store.getState().holdings[0]!.id;
  const asked = planOn(store, without);
  const p = asked.holdings[0]!;
  eq(`${p.open.join()}|${p.newEvents.length}|${p.alike!.pairs.length}|${p.alike!.choice}`, "alike|0|2|null", "both rows are asked about, and nothing is added or picked");
  eq(`${p.alike!.ifSame.units}|${p.alike!.ifSame.invested}`, "100|146000", "the same trades: 100 units and 146,000");
  eq(`${p.alike!.ifDifferent.units}|${p.alike!.ifDifferent.invested}`, "200|292000", "others: 200 units and 292,000");
  eq(p.alike!.likely, "same", "nothing differs in them: said to be likely");
  eq(p.alike!.pairs.map((x) => `${x.line} ${x.stored.price}`).join(), "1 1500,2 1400", "each row beside the entry it looks like");
  ok(/say if the rows of ABC are ones you have/.test(whatIsMissing(asked) ?? ""), "the review says what is missing");
  let refused = "";
  await store.applyImport(asked).catch((e: Error) => (refused = e.message));
  ok(/Answer the questions/.test(refused), "the store refuses it unanswered");

  const same = await store.applyImport(planOn(store, without, { alikeChoices: { [id]: "same" } }));
  eq(`${same.events}|${same.linked}|${same.batch!.changedEvents!.length}`, "0|2|2", "the same: no entry added, 2 stand for a row more, both in the undo record");
  eq(totals(store.getState().holdingEvents), "100|146000", "100 units and 146,000");
  const later = planOn(store, without).holdings[0]!;
  eq(`${later.alike}|${later.duplicates}|${changesSomething(later)}`, "null|2|false", "the next time it isn't asked: both rows are here already");
  eq(planOn(store, withPrice).holdings[0]!.duplicates, 2, "and neither is the first file");
  // The file has the entry's own row, and one more of 60 on that day: that one is another trade.
  const third = planOn(store, [...without, row("buy", "2024-01-10", { symbol: "ABC", units: 60, amount: 91000 })]).holdings[0]!;
  eq(`${third.alike}|${third.newEvents.length}`, "null|1", "an entry whose row is in the file isn't asked about again");

  // Answered in two tabs: the row is kept once, on one entry.
  const tab = await freshStore([broker], [], []);
  await tab.applyImport(planOn(tab, withPrice));
  const answers = planOn(tab, without, { alikeChoices: { [id]: "same" } });
  await tab.applyImport(answers);
  const secondTab = await tab.applyImport(answers);
  eq(`${secondTab.linked}|${secondTab.batch}`, "0|null", "the same answer from a second tab writes nothing");

  const apart = await freshStore([broker], [], []);
  await apart.applyImport(planOn(apart, withPrice));
  await apart.applyImport(planOn(apart, without, { alikeChoices: { [id]: "different" } }));
  eq(totals(apart.getState().holdingEvents), "200|292000", "others: both are added");
}

section("[same trade?] what is asked about, and what isn't");
{
  const held = (over: Partial<HoldingEvent>, base = "h:2024-01-10|buy|60|1500|90000"): HoldingEvent => ev(`import:H:${base}#0`, "buy", "2024-01-10", { units: 60, price: 1500, note: "Imported", ...over });
  const asks = (x: Partial<CanonicalRow>, stored: HoldingEvent[] = [held({})]) => only([row("buy", "2024-01-10", x)], { holdings: [infy], events: stored }).alike;
  eq(asks({ units: 60, price: 1510 })?.likely, "same", "the same units at a price 1 percent off: likely the same");
  eq(asks({ units: 60, price: 1700 })?.likely, null, "at another price: asked, with no word on which");
  eq(asks({ units: 60, price: 1500, ref: "R2" }, [held({}, "r:R1|2024-01-10|buy|60|1500|90000")])?.likely, null, "the broker's numbers differ: no word on which either");
  eq(asks({ units: 60, price: 1500, ref: "R1" })?.likely, "same", "only one of them has a number: likely the same");
  eq(asks({ units: 61, price: 1500 }), null, "other units and another amount: another trade");
  eq(asks({ units: 60, price: 1500 }, [held({ date: "2024-01-11" })]), null, "another day: another trade");
  eq(asks({ units: 60, price: 1500 }, [ev("typed", "buy", "2024-01-10", { units: 60, price: 1500 })]), null, "a typed one is \"replace or add\"");
  // A dividend typed by hand, 500 on 1 June. The file has it too: counted once or twice, the person says.
  const paid = row("dividend", "2024-06-01", { amount: 500 });
  const typedOne = ev("d", "dividend", "2024-06-01", { amount: 500 });
  const div = only([paid], { holdings: [infy], events: [typedOne] });
  eq(`${div.open.join()}|${div.alike!.pairs[0]!.stored.id}|${div.newEvents.length}`, "alike|d|0", "a typed dividend that the file has too is asked about");
  eq(only([paid], { holdings: [infy], events: [ev("d", "dividend", "2024-06-01", { amount: 400 })] }).alike, null, "not one of another amount");
  const own = await freshStore([broker], [infy], [typedOne]);
  await own.applyImport(planOn(own, [paid], { alikeChoices: { H: "same" } }));
  eq(`${own.getState().holdingEvents.length}|${planOn(own, [paid]).holdings[0]!.duplicates}`, "1|1", "the same: kept once, and not asked again");
  // With typed trades too, "replace or add" comes first, and says what happens to the dividend.
  const withTrades = [ev("b", "buy", "2024-02-01", { units: 5, price: 10 }), typedOne];
  const open = [row("buy", "2024-02-01", { units: 5, price: 10 }), paid];
  eq(only(open, { holdings: [infy], events: withTrades }).open.join(), "mine", "one question at a time");
  eq(only(open, { holdings: [infy], events: withTrades }).newEvents.length, 2, "until then both rows of the file count as new");
  eq(only(open, { holdings: [infy], events: withTrades, mineChoices: { H: "replace" } }).open.join(), "", "replaced: the typed dividend is out, nothing more to ask");
  const adds = only(open, { holdings: [infy], events: withTrades, mineChoices: { H: "add" } });
  eq(`${adds.open.join()}|${adds.alike!.pairs.map((x) => x.stored.id).join()}`, "alike|d", "added: then the dividend is asked about, and not the buy again");
  // A typed buy, and a file whose only buy looks like one imported before: "replace or add" doesn't
  // come up unless that is another trade, so the dividend is asked about with it.
  const typedToo = [ev("b", "buy", "2024-02-01", { units: 5, price: 10 }), typedOne, held({})];
  const numbered = [row("buy", "2024-01-10", { units: 60, price: 1500, ref: "R1" }), paid];
  const say = (over: Partial<ImportContext>): string => {
    const h = only(numbered, { holdings: [infy], events: typedToo, ...over });
    return `${h.open.join()}|${h.alike?.pairs.map((x) => x.stored.id.slice(0, 1)).join("+")}|${h.newEvents.map((e) => e.type).sort().join("+")}|${h.links.length}|${h.mine?.choice === "replace" ? h.mine.entries.length + (h.mine.replacesDividends ? h.mine.dividends.length : 0) : 0}`;
  };
  eq(say({}), "alike|i+d||0|0", "both are asked about at once");
  eq(say({ alikeChoices: { H: "same" } }), "|i+d||2|0", "the same: nothing is added, and the dividend is there once");
  eq(say({ alikeChoices: { H: "different" } }), "mine|i+d|buy+dividend|0|0", "different: then the typed trades are asked about");
  eq(say({ alikeChoices: { H: "different" }, mineChoices: { H: "add" } }), "|i+d|buy+dividend|0|0", "add: all of them count");
  eq(say({ alikeChoices: { H: "different" }, mineChoices: { H: "replace" } }), "|i+d|buy+dividend|0|2", "replace: the typed buy and dividend go");
  // Which rows look like one she has depends on "replace or add", so an answer about them waits for it.
  const mix = [held({}), ev("b", "buy", "2024-02-01", { units: 5, price: 10 })];
  const news = [row("buy", "2024-01-10", { units: 60, price: 1510 }), row("buy", "2024-02-01", { units: 5, price: 10 })];
  const early = only(news, { holdings: [infy], events: mix, alikeChoices: { H: "same" } });
  eq(`${early.open.join()}|${early.alike}|${early.links.length}`, "mine|null|0", "answered before it: not used, and not shown yet");
  const after = only(news, { holdings: [infy], events: mix, mineChoices: { H: "add" }, alikeChoices: { H: "same" } });
  eq(`${after.open.join()}|${after.alike!.pairs.length}|${after.links.length}`, "|1|1", "answered after it: the row stands for the one imported before");
  // Read as a sale last time, and as a buy now: both would be there, so it is said.
  const sold = ev("import:H:h:2024-01-10|sell|60|1500|90000#0", "sell", "2024-01-10", { units: 60, price: 1500 });
  const other = only([row("buy", "2024-01-10", { units: 60, price: 1500, amount: 90000 })], { holdings: [infy], events: [sold] });
  eq(`${other.newEvents.length}|${other.warnings.filter((w) => /here already as something else.*saved a sale, and this file says buy/.test(w)).length}`, "1|1", "a row stored with another action is named");
  eq(only([row("buy", "2024-01-10", { units: 60, price: 1500, amount: 90000 })], { holdings: [infy], events: [{ ...sold, id: "import:H:h:2024-01-10|sell|60|1501|90000#0" }] }).warnings.filter((w) => /something else/.test(w)).length, 0, "a sale of another price is another trade");
  // Two fills of 60 in the file, one stored: one pair, and the other is new.
  const fills = only([row("buy", "2024-01-10", { units: 60, price: 1500, ref: "a" }), row("buy", "2024-01-10", { units: 60, price: 1500, ref: "b" })], { holdings: [infy], events: [held({})] });
  eq(`${fills.alike!.pairs.length}|${fills.newEvents.length}`, "1|1", "an entry is paired once");
  // The file has the stored row itself too: then the other one is another trade.
  const both = only([row("buy", "2024-01-10", { units: 60, price: 1500, amount: 90000 }), row("buy", "2024-01-10", { units: 60, price: 1500, ref: "b" })], { holdings: [infy], events: [held({})] });
  eq(`${both.alike}|${both.duplicates}|${both.newEvents.length}`, "null|1|1", "one whose own row is in the file isn't paired with another");
}

section("[left out] BUG-51: a row that is here already, imported anyway");
{
  // The same purchase in two folios, but only one of them was in the first file.
  const store = await freshStore([broker], [], []);
  const rows = guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n`).rows;
  await store.applyImport(planOn(store, rows));
  const p = planOn(store, rows).holdings[0]!;
  const left = p.left[0]!;
  eq(`${p.left.length}|${left.why}|${left.line}|${left.anyway}|${left.entry.units}`, "1|known|1|false|100", "the row is listed, with its line and figures");
  const plan = planOn(store, rows, { anyway: new Set([left.id]) });
  eq(`${plan.holdings[0]!.alike}|${plan.holdings[0]!.newEvents[0]!.id.slice(-2)}|${plan.holdings[0]!.duplicates}`, "null|#1|0", "ticked: it gets the next number, and isn't asked about");
  await store.applyImport(plan);
  eq(totals(store.getState().holdingEvents), "200|2000", "200 units and 2,000");
  eq(planOn(store, rows).holdings[0]!.newEvents.length, 0, "the next import of the file adds nothing");
  eq(planOn(store, [...rows, ...rows]).holdings[0]!.newEvents.length, 0, "nor does a file with both");
  eq(planOn(store, rows, { anyway: new Set([left.id]) }).holdings[0]!.newEvents[0]!.id.slice(-2), "#2", "ticked once more: a third one, not the second again");
}

section("[left out] BUG-70: a row deleted by hand stays out, and can come back");
{
  const store = await freshStore([broker], [], []);
  const rows = guessed(TRADES).rows;
  const first = await store.applyImport(planOn(store, rows));
  const gone = store.getState().holdingEvents.find((e) => e.units === 100)!;
  await store.deleteHoldingEvent(gone.id);
  const settings = store.getState().settings;
  const again = planOn(store, rows, { deletions: settings.deletions });
  const p = again.holdings[0]!;
  eq(`${p.newEvents.length}|${p.left.map((l) => l.why).join()}|${p.duplicates}`, "0|deleted,known|1", "it isn't added again, and the review lists it");
  const back = planOn(store, rows, { deletions: settings.deletions, anyway: new Set([gone.id]) });
  await store.applyImport(back);
  ok(store.getState().holdingEvents.some((e) => e.id === gone.id), "ticked: it is back, under its own id");
  eq(deletedByHand(store.getState().settings.deletions, "holdingEvents").size, 0, "and no longer counts as deleted");
  // An undone import is several rows at once: importing it again is what one does next.
  await store.undoImportBatch(first.batch!.id);
  const redo = planOn(store, rows, { deletions: store.getState().settings.deletions });
  eq(redo.totals.newEvents + redo.totals.duplicates, 3, "after an undo the 3 rows can be imported again");
  eq(redo.holdings.flatMap((h) => h.left).filter((l) => l.why === "deleted").length, 0, "none of them counts as deleted by hand");
}

section("[left out] BUG-70: an entry that stood for a row as well, deleted by hand");
{
  const store = await freshStore([broker], [infy], []);
  await store.saveHoldingEvent({ id: "mine", holdingId: "H", type: "dividend", date: "2024-03-01", amount: 100 });
  const rows = [row("dividend", "2024-03-01", { amount: 100 })];
  await store.applyImport(planOn(store, rows, { alikeChoices: { H: "same" } }));
  await store.deleteHoldingEvent("mine");
  const again = planOn(store, rows, { deletions: store.getState().settings.deletions }).holdings[0]!;
  eq(`${again.newEvents.length}|${again.left.map((l) => l.why).join()}`, "0|deleted", "the row isn't added again either");
}

section("[left out] a holding whose only row was deleted by hand isn't made anew, empty");
{
  const store = await freshStore([broker], [], []);
  const rows = guessed(`${HEAD}\n10/01/2024,Buy,ABC,100,10,1000\n`).rows;
  await store.applyImport(planOn(store, rows));
  const [h, e] = [store.getState().holdings[0]!, store.getState().holdingEvents[0]!];
  await store.deleteHoldingEvent(e.id);
  await new Promise((r) => setTimeout(r, 5)); // two steps, at two times
  await store.deleteHolding(h.id);
  const deletions = store.getState().settings.deletions;
  const plan = planOn(store, rows, { deletions });
  eq(`${plan.totals.newHoldings}|${changesSomething(plan.holdings[0]!)}|${plan.holdings[0]!.left[0]!.why}`, "0|false|deleted", "nothing to import, and the row is listed");
  eq(afterHoldingsImport(store.getState(), plan, NOW).holdings.length, 0, "the balances don't count on one either");
  eq((await store.applyImport(plan)).holdings, 0, "no empty holding is written");
  await store.applyImport(planOn(store, rows, { deletions, anyway: new Set([e.id]) }));
  eq(at(store), "1 holdings, 1 entries", "brought back: the holding comes with it");
}

section("[write] against storage, not this tab's memory");
{
  const rows = guessed(TRADES).rows;
  const storage = createMemoryStorage(SCHEMA);
  const here = await createPortfolioStore(storage);
  await here.saveAccount(broker);
  await here.applyImport(planOn(here, rows));
  const plan = planOn(here, [...rows, row("buy", "2024-06-01", { symbol: "ABC", units: 1, price: 1 }), row("buy", "2024-06-01", { symbol: "XYZ", units: 1, price: 1 })]);
  const abc = here.getState().holdings.find((h) => h.name === "ABC")!;
  // Another tab deletes ABC while the review is open here.
  const there = await createPortfolioStore(storage);
  await there.deleteHolding(abc.id);
  const res = await here.applyImport(plan);
  eq(res.events, 1, "only the row of the holding that is still there is written");
  const seen = (await createPortfolioStore(storage)).getState();
  eq(seen.holdingEvents.filter((e) => e.holdingId === abc.id).length, 0, "and none for the deleted one");
  ok(!here.getState().holdings.some((h) => h.id === abc.id), "this tab shows it as gone too");
}

done();
