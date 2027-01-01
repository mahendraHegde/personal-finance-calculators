// The browser takes the app's data away while the app is open (BUG-140): the person clears the
// site's data, or the phone runs out of room. What is on the screen is then the last copy, so the
// app has to say so and make a backup of it, and must not be told to reload.
// Or it does so while the app is closed (BUG-150), and the app starts empty and has to say that too.
// Run with: tsx tests/cleared-data.test.ts

import { openIndexedDB } from "../src/lib/storage/indexeddb-adapter";
import { DB_NAME, SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { SyncController } from "../src/features/portfolio/state/sync-controller";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { clearVaultKey } from "../src/lib/crypto/keystore";
import { encryptJson, deriveKey, newSalt } from "../src/lib/crypto/vault";
import type { AppSettings, SnapshotDoc } from "../src/features/portfolio/model/types";
import { dataLost } from "../src/features/portfolio/state/failed-writes";
import { databaseIsNew, followData, lostHere, startNew } from "../src/features/portfolio/state/had-data";
import { failedText } from "../src/features/portfolio/ui/use-saving";
import { API_KEY, device, keyStore, memoryStorage, openAgain, pretendGoogle, type Device } from "./_fake-google";
import { pretendIndexedDb, type PretendIndexedDb } from "./_fake-indexeddb";
import { done, eq, ok, section } from "./_harness";

const PASSWORD = "right password";
const REMOVED =
  "Your browser removed the app's data. This page still has what was saved before. Copy what you typed, then download a backup before you reload or close it.";
// Said on a device that is only slow too, so it doesn't say that anything is lost.
const UNREADABLE = REMOVED.replace("Your browser removed the app's data", "The app can't reach its data on this device right now");
const RELOAD = "This page lost its connection to the app's data, usually because the app was updated in another tab. Copy anything you typed, then reload the page.";

const said = (p: Promise<unknown>): Promise<string> => p.then(() => "(it worked)", (e: unknown) => failedText(e, "No").replace(/^No: /, ""));

/** Time for the app to look at what became of its data. */
const noticed = (): Promise<unknown> => new Promise((r) => setTimeout(r, 700));

/** The browser of one device: its databases, where the app looks for them. */
function browser(): PretendIndexedDb {
  dataLost(undefined); // one page, one browser: the page before is closed
  const data = pretendIndexedDb();
  const keys = keyStore() as unknown as IDBFactory;
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: (name: string, version?: number) => (name === DB_NAME ? data : keys).open(name, version),
  };
  return data;
}

const tab = async (): Promise<{ store: PortfolioStore; sync: SyncController }> => {
  const store = await createPortfolioStore(await openIndexedDB(DB_NAME, SCHEMA));
  return { store, sync: new SyncController(store) };
};

