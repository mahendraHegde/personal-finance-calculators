// Two current devices sharing one Drive folder, through the real sync controller, sync engine and
// Drive provider against the pretend Google (_fake-google.ts). What one device records with the
// features of the 2026-12 entries in docs/MIGRATION_HISTORY.md (a deposit's closing sale, dated
// interest rates, a holding's cash link, a balance correction, edit times) has to reach the other
// whole, give the same balances there, and nothing either device recorded may be lost on the way.
//
// A device "syncs" the way the app does it: it looks at the folder (on opening, or Pull latest),
// goes through the review dialog the way a person tapping its main button does (Merge when the
// dialog offers it, else "Bring this device up to date"), accepting the pre-selected choice on
// every conflict, and then publishes. Expected figures are worked out by hand in the comments.

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { correctionEntry } from "../src/features/portfolio/domain/balance-correction";
import { CORRECTIONS_FROM, correctionsConverted } from "../src/features/portfolio/domain/corrections";
import { closingSale, currentHoldingValue, netUnits } from "../src/features/portfolio/domain/holdings";
import { AUTO_VALUATION_NOTE, autoValuationId } from "../src/features/portfolio/domain/prices";
import { keptTwice } from "../src/features/portfolio/domain/recorded-twice";
import { nextInterestHistory, storedSchedule } from "../src/features/portfolio/domain/interest-terms";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import { SOL_MINT } from "../src/features/portfolio/domain/solana";
import { unreadHoldings, type UnreadAnswer } from "../src/features/portfolio/domain/wallet-watch";
import { linkKey, planWalletRefresh } from "../src/features/portfolio/domain/wallets";
import { answeredPlan, NO_ANSWERS, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { planTransactionImport, toCanonicalTxnRows } from "../src/features/portfolio/domain/import/transactions";
import type { Account, Holding, HoldingEvent, OnchainLink, Transaction } from "../src/features/portfolio/model/types";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { PortfolioState } from "../src/features/portfolio/state/store";
import type { SyncStatus } from "../src/features/portfolio/state/sync-controller";
import type { FxTable } from "../src/lib/money/currency";
import type { GoogleAccount } from "../src/lib/google/drive-identity";
import { conflictKey, newerHere, planMerge, settleDeletions, type ConflictChoice, type DeletionChoice, type MergeConflict } from "../src/lib/sync/merge";
import { createPortfolioStore, recomputedFields } from "../src/features/portfolio/state/store";
import { asksForFoldersPassword } from "../src/features/portfolio/ui/sync-readings";
import { isUnsaid } from "../src/features/portfolio/domain/owed";
import { figuresForMerge, figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { MergeModal } from "../src/features/portfolio/ui/MergeModal";
import { answerUnlisted, answerUnread } from "../src/features/portfolio/ui/wallet-refresh";
import { base58Encode } from "../src/lib/solana/address";
import { parseCsvTable } from "../src/lib/util/csv";
import { API_KEY, device, openAgain, pretendGoogle, settle, type Device, type FakeGoogle } from "./_fake-google";
import { done, eq, near, ok, section } from "./_harness";

const PASSWORD = "the family password";
const INR: FxTable = { base: "INR", rates: { INR: 1 } };
/** Edit times come from the device's clock: a short wait puts a later edit at a later time. */
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

/** A new device set up the way a person would: connect Google as `account`, pick `folder`, enter
 *  the password, and load what the folder holds. */
async function connected(google: FakeGoogle, account: GoogleAccount, folder: string): Promise<Device> {
  const d = await device(google);
  d.window.signsIn(account);
  d.picker.picks(folder);
  await d.sync.connectFolder(API_KEY);
  await d.sync.setupVault(PASSWORD);
  await d.sync.startupCheck();
  return d;
}

interface Synced {
  /** How the folder's data came in: nothing new, loaded by itself, through the review's replace,
   *  or through its merge. */
  pulled: "up-to-date" | "applied" | "replaced" | "merged";
  /** The conflicts the merge asked about, when there was one. */
  conflicts: MergeConflict[];
}

/** The review dialog, as a person tapping its main button goes through it (DiffModal's rules):
 *  Merge is offered when replacing would lose something here or other snapshots are still
 *  unread, and then taken with the pre-selected choices; otherwise the only way on is to load
 *  the snapshot ("Bring this device up to date"). */
async function review(d: Device, deletions: Record<string, DeletionChoice>): Promise<Synced> {
  const remote = await d.sync.checkRemote();
  if (!remote) throw new Error("nothing to review");
  const s = remote.diff.summary;
  // As DiffModal: a record whose copy here is the newer one would be undone by loading (BUG-05).
  const wouldLoseLocal = s.removed > 0 || (remote.hasLocalChanges && s.modified > 0) || newerHere(remote.diff, recomputedFields) > 0;
  // As DiffModal: Merge is offered too when loading would bring back what this device deleted.
  const comingBack = remote.deletions.some((x) => x.deletedOn === "here" && x.suggestion === "delete");
  const mergeOffered = (s.changed && wouldLoseLocal) || remote.outstandingOthers > 0 || comingBack;
  if (!mergeOffered) {
    await d.sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, { listing: remote.listing });
    return { pulled: "replaced", conflicts: [] };
  }
  const preview = await d.sync.previewMerge(remote.doc, remote.fileId);
  // The pre-selected choices, for conflicts and for records one device deleted alike.
  const choices: Record<string, ConflictChoice> = {};
  await d.sync.commitMerge(preview, choices, deletions);
  return { pulled: "merged", conflicts: preview.plan.conflicts };
}

/** The device syncs: looks at the folder, reviews what needs it, then publishes its own work. `deletions`: what is
 *  picked by hand for a record that one device deleted. */
async function syncs(d: Device, deletions: Record<string, DeletionChoice> = {}): Promise<Synced> {
  const look = await d.sync.startupCheck();
  let out: Synced = { pulled: look.kind === "applied" ? "applied" : "up-to-date", conflicts: [] };
  if (look.kind === "review") out = await review(d, deletions);
  else if (look.kind !== "up-to-date" && look.kind !== "applied") throw new Error(`the look at the folder said ${look.kind}`);
  if (d.store.getState().dirty) await d.sync.syncNow();
  const status = d.sync.getStatus();
  if (status.phase !== "ready") throw new Error(`sync stopped: ${status.message ?? status.phase}`);
  return out;
}

type Data = Pick<PortfolioState, "people" | "accounts" | "categories" | "transactions" | "holdings" | "holdingEvents">;
const KINDS = ["people", "accounts", "categories", "transactions", "holdings", "holdingEvents"] as const;
const data = (d: Device): Data => d.store.getState();

/** Every record on a device, as "collection/id". */
function ids(d: Device): Set<string> {
  const out = new Set<string>();
  for (const k of KINDS) for (const r of data(d)[k]) out.add(`${k}/${r.id}`);
  return out;
}
const missing = (want: Set<string>, have: Set<string>): string[] => [...want].filter((x) => !have.has(x)).sort();

/** A record without the fields that say when or by whom it was written, with sorted keys. */
function content(rec: object): string {
  const skip = new Set(["updatedAt", "editedAt", "author"]);
  return JSON.stringify(rec, (k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(v).sort()) if (!(k === "" && skip.has(key))) sorted[key] = (v as Record<string, unknown>)[key];
      return sorted;
    }
    return v;
  });
}
/** The records that differ between two devices, by content. */
function differences(a: Device, b: Device): string[] {
  const out: string[] = [];
  for (const k of KINDS) {
    const theirs = new Map<string, object>(data(b)[k].map((r) => [r.id, r]));
    for (const r of data(a)[k]) {
      const t = theirs.get(r.id);
      if (!t || content(r) !== content(t)) out.push(`${k}/${r.id}`);
    }
  }
  return out.sort();
}

/** The bank's balance as the app works it out: its entries and the linked holdings' movements,
 *  without interest, or with the interest estimated up to `asOf`. */
function bank(d: Device, asOf?: string): number {
  const s = d.store.getState();
  const moved = cashMovements(s.holdings, s.holdingEvents, s.accounts, "2026-12-31");
  return accountBalances(s.accounts, s.transactions, INR, asOf, moved).get("BANK") ?? Number.NaN;
}

const account = (d: Device): Account => d.store.getState().accounts.find((a) => a.id === "BANK")!;
const holding = (d: Device, id: string): Holding | undefined => d.store.getState().holdings.find((h) => h.id === id);
const events = (d: Device, holdingId: string): HoldingEvent[] => d.store.getState().holdingEvents.filter((e) => e.holdingId === holdingId);
const txn = (d: Device, id: string | undefined): Transaction | undefined => d.store.getState().transactions.find((t) => t.id === id);
const expense = (id: string, date: string, amount: number): Transaction => ({
  id, date, type: "expense", accountId: "BANK", personId: "p1", amount, currency: "INR", note: "Groceries", updatedAt: "",
});

const google = pretendGoogle();
const asha = google.account("asha@example.com");
google.folder("F1", "Family", asha);
/** Every record either device has held at any point, as "collection/id". */
const ever = new Set<string>();
const seen = (...ds: Device[]): void => {
  for (const d of ds) for (const x of ids(d)) ever.add(x);
};

