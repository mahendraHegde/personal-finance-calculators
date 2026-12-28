// A note outside the database that this browser holds the app's data (BUG-150). A browser can throw the
// database away by itself, after a crash for example, and the app then opens as if it was never used.
// With the note it says so, and shows the ways back. All the note tells is that there was data, and
// whether a Google Drive folder was connected. Where `localStorage` is off or full there is no note, and
// the app starts as it did before there was one.

import type { PortfolioState, PortfolioStore } from "./store";

const KEY = "pf-had-data-v1";

/** Numbers, so that a change never makes it longer: a storage that is full since still takes it. */
interface Note {
  drive: 0 | 1;
  /** The database was gone at a start, and the data isn't back yet. */
  lost: 0 | 1;
}

function read(): Note | null {
  try {
    const note = JSON.parse(globalThis.localStorage.getItem(KEY) ?? "null") as Partial<Note> | null;
    return note && { drive: note.drive ? 1 : 0, lost: note.lost ? 1 : 0 };
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

function write(note: Note | null): void {
  try {
    if (note) globalThis.localStorage.setItem(KEY, JSON.stringify(note));
    else globalThis.localStorage.removeItem(KEY);
  } catch {
    // Off or full.
  }
  for (const cb of listeners) cb();
}

/** The app starts on a new database. Before its first row is in it, so that no other tab takes it for
 *  one that was emptied. */
export function databaseIsNew(): void {
  const note = read();
  if (note) write({ ...note, lost: 1 });
}

const hasData = (s: PortfolioState): boolean =>
  [s.people, s.accounts, s.categories, s.transactions, s.holdings, s.holdingEvents].some((rows) => rows.length > 0);

/** Keep the note true: written once there is data, taken away when the app sees the last of it go. Only
 *  when something changed here: a page that still shows what is gone elsewhere doesn't bring it back.
 *  Returns how to stop. */
export function followData(store: PortfolioStore): () => void {
  let last = "";
  const follow = (): void => {
    const s = store.getState();
    const [has, drive] = [hasData(s), s.settings.drive?.folderId !== undefined];
    if (last === `${has} ${drive}`) return;
    last = `${has} ${drive}`;
    if (has) write({ drive: drive ? 1 : 0, lost: 0 });
    else if (!read()?.lost) write(null);
  };
  follow();
  return store.subscribe(follow);
}

/** The person starts anew without what was lost. */
export const startNew = (): void => write(null);

/** Is this app empty because the browser lost its data, and was that in Google Drive too? Not on a page
 *  from before the loss that still has it (BUG-140). */
export function lostHere(s: PortfolioState): "in-drive" | "here-only" | undefined {
  const note = hasData(s) ? null : read();
  return note?.lost ? (note.drive ? "in-drive" : "here-only") : undefined;
}

/** Hear of every change of `lostHere`, also in another tab. Returns how to stop. */
export function watchLost(cb: () => void): () => void {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}
