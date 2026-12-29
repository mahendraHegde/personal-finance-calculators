// Undoing one import (backlog B33): what goes, what comes back, what stays and why. Pure: the store
// reads the records, and writes the plan in one go.
//
// Imports overlap: two files often have the same days. A row this import brought that a later one
// has too stays, and becomes the later one's, so undoing that one takes it out (BUG-88). The same
// goes for an account, a category, a person or a holding a later import uses (BUG-106), and for
// what this import changed or took out. So once all of them are undone, in any order, nothing is
// left of them.
//
// What a person changed since stays (BUG-41, BUG-101): only the rows of the file go. An undo record
// of an older version has no copy of what it created, so there the edit time says whether one did.
//
// No person edits what an undo writes, so none of it wins over an edit on another device: it keeps its
// edit time, or says that the app wrote it (`writtenByApp`).

import type { BatchOp, Entity } from "../../../../lib/storage/types";
import { writtenByApp } from "../../../../lib/sync/merge";
import { Collections } from "../../model/schema";
import {
  SHARED,
  type Account,
  type AppSettings,
  type Category,
  type Holding,
  type HoldingEvent,
  type ID,
  type ImportBatch,
  type ImportChange,
  type Person,
  type RecurringRule,
  type Transaction,
} from "../../model/types";
import { desiredAutopayTransfers, inPayersFile, isAutopayTransaction } from "../autopay";
import { roundCents, type FxTable } from "../../../../lib/money/currency";
import { isAutoMark } from "../prices";
import { recordRefs } from "../references";
import { saleOfRest } from "../sale";
import { joinChange, madeOther, same, takeBack } from "./change";
import { IMPORTED_TXN } from "./matches";
import { coveredByAutopay } from "./review";
import { standIns } from "./stand-ins";

/** An import can be undone for this many days, */
export const UNDO_DAYS = 30;
/** and while it is one of this many newest. */
export const UNDO_IMPORTS = 100;

export interface UndoRecords {
  people: Person[];
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  holdings: Holding[];
  holdingEvents: HoldingEvent[];
  /** What these name is in use. An undo leaves them as they are. */
  recurring?: RecurringRule[];
}

export interface UndoResult {
  /** What the import had added, taken out. */
  transactions: number;
  events: number;
  holdings: number;
  accounts: number;
  categories: number;
  people: number;
  /** The values typed for what was left after a sale that goes, by holding: they go with it (`restsOf`). */
  rests: { holding: Holding; values: HoldingEvent[] }[];
  /** Entries it had taken out that are back, and entries it had changed that are as they were. */
  putBack: number;
  changedBack: number;
  /** Entries it had changed that a person made something else of since: they stay as they are. */
  madeOther: number;
  /** Names of what it created that stays: a person changed it since, or something else uses it. */
  keptChanged: string[];
  keptUsed: string[];
  /** What is now for a later import to undo: rows it has too, entries this one changed and it has too,
   *  what it uses, and entries that stay out because it has rows in their place. */
  handedOver: { label: string; rows: number; changed: number; names: string[]; waiting: number }[];
  /** Entries for the same money as a payment that auto-pay records, or changes, because of this undo, or
   *  that this undo puts back beside it. An undo takes none of them out: a person may have changed them
   *  since, or said that both are right. */
  alsoPaid: Transaction[];
  /** Holdings whose old starting position stays out: a newer one was entered since (BUG-66). */
  newerOpening: string[];
}

export interface UndoPlan {
  ops: BatchOp[];
  /** Every record as it is after `ops`. */
  after: UndoRecords;
  /** The remembered names as they are to be, when the import had changed any (BUG-105). */
  aliases?: AppSettings["importAliases"];
  result: UndoResult;
}

type Row = Transaction | HoldingEvent;
type CreatedField = "createdHoldingIds" | "createdAccountIds" | "createdCategoryIds" | "createdPersonIds";

/** Set by the app or by a later import, so not a person's change. `author` is another one when a merge
 *  kept the copy of another device that imported the same file (BUG-157, see `writtenByApp`). */
const NOT_AN_EDIT = new Set(["editedAt", "author", "importSymbols"]);

/** v1.1.0 gave what an import created its edit time this long after the record's own time at most, in ms.
 *  On a slower device it reads as edited, and stays. */
const SAME_WRITE = 10;

const differ = (now: object, was: object, but: ReadonlySet<string>): boolean => {
  const [a, b] = [now, was] as Record<string, unknown>[];
  return Object.keys({ ...a, ...b }).some((k) => !but.has(k) && !same(a[k], b[k]));
};
/** Has a person changed `r` since `batch` created it? v1.1.0 kept no copy of what an import created. */
function edited(r: Entity & { editedAt?: string }, was: Entity | undefined, batch: ImportBatch): boolean {
  return was ? differ(r, was, NOT_AN_EDIT) : Date.parse(r.editedAt ?? "") > Date.parse(batch.createdAt) + SAME_WRITE;
}
const MARK = new Set(["importedAs"]);

/** The rows of files that an entry is or stands for. */
const rowsOf = (t: Row): ID[] => [t.id, ...(t.importedAs ?? [])];
const fileRows = (t: Row): ID[] => rowsOf(t).filter((id) => id.startsWith(IMPORTED_TXN));
/** The rows that an entry stands for since this change. */
const marksOf = (c: ImportChange): ID[] => {
  const [from, to] = [c.from, c.to].map((x) => (Array.isArray(x.importedAs) ? (x.importedAs as ID[]) : []));
  return to!.filter((id) => !from!.includes(id));
};
/** The rows of its file that an import wrote: as entries, or as another entry that stands for them now.
 *  Not the rows of an entry it took out, which the payment it was taken out for stands for. */
