// The price and rate services. Their real answers change every day, so no figure could be worked
// out by hand. A journey sets what they answer, and may make them fail. Each knows only the one
// question the app has for it: any other fails the journey. That the real ones know a coin or a
// paper by the name the app has for it is something no journey can show.

import type { Asked, Service } from "./internet";
import { Wallets } from "./wallets";

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export class Services {
  /** Units of each currency for one US dollar. */
  rates: Record<string, number> = { USD: 1, INR: 80, EUR: 0.8, GBP: 0.5 };
  /** What a coin costs in US dollars, by CoinGecko's name for it. */
  coins: Record<string, number> = {};
  /** Every service answers with an error. */
  down = false;
  /** What each device wrote in its own sheet for prices: a paper in each row. */
  private readonly sheets: string[][] = [];
  /** What crypto wallets hold, and the services that say so. */
  readonly wallets = new Wallets();
  private now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  services(): Record<string, Service> {
    const up =
      (question: string, act: Service): Service =>
      (asked) => {
        if (`${asked.method} ${asked.url.pathname}` !== question) throw new Error("nobody plays this address");
        return this.down ? json({}, 503) : act(asked);
      };
    return {
      ...this.wallets.services(),
      "open.er-api.com": up("GET /v6/latest/USD", () => {
        // Made once a day, at midnight in London, whatever the date on the device is.
        const made = Math.floor(this.now() / 86_400_000) * 86_400;
        return json({ result: "success", base_code: "USD", time_last_update_unix: made, rates: this.rates });
      }),
      "api.coingecko.com": up("GET /api/v3/simple/price", ({ url }) => {
        if (url.searchParams.get("vs_currencies") !== "usd") throw new Error("only prices in US dollars are played here");
        const ids = (url.searchParams.get("ids") ?? "").split(",");
        return json(Object.fromEntries(ids.filter((id) => id in this.coins).map((id) => [id, { usd: this.coins[id] }])));
      }),
      // Google Finance answers only inside a sheet, so the app makes one in the person's Drive. The one
      // played here knows no paper by its name, so no price comes.
      "sheets.googleapis.com": (asked) => this.sheet(asked),
      // Rates of past days, but of none on a weekend. Here a rate has always been what it is now.
      "api.frankfurter.dev": up("GET /v2/rates", ({ url }) => {
        if (url.searchParams.get("base") !== "USD") throw new Error("only rates of the US dollar are played here");
        const [from, to] = ["from", "to"].map((day) => Date.parse(url.searchParams.get(day) ?? ""));
        const days = Array.from({ length: (to - from) / 86_400_000 + 1 }, (_, i) => new Date(from + i * 86_400_000)).filter((day) => day.getUTCDay() % 6 !== 0).map((day) => day.toISOString().slice(0, 10));
        const quotes = (url.searchParams.get("quotes") ?? "").split(",").filter((q) => q in this.rates);
        return json(days.flatMap((date) => quotes.map((quote) => ({ date, base: "USD", quote, rate: this.rates[quote] }))));
      }),
    };
  }

  private async sheet({ method, url, headers, body }: Asked): Promise<Response> {
    if (!headers.get("Authorization")) return json({}, 401);
    if (this.down) return json({}, 503);
    if (`${method} ${url.pathname}` === "POST /v4/spreadsheets") return json({ spreadsheetId: `sheet-${this.sheets.push([])}` });
    const [, id, last] = /^\/v4\/spreadsheets\/sheet-(\d+)\/values\/A1:C(\d+)$/.exec(url.pathname) ?? [];
    const rows = this.sheets[Number(id) - 1];
    if (!rows) throw new Error("nobody plays this address");
    if (method === "PUT") {
      const written = (JSON.parse(await body!.text()) as { values: string[][] }).values;
      for (const [row, [paper, price, currency]] of written.entries()) {
        if (price !== `=IFERROR(GOOGLEFINANCE("${paper}"),"")` || currency !== `=IFERROR(GOOGLEFINANCE("${paper}","currency"),"")`) throw new Error("only these two formulas are played here");
        rows[row] = paper;
      }
      return json({ updatedRows: written.length });
    }
    if (method !== "GET") throw new Error("nobody plays this address");
    return json({ values: rows.slice(0, Number(last)).map((paper) => [paper, "", ""]) });
  }
}
