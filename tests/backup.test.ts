// End-to-end backup/restore round-trip tests. These guard the single most
// safety-critical promise the app makes: "with the right password, a backup
// file always restores to exactly the data you had — and a wrong password or a
// corrupted file fails loudly rather than restoring garbage."
//
// They exercise the WHOLE pipeline the UI uses, not just the pieces:
//   store(real data) → exportDocument → codec.encode (.pfdb bytes)
//   → [fresh device] derive key from the file's OWN header → codec.decode
//   → applyDocument → exportDocument → assert byte-identical.
//
// Runs against the in-memory adapter (Node has no IndexedDB), which mirrors the
// IndexedDB adapter's import/export semantics; the IndexedDB adapter itself runs over a pretend
// IndexedDB for the writes that fail. WebCrypto is real (Node 18+).

import { openIndexedDB } from "../src/lib/storage/indexeddb-adapter";
import type { Entity, StorageAdapter } from "../src/lib/storage/types";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { isAutopayTransaction } from "../src/features/portfolio/domain/autopay";
import { accountBalances } from "../src/features/portfolio/domain/networth";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { newSalt, deriveKey } from "../src/lib/crypto/vault";
import { createEncryptedCodec, createPlainCodec } from "../src/lib/crypto/codec";
import type { AppSettings, SnapshotDoc } from "../src/features/portfolio/model/types";
import { readDocument, UnusableFileError } from "../src/features/portfolio/model/read-document";
import { SyncController } from "../src/features/portfolio/state/sync-controller";
import { reviewRestore } from "../src/features/portfolio/ui/restore-review";
import { humanError } from "../src/features/portfolio/ui/sync-readings";
import { device, pretendGoogle } from "./_fake-google";
import { pretendIndexedDb } from "./_fake-indexeddb";
import { done, eq, ok, section } from "./_harness";

// The collections a snapshot actually carries (settings + fxRates are
// device-local and intentionally stripped from backups). Canonicalise by
// sorting each collection by id so the compare is order-independent.
const SYNCED = ["people", "accounts", "categories", "transactions", "holdings", "holdingEvents"];
const canon = (data: Record<string, unknown[]>): string => {
  const out: Record<string, unknown[]> = {};
  for (const k of SYNCED) {
    const rows = [...((data[k] as Array<{ id: string }>) ?? [])];
    rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    out[k] = rows;
  }
  return JSON.stringify(out);
};

// A deliberately messy but realistic dataset: multiple currencies, an archived
// row, a transfer, optional fields present and absent, a high-precision unit
// count, and a note with unicode + quotes + backslashes (the classic
// serialisation tripwires).
async function seed(): Promise<PortfolioStore> {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Priya ₹" });
  await store.savePerson({ id: "p2", name: "Family 👪" });
  await store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  await store.saveAccount({ id: "A2", name: "Schwab", type: "brokerage", currency: "USD", personId: "shared" });
  await store.saveAccount({ id: "A3", name: "Loan", type: "liability", currency: "INR", personId: "p1", archived: true, openingBalance: 2500.5, openingInFavour: true });
  await store.saveCategory({ id: "food", name: "Food & Groceries", kind: "expense" });
  await store.saveCategory({ id: "groc", name: "Groceries", kind: "expense", parentId: "food" });
  await store.saveTransaction({
    id: "t1", date: "2026-01-15", type: "expense", accountId: "A1", personId: "p1",
    amount: 1234.56, currency: "INR", categoryId: "groc", note: 'lunch — café ☕ "quoted", \\backslash\\', updatedAt: "",
  });
  await store.saveTransaction({
    id: "t2", date: "2026-02-01", type: "transfer", accountId: "A2", personId: "shared",
    amount: 1000, currency: "USD", transferToAccountId: "A1", updatedAt: "",
  });
  await store.saveHolding({
    id: "H1", name: "VWRA ETF", personId: "shared", accountId: "A2",
    assetClass: "equity", currency: "USD", incomeMode: "accumulating",
  });
  await store.saveHoldingEvent({ id: "e1", holdingId: "H1", date: "2025-01-01", type: "opening", units: 10, amount: 5000 });
  await store.saveHoldingEvent({ id: "e2", holdingId: "H1", date: "2025-06-01", type: "buy", units: 0.123456789, price: 520.5, fee: 1.99 });
  await store.saveHoldingEvent({ id: "e3", holdingId: "H1", date: "2026-03-01", type: "dividend", amount: 12.34 });
  await store.saveHoldingEvent({ id: "e4", holdingId: "H1", date: "2026-06-28", type: "valuation", amount: 9999.99 });
  return store;
}

