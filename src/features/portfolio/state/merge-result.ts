// What a merge writes, worked out in one place: the merge itself (`SyncController.commitMerge`) and
// the figures its dialog shows before the person taps Merge (`ui/merge-figures.ts`) both use it, so
// what the dialog says the merge does is what the merge does.

import type { FxTable } from "../../../lib/money/currency";
import type { Keyed } from "../../../lib/sync/diff";
import { applyChoices, type ConflictChoice, type DeletionChoice, type MergePlan } from "../../../lib/sync/merge";
import { withDuePayments } from "../domain/autopay";
import { Collections } from "../model/schema";
import type { Account, Transaction } from "../model/types";

export interface MergeResult {
  /** Every collection the merge writes, by name. */
  data: Record<string, Keyed[]>;
  /** How many card payments that fell due the merge records (BUG-81). */
  paymentsRecorded: number;
}

/**
 * The plan with the person's choices applied, and the card payments that fell due by `asOf`
 * recorded from the card settings and charges the merge writes (BUG-81): auto-pay is held while
 * the review is open, so they haven't been recorded from this device's old settings, and recorded
 * in a write of their own after the merge they would end the offer to undo it. `stamp` is the edit
 * time and author they get.
 */
export function mergeResult(
  plan: MergePlan,
  choices: Record<string, ConflictChoice>,
  deletionChoices: Record<string, DeletionChoice>,
  opts: { asOf: string; fx: FxTable | undefined; stamp: { updatedAt: string; author?: string } },
): MergeResult {
  const chosen = applyChoices(plan, choices, deletionChoices);
  const txns = (chosen[Collections.transactions] ?? []) as Transaction[];
  const paid = withDuePayments((chosen[Collections.accounts] ?? []) as Account[], txns, opts.asOf, opts.fx, opts.stamp);
  const data = paid === txns ? chosen : { ...chosen, [Collections.transactions]: paid as unknown as Keyed[] };
  // `withDuePayments` keeps every row it was given and adds the new payments at the end, so the
  // difference is the number of payments recorded.
  return { data, paymentsRecorded: paid.length - txns.length };
}
