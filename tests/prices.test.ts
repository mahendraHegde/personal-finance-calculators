// Tests for the live-price layer: the pure source parsers (CoinGecko, mfapi.in),
// the pure buildValuations(), and the fetchPrices() orchestration driven by stub
// providers (no network) — covering FX conversion, per-provider failure
// isolation, and every skip reason.

import { coinGeckoProvider, parseCoinGecko } from "../src/lib/prices/coingecko";
import { mfApiProvider, parseMfApiLatest } from "../src/lib/prices/mfapi";
import { SignInRequiredError } from "../src/lib/google/drive-auth";
import { parseSheetQuotes } from "../src/lib/google/sheets-oracle";
import type { PriceProvider, PriceProviderRegistry } from "../src/lib/prices/types";
import { buildValuations } from "../src/features/portfolio/domain/prices";
import { createPriceProviders, fetchPrices } from "../src/features/portfolio/services/price-service";
import type { Holding, HoldingEvent } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { done, eq, near, ok, section } from "./_harness";
import {
  cusipCheckDigit,
  FISCAL_DATA_AUCTIONS,
  isinCheckDigit,
  lookupTreasuryMaturity,
  maturityFromAuctions,
  treasuryCusip,
} from "../src/features/portfolio/services/treasury-maturity";

const FX: FxTable = { base: "USD", rates: { USD: 1, INR: 80 } };

function holding(over: Partial<Holding>): Holding {
  return {
    id: over.id ?? "h1",
    name: over.name ?? "Test",
    personId: over.personId ?? "p1",
    assetClass: over.assetClass ?? "equity",
    currency: over.currency ?? "USD",
    incomeMode: over.incomeMode ?? "accumulating",
    ...over,
  };
}

function buy(holdingId: string, units: number, price: number): HoldingEvent {
  return { id: `${holdingId}-buy`, holdingId, date: "2025-01-01", type: "buy", units, price };
}

// ---------------------------------------------------------------------------
section("[coingecko] parse simple/price payload");
{
  const quotes = parseCoinGecko({ bitcoin: { usd: 65000 }, ethereum: { usd: 3200 } }, [
    "bitcoin",
    "ethereum",
  ]);
  eq(quotes.length, 2, "two quotes");
  eq(quotes[0].currency, "USD", "quoted in USD");
  near(quotes[0].price, 65000, 0, "btc price");
}

section("[coingecko] unknown / malformed ids are omitted");
{
  const quotes = parseCoinGecko({ bitcoin: { usd: 65000 }, doge: {} }, ["bitcoin", "doge", "nope"]);
  eq(quotes.length, 1, "only the valid quote survives");
  eq(quotes[0].ticker, "bitcoin", "the valid one");
}

section("[mfapi] parse latest NAV");
{
  const q = parseMfApiLatest(
    { status: "SUCCESS", data: [{ date: "27-06-2026", nav: "123.4567" }] },
    "118550",
  );
  ok(q !== null, "got a quote");
  near(q!.price, 123.4567, 0, "NAV parsed");
  eq(q!.currency, "INR", "NAV is INR");
  eq(q!.asOf, "2026-06-27", "DD-MM-YYYY → ISO");
}

section("[mfapi] missing / non-numeric NAV → null");
{
  eq(parseMfApiLatest({ data: [] }, "x"), null, "empty data");
  eq(parseMfApiLatest({ data: [{ nav: "N.A." }] }, "x"), null, "non-numeric");
  eq(parseMfApiLatest({}, "x"), null, "no data key");
}

