// The maturity date of a US Treasury bill, note or bond, from its CUSIP, for the holding form.
//
// Source: the Treasury's Fiscal Data API (api.fiscaldata.treasury.gov), its record of every
// auction. Free, no key, and readable from a web page (it answers with
// `access-control-allow-origin: *`, checked 2026-12-20). TreasuryDirect has the same data, but a
// web page can't read its answers. Only the CUSIP is sent, and only when the person taps Look up.
// Nothing is kept: the date goes into the form, where it can still be changed.
//
// Indian T-bills and G-secs have no such source a web page can read (OpenFIGI knows them but
// answers only its own site; RBI publishes PDF lists), so their date is typed in.

import { FETCH_TIMEOUT_MS, isNetworkFailure, isRecord } from "../../../lib/util/http";
import { timeoutSignal } from "../../../lib/util/timeout-signal";
import { isValidIsoDate } from "../domain/holdings";

export const FISCAL_DATA_AUCTIONS = "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query";

const ID_HELP = "Enter the CUSIP (9 characters) or the ISIN (12, starting with US) from your statement.";

/** A character's value in a CUSIP or ISIN: digits as they are, A to Z as 10 to 35. */
function charValue(c: string): number {
  return c >= "0" && c <= "9" ? c.charCodeAt(0) - 48 : c.charCodeAt(0) - 55;
}

/** The ninth character of a CUSIP worked out from the first eight: every second value doubled,
 *  the digits of each added up, and what takes the total to the next multiple of ten. */
export function cusipCheckDigit(first8: string): number {
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    let v = charValue(first8[i]);
    if (i % 2 === 1) v *= 2;
    sum += Math.floor(v / 10) + (v % 10);
  }
  return (10 - (sum % 10)) % 10;
}

/** The last digit of an ISIN worked out from the first eleven characters: letters become two
 *  digits, then the Luhn rule from the right, starting by doubling the last digit. */
export function isinCheckDigit(first11: string): number {
  const digits = [...first11].map((c) => String(charValue(c))).join("");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) d *= 2;
    sum += Math.floor(d / 10) + (d % 10);
  }
  return (10 - (sum % 10)) % 10;
}

/** The CUSIP of a US Treasury security from what was typed (a CUSIP, or a US ISIN that contains
 *  one), or why it can't be looked up. Checked before anything is sent, so a typo or a CUSIP
 *  that isn't a Treasury one never leaves the device. */
export function treasuryCusip(input: string): { cusip: string } | { error: string } {
  const id = input.replace(/\s+/g, "").toUpperCase();
  let cusip: string;
  if (/^[0-9A-Z]{9}$/.test(id)) {
    cusip = id;
  } else if (/^US[0-9A-Z]{9}[0-9]$/.test(id)) {
    if (isinCheckDigit(id.slice(0, 11)) !== Number(id[11])) return { error: "That ISIN's last digit doesn't match the rest. Check it for a typo." };
    cusip = id.slice(2, 11);
  } else if (/^[A-Z]{2}[0-9A-Z]{9}[0-9]$/.test(id)) {
    return { error: "Only US Treasury securities can be looked up (their ISIN starts with US). Type the date in from your statement." };
  } else {
    return { error: ID_HELP };
  }
  if (!/^[0-9]$/.test(cusip[8]) || cusipCheckDigit(cusip.slice(0, 8)) !== Number(cusip[8]))
    return { error: "That CUSIP's last character doesn't match the rest. Check it for a typo." };
  if (!cusip.startsWith("912"))
    return { error: "US Treasury CUSIPs start with 912. This lookup only knows US Treasury bills, notes and bonds: type other dates in." };
  return { cusip };
}

export type TreasuryLookup = { ok: true; maturityDate: string; label: string } | { ok: false; error: string };

/** Pure: the maturity date in the Treasury's answer for `cusip`. Every auction of the same CUSIP
 *  (a reopening is auctioned again) carries the same date; if the rows disagree, none is trusted. */
export function maturityFromAuctions(json: unknown, cusip: string): TreasuryLookup {
  const rows = isRecord(json) && Array.isArray(json.data) ? json.data.filter(isRecord) : [];
  const mine = rows.filter((r) => typeof r.cusip === "string" && r.cusip.toUpperCase() === cusip);
  const dates = new Set<string>();
  for (const r of mine) if (typeof r.maturity_date === "string" && isValidIsoDate(r.maturity_date)) dates.add(r.maturity_date);
  if (dates.size === 0)
    return { ok: false, error: `The Treasury has no auction of ${cusip} on record. Check the CUSIP, or type the date in.` };
  if (dates.size > 1)
    return { ok: false, error: `The Treasury lists more than one maturity date for ${cusip}. Type the date from your statement.` };
  const kinds = new Set(mine.map((r) => (typeof r.security_type === "string" ? r.security_type.trim() : "")).filter(Boolean));
  const label = kinds.size === 1 ? `Treasury ${[...kinds][0]}` : "Treasury security";
  return { ok: true, maturityDate: [...dates][0], label };
}

/** Ask the Treasury for the maturity date of the security typed in. Never throws. */
export async function lookupTreasuryMaturity(input: string, fetchImpl: typeof fetch = fetch): Promise<TreasuryLookup> {
  const id = treasuryCusip(input);
  if ("error" in id) return { ok: false, error: id.error };
  const url =
    `${FISCAL_DATA_AUCTIONS}?filter=cusip:eq:${id.cusip}` +
    "&fields=cusip,security_type,security_term,issue_date,maturity_date&page%5Bsize%5D=100";
  try {
    const res = await fetchImpl(url, { signal: timeoutSignal(FETCH_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, error: `The Treasury's service answered with an error (${res.status}). Try again later, or type the date in.` };
    return maturityFromAuctions(await res.json(), id.cusip);
  } catch (e) {
    return {
      ok: false,
      error: isNetworkFailure(e)
        ? "Couldn't reach the Treasury's service. Check the connection, or type the date in."
        : "The Treasury's service sent an answer that couldn't be read. Try again later, or type the date in.",
    };
  }
}
