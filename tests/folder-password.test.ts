// The password of a shared folder, and the messages about it, through the real sync controller
// against the pretend Google (_fake-google.ts): who may make a folder's key (BUG-40), what a reset
// of a forgotten password leaves behind (BUG-37), and what a person is told (BUG-58 to BUG-61).
// Also BUG-32, a merge that asks about an empty note. Every device here is a browser of its own:
// the key it keeps and its tab's memory are not the other device's.

import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { Transaction } from "../src/features/portfolio/model/types";
import { NO_ANSWERS, reviewedPlan } from "../src/features/portfolio/domain/import/review";
import { planTransactionImport, toCanonicalTxnRows } from "../src/features/portfolio/domain/import/transactions";
import { asksForPassword, humanError } from "../src/features/portfolio/ui/sync-readings";
import { reviewRestore } from "../src/features/portfolio/ui/restore-review";
import { createDekCodec, createEncryptedCodec } from "../src/lib/crypto/codec";
import { deriveKey, encryptJson, generateDek, newSalt, unwrapDek, wrapDek } from "../src/lib/crypto/vault";
import { encodeKeyring, parseKeyring } from "../src/lib/crypto/keyring";
import type { GoogleAccount } from "../src/lib/google/drive-identity";
import { diffDatasets, type Keyed } from "../src/lib/sync/diff";
import { SyncEngine, type SyncEngineOptions } from "../src/lib/sync/engine";
import { planMerge } from "../src/lib/sync/merge";
import type { StorageAdapter } from "../src/lib/storage/types";
import { parseCsvTable } from "../src/lib/util/csv";
import { API_KEY, device, keyStore, memoryStorage, openAgain, pretendGoogle, settle, type Device, type FakeGoogle, type FileKind } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

const PASSWORD = "the family password";

/** One tab of a device: the app in it, the browser's key store, and the tab's own memory. */
interface Tab {
  app: Device;
  keys: ReturnType<typeof keyStore>;
  memory: ReturnType<typeof memoryStorage>;
}

/** How long to let work finish that the app started without waiting for it. */
let turns = 5;
/** Do something in one tab, to the end. */
async function inTab<T>(t: Pick<Tab, "keys" | "memory">, act: () => Promise<T>): Promise<T> {
  (globalThis as { indexedDB?: unknown }).indexedDB = t.keys;
  Object.defineProperty(globalThis, "sessionStorage", { value: t.memory, configurable: true });
  try {
    return await act();
  } finally {
    await settle(turns);
  }
}

/** What went wrong, in the words the screen shows; "" when nothing did. */
const said = (t: Tab, act: (d: Device) => Promise<unknown>): Promise<string> =>
  inTab(t, () => act(t.app).then(() => "", (e: unknown) => humanError(e)));

async function joining(google: FakeGoogle, account: GoogleAccount, folder: string): Promise<Tab> {
  const own = { keys: keyStore(), memory: memoryStorage() };
  const app = await inTab(own, () => device(google));
  const t = { ...own, app };
  await pick(t, account, folder);
  return t;
}

async function pick(t: Tab, account: GoogleAccount, folder: string): Promise<void> {
  t.app.window.signsIn(account);
  t.app.picker.picks(folder);
  await inTab(t, () => t.app.sync.connectFolder(API_KEY));
}

/** The app loaded once more in the same tab. */
const reloaded = async (google: FakeGoogle, t: Tab): Promise<Tab> => ({ ...t, app: await inTab(t, () => openAgain(google, t.app)) });
/** The app in a new tab of the same browser: closed and opened again, when the first is not used on. */
async function opened(google: FakeGoogle, t: Tab): Promise<Tab> {
  const fresh = { ...t, memory: memoryStorage() };
  return { ...fresh, app: await inTab(fresh, () => openAgain(google, t.app)) };
}

async function add(t: Tab, ...ids: string[]): Promise<void> {
  const { store } = t.app;
  await inTab(t, async () => {
    if (store.getState().people.length === 0) {
      await store.savePerson({ id: "p1", name: "Ravi" });
      await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
    }
    for (const id of ids) await store.saveTransaction(row(id));
  });
}
const row = (id: string, note?: string): Transaction => ({
  id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1",
  amount: 100, currency: "INR", updatedAt: "2026-01-01T00:00:00.000Z", ...(note === undefined ? {} : { note }),
});

const rows = (t: Tab): string => t.app.store.getState().transactions.map((x) => x.id).sort().join(",");
const status = (t: Tab) => t.app.sync.getStatus();
const sync = (t: Tab): Promise<string> => said(t, (d) => d.sync.syncNow());

/** A device set up in a folder with a password, which then loads what is there and saves `ids`. */
async function connected(google: FakeGoogle, account: GoogleAccount, folder: string, password: string, ...ids: string[]): Promise<Tab> {
  const t = await joining(google, account, folder);
  await inTab(t, () => t.app.sync.setupVault(password));
  await inTab(t, () => t.app.sync.startupCheck());
  if (ids.length > 0) {
    await add(t, ...ids);
    await inTab(t, () => t.app.sync.syncNow());
  }
  return t;
}

/** What a new device gets from a folder with this password. */
const holds = async (google: FakeGoogle, account: GoogleAccount, folder: string, password: string): Promise<string> =>
  rows(await connected(google, account, folder, password));

/** Pull latest, then Merge with the choices it starts on, then sync. */
async function mergeLatest(t: Tab): Promise<string> {
  return said(t, async ({ sync }) => {
    const remote = await sync.checkRemote();
    await sync.commitMerge(await sync.previewMerge(remote!.doc, remote!.fileId), {});
    await sync.syncNow();
  });
}

/** Every file in a folder with what is in it: what "nothing was written" is checked against. */
const contents = (google: FakeGoogle, folder: string, kind?: FileKind): string =>
  google.files(folder, kind).map((f) => `${f.id}:${f.appProperties.version}:${f.body.join()}`).sort().join(" ");
const cutOff = (file: { body: Uint8Array }): void => void (file.body = file.body.slice(0, 100));

/** A phone and a tablet that share a folder: p1 was saved on the phone, then t1 on the tablet. */
async function family(): Promise<{ google: FakeGoogle; a: GoogleAccount; phone: Tab; tablet: Tab }> {
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  google.folder("F2", "Empty", a);
  const phone = await connected(google, a, "F1", PASSWORD, "p1");
  const tablet = await connected(google, a, "F1", PASSWORD, "t1");
  await inTab(phone, () => phone.app.sync.startupCheck());
  return { google, a, phone, tablet };
}

const UPGRADE_STOPPED =
  "One of the shared folder's files is damaged or can't be read, so the encryption upgrade was not started here. " +
  "On the device that saved it, open the app and enter the password, then enter it here again. " +
  "If that device is gone, just enter it here again. If this comes back, choose an empty folder with “Re-pick folder” in Settings: this device's data goes there.";

const KEY_MISSING =
  "This folder is already in use, but its password file is missing or can't be read. So this device can't open the folder, and no new password was set. " +
  "If the folder was set up on another device just now, wait a minute and try again. " +
  "If not, use “Change password” in Settings on a device that is still unlocked for this folder (the same password will do): that puts the file back. " +
  "If there is no such device, choose an empty folder with “Re-pick folder”.";

section("[BUG-40] a folder that may have a key already is never given a second one");
{
  const states: Record<string, (google: FakeGoogle) => void> = {
    "the password file deleted": (g) => g.discard("F1", "portfolio-keyring"),
    "the password file deleted, the newest snapshot cut off": (g) => {
      g.discard("F1", "portfolio-keyring");
      cutOff(g.files("F1", "portfolio").at(-1)!);
    },
    "the password file deleted, every snapshot cut off": (g) => {
      g.discard("F1", "portfolio-keyring");
      g.files("F1", "portfolio").forEach(cutOff);
    },
    "the password file damaged": (g) => g.files("F1", "portfolio-keyring").forEach(cutOff),
    "a damaged password file and nothing else": (g) => {
      g.discard("F1", "portfolio");
      g.files("F1", "portfolio-keyring").forEach(cutOff);
    },
    "one file that isn't encrypted, and nothing else": (g) => {
      g.discard("F1", "portfolio-keyring");
      g.discard("F1", "portfolio");
      const body = new TextEncoder().encode(JSON.stringify({ format: "pfdb-plain-v1", data: {} }));
      g.drop("F1", { name: "copy", appProperties: { pfApp: "portfolio", version: "3" }, body });
    },
  };
  for (const [name, spoil] of Object.entries(states)) {
    const { google, a } = await family();
    spoil(google);
    const before = contents(google, "F1");
    const laptop = await joining(google, a, "F1");
    eq(await said(laptop, (d) => d.sync.setupVault("a password of its own")), KEY_MISSING, `${name}: "Turn on protection" is refused, and says what to do`);
    eq(await said(laptop, (d) => d.sync.unlock(PASSWORD)), KEY_MISSING, `${name}: "I already have one" says the same`);
    eq(laptop.app.sync.hasVault(), false, `${name}: the device has made no key`);
    eq(status(laptop).phase, "no-vault", `${name}: …and still shows the form to try again in`);
    eq(contents(google, "F1"), before, `${name}: the folder is exactly as it was`);
  }
}

section("[BUG-40] …nor when Google doesn't answer one of the questions");
{
  // The questions a set-up asks here, in order: the password files, the snapshots, and both again
  // just before a key would be made, the password files twice (is one readable, is there one).
  for (let answered = 0; answered < 5; answered++) {
    const { google, a } = await family();
    google.discard("F1", "portfolio");
    google.files("F1", "portfolio-keyring").forEach(cutOff);
    const before = contents(google, "F1");
    const laptop = await joining(google, a, "F1");
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async (input, init) => {
      if (String(input).includes("/files?q=") && asked++ === answered) throw new TypeError("fetch failed");
      return real(input, init);
    }) as typeof fetch;
    const outcome = await said(laptop, (d) => d.sync.setupVault("a password of its own"));
    globalThis.fetch = real;
    ok(asked > answered, `(question ${answered + 1} was asked)`);
    ok(outcome !== "" && outcome !== KEY_MISSING && !laptop.app.sync.hasVault(), `no answer to question ${answered + 1}: no key is made ("${outcome.slice(0, 50)}")`);
    eq(contents(google, "F1"), before, `no answer to question ${answered + 1}: the folder is exactly as it was`);
  }
}

section("[BUG-40] what the message says to do works");
{
  // The password file is deleted and the newest snapshot, the tablet's, is cut off. The tablet
  // is still unlocked: Change password there, with the same password, puts the file back.
  {
    const { google, a, phone, tablet } = await family();
    google.discard("F1", "portfolio-keyring");
    cutOff(google.files("F1", "portfolio").at(-1)!);
    const laptop = await joining(google, a, "F1");
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), KEY_MISSING, "(refused)");
    eq(await said(tablet, (d) => d.sync.changePassword(PASSWORD)), "", "Change password on the tablet, with the same password, goes through");
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), "", "…and then the laptop gets in with it");
    await add(tablet, "t2");
    eq(await sync(tablet), "", "(the tablet saves again)");
    eq((await inTab(laptop, () => laptop.app.sync.startupCheck())).kind, "applied", "the laptop loads the folder");
    eq(rows(laptop), "p1,t1,t2", "…with every row");
    eq((await inTab(phone, () => phone.app.sync.startupCheck())).kind, "applied", "the phone, which has had the key all along, does too");
    eq(rows(phone), "p1,t1,t2", "…with every row");
  }
  // A damaged password file goes the same way.
  {
    const { google, a, tablet } = await family();
    google.files("F1", "portfolio-keyring").forEach(cutOff);
    eq(await said(tablet, (d) => d.sync.changePassword(PASSWORD)), "", "a damaged password file: Change password on the tablet goes through");
    eq(await holds(google, a, "F1", PASSWORD), "p1,t1", "…and a new device gets in, with every row");
  }
  // "Wait a minute and try again": the other device's password file was not listed yet.
  {
    const { google, a } = await family();
    const late = google.files("F1", "portfolio-keyring")[0]!;
    late.trashed = true; // not in the listing
    const laptop = await joining(google, a, "F1");
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), KEY_MISSING, "(refused while the password file isn't listed)");
    late.trashed = false;
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), "", "once it is listed, the same tap joins the folder");
    eq(google.files("F1", "portfolio-keyring").length, 1, "…with the key it has");
  }
  // No device has the key any more: an empty folder.
  {
    const { google, a } = await family();
    google.discard("F1", "portfolio-keyring");
    const before = contents(google, "F1");
    const laptop = await joining(google, a, "F1");
    await add(laptop, "l1");
    eq(await said(laptop, (d) => d.sync.setupVault("a new password")), KEY_MISSING, "(refused)");
    await pick(laptop, a, "F2");
    eq(await said(laptop, (d) => d.sync.setupVault("a new password")), "", "in an empty folder, protection is turned on");
    eq(await sync(laptop), "", "…and the device's data goes there");
    eq(await holds(google, a, "F2", "a new password"), "l1", "…where another device gets it");
    eq(contents(google, "F1"), before, "the old folder is exactly as it was");
  }
}

section("[BUG-40] an ordinary first set-up still works");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  const phone = await joining(google, a, "F1");
  eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), "No password set yet. Turn on protection first.", "an empty folder has no password to type");
  const mark = google.requests.length;
  eq(await said(phone, (d) => d.sync.setupVault(PASSWORD)), "", "in an empty folder, protection is turned on");
  // The password files, and the newest snapshot, to see whether there is a password to join with.
  // Both again just before the key is made, and once more the password files: that is the new one.
  // Then the password files to tidy up, and to see that no other device was first.
  eq(google.requests.slice(mark).filter((r) => r.includes("GET /files in")).length, 7, "…with seven looks at the folder's lists");
  eq(google.files("F1", "portfolio-keyring").length, 1, "…and the folder has one password file");
  await add(phone, "p1");
  eq(await sync(phone), "", "the first snapshot goes up");
  eq(await holds(google, a, "F1", PASSWORD), "p1", "and a second device joins");
}

type Doc = Awaited<ReturnType<Device["store"]["exportDocument"]>>;
/** A device on the version of the app from before password files, which saves `ids` to the folder in
 *  the old format, sealed straight with the password. `kdf`: what makes the password a key, the
 *  same for every device of a folder. */
async function onTheOldFormat(google: FakeGoogle, a: GoogleAccount, kdf: ReturnType<typeof newSalt>, version: number, ...ids: string[]): Promise<Tab> {
  const t = await joining(google, a, "F1");
  await add(t, ...ids);
  await inTab(t, async () => {
    const { author, deviceId } = t.app.store.getState().settings;
    const engine = new SyncEngine<Doc>({
      provider: (t.app.sync as unknown as { provider: SyncEngineOptions<Doc>["provider"] }).provider,
      codec: createEncryptedCodec<Doc>(await deriveKey(PASSWORD, kdf), kdf),
      versionOf: (doc) => doc.version,
      author,
      deviceId,
      schemaVersion: SCHEMA.version,
    });
    const now = new Date().toISOString();
    await engine.push({ ...(await t.app.store.exportDocument()), version }, now, now);
    await t.app.store.bumpVersionAbove(version - 1);
    await t.app.store.markSynced(version);
    await t.app.store.saveSettings({ vaultKdf: kdf });
  });
  return t;
}

