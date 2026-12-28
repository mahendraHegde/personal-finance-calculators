// The account form's interest terms: one rate or tiered bands (item 11), and when the terms
// change on an account that already earns interest, "from when?" (item 12). The rules live
// in `domain/interest-terms.ts`; this file holds the form state and draws it.
import { useMemo, useState } from "react";
import { formatMoney, todayIso } from "../../../lib/util/format";
import { effectiveRatePct } from "../../../lib/money/interest";
import { readNumber } from "../../../lib/util/number";
import {
  bandsSaveRate,
  changeDateError,
  historyOf,
  nextInterestHistory,
  olderCopyChangedRate,
  parseBands,
  sameSetting,
  type InterestSetting,
} from "../domain/interest-terms";
import { accountBalances } from "../domain/networth";
import { cashMovements } from "../domain/cash-link";
import type { Account, InterestPeriod, InterestTierMethod } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, Field, NumberInput, Select, TextInput } from "./components";
import { displayFx, makeFxAt } from "./helpers";

type Row = { upTo: string; ratePct: string };
const EMPTY_ROWS: Row[] = [
  { upTo: "", ratePct: "" },
  { upTo: "", ratePct: "" },
];
const showDate = (iso: string): string => iso.split("-").reverse().join("/");

const METHOD_OPTIONS = [
  { value: "parts", label: "Each rate on its own part of the balance" },
  { value: "whole", label: "One rate on the whole balance" },
];

function describe(p: InterestPeriod): string {
  if (!p.bands || p.bands.length === 0) return `${p.ratePct}%`;
  const parts = p.bands.map((b, i) => {
    const lower = i === 0 ? undefined : p.bands![i - 1].upTo;
    const range = b.upTo === undefined ? `above ${lower}` : lower === undefined ? `up to ${b.upTo}` : `${lower} to ${b.upTo}`;
    return `${range} at ${b.ratePct}%`;
  });
  return `${parts.join(", ")} (${p.tierMethod === "whole" ? "one rate on the whole balance" : "each rate on its part"})`;
}

/** Form state for the interest terms of `initial` (undefined for a new account). `currency`
 *  and `openingBalance` are the form's live values, for a new account's balance. */
