// The last known exchange rate of a currency, for now (BUG-147). The rates come from one free service,
// and a mistake in one of its answers must not change every total. A currency that an answer leaves out,
// or gives a rate that can't be right, keeps the last known one.
//
// Only for the currencies that Settings lists, where the person can see it and take the new one
// (`listedCurrencies`), and only for what is counted at today's rates. A day that is over has the rate of the
// last few days before it at most, or none (`ownDayRates`). Nothing extra is stored. A row only has the rates
// that came on its day, so the rows themselves say from when a kept one is.

import { isRate, withOverrides } from "../../../lib/fx/fx-service";
import { CURRENCY_CHOICES, type CurrencyCode, type FxTable } from "../../../lib/money/currency";
import type { Account, FxRateSnapshot, Holding } from "../model/types";
import { sortedByDate } from "./fx-history";

/** A rate that stays in use, and the day it is from. */
export interface KeptRate {
  rate: number;
  since: string;
}
export type KeptRates = Readonly<Record<CurrencyCode, KeptRate>>;

/** A new rate this many times the last one, or this small a part of it, is taken for a mistake. */
export const TOO_FAR = 3;

export const farOff = (rate: number, last: number): boolean => rate > last * TOO_FAR || last > rate * TOO_FAR;

/** The currencies whose rate can be kept: those to choose from, and those of an account or investment. */
export const listedCurrencies = (accounts: readonly Account[], holdings: readonly Holding[]): Set<CurrencyCode> =>
  new Set([...CURRENCY_CHOICES, ...accounts.map((a) => a.currency), ...holdings.map((h) => h.currency)]);

/** The last known rate of each listed currency that the newest of these rows, in date order, has none for.
 *  Nearly always there is none, and nothing older is looked at. */
export function lastKnown(rows: readonly FxRateSnapshot[], listed: ReadonlySet<CurrencyCode>): KeptRates {
  const newest = rows[rows.length - 1];
  const found: Record<CurrencyCode, KeptRate> = {};
  if (!newest) return found;
  const missing = new Set([...listed].filter((c) => c !== newest.base && !isRate(newest.rates[c])));
  for (let i = rows.length - 2; i >= 0 && missing.size > 0; i--) {
    const { base, date, rates } = rows[i];
    if (base !== newest.base) break; // of another table: nothing to compare with
    for (const c of missing) {
      if (!isRate(rates[c])) continue;
      found[c] = { rate: rates[c], since: date };
      missing.delete(c);
    }
  }
  return found;
}

/** The rates that count now: the newest row's, the kept ones, and the ones typed by hand. One that jumped
 *  since the row before is left out when its currency isn't listed: nobody could see it. The next row
 *  settles it. */
export function tableNow(fxRates: readonly FxRateSnapshot[], kept: KeptRates, listed: ReadonlySet<CurrencyCode>, overrides: Record<CurrencyCode, number>): FxTable {
  const [newest, before] = sortedByDate(fxRates).slice(-2).reverse();
  if (!newest) return withOverrides({ base: "USD", rates: { USD: 1 } }, overrides);
  const rates = { ...newest.rates };
  if (before?.base === newest.base) {
    for (const c in rates) {
      if (!listed.has(c) && c !== newest.base && isRate(before.rates[c]) && farOff(rates[c], before.rates[c])) delete rates[c];
    }
  }
  const keptFrom: Record<CurrencyCode, string> = {};
  for (const [c, k] of Object.entries(kept)) {
    if (isRate(rates[c])) continue;
    rates[c] = k.rate;
    if (!(c in overrides)) keptFrom[c] = k.since;
  }
  const table = { ...withOverrides({ base: newest.base, rates }, overrides), listed: [...listed] };
  return Object.keys(keptFrom).length > 0 ? { ...table, keptFrom } : table;
}

export interface Taken {
  /** The row to store. */
  row: FxRateSnapshot;
  kept: KeptRates;
  /** The rates of the answer that aren't believed. */
  refused: Record<CurrencyCode, number>;
}

/** What an answer that came on `date` changes, given the newest row that counted until now and the kept
 *  rates. One that is from an earlier day isn't in the row: that day has a row of its own. */
export function takeAnswer(answer: FxTable, date: string, newest: FxRateSnapshot | undefined, before: KeptRates, listed: ReadonlySet<CurrencyCode>): Taken {
  const rates = { ...answer.rates };
  const kept: Record<CurrencyCode, KeptRate> = {};
  const refused: Record<CurrencyCode, number> = {};
  if (newest?.base === answer.base) {
    for (const code of listed) {
      const own = newest.rates[code];
      const known = isRate(own) ? { rate: own, since: newest.date } : before[code];
      if (code === answer.base || !known) continue;
      const rate = rates[code];
      if (isRate(rate) && !farOff(rate, known.rate)) continue;
      if (isRate(rate)) refused[code] = rate;
      kept[code] = known;
      if (known.since < date) delete rates[code];
      else rates[code] = known.rate;
    }
  }
  return { row: { id: `fx-${date}`, date, base: answer.base, rates }, kept, refused };
}
