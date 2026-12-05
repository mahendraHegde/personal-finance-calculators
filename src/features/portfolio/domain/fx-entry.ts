// The "paid in another currency" fields of the transaction form, as a pure function: the paid
// amount, the rate and the account's charge, where the user may fix EITHER the rate or the
// charge (a bank rarely charges exactly the live rate) and the other follows.

import { roundCents } from "../../../lib/money/currency";

/** 2 dp, as money is shown and stored. */
export const roundMoney = (n: number): string => String(roundCents(n));

/** A rate to 8 SIGNIFICANT digits (trailing zeros dropped), not a fixed number of decimals: a
 *  weak currency's rate (INR→USD 0.0107589) and a strong one's (USD→INR 83.123457) both multiply
 *  back to the charge shown beside them (to the cent, short of very large amounts). Display only:
 *  the charge itself is computed from the unrounded rate. */
export const formatRate = (r: number): string => String(Number(r.toPrecision(8)));

export interface FxEntryInput {
  /** The paid amount as typed. */
  amount: string;
  /** The rate as typed, or null when the user hasn't typed one. */
  rateOverride: string | null;
  /** The charge as typed, or null. At most one of the two overrides is set. */
  chargedOverride: string | null;
  /** 1 paid unit = ? account units from live FX, or null when there's no rate. */
  liveRate: number | null;
}

export interface FxEntry {
  /** What the Charged field shows. */
  shownCharge: string;
  /** What the Rate field shows: as typed, else implied by the typed charge, else live. */
  shownRate: string;
  /** The charge to SAVE as the transaction's `amount`, or null when it isn't a positive number
   *  (the form can't be saved then). */
  charged: number | null;
  /** The typed rate or charge is far from the live rate: "inverted" when it looks like the rate
   *  the other way round (AED per USD typed where USD per AED is asked), else "far". */
  warning: "inverted" | "far" | null;
}

const positive = (s: string | null): number | null => {
  if (s === null || s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function fxEntry({ amount, rateOverride, chargedOverride, liveRate }: FxEntryInput): FxEntry {
  const paid = positive(amount);
  const typedRate = positive(rateOverride);
  const shownCharge =
    chargedOverride ??
    (rateOverride !== null
      ? typedRate !== null && paid !== null
        ? roundMoney(paid * typedRate)
        : ""
      : liveRate !== null && paid !== null
        ? roundMoney(paid * liveRate)
        : "");
  const charged = positive(shownCharge);
  const shownRate =
    rateOverride ??
    (chargedOverride !== null
      ? charged !== null && paid !== null
        ? formatRate(charged / paid)
        : ""
      : liveRate !== null
        ? formatRate(liveRate)
        : "");
  // Only judge what the user typed; the live rate can't disagree with itself.
  const used = rateOverride !== null ? typedRate : chargedOverride !== null && charged !== null && paid !== null ? charged / paid : null;
  let warning: FxEntry["warning"] = null;
  if (used !== null && liveRate !== null && liveRate > 0) {
    const ratio = used / liveRate;
    // Inverted is checked on its own, not only once the rate is far off: for a pair trading
    // near 1:1 (EUR/USD at 1.08) the inverse is within 25% of the real rate. It must be close
    // to 1/live (within 5%, a bank's spread) AND clearly not the real rate (over 10% off it).
    // Within about 5% of parity the inverse is itself under 10% off, indistinguishable from a
    // bank's spread, so it is deliberately NOT flagged there: a spread must never read as an error.
    if (Math.abs(used * liveRate - 1) < 0.05 && Math.abs(ratio - 1) > 0.1) warning = "inverted";
    else if (ratio > 1.25 || ratio < 0.8) warning = "far";
  }
  return { shownCharge, shownRate, charged, warning };
}

/** The money fields a transaction is SAVED with. `amount`/`currency` are always the account's
 *  side, because balances and net worth read them; a payment in another currency adds what the
 *  merchant charged on top. Returns null when a foreign payment has no valid charge yet. */
export function postedAmounts(
  paid: number,
  paidCurrency: string,
  accountCurrency: string,
  charged: number | null,
): { amount: number; currency: string; originalAmount?: number; originalCurrency?: string } | null {
  if (paidCurrency === accountCurrency) return { amount: paid, currency: accountCurrency };
  if (charged === null) return null;
  return { amount: charged, currency: accountCurrency, originalAmount: paid, originalCurrency: paidCurrency };
}