section("[BUG-40] the upgrade of an old folder: goes through, unless a device in it has upgraded already");
{
  const old = async () => {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F2", "Empty", a);
    const kdf = newSalt();
    return { google, a, kdf };
  };
  {
    const { google, a, kdf } = await old();
    await onTheOldFormat(google, a, kdf, 5, "t1");
    await onTheOldFormat(google, a, kdf, 9, "t1", "p1");
    const laptop = await joining(google, a, "F1");
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), "", "two devices' files in the old format: the upgrade goes through");
    eq(rows(laptop), "p1,t1", "…with every row");
    eq(await holds(google, a, "F1", PASSWORD), "p1,t1", "…and the folder opens with the same password");
  }
  // A tablet had upgraded: its file is sealed with the folder's real key, and the password file is
  // gone. Another device has written the old format since, so the newest file is an old one.
  const upgraded = async () => {
    const { google, a, kdf } = await old();
    const tablet = await connected(google, a, "F1", PASSWORD, "t1");
    const phone = await onTheOldFormat(google, a, kdf, 9, "t1", "p1");
    return { google, a, tablet, phone };
  };
  const refused = async (google: FakeGoogle, a: GoogleAccount, name: string): Promise<Tab> => {
    const before = contents(google, "F1");
    const laptop = await joining(google, a, "F1");
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), KEY_MISSING, `${name}: the upgrade is refused, and says what to do`);
    eq(laptop.app.sync.hasVault(), false, `${name}: the device has made no key`);
    eq(rows(laptop), "", `${name}: …and has loaded nothing`);
    eq(contents(google, "F1"), before, `${name}: the folder is exactly as it was`);
    return laptop;
  };
  {
    const { google, a, tablet } = await upgraded();
    google.discard("F1", "portfolio-keyring");
    const laptop = await refused(google, a, "a device in it has upgraded, the password file deleted");
    eq(await said(tablet, (d) => d.sync.changePassword(PASSWORD)), "", "Change password on the tablet goes through");
    eq(await said(laptop, (d) => d.sync.setupVault(PASSWORD)), "", "…and then the laptop gets in");
  }
  {
    const { google, a } = await upgraded();
    google.discard("F1", "portfolio-keyring");
    cutOff(google.files("F1", "portfolio")[0]!);
    await refused(google, a, "another device's file cut off");
  }
  // The phone has synced past the tablet's file, so that file is not one it still has to read. It
  // says all the same that the folder has a key, and so may one that can't be read.
  for (const spoil of [() => {}, cutOff]) {
    const { google, phone } = await upgraded();
    google.discard("F1", "portfolio-keyring");
    spoil(google.files("F1", "portfolio")[0]!);
    const before = contents(google, "F1");
    eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), KEY_MISSING, `a device that is ahead of the upgraded one${spoil === cutOff ? ", whose file is cut off" : ""}: refused`);
    eq(phone.app.sync.hasVault(), false, "…with no key made");
    eq(contents(google, "F1"), before, "…and the folder exactly as it was");
  }
  {
    const { google, a } = await upgraded();
    google.files("F1", "portfolio-keyring").forEach(cutOff);
    google.files("F1", "portfolio")[0]!.trashed = true; // the tablet's file: only the old format is left
    await refused(google, a, "a damaged password file");
  }
  {
    // A device that has always had the old format, whose own newest file is cut off, and which has
    // nothing else to try the password on.
    const { google, a, kdf } = await old();
    const phone = await onTheOldFormat(google, a, kdf, 9, "p1");
    cutOff(google.files("F1", "portfolio")[0]!);
    const before = contents(google, "F1");
    eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), UPGRADE_STOPPED, "the newest file cut off: the upgrade is refused, and the password isn't called wrong");
    eq(contents(google, "F1"), before, "…and the folder is exactly as it was");
    await pick(phone, a, "F2");
    eq(await said(phone, (d) => d.sync.resetPassword("a new password")), "", "in an empty folder, as it says, the phone can go on");
    eq(await holds(google, a, "F2", "a new password"), "p1", "…with its data");
  }
}

const UNREADABLE =
  "This device can't open the newest data in the shared folder: it was saved under another password, or the file is damaged. Nothing was sent. " +
  "Close the app on your other devices and open it again there, enter the folder's current password if it is asked for, and tap Sync now. Then tap Sync now here. " +
  "If that doesn't help, choose an empty folder with “Re-pick folder” in Settings: this device's data goes there.";

/** `family`, and the password is forgotten and reset on the phone. `lost`: the fresh start doesn't
 *  reach the folder (the new password file does). */
async function afterReset({ lost = false, before }: { lost?: boolean; before?: (f: Awaited<ReturnType<typeof family>>) => Promise<void> } = {}) {
  const f = await family();
  await before?.(f);
  await inTab(f.phone, () => f.phone.app.sync.lock());
  const real = globalThis.fetch;
  let uploads = 0;
  globalThis.fetch = (async (input, init) => {
    if (lost && init?.method === "POST" && String(input).includes("/upload/") && ++uploads === 2) throw new TypeError("fetch failed");
    return real(input, init);
  }) as typeof fetch;
  await said(f.phone, (d) => d.sync.resetPassword("a new password"));
  globalThis.fetch = real;
  return f;
}

section("[BUG-37] after a forgotten password was reset, the same tab goes on syncing");
{
  for (const how of ["reloaded", "reloaded twice", "locked and unlocked"] as const) {
    const { google, a, ...f } = await afterReset();
    eq(status(f.phone).phase, "ready", `${how}: (the reset went through)`);
    let phone = f.phone;
    if (how === "locked and unlocked") {
      await inTab(phone, () => phone.app.sync.lock());
      await inTab(phone, () => phone.app.sync.unlock("a new password"));
    } else {
      phone = await reloaded(google, phone);
      if (how === "reloaded twice") phone = await reloaded(google, phone);
    }
    const files = google.files("F1", "portfolio").length;
    const before = contents(google, "F1");
    eq(await sync(phone), "", `${how}: a sync with nothing changed goes through`);
    eq(contents(google, "F1"), before, `${how}: …and sends nothing`);
    await add(phone, "p2");
    eq(await sync(phone), "", `${how}: the next sync goes through`);
    eq(`${status(phone).phase}, ${status(phone).message}`, "ready, synced v6", `${how}: …and says so`);
    eq(phone.app.store.getState().dirty, false, `${how}: the edit is saved`);
    eq(google.files("F1", "portfolio").length, files, `${how}: …in the tab's own file, not one more`);
    eq(await holds(google, a, "F1", "a new password"), "p1,p2,t1", `${how}: a new device gets every row with the new password`);
  }
}

section("[BUG-37] …also when the fresh start never reached the folder");
{
  for (const how of ["reloaded", "opened in a new tab"] as const) {
    const { google, a, ...f } = await afterReset({ lost: true });
    eq(google.files("F1", "portfolio").length, 2, `${how}: (the folder holds only the two files under the old key)`);
    const phone = await (how === "reloaded" ? reloaded : opened)(google, f.phone);
    await add(phone, "p2");
    eq(await sync(phone), "", `${how}: the next sync goes through`);
    eq(await holds(google, a, "F1", "a new password"), "p1,p2,t1", `${how}: a new device gets every row with the new password`);
  }
}

section("[BUG-37] …and Pull latest doesn't cost an edit that wasn't uploaded");
{
  const { google, a, ...f } = await afterReset();
  const phone = await reloaded(google, f.phone);
  await add(phone, "p2");
  // Nothing in the folder is newer, so it can only offer this tab's own last upload. What the
  // dialog goes by has to say that the edit would go, so that it offers Merge first.
  const remote = (await inTab(phone, () => phone.app.sync.checkRemote()))!;
  eq(`${remote.hasLocalChanges}, removes ${remote.diff.summary.removed}, still unread ${remote.outstandingOthers}`, "true, removes 1, still unread 0", "the review is told of the unsent edit, and that loading the snapshot removes it");
  eq(await mergeLatest(phone), "", "Merge, the button it offers first, goes through");
  eq(rows(phone), "p1,p2,t1", "…and keeps the edit");
  eq(await holds(google, a, "F1", "a new password"), "p1,p2,t1", "…which is in the folder now");
}

section("[BUG-37] a file this device never read still stops it, and what the message says works");
{
  // The tablet is saving t2 while the password is reset on the phone, and the fresh start doesn't
  // reach the folder. The tablet's file lands after the reset, under the old key. Nobody with the
  // new password can open it, and the phone must not publish over it.
  let saved = Promise.resolve("");
  let land = (): void => {};
  const { google, a, tablet, ...f } = await afterReset({
    lost: true,
    before: async ({ google: g, tablet: t }) => {
      await add(t, "t2");
      const { reached, release } = g.holdNext(/^PATCH \/upload/);
      land = release;
      await inTab(t, async () => {
        saved = t.app.sync.syncNow().then(() => "", humanError);
        await reached;
      });
    },
  });
  eq(await inTab(tablet, () => (land(), saved)), "", "(the tablet's file lands under the old key)");
  const phone = await reloaded(google, f.phone);
  await add(phone, "p2");
  const before = contents(google, "F1");
  await sync(phone);
  eq(`${status(phone).phase}: ${status(phone).message}`, `error: ${UNREADABLE}`, "the phone stops, and says what to do");
  eq(contents(google, "F1"), before, "…having written nothing");
  eq(phone.app.store.getState().dirty, true, "…and its edit stays marked as unsent");

  // "Close the app on your other devices and open it again": the tablet lets go of the old key, and is asked.
  const again = await opened(google, tablet);
  await sync(again);
  eq(status(again).phase, "no-vault", "the tablet, opened again, asks for a password");
  eq(await said(again, (d) => d.sync.setupVault("a new password")), "", "…and takes the folder's current one");
  // Nothing changed on it since, and the folder holds nothing the new password opens: it sends
  // what it has, without waiting for a change.
  eq(await sync(again), "", "its next sync goes through");
  eq(await holds(google, a, "F1", "a new password"), "p1,t1,t2", "…and sends its data again, under the new key");
  eq(await mergeLatest(phone), "", "the phone can take that in");
  eq(rows(phone), "p1,p2,t1,t2", "…and has every row");
  eq(await holds(google, a, "F1", "a new password"), "p1,p2,t1,t2", "…as does the folder");
}

section("[BUG-37] with no password file to say the key is right, nothing is sent");
{
  const { google, a, ...f } = await afterReset();
  const phone = await reloaded(google, f.phone);
  google.discard("F1", "portfolio-keyring");
  await add(phone, "p2");
  const before = contents(google, "F1");
  await sync(phone);
  eq(`${status(phone).phase}: ${status(phone).message}`, `error: ${UNREADABLE}`, "the phone stops, and says what to do");
  eq(contents(google, "F1"), before, "…having written nothing");
  eq(phone.app.sync.hasVault(), true, "…and it keeps its key");
  await pick(phone, a, "F2");
  eq(await sync(phone), "", "in an empty folder, its next sync goes through");
  eq(await holds(google, a, "F2", "a new password"), "p1,p2,t1", "…and its data is there, under the password it has");
  eq(contents(google, "F1"), before, "…while the old folder is as it was");
}

section("[BUG-37] a password that was reset on another device is still asked for");
{
  const { google, tablet } = await afterReset();
  const again = await opened(google, tablet);
  await add(again, "t2");
  const before = contents(google, "F1");
  ok(/different password/.test(await sync(again)), "the tablet, with the old key, is told");
  eq(status(again).phase, "no-vault", "…and asked for the folder's password");
  eq(contents(google, "F1"), before, "…having written nothing");
  eq(rows(again), "p1,t1,t2", "…and it keeps its unsent row");
}

section("[BUG-32] an empty note and no note are the same note, in the review and in the merge");
{
  const review = (mine: Keyed, theirs: Keyed, collection = "transactions"): string => {
    const [here, there] = [{ [collection]: [mine] }, { [collection]: [theirs] }];
    const plan = planMerge(here, there);
    return `${diffDatasets(here, there).summary.modified} changed, ${plan.summary.conflicts} asked, ${plan.summary.identical} identical`;
  };
  const SAME = "0 changed, 0 asked, 1 identical";
  const DIFFERENT = "1 changed, 1 asked, 0 identical";
  eq(review(row("t1", ""), row("t1")), SAME, "an entry with an empty note, against one without");
  eq(review(row("t1"), row("t1", "")), SAME, "…and the other way round");
  const mark = (more: object): Keyed => ({ id: "e1", holdingId: "H1", date: "2026-01-01", type: "valuation", amount: 5, ...more }) as Keyed;
  eq(review(mark({ note: "" }), mark({}), "holdingEvents"), SAME, "a holding's entry, the same");

  // Whatever may say something is still asked about.
  eq(review(row("t1", ""), row("t1", "rent")), DIFFERENT, "an empty note against a note");
  eq(review(row("t1"), row("t1", "rent")), DIFFERENT, "no note against a note");
  eq(review(row("t1", " "), row("t1")), DIFFERENT, "a space is not nothing");
  eq(review(mark({ units: 0 }), mark({}), "holdingEvents"), DIFFERENT, "0 units against none said");
  eq(review(mark({ amount: 0 }), mark({ amount: undefined }), "holdingEvents"), DIFFERENT, "an amount of 0 against none");
  const account = (more: object): Keyed => ({ id: "A1", name: "HDFC", type: "cash", currency: "INR", personId: "p1", ...more }) as Keyed;
  eq(review(account({ name: "" }), account({ name: undefined }), "accounts"), DIFFERENT, "an empty name against none");
  eq(review(account({ lentTo: "" }), account({}), "accounts"), DIFFERENT, "an empty text in any other field");
  eq(review(account({ archived: false }), account({}), "accounts"), SAME, "an on/off field that is off, as before");
  eq(review(account({ archived: true }), account({}), "accounts"), DIFFERENT, "…and one that is on");

  // Beside a real difference, the note is not on the list, and the newer copy is kept whole.
  const [mine, theirs] = [row("t1", ""), { ...row("t1"), amount: 200, updatedAt: "2026-01-02T00:00:00.000Z" }];
  const plan = planMerge({ transactions: [mine] }, { transactions: [theirs] });
  eq(plan.conflicts[0]!.changedFields.join(), "amount", "beside a changed amount, only the amount is asked about");
  eq((plan.merged.transactions![0] as Transaction).amount, 200, "…and the newer copy is what it starts on");
}

