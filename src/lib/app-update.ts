// A page left open across a release hears that the release has taken over, and offers a reload
// (backlog B14). It never reloads by itself: a form may be open, or a change being typed.
//
// How a release is noticed: each release's service worker is a different file (the build writes
// its version into public/sw.js), so the browser installs it when it next checks, and the new
// worker tells every open page which build now serves it. A page that starts under a worker asks
// it the same, so a page the browser loaded from an older copy (its cache, or offline) hears of
// the release that has taken over too; a new page that loads while the old worker is still in
// charge hears of an earlier build, which is never offered. The browser checks on every page load;
// an open page asks it to check again when the app comes back into view, at most once every ten
// minutes. That is one small request to the app's own site, and none while the app stays out of
// view.

import { useSyncExternalStore } from "react";
import { otherRelease, timeOfBuild, versionOfBuild, type PageBuild } from "./release";

/** At most one check for a new release in this long, made when the app comes back into view. */
export const UPDATE_CHECK_GAP_MS = 10 * 60 * 1000;

let ready: string | null = null;
/** When the build that last changed `ready` was made: a message from that build or an earlier one
 *  (an old worker answering late) can't change it again. */
let readyFrom = "";
const listeners = new Set<() => void>();

/** The version that has taken over from this page's, once its service worker has said so. */
export function readyVersion(): string | null {
  return ready;
}

/** Be told when `readyVersion` changes. Returns the way to stop. */
export function subscribeReadyVersion(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The version that has taken over from this page's, or null, for a screen to show. */
export function useReadyVersion(): string | null {
  return useSyncExternalStore(subscribeReadyVersion, readyVersion, () => null);
}

/** Take in a message from the service worker: `{ type: "app-build", build }`, the build that serves
 *  the app. Another release built after the page's own is offered (`otherRelease`); the page's own
 *  release, built later than the offer, takes the offer back (a release rolled back to this one).
 *  Anything else is ignored, and so is any build no later than the one behind the last change. */
export function noteWorkerMessage(data: unknown, page: PageBuild): void {
  if (typeof data !== "object" || data === null) return;
  const { type, build } = data as { type?: unknown; build?: unknown };
  if (type !== "app-build" || typeof build !== "string") return;
  const time = timeOfBuild(build);
  if (time <= readyFrom) return;
  const ownRelease = versionOfBuild(build) === page.version;
  const version = ownRelease ? null : otherRelease(build, page);
  if ((version === null && !ownRelease) || version === ready) return;
  ready = version;
  readyFrom = time;
  for (const listener of listeners) listener();
}

/** Forget a ready version (for tests: a reload starts without one in the app). */
export function forgetReadyVersion(): void {
  ready = null;
  readyFrom = "";
}

/** Whether to ask the browser to look for a new release now. */
export function shouldCheckForUpdate(visible: boolean, now: number, lastCheck: number): boolean {
  return visible && now - lastCheck >= UPDATE_CHECK_GAP_MS;
}

/** Register the service worker and listen for releases. For a release build only: `page` is this
 *  page's release and `base` the site's path. */
export function watchForUpdates(page: PageBuild, base: string): void {
  if (!("serviceWorker" in navigator)) return;
  const workers = navigator.serviceWorker;
  workers.addEventListener("message", (e) => noteWorkerMessage(e.data, page));
  // Which build serves this page now? A worker from before 1.0.0 doesn't answer.
  workers.controller?.postMessage({ type: "which-build" });
  window.addEventListener("load", () => {
    void workers.register(`${base}sw.js`).catch(() => {});
  });
  // The page load itself made the browser check, so the first return to view within ten minutes
  // doesn't ask again.
  let lastCheck = Date.now();
  const check = (): void => {
    if (!shouldCheckForUpdate(document.visibilityState === "visible", Date.now(), lastCheck)) return;
    lastCheck = Date.now();
    void workers
      .getRegistration()
      .then((r) => r?.update())
      .catch(() => {});
  };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
}

/** Load the new release, on the person's tap. */
export function reloadForNewVersion(): void {
  window.location.reload();
}