/** Some of everything a backup holds. */
async function fill(store: PortfolioStore): Promise<void> {
  await store.savePerson({ id: "p1", name: "Asha" });
  await store.saveAccount({ id: "a1", name: "City Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 8000 });
  await store.saveAccount({ id: "a2", name: "Yen", type: "cash", currency: "JPY", personId: "p1", archived: true });
  await store.saveCategory({ id: "c1", name: "Food", kind: "expense" });
  await store.saveTransaction({ id: "t2", date: "2019-06-02", type: "expense", accountId: "a1", personId: "p1", amount: 20.5, currency: "INR", categoryId: "c1", note: "Tea ☕", updatedAt: "" });
  await store.saveTransaction({ id: "t1", date: "2026-06-01", type: "expense", accountId: "a2", personId: "p1", amount: 700, currency: "JPY", updatedAt: "" });
  await store.saveHolding({ id: "h1", name: "Index fund", personId: "p1", assetClass: "equity", currency: "USD", incomeMode: "accumulating" });
  await store.saveHoldingEvent({ id: "e1", holdingId: "h1", date: "2026-01-05", type: "buy", units: 0.123456789, price: 50, amount: 6.17 });
}

/** A document with its records in the order of their ids, as a database gives them. */
const sorted = (doc: SnapshotDoc): string =>
  JSON.stringify({ ...doc, data: Object.fromEntries(Object.entries(doc.data).sort().map(([k, rows]) => [k, [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))])) });

/** What a new device gets out of a backup file. */
const opened = async (file: Uint8Array, password?: string): Promise<SnapshotDoc> =>
  (await new SyncController(await createPortfolioStore(createMemoryStorage(SCHEMA))).previewBackup(file, password)).doc;

section("[140] the data is cleared while the app is open: the backup is made from what the page holds");
{
  const data = browser();
  const { store, sync } = await tab();
  await fill(store);
  await store.deleteTransaction("t1");
  const before = await store.exportDocument();
  data.end("cleared");
  await noticed();
  eq(store.getState().lost, "removed", "the app knows");
  eq(data.exists(), false, "and made no empty database to find it out");
  eq(await said(store.saveTransaction({ ...store.getState().transactions[0]!, amount: 1 })), REMOVED, "a save says what happened, and not to reload");
  eq(store.getState().transactions[0]?.amount, 20.5, "nothing on the screen changes");
  eq(await store.reloadIfChangedElsewhere().catch(() => "not read"), "not read", "coming back to the tab empties nothing");
  eq(store.getState().accounts.length, 2, "both accounts are still there");
  const doc = await opened(await sync.exportBackup());
  eq(sorted(doc), sorted(before), "the backup holds everything the one before it would have");
  eq(Object.keys(doc.data).sort().join(), "accounts,categories,holdingEvents,holdings,people,transactions", "every kind of record is in it");
  const fresh = await tab();
  await fresh.store.applyDocument(doc, { dirty: true });
  eq(sorted({ ...(await fresh.store.exportDocument()), version: 0 }), sorted({ ...before, version: 0 }), "restored after a reload, all is back");
}

section("[140] rows of a file that were deleted by hand stay known as deleted");
{
  const data = browser();
  const { store, sync } = await tab();
  await fill(store);
  await store.saveTransaction({ id: "imptxn:a1:x#0", date: "2026-06-03", type: "expense", accountId: "a1", personId: "p1", amount: 9, currency: "INR", updatedAt: "" });
  await store.deleteTransaction("imptxn:a1:x#0");
  const before = await store.exportDocument();
  ok(JSON.stringify(before).includes("imptxn:a1:x#0"), "a backup says so (the premise)");
  data.end("cleared");
  await noticed();
  eq(sorted(await opened(await sync.exportBackup())), sorted(before), "this one too");
}

section("[140] a browser that doesn't tell the app, one that can't read its data, and a new start in another tab");
{
  const data = browser();
  const { store, sync } = await tab();
  await fill(store);
  data.end("cleared", true);
  eq((await opened(await sync.exportBackup())).data.transactions?.length, 2, "the first tap on Download backup finds out, and makes it");
  eq(store.getState().lost, "removed", "and the app knows from then on");

  const other = browser();
  const one = await tab();
  await fill(one.store);
  other.end("cleared", true);
  eq(await said(one.store.savePerson({ id: "p2", name: "Ravi" })), REMOVED, "so does the first save that fails");

  const bad = browser();
  const two = await tab();
  await fill(two.store);
  bad.broken = true;
  bad.end("kept");
  await noticed();
  eq(await said(two.store.savePerson({ id: "p2", name: "Ravi" })), UNREADABLE, "data that can't be read any more is as good as gone");
  eq((await opened(await two.sync.exportBackup())).data.accounts?.length, 2, "and the backup is made the same way");

  const mute = browser();
  const three = await tab();
  await fill(three.store);
  mute.end("kept", true);
  mute.silent = true;
  const { setTimeout: clock } = globalThis;
  globalThis.setTimeout = ((f: () => void, ms = 0) => clock(f, ms / 20)) as typeof setTimeout; // the app waits ten seconds
  eq(await said(three.store.savePerson({ id: "p2", name: "Ravi" })), UNREADABLE, "a browser that never answers doesn't keep a form waiting for ever");
  globalThis.setTimeout = clock;

  const again = browser();
  const old = await tab();
  await fill(old.store);
  again.end("cleared", true);
  const started = await tab(); // another tab, reloaded: the app starts there as if new
  await started.store.savePerson({ id: "p9", name: "Somebody" });
  eq(await said(old.store.savePerson({ id: "p2", name: "Ravi" })), REMOVED, "a new database of another tab isn't taken for the old one");
  eq((await opened(await old.sync.exportBackup())).data.people?.map((p) => p.id).join(), "p1", "and its people don't get into this tab's backup");
  eq(started.store.getState().lost, undefined, "nothing is lost in that other tab");
}

section("[140] a connection that ended with the data still there: reloading is right");
{
  const data = browser();
  const { store, sync } = await tab();
  await fill(store);
  data.end("kept"); // the app was updated in another tab, or the browser's own part for data stopped
  await noticed();
  eq(store.getState().lost, undefined, "nothing is lost");
  eq(await said(store.savePerson({ id: "p2", name: "Ravi" })), RELOAD, "a save says to reload");
  eq(await said(sync.exportBackup()), RELOAD, "a backup too: what is stored can be newer than this page");
  data.end("cleared");
  eq(await said(store.savePerson({ id: "p2", name: "Ravi" })), REMOVED, "until the data is cleared as well");
}

section("[140] with a password: sealed as always, and nobody is told to unlock what can't be unlocked");
{
  const google = pretendGoogle();
  const phone = async (): Promise<{ data: PretendIndexedDb; d: Device }> => {
    const data = browser();
    const d = await device(google, { database: await openIndexedDB(DB_NAME, SCHEMA), fetch: google.fetch });
    await fill(d.store);
    await d.sync.setupVault(PASSWORD);
    return { data, d };
  };
  const unlocked = await phone();
  unlocked.data.end("cleared");
  await noticed();
  const file = await unlocked.d.sync.exportBackup();
  ok(!new TextDecoder().decode(file).includes("City Bank"), "nothing of it can be read without the password");
  eq((await opened(file, PASSWORD)).data.transactions?.length, 2, "and the password opens it");

  const { data, d } = await phone();
  await d.sync.lock();
  eq(d.sync.getStatus().phase, "locked", "a locked device");
  data.end("cleared");
  await noticed();
  eq(await said(d.sync.exportBackup()), "Enter your password, and the backup is sealed with it. If you changed it lately and it is refused, try the one from before.", "asks for the password");
  ok((await said(d.sync.exportBackup("wrong"))).startsWith("Incorrect password"), "a wrong one makes no file");
  eq((await opened(await d.sync.exportBackup(PASSWORD), PASSWORD)).data.transactions?.length, 2, "the right one does, and opens it");

  // The settings row of this tab can name another key than the one it holds: another tab changed it.
  const two = await phone();
  const keyring = two.d.store.getState().settings.vaultKeyring!;
  two.d.sync["dekId" as never] = "another" as never;
  two.data.end("cleared");
  await noticed();
  eq(two.d.sync["keyKnown" as never], true, "a key it took for the right one (the premise)");
  ok((await said(two.d.sync.exportBackup())).includes("Enter your password"), "a key that isn't the one on record seals nothing by itself");
  eq((await opened(await two.d.sync.exportBackup(PASSWORD), PASSWORD)).data.people?.length, 1, `with the password it is made with that one (${keyring.dekId.length > 0})`);

  // A device that never unlocked since the password got a file of its own.
  const legacy = await phone();
  const kdf = newSalt();
  const vaultCheck = await encryptJson(await deriveKey(PASSWORD, kdf), "pf-vault-check-v1");
  await legacy.d.store.saveSettings({ vaultKeyring: undefined, vaultKdf: kdf, vaultCheck } as Partial<AppSettings>);
  await legacy.d.sync.lock();
  legacy.data.end("cleared");
  await noticed();
  ok((await said(legacy.d.sync.exportBackup("wrong"))).startsWith("Incorrect password"), "an old kind of password is checked too");
  eq((await opened(await legacy.d.sync.exportBackup(PASSWORD), PASSWORD)).data.transactions?.length, 2, "and opens the backup made with it");
}

section("[30] the password was changed in another tab, and then the data is cleared: the tab that is behind still gets its file out");
{
  const SECOND = "second password";
  const ASKS = "Enter your password, and the backup is sealed with it. If you changed it lately, the one from before works too.";
  const ASKS_LOCKED = "Enter your password, and the backup is sealed with it. If you changed it lately and it is refused, try the one from before.";
  /** Which of the passwords opens the file that a tab makes, or what it says instead. */
  const backup = async (d: Device, typed?: string): Promise<string> => {
    const file = await d.sync.exportBackup(typed).catch((e: unknown) => failedText(e, "No").replace(/^No: /, ""));
    if (typeof file === "string") return file;
    const by: string[] = [];
    for (const p of [undefined, PASSWORD, SECOND]) if (await opened(file, p).then((doc) => doc.data.transactions?.length === 2, () => false)) by.push(p ?? "none");
    return by.join() || "nothing opens it";
  };
  const twoTabs = async (): Promise<{ data: PretendIndexedDb; one: Device; two: Device }> => {
    const google = pretendGoogle();
    const data = browser(); // after it: the two tabs share this browser's key as well
    const open = async () => device(google, { database: await openIndexedDB(DB_NAME, SCHEMA), fetch: google.fetch });
    const one = await open();
    await fill(one.store);
    await one.sync.setupVault(PASSWORD);
    const two = await open();
    await two.sync.restoreFromKeystore();
    await one.sync.changePassword(SECOND);
    return { data, one, two };
  };
  const clear = async (data: PretendIndexedDb): Promise<void> => {
    await clearVaultKey(); // the browser's key goes with the data
    data.end("cleared");
    await noticed();
  };
  /** The tab's settings take in the new password file by a write of something else. */
  const otherWrite = (d: Device): Promise<void> => d.store.saveSettings({ displayCurrency: "INR" });

  const behind = await twoTabs();
  await behind.one.sync.lock();
  eq(await backup(behind.two, SECOND), SECOND, "changed and locked in the other tab: (a backup is made with the new password)");
  await clear(behind.data);
  eq(await backup(behind.two), SECOND, "then the data is cleared: a file at once, for the new password");
  eq(await backup(behind.two, SECOND), SECOND, "…and the new password isn't refused");

  const heard = await twoTabs();
  await otherWrite(heard.two);
  await clear(heard.data);
  eq(await backup(heard.two), ASKS, "the new password file came with another write, and nothing shows any more whose key it is: asked for");
  eq(await backup(heard.two, "wrong"), "Incorrect password. That isn't the one this device's backups and sync are protected with.", "…a wrong one makes no file");
  eq(await backup(heard.two, SECOND), SECOND, "…the new one does");
  eq(await backup(heard.two), SECOND, "…and isn't asked for again");
  const old = await twoTabs();
  await otherWrite(old.two);
  await clear(old.data);
  eq(await backup(old.two, PASSWORD), PASSWORD, "…and so does the one before, which this tab's key is known to be under");

  for (const typed of [PASSWORD, SECOND]) {
    const locked = await twoTabs();
    if (typed === SECOND) await otherWrite(locked.two); // so it heard of the new one
    await locked.two.sync.lock();
    await clear(locked.data);
    const other = typed === SECOND ? PASSWORD : SECOND;
    eq(await backup(locked.two), ASKS_LOCKED, "a locked tab: the password is asked for");
    ok((await backup(locked.two, other)).startsWith("Incorrect password"), "…it knows one password file, so one of the two is refused");
    eq(await backup(locked.two, typed), typed, "…and the other one, which the question names, makes the file");
  }

  const unheard = await twoTabs();
  await clear(unheard.data);
  eq(await backup(unheard.two), PASSWORD, "a tab that never heard of the new password: a file for the one it knows");
  eq(await backup(unheard.one), SECOND, "…and the tab that changed it: for the new one");

  const off = await twoTabs();
  await off.two.store.saveSettings({ vaultKeyring: undefined });
  await clear(off.data);
  eq(await backup(off.two), PASSWORD, "the password file is gone from the settings, and the tab holds the key: still no open file");
}

section("[140] nothing is sent to Drive from a page that lost its data");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  const data = browser();
  const d = await device(google, { database: await openIndexedDB(DB_NAME, SCHEMA), fetch: google.fetch });
  await fill(d.store);
  d.window.signsIn(a);
  d.picker.picks("F1");
  await d.sync.connectFolder(API_KEY);
  await d.sync.setupVault(PASSWORD);
  await d.sync.syncNow();
  const sent = (): number => google.requests.filter((r) => /: (POST|PATCH|PUT|DELETE) /.test(r)).length;
  const before = sent();
  ok(before > 0, "a synced device (the premise)");
  await d.store.savePerson({ id: "p2", name: "Ravi" });
  data.end("cleared");
  await noticed();
  await d.sync.syncNow().catch(() => undefined);
  await d.sync.startupCheck().catch(() => undefined);
  eq(sent(), before, "nothing is written to the folder");
  eq(d.store.getState().people.length, 2, "and the page keeps what it has");
  eq((await opened(await d.sync.exportBackup(), PASSWORD)).data.people?.length, 2, "for the backup, with what wasn't sent yet");
}

