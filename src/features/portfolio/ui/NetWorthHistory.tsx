// "Net worth over time" on the Dashboard (B05): net worth at each month end and the money put in, as two
// lines. A tap picks a month and shows its figures. The same figures are in a table behind the chart.

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { InfoTip } from "../../../components/retirement/ui";
import { useMeasuredWidth } from "../../../components/useMeasuredWidth";
import { formatMoney, withoutResidue } from "../../../lib/util/format";
import type { HistoryPoint } from "../domain/networth-history";
import type { ID } from "../model/types";
import { moneyLabel, moneyTicks, monthLong, monthTicks } from "./chart-ticks";
import { ApproxRatesNote, Button, EmptyState } from "./components";
import { PALETTE, plural } from "./helpers";

const NET_WORTH = PALETTE[0];
const PUT_IN = PALETTE[2];
const HEIGHT = 200;
const PAD = { top: 10, right: 8, bottom: 24 };
/** Beside the plot: room for the longest amount, at about 6.2 px a letter. */
const besides = (labels: readonly string[]): number => 10 + 6.2 * Math.max(5, ...labels.map((l) => l.length));

const HELP =
  "Your net worth on the last day of each month since your first record, and today. It is worked out from your records as they " +
  "are now, so correcting an old entry changes its month, and nothing extra is saved. An investment counts at the last value the " +
  "app had by then, plus what you bought and less what you sold since. Before its first value it counts at what you paid for it, " +
  "so what it had gained by then is missing: the line is dashed there. An opening balance counts from its \"As of\" day, or from the " +
  "account's first entry if that is earlier or there is no such day. Entries marked \"reporting only\" move no balance, so they " +
  "aren't in the line, and entries dated after today are only in today's figures. Money in another currency counts at the exchange " +
  "rate of the month's last day.";
const PUT_IN_HELP =
  "What you brought in: what your accounts started with, plus income, less spending, and what you paid for investments that no " +
  "account here paid for, less what they paid you outside your accounts. Moving money between your own accounts, or into an " +
  "investment, adds nothing. Interest and dividends entered as income count as money put in, and so does what \"Correct the balance\" adds. " +
  "An investment whose cost isn't known counts here at its value.";
const GROWTH_HELP =
  "Net worth less the money you put in: gains and losses of investments, their dividends, estimated interest, and what currencies " +
  "did, less fees.";

/** The table shows a year at first, and one more at each "Load more". */
const PAGE = 12;

/** A month's figures as they are shown, in the order of the table. Each is a long dash, as elsewhere in the
 *  app, in a month that has none. So is growth where a wallet's old value stands beside new money. */
function figures(p: HistoryPoint, base: string): { netWorth: string; putIn: string; growth: string; cash: string; investments: string; debts: string } {
  const money = (v: number | null): string => (v === null || p.total === null ? "\u2014" : formatMoney(withoutResidue(v), base));
  const growth = p.total === null || p.putIn === null || p.overtaken.length > 0 ? null : withoutResidue(p.total - p.putIn);
  return {
    netWorth: money(p.total),
    putIn: money(p.putIn),
    growth: `${growth !== null && growth > 0 ? "+" : ""}${money(growth)}`,
    cash: money(p.cash),
    investments: money(p.investments),
    debts: money(p.debts),
  };
}

interface Props {
  points: readonly HistoryPoint[];
  base: string;
  nameOf: (holding: ID) => string;
  /** How many investments no month counts, as they were stopped without a sale. */
  stopped: number;
  fetching: boolean;
}

