// The review of a backup restore: the list of what it changes, and the restore itself, read and
// written against the same data (BUG-74). Outside Settings.tsx so it can be tested without a
// renderer, and so the two places that restore a backup can't come to differ.

import type { SnapshotDoc } from "../model/types";
import type { PortfolioStore } from "../state/store";
import { diffDatasets, type DatasetDiff } from "../../../lib/sync/diff";

/** Reads this device's data and its data counter together, and returns what restoring `doc`
 *  changes and the restore to run once the person confirms. The restore writes nothing, and says
 *  so, when any data was written after the list was read: an edit, an import or a sync that loaded
 *  something, in this tab or another. `adopt` (what the password of an encrypted file means for
 *  this device's own) runs only once the data is written. */
export async function reviewRestore(
  store: PortfolioStore,
  doc: SnapshotDoc,
  adopt?: () => Promise<void>,
): Promise<{ diff: DatasetDiff; restore: () => Promise<void> }> {
  const { doc: local, fingerprint } = await store.exportWithFingerprint();
  return {
    diff: diffDatasets(local.data, doc.data),
    restore: async () => {
      // Restored state should be publishable, so it stays unsynced. What it removes is remembered
      // as deleted, so another device's merge doesn't bring it back unasked (BUG-04).
      await store.applyDocument(doc, { dirty: true, recordRemoved: true, expectDataSeq: fingerprint.dataSeq });
      if (adopt) await adopt(); // the password part, only now
    },
  };
}