// ---------------------------------------------------------------------------
section("[buildValuations] units × price → valuation");
{
  const h = holding({ id: "h1", currency: "USD" });
  const events = new Map([["h1", [buy("h1", 10, 100)]]]);
  const prices = new Map([["h1", 150]]);
  const { valuations, skipped } = buildValuations([h], events, prices, "2026-06-28");
  eq(skipped.length, 0, "nothing skipped");
  eq(valuations.length, 1, "one valuation");
  near(valuations[0].amount!, 1500, 0, "10 units × 150");
  eq(valuations[0].type, "valuation", "type valuation");
  eq(valuations[0].note, "auto: live price", "noted as auto");

  // Same-day re-run yields the SAME id → store.put overwrites, no duplicate.
  const again = buildValuations([h], events, prices, "2026-06-28");
  eq(again.valuations[0].id, valuations[0].id, "deterministic per-(holding,day) id");
  ok(valuations[0].id.includes("2026-06-28"), "id carries the date");
}

section("[buildValuations] skip reasons");
{
  const amountOnly = holding({ id: "amt" }); // no unit-tracked events
  const soldOut = holding({ id: "sold" });
  const bad = holding({ id: "bad" });
  const events = new Map<string, HoldingEvent[]>([
    ["amt", [{ id: "e", holdingId: "amt", date: "2025-01-01", type: "opening", amount: 1000 }]],
    [
      "sold",
      [buy("sold", 5, 100), { id: "s", holdingId: "sold", date: "2025-06-01", type: "sell", units: 5 }],
    ],
    ["bad", [buy("bad", 1, 1)]],
  ]);
  const prices = new Map([
    ["amt", 50],
    ["sold", 120],
    ["bad", -3],
  ]);
  const { valuations, skipped } = buildValuations([amountOnly, soldOut, bad], events, prices, "2026-06-28");
  eq(valuations.length, 0, "no valuations");
  const reason = (id: string) => skipped.find((s) => s.holding.id === id)?.reason ?? "";
  ok(reason("amt").includes("units not tracked"), "amount-only → units not tracked");
  ok(reason("sold").includes("no units held"), "sold out → no units held");
  ok(reason("bad").includes("bad price"), "negative price → bad price");
}

section("[prices] BUG-07: part of a holding entered without a quantity isn't priced as if it were gone");
{
  // Started by amount (1,00,000 paid, worth 1,30,000), then a buy of 10 units at 200. At a price
  // of 210, units x price would give 2,100 and drop the 1,30,000 part. It must be skipped.
  const mix = holding({ id: "mix" });
  const mixEvents: HoldingEvent[] = [
    { id: "o", holdingId: "mix", date: "2025-01-01", type: "opening", amount: 100000 },
    { id: "v", holdingId: "mix", date: "2025-06-01", type: "valuation", amount: 130000 },
    buy("mix", 10, 200),
  ];
  const run = buildValuations([mix], new Map([["mix", mixEvents]]), new Map([["mix", 210]]), "2026-06-28");
  eq(run.valuations.length, 0, "no value written");
  ok(run.skipped[0]?.reason.includes("has no quantity") === true, `skipped, saying why: "${run.skipped[0]?.reason}"`);
  // Once the quantity held is set (the opening carries 500 units), it is priced on all of it.
  const fixed = [{ ...mixEvents[0], units: 500 }, mixEvents[1], mixEvents[2]];
  const after = buildValuations([mix], new Map([["mix", fixed]]), new Map([["mix", 210]]), "2026-06-28");
  eq(after.valuations[0]?.amount, 510 * 210, "with the quantity set: (500 + 10) x 210 = 1,07,100");
  // A buy with no amount and no units adds nothing to skip on.
  const empty = [...fixed, { id: "z", holdingId: "mix", date: "2025-07-01", type: "buy" as const }];
  eq(buildValuations([mix], new Map([["mix", empty]]), new Map([["mix", 210]]), "2026-06-28").valuations.length, 1, "an empty buy doesn't block it");
  // A sale by amount only, next to unit buys: 10 x 210 would ignore what was sold.
  const sold = holding({ id: "sold" });
  const soldEvents: HoldingEvent[] = [buy("sold", 10, 200), { id: "s", holdingId: "sold", date: "2025-08-01", type: "sell", amount: 1000 }];
  const soldRun = buildValuations([sold], new Map([["sold", soldEvents]]), new Map([["sold", 210]]), "2026-06-28");
  eq(`${soldRun.valuations.length}|${soldRun.skipped[0]?.reason.includes("sale") === true}`, "0|true", "a sale with no quantity is skipped too, and named");
  const soldFixed = [soldEvents[0], { ...soldEvents[1], units: 5 }];
  eq(buildValuations([sold], new Map([["sold", soldFixed]]), new Map([["sold", 210]]), "2026-06-28").valuations[0]?.amount, 5 * 210, "with its quantity: (10 - 5) x 210");
}

