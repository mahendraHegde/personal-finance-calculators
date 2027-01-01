// Tests for staying connected to Google without ever syncing as the wrong account: the token
// holder, the "whose token is this" checks, and the sync controller's connect, reconnect and
// change-of-account flows. The flows run the real controller, sync engine and Drive provider
// against a pretend Google (see _fake-google.ts), and are checked by what ended up in which
// folder and on which device.

import { createEncryptedCodec } from "../src/lib/crypto/codec";
import { deriveKey, newSalt } from "../src/lib/crypto/vault";
import { GoogleAuth, googleFetch, SignInRequiredError } from "../src/lib/google/drive-auth";
import { accountOf, canOpen, WrongAccountError, type GoogleAccount } from "../src/lib/google/drive-identity";
import { DriveFullError, DriveSyncProvider, folderHasSyncData, parseMoveNotice } from "../src/lib/google/drive-provider";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { planImport } from "../src/features/portfolio/domain/import/holdings";
import { NO_ANSWERS, reviewedPlan } from "../src/features/portfolio/domain/import/review";
import { planTransactionImport, toCanonicalTxnRows } from "../src/features/portfolio/domain/import/transactions";
import { AUTO_VALUATION_NOTE } from "../src/features/portfolio/domain/marks";
import type { Transaction } from "../src/features/portfolio/model/types";
import { createPortfolioStore, SyncTargetChangedError } from "../src/features/portfolio/state/store";
import type { StartupCheck } from "../src/features/portfolio/state/sync-controller";
import { accountSwitchPlan, accountSwitchSummary, asksForFoldersPassword, humanError, syncSituation } from "../src/features/portfolio/ui/sync-readings";
import { SyncEngine, type SyncEngineOptions } from "../src/lib/sync/engine";
import { DELETION_CAP } from "../src/lib/sync/deletions";
import { conflictKey } from "../src/lib/sync/merge";
import { parseCsvTable } from "../src/lib/util/csv";
import { isNetworkFailure } from "../src/lib/util/http";
import { API_KEY, CLIENT_ID, FakeWindow, device, memoryStorage, openAgain, pretendGoogle, settle, type Device, type FakeGoogle, type FileKind, type TokenStore } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

/** What `work` failed with, or null when it didn't. */
async function failure(work: () => Promise<unknown>): Promise<Error | null> {
  try {
    await work();
    return null;
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}
const text = (e: Error | null): string => e?.message ?? "(it did not fail)";
/** `work`, or a failure when it hasn't ended within a moment. For checks on something that is
 *  meant to end: if it never does, the check fails rather than this file hanging. */
const soon = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([work, new Promise<never>((_, fail) => setTimeout(() => fail(new Error("(it never ended)")), 500))]);

// ---------------------------------------------------------------------------
// The token holder (GoogleAuth)
// ---------------------------------------------------------------------------

/** A token holder for one tab, and the account its device syncs with (`device.account`). */
function tab(google: FakeGoogle, tokens: TokenStore = memoryStorage(), account?: GoogleAccount) {
  const window = new FakeWindow(google);
  const device = { account };
  const auth = new GoogleAuth(CLIENT_ID, {
    account: () => device.account,
    storage: tokens,
    tokenClient: async () => window.client,
    fetchImpl: google.fetch,
    now: () => google.now,
  });
  return { auth, window, device };
}

section("[google/auth] Reconnect opens Google's window on the remembered account; changing account shows the chooser");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const { auth, window } = tab(google);
  window.signsIn(b);
  const grant = await auth.request({ hint: b.email });
  eq(JSON.stringify(window.asked[0]), JSON.stringify({ prompt: "", login_hint: b.email }), "a reconnect names the account and asks for no chooser");
  eq(grant.account.id, b.id, "the grant says whose token it is");
  eq(grant.account.email, b.email, "…with the address to show");
  await auth.request({ choose: true });
  eq(JSON.stringify(window.asked[1]), JSON.stringify({ prompt: "select_account" }), "choosing another account always shows Google's chooser, with no account pre-selected");
  await auth.request();
  eq(JSON.stringify(window.asked[2]), JSON.stringify({ prompt: "" }), "a first connection has no account to name");
}

section("[google/auth] with Google's sign-in loaded ahead, the window opens inside the tap");
{
  // A browser only lets a popup open from the tap itself. If anything is awaited first, the
  // window is blocked (Safari) and Reconnect becomes two taps or none.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const { auth, window } = tab(google);
  await auth.warmUp();
  window.staysOpen();
  const asking = auth.request({ hint: b.email });
  eq(window.asked.length, 1, "the window was asked for before request() returned");
  window.signsIn(b);
  window.answer();
  eq((await asking).account.id, b.id, "…and the same request gets the answer");
}

section("[google/auth] a new token is not in use until it is kept, and then only for the account this device syncs with");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  const tokens = memoryStorage();
  const { auth, window, device } = tab(google, tokens, b);
  window.signsIn(b);
  const grant = await auth.request();
  ok(!auth.signedIn(), "after the window closes, background work still has no token");
  ok((await failure(() => auth.getToken())) instanceof SignInRequiredError, "…asking for one says sign-in is required");
  eq(tokens.entries().length, 0, "…and nothing was written for the app's other tabs");
  auth.keep(grant);
  ok(auth.signedIn(), "once kept, it is in use");
  eq(await auth.getToken(), grant.token, "…and it is the token background work gets");
  device.account = a;
  ok(!auth.signedIn(), "a token for b is not used on a device that syncs as a");
  ok((await failure(() => auth.getToken())) instanceof SignInRequiredError, "…not even when asked for directly");
  device.account = undefined;
  ok(!auth.signedIn(), "nor on a device that hasn't said which account it syncs with");
  device.account = b;
  eq(await auth.getToken(), grant.token, "it is used again once the device syncs as b");
}

section("[google/auth] a token stops being used shortly before Google stops accepting it");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const { auth, window } = tab(google, memoryStorage(), b);
  window.signsIn(b, 3600);
  auth.keep(await auth.request());
  google.now += 3500_000;
  ok(auth.signedIn(), "still used with 100 seconds left");
  google.now += 90_000;
  ok(!auth.signedIn(), "not used with 10 seconds left: a request sent now would be refused on arrival");
}

section("[google/auth] a token's lifetime is never taken on trust");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const { auth, window } = tab(google);
  const life = async (reported: number | string | undefined | null): Promise<number> => {
    // `null` stands for Google leaving the figure out (undefined would mean "use the default").
    window.signsIn(b, reported as number | string | undefined);
    return (await auth.request()).expiresAt - google.now;
  };
  eq(await life(3599), 3_599_000, "seconds as a number");
  eq(await life("3599"), 3_599_000, "seconds as text");
  for (const odd of [null, "soon", 0, -30, Number.NaN, Number.POSITIVE_INFINITY]) {
    const ms = await life(odd);
    ok(Number.isFinite(ms) && ms > 0 && ms <= 3600_000, `"${String(odd)}" gives a short, finite life (${ms / 1000}s), never none and never forever`);
  }
}

section("[google/auth] what an earlier version, or anything else, left in storage is not trusted");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const key = `pf-gtoken-${CLIENT_ID}`;
  const held = (stored: string): boolean => {
    const tokens = memoryStorage();
    tokens.setItem(key, stored);
    return tab(google, tokens, b).auth.signedIn();
  };
  const token = google.token(b);
  const expiresAt = google.now + 3000_000;
  ok(held(JSON.stringify({ token, expiresAt, accountId: b.id })), "a token recorded for this account is used");
  ok(!held(JSON.stringify({ token, expiresAt })), "one recorded before accounts were noted is not: whose it is can't be known");
  ok(!held(JSON.stringify({ token, expiresAt, accountId: "id-of-a@example.com" })), "nor one recorded for another account");
  ok(!held(JSON.stringify({ token, accountId: b.id })), "nor one with no expiry");
  ok(!held(JSON.stringify({ token, expiresAt: String(expiresAt), accountId: b.id })), "nor one whose expiry is text rather than a time");
  ok(!held("not json"), "an unreadable entry is ignored");
  ok(!held("null"), "…so is an empty one");

  // Private browsing: storage refuses everything.
  const refusing: TokenStore = {
    getItem: () => {
      throw new Error("storage is off");
    },
    setItem: () => {
      throw new Error("storage is off");
    },
    removeItem: () => {
      throw new Error("storage is off");
    },
  };
  const { auth, window } = tab(google, refusing, b);
  ok(!auth.signedIn(), "with storage off, nothing is found and nothing breaks");
  window.signsIn(b);
  const grant = await auth.request();
  auth.keep(grant);
  eq(await auth.getToken(), grant.token, "…and a token is still kept for this tab");
  window.signsIn(b);
  const newer = await auth.request();
  auth.keep(newer);
  auth.invalidate(grant.token);
  eq(await auth.getToken(), newer.token, "…and dropping an older, refused token leaves it in use");
  auth.invalidate(newer.token);
  ok(!auth.signedIn(), "…until it is itself dropped");
}

section("[google/auth] the app's tabs share one token, and a refused token takes only itself down");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const tokens = memoryStorage();
  const one = tab(google, tokens, b);
  const two = tab(google, tokens, b);
  one.window.signsIn(b);
  const first = await one.auth.request();
  one.auth.keep(first);
  eq(await two.auth.getToken(), first.token, "a tab that never signed in uses the token another tab kept");

  google.now += 3590_000; // the first token has all but run out
  ok(!one.auth.signedIn() && !two.auth.signedIn(), "both tabs need a reconnect once it runs out");
  two.window.signsIn(b);
  const second = await two.auth.request();
  two.auth.keep(second);
  eq(await one.auth.getToken(), second.token, "reconnecting in one tab reconnects the other");

  // Google refuses the OLD token for a request the first tab sent late.
  one.auth.invalidate(first.token);
  eq(await one.auth.getToken(), second.token, "dropping a refused token leaves the newer one in use");
  eq(await two.auth.getToken(), second.token, "…in every tab");
  ok(tab(google, tokens, b).auth.signedIn(), "…including one opened afterwards");
  two.auth.invalidate(second.token);
  ok(!two.auth.signedIn(), "dropping the token in use signs that tab out");
  eq(tokens.entries().length, 0, "…and removes it for tabs that open later");
}

section("[google/auth] one sign-in window at a time");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  const { auth, window } = tab(google);
  await auth.warmUp();
  window.staysOpen();
  const first = auth.request({ hint: b.email });
  const again = auth.request({ hint: b.email });
  eq(window.asked.length, 1, "a second tap on the same button opens no second window");
  const other = await failure(() => soon(auth.request({ choose: true })));
  ok(/already open/.test(text(other)), `a different request is turned away while it is open: "${text(other)}"`);
  eq(window.asked.length, 1, "…without opening anything");
  window.signsIn(b);
  window.answer();
  eq((await soon(first)).token, (await soon(again)).token, "both taps get the one answer");
  window.signsIn(a);
  eq((await soon(auth.request({ choose: true }))).account.id, a.id, "once it has closed, a new request opens a new window");
  eq(window.asked.length, 2, "…exactly one more");
}

section("[google/auth] a sign-in that doesn't finish says why in plain words, and changes nothing");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const tokens = memoryStorage();
  const { auth, window } = tab(google, tokens, b);
  /** One tap. Every one of these ends, with a token or a reason: one that never does fails its check. */
  const ask = () => soon(auth.request());

  window.fails("popup_closed");
  const closed = text(await failure(() => ask()));
  ok(/closed/.test(closed) && !closed.includes("popup_closed"), `a closed window: "${closed}"`);
  window.fails("popup_failed_to_open");
  const blocked = text(await failure(() => ask()));
  ok(/pop-ups/.test(blocked) && !blocked.includes("popup_failed_to_open"), `a blocked window says how to fix it: "${blocked}"`);
  window.refuses("access_denied");
  const denied = text(await failure(() => ask()));
  ok(/cancelled/.test(denied) && !denied.includes("access_denied"), `consent refused: "${denied}"`);
  window.refuses("access_denied", b);
  ok(/cancelled/.test(text(await failure(() => ask()))), "an answer that carries an error is a refusal, even with a token attached");
  window.refuses("");
  const empty = text(await failure(() => ask()));
  ok(/didn't finish/.test(empty), `an answer with neither a token nor a reason is a sign-in that didn't finish, not a token to look up: "${empty}"`);
  window.fails("something_new");
  const unknown = text(await failure(() => ask()));
  ok(/Try again/.test(unknown) && unknown.includes("something_new"), `a code nobody has seen is passed on, so it can be reported: "${unknown}"`);

  // Signed in, but Google can't be asked whose token it is.
  window.signsIn(b);
  google.trouble = { kind: "offline" };
  const unconfirmed = text(await failure(() => ask()));
  google.trouble = null;
  ok(/couldn't confirm which Google account/.test(unconfirmed), `a token nobody can vouch for is refused: "${unconfirmed}"`);

  ok(!auth.signedIn(), "after all of that, no token is in use");
  eq(tokens.entries().length, 0, "…and none was stored");
  window.signsIn(b);
  auth.keep(await ask());
  ok(auth.signedIn(), "and the next attempt works: a failed one never wedges the button");
}

// ---------------------------------------------------------------------------
// Whose token is it, and what can it open
// ---------------------------------------------------------------------------

/** A Drive that gives one fixed answer, for the answers the pretend Google never gives. */
const answering = (status: number, body: unknown): typeof fetch => async () => new Response(JSON.stringify(body), { status });
/** …and one that answers with text that isn't JSON: a page from something between here and Google. */
const saying = (status: number, body: string): typeof fetch => async () => new Response(body, { status });

section("[google/identity] the account behind a token is asked of Google, never guessed");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const who = await accountOf(google.token(b), google.fetch);
  eq(who.id, b.id, "Drive's id for the account: what accounts are compared by");
  eq(who.email, b.email, "…and its address");
  ok((await failure(() => accountOf("a token Google never issued", google.fetch))) !== null, "a token Google refuses has no account");
  ok((await failure(() => accountOf("t", answering(200, { user: { emailAddress: "b@example.com" } })))) !== null, "an answer without the id is not an account");
  ok((await failure(() => accountOf("t", answering(200, { user: { permissionId: "1" } })))) !== null, "…nor one without the address");
  ok((await failure(() => accountOf("t", answering(200, {})))) !== null, "…nor an empty one");
  // Accounts are compared by id: two answers with a blank id would read as the same account.
  ok((await failure(() => accountOf("t", answering(200, { user: { permissionId: "", emailAddress: "b@example.com" } })))) !== null, "…nor one whose id is blank");
  ok((await failure(() => accountOf("t", answering(200, { user: { permissionId: "1", emailAddress: "" } })))) !== null, "…nor one whose address is blank");
  google.trouble = { kind: "offline" };
  ok((await failure(() => accountOf(google.token(b), google.fetch))) !== null, "offline, there is no answer rather than a guess");
}

section("[google/identity] 'this account can't open the folder' is only ever Google's own answer");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.open("F1", b);
  eq(await canOpen(google.token(b), "F1", google.fetch), "yes", "the account that opened the folder can open it");
  eq(await canOpen(google.token(a), "F1", google.fetch), "no", "another account can't");
  eq(await canOpen("t", "F1", answering(403, { error: { errors: [{ reason: "appNotAuthorizedToFile" }] } })), "no", "a 403 that says the app has no access to the file is a no");
  // Everything below says nothing about the account, and must not be read as "wrong account".
  for (const kind of ["offline", "server-error", "rate-limit"] as const) {
    google.trouble = { kind };
    eq(await canOpen(google.token(b), "F1", google.fetch), "unknown", `${kind}: not known`);
  }
  google.trouble = null;
  eq(await canOpen("t", "F1", answering(403, { error: { errors: [{ reason: "rateLimitExceeded" }] } })), "unknown", "the other spelling of 'slow down': not known");
  eq(await canOpen("t", "F1", answering(401, {})), "unknown", "a refused token: not known");
  eq(await canOpen("t", "F1", answering(429, {})), "unknown", "too many requests: not known");
  eq(await canOpen("t", "F1", answering(403, { error: { errors: [{ reason: "insufficientFilePermissions" }] } })), "no", "a 403 that says the account lacks permission for the file is a no");
  eq(await canOpen("t", "F1", answering(404, { error: { code: 404, message: "File not found: F1." } })), "no", "Google's own 'no such file', with no reason word beside it, is a no");
  // A 403 or a 404 is not enough by itself: only Google's own words about THIS account and file are.
  for (const reason of ["accessNotConfigured", "dailyLimitExceeded", "quotaExceeded", "domainPolicy", "a reason nobody has seen yet"]) {
    eq(await canOpen("t", "F1", answering(403, { error: { errors: [{ reason }] } })), "unknown", `a 403 for "${reason}" says nothing about the account: not known`);
  }
  eq(await canOpen("t", "F1", answering(403, { error: { code: 403, message: "Forbidden" } })), "unknown", "a 403 from Google that gives no reason: not known");
  eq(await canOpen("t", "F1", saying(403, "")), "unknown", "a 403 with nothing in it: not known");
  eq(await canOpen("t", "F1", saying(403, "<html><body>Access denied by your network</body></html>")), "unknown", "a 403 page from something in between: not known");
  eq(await canOpen("t", "F1", saying(404, "<html><body>Not Found</body></html>")), "unknown", "a 404 page that isn't Google's answer: not known");
  eq(await canOpen("t", "F1", saying(404, "")), "unknown", "a 404 with nothing in it: not known");
  eq(await canOpen("t", "F1", answering(404, {})), "unknown", "a 404 whose body isn't Google's error: not known");
  eq(await canOpen("t", "F1", answering(404, ["notFound"])), "unknown", "…in whatever shape");
  eq(await canOpen("t", "F1", answering(404, { error: "not found" })), "unknown", "…or with an 'error' that isn't Google's");
  // A question Drive never answers must not keep Reconnect waiting for good.
  let signal: unknown;
  const watching: typeof fetch = (input, init) => {
    signal = init?.signal;
    return google.fetch(input, init);
  };
  await canOpen(google.token(b), "F1", watching);
  ok(signal instanceof AbortSignal, "the question is sent with a signal that cuts it off");
}

section("[google/identity] does a folder already hold synced data?");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  google.folder("F2", "New home", a);
  google.open("F2", a);
  const token = google.token(a);
  eq(await folderHasSyncData(token, "F2", google.fetch), false, "an empty folder doesn't");
  const note = google.drop("F2", { name: "moved.json", appProperties: { pfApp: "portfolio-moved" }, body: new Uint8Array() });
  eq(await folderHasSyncData(token, "F2", google.fetch), false, "a 'sync moved' note alone is not data");
  google.drop("F2", { name: "holiday.jpg", appProperties: {}, body: new Uint8Array() });
  eq(await folderHasSyncData(token, "F2", google.fetch), false, "nor is somebody's photo");
  const keyring = google.drop("F2", { name: "k", appProperties: { pfApp: "portfolio-keyring" }, body: new Uint8Array() });
  eq(await folderHasSyncData(token, "F2", google.fetch), true, "a password file is: somebody set sync up here");
  google.drop("F2", { name: "s", appProperties: { pfApp: "portfolio" }, body: new Uint8Array() });
  eq(await folderHasSyncData(token, "F2", google.fetch), true, "…and so is a snapshot");
  ok(note.id !== keyring.id, "(each file has its own id)");
  google.folder("F6", "Old backups", a);
  google.open("F6", a);
  const binned = google.drop("F6", { name: "s", appProperties: { pfApp: "portfolio" }, body: new Uint8Array(), trashed: true });
  eq(await folderHasSyncData(token, "F6", google.fetch), false, "a snapshot in Drive's bin is not data: sync doesn't read it either");
  binned.trashed = false;
  eq(await folderHasSyncData(token, "F6", google.fetch), true, "a snapshot on its own is, with no password file beside it");
  eq(await folderHasSyncData("t", "F6", answering(200, {})), false, "an answer with no list of files is read as no files, as the sync listing reads it");
  eq(await folderHasSyncData("t", "F6", answering(200, { files: "many" })), false, "…and so is a list that isn't one");
  // Drive may answer a filtered listing with an empty page and a token for the next one.
  const askedFor: string[] = [];
  const inPages = (...pages: unknown[]): typeof fetch => {
    askedFor.length = 0;
    return async (input) => {
      askedFor.push(new URL(String(input)).searchParams.get("pageToken") ?? "first");
      return new Response(JSON.stringify(pages[askedFor.length - 1] ?? {}), { status: 200 });
    };
  };
  const laterPage = inPages({ files: [], nextPageToken: "p2" }, { files: [], nextPageToken: "p3" }, { files: [{ id: "x" }] });
  eq(await folderHasSyncData("t", "F6", laterPage), true, "a file on a later page is data: an empty first page is not an empty folder");
  eq(askedFor.join(" "), "first p2 p3", "…each page asked for with the token Drive gave for it");
  eq(await folderHasSyncData("t", "F6", inPages({ files: [], nextPageToken: "p2" }, { files: [] })), false, "pages that run out without a file are an empty folder");
  eq(askedFor.join(" "), "first p2", "…and nothing is asked after the last one");
  eq(await folderHasSyncData("t", "F6", inPages({ files: [{ id: "x" }], nextPageToken: "p2" })), true, "a file on the first page settles it");
  eq(askedFor.join(" "), "first", "…without reading on");
  let pagesSent = 0;
  const endless: typeof fetch = async () => {
    // (Stops by itself well past any sane limit, so a reader with no limit fails here, not hangs.)
    if (++pagesSent > 500) throw new Error("still being asked for pages after 500 of them");
    return new Response(JSON.stringify({ files: [], nextPageToken: "more" }), { status: 200 });
  };
  const gaveUp = text(await failure(() => soon(folderHasSyncData("t", "F6", endless))));
  ok(/didn't finish/.test(gaveUp), `a listing that keeps promising another page is given up on, neither waited on for good nor read as empty: "${gaveUp}"`);
  google.trouble = { kind: "offline" };
  ok((await failure(() => folderHasSyncData(token, "F2", google.fetch))) !== null, "when Drive can't be asked, there is no answer: 'empty' is never assumed");
}

section("[google/identity] a 'sync moved' note is read as untrusted text");
{
  const bytes = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));
  const good = { at: "2026-12-06T09:00:00.000Z", deviceId: "phone", to: "a@example.com" };
  eq(JSON.stringify(parseMoveNotice(bytes(good))), JSON.stringify(good), "a note is read back as written");
  eq(parseMoveNotice(bytes({ ...good, to: "" })), null, "no destination: not a note");
  eq(parseMoveNotice(bytes({ ...good, to: 7 })), null, "a destination that isn't text: not a note");
  eq(parseMoveNotice(bytes({ ...good, at: "last Tuesday" })), null, "no readable date: not a note");
  eq(parseMoveNotice(bytes([good])), null, "a list: not a note");
  eq(parseMoveNotice(bytes("{ not json")), null, "not JSON: not a note");
  eq(parseMoveNotice(new Uint8Array([0xff, 0xfe, 0x00])), null, "not text: not a note");
  const long = parseMoveNotice(bytes({ ...good, to: "x".repeat(5000) }));
  ok(long !== null && long.to.length <= 120, "text that will be shown on screen is cut to a sane length");
}

// ---------------------------------------------------------------------------
// Devices, folders and accounts: the sync controller's flows
// ---------------------------------------------------------------------------

const PASSWORD = "the family password";

const row = (id: string): Transaction => ({
  id, date: "2026-01-01", type: "expense", accountId: "A1", personId: "p1",
  amount: 100, currency: "INR", updatedAt: "2026-01-01T00:00:00.000Z",
});
/** The transactions on a device, as a sorted list of ids. */
const rows = (d: Device): string => d.store.getState().transactions.map((t) => t.id).sort().join(",");
const drive = (d: Device) => d.store.getState().settings.drive;
/** The ids of the files in a folder: what "nothing was written or deleted" is checked against. */
const fileIds = (google: FakeGoogle, folder: string, kind?: FileKind): string => google.files(folder, kind).map((f) => f.id).sort().join(",");
/** The snapshot files in a folder that were written by `d`. */
const publishedBy = (google: FakeGoogle, folder: string, d: Device): number =>
  google.files(folder, "portfolio").filter((f) => f.appProperties.deviceId === d.store.getState().settings.deviceId).length;

/** Type rows into a device, without publishing them. */
async function add(d: Device, ...ids: string[]): Promise<void> {
  if (d.store.getState().people.length === 0) {
    await d.store.savePerson({ id: "p1", name: "Ravi" });
    await d.store.saveAccount({ id: "A1", name: "HDFC", type: "bank", currency: "INR", personId: "p1" });
  }
  for (const id of ids) await d.store.saveTransaction(row(id));
}

/** A new device set up the way a person would: connect Google as `account`, pick `folder`, enter
 *  the password, load what the folder holds, then type `ids` and let them sync. */
async function connected(google: FakeGoogle, account: GoogleAccount, folder: string, ids: string[] = [], password = PASSWORD): Promise<Device> {
  const d = await device(google);
  d.window.signsIn(account);
  d.picker.picks(folder);
  await d.sync.connectFolder(API_KEY);
  await d.sync.setupVault(password);
  await d.sync.startupCheck();
  if (ids.length > 0) {
    await add(d, ...ids);
    await d.sync.syncNow();
  }
  return d;
}

/** What a folder holds, as a brand-new device joining it with the password would load it. */
async function holds(google: FakeGoogle, account: GoogleAccount, folder: string, password = PASSWORD): Promise<string> {
  return rows(await connected(google, account, folder, [], password));
}

/** What the change-account steps ask before anything else: is this device settled with the folder
 *  it is about to leave? "ok", or the reason it is not. */
async function settled(d: Device): Promise<string> {
  const ready = await d.sync.readyToLeave();
  return ready.ok ? "ok" : ready.why;
}

/** The time `seconds` from now, as a device writes it on a note it leaves. */
const fromNow = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString();

/** The token a device's background work would use right now, or "none". */
async function tokenInUse(d: Device): Promise<string> {
  const stored = d.tokens.entries()[0];
  return d.sync.signedIn() && stored ? (JSON.parse(stored) as { token: string }).token : "none";
}

/** The token on a device stops working, as it does about an hour after every sign-in. */
function anHourPasses(google: FakeGoogle): void {
  google.now += 3600_000;
}

section("[google/connect] the first account connected is the one this device syncs with");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  const folder = await phone.sync.connectFolder(API_KEY);
  eq(folder?.id, "F1", "the picked folder is connected");
  eq(drive(phone)?.account?.id, b.id, "the account is remembered by Drive's id for it");
  eq(drive(phone)?.account?.email, b.email, "…with its address, to show and to reconnect with");
  eq(drive(phone)?.clientId, CLIENT_ID, "…and the rest of the Drive settings are still there");
  ok(phone.sync.signedIn(), "sync can reach Google");
  eq(JSON.stringify(phone.sync.syncAccount()), JSON.stringify(b), "syncAccount() reports it");
}

section("[google/reconnect] one tap, the same account, and sync picks up where it stopped");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  ok(!phone.sync.signedIn(), "an hour on, the token has run out");
  eq((await phone.sync.startupCheck()).kind, "unavailable", "the look at the folder on opening the app can't happen");
  const offline = phone.sync.getStatus().lastCheck;
  ok(!!offline && "unreachable" in offline, "…and the status says the folder couldn't be reached");
  eq(phone.sync.getStatus().needsAuth, true, "…with Reconnect as the thing to do");
  await add(phone, "two"); // typed while disconnected

  let heldEditing = false;
  const stop = phone.sync.subscribe(() => {
    if (phone.sync.getStatus().rechecking) heldEditing = true;
  });
  phone.window.signsIn(b);
  const windows = phone.window.asked.length;
  const check = await phone.sync.reconnect();
  stop();
  eq(phone.window.asked.length, windows + 1, "Reconnect opens Google's window once");
  eq(JSON.stringify(phone.window.asked.at(-1)), JSON.stringify({ prompt: "", login_hint: b.email }), "…on the remembered account, with no chooser to mis-pick in");
  eq(check.kind, "up-to-date", "the folder is looked at again straight away");
  ok(heldEditing, "…with editing held while it is, as on start");
  eq(phone.sync.getStatus().rechecking, false, "…and released after");
  const seen = phone.sync.getStatus().lastCheck;
  ok(!!seen && "behind" in seen && seen.behind === 0, "the 'couldn't reach the folder' reading is replaced by a real one");
  ok(!phone.sync.getStatus().needsAuth, "the Reconnect prompt is gone");
  eq(phone.sync.getStatus().authProblem, undefined, "…with nothing to explain");
  ok(!phone.store.getState().dirty, "what was typed while disconnected has been published");
  eq(await holds(google, b, "F1"), "one,two", "…and another device joining the folder gets all of it");
}

section("[google/sync] the browser sent a new file twice, and the app heard of one: it isn't another device's (BUG-152)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const twice = (): void => {
    google.trouble = { kind: "asked-twice", only: /^\/upload/, times: 1 };
  };
  const files = (folder: string, d: Device): string => google.files(folder, "portfolio").filter((f) => f.appProperties.deviceId === d.store.getState().settings.deviceId).map((f) => f.appProperties.version).join(",");
  const status = (d: Device): string => `${d.sync.getStatus().phase}, ${d.store.getState().dirty ? "unsent" : "sent"}`;
  google.folder("F1", "Family", b);
  const phone = await openAgain(google, await connected(google, b, "F1", ["one"]));
  const laptop = await connected(google, b, "F1");
  const before = google.files("F1", "portfolio").length;
  await add(phone, "two");
  twice();
  await phone.sync.syncNow();
  eq(status(phone), "ready, sent", "it is sent, and sending goes on");
  await settle();
  eq(google.files("F1", "portfolio").length, before + 1, "the second copy is taken out of the folder");
  await add(phone, "three");
  await phone.sync.syncNow();
  eq(status(phone), "ready, sent", "the next one goes out as well");
  await settle();
  eq(google.files("F1", "portfolio").length, before + 1, "…in the one file");
  eq((await laptop.sync.startupCheck()).kind, "applied", "another device loads it, and is asked nothing");
  eq(rows(laptop), "one,three,two", "…with every row");

  // The copy can't be deleted. This device still knows it as its own, now and after the app is opened again.
  google.folder("F2", "Family 2", b);
  const tablet = await openAgain(google, await connected(google, b, "F2", ["one"]));
  await add(tablet, "two");
  twice();
  const deleting = google.holdNext(/^DELETE/);
  const sending = tablet.sync.syncNow();
  await deleting.reached;
  google.trouble = { kind: "server-error", times: 1 };
  deleting.release();
  await sending;
  await settle();
  eq(status(tablet), "ready, sent", "a copy that can't be deleted stops nothing");
  const copies = files("F2", tablet);
  await add(tablet, "three");
  await tablet.sync.syncNow();
  eq(status(tablet), "ready, sent", "…nor the next one");
  const later = await openAgain(google, tablet);
  await add(later, "four");
  await later.sync.syncNow();
  eq(`${status(later)}, ${copies}`, "ready, sent, 3,4,4", "…nor the first one after the app is opened again");
  eq(await holds(google, b, "F2"), "four,one,three,two", "and the folder has every row");

  // Another file with this device's id and this version is no copy, as from a second device made from a copy of its data.
  for (const [what, other, name] of [["saved at another time", { savedAt: "2026-12-31T00:00:00.000Z" }], ["of another version", { version: "99" }], ["of another device", { deviceId: "other" }], ["of another tab", {}, "another name"]] as const) {
    google.folder("F3", "Family 3", b);
    const clone = await openAgain(google, await connected(google, b, "F3", ["one"]));
    await add(clone, "two");
    twice();
    const upload = google.holdNext(/^POST \/upload/);
    const sent = clone.sync.syncNow();
    await upload.reached;
    const check = google.holdNext(/^GET \/files .*value='portfolio' /);
    upload.release();
    await check.reached;
    const own = google.files("F3", "portfolio").at(-1)!;
    const dropped = google.drop("F3", { ...own, name: name ?? own.name, appProperties: { ...own.appProperties, ...other } });
    check.release();
    await sent;
    await settle();
    ok(/another device synced at the same time/.test(clone.sync.getStatus().message ?? ""), `a file ${what} is still a conflict`);
    ok(google.files("F3").some((f) => f.id === dropped.id), "…and stays in the folder");
  }

  // Drive's list can lag behind. While it doesn't show the file that the app heard of, the other copy may be all there is.
  google.folder("F4", "Family 4", b);
  const early = await openAgain(google, await connected(google, b, "F4", ["one"]));
  await add(early, "two");
  twice();
  const answered = google.holdNext(/^POST \/upload/);
  const sends = early.sync.syncNow();
  await answered.reached;
  const list = google.holdNext(/^GET \/files .*value='portfolio' /);
  answered.release();
  await list.reached;
  const heard = google.files("F4", "portfolio").at(-1)!;
  heard.trashed = true;
  list.release();
  await sends;
  await settle();
  heard.trashed = false;
  eq(`${status(early)}, ${files("F4", early)}`, "ready, sent, 3,4,4", "the list doesn't have the file that was heard of yet: no copy is deleted");
}

section("[google/reconnect] picking the WRONG account syncs nothing, anywhere");
{
  // The mistake this whole change exists for. The person has two Google accounts and, in Google's
  // window, taps the other one. That account has never opened the family folder, so the folder
  // reads as empty to it: exactly what a folder to start a fresh copy in looks like.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "A's own folder", a);
  google.open("F2", a); // so a write there would succeed if anything tried one
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  await add(phone, "two");
  const before = { f1: fileIds(google, "F1"), f2: fileIds(google, "F2"), requests: google.requests.length };

  phone.window.signsIn(a);
  const check = await phone.sync.reconnect();
  eq(check.kind, "unavailable", "the reconnect does not go through");
  const why = phone.sync.getStatus().authProblem ?? "";
  ok(why.includes(a.email) && why.includes(b.email), `the message names the account picked and the one to pick: "${why}"`);
  ok(/Nothing was synced/.test(why), "…and says nothing was synced");
  eq(phone.sync.getStatus().needsAuth, true, "Reconnect is still offered");
  ok(!phone.sync.signedIn(), "the wrong account's token is not in use");
  ok(phone.tokens.entries().every((kept) => !kept.includes(a.id) && !kept.includes(a.email)), "…and was not stored for the app's other tabs");
  eq(drive(phone)?.account?.id, b.id, "the device still syncs as b");
  eq(drive(phone)?.folderId, "F1", "…with the same folder");
  eq(google.requestsBy(a, before.requests).join(" | "), `${a.email}: GET /about`, "the only thing asked of Google as a was who the token belongs to");
  eq(fileIds(google, "F1"), before.f1, "the family folder is untouched");
  eq(fileIds(google, "F2"), before.f2, "nothing was written to the other account's Drive");
  eq(rows(phone), "one,two", "this device's data is untouched");
  ok(phone.store.getState().dirty, "…and its unpublished work is still waiting, not marked as synced");
  await phone.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F1"), before.f1, "a sync attempt in this state still writes nothing");

  phone.window.signsIn(b);
  eq((await phone.sync.reconnect()).kind, "up-to-date", "reconnecting as the right account works");
  eq(phone.sync.getStatus().authProblem, undefined, "…and clears the message");
  eq(await holds(google, b, "F1"), "one,two", "…and everything is in the family folder");
}

section("[google/reconnect] the wrong account is refused even when it CAN open the folder");
{
  // A folder shared in Google Drive with the person's other account, which has opened it with
  // this app too. The account, not the folder, is what the device is tied to: under the other
  // account a write would land, and the device would silently change who it syncs as.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", a, b);
  google.open("F1", a);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  await add(phone, "two");
  const before = { f1: fileIds(google, "F1"), requests: google.requests.length };
  phone.window.signsIn(a);
  eq((await phone.sync.reconnect()).kind, "unavailable", "it is turned away");
  eq(drive(phone)?.account?.id, b.id, "the device still syncs as b");
  eq(fileIds(google, "F1"), before.f1, "nothing was written");
  eq(google.requestsBy(a, before.requests).length, 1, "and nothing but 'whose token is this' was asked as a");
}

section("[google/reconnect] a sign-in that doesn't finish is explained beside the button, not thrown");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  phone.window.fails("popup_closed");
  eq((await phone.sync.reconnect()).kind, "unavailable", "closing Google's window is not an error to crash on");
  ok(/closed/.test(phone.sync.getStatus().authProblem ?? ""), `the status says what happened: "${phone.sync.getStatus().authProblem}"`);
  eq(phone.sync.getStatus().needsAuth, true, "…and Reconnect is still offered");
  phone.window.fails("popup_failed_to_open");
  await phone.sync.reconnect();
  ok(/pop-ups/.test(phone.sync.getStatus().authProblem ?? ""), "a new attempt replaces the old explanation with its own");
  eq(rows(phone), "one", "the data is untouched throughout");
}

section("[google/reconnect] an account whose address changed is still the same account");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  const renamed: GoogleAccount = { id: b.id, email: "b.new@example.com" };
  phone.window.signsIn(renamed);
  eq((await phone.sync.reconnect()).kind, "up-to-date", "it reconnects");
  eq(drive(phone)?.account?.email, "b.new@example.com", "…and the new address is what the next Reconnect will name");
  eq(drive(phone)?.account?.id, b.id, "the account itself is unchanged");
}

section("[google/existing] a device set up before accounts were remembered: the folder vouches for the account");
{
  // Everyone who already uses sync is in this state after the update: a folder, no account on
  // record, and a stored token that doesn't say whose it is.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const before = { synced: phone.store.getState().settings.lastSyncedVersion, f1: fileIds(google, "F1") };
  await phone.store.saveSettings({ drive: { account: undefined } });
  phone.tokens.setItem(`pf-gtoken-${CLIENT_ID}`, JSON.stringify({ token: google.token(b), expiresAt: google.now + 3000_000 }));
  const reloaded = await openAgain(google, phone); // the app opens again after the update

  ok(!reloaded.sync.signedIn(), "the old token is not used: one tap on Reconnect is needed after the update");
  eq((await reloaded.sync.startupCheck()).kind, "unavailable", "the look at the folder on opening the app waits for it");
  eq(reloaded.sync.getStatus().needsAuth, true, "…and the banner offers Reconnect");
  eq(drive(reloaded)?.account, undefined, "no account is on record yet");

  reloaded.window.signsIn(a);
  eq((await reloaded.sync.reconnect()).kind, "unavailable", "an account that can't open the folder is turned away");
  const wrong = reloaded.sync.getStatus().authProblem ?? "";
  ok(wrong.includes(a.email) && wrong.includes("Family"), `the message names the account and the folder: "${wrong}"`);
  ok(/pick the folder again/.test(wrong), "…and gives the way out, in case this IS the right account");
  eq(drive(reloaded)?.account, undefined, "nothing is remembered from a refusal");
  ok(!reloaded.sync.signedIn(), "…and its token is not used");

  // The right account, but Drive can't answer the question just now.
  for (const kind of ["offline", "server-error", "rate-limit"] as const) {
    google.trouble = { kind, only: /^\/files\/F1$/ };
    reloaded.window.signsIn(b);
    eq((await reloaded.sync.reconnect()).kind, "unavailable", `${kind}: the reconnect waits`);
    ok(/Couldn't check/.test(reloaded.sync.getStatus().authProblem ?? ""), `${kind}: it says it couldn't check, not that the account is wrong`);
    eq(drive(reloaded)?.account, undefined, `${kind}: and no account is remembered on a guess`);
    ok(!reloaded.sync.signedIn(), `${kind}: nor is the token used`);
  }
  google.trouble = null;

  reloaded.window.signsIn(b);
  eq(JSON.stringify(reloaded.window.asked.at(-1) ?? {}), JSON.stringify({ prompt: "" }), "(with no account on record there is none to pre-select)");
  eq((await reloaded.sync.reconnect()).kind, "up-to-date", "the account that can open the folder is let in");
  eq(drive(reloaded)?.account?.id, b.id, "…and remembered from now on");
  eq(reloaded.store.getState().settings.lastSyncedVersion, before.synced, "what the device had read of its folder is not forgotten: no needless review");
  eq(fileIds(google, "F1"), before.f1, "…and nothing needed writing");
  anHourPasses(google);
  reloaded.window.signsIn(a);
  await reloaded.sync.reconnect();
  ok((reloaded.sync.getStatus().authProblem ?? "").includes(b.email), "from then on a wrong pick is caught by the account itself");
}