section("[two devices] the phone records a person, a bank account, two deposits and a share holding; the tablet joins");
const phone = await connected(google, asha, "F1");
await phone.store.savePerson({ id: "p1", name: "Asha" });
await phone.store.saveAccount({
  id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1",
  openingBalance: 100000, openingBalanceDate: "2026-01-01", interest: { ratePct: 4, frequency: "annually" },
});
const deposit = (id: string, name: string, ratePct: number, maturityDate: string): Holding => ({
  id, name, personId: "p1", accountId: "BANK", assetClass: "debt", currency: "INR", incomeMode: "accumulating",
  fd: { ratePct, compounding: "annually", maturityDate },
});
await phone.store.saveHolding(deposit("FD1", "Deposit 1", 7, "2026-06-30"));
await phone.store.saveHoldingEvent({ id: "o1", holdingId: "FD1", date: "2026-01-01", type: "opening", amount: 50000 });
await phone.store.saveHolding(deposit("FD2", "Deposit 2", 6, "2026-09-30"));
await phone.store.saveHoldingEvent({ id: "o2", holdingId: "FD2", date: "2026-01-01", type: "opening", amount: 30000 });
await phone.store.saveHolding({ id: "EQ", name: "Index fund", personId: "p1", accountId: "BANK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
await phone.store.saveHoldingEvent({ id: "b0", holdingId: "EQ", date: "2026-02-01", type: "buy", units: 10, price: 100 });
await syncs(phone);
const tablet = await connected(google, asha, "F1");
seen(phone, tablet);
eq(missing(ids(phone), ids(tablet)).join(","), "", "the tablet loaded every record the phone has");
eq(differences(phone, tablet).join(","), "", "…with the same content");
// Nothing has moved yet: the opening balance alone.
eq(bank(phone), 100000, "the bank holds its opening balance on the phone");
eq(bank(tablet), 100000, "…and on the tablet");

section("[two devices] the phone settles one deposit into the bank and renews the other; the tablet, with an edit of its own, merges");
await tablet.store.saveTransaction(expense("e1", "2026-03-01", 500)); // not synced yet
await tick();
await phone.store.settleFd("FD1", { mode: "withdraw", date: "2026-06-30", accountId: "BANK", amount: 53500, rate: 1 });
await phone.store.settleFd("FD2", {
  mode: "renew",
  date: "2026-09-30",
  payout: 32000,
  deposits: [{ name: "Deposit 2 renewed", amount: 30000, ratePct: 6.5, compounding: "annually", startDate: "2026-09-30", maturityDate: "2027-09-30" }],
  rest: { accountId: "BANK", rate: 1 },
});
eq((await syncs(phone)).pulled, "up-to-date", "(the phone publishes; nothing new in the folder)");
const merged = await syncs(tablet);
eq(merged.pulled, "merged", "the tablet has an unsynced edit, so the review offers a merge");
eq(
  merged.conflicts.map((c) => `${c.collection}/${c.id}:${c.suggestion}:${c.suggestionFromTimestamps}`).sort().join(","),
  "holdings/FD1:theirs:true,holdings/FD2:theirs:true",
  "both deposits differ, and each starts on the phone's copy, the newer by its edit time (BUG-05)",
);
eq((await syncs(phone)).pulled, "applied", "the phone then loads the tablet's entry by itself");
seen(phone, tablet);
for (const d of [tablet, phone]) {
  const who = d === tablet ? "tablet" : "phone";
  const s1 = closingSale(events(d, "FD1"));
  const t1 = txn(d, s1?.txnId);
  ok(holding(d, "FD1")?.archived === true, `${who}: deposit 1 is archived`);
  eq(`${s1?.date}|${s1?.amount}|${s1?.closes}`, "2026-06-30|53500|true", `${who}: …with its closing sale`);
  eq(`${t1?.type}|${t1?.accountId}|${t1?.amount}|${t1?.excludeFromReports}`, "income|BANK|53500|true", `${who}: …tied to the 53,500 that arrived in the bank`);
  const s2 = closingSale(events(d, "FD2"));
  const t2 = txn(d, s2?.txnId);
  ok(holding(d, "FD2")?.archived === true, `${who}: deposit 2 is archived`);
  eq(`${s2?.date}|${s2?.amount}|${s2?.closes}`, "2026-09-30|32000|true", `${who}: …with a closing sale for the whole payout`);
  // 32,000 paid out, 30,000 into the new deposit: 2,000 is left for the bank.
  eq(`${t2?.type}|${t2?.amount}|${t2?.date}`, "income|2000|2026-09-30", `${who}: …tied to the 2,000 rest paid into the bank`);
  const renewed = d.store.getState().holdings.filter((h) => h.name === "Deposit 2 renewed");
  eq(renewed.length, 1, `${who}: one renewed deposit`);
  const opening = renewed[0] ? events(d, renewed[0].id)[0] : undefined;
  eq(`${renewed[0]?.archived}|${opening?.type}|${opening?.date}|${opening?.amount}`, "undefined|opening|2026-09-30|30000", `${who}: …active, opened with 30,000 on the settle day`);
}
eq(differences(phone, tablet).join(","), "", "both devices hold the same records");
// 100,000 opening, less the tablet's 500, plus 53,500 from deposit 1 and the 2,000 rest.
eq(bank(phone), 155000, "the bank: 100,000 - 500 + 53,500 + 2,000 = 155,000 on the phone");
eq(bank(tablet), 155000, "…and on the tablet");

section("[two devices] the tablet records a new rate from a date and corrects the balance; the phone gets both");
{
  // The account form's "A new rate from" 1 July: 4% stays for the months before, 3% from then.
  const before = account(tablet);
  const next = nextInterestHistory(storedSchedule(before), { ratePct: 3 }, { kind: "new", from: "2026-07-01" });
  await tablet.store.saveAccount({ ...before, interest: { ratePct: next.ratePct, frequency: "annually" }, interestHistory: next.history });
  // The bank showed 250 less on 30 November (its charges): one entry for the difference.
  const fix = correctionEntry(account(tablet), -250, "2026-11-30", "", "c1", false);
  if (!fix) throw new Error("no correction entry");
  await tablet.store.saveTransaction(fix);
}
eq((await syncs(tablet)).pulled, "up-to-date", "(the tablet publishes)");
eq((await syncs(phone)).pulled, "replaced", "the phone, with nothing of its own, loads the tablet's snapshot");
seen(phone, tablet);
eq(JSON.stringify(account(phone).interestHistory), '[{"from":"","ratePct":4},{"from":"2026-07-01","ratePct":3}]', "the phone has the dated rates");
eq(account(phone).interest?.ratePct, 3, "…and the current rate older copies read is the new one");
const c1 = txn(phone, "c1");
eq(`${c1?.type}|${c1?.amount}|${c1?.date}|${c1?.excludeFromReports}|${c1?.note}`, "expense|250|2026-11-30|true|Balance correction", "the phone has the correction, out of the reports");
eq(differences(phone, tablet).join(","), "", "both devices hold the same records");
eq(bank(phone), 154750, "the bank: 155,000 - 250 = 154,750 on the phone");
eq(bank(tablet), 154750, "…and on the tablet");
{
  // Interest to 1 December, credited yearly from 1 January (none credited yet), on each day's
  // balance: 4% until 1 July, 3% from then. Balance changes: -500 on 1 Mar, +53,500 on 30 Jun,
  // +2,000 on 30 Sep, -250 on 30 Nov. Days: 1 Jan to 1 Mar 59, to 30 Jun 121, to 1 Jul 1,
  // to 30 Sep 91, to 30 Nov 61, to 1 Dec 1 (334 in all).
  //   100,000 x 4% x 59 = 236,000      99,500 x 4% x 121 = 481,580    153,000 x 4% x 1 = 6,120
  //   153,000 x 3% x 91 = 417,690     155,000 x 3% x 61 = 283,650    154,750 x 3% x 1 = 4,642.5
  // Sum 1,429,682.5 / 365 = 3,916.938...
  const interest = 1429682.5 / 365;
  near(bank(phone, "2026-12-01"), 154750 + interest, 1e-9, "with interest to 1 December on the phone (4% to July, 3% after)");
  near(bank(tablet, "2026-12-01"), 154750 + interest, 1e-9, "…and on the tablet");
}

section("[two devices] the tablet converts its corrections (B28): the phone gets the new type and the same balance, and records its own in the new form");
{
  // The phone's sync files say "dev" here (the tests run no release), so the check names it.
  const behind = await tablet.sync.devicesBefore(CORRECTIONS_FROM);
  eq(behind?.map((d) => `${d.author}:${d.appVersion}`).join(","), "me:dev", "the check before converting names the phone (it syncs as \"me\"), a development copy");
  const payouts = (d: Device): string =>
    d.store.getState().transactions.filter((t) => t.type === "income").map((t) => t.id).sort().join(",");
  const before = payouts(tablet);
  eq(await tablet.store.convertCorrections(), 1, "the tablet converts the one correction (c1); the deposit payouts are left alone");
  eq(payouts(tablet), before, "…which are still income");
  eq((await tablet.store.exportForPublish()).schemaVersion, 4, "the snapshot it publishes says 4");
  eq((await syncs(tablet)).pulled, "up-to-date", "(the tablet publishes)");
  eq((await syncs(phone)).pulled, "replaced", "the phone, with nothing of its own, loads it after the review an edit from elsewhere gets");
  const c1 = txn(phone, "c1");
  eq(`${c1?.type}|${c1?.lowersBalance}|${c1?.amount}|${c1?.excludeFromReports}`, "correction|true|250|true", "the phone has c1 as a correction that lowers by 250");
  eq(differences(phone, tablet).join(","), "", "both devices hold the same records");
  eq(bank(phone), 154750, "the bank is still 154,750 on the phone");
  eq(bank(tablet), 154750, "…and on the tablet");
  // The bank showed 100 more on 1 December: the phone records it in the new form.
  const fix = correctionEntry(account(phone), 100, "2026-12-01", "", "c2", correctionsConverted(phone.store.getState().transactions));
  if (!fix) throw new Error("no correction entry");
  await phone.store.saveTransaction(fix);
  eq((await syncs(phone)).pulled, "up-to-date", "(the phone publishes)");
  eq((await syncs(tablet)).pulled, "applied", "the tablet loads it by itself on start: an addition, in a snapshot saying 4, which this version reads");
  eq(`${txn(tablet, "c2")?.type}|${txn(tablet, "c2")?.lowersBalance ?? "-"}`, "correction|-", "a correction that raises, on the tablet");
  eq(bank(tablet), 154850, "the bank: 154,750 + 100 = 154,850 on the tablet");
  eq(bank(phone), 154850, "…and on the phone");
  // Back to where the rest of these steps expect it.
  await phone.store.deleteTransaction("c2");
  await syncs(phone);
  await syncs(tablet);
  eq(bank(tablet), 154750, "(c2 deleted again: 154,750 on both)");
}

section("[two devices] a holding linked to the bank: a buy taken out of it gives the same balance on both");
// The buy form's "Take it out of" Savings, on a holding with no link yet: the link starts on the
// buy's day, so the February buy stays out. A later buy is marked as paid from somewhere else.
await phone.store.saveHoldingEventWithLink(
  { id: "b1", holdingId: "EQ", date: "2026-08-01", type: "buy", units: 20, price: 150, fee: 10 },
  { accountId: "BANK", from: "2026-08-01" },
);
await phone.store.saveHoldingEvent({ id: "b2", holdingId: "EQ", date: "2026-08-15", type: "buy", units: 5, price: 160, cashElsewhere: true });
await syncs(phone);
eq((await syncs(tablet)).pulled, "replaced", "the tablet loads the phone's snapshot");
seen(phone, tablet);
eq(`${holding(tablet, "EQ")?.cashAccountId}|${holding(tablet, "EQ")?.cashLinkFrom}`, "BANK|2026-08-01", "the tablet has the link and its start");
eq(events(tablet, "EQ").find((e) => e.id === "b2")?.cashElsewhere, true, "…and the buy marked as paid from elsewhere");
for (const d of [phone, tablet]) {
  const s = d.store.getState();
  const moved = cashMovements(s.holdings, s.holdingEvents, s.accounts, "2026-12-31");
  // 20 x 150 + 10 fee = 3,010 out on 1 August; the February buy is before the link, the August
  // 15 buy is marked.
  eq(moved.map((m) => `${m.eventId}:${m.date}:${m.amount}`).join(","), "b1:2026-08-01:-3010", `${d === phone ? "phone" : "tablet"}: one movement, the linked buy`);
}
eq(differences(phone, tablet).join(","), "", "both devices hold the same records");
eq(bank(phone), 151740, "the bank: 154,750 - 3,010 = 151,740 on the phone");
eq(bank(tablet), 151740, "…and on the tablet");

section("[two devices] both edit the same account offline: the merge pre-selects the newer copy by its edit time");
await phone.store.saveAccount({ ...account(phone), name: "Joint savings" });
await phone.store.saveTransaction(expense("e2", "2026-12-05", 1000));
await tick();
await tablet.store.saveAccount({ ...account(tablet), openingBalance: 100500 });
await tablet.store.saveTransaction(expense("e3", "2026-12-06", 300));
eq((await syncs(tablet)).pulled, "up-to-date", "(the tablet publishes first)");
const both = await syncs(phone);
eq(both.pulled, "merged", "the phone has its own edits, so the review offers a merge");
const onBank = both.conflicts.find((c) => c.id === "BANK");
eq(both.conflicts.length, 1, "one conflict: the account");
eq(`${onBank?.suggestion}|${onBank?.suggestionFromTimestamps}|${onBank?.changedFields.join("+")}`, "theirs|true|name+openingBalance", "it starts on the tablet's copy, the later edit, and shows both fields");
eq((await syncs(tablet)).pulled, "applied", "the tablet loads the phone's merge by itself");
seen(phone, tablet);
// One edit time covers the whole record (Known limits): the newer copy wins whole, so the phone's
// earlier rename is not kept by the defaults. The dialog shows both copies.
eq(`${account(phone).name}|${account(phone).openingBalance}`, "Savings|100500", "the phone has the tablet's copy");
eq(`${account(tablet).name}|${account(tablet).openingBalance}`, "Savings|100500", "…and so does the tablet");
ok(txn(phone, "e2") !== undefined && txn(phone, "e3") !== undefined, "the phone has both devices' new entries");
ok(txn(tablet, "e2") !== undefined && txn(tablet, "e3") !== undefined, "…and so does the tablet");
// 151,740 + 500 more opening balance - 1,000 - 300.
eq(bank(phone), 150940, "the bank: 151,740 + 500 - 1,000 - 300 = 150,940 on the phone");
eq(bank(tablet), 150940, "…and on the tablet");

section("[two devices] nothing either device recorded was lost, and both hold the same data");
eq(missing(ever, ids(phone)).join(","), "", `every record either device ever held is on the phone (${ever.size})`);
eq(missing(ever, ids(tablet)).join(","), "", "…and on the tablet");
eq(differences(phone, tablet).join(","), "", "the two devices hold the same content");
const laptop = await connected(google, asha, "F1");
eq(missing(ever, ids(laptop)).join(","), "", "a new device joining the folder gets every record");
eq(differences(laptop, phone).join(","), "", "…with the same content");
near(bank(laptop, "2026-12-01"), bank(phone, "2026-12-01"), 1e-12, "…and the same balance with interest");

section("[two devices] data saved before edit times existed: one device's edit survives the other's merge (BUG-71)");
{
  // A second family folder, so nothing above is touched. Its data is written the way a restore or
  // an older copy of the app left it: no `editedAt` on any record, on either device.
  google.folder("F2", "Family 2", asha);
  const phone2 = await connected(google, asha, "F2");
  await phone2.store.applyDocument(
    {
      schemaVersion: SCHEMA.version,
      version: 1,
      data: {
        people: [{ id: "p1", name: "Asha" }],
        accounts: [{ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" }],
        categories: [],
        transactions: [],
        holdings: [{ id: "FD1", name: "Deposit 1", personId: "p1", accountId: "BANK", assetClass: "debt", currency: "INR", incomeMode: "accumulating", fd: { ratePct: 7, compounding: "annually", maturityDate: "2026-06-30" } }],
        holdingEvents: [{ id: "o1", holdingId: "FD1", date: "2026-01-01", type: "opening", amount: 50000 }],
      } as never,
    },
    { dirty: true },
  );
  await syncs(phone2);
  const tablet2 = await connected(google, asha, "F2");
  ok(account(tablet2).editedAt === undefined, "the tablet's copy of the account has no edit time");
  // The tablet records an expense of 500 and doesn't sync yet. The phone corrects the opening
  // balance from 1,000 to 2,500 and settles the deposit into the bank for 53,500, then syncs.
  await tablet2.store.saveTransaction(expense("e-legacy", "2026-03-01", 500));
  await tick();
  await phone2.store.saveAccount({ ...account(phone2), openingBalance: 2500 });
  await phone2.store.settleFd("FD1", { mode: "withdraw", date: "2026-06-30", accountId: "BANK", amount: 53500, rate: 1 });
  await syncs(phone2);
  eq(bank(phone2), 56000, "the phone's bank: 2,500 + 53,500 = 56,000");
  // The tablet merges with the pre-selected choices. Its copies of the account and the deposit have
  // no edit time and the phone's have one, so the phone's (the edited ones) are pre-selected.
  const m = await syncs(tablet2);
  eq(m.pulled, "merged", "the tablet merges (it has its own unsynced expense)");
  const onBank2 = m.conflicts.find((c) => c.collection === "accounts" && c.id === "BANK");
  eq(onBank2?.suggestion, "theirs", "the account: the phone's edited copy is pre-selected");
  ok(onBank2?.suggestionFromOneTimestamp === true, "…because only that copy has an edit time");
  eq(m.conflicts.find((c) => c.collection === "holdings" && c.id === "FD1")?.suggestion, "theirs", "the deposit: the phone's settled copy is pre-selected");
  eq(account(tablet2).openingBalance, 2500, "the tablet keeps the corrected opening balance of 2,500");
  ok(holding(tablet2, "FD1")?.archived === true, "…and the deposit stays settled, so it isn't counted beside its payout");
  // 2,500 opening + 53,500 payout - 500 expense. With the stale copies it was 1,000 + 53,500 - 500 = 54,000.
  eq(bank(tablet2), 55500, "the tablet's bank: 2,500 + 53,500 - 500 = 55,500");
  // The phone then gets the tablet's expense and keeps its own edits.
  await syncs(phone2);
  eq(account(phone2).openingBalance, 2500, "the phone still has the opening balance it corrected");
  eq(bank(phone2), 55500, "the phone's bank: 55,500, the same as the tablet's");
  eq(differences(phone2, tablet2).join(","), "", "the two devices hold the same content");
}

section("[two devices] a merge elsewhere kept an older copy: the device with the newer edit is asked, not overwritten");
{
  // A third folder. Data from before edit times existed, as in the section above.
  google.folder("F3", "Family 3", asha);
  const phone3 = await connected(google, asha, "F3");
  await phone3.store.applyDocument(
    {
      schemaVersion: SCHEMA.version,
      version: 1,
      data: {
        people: [{ id: "p1", name: "Asha" }],
        accounts: [{ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" }],
        categories: [],
        transactions: [],
        holdings: [],
        holdingEvents: [],
      } as never,
    },
    { dirty: true },
  );
  await syncs(phone3);
  const tablet3 = await connected(google, asha, "F3");
  // The tablet records an expense of 500. The phone corrects the opening balance to 2,500 and syncs.
  await tablet3.store.saveTransaction(expense("e-kept", "2026-03-01", 500));
  await tick();
  await phone3.store.saveAccount({ ...account(phone3), openingBalance: 2500 });
  await syncs(phone3);
  // The tablet merges and keeps its own copy of the account: what an older version of the app
  // pre-selected, or a person's pick. It publishes the older copy.
  const remote = await tablet3.sync.checkRemote();
  if (!remote) throw new Error("the tablet sees no snapshot");
  const preview = await tablet3.sync.previewMerge(remote.doc, remote.fileId);
  eq(preview.plan.conflicts.map((c) => `${conflictKey(c)}|${c.suggestion}`).join(","), "accounts:BANK|theirs", "the tablet is asked about the account, the phone's copy pre-selected");
  await tablet3.sync.commitMerge(preview, { [conflictKey({ collection: "accounts", id: "BANK" })]: "mine" }, {});
  await tablet3.sync.syncNow();
  eq(account(tablet3).openingBalance, 1000, "the tablet kept its older copy: 1,000");
  // The phone has nothing unsynced. Its review used to offer only "Bring this device up to date",
  // which put 1,000 back on the one device that still had 2,500.
  const look = await phone3.sync.checkRemote();
  eq(look?.hasLocalChanges, false, "the phone has nothing unsynced");
  eq(look ? newerHere(look.diff) : -1, 1, "its review counts 1 record whose copy here is newer: the account");
  const m = await syncs(phone3);
  eq(m.pulled, "merged", "so the review offers Merge, and a person taking the main button merges");
  const onBank3 = m.conflicts.find((c) => c.collection === "accounts" && c.id === "BANK");
  eq(`${onBank3?.suggestion}|${onBank3?.suggestionFromOneTimestamp}`, "mine|true", "the merge pre-selects the phone's copy, the only one with an edit time");
  eq(account(phone3).openingBalance, 2500, "the phone keeps the corrected opening balance");
  eq(bank(phone3), 2000, "the phone's bank: 2,500 - 500 = 2,000");
  await syncs(tablet3);
  eq(account(tablet3).openingBalance, 2500, "the tablet then loads it: 2,500");
  eq(bank(tablet3), 2000, "the tablet's bank: 2,000");
  eq(differences(phone3, tablet3).join(","), "", "the two devices hold the same content");
}

section("[two devices] both upload at the same moment, and the other device's file gets the LOWER number");
{
  google.folder("F4", "Family 4", asha);
  const phone4 = await connected(google, asha, "F4");
  await phone4.store.savePerson({ id: "p1", name: "Asha" });
  await phone4.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
  await syncs(phone4);
  const tablet4 = await connected(google, asha, "F4");
  // The phone records two expenses, so its next file has the higher number. The tablet corrects
  // the opening balance to 2,500.
  await phone4.store.saveTransaction(expense("race-1", "2026-03-01", 10));
  await phone4.store.saveTransaction(expense("race-2", "2026-03-02", 20));
  await tick();
  await tablet4.store.saveAccount({ ...account(tablet4), openingBalance: 2500 });
  // The phone looks at the folder, finds nothing new, and starts its upload, which is slow. The
  // tablet does its whole sync meanwhile; the phone's upload lands after.
  const slow = google.holdNext(/^(POST|PATCH) \/upload\/files/);
  const phonePush = phone4.sync.syncNow();
  await slow.reached;
  await tablet4.sync.syncNow();
  ok(!tablet4.store.getState().dirty, "(the tablet's upload went through first)");
  slow.release();
  await phonePush;
  const versions = google.files("F4", "portfolio").map((f) => Number(f.appProperties.version)).sort((a, b) => a - b);
  ok(versions.length === 2 && versions[0] < versions[1], `(two files, the tablet's with the lower number: ${versions.join(", ")})`);
  // The phone's check after its upload saw a file it never read. Before, only a number at or above
  // its own counted, so it marked itself synced past the tablet's file: the 2,500 was never read
  // here, and the tablet, with nothing unsynced, was later offered only to load the phone's 1,000.
  const status = phone4.sync.getStatus();
  eq(status.phase, "error", "the phone does not count itself synced");
  ok(/another device synced at the same time/.test(status.message ?? ""), `…and says why: "${status.message}"`);
  ok(phone4.store.getState().dirty, "…so its expenses are still to be sent");
  // The phone then reads the tablet's file: a review, a merge with the defaults, an upload.
  const m4 = await syncs(phone4);
  eq(m4.pulled, "merged", "the phone merges the tablet's file");
  eq(account(phone4).openingBalance, 2500, "the phone has the tablet's 2,500");
  eq(bank(phone4), 2470, "the phone's bank: 2,500 - 10 - 20 = 2,470");
  eq((await syncs(tablet4)).pulled, "applied", "the tablet loads the phone's merge by itself");
  eq(bank(tablet4), 2470, "the tablet's bank: 2,470");
  eq(differences(phone4, tablet4).join(","), "", "the two devices hold the same content");
}

section("[two devices] a restore removes more rows than the deletion list holds: the rest are named, not loaded silently");
{
  google.folder("F5", "Family 5", asha);
  const phone5 = await connected(google, asha, "F5");
  await phone5.store.savePerson({ id: "p1", name: "Asha" });
  await phone5.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
  await phone5.store.saveTransaction(expense("good-1", "2026-03-01", 100));
  const backup = await phone5.store.exportDocument(); // the backup taken before a bad import
  // The bad import: 3,500 rows of 1, last changed on 1 March.
  const bad = Array.from({ length: 3500 }, (_, i): Transaction => ({ ...expense(`bad-${i}`, "2026-03-01", 1), updatedAt: "2026-03-01T00:00:00.000Z" }));
  const withBad = await phone5.store.exportDocument();
  await phone5.store.applyDocument({ ...withBad, data: { ...withBad.data, transactions: [...withBad.data.transactions, ...bad] } }, { dirty: true });
  await syncs(phone5);
  const tablet5 = await connected(google, asha, "F5");
  eq(tablet5.store.getState().transactions.length, 3501, "(the tablet loaded the 3,501 rows)");
  // The phone restores the backup: 3,500 rows removed, more than the 3,000 the list holds.
  await phone5.store.applyDocument(backup, { dirty: true, recordRemoved: true });
  const forgot = phone5.store.getState().settings.deletionsForgottenBefore;
  eq(`${phone5.store.getState().settings.deletions?.length}|${forgot !== undefined}`, "3000|true", "the phone lists 3,000 and keeps the time up to which it forgot the rest");
  await syncs(phone5);
  // A laptop joins now and loads the phone's snapshot as it is: it learns the time with the list.
  const laptop5 = await connected(google, asha, "F5");
  eq(laptop5.store.getState().settings.deletionsForgottenBefore, forgot, "a device that loads the snapshot learns the time too");
  // The tablet, with an expense of its own, merges. 3,000 rows are asked about and deleted by
  // default; the other 500 are not on the list, so they are kept as before, and now named.
  await tablet5.store.saveTransaction(expense("tablet-1", "2026-03-05", 5));
  const remote = await tablet5.sync.checkRemote();
  if (!remote) throw new Error("the tablet sees no snapshot");
  const preview = await tablet5.sync.previewMerge(remote.doc, remote.fileId);
  eq(preview.plan.deletions.length, 3000, "the tablet's merge asks about the 3,000 listed");
  eq(`${preview.plan.maybeDeleted.length}|${preview.plan.maybeDeleted.every((m) => m.deletedOn === "there" && m.id.startsWith("bad-"))}`, "500|true", "and names the other 500 as possibly deleted on the phone");
  eq(preview.plan.forgottenBefore.there, forgot, "…up to the time the phone forgot them");
  await tablet5.sync.commitMerge(preview, {}, {});
  await tablet5.sync.syncNow();
  const badOn = (d: Device): number => d.store.getState().transactions.filter((t) => t.id.startsWith("bad-")).length;
  eq(badOn(tablet5), 500, "with the defaults the tablet keeps those 500, as before: they are named, not removed");
  eq(tablet5.store.getState().settings.deletionsForgottenBefore, forgot, "the tablet learned the time, and passes it on");
  // The phone used to load the 500 back by itself at start-up. Now it stops to ask.
  const look = await phone5.sync.startupCheck();
  eq(look.kind, "review", "the phone's start-up check stops to ask instead of loading them");
  const back = await phone5.sync.checkRemote();
  eq(`${back?.forgotten?.added}|${back?.forgotten?.before === forgot}`, "500|true", "its review counts the 500 as possibly deleted here");
  eq(badOn(phone5), 0, "nothing came back on the phone by itself");
  eq((await laptop5.sync.startupCheck()).kind, "review", "nor on the laptop, which only loaded: it stops to ask too");
  eq(`${badOn(laptop5)}|${(await laptop5.sync.checkRemote())?.forgotten?.added}`, "0|500", "…and names the same 500");
  // Records added after the time are not flagged: the tablet's own expense is not among the 500.
  eq(back?.diff.summary.added, 501, "(the review adds 501: the 500 and the tablet's expense)");
  // The person loads it (the review's own button): the 500 come back, as the review says.
  await review(phone5);
  eq(badOn(phone5), 500, "loading brings the 500 back, as the review said it would");
  // The tablet's price refresh writes a value without an edit time, on purpose. It was created
  // after the time, so it can't be a forgotten deletion: start-up loads it by itself, as before.
  await tablet5.store.saveHolding({ id: "EQ5", name: "Index fund", personId: "p1", accountId: "BANK", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await tablet5.store.saveHoldingEvent({ id: "b5", holdingId: "EQ5", date: "2026-02-01", type: "buy", units: 10, price: 100 });
  await tablet5.store.addValuations([{ id: autoValuationId("EQ5", "2026-03-10"), holdingId: "EQ5", date: "2026-03-10", type: "valuation", amount: 1200, price: 120, note: AUTO_VALUATION_NOTE }]);
  const mark = tablet5.store.getState().holdingEvents.find((e) => e.id === autoValuationId("EQ5", "2026-03-10"));
  eq(`${mark !== undefined}|${mark?.editedAt}`, "true|undefined", "(the refreshed value carries no edit time)");
  await tablet5.sync.syncNow();
  eq((await phone5.sync.startupCheck()).kind, "applied", "the phone loads the tablet's price refresh by itself: it was written after the time");
  eq(phone5.store.getState().holdingEvents.some((e) => e.id === autoValuationId("EQ5", "2026-03-10")), true, "…and has it");
}

section("[two devices] a merge is sent by itself a few seconds later, as the merge screen says");
{
  google.folder("F6", "Family 6", asha);
  const phone6 = await connected(google, asha, "F6");
  await phone6.store.savePerson({ id: "p1", name: "Asha" });
  await phone6.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
  await syncs(phone6);
  const tablet6 = await connected(google, asha, "F6");
  await tablet6.store.saveTransaction(expense("tablet-6", "2026-03-05", 30));
  await syncs(tablet6);
  // The phone has unsynced work of its own, so it merges. The app saves in the background (these
  // pretend devices don't, unless a test turns it on): on here, with a short delay, for the merge.
  await phone6.store.saveTransaction(expense("phone-6", "2026-03-06", 20));
  // As usually happens first in the app: its own save is refused, because the folder holds the
  // tablet's newer file. That stops the saving in the background until the merge.
  await phone6.sync.syncNow().catch(() => undefined);
  eq(phone6.sync.getStatus().phase, "error", "(the phone's own save was refused: the tablet's file came first)");
  const background = phone6.sync as unknown as { autosaveDebounceMs: number };
  const stop = phone6.sync.startAutosave(5);
  const remote = await phone6.sync.checkRemote();
  if (!remote) throw new Error("the phone sees no snapshot");
  await phone6.sync.commitMerge(await phone6.sync.previewMerge(remote.doc, remote.fileId), {}, {});
  for (let i = 0; i < 200 && phone6.store.getState().dirty; i++) await new Promise((r) => setTimeout(r, 10));
  stop();
  background.autosaveDebounceMs = 2 ** 30;
  eq(phone6.store.getState().dirty, false, "the phone sent the merge without anyone tapping Sync now");
  eq((await tablet6.sync.startupCheck()).kind, "applied", "the tablet's next look at the folder loads it by itself");
  eq(bank(tablet6), 950, "and has both expenses: 1,000 less 30 and 20");
}

section("[two devices] a merge is written, and the sync status's recount after it fails: the merge still counts as done");
{
  // The recount only updates what the sync status shows. Failing, it used to make the merge
  // dialog say nothing was written, inviting the same merge again.
  google.folder("F7", "Family 7", asha);
  const phone7 = await connected(google, asha, "F7");
  await phone7.store.savePerson({ id: "p1", name: "Asha" });
  await phone7.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
  await syncs(phone7);
  const tablet7 = await connected(google, asha, "F7");
  await tablet7.store.saveTransaction(expense("tablet-7", "2026-03-05", 30));
  await syncs(tablet7);
  await phone7.store.saveTransaction(expense("phone-7", "2026-03-06", 20));
  const remote = await phone7.sync.checkRemote();
  if (!remote) throw new Error("the phone sees no snapshot");
  const preview = await phone7.sync.previewMerge(remote.doc, remote.fileId);
  // Storage reads fail from the moment the merge is written, and only from then.
  const store7 = phone7.store;
  const apply = store7.applyDocument.bind(store7);
  const read = store7.persistedSyncState.bind(store7);
  let written = false;
  store7.applyDocument = async (...a: Parameters<typeof apply>) => {
    await apply(...a);
    written = true;
  };
  store7.persistedSyncState = async () => {
    if (written) throw new Error("storage hiccup");
    return read();
  };
  let failed: unknown;
  await phone7.sync.commitMerge(preview, {}, {}).catch((e: unknown) => (failed = e));
  store7.applyDocument = apply;
  store7.persistedSyncState = read;
  ok(written, "(the merge was written)");
  eq(failed, undefined, "the merge reports done");
  eq(bank(phone7), 950, "the phone has both expenses: 1,000 less 30 and 20");
  await syncs(phone7);
  eq((await tablet7.sync.startupCheck()).kind, "applied", "the phone's next sync sends it, and the tablet loads it by itself");
  eq(bank(tablet7), 950, "so the tablet has both expenses too");
}

section("[two devices] a card payment falls due while the app is closed: it is recorded after the look at the folder, so new records still load by themselves");
{
  google.folder("F8", "Family 8", asha);
  const phone8 = await connected(google, asha, "F8");
  await phone8.store.savePerson({ id: "p1", name: "Asha" });
  await phone8.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  // Statement on the 10th, due on the 5th of the next month: May's statement is due on 5 June.
  await phone8.store.saveAccount({
    id: "CARD",
    name: "Card",
    type: "creditcard",
    currency: "INR",
    personId: "p1",
    autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-01-01" },
  });
  await phone8.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1500), accountId: "CARD" });
  await phone8.store.reconcileAutopay("2026-05-31");
  const payments = (d: Device): number => d.store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).length;
  eq(payments(phone8), 0, "(on 31 May nothing is due yet)");
  await syncs(phone8);
  const tablet8 = await connected(google, asha, "F8");
  await tablet8.store.saveTransaction(expense("tablet-8", "2026-06-01", 30));
  await syncs(tablet8);

  // The phone's app opens again in July: the payment due on 5 June is still to be recorded, and
  // the tablet's expense is waiting in the folder. In the app's order: the look first, then auto-pay.
  const phone8b = await openAgain(google, phone8);
  let waited = false;
  let loadedByThen = false;
  const wait = phone8b.sync.afterFirstLook(30_000).then(() => {
    waited = true;
    loadedByThen = phone8b.store.getState().transactions.some((t) => t.id === "tablet-8");
  });
  await settle();
  ok(!waited, "auto-pay's catch-up waits: no look at the folder has finished yet");
  const look = await phone8b.sync.startupCheck();
  await Promise.race([wait, new Promise((r) => setTimeout(r, 1000))]);
  ok(waited, "and goes ahead as soon as the look has finished, not at the end of its wait");
  ok(loadedByThen, "by which time the tablet's expense is already loaded");
  eq(look.kind, "applied", "the look found only a new record and loaded it by itself: no review, no merge");
  ok(phone8b.sync.getStatus().autopayHeld !== true, "no review asked for, so auto-pay isn't held");
  await phone8b.store.reconcileAutopay("2026-07-01");
  eq(payments(phone8b), 1, "then the payment due on 5 June is recorded");
  eq(bank(phone8b), 8470, "the bank shows both: 10,000 less the tablet's 30 and the card's 1,500");
  await syncs(phone8b);
  eq((await tablet8.sync.startupCheck()).kind, "applied", "the tablet loads the payment by itself");
  eq(bank(tablet8), 8470, "and agrees on the bank");

  // The other order, as it was: the payment recorded first makes the device one with changes of
  // its own, and the same look then sends the person to review instead.
  google.folder("F9", "Family 9", asha);
  const phone9 = await connected(google, asha, "F9");
  await phone9.store.savePerson({ id: "p1", name: "Asha" });
  await phone9.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await phone9.store.saveAccount({
    id: "CARD",
    name: "Card",
    type: "creditcard",
    currency: "INR",
    personId: "p1",
    autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-01-01" },
  });
  await phone9.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1500), accountId: "CARD" });
  await syncs(phone9);
  const tablet9 = await connected(google, asha, "F9");
  await tablet9.store.saveTransaction(expense("tablet-9", "2026-06-01", 30));
  await syncs(tablet9);
  const phone9b = await openAgain(google, phone9);
  await phone9b.store.reconcileAutopay("2026-07-01");
  eq((await phone9b.sync.startupCheck()).kind, "review", "(recorded before the look, the same payment turns the same catch-up into a review)");

  // A look that never finishes doesn't hold auto-pay back for good.
  const lone = await device(google);
  const started = Date.now();
  await lone.sync.afterFirstLook(40);
  ok(Date.now() - started >= 35, "with no look at all, auto-pay goes ahead after its wait runs out");
}

section("[two devices] the look asks for a review while a card payment is due: auto-pay waits for the review, the Merge records the payment in its own write, and the first Merge goes through");
{
  /** A household with a card whose May statement (1,500) is due on 5 June, synced on 31 May. */
  const household = async (folder: string): Promise<Device> => {
    google.folder(folder, folder, asha);
    const d = await connected(google, asha, folder);
    await d.store.savePerson({ id: "p1", name: "Asha" });
    await d.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
    await d.store.saveAccount({ id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-01-01" } });
    await d.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1500), accountId: "CARD" });
    await d.store.reconcileAutopay("2026-05-31");
    await syncs(d);
    return d;
  };
  const payments = (d: Device): number => d.store.getState().transactions.filter((t) => t.id.startsWith("autopay:")).length;
  const has = (d: Device, id: string): boolean => d.store.getState().transactions.some((t) => t.id === id);

  // The phone has an expense it hasn't sent, and the tablet's expense waits in the folder.
  const phone = await household("F10");
  const tablet = await connected(google, asha, "F10");
  await tablet.store.saveTransaction(expense("tablet-10", "2026-06-01", 30));
  await syncs(tablet);
  await phone.store.saveTransaction(expense("phone-10", "2026-06-02", 70));
  const phone2 = await openAgain(google, phone);
  let waited = false;
  void phone2.sync.afterFirstLook(30_000).then(() => {
    waited = true;
  });
  eq((await phone2.sync.startupCheck()).kind, "review", "(with changes of its own, the phone is asked to review)");
  await settle();
  ok(waited, "(the wait for the look is over)");
  ok(phone2.sync.getStatus().autopayHeld === true, "but auto-pay is held: the look asked for a review");
  // What the review does (Settings' openPullReview): takes the hold over, then its starting point.
  const release = phone2.sync.holdAutopay();
  const start = phone2.store.getState().version;
  const remote = (await phone2.sync.checkRemote())!;
  const preview = await phone2.sync.previewMerge(remote.doc, remote.fileId);
  eq(payments(phone2), 0, "nothing is recorded while the review is open");
  // What the merge screen shows for the default choices (item F), worked out as the screen does.
  const reviewed = phone2.store.getState();
  const shown = figuresForMerge(reviewed, preview.plan, () => "2026-07-01")({}, {});
  // The same in rupees, with a rate table that has them (this household's device has none).
  const inRupees = (s: PortfolioState): PortfolioState => ({
    ...s,
    fx: { base: "USD", rates: { USD: 1, INR: 80 } },
    settings: { ...s.settings, displayCurrency: "INR" },
  });
  const shownInRupees = figuresForMerge(inRupees(reviewed), preview.plan, () => "2026-07-01")({}, {});
  const result = await phone2.sync.commitMerge(preview, {}, {}, { asOf: "2026-07-01" });
  ok(has(phone2, "tablet-10") && has(phone2, "phone-10"), "the merge goes through, with both expenses");
  eq(result.paymentsRecorded, 1, "and tells the screen it recorded 1 card payment, for its success message");
  eq(payments(phone2), 1, "and records the payment for 5 June in its own write");
  const recorded = phone2.store.getState().transactions.find((t) => t.id.startsWith("autopay:"))!;
  eq(recorded.author, "me", "as this device's record");
  ok(Date.now() - Date.parse(recorded.updatedAt ?? "") < 60_000, "edited at the time of the merge");
  eq(bank(phone2), 8400, "the bank: 10,000 less 1,500, 30 and 70");
  {
    const row = (id: string): string => {
      const c = shown.changed.find((x) => x.id === id);
      return c ? `${c.before}>${c.after}` : "unchanged";
    };
    eq(row("BANK"), "9930>8400", "the merge screen showed the bank going from 9,930 (10,000 less 70: the payment was held) to the 8,400 it now has");
    eq(row("CARD"), "-1500>0", "and the card from 1,500 owed to nothing, the payment the merge recorded included");
    eq(figuresOf(phone2.store.getState(), "2026-07-01").balances.get("BANK"), 8400, "(the dashboard's own figure for the bank)");
    eq(JSON.stringify(shown.netWorth), '{"missingRates":["INR"]}', "in dollars, with no rate for rupees, it says it can't work out net worth");
    const nw = shownInRupees.netWorth;
    const total = (s: PortfolioState): number => figuresOf(inRupees(s), "2026-07-01").total;
    eq("before" in nw ? `${nw.before}>${nw.after}` : "none", "8430>8400", "in rupees, net worth goes from 8,430 (9,930 less the 1,500 owed) to 8,400 (the tablet's 30 spent; paying the card from the bank moves nothing)");
    eq("before" in nw ? `${nw.before}>${nw.after}` : "none", `${total(reviewed)}>${total(phone2.store.getState())}`, "the dashboard's net worth before the merge and after it");
  }
  const merged = phone2.store.getState().version;
  ok(merged > start, "(the merge is written)");
  release();
  ok(phone2.sync.getStatus().autopayHeld !== true, "the review over, auto-pay is no longer held");
  // Auto-pay's own pass once the hold is let go: nothing left to record, so nothing is written.
  await phone2.store.reconcileAutopay("2026-07-01");
  eq(phone2.store.getState().version, merged, "auto-pay's own pass after the merge writes nothing");
  ok(!!phone2.sync.getStatus().undo, "so the merge can still be undone");

  // The order the review found: the starting point taken first, the payment written after it.
  const phoneB = await household("F11");
  const tabletB = await connected(google, asha, "F11");
  await tabletB.store.saveTransaction(expense("tablet-11", "2026-06-01", 30));
  await syncs(tabletB);
  await phoneB.store.saveTransaction(expense("phone-11", "2026-06-02", 70));
  const phoneB2 = await openAgain(google, phoneB);
  eq((await phoneB2.sync.startupCheck()).kind, "review", "(the same start on another household)");
  const remoteB = (await phoneB2.sync.checkRemote())!;
  const previewB = await phoneB2.sync.previewMerge(remoteB.doc, remoteB.fileId);
  await phoneB2.store.reconcileAutopay("2026-07-01");
  const refused = await phoneB2.sync.commitMerge(previewB, {}, {}).then(() => false, () => true);
  ok(refused, "(in that order the first Merge is refused as a change made while reviewing: why the review holds auto-pay from before its starting point)");
  ok(has(phoneB2, "phone-11") && payments(phoneB2) === 1, "(nothing is lost when it is refused)");
}

