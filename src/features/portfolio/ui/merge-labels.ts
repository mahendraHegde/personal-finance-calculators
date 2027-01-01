// Human-readable naming and value formatting shared by the sync dialogs (DiffModal and
// MergeModal). Kept in its own module so BOTH dialogs describe the same data the same way —
// the alternative had one calling a collection "HoldingEvents" and the other "investment
// transactions" — and so the component files export only components (fast refresh).

import type { Keyed, Modified } from "../../../lib/sync/diff";
import { editTime, newerTimes, updatedAt, wasKept, type MergeDeletion } from "../../../lib/sync/merge";
import { formatDate, formatDateTime, formatMoneyExact, parseStoredDate } from "../../../lib/util/format";
import { correctionSign } from "../domain/corrections";
import { isSettledId } from "../domain/fd-settle";
import type { KeptTwice, Recorded } from "../domain/recorded-twice";
import { dueDates, parseRecurringId, recurringTxnId } from "../domain/recurring";
import type { Account, HoldingEvent, RecurringRule, RecurringTerms, Transaction } from "../model/types";
import { shownBalance } from "./helpers";
import { everyText } from "./recurring-form";

/** Human names for the storage collections — "transactions", not "txn rows". */
const COLLECTION_LABEL: Record<string, { one: string; many: string }> = {
  transactions: { one: "transaction", many: "transactions" },
  accounts: { one: "account", many: "accounts" },
  categories: { one: "category", many: "categories" },
  people: { one: "person", many: "people" },
  holdings: { one: "investment", many: "investments" },
  holdingEvents: { one: "investment transaction", many: "investment transactions" },
  recurring: { one: "recurring payment", many: "recurring payments" },
  fxRates: { one: "exchange-rate snapshot", many: "exchange-rate snapshots" },
  settings: { one: "setting", many: "settings" },
};
export const label = (collection: string, n: number): string => {
  const l = COLLECTION_LABEL[collection] ?? { one: collection, many: collection };
  return n === 1 ? l.one : l.many;
};
/** Plural human name for a collection, shared with DiffModal so the same data isn't called
 *  "HoldingEvents" in one dialog and "investment transactions" in the next. */
export const collectionLabel = (collection: string): string => label(collection, 2);

/** A section's counts in words, leaving out the empty ones: "2 new, 1 changed". */
export function sectionCounts(d: { added: readonly unknown[]; modified: readonly unknown[]; removed: readonly unknown[] }): string {
  const parts = [
    d.added.length > 0 && `${d.added.length} new`,
    d.modified.length > 0 && `${d.modified.length} changed`,
    d.removed.length > 0 && `${d.removed.length} removed`,
  ].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(", ") : "no changes";
}

/** The merge dialog's running count of the choices, shown beside its buttons, one line per list:
 *  "Differences: 4 from the other device, 1 from this one." and "Deleted records: 2 to delete, 4 to
 *  keep." Each names its list, as a screen reader reads it alone. */
export function choicesSoFar(conflicts: number, takingTheirs: number, deletions: number, deleting: number): string[] {
  const n = (k: number): string => k.toLocaleString();
  const parts: string[] = [];
  if (conflicts > 0) parts.push(`Differences: ${n(takingTheirs)} from the other device, ${n(conflicts - takingTheirs)} from this one.`);
  if (deletions > 0) parts.push(`Deleted records: ${n(deleting)} to delete, ${n(deletions - deleting)} to keep.`);
  return parts;
}

/** The day of the latest of these deletions, in the app's date style and the device's own zone
 *  (the stored time is UTC, so its first ten characters can be the day before or after). */
export function latestDeletionDay(list: readonly { at: string }[]): string {
  return formatDate(list.reduce((m, d) => (d.at > m ? d.at : m), ""));
}

/** What the review says of the records that a snapshot adds and that were deleted before (`rowsBack`): what
 *  they are, and what becomes of them. Right for one that the other device never heard was deleted, for one that
 *  it kept, brought back or edited, and for one that it imported anew: the snapshot doesn't say which. `merge`: the
 *  name of that button, when the review has it. */
export function rowsBackText(n: number, merge?: string): [what: string, then: string] {
  const one = n === 1;
  return [
    one ? "1 record it adds was deleted before, or is the same entry as one that was." : `${n.toLocaleString()} records it adds were deleted before, or are the same entries as ones that were.`,
    `Another device still has ${one ? "it" : "them"}, or added ${one ? "it" : "them"} again (marked “deleted before” in the list below). Loading this snapshot brings ${one ? "it" : "them"} back${merge ? `, and so does “${merge}” if you change nothing there` : ""}. To keep ${one ? "it" : "any of them"} out, delete it again afterwards.`,
  ];
}

/** When a snapshot was saved to the shared folder, as shown under the review screen's title, or
 *  undefined when it can't be trusted. `savedAt` is a file property anyone with the folder can edit,
 *  and the browser's date reader turns text like "Snapshot 7" into a date in 2001, so only a time
 *  written exactly as the app writes it counts. A time more than a day past this device's clock is
 *  left out too: a wrong time is worse than none. */
