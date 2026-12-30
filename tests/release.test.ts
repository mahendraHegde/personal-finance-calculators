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
  const caches = { keys: async () => ["pf-shell-v1", "pf-old", "other-app"], delete: async (k: string) => void steps.push(`deleted ${k}`) };
  new Function("self", "caches", "fetch", stampServiceWorker(worker, BUILD_1))(self, caches, async () => new Response(""));
  let work: Promise<unknown> = Promise.resolve();
  listeners.get("activate")!({ waitUntil: (p) => (work = p) });
  await work;
  eq(steps.join(", "), "deleted pf-old, claimed, told page 1, told page 2", "it takes over the pages first, then tells each of them, and leaves what another app on the same website keeps alone");
  eq(JSON.stringify(pages[0].sent), JSON.stringify([{ type: "app-build", build: BUILD_1 }]), "the message names the build");
  const ask = listeners.get("message") as unknown as (event: { data: unknown; source: unknown }) => void;
  const asker = { sent: [] as unknown[], postMessage(m: unknown) { this.sent.push(m); } };
  ask({ data: { type: "which-build" }, source: asker });
  eq(JSON.stringify(asker.sent), JSON.stringify([{ type: "app-build", build: BUILD_1 }]), "a page that asks which build serves it is told, and only that page");
  for (const other of [{ type: "other" }, null, "which-build"]) ask({ data: other, source: asker });
  ask({ data: { type: "which-build" }, source: null });
  eq(asker.sent.length, 1, "any other message, or one with nobody to answer, gets no answer");
}

/** A file: its text, or the number of a failed answer, or an answer with a status and a text of its own.
 *  The type is the one its name asks for, also of an error, unless one is given ("" for none). A text
 *  that starts with "cut:" breaks off before its end. */
type Answer = { status: number; text: string; type?: string };
type SiteFile = string | number | Answer;
/** What a website in trouble can send for everything, with a status that says all is well. */
const APOLOGY: Answer = { status: 200, text: "<h1>We'll be back soon</h1>", type: "text/html; charset=utf-8" };
const TYPES: Record<string, string> = { js: "text/javascript; charset=utf-8", css: "text/css", svg: "image/svg+xml", "/": "text/html" };
/** Does a browser take this answer for the page, or for a script or a style that it names? Tried in
 *  Chrome: a script needs a script's type, a style and a page must not have the type of something else. */