// ---------------------------------------------------------------------------
section("[backup] encrypted backup → fresh-device restore is lossless");
{
  const doc = await (await seed()).exportDocument();

  const kdf = newSalt();
  const bytes = await createEncryptedCodec<SnapshotDoc>(await deriveKey("correct horse battery staple", kdf), kdf).encode(doc);

  // Disaster recovery on a clean browser: no open vault, so we must derive the
  // key from the salt the FILE carries in its own cleartext header.
  const header = JSON.parse(new TextDecoder().decode(bytes)) as { kdf: { salt: string; iterations: number } };
  ok(header.kdf?.salt === kdf.salt, "file carries its own KDF salt in the cleartext header");
  const restored = await createEncryptedCodec<SnapshotDoc>(
    await deriveKey("correct horse battery staple", header.kdf),
    header.kdf,
  ).decode(bytes);

  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await fresh.applyDocument(restored, { dirty: true });
  const reexported = await fresh.exportDocument();

  ok(canon(doc.data) === canon(reexported.data), "restored portfolio data is byte-identical to the original");
  const ev = (reexported.data.holdingEvents as Array<{ id: string; units?: number }>).find((e) => e.id === "e2");
  ok(ev?.units === 0.123456789, "fractional units preserved to full precision");
  const tx = (reexported.data.transactions as Array<{ id: string; note?: string }>).find((t) => t.id === "t1");
  ok(tx?.note === 'lunch — café ☕ "quoted", \\backslash\\', "unicode + quotes + backslashes in note preserved exactly");
}

section("[backup] plaintext backup (no password) round-trips identically");
{
  const doc = await (await seed()).exportDocument();
  const bytes = await createPlainCodec<SnapshotDoc>().encode(doc);
  const restored = await createPlainCodec<SnapshotDoc>().decode(bytes);
  const fresh = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await fresh.applyDocument(restored, { dirty: true });
  ok(canon(doc.data) === canon((await fresh.exportDocument()).data), "plaintext restore is byte-identical");
}

section("[backup] wrong password fails loudly (never restores garbage)");
{
  const doc = await (await seed()).exportDocument();
  const kdf = newSalt();
  const bytes = await createEncryptedCodec<SnapshotDoc>(await deriveKey("right-pass", kdf), kdf).encode(doc);
  let threw = false;
  try {
    await createEncryptedCodec<SnapshotDoc>(await deriveKey("wrong-pass", kdf), kdf).decode(bytes);
  } catch {
    threw = true;
  }
  ok(threw, "wrong password throws (AES-GCM auth tag rejects it) instead of returning corrupt data");
}

section("[backup] a corrupted/tampered file is detected, not silently restored");
{
  const doc = await (await seed()).exportDocument();
  const kdf = newSalt();
  const key = await deriveKey("pass", kdf);
  const bytes = await createEncryptedCodec<SnapshotDoc>(key, kdf).encode(doc);
  // Flip one character of the base64 ciphertext.
  const obj = JSON.parse(new TextDecoder().decode(bytes)) as { ciphertext: string };
  const c = obj.ciphertext;
  obj.ciphertext = c.slice(0, -2) + (c.slice(-2, -1) === "A" ? "B" : "A") + c.slice(-1);
  const tampered = new TextEncoder().encode(JSON.stringify(obj));
  let threw = false;
  try {
    await createEncryptedCodec<SnapshotDoc>(key, kdf).decode(tampered);
  } catch {
    threw = true;
  }
  ok(threw, "a single flipped ciphertext byte makes decrypt throw — the format is self-verifying");
}

section("[backup] restore REPLACES local data — no stale rows survive");
{
  const doc = await (await seed()).exportDocument();
  // A target device already holding DIFFERENT data; restoring must not merge.
  const target = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await target.savePerson({ id: "zzz", name: "stale-should-be-gone" });
  await target.saveAccount({ id: "ZZ", name: "stale", type: "cash", currency: "USD", personId: "shared" });
  await target.applyDocument(doc, { dirty: true });
  const after = await target.exportDocument();
  const peopleIds = (after.data.people as Array<{ id: string }>).map((p) => p.id);
  ok(!peopleIds.includes("zzz"), "pre-existing 'zzz' person was cleared by the replace");
  ok(canon(doc.data) === canon(after.data), "target now exactly equals the restored backup");
}

// ---------------------------------------------------------------------------
// Files that are damaged, or not for this app (BUG-19, BUG-29, BUG-73)
// ---------------------------------------------------------------------------

/** What a person is told when `work` fails, or "(nothing)". */
const told = async (work: () => Promise<unknown>): Promise<string> => work().then(() => "(nothing)", (e: unknown) => humanError(e));
const idsIn = async (db: StorageAdapter, name: string): Promise<string> => (await db.collection(name).getAll()).map((r) => r.id).sort().join(",");
const bytesOf = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));
const jsonOf = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
const spending = (id: unknown): Record<string, unknown> => ({
  id, date: "2026-03-01", type: "expense", accountId: "A1", personId: "p1", amount: 40, currency: "INR", updatedAt: "",
});