section("[two devices] the tablet turns a card's auto-pay off, or moves it to another account, before the payment falls due: the phone pays from the settings it merges or loads, not its old ones (BUG-81)");
{
  /** As above, with a second bank account, synced on 31 May with May's 1,500 due on 5 June. */
  const household = async (folder: string): Promise<{ phone: Device; tablet: Device }> => {
    google.folder(folder, folder, asha);
    const d = await connected(google, asha, folder);
    await d.store.savePerson({ id: "p1", name: "Asha" });
    await d.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
    await d.store.saveAccount({ id: "BANK2", name: "Salary", type: "bank", currency: "INR", personId: "p1", openingBalance: 5000, openingBalanceDate: "2026-01-01" });
    await d.store.saveAccount({ id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-01-01" } });
    await d.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1500), accountId: "CARD" });
    await d.store.reconcileAutopay("2026-05-31");
    await syncs(d);
    return { phone: d, tablet: await connected(google, asha, folder) };
  };
  const card = (d: Device): Account => d.store.getState().accounts.find((a) => a.id === "CARD")!;
  const paid = (d: Device): Transaction[] => d.store.getState().transactions.filter((t) => t.id.startsWith("autopay:"));
  const balance = (d: Device, id: string): number => {
    const s = d.store.getState();
    return accountBalances(s.accounts, s.transactions, INR, undefined, cashMovements(s.holdings, s.holdingEvents, s.accounts, "2026-12-31")).get(id) ?? Number.NaN;
  };
  /** The phone, with an unsent expense of 70, opens on `day` (1 July) and merges what the look found. */
  const phoneMerges = async (phone: Device, day = "2026-07-01"): Promise<Device> => {
    await phone.store.saveTransaction(expense("phone-70", "2026-06-02", 70));
    const again = await openAgain(google, phone);
    eq((await again.sync.startupCheck()).kind, "review", "(the phone is asked to review)");
    ok(again.sync.getStatus().autopayHeld === true, "auto-pay is held for the review");
    const release = again.sync.holdAutopay();
    const remote = (await again.sync.checkRemote())!;
    await again.sync.commitMerge(await again.sync.previewMerge(remote.doc, remote.fileId), {}, {}, { asOf: day });
    release();
    await again.store.reconcileAutopay(day); // auto-pay's own pass, once the hold is let go
    return again;
  };

  // On 2 June the tablet turns the card's auto-pay off.
  const off = await household("F81");
  await off.tablet.store.saveAccount({ ...card(off.tablet), autopay: undefined });
  await syncs(off.tablet);
  const phoneOff = await phoneMerges(off.phone);
  ok(card(phoneOff).autopay === undefined, "(the merge takes the tablet's card, with auto-pay off)");
  eq(paid(phoneOff).length, 0, "no payment is recorded: the card the phone merged has auto-pay off");
  eq(balance(phoneOff, "BANK"), 9930, "the bank: 10,000 less the phone's 70");
  // Undo merge puts the phone's old card back and sends the person to Pull latest: auto-pay waits
  // for that review too, rather than pay from the old card straight away.
  await phoneOff.sync.undoMerge();
  ok(card(phoneOff).autopay !== undefined, "(Undo merge puts the phone's old card back)");
  ok(phoneOff.sync.getStatus().autopayHeld === true, "and auto-pay is held for the review it sends the person to");
  const releaseAgain = phoneOff.sync.holdAutopay();
  const remoteAgain = (await phoneOff.sync.checkRemote())!;
  const againResult = await phoneOff.sync.commitMerge(await phoneOff.sync.previewMerge(remoteAgain.doc, remoteAgain.fileId), {}, {}, { asOf: "2026-07-01" });
  eq(againResult.paymentsRecorded, 0, "(a merge that records no payment says none)");
  releaseAgain();
  ok(phoneOff.sync.getStatus().autopayHeld !== true, "(the review over, nothing holds it)");
  await phoneOff.store.reconcileAutopay("2026-07-01");
  eq(paid(phoneOff).length, 0, "merged again, still no payment");

  // On 2 June the tablet moves the card's payments to the salary account.
  const moved = await household("F81b");
  await moved.tablet.store.saveAccount({ ...card(moved.tablet), autopay: { ...card(moved.tablet).autopay!, fromAccountId: "BANK2" } });
  await syncs(moved.tablet);
  const phoneMoved = await phoneMerges(moved.phone);
  eq(paid(phoneMoved).length, 1, "one payment for 5 June");
  eq(paid(phoneMoved)[0]?.accountId, "BANK2", "paid from the salary account the tablet chose");
  eq(balance(phoneMoved, "BANK"), 9930, "the savings account loses only the phone's 70");
  eq(balance(phoneMoved, "BANK2"), 3500, "the salary account pays the 1,500");
  await syncs(phoneMoved);
  eq((await moved.tablet.sync.startupCheck()).kind, "applied", "the tablet loads the payment by itself");
  eq(paid(moved.tablet)[0]?.accountId, "BANK2", "and agrees on where it came from");

  // Merged on 3 June, before the payment is due: the merge records nothing yet.
  const early = await household("F81e");
  await early.tablet.store.saveTransaction(expense("tablet-1", "2026-06-01", 30));
  await syncs(early.tablet);
  const phoneEarly = await phoneMerges(early.phone, "2026-06-03");
  eq(paid(phoneEarly).length, 0, "merged on 3 June, nothing is recorded: the payment is due on 5 June");
  await phoneEarly.store.reconcileAutopay("2026-07-01");
  eq(paid(phoneEarly).length, 1, "(auto-pay records it once it is due)");

  // Load instead of Merge, on a phone with nothing unsent: nothing is recorded during the review,
  // and after it auto-pay works from the loaded card.
  const loads = await household("F81c");
  await loads.tablet.store.saveAccount({ ...card(loads.tablet), autopay: undefined });
  await syncs(loads.tablet);
  const phoneL = await openAgain(google, loads.phone);
  eq((await phoneL.sync.startupCheck()).kind, "review", "(a changed card is shown for review, not loaded by itself)");
  const releaseL = phoneL.sync.holdAutopay();
  const remoteL = (await phoneL.sync.checkRemote())!;
  await phoneL.sync.applyRemote(remoteL.doc, remoteL.fileId, remoteL.outstandingOthers, remoteL.base);
  releaseL();
  await phoneL.store.reconcileAutopay("2026-07-01");
  eq(paid(phoneL).length, 0, "after Load, no payment: the loaded card has auto-pay off");
  eq(balance(phoneL, "BANK"), 10000, "(the bank is untouched)");

  // A limit, as documented: dismissed with Not now, the review lets go of auto-pay, which then
  // records from this device's card, as it did before. The payment then stays as history (BUG-11).
  const later = await household("F81d");
  await later.tablet.store.saveAccount({ ...card(later.tablet), autopay: undefined });
  await syncs(later.tablet);
  await later.phone.store.saveTransaction(expense("phone-70", "2026-06-02", 70));
  const phoneN = await openAgain(google, later.phone);
  eq((await phoneN.sync.startupCheck()).kind, "review", "(asked to review)");
  phoneN.sync.holdAutopay()(); // Not now
  await phoneN.store.reconcileAutopay("2026-07-01");
  eq(paid(phoneN)[0]?.accountId, "BANK", "(after Not now the payment is recorded from this device's card, as before)");
}

section("[two devices] a card payment falls due and Google signs the app out meanwhile: auto-pay waits for the look after Reconnect");
{
  google.folder("F12", "Family 12", asha);
  const phone = await connected(google, asha, "F12");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await phone.store.saveAccount({ id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-01-01" } });
  await phone.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1500), accountId: "CARD" });
  await phone.store.reconcileAutopay("2026-05-31");
  await syncs(phone);
  const tablet = await connected(google, asha, "F12");
  await tablet.store.saveTransaction(expense("tablet-12", "2026-06-01", 30));
  await syncs(tablet);
  // Google's sign-in lasts an hour; the phone's app opens again two hours later.
  google.now += 2 * 3600_000;
  const phone2 = await openAgain(google, phone);
  let waited = false;
  void phone2.sync.afterFirstLook(30_000).then(() => {
    waited = true;
  });
  const look = await phone2.sync.startupCheck();
  await settle();
  eq(look.kind, "unavailable", "(signed out, the look can't see the folder)");
  ok(phone2.sync.getStatus().needsAuth === true, "(and asks for Reconnect)");
  ok(!waited, "auto-pay keeps waiting: the look after Reconnect is the one that can load");
  phone2.window.signsIn(asha);
  const again = await phone2.sync.reconnect();
  await settle();
  eq(again.kind, "applied", "after Reconnect the tablet's expense loads by itself, no review");
  ok(waited, "and then auto-pay goes ahead");
  await phone2.store.reconcileAutopay("2026-07-01");
  eq(bank(phone2), 8470, "the bank: 10,000 less 1,500 and 30");
}