// ---------------------------------------------------------------------------
// Stub providers for the orchestration tests.
function stubProvider(id: string, table: Record<string, { price: number; currency: string }>): PriceProvider {
  return {
    id,
    label: id,
    async quote(queries) {
      return queries
        .map((q) => {
          const hit = table[q.ticker];
          return hit ? { ticker: q.ticker, price: hit.price, currency: hit.currency } : null;
        })
        .filter((q): q is NonNullable<typeof q> => q !== null);
    },
  };
}
function throwingProvider(id: string): PriceProvider {
  return {
    id,
    label: id,
    async quote() {
      throw new Error("source down");
    },
  };
}

section("[fetchPrices] groups by provider, FX-converts into holding currency");
{
  const btc = holding({ id: "btc", currency: "INR", assetClass: "crypto", ticker: "bitcoin", priceSource: "coingecko" });
  const fund = holding({ id: "fund", currency: "INR", assetClass: "debt", ticker: "118550", priceSource: "mfapi" });
  const events = new Map([
    ["btc", [buy("btc", 2, 1000000)]],
    ["fund", [buy("fund", 100, 120)]],
  ]);
  const providers: PriceProviderRegistry = new Map([
    ["coingecko", stubProvider("coingecko", { bitcoin: { price: 65000, currency: "USD" } })],
    ["mfapi", stubProvider("mfapi", { "118550": { price: 130, currency: "INR" } })],
  ]);
  const { valuations, skipped } = await fetchPrices([btc, fund], events, providers, FX, "2026-06-28");
  eq(skipped.length, 0, "nothing skipped");
  eq(valuations.length, 2, "two valuations");
  const byHolding = new Map(valuations.map((v) => [v.holdingId, v.amount!]));
  // BTC quoted in USD (65000) → INR at 80 = 5,200,000 × 2 units = 10,400,000.
  near(byHolding.get("btc")!, 10_400_000, 0, "crypto USD→INR then × units");
  // Fund quoted in INR (130) × 100 units = 13,000.
  near(byHolding.get("fund")!, 13_000, 0, "MF INR × units");
}

section("[fetchPrices] untracked source, missing quote, provider down, no ticker");
{
  const unknownSrc = holding({ id: "u", ticker: "X", priceSource: "googlefinance" }); // no provider registered
  const noQuote = holding({ id: "nq", ticker: "missing", priceSource: "coingecko" });
  const down = holding({ id: "d", ticker: "bitcoin", priceSource: "mfapi" });
  const noTicker = holding({ id: "nt", priceSource: "coingecko" }); // ticker absent
  const events = new Map([
    ["nq", [buy("nq", 1, 1)]],
    ["d", [buy("d", 1, 1)]],
  ]);
  const providers: PriceProviderRegistry = new Map([
    ["coingecko", stubProvider("coingecko", {})], // returns nothing
    ["mfapi", throwingProvider("mfapi")],
  ]);
  const { valuations, skipped } = await fetchPrices(
    [unknownSrc, noQuote, down, noTicker],
    events,
    providers,
    FX,
    "2026-06-28",
  );
  eq(valuations.length, 0, "no valuations");
  const reason = (id: string) => skipped.find((s) => s.holding.id === id)?.reason ?? "";
  ok(reason("u").includes("no price provider"), "unknown source skipped");
  ok(reason("nq").includes("no quote"), "missing quote skipped");
  ok(reason("d").length > 0, "provider-down holding skipped");
  eq(skipped.find((s) => s.holding.id === "nt"), undefined, "no-ticker holding is left untouched (not skipped)");
}

