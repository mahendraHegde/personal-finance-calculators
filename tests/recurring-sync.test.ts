// Recurring payments on two devices that share a folder, through the real sync controller against the
// pretend Google (_fake-google.ts), and in backups. Each payment has to be there once, whichever device
// added it, and what a person decided on one device has to hold on the other.

import { sampleRule, Household } from "./_recurring";
import { addDaysIso, addMonthsIso } from "../src/lib/util/date";
import { planMerge, applyChoices, conflictKey, editTime } from "../src/lib/sync/merge";
import { isUntouched, planRecurring } from "../src/features/portfolio/domain/recurring";
import { readDocument, UNUSABLE, UnusableFileError } from "../src/features/portfolio/model/read-document";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { recordWhole } from "../src/features/portfolio/domain/references";
import type { TxnImportPlan } from "../src/features/portfolio/domain/import/transactions";
import type { RecurringRule, SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import { alignFor, createPortfolioStore, deletionsFor, isUndoGone } from "../src/features/portfolio/state/store";
import { figuresForMerge, figuresOf, workedOutNote } from "../src/features/portfolio/ui/merge-figures";
import { mergeResult } from "../src/features/portfolio/state/merge-result";
import { reviewRestore } from "../src/features/portfolio/ui/restore-review";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { todayIso } from "../src/lib/util/format";
import { openAgain, type Device, type KeyStore } from "./_fake-google";
import { done, eq, ok, section } from "./_harness";

const { TODAY, back } = Household;
const NEXT = addMonthsIso(TODAY, 1);
const NF = "recurring:nf";
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

section("[recurring sync] both devices add the same payments: one entry each, and nothing is asked");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  eq(h.amounts(phone), "649 649 649", "(the phone has the payments of two months ago, of last month and of today)");
  await h.syncs(phone);
  eq((await h.syncs(tablet)).pulled, "applied", "the tablet loads the rule and its payments by itself, as nothing there is other");
  eq(h.amounts(tablet), "649 649 649", "…three payments there too");
  // A month later each is opened while the other is out of reach.
  await phone.store.reconcileAutopay(NEXT);
  await tick();
  await tablet.store.reconcileAutopay(NEXT);
  await h.syncs(phone);
  const out = await h.syncs(tablet);
  eq(out.questions, "", "the tablet added the same one: no question");
  eq(h.amounts(tablet), "649 649 649 649", "four payments, the new one once");
  await h.syncs(phone);
  eq(h.differences(), "", "both hold the same");
  eq(`${h.bank(phone)} ${h.bank(tablet)}`, "7404 7404", "10,000 less 4 x 649 = 7,404 on each");
}

section("[recurring sync] a new price on one device, a payment by the old one on the other");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  const r = h.rule(phone);
  // From tomorrow on 699. The tablet doesn't know and adds next month's by the old price.
  await phone.store.saveRecurring({ ...r, terms: [...r.terms, { ...r.terms[0]!, from: addDaysIso(TODAY, 1), amount: 699 }] }, r);
  await phone.store.reconcileAutopay(NEXT);
  await tick();
  await tablet.store.reconcileAutopay(NEXT);
  eq(`${h.amounts(phone)} | ${h.amounts(tablet)}`, "649 649 649 699 | 649 649 649 649", "(each by the price it knows)");
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  eq(preview.plan.conflicts.map((c) => `${c.collection}:${c.differences.map((f) => f.field).join()}:${c.suggestion}`).join(), "recurring:terms:theirs", "asked about the rule alone, starting on the phone's, the newer one");
  eq(workedOutNote(preview.plan), " That includes 1 payment of a recurring one that differs: it goes by what is set for that recurring payment once the merge is written, so there's nothing to choose.", "the screen says what the payment is: no card is in it");
  const cards = " automatic card payment whose amount or currency differs: auto-pay works both out again from the card's charges once the merge is written, so there's nothing to choose.";
  eq(workedOutNote({ ...preview.plan, workedOut: ["autopay:c:2026-01-05"] }), ` That includes 1${cards}`, "a card's payment is one of a card");
  eq(workedOutNote({ ...preview.plan, workedOut: ["autopay:c:2026-01-05", `${NF}:${NEXT}`, `${NF}:${TODAY}`] }),
    ` That includes 1${cards} That includes 2 payments of recurring ones that differ: they go by what is set for those recurring payments once the merge is written, so there's nothing to choose.`, "both kinds: each under its own name");
  eq(workedOutNote({ ...preview.plan, workedOut: [] }), "", "nothing, when there are none");
  await tablet.sync.commitMerge(preview, {}, {}, { asOf: NEXT });
  eq(h.amounts(tablet), "649 649 649 699", "the payment follows the rule that was kept");
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(NEXT);
  eq(h.amounts(phone), "649 649 649 699", "…on the phone too");
  eq(h.differences(), "", "both hold the same");
}
{
  // The same, and the person keeps the old price.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  const r = h.rule(phone);
  await phone.store.saveRecurring({ ...r, terms: [...r.terms, { ...r.terms[0]!, from: addDaysIso(TODAY, 1), amount: 699 }] }, r);
  await phone.store.reconcileAutopay(NEXT);
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  const shown = figuresForMerge(tablet.store.getState(), preview.plan, () => NEXT)({ [conflictKey({ collection: "recurring", id: NF })]: "mine" }, {});
  await tablet.sync.commitMerge(preview, { [conflictKey({ collection: "recurring", id: NF })]: "mine" }, {}, { asOf: NEXT });
  eq(h.amounts(tablet), "649 649 649 649", "with this device's rule kept, the phone's payment by the new price is brought back to 649 in the same write");
  const bank = shown.changed.find((c) => c.id === "BANK");
  eq(`${bank?.before} ${bank?.after}`, "8053 7404", "and the dialog said so: from 8,053 (three payments) to 7,404 (four)");
  eq(figuresOf(tablet.store.getState(), NEXT).balances.get("BANK"), 7404, "…as the dashboard says after it");
}

section("[recurring sync] what the merge adds by itself, and what the dialog shows of it");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await tablet.store.saveTransaction(h.expense("t1", TODAY, 100, "Lunch"));
  const preview = await h.preview(tablet);
  const shown = figuresForMerge(tablet.store.getState(), preview.plan, () => NEXT)({}, {});
  const result = await tablet.sync.commitMerge(preview, {}, {}, { asOf: NEXT });
  eq(`${result.recurringRecorded} ${result.paymentsRecorded}`, "1 0", "next month's payment, due by now, is in the merge's own write, and counted as what it is");
  const bank = shown.changed.find((c) => c.id === "BANK");
  // 10,000 - 100 = 9,900 before; less 4 x 649 = 2,596 after.
  eq(`${bank?.before} ${bank?.after}`, "9900 7304", "the dialog showed the balance with it");
  eq(h.bank(tablet), 7304, "…and that is what it is");
  await tablet.sync.undoMerge();
  eq(`${h.amounts(tablet)}|${tablet.store.getState().recurring.length}|${h.bank(tablet)}`, "|0|9900", "Undo merge takes back the rule, its payments and the one the merge added");
}

section("[recurring sync] a payment deleted on one device stays deleted");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.deleteTransaction(`${NF}:${back(1)}`);
  await h.syncs(phone);
  // The tablet has an entry of its own to send, so it merges.
  await tablet.store.saveTransaction(h.expense("t1", TODAY, 100, "Lunch"));
  const preview = await h.preview(tablet);
  eq(preview.plan.conflicts.length, 0, "the rule says so too (`settled`), and that is no question");
  eq(preview.plan.deletions.map((d) => `${d.id}:${d.suggestion}:${d.reason}`).join(), `${NF}:${back(1)}:delete:deleted`, "the payment is suggested deleted");
  await tablet.sync.commitMerge(preview, {}, {});
  await tablet.store.reconcileAutopay(TODAY);
  eq(h.amounts(tablet), "649 649", "gone, and not added again");
  eq(JSON.stringify(h.rule(tablet).settled), JSON.stringify({ [back(1)]: "" }), "the rule has it");
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(TODAY);
  eq(h.differences(), "", "both hold the same");
}
for (const keep of [false, true]) {
  // Added by the tablet after the phone deleted it: the tablet didn't know, and the later time is the app's.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring({ ...sampleRule(), start: TODAY, terms: [{ ...sampleRule().terms[0]!, from: TODAY }] });
  await h.syncs(phone);
  await h.syncs(tablet);
  await tablet.database.batch([{ collection: "transactions", op: "delete", id: `${NF}:${TODAY}` }]);
  await tablet.store.init();
  await phone.store.deleteTransaction(`${NF}:${TODAY}`);
  await tick();
  await tablet.store.reconcileAutopay(TODAY);
  eq(h.amounts(tablet), "649", "(the tablet adds the payment after the phone deleted its own)");
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  eq(preview.plan.deletions.map((d) => `${d.suggestion}:${d.reason}`).join(), "delete:deleted", "the person's delete counts for more than what the app added by itself");
  if (!keep) {
    await tablet.sync.commitMerge(preview, {}, {});
    eq(h.amounts(tablet), "", "gone");
    continue;
  }
  await tablet.sync.commitMerge(preview, {}, { [conflictKey(preview.plan.deletions[0]!)]: "keep" });
  eq(`${h.amounts(tablet)} ${isUntouched(h.txn(tablet, `${NF}:${TODAY}`)!)} "${h.strays(tablet)}"`, '649 false ""', "kept in the dialog instead: the person's, so it isn't asked about again");
}
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.deleteTransaction(`${NF}:${back(1)}`);
  await h.syncs(phone);
  await tablet.store.saveTransaction(h.expense("t1", TODAY, 100, "Lunch"));
  const preview = await h.preview(tablet);
  await tablet.sync.commitMerge(preview, {}, { [conflictKey({ collection: "transactions", id: `${NF}:${back(1)}` })]: "keep" });
  eq(`${h.amounts(tablet)} ${isUntouched(h.txn(tablet, `${NF}:${back(1)}`)!)}`, "649 649 649 false", "one that the person keeps in the dialog is their own from then on");
  eq(h.strays(tablet), "", "…so the app doesn't ask about it again");
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(phone)}|${h.strays(phone)}`, "649 649 649|", "the phone takes it back, without another question");
  eq(h.differences(), "", "both hold the same");
}

section("[recurring sync] an amount that a person changed on one entry");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  const id = `${NF}:${back(1)}`;
  await phone.store.saveTransaction({ ...h.txn(phone, id)!, amount: 655 });
  await tick();
  // Later, on the tablet, a new price from two months ago: its copies change by themselves.
  const r = h.rule(tablet);
  await tablet.store.saveRecurring({ ...r, terms: [{ ...r.terms[0]!, amount: 700 }] }, r);
  eq(h.amounts(tablet), "700 700 700", "(the tablet's follow its rule, written after the phone's edit)");
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  eq(preview.plan.conflicts.map((c) => `${c.collection}:${c.suggestion}`).join(), "recurring:mine", "no question about the entry");
  await tablet.sync.commitMerge(preview, {}, {});
  await tablet.store.reconcileAutopay(TODAY);
  eq(h.amounts(tablet), "700 655 700", "what the person typed stays, the others follow the rule");
  ok(!isUntouched(h.txn(tablet, id)!), "…and it is still the person's");
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(phone)} ${h.differences()}`, "700 655 700 ", "both hold the same");
}
{
  // Loading the other device's file would put the app's copy over the person's: not without a word.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.savePerson({ id: "p3", name: "Neha" });
  await h.syncs(phone);
  await tablet.store.saveTransaction({ ...h.txn(tablet, `${NF}:${back(1)}`)!, amount: 655 });
  eq((await tablet.sync.startupCheck()).kind, "review", "the tablet's edit isn't sent yet: a review");
  const out = await h.review(tablet);
  eq(`${out.pulled} ${out.questions} ${h.amounts(tablet)}`, "merged  649 655 649", "…which offers the merge, asks nothing, and keeps the edit");
}

