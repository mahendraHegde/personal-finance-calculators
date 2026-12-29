// A pretend IndexedDB, as much of it as the app's database adapter uses, so the adapter itself can
// be tested in Node. What it is there for is how a browser treats a write that fails:
//  - `put` refuses a record it finds no id in by THROWING in the caller's code, not through the
//    request. The transaction knows nothing of it and commits what was asked before.
//  - `abort()` takes back everything the transaction did.
//  - it can end every connection by itself, with the data still there or after removing it, and then
//    a transaction on one of them is refused with "InvalidStateError".
//  - rows are read in the order of their ids, whatever order they were written in, and a range of ids
//    can be read or deleted.
// One transaction at a time: a write is seen at once by whoever reads next, and taken back by abort.

type Rows = Map<unknown, unknown>;

/** What a browser accepts as a key, of the kinds a record could hold. */
const isKey = (v: unknown): boolean => typeof v === "string" || (typeof v === "number" && !Number.isNaN(v));

class PretendKeyRange {
  readonly lower: unknown;
  readonly upper: unknown;
  readonly lowerOpen: boolean;
  readonly upperOpen: boolean;
  constructor(lower: unknown, upper: unknown, lowerOpen: boolean, upperOpen: boolean) {
    this.lower = lower;
    this.upper = upper;
    this.lowerOpen = lowerOpen;
    this.upperOpen = upperOpen;
  }
  static only = (key: unknown): PretendKeyRange => new PretendKeyRange(key, key, false, false);
  static lowerBound = (key: unknown, open = false): PretendKeyRange => new PretendKeyRange(key, undefined, open, true);
  static upperBound = (key: unknown, open = false): PretendKeyRange => new PretendKeyRange(undefined, key, true, open);
  static bound = (lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false): PretendKeyRange => new PretendKeyRange(lower, upper, lowerOpen, upperOpen);
}

/** Numbers come before texts, as in a browser. */
const order = (a: unknown, b: unknown): number => (typeof a !== typeof b ? (typeof a === "number" ? -1 : 1) : (a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0);

/** The ids that `asked` names: one id, a range of them, or all with nothing asked. */
function within(asked: unknown): (id: unknown) => boolean {
  if (asked === undefined || asked === null) return () => true;
  if (!(asked instanceof PretendKeyRange)) return (id) => id === asked;
  const { lower, upper, lowerOpen, upperOpen } = asked;
  return (id) => (lower === undefined || order(id, lower) > (lowerOpen ? 0 : -1)) && (upper === undefined || order(id, upper) < (upperOpen ? 0 : 1));
}

export interface PretendIndexedDb extends IDBFactory {
  /** The browser ends every connection: after the person cleared the site's data, or with the data
   *  still there. `silently`: without telling the app. */
  end: (how: "cleared" | "kept", silently?: boolean) => void;
  /** From now on no connection can be made: the browser can't read what it stored. */
  broken: boolean;
  /** From now on nothing that is opened is answered, neither yes nor no. */
  silent: boolean;
  /** Is there a database now? */
  exists: () => boolean;
}

export function pretendIndexedDb(): PretendIndexedDb {
  (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = PretendKeyRange;
  const stores = new Map<string, Rows>();
  /** Is there a database? One can be there with no store in it, when it was opened and nobody made any. */
  let there = false;
  let has = 0; // its version
  let connections: { closed: boolean; onclose?: () => void }[] = [];
  /** Chrome, asked for a new connection the moment it says that it ended one, ends that one too. */
  let cutOff = false;
  /** A request that answers a moment later, through the callback the caller sets after the call. */
  const answer = <T>(result: T): { result: T; onsuccess?: () => void } => {
    const req: { result: T; onsuccess?: () => void } = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const transaction = (names: string | string[]): unknown => {
    const before = new Map([names].flat().map((n) => [n, new Map(stores.get(n))]));
    let over = false;
    const tx: { error: null; oncomplete?: () => void; onabort?: () => void; abort: () => void; objectStore: (name: string) => unknown } = {
      error: null,
      abort: () => {
        over = true;
        for (const [name, rows] of before) stores.set(name, rows);
        queueMicrotask(() => tx.onabort?.());
      },
      objectStore: (name) => ({
        transaction: tx,
        put: (record: { id?: unknown } | null | undefined) => {
          const id = record?.id;
          if (!isKey(id)) throw new DOMException("Evaluating the object store's key path did not yield a value.", "DataError");
          stores.get(name)!.set(id, structuredClone(record));
        },
        delete: (asked: unknown) => {
          const rows = stores.get(name)!;
          for (const id of [...rows.keys()].filter(within(asked))) rows.delete(id);
        },
        clear: () => stores.get(name)!.clear(),
        get: (id: string) => answer(structuredClone(stores.get(name)!.get(id))),
        getAll: (asked?: unknown) => {
          const has = within(asked);
          return answer([...stores.get(name)!].filter(([id]) => has(id)).sort(([a], [b]) => order(a, b)).map(([, r]) => structuredClone(r)));
        },
        count: (asked?: unknown) => answer([...stores.get(name)!.keys()].filter(within(asked)).length),
      }),
    };
    setTimeout(() => {
      if (!over) tx.oncomplete?.();
    }, 0);
    return tx;
  };
  const connect = (name: string) => {
    const db: { closed: boolean; onclose?: () => void } & Record<string, unknown> = {
      closed: false,
      name,
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      createObjectStore: (name: string) => {
        stores.set(name, new Map());
        return { indexNames: { contains: () => false, [Symbol.iterator]: () => [][Symbol.iterator]() }, createIndex: () => {} };
      },
      transaction: (names: string | string[]) => {
        if (db.closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
        return transaction(names);
      },
      close: () => void (db.closed = true),
    };
    connections.push(db);
    return db;
  };
  const factory = {
    broken: false,
    silent: false,
    exists: () => there,
    end: (how: "cleared" | "kept", silently = false) => {
      if (how === "cleared") {
        stores.clear();
        there = false;
      }
      const ended = connections.filter((c) => !c.closed);
      connections = [];
      for (const c of ended) c.closed = true;
      if (silently) return;
      setTimeout(() => {
        cutOff = true;
        ended.forEach((c) => c.onclose?.());
      }, 0);
    },
    open: (name: string, version?: number) => {
      if (factory.silent) return {};
      if (factory.broken || cutOff) {
        const error = cutOff ? new DOMException("The connection was closed.", "AbortError") : new DOMException("Internal error opening backing store", "UnknownError");
        const req: { error: DOMException; onerror?: () => void } = { error };
        cutOff = false;
        queueMicrotask(() => req.onerror?.());
        return req;
      }
      // Opened without a version, a database that isn't there is made too, unless that is aborted.
      const made = !there;
      const upgrade = made || (version ?? 0) > has;
      there = true;
      has = version ?? (made ? 1 : has);
      let aborted = false;
      const db = connect(name);
      const req: Record<string, unknown> & { onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = {
        result: db,
        transaction: { abort: () => void (aborted = true) },
      };
      queueMicrotask(() => {
        if (upgrade) req.onupgradeneeded?.();
        if (!aborted) return req.onsuccess?.();
        if (made) {
          stores.clear();
          there = false;
        }
        req.error = new DOMException("The transaction was aborted", "AbortError");
        req.onerror?.();
      });
      return req;
    },
  };
  return factory as unknown as PretendIndexedDb;
}
