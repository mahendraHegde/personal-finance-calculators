// Settings, under Import history: entries that a past import may have put in twice. The person looks
// through them; nothing changes until they delete one.

import { useMemo, useState } from "react";
import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import { isAutopayTransaction } from "../domain/autopay";
import { isRecurringTransaction } from "../domain/recurring";
import { sharedRows, sureDoubles } from "../domain/balance-checks";
import { cantGo, doubledEvents, doubledTransactions, type Double } from "../domain/import/doubles";
import { hash53 } from "../../../lib/util/hash";
import type { HoldingEvent, ID, Transaction } from "../model/types";
import { usePortfolio } from "../state/context";
import { Button, Card, SectionTitle } from "./components";
import { failedText } from "./use-saving";
import { useTooSoon } from "./use-too-soon";

const KEY = "portfolio-import-not-doubles";
const KEEP = 1000;
const PAGE = 10;

/** The pairs the person said are two entries, on this device: a short number for each. */
function readKept(): string[] {
  try {
    const all: unknown = JSON.parse(globalThis.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(all) ? all.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // storage blocked: the pairs are just listed again
  }
}

interface Line {
  id: ID;
  title: string;
  detail: string;
  /** Why it can't be the one to delete, if so. */
  stays?: string;
}
interface Pair {
  key: string;
  kind: "transactions" | "holdingEvents";
  lines: [Line, Line];
  /** Both stand for one row of a file: two devices answered an import differently. */
  sure: boolean;
}

const STAYS = {
  autopay: "The card's auto-pay records it, so it can't be deleted here.",
  transfer: "It is a transfer, so it moved money in the other account too: delete the other entry instead.",
};

const fromFile = (id: ID): boolean => /^(imptxn|import):/.test(id);
const EVENT: Partial<Record<HoldingEvent["type"], string>> = { opening: "Starting position", buy: "Buy", sell: "Sale", dividend: "Dividend", adjustment: "Adjustment" };

export function ImportDoublesCard() {
  const { state, store } = usePortfolio();
  // The Home screen sends people here for the ones that are sure: those are listed at once.
  const [open, setOpen] = useState(() => sureDoubles(state.transactions).length + sureDoubles(state.holdingEvents).length > 0);
  const [kept, setKept] = useState(readKept);
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const imported = useMemo(() => [state.transactions, state.holdingEvents].some((l) => l.some((x) => fromFile(x.id) || x.importedAs?.length)), [state.transactions, state.holdingEvents]);

  const pairs = useMemo<Pair[]>(() => {
    if (!open) return [];
    const account = (id: ID | undefined): string => state.accounts.find((a) => a.id === id)?.name ?? "an account that is gone";
    const txn = (t: Transaction): Line => ({
      id: t.id,
      title: `${t.note ?? "No note"}, ${formatMoneyExact(t.amount, t.currency)}`,
      detail: [
        formatDate(t.date),
        t.type === "transfer" ? `transfer from ${account(t.accountId)} to ${account(t.transferToAccountId)}` : `${t.type === "income" ? "into" : "out of"} ${account(t.accountId)}`,
        isAutopayTransaction(t) ? "recorded by the card's auto-pay" : isRecurringTransaction(t) ? "added as a recurring payment" : fromFile(t.id) ? "from a file" : "entered in the app",
        t.excludeFromBalance ? "for reporting only" : "",
      ].filter(Boolean).join(", "),
    });
    const holding = new Map(state.holdings.map((h) => [h.id, h]));
    const event = (e: HoldingEvent): Line => ({
      id: e.id,
      title: `${EVENT[e.type] ?? e.type} of ${holding.get(e.holdingId)?.name ?? "a holding that is gone"}${e.units ? `, ${e.units} units` : ""}, ${formatMoneyExact(e.amount ?? (e.units ?? 0) * (e.price ?? 0), holding.get(e.holdingId)?.currency ?? "")}`,
      detail: `${formatDate(e.date)}, ${fromFile(e.id) ? "from a file" : "entered in the app"}`,
      ...(e.txnId !== undefined || e.closes ? { stays: "It closed this holding: delete it there." } : {}),
    });
    const say = <T extends { id: ID; importedAs?: ID[] }>(kind: Pair["kind"], line: (x: T) => Line) => ({ first, second }: Double<T>): Pair => ({ key: hash53(`${kind}|${[first.id, second.id].sort().join("|")}`), kind, lines: [line(first), line(second)], sure: sharedRows(first, second).length > 0 });
    return [
      ...doubledTransactions(state.transactions, state.accounts).map((d) => {
        const p = say("transactions", txn)(d);
        const why = [cantGo(d.first, d.second), cantGo(d.second, d.first)];
        // Neither can go: two transfers of one payment between different accounts, for example.
        const none = why[0] && why[1] && why.includes("transfer") ? "It is a transfer between other accounts than the other one: change one of the two in Transactions." : undefined;
        const lines = p.lines.map((l, i) => (why[i] ? { ...l, stays: why[i] === "transfer" ? (none ?? STAYS.transfer) : STAYS.autopay } : l)) as Pair["lines"];
        return { ...p, lines };
      }),
      ...doubledEvents(state.holdingEvents.filter((e) => holding.has(e.holdingId))).map(say("holdingEvents", event)),
    ].filter((p) => p.sure || !p.lines[0].stays || !p.lines[1].stays);
  }, [open, state.transactions, state.accounts, state.holdings, state.holdingEvents]);
  const known = useMemo(() => new Set(kept), [kept]);
  const listed = pairs.filter((p) => p.sure || !known.has(p.key));
  const shown = listed.slice(0, limit);
  // "Both are right" of the next pair comes up right under the tap on this one.
  const tooSoon = useTooSoon(false, shown.map((p) => p.key).join());

  if (!imported) return null; // nothing came from a file: nothing to look for

  const drop = (p: Pair, goes: Line, stays: Line): void => {
    if (!window.confirm(`Delete “${goes.title}” (${goes.detail})? “${stays.title}” (${stays.detail}) stays.`)) return;
    setBusy(true);
    setError(null);
    void store
      .dropDouble(p.kind, goes.id, stays.id)
      .catch((e: unknown) => setError(failedText(e, "It wasn't deleted, and nothing was changed")))
      .finally(() => setBusy(false));
  };
  const keepBoth = (p: Pair): void => {
    const next = [p.key, ...kept].slice(0, KEEP);
    setKept(next);
    try {
      globalThis.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: hidden until the app is opened again.
    }
    if (!p.sure) return;
    setBusy(true);
    setError(null);
    void store
      .keepDoubles(p.kind, p.lines[0].id, p.lines[1].id)
      .catch((e: unknown) => setError(failedText(e, "That wasn't saved, and nothing was changed")))
      .finally(() => setBusy(false));
  };

  return (
    <Card>
      <SectionTitle>Doubles from imports</SectionTitle>
      <p className="mb-3 text-sm text-slate-500">
        An import now asks about rows you already have. Older versions didn't, so an entry you typed that was also in a file, or a file read twice in two ways, can be there twice. So can a
        payment that two of your devices know from different files. This looks for them. Nothing changes unless you delete one.
      </p>
      {error && <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {!open ? (
        <Button variant="ghost" className="min-h-11" onClick={() => setOpen(true)}>
          Look for doubles
        </Button>
      ) : listed.length === 0 ? (
        <p className="text-sm text-slate-600">{pairs.length === 0 ? "None found." : "Nothing left to look at."}</p>
      ) : (
        <>
          <p className="text-sm font-medium text-slate-700">
            {listed.length === 1 ? "1 pair may be one and the same" : `${listed.length} pairs may each be one and the same`}
          </p>
          <ul className="divide-y divide-slate-100 [overflow-wrap:anywhere]">
            {shown.map((p) => (
              <li key={p.key} className="py-2">
                {p.lines.map((line, i) => (
                  <div key={line.id} className="flex items-center justify-between gap-3 py-1">
                    <div className="min-w-0 text-sm text-slate-700">
                      {line.title}
                      <span className="block text-xs text-slate-500">
                        {line.detail}
                        {line.stays ? `. ${line.stays}` : ""}
                      </span>
                    </div>
                    {!line.stays && (
                      <Button variant="ghost" className="min-h-11 shrink-0" disabled={busy} label={`Delete ${line.title}, ${line.detail}`} onClick={() => drop(p, line, p.lines[1 - i]!)}>
                        Delete
                      </Button>
                    )}
                  </div>
                ))}
                {p.sure && (
                  <p className="text-xs text-amber-800">
                    Both stand for the same row of a file: on one device the row was imported, and on another it was taken for an entry you already had.
                  </p>
                )}
                <button type="button" className="min-h-11 text-sm text-blue-600 disabled:opacity-60" disabled={busy || tooSoon} onClick={() => keepBoth(p)}>
                  Both are right
                </button>
              </li>
            ))}
          </ul>
          {listed.length > limit && (
            <button type="button" className="min-h-11 w-full text-sm text-blue-600" onClick={() => setLimit((l) => l + PAGE)}>
              Show {Math.min(PAGE, listed.length - limit)} more ({listed.length - limit} left)
            </button>
          )}
        </>
      )}
    </Card>
  );
}
