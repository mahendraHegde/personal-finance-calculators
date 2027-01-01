// A pretend Google for the sync tests: accounts, Drive folders and the files in them, the sign-in
// window, the folder picker, and the two browser stores the app keeps its token and its vault key
// in. The REAL sync controller, sync engine, Drive provider and token holder run against it, so a
// test reads as "this person, on this device, picks that account" and checks what ended up where.
//
// What it assumes about Google. None of it is checked against the real service (tests never sign
// in), so each assumption is the one that is LEAST kind to the app:
//  - A token belongs to one account. Drive answers 401 once it has run out.
//  - An account reaches a folder and its files only after opening that folder with this app's
//    picker (the `drive.file` scope). To any other account the folder lists as EMPTY, exactly what
//    a new folder looks like, and a write into it is refused.
//  - The files in a folder that is in the bin count as binned too: a listing that asks for live
//    files is empty, like a new folder's, while an upload into it is still accepted.
//  - An answer has only the fields the request asked for with `fields`, and a field that Drive
//    doesn't have is refused. Without `fields`, a file is its id and name.
//  - The address the app passes as a hint only pre-selects an account in the window. Whoever the
//    person picks there is who signs in.

import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { SyncController } from "../src/features/portfolio/state/sync-controller";
import { GoogleAuth } from "../src/lib/google/drive-auth";
import type { GoogleAccount } from "../src/lib/google/drive-identity";
import type { TokenClient } from "../src/lib/google/types";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { StorageAdapter } from "../src/lib/storage/types";

export const CLIENT_ID = "client-1";
export const API_KEY = "key-1";

/** The three kinds of file the app keeps in a sync folder, by the tag it gives each. */
export type FileKind = "portfolio" | "portfolio-keyring" | "portfolio-moved";

export interface DriveFile {
  id: string;
  name: string;
  appProperties: Record<string, string>;
  body: Uint8Array;
  /** In Drive's bin: still in the folder, and left out of a listing that asks for live files. */
  trashed?: boolean;
}

interface Folder {
  name: string;
  /** Accounts whose Drive shows this folder (the owner, and anyone it is shared with). */
  inDriveOf: Set<string>;
  /** Accounts that have opened it with this app, which is what lets their token reach it. */
  openedBy: Set<string>;
  files: DriveFile[];
  /** In Drive's bin, and everything in it with it. */
  trashed?: boolean;
}

/** A way for Drive to misbehave, for every request or only those whose path matches `only`, and
 *  for good or only the next `times` such requests. "full": the account has no room left, so
 *  Drive refuses uploads and goes on answering everything else. "lost-answer": Drive does what it
 *  is asked, and the connection breaks before the app hears of it. "asked-twice": the same, but the browser
 *  asks again by itself, as it may on a connection that was used before, and the app hears of that one only. */
