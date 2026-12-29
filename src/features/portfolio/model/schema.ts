// Storage schema: collection names + the secondary indexes that back our
// paginated/filtered reads. Bumping `version` triggers the IndexedDB upgrade.

import type { Entity, StorageSchema } from "../../../lib/storage/types";

export const DB_NAME = "portfolio";

export const Collections = {
  people: "people",
  accounts: "accounts",
  categories: "categories",
  transactions: "transactions",
  holdings: "holdings",
  holdingEvents: "holdingEvents",
  fxRates: "fxRates",
  settings: "settings",
  recurring: "recurring",
  // Device-local only: a short log of CSV imports so each can be undone. Stripped from
  // backups AND Drive sync (see store.stripLocal) — ephemeral, no long-term value.
  importBatches: "importBatches",
} as const;

/** PERSISTED: every id of a recurring rule and of its entries begins with this, on every device. Never
 *  change it. It has to sort after "app", the id of the settings row (see SCHEMA). */
export const RECURRING_PREFIX = "recurring:";

// NO secondary indexes: the store loads each collection fully into memory on
// init() (plain getAll by id) and does ALL filtering/sorting/grouping/aggregation
// in memory — a single family's data is tiny (even a decade of transactions is a
// few thousand rows). Secondary indexes were unused (no indexed read anywhere in
// the app), so they were only write-overhead. If the dataset ever outgrows memory,
// re-add the specific indexes AND wire the adapter's page()/indexed-getAll to use
// them (note: a transactions [accountId,date] index must also cover transfer
// DESTINATIONS, which the old account_date index missed). The adapter's generic
// index/pagination machinery stays — it's exercised by lib.test's own schema.
//
// The recurring rules are kept in the store of `settings`, not in one of their own: a new store needs a
// higher version, and then an older copy of the app in the same browser (another tab, a roll back) can't
// open its own data any more. An older copy reads only the first row there, which stays the settings row
// "app", keeps the store as it is on a restore, a merge and a load, and never sends any of it.
export const SCHEMA: StorageSchema = {
  version: 3,
  collections: [
    { name: Collections.people },
    { name: Collections.accounts },
    { name: Collections.categories },
    { name: Collections.transactions },
    { name: Collections.holdings },
    { name: Collections.holdingEvents },
    { name: Collections.fxRates },
    { name: Collections.settings },
    { name: Collections.recurring, within: { store: Collections.settings, prefix: RECURRING_PREFIX } },
    { name: Collections.importBatches },
  ],
};

/** The `schemaVersion` a snapshot or backup carries once its data holds a balance correction of
 *  its own type (backlog B28), which copies before v1.1.0 don't read (they count it as money
 *  leaving). Such a copy then loads the snapshot only after the user reviews it, rather than
 *  quietly on start. (Copies after v1.1.0 refuse a version above their own: `readDocument`.) Only
 *  the snapshot says it: the database on the device stays at `SCHEMA.version`, as raising that
 *  would stop an older copy in the same browser from opening its own data. */
export const CORRECTIONS_DOC_VERSION = 4;

/** The same once the data holds a recurring rule, which copies before it was there don't know. v1.2.0 and
 *  v1.3.0 refuse such a file for its version and for the collection alike, and say to update the app.
 *  v1.1.0, which doesn't look at the collections, then loads it only after the person has reviewed it. */
export const RECURRING_DOC_VERSION = 5;

/** The newest `schemaVersion` this build reads. */
export const KNOWN_DOC_VERSION = RECURRING_DOC_VERSION;

/** The `schemaVersion` a document of `data` carries: the lowest one that says what is in it. Without a rule
 *  and a correction of its own type that is `SCHEMA.version`, which older copies load as before. */
export function docSchemaVersion(data: Record<string, readonly Entity[]>): number {
  if (data[Collections.recurring]?.length) return RECURRING_DOC_VERSION;
  const txns = (data[Collections.transactions] ?? []) as readonly { type?: unknown }[];
  return txns.some((t) => t.type === "correction") ? CORRECTIONS_DOC_VERSION : SCHEMA.version;
}
