// Wires the store + sync controller into React. Opens IndexedDB once, restores
// the vault key from the keystore (so refresh doesn't re-prompt), reconfigures
// Drive from saved settings, and starts autosave. Components read reactive
// state via useSyncExternalStore.

import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { openIndexedDB } from "../../../lib/storage/indexeddb-adapter";
import { todayIso } from "../../../lib/util/format";
import { DB_NAME, SCHEMA } from "../model/schema";
import { createPortfolioStore } from "./store";
import { errorWords, reportFailedWrite } from "./failed-writes";
import { databaseIsNew, followData } from "./had-data";
import { SyncController } from "./sync-controller";
import { isAutopayTransaction } from "../domain/autopay";
import { correctionContext, correctionsConverted, oldCorrections } from "../domain/corrections";
import { fetchUsdRates } from "../../../lib/fx/fx-service";
import { FX } from "../../../config";
import { PortfolioContext, usePortfolio, useSyncStatus, type PortfolioContextValue } from "./context";

/** Refresh FX at most once per interval. The throttle key is `settings.fxUpdatedAt`,
 *  which is PERSISTED — so the window also holds across reloads, not just within
 *  a session. */
const FX_MAX_AGE_MS = FX.REFRESH_INTERVAL_MS;

/** Collapse a burst of edits into a single auto-pay reconcile (see AutopayReconciler). */
const RECONCILE_DEBOUNCE_MS = 300;

/** The longest auto-pay's first catch-up waits for the first look at the sync folder (see
 *  `SyncController.afterFirstLook`). The look gives up on the folder after 8 seconds by itself. */
const FIRST_LOOK_WAIT_MS = 30_000;

function fxIsStale(updatedAt: string | undefined): boolean {
  if (!updatedAt) return true; // never fetched
  const t = new Date(updatedAt).getTime();
  if (!Number.isFinite(t)) return true; // corrupt timestamp → refetch
  const age = Date.now() - t;
  return age < 0 || age > FX_MAX_AGE_MS; // from while the date was ahead (BUG-136), or too old
}

export function PortfolioProvider({ children }: { children: ReactNode }) {
  const [ctx, setCtx] = useState<PortfolioContextValue | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let stopAutosave: (() => void) | undefined;
    let stopFollowing: (() => void) | undefined;
    let stopLooking: (() => void) | undefined;
    let fxTimer: ReturnType<typeof setInterval> | undefined;
    let fxFetching = false;
    (async () => {
      try {
        const adapter = await openIndexedDB(DB_NAME, SCHEMA);
        const store = await createPortfolioStore(adapter, databaseIsNew);
        const sync = new SyncController(store);
        await sync.restoreFromKeystore().catch(() => {});
        const drive = store.getState().settings.drive;
        if (drive?.clientId) {
          sync.configureDrive(drive.clientId);
          // If a restored key belongs to a different folder's vault, drop it
          // before autosave can push a forked snapshot under the wrong key.
          await sync.reconcileVaultWithFolder().catch(() => {});
        }
        // Unmounted while initialising (e.g. StrictMode double-invoke): bail
        // before subscribing so we never leak an autosave subscription.
        if (!active) return;
        stopAutosave = sync.startAutosave();
        stopFollowing = followData(store);
        // Best-effort durable storage so mobile browsers don't evict us.
        void navigator.storage?.persist?.();
        setCtx({ store, sync });
        // Whether this device's last merge can still be undone (Settings offers it).
        void sync.loadUndo();
        // Another tab may have written meanwhile (an edit, a merge, an Undo merge): when this tab is
        // looked at again, it reloads the stored data if that changed (one small read otherwise).
        const lookedAtAgain = () => {
          if (!active || document.visibilityState !== "visible") return;
          void sync.lookedAtAgain().catch(() => undefined);
        };
        document.addEventListener("visibilitychange", lookedAtAgain);
        window.addEventListener("focus", lookedAtAgain);
        stopLooking = () => {
          document.removeEventListener("visibilitychange", lookedAtAgain);
          window.removeEventListener("focus", lookedAtAgain);
        };

        // Lazily refresh FX on load if the cached rates are missing/stale, then
        // re-check hourly while the tab stays open. Fire-and-forget: a failed
        // fetch (offline / provider down) keeps the last cached rates rather
        // than blocking the UI. Throttled by `fxUpdatedAt`, so it never hits the
        // provider more than once an hour even across rapid reloads.
        const refreshFxIfStale = () => {
          if (!active || fxFetching) return;
          if (!fxIsStale(store.getState().settings.fxUpdatedAt)) return;
          fxFetching = true;
          void fetchUsdRates()
            .then((table) => (active ? store.cacheFxRates(table, { unasked: true }) : undefined))
            .catch((e: unknown) => reportFailedWrite(e, "Today's exchange rates weren't saved"))
            .finally(() => {
              fxFetching = false;
            });
        };
        refreshFxIfStale();
        fxTimer = setInterval(refreshFxIfStale, FX_MAX_AGE_MS);
      } catch (e) {
        if (active) setError(errorWords(e));
      }
    })();
    return () => {
      active = false;
      stopAutosave?.();
      stopFollowing?.();
      stopLooking?.();
      if (fxTimer !== undefined) clearInterval(fxTimer);
    };
  }, []);

  if (error) {
    return (
      <div className="p-6 text-center text-red-600">
        Failed to open local database: {error}
      </div>
    );
  }
  if (!ctx) {
    return <div className="p-6 text-center text-slate-500">Loading…</div>;
  }
  return (
    <PortfolioContext.Provider value={ctx}>
      <AutopayReconciler />
      <CorrectionConverter />
      {children}
    </PortfolioContext.Provider>
  );
}

