// The phone's Back button (and the browser's) while a wizard is open. The app is one page, so Back
// would leave it, and everything chosen in the wizard would be gone.

import { useEffect, useRef } from "react";

const HELD = "held for a dialog";
/** The wizard has closed, and its entry in the history is about to go. */
let letGo: ReturnType<typeof setTimeout> | undefined;

/** `onBack` runs when Back is pressed, in place of leaving the page. For one component at a time. */
export function useBackButton(onBack: () => void): void {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    // One entry more than the page has: Back takes that one, and it is put there again.
    const hold = (): void => {
      if (history.state !== HELD) history.pushState(HELD, "");
    };
    const pressed = (): void => {
      hold();
      latest.current();
    };
    clearTimeout(letGo);
    hold();
    window.addEventListener("popstate", pressed);
    return () => {
      window.removeEventListener("popstate", pressed);
      // Not at once: React's development mode closes and opens every component when it starts.
      letGo = setTimeout(() => {
        if (history.state === HELD) history.back();
      });
    };
  }, []);
}
