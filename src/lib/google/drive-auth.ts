// Google Identity Services token flow + Drive Picker for choosing the shared
// folder. Browser-only. Uses the implicit token flow — CLIENT ID ONLY, never a
// secret (a static app can't hold one, and this flow doesn't need one). Scope is
// the minimal `drive.file`; the Picker grants access to the chosen shared folder
// (incl. files other family members created in it) without a sensitive scope.
//
// That flow gives a token for about an hour and no way to renew it without the user, so a
// Reconnect tap now and then can't be avoided. What this file makes sure of is that the tap is
// ONE tap (the window opens inside it, on the right account), and that a token is only ever used
// for the account this device syncs with: someone with several Google accounts can pick the wrong
// one in Google's window, and syncing as that account would read the folder as empty.

import { FETCH_TIMEOUT_MS } from "../util/http";
import { timeoutSignal } from "../util/timeout-signal";
import { accountOf, bearer, type GoogleAccount } from "./drive-identity";
import type { TokenClient } from "./types";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Thrown when a usable token can't be obtained WITHOUT opening a popup (no valid
 *  stored token in the background, or a 401). Callers use it to surface a
 *  "Reconnect" prompt and to NOT auto-retry — retrying can't succeed without the
 *  user, and would just churn. */
export class SignInRequiredError extends Error {
  constructor(message = "Google sign-in required") {
    super(message);
    this.name = "SignInRequiredError";
  }
}

const GIS_SRC = "https://accounts.google.com/gsi/client";
const GAPI_SRC = "https://apis.google.com/js/api.js";

/** Each script, loaded or still loading: one tag per address, however many ask for it at once. */
const scripts = new Map<string, Promise<void>>();

/** How long one of Google's scripts may take to load. A load that neither finishes nor fails
 *  would otherwise keep the tap that needed it waiting for good, and with it the one sign-in
 *  that can be open at a time. */
const SCRIPT_LOAD_MS = 30_000;

function loadScript(src: string): Promise<void> {
  let script = scripts.get(src);
  if (!script) {
    script = new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.async = true;
      const fail = (): void => {
        clearTimeout(limit);
        scripts.delete(src); // a failed load may be tried again
        el.remove();
        reject(new Error(`failed to load ${src}`));
      };
      const limit = setTimeout(fail, SCRIPT_LOAD_MS);
      el.onload = () => {
        clearTimeout(limit);
        resolve();
      };
      el.onerror = fail;
      document.head.appendChild(el);
    });
    scripts.set(src, script);
  }
  return script;
}

/** Start fetching Google's sign-in script, without showing anything: for the screen where a client
 *  id has just been entered and there is no `GoogleAuth` yet to `warmUp`. The first Connect tap
 *  then finds the script there and Google's window can open inside the tap. Failing is fine: the
 *  tap fetches it instead. */
export function preloadGoogleSignIn(): void {
  void loadScript(GIS_SRC).catch(() => {});
}

/** Google's token client for a client id, in the browser. */
async function googleTokenClient(clientId: string): Promise<TokenClient> {
  try {
    await loadScript(GIS_SRC);
  } catch {
    throw new Error("Couldn't load Google's sign-in. Check your connection, then try again.");
  }
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) throw new Error("Google Identity Services unavailable");
  return oauth2.initTokenClient({
    client_id: clientId,
    scope: DRIVE_SCOPE,
    callback: () => {
      /* replaced per request */
    },
  });
}

/** A sentence for each way Google's window can end without a token. Google reports these as
 *  codes ("popup_closed"), which tell the person reading them nothing. */
function signInFailure(code: string | undefined): string {
  switch (code) {
    case "popup_failed_to_open":
      return "Your browser blocked Google's sign-in window. Allow pop-ups for this site, then try again.";
    case "popup_closed":
      return "Google's sign-in window was closed before it finished. Nothing changed.";
    case "access_denied":
      return "Google sign-in was cancelled. Nothing changed.";
    default:
      return `Google sign-in didn't finish${code ? ` (${code})` : ""}. Try again.`;
  }
}

