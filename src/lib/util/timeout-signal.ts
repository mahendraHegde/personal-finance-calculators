/** A signal that aborts a request after `ms`, also where AbortSignal.timeout is missing (Safari
 *  before 16): a request that hangs must never leave its caller waiting for the rest of the
 *  session. Undefined only where requests can't be aborted at all. */
export function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  if (typeof AbortController === "undefined") return undefined;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}
