// Persists the vault key in a tiny dedicated IndexedDB store. The CryptoKey
// survives refreshes so we prompt for the passphrase only once per unlock.
//
// v2 (envelope): stores the DEK — an EXTRACTABLE AES-GCM key (extractability is
// required to re-wrap it under a new passphrase; see vault.ts / MIGRATION_HISTORY.md).
// `dekId` says which key it is. The password file that names the key is written elsewhere (the
// settings), and either of the two writes can fail alone, so the key carries its own name.
// For a key v1.1.0 saved without one, `nameVaultKey` adds it later, in a record beside the key.
// Browser-only (the key derivation/round-trip is what we unit-test in Node).

import { keyPrint } from "./vault";

const DB_NAME = "pf-vault";
const STORE = "keys";
const KEY_ID = "vault";
const NAME_ID = "name";

interface StoredKey {
  id: string;
  key: CryptoKey; // structured-clonable (extractable DEK in v2)
  dekId?: string; // absent when v1.1.0 or older saved the key
}

/** Which key the one with this print is. */
interface KeyName {
  id: string;
  print: string;
  dekId: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const saveVaultKey = (key: CryptoKey, dekId: string | undefined): Promise<void> => put({ id: KEY_ID, key, dekId });

/** Note which key a key kept without an id is. The key's own record is left alone: another tab may
 *  have saved another key there meanwhile, which this then says nothing about. */
export async function nameVaultKey(key: CryptoKey, dekId: string): Promise<void> {
  await put({ id: NAME_ID, print: await keyPrint(key), dekId });
}

async function put(row: StoredKey | KeyName): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadVaultKey(): Promise<{ key: CryptoKey; dekId?: string } | null> {
  const db = await open();
  const get = <T>(id: string): Promise<T | undefined> =>
    new Promise((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  const stored = await get<StoredKey>(KEY_ID);
  const name = stored && stored.dekId === undefined ? await get<KeyName>(NAME_ID) : undefined;
  db.close();
  if (!stored) return null;
  const named = name !== undefined && name.print === (await keyPrint(stored.key));
  return { key: stored.key, dekId: named ? name.dekId : stored.dekId };
}

export async function clearVaultKey(): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(KEY_ID);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
