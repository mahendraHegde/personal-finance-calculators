import { useEffect, useState } from "react";

/** The width an element has on the screen, as [ref for the element, width]: a chart drawn at that width
 *  keeps text of ~11px on a phone instead of shrinking with a fixed viewBox. */
export function useMeasuredWidth(before: number): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(before);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}