const taken = (name: string, res: Response): boolean => (name.endsWith(".js") ? /javascript/i : name.endsWith(".css") ? /css|^$/i : /text\/html|^$/i).test(res.headers.get("Content-Type") ?? "");
/** The worker of public/sw.js on a device, with the files it has kept and a website of the test's own. */
function pretendDevice(kept: Record<string, SiteFile> = {}) {
  const AT = "https://example.test/app/";
  const answerOf = (f: SiteFile, name: string): Answer => ({ type: TYPES[/\w*\/?$/.exec(name)![0]], ...(typeof f === "number" ? { status: f, text: `error ${f}` } : typeof f === "string" ? { status: 200, text: f } : f) });
  const made = ({ status, text, type }: Answer): Response => {
    const res = new Response(text, { status, headers: type ? { "Content-Type": type } : {} });
    if (!type) res.headers.delete("Content-Type"); // a text gets one by itself
    return res;
  };
  const files = new Map(Object.entries(kept).map(([k, v]) => [new URL(k, AT).href, answerOf(v, k)]));
  const d = {
    site: {} as Record<string, SiteFile>,
    offline: false,
    /** The website doesn't get on with this file until `getsOn` is called. */
    stalls: "",
    /** The error with which the disk refuses another file. */
    disk: "",
    /** Called with each address asked for, before the website answers. */
    onRequest: (() => {}) as (path: string) => void,
    requests: [] as string[],
    writes: [] as string[],
    tookOver: false,
    kept: files,
    /** What the worker has set a time for, and has to wait for in this test: no real time goes by. */
    timers: [] as { ms: number; then: () => void }[],
  };
  const url = (r: string | { url: string }): string => new URL(typeof r === "string" ? r : r.url, AT).href;
  /** Good answers that the browser itself holds on to for ten minutes, also without a connection. Then it
   *  asks whether they have changed, and when not goes on with what it has, its type too, as Chrome does. */
  const browserHas = new Map<string, Answer & { old?: boolean }>();
  let getsOn = (): void => {};
  const stalled = new Promise<void>((yes) => (getsOn = yes));
  const pretendFetch = async (r: string | { url: string }, how: { cache?: string } = {}): Promise<Response> => {
    const path = url(r).slice(AT.length) || "./";
    const held = browserHas.get(path);
    if (held && !held.old && !how.cache) return made(held);
    d.onRequest(path);
    if (d.offline) throw new TypeError("Failed to fetch");
    d.requests.push(path);
    if (d.stalls === path) await stalled;
    let answer = answerOf(d.site[path] ?? 404, path);
    if (answer.status === 200 && answer.text === held?.text && how.cache !== "reload") answer = { ...held, old: false } as Answer;
    const file = answer.text;
    if (!file.startsWith("cut:")) {
      if (answer.status === 200) browserHas.set(path, answer);
      return made(answer);
    }
    let sent = false;
    return new Response(
      new ReadableStream({
        async pull(c) {
          // Later than anything that needs no waiting: the browser learns of it last.
          if (sent) await new Promise((done) => setTimeout(done, 1));
          if (sent) c.error(new TypeError("network error"));
          else c.enqueue(new TextEncoder().encode(file.slice(4)));
          sent = true;
        },
      }),
      { headers: { "Content-Type": answer.type ?? "" } },
    );
  };
  const cache = {
    match: async (r: string | { url: string }) => {
      const f = files.get(url(r));
      return f && made(f);
    },
    put: async (r: string | { url: string }, res: Response) => {
      const text = await res.text().catch(() => {
        throw new DOMException("Cache.put() encountered a network error", "NetworkError"); // as Chrome says it
      });
      if (d.disk) throw new DOMException("Nothing can be stored", d.disk);
      if (url(r) !== AT) await new Promise((done) => setTimeout(done, 1)); // a script is much bigger than the page
      files.set(url(r), { status: res.status, text, type: res.headers.get("Content-Type") ?? undefined });
      d.writes.push(url(r).slice(AT.length) || "./");
    },
    add: (r: string) => cache.addAll([r]),
    addAll: async (all: string[]) => {
      const got = await Promise.all(all.map((r) => pretendFetch(r)));
      if (got.some((res) => !res.ok)) throw new TypeError("Request failed");
      await Promise.all(all.map((r, i) => cache.put(r, got[i])));
    },
  };
  const listeners = new Map<string, (event: unknown) => void>();
  const self = { addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn), location: { origin: "https://example.test" }, skipWaiting: async () => void (d.tookOver = true) };
  const setTimer = (then: (x: unknown) => void, ms: number, x: unknown): void => void d.timers.push({ ms, then: () => then(x) });
  new Function("self", "caches", "fetch", "setTimeout", worker)(self, { open: async () => cache, match: cache.match }, pretendFetch, setTimer);
  /** Long enough for what the worker does after it has answered. */
  const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 5));
  /** What the browser was told to wait for: when all of it is done, it may stop the worker. */
  const work: Promise<unknown>[] = [];
  const ask = async (path: string, mode: string): Promise<Response> => {
    let answer: Promise<Response | undefined> = Promise.resolve(undefined);
    listeners.get("fetch")!({ request: { method: "GET", url: url(path), mode }, respondWith: (p: Promise<Response>) => (answer = p), waitUntil: (p: Promise<unknown>) => work.push(p) });
    const res = await answer;
    if (!res) throw new TypeError("no answer");
    return res;
  };
  return Object.assign(d, {
    ask,
    settle,
    work,
    getsOn,
    /** So many milliseconds after an opening began. */
    timePasses: (ms: number) => d.timers.forEach((t) => t.ms <= ms && t.then()),
    tenMinutesLater: () => browserHas.forEach((held) => (held.old = true)),
    install: async (): Promise<void> => {
      let installed: Promise<unknown> = Promise.resolve();
      listeners.get("install")!({ waitUntil: (p: Promise<unknown>) => (installed = p) });
      await installed;
    },
    /** Open the app: which release shows, "empty" when a file of the page doesn't come, "its source" when
     *  the browser doesn't take it for a page, or the error. */
    open: async (address = "./"): Promise<string> => {
      let shows: string;
      try {
        const page = await ask(address, "navigate");
        const html = await page.text();
        const wants = [...html.matchAll(/(?:src|href)="\/app\/([^"]+)"/g)].map((m) => m[1]);
        const got = await Promise.all(wants.map((f) => ask(f, "cors").then((r) => (r.ok && taken(f, r) ? r.text() : "missing")).catch(() => "missing")));
        const release = /release \d/.exec(html)?.[0] ?? html;
        shows = !taken("./", page) ? "its source" : got.every((text) => text.includes(release)) ? release : "empty";
      } catch {
        shows = "no answer";
      }
      await settle();
      return shows;
    },
  });
}
const pageOf = (n: number): string => `<title>release ${n}</title><script src="/app/assets/index-${n}.js"></script><link href="/app/assets/index-${n}.css">`;
/** A whole release, as the website has it and as a device keeps it. */
const releaseOf = (n: number): Record<string, string> => ({ "./": pageOf(n), [`assets/index-${n}.js`]: `code of release ${n}`, [`assets/index-${n}.css`]: `look of release ${n}` });