section("[google/reconnect] a device that fell behind while disconnected publishes nothing until its owner has looked");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const tablet = await connected(google, b, "F1", ["from-tablet"]);
  anHourPasses(google);
  await add(phone, "typed-on-phone");
  phone.window.signsIn(b);
  const mine = publishedBy(google, "F1", phone);
  eq((await phone.sync.reconnect()).kind, "review", "reconnecting finds the tablet's newer changes and stops for review");
  eq(publishedBy(google, "F1", phone), mine, "the phone has published nothing over them");
  eq(phone.sync.getStatus().phase, "ready", "…and didn't try to: no failed sync to explain on top of the review");
  eq(rows(phone), "one,typed-on-phone", "its own rows are untouched");
  ok(phone.store.getState().dirty, "…and still waiting");
  eq(rows(tablet), "from-tablet,one", "(the tablet has both of its rows)");
}

section("[google/connect] with no account on record, cancelling the folder picker leaves the device exactly as it was");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "A's own folder", a);
  const phone = await connected(google, b, "F1", ["one"]);
  await phone.store.saveSettings({ drive: { account: undefined } });
  const old = await openAgain(google, phone);
  anHourPasses(google);
  const before = JSON.stringify(old.store.getState().settings);

  old.window.signsIn(a);
  old.picker.cancels();
  eq(await old.sync.connectFolder(API_KEY), null, "the picker was cancelled");
  eq(JSON.stringify(old.store.getState().settings), before, "no setting changed");
  ok(!old.sync.signedIn(), "the account signed in with is not in use");
  ok(old.tokens.entries().every((kept) => !kept.includes(a.id)), "…and its token was not stored");

  // The way out the refusal message points to: the right account picks the folder again.
  old.window.signsIn(b);
  old.picker.picks("F1");
  const synced = old.store.getState().settings.lastSyncedVersion;
  eq((await old.sync.connectFolder(API_KEY))?.id, "F1", "picking the same folder again as its own account connects");
  eq(drive(old)?.account?.id, b.id, "…and that account is remembered");
  eq(old.store.getState().settings.lastSyncedVersion, synced, "the same folder is not treated as a new one");
  ok(!old.store.getState().dirty, "…so nothing waits to be published again");
  eq((await old.sync.startupCheck()).kind, "up-to-date", "…and nothing needs review");
}

section("[google/connect] with an account on record, another account never gets as far as the folder picker");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "A's own folder", a);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  const before = JSON.stringify(phone.store.getState().settings);
  const shown = phone.picker.shown;
  phone.window.signsIn(a);
  phone.picker.picks("F2");
  const refused = await failure(() => phone.sync.connectFolder(API_KEY));
  ok(refused instanceof WrongAccountError, `"Pick folder again" as another account is refused: "${text(refused)}"`);
  eq(JSON.stringify(phone.window.asked.at(-1)), JSON.stringify({ prompt: "", login_hint: b.email }), "(Google's window had been opened on the remembered account)");
  eq(phone.picker.shown, shown, "the picker was never shown");
  eq(JSON.stringify(phone.store.getState().settings), before, "no setting changed: the device still syncs with F1 as b");
  eq(fileIds(google, "F2"), "", "and the other account's folder is empty still");
}

section("[google/folder] a different folder is one this device has never read, whatever it remembers of the old one");
{
  // Two folders in the same account (say "Family" and an older "Family 2025"), both holding this
  // family's data under the same password. The phone has synced far past anything in the second
  // one. Pointed at it, the phone must not conclude from its own high-water mark that it has
  // already seen everything there.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Family 2025", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  eq(rows(tablet), "p1", "(the tablet joined the family folder and loaded it)");

  // The tablet moves to an EMPTY folder.
  const f1 = fileIds(google, "F1");
  const windows = tablet.window.asked.length;
  tablet.picker.picks("F3");
  await tablet.sync.connectFolder(API_KEY);
  eq(tablet.window.asked.length, windows, "picking another folder while signed in opens no Google window");
  ok(tablet.store.getState().dirty, "pointed at an empty folder, the tablet has everything to publish again");
  eq(google.files("F3").length, 0, "…but connecting alone writes nothing");
  await tablet.sync.syncNow();
  eq(google.files("F3", "portfolio-keyring").length, 1, "its first sync there puts the password file in the new folder");
  eq(google.files("F3", "portfolio").length, 1, "…and one snapshot");
  eq(fileIds(google, "F1"), f1, "the folder it left has every file it had: nothing is deleted");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  eq(await holds(google, b, "F3"), "p1,t1", "another device can open the new folder with the same password and gets everything");

  // The phone carries on in the family folder, well past the tablet's version numbers.
  for (const id of ["p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9"]) {
    await add(phone, id);
    await phone.sync.syncNow();
  }
  const newestInF3 = Math.max(...google.files("F3", "portfolio").map((f) => Number(f.appProperties.version)));
  ok(phone.store.getState().settings.lastSyncedVersion > newestInF3, "(the phone has synced past every version number in the other folder)");

  // Now the phone is pointed at the tablet's folder.
  const f3 = fileIds(google, "F3");
  phone.picker.picks("F3");
  await phone.sync.connectFolder(API_KEY);
  eq(phone.store.getState().settings.lastSyncedVersion, 0, "what it had read of the old folder is forgotten");
  await phone.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F3"), f3, "it publishes nothing over data it has never read");
  eq(phone.sync.getStatus().phase, "error", "sync stops");
  ok(/Pull latest/.test(phone.sync.getStatus().message ?? ""), `…and says to review first: "${phone.sync.getStatus().message}"`);
  eq((await phone.sync.startupCheck()).kind, "review", "the look at the folder asks for a review too, rather than loading or publishing anything");
  eq(rows(phone), "p1,p2,p3,p4,p5,p6,p7,p8,p9", "the phone's own rows are all still there");
  await add(phone, "p10");
  await phone.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F3"), f3, "a later edit doesn't slip through either");

  // The review, as the app's "Pull latest" does it: both sides are kept.
  const remote = await phone.sync.checkRemote();
  ok(remote !== null, "there is something to review");
  const preview = await phone.sync.previewMerge(remote!.doc, remote!.fileId);
  await phone.sync.commitMerge(preview, {});
  await phone.sync.syncNow();
  eq(rows(phone), "p1,p10,p2,p3,p4,p5,p6,p7,p8,p9,t1", "after the review the phone has both devices' rows");
  eq(await holds(google, b, "F3"), "p1,p10,p2,p3,p4,p5,p6,p7,p8,p9,t1", "…and so does the folder: nothing was lost on either side");
}

section("[google/switch] choosing the account already in use changes nothing");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const before = { settings: JSON.stringify(phone.store.getState().settings), token: await tokenInUse(phone), f1: fileIds(google, "F1") };
  phone.window.signsIn(b);
  const choice = await phone.sync.chooseAccount();
  eq(JSON.stringify(phone.window.asked.at(-1)), JSON.stringify({ prompt: "select_account" }), "changing account always shows Google's chooser");
  eq(choice.kind, "same", "the same account is recognised as that");
  eq(JSON.stringify(phone.store.getState().settings), before.settings, "no setting changed");
  eq(await tokenInUse(phone), before.token, "the token in use is the one from before");
  eq(fileIds(google, "F1"), before.f1, "and nothing was written");
}

section("[google/switch] backing out at any step changes nothing");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const before = { settings: JSON.stringify(phone.store.getState().settings), token: await tokenInUse(phone), f1: fileIds(google, "F1") };
  const unchanged = async (when: string): Promise<void> => {
    eq(JSON.stringify(phone.store.getState().settings), before.settings, `${when}: no setting changed`);
    eq(await tokenInUse(phone), before.token, `${when}: sync still runs as b`);
    eq(fileIds(google, "F1"), before.f1, `${when}: the family folder is untouched`);
    eq(fileIds(google, "F2"), "", `${when}: the other account's folder is untouched`);
  };

  phone.window.fails("popup_closed");
  ok(/closed/.test(text(await failure(() => phone.sync.chooseAccount()))), "closing Google's window says so");
  await unchanged("window closed");

  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  eq(choice.kind, "needs-folder", "an account that can't open the folder needs one of its own");
  await unchanged("account chosen");

  if (choice.kind !== "needs-folder") throw new Error("unreachable");
  phone.picker.cancels();
  eq(await phone.sync.pickFolderFor(choice.grant, API_KEY), null, "the folder picker was cancelled");
  await unchanged("picker cancelled");

  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  eq(picked?.id, "F2", "a folder was picked");
  eq(picked?.hasData, false, "…and is reported as empty");
  await unchanged("folder picked but not confirmed");
  await add(phone, "two");
  await phone.sync.syncNow();
  eq(await holds(google, b, "F1"), "one,two", "and the phone still syncs with the family folder afterwards");
}

section("[google/switch] if Drive can't say whether the new account can open the folder, nothing is assumed");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  google.trouble = { kind: "server-error", only: /^\/files\/F1$/ };
  phone.window.signsIn(a);
  const stuck = await failure(() => phone.sync.chooseAccount());
  ok(/Nothing changed/.test(text(stuck)), `it stops and says so: "${text(stuck)}"`);
  eq(drive(phone)?.account?.id, b.id, "the device still syncs as b");
}

section("[google/switch] moving to another account and an empty folder: seeded there, a note left behind, nothing deleted");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const tablet = await connected(google, b, "F1", ["two"]);
  eq((await phone.sync.startupCheck()).kind, "applied", "(the phone loads the tablet's row)");

  eq(JSON.stringify(await phone.sync.readyToLeave()), JSON.stringify({ ok: true }), "the phone is settled with its current folder");
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  const f1 = fileIds(google, "F1");
  const mark = google.requests.length;

  const moved = await phone.sync.switchAccount(choice, picked!);
  eq(moved.noteLeft, true, "a note for the other devices was left in the old folder");
  eq(moved.check.kind, "up-to-date", "the new folder had nothing to review");
  eq(moved.needsPassword, false, "…and takes the same password");
  eq(drive(phone)?.account?.id, a.id, "the phone now syncs as a");
  eq(drive(phone)?.folderId, "F2", "…with the new folder");
  eq(drive(phone)?.clientId, CLIENT_ID, "…and the same Google client");
  eq(rows(phone), "one,two", "its data is all still there");
  ok(!phone.store.getState().dirty, "…and published");
  eq(google.files("F2", "portfolio-keyring").length, 1, "the new folder has the password file");
  ok(google.files("F2", "portfolio").length >= 1, "…and the data");
  eq(await holds(google, a, "F2"), "one,two", "another device signing in as a opens it with the same password and gets everything");

  const stillThere = f1.split(",").every((id) => google.files("F1").some((f) => f.id === id));
  ok(stillThere, "every file the old folder had is still in it");
  eq(google.files("F1", "portfolio-moved").length, 1, "…plus the one note");
  eq(google.files("F1").length, f1.split(",").length + 1, "…and nothing else");
  const asB = google.requestsBy(b, mark);
  eq(asB.join(" | "), `${b.email}: POST /upload/files into F1`, "the only thing done as b during the switch was leaving that note in the old folder");
  eq(await tokenInUse(phone), choice.grant.token, "from here on sync runs as a");

  // The tablet still syncs with the old folder, and hears about it without being stopped.
  eq((await tablet.sync.startupCheck()).kind, "up-to-date", "the tablet's check of the old folder is unaffected");
  await settle();
  const note = tablet.sync.getStatus().moved;
  eq(note?.to, a.email, "it is told where the other device went");
  eq(note?.deviceId, phone.store.getState().settings.deviceId, "…and which device that was");
  await add(tablet, "three");
  await tablet.sync.syncNow();
  eq(tablet.sync.getStatus().phase, "ready", "the tablet can keep syncing to the old folder");
  await tablet.sync.dismissMoveNotice();
  eq(tablet.sync.getStatus().moved, undefined, "'Got it' takes the note away");
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved, undefined, "…and it doesn't come back at the next look");
  const again = await openAgain(google, tablet);
  await again.sync.startupCheck();
  await settle();
  eq(again.sync.getStatus().moved, undefined, "…or after the app is closed and opened");

  // A later move by another device is news again; this device's own note never is.
  const own = { at: fromNow(10), deviceId: tablet.store.getState().settings.deviceId, to: "c@example.com" };
  google.drop("F1", { name: "own.json", appProperties: { pfApp: "portfolio-moved", at: own.at }, body: new TextEncoder().encode(JSON.stringify(own)) });
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved, undefined, "a note this device left itself is not shown to it");
  // The unreadable one is the NEWEST in the folder: the look has to go past it.
  const junk = { name: "junk.json", appProperties: { pfApp: "portfolio-moved", at: fromNow(30) }, body: new TextEncoder().encode("not a note") };
  google.drop("F1", junk);
  const later = { at: fromNow(20), deviceId: "laptop", to: "d@example.com" };
  google.drop("F1", { name: "later.json", appProperties: { pfApp: "portfolio-moved", at: later.at }, body: new TextEncoder().encode(JSON.stringify(later)) });
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, "d@example.com", "a newer note from another device is shown, past an unreadable one");
}

section("[google/switch] a device that comes back to a folder takes away the note saying it left");
{
  // Left where it is, the note would go on telling the other devices that the phone syncs
  // somewhere else, and how to follow it there.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const tablet = await connected(google, b, "F1");
  await switchTo(phone, a, "F2");
  eq(google.files("F1", "portfolio-moved").length, 1, "(the phone left a note in the family folder)");
  // Another device's note is in that folder too.
  const laptop = { at: "2026-11-01T00:00:00.000Z", deviceId: "laptop", to: "c@example.com" };
  google.drop("F1", { name: "laptop.json", appProperties: { pfApp: "portfolio-moved", at: laptop.at }, body: new TextEncoder().encode(JSON.stringify(laptop)) });
  const kept = [...google.files("F1", "portfolio"), ...google.files("F1", "portfolio-keyring")].map((f) => f.id);

  await switchTo(phone, b, "F1"); // …and changes its mind
  eq(google.files("F1", "portfolio-moved").map((f) => f.name).join(","), "laptop.json", "back in the family folder, the phone's own note is gone and the other device's is untouched");
  ok(kept.every((id) => google.files("F1").some((f) => f.id === id)), "nothing else was removed from it");
  eq(google.files("F2", "portfolio-moved").length, 1, "the folder it has just left has a note instead");
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, "c@example.com", "a device still there hears about the laptop, and isn't sent after the phone");
}

section("[google/switch] moving into a folder that already holds data: reviewed first, never published over");
{
  // The other account's folder already has this family's data (same password): an older copy
  // with a row of its own. Joining it must not replace it with the phone's copy, nor the phone's
  // data with it.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "Family at A", a, b);
  const phone = await connected(google, b, "F1", ["one"]);
  const laptop = await connected(google, b, "F1");
  laptop.picker.picks("F2");
  await laptop.sync.connectFolder(API_KEY);
  await add(laptop, "only-in-f2");
  await laptop.sync.syncNow();
  for (const id of ["two", "three", "four", "five"]) {
    await add(phone, id);
    await phone.sync.syncNow();
  }

  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  eq(picked?.hasData, true, "the picked folder is reported as already holding data, before anything is confirmed");
  const f2 = fileIds(google, "F2");
  const moved = await phone.sync.switchAccount(choice, picked!);
  eq(moved.check.kind, "review", "the switch ends in a review");
  eq(fileIds(google, "F2"), f2, "nothing was published into the folder");
  eq(rows(phone), "five,four,one,three,two", "nothing was loaded over the phone's data");
  await phone.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F2"), f2, "a sync attempt before the review still publishes nothing");

  const remote = await phone.sync.checkRemote();
  await phone.sync.commitMerge(await phone.sync.previewMerge(remote!.doc, remote!.fileId), {});
  await phone.sync.syncNow();
  eq(await holds(google, a, "F2"), "five,four,one,only-in-f2,three,two", "after the review the folder holds both sides' rows");
}

section("[google/switch] moving into a folder protected with a DIFFERENT password: locked, nothing written, nothing lost");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "Someone else's", a);
  const phone = await connected(google, b, "F1", ["mine"]);
  await connected(google, a, "F2", ["theirs"], "another password");
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  eq(picked?.hasData, true, "the folder is reported as holding data");
  const f2 = fileIds(google, "F2");
  const moved = await phone.sync.switchAccount(choice, picked!);
  // The key for the old folder is set aside (the key, never the data), so the app asks for a
  // password again; "no-vault" is the phase its password prompt is shown in.
  eq(phone.sync.getStatus().phase, "no-vault", "the phone asks for a password before it can sync here");
  eq(moved.check.kind, "locked-behind", "…and knows there is data waiting behind it");
  eq(moved.needsPassword, true, "…and the result of the switch says a password is needed");
  eq(fileIds(google, "F2"), f2, "nothing was written into the folder, and no second password file");
  eq(rows(phone), "mine", "the phone's own data is intact");
  ok(/Incorrect password/.test(text(await failure(() => phone.sync.unlock(PASSWORD)))), "the old password doesn't open it");
  ok((await failure(() => phone.sync.setupVault("a brand new password"))) !== null, "…and a NEW password can't be set over the folder's own");
  eq(fileIds(google, "F2"), f2, "…and neither attempt writes anything");
  await phone.sync.unlock("another password");
  eq((await phone.sync.startupCheck()).kind, "review", "with the right password, the folder's data is offered for review");
  eq(fileIds(google, "F2"), f2, "still without publishing anything");
  eq(rows(phone), "mine", "…or replacing anything");
}

section("[google/switch] an account that can already open the folder: only who signs in changes");
{
  // A family folder shared with the other account, which has used it from another device.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", a, b);
  google.open("F1", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const before = { synced: phone.store.getState().settings.lastSyncedVersion, f1: fileIds(google, "F1") };
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  eq(choice.kind, "keeps-folder", "it is offered as a change of account only");
  if (choice.kind !== "keeps-folder") throw new Error("unreachable");
  const moved = await phone.sync.switchAccount(choice);
  eq(moved.noteLeft, null, "no 'sync moved' note: the folder hasn't changed");
  eq(moved.check.kind, "up-to-date", "nothing to review");
  eq(drive(phone)?.account?.id, a.id, "the phone syncs as a");
  eq(drive(phone)?.folderId, "F1", "…with the same folder");
  eq(phone.store.getState().settings.lastSyncedVersion, before.synced, "…and remembers what it had read of it");
  eq(fileIds(google, "F1"), before.f1, "nothing was written");
  await add(phone, "two");
  const mark = google.requests.length;
  await phone.sync.syncNow();
  eq(google.requestsBy(b, mark).length, 0, "the next sync does nothing as b");
  eq(await holds(google, a, "F1"), "one,two", "…and lands in the folder as a");
  anHourPasses(google);
  phone.window.signsIn(b);
  await phone.sync.reconnect();
  ok((phone.sync.getStatus().authProblem ?? "").includes(a.email), "from now on b is the wrong account on this device");
}

section("[google/switch] the confirm step says what the switch will do, case by case");
{
  const b: GoogleAccount = { id: "id-b", email: "b@example.com" };
  const from = { account: b, folder: { id: "F1", name: "Family" } };
  const plan = (...args: Parameters<typeof accountSwitchPlan>): string => accountSwitchPlan(...args).join(" ");
  const NOTE = /They'll see a note/;

  const stays = plan(from);
  ok(/can open the same folder/.test(stays) && !NOTE.test(stays), `the new account can open the folder: sync carries on, and no note is promised: "${stays}"`);
  const empty = plan(from, { id: "F2", hasData: false });
  ok(/is empty/.test(empty) && /uploads its data/.test(empty) && NOTE.test(empty), `an empty folder of its own: seeded, and a note for the others: "${empty}"`);
  const full = plan(from, { id: "F2", hasData: true });
  ok(/already has synced data/.test(full) && /Nothing is overwritten/.test(full) && NOTE.test(full), `a folder that holds data: reviewed first, and a note for the others: "${full}"`);
  // The folder picked for the new account is the one the device syncs with already (shared with
  // that account, which had not opened it in this app). It holds data, and nothing moves.
  const same = plan(from, { id: "F1", hasData: true });
  ok(/already syncs with/.test(same), `the same folder picked again: sync carries on there: "${same}"`);
  ok(!NOTE.test(same) && !/differs|uploads/.test(same), "…with no promise of a note, a review or an upload that won't happen");
  const none = plan({ account: b });
  ok(/No folder is connected yet/.test(none) && !NOTE.test(none), `no folder connected: the account changes, and the folder is still to be picked: "${none}"`);
  ok(!NOTE.test(plan({ account: b }, { id: "F2", hasData: false })), "with no folder to leave, no note is promised whatever is picked");
  for (const [which, said] of Object.entries({ stays, empty, full, same, none })) {
    ok(/None of your data is deleted/.test(said), `${which}: it always says nothing is deleted`);
  }
}

section("[google/switch] the new account picks the folder this device already syncs with: nothing moves, and nothing says it did");
{
  // The family folder is shared with the other account, which has never opened it in this app. So
  // Google says that account can't open it, the person is asked to pick a folder for it, and
  // picks the very same one.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", a, b);
  const phone = await connected(google, b, "F1", ["one"]);
  const before = { synced: phone.store.getState().settings.lastSyncedVersion, f1: snapshots(google, "F1") };
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F1");
  const picked = (await phone.sync.pickFolderFor(choice.grant, API_KEY))!;
  eq(picked.hasData, true, "(the folder is reported as holding data: it is the family's)");
  const plan = accountSwitchPlan(choice.from, picked).join(" ");
  ok(/already syncs with/.test(plan) && !/note/.test(plan), `the confirm step says sync carries on in that folder, and promises no note: "${plan}"`);

  const moved = await phone.sync.switchAccount(choice, picked);
  await settle();
  eq(moved.noteLeft, null, "no 'sync moved' note is called for: the folder hasn't changed");
  eq(google.requests.filter((r) => r.endsWith("POST /upload/files into F1")).length, 2, "…and none was written, even for a moment (the folder's two uploads are the phone's password file and snapshot)");
  eq(google.files("F1", "portfolio-moved").length, 0, "…so the folder holds none");
  eq(moved.check.kind, "up-to-date", "nothing to review: this device has read the folder");
  eq(phone.store.getState().settings.lastSyncedVersion, before.synced, "…and still remembers what it read of it");
  eq(snapshots(google, "F1"), before.f1, "nothing in the folder was written over");
  eq(drive(phone)?.account?.id, a.id, "the phone syncs as a");
  await add(phone, "two");
  await phone.sync.syncNow();
  eq(await holds(google, a, "F1"), "one,two", "…and its next change lands in the same folder");
}

section("[google/switch] changing account before any folder is connected changes only the account");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F2", "New home", a);
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.cancels();
  eq(await phone.sync.connectFolder(API_KEY), null, "(b signed in, and closed the folder picker)");
  eq(`${drive(phone)?.account?.id} / ${drive(phone)?.folderId ?? "no folder"}`, `${b.id} / no folder`, "(b is the account on record, with no folder yet)");

  const mark = google.requests.length;
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  eq(choice.kind, "keeps-folder", "there is no folder to check the new account against, and none to pick for it");
  if (choice.kind !== "keeps-folder") throw new Error("unreachable");
  eq(google.requests.slice(mark).filter((r) => r.includes("/files")).join(", "), "", "…so Drive is asked about no file");
  ok(/No folder is connected yet/.test(accountSwitchPlan(choice.from).join(" ")), "the confirm step says the folder is still to be picked");
  const moved = await phone.sync.switchAccount(choice);
  eq(moved.noteLeft, null, "no note: there was no folder to leave one in");
  eq(moved.check.kind, "no-folder", "…and none to look at");
  eq(drive(phone)?.account?.id, a.id, "the device now syncs as a");
  ok((await tokenInUse(phone)).includes(a.email), "…with a's token");
  phone.picker.picks("F2");
  await phone.sync.connectFolder(API_KEY);
  eq(phone.picker.shownTo.at(-1), a.email, "the folder picker then opens as a");
  eq(drive(phone)?.folderId, "F2", "…and a's folder is connected");
}

section("[google/switch] a note Drive refused to store is not a note left");
{
  // Still signed in to the old account, but Drive answers the note's upload with an error. An
  // answer is not a note: the result has to say none was left, or the person is never told that
  // their other devices weren't.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  google.trouble = { kind: "server-error", only: /^\/upload\/files$/, times: 1 }; // the note's upload, and only that
  const moved = await phone.sync.switchAccount(choice, picked!);
  eq(google.files("F1", "portfolio-moved").length, 0, "(no note reached the old folder)");
  eq(moved.noteLeft, false, "the result says no note was left");
  eq(drive(phone)?.account?.id, a.id, "…and the switch itself still went through");
  ok(/No note could be left/.test(accountSwitchSummary(a.email, moved)), "so the person is told their other devices won't hear of it");
}

section("[google/switch] a switch made after a refused Reconnect leaves no stale advice behind");
{
  // Reconnect refused the other account and said which one to choose instead. The person then
  // changes to that other account on purpose. The old sentence now names the wrong account:
  // left in the status, it is what the banner would say the next time the sign-in runs out.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", a, b);
  google.open("F1", a);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  phone.window.signsIn(a);
  await phone.sync.reconnect();
  ok((phone.sync.getStatus().authProblem ?? "").includes(`choose ${b.email}`), "(Reconnect refused a, and said to choose b)");
  await switchInPlace(phone, a);
  eq(drive(phone)?.account?.id, a.id, "(the phone was then switched to a on purpose)");
  eq(phone.sync.getStatus().authProblem, undefined, "the advice to choose b is gone");
}

section("[google/reconnect] advice from a refused Reconnect goes once the device is connected again, however that came about");
{
  // Reconnect refused the wrong account and said which one to choose. The explanation belongs to
  // that attempt. Once the device is connected again it must be gone: kept, it is what the
  // banner would say an hour later, when the sign-in next runs out, about an attempt long over.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const second = await openAgain(google, phone);
  const advice = (d: Device): string | undefined => d.sync.getStatus().authProblem;
  const refuse = async (d: Device): Promise<void> => {
    d.window.signsIn(a);
    await d.sync.reconnect();
  };
  /** An hour on, a change is made and can't be saved to Google: what the banner then has to say. */
  const anHourLater = async (d: Device, id: string): Promise<void> => {
    anHourPasses(google);
    await add(d, id);
    await d.sync.syncNow().catch(() => {});
  };

  // Connected again through "Re-pick folder", signing in as the right account this time.
  anHourPasses(google);
  await refuse(phone);
  ok((advice(phone) ?? "").includes(`choose ${b.email}`), "(Reconnect refused a, and said to choose b)");
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  ok(phone.sync.signedIn() && !phone.sync.getStatus().needsAuth, "(signing in to pick the folder again connected the device)");
  eq(advice(phone), undefined, "the advice went with the problem it was about");
  await anHourLater(phone, "two");
  eq(phone.sync.getStatus().needsAuth, true, "(an hour on, the sign-in has run out again)");
  eq(advice(phone), undefined, "…and nothing is said about the old attempt");

  // Connected again by ANOTHER tab's Reconnect: this tab's next sync just works.
  await refuse(second);
  ok((advice(second) ?? "").includes(`choose ${b.email}`), "(in the second tab, Reconnect refused a)");
  phone.window.signsIn(b);
  await phone.sync.reconnect();
  await add(second, "three");
  await second.sync.syncNow();
  eq(second.sync.getStatus().phase, "ready", "(the second tab syncs again, on the first tab's sign-in)");
  eq(advice(second), undefined, "its advice is gone too");
  await anHourLater(second, "four");
  eq(second.sync.getStatus().needsAuth, true, "(an hour on, it is signed out again)");
  eq(advice(second), undefined, "…with nothing said about the old attempt");
}

