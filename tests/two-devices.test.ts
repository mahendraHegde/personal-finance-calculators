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

import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { correctionEntry } from "../src/features/portfolio/domain/balance-correction";
import { closingSale } from "../src/features/portfolio/domain/holdings";
import { nextInterestHistory, storedSchedule } from "../src/features/portfolio/domain/interest-terms";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import type { Account, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { PortfolioState } from "../src/features/portfolio/state/store";
import type { FxTable } from "../src/lib/money/currency";
import type { GoogleAccount } from "../src/lib/google/drive-identity";
import type { ConflictChoice, MergeConflict } from "../src/lib/sync/merge";
import { API_KEY, device, pretendGoogle, type Device, type FakeGoogle } from "./_fake-google";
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
async function review(d: Device): Promise<Synced> {
  const remote = await d.sync.checkRemote();
  if (!remote) throw new Error("nothing to review");
  const s = remote.diff.summary;
  const wouldLoseLocal = s.removed > 0 || (remote.hasLocalChanges && s.modified > 0);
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
  await d.sync.commitMerge(preview, choices, {});
  return { pulled: "merged", conflicts: preview.plan.conflicts };
}

/** The device syncs: looks at the folder, reviews what needs it, then publishes its own work. */
async function syncs(d: Device): Promise<Synced> {
  const look = await d.sync.startupCheck();
  let out: Synced = { pulled: look.kind === "applied" ? "applied" : "up-to-date", conflicts: [] };
  if (look.kind === "review") out = await review(d);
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
  const moved = cashMovements(s.holdings, s.holdingEvents, s.accounts);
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
  const fix = correctionEntry(account(tablet), -250, "2026-11-30", "", "c1");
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
  const moved = cashMovements(s.holdings, s.holdingEvents, s.accounts);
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

done();
