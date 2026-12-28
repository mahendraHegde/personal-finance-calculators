// The same thing recorded on two devices before they synced (BUG-130).
//
// The end of a deposit has ids made from the deposit (`settledIds`), so a merge sees one record in two
// versions and asks where they differ. What ids can't settle is here: what a merge leaves of both devices
// although it may be one thing, for its dialog to say.

import type { Keyed } from "../../../lib/sync/diff";
import { conflictKey, type ConflictChoice, type DeletionChoice, type MergePlan } from "../../../lib/sync/merge";
import type { Account, Holding, HoldingEvent, ID, Transaction } from "../model/types";
import { correctionContext, txnKind } from "./corrections";
import { firstEntryIds, renewedInto, settledIds } from "./fd-settle";
import { closingSale } from "./holdings";

type Data = Record<string, readonly Keyed[]>;
const accountsIn = (d: Data): Account[] => (d.accounts ?? []) as Account[];
const transactionsIn = (d: Data): Transaction[] => (d.transactions ?? []) as Transaction[];
const eventsIn = (d: Data): HoldingEvent[] => (d.holdingEvents ?? []) as HoldingEvent[];
const holdingsIn = (d: Data): Holding[] => (d.holdings ?? []) as Holding[];
/** What the ids of the first entries of all renewed deposits start with. */
const OPENED = "opening-renewed-";

export interface Recorded {
  collection: "transactions" | "holdingEvents";
  record: Transaction | HoldingEvent;
}

type Side = "here" | "there";

/** One record as each device has it, if it does, and the version the merge starts on when they differ. */
interface Part {
  collection: Recorded["collection"];
  id: ID;
  here?: Recorded["record"];
  there?: Recorded["record"];
  start?: ConflictChoice;
}

/** Balance corrections of one account for one day, or where the money of one deposit went. */
interface OneThing {
  kind: "correction" | "deposit";
  /** The account that was corrected, or the deposit that ended. */
  id: ID;
  /** The day of the corrections. */
  date?: string;
}

/** Something that both devices recorded, each in another way, so that a merge may leave parts of both. */
export interface MaybeTwice extends OneThing {
  parts: Part[];
  /** The deposit itself, when one device (`on`) has no sale that ends it and the other has. */
  running?: { on: Side; here: Holding; there: Holding; start?: Part["start"] };
}

/** …and what stays of each: the records from this device that the other one has nothing for, or less in, and
 *  the other way round. */
export interface KeptTwice extends OneThing {
  here: Recorded[];
  there: Recorded[];
  /** Whose version of the deposit itself stays, when that one still runs. */
  runs?: Side;
}

/** Whether `a` has something that `b`, the same record on the other device, hasn't: it is there and `b` isn't,
 *  or more money is in it. */
function more(a: Recorded["record"] | undefined, b: Recorded["record"] | undefined): boolean {
  if (!a || !b) return a !== undefined;
  return (a as Transaction).currency !== (b as Transaction).currency || (a.amount ?? 0) > (b.amount ?? 0);
}

/** What a merge of `there` into `here` may leave twice, depending on the choices made in it. Goes through all
 *  entries once, before the dialog opens. */
export function maybeTwice(here: Data, there: Data, plan: Pick<MergePlan, "conflicts">): MaybeTwice[] {
  const found = [...endedTwice(here, there), ...correctedTwice(here, there)].filter(
    ({ parts, running }) =>
      (running?.on === "here" || parts.some((p) => more(p.here, p.there))) && (running?.on === "there" || parts.some((p) => more(p.there, p.here))),
  );
  if (found.length === 0) return [];
  const starts = new Map(plan.conflicts.map((c) => [conflictKey(c), c.suggestion]));
  for (const { id, parts, running } of found) {
    for (const p of parts) p.start = starts.get(conflictKey(p));
    if (running) running.start = starts.get(conflictKey({ collection: "holdings", id }));
  }
  return found;
}

/** Those of which something stays from both devices, with the choices made so far (`deletions` from
 *  `settleDeletions`). What is left of one thing is right when it is what one of the two devices has. Cheap, as
 *  it is worked out again with every tap. */
export function keptTwice(maybe: readonly MaybeTwice[], choices: Record<string, ConflictChoice>, deletions: Record<string, DeletionChoice>): KeptTwice[] {
  return maybe.flatMap(({ parts, running, ...thing }) => {
    const from: Record<Side, Recorded[]> = { here: [], there: [] };
    let sold = false;
    for (const { collection, id, here, there, start } of parts) {
      const key = conflictKey({ collection, id });
      if (deletions[key] === "delete") continue;
      const theirs = here && there ? (choices[key] ?? start) === "theirs" : there !== undefined;
      const [record, other] = theirs ? [there!, here] : [here!, there];
      sold ||= record.type === "sell";
      if (more(record, other)) from[theirs ? "there" : "here"].push({ collection, record });
    }
    // Next to a closing sale the deposit is worth nothing, archived or not.
    const version = running && ((choices[conflictKey({ collection: "holdings", id: thing.id })] ?? running.start) === "theirs" ? running.there : running.here);
    const runs = version && !version.archived && !sold ? running!.on : undefined;
    // Two sales are one too many, and so is money in two places. A sale of one and an entry of the other aren't.
    const isSale = (r: Recorded): boolean => r.record.type === "sell";
    const stays = (side: Side, sale: boolean): boolean => (!sale && runs === side) || from[side].some((r) => isSale(r) === sale);
    const twice = [true, false].filter((sale) => stays("here", sale) && stays("there", sale));
    const named = (side: Side): Recorded[] => from[side].filter((r) => twice.includes(isSale(r)));
    return twice.length > 0 ? [{ ...thing, here: named("here"), there: named("there"), ...(runs && { runs }) }] : [];
  });
}

