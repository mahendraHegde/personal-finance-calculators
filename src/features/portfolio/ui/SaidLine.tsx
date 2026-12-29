import { useEffect, useRef } from "react";

/** What was done, in green. The page can be scrolled far from here, and what was pressed is often gone with its
 *  window: so it comes into view, clear of the fixed bars, and the keyboard goes on from here. */
export function SaidLine({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // An effect, not a ref callback: a window that closes in the same step gives the focus back first, and then it is here.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
    ref.current?.focus({ preventScroll: true });
  }, [text]);
  return (
    <p key={text} ref={ref} tabIndex={-1} className="scroll-mt-20 scroll-mb-24 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 outline-none [overflow-wrap:anywhere]" role="status">
      {text}
    </p>
  );
}
