// What a dialog knows about its number fields: which of them hold text that can't be read as a
// number (lib/util/number). `NumberInput` reports itself while it does, the `Field` around it shows
// the message, the `Modal` around that names the field beside Save, and Save (the primary button)
// stays off, so nothing typed is ever left out of what is saved.

import { createContext, useCallback, useState } from "react";

/** Text by the id of the number field it is about. */
export type Problems = ReadonlyMap<string, string>;
/** Says what is wrong with the field `id`, or nothing any more. */
export type Report = (id: string, text: string | undefined) => void;

const NONE: Problems = new Map();

/** The dialog around a field: the names of its fields that can't be read, and where they report. */
export const UnreadableFields = createContext<Problems>(NONE);
export const ReportToDialog = createContext<Report | null>(null);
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

/** The line beside a Save that is off because of fields that can't be read. */
export function unreadableText(names: readonly string[]): string {
  const known = [...new Set(names.filter((n) => n !== ""))].map((n) => `“${n}”`);
  const what = known.length === 0 ? "A number above" : known.length === 1 ? known[0] : `${known.slice(0, -1).join(", ")} and ${known[known.length - 1]}`;
  return `${what} can't be read as ${known.length > 1 ? "numbers" : "a number"}. Correct ${known.length > 1 ? "them" : "it"} and you can save.`;
}
