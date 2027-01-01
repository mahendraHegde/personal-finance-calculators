// Entries whose account has another currency than they do. A merge that brings the two together leaves the
// number alone, as v1.2.0 did, and names the entry (BUG-154). What arrived on a card from an account in
// another currency is saved before the card's automatic payment is worked out from it (BUG-162), so
// that devices with other exchange rates agree. Expected figures are worked out by hand in the texts.

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { desiredAutopayTransfers, isAutopayTransaction } from "../src/features/portfolio/domain/autopay";
import { balanceChecks } from "../src/features/portfolio/domain/balance-checks";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import type { Account, Transaction } from "../src/features/portfolio/model/types";
import { alikeIn } from "../src/features/portfolio/domain/other-currency";
import { mergeResult } from "../src/features/portfolio/state/merge-result";
import { alignFor, recomputedFields } from "../src/features/portfolio/state/store";
import { MergeModal } from "../src/features/portfolio/ui/MergeModal";
import { countedForMerge } from "../src/features/portfolio/ui/merge-figures";
import { deletionNote } from "../src/features/portfolio/ui/merge-labels";
import { toPutRight } from "../src/features/portfolio/ui/helpers";
import type { FxTable } from "../src/lib/money/currency";
import type { Keyed } from "../src/lib/sync/diff";
import { keptAt, newerHere, planMerge, writtenByApp, type ConflictChoice, type MergePlan } from "../src/lib/sync/merge";
import { formatDate } from "../src/lib/util/format";
import { API_KEY, device, openAgain, pretendGoogle, type Device } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

Object.assign(globalThis, { React }); // the components are compiled to React.createElement here
const TODAY = "2026-12-27";
const NOW = `${TODAY}T10:00:00.000Z`;
const EARLY = "2026-12-20T08:00:00.000Z";
const LATE = "2026-12-21T08:00:00.000Z";
const usd = (rates: Record<string, number>): FxTable => ({ base: "USD", rates: { USD: 1, ...rates } });
/** What one dollar is today, and before 10 December, when the list had no yen yet. */
const RATES = usd({ INR: 80, EUR: 0.8, GBP: 0.5, JPY: 160 });
const BEFORE = usd({ INR: 100, EUR: 0.8, GBP: 0.5 });
const fxAt = (date: string): FxTable => (date < "2026-12-10" ? BEFORE : RATES);

const account = (id: string, currency: string, more: Partial<Account> = {}): Account => ({ id, name: id, type: "bank", currency, personId: "p1", ...more });
const entry = (more: Partial<Transaction>): Transaction => ({ id: "e", date: "2026-12-15", type: "expense", accountId: "spare", personId: "p1", amount: 1200, currency: "INR", updatedAt: EARLY, ...more });
const move = (from: string, to: string, more: Partial<Transaction>): Transaction => entry({ type: "transfer", accountId: from, transferToAccountId: to, personId: "shared", ...more });
/** An entry's money: what counts in its account, what was paid in another currency, and what arrives. */
const money = (t: Transaction | undefined): string =>
  t === undefined ? "gone" : `${t.amount} ${t.currency}${t.originalAmount !== undefined ? `, paid ${t.originalAmount} ${t.originalCurrency}` : ""}${t.transferToAmount !== undefined ? `, arrives ${t.transferToAmount}` : ""}`;

type Side = { accounts: Account[]; transactions: Transaction[] };
const planOf = (mine: Side, theirs: Side): MergePlan => {
  const [a, b] = [mine, theirs] as unknown as Record<string, Keyed[]>[];
  return planMerge(a!, b!, { now: NOW, recomputed: recomputedFields, align: alignFor(a!, b!) });
};
const merge = (mine: Side, theirs: Side, choices: Record<string, ConflictChoice> = {}) => {
  const result = mergeResult(planOf(mine, theirs), choices, {}, { asOf: TODAY, fx: RATES, fxAt, stamp: { updatedAt: NOW, author: "Asha" } });
  return { ...result, accounts: result.data.accounts as unknown as Account[], transactions: result.data.transactions as unknown as Transaction[] };
};

/** The balances after that merge. */
const after = (m: Side): string => {
  const b = accountBalances(m.accounts, m.transactions, RATES, TODAY);
  return m.accounts.map((a) => `${a.id} ${(b.get(a.id) ?? 0).toFixed(2).replace("-0.00", "0.00")}`).join(", ");
};
/** The entries that the merge dialog names, as it does. */
const named = (mine: Side, theirs: Side, choices: Record<string, ConflictChoice> = {}): string => {
  const state = { ...mine, people: [], holdings: [], holdingEvents: [], categories: [], fx: RATES, fxRates: [] } as never;
  return countedForMerge(state, planOf(mine, theirs), () => TODAY)?.(choices, {}).lines.map((line) => line()).join(" ") ?? "";
};

