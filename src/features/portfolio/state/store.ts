// Central portfolio store — framework-agnostic (no React import) so it can be
// unit-tested. Holds the working set in memory (aggregates need the full set),
// persists every mutation to the StorageAdapter, derives the FX table, and
// tracks the snapshot version + dirty flag that drive sync. React subscribes
// via useSyncExternalStore (subscribe + getState).

import type { BatchOp, Entity, StorageAdapter } from "../../../lib/storage/types";
import type { CurrencyCode, FxTable } from "../../../lib/money/currency";
import { isRate, type FetchedRates } from "../../../lib/fx/fx-service";
import { newId } from "../../../lib/util/id";
import { beforeForgotten, combineDeletions, combineDeletionsCut, DELETED_BEFORE, deletedAt, deletedBefore, deletionKey, goneBy, IMPORTED_ROW, keysOf, laterForgotten, marksOff, presentIn, ROW_DELETED, ROW_MARK, rowsByHand, rowsIn, rowsOf, sent, type Deletion } from "../../../lib/sync/deletions";
import { keptAt, restoredOver, revived, updatedAt, withoutMarks, writtenByApp, type MergeContext } from "../../../lib/sync/merge";
import { countable } from "../../../lib/sync/types";
import { diffCollections, type Keyed } from "../../../lib/sync/diff";
import { todayIso } from "../../../lib/util/format";
import { DAY_MS } from "../../../lib/util/date";
import { isWholeRule } from "../model/rule-shape";
import { Collections, docSchemaVersion } from "../model/schema";
import type {
  Account,
  AppSettings,
  Category,
  FxRateSnapshot,
  Holding,
  HoldingEvent,
  ID,
  ImportBatch,
  ImportChange,
  Owner,
  Person,
  RecurringRule,
  SnapshotDoc,
  SnapshotProvenance,
  Transaction,
} from "../model/types";
import { createPortfolioRepo, type PortfolioRepo } from "../repo/portfolio-repo";
import { alignMarks, sharedRows } from "../domain/balance-checks";
import { cantGo, standingFor } from "../domain/import/doubles";
import { isValidIsoDate, lastSaved, latestValuation, netUnits, restoredValue, unitsIncomplete } from "../domain/holdings";
import { isUnsaid, withAnswer } from "../domain/owed";
import { buySource, cashLinkError, cashMovements, isAutoPayout } from "../domain/cash-link";
import { makeFxAt, snapshotsUpTo, sortedByDate } from "../domain/fx-history";
import { lastKnown, listedCurrencies, tableNow, takeAnswer, type KeptRate, type KeptRates } from "../domain/known-rates";
import { asCorrection, correctionContext, oldCorrections } from "../domain/corrections";
import { entriesSaved, movedRestId, restsOf } from "../domain/sale";
import { planMarkSale, planRepairSale, planSettle, type PlanTools, type RepairRequest, type SettleContext, type SettleRequest } from "../domain/fd-settle";
import { isPricedMark, walletAnswerOf } from "../domain/marks";
import { isAutoMark, refreshTarget } from "../domain/prices";
import { alignWalletMarks, countAgain, foundAgain, withoutPairs, type WalletWrites } from "../domain/wallet-watch";
import { stoppedUnread, type WalletPlan } from "../domain/wallets";
import { AUTOPAY_WORKED_OUT, desiredAutopayTransfers, inPayersFile, isAutopayTransaction, isWorkedOutPayment, olderPayments, planAutopayReconcile, withArrived, type AutopayHints } from "../domain/autopay";
import { afterDeletion, deletedPayment, dueByAll, FOLLOWS_RULE, goingOn, hasPayments, isRecurringTransaction, isUntouched, joinApart, joinSettled, leftToAnother, parseRecurringId, pausedFrom, planRecurring, recurringState, restoredWords, ruleByEntry, saidNoOther, saying, settledAs, stillApart, stoppedAfter, touchedWins, withDueRecurring, withoutPayments, withPaymentsBack, type Apart } from "../domain/recurring";
import { archivingStops, checkedRule, currencyHeld, namedByRules } from "../domain/recurring-rules";
import { alignMoney, currenciesOf, type Currencies } from "../domain/other-currency";
import type { ImportPlan } from "../domain/import/holdings";
import { quantitySet, type TypedQuantity } from "../domain/set-quantity";
import { changeRecord, joinChange, same } from "../domain/import/change";
import { fromStored, planUndo, toStored, UNDO_DAYS, UNDO_IMPORTS, type StoredImport, type UndoResult } from "../domain/import/undo";
import { hintsOf } from "../domain/import/review";
import { importTxnIdPrefix, type TxnImportPlan } from "../domain/import/transactions";
import { SHARED } from "../model/types";
import type { GoogleAccount } from "../../../lib/google/drive-identity";
import type { MergeUndoPoint } from "./merge-undo";
import { dataLost, failedWrite, isConnectionLost, type Lost } from "./failed-writes";
import { recordRefs } from "../domain/references";
import { askAbout, overNow, type Changed, type Opened } from "./changed-meanwhile";

export interface PortfolioState {
  ready: boolean;
  people: Person[];
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  holdings: Holding[];
  holdingEvents: HoldingEvent[];
  /** The recurring expenses and income (`domain/recurring`), stopped ones too. */
  recurring: RecurringRule[];
  /** The rows of files that, in an import since the app was opened, were said to be another payment than one of
   *  these. In memory only. */
  apart?: Apart;
  /** The payments of them that the app added by itself since it was opened, until the person dismisses the
   *  line about it. In memory only. One can be gone from `transactions` by now. */
  recurringAdded?: ID[];
  fxRates: FxRateSnapshot[];
  /** The listed currencies that the last answer had no usable rate for, with the one that stays in use
   *  (BUG-147), and what the answer said instead, by currency, when that can't be right. In memory only:
   *  the rows say the first, and the next answer says the second again. */
  keptRates?: KeptRates;
  refusedRates?: Readonly<Record<CurrencyCode, number>>;
  settings: AppSettings;
  /** USD-anchored table (latest cached rates, or the last known ones, + manual overrides). */
  fx: FxTable;
  version: number;
  dirty: boolean;
  /** Set once the stored data went away under the open app: this state is the last copy (BUG-140). */
  lost?: Lost;
  /** A backup was made of it since: the page can go. */
  backupMade?: boolean;
}

type Listed = Pick<PortfolioState, "accounts" | "holdings">;
type Rates = Pick<PortfolioState, "fxRates" | "keptRates" | "refusedRates" | "fx">;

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

/** What a commit's thunk works out: the writes, the change to the state in memory, and any device
 *  settings that must be saved with them, from the stored ones. */
interface Built {
  ops: BatchOp[];
  patch: Partial<PortfolioState>;
  settings?: (stored: AppSettings) => Partial<AppSettings>;
  /** An import, or one undone: a person didn't delete these records one by one, and a row of a file
   *  among them can come in again (`Deletion.undone`). "unshared": nothing it deletes has ever left the
   *  device, so the deletions aren't listed, as no other device can bring those records back (BUG-100). */
  byImport?: "unshared" | "listed";
  /** For a write that may make an entry stand for a row of a file: the entries as it read them. Another
   *  one only passes on the marks that it finds, which may be old in a tab that is behind (`marksMoved`). */
  read?: Marks;
  /** See `stampEdits`. */
  noted?: ReadonlySet<string> | true;
  /** The records in it that were read before this write began, as they were then (`changed-meanwhile`). */
  opened?: readonly Opened[];
  /** Nobody asked for this write: the app works it out from all of the data, so a tab that is behind
   *  another one loads that first (BUG-137). Else it pays a card whose auto-pay is off by now. */
  byApp?: true;
}

/** For a save made from one record: as it was when its form was opened. */
const openedAs = (collection: string, was: Entity | undefined): Opened[] => (was ? [{ collection, was }] : []);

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
  Collections.recurring,
]);

/** Every kind of record that a person edits. */
const EDITED = [Collections.people, Collections.accounts, Collections.categories, Collections.transactions, Collections.holdings, Collections.holdingEvents, Collections.recurring] as const;

/** Stamps `editedAt: now` on every record of those kinds that a local write puts, in the batch
 *  and in the in-memory patch alike (the patch's lists are the collections' new contents), so a
 *  merge can pre-select the newer copy and memory matches storage. Records the write doesn't
 *  put are left as they are, and so is a value a price or wallet refresh wrote (`isAutoMark`):
 *  it is no one's edit, and a stamp would pre-select it over a value corrected by hand on
 *  another device. A hand edit of such a value drops its note, so it is stamped. `noted`: more
 *  records that no one edited (true: all of them), which only got or lost a mark of a file, or carry
 *  the time of the write themselves (`writtenByApp`). */
