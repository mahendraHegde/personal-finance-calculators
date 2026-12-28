// The public services that say what a crypto wallet holds: two chains' own computers for an EVM
// address, one for Solana, two lists of prices, and two sites where coins are lent. A journey says
// what each address holds and what a coin costs. Everything the app can ask is answered from that,
// and anything else fails the journey.
//
// The answers have the form that the app expects and that its tests in tests/ use. So no journey can
// show that the real services still answer that way, that these are the addresses of the real coins,
// or that a real wallet's coins are found where the app looks for them: that is on the list to check
// by hand in e2e/README.md.

import { associatedTokenAddress, base58Encode } from "../../src/lib/solana/address";
import type { Asked, Service } from "./internet";

/** Made up: well formed, and nobody's. */
export const EVM_WALLET = `0x${"a7c3".repeat(10)}`;
export const SOLANA_WALLET = base58Encode(new Uint8Array(32).fill(9));
export const SECOND_SOLANA_WALLET = base58Encode(new Uint8Array(32).fill(11));

/** Where a wallet can have something. */
type Place = "Base" | "OP Mainnet" | "Aave on Base" | "Aave on OP Mainnet" | "Solana" | "Jupiter Earn" | "Jupiter Borrow" | "Kamino";
/** How many of each coin. Of what is lent out, a loan against it is below 0. At Kamino it is what they
 *  are worth in dollars, as its site says no more. A coin at 0 is one the service still lists. */
type Coins = Record<string, number>;
type Held = Partial<Record<Place, Coins>>;

/** How a service fails: it is down, it is asked too often, it says so in an answer that looks like a
 *  good one, it forgets everything it knew, or the connection breaks. Late answers are for `slow`. */
type Trouble = "down" | "too often" | "error" | "empty" | "cut";

const NODES = {
  "base-rpc.publicnode.com": "Base",
  "mainnet.base.org": "Base",
  "optimism-rpc.publicnode.com": "OP Mainnet",
  "mainnet.optimism.io": "OP Mainnet",
} as const;
type Chain = (typeof NODES)[keyof typeof NODES];
const HOSTS = [...Object.keys(NODES), "coins.llama.fi", "solana-rpc.publicnode.com", "api.jup.ag", "api.kamino.finance"];