section("[154] an entry of one device meets its account in another currency from the other one: it stays as it is, and is named");
{
  // Here all are as they were. There, later, "spare" and "chest" became dollar accounts.
  const kept = [account("purse", "INR"), account("dollars", "USD"), account("pounds", "GBP")];
  const here = [account("spare", "INR", { editedAt: EARLY }), account("chest", "INR", { editedAt: EARLY }), ...kept];
  const there = [account("spare", "USD", { editedAt: LATE }), account("chest", "USD", { editedAt: LATE }), ...kept];
  const cases: [string, Transaction, string][] = [
    ["1,200 rupees", entry({ note: "Shoes" }), `Shoes on ${formatDate("2026-12-15")}, spare: \u20B91,200 counts as $1,200.`],
    ["1,650 rupees that the bank took for 20 dollars", entry({ amount: 1650, originalAmount: 20, originalCurrency: "USD" }), `An entry on ${formatDate("2026-12-15")}, spare: \u20B91,650 counts as $1,650.`],
    ["a salary", entry({ type: "income", amount: 80_000 }), `An entry on ${formatDate("2026-12-15")}, spare: \u20B980,000 counts as $80,000.`],
    ["a correction", entry({ type: "correction", lowersBalance: true, amount: 800 }), `An entry on ${formatDate("2026-12-15")}, spare: \u20B9800 counts as $800.`],
    ["for reporting only: it counts in no balance", entry({ excludeFromBalance: true }), ""],
    ["sent to a rupee account", move("spare", "purse", { amount: 1001 }), `An entry on ${formatDate("2026-12-15")}, spare to purse: \u20B91,001 counts as $1,001.`],
    ["sent to a dollar account, where 12 arrived", move("spare", "dollars", { amount: 1000, transferToAmount: 12 }), `An entry on ${formatDate("2026-12-15")}, spare to dollars: \u20B91,000 counts as $1,000.`],
    ["came from a rupee account: what arrives goes by the rate", move("purse", "spare", { amount: 800 }), ""],
    ["came from a dollar account: 790 rupees arrived", move("dollars", "spare", { amount: 10, currency: "USD", transferToAmount: 790 }), `An entry on ${formatDate("2026-12-15")}, dollars to spare: the \u20B9790 that arrived counts as $790.`],
    ["came from pounds: 780 rupees arrived", move("pounds", "spare", { amount: 5, currency: "GBP", transferToAmount: 780 }), `An entry on ${formatDate("2026-12-15")}, pounds to spare: the \u20B9780 that arrived counts as $780.`],
    ["between two accounts that both changed", move("spare", "chest", {}), `An entry on ${formatDate("2026-12-15")}, spare to chest: \u20B91,200 counts as $1,200.`],
    ["on another account", entry({ accountId: "purse" }), ""],
    ["in dollars on a rupee account that no device changed: the Dashboard names that one", entry({ accountId: "purse", currency: "USD" }), ""],
  ];
  for (const [what, t, line] of cases) {
    const sides = [{ accounts: here, transactions: [t] }, { accounts: there, transactions: [] }] as const;
    const [onThis, onOther] = [merge(sides[0], sides[1]), merge(sides[1], sides[0])];
    ok(onThis.transactions[0] === t && onOther.transactions[0] === t, `${what}: nothing about it is written`);
    eq(`${named(sides[0], sides[1])} | ${named(sides[1], sides[0])}`, `${line} | ${line}`, `   ${line ? "named" : "not named"}, whichever device merges`);
  }
  // The person can also keep the rupees. Then the other device's entries are the ones to name.
  const inDollars = { accounts: there, transactions: [entry({ id: "b", note: "Tea", amount: 10, currency: "USD" }), move("dollars", "spare", { id: "d", note: "Back", amount: 20, currency: "USD", transferToAmount: 20 })] };
  const mine = { accounts: here, transactions: [entry({ id: "c" }), move("dollars", "spare", { id: "e", amount: 10, currency: "USD", transferToAmount: 790 })] };
  const keep: Record<string, ConflictChoice> = { "accounts:spare": "mine", "accounts:chest": "mine" };
  eq(named(mine, inDollars, keep), `Back on ${formatDate("2026-12-15")}, dollars to spare: the $20 that arrived counts as \u20B920. Tea on ${formatDate("2026-12-15")}, spare: $10 counts as \u20B910.`, "keeping rupees: the ones of the device with dollars, by date and then by name");
  eq(named(inDollars, mine, { "accounts:spare": "theirs", "accounts:chest": "theirs" }), named(mine, inDollars, keep), "   the same on the other device");
  eq(countedForMerge({} as never, planOf(mine, mine), () => TODAY), undefined, "every account in one currency on both: not even worked out");
}

section("[154] the balance is the one that v1.2.0 shows, also after a person set it to what the bank shows");
{
  // The bank's account is in rupees. The laptop had it in dollars as it imported the bank's file, and the phone put that right.
  const row = (amount: number, note: string, currency: string, more: Partial<Transaction> = {}): Transaction =>
    writtenByApp({ ...entry({ id: `imptxn:spare:2026-12-15|${amount}|||${note}#0`, note, amount, currency, ...more }), updatedAt: "" }, currency === "INR" ? EARLY : LATE);
  const hand = (more: Partial<Transaction>): Transaction => entry({ currency: "USD", updatedAt: LATE, author: "Asha", ...more });
  const [shoes, tea] = [row(800, "Shoes", "USD"), row(40, "Tea", "USD")];
  const balance = (amount: number): Transaction => hand({ id: "c", note: "Balance correction", type: "correction", amount });
  const inRupees = [row(800, "Shoes", "INR"), row(40, "Tea", "INR")];
  // The figures are those of v1.2.0 for the same records. Converting gave 800,000, 866,360 and, with the rows left alone, -29,500.
  const cases: [string, Transaction[], Transaction[], string, string][] = [
    ["only the laptop has the file, and its balance was set to 10,000", [shoes, tea, balance(10_840)], [], "spare 10000.00", `Balance correction on ${formatDate("2026-12-15")}, spare: $10,840 counts as \u20B910,840. Shoes on ${formatDate("2026-12-15")}, spare: $800 counts as \u20B9800. Tea on ${formatDate("2026-12-15")}, spare: $40 counts as \u20B940.`],
    ["both have the file", [shoes, tea, balance(10_840)], inRupees, "spare 10000.00", `Balance correction on ${formatDate("2026-12-15")}, spare: $10,840 counts as \u20B910,840.`],
    ["500 in cash typed beside the file", [shoes, tea, hand({ id: "h", note: "Cash", amount: 500 }), balance(11_340)], inRupees, "spare 10000.00", `Balance correction on ${formatDate("2026-12-15")}, spare: $11,340 counts as \u20B911,340. Cash on ${formatDate("2026-12-15")}, spare: $500 counts as \u20B9500.`],
    ["10 typed over the row of 800", [{ ...shoes, amount: 10, updatedAt: "2026-12-22T08:00:00.000Z", author: "Asha" }, tea], inRupees, "spare -50.00", `Shoes on ${formatDate("2026-12-15")}, spare: $10 counts as \u20B910.`],
  ];
  for (const [what, onLaptop, onPhone, balances, lines] of cases) {
    const laptop = { accounts: [account("spare", "USD", { editedAt: EARLY })], transactions: onLaptop };
    const phone = { accounts: [account("spare", "INR", { editedAt: LATE })], transactions: onPhone };
    eq(`${after(merge(laptop, phone))} | ${after(merge(phone, laptop))}`, `${balances} | ${balances}`, `${what}: ${balances.slice(6)}, merged on either`);
    eq(`${named(laptop, phone)} | ${named(phone, laptop)}`, `${lines} | ${lines}`, "   what isn't in rupees is named");
  }
}