export interface Trouble {
  kind: "offline" | "server-error" | "rate-limit" | "full" | "lost-answer" | "asked-twice";
  only?: RegExp;
  times?: number;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** A refusal in the shape Drive uses: the reason is a word inside `error.errors`. */
const refusal = (status: number, reason: string): Response => json(status, { error: { code: status, errors: [{ reason }] } });

/** The part of an answer that `fields` asks for: "files(id,name)" is the id and name of each file,
 *  and "user(emailAddress)" the address in `user`. */
function only(fields: string, answer: unknown): unknown {
  if (Array.isArray(answer)) return answer.map((a) => only(fields, a));
  const whole = answer as Record<string, unknown>;
  if (!/^(\w+(\(\w+(,\w+)*\))?(,|$))+$/.test(fields)) throw new Error(`fake Drive: can't read fields=${fields}`);
  const part: Record<string, unknown> = {};
  for (const [, name, inside] of fields.matchAll(/(\w+)(?:\(([^()]*)\))?/g)) {
    if (!(name in whole)) throw new Error(`fake Drive: no field ${name} here`);
    part[name] = inside === undefined ? whole[name] : only(inside, whole[name]);
  }
  return part;
}

/** The two parts of an upload the app sends as multipart/related: the file's details, then its
 *  bytes. Read from the bytes, since the second part is binary. */
async function uploadParts(init: RequestInit): Promise<{ details: Partial<DriveFile> & { parents?: string[] }; body: Uint8Array }> {
  const boundary = /boundary=(.+)$/.exec(new Headers(init.headers).get("Content-Type") ?? "")?.[1];
  if (!boundary || !(init.body instanceof Blob)) throw new Error("fake Drive: not a multipart upload");
  const bytes = new Uint8Array(await init.body.arrayBuffer());
  // One character per byte, so positions found in the text are positions in the bytes.
  const text = new TextDecoder("latin1").decode(bytes);
  const detailsFrom = text.indexOf("\r\n\r\n") + 4;
  const detailsTo = text.indexOf(`\r\n--${boundary}`, detailsFrom);
  const bodyFrom = text.indexOf("\r\n\r\n", detailsTo) + 4;
  const bodyTo = bytes.length - `\r\n--${boundary}--`.length;
  return {
    details: JSON.parse(new TextDecoder().decode(bytes.subarray(detailsFrom, detailsTo))) as Partial<DriveFile> & { parents?: string[] },
    body: bytes.slice(bodyFrom, bodyTo),
  };
}

export class FakeGoogle {
  /** The time, for Google and for the app's token holder. Tests move it forward. */
  now = Date.parse("2026-12-06T09:00:00Z");
  /** How Drive is misbehaving right now, if it is. */
  trouble: Trouble | null = null;
  /** Every request Drive received, as "<address>: <METHOD> <path>", with the folder for a listing
   *  ("in F1") and for a new file ("into F1"). "nobody" is a token Drive doesn't accept. */
  readonly requests: string[] = [];
  /** The requests that came with nothing to cut them off: each could keep the app waiting for good. */
  readonly unbounded: string[] = [];
  private readonly folders = new Map<string, Folder>();
  private readonly tokens = new Map<string, { account: GoogleAccount; expiresAt: number }>();
  private made = 0;
  private held: { only: RegExp; arrived: () => void; go: Promise<void> } | null = null;

  /** Keep the next request matching `only` waiting at Drive until `release` is called, so a test
   *  can do something else while the app is in the middle of it. `only` is tested against
   *  "METHOD /path query", e.g. "GET /files 'F1' in parents and appProperties has { key='pfApp'
   *  and value='portfolio' } and trashed = false". `reached` settles once the request has arrived,
   *  and fails if it never does: the check waiting for it then fails, rather than the file hanging. */
  holdNext(only: RegExp): { reached: Promise<void>; release: () => void } {
    let arrived = (): void => {};
    let release = (): void => {};
    const reached = new Promise<void>((yes, no) => {
      const giveUp = setTimeout(() => no(new Error(`fake Google: no request matching ${only} ever arrived`)), 5000);
      arrived = () => {
        clearTimeout(giveUp);
        yes();
      };
    });
    reached.catch(() => {}); // whoever awaits it still gets the failure; nobody waiting is not a crash
    const go = new Promise<void>((r) => (release = r));
    this.held = { only, arrived, go };
    return { reached, release };
  }

  account(email: string): GoogleAccount {
    return { id: `id-of-${email}`, email };
  }

  /** A folder in the Drive of each of `accounts`. Nobody has opened it with the app yet. */
  folder(id: string, name: string, ...accounts: GoogleAccount[]): void {
    this.folders.set(id, { name, inDriveOf: new Set(accounts.map((a) => a.id)), openedBy: new Set(), files: [] });
  }

  /** What the picker does when `account` picks folder `id`: from then on its tokens reach it. */
  open(id: string, account: GoogleAccount): { id: string; name: string } {
    const folder = this.folders.get(id);
    if (!folder?.inDriveOf.has(account.id)) throw new Error(`fake Google: ${account.email} has no folder ${id} to pick`);
    folder.openedBy.add(account.id);
    return { id, name: folder.name };
  }

