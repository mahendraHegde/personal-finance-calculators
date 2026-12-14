// Settings: display currency, FX refresh + overrides, vault passphrase, local
// encrypted backup/restore, and Google Drive shared-folder sync.

import { useCallback, useEffect, useMemo, useState } from "react";
import { humanError, syncSituation, SYNC_TONE_COLOR } from "./sync-readings";
import { fetchUsdRates } from "../../../lib/fx/fx-service";
import { preloadGoogleSignIn, SignInRequiredError } from "../../../lib/google/drive-auth";
import { diffDatasets, type DatasetDiff } from "../../../lib/sync/diff";
import { conflictKey, mergedCount, settleDeletions, type MergeDeletion } from "../../../lib/sync/merge";
import type { Keyed } from "../../../lib/sync/diff";
import { makeNameResolver, type DisplayContext, type RecordResolver } from "./merge-labels";
import { isEncryptedFile } from "../../../lib/crypto/codec";
import { formatDate, todayIso } from "../../../lib/util/format";
import { usePortfolio, useSyncStatus } from "../state/context";
import type { PortfolioState } from "../state/store";
import type { MergePreview } from "../state/sync-controller";
import type { ImportBatch, SnapshotDoc } from "../model/types";
import { Badge, Button, Card, Field, Modal, NumberInput, Select, SectionTitle, TextInput } from "./components";
import { CURRENCY_CHOICES } from "./helpers";
import { isSolanaAddress } from "../../../lib/solana/address";
import { isEvmAddress } from "../../../lib/evm/abi";
import { DEFAULT_SOLANA_TOKENS, trackedSolanaTokens } from "../domain/solana";
import { DEFAULT_EVM_TOKENS, EVM_CHAIN_LABEL, EVM_CHAINS, EVM_CHAINS_TEXT, EVM_EXPLORER, evmTokenKey, trackedEvmTokens } from "../domain/evm";
import { walletAccounts } from "../domain/wallets";
import type { EvmChain } from "../model/types";
import { lookupMint } from "../services/solana-service";
import { lookupEvmToken } from "../services/evm-service";
import { AccountSwitchModal } from "./AccountSwitchModal";
import { DiffModal } from "./DiffModal";
import { MergeModal } from "./MergeModal";

// Plain-language labels for the internal sync phases (the user shouldn't see
// raw ids like "no-vault" / "no-folder").