export function stampEdits(
  ops: BatchOp[],
  patch: Partial<PortfolioState>,
  now: string,
  noted?: ReadonlySet<string> | true,
): { ops: BatchOp[]; patch: Partial<PortfolioState> } {
  const stamped = new Map<string, Map<string, Entity>>();
  const outOps = ops.map((op): BatchOp => {
    if (noted === true || op.op !== "put" || !EDIT_STAMPED.has(op.collection)) return op;
    if (noted?.has(op.value.id) || (op.collection === Collections.holdingEvents && isAutoMark(op.value as HoldingEvent))) return op;
    // Without the app's note on it (`writtenByApp`): that goes by its time, which can be this very millisecond.
    const value = { ...op.value, editedAt: now } as Entity & { author?: string };
    delete value.author;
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
  Collections.recurring,
  ROW_MARK,
  ROW_DELETED,
  DELETED_BEFORE,
]);

const isAutopay = (collection: string, id: string): boolean => collection === Collections.transactions && isAutopayTransaction({ id });

/** Is a deletion of this record worth remembering (BUG-03, BUG-04)? Only in a collection that
 *  travels. A card's automatic payment only when undoing an import took it out: any other one each
 *  device's reconcile adds and removes by itself from the same data. */
export function remembered(collection: string, id: string, undone = false): boolean {
  return REMEMBERED.has(collection) && (undone || !isAutopay(collection, id));
}

/** The deletions of `list` that go for the copies in `data`, the other side of a merge. That of a card's
 *  automatic payment only for a copy the reconcile leaves alone (`inPayersFile`), and only when every row
 *  it stands for was undone too: any other is of a file that was imported there, and was really paid. */
export function deletionsFor(list: readonly Deletion[], data: Record<string, readonly Keyed[]>): Deletion[] {
  if (!list.some((d) => isAutopay(d.collection, d.id))) return [...list];
  const payments = new Map((data[Collections.transactions] ?? []).filter((t) => isAutopay(Collections.transactions, t.id)).map((t) => [t.id, t as unknown as Transaction]));
  const gone = new Set([...marksOff(list), ...list.filter((d) => d.collection === Collections.transactions).map((d) => d.id)]);
  return list.filter((d) => {
    if (!isAutopay(d.collection, d.id)) return true;
    const copy = payments.get(d.id);
    return copy !== undefined && inPayersFile(copy) && copy.importedAs!.every((id) => gone.has(id) || d.rows?.includes(id));
  });
}

/** Does an entry that is kept against a deletion count as edited then, as before BUG-148 (`MergeContext.keptAsEdit`)?
 *  All that can stand for a row of a file, but a row itself: a merge can have kept another copy of it for such a row
 *  (`forRows` in lib/sync/merge), and that one counts as edited then, as nothing says when it was. With its own last
 *  edit this copy would lose to that one, that one to a later deletion, and the deletion to this copy: three devices
 *  went round for ever, or lost the entry. A payment of a recurring rule is one of them: that no person has edited it
 *  tells the app that it may change it. A typed value stands for a row only when the form made it of such a trade. It
 *  isn't one of them, as that is rare and the figures go by its last edit. */
const keptAsEdit = (collection: string, record: Keyed): boolean =>
  !IMPORTED_ROW.test(record.id) && (collection === Collections.transactions || (collection === Collections.holdingEvents && (record as HoldingEvent).type !== "valuation"));

/** What a merge of these two sides has to know of recurring payments that nobody edited. `byItself`: one that
 *  a device has, or added, without knowing that it was deleted on the other. `refs`: one that gets its category from
 *  its rule needs only the rule's, not the one that it has, which may have been merged into another. And of all entries,
 *  `keptAsEdit`. `lists`: what both say was deleted. */
export function recurringIn(local: Record<string, readonly Keyed[]>, remote: Record<string, readonly Keyed[]>, lists: readonly Deletion[]): Required<Pick<MergeContext, "byItself" | "refs" | "keptAsEdit" | "untouched">> {
  const sides = [local, remote];
  const rules = new Map<string, RecurringRule[]>();
  for (const r of sides.flatMap((data) => (data[Collections.recurring] ?? []) as RecurringRule[])) rules.set(r.id, [...(rules.get(r.id) ?? []), r]);
  const today = todayIso();
  const ruleOf = (id: string): RecurringRule[] => rules.get(parseRecurringId(id)?.ruleId ?? "") ?? [];
  let entries: Set<string> | undefined; // read only for a payment that one of them deleted
  const there = (id: ID): boolean => (entries ??= new Set(sides.flatMap((data) => (data[Collections.transactions] ?? []).map((t) => t.id)))).has(id);
  const byHand = deletedPayment(lists);
  const untouched = (collection: string, record: Keyed): boolean => collection === Collections.transactions && isUntouched(record as Transaction);
  /** One that went with its rule: what becomes of the rule goes for it too. */
  const withRule = (id: ID): boolean => ruleOf(id).length < 2 && lists.some((d) => d.collection === Collections.recurring && d.id === parseRecurringId(id)?.ruleId);
  return {
    byItself: (collection, record, at, goes) =>
      untouched(collection, record)
        ? afterDeletion(record as Transaction, byHand({ collection, id: record.id, at }) || withRule(record.id) ? at : undefined, ruleOf(record.id), today, {
            isThere: (id) => there(id) && !goes(collection, id),
            isDeleted: (id) => lists.some((d) => d.id === id && byHand(d)),
          })
        : undefined,
    keptAsEdit,
    untouched,
    refs: (collection, record) => {
      const refs = recordRefs(collection, record);
      const of = untouched(collection, record) ? parseRecurringId(record.id) : undefined;
      return of && dueByAll(of.due, ruleOf(record.id), today) ? refs.filter(([to]) => to !== Collections.categories) : refs;
    },
  };
}

/** Did the app make `record` again by itself, with nobody asking for it, since a deletion at `deleted`? Then a
 *  device that knows of the deletion loads it without a question (`rowsBack` in lib/sync/merge): a card's payment
 *  that each device records (one in the payer's file is a record like others), and the day's value that the next
 *  refresh of that day writes under the same id. An answer about a wallet is a person's. */
export function madeAgain(collection: string, record: Keyed, deleted: number): boolean {
  if (isAutopay(collection, record.id)) return !inPayersFile(record as Transaction);
  const e = record as HoldingEvent;
  return collection === Collections.holdingEvents && isAutoMark(e) && walletAnswerOf(e) === undefined && Date.parse(e.createdAt ?? "") > deleted;
}

/** The fields of a record the app works out again by itself once a merge or a load is written
 *  (`MergeContext.recomputed`): a card's automatic payment's amount and currency, which auto-pay
 *  brings up to date from the card's charges on its next pass, a moment after the data changes, and what a
 *  recurring payment has from its rule.
 *  Only when both copies are payments it manages. */
export function recomputedFields(collection: string, mine: Keyed, theirs: Keyed): ReadonlySet<string> | undefined {
  if (collection !== Collections.transactions) return undefined;
  const both = [mine, theirs] as unknown as Transaction[];
  if (both.every(isUntouched)) return FOLLOWS_RULE;
  return both.every((t) => isWorkedOutPayment(t) && !inPayersFile(t)) ? AUTOPAY_WORKED_OUT : undefined;
}

/** What a merge keeps of both copies of a record (`MergeContext.align`): the rows of files that it stands
 *  for, the names that files use for a holding, when an entry of a holding was first recorded, what the app
 *  worked out by itself with a device's rates, and which payments of a recurring rule are settled. */
export function alignFor(local: Record<string, Keyed[]>, remote: Record<string, Keyed[]>): NonNullable<MergeContext["align"]> {
  const by = new Map([Collections.transactions, Collections.holdingEvents].map((c) => [c as string, alignMarks(local[c] ?? [], remote[c] ?? [], isAutopayTransaction)]));
  const [here, there] = [local, remote].map((side) => valuesOf((side[Collections.holdingEvents] ?? []) as HoldingEvent[])) as [Values, Values];
  const [onMine, onTheirs] = [local, remote].map((side) => currenciesOf((side[Collections.accounts] ?? []) as Account[])) as [Currencies, Currencies];
  let entries: Set<string> | undefined; // read only when two devices named two entries for one payment
  const isThere = (id: ID): boolean => (entries ??= new Set([local, remote].flatMap((side) => (side[Collections.transactions] ?? []).map((t) => t.id)))).has(id);
  return (collection, ours, others) => {
    if (collection === Collections.recurring) {
      const both = [ours, others] as RecurringRule[] as [RecurringRule, RecurringRule];
      const said = joinSettled(...both, isThere);
      return both.some((r) => r.settled || r.resettled) ? (both.map((r) => saying(r, said) as Keyed) as [Keyed, Keyed]) : [ours, others];
    }
    const [mine, theirs] = collection === Collections.transactions ? touchedWins(ours as Transaction, others as Transaction) : [ours, others];
    if (collection === Collections.holdings) {
      const importSymbols = [...new Set([mine, theirs].flatMap((h) => (h as Holding).importSymbols ?? []))].sort();
      return importSymbols.length > 0 ? [{ ...mine, importSymbols }, { ...theirs, importSymbols }] : [mine, theirs];
    }
    const [a, b] = by.get(collection)?.(mine, theirs) ?? [mine, theirs];
    if (collection === Collections.holdingEvents) {
      const [m, t] = alignWalletMarks(a as HoldingEvent, b as HoldingEvent);
      return withFirstTime(m, t, here.get(m.holdingId), there.get(m.holdingId));
    }
    if (collection !== Collections.transactions) return [a, b]; // no other record says when it was changed (`alignMoney`)
    // A payment that only one device knows from the bank's file was for the amount it has there (`inPayersFile`).
    const inFile = ([mine, theirs] as Transaction[]).filter((t) => inPayersFile(t) && isAutopayTransaction(t));
    if (inFile.length !== 1 || !inPayersFile(a as Transaction)) return alignMoney(a as Transaction, b as Transaction, onMine, onTheirs);
    const { amount, currency } = inFile[0]!;
    return [{ ...a, amount, currency } as Keyed, { ...b, amount, currency } as Keyed];
  };
}

/** The values of each holding, typed or written by a refresh. */
type Values = ReadonlyMap<ID, HoldingEvent[]>;
function valuesOf(entries: readonly HoldingEvent[]): Values {
  const by = new Map<ID, HoldingEvent[]>();
  for (const e of entries) {
    if (e.type !== "valuation") continue;
    const list = by.get(e.holdingId);
    if (list) list.push(e);
    else by.set(e.holdingId, [e]);
  }
  return by;
}

/** Two copies of one entry of a holding that say the same: both with the earlier `createdAt`, as a value
 *  typed after that one took the entry into account (`tradeRecordedAfter`, BUG-86). With the later one
 *  when the holding's latest value is on the device that got the entry later, and was saved before it did:
 *  that value is of the holding without the entry (BUG-127). It can be on both devices, when it was synced
 *  before the entry came. Saved again on the other device it knew the entry. Not a refresh's price when the entry has units, as
 *  they are priced with it. `valuesA` and `valuesB`: the holding's values, as each copy's device has them.
 *  Also the later one of a value that a refresh wrote: it writes the same one again, and then it is about
 *  what is there by that time. */
export function withFirstTime(a: HoldingEvent, b: HoldingEvent, valuesA: readonly HoldingEvent[] = [], valuesB: readonly HoldingEvent[] = []): [HoldingEvent, HoldingEvent] {
  if (a.createdAt === b.createdAt || !a.createdAt || !b.createdAt || diffCollections([a], [b]).modified.length > 0) return [a, b];
  const [first, last, atFirst, atLast] = a.createdAt < b.createdAt ? [a.createdAt, b.createdAt, valuesA, valuesB] : [b.createdAt, a.createdAt, valuesB, valuesA];
  const shown = latestValuation([...atFirst, ...atLast]);
  const without = shown !== undefined && !(isPricedMark(shown) && a.units !== undefined) && atLast.some((v) => {
    const saved = lastSaved(v) ?? "";
    return v.id === shown.id && saved > first && saved < last && !atFirst.some((x) => x.id === v.id && (lastSaved(x) ?? "") > saved);
  });
  const createdAt = isAutoMark(a) || without ? last : first;
  return [a, b].map((e) => (e.createdAt === createdAt ? e : { ...e, createdAt })) as [HoldingEvent, HoldingEvent];
}

/** The records of a backup, `data`, as a restore writes them over those in `before` (`restoredOver`). What the
 *  app works out or fetches by itself, a card's automatic payment and a refresh's value, stays as it is in the
 *  backup, unless a person typed over it since: a restored one must not win over a newer one of another device.
 *  A value of a holding keeps the time from the backup in a note (`restoredValue`), as the figures go by it.
 *  Also when nothing in the backup needs that time: a purchase that it knows nothing of can come from another
 *  device with a merge. `revived`: the records of `data`, in its order, with a later time on those that this
 *  device had deleted. */
function restoredRecords(data: Record<string, Entity[]>, revived: Record<string, Entity[]>, before: Record<string, Entity[]>, now: string): Record<string, Entity[]> {
  const entries = new Set((data[Collections.transactions] ?? []).map((t) => t.id));
  const isThere = (id: ID): boolean => entries.has(id);
  return Object.fromEntries(
    Object.entries(revived).map(([collection, rows]) => {
      const there = new Map((before[collection] ?? []).map((r) => [r.id, r]));
      const restored = rows.map((r, i) => {
        const was = there.get(r.id);
        const e = collection === Collections.holdingEvents ? (data[collection]![i] as HoldingEvent) : undefined;
        const byApp = was && (isAutopay(collection, r.id) || (e && isAutoMark(e) && isAutoMark(was as unknown as HoldingEvent)));
        const asIs = !was || (byApp && diffCollections([was], [r]).modified.length > 0);
        const as = was && collection === Collections.recurring ? (restoredWords(r as unknown as RecurringRule, was as unknown as RecurringRule, isThere) as Entity) : r;
        const next = asIs ? r : (restoredOver(as, was, now) as Entity);
        return e?.type === "valuation" && next !== (e as Entity) ? (restoredValue(next as unknown as HoldingEvent, e) as unknown as Entity) : next;
      });
      return [collection, restored];
    }),
  );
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

/** `deletionsAfter`, and the newest time the cap cut off (`cutAt`), when it cut anything. `byImport`:
 *  an import or its undo deletes, which one entry alone doesn't show (`Deletion.undone`). `rowsOf`: the rows
 *  of files an entry stood for (`Deletion.rows`). `marks`: see `marksMoved`. `rules`: as they are after the write. */
export function deletionsAfterCut(
  stored: readonly Deletion[] | undefined,
  ops: readonly BatchOp[],
  now: string,
  byImport?: Built["byImport"],
  rowsOf?: (collection: string, id: string) => string[] | undefined,
  marks: readonly Deletion[] = [],
  rules: readonly RecurringRule[] = [],
): { list: Deletion[]; cutAt?: string } | undefined {
  // The LAST op on a record decides: a delete then a put of one id leaves it existing.
  const last = new Map<string, { collection: string; id: string; put?: Entity }>();
  for (const op of ops) {
    if (DEVICE_LOCAL.has(op.collection)) continue;
    const id = op.op === "put" ? op.value.id : op.id;
    last.set(deletionKey(op.collection, id), { collection: op.collection, id, ...(op.op === "put" ? { put: op.value } : {}) });
  }
  /** Payments that another entry is: one that goes for that one was deleted by nobody. */
  const forAnother = new Set(ops.some((o) => o.op === "delete" && o.collection === Collections.transactions) ? rules.flatMap(leftToAnother) : []);
  const added: Deletion[] = [];
  const put = new Set<string>();
  for (const e of last.values()) {
    if (e.put) {
      for (const key of keysOf(e.collection, e.put)) put.add(key);
      continue;
    }
    if (!remembered(e.collection, e.id, byImport !== undefined)) continue;
    const rows = rowsOf?.(e.collection, e.id);
    added.push({ collection: e.collection, id: e.id, at: now, ...(isAutopay(e.collection, e.id) || (e.collection === Collections.transactions && forAnother.has(e.id)) ? { undone: true } : {}), ...(rows?.length ? { rows } : {}) });
  }
  if (byImport && deletedAt(added).get(now)?.size === 1) for (const d of added) d.undone = true;
  const list = stored ?? [];
  // Of an import that no other device has heard of, nobody has the marks either: nothing to say of them.
  const told = marks.filter((d) => byImport !== "unshared" || !d.undone);
  if (told.length < marks.length) for (const d of marks) if (d.undone) put.add(deletionKey(ROW_MARK, d.id));
  if (added.length + marks.length === 0 && !list.some((d) => put.has(goneBy(d.collection, d.id)))) return undefined;
  return combineDeletionsCut([added, told, list], (collection, id) => put.has(goneBy(collection, id)));
}

/** The rows of a file that entries stand for by an import's changes. */
const rowsGiven = (changes: readonly ImportChange[]): string[] => changes.flatMap((c) => (c.to.importedAs as string[] | undefined) ?? []);

type Marks = { transactions: readonly Transaction[]; holdingEvents: readonly HoldingEvent[] };
/** For each record that a write deletes, the rows of files that go with it. One that another entry is or
 *  stands for `after` it, as when a double goes, doesn't. All of them for a card's payment by auto-pay
 *  (`deletionsFor`). */
const goneWith = (after: Marks): ((record: Entity) => string[]) => {
  let stand: Set<string> | undefined;
  return (record) => {
    const rows = rowsOf(record);
    if (rows.length === 0 || isAutopay(Collections.transactions, record.id)) return rows;
    stand ??= rowsIn([...after.transactions, ...after.holdingEvents]);
    return rows.filter((id) => !stand!.has(id));
  };
};

/** For a delete of what isn't there any more: as the person wanted, also when something still names it. */
const GONE_ALREADY: Built = { ops: [], patch: {} };

/** The records that `ops` delete, as they are in `before`. Looked up in one pass: one by one, thousands of
 *  them in a long list took seconds. */
const deletedBy = (ops: readonly BatchOp[], before: Record<string, readonly Entity[]>): Map<string, Entity> => {
  const ids = new Map<string, Set<string>>();
  for (const o of ops) if (o.op === "delete") ids.set(o.collection, (ids.get(o.collection) ?? new Set()).add(o.id));
  const found = new Map<string, Entity>();
  for (const [c, wanted] of ids) for (const r of before[c] ?? []) if (wanted.has(r.id)) found.set(deletionKey(c, r.id), r);
  return found;
};

/** `before` after `ops`. */
const written = (before: Marks, ops: readonly BatchOp[]): Marks => {
  const list = <T extends Entity>(collection: string, was: readonly T[]): readonly T[] => {
    const own = new Map(ops.filter((o) => o.collection === collection).map((o) => [o.op === "put" ? o.value.id : o.id, o]));
    return own.size === 0 ? was : [...was.filter((r) => !own.has(r.id)), ...[...own.values()].flatMap((o) => (o.op === "put" ? [o.value as T] : []))];
  };
  return { transactions: list(Collections.transactions, before.transactions), holdingEvents: list(Collections.holdingEvents, before.holdingEvents) };
};

/** For the deletion list (`ROW_MARK`), what a write does to the marks of entries: the rows that no entry
 *  stands for any more, which undoes every import in the list that gave one, and with `gives` those that one
 *  stands for now and didn't `before`. A row that goes with an entry deleted by hand is in `Deletion.rows`,
 *  unless `alsoGone`. */
export function marksMoved(before: Marks, after: Marks, stored: readonly Deletion[] | undefined, now: string, alsoGone: boolean, gives: boolean): Deletion[] {
  if (before.transactions === after.transactions && before.holdingEvents === after.holdingEvents) return [];
  const has = new Set([...after.transactions, ...after.holdingEvents].flatMap(rowsOf));
  let gone = [...before.transactions, ...before.holdingEvents].filter((r) => rowsOf(r).some((id) => !has.has(id)));
  if (gone.length > 0 && !alsoGone) {
    const there = new Set([...after.transactions, ...after.holdingEvents].map((r) => r.id));
    gone = gone.filter((r) => there.has(r.id));
  }
  const had = gives ? new Set([...before.transactions, ...before.holdingEvents].flatMap(rowsOf)) : has;
  const off = [...new Set(gone.flatMap(rowsOf))].filter((id) => !has.has(id));
  const given = [...has].filter((id) => !had.has(id));
  if (off.length + given.length === 0) return [];
  const listed = new Map<string, Deletion[]>();
  for (const d of stored ?? []) if (d.collection === ROW_MARK) listed.set(d.id, [...(listed.get(d.id) ?? []), d]);
  // A time that no other one of the row has.
  const mark = (id: string): Deletion => ({ collection: ROW_MARK, id, at: new Date(Math.max(Date.parse(now), ...(listed.get(id) ?? []).map((d) => Date.parse(d.at) + 1))).toISOString() });
  return [...off.flatMap((id) => (listed.get(id) ?? [mark(id)]).map((d): Deletion => ({ ...d, undone: true }))), ...given.map(mark)];
}

/** Spread into a snapshot: the deletion list, left out when empty so a device with nothing
 *  deleted publishes the same document as before, and the time up to which deletions may have been
 *  cut from it, left out when none were. */
function withDeletions(
  list: Deletion[],
  forgottenBefore?: string,
): Pick<SnapshotDoc, "deletions" | "deletionsForgottenBefore"> {
  return {
    ...(list.length > 0 ? { deletions: sent(list) } : {}),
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
  // A key as v1.1.0 wrote it for a version that can't be counted from ("...@8.5", "...@1e+300") names
  // no file as it is listed now, and as the highest of its file it would push out the key that does.
  const relevant = (k: string): boolean => countable(version(k)) === version(k) && version(k) >= watermark;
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

/** Where a device that lost its version counts on from (BUG-29). Its real number may be gone from the
 *  folder too, while another device remembers reading it: whatever this one sent below that number
 *  would count as read there, and be lost at that device's next sync. So it starts above any number
 *  a family gets to by editing. No screen shows it. */
const RECOUNT_FROM = 1e15;

/** The settings row as stored, its versions ones the app can count from. A restore on v1.1.0 or older
 *  could leave any number there, or none (BUG-29): the device then said "synced" whatever it held.
 *  So a row that had to be repaired always has something to send (`localVersion` the higher one)
 *  until a real sync, and nothing it can't be sure of counts as read. With a version lost, no file
 *  of its own from before can be told from one of a copied profile, so it starts another stay
 *  (`joinedAtVersion`) and asks about them. Worked out from the row alone, so every tab and every
 *  start gets the same until the next settings write stores it. `sharedVersion` is left alone: an
 *  import then counts as shared, which is the safe answer. */
function withReadableVersions(row: AppSettings): AppSettings {
  const { localVersion, lastSyncedVersion, joinedAtVersion = 0 } = row;
  const [local, synced, joined] = [localVersion, lastSyncedVersion, joinedAtVersion].map(countable);
  if (local === localVersion && synced === lastSyncedVersion && joined === joinedAtVersion) return row;
  const lost = local === undefined || synced === undefined || joined === undefined;
  return {
    ...row,
    localVersion: Math.max(local ?? 0, synced ?? 0, lost ? RECOUNT_FROM : 0) + 1,
    lastSyncedVersion: synced ?? 0,
    joinedAtVersion: lost ? RECOUNT_FROM : joined,
  };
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
  private readonly databaseIsNew?: () => void;
  private readonly repo: PortfolioRepo;
  private state: PortfolioState;
  private listeners = new Set<() => void>();
  /** Newest import-batch timestamp written//seen this session. Undo records are ordered
   *  (and pruned) by `createdAt` alone, so two batches landing in the SAME millisecond
   *  would be unorderable — the keep-cap could then drop the newest instead of the
   *  oldest, silently losing the undo for the import just made. `nextBatchAt` keeps the
   *  stamps strictly increasing so the ordering is always total. */
  private lastBatchAt = "";

  /** `databaseIsNew`: told before the first row goes into a database that has none. */
  constructor(adapter: StorageAdapter, databaseIsNew?: () => void) {
    this.adapter = adapter;
    this.databaseIsNew = databaseIsNew;
    adapter.onEnded = () => void this.lookForData();
    this.repo = createPortfolioRepo(adapter);
    this.state = {
      ready: false,
      people: [],
      accounts: [],
      categories: [],
      transactions: [],
      holdings: [],
      holdingEvents: [],
      recurring: [],
      fxRates: [],
      settings: defaultSettings(),
      fx: { base: "USD", rates: { USD: 1 } },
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
    if (next.accounts || next.holdings) this.listNewCurrency();
    // What was written is written: a screen that fails to take it in mustn't make the save read as
    // failed, or the owner saves it again (BUG-33).
    for (const cb of this.listeners) {
      try {
        cb();
      } catch (e) {
        console.error(e);
      }
    }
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
  /** How often this tab took over what another tab wrote. */
  caughtUp = 0;

  /** The day for which the rates in memory aren't the stored ones, as some are dated after it or the
   *  row of that day was left as it is; unset when they are the same. On another day, as when the
   *  date is put right with the app open, all are read again (BUG-136). */
  private ratesLeftOutOn?: string;

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const guarded = (): Promise<T> =>
      withCrossTabLock(fn).catch(async (e: unknown) => {
        if (isConnectionLost(e)) await this.lookForData();
        throw failedWrite(e); // so one nobody deals with is told about (state/failed-writes)
      });
    const run = this.writeChain.then(guarded, guarded);
    this.writeChain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private looking: Promise<void> | null = null;

  /** Is this device's data still there? Asked when the connection to it ended. An update of the app
   *  in another tab ends it too, and then it is, and newer than this tab. A database with another
   *  device id was started afresh by another tab after this one's was removed. */
  private lookForData(): Promise<void> {
    if (this.state.lost || !this.state.ready || !this.adapter.lookAgain) return Promise.resolve();
    return (this.looking ??= this.adapter
      .lookAgain(Collections.settings)
      .then(
        (rows): Lost | undefined => ((rows?.[0] as AppSettings | undefined)?.deviceId === this.state.settings.deviceId ? undefined : "removed"),
        (): Lost => "unreadable",
      )
      .then((lost) => {
        this.looking = null;
        if (!lost) return;
        dataLost(lost);
        this.emit({ lost });
      }));
  }

  /** Is this tab's memory the last copy of the data? Also finds out where the browser didn't tell. */
  async lostData(): Promise<boolean> {
    if (!this.state.lost)
      await this.settingsRow().catch((e: unknown) => (isConnectionLost(e) ? this.lookForData() : undefined));
    return this.state.lost !== undefined;
  }

  /** A backup went to the browser to be saved. */
  backupMade(): void {
    if (this.state.lost) this.emit({ backupMade: true });
  }

  // -- lifecycle -----------------------------------------------------------
  async init(): Promise<void> {
    const [people, accounts, categories, transactions, holdings, holdingEvents, recurring, storedRates, settingsRows] =
      await Promise.all([
        this.repo.people.getAll(),
        this.repo.accounts.getAll(),
        this.repo.categories.getAll(),
        this.repo.transactions.getAll(),
        this.repo.holdings.getAll(),
        this.repo.holdingEvents.getAll(),
        this.storedRules(),
        this.repo.fxRates.getAll(),
        this.adapter.collection<AppSettings>(Collections.settings).getAll(),
      ]);

    let settings = settingsRows[0] && withReadableVersions(settingsRows[0]);
    if (!settings) {
      settings = defaultSettings();
      this.databaseIsNew?.();
      await this.adapter.collection<AppSettings>(Collections.settings).put(settings);
    }

    const rates = this.ratesRead(storedRates, settings, { accounts, holdings });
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
      recurring,
      settings,
      ...rates,
      version,
      dirty: version > settings.lastSyncedVersion,
    });
    // Sweep expired/over-cap import-undo records on open (device-local, best-effort).
    void this.pruneImportBatches().catch(() => undefined);
  }

  /** Tabs of the app share the database but not memory: after another tab writes (an edit, a
   *  merge, an Undo merge, a sync), this tab still shows what it loaded, and its Undo merge row and
   *  sync state describe data that is no longer there (BUG-83). Reloads everything from the
   *  database, as at start, when the stored write counter differs from the one of the data this
   *  tab holds (`heldDataSeq`). When only the sync marks moved (another tab's upload, a version
   *  catch-up), takes them from the stored row without loading anything. Reads the exchange rates
   *  again when those in memory were for another day only (`ratesLeftOutOn`). Otherwise reads the one
   *  settings row and changes nothing. True when it changed anything. Inside the write lock, so it
   *  never lands in the middle of this tab's own write. */
  async reloadIfChangedElsewhere(): Promise<boolean> {
    const changed = await this.exclusive(async () => {
      if (!this.state.ready) return false;
      const row = await this.settingsRow();
      if (!row) return false;
      if ((row.dataSeq ?? 0) !== this.heldDataSeq) {
        await this.init();
        return true;
      }
      const newRates = this.ratesLeftOutOn !== undefined && this.ratesLeftOutOn !== todayIso();
      if (newRates) {
        this.emit(this.ratesRead(await this.repo.fxRates.getAll(), row));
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
        return newRates;
      }
      this.emit({ settings: row, fx: this.computeFx(this.state.fxRates, row), version, dirty });
      return true;
    });
    if (changed) this.caughtUp++;
    return changed;
  }

  /** What all the stored rates mean for this tab, `settings` being the row that was stored with them. */
  private ratesRead(stored: FxRateSnapshot[], settings: AppSettings, data: Listed = this.state): Rates {
    const today = todayIso();
    const fxRates = snapshotsUpTo(stored, today);
    this.ratesLeftOutOn = fxRates.length < stored.length ? today : undefined;
    // Also from rows that don't count themselves, when all are of days to come.
    const newest = fxRates.reduce((d, r) => (r.date > d ? r.date : d), "");
    const known = sortedByDate(stored.filter((r) => r.date <= newest));
    return this.standing(fxRates, known, settings, data);
  }

  /** What this tab said about the last answer, as far as `rows` still bear it out: another tab may have
   *  had a good answer since, or taken the new rate. It stands while the last known rate is the very one
   *  that was kept. For one of the newest row's own day that isn't enough, as a good answer can bring the
   *  same rate again: then no tab may have asked since. */
  private standing(fxRates: FxRateSnapshot[], rows: readonly FxRateSnapshot[], settings: AppSettings, data: Listed = this.state): Rates {
    const keptRates: Record<CurrencyCode, KeptRate> = { ...lastKnown(rows, this.listed(data)) };
    const refusedRates: Record<CurrencyCode, number> = {};
    const newest = rows[rows.length - 1];
    for (const [code, was] of Object.entries(this.state.keptRates ?? {})) {
      if (settings.fxUpdatedAt === this.answerAt && newest?.rates[code] === was.rate) keptRates[code] = was;
      const [rate, now] = [this.state.refusedRates?.[code], keptRates[code]];
      if (rate !== undefined && now?.rate === was.rate && now.since === was.since) refusedRates[code] = rate;
    }
    this.answerAt = settings.fxUpdatedAt;
    return { fxRates, keptRates, refusedRates, fx: this.computeFx(fxRates, settings, keptRates, data) };
  }

  /** `fxUpdatedAt` of the answer that the rates in memory are from. */
  private answerAt: string | undefined;

  private readonly listed = ({ accounts, holdings }: Listed = this.state): Set<CurrencyCode> => listedCurrencies(accounts, holdings);

  private computeFx(fxRates: FxRateSnapshot[], settings: AppSettings, kept: KeptRates = this.state.keptRates ?? {}, data?: Listed): FxTable {
    return tableNow(fxRates, kept, this.listed(data), settings.fxOverrides);
  }

  /** An account or investment in a currency that wasn't listed until now: its newest rate counts, or its last
   *  known one, and a past day without one goes by the days before it (`makeFxAt`).
   *  In memory only: what is stored stays, as it may be a rate that the person has taken. */
  private listNewCurrency(): void {
    const { accounts, holdings, fxRates, fx, settings } = this.state;
    const listed = new Set(fx.listed);
    if (![...accounts, ...holdings].some((x) => !listed.has(x.currency))) return;
    const keptRates = { ...this.state.keptRates, ...lastKnown(sortedByDate(fxRates), this.listed()) };
    this.state = { ...this.state, keptRates, fx: this.computeFx(fxRates, settings, keptRates) };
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
    build: () => Built | Promise<Built>,
  ): Promise<void> {
    return this.exclusive(async () => {
      // `await` so a thunk MAY read storage inside the lock. Sync thunks (all the small writes)
      // are unaffected; the import's validation needs it, because checking against this tab's
      // memory let a sibling tab's delete or re-denomination slip past.
      let built = await build();
      // One read of the settings row for the whole write (this check, floor + next row).
      const stored = built.ops.length > 0 ? await this.settingsRow() : undefined;
      if (stored && (stored.dataSeq ?? 0) !== this.heldDataSeq && (built.byApp || (await this.wouldUndo(built)))) {
        await this.init();
        this.caughtUp++;
        built = await build();
      }
      if (built.opened) built = await this.overNewer(built, built.opened);
      const before: Marks = built.read ?? this.state;
      const goes = deletedBy(built.ops, before as unknown as Record<string, readonly Entity[]>);
      // What is gone already isn't deleted once more. With a newer time it would take back what another
      // device has recorded since under the same id, as a deposit's payout (BUG-130).
      if (before === this.state) built = { ...built, ops: built.ops.filter((o) => o.op === "put" || goes.has(deletionKey(o.collection, o.id))) };
      // An automatic payout's sale is worked out when the data is read and never stored: saved,
      // it would count the payout twice and stay after the switch is turned off.
      if (built.ops.some((o) => o.op === "put" && o.collection === Collections.holdingEvents && isAutoPayout(o.value as HoldingEvent))) {
        throw new Error("A payout the app counts at maturity can't be saved as a transaction. Record what really arrived as a sale.");
      }
      const now = new Date().toISOString();
      // Every record this write puts carries the time of the edit, in storage and in memory alike
      // (BUG-05). Only here: a merge, pull or restore writes records exactly as they arrived.
      let { ops, patch } = stampEdits(built.ops, built.patch, now, built.noted);
      // A build that resolves to NO data ops (e.g. a price refresh whose target
      // holdings were all deleted/closed during the fetch await-gap) must not bump
      // the version or mark the document dirty — there is nothing to persist or
      // sync. Every other caller always produces at least one op.
      if (ops.length === 0) return;
      const version = this.versionFloorFrom(stored) + 1;
      // What this write deletes is remembered, in the same row as the write itself (BUG-03, BUG-04).
      const base = stored ?? this.state.settings;
      if (!built.read && ops.some((o) => o.op === "put" && rowsOf(o.value).length > 0)) {
        // An edit of a tab that is behind doesn't put back a mark that was taken off meanwhile.
        const off = marksOff(base.deletions);
        ops = ops.map((o) => (o.op === "put" ? { ...o, value: withoutMarks(o.value, off) } : o));
        for (const c of ["transactions", "holdingEvents"] as const) if (off.size > 0 && patch[c]) patch = { ...patch, [c]: (patch[c] as Entity[]).map((r) => withoutMarks(r, off)) };
      }
      const after = written(before, ops);
      const rowsGone = goneWith(after);
      const marks = marksMoved(before, after, base.deletions, now, built.byImport !== undefined, built.read !== undefined);
      const cut = deletionsAfterCut(base.deletions, built.byImport === "unshared" ? ops.filter((o) => o.op === "put") : ops, now, built.byImport, (collection, id) => {
        const was = goes.get(deletionKey(collection, id));
        return was && rowsGone(was);
      }, marks, (patch.recurring as RecurringRule[] | undefined) ?? this.state.recurring);
      // What the cap cut off is forgotten: remember up to when (see `deletionsForgottenBefore`).
      const forgotten = cut?.cutAt !== undefined ? laterForgotten(base.deletionsForgottenBefore, cut.cutAt) : undefined;
      const settings = await this.nextSettings(
        {
          ...built.settings?.(base),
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

  /** For a tab that is behind another one: would this write, worked out from the data it holds, go over a
   *  record that was changed, deleted or added meanwhile (BUG-137)? Then it is worked out again from what is
   *  stored. Only the records it writes or deletes are read, and a save that says what it was made from
   *  is left to `overNewer`. */
  private async wouldUndo(built: Built): Promise<boolean> {
    if (built.read && built.read !== this.state) return false; // made from what is stored
    const own = new Set(built.opened?.map((o) => o.was.id));
    for (const collection of EDITED) {
      const ops = built.ops.filter((o) => o.collection === collection && !(o.op === "put" && own.has(o.value.id)));
      if (ops.length === 0) continue;
      const ids = ops.map((o) => (o.op === "put" ? o.value.id : o.id));
      const about = new Set(ids);
      const list = this.state[collection] as readonly Entity[];
      const held = new Map(list.filter((r) => about.has(r.id)).map((r) => [r.id, r]));
      // Single reads are quicker for a few out of a long list. Above some thousands each takes longer and longer.
      const col = this.adapter.collection(collection);
      const all = ids.length > 200 && (ids.length > 5000 || ids.length * 10 > list.length) ? new Map((await col.getAll()).map((r) => [r.id, r])) : undefined;
      const stored = all ? ids.map((id) => all.get(id)) : await Promise.all(ids.map((id) => col.get(id)));
      const undoes = ops.some((_, i) => {
        const [had, now] = [held.get(ids[i]), stored[i]];
        if (!had) return now !== undefined; // under this id another tab has just added one
        return !now || diffCollections([had], [now]).modified.length > 0;
      });
      if (undoes) return true;
    }
    return false;
  }

  /** What the person was shown and chose to save over, for the save that follows. By the copy their form
   *  was opened with, so it never counts for another form of the same record. */
  private savedOver = new WeakMap<Entity, Changed>();

  /** The write with each record that was read before it (`opened`) put over what is stored now, or the
   *  question whether to (BUG-137). Inside the write, so nothing can come in between. */
  private async overNewer(built: Built, opened: readonly Opened[]): Promise<Built> {
    const asked: Changed[] = [];
    const next = new Map<string, Entity>();
    for (const { collection, was, only } of opened) {
      const put = built.ops.find((o) => o.op === "put" && o.collection === collection && o.value.id === was.id);
      if (put?.op !== "put") continue;
      const now = await this.adapter.collection(collection).get(was.id);
      const agreed = this.savedOver.get(was);
      this.savedOver.delete(was);
      if (!now) {
        if (only) throw new Error("It was deleted in another tab or on another device, so nothing was changed.");
        const bringBack = agreed !== undefined && !agreed.now;
        // A trade goes with its investment, and without that there is nothing to choose.
        if (bringBack || collection === Collections.holdingEvents) await this.pointsAtSomething(collection, put.value);
        if (!bringBack) asked.push({ collection, was, fields: [] });
        continue;
      }
      const over = overNow(was, put.value, now, { only, seen: agreed?.now });
      if ("ask" in over) asked.push({ collection, was, now, fields: over.ask });
      else {
        if (agreed) await this.pointsAtSomething(collection, put.value);
        if (over.save !== put.value) next.set(was.id, over.save);
      }
    }
    if (asked.length > 0) throw askAbout(asked, () => asked.forEach((c) => this.savedOver.set(c.was, c)));
    if (next.size === 0) return built;
    const swap = <T extends Entity>(r: T): T => (next.get(r.id) as T | undefined) ?? r;
    const patch = { ...built.patch };
    for (const c of EDITED) if (patch[c]) Object.assign(patch, { [c]: (patch[c] as Entity[]).map(swap) });
    return { ...built, ops: built.ops.map((o) => (o.op === "put" ? { ...o, value: swap(o.value) } : o)), patch };
  }

  /** An old copy saved over a newer one may name what was deleted with it: refused, as it would then
   *  belong to nothing. */
  private async pointsAtSomething(collection: string, record: Entity): Promise<void> {
    for (const [c, id] of recordRefs(collection, record)) {
      if (id === SHARED || c === Collections.recurring || (await this.adapter.collection(c).get(id))) continue;
      const what = { [Collections.people]: "person", [Collections.accounts]: "account", [Collections.categories]: "category" }[c] ?? "investment";
      throw new Error(what === "investment" ? "The investment it belongs to was deleted in another tab or on another device, so it can't be saved." : `The ${what} it names was deleted too. Pick another one, then save again.`);
    }
  }

  /** Everything one press of a form's Save writes, all of it or nothing (BUG-33). In several saves a
   *  failure in the middle leaves half of it, and pressing Save again then writes the first half
   *  twice. Each record is stamped as its own save does (`saveTransaction`, `saveHoldingEvent`).
   *  `opened`: the ones that were stored already, as they were when the form was opened. */
  async saveTogether(
    w: {
      accounts?: readonly Account[];
      transactions?: readonly Transaction[];
      holdings?: readonly Holding[];
      holdingEvents?: readonly HoldingEvent[];
    },
    opened?: readonly Opened[],
  ): Promise<void> {
    await this.commit(async () => {
      await this.fitsRules(w.accounts ?? []);
      const now = new Date().toISOString();
      const transactions = (w.transactions ?? []).map((t) => ({ ...t, updatedAt: now, author: this.state.settings.author }));
      const entries = entriesSaved(this.state.holdingEvents, w.holdingEvents ?? [], now);
      const put = (collection: string, rows: readonly Entity[]): BatchOp[] => rows.map((value) => ({ collection, op: "put", value }));
      const merged = <T extends Entity>(list: T[], rows: readonly T[]): T[] => rows.reduce((l, r) => this.replace(l, r), list);
      return {
        ops: [
          ...put(Collections.accounts, w.accounts ?? []),
          ...put(Collections.transactions, transactions),
          ...put(Collections.holdings, w.holdings ?? []),
          ...put(Collections.holdingEvents, entries.put),
          ...entries.gone.map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: e.id })),
        ],
        patch: {
          accounts: merged(this.state.accounts, w.accounts ?? []),
          transactions: merged(this.state.transactions, transactions),
          holdings: merged(this.state.holdings, w.holdings ?? []),
          holdingEvents: entries.after,
        },
        opened,
      };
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
  // `was` in the saves from here on: the record as it was when its form was opened (`overNewer`).
  async savePerson(p: Person, was?: Person): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.people, op: "put", value: p }],
      patch: { people: this.replace(this.state.people, p) },
      opened: openedAs(Collections.people, was),
    }));
  }
  /** Archive one, or bring it back. Only that changes, on the record as it is stored now. */
  async setArchived(collection: "people" | "accounts" | "categories", was: Person | Account | Category, archived: boolean): Promise<void> {
    const rec = { ...was, archived };
    await this.commit(async () => {
      if (collection === Collections.accounts) await this.fitsRules([rec as Account]);
      return {
        ops: [{ collection, op: "put", value: rec }],
        patch: { [collection]: this.replace<Entity>(this.state[collection], rec) },
        opened: [{ collection, was, only: true }],
      };
    });
  }
  async deletePerson(id: string): Promise<void> {
    // Refuse to orphan owned rows (there's no ownership-reassign UI, so they'd
    // be stuck rendering as "Unknown"). The check runs INSIDE the commit thunk so
    // it reads post-serialization state — a row referencing this person added by a
    // concurrent commit is seen, so the guard can't be raced into orphaning.
    await this.commit(async () => {
      if (!this.state.people.some((p) => p.id === id)) return GONE_ALREADY;
      const referenced =
        this.state.accounts.some((a) => a.personId === id) ||
        this.state.holdings.some((h) => h.personId === id) ||
        this.state.transactions.some((t) => t.personId === id || (t.sharedWith?.includes(id) ?? false));
      if (referenced) {
        throw new Error(
          "This person owns accounts, holdings, or transactions, or shares in a split one. Reassign or remove them first.",
        );
      }
      await this.freeOfRules({ personId: id });
      return {
        ops: [{ collection: Collections.people, op: "delete", id }],
        patch: { people: this.state.people.filter((x) => x.id !== id) },
      };
    });
  }

  /** A recurring payment names what the entries to come are for. As stored: another tab may have just added one. */
  private async freeOfRules(what: Parameters<typeof namedByRules>[1]): Promise<void> {
    const by = namedByRules(await this.storedRules(), what);
    if (by) throw new Error(by);
  }

  /** Can the recurring payments still be recorded on these accounts as they are saved? */
  private async fitsRules(accounts: readonly Account[]): Promise<void> {
    const rules = accounts.length > 0 ? await this.storedRules() : [];
    if (rules.length === 0) return;
    for (const a of accounts) {
      const archives = a.archived && !(await this.repo.accounts.get(a.id))?.archived;
      const held = currencyHeld(rules, a) ?? (archives ? archivingStops(rules, a.id, todayIso()) : undefined);
      if (held) throw new Error(held);
    }
  }

  // -- accounts ------------------------------------------------------------
  async saveAccount(a: Account, was?: Account): Promise<void> {
    await this.commit(async () => {
      await this.fitsRules([a]);
      return {
        ops: [{ collection: Collections.accounts, op: "put", value: a }],
        patch: { accounts: this.replace(this.state.accounts, a) },
        opened: openedAs(Collections.accounts, was),
      };
    });
  }
  /** The owner's answer to "do you owe this?", asked about a card or loan whose opening balance is
   *  above 0 (BUG-01): the amount turned into a debt, or marked as really in their favour. `amount`
   *  is the one they were asked about. It is checked against what is stored now, not this tab's
   *  memory: another tab may have answered already, or changed the amount. Then nothing is written,
   *  and this returns false. */
  async answerOpening(id: string, amount: number, owed: boolean): Promise<boolean> {
    let answered = false;
    await this.commit(async () => {
      const a = await this.repo.accounts.get(id);
      answered = a !== undefined && isUnsaid(a) && a.openingBalance === amount;
      if (!a || !answered) return { ops: [], patch: {} };
      const rec = withAnswer(a, owed);
      return {
        ops: [{ collection: Collections.accounts, op: "put", value: rec }],
        patch: { accounts: this.replace(this.state.accounts, rec) },
      };
    });
    return answered;
  }
  async deleteAccount(id: string): Promise<void> {
    // Refuse to orphan history: deleting an account with transactions/holdings
    // would drop its balance from net worth while the rows linger as "—". Checked
    // inside the commit thunk so a concurrently-added referencing row is seen.
    // Recorded auto-pay transfers count too (BUG-11): they are the card's payment
    // history, and deleting them would show the card owing everything ever paid. A
    // payer that has none yet can go; a card's auto-pay naming it is then cleared.
    await this.commit(async () => {
      if (!this.state.accounts.some((a) => a.id === id)) return GONE_ALREADY;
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
      await this.freeOfRules({ accountId: id });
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
  async saveCategory(c: Category, was?: Category): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.categories, op: "put", value: c }],
      patch: { categories: this.replace(this.state.categories, c) },
      opened: openedAs(Collections.categories, was),
    }));
  }
  async deleteCategory(id: string): Promise<void> {
    // Checked inside the commit thunk (post-serialization state) so a concurrently
    // added referencing transaction / subcategory is seen and not orphaned.
    await this.commit(async () => {
      if (!this.state.categories.some((c) => c.id === id)) return GONE_ALREADY;
      // Refuse to orphan history: transactions referencing this category would
      // lose their label and collapse under "Unknown" in filters/rollups.
      if (this.state.transactions.some((t) => t.categoryId === id)) {
        throw new Error("This category is used by transactions — reassign or remove them first.");
      }
      // And don't orphan subcategories under a deleted parent.
      if (this.state.categories.some((c) => c.parentId === id)) {
        throw new Error("This category has subcategories — remove them first.");
      }
      await this.freeOfRules({ categoryId: id });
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
    let moving: Set<string> | undefined;
    await this.commit(() => {
      if (sourceId === targetId) throw new Error("Cannot merge a category into itself");
      const source = this.state.categories.find((c) => c.id === sourceId);
      const target = this.state.categories.find((c) => c.id === targetId);
      if (!source) {
        // Another tab did it first (`commit` works this out again then), or deleted an empty one.
        const there = (id: string, at: string | undefined): boolean => !moving!.has(id) || at === targetId;
        const moved = this.state.recurring.every((r) => r.terms.every((t) => t.categoryId !== sourceId));
        if (moving && moved && this.state.transactions.every((t) => there(t.id, t.categoryId)) && this.state.categories.every((c) => there(c.id, c.parentId))) return { ops: [], patch: {} };
        throw new Error("Source category not found");
      }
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
        // A recurring payment that nobody edited still isn't (its rule gets the new category too).
        .map((t): Transaction => (isUntouched(t) ? writtenByApp({ ...t, categoryId: targetId }, now) : { ...t, categoryId: targetId, updatedAt: now, author }));
      const reparented = children.map((c): Category => ({ ...c, parentId: targetId }));
      const inTerms = (r: RecurringRule): boolean => r.terms.some((t) => t.categoryId === sourceId);
      const rules = this.state.recurring.map((r) => (inTerms(r) ? { ...r, terms: r.terms.map((t) => (t.categoryId === sourceId ? { ...t, categoryId: targetId } : t)) } : r));

      // Nothing actually changes? (no txns, no children) — still delete the source.
      const movedIds = new Set(movedTxns.map((t) => t.id));
      const reparentedIds = new Set(reparented.map((c) => c.id));
      moving = new Set([...movedIds, ...reparentedIds]);
      const ops: BatchOp[] = [
        ...movedTxns.map((t): BatchOp => ({ collection: Collections.transactions, op: "put", value: t })),
        ...reparented.map((c): BatchOp => ({ collection: Collections.categories, op: "put", value: c })),
        ...rules.filter((r, i) => r !== this.state.recurring[i]).map((value): BatchOp => ({ collection: Collections.recurring, op: "put", value })),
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
          recurring: rules,
        },
      };
    });
  }

  // -- transactions --------------------------------------------------------
  async saveTransaction(t: Transaction, was?: Transaction): Promise<void> {
    await this.commit(() => {
      const is = isRecurringTransaction(t) ? this.state.transactions.find((x) => x.id === t.id) : undefined;
      // Opened and saved as it was: a payment that the app added is still the app's, and goes on with its rule.
      if (is && diffCollections([is], [t]).modified.length === 0) return { ops: [], patch: {} };
      const rec = { ...t, updatedAt: new Date().toISOString(), author: this.state.settings.author };
      return {
        ops: [{ collection: Collections.transactions, op: "put", value: rec }],
        patch: { transactions: this.replace(this.state.transactions, rec) },
        opened: openedAs(Collections.transactions, was),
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
      const next = new Map(old.map((t) => [t.id, writtenByApp(asCorrection(t), now)]));
      return {
        ops: [...next.values()].map((value): BatchOp => ({ collection: Collections.transactions, op: "put", value })),
        patch: { transactions: this.state.transactions.map((t) => next.get(t.id) ?? t) },
        byApp: true,
      };
    });
    return count;
  }
  /** One of two entries that were the same (`domain/import/doubles`) goes. The other then stands for
   *  its file row too, so importing that file again brings nothing back. False when one of them is
   *  gone by now. */
  async dropDouble(kind: "transactions" | "holdingEvents", goes: string, stays: string): Promise<boolean> {
    let done = false;
    await this.commit(() => {
      const list: readonly (Transaction | HoldingEvent)[] = this.state[kind];
      const [out, kept] = [list.find((x) => x.id === goes), list.find((x) => x.id === stays)];
      done = out !== undefined && kept !== undefined && goes !== stays && (kind === "holdingEvents" || cantGo(out as Transaction, kept as Transaction) === null);
      if (!done) return { ops: [], patch: {} };
      if (kind === "transactions") return this.leftTo(out as Transaction, kept as Transaction);
      const next = standingFor(kept as HoldingEvent, out as HoldingEvent, this.state.holdingEvents);
      // The value typed for what the sale left is of the sale that stays from now on.
      const rests = next.type === "sell" ? restsOf(this.state.holdingEvents, out as HoldingEvent) : [];
      const moved = rests.map((e): HoldingEvent => ({ ...e, id: movedRestId(e, stays) }));
      const left = this.replace(this.state.holdingEvents, next).filter((e) => e.id !== goes && !rests.includes(e));
      const ops: BatchOp[] = [...[goes, ...rests.map((e) => e.id)].map((id): BatchOp => ({ collection: kind, op: "delete", id })), ...[next, ...moved].map((value): BatchOp => ({ collection: kind, op: "put", value }))];
      return { ops, noted: true, read: this.state, patch: { holdingEvents: [...left, ...moved] } };
    });
    return done;
  }
  /** The write that takes the entry `out` out as `kept` is the same payment. What went by the first one goes by the
   *  other from then on: its rows of files, a recurring payment that it was or was said to be, and a deposit's closing
   *  sale that named it as its money. */
  private leftTo(out: Transaction, kept: Transaction): Built {
    const { transactions, holdingEvents, recurring } = this.state;
    const now = new Date().toISOString();
    const next = standingFor(kept, out, transactions);
    const named = holdingEvents.filter((e) => e.txnId === out.id).map((e) => writtenByApp({ ...e, txnId: kept.id }, now));
    const rules = this.rulesWithout(new Set([out.id]), now, new Map([[out.id, kept.id]]));
    return {
      ops: [
        { collection: Collections.transactions, op: "delete", id: out.id },
        { collection: Collections.transactions, op: "put", value: next },
        ...rules.ops,
        ...named.map((value): BatchOp => ({ collection: Collections.holdingEvents, op: "put", value })),
      ],
      noted: true,
      read: this.state,
      patch: {
        transactions: this.replace(transactions, next).filter((x) => x.id !== out.id),
        ...(named.length > 0 ? { holdingEvents: holdingEvents.map((e) => named.find((n) => n.id === e.id) ?? e) } : {}),
        ...rules.patch,
      },
      ...(recurring.length > 0 ? { byApp: true as const } : {}),
    };
  }
  /** Two entries marked as one row of a file (`sureDoubles`) are two payments after all: `first` stops
   *  standing for that row, so nothing says they are one any more. */
  async keepDoubles(kind: "transactions" | "holdingEvents", first: string, second: string): Promise<void> {
    await this.commit(() => {
      const list: readonly (Transaction | HoldingEvent)[] = this.state[kind];
      const [a, b] = [list.find((x) => x.id === first), list.find((x) => x.id === second)];
      if (!a || !b) return { ops: [], patch: {} };
      const shared = new Set(sharedRows(a, b));
      // Two transfers can each stand for the other: then `second` stops too.
      const back = b.importedAs?.includes(a.id) === true;
      if (shared.size === 0 && !back) return { ops: [], patch: {} };
      const marked = (x: Transaction | HoldingEvent, not: (id: string) => boolean, itself: boolean): Transaction | HoldingEvent => {
        const rows = [...new Set([...(x.importedAs ?? []).filter((id) => !not(id)), ...(itself ? [x.id] : [])])];
        return { ...x, importedAs: rows.length > 0 ? rows : undefined };
      };
      // The row's own entry says so, for a merge with a device that still has the mark (`alignMarks`).
      const next = [marked(a, (id) => shared.has(id), back)];
      if (back || shared.has(b.id)) next.push(marked(b, (id) => id === a.id, shared.has(b.id)));
      const byId = new Map(next.map((x) => [x.id, x]));
      return { ops: next.map((value): BatchOp => ({ collection: Collections[kind], op: "put", value })), noted: true, patch: { [kind]: list.map((x) => byId.get(x.id) ?? x) } };
    });
  }
  /** A payment of a recurring rule stays deleted: the rule says so in the same write. */
  async deleteTransaction(id: string): Promise<void> {
    await this.commit(() => this.takingOut(id));
  }

  /** The write that deletes an entry. */
  private takingOut(id: ID): Built {
    const rules = this.rulesWithout(new Set([id]), new Date().toISOString());
    return {
      ops: [{ collection: Collections.transactions, op: "delete", id } as BatchOp, ...rules.ops],
      patch: { transactions: this.state.transactions.filter((x) => x.id !== id), ...rules.patch },
      noted: rules.noted,
      byApp: true, // another tab may have just said that this entry is a payment of a rule
    };
  }

  // -- recurring payments --------------------------------------------------
  // All of them work on what is stored (`byApp`): a tab that is behind reads that first, as what is due
  // follows from every rule and entry together.

  /** The stored rules, but for one that can't be read (`isWholeRule`): it stays where it is. */
  private async storedRules(): Promise<RecurringRule[]> {
    return (await this.repo.recurring.getAll()).filter(isWholeRule);
  }

  /** The rules that say so when these entries go (`withoutPayments`), as part of the write that takes them out. */
  private rulesWithout(gone: ReadonlySet<ID>, now: string, by?: ReadonlyMap<ID, ID>): { ops: BatchOp[]; patch: Partial<PortfolioState>; noted?: ReadonlySet<string> } {
    const changed = withoutPayments(this.state.recurring, this.state.transactions, gone, todayIso(), now, by);
    if (changed.length === 0) return { ops: [], patch: {} };
    return this.putRules(changed);
  }

  /** Rules that the app writes with their own time (`writtenByApp`). */
  private putRules(rules: readonly RecurringRule[]): { ops: BatchOp[]; patch: Pick<PortfolioState, "recurring">; noted: ReadonlySet<string> } {
    const next = new Map(rules.map((r) => [r.id, r]));
    return {
      ops: rules.map((value): BatchOp => ({ collection: Collections.recurring, op: "put", value })),
      patch: { recurring: this.state.recurring.map((r) => next.get(r.id) ?? r) },
      noted: new Set(next.keys()),
    };
  }

  private ruleNow(id: ID): RecurringRule {
    const r = this.state.recurring.find((x) => x.id === id);
    if (!r) throw new Error("It was deleted in another tab or on another device, so nothing was changed.");
    return r;
  }

  /** Store the rule that `change` makes, with what is due by it until today in the same write. Nothing is
   *  written when it gives the stored one back. */
  private async changeRule(change: () => RecurringRule, opened?: Opened[]): Promise<void> {
    await this.commit(() => {
      const { recurring, accounts, transactions } = this.state;
      const wanted = change();
      const is = recurring.find((r) => r.id === wanted.id);
      if (is !== undefined && wanted === is) return { ops: [], patch: {} };
      const today = todayIso();
      // What was answered or deleted since the form was opened is no part of the form.
      const rule = checkedRule(is ? saying(wanted, joinSettled(is, wanted)) : wanted, is, this.state, today);
      const rules = this.replace(recurring, rule);
      const due = withDueRecurring(rules, accounts, transactions, today, new Date().toISOString(), { ...this.state, only: rule.id });
      const stored = due?.rules.find((r) => r.id === rule.id) ?? rule;
      return {
        ops: [
          { collection: Collections.recurring, op: "put", value: stored },
          ...(due?.put.transactions ?? []).map((value): BatchOp => ({ collection: Collections.transactions, op: "put", value })),
        ],
        patch: { recurring: due?.rules ?? rules, ...(due ? { transactions: due.transactions } : {}) },
        opened,
        byApp: true,
      };
    });
  }

  /** A new recurring payment, or a changed one, and what is due by it. It refuses one that can't be recorded
   *  (`checkedRule`). */
  async saveRecurring(rule: RecurringRule, was?: RecurringRule): Promise<void> {
    await this.changeRule(() => rule, openedAs(Collections.recurring, was));
  }

  /** `from`: the first day without a payment. One that is paused already stays as it is. */
  async pauseRecurring(id: ID, from: string): Promise<void> {
    await this.changeRule(() => {
      const is = this.ruleNow(id);
      if (recurringState(is, todayIso()) === "stopped") throw new Error(`${is.name} is stopped, so there is nothing to pause.`);
      return is.pauses?.some((p) => p.to === undefined && p.from <= from) ? is : pausedFrom(is, from);
    });
  }

  /** Go on after a pause, or after it was stopped. Nothing is added for the time between. */
  async resumeRecurring(id: ID, today: string): Promise<void> {
    await this.changeRule(() => {
      const is = this.ruleNow(id);
      return recurringState(is, today) === "active" ? is : goingOn(is, today);
    });
  }

  /** `last`: the last day on which one can be due. The recorded ones stay. */
  async stopRecurring(id: ID, last: string): Promise<void> {
    await this.changeRule(() => stoppedAfter(this.ruleNow(id), last));
  }

  /** Only one without a payment on record: with one the entries would belong to nothing. */
  async deleteRecurring(id: ID): Promise<void> {
    await this.commit(() => {
      const { recurring, transactions } = this.state;
      const is = recurring.find((r) => r.id === id);
      if (!is) return GONE_ALREADY;
      if (hasPayments(is, transactions)) throw new Error(`${is.name} has payments on record, so it can't be deleted. Stop it instead: the payments stay.`);
      return { ops: [{ collection: Collections.recurring, op: "delete", id }], patch: { recurring: recurring.filter((r) => r.id !== id) }, byApp: true };
    });
  }

  /** The answer to a `RecurringAsk`: the entry that is this payment, or that it is another one. Nothing is
   *  written when it was answered already. */
  async answerRecurring(ruleId: ID, due: string, answer: { same: ID } | "add"): Promise<void> {
    await this.commit(() => {
      const { recurring, accounts, transactions } = this.state;
      const now = new Date().toISOString();
      const is = this.ruleNow(ruleId);
      const plan = planRecurring(recurring, accounts, transactions, todayIso(), { ...this.state, only: ruleId });
      const payment = plan.asks.find((a) => a.due === due)?.payment ?? plan.toAdd.find((p) => p.date === due);
      if (!payment) return { ops: [], patch: {}, byApp: true };
      if (answer === "add") {
        // The rule notes that this one is the payment, or the same question would come up again with both there.
        const value = writtenByApp(payment, now);
        const said = this.putRules([settledAs(is, due, payment.id, now)]);
        return { ...said, ops: [...said.ops, { collection: Collections.transactions, op: "put", value }], patch: { ...said.patch, transactions: [...transactions, value] }, byApp: true };
      }
      if (!transactions.some((t) => t.id === answer.same)) throw new Error("That entry isn't there any more, so nothing was changed.");
      if (recurring.some((r) => Object.values(r.settled ?? {}).includes(answer.same))) throw new Error("That entry is another recurring payment already, so nothing was changed.");
      return { ...this.putRules([settledAs(is, due, answer.same, now)]), byApp: true };
    });
  }

  /** The answer to a `RecurringStray`: the entry goes, or it is the person's own from now on. Of one that is there
   *  twice (`same`, `alike`) the rule notes which entry is the payment: `otherId`, the one that the question named, or
   *  with "keep" its own, and nothing is asked about it again. */
  async answerRecurringStray(entryId: ID, answer: "delete" | "keep", otherId?: ID): Promise<void> {
    await this.commit(() => {
      const { recurring, accounts, transactions } = this.state;
      const is = transactions.find((t) => t.id === entryId);
      if (!is) return GONE_ALREADY;
      const stray = planRecurring(recurring, accounts, transactions, todayIso(), this.state).strays.find((s) => s.entry.id === entryId);
      if (otherId !== undefined && stray?.other?.id !== otherId) throw new Error("That entry was changed or deleted meanwhile, so nothing was changed.");
      if (answer === "delete") return stray?.other ? this.leftTo(is, stray.other) : this.takingOut(entryId);
      if (stray?.other) return { ...this.putRules([saidNoOther(stray.rule, stray.due, new Date().toISOString())]), byApp: true };
      const rec: Transaction = { ...is, updatedAt: new Date().toISOString(), author: this.state.settings.author };
      return { ops: [{ collection: Collections.transactions, op: "put", value: rec }], patch: { transactions: this.replace(this.state.transactions, rec) }, byApp: true };
    });
  }

  dismissRecurringAdded(): void {
    this.emit({ recurringAdded: undefined });
  }

  /** Add the recurring payments that fell due by `asOf` (`domain/recurring`), and then, as those count in a
   *  card's statement, bring the managed credit-card auto-pay transfers in line with each card's
   *  config as of `asOf`: create newly-due payoffs, update ones whose statement
   *  amount changed, and delete any no longer wanted (auto-pay turned off, a cycle
   *  now fully credited, config narrowed). Deterministic ids make this idempotent —
   *  when nothing differs it produces ZERO ops, so `commit` is a true no-op (no
   *  version bump, no dirty flag, no sync churn). Safe to call on every state
   *  change; NOT called from inside another commit (that would deadlock the lock).
   */
  async reconcileAutopay(asOf: string): Promise<void> {
    let added: ID[] = [];
    await this.commit(() => {
      // The DECISION (create-gate, update-if-changed, delete-by-desire) is a pure
      // domain function so it's testable without the store; here we just stamp and
      // persist it.
      const now = new Date().toISOString();
      const fxAt = makeFxAt(this.state.fxRates, this.state.fx.base, this.state.fx);
      const recurring = withDueRecurring(this.state.recurring, this.state.accounts, this.state.transactions, asOf, now, this.state);
      added = recurring?.added ?? [];
      const held = recurring?.transactions ?? this.state.transactions;
      // What arrived on the card has to be stored before its payment is (BUG-162): one write for both.
      const known = withArrived(this.state.accounts, held, asOf, fxAt, now);
      const desired = desiredAutopayTransfers(this.state.accounts, known, asOf, this.state.fx);
      const existing = known.filter(isAutopayTransaction);
      const { toPut, toDeleteIds } = planAutopayReconcile(existing, desired, asOf);
      // Nothing changed → true no-op (commit skips the version bump on empty ops).
      if (toPut.length === 0 && toDeleteIds.length === 0 && known === held && !recurring) return { ops: [], patch: {} };

      const author = this.state.settings.author;
      const puts = new Map<string, Transaction>(toPut.map((d) => [d.id, { ...d, updatedAt: now, author }]));
      const deletes = new Set(toDeleteIds);
      // By place in the list: what fell due is at its end.
      const arrived = known.filter((t, i) => t !== this.state.transactions[i]);
      const rules = recurring?.put.rules.length ? this.putRules(recurring.put.rules) : undefined;
      const ops: BatchOp[] = [
        ...(rules?.ops ?? []),
        ...arrived.map((value): BatchOp => ({ collection: Collections.transactions, op: "put", value })),
        ...[...puts.values()].map(
          (rec): BatchOp => ({ collection: Collections.transactions, op: "put", value: rec }),
        ),
        ...toDeleteIds.map((id): BatchOp => ({ collection: Collections.transactions, op: "delete", id })),
      ];
      // Rebuild the transactions list in ONE pass (O(T + changes)) rather than a
      // replace/filter per change (O(changes × T)) — matters on first-load catch-up.
      const next: Transaction[] = [];
      for (const t of known) {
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
      // A payment that goes, and that a recurring one was left to: that one is due again, in the same write.
      const again = this.state.recurring.some((r) => Object.values(r.settled ?? {}).some((id) => deletes.has(id))) ? withDueRecurring(this.state.recurring, this.state.accounts, next, asOf, now, this.state) : undefined;
      ops.push(...(again?.put.transactions ?? []).map((value): BatchOp => ({ collection: Collections.transactions, op: "put", value })));
      added = [...added, ...(again?.added ?? [])];
      return { ops, patch: { transactions: again?.transactions ?? next, ...rules?.patch }, noted: rules?.noted, byApp: true };
    });
    if (added.length > 0) this.emit({ recurringAdded: [...(this.state.recurringAdded ?? []), ...added] });
  }

  // -- holdings & events ---------------------------------------------------
  async saveHolding(h: Holding, was?: Holding): Promise<void> {
    await this.commit(() => ({
      ops: [{ collection: Collections.holdings, op: "put", value: h }],
      patch: { holdings: this.replace(this.state.holdings, h) },
      opened: openedAs(Collections.holdings, was),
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
  /** The records a fixed-deposit settle reads, taken from the live state inside a commit. Read again from
   *  storage first when another tab wrote since: it may have settled the same deposit. */
  private async settleContext(holdingId: string): Promise<SettleContext> {
    if (((await this.settingsRow())?.dataSeq ?? 0) !== this.heldDataSeq) {
      await this.init();
      this.caughtUp++;
    }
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

  /** A fixed id (`settledIds`) is left for a random one where a record has it already, as when a merge
   *  took the deposit back but not its payout, and where it was deleted at a time that this device's
   *  clock hasn't reached: the new record would read as the one that was deleted, and go with it. */
  private settleTools(): PlanTools {
    const { transactions, holdings, holdingEvents, settings } = this.state;
    const now = new Date().toISOString();
    const has = (rows: readonly Entity[], id: ID): boolean => rows.some((r) => r.id === id);
    const free = (id: ID): boolean =>
      !has(transactions, id) && !has(holdings, id) && !has(holdingEvents, id) && !settings.deletions?.some((d) => d.id === id && Date.parse(d.at) >= Date.parse(now));
    return { newId: (fixed) => (free(fixed) ? fixed : newId()), now, author: settings.author };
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
    await this.commit(async () => {
      const plan = planSettle(req, await this.settleContext(holdingId), this.settleTools());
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
    await this.commit(async () => {
      const plan = planRepairSale(req, await this.settleContext(holdingId), this.settleTools());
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
    await this.commit(async () => {
      const { holding, events, accounts } = await this.settleContext(holdingId);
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
  async saveHoldingEventWithLink(e: HoldingEvent, link: { accountId: string; from: string }, was?: HoldingEvent): Promise<void> {
    await this.commit(() => {
      const holding = this.state.holdings.find((h) => h.id === e.holdingId);
      if (!holding) throw new Error("Holding not found");
      if (buySource(holding, this.state.accounts, link.from).kind !== "open") {
        throw new Error("This holding's cash can't be linked here. Open the holding and use Edit details, Cash.");
      }
      const problem = cashLinkError(holding, this.state.accounts.find((a) => a.id === link.accountId));
      if (problem) throw new Error(problem);
      if (!isValidIsoDate(link.from)) throw new Error("Enter the buy's date (dd/mm/yyyy)");
      const entries = entriesSaved(this.state.holdingEvents, [e], new Date().toISOString());
      const linked: Holding = { ...holding, cashAccountId: link.accountId, cashLinkFrom: link.from };
      return {
        ops: [
          ...entries.put.map((value): BatchOp => ({ collection: Collections.holdingEvents, op: "put", value })),
          { collection: Collections.holdings, op: "put", value: linked },
          ...entries.gone.map((r): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: r.id })),
        ],
        patch: {
          holdingEvents: entries.after,
          holdings: this.replace(this.state.holdings, linked),
        },
        opened: openedAs(Collections.holdingEvents, was),
      };
    });
  }
  /** Stamped with its creation time (once), so same-date valuations have a tiebreak. */
  async saveHoldingEvent(e: HoldingEvent, was?: HoldingEvent): Promise<void> {
    await this.saveTogether({ holdingEvents: [e] }, openedAs(Collections.holdingEvents, was));
  }
  /** One entry; with a sale go the values typed for what it left (`restsOf`), in the same write. */
  async deleteHoldingEvent(id: string): Promise<void> {
    await this.commit(() => {
      const entry = this.state.holdingEvents.find((e) => e.id === id);
      const gone = new Set([id, ...(entry ? restsOf(this.state.holdingEvents, entry) : []).map((e) => e.id)]);
      return {
        ops: [...gone].map((x): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: x })),
        patch: { holdingEvents: this.state.holdingEvents.filter((e) => !gone.has(e.id)) },
      };
    });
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
        byApp: true,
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
   *  is, is dropped; a day the user entered or edited a value for by hand is left alone. A holding
   *  the plan found again (`resume`) counts again only if it still is the kind that comes back.
   *  Returns the names of the holdings actually created, how many existing ones got a value, and
   *  the ids of every holding that got one, and of every one that counts again. */
  async applyWalletRefresh(plan: Pick<WalletPlan, "date" | "create" | "valuations" | "resume">): Promise<{ created: string[]; updated: number; written: string[]; resumed: string[] }> {
    let result: { created: string[]; updated: number; written: string[]; resumed: string[] } = { created: [], updated: 0, written: [], resumed: [] };
    if (plan.create.length === 0 && plan.valuations.length === 0 && !plan.resume?.length) return result;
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
      const now = new Date().toISOString();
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
        const made = writtenByApp(h, now);
        byId.set(h.id, made);
        create.push(made);
      }
      const resumed: Holding[] = [];
      for (const { id } of plan.resume ?? []) {
        const h = byId.get(id);
        if (!h || !stoppedUnread(h) || h.accountId === undefined || !liveAccounts.has(h.accountId)) continue;
        const back = writtenByApp(countAgain(h), now);
        byId.set(id, back);
        resumed.push(back);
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
        const slot = refreshTarget(storedByHolding.get(h.id) ?? [], h.id, plan.date, true);
        if ("reason" in slot) continue;
        recs.push({ ...v, id: slot.id, date: slot.date, holdingId: h.id });
        touched.set(h.id, h);
      }
      const createdIds = new Set(create.map((h) => h.id));
      const unpaired = withoutPairs(storedEvents, new Set([...[...create, ...resumed].map((h) => h.id), ...foundAgain(recs, storedByHolding)]));
      result = { created: create.map((h) => h.name), updated: recs.filter((e) => !createdIds.has(e.holdingId)).length, written: recs.map((e) => e.holdingId), resumed: resumed.map((h) => h.id) };
      // This tab's view: the new holdings, plus any holding another tab created that now gets a
      // value here (so the value is never shown against a holding this tab doesn't know).
      const known = new Set(this.state.holdings.map((h) => h.id));
      const toView = [...create, ...resumed, ...[...touched.values()].filter((h) => !known.has(h.id) && !createdIds.has(h.id))];
      return {
        ops: [
          ...[...create, ...resumed].map((h): BatchOp => ({ collection: Collections.holdings, op: "put", value: h })),
          ...[...unpaired, ...recs].map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "put", value: e })),
        ],
        noted: true,
        patch: {
          holdings: toView.reduce((list, h) => this.replace(list, h), this.state.holdings),
          holdingEvents: [...unpaired, ...recs].reduce((list, e) => this.replace(list, e), this.state.holdingEvents),
        },
      };
    });
    return result;
  }

  /** Save the owner's answer about wallet holdings (domain/wallet-watch), with the change of the
   *  account it goes with, in one commit. `build` works it out from what is stored now, as another
   *  tab may have read the wallet or answered meanwhile. `account`: that account as it was before. */
  async answerWallet(build: (s: Pick<PortfolioState, "accounts" | "holdings" | "holdingEvents">) => WalletWrites, account?: Omit<Opened, "collection">): Promise<void> {
    await this.commit(async () => {
      const [accounts, holdings, holdingEvents] = await Promise.all([this.repo.accounts.getAll(), this.repo.holdings.getAll(), this.repo.holdingEvents.getAll()]);
      const w = build({ accounts, holdings, holdingEvents });
      const put = (collection: string, list: readonly Entity[] | undefined): BatchOp[] => (list ?? []).map((value) => ({ collection, op: "put", value }));
      return {
        ops: [...put(Collections.accounts, w.accounts), ...put(Collections.holdings, w.holdings), ...put(Collections.holdingEvents, w.holdingEvents)],
        patch: {
          accounts: (w.accounts ?? []).reduce((list, a) => this.replace(list, a), this.state.accounts),
          holdings: (w.holdings ?? []).reduce((list, h) => this.replace(list, h), this.state.holdings),
          holdingEvents: (w.holdingEvents ?? []).reduce((list, e) => this.replace(list, e), this.state.holdingEvents),
        },
        opened: account && [{ collection: Collections.accounts, ...account }],
      };
    });
  }

  /** Reconcile a holding to a known QUANTITY: replace its `opening` event(s) with
   *  a single units-bearing opening (so live pricing can value it as units ×
   *  price). Leaves buys/sells/dividends/valuations intact. One atomic commit.
   *  The earliest opening is rewritten under its own id, not deleted and added anew: a merge
   *  never deletes, so a new id made a device that still had the old opening count both, with
   *  no conflict to review (BUG-03). Under the same id the two versions are one conflict.
   *  What the entry keeps of the old ones: see `quantitySet`. Nothing is written when nothing changes.
   *  `seen`: the openings that the figures were typed for. Refused when they are others by now, as
   *  this would take those out unseen. */
  async setOpeningPosition(
    holdingId: string,
    typed: TypedQuantity,
    seen?: readonly HoldingEvent[],
  ): Promise<void> {
    await this.commit(async () => {
      const isOldOpening = (e: HoldingEvent): boolean => e.holdingId === holdingId && e.type === "opening";
      // As stored, not as this tab has them: another tab may have changed one.
      const stored = await this.adapter.collection<HoldingEvent>(Collections.holdingEvents).getAll();
      const old = stored.filter(isOldOpening);
      const figures = (list: readonly HoldingEvent[]): string => list.map((e) => [e.id, e.date, e.units, e.price, e.amount, e.fee].join("|")).sort().join("\n");
      if (seen && figures(seen) !== figures(old)) throw new Error("The starting position was changed while this window was open. Close it and open it again to see what is there now.");
      const set = quantitySet(stored, holdingId, typed, new Date().toISOString());
      if (!set) return { ops: [], patch: {} };
      // A holding's first opening gets an id made from the holding's (BUG-03): two devices that
      // each set the quantity of a holding with none then write ONE record in two versions, a
      // conflict to choose from, instead of two openings that a merge keeps and adds up. Taken
      // by another record already (one edited into another kind): a fresh id, as before.
      const fixed = `opening-${holdingId}`;
      const rec: HoldingEvent = { ...set.entry, id: set.entry.id ?? (stored.some((e) => e.id === fixed) ? newId() : fixed) };
      return {
        ops: [
          ...old
            .filter((e) => e.id !== rec.id)
            .map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: e.id })),
          { collection: Collections.holdingEvents, op: "put", value: rec },
        ],
        patch: {
          holdingEvents: this.replace(this.state.holdingEvents.filter((e) => !isOldOpening(e)), rec),
        },
        // Rows that it stands for from now on, as when a double goes (`dropDouble`).
        ...(old.length > 1 ? { read: { transactions: this.state.transactions, holdingEvents: stored } } : {}),
      };
    });
  }

  /** Apply a reviewed holdings-import plan in ONE atomic commit: create new
   *  holdings, take out the entries the person let the file replace (and what an earlier
   *  import stored for rows this file shows as cancelled), insert the new events
   *  (deterministic ids → re-applying is a no-op), and keep what the person answered: the
   *  entries that stand for a row of the file, and the names files use for a holding.
   *  Checked against storage inside the lock, not this tab's memory, as another tab may have
   *  written meanwhile (BUG-86): a holding, entry or row that is there by now isn't written
   *  again, and a planned merge INTO a holding that was deleted is skipped rather than
   *  writing orphan events. Refuses a plan with an unanswered question. Returns how many
   *  holdings/events were actually written, how many entries were taken out, and how many
   *  stored entries now stand for a row too. */
  async applyImport(
    plan: ImportPlan,
    opts: { label?: string } = {},
  ): Promise<{ holdings: number; events: number; removed: number; linked: number; batch: ImportBatch | null }> {
    if (plan.holdings.some((p) => p.open.length > 0) || plan.ambiguous.some((a) => a.choice === null)) {
      throw new Error("Answer the questions on the review first. Nothing was imported.");
    }
    let written = { holdings: 0, events: 0 };
    let removed = 0;
    let linked = 0;
    let batch: ImportBatch | null = null;
    await this.commit(async () => {
      const now = new Date().toISOString();
      const [storedHoldings, storedEvents, storedAccounts, storedPeople] = await Promise.all([
        this.repo.holdings.getAll(),
        this.repo.holdingEvents.getAll(),
        this.repo.accounts.getAll(),
        this.repo.people.getAll(),
      ]);
      // As they are after this import; what isn't in `ops` stays as stored.
      const holdings = new Map(storedHoldings.map((h) => [h.id, h]));
      const events = new Map(storedEvents.map((e) => [e.id, e]));
      /** Rows of a file that an entry stands for, with that entry. */
      const standsFor = new Map(storedEvents.flatMap((e) => (e.importedAs ?? []).map((id) => [id, e.id] as const)));
      const ops: BatchOp[] = [];
      const createdHoldingIds: string[] = [];
      const addedEventIds: string[] = []; // events this import inserts (for undo)
      const alreadyThere: string[] = []; // rows of the file that are here already (for undo)
      const replacedOpenings: HoldingEvent[] = []; // full events it deletes (to restore on undo)
      const changedHoldings: ImportChange[] = [];
      const changedEvents: ImportChange[] = [];
      for (const p of plan.holdings) {
        const id = p.draft?.id ?? p.existingHoldingId!;
        let holding = holdings.get(id);
        if (!holding && p.draft && p.newEvents.length > 0) {
          // Create it, dropping an account (F6) or owner (M3) deleted while the preview was open.
          const draft: Holding = {
            ...p.draft,
            accountId: storedAccounts.some((a) => a.id === p.draft!.accountId) ? p.draft.accountId : undefined,
            personId: storedPeople.some((x) => x.id === p.draft!.personId) ? p.draft.personId : SHARED,
          };
          holding = writtenByApp(draft, now);
          createdHoldingIds.push(id);
          holdings.set(id, holding);
          ops.push({ collection: Collections.holdings, op: "put", value: holding });
        }
        if (!holding) continue; // merge target vanished during the preview → skip (no orphans)

        alreadyThere.push(...p.duplicateIds);
        for (const eventId of p.removedEventIds) {
          const ev = events.get(eventId);
          if (!ev) continue; // already gone (stale re-apply) → don't emit a no-op delete
          replacedOpenings.push(ev); // capture the FULL event so undo can restore it
          events.delete(eventId);
          ops.push({ collection: Collections.holdingEvents, op: "delete", id: eventId });
        }
        for (const e of p.newEvents) {
          const there = events.has(e.id) ? e.id : standsFor.get(e.id);
          if (there !== undefined) {
            alreadyThere.push(there, ...(there === e.id ? [] : [e.id])); // stored meanwhile
            continue;
          }
          const rec: HoldingEvent = writtenByApp({ ...e, createdAt: now }, now);
          events.set(rec.id, rec);
          addedEventIds.push(rec.id);
          ops.push({ collection: Collections.holdingEvents, op: "put", value: rec });
        }
        for (const { eventId, rowId } of p.links) {
          const ev = events.get(eventId);
          if (!ev || events.has(rowId) || standsFor.has(rowId)) continue;
          const { record, change } = changeRecord(ev, { importedAs: [...(ev.importedAs ?? []), rowId] });
          events.set(eventId, record);
          changedEvents.push(change);
          ops.push({ collection: Collections.holdingEvents, op: "put", value: record });
        }
        const names = p.remember.filter((s) => !holding.importSymbols?.includes(s));
        if (names.length > 0) {
          const { record, change } = changeRecord(holding, { importSymbols: [...(holding.importSymbols ?? []), ...names] });
          holdings.set(id, record);
          changedHoldings.push(change);
          ops.push({ collection: Collections.holdings, op: "put", value: record });
        }
      }
      if (ops.length === 0) return { ops, patch: {} };
      written = { holdings: createdHoldingIds.length, events: addedEventIds.length };
      removed = replacedOpenings.length;
      linked = changedEvents.length;
      // Record an undo batch (device-local, stripped from backup/sync) IN THE SAME atomic
      // write, so the record can never desync from the data it describes. Also when it only took
      // entries out or kept an answer: those can be undone too.
      batch = {
        id: newId(),
        createdAt: this.nextBatchAt(),
        label: opts.label?.trim() || "CSV import",
        kind: "holdings",
        createdHoldingIds,
        addedEventIds,
        replacedOpenings,
        ...(changedEvents.length > 0 ? { changedEvents } : {}),
        ...(changedHoldings.length > 0 ? { changedHoldings } : {}),
        ...(await this.undoFacts([...addedEventIds, ...rowsGiven(changedEvents)], createdHoldingIds.map((id) => holdings.get(id)!), alreadyThere.filter((id) => events.has(standsFor.get(id) ?? id)))),
        counts: { ...written },
      };
      ops.push({ collection: Collections.importBatches, op: "put", value: toStored(batch) });
      // An entry or a holding that the file only names isn't edited by that.
      return { ops, noted: true, read: { transactions: this.state.transactions, holdingEvents: storedEvents }, patch: { holdings: [...holdings.values()], holdingEvents: [...events.values()] } };
    });
    // Best-effort retention: keep the undo log small (local-only, no long-term value).
    // Never the reason to call the import failed: it is written. The next start sweeps again.
    if (batch) await this.pruneImportBatches().catch(() => undefined);
    return { ...written, removed, linked, batch };
  }

  /** Apply a reviewed TRANSACTION-import plan in ONE atomic commit: create the accounts /
   *  categories / people the plan invented for unknown banks, categories and owners, then
   *  insert the transactions (deterministic ids → re-applying the same file is a no-op).
   *  Re-validated against post-serialization state inside the lock: a row whose account
   *  was deleted while the preview was open is skipped rather than orphaned, and a
   *  transaction id that already exists is never overwritten. Stored entries in
   *  `plan.changes` are changed and those in `plan.remove` taken out, except one that is no longer
   *  as the review showed it. Where the file's names went (`plan.filed`) is remembered in the same
   *  write. Returns what was written plus
   *  the undo batch. */
  async applyTransactionImport(
    plan: TxnImportPlan,
    opts: { label?: string } = {},
  ): Promise<{
    transactions: number;
    /** Stored entries changed, and taken out. */
    changed: number;
    removed: number;
    accounts: number;
    categories: number;
    people: number;
    /** Reasons for rows the review accepted but the write could not apply (the world
     *  changed meanwhile) — surfaced so the count is never silently short. */
    dropped: string[];
    batch: ImportBatch | null;
  }> {
    let written = { transactions: 0, changed: 0, removed: 0, accounts: 0, categories: 0, people: 0 };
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
      for (const planned of plan.newPeople) {
        const p = writtenByApp(planned, now);
        const existing = storedPeople.find((x) => x.id === p.id) ?? livePeopleByName.get(p.name.trim().toLowerCase());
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
        const existing = storedAccounts.find((x) => x.id === a.id) ?? liveAccountsByKey.get(accountKey({ ...a, personId: owner }));
        if (existing) {
          accountIdMap.set(a.id, existing.id); // converge on the account that already exists
          continue;
        }
        // Fall back to SHARED only if that owner genuinely won't exist after this commit.
        const rec: Account = writtenByApp({ ...a, personId: ownerExists(owner) ? owner : SHARED }, now);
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
        const rec: Category = writtenByApp(parentOk ? c : { ...c, parentId: undefined }, now);
        newCategories.push(rec);
        ops.push({ collection: Collections.categories, op: "put", value: rec });
      }

      // --- transactions ---
      const livePersonIds = new Set([...storedPeople.map((p) => p.id), ...newPeople.map((p) => p.id)]);
      const validCategoryIds = new Set([...liveCategoryIds, ...newCategories.map((c) => c.id)]);
      /** Every row that is here, by its own id or as one an entry stands for: the entry's id. */
      const existingTxnIds = new Map(storedTxns.flatMap((t) => [t.id, ...(t.importedAs ?? [])].map((id) => [id, t.id] as const)));
      const alreadyThere = [...plan.duplicateIds]; // rows of the file that are here already (for undo)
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
      /** A row's id names the account it is for: the one it really lands in (importTxnIdPrefix). */
      const landed = (id: string): string => {
        for (const [from, to] of accountIdMap) {
          if (id.startsWith(importTxnIdPrefix(from))) return importTxnIdPrefix(to) + id.slice(importTxnIdPrefix(from).length);
        }
        return id;
      };
      /** The entry with its accounts re-pointed to the ones that exist (an existing same-named one). */
      const repointed = <T extends Partial<Transaction>>(t: T): T => ({
        ...t,
        ...(t.accountId !== undefined ? { accountId: accountIdMap.get(t.accountId) ?? t.accountId } : {}),
        ...(t.transferToAccountId !== undefined ? { transferToAccountId: accountIdMap.get(t.transferToAccountId) ?? t.transferToAccountId } : {}),
        ...(t.importedAs !== undefined ? { importedAs: t.importedAs.map(landed) } : {}),
      });
      /** Why an entry can't be written: an account it moves is gone (don't orphan the row), or is in
       *  another currency than the plan assumed, so the amount is no longer meaningful (INR 50,000
       *  must never be written as USD 50,000). Exactly as the plan's own currency guard. */
      const cannot = (t: Transaction): string | undefined => {
        for (const id of [t.accountId, ...(t.transferToAccountId !== undefined ? [t.transferToAccountId] : [])]) {
          const account = accountsForWrite.get(id);
          if (!account) return `${t.date}: its account was deleted while the import was open`;
          if (account.currency !== t.currency && t.transferToAmount === undefined) return `${t.date}: "${account.name}" is ${account.currency}, but the row is ${t.currency}`;
        }
        return undefined;
      };
      for (const row of plan.transactions) {
        const t = repointed(row);
        const why = cannot(t);
        if (why !== undefined) {
          droppedAtWrite.push(why);
          continue;
        }
        const personId = personIdMap.get(t.personId) ?? t.personId;
        const id = landed(row.id);
        const here = existingTxnIds.get(id);
        if (here !== undefined) {
          alreadyThere.push(here, ...(here === id ? [] : [id]));
          continue; // idempotent: a previous import already wrote this row
        }
        existingTxnIds.set(id, id);
        const rec: Transaction = writtenByApp(
          {
            ...t,
            id,
            personId: personId === SHARED || livePersonIds.has(personId) ? personId : SHARED,
            categoryId: t.categoryId && validCategoryIds.has(t.categoryId) ? t.categoryId : undefined,
            updatedAt: "",
          },
          now,
        );
        records.push(rec);
        addedTransactionIds.push(rec.id);
        ops.push({ collection: Collections.transactions, op: "put", value: rec });
      }
      dropped = droppedAtWrite;

      // Stored entries to change or take out: only one whose money, and what is to change, is still
      // as the review showed it. A note or category edited meanwhile stays.
      const storedById = new Map(storedTxns.map((t) => [t.id, t]));
      const asReviewed = (seen: Transaction, fields: Partial<Transaction>): Transaction | undefined => {
        const live = storedById.get(seen.id);
        const keys = [...new Set(["date", "type", "accountId", "amount", "currency", ...Object.keys(fields)])] as (keyof Transaction)[];
        if (live && keys.every((k) => same(live[k], seen[k]))) return live;
        droppedAtWrite.push(`${seen.date}: "${seen.note ?? "No note"}", an entry the import would have changed, was changed or deleted while the import was open`);
        return undefined;
      };
      const changed: Transaction[] = [];
      const payments: Transaction[] = [];
      const changedTransactions: ImportChange[] = [];
      for (const { stored, fields } of plan.changes ?? []) {
        const live = asReviewed(stored, fields);
        if (!live) continue;
        const { record, change } = changeRecord(live, repointed(fields));
        if (Object.keys(change.to).length === 0) continue;
        const why = fields.type === "transfer" ? cannot(record) : undefined;
        if (why !== undefined) {
          droppedAtWrite.push(why);
          continue;
        }
        // That it is a row of the file too is no edit of the entry (BUG-05).
        const onlyMarked = Object.keys(change.to).every((k) => k === "importedAs");
        changed.push(onlyMarked ? record : { ...record, updatedAt: now, author });
        changedTransactions.push(onlyMarked ? change : { ...change, edited: { from: { updatedAt: live.updatedAt, author: live.author }, at: now } });
      }
      const removedTransactions = (plan.remove ?? []).flatMap((t) => asReviewed(t, {}) ?? []);
      // The payments auto-pay records in place of rows left out or taken out: each stands for its rows
      // from now on, so the next file that has them, and an undo, know them (BUG-93).
      const out = new Set(removedTransactions.map((t) => t.id));
      const rowsOf = new Map<string, string[]>();
      const createdAt = this.nextBatchAt();
      const paidBy: NonNullable<ImportBatch["paidBy"]> = {};
      /** The ones that a recurring payment goes for: its rule names them, so they are written with it. */
      const forRules = new Set<string>();
      for (const { entry, payment, rows } of plan.paid ?? []) {
        if (out.has(entry)) paidBy[entry] = { payment, since: createdAt };
        if (out.has(entry) && isRecurringTransaction({ id: entry })) forRules.add(payment);
        if (out.has(entry) || !storedById.has(landed(entry))) rowsOf.set(payment, [...(rowsOf.get(payment) ?? []), ...rows.map(landed)]);
      }
      const unpaid = new Set(rowsOf.keys());
      const addedPayments: string[] = [];
      const endedPayments = new Set<string>();
      const cards = [...storedAccounts, ...newAccounts];
      if (rowsOf.size > 0 || (records.length + changed.length + removedTransactions.length > 0 && cards.some((a) => a.autopay))) {
        // The older statements' payments are written with the import, as the review counted them. An undo then
        // knows that they came with it. The app adds the other ones by itself.
        const isOlder = olderPayments(storedTxns);
        const comesBefore = olderPayments(storedTxns, rowsOf.keys());
        for (const t of storedTxns) if (isAutopayTransaction(t)) endedPayments.add(t.id);
        const changedNow = new Map(changed.map((t) => [t.id, t]));
        const after = [...storedTxns.filter((t) => !out.has(t.id)).map((t) => changedNow.get(t.id) ?? t), ...records];
        const hints: AutopayHints = {
          ...hintsOf({ transactions: storedTxns }, plan),
          known: new Set([...rowsOf.keys(), ...(plan.beside ?? [])].filter(isOlder)),
        };
        for (const t of desiredAutopayTransfers(cards, after, todayIso(), this.state.fx, undefined, hints)) {
          unpaid.delete(t.id);
          endedPayments.delete(t.id);
          const rows = rowsOf.get(t.id);
          const older = comesBefore(t.id);
          if (older) addedPayments.push(t.id);
          if (!rows?.length) {
            if (older || (forRules.has(t.id) && !storedById.has(t.id))) payments.push({ ...t, updatedAt: now, author });
            continue;
          }
          const { record, change } = changeRecord(t, { importedAs: [...new Set([...(t.importedAs ?? []), ...rows])] });
          payments.push(record.updatedAt ? record : { ...record, updatedAt: now, author });
          const at = changedTransactions.findIndex((c) => c.id === t.id);
          if (at < 0) changedTransactions.push(change);
          else changedTransactions[at] = { id: t.id, ...joinChange(changedTransactions[at]!, change) };
        }
      }
      // An entry must not go for a payment that nobody records.
      if (unpaid.size > 0) throw new Error("a card's auto-pay was changed while this import was open, and it would no longer record one of these payments. Close the import and start it again.");

      // No transaction survived (everything was already imported, or dropped above)? Then
      // the accounts/categories/people existed only to host those rows: writing them would
      // leave empty records behind while the UI truthfully reports "nothing new". An account that a
      // changed entry now pays into, and its owner, stay: the entry would point at nothing.
      if (records.length === 0) {
        const paidInto = newAccounts.filter((a) => changed.some((t) => t.accountId === a.id || t.transferToAccountId === a.id));
        const owners = newPeople.filter((p) => paidInto.some((a) => a.personId === p.id));
        newAccounts.splice(0, newAccounts.length, ...paidInto);
        newPeople.splice(0, newPeople.length, ...owners);
        ops.length = newCategories.length = 0;
        for (const value of owners) ops.push({ collection: Collections.people, op: "put", value });
        for (const value of paidInto) ops.push({ collection: Collections.accounts, op: "put", value });
        // Nothing to change either: a real no-op, no writes, no batch, no version bump.
        if (changed.length + removedTransactions.length + payments.length === 0) return { ops: [], patch: {} };
      }
      for (const t of [...changed, ...payments]) ops.push({ collection: Collections.transactions, op: "put", value: t });
      for (const t of removedTransactions) ops.push({ collection: Collections.transactions, op: "delete", id: t.id });
      // A recurring payment that goes is the card's payment that it went for. And a new row that isn't one of them
      // was said to be another payment: the rule notes it, or the app would ask the same under Transactions.
      const added = new Set(addedTransactionIds);
      const apart = [...(plan.apart ?? [])].filter(([id]) => storedById.has(id) && isRecurringTransaction({ id }));
      const recurring = out.size + apart.length > 0 ? await this.storedRules() : [];
      // While Transactions still asks whether another entry is that payment, the rule doesn't note it: the answer was
      // about the row alone, and a rule can only say it of all entries. Nor while it asks about an entry that was typed
      // after an answer, as anything the rule notes is a newer one (`Watched.saidAt`).
      const open = [...new Set(apart.map(([id]) => parseRecurringId(id)!.ruleId))].flatMap((only) =>
        planRecurring(recurring, storedAccounts, storedTxns, todayIso(), { ...this.state, only }).strays.filter((s) => s.why === "alike"),
      );
      const waits = (r: RecurringRule, id: ID): boolean => open.some((s) => s.entry.id === id || (s.rule.id === r.id && r.settled?.[s.due] === s.entry.id));
      const rules = withoutPayments(recurring, storedTxns, out, todayIso(), now, new Map(Object.entries(paidBy).map(([id, p]) => [id, p.payment])));
      for (const [id] of apart) {
        const { ruleId, due } = parseRecurringId(id)!;
        const at = rules.findIndex((r) => r.id === ruleId);
        const is = at < 0 ? recurring.find((r) => r.id === ruleId) : rules[at];
        // Another entry that it names stays the payment, unless it is one of the rows that were just answered.
        const by = is?.settled?.[due];
        if (!is || (by !== undefined && !added.has(by))) continue;
        const noted = waits(is, id) ? withPaymentsBack([is], [id], now)[0] : settledAs(is, due, id, now);
        if (noted) rules.splice(at < 0 ? rules.length : at, 1, noted);
      }
      for (const value of rules) ops.push({ collection: Collections.recurring, op: "put", value });
      written = {
        transactions: records.length,
        changed: changed.length,
        removed: removedTransactions.length,
        accounts: newAccounts.length,
        categories: newCategories.length,
        people: newPeople.length,
      };
      // Where each name of the file went, for the next import: the records that are there now.
      const there = new Set([storedAccounts, newAccounts, storedPeople, newPeople, storedCategories, newCategories].flatMap((l) => l.map((x) => x.id)));
      const aliases = Object.fromEntries(
        Object.entries(plan.filed ?? {}).flatMap(([key, to]) => {
          const id = accountIdMap.get(to.id!) ?? personIdMap.get(to.id!) ?? to.id!;
          return there.has(id) ? [[key, { ...to, id }]] : [];
        }),
      );
      const earlier = await this.importBatches();
      const unpaidBefore = earlier.flatMap((b) =>
        (b.removedTransactions ?? []).flatMap((t) => {
          const id = b.paidBy?.[t.id]?.payment;
          return id && !storedById.has(id) ? [id] : [];
        }),
      );
      // Record the undo batch in the SAME atomic write, so it can never desync from the
      // data it describes. Device-local: stripped from backup/sync.
      batch = {
        id: newId(),
        createdAt,
        label: opts.label?.trim() || "CSV import",
        kind: "transactions",
        createdHoldingIds: [],
        addedEventIds: [],
        replacedOpenings: [],
        addedTransactionIds,
        ...(changedTransactions.length > 0 ? { changedTransactions } : {}),
        ...(removedTransactions.length > 0 ? { removedTransactions } : {}),
        ...(Object.keys(paidBy).length > 0 ? { paidBy } : {}),
        ...(unpaidBefore.length > 0 ? { unpaidBefore } : {}),
        ...(addedPayments.length > 0 ? { addedPayments } : {}),
        ...(endedPayments.size > 0 ? { endedPayments: [...endedPayments] } : {}),
        createdAccountIds: newAccounts.map((a) => a.id),
        createdCategoryIds: newCategories.map((c) => c.id),
        createdPersonIds: newPeople.map((p) => p.id),
        ...(await this.undoFacts([...addedTransactionIds, ...rowsGiven(changedTransactions)], [...newAccounts, ...newCategories, ...newPeople], alreadyThere, aliases)),
        counts: {
          holdings: 0,
          events: 0,
          transactions: written.transactions,
          ...(written.changed > 0 ? { changed: written.changed } : {}),
          ...(written.removed > 0 ? { removed: written.removed } : {}),
          accounts: written.accounts,
          categories: written.categories,
          people: written.people,
        },
      };
      ops.push({ collection: Collections.importBatches, op: "put", value: toStored(batch) });

      const changedById = new Map([...changed, ...payments].map((t) => [t.id, t]));
      return {
        ops,
        noted: true,
        byImport: "listed",
        read: { transactions: storedTxns, holdingEvents: this.state.holdingEvents },
        settings: (stored) => ({ importAliases: { ...stored.importAliases, ...aliases } }),
        patch: {
          accounts: [...this.state.accounts, ...newAccounts],
          people: [...this.state.people, ...newPeople],
          categories: [...this.state.categories, ...newCategories],
          transactions: [
            ...this.state.transactions.filter((t) => !out.has(t.id)).map((t) => changedById.get(t.id) ?? t),
            ...records,
            ...payments.filter((t) => !storedById.has(t.id)),
          ],
          ...(rules.length > 0 ? { recurring: recurring.map((r) => rules.find((x) => x.id === r.id) ?? r) } : {}),
          ...(apart.length > 0 ? { apart: joinApart(this.state.apart ?? new Map(), new Map(apart)) } : {}),
        },
      };
    });
    // Never the reason to call the import failed: it is written. The next start sweeps again.
    if (batch) await this.pruneImportBatches().catch(() => undefined);
    return { ...written, dropped, batch };
  }

  /** What an import's undo record holds besides what it wrote (see `ImportBatch`). Read inside the
   *  write lock, so the version is the one the import is written at. */
  private async undoFacts(
    /** Of the entries it adds, and of the rows that others stand for from now on. */
    addedIds: readonly string[],
    created: Entity[],
    alreadyThere: string[],
    aliases: AppSettings["importAliases"] = {},
  ): Promise<Pick<ImportBatch, "createdRecords" | "alreadyThere" | "previousAliases" | "version">> {
    const stored = (await this.settingsRow()) ?? this.state.settings;
    // An import undone and made again has the same ids, so a snapshot can hold them from the first
    // time: then they are on the deletion list, unless they were cut from it, also since a change of folder.
    const ids = new Set([...addedIds, ...created.map((r) => r.id)]);
    const listed = stored.deletions ?? [];
    const known = stored.deletionsForgottenBefore !== undefined || beforeForgotten(listed) !== undefined || listed.some((d) => ids.has(d.collection === DELETED_BEFORE ? d.id.replace(/^[^:]*:/, "") : d.id));
    const names = Object.keys(aliases);
    return {
      ...(created.length > 0 ? { createdRecords: created } : {}),
      ...(alreadyThere.length > 0 ? { alreadyThere } : {}),
      ...(names.length > 0
        ? { previousAliases: { from: Object.fromEntries(names.map((k) => [k, stored.importAliases?.[k] ?? null])), to: aliases } }
        : {}),
      ...(known ? {} : { version: this.versionFloorFrom(stored) + 1 }),
    };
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

  /** Every undo record on this device. */
  private async importBatches(): Promise<ImportBatch[]> {
    return (await this.adapter.collection<StoredImport | ImportBatch>(Collections.importBatches).getAll()).map(fromStored);
  }

  /** Recent, still-valid CSV imports, newest first (device-local; never synced/backed
   *  up). Expired ones (past the TTL) are filtered from the result and swept by
   *  pruneImportBatches on init / next import: undo is a short-term convenience. Of what each added,
   *  only what is still here: an undo takes out no more than that. */
  async listImportBatches(): Promise<ImportBatch[]> {
    const cutoff = new Date(Date.now() - UNDO_DAYS * DAY_MS).toISOString();
    const all = await this.importBatches();
    const here = new Set([...this.state.transactions, ...this.state.holdingEvents].map((r) => r.id));
    const left = (ids: string[]): string[] => ids.filter((id) => here.has(id));
    return all
      .filter((b) => b.createdAt >= cutoff)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .slice(0, UNDO_IMPORTS)
      .map((b) => ({
        ...b,
        addedEventIds: left(b.addedEventIds),
        ...(b.addedTransactionIds ? { addedTransactionIds: left(b.addedTransactionIds) } : {}),
        // A row of its own file that is out goes with it.
        ...(b.removedTransactions ? { removedTransactions: b.removedTransactions.filter((t) => !b.addedTransactionIds?.includes(t.id)) } : {}),
      }));
  }

  /** Delete import-undo records that are expired (older than the TTL) OR beyond the keep
   *  cap, so the local log is both time- and count-bounded and never grows forever. Runs
   *  on init and after each import; writes DIRECTLY (not via commit) so sweeping this
   *  local-only, stripped collection never bumps the sync version. */
  private async pruneImportBatches(): Promise<void> {
    const cutoff = new Date(Date.now() - UNDO_DAYS * DAY_MS).toISOString();
    const all = (await this.importBatches()).sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
    ); // newest first
    // Seed the monotonic stamp from persistence (this runs on init) so a batch created
    // right after a reload still sorts after the ones already stored.
    if (all[0] && all[0].createdAt > this.lastBatchAt) this.lastBatchAt = all[0].createdAt;
    const stale = all.filter((b, i) => b.createdAt < cutoff || i >= UNDO_IMPORTS);
    if (stale.length > 0) {
      await this.adapter.batch(stale.map((b) => ({ collection: Collections.importBatches, op: "delete", id: b.id })));
    }
  }

  /** Undo one import in ONE atomic commit (see `planUndo` for what goes and what stays). Worked out
   *  from what is stored, read inside the lock: another tab may have edited or undone something this
   *  one doesn't show yet. Returns what was done, or null when nothing was left to undo. */
  async undoImportBatch(batchId: string): Promise<UndoResult | null> {
    let result: UndoResult | null = null;
    await this.commit(async () => {
      const [batches, people, accounts, categories, transactions, holdings, holdingEvents, recurring, row] = await Promise.all([
        this.importBatches(),
        this.repo.people.getAll(),
        this.repo.accounts.getAll(),
        this.repo.categories.getAll(),
        this.repo.transactions.getAll(),
        this.repo.holdings.getAll(),
        this.repo.holdingEvents.getAll(),
        this.storedRules(),
        this.settingsRow(),
      ]);
      const now = new Date().toISOString();
      const settings = row ?? this.state.settings;
      const batch = batches.find((b) => b.id === batchId);
      const unshared = batch?.version !== undefined && batch.version > Math.max(settings.sharedVersion ?? 0, settings.lastSyncedVersion);
      const plan =
        batch &&
        planUndo(batch, batches, { people, accounts, categories, transactions, holdings, holdingEvents, recurring }, settings.importAliases, {
          now,
          today: todayIso(),
          fx: this.state.fx,
          unshared,
        });
      if (!plan) return { ops: [], patch: {} };
      result = plan.result;
      // Its payments that the import had taken out are there again. One can be there already, as auto-pay no
      // longer recorded it.
      const was = new Set(recurring.length > 0 ? transactions.map((t) => t.id) : []);
      for (const t of batch.removedTransactions ?? []) was.delete(t.id);
      const rules = withPaymentsBack(recurring, recurring.length > 0 ? plan.after.transactions.flatMap((t) => (was.has(t.id) ? [] : [t.id])) : [], now);
      return {
        ops: [...plan.ops, ...rules.map((value): BatchOp => ({ collection: Collections.recurring, op: "put", value }))],
        patch: { ...plan.after, ...(this.state.apart ? { apart: stillApart(this.state.apart, plan.after.transactions) } : {}), ...(rules.length > 0 ? { recurring: recurring.map((r) => rules.find((x) => x.id === r.id) ?? r) } : {}) },
        noted: true,
        settings: () => ("aliases" in plan ? { importAliases: plan.aliases } : {}),
        byImport: unshared ? "unshared" : "listed",
        read: { transactions, holdingEvents },
      };
    });
    // Nothing to undo: the record goes by a direct write, so the synced data keeps its version.
    if (result === null) await this.adapter.batch([{ collection: Collections.importBatches, op: "delete", id: batchId }]);
    return result;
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
   *  each other. null clears the override (back to the live rate). */
  async setFxOverride(code: CurrencyCode, rate: number | null): Promise<void> {
    return this.exclusive(async () => {
      const stored = await this.settingsRow();
      const fxOverrides = { ...(stored?.fxOverrides ?? this.state.settings.fxOverrides) };
      // Only null takes the owner's rate away: a figure that isn't one must not (BUG-27).
      if (rate === null) delete fxOverrides[code];
      else if (Number.isFinite(rate) && rate > 0) fxOverrides[code] = rate;
      else throw new Error("An exchange rate must be a number above 0. Your rate stays as it was.");
      const next = await this.nextSettings({ fxOverrides }, { stored });
      await this.adapter.collection<AppSettings>(Collections.settings).put(next);
      this.emit({ settings: next, fx: this.computeFx(this.state.fxRates, next) });
    });
  }

  /** Count with these rates from now on, and store them as today's. A listed currency that has none in
   *  them, or one that can't be right, keeps its last known one (`takeAnswer`). `unasked`: they came by
   *  themselves, without a tap on Refresh rates. Then a date that is behind may not change what is
   *  stored (BUG-136): a row of today stays as it is, and a missing one isn't added before a row of a
   *  later day. The date is behind when the rates were made after what this device takes for now.
   *  Without that time it is a guess, from a row of today and one of a later day: they are also there
   *  when the date is right and was ahead once. */
  async cacheFxRates(table: FetchedRates, opts: { unasked?: boolean } = {}): Promise<void> {
    return this.exclusive(async () => {
      const date = todayIso();
      // Deterministic per-day id → refreshing twice the same day overwrites the
      // row instead of leaving two snapshots with the same date.
      const { stored, rows, kept } = await this.ratesUntil(date);
      const { row: snap, kept: keptRates, refused } = takeAnswer(table, date, rows[rows.length - 1], kept, this.listed());
      const fxRates = [...rows.filter((r) => r.date < date), snap];
      const later = stored.some((r) => r.date > date);
      const there = stored.some((r) => r.date === date);
      const behind = table.madeAt === undefined ? later && there : table.madeAt * 1000 > Date.now();
      const leave = opts.unasked && behind && (later || there);
      this.ratesLeftOutOn = later || leave ? date : undefined;
      const settings = await this.nextSettings({ fxUpdatedAt: new Date().toISOString() });
      // Write the rate snapshot AND the settings touch in one atomic batch.
      await this.adapter.batch([
        ...(leave ? [] : [{ collection: Collections.fxRates, op: "put" as const, value: snap }]),
        { collection: Collections.settings, op: "put", value: settings },
      ]);
      this.answerAt = settings.fxUpdatedAt;
      this.emit({ fxRates, keptRates, refusedRates: refused, settings, fx: this.computeFx(fxRates, settings, keptRates) });
    });
  }

  /** The person says that a rate which wasn't believed is right: count with it from now on, and store it
   *  with the newest rates there are. The other currencies stay as they are. Not when a later answer, here
   *  or in another tab, had a good one: the tap was meant for what the screen said before. */
  async acceptRate(code: CurrencyCode, rate: number): Promise<void> {
    return this.exclusive(async () => {
      const settings = (await this.settingsRow()) ?? this.state.settings;
      const { rows } = await this.ratesUntil(todayIso());
      const now = this.standing([...rows], rows, settings);
      if (!isRate(rate) || now.refusedRates?.[code] !== rate) {
        this.emit(now);
        throw new Error("Nothing was changed, as there are newer exchange rates than the screen showed. Look at them again.");
      }
      const newest = rows[rows.length - 1];
      const row: FxRateSnapshot = { ...newest, rates: { ...newest.rates, [code]: rate } };
      await this.repo.fxRates.put(row);
      const fxRates = [...rows.slice(0, -1), row];
      const keptRates = { ...now.keptRates };
      delete keptRates[code];
      this.emit({ ...now, fxRates, keptRates, fx: this.computeFx(fxRates, settings, keptRates) });
    });
  }

  /** The rows that count on `date`, in date order, and the kept rates: from memory, and from its newest row
   *  on from storage, as another tab may have changed it. All from storage when the date was put right with
   *  the app open, as memory was for another day. `stored`: the rows read, also those of later days. */
  private async ratesUntil(date: string): Promise<{ stored: FxRateSnapshot[]; rows: readonly FxRateSnapshot[]; kept: KeptRates }> {
    const all = this.ratesLeftOutOn !== undefined && this.ratesLeftOutOn !== date;
    const held = all ? [] : this.state.fxRates;
    const from = held.reduce((newest, r) => (r.date <= date ? r.date : newest), "") || date;
    const stored = await this.repo.fxRates.getAll(all ? undefined : { lower: `fx-${from}` });
    const read = new Set(stored.map((r) => r.date));
    const rows = sortedByDate(snapshotsUpTo([...held.filter((r) => !read.has(r.date)), ...stored], date));
    return { stored, rows, kept: { ...this.state.keptRates, ...lastKnown(rows, this.listed()) } };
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
    // With a rule that can't be read no device could read the document. Without any it is the one that copies
    // from before them write and read.
    const rules = out[Collections.recurring]?.filter(isWholeRule);
    if (rules) out[Collections.recurring] = rules;
    if (!out[Collections.recurring]?.length) delete out[Collections.recurring];
    return out;
  }

  /** The stored rules that can't be read (`isWholeRule`), as writes that put them back once `data` has replaced what
   *  is stored: a later version of the app, in another tab, may have saved them (BUG-192). Not one that was deleted
   *  after its last change, nor one that `data` has as well, unless the one here was changed later. In a restore
   *  (`picked`) the one in `data` always wins. A deletion from a clock that is ahead isn't believed before that
   *  time has come. */
  private async unreadRules(data: Record<string, Entity[]>, deletions: readonly Deletion[], picked: boolean): Promise<BatchOp[]> {
    const rules = ((await this.repo.recurring.getAll()) as Entity[]).filter((r) => !isWholeRule(r));
    if (rules.length === 0) return [];
    const deleted = new Map(deletions.filter((d) => d.collection === Collections.recurring).map((d) => [d.id, Date.parse(d.at)]));
    const there = new Map((data[Collections.recurring] ?? []).map((r) => [r.id, r]));
    const soon = Date.now() + DAY_MS;
    return rules
      .filter((r) => {
        const [changed, gone, other] = [updatedAt(r) ?? -Infinity, deleted.get(r.id), there.get(r.id)];
        if (other) return !picked && changed > (updatedAt(other) ?? -Infinity);
        return gone === undefined || gone > soon || changed > gone;
      })
      .map((value) => ({ collection: Collections.recurring, op: "put", value }));
  }

  async exportDocument(): Promise<SnapshotDoc> {
    return (await this.exportForBackup()).doc;
  }

  /** The document, and the password file (or its older form) that this device has on record: read in
   *  the same lock, so both are of the same moment, and stored, as another tab may have changed the
   *  password since this one looked (BUG-30). From memory once the stored data is gone (`lost`). */
  async exportForBackup(): Promise<{ doc: SnapshotDoc } & Pick<AppSettings, "vaultKeyring" | "vaultKdf">> {
    const withPassword = (doc: SnapshotDoc, { vaultKeyring, vaultKdf }: AppSettings) => ({ doc, vaultKeyring, vaultKdf });
    // Read the data AND stamp the version inside the serialization mutex, so a
    // concurrent commit can't bump the version between exportAll() (which spans
    // multiple IndexedDB transactions) and reading state.version — which would
    // produce a snapshot LABELLED vN+1 but MISSING that edit, then get marked
    // synced and silently drop the edit. (No caller runs inside `exclusive`, so
    // no re-entrancy.)
    return this.exclusive(async () => {
      if (this.state.lost) return withPassword(this.documentInMemory(), this.state.settings);
      const data = this.stripLocal(await this.adapter.exportAll());
      // Version from STORAGE, not just memory: a second tab may have written since, and a
      // snapshot labelled below the database's version could collide on the next push.
      const row = await this.settingsRow();
      const version = this.versionFloorFrom(row);
      await this.noteShared(row, version);
      // Not the list of deletions, only what the next import of a file has to know (BUG-70).
      const doc = { schemaVersion: docSchemaVersion(data), version, data, ...withDeletions(this.rowsLeft(row, data)) };
      return withPassword(doc, row ?? this.state.settings);
    });
  }

  /** The same document from what this tab holds, which is every record that was stored when it last
   *  read or wrote: the type asks for each collection a snapshot carries. */
  private documentInMemory(): SnapshotDoc {
    const { people, accounts, categories, transactions, holdings, holdingEvents, recurring, version } = this.state;
    const all: Record<Exclude<keyof typeof Collections, "settings" | "fxRates" | "importBatches">, Entity[]> = {
      people,
      accounts,
      categories,
      transactions,
      holdings,
      holdingEvents,
      recurring,
    };
    const data = this.stripLocal(all);
    return { schemaVersion: docSchemaVersion(data), version, data, ...withDeletions(this.rowsLeft(undefined, data)) };
  }

  /** What goes where this device's list of deletions doesn't: which rows of files were deleted by hand. */
  private rowsLeft(row: AppSettings | undefined, data: Record<string, readonly Keyed[]>): Deletion[] {
    return combineDeletions([rowsByHand((row ?? this.state.settings).deletions)], presentIn(data));
  }

  /** Remember that data of this version is about to leave the device (`AppSettings.sharedVersion`),
   *  before it does. A backup is made without the note when it can't be written: on a full disk it is
   *  the only way out. An upload isn't, while an import's undo goes by it (`undoImportBatch`): the
   *  import would count as never shared, and its undo would tell no other device. */
  private async noteShared(row: AppSettings | undefined, version: number, upload = false): Promise<void> {
    if (!row || (row.sharedVersion ?? 0) >= version) return;
    try {
      await this.adapter.collection<AppSettings>(Collections.settings).put(await this.nextSettings({ sharedVersion: version }, { stored: row }));
    } catch (e) {
      const known = Math.max(row.sharedVersion ?? 0, row.lastSyncedVersion);
      if (upload && (await this.importBatches()).some((b) => (b.version ?? 0) > known)) throw e;
    }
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
      const version = this.versionFloorFrom(row);
      await this.noteShared(row, version, true);
      return {
        schemaVersion: docSchemaVersion(data),
        version,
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
       *  that folder to delete all of it. Also takes from the backup which rows of files had been
       *  deleted by hand (BUG-70), and nothing else of a list in it. */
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
      // fingerprint — see versionFloorFrom).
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
      const asGiven = this.stripLocal(doc.data);
      const incoming = this.revivedOver(asGiven, ownList, now, opts.recordRemoved === true);
      if (!opts.dirty) {
        // Loading keeps this device's time of an entry that is the same, when it is the earlier one, as a
        // merge does. It then has something to send, so that the other device gets that time too. The same for
        // a row that a file brought here later: an undo over there that comes before it isn't of this one.
        const own = new Map([...(await this.repo.transactions.getAll()), ...(await this.repo.holdingEvents.getAll())].map((r) => [r.id, r as Entity]));
        const valuesHere = valuesOf([...own.values()].filter((e) => "holdingId" in e) as unknown as HoldingEvent[]);
        const valuesThere = valuesOf((incoming[Collections.holdingEvents] ?? []) as unknown as HoldingEvent[]);
        const later = (mine: Entity, r: Entity): Entity => (IMPORTED_ROW.test(r.id) && (updatedAt(mine) ?? 0) > (updatedAt(r) ?? 0) && diffCollections([mine], [r]).modified.length === 0 ? mine : r);
        for (const c of [Collections.transactions, Collections.holdingEvents]) {
          const loaded = incoming[c] ?? [];
          const kept = loaded.map((r) => {
            const mine = own.get(r.id);
            if (!mine) return r;
            const last = later(mine, r);
            if (c !== Collections.holdingEvents) return last;
            const { holdingId } = r as HoldingEvent;
            const [m, t] = withFirstTime(mine as HoldingEvent, r as HoldingEvent, valuesHere.get(holdingId), valuesThere.get(holdingId));
            return last === r ? t : m;
          });
          if (kept.every((r, i) => r === loaded[i])) continue;
          incoming[c] = kept;
          version = Math.max(version, lastSyncedVersion + 1);
        }
      }
      const present = presentIn(incoming);
      const removed: Deletion[] = [];
      if (opts.recordRemoved) {
        const at = now;
        const before = this.stripLocal(await this.adapter.exportAll());
        Object.assign(incoming, restoredRecords(asGiven, incoming, before, now));
        const payments = this.paymentsAfterRestore(before, incoming, now);
        if (payments.changed.length > 0) incoming[Collections.transactions] = [...(incoming[Collections.transactions] ?? []), ...payments.changed];
        const marksIn = (d: Record<string, Entity[]>): Marks => ({ transactions: (d[Collections.transactions] ?? []) as Transaction[], holdingEvents: (d[Collections.holdingEvents] ?? []) as HoldingEvent[] });
        const after = marksIn(incoming);
        const rowsGone = goneWith(after);
        const paymentOf = ruleByEntry((before[Collections.recurring] ?? []) as RecurringRule[]);
        for (const [collection, rows] of Object.entries(before)) {
          for (const r of rows) {
            if (present(collection, r.id) || !remembered(collection, r.id) || payments.again.has(r.id)) continue;
            const stoodFor = rowsGone(r);
            // Nobody deleted a payment that the rules here don't have due: it is, once a rule has it due again. Nor
            // an entry of the person's own that is one.
            const byRule = collection === Collections.transactions && (isRecurringTransaction(r) || paymentOf(r) !== undefined);
            removed.push({ collection, id: r.id, at, ...(byRule ? { undone: true } : {}), ...(stoodFor.length > 0 ? { rows: stoodFor } : {}) });
          }
        }
        // One row alone wasn't deleted by hand either: the next import of its file may bring it in again.
        if (deletedAt(removed).get(at)?.size === 1) for (const d of removed) if (IMPORTED_ROW.test(d.id) || d.rows) d.undone = true;
        // The rows that were deleted by hand when the backup was made are again, whatever became of them since.
        // One by one: a file can hold more of them than a call takes.
        for (const d of rowsByHand(doc.deletions, at)) removed.push(d);
        removed.push(...marksMoved(marksIn(before), after, ownList, at, true, true));
      }
      // Another device's list is taken only for what this device would remember itself.
      const { list: deletions, cutAt } = combineDeletionsCut(
        [removed, ownList, opts.learnDeletions],
        (collection, id, undone) => present(collection, id) || !remembered(collection, id, undone),
      );
      if (!opts.dirty && priorVersion > priorLastSynced) {
        // The same file imported on both sides is no difference to merge, so it is loaded. The import here is
        // then still to be sent: an undo over there that hasn't heard of it would take its marks too. One that was
        // sent is not again, or beside version 1.1.0, whose snapshots leave marks out, every load would send one.
        const given = (list: unknown): string[] => combineDeletions([list]).flatMap((d) => (d.collection === ROW_MARK && !d.undone && stand.has(d.id) ? [`${d.id}@${d.at}`] : []));
        const stand = rowsIn([...(incoming[Collections.transactions] ?? []), ...(incoming[Collections.holdingEvents] ?? [])]);
        const there = new Set(given(opts.learnDeletions));
        if (given(deletions).some((x) => !there.has(x))) version = Math.max(version, lastSyncedVersion + 1);
      }
      const forgotten = laterForgotten(
        (storedRow ?? this.state.settings).deletionsForgottenBefore,
        cutAt,
        opts.learnForgotten,
      );
      const settings = await this.nextSettings(
        {
          lastSyncedVersion,
          localVersion: version,
          sharedVersion: version, // the other side holds these records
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
      const unread = await this.unreadRules(incoming, deletions, opts.recordRemoved === true);
      // ONE transaction: replace synced collections (clearing any the snapshot
      // omits) while PRESERVING device-local ones, AND write the version
      // bookkeeping (settings) — so a crash can't leave new data with stale
      // version info. `init()` then reloads the consistent state and derives the
      // same version/dirty (version = max(localVersion, lastSyncedVersion)).
      try {
        await this.adapter.importAll(incoming, "replace", {
          preserve: [Collections.settings, Collections.fxRates, Collections.importBatches],
          alsoPut: [{ collection: Collections.settings, op: "put", value: settings }, ...unread],
        });
      } catch (cause) {
        // The browser's own words ("Failed to execute 'put' on 'IDBObjectStore'...") help nobody.
        throw Object.assign(
          new Error("This device couldn't save the data, so nothing on it was changed: free up some space on the device or reopen the app, then try again."),
          { cause },
        );
      }
      // A merge and a pull bring the sync status up to date by themselves, a restore doesn't.
      const behind = opts.recordRemoved && (storedRow?.dataSeq ?? 0) !== this.heldDataSeq;
      try {
        await this.init();
        if (behind) this.caughtUp++;
      } catch (e) {
        // The write above is done. Said so, or a failed reload reads as nothing written, and the
        // person repeats a merge or a load that already happened.
        throw writtenButNotReloaded(e);
      }
    });
  }

  /** The payments of rules in `before` that the restored `data` doesn't have, and that its rules have due: the app
   *  adds them by itself, so nobody is told that they were deleted. One that nobody had changed is only in `again`,
   *  as the next pass adds it. One that somebody had is in `changed` too, as the rule has it: written by the
   *  restore, so that another device with their copy asks, and starts on this one (BUG-155). */
  private paymentsAfterRestore(before: Record<string, Entity[]>, data: Record<string, Entity[]>, now: string): { again: ReadonlySet<ID>; changed: Entity[] } {
    const list = <T>(name: string): T[] => (data[name] ?? []) as unknown as T[];
    const rules = new Map(list<RecurringRule>(Collections.recurring).map((r) => [r.id, r]));
    const again = new Set<ID>();
    const changed: Entity[] = [];
    if (rules.size === 0) return { again, changed };
    const here = new Set(list<Transaction>(Collections.transactions).map((t) => t.id));
    const today = todayIso();
    let toAdd: Map<ID, Transaction> | undefined;
    for (const t of (before[Collections.transactions] ?? []) as Transaction[]) {
      const of = parseRecurringId(t.id);
      const rule = of && rules.get(of.ruleId);
      // One of a day to come is added on that day.
      if (!of || !rule || here.has(t.id) || !dueByAll(of.due, [rule], of.due > today ? of.due : today)) continue;
      if (isUntouched(t)) {
        again.add(t.id);
        continue;
      }
      // Not when the app would ask first whether another entry is this payment.
      toAdd ??= new Map(planRecurring([...rules.values()], list<Account>(Collections.accounts), list<Transaction>(Collections.transactions), today, { people: list<Person>(Collections.people), categories: list<Category>(Collections.categories), fx: this.state.fx }).toAdd.map((p) => [p.id, p]));
      const payment = toAdd.get(t.id);
      if (!payment) continue;
      again.add(t.id);
      changed.push(restoredOver(payment, t, now) as Entity);
    }
    return { again, changed };
  }

  /** `data` with each record that this device had deleted given a time after the deletion
   *  (see `revived`). Writing one brings it back: a restore, a snapshot loaded with it, or a merge
   *  that keeps it. That is a decision made now, newer than the deletion, so a device that still
   *  remembers the deletion takes the record back without offering to delete it again, and the
   *  next merge doesn't pre-select deleting what was just restored (BUG-04). Only a restore (`restored`)
   *  decides on what the record says too: else it isn't an edit, as in a merge (BUG-148). */
  private revivedOver(
    data: Record<string, Entity[]>,
    list: readonly Deletion[],
    now: string,
    restored: boolean,
  ): Record<string, Entity[]> {
    if (list.length === 0) return data;
    const listed = new Map(list.map((d) => [deletionKey(d.collection, d.id), d]));
    const out: Record<string, Entity[]> = {};
    for (const [collection, rows] of Object.entries(data)) {
      out[collection] = rows.map((r) => {
        const deleted = listed.get(deletionKey(collection, r.id));
        if (!deleted) return r;
        const back = revived(r, deleted.at, now) as Entity;
        // A payment that had gone with its rule, and nobody had deleted it, goes on with the rule.
        const byApp = isUntouched(r as Transaction) ? deleted.undone : !restored && !keptAsEdit(collection, r);
        return back !== r && byApp ? keptAt(r, new Date(updatedAt(back)!).toISOString()) : back;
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
      const all = await this.adapter.exportAll();
      const row = await this.settingsRow();
      const s = row ?? this.state.settings;
      return {
        point: {
          // All the rules, also those that can't be read, and the key also without one: see `undoMerge`.
          data: { ...this.stripLocal(all), [Collections.recurring]: all[Collections.recurring] ?? [] },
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
   *  A tab that is still open with version 1.3.0 or older doesn't know recurring rules: its merge leaves them alone,
   *  and its `point` has no key for them. They stay as they are then. A rule saved since that merge has moved
   *  the data counter, so there is none that the merge didn't find here (BUG-185).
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
      const rules = point.data[Collections.recurring]; // this device's own, so also those that can't be read
      await this.adapter.importAll({ ...this.stripLocal(point.data), ...(rules ? { [Collections.recurring]: rules } : {}) }, "replace", {
        preserve: [Collections.settings, Collections.fxRates, Collections.importBatches, ...(rules ? [] : [Collections.recurring])],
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
    const row = (await this.adapter.collection<AppSettings>(Collections.settings).getAll())[0];
    return row && withReadableVersions(row);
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
   *  Monotonic-per-database means any write from any tab always moves the fingerprint.
   *
   *  `row` is the settings row as stored, which each lock body reads once and passes on. */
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
    /** The password file on record. */
    passwordFile: AppSettings["vaultKeyring"];
    /** Which key it wraps (null: none on record). */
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
      passwordFile: (row ?? mem).vaultKeyring,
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
        // would have that folder's merges suggest deleting rows that were never deleted there. What
        // stays is which rows of files were deleted by hand, as the next import would add them again, and
        // that all of these were deleted: another device can bring them there, and this one then asks.
        {
          drive,
          joinedAtVersion: reached + 1,
          localVersion: version,
          lastSyncedVersion: 0,
          seenSnapshots: [],
          deletions: combineDeletions([
            this.rowsLeft(base, {
              [Collections.transactions]: await this.repo.transactions.getAll(),
              [Collections.holdingEvents]: await this.repo.holdingEvents.getAll(),
            }),
            deletedBefore(base.deletions, laterForgotten(base.deletionsForgottenBefore)),
          ]),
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

export async function createPortfolioStore(adapter: StorageAdapter, databaseIsNew?: () => void): Promise<PortfolioStore> {
  const store = new PortfolioStore(adapter, databaseIsNew);
  await store.init();
  return store;
}