const TWO_STORES = { version: 1, collections: [{ name: "people" }, { name: "transactions" }] };
/** What a damaged collection can look like, each of which a browser refuses. */
const REFUSED: [string, unknown][] = [
  ["a record without an id after a good one", [{ id: "new" }, { amount: 5 }]],
  ["a bare text in place of a record", [{ id: "new" }, "text"]],
  ["null in place of a record", [{ id: "new" }, null]],
  ["null in place of the list", null],
  ["an object in place of the list", { id: "new" }],
  ["a text in place of the list", "text"],
];
for (const [which, open] of [
  ["browser's", () => openIndexedDB("probe", TWO_STORES)],
  ["tests'", async () => createMemoryStorage(TWO_STORES)],
] as [string, () => Promise<StorageAdapter>][]) {
  section(`[storage] a write that fails half way leaves the ${which} database as it was (BUG-19)`);
  (globalThis as { indexedDB?: unknown }).indexedDB = pretendIndexedDb();
  const db = await open();
  await db.importAll({ people: [{ id: "old" }], transactions: [{ id: "t1" }, { id: "t2" }] }, "replace");
  const held = async (): Promise<string> => `${await idsIn(db, "people")} | ${await idsIn(db, "transactions")}`;
  eq(await held(), "old | t1,t2", "a sound file is written");
  for (const [what, rows] of REFUSED) {
    let failed = false;
    await db.importAll({ people: [{ id: "new" }], transactions: rows as Entity[] }, "replace").catch(() => (failed = true));
    eq(`${failed} ${await held()}`, "true old | t1,t2", `a replace with ${what} fails, and clears nothing`);
  }
  let failed = false;
  await db
    .batch([{ collection: "people", op: "delete", id: "old" }, { collection: "transactions", op: "put", value: { amount: 5 } as unknown as Entity }])
    .catch(() => (failed = true));
  eq(`${failed} ${await held()}`, "true old | t1,t2", "a batch with a record without an id fails, and deletes nothing");
  failed = false;
  await db.collection("people").putMany([{ id: "new" }, {} as Entity]).catch(() => (failed = true));
  eq(`${failed} ${await held()}`, "true old | t1,t2", "so do many records at once: the good one before it isn't kept");
  await db.importAll({ people: [{ id: "new" }] }, "replace");
  eq(await held(), "new | ", "and the next sound file is written as ever");
}

section("[storage] the tests' database takes the ids a browser takes");
{
  const db = createMemoryStorage(TWO_STORES);
  const put = (id: unknown): Promise<string> => db.collection("people").put({ id } as Entity).then(() => "stored", () => "refused");
  eq(`${await put("5")} ${await put(5)} ${await put(NaN)} ${await put(null)}`, "stored stored refused refused", "text and numbers are ids, nothing else is");
  eq((await db.collection("people").getAll()).length, 2, "…and 5 is another record than \"5\"");
}

/** A device with one person ("old"), and what it holds and at which version. */
async function holding(): Promise<{ store: PortfolioStore; sync: SyncController; held: () => Promise<string> }> {
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  await store.savePerson({ id: "old", name: "Old" });
  const held = async (): Promise<string> => {
    const { localVersion, lastSyncedVersion } = await store.persistedSyncState();
    return `${await idsIn(adapter, "people")} | ${await idsIn(adapter, "transactions")} | ${localVersion}/${lastSyncedVersion}`;
  };
  return { store, sync: new SyncController(store), held };
}
/** Restore a picked file the way Settings does: the check, the list of changes, the write. */
async function restoreInto(d: { store: PortfolioStore; sync: SyncController }, bytes: Uint8Array, password?: string): Promise<void> {
  const { doc, adopt } = await d.sync.previewBackup(bytes, password);
  await (await reviewRestore(d.store, doc, adopt)).restore();
}
/** A backup without a password as v1.1.0 writes one, holding p1 and t1 at version 7, with `over`
 *  put over the document and `data` over its collections. */
const backupFile = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: "pfdb-plain-v1",
  data: {
    schemaVersion: 3,
    version: 7,
    data: { people: [{ id: "p1", name: "Asha" }], accounts: [], categories: [], transactions: [spending("t1")], holdings: [], holdingEvents: [], ...data },
    ...over,
  },
});

const NOTHING_CHANGED = "so nothing on this device was changed: try another copy of the file, or an older backup.";
const NO_VERSION = `This backup has no usable version number, ${NOTHING_CHANGED}`;
const DAMAGED = `This backup has damaged records in it, ${NOTHING_CHANGED}`;
const NOT_A_BACKUP = `This file is damaged, or it isn't a backup from this app, ${NOTHING_CHANGED}`;
const NEWER =
  "This backup was made by a newer version of the app, so nothing on this device was changed: update the app on this device first (close it and open it again), then restore the backup.";