section("[BUG-32] …between two devices");
{
  const { google, a, phone, tablet } = await family();
  await inTab(phone, () => phone.app.store.saveTransaction(row("x1", "")));
  eq(await sync(phone), "", "(the phone saves x1 with an empty note)");
  await inTab(tablet, () => tablet.app.store.saveTransaction(row("x1")));
  await add(tablet, "t2");
  const remote = (await inTab(tablet, () => tablet.app.sync.checkRemote()))!;
  const preview = await inTab(tablet, () => tablet.app.sync.previewMerge(remote.doc, remote.fileId));
  eq(preview.plan.conflicts.length, 0, "the tablet, with x1 and no note, is asked nothing");
  eq(await mergeLatest(tablet), "", "the merge goes through");
  eq(rows(tablet), "p1,t1,t2,x1", "…with every row once");
  eq(await holds(google, a, "F1", PASSWORD), "p1,t1,t2,x1", "…as in the folder");
}

section("[BUG-58] which messages go once a password was accepted");
{
  const { google, tablet } = await afterReset();
  const again = await opened(google, tablet);
  const asks = await inTab(again, () => again.app.sync.syncNow().then(() => null, (e: unknown) => e));
  ok(asksForPassword(asks), `a sync that stopped on the folder's password ("${humanError(asks).slice(0, 60)}…")`);
  ok(asksForPassword(new DOMException("", "OperationError")), "a file the password in use doesn't open");
  ok(!asksForPassword(new TypeError("fetch failed")), "not a request that didn't get through");
  ok(!asksForPassword(new Error("enter the API key first")), "…nor anything else");
}

section("[BUG-59] a backup restored with the folder's password takes the request for it off the screen");
{
  const { google, a, phone, tablet } = await afterReset();
  const backup = await inTab(phone, () => phone.app.sync.exportBackup());
  google.folder("F3", "Another family", a);
  const other = await connected(google, a, "F3", "their password", "x1");
  const theirs = await inTab(other, () => other.app.sync.exportBackup());

  const asked = await opened(google, tablet);
  await sync(asked);
  ok(/different password/.test(status(asked).problem?.text ?? ""), "(the tablet, with the key from before the reset, is asked for the folder's password)");
  const wrong = await inTab(asked, () => asked.app.sync.previewBackup(theirs, "their password"));
  await inTab(asked, () => wrong.adopt!());
  ok(status(asked).problem !== undefined, "a backup from elsewhere, with its own password: the folder's is still asked for");
  await inTab(asked, () => asked.app.sync.lock());
  const right = await inTab(asked, () => asked.app.sync.previewBackup(backup, "a new password"));
  await inTab(asked, () => right.adopt!());
  eq(status(asked).phase, "ready", "a backup with the folder's password: the device is ready");
  eq(status(asked).problem, undefined, "…and nothing asks for the password any more");
}

const NOT_THE_FOLDERS = "Incorrect password. This shared folder already has a password, and that isn't it: enter the folder's current one.";
const NOT_THIS_DEVICES = "Incorrect password. That isn't the one this device's backups and sync are protected with.";
const NOT_THE_LAST_KNOWN =
  "Incorrect password. Google Drive couldn't be reached, so it was checked against the last password this device knows, and that one still works here. If you changed it on another device, type the old one.";

section("[BUG-60] a wrong password is told as what it is: not the folder's, or not this device's");
{
  const { google, a, phone, tablet } = await family();
  await inTab(phone, () => phone.app.sync.lock());
  eq(await said(phone, (d) => d.sync.unlock("mistyped")), NOT_THE_FOLDERS, "a locked device, mistyped: the folder's password file was tried");
  await inTab(tablet, () => tablet.app.sync.changePassword("the second password"));
  eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), NOT_THE_FOLDERS, "the password it had, changed on another device since: the folder's is meant");
  google.trouble = { kind: "offline" };
  eq(await said(phone, (d) => d.sync.unlock("the second password")), NOT_THE_LAST_KNOWN, "the new password, with no connection: it says which one was tried");
  eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), "", "…and the old one works, as it says");
  google.trouble = null;
  await add(phone, "p2");
  eq(await sync(phone), "", "…and the phone goes on syncing once it is connected");
  const laptop = await joining(google, a, "F1");
  eq(await said(laptop, (d) => d.sync.setupVault("mistyped")), NOT_THE_FOLDERS, "a new device: the folder's");

  // A device that syncs with no folder has only its own.
  const own = { keys: keyStore(), memory: memoryStorage() };
  const alone: Tab = { ...own, app: await inTab(own, () => device(google)) };
  await inTab(alone, () => alone.app.sync.setupVault("its own password"));
  await inTab(alone, () => alone.app.sync.lock());
  eq(await said(alone, (d) => d.sync.unlock("mistyped")), NOT_THIS_DEVICES, "a device with no folder: its own");

  // A folder in the old format, joined by a device with no data of its own.
  google.folder("F1", "Family", a);
  await onTheOldFormat(google, a, newSalt(), 9, "t1");
  const fresh = await joining(google, a, "F1");
  eq(await said(fresh, (d) => d.sync.setupVault("mistyped")), NOT_THE_FOLDERS, "a folder in the old format: the folder's");
}

section("[BUG-61] a device that is behind can't reset the folder's password, and is told a way that exists");
{
  const { google, a, phone, tablet } = await family();
  await add(tablet, "t2");
  await sync(tablet);
  await inTab(phone, () => phone.app.sync.lock());
  await add(phone, "p2");
  const before = contents(google, "F1");
  eq(
    await said(phone, (d) => d.sync.resetPassword("a new password")),
    "This device's data is behind the shared folder, so resetting here would lose the newer changes. " +
      "Reset from a device that's up to date, or use “Change password” on a device that's still unlocked (keeps everything). " +
      "If no device can open the folder, close this, choose a new, empty folder with “Re-pick folder” in Settings, and reset there: it starts from this device's data, and the old folder stays as it is.",
    "the reset is refused, and says what to do",
  );
  await pick(phone, a, "F2");
  eq(status(phone).phase, "locked", "pointed at an empty folder, the phone still shows the form that offers a reset");
  eq(await said(phone, (d) => d.sync.resetPassword("a new password")), "", "…which goes through there");
  eq(await holds(google, a, "F2", "a new password"), "p1,p2,t1", "the new folder holds what the phone has, the unsent row too");
  eq(contents(google, "F1"), before, "the old folder stays as it was");
  eq(await holds(google, a, "F1", PASSWORD), "p1,t1,t2", "…with the newer row, for whoever finds its password");
}

// From here on many devices are set up. Turning a password into a key is slow on purpose; one round
// of it does here, on every side alike.
const subtle = crypto.subtle as unknown as { deriveKey: (how: { iterations: number }, ...rest: unknown[]) => Promise<CryptoKey> };
const slowly = subtle.deriveKey.bind(subtle);
subtle.deriveKey = (how, ...rest) => slowly({ ...how, iterations: 1 }, ...rest);

const NOT_THIS_FOLDERS =
  "This folder is protected with a different password from the one this device has. Enter the folder's current password to sync with it.";
const UPDATE_THE_APP =
  "A snapshot in the shared folder was made by a newer version of the app, so it wasn't loaded and nothing on this device was changed: update the app on this device first (close it and open it again), then try again.";
const UNSURE =
  "Nothing was sent: this device can't tell whether the key it keeps is the one your password opens. " +
  "In Settings, tap “Require password again” and enter the password, then tap Sync now. If you have forgotten it, try “Change password” first.";
const UNSURE_CHANGE =
  "No new password was set: this device can't tell whether the key it keeps is the one your password opens. " +
  "Tap “Require password again” and enter the password. If you have forgotten it, tap “Forgot your password? Reset it.” there.";
const OTHER_KEY =
  "No new password was set: this device's key opens none of the files in the shared folder, and the folder's password file is missing or can't be read. " +
  "Use “Change password” in Settings on a device that is still unlocked for this folder: that puts the file back. " +
  "If there is no such device, choose an empty folder with “Re-pick folder”: this device's data goes there.";

const OTHER_FILE =
  "No new password was set: the shared folder is protected with a different password from the one this device has, and its password file can't be read. " +
  "Use “Change password” in Settings on a device where the folder's current password was entered: that puts the file back. Then tap Sync now here. " +
  "If there is no such device, choose an empty folder with “Re-pick folder”: this device's data goes there.";

type Kept = { id: string; key: CryptoKey; dekId?: string };
/** The key the browser of `t` keeps. */
const kept = (t: Tab): Kept => (t.keys.rows.get("vault") ?? {}) as Kept;
/** v1.1.0 saves the key without saying which one it is. */
const asBefore = (t: Tab): void => void t.keys.rows.set("vault", { id: "vault", key: kept(t).key });
const lock = (t: Tab): Promise<string> => said(t, (d) => d.sync.lock());
const saysOf = (t: Tab): string => `${status(t).phase}: ${status(t).message}`;

section("[BUG-62] a key left behind by a step that stopped half way isn't taken for the one on record");
{
  for (const named of [true, false]) for (const forgotten of [false, true]) {
    const name = `${named ? "saved with its id" : "saved by v1.1.0"}, the password ${forgotten ? "forgotten" : "known"}`;
    const { google, a, phone: before } = await family();
    const onRecord = before.app.store.getState().settings.vaultKeyring!.dekId;
    eq(kept(before).dekId, onRecord, `${name}: (the key is kept with the id of its password file)`);
    // A reset, or a restore of another folder's backup, saved its key, and the app was closed
    // before the settings named it.
    const stranger = await connected(google, a, "F2", "their password", "x1");
    before.keys.rows.set("vault", kept(stranger));
    if (!named) asBefore(before);
    const phone = await opened(google, before);
    await add(phone, "p2");
    const folder = contents(google, "F1");
    if (named) {
      eq(status(phone).phase, "locked", `${name}: the phone asks for the password`);
      eq(await said(phone, (d) => d.sync.exportBackup()), "Unlock with your password first to export an encrypted backup.", `${name}: …and makes no backup with it`);
    } else {
      await sync(phone);
      eq(saysOf(phone), `error: ${UNSURE}`, `${name}: the phone stops, and says what to do`);
      eq(await said(phone, (d) => d.sync.changePassword("a new password")), UNSURE_CHANGE, `${name}: …and doesn't put that key into the folder's password file`);
      eq(kept(phone).key, kept(stranger).key, `${name}: …and keeps the key`);
      await lock(phone);
    }
    eq(contents(google, "F1"), folder, `${name}: the folder is exactly as it was`);
    const password = forgotten ? "a new password" : PASSWORD;
    eq(await said(phone, (d) => (forgotten ? d.sync.resetPassword(password) : d.sync.unlock(password))), "", `${name}: what the screen offers goes through`);
    eq(await sync(phone), "", `${name}: …and so does the next sync`);
    eq(await holds(google, a, "F1", password), "p1,p2,t1", `${name}: …and a new device gets every row`);
    eq(kept(phone).dekId, phone.app.store.getState().settings.vaultKeyring!.dekId, `${name}: …and the key is kept with its id`);
  }
}

section("[BUG-62] the right key, saved by v1.1.0, goes on working");
{
  {
    const { google, a, phone: before } = await family();
    asBefore(before);
    const phone = await opened(google, before);
    await add(phone, "p2");
    eq(await sync(phone), "", "it opens the folder's newest file: the sync goes through");
    eq(saysOf(phone), "ready: synced v5", "…and says so");
    eq(await holds(google, a, "F1", PASSWORD), "p1,p2,t1", "…and a new device gets every row");
  }
  {
    // One device, one tab: the only file in the folder is the one this tab wrote itself.
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F2", "Empty", a);
    const before = await connected(google, a, "F1", PASSWORD, "p1");
    asBefore(before);
    const phone = await reloaded(google, before);
    await add(phone, "p2");
    eq(await sync(phone), "", "it opens the tab's own file: the sync goes through");
    eq(await holds(google, a, "F1", PASSWORD), "p1,p2", "…and a new device gets every row");
    // An empty folder has nothing to try it on.
    await pick(phone, a, "F2");
    await sync(phone);
    eq(saysOf(phone), `error: ${UNSURE}`, "in an empty folder the phone stops, and says what to do");
    eq(contents(google, "F2"), "", "…and nothing is sent");
    await lock(phone);
    eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), "", "it takes the password it always had");
    eq(await sync(phone), "", "…and then its data goes there");
    eq(await holds(google, a, "F2", PASSWORD), "p1,p2", "…where a new device gets it");
  }
  {
    // The newest file is damaged and the password forgotten: an older file shows the key is right.
    const { google, a, phone: before } = await family();
    asBefore(before);
    cutOff(google.files("F1", "portfolio").at(-1)!);
    const phone = await opened(google, before);
    await sync(phone);
    eq(saysOf(phone), `error: ${UNSURE}`, "the newest file is damaged: the phone stops");
    eq(await said(phone, (d) => d.sync.changePassword("a new password")), "", "…and Change password, which it names for a forgotten one, goes through");
    await lock(phone);
    eq(await said(phone, (d) => d.sync.unlock("a new password")), "", "…and the new password is taken");
    eq(await sync(phone), "", "…and the next sync goes through");
    eq(await holds(google, a, "F1", "a new password"), "p1,t1", "…and a new device gets every row");
  }
}

section("[BUG-62] the wrong key, saved by v1.1.0, in a folder with files it opens and files it doesn't");
{
  // The tablet's file is sealed with the folder's key. The phone's own last file, written by v1.1.0
  // in this very tab, is sealed with the other one.
  const { google, a, phone: before, tablet } = await family();
  await add(before, "p2");
  await sync(before);
  await mergeLatest(tablet);
  await add(tablet, "t2");
  await sync(tablet);
  const wrong = await generateDek();
  const own = google.files("F1", "portfolio").find((f) => f.appProperties.version === "5")!;
  own.body = await createDekCodec<unknown>(wrong).encode(await before.app.store.exportDocument());
  before.keys.rows.set("vault", { id: "vault", key: wrong });
  const phone = await reloaded(google, before);
  await add(phone, "p3");
  const folder = contents(google, "F1");
  await sync(phone);
  eq(saysOf(phone), `error: ${UNSURE}`, "the phone stops: its own file proves nothing against another's");
  eq(contents(google, "F1"), folder, "…and the folder is exactly as it was");
  await lock(phone);
  eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), "", "it takes the password");
  eq(await mergeLatest(phone), "", "…and takes in what the tablet sent");
  eq(await sync(phone), "", "…and the next sync goes through");
  eq(await holds(google, a, "F1", PASSWORD), "p1,p2,p3,t1,t2", "…and a new device gets every row");
}
{
  // The phone is the only device, so nothing speaks against the wrong key. A restore of its own
  // backup brings the right one, without a lock in between.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  const before = await opened(google, await connected(google, a, "F1", PASSWORD, "p1"));
  await add(before, "p2");
  await sync(before);
  let mine!: Uint8Array;
  await inTab(before, async () => void (mine = await before.app.sync.exportBackup()));
  const wrong = await generateDek();
  const files = google.files("F1", "portfolio");
  eq(files.length, 2, "(a file from each of its two tabs)");
  for (const file of files) file.body = await createDekCodec<unknown>(wrong).encode(await before.app.store.exportDocument());
  before.keys.rows.set("vault", { id: "vault", key: wrong });
  const phone = await reloaded(google, before);
  eq(await sync(phone), "", "(the phone goes on)");
  await inTab(phone, async () => (await phone.app.sync.previewBackup(mine, PASSWORD)).adopt!());
  eq(await sync(phone), "", "the right key came with a backup: the next sync goes through");
  eq(await holds(google, a, "F1", PASSWORD), "p1,p2", "…and sends the data again, so a new device gets it");
}

