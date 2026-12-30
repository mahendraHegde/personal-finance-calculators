// Undo merge (item B): a copy of what a merge replaced, kept on this device only.
//
// It lives in its own small IndexedDB database, not in the app's: a new store in the app's database
// would need a version bump that an older copy of the app, open in another tab, can't open past,
// and an extra row in its settings store would be read as the settings by older copies (they read
// that store's first row). Nothing here is ever sent to Drive or written to a backup file.
//
// Two rows per device, keyed by the device's id (a test runs several pretend devices over one
// shared pretend IndexedDB): the copy itself, as one JSON string, and a small mark written only
// once the merge has been written, so a merge that failed or was refused leaves nothing to undo.
// The mark names its copy by a token, and a new merge removes the old mark before it writes its
// copy, so a mark never points at another merge's copy.

import type { Entity } from "../../../lib/storage/types";
import type { Deletion } from "../../../lib/sync/deletions";
import type { SyncStay } from "./store";

/** What a merge is about to replace: the synced data and the parts of the sync record a merge
 *  rewrites, read in one lock (`PortfolioStore.mergeUndoPoint`). */
export interface MergeUndoPoint {
  /** By collection. Without the key `recurring` it was kept by a tab with version 1.3.0 or older. */
  data: Record<string, Entity[]>;
  /** `AppSettings.lastSyncedVersion` and `seenSnapshots`: which snapshots the data held. */
  lastSyncedVersion: number;
  seenSnapshots: string[];
  /** `AppSettings.deletions` and `deletionsForgottenBefore`. */
  deletions: Deletion[];
  deletionsForgottenBefore?: string;
  deviceId: string;
  /** The folder and stay the device was on. */
  stay: SyncStay | undefined;
}

/** A merge that can be undone: written once the merge is. */
export interface MergeUndoMark {
  /** Names the copy this mark belongs to. */
  token: string;
  /** When the merge was written (ISO). */
  at: string;
  /** The data counter (`AppSettings.dataSeq`) the merge left. Undo is offered only while it is
   *  still the stored one: any write since, here or in another tab, ends the offer. */
  dataSeqAfter: number;
  /** The folder and stay the merge was made on. */
  folderId: string;
  joinedAt: number;
}

export interface MergeUndoKeeper {
  /** Remove this device's mark, then put its copy. */
  keep(deviceId: string, token: string, point: MergeUndoPoint): Promise<void>;
  mark(deviceId: string, mark: MergeUndoMark): Promise<void>;
  readMark(deviceId: string): Promise<MergeUndoMark | null>;
  /** The copy the mark names, or null if the stored copy is another one. */
  readPoint(deviceId: string, token: string): Promise<MergeUndoPoint | null>;
  /** Remove this device's mark and copy. */
  forget(deviceId: string): Promise<void>;
}

const DB_NAME = "pf-merge-undo";
const STORE = "undo";

interface Row {
  id: string;
  token?: string;
  json?: string;
  mark?: MergeUndoMark;
}

const markId = (deviceId: string): string => `mark:${deviceId}`;
const copyId = (deviceId: string): string => `copy:${deviceId}`;

function isMark(v: unknown): v is MergeUndoMark {
  const m = v as Partial<MergeUndoMark> | null;
  return (
    !!m &&
    typeof m.token === "string" &&
    typeof m.at === "string" &&
    Number.isFinite(Date.parse(m.at)) &&
    typeof m.dataSeqAfter === "number" &&
    typeof m.folderId === "string" &&
    typeof m.joinedAt === "number"
  );
}

function parsePoint(json: string): MergeUndoPoint | null {
  try {
    const p = JSON.parse(json) as Partial<MergeUndoPoint>;
    if (!p || typeof p !== "object" || !p.data || typeof p.data !== "object") return null;
    if (typeof p.lastSyncedVersion !== "number" || !Array.isArray(p.seenSnapshots) || !Array.isArray(p.deletions)) return null;
    if (typeof p.deviceId !== "string") return null;
    return p as MergeUndoPoint;
  } catch {
    return null;
  }
}

/** The keeper over plain get, put and delete by id, so the browser's IndexedDB and a test's
 *  map behave the same. */
function keeperOver(rows: {
  get: (id: string) => Promise<Row | undefined>;
  put: (row: Row) => Promise<void>;
  remove: (id: string) => Promise<void>;
}): MergeUndoKeeper {
  return {
    async keep(deviceId, token, point) {
      await rows.remove(markId(deviceId));
      await rows.put({ id: copyId(deviceId), token, json: JSON.stringify(point) });
    },
    async mark(deviceId, mark) {
      await rows.put({ id: markId(deviceId), mark });
    },
    async readMark(deviceId) {
      const row = await rows.get(markId(deviceId));
      return row && isMark(row.mark) ? row.mark : null;
    },
    async readPoint(deviceId, token) {
      const row = await rows.get(copyId(deviceId));
      if (!row || row.token !== token || typeof row.json !== "string") return null;
      return parsePoint(row.json);
    },
    async forget(deviceId) {
      await rows.remove(markId(deviceId));
      await rows.remove(copyId(deviceId));
    },
  };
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

async function write(op: (store: IDBObjectStore) => void): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("the undo copy could not be saved"));
    });
  } finally {
    db.close();
  }
}

/** The keeper in the browser's IndexedDB. */
export function indexedDbUndoKeeper(): MergeUndoKeeper {
  return keeperOver({
    get: async (id) => {
      const db = await open();
      try {
        return await new Promise<Row | undefined>((resolve, reject) => {
          const req = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
          req.onsuccess = () => resolve(req.result as Row | undefined);
          req.onerror = () => reject(req.error);
        });
      } finally {
        db.close();
      }
    },
    put: (row) => write((s) => void s.put(row)),
    remove: (id) => write((s) => void s.delete(id)),
  });
}

/** `keeper`, with every call given up as failed after `ms`. A browser can leave a database open
 *  request unanswered (another tab holding an old version open), and a Merge or a password reset
 *  waiting on the copy must not wait for good: a call that times out counts as a failure, which
 *  means no undo. */
export function timedUndoKeeper(keeper: MergeUndoKeeper, ms: number): MergeUndoKeeper {
  const timed = <T>(p: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the undo copy did not answer in time")), ms);
      p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e: unknown) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  return {
    keep: (deviceId, token, point) => timed(keeper.keep(deviceId, token, point)),
    mark: (deviceId, mark) => timed(keeper.mark(deviceId, mark)),
    readMark: (deviceId) => timed(keeper.readMark(deviceId)),
    readPoint: (deviceId, token) => timed(keeper.readPoint(deviceId, token)),
    forget: (deviceId) => timed(keeper.forget(deviceId)),
  };
}

/** A keeper in memory, for tests. */
export function memoryUndoKeeper(): MergeUndoKeeper {
  const rows = new Map<string, Row>();
  return keeperOver({
    get: async (id) => rows.get(id),
    put: async (row) => void rows.set(row.id, { ...row }),
    remove: async (id) => void rows.delete(id),
  });
}