function rowsWritten(b: ImportBatch): ID[] {
  const out = new Set([...b.replacedOpenings, ...(b.removedTransactions ?? [])].flatMap(rowsOf));
  const marks = [...(b.changedTransactions ?? []), ...(b.changedEvents ?? [])].flatMap(marksOf);
  return [...b.addedEventIds, ...(b.addedTransactionIds ?? []), ...marks.filter((id) => !out.has(id))];
}

/** Did `b` bring this row, does its file have it, and did `b` take it out? */
const brought = (b: ImportBatch, id: ID): boolean => b.addedEventIds.includes(id) || !!b.addedTransactionIds?.includes(id);
const hasRow = (b: ImportBatch, id: ID): boolean => brought(b, id) || !!b.alreadyThere?.includes(id);
const isOut = (b: ImportBatch, id: ID): boolean => [...b.replacedOpenings, ...(b.removedTransactions ?? [])].some((r) => r.id === id);

const oldest = (a: ImportBatch | null | undefined, b: ImportBatch): ImportBatch => (a && a.createdAt < b.createdAt ? a : b);

/** An undo record as it is stored. A tab that still runs v1.1.0 has the same store, and doesn't know that an
 *  import takes entries out or changes them: its undo would lose those (BUG-93). So `kind` and
 *  `createdHoldingIds`, which that undo starts from, are under a name it doesn't know. It then stops before it
 *  writes anything, and says that it couldn't undo the import. */
export type StoredImport = Omit<ImportBatch, "kind" | "createdHoldingIds"> & { made: Pick<ImportBatch, "kind" | "createdHoldingIds"> };
export const toStored = ({ kind, createdHoldingIds, ...rest }: ImportBatch): StoredImport => ({ ...rest, made: { kind, createdHoldingIds } });
/** Also one that v1.1.0 wrote, which has both in the record itself. */
export const fromStored = (b: StoredImport | ImportBatch): ImportBatch => {
  if (!("made" in b)) return b;
  const { made, ...rest } = b;
  return { ...rest, ...made };
};

