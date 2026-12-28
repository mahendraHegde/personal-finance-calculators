// What a dialog knows about its number and date fields: which of them hold text that can't be read
// as a number (lib/util/number) or a date (lib/util/date). `NumberInput` and `DateInput` report
// themselves while they do, the `Field` around shows the message (not of a date: that comes when the
// field is left, and would move the form), the `Modal` around that names the field beside Save, and
// Save (the primary button) stays off, so nothing typed is ever left out of what is saved.

import { createContext, useCallback, useState } from "react";

/** Text by the id of the number field it is about. */
export type Problems = ReadonlyMap<string, string>;
/** Says what is wrong with the field `id`, or nothing any more. */
export type Report = (id: string, text: string | undefined) => void;

const NONE: Problems = new Map();

/** The dialog around a field: the names of its fields that can't be read, and where they report. */
export const UnreadableFields = createContext<Problems>(NONE);
export const ReportToDialog = createContext<Report | null>(null);
/** The numbers with a point that were in the dialog's fields, and whether each was typed there. In a
 *  currency without decimals a typed one is refused (BUG-134), but not one that is stored or that the
 *  app worked out from a rate, also when that is typed again. The dialog keeps them, as a field can
 *  go and come back with its text. */
export const TypedPoints = createContext<Map<string, boolean> | null>(null);
/** The labelled `Field` around a number field: its name, and where the message goes. */
export const FieldAround = createContext<{ label: string; report: Report } | null>(null);

export function useProblems(): [Problems, Report] {
  const [problems, setProblems] = useState<Problems>(NONE);
  const report = useCallback<Report>((id, text) => {
    setProblems((was) => {
      if (was.get(id) === text) return was;
      const next = new Map(was);
      if (text === undefined) next.delete(id);
      else next.set(id, text);
      return next;
    });
  }, []);
  return [problems, report];
}

/** How the id of a date field starts, so that the line beside Save calls it a date. */
export const DATE_ID = "date";

/** “Units”, “Price” and “Fee”: each name once. */
function inQuotes(names: readonly string[]): string {
  const known = [...new Set(names)].map((n) => `“${n}”`);
  return known.length > 1 ? `${known.slice(0, -1).join(", ")} and ${known[known.length - 1]}` : known.join("");
}

/** The line beside a Save that is off because of fields that can't be read. */
export function unreadableText(names: readonly string[]): string {
  const known = names.filter((n) => n !== "");
  const many = new Set(known).size > 1;
  return `${inQuotes(known) || "A number above"} can't be read as ${many ? "numbers" : "a number"}. Correct ${many ? "them" : "it"} and you can save.`;
}

/** The same beside the buttons of a form with a date (`FormButtons`), where there is room for four
 *  short lines: all its dates, as they have no words at the field, else the first of its numbers,
 *  which do. Nothing for a date that is still being typed (it reports itself without a name). */
export function unreadBesideSave(fields: Problems): { dates: string; number: string } {
  const isDate = (id: string): boolean => id.startsWith(DATE_ID);
  const dates = [...fields].filter(([id, name]) => isDate(id) && name !== "").map(([, name]) => name);
  const number = [...fields].find(([id]) => !isDate(id))?.[1];
  // Also true of 01/11/20, where only the year is short.
  const need = new Set(dates).size > 1 ? "need dates" : "needs a date";
  return {
    dates: dates.length > 0 ? `${inQuotes(dates)} ${need} like 31/12/2026.` : "",
    number: number === undefined ? "" : `${number ? inQuotes([number]) : "A number above"} can't be read as a number.`,
  };
}