section("[154] a card that got another currency on another device: what it owes and what the bank paid count as in v1.2.0");
{
  const terms = { fromAccountId: "bank", statementDay: 10, dueDay: 20, since: "2026-10-01" };
  const bank = account("bank", "INR", { openingBalance: 10_000 });
  const here = [bank, account("card", "INR", { type: "creditcard", autopay: terms, editedAt: EARLY })];
  const there = [bank, account("card", "USD", { type: "creditcard", editedAt: LATE })];
  const bought = [entry({ id: "a", note: "Flight", accountId: "card", amount: 800, date: "2026-11-05" }), entry({ id: "b", note: "Hotel", accountId: "card", amount: 400, date: "2026-12-05" })];
  const paid = desiredAutopayTransfers(here, bought, TODAY, RATES).map((t) => ({ ...t, updatedAt: EARLY }));
  eq(paid.map(money).join("; "), "800 INR; 400 INR", "(it paid 800 and 400 rupees)");
  const [mine, theirs] = [{ accounts: here, transactions: [...bought, ...paid] }, { accounts: there, transactions: [] }];
  eq(`${after(merge(mine, theirs))} | ${after(merge(theirs, mine))}`, "bank 8800.00, card 0.00 | bank 8800.00, card 0.00", "the bank paid 1,200, and the card owes nothing");
  eq(
    named(mine, theirs),
    `Flight on ${formatDate("2026-11-05")}, card: \u20B9800 counts as $800. Statement auto-pay on ${formatDate("2026-11-20")}, bank to card: $800 counts as \u20B9800. Hotel on ${formatDate("2026-12-05")}, card: \u20B9400 counts as $400. Statement auto-pay on ${formatDate("2026-12-20")}, bank to card: $400 counts as \u20B9400.`,
    "its purchases are named, and the payments, which follow the card's currency",
  );
}

section("[162] in a merge, and by which rate");
{
  const bank = account("bank", "USD", { openingBalance: 9000 });
  const card = account("card", "USD", { type: "creditcard", autopay: { fromAccountId: "bank", statementDay: 10, dueDay: 20, since: "2026-11-01" } });
  const flight = entry({ id: "flight", accountId: "card", amount: 2000, currency: "USD", date: "2026-12-01" });
  const old = move("wallet", "card", { id: "rupees", amount: 100_000, date: "2026-12-05" });
  const here: Side = { accounts: [bank, account("wallet", "INR"), card], transactions: [flight, old] };
  const m = merge(here, { ...here, transactions: [...here.transactions, entry({ id: "tea", accountId: "wallet", amount: 10 })] });
  eq(m.transactions.map(money).sort().join("; "), "10 INR; 1000 USD; 100000 INR, arrives 1000; 2000 USD", "the merge saves it with the payment it records: at 100 rupees a dollar, the rate of 5 December, not today's 80");
  eq(m.paymentsRecorded, 1, "one payment");
  const shown = (list: Transaction[]): number => accountBalances(here.accounts, list.filter((t) => !isAutopayTransaction(t)), fxAt, TODAY).get("card")!;
  eq(shown(m.transactions), shown(here.transactions), "what the transfer brings to the card is what the card showed a moment before");
  const off = { ...here, accounts: [bank, account("wallet", "INR"), account("card", "USD", { type: "creditcard" })], transactions: [flight, old, move("bank", "card", { id: "autopay:card:2026-12-10", date: "2026-12-20", amount: 750, currency: "USD" })] };
  eq(merge(off, off).transactions.map(money).join("; "), "2000 USD; 100000 INR, arrives 1000; 1000 USD", "automatic payments are off now, but one is recorded: it follows its statement, so this is saved too");
}

section("[154] entries that are already in another currency than their account are named, and only those");
{
  const accounts = [account("spare", "USD"), account("purse", "INR"), account("gone", "USD", { archived: true })];
  const list = [entry({ id: "a" }), entry({ id: "b", excludeFromBalance: true }), entry({ id: "c", currency: "USD" }), move("purse", "spare", { id: "d", transferToAmount: 15 }), move("spare", "purse", { id: "f" }), entry({ id: "g", accountId: "gone" }), entry({ id: "h", accountId: "nowhere" })];
  const found = balanceChecks(accounts, list, []).filter((c) => (c.kind as string) === "other-currency");
  eq(found.map((c) => `${c.accountId} ${(c as { entries?: Transaction[] }).entries?.map((t) => t.id).join("+")}`).join(", "), "spare a+f, gone g", "an expense and a transfer out, also on an account that is put away; not one for reporting only");
}