section("[backup] a file that can't be used is refused in one sentence, before anything is shown or written (BUG-29)");
{
  const refused: [string, unknown, string][] = [
    ["no version", backupFile({ version: undefined }), NO_VERSION],
    ["a word for a version", backupFile({ version: "abc" }), NO_VERSION],
    ["an empty text for a version", backupFile({ version: "" }), NO_VERSION],
    ["true for a version", backupFile({ version: true }), NO_VERSION],
    ["schema version 5, one above this app's", backupFile({ schemaVersion: 5 }), NEWER],
    ["schema version 5 and no version", backupFile({ schemaVersion: 5, version: undefined }), NEWER],
    ["rows in a collection this app doesn't know", backupFile({}, { budgets: [{ id: "b1" }] }), NEWER],
    ["null for a collection", backupFile({}, { transactions: null }), DAMAGED],
    ["an object for a collection", backupFile({}, { transactions: {} }), DAMAGED],
    ["an empty text for a collection", backupFile({}, { transactions: "" }), DAMAGED],
    ["a record without an id", backupFile({}, { transactions: [spending("t1"), { amount: 5 }] }), DAMAGED],
    // The app reads these ids as text: with a number the screen stays blank.
    ["an entry with a number for an id", backupFile({}, { transactions: [spending(5)] }), DAMAGED],
    ["a holding's event with a number for an id", backupFile({}, { holdingEvents: [{ id: 5, holdingId: "h1", type: "buy", date: "2026-01-05" }] }), DAMAGED],
    ["two people with the number 5 for an id", backupFile({}, { people: [{ id: 5, name: "Asha" }, { id: 5, name: "Ravi" }] }), DAMAGED],
    ["an endless number for an id", JSON.stringify(backupFile({}, { people: [{ id: 5, name: "Asha" }] })).replace('"id":5', '"id":1e999'), DAMAGED],
    ["a bare text for a record", backupFile({}, { transactions: ["t1"] }), DAMAGED],
    ["null for a record", backupFile({}, { transactions: [null] }), DAMAGED],
    ["two records with one id", backupFile({}, { transactions: [spending("t1"), spending("t2"), spending("t1")] }), DAMAGED],
    ["two records with an empty id", backupFile({}, { transactions: [spending(""), spending("")] }), DAMAGED],
    ["no collections at all", backupFile({ data: undefined }), DAMAGED],
    ["a list in place of the collections", backupFile({ data: [] }), DAMAGED],
    ["nothing where the contents should be", { format: "pfdb-plain-v1", data: null }, DAMAGED],
    ["half a file", JSON.stringify(backupFile()).slice(0, 80), NOT_A_BACKUP],
    ["an empty file", "", NOT_A_BACKUP],
    ["the word null", "null", NOT_A_BACKUP],
    ["some other JSON file", { name: "something else" }, NOT_A_BACKUP],
    // Not damaged, and not to be thrown away: a later app wrote them.
    ["a later format, encrypted", { format: "pfdb-v3", iv: "AAAA", ciphertext: "AAAA" }, NEWER],
    ["a later format without a password", { format: "pfdb-plain-v2", records: [] }, NEWER],
  ];
  for (const [what, file, sentence] of refused) {
    const d = await holding();
    eq(await told(() => d.sync.previewBackup(bytesOf(file))), sentence, `${what}: refused at the preview, with its sentence`);
    await restoreInto(d, bytesOf(file)).catch(() => {});
    eq(await d.held(), "old |  | 1/0", "…and the device holds what it held, at its own version");
  }
}

