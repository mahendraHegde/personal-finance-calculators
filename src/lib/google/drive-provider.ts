// SyncProvider backed by the Google Drive REST API (v3). Browser-only.
// Snapshots are files in one shared folder; metadata lives in `appProperties`
// so listing is cheap (no bodies downloaded) and "latest" is read from there.

import { countable, type SnapshotMeta, type SyncProvider } from "../sync/types";
import { compareKeyringNewestFirst } from "../crypto/keyring";
import { getJson, isRecord } from "../util/http";
import { googleFetch, type TokenSource } from "./drive-auth";
import { bearer, refusalReason } from "./drive-identity";

const FILES = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

// How long one Drive request may take before it is given up on. A list or a delete answers in a
// second or two. A snapshot going up or coming down on a slow phone connection can take minutes,
// and cutting that off early would mean it never syncs at all.
const QUICK_MS = 30_000;
const TRANSFER_MS = 5 * 60_000;

// Tag every snapshot with this appProperty and query by it (not by filename) —
// a user/Drive-app rename of a file must not hide it from "latest" detection.
const APP_TAG_KEY = "pfApp";
const APP_TAG_VALUE = "portfolio";
// The keyring files (envelope encryption) live in the SAME folder but under a
// distinct tag so the snapshot query never returns them, and vice versa.
const KEYRING_TAG_VALUE = "portfolio-keyring";
// A note that a device has moved its sync to another account or folder, left for the devices that
// still sync here. Its own tag again, so neither listing above ever returns it.
const MOVED_TAG_VALUE = "portfolio-moved";

/** The Drive query clause for "this app's files of one kind" (see the tags above). */
const tagged = (value: string): string => `appProperties has { key='${APP_TAG_KEY}' and value='${value}' }`;

/** A device's note that it now syncs somewhere else. Written by one device, read by the others:
 *  everything in it comes from a file anyone with the folder could have edited. */
export interface MoveNotice {
  /** When, as an ISO timestamp. */
  at: string;
  /** The device that moved, so it never reads its own note back as news. */
  deviceId: string;
  /** The Google account it moved to. */
  to: string;
}

interface DriveFile {
  id: string;
  name: string;
  appProperties?: Record<string, string>;
}

function metaToProps(meta: Omit<SnapshotMeta, "id" | "name"> | Partial<SnapshotMeta>): Record<string, string> {
  const p: Record<string, string> = {};
  if (meta.version !== undefined) p.version = String(meta.version);
  if (meta.author !== undefined) p.author = meta.author;
  if (meta.deviceId !== undefined) p.deviceId = meta.deviceId;
  if (meta.savedAt !== undefined) p.savedAt = meta.savedAt;
  if (meta.schemaVersion !== undefined) p.schemaVersion = String(meta.schemaVersion);
  if (meta.appVersion !== undefined) p.appVersion = meta.appVersion;
  return p;
}

/** An app version as this app writes one ("1.2.0", "dev"). The property is untrusted (anyone with
 *  the folder can edit it), so anything else reads as unknown. */
function appVersionOf(v: string | undefined): string | undefined {
  return v !== undefined && /^(dev|\d{1,4}\.\d{1,4}\.\d{1,4})$/.test(v) ? v : undefined;
}

/** Coerce an untrusted numeric appProperty to a finite number (default 0). A
 *  non-numeric value (manual Drive edit, older/newer build, partial write) would
 *  otherwise become NaN and poison version math — NaN disables the pull-before-
 *  push guard (`NaN > x` is false), wedges `dirty` forever (`NaN !== NaN`), and
 *  gets written back to Drive as the string "NaN", corrupting it for everyone. */