section("[two devices] the phone merges and sends it, then undoes the merge: its data is back, nothing is recorded as deleted, and merging again brings both together (item B)");
{
  google.folder("F13", "Family 13", asha);
  const phone = await connected(google, asha, "F13");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await phone.store.saveTransaction(expense("shared-13", "2026-06-01", 100));
  await syncs(phone);
  const tablet = await connected(google, asha, "F13");
  const has = (d: Device, id: string): boolean => d.store.getState().transactions.some((t) => t.id === id);
  ok(has(tablet, "shared-13"), "(the tablet joins with the shared expense)");
  // The tablet adds an expense and deletes the shared one; the phone, meanwhile, adds its own.
  await tick();
  await tablet.store.saveTransaction(expense("tablet-13", "2026-06-02", 30));
  await tablet.store.deleteTransaction("shared-13");
  await syncs(tablet);
  await phone.store.saveTransaction(expense("phone-13", "2026-06-03", 70));
  const beforeIds = ids(phone);
  const beforeDeletions = JSON.stringify(phone.store.getState().settings.deletions ?? []);
  eq(bank(phone), 9830, "(before the merge the phone's bank is 10,000 less 100 and 70)");

  eq((await phone.sync.startupCheck()).kind, "review", "(the phone has changes of its own, so it is asked)");
  eq((await review(phone)).pulled, "merged", "(the phone merges with the suggested choices)");
  eq(bank(phone), 9900, "merged: the tablet's 30 in, the shared 100 deleted as the tablet did, the phone's 70 kept");
  await phone.sync.syncNow();
  eq(phone.sync.getStatus().phase, "ready", "(and sends the merged data)");
  const mark = phone.sync.getStatus().undo;
  ok(!!mark && mark.dataSeqAfter === phone.store.getState().settings.dataSeq, "sending it doesn't end the offer: Undo merge is still there");
  eq((await tablet.sync.startupCheck()).kind, "applied", "the tablet loads the merged data by itself");
  eq(bank(tablet), 9900, "(and agrees on the bank)");

  // The phone's app is closed and opened again, and the person undoes the merge.
  const phone2 = await openAgain(google, phone);
  await phone2.sync.loadUndo();
  ok(!!phone2.sync.getStatus().undo, "opened again, the phone still offers Undo merge");
  await phone2.sync.undoMerge();
  eq(missing(beforeIds, ids(phone2)).join(","), "", "after the undo the phone has every record it had before the merge");
  eq(missing(ids(phone2), beforeIds).join(","), "", "and nothing the merge brought in");
  eq(bank(phone2), 9830, "its bank is back to 9,830");
  eq(JSON.stringify(phone2.store.getState().settings.deletions ?? []), beforeDeletions, "its deletion list is the one from before: the tablet's expense is not recorded as deleted");
  ok(has(tablet, "tablet-13") && has(tablet, "phone-13"), "the tablet keeps everything it had: undoing on the phone doesn't change it");

  // The phone sends nothing until the tablet's changes are merged or loaded again.
  const look = await phone2.sync.startupCheck();
  eq(look.kind, "review", "the tablet's changes are waiting for the phone again, to merge or to load");
  await phone2.sync.syncNow().catch(() => undefined);
  eq((await tablet.sync.startupCheck()).kind, "up-to-date", "and the phone sent nothing over them");
  eq(bank(tablet), 9900, "(the tablet is unchanged)");

  // Merging again brings both together, and nothing either device recorded is lost.
  eq((await review(phone2)).pulled, "merged", "(the phone merges again)");
  await phone2.sync.syncNow();
  eq(phone2.sync.getStatus().phase, "ready", "(and sends it)");
  await syncs(tablet);
  eq(differences(phone2, tablet).join(","), "", "both devices hold the same data");
  eq(bank(phone2), 9900, "the bank is 9,900 on both");
  ok(has(phone2, "tablet-13") && has(phone2, "phone-13") && !has(phone2, "shared-13"), "the tablet's expense came back with the merge, not as a deletion");
}

section("[two devices] a copied browser profile (the same device id) saved changes: merging them keeps no undo, so they can't be hidden again (item B)");
{
  google.folder("F14", "Family 14", asha);
  const phone = await connected(google, asha, "F14");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await phone.store.saveTransaction(expense("shared-14", "2026-06-01", 100));
  await syncs(phone);
  const has = (d: Device, id: string): boolean => d.store.getState().transactions.some((t) => t.id === id);
  // A copy of the phone's browser profile: another install with the same device id.
  const twin = await device(google);
  await twin.store.saveSettings({ deviceId: phone.store.getState().settings.deviceId });
  twin.window.signsIn(asha);
  twin.picker.picks("F14");
  await twin.sync.connectFolder(API_KEY);
  await twin.sync.setupVault(PASSWORD);
  if ((await twin.sync.startupCheck()).kind === "review") await review(twin);
  ok(has(twin, "shared-14"), "(the copy has the phone's data)");
  for (let i = 0; i < 6; i++) await twin.store.saveTransaction(expense(`twin-${i}`, "2026-06-02", 10));
  await twin.sync.syncNow();
  ok(twin.store.getState().version > phone.store.getState().version, "(the copy has saved above the phone's version)");
  await phone.store.saveTransaction(expense("phone-14", "2026-06-03", 70));
  eq((await phone.sync.startupCheck()).kind, "review", "the phone is asked about the copy's changes");
  eq((await review(phone)).pulled, "merged", "(and merges them)");
  ok(has(phone, "twin-0") && has(phone, "phone-14"), "(both sets of changes are on the phone)");
  eq(phone.sync.getStatus().undo, undefined, "Undo merge is not offered: undoing would count the copy's file as the phone's own and hide its changes");
  const refused = await phone.sync.undoMerge().then(() => "undone", () => "refused");
  eq(refused, "refused", "(asking for it anyway changes nothing)");
  ok(has(phone, "twin-0"), "(the copy's changes stay)");
  await phone.sync.syncNow();
  eq(phone.sync.getStatus().phase, "ready", "the merged data is sent as usual");
}

section("[two devices] a forgotten-password reset after a merge ends Undo merge, so sync never stops on a file under the old password (item B)");
{
  google.folder("F15", "Family 15", asha);
  const phone = await connected(google, asha, "F15");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await syncs(phone);
  const tablet = await connected(google, asha, "F15");
  await tablet.store.saveTransaction(expense("tablet-15", "2026-06-02", 30));
  await syncs(tablet);
  await phone.store.saveTransaction(expense("phone-15", "2026-06-03", 70));
  eq((await syncs(phone)).pulled, "merged", "(the phone merges the tablet's expense and sends it)");
  ok(!!phone.sync.getStatus().undo, "(Undo merge is offered)");
  // The password is forgotten on the phone, and reset there: a fresh start under a new key.
  await phone.sync.lock();
  await phone.sync.resetPassword("a new password");
  eq(phone.sync.getStatus().undo, undefined, "the reset ends the offer");
  const refused = await phone.sync.undoMerge().then(() => "undone", () => "refused");
  eq(refused, "refused", "and Undo merge is refused afterwards");
  eq(bank(phone), 9900, "the phone keeps the merged data: 10,000 less 30 and 70");
  await phone.store.saveTransaction(expense("phone-15b", "2026-06-04", 5));
  await phone.sync.syncNow();
  eq(phone.sync.getStatus().phase, "ready", "and goes on syncing under the new password");
}


section("[two devices] both record the same card payment, for different amounts: the merge doesn't ask, and auto-pay settles the amount from the merged charges");
{
  google.folder("F20", "Family 20", asha);
  const phone = await connected(google, asha, "F20");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await phone.store.saveAccount({ id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-01-01" } });
  await phone.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1500), accountId: "CARD" });
  await phone.store.reconcileAutopay("2026-05-31");
  await syncs(phone);
  const tablet = await connected(google, asha, "F20");
  const payment = (d: Device): Transaction | undefined => d.store.getState().transactions.find((t) => t.id === "autopay:CARD:2026-05-10");
  // The phone adds a charge from before May's statement closed, and doesn't send it yet. Each device
  // then records the payment due on 5 June from the charges it knows: the phone first, the tablet a
  // moment later, so the tablet's copy is the newer one.
  await phone.store.saveTransaction({ ...expense("card-extra", "2026-05-07", 300), accountId: "CARD" });
  await phone.store.reconcileAutopay("2026-07-01");
  await tick();
  await tablet.store.reconcileAutopay("2026-07-01");
  eq(payment(phone)?.amount, 1800, "(the phone pays 1,500 and its own 300)");
  eq(payment(tablet)?.amount, 1500, "(the tablet doesn't know the 300 yet)");
  await syncs(tablet);

  eq((await phone.sync.startupCheck()).kind, "review", "(the phone, with changes of its own, is asked to review)");
  const remote = (await phone.sync.checkRemote())!;
  const preview = await phone.sync.previewMerge(remote.doc, remote.fileId);
  const asked = preview.plan.conflicts.filter((c) => c.id.startsWith("autopay:"));
  eq(asked.length, 0, "the merge doesn't ask which amount: auto-pay works it out again from the charges");
  await phone.sync.commitMerge(preview, {}, {});
  // What AutopayReconciler does a moment after the merge changes the data.
  await phone.store.reconcileAutopay("2026-07-01");
  eq(payment(phone)?.amount, 1800, "the payment covers both charges, whichever copy the merge kept");
  eq(bank(phone), 8200, "the bank: 10,000 less the payment of 1,800");
  await syncs(phone);
  await syncs(tablet);
  eq(payment(tablet)?.amount, 1800, "the tablet gets the same payment");
  eq(bank(tablet), 8200, "and the same bank balance");

  // The same payment on both, but paid from different accounts (the paying account changed on one
  // device before the due date): that is history, so the merge still asks.
  const plan = planMerge(
    { transactions: [{ ...payment(phone)!, accountId: "BANK", amount: 1800 } as never] },
    { transactions: [{ ...payment(phone)!, accountId: "BANK2", amount: 1500 } as never] },
    { recomputed: recomputedFields },
  );
  eq(plan.conflicts.length, 1, "a payment from another account is still a choice");
  eq(plan.conflicts[0]?.changedFields.join(","), "accountId", "and only the paying account is listed: the amount is worked out again");
}


section("[two devices] a second tab undoes the merge: the first tab reloads what is stored when it is looked at again");
{
  google.folder("F23", "Family 23", asha);
  const phone = await connected(google, asha, "F23");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await syncs(phone);
  const tablet = await connected(google, asha, "F23");
  await tablet.store.saveTransaction(expense("tablet-23", "2026-06-01", 30));
  await syncs(tablet);
  await phone.store.saveTransaction(expense("phone-23", "2026-06-02", 70));
  eq((await syncs(phone)).pulled, "merged", "(the phone merges the tablet's expense with its own)");
  const has = (d: Device, id: string): boolean => d.store.getState().transactions.some((t) => t.id === id);
  // A second tab, opened after the merge, undoes it.
  const tab2 = await openAgain(google, phone);
  await tab2.sync.loadUndo();
  await tab2.sync.undoMerge();
  ok(!has(tab2, "tablet-23") && has(tab2, "phone-23"), "(the second tab is back to before the merge)");
  ok(has(phone, "tablet-23"), "(the first tab still holds what it loaded: the merged rows)");
  eq(await phone.store.reloadIfChangedElsewhere(), true, "looked at again, the first tab finds the stored data changed and reloads it");
  ok(!has(phone, "tablet-23") && has(phone, "phone-23"), "it then shows what is stored: the data from before the merge");
  eq(phone.store.getState().settings.dataSeq, tab2.store.getState().settings.dataSeq, "with the same data counter, so its Undo merge row goes");
  const before = phone.store.getState();
  eq(await phone.store.reloadIfChangedElsewhere(), false, "with nothing changed elsewhere, it reloads nothing");
  ok(phone.store.getState() === before, "(and its data is the very same in memory)");
  // From the first tab, the usual sync then brings both expenses together again.
  eq((await syncs(phone)).pulled, "merged", "the first tab is asked to merge again, as after any undo");
  ok(has(phone, "tablet-23") && has(phone, "phone-23"), "and ends with both expenses");
}


section("[two devices] a second tab merges what the first tab counted as waiting: the first tab, looked at again, stops counting it");
{
  google.folder("F28", "Family 28", asha);
  const phone = await connected(google, asha, "F28");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await syncs(phone);
  const tablet = await connected(google, asha, "F28");
  await tablet.store.saveTransaction(expense("tablet-28", "2026-06-01", 30));
  await syncs(tablet);
  await phone.store.saveTransaction(expense("phone-28", "2026-06-02", 70));
  const tab2 = await openAgain(google, phone);
  eq((await phone.sync.startupCheck()).kind, "review", "(the first tab, with a change of its own, is asked to review the tablet's)");
  eq(phone.sync.getStatus().lastCheck?.behind, 1, "(and counts the tablet's snapshot as waiting)");
  eq((await syncs(tab2)).pulled, "merged", "(the second tab merges it)");
  eq(phone.sync.getStatus().lastCheck?.behind, 1, "(the first tab still counts what it saw before)");
  eq(await phone.store.reloadIfChangedElsewhere(), true, "looked at again, the first tab reloads the merge");
  await phone.sync.recount();
  eq(phone.sync.getStatus().lastCheck?.behind, 0, "and recounted, it no longer counts the snapshot the other tab took in");
  ok(phone.store.getState().transactions.some((t) => t.id === "tablet-28"), "(it holds the merged data)");
  const before = phone.sync.getStatus().lastCheck;
  const fresh = await openAgain(google, phone);
  await fresh.sync.recount();
  eq(fresh.sync.getStatus().lastCheck, undefined, "a tab that has looked at nothing has nothing to recount");
  ok(phone.sync.getStatus().lastCheck === before, "(and the first tab's count is its own)");
}

section("[two devices] a recount after another tab's write changes only the number: it keeps what the last look said, and counts nothing for another folder");
{
  // Another tab's write, as the first tab finds it when looked at again: any write reloads, a plain
  // edit included, so the recount runs after all sorts of writes.
  const otherTabWrites = async (d: Device, id: string): Promise<void> => {
    const tab = await createPortfolioStore(d.database);
    await tab.saveTransaction(expense(id, "2026-06-03", 5));
  };
  const reloadAndRecount = async (d: Device): Promise<void> => {
    eq(await d.store.reloadIfChangedElsewhere(), true, "(the tab reloads the other tab's write)");
    await d.sync.recount();
  };

  // The last look couldn't reach the folder: a recount is no look, so that stays on show.
  google.folder("F29", "Family 29", asha);
  const phone = await connected(google, asha, "F29");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await syncs(phone);
  google.trouble = { kind: "server-error", times: 50 };
  await phone.sync.startupCheck();
  google.trouble = null;
  ok(phone.sync.getStatus().lastCheck !== undefined && "unreachable" in phone.sync.getStatus().lastCheck!, "(the last look couldn't reach the folder)");
  await otherTabWrites(phone, "tab2-29");
  await reloadAndRecount(phone);
  ok("unreachable" in (phone.sync.getStatus().lastCheck ?? {}), "after another tab's edit, \"couldn't reach the folder\" stays: nothing looked at the folder");

  // Another tab moves the device to another folder: the first tab's listing is of the old folder.
  google.folder("F30", "Family 30", asha);
  google.folder("F31", "Other 31", asha);
  const first = await connected(google, asha, "F30");
  await first.store.savePerson({ id: "p1", name: "Asha" });
  await syncs(first);
  // Another device's snapshot in the old folder, which the first tab has read but the new folder's
  // record has never heard of.
  const tablet30 = await connected(google, asha, "F30");
  await tablet30.store.savePerson({ id: "p2", name: "Ravi" });
  await syncs(tablet30);
  await syncs(first);
  const other = await connected(google, asha, "F31");
  await other.store.savePerson({ id: "p9", name: "Other" });
  await syncs(other);
  await first.sync.startupCheck();
  eq(first.sync.getStatus().lastCheck && "behind" in first.sync.getStatus().lastCheck! ? first.sync.getStatus().lastCheck!.behind : -1, 0, "(the first tab is up to date with its folder)");
  const mover = await openAgain(google, first);
  mover.picker.picks("F31");
  await mover.sync.connectFolder(API_KEY).catch(() => undefined);
  await settle();
  eq((await first.store.persistedSyncState()).folderId, "F31", "(another tab moved the device to the other folder)");
  await first.store.reloadIfChangedElsewhere();
  const was = first.sync.getStatus().lastCheck;
  await first.sync.recount();
  ok(first.sync.getStatus().lastCheck === was, "the first tab doesn't count its old folder's listing against the new folder's record");

  // A look that publishes while the recount waits on the database wins: the recount's number is
  // about an older reading.
  google.folder("F33", "Family 33", asha);
  const phone33 = await connected(google, asha, "F33");
  await phone33.store.savePerson({ id: "p1", name: "Asha" });
  await phone33.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await syncs(phone33);
  const tablet33 = await connected(google, asha, "F33");
  await tablet33.store.saveTransaction(expense("tablet-33", "2026-06-01", 30));
  await syncs(tablet33);
  await phone33.store.saveTransaction(expense("phone-33", "2026-06-02", 70));
  const tab33 = await openAgain(google, phone33);
  await phone33.sync.startupCheck();
  eq((await syncs(tab33)).pulled, "merged", "(a second tab merges what the first counted as waiting)");
  eq(await phone33.store.reloadIfChangedElsewhere(), true, "(the first tab reloads it)");
  const read = phone33.store.persistedSyncState.bind(phone33.store);
  phone33.store.persistedSyncState = async () => {
    const stored = await read();
    phone33.store.persistedSyncState = read;
    // As a look that couldn't reach the folder, published meanwhile.
    (phone33.sync as unknown as { observedUnreachable: () => void }).observedUnreachable();
    return stored;
  };
  await phone33.sync.recount();
  ok("unreachable" in (phone33.sync.getStatus().lastCheck ?? {}), "a reading published while the recount waited isn't replaced by the recount's older number");
}

section("[two devices] a recount keeps the notice that a folder is under another password, so the app doesn't say to set one");
{
  // As "[google/switch] one answer Google fails to give": the device moves to a folder another
  // person set up with another password, which holds that password's file and no data yet.
  const priya = google.account("priya@example.com");
  google.folder("F32", "Family 32", asha);
  google.folder("FA32", "New home 32", priya, asha);
  const theirs = await device(google);
  theirs.window.signsIn(priya);
  theirs.picker.picks("FA32");
  await theirs.sync.connectFolder(API_KEY);
  await theirs.sync.setupVault("another password");
  await theirs.sync.startupCheck();
  const phone = await connected(google, asha, "F32");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await syncs(phone);
  await phone.sync.changePassword("the family's second password");
  const point = phone.store.pointSyncAt.bind(phone.store);
  phone.store.pointSyncAt = async (...named: Parameters<typeof point>) => {
    phone.store.pointSyncAt = point;
    await point(...named);
    google.trouble = { kind: "server-error", only: /^\/files$/, times: 1 };
  };
  phone.picker.picks("FA32");
  await phone.sync.connectFolder(API_KEY).catch(() => undefined);
  await phone.sync.syncNow().catch(() => undefined);
  await settle();
  ok(asksForFoldersPassword(phone.sync.getStatus()), "(the sync stopped: this folder has another password, and the app asks for it)");
  const problem = phone.sync.getStatus().problem;
  const tab = await createPortfolioStore(phone.database);
  await tab.saveTransaction(expense("tab2-32", "2026-06-03", 5));
  eq(await phone.store.reloadIfChangedElsewhere(), true, "(another tab's edit is reloaded)");
  await phone.sync.recount();
  ok(phone.sync.getStatus().problem === problem, "the recount leaves the folder's password notice in place");
  ok(asksForFoldersPassword(phone.sync.getStatus()), "so the app still asks for the folder's password, not for a new one");
}

