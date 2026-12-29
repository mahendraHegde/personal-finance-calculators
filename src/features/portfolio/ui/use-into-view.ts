import { useEffect, useRef, type RefObject } from "react";

const isTypedIn = (e: Element | null): boolean => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && e.type !== "checkbox" && e.type !== "radio");

/** For what comes up further down in a form because of what was picked or typed above it: brings it into view, once
 *  each time that `there` becomes true. It leaves the focus alone, and nothing moves under someone who types: then
 *  it waits until they are out of the text fields, and until the tap that took them out is over. */
export function useIntoView<T extends HTMLElement>(there: boolean): RefObject<T | null> {
  const ref = useRef<T>(null);
  const before = useRef(there); // what a form opens with isn't new
  useEffect(() => {
    if (there === before.current) return;
    before.current = there;
    if (!there) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (): void => {
      if (isTypedIn(document.activeElement)) return;
      window.removeEventListener("focusout", later);
      ref.current?.scrollIntoView({ block: "nearest" });
    };
    const later = (): void => {
      clearTimeout(timer);
      timer = setTimeout(show, 300);
    };
    window.addEventListener("focusout", later);
    show();
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focusout", later);
    };
  }, [there]);
  return ref;
}