  /** A new token for `account`, good for an hour. */
  token(account: GoogleAccount): string {
    const token = `token-${++this.made}-${account.email}`;
    this.tokens.set(token, { account, expiresAt: this.now + 3600_000 });
    return token;
  }

  whose(token: string): GoogleAccount | null {
    const grant = this.tokens.get(token);
    return grant && this.now < grant.expiresAt ? grant.account : null;
  }

  /** The files in a folder, all of them or those of one kind, as Google holds them (no account
   *  needed: this is the test looking, not the app). */
  files(id: string, kind?: FileKind): DriveFile[] {
    const files = this.folders.get(id)?.files ?? [];
    return kind ? files.filter((f) => f.appProperties.pfApp === kind) : [...files];
  }

  /** Somebody puts a folder in Drive's bin, or takes it out again. */
  bin(id: string, trashed = true): void {
    this.folders.get(id)!.trashed = trashed;
  }
  /** Somebody deletes every file of one kind from a folder by hand, in Drive itself. */
  discard(id: string, kind: FileKind): void {
    const folder = this.folders.get(id)!;
    folder.files = folder.files.filter((f) => f.appProperties.pfApp !== kind);
  }
  /** Put a file straight into a folder, as another app or person could. */
  drop(id: string, file: Omit<DriveFile, "id">): DriveFile {
    const made = { ...file, id: `file-${++this.made}` };
    this.folders.get(id)!.files.push(made);
    return made;
  }

  /** The requests made since `mark` (a previous `requests.length`) by `account`. */
  requestsBy(account: GoogleAccount, mark = 0): string[] {
    return this.requests.slice(mark).filter((r) => r.startsWith(`${account.email}: `));
  }

  private find(fileId: string, account: GoogleAccount): { folder: Folder; file: DriveFile } | null {
    for (const folder of this.folders.values()) {
      const file = folder.files.find((f) => f.id === fileId);
      if (file) return folder.openedBy.has(account.id) ? { folder, file } : null;
    }
    return null;
  }

