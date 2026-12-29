// Small UTC date helpers. ISO dates are YYYY-MM-DD; parsing/constructing via
// Date.UTC keeps day arithmetic timezone-independent. Kept framework-free and
// dependency-free so both the money math (interest) and the domain (autopay
// billing cycles) can share one implementation instead of re-deriving it.

export const DAY_MS = 86_400_000;

/** The UTC day number of an ISO date (reads only its YYYY-MM-DD head). */
const dayNumber = (iso: string): number => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Math.floor(Date.UTC(y, (m ?? 1) - 1, d ?? 1) / DAY_MS);
};

/** A real calendar date in yyyy-mm-dd form: right shape AND survives a round-trip, so
 *  out-of-range parts that Date.UTC would silently roll over ("2027-13-45" → 2028-02-14,
 *  "2027-02-31" → Mar) are rejected rather than accepted as a different day. */
export function isValidIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Whole calendar days from ISO date `a` to ISO date `b` (negative when `b` is earlier). */
export const daysBetweenIso = (a: string, b: string): number => dayNumber(b) - dayNumber(a);

/** ISO date `days` after `iso` (before it when negative), UTC. */
export const addDaysIso = (iso: string, days: number): string => new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10);

/** Number of days in a given month (1-12), UTC. Day 0 of the next month is the
 *  last day of this one, so this also yields 28/29 for February. */
export function daysInMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

/** ISO date for (year, month 1-12, day), with the day CLAMPED to the month's
 *  length — e.g. day 31 in February becomes the 28th/29th, never rolling into the
 *  next month. Use this for a fixed day-of-month that must stay in its month. A
 *  month past 12 (or below 1) counts on into the years after (or before). */
export function isoFromParts(year: number, month1to12: number, day: number): string {
  const dim = daysInMonth(year, month1to12);
  const d = Math.min(Math.max(1, day), dim);
  return new Date(Date.UTC(year, month1to12 - 1, d)).toISOString().slice(0, 10);
}

/** ISO date `months` after `iso` (before it when negative), UTC: the same day of the month, or
 *  the last day of a shorter one, as banks count it (31 Jan + 1 month = 28/29 Feb). For a series,
 *  count every date from the first (`iso` + 1, + 2, ...): stepping from the previous one would
 *  stay on the 28th after February. Reads only the YYYY-MM-DD head, so a value carrying a time
 *  component doesn't parse to NaN and throw. */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return isoFromParts(y, m + months, d);
}

export type TenureUnit = "days" | "months" | "years";

/** End date of a term of `n` `unit`s starting on `iso` (a deposit tenure → its
 *  maturity date). Months/years are counted by `addMonthsIso`. Null for a
 *  non-positive or non-integer `n`, or an unparseable start. */
export function addTenureIso(iso: string, n: number, unit: TenureUnit): string | null {
  if (!Number.isInteger(n) || n <= 0) return null;
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (![y, m, d].every(Number.isInteger)) return null;
  let end: string;
  if (unit === "days") {
    const ms = Date.UTC(y, m - 1, d + n);
    if (!Number.isFinite(ms) || new Date(ms).getUTCFullYear() > 9999) return null;
    end = new Date(ms).toISOString().slice(0, 10);
  } else {
    const months = unit === "years" ? 12 * n : n;
    // Same 4-digit year bound as the date input: beyond it toISOString emits
    // "+012025-…" or throws, neither of which is a date the app can store.
    if (y + Math.floor((m - 1 + months) / 12) > 9999) return null;
    end = addMonthsIso(iso, months);
  }
  return end;
}

// --- DD/MM/YYYY <-> ISO (for the date input; storage stays ISO yyyy-mm-dd) -----

/** Group up to 8 typed digits as `dd/mm/yyyy`, auto-inserting the slashes (so a
 *  mobile numeric keypad without "/" still works, and pasted/native separators are
 *  normalised). */
export function formatDdmmyyyy(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join("/");
}

/** `dd/mm/yyyy` → ISO `yyyy-mm-dd`; `""` when cleared; `null` when partial/invalid.
 *  Requires a REAL calendar date (rejects 31/02, month 0/13, etc.). A year in two digits is one of
 *  this century: 26 is 2026 (BUG-133). */
export function ddmmyyyyToIso(text: string): string | null {
  if (text === "") return "";
  const [d, mo, y] = text.split("/");
  if (!d || !mo || !y || (y.length !== 4 && y.length !== 2)) return null;
  const dd = Number(d);
  const mm = Number(mo);
  const yyyy = Number(y.length === 2 ? `20${y}` : y);
  if (![dd, mm, yyyy].every(Number.isInteger)) return null;
  if (yyyy < 1900 || yyyy > 9999) return null; // reject typos like 0130 → year 130
  if (mm < 1 || mm > 12 || dd < 1 || dd > daysInMonth(yyyy, mm)) return null;
  return `${String(yyyy).padStart(4, "0")}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/** The same for text that is still being typed. Of the years in two digits only 21 to 49 count: 19 and
 *  20 can be half of a year, 02 and 99 come up on the way to 1/12/2026 and 1/12/1999, typed without a
 *  zero, and 98 is more likely 1998. */
export const typedDateToIso = (text: string): string | null => (text.length === 8 && !/(2[1-9]|[34]\d)$/.test(text) ? null : ddmmyyyyToIso(text));

/** ISO `yyyy-mm-dd` → `dd/mm/yyyy` for display; `""` for a non-ISO/empty value. */
export function isoToDdmmyyyy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}
