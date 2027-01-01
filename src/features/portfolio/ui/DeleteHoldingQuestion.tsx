import { useEffect, useId, useRef, type ReactNode } from "react";
import type { DeleteQuestion } from "../domain/delete-question";
import { Button, SaveError } from "./components";

/** The question over a holding's buttons before it is deleted, and over those of an entry that a
 *  deposit's payout arrived as. It takes the focus, so it is read out, and
 *  gives it back when it goes. "Delete it" stands on the right: "Delete holding", which opened it, is on
 *  the left, so the second tap of a double tap never lands on it. */
export function DeleteHoldingQuestion({
  question,
  deleting,
  failed,
  onDelete,
  onKeep,
}: {
  question: Pick<DeleteQuestion, "title" | "says">;
  deleting: boolean;
  /** Why the last try didn't delete it. */
  failed: ReactNode;
  onDelete: () => void;
  onKeep: () => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus({ preventScroll: true });
    return () => {
      // Only a focus that went with the question: not one that is in another field or window by now.
      if (before instanceof HTMLElement && before.isConnected && document.activeElement === document.body) before.focus({ preventScroll: true });
    };
  }, []);
  // In sight with its buttons, also when a failure makes it longer.
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" }); // in braces: newer browsers give back a promise
  }, [failed]);
  return (
    <div ref={box} tabIndex={-1} role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-says`} className="scroll-mb-4 space-y-1 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 outline-none [overflow-wrap:anywhere]">
      <p id={`${id}-title`} className="text-sm font-medium">
        {question.title}
      </p>
      <div id={`${id}-says`} className="space-y-1">
        {question.says.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      <SaveError text={failed} />
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" className="min-h-11" onClick={onKeep} disabled={deleting}>
          Keep it
        </Button>
        <Button variant="danger" className="min-h-11" onClick={onDelete} disabled={deleting}>
          {deleting ? "Deleting…" : "Delete it"}
        </Button>
      </div>
    </div>
  );
}
