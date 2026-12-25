// A pretend IndexedDB, as much of it as the app's database adapter uses, so the adapter itself can
// be tested in Node. What it is there for is how a browser treats a write that fails:
//  - `put` refuses a record it finds no id in by THROWING in the caller's code, not through the
//    request. The transaction knows nothing of it and commits what was asked before.
//  - `abort()` takes back everything the transaction did.
// One transaction at a time: a write is seen at once by whoever reads next, and taken back by abort.

type Rows = Map<unknown, unknown>;

/** What a browser accepts as a key, of the kinds a record could hold. */
const isKey = (v: unknown): boolean => typeof v === "string" || (typeof v === "number" && !Number.isNaN(v));

export function pretendIndexedDb(): IDBFactory {
  const stores = new Map<string, Rows>();
  /** A request that answers a moment later, through the callback the caller sets after the call. */
  const answer = <T>(result: T, also?: () => void): { result: T; onsuccess?: () => void; onupgradeneeded?: () => void } => {
    const req: { result: T; onsuccess?: () => void; onupgradeneeded?: () => void } = { result };
    queueMicrotask(() => {
      also?.();
      req.onsuccess?.();
    });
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
        delete: (id: string) => void stores.get(name)!.delete(id),
        clear: () => stores.get(name)!.clear(),
        getAll: () => answer([...stores.get(name)!.values()].map((r) => structuredClone(r))),
      }),
    };
    setTimeout(() => {
      if (!over) tx.oncomplete?.();
    }, 0);
    return tx;
  };
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => {
      stores.set(name, new Map());
      return { indexNames: { contains: () => false, [Symbol.iterator]: () => [][Symbol.iterator]() }, createIndex: () => {} };
    },
    transaction,
    close: () => {},
  };
  return {
    open: () => {
      const req = answer(db, () => req.onupgradeneeded?.());
      return req;
    },
  } as unknown as IDBFactory;
}