function finiteNum(v: string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function fileToMeta(f: DriveFile): SnapshotMeta {
  const p = f.appProperties ?? {};
  return {
    id: f.id,
    name: f.name,
    version: countable(Number(p.version)) ?? 0,
    author: p.author ?? "",
    // An untagged snapshot (manual upload, older/future build, edited
    // appProperties) gets a unique per-file sentinel — never "". This guarantees
    // it sorts as FOREIGN in the sync guard (a blank id could otherwise collapse
    // into "own history" and skip the pull-before-push overwrite check).
    deviceId: p.deviceId || `__untagged:${f.id}`,
    savedAt: p.savedAt ?? "",
    schemaVersion: finiteNum(p.schemaVersion),
    ...(appVersionOf(p.appVersion) === undefined ? {} : { appVersion: appVersionOf(p.appVersion) }),
  };
}

/** Is `at` a timestamp exactly as this app writes one (`toISOString`)? Notes are ordered, and
 *  dismissed, by comparing these as text, and that is the order of time for this one form only.
 *  Anything else in that place (it is a file property anyone with the folder can edit) would be
 *  shown as "Invalid Date" and, once dismissed, could outrank every genuine note after it. */
function isTimestamp(at: string): boolean {
  const ms = Date.parse(at);
  return Number.isFinite(ms) && new Date(ms).toISOString() === at;
}

/** Read a note's file. Null when it isn't one: the text is cut short too, since it is shown. */
export function parseMoveNotice(bytes: Uint8Array): MoveNotice | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(v)) return null;
    const text = (x: unknown): string => (typeof x === "string" ? x.slice(0, 120) : "");
    const notice: MoveNotice = { at: text(v.at), deviceId: text(v.deviceId), to: text(v.to) };
    return notice.to !== "" && Number.isFinite(Date.parse(notice.at)) ? notice : null;
  } catch {
    return null;
  }
}

/** How many pages with no file on them `folderHasSyncData` reads before it gives up: far more
 *  than Drive sends, and an end to a listing that keeps promising one more page. */
const MAX_EMPTY_PAGES = 50;

/** Does `folderId` already hold this app's sync files (snapshots or keyrings), as `token`'s
 *  account sees it? Throws when Drive can't be asked: "no" is only ever an answer, never a guess. */
export async function folderHasSyncData(token: string, folderId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const q = encodeURIComponent(`'${folderId}' in parents and (${tagged(APP_TAG_VALUE)} or ${tagged(KEYRING_TAG_VALUE)}) and trashed = false`);
  // Every page until one has a file: Drive may answer a filtered list with an EMPTY page and a
  // token for the next one, and "no files on the first page" read as "an empty folder" would
  // promise a fresh start in a folder that holds somebody's data.
  let pageToken = "";
  for (let asked = 0; asked < MAX_EMPTY_PAGES; asked++) {
    const page = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const body = await getJson(fetchImpl, `${FILES}?q=${q}&fields=nextPageToken,files(id)&pageSize=10${page}`, { headers: bearer(token) });
    if (isRecord(body) && Array.isArray(body.files) && body.files.length > 0) return true;
    pageToken = isRecord(body) && typeof body.nextPageToken === "string" ? body.nextPageToken : "";
    if (!pageToken) return false;
  }
  // Still no answer: neither "empty" nor "has data" may be made of it.
  throw new Error("Drive didn't finish listing the folder");
}

/** The account's Google storage has no room for another file. Trying again helps only once the person
 *  has made some, so this says so. Its message is the whole explanation, ready to show. */
export class DriveFullError extends Error {
  constructor() {
    super(
      "Your Google Drive is full, so nothing can be sent there. Your changes are saved on this device. Free some space in your Google account (mail and photos count too), then tap Sync now in Settings.",
    );
    this.name = "DriveFullError";
  }
}

/** The folder is in Drive's bin. Nothing in it is listed there, so it looks empty, and Drive still
 *  takes a file into it that no other device would ever see. Its message is ready to show. */
export class FolderInBinError extends Error {
  constructor() {
    super("The folder is in Google Drive's bin. Take it out to go on syncing. Your changes are saved on this device.");
    this.name = "FolderInBinError";
  }
}

/** What an upload that Drive refused fails with: `what` and the status, unless the account is full. */
async function uploadError(res: Response, what: string): Promise<Error> {
  if (res.status === 403 && (await refusalReason(res)) === "storageQuotaExceeded") return new DriveFullError();
  return new Error(`${what} failed: ${res.status}`);
}

export class DriveSyncProvider implements SyncProvider {
  private readonly auth: TokenSource;
  private readonly folderId: string;
  private readonly syncedHere: () => boolean;

