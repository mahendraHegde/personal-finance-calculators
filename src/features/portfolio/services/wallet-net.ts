// Shared plumbing for the wallet readers (Solana and EVM): JSON-RPC calls, careful readers for
// fields of untrusted answers, and the number formats valuation notes use.

import { getJson, isRecord } from "../../../lib/util/http";
import type { WalletPart } from "../domain/wallets";

/** Pause between one node call and the next, for every chain's free public nodes. */
export const RPC_GAP_MS = 250;

export interface WalletTarget {
  accountId: string;
  address: string;
}

export interface ReadOptions {
  parts?: ReadonlySet<WalletPart>;
  fetchImpl?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}

/** One JSON-RPC call to a node: the answer's `result`, or undefined when it has none (an error
 *  reply, an unexpected shape). Throws when the request itself fails or times out. */
export async function rpcResult(fetchImpl: typeof fetch, url: string, method: string, params: readonly unknown[]): Promise<unknown> {
  const json = await getJson(fetchImpl, url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return isRecord(json) ? json.result : undefined;
}

export const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** A number, or a plain decimal string ("12.5", "-3", "1e-7"); anything else (hex, blanks,
 *  Infinity) is null. */
export const finite = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
export const positive = (v: unknown): number | null => {
  const n = finite(v);
  return n !== null && n > 0 ? n : null;
};

/** A raw whole-number amount as digits: a digit string, or a whole number sent as a number. */
export const rawDigits = (v: unknown): string | null =>
  typeof v === "string" && /^\d+$/.test(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : null;

/** A raw amount ("1732039651727") in whole units, by the token's decimals. */
export const units = (raw: unknown, decimals: unknown): number | null => {
  const d = finite(decimals);
  const digits = rawDigits(raw);
  if (digits === null || d === null || !Number.isInteger(d) || d < 0 || d > 36) return null;
  return Number(digits) / 10 ** d;
};

export const fmtUnits = (n: number): string => n.toLocaleString("en-US", { maximumFractionDigits: n >= 1 ? 4 : 8 });
/** A price or a value in a note: finer than cents for prices under $1 (a written value is always
 *  to the cent, see domain/wallets). */
export const fmtUsd = (n: number): string => `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 1 ? 2 : 6 })}`;