section("[google/switch] the old account is out of reach: the switch still works, and says no note was left");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  await add(phone, "two"); // never reached the old folder
  const ready = await phone.sync.readyToLeave();
  ok(!ready.ok && ready.why.includes(b.email), `the phone says it isn't settled, and with which account: "${ready.ok ? "" : ready.why}"`);
  const f1 = fileIds(google, "F1");
  // "Continue anyway": the person has lost access to b.
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  const moved = await phone.sync.switchAccount(choice, picked!);
  eq(moved.noteLeft, false, "no note could be left in the old folder, and the result says so");
  eq(fileIds(google, "F1"), f1, "the old folder is exactly as it was");
  eq(await holds(google, a, "F2"), "one,two", "everything on the phone, including what never reached the old folder, is in the new one");
}

section("[google/switch] is this device settled with its current folder?");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const why = settled;

  const fresh = await device(google);
  eq(await why(fresh), "ok", "nothing connected: nothing to leave behind");
  fresh.window.signsIn(b);
  fresh.picker.picks("F1");
  await fresh.sync.connectFolder(API_KEY);
  eq(await why(fresh), "ok", "a folder but no password yet: nothing was ever synced");

  const phone = await connected(google, b, "F1", ["one"]);
  eq(await why(phone), "ok", "everything published and loaded");
  await add(phone, "two");
  eq(await why(phone), "ok", "unpublished work is published first");
  eq(await holds(google, b, "F1"), "one,two", "…really");

  const tablet = await connected(google, b, "F1", ["from-tablet"]);
  const mine = publishedBy(google, "F1", phone);
  ok(/^1 snapshot from your other devices hasn't been loaded/.test(await why(phone)), "another device's changes not loaded here: not settled, even with nothing of its own to publish (worded as the banner words it)");
  await add(phone, "three");
  ok(/Pull latest/.test(await why(phone)), "another device's changes not loaded here yet: not settled, and it says what to do");
  eq(publishedBy(google, "F1", phone), mine, "…and the phone published nothing over them to get an answer");
  ok(rows(tablet).includes("from-tablet"), "(the tablet's row exists)");

  const other = await connected(google, b, "F1");
  google.trouble = { kind: "offline" };
  ok(/Couldn't reach/.test(await why(other)), "the folder can't be reached: not settled");
  google.trouble = null;
  await other.sync.lock();
  ok(/locked/.test(await why(other)), "locked: not settled");

  // Google can stop accepting a token before the device expects it to. That is a matter of
  // signing in again, and saying "couldn't reach the folder" would send the user to check a
  // connection that is fine.
  const early = await device(google);
  early.window.signsIn(b, 7200);
  early.picker.picks("F1");
  await early.sync.connectFolder(API_KEY);
  await early.sync.setupVault(PASSWORD);
  await early.sync.startupCheck();
  anHourPasses(google);
  ok(early.sync.signedIn(), "(a device that still counts itself as signed in, with a token Google no longer accepts)");
  const refused = await why(early);
  ok(/tap Reconnect first/.test(refused) && !/Couldn't reach/.test(refused), `…is told to reconnect: "${refused}"`);
  ok(!early.sync.signedIn(), "the token Google refused is dropped, so the banner offers Reconnect from then on");
  eq(early.tokens.entries().length, 0, "…in the app's other tabs too");

  // Saving worked, but something was typed while it did: that row is on this device only.
  google.folder("F9", "Scratch", b);
  const busy = await connected(google, b, "F9", ["b1"]);
  await add(busy, "b2");
  const upload = google.holdNext(/^PATCH \/upload\/files\//);
  const asked = why(busy);
  await upload.reached;
  await add(busy, "typed-while-saving");
  upload.release();
  ok(/aren't saved/.test(await asked), "a change made while the last save was on its way: not settled");

  // A sync that stopped without failing outright: this device's key no longer opens what the
  // folder holds, and no password file says the key is right. Nothing is waiting to be published
  // and nothing is unread, and it is still not a state to walk away from.
  google.folder("F7", "Family 2024", b);
  google.folder("F8", "Someone else's", b);
  await connected(google, b, "F8", ["x1"], "another password");
  const odd = await connected(google, b, "F7", ["o1"]);
  google.files("F7", "portfolio")[0].body = google.files("F8", "portfolio")[0].body;
  google.discard("F7", "portfolio-keyring");
  const reopened = await openAgain(google, odd);
  ok(!reopened.store.getState().dirty, "(a device with nothing of its own to publish)");
  const stuck = await why(reopened);
  ok(/can't open the newest data/.test(stuck), `a sync that stopped on a problem: not settled, and it says which: "${stuck}"`);
}

/** Point a device at another folder, the way the folder picker does. */
async function pointAt(d: Device, folder: string): Promise<void> {
  d.picker.picks(folder);
  await d.sync.connectFolder(API_KEY);
}

/** Tab `d` hears, in the ordinary way, of what another tab has made the phone sync with: saving
 *  any setting brings the stored folder into the tab, and setting Drive up again points the tab
 *  at it. */
async function hearsOfTheMove(d: Device): Promise<void> {
  await d.store.saveSettings({ drive: { clientId: CLIENT_ID } });
  d.sync.configureDrive(CLIENT_ID);
}

/** Move a device to `account` and one of its folders through the change-account steps, as the
 *  dialog does. Returns what the look at the new folder found. */
async function switchTo(d: Device, account: GoogleAccount, folder: string): Promise<StartupCheck["kind"]> {
  d.window.signsIn(account);
  const choice = await d.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  d.picker.picks(folder);
  const moved = await d.sync.switchAccount(choice, (await d.sync.pickFolderFor(choice.grant, API_KEY))!);
  await settle();
  return moved.check.kind;
}

/** The snapshot files in a folder with what is in each. A file overwritten in place keeps its id,
 *  so "nothing was published" is checked against this rather than against the ids. */
function snapshots(google: FakeGoogle, folder: string): string {
  const digest = (bytes: Uint8Array): number => bytes.reduce((h, x) => (h * 31 + x) >>> 0, 7);
  return google.files(folder, "portfolio").map((f) => `${f.id}@${f.appProperties.version}:${f.body.length}:${digest(f.body)}`).sort().join(" ");
}

/** The review, as the app's "Pull latest" then "Replace with snapshot" does it: this device's
 *  data becomes what the folder holds. */
async function reviewAndReplace(d: Device): Promise<void> {
  const remote = await d.sync.checkRemote();
  await d.sync.applyRemote(remote!.doc, remote!.fileId, remote!.outstandingOthers, remote!.base);
}

/** One phone open in two tabs, syncing with the family folder (F1). A tablet with the same
 *  password keeps a row in a second folder (F3) that the phone has never read, and the phone has
 *  synced past every version number there: a "synced up to" mark carried over from F1 would hide
 *  that row. `f3` is what F3 holds, to check nothing is written over it. */
async function twoTabs(): Promise<{ google: FakeGoogle; b: GoogleAccount; phone: Device; second: Device; f3: string }> {
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Family 2025", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await pointAt(tablet, "F3");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  for (const id of ["p2", "p3", "p4", "p5"]) {
    await add(phone, id);
    await phone.sync.syncNow();
  }
  const second = await openAgain(google, phone); // a second tab, opened while the phone syncs with F1
  return { google, b, phone, second, f3: fileIds(google, "F3") };
}

/** The review, as the app's "Pull latest" then "Merge" does it: both sides are kept. */
async function reviewAndMerge(d: Device): Promise<void> {
  const remote = await d.sync.checkRemote();
  await d.sync.commitMerge(await d.sync.previewMerge(remote!.doc, remote!.fileId), {});
  await d.sync.syncNow();
}

const SAYS_REPOINTED = /changed in another tab/;
/** Requests to hold at Google: a folder's list of snapshots, and its list of password files. */
const SNAPSHOTS = /^GET \/files .*value='portfolio' /;
const PASSWORD_FILES = /^GET \/files .*value='portfolio-keyring'/;

section("[google/tabs] a second tab that hasn't heard of a folder change doesn't sync against the old folder");
{
  // Tabs share the database but not memory. One tab points the device at another folder; the
  // other still has its engine on the old one. If that tab pushed there and marked the device
  // as synced, the new folder's unread files would look read, and the device would publish over
  // them without the review.
  const { google, b, phone, second, f3 } = await twoTabs();
  eq(drive(second)?.folderId, "F1", "(the second tab starts out on the family folder)");
  await pointAt(phone, "F3"); // the first tab is pointed at the other folder
  const f1 = fileIds(google, "F1");

  await add(second, "typed-in-second-tab");
  await second.sync.syncNow().catch(() => {});
  eq(drive(second)?.folderId, "F3", "before syncing, the second tab catches up with the folder the device syncs with now");
  eq(fileIds(google, "F1"), f1, "it publishes nothing to the folder the device has left");
  eq(fileIds(google, "F3"), f3, "…and nothing over the unread data in the new one");
  eq(second.sync.getStatus().phase, "error", "its sync stops");
  ok(/Pull latest/.test(second.sync.getStatus().message ?? ""), "…for the review, like the first tab's");
  eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "the device's record still says the new folder is unread");
  await phone.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F3"), f3, "so the first tab publishes nothing over it either");

  await reviewAndMerge(phone);
  eq(await holds(google, b, "F3"), "p1,p2,p3,p4,p5,t1,typed-in-second-tab", "after the review the folder holds every row from both tabs and the other device");
}

section("[google/tabs] a push that was on its way when another tab changed the folder is not counted against the new one");
{
  // The second tab's upload to the family folder is at Google when the first tab points the phone
  // at the other folder. When it comes back, "synced up to version N" is a fact about the OLD
  // folder. Written into the phone's record now, it would mark everything below N in the new
  // folder as read, and the phone would publish over the tablet's row.
  const { google, b, phone, second, f3 } = await twoTabs();
  await add(second, "typed-in-second-tab");
  const upload = google.holdNext(/^POST \/upload\/files/);
  const push = second.sync.syncNow();
  await upload.reached;
  await pointAt(phone, "F3");
  upload.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => push))), "the second tab's sync ends by saying the device was pointed at another folder");
  eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "the phone's record still says the new folder is unread");
  eq(fileIds(google, "F3"), f3, "nothing was written to the new folder");
  await phone.sync.syncNow().catch(() => {});
  await second.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F3"), f3, "neither tab publishes over the tablet's row afterwards");
  ok(/Pull latest/.test(phone.sync.getStatus().message ?? "") && /Pull latest/.test(second.sync.getStatus().message ?? ""), "both ask for the review instead");
  await reviewAndMerge(phone);
  eq(await holds(google, b, "F3"), "p1,p2,p3,p4,p5,t1,typed-in-second-tab", "after the review the folder has every row, the one typed during the change included");
}

section("[google/tabs] a push checked against one folder never uploads to another");
{
  // The second tab hears of the change in the ordinary way (saving a setting brings the stored
  // folder in, and setting Drive up again rebuilds for it), at the last moment before its upload:
  // every check the push made was made against the family folder.
  const { google, phone, second, f3 } = await twoTabs();
  await add(second, "typed-in-second-tab");
  const publish = second.store.exportForPublish.bind(second.store);
  second.store.exportForPublish = async (...named) => {
    const doc = await publish(...named);
    await pointAt(phone, "F3");
    await second.store.saveSettings({ drive: { clientId: CLIENT_ID } });
    second.sync.configureDrive(CLIENT_ID);
    return doc;
  };
  const mark = google.requests.length;
  await second.sync.syncNow().catch(() => {});
  eq(drive(second)?.folderId, "F3", "(the second tab was pointed at the new folder in the middle of its push)");
  const uploads = google.requests.slice(mark).filter((r) => r.includes("POST /upload/files"));
  eq(uploads.join("; "), "b@example.com: POST /upload/files into F1", "the upload went to the folder it was checked against, and nowhere else");
  eq(fileIds(google, "F3"), f3, "the new folder has exactly what it had");
  eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "…and the upload is not counted as a sync with it");
}

section("[google/tabs] a sync that is waiting on Google when another tab moves the phone publishes nothing to the folder it left");
{
  // The first tab's sync has asked Google something and is waiting. In the second tab the phone
  // is pointed at another folder and takes that folder's data. When Google answers the first
  // tab, the database holds the OTHER folder's rows: uploaded now, they would go into the folder
  // the phone left (as its newest file, or over the phone's own file there, the only copy of its
  // rows), and every device in that folder would load them.
  const KEY = "pf-sync-session-v2";
  const WRITES = /: (POST|PATCH|PUT|DELETE) /;
  type Stage = { google: FakeGoogle; a: GoogleAccount; b: GoogleAccount; first: Device; second: Device };
  /** Everything in the family folder: which files, and what is in each snapshot. */
  const inF1 = (google: FakeGoogle): string => `${fileIds(google, "F1")} | ${snapshots(google, "F1")}`;
  /** The phone open in two tabs on the family folder (F1), where its file is the only copy of
   *  p1 and p2. A tablet with the same password keeps t1, and neither of those, in another
   *  folder: F3, or F6 under account a. With `reloaded` the first tab has been reloaded: it has
   *  taken its file in F1 up again (so its next sync writes that file in place) and checks the
   *  folder's password file before it publishes. */
  const stage = async (opts: { reloaded?: boolean; other?: "F3" | "F6" } = {}): Promise<Stage> => {
    const session = memoryStorage();
    Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true });
    // Every tab has its own sessionStorage and this process has one: emptied before each start.
    const asNewTab = (): void => session.removeItem(KEY);
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F3", "Family 2025", b);
    google.folder("F6", "Another account's", a);
    let first = await connected(google, b, "F1", ["p1", "p2"]);
    const firstTab = session.getItem(KEY)!;
    asNewTab();
    const tablet = await connected(google, b, "F1"); // joins F1 first, so it has the same key
    if (opts.other === "F6") await switchTo(tablet, a, "F6");
    else await pointAt(tablet, "F3");
    await add(tablet, "t1");
    for (const id of ["p1", "p2"]) await tablet.store.deleteTransaction(id);
    await tablet.sync.syncNow();
    asNewTab();
    if (opts.reloaded) {
      session.setItem(KEY, firstTab);
      first = await openAgain(google, first);
      asNewTab();
    }
    const second = await openAgain(google, first);
    return { google, a, b, first, second };
  };
  /** The first tab types a row and syncs, and the request matching `hold` is kept at Google. */
  const waitingAt = async (s: Stage, hold: RegExp): Promise<{ answer: () => void; push: Promise<void> }> => {
    await add(s.first, "p3");
    const stalled = s.google.holdNext(hold);
    const push = s.first.sync.syncNow();
    await stalled.reached;
    return { answer: stalled.release, push };
  };
  /** Google answers the first tab. (A change of account leaves a note in F1 on its way out, so
   *  the folder is compared with what it held just before the answer.) `listing`: what it was
   *  waiting for was the folder's list of files, the push's first question, and everything it
   *  would ask next (the password file, a snapshot to check its key against) is for a phone that
   *  has left: none of it may be asked, not only nothing written. */
  const afterTheAnswer = async (label: string, s: Stage, waiting: { answer: () => void; push: Promise<void> }, listing = false): Promise<void> => {
    const mark = s.google.requests.length;
    const f1 = inF1(s.google);
    waiting.answer();
    const ended = await failure(() => waiting.push);
    await settle();
    ok(SAYS_REPOINTED.test(text(ended)), `${label}: the first tab's sync ends by saying the phone was changed in another tab ("${text(ended)}")`);
    eq(s.google.requests.slice(mark).filter((r) => WRITES.test(r)).join("; "), "", `${label}: it asks Google to write nothing`);
    if (listing) eq(s.google.requests.slice(mark).join("; "), "", `${label}: …and nothing else either, not even to read`);
    eq(inF1(s.google), f1, `${label}: the folder the phone left has the files it had, with what was in them`);
    eq(await holds(s.google, s.b, "F1"), "p1,p2", `${label}: a device that joins that folder loads what the phone kept there`);
  };
  try {
    {
      const s = await stage();
      const waiting = await waitingAt(s, SNAPSHOTS);
      await pointAt(s.second, "F3");
      await reviewAndReplace(s.second);
      eq(rows(await openAgain(s.google, s.second)), "t1", "(the phone now holds the other folder's data)");
      await afterTheAnswer("waiting on the folder's list of files, then Replace", s, waiting, true);
      eq(await holds(s.google, s.b, "F3"), "t1", "…and the folder the phone moved to has what it had");
    }
    {
      const s = await stage();
      const waiting = await waitingAt(s, SNAPSHOTS);
      await pointAt(s.second, "F3");
      await reviewAndMerge(s.second);
      await afterTheAnswer("waiting on the list of files, then Merge", s, waiting, true);
      // p1 and p2 the tablet deleted in F3, but this is the phone's first merge there: its rows were
      // never in F3 to be deleted, so the merge suggests keeping them (BUG-03, BUG-04); p3, typed on
      // the phone, arrives too.
      eq(await holds(s.google, s.b, "F3"), "p1,p2,p3,t1", "…and the merge went to the folder it was made for, and only there");
    }
    {
      const s = await stage({ reloaded: true });
      const waiting = await waitingAt(s, PASSWORD_FILES);
      await pointAt(s.second, "F3");
      await reviewAndReplace(s.second);
      await afterTheAnswer("a reloaded tab waiting on the password file, then Replace", s, waiting);
    }
    {
      // Away and back: the folder is the same one, but the phone holds the other folder's data
      // now, and its own file in F1 is something it has to review like anybody else's.
      const s = await stage({ reloaded: true });
      const waiting = await waitingAt(s, PASSWORD_FILES);
      await pointAt(s.second, "F3");
      await reviewAndReplace(s.second);
      await pointAt(s.second, "F1");
      eq(drive(s.second)?.folderId, "F1", "(the phone is back on the family folder, holding the other folder's data)");
      await afterTheAnswer("a reloaded tab waiting on the password file, the phone away and back", s, waiting);
    }
    {
      const s = await stage({ other: "F6" });
      const waiting = await waitingAt(s, SNAPSHOTS);
      eq(await switchTo(s.second, s.a, "F6"), "review", "(the second tab moves the phone to another account and its folder)");
      await reviewAndReplace(s.second);
      await afterTheAnswer("waiting on the list of files, then another account and its folder", s, waiting, true);
    }
    {
      // A reloaded tab has more to ask after the list of files (the folder's password file):
      // none of it is asked for a phone that has left.
      const s = await stage({ reloaded: true });
      const waiting = await waitingAt(s, SNAPSHOTS);
      await pointAt(s.second, "F3");
      await reviewAndReplace(s.second);
      await afterTheAnswer("a reloaded tab waiting on the list of files, then Replace", s, waiting, true);
    }
    {
      // No wait on Google at all: the phone is moved, and takes the other folder's data, in the
      // moment between the first tab's last check and its taking the rows to upload.
      const s = await stage();
      await add(s.first, "p3");
      const takeRows = s.first.store.exportForPublish.bind(s.first.store);
      s.first.store.exportForPublish = async (...named) => {
        s.first.store.exportForPublish = takeRows;
        await pointAt(s.second, "F3");
        await reviewAndReplace(s.second);
        return takeRows(...named);
      };
      const f1 = inF1(s.google);
      const mark = s.google.requests.length;
      const ended = await failure(() => s.first.sync.syncNow());
      await settle();
      const label = "moved in the moment before its rows are taken for upload";
      ok(SAYS_REPOINTED.test(text(ended)), `${label}: the first tab's sync ends by saying the phone was changed in another tab ("${text(ended)}")`);
      eq(s.google.requests.slice(mark).filter((r) => WRITES.test(r)).join("; "), "", `${label}: nothing is written to Google`);
      eq(inF1(s.google), f1, `${label}: the folder the phone left has the files it had, with what was in them`);
      eq(await holds(s.google, s.b, "F1"), "p1,p2", `${label}: a device that joins that folder loads what the phone kept there`);
    }
    {
      // The family folder has lost its password file (deleted in Drive, say). A sync puts it
      // back, but not on behalf of a phone that has left the folder while Google was answering.
      const s = await stage({ reloaded: true });
      for (const file of s.google.files("F1", "portfolio-keyring")) file.trashed = true;
      const waiting = await waitingAt(s, PASSWORD_FILES);
      await pointAt(s.second, "F3");
      const f1 = inF1(s.google);
      const mark = s.google.requests.length;
      waiting.answer();
      const ended = await failure(() => waiting.push);
      await settle();
      const label = "waiting on a password file the folder has lost";
      ok(SAYS_REPOINTED.test(text(ended)), `${label}: the first tab's sync ends by saying the phone was changed in another tab ("${text(ended)}")`);
      eq(s.google.requests.slice(mark).join("; "), "", `${label}: no password file is put back for a phone that has left, and nothing else is asked`);
      eq(inF1(s.google), f1, `${label}: the folder is as it was`);
    }
  } finally {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
}

section("[google/tabs] a sync that is waiting on Google when another tab changes the account doesn't finish as the account the phone has left");
{
  // The folder stays (both accounts can open it), so the rows belong where the sync was taking
  // them. But the phone no longer syncs as b, and nothing more is to be written in b's name: the
  // sync ends, and the next one publishes the row as the account the phone syncs with now.
  const { google, a, b, phone, second } = await sharedFolderInTwoTabs();
  await add(phone, "typed-before-the-change");
  const stalled = google.holdNext(SNAPSHOTS);
  const push = phone.sync.syncNow();
  await stalled.reached;
  await switchInPlace(second, a);
  const mark = google.requests.length;
  stalled.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => push))), "the first tab's sync ends by saying the phone was changed in another tab");
  await settle();
  eq(google.requestsBy(b, mark).filter((r) => /: (POST|PATCH|PUT|DELETE) /.test(r)).join("; "), "", "nothing is written as the account the phone has left");
  await phone.sync.syncNow();
  ok(google.requestsBy(a, mark).some((r) => /upload\/files/.test(r)), "the first tab's next sync publishes as the account the phone syncs with now");
  eq(await holds(google, a, "F1"), "one,typed-before-the-change", "…and the row typed before the change is in the folder");
}

section("[google/tabs] a push that began for one folder writes nothing to another: no snapshot, and no password file");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  /** A phone in two tabs on F1, the second with a row to publish, and an empty folder F4. */
  const start = async (): Promise<{ phone: Device; second: Device }> => {
    google.folder("F4", "Empty", b);
    const phone = await connected(google, b, "F1", ["p1"]);
    const second = await openAgain(google, phone);
    await add(second, "typed-in-second-tab");
    return { phone, second };
  };
  /** The first tab points the phone at the empty folder, and the second tab is rebuilt for it. */
  const repoint = async ({ phone, second }: { phone: Device; second: Device }): Promise<void> => {
    await pointAt(phone, "F4");
    await second.store.saveSettings({ drive: { clientId: CLIENT_ID } });
    second.sync.configureDrive(CLIENT_ID);
  };

  // While the push is still listing the old folder.
  let tabs = await start();
  let waiting = google.holdNext(/^GET \/files .*value='portfolio'/);
  let push = tabs.second.sync.syncNow();
  await waiting.reached;
  await repoint(tabs);
  waiting.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => push))), "repointed while it listed the old folder: the push stops");
  eq(google.files("F4").length, 0, "…with nothing at all written to the new folder");

  // While it is reading the old folder's password file, which is missing there: left to carry on,
  // the push would put the file back, into whichever folder the tab is pointed at by then.
  tabs = await start();
  for (const f of google.files("F1", "portfolio-keyring")) {
    await google.fetch(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${google.token(b)}` } });
  }
  waiting = google.holdNext(/^GET \/files .*value='portfolio-keyring'/);
  push = tabs.second.sync.syncNow();
  await waiting.reached;
  await repoint(tabs);
  waiting.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => push))), "repointed while it read the old folder's password file: the push stops");
  eq(google.files("F4").length, 0, "…and the new folder is not given a password file on the strength of the old one");
}

section("[google/tabs] a review of one folder's data can't be confirmed once the device syncs with another");
{
  // A review stays open for as long as the user likes. The phone has only just been pointed at
  // the family folder (so its record is blank), and a second tab is showing what that folder
  // holds when the first tab points the phone at yet another folder: the record is blank again,
  // exactly as it was when the review was worked out. Confirming the review now would load the
  // family folder's data and record it as read from the new one.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Family 2025", b);
  await connected(google, b, "F1", ["t1"]); // the tablet
  const laptop = await connected(google, b, "F1");
  await pointAt(laptop, "F3");
  await add(laptop, "l1");
  await laptop.sync.syncNow();
  const f3 = fileIds(google, "F3");

  const phone = await device(google);
  await add(phone, "p1", "p2"); // typed before sync was ever set up
  phone.window.signsIn(b);
  await pointAt(phone, "F1");
  await phone.sync.setupVault(PASSWORD);
  const second = await openAgain(google, phone);
  const review = await second.sync.checkRemote();
  ok(review !== null && review.doc.data.transactions?.some((t) => (t as Transaction).id === "t1") === true, "(the second tab is reviewing the family folder's data)");

  await pointAt(phone, "F3");
  const fresh = await second.sync.checkRemote(); // "Pull latest" again, in the second tab
  eq(drive(second)?.folderId, "F3", "asking again, the second tab catches up with the folder the device syncs with now");
  ok(fresh !== null && fresh.doc.data.transactions?.some((t) => (t as Transaction).id === "l1") === true, "…and is shown THAT folder's data");

  const record = JSON.stringify(await phone.store.persistedSyncState());
  const replace = await failure(() => second.sync.applyRemote(review!.doc, review!.fileId, review!.outstandingOthers, review!.base));
  ok(SAYS_REPOINTED.test(text(replace)), `confirming the old review as a replace is refused: "${text(replace)}"`);
  const merge = await failure(async () => second.sync.commitMerge(await second.sync.previewMerge(review!.doc, review!.fileId), {}));
  ok(SAYS_REPOINTED.test(text(merge)), `…and so is confirming it as a merge: "${text(merge)}"`);
  eq(rows(await openAgain(google, phone)), "p1,p2", "the phone's data is as it was");
  eq(JSON.stringify(await phone.store.persistedSyncState()), record, "…and so is its record of the new folder: nothing there counts as read");
  await second.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F3"), f3, "so nothing is published over the laptop's row");

  await reviewAndMerge(second);
  eq(await holds(google, b, "F3"), "l1,p1,p2,t1", "the review of the right folder goes through, and that folder ends up with every row");
}

section("[google/tabs] a look that arrives while the folder is being changed waits for the change to finish");
{
  // Changing folder is several steps: the new folder is named, then its password file is compared
  // with this device's key. A look that ran in between would read the new folder with the OLD
  // folder's key and report a snapshot that "couldn't be read", when the truth is simply that
  // the folder has its own password.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F5", "Someone else's", b);
  await connected(google, b, "F5", ["x1"], "another password");
  const theirs = google.files("F5", "portfolio")[0].id;
  for (const ask of ["a look on start", "Pull latest"] as const) {
    const phone = await connected(google, b, "F1", ["p1"]);
    const keyring = google.holdNext(/^GET \/files .*value='portfolio-keyring'/);
    const moving = pointAt(phone, "F5");
    await keyring.reached; // the phone has named the new folder and is reading its password file
    const mark = google.requests.length;
    const asked = ask === "a look on start" ? phone.sync.startupCheck().then((c) => c.kind) : failure(() => phone.sync.checkRemote()).then(text);
    await settle();
    eq(google.requests.length, mark, `${ask}: nothing is asked of Drive while the change is under way`);
    keyring.release();
    await moving;
    eq(await asked, ask === "a look on start" ? "locked-behind" : "sync not ready", `${ask}: then it sees the folder as it is, behind its own password`);
    eq(phone.sync.getStatus().problem, undefined, `${ask}: no "couldn't read the newest snapshot"`);
    ok(!google.requests.slice(mark).some((r) => r.endsWith(`GET /files/${theirs}`)), `${ask}: the other password's snapshot was never downloaded with this device's key`);
    eq(rows(phone), "p1", `${ask}: the phone's own row is untouched`);
  }
}

section("[google/tabs] a look at the folder from a tab that fell behind is a look at the right folder");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Empty", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const second = await openAgain(google, phone);
  phone.picker.picks("F3");
  await phone.sync.connectFolder(API_KEY);
  await phone.sync.syncNow(); // seeds the empty folder
  const mark = google.requests.length;
  eq((await second.sync.startupCheck()).kind, "up-to-date", "the second tab's check runs");
  eq(drive(second)?.folderId, "F3", "…against the folder the device syncs with now");
  const asked = google.requests.slice(mark);
  ok(asked.some((r) => r.endsWith("GET /files in F3")) && asked.every((r) => !r.includes("F1")), `…listing that one and asking nothing of the old one (${asked.length} requests)`);
}

section("[google/tabs] what a look finds new is judged by what the device has loaded, not by what one tab remembers");
{
  // Two tabs on one phone. The first loads the tablet's latest changes. The second remembers
  // nothing of that (tabs share the database, not memory), and the phone's record says the
  // snapshot is loaded: asked to look, the second tab must not offer it again.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const second = await openAgain(google, phone);
  await connected(google, b, "F1", ["from-the-tablet"]);
  eq((await phone.sync.startupCheck()).kind, "applied", "(the first tab loads the tablet's row)");
  const seen = (d: Device): number => (d.store.getState().settings.seenSnapshots ?? []).length;
  ok(seen(second) < (await phone.store.persistedSyncState()).seenSnapshots.length, "(the second tab's memory doesn't know that snapshot was loaded)");
  eq((await second.sync.startupCheck()).kind, "up-to-date", "the second tab finds nothing new: the phone has loaded it");
}

section("[google/tabs] a tab that fell behind can settle the device with the folder it syncs with now");
{
  // The first tab points the phone at an empty folder and publishes nothing there (it is closed,
  // say). The second tab is the only one left to do it. Catching up, it has to learn that the
  // phone now has work to publish (none of its rows are in the new folder), and afterwards that
  // the work is done: a tab left believing either the old "nothing to publish" or a version the
  // device has moved past would never publish, or never stop.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Empty", b);
  const phone = await connected(google, b, "F1", ["p1", "p2"]);
  const second = await openAgain(google, phone);
  eq(second.store.getState().dirty, false, "(the second tab starts with nothing to publish)");
  await pointAt(phone, "F3");
  eq(google.files("F3", "portfolio").length, 0, "(the first tab has published nothing to the new folder)");

  const ready = await second.sync.readyToLeave();
  eq(google.files("F3", "portfolio").length, 1, "asked whether the device is settled, the second tab publishes to the new folder");
  eq(ready.ok, true, "…and then says the device is settled with it");
  eq(second.store.getState().dirty, false, "…with nothing left to publish");
  eq(second.store.getState().version, (await phone.store.persistedSyncState()).localVersion, "the tab is at the version the device is at");
  eq(await holds(google, b, "F3"), "p1,p2", "and the new folder holds the phone's rows");

  // The same through a plain sync ("Sync now", autosave, the retry a failed sync leaves on a
  // timer). A row was typed in this tab before the phone was pointed elsewhere, so nothing but
  // the sync itself brings the tab up to date.
  google.folder("F4", "Empty too", b);
  const third = await openAgain(google, phone);
  await add(third, "typed-in-third-tab");
  await pointAt(phone, "F4");
  const f3 = snapshots(google, "F3");
  await third.sync.syncNow();
  eq(drive(third)?.folderId, "F4", "a plain sync from a tab that fell behind is with the folder the phone syncs with now");
  eq(third.sync.getStatus().phase, "ready", "…and it goes through");
  eq(snapshots(google, "F3"), f3, "…writing nothing to the folder the phone has left");
  eq(await holds(google, b, "F4"), "p1,p2,typed-in-third-tab", "…and the new folder gets every row, the one typed in that tab included");
}

section("[google/folder] a device that comes back to a folder it left reviews what it left there before publishing");
for (const how of ["Pick folder again", "Use a different Google account"] as const) {
  // Leave the family folder, load another folder's data over this device's, then come back. The
  // device finds its own earlier files in the family folder. They carry its id, but what it holds
  // now does not descend from them, and they may be the only copy of a row.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  // The other folder: in the same Drive for a re-pick, in the other account's for a switch.
  google.folder("F2", "Family 2025", how === "Pick folder again" ? b : a);
  /** Move `d` to the other folder or back, the way `how` says. Returns what the look at it found. */
  const go = async (d: Device, folder: "F1" | "F2"): Promise<string> => {
    if (how === "Use a different Google account") return switchTo(d, folder === "F1" ? b : a, folder);
    await pointAt(d, folder);
    return (await d.sync.startupCheck()).kind;
  };
  const phone = await connected(google, b, "F1", ["one"]);
  const laptop = await connected(google, b, "F1"); // same password, and it loads row "one"
  await go(laptop, "F2");
  await add(laptop, "only-in-f2");
  await laptop.sync.syncNow();
  await add(phone, "two");
  await phone.sync.syncNow();
  eq(await holds(google, b, "F1"), "one,two", `${how}: (the family folder holds the phone's two rows)`);

  eq(await go(phone, "F2"), "review", `${how}: (in the other folder, the phone is shown the laptop's data first)`);
  await reviewAndReplace(phone); // "Replace with snapshot": the phone now holds that folder's data
  await phone.sync.syncNow();
  eq(rows(phone), "one,only-in-f2", `${how}: (the phone holds the other folder's rows, and row 'two' no longer)`);

  const f1 = snapshots(google, "F1");
  eq(await go(phone, "F1"), "review", `${how}: back in the family folder, the phone is shown what that folder holds`);
  eq(snapshots(google, "F1"), f1, `${how}: …and has published nothing over it`);
  await phone.sync.syncNow().catch(() => {});
  eq(snapshots(google, "F1"), f1, `${how}: a sync attempt publishes nothing either`);
  ok(/Pull latest/.test(phone.sync.getStatus().message ?? ""), `${how}: …and says to review first: "${phone.sync.getStatus().message}"`);
  await add(phone, "three");
  await phone.sync.syncNow().catch(() => {});
  eq(snapshots(google, "F1"), f1, `${how}: nor does a later edit slip through`);
  eq(await holds(google, b, "F1"), "one,two", `${how}: the family folder still has row 'two', which no device holds any more`);

  await reviewAndMerge(phone);
  eq(rows(phone), "one,only-in-f2,three,two", `${how}: after the review the phone has every row`);
  eq(await holds(google, b, "F1"), "one,only-in-f2,three,two", `${how}: …and so does the family folder`);
}