// --- on devices ---------------------------------------------------------------------------------
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const google = pretendGoogle();
const asha = google.account("asha@example.com");
let folders = 0;
async function joined(folder: string, rupees: number | null): Promise<Device> {
  const d = await device(google);
  d.window.signsIn(asha);
  d.picker.picks(folder);
  await d.sync.connectFolder(API_KEY);
  await d.sync.setupVault("the family password");
  await d.sync.startupCheck();
  if (rupees !== null) await d.store.cacheFxRates(usd({ INR: rupees }));
  return d;
}
/** The review as a person goes through it with what is ticked. Says how many items it asked about. */
async function review(d: Device): Promise<number> {
  const remote = await d.sync.checkRemote();
  if (!remote) return 0;
  const s = remote.diff.summary;
  if (s.changed && (s.removed > 0 || (remote.hasLocalChanges && s.modified > 0) || newerHere(remote.diff, recomputedFields) > 0)) {
    const preview = await d.sync.previewMerge(remote.doc, remote.fileId);
    await d.sync.commitMerge(preview, {}, {}, { asOf: TODAY });
    return preview.plan.conflicts.length;
  }
  await d.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
  return 0;
}
/** The app is opened: it looks, asks if it has to, brings card payments up to date and sends. */
async function opened(d: Device): Promise<{ asked: number; sent: boolean }> {
  await tick();
  const asked = (await d.sync.startupCheck()).kind === "review" ? await review(d) : 0;
  await d.store.reconcileAutopay(TODAY);
  const sent = d.store.getState().dirty;
  if (sent) await d.sync.syncNow();
  return { asked, sent };
}
const entries = (d: Device): string => d.store.getState().transactions.map((t) => `${isAutopayTransaction(t) ? "payment" : t.id} ${money(t)}`).sort().join("; ");
const balances = (d: Device): string => {
  const { accounts, transactions, fx } = d.store.getState();
  const b = accountBalances(accounts, transactions, fx, TODAY);
  return accounts.map((a) => `${a.id} ${(b.get(a.id) ?? 0).toFixed(2).replace("-0.00", "0.00")}`).sort().join(", ");
};
/** Every entry with all that is stored of it, in one order. */
const stored = (d: Device): string => JSON.stringify(d.store.getState().transactions.map((t) => Object.entries(t).filter(([, v]) => v !== undefined).sort()).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)));
const same = (a: Device, b: Device): boolean => stored(a) === stored(b);
/** Both are opened in turn, five times. How often one of them sent or asked something. */
async function turns(...devices: Device[]): Promise<string> {
  let [asked, sent] = [0, 0];
  for (let round = 0; round < 5; round++) {
    for (const d of devices) {
      const o = await opened(d);
      asked += o.asked;
      if (o.sent) sent++;
    }
  }
  return `asked ${asked}, sent ${sent}`;
}

section("[154] two devices with rates of their own, 80 and 84 rupees a dollar: a merge that leaves entries in rupees settles");
{
  const folder = `F${++folders}`;
  google.folder(folder, folder, asha);
  const phone = await joined(folder, 80);
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount(account("spare", "INR"));
  await phone.store.saveAccount(account("purse", "INR"));
  await phone.sync.syncNow();
  const laptop = await joined(folder, 84);
  await laptop.store.saveTransaction(entry({ id: "shoes", updatedAt: "" }));
  await laptop.store.saveTransaction(move("spare", "purse", { id: "pocket", amount: 1001, updatedAt: "" }));
  await tick();
  await phone.store.saveAccount({ ...phone.store.getState().accounts.find((a) => a.id === "spare")!, currency: "USD" });
  await phone.sync.syncNow();
  const was = entries(laptop);
  eq((await laptop.sync.startupCheck()).kind, "review", "(the laptop has to merge)");
  eq(await review(laptop), 1, "it is asked about the account only");
  eq(entries(laptop), was, "both entries are what they were");
  eq(await turns(phone, laptop), "asked 0, sent 1", "the merge is sent, and then nothing is asked or sent any more");
  ok(same(phone, laptop), "both hold the same");
  eq(`${balances(phone)} | ${balances(laptop)}`, "purse 1001.00, spare -2201.00 | purse 1001.00, spare -2201.00", "and count the same, whatever their rates");
}

/** Two devices, a dollar card paid from a dollar account, 2,000 dollars bought, and 100,000 rupees sent
 *  to the card as the app stored it before it saved what arrived. */
async function withCard(phoneRate: number | null, laptopRate: number | null, more: Transaction[] = []): Promise<[Device, Device]> {
  const folder = `F${++folders}`;
  google.folder(folder, folder, asha);
  const phone = await joined(folder, phoneRate);
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount(account("bank", "USD", { openingBalance: 9000 }));
  await phone.store.saveAccount(account("wallet", "INR", { openingBalance: 200_000 }));
  await phone.store.saveAccount(account("card", "USD", { type: "creditcard", autopay: { fromAccountId: "bank", statementDay: 10, dueDay: 20, since: "2026-11-01" } }));
  await phone.store.saveTransaction(entry({ id: "flight", accountId: "card", amount: 2000, currency: "USD", date: "2026-12-01", updatedAt: "" }));
  await phone.store.saveTransaction(move("wallet", "card", { id: "rupees", amount: 100_000, date: "2026-12-05", updatedAt: "" }));
  for (const t of more) await phone.store.saveTransaction(t);
  await phone.sync.syncNow();
  return [phone, await joined(folder, laptopRate)];
}

section("[162] a card's payment with an old transfer from rupees in its statement, on two devices with rates of their own");
{
  const [phone, laptop] = await withCard(80, 84);
  const before = balances(phone);
  eq(before, "bank 9000.00, card -750.00, wallet 100000.00", "(100,000 rupees are 1,250 dollars here, so 750 are owed)");
  let writes = 0;
  const stop = phone.store.subscribe(() => void writes++);
  await phone.store.reconcileAutopay(TODAY);
  stop();
  eq(entries(phone), "flight 2000 USD; payment 750 USD; rupees 100000 INR, arrives 1250", "what arrived is saved with the payment");
  eq(writes, 1, "in one write");
  eq(balances(phone), "bank 8250.00, card 0.00, wallet 100000.00", "the card owed 750 before, and 750 were paid");
  const saved = phone.store.getState().transactions.find((t) => t.id === "rupees")!;
  eq(String(saved.author).split(" ")[0], "app", "the transfer says that the app did it, not a person");
  await phone.sync.syncNow();
  eq(await turns(laptop, phone), "asked 0, sent 0", "opened in turn five times: nothing is sent or asked");
  eq(`${entries(laptop)} | ${balances(laptop)}`, `${entries(phone)} | bank 8250.00, card 0.00, wallet 100000.00`, "the laptop has the same, though its rate is 84");
}

