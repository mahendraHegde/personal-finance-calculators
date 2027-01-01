// Presentation helpers. Pure and locale-aware via Intl.

import type { CurrencyCode } from "../money/currency";

/** The number-formatting locale for a currency, so digit grouping AND compact
 *  notation match local convention. INR → `en-IN` gives the Indian system —
 *  2-2-3 grouping (₹9,90,755) and Lakh/Crore compact (₹9.9L, ₹1.2Cr) — instead
 *  of thousands/millions. Everything formats money through here, so this one
 *  seam localises the whole app; extend the map for other currencies as needed.
 *  `undefined` = the runtime's default locale (Western K/M grouping). */
function localeFor(currency: CurrencyCode): string | undefined {
  return currency === "INR" ? "en-IN" : undefined;
}

/** Money formatters, made once per locale, currency and digits: making one per call is slow with
 *  hundreds of amounts on a screen. */
const moneyFormats = new Map<string, Intl.NumberFormat>();

export function formatMoney(amount: number, currency: CurrencyCode): string {
  if (!Number.isFinite(amount)) return "—";
  const locale = localeFor(currency);
  const digits = Math.abs(amount) >= 1000 ? 0 : 2;
  const key = `${locale}|${currency}|${digits}`;
  try {
    let f = moneyFormats.get(key);
    if (!f) {
      f = new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: digits });
      moneyFormats.set(key, f);
    }
    return f.format(amount);
  } catch {
    // Unknown currency code → fall back to a plain number + code.
    return `${amount.toLocaleString(locale, { maximumFractionDigits: 2 })} ${currency}`;
  }
}

/** An amount under 1 with four significant figures (at least two), so a token's price per unit
 *  reads $0.0000001234 rather than $0.00. Anything else as `formatMoney` prints it. */
export function formatSmallMoney(amount: number, currency: CurrencyCode): string {
  // 0.99995 rounds to 1 at four figures, and reads as money from 1 up does.
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(Number(amount.toPrecision(4))) >= 1) return formatMoney(amount, currency);
  const locale = localeFor(currency);
  const key = `${locale}|${currency}|sig`;
  try {
    let f = moneyFormats.get(key);
    if (!f) {
      f = new Intl.NumberFormat(locale, { style: "currency", currency, minimumSignificantDigits: 2, maximumSignificantDigits: 4 });
      moneyFormats.set(key, f);
    }
    return f.format(amount);
  } catch {
    return `${amount.toPrecision(4)} ${currency}`;
  }
}

/** `amount`, or a plain 0 when `formatMoney` would print it as 0.00. Adding up cents in floating
 *  point leaves a residue (a card paid in full can end at -0.0000000000002), which would print as
 *  "-₹0.00" and read as a debt. For what a figure is called or coloured, and whether it is listed; not
 *  for one whose sum has to be exact. */
export const withoutResidue = (amount: number): number => (Math.abs(amount) < 0.005 ? 0 : amount);

/** How many decimal places this number actually needs (0 for integers, capped at 6). */
function significantDecimals(amount: number): number {
  if (Number.isInteger(amount)) return 0;
  const s = String(Math.abs(amount));
  // Exponential notation ("1.5e-7") has a dot but no counted decimals — check for the exponent
  // FIRST, or the digits of the mantissa get mistaken for decimal places.
  if (s.includes("e") || s.includes("E")) return 2;
  const dot = s.indexOf(".");
  if (dot < 0) return 2;
  return Math.min(6, s.length - dot - 1);
}

/** Money with every stored digit intact — for SIDE-BY-SIDE COMPARISON (a sync conflict, a
 *  diff row), never for dashboards.
 *
 *  `formatMoney` drops the cents above 1000, which is right when a number is being READ and
 *  wrong when it is being CHOSEN: 1240.20 and 1240.40 both render "US$1,240", so two
 *  genuinely different values look identical — nothing to choose between — and the figure
 *  shown isn't the one that gets adopted. */
export function formatMoneyExact(amount: number, currency: CurrencyCode): string {
  if (!Number.isFinite(amount)) return "—";
  const locale = localeFor(currency);
  // A fractional amount always shows at least the cents ("$1,240.20", not "$1,240.2"), while a
  // whole one gains no noise digits.
  const needed = significantDecimals(amount);
  const digits = needed === 0 ? 0 : Math.max(2, needed);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString(locale, { maximumFractionDigits: digits })} ${currency}`;
  }
}

/** Compact form for big dashboard numbers (e.g. $1.2M; ₹9.9L / ₹1.2Cr for INR), with at most `decimals`. */
export function formatCompactMoney(amount: number, currency: CurrencyCode, decimals = 1): string {
  if (!Number.isFinite(amount)) return "—";
  const locale = localeFor(currency);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      notation: "compact",
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString(locale, { notation: "compact" })} ${currency}`;
  }
}

export function formatPercent(decimal: number | null, digits = 1): string {
  if (decimal === null || !Number.isFinite(decimal)) return "—";
  return `${(decimal * 100).toFixed(digits)}%`;
}

/** Parse our stored dates. A date-only `YYYY-MM-DD` is built in LOCAL time —
 *  `new Date("2026-06-01")` is UTC midnight, which renders as the previous day
 *  in time zones west of UTC (e.g. America/Santiago). Full ISO timestamps pass
 *  through unchanged. */
export function parseStoredDate(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
}

let dayFormat: Intl.DateTimeFormat | undefined;

export function formatDate(iso: string): string {
  if (!iso) return "—";
  // A stored day is formatted by one formatter made once: making one per call (what
  // toLocaleDateString does) is slow with hundreds of dates on a screen. The day is read in UTC,
  // so it can't move to another day if the device's time zone changes while the app is open.
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) {
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!Number.isNaN(ms)) {
      dayFormat ??= new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
      return dayFormat.format(ms);
    }
  }
  const d = parseStoredDate(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

let dateTimeFormat: Intl.DateTimeFormat | undefined;
let preciseDateTimeFormat: Intl.DateTimeFormat | undefined;

/** A moment (milliseconds since 1970) as a local date and time, in the same date style as
 *  `formatDate`, e.g. "12 Dec 2026, 18:45" (the order and clock follow the device's language).
 *  `precise` adds the seconds and the time zone ("18:45:05 IST"), for two moments that read the
 *  same to the minute, or an hour a clock goes back. The formatters are made once: a merge can
 *  show thousands of times, and making one per call is many times slower. They keep the time zone
 *  the device had when they were made, until the app is reloaded. */
export function formatDateTime(ms: number, precise = false): string {
  if (precise) {
    preciseDateTimeFormat ??= new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "short",
    });
    return preciseDateTimeFormat.format(ms);
  }
  dateTimeFormat ??= new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return dateTimeFormat.format(ms);
}

/** Today's date as an ISO YYYY-MM-DD string (local). */
export function todayIso(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function monthKey(iso: string): string {
  return iso.slice(0, 7); // YYYY-MM
}