section("[recurring sync] stopped on one device, still going on on the other");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.stopRecurring(NF, TODAY);
  await tablet.store.reconcileAutopay(NEXT);
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  await tablet.sync.commitMerge(preview, {}, {}, { asOf: NEXT });
  eq(h.amounts(tablet), "649 649 649 649", "the app deletes nothing by itself");
  eq(h.strays(tablet, NEXT), `${NEXT}:stopped`, "it asks about the one after the stop");
  await tablet.store.answerRecurringStray(`${NF}:${NEXT}`, "keep");
  eq(h.strays(tablet, NEXT), "", "kept: not asked again");
  await h.syncs(tablet);
  await h.syncs(phone);
  eq(`${h.strays(phone, NEXT)}|${h.amounts(phone)}`, "|649 649 649 649", "…nor on the phone");
}
{
  // Both had the stray, and one of them answered.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await phone.store.reconcileAutopay(NEXT);
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.stopRecurring(NF, TODAY);
  eq(h.strays(phone, NEXT), `${NEXT}:stopped`, "(stopped today, with next month's payment on record)");
  await h.syncs(phone);
  await h.syncs(tablet);
  eq(h.strays(tablet, NEXT), `${NEXT}:stopped`, "(the tablet asks too)");
  await phone.store.answerRecurringStray(`${NF}:${NEXT}`, "delete");
  await h.syncs(phone);
  await h.syncs(tablet);
  await tablet.store.reconcileAutopay(NEXT);
  eq(`${h.strays(tablet, NEXT)}|${h.amounts(tablet)}`, "|649 649 649", "an answer on one device settles it on the other");
  eq(h.differences(), "", "both hold the same");
}

section("[recurring sync] two devices name the entry that is the payment");
{
  // The person typed today's payment on both devices before the rule was there: two entries.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveTransaction(h.expense("a1", TODAY, 649, "Netflix"));
  await phone.store.saveTransaction(h.expense("a2", TODAY, 649, "Netflix again"));
  await phone.store.saveRecurring(sampleRule());
  eq(h.amounts(phone, NF), "649 649", "(today's isn't added: two entries look like it)");
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.answerRecurring(NF, TODAY, { same: "a2" });
  await tablet.store.answerRecurring(NF, TODAY, { same: "a1" });
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  eq(preview.plan.conflicts.length, 0, "two answers aren't a question");
  await tablet.sync.commitMerge(preview, {}, {});
  await h.syncs(tablet);
  await h.syncs(phone);
  eq(`${JSON.stringify(h.rule(phone).settled)} ${JSON.stringify(h.rule(tablet).settled)}`, `{"${TODAY}":"a1"} {"${TODAY}":"a1"}`, "the first by id, on both");
  await phone.store.reconcileAutopay(TODAY);
  await tablet.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(phone, NF)} | ${h.amounts(tablet, NF)}`, "649 649 | 649 649", "and nothing is added for it");
  // One device deletes the entry it is, the other renames the rule: the deletion holds.
  await phone.store.deleteTransaction("a1");
  const r = h.rule(tablet);
  await tick();
  await tablet.store.saveRecurring({ ...r, name: "Netflix family" }, r);
  await h.syncs(phone);
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(TODAY);
  await tablet.store.reconcileAutopay(TODAY);
  eq(`${h.rule(phone).name} ${JSON.stringify(h.rule(phone).settled)} ${h.amounts(phone, NF)}`, `Netflix family {"${TODAY}":""} 649 649`, "the new name and the deletion both hold, and no payment is added");
  eq(h.differences(), "", "both hold the same");
}
{
  // One says it is the payment, the other had already added the rule's own.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await tick();
  // On the phone the person had typed today's by hand, before the app came to it.
  await phone.database.batch([{ collection: "transactions", op: "delete", id: `${NF}:${TODAY}` }]);
  await phone.store.init();
  await phone.store.saveTransaction(h.expense("mine", addDaysIso(TODAY, -1), 649, "Netflix, by hand"));
  await phone.store.answerRecurring(NF, TODAY, { same: "mine" });
  await phone.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(phone)} ${h.bank(phone)}`, "649 649 8053", "(the phone has the person's entry for it: 10,000 less 3 x 649)");
  await h.syncs(phone);
  const preview = await h.preview(tablet);
  eq(preview.plan.conflicts.length, 0, "(no question in the merge)");
  await tablet.sync.commitMerge(preview, {}, {});
  eq(h.strays(tablet), `${TODAY}:same`, "the payment is there twice now, and the app asks about its own");
  await tablet.store.answerRecurringStray(`${NF}:${TODAY}`, "delete");
  eq(JSON.stringify(h.rule(tablet).settled), `{"${TODAY}":"mine"}`, "deleted: the person's entry is still the payment");
  await tablet.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(tablet)} ${h.bank(tablet)}`, "649 649 8053", "one of it");
}

section("[recurring sync] a rule deleted on one device");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  const later = addDaysIso(TODAY, 5);
  await phone.store.saveRecurring({ ...sampleRule(), start: later, terms: [{ ...sampleRule().terms[0]!, from: later }] });
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.deleteRecurring(NF);
  await h.syncs(phone);
  await tablet.store.reconcileAutopay(later); // its first payment, not known to the phone
  const preview = await h.preview(tablet);
  eq(preview.plan.deletions.map((d) => `${d.collection}:${d.suggestion}:${d.reason}`).join(), "recurring:keep:used", "with a payment on record here the rule is kept, as `deleteRecurring` refuses it too");
  await tablet.sync.commitMerge(preview, {}, {}, { asOf: later });
  eq(`${tablet.store.getState().recurring.length} ${h.amounts(tablet)}`, "1 649", "both stay");
  // Without a payment it goes.
  const other = await Household.start();
  await other.phone.store.saveRecurring({ ...sampleRule(), start: later, terms: [{ ...sampleRule().terms[0]!, from: later }] });
  await other.syncs(other.phone);
  await other.syncs(other.tablet);
  await other.phone.store.deleteRecurring(NF);
  await other.syncs(other.phone);
  await other.syncs(other.tablet);
  eq(other.tablet.store.getState().recurring.length, 0, "without one it is deleted on the other device too");
}
{
  // What a rule names is kept with it.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveCategory({ id: "tv", name: "Films" });
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.deleteCategory("tv");
  await h.syncs(phone);
  await tablet.store.saveRecurring({ ...sampleRule(), terms: [{ ...sampleRule().terms[0]!, categoryId: "tv" }], start: addDaysIso(TODAY, 5) });
  const preview = await h.preview(tablet);
  eq(preview.plan.deletions.map((d) => `${d.collection}/${d.id}:${d.suggestion}:${d.reason}`).join(), "categories/tv:keep:used", "a category that only a rule here names comes back");
}

{
  // A backup from before the rule takes it away with all its payments, in one go. The other device has a new
  // price since, so the rule stays, and then its payments do too: nobody deleted those by themselves.
  const h = await Household.start();
  const { phone, tablet } = h;
  const before = await phone.store.exportDocument();
  await phone.store.saveRecurring({ ...sampleRule(), name: "Rent" });
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.deleteTransaction(`${NF}:${back(2)}`); // this one was, before the restore
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.saveTransaction({ ...h.txn(phone, `${NF}:${back(1)}`)!, amount: 655 });
  await h.syncs(phone);
  await h.syncs(tablet);
  await tick();
  await (await reviewRestore(phone.store, before)).restore();
  eq(`${phone.store.getState().recurring.length} "${h.amounts(phone)}"`, '0 ""', "(the restore)");
  await tick();
  await tablet.store.saveRecurring({ ...h.rule(tablet), terms: [...h.rule(tablet).terms, { ...h.rule(tablet).terms[0]!, from: TODAY, amount: 699 }] }, h.rule(tablet));
  eq(h.amounts(tablet), "655 699", "(the new price from today on)");
  await phone.sync.syncNow();
  const preview = await h.preview(tablet);
  eq(preview.plan.deletions.map((d) => `${d.collection.slice(0, 5)}${d.id.slice(NF.length)}:${d.suggestion}:${d.reason}`).sort().join(" "), `recur:keep:edited-after trans:${back(1)}:keep:with trans:${TODAY}:keep:with`, "the rule is kept, and its payments with it");
  await tablet.sync.commitMerge(preview, {}, {});
  await tablet.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(tablet)} ${h.bank(tablet)}`, "655 699 8646", "they stay, and the one that was deleted by itself doesn't come back");
  eq(Object.entries(h.rule(tablet).settled ?? {}).join(), `${back(2)},`, "…only that one is settled");
  eq(isUntouched(h.txn(tablet, `${NF}:${TODAY}`)!), true, "the one that nobody edited still goes by the rule");
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(TODAY);
  await h.syncs(phone);
  await h.syncs(tablet);
  eq([phone, tablet].map((d) => `${h.amounts(d)} ${h.bank(d)}`).join(), "655 699 8646,655 699 8646", "both devices have the same");
}
{
  // The same, and the payments were only on the device with the restore: the merge adds them again.
  const h = await Household.start();
  const { phone, tablet } = h;
  const before = await phone.store.exportDocument();
  const later = addDaysIso(TODAY, 1);
  await phone.store.saveRecurring({ ...sampleRule(), start: later, terms: [{ ...sampleRule().terms[0]!, from: later }] });
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.reconcileAutopay(later);
  eq(h.amounts(phone), "649", "(one payment, on the phone)");
  await tick();
  await (await reviewRestore(phone.store, before)).restore();
  await tick();
  await tablet.store.saveRecurring({ ...h.rule(tablet), name: "Films" }, h.rule(tablet));
  await h.syncs(tablet);
  const preview = await h.preview(phone);
  eq(preview.plan.deletions.map((d) => `${d.collection}:${d.suggestion}:${d.reason}`).join(), "recurring:keep:edited-after", "(the rule is kept)");
  await phone.sync.commitMerge(preview, {}, {}, { asOf: later });
  eq(`${h.amounts(phone)} ${JSON.stringify(h.rule(phone).settled)}`, "649 undefined", "the merge adds the payment that went with the rule");
}
{
  // Two restores: one from before the rule, then one with the rule from before its last payment. The payment
  // went with the rule the first time, so it is due again. One that a person had deleted stays deleted.
  const h = await Household.start();
  const { phone, tablet } = h;
  const without = await phone.store.exportDocument();
  await phone.store.saveRecurring(sampleRule());
  const all = await phone.store.exportDocument();
  // As it was a day before the last two.
  const withRule = { ...all, data: { ...all.data, transactions: (all.data.transactions as Transaction[]).filter((t) => t.date === back(2)) } } as SnapshotDoc;
  await phone.store.deleteTransaction(`${NF}:${back(1)}`);
  eq(h.amounts(phone), "649 649", "(three payments, one of them deleted)");
  await h.syncs(phone);
  await h.syncs(tablet);
  await tick();
  await (await reviewRestore(phone.store, without)).restore();
  await h.syncs(phone);
  await tick();
  await (await reviewRestore(phone.store, withRule)).restore();
  await phone.store.reconcileAutopay(TODAY);
  await h.syncs(phone);
  await h.syncs(tablet);
  await tablet.store.reconcileAutopay(TODAY);
  eq([phone, tablet].map((d) => `${h.amounts(d)} ${Object.keys(h.rule(d).settled ?? {})}`).join(" | "), `649 649 ${back(1)} | 649 649 ${back(1)}`, "the one that went with the rule is added again, the deleted one isn't");
}

