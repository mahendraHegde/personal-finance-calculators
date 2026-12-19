// Pure helpers for telling one release of the app from another (backlog B14 and B23). Used by the
// build (vite.config.ts) and by the page, so both sides agree on the format.

/** The line in public/sw.js that the build replaces with the build it belongs to. */
export const SERVICE_WORKER_BUILD_LINE = 'const BUILD = "dev";';

/** `source` (public/sw.js) with its build line set to `build`. Throws when the line is missing:
 *  without it every release's worker would be the same file, and no open page would ever hear
 *  of a new release. */
export function stampServiceWorker(source: string, build: string): string {
  if (!source.includes(SERVICE_WORKER_BUILD_LINE)) {
    throw new Error(`public/sw.js has no ${SERVICE_WORKER_BUILD_LINE} line for the build to fill in`);
  }
  return source.replace(SERVICE_WORKER_BUILD_LINE, `const BUILD = ${JSON.stringify(build)};`);
}

/** The version part of a build ("1.2.0" from "1.2.0+2026-12-20T09:15:00.000Z"). */
export function versionOfBuild(build: string): string {
  const plus = build.indexOf("+");
  return plus === -1 ? build : build.slice(0, plus);
}

/** When a build was made, as `toISOString` writes it ("2026-12-20T09:15:00.000Z"); "" when the
 *  build doesn't say, in that form. Times in this one form compare as text. */
export function timeOfBuild(build: string): string {
  const time = build.slice(build.indexOf("+") + 1);
  return build.includes("+") && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time) ? time : "";
}

/** The page's own release: its version and when it was built (null for a development copy). */
export interface PageBuild {
  version: string;
  builtAt: string | null;
}

/** The version to offer a page, when a service worker's build names another release made after
 *  the page's own build; else null. Each deploy builds afresh, so the release that has taken over
 *  is always the later build, a rollback to an older version included. An earlier build is an
 *  older worker still in charge while a newer page loads, and is never offered. A build of the
 *  page's own version (the same release built again) is not another release, anything that isn't
 *  a build string is ignored, and a development page never asks. */
export function otherRelease(workerBuild: unknown, page: PageBuild): string | null {
  if (page.version === "dev" || page.builtAt === null || typeof workerBuild !== "string") return null;
  const version = versionOfBuild(workerBuild);
  if (version === "" || version === "dev" || version === page.version) return null;
  return timeOfBuild(workerBuild) > page.builtAt ? version : null;
}

/** How a version is shown: "v1.2.0", or "dev" for a development server. */
export function versionLabel(version: string): string {
  return version === "dev" ? "dev" : `v${version}`;
}