section("[release] the offline copy is one whole release, whatever the website answers (BUG-142, BUG-153)");
{
  type Site = Record<string, SiteFile>;
  const without = (what: Site): Site => ({ ...releaseOf(2), ...what });
  /** Open release 2 on a device that has release 1, then without a connection, within the ten minutes
   *  for which the browser itself holds on to a page and later, then once all is well, and offline
   *  again. */
  const through = async (site: Site, before?: (d: ReturnType<typeof pretendDevice>) => void): Promise<string> => {
    const d = pretendDevice(releaseOf(1));
    d.site = site;
    before?.(d);
    const during = await d.open();
    d.offline = true;
    d.onRequest = () => {};
    const soon = await d.open();
    d.tenMinutesLater();
    const offline = await d.open();
    d.offline = false;
    d.site = releaseOf(2);
    const well = await d.open();
    d.tenMinutesLater();
    d.offline = true;
    return `${during} | ${soon} | ${offline} | ${well} | ${await d.open()}`;
  };
  eq(await through(releaseOf(2)), "release 2 | release 2 | release 2 | release 2 | release 2", "all is well: the new release, at once and offline");
  eq(await through({ "./": 503 }), "release 1 | release 1 | release 1 | release 2 | release 2", "503 for everything: the copy it has goes on opening");
  eq(await through({}), "release 1 | release 1 | release 1 | release 2 | release 2", "404 for everything: the same");
  for (const [what, file] of [["not found", 404], ["503", 503], ["cut off", "cut:code of rel"], ["an error page with a good status", APOLOGY]] as const) {
    eq(await through(without({ "assets/index-2.js": file })), "release 1 | release 1 | release 1 | release 2 | release 2", `the new page's script is ${what}: the release before, and the new one as soon as it is all there`);
    eq(await through(without({ "assets/index-2.css": file })), "release 1 | release 1 | release 1 | release 2 | release 2", `its style is ${what}: the same`);
  }
  // The page and its files as they should be, but one of them without its type or with another.
  const js = "assets/index-2.js", css = "assets/index-2.css";
  const typed = (name: string, type: string): Site => without({ [name]: { status: 200, text: releaseOf(2)[name], type } });
  for (const [name, type] of [[js, ""], [js, "text/plain"], [js, TYPES.css], [css, "text/plain"], [css, TYPES.js], ["./", "text/plain"], ["./", "application/xhtml+xml"], ["./", "application/octet-stream"]]) {
    eq(await through(typed(name, type)), "release 1 | release 1 | release 1 | release 2 | release 2", `${name} is there as ${type || "nothing in particular"}: the same`);
    const d = pretendDevice(releaseOf(1));
    d.site = typed(name, type);
    await d.open();
    d.site = releaseOf(2);
    eq(await d.open(), "release 2", "and the new one as soon as the website is well, though the browser holds on to the other answer");
  }
  for (const [name, type] of [["./", ""], ["./", "Text/HTML; charset=UTF-8"], [js, "Text/JavaScript"], [css, ""], [css, "Text/CSS"]]) {
    eq(await through(typed(name, type)), "release 2 | release 2 | release 2 | release 2 | release 2", `${name} is there as ${type || "nothing in particular"}: fine for a browser, the new release`);
  }
  eq(await through(without({ "./": `cut:${pageOf(2)}` })), "release 1 | release 1 | release 1 | release 2 | release 2", "the page itself is cut off: the same");
  eq(await through(releaseOf(2), (d) => (d.onRequest = (path) => (d.offline ||= path !== "./"))), "release 1 | release 1 | release 1 | release 2 | release 2", "the connection goes once the page is there: the same");
  eq(await through(without({ "./": APOLOGY })), `${APOLOGY.text} | ${APOLOGY.text} | release 1 | release 2 | release 2`, "a notice in place of the app, with a good status: shown, not kept");

  // A device that can't keep anything more must still get new releases.
  for (const trouble of ["QuotaExceededError", "UnknownError"]) {
    eq(await through(releaseOf(2), (d) => (d.disk = trouble)), "release 2 | release 2 | release 1 | release 2 | release 1", `nothing more can be stored (${trouble}): the new release opens, and the copy stays the one before`);
  }

  const down = pretendDevice(releaseOf(1));
  down.site = { "./": pageOf(2), [js]: 503, [css]: 404 };
  await down.open();
  eq(down.requests.filter((name) => name === js || name === css).sort().join(), `${css},${js}`, "a website in trouble is asked once for each file, not twice");
  // The style is there at once and can't be stored. That must not hide that the script fails later.
  for (const [what, file] of [["not found", 404], ["cut off", "cut:code of rel"]] as const) {
    const late = pretendDevice(releaseOf(1));
    late.disk = "QuotaExceededError";
    late.site = without({ [js]: file });
    late.stalls = js;
    const shows = late.open();
    await late.settle();
    late.getsOn();
    eq(await shows, "release 1", `no room, and the script is ${what} after a while: the release before`);
  }
  // The new worker comes when the website is well, and the browser still holds the page as plain text.
  const later = pretendDevice(releaseOf(1));
  later.site = typed("./", "text/plain");
  await later.open();
  later.site = releaseOf(2);
  await later.install();
  later.offline = true;
  later.tenMinutesLater();
  eq(await later.open(), "release 2", "a worker that installs after that has the new release, before the app is opened again");

  const crowded = pretendDevice(releaseOf(1));
  crowded.disk = "QuotaExceededError";
  crowded.site = typed("./", "text/plain");
  eq(await crowded.open(), "release 1", "no room, and the page as plain text: the release before");
  crowded.site = releaseOf(2);
  eq(await crowded.open(), "release 2", "the website is well: the new release, though the browser holds on to the plain text");

  // No opening waits for ever. Without another word from the website the release before opens after 5
  // seconds, and the new one goes on arriving behind it.
  const opening = (d: ReturnType<typeof pretendDevice>, stalls: string) => {
    d.site = releaseOf(2);
    d.stalls = stalls;
    let shows = "nothing yet";
    void d.ask("./", "navigate").then(async (r) => (shows = await r.text()));
    return async (ms: number): Promise<string> => {
      await d.settle();
      d.timePasses(ms);
      await d.settle();
      return shows;
    };
  };
  for (const stalls of ["./", "assets/index-2.js"]) {
    const slow = pretendDevice(releaseOf(1));
    const after = opening(slow, stalls);
    eq(await after(4999), "nothing yet", `${stalls} doesn't come: 4.999 seconds of waiting`);
    eq(await after(5000), pageOf(1), "and after 5 the release before opens");
    slow.getsOn();
    await Promise.all(slow.work);
    slow.offline = true;
    slow.tenMinutesLater();
    eq(await slow.open(), "release 2", "it comes later: the browser is told to let the worker finish, and the next opening has it, also offline");
  }
  // Nothing to give in its place: no copy, or an error page that a worker up to 1.2.0 kept for one.
  for (const kept of [{}, { "./": 503 }] as Record<string, SiteFile>[]) {
    const after = opening(pretendDevice(kept), "assets/index-2.js");
    eq(await after(5000), pageOf(2), `${kept["./"] ? "an error for a copy" : "no copy"}: the new page, which goes on loading its script itself`);
  }

  const bare = pretendDevice();
  bare.site = { "./": 503 };
  eq(await bare.open(), "error 503", "nothing kept yet: the website's own answer");
  bare.offline = true;
  eq(await bare.open(), "no answer", "and that answer isn't kept");
}