{
  // A category merged into another one on the phone, while the tablet adds this month's payment by the old one.
  // That payment goes by the rule, so nothing needs the old category any more.
  const setUp = async (): Promise<Household> => {
    const h = await Household.start();
    const { phone, tablet } = h;
    for (const id of ["tv", "fun"]) await phone.store.saveCategory({ id, name: id });
    await phone.store.saveRecurring({ ...sampleRule(), start: addDaysIso(TODAY, 1), terms: [{ ...sampleRule().terms[0]!, from: addDaysIso(TODAY, 1), categoryId: "tv" }] });
    await h.syncs(phone);
    await h.syncs(tablet);
    await phone.store.mergeCategories("tv", "fun");
    await h.syncs(phone);
    await tablet.store.reconcileAutopay(addDaysIso(TODAY, 1));
    return h;
  };
  const h = await setUp();
  const { tablet } = h;
  const said = (d: Device): string => `${d.store.getState().categories.map((c) => c.id).join("+")} ${d.store.getState().transactions.map((t) => t.categoryId).join()}`;
  eq(said(tablet), "fun+tv tv", "(the tablet's payment has the old one)");
  const preview = await h.preview(tablet);
  eq(preview.plan.deletions.map((d) => `${d.collection}/${d.id}:${d.suggestion}:${d.reason}`).join(), "categories/tv:delete:deleted", "the old category goes");
  await tablet.sync.commitMerge(preview, {}, {}, { asOf: addDaysIso(TODAY, 1) });
  eq(said(tablet), "fun fun", "…and the payment has the new one");
  // One that a person changed there needs the old one.
  const other = await setUp();
  await other.tablet.store.saveTransaction({ ...other.txn(other.tablet, `${NF}:${addDaysIso(TODAY, 1)}`)!, amount: 700 });
  eq((await other.preview(other.tablet)).plan.deletions.map((d) => `${d.id}:${d.suggestion}:${d.reason}`).join(), "tv:keep:used", "a payment that a person changed keeps the category that it has");
  // And one that isn't due by the rule any more, so that it doesn't get what the rule says.
  const third = await setUp();
  await third.phone.store.stopRecurring(NF, TODAY);
  await third.phone.sync.syncNow();
  eq((await third.preview(third.tablet)).plan.deletions.map((d) => `${d.id}:${d.suggestion}:${d.reason}`).join(), "tv:keep:used", "so does one that isn't due any more on the other device");
}

section("[recurring sync] a payment that a device with a wrong date added");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  const early = addMonthsIso(TODAY, 1);
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await tablet.store.reconcileAutopay(early); // its clock is a month ahead
  await h.syncs(tablet);
  await h.syncs(phone);
  eq(h.strays(phone), `${early}:early`, "the phone, with the right date, asks about it");
  await phone.store.answerRecurringStray(`${NF}:${early}`, "delete");
  eq(h.rule(phone).settled, undefined, "deleted, and not settled: it is still to come");
  await h.syncs(phone);
  await h.syncs(tablet);
  eq(h.amounts(tablet), "649 649 649", "gone on the tablet too");
  // The day comes. The tablet adds it, and the phone loads that without a question, though its list has the
  // deletion of the one that was too early.
  const again = await Household.start();
  await again.phone.store.saveRecurring(sampleRule());
  await again.syncs(again.phone);
  await again.syncs(again.tablet);
  await again.tablet.store.reconcileAutopay(early);
  await again.syncs(again.tablet);
  await again.syncs(again.phone);
  await again.phone.store.answerRecurringStray(`${NF}:${early}`, "delete");
  await again.syncs(again.phone);
  await again.syncs(again.tablet);
  await Household.withDateOff(31, async () => {
    await again.tablet.store.reconcileAutopay(early);
    await again.syncs(again.tablet);
    eq((await again.phone.sync.startupCheck()).kind, "applied", "once it is due and the other device added it, it loads by itself");
  });
  eq(again.amounts(again.phone), "649 649 649 649", "…and is there");
  // Or each device adds it, and the old deletion doesn't take it.
  await phone.store.reconcileAutopay(early);
  eq(h.amounts(phone), "649 649 649 649", "once it is due it is added");
  const t = h.txn(phone, `${NF}:${early}`)!;
  const at = (day: string): string => `${day}T10:00:00.000Z`;
  const doc = (list: Transaction[]): Record<string, never[]> => ({ transactions: list as never[], recurring: [h.rule(phone)] as never[] });
  const older = { ...t, updatedAt: at(back(1)), author: `app ${at(back(1))}`, id: `${NF}:${back(1)}`, date: back(1) } as Transaction;
  const gone = (day: string): { collection: string; id: string; at: string }[] => [{ collection: "transactions", id: older.id, at: at(day) }];
  const { recurringIn, remembered } = await import("../src/features/portfolio/state/store");
  const plan = (day: string): string => {
    const p = planMerge(doc([]), doc([older]), { here: gone(day), there: [], remembers: remembered, ...recurringIn(doc([]), doc([older]), gone(day)) });
    return `${p.deletions.map((d) => d.suggestion).join()}|${p.merged.transactions!.length}`;
  };
  eq(plan(back(2)), "|1", "one deleted a month before it was due, and due by now: another payment than the deleted one, and it stays without a question");
  eq(plan(back(1)), "delete|0", "one deleted on the day it was due stays deleted");
  const mine = { ...older, updatedAt: at(back(0)), author: "me" };
  eq(planMerge(doc([]), doc([mine]), { here: gone(back(1)), there: [], ...recurringIn(doc([]), doc([mine]), gone(back(1))) }).deletions.map((d) => `${d.suggestion}:${d.reason}`).join(), "keep:edited-after", "one that a person edited after the deletion is theirs");
}

