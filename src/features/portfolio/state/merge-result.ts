// What a merge writes, worked out in one place: the merge itself (`SyncController.commitMerge`) and
// the figures its dialog shows before the person taps Merge (`ui/merge-figures.ts`) both use it, so
// what the dialog says the merge does is what the merge does.

import type { FxTable } from "../../../lib/money/currency";
import type { Keyed } from "../../../lib/sync/diff";
import { applyChoices, conflictKey, type ConflictChoice, type DeletionChoice, type MergePlan } from "../../../lib/sync/merge";
import { withArrived, withDuePayments } from "../domain/autopay";
import { withDueRecurring, withoutPayments } from "../domain/recurring";
import { correctionContext, withCorrectionsConverted } from "../domain/corrections";
import { inKnownCurrency } from "../domain/other-currency";
import { Collections } from "../model/schema";
import type { Account, Category, HoldingEvent, Person, RecurringRule, Transaction } from "../model/types";

export interface MergeResult {
  /** Every collection the merge writes, by name. */
  data: Record<string, Keyed[]>;
  /** How many card payments that fell due the merge records (BUG-81). */
  paymentsRecorded: number;
  /** How many payments of recurring rules that fell due the merge records. */
  recurringRecorded: number;
  /** How many balance corrections still in the old form the merge converts (B28). */
  correctionsConverted: number;
}

/**
 * The plan with the person's choices applied, the recurring payments that fell due by `asOf` added by
 * the rules the merge writes, and then the card payments that fell due by then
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
  const recurring = recurringDue(plan, chosen, deletionChoices, opts.asOf, opts.stamp.updatedAt, opts.fx);
  const known = inKnownCurrency(plan, accounts, recurring.transactions, opts.stamp.updatedAt);
  const paid = withDuePayments(accounts, withArrived(accounts, known, opts.asOf, opts.fxAt, opts.stamp.updatedAt), opts.asOf, opts.fx, opts.stamp);
  const fixed = withCorrectionsConverted(paid, ctx, opts.stamp);
  const data = {
    ...chosen,
    ...(fixed === txns ? {} : { [Collections.transactions]: fixed as unknown as Keyed[] }),
    ...(recurring.rules ? { [Collections.recurring]: recurring.rules as Keyed[] } : {}),
  };
  // `withDuePayments` keeps every row it was given and adds the new payments at the end, so the
  // difference is the number of payments recorded.
  const converted = fixed === paid ? 0 : fixed.reduce((n, t, i) => (t !== paid[i] ? n + 1 : n), 0);
  return { data, paymentsRecorded: paid.length - txns.length - recurring.added, recurringRecorded: recurring.added, correctionsConverted: converted };
}

/** The rules and entries of the merged data with what is due added. What became of a payment that one device
 *  deleted is worked out there too (`becameOf`), by what both devices list. Here only what the person chose to
 *  delete now: that goes for the payment, however the entry went on the other device. */
function recurringDue(plan: MergePlan, chosen: Record<string, Keyed[]>, choices: Record<string, DeletionChoice>, asOf: string, at: string, fx: FxTable | undefined): { rules?: RecurringRule[]; transactions: Transaction[]; added: number } {
  const transactions = (chosen[Collections.transactions] ?? []) as Transaction[];
  const rules = (chosen[Collections.recurring] ?? []) as RecurringRule[];
  if (rules.length === 0) return { transactions, added: 0 };
  const gone = new Set((plan.deletions ?? []).filter((d) => d.collection === Collections.transactions && choices[conflictKey(d)] === "delete").map((d) => d.id));
  if (gone.size > 0) for (const t of transactions) gone.delete(t.id);
  const settled = new Map(withoutPayments(rules, transactions, gone, asOf, at).map((r) => [r.id, r]));
  const known = settled.size > 0 ? rules.map((r) => settled.get(r.id) ?? r) : rules;
  const due = withDueRecurring(known, (chosen[Collections.accounts] ?? []) as Account[], transactions, asOf, at, {
    people: (chosen[Collections.people] ?? []) as Person[],
    categories: (chosen[Collections.categories] ?? []) as Category[],
    settings: { deletions: plan.listed },
    fx,
  });
  const next = due?.rules ?? known;
  return { ...(next === rules ? {} : { rules: next }), transactions: due?.transactions ?? transactions, added: due?.added.length ?? 0 };
}