export function savedAtText(savedAt: unknown, now: number = Date.now()): string | undefined {
  if (typeof savedAt !== "string") return undefined;
  const ms = Date.parse(savedAt);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== savedAt) return undefined;
  if (ms > now + AHEAD_OF_CLOCK_MS) return undefined;
  return formatDateTime(ms);
}

/** How far past this device's clock an edit time may be before the label says so (as the merge's
 *  own clock slack). */
export const AHEAD_OF_CLOCK_MS = 24 * 60 * 60 * 1000;

/** Is this copy's edit time more than a day past this device's clock? Then the device that saved it
 *  had its clock set wrong, and the time says little about which copy was changed last, though the
 *  merge still suggests it as the newer one. */
export function aheadOfClock(rec: Keyed, now: number = Date.now()): boolean {
  const t = updatedAt(rec);
  return t !== undefined && t > now + AHEAD_OF_CLOCK_MS;
}

/** What the two times of a conflict that say which copy is the newer are of: an edit, or, when that is the
 *  same on both, only of the last write, as by an undo (`suggestFor`). */
export const newerBy = (c: { mine: Keyed; theirs: Keyed }): "edited" | "saved" => newerTimes(c.mine, c.theirs)[2];

/** Why the merge suggests the newer copy. The other one can show a later time, which the app set when a merge, a
 *  load or a restore kept it: the time of that, or one just after the copy or the deletion it was kept over. */
export function newerText(c: { mine: Keyed; theirs: Keyed; suggestion: "mine" | "theirs" }): string {
  const mine = c.suggestion === "mine";
  const by = newerBy(c);
  const [picked, other] = mine ? [c.mine, c.theirs] : [c.theirs, c.mine];
  const later = by === "saved" && updatedAt(other)! > updatedAt(picked)!;
  return `Suggested: the ${mine ? "copy on this device" : "other device's copy"} was ${by} more recently.${later ? ` The later time on ${mine ? "the other" : "this"} device's copy was set by the app, not by an edit.` : ""}`;
}

/** When one copy of a record was last edited, for one side of a merge conflict: the edit time the
 *  merge's own suggestion goes by (`updatedAt`: never a creation time), so the person can see why a
 *  copy is suggested. An older version of the app saves no edit time on most kinds of record. What
 *  the app wrote by itself, as an import does, says so (`writtenByApp`). A time far past this device's clock is said to be (`aheadOfClock`). */
export function editedLabel(rec: Keyed, opts: { precise?: boolean; now?: number } = {}): string {
  const t = updatedAt(rec);
  if (t === undefined) return "No edit time recorded";
  const note = aheadOfClock(rec, opts.now) ? " (later than this device's clock: a clock may be set wrong)" : "";
  const at = `${formatDateTime(t, opts.precise)}${note}`;
  const edited = editTime(rec);
  if (edited === undefined) return `Saved by the app ${at}, no edit time recorded`;
  return edited === t ? `Edited ${at}` : `Edited ${formatDateTime(edited)}, ${wasKept(rec) ? "kept by the app with the time" : "changed by the app"} ${at}`;
}

/** Both sides' labels for one conflict. Two different edit times that read the same to the minute
 *  (or an hour a clock goes back) are both shown to the second, with the time zone, so the copy the
 *  suggestion calls newer can be seen to be. Two times within the same second still read the same:
 *  that needs two devices editing one record in the same second. */
export function editedLabels(mine: Keyed, theirs: Keyed, now?: number): { mine: string; theirs: string } {
  const ta = updatedAt(mine);
  const tb = updatedAt(theirs);
  const precise = ta !== undefined && tb !== undefined && ta !== tb && formatDateTime(ta) === formatDateTime(tb);
  return { mine: editedLabel(mine, { now, precise }), theirs: editedLabel(theirs, { now, precise }) };
}

/** The line under a record one device deleted, in the merge dialog: why it is kept, or what is
 *  suggested and why. First match wins. `usedBy`: how many records staying in the merge point at
 *  it, which keeps it whatever is chosen. `comesBackWhole`: its suggestion is to come back with the
 *  investment, or the recurring payment, it was deleted with, which stays (`settleDeletions`' `withWhole`). The end of a deposit
 *  has the same ids on every device, so one that each recorded by itself reads as deleted when one
 *  of them deletes its own (BUG-130). The merge can't tell, so the person is told when to keep it. */