section("[162] both devices record it before they meet");
{
  const [phone, laptop] = await withCard(80, 84);
  await laptop.store.reconcileAutopay(TODAY);
  await tick();
  await phone.store.reconcileAutopay(TODAY);
  eq(`${entries(laptop)} | ${entries(phone)}`, "flight 2000 USD; payment 809.52 USD; rupees 100000 INR, arrives 1190.48 | flight 2000 USD; payment 750 USD; rupees 100000 INR, arrives 1250", "(each by its own rate)");
  const [onPhone, onLaptop] = [phone, laptop].map((d) => d.store.getState()).map(({ accounts, transactions }) => ({ accounts, transactions }));
  const plan = planOf(onPhone!, onLaptop!);
  eq(`${alikeIn(plan).map((p) => p.mine.id).join()}, ${plan.summary.recomputed}`, "rupees, 1", "the merge says that the transfer differs, and that the payment is worked out again");
  const accounts = [account("bank", "USD"), account("card", "USD", { type: "creditcard" })];
  const payment = writtenByApp(move("bank", "card", { id: "autopay:card:2026-12-10", amount: 750, currency: "USD", updatedAt: "" }), EARLY);
  const paid = { ...payment, amount: 760, importedAs: ["imptxn:bank:2026-12-15|760|||Card#0"] };
  eq(alikeIn(planOf({ accounts, transactions: [payment] }, { accounts, transactions: [paid] })).length, 0, "nor a payment that one device knows from the bank's file: no rate made that difference");
  await laptop.sync.syncNow();
  eq((await opened(phone)).asked, 0, "the merge doesn't ask: nobody changed either");
  eq(await turns(laptop, phone), "asked 0, sent 0", "and it settles at once");
  ok(same(phone, laptop), "both hold the same");
  eq(balances(laptop), "bank 8250.00, card 0.00, wallet 100000.00", "by the later one, with the payment that goes with it");
}

section("[162] a person's change made elsewhere before that wins");
{
  const [phone, laptop] = await withCard(80, 84);
  await laptop.store.saveTransaction({ ...laptop.store.getState().transactions.find((t) => t.id === "rupees")!, transferToAmount: 1300 });
  await tick();
  await phone.store.reconcileAutopay(TODAY);
  await phone.sync.syncNow();
  await opened(laptop);
  await turns(phone, laptop);
  eq(entries(phone), "flight 2000 USD; payment 700 USD; rupees 100000 INR, arrives 1300", "1,300 typed on the laptop, so 700 are paid, though the phone's own write is later");
  ok(same(phone, laptop), "on both");
}

section("[162] a device without a rate");
{
  const [phone, laptop] = await withCard(80, null);
  await phone.store.reconcileAutopay(TODAY);
  await phone.sync.syncNow();
  await opened(laptop);
  // As if the release before had recorded it: the transfer without what arrived.
  for (const d of [phone, laptop]) {
    const bare = { ...d.store.getState().transactions.find((t) => t.id === "rupees")! };
    delete bare.transferToAmount;
    await d.store.applyDocument({ ...(await d.store.exportDocument()), data: { ...(await d.store.exportDocument()).data, transactions: d.store.getState().transactions.map((t) => (t.id === "rupees" ? { ...bare, updatedAt: EARLY } : t)) as unknown as Keyed[] } }, { dirty: true });
  }
  const recorded = entries(laptop);
  await laptop.store.reconcileAutopay(TODAY);
  eq(entries(laptop), recorded, "it can't say what arrived, so it leaves the payment that is there as it is");
  await phone.store.reconcileAutopay(TODAY);
  await phone.sync.syncNow();
  await opened(laptop);
  eq(await turns(phone, laptop), "asked 0, sent 0", "nothing goes back and forth");
  eq(entries(laptop), "flight 2000 USD; payment 750 USD; rupees 100000 INR, arrives 1250", "and it takes over what the device with a rate saved");
}

section("[162] a second tab that hasn't seen what the first one changed");
{
  const [phone] = await withCard(80, null);
  const tab = await openAgain(google, phone);
  await phone.store.saveTransaction({ ...phone.store.getState().transactions.find((t) => t.id === "rupees")!, amount: 80_000, note: "typed again" });
  await tab.store.reconcileAutopay(TODAY);
  const found = (await openAgain(google, phone)).store.getState().transactions;
  eq(`${found.find((t) => t.id === "rupees")?.note}: ${found.map(money).sort().join("; ")}`, "typed again: 1000 USD; 2000 USD; 80000 INR, arrives 1000", "the change stays, and what arrived goes by it");
}

section("[162] only those transfers");
{
  const others = [
    move("wallet", "bank", { id: "to the bank", amount: 800, updatedAt: "" }),
    move("bank", "card", { id: "dollars", amount: 10, currency: "USD", date: "2026-12-06", updatedAt: "" }),
    move("wallet", "card", { id: "typed", amount: 800, transferToAmount: 9.5, date: "2026-12-06", updatedAt: "" }),
    move("wallet", "card", { id: "reporting", amount: 800, excludeFromBalance: true, updatedAt: "" }),
    move("bank", "card", { id: "wrong already", amount: 800, updatedAt: "" }),
  ];
  const [phone] = await withCard(80, null, others);
  await phone.store.saveAccount(account("other card", "USD", { type: "creditcard" }));
  await phone.store.saveTransaction(move("wallet", "other card", { id: "no auto-pay", amount: 800, updatedAt: "" }));
  const was = new Map(phone.store.getState().transactions.map((t) => [t.id, t]));
  await phone.store.reconcileAutopay(TODAY);
  eq(phone.store.getState().transactions.filter((t) => was.has(t.id) && was.get(t.id) !== t).map((t) => t.id).join(), "rupees", "the one from rupees into the card with auto-pay, that didn't say what arrived");
}

