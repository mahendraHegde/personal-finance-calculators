// Browser-only orchestration of vault unlock + Google Drive sync on top of the
// (framework-agnostic) store. Kept separate from the store so the store stays
// testable and the Google/crypto code is isolated.
//
// Flow: setup/unlock vault → configure Drive (client id + api key) → pick the
// shared folder → push session snapshots (autosave) / pull-and-diff on demand.

import { latestSnapshot, type Codec, type SnapshotMeta } from "../../../lib/sync/types";
import { SyncEngine } from "../../../lib/sync/engine";
import { diffDatasets, type DatasetDiff, type Keyed } from "../../../lib/sync/diff";
import {
  applyChoices,
  baselineClaim,
  carriedOut,
  findDeletions,
  forgottenInstant,
  mayBeForgotten,
  planMerge,
  rowsBack,
  snapshotKey,
  unincorporatedFiles,
  type OwnFiles,
  type ConflictChoice,
  type DeletionChoice,
  type MergeDeletion,
  type MergePlan,
} from "../../../lib/sync/merge";
import { beforeForgotten, combineDeletions, deletionKey, everDeleted, laterForgotten } from "../../../lib/sync/deletions";
import { maybeTwice, type MaybeTwice } from "../domain/recorded-twice";
import { recordWhole } from "../domain/references";

/** Has this device never pulled or merged in its folder (a new device, or one just moved there)?
 *  Then its first merge suggests keeping what the other device deleted there: those rows were
 *  never in that folder to be deleted (see `MergeContext.joining`). */
const joiningFolder = (sync: { lastSyncedVersion: number; seenSnapshots: readonly string[] }): boolean =>
  sync.lastSyncedVersion === 0 && sync.seenSnapshots.length === 0;

/** A previewed merge: the plan the user reviews, plus the version bookkeeping the commit
 *  needs (see previewMerge). Passed back to commitMerge unchanged. */
export interface MergePreview {
  doc: SnapshotDoc;
  plan: MergePlan;
  /** PERSISTED version bookkeeping when the plan was computed — revalidated inside the write
   *  lock. Persisted (not in-memory) so a second tab's writes are visible to the check. */
  base: VersionFingerprint;
  /** Remote version this merge reconciles, or null when it can't be safely acknowledged.
   *  Only an OPTIMISATION now (it prunes the seen-log); publishability rests on `seenKey`. */
  seenRemoteVersion: number | null;
  /** `<fileId>@<version>` of the snapshot being merged — recorded even when the watermark
   *  can't move, so successive merges accumulate until nothing is outstanding. */
  seenKey: string | null;
  /** Other files still holding data this merge did NOT incorporate. When > 0 the merge stays
   *  local and the user must reconcile those too — surfaced so the UI can say which. */
  outstandingOthers: number;
  /** Why this merge can't be published yet, so the UI explains the RIGHT reason rather than
   *  blaming the folder listing for every case. `null` = it can be. */
  ackBlocked: "outstanding" | "unavailable" | null;
  /** The listing this preview was computed from, and when — so `commitMerge` can recount it after
   *  the write instead of republishing a pre-merge number under a fresh timestamp. */
  listing: Listing | null;
  /** What the merged snapshot already holds (its provenance, widened with its author's own files
   *  in the listing), so the commit records exactly what the preview counted. */
  inherit?: SnapshotProvenance;
  /** What the merge may keep from both devices although it is the same thing, by the choices made (BUG-130). */
  twice?: MaybeTwice[];
}
import {
  createDekCodec,
  createEncryptedCodec,
  createPlainCodec,
  encodeBackup,
  encryptedFormat,
  isEncryptedFile,
  isNewerFormat,
  namedFormat,
  readEmbeddedKeyring,
} from "../../../lib/crypto/codec";
import { bytesToUtf8 } from "../../../lib/crypto/base64";
import type { KdfParams } from "../../../lib/crypto/vault";
import { decryptJson, deriveKey, generateDek, keyPrint, newSalt, unwrapDek, wrapDek } from "../../../lib/crypto/vault";
import {
  compareKeyringNewestFirst,
  encodeKeyring,
  KEYRING_FORMAT,
  newestKeyring,
  parseKeyring,
  validateKeyring,
  type Keyring,
} from "../../../lib/crypto/keyring";
import { clearVaultKey, loadVaultKey, nameVaultKey, saveVaultKey } from "../../../lib/crypto/keystore";
import { GoogleAuth, pickFolder, SignInRequiredError, type AuthDeps, type Grant, type TokenSource } from "../../../lib/google/drive-auth";
import { canOpen, WrongAccountError, type GoogleAccount } from "../../../lib/google/drive-identity";
import { DriveFullError, DriveSyncProvider, FolderInBinError, folderHasSyncData, parseMoveNotice, type MoveNotice } from "../../../lib/google/drive-provider";
import { SheetsOracle } from "../../../lib/google/sheets-oracle";
import { isNetworkFailure } from "../../../lib/util/http";
import { newId } from "../../../lib/util/id";
import { readDocument, UNUSABLE, UnusableFileError } from "../model/read-document";
import { docSchemaVersion, SCHEMA } from "../model/schema";
import type { AppSettings, SnapshotDoc, SnapshotProvenance } from "../model/types";
import { todayIso } from "../../../lib/util/format";
import { mergeResult } from "./merge-result";
import { makeFxAt } from "../domain/fx-history";
import { alignFor, deletionsFor, isUndoGone, isWrittenButNotReloaded, madeAgain, recomputedFields, recurringIn, remembered, sameStay, stayIn, SyncTargetChangedError, type PortfolioStore, type SyncStay, type SyncTargetIds, type VersionFingerprint } from "./store";
import { indexedDbUndoKeeper, timedUndoKeeper, type MergeUndoKeeper, type MergeUndoMark } from "./merge-undo";

/** How long a call to the undo copy may take before it counts as failed (`timedUndoKeeper`).
 *  Long enough for a copy of 200,000 transactions on a slow phone. */
const UNDO_TIMEOUT_MS = 20_000;
import { SYNC } from "../../../config";
import { APP_VERSION } from "../../../version";
import { devicesBehind, type DeviceBehind } from "../domain/corrections";
import { errorWords } from "./failed-writes";

/** Known plaintext encrypted under the vault key so a passphrase can be proven
 *  correct (a wrong passphrase must never become "ready" and poison the folder
 *  with snapshots written under the wrong key). */
const VAULT_SENTINEL = "pf-vault-check-v1";

// --- per-tab session resume (sessionStorage: survives refresh, clears on tab
// close) so a reload keeps writing the SAME snapshot file. ----------------------
// v2 suffix: the record shape changed (salt → dekId) with envelope encryption;
// a bumped key makes an old tab's pre-v2 record be ignored (fails safe to a fresh
// session file) instead of resuming with a missing dekId.
const SESSION_RESUME_KEY = "pf-sync-session-v2";
interface SessionResume {
  startIso: string;
  folderId: string | null;
  /** DEK identity (envelope encryption): the folder-DATA identity, unchanged
   *  across password changes. A password change must NOT reset the session file
   *  (same DEK → same snapshots), so we track the dekId, not the KDF salt. */
  dekId: string | null;
  /** The stay in that folder the file was written in (`AppSettings.joinedAtVersion`; absent in a
   *  record from before stays were told apart, which means the only one there had been). */
  joinedAt?: number;
  fileId: string | null;
}
function readSessionResume(): SessionResume | null {
  try {
    const raw = sessionStorage.getItem(SESSION_RESUME_KEY);
    return raw ? (JSON.parse(raw) as SessionResume) : null;
  } catch {
    return null;
  }
}
function writeSessionResume(s: SessionResume): void {
  sessionStorage.setItem(SESSION_RESUME_KEY, JSON.stringify(s));
}

/** Lets go of a hold on card auto-pay (`SyncController.holdAutopay`). `handBack`, when there, is
 *  for a review attempt that opened nothing: see `holdAutopay`. */
export type AutopayHold = (() => void) & { handBack?: () => void };

export type SyncPhase = "no-vault" | "locked" | "no-folder" | "ready" | "syncing" | "error";

/** How far ahead of this device's clock a "sync moved" note may be dated and still be believed:
 *  clocks differ by minutes, not by days. */
const MOVE_NOTE_CLOCK_SLACK_MS = 24 * 3600_000;

/** Web Locks name held while a tab runs a sync (see `runSyncAlone`). Not the store's write lock:
 *  a sync waits on Google, and the other tabs' edits must not wait with it. */
const SYNC_RUN_LOCK = "portfolio-sync-run";

/** The part of the Web Locks API used here: `ifAvailable` hands the callback null when the lock
 *  is held elsewhere, instead of waiting. */
interface WebLocks {
  request?: (name: string, options: { ifAvailable: boolean }, cb: (lock: object | null) => Promise<void>) => Promise<void>;
  /** The locks held at this moment, by any tab of the app. */
  query?: () => Promise<{ held?: Array<{ name?: string }> }>;
}

/** What the look on coming back adds to the look on start (item I-2). */
export type ReturnLook = {
  /** Called once, just before the look downloads a snapshot to decide what to do with it: the
   *  shell makes the screen wait from then on. A look that finds nothing new, or that already
   *  knows a review is needed, downloads nothing and never calls it. */
  beforeDownload?: () => void;
  /** Whether the app went out of sight while the look ran. A download given up on then may have
   *  run out of time because the device put the page to sleep, not because it is slow, so it isn't
   *  remembered as too slow: the next return downloads it again. Without it, one given up on is
   *  remembered. */
  wentOutOfSight?: () => boolean;
};

/** `ReturnLook` as the controller runs it: also whether a review has opened since the look began
 *  (the screen takes taps while the look lists, so Review now can be tapped meanwhile). The look
 *  then leaves the snapshot to that review rather than loading it underneath. */
type ReturnLookRun = ReturnLook & {
  reviewOpened: () => boolean;
  /** Set by the look when it left the snapshot to a review that opened meanwhile: that review holds
   *  auto-pay itself, so the look takes no hold of its own for it. If that review then opens
   *  nothing (the folder couldn't be read), auto-pay goes free when it ends: a card payment due
   *  meanwhile is recorded, and the next try is a merge rather than a load. */
  leftToReview?: boolean;
};

/** A look that downloaded the newest unread snapshot, on a device with nothing unsent, and either
 *  found that it needs a review (something in it was removed or changed, or it is from a newer
 *  version of the app), or got it only after the screen had stopped waiting for it (a download
 *  slower than the look's time limit), or that it can't be used (`problem` is what to say). Kept in
 *  memory only, so that a later look on coming back says "review" without downloading the same
 *  snapshot again: the standing notice offers it, and Review now has no time limit. The answer can
 *  only change when that snapshot, or this device's data or sync record, does. */
type ReviewVerdict = { fileId: string; version: number; base: VersionFingerprint; stay: SyncStay | undefined; problem?: SyncStatus["problem"] };

/** Why `lookOnReturn` didn't look. */
export type ReturnLookSkipped =
  /** No folder, locked, no password, or already syncing or in error: the look can't load anything,
   *  or a run that can is already under way. */
  | "not-ready"
  /** Google signed the app out: the look can't list the folder until Reconnect. */
  | "signed-out"
  /** A review of another device's data is open, or a look has just asked for one. */
  | "review-open"
  | "offline"
  /** Another tab of the app is sending: its new file, not yet recorded as this device's, would be
   *  counted as another device's. */
  | "other-tab";

/** The CLAUSE for each recurring failure, in one place. The surfaces compose it differently (a
 *  banner explains what happens next, a tooltip is a fragment), but a user who hits the same
 *  problem twice in a session must not be given two different names for it. */
export const SYNC_TEXT = {
  authExpired: "Google sign-in expired",
  unreachable: "Couldn't reach the shared folder",
} as const;

/** The browser refused a write because the device's storage is full. */
export const isDiskFull = (e: unknown): boolean => e instanceof Error && e.name === "QuotaExceededError";

export interface SyncStatus {
  phase: SyncPhase;
  message?: string;
  /** True only when the error is specifically a sign-in/token failure — the UI
   *  shows "Reconnect Google" for this, NOT for a conflict / data-loss / vault
   *  error (those need "Pull latest", and Reconnect can't resolve them). */
  needsAuth?: boolean;
  /** The last time we LOOKED at the folder, as one indivisible fact: when, and either how many
   *  snapshots were unincorporated or that we couldn't see it.
   *
   *  Deliberately not three fields. As `behind` / `lastCheckedAt` / `unreachable` they were three
   *  projections of a single observation, written from five call sites — and two of them published
   *  one projection from an observation that didn't support the others (a fresh timestamp on a
   *  stale count; a count measured against state the write then destroyed). Every bug in this area
   *  had that shape. Written by `observed()`, which recomputes the count itself, and recounted by
   *  `recount()` against the same listing when another tab's write was reloaded. */
  lastCheck?: { at: string; behind: number } | { at: string; unreachable: true };
  /** Version of a snapshot applied WITHOUT the user asking (the startup gate's automatic lane),
   *  so the UI can acknowledge it. Live status rather than the gate's one-shot result, because the
   *  write can land after the gate has already given up waiting. */
  appliedVersion?: number;
  /** The raw error text, for the pill's tooltip and debugging — never the banner, which needs a
   *  sentence a person can act on. Cleared whenever a new `message` is set, so a stale error can't
   *  be mis-attributed to a later, unrelated one. */
  detail?: string;
  /** A problem the STARTUP CHECK found. Separate from `message` because the check deliberately
   *  leaves `phase` alone (a failed read must not gate autosave), and the notice's error branch is
   *  keyed on `phase === "error"` — so anything written to `message` here reached a tooltip and
   *  nowhere else. Cleared by the next successful check.
   *
   *  It CARRIES its own `detail` rather than borrowing the top-level one: clearing the sentence
   *  and leaving the diagnostic behind re-attached "decrypt failed: bad MAC" to whatever notice
   *  showed next. A diagnostic that can outlive its sentence will. */
  problem?: { text: string; detail?: string };
  /** Why the last attempt to connect Google didn't work, as a sentence to show beside Reconnect
   *  (another account was picked, the window was blocked). It explains a need to reconnect and
   *  lasts no longer than that need: cleared when the next attempt starts, and whenever
   *  `needsAuth` goes (see `set`), however the device came to be signed in again. */
  authProblem?: string;
  /** True while the folder is looked at again after a reconnect or a change of account: the shell
   *  holds editing back for it, exactly as it does on start. */
  rechecking?: boolean;
  /** A note another device left in this folder: it syncs somewhere else now. */
  moved?: MoveNotice;
  /** The last merge on this device, while it can be undone (item B). Offered only while the
   *  stored data counter is still `dataSeqAfter` and the device is on the same folder; `undoMerge`
   *  checks both again in the write lock. */
  undo?: MergeUndoMark;
  /** True while card auto-pay must not record anything: a review of another device's data is open,
   *  or the look at the folder has just asked for one (BUG-81). A payment recorded first would be
   *  worked out from this device's card settings, which the review may be about to change, and
   *  would be a change under the review's starting point (BUG-80). Lives in this tab's memory only;
   *  `holdAutopay` takes it. */
  autopayHeld?: boolean;
}

/** The pieces of Google the controller builds or calls itself. They default to the real thing;
 *  tests pass their own. */
export interface SyncDeps {
  auth?: (clientId: string, deps: Pick<AuthDeps, "account">) => GoogleAuth;
  provider?: (auth: GoogleAuth, folderId: string) => DriveSyncProvider;
  pickFolder?: typeof pickFolder;
  fetchImpl?: typeof fetch;
  /** Where the copy for undoing a merge is kept (`merge-undo.ts`). Defaults to the browser's
   *  IndexedDB when there is one; null keeps none, and merges can't be undone. */
  mergeUndo?: MergeUndoKeeper | null;
  /** How long the hold on auto-pay that a look asking for a review takes lasts when no review
   *  claims it (`holdAutopay`). Defaults to a minute; tests pass a shorter one. */
  reviewHoldMs?: number;
  /** How long a look on coming back may take before the shell is let go without its answer
   *  (`lookOnReturn`). Defaults to the look on start's 8 seconds; tests pass a shorter one. */
  returnLookMs?: number;
}

/** How long the look's hold on auto-pay waits for the review it asked for (see `holdAutopay`). */
const REVIEW_HOLD_MS = 60_000;

/** The longest that what the app adds by itself waits for the first look at the sync folder (see
 *  `SyncController.afterFirstLook`). The look gives up on the folder after 8 seconds by itself. */
export const FIRST_LOOK_WAIT_MS = 30_000;

/** How long the shell waits for a look at the folder (on start, or on coming back) before it lets
 *  the person carry on without its answer. */
export const STARTUP_LOOK_MS = 8000;

/** Does the folder hold a file with this device's id above `version`, the highest this database
 *  has reached? Only another copy of the device can have written it (a copied browser profile,
 *  see `OwnFiles`), and only being above our version keeps it unread: an Undo merge, which raises
 *  the version over everything published, would excuse it as this device's own. So a merge that
 *  sees one keeps no copy to undo, and an undo that sees one is refused. No listing: it can't be
 *  told, so the answer is yes. */
function twinAbove(files: readonly SnapshotMeta[] | null, deviceId: string, version: number): boolean {
  if (!files) return true;
  return files.some((f) => f.deviceId === deviceId && f.version > version);
}

/** The same stored version bookkeeping. */
function sameFingerprint(a: VersionFingerprint, b: VersionFingerprint): boolean {
  return a.localVersion === b.localVersion && a.lastSyncedVersion === b.lastSyncedVersion && a.dataSeq === b.dataSeq;
}

/** What a device syncs with: the Google account and the folder, when it has one of each. */
export interface SyncTarget {
  account?: GoogleAccount;
  folder?: { id: string; name: string };
}

/** Does a change that names `folder` take a device out of the folder it syncs with (`from`)?
 *  Picking that same folder again, for another account, is not a move: nothing is left behind, so
 *  no note is left there either. One rule for the switch itself and for what the dialog says the
 *  switch will do. */
export function leavesFolder(from: SyncTarget, folder: { id: string } | undefined): boolean {
  return folder !== undefined && from.folder !== undefined && from.folder.id !== folder.id;
}

/** What choosing another Google account would mean for this device, worked out before anything
 *  changes. `grant` is that account's token, not in use until the switch is confirmed. `from` is
 *  what the device synced with when that was worked out: it is what the confirm step shows as
 *  "now", and the switch is refused if it is no longer so by then. */
export type AccountChoice =
  /** The account this device already syncs with. */
  | { kind: "same"; account: GoogleAccount }
  /** It can sync where this device does now (it can open the folder, or none is connected yet). */
  | { kind: "keeps-folder"; grant: Grant; from: SyncTarget }
  /** It can't open the current folder: one has to be picked in its own Drive. */
  | { kind: "needs-folder"; grant: Grant; from: SyncTarget };

/** Outcome of the startup check, so the shell knows whether to let the user in.
 *
 *  The shell acts on the `kind` alone: `review` opens the diff, and `refundsCheckSlot` (in
 *  `sync-readings.ts`, where it is tested) decides which outcomes give back the one-check-per-start
 *  slot. The rest are informational — everything the UI SHOWS comes from
 *  live `SyncStatus`, never from this result, so the two can't drift.
 *
 *  Deliberately read-only apart from ONE narrow write (`applied`): a device that has just been
 *  opened is the most likely to be stale, and finding that out after an edit turns a free
 *  fast-forward into a merge the user has to reason about. */
export type StartupCheck =
  /** Looked, and nothing in the folder is newer. */
  | { kind: "up-to-date" }
  /** No folder configured, so there was nothing to look at. Distinct from `up-to-date` because
   *  the shell spends its one check per app start on the answer: a session that STARTS without a
   *  folder and picks one a minute later must still get a gate for it — that is the moment a
   *  folder is most likely to hold family data this device has never seen. */
  | { kind: "no-folder" }
  /** A pure addition was applied automatically (local was clean, nothing removed or modified). */
  | { kind: "applied" }
  /** Needs a human: something would be removed or rewritten, or this device has unsynced work. */
  | { kind: "review" }
  /** Behind, but the vault is locked so snapshots can't be decoded — only listed. */
  | { kind: "locked-behind" }
  /** Couldn't reach the folder (offline, sign-in expired, timeout). Work continues locally. */
  | { kind: "unavailable" };

/** A settings change that is made only while the device, as STORED, is on `stay`: worked out
 *  inside the settings write's own lock, and refused there (`SyncTargetChangedError`) when
 *  another tab has moved the device since. `undefined`: the device had no folder when the change
 *  was worked out, and the change is refused once it has one. */
function onlyOn(stay: SyncStay | undefined, patch: Partial<AppSettings>): (stored: AppSettings) => Partial<AppSettings> {
  return (stored) => {
    if (!sameStay(stayIn(stored), stay)) throw new SyncTargetChangedError();
    return patch;
  };
}

/** Refuse to put `file` on the device's record (`now`) when another tab has changed that since `at`, where
 *  the step that made the file began: the folder, or the password file. Tabs share the record, so a password
 *  set or changed in another one while this step was at work stays (BUG-203). */
function stillAt(now: OnRecord, at: OnRecord, file: Keyring): void {
  if (!sameStay(now.stay, at.stay)) throw new SyncTargetChangedError();
  if (!sameFile(now.file, at.file) && !sameFile(now.file, file)) throw new Error(PASSWORD_MOVED);
}

/** `file` as the device's password file, checked inside the settings write's own lock (`stillAt`). */
function newFile(at: OnRecord, file: Keyring): (stored: AppSettings) => Partial<AppSettings> {
  return (stored) => {
    stillAt({ stay: stayIn(stored), file: stored.vaultKeyring }, at, file);
    return { vaultKeyring: file, vaultKdf: undefined, vaultCheck: undefined };
  };
}

/** A sync found that this device's key is not the folder's, and the device has let go of it: the
 *  folder's password is needed now. Not a sync that failed and is worth trying again. */
export class KeyNotThisFoldersError extends Error {}

/** What one push works against from its first look at the folder to its last write: the stay its
 *  engine was built for, the account it signs in as, and the key it seals with. `stay` is
 *  undefined only for an engine that was handed in without a folder (tests), and then there is
 *  nothing to compare. */
interface PushTarget {
  stay: SyncStay | undefined;
  accountId: string | null;
  /** The key the push seals with, by the id its password file gives it. Another tab can reset
   *  the folder's password while this one waits on Google: what this push would publish then is
   *  sealed with a key the folder no longer uses. */
  dekId: string | null;
}

/** Said by the change-account steps to a device that has no key for the folder it is leaving. */
const LEAVING_WITHOUT_PASSWORD =
  "This device doesn't have the current folder's password right now, so it can't save its latest changes there or load what your other devices saved. Enter that folder's password first (Backup password).";

/** Said when a device's key turns out not to be the key of the folder it syncs with: it was
 *  pointed at a folder under another password, or the folder's password was reset elsewhere. One
 *  sentence, true of both, wherever that is found out. */
const NOT_THIS_FOLDERS_PASSWORD =
  "This folder is protected with a different password from the one this device has. Enter the folder's current password to sync with it.";

/** Said of a password that doesn't open a password file, by whose file it was tried on. */
const WRONG_PASSWORD = {
  folder: "Incorrect password. This shared folder already has a password, and that isn't it: enter the folder's current one.",
  device: "Incorrect password. That isn't the one this device's backups and sync are protected with.",
  /** This tab showed none, and has just heard of the one that is in use. */
  otherTab: "That password wasn't taken. This browser already has another one, entered in another tab: use that one.",
  /** The folder couldn't be asked, and its password may be another one by now. */
  unreachable:
    "Incorrect password. Google Drive couldn't be reached, so it was checked against the last password this device knows, and that one still works here. If you changed it on another device, type the old one.",
};

/** A password that doesn't open the password file it was tried on. */
class WrongPasswordError extends Error {}

/** Said when a folder holds files and no password file this device can read. A key made here would
 *  be a second one, and every device that has the folder's real key would give that up for it. */
const FOLDER_KEY_MISSING =
  "This folder is already in use, but its password file is missing or can't be read. So this device can't open the folder, and no new password was set. " +
  "If the folder was set up on another device just now, wait a minute and try again. " +
  "If not, use “Change password” in Settings on a device that is still unlocked for this folder (the same password will do): that puts the file back. " +
  "If there is no such device, choose an empty folder with “Re-pick folder”.";

/** Said when the folder holds a file this device's key doesn't open and that it never read. */
const UNREADABLE_FOLDER =
  "This device can't open the newest data in the shared folder: it was saved under another password, or the file is damaged. Nothing was sent. " +
  "Close the app on your other devices and open it again there, enter the folder's current password if it is asked for, and tap Sync now. Then tap Sync now here. " +
  "If that doesn't help, choose an empty folder with “Re-pick folder” in Settings: this device's data goes there.";

/** Said when a folder from before password files can't be upgraded, because a file in it that may hold
 *  newer data isn't a whole snapshot. */
const UPGRADE_STOPPED =
  "One of the shared folder's files is damaged or can't be read, so the encryption upgrade was not started here. " +
  "On the device that saved it, open the app and enter the password, then enter it here again. " +
  "If that device is gone, just enter it here again. If this comes back, choose an empty folder with “Re-pick folder” in Settings: this device's data goes there.";

/** Why a folder from before password files is one no more, once this file is in it: its first bytes
 *  name a later format. Null for a file that says no such thing (a cut-off or foreign one). */
function laterThanV1(bytes: Uint8Array): Error | null {
  const format = namedFormat(bytes);
  if (format === undefined || format === "pfdb-v1" || format === "pfdb-plain-v1") return null;
  return format === "pfdb-v2" ? new Error(FOLDER_KEY_MISSING) : new UnusableFileError(UNUSABLE.snapshot.newer);
}

/** Said when the browser kept a key without saying which one it is (v1.1.0 saved it), and it opens
 *  nothing here: it may be another key than the one the password opens (BUG-62). */
const KEY_UNSURE =
  "Nothing was sent: this device can't tell whether the key it keeps is the one your password opens. " +
  "In Settings, tap “Require password again” and enter the password, then tap Sync now. If you have forgotten it, try “Change password” first.";

/** Are these the same password file? Each wrapping of a key has a ciphertext of its own. */
const sameFile = (a: Keyring | null | undefined, b: Keyring | null | undefined): boolean =>
  a?.wrappedDEK?.ciphertext === b?.wrappedDEK?.ciphertext;

