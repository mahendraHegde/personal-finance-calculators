import { useLayoutEffect, useState } from "react";

/** True for the first second that something is on the screen: for a button that can come up right under the
 *  press that brought it. The second press of a double one, also a slow one, isn't meant for it, and
 *  nobody has read what it says by then. In a form (`typingEnds`) whoever types has seen it, and Enter
 *  right after that has to save. Every change of `since` starts the second again, also a change back: for a
 *  button in a list that a press moves, or that comes back under a window. */
export function useTooSoon(typingEnds = false, since: unknown = null): boolean {
  const [tooSoon, setTooSoon] = useState(true);
  const [last, setLast] = useState(since);
  if (since !== last) {
    setLast(since);
    setTooSoon(true);
  }
  // A layout effect: on a slow phone the wait of the step before could end in between, and end this one too.
  useLayoutEffect(() => {
    const end = () => setTooSoon(false);
    const over = setTimeout(end, 1000);
    if (typingEnds) window.addEventListener("input", end);
    return () => {
      clearTimeout(over);
      window.removeEventListener("input", end);
    };
  }, [typingEnds, since]);
  return tooSoon;
}