{
  // The phone's date is a year ahead for a day: twelve payments too early, written a year from now. The
  // tablet deletes them. That holds on the phone and on a third device, which has them too, though they
  // were written after they were deleted.
  const h = await Household.start();
  const { phone, tablet } = h;
  const third = await h.joins();
  const all = [phone, tablet, third];
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await h.syncs(third);
  const sum = (d: Device): string => `${h.amounts(d).split(" ").length} ${h.bank(d)}`;
  await Household.withDateOff(365, () => phone.store.reconcileAutopay(todayIso()));
  eq(h.amounts(phone).split(" ").length, 15, "(three, and twelve too early)");
  await h.syncs(phone);
  await h.syncs(tablet);
  await h.syncs(third);
  const early = tablet.store.getState().transactions.filter((t) => t.date > TODAY).map((t) => t.id);
  for (const id of early) await tablet.store.answerRecurringStray(id, "delete");
  eq(sum(tablet), "3 8053", "(deleted on the tablet)");

  // The tablet merges first: the phone has saved something since, and its file has the twelve.
  await phone.store.saveTransaction(h.expense("p", TODAY, 10, "Tea"));
  await phone.sync.syncNow();
  const asked = (p: Awaited<ReturnType<typeof h.preview>>): string => [...new Set(p.plan.deletions.map((d) => `${d.deletedOn}:${d.suggestion}:${d.reason}`))].join();
  const looked = (await tablet.sync.checkRemote())!;
  eq(looked.deletions.map((d) => `${d.suggestion}:${d.reason}`).join(), early.map(() => "delete:deleted").join(), "the look at the folder takes them for deleted");
  eq(looked.rowsBack.size, 0, "…and not for ones that are back");
  const there = await h.preview(tablet);
  eq(asked(there), "here:delete:deleted", "on the device that deleted them, a merge leaves them out");
  await tablet.sync.commitMerge(there, {}, {});
  await tablet.store.reconcileAutopay(TODAY);
  eq(`${sum(tablet)} "${h.strays(tablet)}"`, '3 8043 ""', "…with the right balance, and no question");
  await tablet.sync.syncNow();

  // And the phone and the third merge what the tablet sent.
  for (const d of [phone, third]) {
    await d.store.saveTransaction(h.expense(d === phone ? "p2" : "t2", TODAY, 10, "Bus"));
    const p = await h.preview(d);
    eq(asked(p), "there:delete:deleted", `on ${d === phone ? "the phone that added them" : "a third device that has them"} it suggests to delete them`);
    await d.sync.commitMerge(p, {}, {});
    await d.store.reconcileAutopay(TODAY);
    await h.syncs(d);
  }
  for (const d of [...all, ...all]) await h.syncs(d);
  eq(all.map((d) => `${sum(d)} "${h.strays(d)}"`).join(), all.map(() => '3 8023 ""').join(), "all three have the three payments and the three entries, and nothing to ask");
  ok(all.every((d) => !h.rule(d).settled), "nothing is settled: they are still to come");
  // The month goes by. Each adds the next one, and the old deletion doesn't speak against it, on any of them.
  const next = addMonthsIso(TODAY, 1);
  await Household.withDateOff(31, async () => {
    for (const d of all) {
      await d.store.reconcileAutopay(next);
      await d.store.saveTransaction(h.expense(`later-${all.indexOf(d)}`, next, 1, "Later"));
    }
    for (const d of [...all, ...all, ...all]) await h.syncs(d);
  });
  eq(all.map((d) => `${sum(d)} ${JSON.stringify(h.rule(d).settled ?? {})}`).join(), all.map(() => "4 7371 {}").join(), "the next month's payment is there once on all three");
}
{
  // The same with a date that is a month ahead: one payment too early, and the month has gone by when the
  // third device looks. A deletion with the time of the merge or of that wrong date would look like one of
  // the payment itself.
  const h = await Household.start();
  const { phone, tablet } = h;
  const third = await h.joins();
  await phone.store.saveRecurring(sampleRule());
  for (const d of [phone, tablet, third]) await h.syncs(d);
  await Household.withDateOff(31, () => phone.store.reconcileAutopay(todayIso()));
  await h.syncs(phone);
  await h.syncs(tablet);
  await tablet.store.answerRecurringStray(`${NF}:${addMonthsIso(TODAY, 1)}`, "delete");
  await h.syncs(tablet);
  await phone.store.saveTransaction(h.expense("p", TODAY, 10, "Tea"));
  await h.syncs(phone);
  await h.syncs(tablet);
  eq([phone, tablet].map((d) => h.amounts(d)).join(), "649 649 649,649 649 649", "(gone on both)");
  await Household.withDateOff(31, async () => {
    for (const d of [phone, tablet, third]) await d.store.reconcileAutopay(todayIso());
    for (const d of [phone, tablet, third, phone, tablet, third]) await h.syncs(d);
  });
  eq([phone, tablet, third].map((d) => `${h.amounts(d)} ${JSON.stringify(h.rule(d).settled ?? {})}`).join(), Array(3).fill("649 649 649 649 {}").join(), "once it is due it is there on all three");
}
{
  // What the deletion means goes by the rule. `day`: when the payment of a month ago was deleted elsewhere.
  const h = await Household.start();
  const { phone } = h;
  await phone.store.saveRecurring(sampleRule());
  const { recurringIn, remembered } = await import("../src/features/portfolio/state/store");
  const t = { ...h.txn(phone, `${NF}:${back(1)}`)!, updatedAt: `${back(1)}T10:00:00.000Z`, author: `app ${back(1)}T10:00:00.000Z` };
  const rule = h.rule(phone);
  const plan = (day: string, mine: Partial<RecurringRule>, theirs: Partial<RecurringRule> = mine, joining = false, copy: Transaction = t, more: Transaction[] = []): string => {
    const [a, b] = [{ transactions: more, recurring: [{ ...rule, ...mine }] }, { transactions: [copy, ...more], recurring: [{ ...rule, ...theirs }] }] as unknown as Record<string, never[]>[];
    const at = [{ collection: "transactions", id: t.id, at: `${day}T10:00:00.000Z` }];
    const of = (p: ReturnType<typeof planMerge>): string => p.deletions.map((d) => `${d.suggestion}:${d.reason}`).join() || "no question";
    const [here, there] = [planMerge(a!, b!, { here: at, remembers: remembered, joining, ...recurringIn(a!, b!, at) }), planMerge(b!, a!, { there: at, remembers: remembered, joining, ...recurringIn(b!, a!, at) })];
    return of(here) === of(there) ? of(here) : `${of(here)} | ${of(there)}`;
  };
  const day = (n: number): string => addDaysIso(back(1), n);
  const long = back(2);
  eq(plan(long, {}), "no question", "deleted a month before it was due, and due by now: made again");
  eq([plan(day(-2), {}), plan(day(-1), {}), plan(day(0), {})].join(), "no question,delete:deleted,delete:deleted", "two days before is too early, a day before can be the same day elsewhere");
  eq(plan(long, { end: day(-1) }), "delete:deleted", "the rule was stopped before it: the deletion holds");
  eq(plan(long, {}, { end: day(-1) }), "delete:deleted", "…also when only one of the two devices has it stopped");
  eq(plan(long, { pauses: [{ from: day(-3), to: day(3) }] }), "delete:deleted", "paused then");
  eq(plan(long, { start: day(1) }), "delete:deleted", "not a day of the rule any more");
  eq(plan(long, { settled: { [back(1)]: "" } }, {}), "delete:deleted", "deleted as a payment on one of the two");
  const other = [h.expense("other", back(1), 649, "Films")];
  eq(plan(long, { settled: { [back(1)]: "other" } }, {}, false, t, other), "delete:deleted", "another entry is the payment");
  eq(plan(long, { settled: { [back(1)]: "other" } }, {}), "no question", "…one that is gone, and that nobody deleted: the payment is due again");
  eq(plan(addDaysIso(TODAY, 400), {}), "no question", "deleted by a device whose date is a year ahead: that time says nothing, the rule has it due");
  eq(plan(addDaysIso(TODAY, 400), { settled: { [back(1)]: "" } }, {}), "delete:deleted", "…unless it was deleted as a payment");
  eq(plan(day(0), {}, {}, true), "delete:deleted", "on a device that joins the folder too");
  const edited = { ...t, updatedAt: `${TODAY}T01:00:00.000Z`, author: "me" };
  eq([plan(day(0), {}, {}, false, edited), plan(long, { end: day(-1) }, undefined, false, edited), plan(addDaysIso(TODAY, 400), {}, {}, false, edited)].join(), "keep:edited-after,keep:edited-after,keep:clock", "one that a person changed goes by the ordinary rules");
  eq(plan(day(0), {}, {}, false, { ...t, updatedAt: `${TODAY}T01:00:00.000Z`, importedAs: ["row"] } as Transaction), "keep:edited-after", "one that a file has too");
  // In a merge that ends with the rule that has it due, it is due again, and not settled.
  const on = { ...rule, editedAt: `${TODAY}T02:00:00.000Z` };
  const off = { ...rule, end: day(-1), editedAt: `${TODAY}T01:00:00.000Z` };
  const at = [{ collection: "transactions", id: t.id, at: `${long}T10:00:00.000Z` }];
  const accounts = phone.store.getState().accounts;
  const people = phone.store.getState().people;
  const [a, b] = [{ people, accounts, transactions: [], recurring: [off] }, { people, accounts, transactions: [t], recurring: [on] }] as unknown as Record<string, never[]>[];
  const p = planMerge(a!, b!, { here: at, remembers: remembered, ...recurringIn(a!, b!, at), align: alignFor(a!, b!) });
  const written = (choices: Record<string, "delete" | "keep">): string => {
    const { data } = mergeResult(p, {}, choices, { asOf: TODAY, fx: undefined, fxAt: () => ({ base: "INR", rates: { INR: 1 } }), stamp: { updatedAt: `${TODAY}T03:00:00.000Z` } });
    return `${(data.transactions as Transaction[]).filter((x) => x.id === t.id).length} ${JSON.stringify((data.recurring as RecurringRule[])[0]!.settled ?? {})}`;
  };
  eq(p.deletions.map((d) => d.suggestion).join(), "delete", "(one of the two has it stopped)");
  eq(written({}), "1 {}", "the rule that is kept has it due, so the merge adds it");
  eq(written({ [conflictKey(p.deletions[0]!)]: "delete" }), `0 ${JSON.stringify({ [back(1)]: "" })}`, "…unless the person chose Delete for it");
}