section("[release] a new release's worker and the offline copy (BUG-142)");
{
  // What the worker of 1.2.0 and before left behind: it kept the new page, and "not found" for its files.
  const { "assets/index-1.js": code1, "assets/index-1.css": look1 } = releaseOf(1);
  for (const [what, bad] of [["not found", 404], ["an error page with a good status", APOLOGY], ["text/plain", { ...APOLOGY, type: "text/plain" }]] as [string, SiteFile][]) {
    const left = { "./": pageOf(2), "assets/index-2.js": bad, "assets/index-2.css": bad, "assets/index-1.js": code1, "assets/index-1.css": look1 };
    const d = pretendDevice(left);
    d.site = releaseOf(2);
    eq(await d.open(), "release 2", `a script an older worker kept as ${what} is asked for again`);
    d.offline = true;
    eq(await d.open(), "release 2", "and then it is there offline");
    const full = pretendDevice(left);
    full.site = releaseOf(2);
    full.disk = "QuotaExceededError";
    eq(await full.open(), "release 2", "also on a device with no room left to keep it");
    const e = pretendDevice({ ...left, "./": 503 });
    e.site = releaseOf(2);
    await e.install();
    e.offline = true;
    eq(await e.open(), "release 2", "the new worker mends the copy when it installs, before the app is opened again");
  }

  for (const [what, site] of [["down", { "./": 503 }], ["without the scripts", { "./": pageOf(2) }]] as const) {
    const f = pretendDevice(releaseOf(1));
    f.site = site;
    await f.install();
    ok(f.tookOver, `installed while the website is ${what}: it takes over all the same`);
    f.tenMinutesLater();
    f.offline = true;
    eq(await f.open(), "release 1", "and the copy stays the release before");
  }

  const g = pretendDevice(releaseOf(1));
  g.site = releaseOf(2);
  await g.install();
  eq(g.writes.at(-1), "./", "the page is kept last");
  const h = pretendDevice(releaseOf(1));
  h.site = releaseOf(2);
  await h.ask("./", "navigate");
  h.offline = true;
  h.tenMinutesLater();
  eq(await h.open(), "release 2", "the copy is complete before the new page is given: closing the app at once does no harm");
  const k = pretendDevice(releaseOf(1));
  k.site = releaseOf(2);
  await k.open();
  eq([...k.requests].sort().join(), "./,assets/index-2.css,assets/index-2.js", "a new release opened before its worker is there: each file asked for once, for the copy and the page together");
  eq([...g.requests].sort().join(), "./,assets/index-2.css,assets/index-2.js", "installing asks for each file once");
  g.requests.length = 0;
  g.tenMinutesLater();
  await g.open();
  eq([...g.requests].sort().join(), "./,assets/index-2.css,assets/index-2.js", "and so does opening the app, as before");
  eq(await (await g.ask("assets/index-1.js", "cors")).text(), code1, "a tab still open on the release before finds its files");
  g.requests.length = g.writes.length = 0;
  g.tenMinutesLater();
  await g.ask("./", "navigate");
  eq(g.requests.join(), "./", "opened again: no file is asked for before the page is given");
  eq(g.writes.join(), "", "and nothing is written, so a phone that dies at that moment has the copy");
  // An error that an older worker kept can have the app's page as its text (a 404 page made of it).
  const n = pretendDevice({ ...releaseOf(1), "./": { status: 404, text: pageOf(1) } });
  n.site = releaseOf(1);
  await n.open();
  eq(n.kept.get("https://example.test/app/")!.status, 200, "the page kept as not found, with the same text: replaced");
  // Nor can it be told by its text that the page was kept with the type of something else.
  for (const [type, writes] of [["text/plain", "./"], ["", ""]]) {
    const p = pretendDevice({ ...releaseOf(1), "./": { status: 200, text: pageOf(1), type } });
    p.site = releaseOf(1);
    await p.open();
    eq(p.writes.filter((name) => name === "./").join(), writes, `the page kept ${type ? `as ${type}: replaced` : "without a type: fine as it is"}`);
    p.offline = true;
    p.tenMinutesLater();
    eq(await p.open(), "release 1", "and offline the app opens");
  }

  // Whatever comes in place of the app's page, when the worker installs or the app is opened.
  for (const [what, site] of [
    ["the login page of a hotel", { "./": "<h1>Your room number?</h1>" }],
    ["a login page with a script of its own", { "./": `<h1>Your room number?</h1><script src="/app/login.js"></script>`, "login.js": "log in" }],
    ["the new page as not found, with its files", { ...releaseOf(2), "./": { status: 404, text: pageOf(2) } }],
    ["the new page as an error, with its files", { ...releaseOf(2), "./": { status: 503, text: pageOf(2) } }],
    ["the new page as plain text, with its files", { ...releaseOf(2), "./": { status: 200, text: pageOf(2), type: "text/plain" } }],
    ["the new page, with an error page of a good status for its script", { ...releaseOf(2), "assets/index-2.js": APOLOGY }],
  ] as [string, Record<string, SiteFile>][]) {
    for (const when of ["install", "open"] as const) {
      const o = pretendDevice(releaseOf(1));
      o.site = site;
      await o[when]();
      o.tenMinutesLater();
      o.offline = true;
      eq(await o.open(), "release 1", `${what} (${when}): the copy stays the release before`);
    }
  }

  // The next release comes while this one is half taken in, and again when it is not whole itself.
  const two = pretendDevice(releaseOf(1));
  two.site = { ...releaseOf(2), "assets/index-2.css": 404 };
  eq(await two.open(), "release 1", "release 2 comes without its style: the one before");
  two.tenMinutesLater();
  two.site = { ...releaseOf(3), "assets/index-3.js": 404 };
  eq(await two.open(), "release 1", "then release 3 without its script: still the one before");
  two.tenMinutesLater();
  two.site = releaseOf(3);
  eq(await two.open(), "release 3", "and then all of it: release 3");
  two.offline = true;
  two.tenMinutesLater();
  eq(await two.open(), "release 3", "also offline");

  // Another edge of the website still has the page of before.
  g.site = { "./": pageOf(1) };
  g.tenMinutesLater();
  eq(await g.open(), "release 1", "the page of the release before comes once more: its own files");
  g.offline = true;
  eq(await g.open(), "release 1", "and offline a whole one too");
}