/** Adds the recurring payments that fell due, and keeps the managed credit-card auto-pay transfers in
 *  sync: reconciles on load, once the first look at the sync folder is done (catching up what came due
 *  while the app was closed), after any transaction/account/config change, and when the app is looked at
 *  again on a later day. Reconcile is idempotent: when nothing changed it writes nothing, so this settles
 *  after one pass and never loops.
 *
 *  Two cheap guards keep it off the hot path as the ledger grows: it does nothing
 *  when the feature is unused (no recurring payment, no auto-pay config AND no managed rows to clean up),
 *  and a short debounce collapses a burst of edits into a single reconcile. */
function AutopayReconciler(): null {
  const { state, store, sync } = usePortfolio();
  // Not before this app start's first look at the sync folder: a payment recorded first marks the
  // device as changed, and a device with changes of its own is asked to merge what it would
  // otherwise load by itself.
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    let live = true;
    void sync.afterFirstLook(FIRST_LOOK_WAIT_MS).then(() => {
      if (live) setLooked(true);
    });
    return () => {
      live = false;
    };
  }, [sync]);
  // Nor while a review of another device's data is open, or the look has just asked for one
  // (BUG-81): the payment is recorded after the review, from the card settings the device then
  // holds. A Merge records it in its own write; after Load or Not now it is recorded here.
  const held = useSyncStatus().autopayHeld === true;
  const ready = state.ready && looked && !held;
  const active = useMemo(
    () => state.recurring.length > 0 || state.accounts.some((a) => a.autopay) || state.transactions.some(isAutopayTransaction),
    [state.recurring, state.accounts, state.transactions],
  );
  // The app can stay open for days. A look at the sync folder that starts at the same moment holds this
  // back (`lookOnReturn`), and this runs once it is over.
  const [day, setDay] = useState(todayIso);
  useEffect(() => {
    const lookedAtAgain = (): void => {
      if (document.visibilityState === "visible") setDay(todayIso());
    };
    document.addEventListener("visibilitychange", lookedAtAgain);
    window.addEventListener("focus", lookedAtAgain);
    return () => {
      document.removeEventListener("visibilitychange", lookedAtAgain);
      window.removeEventListener("focus", lookedAtAgain);
    };
  }, []);
  useEffect(() => {
    if (!ready || !active) return;
    // Checked again when the wait is over: a review can have opened during it.
    const id = setTimeout(() => {
      if (sync.getStatus().autopayHeld !== true) void store.reconcileAutopay(todayIso()).catch((e: unknown) => reportFailedWrite(e, state.recurring.length > 0 ? "What is due wasn't recorded" : "A card's auto-pay wasn't recorded"));
    }, RECONCILE_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [ready, active, day, state.recurring, state.transactions, state.accounts, state.fx, store, sync]);
  return null;
}

/** Once the data is converted (it holds a balance correction of its own type, B28), converts the
 *  old corrections another device adds later: one that hadn't updated, or hadn't yet received the converted data. A merge converts them in its own write (`mergeResult`), so its undo stays on offer.
 *  Held like the auto-pay payments: not before this app start's first look at the sync folder,
 *  nor while a review of another device's data is open. */
function CorrectionConverter(): null {
  const { state, store, sync } = usePortfolio();
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    let live = true;
    void sync.afterFirstLook(FIRST_LOOK_WAIT_MS).then(() => {
      if (live) setLooked(true);
    });
    return () => {
      live = false;
    };
  }, [sync]);
  const held = useSyncStatus().autopayHeld === true;
  const ready = state.ready && looked && !held;
  const due = useMemo(
    () =>
      correctionsConverted(state.transactions) &&
      oldCorrections(state.transactions, correctionContext(state.accounts, state.holdingEvents)).length > 0,
    [state.transactions, state.accounts, state.holdingEvents],
  );
  useEffect(() => {
    if (!ready || !due) return;
    const id = setTimeout(() => {
      if (sync.getStatus().autopayHeld !== true) void store.convertCorrections().catch((e: unknown) => reportFailedWrite(e, "Older balance corrections weren't converted"));
    }, RECONCILE_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [ready, due, store, sync]);
  return null;
}