section("[recurring sync] a file's row was the payment on one device, and that import is undone on the other");
{
  const h = await Household.start();
  const { phone } = h;
  await phone.store.saveRecurring(sampleRule());
  const { recurringIn, remembered } = await import("../src/features/portfolio/state/store");
  const rule = h.rule(phone);
  const own = h.txn(phone, `${NF}:${back(1)}`)!;
  const [row, shop] = [h.expense("imptxn:row", back(1), 649, "NETFLIX.COM"), h.expense("imptxn:shop", back(1), 100, "Shop")];
  const [yes, undo] = ["01", "02"].map((hour) => `${TODAY}T${hour}:00:00.000Z`) as [string, string];
  // Yes here: the rule's own entry went for the row. Undone there: the rows went, and the rule's own stayed.
  const here = [{ collection: "transactions", id: own.id, at: yes, undone: true as const }];
  const there = [row, shop].map((t) => ({ collection: "transactions", id: t.id, at: undo }));
  const doc = (settled: Record<string, string>, ...transactions: Transaction[]): Record<string, never[]> => ({ transactions, recurring: [{ ...rule, settled }] }) as unknown as Record<string, never[]>;
  const [a, b] = [doc({ [back(1)]: row.id }, row, shop), doc({}, own)];
  const of = (p: ReturnType<typeof planMerge>): string => p.deletions.map((d) => `${d.id} ${d.suggestion}`).sort().join();
  const goes = `${row.id} delete,${shop.id} delete`;
  eq(of(planMerge(a, b, { here, there, remembers: remembered, ...recurringIn(a, b, [...here, ...there]) })), goes, "merged where Yes was said: the rows go, and nothing is asked about the payment");
  eq(of(planMerge(b, a, { here: there, there: here, remembers: remembered, ...recurringIn(b, a, [...there, ...here]) })), goes, "…merged where it was undone");
  // The row was deleted by a person instead. That was the payment, so the rule's own goes as well.
  const byHand = [{ ...there[0]!, at: `${TODAY}T03:00:00.000Z` }];
  const gone = `${row.id} delete,${own.id} delete`;
  eq(of(planMerge(a, b, { here, there: byHand, remembers: remembered, ...recurringIn(a, b, [...here, ...byHand]) })), gone, "the row was deleted by a person: that was the payment");
  eq(of(planMerge(b, a, { here: byHand, there: here, remembers: remembered, ...recurringIn(b, a, [...byHand, ...here]) })), gone, "…merged on the other one");
}

section("[recurring sync] the entry that is a payment came with an import that is undone");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  const row = { ...h.expense("imp1", back(1), 649, "NETFLIX.COM"), importedAs: ["imp1"] };
  const plan = { newAccounts: [], newPeople: [], newCategories: [], transactions: [row], duplicateIds: [], filed: {}, remove: [] } satisfies Partial<TxnImportPlan> as unknown as TxnImportPlan;
  const { batch } = await phone.store.applyTransactionImport(plan, { label: "bank.csv" });
  await phone.store.saveRecurring(sampleRule());
  await phone.store.answerRecurring(NF, back(1), { same: "imp1" });
  await h.syncs(phone);
  await h.syncs(tablet);
  eq(`${h.amounts(tablet)} ${JSON.stringify(h.rule(tablet).settled)} ${h.bank(tablet)}`, `649 649 ${JSON.stringify({ [back(1)]: "imp1" })} 8053`, "(two of its own, and the bank's row for the one in between)");
  await phone.store.undoImportBatch(batch!.id);
  await h.syncs(phone);
  await tablet.store.saveTransaction(h.expense("t1", TODAY, 100, "Lunch"));
  await tablet.sync.commitMerge(await h.preview(tablet), {}, {});
  eq(`${h.txn(tablet, "imp1")?.id} ${h.amounts(tablet)} ${h.bank(tablet)}`, "undefined 649 649 649 7953", "the row goes, and the payment is due again: nobody deleted it. 10,000 - 3 x 649 - 100");
  await h.syncs(tablet);
  await h.syncs(phone);
  await phone.store.reconcileAutopay(TODAY);
  eq(`${h.amounts(phone)} ${h.bank(phone)} ${h.strays(phone)}`, "649 649 649 7953 ", "the same on the phone");
}

section("[recurring sync] the mark of a file's row that was said to be another payment");
{
  // On the tablet the bank's row is the payment (`importedAs`). On the phone it is an entry of its own, and a person
  // said there that it is another payment, so the row stands for itself.
  const h = await Household.start();
  await h.phone.store.saveRecurring(sampleRule());
  const own = h.txn(h.phone, `${NF}:${back(1)}`)!;
  const id = `imptxn:BANK:${back(1)}|expense|649|||NETFLIX.COM#0`;
  const mine = { ...own, importedAs: [id], updatedAt: `${TODAY}T01:00:00.000Z`, author: "me" };
  const row = { ...h.expense(id, back(1), 649, "NETFLIX.COM"), importedAs: [id] };
  for (const [here, there] of [[[mine], [own, row]], [[own, row], [mine]]] as Transaction[][][]) {
    const [a, b] = [{ transactions: here!, recurring: [h.rule(h.phone)] }, { transactions: there!, recurring: [h.rule(h.phone)] }] as unknown as Record<string, never[]>[];
    const both = alignFor(a!, b!)("transactions", here!.find((t) => t.id === own.id)!, there!.find((t) => t.id === own.id)!) as [Transaction, Transaction];
    eq(both.map((t) => `${t.importedAs?.length ?? 0}`).join(), "0,0", `the payment stands for it no more, ${here!.length > 1 ? "merged on the phone" : "merged on the tablet"}`);
  }
}

/** A bank's file as `d` brings it in: 100 at the shop, and the payment of the month in between. */
async function twoRows(h: Household, d: Device): Promise<string> {
  const row = (amount: number, note: string): Transaction => ({ ...h.expense(`imptxn:BANK:${back(1)}|${amount}`, back(1), amount, note), importedAs: undefined });
  const plan = { newAccounts: [], newPeople: [], newCategories: [], transactions: [row(100, "SHOP"), row(649, "NETFLIX.COM")], duplicateIds: [], filed: {}, remove: [] } satisfies Partial<TxnImportPlan> as unknown as TxnImportPlan;
  return (await d.store.applyTransactionImport(plan, { label: "bank.csv" })).batch!.id;
}
const NETFLIX_ROW = `imptxn:BANK:${back(1)}|649`;
const looks = (d: Device): Promise<void> => d.store.reconcileAutopay(TODAY);

section("[recurring sync] an import of two rows is undone, and one of them had been called the payment");
for (const [who, heard, first] of [["phone", true, false], ["tablet", true, false], ["phone", false, false], ["tablet", false, false], ["tablet", true, true], ["tablet", false, true]] as ["phone" | "tablet", boolean, boolean][]) {
  const h = await Household.start();
  const { phone, tablet } = h;
  const what = `said on the ${who}${heard ? "" : ", and the other hadn't heard of it"}${first ? ", of a payment that was there" : ""}`;
  if (first) await phone.store.saveRecurring(sampleRule());
  if (first) await looks(phone);
  const batch = await twoRows(h, phone);
  if (!first) await phone.store.saveRecurring(sampleRule());
  await looks(phone);
  await h.syncs(phone);
  await h.syncs(tablet);
  await looks(tablet);
  const d = h[who];
  await (first ? d.store.answerRecurringStray(`${NF}:${back(1)}`, "delete", NETFLIX_ROW) : d.store.answerRecurring(NF, back(1), { same: NETFLIX_ROW }));
  await looks(d);
  eq(`${h.amounts(d)} ${h.bank(d)}`, "649 649 7953", `${what}: one payment for each month. 10,000 - 3 x 649 - 100`);
  if (heard) for (const x of [d, d === phone ? tablet : phone]) await h.syncs(x);
  await phone.store.undoImportBatch(batch);
  await looks(phone);
  eq(`${h.amounts(phone)} ${h.bank(phone)}`, "649 649 649 8053", `${what}. Undone on the phone, the payment is due again: nobody deleted it. 10,000 - 3 x 649`);
  for (const x of [phone, tablet, phone, tablet]) {
    await h.syncs(x);
    await looks(x);
  }
  eq([phone, tablet].map((x) => `${h.amounts(x)} ${h.bank(x)} ${h.strays(x)}`).join("/ ") + h.differences(), "649 649 649 8053 / 649 649 649 8053 ", "…and the same on both, with nothing asked");
}
{
  const h = await Household.start();
  const { phone, tablet } = h;
  const batch = await twoRows(h, phone);
  await phone.store.saveRecurring(sampleRule());
  await phone.store.answerRecurring(NF, back(1), { same: NETFLIX_ROW });
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.undoImportBatch(batch);
  await h.syncs(phone);
  await tablet.store.saveTransaction(h.expense("t1", TODAY, 1, "Tea"));
  const p = await h.preview(tablet);
  const gone = p.plan.deletions.find((x) => x.id === NETFLIX_ROW)!;
  await tablet.sync.commitMerge(p, {}, { [conflictKey(gone)]: "delete" });
  eq(`${h.amounts(tablet)} ${h.bank(tablet)}`, "649 649 8701", "a person who chooses Delete for the row in the merge means the payment. 10,000 - 2 x 649 - 1");
}
{
  // Older versions, and other programs, deleted an account together with what was in it, or a list at once.
  const rule: RecurringRule = { ...sampleRule(), settled: { [back(1)]: "typed" } };
  const bank = { id: "BANK", name: "HDFC", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000 } as const;
  const added = (...deletions: { collection: string; id: string; at: string; undone?: true }[]): string =>
    planRecurring([rule], [bank], [], TODAY, { settings: { deletions } }).toAdd.map((t) => t.date).filter((x) => x === back(1)).join() || "settled";
  const at = `${TODAY}T10:00:00.000Z`;
  const [typed, other] = [{ collection: "transactions", id: "typed", at }, { collection: "transactions", id: "other", at }];
  eq(added(typed), "settled", "the entry that was the payment, deleted by itself: deleted by hand");
  eq(added(typed, other), back(1), "with another one at the same moment: an undo, or an account that went with its entries");
  eq(added({ ...typed, undone: true }), back(1), "…or alone and marked so");
  eq(added(typed, { ...other, at: `${TODAY}T10:00:00.001Z` }), "settled", "a moment later is another deletion");
  eq(added(typed, { collection: "importedAs", id: "other", at }), "settled", "a mark at that moment deletes nothing");
  eq(added(typed, { collection: "holdings", id: "h", at: `${TODAY}T11:00:00.000Z` }, { collection: "holdingEvents", id: "e", at: `${TODAY}T11:00:00.000Z` }), "settled", "a holding that went with its trades has its own moment");
  const own = (...deletions: { collection: string; id: string; at: string }[]): string =>
    planRecurring([sampleRule()], [bank], [], TODAY, { settings: { deletions } }).toSettle.map((x) => x.due).join();
  eq(own({ ...typed, id: `${NF}:${back(1)}` }, { ...typed, id: `${NF}:${back(0)}` }), `${back(1)},${TODAY}`, "the rule's own entries, several at once: an undo never takes those, so they were deleted");
}