// What the browser keeps beside the databases, and what it does with a write.
const NOTE = "pf-had-data-v1";
let notes = memoryStorage();
let room = true;
let writes = 0;
const allow = (yes: boolean): void => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      if (!yes) throw new DOMException("The operation is insecure.", "SecurityError");
      return {
        ...notes,
        setItem: (key: string, value: string) => {
          writes++;
          if (!room && value.length > (notes.getItem(key) ?? "").length) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
          notes.setItem(key, value);
        },
      };
    },
  });
};
/** Another device: nothing kept, storage on, room for everything. */
const otherDevice = (): PretendIndexedDb => {
  notes = memoryStorage();
  room = true;
  allow(true);
  return browser();
};
/** The app starts, as `PortfolioProvider` starts it. */
const starts = async (): Promise<PortfolioStore & { closed: () => void }> => {
  const store = await createPortfolioStore(await openIndexedDB(DB_NAME, SCHEMA), databaseIsNew);
  return Object.assign(store, { closed: followData(store) });
};
/** What it says then. */
const says = async (store: PortfolioStore | Promise<PortfolioStore> = starts()): Promise<string | undefined> => lostHere((await store).getState());
const empty = async (store: PortfolioStore): Promise<void> => {
  const { data } = await store.exportDocument();
  await store.applyDocument({ ...(await store.exportDocument()), data: Object.fromEntries(Object.keys(data).map((k) => [k, []])) } as SnapshotDoc, { dirty: true });
};