section("[google/folder] …also when the folder it went to had a password of its own");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F5", "Someone else's", b);
  const phone = await connected(google, b, "F1", ["one", "two"]);
  await connected(google, b, "F5", ["theirs"], "another password");
  await pointAt(phone, "F5");
  await phone.sync.unlock("another password");
  await reviewAndReplace(phone);
  eq(rows(phone), "theirs", "(the phone holds the other folder's data now)");

  const f1 = snapshots(google, "F1");
  await pointAt(phone, "F1"); // back: the key for the other folder doesn't open this one
  eq((await phone.sync.startupCheck()).kind, "locked-behind", "back in the family folder, before the password is typed, the phone already says there is data to load");
  await phone.sync.unlock(PASSWORD);
  eq((await phone.sync.startupCheck()).kind, "review", "with the password, it is shown what the folder holds");
  await phone.sync.syncNow().catch(() => {});
  eq(snapshots(google, "F1"), f1, "…and it publishes nothing over it");
  eq(rows(phone), "theirs", "the phone's own data is as it was");
  eq(await holds(google, b, "F1"), "one,two", "the family folder still has both of its rows");
}

section("[google/folder] a tab that reloads after the device left its folder and came back doesn't write over the file it wrote there before");
{
  // A tab keeps writing to ONE file in the folder and remembers which across a reload, in
  // sessionStorage. Every look at the folder skips that file, and the next sync overwrites it in
  // place. If a tab takes that up for a file from an earlier stay in the folder, the file's rows
  // are never offered for review and are then destroyed.
  const KEY = "pf-sync-session-v2";
  const session = memoryStorage();
  Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true });
  /** Every tab has its own sessionStorage and this process has one: before a NEW tab or another
   *  device starts, it is emptied. */
  const asNewTab = (): void => session.removeItem(KEY);
  try {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F3", "Family 2025", b);
    const phone = await connected(google, b, "F1", ["one"]);
    asNewTab();
    const laptop = await connected(google, b, "F1");
    await pointAt(laptop, "F3");
    await add(laptop, "l1");
    await laptop.sync.syncNow();
    await add(phone, "two");
    await phone.sync.syncNow();
    const tab = session.getItem(KEY)!; // what the phone's first tab has in its sessionStorage
    const written = google.files("F1", "portfolio");
    eq(written.length, 1, "(the tab has written one file, twice, in place)");
    eq((JSON.parse(tab) as { fileId: string }).fileId, written[0].id, "(…and remembers which, for its next reload)");

    // In another tab, the phone goes to the other folder, loads its data, and comes back.
    asNewTab();
    const other = await openAgain(google, phone);
    await pointAt(other, "F3");
    await reviewAndReplace(other);
    await pointAt(other, "F1");
    eq(rows(other), "l1,one", "(the phone now holds the other folder's rows, and row 'two' no longer)");
    const f1 = snapshots(google, "F1");

    eq((await phone.sync.startupCheck()).kind, "review", "the first tab, still open, is shown the file it wrote here before, like anyone else's");
    await phone.sync.syncNow().catch(() => {});
    eq(snapshots(google, "F1"), f1, "…and doesn't write over it");

    session.setItem(KEY, tab); // the first tab is reloaded
    const reloaded = await openAgain(google, phone);
    eq((await reloaded.sync.startupCheck()).kind, "review", "reloaded, it is shown that file again");
    await reloaded.sync.syncNow().catch(() => {});
    eq(snapshots(google, "F1"), f1, "…and doesn't write over it");
    const again = await openAgain(google, phone); // …and reloaded once more, before any review
    eq((await again.sync.startupCheck()).kind, "review", "reloading again changes nothing about that");
    await again.sync.syncNow().catch(() => {});
    eq(snapshots(google, "F1"), f1, "…and still nothing is written over the file");

    // The tab's note of which file is its own can't be relied on by itself. Here it names that
    // file for the CURRENT stay; the file's own version says it is from before.
    const joinedAt = (await phone.store.persistedSyncState()).joinedAtVersion;
    session.setItem(KEY, JSON.stringify({ ...(JSON.parse(tab) as object), joinedAt }));
    const misled = await openAgain(google, phone);
    await misled.sync.syncNow().catch(() => {});
    eq(snapshots(google, "F1"), f1, "a tab told that the old file is its own for this stay doesn't write over it either");
    ok(/Pull latest/.test(misled.sync.getStatus().message ?? ""), "…and asks for the review");
    asNewTab();
    eq(await holds(google, b, "F1"), "one,two", "the family folder still has row 'two'");
  } finally {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
}

section("[google/folder] …nor does a tab that was locked while the device was away, once it is unlocked");
{
  // A locked tab has no sync engine, and sets aside which file it was writing to until it is
  // unlocked. That must not outlast the stay in the folder either.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Family 2025", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const laptop = await connected(google, b, "F1");
  await pointAt(laptop, "F3");
  await add(laptop, "l1");
  await laptop.sync.syncNow();
  await add(phone, "two");
  await phone.sync.syncNow();
  await phone.sync.lock();
  const other = await openAgain(google, phone); // another tab, where the phone is unlocked again
  await other.sync.unlock(PASSWORD);
  await pointAt(other, "F3");
  await reviewAndReplace(other);
  await pointAt(other, "F1");
  const f1 = snapshots(google, "F1");
  await phone.sync.unlock(PASSWORD);
  eq((await phone.sync.startupCheck()).kind, "review", "unlocked, the first tab is shown the file it wrote here before");
  await phone.sync.syncNow().catch(() => {});
  eq(snapshots(google, "F1"), f1, "…and doesn't write over it");
  eq(await holds(google, b, "F1"), "one,two", "the family folder still has row 'two'");
}

section("[google/folder] a tab that reloads while the device stays in a folder carries on in the file it was writing");
{
  // The other side of the rule above. The file a tab was writing belongs to one stay in one
  // folder, and a reload during that same stay is the same tab: it goes on in that file rather
  // than leaving a new one in the folder at every reload. Checked on a later stay (the device
  // was pointed here from another folder), where the tab's note has to name the stay to match.
  const KEY = "pf-sync-session-v2";
  const session = memoryStorage();
  Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true });
  try {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F3", "Family 2025", b);
    const phone = await connected(google, b, "F1", ["one"]);
    await pointAt(phone, "F3");
    await phone.sync.syncNow();
    ok((await phone.store.persistedSyncState()).joinedAtVersion > 0, "(the phone is on a later stay, in a folder it was pointed at)");
    const written = google.files("F3", "portfolio");
    eq(written.length, 1, "(it has written one file there)");

    const reloaded = await openAgain(google, phone);
    await add(reloaded, "two");
    await reloaded.sync.syncNow();
    eq(fileIds(google, "F3", "portfolio"), written[0].id, "reloaded, the tab writes on in that one file");
    const again = await openAgain(google, phone);
    await add(again, "three");
    await again.sync.syncNow();
    eq(fileIds(google, "F3", "portfolio"), written[0].id, "…and so it does after the next reload");
    session.removeItem(KEY); // the device joining next is not this tab
    eq(await holds(google, b, "F3"), "one,three,two", "the folder holds every row");
  } finally {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
}

section("[google/folder] …but never, under a new key, in the file it wrote under the old one");
{
  // A forgotten password reset with no key left gives the folder a NEW key. The file a tab was
  // writing is sealed with the old one, and is not that tab's file under the new key: its note of
  // "my file" must not be carried over to it. (The app starts by taking up the key the browser
  // kept, before it has a folder to talk to: `openAgain` starts in that order.)
  const KEY = "pf-sync-session-v2";
  const session = memoryStorage();
  Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true });
  try {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    const phone = await connected(google, b, "F1", ["one"]);
    const tab = session.getItem(KEY)!; // what the phone's first tab has in its sessionStorage
    const underOldKey = snapshots(google, "F1");
    eq(underOldKey.split(" ").length, 1, "(the tab has written one file, under the first password's key)");
    await phone.sync.lock(); // the password is forgotten: neither this tab nor the browser holds the key
    session.removeItem(KEY);
    const other = await openAgain(google, phone); // another tab, where the password is reset
    await other.sync.resetPassword("a new password");

    session.setItem(KEY, tab); // the first tab is reloaded: once is enough for it to matter
    const again = await openAgain(google, phone);
    await add(again, "two");
    await again.sync.syncNow();
    eq(again.sync.getStatus().phase, "ready", "(the reloaded tab syncs under the new key)");
    ok(snapshots(google, "F1").split(" ").includes(underOldKey), "the file written under the old key is exactly as it was");
    session.removeItem(KEY);
    eq(await holds(google, b, "F1", "a new password"), "one,two", "and the folder opens with the new password, with every row");
  } finally {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
}

/** A phone open in two tabs, syncing as b with a family folder that the person's other account
 *  (a) can open too. The FIRST tab is the one that signed in as b. */
async function sharedFolderInTwoTabs(): Promise<{ google: FakeGoogle; a: GoogleAccount; b: GoogleAccount; phone: Device; second: Device }> {
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", a, b);
  google.open("F1", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const second = await openAgain(google, phone);
  return { google, a, b, phone, second };
}

/** In tab `d`, move the phone to the other account on purpose. The folder stays. */
async function switchInPlace(d: Device, account: GoogleAccount): Promise<void> {
  d.window.signsIn(account);
  const choice = await d.sync.chooseAccount();
  if (choice.kind !== "keeps-folder") throw new Error(`expected keeps-folder, got ${choice.kind}`);
  await d.sync.switchAccount(choice);
}

const storedTarget = async (d: Device): Promise<string> => {
  const { accountId, folderId } = await d.store.persistedSyncState();
  return `${accountId ?? "no account"} / ${folderId ?? "no folder"}`;
};

section("[google/tabs] Reconnect in a tab that hasn't heard the account was changed doesn't change it back");
{
  // Tabs share the stored settings and the stored token, not memory. The first tab moved the phone
  // to another account on purpose. The second still names the old one: its Reconnect opens
  // Google's window on that account, and Google answers as it without asking.
  const { google, a, b, phone, second } = await sharedFolderInTwoTabs();
  await switchInPlace(phone, a);
  const inUse = await tokenInUse(phone);
  eq(drive(second)?.account?.id, b.id, "(the second tab still has the phone syncing as b)");
  ok(!second.sync.signedIn(), "(…finds no token it may use, and so offers Reconnect)");

  const mark = google.requests.length;
  second.window.signsIn(b);
  const check = await second.sync.reconnect();
  eq(JSON.stringify(second.window.asked.at(-1)), JSON.stringify({ prompt: "", login_hint: b.email }), "(the window was opened on the account this tab remembered)");
  eq(await storedTarget(phone), `${a.id} / F1`, "the phone still syncs as a: the old account was not put back");
  eq(drive(second)?.account?.id, a.id, "…and the second tab now knows it");
  eq(await tokenInUse(phone), inUse, "the first tab's sign-in was not replaced by the old account's");
  eq(google.requestsBy(b, mark).join(" | "), `${b.email}: GET /about`, "nothing was asked of Google as b beyond whose token that was");
  eq(check.kind, "up-to-date", "the first tab's sign-in reaches this one, so the tap ends connected");
  eq(second.sync.getStatus().authProblem, undefined, "…with nothing to explain: nobody picked a wrong account");
  await add(second, "two");
  const before = google.requests.length;
  await second.sync.syncNow();
  eq(google.requestsBy(b, before).length, 0, "the second tab syncs as a, never as b");
  eq(await holds(google, a, "F1"), "one,two", "…and its work reaches the folder");
}

section("[google/tabs] …and when the other tab's sign-in has run out, it says which account to reconnect as");
{
  const { google, a, b, phone, second } = await sharedFolderInTwoTabs();
  await switchInPlace(phone, a);
  anHourPasses(google);
  second.window.signsIn(b);
  eq((await second.sync.reconnect()).kind, "unavailable", "the reconnect as the old account goes no further");
  const why = second.sync.getStatus().authProblem ?? "";
  ok(why.includes(a.email) && /another tab/.test(why) && /Reconnect again/.test(why), `it says the account was changed, and what to do: "${why}"`);
  ok(!/You picked/.test(why), "…without blaming a wrong pick that nobody made");
  eq(await storedTarget(phone), `${a.id} / F1`, "the phone still syncs as a");
  ok(!second.sync.signedIn(), "the old account's token is not in use");
  ok(second.tokens.entries().every((kept) => !kept.includes(b.id)), "…and was not stored");
  second.window.signsIn(a);
  eq((await second.sync.reconnect()).kind, "up-to-date", "the next tap connects");
  eq(JSON.stringify(second.window.asked.at(-1)), JSON.stringify({ prompt: "", login_hint: a.email }), "…with Google's window opened on the account the phone syncs with now");
  eq(second.sync.getStatus().authProblem, undefined, "…and the message is gone");
}

section("[google/tabs] every other way to Google from a tab that fell behind uses the account the phone syncs with now");
{
  // The FIRST tab signed in as b itself, so it holds b's token in memory with most of its hour
  // left. The second tab moves the phone to a.
  const { google, a, phone, second } = await sharedFolderInTwoTabs();
  await switchInPlace(second, a);
  ok(phone.sync.signedIn(), "(the first tab still counts itself signed in, as b)");
  let mark = google.requests.length;
  // The pretend Google has no Sheets: all that matters here is who the request was made as.
  await failure(() => phone.sync.priceOracle()!.quote(["VOO"]));
  eq(google.requests.slice(mark).join(" | "), `${a.email}: POST /v4/spreadsheets`, "the price sheet is asked for as a");

  const stale = await sharedFolderInTwoTabs();
  await switchInPlace(stale.second, stale.a);
  stale.phone.picker.picks("F1");
  await stale.phone.sync.connectFolder(API_KEY); // "Pick folder again"
  eq(stale.phone.picker.shownTo.at(-1), stale.a.email, "the folder picker opens as a");
  eq(await storedTarget(stale.phone), `${stale.a.id} / F1`, "…and the phone still syncs as a");

  const settled = await sharedFolderInTwoTabs();
  await switchInPlace(settled.second, settled.a);
  mark = settled.google.requests.length;
  await add(settled.phone, "two");
  eq(JSON.stringify(await settled.phone.sync.readyToLeave()), JSON.stringify({ ok: true }), "'is this device settled?' is answered about the account in use");
  eq(settled.google.requestsBy(settled.b, mark).length, 0, "…with nothing done as b");

  const out = await sharedFolderInTwoTabs();
  await switchInPlace(out.second, out.a);
  anHourPasses(out.google);
  const ready = await out.phone.sync.readyToLeave();
  const said = ready.ok ? "(settled)" : ready.why;
  ok(said.includes(out.a.email) && !said.includes(out.b.email), `…and with nobody signed in, the account it says to reconnect as is a: "${said}"`);
}

section("[google/tabs] a tab that fell behind asks for the password of the folder the phone syncs with now");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F5", "Someone else's", b);
  await connected(google, b, "F5", ["theirs"], "another password");
  const phone = await connected(google, b, "F1", ["mine"]);
  const second = await openAgain(google, phone);
  await second.sync.lock();
  await pointAt(phone, "F5"); // the first tab points the phone at a folder with its own password
  ok(/Incorrect password/.test(text(await failure(() => second.sync.unlock(PASSWORD)))), "the old folder's password no longer unlocks the second tab");
  await second.sync.unlock("another password");
  eq(drive(second)?.folderId, "F5", "the new folder's password does, for the new folder");
  eq((await second.sync.startupCheck()).kind, "review", "…and its data is offered for review");
  eq(rows(second), "mine", "the phone's own data is as it was");
}

section("[google/tabs] the price sheet: a token Google refuses is dropped, and a request is never left hanging");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await device(google);
  phone.window.signsIn(b, 7200);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  const signals: unknown[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    signals.push(init?.signal);
    return real(input, init);
  };
  await failure(() => phone.sync.priceOracle()!.quote(["VOO"]));
  ok(signals.length === 1 && signals[0] instanceof AbortSignal, "a request to the sheet carries a signal that cuts it off");
  globalThis.fetch = real;
  anHourPasses(google);
  ok(phone.sync.signedIn(), "(a device that still counts itself signed in, with a token Google no longer accepts)");
  const refused = await failure(() => phone.sync.priceOracle()!.quote(["VOO"]));
  ok(refused instanceof SignInRequiredError, "the refusal is reported as a sign-in to redo");
  ok(!phone.sync.signedIn(), "…and the token is dropped, so Reconnect is offered instead of the same refusal again");
}

section("[google/tabs] on a device set up before accounts were remembered, the first account let in is the only one");
{
  /** Such a phone, in three tabs, with nothing signed in. `F1` is in both accounts' Drive. */
  const old = async () => {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    const b = google.account("b@example.com");
    google.folder("F1", "Family", a, b);
    google.open("F1", a);
    google.folder("F2", "A's own folder", a);
    const phone = await connected(google, b, "F1", ["one"]);
    await phone.store.saveSettings({ drive: { account: undefined } });
    phone.tokens.removeItem(`pf-gtoken-${CLIENT_ID}`);
    return { google, a, b, first: await openAgain(google, phone), second: await openAgain(google, phone), third: await openAgain(google, phone) };
  };

  // One tab after the other.
  const opened = await old();
  const third = opened.third;
  let { google, a, b, first, second } = opened;
  first.window.signsIn(b);
  eq((await first.sync.reconnect()).kind, "up-to-date", "(the first tab reconnects as b, which the folder vouches for)");
  eq(drive(second)?.account, undefined, "(the second tab has no account on record yet)");
  let mark = google.requests.length;
  second.window.signsIn(a); // the folder would vouch for this one too, if it were asked
  eq((await second.sync.reconnect()).kind, "unavailable", "in the second tab, the other account is turned away");
  let why = second.sync.getStatus().authProblem ?? "";
  ok(why.includes(a.email) && why.includes(b.email) && /You picked/.test(why), `…as a wrong pick, with both accounts named: "${why}"`);
  eq(google.requestsBy(a, mark).join(" | "), `${a.email}: GET /about`, "the folder was not even asked about it");
  eq(await storedTarget(first), `${b.id} / F1`, "the phone still syncs as b");
  ok(first.sync.signedIn() && first.tokens.entries().every((kept) => !kept.includes(a.id)), "…and the first tab's sign-in is untouched");
  eq(drive(third)?.account, undefined, "(a third tab has not heard of any of it)");
  third.window.signsIn(a);
  third.picker.picks("F2");
  ok((await failure(() => third.sync.connectFolder(API_KEY))) instanceof WrongAccountError, "'Pick folder again' as the other account is turned away in such a tab too");
  eq(third.picker.shown, 0, "…before the folder picker is ever shown");

  // Both at once: the folder is being asked about a when the first tab lets b in.
  ({ google, a, b, first, second } = await old());
  const asking = google.holdNext(/^GET \/files\/F1 /);
  second.window.signsIn(a);
  const late = second.sync.reconnect();
  await asking.reached;
  first.window.signsIn(b);
  eq((await first.sync.reconnect()).kind, "up-to-date", "(while the folder is asked about a, the first tab lets b in)");
  asking.release();
  eq((await late).kind, "unavailable", "the second tab's answer comes too late to count");
  why = second.sync.getStatus().authProblem ?? "";
  ok(/another tab/.test(why) && /Reconnect again/.test(why) && !/Close this/.test(why), `…and it says so in words that fit beside the Reconnect button: "${why}"`);
  eq(await storedTarget(first), `${b.id} / F1`, "the account let in first is not replaced");
  ok(first.tokens.entries().every((kept) => !kept.includes(a.id)), "…and the late account's token was not stored");

  // The first tab moves the phone to the other account and that account's own folder, on purpose
  // ("Pick folder again"). The second still has the old folder and no account: left to judge from
  // that, the old folder would vouch for b, and the phone would sync as b with a folder b can't open.
  ({ google, a, b, first, second } = await old());
  first.window.signsIn(a);
  first.picker.picks("F2");
  await first.sync.connectFolder(API_KEY);
  eq(await storedTarget(first), `${a.id} / F2`, "(the first tab moved the phone to a, and a's folder)");
  mark = google.requests.length;
  second.window.signsIn(b);
  eq((await second.sync.reconnect()).kind, "unavailable", "the second tab's reconnect as the old account is turned away");
  why = second.sync.getStatus().authProblem ?? "";
  ok(why.includes(a.email) && why.includes(b.email), `…with both accounts named: "${why}"`);
  eq(await storedTarget(first), `${a.id} / F2`, "the phone still syncs as a with a's folder");
  eq(google.requestsBy(b, mark).join(" | "), `${b.email}: GET /about`, "and nothing was asked as b beyond whose token that was");
}

section("[google/tabs] a folder picked for a device that another tab has changed meanwhile is not connected");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "A's own folder", a);
  const phone = await connected(google, b, "F1", ["one"]);
  await phone.store.saveSettings({ drive: { account: undefined } });
  phone.tokens.removeItem(`pf-gtoken-${CLIENT_ID}`);
  const first = await openAgain(google, phone);
  const second = await openAgain(google, phone);
  // The second tab: "Pick folder again", signed in as the other account, its own folder picked.
  // While Google's picker is open, the first tab reconnects as b.
  second.window.signsIn(a);
  second.picker.picks("F2");
  second.picker.whileOpen = async () => {
    first.window.signsIn(b);
    await first.sync.reconnect();
  };
  const refused = await failure(() => second.sync.connectFolder(API_KEY));
  ok(refused instanceof SyncTargetChangedError, `the pick is refused: "${text(refused)}"`);
  eq(await storedTarget(first), `${b.id} / F1`, "the phone still syncs with the family folder, as b");
  ok(second.tokens.entries().every((kept) => !kept.includes(a.id)), "the other account's token was not stored over b's");
  ok(first.sync.signedIn(), "…so the first tab is still connected");
  eq(google.files("F2").length, 0, "and nothing was written to the other account's folder");
}

section("[google/tabs] …also when the tab with the picker open has heard of the change by the time the pick comes back");
{
  // "Pick folder again" was tapped while the phone synced with the family folder: that is what
  // the pick replaces. The other tab moves the phone meanwhile, and this tab learns of it (a look
  // at the folder, which a tab does whenever it is shown again). The pick is still one made for
  // the family folder, not for wherever the phone has gone since.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Family 2025", b);
  google.folder("F4", "Photos, by mistake", b);
  const first = await connected(google, b, "F1", ["one"]);
  const second = await openAgain(google, first);
  second.picker.picks("F4");
  second.picker.whileOpen = async () => {
    await pointAt(first, "F3");
    await second.sync.startupCheck();
    eq(drive(second)?.folderId, "F3", "(with the picker still open, the second tab has heard the phone moved)");
  };
  const refused = await failure(() => second.sync.connectFolder(API_KEY));
  ok(refused instanceof SyncTargetChangedError, `the pick is refused: "${text(refused)}"`);
  eq(await storedTarget(first), `${b.id} / F3`, "the phone syncs with the folder the first tab chose");
  eq(google.files("F4").length, 0, "…and nothing was written to the folder picked in the second");
}

section("[google/tabs] changing the account from a tab that fell behind is worked out, and confirmed, against what the phone syncs with now");
{
  const start = async () => {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F3", "Family 2025", b);
    google.folder("F2", "New home", a);
    const phone = await connected(google, b, "F1", ["one"]);
    return { google, a, b, phone, second: await openAgain(google, phone) };
  };
  const notes = (google: FakeGoogle): string => ["F1", "F3", "F2"].map((f) => `${f}:${google.files(f, "portfolio-moved").length}`).join(" ");

  // The folder was changed in the first tab BEFORE the second chooses an account.
  let { google, a, b, phone, second } = await start();
  await pointAt(phone, "F3");
  second.window.signsIn(a);
  const choice = await second.sync.chooseAccount();
  if (choice.kind === "same") throw new Error("unreachable");
  eq(choice.from.folder?.id, "F3", "what the dialog shows as 'now' is the folder the phone syncs with as stored");
  eq(choice.kind, "needs-folder", "…and that is the folder the new account was checked against");
  second.picker.picks("F2");
  const moved = await second.sync.switchAccount(choice, (await second.sync.pickFolderFor(choice.grant, API_KEY))!);
  eq(moved.noteLeft, true, "the switch goes through");
  eq(notes(google), "F1:0 F3:1 F2:0", "…and the note is left in the folder the phone actually left");
  eq(await storedTarget(phone), `${a.id} / F2`, "the phone syncs as a with the new folder");

  // The folder is changed in the first tab AFTER the choice, before it is confirmed.
  ({ google, a, b, phone, second } = await start());
  second.window.signsIn(a);
  const early = await second.sync.chooseAccount();
  if (early.kind === "same") throw new Error("unreachable");
  second.picker.picks("F2");
  const picked = await second.sync.pickFolderFor(early.grant, API_KEY);
  await pointAt(phone, "F3");
  const asked = google.requests.length;
  let refused = await failure(() => second.sync.switchAccount(early, picked!));
  ok(refused instanceof SyncTargetChangedError && SAYS_REPOINTED.test(text(refused)), `confirming is refused: "${text(refused)}"`);
  eq(google.requests.length, asked, "…before anything is asked of Drive: no note is written, not even one to take back");
  eq(notes(google), "F1:0 F3:0 F2:0", "no note was left anywhere");
  eq(await storedTarget(phone), `${b.id} / F3`, "the phone syncs with what the first tab set");
  ok(second.tokens.entries().every((kept) => !kept.includes(a.id)), "…and the chosen account's token was not stored");
  eq(google.files("F2").length, 0, "nothing was written to its folder");

  // The folder is changed in the first tab while the note is on its way to the old folder.
  ({ google, a, b, phone, second } = await start());
  second.window.signsIn(a);
  const late = await second.sync.chooseAccount();
  if (late.kind === "same") throw new Error("unreachable");
  second.picker.picks("F2");
  const folder = await second.sync.pickFolderFor(late.grant, API_KEY);
  const note = google.holdNext(/^POST \/upload\/files/);
  const switching = second.sync.switchAccount(late, folder!);
  await note.reached;
  await pointAt(phone, "F3");
  note.release();
  refused = await failure(() => switching);
  ok(SAYS_REPOINTED.test(text(refused)), `the switch is refused: "${text(refused)}"`);
  eq(notes(google), "F1:0 F3:0 F2:0", "the note it had just left, saying it moved to the other account, is taken back");
  eq(await storedTarget(phone), `${b.id} / F3`, "the phone syncs with what the first tab set");
  ok(second.tokens.entries().every((kept) => !kept.includes(a.id)), "…and the chosen account's token was not stored");

  // The folder is changed in the first tab after the choice, and the second tab has HEARD of it
  // by the time the person confirms (a look at the folder). What is confirmed is still what the
  // dialog showed: leaving the family folder. Not whatever the tab has learned since.
  ({ google, a, b, phone, second } = await start());
  second.window.signsIn(a);
  const shown = await second.sync.chooseAccount();
  if (shown.kind === "same") throw new Error("unreachable");
  second.picker.picks("F2");
  const chosen = await second.sync.pickFolderFor(shown.grant, API_KEY);
  await pointAt(phone, "F3");
  await second.sync.startupCheck();
  eq(drive(second)?.folderId, "F3", "(the second tab has caught up with the first)");
  refused = await failure(() => second.sync.switchAccount(shown, chosen!));
  ok(refused instanceof SyncTargetChangedError, `confirming what the dialog showed is refused all the same: "${text(refused)}"`);
  eq(notes(google), "F1:0 F3:0 F2:0", "no note was left anywhere");
  eq(await storedTarget(phone), `${b.id} / F3`, "the phone syncs with what the first tab set");
  eq(google.files("F2").length, 0, "…and nothing was written to the chosen account's folder");

  // The SAME switch is confirmed in both tabs. The second tab's note is on its way when the
  // first tab finishes. The second is refused, but the move its note tells of was made: the note
  // is true, and stays.
  ({ google, a, b, phone, second } = await start());
  phone.window.signsIn(a);
  const one = await phone.sync.chooseAccount();
  second.window.signsIn(a);
  const two = await second.sync.chooseAccount();
  if (one.kind === "same" || two.kind === "same") throw new Error("unreachable");
  phone.picker.picks("F2");
  second.picker.picks("F2");
  const forOne = await phone.sync.pickFolderFor(one.grant, API_KEY);
  const forTwo = await second.sync.pickFolderFor(two.grant, API_KEY);
  const onItsWay = google.holdNext(/^POST \/upload\/files/);
  const behind = second.sync.switchAccount(two, forTwo!);
  await onItsWay.reached;
  await phone.sync.switchAccount(one, forOne!);
  onItsWay.release();
  refused = await failure(() => behind);
  ok(SAYS_REPOINTED.test(text(refused)), `the second tab is told the phone was changed meanwhile: "${text(refused)}"`);
  eq(await storedTarget(phone), `${a.id} / F2`, "(the phone syncs as a with the new folder: the first tab's switch went through)");
  eq(notes(google), "F1:2 F3:0 F2:0", "the second tab's note is not taken back: the phone did move where it says");
}

section("[google/switch] a note is shown where it applies: on a locked device too, and never for a folder the device has left");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  google.folder("F3", "Family 2025", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const tablet = await connected(google, b, "F1");
  const laptop = await connected(google, b, "F1");
  const locked = await connected(google, b, "F1");
  await locked.sync.lock();
  await switchTo(phone, a, "F2"); // leaves a note in the family folder

  await locked.sync.startupCheck();
  await settle();
  eq(locked.sync.getStatus().moved?.to, a.email, "a locked device is told too: the note is not behind the password");

  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, a.email, "(the tablet is told the phone moved)");
  await pointAt(tablet, "F3");
  eq(tablet.sync.getStatus().moved, undefined, "pointed at another folder, the tablet no longer shows the note about the old one");

  // The laptop is fetching the note when it is pointed at another folder.
  const reading = google.holdNext(/^GET \/files .*value='portfolio-moved'/);
  await laptop.sync.startupCheck();
  await reading.reached;
  await pointAt(laptop, "F3");
  reading.release();
  await settle();
  eq(laptop.sync.getStatus().moved, undefined, "a note that arrives after the folder changed is not shown either");
}

section("[google/switch] 'Got it' on a note covers every older note too");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const tablet = await connected(google, b, "F1");
  const leave = (deviceId: string, at: string, to: string): void =>
    void google.drop("F1", { name: deviceId, appProperties: { pfApp: "portfolio-moved", at }, body: new TextEncoder().encode(JSON.stringify({ at, deviceId, to })) });
  leave("laptop", "2001-01-01T00:00:00.000Z", "c@example.com"); // a note from long ago
  await switchTo(phone, a, "F2");
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, a.email, "(the newest note is the one shown)");
  await tablet.sync.dismissMoveNotice();

  await switchTo(phone, b, "F1"); // the phone comes back, and takes its own note away
  eq(google.files("F1", "portfolio-moved").map((f) => f.name).join(","), "laptop", "(only the old note is left in the folder)");
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved, undefined, "the older note doesn't come up in place of the one that was dismissed");
  leave("desktop", fromNow(10), "d@example.com");
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, "d@example.com", "a move made after that is news");
}

section("[google/switch] a note whose date can't be believed is never shown, and never hides a real one");
{
  // The date a note is listed under is a property of a file that anyone with the folder can
  // edit. Notes are ordered and dismissed by it: one that isn't a date would be shown as "Invalid
  // Date", and "Got it" on one dated years ahead would hide every real note until then.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const tablet = await connected(google, b, "F1", ["one"]);
  const leave = (name: string, listedAt: string, to: string): void =>
    void google.drop("F1", { name, appProperties: { pfApp: "portfolio-moved", at: listedAt }, body: new TextEncoder().encode(JSON.stringify({ at: fromNow(-60), deviceId: name, to })) });
  const shown = async (): Promise<string | undefined> => {
    await tablet.sync.startupCheck();
    await settle();
    return tablet.sync.getStatus().moved?.to;
  };
  leave("no-date", "zzzz", "x@example.com");
  leave("loose-date", "2026-12-06", "y@example.com");
  leave("no-such-day", "2026-02-30T00:00:00.000Z", "w@example.com");
  eq(await shown(), undefined, "a note listed under something that isn't a full timestamp is not shown");
  leave("years-ahead", "2999-01-01T00:00:00.000Z", "z@example.com");
  eq(await shown(), undefined, "nor is one dated years ahead of this device's clock");
  leave("laptop", fromNow(-30), "c@example.com");
  eq(await shown(), "c@example.com", "a real note is shown, past all of those");
  ok(Number.isFinite(Date.parse(tablet.sync.getStatus().moved?.at ?? "")), "…with a date that can be shown");
  await tablet.sync.dismissMoveNotice();
  eq(await shown(), undefined, "'Got it' takes it away");
  leave("desktop", fromNow(-5), "d@example.com");
  eq(await shown(), "d@example.com", "…and the next real move is still news");
  leave("fast-clock", fromNow(3600), "e@example.com");
  eq(await shown(), "e@example.com", "a device whose clock runs an hour fast is still believed");
}