section("[recurring sync] a snapshot without rules, as version 1.1.0 writes one");
{
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  await h.syncs(phone);
  await h.syncs(tablet);
  await phone.store.saveTransaction(h.expense("old", TODAY, 50, "Tea"));
  await h.syncs(phone);
  await h.rewrites(phone, (doc) => {
    const data = { ...doc.data } as Record<string, never[]>;
    delete data.recurring;
    return { ...doc, schemaVersion: 4, data } as SnapshotDoc;
  });
  eq((await tablet.sync.startupCheck()).kind, "review", "it lacks a rule that is here: not loaded by itself");
  eq(tablet.store.getState().recurring.length, 1, "(the rule is still there)");
  const out = await h.review(tablet);
  eq(`${out.pulled} ${out.questions}`, "merged ", "the review offers the merge, which has nothing to ask");
  eq(`${tablet.store.getState().recurring.length} ${h.txn(tablet, "old")?.amount}`, "1 50", "the rule stays, and the new entry is there");
}

section("[recurring sync] Undo merge after a tab with version 1.3.0 did the merge: the rules stay");
{
  // A rule is saved in the tab with this version at each moment of the older tab's merge.
  for (const [when, says] of [
    ["before it", "undone"],
    ["while its list is open", "not merged, gone"],
    ["between its copy and its write", "not merged, gone"],
    ["between its write and the offer", "gone"],
    ["after it", "gone"],
  ] as const) {
    const h = await Household.start();
    const { phone, tablet } = h;
    await h.syncs(tablet);
    await tablet.store.saveTransaction(h.expense("t1", TODAY, 100, "Lunch"));
    await h.syncs(tablet);
    const older = await openAgain(h.google, phone);
    const saves = (moment: string): Promise<void> => (moment === when ? phone.store.saveRecurring(sampleRule()) : Promise.resolve());
    await saves("before it");
    const preview = await h.preview(older);
    await saves("while its list is open");
    const browser = (globalThis as unknown as { indexedDB: KeyStore }).indexedDB;
    const { write, rows } = browser;
    const id = phone.store.getState().settings.deviceId;
    browser.write = (act, after) => {
      const offered = rows.has(`mark:${id}`);
      const before = new Map(rows);
      act();
      const copy = rows.get(`copy:${id}`) as { json: string } | undefined;
      let moment = "";
      if (copy && copy !== before.get(`copy:${id}`)) {
        const point = JSON.parse(copy.json) as { data: Record<string, unknown> };
        delete point.data.recurring; // 1.3.0 doesn't know the key
        copy.json = JSON.stringify(point);
        moment = "between its copy and its write";
      } else if (!offered && rows.has(`mark:${id}`)) moment = "between its write and the offer";
      void saves(moment).then(() => after());
    };
    const merged = await older.sync.commitMerge(preview, {}).then(() => "", () => "not merged, ");
    browser.write = write;
    await saves("after it");
    await phone.store.reloadIfChangedElsewhere();
    const undone = await phone.sync.undoMerge().then(() => "undone", (e: unknown) => (isUndoGone(e) ? "gone" : String(e)));
    eq(merged + undone, says, `a rule saved ${when}`);
    await phone.store.reconcileAutopay(TODAY);
    // 10,000 less 3 x 649, and less the tablet's 100 where the merge stays.
    const lunch = !merged && undone === "gone";
    eq(`${phone.store.getState().recurring.map((r) => r.name)}|${h.amounts(phone)}|${h.txn(phone, "t1")?.amount}|${h.bank(phone)}`, `Netflix|649 649 649|${lunch ? 100 : undefined}|${lunch ? 7953 : 8053}`, "…the rule and its payments are there, each once");
    // The tablet gets the rule, and nothing is asked.
    if (!lunch) eq((await h.syncs(phone)).questions, "", "…the merge again asks nothing");
    else await h.syncs(phone);
    await h.syncs(tablet);
    eq(`${h.differences()}|${h.amounts(tablet)}|${h.bank(phone)} ${h.bank(tablet)}`, "|649 649 649|7953 7953", "…and both devices have the same");
  }
}
{
  // This version's own merge: the rules go back to what they were, whatever the merge did to them.
  const does: Record<string, (h: Household) => Promise<unknown>> = {
    "a new price": ({ tablet, rule }) => tablet.store.saveRecurring({ ...rule(tablet), terms: [{ ...rule(tablet).terms[0]!, amount: 700 }] }, rule(tablet)),
    "a deleted payment": ({ tablet }) => tablet.store.deleteTransaction(`${NF}:${back(1)}`),
    "a deleted rule": async ({ tablet }) => {
      for (const months of [0, 1, 2]) await tablet.store.deleteTransaction(`${NF}:${back(months)}`);
      await tablet.store.deleteRecurring(NF);
    },
  };
  for (const [what, act] of Object.entries(does)) {
    const h = await Household.start();
    const { phone, tablet } = h;
    await phone.store.saveRecurring(sampleRule());
    await h.syncs(phone);
    await h.syncs(tablet);
    await tick();
    await act(h);
    await h.syncs(tablet);
    await phone.store.saveTransaction(h.expense("own", TODAY, 50, "Tea"));
    const all = (): string => JSON.stringify([phone.store.getState().recurring, [...phone.store.getState().transactions].sort((a, b) => (a.id < b.id ? -1 : 1)), phone.store.getState().settings.deletions]);
    const before = all();
    eq((await h.review(phone)).pulled, "merged", `(the merge brings ${what})`);
    ok(all() !== before, "(which changes something here)");
    await phone.sync.undoMerge();
    eq(all(), before, `${what}: undone, rule, payments and the list of deletions are as before`);
  }
}

