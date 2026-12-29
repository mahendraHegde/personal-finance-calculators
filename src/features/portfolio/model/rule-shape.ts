// Is this a recurring rule that the app can work with? A backup can be damaged or edited by hand, and one odd
// field of a rule stops every screen, as the app looks at the rules each time it opens. So a file with such a
// rule isn't used at all, like one with damaged records, and in the browser's own storage it is left out.

import { roundCents } from "../../../lib/money/currency";
import { isValidIsoDate } from "../../../lib/util/date";
import { isRecord } from "../../../lib/util/http";
import { RECURRING_PREFIX } from "./schema";
import type { RecurringEvery, RecurringRule, RecurringTerms } from "./types";

/** Older than any rule: a start in the year 1000 is a typing error, and would add thousands of payments. */
const EARLIEST = "1970-01-01";
const EVERY: ReadonlySet<unknown> = new Set<RecurringEvery>(["week", "month", "quarter", "year"]);

const isText = (v: unknown): v is string => typeof v === "string";
const isDay = (v: unknown): v is string => isText(v) && isValidIsoDate(v);
const isListOf = (v: unknown, is: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(is);
/** By due date. */
const isByDay = (v: unknown, is: (x: unknown) => boolean): boolean => isRecord(v) && Object.entries(v).every(([day, x]) => isDay(day) && is(x));
const orNone = (v: unknown, is: (x: unknown) => boolean): boolean => v === undefined || is(v);

const isTerms = (t: unknown): boolean =>
  isRecord(t) &&
  isDay(t.from) &&
  typeof t.amount === "number" && Number.isFinite(t.amount) && roundCents(t.amount) > 0 &&
  isText(t.accountId) &&
  isText(t.personId) &&
  orNone(t.sharedWith, (v) => isListOf(v, isText)) &&
  orNone(t.categoryId, isText);

/** At least one, and the oldest first. The very first one counts from the start, which can have been moved past the next. */
const inOrder = (terms: readonly RecurringTerms[]): boolean => terms.length > 0 && terms.every((t, i) => i < 2 || t.from >= terms[i - 1]!.from);

/** Has `r` every field that a rule needs, and each as it has to be? Fields that this version doesn't know are fine. */
export const isWholeRule = (r: unknown): r is RecurringRule =>
  isRecord(r) &&
  isText(r.id) && r.id.startsWith(RECURRING_PREFIX) && r.id.length > RECURRING_PREFIX.length &&
  isText(r.name) &&
  (r.type === "expense" || r.type === "income") &&
  isText(r.currency) && r.currency !== "" &&
  EVERY.has(r.every) &&
  isDay(r.start) && r.start >= EARLIEST &&
  isListOf(r.terms, isTerms) && inOrder(r.terms as RecurringTerms[]) &&
  orNone(r.end, isDay) &&
  orNone(r.pauses, (v) => isListOf(v, (p) => isRecord(p) && isDay(p.from) && orNone(p.to, isDay))) &&
  orNone(r.settled, (v) => isByDay(v, isText)) &&
  orNone(r.resettled, (v) => isByDay(v, Number.isFinite)) &&
  orNone(r.editedAt, isText) &&
  orNone(r.author, isText);
