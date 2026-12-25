// What an import changes in stored records, kept in its undo record so it can be put back
// (`ImportChange`). Pure.

import type { ID, ImportChange } from "../../model/types";

/** The same value, a missing one and null alike. */
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** `record` with `fields` set, and the change to keep for undo. A field set to undefined goes. */
export function changeRecord<T extends { id: ID }>(record: T, fields: Partial<T>): { record: T; change: ImportChange } {
  const from: Record<string, unknown> = {};
  const to: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    const was = record[k as keyof T];
    if (same(was, v)) continue;
    from[k] = was ?? null;
    to[k] = v ?? null;
  }
  return { record: { ...record, ...fields }, change: { id: record.id, from, to } };
}

/** What kind of entry it is and where its money went, */
const KIND = ["type", "accountId", "transferToAccountId"];
/** and what goes with that: a transfer has no owner, category or paid-in currency of its own. */
const WITH_KIND = new Set([...KIND, "personId", "sharedWith", "categoryId", "originalAmount", "originalCurrency"]);

/** Did a person make another kind of entry of it since the change, or move it to another account?
 *  Taking the change back would then leave half of theirs and half of the old one. */
export const madeOther = (record: object, change: Pick<ImportChange, "to">): boolean =>
  "type" in change.to && KIND.some((k) => k in change.to && !same(record[k as keyof typeof record], change.to[k]));

/** `record` with the change taken back, field by field: one that was changed again since stays as it
 *  is. What an entry is goes back as a whole or not at all (`madeOther`). Of a list (`importedAs`)
 *  only what the import added goes. The same record when nothing is left to take back. */
export function takeBack<T extends object>(record: T, change: Pick<ImportChange, "from" | "to">): T {
  const out = { ...record } as Record<string, unknown>;
  const other = madeOther(record, change);
  let changed = false;
  for (const [k, to] of Object.entries(change.to)) {
    if (other && WITH_KIND.has(k)) continue;
    const now = record[k as keyof T];
    const from = change.from[k];
    let back = now as unknown;
    if (Array.isArray(to) && Array.isArray(now)) {
      const added = to.filter((x) => !Array.isArray(from) || !from.includes(x));
      const left = now.filter((x) => !added.includes(x));
      back = left.length > 0 ? left : undefined;
    } else if (same(now, to)) {
      back = from ?? undefined;
    }
    if (same(back, now)) continue;
    if (back === undefined) delete out[k];
    else out[k] = back;
    changed = true;
  }
  return changed ? (out as T) : record;
}

/** Two imports' changes to one record as one, for the later import to undo: back to what it was
 *  before the first. A field a person changed between the two goes back to theirs. Of a list, what either
 *  added: an undo can have left the older of the two to the later import before. */
export function joinChange(first: Pick<ImportChange, "from" | "to">, next: Pick<ImportChange, "from" | "to"> | undefined): Pick<ImportChange, "from" | "to"> {
  const from = { ...first.from };
  for (const k of Object.keys(next?.to ?? {})) if (!(k in first.to) || !same(next!.from[k], first.to[k])) from[k] = next!.from[k];
  const to = { ...first.to, ...next?.to };
  for (const [k, now] of Object.entries(first.to)) {
    if (!Array.isArray(now) || !Array.isArray(next?.to[k])) continue;
    const added = [first, next].flatMap((c) => (c.to[k] as unknown[]).filter((x) => !((c.from[k] ?? []) as unknown[]).includes(x)));
    to[k] = [...new Set([...now, ...(next.to[k] as unknown[])])];
    from[k] = (to[k] as unknown[]).filter((x) => !added.includes(x));
  }
  return { from, to };
}