section("[google/switch] a folder under another password that holds no data yet still asks for that password");
{
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "Someone else's", a);
  google.folder("F4", "Empty", a);
  const phone = await connected(google, b, "F1", ["mine"]);
  await connected(google, a, "F2", [], "another password"); // a password was set there, and nothing synced yet
  phone.window.signsIn(a);
  const choice = await phone.sync.chooseAccount();
  if (choice.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${choice.kind}`);
  phone.picker.picks("F2");
  const picked = await phone.sync.pickFolderFor(choice.grant, API_KEY);
  eq(picked?.hasData, true, "the folder is reported as already set up");
  const f2 = fileIds(google, "F2");
  const moved = await phone.sync.switchAccount(choice, picked!);
  eq(moved.check.kind, "up-to-date", "(the look at the folder finds no snapshots, so nothing to be behind on)");
  eq(moved.needsPassword, true, "the result still says a password is needed");
  ok(accountSwitchSummary(a.email, moved).includes("I already have one"), "…and so does the sentence the dialog ends on");
  await phone.sync.syncNow().catch(() => {});
  eq(fileIds(google, "F2"), f2, "nothing is written there meanwhile");
  eq(rows(phone), "mine", "…and the phone's data is as it was");

  // A device that never had a password is not sent to type "the folder's own".
  const plain = await device(google);
  plain.window.signsIn(b);
  plain.picker.picks("F1");
  await plain.sync.connectFolder(API_KEY);
  plain.window.signsIn(a);
  const other = await plain.sync.chooseAccount();
  if (other.kind !== "needs-folder") throw new Error(`expected needs-folder, got ${other.kind}`);
  plain.picker.picks("F4");
  const empty = await plain.sync.switchAccount(other, (await plain.sync.pickFolderFor(other.grant, API_KEY))!);
  eq(empty.needsPassword, false, "a device with no password of its own, moved to an empty folder, is not asked for one");
}

section("[google/look] looks at the folder run one at a time, and one that breaks doesn't stop the next");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const listing = google.holdNext(/^GET \/files .*value='portfolio' /);
  const first = phone.sync.startupCheck();
  await listing.reached;
  const mark = google.requests.length;
  const next = phone.sync.startupCheck();
  await settle();
  eq(google.requests.length, mark, "a second look asks nothing of Drive while the first is still looking");
  listing.release();
  eq(`${(await first).kind}, ${(await next).kind}`, "up-to-date, up-to-date", "both then get their answer");
  ok(google.requests.length > mark, "…the second from a look of its own");

  // A look that ends in an error nobody planned for: here, something listening to the status breaks.
  const stop = phone.sync.subscribe(() => {
    throw new Error("a listener broke");
  });
  google.trouble = { kind: "offline" };
  ok((await failure(() => phone.sync.startupCheck())) !== null, "(a look that ends in an unplanned error)");
  stop();
  google.trouble = null;
  eq((await phone.sync.startupCheck()).kind, "up-to-date", "…doesn't stop the next look from running");

  // Another tab disconnects the folder.
  const second = await openAgain(google, phone);
  await phone.store.saveSettings({ drive: { folderId: undefined, folderName: undefined } });
  eq((await second.sync.startupCheck()).kind, "no-folder", "a tab that learns as it looks that the phone has no folder any more says that, not 'couldn't reach the folder'");
  eq(second.sync.getStatus().lastCheck, undefined, "…and reports nothing about a folder it no longer has");
}

section("[google/reconnect] nothing is published until the folder has been looked at");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  anHourPasses(google);
  await add(phone, "two");
  const f1 = snapshots(google, "F1");
  // The sign-in works; the look at the folder that follows it doesn't get through (one failed request).
  google.trouble = { kind: "server-error", only: /^\/files$/, times: 1 };
  phone.window.signsIn(b);
  eq((await phone.sync.reconnect()).kind, "unavailable", "(the look at the folder failed)");
  eq(snapshots(google, "F1"), f1, "the phone's waiting work is not published on the strength of no look at all");
  ok(phone.store.getState().dirty, "…and is still waiting");
  eq((await phone.sync.startupCheck()).kind, "up-to-date", "the next look goes through");
  await phone.sync.syncNow();
  eq(await holds(google, b, "F1"), "one,two", "…and then it is published");
}

section("[google/reconnect] Google's window opens inside the tap");
{
  // A browser opens a popup only from the tap itself, so the app gets Google's sign-in ready as
  // it starts. If that were left to the tap, the window would be asked for a moment too late.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["one"]);
  const started = await openAgain(google, phone);
  anHourPasses(google);
  started.window.staysOpen();
  const windows = started.window.asked.length;
  const tap = started.sync.reconnect();
  eq(started.window.asked.length, windows + 1, "by the time reconnect() returns, Google's window has been asked for");
  started.window.signsIn(b);
  started.window.answer();
  eq((await tap).kind, "up-to-date", "…and the same tap gets its answer");
}

section("[google/tabs] a new password set in a tab that fell behind goes to the folder the phone syncs with now");
{
  const { google, b, phone, second } = await twoTabs();
  await pointAt(phone, "F3");
  const before = { f1: fileIds(google, "F1", "portfolio-keyring"), f3: google.files("F3", "portfolio-keyring").length };
  await second.sync.changePassword("a new password");
  eq(fileIds(google, "F1", "portfolio-keyring"), before.f1, "the folder the phone has left keeps the password file it had");
  eq(google.files("F3", "portfolio-keyring").length, before.f3 + 1, "the new one is in the folder the phone syncs with");
  eq(await holds(google, b, "F3", "a new password"), "p1,t1", "…which now opens with the new password");
  ok((await failure(() => connected(google, b, "F1", [], "a new password"))) !== null, "…while the old folder still opens only with the old one");
}

section("[google/tabs] a forgotten password reset in a tab that fell behind resets the folder the phone syncs with now");
{
  // A reset with no key left writes a NEW key's password file. In the folder the phone has left
  // that file would lock out every device still syncing there: their key no longer matches the
  // folder's newest password file, and the key that file holds opens none of the folder's data.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F4", "Empty", b);
  const phone = await connected(google, b, "F1", ["p1", "p2"]);
  const second = await openAgain(google, phone);
  await pointAt(phone, "F4");
  await phone.sync.syncNow(); // the phone's rows are in the new folder, under the password it had
  await second.sync.lock(); // the password is forgotten: neither this tab nor the browser holds the key
  const f1 = fileIds(google, "F1");
  await second.sync.resetPassword("a new password");
  eq(fileIds(google, "F1"), f1, "the folder the phone has left is given no new password file, and nothing else");
  eq(await holds(google, b, "F4", "a new password"), "p1,p2", "the folder the phone syncs with now opens with the new password");
  eq(await holds(google, b, "F1"), "p1,p2", "…and the one it left still opens with the password it had");
}

section("[google/tabs] a password reset begun for one folder doesn't record its fresh start against another");
{
  // A reset with no key left declares everything in the folder superseded by this device's data.
  // That is a statement about the folder the reset looked at, and no other.
  const { google, phone, second, f3 } = await twoTabs();
  await second.sync.lock(); // the password is forgotten: neither this tab nor the browser holds the key
  const upload = google.holdNext(/^POST \/upload\/files/);
  const reset = second.sync.resetPassword("a new password");
  await upload.reached; // the new password file is on its way to the family folder
  await pointAt(phone, "F3");
  upload.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => reset))), "the reset stops when it finds the phone syncs with another folder");
  eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "the phone's record still says the new folder is unread");
  eq(fileIds(google, "F3"), f3, "…and nothing was written there");

  // The same, when the resetting tab has itself heard of the move by then: it is now pointed at
  // the new folder, and the fresh start it worked out for the old one is not a statement about
  // this one. It stops before it asks the new folder anything.
  {
    const { google, phone, second, f3 } = await twoTabs();
    await second.sync.lock();
    const upload = google.holdNext(/^POST \/upload\/files/);
    const reset = second.sync.resetPassword("a new password");
    await upload.reached;
    await pointAt(phone, "F3");
    await hearsOfTheMove(second);
    const mark = google.requests.length;
    upload.release();
    ok(SAYS_REPOINTED.test(text(await failure(() => reset))), "having heard of the move, the reset stops just the same");
    await settle();
    eq(google.requests.slice(mark).filter((r) => r.includes("F3")).join("; "), "", "…without asking the new folder for anything");
    eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "the phone's record still says the new folder is unread");
    eq(fileIds(google, "F3"), f3, "…and nothing was written there");
  }

  // And when the move lands in the moment after the reset has recorded its new key on the phone,
  // and the resetting tab hears of it at once: the new password file is the family folder's. It
  // goes there or nowhere, never to the folder the tab is pointed at by then, where it would
  // outrank the password file every device in that folder unlocks with.
  {
    const { google, phone, second, f3 } = await twoTabs();
    await second.sync.lock();
    const save = second.store.saveSettings.bind(second.store);
    second.store.saveSettings = async (change) => {
      second.store.saveSettings = save;
      await save(change); // the reset's first write: its new key, recorded while the phone is still on F1
      await pointAt(phone, "F3");
      await hearsOfTheMove(second);
    };
    ok(SAYS_REPOINTED.test(text(await failure(() => second.sync.resetPassword("a new password")))), "moved just after the new key was recorded, the reset stops as well");
    await settle();
    eq(drive(second)?.folderId, "F3", "(the resetting tab was pointed at the new folder by then)");
    eq(fileIds(google, "F3"), f3, "the folder the phone moved to has exactly what it had: no new password file");
    eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "…and the phone's record still says it is unread");
  }
}

/** The password file a device has on record, as a reload would find it: whose key, which version. */
const passwordOnRecord = async (d: Device): Promise<string> => {
  const keyring = (await createPortfolioStore(d.database)).getState().settings.vaultKeyring;
  return keyring ? `${keyring.dekId} v${keyring.version}` : "none";
};

/** A phone open in two tabs on the family folder (F1), and a folder (F5) that another device
 *  protects with a password and a key of its own. */
async function twoTabsAndAnotherVault(): Promise<{ google: FakeGoogle; b: GoogleAccount; phone: Device; second: Device }> {
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F5", "Under another password", b);
  await connected(google, b, "F5", ["theirs"], "another password");
  const phone = await connected(google, b, "F1", ["p1"]);
  const second = await openAgain(google, phone);
  return { google, b, phone, second };
}

/** In tab `d`, the phone is pointed at the folder under the other password and unlocked for it. */
async function moveToTheOtherVault(d: Device): Promise<void> {
  await pointAt(d, "F5");
  await d.sync.unlock("another password");
}

section("[google/tabs] a password change that was waiting on Google when another tab moved the phone changes nothing");
{
  // The first tab has asked the family folder for its password file. Meanwhile the phone is moved
  // to a folder with a password and a key of its own, and unlocked for it. Finished now, the
  // change would record the family folder's key on a phone that syncs elsewhere (its next sync
  // could then put that password file into the other folder, locking out every device there),
  // and would change the password of a folder the phone has left.
  const { google, b, phone, second } = await twoTabsAndAnotherVault();
  const asked = google.holdNext(PASSWORD_FILES);
  const changing = phone.sync.changePassword("a new password");
  await asked.reached;
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  const files = `${fileIds(google, "F1", "portfolio-keyring")} | ${fileIds(google, "F5", "portfolio-keyring")}`;
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => changing))), "the change ends by saying the phone was changed in another tab");
  await settle();
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  eq(`${fileIds(google, "F1", "portfolio-keyring")} | ${fileIds(google, "F5", "portfolio-keyring")}`, files, "no password file is written to either folder");
  eq(await holds(google, b, "F1"), "p1", "the folder it left still opens with the password it had");
  eq(await holds(google, b, "F5", "another password"), "theirs", "…and the other one with its own");
}

section("[google/tabs] …nor is another device's newer password for that folder recorded on the phone once it has left");
{
  // The tablet changes the family folder's password while the phone's own change is on its way,
  // and the tablet's wins. The phone's tab finds that out from the folder and would record the
  // winner as the phone's password file. By then the phone syncs with the other folder, under
  // another key.
  const { google, b, phone, second } = await twoTabsAndAnotherVault();
  const tablet = await connected(google, b, "F1");
  const upload = google.holdNext(/^POST \/upload\/files/);
  const changing = phone.sync.changePassword("the phone's new password");
  await upload.reached; // the phone's new password file is on its way to the family folder
  await tablet.sync.changePassword("the tablet's new password");
  await tablet.sync.changePassword("the tablet's newer password"); // two changes: ahead of the phone's one, whichever file is listed first
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  const f5 = fileIds(google, "F5", "portfolio-keyring");
  upload.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => changing))), "the phone's change ends by saying the phone was changed in another tab");
  await settle();
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  eq(fileIds(google, "F5", "portfolio-keyring"), f5, "…and that folder's password files are as they were");
  eq(await holds(google, b, "F5", "another password"), "theirs", "it still opens with its own password");
  eq(await holds(google, b, "F1", "the tablet's newer password"), "p1", "and the family folder opens with the password that won there");
}

section("[google/tabs] an unlock that was waiting on Google when another tab moved the phone doesn't take the old folder's key");
{
  const { google, phone, second } = await twoTabsAndAnotherVault();
  await phone.sync.lock(); // this tab has to ask for the password again
  const asked = google.holdNext(PASSWORD_FILES);
  const unlocking = phone.sync.unlock(PASSWORD);
  await asked.reached; // the family folder's password file is on its way
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => unlocking))), "the unlock ends by saying the phone was changed in another tab");
  eq(phone.sync.hasVault(), false, "the tab that asked stays locked");
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  // The key the browser keeps is the other folder's too: a reload opens that folder's data.
  const reloaded = await openAgain(google, second);
  await reviewAndReplace(reloaded);
  eq(rows(reloaded), "theirs", "…and its key: after a reload the phone reads the folder it syncs with");
}

section("[google/tabs] …nor when the tab that asked has itself caught up with the move by then");
{
  // Any look a tab takes at the folder (the one it takes when it opens is still running here)
  // first brings it up to date with what the phone syncs with, and from then on the tab talks to
  // the new folder. The password file its unlock is waiting for is still the old folder's: taken
  // then, it would be recorded as the password file of the folder the phone is on now.
  const { google, phone, second } = await twoTabsAndAnotherVault();
  await phone.sync.lock();
  const asked = google.holdNext(PASSWORD_FILES);
  const unlocking = phone.sync.unlock(PASSWORD);
  await asked.reached;
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  await phone.sync.startupCheck();
  eq(drive(phone)?.folderId, "F5", "(the waiting tab now knows the phone syncs with the other folder)");
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => unlocking))), "the unlock ends by saying the phone was changed in another tab");
  eq(phone.sync.hasVault(), false, "the tab that asked stays locked");
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  const reloaded = await openAgain(google, second);
  await reviewAndReplace(reloaded);
  eq(rows(reloaded), "theirs", "…and its key: after a reload the phone reads the folder it syncs with");
}

section("[google/tabs] a forgotten-password reset that was waiting on Google when another tab moved the phone leaves the folder it moved to alone");
{
  // The tab is locked and the browser kept no key, so the reset starts the family folder afresh
  // under a new key. It is asking that folder for its password file when the phone is moved to
  // the folder under the other password, and the tab catches up with that. Finished from there,
  // the reset would put its new password file into the folder the phone moved to, above the one
  // every device there unlocks with, for a key that opens none of that folder's data.
  const { google, b, phone, second } = await twoTabsAndAnotherVault();
  await phone.sync.lock(); // the password is forgotten: neither this tab nor the browser holds the key
  const asked = google.holdNext(PASSWORD_FILES);
  const reset = phone.sync.resetPassword("a new password");
  await asked.reached;
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  const files = `${fileIds(google, "F1")} | ${fileIds(google, "F5")}`;
  await phone.sync.startupCheck();
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => reset))), "the reset ends by saying the phone was changed in another tab");
  await settle();
  eq(`${fileIds(google, "F1")} | ${fileIds(google, "F5")}`, files, "nothing is written to either folder");
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  eq(await holds(google, b, "F5", "another password"), "theirs", "the folder it moved to still opens with its own password");
  eq(await holds(google, b, "F1"), "p1", "…and the one it left with the password it had");
}

section("[google/tabs] finding the old folder under a new key doesn't lock the phone out of the folder it has moved to");
{
  // A tab that starts compares the phone's password file with the folder's. The family folder
  // was started afresh under a new key on the tablet, so the tab is about to drop the phone's
  // password file and ask for the new password. While the folder's answer is on its way, the
  // phone is moved to the folder under the other password and unlocked for it: the password file
  // on record is that folder's now, and nothing is wrong with it.
  const { google, b, phone, second } = await twoTabsAndAnotherVault();
  const tablet = await connected(google, b, "F1");
  await tablet.sync.lock();
  await tablet.sync.resetPassword("the tablet's new password");
  const asked = google.holdNext(PASSWORD_FILES);
  const comparing = phone.sync.reconcileVaultWithFolder();
  await asked.reached;
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => comparing))), "the comparison ends by saying the phone was changed in another tab");
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  eq((await openAgain(google, second)).sync.hasVault(), true, "…and its key: a reload isn't asked for a password");
}

section("[google/tabs] …nor does a password change that finds it out while its own file is on its way");
{
  // The phone's new password file for the family folder is being uploaded when the tablet starts
  // that folder afresh under a new key, and the phone is moved to the other folder. Back from the
  // upload, the change finds the tablet's file and would drop the phone's password file.
  const { google, b, phone, second } = await twoTabsAndAnotherVault();
  const tablet = await connected(google, b, "F1");
  await tablet.sync.lock();
  const upload = google.holdNext(/^POST \/upload\/files/);
  const changing = phone.sync.changePassword("the phone's new password");
  await upload.reached;
  await tablet.sync.resetPassword("the tablet's new password");
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  upload.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => changing))), "the change ends by saying the phone was changed in another tab");
  await settle();
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  eq((await openAgain(google, second)).sync.hasVault(), true, "…and its key: a reload isn't asked for a password");

  // With no move, dropping it is right: the folder no longer uses the key the phone holds.
  {
    const { google, b, phone } = await twoTabsAndAnotherVault();
    const tablet = await connected(google, b, "F1");
    await tablet.sync.lock();
    const upload = google.holdNext(/^POST \/upload\/files/);
    const changing = phone.sync.changePassword("the phone's new password");
    await upload.reached;
    await tablet.sync.resetPassword("the tablet's new password");
    upload.release();
    ok(/reset on another device/.test(text(await failure(() => changing))), "while the phone stays in the folder, the change ends by saying the folder was reset elsewhere");
    await settle();
    eq(await passwordOnRecord(phone), "none", "…and the phone lets go of the password file the folder no longer uses");
    eq(phone.sync.hasVault(), false, "…and of its key");
  }
}

type Doc = Awaited<ReturnType<Device["store"]["exportDocument"]>>;

/** A folder as the app left it before folders had a password file: one snapshot holding `ids`,
 *  sealed with a key made straight from the password, at version `version` (as a device that had
 *  made more changes would have left it) or else at the version the writing device is at. Written
 *  by the app's own engine and Drive provider, with the codec those versions of the app used.
 *  Returns the device that wrote it, which has not upgraded yet either. */
async function legacyFolder(google: FakeGoogle, account: GoogleAccount, folder: string, ids: string[], version?: number): Promise<Device> {
  const old = await device(google);
  old.window.signsIn(account);
  old.picker.picks(folder);
  await old.sync.connectFolder(API_KEY);
  await add(old, ...ids);
  const kdf = newSalt();
  const { author, deviceId } = old.store.getState().settings;
  const engine = new SyncEngine<Doc>({
    provider: (old.sync as unknown as { provider: SyncEngineOptions<Doc>["provider"] }).provider,
    codec: createEncryptedCodec<Doc>(await deriveKey(PASSWORD, kdf), kdf),
    versionOf: (doc) => doc.version,
    author,
    deviceId,
    schemaVersion: SCHEMA.version,
  });
  const now = new Date().toISOString();
  const doc = await old.store.exportDocument();
  await engine.push({ ...doc, version: version ?? doc.version }, now, now);
  return old;
}

section("[google/tabs] an encryption upgrade begun for one folder doesn't record its fresh start against another");
{
  // The family folder (F1) is as an older version of the app left it. The first device to unlock
  // there upgrades it: it takes the folder's data, gives the folder a password file, and
  // publishes a fresh start that declares everything in the folder, up to the version it read,
  // superseded. While that password file is on its way, the phone is moved in another tab to a
  // folder it has never read (F3), and the upgrading tab hears of it. The fresh start is a
  // statement about F1; every version number in F3 is below the one it would record.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F3", "Family 2025", b);
  await legacyFolder(google, b, "F1", ["old1"], 9);
  await connected(google, b, "F3", ["t1"]);
  const f3 = fileIds(google, "F3");
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  const second = await openAgain(google, phone);
  const upload = google.holdNext(/^POST \/upload\/files/);
  const upgrading = phone.sync.setupVault(PASSWORD);
  await upload.reached; // the folder's new password file is on its way
  eq(rows(phone), "old1", "(the phone has taken the old folder's data by then)");
  await pointAt(second, "F3");
  await hearsOfTheMove(phone);
  upload.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => upgrading))), "the upgrade stops when it finds the phone syncs with another folder");
  await settle();
  eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "the phone's record still says the new folder is unread");
  eq(fileIds(google, "F3"), f3, "…and nothing was written there");

  // The device that wrote the old folder's snapshot upgrades it, and is moved while the upgrade
  // is still asking that folder its first question. The upgrade ends there, and says why: not
  // that a snapshot couldn't be read, which would send the user to check a connection that is
  // fine. No key is made, for either folder.
  {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F3", "Family 2025", b);
    const phone = await legacyFolder(google, b, "F1", ["old1"]);
    await connected(google, b, "F3", ["t1"]);
    const second = await openAgain(google, phone);
    const files = `${fileIds(google, "F1")} | ${fileIds(google, "F3")}`;
    const asked = google.holdNext(PASSWORD_FILES);
    const upgrading = phone.sync.setupVault(PASSWORD);
    await asked.reached;
    await pointAt(second, "F3");
    await hearsOfTheMove(phone);
    asked.release();
    ok(SAYS_REPOINTED.test(text(await failure(() => upgrading))), `moved while it was still reading, the upgrade stops as well ("${text(await failure(() => upgrading))}")`);
    await settle();
    eq(await passwordOnRecord(second), "none", "the phone has no password file on record: it asks for the new folder's");
    eq(`${fileIds(google, "F1")} | ${fileIds(google, "F3")}`, files, "…and nothing is written to either folder");
  }
}

section("[google/tabs] a first password that was waiting on Google when another tab moved the phone is not set for the folder it moved to");
{
  // The phone syncs with an empty folder and is being given its first password, which makes that
  // folder a key and a password file. The phone is moved to a folder that has both already.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F4", "Empty", b);
  google.folder("F5", "Under another password", b);
  await connected(google, b, "F5", ["theirs"], "another password");
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.picks("F4");
  await phone.sync.connectFolder(API_KEY);
  const second = await openAgain(google, phone);
  const files = `${fileIds(google, "F4")} | ${fileIds(google, "F5")}`;
  const asked = google.holdNext(PASSWORD_FILES);
  const setting = phone.sync.setupVault(PASSWORD);
  await asked.reached;
  await pointAt(second, "F5");
  await hearsOfTheMove(phone);
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => setting))), "setting the password ends by saying the phone was changed in another tab");
  await settle();
  eq(await passwordOnRecord(second), "none", "the phone has no password file on record: it asks for the new folder's");
  eq(`${fileIds(google, "F4")} | ${fileIds(google, "F5")}`, files, "…and nothing is written to either folder");
  eq(await holds(google, b, "F5", "another password"), "theirs", "the folder it moved to still opens with its own password");
}

section("[google/tabs] restoring a backup doesn't take the old folder's key for the folder the phone has moved to");
{
  // A confirmed restore takes up the password file of the folder the phone syncs with, when the
  // backup's password opens it. It is asking the family folder for that file when the phone is
  // moved to the folder under the other password.
  const { google, phone, second } = await twoTabsAndAnotherVault();
  const backup = await phone.sync.exportBackup();
  await phone.sync.lock();
  const restored = await phone.sync.previewBackup(backup, PASSWORD);
  const asked = google.holdNext(PASSWORD_FILES);
  const adopting = restored.adopt!();
  await asked.reached;
  await moveToTheOtherVault(second);
  const onRecord = await passwordOnRecord(second);
  await hearsOfTheMove(phone);
  asked.release();
  ok(SAYS_REPOINTED.test(text(await failure(() => adopting))), "the restore's unlock ends by saying the phone was changed in another tab");
  eq(await passwordOnRecord(second), onRecord, "the phone keeps the password file of the folder it syncs with now");
  eq((await openAgain(google, second)).sync.hasVault(), true, "…and its key: a reload isn't asked for a password");

  // A tab that has not heard of the move at all, and confirms a restore after it: the password
  // file it looks for is that of the folder the phone syncs with now, not the one it remembers.
  {
    const { google, phone, second } = await twoTabsAndAnotherVault();
    const backup = await phone.sync.exportBackup();
    await phone.sync.lock();
    const restored = await phone.sync.previewBackup(backup, PASSWORD);
    await moveToTheOtherVault(second);
    const mark = google.requests.length;
    await failure(() => restored.adopt!());
    const listed = google.requests.slice(mark).filter((r) => r.includes("GET /files in "));
    ok(listed.length > 0 && listed.every((r) => r.endsWith("in F5")), `a restore confirmed after the move asks the folder the phone syncs with now (${listed.join("; ")})`);
  }
}

section("[google/tabs] …also when the phone is moved in the very moment the key is being put away");
{
  // The look at what the phone syncs with comes first; the write that records the password file
  // looks again, in its own lock. Here the move lands between the two: the key has just been
  // handed to the browser, and is taken back out, so nothing of the old folder's stays behind.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F4", "Empty", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const second = await openAgain(google, phone);
  await phone.sync.lock();
  const save = phone.store.saveSettings.bind(phone.store);
  let moved = false;
  phone.store.saveSettings = async (change) => {
    if (!moved) {
      moved = true;
      await pointAt(second, "F4");
    }
    return save(change);
  };
  ok(SAYS_REPOINTED.test(text(await failure(() => phone.sync.unlock(PASSWORD)))), "the unlock ends by saying the phone was changed in another tab");
  phone.store.saveSettings = save;
  eq(phone.sync.hasVault(), false, "the tab that asked is locked");
  const reloaded = await openAgain(google, second);
  eq(reloaded.sync.getStatus().phase, "locked", "the browser was left no key: after a reload the phone asks for the password");
  await reloaded.sync.unlock(PASSWORD);
  await reloaded.sync.syncNow();
  eq(await holds(google, b, "F4"), "p1", "…and with it the phone goes on syncing with the folder it was moved to");
}

/** Google fails to answer the very next question about a folder's files, once: the one the app
 *  asks right after `d` is pointed at a folder (is this phone's key that folder's key?). */
function failsTheComparison(google: FakeGoogle, d: Device): void {
  const point = d.store.pointSyncAt.bind(d.store);
  d.store.pointSyncAt = async (...named) => {
    d.store.pointSyncAt = point;
    await point(...named);
    google.trouble = { kind: "server-error", only: /^\/files$/, times: 1 };
  };
}

section("[google/switch] one answer Google fails to give during a move doesn't put this phone's password file into a folder under another password");
{
  // When a phone is pointed at a folder, the app compares the phone's key with the folder's
  // password file, and asks for the folder's password when they differ. Here Google fails to
  // answer that one question, so the phone goes on holding the key of the folder it left. The
  // phone has changed its password once: its password file is at a higher version than one that
  // was never changed, and version numbers alone would say "the phone's is the newer one".
  type Route = "the change-account steps" | "Re-pick folder";
  type There = "a password file and no data yet" | "data" | "data from before password files";
  /** `proven`: the phone's tab has opened another device's snapshot in the family folder, so its
   *  key is known to be THAT folder's. `synced: false` stops before the phone's first sync in the
   *  folder it was moved to. */
  const moved = async (route: Route, there: There, { proven = false, synced = true } = {}) => {
    const google = pretendGoogle();
    const a = google.account("a@example.com");
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("FA", "New home", a, b);
    if (there === "data from before password files") await legacyFolder(google, a, "FA", ["theirs"]);
    else await connected(google, a, "FA", there === "data" ? ["theirs"] : [], "another password");
    let phone = await connected(google, b, "F1", ["p1"]);
    await phone.sync.changePassword("the family's second password");
    if (proven) {
      const tablet = await connected(google, b, "F1", [], "the family's second password");
      await add(tablet, "t1");
      await tablet.sync.syncNow();
      phone = await openAgain(google, phone); // a reload: its first sync tries its key on the tablet's snapshot
      await phone.sync.startupCheck();
      await phone.sync.syncNow();
    }
    const all = (): string => snapshots(google, "FA") + " | " + fileIds(google, "FA");
    const before = all();
    failsTheComparison(google, phone);
    if (route === "Re-pick folder") await pointAt(phone, "FA");
    else await failure(() => switchTo(phone, a, "FA"));
    if (synced) await failure(() => phone.sync.syncNow());
    await settle();
    return { google, a, b, phone, before, all, untouched: all() === before };
  };
  for (const route of ["the change-account steps", "Re-pick folder"] as const) {
    // With data in the folder there is something to try the phone's key on, and it is tried
    // before anything is written. Either way the outcome is the same: the phone is asked for the
    // folder's password, in a state where there is a field to type it into.
    for (const there of ["a password file and no data yet", "data"] as const) {
      const s = await moved(route, there);
      const says = `${route}, ${there}`;
      const status = s.phone.sync.getStatus();
      eq(drive(s.phone)?.folderId, "FA", `${says}: (the phone syncs with the other folder now)`);
      ok(s.untouched, `${says}: the folder has exactly what it had: no password file and no snapshot of the phone's`);
      eq(status.phase, "no-vault", `${says}: the phone asks for a password instead`);
      ok(/different password/.test(status.problem?.text ?? ""), `${says}: …and says why ("${status.problem?.text}")`);
      const offered = syncSituation(status).notices.map((n) => `${n.action.label} (${n.action.kind})`).join(", ");
      ok(offered !== "" && !/review/.test(offered), `${says}: every button on the banner leads to the password form, none to a review it can't open (${offered})`);
      eq(rows(s.phone), "p1", `${says}: the phone's own rows are where they were`);
      eq(await settled(s.phone), "ok", `${says}: leaving this folder again needs no warning: the phone never synced with it`);
      const own = text(await failure(() => s.phone.sync.setupVault("the family's second password")));
      ok(/Incorrect password/.test(own) && /folder already has a password/.test(own), `${says}: the password the phone always had is refused as not this FOLDER's ("${own}")`);
      await s.phone.sync.unlock("another password");
      await settle();
      eq(s.phone.sync.hasVault(), true, `${says}: the folder's own password, typed there, opens it`);
      eq(s.phone.sync.getStatus().problem, undefined, `${says}: …and the request for it comes off the screen`);
      ok(s.all() === s.before, `${says}: …and unlocking publishes nothing by itself`);
      eq(await holds(s.google, s.a, "FA", "another password").catch((e) => String(e)), there === "data" ? "theirs" : "", `${says}: a device that joins the folder with the folder's own password still gets in`);
    }
  }
  for (const route of ["the change-account steps", "Re-pick folder"] as const) {
    // The same for a phone whose key is PROVEN, on the family folder: its tab opened the tablet's
    // snapshot there. What was shown of one folder says nothing of the next.
    const s = await moved(route, "a password file and no data yet", { proven: true });
    ok(s.untouched, `${route}, a phone whose key was proven on the family folder: the other folder has exactly what it had`);
    eq(s.phone.sync.getStatus().phase, "no-vault", `${route}, a phone whose key was proven on the family folder: it asks for the other folder's password`);
    eq(await holds(s.google, s.a, "FA", "another password").catch((e) => String(e)), "", `${route}, a phone whose key was proven on the family folder: the other folder still opens with its own password`);
  }
  {
    // Google also fails to answer when the sync asks for the folder's password file: nothing is
    // decided on no answer. The sync fails like any other request that didn't get through (the
    // phone keeps its key, and is not told its password is wrong), and the next one decides.
    const s = await moved("Re-pick folder", "data", { synced: false });
    const asked = s.google.holdNext(PASSWORD_FILES);
    const syncing = failure(() => s.phone.sync.syncNow());
    await asked.reached;
    s.google.trouble = { kind: "server-error", only: /^\/files$/, times: 1 };
    asked.release();
    const failed = await syncing;
    await settle();
    ok(failed !== null && !/doesn't match|different password/.test(s.phone.sync.getStatus().message ?? ""), `an unanswered password-file read fails the sync as unreachable, not as a wrong password ("${s.phone.sync.getStatus().message}")`);
    eq(s.phone.sync.hasVault(), true, "…the phone keeps its key meanwhile");
    await failure(() => s.phone.sync.syncNow());
    await settle();
    eq(s.phone.sync.getStatus().phase, "no-vault", "…and the next sync, answered, asks for the folder's password");
    ok(s.all() === s.before, "…with the folder exactly as it was throughout");
  }
  {
    // While the sync is asking for the folder's password file, the folder's own password is typed
    // in a second tab: the phone's record now names the folder's key. The first tab's answer is
    // about a key the phone no longer has on record, and it must not take the new one away.
    const s = await moved("Re-pick folder", "data", { synced: false });
    const second = await openAgain(s.google, s.phone);
    const asked = s.google.holdNext(PASSWORD_FILES);
    const syncing = failure(() => s.phone.sync.syncNow());
    await asked.reached;
    await second.sync.lock();
    await second.sync.unlock("another password");
    const onRecord = await passwordOnRecord(second);
    asked.release();
    ok(SAYS_REPOINTED.test(text(await syncing)), "the folder's password typed in another tab meanwhile: the first tab's sync ends by saying the phone was changed in another tab");
    await settle();
    eq(await passwordOnRecord(second), onRecord, "…and the phone keeps the password file it was just given");
  }
  {
    // Before any sync in the new folder the phone still holds its own password file. Locked and
    // unlocked there with the password it has always had, it is told whose password is asked for.
    const s = await moved("Re-pick folder", "data", { synced: false });
    await s.phone.sync.lock();
    const own = text(await failure(() => s.phone.sync.unlock("the family's second password")));
    ok(/Incorrect password/.test(own) && /folder already has a password/.test(own), `a phone that still has its own password file is told the same: not this FOLDER's password ("${own}")`);
  }
  {
    // The change-account steps start with a sync. When that sync is the one that lets go of the
    // key, the steps answer as for any device with no key for the folder: it was reached, and it
    // is the password that is missing (here, from a folder the phone never synced with).
    const s = await moved("Re-pick folder", "a password file and no data yet", { synced: false });
    const said = await settled(s.phone);
    eq(s.phone.sync.getStatus().phase, "no-vault", "(the steps' own sync let go of the key)");
    ok(!/Couldn't reach/.test(said), `the change-account steps don't call that an unreachable folder ("${said.slice(0, 40)}")`);
    eq(said, await settled(s.phone), "…and asked again they give the same answer");
  }
  {
    // A folder as older versions of the app left it has data and no password file at all. A
    // password file put there by the phone would be the only one, and the folder's own devices
    // would be asked for a password that isn't theirs.
    const s = await moved("Re-pick folder", "data from before password files");
    ok(s.untouched, "with data from before password files there: the folder has exactly what it had, and no password file");
    eq(s.phone.sync.getStatus().phase, "no-vault", "…and the phone asks for that folder's password");
  }
}

section("[google/tabs] a tab opened before any folder was connected doesn't give the phone a password of its own afterwards");
{
  // In the first tab the person signs in and closes the folder picker without picking: the phone
  // knows the account and has no folder. In a second tab the phone is then connected to the
  // family folder and unlocked for it. Nothing the first tab remembers differs from the phone's
  // record except the folder itself. A password set in the first tab is then a question for that
  // folder, which has one: not a new password for a phone with no folder.
  const begun = async () => {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    await connected(google, b, "F1", ["p1"]);
    const phone = await device(google);
    phone.window.signsIn(b);
    phone.picker.cancels();
    await phone.sync.connectFolder(API_KEY);
    const second = await openAgain(google, phone);
    const joins = async (): Promise<string> => {
      second.picker.picks("F1");
      await second.sync.connectFolder(API_KEY);
      await second.sync.unlock(PASSWORD);
      return passwordOnRecord(second);
    };
    return { google, phone, second, joins };
  };
  {
    const { google, phone, second, joins } = await begun();
    const onRecord = await joins();
    eq(`${drive(phone)?.account?.email} / ${drive(phone)?.folderId ?? "no folder"}`, "b@example.com / no folder", "(the first tab knows the account, and of no folder)");
    const outcome = text(await failure(() => phone.sync.setupVault("a password of its own")));
    ok(/^That password wasn't taken\. This browser already has another one/.test(outcome), `the first tab is told that there is a password already ("${outcome}")`);
    eq(drive(phone)?.folderId, "F1", "(it has caught up with the folder the phone syncs with)");
    eq(await passwordOnRecord(second), onRecord, "the phone keeps the family folder's password file");
    eq((await openAgain(google, second)).sync.hasVault(), true, "…and its key: a reload isn't asked for a password");
  }
  {
    // …and when the folder is connected while the first tab's password is on its way to the
    // phone's record: the record is for a phone with a folder by then, and is left alone.
    const { phone, second, joins } = await begun();
    const save = phone.store.saveSettings.bind(phone.store);
    let onRecord = "";
    phone.store.saveSettings = async (...patch) => {
      phone.store.saveSettings = save;
      onRecord = await joins();
      return save(...patch);
    };
    const outcome = text(await failure(() => phone.sync.setupVault("a password of its own")));
    ok(SAYS_REPOINTED.test(outcome), `connected meanwhile: the first tab's password ends by saying the phone was changed in another tab ("${outcome}")`);
    ok(onRecord !== "" && onRecord !== "none", "(the folder was connected and unlocked while it waited)");
    eq(await passwordOnRecord(second), onRecord, "connected meanwhile: the phone keeps the family folder's password file");
  }
}

section("[google/tabs] a sync that was under way when another tab reset the folder's password publishes nothing under the old one");
{
  // The first tab has asked the folder what it holds. Meanwhile the password is reset in a second
  // tab (forgotten there): the folder is started afresh under a new key, and the phone's record
  // names that key. The first tab still holds the old one. Whatever it published now would be
  // sealed with a key the folder no longer uses, and nobody with the new password could open it.
  for (const tab of ["a tab that has synced before", "a tab just reloaded"] as const) {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    const first = await connected(google, b, "F1", ["p1"]);
    const phone = tab === "a tab just reloaded" ? await openAgain(google, first) : first;
    const second = await openAgain(google, first);
    await add(phone, "p2");
    const listing = google.holdNext(SNAPSHOTS);
    const syncing = failure(() => phone.sync.syncNow());
    await listing.reached;
    await second.sync.lock();
    await second.sync.resetPassword("a new password");
    const after = snapshots(google, "F1");
    const onRecord = await passwordOnRecord(second);
    listing.release();
    ok(SAYS_REPOINTED.test(text(await syncing)), `${tab}: its sync ends by saying the phone was changed in another tab`);
    await settle();
    eq(snapshots(google, "F1"), after, `${tab}: nothing is published under the old password`);
    eq(await passwordOnRecord(second), onRecord, `${tab}: the phone keeps the new password file`);
    eq(await holds(google, b, "F1", "a new password").catch((e) => String(e)), "p1,p2", `${tab}: a new device joins with the new password and gets every row`);
    await add(phone, "p3");
    await phone.sync.syncNow().catch(() => {});
    await settle();
    eq(await holds(google, b, "F1", "a new password").catch((e) => String(e)), "p1,p2,p3", `${tab}: what the first tab saves next is under the new password too`);
  }
}

section("[google/tabs] what a sync found out about one folder isn't taken for true of the folder the tab is on by the time it ends");
{
  // The first tab's sync is checking the phone's key against the family folder's newest snapshot,
  // which it opens. While Google is answering, a second tab moves the phone to a folder under
  // another password (one answer fails there, so the phone still holds the family key), and the
  // first tab hears of the move. "This key opens the folder's data" was learned about the family
  // folder. Taken for true of the new one, it lets the phone's password file be put there.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("FA", "New home", b);
  await connected(google, b, "FA", [], "another password");
  const first = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await first.sync.startupCheck();
  await first.sync.changePassword("the family's second password");
  const phone = await openAgain(google, first); // a reload: nothing about the folder is taken as known yet
  const second = await openAgain(google, first);
  const before = snapshots(google, "FA") + " | " + fileIds(google, "FA");
  const download = google.holdNext(/^GET \/files\/file-\d+ /);
  const syncing = failure(() => phone.sync.syncNow());
  await download.reached;
  failsTheComparison(google, second);
  await pointAt(second, "FA");
  await hearsOfTheMove(phone);
  download.release();
  ok(SAYS_REPOINTED.test(text(await syncing)), "the sync that was under way ends by saying the phone was changed in another tab");
  await settle();
  eq(drive(phone)?.folderId, "FA", "(the first tab is on the new folder)");
  await failure(() => phone.sync.syncNow());
  await settle();
  eq(snapshots(google, "FA") + " | " + fileIds(google, "FA"), before, "its next sync leaves the new folder exactly as it was: no password file of the phone's, no snapshot");
  eq(phone.sync.getStatus().phase, "no-vault", "…and asks for that folder's password");
  eq(await holds(google, b, "FA", "another password").catch((e) => String(e)), "", "a device that joins the new folder with its own password still gets in");
}

section("[google/vault] a password file deleted from the folder is put back by a device whose key opens the folder's data");
{
  // The other side of the rule above. A folder with data and no password file is somebody else's
  // unless this device's key opens that data: then it is this device's folder with its password
  // file missing (deleted by hand in Drive, say), and without the file no new device can join.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const first = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await first.sync.startupCheck();
  google.discard("F1", "portfolio-keyring");
  eq(fileIds(google, "F1", "portfolio-keyring"), "", "(the folder has no password file)");
  const phone = await openAgain(google, first); // a reload: nothing about the folder is taken as known yet
  const outcome = await phone.sync.syncNow().then(() => "", (e: Error) => text(e));
  await settle();
  eq(outcome, "", "the sync goes through");
  eq(google.files("F1", "portfolio-keyring").length, 1, "the phone puts its password file back");
  eq(phone.sync.hasVault(), true, "…and keeps its key");
  eq(await holds(google, b, "F1").catch((e) => String(e)), "p1,t1", "a new device joins with the family password and gets every row");
}

section("[google/vault] …and by the tab that started the folder while it was empty, which has never had cause to try its key");
{
  // The phone's first sync found the folder empty: there was nothing to try its key on, then or
  // since, in this tab. A tablet has joined and saved a row. The phone changes its password (so
  // the password file is looked at again), and the file is gone from the folder. The key is the
  // folder's: the tablet's snapshot opens with it. It has to be tried before it is given up.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await phone.sync.startupCheck();
  await phone.sync.changePassword("the family's second password");
  google.discard("F1", "portfolio-keyring");
  await add(phone, "p2");
  const outcome = await phone.sync.syncNow().then(() => "", (e: Error) => text(e));
  await settle();
  eq(outcome, "", "the sync goes through");
  eq(phone.sync.hasVault(), true, "the phone keeps its key");
  eq(google.files("F1", "portfolio-keyring").length, 1, "…and puts its password file back");
  eq(await holds(google, b, "F1", "the family's second password").catch((e) => String(e)), "p1,p2,t1", "a new device joins with the family's password and gets every row");

  // The same, with the phone moved to another folder by a second tab while the key is being
  // tried: by the time the answer is in, the folder is one the phone has left, and nothing more
  // is written there for it.
  {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F2", "Family 2025", b);
    const phone = await connected(google, b, "F1", ["p1"]);
    const tablet = await connected(google, b, "F1");
    await add(tablet, "t1");
    await tablet.sync.syncNow();
    await phone.sync.startupCheck();
    await phone.sync.changePassword("the family's second password");
    google.discard("F1", "portfolio-keyring");
    await add(phone, "p2");
    const second = await openAgain(google, phone);
    const trying = google.holdNext(/^GET \/files\/file-\d+ /);
    const syncing = failure(() => phone.sync.syncNow());
    await trying.reached;
    await pointAt(second, "F2");
    const f1 = snapshots(google, "F1") + " | " + fileIds(google, "F1");
    trying.release();
    ok(SAYS_REPOINTED.test(text(await syncing)), "moved meanwhile: the sync ends by saying the phone was changed in another tab");
    await settle();
    eq(snapshots(google, "F1") + " | " + fileIds(google, "F1"), f1, "moved meanwhile: nothing more is written to the folder the phone has left");
  }
}

section("[google/vault] …and by the device that started the folder afresh, whose key none of the older data can vouch for");
{
  // A forgotten-password reset uploads a new password file and then a fresh start under the new
  // key. Here the upload of the password file fails. What the folder held before is under the
  // old key, and so is the password file still there: nothing vouches for the new key except
  // that this device is starting the folder afresh under it. That has to be enough for the new
  // password file to be put up with the fresh start. Letting go of the key instead would leave
  // the phone locked out and the folder with a password file for a password nobody remembers.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await phone.sync.startupCheck();
  await phone.sync.lock(); // the password is forgotten
  const uploads = (): number => google.requests.filter((r) => r.includes("POST /upload/files into F1")).length;
  const before = uploads();
  google.trouble = { kind: "server-error", only: /^\/upload\/files$/, times: 1 };
  const reset = await phone.sync.resetPassword("a new password").then(() => "", (e: Error) => text(e));
  await settle();
  ok(google.trouble === null && uploads() > before, "(the reset's first upload, of its password file, failed)");
  eq(reset, "", "the reset goes through all the same");
  eq(phone.sync.hasVault(), true, "the phone keeps its key");
  eq(await holds(google, b, "F1", "a new password").catch((e) => String(e)), "p1,t1", "…and a new device joins with the new password and gets every row");
}

section("[google/switch] a device that no longer has its folder's password is not told it is settled there");
{
  // The phone has synced with the family folder. The password is then reset from a tablet, and
  // the next time the app starts on the phone it finds its key is no longer the folder's and
  // lets go of it. It has a row that never reached the folder, and it can neither save it there
  // nor load what the others saved: leaving now is not leaving a settled device.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const first = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await tablet.sync.lock();
  await tablet.sync.resetPassword("a new password");
  await add(first, "p2");
  const phone = await openAgain(google, first);
  await phone.sync.reconcileVaultWithFolder(); // the comparison the app makes when it starts
  eq(phone.sync.getStatus().phase, "no-vault", "(the phone has let go of its key)");
  const said = await settled(phone);
  ok(said !== "ok" && /password/.test(said), `the change-account steps say it is not settled, and what to do first ("${said}")`);
}

section("[google/switch] 'Got it' on a note in one folder doesn't hide a note in another");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "Family 2025", b);
  const note = (folder: string, deviceId: string, at: string, to: string): void =>
    void google.drop(folder, { name: deviceId, appProperties: { pfApp: "portfolio-moved", at }, body: new TextEncoder().encode(JSON.stringify({ at, deviceId, to })) });
  const tablet = await connected(google, b, "F1", ["one"]);
  note("F1", "laptop", fromNow(-60), "c@example.com");
  note("F2", "desktop", "2001-01-01T00:00:00.000Z", "d@example.com"); // older than the one about to be dismissed
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, "c@example.com", "(the note in the first folder is shown)");
  await tablet.sync.dismissMoveNotice();
  await pointAt(tablet, "F2");
  await tablet.sync.startupCheck();
  await settle();
  eq(tablet.sync.getStatus().moved?.to, "d@example.com", "in the folder it moves to, a note it has never been shown comes up, older or not");

  // …nor when "Got it" is tapped in a tab that another tab has moved the device under, whether
  // or not that tab has heard of the move by then: the note on its screen is the old folder's.
  for (const tabHas of ["not heard of the move", "heard of the move"] as const) {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F2", "Family 2025", b);
    const note = (folder: string, deviceId: string, at: string, to: string): void =>
      void google.drop(folder, { name: deviceId, appProperties: { pfApp: "portfolio-moved", at }, body: new TextEncoder().encode(JSON.stringify({ at, deviceId, to })) });
    const first = await connected(google, b, "F1", ["one"]);
    note("F1", "laptop", fromNow(-60), "c@example.com");
    note("F2", "desktop", "2001-01-01T00:00:00.000Z", "d@example.com");
    const tab = await openAgain(google, first);
    const second = await openAgain(google, first);
    await tab.sync.startupCheck();
    await settle();
    eq(tab.sync.getStatus().moved?.to, "c@example.com", "(a tab shows the note in the first folder)");
    await pointAt(second, "F2");
    // Heard, but not rebuilt for the new folder yet (saving any setting brings the stored folder
    // into the tab's memory): the note on its screen is still the old folder's.
    if (tabHas === "heard of the move") await tab.store.saveSettings({ drive: { clientId: CLIENT_ID } });
    await tab.sync.dismissMoveNotice();
    eq(tab.sync.getStatus().moved, undefined, `a tab that has ${tabHas}: 'Got it' still takes the note off the screen`);
    const again = await openAgain(google, second);
    await again.sync.startupCheck();
    await settle();
    eq(again.sync.getStatus().moved?.to, "d@example.com", `a tab that has ${tabHas}: the folder the device is on now still shows its own, older note`);
  }
}