/** A backup needs the password first: nothing shows that the key held here is the one in the password file
 *  on record, and nobody could open a file sealed with another. The message is the question. */
export class BackupNeedsPasswordError extends Error {}

/** Why the password is asked for, and what to do without it. */
const BACKUP_ASKS = {
  /** The key is one as in `KEY_UNSURE`. */
  unsure:
    "This device can't tell whether the key it keeps is the one your password opens, and a backup made with another key couldn't be opened. " +
    "Enter your password, and the backup is made so that it opens. If you have forgotten it, close this and use “Change password” first.",
  /** Another tab wrote the password file on record. */
  changed:
    "This device's password was changed after this tab last used it. Enter the current one, and the backup is made with it. " +
    "If you have forgotten it, close this and use “Change password” first.",
  // The stored data is gone, so nothing that has to be written first can be offered. The first also when
  // this tab knows two password files: each opens the backup made with its own password.
  lostTwo: "Enter your password, and the backup is sealed with it. If you changed it lately, the one from before works too.",
  lost: "Enter your password, and the backup is sealed with it. If you changed it lately and it is refused, try the one from before.",
};

/** No backup was made with the password that was handed over: it isn't the one on record, or there is none. */
export class PasswordNotInUseError extends Error {}

/** Said when this tab had a password and the device has none on record any more: another tab moved it to
 *  another folder, or a sync found that the folder has another key (`dropLocalVault`). */
const NO_PASSWORD_ANY_MORE =
  "No backup was made: this device has no password any more. It was changed or reset somewhere else, or another folder was picked. " +
  "Set or enter one under Backup password first. A backup made without one isn't protected.";

/** With the folder in Drive's bin, setting or changing a password stops before anything of it is saved, so
 *  this says so, instead of what a sync says there ("Your changes are saved on this device"). */
const passwordNotSaved = (e: unknown): never => {
  throw e instanceof FolderInBinError ? new Error("The folder is in Google Drive's bin, so the password wasn't saved. Take the folder out, then set the password again.") : e;
};

/** Said when another tab put a password file on record while a password step was at work in this one. */
const PASSWORD_MOVED = "The password was set or changed in another tab just now, so the one you entered here wasn't taken. Try again.";

/** Said when the new password was saved on the device and Google didn't confirm it after that. */
const NEW_PASSWORD_HERE =
  "The new password is saved on this device, but Google Drive didn't confirm it for the shared folder. The next sync that goes through puts it there. " +
  "Until then, your other devices may still need the old one. Backup files you downloaded before go on needing it, so download a new one.";

/** Said when a new password would put this device's key into a folder it isn't shown to belong to. */
const KEY_NOT_SHOWN = {
  /** The folder's newest password file is for another key (a reset elsewhere), and can't be read. */
  otherFile:
    "No new password was set: the shared folder is protected with a different password from the one this device has, and its password file can't be read. " +
    "Use “Change password” in Settings on a device where the folder's current password was entered: that puts the file back. Then tap Sync now here. " +
    "If there is no such device, choose an empty folder with “Re-pick folder”: this device's data goes there.",
  /** A key as in `KEY_UNSURE`. */
  unsure:
    "No new password was set: this device can't tell whether the key it keeps is the one your password opens. " +
    "Tap “Require password again” and enter the password. If you have forgotten it, tap “Forgot your password? Reset it.” there.",
  /** The folder has no password file, and its files are sealed with another key. */
  otherKey:
    "No new password was set: this device's key opens none of the files in the shared folder, and the folder's password file is missing or can't be read. " +
    "Use “Change password” in Settings on a device that is still unlocked for this folder: that puts the file back. " +
    "If there is no such device, choose an empty folder with “Re-pick folder”: this device's data goes there.",
};

/** Where one password step reads and writes from its first look to its last write: the folder
 *  (through `provider`; null when the device has none, or isn't signed in) and the stay in it.
 *  Taken once, when the step begins. A step waits on Google and on a slow key derivation, and
 *  this tab can be pointed at another folder meanwhile (it catches up with a move made in another
 *  tab, and `this.provider` is that folder's from then on). A password file read from one folder
 *  and recorded on the device, or uploaded, for another locks that folder's devices out. */
interface VaultTarget extends OnRecord {
  provider: DriveSyncProvider | null;
}

/** What a password step goes by on the device's record: the stay in the folder, and the password file. */
interface OnRecord {
  stay: SyncStay | undefined;
  file: Keyring | undefined;
}

/** The persisted bookkeeping the hazard rule reads. */
type SyncFacts = {
  lastSyncedVersion: number;
  localVersion: number;
  seenSnapshots: string[];
  deviceId: string;
  joinedAtVersion: number;
};

/** How far our OWN deviceId is excused. A file carrying our id is ours unless it sits above the
 *  version this database has actually reached — a cloned profile keeps the id while the data
 *  diverges, or below the version it had when it joined this folder, which makes it a file from
 *  an earlier stay here (see `OwnFiles`). Written once: the hazard rule and the v1 adopt path
 *  both ask for it, and a bound that differs between them is a guard that stops guarding. */
function ownBound(sync: SyncFacts): OwnFiles {
  return { deviceId: sync.deviceId, since: sync.joinedAtVersion, version: Math.max(sync.localVersion, sync.lastSyncedVersion) };
}

/** Could a record a snapshot adds be one this device deleted and no longer lists, its list having
 *  been cut up to `before` (`mayBeForgotten`)? Not one on the list (`listed`): that is asked about as
 *  a deletion already. Only a record whose deletion this device would list. Undefined when `before`
 *  can't be trusted (`forgottenInstant`). Shared by the start-up check and the review's list. */
export function forgottenAddition(
  listed: readonly MergeDeletion[],
  before: string,
): ((collection: string, record: Keyed) => boolean) | undefined {
  const at = forgottenInstant(before);
  if (at === undefined) return undefined;
  const known = new Set(listed.filter((d) => d.deletedOn === "here").map((d) => deletionKey(d.collection, d.id)));
  return (collection, record) =>
    !known.has(deletionKey(collection, record.id)) && remembered(collection, record.id) && mayBeForgotten(record, at);
}

/** How many records a snapshot adds that `forgottenAddition` flags, without those that `back` says of for certain. */
function forgottenAdded(diff: DatasetDiff, listed: readonly MergeDeletion[], before: string, back: ReadonlySet<string>): number {
  const flagged = forgottenAddition(listed, before);
  if (!flagged) return 0;
  let n = 0;
  for (const [collection, d] of Object.entries(diff.collections)) for (const r of d.added) if (!back.has(deletionKey(collection, r.id)) && flagged(collection, r)) n++;
  return n;
}

/** A decoded snapshot's provenance, or undefined when it has none (older builds) or it is not
 *  shaped as one. It came off the network, and a malformed log must not throw mid-pull. */
function provenanceOf(doc: SnapshotDoc): SnapshotProvenance | undefined {
  const p = doc.incorporated as Partial<SnapshotProvenance> | undefined;
  if (!p || typeof p !== "object" || !Number.isFinite(p.watermark) || !Array.isArray(p.seen)) return undefined;
  // Never above the snapshot's own version: nobody can have incorporated files newer than
  // what they published, and a larger number would subsume files this data has never seen.
  const watermark = Math.max(0, Math.min(p.watermark as number, doc.version));
  // Same bound for the log: a key newer than the snapshot names a file it cannot contain.
  const seen = p.seen.filter((k): k is string => {
    if (typeof k !== "string") return false;
    const v = Number(k.slice(k.lastIndexOf("@") + 1));
    return Number.isFinite(v) && v <= doc.version;
  });
  return { watermark, seen };
}

/** `provenanceOf(doc)` plus the author's OWN other files in the listing at or below the loaded
 *  one: a later full export from the same database contains them. Without this, a snapshot that
 *  was the first push of a new session left its author's previous session file flagged (it sits
 *  at the author's watermark, and a file AT the watermark is a hazard). The same-device rule
 *  `unincorporatedFiles` already applies whenever the loaded file is visible; this only keeps it
 *  when that file is the one being ignored. Snapshots without provenance get nothing, so they are
 *  judged exactly as before. */
function provenanceFor(
  doc: SnapshotDoc,
  file: SnapshotMeta | undefined,
  metas: readonly SnapshotMeta[] | undefined,
): SnapshotProvenance | undefined {
  const p = provenanceOf(doc);
  if (!p || !file || !metas) return p;
  // STRICTLY below, and below the version we actually decoded (the listing may show the file
  // updated in place since). A tie is not subsumed, as in `unincorporatedFiles`: two files at one
  // device's top version can be a cloned profile with diverged data.
  const bound = Math.min(file.version, doc.version);
  const own = metas.filter((m) => m.deviceId === file.deviceId && m.id !== file.id && m.version < bound);
  return { watermark: p.watermark, seen: [...p.seen, ...own.map(snapshotKey)] };
}

/** The bookkeeping a MERGE leaves: ours, which a merge keeps, plus what the snapshot already
 *  holds (`p`, from `provenanceFor`). With no provenance it is exactly our own. The replace
 *  counterpart is `afterReplace`. */
function withProvenance(sync: SyncFacts, p: SnapshotProvenance | undefined): SyncFacts {
  if (!p) return sync;
  return {
    ...sync,
    lastSyncedVersion: Math.max(sync.lastSyncedVersion, p.watermark),
    seenSnapshots: [...sync.seenSnapshots, ...p.seen],
  };
}

/** The bookkeeping a REPLACE with `doc` leaves, for the pull's count and hold decision. With
 *  provenance it is exactly what `applyDocument` writes: the snapshot's log in place of ours, which
 *  the replace discards (keeping ours counted a file we had merged as held after its rows were
 *  gone). Without provenance it is our own bookkeeping, as it has always been judged: an emptied
 *  log there held the watermark on an ordinary catch-up from an older build's snapshot. */
function afterReplace(sync: SyncFacts, p: SnapshotProvenance | undefined): SyncFacts {
  if (!p) return sync;
  return { ...sync, lastSyncedVersion: Math.max(sync.lastSyncedVersion, p.watermark), seenSnapshots: p.seen };
}

/** A folder listing AND the moment it was taken. One value, never two fields: as `listing` +
 *  `listedAt` the write site chose the files with `??` and the timestamp with `?:` — two
 *  predicates that agreed only by coincidence — and an omitted timestamp silently defaulted to
 *  "now", which is exactly the false-freshness bug this pair was introduced to fix. */
export interface Listing {
  files: SnapshotMeta[];
  /** Which listing this device saw LATER. Ordering by wall clock instead cost four review rounds
   *  in a row: a stamp is written by the same clock that says what "now" is, so while the clock is
   *  wrong the two agree and nothing looks amiss — the impossibility only appears after a
   *  correction, by which point the bad stamp is stored and out-ranks every later look. A counter
   *  has no such failure mode, and it is the ACTUAL question being asked. */
  seq: number;
  /** When the folder answered — for display only ("Synced · 14:20"), never for ordering. Stamped
   *  as the listing RETURNS, not after the work that follows it, so it doesn't claim a freshness
   *  the folder was never asked about. */
  at: string;
}

/** How a listing is published. See `checkRemote`. */
type Recorder = (
  listing: Listing,
  sync: SyncFacts,
  ignoreIds?: readonly (string | null | undefined)[],
) => void;

export interface RemoteCheck {
  doc: SnapshotDoc;
  version: number;
  diff: DatasetDiff;
  /** Provider file id of the snapshot that was loaded. A merge needs it: acknowledging a
   *  version is only safe if the file we actually merged IS the outstanding one, and
   *  `loadLatest` can hand back THIS device's own file (it picks by version then savedAt). */
  fileId: string;
  /** PERSISTED version bookkeeping when the diff was computed, revalidated inside the write lock.
   *
   *  Replacing is a full overwrite, and the confirm window is unbounded. The UI's own staleness
   *  check reads THIS tab's in-memory state, which cannot see a sibling tab — so a second tab's
   *  never-pushed rows were deleted silently, exactly as they were on the merge path before it
   *  carried `expect`. */
  base: VersionFingerprint;
  /** True when the PERSISTED row shows unsynced work (any tab's), so the dialog warns even when
   *  this tab's in-memory `dirty` is false. */
  hasLocalChanges: boolean;
  /** The folder listing this check was made from, and when — so a later write can recount it
   *  instead of republishing a count taken before the write, and dates it from the moment the
   *  folder was actually looked at rather than the moment the user finally clicked. */
  listing: Listing | null;
  /** Other snapshots that would STILL be unincorporated after loading this one. Non-zero means
   *  loading it must not advance the synced watermark (it would jump those files), and the dialog
   *  has to say the reconciliation isn't finished — the old wording promised the opposite. */
  outstandingOthers: number;
  /** Records one side has and the other deleted (BUG-03, BUG-04): "here" ones this snapshot would
   *  bring back if loaded, "there" ones it removes because the other device deleted them. */
  deletions: MergeDeletion[];
  /** What this snapshot adds that this device knows as deleted, here or before it changed folders, and that a
   *  merge would keep: `deletions` has the ones it would suggest to delete (`rowsBack` in lib/sync/merge). */
  rowsBack: ReadonlySet<string>;
  /** This device's list of deletions was cut at the cap (`AppSettings.deletionsForgottenBefore`), in this
   *  folder or before it (`beforeForgotten`): up to when, and how many records this snapshot adds that may be ones deleted here and no
   *  longer listed (`mayBeForgotten`). Absent when the list was never cut. */
  forgotten?: { before: string; added: number };
}

export class SyncController {
  private readonly store: PortfolioStore;
  private readonly deps: SyncDeps;
  private auth: GoogleAuth | null = null;
  private clientId: string | null = null;
  private provider: DriveSyncProvider | null = null;
  private engine: SyncEngine<SnapshotDoc> | null = null;
  private engineFolderId: string | null = null;
  /** The stay in that folder the engine was built for (`AppSettings.joinedAtVersion`). A device
   *  that leaves a folder and comes back is on a new stay: what it wrote there before is no longer
   *  its session's file to overwrite or to overlook. */
  private engineJoinedAt = 0;
  // Identify the engine's vault by its DEK id (not the codec object, not the KDF
  // salt), so a lock→unlock OR a password change (which re-wraps the SAME DEK
  // under a new salt) is recognised as the same vault and keeps the same session
  // file. Only a genuinely different DEK (fresh vault / different folder) starts
  // a new file.
  private engineDekId: string | null = null;
  // Holds the live session file id across a temporary teardown (lock → codec null
  // → engine null), so unlock resumes that file instead of minting a duplicate.
  private stashedSessionFileId: string | null = null;
  private codec: Codec<SnapshotDoc> | null = null;
  // The live DEK while unlocked (mirror of what the codec seals with) — kept so
  // we can embed it in self-contained backups and re-wrap it on a password change
  // without re-reading the keystore. Cleared on lock.
  private dek: CryptoKey | null = null;
  /** Which key `dek` is: the `dekId` of the password file on the device's record when this tab
   *  took the key up. Tabs share that record, not memory, so it can come to name another key (or
   *  none) while this tab still holds this one: see `catchUp`. */
  private dekId: string | null = null;
  /** Whether the key is known to be the one `dekId` names: a password opened it or it was made in
   *  this tab, or the browser kept it under that id. Not so for a key v1.1.0 saved (BUG-62),
   *  until `keyShown`. */
  private keyKnown = false;
  /** The newest password file that this tab knows to be for `dek`: it came out of it, or went into it. The
   *  settings can name another one, which another tab wrote. */
  private keyFile: Keyring | null = null;

  /** Take up a key, or let go of the one held (`null`): the key, the codec that seals with it and
   *  which key it is always change together, here. Only this tab's memory: what the device has on
   *  record, and the key the browser keeps, are written by whoever changes them. */
  private hold(dek: CryptoKey | null, keyring: Keyring | null = null, known = false): void {
    this.dek = dek;
    this.codec = dek ? createDekCodec<SnapshotDoc>(dek) : null;
    this.dekId = keyring?.dekId ?? null;
    this.keyFile = keyring;
    this.keyKnown = known;
  }

  /** `dek` turned out to be the key `dekId` names: the browser keeps that too, from now on. Nothing
   *  waits for it, and nothing is lost when it can't be written: it is found out again. */
  private keyShown(dek: CryptoKey, dekId: string): void {
    if (this.keyKnown || this.dek !== dek) return;
    this.keyKnown = true;
    void nameVaultKey(dek, dekId).catch(() => {});
  }

  private readonly sessionStartIso: string;
  private status: SyncStatus = { phase: "no-vault" };
  private listeners = new Set<() => void>();
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private autosaveDebounceMs: number = SYNC.AUTOSAVE_DEBOUNCE_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** How many syncs in a row found the person's Google Drive full: how long the next try waits. */
  private foundFull = 0;
  /** Whether this session's key has been checked against the folder's newest snapshot, when the
   *  folder has one it can be checked against (see `runSync`). */
  private sessionVerified = false;
  /** Whether this tab's key is KNOWN to be the folder's: it opened one of the folder's snapshots,
   *  or the folder was started afresh under it here. Not the same as `sessionVerified`, which is
   *  also true of a folder with no snapshot to check against, and that is exactly where a
   *  password file from another folder would otherwise be put (see `ensureRemoteKeyring`). */
  private keyProven = false;
  /** Counts the folders and keys this tab has been built for. What a sync learns while it waits
   *  on Google (the three facts above and `keyringEnsured`) is about the folder and key it began
   *  with, so it is recorded only if this hasn't moved on meanwhile (see `learned`). */
  private builtFor = 0;
  /** Whether we've confirmed (this session, since the last DEK change) that the
   *  folder holds a keyring for our current DEK — so we never publish a v2 snapshot
   *  under a DEK the folder has no keyring for. Reset whenever the DEK changes. */
  private keyringEnsured = false;

  constructor(store: PortfolioStore, deps: SyncDeps = {}) {
    this.store = store;
    this.deps = deps;
    // Resume this tab's sync session across refreshes via sessionStorage (which
    // survives a reload but clears on tab close) → ONE snapshot file per tab
    // session instead of a new file on every refresh. Seed the engine-tracking
    // fields so the first rebuildEngine recognises the same (folder, vault) and
    // resumes the same file; a stale id is validated/dropped in runSync.
    const resumed = readSessionResume();
    this.sessionStartIso = resumed?.startIso ?? new Date().toISOString();
    if (resumed) {
      this.engineFolderId = resumed.folderId;
      this.engineJoinedAt = resumed.joinedAt ?? 0;
      this.engineDekId = resumed.dekId;
      this.stashedSessionFileId = resumed.fileId;
    }
    this.persistSession(); // pin the startIso for this tab session immediately
  }

  /** Persist this tab session's (startIso, folder, stay, vault, file id) so a refresh
   *  resumes the same Drive file. Scoped by folder + stay + dekId so it never resumes a
   *  file under a different vault/folder, or one from an earlier stay in the same folder.
   *  sessionStorage failures are ignored. */
  private persistSession(): void {
    try {
      const settings = this.store.getState().settings;
      const dekId = settings.vaultKeyring?.dekId ?? null;
      // The file id is only ever written beside the folder, stay and vault it belongs to. A tab
      // that starts after the device was moved (by another tab, or away and back while this one
      // was closed) still holds the id it resumed, and the settings already name the new stay:
      // written together, the next reload would take an earlier stay's file for this stay's own.
      const current = this.onEngineStay(settings) && dekId === this.engineDekId;
      writeSessionResume({
        startIso: this.sessionStartIso,
        folderId: settings.drive?.folderId ?? null,
        joinedAt: settings.joinedAtVersion ?? 0,
        dekId,
        fileId: current ? (this.engine?.getSessionFileId() ?? this.stashedSessionFileId) : null,
      });
    } catch {
      /* sessionStorage unavailable (e.g. private mode) — lose only the resume */
    }
  }

  /** Do `settings` name the folder, and the stay in it, that this tab's session file is for? */
  private onEngineStay(settings: AppSettings): boolean {
    return (settings.drive?.folderId ?? null) === this.engineFolderId && (settings.joinedAtVersion ?? 0) === this.engineJoinedAt;
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };
  getStatus = (): SyncStatus => this.status;

  private set(status: Partial<SyncStatus>): void {
    // needsAuth is a property of ONE specific error; any phase transition clears it
    // unless the patch explicitly re-asserts it — so it can't linger onto a later
    // conflict/ready state and show a misleading Reconnect button.
    const next: SyncStatus = { ...this.status, ...status };
    if (status.phase !== undefined && status.needsAuth === undefined) next.needsAuth = false;
    // The explanation of a Reconnect that didn't work goes with the need to reconnect, whichever
    // way that need ended (Reconnect, a folder pick, a change of account, another tab's sign-in).
    // Kept past it, it is what the banner would say the next time the sign-in runs out, about an
    // attempt long over.
    if (!next.needsAuth) next.authProblem = undefined;
    // `detail` is the raw text behind whatever sentence is CURRENT. A new message that doesn't
    // bring its own diagnostic clears it, so an old one can never be read as the explanation of a
    // later, unrelated failure.
    if (status.message !== undefined && status.detail === undefined) next.detail = undefined;
    this.status = next;
    for (const cb of this.listeners) cb();
  }

  // -- vault (envelope encryption) -----------------------------------------
  // See docs/MIGRATION_HISTORY.md. The passphrase derives a KEK that only WRAPS a
  // stable random DEK (the data key). The wrapped DEK lives in the folder's shared
  // keyring; the DEK encrypts every snapshot/backup. Changing the passphrase
  // re-wraps the SAME DEK → old files stay readable, the shared folder never splits.

  /** The folder's authoritative keyring: the newest that PARSES. We iterate
   *  newest-first (version, then id — same order every device/prune uses) and skip
   *  any that don't validate (corrupt or a future format), so one bad high-version
   *  keyring can't make the whole folder read as keyring-less. Null if none parse. */
  private async remoteKeyring(provider: DriveSyncProvider | null): Promise<Keyring | null> {
    if (!provider) return null;
    const metas = await provider.listKeyrings();
    metas.sort(compareKeyringNewestFirst); // newest first (version, then id)
    for (const m of metas) {
      // download() is OUTSIDE the try: a TRANSPORT error (401/5xx/network) must
      // PROPAGATE — callers rely on remoteKeyring() throwing (→ remoteErrored,
      // changePassword abort) rather than silently returning an older/absent
      // keyring, which could fork a DEK or reject the correct password. Only a
      // PARSE failure (corrupt / future format) is skipped to try the next one.
      const bytes = await provider.download(m.id);
      try {
        return parseKeyring(bytes);
      } catch {
        // corrupt / future-format keyring — fall through to the next-newest valid one
      }
    }
    return null;
  }

  /** Whether our current DEK codec can actually READ the connected folder — the
   *  folder is empty (safe to seed our keyring) or its latest snapshot decodes with
   *  our DEK. Gate keyring PUSHES on this so we never stamp our keyring onto a
   *  folder whose data belongs to a different vault (which would hijack it and lock
   *  its devices out). A v1 / foreign / undecryptable latest → false. */
  private async dekDecodesFolder(provider: DriveSyncProvider | null): Promise<boolean> {
    if (!provider || !this.codec) return false;
    const latest = latestSnapshot(await provider.list());
    if (!latest) return true; // empty folder — safe to seed
    const bytes = await provider.download(latest.id);
    if (encryptedFormat(bytes) !== "pfdb-v2") return false; // v1 / not-yet-migrated / foreign
    try {
      await this.codec.decode(bytes);
      return true;
    } catch {
      return false; // a different DEK's folder
    }
  }

  /** Why no key may be made for this folder, or null when it holds no snapshot and no password file.
   *  Asked once no password file could be read. Every file counts, whatever is in it: one that is
   *  cut off, or that this device can't read, may be sealed with the folder's real key.
   *  Transport errors propagate (never fork on a blip). */
  private async folderInUse(provider: DriveSyncProvider): Promise<Error | null> {
    const files = unincorporatedFiles(await provider.list(), 0, new Set()); // the newest of each device
    if (files.length === 0) return (await provider.listKeyrings()).length > 0 ? new Error(FOLDER_KEY_MISSING) : null;
    let old = false;
    for (const file of files) {
      const bytes = await provider.download(file.id);
      const why = laterThanV1(bytes);
      if (why) return why;
      if (namedFormat(bytes) === "pfdb-v1") old = true;
    }
    return new Error(old ? UPGRADE_STOPPED : FOLDER_KEY_MISSING);
  }

  /** Set the passphrase (first-time on this device). Joins an existing folder
   *  vault if one is present, else mints a fresh one. */
  async setupVault(passphrase: string): Promise<void> {
    await this.openVault(passphrase, true).catch(passwordNotSaved);
    this.passwordGiven();
  }

  /** Unlock a configured (locked) vault, or join a folder that already has one. */
  async unlock(passphrase: string): Promise<void> {
    await this.openVault(passphrase, false);
    this.passwordGiven();
  }

  /** A sync asked for the folder's password (it let go of this device's key), and a password has
   *  now been accepted: the request comes off the screen, instead of standing there until the
   *  next look at the folder. */
  private passwordGiven(): void {
    if (this.status.problem?.text === NOT_THIS_FOLDERS_PASSWORD) this.set({ problem: undefined });
  }