section("[150] the note: only that there is data, and whether Drive is connected");
{
  otherDevice();
  const store = await starts();
  eq(notes.getItem(NOTE), null, "a first visit writes none");
  await store.savePerson({ id: "p1", name: "Asha" });
  eq(notes.getItem(NOTE), '{"drive":0,"lost":0}', "the first thing that is saved does");
  writes = 0;
  await fill(store);
  await store.saveSettings({ displayCurrency: "JPY" } as Partial<AppSettings>);
  eq(writes, 0, "what follows doesn't write it again");
  await store.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  eq(notes.getItem(NOTE), '{"drive":1,"lost":0}', "a folder is noted, without its name");
  eq(notes.entries().length, 1, "and there is nothing else");
}

section("[150] the app starts empty: only a lost database is called lost");
{
  otherDevice();
  eq(await says(), undefined, "a first visit");
  eq(await says(), undefined, "a second one, with nothing saved");

  otherDevice();
  await fill(await starts());
  eq(await says(), undefined, "an app with its data");
  notes.setItem(NOTE, "{");
  eq(await says(), undefined, "a note that can't be read");
  eq(notes.getItem(NOTE), '{"drive":0,"lost":0}', "is written anew");
  browser();
  eq(await says(), "here-only", "the database is gone");
  eq(await says(), "here-only", "and still is at the next start, on the database made meanwhile");

  otherDevice();
  const emptied = await starts();
  await fill(emptied);
  await empty(emptied);
  eq(notes.getItem(NOTE), null, "everything was deleted in the app: the note goes too");
  eq(await says(), undefined, "so that isn't taken for a loss");
  browser();
  eq(await says(), undefined, "nor is a database that goes after that: there was nothing in it");

  otherDevice();
  const died = await starts();
  await fill(died);
  died.closed(); // the app is closed right after the deletion, before the note is gone
  await empty(died);
  eq(await says(), undefined, "a deletion the note missed");
  eq(notes.getItem(NOTE), null, "is put right at the next start");

  otherDevice();
  (await tab()).store.savePerson({ id: "p1", name: "Asha" }).catch(() => undefined); // v1.1.0 and v1.2.0 write no note
  await noticed();
  eq(notes.getItem(NOTE), null, "a release without the note (the premise)");
  const updated = await starts();
  eq(await says(updated), undefined, "the update from it");
  eq(updated.getState().people.length, 1, "with its data");
  eq(notes.getItem(NOTE), '{"drive":0,"lost":0}', "gets the note at once");

  otherDevice();
  await (await tab()).store.saveSettings({ author: "Asha" });
  eq(await says(), undefined, "an update of an app nobody put anything in");
}