/** How long a token lasts, in ms. Google sends seconds (as a number, or as text); without a
 *  usable figure a short life is assumed, so the worst case is one early Reconnect rather than a
 *  token that never expires or one that can never be used. */
function lifetimeMs(expiresIn: unknown): number {
  const seconds = Number(expiresIn);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 600) * 1000;
}

/** A token is treated as expired this long before Google says so: a request sent with its last
 *  seconds would be refused on arrival. */
const EXPIRY_MARGIN_MS = 60_000;
/** A sign-in window left open this long is given up on, so its button can be used again. */
const SIGN_IN_TIMEOUT_MS = 120_000;

/** A token Google just handed over, and whose it is. Not in use yet: see `GoogleAuth.keep`. */
export interface Grant {
  token: string;
  /** When it stops working, in ms since the epoch. */
  expiresAt: number;
  account: GoogleAccount;
}

/** What background work (sync, the price sheet) needs from sign-in: the token in use, which is
 *  never obtained by opening a window, and a way to report one that Google refused. */
export type TokenSource = Pick<GoogleAuth, "getToken" | "invalidate">;

/** One request to a Google API as the account this device syncs with. Drive sync and the price
 *  sheet both go through here, so both treat the same two things alike. A token Google no longer
 *  accepts is dropped and reported as "sign in again": never a window opened in the background.
 *  And a request Google never answers is given up on after `timeoutMs`: left waiting, it holds up
 *  every sync queued behind it for the rest of the session. */
export async function googleFetch(auth: TokenSource, url: string, init: RequestInit = {}, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<Response> {
  const token = await auth.getToken();
  const res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), ...bearer(token) }, signal: timeoutSignal(timeoutMs) });
  if (res.status === 401) {
    auth.invalidate(token);
    throw new SignInRequiredError("Google sign-in expired");
  }
  return res;
}

/** What `GoogleAuth` needs from outside. Everything but `account` has a browser default; tests
 *  pass their own. */
export interface AuthDeps {
  /** The account this device syncs with, once one is remembered. Background work is only ever
   *  given that account's token. */
  account: () => GoogleAccount | undefined;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Google's token client for a client id (loading Google's script, in the browser). */
  tokenClient?: (clientId: string) => Promise<TokenClient>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** The token in use, as kept in memory and in localStorage. */
interface Kept {
  token: string;
  expiresAt: number;
  /** Whose it is. A token is only used while this is the account the device syncs with. */
  accountId: string;
}

/** Holds the Google access token. It is PERSISTED across reloads (localStorage) so a page refresh
 *  reuses a still-valid token, and shared with the app's other tabs the same way.
 *
 *  A fresh token can only come from Google's popup, and a popup is opened ONLY on an explicit
 *  user action (`request`). Background callers (`getToken`) reuse the kept token or fail, never a
 *  popup: that is what keeps the account chooser off every refresh, and off the browsers (notably
 *  Windows Chrome) where a silent popup misbehaves.
 *
 *  Getting a token and using it are two steps. `request` says whose the new token is, the caller
 *  decides whether that account may sync on this device, and only then `keep` puts it to use. */
export class GoogleAuth {
  private readonly clientId: string;
  private readonly storeKey: string;
  private readonly account: () => GoogleAccount | undefined;
  private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
  private readonly tokenClient: (clientId: string) => Promise<TokenClient>;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private client: TokenClient | null = null;
  private loading: Promise<TokenClient> | null = null;
  private kept: Kept | null = null;
  /** The one sign-in window that may be open (Google's client has a single callback slot). */
  private asking: { key: string; grant: Promise<Grant> } | null = null;

  constructor(clientId: string, deps: AuthDeps) {
    this.clientId = clientId;
    this.storeKey = `pf-gtoken-${clientId}`;
    this.account = deps.account;
    this.storage = deps.storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
    this.tokenClient = deps.tokenClient ?? googleTokenClient;
    this.fetchImpl = deps.fetchImpl ?? ((...args) => fetch(...args));
    this.now = deps.now ?? Date.now;
  }