  /** `syncedHere`: has this device sent to the folder, or loaded from it? Then it can't be empty. */
  constructor(auth: TokenSource, folderId: string, syncedHere: () => boolean = () => false) {
    this.auth = auth;
    this.folderId = folderId;
    this.syncedHere = syncedHere;
  }

  /** A token Google refuses is dropped and the request fails: never a popup in the background
   *  (that was the chooser on every refresh, and the popup failures on Windows). The user
   *  reconnects with a tap (the Reconnect button in the banner or in Settings). */
  private req(url: string, init: RequestInit = {}, timeoutMs: number = QUICK_MS): Promise<Response> {
    return googleFetch(this.auth, url, init, timeoutMs);
  }

  /** Page through ALL files in the folder carrying the given app tag — over years
   *  a folder can exceed one page, and missing later pages would hide the newest
   *  file. Shared by snapshot listing and keyring listing. */
  private async queryFiles(tagValue: string): Promise<DriveFile[]> {
    const q = encodeURIComponent(
      `'${this.folderId}' in parents and ${tagged(tagValue)} and trashed = false`,
    );
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const tok = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
      const url = `${FILES}?q=${q}&fields=nextPageToken,files(id,name,appProperties)&pageSize=1000${tok}`;
      const res = await this.req(url);
      if (!res.ok) throw new Error(`Drive list failed: ${res.status}`);
      const body = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string };
      files.push(...(body.files ?? []));
      pageToken = body.nextPageToken;
    } while (pageToken);
    return files;
  }

  /** The snapshots in the folder. None of them where this device has synced before: Drive is asked
   *  whether the folder is in its bin. Only then, so that a normal sync asks nothing more. An answer
   *  that doesn't come fails the listing: "empty" would have the caller send its data there. */
  async list(): Promise<SnapshotMeta[]> {
    const files = await this.queryFiles(APP_TAG_VALUE);
    if (files.length === 0 && this.syncedHere()) {
      const res = await this.req(`${FILES}/${encodeURIComponent(this.folderId)}?fields=trashed`);
      // 404: no such folder for this account. Drive refuses the upload itself.
      if (!res.ok && res.status !== 404) throw new Error(`Drive folder check failed: ${res.status}`);
      const folder: unknown = res.ok ? await res.json() : null;
      if (isRecord(folder) && folder.trashed === true) throw new FolderInBinError();
    }
    return files.map(fileToMeta);
  }

  // -- keyring (envelope encryption) ---------------------------------------
  // The folder's shared keyring is stored as its own immutable, versioned files
  // (tag KEYRING_TAG_VALUE). Latest = max version, same as snapshots. Deterministic
  // id tiebreak so every device agrees on the winner when two share a version.

  /** Cheap listing of keyring files (id + version only). */
  async listKeyrings(): Promise<{ id: string; version: number; dekId?: string }[]> {
    return (await this.queryFiles(KEYRING_TAG_VALUE)).map((f) => ({
      id: f.id,
      version: finiteNum(f.appProperties?.version),
      // Non-secret DEK identity mirrored into appProperties so a device can detect a
      // concurrent DEK ROTATION (a reset) from the cheap listing, without downloading
      // every keyring body. Untrusted metadata → used ONLY as a conservative signal
      // (triggers a safe drop + re-unlock), never as the sole basis for adoption.
      dekId: f.appProperties?.dekId,
    }));
  }

  /** Create a NEW keyring file at `version` (immutable — never overwrite an
   *  existing one; latest-wins by version like snapshots). `dekId` is mirrored into
   *  appProperties for cheap concurrent-rotation detection (see listKeyrings). */
  async putKeyring(
    version: number,
    dekId: string,
    data: Uint8Array,
  ): Promise<{ id: string; version: number }> {
    const metadata = {
      name: `pf-keyring-${version}.pfkeyring`,
      parents: [this.folderId],
      appProperties: { [APP_TAG_KEY]: KEYRING_TAG_VALUE, version: String(version), dekId },
    };
    const { body, boundary } = this.multipart(metadata, data);
    const res = await this.req(`${UPLOAD}?uploadType=multipart&fields=id,appProperties`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    if (!res.ok) throw await uploadError(res, "Drive keyring create");
    const f = (await res.json()) as DriveFile;
    return { id: f.id, version: finiteNum(f.appProperties?.version) };
  }

  /** Keep the `keep` highest-version keyrings, delete the rest. Safe for ANY
   *  device to run: an older keyring is strictly superseded (it wraps the SAME
   *  invariant DEK under an older-or-equal passphrase), so deleting it never loses
   *  data — unlike snapshots, which can hold unmerged foreign edits. Best effort. */
  async pruneKeyrings(keep: number): Promise<void> {
    const metas = await this.listKeyrings();
    if (metas.length <= keep) return;
    const sorted = [...metas].sort(compareKeyringNewestFirst);
    for (const m of sorted.slice(keep)) {
      try {
        await this.remove(m.id);
      } catch {
        // transient delete failure — a later prune retries
      }
    }
  }

  // -- "sync moved" notes ---------------------------------------------------

  /** Leave a note in this folder that a device has moved its sync elsewhere, and return the
   *  note's file id. The details go in the file's body: an app property holds 124 bytes at most,
   *  less than an address can be. */
  async putMoveNotice(notice: MoveNotice): Promise<string> {
    const metadata = {
      name: `pf-sync-moved-${notice.at}.json`,
      parents: [this.folderId],
      appProperties: { [APP_TAG_KEY]: MOVED_TAG_VALUE, at: notice.at },
    };
    const { body, boundary } = this.multipart(metadata, new TextEncoder().encode(JSON.stringify(notice)));
    const res = await this.req(`${UPLOAD}?uploadType=multipart&fields=id`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    if (!res.ok) throw new Error(`Drive note create failed: ${res.status}`);
    return ((await res.json()) as { id: string }).id;
  }

  /** The notes in this folder (file id and when), newest first. A note whose listed time isn't
   *  one (see `isTimestamp`) is left out: it can't be placed among the others. */
  async listMoveNotices(): Promise<{ id: string; at: string }[]> {
    return (await this.queryFiles(MOVED_TAG_VALUE))
      .map((f) => ({ id: f.id, at: f.appProperties?.at ?? "" }))
      .filter((note) => isTimestamp(note.at))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }

  async download(id: string): Promise<Uint8Array> {
    const res = await this.req(`${FILES}/${id}?alt=media`, {}, TRANSFER_MS);
    if (!res.ok) throw new Error(`Drive download failed: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  private multipart(metadata: object, data: Uint8Array): { body: Blob; boundary: string } {
    // Random boundary so it can't collide with the (encrypted) body bytes.
    const boundary = `pfdb-${crypto.randomUUID()}`;
    const head =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`;
    const tail = `\r\n--${boundary}--`;
    return {
      body: new Blob([head, data, tail]),
      boundary,
    };
  }

  async create(meta: Omit<SnapshotMeta, "id">, data: Uint8Array): Promise<SnapshotMeta> {
    const metadata = {
      name: meta.name,
      parents: [this.folderId],
      // Include the app tag so list() finds it by property, not by filename.
      appProperties: { ...metaToProps(meta), [APP_TAG_KEY]: APP_TAG_VALUE },
    };
    const { body, boundary } = this.multipart(metadata, data);
    const res = await this.req(
      `${UPLOAD}?uploadType=multipart&fields=id,name,appProperties`,
      { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body },
      TRANSFER_MS,
    );
    if (!res.ok) throw await uploadError(res, "Drive create");
    return fileToMeta((await res.json()) as DriveFile);
  }

  async update(id: string, meta: Partial<SnapshotMeta>, data: Uint8Array): Promise<void> {
    const metadata = { appProperties: metaToProps(meta) };
    const { body, boundary } = this.multipart(metadata, data);
    const res = await this.req(
      `${UPLOAD}/${id}?uploadType=multipart`,
      { method: "PATCH", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body },
      TRANSFER_MS,
    );
    if (!res.ok) throw await uploadError(res, "Drive update");
  }

  async remove(id: string): Promise<void> {
    // 404 = already gone (another device pruned it) → treat as success.
    const res = await this.req(`${FILES}/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`Drive delete failed: ${res.status}`);
  }
}
