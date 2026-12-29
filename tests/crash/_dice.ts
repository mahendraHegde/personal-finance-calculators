/** Random numbers that come out the same each time for the same start. */
export function dice(start: number): (sides: number) => number {
  let s = Math.imul(start, 7919);
  return (sides) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % sides;
  };
}