section("[google/readings] a device with no password is sent to the password form, never to a review it can't open");
{
  const waiting = syncSituation({ phase: "no-vault", lastCheck: { at: "T", behind: 1 } }).notices.find((n) => n.key === "next");
  eq(waiting?.action.kind, "settings", "with files waiting in the folder, the button goes to where the password is typed");
  ok(/password/.test(waiting?.text ?? "") && !/Review/.test(waiting?.action.label ?? ""), `…and the sentence says so ("${waiting?.text}")`);
  const stopped = syncSituation({ phase: "no-vault", problem: { text: "This folder is protected with a different password." } }).notices.find((n) => n.key === "problem");
  eq(stopped?.action.kind, "settings", "the notice that a folder has a different password goes there too");

  // "No backup password set: set a password" is the wrong advice beside either of those.
  eq(asksForFoldersPassword({ phase: "no-vault", lastCheck: { at: "T", behind: 1 } }), true, "files waiting and no password: the password asked for is the folder's");
  eq(asksForFoldersPassword({ phase: "no-vault", problem: { text: "This folder is protected with a different password." } }), true, "…and so it is after a sync stopped on the folder's password");
  eq(asksForFoldersPassword({ phase: "no-vault" }), false, "a device with no password and nothing waiting is told to set one");
  eq(asksForFoldersPassword({ phase: "no-vault", lastCheck: { at: "T", behind: 0 } }), false, "…also when the folder was looked at and holds nothing new");
  eq(asksForFoldersPassword({ phase: "locked", lastCheck: { at: "T", behind: 1 } }), false, "a locked device has a password: it is asked to unlock, by its own notice");

  // A file the device's key can't open: browsers say nothing at all, or something for developers.
  for (const message of ["", "The operation failed for an operation-specific reason"]) {
    const said = humanError(new DOMException(message, "OperationError"));
    ok(/password/.test(said) && !/operation/.test(said), `a failed decryption is put in words a person can act on ("${message}" becomes "${said.slice(0, 48)}…")`);
    // The Backup password card shows a field only on a device that holds no password. One that
    // still holds the old one sees two buttons, and "Require password again" brings the field up.
    ok(/under Backup password/.test(said), "…it says where the folder's current password is typed");
    ok(/no box to type it in[^.]*“Require password again” first/.test(said), "…and which button brings the field up on a device that still holds the old one");
  }
}

section("[google/reset] a forgotten password can't be reset from a phone that is behind the folder");
{
  // A reset with no key left starts the folder afresh from this phone's data, and everything in
  // the folder under the old key becomes unreadable. From a phone that hasn't loaded the folder's
  // newest data, that would be the end of it.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await phone.sync.lock(); // the password is forgotten: neither this tab nor the browser holds the key
  const f1 = fileIds(google, "F1");
  const outcome = text(await failure(() => phone.sync.resetPassword("a new password")));
  ok(/behind the shared folder/.test(outcome), `the reset is refused, and says why ("${outcome.slice(0, 60)}…")`);
  await settle();
  eq(fileIds(google, "F1"), f1, "nothing is written: no new password file, no fresh start over the tablet's row");
  eq(await holds(google, b, "F1"), "p1,t1", "the folder opens with the password it had, with every row");
}

section("[google/requests] nothing asked of Google can keep the app waiting for good");
{
  // A request Google never answers. It is cut off, and what comes back is told as what it was: a
  // connection that didn't hold, not a bad answer from the folder.
  const tokens = { getToken: async () => "t", invalidate: () => {} };
  let cutOff: AbortSignal | undefined;
  globalThis.fetch = ((_input, init) => {
    cutOff = init?.signal ?? undefined;
    return new Promise<Response>((_, fail) => cutOff?.addEventListener("abort", () => fail(cutOff?.reason)));
  }) as typeof fetch;
  const stalled = await failure(() => soon(googleFetch(tokens, "https://www.googleapis.com/drive/v3/files", {}, 20)));
  ok(cutOff instanceof AbortSignal, "a request to Google is sent with a signal that cuts it off");
  ok(stalled !== null && text(stalled) !== "(it never ended)", `one that never answers ends when its time is up: "${text(stalled)}"`);
  ok(isNetworkFailure(stalled), "…as a failure of the network, the same as a request that never left");
  ok(/Couldn't reach the network/.test(humanError(stalled)), `…and is put to the person that way: "${humanError(stalled)}"`);
  ok(!isNetworkFailure(new Error("Drive list failed: 500")) && !isNetworkFailure(new SignInRequiredError("x")), "an answer, however bad, is not a network failure");

  // Every request the app makes while a person sets up sync, uses it on two devices, changes the
  // password, changes the account and comes back: each one must carry such a signal.
  const google = pretendGoogle();
  const a = google.account("a@example.com");
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New home", a);
  const phone = await connected(google, b, "F1", ["one"]);
  const tablet = await connected(google, b, "F1", ["two"]);
  await phone.sync.startupCheck();
  await phone.sync.changePassword("a new password");
  await add(phone, "three");
  await phone.sync.syncNow();
  await switchTo(phone, a, "F2");
  await tablet.sync.startupCheck();
  await settle();
  await tablet.sync.dismissMoveNotice();
  await switchTo(phone, b, "F1");
  anHourPasses(google);
  phone.window.signsIn(b);
  await phone.sync.reconnect();
  await settle();
  const kinds = new Set(google.requests.map((r) => r.replace(/^\S+ /, "").replace(/file-\d+/, "<file>")));
  ok(kinds.size >= 8, `(the app made ${google.requests.length} requests of ${kinds.size} kinds: ${[...kinds].join(" | ")})`);
  eq(google.unbounded.join(", "), "", "every one of them was sent with a signal that cuts it off");
}

section("[google/tabs] a tab that fell behind stops using the key of the folder the phone has left");
{
  // A tab holds the key it was unlocked with. Another tab moves the phone to a folder under
  // ANOTHER password. Sealed with the key the first tab still holds, a snapshot put into that
  // folder could be opened by nobody: not by the devices there, and not by this phone once the
  // tab is closed.
  {
    // The new folder has a password set and nothing synced yet, so no file there shows the first
    // tab that its key is the wrong one.
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    google.folder("F5", "Under another password", b);
    await connected(google, b, "F5", [], "another password");
    const phone = await connected(google, b, "F1", ["p1"]);
    const second = await openAgain(google, phone);
    await pointAt(second, "F5");
    const f5 = fileIds(google, "F5");
    await add(phone, "p2");
    const mark = google.requests.length;
    await phone.sync.syncNow().catch(() => {});
    await settle();
    eq(google.requests.slice(mark).filter((r) => /: (POST|PATCH|PUT|DELETE) /.test(r)).join("; "), "", "the first tab's sync writes nothing to Google");
    eq(fileIds(google, "F5"), f5, "…and the folder holds exactly the files it held");
    eq(phone.sync.hasVault(), false, "the tab has let go of the old folder's key");
    eq(phone.sync.getStatus().phase, second.sync.getStatus().phase, `…and asks for a password, as the tab that made the move does (${phone.sync.getStatus().phase})`);
    eq(rows(phone), "p1,p2", "the phone's rows are all still on it");
    await phone.sync.unlock("another password");
    await phone.sync.syncNow();
    eq(await holds(google, b, "F5", "another password"), "p1,p2", "with that folder's password typed in, the rows go there, and a device with that password reads them");
  }
  {
    // The other tab has typed the new folder's password: the phone's record names that key and
    // the browser keeps it. The first tab takes it up without asking again.
    const { google, b, phone, second } = await twoTabsAndAnotherVault();
    await moveToTheOtherVault(second);
    await reviewAndMerge(second);
    await add(phone, "p2");
    await phone.sync.syncNow();
    eq(phone.sync.getStatus().phase, "ready", "the first tab's next sync goes through");
    eq(await holds(google, b, "F5", "another password"), "p1,p2,theirs", "…under the new folder's key: a device with that folder's password reads every row");
    eq(await holds(google, b, "F1"), "p1", "and the folder the phone left is as it was");
  }
  {
    // A backup file carries the password file on record beside the sealed data. Made in the tab
    // that fell behind, it must be sealed with that password file's key, not the one the tab held.
    const { google, phone, second } = await twoTabsAndAnotherVault();
    await moveToTheOtherVault(second);
    await reviewAndReplace(second);
    await phone.store.saveSettings({ drive: { clientId: CLIENT_ID } }); // any saved setting brings the stored password file into this tab
    const backup = await phone.sync.exportBackup();
    const elsewhere = await device(google);
    const opened = await elsewhere.sync.previewBackup(backup, "another password").then((r) => r.doc, () => null);
    ok(opened !== null, "a backup made in the first tab opens with the password of the folder the phone syncs with");
    eq((opened?.data.transactions ?? []).map((t) => t.id).sort().join(","), "theirs", "…and holds the phone's data");
  }
}

section("[google/auth] a sign-in window that never reports back is given up on");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const { auth, window } = tab(google);
  await auth.warmUp();
  // The app allows minutes for this (the person paces Google's window): caught here, not waited for.
  const real = globalThis.setTimeout;
  const backstop: { giveUp?: () => void; ms: number } = { ms: 0 };
  globalThis.setTimeout = ((fn: () => void, ms = 0, ...rest: unknown[]) => {
    if (ms < 30_000) return real(fn, ms, ...rest);
    backstop.giveUp = fn;
    backstop.ms = ms;
    return real(() => {}, 0);
  }) as typeof setTimeout;
  let asking: Promise<unknown>;
  try {
    window.staysOpen();
    asking = auth.request({ hint: b.email });
  } finally {
    globalThis.setTimeout = real;
  }
  ok(backstop.giveUp !== undefined && backstop.ms <= 10 * 60_000, `the wait is bounded (${backstop.ms / 1000}s): long enough for a person, not for ever`);
  backstop.giveUp?.();
  ok(/took too long/.test(text(await failure(() => soon(asking)))), "when it runs out, the request ends with a reason");
  window.signsIn(b);
  eq((await soon(auth.request({ hint: b.email }))).account.id, b.id, "…and the button works again");
}

section("[google/auth] Google's sign-in script failing to load is not the end of it");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const window = new FakeWindow(google);
  window.signsIn(b);
  /** A token holder whose first load of Google's script fails, as it does offline. */
  const flaky = (): GoogleAuth => {
    let loads = 0;
    return new GoogleAuth(CLIENT_ID, {
      account: () => undefined,
      storage: memoryStorage(),
      fetchImpl: google.fetch,
      now: () => google.now,
      tokenClient: async () => {
        if (++loads === 1) throw new Error("Couldn't load Google's sign-in. Check your connection, then try again.");
        return window.client;
      },
    });
  };
  let auth = flaky();
  eq(await failure(() => auth.warmUp()), null, "getting ready ahead of the first tap fails quietly: nobody has asked for anything yet");
  eq((await auth.request()).account.id, b.id, "…and the first tap loads the script itself");
  auth = flaky();
  ok(/Couldn't load Google's sign-in/.test(text(await failure(() => auth.request()))), "a tap that can't load it says so");
  eq((await auth.request()).account.id, b.id, "…and the next tap tries again, rather than failing for good");
}


/** What a review knows about deleted records, as `id:where:suggestion`, sorted. */
const deletedSeen = (r: { deletions: { id: string; deletedOn: string; suggestion: string }[] } | null): string =>
  (r?.deletions ?? []).map((d) => `${d.id}:${d.deletedOn}:${d.suggestion}`).sort().join(",");
/** A backup restore on `d` that keeps only `keep`, as the Restore screen applies it. */
async function restoreKeeping(d: Device, ...keep: string[]): Promise<void> {
  const backup = await d.store.exportDocument();
  const doc = { ...backup, data: { ...backup.data, transactions: backup.data.transactions.filter((t) => keep.includes(t.id)) } };
  await d.store.applyDocument(doc, { dirty: true, recordRemoved: true });
}

section("[google/deletions] BUG-04: a restore holds when another device with unsynced changes merges");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["t1", "bad1", "bad2", "bad3"]);
  const tablet = await connected(google, b, "F1");
  eq(rows(tablet), "bad1,bad2,bad3,t1", "(the tablet has every row)");
  await restoreKeeping(phone, "t1");
  await phone.sync.syncNow();
  await add(tablet, "tt"); // typed on the tablet meanwhile, not synced
  eq((await tablet.sync.startupCheck()).kind, "review", "the tablet, with a row of its own, is asked");
  const remote = await tablet.sync.checkRemote();
  eq(deletedSeen(remote), "bad1:there:delete,bad2:there:delete,bad3:there:delete", "its review knows the phone removed the three rows");
  await tablet.sync.commitMerge(await tablet.sync.previewMerge(remote!.doc, remote!.fileId), {});
  await tablet.sync.syncNow();
  eq(rows(tablet), "t1,tt", "merging with the suggestions keeps the tablet's row and leaves the three out");
  eq((await phone.sync.startupCheck()).kind, "applied", "the phone loads the tablet's row by itself: it is only an addition");
  eq(rows(phone), "t1,tt", "the restore holds on the phone");
  eq(await holds(google, b, "F1"), "t1,tt", "…and in the folder");
}

section("[google/deletions] BUG-04: a device that doesn't know the deletions brings them back, and the restoring device asks");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["t1", "bad1", "bad2", "bad3"]);
  const tablet = await connected(google, b, "F1");
  await restoreKeeping(phone, "t1");
  await phone.sync.syncNow();
  await add(tablet, "tt");
  const remote = await tablet.sync.checkRemote();
  // An older copy of the app reads no deletion list: its merge keeps every row, as it always did.
  await tablet.sync.commitMerge(await tablet.sync.previewMerge({ ...remote!.doc, deletions: undefined }, remote!.fileId), {});
  await tablet.sync.syncNow();
  eq(rows(tablet), "bad1,bad2,bad3,t1,tt", "(the merge that knows nothing brings the three back)");
  eq((await phone.sync.startupCheck()).kind, "review", "the phone doesn't load them by itself: it asks");
  const back = await phone.sync.checkRemote();
  eq(deletedSeen(back), "bad1:here:delete,bad2:here:delete,bad3:here:delete", "its review names the three rows it deleted");
  await phone.sync.commitMerge(await phone.sync.previewMerge(back!.doc, back!.fileId), {});
  await phone.sync.syncNow();
  eq(rows(phone), "t1,tt", "merging with the suggestions keeps them deleted and takes the tablet's row");
  // The tablet, on this version again and with nothing unsynced, is asked before rows go.
  eq((await tablet.sync.startupCheck()).kind, "review", "the tablet asks before removing rows");
  const toTablet = await tablet.sync.checkRemote();
  eq(deletedSeen(toTablet), "bad1:there:delete,bad2:there:delete,bad3:there:delete", "…and knows the phone deleted them");
  await tablet.sync.applyRemote(toTablet!.doc, toTablet!.fileId, toTablet!.outstandingOthers, toTablet!.base, { listing: toTablet!.listing });
  eq(rows(tablet), "t1,tt", "loaded, the restore holds on both");
  eq(
    tablet.store.getState().settings.deletions?.map((d) => d.id).sort().join(","),
    "bad1,bad2,bad3",
    "and the tablet now remembers them too, so its own snapshots pass them on",
  );
}

section("[google/deletions] BUG-70: in another folder too, what a device had deleted comes back only when asked");
{
  const SHOP = "imptxn:shop";
  const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 3));
  type Case = { had?: Partial<Transaction>; make?: (d: Device) => Promise<void>; gone?: (d: Device) => Promise<unknown>; meanwhile?: (phone: Device, google: FakeGoogle, b: GoogleAccount) => Promise<void>; by?: string[] };
  /** Laptop and phone share F1. The laptop deletes a row of a file (or does `gone`) and moves to F2 (or goes through
   *  `by`); the phone, which never heard of that, does `meanwhile`, moves to F2 too and merges. Back on the laptop. */
  const bothMoved = async ({ had = { id: SHOP }, make, gone = (d) => d.store.deleteTransaction(had.id!), meanwhile = async () => {}, by = ["F2"] }: Case = {}) => {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    for (const f of ["F1", "F2", "F3"]) google.folder(f, `Family ${f}`, b);
    const laptop = await connected(google, b, "F1", ["rent"]);
    await laptop.store.saveTransaction({ ...row("shop"), ...had });
    await make?.(laptop);
    await laptop.sync.syncNow();
    const phone = await connected(google, b, "F1");
    await pause();
    await gone(laptop);
    await laptop.sync.syncNow();
    for (const f of by) {
      await pause();
      await pointAt(laptop, f);
      if ((await laptop.sync.startupCheck()).kind === "review") await reviewAndMerge(laptop);
      else await laptop.sync.syncNow();
    }
    await meanwhile(phone, google, b);
    await pointAt(phone, "F2");
    await reviewAndMerge(phone);
    return { google, laptop, phone };
  };
  const { google, laptop, phone } = await bothMoved();
  eq(await comeBack(laptop), "review", "the laptop, back in sight, asks, as in the folder where it was deleted");
  await pause();
  eq((await laptop.sync.startupCheck()).kind, "review", "so it does when it is opened");
  const second = await openAgain(google, laptop);
  eq((await second.sync.startupCheck()).kind, "review", "and in a second tab");
  eq(rows(laptop), "rent", "nothing was loaded");
  const remote = (await laptop.sync.checkRemote())!;
  eq(`${[...remote.rowsBack]}|${deletedSeen(remote)}`, `transactions:${SHOP}|`, "Pull latest: the review knows which record it is, and suggests no deletion");
  const preview = await laptop.sync.previewMerge(remote.doc, remote.fileId);
  eq(`${preview.plan.deletions.length}|${preview.plan.merged.transactions!.length}`, "0|2", "nor does the merge, which keeps the row");
  await reviewAndReplace(laptop);
  eq(`${rows(laptop)}|${laptop.store.getState().settings.deletions?.length ?? 0}`, `${SHOP},rent|0`, "loaded on purpose: it is back, and no longer known as deleted");
  eq((await laptop.sync.startupCheck()).kind, "up-to-date", "and that was asked once");
  await add(phone, "tea");
  await phone.sync.syncNow();
  eq((await laptop.sync.startupCheck()).kind, "applied", "the phone's next row loads by itself");

  const typed = await bothMoved({ had: { id: "mine", importedAs: [SHOP] } });
  eq((await typed.laptop.sync.startupCheck()).kind, "review", "a typed entry that stands for the row: the same");
  eq([...(await typed.laptop.sync.checkRemote())!.rowsBack].join(), "transactions:mine", "and it is the one");
  const edited = await bothMoved({ meanwhile: (phone) => phone.store.saveTransaction({ ...row(SHOP), amount: 120 }) });
  eq((await edited.laptop.sync.startupCheck()).kind, "review", "edited there after it was deleted here: the same, as an edit doesn't make it a new entry (BUG-108)");
  eq(rows(edited.laptop), "rent", "(nothing was loaded)");

  /** What the laptop says when it is opened: the look, and the records that the review marks. */
  const opened = async (d: Device): Promise<string> => {
    const had = JSON.stringify(d.store.getState().transactions);
    const { kind } = await d.sync.startupCheck();
    const back = kind === "review" ? await d.sync.checkRemote() : null;
    return `${kind}${JSON.stringify(d.store.getState().transactions) === had ? "" : ", changed"}: ${[...(back?.rowsBack ?? [])].sort().join()}${deletedSeen(back)}`;
  };
  const cases: [string, Case, string][] = [
    ["a typed entry", { had: { id: "typed" } }, "transactions:typed"],
    ["an account, a person and a category", {
      make: async (d) => {
        await d.store.savePerson({ id: "p2", name: "Asha" });
        await d.store.saveAccount({ id: "A2", name: "Lake", type: "bank", currency: "INR", personId: "p1" });
        await d.store.saveCategory({ id: "c1", name: "Food", kind: "expense" });
      },
      gone: async (d) => { await d.store.deletePerson("p2"); await d.store.deleteAccount("A2"); await d.store.deleteCategory("c1"); },
    }, "accounts:A2,categories:c1,people:p2"],
    ["a holding with its entry", {
      make: async (d) => {
        await d.store.saveHolding({ id: "H", name: "INFY", accountId: "A1", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "payout" });
        await d.store.saveHoldingEvent({ id: "buy", holdingId: "H", type: "buy", date: "2026-01-01", units: 1, price: 10 });
      },
      gone: (d) => d.store.deleteHolding("H"),
    }, "holdingEvents:buy,holdings:H"],
    ["what a restore took out", { make: (d) => add(d, "typed"), gone: (d) => restoreKeeping(d, "rent") }, `transactions:${SHOP},transactions:typed`],
    ["by way of a third folder", { had: { id: "typed" }, by: ["F3", "F2"] }, "transactions:typed"],
    ["back to the first folder and away again", { had: { id: "typed" }, by: ["F2", "F1", "F2"] }, "transactions:typed"],
  ];
  for (const [what, given, marked] of cases) eq(await opened((await bothMoved(given)).laptop), `review: ${marked}`, what);

  // A device that joined the new folder before the phone did hears of it from the laptop's snapshot, and asks too.
  let tablet: Device | undefined;
  const three = await bothMoved({ had: { id: "typed" }, meanwhile: async (_phone, google, b) => { tablet = await connected(google, b, "F2"); } });
  eq(await opened(tablet!), "review: transactions:typed", "another device of the new folder");
  // It says "Not now". The laptop takes the entry back and deletes it again, there: now it is a deletion of that folder.
  await reviewAndReplace(three.laptop);
  await pause();
  await three.laptop.store.deleteTransaction("typed");
  await three.laptop.sync.syncNow();
  if ((await tablet!.sync.startupCheck()).kind === "review") await reviewAndReplace(tablet!);
  await add(three.phone, "tea");
  const old = (await three.phone.sync.checkRemote())!;
  await three.phone.sync.commitMerge(await three.phone.sync.previewMerge({ ...old.doc, deletions: undefined }, old.fileId), {});
  await three.phone.sync.syncNow();
  eq(await opened(tablet!), "review: typed:here:delete", "brought back once more: asked about as that, and only once");
  // The list was cut in the first folder: then the review says that it may have been deleted.
  const learned = Array.from({ length: DELETION_CAP - 1 }, (_, i) => ({ collection: "transactions", id: `old${i}`, at: new Date(Date.now() + 60_000 + i).toISOString() }));
  const cut = await bothMoved({ had: { id: "typed" }, gone: async (d) => {
    await d.store.deleteTransaction("typed");
    await pause();
    await d.store.deleteTransaction("rent");
    await d.store.applyDocument(await d.store.exportDocument(), { dirty: true, learnDeletions: learned });
  } });
  eq(await opened(cut.laptop), "review: transactions:rent", "one that the list still had, and an earlier one that it had no room for: asked about");
  const check = (await cut.laptop.sync.checkRemote())!;
  eq(`${check.forgotten?.added}|${check.rowsBack.size}`, "1|1", "the second as one that may have been deleted, and each once");
  eq((await cut.laptop.sync.previewMerge(check.doc, check.fileId)).plan.maybeDeleted.length, 0, "which the merge says nothing of: the folder never forgot one");
}

