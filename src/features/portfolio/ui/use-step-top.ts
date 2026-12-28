// Each step of a wizard opens at its top: the one before was scrolled down to its Next button. The
// focus goes there too, as the button that had it is gone, and the keyboard (Escape, Tab) and a
// screen reader would be left outside the dialog.

import { useEffect, useRef, useState, type RefObject } from "react";
import { useTooSoon } from "./use-too-soon";

/** `top`: the box around the steps, with `tabIndex={-1}`. Not for the step the dialog opens with.
 *  True while the step has only just come up: "Next" can be pressed twice, and an answer, a tick or
 *  "Undo this import" can be where it was. */
export function useStepTop(top: RefObject<HTMLElement | null>, step: string): boolean {
  const [first] = useState(step);
  const tooSoon = useTooSoon(false, step);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: "start" });
  }, [top, step]);
  return tooSoon && step !== first;
}
