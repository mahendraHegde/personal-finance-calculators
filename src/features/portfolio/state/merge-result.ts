// What a merge writes, worked out in one place: the merge itself (`SyncController.commitMerge`) and
// the figures its dialog shows before the person taps Merge (`ui/merge-figures.ts`) both use it, so
// what the dialog says the merge does is what the merge does.

import type { FxTable } from "../../../lib/money/currency";
import type { Keyed } from "../../../lib/sync/diff";
import { applyChoices, type ConflictChoice, type DeletionChoice, type MergePlan } from "../../../lib/sync/merge";
import { withArrived, withDuePayments } from "../domain/autopay";
import { correctionContext, withCorrectionsConverted } from "../domain/corrections";
import { inKnownCurrency } from "../domain/other-currency";
import { Collections } from "../model/schema";
import type { Account, HoldingEvent, Transaction } from "../model/types";

export interface MergeResult {
  /** Every collection the merge writes, by name. */
  data: Record<string, Keyed[]>;
  /** How many card payments that fell due the merge records (BUG-81). */
  paymentsRecorded: number;
  /** How many balance corrections still in the old form the merge converts (B28). */
  correctionsConverted: number;
}

/**
 * The plan with the person's choices applied, and the card payments that fell due by `asOf`
 * recorded from the card settings and charges the merge writes (BUG-81): auto-pay is held while
 * the review is open, so they haven't been recorded from this device's old settings, and recorded
 * in a write of their own after the merge they would end the offer to undo it. For the same
 * reason, when the merged data is converted (B28), the balance corrections still in the old form
 * in it are converted here rather than by `CorrectionConverter` afterwards. `fx` are today's rates and
 * `fxAt` those of a day. `stamp` is the edit time and author the payments get.
 */
export function mergeResult(
  plan: MergePlan,
  choices: Record<string, ConflictChoice>,
  deletionChoices: Record<string, DeletionChoice>,
  opts: { asOf: string; fx: FxTable | undefined; fxAt: (date: string) => FxTable; stamp: { updatedAt: string; author?: string } },
): MergeResult {
  const chosen = applyChoices(plan, choices, deletionChoices);
  const txns = (chosen[Collections.transactions] ?? []) as Transaction[];
  const accounts = (chosen[Collections.accounts] ?? []) as Account[];
  const ctx = correctionContext(accounts, (chosen[Collections.holdingEvents] ?? []) as HoldingEvent[]);
  const known = inKnownCurrency(plan, accounts, txns, opts.stamp.updatedAt);
  const paid = withDuePayments(accounts, withArrived(accounts, known, opts.asOf, opts.fxAt, opts.stamp.updatedAt), opts.asOf, opts.fx, opts.stamp);
  const fixed = withCorrectionsConverted(paid, ctx, opts.stamp);
  const data = fixed === txns ? chosen : { ...chosen, [Collections.transactions]: fixed as unknown as Keyed[] };
  // `withDuePayments` keeps every row it was given and adds the new payments at the end, so the
  // difference is the number of payments recorded.
  const converted = fixed === paid ? 0 : fixed.reduce((n, t, i) => (t !== paid[i] ? n + 1 : n), 0);
  return { data, paymentsRecorded: paid.length - txns.length, correctionsConverted: converted };
}
