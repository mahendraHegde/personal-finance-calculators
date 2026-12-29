// What each record points at, for a merge (BUG-03): a record one device deleted stays while a
// record that stays in the merge still points at it, as the app's own deletes refuse to leave one
// pointing at nothing (deletePerson, deleteAccount and deleteCategory refuse; deleteHolding takes
// its trades with it).
//
// And what a record is part of: a trade is deleted with its investment (deleteHolding), so an
// investment a merge keeps brings back the trades deleted with it, not only some of them. A rule's payments
// go in one write with it only by a restore from before it (`deleteRecurring` refuses while there are any).
//
// Not here: a deposit sale's `txnId`. The app lets that entry be deleted while the sale stays (see
// `HoldingEvent.txnId`), so a merge has no reason to keep it either.

import type { Keyed } from "../../../lib/sync/diff";
import { Collections } from "../model/schema";
import { parseRecurringId } from "./recurring";

/** `[collection, id]` for every record `record` points at. Reads the fields untyped: a record from
 *  another device's snapshot is not checked against this build's types. */
export function recordRefs(collection: string, record: Keyed): [string, string][] {
  const r = record as unknown as Record<string, unknown>;
  const out: [string, string][] = [];
  const to = (target: string, id: unknown): void => {
    if (typeof id === "string" && id !== "") out.push([target, id]);
  };
  switch (collection) {
    case Collections.accounts:
      to(Collections.people, r.personId);
      // A card paid automatically from another account (see `AutopayTerms.fromAccountId`).
      if (r.autopay && typeof r.autopay === "object") to(Collections.accounts, (r.autopay as Record<string, unknown>).fromAccountId);
      break;
    case Collections.categories:
      to(Collections.categories, r.parentId);
      break;
    case Collections.transactions:
      to(Collections.accounts, r.accountId);
      to(Collections.accounts, r.transferToAccountId);
      to(Collections.categories, r.categoryId);
      to(Collections.people, r.personId);
      if (Array.isArray(r.sharedWith)) for (const p of r.sharedWith) to(Collections.people, p);
      // A payment on record keeps its rule, as `deleteRecurring` does.
      to(Collections.recurring, parseRecurringId(record.id)?.ruleId);
      break;
    case Collections.recurring:
      for (const t of Array.isArray(r.terms) ? (r.terms as Record<string, unknown>[]) : []) {
        to(Collections.accounts, t.accountId);
        to(Collections.people, t.personId);
        to(Collections.categories, t.categoryId);
        if (Array.isArray(t.sharedWith)) for (const p of t.sharedWith) to(Collections.people, p);
      }
      break;
    case Collections.holdings:
      to(Collections.people, r.personId);
      to(Collections.accounts, r.accountId);
      to(Collections.accounts, r.cashAccountId);
      break;
    case Collections.holdingEvents:
      to(Collections.holdings, r.holdingId);
      break;
  }
  return out;
}

/** The record `record` is part of, deleted together with it: a trade's investment, a payment's rule. */
export function recordWhole(collection: string, record: Keyed): [string, string] | undefined {
  if (collection === Collections.transactions) {
    const of = parseRecurringId(record.id);
    return of && [Collections.recurring, of.ruleId];
  }
  const holdingId = (record as unknown as Record<string, unknown>).holdingId;
  return collection === Collections.holdingEvents && typeof holdingId === "string" && holdingId !== ""
    ? [Collections.holdings, holdingId]
    : undefined;
}
