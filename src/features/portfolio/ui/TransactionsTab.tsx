// Transactions: the entries, and what repeats, one of the two at a time. What the app has to ask about
// recurring payments stands over both.

import { useId, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { InfoTip } from "../../../components/retirement/ui";
import type { RecurringPlan } from "../domain/recurring";
import { Expenses } from "./Expenses";
import { LEDGER_TAB_KEY, showEntries, type LedgerTab } from "./ledger-show";
import { Recurring } from "./Recurring";
import { RecurringQuestions } from "./RecurringQuestions";
import { RECURRING_HELP } from "./recurring-help";
import { SaidLine } from "./SaidLine";
import { useKeptState } from "./screen-memory";

const TABS: { id: LedgerTab; label: string }[] = [
  { id: "entries", label: "Entries" },
  { id: "recurring", label: "Recurring" },
];

export function TransactionsTab({ startImport = false, plan }: { startImport?: boolean; plan: RecurringPlan }) {
  const [kept, setTab] = useKeptState<LedgerTab>(LEDGER_TAB_KEY, "entries");
  // The import that a link asked for is on the entries, whichever was on show last.
  const [importing, setImporting] = useState(startImport);
  const tab = importing ? "entries" : kept;
  const id = useId();
  // What was done last, by any of the three, in one place. It goes with the next thing that is pressed or picked.
  const [said, setSaid] = useState<string | null>(null);
  const onNext = (e: SyntheticEvent): void => {
    if (said !== null && e.target instanceof Element && e.target.closest("button, a, input, select")) setSaid(null);
  };
  const pick = (to: LedgerTab): void => {
    setImporting(false);
    setTab(to);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const to = tab === "entries" ? "recurring" : "entries";
    pick(to);
    document.getElementById(`${id}-${to}`)?.focus();
  };
  return (
    <div className="space-y-4" onClickCapture={onNext} onChangeCapture={onNext}>
      {said !== null && <SaidLine text={said} />}
      <RecurringQuestions plan={plan} onSaid={setSaid} />
      <div className="flex flex-wrap items-center gap-1">
        <div role="tablist" aria-label="Show" onKeyDown={onKeyDown} className="grid flex-1 grid-cols-[1fr_1fr] gap-1 rounded-lg bg-slate-100 p-1 sm:flex-none sm:basis-80">
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`${id}-${t.id}`}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`${id}-panel`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => pick(t.id)}
              className={`min-h-11 rounded-md px-1 text-sm font-medium transition ${tab === t.id ? "bg-white text-blue-600 shadow-sm" : "text-slate-600 hover:text-slate-800"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <InfoTip large label="Entries and Recurring" text={RECURRING_HELP.switch} />
      </div>
      {/* It can have the focus: after a button in it that goes when it is pressed, and after a window that a row opened. */}
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} tabIndex={-1} className="outline-none">
        {tab === "entries" ? (
          <Expenses startImport={importing} onSaid={setSaid} />
        ) : (
          <Recurring
            plan={plan}
            onSaid={setSaid}
            onShowPayments={(rule) => {
              showEntries({ recurring: { except: false, values: [rule.id] } });
              pick("entries");
              document.getElementById(`${id}-entries`)?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}