section("[150] two tabs that start at once on a new database");
{
  otherDevice();
  await fill(await starts());
  browser();
  eq((await Promise.all([says(), says()])).join(), "here-only,here-only", "both say it");
  otherDevice();
  eq((await Promise.all([says(), says()])).join(), ",", "and a first visit stays one");
  const database = createMemoryStorage(SCHEMA);
  let rows = -1;
  const settings = database.collection("settings");
  const put = settings.put.bind(settings);
  let written = 0;
  settings.put = (row) => (written++, put(row));
  database.collection = ((collection) => (name: string) => (name === "settings" ? settings : collection(name)))(database.collection.bind(database)) as typeof database.collection;
  await createPortfolioStore(database, () => void (rows = written));
  eq(rows, 0, "a tab that finds the new database made finds it noted as well");
}

section("[150] a page from before the loss, and a new start in another tab");
{
  const data = otherDevice();
  const old = await starts();
  await fill(old);
  data.end("cleared");
  await noticed();
  eq(await says(), "here-only", "the new tab says that the data is lost");
  eq(await says(old), undefined, "the old page still has it, and says so itself (BUG-140)");
  startNew();
  await old.savePerson({ id: "p2", name: "Ravi" }).catch(() => undefined);
  eq(old.getState().people.length, 1, "the old page can't save (the premise)");
  eq(notes.getItem(NOTE), null, "and doesn't bring the note back");
}

