// Devices for the tests in this folder: the real store, sync controller and Drive provider, as in
// _fake-google.ts, on a clock the test moves, where any single write or request can go wrong or be
// the moment the app is closed.

import { AsyncLocalStorage } from "node:async_hooks";
import { mock } from "node:test";
import { recordRefs } from "../../src/features/portfolio/domain/references";
import { SCHEMA } from "../../src/features/portfolio/model/schema";
import { createMemoryStorage } from "../../src/lib/storage/memory-adapter";
import type { Entity, StorageAdapter } from "../../src/lib/storage/types";
import { API_KEY, device, FakeGoogle, keyStore, openAgain, settle, type Device, type KeyStore } from "../_fake-google";

export const FOLDER = "F1";
export const ME = { id: "id-of-me@example.com", email: "me@example.com" };

// ---- the clock ---------------------------------------------------------------------------------

let google: FakeGoogle;
mock.timers.enable({ apis: ["Date"] });

/** Time goes by, for the devices and for Google. */
export function pass(ms: number): void {
  mock.timers.setTime(Date.now() + ms);
  google.now = Date.now();
}

/** A Drive with an empty folder, on a morning in December 2026. */
export function newWorld(): FakeGoogle {
  mock.timers.setTime(Date.parse("2026-12-06T09:00:00Z"));
  google = new FakeGoogle();
  google.now = Date.now();
  google.folder(FOLDER, "Family", ME);
  return google;
}

// The slow part of a password is slow on purpose. One round instead of hundreds of thousands: the
// same steps, in a hundredth of the time.
const subtle = globalThis.crypto.subtle;
const derive = subtle.deriveKey.bind(subtle) as (...args: unknown[]) => Promise<CryptoKey>;
Object.defineProperty(subtle, "deriveKey", {
  value: (how: { name: string }, ...rest: unknown[]) => derive(how.name === "PBKDF2" ? { ...how, iterations: 1 } : how, ...rest),
});

// ---- what can go wrong -------------------------------------------------------------------------

export const WRITE_FAULTS = ["refused", "closed before", "closed after"] as const;
export const REQUEST_FAULTS = ["offline", "answer lost", "server error", "closed before", "closed after"] as const;
export type Fault = (typeof WRITE_FAULTS)[number] | (typeof REQUEST_FAULTS)[number];
export interface Step {
  kind: "write" | "request";
  what: string;
}

const never = <T>(): Promise<T> => new Promise<T>(() => {});

/** The app from being opened to being closed. Its writes and requests are counted from `watch` on. */
export class Life {
  steps: Step[] = [];
  closed = false;
  /** Whether the fault that was asked for has happened. */
  struck = false;
  readonly end: Promise<void>;
  private ended = (): void => {};
  private plan: { at: number; fault: Fault; forGood: boolean } | null = null;

  constructor() {
    this.end = new Promise((r) => (this.ended = r));
  }

  /** From here on, count the steps, and let `fault` happen at step `at` (and, `forGood`, at every
   *  later step of its kind). */
  watch(at = -1, fault: Fault = "refused", forGood = false): void {
    this.steps = [];
    this.struck = false;
    this.plan = { at, fault, forGood };
  }
  /** Whatever was wrong is over. */
  calm(): void {
    this.plan = null;
  }

  private strikes(step: Step): Fault | null {
    const p = this.plan;
    if (!p) return null;
    const n = this.steps.push(step) - 1;
    if (n !== p.at && !(p.forGood && this.struck && step.kind === this.steps[p.at].kind)) return null;
    this.struck = true;
    return p.fault;
  }
  private close<T>(): Promise<T> {
    this.closed = true;
    this.ended();
    return never<T>();
  }

  async write<T>(what: string, act: () => Promise<T>): Promise<T> {
    if (this.closed) return never<T>();
    const fault = this.strikes({ kind: "write", what });
    if (fault === "closed before") return this.close<T>();
    if (fault === "refused") throw new DOMException("The disk is full.", "QuotaExceededError");
    const out = await act();
    return fault === "closed after" ? this.close<T>() : this.closed ? never<T>() : out;
  }

