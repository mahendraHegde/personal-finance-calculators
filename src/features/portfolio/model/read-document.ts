// The one check of a backup or a snapshot, made before anything from it is shown or written
// (BUG-29). A restore, a pull, a merge and the upgrade of an old folder all read through here.
// It looks at the shape of the file only, not at what the records say. Only a recurring rule is read
// field by field, as the app works with those by itself each time it opens (`isWholeRule`).

import type { Entity } from "../../../lib/storage/types";
import { countable } from "../../../lib/sync/types";
import { isRecord } from "../../../lib/util/http";
import { isWholeRule } from "./rule-shape";
import { Collections, KNOWN_DOC_VERSION, SCHEMA } from "./schema";
import type { SnapshotDoc } from "./types";

const OTHER_COPY = "so nothing on this device was changed: try another copy of the file, or an older backup.";
const SAVE_AGAIN =
  "so it wasn't loaded and nothing on this device was changed: open the app on the device that saved it, change something there so it syncs again, then try again here.";

/** What is said about a file that can't be used: what is wrong, that nothing changed, what to do. */
export const UNUSABLE = {
  backup: {
    newer:
      "This backup was made by a newer version of the app, so nothing on this device was changed: update the app on this device first (close it and open it again), then restore the backup.",
    version: `This backup has no usable version number, ${OTHER_COPY}`,
    records: `This backup has damaged records in it, ${OTHER_COPY}`,
    notABackup: `This file is damaged, or it isn't a backup from this app, ${OTHER_COPY}`,
    contents: `The password is right, but the contents of this backup are damaged, ${OTHER_COPY}`,
    /** The key inside the backup doesn't open, or it is a backup from before password files
     *  (`pfdb-v1`): the two can't be told apart. */
    passwordOrContents:
      "The password doesn't open this backup, or the file is damaged, so nothing on this device was changed: try the password in use when it was downloaded, then another copy of the file.",
  },
  snapshot: {
    newer:
      "A snapshot in the shared folder was made by a newer version of the app, so it wasn't loaded and nothing on this device was changed: update the app on this device first (close it and open it again), then try again.",
    version: `A snapshot in the shared folder has no usable version number, ${SAVE_AGAIN}`,
    records: `A snapshot in the shared folder has damaged records in it, ${SAVE_AGAIN}`,
  },
} as const;

/** The file was read, and it can't be used. Its message is ready to show (`UNUSABLE`). Kept apart
 *  from a file the password doesn't open, where another password may help. */
export class UnusableFileError extends Error {}

const KNOWN = new Set(SCHEMA.collections.map((c) => c.name));

/** Where the app works with a number for an id. v1.1.0 restored hand-edited files with one, and a
 *  device that holds one must be able to read its own files. Not everything works: an id read back
 *  from a text (picked in a form, the list of deletions) is "5" there, and matches no record 5. The
 *  ids of transactions and holding events are read as text everywhere: a number leaves a blank page. */
const NUMBER_ID_WORKS = new Set<string>([Collections.people, Collections.accounts, Collections.categories, Collections.holdings]);

/** The version as a number the app can count on from, or undefined when there is none. Hand-edited
 *  files may hold it as text. A device that had lost count (BUG-29) wrote `null`, which is how JSON
 *  writes "not a number", or a number no one can count on from. The records in such a file are
 *  whole, so it is read, as version 0, like its label in the folder. */
function versionIn(v: unknown): number | undefined {
  const n = v === null ? 0 : typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n !== "number" || Number.isNaN(n) ? undefined : (countable(n) ?? 0);
}

/** `raw` (parsed JSON) as a document, with a version that can be counted from and only collections
 *  this app knows. Throws `UnusableFileError` when it can't be used. Collections and fields older
 *  files don't have, and fields this app doesn't know, are fine. */
export function readDocument(raw: unknown, from: "backup" | "snapshot"): SnapshotDoc {
  const says = UNUSABLE[from];
  if (!isRecord(raw) || !isRecord(raw.data)) throw new UnusableFileError(says.records);
  // Before the rest: a newer version may have changed that too, and updating is what helps then.
  if (Number(raw.schemaVersion) > KNOWN_DOC_VERSION) throw new UnusableFileError(says.newer);
  const version = versionIn(raw.version);
  if (version === undefined) throw new UnusableFileError(says.version);
  const data: SnapshotDoc["data"] = {};
  for (const [name, rows] of Object.entries(raw.data)) {
    if (!KNOWN.has(name)) {
      if (Array.isArray(rows) && rows.length === 0) continue;
      throw new UnusableFileError(says.newer);
    }
    if (!Array.isArray(rows)) throw new UnusableFileError(says.records);
    const ids = new Set<unknown>();
    for (const row of rows as unknown[]) {
      const id = isRecord(row) ? row.id : undefined;
      const works = typeof id === "string" || (Number.isFinite(id) && NUMBER_ID_WORKS.has(name));
      if (!works || ids.has(id) || (name === Collections.recurring && !isWholeRule(row))) throw new UnusableFileError(says.records); // 5 and "5" are two ids, as in the browser
      ids.add(id);
    }
    data[name] = rows as Entity[];
  }
  return { ...raw, version, data } as SnapshotDoc;
}