section("[backup] every sound file still restores: text versions, older files, fields the app doesn't know");
{
  const sound: [string, unknown, string][] = [
    ["a file as v1.1.0 writes it", backupFile(), "p1 | t1 | 7/0"],
    ["a version written as text", backupFile({ version: "12" }), "p1 | t1 | 12/0"],
    ["schema version 4, with corrections", backupFile({ schemaVersion: 4 }, { transactions: [{ ...spending("c1"), type: "correction" }] }), "p1 | c1 | 7/0"],
    ["a file from before some collections", { format: "pfdb-plain-v1", data: { schemaVersion: 2, version: 3, data: { people: [{ id: "p1", name: "Asha" }] } } }, "p1 |  | 3/0"],
    ["a file with no schema version", backupFile({ schemaVersion: undefined }), "p1 | t1 | 7/0"],
    ["an empty collection the app doesn't know", backupFile({}, { budgets: [] }), "p1 | t1 | 7/0"],
    // v1.1.0 and older on a device left without a version (BUG-29): JSON has no "not a number" and
    // writes null. The records are whole. The device is at 1, so the restore makes 2.
    ["null for a version", backupFile({ version: null }), "p1 | t1 | 2/0"],
    // Numbers v1.1.0 took from a hand-edited file and then wrote in its own. One more than 1e300 is
    // 1e300, and from 9007199254740992 on adding one can change nothing: no edit would show.
    ["a fraction for a version", backupFile({ version: 7.5 }), "p1 | t1 | 7/0"],
    ["a version too large to count on from", backupFile({ version: 1e300 }), "p1 | t1 | 2/0"],
    ["the largest whole number there is", backupFile({ version: 9007199254740991 }), "p1 | t1 | 2/0"],
    ["an endless version", JSON.stringify(backupFile()).replace('"version":7', '"version":1e999'), "p1 | t1 | 2/0"],
    ["a version below zero", backupFile({ version: -3 }), "p1 | t1 | 2/0"],
    ["a record with an empty id, which a browser stores", backupFile({}, { transactions: [spending(""), spending("t1")] }), "p1 | ,t1 | 7/0"],
    ["people with 5 and \"5\" for an id, two records to a browser", backupFile({}, { people: [{ id: 5, name: "Asha" }, { id: "5", name: "Ravi" }] }), "5,5 | t1 | 7/0"],
    // Every object has something under these names: comparing them as records failed.
    ["empty collections with odd names", JSON.stringify(backupFile({}, { x: [] })).replace('"x":[]', '"constructor":[],"__proto__":[]'), "p1 | t1 | 7/0"],
  ];
  for (const [what, file, after] of sound) {
    const d = await holding();
    eq(await told(() => restoreInto(d, bytesOf(file))), "(nothing)", `${what}: restores`);
    eq(await d.held(), after, "…with its records, at its version");
  }
  const d = await holding();
  eq((await d.sync.previewBackup(bytesOf(backupFile({ version: "12" })))).doc.version, 12, "from the check on, a version written as text is a number");
  await restoreInto(d, bytesOf(backupFile({}, { people: [{ id: "p1", name: "Asha", nickname: "A" }, { id: "p2", name: "Ravi" }], accounts: [{ id: "p1", name: "Bank", type: "bank", currency: "INR", personId: "p1" }] })));
  eq((d.store.getState().people[0] as unknown as { nickname?: string }).nickname, "A", "a field the app doesn't know is kept");
  eq(d.store.getState().accounts.length, 1, "one id in two collections is two records, not one twice");
}

section("[backup] a restore the browser fails to write changes nothing, and says so in plain words");
{
  const adapter = createMemoryStorage(SCHEMA);
  const store = await createPortfolioStore(adapter);
  await store.savePerson({ id: "old", name: "Old" });
  adapter.importAll = async () => {
    throw new DOMException("Encountered full disk while opening backing store", "QuotaExceededError");
  };
  const d = { store, sync: new SyncController(store) };
  eq(
    await told(() => restoreInto(d, bytesOf(backupFile()))),
    "This device couldn't save the data, so nothing on it was changed: free up some space on the device or reopen the app, then try again.",
    "a full disk is said as that",
  );
  eq(store.getState().people.map((p) => p.id).join(), "old", "and the screen still shows the data the device has");
}

section("[backup] whatever an older version left on a device, the files this one writes can be read back, with the same records");
{
  // What v1.1.0 took from a hand-edited file and stored: any number for a version, an empty text or
  // a number for an id. Its own files of these devices load there, so a backup of this app that is
  // refused on the day it is needed would be lost data.
  const VERSIONS = [NaN, Infinity, 1e300, 9007199254740992, 9007199254740991, 8.5, 0.5, 0, 3, 1e15 + 7];
  const IDS: unknown[] = ["", 5, "5", 0, 7.25, "t1", "t2", "p1", "with space"];
  const TEXT_IDS = IDS.filter((id) => typeof id === "string"); // with a number here v1.1.0 shows a blank screen
  let seed = 29;
  const pick = <T>(from: readonly T[]): T => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return from[Math.floor((seed / 2147483648) * from.length)]!;
  };
  let wrong = 0;
  for (let i = 0; i < 300; i++) {
    (globalThis as { indexedDB?: unknown }).indexedDB = pretendIndexedDb(); // a browser's: it takes a number for an id
    const adapter = await openIndexedDB("probe", SCHEMA);
    await (await createPortfolioStore(adapter)).saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
    const [person, other, account, category, holding] = [pick(IDS), "p9", pick(IDS), pick(IDS), pick(IDS)];
    const ids = [...new Set([pick(TEXT_IDS), pick(TEXT_IDS), pick(TEXT_IDS)])];
    const records: Record<string, unknown[]> = {
      people: [{ id: person, name: "Asha" }, { id: other, name: "Ravi" }],
      accounts: [{ id: account, name: "Bank", type: "bank", currency: "INR", personId: person, autopay: { fromAccountId: account, day: 5 } }],
      categories: [{ id: category, name: "Food" }],
      holdings: [{ id: holding, name: "Fund", assetClass: "equity", currency: "INR", incomeMode: "payout", personId: person, accountId: account }],
      transactions: ids.map((t) => ({ ...spending(t), accountId: account, personId: person, categoryId: category, sharedWith: [person, other] })),
    };
    const settings = adapter.collection<AppSettings>("settings");
    const row = (await settings.getAll())[0]!;
    await adapter.importAll(records as Record<string, Entity[]>, "merge");
    await settings.put({ ...row, localVersion: pick(VERSIONS), lastSyncedVersion: pick(VERSIONS), ...pick([{}, { joinedAtVersion: pick(VERSIONS) }]) });

    const store = await createPortfolioStore(adapter);
    const sent = JSON.parse(JSON.stringify(await store.exportForPublish())) as { version: number };
    const target = await createPortfolioStore(createMemoryStorage(SCHEMA));
    const said = await told(async () => {
      const { doc } = await new SyncController(target).previewBackup(await new SyncController(store).exportBackup());
      await (await reviewRestore(target, doc)).restore();
      if (readDocument(sent, "snapshot").version !== sent.version) throw new Error("the snapshot was read under another version");
    });
    const byId = (rows: unknown[]): string[] => rows.map((r) => JSON.stringify(r)).sort();
    const got = (await target.exportDocument()).data;
    const same = Object.entries(records).every(([name, rows]) => JSON.stringify(byId(got[name]!)) === JSON.stringify(byId(rows)));
    if (said !== "(nothing)" || !same) wrong++;
  }
  eq(wrong, 0, "300 devices: every backup and snapshot is read back, and every record is the same");
}