section("[162] a copy that the app wrote, beside one that a person changed at the same time");
{
  const accounts = [account("wallet", "INR"), account("card", "USD", { type: "creditcard" })];
  const old = move("wallet", "card", { amount: 100_000 });
  const mine = writtenByApp({ ...old, transferToAmount: 1250 }, NOW);
  const conflicts = (theirs: Transaction): number => planOf({ accounts, transactions: [mine] }, { accounts, transactions: [theirs] }).conflicts.length;
  eq(conflicts(old), 0, "beside the entry it was made from: nothing to ask");
  const ahead = { ...old, updatedAt: "2027-06-01T08:00:00.000Z" };
  const beside = planOf({ accounts, transactions: [ahead] }, { accounts, transactions: [writtenByApp({ ...ahead, transferToAmount: 1250 }, NOW)] });
  eq(money((beside.merged.transactions as unknown as Transaction[])[0]), "100000 INR, arrives 1250", "also when the clock was half a year ahead as it was typed: what the app saved stays");
  eq(conflicts({ ...old, transferToAmount: 1300, updatedAt: LATE }), 1, "beside one that a person changed: asked, as before");
  eq(conflicts({ ...old, note: "x" }), 1, "beside one with another note: asked, as before");
  const other = (more: Partial<Transaction>): string => planOf({ accounts, transactions: [mine] }, { accounts, transactions: [writtenByApp({ ...old, transferToAmount: 1300, ...more }, LATE)] }).conflicts.map((c) => c.changedFields.join("+")).join();
  eq(`${other({})}; ${other({ amount: 90_000 })}; ${other({ currency: "EUR" })}`, "; amount+transferToAmount; currency+transferToAmount", "two that the app wrote: nothing to ask, unless something else was sent too. Then both are asked about");
  // A merge kept the other copy since, over one that was written later (BUG-174). That is no later rate.
  const arrives = (a: Transaction, b: Transaction): string => {
    const plan = planOf({ accounts, transactions: [a] }, { accounts, transactions: [b] });
    return `${money((plan.merged.transactions as unknown as Transaction[])[0])} asked ${plan.conflicts.length}`;
  };
  const early = writtenByApp({ ...old, transferToAmount: 1250 }, "2026-12-20T09:00:00.000Z");
  const kept = [old, { ...old, transferToAmount: 1200 }].map((t) => keptAt(t, LATE));
  eq(kept.flatMap((k) => [arrives(early, k), arrives(k, early)]).join("; "), Array(4).fill("100000 INR, arrives 1250 asked 0").join("; "), "beside the entry it was made from, kept by a merge later: nothing to ask, and what the app worked out stays");
  // A third device still has the kept copy. With one time for two amounts it was asked, and started on the older one.
  const settled = planOf({ accounts, transactions: [early] }, { accounts, transactions: [kept[1]!] }).merged.transactions![0] as unknown as Transaction;
  eq([arrives(kept[1]!, settled), arrives(settled, kept[1]!)].join("; "), Array(2).fill("100000 INR, arrives 1250 asked 0").join("; "), "…nor on a third device that has the kept one");
  // One row of a file, taken for a transfer here and for an expense there: nobody edited either.
  const row = { ...old, updatedAt: "" };
  const [asTransfer, asExpense] = [writtenByApp({ ...row, transferToAmount: 1250 }, EARLY), writtenByApp({ ...row, type: "expense", transferToAccountId: undefined }, LATE)] as [Transaction, Transaction];
  const [asked] = planOf({ accounts, transactions: [asTransfer] }, { accounts, transactions: [asExpense] }).conflicts;
  eq(asked && [asked.mine, asked.theirs].map((t) => money(t as unknown as Transaction)).join(" or "), "100000 INR, arrives 1250 or 100000 INR", "two answers about one row: asked, each with its own money");
}

