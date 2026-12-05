// Solana addresses for READ-ONLY balance lookups: base58, a public-address check, and the address
// of the token account a wallet uses for each token. Works from PUBLIC addresses only; nothing here
// ever sees or needs a key. Pure apart from WebCrypto's SHA-256.

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_INDEX = new Map([...B58].map((c, i) => [c, i]));

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** Bytes of a base58 string, or null when it isn't base58 (or is far too long to be an address). */
export function base58Decode(s: string): Uint8Array | null {
  if (s.length === 0 || s.length > 64) return null;
  let n = 0n;
  for (const c of s) {
    const i = B58_INDEX.get(c);
    if (i === undefined) return null;
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

/** A Solana public address: base58 for exactly 32 bytes. This refuses a seed phrase (words) and
 *  the usual exported private key (64 bytes), though not a bare 32-byte key seed, which looks
 *  the same as an address; the form asks for the public address only. */
export function isSolanaAddress(s: string): boolean {
  const t = s.trim();
  if (t.length < 32 || t.length > 44) return false;
  return base58Decode(t)?.length === 32;
}

// ed25519 field maths, only to tell whether 32 bytes are a point on the curve: a derived token
// account address must NOT be (that is what makes it ownable only by its program).
const P = 2n ** 255n - 19n;
const modPow = (b: bigint, e: bigint, m: bigint): bigint => {
  let r = 1n;
  b = ((b % m) + m) % m;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
};
const modInv = (a: bigint): bigint => modPow(a, P - 2n, P);
const D = (((-121665n * modInv(121666n)) % P) + P) % P;

function onCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i]! & 0x7f : bytes[i]!);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const x2 = (((y2 - 1n + P) % P) * modInv((D * y2 + 1n) % P)) % P;
  return x2 === 0n || modPow(x2, (P - 1n) / 2n, P) === 1n;
}

const enc = new TextEncoder();

async function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Promise<string> {
  const tail = enc.encode("ProgramDerivedAddress");
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), programId, tail];
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      buf.set(p, o);
      o += p.length;
    }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
    if (!onCurve(hash)) return base58Encode(hash);
  }
  throw new Error("no program address");
}

const ataCache = new Map<string, string>();

/** The address of `owner`'s standard token account for `mint` under `program` (the classic token
 *  program or Token-2022). It exists only once the wallet has held that token. */
export async function associatedTokenAddress(owner: string, mint: string, program: string = TOKEN_PROGRAM): Promise<string> {
  const k = `${owner}|${mint}|${program}`;
  const hit = ataCache.get(k);
  if (hit) return hit;
  const o = base58Decode(owner);
  const m = base58Decode(mint);
  const p = base58Decode(program);
  if (o?.length !== 32 || m?.length !== 32 || p?.length !== 32) throw new Error("not a Solana address");
  const out = await findProgramAddress([o, p, m], base58Decode(ATA_PROGRAM)!);
  ataCache.set(k, out);
  return out;
}
