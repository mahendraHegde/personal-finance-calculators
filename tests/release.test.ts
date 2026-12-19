// Tests for telling one release of the app from another (backlog B14 and B23): the build writing
// its version into the service worker, the new worker telling open pages, a page hearing of
// another release once and offering it, how often an open page asks for one, and the app version
// each sync file records.

import { readFileSync } from "node:fs";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { forgetReadyVersion, noteWorkerMessage, readyVersion, shouldCheckForUpdate, subscribeReadyVersion, UPDATE_CHECK_GAP_MS, watchForUpdates } from "../src/lib/app-update";
import type { TokenSource } from "../src/lib/google/drive-auth";
import { DriveSyncProvider } from "../src/lib/google/drive-provider";
import { otherRelease, SERVICE_WORKER_BUILD_LINE, stampServiceWorker, timeOfBuild, versionLabel, versionOfBuild } from "../src/lib/release";
import { SyncEngine } from "../src/lib/sync/engine";
import type { Codec } from "../src/lib/sync/types";
import { APP_BUILT_AT, APP_VERSION, APP_VERSION_LABEL } from "../src/version";
import { API_KEY, device, pretendGoogle } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

const worker = readFileSync("public/sw.js", "utf8");
const BUILD_1 = "1.0.0+2026-12-20T09:15:00.000Z";
/** A page of release 1.0.0, from the build BUILD_1. */
const PAGE_1 = { version: "1.0.0", builtAt: "2026-12-20T09:15:00.000Z" };
const DEV_PAGE = { version: "dev", builtAt: null };

