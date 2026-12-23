// Live-price orchestration. Glue between the pluggable price providers
// (lib/prices) and the holding domain: resolve each holding to its provider,
// batch-fetch per provider (tolerating a provider being down), FX-convert each
// quote into the holding's currency, then hand off to the PURE buildValuations()
// to turn prices into valuation events. The store persists the result.
//
// Keeping fetch + FX here (and buildValuations pure) means the unit tests can
// drive the whole pipeline with stub providers and a fixed FxTable.

import type { FxTable } from "../../../lib/money/currency";
import { tryConvert } from "../../../lib/money/currency";
import type { PriceProvider, PriceProviderRegistry } from "../../../lib/prices/types";
import { coinGeckoProvider } from "../../../lib/prices/coingecko";
import { mfApiProvider } from "../../../lib/prices/mfapi";
import { googleFinanceProvider, type GoogleFinanceOracle } from "../../../lib/prices/googlefinance";
import { SignInRequiredError } from "../../../lib/google/drive-auth";
import { NoPriceSheetError } from "../../../lib/google/sheets-oracle";
import { buildValuations } from "../domain/prices";
import type { Holding, HoldingEvent } from "../model/types";

export interface PriceRunResult {
  valuations: HoldingEvent[];
  skipped: Array<{ holding: Holding; reason: string }>;
  /** Holdings whose value is already what the price gives: nothing to write. */
  unchanged: Holding[];
}

/** Build the price-provider registry. CoinGecko + mfapi.in are always present
 *  (keyless, CORS-direct). GOOGLEFINANCE is added only when an oracle is supplied
 *  (it needs the user's Drive/Sheets OAuth), so this stays testable and the rest
 *  of the app never depends on Google being configured. */
export function createPriceProviders(
  opts: { fetchImpl?: typeof fetch; googleFinance?: GoogleFinanceOracle } = {},
): PriceProviderRegistry {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const providers: PriceProvider[] = [coinGeckoProvider(fetchImpl), mfApiProvider(fetchImpl)];
  if (opts.googleFinance) providers.push(googleFinanceProvider(opts.googleFinance));
  return new Map(providers.map((p) => [p.id, p]));
}

/**
 * Price every live-priced holding and return the valuation events to persist
 * plus a per-holding list of what was skipped and why (surfaced in the UI).
 * Holdings with no ticker/source are left untouched (not "skipped" — they're
 * simply not configured for live pricing).
 */
export async function fetchPrices(
  holdings: Holding[],
  eventsByHolding: Map<string, HoldingEvent[]>,
  providers: PriceProviderRegistry,
  fx: FxTable,
  date: string,
): Promise<PriceRunResult> {
  const skipped: PriceRunResult["skipped"] = [];
  const priceByHolding = new Map<string, number>();

  // Group configured holdings by their resolved provider.
  const grouped = new Map<string, Holding[]>();
  for (const h of holdings) {
    if (h.archived) continue;
    if (!h.ticker?.trim() || !h.priceSource) continue; // not set up for live pricing
    if (!providers.has(h.priceSource)) {
      skipped.push({ holding: h, reason: `no price provider for "${h.priceSource}"` });
      continue;
    }
    const list = grouped.get(h.priceSource);
    if (list) list.push(h);
    else grouped.set(h.priceSource, [h]);
  }

  // Fetch each provider's batch in parallel; a provider that throws (offline /
  // source down) only costs ITS holdings, not the whole run.
  await Promise.all(
    [...grouped].map(async ([sourceId, hs]) => {
      const provider = providers.get(sourceId)!;
      let quoteByTicker: Map<string, { price: number; currency: string }>;
      try {
        const quotes = await provider.quote(hs.map((h) => ({ ticker: h.ticker!.trim() })));
        quoteByTicker = new Map(quotes.map((q) => [q.ticker, { price: q.price, currency: q.currency }]));
      } catch (e) {
        // A source that needs Google says so: "unavailable" sent the user to check a network that
        // was fine, when the fix is one tap on Reconnect.
        const reason =
          e instanceof SignInRequiredError
            ? `${provider.label} needs Google reconnected (Settings, Google Drive sync)`
            : e instanceof NoPriceSheetError
              ? `${provider.label}: ${e.message}`
              : `${provider.label} unavailable`;
        for (const h of hs) skipped.push({ holding: h, reason });
        return;
      }
      for (const h of hs) {
        const q = quoteByTicker.get(h.ticker!.trim());
        if (!q) {
          skipped.push({ holding: h, reason: "no quote returned" });
          continue;
        }
        // GOOGLEFINANCE reports no currency for some instruments — notably mutual
        // funds, whose NAV is in the fund's own currency and which NEVER return a
        // currency attribute (so waiting/refreshing can't help). When it's blank,
        // assume the holding's OWN currency: the user sets the holding currency to
        // match the security, so for MFs and domestic quotes this is correct. (A
        // genuinely foreign-quoted ticker that also returns a blank currency is
        // rare and would show an obviously-wrong value the user can catch.)
        const quoteCcy = q.currency || h.currency;
        const inHoldingCcy = tryConvert({ amount: q.price, currency: quoteCcy }, h.currency, fx);
        if (inHoldingCcy === null) {
          skipped.push({ holding: h, reason: `can't convert ${quoteCcy} → ${h.currency} (set an FX rate)` });
          continue;
        }
        priceByHolding.set(h.id, inHoldingCcy);
      }
    }),
  );

  // buildValuations applies the units checks (units not tracked / none held /
  // bad price) and emits the valuation events.
  const priced = holdings.filter((h) => priceByHolding.has(h.id));
  const built = buildValuations(priced, eventsByHolding, priceByHolding, date);
  return { valuations: built.valuations, skipped: [...skipped, ...built.skipped], unchanged: built.unchanged };
}
