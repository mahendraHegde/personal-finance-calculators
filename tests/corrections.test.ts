// Balance corrections as their own type (backlog B28). The figures below are worked out by hand
// from the entries listed with them, and every one must be the same before and after converting.

import { readFileSync } from "node:fs";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { CORRECTIONS_DOC_VERSION, docSchemaVersion, KNOWN_DOC_VERSION, SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, isUndoGone } from "../src/features/portfolio/state/store";
import { SyncController } from "../src/features/portfolio/state/sync-controller";
import { memoryUndoKeeper } from "../src/features/portfolio/state/merge-undo";
import { editTime } from "../src/lib/sync/merge";
import type { SnapshotMeta } from "../src/lib/sync/types";
import { savedAtText } from "../src/features/portfolio/ui/merge-labels";
import { olderDevicesText } from "../src/features/portfolio/ui/sync-readings";
import { API_KEY, device, pretendGoogle, type Device } from "./_fake-google";
import {
  asCorrection,
  CORRECTIONS_FROM,
  correctionContext,
  correctionsConverted,
  devicesBehind,
  FILE_PAYMENTS_FROM,
  isFrom,
  isOldCorrection,
  oldCorrections,
  txnKind,
  withCorrectionsConverted,
} from "../src/features/portfolio/domain/corrections";
import { correctionEntry, CORRECTION_NOTE } from "../src/features/portfolio/domain/balance-correction";
import { lastRepayments, lentEntry, UNTRACKED_CASH } from "../src/features/portfolio/domain/lent";
import { accountBalances, accountTxnDelta, netWorth } from "../src/features/portfolio/domain/networth";
import { entryEffect } from "../src/features/portfolio/domain/balance-checks";
import { categoryTotals, compileTxnFilter, flowSummary, ledgerFilter, monthlyTotals, WITHOUT_CORRECTIONS, type LedgerSelection } from "../src/features/portfolio/domain/transactions";
import { changesToShow, humanField, showValue, typeWord } from "../src/features/portfolio/ui/merge-labels";
import type { Account, AppSettings, HoldingEvent, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { done, eq, near, ok, section } from "./_harness";

const inr: FxTable = { base: "INR", rates: { INR: 1 } };
const bank: Account = { id: "B", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2026-01-01" };
const lent: Account = { id: "L", name: "Lent to Ravi", type: "cash", currency: "INR", personId: "p1", lentTo: "Ravi" };
const accounts = [bank, lent];

const entry = (over: Partial<Transaction> & Pick<Transaction, "id" | "type" | "amount">): Transaction => ({
  date: "2026-03-10",
  accountId: "B",
  personId: "p1",
  currency: "INR",
  updatedAt: "",
  ...over,
});
// What the ledger holds before converting:
//   g    groceries, an expense of 1,000 in reports
//   c1   Correct balance, money missing from the app: +300 (income kept out of reports)
//   c2   Correct balance, too much in the app: -250 (an expense kept out of reports)
//   fd   a deposit's payout of 53,500 tied to its sale (income kept out of reports)
//   fd2  a payout whose sale was deleted: its note still says so (+2,000)
//   ro   a reporting-only expense of 700: not in the balance
//   lc   lent to Ravi in cash: +5,000 on the lent account
//   lr   repaid by Ravi in cash: -2,000 on the lent account (on 2026-05-01)
//   lx   Correct balance on the lent account: -500 with its own note (on 2026-06-01)
const txns: Transaction[] = [
  entry({ id: "g", type: "expense", amount: 1000, categoryId: "food", note: "Groceries" }),
  entry({ id: "c1", type: "income", amount: 300, note: CORRECTION_NOTE, excludeFromReports: true }),
  entry({ id: "c2", type: "expense", amount: 250, note: "Bank charges I missed", excludeFromReports: true, date: "2026-04-02" }),
  entry({ id: "fd", type: "income", amount: 53500, note: "FD settled: HDFC 1 year", excludeFromReports: true }),
  entry({ id: "fd2", type: "income", amount: 2000, note: "FD settled: SBI 90 days", excludeFromReports: true }),
  entry({ id: "ro", type: "expense", amount: 700, categoryId: "food", excludeFromBalance: true }),
  entry({ id: "lc", type: "income", amount: 5000, accountId: "L", note: "Lent to Ravi in cash", excludeFromReports: true }),
  entry({ id: "lr", type: "expense", amount: 2000, accountId: "L", note: "Repaid by Ravi in cash", excludeFromReports: true, date: "2026-05-01" }),
  entry({ id: "lx", type: "expense", amount: 500, accountId: "L", note: CORRECTION_NOTE, excludeFromReports: true, date: "2026-06-01" }),
];
const events: Pick<HoldingEvent, "txnId">[] = [{ txnId: "fd" }, {}];
const ctx = correctionContext(accounts, events);

section("[corrections] which entries are corrections in the old form");
{
  const found = oldCorrections(txns, ctx).map((t) => t.id).join(",");
  eq(found, "c1,c2,lx", "Correct balance's entries only: c1 and c2 on the bank, lx on the lent account");
  eq(isOldCorrection(txns[3], ctx), false, "a payout tied to a deposit's sale: not a correction");
  eq(isOldCorrection({ ...txns[3], note: "HDFC money back" }, ctx), false, "tied to its sale, with a note typed in place of the app's: still not a correction");
  eq(isOldCorrection(txns[4], ctx), false, "a payout whose sale is gone, by its note: not a correction");
  eq(isOldCorrection({ ...txns[4], note: "FD renewed: SBI 90 days (rest)" }, ctx), false, "a renewal's rest whose deposit was deleted, by its note: not a correction");
  eq(isOldCorrection({ ...txns[4], note: "SBI money back" }, ctx), true, "a payout with a note typed in place of the app's, its deposit deleted: nothing tells it from a correction");
  eq(isOldCorrection(txns[5], ctx), false, "reporting only (in reports, not in the balance): not a correction");
  eq(isOldCorrection({ ...txns[5], categoryId: undefined, excludeFromReports: true }, ctx), false, "kept out of the balance AND the reports (a hand edit): not a correction either");
  eq(isOldCorrection(txns[6], ctx), false, "lent to Ravi in cash: not a correction (the owner's decision)");
  eq(isOldCorrection(txns[7], ctx), false, "repaid by Ravi in cash: not a correction");
  eq(isOldCorrection({ ...txns[7], note: "June cash" }, ctx), false, "a repayment with a note of its own: still not one");
  eq(isOldCorrection(txns[0], ctx), false, "an expense in reports: not a correction");
  eq(isOldCorrection({ ...txns[1], type: "transfer", transferToAccountId: "L" }, ctx), false, "a transfer: not a correction");
  eq(isOldCorrection(asCorrection(txns[1]), ctx), false, "one already converted: not an old one");
  eq(txnKind(txns[1], ctx), "correction", "an old one is a correction in the Type filter");
  eq(txnKind(txns[6], ctx), "income", "money lent in cash stays income there");
  eq(txnKind(asCorrection(txns[2]), ctx), "correction", "a converted one is a correction");
  eq(isOldCorrection(txns[1], correctionContext([bank, { ...lent, lentTo: undefined }], events)), true, "c1 on a bank account: a correction whatever the other accounts are");
  eq(
    isOldCorrection(txns[6], correctionContext([bank, { ...lent, lentTo: undefined }], events)),
    true,
    "lending in cash without its mark (an older copy's edit drops it), on an account no longer marked as money lent: then its shape is all there is",
  );
  // As the Record dialog saves it, with the mark: never a correction, whatever its account or note.
  const cleared = correctionContext([bank, { ...lent, lentTo: undefined }], events);
  const asBank = correctionContext([bank, { ...lent, type: "bank" }], events);
  const marked = lentEntry({ action: "lend", lent, other: UNTRACKED_CASH, amount: 5000, date: "2026-03-10", note: "For the car", id: "lm" })!;
  eq([ctx, cleared, asBank].map((c) => isOldCorrection(marked, c)).join(), "false,false,false", "lent in cash with a note of its own: not one, also once Lent to is cleared or the account isn't cash");
  eq(txnKind(marked, cleared), "income", "…so the list shows it as before");
  eq(isOldCorrection({ ...marked, note: CORRECTION_NOTE }, ctx), false, "…not even with Correct balance's own words as its note");
}

section("[corrections] converting changes only the type");
{
  const c1 = asCorrection(txns[1]);
  const c2 = asCorrection(txns[2]);
  eq(`${c1.type}|${c1.lowersBalance}|${c1.amount}|${c1.excludeFromReports}|${c1.note}|${c1.date}`, "correction|undefined|300|true|Balance correction|2026-03-10", "+300: a correction that raises");
  eq(`${c2.type}|${c2.lowersBalance}|${c2.amount}|${c2.excludeFromReports}|${c2.note}|${c2.date}`, "correction|true|250|true|Bank charges I missed|2026-04-02", "-250: a correction that lowers, keeping its note");
  eq(asCorrection({ ...txns[1], lowersBalance: true }).lowersBalance, undefined, "income with a stray lowering mark (a hand edit) raises once converted");
  eq(JSON.stringify(Object.keys(c1).sort()), JSON.stringify(Object.keys(txns[1]).concat("type").filter((k, i, a) => a.indexOf(k) === i).sort()), "no field is added for a raise");
  eq(accountTxnDelta(c1, bank), 300, "raises the bank by 300");
  eq(accountTxnDelta(c2, bank), -250, "lowers it by 250");
  eq(accountTxnDelta(c2, lent), 0, "and moves no other account");
  eq(entryEffect(c1, "B"), 300, "the balance checks read +300");
  eq(entryEffect(c2, "B"), -250, "…and -250");
  eq(correctionsConverted(txns), false, "the data isn't converted while every correction is in the old form");
  eq(correctionsConverted([...txns, c1]), true, "it is once one has its own type");
}

// Every figure the entries feed, before and after.
const converted = txns.map((t) => (isOldCorrection(t, ctx) ? asCorrection(t) : t));
const figures = (list: Transaction[]): string => {
  const balances = accountBalances(accounts, list, inr);
  const nw = netWorth({ accounts, balances, holdings: [], holdingValues: new Map(), fx: inr });
  const flow = flowSummary(list, "INR", () => inr);
  const months = monthlyTotals(list, "INR", () => inr).map((m) => `${m.month}:${m.income}/${m.expense}`).join(" ");
  const cats = categoryTotals(list, [{ id: "food", name: "Food" }], "expense", "INR", () => inr).map((c) => `${c.name}:${c.total}`).join(" ");
  const repaid = [...lastRepayments(["L"], list)].join(" ");
  return [balances.get("B"), balances.get("L"), `${nw.total}/${nw.owedToYou}`, flow.income, flow.expense, months, cats, repaid].join(" | ");
};

section("[corrections] every balance and report is the same after converting");
{
  // Bank: 100,000 - 1,000 + 300 - 250 + 53,500 + 2,000 = 154,550 (the 700 is reporting only).
  // Lent: 5,000 - 2,000 - 500 = 2,500, owed to you. Net worth 157,050.
  // Reports: the groceries (1,000) and the reporting-only 700, both Food in March: 1,700 of
  // spending, no income.
  // Last repayment: Ravi's correction of 1 June counts, as a lowering correction did before.
  const before = figures(txns);
  eq(before, "154550 | 2500 | 157050/2500 | 0 | 1700 | 2026-03:0/1700 | Food:1700 | L,2026-06-01", "before: worked out by hand");
  eq(figures(converted), before, "after converting: the same");
  eq(converted.filter((t) => t.type === "correction").map((t) => t.id).join(","), "c1,c2,lx", "three entries were converted");
  // A correction that raises what Ravi owes (on 1 July) isn't a repayment: the last one stays 1 June.
  const raise = entry({ id: "lu", type: "correction", amount: 100, accountId: "L", note: CORRECTION_NOTE, excludeFromReports: true, date: "2026-07-01" });
  eq([...lastRepayments(["L"], [...converted, raise])].join(" "), "L,2026-06-01", "a raising correction on the lent account isn't a repayment");
}

section("[corrections] a correction with no out-of-reports mark (a hand edit) is still left out of reports");
{
  const bare = { ...asCorrection(txns[1]), excludeFromReports: undefined };
  const list = [txns[0], bare];
  eq(flowSummary(list, "INR", () => inr).income, 0, "not income in the totals");
  eq(monthlyTotals(list, "INR", () => inr).map((m) => `${m.income}/${m.expense}`).join(" "), "0/1000", "not in the monthly chart");
  eq(categoryTotals(list, [], "income", "INR", () => inr).length, 0, "nor in the categories");
}

section("[corrections] interest is the same after converting");
{
  // 10,000 from 1 January at 4% a year, credited yearly; Correct balance took 1,000 off on 2 July.
  // 1 Jan to 2 Jul is 182 days, 2 Jul to 31 Dec another 182: (10,000 x 4% x 182 + 9,000 x 4% x 182) / 365
  // = (72,800 + 65,520) / 365 = 378.958...
  const sav: Account = { id: "S", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01", interest: { ratePct: 4, frequency: "annually" } };
  const old = entry({ id: "cs", type: "expense", amount: 1000, accountId: "S", date: "2026-07-02", note: CORRECTION_NOTE, excludeFromReports: true });
  const at = (t: Transaction): number => accountBalances([sav], [t], inr, "2026-12-31").get("S") ?? NaN;
  near(at(old), 9000 + 138320 / 365, 1e-12, "before: 9,000 and the interest");
  eq(at(asCorrection(old)), at(old), "after: the same to the last digit");
}

section("[corrections] Correct balance writes the new type once the data is converted");
{
  const shape = (t: Transaction | undefined): string => (t ? [t.type, t.lowersBalance ?? "-", t.amount, t.excludeFromReports, t.note].join("|") : "none");
  eq(shape(correctionEntry(bank, -349.75, "2026-03-31", "", "x", true)), "correction|true|349.75|true|Balance correction", "too much in the app: lowers by 349.75");
  eq(shape(correctionEntry(bank, 120, "2026-03-31", "Refund", "y", true)), "correction|-|120|true|Refund", "too little: raises by 120");
  eq(shape(correctionEntry(bank, -349.75, "2026-03-31", "", "x", false)), "expense|-|349.75|true|Balance correction", "not converted: an expense, the form older copies read");
  eq(shape(correctionEntry(bank, 0, "2026-03-31", "", "z", true)), "none", "no difference: no entry");
}

section("[corrections] a snapshot says when it holds the new type");
{
  eq(SCHEMA.version, 3, "the database stays at version 3 (older copies in the same browser still open it)");
  eq(docSchemaVersion({ transactions: txns }), 3, "old-form corrections only: 3, which older copies load as before");
  eq(docSchemaVersion({ transactions: converted }), CORRECTIONS_DOC_VERSION, "one of the new type: 4");
  eq(CORRECTIONS_DOC_VERSION, 4, "…which is 4");
  eq(docSchemaVersion({}), 3, "no transactions at all: 3");
  eq(docSchemaVersion({ transactions: [asCorrection(txns[1])] }), 4, "a correction that raises, alone: 4 too");
  eq(KNOWN_DOC_VERSION, 5, "this build reads up to 5 (5: a recurring payment, tests/recurring-store.test.ts)");
}

section("[corrections] which versions read the new type");
{
  for (const [v, want] of [
    ["1.1.0", true],
    ["1.1.1", true],
    ["1.10.0", true],
    ["2.0.0", true],
    ["1.0.9", false],
    ["1.0.0", false],
    ["0.9.12", false],
    ["dev", false],
    ["1.1", false],
    [undefined, false],
  ] as const) {
    eq(isFrom(v, CORRECTIONS_FROM), want, `${v ?? "no version recorded"}: ${want ? "reads it" : "doesn't, or isn't known to"}`);
  }
}

section("[corrections] the devices that must update first");
{
  const f = (deviceId: string, version: number, savedAt: string, author: string, appVersion?: string) => ({ deviceId, version, savedAt, author, ...(appVersion ? { appVersion } : {}) });
  const files = [
    f("me", 9, "2026-12-20T09:00:00Z", "Ravi", "1.0.0"),
    f("phone", 4, "2026-12-01T09:00:00Z", "Ravi", "1.0.0"),
    f("phone", 8, "2026-12-19T09:00:00Z", "Ravi", "1.1.0"),
    f("tablet", 7, "2026-12-15T09:00:00Z", "Asha", "1.0.0"),
    f("tablet", 6, "2026-12-16T09:00:00Z", "Asha", "1.1.0"),
    f("laptop", 3, "2026-10-01T09:00:00Z", "Asha"),
    f("__untagged:a1", 1, "2026-01-01T09:00:00Z", ""),
    f("__untagged:a2", 2, "2026-02-01T09:00:00Z", ""),
  ];
  const behind = devicesBehind(files, "me", CORRECTIONS_FROM);
  eq(
    behind.map((d) => `${d.author || "?"}@${d.savedAt.slice(0, 10)}:${d.appVersion ?? "-"}`).join(" "),
    "?@2026-02-01:- Asha@2026-10-01:- Asha@2026-12-15:1.0.0",
    "this device is skipped; the phone's latest file is v1.1.0, so it isn't listed; the tablet's highest version is v1.0.0 even though a later-dated file says v1.1.0; the laptop recorded none; the untagged files are one entry, their latest; oldest first",
  );
  eq(devicesBehind(files.filter((x) => x.deviceId === "phone" || x.deviceId === "me"), "me", CORRECTIONS_FROM).length, 0, "only this device and an updated one: none");
  eq(devicesBehind([], "me", CORRECTIONS_FROM).length, 0, "an empty folder: none");
  // Two files of one version (a re-upload): the later save is the device's latest.
  const tie = [f("pad", 5, "2026-12-01T09:00:00Z", "Asha", "1.0.0"), f("pad", 5, "2026-12-02T09:00:00Z", "Asha", "1.1.0")];
  eq(devicesBehind(tie, "me", CORRECTIONS_FROM).length, 0, "the same version twice: the later save (v1.1.0) counts");
  eq(devicesBehind([...tie].reverse(), "me", CORRECTIONS_FROM).length, 0, "…in either order");
}

section("[import] before a bank or card file comes in: the devices whose card auto-pay can change it");
{
  const f = (deviceId: string, appVersion?: string) => ({ deviceId, version: 1, savedAt: "2026-12-20T09:00:00.000Z", author: deviceId, ...(appVersion ? { appVersion } : {}) });
  const files = [f("me", "1.1.0"), f("asha", "1.1.0"), f("ravi", "1.2.0"), f("mira", "1.10.0"), f("dev", "dev"), f("old")];
  eq(devicesBehind(files, "me", FILE_PAYMENTS_FROM).map((d) => d.author).join(), "asha,dev,old", "v1.1.0 is too old for this, v1.2.0 and later aren't; this device isn't named");
  eq(devicesBehind(files, "me", CORRECTIONS_FROM).map((d) => d.author).join(), "dev,old", "…and v1.1.0 is new enough to read corrections");
}
{
  const at = "2026-12-20T09:00:00.000Z";
  const when = savedAtText(at);
  const then = "Update the app there before you import: an older one can change or remove card payments that match the file. If that is done, or the device is no longer used, just go on.";
  eq(olderDevicesText([]), null, "none: no line");
  eq(
    olderDevicesText([{ author: "Asha", savedAt: at, appVersion: "1.1.0" }]),
    `May still run a version of the app before v1.2.0: Asha (last synced ${when} with v1.1.0). ${then}`,
    "one: who, when, which version, and what to do",
  );
  eq(
    olderDevicesText([{ author: "", savedAt: at }, { author: "Ravi", savedAt: "yesterday", appVersion: "dev" }]),
    `May still run a version of the app before v1.2.0: a device without a name (last synced ${when} with a version before 1.0.0); Ravi (last synced at an unknown time with a development copy). ${then}`,
    "two, with what isn't known said",
  );
}
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  const looks = async (d: Device, want: string, requests: number, name: string): Promise<void> => {
    const mark = google.requests.length;
    const found = await d.sync.olderDevices(FILE_PAYMENTS_FROM).then((l) => l.map((x) => `${x.author} v${x.appVersion}`).join(), String);
    eq(found, want, name);
    eq(google.requests.length - mark, requests, `…with ${requests} request${requests === 1 ? "" : "s"}`);
  };
  const file = (deviceId: string, appVersion: string): void =>
    void google.drop("F1", { name: deviceId, appProperties: { pfApp: "portfolio", version: "1", deviceId, author: deviceId, savedAt: "2026-12-20T09:00:00.000Z", appVersion }, body: new Uint8Array() });
  const me = await device(google);
  await looks(me, "", 0, "no folder: nothing to say");
  me.window.signsIn(a);
  me.picker.picks("F1");
  await me.sync.connectFolder(API_KEY);
  await looks(me, "", 1, "an empty folder: nothing to say");
  file("Asha", "1.1.0");
  file("Ravi", "1.2.0");
  await looks(me, "Asha v1.1.0", 1, "the device that is behind is found");
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  await looks(me, "", 0, "offline: nothing, and nobody is asked");
  if (nav) Object.defineProperty(globalThis, "navigator", nav);
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  await looks(me, "", 0, "Google doesn't answer: nothing, and no error");
  eq(asked, 1, "…after one try");
  globalThis.fetch = real;
  google.now += 2 * 60 * 60 * 1000; // a sign-in lasts an hour
  await looks(me, "", 0, "signed out: nothing, and nobody is asked");
}

section("[corrections] the Type filter leaves corrections out unless one account is shown");
{
  const sel = (filter: LedgerSelection["filter"]): LedgerSelection => ({ filter, year: "", month: "", rangeFrom: "", rangeTo: "" });
  const lctx = { currencies: ["INR"], people: ["p1"], accounts: ["B", "L"], categories: ["food"], hasCorrections: true };
  eq(JSON.stringify(ledgerFilter(sel({}), lctx).types), JSON.stringify(WITHOUT_CORRECTIONS), "two accounts, no type picked: all but corrections");
  eq(ledgerFilter(sel({ accounts: { except: false, values: ["B"] } }), lctx).types, undefined, "one account picked: corrections listed, so its balance adds up");
  eq(ledgerFilter(sel({}), { ...lctx, accounts: ["B"] }).types, undefined, "the only account: listed too");
  eq(
    JSON.stringify(ledgerFilter(sel({ accounts: { except: true, values: ["L"] } }), lctx).types),
    JSON.stringify(WITHOUT_CORRECTIONS),
    "all accounts except one: still more than one account's view",
  );
  eq(ledgerFilter(sel({}), { ...lctx, hasCorrections: false }).types, undefined, "no corrections: no type filter at all");
  eq(ledgerFilter(sel({ types: { except: true, values: [] } }), lctx).types, undefined, "All ticked: everything, corrections too");
  eq(JSON.stringify(ledgerFilter(sel({ types: { except: false, values: ["correction"] } }), lctx).types), '{"except":false,"values":["correction"]}', "corrections only: kept");
  const kindOf = (t: Transaction) => txnKind(t, ctx);
  const ids = (types: LedgerSelection["filter"]["types"]): string =>
    txns.filter(compileTxnFilter({ types }, accounts, kindOf).matches).map((t) => t.id).join(",");
  eq(ids(WITHOUT_CORRECTIONS), "g,fd,fd2,ro,lc,lr", "left out: c1, c2 and lx, in the old form too");
  eq(ids({ except: false, values: ["correction"] }), "c1,c2,lx", "corrections only: the three");
  eq(ids({ except: false, values: ["income"] }), "fd,fd2,lc", "income: the payouts and the cash lent, not c1");
  eq(txns.filter(compileTxnFilter({ types: { except: false, values: ["income"] } }).matches).map((t) => t.id).join(","), "c1,fd,fd2,lc", "without `kindOf` the stored type is matched");
}

section("[corrections] the merge screen names them");
{
  const ctxDisplay = { record: () => undefined, name: () => undefined } as unknown as Parameters<typeof showValue>[3];
  const rec = { id: "c2" };
  eq(typeWord("correction"), "balance correction", "the type in words");
  eq(typeWord("expense"), "expense", "other types as they are");
  eq(showValue("type", "correction", rec, ctxDisplay), "balance correction", "a type value");
  const cor = { ...rec, type: "correction" };
  eq(showValue("lowersBalance", true, cor, ctxDisplay), "lowers it", "a correction that lowers");
  eq(showValue("lowersBalance", undefined, cor, ctxDisplay), "raises it", "absent on a correction: raises");
  eq(showValue("lowersBalance", undefined, { ...rec, type: "expense" }, ctxDisplay), "lowers it", "an old correction's expense lowers, by its type");
  eq(showValue("lowersBalance", undefined, { ...rec, type: "income" }, ctxDisplay), "raises it", "old income raises");
  eq(showValue("lowersBalance", undefined, { ...rec, type: "transfer" }, ctxDisplay), "none", "a transfer: the field means nothing");
  // Converting c2 (an expense) gives a correction that lowers: the review lists the type's change only.
  const was = txns[2] as unknown as Parameters<typeof changesToShow>[0]["before"];
  const now = asCorrection(txns[2]) as unknown as typeof was;
  eq(changesToShow({ before: was, after: now, changes: ["lowersBalance", "type"] }, ctxDisplay).join(","), "type", "a lowering expense converted: no direction row, it reads the same");
  const flipped = { ...now, lowersBalance: undefined } as unknown as typeof was;
  eq(changesToShow({ before: was, after: flipped, changes: ["type"] }, ctxDisplay).join(","), "type,lowersBalance", "an expense that became a correction raising the balance: the type row stays, and the direction is listed");
  eq(changesToShow({ before: now, after: flipped, changes: ["lowersBalance"] }, ctxDisplay).join(","), "lowersBalance", "a direction that did change is listed");
  const renoted = { ...flipped, note: "Fixed again" } as unknown as typeof was;
  eq(changesToShow({ before: now, after: renoted, changes: ["lowersBalance", "note"] }, ctxDisplay).join(","), "lowersBalance,note", "…in its place among the others");
  eq(changesToShow({ before: was, after: now, changes: ["lowersBalance", "type"] }).join(","), "lowersBalance,type", "without names to show, every field is listed");
  // c1 converted raises the balance; another device turned the old c1 into an expense, which lowers
  // it. The field is absent on both, yet the choice decides the direction: the row is added.
  const raising = asCorrection(txns[1]) as unknown as typeof was;
  const turned = { ...txns[1], type: "expense" } as unknown as typeof was;
  eq(changesToShow({ before: raising, after: turned, changes: ["type"] }, ctxDisplay).join(","), "type,lowersBalance", "a raising correction against an expense: the direction is listed");
  eq(
    `${showValue("lowersBalance", undefined, raising, ctxDisplay)}|${showValue("lowersBalance", undefined, turned, ctxDisplay)}`,
    "raises it|lowers it",
    "…reading raises it against lowers it",
  );
  const plainIncome = { ...txns[0], type: "income" } as unknown as typeof was;
  eq(changesToShow({ before: txns[0] as unknown as typeof was, after: plainIncome, changes: ["type"] }, ctxDisplay).join(","), "type", "an expense against income, no correction on either side: no direction row");
  eq(humanField("lowersBalance"), "way the correction moves the balance", "the field");
}

section("[corrections] converting a list as a merge writes it");
{
  const stamp = { updatedAt: "2026-12-22T10:00:00.000Z", author: "Asha" };
  eq(withCorrectionsConverted(txns, ctx, stamp), txns, "not converted (no correction of the new type): the same list");
  const mixed = [...converted, entry({ id: "c8", type: "expense", amount: 60, note: CORRECTION_NOTE, excludeFromReports: true })];
  const out = withCorrectionsConverted(mixed, ctx, stamp);
  const c8 = out.find((t) => t.id === "c8");
  eq(`${c8?.type}|${c8?.lowersBalance}|${c8?.amount}|${c8?.updatedAt}|${editTime(c8!)}`, "correction|true|60|2026-12-22T10:00:00.000Z|undefined", "converted: the old one c8 becomes a lowering correction, written then, and edited by no one");
  eq(out.filter((t, i) => t !== mixed[i]).map((t) => t.id).join(","), "c8", "…and nothing else changes");
  eq(withCorrectionsConverted(converted, ctx, stamp), converted, "nothing old left: the same list");
}

section("[corrections] a merge that brings converted data converts this device's old ones in its own write, so it can still be undone");
{
  const tx = (id: string, over: Partial<Transaction> = {}): Transaction => ({
    id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1", amount: 100, currency: "INR", updatedAt: "2026-01-01T00:00:00.000Z", ...over,
  });
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Ravi" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2025-12-31" });
  // This device recorded a correction in the old form (+40) before the tablet converted.
  await store.saveTransaction(tx("mine-old", { type: "income", excludeFromReports: true, note: CORRECTION_NOTE, amount: 40 }));
  await store.saveSettings({ lastSyncedVersion: 5 });
  await store.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
  const files: SnapshotMeta[] = [
    { id: "tablet-file", name: "tablet-file", version: 7, deviceId: "tablet", author: "Asha", savedAt: "2026-01-07T00:00:00.000Z", schemaVersion: 4 },
  ];
  const controller = new SyncController(store, { mergeUndo: memoryUndoKeeper() });
  // The merge's own steps, with the folder stood in for (as merge.test.ts does).
  const c = controller as unknown as { engine: unknown; provider: unknown; codec: unknown; store: { getState: () => { settings: AppSettings } }; engineFolderId: string | null; engineJoinedAt: number };
  const inject = (): void => {
    c.engine = { list: async () => files, getSessionFileId: () => null };
    c.provider = { list: async () => files };
    c.codec = {};
    c.engineFolderId = c.store.getState().settings.drive?.folderId ?? null;
    c.engineJoinedAt = c.store.getState().settings.joinedAtVersion ?? 0;
  };
  for (const name of ["previewMerge", "undoMerge"] as const) {
    const real = controller[name].bind(controller) as (...a: unknown[]) => Promise<unknown>;
    (controller as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
      inject();
      return real(...a);
    };
  }
  inject();
  // The tablet's data: its own correction (-25), converted.
  const remote: SnapshotDoc = {
    schemaVersion: 4,
    version: 7,
    data: {
      people: store.getState().people,
      accounts: store.getState().accounts,
      transactions: [tx("theirs", { type: "correction", lowersBalance: true, excludeFromReports: true, note: CORRECTION_NOTE, amount: 25 })],
    } as never,
  };
  const preview = await controller.previewMerge(remote, "tablet-file");
  const r = await controller.commitMerge(preview, {});
  ok(r.undoable, "the merge can be undone");
  eq(r.correctionsConverted, 1, "it says it converted one, for the message after the merge");
  const settingsSource = readFileSync(new URL("../src/features/portfolio/ui/Settings.tsx", import.meta.url), "utf8");
  ok(
    /converted > 0\s*\? ` It gave \$\{converted === 1 \? "1 balance correction"/.test(settingsSource),
    "and the message after the merge says so",
  );
  const s = store.getState();
  const mine = s.transactions.find((t) => t.id === "mine-old");
  eq(`${mine?.type}|${mine?.lowersBalance ?? "-"}|${mine?.amount}`, "correction|-|40", "this device's old one is converted by the merge itself, raising by 40");
  eq(oldCorrections(s.transactions, correctionContext(s.accounts, s.holdingEvents)).length, 0, "nothing is left for the converter to write after it");
  eq(accountBalances(s.accounts, s.transactions, inr).get("A1"), 1015, "the bank: 1,000 + 40 - 25 = 1,015");
  const undone = await controller.undoMerge().then(
    () => "undone",
    (e: unknown) => (isUndoGone(e) ? "gone" : String(e)),
  );
  eq(undone, "undone", "Undo merge still works");
  const back = store.getState().transactions.find((t) => t.id === "mine-old");
  eq(`${back?.type}|${store.getState().transactions.length}`, "income|1", "…and puts this device's entry back in the old form, alone");
}

section("[corrections] the store converts, and a second time finds nothing");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  for (const a of accounts) await store.saveAccount(a);
  for (const t of txns) await store.saveTransaction(t);
  const before = figures(store.getState().transactions);
  eq((await store.exportDocument()).schemaVersion, 3, "the snapshot says 3 before");
  const version = store.getState().version;
  const started = new Date().toISOString();
  const edited = new Map(store.getState().transactions.map((t) => [t.id, t.updatedAt]));
  eq(await store.convertCorrections(), 3, "three converted (c1, c2, lx)");
  eq(store.getState().version, version + 1, "in one write");
  const now = store.getState().transactions;
  eq(now.filter((t) => t.type === "correction").map((t) => t.id).sort().join(","), "c1,c2,lx", "the three have the new type");
  eq(now.find((t) => t.id === "c2")?.lowersBalance, true, "c2 lowers");
  eq(now.filter((t) => t.type === "correction").every((t) => editTime(t) === Date.parse(edited.get(t.id)!)), true, "each converted entry keeps the time of its last edit: an edit on another device isn't older than that");
  // A fresh edit time, so a merge against a copy still holding the old form suggests the new one.
  eq(now.filter((t) => t.type === "correction").every((t) => (t.updatedAt ?? "") >= started), true, "each converted entry has a new edit time");
  eq(now.find((t) => t.id === "lc")?.type, "income", "money lent in cash is untouched");
  eq(figures(now), before, "every figure is the same");
  eq((await store.exportDocument()).schemaVersion, 4, "the snapshot now says 4");
  eq((await store.exportForPublish()).schemaVersion, 4, "…and so does the one published to the folder");
  eq(await store.convertCorrections(), 0, "a second time: nothing");
  eq(store.getState().version, version + 1, "…and nothing written");
  const later = entry({ id: "c9", type: "income", amount: 40, note: CORRECTION_NOTE, excludeFromReports: true });
  await store.saveTransaction(later);
  eq(await store.convertCorrections(), 1, "an old one another device adds later: converted on its own");
  // Lent to Ravi in cash with the mark the Record dialog sets (lc and lr have none), then the name
  // is cleared.
  await store.saveTransaction({ ...txns[6], id: "marked", lentCash: true });
  await store.deleteTransaction("lc");
  await store.deleteTransaction("lr");
  await store.saveAccount({ ...lent, lentTo: undefined });
  eq(await store.convertCorrections(), 0, "Lent to cleared on converted data: money lent in cash isn't converted");
  eq(store.getState().transactions.find((t) => t.id === "marked")?.type, "income", "…and stays what it was");
}

section("[corrections] the release that carries them");
{
  // The check for older devices reads 1.1.0 as the first version that knows corrections, so this
  // code must not be released under a lower number: every updated device would be named as behind.
  const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
  ok(version === "1.0.0" || isFrom(version, CORRECTIONS_FROM), `package.json says ${version}: 1.0.0 (not released yet), or a release the check counts as up to date`);
  // The same for card payments that stand for a row of a file, first released in 1.2.0.
  ok(version === "1.1.0" || isFrom(version, FILE_PAYMENTS_FROM), `package.json says ${version}: 1.1.0 (not released yet), or a release the import counts as up to date`);
}

done();