section("[150] a page that still shows what another tab deleted");
{
  otherDevice();
  const behind = await starts();
  await fill(behind);
  await empty(await starts());
  await behind.saveSettings({ author: "Asha" });
  eq(behind.getState().people.length, 1, "it hasn't read that yet (the premise)");
  eq(notes.getItem(NOTE), null, "doesn't bring the note back");
}

section("[150] a database that can't be opened");
{
  const data = otherDevice();
  await fill(await starts());
  data.broken = true;
  eq(await starts().then(() => "started", () => "an error"), "an error", "the app says why it doesn't start");
  eq(notes.getItem(NOTE), '{"drive":0,"lost":0}', "nothing is taken for lost");
  data.broken = false;
  eq(await says(), undefined, "nor at the next start, with the data there");
}

section("[150] it is over once the data is back, or the person starts new");
{
  otherDevice();
  const before = await starts();
  await fill(before);
  const doc = await before.exportDocument();
  browser();
  const back = await starts();
  await back.saveSettings({ displayCurrency: "JPY" } as Partial<AppSettings>);
  await back.pointSyncAt({ folder: { id: "F1", name: "Family" } });
  eq(await says(back), "here-only", "settings, and a folder that is only connected, bring nothing back");
  await back.applyDocument(doc, { dirty: true });
  eq(notes.getItem(NOTE), '{"drive":1,"lost":0}', "the data does, and the note is right again");

  browser();
  eq(await says(), "in-drive", "lost once more, now with a folder");
  startNew();
  const anew = await starts();
  eq(await says(anew), undefined, "started new, for good");
  await anew.savePerson({ id: "p1", name: "Asha" });
  eq(notes.getItem(NOTE), '{"drive":0,"lost":0}', "and the first thing that is saved is noted");
}

