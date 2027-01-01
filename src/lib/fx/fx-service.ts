// Live FX rates from a free, no-key endpoint (open.er-api.com), anchored to USD.
// Parsing is split out as a pure function so it's unit-testable without network.
// Rates are cached by the store; manual overrides let the user pin a rate.

import type { CurrencyCode, FxTable } from "../money/currency";

export const FX_ENDPOINT = "https://open.er-api.com/v6/latest/USD";

interface ErApiResponse {
  result?: string;
  base_code?: string;
  rates?: Record<string, unknown>;
  time_last_update_unix?: unknown;
}

/** Rates and, when the service says so, the time it made them (in seconds): on a device whose date is
 *  behind they are from after its own time (BUG-136). */
export type FetchedRates = FxTable & { madeAt?: number };

/** A rate that can be counted with: a finite number above 0. */
export const isRate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

const UNUSABLE = "The exchange rate service sent an answer the app can't use, so the rates stay as they were. Try again later.";

/** Pure: turn an open.er-api.com payload into a USD-anchored FxTable. A rate in it that is none is left
 *  out. The answer is refused as a whole when it has no rate at all, or isn't for one US dollar: then
 *  every rate in it is off (BUG-147). */
export function parseErApi(json: unknown): FetchedRates {
  const r = json as ErApiResponse | null;
  if (r?.result !== "success" || !r.rates) throw new Error(UNUSABLE);
  const rates: Record<string, number> = {};
  for (const [code, rate] of Object.entries(r.rates)) if (isRate(rate)) rates[code] = rate;
  if (Object.keys(rates).length === 0 || (r.base_code ?? "USD") !== "USD" || (r.rates.USD ?? 1) !== 1) throw new Error(UNUSABLE);
  const at = r.time_last_update_unix;
  return { base: "USD", rates, madeAt: typeof at === "number" && at > 0 ? at : undefined };
}

export async function fetchUsdRates(
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedRates> {
  const res = await fetchImpl(FX_ENDPOINT);
  if (!res.ok) throw new Error(`FX fetch failed: ${res.status}`);
  return parseErApi(await res.json());
}

/** Apply manual rate overrides (units of CCY per 1 base) on top of a table. */
export function withOverrides(fx: FxTable, overrides: Record<CurrencyCode, number>): FxTable {
  const rates = { ...fx.rates };
  for (const [code, rate] of Object.entries(overrides)) {
    if (isRate(rate)) rates[code] = rate;
  }
  return { base: fx.base, rates };
}