section("[backup] a card with a number for an id: auto-pay pays each statement once (BUG-29)");
{
  // Statements close on the 1st and are paid on the 10th. 100 is spent on 20 August, 30 on 20 September.
  // 1 September owes 100. 1 October owes 130 less the 100 paid: 30. November and December owe nothing.
  const card = (id: unknown) => ({ id, name: `Card ${JSON.stringify(id)}`, type: "creditcard", currency: "INR", personId: "p1", autopay: { fromAccountId: "A1", statementDay: 1, dueDay: 10, since: "2026-08-15" } });
  const spent = (id: string, date: string, accountId: unknown, amount: number) => ({ ...spending(id), date, accountId, amount });
  /** A payment as auto-pay records it, on the 10th of the month its statement closed in. */
  const paid = (month: string, amount: number, more: object = {}) => ({ ...spending(`autopay:5:2026-${month}-01`), date: `2026-${month}-10`, type: "transfer", personId: "shared", accountId: "A1", transferToAccountId: 5, amount, ...more });
  const restored = async (cards: unknown[], transactions: unknown[]): Promise<PortfolioStore> => {
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    const bank = { id: "A1", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 1000 };
    await store.applyDocument(readDocument(backupFile({}, { accounts: [bank, ...cards.map(card)], transactions }).data, "backup"), { dirty: true });
    return store;
  };
  const payments = (store: PortfolioStore): string =>
    store.getState().transactions.filter(isAutopayTransaction).map((t) => `${t.date.slice(5)} ${t.amount}`).sort().join(", ");
  const balances = (store: PortfolioStore, id: unknown): string => {
    const all = accountBalances(store.getState().accounts, store.getState().transactions, store.getState().fx, "2026-12-12");
    return `${all.get("A1")} ${all.get(id as string)}`;
  };
  const DUE = ["2026-09-12", "2026-10-12", "2026-11-12", "2026-12-12"];
  for (const id of [5, 0, "5"]) {
    const store = await restored([id], [spent("c1", "2026-08-20", id, 100), spent("c2", "2026-09-20", id, 30)]);
    for (const day of DUE) await store.reconcileAutopay(day);
    eq(payments(store), "09-10 100, 10-10 30", `${JSON.stringify(id)}: after four due dates, 100 and 30 are paid and nothing more`);
    // The balances don't count a transfer into an account 0, here as in v1.1.0.
    if (id !== 0) eq(balances(store, id), "870 0", "…so 130 left the bank, and the card owes nothing");
  }

  // v1.1.0 took none of its payments for its own, and paid all 130 again each month.
  const charges = [spent("c1", "2026-08-20", 5, 100), spent("c2", "2026-09-20", 5, 30)];
  const doubled = await restored([5], [...charges, paid("09", 100), paid("10", 130), paid("11", 130), paid("12", 130)]);
  eq(balances(doubled, 5), "510 360", "(v1.1.0 had paid 490)");
  await doubled.reconcileAutopay("2026-12-12");
  eq(payments(doubled), "09-10 100, 10-10 30", "payments v1.1.0 doubled: the next pass corrects the second and takes the others out");
  eq(balances(doubled, 5), "870 0", "…and the balances are right again");
  const { version } = doubled.getState();
  await doubled.reconcileAutopay("2026-12-12");
  eq(doubled.getState().version, version, "…and the pass after that writes nothing");

  const real = await restored([5], [...charges, paid("09", 100), paid("10", 130), paid("11", 130, { importedAs: ["imptxn:A1:2026-11-10|x#0"] }), paid("12", 130)]);
  await real.reconcileAutopay("2026-12-12");
  eq(payments(real), "09-10 100, 10-10 30, 11-10 130", "one that the bank's file has too was really paid, so it stays as it is");

  // The payments of 5 and "5" have the same ids: neither card may write over the other's, or each pass would.
  const both = await restored([5, "5"], [...charges, spent("c3", "2026-08-21", "5", 40)]);
  for (const day of DUE) {
    await both.reconcileAutopay(day);
    const was = both.getState().version;
    await both.reconcileAutopay(day);
    eq(both.getState().version, was, `cards 5 and "5", ${day}: a second pass writes nothing`);
  }
  eq(balances(both, 5), "830 0", "…and in the end 170 is paid, each card its own debt");
}