section("[154] one row of a file that both devices imported, while they had its account in two currencies");
{
  // The file says 800. The phone knows by then that the account is in rupees, and the laptop has it in dollars.
  const ROW = "imptxn:spare:2026-12-15|800|||Shoes#0";
  const row = (currency: string, at: string, more: Partial<Transaction> = {}): Transaction => writtenByApp({ ...entry({ id: ROW, amount: 800, currency, note: "Shoes", ...more }), updatedAt: "" }, at);
  const phone = [account("spare", "INR", { editedAt: LATE }), account("purse", "INR")];
  const laptop = [account("spare", "USD", { editedAt: EARLY }), account("purse", "INR")];
  /** The entry after a merge with this account's currency, what it asks about the entry, and what it names. */
  const result = (mine: Side, theirs: Side, keep: "INR" | "USD", choice?: ConflictChoice): string => {
    const choices: Record<string, ConflictChoice> = { "accounts:spare": mine.accounts[0]!.currency === keep ? "mine" : "theirs", ...(choice ? { [`transactions:${ROW}`]: choice } : {}) };
    const asked = planOf(mine, theirs).conflicts.filter((c) => c.collection === "transactions").map((c) => c.changedFields.join("+"));
    return `${merge(mine, theirs, choices).transactions.map(money).join("; ")} | asked ${asked.join() || "nothing"} | named ${named(mine, theirs, choices) || "nothing"}`;
  };
  for (const [what, phoneAt, laptopAt] of [["the laptop imported it last", EARLY, LATE], ["the phone imported it last", LATE, EARLY]] as const) {
    const [p, l] = [{ accounts: phone, transactions: [row("INR", phoneAt)] }, { accounts: laptop, transactions: [row("USD", laptopAt)] }];
    for (const [where, a, b] of [["on the laptop", l, p], ["on the phone", p, l]] as const) {
      eq(result(a, b, "INR"), "800 INR | asked nothing | named nothing", `${what}, merged ${where}: 800 rupees, as the phone has it`);
      eq(result(a, b, "USD"), "800 USD | asked nothing | named nothing", "   the account stays in dollars: then so does the row");
    }
  }
  const NAMED = `Shoes on ${formatDate("2026-12-15")}, spare: $800 counts as \u20B9800.`;
  const edited = (t: Transaction, more: Partial<Transaction>): Transaction => ({ ...t, updatedAt: NOW, author: "Asha", ...more });
  const [p, l] = [row("INR", EARLY), row("USD", LATE)];
  const both = (a: Transaction, b: Transaction): string => (["mine", "theirs"] as const).map((c) => result({ accounts: phone, transactions: [a] }, { accounts: laptop, transactions: [b] }, "INR", c)).join("; ");
  eq(both(edited(p, { note: "Red shoes" }), l), `800 INR | asked currency+note | named nothing; 800 USD | asked currency+note | named ${NAMED}`, "a person changed its note on the phone: asked, as in v1.2.0, and what is chosen stays as it is");
  const old = (t: Transaction): Transaction => ({ ...t, author: undefined });
  eq(both(old(p), old(l)), `800 INR | asked currency | named nothing; 800 USD | asked currency | named ${NAMED}`, "from v1.1.0, which doesn't say that the app wrote them: asked, as in v1.2.0");
  // The laptop's import had the direction the other way round, or took the row for a transfer.
  eq(both(p, { ...l, type: "income" }), `800 INR | asked currency+type | named nothing; 800 USD | asked currency+type | named ${NAMED}`, "money in on one device and out on the other: asked, and the number stays");
  eq(both(p, { ...l, type: "transfer", transferToAccountId: "purse" }).replace(/asked \S+/g, "asked"), `800 INR | asked | named nothing; 800 USD | asked | named Shoes on ${formatDate("2026-12-15")}, spare to purse: $800 counts as \u20B9800.`, "   the same for a transfer on one of them");
  // Put in another category on each device: that is asked, and the currency isn't in question.
  eq(both({ ...p, categoryId: "food" }, { ...l, categoryId: "clothes" }), "800 INR | asked categoryId | named nothing; 800 INR | asked categoryId | named nothing", "another category on each: asked about that only, and 800 rupees either way");

  // The release before had merged them: rupees as the account, and the laptop's row, which was the later one.
  const wrong = { accounts: phone, transactions: [l] };
  eq(result({ accounts: phone, transactions: [p] }, wrong, "INR"), "800 INR | asked nothing | named nothing", "beside a device where it is in the other currency already: the one in the account's stays");
  eq(result(wrong, { accounts: phone, transactions: [p] }, "INR"), "800 INR | asked nothing | named nothing", "   and that device gets it");
  const taken = merge(wrong, { accounts: phone, transactions: [p] }).transactions[0]!;
  eq(`${taken.updatedAt} ${taken.author?.split(" ")[0]}`, `${NOW} app`, "   written by the app at the time of the merge, so that it counts on the others too");
  eq(planOf({ accounts: phone, transactions: [row("EUR", EARLY)] }, wrong).conflicts.length, 1, "in another currency on both, and not the same one: asked, as nothing tells which is right");
  eq(result({ accounts: phone, transactions: [p] }, { accounts: laptop, transactions: [{ ...l, amount: 80 }] }, "INR", "mine"), "800 INR | asked amount+currency | named nothing", "another number on each: asked about both");
}

section("[154] what the merge says before it is done");
{
  const shown = (mine: Side, theirs: Side): string => {
    const state = { ...mine, people: [], holdings: [], holdingEvents: [], categories: [], fx: RATES, fxRates: [] } as never;
    const plan = planOf(mine, theirs);
    const page = renderToStaticMarkup(React.createElement(MergeModal, { plan, onCancel: () => undefined, onConfirm: () => undefined, countedFor: countedForMerge(state, plan, () => TODAY) }));
    return page.replace(/<(li|span|p)[^>]*>/g, " ").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
  };
  const theirs = { accounts: [account("spare", "USD", { editedAt: LATE })], transactions: [] };
  const mine = (...transactions: Transaction[]): Side => ({ accounts: [account("spare", "INR", { editedAt: EARLY })], transactions });
  const [shoes, tea] = [entry({ note: "Shoes" }), entry({ id: "t", note: "Tea", amount: 40 })];
  const one = shown(mine(shoes), theirs);
  const says =
    `After merging, 1 entry counts in another currency than it is in. The merge leaves its amount as it is, and the balance takes the number for the account's currency. If the balance is what the bank shows, there is nothing to do. If it isn't, open the entry, set its amount in the account's currency to what the bank shows, and save it. Shoes on ${formatDate("2026-12-15")}, spare: \u20B91,200 counts as $1,200. `;
  ok(one.includes(says), "one: that the number counts as it is, which entry and account, and what to do");
  ok(one.indexOf(says) > one.lastIndexOf("Other device"), "   below the choices, which don't move when the list changes with one of them");
  ok(one.includes("Differences: 1 from the other device, 0 from this one. Another currency: 1 entry, listed above. Check the balance after merging."), "   and beside the count of the differences, which is always in sight");
  const two = shown(mine(shoes, tea), theirs);
  ok(two.includes("After merging, 2 entries count in another currency than they are in. The merge leaves their amounts as they are") && two.includes("open each one, set its amount") && two.includes("Another currency: 2 entries, listed above. Check the balance after merging."), "two");
  const pounds = shown({ accounts: [...mine().accounts, account("quid", "GBP")], transactions: [move("quid", "spare", { note: "Pounds in", amount: 5, currency: "GBP", transferToAmount: 800 })] }, { ...theirs, accounts: [...theirs.accounts, account("quid", "GBP")] });
  ok(pounds.includes(`If it isn't, open the entry, type what arrived under "Amount received", and save it. Pounds in on ${formatDate("2026-12-15")}, quid to spare: the \u20B9800 that arrived counts as $800. `), "what arrived on a transfer: the field to change is another one");
  ok(!/another currency/i.test(shown(mine(), theirs)), "none: not a word");
  ok(shown(mine(shoes), theirs).includes("only on this device (kept as-is)"), "and it is kept as it is, as the dialog says");
}