section("[recurring sync] a rule that this version can't read stays in the browser's storage");
{
  // As a later version of the app, in another tab of this browser, may save it.
  const LATER = "recurring:later";
  const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();
  type Row = { id: string } & Record<string, unknown>;
  const later = (more: object = {}): Row => ({ ...sampleRule(), id: LATER, name: "Cleaner", every: "two weeks", editedAt: at(-60), ...more });
  const puts = (d: Device, ...rows: Row[]): Promise<void> => d.database.collection<Row>("recurring").putMany(rows);
  const stored = async (d: Device, id = LATER): Promise<string | undefined> => {
    const row = await d.database.collection<Row>("recurring").get(id);
    return row && JSON.stringify(row);
  };
  const deletes = (doc: SnapshotDoc, when: string, id = LATER): SnapshotDoc => ({ ...doc, deletions: [...(doc.deletions ?? []), { collection: "recurring", id, at: when }] });
  /** The tablet has something new, and its snapshot is as `change` makes it. */
  const sends = async (h: Household, id: string, change: (doc: SnapshotDoc) => SnapshotDoc = (doc) => doc): Promise<void> => {
    await h.syncs(h.tablet);
    await h.tablet.store.saveTransaction(h.expense(id, TODAY, 10, id));
    await h.syncs(h.tablet);
    await h.rewrites(h.tablet, change);
  };
  const has = (h: Household, id: string): boolean => h.txn(h.phone, id) !== undefined;
  const files = (h: Household): number => h.google.files("F1", "portfolio").length;

  {
    const h = await Household.start();
    const { phone } = h;
    const rule = later();
    const odd: Row[] = [{ id: "recurring:odd" }, { id: "recurring:null", editedAt: null, terms: null }, { id: "recurring:time", editedAt: 7, every: {} }, { ...sampleRule(), id: "recurring:when", start: "soon", editedAt: "yesterday" }];
    await puts(phone, rule, ...odd);
    const all = async (): Promise<string> => JSON.stringify(await phone.database.collection<Row>("recurring").getAll());
    const before = await all();

    await sends(h, "loaded");
    eq((await phone.sync.startupCheck()).kind, "applied", "(the phone loads the tablet's expense by itself)");
    ok(has(h, "loaded"), "(it is there)");
    eq(await all(), before, "a load leaves it, and damaged ones, as they are");
    eq(phone.store.getState().recurring.length, 0, "…and none is shown");
    ok(!phone.store.getState().dirty, "…nothing is waiting to be sent for it");
    const count = files(h);
    const again = await openAgain(h.google, phone);
    eq(`${(await again.sync.startupCheck()).kind} ${again.store.getState().dirty}`, "up-to-date false", "…also after opening the app again");
    await again.sync.syncNow();
    eq(files(h), count, "…and a sync sends nothing");

    await phone.store.saveTransaction(h.expense("own", TODAY, 5, "Tea"));
    await sends(h, "merged");
    eq((await h.review(phone)).pulled, "merged", "(both changed something: a merge)");
    ok(has(h, "merged"), "(the tablet's expense is there)");
    eq(await all(), before, "a merge leaves them as they are");
    await phone.sync.undoMerge();
    ok(!has(h, "merged"), "(undone)");
    eq(await all(), before, "Undo merge does too");
    eq((await h.syncs(phone)).questions, "", "merged once more, nothing is asked");
    ok(!phone.store.getState().dirty, "…all is sent");
    eq((await h.syncs(h.tablet)).questions, "", "…and the tablet, which knows nothing of them, is asked nothing");
    eq(`${(await phone.sync.startupCheck()).kind} ${(await h.tablet.sync.startupCheck()).kind}`, "up-to-date up-to-date", "…nor does either have something to load then");

    const backup = await h.tablet.store.exportDocument();
    await phone.store.saveTransaction(h.expense("after", TODAY, 7, "Bus"));
    await (await reviewRestore(phone.store, backup)).restore();
    ok(!has(h, "after"), "(a backup is restored)");
    eq(await all(), before, "a restore leaves them as they are");
    ok(!(phone.store.getState().settings.deletions ?? []).some((d) => d.collection === "recurring"), "…and notes none as deleted");
  }
  {
    // Deleted on the tablet, with a later version there.
    const h = await Household.start();
    const { phone } = h;
    const AHEAD = "recurring:ahead";
    await puts(phone, later({ id: AHEAD }));
    await sends(h, "ahead", (doc) => deletes(doc, at(3 * 24 * 60), AHEAD));
    await phone.sync.startupCheck();
    ok(has(h, "ahead") && (await stored(phone, AHEAD)), "a deletion from a clock that is days ahead isn't believed, as in a merge");
    await puts(phone, later({ editedAt: at(-10) }));
    await sends(h, "older", (doc) => deletes(doc, at(-30)));
    await phone.sync.startupCheck();
    ok(has(h, "older") && (await stored(phone)), "changed after it was deleted there: it stays");
    await phone.store.saveTransaction(h.expense("own", TODAY, 5, "Tea"));
    await sends(h, "newer", (doc) => deletes(doc, at(-5)));
    const before = await stored(phone);
    await h.review(phone);
    ok(has(h, "newer"), "(merged)");
    eq(await stored(phone), undefined, "deleted there after its last change: it goes with the merge");
    await phone.sync.undoMerge();
    eq(await stored(phone), before, "…and Undo merge brings it back");
    await h.syncs(phone);
    eq(await stored(phone), undefined, "…until the next merge");
    await puts(phone, later());
    await sends(h, "loaded", (doc) => deletes(doc, at(-5)));
    eq(`${(await phone.sync.startupCheck()).kind} ${await stored(phone)}`, "applied undefined", "it goes with a load as well");
  }
  {
    // The tablet's snapshot has the same rule as this version can read it.
    const h = await Household.start();
    const { phone, tablet } = h;
    const month = { every: "month" };
    const shown = (): string => phone.store.getState().recurring.map((r) => r.every).join();
    await puts(phone, later({ editedAt: at(-10) }));
    const before = await stored(phone);
    const sendsRule = (id: string, editedAt: string): Promise<void> => sends(h, id, (doc) => ({ ...doc, schemaVersion: 5, data: { ...doc.data, recurring: [later({ ...month, editedAt })] } }) as unknown as SnapshotDoc);
    await sendsRule("older", at(-20));
    eq((await phone.sync.startupCheck()).kind, "applied", "(loaded)");
    eq(await stored(phone), before, "with an older change than the one here: the one here stays");
    ok(!phone.store.getState().dirty, "…and nothing is waiting to be sent");
    await sendsRule("newer", at(-5));
    await phone.sync.startupCheck();
    eq(`${has(h, "newer")} ${shown()}`, "true month", "with a newer one it takes its place, and is shown");
    await puts(phone, later({ editedAt: at(-1) }));
    const backup = { ...(await tablet.store.exportDocument()), schemaVersion: 5 } as SnapshotDoc;
    (backup.data as Record<string, unknown>).recurring = [later({ ...month, editedAt: at(-20) })];
    await phone.store.reloadIfChangedElsewhere();
    await (await reviewRestore(phone.store, backup)).restore();
    eq(shown(), "month", "a restored backup brings its own back, however old: the person picked it");
  }
}

section("[recurring sync] backups, and the format that they and the snapshots say");
{
  const h = await Household.start();
  const { phone } = h;
  const before = await phone.store.exportDocument();
  ok(!("recurring" in before.data), "without a rule the backup has no such list");
  eq(before.schemaVersion, 3, "…and the format it had");
  const forTheFolder = async (): Promise<string> => {
    const { schemaVersion, data } = await phone.store.exportForPublish();
    return `${schemaVersion} ${(data as Record<string, unknown[]>).recurring?.length}`;
  };
  eq(await forTheFolder(), "3 undefined", "…and so has the snapshot for the folder, so a device with version 1.3.0 can go on loading it");
  await phone.store.saveRecurring(sampleRule());
  const backup = await phone.store.exportDocument();
  eq(`${backup.schemaVersion} ${(backup.data as Record<string, unknown[]>).recurring?.length}`, "5 1", "with one it has it, and says 5");
  eq(await forTheFolder(), "5 1", "…as does the snapshot: version 1.3.0 knows formats up to 4, so this number makes it refuse both");
  await phone.store.deleteTransaction(`${NF}:${back(2)}`);
  await phone.store.reconcileAutopay(NEXT);
  await tick();
  const { diff, restore } = await reviewRestore(phone.store, backup);
  // The backup has the payment that was deleted, a rule without that answer, and not next month's payment.
  eq(`${diff.summary.added} ${diff.summary.removed} ${diff.summary.modified}`, "1 1 1", "the review counts the deleted payment back, next month's gone, the rule changed");
  await restore();
  eq(h.amounts(phone), "649 649 649", "restored: the three payments");
  eq(h.rule(phone).settled, undefined, "…and the rule as it was in the backup");
  ok(!(phone.store.getState().settings.deletions ?? []).some((d) => d.id === `${NF}:${NEXT}`), "next month's payment isn't noted as deleted");
  await phone.store.reconcileAutopay(NEXT);
  eq(h.amounts(phone), "649 649 649 649", "…so the next pass adds it again");
  // A backup without rules takes them away: it is what the person asked for.
  await (await reviewRestore(phone.store, before)).restore();
  eq(`${phone.store.getState().recurring.length} ${phone.store.getState().transactions.length} ${h.bank(phone)}`, "0 0 10000", "a backup from before the rule leaves none, and none of its payments");
  ok((phone.store.getState().settings.deletions ?? []).some((d) => d.collection === "recurring" && d.id === NF), "…and the other device's merge will suggest the same");
}
{
  // A rule that says nothing about its payments, or that has the id of something else, can't be stored.
  const { phone } = await Household.start();
  await phone.store.saveRecurring(sampleRule());
  const doc = await phone.store.exportDocument();
  const said = (more: object): string => {
    try {
      const { data } = readDocument({ ...doc, data: { ...doc.data, recurring: [{ ...sampleRule(), ...more }] } }, "backup");
      return `read ${data.recurring?.length}`;
    } catch (e) {
      return e instanceof UnusableFileError ? e.message : String(e);
    }
  };
  eq(said({}), "read 1", "(a sound one is read)");
  for (const [what, more] of Object.entries({ "without terms": { terms: undefined }, "with no term": { terms: [] }, "with a term that is none": { terms: [null] }, "with the id of the settings": { id: "app" } })) {
    eq(said(more), UNUSABLE.backup.records, `a rule ${what}: the file is refused`);
  }
}
{
  // A restore brings back a rule beside the other device that has it stopped since.
  const h = await Household.start();
  const { phone, tablet } = h;
  await phone.store.saveRecurring(sampleRule());
  const backup = await phone.store.exportDocument();
  await phone.store.stopRecurring(NF, TODAY);
  await h.syncs(phone);
  await h.syncs(tablet);
  await tick();
  await (await reviewRestore(phone.store, backup)).restore();
  await h.syncs(phone);
  await tablet.store.saveTransaction(h.expense("t1", TODAY, 100, "Lunch"));
  const preview = await h.preview(tablet);
  eq(preview.plan.conflicts.map((c) => `${c.collection}:${c.suggestion}`).join(), "recurring:theirs", "the other device starts on the restored one (BUG-155)");
}

section("[recurring sync] the rule itself: what is asked and what isn't");
{
  const rule = (over: Partial<RecurringRule>): RecurringRule => ({ ...sampleRule(), editedAt: "2026-01-01T00:00:00.000Z", ...over }) as RecurringRule;
  const plan = (a: RecurringRule, b: RecurringRule, txns: Transaction[] = []): ReturnType<typeof planMerge> => {
    const [l, r] = [{ recurring: [a] as never[], transactions: txns as never[] }, { recurring: [b] as never[], transactions: [] }];
    return planMerge(l, r, { align: alignFor(l, r), here: deletionsFor([], r), there: [] });
  };
  const kept = (p: ReturnType<typeof planMerge>): string => JSON.stringify((applyChoices(p, {}).recurring![0] as unknown as RecurringRule).settled);
  const later = { editedAt: "2026-01-02T00:00:00.000Z" };
  const p1 = plan(rule({ settled: { "2026-01-05": "x" } }), rule({ settled: { "2026-02-05": "" }, ...later }));
  eq(`${p1.conflicts.length} ${kept(p1)}`, '0 {"2026-01-05":"x","2026-02-05":""}', "different answers for different days: both, and no question");
  const p2 = plan(rule({ settled: { "2026-01-05": "x" }, name: "A" }), rule({ settled: { "2026-01-05": "" }, name: "B", ...later }));
  eq(`${p2.conflicts.map((c) => c.differences.map((f) => f.field)).join()} ${kept(p2)}`, 'name {"2026-01-05":""}', "deleted wins, whichever name is kept, and only the name is asked about");
  const p3 = plan(rule({ settled: { "2026-01-05": "x" } }), rule({ settled: { "2026-01-05": "a" }, ...later }), [{ id: "x" } as Transaction]);
  eq(kept(p3), '{"2026-01-05":"x"}', "of two entries the one that is there");
  ok(editTime(applyChoices(p1, {}).recurring![0]!) === Date.parse(later.editedAt), "(the later edit's time stays)");
}