export function NetWorthHistory({ points, base, nameOf, stopped, fetching }: Props) {
  // The month picked, by its date, so that it stays when the line gets longer. None: today.
  const [picked, setPicked] = useState<string | null>(null);
  // The month under the mouse, shown as long as the mouse is there.
  const [under, setUnder] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const at = picked === null ? -1 : points.findIndex((p) => p.date === picked);
  const index = under !== null && under < points.length ? under : at < 0 ? points.length - 1 : at;
  const p = points[index]!;
  /** The month at `i`, or the nearest there is. */
  const pick = (i: number): void => setPicked(i >= points.length - 1 ? null : points[Math.max(0, i)]!.date);
  const nameOfPoint = (i: number): string => (i === points.length - 1 ? "Today" : `End of ${monthLong(points[i]!.date)}`);
  const shown = figures(p, base);
  const missing = p.without.filter((id) => !p.ahead.includes(id));
  const names = (ids: readonly ID[]): string => ids.slice(0, 5).map(nameOf).join(", ") + (ids.length > 5 ? ` and ${ids.length - 5} more` : "");

  if (points.every((x) => x.total === 0 && x.putIn === 0)) return <EmptyState>Nothing to show yet. It takes an account with a balance, or an investment with a value, in a currency that has an exchange rate.</EmptyState>;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" className="flex min-h-11 min-w-11 items-center justify-center" label="Month before" atEnd={index === 0} onClick={() => pick(index - 1)}>
          <ChevronLeft size={18} />
        </Button>
        <div className="flex items-center text-sm font-medium text-slate-700">
          <span role="status">{nameOfPoint(index)}</span>
          <InfoTip large label="Net worth over time" text={HELP} />
        </div>
        <Button variant="ghost" className="flex min-h-11 min-w-11 items-center justify-center" label="Month after" atEnd={index === points.length - 1} onClick={() => pick(index + 1)}>
          <ChevronRight size={18} />
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
        <Figure name="Net worth" value={shown.netWorth} />
        <Figure name="Money put in" value={shown.putIn} help={PUT_IN_HELP} />
        <Figure name="Growth" value={shown.growth} help={GROWTH_HELP} />
        <Figure name="In accounts" value={shown.cash} />
        <Figure name="Investments" value={shown.investments} />
        <Figure name="Debts" value={shown.debts} />
      </dl>

      {points.length > 1 ? (
        <Lines points={points} index={index} onPick={pick} onHover={setUnder} base={base} />
      ) : (
        <p className="text-xs text-slate-500">The line starts at the end of this month, when there are two points to draw it between.</p>
      )}

      {p.unrated.length > 0 && <Note>No exchange rate for {p.unrated.join(", ")} on that day, so this month has no figures, and the line has a gap.</Note>}
      {p.atCost.length > 0 && <Note>Counted at what you paid, as the app had no value to go by: {names(p.atCost)}. What {p.atCost.length === 1 ? "it" : "they"} had gained by then is missing.</Note>}
      {missing.length > 0 && (
        <Note>
          {index === points.length - 1
            ? `Left out, as in your net worth: ${names(missing)}. Add a new value in Investments to count ${missing.length === 1 ? "it" : "them"}.`
            : `Left out, as the app knows neither what ${missing.length === 1 ? "it was" : "they were"} worth then nor what ${missing.length === 1 ? "it" : "they"} cost: ${names(missing)}.`}
        </Note>
      )}
      {p.ahead.length > 0 && (
        <Note>
          Left out, as in your net worth: {names(p.ahead)}. {p.ahead.length === 1 ? "It has a record" : "They have a record"} dated after today, and no value counts before that day.
        </Note>
      )}
      {p.overtaken.length > 0 && (
        <Note>
          No growth is shown: the value of {names(p.overtaken)} is from before a record that you added. Growth comes back once the wallet is read, or you add a new value, on the day of that record or later.
        </Note>
      )}
      {p.atValue.length > 0 && (
        <p className="text-xs text-slate-500 [overflow-wrap:anywhere]">
          Growth leaves out {names(p.atValue)}: the app doesn't know all you paid for {p.atValue.length === 1 ? "it, so its value counts" : "them, so their value counts"} as money put in.
        </p>
      )}
      <ApproxRatesNote count={points.filter((x) => x.approximate).length} what={["month", "months"]} fetching={fetching} />
      {stopped > 0 && <p className="text-xs text-slate-500">{plural(stopped, "investment")} you stopped tracking without a sale {stopped === 1 ? "isn't" : "aren't"} counted in any month.</p>}

      <Button variant="ghost" className="min-h-11" onClick={() => setTable(!table)}>
        {table ? "Hide the table" : "Show as a table"}
      </Button>
      {table && <Table points={points} base={base} nameOfPoint={nameOfPoint} />}
    </div>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700 [overflow-wrap:anywhere]">{children}</p>
);

