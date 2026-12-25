// The words for import undo: the history in Settings, its question, and what an undo did.

import { formatDate, formatMoneyExact } from "../../../lib/util/format";
import type { ImportBatch, Transaction } from "../model/types";
import { UNDO_DAYS, UNDO_IMPORTS, type UndoResult } from "../domain/import/undo";
import { restsText, theRests } from "../domain/sale";

/** Both limits, for every screen that offers to undo later (BUG-63). */
export const UNDO_LIMITS = `your last ${UNDO_IMPORTS} imports, for ${UNDO_DAYS} days each`;

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const listed = (parts: string[]): string => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);
const few = (parts: string[]): string => listed(parts.length > 5 ? [...parts.slice(0, 5), `${parts.length - 5} more`] : parts);
const quoted = (names: string[]): string => few(names.map((n) => `“${n}”`));
/** "“Rent” (€250.00 on 3 Jan 2026)". */
export const entryText = (t: Transaction): string => `“${t.note ?? "No note"}” (${formatMoneyExact(t.amount, t.currency)} on ${formatDate(t.date)})`;
/** Only what there is any of. */
const some = (parts: [number, string][]): string[] => parts.filter(([n]) => n > 0).map(([, text]) => text);

/** What undoing this import takes out: counted from its record's lists, which an earlier undo can add to. */
function addedParts(b: ImportBatch): string[] {
  const n = (list: readonly unknown[] | undefined): number => list?.length ?? 0;
  return some([
    [n(b.addedTransactionIds), count(n(b.addedTransactionIds), "transaction")],
    [n(b.addedEventIds), count(n(b.addedEventIds), "investment transaction")],
    [n(b.createdHoldingIds), count(n(b.createdHoldingIds), "new holding")],
    [n(b.createdAccountIds), count(n(b.createdAccountIds), "new account")],
    [n(b.createdCategoryIds), count(n(b.createdCategoryIds), "new category", "new categories")],
    [n(b.createdPersonIds), count(n(b.createdPersonIds), "new person", "new people")],
  ]);
}

/** One line of the history: what the import did. */
export function importSummary(b: ImportBatch): string {
  const changes = [...(b.changedTransactions ?? []), ...(b.changedEvents ?? [])];
  const onlyMatched = changes.filter((c) => Object.keys(c.to).every((k) => k === "importedAs")).length;
  const turned = changes.filter((c) => c.to.type === "income" || c.to.type === "expense").length;
  const changed = changes.length - onlyMatched - turned;
  const out = b.replacedOpenings.length + (b.removedTransactions?.length ?? 0);
  const parts = [
    ...addedParts(b),
    ...some([
      [turned, `${count(turned, "entry", "entries")} turned round`],
      [changed, `${count(changed, "entry", "entries")} changed`],
      [onlyMatched, `${count(onlyMatched, "entry", "entries")} matched to the file`],
      [out, `${count(out, "entry", "entries")} taken out`],
    ]),
  ];
  // Said only when it did nothing else: which holding a name of the file is.
  const named = b.changedHoldings?.length ?? 0;
  return (parts.length > 0 ? parts : [named > 0 ? `${count(named, "holding")} matched to the file` : "nothing it added is here now"]).join(" · ");
}

/** The question before undoing. `rests`: the values that go with a sale, as the undo itself works them out
 *  (`planUndo`): a sale that a later import has too stays, with its value. */