section("[two devices] a change another tab has already sent isn't sent a second time by a tab that reloaded it");
{
  google.folder("F24", "Family 24", asha);
  const phone = await connected(google, asha, "F24");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
  await syncs(phone);
  const tab2 = await openAgain(google, phone);
  await tab2.store.saveTransaction(expense("tab2-24", "2026-06-01", 30));
  // The first tab is looked at again before the second tab's upload: it reloads the change, and
  // with it the "unsent" state, so its own autosave would send it too.
  eq(await phone.store.reloadIfChangedElsewhere(), true, "(the first tab reloads the second tab's change)");
  eq(phone.store.getState().dirty, true, "(and counts it as unsent, as the second tab does)");
  await tab2.sync.syncNow();
  const uploaded = (): string => google.files("F24", "portfolio").map((f) => f.appProperties.version).sort().join(",");
  const afterTab2 = uploaded();
  await phone.sync.syncNow();
  eq(uploaded(), afterTab2, "the first tab uploads nothing: the second tab already sent that data");
  eq(phone.sync.getStatus().message, "nothing to sync", "it says there is nothing to sync");
  eq(phone.store.getState().dirty, false, "and no longer counts the change as unsent");
  ok(phone.store.getState().transactions.some((t) => t.id === "tab2-24"), "(it still shows the change)");
  // A change of the first tab's own is still sent, with the second tab's in it.
  await phone.store.saveTransaction(expense("phone-24", "2026-06-02", 70));
  await phone.sync.syncNow();
  ok(uploaded() !== afterTab2, "a change made in the first tab afterwards is sent as usual");
  const tablet = await connected(google, asha, "F24");
  ok(["tab2-24", "phone-24"].every((id) => tablet.store.getState().transactions.some((t) => t.id === id)), "and another device gets both changes");
  // A folder emptied by hand is filled again, as before, even when another tab already sent it all.
  const tab3 = await openAgain(google, phone);
  await tab3.store.saveTransaction(expense("tab3-24", "2026-06-03", 5));
  eq(await phone.store.reloadIfChangedElsewhere(), true, "(the first tab reloads the third tab's change)");
  await tab3.sync.syncNow();
  google.discard("F24", "portfolio");
  await phone.sync.syncNow();
  eq(google.files("F24", "portfolio").length, 1, "a folder emptied by hand gets this device's data again");
}


/** The browser's Web Locks, shared by every tab of the app, for the length of `run`. Node has
 *  none, so this stands in. */
async function withWebLocks(run: () => Promise<void>): Promise<void> {
  const held = new Map<string, Promise<void>>();
  const locks = {
    async request(name: string, a: unknown, b?: unknown): Promise<unknown> {
      const opts = (typeof a === "function" ? {} : a) as { ifAvailable?: boolean };
      const cb = (typeof a === "function" ? a : b) as (lock: object | null) => Promise<unknown>;
      if (opts.ifAvailable && held.has(name)) return cb(null);
      while (held.has(name)) await held.get(name);
      let release = (): void => {};
      held.set(name, new Promise<void>((r) => (release = r)));
      try {
        return await cb({ name });
      } finally {
        held.delete(name);
        release();
      }
    },
    async query(): Promise<{ held: Array<{ name: string }> }> {
      return { held: [...held.keys()].map((name) => ({ name })) };
    },
  };
  Object.defineProperty(globalThis.navigator, "locks", { value: locks, configurable: true });
  try {
    await run();
  } finally {
    delete (globalThis.navigator as unknown as { locks?: unknown }).locks;
  }
}

section("[two devices] two tabs that both hold the same unsent change send it once, with no false conflict (one sync at a time)");
await withWebLocks(async () => {
    google.folder("F25", "Family 25", asha);
    const tabA = await connected(google, asha, "F25");
    await tabA.store.savePerson({ id: "p1", name: "Asha" });
    await tabA.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
    await syncs(tabA);
    const tabB = await openAgain(google, tabA);
    const uploads = (): string => google.files("F25", "portfolio").map((f) => f.appProperties.version).sort().join(",");
    // Tab B edits; tab A is looked at before B's upload is recorded, and reloads the edit.
    await tabB.store.saveTransaction(expense("b-25", "2026-06-01", 30));
    eq(await tabA.store.reloadIfChangedElsewhere(), true, "(tab A reloads tab B's edit, and counts it as unsent)");
    const before = uploads();
    const hold = google.holdNext(/^(POST|PATCH) .*upload/);
    const sendingB = tabB.sync.syncNow();
    await hold.reached;
    // Both tabs' autosave runs while B's upload is at Google (tab A's with a short delay).
    const stopA = tabA.sync.startAutosave(10);
    await tabA.sync.syncNow();
    eq(tabA.sync.getStatus().message, "Another tab of this app is syncing. This one tries again in a moment.", "tab A finds tab B sending and doesn't send too");
    hold.release();
    await sendingB;
    eq(tabB.sync.getStatus().phase, "ready", "tab B's upload goes through with no conflict");
    eq(uploads().split(",").length, before.split(",").length + 1, "one new upload, not two");
    // Tab A tries again by itself, and finds the change sent by tab B.
    await new Promise((r) => setTimeout(r, 300));
    stopA();
    eq(uploads().split(",").length, before.split(",").length + 1, "(still one upload)");
    eq(tabA.sync.getStatus().message, "nothing to sync", "tab A, trying again by itself, has nothing to send");
    eq(tabA.store.getState().dirty, false, "and counts nothing as unsent");
    eq(tabB.store.getState().dirty, false, "(nor does tab B)");
    // Each tab's later edit is still sent by that tab.
    await tabB.store.saveTransaction(expense("b-25b", "2026-06-02", 5));
    await tabB.sync.syncNow();
    eq(tabB.sync.getStatus().phase, "ready", "tab B keeps sending its own edits");
    const tablet = await connected(google, asha, "F25");
    ok(["b-25", "b-25b"].every((id) => tablet.store.getState().transactions.some((t) => t.id === id)), "and another device gets them");
});

section("[two devices] while another tab of the app is syncing, a tab doesn't say it is ready to leave, keeps its error on show, and still counts an edit made during that upload");
await withWebLocks(async () => {
  google.folder("F27", "Family 27", asha);
  const tabA = await connected(google, asha, "F27");
  await tabA.store.savePerson({ id: "p1", name: "Asha" });
  await syncs(tabA);
  const tabB = await openAgain(google, tabA);
  await tabB.store.saveTransaction(expense("b-27", "2026-06-01", 30));
  const hold = google.holdNext(/^(POST|PATCH) .*upload/);
  const sendingB = tabB.sync.syncNow();
  await hold.reached;
  const asked = await tabA.sync.readyToLeave();
  ok(!asked.ok && /Another tab of this app is saving/.test(asked.why), "tab A doesn't say it is ready to leave the folder while tab B is still sending");

  // An error on show in tab A stays on show while tab B syncs (a skipped run says nothing).
  const a = tabA.sync as unknown as { set(s: Partial<SyncStatus>): void };
  a.set({ phase: "error", needsAuth: true, message: "Google signed this app out. Tap Reconnect." });
  await tabA.sync.syncNow();
  const st = tabA.sync.getStatus();
  ok(st.phase === "error" && st.needsAuth === true && st.message === "Google signed this app out. Tap Reconnect.", "tab A's error and its Reconnect stay on show");
  a.set({ phase: "ready", message: undefined });

  // Tab A edits while tab B's upload is at Google: tab B's upload doesn't cover it.
  await tabA.store.saveTransaction(expense("a-27", "2026-06-02", 5));
  hold.release();
  await sendingB;
  eq(tabB.sync.getStatus().phase, "ready", "(tab B's upload went through)");
  eq(tabB.store.getState().dirty, true, "tab B still counts tab A's edit, made during its upload, as unsent");
  await tabB.store.reloadIfChangedElsewhere();
  await tabB.sync.syncNow();
  const tablet = await connected(google, asha, "F27");
  ok(["b-27", "a-27"].every((id) => tablet.store.getState().transactions.some((t) => t.id === id)), "the next sync sends it, and another device gets both");
  await tabA.store.reloadIfChangedElsewhere();
  const later = await tabA.sync.readyToLeave();
  ok(later.ok, `once nothing is left to send, tab A is ready to leave${later.ok ? "" : ` (said: ${later.why})`}`);
});

section("[two devices] a tab whose memory is behind sends what is stored once, not on every autosave");
{
  google.folder("F26", "Family 26", asha);
  const tabA = await connected(google, asha, "F26");
  await tabA.store.savePerson({ id: "p1", name: "Asha" });
  await syncs(tabA);
  const tabB = await openAgain(google, tabA);
  await tabA.store.saveTransaction(expense("a-26", "2026-06-01", 10));
  await tabB.store.saveTransaction(expense("b-26", "2026-06-02", 20));
  await tabA.sync.syncNow();
  eq(tabA.store.getState().dirty, false, "after sending everything stored, tab A counts nothing as unsent (it used to send it again and again)");
  const tablet = await connected(google, asha, "F26");
  ok(["a-26", "b-26"].every((id) => tablet.store.getState().transactions.some((t) => t.id === id)), "and another device gets both tabs' edits");
}

section("[two devices] coming back to the app after a while (item I-2): the look on start again, loading by itself only what it would load on start, and not looking when it can't help");
{
  google.folder("R1", "Family R1", asha);
  const phone = await connected(google, asha, "R1");
  const tablet = await connected(google, asha, "R1");
  await phone.store.saveTransaction(expense("r1-start", "2026-06-01", 10));
  await syncs(phone);
  await syncs(tablet);
  const has = (d: Device, id: string): boolean => d.store.getState().transactions.some((t) => t.id === id);

  // Nothing new: two small listings (the folder's snapshots, and any note that a device moved to
  // another folder, as on start), nothing downloaded, nothing written.
  const quiet = google.requests.length;
  const versionBefore = phone.store.getState().version;
  eq((await phone.sync.lookOnReturn()).kind, "up-to-date", "nothing new in the folder");
  const asked = google.requests.slice(quiet);
  eq(asked.length, 2, `two requests (${asked.join("; ")})`);
  ok(asked.every((r) => /GET \/files in R1$/.test(r)), "both listings of the folder, no download");
  eq(phone.store.getState().version, versionBefore, "nothing is written");

  // Something new, and nothing unsent here: loaded by itself.
  await tablet.store.saveTransaction(expense("r1-tablet", "2026-06-02", 20));
  await syncs(tablet);
  eq((await phone.sync.lookOnReturn()).kind, "applied", "the tablet's new expense, onto a phone with nothing unsent");
  ok(has(phone, "r1-tablet"), "is loaded by itself");
  ok(!phone.store.getState().dirty, "and the phone has nothing to send for it");

  // Something new, and changes here too: nothing loaded, the review is asked for, auto-pay held.
  await tablet.store.saveTransaction(expense("r1-tablet2", "2026-06-03", 30));
  await syncs(tablet);
  await phone.store.saveTransaction(expense("r1-phone", "2026-06-04", 40));
  const dirtyFrom = google.requests.length;
  let dirtyFetched = 0;
  eq((await phone.sync.lookOnReturn({ beforeDownload: () => dirtyFetched++ })).kind, "review", "with an unsent expense of its own, the phone is asked to review");
  ok(
    google.requests.slice(dirtyFrom).every((r) => /GET \/files in R1$/.test(r)),
    `without downloading the tablet's snapshot: with changes of its own unsent, a review is certain (${google.requests.slice(dirtyFrom).join("; ")})`,
  );
  eq(dirtyFetched, 0, "and the screen isn't made to wait");
  ok(!has(phone, "r1-tablet2"), "nothing of the tablet's is loaded without it");
  ok(has(phone, "r1-phone"), "and the phone's own expense is still there");
  const lastCheck = phone.sync.getStatus().lastCheck;
  eq(lastCheck && "behind" in lastCheck ? lastCheck.behind : -1, 1, "the notice counts 1 file waiting, under Review now");
  ok(phone.sync.getStatus().autopayHeld === true, "card auto-pay waits for the review, as after the look on start");

  // While a review is open (or the look has just asked for one): no look.
  const marked = google.requests.length;
  eq(JSON.stringify(await phone.sync.lookOnReturn()), '{"kind":"skipped","why":"review-open"}', "not while a review is asked for or open");
  const release = phone.sync.holdAutopay();
  eq(JSON.stringify(await phone.sync.lookOnReturn()), '{"kind":"skipped","why":"review-open"}', "nor while the review screen holds auto-pay");
  release();
  eq(google.requests.length, marked, "(no request to Google for either)");
  await review(phone);
  await phone.sync.syncNow();
  ok(has(phone, "r1-tablet2") && has(phone, "r1-phone"), "(the review merges both)");
  await syncs(tablet);

  // Offline: no look.
  const nav = globalThis.navigator as unknown as { onLine?: boolean };
  Object.defineProperty(nav, "onLine", { value: false, configurable: true });
  try {
    eq(JSON.stringify(await phone.sync.lookOnReturn()), '{"kind":"skipped","why":"offline"}', "not while the device is offline");
  } finally {
    delete nav.onLine;
  }

  // Signed out by Google (its sign-in lasts an hour): no look until Reconnect.
  google.now += 2 * 3600_000;
  const signedOut = await openAgain(google, phone);
  eq((await signedOut.sync.startupCheck()).kind, "unavailable", "(two hours on, the look on start can't see the folder)");
  ok(signedOut.sync.getStatus().needsAuth === true, "(and asks for Reconnect)");
  const beforeOut = google.requests.length;
  eq(JSON.stringify(await signedOut.sync.lookOnReturn()), '{"kind":"skipped","why":"signed-out"}', "not while signed out");
  eq(google.requests.length, beforeOut, "(no request to Google)");

  // A sync in error (an upload that failed, say): no look until a run of its own settles it.
  const phoneSync = phone.sync as unknown as { set(s: Partial<SyncStatus>): void };
  phoneSync.set({ phase: "error", message: "Couldn't sync just now." });
  eq(JSON.stringify(await phone.sync.lookOnReturn()), '{"kind":"skipped","why":"not-ready"}', "not while the sync is in error");
  phoneSync.set({ phase: "ready", message: undefined });

  // No folder: no look.
  const alone = await device(google);
  eq(JSON.stringify(await alone.sync.lookOnReturn()), '{"kind":"skipped","why":"not-ready"}', "nor on a device with no shared folder");
}

section("[two devices] coming back with a review waiting (item I-2): the same snapshot isn't downloaded again, card auto-pay waits during the look, and a look that fails leaves the count of snapshots waiting");
{
  google.folder("R3", "Family R3", asha);
  const phone = await connected(google, asha, "R3");
  const tablet = await connected(google, asha, "R3");
  await phone.store.saveTransaction(expense("r3-shared", "2026-06-01", 10));
  await syncs(phone);
  await syncs(tablet);
  const lookBack = async (): Promise<{ kind: string; fetched: number; downloads: string[] }> => {
    const from = google.requests.length;
    let fetched = 0;
    const kind = (await phone.sync.lookOnReturn({ beforeDownload: () => fetched++ })).kind;
    // The person doesn't open the review: the look's hold on card auto-pay ends, as it does a minute on.
    phone.sync.holdAutopay()();
    return { kind, fetched, downloads: google.requests.slice(from).filter((r) => !/GET \/files in R3$/.test(r)) };
  };

  // Card auto-pay waits while the look is under way: a payment recorded meanwhile would make the
  // phone changed, and turn a load into a merge.
  const listing = google.holdNext(/^GET \/files 'R3' in parents/);
  const looking = phone.sync.lookOnReturn();
  await listing.reached;
  ok(phone.sync.getStatus().autopayHeld === true, "card auto-pay waits while the look is under way");
  listing.release();
  eq((await looking).kind, "up-to-date", "(nothing new)");
  eq(phone.sync.getStatus().autopayHeld, undefined, "and is free again once the look has ended with nothing to review");

  // The tablet corrects the shared expense: not something new only, so the phone, with nothing
  // unsent, is asked to review it.
  await tablet.store.saveTransaction(expense("r3-shared", "2026-06-01", 12));
  await syncs(tablet);
  const first = await lookBack();
  eq(first.kind, "review", "the tablet's correction needs a review");
  eq(first.fetched, 1, "the first look downloads the snapshot to find that out, and the screen waits meanwhile");
  eq(first.downloads.length, 1, `one download (${first.downloads.join("; ")})`);
  const second = await lookBack();
  eq(second.kind, "review", "coming back again, it is still a review");
  eq(second.fetched + second.downloads.length, 0, `without downloading the same snapshot again, nor making the screen wait (${second.downloads.join("; ")})`);
  ok(phone.store.getState().transactions.find((t) => t.id === "r3-shared")?.amount === 10, "(and nothing of the tablet's is loaded without the review)");
  // If this device's sync record moved since (data written without anything left unsent), the
  // snapshot is looked at afresh: what was decided may no longer hold.
  const fingerprint = phone.store.versionFingerprint.bind(phone.store);
  phone.store.versionFingerprint = async () => ({ ...(await fingerprint()), dataSeq: (await fingerprint()).dataSeq + 1 });
  try {
    const moved = await lookBack();
    eq(moved.fetched, 1, "a moved sync record: the same snapshot is downloaded and looked at again");
  } finally {
    phone.store.versionFingerprint = fingerprint;
  }

  // Something newer from the tablet: looked at afresh.
  await tablet.store.saveTransaction(expense("r3-tablet", "2026-06-02", 20));
  await syncs(tablet);
  const third = await lookBack();
  eq(third.kind, "review", "the tablet's newer snapshot (the correction is still in it) needs a review too");
  eq(third.fetched, 1, "but it is downloaded and looked at, being a snapshot the phone hasn't seen");

  // A look that can't see the folder leaves the count of snapshots waiting, and its warning.
  const waiting = phone.sync.getStatus().lastCheck;
  ok(waiting !== undefined && "behind" in waiting && waiting.behind > 0, "(the phone counts the tablet's snapshot as waiting)");
  google.trouble = { kind: "offline" };
  try {
    eq((await phone.sync.lookOnReturn()).kind, "unavailable", "a look that can't reach the folder (the network dropped, though the device says it is online)");
  } finally {
    google.trouble = null;
  }
  eq(JSON.stringify(phone.sync.getStatus().lastCheck), JSON.stringify(waiting), "leaves the count of snapshots waiting as it was, so the warning stays");
  google.now += 2 * 3600_000;
  eq((await phone.sync.lookOnReturn()).kind, "unavailable", "a look once Google has signed the app out (its sign-in lasts an hour)");
  ok(phone.sync.getStatus().needsAuth === true, "asks for Reconnect");
  eq(JSON.stringify(phone.sync.getStatus().lastCheck), JSON.stringify(waiting), "and the count of snapshots waiting stays beside it");
}

section("[two devices] coming back, a download slower than the look's time limit (item I-2): not downloaded again on the next return, but offered by the notice, and Review now loads it");
{
  google.folder("R5", "Family R5", asha);
  const phone = await connected(google, asha, "R5");
  const tablet = await connected(google, asha, "R5");
  await syncs(phone);
  await syncs(tablet);
  (phone.sync as unknown as { deps: { returnLookMs?: number } }).deps.returnLookMs = 300;
  await tablet.store.saveTransaction(expense("r5-tablet", "2026-06-02", 20));
  await syncs(tablet);
  const download = google.holdNext(/^GET \/files\/file-/);
  const looking = phone.sync.lookOnReturn();
  await download.reached;
  eq((await looking).kind, "unavailable", "the look stops waiting for a download that takes too long");
  download.release();
  // Long enough for the download it stopped waiting for to finish, and that look to reach its end.
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 10));
  ok(!phone.store.getState().transactions.some((t) => t.id === "r5-tablet"), "(nothing is loaded by a look the screen stopped waiting for)");
  const from = google.requests.length;
  let fetched = 0;
  eq((await phone.sync.lookOnReturn({ beforeDownload: () => fetched++ })).kind, "review", "the next return says there is something to review");
  eq(fetched, 0, "without holding the screen for the same slow download again");
  ok(google.requests.slice(from).every((r) => /GET \/files in R5$/.test(r)), `nor downloading it (${google.requests.slice(from).join("; ")})`);
  const waiting = phone.sync.getStatus().lastCheck;
  eq(waiting && "behind" in waiting ? waiting.behind : -1, 1, "the notice counts it as waiting, under Review now");
  await review(phone);
  ok(phone.store.getState().transactions.some((t) => t.id === "r5-tablet"), "and Review now, which has no time limit, loads it");

  // The same, but the app went out of sight while that look ran (a phone putting the page to
  // sleep): the time may have run out for that reason, so the download isn't remembered as slow.
  await syncs(phone);
  await tablet.store.saveTransaction(expense("r5-tablet2", "2026-06-03", 30));
  await syncs(tablet);
  phone.sync.holdAutopay()(); // (the look's hold for the review above, as a minute on)
  const download2 = google.holdNext(/^GET \/files\/file-/);
  const looking2 = phone.sync.lookOnReturn({ wentOutOfSight: () => true });
  await download2.reached;
  eq((await looking2).kind, "unavailable", "a look the device put to sleep stops waiting too");
  download2.release();
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 10));
  let fetched2 = 0;
  eq((await phone.sync.lookOnReturn({ beforeDownload: () => fetched2++ })).kind, "applied", "the next return downloads it again, and loads it by itself");
  eq(fetched2, 1, "(downloaded again, the screen waiting meanwhile)");
  ok(phone.store.getState().transactions.some((t) => t.id === "r5-tablet2"), "(the tablet's second expense is here)");
}

