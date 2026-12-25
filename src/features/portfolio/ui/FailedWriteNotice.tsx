// The one notice for a save that failed with no window to say it in (BUG-33): a button that saves at
// once, or a save in the background. Above everything, dialogs too, until it is dismissed.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { watchFailedWrites, type FailedWrite } from "../state/failed-writes";
import { Button } from "./components";
import { failedText } from "./use-saving";

export function FailedWriteNotice() {
  const [told, setTold] = useState<FailedWrite | null>(null);
  useEffect(() => watchFailedWrites(setTold), []);
  if (!told) return null;
  return createPortal(
    <div className="fixed inset-x-0 top-0 z-60 flex justify-center p-3">
      <div role="alert" className="flex w-full max-w-lg items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 shadow-lg">
        <p className="min-w-0 flex-1 self-center break-words">{failedText(told.error, told.what ?? "A change wasn't saved on this device")}</p>
        <Button variant="danger" className="min-h-11 shrink-0" onClick={() => setTold(null)}>
          Dismiss
        </Button>
      </div>
    </div>,
    document.body,
  );
}