interface PendingLoad {
  doc: SnapshotDoc;
  version: number;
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
}: { reviewRequest?: number; onReviewHandled?: () => void } = {}) {
  const { state, store, sync } = usePortfolio();
  const status = useSyncStatus();
  const { pill } = syncSituation(status);
  const [busy, setBusy] = useState<string | null>(null);
  // Messages carry a tone: a merge SUCCESS must not appear in the same amber banner used
  // for thrown errors (it read as a warning).
  // `untilSignedIn`: the message says Google signed the app out, so it goes once the app is signed
  // in again, however that came about (the Reconnect in the banner works from every screen).
  const [msg, setMsg] = useState<{ text: string; tone: "info" | "error"; untilSignedIn?: boolean } | null>(null);
  const [pending, setPending] = useState<PendingLoad | null>(null);
  const [restoreBytes, setRestoreBytes] = useState<Uint8Array | null>(null);
  /** A previewed merge awaiting the user's conflict choices. Carries the version
   *  bookkeeping commitMerge revalidates, so a stale plan can never be written. */
  const [mergePlan, setMergePlan] = useState<MergePreview | null>(null);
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
        // Baseline = local state the diff was computed against. If local
        // changes while the preview modal is open — an edit (bumps
        // version) or an autosave push (bumps lastSyncedVersion) — the
        // diff is stale; abort the apply rather than overwriting newer
        // data with the previewed snapshot. (Stops a lost-update.)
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
              "Your data changed since this preview — tap Pull latest again to review the current diff.",
            );
          }
        };
        const remote = await sync.checkRemote();
        if (!remote) {
          setMsg({ text: "No snapshot in the folder yet.", tone: "info" });
          return;
        }
        setPending({
          doc: remote.doc,
          version: remote.version,
          diff: remote.diff,
          outstandingOthers: remote.outstandingOthers,
          hasLocalChanges: remote.hasLocalChanges,
          deletions: remote.deletions,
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
            setMergePlan(await sync.previewMerge(remote.doc, remote.fileId));
          },
        });
      }),
    [store, sync],
  );

  // Built once per staged snapshot, not on every render (it indexes every account/category/
  // person/holding on both sides).
  const display = useMemo(
    () => (pending ? makeDisplay(state, pending.doc) : undefined),
    [pending, state],
  );

  const run = async (label: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ text: humanError(e), tone: "error", untilSignedIn: e instanceof SignInRequiredError });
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
        // failure that should surface.
        if (isEncryptedFile(bytes) && !passphrase) {
          setRestoreBytes(bytes);
          return;
        }
        throw e;
      }
      const { doc, adopt } = preview;
      const local = await store.exportDocument();
      setPending({
        doc,
        version: doc.version,
        diff: diffDatasets(local.data, doc.data),
        isRestore: true,
        apply: async () => {
          // Restored state should be publishable, so keep it dirty. What it removes is remembered
          // as deleted, so another device's merge doesn't bring it back unasked (BUG-04).
          await store.applyDocument(doc, { dirty: true, recordRemoved: true });
          if (adopt) await adopt(); // adopt the file's vault only now
        },
      });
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
      if ((await sync.reconnect()).kind === "review") openPullReview();
    });

  return (
    <div className="space-y-6">
      {msg && !(msg.untilSignedIn && sync.signedIn()) && (
        <div
          className={`rounded-lg p-3 text-sm ${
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
        busy={busy === "fx"}
      />

      <WalletTokensCard />

      <Card>
        <SectionTitle>Backup password</SectionTitle>
        <VaultSection />
      </Card>

      <Card>
        <SectionTitle>Backup &amp; restore</SectionTitle>
        <p className="mb-3 text-sm text-slate-500">
          {status.phase === "locked"
            ? "Locked — unlock above to download an encrypted backup."
            : sync.hasVault()
              ? "Backups are encrypted with your password."
              : "Set a password above to encrypt backups (otherwise they're saved unprotected)."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            // Disabled while locked: a configured vault must be unlocked to encrypt
            // the backup — we never emit it as plaintext (exportBackup also refuses).
            disabled={status.phase === "locked"}
            onClick={() =>
              run("backup", async () => {
                const bytes = await sync.exportBackup();
                downloadBytes(bytes, `portfolio-${todayIso()}.pfdb`);
              })
            }
          >
            Download backup
          </Button>
          <RestoreButton onPicked={onPickedBackup} />
        </div>
      </Card>

      <ImportHistoryCard />

      <Card>
        <SectionTitle>Google Drive sync</SectionTitle>
        <p className="mb-3 text-sm text-slate-500">
          Optional. The app works fully offline with no account — connect Drive only if you want a
          shared, multi-device copy.
        </p>
        <div className="mb-2">
          {/* The header pill, verbatim — one reading, not a second one alongside it. This row
              used to pair a PHASE badge with raw `status.message` ("synced v4", "merged"), which
              could read green "Connected" beside an amber "Behind — 2 to load" in the header. */}
          <Badge tone={SYNC_TONE_COLOR[pill.tone]} title={pill.title}>
            {pill.label}
          </Badge>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="OAuth client ID">
            {/* Single-field patches — saveSettings deep-merges `drive`, so
                pasting client id then api key won't clobber each other. */}
            <TextInput
              value={drive.clientId ?? ""}
              onChange={(v) => void store.saveSettings({ drive: { clientId: v } })}
              placeholder="xxx.apps.googleusercontent.com"
            />
          </Field>
          <Field label="API key (for Picker)">
            <TextInput
              value={drive.apiKey ?? ""}
              onChange={(v) => void store.saveSettings({ drive: { apiKey: v } })}
              placeholder="AIza…"
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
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
                <Button disabled={busy !== null} onClick={reconnect}>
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
            <Button disabled={busy !== null} onClick={() => run("sync", () => sync.syncNow())}>
              Sync now
            </Button>
            <Button
              variant="ghost"
              disabled={busy !== null}
              onClick={openPullReview}
            >
              Pull latest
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

      {switching && <AccountSwitchModal onClose={() => setSwitching(false)} onReview={openPullReview} />}

      {pending && (
        <DiffModal
          diff={pending.diff}
          remoteVersion={pending.version}
          // Whether THIS device has edits it hasn't pushed. Decides whether replacing is a
          // safe fast-forward or would discard local work.
          hasLocalChanges={pending.hasLocalChanges ?? state.dirty}
          isRestore={pending.isRestore}
          // Resolve ids from BOTH sides: a category that exists only in the incoming snapshot
          // must still render as a name, not a UUID.
          display={display}
          outstandingOthers={pending.outstandingOthers ?? 0}
          deletions={pending.deletions}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const p = pending;
            setPending(null);
            void run("apply", () => p.apply());
          }}
          onMerge={
            pending.merge
              ? () => {
                  const p = pending;
                  setPending(null);
                  void run("merge-preview", () => p.merge!());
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
          onCancel={() => setMergePlan(null)}
          onConfirm={(choices, deletionChoices) => {
            const m = mergePlan;
            void run("merge", async () => {
              const { publishable } = await sync.commitMerge(m, choices, deletionChoices);
              setMergePlan(null);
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
                text:
                  `Merged: ${mergedCount(m.plan, deletionChoices, choices)} items now, including ${s.onlyOther} added from the other device.` +
                  (s.conflicts > 0
                    ? ` ${s.conflicts} differed between the devices — you kept ${s.conflicts - theirsChosen} from this one and ${theirsChosen} from the other.`
                    : "") +
                  (s.deletions > 0
                    ? ` Of the ${s.deletions} record${s.deletions === 1 ? "" : "s"} one device had deleted, ${removed} ${removed === 1 ? "was" : "were"} removed and ${s.deletions - removed} kept.`
                    : " Nothing was deleted.") +
                  (publishable
                    ? " Tap Sync now to send the combined data to your other devices."
                    : m.ackBlocked === "outstanding"
                      ? ` It's saved on this device, but ${m.outstandingOthers} other snapshot${m.outstandingOthers === 1 ? "" : "s"} also ${m.outstandingOthers === 1 ? "holds" : "hold"} changes this merge didn't include, so it can't be published yet. Tap Pull latest and merge again to bring ${m.outstandingOthers === 1 ? "that one" : "those"} in too.`
                      : " It's saved on this device. We couldn't check the shared folder just now, so Sync now will publish it as soon as the folder is reachable."),
              });
            });
          }}
        />
      )}

      {restoreBytes && (
        <RestorePassphraseModal
          onClose={() => setRestoreBytes(null)}
          onSubmit={async (p) => {
            // Throws on a wrong passphrase → shown INSIDE the modal (not the page
            // banner behind it). On success, stage the diff and unmount the modal.
            const { doc, adopt } = await sync.previewBackup(restoreBytes, p);
            const local = await store.exportDocument();
            setPending({
              doc,
              version: doc.version,
              diff: diffDatasets(local.data, doc.data),
              isRestore: true, // same roll-back as doRestore — the wording must match
              apply: async () => {
                await store.applyDocument(doc, { dirty: true, recordRemoved: true });
                if (adopt) await adopt();
              },
            });
            setRestoreBytes(null);
          }}
        />
      )}
    </div>
  );
}

