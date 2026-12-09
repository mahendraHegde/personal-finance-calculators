// Building blocks for list orders that rank by a figure.

/** A figure a list can be ranked by: a finite number, or null (missing) for anything else, so a
 *  NaN or an Infinity from bad data can't scramble the order or jump to the top. */
export function rankable(v: number | null | undefined): number | null {
  return v !== null && v !== undefined && Number.isFinite(v) ? v : null;
}

/** Compares two figures for a list order in which a missing one (null) goes last whichever way the
 *  list runs, so "smallest first" opens on real figures and not on a run of blanks. `dir` is 1 for
 *  smallest first and -1 for largest first. 0 is a tie (equal, or both missing), which the caller
 *  breaks its own way. */
export function missingLast(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return a === b ? 0 : dir * (a - b);
}