section("[backup] the right password on a damaged file says the file is damaged, not the password (BUG-73)");
{
  const google = pretendGoogle();
  const phone = await device(google);
  await phone.store.savePerson({ id: "p1", name: "Asha" });
  await phone.sync.setupVault("right password");
  const backup = await phone.sync.exportBackup();
  /** The backup with one character of its contents changed. */
  const flipped = (bytes: Uint8Array): Uint8Array => {
    const file = jsonOf(bytes) as { ciphertext: string };
    return bytesOf({ ...file, ciphertext: (file.ciphertext[0] === "A" ? "B" : "A") + file.ciphertext.slice(1) });
  };
  const CONTENTS = `The password is right, but the contents of this backup are damaged, ${NOTHING_CHANGED}`;
  const d = await holding();
  eq(await told(() => restoreInto(d, flipped(backup), "right password")), CONTENTS, "one changed character: the file is damaged");
  eq(await told(() => restoreInto(d, bytesOf({ ...jsonOf(backup), ciphertext: "not base64!" }), "right password")), CONTENTS, "contents that aren't even encoded: the same");
  // A key that doesn't open is a wrong password or a damaged key: nothing in the file says which.
  const EITHER = "The password doesn't open this backup, or the file is damaged, so nothing on this device was changed: check the password, then try another copy of the file.";
  const { keyring } = jsonOf(backup) as { keyring: { wrappedDEK: { ciphertext: string } } };
  const key = keyring.wrappedDEK.ciphertext;
  const badKey = bytesOf({ ...jsonOf(backup), keyring: { ...keyring, wrappedDEK: { ...keyring.wrappedDEK, ciphertext: (key[0] === "A" ? "B" : "A") + key.slice(1) } } });
  eq(await told(() => restoreInto(d, flipped(backup), "wrong password")), EITHER, "a wrong password isn't said to be right");
  eq(await told(() => restoreInto(d, backup, "wrong password")), EITHER, "…on a sound file too");
  eq(await told(() => restoreInto(d, badKey, "right password")), EITHER, "the right password on a damaged key isn't said to be wrong");
  eq(await d.held(), "old |  | 1/0", "none of that changed the device");
  eq(d.sync.hasVault(), false, "…or gave it the file's password");

  // The device's own key opens the file, and its contents are from a newer app: no password helps,
  // so none is asked for (Settings asks when the failure is any other).
  const dek = (phone.sync as unknown as { codec: { encode: (doc: unknown) => Promise<Uint8Array> } }).codec;
  const newer = bytesOf({ ...jsonOf(backup), ...jsonOf(await dek.encode({ ...(await phone.store.exportDocument()), schemaVersion: 5 })) });
  const failure = await phone.sync.previewBackup(newer).catch((e: unknown) => e);
  ok(failure instanceof UnusableFileError, "a newer file its own key opens is told apart from one it can't open");
  eq(humanError(failure), NEWER, "…with the sentence about updating");
  eq(await told(() => phone.sync.previewBackup(newer, "wrong password")), NEWER, "…also when a password was typed");
  ok(!((await phone.sync.previewBackup(flipped(backup)).catch((e: unknown) => e)) instanceof UnusableFileError), "a file its key can't open still asks for the file's own password");

  // From before password files: one key for the whole file, so the two can't be told apart.
  const kdf = newSalt();
  const old = await createEncryptedCodec<SnapshotDoc>(await deriveKey("right password", kdf), kdf).encode(await phone.store.exportDocument());
  eq(await told(() => restoreInto(d, old, "wrong password")), EITHER, "an old backup under another password: either may be the reason");
  eq(await told(() => restoreInto(d, flipped(old), "right password")), EITHER, "…the same words for a damaged one");
  eq(await told(() => restoreInto(d, bytesOf({ ...jsonOf(old), kdf: {} }), "right password")), EITHER, "…and for one whose key details are damaged");
  eq(await told(() => restoreInto(d, bytesOf({ ...jsonOf(old), kdf: undefined }), "right password")), NOT_A_BACKUP, "…and one without them is no backup");
  eq(await told(() => restoreInto(d, old, "right password")), "(nothing)", "a sound old backup restores");
  eq(d.store.getState().people.map((p) => p.id).join(), "p1", "…with its data");
}

