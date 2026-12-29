// IndexedDB implementation of StorageAdapter. Browser-only (uses the DOM
// `indexedDB` global); the in-memory adapter mirrors its semantics for tests.
//
// Reads are cursor-based with keyset pagination (`after`) so list views never
// materialise the whole store; aggregates use getAll over a bounded index range.

import type {
  BatchOp,
  Collection,
  Entity,
  ImportMode,
  ImportOptions,
  IndexKey,
  Page,
  PageCursor,
  PageQuery,
  QueryRange,
  StorageAdapter,
  StorageSchema,
} from "./types";
import { compareKeys, inRange, narrowed, ownKeys, refuseForeign, storeOf } from "./keys";

/** The first error there is. A browser can end a write without giving any (BUG-33): the reason is
 *  still said in words then, never "null". */
const reason = (...errors: Array<DOMException | null | undefined>): Error =>
  errors.find((e) => e) ?? new Error("Your browser didn't write it and gave no reason. The disk may be full. Free some space, then try again.");

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(reason(req.error));
  });
}

/** Done when everything asked in `tx` is written; fails when nothing of it is. A request that fails
 *  ends the transaction, and only then does the transaction have an error of its own (BUG-33): so
 *  the end is waited for, with the request's error kept as the reason. */
function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    let first: DOMException | null | undefined;
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => {
      first ??= (e.target as IDBRequest | null)?.error;
    };
    tx.onabort = () => reject(reason(tx.error, first));
  });
}

/** Run `write` in `tx`, all of it or nothing. A put the browser refuses (a record without an id)
 *  throws right there, in ordinary code, and a transaction left alone then commits what was asked
 *  before it: for a restore, the clearing of every collection (BUG-19). */
async function writeAll(tx: IDBTransaction, write: () => void): Promise<void> {
  try {
    write();
  } catch (e) {
    tx.abort();
    throw e;
  }
  await txDone(tx);
}

/** Build an IDBKeyRange from a QueryRange's bounds. Keyset continuation is
 *  handled separately (via cursor.continuePrimaryKey) so duplicate index keys
 *  aren't skipped. */
function toKeyRange(q: QueryRange): IDBKeyRange | null {
  if (q.equals !== undefined) return IDBKeyRange.only(q.equals as IDBValidKey);
  const lower = q.lower;
  const upper = q.upper;
  const lowerOpen = q.lowerOpen ?? false;
  const upperOpen = q.upperOpen ?? false;
  if (lower !== undefined && upper !== undefined) {
    return IDBKeyRange.bound(lower as IDBValidKey, upper as IDBValidKey, lowerOpen, upperOpen);
  }
  if (lower !== undefined) return IDBKeyRange.lowerBound(lower as IDBValidKey, lowerOpen);
  if (upper !== undefined) return IDBKeyRange.upperBound(upper as IDBValidKey, upperOpen);
  return null;
}

/** Where a collection's records are: the object store, and its own ids there when it shares it. */
interface Place {
  store: string;
  own?: QueryRange;
}

const placeOf = (schema: StorageSchema, name: string): Place => {
  const spec = schema.collections.find((c) => c.name === name);
  return { store: spec ? storeOf(spec) : name, own: ownKeys(schema, name) };
};

/** The writes on a collection in an object store that it may share: only ever its own records. */
const ownIn = (store: IDBObjectStore, own: QueryRange | undefined) => ({
  put: (record: Entity): void => {
    if (record?.id !== undefined) refuseForeign(record.id, own);
    store.put(record);
  },
  delete: (id: string): void => {
    if (!own || inRange(id, own)) store.delete(id);
  },
  clear: (): void => void (own ? store.delete(toKeyRange(own)!) : store.clear()),
});

class IdbCollection<T extends Entity> implements Collection<T> {
  private readonly db: IDBDatabase;
  private readonly place: Place;

  constructor(db: IDBDatabase, place: Place) {
    this.db = db;
    this.place = place;
  }

  private store(mode: IDBTransactionMode): IDBObjectStore {
    return this.db.transaction(this.place.store, mode).objectStore(this.place.store);
  }

  private async write(make: (own: ReturnType<typeof ownIn>) => void): Promise<void> {
    const store = this.store("readwrite");
    await writeAll(store.transaction, () => make(ownIn(store, this.place.own)));
  }

  private source(store: IDBObjectStore, range?: QueryRange): IDBObjectStore | IDBIndex {
    return range?.index ? store.index(range.index) : store;
  }

