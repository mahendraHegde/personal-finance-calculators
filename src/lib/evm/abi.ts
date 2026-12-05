// EVM contract reads for READ-ONLY balance lookups: the few ABI encodings the wallet reader
// needs (an address argument, uint256, string, address[], and Multicall3's aggregate3), written
// out by hand so no library is pulled in. Public addresses only: nothing here signs or sends.

/** Function selectors, each checked against live contracts on Base and OP Mainnet (2026-12-05). */
export const SELECTOR = {
  balanceOf: "0x70a08231",
  decimals: "0x313ce567",
  symbol: "0x95d89b41",
  /** Multicall3.getEthBalance(address) */
  getEthBalance: "0x4d2301cc",
  /** Multicall3.aggregate3((address,bool,bytes)[]) */
  aggregate3: "0x82ad56cb",
  /** Aave v3 Pool.getReservesList() */
  getReservesList: "0xd1946dbc",
  /** Aave v3 Pool.getReserveData(address) */
  getReserveData: "0x35ea6a75",
} as const;

/** A well-formed EVM address: 0x (or 0X) and 40 hex digits. This refuses a private key (64 hex
 *  digits) and a seed phrase (words). A mixed-case checksum is not verified. */
export const isEvmAddress = (s: string): boolean => typeof s === "string" && /^0[xX][0-9a-fA-F]{40}$/.test(s.trim());

const strip = (hex: string): string => (/^0[xX]/.test(hex) ? hex.slice(2) : hex);
const word = (n: number): string => n.toString(16).padStart(64, "0");

/** An address as one 32-byte argument word. */
export function addressWord(a: string): string {
  if (!isEvmAddress(a)) throw new Error("not an EVM address");
  return strip(a.trim()).toLowerCase().padStart(64, "0");
}

/** Calldata for a function whose only argument is an address (balanceOf, getReserveData...). */
export const callWithAddress = (selector: string, a: string): string => selector + addressWord(a);

export interface Call {
  target: string;
  data: string;
}

/** Calldata for Multicall3 aggregate3, with every call allowed to fail on its own. */
export function encodeAggregate3(calls: readonly Call[]): string {
  const elements = calls.map((c) => {
    const data = strip(c.data);
    if (data.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(data)) throw new Error("bad calldata");
    const padded = data.padEnd(Math.ceil(data.length / 64) * 64, "0");
    // (target, allowFailure = true, offset of callData within the tuple, callData)
    return addressWord(c.target) + word(1) + word(0x60) + word(data.length / 2) + padded;
  });
  const offsets: string[] = [];
  let at = calls.length * 32;
  for (const e of elements) {
    offsets.push(word(at));
    at += e.length / 2;
  }
  return SELECTOR.aggregate3 + word(0x20) + word(calls.length) + offsets.join("") + elements.join("");
}

/** Reads words out of return data, refusing anything that points outside it. */
class Words {
  private readonly hex: string;
  constructor(hex: string) {
    const h = strip(hex);
    if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) throw new Error("not hex");
    this.hex = h;
  }
  get bytes(): number {
    return this.hex.length / 2;
  }
  uint(at: number): bigint {
    if (!Number.isSafeInteger(at) || at < 0 || at + 32 > this.bytes) throw new Error("out of range");
    return BigInt(`0x${this.hex.slice(at * 2, at * 2 + 64)}`);
  }
  /** An offset or a length: must lie within the data. */
  size(at: number): number {
    const v = this.uint(at);
    if (v > BigInt(this.bytes)) throw new Error("out of range");
    return Number(v);
  }
  raw(at: number, length: number): string {
    if (at + length > this.bytes) throw new Error("out of range");
    return this.hex.slice(at * 2, (at + length) * 2);
  }
}

/** Multicall3 aggregate3's answer: per call, whether it succeeded and what it returned. */
export function decodeAggregate3(hex: string): { success: boolean; data: string }[] {
  const w = new Words(hex);
  const list = w.size(0);
  const n = w.size(list);
  const start = list + 32;
  const out: { success: boolean; data: string }[] = [];
  for (let i = 0; i < n; i++) {
    const el = start + w.size(start + 32 * i);
    const flag = w.uint(el);
    if (flag > 1n) throw new Error("not a bool");
    const at = el + w.size(el + 32);
    out.push({ success: flag === 1n, data: `0x${w.raw(at + 32, w.size(at))}` });
  }
  return out;
}

/** A uint256 return value, or null when the data isn't one (a call to an address with no
 *  contract "succeeds" with empty data, which must not read as 0). */
export function decodeUint(hex: string): bigint | null {
  try {
    const w = new Words(hex);
    return w.bytes >= 32 ? w.uint(0) : null;
  } catch {
    return null;
  }
}

/** The address in return word `index` (a struct field), or null. */
export function decodeAddressAt(hex: string, index: number): string | null {
  try {
    const v = new Words(hex).uint(index * 32);
    return v >> 160n === 0n ? `0x${v.toString(16).padStart(40, "0")}` : null;
  } catch {
    return null;
  }
}

/** An address[] return value, or null. */
export function decodeAddressList(hex: string): string[] | null {
  try {
    const w = new Words(hex);
    const at = w.size(0);
    const n = w.size(at);
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const v = w.uint(at + 32 + 32 * i);
      if (v >> 160n !== 0n) return null;
      out.push(`0x${v.toString(16).padStart(40, "0")}`);
    }
    return out;
  } catch {
    return null;
  }
}

/** A string return value (or the bytes32 some older tokens return instead), or null. */
export function decodeString(hex: string): string | null {
  try {
    const w = new Words(hex);
    if (w.bytes === 32) {
      const s = new TextDecoder().decode(hexBytes(w.raw(0, 32))).replace(/\0+$/, "");
      return s === "" ? null : s;
    }
    const at = w.size(0);
    const s = new TextDecoder("utf-8", { fatal: true }).decode(hexBytes(w.raw(at + 32, w.size(at))));
    return s === "" ? null : s;
  } catch {
    return null;
  }
}

function hexBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