section("[BUG-37] a file this device hasn't read and can't open doesn't make it send its data again");
{
  const { google, phone, tablet } = await family();
  await add(tablet, "t2");
  await sync(tablet);
  const file = google.files("F1", "portfolio").find((f) => f.appProperties.version === "5")!;
  file.body = file.body.slice(0, 100);
  const folder = contents(google, "F1");
  const again = await opened(google, phone);
  await sync(again);
  eq(saysOf(again), "ready: nothing to sync", "the tablet's newest file is cut off: the phone has nothing to send");
  eq(contents(google, "F1"), folder, "…and sends nothing");
}

section("[BUG-62] “Forgot your password?” on a device that has none yet");
{
  // It is offered there because a reset that was cut short ends on that form. A device that has not
  // read the folder can't use it to start the folder afresh.
  const { google, a } = await family();
  const laptop = await joining(google, a, "F1");
  await add(laptop, "l1");
  const folder = contents(google, "F1");
  ok((await said(laptop, (d) => d.sync.resetPassword("a password of its own"))).startsWith("This device's data is behind the shared folder, so resetting here would lose the newer changes."), "in a folder it hasn't read, the reset is refused");
  eq(contents(google, "F1"), folder, "…and the folder is exactly as it was");
  eq(laptop.app.sync.hasVault(), false, "…and the device has made no key");
}

section("[BUG-62] the right key, saved by v1.1.0, gets its id: nobody is asked twice");
{
  /** Is the key of `t` taken for the one on record in a folder with nothing to try it on? */
  const sure = async (google: FakeGoogle, a: GoogleAccount, t: Tab): Promise<boolean> => {
    const again = await opened(google, t);
    await pick(again, a, "F2");
    await sync(again);
    return saysOf(again) !== `error: ${UNSURE}`;
  };
  {
    const { google, a, phone: before } = await family();
    asBefore(before);
    const saved = kept(before);
    const phone = await opened(google, before);
    eq(await sync(phone), "", "the phone's key opens what the tablet sent, and the password file is the one it knows");
    eq(kept(phone) === saved, true, "the key's own record is left as v1.1.0 wrote it");
    // A v1.1.0 tab beside this one saves another key there: the id isn't that key's.
    const rowsBefore = new Map(phone.keys.rows);
    phone.keys.rows.set("vault", { id: "vault", key: await generateDek() });
    eq(await sure(google, a, phone), false, "another key, saved there by another tab, doesn't get the id");
    phone.keys.rows.set("vault", rowsBefore.get("vault"));
    eq(await sure(google, a, phone), true, "the phone's key does: in an empty folder its data goes up without a question");
    eq(await holds(google, a, "F2", PASSWORD), "p1,t1", "…and a new device gets every row with the password");
  }
  for (const how of ["fails", "never ends"]) {
    const { google, a, phone: before } = await family();
    asBefore(before);
    const phone = await opened(google, before);
    const { write } = phone.keys;
    phone.keys.write = (_act, after) => void (how === "fails" && queueMicrotask(() => after(new DOMException("disk full", "QuotaExceededError"))));
    await add(phone, "p2");
    eq(await sync(phone), "", `the write of the id ${how}: the sync goes through`);
    eq(saysOf(phone), "ready: synced v5", `the write of the id ${how}: …and says so`);
    phone.keys.write = write;
    eq(await holds(google, a, "F1", PASSWORD), "p1,p2,t1", `the write of the id ${how}: …and a new device gets every row`);
    eq(await sure(google, a, phone), false, `the write of the id ${how}: (it isn't noted)`);
  }
  {
    // The only device, and the password forgotten. Nobody else's file can show that the key is right.
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F2", "Empty", a);
    const before = await connected(google, a, "F1", PASSWORD, "p1");
    asBefore(before);
    const phone = await opened(google, before);
    eq(await sync(phone), "", "(the only device: the sync goes through)");
    eq(await said(phone, (d) => d.sync.changePassword("a new password")), "", "Change password goes through");
    google.discard("F1", "portfolio");
    const again = await opened(google, phone);
    await add(again, "p2");
    eq(await sync(again), "", "the files are deleted by hand after that: the next sync goes through");
    eq(saysOf(again), "ready: synced v4", "…without a question");
    eq(await holds(google, a, "F1", "a new password"), "p1,p2", "…and a new device gets every row with the new password");
  }
  {
    // The files are deleted before the password was changed.
    const { google, phone: before } = await family();
    asBefore(before);
    google.discard("F1", "portfolio");
    const phone = await opened(google, before);
    const folder = contents(google, "F1");
    eq(await said(phone, (d) => d.sync.changePassword("a new password")), UNSURE_CHANGE, "a folder with a password file and nothing to try the key on: Change password is refused");
    eq(contents(google, "F1"), folder, "…and the folder is exactly as it was");
  }
}

section("[BUG-62] a wrong key doesn't get the id, whatever it opens");
{
  const stops = async (google: FakeGoogle, a: GoogleAccount, t: Tab, name: string): Promise<void> => {
    eq(await sync(t), "", `${name}: (it opens the folder's newest file: the sync goes through)`);
    const again = await opened(google, t);
    await pick(again, a, "F2");
    await sync(again);
    eq(saysOf(again), `error: ${UNSURE}`, `${name}: in an empty folder it stops, and asks for the password`);
    eq(contents(google, "F2"), "", `${name}: …and sends nothing there`);
  };
  {
    // The only device. A reset stopped half way, and v1.1.0 went on with the new key in the same tab:
    // it saved its own file again with it. The password file is for the old one.
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F2", "Empty", a);
    const before = await connected(google, a, "F1", PASSWORD, "p1");
    const wrong = await generateDek();
    const [own] = google.files("F1", "portfolio");
    own!.body = await createDekCodec<unknown>(wrong).encode(await before.app.store.exportDocument());
    before.keys.rows.set("vault", { id: "vault", key: wrong });
    await stops(google, a, await opened(google, before), "a file of its own");
  }
  {
    // The same reset, tapped again: v1.1.0 puts the new key into the password file, under the old id.
    // The phone and the tablet have the old key, which opens all that was saved so far.
    const { google, a, phone: before, tablet } = await family();
    asBefore(before);
    const { vaultKeyring } = tablet.app.store.getState().settings;
    const kdf = newSalt();
    const file = { ...vaultKeyring!, version: 2, kdf, wrappedDEK: await wrapDek(await deriveKey("a new password", kdf), await generateDek()) };
    const [ring] = google.files("F1", "portfolio-keyring");
    google.drop("F1", { ...ring!, appProperties: { ...ring!.appProperties, version: "2" }, body: encodeKeyring(file) });
    await stops(google, a, await opened(google, before), "a password file saved since, under the same id");
  }
}

section("[BUG-62] a wrong key doesn't get the id from Change password where nothing was checked");
{
  /** v1.1.0's reset, stopped by a full disk: the browser keeps the new key, the record is the old one. */
  const cutShort = async () => {
    const f = await family();
    f.phone.keys.rows.set("vault", { id: "vault", key: await generateDek() });
    return f;
  };
  const clientId = (t: Tab, id: string) => inTab(t, () => t.app.store.saveSettings({ drive: { clientId: id } }));
  {
    const { google, a, phone: before } = await cutShort();
    const id = before.app.store.getState().settings.drive!.clientId!;
    const folder = contents(google, "F1");
    await clientId(before, "");
    const noFolder = await opened(google, before);
    (noFolder.app.sync as unknown as { auth: null }).auth = null; // the app sets Google up only with an ID
    eq(await said(noFolder, (d) => d.sync.changePassword("a new password")), "", "without a Google client ID, Change password goes through on the device");
    eq(noFolder.keys.rows.has("name"), false, "…and the key doesn't get the id");
    await clientId(noFolder, id);
    const phone = await opened(google, noFolder);
    await add(phone, "p2");
    await sync(phone);
    eq(saysOf(phone), `error: ${UNSURE}`, "the ID is back, and an edit: the sync stops and asks for the password");
    eq(contents(google, "F1"), folder, "…and the folder is exactly as it was");
    eq(await holds(google, a, "F1", PASSWORD), "p1,t1", "…and a new device gets every row in there with its password");
  }
  {
    const { google, a, phone: before } = await cutShort();
    const phone = await opened(google, before);
    const folder = contents(google, "F1");
    await pick(phone, a, "F2");
    eq(await said(phone, (d) => d.sync.changePassword("a new password")), "", "in an empty folder, Change password goes through");
    eq(phone.keys.rows.has("name"), false, "…and the key doesn't get the id");
    await pick(phone, a, "F1");
    eq(await said(phone, (d) => d.sync.changePassword("a new password")), UNSURE_CHANGE, "back in the folder it came from, Change password is refused");
    eq(contents(google, "F1"), folder, "…and that folder is exactly as it was");
    eq(await holds(google, a, "F1", PASSWORD), "p1,t1", "…and a new device gets every row in there with its password");
  }
}

section("[BUG-37] after a reset, a list of the folder that is behind isn't taken for a reset elsewhere");
{
  /** Drive's list leaves out the files of the last `lag` requests. */
  const behind = (google: FakeGoogle, lag: number): (() => void) => {
    const real = globalThis.fetch;
    const from = new Map(google.files("F1").map((f) => [f.id, -lag]));
    let n = 0;
    globalThis.fetch = (async (input, init) => {
      const at = n++;
      const res = await real(input, init);
      for (const f of google.files("F1")) if (!from.has(f.id)) from.set(f.id, at);
      if (!String(input).includes("/files?q=")) return res;
      const list = (await res.json()) as { files: { id: string }[] };
      return Response.json({ files: list.files.filter((f) => at - from.get(f.id)! > lag) });
    }) as typeof fetch;
    return () => void (globalThis.fetch = real);
  };
  for (const lag of [4, 14, 20, 40]) {
    const { google, a, phone } = await family();
    await lock(phone);
    const caughtUp = behind(google, lag);
    eq(await said(phone, (d) => d.sync.resetPassword("a new password")), "", `${lag} requests behind: (the password is reset)`);
    for (const id of ["p2", "p3", "p4", "p5"]) {
      await add(phone, id);
      eq(`${await sync(phone)} ${status(phone).phase}`, " ready", `${lag} requests behind: ${id} goes up, and the phone keeps its new key`);
    }
    caughtUp();
    eq(await holds(google, a, "F1", "a new password"), "p1,p2,p3,p4,p5,t1", `${lag} requests behind: a new device gets every row with the new password`);
  }
  // Two password files of the same number, put there at the same time: the one every device takes
  // for the newest is the other one.
  const { google, tablet } = await family();
  await sync(tablet);
  const [ring] = google.files("F1", "portfolio-keyring");
  google.drop("F1", { ...ring!, appProperties: { ...ring!.appProperties, dekId: "another key" }, body: encodeKeyring({ ...parseKeyring(ring!.body), dekId: "another key" }) });
  await add(tablet, "t2");
  eq(await sync(tablet), NOT_THIS_FOLDERS, "a password file of the same number for another key does count");
}

section("[BUG-40] after a reset, with the password files damaged, the old key isn't made the folder's again");
for (const phoneThere of [true, false]) for (const hasRead of [true, false]) {
  const name = `the phone ${phoneThere ? "is there" : "is gone"}, the laptop has ${hasRead ? "" : "not "}read all`;
  const { google, a, phone, tablet } = await afterReset();
  const laptop = await joining(google, a, "F1");
  eq(await said(laptop, (d) => d.sync.setupVault("a new password")), "", `${name}: (the laptop has the new key)`);
  await add(phone, "p2");
  await sync(phone);
  if (hasRead) await mergeLatest(laptop);
  google.files("F1", "portfolio-keyring").forEach(cutOff);
  const folder = contents(google, "F1");
  eq(await said(tablet, (d) => d.sync.changePassword("the tablet's password")), OTHER_FILE, `${name}: Change password on the tablet, which has the old key, is refused`);
  eq(contents(google, "F1"), folder, `${name}: …and the folder is exactly as it was`);
  eq(status(tablet).phase, "ready", `${name}: …and the tablet keeps its key`);
  // What the message says.
  eq(await said(laptop, (d) => d.sync.changePassword("a new password")), "", `${name}: Change password on the laptop puts the file back`);
  await add(tablet, "t2");
  eq(await sync(tablet), NOT_THIS_FOLDERS, `${name}: Sync now on the tablet asks for the password`);
  eq(await said(tablet, (d) => d.sync.setupVault("a new password")), "", `${name}: …which it takes`);
  eq(await mergeLatest(tablet), "", `${name}: …and it takes in the rest`);
  eq(await sync(tablet), "", `${name}: …and sends its own`);
  eq(await holds(google, a, "F1", "a new password"), "p1,p2,t1,t2", `${name}: a new device gets every row`);
}

{
  // Only the password file from before the reset is left, and that one is damaged.
  const { google, a, phone } = await afterReset();
  const files = google.files("F1", "portfolio-keyring");
  files.find((f) => f.appProperties.version === "2")!.trashed = true;
  files.filter((f) => !f.trashed).forEach(cutOff);
  eq(await said(phone, (d) => d.sync.changePassword("a new password")), "", "an older one that is damaged doesn't stand in the way of the new key");
  eq(await holds(google, a, "F1", "a new password"), "p1,t1", "…and a new device gets every row");
}

section("[BUG-62] a settings write that fails leaves the browser with the key it had");
{
  const { google, a, phone, tablet } = await family();
  await lock(tablet);
  eq(await said(tablet, (d) => d.sync.resetPassword("a new password")), "", "(the tablet resets the password, which makes a new key)");
  const { store } = phone.app;
  const real = store.saveSettings;
  store.saveSettings = async () => {
    throw new DOMException("disk full", "QuotaExceededError");
  };
  const { key, dekId } = kept(phone);
  ok((await said(phone, (d) => d.sync.unlock("a new password"))) !== "", "(the phone can't take the new one)");
  store.saveSettings = real;
  ok(kept(phone).key === key && kept(phone).dekId === dekId, "the key is the one it had, with its id");
  const again = await opened(google, phone);
  await add(again, "p2");
  eq(await said(again, (d) => d.sync.unlock("a new password")), "", "…and the app, opened again, takes the new one");
  eq(await mergeLatest(again), "", "…and goes on syncing");
  eq(await holds(google, a, "F1", "a new password"), "p1,p2,t1", "…under the folder's password");
}