/** The coins that are played, at the addresses the real ones have. */
const TOKENS: Record<Chain, Record<string, { address: string; decimals: number }>> = {
  Base: {
    WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    USDC: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 },
  },
  "OP Mainnet": {
    WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    USDC: { address: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", decimals: 6 },
    OP: { address: "0x4200000000000000000000000000000000000042", decimals: 18 },
  },
};
const MINTS: Record<string, { address: string; decimals: number }> = {
  SOL: { address: "So11111111111111111111111111111111111111112", decimals: 9 },
  USDC: { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
  JUP: { address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
};
/** The other coins that the app looks for by itself. Nobody here has any of them. */
const OTHERS: Record<Chain, string[]> = {
  Base: [
    "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca",
    "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2",
    "0x50c5725949a6f0c72e6c4a641f24049a917db0cb",
    "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42",
    "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
    "0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22",
    "0xc1cba3fcea344f92d9239c08c0568f6f2f0ee452",
    "0x04c0599ae5a44757c0af6f9ec3b93da8976c150a",
    "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
  ],
  "OP Mainnet": [
    "0x7f5c764cbc14f9669b88837ca1490cca17c31607",
    "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58",
    "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1",
    "0x68f180fcce6836688e9084f035309e29bf0a2095",
    "0x1f32b1c2345538c0c6f582fcb022739c4a194ebb",
    "0x9560e827af36c94d2ac33a39bce1fe78631088db",
  ],
};
const OTHER_MINTS = [
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v",
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm",
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1",
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
  "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
];
/** The one of these that is kept by another program. */
const NEW_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const POOL: Record<Chain, string> = { Base: "0xa238dd80c259a72e81d7e4664a9801593f98d1c5", "OP Mainnet": "0x794a61358d6845594f94dc1db02a252b5b4814ad" };
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
/** In Aave, each coin has two more coins that stand for what was lent and for what was borrowed. */
const LENT = Object.keys(TOKENS.Base).filter((coin) => coin in TOKENS["OP Mainnet"]);
const stand = (coin: string, side: "lent" | "borrowed"): string => `0x${(side === "lent" ? "b1" : "b2").repeat(19)}${LENT.indexOf(coin).toString(16).padStart(2, "0")}`;

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const stranger = (): Error => new Error("nobody plays this address");
const raw = (amount: number, decimals: number): bigint => BigInt(Math.round(amount * 1e6)) * 10n ** BigInt(decimals - 6);

// How a contract is asked and answers: words of 32 bytes, in hex. Written out here once more and not
// taken from the app, whose own reading of it is what the journeys test.
const word = (n: bigint | number): string => BigInt(n).toString(16).padStart(64, "0");
const wordOf = (address: string): string => address.slice(2).padStart(64, "0");
const filled = (hex: string): string => hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
const text = (s: string): string => {
  const hex = Buffer.from(s).toString("hex");
  return word(32) + word(hex.length / 2) + filled(hex);
};
/** The questions that the app packs into one. */
function unpack(data: string): { to: string; ask: string; about: string }[] {
  const hex = data.slice(10);
  const at = (byte: number): number => parseInt(hex.slice(byte * 2, byte * 2 + 64), 16);
  const list = at(0) + 32;
  return Array.from({ length: at(list - 32) }, (_, i) => {
    const one = list + at(list + 32 * i);
    const said = one + at(one + 64);
    const question = hex.slice((said + 32) * 2, (said + 32 + at(said)) * 2);
    return { to: `0x${hex.slice(one * 2 + 24, one * 2 + 64)}`, ask: question.slice(0, 8), about: `0x${question.slice(-40)}` };
  });
}
/** Their answers, packed the same way. */
function pack(answers: string[]): string {
  const parts = answers.map((a) => word(1) + word(64) + word(a.length / 2) + filled(a));
  let from = answers.length * 32;
  const offsets = parts.map((p) => {
    from += p.length / 2;
    return word(from - p.length / 2);
  });
  return `0x${word(32)}${word(answers.length)}${offsets.join("")}${parts.join("")}`;
}

export class Wallets {
  /** What each address holds, now. */
  readonly held: Record<string, Held> = {};
  /** What a coin costs in US dollars. One without a price here has none anywhere. */
  prices: Coins = {};
  /** The services that fail, by their address, and how. */
  trouble: Record<string, Trouble> = {};

  /** The answers that are on their way until `slow` lets them arrive. */
  private late: Promise<void> | undefined;
  /** How many of them there are. */
  waiting = 0;

  /** From now on every answer takes long. Returns what lets them all arrive: each says what was so when
   *  it was asked for. */
  slow(): () => void {
    let arrive = (): void => undefined;
    this.late = new Promise((done) => (arrive = done));
    return () => {
      this.late = undefined;
      arrive();
    };
  }

  /** Every one of them fails. */
  allFail(how: Trouble): void {
    this.trouble = Object.fromEntries(HOSTS.map((host) => [host, how]));
  }

  services(): Record<string, Service> {
    /** `empty` and `error`: what an answer of this service looks like that has nothing in it, or an error. */
    const or =
      (act: Service, empty: Service, error: unknown): Service =>
      async (asked) => {
        const how = this.trouble[asked.url.hostname];
        if (how === "cut") throw new TypeError("the connection broke");
        if (how === "down" || how === "too often") return json({}, how === "down" ? 503 : 429);
        if (how === "error") return json(error);
        let given: Response;
        try {
          given = await (how === "empty" ? empty(asked) : act(asked));
        } catch (e) {
          // Also a question that is put wrongly. Only `cut` plays a connection that broke.
          throw e instanceof TypeError ? new Error(String(e)) : e;
        }
        this.waiting += 1;
        await this.late;
        this.waiting -= 1;
        return given;
      };
    const busy = { jsonrpc: "2.0", id: 1, error: { code: -32005, message: "daily request count exceeded" } };
    return {
      ...Object.fromEntries(Object.entries(NODES).map(([host, chain]) => [host, or((asked) => this.node(chain, asked), () => json({ jsonrpc: "2.0", id: 1, result: "0x" }), busy)])),
      "coins.llama.fi": or((asked) => this.coinPrices(asked), () => json({ coins: {} }), { message: "Internal server error" }),
      "solana-rpc.publicnode.com": or((asked) => this.solana(asked), (asked) => this.solana(asked, true), busy),
      "api.jup.ag": or(
        (asked) => this.jupiter(asked),
        ({ url }) => json(url.pathname.startsWith("/price/") ? {} : []),
        { code: 500, message: "Internal server error" },
      ),
      "api.kamino.finance": or((asked) => this.kamino(asked), (asked) => this.kamino(asked, true), { error: "Internal server error" }),
    };
  }

  /** An EVM address is the same in capitals, and one of Solana isn't. Nobody asks about any other. */
  private at(address: string, place: Place): Coins {
    const owner = Object.keys(this.held).find((a) => (a.startsWith("0x") ? a === address.toLowerCase() : a === address));
    if (!owner) throw stranger();
    return this.held[owner][place] ?? {};
  }

  /** One computer of an EVM chain. It only knows the one contract that answers many questions at once. */
  private async node(chain: Chain, { method, url, body }: Asked): Promise<Response> {
    const { method: what, params } = JSON.parse((await body?.text()) ?? "{}") as { method?: string; params: [{ to: string; data: string }, string] };
    if (method !== "POST" || url.pathname !== "/" || what !== "eth_call" || params[0].to !== MULTICALL || !params[0].data.startsWith("0x82ad56cb") || params[1] !== "latest") throw stranger();
    const answers = unpack(params[0].data).map(({ to, ask, about }) => {
      const coins = Object.entries(TOKENS[chain]);
      if (to === MULTICALL && ask === "4d2301cc") return word(raw(this.at(about, chain).ETH ?? 0, 18));
      if (to === POOL[chain] && ask === "d1946dbc") return word(32) + word(LENT.length) + LENT.map((coin) => wordOf(TOKENS[chain][coin].address)).join("");
      if (to === POOL[chain] && ask === "35ea6a75") {
        const [coin] = coins.find(([, t]) => t.address === about) ?? [];
        if (!coin) throw stranger();
        return Array.from({ length: 15 }, (_, i) => (i === 8 ? wordOf(stand(coin, "lent")) : i === 10 ? wordOf(stand(coin, "borrowed")) : word(i))).join("");
      }
      const [coin, token] = coins.find(([, t]) => t.address === to) ?? [];
      if (ask === "313ce567" && token) return word(token.decimals);
      if (ask === "95d89b41" && coin) return text(coin);
      if (ask !== "70a08231") throw stranger();
      if (coin && token) return word(raw(this.at(about, chain)[coin] ?? 0, token.decimals));
      const lent = LENT.find((c) => to === stand(c, "lent") || to === stand(c, "borrowed"));
      const inAave = this.at(about, `Aave on ${chain}`);
      if (!lent && OTHERS[chain].includes(to)) return word(0);
      if (!lent) throw stranger();
      const amount = inAave[lent] ?? 0;
      return word(raw(Math.max(0, to === stand(lent, "lent") ? amount : -amount), TOKENS[chain][lent].decimals));
    });
    return json({ jsonrpc: "2.0", id: 1, result: pack(answers) });
  }

  private coinPrices({ method, url }: Asked): Response {
    if (method !== "GET" || !url.pathname.startsWith("/prices/current/")) throw stranger();
    const named = (chain: Chain, name: string): [string, string][] => Object.entries(TOKENS[chain]).map(([coin, { address }]) => [`${name}:${address}`, coin]);
    const coins = Object.fromEntries([["coingecko:ethereum", "ETH"], ...named("Base", "base"), ...named("OP Mainnet", "optimism")]) as Record<string, string>;
    const asked = decodeURIComponent(url.pathname.slice("/prices/current/".length)).split(",");
    if (asked.some((id) => !(id in coins))) throw stranger();
    return json({ coins: Object.fromEntries(asked.filter((id) => coins[id] in this.prices).map((id) => [id, { price: this.prices[coins[id]], symbol: coins[id], timestamp: 1, confidence: 0.99 }])) });
  }

  /** `forgot`: it has no account for any address, as when it is behind. */
  private async solana({ method, url, body }: Asked, forgot = false): Promise<Response> {
    const { method: what, params } = JSON.parse((await body?.text()) ?? "{}") as { method?: string; params: [string[], { encoding: string }] };
    if (method !== "POST" || url.pathname !== "/" || what !== "getMultipleAccounts" || params[0].length > 10 || params[1].encoding !== "jsonParsed") throw stranger();
    const accounts = new Map<string, unknown>();
    for (const [owner, held] of Object.entries(this.held)) {
      if (owner.startsWith("0x")) continue;
      accounts.set(owner, null).set(await associatedTokenAddress(owner, PYUSD, NEW_PROGRAM), null);
      for (const mint of [...Object.values(MINTS).map((t) => t.address), ...OTHER_MINTS]) accounts.set(await associatedTokenAddress(owner, mint), null);
      for (const [coin, amount] of Object.entries(held.Solana ?? {})) {
        const { address: mint, decimals } = MINTS[coin];
        if (coin === "SOL") accounts.set(owner, { lamports: Number(raw(amount, 9)), owner: "11111111111111111111111111111111" });
        else accounts.set(await associatedTokenAddress(owner, mint), { data: { parsed: { type: "account", info: { mint, owner, tokenAmount: { amount: String(raw(amount, decimals)), decimals, uiAmountString: String(amount) } } } } });
      }
    }
    if (params[0].some((a) => !accounts.has(a))) throw stranger();
    return json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: params[0].map((a) => (forgot ? null : accounts.get(a))) } });
  }

  private jupiter({ method, url }: Asked): Response {
    const listed = (place: "Jupiter Earn" | "Jupiter Borrow") =>
      (url.searchParams.get("users") ?? "").split(",").map((owner) => Object.entries(this.at(owner, place)).map(([coin, amount]) => ({ owner, coin, amount, ...MINTS[coin] })));
    const asset = ({ coin, decimals }: { coin: string; decimals: number }) => ({ symbol: coin, uiSymbol: coin, decimals, price: this.prices[coin] === undefined ? null : String(this.prices[coin]) });
    switch (`${method} ${url.pathname}`) {
      case "GET /price/v3": {
        const ids = url.searchParams.get("ids")?.split(",") ?? [];
        if (ids.length === 0 || ids.some((id) => !Object.values(MINTS).some((t) => t.address === id))) throw stranger();
        const asked = Object.entries(MINTS).filter(([coin, { address }]) => coin in this.prices && ids.includes(address));
        return json(Object.fromEntries(asked.map(([coin, { address }]) => [address, { usdPrice: this.prices[coin] }])));
      }
      case "GET /lend/v1/earn/positions":
        // A share is worth more than one coin, as interest goes into it.
        return json(
          listed("Jupiter Earn").flat().map((p) => ({
            token: { address: base58Encode(new Uint8Array(32).fill(50 + Object.keys(MINTS).indexOf(p.coin))), asset: asset(p) },
            ownerAddress: p.owner,
            shares: String(raw(p.amount * 0.9, p.decimals)),
            underlyingAssets: String(raw(p.amount, p.decimals)),
          })),
        );
      case "GET /lend/v1/borrow/positions":
        // Two coins: what was given for the loan, and then what is owed.
        return json(
          listed("Jupiter Borrow").flatMap(([given, owed]) =>
            given && owed
              ? {
                  id: 7,
                  address: base58Encode(new Uint8Array(32).fill(60)),
                  ownerAddress: given.owner,
                  supply: String(raw(given.amount, given.decimals)),
                  borrow: String(raw(-owed.amount, owed.decimals)),
                  vault: { supplyToken: asset(given), borrowToken: asset(owed) },
                }
              : [],
          ),
        );
      default:
        throw stranger();
    }
  }

  /** `forgot`: it lists nothing for any address. */
  private kamino({ method, url }: Asked, forgot = false): Response {
    const [, owner] = /^\/portfolio\/(\w+)$/.exec(url.pathname) ?? [];
    if (method !== "GET" || !owner) throw stranger();
    const held = this.at(owner, "Kamino");
    const coins = Object.entries(forgot ? {} : held);
    const [lent, owed] = [coins.filter(([, dollars]) => dollars >= 0), coins.filter(([, dollars]) => dollars < 0)];
    const sum = (list: [string, number][]): number => list.reduce((total, [, dollars]) => total + dollars, 0);
    const names = (list: [string, number][]): { symbol: string }[] => list.map(([symbol]) => ({ symbol }));
    const loan = { obligation: "loan-1", netValue: String(sum(coins)), totalDepositValue: String(sum(lent)), totalBorrowValue: String(-sum(owed)), deposits: names(lent), borrows: names(owed) };
    return json({ sections: { lending: { indexed: true, errors: [] } }, lending: coins.length > 0 ? [loan] : [] });
  }
}
