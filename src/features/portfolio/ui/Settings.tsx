// Settings: display currency, FX refresh + overrides, vault passphrase, local
// encrypted backup/restore, and Google Drive shared-folder sync.

import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { asksForPassword, humanError, syncSituation, SYNC_TONE_COLOR, versionWords } from "./sync-readings";
import { failedText } from "./use-saving";
import { useTooSoon } from "./use-too-soon";
import { isFailedWrite, LOST_DATA, reportFailedWrite } from "../state/failed-writes";
import { readNumber, unreadable } from "../../../lib/util/number";
import { fetchUsdRates } from "../../../lib/fx/fx-service";
import { preloadGoogleSignIn, SignInRequiredError } from "../../../lib/google/drive-auth";
import type { DatasetDiff } from "../../../lib/sync/diff";
import { conflictKey, mergedCount, settleDeletions, type MergeDeletion } from "../../../lib/sync/merge";
import type { Keyed } from "../../../lib/sync/diff";
import { makeNameResolver, savedAtText, SYNC_HELP, type DisplayContext, type RecordResolver } from "./merge-labels";
import { InfoTip } from "../../../components/retirement/ui";
import { isEncryptedFile } from "../../../lib/crypto/codec";
import { formatDate, formatDateTime, todayIso } from "../../../lib/util/format";
import { useLostHere, usePortfolio, useSyncStatus } from "../state/context";
import { startNew } from "../state/had-data";
import { isStaleReview, isWrittenButNotReloaded, type PortfolioState } from "../state/store";
import { BackupNeedsPasswordError, PasswordNotInUseError, type MergePreview, type StartupCheck } from "../state/sync-controller";
import type { ImportBatch, SnapshotDoc } from "../model/types";
import { UnusableFileError } from "../model/read-document";
import { Badge, Button, Card, Field, Modal, NumberInput, SaveError, Select, SectionTitle, TextInput } from "./components";
import { CURRENCY_CHOICES, keptRates, type ShownKeptRate } from "./helpers";
import { isSolanaAddress } from "../../../lib/solana/address";
import { isEvmAddress } from "../../../lib/evm/abi";
import { TOO_FAR } from "../domain/known-rates";
import { DEFAULT_SOLANA_TOKENS, trackedSolanaTokens } from "../domain/solana";
import { DEFAULT_EVM_TOKENS, EVM_CHAIN_LABEL, EVM_CHAINS, EVM_CHAINS_TEXT, EVM_EXPLORER, evmTokenKey, trackedEvmTokens } from "../domain/evm";
import { walletAccounts } from "../domain/wallets";
import type { EvmChain } from "../model/types";
import { lookupMint } from "../services/solana-service";
import { lookupEvmToken } from "../services/evm-service";
import { ImportDoublesCard } from "./ImportDoubles";
import { AccountSwitchModal } from "./AccountSwitchModal";
import { DiffModal } from "./DiffModal";
import { MergeModal } from "./MergeModal";
import { reviewRestore } from "./restore-review";
import { ReviewHold } from "./review-hold";
import { countedForMerge, figuresForMerge } from "./merge-figures";
import { UndoneLines } from "./ImportShared";
import { importSummary, UNDO_LIMITS, undoneText, undoQuestion } from "./import-undo";
import { planUndo } from "../domain/import/undo";
import { reloadForNewVersion, useReadyVersion } from "../../../lib/app-update";
import { APP_BUILT_AT, APP_VERSION_LABEL } from "../../../version";
import { correctionContext, correctionsConverted, CORRECTIONS_FROM, oldCorrections, type DeviceBehind } from "../domain/corrections";

// Plain-language labels for the internal sync phases (the user shouldn't see
// raw ids like "no-vault" / "no-folder").

interface PendingLoad {
  doc: SnapshotDoc;
  version: number;
  /** When the snapshot was saved to the folder, from the listing; absent for a backup file. */
  savedAt?: string;
  diff: DatasetDiff;
  apply: () => Promise<void>;
  /** Keep BOTH sides instead of replacing local. Absent for a backup restore (there the
   *  user is deliberately rolling back to a file, not reconciling two live devices). */
  merge?: () => Promise<void>;
  /** From the backup-restore flow — changes the wording (a roll-back, not a catch-up). */
  isRestore?: boolean;
  /** Snapshots that will STILL be unreconciled after loading this one. The dialog must not call
   *  that "bringing this device up to date". */
  outstandingOthers?: number;
  /** From the PERSISTED row, so a sibling tab's unsynced work is visible here too. */
  hasLocalChanges?: boolean;
  /** Records one device deleted that this snapshot brings back or removes (BUG-03, BUG-04). */
  deletions?: MergeDeletion[];
  /** What it adds that was deleted before (`RemoteCheck.rowsBack`). */
  rowsBack?: ReadonlySet<string>;
  /** This device's deletion list was cut: up to when, and how many added records may be deletions. */
  forgotten?: { before: string; added: number };
}

/** Name/value formatter for the diff dialog: looks records up in LOCAL state first, then in
 *  the incoming snapshot, so ids from either side resolve to something readable. */
function makeDisplay(state: PortfolioState, doc: SnapshotDoc): DisplayContext {
  // Indexed, like MergeModal's resolver: a diff of a few thousand rows asks for many ids, and a
  // pair of linear scans per lookup (local, then the snapshot) is quadratic in the diff size.
  const index = new Map<string, Map<string, Keyed>>();
  const add = (collection: string, records: readonly Keyed[]): void => {
    let byId = index.get(collection);
    if (!byId) {
      byId = new Map();
      index.set(collection, byId);
    }
    for (const r of records) if (!byId.has(r.id)) byId.set(r.id, r); // local wins over the snapshot
  };
  add("accounts", state.accounts);
  add("categories", state.categories);
  add("people", state.people);
  add("holdings", state.holdings);
  // `?? []` because the old resolver coerced a null/absent collection to an empty list, and
  // `diffDatasets` tolerates one — so a snapshot with `{accounts: null}` would stage a diff and
  // then throw at render time.
  for (const [collection, records] of Object.entries(doc.data)) add(collection, (records ?? []) as Keyed[]);
  const record: RecordResolver = (collection, id) => index.get(collection)?.get(id);
  return { record, name: makeNameResolver(record) };
}

