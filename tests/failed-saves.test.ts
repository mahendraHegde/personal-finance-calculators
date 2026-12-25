// A save that fails is said, with its reason, and can be done again without anything twice; a save
// that worked is never called failed (BUG-33). The windows themselves were tried in a browser: here is
// what they rest on.

import { readdirSync, readFileSync } from "node:fs";
import { openIndexedDB } from "../src/lib/storage/indexeddb-adapter";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { StorageAdapter } from "../src/lib/storage/types";
import { parseCsvTable } from "../src/lib/util/csv";
import { planTransactionImport, toCanonicalTxnRows } from "../src/features/portfolio/domain/import/transactions";
import { NO_ANSWERS, reviewedPlan } from "../src/features/portfolio/domain/import/review";
import { Collections, SCHEMA } from "../src/features/portfolio/model/schema";
import type { Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import { errorWords, failedWrite, isFailedWrite, reportFailedWrite, watchFailedWrites, type FailedWrite } from "../src/features/portfolio/state/failed-writes";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { humanError } from "../src/features/portfolio/ui/sync-readings";
import { failedText } from "../src/features/portfolio/ui/use-saving";
import { walletsUnread } from "../src/features/portfolio/ui/wallet-refresh";
import { pretendIndexedDb } from "./_fake-indexeddb";
import { done, eq, ok, section } from "./_harness";

/** A database whose writes fail while `error` is set. */
function failing(): { db: StorageAdapter; fail: (e: unknown) => void; work: () => void } {
  const db = createMemoryStorage(SCHEMA);
  const batch = db.batch.bind(db);
  let on = false;
  let error: unknown;
  db.batch = async (ops) => {
    if (on) throw error;
    return batch(ops);
  };
  // The settings are one record, put by itself.
  const settings = db.collection(Collections.settings);
  const put = settings.put.bind(settings);
  settings.put = async (row) => {
    if (on) throw error;
    return put(row);
  };
  return { db, fail: (e) => ((on = true), (error = e)), work: () => (on = false) };
}
const caught = async (p: Promise<unknown>): Promise<unknown> => p.then(() => "(it worked)", (e: unknown) => e);
const empty = (text: string): boolean => /^\s*$|\bnull\b|undefined|\[object/.test(text);

section("[33] the reason is never empty and never null");
{
  for (const e of [null, undefined, "", "  ", new Error(""), new Error("  "), new DOMException("", "AbortError"), {}, { message: null }, 0]) {
    ok(!empty(errorWords(e)), `${JSON.stringify(e) ?? "undefined"}${e instanceof Error ? ` (${e.name}, no text)` : ""}: "${errorWords(e).slice(0, 45)}..."`);
    ok(!empty(failedText(failedWrite(e))), "and in a window");
    for (const why of [e, failedWrite(e)]) ok(!empty(walletsUnread(why).problems[0]!) && !walletsUnread(why).problems[0]!.includes("()"), "and after a refresh of the wallets");
  }
  eq(walletsUnread(failedWrite(new Error("The disk is full"))).problems.join(), "what was read wasn't saved (The disk is full)", "wallets that were read, and not saved, aren't called unread");
  eq(walletsUnread(new Error("Failed to fetch")).problems.join(), "wallets couldn't be read (Failed to fetch)", "and the ones that weren't read are");
  eq(errorWords(new Error("The disk is full")), "The disk is full", "a reason there is, is the one said");
  ok(errorWords(new DOMException("closing", "InvalidStateError")).includes("reload the page"), "a page that lost its database says to reload");
  ok(humanError(failedWrite(new DOMException("The transaction was aborted", "AbortError"))).includes("aborted"), "a write that failed isn't blamed on the connection");
}

section("[33] the database: a write the browser ends says why, and leaves nothing");
{
  const factory = pretendIndexedDb();
  (globalThis as { indexedDB?: unknown }).indexedDB = factory;
  const db = await openIndexedDB("p", { version: 1, collections: [{ name: "rows" }] });
  // How each browser ends one: with no error at all, with one on the transaction, or with one on the
  // request, which the transaction gets to know of only when it ends.
  type Ending = { tx?: Error; request?: Error };
  let ending: Ending | null = null;
  const raw = (db as unknown as { db: { transaction: (...a: unknown[]) => { abort: () => void; error: unknown; onerror?: (e: unknown) => void } } }).db;
  const begin = raw.transaction.bind(raw);
  raw.transaction = (...a) => {
    const tx = begin(...a);
    if (ending && a[1] === "readwrite") {
      const how = ending;
      queueMicrotask(() => {
        if (how.request) tx.onerror?.({ target: { error: how.request } });
        tx.error = how.tx ?? null;
        tx.abort();
      });
    }
    return tx;
  };
  await db.batch([{ collection: "rows", op: "put", value: { id: "a" } }]);
  for (const [what, how, says] of [
    ["no reason given", {}, "gave no reason"],
    ["a full disk", { tx: new DOMException("The quota was exceeded", "QuotaExceededError") }, "quota"],
    ["one refused record", { request: new DOMException("Key already there", "ConstraintError") }, "Key already there"],
  ] as [string, Ending, string][]) {
    ending = how;
    const e = await caught(db.batch([{ collection: "rows", op: "put", value: { id: "b" } }]));
    ending = null;
    ok(e instanceof Error && e.message.includes(says) && !empty(errorWords(e)), `${what}: "${(e as Error).message}"`);
    eq((await db.collection("rows").getAll()).map((r) => r.id).join(), "a", "and nothing of it is stored");
  }
}

section("[33] a failed save changes nothing, here or in storage, and saving again adds one, not two");
{
  const { db, fail, work } = failing();
  const store = await createPortfolioStore(db);
  await store.saveAccount({ id: "A", name: "Rupee Bank", type: "bank", currency: "INR", personId: "shared" });
  const spent: Transaction = { id: "t1", date: "2026-12-24", type: "expense", accountId: "A", personId: "shared", amount: 250, currency: "INR", updatedAt: "" };
  fail(null);
  const e = await caught(store.saveTransaction(spent));
  ok(isFailedWrite(e) && !empty(failedText(e)), `it says so: "${failedText(e).slice(0, 60)}..."`);
  eq(store.getState().transactions.length, 0, "the entry isn't shown as if it were there");
  eq((await db.collection(Collections.transactions).getAll()).length, 0, "nor is it stored");
  work();
  await store.saveTransaction(spent);
  eq((await db.collection(Collections.transactions).getAll()).length, 1, "saved again from the same form: one entry");
}

section("[33] a holding with what it starts with: all of it, or nothing");
{
  const { db, fail, work } = failing();
  const store = await createPortfolioStore(db);
  const holding: Holding = { id: "h", name: "Index Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
  const start: HoldingEvent[] = [
    { id: "first", holdingId: "h", date: "2026-01-01", type: "opening", amount: 5000 },
    { id: "value", holdingId: "h", date: "2026-12-24", type: "valuation", amount: 7000 },
  ];
  const stored = async (): Promise<string> => `${(await db.collection(Collections.holdings).getAll()).length}|${(await db.collection(Collections.holdingEvents).getAll()).length}`;
  fail(new Error("no room"));
  eq(failedText(await caught(store.saveTogether({ holdings: [holding], holdingEvents: start }))), "Not saved: no room", "the reason");
  eq(`${store.getState().holdings.length}|${store.getState().holdingEvents.length} ${await stored()}`, "0|0 0|0", "no holding without its cost");
  work();
  await store.saveTogether({ holdings: [holding], holdingEvents: start });
  await store.saveTogether({ holdings: [holding], holdingEvents: start });
  eq(`${store.getState().holdings.length}|${store.getState().holdingEvents.length} ${await stored()}`, "1|2 1|2", "saved, even twice: one holding, its cost and its value");
  ok(store.getState().holdingEvents.every((x) => x.createdAt !== undefined), "each with the time it was recorded");
}

section("[33] a save that worked is never called failed");
{
  const { db } = failing();
  const store = await createPortfolioStore(db);
  const said = console.error;
  console.error = () => {};
  const stop = store.subscribe(() => {
    throw new Error("a screen that can't draw it");
  });
  eq(await caught(store.savePerson({ id: "p", name: "Asha" })), "(it worked)", "a screen that fails to take it in doesn't fail the save");
  stop();
  console.error = said;
  // An import is written, and then old undo records are swept: the sweep failing isn't the import's.
  await store.saveAccount({ id: "A", name: "Rupee Bank", type: "bank", currency: "INR", personId: "p" });
  const s = store.getState();
  const { rows } = toCanonicalTxnRows(parseCsvTable("Date,Note,Amount\n2026-01-05,Shop,-500\n"), { date: "Date", amount: "Amount", note: "Note" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
  const plan = planTransactionImport(rows, { defaultAccountId: "A", defaultPersonId: "p", defaultCurrency: "INR", newAccountType: "bank", accounts: s.accounts, people: s.people, categories: s.categories, transactions: s.transactions });
  const batch = db.batch.bind(db);
  const collection = db.collection.bind(db);
  let written = false;
  db.batch = async (ops) => {
    await batch(ops);
    if (ops.some((o) => o.collection === Collections.transactions)) written = true;
  };
  db.collection = ((name: string) => {
    if (written && name === Collections.importBatches) throw new Error("no more reading");
    return collection(name);
  }) as typeof db.collection;
  const res = await store.applyTransactionImport(reviewedPlan({ ...plan, filed: {} }, { ...NO_ANSWERS, count: "yes" }), { label: "january" }).catch(failedText);
  ok(written && typeof res !== "string" && res.transactions === 1, "an import that is in says it is in, whatever happens to the sweep after it");
}

section("[33] the one notice, for saves with no window to say it in");
{
  const page = new EventTarget();
  (globalThis as { window?: unknown }).window = page;
  const told: FailedWrite[] = [];
  const stop = watchFailedWrites((f) => told.push(f));
  const nobody = (reason: unknown): void => void page.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }));
  const { db, fail } = failing();
  const store = await createPortfolioStore(db);
  fail(null);
  const e = await caught(store.saveSettings({ displayCurrency: "USD" }));
  nobody(e);
  eq(told.length, 1, "a failed write nobody dealt with is told of");
  ok(!empty(failedText(told[0].error, "A change wasn't saved on this device")), `"${failedText(told[0].error, "A change wasn't saved on this device").slice(0, 60)}..."`);
  nobody(new TypeError("Failed to fetch"));
  reportFailedWrite(new TypeError("Failed to fetch"), "Rates");
  eq(told.length, 1, "a request to the internet that failed isn't");
  reportFailedWrite(e, "Today's exchange rates weren't saved");
  eq(told[1]?.what, "Today's exchange rates weren't saved", "a save the app does by itself says what it was");
  stop();
  nobody(e);
  reportFailedWrite(e);
  eq(told.length, 2, "and nothing after it is put away");
  delete (globalThis as { window?: unknown }).window;
}

section("[33] no save is left without somebody to hear that it failed");
{
  // `void store.save...()` with nothing after it is heard by the notice (nobody dealt with it), but a
  // form that does so has closed by then and what was typed is gone.
  const ui = new URL("../src/features/portfolio/ui/", import.meta.url);
  const alone = (readdirSync(ui) as string[])
    .filter((f) => f.endsWith(".tsx"))
    .flatMap((f) => [...readFileSync(new URL(f, ui), "utf8").matchAll(/void store\.(?!list)\w+\([^\n]*/g)].map((m) => `${f}: ${m[0]}`));
  eq(alone.map((a) => a.slice(0, a.indexOf("("))).join(", "), "Settings.tsx: void store.saveSettings", "only the display currency, which has no form and shows the stored one until it is saved");
}

done();