export function deletionNote(d: Pick<MergeDeletion, "id" | "deletedOn" | "reason"> & Partial<Pick<MergeDeletion, "at" | "record">>, usedBy: number, comesBackWhole: boolean): string {
  const other = d.deletedOn === "here" ? "the other device" : "this device";
  if (usedBy > 0) return `Kept: ${usedBy === 1 ? "a record that stays uses it" : `${usedBy} records that stay use it`}, and would point at nothing without it.`;
  if (comesBackWhole && parseRecurringId(d.id)) return "Suggested: keep it. It was deleted together with its recurring payment, which stays.";
  if (comesBackWhole) return "Suggested: keep it. It was deleted together with its investment, which stays, so the investment comes back whole.";
  if (d.reason === "edited-after") {
    // The app's own write (`writtenByApp`) can be of an import, of its undo, which means to bring it back, or of a
    // merge that kept it, as a person chose or by itself.
    const byPerson = !d.record || !d.at || (editTime(d.record) ?? -Infinity) > Date.parse(d.at);
    if (byPerson) return `Suggested: keep it. It was changed on ${other} after it was deleted.`;
    return `Suggested: keep it. The app saved it on ${other} after it was deleted, for example as it was imported again or kept in a merge, and nobody edited it since. If nobody needs it any more, delete it.`;
  }
  if (d.reason === "clock") return "Suggested: keep it. The deletion is dated ahead of this device's clock, so which came last can't be told.";
  if (d.reason === "in-file") return `Suggested: keep it. A file imported on ${other} has it too, and that import wasn't known where it was deleted.`;
  if (d.reason === "joining") return "Suggested: keep it. This is this device's first sync with this folder, so its rows may never have been in it.";
  const suggested = "Suggested: delete it, as it was deleted and not changed since.";
  return isSettledId(d.id) ? `${suggested} But ${onlyItsOwn(d.deletedOn)}` : suggested;
}

const onlyItsOwn = (deletedOn: MergeDeletion["deletedOn"]): string => {
  const [deleted, kept] = deletedOn === "here" ? ["this device", "the other device's"] : ["the other device", "this one"];
  return `${deleted} may have recorded it too and deleted only its own: if ${kept} is right, keep it.`;
};

/** The same on the card of many records deleted together, where the rows are out of sight at first. */
export function batchNote(items: readonly Pick<MergeDeletion, "id" | "deletedOn" | "suggestion">[]): string | undefined {
  const own = items.find((d) => d.suggestion === "delete" && isSettledId(d.id));
  return own && `A deposit's payout or renewal is among them, and ${onlyItsOwn(own.deletedOn)}`;
}

/** Beside a field that the app writes again by itself after a load (`recomputedFields`): from what. `id`: the entry's. */
export const writtenAgainNote = (id: string): string => (parseRecurringId(id) ? "(follows its recurring payment)" : "(auto-pay works this out again)");

/** How many of the records that a replace takes out the app adds again by itself: payments that are due by their rule
 *  as the file has it. `deletedThere`: ids that the other device deleted. `record`: looks in the file for rules. */
export function addedAgain(removed: readonly Keyed[], deletedThere: ReadonlySet<string>, record: RecordResolver, today: string): number {
  const dues = new Map<string, ReadonlySet<string>>();
  const duesOf = (id: string): ReadonlySet<string> => {
    let days = dues.get(id);
    if (!days) {
      const rule = record("recurring", id) as unknown as RecurringRule | undefined;
      days = new Set(rule && dueDates(rule, today).filter((due) => (rule.settled?.[due] ?? recurringTxnId(id, due)) === recurringTxnId(id, due)));
      dues.set(id, days);
    }
    return days;
  };
  return removed.filter((r) => {
    const of = parseRecurringId(r.id);
    return of !== undefined && !deletedThere.has(r.id) && duesOf(of.ruleId).has(of.due);
  }).length;
}

/** What a replace does with the records that the file is missing. `again`: how many of them come back (`addedAgain`).
 *  `button`: the button's name. `file`: "backup" or "snapshot". */
export function missingText(removed: number, again: number, button: string, file: string): string {
  const back = (one: boolean): string => `this ${file} has what ${one ? "it belongs" : "they belong"} to, so the app adds ${one ? "it" : "them"} again by itself, as it is set there.`;
  const deletes = `“${button}” deletes ${removed === 1 ? "it" : "them"} here`;
  if (again > 0 && again === removed) return `${deletes}. ${removed === 1 ? "It is a recurring payment" : "They are recurring payments"}, and ${back(removed === 1)}`;
  const gone = `${deletes}, and ${removed === 1 ? "it can't" : "they can't"} be recovered from the app afterwards`;
  return again === 0 ? `${gone}.` : `${gone}, except ${again} recurring ${again === 1 ? "payment" : "payments"}: ${back(again === 1)}`;
}

