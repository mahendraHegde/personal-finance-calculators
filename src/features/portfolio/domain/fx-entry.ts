// The "paid in another currency" fields of the transaction form, as a pure function: the paid
// amount, the rate and the account's charge, where the user may fix EITHER the rate or the
// charge (a bank rarely charges exactly the live rate) and the other follows. And the same for a
// transfer between accounts in two currencies: what was sent, the rate, and what arrived.

import { roundCents } from "../../../lib/money/currency";
import { readNumber } from "../../../lib/util/number";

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
  /** What the entry being edited was saved with, while the form is at the same two currencies. */
  stored?: { paid: number; charged: number };
}

export interface FxEntry {
  /** What the Charged field shows. */
  shownCharge: string;
  /** What the Rate field shows: as typed, else implied by the typed charge, else the stored
   *  entry's own, else live. */
  shownRate: string;
  /** The charge to SAVE as the transaction's `amount`, or null when it isn't a positive number
   *  (the form can't be saved then). */
  charged: number | null;
  /** The charge comes from the stored entry, not from what was typed or from today's rate. */
  stored: boolean;
  /** The typed or stored rate or charge is far from the live rate: "inverted" when it looks like the rate
   *  the other way round (AED per USD typed where USD per AED is asked), else "far". */
  warning: "inverted" | "far" | null;
}

const positive = (s: string | null): number | null => {
  const n = s === null ? null : readNumber(s);
  return n !== null && n > 0 ? n : null;
};

/** Whether a rate the user typed (or typed an amount for) is far from the live one: "inverted"
 *  when it looks like the rate the other way round. */
function rateWarning(used: number | null, liveRate: number | null): "inverted" | "far" | null {
  if (used === null || liveRate === null || !(liveRate > 0)) return null;
  const ratio = used / liveRate;
  // Inverted is checked on its own, not only once the rate is far off: for a pair trading
  // near 1:1 (EUR/USD at 1.08) the inverse is within 25% of the real rate. It must be close
  // to 1/live (within 5%, a bank's spread) AND clearly not the real rate (over 10% off it).
  // Within about 5% of parity the inverse is itself under 10% off, indistinguishable from a
  // bank's spread, so it is deliberately NOT flagged there: a spread must never read as an error.
  if (Math.abs(used * liveRate - 1) < 0.05 && Math.abs(ratio - 1) > 0.1) return "inverted";
  return ratio > 1.25 || ratio < 0.8 ? "far" : null;
}

/** What a payment in another currency was charged. A stored entry keeps its own rate: another price
 *  changes the charge by it, to the cent, and the stored price has the stored charge, never worked
 *  out again (BUG-144, as BUG-26 for a transfer). What the user typed comes before that. */
export function fxEntry({ amount, rateOverride, chargedOverride, liveRate, stored }: FxEntryInput): FxEntry {
  const paid = positive(amount);
  const typed = rateOverride !== null || chargedOverride !== null;
  const same = stored !== undefined && readNumber(amount) === stored.paid;
  const ownRate = stored !== undefined && stored.paid > 0 && stored.charged > 0 ? stored.charged / stored.paid : null;
  const own = !typed && (same || ownRate !== null);
  const rate = rateOverride !== null ? positive(rateOverride) : (ownRate ?? liveRate);
  const shownCharge = chargedOverride ?? (own && same ? String(stored.charged) : rate !== null && paid !== null ? roundMoney(paid * rate) : "");
  const charged = positive(shownCharge);
  const implied = chargedOverride !== null && charged !== null && paid !== null ? charged / paid : null;
  const shownRate = rateOverride ?? (chargedOverride !== null ? (implied !== null ? formatRate(implied) : "") : rate !== null ? formatRate(rate) : "");
  // The live rate can't disagree with itself.
  const used = chargedOverride !== null ? implied : rateOverride !== null || own ? rate : null;
  return { shownCharge, shownRate, charged, stored: own, warning: rateWarning(used, liveRate) };
}

/** A transfer as it is stored: the currencies of its two accounts, what was sent, and what arrived
 *  (undefined when only the app's rate of that day says it, as for one an import joined). */
