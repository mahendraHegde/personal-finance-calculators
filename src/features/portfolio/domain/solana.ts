// Solana wallet tokens: the built-in list, and which tokens a refresh checks. Everything that is
// the same for every chain (which accounts are read, the refresh plan) is in domain/wallets.

import { isSolanaAddress } from "../../../lib/solana/address";
import type { Holding, SolanaToken } from "../model/types";
import { mergeTokenLists } from "./token-list";

export const SOL_MINT = "So11111111111111111111111111111111111111112";

/** Checked in every Solana wallet without being added. SOL counts the wallet's own balance plus
 *  any wrapped SOL. Mints, decimals and programs checked against the chain on 2026-12-05 (USDY on
 *  2026-12-06). */
export const DEFAULT_SOLANA_TOKENS: readonly SolanaToken[] = [
  { mint: SOL_MINT, symbol: "SOL" },
  { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC" },
  { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", symbol: "USDT" },
  { mint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", symbol: "PYUSD", program: "token-2022" },
  { mint: "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", symbol: "USDY" },
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP" },
  { mint: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", symbol: "JLP" },
  { mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", symbol: "JitoSOL" },
  { mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", symbol: "mSOL" },
  { mint: "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", symbol: "JupSOL" },
  { mint: "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", symbol: "INF" },
  { mint: "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", symbol: "bSOL" },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK" },
  { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF" },
  { mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", symbol: "PYTH" },
  { mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", symbol: "JTO" },
  { mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", symbol: "RAY" },
];

/** The token a token link reads (the link minus its kind). */
export const tokenOf = (l: SolanaToken): SolanaToken => ({ mint: l.mint, symbol: l.symbol, ...(l.program ? { program: l.program } : {}) });

/** A token that can be read: a well-formed mint, a name, and a token program it can have. */
export const isReadableSolanaToken = (t: unknown): t is SolanaToken => {
  const r = t as Partial<SolanaToken> | null;
  return (
    !!r &&
    typeof r === "object" &&
    typeof r.mint === "string" &&
    isSolanaAddress(r.mint) &&
    typeof r.symbol === "string" &&
    r.symbol.trim() !== "" &&
    (r.program === undefined || r.program === "token-2022")
  );
};

/** The tokens to check (see `mergeTokenLists`): built in, the user's additions, then tokens that
 *  already have tracked holdings (a holding the user stopped tracking isn't read). */
export function trackedSolanaTokens(
  custom: readonly SolanaToken[] | undefined,
  holdings: readonly Pick<Holding, "onchain" | "archived">[],
): SolanaToken[] {
  const held = holdings.flatMap((h) => (h.onchain?.kind === "token" && !h.archived ? [h.onchain] : []));
  return mergeTokenLists([DEFAULT_SOLANA_TOKENS, custom ?? [], held], isReadableSolanaToken, (t) => t.mint, tokenOf);
}
