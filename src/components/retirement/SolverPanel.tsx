import { Target } from "lucide-react";
import { useState } from "react";
import type { MonteCarloParams } from "../../types/retirement";
import type { GapSolution, LeverResult } from "../../utils/retirementSolver";
import { numberProblem, readNumber } from "../../lib/util/number";
import { formatCurrency, formatPct, stepped } from "./format";
import { HELP } from "./help";
import type { RetirementWorkerClient } from "./workerClient";
import { Field, Section } from "./ui";

export function SolverPanel({
  client,
  params,
  target,
  onTarget,
  plannedRetirementAge,
  alreadyRetired,
  currentAge,
  stopSavingAge,
  savingStopped,
  currentSpend,
  expenseType,
}: {
  client: RetirementWorkerClient | null;
  params: MonteCarloParams;
  target: number;
  onTarget: (t: number) => void;
  plannedRetirementAge: number;
  alreadyRetired: boolean;
  currentAge: number;
  // Age monthly saving stops at (the retirement age when no stop age is set),
  // and whether it has already stopped (stop age at or below today's age).
  stopSavingAge: number;
  savingStopped: boolean;
  currentSpend: number;
  expenseType: "monthly" | "yearly";
}) {
  // The target box edits freely and is clamped to 50 to 99% when you leave
  // it or press Enter (clamping on every keystroke made "95" impossible to
  // type).
  const [targetText, setTargetText] = useState<string | null>(null);
  const problem = targetText === null ? undefined : numberProblem(targetText);
  // The target as typed (clamped), or the saved one if nothing is pending.
  const effectiveTarget = (): number => {
    const v = targetText === null ? null : readNumber(targetText);
    return v === null ? target : Math.min(0.99, Math.max(0.5, v / 100));
  };
  const commitTarget = () => {
    // Text that can't be read stays, with its message, and the button is off until it can.
    if (targetText === null || problem) return;
    onTarget(effectiveTarget());
    setTargetText(null);
  };
  const [result, setResult] = useState<{ solution: GapSolution; forParams: MonteCarloParams; forTarget: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale = result !== null && (result.forParams !== params || result.forTarget !== target);
  const per = expenseType === "monthly" ? "a month" : "a year";

  const run = () => {
    if (!client) return;
    const forTarget = effectiveTarget();
    commitTarget();
    setRunning(true);
    setError(null);
    const forParams = params;
    client.run({ kind: "solve", params: forParams, target: forTarget }).then(
      (solution) => {
        setResult({ solution, forParams, forTarget });
        setRunning(false);
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setRunning(false);
      },
    );
  };

  const s = result?.solution;
  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <Target size={20} />
          What would it take?
        </span>
      }
      help={HELP.solver}
      helpLabel="What would it take?"
      tone="bg-cyan-50 text-cyan-800"
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Target success rate %" help={HELP.solverTarget}>
          {(id) => (
            <input
              id={id}
              type="text"
              inputMode={problem ? "text" : "decimal"}
              aria-invalid={problem ? true : undefined}
              value={targetText ?? String(Math.round(target * 100))}
              onChange={(e) => setTargetText(e.target.value)}
              onBlur={commitTarget}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTarget();
                if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !problem) {
                  e.preventDefault();
                  setTargetText(stepped(targetText ?? String(Math.round(target * 100)), e.key === "ArrowUp" ? 1 : -1, 50, 99));
                }
              }}
              className={`w-24 rounded border bg-white p-2 text-sm ${problem ? "border-red-500" : "border-gray-300"}`}
            />
          )}
        </Field>
        <button
          type="button"
          onClick={run}
          disabled={!client || running || problem !== undefined}
          className="rounded-md bg-cyan-700 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-800 disabled:opacity-50"
        >
          {running ? "Working it out…" : result ? "Recalculate" : "Work it out"}
        </button>
      </div>
      {problem && (
        <p role="alert" className="mt-1 text-xs text-red-700">
          {problem}. Correct the target and you can work it out.
        </p>
      )}
      {error && <p className="mt-3 text-sm text-red-700">Couldn't finish: {error}</p>}
      {s && (
        <div className={`mt-4 space-y-3 text-sm ${stale ? "opacity-50" : ""}`}>
          {stale && (
            <p className="text-xs font-medium text-amber-700">
              Your inputs changed since this was worked out. Recalculate to update.
            </p>
          )}
          <p className="text-gray-700">
            Right now {formatPct(s.currentSuccess, 0)} of simulated futures last
            to your plan age; the target is {formatPct(s.targetSuccess, 0)}.
            Each option below is on its own, with everything else unchanged.
          </p>
          <SolverRow
            title="Save more each month"
            body={
              s.extraMonthlySaving === null
                ? alreadyRetired
                  ? "Not possible: you're already retired, so there's nothing left to save."
                  : savingStopped
                    ? `Not possible: your monthly saving stops at age ${stopSavingAge}, which is now. Set a later stop age, or clear it, to see this option.`
                    : "Saving more alone can't reach the target (it would take over ₹50 lakh a month)."
                : s.extraMonthlySaving.value === 0
                  ? "No extra saving needed: you're already on target."
                  : `Invest ${formatCurrency(s.extraMonthlySaving.value)} more a month until ${
                      stopSavingAge < plannedRetirementAge ? `age ${stopSavingAge}, when your saving stops` : "retirement"
                    } (invested like your current monthly savings) → ${formatPct(s.extraMonthlySaving.success, 0)}.`
            }
          />
          <SolverRow
            title="Retire at a different age"
            body={
              s.earliestRetirementAge === null
                ? "Retiring later alone can't reach the target before your plan age."
                : s.earliestRetirementAge.value < plannedRetirementAge
                  ? `You could retire as early as ${s.earliestRetirementAge.value} (planned ${plannedRetirementAge}) → ${formatPct(s.earliestRetirementAge.success, 0)}.`
                  : s.earliestRetirementAge.value === plannedRetirementAge
                    ? `Your planned age of ${plannedRetirementAge} is the earliest that meets the target.`
                    : `Retire at ${s.earliestRetirementAge.value} instead of ${plannedRetirementAge} → ${formatPct(s.earliestRetirementAge.success, 0)}.`
            }
          />
          <SolverRow
            title="Stop saving earlier"
            body={stopSavingLine({
              lever: s.earliestStopSavingAge,
              alreadyRetired,
              hasSaving: params.monthlySavingsBuckets.some((b) => b.amount > 0),
              currentAge,
              stopSavingAge,
              plannedRetirementAge,
              savingStopped,
            })}
          />
          <SolverRow
            title="Spend a different amount"
            body={
              s.maxSpend === null
                ? "Cutting spending alone can't reach the target: your one-time goals or healthcare costs are too large even with no other spending."
                : `Spend up to ${formatCurrency(s.maxSpend.value)} ${per} at today's prices (now ${formatCurrency(currentSpend)}) → ${formatPct(s.maxSpend.success, 0)}.`
            }
          />
          <p className="text-xs text-gray-500">
            Each try uses {s.iterations.toLocaleString("en-IN")} simulated futures, so these
            can differ from the main simulation by a point or two.
          </p>
        </div>
      )}
    </Section>
  );
}