export function Settings({
  reviewRequest = 0,
  onReviewHandled,
  onReconnect,
  open,
}: {
  /** From `LostHereScreen`: go to the part about Google Drive, or open this backup file. */
  open?: "drive" | Uint8Array;
  reviewRequest?: number;
  onReviewHandled?: () => void;
  /** Reconnects, and starts what waits for this device to be caught up (the app's shell). */
  onReconnect: () => Promise<StartupCheck>;
}) {
  const { state, store, sync } = usePortfolio();
  const status = useSyncStatus();
  const { pill } = syncSituation(status, { unsent: state.dirty });
  // The last merge can be undone while the data counter is the one it left and the device is on
  // the folder it was made on. The store checks both again before it writes anything.
  const undoOffer =
    status.undo &&
    status.undo.dataSeqAfter === (state.settings.dataSeq ?? 0) &&
    status.undo.folderId === state.settings.drive?.folderId &&
    status.undo.joinedAt === (state.settings.joinedAtVersion ?? 0)
      ? status.undo
      : undefined;
  const [busy, setBusy] = useState<string | null>(null);
  // Messages carry a tone: a merge SUCCESS must not appear in the same amber banner used
  // for thrown errors (it read as a warning).
  // `untilSignedIn`: the message says Google signed the app out, so it goes once the app is signed
  // in again, however that came about (the Reconnect in the banner works from every screen).
  // `untilUnlocked`: the message asks for a password, so it goes once one was accepted, wherever it
  // was typed (BUG-58).
  // `reveal`: the message answers a step taken far down the page (a merge, an undo, a restore), so it is
  // scrolled into view; it is shown at the top of the page.
  const [msg, setMsg] = useState<{ text: string; tone: "info" | "error"; untilSignedIn?: boolean; untilUnlocked?: boolean; reveal?: boolean } | null>(null);
  const keyless = status.phase === "locked" || status.phase === "no-vault";
  const [wasKeyless, setWasKeyless] = useState(keyless);
  if (keyless !== wasKeyless) {
    setWasKeyless(keyless);
    if (!keyless && msg?.untilUnlocked) setMsg(null);
  }
  const msgRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (msg?.reveal) msgRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [msg]);
  const [pending, setPending] = useState<PendingLoad | null>(null);
  const [restoreBytes, setRestoreBytes] = useState<Uint8Array | null>(null);
  /** Why Download backup asks for the password, while it does. */
  const [backupAsks, setBackupAsks] = useState<string | null>(null);
  /** A previewed merge awaiting the user's conflict choices. Carries the version
   *  bookkeeping commitMerge revalidates, so a stale plan can never be written. */
  const [mergePlan, setMergePlan] = useState<MergePreview | null>(null);
  // What the merge does to net worth and balances, for the merge dialog (item F): of the data as it
  // is when the dialog opens, which the plan was just made from, at the device's current exchange
  // rates, which the merge uses too (they can refresh by themselves while the dialog is open).
  const reviewed = useMemo(() => (mergePlan ? store.getState() : null), [mergePlan, store]);
  const { fx, fxRates } = state;
  const figuresFor = useMemo(
    () => (mergePlan && reviewed ? figuresForMerge({ ...reviewed, fx, fxRates }, mergePlan.plan, todayIso) : undefined),
    [mergePlan, reviewed, fx, fxRates],
  );
  const countedFor = useMemo(() => (mergePlan && reviewed ? countedForMerge({ ...reviewed, fx, fxRates }, mergePlan.plan, todayIso) : undefined), [mergePlan, reviewed, fx, fxRates]);
  /** The Undo merge dialog is open. */
  const [confirmUndo, setConfirmUndo] = useState(false);
  // Why the last Merge was refused, shown inside the merge dialog (the page message is behind it).
  const [mergeError, setMergeError] = useState<string | undefined>(undefined);
  // The hold on card auto-pay a review of another device's data keeps while it is open (BUG-81,
  // see `ReviewHold`). Auto-pay then records from the card settings the device holds once the
  // review is over; a Merge records a due payment in its own write.
  const [reviewHold] = useState(() => new ReviewHold(() => sync.holdAutopay()));
  useEffect(() => {
    reviewHold.shown();
    return () => reviewHold.dispose(); // leaving this screen closes its dialogs
  }, [reviewHold]);
  const openMerge = (p: MergePreview | null): void => {
    setMergeError(undefined);
    setMergePlan(p);
    // Closed: after the merge, or on Cancel. The review is over.
    if (!p) reviewHold.end();
  };
  // The startup gate (or the "Review now" notice) asks for the review by bumping a counter the
  // SHELL owns. Consuming it there — not in a ref here — is what stops the dialog re-opening
  // every time this tab is revisited, since this component unmounts on tab change.
  useEffect(() => {
    if (reviewRequest > 0) {
      openPullReview();
      onReviewHandled?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires per request, by design
  }, [reviewRequest]);

  /** Stage the folder's newest unreconciled snapshot for review. Shared by the "Pull latest"
   *  button and the startup gate, so both go through the same staleness guard. */
  const openPullReview = useCallback(
    () =>
      run("pull", async () => {
        // Card auto-pay waits until this review is over (BUG-81), from before its starting point
        // below: a payment written after the starting point would get the first Load or Merge
        // refused as "your data changed" (BUG-80), and one worked out from this device's card
        // settings may be one the other device's changes turn off or move. Taking the hold over
        // from the look that asked for this review leaves no moment without one.
        const attempt = reviewHold.begin();
        try {
          // A write already on its way when the hold was taken (an auto-pay pass that had just
          // started, say) lands before the starting point, not under it. This also takes in what
          // another tab of the app wrote.
          await store.reloadIfChangedElsewhere().catch(() => false);
          // Baseline = local state the diff was computed against. If local
          // changes while the preview modal is open (an edit bumps version,
          // an autosave push bumps lastSyncedVersion), the diff is stale;
          // abort the apply rather than overwriting newer data with the
          // previewed snapshot. (Stops a lost-update.)
          const b = store.getState();
          const baseV = b.version;
          const baseSynced = b.settings.lastSyncedVersion;
          // Both actions below are computed from data as it was WHEN THE DIFF WAS TAKEN,
          // and the modal can sit open indefinitely. One guard, so the two paths cannot
          // come to disagree about what "stale" means.
          const assertFresh = (): void => {
            const now = store.getState();
            if (now.version !== baseV || now.settings.lastSyncedVersion !== baseSynced) {
              throw new Error(
                "Your data changed while this list was open, so nothing was loaded. Tap Pull latest again to see what it changes now.",
              );
            }
          };
          const remote = await sync.checkRemote();
          if (!remote) {
            setMsg({ text: "No snapshot in the folder yet.", tone: "info" });
            return;
          }
          // This review replaces one still open, whole: a merge dialog left open under it would
          // be a second review sharing one hold, and the new one's Not now would let go of it.
          setMergeError(undefined);
          setMergePlan(null);
          setPending({
            doc: remote.doc,
            version: remote.version,
            savedAt: remote.listing?.files.find((f) => f.id === remote.fileId)?.savedAt,
            diff: remote.diff,
            outstandingOthers: remote.outstandingOthers,
            hasLocalChanges: remote.hasLocalChanges,
            deletions: remote.deletions,
            rowsBack: remote.rowsBack,
            forgotten: remote.forgotten,
            apply: async () => {
              assertFresh();
              // `remote.base` is the real guard (persisted, revalidated in the write
              // lock); the in-memory check above is just a fast early exit.
              // Hand over the listing this diff was chosen from, so the post-write recount
              // has something to count even if its own re-listing fails.
              await sync.applyRemote(remote.doc, remote.fileId, remote.outstandingOthers, remote.base, {
                listing: remote.listing,
              });
            },
            // The merge is computed from live local data too, so the same guard applies.
            merge: async () => {
              assertFresh();
              const plan = await sync.previewMerge(remote.doc, remote.fileId);
              setMergeError(undefined);
              setMergePlan(plan); // the merge dialog opens: still the same review
            },
          });
          attempt.opened();
        } finally {
          attempt.done(); // nothing opened: let go (does nothing once the review is open)
        }
      }),
    [store, sync, reviewHold],
  );

  // Built once per staged snapshot, not on every render (it indexes every account/category/
  // person/holding on both sides).
  const display = useMemo(
    () => (pending ? makeDisplay(state, pending.doc) : undefined),
    [pending, state],
  );

  const makeBackup = useMakeBackup();
  const run = async (label: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ text: humanError(e), tone: "error", untilSignedIn: e instanceof SignInRequiredError, untilUnlocked: asksForPassword(e), reveal: true });
    } finally {
      setBusy(null);
    }
  };

  // Decode a picked backup → stage a diff to confirm. `passphrase` is supplied
  // for an encrypted file restored on a fresh browser (no open vault).
  const doRestore = (bytes: Uint8Array, passphrase?: string): Promise<void> =>
    run("restore", async () => {
      // Preview only — no vault change until the user confirms.
      let preview;
      try {
        preview = await sync.previewBackup(bytes, passphrase);
      } catch (e) {
        // An encrypted backup we couldn't open with the CURRENT vault — e.g. it
        // was encrypted under a different salt (an older backup from before a
        // vault change, or a different family folder). Rather than dead-ending,
        // offer to enter the FILE's own passphrase (previewBackup then derives the
        // key from the file's header KDF). Only fall back if we haven't already
        // tried a passphrase — otherwise it's a genuine wrong-passphrase/corrupt
        // failure that should surface. So should a file that opened and can't be used.
        if (isEncryptedFile(bytes) && !passphrase && !(e instanceof UnusableFileError)) {
          setRestoreBytes(bytes);
          return;
        }
        throw e;
      }
      const { doc, adopt } = preview;
      // The list and the restore are read and written against the same data (BUG-74).
      const { diff, restore } = await reviewRestore(store, doc, adopt);
      setPending({ doc, version: doc.version, diff, isRestore: true, apply: restore });
      setRestoreBytes(null);
    });

  const onPickedBackup = (bytes: Uint8Array): void => {
    // Encrypted file but no vault open → ask for the file's passphrase first.
    if (isEncryptedFile(bytes) && !sync.hasVault()) {
      setRestoreBytes(bytes);
      return;
    }
    void doRestore(bytes);
  };

  const lostHere = useLostHere();
  const driveCard = useRef<HTMLDivElement>(null);
  const restoreInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open === "drive") {
      driveCard.current?.scrollIntoView();
      driveCard.current?.focus({ preventScroll: true });
    } else if (open) {
      restoreInput.current?.focus(); // the question gives the focus back when it closes
      onPickedBackup(open);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each time it is asked for
  }, [open]);

  const drive = state.settings.drive ?? {};
  // Google's sign-in script is fetched once a client id is there, and never before: a device
  // that doesn't sync asks Google for nothing. The first Connect tap then finds it loaded, and a
  // browser only opens Google's window from a tap that doesn't first wait on a download.
  const hasClientId = Boolean(drive.clientId);
  useEffect(() => {
    if (hasClientId) preloadGoogleSignIn();
  }, [hasClientId]);
  const [switching, setSwitching] = useState(false);
  // Google signs the app out about every hour. Offered when the app has said so, and when an
  // account is remembered but has no token just now (someone who only uses Google for prices is
  // never told by sync). Not while locked: the banner asks for the unlock first.
  const offerReconnect = status.phase !== "locked" && (status.needsAuth === true || (drive.account !== undefined && !sync.signedIn()));
  // Called from the tap itself: Google's window only opens from one. A sign-in that doesn't work
  // is shown by the banner at the top of every screen (the controller records why), and a device
  // found behind goes straight to the review.
  const reconnect = (): void =>
    void run("reconnect", async () => {
      if ((await onReconnect()).kind === "review") openPullReview();
    });

  return (
    <div className="space-y-6">
      {lostHere && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          This browser lost the app's data. To bring it back, restore a backup file or connect your Google Drive folder, both on this page.
        </p>
      )}
      {msg && !(msg.untilSignedIn && sync.signedIn()) && (
        <div
          ref={msgRef}
          className={`scroll-mt-16 rounded-lg p-3 text-sm sm:scroll-mt-28 ${
            msg.tone === "error" ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-slate-700"
          }`}
        >
          {msg.text}
        </div>
      )}

      <Card>
        <SectionTitle>Display currency</SectionTitle>
        <div className="max-w-xs">
          <Select
            value={state.settings.displayCurrency}
            onChange={(v) => void store.saveSettings({ displayCurrency: v })}
            options={CURRENCY_CHOICES.map((c) => ({ value: c, label: c }))}
          />
        </div>
      </Card>

      <FxSection
        onRefresh={() =>
          run("fx", async () => {
            const table = await fetchUsdRates();
            await store.cacheFxRates(table);
          })
        }
        onUse={(code, rate) => void run("fx-use", () => store.acceptRate(code, rate))}
        busy={busy === "fx"}
        using={busy === "fx-use"}
      />

      <WalletTokensCard />

      <Card>
        <SectionTitle>Backup password</SectionTitle>
        <VaultSection />
      </Card>

      <Card>
        <SectionTitle info="Download backup saves your data in one file. Restore from file replaces the data on this device with the file's, after showing you what changes; the settings here stay. The file is checked first: one that is damaged, or was made by a newer version of the app, isn't restored, and nothing changes. An encrypted file opens on another device only with the password that was in use when it was downloaded, also after you changed the password here.">
          Backup &amp; restore
        </SectionTitle>
        <p className="mb-3 text-sm text-slate-500">
          {status.phase === "locked"
            ? state.lost
              ? "Encrypted with your password, which is asked for first."
              : "Locked. Unlock above to download an encrypted backup."
            : sync.hasVault()
              ? "Backups are encrypted with your password."
              : "Set a password above to encrypt backups (otherwise they're saved unprotected)."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={lostHere ? "ghost" : "primary"} // there is nothing to back up
            // Disabled while locked: a configured vault must be unlocked to encrypt
            // the backup — we never emit it as plaintext (exportBackup also refuses).
            // Once the stored data is gone nothing can be unlocked, and it asks for the password.
            disabled={status.phase === "locked" && !state.lost}
            onClick={() =>
              run("backup", async () => {
                try {
                  await makeBackup();
                } catch (e) {
                  if (!(e instanceof BackupNeedsPasswordError)) throw e;
                  setBackupAsks(e.message);
                }
              })
            }
          >
            Download backup
          </Button>
          <RestoreButton ref={restoreInput} onPicked={onPickedBackup} />
        </div>
      </Card>

      <ImportHistoryCard />
      <ImportDoublesCard />
      <CorrectionsCard />

      <div ref={driveCard} tabIndex={-1} className="scroll-mt-16 outline-none sm:scroll-mt-28">
      <Card>
        <SectionTitle info={SYNC_HELP.card}>Google Drive sync</SectionTitle>
        {!lostHere && <p className="mb-3 text-sm text-slate-500">
          Optional. The app works fully offline with no account — connect Drive only if you want a
          shared, multi-device copy.
        </p>}
        <div className="mb-2 flex items-center">
          {/* The header pill, verbatim — one reading, not a second one alongside it. This row
              used to pair a PHASE badge with raw `status.message` ("synced v4", "merged"), which
              could read green "Connected" beside an amber "Behind — 2 to load" in the header. */}
          <Badge tone={SYNC_TONE_COLOR[pill.tone]} title={pill.title}>
            {pill.label}
          </Badge>
          <InfoTip text={SYNC_HELP.status} label="Sync status" large />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="OAuth client ID" info={SYNC_HELP.clientId}>
            {/* Single-field patches: saveSettings deep-merges `drive`, so
                pasting client id then api key won't clobber each other. */}
            <DriveSetting
              stored={drive.clientId ?? ""}
              save={(v) => store.saveSettings({ drive: { clientId: v } })}
              placeholder="xxx.apps.googleusercontent.com"
            />
          </Field>
          <Field label="API key (for Picker)" info={SYNC_HELP.apiKey}>
            <DriveSetting
              stored={drive.apiKey ?? ""}
              save={(v) => store.saveSettings({ drive: { apiKey: v } })}
              placeholder="AIza…"
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            className="min-h-11"
            disabled={busy !== null}
            onClick={() =>
              run("connect", async () => {
                if (!drive.clientId) throw new Error("enter the OAuth client ID first");
                if (!drive.apiKey) throw new Error("enter the API key first");
                sync.configureDrive(drive.clientId);
                const folder = await sync.connectFolder(drive.apiKey);
                if (folder) setMsg({ text: `Connected folder: ${folder.name}`, tone: "info" });
              })
            }
          >
            {drive.folderId ? "Re-pick folder" : "Connect & pick folder"}
          </Button>
          {drive.folderName && <span className="text-xs text-slate-500">Folder: {drive.folderName}</span>}
        </div>
        {(drive.account || offerReconnect) && (
          <div className="mt-3 rounded-lg bg-slate-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 text-sm text-slate-700">
                {drive.account ? (
                  <>
                    Google account: <b className="break-all">{drive.account.email}</b>
                  </>
                ) : (
                  "Google is signed out."
                )}
              </span>
              {offerReconnect && (
                <Button className="min-h-11" disabled={busy !== null} onClick={reconnect}>
                  Reconnect Google
                </Button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {drive.account
                ? "Sync on this device only ever uses this account. Google signs the app out about every hour; Reconnect is one tap, and picking another account there by mistake is refused before anything syncs."
                : "Reconnect to carry on syncing. The account you connect is then remembered, so another one can't be used by mistake."}
            </p>
          </div>
        )}
        <p className="mt-2 text-xs text-slate-400">
          Connecting Drive also enables the <b>Google Finance</b> live-price source for stocks, ETFs
          and funds (it uses your own Sheet). For that, enable the <b>Google Sheets API</b> in the
          same Google Cloud project as the client ID above.
        </p>
        {drive.folderId &&
          status.phase !== "ready" &&
          status.phase !== "syncing" &&
          status.phase !== "error" && (
            <p className="mt-3 text-xs text-amber-700">
              Folder connected.{" "}
              {status.phase === "locked"
                ? "Unlock your vault above to enable sync."
                : "Set a password above to turn on encrypted sync. If this folder already has one, type it and choose “I already have one”."}
            </p>
          )}
        {/* Keep Sync/Pull available on "error" too, so a transient Drive failure
            leaves a retry path instead of bricking sync. */}
        {drive.folderId &&
          (status.phase === "ready" || status.phase === "syncing" || status.phase === "error") && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={busy !== null} onClick={() => run("sync", () => sync.syncNow())}>
              Sync now
            </Button>
            <Button className="min-h-11" variant="ghost" disabled={busy !== null} onClick={openPullReview}>
              Pull latest
            </Button>
          </div>
        )}
        {undoOffer && (
          <div className="mt-3 rounded-md border border-slate-200 p-3">
            <p className="flex items-center gap-1 text-sm font-medium text-slate-700">
              Last merge on this device: {formatDateTime(Date.parse(undoOffer.at))}
              <InfoTip text={SYNC_HELP.undo} label="Undo merge" />
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Undo puts this device back as it was just before that merge. It's offered until anything here
              changes, an automatic card payment included.
            </p>
            <Button className="mt-2 min-h-11" variant="ghost" disabled={busy !== null} onClick={() => setConfirmUndo(true)}>
              Undo merge
            </Button>
          </div>
        )}
        {/* The only way to change the account, and deliberately not a button: Reconnect is the
            everyday action, and this must not be reached for by mistake. */}
        {drive.account && (
          <button
            onClick={() => setSwitching(true)}
            className="mt-2 inline-flex min-h-11 items-center text-left text-xs text-slate-500 underline hover:text-slate-700"
          >
            Use a different Google account…
          </button>
        )}
      </Card>
      </div>

      <AppVersionCard />

      {switching && <AccountSwitchModal onClose={() => setSwitching(false)} onReview={openPullReview} />}

      {pending && (
        <DiffModal
          diff={pending.diff}
          savedAt={pending.savedAt}
          // Whether THIS device has edits it hasn't pushed. Decides whether replacing is a
          // safe fast-forward or would discard local work.
          hasLocalChanges={pending.hasLocalChanges ?? state.dirty}
          isRestore={pending.isRestore}
          // Resolve ids from BOTH sides: a category that exists only in the incoming snapshot
          // must still render as a name, not a UUID.
          display={display}
          outstandingOthers={pending.outstandingOthers ?? 0}
          deletions={pending.deletions}
          rowsBack={pending.rowsBack}
          forgotten={pending.forgotten}
          onCancel={() => {
            setPending(null);
            reviewHold.end();
          }}
          onConfirm={() => {
            const p = pending;
            setPending(null);
            // Loaded or refused, the review is over.
            void run("apply", () => p.apply().finally(() => reviewHold.end()));
          }}
          onMerge={
            pending.merge
              ? () => {
                  const p = pending;
                  setPending(null);
                  // On to the merge dialog, still the same review; if it can't open, the review is over.
                  void run("merge-preview", () =>
                    p.merge!().catch((e: unknown) => {
                      reviewHold.end();
                      throw e;
                    }),
                  );
                }
              : undefined
          }
        />
      )}

      {mergePlan && (
        <MergeModal
          plan={mergePlan.plan}
          outstandingOthers={mergePlan.outstandingOthers}
          ackUnavailable={mergePlan.ackBlocked === "unavailable"}
          busy={busy === "merge"}
          error={mergeError}
          figuresFor={figuresFor}
          countedFor={countedFor}
          twice={mergePlan.twice}
          onCancel={() => openMerge(null)}
          onConfirm={(choices, deletionChoices) => {
            const m = mergePlan;
            setMergeError(undefined);
            void run("merge", async () => {
              let publishable: boolean;
              let undoable: boolean;
              let paymentsRecorded: number;
              let recurringRecorded: number;
              let converted: number;
              const counted = countedFor?.(choices, deletionChoices);
              try {
                ({ publishable, undoable, paymentsRecorded, recurringRecorded, correctionsConverted: converted } = await sync.commitMerge(
                  m,
                  choices,
                  deletionChoices,
                ));
              } catch (e) {
                // Written, but not reloaded: the merge happened, so the dialog closes and the page
                // message says what to do. Anything else wrote nothing: say why in the dialog, where
                // Pull latest is behind the dialog, so the way there starts with Cancel.
                if (isWrittenButNotReloaded(e)) openMerge(null);
                else if (isStaleReview(e))
                  setMergeError(
                    "Your data changed while you were reviewing, so nothing was written. Tap Cancel, then Pull latest to merge again with the current data.",
                  );
                else setMergeError(humanError(e));
                throw e;
              }
              openMerge(null);
              const s = m.plan.summary;
              const theirsChosen = m.plan.conflicts.filter(
                (c) => (choices[conflictKey(c)] ?? c.suggestion) === "theirs",
              ).length;
              // Settled as the commit did: a record that a staying record points at was kept.
              const settled = settleDeletions(m.plan, choices, deletionChoices);
              const removed = m.plan.deletions.filter((d) => settled.choice[conflictKey(d)] === "delete").length;
              // State the OUTCOME in totals the user can verify against the app, and be
              // explicit about how each conflict went — a merge must never be a black box.
              setMsg({
                tone: "info",
                reveal: true,
                text:
                  `Merged: ${mergedCount(m.plan, deletionChoices, choices) + paymentsRecorded + recurringRecorded} items now, including ${s.onlyOther} added from the other device.` +
                  // Not in the counts the merge dialog showed: card auto-pay waited for the merge.
                  (paymentsRecorded > 0
                    ? ` It also recorded ${paymentsRecorded === 1 ? "1 card payment" : `${paymentsRecorded} card payments`} that had fallen due.`
                    : "") +
                  (recurringRecorded > 0
                    ? ` It also added ${recurringRecorded === 1 ? "1 recurring payment" : `${recurringRecorded} recurring payments`} that had fallen due.`
                    : "") +
                  // Nor were these: the combined data is converted, so the old ones in it are too (B28).
                  (converted > 0
                    ? ` It gave ${converted === 1 ? "1 balance correction" : `${converted} balance corrections`} still in the old form ${converted === 1 ? "its" : "their"} own type, like the others.`
                    : "") +
                  (counted?.lines.length ? ` ${counted.what}: ${counted.lines.slice(0, 5).map((line) => line()).join(" ")}${counted.lines.length > 5 ? ` And ${(counted.lines.length - 5).toLocaleString()} more.` : ""} ${counted.toDo}` : "") +
                  (s.conflicts > 0
                    ? ` ${s.conflicts} differed between the devices: you kept ${s.conflicts - theirsChosen} from this one and ${theirsChosen} from the other.`
                    : "") +
                  (s.deletions > 0
                    ? ` Of the ${s.deletions} record${s.deletions === 1 ? "" : "s"} one device had deleted, ${removed} ${removed === 1 ? "was" : "were"} removed and ${s.deletions - removed} kept.`
                    : " Nothing was deleted.") +
                  (publishable
                    ? " This device now sends the combined data to your other devices by itself, usually within a few seconds. If it can't, the sync status here says why."
                    : m.ackBlocked === "outstanding"
                      ? ` It's saved on this device, but ${m.outstandingOthers} other snapshot${m.outstandingOthers === 1 ? "" : "s"} also ${m.outstandingOthers === 1 ? "holds" : "hold"} changes this merge didn't include, so it can't be published yet. Tap Pull latest and merge again to bring ${m.outstandingOthers === 1 ? "that one" : "those"} in too.`
                      : " It's saved on this device. We couldn't check the shared folder just now, so this device will try to send it by itself once the folder can be reached. If it needs something from you first, the sync status here will say so.") +
                  // The merge dialog promised Undo merge; say so when this one has none.
                  (undoable
                    ? " Undo merge, in the Google Drive sync section, puts this device back as it was. It's offered until anything here changes, an automatic card payment or a recurring one included."
                    : " This merge can't be undone from the app."),
              });
            });
          }}
        />
      )}

      {confirmUndo && undoOffer && (
        <UndoMergeModal
          at={undoOffer.at}
          busy={busy === "undo"}
          onClose={() => setConfirmUndo(false)}
          onConfirm={() => {
            void run("undo", async () => {
              // The dialog stays up while the undo runs, and goes either way: an error is shown on
              // the page, where Pull latest is.
              try {
                await sync.undoMerge();
              } finally {
                setConfirmUndo(false);
              }
              setMsg({
                tone: "info",
                reveal: true,
                text: "Merge undone: this device's data is back as it was just before the merge, and nothing was recorded as deleted. The other device's changes are waiting under Pull latest, to merge or to load. Until you do one or the other, this device sends nothing to your other devices.",
              });
            });
          }}
        />
      )}

      {restoreBytes && (
        <PassphraseModal
          title="Restore encrypted backup"
          text={`This file is encrypted. Enter the password that was in use when it was downloaded. If you have changed your password since, that is the old one.${status.phase === "no-vault" ? "" : " The backup doesn't change this device's password."}`}
          label="Backup passphrase"
          action="Decrypt & restore"
          acting="Decrypting…"
          onClose={() => setRestoreBytes(null)}
          onSubmit={async (p) => {
            // Throws on a wrong passphrase → shown INSIDE the modal (not the page
            // banner behind it). On success, stage the diff and unmount the modal.
            const { doc, adopt } = await sync.previewBackup(restoreBytes, p);
            // The same review as doRestore, so the wording and the check match.
            const { diff, restore } = await reviewRestore(store, doc, adopt);
            const apply = async (): Promise<void> => {
              await restore();
              // The file's password was accepted, and a device that stays locked looks as it did before.
              if (sync.getStatus().phase === "locked")
                setMsg({
                  text: "The backup is restored. This device is still locked: unlock it with its own password.",
                  tone: "info",
                  untilUnlocked: true,
                  reveal: true,
                });
            };
            setPending({ doc, version: doc.version, diff, isRestore: true, apply });
            setRestoreBytes(null);
          }}
        />
      )}
      {backupAsks && <BackupPassword text={backupAsks} makeBackup={makeBackup} onClose={() => setBackupAsks(null)} />}
    </div>
  );
}