  /** Drive's REST API, as much of it as the app uses. */
  readonly fetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init.method ?? "GET";
    const path = url.pathname.replace("/drive/v3", "");
    const fields = url.searchParams.get("fields");
    const file = (f: DriveFile, folder: Folder): unknown =>
      only(fields ?? "id,name", { id: f.id, name: f.name, appProperties: f.appProperties, trashed: f.trashed === true || folder.trashed === true });
    const token = /^Bearer (.+)$/.exec(new Headers(init.headers).get("Authorization") ?? "")?.[1] ?? "";
    const who = this.whose(token);
    const q = url.searchParams.get("q") ?? "";
    const listed = /'([^']+)' in parents/.exec(q)?.[1] ?? "";
    const upload = path === "/upload/files" && method === "POST" ? await uploadParts(init) : null;
    const where = upload ? ` into ${upload.details.parents?.[0] ?? "?"}` : path === "/files" ? ` in ${listed}` : "";
    this.requests.push(`${who?.email ?? "nobody"}: ${method} ${path}${where}`);
    if (!(init.signal instanceof AbortSignal)) this.unbounded.push(`${method} ${path}${where}`);
    const held = this.held;
    if (held?.only.test(`${method} ${path} ${q}`)) {
      this.held = null;
      held.arrived();
      await held.go;
    }

    const hit = this.trouble && (!this.trouble.only || this.trouble.only.test(path)) ? this.trouble : null;
    const trouble = hit?.kind ?? null;
    if (hit?.times !== undefined && --hit.times <= 0) this.trouble = null;
    if (trouble === "offline") throw new TypeError("fetch failed");
    if (trouble === "server-error") return json(500, { error: { code: 500 } });
    if (trouble === "rate-limit") return refusal(403, "userRateLimitExceeded");
    if (trouble === "full" && path.startsWith("/upload/")) return refusal(403, "storageQuotaExceeded");
    if (!who) return refusal(401, "authError");
    if (!/^(\/upload)?\/drive\/v3\//.test(url.pathname)) throw new Error(`fake Drive: no answer for ${method} ${url.pathname}`);

    if (trouble === "lost-answer" || trouble === "asked-twice") {
      const still = this.trouble;
      this.trouble = null;
      await this.fetch(input, init);
      this.trouble = still;
      if (trouble === "lost-answer") throw new TypeError("fetch failed");
    }

    if (path === "/about") return fields ? json(200, only(fields, { user: { emailAddress: who.email, permissionId: who.id } })) : refusal(400, "required");

    if (path === "/files" && method === "GET") {
      const folder = this.folders.get(listed);
      const kinds = [...q.matchAll(/value='([^']+)'/g)].map((m) => m[1]);
      // A folder this account hasn't opened is not refused: it simply has nothing in it.
      const live = /trashed = false/.test(q);
      const seen = folder?.openedBy.has(who.id) ? folder.files.filter((f) => kinds.includes(f.appProperties.pfApp) && !(live && (f.trashed || folder.trashed))) : [];
      const limit = Number(url.searchParams.get("pageSize") ?? 100);
      const listing = seen.slice(0, limit).map(({ id, name, appProperties, trashed }) => ({ id, name, appProperties, trashed: trashed === true || folder?.trashed === true }));
      return json(200, only(fields ?? "files(id,name)", { files: listing, nextPageToken: undefined }));
    }

    if (upload) {
      const { details, body } = upload;
      const folder = this.folders.get(details.parents?.[0] ?? "");
      if (!folder?.openedBy.has(who.id)) return refusal(404, "notFound");
      const made: DriveFile = { id: `file-${++this.made}`, name: details.name ?? "", appProperties: details.appProperties ?? {}, body };
      folder.files.push(made);
      return json(200, file(made, folder));
    }

    const fileId = /^\/(?:upload\/)?files\/([^/]+)$/.exec(path)?.[1];
    if (fileId) {
      // A folder is a file too: asking for one by id is how the app checks an account can open it.
      const folder = this.folders.get(fileId);
      if (method === "GET" && folder?.openedBy.has(who.id)) return json(200, only(fields ?? "id,name", { id: fileId, name: folder.name, trashed: folder.trashed === true }));
      const found = this.find(fileId, who);
      if (!found) return refusal(404, "notFound");
      if (method === "GET") return url.searchParams.get("alt") === "media" ? new Response(found.file.body) : json(200, file(found.file, found.folder));
      if (method === "DELETE") {
        found.folder.files.splice(found.folder.files.indexOf(found.file), 1);
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH") {
        const { details, body } = await uploadParts(init);
        found.file.appProperties = { ...found.file.appProperties, ...details.appProperties };
        found.file.body = body;
        return json(200, file(found.file, found.folder));
      }
    }
    throw new Error(`fake Drive: no answer for ${method} ${path}`);
  };
}

/** Google's sign-in window on one device. The app asks for it; the test says what the person does
 *  in it, before it opens or (for a window left open) afterwards with `answer`. */
export class FakeWindow {
  /** What the app asked the window for, each time it opened. */
  readonly asked: Array<{ prompt?: string; login_hint?: string }> = [];
  readonly client: TokenClient;
  private readonly google: FakeGoogle;
  /** Until a test says what the person does, a window that opens is one no test expected. It ends
   *  at once and says so, where a window left open would keep the whole file waiting. */
  private act: () => void = () => this.client.error_callback?.({ type: "a_window_no_test_expected" });

  constructor(google: FakeGoogle) {
    this.google = google;
    this.client = {
      callback: () => {},
      requestAccessToken: (opts) => {
        this.asked.push(opts ?? {});
        queueMicrotask(() => this.act());
      },
    };
  }