  /** The unified open path: adopt the authoritative keyring (local vs remote, by
   *  version) and unwrap the DEK; else migrate a legacy v1 vault; else (only when
   *  `allowCreate`) mint a fresh vault. A wrong passphrase throws before anything
   *  is committed. */
  private async openVault(passphrase: string, allowCreate: boolean): Promise<void> {
    const unheard = this.showsNoPassword();
    await this.caughtUp(); // the folder whose password this is, and the password file: the ones on record as stored
    const at = this.vaultTarget();
    const local = at.file ?? null;
    let remote: Keyring | null = null;
    let remoteErrored = false;
    if (at.provider) {
      try {
        remote = await this.remoteKeyring(at.provider);
      } catch {
        remoteErrored = true; // transient — never mint a fresh vault on a network blip
      }
    }
    // Pick the authoritative keyring:
    //  - REMOTE wins if it exists and either uses a DIFFERENT DEK (the folder was
    //    reset/rotated → our local keyring is for a dead DEK; we must NEVER
    //    republish it over the folder) OR is at an equal-or-higher version
    //    (converge to the folder — incl. concurrent-change ties, where
    //    remoteKeyring already returned the deterministic (version,id) winner).
    //  - LOCAL wins only when remote is absent, or same-DEK-but-strictly-newer
    //    (a keyring we published that Drive lost → recovery re-push).
    let chosen: Keyring | null;
    let recoverPush = false;
    if (remote && local) {
      if (remote.dekId !== local.dekId || remote.version >= local.version) {
        chosen = remote;
      } else {
        chosen = local;
        recoverPush = true; // same DEK, ours is newer than Drive's → heal the folder
      }
    } else if (remote) {
      chosen = remote;
    } else {
      chosen = local;
      recoverPush = local !== null && at.provider !== null && !remoteErrored;
    }
    if (chosen) {
      // Whose password is asked for goes by whose file is being opened. The folder's may be
      // another one than this device has always had: it was pointed at somebody else's folder, or
      // the password was changed on another device.
      const ours = remoteErrored ? WRONG_PASSWORD.unreachable : WRONG_PASSWORD.device;
      const wrong = unheard && local && sameFile(chosen, local) ? WRONG_PASSWORD.otherTab : chosen === remote ? WRONG_PASSWORD.folder : ours;
      const dek = await this.unwrapOrThrow(passphrase, chosen, wrong);
      await this.adoptKeyring(chosen, dek, at);
      // Only recover-push our keyring if our DEK actually decodes the folder's data
      // — never stamp it onto an unrelated/foreign folder (that would hijack it and
      // lock its own devices out). Empty or our-DEK folder → safe.
      if (recoverPush && (await this.dekDecodesFolder(at.provider).catch(() => false))) {
        await this.pushKeyring(chosen, at.provider).catch(() => {});
      }
      this.refreshPhase();
      return;
    }
    // No keyring anywhere → is there a LEGACY v1 vault to migrate? Let a TRANSPORT
    // error from remoteKdfV1 PROPAGATE (do NOT catch→null): swallowing a Drive blip
    // here would fall through to createFreshVault and fork a fresh DEK over a v1
    // folder, locking out every other device. remoteKdfV1 returns null ONLY when the
    // folder genuinely has no v1 snapshot (empty, or already v2).
    let legacyKdf = this.store.getState().settings.vaultKdf ?? null;
    if (!legacyKdf && at.provider && !remoteErrored) {
      legacyKdf = await this.remoteKdfV1(at.provider);
    }
    if (legacyKdf) {
      await this.migrateFromV1(passphrase, legacyKdf, at);
      return;
    }
    if (remoteErrored) {
      throw new Error("Couldn't reach Google Drive to check this folder's vault — try again.");
    }
    if (!allowCreate) {
      throw (at.provider && (await this.folderInUse(at.provider))) ?? new Error("No password set yet. Turn on protection first.");
    }
    await this.createFreshVault(passphrase, at);
  }

  /** Derive the KEK and unwrap the keyring's DEK, or throw a clear wrong-password
   *  error, `wrong` (the AES-GCM auth failure IS the passphrase check). */
  private async unwrapOrThrow(passphrase: string, keyring: Keyring, wrong: string = WRONG_PASSWORD.device): Promise<CryptoKey> {
    const kek = await deriveKey(passphrase, keyring.kdf);
    try {
      return await unwrapDek(kek, keyring.wrappedDEK);
    } catch {
      throw new WrongPasswordError(wrong);
    }
  }

  /** Commit a keyring + its DEK as this device's active vault (keystore + local
   *  cache + codec). Clears superseded legacy fields.
   *
   *  Only while the device, as stored, is still as the step that ends here found it when it began (`at`): on
   *  the folder the keyring was worked out for, and with the password file it replaces. Every
   *  such step waits on Google and on a slow key derivation first, and another tab can move the
   *  device meanwhile and unlock the folder it moved to. Adopted then, this would leave the device holding one folder's key and
   *  password file while it syncs with another, and its next sync could put that password file
   *  there, over the one every other device in that folder unlocks with. So: looked at before
   *  anything changes, and again inside the settings write itself. When that write doesn't happen
   *  (a move in the instant between the two, a full disk), the browser keeps the key it had. */
  private async adoptKeyring(keyring: Keyring, dek: CryptoKey, at: VaultTarget): Promise<void> {
    const { stay, passwordFile } = await this.store.persistedSyncState();
    stillAt({ stay, file: passwordFile }, at, keyring);
    const before = await loadVaultKey();
    await saveVaultKey(dek, keyring.dekId);
    try {
      await this.store.saveSettings(newFile(at, keyring));
    } catch (e) {
      // Not put back either (or the app is closed right here): the id of the key left behind isn't
      // the one on record, so it is never taken up.
      await (before ? saveVaultKey(before.key, before.dekId) : clearVaultKey()).catch(() => {});
      throw e;
    }
    // Held only now, when the device's record names it: a key this tab holds is always one the
    // record named at the time, which is what `catchUp` goes by.
    this.hold(dek, keyring, true);
    this.unverified(); // the key held before may have been another one, whatever it was taken for
  }

  /** Upload a keyring to the folder `provider` talks to (+ prune old keyrings). */
  private async pushKeyring(keyring: Keyring, provider: DriveSyncProvider | null): Promise<void> {
    if (!provider) return;
    await provider.putKeyring(keyring.version, keyring.dekId, encodeKeyring(keyring));
    void provider.pruneKeyrings(SYNC.KEYRING_KEEP).catch(() => {});
  }

  /** Guarantee the folder holds a keyring for our CURRENT DEK before we write any
   *  v2 snapshot under it — otherwise other devices couldn't recover the DEK to
   *  read what we push (and could fork a second DEK). Also self-heals a deleted /
   *  older / different-DEK remote keyring. Runs once per session per DEK. Network
   *  errors propagate to runSync's catch (which retries). The check in `runSync` that comes
   *  first proves our key only when the folder had a snapshot to try it on. Where it had none,
   *  the rule at the end of this method decides whether our password file may go up. */
  private async ensureRemoteKeyring(
    on: PushTarget,
    push: { provider: DriveSyncProvider | null; built: number; proven: boolean; opensOthers: CryptoKey | null; hasSnapshots: boolean; prove: () => Promise<boolean> },
  ): Promise<void> {
    // One folder from the read to the write (the push's own), whatever this tab is pointed at meanwhile.
    const { provider, built } = push;
    if (this.keyringEnsured || !provider) return;
    const local = this.store.getState().settings.vaultKeyring;
    if (!local) return;
    const remote = await this.remoteKeyring(provider); // the folder's (version,id) WINNER keyring
    // `on` is what the push is for. If the device has been pointed elsewhere since the push began
    // (by this tab or another: the stored record says so either way), stop here, before anything
    // is decided or written: what follows compares our keyring with a folder's and may put ours
    // there, and that must never be a folder the push didn't check, or one the device has left.
    const stored = await this.storedRecord(on);
    if (remote && remote.dekId === local.dekId && remote.version >= local.version) {
      this.learned(built, () => (this.keyringEnsured = true)); // folder already carries a current keyring for our DEK
      // A key kept without an id is shown to be this one when it opens what ANOTHER device sent, and
      // the folder's password file is the very one this device has on record. A key left by a step
      // that stopped half way is a new one, which opens this device's own files at most, or another
      // folder's, whose password file isn't the one on record. And a password file written since may
      // hold another key under the same id (v1.1.0, when a reset that failed was tapped again).
      if (push.opensOthers && remote.wrappedDEK.ciphertext === local.wrappedDEK.ciphertext) this.keyShown(push.opensOthers, local.dekId);
      return;
    }
    // The AUTHORITATIVE (newest by version,id) keyring uses a DIFFERENT DEK at >= our
    // version → the folder was rotated to a DEK that isn't ours (a reset elsewhere). We
    // are genuinely superseded: never lift our now-stale keyring over it. Drop and
    // require re-unlock for the folder's current DEK.
    //
    // We key this off the WINNER (`remote`), NOT "any different-dekId keyring at >= our
    // version": a benign tie (concurrent migration / setup / reset-vs-reset) leaves the
    // LOSER's different-dekId keyring sitting at our SAME version, but reconcileMintRace
    // made everyone adopt the WINNER's DEK — so `remote.dekId === local.dekId` and we
    // correctly early-return above. Firing on the mere presence of the loser would
    // drop→re-unlock→drop forever (a livelock). The only case the winner-based check
    // can't catch — a concurrent change that WINS the keyring tiebreak while a reset owns
    // the newer data DEK — is caught instead by runSync's sessionVerified backstop (our
    // DEK can't decode the reset's baseline) and is the documented, non-destructive
    // change-vs-reset bound.
    if (remote && remote.dekId !== local.dekId && remote.version >= local.version) {
      await this.dropLocalVault(stored.stay);
      throw new KeyNotThisFoldersError(NOT_THIS_FOLDERS_PASSWORD);
    }
    // What is left puts OUR password file into the folder: it has none, or an older one. That is
    // right when the older one is for our key (re-asserted after a password change or a deletion),
    // when the folder holds nothing at all (it is being seeded), and when our key is KNOWN to be
    // the folder's (`proven`: we started the folder afresh, or our key opens its data).
    //
    // It is wrong for a folder that is somebody else's, and the version numbers can't tell: a
    // device that has changed its password once outranks a folder whose password was never
    // changed. The comparison made when the device is pointed at a folder
    // (`reconcileVaultWithFolder`) normally settles this first, but it gives up quietly when
    // Google doesn't answer, and the check of our key against the folder's newest snapshot has
    // nothing to check when the folder has no snapshot, or only ones from before password files.
    // So here, where the write is, a folder under another key (or with data and no password
    // file) that our key was never shown to open is treated as the comparison would have treated
    // it: this device's key is not this folder's, and the folder's password is asked for.
    const foreign = remote ? remote.dekId !== local.dekId : push.hasSnapshots;
    if (foreign && !push.proven) {
      // Not shown yet is not the same as not so. A tab that started the folder while it was
      // empty, or checked its key before anyone else had written there, has had no cause to try
      // its key on the folder's data. So it is tried now, on the newest snapshot from anyone
      // else, before the key is given up: letting go of the folder's own key over a password file
      // that somebody deleted would leave the folder without one.
      const opens = push.hasSnapshots && (await push.prove());
      const now = await this.storedRecord(on); // after that wait, as after every other
      if (!opens) {
        await this.dropLocalVault(now.stay);
        throw new KeyNotThisFoldersError(NOT_THIS_FOLDERS_PASSWORD);
      }
      this.learned(built, () => (this.keyProven = true));
    }
    await this.pushKeyring(local, provider);
    this.learned(built, () => (this.keyringEnsured = true));
  }

  /** After minting a fresh vault, converge a concurrent first-mint race: if another
   *  device won the mint (a keyring with a DIFFERENT dekId now outranks ours),
   *  adopt ITS DEK — safe because the folder is shared under the SAME password, so
   *  the same passphrase unwraps it. Returns true if we adopted a foreign winner. */
  private async reconcileMintRace(passphrase: string, minted: Keyring, at: VaultTarget): Promise<boolean> {
    if (!at.provider) return false;
    const remote = await this.remoteKeyring(at.provider).catch(() => null);
    if (!remote || remote.dekId === minted.dekId) return false;
    // Another device won the mint. If it used the SAME shared password, our passphrase
    // unwraps its DEK and we adopt it. If it used a DIFFERENT password, give a clear
    // message — a bare "Incorrect password" is confusing here because the user just set
    // that password on this device.
    const dek = await this.unwrapDekWith(passphrase, remote);
    if (!dek) {
      throw new Error(
        "This folder was just set up with a different password on another device — use that password, or pick a different folder.",
      );
    }
    await this.adoptKeyring(remote, dek, { ...at, file: minted });
    return true;
  }

  /** Try to unwrap a keyring's DEK with a passphrase; null on the wrong passphrase
   *  (does NOT throw), for callers that want to branch rather than surface the
   *  generic "Incorrect password". */
  private async unwrapDekWith(passphrase: string, keyring: Keyring): Promise<CryptoKey | null> {
    try {
      return await unwrapDek(await deriveKey(passphrase, keyring.kdf), keyring.wrappedDEK);
    } catch {
      return null;
    }
  }

  /** Mint a brand-new vault (fresh DEK + keyring). Refuses to fork over a folder
   *  that already holds a vault: if a keyring exists it adopts that (with the same
   *  passphrase); if no keyring can be read but the folder holds any file at all, it
   *  refuses (rather than superseding real data and locking out the devices
   *  that hold the real DEK). */
  private async createFreshVault(passphrase: string, at: VaultTarget): Promise<void> {
    if (at.provider) {
      // TOCTOU re-check. Let a TRANSPORT error PROPAGATE (no catch→null) — forking a
      // DEK because a Drive read blipped would lock out every other device.
      const existing = await this.remoteKeyring(at.provider);
      if (existing) {
        const dek = await this.unwrapOrThrow(passphrase, existing).catch(() => null);
        if (!dek) {
          throw new Error("This folder is already protected with a different password — enter that one.");
        }
        await this.adoptKeyring(existing, dek, at);
        this.refreshPhase();
        return;
      }
      // No readable keyring, but the folder has files → an established vault whose keyring
      // is deleted, damaged or not yet propagated. Do NOT mint over it.
      const inUse = await this.folderInUse(at.provider);
      if (inUse) throw inUse;
    }
    const keyring = await this.mintKeyring(passphrase, newSalt(), 1, at);
    await this.pushKeyring(keyring, at.provider).catch(() => {});
    await this.reconcileMintRace(passphrase, keyring, at); // converge a concurrent first-mint
    this.refreshPhase();
  }

  /** Build + adopt a keyring wrapping a FRESH DEK (new dekId), for the device as it is in `at`. */
  private async mintKeyring(passphrase: string, kdf: KdfParams, version: number, at: VaultTarget): Promise<Keyring> {
    const dek = await generateDek();
    const kek = await deriveKey(passphrase, kdf);
    const wrappedDEK = await wrapDek(kek, dek);
    const keyring: Keyring = { format: KEYRING_FORMAT, version, dekId: newId(), kdf, wrappedDEK };
    await this.adoptKeyring(keyring, dek, at);
    return keyring;
  }

  /** One-time migration of a legacy v1 (direct-keyed) vault to envelope. Verifies
   *  the passphrase by decoding the folder's latest v1 snapshot, ADOPTS that data if
   *  this device is behind (so a fresh/behind device can join instead of
   *  deadlocking or publishing an empty baseline over the folder), then mints a DEK,
   *  writes the keyring, and republishes the current state as the first v2 snapshot. */
  private async migrateFromV1(passphrase: string, legacyKdf: KdfParams, at: VaultTarget): Promise<void> {
    // Everything below is read from, and worked out for, this folder on this stay.
    const { provider, stay } = at;
    const v1key = await deriveKey(passphrase, legacyKdf);
    const v1codec = createEncryptedCodec<SnapshotDoc>(v1key, legacyKdf);

    if (!provider) {
      // No folder — verify against the local sentinel, then mint locally.
      if (!(await this.verifyLegacy(v1key, legacyKdf, null))) {
        throw new Error(WRONG_PASSWORD.device);
      }
      await this.mintKeyring(passphrase, legacyKdf, 1, at);
      this.refreshPhase();
      return;
    }

    // A device may have migrated the folder since we listed — adopt its keyring.
    // Let a transport error PROPAGATE (no catch→null): a blip that hid an existing
    // keyring would let us fork a fresh DEK below.
    const already = await this.remoteKeyring(provider);
    if (already) {
      const dek = await this.unwrapOrThrow(passphrase, already).catch(() => null);
      if (!dek) {
        throw new Error("This folder was re-protected with a different password — enter that one.");
      }
      await this.adoptKeyring(already, dek, at);
      this.refreshPhase();
      return;
    }

    // A password file is there and can't be read: the folder has a key already.
    if ((await provider.listKeyrings()).length > 0) throw new Error(FOLDER_KEY_MISSING);

    // Verify the passphrase by decoding the folder's latest v1 snapshot, and CAPTURE
    // its data so a behind/fresh device can adopt it.
    const metas = await provider.list();
    const guardMax = metas.reduce((m, x) => Math.max(m, x.version), 0);
    const latest = latestSnapshot(metas);
    let folderDoc: SnapshotDoc | null = null;
    if (latest) {
      const bytes = await provider.download(latest.id);
      // The folder may be ALREADY migrated while its keyring isn't visible to us (propagation
      // lag, or it was deleted). We must NOT fork a fresh DEK over it: that would supersede the
      // folder's real v2 data with our own. A device that has migrated never writes v1 again,
      // so the newest file of each device tells.
      let why = laterThanV1(bytes);
      for (const file of unincorporatedFiles(metas, 0, new Set())) {
        if (!why && file.id !== latest.id) why = laterThanV1(await provider.download(file.id));
      }
      if (why) throw why;
      if (encryptedFormat(bytes) === "pfdb-v1") {
        try {
          folderDoc = await v1codec.decode(bytes);
        } catch {
          throw new Error(WRONG_PASSWORD.folder);
        }
      }
    }
    if (!folderDoc && !(await this.verifyLegacy(v1key, legacyKdf, provider))) {
      // With nothing whole to try it on, the password isn't shown to be wrong.
      throw new Error(latest && !this.store.getState().settings.vaultCheck ? UPGRADE_STOPPED : WRONG_PASSWORD.device);
    }

    // If the folder holds data this device hasn't seen, ADOPT it before republishing
    // as v2 — this fixes the deadlock where a fresh/behind device could never join a
    // still-v1 folder (it can't Pull without a codec). If we ALSO have unsynced local
    // edits, that's a genuine conflict we can't auto-merge → refuse (recoverable: an
    // up-to-date device migrates the folder, then this one joins via the keyring).
    let adoptedLatest = false;
    // The fingerprint AND the data in one lock, so both checks below read the same reality.
    const { fingerprint: preAdopt } = await this.store.exportWithFingerprint();
    // Is the folder's newest file simply OUR OWN last push? A crash between a successful push and
    // `markSynced` leaves exactly that: our file at the folder max, our watermark one behind. Its
    // content came from this database, so there is nothing to adopt and nothing at risk — but the
    // "unsynced changes" refusal fired on it and threw on EVERY unlock, so the device could never
    // migrate and had no way out (the message told a single-device user to "sync on an up-to-date
    // device first"). Bounded by version, so a file AHEAD of us — a diverged clone, or our own
    // push followed by further local edits — is not waved through.
    const latestIsOurOwn =
      !!latest && latest.deviceId === this.store.getState().settings.deviceId && latest.version <= preAdopt.localVersion;
    if (folderDoc && guardMax > preAdopt.lastSyncedVersion && !latestIsOurOwn) {
      // "Unsynced changes" read from the PERSISTED row, not this tab's memory. The app stays
      // editable while locked and nothing propagates state between tabs, so a second tab can be
      // recording expenses while this one sits on the unlock screen: in-memory `dirty` was false,
      // the refusal never fired, and the replace below deleted that tab's rows — then the
      // baseline superseded them folder-wide.
      if (preAdopt.localVersion > preAdopt.lastSyncedVersion) {
        throw new Error(
          "This device has unsynced changes and the shared folder has newer data — sync on an up-to-date device first, then unlock here.",
        );
      }
      // Record WHICH file we adopted — its data is provably ours now, and without the key it
      // would stay flagged as unincorporated and block this device's baseline push.
      //
      // `expect` for the same reason the union loop below carries one: this is a full replace, so
      // a write landing between the read and the write (the other tab again, an autopay
      // reconcile) would be absent from what we adopt and invisible to the check.
      await this.store.applyDocument(readDocument(folderDoc, "snapshot"), {
        seenSnapshotKey: latest ? snapshotKey(latest) : undefined,
        expect: preAdopt,
        stay,
      }); // adopt the folder's latest v1 data → now current
      adoptedLatest = true;
    }

    // Every file AT `guardMax` must be accounted for before the baseline declares that version
    // superseded. A version COLLISION means several files share it and none is "the latest" —
    // each can hold records the others lack — and we still hold the v1 codec, so unioning them
    // needs no user step.
    //
    // `latest` is in this loop too whenever the adopt above did NOT run (we weren't behind, or
    // the file isn't decodable v1). Claiming its key unconditionally was silent data loss: with
    // `guardMax === lastSyncedVersion` — a peer's concurrent push landing after our TOCTOU
    // re-list — or with a latest in a format we can't read at all, the baseline published
    // straight over a file whose rows were never read, and the claim defeated the very hazard
    // rule meant to catch it.
    //
    // The set is files at `guardMax` PLUS every hazard above our watermark — not just the
    // collision set. `bumpVersionAbove(guardMax)` moves the watermark to `guardMax`, which
    // supersedes a peer file sitting BETWEEN our old watermark and it; those rows were never read
    // and would be lost with no prompt (confirmed by probe, and it happens with a foreign max too,
    // so it long predates this loop). Unioning such a file can resurrect rows deleted since —
    // merging never deletes — but that is recoverable by deleting them again, whereas losing a
    // peer's only copy is not. Files strictly BELOW our watermark are genuinely superseded and are
    // deliberately NOT unioned, so no ancient deletions come back.
    //
    // Anything we cannot decode or fetch is left UNRECORDED, so the ordinary push guard keeps
    // protecting it — a blocked push beats a silent overwrite.
    const incorporated: string[] = adoptedLatest && latest ? [snapshotKey(latest)] : [];
    const unreadable: { key: string; reason: "format" | "error" }[] = [];
    let mustAccountCount = 0;
    const stored = await this.store.persistedSyncState();
    const seenAlready = new Set(stored.seenSnapshots);
    const own = ownBound(stored); // the same bound the hazard rule applies, not a second copy
    // The SAME rule as the push guard, asked for rather than restated: two copies of "what
    // counts as unread" is how the migration guard and the push guard came to disagree.
    const hazards = this.hazards(metas, { ...stored, lastSyncedVersion: preAdopt.lastSyncedVersion });
    const mustAccount = [
      ...new Map(
        [...metas.filter((m) => m.version === guardMax), ...hazards].map((m) => [m.id, m]),
      ).values(),
    ].filter((m) => !(adoptedLatest && m.id === latest?.id));
    mustAccountCount = mustAccount.length + (adoptedLatest && latest ? 1 : 0);
    for (const file of mustAccount) {
      const key = snapshotKey(file);
      if (baselineClaim(file, { own, seen: seenAlready }) !== "must-read") {
        incorporated.push(key); // ours (same database), or already incorporated
        continue;
      }
      try {
        const bytes = await provider.download(file.id);
        if (encryptedFormat(bytes) !== "pfdb-v1") {
          unreadable.push({ key, reason: "format" }); // not ours to read → leave it guarded
          continue;
        }
        const doc = readDocument(await v1codec.decode(bytes), "snapshot");
        // Fingerprint WITH the data, and revalidated inside the write lock: this is a full
        // replace, so a write landing between the read and the write (another tab, an autopay
        // reconcile) would otherwise be absent from the plan and invisible to the check:
        // deleted silently.
        const { doc: local, fingerprint } = await this.store.exportWithFingerprint();
        const merged = applyChoices(planMerge(local.data, doc.data, { align: alignFor(local.data, doc.data) }), {});
        await this.store.applyDocument(
          { schemaVersion: docSchemaVersion(merged), version: Math.max(local.version, doc.version), data: merged },
          { dirty: true, seenSnapshotKey: key, expect: fingerprint, stay },
        );
        incorporated.push(key);
      } catch (e) {
        // The device was pointed at another folder meanwhile. That ends the upgrade, and it is
        // said as what it is: below, it would be told as a snapshot that couldn't be read.
        if (e instanceof SyncTargetChangedError) throw e;
        // Undecodable, unreachable, or raced by a concurrent write → don't claim it.
        unreadable.push({ key, reason: e instanceof UnusableFileError ? "format" : "error" });
      }
    }

    // STOP HERE if anything at the floor is unaccounted for — before minting a keyring.
    //
    // Leaving it unclaimed is the right call (a blocked push beats a silent overwrite), but
    // letting the migration FINISH around it was a trap: the keyring was minted and adopted and
    // `vaultKdf` cleared, so this device held only a v2 codec while a v1 file blocked its every
    // push. "Pull latest" cannot decode that file, re-unlocking no longer re-runs the migration
    // (the keyring is now set), and the error even blamed another device for still upgrading — a
    // permanently dead sync whose only exit was deleting the file in Drive by hand. One transient
    // 503 was enough. Refusing instead leaves the device on v1, forks no DEK, and stays
    // retryable.
    if (incorporated.length < mustAccountCount) {
      throw new Error(
        unreadable.some((u) => u.reason === "format")
          ? UPGRADE_STOPPED
          : "Couldn't read one of the shared folder's snapshots just now, so the encryption upgrade was not started — nothing has changed. Check the connection and unlock again.",
      );
    }

    // Reuse the legacy salt for the KEK (no need to change it) — the DEK is fresh.
    const minted = await this.mintKeyring(passphrase, legacyKdf, 1, at);
    await this.pushKeyring(minted, provider);
    // A device that migrated concurrently may have won — adopt its DEK and let it
    // publish the baseline (never fork a second DEK for the folder).
    if (await this.reconcileMintRace(passphrase, minted, at)) {
      this.refreshPhase();
      return;
    }
    // Floor the baseline at the version our guard validated (NOT a fresh re-list):
    // if a snapshot landed after the guard, runSync's own pull-before-push guard
    // then catches it instead of us silently superseding it.
    // Only the keys of files we ACTUALLY incorporated, from the SAME listing the guard validated
    // (not a fresh one) — so a snapshot that landed afterwards, or a sibling we couldn't decode,
    // is left to runSync's own guard rather than silently superseded. Our own files, and
    // everything strictly below the floor, need no key.
    await this.publishBaseline(stay, guardMax, incorporated);
  }

  /** Verify a legacy v1 key against the latest v1 snapshot (or the local sentinel).
   *  True when there is genuinely nothing to verify against (brand-new). */
  private async verifyLegacy(key: CryptoKey, kdf: KdfParams, provider: DriveSyncProvider | null): Promise<boolean> {
    if (provider) {
      const latest = latestSnapshot(await provider.list());
      if (latest) {
        const bytes = await provider.download(latest.id);
        if (encryptedFormat(bytes) === "pfdb-v1") {
          try {
            await createEncryptedCodec<SnapshotDoc>(key, kdf).decode(bytes);
            return true;
          } catch {
            return false;
          }
        }
      }
    }
    const check = this.store.getState().settings.vaultCheck;
    if (check) {
      try {
        return (await decryptJson<string>(key, check)) === VAULT_SENTINEL;
      } catch {
        return false;
      }
    }
    // Fail CLOSED: migration only runs when a v1 vault exists, which for any real
    // v1 device means there's ciphertext (a snapshot or the local sentinel) to
    // verify against. Nothing to verify → treat as wrong, never accept an arbitrary
    // passphrase and re-mint the vault under it.
    return false;
  }

