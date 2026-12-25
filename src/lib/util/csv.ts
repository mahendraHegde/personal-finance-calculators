// Dependency-free CSV parsing (RFC 4180-ish): quoted fields, embedded commas /
// newlines / quotes (escaped as ""), and CRLF or LF line endings. Used to import
// broker / mutual-fund transaction exports entirely IN THE BROWSER — the file
// never leaves the device. Pure and unit-tested; no external library.

/** What a file that isn't text is, going by its first bytes. Null: it may be a CSV. */
export function notText(bytes: Uint8Array): "excel" | "pdf" | null {
  const starts = (...b: number[]): boolean => b.every((x, i) => bytes[i] === x);
  if (starts(0x50, 0x4b) || starts(0xd0, 0xcf, 0x11, 0xe0)) return "excel"; // xlsx is a zip; xls is OLE
  return starts(0x25, 0x50, 0x44, 0x46) ? "pdf" : null;
}

/** The text of a file: UTF-16 when it says so, else UTF-8, else (older Windows programs, where
 *  "é" and "£" are one byte) Windows-1252. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Parse CSV text into a matrix of rows × string cells. A trailing newline does
 *  not produce an empty final row; a blank line inside the file becomes a
 *  single-empty-cell row `[""]` (callers skip blanks). Never throws.
 *
 *  A quote that opens a cell and is never closed, or whose cell runs over a line break and then
 *  goes on after the closing quote, was only a character in the text: the cell is read again
 *  without it, so it can't swallow the rows below. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  // Strip a leading UTF-8 BOM (Excel exports often include one).
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  /** Where the open quote is, or -1 outside quotes. */
  let open = -1;
  /** The quoted cell has a line break in it. */
  let spans = false;

  const endField = (): void => {
    row.push(field);
    field = "";
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };
  const endsCell = (at: number): boolean => {
    while (s[at] === " ") at++;
    return at >= s.length || s[at] === delimiter || s[at] === "\n" || s[at] === "\r";
  };

  for (let i = 0; i < s.length || open >= 0; i++) {
    const c = s[i];
    if (open >= 0) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"'; // escaped quote
        i++;
      } else if (c === undefined || (c === '"' && spans && !endsCell(i + 1))) {
        i = open; // not an opening quote after all: carry on right behind it
        field = '"';
        open = -1;
      } else if (c === '"') {
        open = -1; // closing quote
      } else {
        spans ||= c === "\n" || c === "\r";
        field += c;
      }
      continue;
    }
    if (c === '"' && field.trim() === "") {
      open = i; // a quote only opens a field at its START (spaces before it don't count)
      spans = false;
      field = "";
    } else if (c === delimiter) {
      endField();
    } else if (c === "\n") {
      endRow();
    } else if (c === "\r") {
      endRow(); // a lone CR also ends a row
      if (s[i + 1] === "\n") i++;
    } else {
      field += c; // a stray quote mid-field included: never swallow delimiters
    }
  }
  // Flush the last field/row unless the text ended exactly on a row terminator
  // (in which case field is "" and row is empty — don't emit a phantom row).
  if (field !== "" || row.length > 0) endRow();
  return rows;
}

const blankLine = (r: string[]): boolean => r.length === 1 && r[0]!.trim() === "";

/** What separates the cells: a comma, a semicolon (where the comma is the decimal mark) or a tab
 *  (cells copied from a spreadsheet). The one that cuts the most lines into the same number of
 *  cells, and the more cells when two do. */
function delimiterOf(text: string): string {
  const head = text.length > 20000 ? text.slice(0, text.lastIndexOf("\n", 20000) + 1 || 20000) : text;
  let best = { delimiter: ",", lines: 0, width: 0 };
  for (const delimiter of [",", ";", "\t"]) {
    const byWidth = new Map<number, number>();
    for (const r of parseCsv(head, delimiter)) if (r.length > 1) byWidth.set(r.length, (byWidth.get(r.length) ?? 0) + 1);
    for (const [width, lines] of byWidth) {
      if (lines > best.lines || (lines === best.lines && width > best.width)) best = { delimiter, lines, width };
    }
  }
  return best.delimiter;
}

/** The file's lines as cells, without the blank ones. */
export const csvLines = (text: string): string[][] => parseCsv(text, delimiterOf(text)).filter((r) => !blankLine(r));

/** Parsed CSV as header + record objects, keyed by trimmed header names. Missing cells are "". */
export interface CsvTable {
  headers: string[];
  rows: Array<Record<string, string>>;
  /** Rows that can't be trusted, by their 1-based number, with the reason. */
  bad?: ReadonlyMap<number, string>;
}

/** The lines below `header` as records (-1: the file has no line with column names). A row with
 *  more filled cells than there are columns is marked bad: a comma in a text without quotes moved
 *  its cells, so its amount may come from another column. */
export function csvTable(lines: string[][], header = 0): CsvTable {
  const data = lines.slice(header + 1);
  const names = header < 0 ? [] : (lines[header] ?? []);
  const filled = data.map((r) => {
    let n = r.length;
    while (n > 0 && r[n - 1]!.trim() === "") n--;
    return n;
  });
  const widest = filled.reduce((a, b) => Math.max(a, b), 0);
  // The same extra cell on every row isn't a mistake but a column without a name.
  const extra = header < 0 || (data.length > 2 && filled.every((n) => n === widest));
  const width = extra ? Math.max(widest, names.length) : names.length;

  // Disambiguate duplicate (or trim-collided) header names — "Amount" appearing
  // twice becomes "Amount" + "Amount (2)" — so no column is silently overwritten and
  // each stays independently selectable in the mapping UI. A column without a name gets one if
  // it has anything in it.
  const seen = new Map<string, number>();
  const columns: Array<{ at: number; name: string }> = [];
  for (let at = 0; at < width; at++) {
    const given = (names[at] ?? "").trim();
    if (given === "" && !data.some((r) => (r[at] ?? "").trim() !== "")) continue;
    const base = given || `Column ${at + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    columns.push({ at, name: n === 1 ? base : `${base} (${n})` });
  }
  const bad = new Map<number, string>();
  const rows = data.map((cells, i) => {
    if (filled[i]! > width) bad.set(i + 1, "It has more cells than the file has columns. A comma in a text without quotes does that, and the amount could be the wrong cell.");
    const rec: Record<string, string> = {};
    for (const { at, name } of columns) rec[name] = (cells[at] ?? "").trim();
    return rec;
  });
  return { headers: columns.map((c) => c.name), rows, ...(bad.size > 0 ? { bad } : {}) };
}

/** A CSV whose first filled line has the column names. */
export function parseCsvTable(text: string): CsvTable {
  return csvTable(csvLines(text));
}