  async get(id: string): Promise<T | undefined> {
    if (this.place.own && !inRange(id, this.place.own)) return undefined;
    return promisify<T | undefined>(this.store("readonly").get(id) as IDBRequest<T | undefined>);
  }

  async put(record: T): Promise<void> {
    await this.write((own) => own.put(record));
  }

  async putMany(records: T[]): Promise<void> {
    await this.write((own) => records.forEach(own.put));
  }

  async delete(id: string): Promise<void> {
    await this.write((own) => own.delete(id));
  }

  async clear(): Promise<void> {
    await this.write((own) => own.clear());
  }

  async count(asked?: QueryRange): Promise<number> {
    const range = narrowed(asked, this.place.own);
    if (range === null) return 0;
    const src = this.source(this.store("readonly"), range);
    const kr = range ? toKeyRange(range) : null;
    return promisify<number>(src.count(kr ?? undefined));
  }

  async getAll(asked?: QueryRange): Promise<T[]> {
    const range = narrowed(asked, this.place.own);
    if (range === null) return [];
    const src = this.source(this.store("readonly"), range);
    const kr = range ? toKeyRange(range) : null;
    return promisify<T[]>(src.getAll(kr ?? undefined) as IDBRequest<T[]>);
  }

  async page(query: PageQuery): Promise<Page<T>> {
    const dir: IDBCursorDirection = query.direction === "prev" ? "prev" : "next";
    const usingIndex = !!query.index;
    const range = narrowed(query, this.place.own);
    if (range === null) return { items: [], done: true };
    const src = this.source(this.store("readonly"), query);
    const kr = toKeyRange(range!);
    const after = query.after;
    const items: T[] = [];
    let last: PageCursor | undefined;

    await new Promise<void>((resolve, reject) => {
      const req = src.openCursor(kr ?? undefined, dir);
      let positioned = !after; // when paginating, jump to the cursor first
      req.onerror = () => reject(reason(req.error));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || items.length >= query.limit) {
          resolve();
          return;
        }
        if (!positioned && after) {
          positioned = true;
          // Resume exactly at the (indexKey, id) cursor — never skips rows that
          // merely share an index key.
          if (usingIndex) cursor.continuePrimaryKey(after.key as IDBValidKey, after.id);
          else cursor.continue(after.id);
          return;
        }
        const atBoundary =
          after !== undefined &&
          (cursor.primaryKey as string) === after.id &&
          (usingIndex ? compareKeys(cursor.key as IndexKey, after.key) === 0 : true);
        if (atBoundary) {
          cursor.continue();
          return;
        }
        items.push(cursor.value as T);
        last = { key: cursor.key as IndexKey, id: cursor.primaryKey as string };
        cursor.continue();
      };
    });

    const done = items.length < query.limit;
    return { items, nextCursor: done ? undefined : last, done };
  }
}

/** How often `lookAgain` tries before it fails, how long it waits between, and how long for an
 *  answer: a failed save waits for it, and some browsers never answer once their data is lost. */
const LOOKS = 3;
const LOOK_AGAIN_AFTER_MS = 300;
const LOOK_LIMIT_MS = 3_000;

class IdbStorage implements StorageAdapter {
  private readonly db: IDBDatabase;
  private readonly schema: StorageSchema;
  onEnded?: () => void;

  constructor(db: IDBDatabase, schema: StorageSchema) {
    this.db = db;
    this.schema = schema;
    // Sent when the browser closes the connection itself, not for a `close()` of ours.
    db.onclose = () => this.onEnded?.();
  }

  async lookAgain(name: string): Promise<Entity[] | null> {
    // While Chrome is still removing the data it ends a new connection too, so once isn't enough.
    for (let left = LOOKS - 1; ; left--) {
      try {
        return await this.look(name);
      } catch (e) {
        if (left === 0) throw e;
        await new Promise((r) => setTimeout(r, LOOK_AGAIN_AFTER_MS));
      }
    }
  }