function Figure({ name, value, help }: { name: string; value: string; help?: string }) {
  return (
    <div className="min-w-0">
      <dt className="flex min-h-5 items-center text-xs text-slate-500">
        {name}
        {help && <InfoTip large label={name} text={help} />}
      </dt>
      <dd className="text-sm font-semibold text-slate-800 [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

interface LinesProps {
  points: readonly HistoryPoint[];
  index: number;
  base: string;
  onPick: (i: number) => void;
  onHover: (i: number | null) => void;
}

/** The two lines. A press, or a finger moving over them, picks the month nearest to it. A mouse shows it. */
function Lines({ points, index, base, onPick, onHover }: LinesProps) {
  const [ref, measured] = useMeasuredWidth(320);
  const width = Math.max(240, measured);
  const ticks = useMemo(
    () => moneyTicks(points.flatMap((p) => [p.total, p.putIn]).filter((v) => v !== null)).map((t) => ({ t, text: moneyLabel(t, base) })),
    [points, base],
  );
  const left = besides(ticks.map((t) => t.text));
  const plot = { w: width - left - PAD.right, h: HEIGHT - PAD.top - PAD.bottom };
  const [low, high] = [ticks[0]!.t, ticks[ticks.length - 1]!.t];
  const x = (i: number): number => left + (i / (points.length - 1)) * plot.w;
  const y = (v: number): number => PAD.top + plot.h - ((v - low) / (high - low)) * plot.h;
  const months = monthTicks(points.map((p) => p.date), Math.floor(plot.w / 64));
  const p = points[index]!;
  const last = points.length - 1;

  /** The parts of a line: one for each run of months with a figure, and of the same kind of stroke. */
  const parts = (of: (p: HistoryPoint) => number | null, dashedAt: (p: HistoryPoint) => boolean): { d: string; dashed: boolean }[] => {
    const out: { d: string; dashed: boolean; to: number }[] = [];
    points.forEach((q, i) => {
      const v = of(q);
      if (v === null) return;
      const here = `${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      const before = i > 0 ? of(points[i - 1]!) : null;
      if (before === null) {
        // On its own between two gaps, it is a dot: a line with no length, and round ends.
        if (i === last || of(points[i + 1]!) === null) out.push({ d: `M${here}L${here}`, dashed: false, to: i });
        return;
      }
      const dashed = dashedAt(q) || dashedAt(points[i - 1]!);
      const run = out[out.length - 1];
      if (run && run.to === i - 1 && run.dashed === dashed) {
        run.d += `L${here}`;
        run.to = i;
      } else out.push({ d: `M${x(i - 1).toFixed(1)} ${y(before).toFixed(1)}L${here}`, dashed, to: i });
    });
    return out;
  };
  const rests = (q: HistoryPoint): boolean => q.atCost.length > 0;
  const nearest = (e: React.PointerEvent): number => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.min(last, Math.max(0, Math.round(((e.clientX - box.left - left) / plot.w) * last)));
  };

  return (
    <div>
      <div
        ref={ref}
        className="cursor-pointer select-none"
        style={{ touchAction: "pan-y" }}
        onPointerDown={(e) => onPick(nearest(e))}
        onPointerMove={(e) => (e.pointerType === "mouse" ? onHover(nearest(e)) : onPick(nearest(e)))}
        onPointerLeave={() => onHover(null)}
      >
        <svg width="100%" height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label={`Line chart of net worth and money put in, from ${monthLong(points[0]!.date)} until today. The table has the figures.`}>
          {ticks.map(({ t, text }) => (
            <g key={t}>
              <line x1={left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke="#e2e8f0" />
              <text x={left - 6} y={y(t) + 4} textAnchor="end" className="fill-slate-500 text-[11px] tabular-nums">
                {text}
              </text>
            </g>
          ))}
          {months.map((m) => (
            <text key={m.at} x={x(m.at)} y={HEIGHT - 6} textAnchor={x(m.at) < left + 14 ? "start" : x(m.at) > width - PAD.right - 14 ? "end" : "middle"} className="fill-slate-500 text-[11px]">
              {m.text}
            </text>
          ))}
          <line x1={x(index)} x2={x(index)} y1={PAD.top} y2={PAD.top + plot.h} stroke="#94a3b8" />
          {parts((q) => q.putIn, () => false).map((s) => (
            <path key={s.d} d={s.d} fill="none" stroke={PUT_IN} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {parts((q) => q.total, rests).map((s) => (
            <path key={s.d} d={s.d} fill="none" stroke={NET_WORTH} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dashed ? "2 5" : undefined} />
          ))}
          {p.putIn !== null && <circle cx={x(index)} cy={y(p.putIn)} r={4} fill={PUT_IN} stroke="#fff" strokeWidth={2} />}
          {p.total !== null && <circle cx={x(index)} cy={y(p.total)} r={4} fill={NET_WORTH} stroke="#fff" strokeWidth={2} />}
        </svg>
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        <Key color={NET_WORTH}>Net worth</Key>
        <Key color={PUT_IN}>Money put in</Key>
        {points.some(rests) && <Key color={NET_WORTH} dashed>With investments at what you paid</Key>}
      </ul>
    </div>
  );
}

function Key({ color, dashed = false, children }: { color: string; dashed?: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      <svg aria-hidden width="18" height="4">
        <line x1="1" x2="17" y1="2" y2="2" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray={dashed ? "2 5" : undefined} />
      </svg>
      {children}
    </li>
  );
}

/** Every month's figures, the newest first. */
function Table({ points, base, nameOfPoint }: { points: readonly HistoryPoint[]; base: string; nameOfPoint: (i: number) => string }) {
  const [limit, setLimit] = useState(PAGE);
  const older = points.length - limit;
  return (
    // By keyboard it scrolls once it has the focus.
    <div className="max-h-96 overflow-auto" role="region" aria-label="Net worth at the end of each month" tabIndex={0}>
      <table className="w-full whitespace-nowrap text-sm">
        <thead>
          <tr className="text-left text-xs text-slate-500">
            {["Month", "Net worth", "Money put in", "Growth", "In accounts", "Investments", "Debts"].map((h, i) => (
              <th key={h} className={`sticky top-0 bg-white pb-2 font-medium ${i > 0 ? "pl-4 text-right" : "left-0 z-10"}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums text-slate-700">
          {points.slice(0, limit).map((_, back) => {
            const i = points.length - 1 - back;
            const p = points[i]!;
            return (
              <tr key={p.date} className="border-t border-slate-100">
                <th scope="row" className="sticky left-0 bg-white py-2 text-left font-normal text-slate-600">
                  {nameOfPoint(i).replace("End of ", "")}
                  {p.atCost.length > 0 && <span className="block text-xs text-amber-700">{p.atCost.length} at what you paid</span>}
                  {p.without.length > 0 && <span className="block text-xs text-amber-700">{p.without.length} left out</span>}
                  {p.overtaken.length > 0 && <span className="block text-xs text-amber-700">growth not known yet</span>}
                  {p.total === null && <span className="block text-xs text-amber-700">no rate for {p.unrated.join(", ")}</span>}
                </th>
                {Object.values(figures(p, base)).map((v, k) => (
                  <td key={k} className={`py-2 pl-4 text-right ${k === 0 ? "font-medium text-slate-800" : ""}`}>
                    {v}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {older > 0 && (
        <Button variant="ghost" className="sticky left-0 mt-2 min-h-11" onClick={() => setLimit(limit + PAGE)}>
          Load more ({older} more)
        </Button>
      )}
    </div>
  );
}