/** The parts with one of `ids`, each with both devices' copies. */
function partsOf(collection: Recorded["collection"], ids: ReadonlySet<ID>, here: readonly Recorded["record"][], there: readonly Recorded["record"][]): Map<ID, Part> {
  const out = new Map<ID, Part>();
  if (ids.size === 0) return out;
  for (const [side, rows] of [["here", here], ["there", there]] as const) {
    for (const r of rows) if (ids.has(r.id)) out.set(r.id, { ...(out.get(r.id) ?? { collection, id: r.id }), [side]: r });
  }
  return out;
}

function correctedTwice(here: Data, there: Data): MaybeTwice[] {
  const corrections = (d: Data): Transaction[] => {
    const ctx = correctionContext(accountsIn(d), eventsIn(d));
    return transactionsIn(d).filter((t) => txnKind(t, ctx) === "correction");
  };
  // Those that both devices have are one correction, and the merge asks where they differ.
  const without = (own: Transaction[], other: Transaction[]): Transaction[] => {
    const known = new Set(other.map((t) => t.id));
    return own.filter((t) => !known.has(t.id));
  };
  const all = [corrections(here), corrections(there)] as const;
  const [mine, theirs] = [without(all[0], all[1]), without(all[1], all[0])];
  if (mine.length === 0 || theirs.length === 0) return [];
  const parts = partsOf("transactions", new Set([...mine, ...theirs].map((t) => t.id)), transactionsIn(here), transactionsIn(there));
  const days = new Map<string, MaybeTwice>();
  for (const p of parts.values()) {
    // One that was made into another kind of entry on the other device is on both as well.
    if (p.here && p.there) continue;
    const { date, accountId } = (p.here ?? p.there) as Transaction;
    const key = `${date} ${accountId}`;
    const day = days.get(key) ?? { kind: "correction", id: accountId, date, parts: [] };
    day.parts.push(p);
    days.set(key, day);
  }
  return [...days.values()];
}

/** The sales that end a deposit, by deposit. */
function closingSales(events: readonly HoldingEvent[]): Map<ID, HoldingEvent> {
  const ended = new Map<ID, HoldingEvent[]>();
  for (const e of events) if (e.type === "sell" && e.closes) ended.set(e.holdingId, []);
  for (const e of events) ended.get(e.holdingId)?.push(e);
  const out = new Map<ID, HoldingEvent>();
  for (const [id, list] of ended) {
    const sale = closingSale(list);
    if (sale) out.set(id, sale);
  }
  return out;
}

function endedTwice(here: Data, there: Data): MaybeTwice[] {
  const sales = [closingSales(eventsIn(here)), closingSales(eventsIn(there))];
  // The first entry of a deposit has its money, so it stands for a new deposit.
  const openings = new Map<string, Set<ID>>();
  for (const { id } of [...eventsIn(here), ...eventsIn(there)]) {
    if (!id.startsWith(OPENED)) continue;
    const from = id.slice(0, id.lastIndexOf("-") + 1);
    openings.set(from, (openings.get(from) ?? new Set<ID>()).add(id));
  }
  const ended = [...new Set(sales.flatMap((s) => [...s.keys()]))].map((id) => {
    const ends = sales.flatMap((s) => s.get(id) ?? []);
    const entries = new Set([settledIds(id).entry, ...ends.flatMap((e) => e.txnId ?? [])]);
    return { id, entries, events: new Set([...ends.map((e) => e.id), ...(openings.get(firstEntryIds(renewedInto(id)).opening) ?? [])]) };
  });
  const entries = partsOf("transactions", new Set(ended.flatMap((d) => [...d.entries])), transactionsIn(here), transactionsIn(there));
  const events = partsOf("holdingEvents", new Set(ended.flatMap((d) => [...d.events])), eventsIn(here), eventsIn(there));
  const deposits = [here, there].map((d) => new Map(holdingsIn(d).map((h) => [h.id, h])));
  return ended.map(({ id, ...d }) => {
    const [mine, theirs] = deposits.map((of) => of.get(id));
    const [runsHere, runsThere] = [mine, theirs].map((h, i) => h !== undefined && !sales[i]!.has(id));
    return {
      kind: "deposit",
      id,
      parts: [...[...d.entries].flatMap((e) => entries.get(e) ?? []), ...[...d.events].flatMap((e) => events.get(e) ?? [])],
      ...(mine && theirs && runsHere !== runsThere && { running: { on: runsHere ? "here" : "there", here: mine, there: theirs } }),
    };
  });
}
