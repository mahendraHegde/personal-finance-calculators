// The question over a form's buttons when what it was opened with was changed or deleted meanwhile
// (BUG-137). The form and everything typed in it stay; nothing is saved until the person says whose.

import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Entity } from "../../../lib/storage/types";
import { formatDate } from "../../../lib/util/format";
import { isValidIsoDate } from "../domain/holdings";
import type { Changed } from "../state/changed-meanwhile";
import { usePortfolio } from "../state/context";
import { Collections } from "../model/schema";
import { Button } from "./components";
import { InDialog } from "./in-dialog";
import { humanField, label, makeNameResolver, showValue, type DisplayContext, type RecordResolver } from "./merge-labels";
import { useTooSoon } from "./use-too-soon";

export function ChangedQuestion({ records, saveMine }: { records: readonly Changed[]; saveMine: () => void }) {
  const { state, store } = usePortfolio();
  const dialog = useContext(InDialog);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const tooSoon = useTooSoon(); // in a tall window it comes up where Save was
  const [saveOff, setSaveOff] = useState<"now" | "before">(); // when "Save mine" was tapped, and whether it still is
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (saveOff !== "before") box.current?.scrollIntoView({ block: "nearest" }); // in braces: newer browsers give back a promise
  }, [saveOff]); // when it gets longer too, or its buttons are behind those of the form (`FormButtons`)
  // `dialog` is another one after every change in the form.
  useLayoutEffect(() => {
    if (dialog.save()) setSaveOff((was) => was && "before");
  }, [dialog]);
  // Behind this form the newer one shows, whatever is chosen here, and the names in it are known.
  useEffect(() => {
    store.reloadIfChangedElsewhere().catch(() => undefined);
  }, [store]);

  const record: RecordResolver = (collection, of) => (state[collection as "accounts"] as readonly Entity[]).find((r) => r.id === of);
  const names: DisplayContext = { record, name: makeNameResolver(record) };
  const value = (field: string, of: Entity, other: Entity): string => {
    const [v, o] = [of, other].map((r) => (r as unknown as Record<string, unknown>)[field]);
    return typeof v === "string" && isValidIsoDate(v) ? formatDate(v) : showValue(field, v, of, names, o);
  };
  const [one] = records;
  const what = label(one.collection, 1);
  const deleted = !one.now;
  return (
    <div ref={box} tabIndex={-1} role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-says`} className="scroll-mb-4 space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 outline-none [overflow-wrap:anywhere]">
      <p id={`${id}-title`} className="font-medium">
        This {what} was {deleted ? "deleted" : "changed"} after you opened it, in another tab or on another device. Yours isn't saved yet.
      </p>
      <div id={`${id}-says`} className="space-y-2">
        {records.map(
          (c) =>
            c.now && (
              <ul key={c.was.id} className="list-disc space-y-1 pl-5">
                {c.fields.map((f) => (
                  <li key={f} className="first-letter:uppercase">
                    {humanField(f)}: now {value(f, c.now!, c.was)}. It was {value(f, c.was, c.now!)}.
                  </li>
                ))}
              </ul>
            ),
        )}
        <p>
          {!deleted
            ? "Save mine puts in what this form shows instead. Keep the newer one closes the form without it."
            : one.collection === Collections.holdings
              ? "Save mine brings it back as this form shows it, but not its transactions, which were deleted with it."
              : "Save mine brings it back as this form shows it. Leave it deleted closes the form without it."}
        </p>
      </div>
      {/* It keeps its place once Save is on again: the form would move, under a tap that is on its way. */}
      {saveOff && (
        <p role="alert" className={`font-medium ${saveOff === "now" ? "" : "invisible"}`}>
          Save is off, as something in this form is missing or wrong. Put it right, then tap Save mine again.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {/* Not the primary button: Enter in a field presses that one, and it must stay the form's. */}
        <Button variant="ghost" className="min-h-11" disabled={tooSoon} onClick={dialog.close}>
          {deleted ? "Leave it deleted" : "Keep the newer one"}
        </Button>
        <Button
          variant="danger"
          className="min-h-11"
          disabled={tooSoon}
          onClick={() => {
            const save = dialog.save();
            if (!save) return setSaveOff("now");
            saveMine();
            save.click(); // as the form is now: more may have been typed since the question came
          }}
        >
          Save mine
        </Button>
      </div>
    </div>
  );
}