  async request(what: string, act: () => Promise<Response>): Promise<Response> {
    if (this.closed) return never<Response>();
    const fault = this.strikes({ kind: "request", what });
    if (fault === "closed before") return this.close<Response>();
    if (fault === "offline") throw new TypeError("fetch failed");
    if (fault === "server error") return new Response("{}", { status: 500 });
    const out = await act();
    if (fault === "closed after") return this.close<Response>();
    if (fault === "answer lost") throw new TypeError("fetch failed");
    return this.closed ? never<Response>() : out;
  }
}

const WRITES = new Set(["put", "putMany", "delete", "clear", "batch", "importAll"]);
/** `target`, with each of its writes a step of `life`: one call is one transaction in the browser. */
function through<T extends object>(target: T, life: Life, name: string): T {
  return new Proxy(target, {
    get: (t, key) => {
      const act = Reflect.get(t, key) as unknown;
      if (typeof act !== "function") return act;
      if (key === "collection") return (c: string) => through((act as (c: string) => object).call(t, c), life, c);
      const call = (args: unknown[]): Promise<unknown> => (act as (...a: unknown[]) => Promise<unknown>).apply(t, args);
      if (WRITES.has(String(key))) return (...args: unknown[]) => life.write(`${String(key)} ${name}`, () => call(args));
      return (...args: unknown[]) => (life.closed ? never() : call(args));
    },
  });
}

// ---- a device ----------------------------------------------------------------------------------

/** Which device is doing something: the app reaches for `fetch` and `indexedDB` as globals. */
const acting = new AsyncLocalStorage<Phone>();
globalThis.fetch = (...ask) => acting.getStore()!.fetch(...ask);
Object.defineProperty(globalThis, "indexedDB", { configurable: true, get: () => acting.getStore()?.keys });

export type Outcome = "done" | "closed" | "stuck" | Error;

export class Phone {
  readonly name: string;
  life = new Life();
  private app!: Device;
  private readonly database: StorageAdapter = createMemoryStorage(SCHEMA);
  readonly keys: KeyStore = keyStore();
  readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const kinds = [...(url.searchParams.get("q") ?? "").matchAll(/value='([^']+)'/g)].map((m) => m[1]).join(" and ");
    return this.life.request(`${init?.method ?? "GET"} ${url.pathname.replace(/file-\d+/, "a file")} ${kinds}`.trim(), () => google.fetch(input, init));
  };

  private constructor(name: string) {
    this.name = name;
  }

  static async fresh(name: string): Promise<Phone> {
    const p = new Phone(name);
    p.wire();
    p.app = await p.run(() => device(google, { database: through(p.database, p.life, "all"), fetch: p.fetch }));
    p.app.window.signsIn(ME);
    p.app.picker.picks(FOLDER);
    return p;
  }

  get store(): Device["store"] {
    return this.app.store;
  }
  get sync(): Device["sync"] {
    return this.app.sync;
  }

  private wire(): void {
    const life = this.life;
    this.keys.write = (act, after) =>
      void life.write("the vault key", async () => act()).then(
        () => after(),
        (e: Error) => after(e),
      );
  }

  /** Do something as this device. */
  run<T>(act: () => T | Promise<T>): Promise<T> {
    return acting.run(this, async () => act());
  }

  /** The app closed and opened again: what was in memory is gone. */
  async reopen(): Promise<void> {
    this.life = new Life();
    this.wire();
    this.app = await this.run(() => openAgain(google, this.app, { database: through(this.database, this.life, "all"), fetch: this.fetch }));
    this.app.window.signsIn(ME);
    this.app.picker.picks(FOLDER);
    await this.run(() => this.sync.reconcileVaultWithFolder()).catch(() => {});
  }

  /** Try something that may go wrong, and tell how it ended. */
  async tries(act: () => unknown): Promise<Outcome> {
    let timer: NodeJS.Timeout | undefined;
    const out = await Promise.race([
      this.run(act).then(
        (): Outcome => "done",
        (e: unknown): Outcome => (e instanceof Error ? e : new Error(String(e))),
      ),
      this.life.end.then((): Outcome => "closed"),
      new Promise<Outcome>((r) => (timer = setTimeout(() => r("stuck"), 10_000))),
    ]);
    clearTimeout(timer);
    await settle(3); // what the app started without waiting for it
    this.life.calm();
    return this.life.closed ? "closed" : out;
  }

  connect(): Promise<unknown> {
    return this.run(() => this.sync.connectFolder(API_KEY));
  }

  /** What is stored, read past the app. */
  stored(): Promise<Record<string, Entity[]>> {
    return this.database.exportAll();
  }

  /** The person opens the app, signs in, types a password that works, agrees to what the app
   *  suggests, and waits until it says that everything is sent. Returns the password it took. */
  async settles(passwords: readonly string[]): Promise<string | undefined> {
    let took: string | undefined;
    for (let i = 0; i < 8; i++) {
      pass(1000);
      if (this.sync.getStatus().needsAuth) await this.run(() => this.sync.reconnect());
      if (["locked", "no-vault"].includes(this.sync.getStatus().phase)) {
        took = undefined;
        for (const p of passwords) if (!took && (await this.tries(() => this.sync.unlock(p))) === "done") took = p;
        if (!took) throw new Error(`no password opens the folder on the ${this.name}`);
      }
      const look = await this.run(() => this.sync.startupCheck());
      // Another device may have set a new password meanwhile. Then the review can't be read, and the
      // sync that follows asks for the folder's password.
      if (look.kind === "review") await this.tries(() => this.merge());
      await this.tries(() => this.sync.syncNow());
      const { phase, needsAuth } = this.sync.getStatus();
      if (look.kind !== "review" && phase === "ready" && !needsAuth && !this.store.getState().dirty) return took;
    }
    throw new Error(`the ${this.name} never settles: ${JSON.stringify(this.sync.getStatus())}`);
  }

  /** The deleted records the last merge suggested to keep because another one needs them, as "collection/id". */
  kept: string[] = [];

  /** The person merges what another device sent, and leaves every choice as the app ticked it. */
  merge(): Promise<void> {
    return this.run(async () => {
      const remote = await this.sync.checkRemote();
      if (!remote) return;
      const preview = await this.sync.previewMerge(remote.doc, remote.fileId);
      this.kept = preview.plan.deletions.filter((d) => d.reason === "used" || d.reason === "with").map((d) => `${d.collection}/${d.id}`);
      await this.sync.commitMerge(preview, {}, {});
    });
  }
}