section("[two devices] coming back, Review now tapped while the look is still listing (item I-2): the look leaves the snapshot to the review");
{
  google.folder("R6", "Family R6", asha);
  const phone = await connected(google, asha, "R6");
  const tablet = await connected(google, asha, "R6");
  await syncs(phone);
  await syncs(tablet);
  await tablet.store.saveTransaction(expense("r6-tablet", "2026-06-02", 20));
  await syncs(tablet);
  const listing = google.holdNext(/^GET \/files 'R6' in parents/);
  let fetched = 0;
  const looking = phone.sync.lookOnReturn({ beforeDownload: () => fetched++ });
  await listing.reached;
  const reviewing = phone.sync.holdAutopay(); // what opening the review does first
  listing.release();
  eq((await looking).kind, "review", "the look, which would have loaded it by itself, reports a review instead");
  eq(fetched, 0, "and doesn't download it, nor hold the screen");
  ok(!phone.store.getState().transactions.some((t) => t.id === "r6-tablet"), "nothing is loaded underneath the review");
  reviewing();
  eq(phone.sync.getStatus().autopayHeld, undefined, "(the review closing frees auto-pay: the look takes no hold of its own for a review it left the snapshot to)");
  await review(phone);
  ok(phone.store.getState().transactions.some((t) => t.id === "r6-tablet"), "and the review's Load goes through");

  // An edit saved while the look lists makes this device changed: a review, with no download.
  await tablet.store.saveTransaction(expense("r6-tablet2", "2026-06-03", 30));
  await syncs(tablet);
  const listing2 = google.holdNext(/^GET \/files 'R6' in parents/);
  let fetched2 = 0;
  const from = google.requests.length;
  const looking2 = phone.sync.lookOnReturn({ beforeDownload: () => fetched2++ });
  await listing2.reached;
  await phone.store.saveTransaction(expense("r6-phone", "2026-06-04", 40));
  listing2.release();
  eq((await looking2).kind, "review", "an expense saved on the phone while the look lists: a review");
  eq(fetched2, 0, "known without downloading the tablet's snapshot");
  ok(google.requests.slice(from).every((r) => /GET \/files in R6$/.test(r)), `(listings only: ${google.requests.slice(from).join("; ")})`);
  ok(phone.store.getState().transactions.some((t) => t.id === "r6-phone"), "(and the phone's expense is kept)");

  // Review now tapped while the look is downloading: the snapshot is still the review's to load.
  phone.sync.holdAutopay()(); // (the look's hold for the review above, as a minute on)
  await review(phone);
  await syncs(phone);
  await tablet.store.saveTransaction(expense("r6-tablet3", "2026-06-05", 50));
  await syncs(tablet);
  const download = google.holdNext(/^GET \/files\/file-/);
  let fetched3 = 0;
  const looking3 = phone.sync.lookOnReturn({ beforeDownload: () => fetched3++ });
  await download.reached;
  const reviewing3 = phone.sync.holdAutopay();
  download.release();
  eq((await looking3).kind, "review", "Review now tapped while the look downloads: a review");
  eq(fetched3, 1, "(the look had begun downloading)");
  ok(!phone.store.getState().transactions.some((t) => t.id === "r6-tablet3"), "nothing is loaded underneath that review either");
  reviewing3();
  eq(phone.sync.getStatus().autopayHeld, undefined, "(nor for one opened during the download)");
  await review(phone);
  ok(phone.store.getState().transactions.some((t) => t.id === "r6-tablet3"), "and its Load goes through");

  // Review now tapped while the look downloads, then Not now: the snapshot isn't remembered as one
  // that needs a review (it only adds), so the next return loads it by itself. And the look takes no
  // hold of its own for that review: auto-pay is free as soon as the review closes.
  await syncs(phone);
  await tablet.store.saveTransaction(expense("r6-tablet4", "2026-06-06", 60));
  await syncs(tablet);
  const download4 = google.holdNext(/^GET \/files\/file-/);
  const looking4 = phone.sync.lookOnReturn();
  await download4.reached;
  const reviewing4 = phone.sync.holdAutopay();
  download4.release();
  eq((await looking4).kind, "review", "(the look leaves it to the review)");
  reviewing4(); // Not now
  eq(phone.sync.getStatus().autopayHeld, undefined, "Not now: auto-pay is free straight away, with no minute's wait");
  eq((await phone.sync.lookOnReturn()).kind, "applied", "and the next return loads the snapshot by itself");
  ok(phone.store.getState().transactions.some((t) => t.id === "r6-tablet4"), "(the tablet's expense is here)");
}

section("[two devices] coming back while this tab is starting to send (item I-2): no look until it's done");
{
  google.folder("R4", "Family R4", asha);
  const tab = await connected(google, asha, "R4");
  await tab.store.saveTransaction(expense("r4", "2026-06-01", 10));
  const sending = tab.sync.syncNow();
  const phaseThen = tab.sync.getStatus().phase;
  const during = await tab.sync.lookOnReturn();
  eq(phaseThen, "ready", "(the send has begun but not yet shown as syncing)");
  eq(JSON.stringify(during), '{"kind":"skipped","why":"not-ready"}', "no look while this tab is sending");
  await sending;
  eq((await tab.sync.lookOnReturn()).kind, "up-to-date", "and it looks once it has sent");
}

section("[two devices] coming back while another tab of the app is sending: no look, so that tab's new file isn't counted as another device's");
await withWebLocks(async () => {
  google.folder("R2", "Family R2", asha);
  const tab = await connected(google, asha, "R2");
  await syncs(tab);
  const locks = (globalThis.navigator as unknown as { locks: { request: (n: string, o: object, cb: (l: object | null) => Promise<unknown>) => Promise<unknown> } }).locks;
  let inside: Awaited<ReturnType<typeof tab.sync.lookOnReturn>> | null = null;
  await locks.request("portfolio-sync-run", {}, async () => {
    inside = await tab.sync.lookOnReturn();
  });
  eq(JSON.stringify(inside), '{"kind":"skipped","why":"other-tab"}', "while the sync lock is held");
  eq((await tab.sync.lookOnReturn()).kind, "up-to-date", "and looks once it is let go");
});

section("[two devices] a card's 5,000 debt typed without its minus: both devices answer \"do you owe this?\", the same way or not (BUG-01)");
{
  // The card has 1,000 spent before May's statement (closed on the 10th, due on the 5th of June).
  // As money, its 5,000 covered that, so no payment was recorded. As a debt, May's is 6,000.
  const start = async (folder: string): Promise<[Device, Device]> => {
    google.folder(folder, `Family ${folder}`, asha);
    const phone = await connected(google, asha, folder);
    await phone.store.savePerson({ id: "p1", name: "Asha" });
    await phone.store.saveAccount({ id: "BANK", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: "2026-01-01" });
    await phone.store.saveAccount({
      id: "CARD", name: "Card", type: "creditcard", currency: "INR", personId: "p1", openingBalance: 5000, openingBalanceDate: "2026-05-01",
      autopay: { fromAccountId: "BANK", statementDay: 10, dueDay: 5, since: "2026-05-01" },
    });
    await phone.store.saveTransaction({ ...expense("card-may", "2026-05-05", 1000), accountId: "CARD" });
    await phone.store.reconcileAutopay("2026-06-06");
    await syncs(phone);
    return [phone, await connected(google, asha, folder)];
  };
  const answers = async (d: Device, owed: boolean): Promise<void> => {
    ok(await d.store.answerOpening("CARD", 5000, owed), `(answered ${owed ? "yes" : "no"})`);
    await d.store.reconcileAutopay("2026-06-06");
    await tick();
  };
  const card = (d: Device): Account => d.store.getState().accounts.find((a) => a.id === "CARD")!;
  const said = (d: Device): string => `${card(d).openingBalance}|${card(d).openingInFavour}|${txn(d, "autopay:CARD:2026-05-10")?.amount}|${bank(d)}`;

  const [phone, tablet] = await start("F41");
  eq(said(tablet), "5000|undefined|undefined|10000", "(both start with the 5,000 as money and no payment)");
  await answers(phone, true);
  await answers(tablet, true);
  await syncs(phone);
  eq((await syncs(tablet)).conflicts.length, 0, "both said yes, each before seeing the other's: nothing to choose");
  await syncs(phone);
  eq([said(phone), said(tablet)].join(" "), "-5000|undefined|6000|4000 -5000|undefined|6000|4000", "one flip and one payment of 6,000 on both");

  const [phone2, tablet2] = await start("F42");
  await answers(phone2, true);
  await answers(tablet2, false);
  await syncs(phone2);
  const remote = await tablet2.sync.checkRemote();
  if (!remote) throw new Error("nothing to review");
  const preview = await tablet2.sync.previewMerge(remote.doc, remote.fileId);
  eq(preview.plan.conflicts.map((c) => `${c.id}:${c.changedFields.join("+")}:${c.suggestion}`).join(), "CARD:openingBalance+openingInFavour:mine", "yes on one and no on the other: the merge asks, starting on the later answer");
  // Taking the phone's yes: its debt, its payment.
  await tablet2.sync.commitMerge(preview, { [conflictKey(preview.plan.conflicts[0])]: "theirs" }, {});
  await tablet2.store.reconcileAutopay("2026-06-06");
  eq(said(tablet2), "-5000|undefined|6000|4000", "the yes taken: 5,000 owed, with its payment, and no mark left over");
  await tablet2.sync.undoMerge();
  await tablet2.store.reconcileAutopay("2026-06-06");
  eq(said(tablet2), "5000|true|undefined|10000", "Undo merge: the tablet's own no is back, and its bank as it was");
  // Merged again with the suggested choice, the later no.
  eq((await syncs(tablet2)).pulled, "merged", "(merged again, with the suggested answer)");
  await tablet2.store.reconcileAutopay("2026-06-06");
  await syncs(tablet2);
  await syncs(phone2);
  await phone2.store.reconcileAutopay("2026-06-06");
  eq([said(phone2), said(tablet2)].join(" "), "5000|true|undefined|10000 5000|true|undefined|10000", "the no taken: in your favour on both, and the payment made for the debt goes");

  // A device that hasn't loaded the answer edits the account, later than the answer.
  const [phone3, tablet3] = await start("F43");
  await answers(phone3, true);
  await syncs(phone3);
  await tablet3.store.saveAccount({ ...card(tablet3), name: "Blue card" });
  const third = await syncs(tablet3);
  eq(third.conflicts.map((c) => c.changedFields.join("+")).join(), "name+openingBalance", "the merge asks, naming the opening balance");
  await tablet3.store.reconcileAutopay("2026-06-06");
  eq(isUnsaid(card(tablet3)), true, "if the copy without the answer is kept, the question comes back: the answer isn't lost unseen");
}

section("[two devices] wallet holdings no account reads any more (BUG-21), and ones not found in the wallet (BUG-34)");
{
  // A made-up wallet with SOL at $10,000 and a Kamino position at $25,000, read on 1 December.
  const address = base58Encode(new Uint8Array(32).fill(7));
  const SOL: OnchainLink = { kind: "token", mint: SOL_MINT, symbol: "SOL" };
  const LOAN: OnchainLink = { kind: "kamino", section: "lending", key: "OB1" };
  const wallet: Account = { id: "W", name: "Phantom", type: "crypto", currency: "USD", personId: "p1", wallet: { chain: "solana", address } };
  const reads = async (d: Device, day: string, sol: number | null, loan: number | null, accountId = "W"): Promise<void> => {
    const st = d.store.getState();
    const sources = new Set([linkKey(SOL), "kamino:lending"]);
    const positions = ([[SOL, sol, "SOL"], [LOAN, loan, "Kamino"]] as const).flatMap(([link, valueUsd, name]) => (valueUsd === null ? [] : [{ link, name, valueUsd, detail: "" }]));
    const events = new Map(st.holdings.map((h) => [h.id, st.holdingEvents.filter((e) => e.holdingId === h.id)]));
    const plan = planWalletRefresh([{ accountId, positions, answered: sources, complete: sources, empty: new Set(), problems: [] }], st.accounts, st.holdings, events, day, new Date().toISOString());
    await d.store.applyWalletRefresh(plan);
    await tick();
  };
  const start = async (folder: string): Promise<[Device, Device]> => {
    google.folder(folder, `Wallets ${folder}`, asha);
    const phone = await connected(google, asha, folder);
    await phone.store.savePerson({ id: "p1", name: "Asha" });
    await phone.store.saveAccount(wallet);
    await reads(phone, "2026-12-01", 10000, 25000);
    await syncs(phone);
    return [phone, await connected(google, asha, folder)];
  };
  /** What the totals count, how many holdings there are, and how many need the owner's word. */
  const said = (d: Device): string => {
    const st = d.store.getState();
    const events = new Map(st.holdings.map((h) => [h.id, st.holdingEvents.filter((e) => e.holdingId === h.id)]));
    const sum = st.holdings.filter((h) => !h.archived).reduce((t, h) => t + (currentHoldingValue(events.get(h.id)!) ?? 0), 0);
    return `${sum}|${st.holdings.length}|${unreadHoldings(st.accounts, st.holdings, events).filter((u) => !u.kept).length}`;
  };
  const answerAll = (d: Device, a: UnreadAnswer, after: Account): Promise<void> => answerUnread(d.store, d.store.getState().holdings.map((holding) => ({ holding, twins: [] })), a, after);

  const [phone, tablet] = await start("W1");
  eq(said(tablet), "35000|2|0", "(both start with $35,000 in two holdings)");
  await answerAll(phone, "stop", { ...wallet, wallet: undefined });
  await syncs(phone);
  await syncs(tablet);
  eq(`${said(phone)} ${said(tablet)}`, "0|2|0 0|2|0", "the phone removes the address and stops counting: the tablet follows, with nothing to ask");

  const [phone2, tablet2] = await start("W2");
  await answerAll(phone2, "stop", { ...wallet, archived: true });
  await syncs(phone2);
  await reads(tablet2, "2026-12-02", 11000, 25000);
  const merged = await syncs(tablet2);
  eq(merged.pulled, "merged", "the tablet read the wallet before it heard of that: a merge");
  await syncs(phone2);
  eq(`${said(phone2)} ${said(tablet2)}`, "0|2|0 0|2|0", "stopped on both, with the tablet's $11,000 reading kept in the history");
  eq(phone2.store.getState().holdingEvents.length, 3, "(the two readings of 1 December and the one of the 2nd)");
  await phone2.store.saveAccount(wallet);
  await reads(phone2, "2026-12-03", 12000, 26000);
  await syncs(phone2);
  await syncs(tablet2);
  eq(`${said(phone2)} ${said(tablet2)}`, "38000|2|0 38000|2|0", "unarchived and read again on the phone: both count $38,000 in the same two holdings");

  const [phone3, tablet3] = await start("W3");
  await answerAll(phone3, "keep", { ...wallet, wallet: undefined });
  await syncs(phone3);
  await tick();
  await answerAll(tablet3, "stop", { ...wallet, wallet: undefined });
  const asks = await syncs(tablet3);
  await syncs(phone3);
  ok(asks.conflicts.every((c) => c.collection !== "holdingEvents") && said(phone3) === said(tablet3), `kept on the phone and stopped later on the tablet: both end the same (${said(phone3)})`);
  eq(said(phone3).split("|")[0], "0", "…with the later answer, stop, as the merge suggests");

  const [phone4, tablet4] = await start("W4");
  // Not found on the phone on the 2nd, and called gone there; the tablet reads it on the 3rd.
  const st4 = phone4.store.getState();
  const loan = st4.holdings.find((h) => h.onchain!.kind === "kamino")!;
  await answerUnlisted(phone4.store, [{ holding: loan, value: 25000, valueOn: "2026-12-01", since: "2026-12-02", twins: [] }], new Map([[loan.id, "gone"]]), () => {});
  eq(said(phone4), "10000|2|0", "(gone on the phone: $10,000 left)");
  await reads(tablet4, "2026-12-03", 10000, 24000);
  await syncs(phone4);
  await syncs(tablet4);
  await syncs(phone4);
  eq(`${said(phone4)} ${said(tablet4)}`, "34000|2|0 34000|2|0", "the tablet found it a day later: its reading counts on both");

  // The address moves to another account with the first one's holdings kept: the money counts twice.
  const twice = async (folder: string): Promise<[Device, Device]> => {
    const [a, b] = await start(folder);
    await answerAll(a, "keep", { ...wallet, wallet: undefined });
    await a.store.saveAccount({ ...wallet, id: "V", name: "Ledger" });
    await reads(a, "2026-12-02", 10000, 25000, "V");
    await syncs(a);
    await syncs(b);
    return [a, b];
  };
  /** Answer what is asked, as the screen shows it. */
  const says = async (d: Device, a: UnreadAnswer): Promise<void> => {
    const st = d.store.getState();
    const list = unreadHoldings(st.accounts, st.holdings, new Map(st.holdings.map((h) => [h.id, st.holdingEvents.filter((e) => e.holdingId === h.id)])));
    await answerUnread(d.store, list.filter((u) => !u.kept), a);
    await tick();
  };
  const [phone5, tablet5] = await twice("W5");
  eq(`${said(phone5)} ${said(tablet5)}`, "70000|4|2 70000|4|2", "both devices ask about the two holdings that count twice");
  await says(phone5, "keep");
  await syncs(phone5);
  await syncs(tablet5);
  eq(`${said(phone5)} ${said(tablet5)}`, "70000|4|0 70000|4|0", "kept beside the others on the phone: the tablet doesn't ask either");

  const [phone6, tablet6] = await twice("W6");
  await says(phone6, "keep");
  await syncs(phone6);
  await says(tablet6, "stop");
  const both = await syncs(tablet6);
  await syncs(phone6);
  eq(both.pulled, "merged", "(kept on the phone, stopped on the tablet before it heard of that)");
  eq(both.conflicts.filter((c) => c.collection === "holdingEvents").length, 0, "nothing is asked about the records of the answers");
  eq(`${said(phone6)} ${said(tablet6)}`, "35000|4|0 35000|4|0", "both end with the money counted once, and nothing to ask");
}