section("[google/deletions] BUG-108: a record this device deleted and another device kept is loaded only when asked");
{
  const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 3));
  type Kept = (phone: Device, gone: () => Promise<void>) => Promise<void>;
  const SHOP = "imptxn:shop";
  /** Laptop, phone and tablet have the rent. The laptop deletes it, the tablet loads that, and the phone keeps it. */
  const kept = async (how: Kept, id = "rent", x: Partial<Transaction> = {}) => {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    for (const f of ["F1", "F2"]) google.folder(f, `Family ${f}`, b);
    const laptop = await connected(google, b, "F1", ["shop"]);
    await laptop.store.saveTransaction({ ...row(id), amount: 300, ...x });
    await laptop.sync.syncNow();
    const [phone, tablet] = [await connected(google, b, "F1"), await connected(google, b, "F1")];
    await how(phone, async () => {
      await pause();
      await laptop.store.deleteTransaction(id);
      await laptop.sync.syncNow();
      await reviewAndReplace(tablet);
      await pause();
    });
    await phone.sync.syncNow();
    return { google, laptop, phone, tablet };
  };
  /** Does opening any of them ask something? And what they hold. */
  const quiet = async (...all: Device[]): Promise<string> => {
    const asks: string[] = [];
    for (const d of [...all, ...all]) asks.push((await d.sync.startupCheck()).kind);
    return `${asks.includes("review") ? "asks" : "quiet"} ${all.map(rows).join("|")}`;
  };
  const mergeKeeping = async (d: Device, choice: "keep" | "delete" | undefined = undefined): Promise<void> => {
    const remote = (await d.sync.checkRemote())!;
    const preview = await d.sync.previewMerge(remote.doc, remote.fileId);
    await d.sync.commitMerge(preview, {}, choice === undefined ? {} : Object.fromEntries(preview.plan.deletions.map((r) => [conflictKey(r), choice])));
    await d.sync.syncNow();
  };
  const byChoice: Kept = async (phone, gone) => {
    await gone();
    await mergeKeeping(phone, "keep");
  };
  const ways: [string, Kept, string?, Partial<Transaction>?][] = [
    ["kept in a merge", byChoice],
    ["kept in the merge of a device that has just joined the folder", async (phone, gone) => {
      await pointAt(phone, "F2");
      await phone.sync.syncNow();
      await gone();
      await pointAt(phone, "F1");
      await mergeKeeping(phone);
    }],
    ["edited there after it was deleted", async (phone, gone) => {
      await gone();
      await phone.store.saveTransaction({ ...row("rent"), amount: 310 });
      await mergeKeeping(phone);
    }],
    ["brought back by a restore there", async (phone, gone) => {
      const backup = await phone.store.exportDocument();
      await gone();
      await reviewAndReplace(phone);
      await phone.store.applyDocument(backup, { dirty: true, recordRemoved: true });
    }],
    ["a row of a file, kept in a merge", byChoice, SHOP],
    ["an entry that stands for a row of a file, kept in a merge", byChoice, "mine", { importedAs: [SHOP] }],
  ];
  for (const [name, how, id = "rent", x] of ways) {
    const { google, laptop, phone, tablet } = await kept(how, id, x);
    const both = [id, "shop"].sort().join();
    eq(rows(phone), both, `(${name}: the phone has it)`);
    const looks = [await comeBack(laptop), (await laptop.sync.startupCheck()).kind, (await (await openAgain(google, laptop)).sync.startupCheck()).kind];
    eq(`${looks.join()}|${rows(laptop)}`, "review,review,review|shop", `${name}: the laptop asks when it comes back, is opened, or has a second tab, and nothing is loaded`);
    const remote = (await laptop.sync.checkRemote())!;
    eq(`${[...remote.rowsBack].join()}|${remote.deletions.map((d) => `${d.id}:${d.suggestion}`).join()}`, `transactions:${id}|${id}:keep`, "…the review marks it, and what a merge suggests is as it was");
    await reviewAndReplace(laptop);
    eq(rows(laptop), both, "…loaded on purpose: it is back");
    eq(`${(await laptop.sync.startupCheck()).kind} ${(await phone.sync.startupCheck()).kind}`, "up-to-date up-to-date", "…asked once, and not on the phone");
    eq((await tablet.sync.startupCheck()).kind, "review", "…the tablet, which knows of the deletion too, asks for itself");
    await reviewAndReplace(tablet);
    // It is deleted again, on the laptop.
    await pause();
    await laptop.store.deleteTransaction(id);
    await laptop.sync.syncNow();
    eq((await phone.sync.startupCheck()).kind, "review", "…deleted again on the laptop: the phone is asked");
    eq(deletedSeen(await phone.sync.checkRemote()), `${id}:there:delete`, "…and told to delete it");
    await mergeKeeping(phone);
    eq(rows(phone), "shop", "…which a merge does");
    await reviewAndReplace(tablet);
    eq(await quiet(laptop, tablet, phone), "quiet shop|shop|shop", "…and nobody asks again");
  }

  // Merge in place of loading.
  for (const [choice, stays] of [[undefined, true], ["delete", false]] as const) {
    const { laptop, phone, tablet } = await kept(byChoice);
    await mergeKeeping(laptop, choice);
    eq(rows(laptop), stays ? "rent,shop" : "shop", `merged on the laptop, ${stays ? "as suggested: it is back" : "with delete chosen: it stays out"}`);
    eq((await phone.sync.startupCheck()).kind === "review", !stays, stays ? "…the phone isn't asked" : "…the phone is asked");
    if (!stays) {
      eq(deletedSeen(await phone.sync.checkRemote()), "rent:there:delete", "…and told to delete it, not to keep it once more");
      await mergeKeeping(phone);
    }
    eq((await tablet.sync.startupCheck()).kind === "review", stays, stays ? "…the tablet, which knows of the deletion, is" : "…the tablet, which has it no more, has nothing to answer");
    if (stays) await reviewAndReplace(tablet);
    const at = stays ? "rent,shop" : "shop";
    eq(await quiet(laptop, phone, tablet), `quiet ${at}|${at}|${at}`, "…and all three agree, with nothing more to ask");
  }

  // However it was deleted, and whenever the other device made its copy: before that, or after it.
  const bank = async (d: Device, bring: number[] = [], into = "A1"): Promise<void> => {
    const { rows: read } = toCanonicalTxnRows(parseCsvTable("Date,Note,Amount\n2026-05-01,Rent,-300\n2026-05-02,Food,-50\n"), { date: "Date", note: "Note", amount: "Amount" } as never, { dayFirst: true, mode: "sign", expenseIsNegative: true });
    const { accounts, people, categories, transactions, settings } = d.store.getState();
    const plan = planTransactionImport(read, { defaultAccountId: into, defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank", accounts, people, categories, transactions, deletions: settings.deletions });
    await d.store.applyTransactionImport(reviewedPlan(plan, { ...NO_ANSWERS, count: "yes", bring: new Set(bring) }), { label: "may.csv" });
  };
  const trades = async (d: Device): Promise<void> => {
    const { holdings, holdingEvents, settings } = d.store.getState();
    await d.store.applyImport(planImport([{ action: "buy", symbol: "FUND", date: "2026-02-01", units: 1, price: 12, currency: "INR" }], { targetAccountId: "A1", targetPersonId: "p1", defaultAssetClass: "equity", defaultCurrency: "INR", holdings, events: holdingEvents, deletions: settings.deletions, asOf: "2026-12-23" }), { label: "trades.csv" });
  };
  const quantity = (d: Device): Promise<void> => d.store.setOpeningPosition("H1", { date: "2026-02-01", units: 4, price: 10 });
  const undo = async (d: Device): Promise<void> => void (await d.store.undoImportBatch((await d.store.importBatches())[0]!.id));
  const deleted: [string, (d: Device) => Promise<void>, (d: Device) => Promise<void>, number][] = [
    ["a holding with its trades", trades, (d) => d.store.deleteHolding(d.store.getState().holdings.find((h) => h.id !== "H1")!.id), 2],
    ["an account with its entries", (d) => bank(d, [], "A2"), async (d) => {
      for (const t of d.store.getState().transactions.filter((x) => x.accountId === "A2")) {
        await d.store.deleteTransaction(t.id);
        await pause();
      }
      await d.store.deleteAccount("A2");
    }, 3],
    ["an undone import of a bank's file", bank, undo, 2],
    ["an undone import of a broker's file", trades, undo, 2],
    ["a first quantity", quantity, (d) => d.store.deleteHoldingEvent("opening-H1"), 1],
  ];
  const held = (d: Device): string => {
    const { accounts, transactions, holdings, holdingEvents } = d.store.getState();
    return [accounts, transactions, holdings, holdingEvents].map((l) => l.length).join(" ");
  };
  for (const [name, make, remove, n] of deleted) {
    for (const when of ["before", "after"] as const) {
      const google = pretendGoogle();
      const b = google.account("b@example.com");
      google.folder("F1", "Family", b);
      const laptop = await connected(google, b, "F1", ["shop"]);
      await laptop.store.saveAccount({ id: "A2", name: "Old", type: "bank", currency: "INR", personId: "p1" });
      await laptop.store.saveHolding({ id: "H1", name: "Gold", personId: "p1", assetClass: "commodity", currency: "INR", incomeMode: "accumulating" });
      await laptop.sync.syncNow();
      const phone = await connected(google, b, "F1");
      if (when === "before") await make(phone);
      await pause();
      await make(laptop);
      const full = held(laptop);
      await laptop.sync.syncNow(); // (an import undone before it was sent leaves nothing to know: BUG-100)
      await pause();
      await remove(laptop);
      await laptop.sync.syncNow();
      const without = held(laptop);
      await pause();
      if (when === "after") await make(phone);
      await mergeKeeping(phone, "keep");
      eq(held(phone), full, `(${name}, made on the phone ${when} the laptop deleted it: the phone has it)`);
      const looks = [await comeBack(laptop), (await laptop.sync.startupCheck()).kind, (await (await openAgain(google, laptop)).sync.startupCheck()).kind];
      eq(`${looks.join()}|${held(laptop)}|${(await laptop.sync.checkRemote())!.rowsBack.size}`, `review,review,review|${without}|${n}`, `${name}, made on the phone ${when} the laptop deleted it: the laptop asks about each record, and nothing is loaded`);
      await reviewAndReplace(laptop);
      eq(await quiet(laptop, phone).then((x) => x.split(" ")[0]), "quiet", "…loaded on purpose, it isn't asked again");
      eq(held(laptop), full, "…and it is back");
    }
  }

  // Deleted by hand: a row that another device's import makes afterwards isn't an answer to that.
  {
    const amounts = (d: Device): string => d.store.getState().transactions.map((t) => t.amount).sort((x, y) => x - y).join();
    const rent = (d: Device): string => d.store.getState().transactions.find((t) => t.amount === 300 && t.id.startsWith("imptxn:"))!.id;
    /** The laptop imports the file and deletes the rent. `phone`: what the phone did before it heard of that, and after. */
    const deletedHere = async (tick: "hasn't heard of it" | "ticks it again" | "is with it in another folder now") => {
      const google = pretendGoogle();
      const b = google.account("b@example.com");
      for (const f of ["F1", "F2"]) google.folder(f, `Family ${f}`, b);
      const laptop = await connected(google, b, "F1", ["shop"]);
      const phone = await connected(google, b, "F1");
      const tablet = await connected(google, b, "F1");
      await bank(laptop);
      const id = rent(laptop);
      await laptop.sync.syncNow();
      await pause();
      await laptop.store.deleteTransaction(id);
      await laptop.sync.syncNow();
      if (tick === "is with it in another folder now") {
        await pointAt(laptop, "F2");
        await laptop.sync.syncNow();
        await pointAt(phone, "F2");
      }
      if (tick === "ticks it again") {
        await reviewAndReplace(phone);
        await bank(phone);
        eq(amounts(phone), "50,100", "(the phone, which knows of it, leaves the row out)");
      }
      await pause();
      await bank(phone, tick === "ticks it again" ? [1] : []);
      if (tick === "ticks it again") await phone.sync.syncNow();
      else await mergeKeeping(phone);
      return { google, laptop, phone, tablet, id };
    };
    for (const how of ["hasn't heard of it", "ticks it again", "is with it in another folder now"] as const) {
      const { google, laptop, phone, tablet, id } = await deletedHere(how);
      const was = amounts(laptop);
      eq(`${was}|${amounts(phone)}`, "50,100|50,100,300", `(${how}: the phone has the row, the laptop doesn't)`);
      const looks = [await comeBack(laptop), (await laptop.sync.startupCheck()).kind, (await (await openAgain(google, laptop)).sync.startupCheck()).kind];
      eq(`${looks.join()}|${amounts(laptop)}|${[...(await laptop.sync.checkRemote())!.rowsBack].join()}`, `review,review,review|${was}|transactions:${id}`, `a row that was deleted by hand on the laptop, and imported on the phone, which ${how}: the laptop asks about that row, and nothing is loaded`);
      await reviewAndReplace(laptop);
      eq(`${amounts(laptop)} ${(await laptop.sync.startupCheck()).kind} ${(await phone.sync.startupCheck()).kind}`, "50,100,300 up-to-date up-to-date", "…loaded on purpose it is back, and that is the only question");
      if (how !== "is with it in another folder now") {
        // The tablet hasn't been opened since before the import: it knows of the deletion only once it reads of it.
        eq(`${(await tablet.sync.startupCheck()).kind} ${amounts(tablet)}`, "applied 50,100,300", "…one that never heard of the deletion has nothing to ask");
      }
    }
  }

  // An undone import that another device kept a row of: delete chosen in the merge is no deletion by hand.
  {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    const laptop = await connected(google, b, "F1", ["shop"]);
    await bank(laptop);
    await laptop.sync.syncNow();
    const phone = await connected(google, b, "F1");
    await pause();
    await laptop.store.undoImportBatch((await laptop.store.importBatches())[0]!.id);
    await laptop.sync.syncNow();
    await pause();
    await phone.store.deleteTransaction(phone.store.getState().transactions.find((t) => t.amount === 50 && t.id.startsWith("imptxn:"))!.id);
    await mergeKeeping(phone, "keep");
    await mergeKeeping(laptop, "delete");
    eq(rows(laptop), "shop", "an undone import, one row of it kept on the phone, and delete chosen on the laptop: it is out");
    await bank(laptop);
    eq(laptop.store.getState().transactions.map((t) => t.amount).sort((x, y) => x - y).includes(300), true, "…and the file, imported again, brings it in");
  }

  // The day's price: what the next refresh of that day writes is new, and nobody typed it.
  {
    const id = "auto-H1-2026-12-23";
    const price = (d: Device): Promise<number> => d.store.addValuations([{ id, holdingId: "H1", date: "2026-12-23", type: "valuation", amount: 50, price: 5, note: AUTO_VALUATION_NOTE, createdAt: new Date().toISOString() }], "2026-12-23");
    for (const when of ["before", "after", "after hearing of"] as const) {
      const google = pretendGoogle();
      const b = google.account("b@example.com");
      google.folder("F1", "Family", b);
      const laptop = await connected(google, b, "F1", ["shop"]);
      await laptop.store.saveHolding({ id: "H1", name: "Fund", ticker: "FUND", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
      await laptop.store.saveHoldingEvent({ id: "e1", holdingId: "H1", date: "2026-01-02", type: "buy", units: 10, price: 4 });
      await laptop.sync.syncNow();
      const phone = await connected(google, b, "F1");
      if (when === "before") await price(phone);
      await pause();
      await price(laptop);
      await pause();
      await laptop.store.deleteHoldingEvent(id);
      await laptop.sync.syncNow();
      await pause();
      if (when === "after hearing of") await reviewAndReplace(phone);
      if (when !== "before") await price(phone);
      if (when === "after hearing of") await phone.sync.syncNow();
      else await mergeKeeping(phone, "keep");
      eq(`${(await laptop.sync.startupCheck()).kind} ${laptop.store.getState().holdingEvents.length}`, when === "before" ? "review 1" : "applied 2", `the day's price, deleted on the laptop and fetched on the phone ${when} that: ${when === "before" ? "the laptop asks" : "it loads by itself"}`);
    }
  }

  // A payment of a card in the payer's file: the deletion of one that each device records says nothing of it.
  {
    const id = "autopay:C1:2026-05-10";
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    const laptop = await connected(google, b, "F1", ["shop"]);
    await laptop.store.saveAccount({ id: "C1", name: "Card", type: "creditcard", currency: "INR", personId: "p1" });
    await laptop.sync.syncNow();
    const phone = await connected(google, b, "F1");
    await pause();
    await phone.store.saveTransaction({ ...row(id), type: "transfer", transferToAccountId: "C1", date: "2026-05-28", importedAs: ["imptxn:A1:pay"] });
    await phone.sync.syncNow();
    await laptop.store.applyDocument(await laptop.store.exportDocument(), { dirty: false, learnDeletions: [{ collection: "transactions", id, at: new Date().toISOString(), undone: true }] });
    const knows = laptop.store.getState().settings.deletions?.map((d) => d.id).join();
    eq(`${knows}|${(await laptop.sync.startupCheck()).kind}|${rows(laptop)}`, `${id}|applied|${id},shop`, "a card's payment that an undone import took out here, and that stands for another row of the payer's file there: loads by itself");
  }
}

section("[google/deletions] BUG-03: a deletion reaches a device that merges; a record kept against it isn't asked about again");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["w", "x", "y"]);
  const tablet = await connected(google, b, "F1");
  await phone.store.deleteTransaction("w");
  await phone.store.deleteTransaction("x");
  await phone.sync.syncNow();
  await add(tablet, "z");
  const remote = await tablet.sync.checkRemote();
  const preview = await tablet.sync.previewMerge(remote!.doc, remote!.fileId);
  eq(preview.plan.deletions.map((d) => `${d.id}:${d.suggestion}`).sort().join(","), "w:delete,x:delete", "the tablet's merge lists both rows the phone deleted");
  const x = preview.plan.deletions.find((d) => d.id === "x")!;
  await tablet.sync.commitMerge(preview, {}, { [conflictKey(x)]: "keep" });
  await tablet.sync.syncNow();
  eq(rows(tablet), "x,y,z", "w goes; x, kept by choice, stays");
  eq((await phone.sync.startupCheck()).kind, "review", "the phone asks before it loads x back (BUG-108)");
  eq(deletedSeen(await phone.sync.checkRemote()), "x:here:keep", "and suggests no deletion: keeping it was a decision made after that");
  await reviewAndMerge(phone);
  eq(rows(phone), "x,y,z", "and both devices agree");
  eq(phone.store.getState().settings.deletions?.map((d) => d.id).join(","), "w", "x is off the phone's list now that it exists again");
}

section("[google/deletions] r17 HIGH-1: an investment deleted on one device stays while a new buy on the other uses it");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["t1"]);
  await phone.store.saveHolding({ id: "H1", name: "Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await phone.store.saveHoldingEvent({ id: "e1", holdingId: "H1", date: "2026-01-02", type: "buy", units: 10, price: 100 });
  await phone.sync.syncNow();
  const tablet = await connected(google, b, "F1");
  const holdingsOf = (d: Device): string =>
    `${d.store.getState().holdings.map((h) => h.id).join(",")}|${d.store.getState().holdingEvents.map((e) => `${e.id}->${e.holdingId}`).sort().join(",")}`;
  eq(holdingsOf(tablet), "H1|e1->H1", "(the tablet has the investment and its trade)");
  await phone.store.deleteHolding("H1");
  await phone.sync.syncNow();
  await tablet.store.saveHoldingEvent({ id: "e2", holdingId: "H1", date: "2026-01-09", type: "buy", units: 50, price: 100 });
  eq((await tablet.sync.startupCheck()).kind, "review", "the tablet, with a buy of its own, is asked");
  const remote = await tablet.sync.checkRemote();
  const preview = await tablet.sync.previewMerge(remote!.doc, remote!.fileId);
  eq(
    preview.plan.deletions.map((d) => `${d.id}:${d.suggestion}:${d.reason}`).sort().join(","),
    "H1:keep:used,e1:keep:with",
    "its merge keeps the investment the new buy uses, with the trade it was deleted with",
  );
  await tablet.sync.commitMerge(preview, {}, {});
  await tablet.sync.syncNow();
  eq(holdingsOf(tablet), "H1|e1->H1,e2->H1", "merged with the suggestions, the new buy still has its investment, and the investment is whole");
  eq((await phone.sync.startupCheck()).kind, "review", "the phone asks before it takes the investment back (BUG-108)");
  await reviewAndMerge(phone);
  eq(holdingsOf(phone), "H1|e1->H1,e2->H1", "and both devices agree");
}

section("[google/deletions] r17 MEDIUM-1: a restore that brings back deleted rows holds against a device that learned the deletion");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["t1", "x1", "x2"]);
  const tablet = await connected(google, b, "F1");
  const backup = await phone.store.exportDocument();
  await phone.store.deleteTransaction("x1");
  await phone.store.deleteTransaction("x2");
  await phone.sync.syncNow();
  eq((await tablet.sync.startupCheck()).kind, "review", "(the tablet is asked before rows go)");
  const toTablet = await tablet.sync.checkRemote();
  await tablet.sync.applyRemote(toTablet!.doc, toTablet!.fileId, toTablet!.outstandingOthers, toTablet!.base, { listing: toTablet!.listing });
  await add(tablet, "tt");
  await tablet.sync.syncNow();
  eq(tablet.store.getState().settings.deletions?.map((d) => d.id).sort().join(","), "x1,x2", "(the tablet learned the deletions and published)");
  // Regretted on the phone: the earlier backup restored.
  await phone.store.applyDocument(backup, { dirty: true, recordRemoved: true });
  eq((await phone.sync.startupCheck()).kind, "review", "the phone, holding the restore, is asked");
  const back = await phone.sync.checkRemote();
  eq(deletedSeen(back), "x1:there:keep,x2:there:keep", "its review suggests keeping what it just restored");
  await phone.sync.commitMerge(await phone.sync.previewMerge(back!.doc, back!.fileId), {}, {});
  await phone.sync.syncNow();
  eq(rows(phone), "t1,tt,x1,x2", "merged with the suggestions, the restore holds and the tablet's row arrives");
  eq((await tablet.sync.startupCheck()).kind, "review", "the tablet, which knows of the deletions, asks before it takes them back (BUG-108)");
  await reviewAndMerge(tablet);
  eq(rows(tablet), "t1,tt,x1,x2", "and both devices agree");
}

// ---------------------------------------------------------------------------
// Snapshots that can't be used (BUG-29)
// ---------------------------------------------------------------------------

type AnyDoc = Record<string, unknown> & { data: Record<string, unknown> };
/** Rewrite what `d` last published to `folder`, sealed with its own key, as another version of the
 *  app (or a damaged device) would have written it: `label` goes over the file's label. A text in
 *  place of a document is a whole file. */
async function rewrite(google: FakeGoogle, folder: string, d: Device, change: (doc: AnyDoc) => unknown, label: Record<string, string> = {}): Promise<void> {
  const file = google.files(folder, "portfolio").filter((f) => f.appProperties.deviceId === d.store.getState().settings.deviceId).at(-1)!;
  const codec = (d.sync as unknown as { codec: { encode: (doc: unknown) => Promise<Uint8Array>; decode: (bytes: Uint8Array) => Promise<AnyDoc> } }).codec;
  const changed = change(await codec.decode(file.body));
  file.body = typeof changed === "string" ? new TextEncoder().encode(changed) : await codec.encode(changed);
  Object.assign(file.appProperties, label);
}
/** How many snapshots have been downloaded since `mark`. */
const downloads = (google: FakeGoogle, mark: number): number => google.requests.slice(mark).filter((r) => /GET \/files\/file-/.test(r)).length;
/** Coming back to the app after a review was offered and left for later. */
async function comeBack(d: Device): Promise<string> {
  (d.sync as unknown as { deps: { reviewHoldMs?: number } }).deps.reviewHoldMs = 0;
  await new Promise((done) => setTimeout(done, 2));
  return (await d.sync.lookOnReturn()).kind;
}
const SAVE_AGAIN =
  "so it wasn't loaded and nothing on this device was changed: open the app on the device that saved it, change something there so it syncs again, then try again here.";
const NEWER_SNAPSHOT =
  "A snapshot in the shared folder was made by a newer version of the app, so it wasn't loaded and nothing on this device was changed: update the app on this device first (close it and open it again), then try again.";
const DAMAGED_SNAPSHOT = `A snapshot in the shared folder has damaged records in it, ${SAVE_AGAIN}`;
const withRows = (change: (rows: Transaction[]) => unknown) => (doc: AnyDoc): AnyDoc => ({
  ...doc,
  data: { ...doc.data, transactions: change(doc.data.transactions as Transaction[]) },
});

section("[google/unusable] a snapshot this app can't use is not loaded, nothing is sent over it, and the message says what to do");
{
  const cases: [string, (doc: AnyDoc) => unknown, string][] = [
    ["in a later format", () => '{"format":"pfdb-v3","iv":"AAAA","ciphertext":"AAAA"}', NEWER_SNAPSHOT],
    ["from a newer version of the app", (doc) => ({ ...doc, schemaVersion: 6 }), NEWER_SNAPSHOT],
    ["without a version", (doc) => ({ ...doc, version: undefined }), `A snapshot in the shared folder has no usable version number, ${SAVE_AGAIN}`],
    ["with one record twice", withRows((all) => [...all, all[0]]), DAMAGED_SNAPSHOT],
  ];
  for (const [what, change, sentence] of cases) {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    const phone = await connected(google, b, "F1", ["p1"]);
    const tablet = await connected(google, b, "F1");
    await add(tablet, "t1");
    await tablet.sync.syncNow();
    await rewrite(google, "F1", tablet, change);
    const record = JSON.stringify(await phone.store.persistedSyncState());

    // The phone starts again, holding nothing unsent: a sound snapshot would load by itself.
    const again = await openAgain(google, phone);
    (again.sync as unknown as { deps: { reviewHoldMs?: number } }).deps.reviewHoldMs = 0;
    eq((await again.sync.startupCheck()).kind, "review", `${what}: the start stops for the person`);
    eq(again.sync.getStatus().problem?.text, sentence, "…and the notice says what is wrong and what to do");
    let mark = google.requests.length;
    eq(`${await comeBack(again)} ${await comeBack(again)} ${downloads(google, mark)}`, "review review 0", "coming back to the app twice doesn't download it again");
    eq(again.sync.getStatus().problem?.text, sentence, "…and the notice still says what is wrong");
    mark = google.requests.length;
    eq(humanError(await failure(() => again.sync.checkRemote())), sentence, "Pull latest looks again, and says the same");
    // A format it doesn't know is read once more, for its marker.
    eq(downloads(google, mark), what === "in a later format" ? 2 : 1, "…having downloaded it");
    eq(rows(again), "p1", "the phone's records are as they were");
    eq(JSON.stringify(await again.store.persistedSyncState()), record, "…and so are its version and its sync record");

    // Its own next change stays here. The key is the folder's, so no password is asked for.
    await add(again, "p2");
    const folder = snapshots(google, "F1");
    await again.sync.syncNow();
    eq(snapshots(google, "F1"), folder, "nothing is sent over the snapshot it couldn't read");
    ok(/Pull latest/.test(again.sync.getStatus().message ?? ""), "…the phone says to pull it first");
    eq(again.sync.hasVault(), true, "…and is not locked out: the password was never the matter");
    eq(rows(again), "p1,p2", "its new record is kept");

    // The way out the message gives: the tablet saves again, and the phone tries again.
    await add(tablet, "t2");
    await tablet.sync.syncNow();
    await reviewAndMerge(again);
    eq(rows(again), "p1,p2,t1,t2", "once the tablet has saved a good one, the two combine with nothing lost");
  }
}

section("[google/unusable] a phone that refused a newer version's snapshot reads that same one once it is updated");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  let readable: unknown;
  await rewrite(google, "F1", tablet, (doc) => ({ ...doc, schemaVersion: (readable = doc.schemaVersion) && 6 }));
  const old = await openAgain(google, phone);
  eq((await old.sync.startupCheck()).kind, "review", "(the phone refuses it)");
  const folder = snapshots(google, "F1");
  await add(old, "p2");
  await old.sync.syncNow();
  eq(snapshots(google, "F1"), folder, "(it sends nothing over it)");
  // To an updated app the file is one it knows.
  await rewrite(google, "F1", tablet, (doc) => ({ ...doc, schemaVersion: readable }));
  const updated = await openAgain(google, old);
  eq((await updated.sync.startupCheck()).kind, "review", "it asks, as the phone has a record of its own");
  await reviewAndMerge(updated);
  eq(rows(updated), "p1,p2,t1", "what it added while it couldn't read the folder is combined with the rest");
  await tablet.sync.startupCheck();
  eq(rows(tablet), "p1,p2,t1", "and the tablet gets it too");
}

section("[google/unusable] a snapshot that doesn't open isn't said to be from a newer version");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await rewrite(google, "F1", tablet, () => '{"format":"pfdb-v2","iv":"AAAA","ciphertext":"AAAA"}');
  const again = await openAgain(google, phone);
  eq((await again.sync.startupCheck()).kind, "review", "the start stops for the person");
  ok(/^Couldn't read the newest snapshot/.test(again.sync.getStatus().problem?.text ?? ""), "…and says it couldn't be read, not that an update would help");
}

section("[google/unusable] a folder from before password files isn't upgraded from a snapshot that can't be used");
{
  // The newest snapshot is what the phone would take over before it gives the folder its password.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const old = await legacyFolder(google, b, "F1", ["old1"]);
  const file = google.files("F1", "portfolio")[0]!;
  const kdf = (JSON.parse(new TextDecoder().decode(file.body)) as { kdf: { salt: string; iterations: number } }).kdf;
  const codec = createEncryptedCodec<AnyDoc>(await deriveKey(PASSWORD, kdf), kdf);
  const sound = await codec.decode(file.body);
  file.body = await codec.encode(withRows((all) => [...all, all[0]])(sound));
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  const before = `${snapshots(google, "F1")} ${fileIds(google, "F1")}`;
  eq(text(await failure(() => phone.sync.setupVault(PASSWORD))), DAMAGED_SNAPSHOT, "the right password on a damaged snapshot: the snapshot is named, not the password");
  ok(/Incorrect password/.test(text(await failure(() => phone.sync.setupVault("another password")))), "a wrong one is still said to be wrong");
  eq(rows(phone), "", "nothing was loaded");
  eq((await phone.store.persistedSyncState()).lastSyncedVersion, 0, "…or recorded as read");
  eq(`${snapshots(google, "F1")} ${fileIds(google, "F1")}`, before, "…and nothing was written to the folder");

  // The device that wrote it holds the data itself: it upgrades, and the phone joins.
  await old.sync.setupVault(PASSWORD);
  await phone.sync.setupVault(PASSWORD);
  await phone.sync.startupCheck();
  eq(rows(phone), "old1", "upgraded where it was written, the phone joins and has the data");
}
{
  // A second snapshot at the newest one's version: read and combined before the upgrade.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  await legacyFolder(google, b, "F1", ["old1"], 9);
  const newest = google.files("F1", "portfolio")[0]!;
  const kdf = (JSON.parse(new TextDecoder().decode(newest.body)) as { kdf: { salt: string; iterations: number } }).kdf;
  const codec = createEncryptedCodec<AnyDoc>(await deriveKey(PASSWORD, kdf), kdf);
  const twin = withRows(() => [row("other1"), { amount: 5 }])(await codec.decode(newest.body));
  google.drop("F1", { ...newest, appProperties: { ...newest.appProperties, deviceId: "another device", savedAt: "2020-01-01T00:00:00.000Z" }, body: await codec.encode(twin) });
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  const said = text(await failure(() => phone.sync.setupVault(PASSWORD)));
  ok(/^One of the shared folder's files is damaged or can't be read, so the encryption upgrade was not started here\./.test(said), `a damaged one beside the newest stops the upgrade, and says so ("${said}")`);
  eq(fileIds(google, "F1", "portfolio-keyring"), "", "the folder gets no password file");
}