export function useInterestTerms(initial: Account | undefined, currency: string, openingBalance: string) {
  const { state } = usePortfolio();
  const today = todayIso();
  // What the form starts from: the stored history, else the one plain rate.
  const start = useMemo<InterestPeriod[] | undefined>(() => {
    if (!initial) return undefined;
    const h = historyOf(initial);
    if (h.length > 0) return h;
    return initial.interest ? [{ from: "", ratePct: initial.interest.ratePct }] : undefined;
  }, [initial]);
  const olderChanged = initial ? olderCopyChangedRate(initial) : false;
  // An older copy's rate is what the account follows now, so the form opens on it.
  const shown: InterestPeriod | undefined = olderChanged
    ? { from: "", ratePct: initial!.interest!.ratePct }
    : start?.[start.length - 1];

  const [history, setHistory] = useState(start);
  const [kind, setKind] = useState<"single" | "tiers">(shown?.bands ? "tiers" : "single");
  const [rate, setRate] = useState(shown && !shown.bands ? String(shown.ratePct) : "");
  const [rows, setRows] = useState<Row[]>(
    shown?.bands ? shown.bands.map((b) => ({ upTo: b.upTo === undefined ? "" : String(b.upTo), ratePct: String(b.ratePct) })) : EMPTY_ROWS,
  );
  const [method, setMethod] = useState<InterestTierMethod>(shown?.tierMethod ?? "parts");
  const [changeKind, setChangeKind] = useState<"new" | "correct">("new");
  // An older copy's change has no date: the user must give one (or choose "Correct").
  const [from, setFrom] = useState(olderChanged ? "" : today);

  // The balance bands are judged on: this account's balance today, or a new account's opening
  // balance.
  const balance = useMemo(() => {
    if (!initial) return Math.max(0, readNumber(openingBalance) ?? 0);
    const { fx, base } = displayFx(state);
    const moved = cashMovements(state.holdings, state.holdingEvents, state.accounts, today);
    return accountBalances(state.accounts, state.transactions, makeFxAt(state.fxRates, base, fx), today, moved).get(initial.id) ?? 0;
  }, [initial, openingBalance, state, today]);

  const parsed = kind === "tiers" ? parseBands(rows) : undefined;
  const single = readNumber(rate) ?? 0;
  const setting: InterestSetting | undefined =
    kind === "single"
      ? single > 0
        ? { ratePct: single }
        : undefined
      : parsed?.bands
        ? { ratePct: bandsSaveRate(parsed.bands, method, balance), bands: parsed.bands, tierMethod: method }
        : undefined;
  const last = history?.[history.length - 1];
  const changed = setting !== undefined && last !== undefined && !sameSetting(last, setting);
  const dateError = changed && changeKind === "new" && history ? changeDateError(history, from) : undefined;
  const error = parsed?.error ?? dateError;

  /** What to save when interest is on: the `interest.ratePct` (as text, for
   *  composeAccountExtras) and the history. Undefined when there's no usable setting (a
   *  single rate at or below 0 saves with no interest, as before). */
  const compose = (): { rate: string; history: InterestPeriod[] | undefined } | undefined => {
    if (!setting) return undefined;
    const r = nextInterestHistory(history, setting, changeKind === "new" ? { kind: "new", from } : { kind: "correct" });
    return { rate: String(r.ratePct), history: r.history };
  };

  const view = (
    <>
      {olderChanged && (
        <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-800">
          A device with an older version of the app changed this rate to {initial!.interest!.ratePct}% and couldn't record
          from when, so for now {initial!.interest!.ratePct}% applies to all dates. Pick the date it started below and save.
        </p>
      )}
      <div className="mt-2">
        <Field
          label="Rate"
          info="One rate on the whole balance, or tiers: different rates for different parts of the balance, as many savings accounts pay."
        >
          <Select
            value={kind}
            onChange={(v) => setKind(v as "single" | "tiers")}
            options={[
              { value: "single", label: "One rate" },
              { value: "tiers", label: "Rate by balance (tiers)" },
            ]}
          />
        </Field>
      </div>
      {kind === "single" ? (
        <div className="mt-2">
          <Field label="Interest rate (% p.a.)">
            <NumberInput value={rate} onChange={setRate} placeholder="e.g. 3.5" />
          </Field>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          {rows.map((r, i) => {
            const isLast = i === rows.length - 1;
            const lower = i === 0 ? "0" : rows[i - 1].upTo || "…";
            return (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-start gap-2">
                {isLast ? (
                  <Field label={`Band ${i + 1}`}>
                    <p className="py-2 text-sm text-slate-600">Above {lower}</p>
                  </Field>
                ) : (
                  <Field label={`Band ${i + 1} up to`}>
                    <NumberInput
                      currency={currency}
                      value={r.upTo}
                      onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, upTo: v } : x)))}
                      placeholder={`e.g. ${i === 0 ? "100000" : "2500000"}`}
                    />
                  </Field>
                )}
                <Field label="Rate (% p.a.)">
                  <NumberInput
                    value={r.ratePct}
                    onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, ratePct: v } : x)))}
                    placeholder="e.g. 3"
                  />
                </Field>
                <Button
                  variant="ghost"
                  className="mt-5" // level with the boxes, under their names
                  disabled={rows.length <= 2}
                  onClick={() => {
                    // Removing the last band makes the one before it open-ended.
                    const next = rows.filter((_, j) => j !== i);
                    next[next.length - 1] = { ...next[next.length - 1], upTo: "" };
                    setRows(next);
                  }}
                >
                  Remove
                </Button>
              </div>
            );
          })}
          <Button variant="ghost" onClick={() => setRows([...rows.slice(0, -1), { upTo: "", ratePct: "" }, rows[rows.length - 1]])}>
            Add band
          </Button>
          <Field
            label="How the bands apply"
            info="Each rate on its own part: up to 1L at 3% and above 1L at 5% pays 3% on the first 1L and 5% on the rest. One rate on the whole balance: the rate of the band the balance is in, on all of it."
          >
            <Select value={method} onChange={(v) => setMethod(v as InterestTierMethod)} options={METHOD_OPTIONS} />
          </Field>
          <p className="text-xs text-slate-400">
            Bands are in this account's currency, lowest first; the last one covers everything above. Interest is worked out
            on each day's balance, so it follows the bands as the balance moves. Not covered: a broker that sets the rate by
            the total value of your account rather than the cash in it.
          </p>
          {setting?.bands && balance > 0 && (
            <p className="text-xs text-slate-600">
              On today's balance of {formatMoney(balance, currency)} this pays{" "}
              {Math.round(effectiveRatePct(balance, { from: "", ...setting }) * 100) / 100}% a year.
            </p>
          )}
        </div>
      )}
      {changed && (
        <fieldset className="mt-2 rounded border border-slate-200 p-2">
          <legend className="px-1 text-xs font-medium text-slate-600">This changes the rate. From when?</legend>
          <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700">
            <input type="radio" checked={changeKind === "new"} onChange={() => setChangeKind("new")} />
            A new rate from
          </label>
          {changeKind === "new" && <TextInput type="date" value={from} onChange={setFrom} ariaLabel="New rate starts on" clearWhilePartial />}
          <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700">
            <input type="radio" checked={changeKind === "correct"} onChange={() => setChangeKind("correct")} />
            Correct the current rate (a typo: it keeps its start date)
          </label>
          <p className="text-xs text-slate-400">
            Interest before the new rate's date keeps the rate it had then.
          </p>
        </fieldset>
      )}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      {history && history.length > 1 && (
        <div className="mt-2">
          <p className="text-xs font-medium text-slate-600">Rate history</p>
          <ul className="mt-1 space-y-1">
            {history.map((p, i) => (
              <li key={`${p.from}-${i}`} className="flex items-center justify-between gap-2 text-xs text-slate-600">
                <span>
                  {i === 0 ? "From the start" : `From ${showDate(p.from)}`}: {describe(p)}
                </span>
                {history.length > 1 && (
                  <Button variant="ghost" onClick={() => setHistory(history.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-400">
            Removing an entry lets the one before it run on; removing the first lets the next cover the earlier dates too. To move
            the latest rate's date, remove it and set the rate again from the right date. Nothing changes until you save.
          </p>
        </div>
      )}
    </>
  );

  return { view, error, compose, rateText: rate, kind };
}