section("[two devices] both record the end of the same deposit before they sync: it counts once (BUG-130)");
{
  const FEB = { mode: "withdraw", date: "2026-02-14", accountId: "BANK", amount: 121223, rate: 1 } as const;
  const next = (name: string, amount: number) => ({ name, amount, ratePct: 6, compounding: "annually", startDate: "2026-02-14", maturityDate: "2027-02-14" }) as const;
  const renewal = (...deposits: ReturnType<typeof next>[]) => ({ mode: "renew", date: "2026-02-14", payout: 121223, deposits, rest: { accountId: "BANK", rate: 1 } }) as const;
  let folders = 0;
  /** Two devices that both have 1,000 in the bank and a deposit of 120,000, and have nothing unsent. */
  const start = async (incomeMode: Holding["incomeMode"] = "accumulating"): Promise<[Device, Device]> => {
    const folder = `D${++folders}`;
    google.folder(folder, `Deposits ${folder}`, asha);
    const a = await connected(google, asha, folder);
    await a.store.savePerson({ id: "p1", name: "Asha" });
    await a.store.saveAccount({ id: "BANK", name: "City Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000, openingBalanceDate: "2026-01-01" });
    await a.store.saveHolding({ ...deposit("FD", "Two month deposit", 6, "2026-02-14"), incomeMode });
    await a.store.saveHoldingEvent({ id: "o", holdingId: "FD", date: "2025-12-14", type: "opening", amount: 120000 });
    await syncs(a);
    const b = await connected(google, asha, folder);
    await tick();
    return [a, b];
  };
  const preview = async (d: Device) => {
    const remote = await d.sync.checkRemote();
    if (!remote) throw new Error("nothing to merge");
    return d.sync.previewMerge(remote.doc, remote.fileId);
  };
  const sales = (d: Device): HoldingEvent[] => events(d, "FD").filter((e) => e.type === "sell");
  const income = (d: Device): Transaction[] => d.store.getState().transactions.filter((t) => t.type === "income");
  /** The bank's balance, and how many sales of the deposit, payouts in the bank and other deposits there are. */
  const has = (d: Device): string => `${bank(d)}|${sales(d).length}|${income(d).length}|${d.store.getState().holdings.length - 1}`;
  /** What the merge's note says of the deposit: which records of each device would both stay with these choices. */
  type Preview = Awaited<ReturnType<typeof preview>>;
  const note = (m: Preview, choices: Record<string, ConflictChoice> = {}, deletions: Record<string, DeletionChoice> = {}): string =>
    keptTwice(m.twice ?? [], choices, settleDeletions(m.plan, choices, deletions).choice)
      .map((t) => `${t.kind}:${[t.here, t.there].map((side) => side.map((r) => r.record.id.replace(/renewed-\w+-/, "N")).join("+")).join("/")}${t.runs ? `, and it runs ${t.runs}` : ""}`)
      .join(",");
  // The build puts this in each screen by itself; run without it, a screen looks for it here.
  Object.assign(globalThis, { React });
  /** Whether the dialog has these words as it opens. */
  const says = (m: Preview, words: string): boolean =>
    renderToStaticMarkup(React.createElement(MergeModal, { plan: m.plan, twice: m.twice, onCancel: () => undefined, onConfirm: () => undefined })).includes(words);
  const shown = (m: Preview): boolean => says(m, "merging keeps both");
  const asked = (m: Preview): string => [...new Set(m.plan.deletions.map((d) => `${d.suggestion}:${d.reason}`))].join(",");
  const keepAll = (m: Preview): Record<string, DeletionChoice> => Object.fromEntries(m.plan.deletions.map((d) => [conflictKey(d), "keep"]));
  const allOf = (m: Preview, side: ConflictChoice): Record<string, ConflictChoice> => Object.fromEntries(m.plan.conflicts.map((c) => [conflictKey(c), side]));
  /** Both devices sync until neither has anything to send, and hold the same then. */
  const meet = async (a: Device, b: Device, want: string, label: string): Promise<void> => {
    await syncs(a);
    await syncs(b);
    await syncs(a);
    eq(`${has(a)} ${has(b)}`, `${want} ${want}`, label);
    eq(differences(a, b).join(","), "", "…and both hold the same data");
  };
  // 1,000 and the payout of 121,223.
  const ONCE = "122223|1|1|0";

  {
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", FEB);
    await syncs(a);
    const m = await preview(b);
    eq(`${m.plan.conflicts.length}|${m.plan.summary.onlyHere}|${m.plan.summary.onlyOther}`, "0|0|0", "the same payout on both: nothing differs, nothing to ask");
    eq(note(m), "", "…and nothing to warn about");
    await b.sync.commitMerge(m);
    await meet(a, b, ONCE, "merged, the bank has it once: 1,000 + 121,223 = 122,223");
  }
  {
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", { ...FEB, date: "2026-02-15", amount: 121000 });
    await syncs(a);
    const m = await preview(b);
    eq(m.plan.conflicts.map((c) => `${c.collection}:${c.suggestion}:${c.changedFields.join("+")}`).sort().join(","), "holdingEvents:mine:amount+date,transactions:mine:amount+date", "another amount and day: the merge asks about the sale and the bank entry, and starts on the later copy of both");
    await b.sync.commitMerge(m);
    await meet(a, b, "122000|1|1|0", "with the later one: 1,000 + 121,000 = 122,000");
  }
  {
    const [a, b] = await start("payout");
    await a.store.settleFd("FD", renewal(next("Next deposit", 121000)));
    await tick();
    await b.store.settleFd("FD", renewal(next("Next deposit", 121000)));
    await syncs(a);
    const m = await preview(b);
    eq(`${m.plan.conflicts.length}|${m.plan.summary.onlyHere}|${m.plan.summary.onlyOther}|${note(m)}`, "0|0|0|", "the same renewal on both: nothing to ask");
    await b.sync.commitMerge(m);
    // 121,223 - 121,000 = 223 is the rest.
    await meet(a, b, "1223|1|1|1", "one new deposit, and the rest of 223 in the bank once");
    const [one] = a.store.getState().holdings.filter((h) => h.id !== "FD");
    eq(events(a, one!.id).map((e) => `${e.type}:${e.amount}`).sort().join(","), "opening:121000,valuation:121000", "…which holds 121,000 once");
  }
  {
    const [a, b] = await start();
    await a.store.settleFd("FD", renewal(next("Next deposit", 121000)));
    await tick();
    await b.store.settleFd("FD", renewal(next("One year", 60000), next("Two years", 61000)));
    await syncs(a);
    const m = await preview(b);
    eq(note(m), "", "renewed into one deposit there and later into two here: what the merge starts on is what this device has, so there is nothing to say");
    eq(note(m, allOf(m, "theirs")), "deposit:opening-N2/opening-N1", "…with the other device's versions chosen, its one deposit and the second one from here would both stay: said");
    await b.sync.commitMerge(m);
    await meet(a, b, "1223|1|1|2", "with the later one: its two deposits, and the rest once");
  }
  {
    const [a, b] = await start();
    await a.store.settleFd("FD", renewal(next("Next deposit", 121000)));
    await tick();
    await b.store.settleFd("FD", FEB);
    await syncs(a);
    const m = await preview(b);
    eq(m.plan.conflicts.map((c) => c.collection).sort().join(","), "holdingEvents,transactions", "renewed there, and paid out here later: the merge asks about the sale and the bank entry");
    eq(note(m), "deposit:payout-FD/opening-N1", "…and says that the payout from here and the new deposit from there both stay");
    eq(shown(m), true, "…in the dialog, as it opens");
    eq(note(m, allOf(m, "theirs")), "", "…until the other device's sale and entry are chosen: then all of it is the renewal");
    eq(note(m, { "transactions:payout-FD": "theirs" }), "", "…or its entry alone, as the money is in one place then");
    await b.sync.commitMerge(m);
    eq(has(b), "122223|1|1|1", "(merged as it was, the bank has the payout, and the new deposit is there too)");
    // The person does what the note says.
    await tick();
    await b.store.deleteHolding(b.store.getState().holdings.find((h) => h.id !== "FD")!.id);
    await syncs(b);
    await a.store.saveTransaction(expense("e", "2026-02-20", 100));
    const back = await preview(a);
    eq(asked(back), "delete:deleted", "the wrong one deleted there after merging: the merge on the other device suggests to delete it, not to keep it");
    eq(note(back), "", "…and has nothing to say");
    await a.sync.commitMerge(back);
    await meet(a, b, "122123|1|1|0", "…so it stays away on both");
  }
  {
    // A snapshot from a file, on a device with no folder.
    const [a, lone] = [(await start())[0], await device(google)];
    await lone.store.applyDocument(await a.store.exportDocument());
    await a.store.settleFd("FD", renewal(next("Next deposit", 121000)));
    await tick();
    await lone.store.settleFd("FD", FEB);
    const m = await lone.sync.previewMerge(await a.store.exportDocument());
    eq(`${m.ackBlocked}|${note(m)}`, "unavailable|deposit:payout-FD/opening-N1", "with no folder to look at, the merge says so too");
  }
  {
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", renewal(next("Next deposit", 121000)));
    await syncs(b);
    const m = await preview(a);
    eq(note(m), "", "paid out here, and renewed there later: the merge starts on all of the renewal, so there is nothing to say");
    eq(note(m, allOf(m, "mine")), "deposit:payout-FD/opening-N1", "…with this device's payout chosen, the new deposit from there would stay too: said");
    await a.sync.commitMerge(m);
    await meet(a, b, "1223|1|1|1", "merged as it was: the new deposit of 121,000, and the rest of 223 in the bank");
  }

  // One recording, on both devices after a sync, and then put right on one of them (BUG-130). What was
  // recorded by mistake is deleted there, and the merge must not bring it back.
  const full = { mode: "renew", date: "2026-02-14", payout: 121223, deposits: [next("Next deposit", 121223)] } as const;
  for (const [what, wrong, right, want] of [
    ["a payout that was a renewal in full", FEB, full, "900|1|0|1"],
    ["a renewal in full that was a payout", full, FEB, "122123|1|1|0"],
    ["a renewal with a rest that was one in full", renewal(next("Next deposit", 121000)), full, "900|1|0|1"],
    ["a renewal into two that was one into one", renewal(next("One year", 60000), next("Two years", 61000)), full, "900|1|0|1"],
  ] as const) {
    for (const [how, where] of [["deleted by hand", "it was recorded"], ["deleted by hand", "it was loaded"], ["a backup from before restored", "it was recorded"]] as const) {
      const [a, b] = await start();
      const backup = await a.store.exportDocument();
      await a.store.settleFd("FD", wrong);
      await syncs(a);
      await syncs(b);
      await tick();
      const [d, other] = where === "it was recorded" ? [a, b] : [b, a];
      if (how === "deleted by hand") {
        const s = d.store.getState();
        for (const h of s.holdings) if (h.id !== "FD") await d.store.deleteHolding(h.id);
        for (const t of income(d)) await d.store.deleteTransaction(t.id);
        for (const e of sales(d)) await d.store.deleteHoldingEvent(e.id);
        await d.store.saveHolding({ ...holding(d, "FD")!, archived: undefined });
      } else await d.store.applyDocument(backup, { dirty: true, recordRemoved: true });
      await tick();
      await d.store.settleFd("FD", right);
      await syncs(d);
      await tick();
      await other.store.saveTransaction(expense("e", "2026-02-20", 100));
      const m = await preview(other);
      const label = `${what}, ${how} and recorded again on the device where ${where}`;
      eq(`${asked(m)}|${note(m)}|${shown(m)}`, "delete:deleted||false", `${label}: the other device's merge suggests to delete what was wrong, and has nothing to say`);
      await other.sync.commitMerge(m);
      await meet(other, d, want, "…so the money is there once, on both");
    }
  }

  for (const merges of ["taken back", "put right"] as const) {
    // The mistake is seen on both: one device puts it right, and the other takes it back after that.
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await syncs(a);
    await syncs(b);
    for (const d of [a, b]) {
      await tick();
      await d.store.deleteTransaction(income(d)[0]!.id);
      await d.store.deleteHoldingEvent(sales(d)[0]!.id);
      await d.store.saveHolding({ ...holding(d, "FD")!, archived: undefined });
      await tick();
      if (d === a) await d.store.settleFd("FD", full);
    }
    const [d, other] = merges === "taken back" ? [b, a] : [a, b];
    await syncs(other);
    const m = await preview(d);
    const [says, right] = merges === "taken back" ? (["deposit:/opening-N1, and it runs here", "theirs"] as const) : (["deposit:opening-N1/, and it runs there", "mine"] as const);
    eq(`${asked(m)}|${note(m)}`, `delete:deleted|${says}`, `a payout put right as a renewal on one device, and only taken back on the other later: merged where it was ${merges}, the deposit runs again beside the new one, and the merge says so`);
    eq(note(m, allOf(m, right)), "", "…until the version of the deposit that ended is chosen");
    await d.sync.commitMerge(m, allOf(m, right), keepAll(m));
    await meet(d, other, "1000|1|0|1", "…and with its sale kept, it is the renewal on both");
  }

  for (const [what, all] of [["the bank entry", false], ["the bank entry and the sale", true]] as const) {
    // Both recorded it, and the phone deletes its own before it has heard of the tablet's. One id is one
    // payout, so the merge can't tell that from the payout deleted on purpose. It asks.
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", FEB);
    await tick();
    await a.store.deleteTransaction(income(a)[0]!.id);
    if (all) await a.store.deleteHoldingEvent(sales(a)[0]!.id);
    await syncs(b);
    const m = await preview(a);
    eq(asked(m), "delete:deleted", `the phone deleted ${what} of its own: the merge asks about the tablet's, and suggests to delete it`);
    eq(`${says(m, "deleted together")}|${says(m, "deleted only its own")}`, "false|true", "…and its row says when to keep it");
    await a.sync.commitMerge(m, {}, keepAll(m));
    await meet(a, b, ONCE, "…and with Keep it, the payout is there once");
  }
  {
    // A deletion of the one recording that both have is one still (BUG-03).
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await syncs(a);
    await syncs(b);
    await tick();
    await b.store.saveTransaction(expense("e", "2026-02-20", 100));
    await a.store.deleteTransaction(income(a)[0]!.id);
    await syncs(a);
    const m = await preview(b);
    eq(asked(m), "delete:deleted", "recorded once, on both after a sync, and deleted on the phone: suggested to delete");
    await b.sync.commitMerge(m);
    await meet(a, b, "900|1|0|0", "…on both");
  }
  {
    // The phone's payout is let go for the entry that the bank's file gave it.
    const [a, b] = await start();
    const row: Transaction = { ...expense("imptxn:BANK:row", "2026-02-14", 121223), type: "income", note: "NEFT" };
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", FEB);
    await tick();
    await a.store.saveTransaction(row);
    await a.store.deleteTransaction(income(a).find((t) => t.id !== row.id)!.id);
    await a.store.saveHoldingEvent({ ...sales(a)[0]!, txnId: row.id });
    await syncs(b);
    const m = await preview(a);
    eq(m.plan.deletions.map((d) => `${d.suggestion}:${d.reason}`).join(","), "delete:deleted", "the phone let its entry go for another: the tablet's goes too");
    await a.sync.commitMerge(m);
    await meet(a, b, ONCE, "…and the payout is there once");
  }
  {
    // Deleted, and recorded again: for both devices the same record as before.
    const [a, b] = await start();
    await a.store.settleFd("FD", FEB);
    await syncs(a);
    await syncs(b);
    await tick();
    await a.store.deleteTransaction(income(a)[0]!.id);
    await a.store.deleteHoldingEvent(sales(a)[0]!.id);
    await syncs(a);
    await syncs(b);
    eq(has(b), "1000|0|0|0", "(deleted on both)");
    await tick();
    await b.store.saveTransaction(expense("e", "2026-02-20", 100));
    await a.store.recordFdSale("FD", { date: "2026-02-14", amount: 121223 });
    eq((a.store.getState().settings.deletions ?? []).some((d) => d.id === sales(a)[0]!.id), false, "recorded again, it is no longer in the list of what was deleted");
    await syncs(a);
    const m = await preview(b);
    eq(m.plan.deletions.map((d) => `${d.suggestion}:${d.reason}`).join(","), "keep:edited-after", "the merge on the tablet, which knows it as deleted, keeps it");
    await b.sync.commitMerge(m);
    await meet(a, b, "900|1|0|0", "…on both");
  }
  {
    // The phone goes back to a backup from before the payout, after both recorded it.
    const [a, b] = await start();
    const backup = await a.store.exportDocument();
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", FEB);
    await tick();
    await a.store.applyDocument(backup, { dirty: true, recordRemoved: true });
    eq(has(a), "1000|0|0|0", "(restored, the phone has no payout)");
    await syncs(b);
    const m = await preview(a);
    eq(asked(m), "delete:deleted", "a backup from before the payout: the merge asks about the tablet's, as for a payout that was deleted");
    await a.sync.commitMerge(m, {}, keepAll(m));
    await meet(a, b, ONCE, "…and with Keep it, its money is in the bank once");
  }
  {
    // The same with more records gone at once: the dialog has one card for them, and no rows yet.
    const [a, b] = await start();
    const backup = await a.store.exportDocument();
    for (const id of ["e1", "e2", "e3", "e4"]) await a.store.saveTransaction(expense(id, "2026-02-01", 10));
    await syncs(a);
    await syncs(b);
    await a.store.settleFd("FD", FEB);
    await tick();
    await b.store.settleFd("FD", FEB);
    await tick();
    await a.store.applyDocument(backup, { dirty: true, recordRemoved: true });
    await syncs(a);
    const m = await preview(b);
    eq(`${m.plan.deletions.length}|${says(m, "deleted together")}|${says(m, "Suggested: delete it")}|${says(m, "deleted only its own")}`, "6|true|false|true", "four expenses and a payout, gone with a restore: their card says when to keep the payout");
  }
  {
    // The same, and the phone records it again after the restore.
    const [a, b] = await start();
    const backup = await a.store.exportDocument();
    await a.store.settleFd("FD", FEB);
    await syncs(a);
    await syncs(b);
    await tick();
    await a.store.applyDocument(backup, { dirty: true, recordRemoved: true });
    await a.store.settleFd("FD", { ...FEB, amount: 121200 });
    await meet(b, a, "122200|1|1|0", "restored and recorded again with another amount: 1,000 + 121,200, once");
  }
  {
    const [a, b] = await start();
    await b.store.settleFd("FD", FEB);
    await syncs(b);
    await a.store.saveTransaction(expense("e", "2026-02-20", 100));
    await syncs(a);
    eq(has(a), "122123|1|1|0", "(the phone merged the tablet's payout)");
    await a.sync.undoMerge();
    eq(has(a), "900|0|0|0", "(and undid the merge)");
    await tick();
    await a.store.settleFd("FD", FEB);
    await meet(a, b, "122123|1|1|0", "undone, recorded by hand and merged again: once");
  }
  {
    // A device on a release that still makes random ids.
    const [a, b] = await start();
    await a.store.saveTogether({
      transactions: [{ ...expense("0b51c7de-0000-4000-8000-000000000001", "2026-02-14", 121223), type: "income", note: "FD settled: Two month deposit", excludeFromReports: true }],
      holdings: [{ ...holding(a, "FD")!, archived: true }],
      holdingEvents: [{ id: "0b51c7de-0000-4000-8000-000000000002", holdingId: "FD", date: "2026-02-14", type: "sell", amount: 121223, closes: true, note: "Settled", txnId: "0b51c7de-0000-4000-8000-000000000001" }],
    });
    await tick();
    await b.store.settleFd("FD", FEB);
    await syncs(a);
    const m = await preview(b);
    eq(note(m).replace(/0b51c7de-[-\w]+(?=\d)/g, ""), "deposit:payout-FD+settled-FD/1+2", "recorded by an older version there: two entries and two sales, and the merge says so");
  }
  {
    const [a, b] = await start();
    const fix = (id: string, by: number, day: string): Transaction => correctionEntry(account(a), by, day, "", id, false)!;
    await a.store.saveTransaction(fix("c1", 250, "2026-02-20"));
    await a.store.saveTransaction(fix("c2", 10, "2026-02-21"));
    await b.store.saveTransaction(fix("c3", -40, "2026-02-20"));
    await b.store.saveTransaction(fix("c4", 5, "2026-02-22"));
    await syncs(a);
    const m = await preview(b);
    eq(note(m), "correction:c3/c1", "the balance of one account corrected on both for one day: the merge says so, and not for other days");
    eq(m.plan.conflicts.length, 0, "…and asks nothing, as two people can each have a reason for one");
    await b.sync.commitMerge(m);
    // 1,000 + 250 + 10 - 40 + 5.
    await meet(a, b, "1225|0|3|0", "both are kept");
  }

  section("[two devices] a restored backup holds on the other device too, also for what it changes back (BUG-155)");
  const runs = (d: Device): boolean => !holding(d, "FD")!.archived;
  /** The phone makes a backup, does `then`, and both sync. Then it restores the backup, and sends that. */
  const restored = async ([a, b]: [Device, Device], then: () => Promise<unknown>, alone?: () => Promise<unknown>, again = 1): Promise<Preview> => {
    const backup = await a.store.exportDocument();
    await tick();
    await then();
    await syncs(a);
    await syncs(b);
    await tick();
    await alone?.();
    for (let n = 0; n < again; n++) {
      await tick();
      await a.store.applyDocument(backup, { dirty: true, recordRemoved: true });
    }
    await syncs(a);
    return preview(b);
  };
  const starts = (m: Preview): string => m.plan.conflicts.map((c) => `${c.id}:${c.suggestion}`).join(",");
  for (const [what, end, had] of [["paid out", FEB, "122223|1|1|0"], ["renewed", renewal(next("Next deposit", 121000)), "1223|1|1|1"]] as const) {
    const [a, b] = await start();
    const m = await restored([a, b], () => a.store.settleFd("FD", end));
    eq(`${starts(m)}|${asked(m)}`, "FD:theirs|delete:deleted", `the deposit was ${what} after the backup: the merge starts on it running again, as on its money going`);
    await b.sync.commitMerge(m);
    eq(`${has(b)}|${runs(b)}`, "1000|0|0|0|true", "…so it is there as in the backup");
    await b.sync.undoMerge();
    eq(`${has(b)}|${runs(b)}`, `${had}|false`, "…Undo merge brings back what was there");
    await meet(b, a, "1000|0|0|0", "…and merged again, it is as in the backup on both");
    eq(`${runs(a)}|${runs(b)}`, "true|true", "…where it runs");
  }
  {
    const [a, b] = await start();
    const m = await restored([a, b], () => a.store.saveAccount({ ...account(a), openingBalance: 9999 }), () => b.store.saveTransaction(expense("e", "2026-02-20", 100)));
    eq(starts(m), "BANK:theirs", "an opening balance changed after the backup: the merge starts on the one that was restored");
    await meet(b, a, "900|0|0|0", "1,000 less the 100 that the other device entered meanwhile, on both");
  }
  for (const [when, want] of [["before", 100], ["after", 300]] as const) {
    const [a, b] = await start();
    await a.store.saveTransaction(expense("x", "2026-02-20", 100));
    await syncs(a);
    await syncs(b);
    const change = async (): Promise<unknown> => b.store.saveTransaction(expense("x", "2026-02-20", 300));
    const m = await restored([a, b], () => a.store.saveTransaction(expense("x", "2026-02-20", 200)), when === "before" ? change : undefined);
    if (when === "after") await change();
    const again = await preview(b);
    eq(starts(when === "before" ? m : again), `x:${when === "before" ? "theirs" : "mine"}`, `an entry of 100 that the other device made 300 ${when} the restore: the merge asks, and starts on the later one`);
    await meet(b, a, `${1000 - want}|0|0|0`, `…${want}, on both`);
  }
  for (const again of [2, 3]) {
    const [a, b] = await start();
    const m = await restored([a, b], () => a.store.saveAccount({ ...account(a), openingBalance: 9999 }), undefined, again);
    eq(starts(m), "BANK:theirs", `the same backup restored ${again} times: it holds as after the first`);
  }
  {
    // A price that a refresh fetched is no one's edit: the later one of the other device isn't beaten by a restored one.
    const [a, b] = await start();
    const day = "2026-02-20";
    const price = (p: number): HoldingEvent => ({ id: autoValuationId("ETF", day), holdingId: "ETF", date: day, type: "valuation", amount: p * 10, price: p, note: AUTO_VALUATION_NOTE });
    await a.store.saveHolding({ id: "ETF", name: "World Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
    await a.store.saveHoldingEvent({ id: "buy", holdingId: "ETF", date: "2026-01-05", type: "buy", units: 10, price: 90 });
    await a.store.saveTransaction(expense("x", "2026-02-20", 100));
    await a.store.addValuations([price(100)]);
    await syncs(a);
    await syncs(b);
    const m = await restored([a, b], async () => {
      await a.store.addValuations([price(120)]);
      await a.store.saveTransaction(expense("x", "2026-02-20", 200));
    });
    eq(starts(m), "x:theirs,auto-ETF-2026-02-20:mine", "of an entry and a price that both changed after the backup, only the entry starts on the restored one");
    await b.store.addValuations([price(130)]);
    await meet(b, a, "900|0|0|1", "the entry is as in the backup on both");
    eq([a, b].map((d) => currentHoldingValue(events(d, "ETF"))).join(), "1300,1300", "…and the price is the later one, that the other device fetched");

    // The buy was 60 units, not 10, and the person typed 6,500 over the fetched price: both go back.
    const saved = (id: string): HoldingEvent => events(a, "ETF").find((e) => e.id === id)!;
    const both = await restored([a, b], async () => {
      await a.store.saveHoldingEvent({ ...saved("buy"), units: 60 });
      await a.store.saveHoldingEvent({ ...saved(price(130).id), amount: 6500 });
    });
    eq(`${starts(both)}|${currentHoldingValue(events(b, "ETF"))}`, "buy:theirs,auto-ETF-2026-02-20:theirs|6500", "a price typed over by hand after the backup: the merge starts on the fetched one again, as on the buy");
    await meet(b, a, "900|0|0|1", "…and on both devices");
    eq([a, b].map((d) => `${netUnits(events(d, "ETF"))} ${currentHoldingValue(events(d, "ETF"))}`).join(), "10 1300,10 1300", "…it is 10 units at 130 again");

    for (const times of [1, 2]) {
      const m = await restored([a, b], () => a.store.deleteHoldingEvent(price(130).id), () => b.store.saveTransaction(expense(`own${times}`, "2026-02-20", 10)), times);
      eq(asked(m), "keep:edited-after", `the fetched price deleted after the backup, and the backup restored ${times === 1 ? "once" : "twice"}: the merge starts on keeping it`);
      await meet(b, a, `${900 - 10 * times}|0|0|1`, "…with an entry that the other device made meanwhile");
      eq([a, b].map((d) => currentHoldingValue(events(d, "ETF"))).join(), "1300,1300", "…and the price is there on both");
    }

    // The older of two backups has the price, and the newer one the 6,500 typed over it.
    const older = await a.store.exportDocument();
    await a.store.saveHoldingEvent({ ...saved(price(130).id), amount: 6500 });
    await syncs(a);
    await syncs(b);
    const newer = await restored([a, b], () => a.store.applyDocument(older, { dirty: true, recordRemoved: true }));
    eq(`${starts(newer)}|${currentHoldingValue(events(b, "ETF"))}`, "auto-ETF-2026-02-20:theirs|1300", "the older backup restored, and then the newer one: the merge starts on the value that was typed over the price");
    await meet(b, a, "880|0|0|1", "…and on both devices");
    eq([a, b].map((d) => currentHoldingValue(events(d, "ETF"))).join(), "6500,6500", "…it is 6,500 again");
  }
  // A fund of 10 units with 1,000 typed for it, and then a purchase of 5 with an earlier date: nothing says
  // what the 15 are worth. After the backup the value is saved in some way that goes with the units then.
  type Save = (d: Device, id: string, change: Partial<HoldingEvent>) => Promise<unknown>;
  const save: Save = (d, id, change) => d.store.saveHoldingEvent({ ...events(d, "ETF").find((e) => e.id === id)!, ...change });
  const buy = (id: string, date: string, units: number): HoldingEvent => ({ id, holdingId: "ETF", date, type: "buy", units, price: 100 });
  const fund = (d: Device): string => `${netUnits(events(d, "ETF"))} ${currentHoldingValue(events(d, "ETF"))}`;
  for (const [what, then, was] of [
    ["the purchase was 50, and with it the fund is worth 6,000", async (d) => { await save(d, "late", { units: 50 }); await tick(); await save(d, "v", { amount: 6000 }); }, "60 6000"],
    ["there was another purchase of 50, and with it the fund is worth 6,000", async (d) => { await d.store.saveHoldingEvent(buy("more", "2026-01-25", 50)); await tick(); await save(d, "v", { amount: 6000 }); }, "65 6000"],
    ["the value is saved once more as it is, for the 15", (d) => save(d, "v", {}), "15 1000"],
    ["the value is deleted", (d) => d.store.deleteHoldingEvent("v"), "15 null"],
  ] as [string, (d: Device) => Promise<unknown>, string][]) {
    for (const own of [false, true]) {
      const [a, b] = await start();
      await a.store.saveHolding({ id: "ETF", name: "World Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
      await a.store.saveHoldingEvent(buy("first", "2026-01-05", 10));
      await a.store.saveHoldingEvent({ id: "v", holdingId: "ETF", date: "2026-02-01", type: "valuation", amount: 1000 });
      await tick();
      await a.store.saveHoldingEvent(buy("late", "2026-01-20", 5));
      await syncs(a);
      await syncs(b);
      let before = "";
      const first = await a.store.exportDocument();
      await restored([a, b], async () => { await then(a); before = fund(a); }, own ? () => b.store.saveTransaction(expense("own", "2026-02-20", 100)) : undefined);
      const bank = own ? 900 : 1000;
      eq(`${before}|${fund(a)}`, `${was}|15 null`, `${what}: restored, nothing says again what the 15 units are worth`);
      await meet(b, a, `${bank}|0|0|1`, own ? "…and the other device, with an entry of its own, combines" : "…and the other device takes it");
      eq([a, b].map(fund).join(), "15 null,15 null", "…so it is on both");
      // The same again, from a backup that was made after the first restore, and from the first one.
      for (const file of [await a.store.exportDocument(), first]) {
        await tick();
        await then(a);
        await syncs(a);
        await syncs(b);
        await tick();
        await a.store.applyDocument(file, { dirty: true, recordRemoved: true });
        eq(fund(a), "15 null", `…${file === first ? "the first backup restored after that" : "a backup made now, and restored after the same change"}: the same`);
        await syncs(a);
        await syncs(b);
        eq(fund(b), "15 null", "…on the other device too");
      }
      await tick();
      await save(b, "v", { amount: 1500 });
      await syncs(b);
      await syncs(a);
      eq([a, b].map(fund).join(), "15 1500,15 1500", "…and a value typed for the 15 units counts, on both");
    }
  }
  // Now the backup knows of no purchase after the value: 10 units, 1,000. The other one is only on the other
  // device when the restore is made, and comes with the merge. 1,000 says nothing of those units.
  const more = (d: Device): Promise<unknown> => d.store.saveHoldingEvent(buy("more", "2026-01-25", 50));
  for (const [what, then, alone, after, there, want] of [
    ["the value is 5,000, and the other device enters 50 units more", (d) => save(d, "v", { amount: 5000 }), more, undefined, "60 null", "60 null"],
    ["50 units more and a value of 6,000, and the other device corrects the 50 to 60", async (d) => { await more(d); await tick(); await save(d, "v", { amount: 6000 }); }, undefined, (d) => save(d, "more", { units: 60 }), "70 6000", "70 null"],
    ["the value is deleted, and the other device enters 50 units more", (d) => d.store.deleteHoldingEvent("v"), more, undefined, "60 null", "60 null"],
    // The restore changes nothing about this value, so the later one of the other device counts.
    ["the value is 5,000 and then 1,000 again, and the other device types 1,300 after that", async (d) => { await save(d, "v", { amount: 5000 }); await tick(); await save(d, "v", { amount: 1000 }); }, (d) => save(d, "v", { amount: 1300 }), undefined, "10 1300", "10 1300"],
  ] as [string, (d: Device) => Promise<unknown>, ((d: Device) => Promise<unknown>) | undefined, ((d: Device) => Promise<unknown>) | undefined, string, string][]) {
    const [a, b] = await start();
    await a.store.saveHolding({ id: "ETF", name: "World Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
    await a.store.saveHoldingEvent(buy("first", "2026-01-05", 10));
    await a.store.saveHoldingEvent({ id: "v", holdingId: "ETF", date: "2026-02-01", type: "valuation", amount: 1000 });
    await syncs(a);
    await syncs(b);
    await restored([a, b], () => then(a), alone && (() => alone(b)));
    await tick();
    await after?.(b);
    eq([a, b].map(fund).join(), `10 1000,${there}`, `after the backup: ${what}. Restored, the first has 10 units at 1,000 again`);
    await meet(b, a, "1000|0|0|1", "…the other one combines");
    eq([a, b].map(fund).join(), `${want},${want}`, `…and ${want.endsWith("null") ? "nothing says what those units are worth" : "it is worth what was typed last"}, on both`);
  }
}

section("[three devices] a corrected row, its deletion and the same file again: after a few turns all three have the same, and nothing is asked (BUG-174)");
{
  const file = parseCsvTable("Date,Note,Amount\n2026-12-15,Shoes,-69\n");
  const bring = async (d: Device, answers: Partial<ReviewState> = {}): Promise<string> => {
    const { rows } = toCanonicalTxnRows(file, { date: "Date", note: "Note", amount: "Amount" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
    const { accounts, people, categories, transactions } = d.store.getState();
    const plan = planTransactionImport(rows, { defaultAccountId: "BANK", defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank", accounts, people, categories, transactions });
    const { batch } = await d.store.applyTransactionImport(answeredPlan(plan, { ...NO_ANSWERS, count: "yes", ...answers })!, { label: "bank.csv" });
    await tick();
    return batch!.id;
  };
  const shoes = (d: Device): Transaction | undefined => d.store.getState().transactions[0];
  const shown = (ds: Device[]): string => ds.map((d) => shoes(d)?.amount ?? "gone").join(", ");
  /** One device looks at the folder and merges, with the suggested answers, or `deletion` for all that were deleted. Was anything asked? */
  const merges = async (d: Device, deletion?: "keep"): Promise<boolean> => {
    const { kind } = await d.sync.startupCheck();
    let asked = 0;
    if (kind === "review") {
      const remote = (await d.sync.checkRemote())!;
      const preview = await d.sync.previewMerge(remote.doc, remote.fileId);
      asked = preview.plan.conflicts.length + preview.plan.deletions.length;
      await d.sync.commitMerge(preview, {}, Object.fromEntries(preview.plan.deletions.map((x) => [conflictKey(x), deletion ?? x.suggestion])));
    }
    if (d.store.getState().dirty) await d.sync.syncNow();
    return asked > 0;
  };
  const place = (d: Device, id: string): Promise<unknown> => d.store.saveAccount({ id, name: id, type: "bank", currency: "INR", personId: "p1" });
  /** They open the app in turn, 24 times in all. */
  const settles = async (all: readonly [Device, Device, Device], want: string, message: string): Promise<void> => {
    let last = 0; // the last turn with a question
    for (let turn = 1; turn <= 24; turn++) {
      await tick();
      if (await merges(all[(turn - 1) % 3]!)) last = turn;
    }
    ok(last <= 4, `${message}: the last question came at turn ${last} of 24`);
    eq(shown([...all]), want, "…all three have the same");
    eq([...differences(all[0], all[2]), ...differences(all[1], all[2])].join(","), "", "…in every record");
    eq(all.map((d) => d.store.getState().dirty).join(), "false,false,false", "…and nothing is left to send");
  };

  google.folder("L1", "Rows L1", asha);
  const phone = await connected(google, asha, "L1");
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await place(phone, "BANK");
  await bring(phone);
  await phone.store.saveTransaction({ ...shoes(phone)!, amount: 122 });
  await syncs(phone);
  const laptop = await connected(google, asha, "L1");
  const tablet = await connected(google, asha, "L1");
  // All three have the correction. The laptop is offline from here on, and the tablet deletes the row.
  await tick();
  await place(laptop, "LAPTOP");
  await tablet.store.deleteTransaction(shoes(tablet)!.id);
  await syncs(tablet);
  await syncs(phone);
  await bring(phone); // the phone took the deletion, and gets the row back from the same file
  await syncs(phone);
  eq(shown([phone, laptop, tablet]), "69, 122, gone", "three devices, three states of one row");
  await place(tablet, "TABLET");
  await place(phone, "PHONE");
  await settles([laptop, tablet, phone], "122, 122, 122", "with every suggested answer it is settled, with what the person made of the row");

  // The row comes from the file on two devices, and is deleted after both have it: that is the last word, also when
  // the two meet only after it.
  google.folder("L2", "Rows L2", asha);
  const first = await connected(google, asha, "L2");
  await first.store.savePerson({ id: "p1", name: "Asha" });
  await place(first, "BANK");
  await syncs(first);
  const second = await connected(google, asha, "L2");
  await bring(first);
  await first.store.saveTransaction({ ...shoes(first)!, amount: 122 });
  await syncs(first);
  const third = await connected(google, asha, "L2");
  await tick();
  await bring(second);
  await third.store.deleteTransaction(shoes(third)!.id);
  await tick();
  eq(shown([first, second, third]), "122, 69, gone", "the same three states, with the deletion as the last of them");
  await settles([second, third, first], "gone, gone, gone", "with every suggested answer it stays deleted");

  // A typed entry that the laptop's merge kept for the row of its file, and that was deleted once more. Then a person
  // keeps the tablet's copy by hand. That is the last word, whoever comes next, and whether the copy says something else.
  // Also when the laptop had undone the import before it deleted the entry: the deletion names no row of the file then.
  for (const [n, order] of [[0, 1, 2], [0, 2, 1], [1, 0, 2]].entries()) {
    for (const [amount, undone] of [[75, false], [69, false], [75, true], [69, true]] as const) {
      const folder = `L${3 + n}-${amount}-${undone}`;
      google.folder(folder, `Rows ${folder}`, asha);
      const a = await connected(google, asha, folder);
      await a.store.savePerson({ id: "p1", name: "Asha" });
      await place(a, "BANK");
      await a.store.saveTransaction({ id: "typed", type: "expense", accountId: "BANK", personId: "p1", currency: "INR", date: "2026-12-15", amount: 69, note: "Shoes", updatedAt: "" });
      await syncs(a);
      const all = [a, await connected(google, asha, folder), await connected(google, asha, folder)] as const;
      const [, b, c] = all;
      await tick();
      if (amount === 75) await c.store.saveTransaction({ ...shoes(c)!, amount });
      else await place(c, "TABLET");
      await tick();
      await a.store.deleteTransaction("typed");
      await syncs(a);
      await tick();
      const batch = await bring(b, { same: { answer: "same", except: new Set() } });
      await merges(b);
      await merges(a);
      eq(shown([a, b, c]), `69, 69, ${amount}`, "(kept for the row, and loaded by the phone)");
      await tick();
      if (undone) await b.store.undoImportBatch(batch);
      await b.store.deleteTransaction("typed");
      await syncs(b);
      await tick();
      await merges(c, "keep");
      await tick();
      await settles(order.map((i) => all[i]!) as unknown as [Device, Device, Device], [1, 2, 3].map(() => amount).join(", "), `kept by hand on the tablet, ${amount === 75 ? "where it was corrected" : "as it was"}, and ${["the phone", "the laptop"][order[0]!]} comes next${undone ? ", after the import was undone" : ""}`);
    }
  }
}

section("[two devices] an import that made an entry a transfer is undone: a merge doesn't bring the transfer back (BUG-174)");
for (const how of ["the laptop reads the file later", "the transfer was deleted and kept"] as const) {
  const folder = how === "the laptop reads the file later" ? "U1" : "U2";
  google.folder(folder, `Undone ${folder}`, asha);
  const phone = await connected(google, asha, folder);
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  for (const id of ["BANK", "SAVE"]) await phone.store.saveAccount({ id, name: id, type: "bank", currency: "INR", personId: "p1" });
  await syncs(phone);
  const laptop = await connected(google, asha, folder);
  const brings = async (d: Device, account: string, row: string, answers: Partial<ReviewState> = {}): Promise<string> => {
    await tick();
    const { rows } = toCanonicalTxnRows(parseCsvTable(`Date,Note,Amount\n2026-12-01,${row}\n`), { date: "Date", note: "Note", amount: "Amount" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
    const { accounts, people, categories, transactions } = d.store.getState();
    const plan = planTransactionImport(rows, { defaultAccountId: account, defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank", accounts, people, categories, transactions });
    return (await d.store.applyTransactionImport(answeredPlan(plan, { ...NO_ANSWERS, count: "yes", ...answers })!, { label: `${account}.csv` })).batch!.id;
  };
  const shown = (d: Device): string => d.store.getState().transactions.map((t) => `${t.type} ${t.amount} ${accountBalances(d.store.getState().accounts, d.store.getState().transactions, INR).get("SAVE")}`).join();
  await brings(phone, "BANK", "To savings,-1000");
  await syncs(phone);
  // The other account's file has the same money, and the two rows are one transfer. That is sent, and then undone.
  const savings = await brings(phone, "SAVE", "From bank,1000", { pairs: { answer: "transfer", except: new Set() } });
  await syncs(phone);
  eq(shown(phone), "transfer 1000 1000", `${how}: (one transfer)`);
  await tick();
  const undoes = async (): Promise<void> => {
    await phone.store.undoImportBatch(savings);
    eq(shown(phone), "expense 1000 0", "(undone on the phone)");
  };
  if (how === "the laptop reads the file later") {
    // It has heard of neither.
    await undoes();
    await brings(laptop, "BANK", "To savings,-1000");
    await syncs(laptop);
    eq(shown(laptop), "transfer 1000 1000", "the laptop gets the transfer, which counts for more than its row of the file");
  } else {
    // The laptop has the transfer, and sends something else. The phone deletes the transfer, and keeps it in the merge.
    await syncs(laptop);
    await laptop.store.savePerson({ id: "p2", name: "Ravi" });
    await syncs(laptop);
    const { id } = phone.store.getState().transactions[0]!;
    await phone.store.deleteTransaction(id);
    await syncs(phone, { [`transactions:${id}`]: "keep" });
    eq(shown(phone), "transfer 1000 1000", "(kept)");
    await tick();
    await undoes();
    await syncs(phone);
  }
  for (const d of [phone, laptop, phone, laptop]) await syncs(d);
  eq([phone, laptop].map(shown).join(" | "), "expense 1000 0 | expense 1000 0", "the undo holds on both");
}

done();