section("[fetchPrices] unconvertible quote currency → skipped with hint");
{
  // Quote in GBP, but the FxTable has no GBP rate → can't convert.
  const h = holding({ id: "g", currency: "USD", ticker: "x", priceSource: "coingecko" });
  const events = new Map([["g", [buy("g", 1, 1)]]]);
  const providers: PriceProviderRegistry = new Map([
    ["coingecko", stubProvider("coingecko", { x: { price: 10, currency: "GBP" } })],
  ]);
  const { valuations, skipped } = await fetchPrices([h], events, providers, FX, "2026-06-28");
  eq(valuations.length, 0, "not priced");
  ok(skipped[0]?.reason.includes("convert"), "skip reason mentions conversion");
}

section("[fetchPrices] blank quote currency → assume the holding's own currency (mutual funds)");
{
  // GOOGLEFINANCE returns NO currency for some instruments — notably mutual funds,
  // whose NAV is in the fund's own currency (which the user sets as the holding
  // currency). Assume it rather than skip; skipping left MFs permanently unpriced.
  const h = holding({ id: "mf", currency: "INR", ticker: "MUTF_IN:X", priceSource: "googlefinance" });
  const events = new Map([["mf", [buy("mf", 10, 50)]]]);
  const providers: PriceProviderRegistry = new Map([
    ["googlefinance", stubProvider("googlefinance", { "MUTF_IN:X": { price: 54.56, currency: "" } })],
  ]);
  const { valuations, skipped } = await fetchPrices([h], events, providers, FX, "2026-06-28");
  eq(skipped.length, 0, "blank currency is NOT skipped — assumed the holding currency");
  eq(valuations.length, 1, "priced");
  near(valuations[0]?.amount ?? NaN, 545.6, 1e-9, "10 units × 54.56 NAV, valued in INR");
}

// ---------------------------------------------------------------------------
section("[sheets-oracle] parseSheetQuotes maps rows, drops errors/loading");
{
  const tickers = ["VOO", "NSE:INFY", "BAD", "MUTF_IN:X"];
  const rows = [
    ["VOO", 540.12, "USD"],
    ["NSE:INFY", 1850, "INR"],
    ["BAD", "#N/A", ""], // GOOGLEFINANCE error
    ["MUTF_IN:X", "Loading..."], // transient
  ];
  const quotes = parseSheetQuotes(rows, tickers);
  eq(quotes.length, 2, "only the two good rows");
  eq(quotes[0].ticker, "VOO", "ticker by row index");
  eq(quotes[1].currency, "INR", "currency uppercased/kept");
  near(quotes[0].price, 540.12, 0, "price parsed");
}

section("[buildValuations] fully-sold fractional position → no phantom dust valuation");
{
  const h = holding({ id: "f", currency: "USD" });
  const events = new Map<string, HoldingEvent[]>([
    [
      "f",
      [
        { id: "b1", holdingId: "f", date: "2025-01-01", type: "buy", units: 0.1, price: 100 },
        { id: "b2", holdingId: "f", date: "2025-02-01", type: "buy", units: 0.2, price: 100 },
        { id: "s1", holdingId: "f", date: "2026-01-01", type: "sell", units: 0.3 },
      ],
    ],
  ]);
  const { valuations, skipped } = buildValuations([h], events, new Map([["f", 150]]), "2026-06-28");
  eq(valuations.length, 0, "no phantom valuation for a sold-out fractional position");
  ok(skipped[0]?.reason.includes("no units"), "skipped: no units held");
}

section("[buildValuations] rejects price 0 (must not silently zero a holding)");
{
  const h = holding({ id: "z", currency: "USD" });
  const events = new Map([["z", [buy("z", 10, 100)]]]);
  const { valuations, skipped } = buildValuations([h], events, new Map([["z", 0]]), "2026-06-28");
  eq(valuations.length, 0, "no valuation for a 0 price");
  ok(skipped[0]?.reason.includes("bad price"), "skipped as bad price");
}

