// For a figure that adds up every entry: it is worked out once the choices behind it have stopped
// changing, not on every key or tap.

import { useEffect, useState } from "react";

/** `value` once it has stayed the same for `ms`, null until the first time. While it differs from
 *  the one asked for, the figures on hand are for another choice: show none. */
export function useSettled<T>(value: T, ms = 300): T | null {
  const [settled, setSettled] = useState<{ value: T } | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setSettled({ value }), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled === null ? null : settled.value;
}