function RestorePassphraseModal({
  onClose,
  onSubmit,
}: {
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
    <Modal title="Restore encrypted backup" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-slate-500">
          This file is encrypted. Enter the passphrase it was saved with to decrypt and restore it.
        </p>
        {err && <p className="text-sm text-red-600">{err}</p>}
        <TextInput value={pass} onChange={setPass} type="password" placeholder="Backup passphrase" />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!pass || busy} onClick={() => void submit()}>
            {busy ? "Decrypting…" : "Decrypt & restore"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Set a new password. Two modes:
 *  - "change" (unlocked): re-wraps the SAME data key, so every existing backup and
 *    synced snapshot stays readable — nothing is re-encrypted or orphaned.
 *  - "reset" (locked / forgotten): if this device still holds the key it's the same
 *    non-destructive re-wrap; if not, the vault is re-created from this device's
 *    local data and OLD-password Drive/backup files can no longer be opened. */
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
              Choose a new password for your encrypted backups &amp; Google Drive sync. All your
              existing backups and synced data stay readable — only the password that unlocks them
              changes.
            </p>
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
              Your other devices will need this new password the next time they unlock.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Set a new password without the old one. If this device still holds the key, everything
              stays readable. If not, the vault is re-created from this device's local data.
            </p>
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
              ⚠️ If any other device still has this open, use <b>Change password</b> there instead —
              it keeps <b>everything</b> readable. Reset only if no device has it: backups and Drive
              snapshots made with the OLD password can then no longer be opened (your data inside this
              app is not lost).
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

function FxSection({ onRefresh, busy }: { onRefresh: () => void; busy: boolean }) {
  const { state, store } = usePortfolio();
  const overrides = state.settings.fxOverrides;
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <SectionTitle>Exchange rates</SectionTitle>
        <Button variant="ghost" onClick={onRefresh} disabled={busy}>
          {busy ? "Refreshing…" : "Refresh rates"}
        </Button>
      </div>
      <p className="mb-3 text-xs text-slate-400">
        Anchored to USD. Last updated:{" "}
        {state.settings.fxUpdatedAt ? formatDate(state.settings.fxUpdatedAt) : "never"}.
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {CURRENCY_CHOICES.filter((c) => c !== "USD").map((c) => (
          <Field key={c} label={`${c} per USD`}>
            <NumberInput
              value={String(overrides[c] ?? state.fx.rates[c] ?? "")}
              onChange={(v) =>
                // Race-proof per-key update (reads latest overrides in the store,
                // not a stale closure); empty/non-positive clears back to "auto".
                void store.setFxOverride(c, v.trim() === "" ? null : Number(v))
              }
              placeholder="auto"
            />
          </Field>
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
    } catch {
      setErr("Couldn't reach the Solana network to check the token. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };
  const remove = (m: string): void => {
    void store.saveSettings((stored) => ({ solanaTokens: (stored.solanaTokens ?? []).filter((t) => t.mint !== m) }));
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
    } catch {
      setErr(`Couldn't reach ${EVM_CHAIN_LABEL[chain]} to check the token. Try again in a moment.`);
    } finally {
      setBusy(false);
    }
  };
  const remove = (key: string): void => {
    void store.saveSettings((stored) => ({ evmTokens: (stored.evmTokens ?? []).filter((t) => evmTokenKey(t) !== key) }));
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

function VaultSection() {
  const { state, sync } = usePortfolio();
  const status = useSyncStatus();
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // "change" = re-key while unlocked (keeps everything); "reset" = forgotten-password
  // path from the locked screen.
  const [pwModal, setPwModal] = useState<"change" | "reset" | null>(null);
  // "Join existing" only makes sense when a shared Drive folder is connected —
  // that's the only place an already-created password could exist to unlock.
  const hasFolder = Boolean(state.settings.drive?.folderId);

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

  // "change" re-wraps the same data key (nothing orphaned); "reset" is the
  // forgotten-password path (non-destructive if the key is still held, else fresh).
  const pwModalEl = pwModal ? (
    <PasswordChangeModal
      mode={pwModal}
      onClose={() => setPwModal(null)}
      onSubmit={(p) => (pwModal === "change" ? sync.changePassword(p) : sync.resetPassword(p))}
    />
  ) : null;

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
        everything stays readable. If it's locked on every device and no one remembers it, only the
        encrypted Drive/backup copies can't be opened — your data inside this app stays.
      </p>
    </div>
  );

  // LOCKED: a password is already set, but it's closed on this device. The only
  // action that makes sense is to re-type the SAME password — not make a new one.
  if (status.phase === "locked") {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-700">
          🔒 Locked on this device. Type your password to open your encrypted backups & sync.
        </p>
        {lifecycle}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex gap-2">
          <div className="flex-1">
            <TextInput value={pass} onChange={setPass} type="password" placeholder="Your password" />
          </div>
          <Button disabled={!pass || busy} onClick={() => void act(() => sync.unlock(pass))}>
            Unlock
          </Button>
        </div>
        <p className="text-xs text-slate-400">
          “Incorrect password” just means it doesn't match the one you set — there's no other way to
          check it, since the password is never stored.
        </p>
        <button
          onClick={() => setPwModal("reset")}
          className="text-left text-xs text-slate-500 underline hover:text-slate-700"
        >
          Forgot your password? Reset it.
        </button>
        {pwModalEl}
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
          <Button variant="ghost" onClick={() => setPwModal("change")}>
            Change password
          </Button>
          <Button variant="ghost" onClick={() => void sync.lock()}>
            Require password again
          </Button>
        </div>
      </div>
      <p className="text-xs text-slate-400">
        “Require password again” removes the password from this device until you type it again here
        (nothing is deleted). “Change password” sets a new one — all your existing backups and synced
        data stay readable.
      </p>
      {lifecycle}
      {pwModalEl}
    </div>
  );
}

function RestoreButton({ onPicked }: { onPicked: (bytes: Uint8Array) => void }) {
  return (
    <label className="cursor-pointer rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200">
      Restore from file
      <input
        type="file"
        accept=".pfdb,application/json"
        className="hidden"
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

function downloadBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes as BlobPart], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Recent CSV imports, each undoable. The list is device-local (never synced/backed up)
 *  and read on demand — it isn't part of the reactive portfolio state. */
function ImportHistoryCard() {
  const { store } = usePortfolio();
  const [batches, setBatches] = useState<ImportBatch[] | null>(null); // null = loading
  const [busy, setBusy] = useState<string | null>(null); // id being undone
  const [err, setErr] = useState<string | null>(null);

  const reload = (): void => {
    void store.listImportBatches().then(setBatches);
  };
  useEffect(() => {
    void store.listImportBatches().then(setBatches);
  }, [store]);

  // One history list covers both importers, so describe each batch by its own kind.
  const summarise = (b: ImportBatch): string =>
    b.kind === "transactions"
      ? [
          `${b.counts.transactions ?? 0} transaction${(b.counts.transactions ?? 0) === 1 ? "" : "s"}`,
          (b.counts.accounts ?? 0) > 0 ? `${b.counts.accounts} new account${b.counts.accounts === 1 ? "" : "s"}` : "",
          (b.counts.categories ?? 0) > 0 ? `${b.counts.categories} new categor${b.counts.categories === 1 ? "y" : "ies"}` : "",
          (b.counts.people ?? 0) > 0 ? `${b.counts.people} new person/people` : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : [
          `${b.counts.events} investment transaction${b.counts.events === 1 ? "" : "s"}`,
          b.counts.holdings > 0 ? `${b.counts.holdings} new holding${b.counts.holdings === 1 ? "" : "s"}` : "",
        ]
          .filter(Boolean)
          .join(" · ");

  const undo = (b: ImportBatch): void => {
    // Be exact: undo removes every row the import added — INCLUDING ones you have since
    // edited or re-categorised (they're still that import's rows). Only records the import
    // never created, and accounts/categories something else still uses, are kept.
    if (
      !window.confirm(
        `Undo this import? It removes everything it added (${summarise(b)}), including rows you've edited since. Records you created yourself are untouched.`,
      )
    )
      return;
    setBusy(b.id);
    setErr(null);
    void store
      .undoImportBatch(b.id)
      .then(reload)
      .catch(() => setErr("Couldn't undo that import — please try again."))
      .finally(() => setBusy(null));
  };

  if (batches !== null && batches.length === 0) return null; // nothing imported yet → hide the section

  // The undo log stamps a full ISO timestamp; show the LOCAL calendar day (not UTC).
  const localDay = (iso: string): string => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  return (
    <Card>
      <SectionTitle>Import history</SectionTitle>
      <p className="mb-3 text-sm text-slate-500">
        Recent CSV imports (this device only). Undo removes exactly what an import added and restores anything it replaced —
        your other holdings and manually-added transactions are left alone.
      </p>
      {err && <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      {batches === null ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {batches.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-slate-700" title={b.label}>
                  {b.label}
                </div>
                <div className="text-xs text-slate-400">
                  {formatDate(localDay(b.createdAt))} · {summarise(b)}
                </div>
              </div>
              <Button variant="ghost" disabled={busy !== null} onClick={() => undo(b)}>
                {busy === b.id ? "Undoing…" : "Undo"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
