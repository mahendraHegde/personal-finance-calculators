// Saving from a window (BUG-33): the window stays open until the write is through. Meanwhile its
// buttons are off, so a second tap can't save twice; when it fails, the reason shows and everything
// typed is still there to save again.

import { createElement, useEffect, useRef, useState, type ReactNode } from "react";
import { changedMeanwhile } from "../state/changed-meanwhile";
import { isWrittenButNotReloaded } from "../state/store";
import { ChangedQuestion } from "./ChangedQuestion";
import { humanError } from "./sync-readings";

export interface Saving {
  /** A write is on its way: Save, Delete and Cancel are off, and the dialog can't be closed. */
  saving: boolean;
  /** Why the last one failed, for `SaveError`: as text, or the question it stopped for. */
  failed: ReactNode;
  /** Run `write`, then `done` once it is through. Nothing while another one runs. An error in
   *  `done` isn't one of the write, so it never reads as "not saved". */
  save: (write: () => Promise<unknown>, done: () => void, what?: string) => void;
  /** Forget why the last one failed: for a question that is asked anew. */
  forget: () => void;
}

/** What to say when a write failed: `what` didn't happen, and why. A write that went through, after
 *  which the data couldn't be read again, isn't called failed. */
export function failedText(e: unknown, what = "Not saved"): string {
  return isWrittenButNotReloaded(e) ? humanError(e) : `${what}: ${humanError(e)}`;
}

export function useSaving(): Saving {
  const running = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<ReactNode>(null);
  // A button that is off loses the focus to the page. Once it is on again it has it back, and when it is gone the
  // window that stayed open has it: else Escape and Tab would do nothing there.
  const pressed = useRef<Element | null>(null);
  useEffect(() => {
    const was = pressed.current;
    if (saving || was === null) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    const to = was !== document.body && was.isConnected ? was : [...document.querySelectorAll('[role="dialog"]')].pop();
    (to as HTMLElement | undefined)?.focus({ preventScroll: true });
  }, [saving]);
  const save = (write: () => Promise<unknown>, done: () => void, what?: string): void => {
    if (running.current) return;
    running.current = true;
    pressed.current = document.activeElement;
    setSaving(true);
    setFailed(null);
    const over = (): void => {
      running.current = false;
      setSaving(false);
    };
    // Called inside a promise, so a write that fails before it starts is told of too.
    new Promise<unknown>((resolve) => resolve(write())).then(
      () => {
        over();
        done();
      },
      (e: unknown) => {
        over();
        const changed = changedMeanwhile(e);
        setFailed(changed ? createElement(ChangedQuestion, { records: changed.records, saveMine: changed.saveMine }) : failedText(e, what));
      },
    );
  };
  return { saving, failed, save, forget: () => setFailed(null) };
}
