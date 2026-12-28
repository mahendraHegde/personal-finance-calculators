// A form, and a button in a list, save a whole record as it was when the form was opened or the list
// was drawn. Another tab or a sync may have changed that record since, and the old copy would put its
// figures back without a word (BUG-137). So every save of a record that was read earlier says what it
// was, and the store compares that with what is stored, inside the write itself (`commit`): here is
// what it goes by.

import { diffCollections, MARKS } from "../../../lib/sync/diff";
import { editTime, updatedAt } from "../../../lib/sync/merge";
import type { Entity } from "../../../lib/storage/types";
import { isAutoMark } from "../domain/marks";
import type { HoldingEvent } from "../model/types";

/** A record that a save has in it, as it was when the person started. */
export interface Opened {
  collection: string;
  was: Entity;
  /** For a button that changes one thing, as Archive does: only what differs from `was` is written, on
   *  the record as it is stored now. There is nothing to ask then. */
  only?: true;
}

/** A record that was changed since. */
export interface Changed {
  collection: string;
  was: Entity;
  /** What is stored now; nothing when it was deleted. */
  now?: Entity;
  /** The fields in which saving would put something else back. */
  fields: string[];
}

/** Thrown by a save that would undo a newer change. Nothing was written. */
class ChangedMeanwhile extends Error {
  readonly records: readonly Changed[];
  /** The person has seen `records` and wants theirs all the same: the next save goes over them. */
  readonly saveMine: () => void;
  constructor(records: readonly Changed[], saveMine: () => void) {
    super("This was changed in another tab or on another device since you opened it, so it wasn't saved. Close it and open it again to see what is there now.");
    this.records = records;
    this.saveMine = saveMine;
  }
}
export const askAbout = (records: readonly Changed[], saveMine: () => void): Error => new ChangedMeanwhile(records, saveMine);
/** Did a save stop for this? Then the question to ask, or undefined. */
export const changedMeanwhile = (e: unknown): Pick<ChangedMeanwhile, "records" | "saveMine"> | undefined => (e instanceof ChangedMeanwhile ? e : undefined);

type Fields = Readonly<Record<string, unknown>>;

/** What `now` says that `was` doesn't: nothing when only the time or the author of the edit differs,
 *  or when both are values that a price or wallet refresh wrote. */
export function newerIn(was: Entity, now: Entity): string[] {
  if (isAutoMark(was as HoldingEvent) && isAutoMark(now as HoldingEvent)) return [];
  return diffCollections([was], [now]).modified[0]?.changes ?? [];
}

/** `onto` with these fields as `from` has them. */
function withFields(onto: Entity, fields: readonly string[], from: Entity): Entity {
  if (fields.length === 0) return onto;
  const out: Record<string, unknown> = { ...onto };
  for (const f of fields) {
    if ((from as unknown as Fields)[f] === undefined) delete out[f];
    else out[f] = (from as unknown as Fields)[f];
  }
  return out as unknown as Entity;
}

/** The app wrote `now` by itself since, and no person edited it (`writtenByApp`). An older copy of the
 *  app leaves the times of a record as they were when it edits one, so those have to have moved. */
const onlyTheApp = (was: Entity, now: Entity): boolean => updatedAt(now) !== updatedAt(was) && editTime(now) !== updatedAt(now) && editTime(now) === editTime(was);

/** What saving `mine`, made from `was`, writes over `now`, or the fields to ask about first. `seen`: the
 *  newer copy that the person chose to save over, if there was one. */
export function overNow(was: Entity, mine: Entity, now: Entity, { only, seen = was }: { only?: true; seen?: Entity }): { save: Entity } | { ask: string[] } {
  if (only) return { save: withFields(now, newerIn(was, mine), mine) };
  const typed = newerIn(seen, mine);
  const since = newerIn(seen, now);
  const newer = since.filter((f) => !typed.includes(f));
  const back = newerIn(mine, now);
  const ask = since.filter((f) => back.includes(f) && !MARKS.has(f));
  // What the app wrote stays where nothing was typed.
  const app = onlyTheApp(seen, now) && ask.every((f) => newer.includes(f));
  if (ask.length > 0 && !app) return { ask };
  // So does a file's mark, which is nobody's edit and never asked about. The question didn't show it, so
  // it stays after "Save mine" too: without it the next import of the file adds the row again.
  const marks = newerIn(was, now).filter((f) => f === "importedAs" || f === "importSymbols");
  return { save: withFields(mine, [...(app ? newer : []), ...marks], now) };
}