export const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** A record's date in the app's own style ("6 Jun 2026"); empty when it has none. */
export const day = (v: unknown): string => (typeof v === "string" && v !== "" ? formatDate(v) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One-line human description of a record: what it IS, not which fields it has.
 *
 *  This is the line the user reads to decide WHICH record a choice is about, so it has to
 *  separate two records the app itself lets you name identically: each person's "IBKR", a
 *  "Misc" under Food and another under Travel, two "HDFC Fixed Deposit"s. Two conflict rows
 *  headed by the same text are undecidable no matter how good the values below them are —
 *  hence the owner, and the parent path, come from the RECORD (truthful per side) with the
 *  resolver used only to name what the record points AT. */
export function describe(collection: string, rec: Keyed, ctx: DisplayContext): string {
  const r = rec as unknown as Record<string, unknown>;
  const resolve = ctx.name;
  const ownerName = (): string => {
    const id = str(r.personId);
    if (!id) return "";
    if (id === SHARED_OWNER) return "Shared";
    return resolve("people", id) ?? "";
  };
  switch (collection) {
    case "transactions": {
      const amount = num(r.amount);
      const money = amount !== null ? money_(amount, rec, ctx) : "";
      const what = str(r.note) || typeWord(str(r.type));
      return [day(r.date), money, what].filter(Boolean).join(" · ");
    }
    case "holdingEvents": {
      // The INVESTMENT it belongs to is the identifying fact — a buy/sell has no `amount`
      // (money is units × price), so date+type alone couldn't tell a VOO buy from an FD.
      const holding = resolve("holdings", str(r.holdingId));
      const amount = num(r.amount);
      const units = num(r.units);
      // Formatted, and in the PARENT HOLDING's currency — an event carries none of its own, so
      // the header used to show a bare "505000.5" next to a card reading "US$505,000.50".
      const detail = amount !== null ? money_(amount, rec, ctx) : units !== null ? `${units} units` : "";
      return [holding ?? "(unknown investment)", day(r.date), str(r.type), detail].filter(Boolean).join(" · ");
    }
    case "accounts":
      return [str(r.name), str(r.currency), ownerName()].filter(Boolean).join(" · ");
    case "holdings":
      return [str(r.name), str(r.ticker), ownerName()].filter(Boolean).join(" · ");
    case "categories": {
      // "Food › Misc", so the two Misc categories aren't one indistinguishable row twice.
      const parent = r.parentId ? resolve("categories", str(r.parentId)) : undefined;
      const name = str(r.name) || str(r.id);
      return parent ? `${parent} › ${name}` : name;
    }
    case "recurring": {
      const { name, every, terms = [] } = rec as Keyed & Partial<RecurringRule>;
      const last = terms[terms.length - 1];
      return [str(name), last && every && `${money_(last.amount, rec, ctx)} ${everyText(every)}`, last && whose(last, ctx)].filter(Boolean).join(" · ");
    }
    default:
      return str(r.name) || str(r.label) || str(r.id);
  }
}

/** Whose a recurring payment is. */
const whose = (t: RecurringTerms, ctx: DisplayContext): string => (t.sharedWith?.length ? `split between ${showValue("sharedWith", t.sharedWith, t as unknown as Keyed, ctx)}` : showValue("personId", t.personId, t as unknown as Keyed, ctx));

/** The currency a record's money is in.
 *
 *  A `HoldingEvent` has NO currency field — its money is in the parent `Holding`'s currency —
 *  so defaulting to USD rendered an INR deposit's ₹505,000 as "US$505,000" (~87× overstated),
 *  on both option cards of a conflict and in every pull's diff. When no currency can be
 *  established we format the number WITHOUT a symbol rather than assert a false one. */
function currencyOf(rec: Keyed, ctx: DisplayContext): string | undefined {
  const r = rec as unknown as Record<string, unknown>;
  const own = str(r.currency);
  if (own) return own;
  const holdingId = str(r.holdingId);
  if (holdingId) {
    const holding = ctx.record("holdings", holdingId) as unknown as Record<string, unknown> | undefined;
    const parent = str(holding?.currency);
    if (parent) return parent;
  }
  return undefined;
}

/** Money for a comparison, in the record's real currency — or plainly, with none claimed. */
export function money_(amount: number, rec: Keyed, ctx: DisplayContext): string {
  const ccy = currencyOf(rec, ctx);
  return ccy ? formatMoneyExact(amount, ccy) : amount.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

/** What stays from each device of something that both recorded (`keptTwice`): what it is about, and a line for
 *  this device and one for the other. */
export function twiceLines(t: KeptTwice, ctx: DisplayContext): { about: string; here: string; there: string } {
  const name = (collection: string, id: string): string => ctx.name(collection, id) ?? "(no longer exists)";
  const line = (list: readonly Recorded[], runs: boolean): string => {
    // A deposit's sale is named only when nothing says where the money went.
    const where = list.filter((r) => r.record.type !== "sell");
    const said = (where.length > 0 ? where : list).map(({ collection, record }) => {
      const money = money_(num(record.amount) ?? 0, record, ctx);
      if (t.kind === "correction") return `${(record.type === "correction" ? correctionSign(record as Transaction) < 0 : record.type === "expense") ? "lowered" : "raised"} by ${money}`;
      if (collection === "transactions") return `${money} into ${name("accounts", (record as Transaction).accountId)}`;
      return record.type === "sell" ? `ended with ${money}` : `${money} renewed into "${name("holdings", (record as HoldingEvent).holdingId)}"`;
    });
    return [...(runs ? ["still running"] : []), ...said].join(", ");
  };
  return { about: name(t.kind === "deposit" ? "holdings" : "accounts", t.id) + (t.date ? `, ${day(t.date)}` : ""), here: line(t.here, t.runs === "here"), there: line(t.there, t.runs === "there") };
}

/** Plain-language field names. Anything not listed is humanised generically rather than
 *  leaking camelCase at the user ("openingBalance" → "opening balance"). */
const FIELD_LABEL: Record<string, string> = {
  importedAs: "file rows it stands for",
  importSymbols: "names used in files",
  openingBalance: "opening balance",
  openingBalanceDate: "opening balance date",
  openingInFavour: '"in your favour" answer',
  assetClass: "type",
  incomeMode: "dividend handling",
  priceSource: "price source",
  units: "units",
  price: "price",
  fee: "fee",
  color: "colour",
  interest: "interest settings",
  interestHistory: "interest rate history",
  autopay: "auto-pay settings",
  fd: "deposit terms",
  wallet: "wallet address",
  onchain: "wallet position",
  stoppedCountingOn: "day it stopped counting, as its wallet wasn't read",
  readFrom: "mark of the wallet it was read from",
  keptWith: "holdings it was kept beside",
  cashAccountId: "cash account",
  cashLinkFrom: "cash link start",
  autoPayout: "pay out at maturity",
  lentTo: "lent to",
  lentRecordOnly: '"leave out of net worth" tick',
  holdingId: "investment",
  createdAt: "recorded time",
  ref: "reference",
  every: "interval",
  start: "first payment",
  end: "last payment",
  terms: "payment details",
  pauses: "pauses",
  settled: "answers about single payments",
  resettled: "changed answers about single payments",
  amount: "amount",
  date: "date",
  note: "note",
  categoryId: "category",
  accountId: "account",
  personId: "owner",
  type: "type",
  currency: "currency",
  name: "name",
  transferToAccountId: "transfer destination",
  transferToAmount: "received amount",
  sharedWith: "split between",
  originalAmount: "amount paid",
  originalCurrency: "currency paid",
  // Noun phrases only. A verb phrase turns "differs in the amount and counts in reports but
  // not balances" into a sentence that asserts something about the record, and then reads as
  // its own negation next to a "no".
  excludeFromBalance: "excluded from balances",
  excludeFromReports: "excluded from reports",
  lentCash: "money lent in cash mark",
  lowersBalance: "way the correction moves the balance",
  archived: "archived",
  closes: "ends the position",
  txnId: "linked account entry",
  received: "amount received",
  cashElsewhere: "money already on record",
  parentId: "parent category",
  ticker: "ticker",
  updatedAt: "last-edited time",
  author: "edited by",
};
/** A record's `type` as words: a balance correction (B28) is stored as "correction". */
export const typeWord = (type: string): string => (type === "correction" ? "balance correction" : type);

/** camelCase → words, as a fallback so no raw field name ever reaches the user. */
export const humanField = (f: string): string =>
  FIELD_LABEL[f] ?? f.replace(/Id$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

export function describeChanges(fields: string[]): string {
  const named = fields.map(humanField);
  if (named.length === 0) return "details";
  if (named.length === 1) return `the ${named[0]}`;
  return `the ${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
}

/** Which collection an id-valued field points at, so a raw UUID can be shown as a name. */
const REF_COLLECTION: Record<string, string> = {
  categoryId: "categories",
  parentId: "categories",
  accountId: "accounts",
  transferToAccountId: "accounts",
  fromAccountId: "accounts",
  personId: "people",
  holdingId: "holdings",
  cashAccountId: "accounts",
};

/** Machine timestamps — shown as a readable moment rather than an ISO string. */
const TIMESTAMP_FIELDS = new Set(["updatedAt", "createdAt", "savedAt"]);

/** Fields stored as an explicit boolean, so an ABSENT value means "no" rather than "missing". */
const BOOLEAN_FIELDS = new Set(["archived", "closes", "cashElsewhere", "excludeFromBalance", "excludeFromReports", "lentCash", "dueNextMonth", "lentRecordOnly", "openingInFavour"]);

/** The shared-owner sentinel. It is a VALUE, not a `people` row, so looking it up in the
 *  records would report "(no longer exists)" — false, and it would push the user to adopt the
 *  other side, silently re-owning a shared item. Every transfer and every imported row with no
 *  named owner carries it. */
const SHARED_OWNER = "shared";

/** Looks a record up by collection + id. Supplied by the caller (the merge plan, or local
 *  state + the incoming snapshot) so this module needs no store access. */
export type RecordResolver = (collection: string, id: string) => Keyed | undefined;
/** Turns an id into something a human recognises. */
export type NameResolver = (collection: string, id: string) => string | undefined;

/** Everything the value formatter needs to make a value readable. */
export interface DisplayContext {
  name: NameResolver;
  record: RecordResolver;
}

/** Build the name resolver used throughout both dialogs.
 *
 *  Two rules that matter for decidability:
 *   - a category shows its parent path ("Food › Dining"), so a bare "Misc" isn't ambiguous;
 *   - an account shows its OWNER, because the app's own rule is that same-named accounts
 *     (each person's "IBKR") must be told apart everywhere they appear — without it the two
 *     option cards can render identically and there is nothing to choose between. */
export function makeNameResolver(record: RecordResolver): NameResolver {
  return (collection, id) => {
    if (collection === "people" && id === SHARED_OWNER) return "Shared";
    const rec = record(collection, id) as unknown as Record<string, unknown> | undefined;
    if (!rec) return undefined;
    const name = str(rec.name);
    if (!name) return undefined;
    if (collection === "categories" && rec.parentId) {
      const parent = record("categories", str(rec.parentId)) as unknown as Record<string, unknown> | undefined;
      if (parent) return `${str(parent.name)} › ${name}`;
    }
    if (collection === "accounts") {
      const owner = rec.personId === SHARED_OWNER ? "Shared" : undefined;
      const person = owner ?? (rec.personId ? str((record("people", str(rec.personId)) as unknown as Record<string, unknown> | undefined)?.name ?? "") : "");
      const ccy = str(rec.currency);
      const extra = [ccy, person].filter(Boolean).join(" · ");
      return extra ? `${name} (${extra})` : name;
    }
    return name;
  };
}

/** The changed fields to list for a record, with the way a balance correction moves the balance
 *  ("lowersBalance", B28) listed when, and only when, it reads differently on the two sides. A
 *  correction converted from the old form gains that field, yet reads the same (an expense lowers
 *  the balance, and so does the correction it became): the row is left out, and the type's row
 *  says it. A correction that raises the balance against an expense changes it with no change to
 *  the field (absent on both): the row is added, as it is what choosing between them decides. */
export function changesToShow(m: Pick<Modified<Keyed>, "before" | "after" | "changes">, display?: DisplayContext): string[] {
  if (!display) return m.changes;
  const read = (rec: Keyed) => showValue("lowersBalance", (rec as unknown as Record<string, unknown>).lowersBalance, rec, display);
  const isCorrection = (rec: Keyed) => (rec as unknown as { type?: unknown }).type === "correction";
  const differs = read(m.before) !== read(m.after);
  const shown = m.changes.filter((f) => f !== "lowersBalance" || differs);
  const added = differs && !shown.includes("lowersBalance") && (isCorrection(m.before) || isCorrection(m.after));
  return added ? [...shown, "lowersBalance"] : shown;
}

/** Which way an entry moves its balance, for the "lowersBalance" field (B28): on a correction the
 *  field says (absent, it raises it); income and an expense say it by their type, as a correction
 *  still in the old form does. On anything else the field means nothing. */
function directionWord(value: unknown, rec: Keyed): string {
  const type = (rec as unknown as { type?: unknown }).type;
  if (type === "correction") return value === true ? "lowers it" : "raises it";
  if (type === "expense") return "lowers it";
  if (type === "income") return "raises it";
  return "none";
}

/** Render a field VALUE for display. The two sides must not only DIFFER textually, they must
 *  be understandable: an id shown as a UUID is as undecidable as showing nothing.
 *
 *  `otherValue` (the same field on the OTHER side) is used only to render nested objects: the
 *  union of both sides' keys, so a sub-field present on one side only still shows as "no"
 *  instead of silently vanishing from the comparison. */
export function showValue(
  field: string,
  value: unknown,
  rec: Keyed,
  ctx: DisplayContext,
  otherValue?: unknown,
): string {
  if (field === "lowersBalance") return directionWord(value, rec);
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value === undefined || value === null || value === "") {
    // Absent means "not split" (one owner, or shared by everyone), never "split between nobody".
    if (field === "sharedWith") return "not split";
    if (field === "autoPayout") return "off";
    return BOOLEAN_FIELDS.has(field) ? "no" : "none";
  }
  if (typeof value === "number") {
    if (field === "amount" || field === "openingBalance") {
      // EXACT, not display-rounded: this number is being chosen, not read. And in the record's
      // OWN currency, resolved through the parent holding when the record carries none.
      const money = money_(value, rec, ctx);
      // Two copies of a loan can differ only in the sign (BUG-01): "owed" or "in your favour"
      // says which is which, as the Accounts list does.
      return field === "openingBalance" ? money + shownBalance(rec as unknown as Account, value).word : money;
    }
    if (field === "originalAmount") {
      // In the PAID currency, which is not the record's (that is the account's).
      const paid = str((rec as unknown as Record<string, unknown>).originalCurrency);
      return paid ? formatMoneyExact(value, paid) : String(value);
    }
    if (field === "transferToAmount") {
      // This one is in the DESTINATION account's currency, not the record's — formatting it
      // with the source currency states a false amount (₹600 for a US$600 credit).
      const destId = str((rec as unknown as Record<string, unknown>).transferToAccountId);
      const dest = destId ? (ctx.record("accounts", destId) as unknown as Record<string, unknown> | undefined) : undefined;
      return formatMoneyExact(value, str(dest?.currency) || str((rec as unknown as Record<string, unknown>).currency) || "USD");
    }
    return String(value);
  }
  if (typeof value === "string") {
    // A machine timestamp → a readable moment. `updatedAt` reaches the DIFF dialog (which,
    // unlike the merge planner, doesn't exclude bookkeeping), so a raw
    // "2026-07-17T08:00:00.000Z" would otherwise be shown on the path of every pull.
    if (TIMESTAMP_FIELDS.has(field)) {
      const d = parseStoredDate(value);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleString(undefined, {
          year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
        });
      }
    }
    // An id → the NAME. This is the difference between "choose between two UUIDs" and
    // "choose between Groceries and Travel", which is the whole point of the screen.
    const target = REF_COLLECTION[field];
    if (target) return ctx.name(target, value) ?? "(no longer exists)";
    // Fields of a recurring payment.
    if (field === "every") return everyText(value as RecurringRule["every"]);
    if (field === "start" || field === "end") return formatDate(value);
    return field === "type" ? typeWord(value) : value;
  }
  if (Array.isArray(value) && field === "sharedWith") {
    // People ids → names, as everywhere else on this screen.
    return value.map((id) => ctx.name("people", String(id)) ?? "(no longer exists)").join(", ");
  }
  if (Array.isArray(value) && field === "keptWith") {
    return value.map((id) => ctx.name("holdings", String(id)) ?? "(no longer exists)").join(", ");
  }
  if (Array.isArray(value) && field === "importSymbols") {
    // One kept for the files of another account has that account's id in front: "<id>/ABC".
    return value
      .map((s: unknown) => {
        const [, id, name] = /^([^/]*)\/(.+)$/.exec(String(s)) ?? [];
        const account = id ? ctx.name("accounts", id) : undefined;
        return account ? `${name} (in files of ${account})` : String(s);
      })
      .join(", ");
  }
  if (Array.isArray(value) && field === "importedAs") return `${value.length} row${value.length === 1 ? "" : "s"}`;
  if (Array.isArray(value) && field === "interestHistory") {
    // Each dated rate as "from <date>: 3%" (bands as a count), oldest first.
    const parts = value.map((p) => {
      const e = (p && typeof p === "object" ? p : {}) as { from?: unknown; ratePct?: unknown; bands?: unknown };
      const when = typeof e.from === "string" && e.from !== "" ? `from ${e.from}` : "from the start";
      return Array.isArray(e.bands) ? `${when}: ${e.bands.length} balance bands` : `${when}: ${String(e.ratePct)}%`;
    });
    return parts.length > 0 ? parts.join("; ") : "none";
  }
  if (Array.isArray(value) && field === "terms") {
    const parts = (t: RecurringTerms): string[] => [money_(t.amount, rec, ctx), showValue("accountId", t.accountId, rec, ctx), whose(t, ctx), t.categoryId ? showValue("categoryId", t.categoryId, rec, ctx) : "no category"];
    return (value as RecurringTerms[])
      .map((t, i, all) => {
        const now = parts(t);
        // The first in full, and of a later one what it changes.
        const before = i === 0 ? ["", "", "", "no category"] : parts(all[i - 1]!);
        const says = now.filter((part, k) => part !== before[k]);
        return `from ${formatDate(t.from)}: ${(says.length > 0 ? says : now).join(", ")}`;
      })
      .join("; ");
  }
  if (Array.isArray(value) && field === "pauses") {
    return (value as NonNullable<RecurringRule["pauses"]>).map((p) => (p.to ? `${formatDate(p.from)} to ${formatDate(p.to)}` : `from ${formatDate(p.from)} on`)).join("; ") || "none";
  }
  if (field === "settled" && typeof value === "object") {
    return Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([due, id]) => `${formatDate(due)} ${id === "" ? "deleted" : id === recurringTxnId(rec.id, due) ? "is a payment of its own" : "is another entry"}`).join("; ") || "none";
  }
  if (field === "resettled" && typeof value === "object") {
    return Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([due, n]) => `${formatDate(due)} answered ${String(n)} times`).join("; ") || "none";
  }
  if (field === "autoPayout" && typeof value === "object") {
    // On for a deposit has no fields (it pays its value then), so the generic pairs would say "none".
    const amount = (value as { amount?: unknown }).amount;
    return typeof amount === "number" ? `on, pays ${money_(amount, rec, ctx)}` : "on";
  }
  if (typeof value === "object") {
    // Nested settings (auto-pay, interest, deposit terms) — readable pairs, not JSON, with any
    // ids inside them resolved, and keys unioned across both sides (see `otherValue`).
    const self = value as Record<string, unknown>;
    const other = (otherValue && typeof otherValue === "object" ? otherValue : {}) as Record<string, unknown>;
    // EVERY key either side has, absent ones included: clearing an FD's maturity date is a
    // change to how it accrues, and filtering absent keys out reduced that to a phrase
    // quietly missing from one card — a difference the user cannot see.
    const keys = [...new Set([...Object.keys(self), ...Object.keys(other)])].sort();
    const entries = keys.map((k) => `${humanField(k)} ${showValue(k, self[k], rec, ctx)}`);
    return entries.length > 0 ? entries.join(", ") : "none";
  }
  return String(value);
}

/** The ⓘ help on the sync card, the review of a snapshot or backup, and the merge dialog. Each
 *  states what the code does; change it in the same change as the behaviour. */
export const SYNC_HELP = {
  card:
    "Each device keeps its own full copy of your data. A few seconds after something changes, this device saves an encrypted copy of it, a snapshot, to your Google Drive folder by itself. Sync needs the backup password: snapshots are encrypted with it before they leave this device. Your other devices look at the folder when they open, when you come back to them after 10 minutes or more away, and after you unlock or tap Reconnect Google. Google signs the app out after about an hour: until you tap Reconnect Google, a device can't look. A snapshot that only adds new records, none of them known here as deleted, on a device with nothing unsent, is loaded by itself if it downloads within 8 seconds. Anything else is shown to you first, to load or to merge: when the app opens, straight away; when you come back to it, through the notice and its Review now. Sync now sends this device's changes straight away. Neither it nor the automatic save sends while your other devices have saved changes this one hasn't loaded: tap Pull latest first. Pull latest shows what the newest snapshot would change here before anything is loaded.",
  status:
    "Synced, with a time: when this device last checked the folder and found nothing new, with nothing left to send. Not sent yet: something you changed is on this device only so far; it is sent a few seconds after the last change. Not checked yet: it hasn't managed to look at the folder since it opened. Behind: snapshots from your other devices that this device hasn't loaded or merged yet; tap Pull latest. Syncing: sending or checking now. Offline: the folder couldn't be reached; changes made here stay here and are sent later. Not connected: Google signed the app out; tap Reconnect Google. Check failed or Sync error: something went wrong reaching or reading the folder, and this device's data is kept as it is; the message says why. Locked: unlock above to sync. No password: set the backup password above. Local only: no folder is connected.",
  clientId:
    "The OAuth client ID of your own Google Cloud project. It lets the app ask Google for access to the folder you pick and to files the app makes itself (such as its price sheet), and nothing else in your Drive. It isn't a secret. The steps to make one are in the README on the app's GitHub page.",
  apiKey: "An API key from the same Google Cloud project. The app uses it to open Google's folder picker.",
  load:
    "This is the newest snapshot your other devices saved to the folder, and the list shows what loading it would change on this device: records it would add, change or remove. Tap a section to see them. Nothing changes until you choose. Loading it makes this device's data the same as the snapshot's. Merge, when it's offered, keeps this device's changes as well and asks you about each record that differs. Not now leaves everything as it is.",
  restore:
    "This list shows what restoring the backup file would change on this device: records it would add, change or remove. Tap a section to see them. Nothing changes until you tap the button that restores it, and Not now leaves everything as it is. After a restore, this device sends the restored data to your other devices like any other change. If another device then asks which version to keep, the restored one is already chosen for each change of yours that this restore took back, unless you changed the same thing on that device after the restore.",
  effect:
    "What merging does to your money, with the choices made so far: net worth, and each account balance that changes, now and after the merge. Hidden until you tap Show. Worked out as the dashboard does, from what the merge will write, card payments it records included. Balances are in each account's currency, net worth in your display currency. Net worth isn't shown when a figure could be wrong: a currency with no exchange rate, a balance that can't be worked out, an investment with a current value on one side only, or one with no current value that the merge moves money into or out of (a buy, sale or adjustment, an investment added, a deposit settled or renewed). Other investments with no current value are left out, as on the dashboard, and named under the figure. Nothing is written until you tap Merge.",
  merge:
    "This device and the snapshot each have changes the other doesn't, so neither can simply replace the other. Merging keeps everything that is on only one side, and asks you about the rest, in two lists below: records one device deleted, and records that differ. Each starts on a suggestion, so you only change what you disagree with. When both devices corrected the balance of one account for the same day, or differ on how one deposit ended, and your choices leave both in, a note says so, as the money may then count twice. Nothing changes until you tap Merge, and Cancel leaves this device as it was. After a merge, Undo merge in Settings puts this device back as it was just before it, until anything here changes.",
  undo:
    "Puts this device's data back exactly as it was just before its last merge, on this device only: your other devices keep what they have, and nothing is recorded as deleted. Offered until anything here changes, an automatic card payment included. The copy it uses stays on this device, never in Drive or a backup.",
  deleted:
    "One device deleted these records and the other still has them. Delete it removes the record from both. Keep it keeps it, and the device that deleted it can have it back: when it syncs it asks first, unless it has an older version of the app. The suggestion: delete a record that wasn't changed after it was deleted. Keep one that was, one whose deletion can't be compared by time, a trade that belongs to an investment that stays, and, on this device's first sync with the folder, everything the other device deleted. Each row says which. A record still used by another record that stays in the merge is kept, whatever is chosen for it, so nothing is left pointing at a missing record. Records deleted together, such as one import undone, share one card with its own Delete these and Keep these. Delete all and Keep all set every row, shown or not; a row you tap afterwards counts over them.",
  differ:
    "These records are not the same on the two devices. For each, pick the copy to keep: This device or Other device. The suggestion is the copy edited later, going by the edit times the devices saved. When only one copy has an edit time, that one is suggested; when neither has, or both have the same, this device's copy is, and the row says so. An edit time more than a day ahead of this device's clock is flagged, as a clock may be set wrong; when both copies have an edit time and one is that far ahead, the times don't decide, and this device's copy is suggested. All mine and All theirs set every row, shown or not.",
} as const;
