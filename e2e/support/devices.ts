// A device: a real browser with a profile of its own on disk, so it can be closed, killed in the
// middle of something and opened again, and the site it opened the app from, where a new release
// can be put. Its storage is only ever read here, to check a result.

import { chromium, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Build, buildFolder } from "./builds";
import { type Connection, connect, type Service } from "./internet";

export const TIME_ZONE = "Asia/Kolkata";
const ADDRESS = "/personal-finance-calculators/";
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

/** The browser's own note about a request without an answer: expected while a journey is offline.
 *  A request to somebody nobody plays is caught by the connection instead. */
const NO_ANSWER = /^Failed to load resource: net::ERR_/;

export type Row = Record<string, unknown> & { id: string };
/** Everything the app has stored: collection, id, record. The rules of recurring payments lie in the
 *  store of the settings (docs/MIGRATION_HISTORY.md), and are the collection `recurring` here. */
export type Stored = Record<string, Record<string, Row>>;

export class Device {
  readonly name: string;
  /** What went wrong in the page: scripts that failed and errors in the console. */
  private readonly errors: string[] = [];
  private readonly expected: RegExp[] = [];
  private build: Build;
  private readonly profile: string;
  private readonly now: () => number;
  private readonly services: Record<string, Service>;
  private readonly server: http.Server;
  private isOffline = false;
  private isOpen = false;
  /** Set while the device has no room left. The browser keeps the limit as long as this is open. */
  private noRoom?: CDPSession;
  /** How far this device's date is from the real one. */
  private clockIsAhead = 0;
  private site: "well" | "down" | "half" | "cut" | "stuck" | "untyped" | "source" = "well";
  private connection!: Connection;
  private context!: BrowserContext;