section("[recurring sync] a second tab that is behind");
{
  const adapter = createMemoryStorage(SCHEMA);
  const one = await createPortfolioStore(adapter);
  await one.savePerson({ id: "p1", name: "Asha" });
  await one.saveAccount({ id: "BANK", name: "HDFC", type: "bank", currency: "INR", personId: "p1", openingBalance: 10000, openingBalanceDate: back(12) });
  await one.saveRecurring(sampleRule());
  const two = await createPortfolioStore(adapter);
  const r = one.getState().recurring[0]!;
  await one.saveRecurring({ ...r, terms: [{ ...r.terms[0]!, amount: 700 }] }, r);
  await two.reconcileAutopay(NEXT);
  const again = await createPortfolioStore(adapter);
  eq(again.getState().transactions.map((t) => t.amount).join(" "), "700 700 700 700", "its pass goes by the price that the other tab saved, and puts none of the old one back");
  eq(planRecurring(again.getState().recurring, again.getState().accounts, again.getState().transactions, NEXT, again.getState()).toAlign.length, 0, "…nothing left to bring up to date");
}

section("[recurring sync] a payment that a person keeps is theirs, whatever a file said of it");
{
  // Netflix's payment of last month was in the bank's file too, was deleted on the tablet, and the phone's person
  // keeps it. When that import is undone, the entry goes on by itself no more: a new price or the end of the rule doesn't
  // change it, and a third device that knows of the deletion doesn't take it away.
  const h = await Household.start();
  const { phone } = h;
  await phone.store.saveRecurring(sampleRule());
  const { recurringIn, remembered } = await import("../src/features/portfolio/state/store");
  const rule = h.rule(phone);
  const own = h.txn(phone, `${NF}:${back(1)}`)!;
  const row = `imptxn:BANK:${back(1)}|expense|649|||NETFLIX#0`;
  const later = new Date(Date.now() + 1000).toISOString();
  const doc = (list: Transaction[], rules: RecurringRule[] = [rule]): Record<string, never[]> => ({ transactions: list, recurring: rules }) as unknown as Record<string, never[]>;
  const follows = (t: Transaction): boolean => isUntouched({ ...t, importedAs: undefined });
  const cases: [string, Transaction][] = [["as the app added it", own], ["with the row of a file", { ...own, importedAs: [row] }], ["with a time that can't be read", { ...own, updatedAt: "yesterday", importedAs: [row] }], ["without a time", { ...own, updatedAt: "", author: undefined }]];
  for (const [what, t] of cases) {
    const there = [{ collection: "transactions", id: t.id, at: later, rows: [row] }];
    const plan = planMerge(doc([t]), doc([]), { here: [], there, remembers: remembered, ...recurringIn(doc([t]), doc([]), there) });
    const kept = (applyChoices(plan, {}, { [`transactions:${t.id}`]: "keep" }).transactions as unknown as Transaction[]).find((x) => x.id === t.id)!;
    eq(`${plan.deletions[0]!.suggestion} ${kept.updatedAt > later} ${follows(kept)}`, "delete true false", `${what}: kept by a merge, it is the person's`);
    // The same when this device had deleted it, and a snapshot is loaded that has it.
    const file = await phone.store.exportDocument();
    file.data.transactions = file.data.transactions.map((x) => (x.id === t.id ? structuredClone(t) : x));
    await phone.store.deleteTransaction(t.id);
    await phone.store.applyDocument(file, {});
    eq(`${h.txn(phone, t.id)!.amount} ${follows(h.txn(phone, t.id)!)}`, "649 false", `${what}: the same when it comes back with a snapshot`);
  }
  // Added by a device whose clock is a few minutes ahead: the time has to change, as it is all that tells.
  const ahead = new Date(Date.now() + 120_000).toISOString();
  const early = { ...own, updatedAt: ahead, author: `app ${ahead}` };
  const there = [{ collection: "transactions", id: own.id, at: back(0) }];
  const byClock = planMerge(doc([early]), doc([]), { here: [], there, remembers: remembered, ...recurringIn(doc([early]), doc([]), there) });
  const wanted = (applyChoices(byClock, {}, { [`transactions:${own.id}`]: "keep" }).transactions as unknown as Transaction[])[0]!;
  eq(`${byClock.deletions.map((d) => d.suggestion).join()} ${wanted.updatedAt > ahead} ${follows(wanted)}`, "delete true false", "added by a device whose clock is ahead: the same");
  // Both went with the rule, and this device recorded the payment after that. A person keeps the rule: the payment
  // comes back with it, goes on with it, and has the time that it had.
  const gone = [rule, own].map((r) => ({ collection: r === rule ? "recurring" : "transactions", id: r.id, at: `${back(1)}T10:00:00.000Z` }));
  const old = { ...rule, editedAt: `${back(2)}T10:00:00.000Z` };
  const plan = planMerge(doc([own], [old]), doc([], []), { here: [], there: gone, partOf: recordWhole, remembers: remembered, ...recurringIn(doc([own], [old]), doc([], []), gone) });
  const back1 = applyChoices(plan, {}, { [`recurring:${rule.id}`]: "keep" }).transactions as unknown as Transaction[];
  eq(`${plan.deletions.map((d) => d.suggestion).join()} ${JSON.stringify(back1) === JSON.stringify([own])}`, "delete,delete true", "one that comes back with its rule stays the app's, as it was");
}

section("[recurring sync] a payment that a person corrected and then deleted doesn't come back with another device's copy");
{
  // Each device adds the next payment. On the phone it is corrected to 700, sent, and then deleted. The tablet hears of
  // the correction first, and of the deletion later. Its own copy was written after the deletion, but nobody asked for it.
  for (const how of ["the tablet adds its own later", "the tablet's price changes later"] as const) {
    const h = await Household.start();
    const { phone, tablet } = h;
    await phone.store.saveRecurring(sampleRule());
    await h.syncs(phone);
    await h.syncs(tablet);
    const id = `${NF}:${NEXT}`;
    if (how !== "the tablet adds its own later") {
      await phone.store.reconcileAutopay(NEXT);
      await h.syncs(phone);
      await h.syncs(tablet);
    }
    await phone.store.reconcileAutopay(NEXT);
    await tick();
    await phone.store.saveTransaction({ ...h.txn(phone, id)!, amount: 700 });
    await h.syncs(phone);
    await tick();
    await phone.store.deleteTransaction(id);
    await tick();
    if (how !== "the tablet adds its own later") {
      const r = h.rule(tablet);
      await tablet.store.saveRecurring({ ...r, terms: [...r.terms, { ...r.terms[0]!, from: addDaysIso(TODAY, 1), amount: 699 }] }, r);
    }
    await tablet.store.reconcileAutopay(NEXT);
    await tick();
    eq(h.txn(tablet, id)!.updatedAt > phone.store.getState().settings.deletions!.find((d) => d.id === id)!.at, true, `(${how}: after the deletion on the phone)`);
    await h.syncs(tablet);
    eq(h.txn(tablet, id)?.amount, 700, "the tablet has the correction");
    for (const d of [phone, tablet, phone, tablet]) await h.syncs(d);
    eq([phone, tablet].map((d) => h.amounts(d)).join(), "649 649 649,649 649 649", "…and once it hears of the deletion, that holds on both");
  }
  // It is what the other device's copy was that counts: only the corrected one has the row of a file.
  const h = await Household.start();
  await h.phone.store.saveRecurring(sampleRule());
  const { recurringIn } = await import("../src/features/portfolio/state/store");
  const [rule, own] = [h.rule(h.phone), h.txn(h.phone, `${NF}:${back(1)}`)!];
  const at = (hour: string): string => `${back(0)}T${hour}:00:00.000Z`;
  const corrected = { ...own, amount: 700, updatedAt: at("01"), author: "me", importedAs: ["imptxn:row"] };
  const added = { ...own, updatedAt: at("02"), author: `app ${at("02")}` };
  const merged = (mine: Transaction, theirs: Transaction): string => {
    const [a, b] = [mine, theirs].map((t) => ({ transactions: [t], recurring: [rule] }) as unknown as Record<string, never[]>) as [Record<string, never[]>, Record<string, never[]>];
    const t = planMerge(a, b, { now: at("03"), ...recurringIn(a, b, []), align: alignFor(a, b) }).merged.transactions![0] as unknown as Transaction;
    return `${t.amount} ${t.updatedAt}`;
  };
  eq([merged(corrected, added), merged(added, corrected)].join(), Array(2).fill(`700 ${at("01")}`).join(), "the correction keeps its time beside one that only the app wrote");
  const named = { ...added, importedAs: ["imptxn:row"] };
  eq([merged(corrected, named), merged(named, corrected)].join(), Array(2).fill(`700 ${at("02").replace(".000Z", ".001Z")}`).join(), "beside one that a file has too it gets the later time, as that one counts for more than a deletion before it");
}

done();
