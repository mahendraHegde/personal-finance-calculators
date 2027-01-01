// Portfolio feature root: provider + responsive tab navigation + view switch.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Boxes, LayoutDashboard, Receipt, Settings as SettingsIcon, TrendingUp } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { SYNC } from "../../../config";
import { todayIso } from "../../../lib/util/format";
import { parseRecurringId, planRecurring, type RecurringPlan } from "../domain/recurring";
import { PortfolioProvider } from "../state/PortfolioProvider";
import { useLostHere, usePortfolio, useSyncStatus } from "../state/context";
import {
  asksForFoldersPassword,
  refundsCheckSlot,
  syncSituation,
  type SyncActionKind,
  type SyncNoticeSpec,
  type SyncSituation,
  SYNC_TONE_COLOR,
} from "./sync-readings";
import { NavContext, type TabId } from "./navigation";
import type { BadgeTone } from "./components";
import { Dashboard } from "./Dashboard";
import { FailedWriteNotice } from "./FailedWriteNotice";
import { plural } from "./helpers";
import { Investments } from "./Investments";
import { Accounts } from "./Accounts";
import { showEntries } from "./ledger-show";
import { TransactionsTab } from "./TransactionsTab";
import { LostDataNotice, LostHereScreen, Settings } from "./Settings";
import { autoRefresh, autoRefreshMayStart } from "./price-refresh";
import { createPriceProviders } from "../services/price-service";
import type { StartupCheck } from "../state/sync-controller";

type Tab = TabId;

const TABS: Array<{ id: Tab; label: string; icon: LucideIcon }> = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "expenses", label: "Transactions", icon: Receipt },
  { id: "investments", label: "Investments", icon: TrendingUp },
  { id: "accounts", label: "Manage", icon: Boxes },
  { id: "settings", label: "Settings", icon: SettingsIcon },
];

function useSituation(dismissedApplied: number | null = null): SyncSituation {
  return syncSituation(useSyncStatus(), { dismissedApplied, unsent: usePortfolio().state.dirty });
}

/** Text colours by COLOUR NAME, not by meaning — which meaning is which colour is decided once,
 *  in `SYNC_TONE_COLOR`, and shared with the Settings badge. */
const PILL_COLOR: Record<BadgeTone, string> = {
  green: "text-green-600",
  amber: "text-amber-600",
  red: "text-red-600",
  slate: "text-slate-400",
  blue: "text-blue-600",
};

function SyncPill() {
  const { pill } = useSituation();
  return (
    <span className={`shrink-0 whitespace-nowrap text-xs ${PILL_COLOR[SYNC_TONE_COLOR[pill.tone]]}`} title={pill.title}>
      ● {pill.label}
    </span>
  );
}

/** How long a look on coming back can spend fetching something new before the "Checking" overlay
 *  shows. The screen takes no taps meanwhile either way. */
const RETURN_OVERLAY_DELAY_MS = 500;

/** Blocks the app while the folder is checked on start, and while something new is fetched on
 *  coming back: a stale device must not be edited before the user knows there is something to
 *  load. */
function CheckingOverlay() {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-50/90"
      role="status"
      aria-busy="true"
    >
      <div className="flex flex-col items-center gap-3 px-6 text-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
        <p className="text-sm text-slate-600">Checking your other devices…</p>
        <p className="text-xs text-slate-400">Loading anything new before you go on.</p>
      </div>
    </div>
  );
}

/** Standing notices for the states the user must not miss. Every rule about WHICH of them
 *  stand, and in what order, lives in `syncSituation` — this only binds actions to handlers. */
function SyncNotice({
  onReview,
  onReconnect,
  onSettings,
  onDismissApplied,
  dismissedApplied,
}: {
  onReview: () => void;
  onReconnect: () => Promise<StartupCheck>;
  onSettings: () => void;
  onDismissApplied: () => void;
  dismissedApplied: number | null;
}) {
  const { sync } = usePortfolio();
  const { notices } = useSituation(dismissedApplied);
  if (notices.length === 0) return null;
  const handlers: Record<SyncActionKind, () => void> = {
    settings: onSettings,
    review: onReview,
    // Called from the tap itself (Google's window only opens from one). A sign-in that doesn't
    // work comes back as a sentence in this same notice; a device found behind goes to review.
    reconnect: () => void onReconnect().then((check) => check.kind === "review" && onReview()),
    "dismiss-applied": onDismissApplied,
    "dismiss-moved": () => void sync.dismissMoveNotice(),
  };
  return (
    <>
      {notices.map((n) => (
        <Notice key={n.key} tone={n.tone} action={n.action.label} onAction={handlers[n.action.kind]} title={n.title}>
          {n.text}
        </Notice>
      ))}
    </>
  );
}