// The "Stop saving earlier" line (coast FIRE): the earliest age all monthly
// saving can stop with the plan still on target.
function stopSavingLine({
  lever,
  alreadyRetired,
  hasSaving,
  currentAge,
  stopSavingAge,
  plannedRetirementAge,
  savingStopped,
}: {
  lever: LeverResult | null;
  alreadyRetired: boolean;
  hasSaving: boolean;
  currentAge: number;
  stopSavingAge: number;
  plannedRetirementAge: number;
  /** The stop age set is today's age or earlier: no more saving is counted. */
  savingStopped: boolean;
}): string {
  if (alreadyRetired) return "Not possible: you're already retired, so there's no saving to stop.";
  if (!hasSaving) return "You have no monthly savings to stop.";
  if (lever === null) return `No stop age from now until you retire at ${plannedRetirementAge} reaches the target.`;
  const v = lever.value;
  const pct = formatPct(lever.success, 0);
  if (savingStopped) {
    if (v <= currentAge) return `Your saving has already stopped, and the plan still meets the target → ${pct}.`;
    return v === plannedRetirementAge
      ? `Your saving has already stopped. To meet the target, keep saving until you retire at ${plannedRetirementAge} → ${pct}.`
      : `Your saving has already stopped. To meet the target, keep saving until ${v} → ${pct}.`;
  }
  const coast = stopSavingAge < plannedRetirementAge;
  const now = coast ? `now you stop at ${stopSavingAge}` : `now you save until you retire at ${plannedRetirementAge}`;
  if (v < stopSavingAge)
    return v === currentAge
      ? `You could stop all monthly saving now and still reach the target (${now}) → ${pct}.`
      : `You could stop all monthly saving at ${v} (${now}) → ${pct}.`;
  if (v === stopSavingAge)
    return coast
      ? `Your stop age of ${stopSavingAge} is the earliest that meets the target.`
      : `You need to keep saving until you retire at ${plannedRetirementAge} to meet the target.`;
  return v === plannedRetirementAge
    ? `Keep saving until you retire at ${plannedRetirementAge} instead of stopping at ${stopSavingAge} → ${pct}.`
    : `Keep saving until ${v} instead of stopping at ${stopSavingAge} → ${pct}.`;
}

function SolverRow({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded border border-cyan-100 bg-white p-3">
      <div className="text-xs font-semibold uppercase text-cyan-800">{title}</div>
      <div className="mt-1 text-gray-800">{body}</div>
    </div>
  );
}