  /** Publish the current local state as a fresh v2 baseline snapshot, lifting the
   *  version above the folder's max so its latest becomes DEK-readable. Used by
   *  migration and by a fresh-DEK password reset.
   *
   *  `floor`: when the caller already validated the folder's max version (e.g.
   *  migration's current-device guard), pass it so a snapshot that lands AFTER that
   *  check isn't silently marked superseded — runSync's own pull-before-push guard
   *  then catches it. Omit (deliberate reset) to supersede everything now present.
   *
   *  `stay`: the folder, and the stay in it, that the caller worked all this out for. A baseline
   *  declares what is in a folder superseded by this device's data, so it is only ever made for
   *  that one: not for a folder this tab has been pointed at since (the engine built here would
   *  be for it), and not recorded once the device has left (the store refuses that). */
  private async publishBaseline(stay: SyncStay | undefined, floor?: number, supersededKeys?: readonly string[]): Promise<void> {
    this.refreshPhase(); // engine now seals with the (new) DEK; new dekId → fresh session file
    const engine = this.engine;
    if (!engine || !this.provider) return; // no folder → local IS the source of truth
    if (!sameStay(this.recordsFor(), stay)) throw new SyncTargetChangedError();
    let max = floor;
    let keys = supersededKeys;
    if (max === undefined) {
      // No caller-validated floor → this listing defines both the floor AND what is superseded.
      const metas = await engine.list();
      max = metas.reduce((m, x) => Math.max(m, x.version), 0);
      keys = metas.map(snapshotKey);
    }
    // A baseline declares the folder's files superseded, and an Undo merge would make the merged
    // one unread again, under a key this device may no longer hold (a forgotten-password reset):
    // sync would then stop on a file it can't open. So a baseline ends the offer, first, so that
    // a failure in between can only lose the offer.
    await this.endUndo();
    // The keys matter as much as the floor: since a file AT the watermark counts as a hazard,
    // a baseline that recorded only the number could never be published.
    await this.store.bumpVersionAbove(max, keys ?? [], stay);
    // Only now: had that write failed, nothing would be waiting to be sent, and the next sync has to
    // find out by itself that the folder holds nothing this key opens.
    this.sessionVerified = true; // our DEK is authoritative for this new baseline
    this.keyProven = true; // the folder is started afresh under it, here
    await this.syncNow();
  }

  async lock(): Promise<void> {
    await clearVaultKey();
    this.hold(null);
    this.keyringEnsured = false;
    this.refreshPhase(); // also tears down the engine (no codec → no engine)
  }

  /** Restore the DEK from this device's keystore (no passphrase needed) after a
   *  refresh. Only for a v2 vault — a legacy device (no cached keyring) is left for
   *  unlock (which migrates). ALWAYS refreshes the phase (even when it can't
   *  restore) so a configured-but-locked device — including a LOCAL-ONLY one with no
   *  Drive client id, where nothing else refreshes the phase on boot — shows "locked"
   *  (or "no-vault"), not the misleading setup screen for a vault that exists. */
  async restoreFromKeystore(): Promise<boolean> {
    const restored = await this.takeKeyFromBrowser();
    this.refreshPhase(); // derive phase from settings: ready (codec) / locked / no-vault
    return restored;
  }

  /** Take up the key the browser keeps for the password file on record, if it keeps one. Says
   *  whether it did. A key kept under another id is another file's: the device stays locked. */
  private async takeKeyFromBrowser(): Promise<boolean> {
    const onRecord = this.store.getState().settings.vaultKeyring;
    const stored = onRecord ? await loadVaultKey() : null;
    if (!onRecord || !stored || (stored.dekId ?? onRecord.dekId) !== onRecord.dekId) return false;
    this.hold(stored.key, onRecord, stored.dekId !== undefined);
    this.keyringEnsured = false; // re-confirm the folder carries our keyring on next sync
    return true;
  }

  /** May this tab's key be put into the folder's password file (`remote`: the one there now)? Yes
   *  when that file is for this very key, when it opens any snapshot in there, and when there is
   *  nothing in there. Else it would become the folder's key in place of the one that does. */
  private async keyIsFolders(provider: DriveSyncProvider, remote: Keyring | null): Promise<boolean> {
    if (remote && this.keyKnown) return true;
    const files = (await provider.list().catch(passwordNotSaved)).sort((a, b) => b.version - a.version); // the likeliest first
    for (const file of files) {
      const bytes = await provider.download(file.id);
      if (await this.codec?.decode(bytes).then(() => true, () => false)) return true;
    }
    return !remote && files.length === 0;
  }

  /** Change the password while UNLOCKED (also the forgot-password recovery path,
   *  since it needs only the held DEK, not the old passphrase): re-wrap the SAME
   *  DEK under the new passphrase and publish a new keyring version. No snapshot is
   *  rewritten — every old file stays readable, and other devices keep syncing
   *  (they just need the new password at their next unlock). */
  async changePassword(newPassphrase: string): Promise<void> {
    // The new password file goes to the folder the device syncs with as stored, never to one
    // another tab has since moved it away from.
    await this.caughtUp();
    const dek = this.dek;
    if (!dek) throw new Error("Unlock first to change the password.");
    // That folder to the end, whatever this tab is pointed at while the steps below wait. And the
    // new password is recorded on the device only while the device is still on it (`onlyOn`):
    // recorded after a move, it would be the old folder's password file on a device that syncs
    // with another folder, and could be put there by its next sync.
    const at = this.vaultTarget();
    const { provider, stay, file: local } = at;
    if (!local) throw new Error("No vault to change — set a password first.");
    let baseVer = local.version;
    let tried = false; // whether the key was tried in a folder that has a password file for its id
    if (provider) {
      // Let a network error propagate (abort) rather than publishing blind.
      const remote = await this.remoteKeyring(provider);
      if (remote) {
        // If the folder's DEK was rotated on another device (a reset), our held DEK
        // is stale — re-wrapping it would enshrine the WRONG DEK as the folder's
        // latest keyring and make everyone's snapshots unreadable. Refuse; the user
        // must reload/unlock for the folder's current DEK first.
        if (remote.dekId !== local.dekId) {
          throw new Error(
            "The folder's encryption changed on another device — reload and unlock before changing the password.",
          );
        }
        baseVer = Math.max(baseVer, remote.version);
      }
      // The same when that newest file is damaged: the list still says which key it is for. Ours
      // would take its place, and nobody could open what was saved since the reset.
      const newest = newestKeyring(await provider.listKeyrings());
      if (newest?.dekId && newest.dekId !== local.dekId && newest.version >= local.version) throw new Error(KEY_NOT_SHOWN.otherFile);
      if (!(await this.keyIsFolders(provider, remote))) throw new Error(this.keyKnown ? KEY_NOT_SHOWN.otherKey : KEY_NOT_SHOWN.unsure);
      tried = remote !== null;
    }
    const kdf = newSalt();
    const kek = await deriveKey(newPassphrase, kdf);
    const wrappedDEK = await wrapDek(kek, dek);
    // SAME dekId — this is a re-wrap of the existing DEK, not a new vault.
    const keyring: Keyring = {
      format: KEYRING_FORMAT,
      version: baseVer + 1,
      dekId: local.dekId,
      kdf,
      wrappedDEK,
    };
    // Cache locally first so a failed upload doesn't lose the new password on this
    // device (the DEK is unchanged regardless). Reset keyringEnsured so that if the
    // Drive upload below fails transiently, the NEXT sync's ensureRemoteKeyring still
    // re-verifies and repairs the folder's keyring (rather than skipping it and
    // leaving Drive on the old keyring while this device is on the new password).
    await this.store.saveSettings(newFile(at, keyring));
    if (this.dek === dek) this.keyFile = keyring;
    this.keyringEnsured = false;
    if (provider) {
      const unconfirmed = (): never => {
        throw new Error(NEW_PASSWORD_HERE);
      };
      const res = await provider.putKeyring(keyring.version, keyring.dekId, encodeKeyring(keyring)).catch(unconfirmed);
      // TOCTOU: another device may have changed the password at the same version.
      // Both wrap the SAME DEK, so no data is at risk; the folder just converges to
      // one winning keyring. Adopt the authoritative latest so this device agrees
      // with the rest on which password is current.
      // Seed with the file we just wrote, so read-after-write lag returning an empty
      // list can't throw, and use the shared newest-keyring order so this agrees
      // with getLatestKeyring/prune on who won.
      const all = await provider.listKeyrings().catch(unconfirmed);
      // Concurrent DESTRUCTIVE RESET detection: a same-or-higher-version keyring with a
      // DIFFERENT dekId (visible cheaply via the mirrored appProperty) means the folder's
      // DEK is being rotated. Our old-DEK keyring must NOT stay authoritative over the
      // new-DEK data — even if we'd win the (version,id) tiebreak, and even before the
      // reset's baseline snapshot is visible (which is why dekDecodesFolder alone isn't
      // enough here). Drop and require re-unlock; the reset device re-lifts its keyring
      // above ours via ensureRemoteKeyring on its NEXT sync (not inside resetPassword).
      if (all.some((k) => k.id !== res.id && k.version >= res.version && k.dekId && k.dekId !== local.dekId)) {
        void provider.pruneKeyrings(SYNC.KEYRING_KEEP).catch(() => {});
        await this.dropLocalVault(stay);
        throw new Error(
          "The vault was reset on another device — reload and unlock with the new password.",
        );
      }
      const winner = newestKeyring([res, ...all]) ?? res;
      if (winner.id !== res.id) {
        void provider.pruneKeyrings(SYNC.KEYRING_KEEP).catch(() => {});
        const remoteWinner = await this.remoteKeyring(provider).catch(() => null);
        if (remoteWinner && remoteWinner.dekId !== local.dekId) {
          // A concurrent RESET rotated the DEK — our held DEK is now stale. Drop the
          // local vault (clears dek/codec/keyring) so state can't desync; the user
          // re-unlocks for the folder's current DEK.
          await this.dropLocalVault(stay);
          throw new Error(
            "The vault was reset on another device — reload and unlock with the new password.",
          );
        }
        // Concurrent SAME-DEK change: our DEK is still correct; adopt the winner's
        // keyring so this device agrees on the current password, then report it.
        if (remoteWinner) await this.store.saveSettings(newFile({ stay, file: keyring }, remoteWinner));
        this.refreshPhase();
        throw new Error(
          "The password was also changed on another device at the same time — that one won. Use it (or change again).",
        );
      }
      // We WON the tiebreak. A concurrent destructive RESET (different dekId) is
      // already caught above by the `all.some(...)` dekId check, and if its keyring
      // only becomes visible later, our next runSync's ensureRemoteKeyring detects the
      // different-dekId keyring and drops. We deliberately do NOT re-check
      // dekDecodesFolder() here: it returns false for a merely v1 latest (the
      // documented interrupted-migration window) too, which would spuriously drop a
      // perfectly valid same-DEK password change and show a false "vault was reset".
      void provider.pruneKeyrings(SYNC.KEYRING_KEEP).catch(() => {});
    }
    // That folder's password file now holds this very key. With no folder looked at, or an empty one,
    // nothing says it is the key of this id in the folder where the id comes from.
    if (tried) this.keyShown(dek, local.dekId);
    this.refreshPhase();
  }

  /** Forgotten-password reset. If this device still holds the DEK, re-key
   *  non-destructively (all old files stay readable) via changePassword. Otherwise
   *  mint a FRESH vault from the local plaintext and publish a new baseline —
   *  OLD-DEK Drive snapshots/backups become unreadable (unrecoverable without the
   *  old password). Guarded so it can only run when THIS device holds the folder's
   *  latest, so it can never orphan newer shared data. No local data is lost. */
  async resetPassword(newPassphrase: string): Promise<void> {
    await this.caughtUp(); // as in `changePassword`
    const at = this.vaultTarget(); // the fresh start below is for this folder, on this stay
    if (!this.dek) await this.takeKeyFromBrowser();
    if (this.dek) {
      await this.changePassword(newPassphrase);
      return;
    }
    // No DEK available → the folder's OLD-DEK data can't be decoded and will be
    // SUPERSEDED by this device's local state. Only allow that when THIS device
    // already holds the folder's latest version — otherwise publishing our (possibly
    // stale) local state would ORPHAN newer shared data (data loss). Behind → refuse
    // and point the user at a non-destructive recovery. Let a transport error
    // propagate (never reset blind).
    if (at.provider) {
      const folderMax = (await at.provider.list().catch(passwordNotSaved)).reduce((m, x) => Math.max(m, x.version), 0);
      // Stored watermark: a sibling tab may have pulled since this tab loaded, and refusing a
      // reset on a stale reading sends the user down a recovery path they don't need.
      if (folderMax > (await this.store.persistedSyncState()).lastSyncedVersion) {
        throw new Error(
          "This device's data is behind the shared folder, so resetting here would lose the newer changes. " +
            "Reset from a device that's up to date, or use “Change password” on a device that's still unlocked (keeps everything). " +
            "If no device can open the folder, close this, choose a new, empty folder with “Re-pick folder” in Settings, and reset there: it starts from this device's data, and the old folder stays as it is.",
        );
      }
    }
    // Fresh vault from local data (old-DEK files become unreadable, but no local data lost).
    let baseVer = at.file?.version ?? 0;
    if (at.provider) {
      const remote = await this.remoteKeyring(at.provider).catch(() => null);
      if (remote) baseVer = Math.max(baseVer, remote.version);
    }
    const keyring = await this.mintKeyring(newPassphrase, newSalt(), baseVer + 1, at);
    await this.pushKeyring(keyring, at.provider).catch(() => {});
    await this.publishBaseline(at.stay);
  }

  // -- drive ---------------------------------------------------------------
  // Note: configuring Drive / picking a folder does NOT require a vault — you
  // can connect a folder and only later set a passphrase (or vice versa). The
  // engine (which encrypts) only comes alive once BOTH provider and codec exist.
  configureDrive(clientId: string): void {
    // Reuse the existing auth (and its session) if the client id is unchanged —
    // recreating it would reset the session file and create a duplicate.
    if (!this.auth || this.clientId !== clientId) {
      const make = this.deps.auth ?? ((id, deps) => new GoogleAuth(id, deps));
      this.auth = make(clientId, { account: () => this.syncAccount() });
      this.clientId = clientId;
      // Ready before the first tap, so Reconnect can open Google's window inside it.
      void this.auth.warmUp();
    }
    this.refreshPhase();
  }

  /** The Google account this device syncs with, once one is remembered. */
  syncAccount(): GoogleAccount | undefined {
    return this.store.getState().settings.drive?.account;
  }

  /** Can sync and the price sheet reach Google right now, without the user doing anything? */
  signedIn(): boolean {
    return this.auth?.signedIn() ?? false;
  }

  /** Google's sign-in for this device. Everything that opens Google's window needs it. */
  private needAuth(): GoogleAuth {
    if (!this.auth) throw new Error("configure the Drive client id first");
    return this.auth;
  }

  /** What this tab has the device syncing with, by id. As fresh as its last `caughtUp`. */
  private targetIds(): SyncTargetIds {
    const drive = this.store.getState().settings.drive;
    return { folderId: drive?.folderId, accountId: drive?.account?.id };
  }

  /** A GOOGLEFINANCE price oracle bound to this session's OAuth, or null when
   *  Drive isn't configured (no client id yet). The sheet id is persisted in
   *  device-local settings via the store. `create: false`: it never makes the sheet (the
   *  automatic refresh). */
  priceOracle(opts: { create?: boolean } = {}): SheetsOracle | null {
    const auth = this.auth;
    if (!auth) return null;
    // The sheet is not a sync operation, so nothing else brings this tab up to date before it
    // asks for a token: it does so itself, and is then given the token of the account the device
    // syncs with as stored, not of one another tab has since moved it away from.
    const tokens: TokenSource = {
      getToken: async () => {
        await this.caughtUp();
        return auth.getToken();
      },
      invalidate: (token) => auth.invalidate(token),
    };
    return new SheetsOracle(tokens, {
      getSheetId: () => this.store.getState().settings.priceSheetId,
      setSheetId: (id) => this.store.saveSettings({ priceSheetId: id }),
    }, opts);
  }

  /** May `grant`'s account sync on this device? Returns when it may, remembering it the first
   *  time; throws when it may not, and its token is then never used for anything.
   *
   *   - An account is remembered: only that one. Picking another in Google's window is the
   *     mistake this exists for. That account reads the folder as EMPTY (it never opened it), and
   *     an empty folder is one this app is willing to start a new copy in.
   *   - None is remembered but a folder is connected (sync was set up before accounts were
   *     remembered): the folder vouches. An account that can open it is in; one that can't is the
   *     wrong one. Not being able to ASK is neither, and remembers nothing.
   *   - Neither: the first account connected is the one remembered.
   *
   *  Judged against what is STORED, not what this tab last saw: another tab may have changed the
   *  account or the folder since, and an answer about the old ones would let in the account the
   *  device has just left. So the tab catches up first, and the write at the end goes through
   *  only if the stored row still says what was judged (`pointSyncAt`).
   *
   *  Changing the account on purpose is `switchAccount`, a separate and deliberate flow. */
  private async admit(grant: Grant): Promise<void> {
    await this.caughtUp();
    const drive = this.store.getState().settings.drive;
    const known = drive?.account;
    const picked = grant.account;
    if (known) {
      if (known.id !== picked.id) {
        throw new WrongAccountError(
          `You picked ${picked.email}, but sync on this device uses ${known.email}. Nothing was synced. Tap Reconnect and choose ${known.email}.`,
        );
      }
    } else if (drive?.folderId) {
      const opens = await canOpen(grant.token, drive.folderId, this.deps.fetchImpl);
      const folder = drive.folderName ? `"${drive.folderName}"` : "this device's sync folder";
      if (opens === "no") {
        throw new WrongAccountError(
          `${picked.email} can't open ${folder}. Nothing was synced. Tap Reconnect and choose the Google account you set sync up with. If this is that account, open Settings and pick the folder again.`,
        );
      }
      if (opens === "unknown") {
        throw new Error(`Couldn't check ${picked.email} against ${folder} just now. Nothing was synced. Check your connection and tap Reconnect again.`);
      }
    }
    // Also for the account already known, and even when nothing differs: its address is what
    // Reconnect pre-selects, and can change while the account stays the same; and this write is
    // where the stored row is held against what was just judged, in the write's own lock.
    await this.store.pointSyncAt({ account: picked }, { folderId: drive?.folderId, accountId: known?.id });
  }

  /** Change what this device syncs with: the folder, the account, or both, with the token for it
   *  when there is a new one. One step, which no push or pull can run through the middle of, and
   *  which is refused when the device no longer syncs with `from` (what the change was decided
   *  against: another tab got there first).
   *
   *  A DIFFERENT folder is one this device has never read: the store starts its sync record again
   *  in the same write that names the folder (`pointSyncAt`), so the old folder's watermark is
   *  never paired with the new one. */
  private retarget(to: SyncTarget, from: SyncTargetIds, grant?: Grant): Promise<void> {
    return this.serialize(async () => {
      await this.store.pointSyncAt(to, from);
      // Only now: a token is used for the account the settings name, so they go first.
      if (grant) this.auth?.keep(grant);
      await this.reconcileVaultWithFolder();
      this.refreshPhase();
      if (to.folder) void this.withdrawMoveNotices();
    });
  }

  /** Google's folder picker, opened as `token`'s account. */
  private openPicker(apiKey: string, token: string): Promise<{ id: string; name: string } | null> {
    return (this.deps.pickFolder ?? pickFolder)(apiKey, token);
  }

  /** Interactive: consent + folder picker. Returns the chosen folder. */
  async connectFolder(apiKey: string): Promise<{ id: string; name: string } | null> {
    const auth = this.needAuth();
    let token: string;
    // A grant that isn't in use yet. With a folder connected but no account remembered, it is the
    // folder picked next that says this account may sync here, so until then nothing is kept:
    // cancelling the picker leaves the device exactly as it was.
    let pending: Grant | undefined;
    if (auth.signedIn()) {
      await this.caughtUp(); // the picker must open as the account the device syncs with as stored
      token = await auth.getToken();
    } else {
      // Straight to Google's window, before anything is awaited: a browser opens it only from the tap.
      const grant = await auth.request({ hint: this.syncAccount()?.email });
      await this.caughtUp();
      const drive = this.store.getState().settings.drive;
      if (drive?.account || !drive?.folderId) {
        await this.admit(grant);
        auth.keep(grant);
      } else {
        pending = grant;
      }
      token = grant.token;
    }
    // The folder is picked as this account, for a device that syncs with this folder. If another
    // tab changes either while the picker is open, the pick is for a device that no longer exists.
    const from = this.targetIds();
    const folder = await this.openPicker(apiKey, token);
    if (!folder) return null;
    await this.retarget({ folder, account: pending?.account }, from, pending);
    return folder;
  }

  /** Reconnect, in one tap, WITHOUT re-picking the folder: for when the token ran out (about
   *  every hour) or was revoked. Google's window opens on the remembered account, so there is no
   *  chooser to mis-pick in; whichever account comes back is checked before its token is used for
   *  anything (`admit`); then the folder is looked at again.
   *
   *  Doesn't throw for a sign-in that didn't work: why goes into the status, where the banner
   *  shows it beside the Reconnect button on every screen. */
  async reconnect(): Promise<StartupCheck> {
    const auth = this.needAuth();
    this.set({ authProblem: undefined });
    const hinted = this.syncAccount();
    try {
      // Straight to Google's window, before anything is awaited: a browser opens it only from the tap.
      const grant = await auth.request({ hint: hinted?.email });
      await this.caughtUp();
      const now = this.syncAccount();
      if (hinted && now && hinted.id !== now.id && grant.account.id === hinted.id) {
        // The window was opened on the account this tab remembered, and answered as it, but
        // another tab has since moved the device to a different one. Nobody picked the wrong
        // account: the answer is dropped without complaint. If the other tab's sign-in reaches
        // this one there is nothing left to do; if not, the next tap asks for the right account.
        if (!auth.signedIn()) {
          throw new Error(`Sync on this device now uses ${now.email}: that was changed in another tab. Tap Reconnect again to sign in as ${now.email}.`);
        }
      } else {
        await this.admit(grant);
        auth.keep(grant);
      }
    } catch (e) {
      // The stored row moved between the check and the write (another tab, in that instant). The
      // store's own sentence is worded for a dialog; here it is read beside the Reconnect button.
      const why =
        e instanceof SyncTargetChangedError
          ? "Sync on this device was changed in another tab while you were signing in. Nothing was synced. Tap Reconnect again."
          : errorWords(e);
      this.set({ needsAuth: true, authProblem: why });
      return { kind: "unavailable" };
    }
    return this.resume();
  }

  /** Pick sync back up once a usable token is in place. The folder is looked at again FIRST: a
   *  device that was signed out may have fallen behind (and its last look may have failed for want
   *  of a token, leaving "couldn't reach the folder" on screen). Only when nothing there needs
   *  reviewing is this device's waiting work published. */
  private async resume(): Promise<StartupCheck> {
    this.refreshPhase();
    this.set({ rechecking: true });
    let check: StartupCheck;
    try {
      check = await this.startupCheck();
    } finally {
      this.set({ rechecking: false });
    }
    if ((check.kind === "up-to-date" || check.kind === "applied") && this.engine && this.store.getState().dirty) {
      await this.syncNow().catch(() => {}); // however it ends, the status says so
    }
    return check;
  }

  // -- changing the Google account, on purpose --------------------------------
  // Reconnect never changes the account. This is the one way to, in steps the UI walks through:
  // `readyToLeave` (is the current folder settled?), `chooseAccount` (which account, and what
  // would that mean?), `pickFolderFor` (where, when the new account can't open the current
  // folder), `switchAccount` (do it). Nothing changes before the last one, and nothing of the
  // user's is ever deleted from either account.

  /** `readyToLeave` for a device with no key for the folder it is leaving. If it has never synced
   *  with this folder, nothing of its own is there and it has loaded nothing from it: nothing is
   *  left half-way. If it has, it let go of its key since (the folder's password was changed
   *  elsewhere), and it can neither save what it has waiting nor load what the others saved. */
  private async settledWithoutKey(): Promise<{ ok: true } | { ok: false; why: string }> {
    if ((await this.store.persistedSyncState()).lastSyncedVersion === 0) return { ok: true };
    return { ok: false, why: LEAVING_WITHOUT_PASSWORD };
  }

  /** Before leaving the current folder: has this device saved everything to it, and loaded
   *  everything from it? Whatever isn't settled now stays on one side only after the switch. */
  async readyToLeave(): Promise<{ ok: true } | { ok: false; why: string }> {
    await this.caughtUp(); // the folder being left is the one the device syncs with as stored
    const { drive } = this.store.getState().settings;
    if (!drive?.folderId) return { ok: true }; // no folder: nothing to leave
    if (this.status.phase === "no-vault") return this.settledWithoutKey();
    if (this.status.phase === "locked") {
      return { ok: false, why: "This device is locked. Unlock it first (Backup password), so it can save its latest changes to the current folder." };
    }
    try {
      await this.syncNow(); // lists the folder, and publishes what this device has waiting
      // Another tab was syncing, so this one neither looked at the folder nor sent anything: the
      // answer would be about the folder as it last saw it.
      if (this.lastRunSkipped) {
        return { ok: false, why: "Another tab of this app is saving to the current folder right now. Try again in a moment." };
      }
    } catch (e) {
      // The sync found this device's key is not the folder's, and let go of it: the folder was
      // reached, and the device is now one with no key for it.
      if (e instanceof KeyNotThisFoldersError) return this.settledWithoutKey();
      // Signed out, or holding a token Google has stopped accepting before this device expected.
      if (e instanceof SignInRequiredError) {
        const who = drive.account?.email ?? "its current Google account";
        return {
          ok: false,
          why: `This device isn't connected as ${who} right now. Close this and tap Reconnect first, so it can save its latest changes to the current folder and leave a note for your other devices.`,
        };
      }
      if (e instanceof DriveFullError || e instanceof FolderInBinError) return { ok: false, why: e.message };
      return { ok: false, why: "Couldn't reach the current folder just now, so this device's latest changes may not be saved there." };
    }
    const check = this.status.lastCheck;
    const behind = check && "behind" in check ? check.behind : 0;
    if (behind > 0) {
      return {
        ok: false,
        why: `${behind} snapshot${behind === 1 ? "" : "s"} from your other devices ${behind === 1 ? "hasn't" : "haven't"} been loaded on this device yet. Close this, tap Pull latest, then come back.`,
      };
    }
    if (this.status.phase === "error") return { ok: false, why: this.status.message ?? "Sync has a problem that needs sorting out first." };
    if (this.store.getState().dirty) return { ok: false, why: "This device still has changes that aren't saved to the current folder." };
    return { ok: true };
  }