export interface StoredTransfer {
  from: string;
  to: string;
  sent: number;
  received: number | undefined;
}

export interface TransferEntryInput {
  /** The amount sent, as typed. */
  amount: string;
  /** The currencies of the accounts picked now. */
  from: string;
  to: string;
  /** The rate and the amount received as typed, or null when the user typed none. At most one of
   *  the two is set: typing one gives up the other. */
  rateTyped: string | null;
  receivedTyped: string | null;
  /** The transfer being edited. */
  stored?: StoredTransfer;
  /** 1 sent unit = ? received units: today, and on the transfer's own day. Null: no rate known. */
  liveRate: number | null;
  dayRate: number | null;
}

export interface TransferEntry {
  shownRate: string;
  shownReceived: string;
  /** What to save as the amount received. Undefined with `ok`: saved without one, as it was. */
  received: number | undefined;
  /** False while the amount received isn't known: the form can't be saved then. */
  ok: boolean;
  /** Where the amount received comes from, for the words under the field. "none": the transfer has
   *  none stored, and keeps none. */
  by: "typed" | "rate" | "stored" | "none" | "live";
  warning: "inverted" | "far" | null;
}

/** The rate and amount received of a transfer between two currencies. A stored transfer keeps its
 *  own rate: changing what was sent changes what arrived by it, to the cent, and leaving it alone
 *  leaves the stored figure alone, never worked out again (BUG-26). That goes for the pair of
 *  currencies it was saved in, whichever accounts are picked, so another account and back again
 *  brings it back; another pair starts from the live rate, as a new transfer does. */
export function transferEntry({ amount, from, to, rateTyped, receivedTyped, stored, liveRate, dayRate }: TransferEntryInput): TransferEntry {
  const sent = positive(amount);
  const times = (rate: number): number | null => (sent !== null ? roundCents(sent * rate) : null);
  const text = (n: number | null): string => (n === null ? "" : String(n));
  const own = stored !== undefined && stored.from === from && stored.to === to ? stored : undefined;
  if (receivedTyped !== null) {
    const received = positive(receivedTyped);
    const rate = received !== null && sent !== null ? received / sent : null;
    return {
      shownRate: rate !== null ? formatRate(rate) : "",
      shownReceived: receivedTyped,
      received: received ?? undefined,
      ok: received !== null,
      by: "typed",
      warning: from === to ? null : rateWarning(rate, liveRate),
    };
  }
  if (rateTyped !== null) {
    const rate = positive(rateTyped);
    const received = rate !== null ? times(rate) : null;
    return { shownRate: rateTyped, shownReceived: text(received), received: received ?? undefined, ok: received !== null && received > 0, by: "rate", warning: rateWarning(rate, liveRate) };
  }
  if (own && own.received === undefined) {
    const rate = dayRate ?? liveRate;
    return { shownRate: rate !== null ? formatRate(rate) : "", shownReceived: text(rate !== null ? times(rate) : null), received: undefined, ok: true, by: "none", warning: null };
  }
  if (own && own.received !== undefined) {
    const { received: was } = own;
    const received = sent === own.sent ? was : own.sent > 0 ? times(was / own.sent) : null;
    return {
      shownRate: own.sent > 0 ? formatRate(was / own.sent) : "",
      shownReceived: text(received),
      received: received ?? undefined,
      ok: received !== null && (received > 0 || sent === own.sent),
      by: "stored",
      warning: null,
    };
  }
  const received = liveRate !== null ? times(liveRate) : null;
  return { shownRate: liveRate !== null ? formatRate(liveRate) : "", shownReceived: text(received), received: received ?? undefined, ok: received !== null && received > 0, by: "live", warning: null };
}

/** The amount of a stored transfer or correction once its account is one in another currency, as
 *  text for the field: the same money at `rate`, not the same number (BUG-132). "" without a rate, so
 *  that it has to be typed. An amount that isn't a number yet stays as it was typed. */
export function movedAmount(amount: string, rate: number | null): string {
  const was = readNumber(amount);
  if (was === null) return amount;
  return rate === null ? "" : roundMoney(was * rate);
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