  /** Get Google's sign-in ready ahead of the first tap, without showing anything. A browser lets
   *  a popup open only from the tap itself; if Google's script still has to load inside the tap,
   *  the browser no longer connects the two and blocks the window (Safari does). */
  warmUp(): Promise<void> {
    return this.loadClient().then(
      () => undefined,
      () => undefined, // offline now: the first tap loads it instead
    );
  }

  private loadClient(): Promise<TokenClient> {
    if (!this.loading) {
      this.loading = this.tokenClient(this.clientId).then(
        (client) => (this.client = client),
        (e: unknown) => {
          this.loading = null; // a failed load may be tried again
          throw e;
        },
      );
    }
    return this.loading;
  }

  private usable(k: Kept | null): k is Kept {
    return k !== null && k.accountId === this.account()?.id && this.now() < k.expiresAt - EXPIRY_MARGIN_MS;
  }

  /** What localStorage holds, when it is a token record. One from before tokens recorded their
   *  account isn't: whose it is can't be known, so it is never used. */
  private stored(): Kept | null {
    try {
      const raw = this.storage?.getItem(this.storeKey);
      if (!raw) return null;
      const v = JSON.parse(raw) as Partial<Kept> | null;
      return v && typeof v.token === "string" && typeof v.accountId === "string" && Number.isFinite(v.expiresAt)
        ? { token: v.token, expiresAt: v.expiresAt as number, accountId: v.accountId }
        : null;
    } catch {
      return null; // unreadable entry, or storage is off (private mode)
    }
  }

  /** The token for background work (sync, the price sheet): the one kept for the account this
   *  device syncs with, by this tab or, once this tab's has run out, by another. NEVER opens a
   *  window: with no such token it throws `SignInRequiredError`, and the UI offers Reconnect. */
  async getToken(): Promise<string> {
    if (!this.usable(this.kept)) this.kept = this.stored();
    if (!this.usable(this.kept)) throw new SignInRequiredError();
    return this.kept.token;
  }

  /** Could background work get a token right now? */
  signedIn(): boolean {
    return this.usable(this.kept) || this.usable(this.stored());
  }

  /**
   * Ask Google for a token in its sign-in window, and find out whose it is. Only ever from a tap
   * (Connect, Reconnect, choosing another account). `hint` pre-selects that account, so reconnecting
   * is one tap and the chooser doesn't invite a wrong pick; `choose` shows the chooser instead.
   *
   * The grant is not in use yet: the caller checks the account, then calls `keep`.
   */
  request(opts: { hint?: string; choose?: boolean } = {}): Promise<Grant> {
    const key = opts.choose ? "choose" : `hint:${opts.hint ?? ""}`;
    if (this.asking) {
      // One window at a time. A second tap on the same button joins the window that is open; a
      // different request can't, and must not be answered with that one's account.
      if (this.asking.key === key) return this.asking.grant;
      return Promise.reject(new Error("Finish with the Google window that's already open first."));
    }
    const grant = this.ask(opts);
    this.asking = { key, grant };
    const closed = (): void => {
      if (this.asking?.grant === grant) this.asking = null;
    };
    grant.then(closed, closed);
    return grant;
  }

  private ask(opts: { hint?: string; choose?: boolean }): Promise<Grant> {
    // With Google's client ready (see `warmUp`) the window opens right here, in the same turn as
    // the tap. Nothing may be awaited before it.
    const token = this.client ? this.openWindow(this.client, opts) : this.loadClient().then((c) => this.openWindow(c, opts));
    return token.then(async (t) => {
      try {
        return { ...t, account: await accountOf(t.token, this.fetchImpl) };
      } catch {
        // Whose token it is stays unknown, so it is dropped rather than used.
        throw new Error("Signed in, but couldn't confirm which Google account that was. Check your connection and try again.");
      }
    });
  }

