// Key extraction, ordering, and range tests shared by storage adapters.
// Ordering follows the IndexedDB key sort: numbers < strings, arrays compared
// element-wise — so the in-memory adapter behaves like the IndexedDB one.

import type { CollectionSpec, IndexKey, QueryRange, StorageSchema } from "./types";

/** Pull an index key out of a record by keyPath. Returns undefined if any
 *  component is missing (matches IndexedDB: such records are not indexed). */
export function extractKey(
  record: Record<string, unknown>,
  keyPath: string | string[],
): IndexKey | undefined {
  if (Array.isArray(keyPath)) {
    const parts: Array<string | number> = [];
    for (const k of keyPath) {
      const v = record[k];
      if (v === undefined || v === null) return undefined;
      parts.push(v as string | number);
    }
    return parts;
  }
  const v = record[keyPath];
  return v === undefined || v === null ? undefined : (v as IndexKey);
}

function typeRank(v: string | number): number {
  return typeof v === "number" ? 0 : 1; // number sorts before string
}

export function compareKeys(a: IndexKey, b: IndexKey): number {
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr || bArr) {
    const ax = aArr ? a : [a as string | number];
    const bx = bArr ? b : [b as string | number];
    const n = Math.min(ax.length, bx.length);
    for (let i = 0; i < n; i++) {
      const c = compareScalar(ax[i], bx[i]);
      if (c !== 0) return c;
    }
    return ax.length - bx.length;
  }
  return compareScalar(a as string | number, b as string | number);
}

function compareScalar(a: string | number, b: string | number): number {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Does `key` satisfy the range's bounds? (index selection happens upstream) */
export function inRange(key: IndexKey, range: QueryRange): boolean {
  if (range.equals !== undefined) return compareKeys(key, range.equals) === 0;
  if (range.lower !== undefined) {
    const c = compareKeys(key, range.lower);
    if (c < 0 || (c === 0 && range.lowerOpen)) return false;
  }
  if (range.upper !== undefined) {
    const c = compareKeys(key, range.upper);
    if (c > 0 || (c === 0 && range.upperOpen)) return false;
  }
  return true;
}

/** The store that a collection's records are in. */
export const storeOf = (spec: CollectionSpec): string => spec.within?.store ?? spec.name;

/** The ids that are the collection's own in a store that it shares (`CollectionSpec.within`), or undefined
 *  when it has a store to itself. Two collections kept in one store would each need a range of their own. */
export function ownKeys(schema: StorageSchema, name: string): QueryRange | undefined {
  const own = schema.collections.find((c) => c.name === name)?.within;
  if (own) return { lower: own.prefix, upper: `${own.prefix}\uffff` };
  const guest = schema.collections.find((c) => c.within?.store === name)?.within;
  return guest && { upper: guest.prefix, upperOpen: true };
}

/** `range` and `own` together, or null when no key is in both. */
export function narrowed(range: QueryRange | undefined, own: QueryRange | undefined): QueryRange | undefined | null {
  if (!own) return range;
  if (!range) return own;
  if (range.index) throw new Error("a collection in a shared store has no index");
  if (range.equals !== undefined) return inRange(range.equals, own) ? range : null;
  const out: QueryRange = { ...range };
  if (own.lower !== undefined && (out.lower === undefined || compareKeys(out.lower, own.lower) < 0)) Object.assign(out, { lower: own.lower, lowerOpen: own.lowerOpen });
  if (own.upper !== undefined && (out.upper === undefined || compareKeys(out.upper, own.upper) > 0)) Object.assign(out, { upper: own.upper, upperOpen: own.upperOpen });
  if (out.lower === undefined || out.upper === undefined) return out;
  const c = compareKeys(out.lower, out.upper);
  return c > 0 || (c === 0 && (out.lowerOpen || out.upperOpen)) ? null : out;
}

/** A record put into the wrong collection of a shared store would be read as one of the other's. */
export function refuseForeign(id: IndexKey, own: QueryRange | undefined): void {
  if (own && !inRange(id, own)) throw new Error("this record's id belongs to another collection");
}
