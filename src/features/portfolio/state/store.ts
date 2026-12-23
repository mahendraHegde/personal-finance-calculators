// Central portfolio store — framework-agnostic (no React import) so it can be
// unit-tested. Holds the working set in memory (aggregates need the full set),
// persists every mutation to the StorageAdapter, derives the FX table, and
// tracks the snapshot version + dirty flag that drive sync. React subscribes
// via useSyncExternalStore (subscribe + getState).

import type { BatchOp, Entity, StorageAdapter } from "../../../lib/storage/types";
import type { CurrencyCode, FxTable } from "../../../lib/money/currency";
import { withOverrides } from "../../../lib/fx/fx-service";
import { newId } from "../../../lib/util/id";
import { combineDeletions, combineDeletionsCut, deletionKey, laterForgotten, presentIn, type Deletion } from "../../../lib/sync/deletions";
import { revived } from "../../../lib/sync/merge";
import type { Keyed } from "../../../lib/sync/diff";
import { todayIso } from "../../../lib/util/format";
import { DAY_MS } from "../../../lib/util/date";
import { Collections, docSchemaVersion } from "../model/schema";
import type {
  Account,
  AppSettings,
  Category,
  FxRateSnapshot,
  Holding,
  HoldingEvent,
  ImportBatch,
  Owner,
  Person,
  SnapshotDoc,
  SnapshotProvenance,
  Transaction,
} from "../model/types";
import { createPortfolioRepo, type PortfolioRepo } from "../repo/portfolio-repo";
import { eventsInOrder, isValidIsoDate, netUnits, unitsIncomplete } from "../domain/holdings";
import { buySource, cashLinkError, cashMovements, isAutoPayout } from "../domain/cash-link";
import { asCorrection, correctionContext, oldCorrections } from "../domain/corrections";
import { planMarkSale, planRepairSale, planSettle, type RepairRequest, type SettleContext, type SettleRequest } from "../domain/fd-settle";
import { isAutoMark, refreshTarget } from "../domain/prices";
import type { WalletPlan } from "../domain/wallets";
import { AUTOPAY_WORKED_OUT, desiredAutopayTransfers, isAutopayTransaction, isWorkedOutPayment, planAutopayReconcile } from "../domain/autopay";
import { importEventIdPrefix, type ImportPlan } from "../domain/import/holdings";
import { importTxnIdPrefix, type TxnImportPlan } from "../domain/import/transactions";
import { SHARED } from "../model/types";
import type { GoogleAccount } from "../../../lib/google/drive-identity";
import type { MergeUndoPoint } from "./merge-undo";

export interface PortfolioState {
  ready: boolean;
  people: Person[];
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  holdings: Holding[];
  holdingEvents: HoldingEvent[];
  fxRates: FxRateSnapshot[];
  settings: AppSettings;
  /** USD-anchored table (latest cached rates + manual overrides). */
  fx: FxTable;
  version: number;
  dirty: boolean;
}

const USD_ONLY: FxTable = { base: "USD", rates: { USD: 1 } };

/** Something was about to be written from what one folder or account showed, on a device that
 *  (as stored) syncs with another by now: another tab changed that meanwhile. What was learned
 *  about the old one must not be recorded against the new one, and a choice made for the old one
 *  must not be carried out on the new one, so nothing is written. Its message is ready to show. */
export class SyncTargetChangedError extends Error {
  constructor() {
    super("Sync on this device was changed in another tab meanwhile, so nothing was changed here. Close this and try again.");
    this.name = "SyncTargetChangedError";
  }
}

/** What a device syncs with, by id: the folder and the Google account (`undefined`: none). */
export interface SyncTargetIds {
  folderId: string | undefined;
  accountId: string | undefined;
}

/** One stay in one folder, which is what a device's sync record is about, and what a tab's push
 *  or pull is working against. Leaving a folder and coming back starts another stay
 *  (`AppSettings.joinedAtVersion`): the record starts again, and the data may be another
 *  folder's by then, so the folder id alone does not say "nothing has changed since". */
export interface SyncStay {
  folderId: string;
  joinedAt: number;
}

/** The folder, and the stay in it, that `settings` have the device on (undefined: no folder). */
export function stayIn(settings: AppSettings): SyncStay | undefined {
  const folderId = settings.drive?.folderId;
  return folderId ? { folderId, joinedAt: settings.joinedAtVersion ?? 0 } : undefined;
}

/** Is `a` the same stay in the same folder as `b`? (Both undefined: no folder on either side.) */
export function sameStay(a: SyncStay | undefined, b: SyncStay | undefined): boolean {
  return a?.folderId === b?.folderId && a?.joinedAt === b?.joinedAt;
}

/** The PERSISTED version bookkeeping — the only fingerprint that a second tab's writes are
 *  visible in (tabs share the database, not in-memory state). Used for compare-and-apply. */
export interface VersionFingerprint {
  localVersion: number;
  lastSyncedVersion: number;
  /** Bumped on every write to SYNCED data, so the fingerprint moves even when the version
   *  numbers legitimately don't (merging a file numbered below ours). Version numbers alone let a
   *  committed merge stay invisible to a plan captured before it. Device-local writes are
   *  excluded: a merge preserves those collections, so a plan can't lose them — and counting
   *  them meant an unattended FX refresh discarded an open merge. */
  dataSeq: number;
}

/** What an undo reverted. `holdings`/`events` are always present (0 for a transaction
 *  import) so existing callers keep working; the rest are set by a transaction undo. */
export interface UndoResult {
  holdings: number;
  events: number;
  transactions?: number;
  accounts?: number;
  categories?: number;
  people?: number;
}

// Import-undo log retention — undo is a short-term convenience, so the local record is
// bounded by BOTH age and count and never kept forever.
const IMPORT_BATCH_TTL_DAYS = 30;
const IMPORT_BATCH_KEEP = 25;

/** Keep the seen-snapshot log small and truthful: drop what the watermark strictly supersedes,
 *  add the newly incorporated file, and cap it so a long-lived device can't grow it without
 *  bound. Entries AT the watermark are KEPT — a concurrent push from another device can sit at
 *  exactly that number, and only the key proves which of the two we actually read. */
const SEEN_SNAPSHOT_KEEP = 200;
/** `add` may be several keys (a new baseline supersedes every file it validated). `present`, when
 *  given, is the set of keys the folder still holds — dropping the rest is what bounds the log by
 *  the FOLDER rather than by age. Age-capping alone re-created the very deadlock this log exists
 *  to remove: past the cap the oldest acknowledgement was discarded, so with more distinct
 *  writers than the cap the guard could never clear. */

/** The record kinds whose saves carry `editedAt` (BUG-05). A transaction's save methods set its
 *  own `updatedAt`. */
const EDIT_STAMPED: ReadonlySet<string> = new Set([
  Collections.people,
  Collections.accounts,
  Collections.categories,
  Collections.holdings,
  Collections.holdingEvents,
]);

/** Stamps `editedAt: now` on every record of those kinds that a local write puts, in the batch
 *  and in the in-memory patch alike (the patch's lists are the collections' new contents), so a
 *  merge can pre-select the newer copy and memory matches storage. Records the write doesn't
 *  put are left as they are, and so is a value a price or wallet refresh wrote (`isAutoMark`):
 *  it is no one's edit, and a stamp would pre-select it over a value corrected by hand on
 *  another device. A hand edit of such a value drops its note, so it is stamped. */
export function stampEdits(
  ops: BatchOp[],
  patch: Partial<PortfolioState>,
  now: string,
): { ops: BatchOp[]; patch: Partial<PortfolioState> } {
  const stamped = new Map<string, Map<string, Entity>>();
  const outOps = ops.map((op): BatchOp => {
    if (op.op !== "put" || !EDIT_STAMPED.has(op.collection)) return op;
    if (op.collection === Collections.holdingEvents && isAutoMark(op.value as HoldingEvent)) return op;
    const value: Entity = { ...op.value, editedAt: now } as Entity;
    let byId = stamped.get(op.collection);
    if (!byId) stamped.set(op.collection, (byId = new Map()));
    byId.set(value.id, value);
    return { ...op, value };
  });
  if (stamped.size === 0) return { ops, patch };
  const outPatch: Record<string, unknown> = { ...patch };
  for (const [collection, byId] of stamped) {
    const list = outPatch[collection];
    if (Array.isArray(list)) outPatch[collection] = (list as Entity[]).map((r) => byId.get(r.id) ?? r);
  }
  return { ops: outOps, patch: outPatch as Partial<PortfolioState> };
}

/** Collections that never leave the device, so a deletion in one is nobody else's business. */
const DEVICE_LOCAL = new Set<string>([Collections.settings, Collections.fxRates, Collections.importBatches]);

/** The collections whose deletions are remembered: the ones a snapshot carries. Named rather than
 *  "all but the device-local ones", so a list from another device can't fill this one's with
 *  collections it doesn't have. */
const REMEMBERED = new Set<string>([
  Collections.people,
  Collections.accounts,
  Collections.categories,
  Collections.transactions,
  Collections.holdings,
  Collections.holdingEvents,
]);

/** Is a deletion of this record worth remembering (BUG-03, BUG-04)? Only in a collection that
 *  travels, and not a card's automatic payment, which each device's reconcile adds and removes by
 *  itself from the same data. */
export function remembered(collection: string, id: string): boolean {
  if (!REMEMBERED.has(collection)) return false;
  return !(collection === Collections.transactions && isAutopayTransaction({ id }));
}

/** The fields of a record the app works out again by itself once a merge or a load is written
 *  (`MergeContext.recomputed`): a card's automatic payment's amount and currency, which auto-pay
 *  brings up to date from the card's charges on its next pass, a moment after the data changes.
 *  Only when both copies are payments it manages. */
export function recomputedFields(collection: string, mine: Keyed, theirs: Keyed): ReadonlySet<string> | undefined {
  if (collection !== Collections.transactions) return undefined;
  return isWorkedOutPayment(mine as unknown as Transaction) && isWorkedOutPayment(theirs as unknown as Transaction) ? AUTOPAY_WORKED_OUT : undefined;
}

/** The deletion list after a local write: what the write deletes is added at `now`, what it puts
 *  is taken out (a record that exists is not deleted; its id may come back, as an import undone
 *  and made again does). Undefined when the write changes nothing in the list, so an ordinary edit
 *  doesn't rewrite it. */
export function deletionsAfter(
  stored: readonly Deletion[] | undefined,
  ops: readonly BatchOp[],
  now: string,
): Deletion[] | undefined {
  return deletionsAfterCut(stored, ops, now)?.list;
}

/** `deletionsAfter`, and the newest time the cap cut off (`cutAt`), when it cut anything. */
export function deletionsAfterCut(
  stored: readonly Deletion[] | undefined,
  ops: readonly BatchOp[],
  now: string,
): { list: Deletion[]; cutAt?: string } | undefined {
  // The LAST op on a record decides: a delete then a put of one id leaves it existing.
  const last = new Map<string, { collection: string; id: string; put: boolean }>();
  for (const op of ops) {
    if (DEVICE_LOCAL.has(op.collection)) continue;
    const id = op.op === "put" ? op.value.id : op.id;
    last.set(deletionKey(op.collection, id), { collection: op.collection, id, put: op.op === "put" });
  }
  const added: Deletion[] = [];
  const put = new Set<string>();
  for (const [key, e] of last) {
    if (e.put) put.add(key);
    else if (remembered(e.collection, e.id)) added.push({ collection: e.collection, id: e.id, at: now });
  }
  const list = stored ?? [];
  if (added.length === 0 && !list.some((d) => put.has(deletionKey(d.collection, d.id)))) return undefined;
  return combineDeletionsCut([added, list], (collection, id) => put.has(deletionKey(collection, id)));
}

/** Spread into a snapshot: the deletion list, left out when empty so a device with nothing
 *  deleted publishes the same document as before, and the time up to which deletions may have been
 *  cut from it, left out when none were. */
function withDeletions(
  list: Deletion[],
  forgottenBefore?: string,
): { deletions?: Deletion[]; deletionsForgottenBefore?: string } {
  return {
    ...(list.length > 0 ? { deletions: list } : {}),
    ...(forgottenBefore !== undefined ? { deletionsForgottenBefore: forgottenBefore } : {}),
  };
}

export function pruneSeen(
  seen: string[] | undefined,
  watermark: number,
  add?: string | readonly string[],
  present?: ReadonlySet<string>,
): string[] {
  const version = (k: string): number => Number(k.slice(k.lastIndexOf("@") + 1));
  const fileId = (k: string): string => k.slice(0, k.lastIndexOf("@"));
  const relevant = (k: string): boolean => Number.isFinite(version(k)) && version(k) >= watermark;
  const kept = [...new Set(seen ?? [])].filter((k) => relevant(k) && (!present || present.has(k)));
  const added = (typeof add === "string" ? [add] : (add ?? [])).filter(relevant);
  // One key per FILE, highest version. A peer's session file is updated IN PLACE, so a
  // long-lived peer tab mints unboundedly many keys for a single file — and since a file's newer
  // version subsumes its older one (the same rule `unincorporatedFiles` relies on), those are
  // dead weight. Left in, they filled the cap and evicted the key that was actually load-bearing,
  // making a file we had merged look unread again and re-arming the guard.
  const top = new Map<string, string>();
  for (const k of [...kept, ...added]) {
    const cur = top.get(fileId(k));
    if (!cur || version(k) > version(cur)) top.set(fileId(k), k);
  }
  return [...top.values()].slice(-SEEN_SNAPSHOT_KEEP);
}

/** Web Locks name — one writer at a time across every tab of this origin. */
const STORE_WRITE_LOCK = "portfolio-store-write";

/** Serialise a write against OTHER TABS as well as this one.
 *
 *  `writeChain` only orders writes made through this store instance. Tabs share the database
 *  but not the chain, so two read-modify-write cycles could interleave and both persist the
 *  same `dataSeq` — leaving the fingerprint non-injective and letting one tab's replace-write
 *  drop the other's rows. The Web Locks API gives real cross-tab exclusion; where it isn't
 *  available (older browsers, Node tests) we fall back to the in-process chain, which is the
 *  behaviour we had. */
function withCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: { request?: (name: string, cb: () => Promise<T>) => Promise<T> } } })
    .navigator?.locks;
  if (!locks?.request) return fn();
  return locks.request(STORE_WRITE_LOCK, fn);
}

function defaultSettings(): AppSettings {
  return {
    id: "app",
    displayCurrency: "USD",
    deviceId: newId(),
    author: "me",
    fxOverrides: {},
    lastSyncedVersion: 0,
    localVersion: 0,
  };
}

/** Re-point an imported event to `toHoldingId`, stamping createdAt. Identity when
 *  from === to (the common case); only the M1 re-match (a draft merged into a live
 *  holding a concurrent preview created) changes the holding, and then the event's
 *  `import:<fromId>:...` id must be rewritten to `import:<toId>:...` so it dedups
 *  against that holding's existing imported events instead of double-counting. */