const NOTICE_STYLE: Record<SyncNoticeSpec["tone"], string> = {
  red: "border-red-200 bg-red-50 text-red-800",
  amber: "border-amber-200 bg-amber-50 text-amber-800",
  green: "border-green-200 bg-green-50 text-green-800",
  slate: "border-slate-200 bg-slate-100 text-slate-600",
};

function Notice({
  tone,
  action,
  onAction,
  second,
  children,
  title,
  emphasis,
}: {
  tone: SyncNoticeSpec["tone"];
  action: string;
  onAction: () => void;
  second?: { action: string; onAction: () => void };
  children: React.ReactNode;
  /** Raw diagnostic text, on hover only — the visible sentence must stand on its own. */
  title?: string;
  /** A filled button, for the one notice that is a call to action rather than a status. */
  emphasis?: boolean;
}) {
  // A table keyed by the union, not an if-chain with a silent `else`: adding a tone must be a
  // compile error here, not a banner that quietly renders slate.
  const cls = NOTICE_STYLE[tone];
  return (
    <div className={`border-b ${cls}`} role="status">
      <div className="mx-auto flex max-w-4xl flex-col items-start gap-2 px-4 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        {/* `title` on the SENTENCE, not the row: on the row it also covered the button, so hovering
            "Try again" showed "decrypt failed: bad MAC". */}
        <span className="text-xs" title={title}>
          {children}
        </span>
        <span className="flex shrink-0 gap-2">
          <button
            onClick={onAction}
            className={`min-h-11 rounded-md px-3 py-2 text-xs font-medium ${
              emphasis ? "bg-amber-600 text-white hover:bg-amber-700" : "bg-white shadow-sm"
            }`}
          >
            {action}
          </button>
          {second && (
            <button onClick={second.onAction} className="min-h-11 rounded-md px-3 py-2 text-xs font-medium underline">
              {second.action}
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

/** What the app did, and has to ask, about recurring payments. The questions are answered in Transactions. */
function RecurringNotices({ plan, onShow, onDismiss, onLook }: { plan: RecurringPlan; onShow: (added: readonly string[]) => void; onDismiss: () => void; onLook?: () => void }) {
  const { state } = usePortfolio();
  // One of them can be deleted by now.
  const added = useMemo(() => {
    const ids = new Set(state.recurringAdded);
    return ids.size === 0 ? [] : state.transactions.filter((t) => ids.has(t.id)).map((t) => t.id);
  }, [state.recurringAdded, state.transactions]);
  const asks = plan.asks.length + plan.strays.length + plan.blocked.length;
  const names = [...new Set(added.map((id) => state.recurring.find((r) => r.id === parseRecurringId(id)?.ruleId)?.name).filter((n) => n !== undefined))];
  return (
    <>
      {added.length > 0 && (
        <Notice tone="green" action="Show" onAction={() => onShow(added)} second={{ action: "Dismiss", onAction: onDismiss }}>
          <span className="font-medium">{plural(added.length, "recurring payment")} added</span>
          {names.length > 0 && <span className="[overflow-wrap:anywhere]">: {names.slice(0, 3).join(", ")}{names.length > 3 ? ` and ${names.length - 3} more` : ""}</span>}
        </Notice>
      )}
      {asks > 0 && onLook && (
        <Notice tone="amber" action="Look" onAction={onLook}>
          {plural(asks, "recurring payment")} {asks === 1 ? "needs" : "need"} an answer.
        </Notice>
      )}
    </>
  );
}

function NoEncryptionBanner({ onFix }: { onFix: () => void }) {
  const status = useSyncStatus();
  // Only when NO password is set at all. (A "locked" vault IS encrypted — it just needs
  // unlocking — so it must not show this "not encrypted" warning.)
  if (status.phase !== "no-vault" || asksForFoldersPassword(status)) return null;
  return (
    // Same component as the sync notices: the two used to be separate copies of one row, and this
    // diff caught itself applying the same responsive + tap-target change to both by hand.
    <Notice tone="amber" action="Set a password" onAction={onFix} emphasis>
      ⚠️ No backup password set — your backups and any Google Drive sync won't be encrypted.
    </Notice>
  );
}

function Shell({ onGating }: { onGating?: (gating: boolean) => void }) {
  const [{ tab, open }, setPlace] = useState<{ tab: Tab; open?: "import" | "drive" | Uint8Array }>({ tab: "dashboard" });
  const setTab = useCallback((to: Tab, then?: "import"): void => setPlace({ tab: to, open: then }), []);
  const {
    sync,
    store,
    state: { lost, recurring, accounts, transactions, people, categories, settings, fx, apart },
  } = usePortfolio();
  // One pass over the entries, and only when one of these changed.
  const today = todayIso();
  const { deletions } = settings;
  const plan = useMemo(
    () => planRecurring(recurring, accounts, transactions, today, { people, categories, settings: { deletions }, fx, apart }),
    [recurring, accounts, transactions, today, people, categories, deletions, fx, apart],
  );
  // Counted up to have Transactions come up afresh, with what `showEntries` picked.
  const [ledger, setLedger] = useState(0);
  const main = useRef<HTMLElement>(null);
  /** For a notice's button that goes when it is pressed. */
  const toMain = (): void => main.current?.focus({ preventScroll: true });
  const status = useSyncStatus();
  const lostHere = useLostHere();
  const [inFlight, setInFlight] = useState(0);
  // The automatic price refresh (B11) runs only once this device has looked at the shared folder
  // and found nothing newer (or has none): one that refreshed while behind would write values a
  // newer snapshot also has, and the next sync would ask about each holding. It decides itself
  // whether one is due (30 days without a refresh, not tried today).
  const phase = useRef(status.phase);
  phase.current = status.phase;
  const caughtUp = useCallback(
    (kind: StartupCheck["kind"] | "skipped", full: boolean): void => {
      if (autoRefreshMayStart(kind, full, phase.current)) void autoRefresh(store, () => createPriceProviders({ googleFinance: sync.priceOracle({ create: false }) ?? undefined })).catch(() => {});
    },
    [sync, store],
  );
  // Google signs the app out about every hour, so the look on start often can't read the folder,
  // and the one Reconnect makes is the first to catch this device up. Called from the tap itself.
  const reconnect = useCallback(async (): Promise<StartupCheck> => {
    const check = await sync.reconnect();
    caughtUp(check.kind, phase.current !== "locked" && phase.current !== "no-vault");
    return check;
  }, [sync, caughtUp]);
  const [reviewRequest, setReviewRequest] = useState(0);
  const [dismissedApplied, setDismissedApplied] = useState<number | null>(null);
  const done = useRef<"none" | "locked" | "full">("none");

  // ONCE per app start, plus once more when the vault opens — a locked vault can list but not
  // decode, so that second run is the one that can actually offer what's waiting. And when the
  // app comes back after a while out of sight (below), not on every focus: the point is to catch
  // a stale device before it is edited, not to poll.
  //
  // Runs are chained, never concurrent: an unlock landing inside the first run's window would
  // otherwise interleave two checks whose late writes contradict each other.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    // A device with no key at all can list the folder as a locked one can (it was pointed at a
    // folder under another password and let go of its key, say), and that look is what tells it
    // files are waiting behind the folder's password. With no folder the look ends at once and
    // gives the slot back.
    const keyless = status.phase === "locked" || status.phase === "no-vault";
    // The slot records what has actually COMPLETED, so a failed keyless run doesn't consume the
    // full-check slot it never performed.
    if (done.current === "full" || (done.current === "locked" && keyless)) return;
    const claim = keyless ? "locked" : "full";
    done.current = claim;
    setInFlight((n) => n + 1);
    chain.current = chain.current
      .then(() => sync.startupCheck())
      .then((result) => {
        // The result is acted on here and then dropped: every number the UI shows comes from live
        // `SyncStatus`, and a frozen copy of the same facts could only contradict it — a vault
        // re-locked after the check would still be offered "Review now", which cannot decode.
        if (result.kind === "review") {
          // Straight into the existing, reviewed pull/merge flow — dismissible, and the notice
          // above keeps saying they're behind until it's done.
          setTab("settings");
          setReviewRequest((n) => n + 1);
        }
        // `done.current === claim` first: a newer run may already own the slot.
        if (done.current === claim && refundsCheckSlot(result.kind, claim)) done.current = "none";
        caughtUp(result.kind, claim === "full");
      })
      // A rejection here would poison `chain` for the rest of the session, so the post-unlock
      // check would never run — and the overlay's `.finally` is the only thing that lifts `inert`.
      .catch(() => {})
      .finally(() => setInFlight((n) => Math.max(0, n - 1)));
  }, [sync, status.phase, caughtUp, setTab]);

  // Item I-2: when the app comes back after `SYNC.RETURN_LOOK_AFTER_MS` or more out of sight, the
  // same look as on start, on the same chain. The screen waits for it as on start, so nothing is
  // edited on a device about to load something, but only once the look has found something new and
  // starts fetching it: most looks find nothing, and taking the screen away for those would drop
  // the field being typed in (and close a phone's keyboard) for nothing. What it finds that needs a
  // review is left to the standing notice and its Review now: unlike on start, the person may be
  // halfway through something, and moving them to Settings would throw away a half-filled form.
  // The overlay only shows when the fetch takes a moment, so a quick one doesn't flash it. Counts,
  // not flags: a second look can start before the first has ended (a device suspended mid-look),
  // and the first one ending mustn't hand the screen back while the second is still fetching.
  const hiddenSince = useRef<number | null>(null);
  // The looks running or waiting their turn, each told when the app goes out of sight meanwhile.
  const looking = useRef(new Set<{ outOfSight: boolean }>());
  const [returning, setReturning] = useState(0);
  const [returningShown, setReturningShown] = useState(0);
  useEffect(() => {
    // Opened out of sight (a tab opened in the background): out of sight since now.
    if (document.visibilityState !== "visible") hiddenSince.current ??= Date.now();
    const changed = (): void => {
      if (document.visibilityState !== "visible") {
        hiddenSince.current ??= Date.now();
        for (const look of looking.current) look.outOfSight = true;
        return;
      }
      const since = hiddenSince.current;
      hiddenSince.current = null;
      if (since === null || Date.now() - since < SYNC.RETURN_LOOK_AFTER_MS) return;
      let ended = false;
      const look = { outOfSight: false };
      looking.current.add(look);
      let waiting = false;
      let overlaid = false;
      let shown: ReturnType<typeof setTimeout> | undefined;
      const beforeDownload = (): void => {
        if (ended || waiting) return;
        waiting = true;
        setReturning((n) => n + 1);
        shown = setTimeout(() => {
          overlaid = true;
          setReturningShown((n) => n + 1);
        }, RETURN_OVERLAY_DELAY_MS);
      };
      chain.current = chain.current
        .then(() => sync.lookOnReturn({ beforeDownload, wentOutOfSight: () => look.outOfSight }))
        .then((result) => caughtUp(result.kind, true))
        .catch(() => {})
        .finally(() => {
          ended = true;
          looking.current.delete(look);
          clearTimeout(shown);
          if (waiting) setReturning((n) => Math.max(0, n - 1));
          if (overlaid) setReturningShown((n) => Math.max(0, n - 1));
        });
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, [sync, caughtUp]);

  // Also while the folder is looked at again after a reconnect or a change of account: a device
  // that was signed out may be behind, and that has to be known before the next edit, as on start.
  const checking = inFlight > 0 || status.rechecking === true || returning > 0;
  const overlay = inFlight > 0 || status.rechecking === true || returningShown > 0;
  useEffect(() => {
    onGating?.(checking);
  }, [onGating, checking]);
  // `inert` blurs whatever was focused, and the second run fires on unlock — i.e. right after the
  // user typed their passphrase — so without this the caret (and the mobile keyboard) is dropped
  // mid-flow and lands nowhere.
  const focusBefore = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (checking) {
      focusBefore.current = document.activeElement as HTMLElement | null;
      return;
    }
    const el = focusBefore.current;
    focusBefore.current = null;
    if (el?.isConnected && el !== document.body) el.focus();
  }, [checking]);

  const openReview = (): void => {
    setTab("settings");
    setReviewRequest((n) => n + 1); // a NEW value every time, so it fires even from Settings
  };

  return (
    <NavContext.Provider value={setTab}>
    <>
      {overlay && <CheckingOverlay />}
      <FailedWriteNotice />
      <div className="min-h-screen bg-slate-50 pb-20 sm:pb-0" inert={checking || undefined}>
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3">
          <h1 tabIndex={-1} className="text-lg font-bold text-slate-800 outline-none">Portfolio</h1>
          <SyncPill />
        </div>
        {/* Desktop tabs */}
        <nav className="mx-auto hidden max-w-4xl gap-1 px-4 sm:flex">
          {TABS.map((t) => (
            <TabButton key={t.id} active={tab === t.id} onClick={() => setTab(t.id)} icon={t.icon}>
              {t.label}
            </TabButton>
          ))}
        </nav>
        <LostDataNotice />
      </header>

      {/* Neither has a button that still works once nothing can be saved here. And a new password isn't
          what brings lost data back. */}
      {!lost && !lostHere && <NoEncryptionBanner onFix={() => setTab("settings")} />}
      {!lost && (
        <SyncNotice
          onReview={openReview}
          onReconnect={reconnect}
          onSettings={() => setTab("settings")}
          onDismissApplied={() => setDismissedApplied(status.appliedVersion ?? null)}
          dismissedApplied={dismissedApplied}
        />
      )}

      {!lost && !lostHere && (
        <RecurringNotices
          plan={plan}
          onShow={(ids) => {
            showEntries({ ids });
            setLedger((n) => n + 1);
            setTab("expenses");
            store.dismissRecurringAdded();
            toMain();
          }}
          onDismiss={() => {
            store.dismissRecurringAdded();
            toMain();
          }}
          onLook={
            tab === "expenses"
              ? undefined
              : () => {
                  setTab("expenses");
                  toMain();
                }
          }
        />
      )}

      <main ref={main} tabIndex={-1} className="mx-auto max-w-4xl px-4 py-6 outline-none">
        {lostHere && tab !== "settings" ? (
          <LostHereScreen
            inDrive={lostHere === "in-drive"}
            onFile={(bytes) => setPlace({ tab: "settings", open: bytes })}
            onDrive={() => setPlace({ tab: "settings", open: "drive" })}
          />
        ) : (
          <>
            {tab === "dashboard" && <Dashboard />}
            {tab === "expenses" && <TransactionsTab key={ledger} startImport={open === "import"} plan={plan} />}
            {tab === "investments" && <Investments startImport={open === "import"} />}
            {tab === "accounts" && <Accounts />}
          </>
        )}
        {tab === "settings" && (
          <Settings
            reviewRequest={reviewRequest}
            onReviewHandled={() => setReviewRequest(0)}
            onReconnect={reconnect}
            open={open === "import" ? undefined : open}
          />
        )}
      </main>

      {/* Mobile bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-10 flex justify-around border-t border-slate-200 bg-white sm:hidden">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] ${
                tab === t.id ? "text-blue-600" : "text-slate-400"
              }`}
            >
              <Icon size={20} />
              {t.label}
            </button>
          );
        })}
      </nav>
      </div>
    </>
    </NavContext.Provider>
  );
}

function TabButton({
  active,
  onClick,
  icon: Icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: LucideIcon;
  children: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition ${
        active
          ? "border-blue-600 text-blue-600"
          : "border-transparent text-slate-500 hover:text-slate-700"
      }`}
    >
      <Icon size={16} />
      {children}
    </button>
  );
}

/** `onGating` reports the startup check to whatever hosts this app. The overlay is
 *  `fixed inset-0` and covers the whole page, but `inert` can only cover this component's own
 *  subtree — anything rendered ALONGSIDE it (the app switcher) stayed keyboard-reachable behind
 *  the overlay, so a tab-and-enter could land the user in another app they could no longer see. */
export function PortfolioApp({ onGating }: { onGating?: (gating: boolean) => void } = {}) {
  return (
    <PortfolioProvider>
      <Shell onGating={onGating} />
    </PortfolioProvider>
  );
}