  /** The person signs in as `account`, whatever account the app hinted at. `expiresIn` is what
   *  Google reports as the token's lifetime, in seconds. */
  signsIn(account: GoogleAccount, expiresIn: number | string | undefined = 3599): void {
    this.act = () => this.client.callback({ access_token: this.google.token(account), expires_in: expiresIn });
  }

  /** The window ends without a token, the way Google reports a closed or blocked one. */
  fails(code: string): void {
    this.act = () => this.client.error_callback?.({ type: code });
  }

  /** Google answers, but with an error instead of a token (consent refused). `withToken`: the
   *  answer carries a token as well, which an error makes no less of an error. */
  refuses(error: string, withToken?: GoogleAccount): void {
    this.act = () => this.client.callback({ error, ...(withToken ? { access_token: this.google.token(withToken), expires_in: 3599 } : {}) });
  }

  /** The person leaves the window open and does nothing. */
  staysOpen(): void {
    this.act = () => {};
  }

  /** Carry out, in a window that was left open, whatever was set since. */
  answer(): void {
    this.act();
  }
}

/** The Drive folder picker on one device. The test says which folder the person picks, or that
 *  they cancel; picking is what lets that account's token open the folder. */
export class FakePicker {
  /** How many times the picker was shown. */
  shown = 0;
  /** The address of the account it was shown to, each time. */
  readonly shownTo: string[] = [];
  /** Something that happens once while the picker is open, before the person picks: the app's
   *  other tab doing something meanwhile, say. */
  whileOpen: (() => Promise<void>) | null = null;
  private readonly google: FakeGoogle;
  private choice: string | null = null;

  constructor(google: FakeGoogle) {
    this.google = google;
  }

  picks(folderId: string): void {
    this.choice = folderId;
  }

  cancels(): void {
    this.choice = null;
  }

  /** What the app calls to show the picker. */
  readonly pick = async (_apiKey: string, token: string): Promise<{ id: string; name: string } | null> => {
    this.shown++;
    const who = this.google.whose(token);
    if (!who) throw new Error("fake picker: shown with a token Google doesn't accept");
    this.shownTo.push(who.email);
    const meanwhile = this.whileOpen;
    this.whileOpen = null;
    await meanwhile?.();
    return this.choice === null ? null : this.google.open(this.choice, who);
  };
}

export type TokenStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** localStorage, where the app keeps its Google token so its other tabs can use it. */
export function memoryStorage(): TokenStore & { entries: () => string[] } {
  const kept = new Map<string, string>();
  return {
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => void kept.set(k, v),
    removeItem: (k) => void kept.delete(k),
    entries: () => [...kept.values()],
  };
}

/** As much of IndexedDB as the app's vault key store uses: one store, put / get / delete, each
 *  answering a moment later through the callbacks the caller sets after the call. `rows`: what is
 *  in it, for a test that looks, or puts there what another version of the app would. `write`: how a
 *  write is carried out, for a test in which one goes wrong. */
export interface KeyStore {
  rows: Map<string, unknown>;
  write: (act: () => void, after: (failed?: Error) => void) => void;
  open: () => unknown;
}
export function keyStore(): KeyStore {
  const rows = new Map<string, unknown>();
  const soon = (callback: () => (() => void) | undefined): void => queueMicrotask(() => callback()?.());
  const db = {
    objectStoreNames: { contains: () => true },
    close: () => {},
    transaction: () => {
      const after = (failed?: Error): void => {
        tx.error = failed ?? null;
        (failed ? tx.onerror : tx.oncomplete)?.();
      };
      const tx: { oncomplete?: () => void; onerror?: () => void; error: Error | null; objectStore: () => unknown } = {
        error: null,
        objectStore: () => ({
          put: (row: { id: string }) => store.write(() => void rows.set(row.id, row), after),
          delete: (id: string) => store.write(() => void rows.delete(id), after),
          get: (id: string) => {
            const req: { result: unknown; onsuccess?: () => void } = { result: rows.get(id) };
            soon(() => req.onsuccess);
            return req;
          },
        }),
      };
      return tx;
    },
  };
  const store: KeyStore = {
    rows,
    write: (act, after) => {
      act();
      queueMicrotask(after);
    },
    open: () => {
      const req: { result: unknown; onsuccess?: () => void } = { result: db };
      soon(() => req.onsuccess);
      return req;
    },
  };
  return store;
}

