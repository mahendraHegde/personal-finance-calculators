// Where a chart puts its lines and labels: round amounts up the side, and months or years along the bottom.

import { formatCompactMoney } from "../../../lib/util/format";

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Mar" for a month (YYYY-MM) or a day in it. */
export const monthAbbr = (ym: string): string => MONTH_ABBR[Number(ym.slice(5, 7)) - 1] ?? ym;
/** "Mar 2026" for a month or a day in it. */
export const monthLong = (ym: string): string => `${monthAbbr(ym)} ${ym.slice(0, 4)}`;

/** Round amounts from at or below the lowest value to at or above the highest, evenly apart: about four steps. */
export function moneyTicks(values: readonly number[]): number[] {
  // One by one: a spread of thousands of them would be too many arguments.
  let low = values.reduce((a, b) => Math.min(a, b), Infinity);
  let high = values.reduce((a, b) => Math.max(a, b), -Infinity);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return [0, 1];
  if (high - low < Math.max(Math.abs(high) * 1e-6, 0.01)) {
    // A flat line runs through the middle.
    const room = Math.max(Math.abs(high) * 0.1, 1);
    [low, high] = [low - room, high + room];
  }
  const rough = (high - low) / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * size).find((s) => s >= rough * 0.999)!;
  const from = Math.floor(low / step + 1e-9);
  const to = Math.ceil(high / step - 1e-9);
  return Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step);
}

/** One of those amounts in its short form, with all its decimals: a line that moves little would else say
 *  "$1.2M" five times over. They are round, so they have few. */
export const moneyLabel = (tick: number, currency: string): string => formatCompactMoney(tick, currency, 8);

/** At most `most` labels (at least two) for a row of days, one a month: some of the months, or the years of a
 *  row of more than two years, each at its January. `at` is the place in the row. */
export function monthTicks(dates: readonly string[], most: number): { at: number; text: string }[] {
  const room = Math.max(2, most);
  const every = <T>(list: T[]): T[] => list.filter((_, i) => i % Math.ceil(list.length / room) === 0);
  const all = dates.map((date, at) => ({ at, date }));
  if (all.length > 24) return every(all.filter((x) => x.date.slice(5, 7) === "01")).map(({ at, date }) => ({ at, text: date.slice(0, 4) }));
  return every(all).map(({ at, date }) => ({ at, text: `${monthAbbr(date)} ${date.slice(2, 4)}` }));
}