section("[google/unusable] an old folder whose newest snapshot is in a later format isn't given a new password over it");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const old = await legacyFolder(google, b, "F1", ["old1"]);
  const [file] = google.files("F1", "portfolio");
  google.drop("F1", { ...file!, appProperties: { ...file!.appProperties, deviceId: "another device", version: "50" }, body: new TextEncoder().encode('{"format":"pfdb-v3"}') });
  const before = `${snapshots(google, "F1")} ${fileIds(google, "F1")}`;
  const phone = await device(google);
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  eq(text(await failure(() => phone.sync.setupVault(PASSWORD))), NEWER_SNAPSHOT, "a new device is told to update");
  const { kdf } = JSON.parse(new TextDecoder().decode(file!.body)) as { kdf: { salt: string; iterations: number } };
  await old.store.saveSettings({ vaultKdf: kdf }); // it kept its key's details, as the older versions did
  eq(text(await failure(() => old.sync.setupVault(PASSWORD))), NEWER_SNAPSHOT, "…and so is the one that wrote the older snapshot");
  eq(`${snapshots(google, "F1")} ${fileIds(google, "F1")}`, before, "nothing was written to the folder");
}

/** Put `stored` in the device's settings row behind the store's back, as nothing writes such a row
 *  any more, and open the app again. */
async function leftWith(google: FakeGoogle, d: Device, stored: Record<string, unknown>): Promise<Device> {
  const settings = d.database.collection<{ id: string }>("settings");
  await settings.put({ ...(await settings.getAll())[0]!, ...stored });
  return openAgain(google, d);
}
const amount = (d: Device, id: string): number | undefined => d.store.getState().transactions.find((t) => t.id === id)?.amount;
/** What v1.1.0 could leave a device with after a restore. It said "synced" with each of them. */
const LEFT: [string, Record<string, number>][] = [
  ["not up to which it had read", { localVersion: 9, lastSyncedVersion: NaN }],
  ["no version", { localVersion: NaN, lastSyncedVersion: NaN }],
  ["a version that can't grow", { localVersion: 1e300, lastSyncedVersion: 1e300 }],
  ["the largest whole number", { localVersion: 9007199254740991, lastSyncedVersion: 9007199254740991 }],
];

section("[google/unusable] a device left with a version it can't count from has unsent changes, whatever the folder holds");
for (const [what, stored] of LEFT) {
  /** A phone that changed p1 to 99 and never sent it, beside a tablet. */
  const family = async (): Promise<{ google: FakeGoogle; phone: Device; tablet: Device }> => {
    const google = pretendGoogle();
    const b = google.account("b@example.com");
    google.folder("F1", "Family", b);
    const phone = await connected(google, b, "F1", ["p1"]);
    const tablet = await connected(google, b, "F1");
    await phone.store.saveTransaction({ ...row("p1"), amount: 99, updatedAt: "2026-01-02T00:00:00.000Z" });
    return { google, phone, tablet };
  };
  {
    const { google, phone, tablet } = await family();
    await tablet.store.saveTransaction({ ...row("p1"), amount: 55, updatedAt: "2026-01-03T00:00:00.000Z" });
    await add(tablet, "t1");
    await tablet.sync.syncNow();
    const folder = snapshots(google, "F1");
    const again = await leftWith(google, phone, stored);
    eq((await again.sync.startupCheck()).kind, "review", `${what}, the folder ahead: the start asks`);
    await again.sync.syncNow();
    ok(/Pull latest/.test(again.sync.getStatus().message ?? ""), "Sync now doesn't say there is nothing to send");
    eq(snapshots(google, "F1"), folder, "…and sends nothing over what it hasn't read");
    const remote = await again.sync.checkRemote();
    eq(remote!.hasLocalChanges, true, "the review warns of changes that haven't been sent, and offers the merge");
    eq(`${rows(again)} ${amount(again, "p1")}`, "p1 99", "nothing has been replaced");
    const preview = await again.sync.previewMerge(remote!.doc, remote!.fileId);
    const [asked] = preview.plan.conflicts;
    eq(preview.plan.conflicts.length, 1, "the merge asks about the record both changed");
    await again.sync.commitMerge(preview, { [conflictKey(asked!)]: "mine" });
    await again.sync.syncNow();
    await reviewAndReplace(tablet);
    eq(`${rows(again)} ${amount(again, "p1")} | ${rows(tablet)} ${amount(tablet, "p1")}`, "p1,t1 99 | p1,t1 99", "keeping this device's, both end with it and the tablet's new record");
    const settled = await openAgain(google, again);
    eq(`${(await settled.sync.startupCheck()).kind} ${settled.store.getState().dirty}`, "up-to-date false", "and the next start has nothing to ask or send");
  }
  {
    // Alone, with its own older snapshot in the folder: that must not undo the change.
    const { google, phone } = await family();
    const again = await leftWith(google, phone, stored);
    eq((await again.sync.startupCheck()).kind, "review", `${what}, only its own older snapshot in the folder: the start asks`);
    eq((await again.sync.checkRemote())!.hasLocalChanges, true, "…and the review warns");
    eq(amount(again, "p1"), 99, "…with nothing replaced");
  }
  {
    const { google, phone, tablet } = await family();
    google.folders.get("F1")!.files = google.files("F1").filter((f) => !google.files("F1", "portfolio").includes(f));
    const again = await leftWith(google, phone, stored);
    eq((await again.sync.startupCheck()).kind, "up-to-date", `${what}, an empty folder: nothing to review`);
    await again.sync.syncNow();
    eq(again.store.getState().dirty, false, "Sync now sends");
    eq(`${(await tablet.sync.checkRemote())!.doc.data.transactions?.map((t) => (t as Transaction).amount)}`, "99", "…and the tablet gets the change");
  }
  {
    const { google, phone } = await family();
    google.trouble = { kind: "offline" };
    const again = await leftWith(google, phone, stored);
    eq((await again.sync.startupCheck()).kind, "unavailable", `${what}, the folder out of reach: the start says so`);
    await failure(() => again.sync.syncNow());
    eq(`${again.store.getState().dirty} ${amount(again, "p1")}`, "true 99", "the change is still there, still to be sent");
    google.trouble = null;
  }
}
{
  // A fraction can be compared, so the device's own snapshot is known as its own: no question.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  await phone.store.saveTransaction({ ...row("p1"), amount: 99 });
  const again = await leftWith(google, phone, { localVersion: 8.5, lastSyncedVersion: 8.5 });
  eq((await again.sync.startupCheck()).kind, "up-to-date", "a fraction, with only its own older snapshot: nothing to review");
  await again.sync.syncNow();
  eq(`${google.files("F1", "portfolio").at(-1)!.appProperties.version} ${again.store.getState().dirty}`, "9 false", "Sync now sends the change, above the 8.5 an older version counts by");
}

/** What an older version sends from a device that lost count: the tablet's last snapshot, as saved
 *  under `label`. */
async function savedLost(google: FakeGoogle, d: Device, label: string): Promise<void> {
  const lost = Number(label);
  await rewrite(google, "F1", d, (doc) => ({ ...doc, version: lost, incorporated: { watermark: lost, seen: [] } }), { version: label });
}

section("[google/unusable] a device that lost count costs the healthy ones nothing, and is made right when it updates");
for (const label of ["NaN", "1e+300", "Infinity", "9007199254740992"]) {
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1", "p2", "p3"]); // at 5
  const tablet = await connected(google, b, "F1");
  const laptop = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await savedLost(google, tablet, label);

  // The healthy two go on as if the tablet's weren't there, as v1.1.0 does.
  eq(`${(await phone.sync.startupCheck()).kind} ${phone.store.getState().version}`, "up-to-date 5", `${label}: the phone keeps its own count`);
  await add(laptop, "l1");
  await laptop.sync.syncNow();
  eq(`${(await phone.sync.startupCheck()).kind} ${rows(phone)}`, "applied l1,p1,p2,p3", "…and gets what the laptop sends after it");
  await add(phone, "p4");
  await phone.sync.syncNow();
  eq(`${(await laptop.sync.startupCheck()).kind} ${rows(laptop)}`, "applied l1,p1,p2,p3,p4", "…and the laptop what the phone sends");

  // The tablet updates: it is asked about what it hasn't read, and sends what it has.
  const updated = await leftWith(google, tablet, { localVersion: Number(label), lastSyncedVersion: Number(label) });
  eq((await updated.sync.startupCheck()).kind, "review", "updated, the tablet is asked to review");
  for (let i = 0; i < 3 && updated.store.getState().dirty; i++) await reviewAndMerge(updated);
  eq(`${(await phone.sync.startupCheck()).kind} ${rows(phone)}`, "applied l1,p1,p2,p3,p4,t1", "once it has synced, the phone gets its record");
  eq(`${(await laptop.sync.startupCheck()).kind} ${rows(laptop)}`, "applied l1,p1,p2,p3,p4,t1", "…and so does the laptop");
  eq(rows(updated), "l1,p1,p2,p3,p4,t1", "…and the tablet has theirs");
}

section("[google/unusable] a folder that holds only the snapshots of devices that lost count can be joined");
for (const label of ["NaN", "1e+300"]) {
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const tablet = await connected(google, b, "F1", ["t1"]);
  await tablet.store.deleteTransaction("t1"); // so that only the tablet's own file has what comes next
  await tablet.sync.syncNow();
  const laptop = await connected(google, b, "F1", ["l1"]);
  await add(tablet, "t2");
  await failure(() => tablet.sync.syncNow());
  await rewrite(google, "F1", tablet, withRows(() => [row("t2")]));
  await savedLost(google, tablet, label);
  await savedLost(google, laptop, label); // each says that it has read everything
  const phone = await connected(google, b, "F1");
  for (let i = 0; i < 2 && rows(phone) !== "l1,t2"; i++) await reviewAndMerge(phone);
  eq(rows(phone), "l1,t2", `${label}: a new device ends up with the records of both`);
  await add(phone, "p1");
  await phone.sync.syncNow();
  const updated = await leftWith(google, tablet, { localVersion: Number(label), lastSyncedVersion: Number(label) });
  await updated.sync.startupCheck();
  for (let i = 0; i < 4 && updated.store.getState().dirty; i++) await reviewAndMerge(updated);
  eq(rows(updated), "l1,p1,t2", "…and the tablet, once updated, with the new device's");
}

section("[google/unusable] a repaired device counts on from above every number another device may remember");
{
  // The phone's number was 5 and the tablet has read that. The phone lost count and saved over its
  // own file, so the 5 is nowhere in the folder. Had it started again at 1, the tablet would take
  // what it sends for read, and send its own over it.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1", "p2", "p3"]);
  const tablet = await connected(google, b, "F1");
  await savedLost(google, phone, "NaN");
  const updated = await leftWith(google, phone, { localVersion: NaN, lastSyncedVersion: NaN });
  await add(updated, "p4");
  await reviewAndMerge(updated);
  eq(updated.store.getState().dirty, false, "(updated, the phone has synced)");
  eq(`${(await tablet.sync.startupCheck()).kind} ${rows(tablet)}`, "applied p1,p2,p3,p4", "the tablet gets what the phone sent");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  eq(`${(await updated.sync.startupCheck()).kind} ${rows(updated)}`, "applied p1,p2,p3,p4,t1", "…and what the tablet sends holds it");
}

section("[google/unusable] a snapshot noted as read under an odd number doesn't keep a device from syncing");
for (const [label, left] of [["8.5", { localVersion: 9.5, lastSyncedVersion: 8.5 }], ["1e+300", { localVersion: 1e300, lastSyncedVersion: 1e300 }]] as const) {
  // The phone read the tablet's snapshot on v1.1.0, which noted the number as it was.
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  await savedLost(google, tablet, label);
  const file = google.files("F1", "portfolio").at(-1)!;
  await add(phone, "p2");
  const updated = await leftWith(google, phone, { ...left, seenSnapshots: [`${file.id}@${label}`] });
  for (let i = 0; i < 2 && updated.store.getState().dirty; i++) await reviewAndMerge(updated); // its own older one too, where its number is lost
  eq(`${rows(updated)} ${updated.store.getState().dirty}`, "p1,p2,t1 false", `${label}: once reviewed, the phone sends its own`);
  eq((await updated.sync.startupCheck()).kind, "up-to-date", "…and isn't asked again");
  const [row] = await updated.database.collection<{ id: string; lastSyncedVersion: number }>("settings").getAll();
  ok(Number.isInteger(row!.lastSyncedVersion), "…and what it stores is a whole number");
}

section("[google/unusable] a number for an id, which v1.1.0 restored, goes through a merge, an import and a backup");
for (const name of ["people", "accounts", "categories", "holdings"] as const) {
  const id = <T extends string>(collection: string, text: T): T => (collection === name ? 5 : text) as T;
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["x1"]);
  const { doc } = await phone.sync.previewBackup(new TextEncoder().encode(JSON.stringify({
    format: "pfdb-plain-v1",
    data: {
      schemaVersion: 3,
      version: 7,
      data: {
        people: [{ id: id("people", "p1"), name: "Ravi" }],
        accounts: [{ id: id("accounts", "A1"), name: "Bank", type: "bank", currency: "INR", personId: id("people", "p1") }],
        categories: [{ id: id("categories", "c1"), name: "Food" }],
        transactions: [{ ...row("t1"), accountId: id("accounts", "A1"), personId: id("people", "p1"), categoryId: id("categories", "c1") }],
        holdings: [{ id: id("holdings", "h1"), name: "Fund", ticker: "FUND", assetClass: "equity", currency: "INR", incomeMode: "payout", personId: id("people", "p1"), accountId: id("accounts", "A1") }],
        holdingEvents: [{ id: "e1", holdingId: id("holdings", "h1"), type: "buy", date: "2026-01-05", units: 2, price: 10 }],
      },
    },
  })));
  await phone.store.applyDocument(doc, { dirty: true, recordRemoved: true });
  await phone.sync.syncNow();
  const tablet = await connected(google, b, "F1");
  const all = (d: Device): string => {
    const s = d.store.getState();
    return JSON.stringify([s.people, s.accounts, s.categories, s.holdings, s.holdingEvents, s.transactions].map((list) => [...list].map((r) => [r.id, "name" in r ? r.name : "", "accountId" in r ? r.accountId : "", "categoryId" in r ? r.categoryId : ""].map((v) => JSON.stringify(v)).join(":")).sort()));
  };
  eq(all(tablet), all(phone), `${name}: another device joins with the same records`);

  // Both change things, the tablet the record with the number, and the phone merges.
  await phone.store.saveTransaction({ ...phone.store.getState().transactions[0]!, amount: 7, updatedAt: new Date().toISOString() });
  const was = tablet.store.getState();
  if (name === "people") await tablet.store.savePerson({ ...was.people[0]!, name: "Renamed" });
  if (name === "accounts") await tablet.store.saveAccount({ ...was.accounts[0]!, name: "Renamed" });
  if (name === "categories") await tablet.store.saveCategory({ ...was.categories[0]!, name: "Renamed" });
  if (name === "holdings") await tablet.store.saveHolding({ ...was.holdings[0]!, name: "Renamed" });
  await tablet.sync.syncNow();
  const remote = await phone.sync.checkRemote();
  const preview = await phone.sync.previewMerge(remote!.doc, remote!.fileId);
  await phone.sync.commitMerge(preview, Object.fromEntries(preview.plan.conflicts.map((c) => [conflictKey(c), c.collection === name ? "theirs" : "mine"])));
  await phone.sync.syncNow();
  eq(`${phone.store.getState()[name].map((r) => `${JSON.stringify(r.id)} ${r.name}`).join()} ${amount(phone, "t1")}`, "5 Renamed 7", "a merge keeps the record one record, with both changes");
  await reviewAndReplace(tablet);
  eq(all(tablet), all(phone), "…and both devices agree");

  // An import into that account, and its undo.
  const before = all(phone);
  const s = phone.store.getState();
  const plan = planImport([{ action: "buy", symbol: "FUND", date: "2026-02-01", units: 1, price: 12, currency: "INR" }], {
    targetAccountId: s.accounts[0]!.id, targetPersonId: s.people[0]!.id, defaultAssetClass: "equity", defaultCurrency: "INR", holdings: s.holdings, events: s.holdingEvents, asOf: "2026-12-23", mineChoices: { [s.holdings[0]!.id]: "add" },
  });
  const { batch } = await phone.store.applyImport(plan, { label: "trades.csv" });
  eq(phone.store.getState().holdingEvents.length, 2, "an import adds its trade");
  await phone.store.undoImportBatch(batch!.id);
  eq(all(phone), before, "…and its undo takes it back");

  const fresh = await device(google);
  const restored = await fresh.sync.previewBackup(await phone.sync.exportBackup(), PASSWORD);
  await fresh.store.applyDocument(restored.doc, { dirty: true });
  eq(all(fresh), before, "its backup opens on another device with the same records");
}

section("[google/unusable] a device on an older version that counts in fractions: each snapshot is seen once");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1", "p2", "p3"]); // at 5
  const tablet = await connected(google, b, "F1");
  await add(tablet, "t1");
  await tablet.sync.syncNow();
  for (const [version, ids] of [["5.5", ["t1"]], ["6.5", ["t1", "t2"]], ["7.5", ["t1", "t2", "t3"]]] as const) {
    await rewrite(google, "F1", tablet, (doc) => ({ ...withRows((all) => [...all.filter((t) => !t.id.startsWith("t")), ...ids.map(row)])(doc), version: Number(version), incorporated: undefined }), { version });
    const again = await openAgain(google, phone);
    eq(`${(await again.sync.startupCheck()).kind} ${rows(again)}`, `applied p1,p2,p3,${ids.join()}`, `at ${version}: loaded`);
    eq((await (await openAgain(google, phone)).sync.startupCheck()).kind, "up-to-date", "…and not again");
  }
  const again = await openAgain(google, phone);
  await add(again, "p4");
  await again.sync.syncNow();
  eq(google.files("F1", "portfolio").filter((f) => Number(f.appProperties.version) > 7.5).length, 1, "what the phone sends next is above the fraction, so the older version sees it");
}

section("[google/full] a Drive with no room left: the app says so, and waits longer from one try to the next (BUG-139)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const status = (): string => `${phone.sync.getStatus().phase}: ${phone.sync.getStatus().message}`;
  const FULL = /^error: Your Google Drive is full.*Your changes are saved on this device.*Free some space.*Sync now/;

  /** Sync, with the app's own try after a failure switched on: how long it waits, in seconds. */
  let tryAgain = (): void => {};
  delete (phone.sync as unknown as { scheduleRetry?: unknown }).scheduleRetry;
  const wait = async (work: () => Promise<unknown>): Promise<number | null> => {
    const real = globalThis.setTimeout;
    let seconds: number | null = null;
    globalThis.setTimeout = ((fn: () => void, ms = 0, ...rest: unknown[]) => {
      if (ms < 30_000) return real(fn, ms, ...rest);
      if (ms <= 3600_000) [tryAgain, seconds] = [fn, ms / 1000]; // (the save after an edit is set further off than that here)
      return real(() => {}, 0);
    }) as typeof setTimeout;
    try {
      await work().catch(() => {});
    } finally {
      globalThis.setTimeout = real;
    }
    return seconds;
  };

  await add(phone, "p2");
  google.trouble = { kind: "full" };
  const mark = google.requests.length;
  const waits = [await wait(() => phone.sync.syncNow())];
  ok(FULL.test(status()), `it says what is the matter, that nothing is lost, and what helps: ${status()}`);
  const perTry = google.requests.length - mark;
  // What the timer runs, as it would when the wait is over.
  for (let i = 0; i < 6; i++) waits.push(await wait(async () => (tryAgain(), await phone.sync.syncNow())));
  eq(waits.join(","), "30,60,120,240,300,300,300", "it waits 30 s, then twice as long each time, up to 5 minutes");
  eq(google.requests.length - mark, 7 * perTry, "every try asks the same few things, and there is one upload in each");
  eq(rows(phone), "p1,p2", "both entries are still here");

  // Something else goes wrong in between: that is said, and tried again as soon as ever.
  google.trouble = { kind: "rate-limit" };
  eq(await wait(() => phone.sync.syncNow()), 30, "asked too often, which is a 403 as well: 30 s");
  ok(/^error: Couldn't sync just now/.test(status()), "…and not called full");
  google.trouble = { kind: "full" };
  eq(await wait(() => phone.sync.syncNow()), 30, "full again: from 30 s on");
  eq(await wait(() => phone.sync.syncNow()), 60, "…and longer");

  // There is room again, and the person taps Sync now.
  google.trouble = null;
  eq(await wait(() => phone.sync.syncNow()), null, "room again: sent at once when asked to");
  eq(`${phone.sync.getStatus().phase} ${await holds(google, b, "F1")}`, "ready p1,p2", "…and all of it arrived");
  await add(phone, "p3");
  google.trouble = { kind: "full" };
  eq(await wait(() => phone.sync.syncNow()), 30, "full another time: from 30 s on, and this time the file sent before is replaced");
  ok(FULL.test(status()), "…which says the same");
  google.trouble = null;
  await phone.sync.syncNow();

  // Tapped in Settings, the button shows the failure itself.
  await add(phone, "p4");
  google.trouble = { kind: "full" };
  const said = humanError(await failure(() => phone.sync.syncNow()));
  ok(FULL.test(`error: ${said}`), `under Sync now: ${said}`);

  // A new folder: the password's file is the first to go up, and small. It has no room either.
  google.folder("F2", "New", b);
  const tablet = await device(google);
  tablet.window.signsIn(b);
  tablet.picker.picks("F2");
  await tablet.sync.connectFolder(API_KEY);
  await tablet.sync.setupVault(PASSWORD);
  await add(tablet, "t1");
  await tablet.sync.syncNow().catch(() => {});
  ok(FULL.test(`${tablet.sync.getStatus().phase}: ${tablet.sync.getStatus().message}`), "a new folder, where the password's file is the first to go up: the same");
  eq(`${google.files("F2").length} ${rows(tablet)}`, "0 t1", "…nothing arrived, and the entry is here");
  google.trouble = null;
}

section("[google/full] only Drive's own word for it means full (BUG-139)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  const answer = async (status: number, body: string): Promise<Error | null> => {
    globalThis.fetch = async () => new Response(body, { status });
    const drive = new DriveSyncProvider({ getToken: async () => google.token(b), invalidate: () => {} }, "F1");
    const meta = { name: "x", version: 1, author: "", deviceId: "d", savedAt: "", schemaVersion: 1 };
    const all = [() => drive.create(meta, new Uint8Array()), () => drive.update("f", meta, new Uint8Array()), () => drive.putKeyring(1, "k", new Uint8Array())];
    const failed: (Error | null)[] = [];
    for (const send of all) failed.push(await failure(send));
    eq(new Set(failed.map((e) => e instanceof DriveFullError)).size, 1, `(${status} ${body.slice(0, 60)}: a new file, a changed one and a password's file agree)`);
    return failed[0]!;
  };
  const refused = (reason: unknown): string => JSON.stringify({ error: { code: 403, errors: [{ reason }] } });
  ok((await answer(403, refused("storageQuotaExceeded"))) instanceof DriveFullError, "no room");
  for (const [status, body] of [[403, refused("userRateLimitExceeded")], [403, refused("dailyLimitExceeded")], [403, refused(7)], [403, "<html>storageQuotaExceeded</html>"], [403, ""], [403, "null"], [403, '{"error":{"errors":[]}}'], [429, refused("rateLimitExceeded")], [500, refused("storageQuotaExceeded")]] as const) {
    const e = await answer(status, body);
    ok(e !== null && !(e instanceof DriveFullError) && e.message.includes(String(status)), `${status} ${body.slice(0, 60)}: a failure, not a full Drive`);
  }
  globalThis.fetch = google.fetch;
}

section("[google/unsent] \"Synced\" only once what was typed here has arrived (BUG-141)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const label = (d: Device): string => syncSituation(d.sync.getStatus(), { unsent: d.store.getState().dirty, formatTime: () => "now" }).pill.label;

  // Data typed before Drive was ever connected.
  const phone = await device(google);
  await add(phone, "p1");
  phone.window.signsIn(b);
  phone.picker.picks("F1");
  await phone.sync.connectFolder(API_KEY);
  await phone.sync.setupVault(PASSWORD);
  await phone.sync.startupCheck();
  eq(`${label(phone)} ${google.files("F1", "portfolio").length}`, "Not sent yet 0", "just connected, with nothing in the folder yet");
  await phone.sync.syncNow();
  eq(label(phone), "Synced \u00B7 now", "after the first upload");

  await add(phone, "p2");
  eq(label(phone), "Not sent yet", "an entry was added");
  const second = await openAgain(google, phone);
  await second.sync.startupCheck();
  eq(label(second), "Not sent yet", "a second tab, opened now, says so too");
  const upload = google.holdNext(/ \/upload/);
  const sending = phone.sync.syncNow();
  await upload.reached;
  eq(label(phone), "Syncing…", "on its way");
  await add(phone, "p3");
  upload.release();
  await sending;
  eq(label(phone), "Not sent yet", "the first one arrived, another was added meanwhile");
  await phone.sync.syncNow();
  eq(label(phone), "Synced \u00B7 now", "all of it arrived");
  await second.sync.syncNow();
  eq(`${label(second)} ${rows(second)}`, "Synced \u00B7 now p1,p2,p3", "and the second tab takes that in when its own turn to send comes");

  google.trouble = { kind: "offline" };
  await add(phone, "p4");
  await phone.sync.syncNow().catch(() => {});
  eq(label(phone), "Sync error", "no connection: said as before");
  google.trouble = null;
  await phone.sync.syncNow();
  eq(label(phone), "Synced \u00B7 now", "…and it arrived after all");

  // A device that only reads: what it loads isn't something it has to send.
  const tablet = await connected(google, b, "F1");
  eq(`${label(tablet)} ${rows(tablet)}`, "Synced \u00B7 now p1,p2,p3,p4", "another device, up to date by loading");
}

section("[google/bin] a folder in Drive's bin: the app says so and sends nothing into it (BUG-143)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const tablet = await connected(google, b, "F1");
  const said = (d: Device): string => {
    const { pill, notices } = syncSituation(d.sync.getStatus(), { unsent: d.store.getState().dirty });
    return [pill.label, ...notices.filter((n) => n.key !== "applied").map((n) => n.text)].join(" | ");
  };
  const BIN = "The folder is in Google Drive's bin. Take it out to go on syncing. Your changes are saved on this device.";
  /** What Drive was asked while `work` ran, without the look for a note that a device has moved. */
  const asked = async (work: () => Promise<unknown>): Promise<string> => {
    const mark = google.requests.length;
    await work().catch(() => {});
    await settle();
    return google.requestsBy(b, mark).map((r) => r.replace(`${b.email}: `, "")).join(", ");
  };
  const files = google.files("F1").length;

  google.bin("F1");
  await add(phone, "p2");
  eq(await asked(() => phone.sync.syncNow()), "GET /files in F1, GET /files/F1", "a sync lists the folder, finds nothing, and asks about the folder itself");
  eq(said(phone), `Sync error | ${BIN}`, "…and says what to do");
  eq(`${google.files("F1").length - files} ${phone.store.getState().dirty} ${rows(phone)}`, "0 true p1,p2", "nothing was sent, and the entry is here, still to be sent");
  eq(humanError(await failure(() => phone.sync.syncNow())), BIN, "Sync now, tapped in Settings, says it too");
  eq(await asked(() => tablet.sync.startupCheck()), "GET /files in F1, GET /files/F1", "another device opens the app: the same two questions");
  eq(said(tablet), `Check failed | ${BIN}`, "…and the same answer, though it has nothing to send");
  const again = await openAgain(google, phone);
  await again.sync.startupCheck();
  eq(said(again), `Check failed | ${BIN}`, "the phone, opened again");
  eq(humanError(await failure(() => tablet.sync.checkRemote())), BIN, "Pull latest says it");
  const leaving = await phone.sync.readyToLeave();
  eq(leaving.ok ? "ok" : leaving.why, BIN, "so does a change of account, which has to save here first");

  // Out of the bin again, after both worked apart.
  await add(tablet, "t1");
  google.bin("F1", false);
  await phone.sync.syncNow();
  eq(said(phone).startsWith("Synced"), true, "taken out: the phone's next sync goes through");
  await tablet.sync.startupCheck();
  await reviewAndMerge(tablet);
  await tablet.sync.syncNow();
  await phone.sync.startupCheck();
  eq(`${rows(phone)} ${rows(tablet)} ${said(tablet).startsWith("Synced")}`, "p1,p2,t1 p1,p2,t1 true", "…and nothing of either is lost");

  // It goes into the bin while a file is on its way there.
  await add(phone, "p3");
  const upload = google.holdNext(/ \/upload/);
  const sending = phone.sync.syncNow().catch(() => {});
  await upload.reached;
  google.bin("F1");
  upload.release();
  await sending;
  eq(`${said(phone)} ${phone.store.getState().dirty}`, `Sync error | ${BIN} true`, "binned during the upload: what was sent doesn't count as sent");
  google.bin("F1", false);
  await phone.sync.syncNow();
  eq(await holds(google, b, "F1"), "p1,p2,p3,t1", "…and arrives after all");
}

section("[google/bin] no password is made or changed for a folder in the bin (BUG-143)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  const phone = await connected(google, b, "F1", ["p1"]);
  const files = google.files("F1").length;
  google.bin("F1");
  // Not what a sync says there ("Your changes are saved on this device"): the new password isn't.
  const refused = /^The folder is in Google Drive's bin, so the password wasn't saved\. Take the folder out, then set the password again\.$/;
  ok(refused.test(text(await failure(() => phone.sync.changePassword("a new password")))), "a new password is refused: no other device would ever see it");
  await phone.sync.lock();
  ok(refused.test(text(await failure(() => phone.sync.resetPassword("a new password")))), "a forgotten one isn't reset either: that would start the folder afresh");
  await phone.sync.unlock(PASSWORD);
  eq(phone.sync.getStatus().phase, "ready", "the password on record opens the device as it does without a connection");
  // A device that let go of its key (the folder's password was changed elsewhere).
  await phone.store.saveSettings({ vaultKeyring: undefined });
  const bare = await openAgain(google, phone);
  ok(refused.test(text(await failure(() => bare.sync.setupVault("a new password")))), "nor is one made where the folder's own can't be seen");
  eq(google.files("F1").length - files, 0, "nothing went into the bin");
  google.bin("F1", false);
  await bare.sync.setupVault(PASSWORD);
  await add(bare, "p2");
  await bare.sync.syncNow();
  eq(await holds(google, b, "F1"), "p1,p2", "out of the bin, the folder's password works as before");
}

section("[google/bin] Drive is asked about the folder only when it looks empty and shouldn't be (BUG-143)");
{
  const google = pretendGoogle();
  const b = google.account("b@example.com");
  google.folder("F1", "Family", b);
  google.folder("F2", "New", b);
  const about = (mark: number): number => google.requestsBy(b, mark).filter((r) => /GET \/files\/F\d$/.test(r)).length;
  let mark = google.requests.length;
  const phone = await connected(google, b, "F1", ["p1"]);
  eq(about(mark), 0, "a new folder is empty, and nothing is asked");
  await add(phone, "p2");
  mark = google.requests.length;
  await phone.sync.syncNow();
  await settle();
  eq(google.requestsBy(b, mark).length, 5, "a sync of one entry takes 5 requests, as before");
  await (await openAgain(google, phone)).sync.startupCheck();
  eq(about(mark), 0, "and nothing about the folder, when the app opens neither");

  // Somebody deleted every file by hand: the folder is not in the bin, and is filled again.
  google.discard("F1", "portfolio");
  await add(phone, "p3");
  mark = google.requests.length;
  await phone.sync.syncNow();
  eq(`${about(mark)} ${await holds(google, b, "F1")}`, "1 p1,p2,p3", "an empty folder that isn't in the bin: asked once, and sent as before");

  // Drive doesn't say.
  google.discard("F1", "portfolio");
  await add(phone, "p4");
  for (const kind of ["offline", "server-error", "rate-limit"] as const) {
    google.trouble = { kind, only: /^\/files\/F1$/ };
    await phone.sync.syncNow().catch(() => {});
    eq(`${phone.sync.getStatus().message?.slice(0, 23)} ${google.files("F1", "portfolio").length}`, "Couldn't sync just now. 0", `${kind}: nothing is sent, as nobody knows where it would go`);
  }
  google.trouble = null;
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => (/\/files\/F1\?/.test(String(input)) ? new Response("{}", { status: 404 }) : real(input, init));
  await phone.sync.syncNow().catch(() => {});
  globalThis.fetch = real;
  eq(google.files("F1", "portfolio").length, 1, "Drive knows no such folder: not a folder in the bin, so it goes on as before (a real one refuses the upload)");

  // On to another folder, with the old one in the bin.
  google.bin("F1");
  mark = google.requests.length;
  phone.picker.picks("F2");
  await phone.sync.connectFolder(API_KEY);
  await phone.sync.syncNow();
  eq(`${phone.sync.getStatus().phase} ${about(mark)} ${await holds(google, b, "F2")}`, "ready 0 p1,p2,p3,p4", "another folder can be picked, and gets everything");
}

done();
