// A write to this device's storage that failed, wherever it was asked for (BUG-33). Most windows wait
// for their save and say why it failed, with everything typed still there. This is the net under
// the rest: a button that saves at once with no window to say it in, a save in the background, or a
// place somebody forgets. The store marks the error of every write that didn't go through, and
// `watchFailedWrites` hears of the ones nobody dealt with, so the app can always say it.

/** The errors of writes that failed. An error keeps being the same object, so whoever checks its
 *  kind still can. */
const failed = new WeakSet<object>();

const NO_REASON = "Your browser didn't say why. Close other tabs of this app, reload the page and try again.";

/** The error of a write that failed, marked as one. */
export function failedWrite(e: unknown): object {
  const error = typeof e === "object" && e !== null ? e : new Error(e === undefined || e === null || String(e).trim() === "" ? NO_REASON : String(e));
  failed.add(error);
  return error;
}

/** Is this the error of a write that didn't go through? */
export const isFailedWrite = (e: unknown): boolean => typeof e === "object" && e !== null && failed.has(e);

/** The words of an error, never empty and never "null". */
export function errorWords(e: unknown): string {
  if (e instanceof Error || (typeof DOMException !== "undefined" && e instanceof DOMException)) {
    if (e.name === "InvalidStateError") return "This page lost its connection to the app's data, usually because the app was updated in another tab. Copy anything you typed, then reload the page.";
    if (e.message.trim() !== "") return e.message;
    return NO_REASON;
  }
  const text = typeof e === "string" ? e.trim() : "";
  return text !== "" ? text : NO_REASON;
}

/** One failed write to tell about: its error, and what it was, for a save the app does by itself. */
export interface FailedWrite {
  error: unknown;
  what?: string;
}

const listeners = new Set<(f: FailedWrite) => void>();

/** Tell about a write that failed, for a place that has nowhere to say it. Anything else that failed
 *  (a rate that couldn't be read from the internet) isn't one, and stays quiet. */
export function reportFailedWrite(error: unknown, what?: string): void {
  if (isFailedWrite(error)) for (const cb of listeners) cb({ error, what });
}

/** Hear of every failed write that was reported or that nobody dealt with. Returns how to stop. */
export function watchFailedWrites(cb: (f: FailedWrite) => void): () => void {
  const unhandled = (e: PromiseRejectionEvent): void => {
    if (isFailedWrite(e.reason)) cb({ error: e.reason });
  };
  listeners.add(cb);
  window.addEventListener("unhandledrejection", unhandled);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("unhandledrejection", unhandled);
  };
}