  private openWindow(client: TokenClient, opts: { hint?: string; choose?: boolean }): Promise<{ token: string; expiresAt: number }> {
    return new Promise((resolve, reject) => {
      // Settle exactly once. Google reports a cancelled, closed or blocked window through
      // error_callback; the timer is a generous backstop so a window that never reports can't
      // wedge its button for good (the user paces the dialog).
      let done = false;
      const settle = (fn: () => void): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => settle(() => reject(new Error("Google sign-in took too long. Try again."))), SIGN_IN_TIMEOUT_MS);
      client.callback = (resp) =>
        settle(() => {
          if (resp.error || !resp.access_token) reject(new Error(signInFailure(resp.error)));
          else resolve({ token: resp.access_token, expiresAt: this.now() + lifetimeMs(resp.expires_in) });
        });
      client.error_callback = (err) => settle(() => reject(new Error(signInFailure(err?.type ?? err?.message))));
      // An empty prompt reuses the consent already given, so with a hint the window closes by
      // itself; "select_account" always shows the chooser.
      client.requestAccessToken(opts.choose ? { prompt: "select_account" } : { prompt: "", ...(opts.hint ? { login_hint: opts.hint } : {}) });
    });
  }

  /** Put a grant to use: from now on background work runs as this account, in this tab and the
   *  app's other tabs. Only for a grant whose account the caller has accepted. */
  keep(grant: Grant): void {
    this.kept = { token: grant.token, expiresAt: grant.expiresAt, accountId: grant.account.id };
    try {
      this.storage?.setItem(this.storeKey, JSON.stringify(this.kept));
    } catch {
      /* private mode / quota: this tab still has it in memory */
    }
  }

  /** Forget `token` after Google refused it (a 401), so the UI asks for Reconnect. Only that
   *  token: a newer one kept since, by this tab or another, is left alone. */
  invalidate(token: string): void {
    if (this.kept?.token === token) this.kept = null;
    try {
      if (this.stored()?.token === token) this.storage?.removeItem(this.storeKey);
    } catch {
      /* ignore */
    }
  }
}

interface PickerView {
  setSelectFolderEnabled: (b: boolean) => PickerView;
  setIncludeFolders: (b: boolean) => PickerView;
  setMimeTypes: (s: string) => PickerView;
}
interface PickerInstance {
  setVisible: (v: boolean) => void;
}
interface PickerBuilder {
  addView: (v: PickerView) => PickerBuilder;
  setOAuthToken: (t: string) => PickerBuilder;
  setDeveloperKey: (k: string) => PickerBuilder;
  setTitle: (t: string) => PickerBuilder;
  setCallback: (cb: (data: { action: string; docs?: Array<{ id: string; name?: string }> }) => void) => PickerBuilder;
  build: () => PickerInstance;
}
interface PickerNs {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new (viewId: unknown) => PickerView;
  ViewId: { FOLDERS: unknown };
  Action: { PICKED: string; CANCEL: string };
}

/** Show the Drive Picker restricted to folders; resolve the chosen folder. */
export async function pickFolder(
  apiKey: string,
  accessToken: string,
): Promise<{ id: string; name: string } | null> {
  await loadScript(GAPI_SRC);
  await new Promise<void>((resolve, reject) => {
    if (!window.gapi) {
      reject(new Error("gapi unavailable"));
      return;
    }
    // The same limit for the picker's own code, which this call fetches.
    const limit = setTimeout(() => reject(new Error("Google's folder picker didn't load. Check your connection, then try again.")), SCRIPT_LOAD_MS);
    window.gapi.load("picker", () => {
      clearTimeout(limit);
      resolve();
    });
  });
  const picker = (window.google as { picker?: PickerNs } | undefined)?.picker;
  if (!picker) throw new Error("Google Picker unavailable");

  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.FOLDERS)
      .setSelectFolderEnabled(true)
      .setIncludeFolders(true);
    const instance = new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .setTitle("Choose the shared portfolio folder")
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED && data.docs?.[0]) {
          resolve({ id: data.docs[0].id, name: data.docs[0].name ?? "folder" });
        } else if (data.action === picker.Action.CANCEL) {
          resolve(null);
        }
      })
      .build();
    instance.setVisible(true);
  });
}