/** A fresh pretend Google, put where the app looks for the real one: `fetch` (the Drive provider
 *  calls it directly) and `indexedDB` (where the vault key is kept between visits; one slot here,
 *  which is enough while no test reloads a device). */
export function pretendGoogle(): FakeGoogle {
  const google = new FakeGoogle();
  globalThis.fetch = google.fetch;
  (globalThis as { indexedDB?: unknown }).indexedDB = keyStore();
  return google;
}

/** One device: its own data, its own sign-in window and picker, its own token store. */
export interface Device {
  store: PortfolioStore;
  sync: SyncController;
  window: FakeWindow;
  picker: FakePicker;
  tokens: ReturnType<typeof memoryStorage>;
  /** The device's database, which outlives a reload of the app. */
  database: StorageAdapter;
}

/** What a device writes to and asks through, for a test in which one of the two fails. */
export interface Wires {
  database: StorageAdapter;
  fetch: typeof fetch;
}

/** The app starting on a device: on a new, empty one, or again on `on` (a reload: the database
 *  and the stored token are still there, nothing that was in memory is). */
async function start(google: FakeGoogle, on?: Device, restoreKey = false, wires?: Wires): Promise<Device> {
  const database = wires?.database ?? on?.database ?? createMemoryStorage(SCHEMA);
  const fetchImpl = wires?.fetch ?? google.fetch;
  const tokens = on?.tokens ?? memoryStorage();
  const store = await createPortfolioStore(database);
  const window = new FakeWindow(google);
  const picker = new FakePicker(google);
  const sync = new SyncController(store, {
    auth: (clientId, deps) =>
      new GoogleAuth(clientId, { ...deps, storage: tokens, tokenClient: async () => window.client, fetchImpl, now: () => google.now }),
    pickFolder: picker.pick,
    fetchImpl,
  });
  // Saving in the background is not what these tests are about: a device publishes only when a
  // test asks it to, so every file in a folder can be accounted for. That goes for the save after an
  // edit and for the one more try 30 s after a sync that failed. A device outlives its section and
  // the app calls whatever `fetch` is there by then, so that try used to write the device's own
  // password file and data into a later section's folder of the same name.
  const background = sync as unknown as { autosaveDebounceMs: number; scheduleRetry: () => void };
  if (typeof background.autosaveDebounceMs !== "number" || typeof background.scheduleRetry !== "function") {
    throw new Error("SyncController's background saving was renamed: switch it off here under its new name");
  }
  background.autosaveDebounceMs = 2 ** 30;
  background.scheduleRetry = () => {};
  if (!on) await store.saveSettings({ drive: { clientId: CLIENT_ID, apiKey: API_KEY } });
  // In the order the app starts in (PortfolioProvider): the key the browser kept is taken up
  // first, and only then is Drive set up. (The app then also compares the phone's password file
  // with the folder's, `reconcileVaultWithFolder`; a test that is about that calls it itself.)
  if (restoreKey) await sync.restoreFromKeystore();
  sync.configureDrive(CLIENT_ID);
  return { store, sync, window, picker, tokens, database };
}

/** A new, empty device with the app's Google client set up and nothing connected. */
export const device = (google: FakeGoogle, wires?: Wires): Promise<Device> => start(google, undefined, false, wires);

/** The app opened once more on `d`, unlocked from the key the browser kept: a reload when the
 *  first is no longer used, a second tab when both are. (The pretend browser keeps ONE key, so
 *  this is for a test with a single vault.) */
export async function openAgain(google: FakeGoogle, d: Device, wires?: Wires): Promise<Device> {
  return start(google, d, true, wires);
}

/** Let work the app started without waiting for it (a look for a note, a tidy-up) finish. */
export async function settle(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
}