section("[release] the build writes its version into the service worker");
{
  ok(worker.split(SERVICE_WORKER_BUILD_LINE).length === 2, "public/sw.js has the line the build fills in, once");
  const stamped = stampServiceWorker(worker, BUILD_1);
  ok(stamped.includes(`const BUILD = "${BUILD_1}";`), "the stamped worker names its build");
  ok(!stamped.includes(SERVICE_WORKER_BUILD_LINE), "…and no longer says dev");
  eq(stamped.replace(`const BUILD = "${BUILD_1}";`, SERVICE_WORKER_BUILD_LINE), worker, "nothing else in the worker changes");
  ok(stampServiceWorker(worker, "1.0.1+2026-12-21T10:00:00.000Z") !== stamped, "two releases give two different workers: that is how the browser notices a release");
  ok(stampServiceWorker(worker, 'a"b').includes('const BUILD = "a\\"b";'), "the build is written as a JavaScript string, whatever it holds");
  let refused = "";
  try {
    stampServiceWorker("self.addEventListener('fetch', () => {});", BUILD_1);
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  ok(/no const BUILD/.test(refused), `a worker without the line stops the build rather than ship one no page hears of: "${refused}"`);
  ok(worker.includes('const CACHE = "pf-shell-v1";'), "the cache name is the same in every release, so a page left open on an older one still finds its files");
}

section("[release] the new worker tells every open page which build serves it, once it has taken over, and any page that asks");
{
  type Listener = (event: { waitUntil: (p: Promise<unknown>) => void }) => void;
  const listeners = new Map<string, Listener>();
  const steps: string[] = [];
  const pages = [1, 2].map((n) => ({ sent: [] as unknown[], postMessage(m: unknown) { this.sent.push(m); steps.push(`told page ${n}`); } }));
  const self = {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    location: { origin: "https://example.test" },
    skipWaiting: async () => {},
    clients: {
      claim: async () => void steps.push("claimed"),
      matchAll: async (o: { type?: string }) => (o.type === "window" ? pages : []),
    },
  };
  const caches = { keys: async () => ["pf-shell-v1", "old"], delete: async (k: string) => void steps.push(`deleted ${k}`) };
  new Function("self", "caches", "fetch", stampServiceWorker(worker, BUILD_1))(self, caches, async () => new Response(""));
  let work: Promise<unknown> = Promise.resolve();
  listeners.get("activate")!({ waitUntil: (p) => (work = p) });
  await work;
  eq(steps.join(", "), "deleted old, claimed, told page 1, told page 2", "it takes over the pages first, then tells each of them");
  eq(JSON.stringify(pages[0].sent), JSON.stringify([{ type: "app-build", build: BUILD_1 }]), "the message names the build");
  const ask = listeners.get("message") as unknown as (event: { data: unknown; source: unknown }) => void;
  const asker = { sent: [] as unknown[], postMessage(m: unknown) { this.sent.push(m); } };
  ask({ data: { type: "which-build" }, source: asker });
  eq(JSON.stringify(asker.sent), JSON.stringify([{ type: "app-build", build: BUILD_1 }]), "a page that asks which build serves it is told, and only that page");
  for (const other of [{ type: "other" }, null, "which-build"]) ask({ data: other, source: asker });
  ask({ data: { type: "which-build" }, source: null });
  eq(asker.sent.length, 1, "any other message, or one with nobody to answer, gets no answer");
}

section("[release] which release a worker's build names");
{
  eq(versionOfBuild(BUILD_1), "1.0.0", "the version is the part before +");
  eq(versionOfBuild("dev"), "dev", "a development worker's build is just dev");
  eq(timeOfBuild(BUILD_1), "2026-12-20T09:15:00.000Z", "the build time is the part after +");
  for (const odd of ["dev", "1.0.0", "1.0.0+", "1.0.0+yesterday", "1.0.0+2026-12-20", "1.0.0+2026-12-20T09:15:00Z"]) {
    eq(timeOfBuild(odd), "", `a build time not written as the build writes it is no time (${JSON.stringify(odd)})`);
  }
  eq(otherRelease("1.1.0+2026-12-21T10:00:00.000Z", PAGE_1), "1.1.0", "a newer release is another release");
  eq(otherRelease("0.9.0+2026-12-21T10:00:00.000Z", PAGE_1), "0.9.0", "so is an older one put back (a rollback): the page should move to it too");
  eq(otherRelease("1.0.0+2026-12-21T10:00:00.000Z", PAGE_1), null, "the same version built again (the deploy run again) is not another release");
  eq(otherRelease("dev", PAGE_1), null, "a development worker is never offered");
  eq(otherRelease("+2026-12-21", PAGE_1), null, "a build with no version is ignored");
  for (const junk of [undefined, null, 42, {}, ["1.1.0"]]) eq(otherRelease(junk, PAGE_1), null, `a build that isn't text is ignored (${JSON.stringify(junk)})`);
  eq(otherRelease("1.1.0+2026-12-21T10:00:00.000Z", DEV_PAGE), null, "a development page never offers a release");
  const PAGE_101 = { version: "1.0.1", builtAt: "2026-12-21T10:00:00.000Z" };
  eq(otherRelease(BUILD_1, PAGE_101), null, "a build made before the page's own (the old worker still in charge while a new page loads) is never offered");
  eq(otherRelease("1.0.0+2026-12-21T10:00:00.000Z", PAGE_101), null, "nor one made at the same moment");
  eq(otherRelease("1.0.0+2026-12-22T10:00:00.000Z", PAGE_101), "1.0.0", "an older version built later (the deploy run on an older tag: a rollback) is offered");
  eq(otherRelease("1.1.0+yesterday", PAGE_1), null, "a build whose time can't be read is ignored");
  eq(otherRelease("1.1.0+2026-12-21T10:00:00.000Z", { version: "1.0.0", builtAt: null }), null, "a page that doesn't know when it was built never offers");
  eq(versionLabel("1.2.0"), "v1.2.0", "a release is shown as v1.2.0");
  eq(versionLabel("dev"), "dev", "a development copy as dev");
  eq(`${APP_VERSION} ${APP_VERSION_LABEL} ${String(APP_BUILT_AT)}`, "dev dev null", "outside a release build (here, the tests) the app is dev, with no build time");
}

section("[release] a page hears of another release once, and only from the worker's message");
{
  forgetReadyVersion();
  let told = 0;
  const stop = subscribeReadyVersion(() => told++);
  noteWorkerMessage({ type: "app-build", build: BUILD_1 }, PAGE_1);
  eq(readyVersion(), null, "its own release: nothing to offer");
  for (const junk of [null, undefined, "app-build", 7, [], { type: "other", build: "1.1.0+t" }, { type: "app-build" }, { build: "1.1.0+t" }]) {
    noteWorkerMessage(junk, PAGE_1);
  }
  eq(readyVersion(), null, "any other message is ignored");
  eq(told, 0, "…and nobody is told");
  noteWorkerMessage({ type: "app-build", build: "1.1.0+2026-12-21T10:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), "1.1.0", "another release is ready");
  eq(told, 1, "the screen is told");
  noteWorkerMessage({ type: "app-build", build: "1.1.0+2026-12-21T11:00:00.000Z" }, PAGE_1);
  eq(told, 1, "the same version again (another tab's worker, a rerun) tells nobody twice");
  noteWorkerMessage({ type: "app-build", build: "1.2.0+2026-12-22T10:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), "1.2.0", "a later release replaces it");
  eq(told, 2, "…and the screen hears of it");
  noteWorkerMessage({ type: "app-build", build: "1.0.0+2026-12-22T11:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), null, "the page's own version put back (a bad release rolled back): nothing is offered any more");
  eq(told, 3, "…and the screen hears of that too");
  noteWorkerMessage({ type: "app-build", build: "1.0.0+2026-12-22T12:00:00.000Z" }, PAGE_1);
  eq(told, 3, "being told its own version again changes nothing");
  noteWorkerMessage({ type: "app-build", build: "1.2.0+2026-12-22T10:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), null, "a late answer from the build that was taken back doesn't offer it again");
  noteWorkerMessage({ type: "app-build", build: "0.9.0+2026-12-19T10:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), null, "the old worker answering a newer page (a release just opened, its worker not yet in charge): nothing is offered");
  eq(told, 3, "…and nobody is told");
  noteWorkerMessage({ type: "app-build", build: "1.2.0+2026-12-23T10:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), "1.2.0", "the release published again (built again, so later) is offered again");
  noteWorkerMessage({ type: "app-build", build: BUILD_1 }, PAGE_1);
  eq(readyVersion(), "1.2.0", "the old worker's answer arriving after the new worker's message (the page's own, earlier build) doesn't take the offer back");
  noteWorkerMessage({ type: "app-build", build: "1.1.0+2026-12-21T10:00:00.000Z" }, PAGE_1);
  eq(readyVersion(), "1.2.0", "nor does any build older than the one offered");
  eq(told, 4, "…and nobody is told of either");
  stop();
  noteWorkerMessage({ type: "app-build", build: "1.3.0+2026-12-23T10:00:00.000Z" }, PAGE_1);
  eq(told, 4, "a screen that stopped listening isn't told");
  forgetReadyVersion();
  noteWorkerMessage({ type: "app-build", build: "1.1.0+2026-12-21T10:00:00.000Z" }, DEV_PAGE);
  eq(readyVersion(), null, "a development page never offers a release");
}

section("[release] an open page asks for a new release when back in view, at most every ten minutes");
{
  eq(UPDATE_CHECK_GAP_MS, 10 * 60 * 1000, "the gap is ten minutes");
  const t0 = Date.parse("2026-12-20T09:00:00Z");
  ok(shouldCheckForUpdate(true, t0 + UPDATE_CHECK_GAP_MS, t0), "in view, ten minutes on: ask");
  ok(!shouldCheckForUpdate(true, t0 + UPDATE_CHECK_GAP_MS - 1, t0), "in view, sooner: don't");
  ok(!shouldCheckForUpdate(false, t0 + 5 * UPDATE_CHECK_GAP_MS, t0), "out of view: never");
}

section("[release] the page's wiring: register the worker after load, hear it, and check on return");
{
  forgetReadyVersion();
  const on = new Map<string, () => void>();
  const listen = (where: string) => (type: string, fn: () => void) => on.set(`${where}:${type}`, fn);
  const registered: string[] = [];
  let checks = 0;
  let onMessage: ((e: { data: unknown }) => void) | null = null;
  const asked: unknown[] = [];
  const workers = {
    controller: { postMessage: (m: unknown) => void asked.push(m) } as { postMessage: (m: unknown) => void } | null,
    addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
      if (type === "message") onMessage = fn;
    },
    register: async (url: string) => void registered.push(url),
    getRegistration: async () => ({ update: async () => void checks++ }),
  };
  const page = { visibilityState: "visible", addEventListener: listen("document") };
  const realNow = Date.now;
  let now = Date.parse("2026-12-20T09:00:00Z");
  Date.now = () => now;
  const put = (name: string, value: unknown): void => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const saved = ["navigator", "window", "document"].map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  try {
    put("navigator", { serviceWorker: workers });
    put("window", { addEventListener: listen("window") });
    put("document", page);
    watchForUpdates(PAGE_1, "/personal-finance-calculators/");
    eq(registered.length, 0, "nothing is registered before the page has loaded");
    eq(JSON.stringify(asked), JSON.stringify([{ type: "which-build" }]), "a page that starts under a worker asks it which build serves it");
    on.get("window:load")!();
    await new Promise((r) => setTimeout(r, 0));
    eq(registered.join(), "/personal-finance-calculators/sw.js", "after load, the worker at the site's path");
    onMessage!({ data: { type: "app-build", build: "1.1.0+2026-12-21T10:00:00.000Z" } });
    eq(readyVersion(), "1.1.0", "a message from the worker naming another release is heard");
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    now += 60_000;
    on.get("document:visibilitychange")!();
    await settle();
    eq(checks, 0, "back in view a minute after opening: no check (opening the page was one)");
    now += UPDATE_CHECK_GAP_MS;
    page.visibilityState = "hidden";
    on.get("document:visibilitychange")!();
    await settle();
    eq(checks, 0, "going out of view: no check");
    page.visibilityState = "visible";
    on.get("document:visibilitychange")!();
    await settle();
    eq(checks, 1, "back in view later on: one check");
    on.get("window:focus")!();
    await settle();
    eq(checks, 1, "the focus that comes with it: no second check");
    now += UPDATE_CHECK_GAP_MS;
    on.get("window:focus")!();
    await settle();
    eq(checks, 2, "focus ten minutes later: another");
    workers.controller = null;
    watchForUpdates(PAGE_1, "/");
    eq(asked.length, 1, "with no worker yet (a first visit) there is nobody to ask, and nothing fails");
    put("navigator", {});
    on.clear();
    watchForUpdates(PAGE_1, "/");
    eq(on.size, 0, "a browser without service workers: nothing is set up, and nothing fails");
  } finally {
    Date.now = realNow;
    for (const [name, d] of saved) {
      if (d) Object.defineProperty(globalThis, name, d);
      else delete (globalThis as Record<string, unknown>)[name];
    }
    forgetReadyVersion();
  }
}

section("[sync] each file records the app version that wrote it; an older file has none");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  google.open("F1", a);
  const token = google.token(a);
  const auth: TokenSource = { getToken: async () => token, invalidate: () => {} };
  const drive = new DriveSyncProvider(auth, "F1");
  const json: Codec<{ version: number }> = {
    encode: async (d) => new TextEncoder().encode(JSON.stringify(d)),
    decode: async (b) => JSON.parse(new TextDecoder().decode(b)) as { version: number },
  };
  const engine = (appVersion?: string): SyncEngine<{ version: number }> =>
    new SyncEngine({ provider: drive, codec: json, versionOf: (d) => d.version, author: "Ravi", deviceId: "phone", schemaVersion: SCHEMA.version, ...(appVersion === undefined ? {} : { appVersion }) });
  const phone = engine("1.0.0");
  const made = await phone.push({ version: 1 }, "2026-12-20T09:00:00.000Z", "2026-12-20T09:00:00.000Z");
  eq(made.appVersion, "1.0.0", "a new file records the version");
  eq(google.files("F1", "portfolio")[0].appProperties.appVersion, "1.0.0", "…as a property of the file in Drive");
  const later = engine("1.1.0");
  later.setSessionFileId(made.id);
  await later.push({ version: 2 }, "2026-12-20T09:00:00.000Z", "2026-12-20T09:05:00.000Z");
  eq(google.files("F1", "portfolio")[0].appProperties.appVersion, "1.1.0", "a save into the same file records the version that saved it last");
  const quiet = engine();
  await quiet.push({ version: 3 }, "2026-12-20T10:00:00.000Z", "2026-12-20T10:00:00.000Z");
  const ofVersion3 = google.files("F1", "portfolio").find((f) => f.appProperties.version === "3")!;
  ok(!("appVersion" in ofVersion3.appProperties), "an engine not told a version writes none (as before)");
  const older = (name: string, appVersion?: string) =>
    google.drop("F1", {
      name,
      appProperties: { pfApp: "portfolio", version: "4", author: "Ravi", deviceId: "laptop", savedAt: "2026-12-01T09:00:00.000Z", schemaVersion: String(SCHEMA.version), ...(appVersion === undefined ? {} : { appVersion }) },
      body: new TextEncoder().encode(JSON.stringify({ version: 4 })),
    });
  const before = older("from-before-1.0.0");
  const junk = ["1.0", "v1.0.0", "1.0.0-beta", "99999.0.0", "<b>1.0.0</b>", "1.0.0 "].map((v) => [v, older(`junk ${v}`, v).id] as const);
  const devFile = older("dev copy", "dev");
  const listed = new Map((await drive.list()).map((m) => [m.id, m]));
  eq(listed.get(made.id)?.appVersion, "1.1.0", "the listing reads the version back");
  ok(listed.has(before.id) && !("appVersion" in listed.get(before.id)!), "a file from before 1.0.0 is listed as before, with no version");
  eq(listed.get(before.id)?.version, 4, "…and the rest of it reads as it always did");
  for (const [v, id] of junk) ok(listed.has(id) && listed.get(id)!.appVersion === undefined, `a property that isn't a version this app writes reads as unknown (${JSON.stringify(v)})`);
  eq(listed.get(devFile.id)?.appVersion, "dev", "a development copy's files say dev");
}

section("[sync] the app's own sync records its version on every file it writes");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F1", "Family", a);
  const phone = await device(google);
  phone.window.signsIn(a);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  await phone.sync.setupVault("the family password");
  await phone.sync.startupCheck();
  await phone.store.savePerson({ id: "p1", name: "Ravi" });
  await phone.sync.syncNow();
  const files = google.files("F1", "portfolio");
  ok(files.length > 0, "the device published");
  ok(files.every((f) => f.appProperties.appVersion === APP_VERSION), `each file it wrote names this copy's version (${APP_VERSION} here)`);
}

done();
