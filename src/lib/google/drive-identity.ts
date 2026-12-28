// Whose a Google access token is, and whether it can open a given Drive file. A token says
// nothing about its owner by itself, and someone with several Google accounts can pick the wrong
// one in Google's window: these two questions are what let the app notice before it syncs.

import { FETCH_TIMEOUT_MS, getJson, isRecord } from "../util/http";
import { timeoutSignal } from "../util/timeout-signal";

export interface GoogleAccount {
  /** Drive's permission id for the user: stays the same if the account's address changes, so
   *  accounts are compared by it. */
  id: string;
  /** The account's address: shown to the user, and used to pre-select the account at sign-in. */
  email: string;
}

/** The account picked in Google's window is not the one this device syncs with. Its message is
 *  the whole explanation, ready to show. */
export class WrongAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WrongAccountError";
  }
}

const ABOUT = "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)";
const FILES = "https://www.googleapis.com/drive/v3/files";

/** The header that makes a Google API request as `token`'s account. */
export const bearer = (token: string): { Authorization: string } => ({ Authorization: `Bearer ${token}` });

/** The account `token` belongs to. Throws when Google can't be asked or doesn't say: an account
 *  is never guessed. */
export async function accountOf(token: string, fetchImpl: typeof fetch = fetch): Promise<GoogleAccount> {
  const body = await getJson(fetchImpl, ABOUT, { headers: bearer(token) });
  const user = isRecord(body) && isRecord(body.user) ? body.user : {};
  const { permissionId: id, emailAddress: email } = user;
  if (typeof id !== "string" || id === "" || typeof email !== "string" || email === "") {
    throw new Error("Google didn't say which account this is");
  }
  return { id, email };
}

/** Why Google refused a request: its own word for it ("notFound", "userRateLimitExceeded"), ""
 *  when its error names none, and null when the answer isn't Google's error at all (a page from
 *  something in between, an empty body). */
export async function refusalReason(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json();
    if (!isRecord(body) || !isRecord(body.error)) return null;
    const first = Array.isArray(body.error.errors) ? (body.error.errors[0] as unknown) : undefined;
    return isRecord(first) && typeof first.reason === "string" ? first.reason : "";
  } catch {
    return null;
  }
}

/** The reasons with which Google says "this account may not open this file". A 403 carries many
 *  others that say nothing about the account (slow down, a daily limit, the API not being switched
 *  on for this app), and new ones appear: anything not listed here is not a refusal. */
const MAY_NOT_OPEN = new Set(["appNotAuthorizedToFile", "insufficientFilePermissions"]);

/** Can `token` open Drive file `fileId`? "no" only when Google itself says so: its own "there is
 *  no such file for this account" (404), or one of the reasons above (403). A request that
 *  failed, was limited, or was answered by anything other than Google's own error is "unknown":
 *  it must never be taken for a refusal, since "no" is what tells a person they picked the wrong
 *  account. */
export async function canOpen(token: string, fileId: string, fetchImpl: typeof fetch = fetch): Promise<"yes" | "no" | "unknown"> {
  try {
    const res = await fetchImpl(`${FILES}/${encodeURIComponent(fileId)}?fields=id`, {
      headers: bearer(token),
      signal: timeoutSignal(FETCH_TIMEOUT_MS),
    });
    if (res.ok) return "yes";
    if (res.status !== 404 && res.status !== 403) return "unknown";
    const why = await refusalReason(res);
    if (why === null) return "unknown";
    return res.status === 404 || MAY_NOT_OPEN.has(why) ? "no" : "unknown";
  } catch {
    return "unknown";
  }
}
