// Who an entry, or a recurring payment, is split between: a button for each person.

import type { Person } from "../model/types";
import { formatMoney } from "../../../lib/util/format";

export function SplitBetween({
  people,
  members,
  onChange,
  amount,
  currency,
}: {
  people: readonly Person[];
  members: readonly string[];
  onChange: (members: string[]) => void;
  /** What is split, NaN while nothing readable is typed. */
  amount: number;
  currency: string;
}) {
  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-slate-500">Split equally between</span>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Split equally between">
        {people.map((p) => {
          const on = members.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? members.filter((x) => x !== p.id) : [...members, p.id])}
              className={`min-h-10 rounded-full border px-4 text-sm font-medium transition ${
                on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-600"
              }`}
            >
              {p.name}
            </button>
          );
        })}
      </div>
      <span className={`mt-1 block text-xs ${members.length >= 2 ? "text-slate-400" : "text-amber-700"}`}>
        {members.length >= 2 ? `Each pays ${Number.isFinite(amount) && amount > 0 ? formatMoney(amount / members.length, currency) : "an equal share"}.` : "Pick at least two people."}
      </span>
    </div>
  );
}