function retargetImportEvent(e: HoldingEvent, fromHoldingId: string, toHoldingId: string, now: string): HoldingEvent {
  if (fromHoldingId === toHoldingId) return { ...e, createdAt: e.createdAt ?? now };
  const oldPrefix = importEventIdPrefix(fromHoldingId);
  const id = e.id.startsWith(oldPrefix) ? `${importEventIdPrefix(toHoldingId)}${e.id.slice(oldPrefix.length)}` : e.id;
  return { ...e, id, holdingId: toHoldingId, createdAt: e.createdAt ?? now };
}

/** A write that went through, after which reloading the data failed (`isWrittenButNotReloaded`). */
function writtenButNotReloaded(cause: unknown): Error {
  return Object.assign(
    new Error("The change was saved, but the app couldn't reload your data. Close and reopen the app to see it."),
    { written: true, cause },
  );
}

/** An undo of a merge that can't be done any more: something was written since the merge, or the
 *  device moved to another folder (`isUndoGone`). Nothing was written. */
function undoGone(): Error {
  return Object.assign(
    new Error(
      "Something on this device changed after the merge, or it now syncs with another folder, so the merge can't be undone any more. Nothing was changed. A backup is the way back now.",
    ),
    { undoGone: true },
  );
}

/** Did `undoMerge` refuse because the merge can't be undone any more? */
export function isUndoGone(e: unknown): boolean {
  return (e as { undoGone?: unknown } | null)?.undoGone === true;
}

/** Did `applyDocument` refuse, writing nothing, because the data changed since the caller read it
 *  (its `expect` fingerprint)? Lets a screen say what to do in its own terms. */
export function isStaleReview(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { staleReview?: unknown }).staleReview === true;
}

/** Was this error thrown after the data was written (see `writtenButNotReloaded`)? */
export function isWrittenButNotReloaded(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { written?: unknown }).written === true;
}

export class PortfolioStore {
  private readonly adapter: StorageAdapter;
  private readonly repo: PortfolioRepo;
  private state: PortfolioState;
  private listeners = new Set<() => void>();
  /** Newest import-batch timestamp written//seen this session. Undo records are ordered
   *  (and pruned) by `createdAt` alone, so two batches landing in the SAME millisecond
   *  would be unorderable — the keep-cap could then drop the newest instead of the
   *  oldest, silently losing the undo for the import just made. `nextBatchAt` keeps the
   *  stamps strictly increasing so the ordering is always total. */
  private lastBatchAt = "";

  constructor(adapter: StorageAdapter) {
    this.adapter = adapter;
    this.repo = createPortfolioRepo(adapter);
    this.state = {
      ready: false,
      people: [],
      accounts: [],
      categories: [],
      transactions: [],
      holdings: [],
      holdingEvents: [],
      fxRates: [],
      settings: defaultSettings(),
      fx: USD_ONLY,
      version: 0,
      dirty: false,
    };
  }