// ---- what a device holds -----------------------------------------------------------------------

export const KINDS = ["people", "categories", "accounts", "transactions", "holdings", "holdingEvents", "recurring"] as const;
const TIMES = new Set(["updatedAt", "editedAt", "createdAt", "author"]);

/** Every record as a line of text, in a fixed order: times left out, and the name of what it points
 *  at in place of an id, since the app makes up new ids each time. */
export function lines(all: Record<string, Entity[]>): string[] {
  const names = new Map<unknown, string>();
  for (const k of [...KINDS, "importBatches"]) {
    for (const r of (all[k] ?? []) as unknown as Array<Record<string, unknown>>) {
      names.set(r.id, `<${String(r.name ?? r.label ?? `${String(r.date)} ${String(r.amount ?? r.units)}`)}>`);
    }
  }
  const said = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(said);
    if (v === null || typeof v !== "object") return names.get(v) ?? v;
    const fields = Object.entries(v).filter(([k, x]) => k !== "id" && !TIMES.has(k) && x !== undefined);
    return Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, said(x)]));
  };
  return KINDS.flatMap((k) => (all[k] ?? []).map((r) => `${k} ${JSON.stringify(said(r))}`)).sort();
}

/** Records that point at one that isn't there. */
export function dangling(all: Record<string, Entity[]>): string[] {
  const there = new Set(KINDS.flatMap((k) => (all[k] ?? []).map((r) => `${k}/${r.id}`)));
  return KINDS.flatMap((k) =>
    (all[k] ?? []).flatMap((r) =>
      recordRefs(k, r).filter(([kind, id]) => id !== "shared" && !there.has(`${kind}/${id}`)).map(([kind, id]) => `${k} ${JSON.stringify(r)} points at ${kind}/${id}`),
    ),
  );
}

/** What two lists of lines differ in. */
export function difference(got: string[], want: string[]): string {
  const extra = got.filter((x) => !want.includes(x));
  const missing = want.filter((x) => !got.includes(x));
  return [...missing.map((x) => `missing ${x}`), ...extra.map((x) => `extra ${x}`)].join("\n      ") || (got.length === want.length ? "" : "the same record twice");
}
