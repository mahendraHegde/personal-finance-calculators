// Opening the file and reading it: shared by the bank and the broker import. Choosing or pasting it,
// which line has the column names, and how its dates and numbers are written.

import { useId, useState } from "react";
import type { CsvTable } from "../../../lib/util/csv";
import { formatDate } from "../../../lib/util/format";
import { parseImportDate, parseImportNumber } from "../domain/import/common";
import { openImport, withHeader, type ImportFile } from "../domain/import/layout";
import { Button, Field, Select } from "./components";
import { Question } from "./ImportShared";

/** Choose a file, or paste cells copied from a spreadsheet. */
export function FileChoice({ file, onFile }: { file: ImportFile | null; onFile: (f: ImportFile) => void }) {
  const [error, setError] = useState("");
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const pasteId = useId();

  const open = (name: string, content: Uint8Array | string): void => {
    const f = openImport(name, content);
    setError(typeof f === "string" ? f : "");
    if (typeof f !== "string") onFile(f);
  };
  const choose = async (f: File | undefined): Promise<void> => {
    if (!f) return;
    try {
      open(f.name, new Uint8Array(await f.arrayBuffer()));
    } catch {
      setError("That file couldn't be opened. Choose it again.");
    }
  };

  return (
    <div className="space-y-2">
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-500 [overflow-wrap:anywhere]">{file ? `${file.name} is open. Choose another` : "The CSV file"}</span>
        <input
          type="file"
          // Excel files too: choosing one says how to go on, where a greyed-out file says nothing.
          accept=".csv,.txt,.tsv,.xls,.xlsx,text/csv,text/plain,text/tab-separated-values"
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = ""; // so the same file, saved again, can be chosen again
          }}
          className="block min-h-11 w-full rounded-lg border border-slate-300 p-2 text-sm"
        />
      </label>
      {error !== "" && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {pasting ? (
        <div>
          <label htmlFor={pasteId} className="mb-1 block text-xs font-medium text-slate-500">
            Paste the cells, with the line of column names
          </label>
          <textarea
            id={pasteId}
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border border-slate-300 p-2 font-mono text-xs"
          />
          <Button variant="ghost" className="min-h-11" disabled={text.trim() === ""} onClick={() => open("Pasted rows", text)}>
            Read these rows
          </Button>
        </div>
      ) : (
        <button type="button" className="min-h-11 text-sm text-blue-600" onClick={() => setPasting(true)}>
          Or paste rows copied from a spreadsheet
        </button>
      )}
    </div>
  );
}

/** Which line has the column names. */
export function HeaderLine({ file, onFile }: { file: ImportFile; onFile: (f: ImportFile) => void }) {
  const shown = (l: string[]): string => {
    const t = l.map((c) => c.trim()).filter((c) => c !== "").join(", ");
    return t.length > 60 ? `${t.slice(0, 60)}…` : t;
  };
  return (
    <Field label="The line with the column names" hint="Lines above it, such as the bank's own details, aren't rows.">
      <Select
        value={String(file.header)}
        onChange={(v) => onFile(withHeader(file, Number(v)))}
        options={[
          { value: "-1", label: "None: the file starts with a row" },
          ...file.lines.slice(0, Math.max(20, file.header + 1)).map((l, i) => ({ value: String(i), label: `${i + 1}: ${shown(l)}` })),
        ]}
      />
    </Field>
  );
}

/** How the file writes its dates. Asked when both ways make sense; otherwise what was found, which
 *  can be changed. */
export function DateOrder({ samples, dayFirst, onChange }: { samples: string[]; dayFirst: boolean | null; onChange: (dayFirst: boolean) => void }) {
  const read = (raw: string, d: boolean): string => {
    const day = parseImportDate(raw, d);
    return day ? formatDate(day) : "not a date";
  };
  // One that differs between the two, so the choice can be made by looking at it.
  const example = samples.find((x) => parseImportDate(x, true) !== parseImportDate(x, false)) ?? samples[0];
  if (example === undefined) return null;
  if (dayFirst === null) {
    return (
      <Question<"dmy" | "mdy">
        title={`Which day is ${example}?`}
        value={null}
        onAnswer={(v) => onChange(v === "dmy")}
        answers={[
          { value: "dmy", label: read(example, true), detail: "The day comes first (DD/MM/YYYY)." },
          { value: "mdy", label: read(example, false), detail: "The month comes first (MM/DD/YYYY), as in the US." },
        ]}
      >
        <p>Every date in this file could be read both ways, so the answer sets all of them.</p>
      </Question>
    );
  }
  return (
    <Field label="Dates are written as" hint={`${example} is read as ${read(example, dayFirst)}.`}>
      <Select
        value={dayFirst ? "dmy" : "mdy"}
        onChange={(v) => onChange(v === "dmy")}
        options={[
          { value: "dmy", label: "DD/MM/YYYY" },
          { value: "mdy", label: "MM/DD/YYYY" },
        ]}
      />
    </Field>
  );
}

/** Whether the file writes 1,234.56 or 1.234,56, with one of its numbers as it is taken: `read` is
 *  `file` with the numbers written the plain way. */
export function NumberStyle({ file, read, column, comma, onChange }: { file: CsvTable; read: CsvTable; column: string; comma: boolean; onChange: (comma: boolean) => void }) {
  const at = Math.max(0, file.rows.findIndex((r) => /[.,]/.test(r[column] ?? "")));
  const raw = file.rows[at]?.[column] ?? "";
  const n = parseImportNumber(read.rows[at]?.[column] ?? "");
  return (
    <Field label="Numbers are written as" hint={raw === "" ? undefined : `${raw} is read as ${n === null ? "no number" : n.toLocaleString("en-US", { maximumFractionDigits: 8 })}.`}>
      <Select
        value={comma ? "comma" : "dot"}
        onChange={(v) => onChange(v === "comma")}
        options={[
          { value: "dot", label: "1,234.56" },
          { value: "comma", label: "1.234,56" },
        ]}
      />
    </Field>
  );
}

/** Rows whose status says they aren't final, left out unless the person ticks them. */
export function StatusChoice({ counts, skipped, onChange }: { counts: Record<string, number>; skipped: ReadonlySet<string>; onChange: (skipped: ReadonlySet<string>) => void }) {
  return (
    <fieldset className="rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium text-slate-700">Import rows with this status</legend>
      <p className="text-xs text-slate-500">A rejected order never happened, and a pending payment can still change. Those are left out unless you tick them.</p>
      {Object.entries(counts).map(([status, n]) => (
        <label key={status} className="flex min-h-11 items-center gap-2 text-sm text-slate-700 [overflow-wrap:anywhere]">
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0"
            checked={!skipped.has(status)}
            onChange={() => {
              const next = new Set(skipped);
              if (!next.delete(status)) next.add(status);
              onChange(next);
            }}
          />
          {status} ({n})
        </label>
      ))}
    </fieldset>
  );
}
