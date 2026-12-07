// Fetching JSON from public services (exchange rates, blockchain nodes, price services), shared
// by every reader: one timeout, one way to wait, one guard for reading untrusted answers.

import { timeoutSignal } from "./timeout-signal";

/** A request that hasn't answered by then counts as failed, so a stalled connection can never
 *  hold back what comes after it. */
export const FETCH_TIMEOUT_MS = 15_000;

export const sleep = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms));

/** Did `e` come from the network rather than from an answer: the request never left (`fetch`
 *  throws a `TypeError`), or nothing came back before its time ran out? One test for both, so a
 *  request that was given up on is described like one that was dropped, not as a bad answer. */
export function isNetworkFailure(e: unknown): boolean {
  return e instanceof TypeError || (e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError"));
}

/** A plain object (not null, not a list): the first check on any field of an untrusted answer. */
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The parsed JSON body of a successful answer; throws on an HTTP error, a timeout, or a body
 *  that isn't JSON. */
export async function getJson(fetchImpl: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetchImpl(url, { ...init, signal: timeoutSignal(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}