export function undoQuestion(b: ImportBatch, rests: UndoResult["rests"] = []): string {
  const added = addedParts(b);
  const back = some([
    [b.replacedOpenings.length + (b.removedTransactions?.length ?? 0), "puts back what it took out"],
    [(b.changedTransactions?.length ?? 0) + (b.changedEvents?.length ?? 0), "sets back what it changed"],
    [b.changedHoldings?.length ?? 0, "forgets which of your holdings the file's names are"],
  ]);
  const does = [...(added.length > 0 ? [`takes out what it added (${listed(added)}), including rows you edited since`] : []), ...(rests.length > 0 ? [`takes out what you typed for the rest after its sales (${few(rests.map(({ holding, values }) => restsText(values, holding.currency)))})`] : []), ...back];
  const created = [b.createdHoldingIds, b.createdAccountIds, b.createdCategoryIds, b.createdPersonIds].some((l) => (l?.length ?? 0) > 0);
  return [
    `Undo the import “${b.label}”? ${does.length > 0 ? `This ${listed(does)}` : "Nothing it added is here now"}.`,
    created ? "Something it created stays if you changed it since or still use it." : "",
    added.length > 0 ? "Rows that a later import on this device has too stay, until you undo that one." : "",
    b.removedTransactions?.some((t) => b.paidBy?.[t.id]) ? "What it took out for a card's payment stays out while a later import still makes auto-pay record that payment." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** What an undo did, then one line for each thing that stayed, with why. */
export function undoneText(r: UndoResult | null): string[] {
  if (!r) return ["There was nothing left to undo."];
  const out = some([
    [r.transactions, count(r.transactions, "transaction")],
    [r.events, count(r.events, "investment transaction")],
    [r.holdings, count(r.holdings, "holding")],
    [r.accounts, count(r.accounts, "account")],
    [r.categories, count(r.categories, "category", "categories")],
    [r.people, count(r.people, "person", "people")],
  ]);
  const did = [
    ...(out.length > 0 ? [`Took out ${listed(out)}.`] : []),
    ...some([
      [r.putBack, `Put back ${count(r.putBack, "entry", "entries")}.`],
      [r.changedBack, `Set ${count(r.changedBack, "entry", "entries")} back as ${r.changedBack === 1 ? "it was" : "they were"}.`],
    ]),
  ];
  const later = r.handedOver.flatMap(({ label, rows, changed, names, waiting }) => [
    ...(rows > 0 ? [`${count(rows, "row stays", "rows stay")}: the later import “${label}” has ${rows === 1 ? "it" : "them"} too. Undo that one to take ${rows === 1 ? "it" : "them"} out.`] : []),
    ...(changed > 0
      ? [`${count(changed, "entry stays", "entries stay")} as this import changed ${changed === 1 ? "it" : "them"}: the later import “${label}” has ${changed === 1 ? "it" : "them"} too. Undo that one to set ${changed === 1 ? "it" : "them"} back.`]
      : []),
    ...(names.length > 0 ? [`Kept ${quoted(names)}: the later import “${label}” uses ${names.length === 1 ? "it" : "them"}. Undo that one to take ${names.length === 1 ? "it" : "them"} out, unless something else uses ${names.length === 1 ? "it" : "them"} by then.`] : []),
    ...(waiting > 0
      ? [`${count(waiting, "entry", "entries")} this import had taken out ${waiting === 1 ? "isn't" : "aren't"} back yet: “${label}” has rows in ${waiting === 1 ? "its" : "their"} place. Undo that one to get ${waiting === 1 ? "it" : "them"} back.`]
      : []),
  ]);
  return [
    ["Import undone.", ...did].join(" "),
    ...r.rests.map(({ holding, values }) => `Also took out ${theRests(values, holding.currency)} in “${holding.name}”, typed for what was left after a sale of this import.`),
    ...(r.madeOther > 0
      ? [`${count(r.madeOther, "entry this import had changed stays", "entries this import had changed stay")} as ${r.madeOther === 1 ? "it is" : "they are"}: you changed the kind or the account since.`]
      : []),
    ...(r.keptChanged.length > 0 ? [`Kept ${quoted(r.keptChanged)}: you changed ${r.keptChanged.length === 1 ? "it" : "them"} after the import.`] : []),
    ...(r.keptUsed.length > 0 ? [`Kept ${quoted(r.keptUsed)}: something else still uses ${r.keptUsed.length === 1 ? "it" : "them"}.`] : []),
    ...later,
    ...(r.alsoPaid.length === 1
      ? [`Auto-pay now records a payment for the same amount as ${entryText(r.alsoPaid[0]!)}. If they are the same payment and you keep the card's imports, delete the entry, not auto-pay's. If you will undo those imports too, wait: auto-pay's payment goes with them.`]
      : []),
    ...(r.alsoPaid.length > 1
      ? [`Auto-pay now records payments for the same amounts as ${few(r.alsoPaid.map(entryText))}. If you keep the card's imports, delete the ones that are the same payment, not auto-pay's. If you will undo those imports too, wait: auto-pay's payments go with them.`]
      : []),
    ...(r.newerOpening.length > 0
      ? [`The old starting position of ${quoted(r.newerOpening)} wasn't put back: you entered a newer one, and both would count twice.`]
      : []),
  ];
}