  // -- subscription (useSyncExternalStore) ---------------------------------
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };
  getState = (): PortfolioState => this.state;

  private emit(next: Partial<PortfolioState>): void {
    this.state = { ...this.state, ...next };
    for (const cb of this.listeners) cb();
  }

  // Serialises every settings/version read-modify-write so they can't interleave
  // across `await` gaps. Without this, e.g. a `saveSettings` could persist the
  // settings row with a STALE localVersion right after a `commit` bumped it,
  // making a real edit look "already synced" (silent loss). Single-threaded JS +
  // this promise chain = no lost updates.
  private writeChain: Promise<unknown> = Promise.resolve();

  /** The `dataSeq` of the data this tab holds in memory (BUG-83). Memory only. Set when the tab
   *  loads everything (`init`), and moved by this tab's own write only when nothing else was
   *  written since it loaded. Not read from `state.settings`: every settings write copies the
   *  stored counters into memory without loading the data they count (the hourly rate refresh
   *  does, in a hidden tab), so those counters say nothing about which data this tab holds. */
  private heldDataSeq = 0;

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const guarded = (): Promise<T> => withCrossTabLock(fn);
    const run = this.writeChain.then(guarded, guarded);
    this.writeChain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  // -- lifecycle -----------------------------------------------------------
  async init(): Promise<void> {
    const [people, accounts, categories, transactions, holdings, holdingEvents, fxRates, settingsRows] =
      await Promise.all([
        this.repo.people.getAll(),
        this.repo.accounts.getAll(),
        this.repo.categories.getAll(),
        this.repo.transactions.getAll(),
        this.repo.holdings.getAll(),
        this.repo.holdingEvents.getAll(),
        this.repo.fxRates.getAll(),
        this.adapter.collection<AppSettings>(Collections.settings).getAll(),
      ]);

    let settings = settingsRows[0];
    if (!settings) {
      settings = defaultSettings();
      await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
    }

    // Rehydrate the working version from persistence so unsynced edits made
    // before a reload aren't silently treated as already-synced.
    const version = Math.max(settings.localVersion, settings.lastSyncedVersion);
    this.heldDataSeq = settings.dataSeq ?? 0;
    this.emit({
      ready: true,
      people,
      accounts,
      categories,
      transactions,
      holdings,
      holdingEvents,
      fxRates,
      settings,
      fx: this.computeFx(fxRates, settings),
      version,
      dirty: version > settings.lastSyncedVersion,
    });
    // Sweep expired/over-cap import-undo records on open (device-local, best-effort).
    void this.pruneImportBatches();
  }

  /** Tabs of the app share the database but not memory: after another tab writes (an edit, a
   *  merge, an Undo merge, a sync), this tab still shows what it loaded, and its Undo merge row and
   *  sync state describe data that is no longer there (BUG-83). Reloads everything from the
   *  database, as at start, when the stored write counter differs from the one of the data this
   *  tab holds (`heldDataSeq`). When only the sync marks moved (another tab's upload, a version
   *  catch-up), takes them from the stored row without loading anything. Otherwise reads the one
   *  settings row and changes nothing. True when it changed anything. Inside the write lock, so
   *  it never lands in the middle of this tab's own write. */
  async reloadIfChangedElsewhere(): Promise<boolean> {
    return this.exclusive(async () => {
      if (!this.state.ready) return false;
      const row = await this.settingsRow();
      if (!row) return false;
      if ((row.dataSeq ?? 0) !== this.heldDataSeq) {
        await this.init();
        return true;
      }
      const version = Math.max(row.localVersion, row.lastSyncedVersion);
      const dirty = version > row.lastSyncedVersion;
      const held = this.state.settings;
      if (
        version === this.state.version &&
        dirty === this.state.dirty &&
        row.localVersion === held.localVersion &&
        row.lastSyncedVersion === held.lastSyncedVersion
      ) {
        return false;
      }
      this.emit({ settings: row, fx: this.computeFx(this.state.fxRates, row), version, dirty });
      return true;
    });
  }

  private computeFx(fxRates: FxRateSnapshot[], settings: AppSettings): FxTable {
    const latest = [...fxRates].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    const base: FxTable = latest ? { base: latest.base, rates: latest.rates } : USD_ONLY;
    return withOverrides(base, settings.fxOverrides);
  }

  // -- generic helpers -----------------------------------------------------
  /**
   * Persist a data change AND the version bump in a SINGLE atomic transaction,
   * then update in-memory state. This is the only mutation path: it guarantees
   * a crash can't leave the row written but the version/dirty bookkeeping not
   * (which would make the edit look "already synced" and silently lose it).
   * `localVersion` is persisted so the working version/dirty survives a reload.
   *
   * `build` is a THUNK evaluated INSIDE the serialization lock — so any read of
   * `this.state` (the in-memory patch, a cascade-delete's op list, a record's
   * author/createdAt) sees post-serialization state. Computing the patch eagerly
   * at call time would let two concurrent same-collection writes clobber each
   * other's in-memory change (the later `emit` merging a stale list), silently
   * showing wrong values until a reload — so callers MUST read `this.state`
   * inside the thunk, never close over a pre-read snapshot.
   */
  private commit(
    build: () =>
      | { ops: BatchOp[]; patch: Partial<PortfolioState> }
      | Promise<{ ops: BatchOp[]; patch: Partial<PortfolioState> }>,
  ): Promise<void> {
    return this.exclusive(async () => {
      // `await` so a thunk MAY read storage inside the lock. Sync thunks (all the small writes)
      // are unaffected; the import's validation needs it, because checking against this tab's
      // memory let a sibling tab's delete or re-denomination slip past.
      const built = await build();
      // An automatic payout's sale is worked out when the data is read and never stored: saved,
      // it would count the payout twice and stay after the switch is turned off.
      if (built.ops.some((o) => o.op === "put" && o.collection === Collections.holdingEvents && isAutoPayout(o.value as HoldingEvent))) {
        throw new Error("A payout the app counts at maturity can't be saved as a transaction. Record what really arrived as a sale.");
      }
      const now = new Date().toISOString();
      // Every record this write puts carries the time of the edit, in storage and in memory alike
      // (BUG-05). Only here: a merge, pull or restore writes records exactly as they arrived.
      const { ops, patch } = stampEdits(built.ops, built.patch, now);
      // A build that resolves to NO data ops (e.g. a price refresh whose target
      // holdings were all deleted/closed during the fetch await-gap) must not bump
      // the version or mark the document dirty — there is nothing to persist or
      // sync. Every other caller always produces at least one op.
      if (ops.length === 0) return;
      // One read of the settings row for the whole write (floor + next row), not two.
      const stored = await this.settingsRow();
      const version = this.versionFloorFrom(stored) + 1;
      // What this write deletes is remembered, in the same row as the write itself (BUG-03, BUG-04).
      const base = stored ?? this.state.settings;
      const cut = deletionsAfterCut(base.deletions, ops, now);
      // What the cap cut off is forgotten: remember up to when (see `deletionsForgottenBefore`).
      const forgotten = cut?.cutAt !== undefined ? laterForgotten(base.deletionsForgottenBefore, cut.cutAt) : undefined;
      const settings = await this.nextSettings(
        {
          localVersion: version,
          ...(cut ? { deletions: cut.list } : {}),
          ...(forgotten !== undefined ? { deletionsForgottenBefore: forgotten } : {}),
        },
        { dataWrite: true, stored },
      );
      await this.adapter.batch([
        ...ops,
        { collection: Collections.settings, op: "put", value: settings },
      ]);
      // This tab now holds what is stored only if it held it before this write: otherwise another
      // tab wrote in between, and its write is still missing here (`reloadIfChangedElsewhere`).
      if ((base.dataSeq ?? 0) === this.heldDataSeq) this.heldDataSeq = settings.dataSeq ?? 0;
      this.emit({ ...patch, settings, version, dirty: true });
    });
  }

  private replace<T extends Entity>(list: T[], rec: T): T[] {
    const i = list.findIndex((x) => x.id === rec.id);
    if (i < 0) return [...list, rec];
    const copy = list.slice();
    copy[i] = rec;
    return copy;
  }

  // -- people --------------------------------------------------------------
  async savePerson(p: Person): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.people, op: "put", value: p }],
      patch: { people: this.replace(this.state.people, p) },
    }));
  }
  async deletePerson(id: string): Promise<void> {
    // Refuse to orphan owned rows (there's no ownership-reassign UI, so they'd
    // be stuck rendering as "Unknown"). The check runs INSIDE the commit thunk so
    // it reads post-serialization state — a row referencing this person added by a
    // concurrent commit is seen, so the guard can't be raced into orphaning.
    await this.commit(() => {
      const referenced =
        this.state.accounts.some((a) => a.personId === id) ||
        this.state.holdings.some((h) => h.personId === id) ||
        this.state.transactions.some((t) => t.personId === id || (t.sharedWith?.includes(id) ?? false));
      if (referenced) {
        throw new Error(
          "This person owns accounts, holdings, or transactions, or shares in a split one. Reassign or remove them first.",
        );
      }
      return {
        ops: [{ collection: Collections.people, op: "delete", id }],
        patch: { people: this.state.people.filter((x) => x.id !== id) },
      };
    });
  }

  // -- accounts ------------------------------------------------------------
  async saveAccount(a: Account): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.accounts, op: "put", value: a }],
      patch: { accounts: this.replace(this.state.accounts, a) },
    }));
  }
  async deleteAccount(id: string): Promise<void> {
    // Refuse to orphan history: deleting an account with transactions/holdings
    // would drop its balance from net worth while the rows linger as "—". Checked
    // inside the commit thunk so a concurrently-added referencing row is seen.
    // Recorded auto-pay transfers count too (BUG-11): they are the card's payment
    // history, and deleting them would show the card owing everything ever paid. A
    // payer that has none yet can go; a card's auto-pay naming it is then cleared.
    await this.commit(() => {
      const references = (t: Transaction): boolean => t.accountId === id || t.transferToAccountId === id;
      const usedByTxn = this.state.transactions.some((t) => references(t) && !isAutopayTransaction(t));
      const usedByHolding = this.state.holdings.some((h) => h.accountId === id);
      if (usedByTxn || usedByHolding) {
        throw new Error("This account has transactions or holdings — remove or reassign them first.");
      }
      // A holding's cash link counts its trades in this account's balance: deleting it would drop them unseen.
      const cashLinked = this.state.holdings.find((h) => h.cashAccountId === id);
      if (cashLinked) {
        throw new Error(`The holding ${cashLinked.name} moves its money through this account. Set its Cash to Not linked first.`);
      }
      if (this.state.transactions.some((t) => references(t) && isAutopayTransaction(t))) {
        throw new Error("This account has card auto-payments on record, which are part of the card's history. Archive it instead of deleting it.");
      }
      // Any card that paid FROM this account now has a dangling payer — clear its
      // auto-pay config so it doesn't silently reference a deleted account.
      const orphanedCards = this.state.accounts.filter((a) => a.id !== id && a.autopay?.fromAccountId === id);
      const clearAutopay = (a: Account): Account => {
        const copy = { ...a };
        delete copy.autopay;
        return copy;
      };
      const orphanedIds = new Set(orphanedCards.map((a) => a.id));
      return {
        ops: [
          { collection: Collections.accounts, op: "delete", id },
          ...orphanedCards.map((a): BatchOp => ({ collection: Collections.accounts, op: "put", value: clearAutopay(a) })),
        ],
        patch: {
          accounts: this.state.accounts
            .filter((x) => x.id !== id)
            .map((a) => (orphanedIds.has(a.id) ? clearAutopay(a) : a)),
        },
      };
    });
  }

  // -- categories ----------------------------------------------------------
  async saveCategory(c: Category): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.categories, op: "put", value: c }],
      patch: { categories: this.replace(this.state.categories, c) },
    }));
  }
  async deleteCategory(id: string): Promise<void> {
    // Checked inside the commit thunk (post-serialization state) so a concurrently
    // added referencing transaction / subcategory is seen and not orphaned.
    await this.commit(() => {
      // Refuse to orphan history: transactions referencing this category would
      // lose their label and collapse under "Unknown" in filters/rollups.
      if (this.state.transactions.some((t) => t.categoryId === id)) {
        throw new Error("This category is used by transactions — reassign or remove them first.");
      }
      // And don't orphan subcategories under a deleted parent.
      if (this.state.categories.some((c) => c.parentId === id)) {
        throw new Error("This category has subcategories — remove them first.");
      }
      return {
        ops: [{ collection: Collections.categories, op: "delete", id }],
        patch: { categories: this.state.categories.filter((x) => x.id !== id) },
      };
    });
  }
  /** Fold `sourceId` INTO `targetId` in one atomic commit: re-point every transaction
   *  tagged with the source to the target, re-parent the source's subcategories under
   *  the target, then delete the source. Guarded so it can't orphan data or exceed the
   *  two-level hierarchy (all checks read post-serialization state). */
  async mergeCategories(sourceId: string, targetId: string): Promise<void> {
    await this.commit(() => {
      if (sourceId === targetId) throw new Error("Cannot merge a category into itself");
      const source = this.state.categories.find((c) => c.id === sourceId);
      const target = this.state.categories.find((c) => c.id === targetId);
      if (!source) throw new Error("Source category not found");
      if (!target) throw new Error("Target category not found");
      // Can't merge a parent into its own subcategory (would orphan/cycle the rest).
      if (target.parentId === sourceId) {
        throw new Error("Cannot merge a category into its own subcategory");
      }
      const children = this.state.categories.filter((c) => c.parentId === sourceId);
      // If the source has subcategories they move under the target, so the target must
      // be top-level (else those children would nest three levels deep).
      if (children.length > 0 && target.parentId) {
        throw new Error("Pick a top-level target — it will receive the subcategories");
      }

      const now = new Date().toISOString();
      const author = this.state.settings.author;
      const movedTxns = this.state.transactions
        .filter((t) => t.categoryId === sourceId)
        .map((t): Transaction => ({ ...t, categoryId: targetId, updatedAt: now, author }));
      const reparented = children.map((c): Category => ({ ...c, parentId: targetId }));

      // Nothing actually changes? (no txns, no children) — still delete the source.
      const movedIds = new Set(movedTxns.map((t) => t.id));
      const reparentedIds = new Set(reparented.map((c) => c.id));
      const ops: BatchOp[] = [
        ...movedTxns.map((t): BatchOp => ({ collection: Collections.transactions, op: "put", value: t })),
        ...reparented.map((c): BatchOp => ({ collection: Collections.categories, op: "put", value: c })),
        { collection: Collections.categories, op: "delete", id: sourceId },
      ];
      const txnById = new Map(movedTxns.map((t) => [t.id, t]));
      const catById = new Map(reparented.map((c) => [c.id, c]));
      return {
        ops,
        patch: {
          transactions: this.state.transactions.map((t) => (movedIds.has(t.id) ? txnById.get(t.id)! : t)),
          categories: this.state.categories
            .filter((c) => c.id !== sourceId)
            .map((c) => (reparentedIds.has(c.id) ? catById.get(c.id)! : c)),
        },
      };
    });
  }

  // -- transactions --------------------------------------------------------
  async saveTransaction(t: Transaction): Promise<void> {
    await this.commit(() => {
      const rec = { ...t, updatedAt: new Date().toISOString(), author: this.state.settings.author };
      return {
        ops: [{ collection: Collections.transactions, op: "put", value: rec }],
        patch: { transactions: this.replace(this.state.transactions, rec) },
      };
    });
  }
  /** Convert the balance corrections still in the old form (B28) to their own type, as found in
   *  this tab's data when the write runs (`oldCorrections`). Only their type changes: every
   *  balance and report figure stays the same. Returns how many were converted; nothing is
   *  written when there are none. The Settings button, after its device check, and
   *  `CorrectionConverter`, for old ones arriving once the data is converted, call it. */
  async convertCorrections(): Promise<number> {
    let count = 0;
    await this.commit(() => {
      const old = oldCorrections(this.state.transactions, correctionContext(this.state.accounts, this.state.holdingEvents));
      count = old.length;
      if (old.length === 0) return { ops: [], patch: {} };
      const now = new Date().toISOString();
      const author = this.state.settings.author;
      const next = new Map(old.map((t) => [t.id, { ...asCorrection(t), updatedAt: now, author }]));
      return {
        ops: [...next.values()].map((value): BatchOp => ({ collection: Collections.transactions, op: "put", value })),
        patch: { transactions: this.state.transactions.map((t) => next.get(t.id) ?? t) },
      };
    });
    return count;
  }
  async deleteTransaction(id: string): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.transactions, op: "delete", id }],
      patch: { transactions: this.state.transactions.filter((x) => x.id !== id) },
    }));
  }

  /** Bring the managed credit-card auto-pay transfers in line with each card's
   *  config as of `asOf`: create newly-due payoffs, update ones whose statement
   *  amount changed, and delete any no longer wanted (auto-pay turned off, a cycle
   *  now fully credited, config narrowed). Deterministic ids make this idempotent —
   *  when nothing differs it produces ZERO ops, so `commit` is a true no-op (no
   *  version bump, no dirty flag, no sync churn). Safe to call on every state
   *  change; NOT called from inside another commit (that would deadlock the lock).
   */
  async reconcileAutopay(asOf: string): Promise<void> {
    await this.commit(() => {
      // The DECISION (create-gate, update-if-changed, delete-by-desire) is a pure
      // domain function so it's testable without the store; here we just stamp and
      // persist it.
      const desired = desiredAutopayTransfers(this.state.accounts, this.state.transactions, asOf, this.state.fx);
      const existing = this.state.transactions.filter(isAutopayTransaction);
      const { toPut, toDeleteIds } = planAutopayReconcile(existing, desired, asOf);
      // Nothing changed → true no-op (commit skips the version bump on empty ops).
      if (toPut.length === 0 && toDeleteIds.length === 0) return { ops: [], patch: {} };

      const now = new Date().toISOString();
      const author = this.state.settings.author;
      const puts = new Map<string, Transaction>(toPut.map((d) => [d.id, { ...d, updatedAt: now, author }]));
      const deletes = new Set(toDeleteIds);
      const ops: BatchOp[] = [
        ...[...puts.values()].map(
          (rec): BatchOp => ({ collection: Collections.transactions, op: "put", value: rec }),
        ),
        ...toDeleteIds.map((id): BatchOp => ({ collection: Collections.transactions, op: "delete", id })),
      ];
      // Rebuild the transactions list in ONE pass (O(T + changes)) rather than a
      // replace/filter per change (O(changes × T)) — matters on first-load catch-up.
      const next: Transaction[] = [];
      for (const t of this.state.transactions) {
        if (deletes.has(t.id)) continue;
        const updated = puts.get(t.id);
        if (updated) {
          next.push(updated);
          puts.delete(t.id); // consumed → the leftover puts are brand-new payoffs
        } else {
          next.push(t);
        }
      }
      for (const rec of puts.values()) next.push(rec);
      return { ops, patch: { transactions: next } };
    });
  }

  // -- holdings & events ---------------------------------------------------
  async saveHolding(h: Holding): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.holdings, op: "put", value: h }],
      patch: { holdings: this.replace(this.state.holdings, h) },
    }));
  }
  /** `cashChange`: the user was told that the account the holding's cash is linked to loses the
   *  holding's movements (its balance changes), and agreed. Without it such a delete is refused,
   *  as an account with records is (`deleteAccount`): the change would happen unseen. */
  async deleteHolding(id: string, opts: { cashChange?: boolean } = {}): Promise<void> {
    // Delete the holding AND cascade-delete its events in ONE transaction. The
    // event list is read inside the thunk so a concurrently-added event to this
    // holding is still caught by the cascade.
    await this.commit(() => {
      const events = this.state.holdingEvents.filter((e) => e.holdingId === id);
      const holding = this.state.holdings.find((h) => h.id === id);
      if (holding && !opts.cashChange && cashMovements([holding], events, this.state.accounts, todayIso()).length > 0) {
        throw new Error(
          "This holding's trades move the balance of the account its cash is linked to, so deleting it changes that balance. Confirm the delete to go ahead.",
        );
      }
      return {
        ops: [
          { collection: Collections.holdings, op: "delete", id },
          ...events.map(
            (e): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: e.id }),
          ),
        ],
        patch: {
          holdings: this.state.holdings.filter((x) => x.id !== id),
          holdingEvents: this.state.holdingEvents.filter((e) => e.holdingId !== id),
        },
      };
    });
  }
  /** The records a fixed-deposit settle reads, taken from the live state inside a commit. */
  private settleContext(holdingId: string): SettleContext {
    const holding = this.state.holdings.find((h) => h.id === holdingId);
    if (!holding) throw new Error("Holding not found");
    return {
      holding,
      events: this.state.holdingEvents.filter((e) => e.holdingId === holdingId),
      allEvents: this.state.holdingEvents,
      accounts: this.state.accounts,
      transactions: this.state.transactions,
      today: todayIso(),
    };
  }

  /** Settle (close out) a fixed deposit in ONE atomic commit (see domain/fd-settle). The
   *  deposit gets a closing sale dated the settle date, for what it paid out, so its gain stays
   *  in the returns, and it is archived, which takes it out of net worth and the Active view.
   *  - `withdraw`: the money lands in an account: a new income entry, or an existing one the
   *    user links (`linkTxnId`), either way flagged out of the income and expense reports.
   *  - `renew`: the payout opens one or more new deposits (same owner, account and currency),
   *    and any rest becomes an income entry on the chosen account, flagged the same way.
   *  Every input is checked first; one bad input aborts the whole thing with no partial write. */
  async settleFd(holdingId: string, req: SettleRequest): Promise<void> {
    await this.commit(() => {
      const plan = planSettle(req, this.settleContext(holdingId), {
        newId,
        now: new Date().toISOString(),
        author: this.state.settings.author,
      });
      const ops: BatchOp[] = [
        { collection: Collections.holdings, op: "put", value: plan.holding },
        { collection: Collections.holdingEvents, op: "put", value: plan.sale },
        ...plan.newHoldings.map((h): BatchOp => ({ collection: Collections.holdings, op: "put", value: h })),
        ...plan.newEvents.map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "put", value: e })),
      ];
      const patch: Partial<PortfolioState> = {
        holdings: [...this.replace(this.state.holdings, plan.holding), ...plan.newHoldings],
        holdingEvents: [...this.state.holdingEvents, plan.sale, ...plan.newEvents],
      };
      if (plan.txn) {
        ops.push({ collection: Collections.transactions, op: "put", value: plan.txn });
        patch.transactions = this.replace(this.state.transactions, plan.txn);
      }
      return { ops, patch };
    });
  }

  /** Record the closing sale of a deposit settled before settling recorded one, as the user
   *  confirmed it (the repair list). With an entry linked, that entry is flagged out of the
   *  reports if it isn't already. One commit; nothing is written if the request is refused. */
  async recordFdSale(holdingId: string, req: RepairRequest): Promise<void> {
    await this.commit(() => {
      const plan = planRepairSale(req, this.settleContext(holdingId), { newId, now: new Date().toISOString() });
      const ops: BatchOp[] = [{ collection: Collections.holdingEvents, op: "put", value: plan.sale }];
      const patch: Partial<PortfolioState> = { holdingEvents: [...this.state.holdingEvents, plan.sale] };
      if (plan.txn) {
        ops.push({ collection: Collections.transactions, op: "put", value: plan.txn });
        patch.transactions = this.replace(this.state.transactions, plan.txn);
      }
      return { ops, patch };
    });
  }
  /** Mark a settled deposit's last sale as the one that ended it (see `planMarkSale`).
   *  `cashElsewhere` answers for a sale paying into a linked account; left out, it is unchanged. */
  async markFdSale(holdingId: string, saleId: string, cashElsewhere?: boolean): Promise<void> {
    await this.commit(() => {
      const { holding, events, accounts } = this.settleContext(holdingId);
      const sale = planMarkSale(holding, events, saleId, cashElsewhere === undefined ? undefined : { accounts, elsewhere: cashElsewhere });
      return {
        ops: [{ collection: Collections.holdingEvents, op: "put", value: sale }],
        patch: { holdingEvents: this.replace(this.state.holdingEvents, sale) },
      };
    });
  }
  /** Save a buy and link its holding's cash to `link.accountId` from `link.from`, in one commit: the
   *  buy form's "Paid from" for a holding with no link yet (see `buySource`). Refused when the
   *  holding has gained a link meanwhile or the account can't be linked. */
  async saveHoldingEventWithLink(e: HoldingEvent, link: { accountId: string; from: string }): Promise<void> {
    await this.commit(() => {
      const holding = this.state.holdings.find((h) => h.id === e.holdingId);
      if (!holding) throw new Error("Holding not found");
      if (buySource(holding, this.state.accounts, link.from).kind !== "open") {
        throw new Error("This holding's cash can't be linked here. Open the holding and use Edit details, Cash.");
      }
      const problem = cashLinkError(holding, this.state.accounts.find((a) => a.id === link.accountId));
      if (problem) throw new Error(problem);
      if (!isValidIsoDate(link.from)) throw new Error("Enter the buy's date (dd/mm/yyyy)");
      const rec: HoldingEvent = { ...e, createdAt: e.createdAt ?? new Date().toISOString() };
      const linked: Holding = { ...holding, cashAccountId: link.accountId, cashLinkFrom: link.from };
      return {
        ops: [
          { collection: Collections.holdingEvents, op: "put", value: rec },
          { collection: Collections.holdings, op: "put", value: linked },
        ],
        patch: {
          holdingEvents: this.replace(this.state.holdingEvents, rec),
          holdings: this.replace(this.state.holdings, linked),
        },
      };
    });
  }
  async saveHoldingEvent(e: HoldingEvent): Promise<void> {
    await this.commit(() => {
      // Stamp creation time (once) so same-date valuations have a tiebreak.
      const rec: HoldingEvent = { ...e, createdAt: e.createdAt ?? new Date().toISOString() };
      return {
        ops: [{ collection: Collections.holdingEvents, op: "put", value: rec }],
        patch: { holdingEvents: this.replace(this.state.holdingEvents, rec) },
      };
    });
  }
  async deleteHoldingEvent(id: string): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.holdingEvents, op: "delete", id }],
      patch: { holdingEvents: this.state.holdingEvents.filter((x) => x.id !== id) },
    }));
  }
  /** Append many events in ONE atomic commit (one version bump for the whole
   *  batch). Used by the live-price refresh to save auto-valuations together so
   *  a partial crash can't leave some priced and the version half-bumped. The
   *  recs (and the in-memory merge) are built inside the thunk so a refresh that
   *  finishes WHILE the user is editing doesn't clobber their concurrent edit. */
  async addValuations(events: HoldingEvent[], day?: string, written?: string[]): Promise<number> {
    if (events.length === 0) return 0;
    let persisted = 0;
    await this.commit(() => {
      // Re-validate against LIVE, post-serialization state inside the lock:
      //  (1) DROP a valuation whose holding was deleted during the price fetch's
      //      await-gap (or by a Drive pull) — otherwise it persists as an orphan
      //      event that nothing cleans up.
      //  (2) RECOMPUTE amount = CURRENT units × price for auto-valuations that
      //      carry a price, so a refresh that captured stale units (a concurrent
      //      edit / overlapping refresh) can't persist a wrong value — whatever
      //      commits last reflects the true current position.
      //  (3) With the refresh's `day`, a refresh's value goes where refreshTarget
      //      says as things are now: a value entered for that day meanwhile, or
      //      synced in dated after it, is never written over (BUG-20).
      const holdingIds = new Set(this.state.holdings.map((h) => h.id));
      // Each priced holding's events, gathered in one pass.
      const wanted = new Set(events.map((e) => e.holdingId));
      const byHolding = new Map<string, HoldingEvent[]>();
      for (const ev of this.state.holdingEvents) {
        if (!wanted.has(ev.holdingId)) continue;
        const list = byHolding.get(ev.holdingId);
        if (list) list.push(ev);
        else byHolding.set(ev.holdingId, [ev]);
      }
      const recs: HoldingEvent[] = [];
      for (const e of events) {
        if (!holdingIds.has(e.holdingId)) continue; // holding gone → skip (no orphan)
        let rec: HoldingEvent = { ...e, createdAt: e.createdAt ?? new Date().toISOString() };
        const own = byHolding.get(e.holdingId) ?? [];
        if (day !== undefined && isAutoMark(rec)) {
          const slot = refreshTarget(own, e.holdingId, day);
          if ("reason" in slot) continue;
          rec = { ...rec, id: slot.id, date: slot.date };
        }
        if (rec.type === "valuation" && rec.price !== undefined) {
          const units = netUnits(own);
          if (units === null || units <= 0) continue; // no longer held / untracked → don't write a stale value
          if (unitsIncomplete(own)) continue; // part of it has no quantity: units x price would drop the rest
          rec = { ...rec, amount: units * rec.price };
        }
        recs.push(rec);
      }
      persisted = recs.length;
      if (written) written.splice(0, written.length, ...recs.map((e) => e.holdingId));
      return {
        ops: recs.map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "put", value: e })),
        patch: { holdingEvents: recs.reduce((list, e) => this.replace(list, e), this.state.holdingEvents) },
      };
    });
    return persisted;
  }
  /** Apply a wallet refresh (domain/wallets planWalletRefresh) in ONE atomic commit: the new
   *  holdings and every value together. Decided against STORAGE inside the lock, not this tab's
   *  memory: the reads took seconds, and another tab sharing the database (which this tab's memory
   *  doesn't see until a reload) may meanwhile have created the same holding, stopped tracking
   *  one, removed the account, or entered or edited today's value. A holding that already exists
   *  is reused, never rewritten; a value for a holding that is archived or gone, or whose account
   *  is, is dropped; a day the user entered or edited a value for by hand is left alone. Returns
   *  the names of the holdings actually created, how many existing ones got a value, and the ids
   *  of every holding that got one. */
  async applyWalletRefresh(plan: Pick<WalletPlan, "date" | "create" | "valuations">): Promise<{ created: string[]; updated: number; written: string[] }> {
    let result: { created: string[]; updated: number; written: string[] } = { created: [], updated: 0, written: [] };
    if (plan.create.length === 0 && plan.valuations.length === 0) return result;
    await this.commit(async () => {
      const [storedHoldings, storedAccounts, storedEvents] = await Promise.all([
        this.repo.holdings.getAll(),
        this.repo.accounts.getAll(),
        this.repo.holdingEvents.getAll(),
      ]);
      // Each holding's events as storage has them now (another tab may have edited one since).
      const storedByHolding = new Map<string, HoldingEvent[]>();
      for (const e of storedEvents) {
        const list = storedByHolding.get(e.holdingId);
        if (list) list.push(e);
        else storedByHolding.set(e.holdingId, [e]);
      }
      const liveAccounts = new Set(storedAccounts.filter((a) => !a.archived).map((a) => a.id));
      const byId = new Map(storedHoldings.map((h) => [h.id, h]));
      const remap = new Map<string, string | null>(); // planned id → the holding to use, or null to drop
      const create: Holding[] = [];
      for (const h of plan.create) {
        if (!h.onchain || !h.accountId || !liveAccounts.has(h.accountId)) {
          remap.set(h.id, null);
          continue;
        }
        const same = byId.get(h.id); // created meanwhile (another tab, or a sync from another device)
        if (same) {
          remap.set(h.id, same.id); // usable() below drops it if it is archived
          continue;
        }
        byId.set(h.id, h);
        create.push(h);
      }
      const usable = (id: string): Holding | undefined => {
        const h = byId.get(id);
        return h && !h.archived && h.accountId !== undefined && liveAccounts.has(h.accountId) ? h : undefined;
      };
      const recs: HoldingEvent[] = [];
      const touched = new Map<string, Holding>();
      for (const v of plan.valuations) {
        const target = remap.has(v.holdingId) ? remap.get(v.holdingId) : v.holdingId;
        const h = target ? usable(target) : undefined;
        if (!h) continue;
        // Entered or edited by hand that day, or hidden by a value or trade dated after it.
        const slot = refreshTarget(storedByHolding.get(h.id) ?? [], h.id, plan.date);
        if ("reason" in slot) continue;
        recs.push({ ...v, id: slot.id, date: slot.date, holdingId: h.id });
        touched.set(h.id, h);
      }
      const createdIds = new Set(create.map((h) => h.id));
      result = { created: create.map((h) => h.name), updated: recs.filter((e) => !createdIds.has(e.holdingId)).length, written: recs.map((e) => e.holdingId) };
      // This tab's view: the new holdings, plus any holding another tab created that now gets a
      // value here (so the value is never shown against a holding this tab doesn't know).
      const known = new Set(this.state.holdings.map((h) => h.id));
      const toView = [...create, ...[...touched.values()].filter((h) => !known.has(h.id) && !createdIds.has(h.id))];
      return {
        ops: [
          ...create.map((h): BatchOp => ({ collection: Collections.holdings, op: "put", value: h })),
          ...recs.map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "put", value: e })),
        ],
        patch: {
          holdings: toView.reduce((list, h) => this.replace(list, h), this.state.holdings),
          holdingEvents: recs.reduce((list, e) => this.replace(list, e), this.state.holdingEvents),
        },
      };
    });
    return result;
  }

  /** Reconcile a holding to a known QUANTITY: replace its `opening` event(s) with
   *  a single units-bearing opening (so live pricing can value it as units ×
   *  price). Leaves buys/sells/dividends/valuations intact. One atomic commit.
   *  The earliest opening is rewritten under its own id, not deleted and added anew: a merge
   *  never deletes, so a new id made a device that still had the old opening count both, with
   *  no conflict to review (BUG-03). Under the same id the two versions are one conflict. */
  async setOpeningPosition(
    holdingId: string,
    opts: { units: number; cost?: number; date: string },
  ): Promise<void> {
    await this.commit(() => {
      const isOldOpening = (e: HoldingEvent): boolean => e.holdingId === holdingId && e.type === "opening";
      const kept = eventsInOrder(this.state.holdingEvents.filter(isOldOpening), false)[0];
      // A holding's first opening gets an id made from the holding's (BUG-03): two devices that
      // each set the quantity of a holding with none then write ONE record in two versions, a
      // conflict to choose from, instead of two openings that a merge keeps and adds up. Taken
      // by another record already (one edited into another kind): a fresh id, as before.
      const fixed = `opening-${holdingId}`;
      const rec: HoldingEvent = {
        id: kept?.id ?? (this.state.holdingEvents.some((e) => e.id === fixed) ? newId() : fixed),
        holdingId,
        date: opts.date,
        type: "opening",
        units: opts.units,
        amount: opts.cost,
        createdAt: new Date().toISOString(),
      };
      return {
        ops: [
          ...this.state.holdingEvents
            .filter((e) => isOldOpening(e) && e.id !== rec.id)
            .map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: e.id })),
          { collection: Collections.holdingEvents, op: "put", value: rec },
        ],
        patch: {
          holdingEvents: this.replace(this.state.holdingEvents.filter((e) => !isOldOpening(e)), rec),
        },
      };
    });
  }

  /** Apply a reviewed holdings-import plan in ONE atomic commit: create new
   *  holdings, delete the opening estimates the import supersedes, and insert the
   *  new events (deterministic ids → re-applying is a no-op). Re-validated against
   *  post-serialization state inside the lock: a planned merge INTO an existing
   *  holding that was deleted while the preview was open is skipped rather than
   *  writing orphan events. Returns how many holdings/events were actually written. */
  async applyImport(
    plan: ImportPlan,
    opts: { label?: string } = {},
  ): Promise<{ holdings: number; events: number; batch: ImportBatch | null }> {
    let written = { holdings: 0, events: 0 };
    let batch: ImportBatch | null = null;
    await this.commit(() => {
      const now = new Date().toISOString();
      const addedEventIds: string[] = []; // events this import inserts (for undo)
      const replacedOpenings: HoldingEvent[] = []; // full events it deletes (to restore on undo)
      const liveHoldingIds = new Set(this.state.holdings.map((h) => h.id));
      const liveAccountIds = new Set(this.state.accounts.map((a) => a.id));
      const livePersonIds = new Set(this.state.people.map((pp) => pp.id));
      // Every event id already in the DB — so a re-import (or a concurrent second
      // preview) never re-inserts or overwrites an existing event.
      const existingEventIds = new Set(this.state.holdingEvents.map((e) => e.id));
      // Live holdings indexed by (account, normalised ticker) so a NEW draft can be
      // re-matched to a holding that a concurrent tab/preview already created since the
      // plan was built — merging into it instead of creating a duplicate (M1). ONLY
      // holdings that did NOT exist when the plan was built are eligible: re-matching
      // into a holding the user SAW at plan time would silently defeat an explicit
      // "create new" choice (N1) or hijack an unrelated same-ticker holding (N4).
      const knownAtPlan = new Set(plan.knownHoldingIds);
      const norm = (s: string): string => s.trim().toLowerCase();
      const acctTickerKey = (accountId: string | undefined, ticker: string): string => `${accountId ?? ""}|${norm(ticker)}`;
      const liveByAcctTicker = new Map<string, string>(); // key -> holdingId (holdings created since the plan was built)
      for (const h of this.state.holdings) {
        if (h.archived || !h.ticker || knownAtPlan.has(h.id)) continue;
        const k = acctTickerKey(h.accountId, h.ticker);
        if (!liveByAcctTicker.has(k)) liveByAcctTicker.set(k, h.id);
      }
      const ops: BatchOp[] = [];
      const newHoldings: Holding[] = [];
      const putEvents = new Map<string, HoldingEvent>();
      const deleteIds = new Set<string>();
      for (const p of plan.holdings) {
        // Resolve which live holding this plan entry writes into (creating it if new).
        let targetHoldingId: string;
        let fromHoldingId: string; // the id the plan's events were built under
        if (p.draft) {
          if (liveHoldingIds.has(p.draft.id)) continue; // this exact draft already applied
          fromHoldingId = p.draft.id;
          // Account deleted while the preview was open → keep the holding but unassign it.
          const accountId = p.draft.accountId && liveAccountIds.has(p.draft.accountId) ? p.draft.accountId : undefined;
          // M1: a concurrent preview may have created this (account, ticker) already.
          // Skip the re-match if F6 changed the account (accountId !== the draft's
          // original), else the fallback key could hijack a bystander holding (N4).
          const matchId =
            p.draft.ticker && accountId === p.draft.accountId
              ? liveByAcctTicker.get(acctTickerKey(accountId, p.draft.ticker))
              : undefined;
          if (matchId) {
            targetHoldingId = matchId; // merge into the existing holding, don't duplicate
          } else {
            // Create it, dropping a dangling account (F6) and a deleted owner (M3).
            const draft: Holding = {
              ...p.draft,
              accountId,
              personId: livePersonIds.has(p.draft.personId) ? p.draft.personId : "shared",
            };
            newHoldings.push(draft);
            ops.push({ collection: Collections.holdings, op: "put", value: draft });
            liveHoldingIds.add(draft.id);
            if (draft.ticker) liveByAcctTicker.set(acctTickerKey(draft.accountId, draft.ticker), draft.id);
            targetHoldingId = draft.id;
          }
        } else if (p.existingHoldingId && liveHoldingIds.has(p.existingHoldingId)) {
          targetHoldingId = p.existingHoldingId;
          fromHoldingId = p.existingHoldingId;
        } else {
          continue; // merge target vanished during the preview → skip (no orphans)
        }

        for (const id of p.replacedOpeningIds) {
          if (deleteIds.has(id)) continue;
          const ev = this.state.holdingEvents.find((e) => e.id === id);
          if (!ev) continue; // already gone (stale re-apply) → don't emit a no-op delete
          replacedOpenings.push(ev); // capture the FULL event so undo can restore it
          deleteIds.add(id);
          ops.push({ collection: Collections.holdingEvents, op: "delete", id });
        }
        for (const e of p.newEvents) {
          // Retarget the event to the resolved holding (identity unless M1 re-matched a
          // draft into a different live holding), then skip it if that id already exists
          // (idempotent re-import / concurrent-preview race) or repeats within this plan.
          const rec = retargetImportEvent(e, fromHoldingId, targetHoldingId, now);
          if (existingEventIds.has(rec.id) || putEvents.has(rec.id) || deleteIds.has(rec.id)) continue;
          putEvents.set(rec.id, rec);
          addedEventIds.push(rec.id);
          ops.push({ collection: Collections.holdingEvents, op: "put", value: rec });
        }
      }
      if (ops.length === 0) return { ops, patch: {} };
      // Rebuild the events list in ONE pass (O(E + changes)), not replace/filter per
      // event (O(changes × E)) — an import can carry thousands of events.
      const holdingEvents: HoldingEvent[] = [];
      for (const e of this.state.holdingEvents) {
        if (deleteIds.has(e.id)) continue;
        const upd = putEvents.get(e.id);
        if (upd) {
          holdingEvents.push(upd);
          putEvents.delete(e.id);
        } else {
          holdingEvents.push(e);
        }
      }
      for (const rec of putEvents.values()) holdingEvents.push(rec);
      written = {
        holdings: newHoldings.length,
        events: ops.filter((o) => o.collection === Collections.holdingEvents && o.op === "put").length,
      };
      // Record an undo batch (device-local, stripped from backup/sync) IN THE SAME atomic
      // write, so the record can never desync from the data it describes.
      if (written.holdings + written.events > 0) {
        batch = {
          id: newId(),
          createdAt: this.nextBatchAt(),
          label: opts.label?.trim() || "CSV import",
          kind: "holdings",
          createdHoldingIds: newHoldings.map((h) => h.id),
          addedEventIds,
          replacedOpenings,
          counts: { ...written },
        };
        ops.push({ collection: Collections.importBatches, op: "put", value: batch });
      }
      return { ops, patch: { holdings: [...this.state.holdings, ...newHoldings], holdingEvents } };
    });
    // Best-effort retention: keep the undo log small (local-only, no long-term value).
    if (batch) await this.pruneImportBatches();
    return { ...written, batch };
  }

  /** Apply a reviewed TRANSACTION-import plan in ONE atomic commit: create the accounts /
   *  categories / people the plan invented for unknown banks, categories and owners, then
   *  insert the transactions (deterministic ids → re-applying the same file is a no-op).
   *  Re-validated against post-serialization state inside the lock: a row whose account
   *  was deleted while the preview was open is skipped rather than orphaned, and a
   *  transaction id that already exists is never overwritten. Returns what was written
   *  plus the undo batch. */
  async applyTransactionImport(
    plan: TxnImportPlan,
    opts: { label?: string } = {},
  ): Promise<{
    transactions: number;
    accounts: number;
    categories: number;
    people: number;
    /** Reasons for rows the review accepted but the write could not apply (the world
     *  changed meanwhile) — surfaced so the count is never silently short. */
    dropped: string[];
    batch: ImportBatch | null;
  }> {
    let written = { transactions: 0, accounts: 0, categories: 0, people: 0 };
    let batch: ImportBatch | null = null;
    let dropped: string[] = [];
    await this.commit(async () => {
      const now = new Date().toISOString();
      const author = this.state.settings.author;
      const ops: BatchOp[] = [];
      // VALIDATE against storage, not this tab's memory. Tabs share the database and get no
      // cross-tab refresh, so a sibling tab can delete the target account or re-denominate it
      // while the review sits open — and validating from memory then wrote a transaction pointing
      // at an account that no longer exists, or an INR amount into a now-USD account, instead of
      // dropping the row as this method promises. (The in-memory patch below is still built from
      // `this.state`: it is this tab's VIEW, which may lag until a reload. The DATA written, and
      // every decision about what to write, comes from storage.)
      const [storedAccounts, storedPeople, storedCategories, storedTxns] = await Promise.all([
        this.repo.accounts.getAll(),
        this.repo.people.getAll(),
        this.repo.categories.getAll(),
        this.repo.transactions.getAll(),
      ]);

      // --- entities the plan creates (skip any a concurrent tab already created) ---
      // Convergence identity for an account is name + CURRENCY + OWNER, not the name alone.
      // Same display names are legal and normal here — each person can have an "IBKR" — so a
      // name-only match let a row planned for Meera's new account be posted into Ravi's existing
      // one whenever a concurrent tab had created that name first. The ids are then re-keyed to
      // that account, so a later re-import dedups against the wrong one and never repairs it.
      // A person, by contrast, IS identified by name, so that map stays as it was.
      const accountKey = (a: { name: string; currency: string; personId: string }): string =>
        `${a.name.trim().toLowerCase()}\u0000${a.currency}\u0000${a.personId}`;
      const liveAccountsByKey = new Map<string, Account>();
      for (const a of storedAccounts) {
        if (!liveAccountsByKey.has(accountKey(a))) liveAccountsByKey.set(accountKey(a), a); // first wins
      }
      const livePeopleByName = new Map<string, Person>();
      for (const p of storedPeople) {
        const k = p.name.trim().toLowerCase();
        if (!livePeopleByName.has(k)) livePeopleByName.set(k, p); // first wins, as the planner does
      }
      const liveCategoryIds = new Set(storedCategories.map((c) => c.id));
      /** planned id -> the id actually used (an existing same-named entity wins). */
      const accountIdMap = new Map<string, string>();
      const personIdMap = new Map<string, string>();
      const newAccounts: Account[] = [];
      const newPeople: Person[] = [];
      const newCategories: Category[] = [];

      // PEOPLE FIRST: a created account can be owned by a person this same import creates,
      // so that person must already be resolvable when the account is validated below
      // (checking only `state.people` downgraded every such account to SHARED).
      for (const p of plan.newPeople) {
        const existing = livePeopleByName.get(p.name.trim().toLowerCase());
        if (existing) {
          personIdMap.set(p.id, existing.id);
          continue;
        }
        newPeople.push(p);
        livePeopleByName.set(p.name.trim().toLowerCase(), p);
        ops.push({ collection: Collections.people, op: "put", value: p });
      }
      /** Owners that will exist after this commit: already-stored + created here. */
      const ownerExists = (id: Owner): boolean =>
        id === SHARED || storedPeople.some((p) => p.id === id) || newPeople.some((p) => p.id === id);
      for (const a of plan.newAccounts) {
        // Resolve the owner FIRST: convergence must compare the account's real owner (a
        // same-named person created by a concurrent tab is the SAME owner), or an account would
        // look different from an identical one purely because the person row is new.
        const owner = personIdMap.get(a.personId) ?? a.personId;
        const existing = liveAccountsByKey.get(accountKey({ ...a, personId: owner }));
        if (existing) {
          accountIdMap.set(a.id, existing.id); // converge on the account that already exists
          continue;
        }
        // Fall back to SHARED only if that owner genuinely won't exist after this commit.
        const rec: Account = { ...a, personId: ownerExists(owner) ? owner : SHARED };
        newAccounts.push(rec);
        // Keyed the same way, and first-wins, so two planned accounts differing only by owner both
        // get created instead of the second silently folding into the first.
        if (!liveAccountsByKey.has(accountKey(rec))) liveAccountsByKey.set(accountKey(rec), rec);
        ops.push({ collection: Collections.accounts, op: "put", value: rec });
      }
      // Categories: keep the plan's ids (they're referenced by the transactions) but drop a
      // subcategory whose parent vanished mid-preview to top-level rather than orphaning it.
      const plannedCategoryIds = new Set(plan.newCategories.map((c) => c.id));
      for (const c of plan.newCategories) {
        if (liveCategoryIds.has(c.id)) continue; // already applied
        const parentOk = !c.parentId || liveCategoryIds.has(c.parentId) || plannedCategoryIds.has(c.parentId);
        const rec: Category = parentOk ? c : { ...c, parentId: undefined };
        newCategories.push(rec);
        ops.push({ collection: Collections.categories, op: "put", value: rec });
      }

      // --- transactions ---
      const liveAccountIds = new Set([...storedAccounts.map((a) => a.id), ...newAccounts.map((a) => a.id)]);
      const livePersonIds = new Set([...storedPeople.map((p) => p.id), ...newPeople.map((p) => p.id)]);
      const validCategoryIds = new Set([...liveCategoryIds, ...newCategories.map((c) => c.id)]);
      const existingTxnIds = new Set(storedTxns.map((t) => t.id));
      // Every account the rows can land in, by id — the currency check below runs per ROW, and a
      // linear scan there made a large import quadratic inside the write lock.
      const accountsForWrite = new Map<string, Account>();
      for (const a of storedAccounts) accountsForWrite.set(a.id, a);
      for (const a of newAccounts) accountsForWrite.set(a.id, a);
      const addedTransactionIds: string[] = [];
      const records: Transaction[] = [];
      // Rows the PLAN accepted but this commit cannot write (the world changed while the
      // preview was open). Counted and returned so the UI can report them instead of
      // silently writing fewer transactions than the review promised.
      const droppedAtWrite: string[] = [];
      for (const t of plan.transactions) {
        // Re-point to the converged account/person (an existing same-named entity).
        const accountId = accountIdMap.get(t.accountId) ?? t.accountId;
        if (!liveAccountIds.has(accountId)) {
          droppedAtWrite.push(`${t.date}: its account was deleted while the import was open`);
          continue; // don't orphan the row onto a dead account
        }
        const account = accountsForWrite.get(accountId);
        // A transaction posts in its ACCOUNT's currency. If convergence landed this row in
        // an account of a DIFFERENT currency than the plan assumed, the amount is no longer
        // meaningful (INR 50,000 must never be written as USD 50,000) — skip it, exactly as
        // the plan's own currency guard would have.
        if (account && account.currency !== t.currency) {
          droppedAtWrite.push(
            `${t.date}: "${account.name}" is ${account.currency}, but the row is ${t.currency}`,
          );
          continue;
        }
        const personId = personIdMap.get(t.personId) ?? t.personId;
        // The id encodes the ORIGINAL account; re-point it too so dedup keys off the
        // account the row actually lands in (matching importTxnIdPrefix).
        const id =
          accountId === t.accountId
            ? t.id
            : t.id.replace(importTxnIdPrefix(t.accountId), importTxnIdPrefix(accountId));
        if (existingTxnIds.has(id)) continue; // idempotent: a previous import already wrote this row
        existingTxnIds.add(id);
        const rec: Transaction = {
          ...t,
          id,
          accountId,
          personId: personId === SHARED || livePersonIds.has(personId) ? personId : SHARED,
          currency: account?.currency ?? t.currency,
          categoryId: t.categoryId && validCategoryIds.has(t.categoryId) ? t.categoryId : undefined,
          updatedAt: now,
          author,
        };
        records.push(rec);
        addedTransactionIds.push(rec.id);
        ops.push({ collection: Collections.transactions, op: "put", value: rec });
      }
      dropped = droppedAtWrite;

      // No transaction survived (everything was already imported, or dropped above)? Then
      // the accounts/categories/people existed only to host those rows — writing them would
      // leave empty records behind while the UI truthfully reports "nothing new". Make the
      // whole thing a real no-op instead: no writes, no batch, no version bump.
      if (records.length === 0) {
        dropped = droppedAtWrite;
        return { ops: [], patch: {} };
      }
      written = {
        transactions: records.length,
        accounts: newAccounts.length,
        categories: newCategories.length,
        people: newPeople.length,
      };
      // Record the undo batch in the SAME atomic write, so it can never desync from the
      // data it describes. Device-local: stripped from backup/sync.
      batch = {
        id: newId(),
        createdAt: this.nextBatchAt(),
        label: opts.label?.trim() || "CSV import",
        kind: "transactions",
        createdHoldingIds: [],
        addedEventIds: [],
        replacedOpenings: [],
        addedTransactionIds,
        createdAccountIds: newAccounts.map((a) => a.id),
        createdCategoryIds: newCategories.map((c) => c.id),
        createdPersonIds: newPeople.map((p) => p.id),
        counts: {
          holdings: 0,
          events: 0,
          transactions: written.transactions,
          accounts: written.accounts,
          categories: written.categories,
          people: written.people,
        },
      };
      ops.push({ collection: Collections.importBatches, op: "put", value: batch });

      return {
        ops,
        patch: {
          accounts: [...this.state.accounts, ...newAccounts],
          people: [...this.state.people, ...newPeople],
          categories: [...this.state.categories, ...newCategories],
          transactions: [...this.state.transactions, ...records],
        },
      };
    });
    if (batch) await this.pruneImportBatches();
    return { ...written, dropped, batch };
  }

  /** A strictly-increasing `createdAt` for a new import batch: real time, unless a batch
   *  already exists at that millisecond (or later), in which case the previous stamp + 1ms.
   *  Undo records are ordered and keep-capped by `createdAt` alone, so equal stamps would
   *  make "newest" arbitrary — and prune could then delete the newest batch instead of the
   *  oldest, silently dropping the undo for the import just made. */
  private nextBatchAt(): string {
    const now = new Date().toISOString();
    let at = now;
    if (now <= this.lastBatchAt) {
      // Bump by 1ms. A corrupted/non-ISO stored stamp would make Date() NaN and throw on
      // toISOString(), which would take BOTH importers down — fall back to real time.
      const prev = new Date(this.lastBatchAt).getTime();
      at = Number.isFinite(prev) ? new Date(prev + 1).toISOString() : now;
    }
    this.lastBatchAt = at;
    return at;
  }

  /** Recent, still-valid CSV imports, newest first (device-local; never synced/backed
   *  up). Expired ones (past the TTL) are filtered from the result and swept by
   *  pruneImportBatches on init / next import — undo is a short-term convenience. */
  async listImportBatches(): Promise<ImportBatch[]> {
    const cutoff = new Date(Date.now() - IMPORT_BATCH_TTL_DAYS * DAY_MS).toISOString();
    const all = await this.adapter.collection<ImportBatch>(Collections.importBatches).getAll();
    return all
      .filter((b) => b.createdAt >= cutoff)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .slice(0, IMPORT_BATCH_KEEP);
  }

  /** Delete import-undo records that are expired (older than the TTL) OR beyond the keep
   *  cap, so the local log is both time- and count-bounded and never grows forever. Runs
   *  on init and after each import; writes DIRECTLY (not via commit) so sweeping this
   *  local-only, stripped collection never bumps the sync version. */
  private async pruneImportBatches(): Promise<void> {
    const cutoff = new Date(Date.now() - IMPORT_BATCH_TTL_DAYS * DAY_MS).toISOString();
    const all = (await this.adapter.collection<ImportBatch>(Collections.importBatches).getAll()).sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
    ); // newest first
    // Seed the monotonic stamp from persistence (this runs on init) so a batch created
    // right after a reload still sorts after the ones already stored.
    if (all[0] && all[0].createdAt > this.lastBatchAt) this.lastBatchAt = all[0].createdAt;
    const stale = all.filter((b, i) => b.createdAt < cutoff || i >= IMPORT_BATCH_KEEP);
    if (stale.length > 0) {
      await this.adapter.batch(stale.map((b) => ({ collection: Collections.importBatches, op: "delete", id: b.id })));
    }
  }

  /** Undo one import: remove the transactions it added, delete only the holdings it
   *  CREATED that have no other events left (a holding you've since added your own
   *  transactions to is kept — just its imported rows go), and restore any opening
   *  estimate it replaced. Atomic. Returns what was reverted, or null if the batch is gone. */
  async undoImportBatch(batchId: string): Promise<UndoResult | null> {
    const batch = await this.adapter.collection<ImportBatch>(Collections.importBatches).get(batchId);
    if (!batch) return null;
    // A transaction import reverts different collections — same contract (null = nothing
    // left to revert), same atomicity, so it gets its own focused path.
    if (batch.kind === "transactions") return this.undoTransactionBatch(batch);
    let reverted: { holdings: number; events: number } | null = null;
    await this.commit(() => {
      const addedSet = new Set(batch.addedEventIds);
      const existingEventIds = new Set(this.state.holdingEvents.map((e) => e.id));
      const liveHoldingIds = new Set(this.state.holdings.map((h) => h.id));
      // An auto price-refresh valuation isn't the user's own data — it's derived from the
      // (now-being-removed) position. It must NOT keep an import-created holding alive, and
      // it must be cleaned up WITH that holding (a user-edited valuation drops this note, so
      // it counts as real data and is preserved).
      // A created holding is deleted unless a GENUINE user event survives (not the import's
      // rows, not an auto valuation) — so a holding that only got auto-priced still reverts.
      const userRemaining = new Map<string, number>();
      for (const e of this.state.holdingEvents) {
        if (addedSet.has(e.id) || isAutoMark(e)) continue;
        userRemaining.set(e.holdingId, (userRemaining.get(e.holdingId) ?? 0) + 1);
      }
      const holdingsToDelete = new Set(
        batch.createdHoldingIds.filter((hid) => liveHoldingIds.has(hid) && (userRemaining.get(hid) ?? 0) === 0),
      );
      // Remove the import's transactions AND every event of a holding being deleted
      // (including its auto-valuations) — otherwise those valuations orphan a dead holding.
      const delEventIds = new Set<string>();
      for (const id of batch.addedEventIds) if (existingEventIds.has(id)) delEventIds.add(id);
      for (const e of this.state.holdingEvents) if (holdingsToDelete.has(e.holdingId)) delEventIds.add(e.id);
      const removedImportEvents = batch.addedEventIds.filter((id) => existingEventIds.has(id)).length;
      const reinsert = batch.replacedOpenings.filter(
        (ev) => !existingEventIds.has(ev.id) && liveHoldingIds.has(ev.holdingId) && !holdingsToDelete.has(ev.holdingId),
      );

      // Nothing left to revert (already undone, e.g. a concurrent double-undo) → do a
      // true no-op: don't bump the sync version. The stale batch record is swept below
      // via a direct write (like prune), so it doesn't dirty the synced document.
      if (delEventIds.size === 0 && holdingsToDelete.size === 0 && reinsert.length === 0) {
        return { ops: [], patch: {} };
      }

      const ops: BatchOp[] = [];
      for (const id of delEventIds) ops.push({ collection: Collections.holdingEvents, op: "delete", id });
      for (const hid of holdingsToDelete) ops.push({ collection: Collections.holdings, op: "delete", id: hid });
      for (const ev of reinsert) ops.push({ collection: Collections.holdingEvents, op: "put", value: ev });
      ops.push({ collection: Collections.importBatches, op: "delete", id: batchId });

      const holdingEvents = this.state.holdingEvents.filter((e) => !delEventIds.has(e.id)).concat(reinsert);
      const holdings = this.state.holdings.filter((h) => !holdingsToDelete.has(h.id));
      reverted = { holdings: holdingsToDelete.size, events: removedImportEvents };
      return { ops, patch: { holdings, holdingEvents } };
    });
    // If there was nothing to revert, the batch record may still linger (e.g. it was
    // read before a concurrent undo consumed it) → sweep it locally without a version bump.
    if (reverted === null) {
      await this.adapter.batch([{ collection: Collections.importBatches, op: "delete", id: batchId }]);
    }
    return reverted;
  }

  /** Undo one TRANSACTION import: remove the transactions it added, then delete the
   *  accounts / categories / people it created — but ONLY those nothing else references
   *  any more (an account you've since recorded your own transactions in, or a category
   *  you've reused, is KEPT; just the imported rows go). Atomic; returns null when
   *  there's nothing left to revert (e.g. a concurrent double-undo). */
  private async undoTransactionBatch(batch: ImportBatch): Promise<UndoResult | null> {
    let reverted: UndoResult | null = null;
    await this.commit(() => {
      const addedIds = new Set(batch.addedTransactionIds ?? []);
      const liveTxnIds = new Set(this.state.transactions.map((t) => t.id));
      const removeTxnIds = new Set([...addedIds].filter((id) => liveTxnIds.has(id)));
      // What SURVIVES the undo decides whether a created entity can go.
      const remaining = this.state.transactions.filter((t) => !removeTxnIds.has(t.id));

      // Reference sets built in ONE pass over the survivors, not one scan per created id: an
      // import that creates 20 accounts against 50k transactions was ~1M comparisons inside the
      // write lock, all of it re-deriving the same answer.
      const referencedAccountIds = new Set<string>();
      const referencedPersonIds = new Set<string>();
      const referencedCategoryIds = new Set<string>();
      for (const t of remaining) {
        referencedAccountIds.add(t.accountId);
        if (t.transferToAccountId) referencedAccountIds.add(t.transferToAccountId);
        referencedPersonIds.add(t.personId);
        for (const id of t.sharedWith ?? []) referencedPersonIds.add(id); // a split member is referenced too
        if (t.categoryId) referencedCategoryIds.add(t.categoryId);
      }
      for (const h of this.state.holdings) {
        if (h.accountId) referencedAccountIds.add(h.accountId);
        // A holding's cash link counts its trades in that account: removing it would drop them.
        if (h.cashAccountId) referencedAccountIds.add(h.cashAccountId);
        referencedPersonIds.add(h.personId);
      }
      for (const a of this.state.accounts) {
        if (a.autopay?.fromAccountId) referencedAccountIds.add(a.autopay.fromAccountId);
      }
      const liveAccountIdSet = new Set(this.state.accounts.map((a) => a.id));
      const accountsToDelete = new Set(
        (batch.createdAccountIds ?? []).filter(
          (id) => liveAccountIdSet.has(id) && !referencedAccountIds.has(id),
        ),
      );
      // A created category goes only if NOTHING surviving needs it:
      //  (a) no surviving transaction is tagged with it, and
      //  (b) no child of it survives — otherwise that child would be left with a dangling
      //      parentId (it happens when another import's rows use a SUBcategory of a parent
      //      this batch created: the sub is referenced, the parent isn't, but the parent
      //      must stay). Resolved to a fixpoint so a whole surviving branch is protected.
      const liveCategoryIdSet = new Set(this.state.categories.map((c) => c.id));
      const createdCats = (batch.createdCategoryIds ?? []).filter((id) => liveCategoryIdSet.has(id));
      const categoriesToDelete = new Set(createdCats.filter((id) => !referencedCategoryIds.has(id)));
      const childrenByParent = new Map<string, string[]>();
      for (const c of this.state.categories) {
        if (!c.parentId) continue;
        const kids = childrenByParent.get(c.parentId);
        if (kids) kids.push(c.id);
        else childrenByParent.set(c.parentId, [c.id]);
      }
      for (let changed = true; changed; ) {
        changed = false;
        for (const id of [...categoriesToDelete]) {
          const survivingChild = (childrenByParent.get(id) ?? []).some((kid) => !categoriesToDelete.has(kid));
          if (survivingChild) {
            categoriesToDelete.delete(id); // keep the parent so its child never dangles
            changed = true;
          }
        }
      }
      // Owners of accounts that SURVIVE this undo still count as referenced (an owner of an
      // account we're about to delete does not) — so this one narrowing needs the delete set.
      for (const a of this.state.accounts) {
        if (!accountsToDelete.has(a.id)) referencedPersonIds.add(a.personId);
      }
      const livePersonIdSet = new Set(this.state.people.map((p) => p.id));
      const peopleToDelete = new Set(
        (batch.createdPersonIds ?? []).filter(
          (id) => livePersonIdSet.has(id) && !referencedPersonIds.has(id),
        ),
      );

      // Nothing left to revert → true no-op (no version bump). The stale batch record is
      // swept by the caller with a direct write, so it doesn't dirty the synced document.
      if (
        removeTxnIds.size === 0 &&
        accountsToDelete.size === 0 &&
        categoriesToDelete.size === 0 &&
        peopleToDelete.size === 0
      ) {
        return { ops: [], patch: {} };
      }

      const ops: BatchOp[] = [];
      for (const id of removeTxnIds) ops.push({ collection: Collections.transactions, op: "delete", id });
      for (const id of accountsToDelete) ops.push({ collection: Collections.accounts, op: "delete", id });
      for (const id of categoriesToDelete) ops.push({ collection: Collections.categories, op: "delete", id });
      for (const id of peopleToDelete) ops.push({ collection: Collections.people, op: "delete", id });
      ops.push({ collection: Collections.importBatches, op: "delete", id: batch.id });

      reverted = {
        holdings: 0,
        events: 0,
        transactions: removeTxnIds.size,
        accounts: accountsToDelete.size,
        categories: categoriesToDelete.size,
        people: peopleToDelete.size,
      };
      return {
        ops,
        patch: {
          transactions: remaining,
          accounts: this.state.accounts.filter((a) => !accountsToDelete.has(a.id)),
          categories: this.state.categories.filter((c) => !categoriesToDelete.has(c.id)),
          people: this.state.people.filter((p) => !peopleToDelete.has(p.id)),
        },
      };
    });
    if (reverted === null) {
      await this.adapter.batch([{ collection: Collections.importBatches, op: "delete", id: batch.id }]);
    }
    return reverted;
  }

  // -- settings & FX -------------------------------------------------------
  // Settings are device-local and excluded from snapshots, so changing them
  // does NOT bump the sync version or mark the document dirty.
  async saveSettings(change: Partial<AppSettings> | ((stored: AppSettings) => Partial<AppSettings>)): Promise<void> {
    return this.exclusive(async () => {
      // Deep-merge the nested `drive` object so a partial update (e.g. just the API key)
      // doesn't drop sibling fields (the client id) — rapid paste of both fields would
      // otherwise clobber the first. To CLEAR `drive`, pass it explicitly as undefined.
      //
      // Merged onto the STORED row, and OMITTED from the patch when the caller didn't mention
      // it. Rebuilding it from `this.state.settings` re-asserted a stale copy on every
      // unrelated settings change, so a second tab's folder pick was silently reverted — or
      // the whole Drive config erased, leaving the device quietly local-only after a reload.
      const stored = await this.settingsRow();
      const base = stored ?? this.state.settings;
      // A change given as a function is worked out from the STORED settings inside the lock, so a
      // list another tab changed meanwhile (the wallet token lists) isn't replaced by this tab's
      // older copy.
      const patch = typeof change === "function" ? change(base) : change;
      const drivePatch: Partial<AppSettings> =
        "drive" in patch
          ? { drive: patch.drive === undefined ? undefined : { ...base.drive, ...patch.drive } }
          : {};
      // `importAliases` accumulates across imports, so a patch MERGES into the stored map rather
      // than replacing it (same reasoning as `drive` above).
      const aliasPatch: Partial<AppSettings> =
        "importAliases" in patch
          ? { importAliases: { ...base.importAliases, ...patch.importAliases } }
          : {};
      const next = await this.nextSettings({ ...patch, ...drivePatch, ...aliasPatch }, { stored });
      await this.adapter.collection<AppSettings>(Collections.settings).put(next);
      this.emit({ settings: next, fx: this.computeFx(this.state.fxRates, next) });
    });
  }

  /** Set or clear a single FX override, reading the LATEST persisted overrides
   *  (not a stale UI closure) so rapid edits to different currencies don't drop
   *  each other. `rate <= 0`/null clears the override (back to the live rate). */
  async setFxOverride(code: CurrencyCode, rate: number | null): Promise<void> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      const fxOverrides = { ...(stored?.fxOverrides ?? this.state.settings.fxOverrides) };
      if (rate === null || !Number.isFinite(rate) || rate <= 0) delete fxOverrides[code];
      else fxOverrides[code] = rate;
      const next = await this.nextSettings({ fxOverrides }, { stored });
      await this.adapter.collection<AppSettings>(Collections.settings).put(next);
      this.emit({ settings: next, fx: this.computeFx(this.state.fxRates, next) });
    });
  }

  async cacheFxRates(table: FxTable): Promise<void> {
    return this.exclusive(async () => {
      const date = todayIso();
      // Deterministic per-day id → refreshing twice the same day overwrites the
      // row instead of leaving two snapshots with the same date.
      const snap: FxRateSnapshot = { id: `fx-${date}`, date, base: table.base, rates: table.rates };
      const fxRates = this.replace(
        this.state.fxRates.filter((r) => r.date !== snap.date),
        snap,
      );
      const settings = await this.nextSettings({ fxUpdatedAt: new Date().toISOString() });
      // Write the rate snapshot AND the settings touch in one atomic batch.
      await this.adapter.batch([
        { collection: Collections.fxRates, op: "put", value: snap },
        { collection: Collections.settings, op: "put", value: settings },
      ]);
      this.emit({ fxRates, settings, fx: this.computeFx(fxRates, settings) });
    });
  }

  // -- snapshot (backup / sync) -------------------------------------------
  // DEVICE-LOCAL collections excluded from snapshots: `settings` (deviceId,
  // Drive config, vault salt, display currency) and `fxRates` (a per-device
  // rate cache — syncing it would churn versions and upload differing bytes
  // under the same version). Both are preserved across an import.
  private stripLocal(data: Record<string, Entity[]>): Record<string, Entity[]> {
    const out = { ...data };
    delete out[Collections.settings];
    delete out[Collections.fxRates];
    delete out[Collections.importBatches]; // device-local undo log — never backed up or synced
    return out;
  }

  async exportDocument(): Promise<SnapshotDoc> {
    // Read the data AND stamp the version inside the serialization mutex, so a
    // concurrent commit can't bump the version between exportAll() (which spans
    // multiple IndexedDB transactions) and reading state.version — which would
    // produce a snapshot LABELLED vN+1 but MISSING that edit, then get marked
    // synced and silently drop the edit. (No caller runs inside `exclusive`, so
    // no re-entrancy.)
    return this.exclusive(async () => {
      const data = this.stripLocal(await this.adapter.exportAll());
      // Version from STORAGE, not just memory: a second tab may have written since, and a
      // snapshot labelled below the database's version could collide on the next push.
      return { schemaVersion: docSchemaVersion(data), version: await this.versionFloor(), data };
    });
  }

  /** The document to PUBLISH: `exportDocument` plus what that data already incorporates.
   *
   *  The watermark and seen-log are read in the SAME lock as the data. Read separately, a sibling
   *  tab's replace landing in between would leave the snapshot claiming files its rows no longer
   *  hold, and every device that loads it would skip those files unread.
   *
   *  `stay` is the folder, and the stay in it, that the caller is about to upload this to. It is
   *  checked in that same lock, and nothing is handed out when the device (as stored) is no longer
   *  on it: `SyncTargetChangedError`. A push waits on the network between its checks and its
   *  upload, and another tab can point the device at another folder and load that folder's data
   *  in the meantime. Exported then, the document would be the NEW folder's rows, with the new
   *  folder's watermark, on their way into the folder the device had left. */
  async exportForPublish(stay?: SyncStay): Promise<SnapshotDoc> {
    return this.exclusive(async () => {
      const row = await this.settingsRow();
      this.assertSyncsWith(row, stay);
      const data = this.stripLocal(await this.adapter.exportAll());
      return {
        schemaVersion: docSchemaVersion(data),
        version: this.versionFloorFrom(row),
        data,
        incorporated: {
          watermark: row?.lastSyncedVersion ?? this.state.settings.lastSyncedVersion,
          seen: [...(row?.seenSnapshots ?? this.state.settings.seenSnapshots ?? [])],
        },
        // What this device knows was deleted, so the other devices' merges can ask about it
        // (BUG-03, BUG-04). Cleaned against the data in the same lock: never a record it holds.
        ...withDeletions(
          combineDeletions([(row ?? this.state.settings).deletions], presentIn(data)),
          laterForgotten((row ?? this.state.settings).deletionsForgottenBefore),
        ),
      };
    });
  }

  /** Replace local data with a snapshot. Device-local collections are preserved.
   *  The working version never regresses (loading an OLDER snapshot keeps the
   *  higher local version so the next push can't collide with Drive).
   *
   *  `opts.dirty`:
   *   - false/omitted (a Drive PULL): the snapshot already IS what's on Drive →
   *     mark it synced (lastSyncedVersion = doc.version), clean.
   *   - true (a BACKUP restore): the user wants this state PUBLISHED → keep it
   *     dirty (and strictly ahead of lastSyncedVersion) so `Sync now` uploads it
   *     instead of taking the "nothing to sync" path.
   *
   *  `opts.seenRemoteVersion` (a MERGE): the state is a combination of local data and a
   *  remote snapshot, so it must be BOTH dirty (nobody has it yet) AND recorded as having
   *  SEEN the remote up to that version. Without the second half, the push path's
   *  data-loss guard (`remoteMax > lastSyncedVersion`) keeps refusing forever: the merged
   *  document could never be published and autosave would stay wedged in "error". Pass the
   *  remote version actually reconciled — never a higher one, or an unmerged sibling file
   *  at that version would be silently treated as seen. */
  async applyDocument(
    doc: SnapshotDoc,
    opts: {
      dirty?: boolean;
      seenRemoteVersion?: number;
      /** `<fileId>@<version>` of the snapshot this merge incorporated. Recorded even when the
       *  watermark can't move, which is what makes successive merges converge instead of
       *  deadlocking. Safe to record whether or not that file still exists remotely — it
       *  states what OUR data now contains, not what the folder looks like. */
      seenSnapshotKey?: string;
      /** PULL only: other snapshots are still unincorporated, so the watermark must NOT move.
       *
       *  `lastSyncedVersion = doc.version` is another device's counter and says nothing about what
       *  we hold. Because a file is subsumed at `version >= watermark`, jumping to a higher
       *  version silently un-flagged every LOWER foreign file — and the pull deliberately targets
       *  the newest unincorporated one, so this was reachable by an ordinary "Pull latest →
       *  replace" on a clean device with two other devices in play. The seen-KEY still records
       *  the file we loaded, which is what clears that file (and only that file). */
      holdWatermark?: boolean;
      /** PULL or MERGE: the incoming snapshot's own provenance (`doc.incorporated`). The data now
       *  holds that snapshot, so it holds everything the snapshot's author had incorporated too.
       *  Inherited on a replace (in place of our old log, which the replace falsifies) and unioned
       *  on a merge. Never passed for a backup restore. */
      inherit?: SnapshotProvenance;
      /** COMPARE-AND-APPLY. When given, the write is abandoned unless the PERSISTED version
       *  bookkeeping still matches — checked here, inside the same lock as the write, and
       *  read from storage rather than memory.
       *
       *  Both halves matter for a merge: this is a full `replace`, so anything written since
       *  the merge was planned would be deleted. An in-memory check performed by the caller
       *  can't see (a) writes that land during this method's own multi-transaction export, or
       *  (b) ANY write from a second tab, which shares the database but not this tab's state. */
      expect?: VersionFingerprint;
      /** BACKUP RESTORE: the data counter (`AppSettings.dataSeq`) read with the data its review
       *  listed. The write is abandoned unless the PERSISTED counter is still the same, checked in
       *  the write lock: an edit made meanwhile, in this tab or another, would otherwise be replaced
       *  without ever having been listed (BUG-74). Only the counter, not the whole `expect`
       *  fingerprint: a push that finishes meanwhile moves only the sync watermark, which a restore
       *  neither reads nor needs, and must not refuse it for that. */
      expectDataSeq?: number;
      /** PULL or MERGE: the folder `doc` was read from, and the stay in it. The write is abandoned
       *  unless the device (as stored) is still on it: see `SyncTargetChangedError`. Not passed
       *  for a backup restore, which comes from no folder and records nothing about one. */
      stay?: SyncStay;
      /** BACKUP RESTORE: remember every record the restore removes as deleted now, so another
       *  device's merge suggests removing it too and this device asks before taking it back
       *  (BUG-04). Not for a pull or merge: what those remove is already on a deletion list, and
       *  a pull that replaces a device's data with an unrelated folder's would otherwise tell
       *  that folder to delete all of it. */
      recordRemoved?: boolean;
      /** PULL or MERGE: the incoming snapshot's deletion list (`doc.deletions`, untrusted), added
       *  to this device's so its next snapshot passes it on. */
      learnDeletions?: unknown;
      /** PULL or MERGE: the incoming snapshot's `deletionsForgottenBefore` (untrusted). Its author
       *  forgot deletions up to then, so this device doesn't know them either: it keeps the later
       *  of the two times and passes it on. */
      learnForgotten?: unknown;
    } = {},
  ): Promise<void> {
    return this.exclusive(async () => {
      const storedRow = await this.settingsRow();
      this.assertSyncsWith(storedRow, opts.stay);
      if (opts.expect) {
        // Compare PERSISTED-to-PERSISTED. The in-memory `state.version` is derived and can
        // legitimately differ from the stored row (e.g. `saveSettings` moves the synced
        // watermark without bumping it), so mixing the two would false-positive.
        const live = this.fingerprintFrom(storedRow);
        if (
          live.localVersion !== opts.expect.localVersion ||
          live.lastSyncedVersion !== opts.expect.lastSyncedVersion ||
          live.dataSeq !== opts.expect.dataSeq
        ) {
          throw Object.assign(
            new Error(
              "Your data changed while you were reviewing, so nothing was written. Tap Pull latest again to redo it with the current data.",
            ),
            { staleReview: true },
          );
        }
      }
      if (opts.expectDataSeq !== undefined && this.fingerprintFrom(storedRow).dataSeq !== opts.expectDataSeq) {
        throw new Error(
          "Your data changed while you were reviewing this backup, so nothing was restored. Pick the file again to see what it changes now.",
        );
      }
      // The floor is read from STORAGE, so a stale tab can't write a version BELOW what the
      // database already holds (which would let a later write reproduce an earlier
      // fingerprint — see versionFloor).
      const priorVersion = this.versionFloorFrom(storedRow);
      // From the ROW, not memory: a second tab may have advanced the watermark or recorded a
      // merge since this tab loaded, and rewriting either from a stale copy loses it.
      const priorLastSynced = storedRow?.lastSyncedVersion ?? this.state.settings.lastSyncedVersion;
      // Compute the version bookkeeping BEFORE the write so it can be persisted
      // atomically WITH the data.
      let version = Math.max(doc.version, priorVersion);
      let lastSyncedVersion: number;
      // Everything below the snapshot's own watermark is in its data, and so now in ours.
      // Capped here as well as by the controller: no snapshot incorporates files above itself.
      const inheritedFloor = Math.max(priorLastSynced, Math.min(opts.inherit?.watermark ?? 0, doc.version));
      if (opts.dirty) {
        // A merge additionally acknowledges the remote it reconciled; a plain restore
        // acknowledges nothing. Never regress an already-higher watermark.
        lastSyncedVersion = Math.max(inheritedFloor, opts.seenRemoteVersion ?? 0);
        // This is a data change, so the working version must MOVE — merging a file numbered
        // below our own left it untouched, and then a plan captured before this merge still
        // matched and deleted everything the merge had adopted.
        version = Math.max(version, priorVersion + 1);
        if (version <= lastSyncedVersion) version = lastSyncedVersion + 1; // ensure publishable
      } else {
        // Never regress, and never leap over a file we haven't read (see holdWatermark).
        lastSyncedVersion = opts.holdWatermark ? inheritedFloor : Math.max(inheritedFloor, doc.version);
      }
      const addSeen = [...(opts.inherit?.seen ?? []), ...(opts.seenSnapshotKey ? [opts.seenSnapshotKey] : [])];
      // The deletion list, cleaned against the data being written (a record that exists is not
      // deleted: a merge that keeps one, a restore that brings one back).
      const now = new Date().toISOString();
      const ownList = (storedRow ?? this.state.settings).deletions ?? [];
      const incoming = this.revivedOver(this.stripLocal(doc.data), ownList, now);
      const present = presentIn(incoming);
      const removed: Deletion[] = [];
      if (opts.recordRemoved) {
        const at = now;
        const before = this.stripLocal(await this.adapter.exportAll());
        for (const [collection, rows] of Object.entries(before)) {
          for (const r of rows) {
            if (!present(collection, r.id) && remembered(collection, r.id)) removed.push({ collection, id: r.id, at });
          }
        }
      }
      // Another device's list is taken only for what this device would remember itself.
      const { list: deletions, cutAt } = combineDeletionsCut(
        [removed, ownList, opts.learnDeletions],
        (collection, id) => present(collection, id) || !remembered(collection, id),
      );
      const forgotten = laterForgotten(
        (storedRow ?? this.state.settings).deletionsForgottenBefore,
        cutAt,
        opts.learnForgotten,
      );
      const settings = await this.nextSettings(
        {
          lastSyncedVersion,
          localVersion: version,
          deletions,
          ...(forgotten !== undefined ? { deletionsForgottenBefore: forgotten } : {}),
          // Remember the exact file this snapshot came from, so several merges in a row can add
          // up to "nothing outstanding" even when no single one clears the high-water mark.
          //
          // A REPLACE (the non-dirty pull path) makes our data exactly this snapshot, which
          // FALSIFIES every earlier acknowledgement — those rows are gone. Keeping the ones above
          // the new watermark let "Replace with snapshot" on an older file leave a merged sibling
          // still marked seen, and the next push then went over it with no merge ever offered.
          // The snapshot's OWN log survives a replace, though: it describes the rows we now hold.
          seenSnapshots: opts.dirty
            ? pruneSeen(storedRow?.seenSnapshots, lastSyncedVersion, addSeen)
            : [
                ...pruneSeen([], lastSyncedVersion, opts.inherit?.seen ?? []),
                // The file we loaded is kept even below a watermark that never regresses.
                ...(opts.seenSnapshotKey ? [opts.seenSnapshotKey] : []),
              ],
        },
        { dataWrite: true, stored: storedRow },
      );
      // ONE transaction: replace synced collections (clearing any the snapshot
      // omits) while PRESERVING device-local ones, AND write the version
      // bookkeeping (settings) — so a crash can't leave new data with stale
      // version info. `init()` then reloads the consistent state and derives the
      // same version/dirty (version = max(localVersion, lastSyncedVersion)).
      await this.adapter.importAll(incoming, "replace", {
        preserve: [Collections.settings, Collections.fxRates, Collections.importBatches],
        alsoPut: [{ collection: Collections.settings, op: "put", value: settings }],
      });
      try {
        await this.init();
      } catch (e) {
        // The write above is done. Said so, or a failed reload reads as nothing written, and the
        // person repeats a merge or a load that already happened.
        throw writtenButNotReloaded(e);
      }
    });
  }

  /** `data` with each record that this device had deleted given an edit time after the deletion
   *  (see `revived`). Writing one brings it back: a restore, a snapshot loaded with it, or a merge
   *  that keeps it. That is a decision made now, newer than the deletion, so a device that still
   *  remembers the deletion takes the record back without offering to delete it again, and the
   *  next merge doesn't pre-select deleting what was just restored (BUG-04). */
  private revivedOver(
    data: Record<string, Entity[]>,
    list: readonly Deletion[],
    now: string,
  ): Record<string, Entity[]> {
    if (list.length === 0) return data;
    const at = new Map(list.map((d) => [deletionKey(d.collection, d.id), d.at]));
    const out: Record<string, Entity[]> = {};
    for (const [collection, rows] of Object.entries(data)) {
      out[collection] = rows.map((r) => {
        const deletedAt = at.get(deletionKey(collection, r.id));
        return deletedAt === undefined ? r : (revived(r, deletedAt, now) as Entity);
      });
    }
    return out;
  }

  /** A snapshot AND the version fingerprint that describes it, taken in ONE lock.
   *
   *  Anything that plans a write from exported data must use this: taking the fingerprint
   *  separately (before or after) leaves a window in which a write is both absent from the
   *  plan and invisible to the compare-and-apply check, so committing the plan deletes it
   *  silently. Atomic capture makes the pair provably consistent. */
  async exportWithFingerprint(): Promise<{
    doc: SnapshotDoc;
    fingerprint: VersionFingerprint;
    deletions: Deletion[];
    /** `AppSettings.deletionsForgottenBefore`, read with the list. */
    forgottenBefore?: string;
  }> {
    return this.exclusive(async () => {
      const data = this.stripLocal(await this.adapter.exportAll());
      const row = await this.settingsRow();
      return {
        doc: { schemaVersion: docSchemaVersion(data), version: this.versionFloorFrom(row), data },
        fingerprint: this.fingerprintFrom(row),
        // This device's deletion list, read with the data it describes (a merge plans from both).
        deletions: combineDeletions([(row ?? this.state.settings).deletions], presentIn(data)),
        forgottenBefore: laterForgotten((row ?? this.state.settings).deletionsForgottenBefore),
      };
    });
  }

  /** What a merge is about to replace, kept so the merge can be undone (`undoMerge`): the synced
   *  data and the parts of the sync record a merge rewrites, with the fingerprint and version, read
   *  in ONE lock. Equal to the merge's own `expect` fingerprint, it is exactly what the merge
   *  replaces. */
  async mergeUndoPoint(): Promise<{ point: MergeUndoPoint; fingerprint: VersionFingerprint; version: number }> {
    return this.exclusive(async () => {
      const data = this.stripLocal(await this.adapter.exportAll());
      const row = await this.settingsRow();
      const s = row ?? this.state.settings;
      return {
        point: {
          data,
          lastSyncedVersion: s.lastSyncedVersion,
          seenSnapshots: [...(s.seenSnapshots ?? [])],
          deletions: [...(s.deletions ?? [])],
          ...(s.deletionsForgottenBefore !== undefined ? { deletionsForgottenBefore: s.deletionsForgottenBefore } : {}),
          deviceId: s.deviceId,
          stay: stayIn(s),
        },
        fingerprint: this.fingerprintFrom(row),
        version: this.versionFloorFrom(row),
      };
    });
  }

  /** Undo a merge: put back the data and sync record `point` holds, read just before it.
   *
   *  Exactly as they were, except what may only move forward: the version goes above everything
   *  this device has written or published (the merged data may already be in the folder), the
   *  data counter moves, and `deletionsForgottenBefore` keeps the later time. Nothing the merge
   *  brought in is recorded as deleted, and no record is stamped as edited: the deletion list is
   *  the one from before the merge, put back as it was, not this device's list cleaned against
   *  the restored data (which `applyDocument` would do, reviving records on it). With the sync
   *  record back, the snapshot the merge took in is unread again, so the next look asks about it
   *  as before, and this device publishes nothing until it is loaded or merged.
   *
   *  Refused, writing nothing (`isUndoGone`), unless the stored data counter is still
   *  `dataSeqAfter`, the one the merge left (nothing written since, in this tab or another), and
   *  the device is the same one, on the same folder and stay. */
  async undoMerge(point: MergeUndoPoint, dataSeqAfter: number): Promise<void> {
    return this.exclusive(async () => {
      const storedRow = await this.settingsRow();
      const current = storedRow ?? this.state.settings;
      if (
        point.deviceId !== current.deviceId ||
        point.stay === undefined ||
        !sameStay(stayIn(current), point.stay) ||
        this.fingerprintFrom(storedRow).dataSeq !== dataSeqAfter
      ) {
        throw undoGone();
      }
      const lastSyncedVersion = point.lastSyncedVersion;
      let version = this.versionFloorFrom(storedRow) + 1;
      if (version <= lastSyncedVersion) version = lastSyncedVersion + 1;
      const forgotten = laterForgotten(current.deletionsForgottenBefore, point.deletionsForgottenBefore);
      const settings = await this.nextSettings(
        {
          localVersion: version,
          lastSyncedVersion,
          seenSnapshots: [...point.seenSnapshots],
          deletions: [...point.deletions],
          ...(forgotten !== undefined ? { deletionsForgottenBefore: forgotten } : {}),
        },
        { dataWrite: true, stored: storedRow },
      );
      // One transaction, as a merge writes: the synced collections replaced, the device-local ones
      // kept, and the sync record with them.
      await this.adapter.importAll(this.stripLocal(point.data), "replace", {
        preserve: [Collections.settings, Collections.fxRates, Collections.importBatches],
        alsoPut: [{ collection: Collections.settings, op: "put", value: settings }],
      });
      try {
        await this.init();
      } catch (e) {
        throw writtenButNotReloaded(e);
      }
    });
  }

  /** The settings row AS STORED. Tabs share this row but each keeps its own in-memory copy,
   *  so anything that persists settings must start from here. */
  private async settingsRow(): Promise<AppSettings | undefined> {
    return (await this.adapter.collection<AppSettings>(Collections.settings).getAll())[0];
  }

  /** The next settings row to persist: the STORED row plus this call's patch, with the write
   *  counter bumped.
   *
   *  Every settings write must go through here. Spreading `this.state.settings` instead — which
   *  is what `saveSettings`, `setFxOverride`, `cacheFxRates` and `markSynced` all used to do —
   *  writes back a second tab's fields from a stale snapshot: it rolled `localVersion` and
   *  `lastSyncedVersion` BACKWARDS (so a merge's compare-and-apply saw its old fingerprint
   *  again and silently deleted the other tab's rows), marked never-pushed edits as already
   *  synced, and erased `seenSnapshots`. The FX refresh runs hourly and unattended, so this
   *  needed no user action at all. */
  private async nextSettings(
    patch: Partial<AppSettings> = {},
    opts: { dataWrite?: boolean; stored?: AppSettings } = {},
  ): Promise<AppSettings> {
    const stored = opts.stored ?? (await this.settingsRow());
    const base = stored ?? this.state.settings;
    if (opts.dataWrite) {
      return { ...base, ...patch, dataSeq: (base.dataSeq ?? 0) + 1, id: "app" };
    }
    return { ...base, ...patch, id: "app" };
  }

  /** The lowest version a NEW write may take, read from STORAGE.
   *
   *  Every version bump goes through here, and that is what makes `localVersion` strictly
   *  increasing per DATABASE rather than per tab. It has to be: the compare-and-apply
   *  fingerprint is `(localVersion, lastSyncedVersion)`, so if a second tab — same database,
   *  its own in-memory state, no cross-tab notification anywhere in the app — derived its
   *  next version from its own stale `state.version`, its writes would walk back up to the
   *  value a merge recorded and the K-th one would REPRODUCE it exactly. The check would then
   *  pass and the merge's full-replace write would delete that tab's rows silently.
   *  Monotonic-per-database means any write from any tab always moves the fingerprint. */
  private async versionFloor(): Promise<number> {
    return this.versionFloorFrom(await this.settingsRow());
  }

  /** Same rule, from a row the caller has already read — settings reads are on the write path of
   *  every edit, so each lock body reads the row ONCE and threads it through. */
  private versionFloorFrom(row: AppSettings | undefined): number {
    return Math.max(this.state.version, row?.localVersion ?? 0, row?.lastSyncedVersion ?? 0);
  }

  /** ALL the sync bookkeeping as STORED: both version halves, the acknowledgement log and the
   *  device id.
   *
   *  Every rule that decides "could this file hold records I've never read" must read this rather
   *  than `state.settings`. Tabs share the row but not memory, so after a sibling tab merges or
   *  pulls a snapshot the database holds that data and the row records its key — while this tab
   *  still has the old log and watermark. Judging from memory then re-flags an already
   *  incorporated file, the push guard refuses, and because that path returns without scheduling a
   *  retry (autosave is gated on `phase === "ready"`) the tab silently stops syncing until a
   *  reload. */
  async persistedSyncState(): Promise<{
    localVersion: number;
    lastSyncedVersion: number;
    seenSnapshots: string[];
    deviceId: string;
    /** The version this device had when it started syncing with that folder (0: it has only ever
     *  synced with one). See `AppSettings.joinedAtVersion`. */
    joinedAtVersion: number;
    /** The folder all of the above is about (null: none connected). */
    folderId: string | null;
    /** That folder and `joinedAtVersion` as one value, for comparing with what a tab works on. */
    stay: SyncStay | undefined;
    /** The Google account the device syncs with (null: none remembered). */
    accountId: string | null;
    /** Which key the password file on record wraps (null: none on record). */
    dekId: string | null;
  }> {
    const row = await this.settingsRow();
    const mem = this.state.settings;
    const { drive, joinedAtVersion } = row ?? mem;
    return {
      localVersion: row?.localVersion ?? mem.localVersion,
      lastSyncedVersion: row?.lastSyncedVersion ?? mem.lastSyncedVersion,
      seenSnapshots: row?.seenSnapshots ?? mem.seenSnapshots ?? [],
      deviceId: row?.deviceId ?? mem.deviceId,
      joinedAtVersion: joinedAtVersion ?? 0,
      folderId: drive?.folderId ?? null,
      stay: stayIn(row ?? mem),
      accountId: drive?.account?.id ?? null,
      dekId: (row ?? mem).vaultKeyring?.dekId ?? null,
    };
  }

  /** Refuse to go on with work begun on `stay` when the device, as STORED, is on another one: a
   *  different folder, or the same folder after having been away. Called inside the caller's own
   *  lock, so the answer can't go stale before the write (or the export) it guards. `undefined`:
   *  the caller isn't working from a folder (a backup restore). */
  private assertSyncsWith(stored: AppSettings | undefined, stay: SyncStay | undefined): void {
    if (stay !== undefined && !sameStay(stayIn(stored ?? this.state.settings), stay)) throw new SyncTargetChangedError();
  }

  /** Take the settings and version bookkeeping as STORED into this tab's memory. Tabs share the
   *  database but not memory, so this is how a tab catches up with what another one changed (the
   *  folder the device syncs with, say) without waiting for a write of its own. */
  async adoptStored(): Promise<void> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      if (!stored) return;
      const version = this.versionFloorFrom(stored);
      this.emit({ settings: stored, fx: this.computeFx(this.state.fxRates, stored), version, dirty: version > stored.lastSyncedVersion });
    });
  }

  /** The version bookkeeping as STORED (not as held in memory). Reading it from the database
   *  is what lets a caller detect a write made by another tab, which shares the database but
   *  has its own in-memory state. Falls back to memory only if the row is somehow absent. */
  async versionFingerprint(): Promise<VersionFingerprint> {
    return this.fingerprintFrom(await this.settingsRow());
  }

  private fingerprintFrom(row: AppSettings | undefined): VersionFingerprint {
    return {
      localVersion: row?.localVersion ?? this.state.settings.localVersion,
      lastSyncedVersion: row?.lastSyncedVersion ?? this.state.settings.lastSyncedVersion,
      dataSeq: row?.dataSeq ?? this.state.settings.dataSeq ?? 0,
    };
  }

  /** Ensure the working version is strictly above what's already on the remote,
   *  so a push from a device that forked at the same version doesn't reuse an
   *  already-used version number (which latestSnapshot can't disambiguate). `stay`: the one
   *  `remoteMaxVersion` was read from (see `assertSyncsWith`). */
  async reconcileVersion(remoteMaxVersion: number, stay?: SyncStay): Promise<void> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      this.assertSyncsWith(stored, stay);
      if (this.versionFloorFrom(stored) > remoteMaxVersion) return;
      const version = remoteMaxVersion + 1;
      const settings = await this.nextSettings({ localVersion: version }, { stored });
      await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
      this.emit({ version, dirty: true, settings });
    });
  }

  /** Force a fresh, PUBLISHABLE version strictly above `floor` (the folder's max
   *  snapshot version) WITHOUT a data change — used to publish a new-baseline
   *  snapshot after an encryption change (v1→v2 migration, or a fresh-DEK password
   *  reset). Also sets `lastSyncedVersion = floor` so the pull-before-push guard
   *  treats everything up to `floor` as superseded and lets this baseline publish.
   *
   *  SAFETY: this deliberately marks unseen remote snapshots as superseded, so it
   *  must ONLY be called when we are intentionally establishing a new baseline from
   *  local data — either a current device (migration: nothing unseen is dropped) or
   *  a deliberate forgotten-password reset (old-key snapshots are unrecoverable
   *  anyway). It is NOT a normal sync path. */
  async bumpVersionAbove(floor: number, supersededKeys: readonly string[] = [], stay?: SyncStay): Promise<void> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      this.assertSyncsWith(stored, stay); // `floor` is that folder's, as read on that stay
      const version = Math.max(this.versionFloorFrom(stored), floor) + 1;
      // Record the files this baseline supersedes. Setting only the watermark isn't enough any
      // more: a file AT the watermark is a hazard unless it's ours or recorded, so a migrated
      // device could never publish its baseline while the folder's newest file belonged to
      // another device — and the offered recovery (Pull latest) can't decode a v1 file, so the
      // user had no action at all.
      const settings = await this.nextSettings(
        { localVersion: version, lastSyncedVersion: floor, seenSnapshots: pruneSeen(stored?.seenSnapshots, floor, supersededKeys) },
        { stored },
      );
      await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
      this.emit({ version, dirty: true, settings });
    });
  }

  /** Point this device's sync at a folder, an account, or both, in ONE write.
   *
   *  `from` is what the caller decided this against (the account it checked, the folder that
   *  vouched for it, the pair the user confirmed leaving). Tabs share the stored row but not
   *  memory, so the row is compared here, inside the write's own lock, and when it no longer says
   *  so nothing is written: `SyncTargetChangedError`.
   *
   *  A folder other than the one it synced with is a folder this device has never read, so the
   *  sync record starts again in the same write: nothing there counts as already loaded, whatever
   *  it holds is offered for review before this device publishes to it, and an empty one is simply
   *  seeded. The data stays as it is and the device counts as having work to publish.
   *
   *  "Never read" includes what this device itself wrote there on an earlier stay: the data it
   *  holds now may have come from another folder since. So the version moves up by one and is
   *  recorded as `joinedAtVersion`: everything this device writes to the folder from now on is at
   *  or above it, everything it wrote anywhere before is below, and only the former counts as its
   *  own (see `OwnFiles`). A device with no data yet (version 0) has written nothing anywhere and
   *  has nothing to publish, so its version is left alone.
   *
   *  Without the reset a folder change kept the old folder's watermark: every file below it in the
   *  new folder looked superseded, and this device would publish over data it had never seen.
   *  One write, so there is no moment at which the new folder is paired with the old record, and
   *  none at which another tab's bookkeeping for the old folder can land in between (after this,
   *  such a write is refused too). */
  async pointSyncAt(to: { folder?: { id: string; name: string }; account?: GoogleAccount }, from?: SyncTargetIds): Promise<void> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      const base = stored ?? this.state.settings;
      if (from && (base.drive?.folderId !== from.folderId || base.drive?.account?.id !== from.accountId)) {
        throw new SyncTargetChangedError();
      }
      const moved = to.folder !== undefined && base.drive?.folderId !== to.folder.id;
      const drive = {
        ...base.drive,
        ...(to.folder ? { folderId: to.folder.id, folderName: to.folder.name } : {}),
        ...(to.account ? { account: to.account } : {}),
      };
      if (!moved) {
        const settings = await this.nextSettings({ drive }, { stored });
        await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
        this.emit({ settings });
        return;
      }
      const reached = this.versionFloorFrom(stored);
      const version = reached > 0 ? reached + 1 : 0;
      // "Got it" on a note is about the folder the note was in. Carried to another folder it
      // would hide every note there that is older than it, none of which was ever shown.
      delete drive.moveNoticeSeen;
      const settings = await this.nextSettings(
        // The deletion list goes too: it describes this folder's data, and carried to another it
        // would have that folder's merges suggest deleting rows that were never deleted there.
        {
          drive,
          joinedAtVersion: reached + 1,
          localVersion: version,
          lastSyncedVersion: 0,
          seenSnapshots: [],
          deletions: [],
          deletionsForgottenBefore: undefined,
        },
        { stored },
      );
      await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
      this.emit({ settings, version, dirty: version > 0 });
    });
  }

  /** Record that `pushedVersion` was uploaded. We do NOT regress the working
   *  version, and we only clear `dirty` if no edit raced ahead during the push:
   *  otherwise autosave reschedules and the latest edit still gets pushed.
   *  `expectDataSeq`: record it only if the stored data counter is still this one; returns false,
   *  writing nothing, when it moved. */
  async markSynced(pushedVersion: number, presentKeys?: readonly string[], stay?: SyncStay, expectDataSeq?: number): Promise<boolean> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      this.assertSyncsWith(stored, stay); // the push went to that folder, on that stay
      // Recorded only against the data the caller checked the folder for (see `runSync`): `false`,
      // writing nothing, once anything was written since.
      if (expectDataSeq !== undefined && this.fingerprintFrom(stored).dataSeq !== expectDataSeq) return false;
      const settings = await this.nextSettings({
        lastSyncedVersion: pushedVersion,
        // Everything BELOW the version we just published is subsumed by it. Entries AT it are
        // kept: a colliding file from another device sits at that number and is not ours.
        seenSnapshots: pruneSeen(
          stored?.seenSnapshots,
          pushedVersion,
          undefined,
          presentKeys ? new Set(presentKeys) : undefined,
        ),
      }, { stored });
      await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
      // From what is stored, not from this tab's memory: the push exported the stored data at the
      // stored version, which can be above the version this tab holds when another tab wrote. Read
      // from memory, this tab stayed "unsent" and uploaded the same data again on every autosave.
      const version = Math.max(this.state.version, settings.localVersion, settings.lastSyncedVersion);
      this.emit({ settings, version, dirty: version > pushedVersion });
      return true;
    });
  }
}

export async function createPortfolioStore(adapter: StorageAdapter): Promise<PortfolioStore> {
  const store = new PortfolioStore(adapter);
  await store.init();
  return store;
}