  /** Ask which Google account to use instead (always with Google's chooser), and say what
   *  choosing it would mean. Nothing changes, and the token it comes with is not put to use. */
  async chooseAccount(): Promise<AccountChoice> {
    const auth = this.needAuth();
    // Straight to Google's window, before anything is awaited: a browser opens it only from the tap.
    const grant = await auth.request({ choose: true });
    await this.caughtUp(); // what choosing it means is worked out against what is stored
    const drive = this.store.getState().settings.drive;
    if (drive?.account?.id === grant.account.id) return { kind: "same", account: grant.account };
    const from: SyncTarget = {
      account: drive?.account,
      folder: drive?.folderId ? { id: drive.folderId, name: drive.folderName ?? "" } : undefined,
    };
    if (!from.folder) return { kind: "keeps-folder", grant, from };
    const opens = await canOpen(grant.token, from.folder.id, this.deps.fetchImpl);
    if (opens === "unknown") {
      throw new Error("Couldn't check whether that account can open the current sync folder. Nothing changed. Check your connection and try again.");
    }
    return { kind: opens === "yes" ? "keeps-folder" : "needs-folder", grant, from };
  }

  /** Pick the folder a newly chosen account will sync with, and say whether it already holds
   *  synced data (asked as that account, of the folder it picked). Nothing changes. */
  async pickFolderFor(grant: Grant, apiKey: string): Promise<{ id: string; name: string; hasData: boolean } | null> {
    const folder = await this.openPicker(apiKey, grant.token);
    if (!folder) return null;
    return { ...folder, hasData: await folderHasSyncData(grant.token, folder.id, this.deps.fetchImpl) };
  }

  /** Carry out a switch the user has confirmed: from now on this device syncs as the chosen
   *  account, with `folder` when one was picked for it. `choice` is what `chooseAccount` returned:
   *  if the device no longer syncs with what the choice was worked out against (`choice.from`,
   *  which is what the user was shown), nothing changes and this throws.
   *
   *  When the folder changes, the old one first gets a note for the devices that still sync
   *  there, while this device can still write to it (`noteLeft`: false when it couldn't, null
   *  when the folder stays and no note is called for). The new folder is then treated as never
   *  read: an empty one is seeded with this device's data under the same password, and one that
   *  already has data is offered for review before anything is loaded or published.
   *  `needsPassword`: this device could sync before the switch and can't now, because the new
   *  folder is protected with a password of its own. */
  async switchAccount(
    choice: { grant: Grant; from: SyncTarget },
    folder?: { id: string; name: string },
  ): Promise<{ noteLeft: boolean | null; needsPassword: boolean; check: StartupCheck }> {
    const { grant, from } = choice;
    const fromIds: SyncTargetIds = { folderId: from.folder?.id, accountId: from.account?.id };
    // Looked at before the note is left, and again inside the write that makes the change.
    await this.caughtUp();
    const now = this.targetIds();
    if (now.folderId !== fromIds.folderId || now.accountId !== fromIds.accountId) throw new SyncTargetChangedError();
    const unlocked = this.codec !== null;
    const leaving = leavesFolder(from, folder) ? this.provider : null;
    const noteId = leaving ? await this.leaveMoveNotice(leaving, grant.account.email) : null;
    try {
      await this.retarget({ folder, account: grant.account }, fromIds, grant);
    } catch (e) {
      // The note says this device moved to the chosen account. Unless it did after all (it now
      // syncs with the folder picked for that account), the note is taken back: the others must
      // not be told of a move that wasn't made, wherever else the device has gone meanwhile.
      if (leaving && noteId && (await this.store.persistedSyncState()).folderId !== folder?.id) {
        await leaving.remove(noteId).catch(() => {});
      }
      throw e;
    }
    const check = await this.resume();
    return { noteLeft: leaving ? noteId !== null : null, needsPassword: unlocked && this.codec === null, check };
  }

  /** Tell the devices that still sync with the folder `provider` talks to that this one is
   *  leaving it. Best effort: signed out of the old account, or offline, the switch still goes
   *  ahead. Returns the note's file id, or null when none could be left. */
  private async leaveMoveNotice(provider: DriveSyncProvider, to: string): Promise<string | null> {
    const { deviceId } = this.store.getState().settings;
    try {
      return await provider.putMoveNotice({ at: this.nowIso(), deviceId, to });
    } catch {
      return null;
    }
  }

  /** This device syncs with the folder it has just been pointed at, so a note it once left there
   *  saying it had moved away is no longer true: left in place, it would send the other devices
   *  after it. Only ever its own notes, and best effort, like leaving one. */
  private async withdrawMoveNotices(): Promise<void> {
    const provider = this.provider;
    if (!provider) return;
    try {
      const { deviceId } = this.store.getState().settings;
      for (const { id } of await provider.listMoveNotices()) {
        if (parseMoveNotice(await provider.download(id))?.deviceId === deviceId) await provider.remove(id);
      }
    } catch {
      /* the note stays; nothing else depends on it */
    }
  }

  /** Has another device left a note in this folder that it syncs elsewhere now? The newest one
   *  not dismissed here goes into the status. Beside the point of the check that calls it, so any
   *  failure is silence. */
  private async lookForMoveNotice(): Promise<void> {
    const provider = this.provider;
    if (!provider) return;
    try {
      const { drive, deviceId } = this.store.getState().settings;
      const dismissed = drive?.moveNoticeSeen ?? "";
      // A note dated ahead of this device's clock (by more than clocks differ) tells of no move
      // that has happened, and "Got it" on it would hide every real note until that date.
      const latest = Date.parse(this.nowIso()) + MOVE_NOTE_CLOCK_SLACK_MS;
      const notes = (await provider.listMoveNotices()).filter((note) => Date.parse(note.at) <= latest);
      // Newest first, and only a few: one note is all that is ever shown.
      for (const { id, at } of notes.slice(0, 5)) {
        if (at <= dismissed) return; // this one, and so every older one, was dismissed
        const notice = parseMoveNotice(await provider.download(id));
        if (!notice || notice.deviceId === deviceId) continue; // unreadable, or this device's own
        // `at` as the folder lists it: that is what the notes are ordered by, so it is what
        // dismissing this one has to remember.
        if (this.provider === provider) this.set({ moved: { ...notice, at } });
        return;
      }
    } catch {
      /* not worth a word */
    }
  }

  /** The user has read the note: don't show it, or any older one, on this device again.
   *
   *  Remembered for the folder the note was in, which is the one this tab is built for: a note is
   *  taken off the status whenever the tab is pointed at another folder
   *  (`forgetFolderObservations`). If another tab has moved the device since, there is nothing to
   *  remember: recorded against the folder it is on now, this note's date would hide every older
   *  note there, none of which was ever shown. */
  async dismissMoveNotice(): Promise<void> {
    const at = this.status.moved?.at;
    const stay = this.recordsFor();
    this.set({ moved: undefined });
    if (!at) return;
    await this.store.saveSettings(onlyOn(stay, { drive: { moveNoticeSeen: at } })).catch((e: unknown) => {
      if (!(e instanceof SyncTargetChangedError)) throw e;
    });
  }

  /** If the connected folder's vault uses a DIFFERENT DEK than ours (its keyring's
   *  dekId differs), our key can't decrypt the folder — drop the local vault so the
   *  user unlocks for THIS folder rather than writing forked snapshots under the
   *  wrong key. Falls back to the legacy salt comparison for a not-yet-migrated
   *  folder. Safe to call on startup and after a folder change. Ends with
   *  `SyncTargetChangedError`, having dropped nothing, when the device has been pointed at another
   *  folder since this tab last heard: what is found here is about a folder it has left. */
  async reconcileVaultWithFolder(): Promise<void> {
    const { provider, stay } = this.vaultTarget();
    if (!provider) return;
    const local = this.store.getState().settings.vaultKeyring;
    if (local) {
      let remote: Keyring | null;
      try {
        remote = await this.remoteKeyring(provider);
      } catch {
        return; // transient — the pre-push backstop still prevents poisoning
      }
      if (remote) {
        if (remote.dekId !== local.dekId) await this.dropLocalVault(stay);
        return;
      }
      // No keyring on the folder. If its latest snapshot is nonetheless a LEGACY v1
      // file, this is a folder we don't own an envelope vault on — either a foreign
      // v1 folder we mis-connected to, or a legacy folder we haven't migrated. Our v2
      // DEK doesn't belong here; drop so unlock re-derives (migrateFromV1 for our own
      // v1 data, or a clean adopt), rather than later stamping our keyring and
      // overwriting that folder's data. (A v2 latest with a deleted keyring is OUR
      // data — leave it; openVault/ensureRemoteKeyring recover it. Empty folder: fine.)
      let legacyLatest: boolean;
      try {
        const latest = latestSnapshot(await provider.list());
        legacyLatest = !!latest && encryptedFormat(await provider.download(latest.id)) === "pfdb-v1";
      } catch {
        return; // transient: leave the vault; the pre-push guards still prevent poisoning
      }
      if (legacyLatest) await this.dropLocalVault(stay);
      return;
    }
    // Legacy (pre-envelope) vault: compare KDF salts as before.
    const localKdf = this.store.getState().settings.vaultKdf;
    if (!localKdf) return;
    let remote: KdfParams | null;
    try {
      remote = await this.remoteKdfV1(provider);
    } catch {
      return;
    }
    if (remote && remote.salt !== localKdf.salt) await this.dropLocalVault(stay);
  }

  /** Forget this device's vault (key + cached keyring + codec) so the user must
   *  unlock for the current folder.
   *
   *  Only while the device, as stored, is still on `stay`, the folder whose password file said
   *  this device's key isn't its key. Once another tab has moved the device, the password file
   *  on record is the new folder's, and dropping it would lock the device out of a folder that
   *  nothing was found wrong with (`SyncTargetChangedError`, and nothing is dropped). */
  private async dropLocalVault(stay: SyncStay | undefined): Promise<void> {
    await this.store.saveSettings(onlyOn(stay, { vaultKeyring: undefined, vaultKdf: undefined, vaultCheck: undefined }));
    await clearVaultKey();
    this.hold(null);
    this.refreshPhase();
  }

  /** Provider needs only auth + folder (no vault) — so it can fetch the salt
   *  for a fresh-device unlock. */
  private rebuildProvider(): void {
    const stay = stayIn(this.store.getState().settings);
    const make = this.deps.provider ?? ((auth, id) => new DriveSyncProvider(auth, id, () => this.store.getState().settings.lastSyncedVersion > 0));
    this.provider = this.auth && stay ? make(this.auth, stay.folderId) : null;
  }

  /** Where a password step that begins now reads and writes (see `VaultTarget`). After `caughtUp`
   *  that is the folder the device syncs with as stored. Without it, it is the one this tab last
   *  heard of, and the step's writes to the device are refused if the device has left it. */
  private vaultTarget(): VaultTarget {
    this.rebuildProvider();
    const { settings } = this.store.getState();
    return { provider: this.provider, stay: stayIn(settings), file: settings.vaultKeyring };
  }

  /** Engine needs provider + codec (it encrypts). Preserves the session file
   *  across rebuilds ONLY while the folder and the stay in it are unchanged: re-picking a
   *  folder must start a fresh file in the NEW folder, not keep mutating the old one, and a
   *  device back in a folder it left must not take up the file it wrote there before: that file
   *  may be the only copy of what the folder held, and this device's data has been elsewhere. */
  private rebuildEngine(): void {
    const { settings } = this.store.getState();
    const folderId = settings.drive?.folderId ?? null;
    const joinedAt = settings.joinedAtVersion ?? 0;
    const stayUnchanged = this.onEngineStay(settings);
    // Identify the vault by its DEK id, NOT the codec object and NOT the KDF salt.
    // The DEK encrypts the snapshots and is stable across password changes, so a
    // lock→unlock OR a password change (same DEK, new salt) keeps the SAME session
    // file. Only a genuinely different DEK (different folder, fresh vault, restored
    // backup with a new DEK) must start a fresh file, since the old file's bytes
    // were sealed with a different DEK.
    const dekId = this.codec ? (settings.vaultKeyring?.dekId ?? null) : null;
    // When locked (codec null → dekId null) we compare against the LAST ACTIVE
    // dekId, so a later unlock with the same DEK still matches and resumes.
    const sameTarget = this.codec !== null && stayUnchanged && dekId === this.engineDekId;
    // Stash the live session id whenever an engine exists, so it survives the
    // codec-null gap during a lock.
    if (this.engine) this.stashedSessionFileId = this.engine.getSessionFileId();
    // Not across a stay, locked or not: a stash that outlived one came back as "this session's
    // file" once the device returned, and that file was then skipped by every look. And not
    // across a change of key: the app starts by taking the key up BEFORE it has a folder to talk
    // to, so the key alone has to clear it here, or the next rebuild (same stay, and by then the
    // same key) resumes the file written under the old key and overwrites it in place.
    if (!stayUnchanged || (dekId !== null && dekId !== this.engineDekId)) this.stashedSessionFileId = null;
    const prevSession = sameTarget ? this.stashedSessionFileId : null;
    this.engineFolderId = folderId;
    this.engineJoinedAt = joinedAt;
    if (dekId !== null) this.engineDekId = dekId; // keep prior dekId while locked
    if (!sameTarget) {
      // New vault/folder: re-verify before push, and re-confirm that THIS folder holds our
      // keyring. Left set after a folder change, a newly seeded folder got snapshots but no
      // keyring, so no other device could open it.
      this.unverified();
      this.builtFor++;
    }
    if (!this.provider || !this.codec) {
      this.engine = null;
      return;
    }
    this.engine = new SyncEngine<SnapshotDoc>({
      provider: this.provider,
      codec: this.codec,
      versionOf: (doc) => doc.version,
      author: settings.author,
      deviceId: settings.deviceId,
      schemaVersion: SCHEMA.version,
      appVersion: APP_VERSION,
    });
    if (prevSession) this.engine.setSessionFileId(prevSession);
  }

  /** Nothing is known (any more) about this tab's key and the folder it is pointed at. */
  private unverified(): void {
    this.sessionVerified = false;
    this.keyProven = false;
    this.keyringEnsured = false;
  }

  /** Record (`mark`) something a sync learned about the folder and key it began with, when
   *  `builtFor` stood at `built`. If the tab has been built for another folder or key since, what
   *  was learned is about the old one, and marking it would vouch for the new one unchecked. */
  private learned(built: number, mark: () => void): void {
    if (built === this.builtFor) mark();
  }

  private refreshPhase(): void {
    this.rebuildProvider();
    this.rebuildEngine();
    // AFTER the rebuild, so the engine is already pointing at the new folder and the switch is
    // noticed now rather than on the next observation.
    this.forgetOtherFolder();
    if (!this.codec) {
      // Distinguish a configured-but-LOCKED vault (DEK dropped from this browser,
      // but the cached keyring remains) from a device that has NEVER set a
      // passphrase — so the UI can say "unlock" instead of the misleading "set a
      // passphrase". A legacy v1 device (vaultKdf, not yet migrated) also counts as
      // configured → its unlock migrates it. Without this, locking looked like no-vault.
      const s = this.store.getState().settings;
      const configured = s.vaultKeyring !== undefined || s.vaultKdf !== undefined;
      this.set({ phase: configured ? "locked" : "no-vault" });
      return;
    }
    this.set({ phase: this.engine ? "ready" : "no-folder" });
    // Becoming ready with an already-dirty store should kick off a push.
    this.scheduleAutosave();
  }

  // -- push / pull ---------------------------------------------------------

  /** The folder this tab's engine reads and writes, and the stay in it the engine was built for:
   *  what any sync bookkeeping this tab records is about, and where anything it publishes goes.
   *  The store refuses both once the device has been pointed elsewhere (or has been away and come
   *  back) meanwhile. Undefined until an engine has been built for a folder. */
  private recordsFor(): SyncStay | undefined {
    return this.engineFolderId === null ? undefined : { folderId: this.engineFolderId, joinedAt: this.engineJoinedAt };
  }

  /** The stay each document this tab loaded was read on. A review stays open for as long as the
   *  user likes, and the device can be pointed at another folder meanwhile (and this tab can have
   *  caught up with that): what the document says is still about the folder it came from, as the
   *  device stood in it then, so that is what its write names. Kept beside the document rather
   *  than handed along with it, so nothing between the read and the write can drop it. */
  private readonly readFrom = new WeakMap<SnapshotDoc, SyncStay>();

  /** The stay a write of `doc` is about: the one it was read on, else the one this tab is on. */
  private stayOf(doc: SnapshotDoc): SyncStay | undefined {
    return this.readFrom.get(doc) ?? this.recordsFor();
  }

  /** The sync record as STORED, for a push that began on `on`.
   *
   *  Tabs share that record but not memory. While this tab waits on Google, another tab can point
   *  the device at a different folder or account, and load that folder's data. From then on the
   *  record (and the data) is about something this push never looked at. So every read of the
   *  record after a wait goes through here, and the push ends there (`SyncTargetChangedError`)
   *  rather than decide from one folder's listing and another folder's record, or write to Drive
   *  for a device that has left. The same goes for the KEY on record: once another tab has reset
   *  the folder's password, this push's key is no longer the folder's, and nothing more is
   *  sealed with it. */
  private async storedRecord(on: PushTarget): Promise<Awaited<ReturnType<PortfolioStore["persistedSyncState"]>>> {
    const stored = await this.store.persistedSyncState();
    const moved = !sameStay(stored.stay, on.stay) || stored.accountId !== on.accountId || stored.dekId !== on.dekId;
    if (on.stay !== undefined && moved) throw new SyncTargetChangedError();
    return stored;
  }

  /** Tabs share the settings row but not memory. When another tab has pointed this device at a
   *  different folder, this tab's engine still talks to the old one, while the shared sync record
   *  is now about the new one: read together, the old folder's listing and the new folder's
   *  watermark would decide a push. The same goes for the account: this tab would go on deciding
   *  which Google account may sync here, and whose token to use, from one the device has left. So
   *  before any look at the folder, and before any decision about an account, this tab catches
   *  up and works against what the device syncs with as STORED.
   *
   *  The same goes for the KEY. This tab's key opened the folder the device was on. A tab that
   *  moves the device to a folder under another password changes the password file on record (it
   *  drops it, or unlocks for the new folder), and this tab would go on sealing with the old key:
   *  its next sync would put a snapshot into the new folder that nobody there can open. So a key
   *  the record no longer names is let go of, and the one the browser keeps for the record (the
   *  other tab's unlock put it there) is taken up instead. Without one, this tab is locked and
   *  asks for the password, like the tab that made the move.
   *
   *  And for the PASSWORD FILE, which another tab replaces when it sets or changes the password. From an
   *  older one this tab would refuse the new password, take the old one and put that back on record (BUG-203).
   *  A tab that showed no password takes up the key the browser keeps, as it would when loaded again (it may
   *  have the file in memory: its own saves copy the stored settings). A locked one stays locked.
   *
   *  Always through `caughtUp`, inside `serialize`: a push or a pull that is waiting on the
   *  network must finish against the folder it started on, not have its engine changed
   *  underneath it. */
  private async catchUp(): Promise<void> {
    const stored = await this.store.persistedSyncState();
    // A tab that was built for no folder is up to date only while the device has none: once
    // another tab has connected one, this tab's "no folder" is as out of date as an old folder.
    const engineCurrent =
      this.engineFolderId === stored.folderId && (stored.folderId === null || this.engineJoinedAt === stored.joinedAtVersion);
    const keyCurrent = this.dek === null || this.dekId === stored.dekId;
    const fileCurrent = sameFile(this.store.getState().settings.vaultKeyring, stored.passwordFile);
    const firstPassword = this.showsNoPassword() && stored.passwordFile !== undefined;
    if (engineCurrent && keyCurrent && fileCurrent && !firstPassword && (this.syncAccount()?.id ?? null) === stored.accountId) return;
    await this.store.adoptStored();
    if (!keyCurrent || firstPassword) {
      this.hold(null);
      await this.takeKeyFromBrowser().catch(() => {}); // not there, or unreadable: locked
    }
    this.refreshPhase();
  }

  /** Does this tab show that the device has no password? It has made none itself then, and if there is one on
   *  record, another tab set it. */
  private showsNoPassword(): boolean {
    return this.dek === null && this.status.phase === "no-vault";
  }

  /** Catch up (see `catchUp`), once whatever sync operation is running has finished. */
  private caughtUp(): Promise<void> {
    return this.serialize(() => this.catchUp());
  }

  private inFlightSync: Promise<void> | null = null;
  /** Serializes sync OPERATIONS (a push and a pull-apply) so they never run
   *  interleaved — a pull's applyDocument must not land mid-push, and vice
   *  versa. (syncNow additionally coalesces concurrent push requests.) */
  private opChain: Promise<void> = Promise.resolve();
  private defaultUndoKeeper: MergeUndoKeeper | undefined;
  private undoKeeper(): MergeUndoKeeper | null {
    if (this.deps.mergeUndo !== undefined) return this.deps.mergeUndo && timedUndoKeeper(this.deps.mergeUndo, UNDO_TIMEOUT_MS);
    if (typeof indexedDB === "undefined") return null;
    return (this.defaultUndoKeeper ??= timedUndoKeeper(indexedDbUndoKeeper(), UNDO_TIMEOUT_MS));
  }

  /** End the offer to undo this device's last merge, removing its copy. Best effort. */
  private async endUndo(): Promise<void> {
    this.set({ undo: undefined });
    const keeper = this.undoKeeper();
    if (!keeper) return;
    try {
      await keeper.forget((await this.store.persistedSyncState()).deviceId);
    } catch {
      // A copy that can't be removed is still never offered: the merge it belongs to is over.
    }
  }

  /** Read whether this device's last merge can still be undone, for the status (on start). A
   *  mark that can't be used any more is removed with its copy, which can be large. */
  async loadUndo(): Promise<void> {
    const keeper = this.undoKeeper();
    if (!keeper) return;
    try {
      const sync = await this.store.persistedSyncState();
      const mark = await keeper.readMark(sync.deviceId);
      if (!mark) return;
      const fingerprint = await this.store.versionFingerprint();
      const usable =
        fingerprint.dataSeq === mark.dataSeqAfter && sameStay(sync.stay, { folderId: mark.folderId, joinedAt: mark.joinedAt });
      if (usable) this.set({ undo: mark });
      else await keeper.forget(sync.deviceId);
    } catch {
      // Not knowing about an undo only means it isn't offered.
    }
  }