section("[BUG-37] a last upload that this device's password doesn't open is sent again, once");
{
  for (const failing of [false, true]) {
    const name = failing ? "the first try fails" : "all goes well";
    const { google, a, phone } = await family();
    await add(phone, "p2");
    await sync(phone);
    // The tab's own file was sealed with another key than the password's (v1.1.0 could do that).
    const file = google.files("F1", "portfolio").find((f) => f.appProperties.version === "5")!;
    file.body = await createDekCodec<unknown>(await generateDek()).encode(await phone.app.store.exportDocument());
    await lock(phone);
    eq(await said(phone, (d) => d.sync.unlock(PASSWORD)), "", `${name}: (the password is asked for again, and taken)`);
    if (failing) {
      google.trouble = { kind: "offline", only: /upload/ };
      ok((await sync(phone)) !== "", `${name}: (the sync fails)`);
      google.trouble = null;
    }
    eq(await sync(phone), "", `${name}: the next sync goes through`);
    ok(status(phone).message !== "nothing to sync", `${name}: …and sends the data again, though nothing changed here`);
    eq(await holds(google, a, "F1", PASSWORD), "p1,p2,t1", `${name}: …so a new device gets every row`);
    const sent = contents(google, "F1");
    for (const how of ["in this tab", "in a new one"]) {
      const t = how === "in this tab" ? phone : await opened(google, phone);
      eq(await sync(t), "", `${name}: a sync ${how} goes through`);
      eq(saysOf(t), "ready: nothing to sync", `${name}: …with nothing to send`);
      eq(contents(google, "F1"), sent, `${name}: …and sends nothing`);
    }
  }
}

section("[BUG-37] a device left open while the password is reset on another one");
{
  for (const lost of [false, true]) {
    const name = lost ? "the fresh start didn't reach the folder" : "the reset went through";
    const { google, a, tablet } = await afterReset({ lost });
    await add(tablet, "t2");
    const before = contents(google, "F1");
    eq(await sync(tablet), NOT_THIS_FOLDERS, `${name}: the tablet, open all along, is told at its next sync`);
    eq(contents(google, "F1"), before, `${name}: …and saves nothing under the old key`);
    eq(status(tablet).phase, "no-vault", `${name}: …and is asked for the password`);
    eq(await said(tablet, (d) => d.sync.setupVault("a new password")), "", `${name}: it takes the new one`);
    if (!lost) eq(await mergeLatest(tablet), "", `${name}: it takes in what the phone sent`);
    eq(await sync(tablet), "", `${name}: …and its next sync goes through`);
    eq(await holds(google, a, "F1", "a new password"), "p1,t1,t2", `${name}: …and a new device gets every row`);
  }
  // What it costs: one small question before each upload.
  const { google, a, phone } = await family();
  await add(phone, "p2");
  await sync(phone);
  await add(phone, "p3");
  const mark = google.requests.length;
  await sync(phone);
  eq(google.requestsBy(a, mark).map((r) => r.replace(/^\S+: |file-\d+| in F1/g, "").trim()).join(", "), "GET /files, GET /files, PATCH /upload/files/, GET /files, GET /files", "an ordinary sync asks for two lists, saves, looks once more, and tidies up");
}

section("[BUG-40] an old folder in which one file isn't a whole snapshot");
{
  const bytes = (text: string) => (): Uint8Array => new TextEncoder().encode(text);
  const kinds: Record<string, { spoil: (body: Uint8Array) => Uint8Array; says: string }> = {
    "cut off": { spoil: (body) => body.slice(0, 100), says: "goes on" },
    empty: { spoil: bytes(""), says: "goes on" },
    "not from this app": { spoil: bytes("something else"), says: "goes on" },
    "in the format after the old one, cut off": { spoil: bytes('{"format":"pfdb-v2","iv":"AA'), says: KEY_MISSING },
    "in a later format, cut off": { spoil: bytes('{"format":"pfdb-v3","iv":"AA'), says: UPDATE_THE_APP },
  };
  for (const newest of [false, true]) for (const [kind, { spoil, says }] of Object.entries(kinds)) for (const who of ["a new device", "the other device", "the device that saved it"]) {
    const name = `the ${newest ? "newest" : "older"} file ${kind}, ${who}`;
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    const kdf = newSalt();
    const older = await onTheOldFormat(google, a, kdf, 5, "t1", "o1");
    const newer = await onTheOldFormat(google, a, kdf, 9, "t1", "p1");
    for (const t of [older, newer]) await t.app.store.saveSettings({ vaultCheck: await encryptJson(await deriveKey(PASSWORD, kdf), "pf-vault-check-v1") });
    const file = google.files("F1", "portfolio").find((f) => f.appProperties.version === (newest ? "9" : "5"))!;
    file.body = spoil(file.body);
    const before = contents(google, "F1");
    const t = who === "a new device" ? await joining(google, a, "F1") : newest === (who === "the device that saved it") ? newer : older;
    const had = rows(t);
    const enter = () => said(t, (d) => d.sync.setupVault(PASSWORD));
    if (newest && says === "goes on" && who === "the device that saved it") {
      eq(await said(t, (d) => d.sync.unlock("a typo")), NOT_THIS_DEVICES, `${name}: a wrong password is still called wrong`);
    }
    const first = await enter();
    if (says !== "goes on") {
      eq(first, says, `${name}: it says why the folder isn't upgraded`);
      eq(`${contents(google, "F1") === before}, ${rows(t) === had}`, "true, true", `${name}: …and nothing is changed`);
    } else if (newest && who !== "the device that saved it") {
      // It may hold the only copy of what it had: nobody publishes over it.
      eq(`${first} | ${await enter()}`, `${UPGRADE_STOPPED} | ${UPGRADE_STOPPED}`, `${name}: it says that something is missing, every time`);
      eq(`${contents(google, "F1") === before}, ${rows(t) === had}`, "true, true", `${name}: …and nothing is changed`);
      eq(await said(newer, (d) => d.sync.unlock(PASSWORD)), "", `${name}: on the device that saved it, the password is taken, as it says`);
      eq(await enter(), "", `${name}: …and then here`);
      eq(await holds(google, a, "F1", PASSWORD), "p1,t1", `${name}: …and the folder has what that device has`);
    } else {
      // A new device could not read a file it has never seen, and says so once, as before.
      if (who === "a new device") eq(first, UPGRADE_STOPPED, `${name}: it says that a file couldn't be read`);
      eq(who === "a new device" ? await enter() : first, "", `${name}: the upgrade goes through`);
      eq(rows(t), "p1,t1", `${name}: …with every row that can be read`);
      eq(await holds(google, a, "F1", PASSWORD), "p1,t1", `${name}: …which a new device gets`);
    }
  }
}

section("[BUG-40] a key that opens nothing in the folder is not made its key by Change password");
{
  // The password file is gone, and a new device restores a backup from another folder.
  const { google, a, phone } = await family();
  const stranger = await connected(google, a, "F2", "their password", "x1");
  let theirs!: Uint8Array;
  await inTab(stranger, async () => void (theirs = await stranger.app.sync.exportBackup()));
  google.discard("F1", "portfolio-keyring");
  const before = contents(google, "F1");
  const laptop = await joining(google, a, "F1");
  await inTab(laptop, async () => (await laptop.app.sync.previewBackup(theirs, "their password")).adopt!());
  eq(await said(laptop, (d) => d.sync.changePassword("a password of its own")), OTHER_KEY, "it is refused, and says what to do");
  eq(contents(google, "F1"), before, "…and the folder is exactly as it was");
  cutOff(google.files("F1", "portfolio").at(-1)!);
  eq(await said(phone, (d) => d.sync.changePassword(PASSWORD)), "", "a device whose key opens an older file only can put the password file back");
  eq(google.files("F1", "portfolio-keyring").length, 1, "…and does");
  google.folder("F3", "New", a);
  await pick(laptop, a, "F3");
  eq(await said(laptop, (d) => d.sync.changePassword("a password of its own")), "", "in an empty folder the laptop's key is as good as any");
}

const NO_ROOM = "Your browser has no room left on this device. Free some space, then try again.";
const NO_ROOM_SYNC =
  "Your browser has no room left on this device, so this sync didn't finish. Your changes are saved on this device. " +
  "Free some space, then tap Sync now in Settings. “Download backup” there still works.";

/** The app opened again on `t`, on a disk that takes no write while `disk.full`. */
async function onDisk(google: FakeGoogle, t: Tab): Promise<{ t: Tab; disk: { full: boolean } }> {
  const disk = { full: false };
  const refusing = <T extends object>(target: T): T =>
    new Proxy(target, {
      get: (on, name) => {
        const member = (on as Record<string | symbol, unknown>)[name];
        if (name === "collection") return (which: string) => refusing((member as (w: string) => object).call(on, which));
        if (typeof member !== "function") return member;
        return (...args: unknown[]) =>
          disk.full && ["put", "putMany", "delete", "clear", "batch", "importAll"].includes(String(name))
            ? Promise.reject(new DOMException("disk full", "QuotaExceededError"))
            : (member.apply(on, args) as unknown);
      },
    });
  const { write } = t.keys;
  t.keys.write = (act, after) => (disk.full ? queueMicrotask(() => after(new DOMException("disk full", "QuotaExceededError"))) : write(act, after));
  return { t: await opened(google, { ...t, app: { ...t.app, database: refusing(t.app.database) } }), disk };
}