/** Which release of the app this device runs, when it was built, and a way to load a newer one
 *  that has come out while the app was open (the notice at the top offers the same). */
function AppVersionCard() {
  const ready = useReadyVersion();
  return (
    <Card>
      <SectionTitle info={VERSION_HELP}>App version</SectionTitle>
      <p className="text-sm text-slate-600">
        {APP_BUILT_AT === null ? "Development copy, not a release." : `${APP_VERSION_LABEL}, built ${formatDateTime(Date.parse(APP_BUILT_AT))}.`}
      </p>
      {ready !== null && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-slate-700">
          <span>Version {ready} is ready.</span>
          <Button onClick={reloadForNewVersion}>Reload</Button>
        </div>
      )}
    </Card>
  );
}

const VERSION_HELP =
  "The version of the app on this device, and when it was built. A new version usually reaches this device the next time the app is opened. An app left open looks for one when you come back to it (at most every ten minutes). When another version has taken over but this screen still runs the one before it (it was open, or the browser had kept a copy), a notice at the top offers Reload and Later, and the Reload stays here too. The app never reloads by itself, so an open form is never cleared without your tap. Each sync file records the version that wrote it.";

/** Asks before undoing the last merge (item B). */
function UndoMergeModal({ at, busy, onClose, onConfirm }: { at: string; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal title="Undo the merge?" onClose={onClose}>
      <div className="space-y-3 text-sm text-slate-600">
        <p>
          This device's data goes back to exactly how it was just before the merge on{" "}
          {formatDateTime(Date.parse(at))}. What the merge brought in is taken out on this device only, and
          nothing is recorded as deleted, so your other devices keep their records.
        </p>
        <p>
          The other device's changes then wait under <b>Pull latest</b>, to merge again or to load. Until you
          do one or the other, this device sends nothing to your other devices.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-11" variant="ghost" disabled={busy} onClick={onClose}>
            Not now
          </Button>
          <Button className="min-h-11" disabled={busy} onClick={onConfirm}>
            {busy ? "Undoing…" : "Undo merge"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PassphraseModal({
  title,
  text,
  label,
  action,
  acting,
  onClose,
  onSubmit,
}: {
  title: string;
  text: string;
  label: string;
  action: string;
  acting: string;
  onClose: () => void;
  onSubmit: (passphrase: string) => Promise<void>;
}) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    if (!pass || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onSubmit(pass); // on success the caller unmounts this modal (no need to reset busy)
    } catch (e) {
      setErr(humanError(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-slate-500">{text}</p>
        {err && <p className="text-sm text-red-600">{err}</p>}
        <TextInput value={pass} onChange={setPass} type="password" placeholder={label} ariaLabel={label} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button className="min-h-11" disabled={!pass || busy} onClick={() => void submit()}>
            {busy ? acting : action}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Makes a backup and hands it to the browser to save. */
function useMakeBackup(): (passphrase?: string) => Promise<void> {
  const { store, sync } = usePortfolio();
  return async (passphrase) => {
    downloadBackup(await sync.exportBackup(passphrase));
    store.backupMade();
  };
}

/** After a new password: the files from before need the old one on another device (BUG-30). Another tab or a
 *  sync can take the password out of use while this is open: then it says so, and offers no file for it. */
function NewBackupModal({ password, onClose }: { password: string; onClose: () => void }) {
  const { settings } = usePortfolio().state;
  const makeBackup = useMakeBackup();
  const onRecord = settings.vaultKeyring?.wrappedDEK.ciphertext;
  const [setHere] = useState(onRecord);
  const [refused, setRefused] = useState(false);
  const over = refused || onRecord !== setHere;
  const tooSoon = useTooSoon(false, over); // it comes up in place of the form, under the same finger
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const download = async (): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      await makeBackup(password);
      onClose();
    } catch (e) {
      if (e instanceof PasswordNotInUseError) setRefused(true);
      else setErr(failedText(e, "No backup was made"));
      setBusy(false);
    }
  };
  if (over)
    return (
      <Modal title="No backup was made" onClose={onClose} waits={tooSoon}>
        <div className="space-y-3 text-sm text-slate-600">
          <p>
            The password you just set isn't in use on this device any more. It was changed or reset somewhere else, or another folder was
            picked. So no backup was made with it.
          </p>
          <p>Check “Backup password” in Settings first, then tap Download backup there. Without a password on this device, that file isn't protected.</p>
          <div className="flex justify-end">
            <Button className="min-h-11" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </Modal>
    );
  return (
    <Modal title="New password set" onClose={onClose} waits={tooSoon}>
      <div className="space-y-3 text-sm text-slate-600">
        <p>Download a new backup now. It opens with the new password.</p>
        <p>
          Backup files you downloaded before don't change: on another device they open only with the password that was in use when they
          were downloaded. Keep that password for as long as you keep those files.
        </p>
        {err && <p className="text-red-600">{err}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            Not now
          </Button>
          <Button className="min-h-11" disabled={busy} onClick={() => void download()}>
            {busy ? "Encrypting…" : "Download backup"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** The password for a backup that can't be made without it (`BackupNeedsPasswordError`). */
function BackupPassword({ text, makeBackup, onClose }: { text: string; makeBackup: (passphrase: string) => Promise<void>; onClose: () => void }) {
  return (
    <PassphraseModal
      title="Download backup"
      text={text}
      label="Password"
      action="Download backup"
      acting="Encrypting…"
      onClose={onClose}
      onSubmit={async (p) => {
        await makeBackup(p);
        onClose();
      }}
    />
  );
}

/** Stays on every screen once the browser took the app's data away (BUG-140): what is on the screen
 *  can be the last copy, and a reload throws it away. */
export function LostDataNotice() {
  const { lost, backupMade } = usePortfolio().state;
  const makeBackup = useMakeBackup();
  const [asks, setAsks] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Until there is a file, the browser asks before the page is left (where it can: not on an iPhone).
  const atRisk = lost !== undefined && !backupMade;
  useEffect(() => {
    if (!atRisk) return;
    const ask = (e: BeforeUnloadEvent): void => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [atRisk]);
  if (!lost) return null;
  const download = (): void => {
    setFailed(null);
    makeBackup().catch((e: unknown) => (e instanceof BackupNeedsPasswordError ? setAsks(e.message) : setFailed(failedText(e, "No backup was made"))));
  };
  return (
    <div role="alert" className="border-t border-red-200 bg-red-50 text-red-800">
      <div className="mx-auto max-w-4xl space-y-2 px-4 py-2 text-xs">
        <p>
          {backupMade
            ? "Backup downloaded. Check that you have the file, then reload the app. If your data isn't there then, open the file in Settings with “Restore from file”. Is the app open in another tab too? Download a backup there as well first: that tab can hold newer changes."
            : `${LOST_DATA[lost]} This page still has it. Download a backup first, then reload the page.`}{" "}
          <InfoTip label="What the backup holds" text={LOST_DATA_HELP} large />
        </p>
        {failed && <p className="font-medium">{failed}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant={backupMade ? "ghost" : undefined} className="min-h-11" onClick={download}>
            {backupMade ? "Download again" : "Download backup"}
          </Button>
          {backupMade && <ReloadButton />}
        </div>
      </div>
      {/* On the page itself: in the header it would open under the tabs at the bottom. */}
      {asks && createPortal(<BackupPassword text={asks} makeBackup={makeBackup} onClose={() => setAsks(null)} />, document.body)}
    </div>
  );
}

/** It comes up beside the button that made the backup, partly where that one was. */
function ReloadButton() {
  return (
    <Button className="min-h-11" disabled={useTooSoon()} onClick={() => window.location.reload()}>
      Reload
    </Button>
  );
}

const LOST_DATA_HELP =
  "This happens when the site's data is cleared in the browser's settings, when the device runs out of room, or when the browser stops answering. Nothing can be saved in this page any more. The backup holds everything that was saved: accounts, entries, people, categories and investments. As in every backup, this device's settings (currency, Google Drive, exchange rates you typed) aren't in it, nor is the way to undo earlier imports.";

/** In place of every other screen when the app starts empty and didn't empty itself (BUG-150). The ways
 *  back lead to this one, which does the work. */
export function LostHereScreen({ inDrive, onFile, onDrive }: { inDrive: boolean; onFile: (bytes: Uint8Array) => void; onDrive: () => void }) {
  const ways = [
    <div key="drive" className="space-y-2">
      <p>
        {inDrive
          ? "This device was connected to Google Drive. Connect that folder again and type its password, and your data is back as it was last synced. You need the client ID and the API key again: another device that syncs shows them in Settings."
          : "If your data is in a Google Drive folder, connect that folder here."}
      </p>
      <Button variant={inDrive ? "primary" : "ghost"} className="min-h-11" onClick={onDrive}>
        Connect Google Drive
      </Button>
    </div>,
    <div key="file" className="space-y-2">
      <p>If you have a backup file, open it. It brings back everything up to the day it was made.</p>
      <RestoreButton onPicked={onFile} className="inline-flex min-h-11 items-center" />
    </div>,
  ];
  return (
    <Card>
      <SectionTitle>This browser lost the app's data</SectionTitle>
      <div className="space-y-5 text-sm text-slate-600">
        <p>What you had in the app isn't on this device any more. A browser can lose it, for example after a crash or when the device runs out of room. Bring it back before you add anything new.</p>
        {inDrive ? ways : ways.reverse()}
        <p>Neither of them? If the app is still open with your data in another tab or on another device, download a backup there, in Settings, and open it here.</p>
        <div className="space-y-2 border-t border-slate-100 pt-4">
          <p>Or start with an empty app. What is in Google Drive and in backup files stays as it is.</p>
          <Button
            variant="ghost"
            className="min-h-11"
            onClick={() => {
              startNew();
              document.querySelector("h1")?.focus({ preventScroll: true }); // this screen goes, with the focus in it
            }}
          >
            Start new
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** Set a new password. Two modes:
 *  - "change" (unlocked): re-wraps the SAME data key, so every synced snapshot stays
 *    readable: nothing is re-encrypted or orphaned. A backup file carries the key wrapped
 *    with the password of its day, so without the key it opens only with that one.
 *  - "reset" (locked / forgotten): if this device still holds the key it's the same
 *    non-destructive re-wrap; if not, the vault is re-created from this device's
 *    local data and the files in Drive from before can no longer be opened. */
function PasswordChangeModal({
  mode,
  onClose,
  onSubmit,
}: {
  mode: "change" | "reset";
  onClose: () => void;
  onSubmit: (newPassphrase: string) => Promise<void>;
}) {
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ok = pass.length > 0 && pass === confirm;
  const submit = async (): Promise<void> => {
    if (!ok || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onSubmit(pass);
      onClose();
    } catch (e) {
      setErr(humanError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={mode === "change" ? "Change password" : "Reset password"} onClose={onClose}>
      <div className="space-y-3">
        {mode === "change" ? (
          <>
            <p className="text-sm text-slate-600">
              Choose a new password for your encrypted backups &amp; Google Drive sync. Your synced
              data stays readable, and your other devices will need the new password the next time they
              unlock.
            </p>
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
              Backup files you already have keep their old password: on another device they open only
              with the one that was in use when they were downloaded. The app offers you a new backup
              right after this.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Set a new password without the old one. If this device still holds the key, your synced
              data stays readable. If not, sync starts again from the data on this device.
            </p>
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
              ⚠️ If any other device still has this open, use <b>Change password</b> there instead: it
              keeps all your synced data readable. Reset only if no device has it: the files in Google
              Drive from before can then no longer be opened (your data inside this app is not lost).
            </p>
            <p className="text-xs text-slate-500">
              Either way, a backup file from before opens on another device only with the password that was
              in use when it was downloaded. The app offers you a new backup right after this.
            </p>
          </>
        )}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <Field label="New password">
          <TextInput value={pass} onChange={setPass} type="password" placeholder="New password" />
        </Field>
        <Field label="Confirm new password">
          <TextInput value={confirm} onChange={setConfirm} type="password" placeholder="Re-enter it" />
        </Field>
        {confirm.length > 0 && pass !== confirm && (
          <p className="text-xs text-red-600">Passwords don't match.</p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ok || busy} onClick={() => void submit()}>
            {busy ? "Setting…" : mode === "change" ? "Change password" : "Reset password"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** A sync setting saved as it is typed. The text stays as typed until it is stored, and when that
 *  fails, with the reason under it. Leaving the field then tries once more. */
function DriveSetting({ stored, save, placeholder }: { stored: string; save: (v: string) => Promise<void>; placeholder: string }) {
  const [typed, setTyped] = useState<string | null>(null); // null: what is stored
  const [failed, setFailed] = useState<string | null>(null);
  const last = useRef(0);
  const change = (v: string): void => {
    const mine = ++last.current;
    setTyped(v);
    save(v).then(
      () => {
        if (mine !== last.current) return;
        setTyped(null);
        setFailed(null);
      },
      (e: unknown) => {
        if (mine === last.current) setFailed(failedText(e));
      },
    );
  };
  return (
    <div onBlur={() => failed !== null && typed !== null && change(typed)}>
      <TextInput value={typed ?? stored} onChange={change} placeholder={placeholder} />
      <SaveError text={failed} />
    </div>
  );
}

const FX_HELP = `How much of each currency one US dollar is. The app uses these rates to add up what you have in different currencies, for example in net worth. Income and expenses count at the rate of their own day, so a rate you type here counts for them only since the day the app last got new ones. New ones come when you open the app, at most once an hour, and with Refresh rates. If the service leaves a currency out, or its rate is more than ${TOO_FAR} times off the last one, the last good rate stays in use. This card then says from which day it is, and lets you take the new one. The Dashboard shows a note when your totals use such a rate. The rates here are for this device only.`;

/** One exchange rate. What is typed is used, instead of the rate from the internet, once the field
 *  is left or Enter is pressed: on every key, "83.5" would be 8 and then 83 on the way, in every
 *  figure (BUG-57). Text that isn't a number, or a rate that can't be saved, stays in the field
 *  with the reason, and the rate in use stays as it was (BUG-27). A field that goes away with the
 *  screen is left too, though a phone doesn't say so. */
function FxRateField({ code, own, online }: { code: string; own: number | undefined; online: number | undefined }) {
  const { store } = usePortfolio();
  const [typed, setTyped] = useState<string | null>(null); // null: the rate in use
  const [problem, setProblem] = useState<string | null>(null);
  const last = useRef(0);
  const saving = useRef<string | null>(null); // the text whose rate is being saved
  const used = String(own ?? online ?? "");
  const apply = (): void => {
    if (typed === null || typed === saving.current || unreadable(typed)) return;
    if (typed.trim() === used) {
      setProblem(null);
      return setTyped(null);
    }
    const rate = readNumber(typed);
    if (rate !== null && !(rate > 0)) return setProblem("Type a rate above 0, or empty the field for the online rate");
    const mine = ++last.current;
    saving.current = typed;
    store.setFxOverride(code, rate).then(
      () => {
        if (mine !== last.current) return;
        saving.current = null;
        setTyped(null);
        setProblem(null);
      },
      (e: unknown) => {
        if (!here.current) return reportFailedWrite(e, `The ${code} rate wasn't saved`);
        if (mine !== last.current) return;
        saving.current = null;
        setProblem(failedText(e));
      },
    );
  };
  const here = useRef(true);
  const leave = useRef(apply);
  useEffect(() => {
    leave.current = apply;
  });
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      leave.current();
    };
  }, []);
  return (
    <div
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) apply();
      }}
    >
      <Field label={`${code} per USD`} error={problem ?? undefined} hint={own !== undefined ? "Your rate" : undefined}>
        <NumberInput
          value={typed ?? used}
          onChange={(v) => {
            last.current++; // a save still running no longer puts its rate in the field
            saving.current = null;
            setTyped(v);
            setProblem(null);
          }}
          onBlur={apply}
          placeholder="auto"
        />
      </Field>
    </div>
  );
}

/** The currencies that the last answer had no rate for, or one that can't be right (BUG-147): which rate
 *  counts instead, from when it is, and the way to take the new one. */
function KeptRates({ kept, own, onUse, off }: { kept: ShownKeptRate[]; own: Record<string, number>; onUse: (code: string, rate: number) => void; off: boolean }) {
  // Taking one moves the next one's button under the finger.
  const tooSoon = useTooSoon(false, kept.map((k) => `${k.code} ${k.refused}`).join());
  const refused = kept.some((k) => k.refused !== undefined);
  const missing = kept.some((k) => k.refused === undefined);
  return (
    <div role="group" aria-label="Rates that weren't updated" className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
      <p className="font-medium">{kept.length === 1 ? "This rate wasn't updated. The last good one stays:" : "These rates weren't updated. The last good ones stay:"}</p>
      <ul className="divide-y divide-amber-100">
        {kept.map((k) => (
          <li key={k.code} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium">{k.code}</span>: {k.rate} per USD, from {formatDate(k.since)}.{" "}
              {k.refused !== undefined ? `The online service now says ${k.refused}.` : "The service's last answer had no usable rate for it."}
              {k.code in own && ` Your own rate, ${own[k.code]}, counts until you empty its field.`}
            </span>
            {k.refused !== undefined && (
              <Button variant="ghost" className="min-h-11 shrink-0" label={`Use ${k.refused} for ${k.code}`} disabled={off || tooSoon} onClick={() => onUse(k.code, k.refused!)}>
                Use {k.refused}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {refused && (
        <p className="mt-1 text-xs">
          A new rate more than {TOO_FAR} times off the last one is usually a mistake of the service. It can be right, when a country
          resets its currency or when the last rate was the mistake. Look it up somewhere else, such as at your bank. If it is right, tap
          Use: from then on it counts for all you have in that currency, and for income and expenses from today on.
        </p>
      )}
      {missing && <p className="mt-1 text-xs">The app asks again by itself, about once an hour while it is open. Refresh rates asks now.</p>}
    </div>
  );
}

interface FxSectionProps {
  onRefresh: () => void;
  onUse: (code: string, rate: number) => void;
  busy: boolean;
  using: boolean;
}

function FxSection({ onRefresh, onUse, busy, using }: FxSectionProps) {
  const { state } = usePortfolio();
  const overrides = state.settings.fxOverrides;
  const kept = useMemo(() => keptRates(state), [state]);
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <SectionTitle info={FX_HELP}>Exchange rates</SectionTitle>
        <Button variant="ghost" onClick={onRefresh} disabled={busy}>
          {busy ? "Refreshing…" : "Refresh rates"}
        </Button>
      </div>
      <p className="mb-3 text-xs text-slate-400">
        Anchored to USD. Last updated:{" "}
        {state.settings.fxUpdatedAt ? formatDate(state.settings.fxUpdatedAt) : "never"}. A rate you type is used instead of the
        online one once you leave the field. Empty the field to go back to the online rate.
      </p>
      {kept.length > 0 && <KeptRates kept={kept} own={overrides} onUse={onUse} off={busy || using} />}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {CURRENCY_CHOICES.filter((c) => c !== "USD").map((c) => (
          <FxRateField key={c} code={c} own={overrides[c]} online={state.fx.rates[c]} />
        ))}
      </div>
    </Card>
  );
}

/** The tokens every wallet is checked for: the built-in lists plus the user's own, per chain.
 *  Each part only shows once there is a wallet of that kind to check, or a token already added. */
function WalletTokensCard() {
  const { state } = usePortfolio();
  const readers = walletAccounts(state.accounts, state.holdings);
  const solana = readers.some((a) => a.wallet?.chain === "solana") || (state.settings.solanaTokens ?? []).length > 0;
  const evm = readers.some((a) => a.wallet?.chain === "evm") || (state.settings.evmTokens ?? []).length > 0;
  if (!solana && !evm) return null;
  return (
    <Card>
      <SectionTitle>Wallet tokens</SectionTitle>
      <p className="mb-3 text-xs text-slate-500">
        Every wallet you've added to an account is checked for these tokens on Refresh prices. A token found with a
        balance gets its own holding. Lending positions (Jupiter Lend, Kamino, Aave) are found without adding anything
        here. These lists stay on this device; a token that already has a holding keeps updating on every device.
      </p>
      {solana && <SolanaTokens />}
      {evm && <EvmTokens />}
    </Card>
  );
}

function TokenList({ items, onRemove }: { items: { key: string; symbol: string; detail: string }[]; onRemove: (key: string) => void }) {
  if (items.length === 0) return null;
  return (
    <ul className="mb-3 space-y-1">
      {items.map((t) => (
        <li key={t.key} className="flex items-center justify-between gap-2 text-sm">
          <span className="min-w-0 truncate">
            <span className="font-medium text-slate-700">{t.symbol}</span> <span className="text-xs text-slate-400">{t.detail}</span>
          </span>
          <button className="shrink-0 text-xs text-red-600 hover:underline" onClick={() => onRemove(t.key)}>
            remove
          </button>
        </li>
      ))}
    </ul>
  );
}

function SolanaTokens() {
  const { state, store } = usePortfolio();
  const custom = state.settings.solanaTokens ?? [];
  const [mint, setMint] = useState("");
  const [symbol, setSymbol] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const add = async (): Promise<void> => {
    const m = mint.trim();
    const sym = symbol.trim();
    setErr(null);
    if (!isSolanaAddress(m)) return setErr("That isn't a token address. Copy the token's mint address from a block explorer or Jupiter.");
    if (!sym) return setErr("Give the token a short name, like JUP, so its holding is easy to spot.");
    if (trackedSolanaTokens(custom, state.holdings).some((t) => t.mint === m)) return setErr("That token is already checked.");
    setBusy(true);
    try {
      const info = await lookupMint(m);
      if (!info) return setErr("No token found at that address. Check you copied the token's mint address, not a wallet.");
      // Worked out from the STORED list: another tab's change made meanwhile is kept.
      await store.saveSettings((stored) => {
        const now = stored.solanaTokens ?? [];
        return now.some((t) => t.mint === m) ? {} : { solanaTokens: [...now, { mint: m, symbol: sym, ...(info.program ? { program: info.program } : {}) }] };
      });
      setMint("");
      setSymbol("");
    } catch (e) {
      setErr(isFailedWrite(e) ? failedText(e, "The token wasn't added") : "Couldn't reach the Solana network to check the token. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };
  const remove = (m: string): void => {
    setErr(null);
    store
      .saveSettings((stored) => ({ solanaTokens: (stored.solanaTokens ?? []).filter((t) => t.mint !== m) }))
      .catch((e: unknown) => setErr(failedText(e, "The token wasn't removed")));
  };

  return (
    <div className="mb-4">
      <h4 className="mb-1 text-sm font-medium text-slate-700">Solana</h4>
      <p className="mb-2 text-xs text-slate-500">
        <span className="font-medium text-slate-600">Built in:</span> {DEFAULT_SOLANA_TOKENS.map((t) => t.symbol).join(", ")}
      </p>
      {/* A token the user added that is built in now is checked once either way: listing it again
          below would read as a second, different token. */}
      <TokenList
        items={custom
          .filter((t) => !DEFAULT_SOLANA_TOKENS.some((d) => d.mint === t.mint))
          .map((t) => ({ key: t.mint, symbol: t.symbol, detail: t.mint }))}
        onRemove={remove}
      />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
        <Field label="Add a token: its mint address" hint="The token's own address (on Solscan or Jupiter it's called the mint or token address).">
          <TextInput value={mint} onChange={setMint} placeholder="Token mint address" />
        </Field>
        <Field label="Short name" hint="How the token is named in its holdings.">
          <TextInput value={symbol} onChange={setSymbol} placeholder="e.g. JUP" />
        </Field>
        <Button onClick={() => void add()} disabled={busy || !mint.trim()}>
          {busy ? "Checking…" : "Add"}
        </Button>
      </div>
      {err && <p className="mt-2 text-xs text-red-600" role="alert">{err}</p>}
    </div>
  );
}

function EvmTokens() {
  const { state, store } = usePortfolio();
  const custom = state.settings.evmTokens ?? [];
  const [chain, setChain] = useState<EvmChain>("base");
  const [address, setAddress] = useState("");
  const [symbol, setSymbol] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const add = async (): Promise<void> => {
    const a = address.trim().toLowerCase();
    setErr(null);
    if (!isEvmAddress(a)) return setErr("That isn't a token address. Copy the token's contract address (0x then 40 characters) from a block explorer.");
    if (trackedEvmTokens(custom, state.holdings).some((t) => evmTokenKey(t) === evmTokenKey({ chain, address: a }))) return setErr("That token is already checked.");
    setBusy(true);
    try {
      const info = await lookupEvmToken(chain, a);
      if (!info) return setErr(`No token found at that address on ${EVM_CHAIN_LABEL[chain]}. Check the network, and that you copied the token's contract address, not a wallet.`);
      const sym = symbol.trim() || info.symbol?.trim() || "";
      if (!sym) return setErr("The token doesn't give a name of its own. Give it a short one, so its holding is easy to spot.");
      await store.saveSettings((stored) => {
        const now = stored.evmTokens ?? [];
        return now.some((t) => evmTokenKey(t) === evmTokenKey({ chain, address: a }))
          ? {}
          : { evmTokens: [...now, { chain, address: a, symbol: sym, decimals: info.decimals }] };
      });
      setAddress("");
      setSymbol("");
    } catch (e) {
      setErr(isFailedWrite(e) ? failedText(e, "The token wasn't added") : `Couldn't reach ${EVM_CHAIN_LABEL[chain]} to check the token. Try again in a moment.`);
    } finally {
      setBusy(false);
    }
  };
  const remove = (key: string): void => {
    setErr(null);
    store
      .saveSettings((stored) => ({ evmTokens: (stored.evmTokens ?? []).filter((t) => evmTokenKey(t) !== key) }))
      .catch((e: unknown) => setErr(failedText(e, "The token wasn't removed")));
  };

  return (
    <div>
      <h4 className="mb-1 text-sm font-medium text-slate-700">{EVM_CHAINS_TEXT}</h4>
      {EVM_CHAINS.map((c) => (
        <p key={c} className="mb-1 text-xs text-slate-500">
          <span className="font-medium text-slate-600">Built in on {EVM_CHAIN_LABEL[c]}:</span>{" "}
          {DEFAULT_EVM_TOKENS.filter((t) => t.chain === c).map((t) => t.symbol).join(", ")}
        </p>
      ))}
      <div className="mb-2" />
      <TokenList
        items={custom
          .filter((t) => !DEFAULT_EVM_TOKENS.some((d) => evmTokenKey(d) === evmTokenKey(t)))
          .map((t) => ({ key: evmTokenKey(t), symbol: t.symbol, detail: `${EVM_CHAIN_LABEL[t.chain] ?? t.chain} · ${t.address}` }))}
        onRemove={remove}
      />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[9rem_1fr_7rem_auto] sm:items-end">
        <Field label="Network" hint="Where the token lives.">
          <Select value={chain} onChange={(v) => setChain(v as EvmChain)} options={EVM_CHAINS.map((c) => ({ value: c, label: EVM_CHAIN_LABEL[c] }))} />
        </Field>
        <Field label="Add a token: its contract address" hint={`The token's own address, from a block explorer (${EVM_CHAINS.map((c) => EVM_EXPLORER[c]).join(", ")}).`}>
          <TextInput value={address} onChange={setAddress} placeholder="0x..." />
        </Field>
        <Field label="Short name" hint="Optional: the token's own name is used otherwise.">
          <TextInput value={symbol} onChange={setSymbol} placeholder="e.g. PEPE" />
        </Field>
        <Button onClick={() => void add()} disabled={busy || !address.trim()}>
          {busy ? "Checking…" : "Add"}
        </Button>
      </div>
      {err && <p className="mt-2 text-xs text-red-600" role="alert">{err}</p>}
    </div>
  );
}

/** The card, and over it the dialogs for a new password. Those stand apart from what the card shows: a
 *  password step can change that halfway, and an open dialog has to stay as it is, with its error. */
function VaultSection() {
  const { sync } = usePortfolio();
  // "change" = re-key while unlocked (keeps everything); "reset" = forgotten-password
  // path from the locked screen.
  const [pwModal, setPwModal] = useState<"change" | "reset" | null>(null);
  /** The password that was just set, while a new backup is offered. */
  const [justSet, setJustSet] = useState<string | null>(null);
  const [set, setSet] = useState(0);
  return (
    <>
      <VaultCard onNewPassword={setPwModal} set={set} />
      {/* "change" re-wraps the same data key (nothing orphaned); "reset" is the forgotten-password
          path (non-destructive if the key is still held, else fresh). */}
      {pwModal && (
        <PasswordChangeModal
          mode={pwModal}
          onClose={() => setPwModal(null)}
          onSubmit={async (p) => {
            await (pwModal === "change" ? sync.changePassword(p) : sync.resetPassword(p));
            setSet((n) => n + 1);
            setJustSet(p);
          }}
        />
      )}
      {!pwModal && justSet !== null && <NewBackupModal password={justSet} onClose={() => setJustSet(null)} />}
    </>
  );
}

/** `set`: how often a new password was set over this card. */
function VaultCard({ onNewPassword, set }: { onNewPassword: (how: "change" | "reset") => void; set: number }) {
  const { state, sync } = usePortfolio();
  const status = useSyncStatus();
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // "Join existing" only makes sense when a shared Drive folder is connected —
  // that's the only place an already-created password could exist to unlock.
  const folder = state.settings.drive?.folderId;
  const hasFolder = Boolean(folder);
  // What was refused was about the folder it was tried on.
  const [triedOn, setTriedOn] = useState(folder);
  if (folder !== triedOn) {
    setTriedOn(folder);
    setErr(null);
  }
  // …and in the box it was typed into, which another tab's password can take away: what comes after that stays.
  const open = status.phase !== "locked" && status.phase !== "no-vault";
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setErr(null);
    setPass("");
  }
  // What was typed here before, and refused, is over.
  const [setBefore, setSetBefore] = useState(set);
  if (set !== setBefore) {
    setSetBefore(set);
    setErr(null);
    setPass("");
  }

  const act = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setPass("");
    } catch (e) {
      // Show just the message (no techy "Error:" prefix) for end users.
      setErr(humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const forgotEl = (
    <button
      onClick={() => onNewPassword("reset")}
      className="text-left text-xs text-slate-500 underline hover:text-slate-700"
    >
      Forgot your password? Reset it.
    </button>
  );

  // Shared, plain-language explanation of what the password does.
  const lifecycle = (
    <div className="space-y-1 text-xs text-slate-500">
      <p>
        Add a password so your backups and the copy synced to Google Drive are encrypted — only
        someone with this password can open them. We never store it or send it anywhere.
      </p>
      <p>
        You set it <b>once</b>. It then stays open on this device, even after you refresh or reopen
        the tab. You can <b>require the password again</b> here at any time (e.g. on a shared
        computer) — your data stays safe, and you reopen it by typing the same password.
      </p>
      <p className="text-amber-700">
        ⚠️ Forgot it? While it's open on this device you can change it here without the old one, and
        your synced data stays readable. Then download a new backup: on another device, an older file
        still needs the password it was downloaded with. If it's locked on every device and no one
        remembers it, only the encrypted Drive/backup copies can't be opened. Your data inside this app
        stays.
      </p>
    </div>
  );

  // LOCKED: a password is already set, but it's closed on this device. The only
  // action that makes sense is to re-type the SAME password — not make a new one.
  if (status.phase === "locked") {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-700">
          🔒 Locked on this device. Type the password to open your encrypted backups & sync.
        </p>
        {lifecycle}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex gap-2">
          <div className="flex-1">
            <TextInput value={pass} onChange={setPass} type="password" placeholder="Password" />
          </div>
          <Button disabled={!pass || busy} onClick={() => void act(() => sync.unlock(pass))}>
            Unlock
          </Button>
        </div>
        <p className="text-xs text-slate-400">
          The password is never stored, so the app can only try the one you type.
          {hasFolder && " If it was changed or reset on another device, type the new one, or the old one while Google Drive can't be reached."}
        </p>
        {forgotEl}
      </div>
    );
  }

  // NO PASSWORD YET: turn it on. Only offer "I already have one" when a shared
  // folder is connected (otherwise there's nothing to unlock and it just errors).
  if (status.phase === "no-vault") {
    return (
      <div className="space-y-3">
        {lifecycle}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex flex-wrap gap-2">
          <div className="min-w-0 flex-1 basis-full sm:basis-0">
            <TextInput value={pass} onChange={setPass} type="password" placeholder="Choose a password" />
          </div>
          <Button disabled={!pass || busy} onClick={() => void act(() => sync.setupVault(pass))}>
            Turn on protection
          </Button>
          {hasFolder && (
            <Button
              variant="ghost"
              disabled={!pass || busy}
              onClick={() => void act(() => sync.unlock(pass))}
            >
              I already have one
            </Button>
          )}
        </div>
        <p className="text-xs text-slate-400">
          {hasFolder
            ? "First time? Choose a password to turn on protection. Already set one on this shared Google Drive folder (e.g. on another device)? Type it and choose “I already have one.”"
            : "First time? Choose a password to turn on protection for your backups."}
        </p>
        {/* A reset that was cut short ends here, with a folder that still has the forgotten password. */}
        {hasFolder && forgotEl}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-green-700">
          Protected — your backups and Google Drive sync are encrypted.
        </span>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => onNewPassword("change")}>
            Change password
          </Button>
          <Button variant="ghost" onClick={() => void sync.lock()}>
            Require password again
          </Button>
        </div>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <p className="text-xs text-slate-400">
        “Require password again” removes the password from this device until you type it again here
        (nothing is deleted). “Change password” sets a new one: your synced data stays readable, and
        backup files from before keep the old one.
      </p>
      {lifecycle}
    </div>
  );
}

function RestoreButton({ onPicked, className = "", ref }: { onPicked: (bytes: Uint8Array) => void; className?: string; ref?: Ref<HTMLInputElement> }) {
  return (
    <label className={`relative cursor-pointer rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700 outline-blue-600 hover:bg-slate-200 has-focus-visible:outline-2 ${className}`}>
      Restore from file
      <input
        ref={ref}
        type="file"
        accept=".pfdb,application/json"
        className="sr-only" // not `hidden`: the keyboard couldn't reach it
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const buf = await file.arrayBuffer();
          onPicked(new Uint8Array(buf));
          e.target.value = "";
        }}
      />
    </label>
  );
}

function downloadBackup(bytes: Uint8Array): void {
  const blob = new Blob([bytes as BlobPart], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `portfolio-${todayIso()}.pfdb`;
  a.click();
  URL.revokeObjectURL(url);
}

/** What Convert has done, or is doing (`CorrectionsCard`). */
type ConvertStep =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "behind"; devices: DeviceBehind[] }
  | { kind: "unchecked"; why: string }
  | { kind: "converting" }
  | { kind: "done"; count: number }
  | { kind: "failed"; why: string };

/** Converting balance corrections to their own type (B28). Shown while some are still in the
 *  old form and the data isn't converted; after that `CorrectionConverter` converts any that
 *  arrive. Converting first checks that every device syncing with the folder runs a version that
 *  reads the new type, and names any that doesn't. */
function CorrectionsCard() {
  const { state, store, sync } = usePortfolio();
  const old = useMemo(
    () => oldCorrections(state.transactions, correctionContext(state.accounts, state.holdingEvents)).length,
    [state.transactions, state.accounts, state.holdingEvents],
  );
  const converted = useMemo(() => correctionsConverted(state.transactions), [state.transactions]);
  const [step, setStep] = useState<ConvertStep>({ kind: "idle" });
  const hasFolder = Boolean(state.settings.drive?.folderId);
  // "Converted" stands only while the data is: restoring a backup from before brings the old form
  // back, and the offer with it.
  const done = step.kind === "done" && converted ? step : null;
  if (!done && (converted || old === 0)) return null;

  const convert = async (): Promise<void> => {
    setStep({ kind: "converting" });
    try {
      setStep({ kind: "done", count: await store.convertCorrections() });
    } catch (e) {
      setStep({ kind: "failed", why: humanError(e) });
    }
  };
  const check = async (): Promise<void> => {
    setStep({ kind: "checking" });
    let devices: DeviceBehind[] | null;
    try {
      devices = await sync.devicesBefore(CORRECTIONS_FROM);
    } catch (e) {
      setStep({ kind: "unchecked", why: humanError(e) });
      return;
    }
    if (devices && devices.length > 0) setStep({ kind: "behind", devices });
    else await convert();
  };
  const anyway = (): void => {
    if (
      window.confirm(
        `Convert anyway? Until it updates, a device on a version before v${CORRECTIONS_FROM} shows each correction as money leaving its account, and saving a correction from its edit form there turns one that lowers a balance into one that raises it.`,
      )
    )
      void convert();
  };
  const busy = step.kind === "checking" || step.kind === "converting";
  const plural = old === 1 ? "correction is" : "corrections are";

  return (
    <Card>
      <SectionTitle info={CORRECTIONS_HELP}>Balance corrections</SectionTitle>
      {done ? (
        <p className="text-sm text-slate-600">
          Converted {done.count} {done.count === 1 ? "correction" : "corrections"}. Correct balance now records them as their own type.
        </p>
      ) : (
        <div className="space-y-3 text-sm text-slate-600">
          <p>
            {old} balance {plural} stored as income or expenses kept out of reports, the way money lent in cash is. Convert{" "}
            {old === 1 ? "it" : "them"} to give corrections their own type, which the Type filter on Transactions can show or hide.
            Every balance and report stays the same.
          </p>
          {hasFolder && (
            <p>
              Copies of the app before v{CORRECTIONS_FROM} count a converted correction as money leaving, so the app first checks
              that every device syncing with your folder runs v{CORRECTIONS_FROM} or later.
            </p>
          )}
          {step.kind === "behind" && (
            <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
              <p>
                {step.devices.length === 1 ? "This device last synced" : "These devices last synced"} from a version before v
                {CORRECTIONS_FROM}:
              </p>
              <ul className="mt-1 list-disc pl-5">
                {step.devices.map((d, i) => {
                  // The time is a file property anyone with the folder can edit: shown only when it reads as one.
                  const when = savedAtText(d.savedAt);
                  return (
                    <li key={i}>
                      {d.author || "A device"}, {when ? `on ${when}` : "at a time that can't be read"}, {versionWords(d.appVersion)}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-1">
                Open the app on each and tap Reload when it offers the new version. A device writes to your folder only when
                something changed on it, so then change anything there (a note on an entry, say) and let it sync. Then check again.
                A device you no longer use stays listed: convert anyway once the others are updated.
              </p>
            </div>
          )}
          {step.kind === "unchecked" && (
            <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
              <p>Couldn't check your other devices: {step.why}</p>
              <p className="mt-1">Check again, or convert anyway if each of them runs v{CORRECTIONS_FROM} or later.</p>
            </div>
          )}
          {step.kind === "failed" && <p className="rounded-md bg-red-50 px-3 py-2 text-red-700">Nothing was converted: {step.why}</p>}
          <div className="flex flex-wrap gap-3">
            {step.kind === "behind" || step.kind === "unchecked" ? (
              <>
                <Button className="min-h-11" disabled={busy} onClick={() => void check()}>
                  Check again
                </Button>
                <Button variant="ghost" className="min-h-11" disabled={busy} onClick={anyway}>
                  Convert anyway
                </Button>
              </>
            ) : (
              <Button className="min-h-11" disabled={busy} onClick={() => void (hasFolder ? check() : convert())}>
                {step.kind === "checking" ? "Checking your devices…" : step.kind === "converting" ? "Converting…" : `Convert ${old}`}
              </Button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

const CORRECTIONS_HELP =
  "Correct balance records the difference between the app's balance and the bank's as one entry. Until the data is converted, that entry is income or an expense kept out of reports, the same shape as money lent or repaid in cash and a deposit's payout. Converting changes only each correction's type, which also records whether it raises or lowers the balance: its account, date, amount and note stay, so every balance, net worth, return and report is the same. Money lent or repaid in cash, deposit and sale payouts, and entries marked reporting only are not converted, except a payout whose deposit was deleted and whose note isn't the app's (typed in its place, or an entry already there that was linked as the payout): nothing tells it from a correction. After converting, Correct balance records corrections as their own type, and old ones that another device adds later (one that hadn't updated, or hadn't yet received the converted data) are converted by themselves. Restoring a backup from before converting brings the old form back, and this card offers to convert again. On a money-lent account only an entry with Correct balance's own note counts as a correction.";

/** How many imports the history lists before it is opened. */
const IMPORTS_SHOWN = 10;

/** Recent CSV imports, each undoable. The list is device-local (never synced/backed up)
 *  and read on demand — it isn't part of the reactive portfolio state. */
function ImportHistoryCard() {
  const { state, store } = usePortfolio();
  const [batches, setBatches] = useState<ImportBatch[] | null>(null); // null = loading
  const [busy, setBusy] = useState<string | null>(null); // id being undone
  const [err, setErr] = useState<string | null>(null);
  const [undone, setUndone] = useState<string[] | null>(null); // what the last undo did
  const [all, setAll] = useState(false);

  const reload = (): void => {
    void store.listImportBatches().then(setBatches);
  };
  useEffect(() => {
    void store.listImportBatches().then(setBatches);
  }, [store]);

  const undo = (b: ImportBatch): void => {
    // The undo's own plan, to name the values that go with a sale.
    const data = store.getState();
    const plan = planUndo(b, batches ?? [], data, data.settings.importAliases, { now: new Date().toISOString(), today: todayIso(), fx: data.fx });
    if (!window.confirm(undoQuestion(b, plan?.result.rests))) return;
    setBusy(b.id);
    setErr(null);
    setUndone(null);
    void store
      .undoImportBatch(b.id)
      .then((r) => {
        setUndone(undoneText(r));
        reload();
      })
      .catch((e: unknown) => setErr(failedText(e, "That import wasn't undone")))
      .finally(() => setBusy(null));
  };

  if (batches !== null && batches.length === 0 && !undone) return null; // nothing imported yet → hide the section

  // The undo log stamps a full ISO timestamp; show the LOCAL calendar day (not UTC).
  const localDay = (iso: string): string => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const shown = all ? batches : batches?.slice(0, IMPORTS_SHOWN);

  return (
    <Card>
      <SectionTitle>Import history</SectionTitle>
      <p className="mb-3 text-sm text-slate-500">
        You can undo {UNDO_LIMITS}, on the device that made them. Undo takes out what the import added and puts back what it
        changed or took out. An account, category, person or holding it created stays if you changed it since.
      </p>
      {err && <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      {undone && (
        <div className="mb-2">
          <UndoneLines lines={undone} />
        </div>
      )}
      {!batches || !shown ? (
        <p className="text-sm text-slate-500">
          {state.lost ? `${LOST_DATA[state.lost]} There is nothing to show here until it is back, and a backup doesn't hold the way to undo earlier imports.` : "Loading…"}
        </p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {shown.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-slate-700" title={b.label}>
                  {b.label}
                </div>
                <div className="text-xs text-slate-500">
                  {formatDate(localDay(b.createdAt))} · {importSummary(b)}
                </div>
              </div>
              <Button variant="ghost" className="min-h-11 shrink-0" disabled={busy !== null} onClick={() => undo(b)}>
                {busy === b.id ? "Undoing…" : "Undo"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!all && batches && batches.length > IMPORTS_SHOWN && (
        <Button variant="ghost" className="mt-2 min-h-11 w-full" onClick={() => setAll(true)}>
          Show all {batches.length} imports
        </Button>
      )}
    </Card>
  );
}