  /** Undo this device's last merge (item B): its data and sync record go back to what they were
   *  just before it (`PortfolioStore.undoMerge`), so nothing is recorded as deleted and the
   *  snapshot the merge took in is unread again. Refused (`isUndoGone`) once anything was written
   *  after the merge or the device moved to another folder. */
  undoMerge(): Promise<void> {
    return this.serialize(async () => {
      const keeper = this.undoKeeper();
      const sync = await this.store.persistedSyncState();
      const mark = keeper ? await keeper.readMark(sync.deviceId) : null;
      const point = keeper && mark ? await keeper.readPoint(sync.deviceId, mark.token) : null;
      if (!keeper || !mark || !point) {
        this.set({ undo: undefined });
        // A mark without its copy can never be undone, so it must not be offered at the next start.
        if (keeper && mark) await keeper.forget(sync.deviceId).catch(() => undefined);
        throw Object.assign(new Error("There's no merge to undo on this device."), { undoGone: true });
      }
      // A file with this device's id above its version, saved since the merge by another copy of
      // this device (see `twinAbove`): the undo would raise the version over it and excuse it as
      // this device's own. Looked for only when the folder can be listed.
      if (this.engine) {
        let files: SnapshotMeta[] | null = null;
        try {
          files = await this.engine.list();
        } catch {
          files = null;
        }
        if (files && twinAbove(files, sync.deviceId, Math.max(sync.localVersion, sync.lastSyncedVersion))) {
          this.set({ undo: undefined });
          await keeper.forget(sync.deviceId).catch(() => undefined);
          throw Object.assign(
            new Error(
              "The shared folder holds changes saved under this device's name by another copy of the app (a copied browser profile, say). Undoing the merge here could hide them, so nothing was changed. Use Pull latest to merge them instead.",
            ),
            { undoGone: true },
          );
        }
      }
      try {
        await this.store.undoMerge(point, mark.dataSeqAfter);
      } catch (e) {
        // Gone for good, or done (written, then the reload failed): either way it can't be offered
        // again.
        if (isUndoGone(e) || isWrittenButNotReloaded(e)) {
          this.set({ undo: undefined });
          await keeper.forget(sync.deviceId).catch(() => undefined);
        }
        throw e;
      }
      this.set({ undo: undefined, message: "merge undone" });
      // The other device's changes are waiting again, and the person is sent to Pull latest for
      // them: card auto-pay waits for that review as it does after a look that asks for one
      // (BUG-81), rather than record a due payment straight away from the card settings the undo
      // put back. If no review opens within the minute, it records as before.
      this.holdForReview();
      await keeper.forget(sync.deviceId).catch(() => undefined);
      this.refreshPhase();
      // What the folder now holds for this device to load: the snapshot the merge took in is
      // counted again. Best effort: the next look counts it anyway.
      if (this.engine) {
        try {
          const metas = await this.engine.list();
          this.observed(this.newListing(metas), await this.store.persistedSyncState(), [this.engine.getSessionFileId()]);
        } catch {
          // As above.
        }
      }
    });
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(fn, fn);
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** The last run of `runSyncAlone` found another tab of this app syncing, and sent nothing and
   *  looked at nothing: a caller that needs to know the folder was looked at reads it. */
  private lastRunSkipped = false;

  /** Coalesce overlapping syncs (autosave + manual button + retry) into one
   *  in-flight push, so they can't race to engine.push. Any edit that lands
   *  during the push is picked up by the post-sync scheduleAutosave. */
  syncNow(): Promise<void> {
    if (this.inFlightSync) return this.inFlightSync;
    this.inFlightSync = this.serialize(() => this.runSyncAlone()).finally(() => {
      this.inFlightSync = null;
    });
    return this.inFlightSync;
  }

  /** `runSync`, while no other tab of this app is in its own (BUG-83). Two tabs of one device
   *  that both hold the same unsent change (one reloaded the other's edit) would otherwise both
   *  upload it at the same version, and the second to finish reads the first's file as another
   *  device's: a false "Sync conflict", and that tab stops sending until the person acts. With
   *  one at a time, the second finds the first's upload recorded and sends nothing. A tab that
   *  finds another sending doesn't wait in line for it: it tries again after the autosave delay.
   *  So none of them syncs until the one sending lets go, which the time limit on each request to
   *  Google bounds. Where the browser has no Web Locks (and in Node), runs as before. */
  private async runSyncAlone(): Promise<void> {
    this.lastRunSkipped = false;
    const locks = (globalThis as { navigator?: { locks?: WebLocks } }).navigator?.locks;
    if (!locks?.request) return this.runSync();
    let ran = false;
    await locks.request(SYNC_RUN_LOCK, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      ran = true;
      await this.runSync();
    });
    if (ran) return;
    this.lastRunSkipped = true;
    // The phase is left as it is: an error or a needed sign-in stays on show until a run of this
    // tab's own settles it.
    if (this.status.phase === "ready") this.set({ message: "Another tab of this app is syncing. This one tries again in a moment." });
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      void this.syncNow().catch(() => {
        /* surfaced via status */
      });
    }, this.autosaveDebounceMs);
  }

  private async runSync(): Promise<void> {
    await this.catchUp();
    // ONE folder, one stay in it and one account for the whole push. The engine and what it was
    // built for are taken together, here, and the engine is not asked for again below: this tab
    // can be pointed at another folder while the push waits (a settings write brings another
    // tab's pick in, and the next phase refresh rebuilds the engine), and the upload must still
    // go to the folder whose listing it was checked against.
    //
    // The DEVICE can be pointed elsewhere while the push waits, too, by a tab this one hears
    // nothing from, and that tab can load the other folder's data. So after every wait on Google
    // the stored record is read again and must still say `on` (see `storedRecord`), and the
    // document is exported under the same condition, in the lock that reads it. What is left is
    // a change that lands while the upload itself is at Google: that upload is the data the
    // device held while it was on this folder, which is what belongs there, and the record of it
    // is refused.
    const engine = this.engine;
    if (!engine) throw new Error("sync not ready");
    const provider = this.provider;
    const built = this.builtFor;
    const on: PushTarget = { stay: this.recordsFor(), accountId: this.syncAccount()?.id ?? null, dekId: this.dekId };
    this.set({ phase: "syncing" });
    try {
      const deviceId = this.store.getState().settings.deviceId;
      const metas = await engine.list();
      const listed = await this.storedRecord(on);
      // Validate a resumed session file (from sessionStorage across a refresh, or
      // a prior session): drop it unless it still exists AND belongs to THIS
      // device AND was written on this stay in the folder (a second net under the
      // one in `rebuildEngine`). This stops us updating a file that was pruned/deleted
      // (404) OR, if sessionStorage was tampered/stale, overwriting another device's
      // file under our key, or a file of ours that may be the only copy of what the
      // folder held before we left it. Dropping it makes the next push CREATE a fresh file.
      let sessionFileId = engine.getSessionFileId();
      if (sessionFileId) {
        const own = metas.find((m) => m.id === sessionFileId);
        if (!own || own.deviceId !== deviceId || own.version < listed.joinedAtVersion) {
          engine.setSessionFileId(null);
          sessionFileId = null;
        }
      }
      // Everything EXCEPT this session's own file. Which of those count as HAZARDS is decided by
      // `unincorporatedFiles`, which also excuses files bearing THIS deviceId — so this comment
      // no longer says what it used to ("we deliberately do NOT narrow this to other-device
      // files"); that rule is gone and the reasoning has changed:
      //
      //  - For real tabs the exemption is sound: tabs share one IndexedDB and `exportDocument`
      //    reads the DATABASE, so any tab's push already carries every tab's rows — and the
      //    cross-tab write lock closes the interleaving window that once let two tabs clobber
      //    each other. It also drops a false alarm: a crash between a successful push and
      //    `markSynced` leaves our own file above the watermark, which used to demand a
      //    pointless "review" of our own data and now simply re-publishes.
      //  - It is NOT sound for a CLONED profile (a copied IndexedDB keeps the deviceId while the
      //    data diverges), so the exemption is BOUNDED BY VERSION: a file carrying our deviceId is
      //    excused only up to the version this database has actually reached. A twin that edited
      //    and pushed past us sits above that, so the guard still fires and its rows get reviewed.
      const others = metas.filter((m) => m.id !== sessionFileId);
      // Record the listing HERE, immediately: it is the observation, and the checks below (vault
      // verification, keyring repair) can throw without making it any less true.
      this.observed(this.newListing(metas), listed, [sessionFileId]);

      // Was the vault ROTATED under us by another tab? Tabs share the settings row, and a
      // settings write now (correctly) reads that row — so this tab's `state.settings` can hold
      // ANOTHER tab's freshly rotated keyring while `this.codec` still seals with our OLD DEK.
      // Both keyring checks compare against those same settings, so neither can notice, and
      // `sessionVerified`/`keyringEnsured` were latched true earlier in the session. Left alone,
      // this tab publishes a snapshot nobody — including itself after a reload — can decode,
      // taking the whole shared folder down with no in-app recovery.
      //
      // `engineDekId` is the DEK id our codec was actually built for, so a mismatch means the
      // row moved on without us: force the verification below to run, which fails against the
      // folder's new baseline and asks for the passphrase instead of publishing.
      const storedDekId = this.store.getState().settings.vaultKeyring?.dekId ?? null;
      if (this.codec && storedDekId !== null && storedDekId !== this.engineDekId) this.unverified();
      // Or by another DEVICE, while this tab stays open: a reset puts its password file here first,
      // and nothing this tab saves after that can be opened with the folder's password. An older
      // one is what the list still shows for a while after a reset on this device.
      if (this.keyringEnsured && provider) {
        const newest = newestKeyring(await provider.listKeyrings());
        const { version = 0 } = this.store.getState().settings.vaultKeyring ?? {};
        if (newest?.dekId && newest.dekId !== on.dekId && newest.version >= version) this.unverified();
      }

      // Backstop: never push under a key that can't decrypt the folder's
      // existing data (guards against any stale/mismatched codec slipping
      // through). Verify once per session against the latest other snapshot.
      // ONLY a pfdb-v2 file that fails to decode means a WRONG DEK — a v1 (legacy /
      // not-yet-fully-migrated) latest is NOT a mismatch; treating it as one would
      // wedge a folder whose migration was interrupted (keyring written, v2 baseline
      // not). Skipping it here lets this session PUBLISH the v2 baseline (completing
      // the migration), still protected by the data-loss version guard below.
      let proven = this.keyProven;
      let resend = false;
      let opensOthers = false; // whether the newest snapshot is another device's, and this key opens it
      const { codec, dek } = this;
      /** This tab's key, tried on the newest of `files` (from anyone but this session). "unknown":
       *  there is none it can be tried on (none at all, or one from before password files). */
      const tryKey = async (files = others): Promise<"opens" | "fails" | "unknown"> => {
        const latest = latestSnapshot(files);
        if (!latest || !provider || !codec) return "unknown";
        const bytes = await provider.download(latest.id);
        if (encryptedFormat(bytes) !== "pfdb-v2") return "unknown";
        return codec.decode(bytes).then(
          () => "opens" as const,
          () => "fails" as const,
        );
      };
      if (!this.sessionVerified) {
        const own = metas.filter((m) => m.id === sessionFileId);
        const tried = await tryKey();
        if (tried === "fails") {
          // Whose key is the odd one out? The folder's password file says. If it is for another
          // key, this device's key is not this folder's (it was pointed here and the comparison
          // made then got no answer, or the password was reset on another device): the device
          // lets go of its key and is asked for the folder's password, exactly as that comparison
          // would have done. Left in "error" instead, there is no password field to type it into.
          // If Google doesn't answer, nothing is decided: the sync fails as any other request
          // does, the key is kept, and the question is asked again when the sync is tried again.
          const remote = provider ? await this.remoteKeyring(provider) : null;
          const stored = await this.storedRecord(on);
          if (remote && remote.dekId !== on.dekId) {
            await this.dropLocalVault(stored.stay);
            throw new KeyNotThisFoldersError(NOT_THIS_FOLDERS_PASSWORD);
          }
          // The folder's password file is for this device's key, or the folder has none: as far
          // as the folder says, the key is right, and this snapshot is one it doesn't open (a
          // damaged file, or one left under an older key). Nothing is published over it, unless
          // the password file is there and this device has read or superseded every file: that is
          // what a forgotten password that was reset leaves behind, and nothing in it is unknown.
          if (this.keyKnown && (!remote || this.hazards(others, stored).length > 0)) {
            this.set({ phase: "error", message: UNREADABLE_FOLDER });
            return;
          }
          // With no file of this tab's either, the folder may hold nothing its password opens:
          // this device's data goes there even if nothing changed here since.
          resend = !sessionFileId;
        }
        if (tried === "opens") {
          proven = true; // our key opens this folder's data
          opensOthers = latestSnapshot(others)?.deviceId !== this.store.getState().settings.deviceId;
        }
        // All of that takes the key for the one on record. When nothing says it is, and it opens
        // nothing in here either, nothing is sealed with it. The key stays: it may be the right one.
        else if (!this.keyKnown && (tried === "fails" || (await tryKey(own)) !== "opens")) {
          this.set({ phase: "error", message: KEY_UNSURE });
          return;
        }
        // The newest file is cut off, or from before password files (an upgrade that stopped half
        // way). When this device has read or superseded every file, nobody else can put that right.
        else if (tried === "unknown") resend = others.length > 0 && !sessionFileId && this.hazards(others, listed).length === 0;
        // This session's own last file may be sealed with another key than the one now held (the
        // password was asked for again since): then what it holds goes up again.
        if (!this.store.getState().dirty && (await tryKey(own)) === "fails") resend = true;
      }
      this.learned(built, () => {
        // Something to send again counts as unchecked until it has gone up.
        this.sessionVerified = !resend;
        this.keyProven = proven;
      });

      // Self-heal: guarantee the folder holds a keyring for our DEK BEFORE we write
      // a snapshot under it — otherwise a device that joins couldn't recover the DEK
      // to read what we push (and might fork a second one). Also run this before the
      // clean no-op return so Sync now can repair a missing/deleted keyring even when
      // there are no local edits. Safe here: we only reach this point after the
      // sessionVerified backstop confirmed our DEK decodes the folder's latest data.
      // A network failure throws → caught below → retried.
      await this.ensureRemoteKeyring(on, {
        provider,
        built,
        proven,
        opensOthers: opensOthers ? dek : null,
        hasSnapshots: others.length > 0,
        prove: async () => (await tryKey()) === "opens",
      });

      // Nothing local to contribute AND the folder already has data → no-op.
      // (This stops a fresh device from publishing its empty/old state over
      // populated shared data. But we DO seed a brand-new EMPTY folder even from
      // a clean local doc — e.g. right after restoring a backup.)
      if (!this.store.getState().dirty && others.length > 0 && !resend) {
        this.set({ phase: "ready", message: "nothing to sync" });
        return;
      }

      // Max version across ALL other files (this device's prior files, another TAB
      // on this device, or another device). Used both to keep our next version
      // unique AND as the data-loss guard below — any file not written by THIS
      // session is a potential concurrent edit.
      const remoteMax = others.reduce((max, m) => Math.max(max, m.version), 0);

      // DATA-LOSS GUARD: if ANY other session advanced beyond what THIS session has
      // synced, it pushed changes we haven't seen. Pushing now would silently
      // overwrite them (we have no auto-merge). Refuse and send the user to "Pull
      // latest" to review the diff. Compared against `others` (every file except
      // this session's own), NOT just other-device files — a second tab on the same
      // profile is an independent writer and must trip this too. Normally our own
      // prior files are <= lastSynced so only a genuinely-unseen newer file exceeds
      // it; the lone exception is a post-push/pre-markSynced crash leaving an own
      // file above lastSynced, which here fires a benign reviewed Pull of our own
      // data (no silent overwrite either way).
      // Not `remoteMax > lastSynced`: a scalar watermark can't express "I merged that file",
      // so a device holding two files above our mark could never be cleared and the merge was
      // unpublishable forever, with the destructive replace as the only exit. A file is a
      // hazard only if it is unincorporated — see unincorporatedFiles for the three
      // subsumption rules.
      // EVERY input from the PERSISTED row, not this tab's memory. A sibling tab's merge or pull
      // updates the shared database and the stored log; judging from stale memory re-flags a file
      // that tab already incorporated, the guard refuses, and since that path returns without
      // scheduling a retry (autosave is gated on `phase === "ready"`) this tab silently stops
      // syncing until a reload. The same staleness once made our OWN file look like a clone.
      const sync = await this.storedRecord(on);
      // Another tab of this device may have sent the same data already: this tab's memory still
      // says "unsent" (it reloaded that tab's write before the upload), while the stored marks say
      // every stored version has gone. Sending again would upload the same data a second time, so
      // this tab catches up instead. Only with data in the folder, as above.
      if (others.length > 0 && sync.localVersion <= sync.lastSyncedVersion && !resend) {
        await this.store.reloadIfChangedElsewhere();
        this.set({ phase: "ready", message: "nothing to sync" });
        return;
      }
      const unmerged = this.hazards(others, sync);
      if (unmerged.length > 0) {
        this.set({
          phase: "error",
          message: "Your other devices have newer changes. Tap Pull latest to review them before this device sends its own.",
        });
        return;
      }

      // Lift our version above everything already in the folder so we don't mint
      // a colliding version number (ours included, to stay unambiguous).
      await this.store.reconcileVersion(remoteMax, on.stay);

      // With provenance, so a device loading this file knows which older files it already holds.
      // Only while the device is still on this stay: see the top of this method.
      const doc = await this.store.exportForPublish(on.stay);
      const meta = await engine.push(doc, this.sessionStartIso, new Date().toISOString());
      this.foundFull = 0;

      // TOCTOU guard: the pre-push list() and the push() aren't atomic on Drive, so ANOTHER
      // WRITER (another device, or another tab on this profile) could have written within that
      // window. Re-list, and on a conflict DON'T mark synced (stay dirty so the user reconciles via
      // Pull latest). Neither side's snapshot is lost (files are immutable); this just stops us from
      // believing we won. Exclude THIS session's prior file AND the file we just wrote
      // (persistSession hasn't recorded meta.id as our session yet) so they never self-trigger.
      // Nor is a second copy of that file another writer's: when a connection breaks, the browser may
      // send a new file again by itself, and the app hears of one of the two (BUG-152). The time of
      // saving and the name are this session's own. A copy that can't be deleted stays, as one of this
      // device's files: another device asks about it until this one sends again.
      const all = await engine.list();
      const copies = all.filter(
        (m) => m.id !== meta.id && m.deviceId === meta.deviceId && m.version === meta.version && m.savedAt === meta.savedAt && m.name === meta.name,
      );
      if (all.some((m) => m.id === meta.id)) for (const m of copies) void provider?.remove(m.id).catch(() => {});
      const after = all.filter((m) => m.id !== sessionFileId && m.id !== meta.id && !copies.includes(m));
      // A conflict is any file at or above our version (it also catches a second tab on this
      // profile, whose files count as our own below), AND any file of another device this one
      // hasn't read, whatever its number. Another device that listed before our upload numbers its
      // file from what it saw, so it can land BELOW ours: the `markSynced` below raised the
      // watermark over it, and a file under the watermark counts as read, so its rows were never
      // merged here and no device was told (the sync review of 2026-12-18). The same rule as the
      // guard before the upload, which saw no such file, so this finds only files written since.
      // A file the re-list doesn't show yet (Drive's listing can lag) is still missed here; the
      // device that wrote it then finds ours unread at its own check.
      // The data counter this check is made against: `markSynced` below records the upload only if
      // it is still the stored one. A write landing in between (an Undo merge in another tab, which
      // puts the watermark back so a snapshot is unread again) would otherwise have the watermark
      // raised over that snapshot.
      const seqAtCheck = (await this.store.versionFingerprint()).dataSeq;
      const record = await this.storedRecord(on);
      const unread = this.hazards(after, record);
      if (after.some((m) => m.version >= meta.version) || unread.length > 0) {
        // `after` proves another device just published — record it, or the notice stays silent
        // about a file we now know is unread.
        this.observed(this.newListing(after), record, [sessionFileId, meta.id]);
        this.set({
          phase: "error",
          message: "Sync conflict: another device synced at the same time. Tap Pull latest to combine the two.",
        });
        return;
      }

      // Prune the acknowledgement log to files the folder still holds — otherwise it is bounded
      // only by a cap, and past the cap the oldest acknowledgement is dropped and the guard can
      // never clear. `after` is the post-push listing (our own files are exempt by deviceId).
      if (!(await this.store.markSynced(meta.version, after.map(snapshotKey), on.stay, seqAtCheck))) {
        // Not recorded: the next sync checks the folder again, against what is stored now.
        this.set({ phase: "ready" });
        this.scheduleAutosave();
        return;
      }
      // Measure the post-push listing rather than asserting "we are level" — same rule, one place.
      this.observed(this.newListing(after), await this.storedRecord(on), [sessionFileId, meta.id]);
      // Record this session's file id (only now, on confirmed success) so a
      // refresh resumes it rather than minting a new file.
      this.persistSession();
      this.set({ phase: "ready", message: `synced v${meta.version}` });
      // Housekeeping: cap the folder at SNAPSHOT_KEEP files — but ONLY delete
      // THIS device's own superseded files (never a foreign device's, which may
      // hold unmerged edits), and never the file we just wrote (meta.id).
      // Fire-and-forget — a pruning failure must not affect the successful sync.
      void engine.prune(SYNC.SNAPSHOT_KEEP, meta.id, deviceId).catch(() => {});
      // An edit that landed during the push leaves the store dirty — pick it up.
      this.scheduleAutosave();
    } catch (e) {
      // The device has let go of its key (`dropLocalVault`), which already put the phase where
      // the password is asked for. Marked "error" over that, the form it is typed into would stay
      // hidden until a reload, and trying again would change nothing. The reason is shown as it is.
      if (e instanceof KeyNotThisFoldersError) {
        this.set({ problem: { text: e.message } });
        throw e;
      }
      // Any other THROWN error here is a transport/unexpected failure (the intentional
      // data-loss guard and conflict path use `return`, not throw).
      const authNeeded = e instanceof SignInRequiredError;
      const full = e instanceof DriveFullError;
      this.foundFull = full ? this.foundFull + 1 : 0;
      this.set({
        phase: "error",
        message: authNeeded
          ? `${SYNC_TEXT.authExpired}. Tap Reconnect to resume syncing.`
          : isDiskFull(e)
            ? "Your browser has no room left on this device, so this sync didn't finish. Your changes are saved on this device. Free some space, then tap Sync now in Settings. “Download backup” there still works."
            : full || e instanceof FolderInBinError
              ? e.message
              : "Couldn't sync just now. Your changes are saved on this device, and syncing will try again.",
        detail: String(e),
        needsAuth: authNeeded,
      });
      // Retry a TRANSIENT Drive blip so autosave isn't wedged forever (local data
      // stays durable meanwhile) — but do NOT auto-retry a sign-in failure: it
      // can't succeed without the user, and looping would churn + flicker the
      // Reconnect button. The user's Reconnect click resumes sync.
      if (!authNeeded) this.scheduleRetry(full ? Math.min(SYNC.AUTOSAVE_RETRY_MS * 2 ** (this.foundFull - 1), SYNC.FULL_RETRY_MAX_MS) : undefined);
      throw e;
    }
  }

  /** Retry a transient sync failure later (local data is safe regardless). */
  private scheduleRetry(afterMs: number = SYNC.AUTOSAVE_RETRY_MS): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.engine && this.store.getState().dirty) {
        void this.syncNow().catch(() => {
          /* surfaced via status; a further failure reschedules another retry */
        });
      }
    }, afterMs);
  }

  /** Look at the shared folder ONCE, on app start, before the user can touch anything.
   *
   *  A just-opened device is the most likely to be stale, and finding that out only after an edit
   *  turns a free fast-forward into a merge the user has to reason about. So this runs first and
   *  the shell blocks on it.
   *
   *  Read-only apart from ONE write, and that write is deliberately hard to reach: local must be
   *  clean AND the incoming snapshot must be a pure addition. Anything removed or modified goes to
   *  the user, because another device restoring an old backup and publishing it looks exactly like
   *  "just catch up" — and adopting it silently would drop rows. Composed entirely from the
   *  existing, reviewed pieces (`hazards`, `checkRemote`, `applyRemote`); it adds no sync rules.
   *
   *  Never pushes: publishing local work stays with the guarded autosave path. */
  startupCheck(timeoutMs = STARTUP_LOOK_MS, returning?: ReturnLookRun): Promise<StartupCheck> {
    // One at a time. The shell already chains its own runs (start, then unlock); a reconnect or a
    // change of account asks for another look from here, and two looks that interleave publish
    // late writes that contradict each other.
    const run = this.checks.then(() => this.lookOnStart(timeoutMs, returning));
    this.checks = run.catch(() => undefined);
    const settled = (): void => {
      this.firstLookSettled = true;
      for (const done of this.firstLookWaiters.splice(0)) done();
    };
    // A look that could load nothing although the folder may hold something new doesn't count:
    // locked with files waiting (the look after the password is typed loads them), or stopped
    // because Google signed the app out (the look after Reconnect does). Wait for that one, or
    // the cap.
    void run.then((check) => {
      // Before the wait for the look ends: auto-pay, released by it, must find the hold in place.
      if (check.kind === "review" && !returning?.leftToReview) this.holdForReview();
      const signedOut = check.kind === "unavailable" && this.status.needsAuth === true;
      if (check.kind !== "locked-behind" && !signedOut) settled();
    }, settled);
    return run;
  }

  /** Look at the shared folder again when the app comes back after a while out of sight (item I-2):
   *  the same look as on start (`startupCheck`), so it loads by itself only what that would (a pure
   *  addition onto a device with nothing unsent), and otherwise reports a review and holds card
   *  auto-pay as that does. When nothing is new: two small listings of the folder (its snapshots,
   *  and any note that a device moved to another folder), as on start. A snapshot is downloaded
   *  only when something new hasn't been looked at yet: not when this device has unsent changes
   *  (a review is certain), nor when the look before already found that the same snapshot needs
   *  one and nothing here has changed since.
   *
   *  Card auto-pay waits while it looks: a payment recorded meanwhile would make this device
   *  changed, and turn a load into a merge.
   *
   *  It doesn't look when it can't help or could get in the way: see `ReturnLookSkipped`. Nothing
   *  is written when it doesn't. */
  async lookOnReturn(returning: ReturnLook = {}): Promise<StartupCheck | { kind: "skipped"; why: ReturnLookSkipped }> {
    const skipped = (why: ReturnLookSkipped) => ({ kind: "skipped" as const, why });
    if (!this.engine || this.status.phase !== "ready" || this.inFlightSync) return skipped("not-ready");
    if (this.status.needsAuth) return skipped("signed-out");
    if (this.autopayHolds.size > 0) return skipped("review-open");
    const nav = (globalThis as { navigator?: { onLine?: boolean; locks?: WebLocks } }).navigator;
    if (nav?.onLine === false) return skipped("offline");
    try {
      const held = (await nav?.locks?.query?.())?.held ?? [];
      if (held.some((l) => l.name === SYNC_RUN_LOCK)) return skipped("other-tab");
    } catch {
      // Can't tell: look anyway, as the look on start does.
    }
    const release = this.addAutopayHold();
    try {
      // Any hold besides this look's own is a review that opened meanwhile (a review takes one).
      const run: ReturnLookRun = { ...returning, reviewOpened: () => this.autopayHolds.size > 1 };
      return await this.startupCheck(this.deps.returnLookMs ?? STARTUP_LOOK_MS, run);
    } finally {
      // After the look's own hold for a review, if it asked for one (taken as it ends): auto-pay
      // never goes free in between.
      release();
    }
  }

  /** Hold card auto-pay until the returned function is called (BUG-81). The review of another
   *  device's data takes this before it reads its starting point and lets go when its dialogs
   *  close: a due payment is then recorded from the card settings the device holds after the Load
   *  or the Merge (a Merge records it itself, in its own write), not from the ones it had before.
   *  The first call after a look that asked for a review takes over the hold that look took, so
   *  there is no moment between the two without one. Holds add up: auto-pay waits until every one
   *  is let go. Letting go twice is harmless.
   *
   *  A review attempt that opens nothing (no snapshot found, or the folder couldn't be read) calls
   *  `handBack` instead of letting go. When the attempt took over a look's hold, that gives it back
   *  as a look's hold again, with a fresh minute, so the other device's changes still waiting keep
   *  auto-pay held for the next try; otherwise it just lets go. */
  holdAutopay(): AutopayHold {
    const pending = this.lookHold;
    if (pending) {
      this.lookHold = null;
      clearTimeout(pending.timer);
      const release = pending.release;
      // One or the other, once: after handing back, the hold is the look's again, not this one's.
      let done = false;
      const hold: AutopayHold = () => {
        if (done) return;
        done = true;
        release();
      };
      hold.handBack = () => {
        if (done) return;
        done = true;
        // A newer look already holds auto-pay: that hold covers the waiting changes.
        if (this.lookHold) release();
        else this.armLookHold(release);
      };
      return hold;
    }
    return this.addAutopayHold();
  }
  private autopayHolds = new Set<symbol>();
  /** The hold a look that asked for a review took, until a review takes it over or it runs out. */
  private lookHold: { release: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  private addAutopayHold(): () => void {
    const key = Symbol("autopay-hold");
    this.autopayHolds.add(key);
    if (this.autopayHolds.size === 1) this.set({ autopayHeld: true });
    return () => {
      if (!this.autopayHolds.delete(key)) return;
      if (this.autopayHolds.size === 0) this.set({ autopayHeld: undefined });
    };
  }

  /** The look asked for a review (or an Undo merge left one waiting): hold auto-pay until the
   *  review opens and takes the hold over. It runs out after `reviewHoldMs` if no review does (the
   *  person was sent elsewhere, or the screen that opens it never came up), so it can't hold
   *  auto-pay back for the whole session. */
  private holdForReview(): void {
    if (this.lookHold) clearTimeout(this.lookHold.timer);
    this.armLookHold(this.lookHold?.release ?? this.addAutopayHold());
  }

  /** Keep `release`'s hold as the look's hold until a review takes it over or the time runs out. */
  private armLookHold(release: () => void): void {
    const timer = setTimeout(() => {
      if (this.lookHold?.timer !== timer) return;
      this.lookHold = null;
      release();
    }, this.deps.reviewHoldMs ?? REVIEW_HOLD_MS);
    this.lookHold = { release, timer };
  }
  private checks: Promise<unknown> = Promise.resolve();
  /** See `ReviewVerdict`. */
  private reviewVerdict: ReviewVerdict | null = null;
  private firstLookSettled = false;
  private firstLookWaiters: Array<() => void> = [];

  /** Settles once the first look at the folder since the app started has finished, however it
   *  ended (except a locked look that found files waiting, or one Google's sign-out stopped: then
   *  the look after unlocking or reconnecting), or after `capMs` if no such look has finished by
   *  then. Work that marks this device as
   *  changed waits for it: card auto-pay catching up used to run first, and a device that only
   *  had its other devices' new records to load was then asked to merge instead (the look loads
   *  by itself only onto a device with nothing unsent). The cap is so that a look that never
   *  finishes can't hold that work back for the whole session. */
  afterFirstLook(capMs: number): Promise<void> {
    if (this.firstLookSettled) return Promise.resolve();
    return new Promise<void>((done) => {
      const timer = setTimeout(done, capMs);
      this.firstLookWaiters.push(() => {
        clearTimeout(timer);
        done();
      });
    });
  }

  private async lookOnStart(timeoutMs: number, returning?: ReturnLookRun): Promise<StartupCheck> {
    const settings = this.store.getState().settings;
    if (!settings.drive?.folderId || !this.provider) return { kind: "no-folder" }; // local-only
    /** Record a listing and report what it showed.
     *
     *  Two jobs, both load-bearing. It refuses to publish once the run is abandoned — a run we
     *  stopped waiting for must never write over newer facts. And it sets `listed`, which is what
     *  makes "we couldn't see the folder" a statement about THIS run rather than a default: a
     *  listing that succeeded is not retracted just because a later step timed out or the token
     *  expired mid-download. `behind` is still returned when abandoned so the run can finish its
     *  own reasoning without publishing. */
    const note = (
      listing: Listing,
      sync: SyncFacts,
      ignore: readonly (string | null | undefined)[] = [],
    ): number => {
      listed = true;
      return abandoned
        ? this.hazards(listing.files, sync, ignore).length
        : this.observed(listing, sync, ignore);
    };
    // `Promise.race` cannot cancel work. Without this flag the losing run kept going and applied a
    // snapshot AFTER we had already reported "unavailable" and dropped the overlay — the user
    // could be typing into data that was about to be replaced.
    let abandoned = false;
    /** Did this run ever get a listing? A failed READ is not an unreachable folder. */
    let listed = false;
    /** Did it ever ASK for one? An IndexedDB failure on the first line of the run is not the
     *  folder's fault, and reporting it as "couldn't reach the shared folder" sends the user to
     *  check their connection over a problem that has nothing to do with it. With nothing to say,
     *  we say nothing. */
    let looked = false;
    /** We couldn't see the folder. Coming back, a count of files waiting that an earlier look made
     *  stays: they are still waiting, and the warning that says so (and that editing now means a
     *  merge later) must not give way to "couldn't reach the folder". Google's sign-in lasts about
     *  an hour, so a look on coming back is often the one that finds it has run out: `needsAuth`
     *  then says so beside the count. */
    const unreachable = (): void => {
      const standing = this.status.lastCheck;
      if (returning && standing && "behind" in standing && standing.behind > 0) return;
      this.observedUnreachable();
    };

    const run = async (): Promise<StartupCheck> => {
      await this.caughtUp();
      if (!this.provider) return { kind: "no-folder" }; // caught up with a tab that has none
      const sync = await this.store.persistedSyncState();
      // A locked vault can still LIST — file metadata isn't encrypted — so we can tell the user
      // they're behind even though nothing can be decoded until they unlock.
      if (!this.codec || !this.engine) {
        looked = true;
        const metas = await this.provider!.list();
        void this.lookForMoveNotice();
        return note(this.newListing(metas), sync) > 0 ? { kind: "locked-behind" } : { kind: "up-to-date" };
      }
      looked = true;
      const metas = await this.engine.list();
      void this.lookForMoveNotice();
      if (note(this.newListing(metas), sync, [this.engine.getSessionFileId()]) === 0) {
        return { kind: "up-to-date" };
      }

      if (abandoned) return { kind: "review" }; // stop working; the caller has moved on
      if (returning) {
        // Coming back, a review that is certain is said without downloading the snapshot (about
        // 53 MB at 200,000 transactions) to work it out again. The sync record as it stands now,
        // after the listing: an edit made meanwhile counts.
        const now = await this.store.versionFingerprint();
        if (abandoned) return { kind: "review" };
        if (returning.reviewOpened()) {
          returning.leftToReview = true;
          return { kind: "review" };
        }
        // With changes of its own unsent, this device is only ever offered a review.
        if (now.localVersion > now.lastSyncedVersion) return { kind: "review" };
        const verdict = this.reviewVerdict;
        if (verdict && sameStay(verdict.stay, this.recordsFor())) {
          const target = latestSnapshot(this.hazards(metas, sync, [this.engine?.getSessionFileId()]));
          if (
            target?.id === verdict.fileId &&
            target.version === verdict.version &&
            now.localVersion === verdict.base.localVersion &&
            now.lastSyncedVersion === verdict.base.lastSyncedVersion &&
            now.dataSeq === verdict.base.dataSeq
          ) {
            if (verdict.problem) this.set({ problem: verdict.problem }); // the listing above cleared it
            return { kind: "review" };
          }
        }
        returning.beforeDownload?.();
      }
      let remote;
      try {
        // Guarded recorder: this download can outlive the deadline, and its listing must not be
        // republished over whatever the user has done since.
        remote = await this.checkRemote(note);
      } catch (e) {
        if (e instanceof SignInRequiredError) throw e; // genuinely transport → outer catch
        // The listing above succeeded, so the folder IS reachable: this is the snapshot's
        // problem, not the network's. Keep the real message (e.g. "another device is still
        // finishing the encryption upgrade") and send the user to review rather than claiming
        // we're offline.
        // A dropped connection mid-download and an unreadable snapshot are different problems
        // and deserve different sentences; only the second is the snapshot's fault.
        const dropped = isNetworkFailure(e);
        const problem = {
          text: dropped
            ? "Couldn't finish downloading your other device's latest changes: check your connection and try again."
            : e instanceof UnusableFileError
              ? e.message
              : "Couldn't read the newest snapshot from your other device. It may still be uploading, or was written by a different version of the app.",
          detail: String(e),
        };
        if (!abandoned) this.set({ problem });
        const refused = e instanceof UnusableFileError ? latestSnapshot(this.hazards(metas, sync, [this.engine?.getSessionFileId()])) : undefined;
        if (refused) {
          this.reviewVerdict = { fileId: refused.id, version: refused.version, base: await this.store.versionFingerprint(), stay: this.recordsFor(), problem };
        }
        return { kind: "review" };
      }
      if (!remote) return { kind: "up-to-date" };
      // Everything past here is a decision about OUR data, not transport — so a failure must fall
      // through to "a human should look at this", never to "the folder is unreachable".
      // An addition that is a record this device deleted is not news to catch up on: it is the
      // deletion being undone somewhere (BUG-03, BUG-04), and it goes to the user. Also when that was on
      // purpose, when it was edited or imported again since (BUG-108), or when it was deleted before a change of
      // folder (`rowsBack`). What the app made again by itself loads (`madeAgain`).
      // Nor is one that may be a deletion this device no longer lists (its list was cut at the cap).
      const pureAddition =
        remote.diff.summary.removed === 0 &&
        remote.diff.summary.modified === 0 &&
        !remote.deletions.some((d) => d.deletedOn === "here" && d.suggestion === "delete" && !madeAgain(d.collection, d.record, Date.parse(d.at))) &&
        remote.rowsBack.size === 0 &&
        (remote.forgotten?.added ?? 0) === 0;
      // Remember it for a look on coming back when what the snapshot holds decides that it needs a
      // review, or when it came too late to be loaded by itself (the screen had stopped waiting):
      // the same download would be just as slow next time, and hold the screen just as long. A
      // device with changes of its own needs no memory (it is always a review).
      // The look on start isn't told when the app goes out of sight meanwhile, so one given up on
      // there is remembered as too slow: later returns offer it through the notice, and the next
      // start of the app tries it again.
      const tooSlow = abandoned && !returning?.wentOutOfSight?.();
      if (!remote.hasLocalChanges && (!pureAddition || tooSlow)) {
        this.reviewVerdict = { fileId: remote.fileId, version: remote.version, base: remote.base, stay: this.readFrom.get(remote.doc) };
      }
      // A review opened while the look was downloading: the snapshot is the review's to load.
      if (returning?.reviewOpened()) {
        returning.leftToReview = true;
        return { kind: "review" };
      }
      if (!remote.hasLocalChanges && pureAddition && !abandoned) {
        try {
          await this.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, {
            listing: remote.listing,
            // The write can still land after the race timed out (nothing can cancel it), so the
            // acknowledgement has to come from live status — the shell's one-shot result is
            // already "unavailable" by then and would say nothing at all.
            announce: true,
          });
          // No note here: applyRemote records the observation AFTER its write.
          return { kind: "applied" };
        } catch {
          // A refused write (a sibling tab got there first) is a reconciliation matter.
          return { kind: "review" };
        }
      }
      return { kind: "review" };
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    try {
      const timeout = new Promise<StartupCheck>((resolve) => {
        timer = setTimeout(() => {
          if (settled) return; // a dead run must never speak again
          abandoned = true;
          // Only if we never saw the folder. A deadline reached while DOWNLOADING says nothing
          // about reachability — the listing already proved otherwise, and overwriting its count
          // with "unreachable" both states a falsehood and hides the "you're behind" warning this
          // whole check exists to give, right as the overlay drops and editing becomes possible.
          if (looked && !listed) unreachable();
          resolve({ kind: "unavailable" });
        }, timeoutMs);
      });
      return await Promise.race([run(), timeout]);
    } catch (e) {
      // Transport only. Deliberately does NOT set `phase`: autosave is gated on phase === "ready",
      // so failing a read here used to stop this tab syncing for the whole session — with no
      // retry scheduled — before the user had done anything at all.
      const needsAuth = e instanceof SignInRequiredError;
      this.set({ needsAuth });
      // Drive answered, and there is something for the person to do. A run nobody waits for any more
      // says nothing, as above.
      if (e instanceof FolderInBinError) {
        this.set({ problem: { text: e.message } });
        return { kind: "unavailable" };
      }
      // Same rule as the timeout: a token that expires mid-DOWNLOAD leaves the listing standing.
      // `needsAuth` still tells the user what to fix; the count tells them what is at stake.
      if (looked && !listed) unreachable();
      return { kind: "unavailable" };
    } finally {
      // MUST be finally: on the reject path the old placement left the timer armed.
      settled = true;
      if (timer) clearTimeout(timer);
    }
  }

  /** Record what a listing showed. The ONLY writer of `lastCheck`.
   *
   *  Takes the listing itself — never a pre-computed number — so a count can never be published
   *  without the observation behind it, and never survive a write that invalidates it (the caller
   *  passes post-write `sync` state where that matters). `null` means we tried and couldn't see
   *  the folder. `at` exists so an observation made earlier (a merge preview) keeps its own
   *  timestamp instead of borrowing the moment it happens to be published. */
  private observed(
    listing: Listing,
    sync: SyncFacts,
    ignoreIds: readonly (string | null | undefined)[] = [],
  ): number {
    // Adopt or forget FIRST: publishing an observation is also the moment we learn which folder
    // our observations are about, so a switch noticed here can't be missed by a phase refresh that
    // never happened.
    this.forgetOtherFolder();
    // NEWEST FILES × NEWEST STATE. Neither half is optional, and the two arrive separately:
    //
    //  - A caller can hold a listing for as long as a dialog stays open, then hand it over after a
    //    write. Its FILE SET has never heard of anything published since, so recounting it alone
    //    reported 0 and retired a "2 to load" warning while the file was genuinely unread.
    //  - But that caller has just CHANGED the state the count depends on (a merge acknowledges a
    //    file; a replace resets the seen-log), so the standing count is stale too — keeping it
    //    nagged the user about the very file they had just merged.
    //
    // So: the newest FILE SET we have seen, recounted against the state we were just handed. One
    // rule, in the one writer. "Newest" is by sequence — see `Listing.seq`.
    const standing = this.lastListing;
    // `applyRemote({ listing })` is public and `Listing` is exported, so a sequence this controller
    // never minted can arrive. It is DEMOTED rather than refused — refusing only works when there
    // is something to compare against, and with nothing remembered yet the impostor would become
    // the baseline and out-rank every real look from then on. Permanently, where the timestamp
    // scheme this replaced at least healed as wall time caught up.
    const incoming: Listing = listing.seq <= this.listingSeq ? listing : { ...listing, seq: 0 };
    const newest = standing && standing.seq > incoming.seq ? standing : incoming;
    const behind = this.hazards(newest.files, sync, ignoreIds).length;
    this.lastListing = newest;
    // Returns the count so no caller recomputes it with a hand-copied ignore list — two lists that
    // must agree, written out twice, is how the published count and the returned one diverged in
    // the first place. The published stamp is display-only, and never claims the future: a clock
    // that ran fast is the user's problem to fix, not something to render as "synced at 3pm".
    const now = this.nowIso();
    this.set({ lastCheck: { at: newest.at > now ? now : newest.at, behind }, problem: undefined });
    return behind;
  }

  /** The devices in the sync folder whose latest file was written by a copy older than `from`
   *  (`devicesBehind`): Settings asks before converting balance corrections (B28) while there are
   *  any, and an import says which could change its card payments. Null when this device has no
   *  folder. It lists the folder, so it can fail as any look can (offline, signed out). */
  async devicesBefore(from: string): Promise<DeviceBehind[] | null> {
    const provider = this.provider;
    if (!provider) return null;
    return devicesBehind(await provider.list(), this.store.getState().settings.deviceId, from);
  }

  /** `devicesBefore`, for a line that is only there to be read: none when Google can't be asked
   *  just now (signed out, it isn't), or doesn't answer. */
  async olderDevices(from: string): Promise<DeviceBehind[]> {
    const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
    if (nav?.onLine === false) return [];
    return (await this.devicesBefore(from).catch(() => null)) ?? [];
  }

  private caughtUpSeen = 0;

  /** This tab is looked at again: load what another tab wrote meanwhile, and bring the sync status up to
   *  it, also when a price refresh or a card's payment loaded it before. Not at every look: another tab
   *  can be in the middle of a merge, and `loadUndo` would remove the copy that its undo needs. */
  async lookedAtAgain(): Promise<void> {
    await this.store.reloadIfChangedElsewhere();
    if (this.store.caughtUp === this.caughtUpSeen) return;
    this.caughtUpSeen = this.store.caughtUp;
    await Promise.all([this.loadUndo(), this.recount()]);
  }

  /** This tab just reloaded data another tab wrote (BUG-83), such as a merge: recount the newest
   *  listing this tab has seen against the stored sync record, so the sync status stops counting a
   *  snapshot the other tab already took in (and Review now stops offering an empty review). No
   *  network: the next look counts against a fresh listing anyway.
   *
   *  A recount, not a look, so it changes only the number. It doesn't go through `observed`, which
   *  is for a look: that clears `problem` (a folder under another password says so there, and
   *  clearing it brought back the wrong advice to set a password) and would turn "couldn't reach
   *  the folder" into a count no look made. And it counts nothing when another tab has moved the
   *  device to another folder or joined it again: the listing is then about where this tab was. */
  recount(): Promise<void> {
    return this.serialize(async () => {
      const standing = this.status.lastCheck;
      const listing = this.lastListing;
      if (!listing || !standing || !("behind" in standing)) return;
      try {
        const sync = await this.store.persistedSyncState();
        if (!sync.stay || !sameStay(sync.stay, this.recordsFor())) return;
        const behind = this.hazards(listing.files, sync, [this.engine?.getSessionFileId()]).length;
        // Only if nothing published a new reading meanwhile (the read above waits on the database).
        if (this.status.lastCheck === standing && behind !== standing.behind) this.set({ lastCheck: { at: standing.at, behind } });
      } catch {
        // Display only, as above.
      }
    });
  }

  /** The most recent folder listing we have seen, kept OUT of `SyncStatus` because it is evidence,
   *  not something the UI renders. Cleared whenever it stops describing the folder we sync with. */
  private lastListing: Listing | null = null;

  /** The wall clock, as one seam — used for the DISPLAY stamp and nothing else. Kept as a seam so
   *  tests can prove that a wrong clock changes nothing that matters. */
  private nowIso(): string {
    return new Date().toISOString();
  }

  private listingSeq = 0;

  /** Every listing is created here, by this one controller — which is exactly what makes `seq` a
   *  total order over "which look happened first". Nothing else may mint one. */
  private newListing(files: readonly SnapshotMeta[]): Listing {
    return { files: [...files], seq: ++this.listingSeq, at: this.nowIso() };
  }

  /** Drop everything we know about the folder's contents. Every observation is a statement about
   *  ONE folder, so pointing this device at another makes them all false — and the pill would go
   *  on reporting a count, and a "checked at", for a folder we no longer sync with. */
  private forgetFolderObservations(): void {
    this.lastListing = null;
    this.reviewVerdict = null;
    this.set({ lastCheck: undefined, problem: undefined, moved: undefined });
  }

  /** The folder our published observations describe, so a change of folder can be NOTICED rather
   *  than announced. Hanging this off `refreshPhase` covers every route — the folder picker, a
   *  sibling tab's pick arriving through the settings row, a re-pick after a disconnect — instead
   *  of the one method that happens to change it today. */
  private observedFolderId: string | undefined;

  private forgetOtherFolder(): void {
    // `engineFolderId`, not the settings row: settings change first and then await network work,
    // so during that window a listing still comes from the OLD folder.
    const folderId = this.engineFolderId ?? undefined;
    const previous = this.observedFolderId;
    this.observedFolderId = folderId;
    // First sight of a folder ADOPTS it: a fresh controller has published nothing to invalidate,
    // and a needless clear would still notify every subscriber (a render) to say nothing.
    if (previous === undefined || previous === folderId) return;
    this.forgetFolderObservations();
  }

  /** We tried to look and couldn't. Its own method because "we have no listing to count" is NOT
   *  the same fact as "the folder is unreachable" — conflating them let a successful pull whose
   *  bookkeeping listing failed announce that the folder was offline, and suppress the very
   *  "you're still behind" warning the gate exists to give. */
  private observedUnreachable(): void {
    this.set({ lastCheck: { at: this.nowIso(), unreachable: true } });
  }

  /** Files that may still hold records this device has never read.
   *
   *  The push guard, the pull-target choice, the pull's watermark decision and the startup check
   *  all ask this same question; `ignoreIds` is the only thing that differs (this session's own
   *  file, or the file being applied). Keeping the rule in one place is what stops four copies of
   *  the same four arguments from drifting apart. Takes the listing as an argument so no caller
   *  lists the folder twice. */
  private hazards(
    metas: readonly SnapshotMeta[],
    sync: SyncFacts,
    ignoreIds: readonly (string | null | undefined)[] = [],
  ): SnapshotMeta[] {
    const skip = new Set(ignoreIds.filter((id): id is string => !!id));
    return unincorporatedFiles(
      metas.filter((m) => !skip.has(m.id)),
      sync.lastSyncedVersion,
      new Set(sync.seenSnapshots),
      ownBound(sync),
    );
  }

  /** Download the latest snapshot and diff it against local — for the confirm UI.
   *
   *  `record` is how the listing gets published. It is a parameter because the startup check must
   *  be able to substitute a guarded recorder: this method publishes from INSIDE the download,
   *  which for an abandoned run lands after the caller has moved on — a dead run republishing its
   *  pre-download count over a live one. */
  async checkRemote(
    record: Recorder = (l, sync, ignore) => this.observed(l, sync, ignore),
  ): Promise<RemoteCheck | null> {
    await this.caughtUp();
    // The engine and its stay, taken together: everything read below is from that one folder,
    // and the document is remembered as read on that stay (see `readFrom`).
    const engine = this.engine;
    const from = this.recordsFor();
    if (!engine) throw new Error("sync not ready");
    let loaded;
    let target: SnapshotMeta | undefined;
    let outstandingOthers = 0;
    let listing: Listing | null = null;
    let joining = false;
    try {
      // Target the newest file that still needs reconciling, NOT unconditionally the folder's
      // max. Versions are monotonic per device, so a device can hold an unmerged file BELOW
      // the max; always loading the max made that file unreachable — merging the max changed
      // nothing, it stayed outstanding, and the guard refused forever. Falls back to the max
      // once nothing is outstanding (the plain catch-up / acknowledge case).
      const metas = await engine.list();
      // Created as the folder ANSWERS, not after the download that follows it. A download that
      // then fails consumes this sequence without recording it — gaps are fine, only the ORDER of
      // the listings that do get recorded matters.
      const seen = this.newListing(metas);
      const sync = await this.store.persistedSyncState(); // stored, not this tab's memory
      joining = joiningFolder(sync);
      const unmerged = this.hazards(metas, sync, [engine.getSessionFileId()]);
      target = latestSnapshot(unmerged.length > 0 ? unmerged : metas);
      loaded = target ? await engine.loadFile(target) : null;
      if (loaded) loaded.doc = readDocument(loaded.doc, "snapshot");
      if (loaded && from !== undefined) this.readFrom.set(loaded.doc, from);
      // Everything that would remain unread after loading `target`, counting what the target
      // itself already holds (its provenance). Without that, loading a file that contains every
      // other device's data still reported all of them outstanding.
      outstandingOthers =
        target && loaded
          ? this.hazards(metas, afterReplace(sync, provenanceFor(loaded.doc, target, metas)), [engine.getSessionFileId(), target.id]).length
          : 0;
      listing = seen;
      record(seen, sync, [engine.getSessionFileId()]);
    } catch (e) {
      // If it is a legacy v1 file, another device hasn't finished the
      // encryption upgrade — our DEK-only codec can't decode it. Its edit isn't lost
      // (it lives in that device's local data and syncs when it reloads); surface a
      // clear, transient message instead of the raw "not a pfdb-v2 file".
      if (this.provider && target && !(e instanceof UnusableFileError)) {
        const bytes = await this.provider.download(target.id).catch(() => new Uint8Array());
        if (isNewerFormat(bytes)) throw new UnusableFileError(UNUSABLE.snapshot.newer);
        if (encryptedFormat(bytes) === "pfdb-v1") {
          throw new Error(
            "Another device is still finishing the encryption upgrade. Its change will sync once that device reloads. Try again shortly.",
          );
        }
      }
      throw e;
    }
    if (!loaded) return null;
    // Data AND fingerprint in one lock, so the diff the user approves and the check that gates
    // the write describe the same reality.
    const { doc: local, fingerprint, deletions, forgottenBefore } = await this.store.exportWithFingerprint();
    const diff = diffDatasets(local.data, loaded.doc.data);
    const [here, there] = [deletionsFor(deletions, loaded.doc.data), deletionsFor(combineDeletions([loaded.doc.deletions]), local.data)];
    const { byItself } = recurringIn(local.data, loaded.doc.data, [...here, ...there]);
    const going = findDeletions(local.data, loaded.doc.data, { here, there, joining, byItself });
    const found = [...going.values()];
    const back = rowsBack(diff, deletionsFor(everDeleted(deletions), loaded.doc.data), found, (c, r, at) => madeAgain(c, r, at) || (Number.isFinite(at) && byItself(c, r, new Date(at).toISOString(), (to, id) => going.get(deletionKey(to, id))?.suggestion === "delete") === "again"));
    const forgotten = laterForgotten(forgottenBefore, beforeForgotten(deletions));
    return {
      doc: loaded.doc,
      version: loaded.meta.version,
      diff,
      deletions: found,
      rowsBack: back,
      ...(forgotten !== undefined ? { forgotten: { before: forgotten, added: forgottenAdded(diff, found, forgotten, back) } } : {}),
      fileId: loaded.meta.id,
      outstandingOthers,
      base: fingerprint,
      hasLocalChanges: fingerprint.localVersion > fingerprint.lastSyncedVersion,
      // The listing this diff was chosen from. `applyRemote` recounts it against POST-write state
      // rather than trusting a number measured before the write reset the seen-log.
      listing,
    };
  }

  /**
   * PLAN a merge of the remote snapshot into local data — pure, nothing is written. The
   * caller shows `conflicts` (records both devices changed differently) for the user to
   * decide on, then passes this SAME preview to `commitMerge`. Splitting preview from
   * commit is what lets the UI ask about conflicts instead of resolving them silently.
   *
   * The preview also captures the version bookkeeping the commit needs:
   *  - `base`: local version/lastSynced when the plan was computed. `commitMerge`
   *    re-verifies these INSIDE its lock, because the plan is committed after an unbounded
   *    user-interaction window and the write is a full replace — anything written locally
   *    in between (a second tab, the hourly FX refresh triggering autopay reconcile) would
   *    otherwise be silently deleted rather than merged.
   *  - `seenRemoteVersion`: the remote version this merge reconciles, recorded so the push
   *    guard stops refusing. It is null when ANOTHER remote file shares the folder's max
   *    version: that sibling has NOT been merged, so claiming to have seen its version
   *    would silently supersede it — the guard must keep firing until it's merged too.
   */
  async previewMerge(doc: SnapshotDoc, docFileId?: string): Promise<MergePreview> {
    // Data AND its fingerprint together, in one lock. Captured separately, a write landing
    // between them would be both absent from the plan and invisible to the commit-time check,
    // so committing the plan would delete it silently.
    const { doc: local, fingerprint: base, deletions, forgottenBefore } = await this.store.exportWithFingerprint();
    const [here, there] = [deletionsFor(deletions, doc.data), deletionsFor(combineDeletions([doc.deletions]), local.data)];
    const plan = planMerge(local.data, doc.data, {
      here,
      there,
      ...recurringIn(local.data, doc.data, [...here, ...there]),
      partOf: recordWhole,
      joining: joiningFolder(await this.store.persistedSyncState()),
      hereForgottenBefore: forgottenBefore,
      thereForgottenBefore: typeof doc.deletionsForgottenBefore === "string" ? doc.deletionsForgottenBefore : undefined,
      remembers: remembered,
      recomputed: recomputedFields,
      align: alignFor(local.data, doc.data),
    });
    const twice = maybeTwice(local.data, doc.data, plan);
    const watermark = base.lastSyncedVersion;
    const seenKey = docFileId ? snapshotKey({ id: docFileId, version: doc.version }) : null;

    // Can this merge be PUBLISHED once committed? The push guard refuses while any file may
    // still hold records we've never read, so the honest condition is "nothing unincorporated
    // is left once this file is recorded".
    //
    // Recording the FILE (`seenKey`) rather than only a version is what makes this converge:
    //  - three devices, files A@4 and B@5, our mark at 3 — merging B@5 can't move a scalar
    //    watermark past A@4, so the old code left the merge unpublishable forever; now each
    //    merge records its own file and the second one clears the guard;
    //  - a version COLLISION can't be misread: `loadLatest` picks by version then savedAt and
    //    doesn't skip our own file, so a device is sometimes handed ITS OWN snapshot. Keying by
    //    file id means acknowledging that says nothing about a sibling's unmerged rows at the
    //    same version number.
    let seenRemoteVersion: number | null = null;
    let outstandingOthers = 0;
    let ackBlocked: MergePreview["ackBlocked"] = null;
    // What the merged snapshot already holds; widened with its author's own files once listed.
    let inherit = provenanceOf(doc);
    let listing: Listing | null = null;
    if (!this.engine) {
      // No folder configured/reachable at all: we cannot see what else exists, so we make no
      // claim. (An engine that lists an EMPTY folder is different — that IS evidence.)
      ackBlocked = "unavailable";
      return { doc, plan, base, seenRemoteVersion, seenKey, outstandingOthers, ackBlocked, listing, inherit, twice };
    }
    try {
      const sessionFileId = this.engine.getSessionFileId();
      const files = await this.engine.list();
      listing = this.newListing(files);
      inherit = provenanceFor(doc, files.find((f) => f.id === docFileId), files);
      const others = files.filter((f) => f.id !== sessionFileId);
      // The acknowledgement log from STORAGE too: `base` is persisted, but a sibling tab's merge
      // records a key that this tab's memory would not have.
      const sync = await this.store.persistedSyncState();
      // The preview's own watermark, plus everything the merged snapshot had already incorporated
      // (the union now holds that too).
      const after = withProvenance({ ...sync, lastSyncedVersion: watermark }, inherit);
      const seen = new Set(after.seenSnapshots);
      if (seenKey) seen.add(seenKey); // what this merge is about to incorporate
      // Deliberately NOT `hazards()`: this is the HYPOTHETICAL count after the merge — the
      // preview's own watermark, `seenKey` already added, and this document's version folded into
      // the bound. Same own-device rule though, so it asks `ownBound` for the shape rather than
      // writing a third copy of it.
      const outstanding = unincorporatedFiles(
        others,
        after.lastSyncedVersion,
        seen,
        ownBound({ ...sync, localVersion: Math.max(local.version, sync.localVersion) }),
      );
      outstandingOthers = outstanding.length;
      if (outstanding.length > 0) {
        ackBlocked = "outstanding";
      } else {
        // Nothing can hold unseen data any more, so the watermark may move up to the folder's
        // max — but only to a version the folder ACTUALLY contains. Advancing it to the merged
        // doc's own number (a backup file's, say) would claim to have superseded remote
        // versions that were never there, and a later push at a lower number would then slip
        // past the guard. Purely an optimisation: it prunes the seen-log, and publishability
        // rests on `outstanding` either way.
        const folderMax = files.reduce((m, f) => Math.max(m, f.version), 0);
        seenRemoteVersion = folderMax > watermark ? folderMax : null;
      }
    } catch {
      // Listing failed: we can't tell what else is out there. The merge is still saved
      // locally, and the push guard re-checks the folder when it next succeeds — so this is
      // "unknown", not "refused", and must not be reported as another device's doing.
      seenRemoteVersion = null;
      ackBlocked = "unavailable";
      listing = null;
    }
    return {
      inherit,
      twice,
      listing,
      doc,
      plan,
      base,
      seenRemoteVersion,
      seenKey,
      outstandingOthers,
      ackBlocked,
    };
  }

  /**
   * Commit a previewed merge with the user's per-conflict choices. Everything that didn't
   * clash is already unioned in the plan; `choices` only redirects the conflicts.
   *
   * The result is DIRTY (nobody has this combination yet) AND marked as having seen the
   * remote it reconciled — both halves are required, or the push guard refuses forever and
   * the merged data can never leave this device.
   */
  async commitMerge(
    preview: MergePreview,
    choices: Record<string, ConflictChoice> = {},
    deletionChoices: Record<string, DeletionChoice> = {},
    opts: { asOf?: string } = {},
  ): Promise<{ publishable: boolean; undoable: boolean; paymentsRecorded: number; recurringRecorded: number; correctionsConverted: number }> {
    return this.serialize(async () => {
      // A card payment that fell due is recorded in the merge's own write (BUG-81, see
      // `mergeResult`, which the dialog's figures use too). `asOf` is today; tests pass a day.
      const held = this.store.getState();
      const { data, paymentsRecorded, recurringRecorded, correctionsConverted } = mergeResult(preview.plan, choices, deletionChoices, {
        asOf: opts.asOf ?? todayIso(),
        fx: held.fx,
        fxAt: makeFxAt(held.fxRates, held.fx.base, held.fx),
        stamp: { updatedAt: new Date().toISOString(), author: held.settings.author },
      });
      // What the merge replaces, read in one lock, and kept so the merge can be undone (item B).
      // Kept only when it is exactly what the merge's compare-and-apply checks against: otherwise
      // the merge is refused anyway. Best effort: a copy that can't be kept means no undo, never
      // no merge.
      const local = await this.store.mergeUndoPoint();
      const keeper = this.undoKeeper();
      const stay = local.point.stay;
      let token: string | null = null;
      // The copy failed (or the browser didn't answer in time) and its removal is already on its way.
      let dropped = false;
      if (keeper && stay && sameFingerprint(local.fingerprint, preview.base) && !twinAbove(preview.listing?.files ?? null, local.point.deviceId, local.version)) {
        token = newId();
        // Keeping a new copy ends the offer for the last merge (`keep` removes its mark first).
        this.set({ undo: undefined });
        try {
          await keeper.keep(local.point.deviceId, token, local.point);
        } catch {
          token = null;
          dropped = true;
          // The old mark is gone, and a half-written copy can be as large as the data. Not waited
          // for: a browser database that stopped answering would hold the merge up a second time.
          void keeper.forget(local.point.deviceId).catch(() => undefined);
        }
      }
      let undoable = false;
      const markUndo = async (): Promise<void> => {
        let mark: MergeUndoMark | undefined;
        // No copy for this merge: the last merge's copy and mark are of data this merge replaced.
        if (keeper && !token && !dropped) await keeper.forget(local.point.deviceId).catch(() => undefined);
        if (keeper && token && stay) {
          // The merge's write moves the counter by one from the fingerprint it checked.
          const next: MergeUndoMark = { token, at: new Date().toISOString(), dataSeqAfter: preview.base.dataSeq + 1, folderId: stay.folderId, joinedAt: stay.joinedAt };
          try {
            await keeper.mark(local.point.deviceId, next);
            mark = next;
            undoable = true;
          } catch {
            // No undo for this merge, and its copy can be as large as the data. Not waited for,
            // as above: the merge is already written.
            void keeper.forget(local.point.deviceId).catch(() => undefined);
          }
        }
        this.set({ undo: mark });
      };
      try {
        await this.store.applyDocument(
          {
            // Worked out from `data`, a mix of local and remote records written by this build, so
            // never the remote's label (B28: whether it holds a correction of its own type).
            schemaVersion: docSchemaVersion(data),
            version: Math.max(preview.doc.version, local.version),
            data,
          },
          {
            dirty: true,
            seenRemoteVersion: preview.seenRemoteVersion ?? undefined,
            seenSnapshotKey: preview.seenKey ?? undefined,
            inherit: preview.inherit,
            // Their deletion list joins ours, so what either device deleted is passed on.
            learnDeletions: combineDeletions([preview.doc.deletions, carriedOut(preview.plan, data, [local.point.deletions, preview.doc.deletions])]),
            learnForgotten: preview.doc.deletionsForgottenBefore,
            stay: this.stayOf(preview.doc),
            // Compare-and-apply against PERSISTED state, inside the same lock as the write.
            // Checking here rather than out in this method is what makes it airtight: the write
            // is a full replace, and a check performed before `mergeUndoPoint` can't see a write
            // that lands during it, nor anything a SECOND TAB wrote (shared DB, separate state).
            expect: preview.base,
          },
        );
      } catch (e) {
        // Written, then the reload failed: the merge happened, so it can be undone. Refused or
        // failed before writing: the copy is of nothing, so it goes (it can be large).
        if (isWrittenButNotReloaded(e)) await markUndo();
        else if (keeper && token) await keeper.forget(local.point.deviceId).catch(() => undefined);
        throw e;
      }
      await markUndo();
      this.refreshPhase(); // clear the conflict phase so autosave resumes
      // The merge just incorporated one file; what's left is what the preview counted.
      this.set({
        message: "merged",
      });
      // The preview's listing, recounted against POST-merge state and stamped with the moment it
      // was actually taken. Publishing `preview.outstandingOthers` under `new Date()` claimed a
      // freshness no check had — the modal window between them is unbounded.
      if (preview.listing) {
        try {
          this.observed(preview.listing, await this.store.persistedSyncState(), [
            this.engine?.getSessionFileId(),
          ]);
        } catch {
          // The merge is written. This recount only updates what the sync status shows, and the
          // next check does it again; failing here must not read as a merge that didn't happen.
        }
      }
      // Honest about what happens next: with another unincorporated file still out there the
      // push guard WILL refuse, so the UI must not promise "tap Sync now". A failed listing is
      // reported separately — the merge is saved and the guard re-checks on the next attempt.
      // The success message counts the card payments the merge recorded, and says so: they aren't
      // in the counts the merge dialog showed. It also says how many balance corrections it
      // converted (B28): the dialog didn't show those either.
      return { publishable: preview.ackBlocked === null, undoable, paymentsRecorded, recurringRecorded, correctionsConverted };
    });
  }

  async applyRemote(
    doc: SnapshotDoc,
    docFileId?: string,
    outstandingOthers = 0,
    expect?: VersionFingerprint,
    opts: { announce?: boolean; listing?: Listing | null } = {},
  ): Promise<void> {
    // Serialized against syncNow so a push can't be mid-flight when we replace
    // local data (which would otherwise interleave the controller's push
    // bookkeeping with applyDocument).
    await this.serialize(async () => {
      // Record WHICH file this was, not just its version: a pull sets the watermark to
      // `doc.version`, and another device's concurrent push can sit at exactly that number.
      // Without the key, that sibling would look already-incorporated and we'd publish over it.
      // L1: re-derive the outstanding count INSIDE the operation rather than trusting the one
      // computed before the dialog opened. A peer file landing during the confirm window at a
      // version between our watermark and this doc's would otherwise be subsumed with no merge
      // ever offered. A failed listing keeps the conservative answer (hold the watermark).
      let holdWatermark = outstandingOthers > 0;
      let inherit = provenanceOf(doc); // widened below once the listing is in hand
      let listed: Listing | null = null; // our own listing, kept for the post-write recount
      if (this.engine) {
        try {
          const sync = await this.store.persistedSyncState();
          const metas = await this.engine.list();
          listed = this.newListing(metas);
          inherit = provenanceFor(doc, metas.find((m) => m.id === docFileId), metas);
          // Same basis as the dialog's count (checkRemote), so the two cannot disagree.
          holdWatermark =
            this.hazards(metas, afterReplace(sync, inherit), [this.engine.getSessionFileId(), docFileId]).length > 0;
        } catch {
          holdWatermark = true;
        }
      }
      await this.store.applyDocument(doc, {
        seenSnapshotKey: docFileId ? snapshotKey({ id: docFileId, version: doc.version }) : undefined,
        // With other files still unread, the watermark must stay put — the seen-key clears the one
        // file we actually loaded, and nothing else.
        holdWatermark,
        inherit,
        learnDeletions: doc.deletions,
        learnForgotten: doc.deletionsForgottenBefore,
        // Compare-and-apply: this is a full replace and the review window is unbounded.
        expect,
        stay: this.stayOf(doc),
      }); // also records the synced version
      // Re-derive the phase: a prior conflict / data-loss-guard / vault-mismatch
      // left phase="error", which gates out scheduleAutosave — so without this a
      // Pull that RESOLVES the conflict would leave autosave wedged forever and
      // subsequent edits would never reach Drive. refreshPhase restores "ready"
      // (engine+codec present) and reschedules autosave for any pending edits.
      this.refreshPhase();
      this.set({
        message: `loaded v${doc.version}`,
        ...(opts.announce ? { appliedVersion: doc.version } : {}),
      });
      // AFTER the write, recounted against POST-write state. A replace resets the seen-log, which
      // resurrects previously acknowledged files — so any number measured before the write is
      // wrong, including the caller's. What the caller's listing gives us is the FILES; the count
      // is derived here, from them, afterwards. Falling back to its pre-write figure (as this did)
      // could report 0 while a resurrected file sat unread.
      // With no listing at all (engine torn down mid-flow) we simply say nothing: the previous
      // observation may be stale, but an overstated count nags, whereas claiming the folder is
      // unreachable is a falsehood that also HIDES the outstanding-file warning.
      //
      // The caller's listing keeps the caller's TIMESTAMP. Its window is unbounded — a diff can
      // sit open on screen for half an hour — so publishing it under `new Date()` claimed a
      // freshness nothing had: a green "Synced · 14:30" over a 14:05 listing, while a file
      // published at 14:20 sat unread and unmentioned.
      const seen = listed ?? opts.listing;
      if (seen) {
        this.observed(seen, await this.store.persistedSyncState(), [
          this.engine?.getSessionFileId(),
          docFileId,
        ]);
      }
    });
  }

  /** Read the KDF salt from the latest LEGACY (pfdb-v1) snapshot header without a
   *  key — for detecting/migrating a pre-envelope folder. Ignores v2 snapshots
   *  (they carry no per-file KDF). */
  private async remoteKdfV1(provider: DriveSyncProvider | null): Promise<KdfParams | null> {
    if (!provider) return null;
    const latest = latestSnapshot(await provider.list());
    if (!latest) return null;
    const bytes = await provider.download(latest.id);
    if (encryptedFormat(bytes) !== "pfdb-v1") return null;
    const header = JSON.parse(bytesToUtf8(bytes)) as { kdf?: KdfParams };
    return header.kdf ?? null;
  }

  // -- local backup file ---------------------------------------------------
  hasVault(): boolean {
    return this.codec !== null;
  }

  /** Is the key held here known to be the one in this password file, so that data sealed with it opens with
   *  the file's password? Only when this tab opened that file or wrote it. An id doesn't settle it, as 1.1.0
   *  could give two keys the same one, and neither does the key the browser keeps: a tab that changes the
   *  password writes the file and not its key. */
  private keyIsIn(keyring: Keyring): boolean {
    if (!this.keyKnown || this.dekId !== keyring.dekId || !sameFile(keyring, this.keyFile)) return false;
    try {
      validateKeyring(keyring); // a damaged one opens nothing
      return true;
    } catch {
      return false;
    }
  }

  /** Serialise the whole document to a downloadable file. Encrypted backups are
   *  SELF-CONTAINED: the body is DEK-sealed and the current keyring (wrapped DEK +
   *  its KDF) is embedded, so a fresh device can restore with just the passphrase.
   *  No vault → portable plaintext.
   *
   *  The keyring is the STORED one, read with the data: another tab may have changed the password, and
   *  this one's key says nothing about that (BUG-30). A key that isn't known to be the one in it (`keyIsIn`) seals
   *  nothing here, so such a tab asks once for the new password: the file is sealed with the key
   *  `passphrase` opens (`BackupNeedsPasswordError` without one). Asked for here and not by locking the
   *  device: unlocking writes, and this has to work on a full disk.
   *
   *  With `passphrase` the file opens with that one, or there is none (`PasswordNotInUseError`). It is
   *  never an open file then.
   *
   *  Once the browser took the stored data away (`lost`), it is made from what this tab holds, which can
   *  be the last copy: sealed for the newest password file this tab knows, and with `passphrase` also for
   *  the one its key is in. A locked device then asks for the password here: it can't be unlocked, as
   *  that writes. */
  async exportBackup(passphrase?: string): Promise<Uint8Array> {
    const lost = await this.store.lostData();
    const wasSealed = this.dek !== null;
    if (!lost) await this.caughtUp();
    const { doc, vaultKeyring: onRecord, vaultKdf } = await this.store.exportForBackup();
    const held = this.dek;
    const own = lost && held ? this.keyFile : null;
    const newer = own && (!onRecord || (own.dekId === onRecord.dekId && own.version > onRecord.version));
    const vaultKeyring = newer ? own : onRecord;
    if (!vaultKeyring && !vaultKdf && (wasSealed || passphrase !== undefined)) {
      // The screen, or whoever handed the password over, said that this file is encrypted: no open one.
      if (!lost) await this.caughtUp();
      throw new PasswordNotInUseError(NO_PASSWORD_ANY_MORE);
    }
    // No vault configured → portable plaintext. With one (envelope keyring OR a legacy v1 salt), never
    // silently emit PLAINTEXT. If it's locked on this device (no DEK / not yet migrated), require
    // unlock rather than exporting the data in the clear.
    if (!vaultKeyring && !vaultKdf) return createPlainCodec<SnapshotDoc>().encode(doc);
    if (!lost && this.showsNoPassword()) await this.caughtUp(); // it was set just now, in another tab
    const dek = this.dek;
    if (!lost && (!dek || !vaultKeyring)) {
      throw new Error("Unlock with your password first to export an encrypted backup.");
    }
    const sealed = (key: CryptoKey, { dekId, kdf, wrappedDEK }: Keyring): Promise<Uint8Array> => encodeBackup(key, doc, { dekId, kdf, wrappedDEK });
    if (passphrase === undefined) {
      if (dek && vaultKeyring && this.keyIsIn(vaultKeyring)) return sealed(dek, vaultKeyring);
      if (lost) throw new BackupNeedsPasswordError(own && !sameFile(own, vaultKeyring) ? BACKUP_ASKS.lostTwo : BACKUP_ASKS.lost);
      throw new BackupNeedsPasswordError(this.keyKnown ? BACKUP_ASKS.changed : BACKUP_ASKS.unsure);
    }
    if (!vaultKeyring) {
      const key = await deriveKey(passphrase, vaultKdf!);
      if (!(await this.verifyLegacy(key, vaultKdf!, null))) throw new PasswordNotInUseError(WRONG_PASSWORD.device);
      return createEncryptedCodec<SnapshotDoc>(key, vaultKdf!).encode(doc);
    }
    for (const keyring of own && own !== vaultKeyring ? [vaultKeyring, own] : [vaultKeyring]) {
      const key = await this.unwrapDekWith(passphrase, keyring);
      if (!key) continue;
      // The very key this tab holds: known from now on, and not asked about again.
      if (dek && (await keyPrint(key)) === (await keyPrint(dek)) && this.dek === dek) {
        this.keyFile = keyring;
        this.keyShown(dek, keyring.dekId);
      }
      return sealed(key, keyring);
    }
    throw new PasswordNotInUseError(WRONG_PASSWORD.device);
  }

  /** The password part of a CONFIRMED backup restore. A backup brings back data and not the password that was
   *  in use when it was made (BUG-212): a device that has a password keeps it, and `passphrase`, which opened
   *  the file, unlocks the device only when it is that one. It stays locked otherwise, as it was.
   *
   *  A device without one takes the connected folder's existing keyring when `passphrase` opens it (so the
   *  restored data republishes under the folder's own DEK and we never rotate/hijack it or lock its devices
   *  out), and else the backup's own DEK / a freshly minted one. */
  private async adoptForRestore(passphrase: string, fallback: (at: VaultTarget) => Promise<void>): Promise<void> {
    await this.caughtUp(); // the password this device has, and the folder it syncs with: the ones on record as stored
    const at = this.vaultTarget();
    if (at.file) {
      await this.unlock(passphrase).catch((e: unknown) => {
        if (!(e instanceof WrongPasswordError)) throw e;
      });
      return;
    }
    if (at.provider) {
      const remote = await this.remoteKeyring(at.provider).catch(() => null);
      if (remote) {
        const dek = await this.unwrapOrThrow(passphrase, remote).catch(() => null);
        if (dek) {
          await this.adoptKeyring(remote, dek, at);
          this.refreshPhase();
          this.passwordGiven();
          return;
        }
      }
    }
    // A password from before password files is kept too. Entering it upgrades the device, as always.
    if (this.store.getState().settings.vaultKdf) return;
    await fallback(at);
    this.refreshPhase();
  }

  /** DECODE-ONLY preview of a picked backup file (no side effects). Returns the
   *  document plus, for an encrypted file opened with a fresh passphrase, an
   *  `adopt` callback that settles this device's password (`adoptForRestore`). That is
   *  deferred to the caller so it only happens AFTER the restore is confirmed —
   *  previewing then cancelling must NOT change the active vault.
   *  - Plain files: decode directly.
   *  - Encrypted + our DEK already loaded: decode with it (no adoption needed).
   *  - Encrypted + passphrase: pfdb-v2 → unwrap the DEK from the file's EMBEDDED
   *    keyring; legacy pfdb-v1 → derive the direct key from the file's KDF, then
   *    adopt migrates this device onto a fresh v2 keyring. Adoption is returned,
   *    not applied. */
  async previewBackup(
    bytes: Uint8Array,
    passphrase?: string,
  ): Promise<{ doc: SnapshotDoc; adopt?: () => Promise<void> }> {
    if (!isEncryptedFile(bytes)) {
      const contents = await createPlainCodec<unknown>().decode(bytes).catch(() => {
        throw new UnusableFileError(isNewerFormat(bytes) ? UNUSABLE.backup.newer : UNUSABLE.backup.notABackup);
      });
      return { doc: readDocument(contents, "backup") };
    }
    if (this.codec) {
      try {
        return { doc: readDocument(await this.codec.decode(bytes), "backup") }; // current DEK already opens it
      } catch (e) {
        // Wrong vault open and no passphrase to retry, or opened and unusable: no passphrase helps.
        if (!passphrase || e instanceof UnusableFileError) throw e;
      }
    }
    if (!passphrase) {
      throw new Error("This backup is encrypted — enter its passphrase to restore.");
    }
    const fmt = encryptedFormat(bytes);
    if (fmt === "pfdb-v2") {
      const embedded = readEmbeddedKeyring(bytes);
      if (!embedded) {
        throw new Error("This backup can't be opened on a new device — it's missing its keyring.");
      }
      const kek = await deriveKey(passphrase, embedded.kdf);
      let dek: CryptoKey;
      try {
        dek = await unwrapDek(kek, embedded.wrappedDEK);
      } catch {
        throw new Error(UNUSABLE.backup.passwordOrContents); // a damaged key fails like a wrong passphrase
      }
      // The passphrase opened the key: from here on it is the file that is wrong (BUG-73).
      const contents = await createDekCodec<unknown>(dek).decode(bytes).catch(() => {
        throw new UnusableFileError(UNUSABLE.backup.contents);
      });
      const doc = readDocument(contents, "backup");
      // Fallback keyring (used only on a device without a password, when its folder
      // has none that this password opens): wrap this backup's DEK, PRESERVING its dekId if the backup carries
      // one — so restoring onto the folder it came from keeps the folder's data
      // identity instead of looking like a DEK rotation.
      const keyring: Keyring = {
        format: KEYRING_FORMAT,
        version: 1,
        dekId: embedded.dekId ?? newId(),
        kdf: embedded.kdf,
        wrappedDEK: embedded.wrappedDEK,
      };
      const adopt = (): Promise<void> =>
        this.adoptForRestore(passphrase, (at) => this.adoptKeyring(keyring, dek, at));
      return { doc, adopt };
    }
    // Legacy pfdb-v1 backup: derive the direct key from the file's own KDF.
    const header = JSON.parse(bytesToUtf8(bytes)) as { kdf?: KdfParams };
    if (!header.kdf) throw new UnusableFileError(UNUSABLE.backup.notABackup);
    const kdf = header.kdf;
    // One key for the whole file, so a wrong passphrase and damaged contents fail alike.
    const contents = await deriveKey(passphrase, kdf)
      .then((key) => createEncryptedCodec<unknown>(key, kdf).decode(bytes))
      .catch(() => {
        throw new Error(UNUSABLE.backup.passwordOrContents);
      });
    const doc = readDocument(contents, "backup");
    // Adopt the folder's keyring if present; else mint a fresh v2 keyring from this
    // passphrase + the file's salt.
    const adopt = (): Promise<void> =>
      this.adoptForRestore(passphrase, async (at) => {
        await this.mintKeyring(passphrase, kdf, 1, at);
      });
    return { doc, adopt };
  }

  // -- autosave ------------------------------------------------------------
  /** Debounce-push when ready and dirty. Called both on every store change AND
   *  when the phase becomes ready — so a store that's ALREADY dirty when sync
   *  turns on (e.g. unsynced edits rehydrated after a reload) still autosaves
   *  without waiting for the next edit. */
  private scheduleAutosave(): void {
    // Only when idle-ready — never mid-sync (emits during a push must not queue
    // a redundant follow-up; syncNow re-checks for mid-sync edits itself).
    if (this.status.phase !== "ready") return;
    if (!this.store.getState().dirty) return;
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      void this.syncNow().catch(() => {
        /* surfaced via status */
      });
    }, this.autosaveDebounceMs);
  }

  /** One snapshot per session: debounce-push whenever the store goes dirty. */
  startAutosave(debounceMs: number = SYNC.AUTOSAVE_DEBOUNCE_MS): () => void {
    this.autosaveDebounceMs = debounceMs;
    return this.store.subscribe(() => this.scheduleAutosave());
  }
}