section("[buildValuations] won't overwrite a manually-edited current value");
{
  const h = holding({ id: "e", currency: "USD" });
  // An existing auto-valuation the user edited (EventForm drops the auto note).
  const edited: HoldingEvent = {
    id: "auto-e-2026-06-28",
    holdingId: "e",
    date: "2026-06-28",
    type: "valuation",
    amount: 999,
    createdAt: "x",
  };
  const events = new Map([["e", [buy("e", 10, 100), edited]]]);
  const { valuations, skipped } = buildValuations([h], events, new Map([["e", 150]]), "2026-06-28");
  eq(valuations.length, 0, "did not regenerate over the manual edit");
  ok(skipped[0]?.reason.includes("edited manually"), "skip reason explains why");
}

section("[buildValuations] DOES overwrite its own prior auto-valuation (same day)");
{
  const h = holding({ id: "a", currency: "USD" });
  const prior: HoldingEvent = {
    id: "auto-a-2026-06-28",
    holdingId: "a",
    date: "2026-06-28",
    type: "valuation",
    amount: 1,
    note: "auto: live price",
    createdAt: "x",
  };
  const events = new Map([["a", [buy("a", 10, 100), prior]]]);
  const { valuations } = buildValuations([h], events, new Map([["a", 150]]), "2026-06-28");
  eq(valuations.length, 1, "regenerates over its own auto mark");
  near(valuations[0].amount!, 1500, 0, "10 × 150");
}

section("[createPriceProviders] Google Finance present only with an oracle");
{
  const without = createPriceProviders();
  ok(!without.has("googlefinance"), "no oracle → no googlefinance provider");
  ok(without.has("coingecko") && without.has("mfapi"), "keyless providers always present");
  const oracle = { quote: async () => [] };
  const withGf = createPriceProviders({ googleFinance: oracle });
  ok(withGf.has("googlefinance"), "oracle → googlefinance registered");
}

section("[prices] a price lookup that never answers is cut off");
{
  // Without a timeout one stalled request kept "Refreshing…" on screen for the rest of the session.
  const signals: unknown[] = [];
  const answering = (body: unknown): typeof fetch => async (_url, init) => {
    signals.push(init?.signal);
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  };
  const coins = await coinGeckoProvider(answering({ bitcoin: { usd: 65000 } })).quote([{ ticker: "bitcoin" }]);
  eq(coins[0]?.price, 65000, "(CoinGecko's answer is read)");
  ok(signals[0] instanceof AbortSignal, "a CoinGecko request carries a signal that cuts it off");
  const navs = await mfApiProvider(answering({ data: [{ date: "05-12-2026", nav: "130.5" }] })).quote([{ ticker: "118550" }, { ticker: "120503" }]);
  eq(navs.length, 2, "(mfapi's answers are read)");
  ok(signals.length === 3 && signals.slice(1).every((s) => s instanceof AbortSignal), "…and so does every mfapi request, one per fund");
  // What being cut off does: CoinGecko's lookup fails as a whole, one fund's costs only that fund.
  const stalled: typeof fetch = async (url, init) => {
    if (String(url).includes("120503") || String(url).includes("coingecko")) throw new DOMException("The operation timed out.", "TimeoutError");
    return answering({ data: [{ date: "05-12-2026", nav: "130.5" }] })(url, init);
  };
  ok((await coinGeckoProvider(stalled).quote([{ ticker: "bitcoin" }]).then(() => "", (e: unknown) => String(e))).includes("timed out"), "a CoinGecko lookup that is cut off fails, so the refresh can finish and say so");
  eq((await mfApiProvider(stalled).quote([{ ticker: "118550" }, { ticker: "120503" }])).map((q) => q.ticker).join(), "118550", "one fund that never answers doesn't hold back the others");
}