section("[release] other addresses and files of the app (BUG-142)");
{
  const d = pretendDevice({ ...releaseOf(1), "icon.svg": "<svg>1</svg>" });
  d.site = { ...releaseOf(1), "icon.svg": 503, "?from=home": pageOf(1) };
  eq(await (await d.ask("icon.svg", "no-cors")).text(), "<svg>1</svg>", "a kept file is given");
  await d.settle();
  eq(d.kept.get("https://example.test/app/icon.svg")!.status, 200, "and an error doesn't replace it");
  d.site["icon.svg"] = { ...APOLOGY, type: "Text/HTML" };
  d.tenMinutesLater();
  await d.ask("icon.svg", "no-cors");
  await d.settle();
  eq(await (await d.ask("icon.svg", "no-cors")).text(), "<svg>1</svg>", "nor does an error page with a good status");
  d.site["icon.svg"] = "<svg>2</svg>";
  d.tenMinutesLater();
  await d.ask("icon.svg", "no-cors");
  await d.settle();
  eq(await (await d.ask("icon.svg", "no-cors")).text(), "<svg>2</svg>", "a new one does");
  // Only scripts and styles need their own type: any other file is there offline, whatever it is called.
  const others = { "manifest.webmanifest": "application/manifest+json", "assets/type.woff2": "font/woff2", "assets/rates.wasm": "application/wasm", "assets/notes.txt": "text/plain", "assets/data.bin": "application/octet-stream", "icon-192.png": "" };
  for (const [name, type] of Object.entries(others)) {
    d.site[name] = { status: 200, text: name, type };
    await d.ask(name, "no-cors");
    await d.settle();
    d.tenMinutesLater();
    d.offline = true;
    eq(await d.ask(name, "no-cors").then((got) => got.text(), () => "not there"), name, `${name} with ${type || "no type"}: there offline`);
    d.offline = false;
  }
  // A script that the page doesn't name, first without its type: the browser would hold on to that.
  for (const type of ["", TYPES.js]) {
    d.site["assets/sums.js"] = { status: 200, text: "sums", type };
    eq(await (await d.ask("assets/sums.js", "same-origin")).text(), "sums", `a script the page doesn't name, ${type ? "well again" : "without its type"}: given`);
    await d.settle();
    eq(d.kept.has("https://example.test/app/assets/sums.js"), type !== "", type ? "and kept" : "and not kept");
    d.offline = true;
    eq(await d.ask("assets/sums.js", "same-origin").then((got) => got.text(), () => "not there"), "sums", "also with no connection, as the browser has it");
    d.offline = false;
    d.site["assets/sums.js"] = 503;
    eq(await (await d.ask("assets/sums.js", "same-origin")).text(), "sums", "and while the website is down");
  }
  d.tenMinutesLater();
  eq(await (await d.ask("icon.svg", "navigate")).text(), "<svg>2</svg>", "a file opened in a tab of its own shows");
  for (const [name, type] of [["manifest.webmanifest", "application/manifest+json"], ["notes.txt", "text/plain"]]) {
    d.site[name] = { status: 200, text: name, type };
    eq(await (await d.ask(name, "navigate")).text(), name, `also ${name}`);
    d.site[name] = 503;
    eq(await (await d.ask(name, "navigate")).text(), name, "and while the website is down, as the browser has it");
  }
  await d.settle();
  d.offline = true;
  eq(await d.open(), "release 1", "and isn't taken for the app");
  eq(await d.open("?from=home"), "release 1", "offline, any address of the app opens it");
  // The browser follows a redirect itself: the worker only sees that there is one (status 0).
  const passed = { ok: false, status: 0, type: "opaqueredirect", clone: () => passed, text: async () => "" } as unknown as Response;
  const listeners = new Map<string, (event: unknown) => void>();
  new Function("self", "caches", "fetch", worker)(
    { addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn), location: { origin: "https://example.test" } },
    { open: async () => ({ put: async () => {}, match: async () => undefined }), match: async () => new Response("kept") },
    async () => passed,
  );
  let answer: unknown;
  listeners.get("fetch")!({ request: { method: "GET", url: "https://example.test/app/", mode: "navigate" }, respondWith: (p: unknown) => (answer = p), waitUntil: () => {} });
  ok((await answer) === passed, "a redirect is passed on as it is");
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