  constructor(name: string, build: Build, profile: string, now: () => number, services: Record<string, Service>) {
    this.name = name;
    this.build = build;
    this.profile = profile;
    this.now = () => now() + this.clockIsAhead;
    this.services = services;
    this.server = http.createServer((req, res) => {
      if (this.isOffline) return void req.socket.destroy();
      if (this.site === "down") return void res.writeHead(503, { "Content-Type": "text/html" }).end("<h1>503 Service Unavailable</h1>");
      const asked = new URL(req.url ?? "/", "http://site").pathname;
      if (this.site === "half" && asked.includes("/assets/")) return void res.writeHead(404).end();
      if (this.site === "stuck" && asked.includes("/assets/")) return;
      const file = path.join(buildFolder(this.build), asked.slice(ADDRESS.length) || "index.html");
      if (!asked.startsWith(ADDRESS) || !file.startsWith(buildFolder(this.build)) || !existsSync(file)) return void res.writeHead(404).end();
      if (this.site === "cut" && asked.includes("/assets/")) {
        const whole = readFileSync(file);
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)], "Content-Length": whole.length });
        return void res.write(whole.subarray(0, whole.length / 2), () => res.destroy());
      }
      if (this.site === (asked.includes("/assets/") ? "untyped" : asked === ADDRESS ? "source" : "")) {
        return void res.writeHead(200, { ...(this.site === "source" && { "Content-Type": "text/plain" }), "Cache-Control": "max-age=600" }).end(readFileSync(file));
      }
      // The time GitHub Pages lets a browser keep a file.
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "max-age=600" }).end(readFileSync(file));
    });
  }

  get page(): Page {
    return this.context.pages()[0];
  }

  /** Its open tabs. None once the device is closed. */
  pages(): Page[] {
    return this.context.pages();
  }

  /** Buy the device: its site and its connection. Then open the app. */
  async start(): Promise<void> {
    this.connection = await connect(this.services);
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    await this.open();
  }

  private get origin(): string {
    return `http://localhost:${(this.server.address() as AddressInfo).port}`;
  }

  async open(full = false): Promise<void> {
    this.context = await chromium.launchPersistentContext(this.profile, {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "en-US",
      timezoneId: TIME_ZONE,
      proxy: { server: this.connection.proxy, bypass: "localhost" },
      // The pretend services sign with a certificate of their own.
      ignoreHTTPSErrors: true,
      acceptDownloads: true,
    });
    this.isOpen = true;
    this.context.setDefaultTimeout(10_000);
    await this.context.clock.install({ time: this.now() });
    if (this.isOffline) await this.context.setOffline(true);
    const watch = (page: Page): void => {
      page.on("pageerror", (e) => this.errors.push(`script: ${e.message}`));
      page.on("console", (m) => m.type() === "error" && !NO_ANSWER.test(m.text()) && this.errors.push(`console: ${m.text()}`));
    };
    this.context.pages().forEach(watch);
    this.context.on("page", watch);
    if (full) {
      // Before the app opens: the browser remembers for a while how much room there was.
      this.noRoom = await this.context.newCDPSession(this.page);
      await this.noRoom.send("Storage.overrideQuotaForOrigin", { origin: this.origin, quotaSize: 1 });
    }
    await this.page.goto(`${this.origin}${ADDRESS}`);
    await this.page.getByRole("button", { name: "Dashboard", exact: true }).waitFor();
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.page.getByRole("button", { name: "Dashboard", exact: true }).waitFor();
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  /** The person closes the app and opens it again. */
  async reopen(): Promise<void> {
    await this.close();
    await this.open();
  }

  /** The app is closed, the device fills up with other things, and the app is opened again. */
  async fillUp(): Promise<void> {
    await this.context.close();
    await this.open(true);
  }

  /** The person deletes a few videos while the app is open. */
  async makeRoom(): Promise<void> {
    await this.noRoom?.send("Storage.overrideQuotaForOrigin", { origin: this.origin });
    await this.noRoom?.detach();
    this.noRoom = undefined;
  }

  /** The phone dies: nothing gets a chance to finish or to be saved. */
  async kill(): Promise<void> {
    this.isOpen = false;
    const gone = new Promise<void>((done) => this.context.once("close", () => done()));
    execFileSync("pkill", ["-9", "-f", "--", this.profile]);
    await gone;
  }

  /** The phone dies at the first sign on its disk of what `act` starts: what the app didn't write
   *  in one go is then missing. */
  async killWhileWriting(act: () => Promise<void>): Promise<void> {
    const before = Object.keys((await this.stored()).transactions).length;
    const written = this.page.evaluate(async (before) => {
      const db = await new Promise<IDBDatabase>((yes, no) => {
        const asked = indexedDB.open("portfolio");
        asked.onsuccess = () => yes(asked.result);
        asked.onerror = () => no(asked.error);
      });
      const count = (): Promise<number> =>
        new Promise((yes, no) => {
          const asked = db.transaction("transactions").objectStore("transactions").count();
          asked.onsuccess = () => yes(asked.result);
          asked.onerror = () => no(asked.error);
        });
      while ((await count()) === before);
    }, before);
    await Promise.all([written, act()]);
    await this.kill();
  }

  /** The app once more, in another tab of the same browser. */
  async anotherTab(): Promise<{ page: Page }> {
    const page = await this.context.newPage();
    await page.goto(this.page.url());
    await page.getByRole("button", { name: "Dashboard", exact: true }).waitFor();
    return { page };
  }

  /** A new release is published at the address this device uses. */
  publish(build: Build): void {
    this.build = build;
  }

  /** The build whose worker serves its page now. */
  servedBy(): Promise<string> {
    return this.page.evaluate(
      () =>
        new Promise<string>((tell) => {
          navigator.serviceWorker.addEventListener("message", (e) => tell(String((e.data as { build?: unknown }).build)), { once: true });
          navigator.serviceWorker.startMessages();
          navigator.serviceWorker.controller?.postMessage({ type: "which-build" });
        }),
    );
  }

  /** The app's own website: "down" answers every request with an error page, "half" has the page
   *  and none of its scripts, as it can be for a moment while a release goes out, and with "cut"
   *  the scripts break off halfway. "stuck" never answers for a script, and never says so.
   *  With "untyped" a script doesn't say that it is one, and with "source" the page says that it is
   *  plain text: a browser refuses the one, and shows the other as the text that it is written in. */
  siteIs(how: typeof this.site): void {
    this.site = how;
  }

  /** The person was in another app for a while, and looks at this one again. */
  async comesBack(): Promise<void> {
    await this.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  }

  /** Close the app, set this device's date `ms` away from the real one (0 is right), open it. */
  async setClock(ms: number): Promise<void> {
    await this.close();
    this.clockIsAhead = ms;
    await this.open();
  }

  /** The person clears this site's data in the browser's settings while the app is open. */
  async clearSiteData(): Promise<void> {
    const browser = await this.context.newCDPSession(this.page);
    await browser.send("Storage.clearDataForOrigin", { origin: new URL(this.page.url()).origin, storageTypes: "all" });
    await browser.detach();
  }

  /** The app is closed, the browser loses the site's databases and nothing else, as after a crash
   *  (BUG-150), and the app is opened again. */
  async loseDatabases(): Promise<void> {
    await this.close();
    rmSync(path.join(this.profile, "Default", "IndexedDB"), { recursive: true });
    await this.open();
  }

  /** Without a connection, or with it again. Also while the app is closed. The app's website is cut
   *  off as well: after a restart the browser is offline for the page only, not for its worker. */
  async offline(yes: boolean): Promise<void> {
    this.isOffline = yes;
    if (yes) this.server.closeAllConnections();
    if (this.isOpen) await this.context.setOffline(yes);
  }

  /** Time goes by while the app is open. Not for days: after so long a jump and a reload,
   *  Playwright's clock starts no timer any more. `reopen` begins with a new clock. */
  pass(ms: number): Promise<void> {
    return this.context.clock.fastForward(ms);
  }

  /** Time stands still in the app while `act` runs, so that nothing it does later by itself
   *  happens yet. */
  async frozen<T>(act: () => Promise<T>): Promise<T> {
    await this.context.clock.pauseAt((await this.page.evaluate(() => Date.now())) + 1000); // the app's clock: `pass` puts it ahead
    try {
      return await act();
    } finally {
      await this.context.clock.resume();
    }
  }

  /** What is on the device's disk, or one store of it, read and never written. */
  async stored(only?: string): Promise<Stored> {
    const all: Stored = await this.page.evaluate(async (only) => {
      const db = await new Promise<IDBDatabase>((yes, no) => {
        const asked = indexedDB.open("portfolio");
        asked.onsuccess = () => yes(asked.result);
        asked.onerror = () => no(asked.error);
      });
      const all: Record<string, Record<string, Row>> = {};
      for (const name of only ? [only] : db.objectStoreNames) {
        const rows = await new Promise<Row[]>((yes, no) => {
          const asked = db.transaction(name).objectStore(name).getAll();
          asked.onsuccess = () => yes(asked.result as Row[]);
          asked.onerror = () => no(asked.error);
        });
        all[name] = Object.fromEntries(rows.map((r) => [r.id, r]));
      }
      db.close();
      return all;
    }, only);
    if (all.settings) {
      const rules = Object.entries(all.settings).filter(([id]) => id.startsWith("recurring:"));
      all.recurring = Object.fromEntries(rules);
      for (const [id] of rules) delete all.settings[id];
    }
    return all;
  }

  /** From here on the browser may note this in its console: the journey itself breaks something. */
  mayComplain(about: RegExp): void {
    this.expected.push(about);
  }

  /** What a journey must not leave behind on this device. */
  troubles(): string[] {
    const errors = this.errors.filter((e) => !this.expected.some((about) => about.test(e)));
    return [...errors, ...this.connection.strangers.map((s) => `asked the internet for ${s}`), ...this.connection.failures].map((t) => `${this.name}: ${t}`);
  }

  async end(): Promise<void> {
    await this.context.close().catch(() => {});
    this.server.closeAllConnections();
    await new Promise((done) => this.server.close(done));
    await this.connection.close();
  }
}