section("[store] a stored version the app can't count from is repaired, and the device has something to send until it syncs (BUG-29)");
{
  // The row as v1.1.0 and older left it after restoring a file without a version, or with an odd
  // number for one: what is stored, then `localVersion`/`lastSyncedVersion`/`joinedAtVersion` as read.
  const LOST = "1000000000000001/0/1000000000000000";
  const cases: [string, Partial<AppSettings>, string][] = [
    ["no version", { localVersion: NaN, lastSyncedVersion: NaN }, LOST],
    ["no version, in a folder it moved to before", { localVersion: NaN, lastSyncedVersion: NaN, joinedAtVersion: NaN }, LOST],
    ["moved to a folder while it had no version", { localVersion: 0, lastSyncedVersion: 0, joinedAtVersion: NaN }, LOST],
    ["a version that can't grow, synced", { localVersion: 1e300, lastSyncedVersion: 1e300 }, LOST],
    ["the largest whole number, synced", { localVersion: 9007199254740991, lastSyncedVersion: 9007199254740991 }, LOST],
    // With the 9 for what it had read, a snapshot at 6 it never read would be passed over.
    ["a version, but not up to which it had read", { localVersion: 9, lastSyncedVersion: NaN }, LOST],
    ["an endless version, not synced since 4", { localVersion: Infinity, lastSyncedVersion: 4 }, "1000000000000001/4/1000000000000000"],
    ["a version below zero", { localVersion: -3, lastSyncedVersion: -3 }, "1/0/0"],
    ["a fraction, synced", { localVersion: 8.5, lastSyncedVersion: 8.5 }, "9/8/0"],
    ["a fraction, not synced since 8.5", { localVersion: 9.5, lastSyncedVersion: 8.5, joinedAtVersion: 3 }, "10/8/3"],
  ];
  for (const [what, stored, repaired] of cases) {
    const adapter = createMemoryStorage(SCHEMA);
    const first = await createPortfolioStore(adapter);
    await first.savePerson({ id: "p1", name: "Asha" });
    await first.saveSettings({ drive: { folderId: "F1", folderName: "Family" } });
    const rows = adapter.collection<AppSettings>("settings");
    await rows.put({ ...(await rows.getAll())[0]!, ...stored });
    const of = (s: AppSettings): string => `${s.localVersion}/${s.lastSyncedVersion}/${s.joinedAtVersion}`;
    const inSync = async (s: PortfolioStore): Promise<string> => {
      const { localVersion, lastSyncedVersion, joinedAtVersion, stay } = await s.persistedSyncState();
      return `${localVersion}/${lastSyncedVersion}/${joinedAtVersion}${stay?.joinedAt === joinedAtVersion ? "" : " on another stay"}`;
    };

    const store = await createPortfolioStore(adapter);
    const tab = await createPortfolioStore(adapter);
    eq(`${of(store.getState().settings)} ${store.getState().dirty}`, `${repaired} true`, `${what}: repaired, with something to send`);
    eq(await inSync(store), repaired, "…and that is what sync goes by");
    eq(await inSync(await createPortfolioStore(adapter)), repaired, "started again before anything is stored: the same");
    await store.saveSettings({ displayCurrency: "USD" });
    eq(of((await rows.getAll())[0]!), repaired, "the next settings write stores it");
    eq(`${await inSync(await createPortfolioStore(adapter))} | ${await inSync(tab)}`, `${repaired} | ${repaired}`, "it isn't raised again, here or in a second tab");

    const version = Number(repaired.split("/")[0]);
    await tab.savePerson({ id: "p2", name: "Ravi" });
    eq(tab.getState().version, version + 1, "an edit in the second tab counts on from there");
    await store.reloadIfChangedElsewhere();
    eq(`${store.getState().version} ${store.getState().dirty}`, `${version + 1} true`, "…and the first tab has it, still to be sent");
    await store.markSynced(version + 1);
    const after = await createPortfolioStore(adapter);
    eq(`${after.getState().version} ${after.getState().dirty}`, `${version + 1} false`, "after a real sync it has nothing to send, and stays so");
    eq(after.getState().people.map((p) => p.id).join(), "p1,p2", "no record is lost on the way");
  }
}

done();