section("[154] what to do about such an entry");
{
  // The balance can be right with it: a person used Correct balance in the release before, or the numbers are the bank's.
  const none = { accounts: [], holdingEvents: [] };
  const shoes = entry({ note: "Shoes" });
  const row = entry({ id: "imptxn:spare:2026-12-15|800|||Tea#0", note: "Tea", amount: 800 });
  const correction = entry({ id: "c", type: "correction" });
  const payment = move("spare", "card", { id: "autopay:card:2026-12-10" });
  const arrived = move("quid", "spare", { id: "p", amount: 5, currency: "GBP", transferToAmount: 800 });
  const right = "If the balance is what the bank shows, there is nothing to do. If it isn't, ";
  const open = "set its amount in the account's currency to what the bank shows, and save it.";
  eq(toPutRight(none, [shoes]), `${right}open the entry, ${open}`, "a typed entry");
  eq(toPutRight(none, [row]), `${right}open the entry, ${open}`, "a row of a bank's file");
  eq(toPutRight(none, [payment]), `${right}use Correct balance on the account. A card's automatic payment can't be opened.`, "a card's payment");
  // Its form would work the amount out in the other currency: a balance of 10,000 would be 866,360.
  eq(toPutRight(none, [correction]), `${right}use Correct balance on the account. Leave a balance correction as it is.`, "a correction: opened and saved, it would be another amount");
  eq(toPutRight(none, [entry({ excludeFromReports: true, note: "Balance correction" })]), toPutRight(none, [correction]), "   also in the form from before corrections had their own type");
  eq(
    toPutRight(none, [shoes, correction, payment]),
    `${right}open each one, ${open} Leave a balance correction as it is. A card's automatic payment can't be opened. If the balance still isn't what the bank shows then, use Correct balance on the account.`,
    "all three",
  );
  // Saved without a change it stays as it is: the number to change is in another field.
  eq(toPutRight(none, [], [arrived]), `${right}open the entry, type what arrived under "Amount received", and save it.`, "what arrived on a transfer");
  eq(toPutRight(none, [shoes], [arrived]), `${right}open each one, ${open} For what arrived on a transfer, type that under "Amount received".`, "   beside an entry of the same account");
  eq(
    toPutRight(none, [shoes, entry({ id: "f", accountId: "purse" })]),
    `Where the balance is what the bank shows, there is nothing to do. Where it isn't, open each one of that account, ${open}`,
    "on two accounts: one balance can be right and the other one not",
  );
}

section("[162] no question isn't no difference: what the merge says about two copies that the app wrote");
{
  const accounts = [account("wallet", "INR"), account("card", "USD", { type: "creditcard" })];
  const made = (arrived: number, at: string): Side => ({ accounts, transactions: [writtenByApp(move("wallet", "card", { note: "From rupees", amount: 100_000, transferToAmount: arrived }), at)] });
  const [first, second] = [made(1190.48, "2026-12-21T08:00:00.000Z"), made(1250, "2026-12-21T08:01:00.000Z")];
  const page = renderToStaticMarkup(React.createElement(MergeModal, { plan: planOf(first, second), onCancel: () => undefined, onConfirm: () => undefined })).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
  ok(!page.includes("No item differs"), "it doesn't say that no item differs");
  ok(page.includes("There's nothing you have to decide."), "   but that there is nothing to decide");
  ok(page.includes("That includes 1 entry whose amount or currency differs though nobody changed it"), "   and how many differ");
  eq(`${money(merge(first, second).transactions[0])} | ${money(merge(second, first).transactions[0])}`, "100000 INR, arrives 1250 | 100000 INR, arrives 1250", "the later one counts on both");
  // The card is in euros on one device: 1,000 euros and 1,250 dollars can both be right.
  const euros = { accounts: [accounts[0]!, account("card", "EUR", { type: "creditcard", editedAt: LATE })], transactions: made(1000, "2026-12-21T08:02:00.000Z").transactions };
  eq(planOf(second, euros).conflicts.map((c) => `${c.id} ${c.changedFields.join()}`).sort().join("; "), "card currency; e transferToAmount", "the card is in two currencies: asked, with the account");
  // Asked about for something else as well: then it isn't one of those with nothing to choose.
  const [food, trip] = [first, second].map((d, i) => ({ ...d, transactions: d.transactions.map((t) => ({ ...t, categoryId: i ? "trip" : "food" })) })) as [Side, Side];
  const asked = renderToStaticMarkup(React.createElement(MergeModal, { plan: planOf(food, trip), onCancel: () => undefined, onConfirm: () => undefined })).replace(/<[^>]+>/g, "");
  ok(planOf(food, trip).conflicts.map((c) => c.changedFields.join()).join() === "categoryId" && !asked.includes("though nobody changed it"), "asked about its category: not counted among those with nothing to choose");
  eq(planMerge({ holdings: [{ id: "h", importSymbols: ["A"] }] } as never, { holdings: [{ id: "h", importSymbols: ["A"] }] } as never, { now: NOW, align: alignFor({}, {}) }).aligned.length, 0, "a record that is the same on both is not a settled difference");
}

section("a deletion that is older than what the app wrote by itself says so");
{
  const accounts = [account("spare", "INR")];
  const reason = (t: Transaction): string => {
    const [a, b] = [{ accounts, transactions: [] }, { accounts, transactions: [t] }] as unknown as Record<string, Keyed[]>[];
    const [d] = planMerge(a!, b!, { now: NOW, here: [{ collection: "transactions", id: "e", at: LATE }] }).deletions;
    return `${d!.suggestion}: ${deletionNote(d!, 0, false)}`;
  };
  const later = "2026-12-22T08:00:00.000Z";
  const byApp = "keep: Suggested: keep it. The app saved it on the other device after it was deleted, for example as it was imported again or kept in a merge, and nobody edited it since. If nobody needs it any more, delete it.";
  eq(reason(writtenByApp(entry({}), later)), byApp, "nobody changed it since: it says that the app did");
  eq(reason(writtenByApp(entry({ updatedAt: "" }), later)), byApp, "the same for a row of a file");
  eq(reason(writtenByApp(entry({ type: "correction" }), later)), byApp, "and for a correction in the old form that the app gave its own type");
  eq(reason(entry({ updatedAt: later })), "keep: Suggested: keep it. It was changed on the other device after it was deleted.", "a person changed it");
  eq(reason(writtenByApp(entry({ updatedAt: later }), NOW)), "keep: Suggested: keep it. It was changed on the other device after it was deleted.", "a person changed it, and then the app");
}

done();