section("[150] storage that is full or off: no message that isn't true, and the app starts");
{
  otherDevice();
  room = false;
  await fill(await starts());
  eq(notes.getItem(NOTE), null, "no room for the note");
  browser();
  eq(await says(), undefined, "no note, no message, as before there was one");

  otherDevice();
  await fill(await starts());
  room = false;
  browser();
  eq(await says(), "here-only", "full since then: a loss is still seen");
  eq(await says(), "here-only", "and stays seen");

  otherDevice();
  allow(false);
  const store = await starts();
  await fill(store);
  browser();
  eq(await says(), undefined, "a browser that refuses");
  startNew();
}

section("[150] a tab that lost its data never writes over what is in Drive, whatever the person taps");
{
  // The browser opens the tabs of before a crash again, each with its sessionStorage: this one still
  // names the file that it wrote to, and that file is the newest in the folder.
  const session = memoryStorage();
  Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true });
  for (const joinsEmpty of [true, false]) {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F2", "Another", a);
    const connect = async (d: Device, folder = "F1"): Promise<void> => {
      d.window.signsIn(a);
      d.picker.picks(folder);
      await d.sync.connectFolder(API_KEY);
    };
    const now = (): string => JSON.stringify(google.files("F1").map((f) => [f.id, f.appProperties, Buffer.from(f.body).toString("base64")]));
    const onIt = async (): Promise<Device> => device(google, { database: await openIndexedDB(DB_NAME, SCHEMA), fetch: google.fetch });
    const tries = async (d: Device): Promise<void> => {
      await d.sync.startupCheck().catch(() => undefined); // as the app does first
      await d.sync.syncNow().catch(() => undefined);
      await d.sync.startupCheck().catch(() => undefined);
      await d.sync.syncNow().catch(() => undefined);
    };

    if (joinsEmpty) {
      browser();
      const first = await onIt();
      await fill(first.store);
      await connect(first);
      await first.sync.setupVault(PASSWORD);
      await first.sync.syncNow();
      session.removeItem("pf-sync-session-v2");
    }
    browser();
    const phone = await onIt();
    if (!joinsEmpty) await fill(phone.store);
    await connect(phone);
    await phone.sync.setupVault(PASSWORD);
    await phone.sync.startupCheck();
    await phone.store.savePerson({ id: "p2", name: "Ravi" });
    await phone.sync.syncNow();
    const kept = session.getItem("pf-sync-session-v2")!;
    ok((JSON.parse(kept) as { fileId: string | null }).fileId !== null, "the tab knows its file (the premise)");
    const good = now();

    /** The app opened again in that tab, without its database. */
    const lost = (): Promise<Device> => {
      browser();
      session.setItem("pf-sync-session-v2", kept);
      return onIt();
    };

    const right = await lost();
    await connect(right);
    await tries(right);
    eq(now(), good, "connected, and no password yet: nothing is sent");
    await right.sync.setupVault(PASSWORD);
    await tries(right);
    eq(right.store.getState().people.map((p) => p.id).sort().join(), "p1,p2", "with the password, all of it is loaded, the newest file too");
    eq(now(), good, "and the folder is as it was");

    const wrong = await lost();
    await wrong.sync.setupVault("a new password");
    await connect(wrong);
    await tries(wrong);
    eq(now(), good, "a new password first: nothing is sent, nor is the folder's password replaced");
    await wrong.sync.setupVault(PASSWORD);
    await tries(wrong);
    eq(wrong.store.getState().people.length, 2, "and the folder's own password still brings the data");

    const astray = await lost();
    await connect(astray, "F2");
    await astray.sync.setupVault("a new password");
    await tries(astray);
    await connect(astray);
    await tries(astray);
    eq(now(), good, "another folder first: nothing is sent to the right one");

    const anew = await lost();
    await anew.store.savePerson({ id: "p9", name: "Somebody" });
    await connect(anew);
    await anew.sync.setupVault(PASSWORD);
    await tries(anew);
    eq(now(), good, "started new, with an entry, and connected after that: nothing is sent over it");
    eq((await anew.sync.startupCheck()).kind, "review", "the app asks what to do with both");
    const again = await openAgain(google, anew);
    await tries(again);
    eq(now(), good, "nor after a reload");
  }
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
}

done();