section("[fetchPrices] a source that needs Google says to reconnect, not that it is unavailable");
{
  const sheet = holding({ id: "s", ticker: "NSE:INFY", priceSource: "googlefinance" });
  const coin = holding({ id: "c", ticker: "bitcoin", priceSource: "coingecko" });
  const events = new Map([["s", [buy("s", 1, 1)]], ["c", [buy("c", 1, 1)]]]);
  const signedOut: PriceProvider = { id: "googlefinance", label: "Google Finance", quote: async () => { throw new SignInRequiredError(); } };
  const { skipped } = await fetchPrices([sheet, coin], events, new Map([["googlefinance", signedOut], ["coingecko", throwingProvider("coingecko")]]), FX, "2026-06-28");
  const reason = (id: string) => skipped.find((s) => s.holding.id === id)?.reason ?? "";
  ok(/reconnect/i.test(reason("s")) && reason("s").includes("Settings"), `signed out of Google: "${reason("s")}"`);
  ok(/unavailable/.test(reason("c")) && !/reconnect/i.test(reason("c")), `any other failure is still "unavailable": "${reason("c")}"`);
}

section("[treasury] CUSIP and ISIN check digits, worked out by hand");
{
  // 912797WQ6: values 9,1,2,7,9,7,W=32,Q=26; every second doubled: 9,2,2,14,9,14,32,52; digit sums
  // 9+2+2+5+9+5+5+7 = 44, so the check is 10 - 4 = 6.
  eq(cusipCheckDigit("912797WQ"), 6, "912797WQ6: 6");
  // 037833100: 0,6,7,16,3,6,1,0 → 0+6+7+7+3+6+1+0 = 30 → 0.
  eq(cusipCheckDigit("03783310"), 0, "037833100: 0");
  // US0378331005: U=30, S=28 gives 3028037833100; Luhn from the right, the last doubled: 45 → 5.
  eq(isinCheckDigit("US037833100"), 5, "US0378331005: 5");
  // IN0020230085 (7.18% GS 2033): I=18, N=23 gives 1823002023008 → 5.
  eq(isinCheckDigit("IN002023008"), 5, "IN0020230085: 5");
  // US912797WQ6?: 302891279732266 → digit sums from the right 3,6,4,2,6,7,9,7,4,1,9,8,4,0,6 = 76 → 4.
  eq(isinCheckDigit("US912797WQ6"), 4, "US912797WQ64: 4");
}

section("[treasury] what can be looked up: checked before anything is sent");
{
  eq(JSON.stringify(treasuryCusip("912797WQ6")), JSON.stringify({ cusip: "912797WQ6" }), "a Treasury CUSIP");
  eq(JSON.stringify(treasuryCusip(" 912797 wq6 ")), JSON.stringify({ cusip: "912797WQ6" }), "spaces and lower case are fine");
  eq(JSON.stringify(treasuryCusip("US912797WQ64")), JSON.stringify({ cusip: "912797WQ6" }), "a US ISIN gives its CUSIP");
  const err = (x: string): string => {
    const r = treasuryCusip(x);
    return "error" in r ? r.error : "no error";
  };
  ok(err("912797WQ7").includes("doesn't match the rest"), "a CUSIP with a wrong last character is refused");
  ok(err("US912797WQ65").includes("ISIN's last digit"), "an ISIN with a wrong last digit is refused");
  ok(err("037833100").includes("start with 912"), "a valid CUSIP that isn't a Treasury one is refused (never sent)");
  ok(err("US0378331005").includes("start with 912"), "and so is a US ISIN that isn't one");
  ok(err("IN0020230085").includes("Only US Treasury"), "an Indian ISIN gets told to type the date");
  ok(err("").includes("Enter the CUSIP"), "nothing typed");
  ok(err("912797WQ").includes("Enter the CUSIP"), "too short");
  ok(err("912797WQX").includes("doesn't match the rest"), "a letter where the check digit goes");
}

