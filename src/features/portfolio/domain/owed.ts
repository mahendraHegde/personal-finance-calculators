// Which way the opening balance of a card or loan goes (BUG-01). Net worth, auto-pay and every
// balance go by the sign alone: below 0 is owed, above 0 is money you have. A card can truly be
// above 0 (a refund, a payment too many), so the sign is never forced by the type. Instead the
// account form asks for the size and which way it goes, and an amount already stored above 0 that
// nobody has confirmed is asked about, account by account (`isUnsaid`).

import type { Account } from "../model/types";
import { isAssetAccount } from "./networth";
import { readNumber, unreadable } from "../../../lib/util/number";

/** "owe": you owe it. "favour": they owe you (overpaid, or refunded). "unsaid": the number is above
 *  0 and nobody has said which, so it is kept as it is and asked about. */
export type OpeningSide = "owe" | "favour" | "unsaid";

/** Whether to ask about `a`: a card or loan, archived ones too (net worth counts them), whose
 *  opening balance is above 0 with no answer stored. Goes by the opening balance, not today's: a
 *  debt typed without its minus can be hidden under later charges. */
export const isUnsaid = (a: Pick<Account, "type" | "openingBalance" | "openingInFavour">): boolean =>
  !isAssetAccount(a) && Number.isFinite(a.openingBalance) && a.openingBalance! > 0 && a.openingInFavour !== true;

/** The side a form for `a` starts on. A new account, or one with nothing stored, starts on "owe". */
export function openingSide(a: Pick<Account, "type" | "openingBalance" | "openingInFavour"> | undefined): OpeningSide {
  if (!a || !(a.openingBalance! > 0)) return "owe";
  return !isAssetAccount(a) && a.openingInFavour === true ? "favour" : "unsaid";
}

/** The text a form for `a` starts with: on a card or loan the size alone, as the side says which
 *  way it goes; on any other account the number as stored. */
export function openingText(a: Pick<Account, "type" | "openingBalance"> | undefined): string {
  if (a?.openingBalance === undefined) return "";
  return String(isAssetAccount(a) ? a.openingBalance : Math.abs(a.openingBalance));
}

/** The number to store for `text`, undefined when it is blank or not a number. With a side (a card
 *  or loan) the text is a size and the side gives the sign, so "-5000" under "I owe this" is still a
 *  debt of 5,000. With none, or "unsaid", the number is stored as typed. */
export function openingToSave(text: string, side?: OpeningSide): number | undefined {
  const n = readNumber(text);
  if (n === null) return undefined;
  if (side === undefined || side === "unsaid" || n === 0) return n;
  return side === "owe" ? -Math.abs(n) : Math.abs(n);
}

/** Text that isn't blank and isn't a number the app can read ("5000,50"): saving it would store
 *  nothing, and drop what was stored. */
export const openingUnreadable = unreadable;

/** Whether a card's or loan's form can't be saved until someone says which way `opening` goes. The
 *  amount `stored` on a card or loan already, not touched, can: it is kept as it is, and still
 *  asked about. One just changed, or brought from another type of account, can't: a guess either
 *  way could turn a debt into money you have. */
export const needsSide = (side: OpeningSide, opening: number | undefined, stored: Pick<Account, "type" | "openingBalance"> | undefined): boolean =>
  side === "unsaid" && (opening ?? 0) > 0 && !(stored !== undefined && !isAssetAccount(stored) && opening === stored.openingBalance);

/** Whether `opening` turns a stored amount from a debt into money you have, or the other way. */
export const signTurns = (stored: number | undefined, opening: number | undefined): boolean =>
  Math.sign(stored ?? 0) * Math.sign(opening ?? 0) === -1;

/** What the form of an existing account shows once its type changes between a card or loan and any
 *  other account, so that the amount keeps the sign it had: 5,000 owed becomes "-5000" on a bank
 *  account, and 5,000 in a bank account isn't called owed, or in your favour, until someone says so.
 *  `untouched` is the stored account while its amount hasn't been typed over: back on a type like the
 *  stored one, that amount returns, whatever side was picked on the way. */
export function openingAfterTypeChange(
  text: string,
  side: OpeningSide,
  toDebt: boolean,
  untouched?: Pick<Account, "type" | "openingBalance" | "openingInFavour">,
): { text: string; side: OpeningSide } {
  if (!toDebt) {
    if (untouched && isAssetAccount(untouched)) return { text: openingText(untouched), side: openingSide(untouched) };
    const n = openingToSave(text, side);
    return { text: n === undefined ? text : String(n), side };
  }
  const n = openingToSave(text);
  if (n !== undefined && n < 0) return { text: String(-n), side: "owe" };
  if (n === 0 || text.trim() === "") return { text, side: "owe" };
  return { text, side: side === "favour" ? "favour" : "unsaid" };
}

/** Whether the account stored now still says what its question was answered with, so the screen can go
 *  on saying it: the owner may change the amount in the form right after, or on another device. */
export const answerStands = (a: Pick<Account, "type" | "openingBalance" | "openingInFavour"> | undefined, owed: boolean): boolean =>
  a !== undefined &&
  !isAssetAccount(a) &&
  (owed ? (a.openingBalance ?? 0) < 0 : (a.openingBalance ?? 0) > 0 && a.openingInFavour === true);

/** `a` once its question is answered: the amount as a debt, or kept as it is and marked as really in
 *  the owner's favour, so no device asks again. */
export const withAnswer = (a: Account, owed: boolean): Account =>
  owed ? { ...a, openingBalance: -Math.abs(a.openingBalance ?? 0) } : { ...a, openingInFavour: true };