  private look(name: string): Promise<Entity[] | null> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.db.name);
      setTimeout(() => reject(new Error("The browser didn't answer.")), LOOK_LIMIT_MS);
      let gone = false;
      // Only a database that isn't there is upgraded here. Taken back, none is made.
      req.onupgradeneeded = () => {
        gone = true;
        req.transaction!.abort();
      };
      req.onerror = () => (gone ? resolve(null) : reject(reason(req.error)));
      req.onsuccess = () => {
        const db = req.result;
        const place = placeOf(this.schema, name);
        const rows = db.objectStoreNames.contains(place.store) ? new IdbCollection<Entity>(db, place).getAll() : Promise.resolve(null);
        rows.finally(() => db.close()).then(resolve, reject);
      };
    });
  }

  collection<T extends Entity>(name: string): Collection<T> {
    return new IdbCollection<T>(this.db, placeOf(this.schema, name));
  }

  /** A transaction over the stores of these collections, and each of them in it. */
  private writing(names: Iterable<string>): { tx: IDBTransaction; own: (name: string) => ReturnType<typeof ownIn> } {
    const places = new Map([...names].map((name) => [name, placeOf(this.schema, name)]));
    const tx = this.db.transaction([...new Set([...places.values()].map((p) => p.store))], "readwrite");
    const ways = new Map([...places].map(([name, p]) => [name, ownIn(tx.objectStore(p.store), p.own)]));
    return { tx, own: (name) => ways.get(name)! };
  }

  async batch(ops: BatchOp[]): Promise<void> {
    if (ops.length === 0) return;
    const { tx, own } = this.writing(ops.map((o) => o.collection));
    await writeAll(tx, () => {
      for (const op of ops) {
        if (op.op === "put") own(op.collection).put(op.value);
        else own(op.collection).delete(op.id);
      }
    });
  }

  async exportAll(): Promise<Record<string, Entity[]>> {
    const out: Record<string, Entity[]> = {};
    for (const spec of this.schema.collections) {
      out[spec.name] = await this.collection<Entity>(spec.name).getAll();
    }
    return out;
  }

  async importAll(
    data: Record<string, Entity[]>,
    mode: ImportMode,
    opts: ImportOptions = {},
  ): Promise<void> {
    const names = this.schema.collections.map((c) => c.name);
    const preserve = new Set(opts.preserve ?? []);
    const { tx, own } = this.writing(names);
    await writeAll(tx, () => {
      // Replace clears EVERY non-preserved collection first (so a collection
      // absent from `data` is emptied, not left stale). One transaction = atomic.
      if (mode === "replace") {
        for (const name of names) {
          if (!preserve.has(name)) own(name).clear();
        }
      }
      for (const [name, rows] of Object.entries(data)) {
        if (!names.includes(name) || preserve.has(name)) continue;
        const to = own(name);
        for (const r of rows) to.put(r);
      }
      // Extra writes in the SAME transaction (e.g. version bookkeeping), after the
      // clear + data puts, so they're atomic with the replace.
      for (const op of opts.alsoPut ?? []) {
        if (!names.includes(op.collection)) continue;
        if (op.op === "put") own(op.collection).put(op.value);
        else own(op.collection).delete(op.id);
      }
    });
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export function openIndexedDB(dbName: string, schema: StorageSchema): Promise<StorageAdapter> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, schema.version);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const spec of schema.collections) {
        if (spec.within) continue; // in the store of another one
        const store = db.objectStoreNames.contains(spec.name)
          ? req.transaction!.objectStore(spec.name)
          : db.createObjectStore(spec.name, { keyPath: "id" });
        const wanted = new Set((spec.indexes ?? []).map((i) => i.name));
        // Drop indexes removed from the schema, so a version bump that removes one
        // actually cleans it from existing DBs (not just fresh ones).
        for (const existing of Array.from(store.indexNames)) {
          if (!wanted.has(existing)) store.deleteIndex(existing);
        }
        for (const idx of spec.indexes ?? []) {
          if (!store.indexNames.contains(idx.name)) {
            store.createIndex(idx.name, idx.keyPath, { unique: idx.unique ?? false });
          }
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // If ANOTHER tab later opens a higher schema version, release our connection so
      // its upgrade isn't blocked forever (the classic multi-tab IndexedDB deadlock).
      // New builds carry this, so future version bumps won't block; existing older-build
      // tabs that predate it are handled by `onblocked` below.
      db.onversionchange = () => db.close();
      resolve(new IdbStorage(db, schema));
    };
    // A version bump is blocked because another tab holds an older-version connection.
    // Fail loudly with an actionable message instead of hanging on "Loading…" forever.
    req.onblocked = () =>
      reject(new Error("This app is open in another tab on an older version. Close the other tabs and reload."));
    req.onerror = () => reject(reason(req.error));
  });
}