/** Undo `batch`. `batches`: every undo record on this device. Null when nothing is left to undo. */
export function planUndo(
  batch: ImportBatch,
  batches: readonly ImportBatch[],
  stored: UndoRecords,
  aliases: AppSettings["importAliases"],
  /** `unshared`: nothing since the import has left the device. */
  stamp: { now: string; today: string; fx?: FxTable; unshared?: boolean },
): UndoPlan | null {
  /** The other imports, the oldest first. */
  const others = batches.filter((b) => b.id !== batch.id).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  const later = others.filter((b) => b.createdAt > batch.createdAt);
  const added = new Set<ID>([...batch.addedEventIds, ...(batch.addedTransactionIds ?? [])]);
  const changes = new Map([...(batch.changedTransactions ?? []), ...(batch.changedEvents ?? [])].map((c) => [c.id, c]));
  const created = new Map((batch.createdRecords ?? []).map((r) => [r.id, r]));
  const itsRows = new Set(rowsWritten(batch));
  /** The rows that it took out, and the ones that the card payments stand for. */
  const outOrPaid = new Set([...(batch.removedTransactions ?? []).map((t) => t.id), ...stored.transactions.flatMap((t) => (isAutopayTransaction(t) ? (t.importedAs ?? []) : []))]);
  /** The other imports whose file has such a row too, or one that the entry stands for. */
  const alsoIn = new Map<ID, Set<ImportBatch>>();
  for (const b of others) {
    const marked = [...(b.changedTransactions ?? []), ...(b.changedEvents ?? [])].filter((c) => marksOf(c).length > 0).map((c) => c.id);
    for (const id of [...rowsWritten(b), ...(b.alreadyThere ?? []), ...marked]) {
      if (itsRows.has(id) || outOrPaid.has(id)) alsoIn.set(id, (alsoIn.get(id) ?? new Set()).add(b));
    }
  }
  /** A row that is in no other import's file. */
  const onlyHere = (id: ID): boolean => itsRows.has(id) && !alsoIn.has(id);
  /** `b` took out this row of ours. The import whose file has it too: the row is that one's now. */
  const nextOwner = (id: ID, b: ImportBatch): ImportBatch | undefined => [...(alsoIn.get(id) ?? [])].find((o) => o !== b);
  const inData = new Set([...stored.transactions, ...stored.holdingEvents].map((r) => r.id));
  /** Is this row here, or in the record of an import other than `b` that took it out? */
  const elsewhere = (id: ID, b?: ImportBatch): boolean => inData.has(id) || others.some((o) => o !== b && isOut(o, id));
  /** `b` had taken out this row before this import brought it again. It was there before `b`, also when no import
   *  here says so: the one that brought it is too old, or was made on another device. */
  const wasOut = (id: ID, b: ImportBatch): boolean => b.createdAt < batch.createdAt && elsewhere(id, b);
  /** `b` took out this row of ours. A row that is out stays in a record until the last import with it in its file is
   *  undone. One that a later import brought again isn't out any more, and is that one's, unless it is nowhere
   *  else and the payment that it went out for is here. Without that payment, it was deleted by hand. */
  const stillOut = (id: ID, b: ImportBatch): boolean => {
    if (!added.has(id) || wasOut(id, b)) return true;
    const theirs = [...(alsoIn.get(id) ?? [])].filter((o) => o !== b);
    // Also when it was an earlier one that brought it: `b` keeps the row for that one either way.
    const isBack = theirs.some((o) => brought(o, id)) && (elsewhere(id, b) || !inData.has(b.paidBy?.[id]?.payment ?? ""));
    return theirs.some((o) => !isBack || o.createdAt < b.createdAt);
  };
  /** An entry that is out, and that this import had changed. The import whose file has a row that the entry
   *  was changed to stand for: that change is that one's now. */
  const nextToChange = (id: ID): ImportBatch | undefined => {
    const change = changes.get(id);
    return change && marksOf(change).flatMap((row) => [...(alsoIn.get(row) ?? [])])[0];
  };

  const ops: BatchOp[] = [];
  const result: UndoResult = {
    transactions: 0,
    events: 0,
    holdings: 0,
    accounts: 0,
    categories: 0,
    people: 0,
    rests: [],
    putBack: 0,
    changedBack: 0,
    madeOther: 0,
    keptChanged: [],
    keptUsed: [],
    handedOver: [],
    alsoPaid: [],
    newerOpening: [],
  };

  // --- later imports, and what they have of this one ---
  /** A later import's undo record, being changed: what this import leaves to it is added there. */
  const drafts = new Map<ImportBatch, { record: ImportBatch; changes: ImportChange[]; told: UndoResult["handedOver"][number] }>();
  const unchanged = <T extends Row>(r: T): T => {
    const change = changes.get(r.id);
    return change ? takeBack(r, change) : r;
  };
  /** An entry that is out, as it is to come back: what this import had changed in it comes off. */
  const asLeft = <T extends Row>(r: T): T => (nextToChange(r.id) ? r : unchanged(r));
  const draftOf = (b: ImportBatch) => {
    let d = drafts.get(b);
    if (!d) {
      const record: ImportBatch = {
        ...b,
        addedEventIds: [...b.addedEventIds],
        addedTransactionIds: [...(b.addedTransactionIds ?? [])],
        // What this import brought or changed doesn't come back with a later undo.
        // The value typed for what a sale left goes the sale's way.
        replacedOpenings: b.replacedOpenings.filter((e) => stillOut(saleOfRest(e) ?? e.id, b)).map(asLeft),
        removedTransactions: (b.removedTransactions ?? []).filter((t) => stillOut(t.id, b)).map(asLeft),
        createdHoldingIds: [...b.createdHoldingIds],
        createdAccountIds: [...(b.createdAccountIds ?? [])],
        createdCategoryIds: [...(b.createdCategoryIds ?? [])],
        createdPersonIds: [...(b.createdPersonIds ?? [])],
        createdRecords: [...(b.createdRecords ?? [])],
        ...(b.changedHoldings ? { changedHoldings: [...b.changedHoldings] } : {}),
      };
      // The older of the two, as it is now about the rows of both. One that isn't known stays so.
      if (batch.version === undefined || b.version === undefined) delete record.version;
      else record.version = Math.min(batch.version, b.version);
      drafts.set(b, (d = { record, changes: [], told: { label: b.label, rows: 0, changed: 0, names: [], waiting: 0 } }));
    }
    return d;
  };
  /** The entries that `b` changed don't stand for these rows any more, or not because of `b`. */
  const unmark = (b: ImportBatch, off: (id: ID) => boolean): void => {
    const { record } = draftOf(b);
    record.changedTransactions = record.changedTransactions?.flatMap((c) => {
      const left = marksOf(c).filter((id) => !off(id));
      if (left.length === marksOf(c).length) return [c];
      const to: typeof c.to = { ...c.to, importedAs: left };
      if (left.length > 0) return [{ ...c, to }];
      delete to.importedAs;
      return Object.keys(to).length > 0 ? [{ ...c, to }] : [];
    });
  };
  /** The first later import that has a row of this one, or one this one changed. */
  const holder = new Map<ID, ImportBatch>();
  /** The first later import that brought a record: a row, or something it created. */
  const broughtBy = new Map<ID, ImportBatch>();
  /** By account: the later import that now has rows of this one. An entry this one took out there waits
   *  for it: back beside them, it would count twice. */
  const inPlace = new Map<ID, ImportBatch>();
  /** By row of this file: the entry this import changed to stand for it. */
  const standsFor = new Map([...changes.values()].flatMap((c) => marksOf(c).map((id) => [id, c.id])));
  for (const b of later) {
    const has = (id: ID): void => {
      if ((added.has(id) || changes.has(id)) && !holder.has(id)) holder.set(id, b);
    };
    for (const list of [b.addedEventIds, b.addedTransactionIds, b.createdHoldingIds, b.createdAccountIds, b.createdCategoryIds, b.createdPersonIds]) {
      for (const id of list ?? []) {
        has(id);
        if (!broughtBy.has(id)) broughtBy.set(id, b);
      }
    }
    for (const id of b.alreadyThere ?? []) {
      has(id);
      const entry = standsFor.get(id);
      if (entry) has(entry);
    }
    for (const c of [...(b.changedTransactions ?? []), ...(b.changedEvents ?? [])]) has(c.id);
  }
  for (const b of others) {
    const tookOut = [...b.replacedOpenings, ...(b.removedTransactions ?? [])].filter((r) => added.has(r.id) || changes.has(r.id));
    if (tookOut.length === 0) continue;
    // The payment that such a row was taken out for: `b` has the row no longer, unless it is in its file.
    const dropped = new Set(tookOut.map((r) => r.id).filter((id) => !stillOut(id, b) && !hasRow(b, id)));
    unmark(b, (id) => onlyHere(id) || dropped.has(id));
    for (const r of tookOut) {
      const owner = added.has(r.id) && !wasOut(r.id, b) ? nextOwner(r.id, b) : undefined;
      if (!owner) continue;
      const theirs = draftOf(owner).record;
      const list = "holdingId" in r ? theirs.addedEventIds : theirs.addedTransactionIds!;
      if (!list.includes(r.id)) list.push(r.id);
    }
  }
  // A row this import took out and a later file brought again. Without this import it was there all along when an
  // older one has it, or when none here brought it: the later file isn't what brought it any more, and undoing that
  // one leaves it. Not when one in between had it or took it out too: then this import isn't why it was brought again.
  for (const { id } of [...batch.replacedOpenings, ...(batch.removedTransactions ?? [])]) {
    for (const again of later.filter((b) => brought(b, id))) {
      const before = others.filter((b) => b.createdAt < again.createdAt && (hasRow(b, id) || isOut(b, id))).pop();
      if (before ? before.createdAt > batch.createdAt || isOut(before, id) : added.has(id) || !elsewhere(id) || again.alreadyThere?.includes(id)) continue;
      const { record } = draftOf(again);
      record.addedEventIds = record.addedEventIds.filter((x) => x !== id);
      record.addedTransactionIds = record.addedTransactionIds!.filter((x) => x !== id);
      record.alreadyThere = [...(record.alreadyThere ?? []), id];
    }
  }
  // Something changed since they were made: what an undo of theirs ends counts from here on.
  for (const b of later) if (b.unpaidBefore) delete draftOf(b).record.unpaidBefore;
  for (const r of [batch, ...others].flatMap((b): Row[] => [...b.replacedOpenings, ...(b.removedTransactions ?? [])])) {
    const owner = nextToChange(r.id);
    if (!owner) continue;
    const theirs = draftOf(owner).record;
    const field = "holdingId" in r ? "changedEvents" : "changedTransactions";
    const has = theirs[field]?.find((c) => c.id === r.id);
    theirs[field] = [...(theirs[field] ?? []).filter((c) => c !== has), { id: r.id, ...joinChange(changes.get(r.id)!, has) }];
  }
  /** What this import took out, as it is to come back. */
  const openings = batch.replacedOpenings.map(asLeft);
  const itsOut = (batch.removedTransactions ?? []).filter((t) => !added.has(t.id) || alsoIn.has(t.id)); // a row of its own file goes with it
  const removed = itsOut.map(asLeft);

  // --- the rows ---
  const comesBack = new Set((batch.removedTransactions ?? []).flatMap(rowsOf));
  /** A payment that auto-pay records keeps the amount of a bank's file. It follows the card again once no
   *  import has that row, also when the two were matched later (Settings, "Doubles from imports"), and
   *  once the row's own entry comes back, which this import had taken out for the payment. */
  const withoutRows = <T extends Row>(r: T): T => {
    if (!isAutopayTransaction(r) || !r.importedAs) return r;
    const left = r.importedAs.filter((id) => !onlyHere(id) && !comesBack.has(id));
    if (left.length === r.importedAs.length) return r;
    const out: T = { ...r, importedAs: left };
    if (left.length === 0) delete out.importedAs;
    return out;
  };
  /** The entries it had changed that are as before again. */
  const takenBack = new Set<ID>();
  /** The rows of one collection that stay. */
  const settleRows = <T extends Row>(collection: string, list: readonly T[], asBefore: (r: T) => T): { left: T[]; gone: number } => {
    const left: T[] = [];
    /** Rows of the file that an entry stood for until now. */
    const unmarked = new Set<ID>();
    let gone = 0;
    for (const r of list) {
      const b = holder.get(r.id);
      if (b) {
        const d = draftOf(b);
        const change = changes.get(r.id);
        if (added.has(r.id)) {
          if (broughtBy.get(r.id) !== b) ("holdingId" in r ? d.record.addedEventIds : d.record.addedTransactionIds!).push(r.id);
          broughtBy.set(r.id, b);
          if ("accountId" in r) inPlace.set(r.accountId, oldest(inPlace.get(r.accountId), b));
          d.told.rows++;
        }
        const now = withoutRows(r);
        if (now !== r) ops.push({ collection, op: "put", value: now });
        // Of a payment, only the rows it still stands for.
        const passed = change && isAutopayTransaction(r) ? { ...change, to: { importedAs: marksOf(change).filter((id) => now.importedAs?.includes(id)) } } : change;
        if (passed && (passed === change || marksOf(passed).length > 0)) {
          d.changes.push(passed);
          d.told.changed++;
        }
        left.push(now);
      } else if (added.has(r.id)) {
        ops.push({ collection, op: "delete", id: r.id });
        gone++;
      } else {
        const change = changes.get(r.id);
        const other = change !== undefined && madeOther(r, change);
        if (other) result.madeOther++;
        const back = withoutRows(unchanged(r));
        if (back === r) {
          left.push(r);
          continue;
        }
        for (const id of r.importedAs ?? []) if (!back.importedAs?.includes(id)) unmarked.add(id);
        const rec = differ(back, r, MARK) ? asBefore(back) : back;
        ops.push({ collection, op: "put", value: rec });
        left.push(rec);
        if (change && !other) takenBack.add(r.id);
      }
    }
    // Such a row can be an entry too, from another device where it was said to be another payment. It
    // now says so itself (`alignMarks`): a sync would put the mark back otherwise.
    left.forEach((r, i) => {
      if (!unmarked.has(r.id) || r.importedAs?.includes(r.id)) return;
      left[i] = { ...r, importedAs: [...(r.importedAs ?? []), r.id] };
      ops.push({ collection, op: "put", value: left[i]! });
    });
    return { left, gone };
  };
  const ids = (list: readonly Entity[]): Set<ID> => new Set(list.map((r) => r.id));
  const live = { accounts: ids(stored.accounts), categories: ids(stored.categories), people: ids(stored.people) };
  /** A write of now, so that it is newer than what the import did to it on another device. When none has
   *  heard of the import, it is as if nothing had happened. */
  const again = <T extends Entity>(r: T): T => (stamp.unshared ? r : writtenByApp(r, stamp.now));
  /** As it was. Its category or people may be deleted by now. */
  const asWas = (t: Transaction): Transaction =>
    again({
      ...t,
      ...(t.categoryId && !live.categories.has(t.categoryId) ? { categoryId: undefined } : {}),
      ...(t.personId !== SHARED && !live.people.has(t.personId) ? { personId: SHARED } : {}),
      ...(t.sharedWith ? { sharedWith: t.sharedWith.filter((id) => live.people.has(id)) } : {}),
    });
  const txns = settleRows(Collections.transactions, stored.transactions, (t) => {
    const its = changes.get(t.id)?.edited;
    return asWas(stamp.unshared && its?.at === t.updatedAt ? { ...t, ...its.from } : t);
  });
  const events = settleRows(Collections.holdingEvents, stored.holdingEvents, again);
  result.transactions = txns.gone;
  result.events = events.gone;

  // --- what the import took out ---
  const holdingById = new Map(stored.holdings.map((h) => [h.id, h]));
  // An entry of a holding waits for the later import whose rows now stand for it.
  const rows = new Map<HoldingEvent, ImportBatch | null>();
  if (openings.length > 0) {
    for (const e of stored.holdingEvents) if (added.has(e.id)) rows.set(e, broughtBy.get(e.id) ?? null);
    for (const e of events.left) if (!added.has(e.id) && broughtBy.has(e.id)) rows.set(e, broughtBy.get(e.id)!);
  }
  const waitsFor = standIns(openings, rows, later);
  const eventIds = ids(events.left);
  for (const e of openings) {
    const holding = holdingById.get(e.holdingId);
    if (!holding) continue;
    const newer = (o: HoldingEvent): boolean =>
      o.holdingId === e.holdingId && o.type === "opening" && (o.id === e.id || (o.editedAt ?? o.createdAt ?? "") > batch.createdAt);
    if (e.type === "opening" && events.left.some(newer)) {
      if (!result.newerOpening.includes(holding.name)) result.newerOpening.push(holding.name);
      continue;
    }
    if (eventIds.has(e.id)) continue;
    const b = waitsFor.get(e);
    if (b) {
      const d = draftOf(b);
      d.record.replacedOpenings.push(e);
      d.told.waiting++;
      continue;
    }
    const rec = again(e);
    ops.push({ collection: Collections.holdingEvents, op: "put", value: rec });
    events.left.push(rec);
    result.putBack++;
  }
  // A value typed for what was left after one of the sales that go.
  const stays = ids(events.left);
  const sales = new Set(stored.holdingEvents.filter((e) => e.type === "sell" && !stays.has(e.id)).map((e) => e.id));
  const rests = events.left.filter((e) => sales.has(saleOfRest(e) ?? ""));
  events.left = events.left.filter((e) => !rests.includes(e));
  ops.push(...rests.map((e): BatchOp => ({ collection: Collections.holdingEvents, op: "delete", id: e.id })));
  result.rests = stored.holdings.flatMap((holding) => {
    const values = rests.filter((e) => e.holdingId === holding.id);
    return values.length > 0 ? [{ holding, values }] : [];
  });
  const txnIds = ids(txns.left);
  const storedById = new Map(stored.transactions.map((t) => [t.id, t]));
  const recordOf = (b: ImportBatch): ImportBatch => drafts.get(b)?.record ?? b;
  const takenOutBy = (b: ImportBatch): Transaction[] => (b === batch ? removed : (recordOf(b).removedTransactions ?? []));
  // One that is out in two records, because a file had brought it again in between, is the later one's.
  const outOf = new Map<ID, ImportBatch>();
  for (const b of [...others.filter((o) => !later.includes(o)), batch, ...later]) for (const t of takenOutBy(b)) outOf.set(t.id, b);
  const canReturn = (t: Transaction, b: ImportBatch): boolean => outOf.get(t.id) === b && !txnIds.has(t.id) && live.accounts.has(t.accountId) && (!t.transferToAccountId || live.accounts.has(t.transferToAccountId));

  // Entries taken out because auto-pay records the payment (`ImportBatch.paidBy`). One that this import took
  // out waits while that payment is there for its amount, for the import that is behind it. When the payment
  // is for another amount, only for an import from after the entry first went out, and not when the entry is
  // in the bank's file: that says what was really paid. One that another import took out comes back when this
  // undo ends the payment.
  const answers = new Map<ID, { t: Transaction; b: ImportBatch; since: string }[]>();
  for (const b of [batch, ...others]) {
    for (const t of takenOutBy(b)) {
      const paid = b.paidBy?.[t.id];
      if (!paid || !canReturn(t, b) || (b !== batch && batch.unpaidBefore?.includes(paid.payment))) continue;
      answers.set(paid.payment, [...(answers.get(paid.payment) ?? []), { t, b, since: paid.since }]);
    }
  }
  /** The entries on a card that another import brought or changed, the newest first, with those imports. */
  const cardRows = (card: ID): { date: string; by: ImportBatch[] }[] => {
    const by = new Map<ID, ImportBatch[]>();
    for (const b of others) {
      const changed = [...(recordOf(b).changedTransactions ?? []), ...(drafts.get(b)?.changes ?? [])].map((c) => c.id);
      for (const id of new Set([...(recordOf(b).addedTransactionIds ?? []), ...changed])) by.set(id, [...(by.get(id) ?? []), b]);
    }
    return txns.left
      .filter((t) => by.has(t.id) && !isAutopayTransaction(t) && (t.accountId === card || t.transferToAccountId === card))
      .map((t) => ({ date: t.date, by: by.get(t.id)! }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  };
  const onCard = new Map<ID, ReturnType<typeof cardRows>>();
  /** The import that is behind payment `p`: its bank file has the payment, or it has the last rows of the
   *  statement. Only one that `can` be. */
  const behind = (p: Transaction, close: string, can: (b: ImportBatch) => boolean): ImportBatch | undefined => {
    const inBank = (p.importedAs ?? []).filter((id) => inPayersFile({ accountId: p.accountId, importedAs: [id] }));
    const card = p.transferToAccountId!;
    if (!onCard.has(card)) onCard.set(card, cardRows(card));
    return others.find((b) => can(b) && inBank.some((id) => alsoIn.get(id)?.has(b))) ?? onCard.get(card)!.find((r) => r.date <= close && r.by.some(can))?.by.find(can);
  };
  /** The payments that a file of another import has. */
  const inFiles = (): ReadonlySet<ID> => new Set(others.flatMap((b) => (recordOf(b).changedTransactions ?? []).map((c) => c.id)));
  /** The entries without the older payments that came with this import, unless another file has them: whether
   *  auto-pay makes them is worked out again. */
  const asIfNew = (list: Transaction[]): Transaction[] => {
    const came = new Set(batch.addedPayments);
    if (came.size === 0) return list;
    const inFile = inFiles();
    return list.filter((t) => !came.has(t.id) || inFile.has(t.id));
  };
  const inBankFile = (p: Transaction, t: Transaction): boolean => inPayersFile({ accountId: p.accountId, importedAs: rowsOf(t) });
  const forAll = (p: Transaction, t: Transaction): boolean => roundCents(t.transferToAmount ?? t.amount) === roundCents(p.amount);
  /** The payments that this import ended: they count as recorded again. */
  const ended = new Set(batch.endedPayments);
  /** The ones that stay out, with the import each is for from now on. */
  const outFor = new Map<Transaction, ImportBatch>();
  if (answers.size > 0) {
    // An entry that pays into the card changes what the next statements owe, so with all that are there then.
    const all = [...asIfNew(txns.left), ...[...answers.values()].flat().map((a) => a.t)];
    desiredAutopayTransfers(stored.accounts, all, stamp.today, stamp.fx, (p, close, doubt) => {
      if (p.date > stamp.today && !storedById.has(p.id)) return [];
      const list = answers.get(p.id) ?? [];
      for (const { t, b, since } of list) {
        const same = forAll(p, t);
        const after = (same || !inBankFile(p, t)) && behind(p, close, (o) => o.createdAt > since);
        const by = b === batch ? after || (same && !doubt && behind(p, close, () => true)) : b;
        if (by) outFor.set(t, by);
      }
      const stayOut = list.flatMap(({ t }) => (outFor.has(t) ? [t] : []));
      return stayOut.length > 0 ? stayOut : undefined;
    }, { known: ended });
  }
  /** The payments that an entry put back here was taken out for. One that is still there, as for a row of the
   *  bank's file from another device, is named with it. */
  const beside = new Set<ID>();
  const putBack = (t: Transaction, from: ImportBatch): void => {
    const paid = from.paidBy?.[t.id];
    if (paid) beside.add(paid.payment);
    const rec = asWas(t);
    ops.push({ collection: Collections.transactions, op: "put", value: rec });
    txns.left.push(rec);
    result.putBack++;
  };
  for (const t of removed) {
    if (!canReturn(t, batch)) continue;
    // A row of its own file that one more import has goes with that one from now on.
    const theirs = added.has(t.id) ? draftOf(nextOwner(t.id, batch)!).record.addedTransactionIds! : undefined;
    if (theirs && !theirs.includes(t.id)) theirs.push(t.id);
    const paid = batch.paidBy?.[t.id];
    // A balance correction waits for the import that now has the rows it stood for.
    const b = paid ? outFor.get(t) : inPlace.get(t.accountId);
    if (!b) {
      putBack(t, batch);
      continue;
    }
    const { record, told } = draftOf(b);
    record.removedTransactions = [...record.removedTransactions!.filter((x) => x.id !== t.id), t];
    if (paid) record.paidBy = { [t.id]: paid, ...record.paidBy };
    // A row of that import's own file goes with that import, unless one more has it.
    if (!record.addedTransactionIds!.includes(t.id) || nextOwner(t.id, b)) told.waiting++;
  }
  for (const { t, b } of [...answers.values()].flat()) {
    if (b === batch || outFor.has(t)) continue;
    const { record } = draftOf(b);
    record.removedTransactions = record.removedTransactions!.filter((x) => x.id !== t.id);
    unmark(b, (id) => id === t.id);
    putBack(t, b);
  }

  // --- what the import created: goes, unless changed since or still used ---
  /** What the records that stay point at, and the first later import behind it (null: not an import). */
  const used = new Map<string, ImportBatch | null>();
  const pointsFrom = (collection: string, r: Entity, only?: string, by = broughtBy.get(r.id) ?? null): void => {
    for (const [c, id] of recordRefs(collection, r)) {
      if (only && c !== only) continue;
      const key = `${c}:${id}`;
      const had = used.get(key);
      used.set(key, by ? oldest(had, by) : (had ?? null));
    }
  };
  const gone = new Set<ID>();
  const settleCreated = (collection: string, field: CreatedField, list: readonly (Entity & { name: string })[]): number => {
    const mine = new Set(batch[field]);
    let count = 0;
    for (const r of list) {
      // One deleted by hand and created again by a later import is that import's.
      if (!mine.has(r.id) || broughtBy.has(r.id)) continue;
      const was = created.get(r.id);
      const by = used.get(`${collection}:${r.id}`);
      if (edited(r, was, batch)) {
        result.keptChanged.push(r.name);
      } else if (by === undefined) {
        ops.push({ collection, op: "delete", id: r.id });
        gone.add(r.id);
        count++;
      } else if (by === null) {
        result.keptUsed.push(r.name);
      } else {
        const d = draftOf(by);
        d.record[field]!.push(r.id);
        if (was) d.record.createdRecords!.push(was);
        d.told.names.push(r.name);
        broughtBy.set(r.id, by);
      }
    }
    return count;
  };
  const stay = <T extends Entity>(list: readonly T[]): T[] => (gone.size === 0 ? [...list] : list.filter((r) => !gone.has(r.id)));

  // What another import took out comes back when that one is undone, and needs its place then.
  for (const b of new Set([...later, ...drafts.keys()])) {
    const { replacedOpenings, removedTransactions } = drafts.get(b)?.record ?? b;
    for (const e of replacedOpenings) pointsFrom(Collections.holdingEvents, e, undefined, b);
    for (const t of removedTransactions ?? []) pointsFrom(Collections.transactions, t, undefined, b);
  }
  for (const t of txns.left) pointsFrom(Collections.transactions, t);
  for (const r of stored.recurring ?? []) pointsFrom(Collections.recurring, r);
  // A value the app fetched is about the entries that go, so it doesn't keep a holding, and goes too.
  for (const e of events.left) if (!isAutoMark(e)) pointsFrom(Collections.holdingEvents, e);
  result.holdings = settleCreated(Collections.holdings, "createdHoldingIds", stored.holdings);
  const holdings = stay(stored.holdings);
  const empty = new Set(batch.createdHoldingIds.filter((id) => !broughtBy.has(id) && !used.has(`${Collections.holdings}:${id}`)));
  const holdingEvents = events.left.filter((e) => {
    if (!empty.has(e.holdingId)) return true;
    ops.push({ collection: Collections.holdingEvents, op: "delete", id: e.id });
    return false;
  });
  for (const h of holdings) pointsFrom(Collections.holdings, h);
  const holdingOf = new Map(stored.holdingEvents.map((e) => [e.id, e.holdingId]));
  for (const a of stored.accounts) pointsFrom(Collections.accounts, a, Collections.accounts); // a card's auto-pay account
  result.accounts = settleCreated(Collections.accounts, "createdAccountIds", stored.accounts);
  const accounts = stay(stored.accounts);
  // Subcategories first: one that stays keeps its category.
  const subs = stored.categories.filter((c) => c.parentId);
  result.categories = settleCreated(Collections.categories, "createdCategoryIds", subs);
  for (const c of stay(subs)) pointsFrom(Collections.categories, c);
  result.categories += settleCreated(Collections.categories, "createdCategoryIds", stored.categories.filter((c) => !c.parentId));
  for (const a of accounts) pointsFrom(Collections.accounts, a);
  result.people = settleCreated(Collections.people, "createdPersonIds", stored.people);

  // --- card payments the app records that the card owes nothing for any more ---
  // Auto-pay would take them out on its next pass. Here it is known that an undo did it. Another device has
  // to hear that: its copy can be kept by a row that was undone (`deletionsFor`).
  const owed = new Map<ID, Transaction>();
  if (accounts.some((a) => a.type === "creditcard")) for (const t of desiredAutopayTransfers(accounts, asIfNew(txns.left), stamp.today, stamp.fx, undefined, { known: ended })) owed.set(t.id, t);
  // A payment stands for the rows of the entries that are out for it, also when it is there again only now.
  const standing = new Map<ID, ID[]>();
  for (const b of others) {
    const { removedTransactions, changedTransactions, paidBy } = recordOf(b);
    for (const c of changedTransactions ?? []) if (owed.has(c.id) && !txnIds.has(c.id)) standing.set(c.id, [...(standing.get(c.id) ?? []), ...marksOf(c)]);
    for (const t of removedTransactions ?? []) {
      const id = paidBy?.[t.id]?.payment;
      if (id && owed.has(id)) standing.set(id, [...(standing.get(id) ?? []), ...fileRows(t).filter((r) => !onlyHere(r))]);
    }
  }
  for (const [id, rows] of standing) {
    const at = txns.left.findIndex((t) => t.id === id);
    const had = txns.left[at]?.importedAs ?? [];
    const more = [...new Set(rows)].filter((r) => !had.includes(r));
    const p = owed.get(id)!;
    if (more.length === 0 || (at < 0 && p.date > stamp.today)) continue;
    const value: Transaction = { ...p, importedAs: [...had, ...more], updatedAt: p.updatedAt || stamp.now };
    if (at < 0) txns.left.push(value);
    else txns.left[at] = value;
    ops.push({ collection: Collections.transactions, op: "put", value });
    if (same(value.importedAs, storedById.get(id)?.importedAs)) takenBack.delete(id);
  }
  for (const id of ended) {
    const p = owed.get(id);
    if (!p || p.date > stamp.today || txns.left.some((t) => t.id === id)) continue;
    const value: Transaction = { ...p, updatedAt: p.updatedAt || stamp.now };
    txns.left.push(value);
    ops.push({ collection: Collections.transactions, op: "put", value });
  }
  const paidNothing = new Set(txns.left.filter((t) => isAutopayTransaction(t) && !owed.has(t.id)).map((t) => t.id));
  if (paidNothing.size > 0) {
    txns.left = txns.left.filter((t) => !paidNothing.has(t.id));
    ops.splice(0, ops.length, ...ops.filter((o) => o.op !== "put" || !paidNothing.has(o.value.id)));
    for (const id of paidNothing) {
      ops.push({ collection: Collections.transactions, op: "delete", id });
      takenBack.delete(id);
    }
  }
  result.changedBack = takenBack.size;

  // --- a file's name for a holding: a later import that has rows in the holding keeps it ---
  for (const change of batch.changedHoldings ?? []) {
    const at = holdings.findIndex((h) => h.id === change.id);
    if (at < 0) continue;
    const uses = (b: ImportBatch): boolean =>
      [...b.addedEventIds, ...(b.alreadyThere ?? []), ...(b.changedEvents ?? []).map((c) => c.id)].some((id) => holdingOf.get(id) === change.id) ||
      (b.changedHoldings ?? []).some((c) => c.id === change.id);
    const b = later.find(uses);
    if (b) {
      const { record } = draftOf(b);
      const theirs = (record.changedHoldings ?? []).filter((c) => c.id !== change.id);
      record.changedHoldings = [...theirs, { id: change.id, ...joinChange(change, b.changedHoldings?.find((c) => c.id === change.id)) }];
      continue;
    }
    const back = takeBack(holdings[at]!, change);
    if (back === holdings[at]) continue;
    holdings[at] = back;
    ops.push({ collection: Collections.holdings, op: "put", value: back });
  }

  // --- the remembered names: a later import that filed the same one keeps it ---
  let rest: Pick<ImportChange, "from" | "to"> | undefined = batch.previousAliases;
  for (const b of rest ? later : []) {
    const both = Object.keys(rest!.to).filter((k) => b.previousAliases && k in b.previousAliases.to);
    if (both.length === 0) continue;
    const d = draftOf(b);
    const part = (keys: string[]) => ({
      from: Object.fromEntries(keys.map((k) => [k, rest!.from[k]])),
      to: Object.fromEntries(keys.map((k) => [k, rest!.to[k]])),
    });
    d.record.previousAliases = joinChange(part(both), b.previousAliases!) as ImportBatch["previousAliases"];
    rest = part(Object.keys(rest!.to).filter((k) => !both.includes(k)));
  }
  const names = aliases ?? {};
  const namesBack = rest ? takeBack(names, rest) : names;

  if (ops.length === 0 && drafts.size === 0 && namesBack === names) return null;
  const before = { transactions: stored.transactions.filter((t) => !beside.has(t.id)) };
  result.alsoPaid = [...coveredByAutopay(before, { accounts, transactions: txns.left, fx: stamp.fx }, stamp.today).keys()];

  for (const { record, changes: passed, told } of drafts.values()) {
    if (passed.length > 0) {
      const mine = new Map(passed.map((c) => [c.id, c]));
      const joined = (list: readonly ImportChange[] | undefined, stored: readonly Entity[]): ImportChange[] => {
        const theirs = new Map((list ?? []).map((c) => [c.id, c]));
        for (const r of stored) {
          const c = mine.get(r.id);
          if (c) theirs.set(r.id, { id: r.id, ...joinChange(c, theirs.get(r.id)) });
        }
        return [...theirs.values()];
      };
      record.changedTransactions = joined(record.changedTransactions, stored.transactions);
      record.changedEvents = joined(record.changedEvents, stored.holdingEvents);
    }
    ops.push({ collection: Collections.importBatches, op: "put", value: toStored(record) });
    if (told.rows + told.changed + told.names.length + told.waiting > 0) result.handedOver.push(told);
  }
  ops.push({ collection: Collections.importBatches, op: "delete", id: batch.id });
  return {
    ops,
    after: { people: stay(stored.people), accounts, categories: stay(stored.categories), transactions: txns.left, holdings, holdingEvents },
    ...(namesBack !== names ? { aliases: namesBack } : {}),
    result,
  };
}
