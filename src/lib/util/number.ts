// Reading a number somebody typed into a field. One rule for the whole app: a plain number, with a
// point for decimals. Commas are refused rather than read, because "1,500" is 1500 to one person
// and 1.5 to another, and a wrong guess changes money without a word. What is read from files and
// pasted cells is import and has its own reading (domain/import).

/** A plain number: digits, a point for decimals, a sign. The exponent is there because a tiny
 *  stored quantity prints with one (`String(0.0000001)` is "1e-7"), and a form must be able to open
 *  and save what is stored. */
const PLAIN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** The number `text` says, or null when it is blank or isn't a plain number (`numberProblem` tells
 *  the two apart). */
export function readNumber(text: string): number | null {
  const t = text.trim();
  if (!PLAIN.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** What to say under a field whose text isn't a plain number. Undefined when it is one, or blank.
 *  `whole`: an amount in a currency without decimals, where a point is as unclear as a comma (BUG-134). */
export function numberProblem(text: string, whole = false): string | undefined {
  if (whole && /[.,]/.test(text)) return "Type it without points or commas, like 1500";
  if (text.trim() === "" || readNumber(text) !== null) return undefined;
  return text.includes(",") ? "Type it without commas. Use . for decimals, like 1500.50" : "Not a number";
}

/** Whether a field holds text that can't be read as a number (blank isn't that). */
export const unreadable = (text: string): boolean => numberProblem(text) !== undefined;