section("[treasury] the maturity date in the Treasury's answer");
{
  const row = (cusip: string, maturity: string, type = "Bill", term = "17-Week") => ({
    cusip,
    security_type: type,
    security_term: term,
    issue_date: "2026-09-22",
    maturity_date: maturity,
  });
  const one = maturityFromAuctions({ data: [row("912797WQ6", "2027-01-19")] }, "912797WQ6");
  eq(JSON.stringify(one), JSON.stringify({ ok: true, maturityDate: "2027-01-19", label: "Treasury Bill" }), "one auction: its date");
  // A reopening is auctioned again under the same CUSIP, with the same maturity.
  const reopened = maturityFromAuctions(
    { data: [row("912797WQ6", "2027-01-19"), row("912797WQ6", "2027-01-19", "Bill", "4-Week")] },
    "912797WQ6",
  );
  eq(reopened.ok && reopened.maturityDate, "2027-01-19", "two auctions of one bill: the one date");
  const split = maturityFromAuctions({ data: [row("912797WQ6", "2027-01-19"), row("912797WQ6", "2027-02-16")] }, "912797WQ6");
  ok(!split.ok && split.error.includes("more than one maturity date"), "two different dates: none is trusted");
  const other = maturityFromAuctions({ data: [row("912797WZ6", "2027-02-16")] }, "912797WQ6");
  ok(!other.ok && other.error.includes("no auction of 912797WQ6"), "another CUSIP's row is ignored");
  const bad = maturityFromAuctions({ data: [row("912797WQ6", "2027-02-30"), row("912797WQ6", "")] }, "912797WQ6");
  ok(!bad.ok, "a date that isn't a real day is ignored");
  ok(!maturityFromAuctions({ data: [] }, "912797WQ6").ok, "no rows");
  ok(!maturityFromAuctions(null, "912797WQ6").ok, "not an answer at all");
  ok(!maturityFromAuctions({ data: "x" }, "912797WQ6").ok, "data that isn't a list");
  const mixed = maturityFromAuctions({ data: [row("912797WQ6", "2027-01-19", "Bill"), row("912797WQ6", "2027-01-19", "CMB")] }, "912797WQ6");
  eq(mixed.ok && mixed.label, "Treasury security", "two kinds named: a plain label");
}

section("[treasury] the lookup: what it sends and how it fails");
{
  const urls: string[] = [];
  const answer = (body: unknown, status = 200): typeof fetch =>
    (async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const found = await lookupTreasuryMaturity(
    "us912797wq64",
    answer({ data: [{ cusip: "912797WQ6", security_type: "Bill", maturity_date: "2027-01-19" }] }),
  );
  eq(found.ok && found.maturityDate, "2027-01-19", "an ISIN typed in lower case finds the bill");
  eq(urls.length, 1, "one request");
  ok(urls[0].startsWith(FISCAL_DATA_AUCTIONS + "?"), "to the Treasury's auction records");
  ok(urls[0].includes("filter=cusip:eq:912797WQ6&"), "filtered on the CUSIP alone");
  ok(!urls[0].includes("US912797WQ64") && !urls[0].toLowerCase().includes("us912797wq64"), "the ISIN as typed isn't sent");

  urls.length = 0;
  const refused = await lookupTreasuryMaturity("037833100", answer({ data: [] }));
  ok(!refused.ok && urls.length === 0, "a CUSIP that isn't a Treasury one sends nothing");

  const down = await lookupTreasuryMaturity("912797WQ6", answer({ error: "x" }, 503));
  ok(!down.ok && down.error.includes("(503)"), "an error status says so");
  const offline = await lookupTreasuryMaturity("912797WQ6", (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch);
  ok(!offline.ok && offline.error.startsWith("Couldn't reach"), "no network: says so");
  const slow = await lookupTreasuryMaturity("912797WQ6", (async () => {
    throw new DOMException("The operation timed out.", "TimeoutError");
  }) as typeof fetch);
  ok(!slow.ok && slow.error.startsWith("Couldn't reach"), "no answer in time: the same as no network");
  const garbled = await lookupTreasuryMaturity("912797WQ6", (async () => new Response("<html>", { status: 200 })) as typeof fetch);
  ok(!garbled.ok && garbled.error.includes("couldn't be read"), "an answer that isn't JSON: says so");
}

done();