section("[BUG-100] an import that can be undone isn't uploaded without the note that it left the device");
{
  const importTwo = (t: Tab) =>
    inTab(t, async () => {
      const { store } = t.app;
      const { rows } = toCanonicalTxnRows(parseCsvTable("Date,Note,Amount\n2026-05-01,Rent,-100\n2026-05-02,Food,-50\n"), { date: "Date", note: "Note", amount: "Amount" } as never, { dayFirst: true, mode: "sign", expenseIsNegative: true });
      const { accounts, people, categories, transactions } = store.getState();
      const plan = planTransactionImport(rows, { defaultAccountId: "A1", defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank", accounts, people, categories, transactions });
      return (await store.applyTransactionImport(reviewedPlan(plan, { ...NO_ANSWERS, count: "yes" }), { label: "may.csv" })).batch!.id;
    });
  const count = (t: Tab): number => t.app.store.getState().transactions.length;
  {
    const f = await family();
    const { google, tablet } = f;
    const { t: phone, disk } = await onDisk(google, f.phone);
    const batch = await importTwo(phone);
    const folder = contents(google, "F1");
    disk.full = true;
    eq(await sync(phone), NO_ROOM, "a full disk: Sync now says so");
    eq(saysOf(phone), `error: ${NO_ROOM_SYNC}`, "…and the sync status says what to do");
    eq(contents(google, "F1"), folder, "…and nothing went into the folder");
    let backup = new Uint8Array();
    eq(await said(phone, async (d) => void (backup = await d.sync.exportBackup())), "", "a backup is still made, as it says");
    eq((await tablet.app.sync.previewBackup(backup)).doc.data.transactions?.length, 4, "…with every entry");
    disk.full = false;
    eq(await sync(phone), "", "room again: the sync goes through");
    eq(await mergeLatest(tablet), "", "(the tablet takes the import in,");
    await add(tablet, "t2");
    eq(await sync(tablet), "", "adds an entry, and sends it)");
    eq(count(tablet), 5, "(p1, t1, t2 and the two rows)");
    await inTab(phone, () => phone.app.store.undoImportBatch(batch));
    eq(await mergeLatest(phone), "", "the phone undoes the import, and takes in the tablet's entry");
    eq(rows(phone), "p1,t1,t2", "the undone rows stay away on the phone");
    eq(await mergeLatest(tablet), "", "(the tablet looks again)");
    eq(rows(tablet), "p1,t1,t2", "…and go on the tablet");
  }
  for (const [name, before] of [
    ["nothing was imported", async () => undefined],
    ["the import went up earlier", async (t: Tab) => void (await importTwo(t), await sync(t))],
    ["the import was undone", async (t: Tab) => void (await inTab(t, async () => t.app.store.undoImportBatch(await importTwo(t))))],
  ] as [string, (t: Tab) => Promise<void>][]) {
    const f = await family();
    const { t: phone, disk } = await onDisk(f.google, f.phone);
    await before(phone);
    await add(phone, "p2");
    const folder = contents(f.google, "F1");
    disk.full = true;
    await sync(phone);
    eq(contents(f.google, "F1") === folder, false, `a full disk, and ${name}: the note has nothing to say, and the entry goes up`);
    eq(saysOf(phone), `error: ${NO_ROOM_SYNC}`, `${name}: …and the status says what is wrong here`);
  }
}

const BACKUP_ASKS =
  "This device can't tell whether the key it keeps is the one your password opens, and a backup made with another key couldn't be opened. " +
  "Enter your password, and the backup is made so that it opens. If you have forgotten it, close this and use “Change password” first.";

section("[BUG-62] a backup is only made with the key that the password opens");
{
  /** Download backup, with a password when one is asked for: what it says, or what a new device gets from the file. */
  const backup = async (google: FakeGoogle, t: Tab, typed?: string, opens = PASSWORD): Promise<string> => {
    let file = new Uint8Array();
    const no = await said(t, async (d) => void (file = await d.sync.exportBackup(typed)));
    if (no !== "") return no;
    const own = { keys: keyStore(), memory: memoryStorage() };
    return inTab(own, async () => {
      const { sync } = await device(google);
      return sync.previewBackup(file, opens).then(
        ({ doc }) => (doc.data.transactions as Transaction[]).map((x) => x.id).sort().join(),
        (e: unknown) => `a file nobody can open: ${humanError(e)}`,
      );
    });
  };
  const alone = async (folder: boolean) => {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F2", "Empty", a);
    if (folder) return { google, a, before: await connected(google, a, "F1", PASSWORD, "p1") };
    const own = { keys: keyStore(), memory: memoryStorage() };
    const before = { ...own, app: await inTab(own, () => device(google)) };
    await inTab(before, () => before.app.sync.setupVault(PASSWORD));
    await add(before, "p1");
    return { google, a, before };
  };
  {
    // What v1.1.0 leaves behind when a reset stops half way: another key than the password file's.
    const f = await family();
    f.phone.keys.rows.set("vault", { id: "vault", key: await generateDek() });
    const { t: phone, disk } = await onDisk(f.google, f.phone);
    eq(await backup(f.google, phone), BACKUP_ASKS, "a key nobody vouches for: no file, and the password is asked for");
    eq(await backup(f.google, phone, "typo"), "Incorrect password. That isn't the one this device's backups and sync are protected with.", "a wrong password: no file");
    disk.full = true;
    eq(await backup(f.google, phone, PASSWORD), "p1,t1", "the password: the file opens with it, and has every row, on a full disk too");
    eq(phone.keys.rows.has("name"), false, "…and the wrong key hasn't got the id");
    disk.full = false;
    eq(await backup(f.google, phone), BACKUP_ASKS, "…so the next one asks again");
  }
  for (const folder of [true, false]) {
    const name = folder ? "one device with a folder" : "one device without a folder";
    const { google, before } = await alone(folder);
    asBefore(before);
    const phone = await opened(google, before);
    if (folder) eq(await sync(phone), "", `${name}, the right key, saved by v1.1.0: (a sync goes through)`);
    eq(await backup(google, phone), BACKUP_ASKS, `${name}, the right key, saved by v1.1.0: the first backup asks for the password`);
    eq(await backup(google, phone, PASSWORD), "p1", `${name}: …and is made with it`);
    eq(await backup(google, phone), "p1", `${name}: the next one doesn't ask`);
    eq(await backup(google, await opened(google, phone)), "p1", `${name}: …nor does one after the app was closed`);
  }
  {
    const { google, phone: before } = await family();
    asBefore(before);
    const phone = await opened(google, before);
    eq(await sync(phone), "", "two devices, the right key, saved by v1.1.0: (a sync goes through, which opens the tablet's file)");
    eq(await backup(google, phone), "p1,t1", "…and no backup asks");
  }
  // The password is forgotten. Each step is the one the message before names.
  for (const folder of [true, false]) for (const right of [true, false]) {
    const name = `forgotten, ${folder ? "with" : "without"} a folder, the ${right ? "right" : "wrong"} key`;
    const { google, before } = await alone(folder);
    if (right) asBefore(before);
    else before.keys.rows.set("vault", { id: "vault", key: await generateDek() });
    const phone = await opened(google, before);
    eq(await backup(google, phone), BACKUP_ASKS, `${name}: the backup asks for the password`);
    const no = await said(phone, (d) => d.sync.changePassword("a new password"));
    eq(no, folder && !right ? UNSURE_CHANGE : "", `${name}: Change password ${folder && !right ? "is refused" : "goes through"}`);
    if (no !== "") {
      await lock(phone);
      eq(await said(phone, (d) => d.sync.resetPassword("a new password")), "", `${name}: …and “Forgot your password? Reset it.” goes through`);
    }
    eq(await backup(google, phone, "a new password", "a new password"), "p1", `${name}: the backup is made, and opens with the new password`);
  }
}

const NO_PASSWORD_ANY_MORE =
  "No backup was made: this device has no password any more. It was changed or reset somewhere else, or another folder was picked. " +
  "Set or enter one under Backup password first. A backup made without one isn't protected.";
const BACKUP_ASKS_CHANGED =
  "This device's password was changed after this tab last used it. Enter the current one, and the backup is made with it. " +
  "If you have forgotten it, close this and use “Change password” first.";
const UNLOCK_FIRST = "Unlock with your password first to export an encrypted backup.";

const SECOND = "the second password";
/** One browser with two tabs and a password, and whether it has a folder. */
const twoTabs = async (folder: boolean): Promise<{ google: FakeGoogle; a: GoogleAccount; one: Tab; two: Tab }> => {
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  google.folder("F2", "Empty", a);
  let one: Tab;
  if (folder) one = await connected(google, a, "F1", PASSWORD, "p1");
  else {
    const own = { keys: keyStore(), memory: memoryStorage() };
    one = { ...own, app: await inTab(own, () => device(google)) };
    await inTab(one, () => one.app.sync.setupVault(PASSWORD));
    await add(one, "p1");
  }
  return { google, a, one, two: await opened(google, one) };
};
/** `act` happens in another tab when `t` has just looked at what is stored, before it reads the data. */
const halfway = (t: Tab, act: () => Promise<unknown>): void => {
  const sync = t.app.sync as unknown as { caughtUp: () => Promise<void> };
  const real = sync.caughtUp.bind(t.app.sync);
  let left = 1;
  sync.caughtUp = async () => {
    await real();
    if (left-- > 0) await act();
  };
};

section("[BUG-30] a backup made in a tab that is behind another one: a file that the password on record opens, or none");
{
  /** What a new device gets from the file with this password. */
  const opens = (google: FakeGoogle, file: Uint8Array, password?: string): Promise<string> => {
    const own = { keys: keyStore(), memory: memoryStorage() };
    return inTab(own, async () =>
      (await device(google)).sync.previewBackup(file, password).then(
        ({ doc }) => (doc.data.transactions as Transaction[]).map((x) => x.id).sort().join(),
        () => "doesn't open",
      ),
    );
  };
  /** Download backup in `t`: which password opens the file, or why there is none. */
  const backup = async (google: FakeGoogle, t: Tab, typed?: string): Promise<string> => {
    let file = new Uint8Array();
    const no = await said(t, async (d) => void (file = await d.sync.exportBackup(typed)));
    if (no !== "") return no;
    if ((await opens(google, file)) === "p1") return "a file without a password";
    const by: string[] = [];
    for (const p of [PASSWORD, SECOND, "their password"]) if ((await opens(google, file, p)) === "p1") by.push(p);
    return by.join() || "a file nobody can open";
  };
  /** Another tab puts the password file of another key under the same id on record, as 1.1.0 could give two
   *  keys one id. The browser keeps that key, or still this tab's: a change of password doesn't write it. */
  const otherKeySameId = async (t: Tab, keeps: "that key" | "this tab's key"): Promise<void> => {
    const { store } = t.app;
    const [dek, kdf] = [await generateDek(), newSalt()];
    const wrappedDEK = await wrapDek(await deriveKey(SECOND, kdf), dek);
    if (keeps === "that key") t.keys.rows.set("vault", { ...kept(t), key: dek });
    await store.saveSettings({ vaultKeyring: { ...store.getState().settings.vaultKeyring!, kdf, wrappedDEK } });
  };

  for (const folder of [true, false]) {
    const name = folder ? "with a folder" : "without a folder";
    const change = (t: Tab) => inTab(t, () => t.app.sync.changePassword(SECOND));
    {
      const { google, one, two } = await twoTabs(folder);
      eq(await backup(google, two), PASSWORD, `${name}: (the second tab has the password)`);
      await change(one);
      eq(await backup(google, one), SECOND, `${name}, changed: the tab that changed it makes a file for the new password`);
      eq(await backup(google, one, PASSWORD), NOT_THIS_DEVICES, `${name}: …and none when the old one is handed over, though it knows its key`);
      eq(await backup(google, two), BACKUP_ASKS_CHANGED, `${name}: …the other one asks for it, and says why`);
      eq(await backup(google, two, PASSWORD), NOT_THIS_DEVICES, `${name}: …the old one makes no file`);
      eq(await backup(google, two, SECOND), SECOND, `${name}: …the new one does`);
      eq(await backup(google, two), SECOND, `${name}: …and isn't asked for again`);
    }
    {
      const { google, one, two } = await twoTabs(folder);
      halfway(two, () => one.app.sync.changePassword(SECOND));
      eq(await backup(google, two), BACKUP_ASKS_CHANGED, `${name}, changed while the backup is made: asked for as well`);
      eq(await backup(google, two, SECOND), SECOND, `${name}: …and the new one makes the file`);
    }
    {
      const { google, one, two } = await twoTabs(folder);
      await change(one);
      await lock(one);
      eq(await backup(google, two), BACKUP_ASKS_CHANGED, `${name}, changed and locked in the other tab, and nobody remembers it: asked for`);
      await inTab(two, () => two.app.sync.changePassword("their password"));
      eq(await backup(google, two), "their password", `${name}: …and “Change password” in this tab leads to a file, as the question says`);
    }
    {
      const { google, one, two } = await twoTabs(folder);
      await change(one);
      await lock(two);
      eq(await backup(google, one), SECOND, `${name}, changed here and then locked in the other tab: this tab knows its key and doesn't ask`);
    }
    for (const when of ["before", "while"]) {
      // "New password set" stays open in one tab, and hands over its password at the tap.
      const { google, one, two } = await twoTabs(folder);
      await change(one);
      const third = () => two.app.sync.changePassword("their password");
      if (when === "before") await inTab(two, third);
      else halfway(one, third);
      eq(await backup(google, one, SECOND), NOT_THIS_DEVICES, `${name}, a third password ${when} the backup is made for the second: no file that says otherwise`);
      eq(await backup(google, one), BACKUP_ASKS_CHANGED, `${name}: …and Download backup asks for the third`);
      eq(await backup(google, one, "their password"), "their password", `${name}: …which makes one`);
    }
    for (const keeps of ["that key", "this tab's key"] as const)
      for (const when of ["before", "while"]) {
        const { google, one, two } = await twoTabs(folder);
        const other = () => otherKeySameId(one, keeps);
        if (when === "before") await inTab(one, other);
        else halfway(two, other);
        eq(await backup(google, two), BACKUP_ASKS_CHANGED, `${name}, a password file for another key under the same id, ${when} the backup is made, and the browser keeps ${keeps}: no file nobody can open`);
        for (const tap of ["first", "second"]) eq(await backup(google, two, SECOND), SECOND, `${name}: …its password makes one that opens, the ${tap} time`);
        eq(await backup(google, two), BACKUP_ASKS_CHANGED, `${name}: …and this tab's own key never does`);
      }
    {
      const { google, one, two } = await twoTabs(folder);
      await inTab(one, () => one.app.store.saveSettings({ vaultKeyring: { ...one.app.store.getState().settings.vaultKeyring!, kdf: { salt: "", iterations: 0 } } }));
      eq(await backup(google, two), BACKUP_ASKS_CHANGED, `${name}, a damaged password file on record: no file is made with it`);
    }
    for (const when of ["before", "while"]) {
      const { google, one, two } = await twoTabs(folder);
      const off = () => one.app.store.saveSettings({ vaultKeyring: undefined });
      if (when === "before") await inTab(one, off);
      else halfway(two, off);
      eq(await backup(google, two), NO_PASSWORD_ANY_MORE, `${name}, no password on record any more, ${when} the backup is made: no open file behind the owner's back`);
      eq(status(two).phase, "no-vault", `${name}: …and the screen says so`);
      for (const tap of ["second", "third"]) eq(await backup(google, two, PASSWORD), NO_PASSWORD_ANY_MORE, `${name}: …and never one for a password that was handed over, at the ${tap} tap`);
      eq(await backup(google, two), "a file without a password", `${name}: …so Download backup there makes one`);
    }
    {
      const { google, one, two } = await twoTabs(folder);
      const { database } = two.app;
      const collection = database.collection.bind(database);
      const broken = { yes: false };
      database.collection = ((name: string) => {
        if (broken.yes && name === "settings") throw new DOMException("can't be read", "UnknownError");
        return collection(name);
      }) as typeof database.collection;
      halfway(two, async () => void (broken.yes = true));
      ok(!["", PASSWORD, SECOND].includes(await backup(google, two)), `${name}, the stored password can't be read: no file`);
      broken.yes = false;
      eq(await backup(google, one), PASSWORD, `${name}: …until it can be read again`);
    }
  }
  {
    const { google, a, one, two } = await twoTabs(true);
    google.folder("F3", "Another family", a);
    await connected(google, a, "F3", "their password", "x1");
    halfway(two, async () => {
      // The key first and then the settings, as `adoptKeyring` writes them.
      const theirs = await connected(google, a, "F3", "their password");
      one.keys.rows.set("vault", kept(theirs));
      await one.app.store.saveSettings({ vaultKeyring: theirs.app.store.getState().settings.vaultKeyring });
      Object.defineProperty(globalThis, "indexedDB", { value: two.keys, configurable: true, writable: true });
    });
    eq(await backup(google, two), BACKUP_ASKS_CHANGED, "another folder's password file while the backup is made: this tab's key isn't put beside it");
    eq(await backup(google, two), "their password", "…and the next tap has the right key");
  }
  {
    const google = pretendGoogle();
    const own = { keys: keyStore(), memory: memoryStorage() };
    const one = { ...own, app: await inTab(own, () => device(google)) };
    await add(one, "p1");
    const [two, three, four] = [await opened(google, one), await opened(google, one), await opened(google, one)];
    halfway(four, () => one.app.sync.setupVault(PASSWORD));
    eq(await backup(google, four), PASSWORD, "the first password is set in another tab while the backup is made: the file is protected by it");
    eq(await backup(google, two), PASSWORD, "…and so is one that is made after that");
    await lock(one);
    eq(await backup(google, three), UNLOCK_FIRST, "…and locked there since: no open file");
    eq(status(three).phase, "locked", "…and the tab has the box for the password");
  }
}

const NEW_PASSWORD_HERE =
  "The new password is saved on this device, but Google Drive didn't confirm it for the shared folder. The next sync that goes through puts it there. " +
  "Until then, your other devices may still need the old one. Backup files you downloaded before go on needing it, so download a new one.";

const SET_IN_ANOTHER_TAB = "That password wasn't taken. This browser already has another one, entered in another tab: use that one.";
const PASSWORD_MOVED = "The password was set or changed in another tab just now, so the one you entered here wasn't taken. Try again.";

/** Which passwords open the password file that the device has on record. */
const onRecord = async (google: FakeGoogle, t: Tab): Promise<string> => {
  const file = (await opened(google, t)).app.store.getState().settings.vaultKeyring;
  const by: string[] = [];
  for (const p of [PASSWORD, SECOND, "their password"])
    if (file && (await deriveKey(p, file.kdf).then((key) => unwrapDek(key, file.wrappedDEK)).then(() => true, () => false))) by.push(p);
  return by.join() || "none";
};
const offline = async <T>(act: () => Promise<T>): Promise<T> => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
  try {
    return await act();
  } finally {
    globalThis.fetch = real;
  }
};

section("[BUG-203] a password step in a tab that is behind another one goes by the password on record, and never undoes it");
{
  /** Two tabs with a folder, and no password yet. */
  const unprotected = async (): Promise<{ google: FakeGoogle; a: GoogleAccount; one: Tab; two: Tab }> => {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    const one = await joining(google, a, "F1");
    return { google, a, one, two: await opened(google, one) };
  };
  const change = (t: Tab, to = SECOND): Promise<string> => said(t, (d) => d.sync.changePassword(to));
  const unlock = (t: Tab, p: string): Promise<string> => said(t, (d) => d.sync.unlock(p));

  for (const [name, folder, reach, wrong, open] of [
    ["without a folder", false, <T>(act: () => Promise<T>) => act(), NOT_THIS_DEVICES, "no-folder"],
    ["with a folder that can't be reached", true, offline, NOT_THE_LAST_KNOWN, "ready"],
  ] as const) {
    const { google, one, two } = await twoTabs(folder);
    await lock(two);
    eq(await change(one), "", `${name}: (the password is changed in one tab, and the other one is locked)`);
    eq(await reach(() => unlock(two, PASSWORD)), wrong, `${name}: the locked tab refuses the old password`);
    eq(status(two).phase, "locked", `${name}: …and stays locked`);
    eq(await onRecord(google, two), SECOND, `${name}: …and the new password stays the one on record`);
    eq(await reach(() => unlock(two, SECOND)), "", `${name}: …which opens the tab`);
    eq(status(two).phase, open, `${name}: …and it goes on`);
    eq(await onRecord(google, two), SECOND, `${name}: …with the same password on record`);
  }
  for (const [step, act] of [
    ["Unlock with the old password", (t: Tab) => unlock(t, PASSWORD)],
    ["Reset password", (t: Tab) => said(t, (d) => d.sync.resetPassword("their password"))],
  ] as const) {
    const { google, one, two } = await twoTabs(false);
    await lock(two);
    halfway(two, () => one.app.sync.changePassword(SECOND));
    eq(await act(two), PASSWORD_MOVED, `${step} while the password is changed in the other tab: refused`);
    eq(await onRecord(google, two), SECOND, "…and the new password stays");
  }
  for (const folder of [false, true]) {
    const name = folder ? "with a folder" : "without a folder";
    const { google, a, one, two } = await twoTabs(folder);
    halfway(two, () => one.app.sync.changePassword(SECOND));
    eq(await change(two, "their password"), PASSWORD_MOVED, `${name}, changed in both tabs at once: the second one is told`);
    eq(await onRecord(google, two), SECOND, `${name}: …and the first one stays`);
    eq(await change(two, "their password"), "", `${name}: …until it is changed once more`);
    eq(await onRecord(google, one), "their password", `${name}: …which counts`);
    eq((await opened(google, one)).app.store.getState().settings.vaultKeyring?.version, 3, `${name}: …as the third`);
    if (folder) eq(await holds(google, a, "F1", "their password"), "p1", `${name}: …in the folder too`);
  }
  for (const when of ["before this one sets its own", "before this one saves an entry and then sets its own", "while this one sets its own"]) {
    const google = pretendGoogle();
    const own = { keys: keyStore(), memory: memoryStorage() };
    const one = { ...own, app: await inTab(own, () => device(google)) };
    await add(one, "p1");
    const two = await opened(google, one);
    const first = () => one.app.sync.setupVault(PASSWORD);
    const second = (): Promise<string> => said(two, (d) => d.sync.setupVault(SECOND));
    if (when.startsWith("before")) await inTab(one, first);
    else {
      halfway(two, first);
      eq(await second(), PASSWORD_MOVED, `a first password in another tab ${when}: not set, and told to try again`);
      eq(await onRecord(google, one), PASSWORD, "…and the one from the other tab stays");
    }
    if (when.includes("saves")) await add(two, "p2"); // which brings the other tab's settings into this one's memory
    eq(await second(), SET_IN_ANOTHER_TAB, `a first password in another tab ${when}: told`);
    eq(await onRecord(google, one), PASSWORD, "…and it stays");
    eq(status(two).phase, "no-folder", "…and is in use in this tab too");
    eq(await change(two), "", "…where it can be changed");
    eq(await onRecord(google, one), SECOND, "…as always");
  }
  {
    const { one, two } = await unprotected();
    await inTab(one, () => one.app.sync.setupVault(PASSWORD));
    eq(await unlock(two, SECOND), SET_IN_ANOTHER_TAB, "“I already have one”, after the other tab has set it, with a wrong one: told");
    eq(status(two).phase, "ready", "…and the tab is open with the one from the other tab");
  }
  for (const typed of [PASSWORD, "a slip"]) {
    const { google, a, one, two } = await unprotected();
    await inTab(one, () => one.app.sync.setupVault(PASSWORD));
    const other = await joining(google, a, "F1");
    await unlock(other, PASSWORD);
    await change(other);
    eq(await unlock(two, typed), NOT_THE_FOLDERS, `set in the other tab and then changed on another device, ${typed === PASSWORD ? "with the one from the other tab" : "with a wrong one"}: told of the folder`);
    eq(await unlock(two, SECOND), "", "…whose password is taken");
  }
  for (const typed of [PASSWORD, SECOND]) {
    const { google, a, one, two } = await unprotected();
    await inTab(one, () => one.app.sync.setupVault(PASSWORD));
    await lock(one);
    eq(await said(two, (d) => d.sync.setupVault(typed)), typed === PASSWORD ? "" : SET_IN_ANOTHER_TAB, `with a folder, set and locked in the other tab, ${typed === PASSWORD ? "and this one sets the same: it opens" : "and this one sets another: told"}`);
    eq(status(two).phase, typed === PASSWORD ? "ready" : "locked", "…and the screen goes by that");
    eq(await onRecord(google, two), PASSWORD, "…with the first one on record");
    eq(await holds(google, a, "F1", PASSWORD), "", "…and in the folder");
  }
  /** `act` happens elsewhere when `t` asks Google something, the first time that `at` says so. */
  const during = (t: Tab, at: (request: string) => boolean, act: () => Promise<unknown>): void => {
    const real = globalThis.fetch;
    let left = 1;
    globalThis.fetch = (async (input, init) => {
      if (left > 0 && at(`${init?.method ?? "GET"} ${String(input)}`)) {
        left = 0;
        globalThis.fetch = real;
        await act();
        (globalThis as { indexedDB?: unknown }).indexedDB = t.keys;
        Object.defineProperty(globalThis, "sessionStorage", { value: t.memory, configurable: true });
      }
      return real(input, init);
    }) as typeof fetch;
  };
  /** The look at the folder after this device has put its password file there: the `nth` request to read
   *  (a clean-up of old password files can look as well, and nothing waits for that). */
  const afterUpload = (nth: number): ((request: string) => boolean) => {
    let reads = -1;
    return (request) => {
      if (request.startsWith("POST") && request.includes("/upload/")) reads = 0;
      else if (reads >= 0 && request.startsWith("GET")) reads++;
      return reads === nth;
    };
  };
  for (const typed of [PASSWORD, SECOND]) {
    // The other device's password file is the newer one, for another key.
    const { google, a, one } = await unprotected();
    const other = await joining(google, a, "F1");
    during(one, afterUpload(2), () => inTab(other, () => other.app.sync.resetPassword(PASSWORD)));
    const same = typed === PASSWORD;
    const name = `two devices set ${same ? "the same first password" : "two first passwords"} at once`;
    const told = await said(one, (d) => d.sync.setupVault(typed));
    if (same) eq(told, "", `${name}: both go through`);
    else {
      ok(told.startsWith("This folder was just set up with a different password on another device"), `${name}: the one that was later is told ("${told.slice(0, 40)}…")`);
      eq(await said(one, (d) => d.sync.setupVault("their password")), NOT_THE_FOLDERS, "…and told of the folder, not of another tab, when it types a wrong one after that");
      eq(status(one).phase, "no-vault", "…with the box for it still there");
      eq(await said(one, (d) => d.sync.setupVault(PASSWORD)), "", "…which takes the folder's");
    }
    eq(await onRecord(google, one), PASSWORD, "…and it has the folder's password on record");
    eq(status(one).phase, "ready", "…and is open");
    await add(one, "p1");
    eq(await mergeLatest(one), "", "…and syncs");
    await inTab(other, () => other.app.sync.startupCheck());
    eq(rows(other), "p1", "…with the other device, which can read it");
  }
  {
    const { google, phone, tablet } = await family();
    during(phone, afterUpload(1), () => inTab(tablet, () => tablet.app.sync.changePassword("their password")));
    ok((await change(phone)).startsWith("The password was also changed on another device at the same time"), "two devices change the password at once: the one that was overtaken says so");
    eq(await onRecord(google, phone), "their password", "…and has the other one's on record");
  }
  {
    const { google, a, one, two } = await twoTabs(true);
    const other = await connected(google, a, "F1", PASSWORD);
    await inTab(other, () => other.app.sync.changePassword(SECOND));
    await lock(one);
    await lock(two);
    during(two, (request) => request.startsWith("GET"), () => unlock(one, SECOND));
    eq(await unlock(two, SECOND), "", "both tabs are unlocked at once, with a password that was changed on another device: both open");
    eq(`${status(one).phase}, ${status(two).phase}`, "ready, ready", "…and go on");
  }
}

section("[BUG-212] a restored backup brings back data, and not the password that was in use then");
{
  const made = async (t: Tab): Promise<Uint8Array> => {
    let file = new Uint8Array();
    eq(await said(t, async (d) => void (file = await d.sync.exportBackup())), "", "(a backup is made)");
    return file;
  };
  /** Restore a backup, as Settings does it: the password is asked for when this device's key doesn't open the file. */
  const bring = (t: Tab, file: Uint8Array, password: string): Promise<string> =>
    said(t, async ({ store, sync: s }) => {
      const { doc, adopt } = await s.previewBackup(file).catch(() => s.previewBackup(file, password));
      await (await reviewRestore(store, doc, adopt)).restore();
    });
  /** A backup from elsewhere, with the one row x1. */
  const elsewhere = async (google: FakeGoogle, a: GoogleAccount): Promise<Uint8Array> => {
    google.folder("F3", "Another family", a);
    return made(await connected(google, a, "F3", "their password", "x1"));
  };

  for (const folder of [false, true]) {
    const name = folder ? "with a folder" : "without a folder";
    const { google, a, one } = await twoTabs(folder);
    const old = await made(one);
    await add(one, "p2");
    eq(await said(one, (d) => d.sync.changePassword(SECOND)), "", `${name}: (the password is changed after the backup)`);
    await lock(one);
    eq(await bring(one, old, PASSWORD), "", `${name}: the older backup is restored on the locked device, with the password of then`);
    eq(rows(one), "p1", `${name}: …and its data is there`);
    eq(await onRecord(google, one), SECOND, `${name}: …but the password stays the one of now`);
    eq(status(one).phase, "locked", `${name}: …and the device stays locked`);
    eq(await said(one, (d) => d.sync.unlock(PASSWORD)), folder ? NOT_THE_FOLDERS : NOT_THIS_DEVICES, `${name}: the old password doesn't open it`);
    eq(await said(one, (d) => d.sync.unlock(SECOND)), "", `${name}: …and the one of now does`);
    eq(rows(one), "p1", `${name}: …with the data of the backup`);
    if (!folder) continue;
    eq(await sync(one), "", `${name}: …which the next sync sends`);
    eq(await holds(google, a, "F1", SECOND), "p1", `${name}: …under the password of now`);
  }
  for (const folder of [false, true]) {
    const name = folder ? "offline, with a folder" : "without a folder";
    const reach = folder ? offline : <T>(act: () => Promise<T>) => act();
    const { google, one } = await twoTabs(folder);
    await inTab(one, () => one.app.sync.changePassword(SECOND));
    const now = await made(one);
    const onFile = (): string => JSON.stringify(one.app.store.getState().settings.vaultKeyring);
    const file = onFile();
    await add(one, "p2");
    await lock(one);
    const { store } = one.app;
    const real = store.saveSettings;
    store.saveSettings = async () => {
      throw new DOMException("disk full", "QuotaExceededError");
    };
    eq(await reach(() => bring(one, now, SECOND)), NO_ROOM, `${name}: (when the disk is full in the last step, it says so`);
    eq(`${rows(one)}, ${status(one).phase}`, "p1, locked", `${name}: …with the data restored and the device still locked)`);
    store.saveSettings = real;
    eq(await reach(() => bring(one, now, SECOND)), "", `${name}: a backup with the password of now is restored on the locked device`);
    eq(status(one).phase, folder ? "ready" : "no-folder", `${name}: …which that password unlocks as well`);
    eq(onFile(), file, `${name}: …with the same password file, also in its version`);
    eq(await onRecord(google, one), SECOND, `${name}: (that is the password of now)`);
  }
  for (const folder of [false, true]) for (const state of ["locked", "open"]) {
    const name = `${folder ? "with a folder" : "without a folder"}, ${state}`;
    const { google, a, one } = await twoTabs(folder);
    const theirs = await elsewhere(google, a);
    if (state === "locked") await lock(one);
    const before = status(one).phase;
    eq(await bring(one, theirs, "their password"), "", `${name}: a backup from elsewhere, with a password of its own, is restored`);
    eq(rows(one), "x1", `${name}: …with its data`);
    eq(await onRecord(google, one), PASSWORD, `${name}: …and this device keeps its own password`);
    eq(status(one).phase, before, `${name}: …and is as open as it was`);
    if (state === "locked") eq(await said(one, (d) => d.sync.unlock(PASSWORD)), "", `${name}: …which opens it`);
    eq(await made(one).then((file) => bring(one, file, PASSWORD)), "", `${name}: …and its backups`);
    if (!folder) continue;
    eq(await sync(one), "", `${name}: the next sync goes through`);
    eq(await holds(google, a, "F1", PASSWORD), "x1", `${name}: …under the folder's password`);
  }
  {
    // A reset makes a new key, so a backup from before it asks for its password on an open device too.
    const { google, one } = await twoTabs(false);
    const old = await made(one);
    await lock(one);
    eq(await said(one, (d) => d.sync.resetPassword(SECOND)), "", "(a forgotten password is reset after the backup)");
    eq(await bring(one, old, PASSWORD), "", "a backup from before a reset is restored on the open device");
    eq(await onRecord(google, one), SECOND, "…and the password stays the one from the reset");
    eq(status(one).phase, "no-folder", "…and the device stays open");
  }
  for (const how of ["without a folder", "with a folder", "offline, with a folder"]) for (const typed of ["their password", PASSWORD]) {
    // A device that was not unlocked since there are password files: what it has on record is how its password makes a key.
    const name = `from before password files, ${how}, a backup with ${typed === PASSWORD ? "the same password" : "another password"}`;
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    google.folder("F1", "Family", a);
    google.folder("F3", "Another family", a);
    const file = await made(await connected(google, a, "F3", typed, "x1"));
    const own = { keys: keyStore(), memory: memoryStorage() };
    const kdf = newSalt();
    const before = how === "without a folder" ? { ...own, app: await inTab(own, () => device(google)) } : await onTheOldFormat(google, a, kdf, 5, "p1");
    const vaultCheck = await encryptJson(await deriveKey(PASSWORD, kdf), "pf-vault-check-v1");
    await inTab(before, () => before.app.store.saveSettings({ vaultKdf: kdf, vaultCheck }));
    const t = await opened(google, before);
    eq(status(t).phase, "locked", `${name}: (it is locked)`);
    eq(await (how.startsWith("offline") ? offline : <T>(act: () => Promise<T>) => act())(() => bring(t, file, typed)), "", `${name}: restored`);
    eq(await said(t, (d) => d.sync.unlock(PASSWORD)), "", `${name}: …and its own password opens it`);
    eq(rows(t), "x1", `${name}: …with the data of the backup`);
    eq(await onRecord(google, t), PASSWORD, `${name}: …and is the one on record`);
    if (how === "without a folder") continue;
    eq(await sync(t), "", `${name}: the next sync goes through`);
    eq(await holds(google, a, "F1", PASSWORD), "x1", `${name}: …under the folder's password`);
  }
  {
    const { google, one } = await twoTabs(false);
    const file = await made(one);
    const own = { keys: keyStore(), memory: memoryStorage() };
    const fresh = { ...own, app: await inTab(own, () => device(google)) };
    eq(await bring(fresh, file, PASSWORD), "", "a new device, without a password");
    eq(await onRecord(google, fresh), PASSWORD, "…takes the one of the backup, as before");
    eq(status(fresh).phase, "no-folder", "…and is open");
  }
}

section("[BUG-60] Change password says where the new password is when Google doesn't answer");
{
  const NETWORK = "Couldn't reach the network just now: check your connection and try again.";
  const upload = (r: string): boolean => r.startsWith("POST") && r.includes("/upload/");
  let uploaded = false;
  const cases: [string, (r: string) => boolean, boolean, string][] = [
    ["the upload fails", upload, false, NEW_PASSWORD_HERE],
    ["the upload lands and its answer is lost", upload, true, NEW_PASSWORD_HERE],
    ["the look after the upload fails", (r) => uploaded && r.startsWith("GET"), false, NEW_PASSWORD_HERE],
    ["the first look fails", (r) => r.startsWith("GET"), false, NETWORK],
  ];
  for (const [name, breaks, lands, says] of cases) {
    const { google, a, phone } = await family();
    uploaded = false;
    const real = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      const r = `${init?.method ?? "GET"} ${String(input)}`;
      const broken = breaks(r);
      if (!broken || lands) {
        const res = await real(input, init);
        uploaded ||= upload(r);
        if (!broken) return res;
      }
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    eq(await said(phone, (d) => d.sync.changePassword("a new password")), says, `${name}: what it says`);
    globalThis.fetch = real;
    const saved = says === NEW_PASSWORD_HERE;
    await lock(phone);
    // Offline, so the device goes by its own record.
    globalThis.fetch = (async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    eq(await said(phone, (d) => d.sync.unlock(saved ? "a new password" : PASSWORD)), "", `${name}: the ${saved ? "new" : "old"} password is the one on this device`);
    globalThis.fetch = real;
    eq(await sync(phone), "", `${name}: the next sync goes through`);
    eq(await holds(google, a, "F1", saved ? "a new password" : PASSWORD), "p1,t1", `${name}: …and the ${saved ? "new" : "old"} password opens the folder`);
  }
}

// A device writes three things of its own: its settings, its data, and the key the browser keeps.
// Below, each of those writes, in every step that has to do with the password or the folder, fails
// (a full disk), or is the last thing the app does before it is closed.

/** The writes of one device, counted. The one numbered `at` goes wrong. */
class OwnWrites {
  count = 0;
  at = Infinity;
  how: "fails" | "fails, opened again" | "is the last" = "fails";
  what = "";
  private closed = (): void => {};
  /** Settles when the app is closed: nothing it was doing goes on. */
  readonly gone = new Promise<string>((r) => (this.closed = () => r("(closed)")));
  private over = false;

  /** Do one write, unless it is the one that fails; then `after`, unless the app is gone by then. */
  next(what: string, write: () => Promise<void> | void, after: (failed?: Error) => void): void {
    if (this.over) return;
    const hit = ++this.count === this.at;
    if (hit) this.what = what;
    if (hit && this.how !== "is the last") return queueMicrotask(() => after(new DOMException("disk full", "QuotaExceededError")));
    this.over = hit;
    void Promise.resolve(write()).then(() => (hit ? this.closed() : after()));
  }

  /** The device's database, with its writes counted. */
  database(real: StorageAdapter): StorageAdapter {
    const over = (target: object, writes: string[], what: string): never =>
      new Proxy(target, {
        get: (on, name) => {
          const member = (on as Record<string | symbol, (...args: unknown[]) => Promise<void>>)[name].bind(on);
          if (!writes.includes(String(name))) return member;
          return (...args: unknown[]) =>
            new Promise<void>((yes, no) => this.next(what, () => member(...args), (failed) => (failed ? no(failed) : yes())));
        },
      }) as never;
    const counted = over(real, ["batch", "importAll"], "the data") as StorageAdapter;
    return new Proxy(counted, {
      get: (on, name) =>
        name === "collection" ? (which: string) => over(real.collection(which), ["put", "putMany", "delete", "clear"], which) : on[name as keyof StorageAdapter],
    });
  }
}

/** One step on the phone. `knows`: the passwords its person remembers, the likeliest first. `has`:
 *  the rows everybody ends up with. */
interface Step {
  before?: (f: Family) => Promise<void>;
  act: (d: Device, f: Family) => Promise<void>;
  knows: string[];
  has: string;
  folder?: string;
}
type Family = Awaited<ReturnType<typeof family>> & { mine: Uint8Array; theirs: Uint8Array };

const lockPhone = async (f: Family): Promise<void> => void (await lock(f.phone));
const editPhone = (f: Family): Promise<void> => add(f.phone, "p2");
/** Restore a backup, as Settings does it. */
async function restore(d: Device, backup: Uint8Array, password: string): Promise<void> {
  const { doc, adopt } = await d.sync.previewBackup(backup).catch(() => d.sync.previewBackup(backup, password));
  await (await reviewRestore(d.store, doc, adopt)).restore();
  await d.sync.syncNow();
}
const NEW = "a new password";
const STEPS: Record<string, Step> = {
  "the first set-up": { act: async (d) => (await d.sync.setupVault(PASSWORD), d.sync.syncNow()), knows: [PASSWORD], has: "p1", folder: "F3" },
  unlock: { before: async (f) => (await editPhone(f), lockPhone(f)), act: async (d) => (await d.sync.unlock(PASSWORD), d.sync.syncNow()), knows: [PASSWORD], has: "p1,p2,t1" },
  "a reset": { before: lockPhone, act: (d) => d.sync.resetPassword(NEW), knows: [NEW], has: "p1,t1" },
  "a reset with an unsent edit": { before: async (f) => (await editPhone(f), lockPhone(f)), act: (d) => d.sync.resetPassword(NEW), knows: [NEW], has: "p1,p2,t1" },
  "Change password": { act: (d) => d.sync.changePassword(NEW), knows: [NEW, PASSWORD], has: "p1,t1" },
  "a restore of its own backup": { act: (d, f) => restore(d, f.mine, PASSWORD), knows: [PASSWORD], has: "p1,t1" },
  "a restore of another folder's backup": { act: (d, f) => restore(d, f.theirs, "their password"), knows: [PASSWORD], has: "x1" },
  "the same, locked": { before: lockPhone, act: (d, f) => restore(d, f.theirs, "their password"), knows: [PASSWORD], has: "x1" },
  "Require password again": { before: editPhone, act: async (d) => (await d.sync.lock(), await d.sync.unlock(PASSWORD), d.sync.syncNow()), knows: [PASSWORD], has: "p1,p2,t1" },
  "Re-pick folder, an empty one": { act: async (d) => (d.picker.picks("F3"), await d.sync.connectFolder(API_KEY), d.sync.syncNow()), knows: [PASSWORD], has: "p1,t1", folder: "F3" },
  "Re-pick folder, another's": {
    act: async (d) => (d.picker.picks("F2"), await d.sync.connectFolder(API_KEY), await d.sync.unlock("their password"), d.sync.syncNow()),
    knows: ["their password"], has: "p1,t1,x1", folder: "F2",
  },
  "a sync": { before: editPhone, act: (d) => d.sync.syncNow(), knows: [PASSWORD], has: "p1,p2,t1" },
  "a merge": {
    before: async (f) => (await editPhone(f), await add(f.tablet, "t2"), void (await sync(f.tablet))),
    act: async ({ sync: s }) => {
      const remote = await s.checkRemote();
      await s.commitMerge(await s.previewMerge(remote!.doc, remote!.fileId), {});
      await s.syncNow();
    },
    knows: [PASSWORD], has: "p1,p2,t1,t2",
  },
};

/** The app opened on `t` as it starts: it compares the password file, then looks at the folder. */
async function startedOn(google: FakeGoogle, t: Tab): Promise<Tab> {
  const again = await opened(google, t);
  await inTab(again, () => again.app.sync.reconcileVaultWithFolder());
  await inTab(again, () => again.app.sync.startupCheck());
  return again;
}

/** Do what the screen of `t` says, until it says that all is well. False when it never does. */
async function follow(t: Tab, knows: string[]): Promise<boolean> {
  for (let i = 0; i < 9; i++) {
    const { phase } = status(t);
    if (phase === "locked" || phase === "no-vault") {
      let taken = false;
      for (const password of knows) taken ||= (await said(t, (d) => d.sync.setupVault(password))) === "";
      if (!taken && (await said(t, (d) => d.sync.resetPassword(knows[0]!))) !== "") return false; // "Forgot your password?"
      await inTab(t, () => t.app.sync.startupCheck());
      continue;
    }
    await sync(t);
    const { message = "", lastCheck } = status(t);
    if (message === UNSURE) await lock(t);
    else if (message.includes("Tap Pull latest") || (lastCheck && "behind" in lastCheck && lastCheck.behind > 0)) await mergeLatest(t);
    else if (/^(synced v|nothing to sync)/.test(message)) return true;
    else if (!message.startsWith("Couldn't sync just now") && message !== NO_ROOM_SYNC && status(t).phase === "error") return false;
  }
  return false;
}

/** The snapshots in a folder that the password in its newest password file doesn't open. */
async function sealedWithAnother(google: FakeGoogle, folder: string, passwords: string[]): Promise<string[]> {
  const files = google.files(folder, "portfolio-keyring").sort((x, y) => Number(y.appProperties.version) - Number(x.appProperties.version));
  const file = parseKeyring(files[0]!.body);
  let key: CryptoKey | null = null;
  for (const p of passwords) key ??= await unwrapDek(await deriveKey(p, file.kdf), file.wrappedDEK).catch(() => null);
  const out: string[] = [];
  for (const f of google.files(folder, "portfolio")) {
    if (!key || !(await createDekCodec(key).decode(f.body).then(() => true, () => false))) out.push(`${f.id} v${f.appProperties.version}`);
  }
  return out;
}

turns = 1; // some 15,000 steps follow
section("[BUG-37, 62] whichever write on the device goes wrong, in whichever step, nothing is lost and nobody is stuck");
for (const [name, step] of Object.entries(STEPS)) for (const saved of ["by this version", "by v1.1.0"]) {
  // Without a key in the browser when the step begins, who saved it makes no difference.
  if (saved === "by v1.1.0" && (step.before === lockPhone || step.knows[0] === NEW && step.before || name === "unlock" || name === "the first set-up")) continue;
  /** The step on a device whose `at`-th write goes wrong; how many writes it made, and what is wrong after. */
  const run = async (at: number, how: OwnWrites["how"]): Promise<{ count: number; what: string; wrong: string[] }> => {
    const f = { ...(await family()), mine: new Uint8Array(), theirs: new Uint8Array() };
    const { google, a } = f;
    google.folder("F3", "New", a);
    const stranger = await connected(google, a, "F2", "their password", "x1");
    await inTab(stranger, async () => void (f.theirs = await stranger.app.sync.exportBackup()));
    await inTab(f.phone, async () => void (f.mine = await f.phone.app.sync.exportBackup()));
    if (name === "the first set-up") {
      f.phone = await joining(google, a, "F3");
      await add(f.phone, "p1");
    }
    await step.before?.(f);
    if (saved === "by v1.1.0") asBefore(f.phone);

    const writes = new OwnWrites();
    writes.how = how;
    const { database } = f.phone.app;
    const plain = f.phone.keys.write;
    const old = google.files("F1", "portfolio").map((x) => `${x.id} v${x.appProperties.version}`);
    const phone = { ...f.phone, app: await inTab(f.phone, () => openAgain(google, { ...f.phone.app, database: writes.database(database) })) };
    phone.app.window.signsIn(a);
    writes.count = 0;
    writes.at = at;
    phone.keys.write = (act, after) => writes.next("the key", act, after);
    await Promise.race([said(phone, (d) => step.act(d, f)), writes.gone]);
    phone.keys.write = plain;
    writes.at = Infinity;

    const wrong: string[] = [];
    let again = how === "fails" ? phone : await startedOn(google, { ...phone, app: { ...phone.app, database } });
    const folder = again.app.store.getState().settings.drive?.folderId ?? "none"; // the pick itself may have failed
    // A step whose very first write failed has not begun, and said so.
    const has = folder !== (step.folder ?? "F1") || (writes.what === "the data" && how !== "is the last" && step.has === "x1") ? "p1,t1" : step.has;
    if (!(await follow(again, step.knows))) wrong.push(`the phone ends with "${saysOf(again)}"`);
    // Before anybody else does anything: the phone says that all is well, so it is.
    const passwords = [...step.knows, PASSWORD];
    let laptop = await joining(google, a, folder);
    if (!(await follow(laptop, passwords)) || rows(laptop) !== rows(again)) wrong.push(`the phone says all is well, a new device has ${rows(laptop)}`);
    if (folder === "F1") {
      let tablet = await startedOn(google, f.tablet);
      if (!(await follow(tablet, passwords))) wrong.push(`the tablet ends with "${saysOf(tablet)}"`);
      again = await startedOn(google, again);
      await follow(again, passwords);
      tablet = await startedOn(google, tablet);
      if (rows(tablet) !== has) wrong.push(`the tablet has ${rows(tablet)}`);
    }
    if (rows(again) !== has) wrong.push(`the phone has ${rows(again)}`);
    laptop = await joining(google, a, folder);
    await follow(laptop, passwords);
    if (rows(laptop) !== has) wrong.push(`a new device has ${rows(laptop)}`);
    const sealed = (await sealedWithAnother(google, folder, passwords)).filter((x) => !old.includes(x));
    if (sealed.length > 0) wrong.push(`sealed with another key: ${sealed.join()}`);
    return { count: writes.count, what: writes.what, wrong };
  };
  const { count, wrong: none } = await run(Infinity, "fails");
  eq(none.join("; "), "", `${name}, the key saved ${saved}: (nothing goes wrong)`);
  for (let at = 1; at <= count; at++) for (const how of ["fails", "fails, opened again", "is the last"] as const) {
    const { what, wrong } = await run(at, how);
    eq(wrong.join("; "), "", `${name}, the key saved ${saved}: write ${at} (${what}) ${how}`);
  }
}

subtle.deriveKey = slowly;
done();
