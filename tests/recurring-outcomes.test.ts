// What becomes of one recurring payment, whatever happened to it and to the entry that may be the same one: typed,
// from a file, called the same or another, changed, deleted, undone, restored, or gone in an older version of the
// app. Each line below is one story with its end worked out by hand, and each is told five times: on one device;
// on two that sync after each step; the same while the other one has work of its own, so that they are merged; with
// the answers given on the other one; and with the other one offline until the end.
//
// 10,000 in the bank. Netflix, 649 on the 5th of each month from Jan 5, 2027. It is Jan 10.
//   npx tsx tests/recurring-outcomes.test.ts            all of them
//   npx tsx tests/recurring-outcomes.test.ts "yes, undo"     those with these words

import { answers, Book, goTo, group, later, ruleOf, type Row } from "./_book";
import type { Device } from "./_fake-google";
import { done, eq, section } from "./_harness";
import { Household } from "./_recurring"; // after _book: its days follow the clock that one sets
import type { SnapshotDoc, Transaction } from "../src/features/portfolio/model/types";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { reviewRestore } from "../src/features/portfolio/ui/restore-review";

// The password's key is derived with one round here, as each story has two devices of its own.
const { subtle } = globalThis.crypto;
const derive = subtle.deriveKey.bind(subtle) as (...a: unknown[]) => Promise<CryptoKey>;
Object.defineProperty(subtle, "deriveKey", { value: (how: { name: string }, ...rest: unknown[]) => derive(how.name === "PBKDF2" ? { ...how, iterations: 1 } : how, ...rest) });

const RULE = { ...ruleOf("Netflix", 649, "2027-01-05"), terms: [{ from: "2027-01-05", amount: 649, accountId: "BANK", personId: "p1" }] };
const DUE = "2027-01-05";
const OWN = `${RULE.id}:${DUE}`;
const CARD: Row = ["2027-01-06", "CARD 4711", -649];
const SHOP: Row = ["2027-01-03", "SHOP", -100];
const NAMED: Row = ["2027-01-06", "NETFLIX.COM", -649];

/** What a person does, on the phone unless it says so. Each word is a step of the stories below. */
const STEPS: Record<string, (s: Story, d: Device) => Promise<unknown>> = {
  rule: (_, d) => d.store.saveRecurring(RULE),
  "second rule": (_, d) => d.store.saveRecurring({ ...RULE, id: "recurring:gym", name: "Gym", start: "2027-01-07" }),
  day: async (s) => s.goes("2027-01-10"),
  february: async (s) => s.goes("2027-02-08"), // an import can be undone for 30 days
  "700 from January": (s, d) => s.costs(d, [{ ...RULE.terms[0]!, amount: 700 }]),
  "700 from February": (s, d) => s.costs(d, [...RULE.terms, { ...RULE.terms[0]!, from: "2027-02-05", amount: 700 }]),
  "stopped after January": (_, d) => d.store.stopRecurring(RULE.id, "2027-01-10"),
  "stopped before January": (_, d) => d.store.stopRecurring(RULE.id, "2027-01-04"),
  typed: (s, d) => d.store.saveTransaction(s.expense("typed", "2027-01-06", 649, "Films")),
  row: (s, d) => s.imports(d, [CARD]),
  rows: (s, d) => s.imports(d, [SHOP, CARD]),
  "row of 700": (s, d) => s.imports(d, [["2027-01-06", "NETFLIX.COM", -700]]),
  "rows of 700": (s, d) => s.imports(d, [SHOP, ["2027-01-06", "NETFLIX.COM", -700]]),
  "row, the same": (s, d) => s.imports(d, [SHOP, CARD], "same"),
  "its row": (s, d) => s.imports(d, [SHOP, NAMED], "same"),
  // The same file with a row more, 1. What is here already isn't asked about, and doesn't come in again.
  "file again": (s, d) => s.imports(d, [SHOP, NAMED, ["2027-01-09", "TEA", -1]]),
  "file again there": (s, d) => s.imports(s.way === "one device" ? d : s.tablet, [SHOP, NAMED, ["2027-01-09", "TEA", -1]], s.way === "the other was offline" ? "same" : "different"), // offline it knows of nothing
  yes: (s, d) => s.answers(d, "yes"),
  no: (s, d) => s.answers(d, "no"),
  "new note": (s, d) => d.store.saveTransaction({ ...s.entry(d, OWN), note: "Netflix for two" }),
  "corrected to 700": (s, d) => d.store.saveTransaction({ ...s.entry(d, OWN), amount: 700 }),
  "delete the payment": (_, d) => d.store.deleteTransaction(OWN),
  "the other is 700": (s, d) => d.store.saveTransaction({ ...s.entry(d, s.other(d)), amount: 700 }),
  "delete the other": (s, d) => d.store.deleteTransaction(s.other(d)),
  undo: (s, d) => d.store.undoImportBatch(s.batch),
  backup: async (s, d) => (s.backup = await d.store.exportDocument()),
  restore: async (s, d) => (await reviewRestore(d.store, s.backup!)).restore(),
};
/** What version 1.3.0 does in the same browser: the entry goes, and is listed as deleted by hand. The rule isn't told. */
const OLD: Record<string, (s: Story, d: Device) => string> = {
  "1.3.0 deletes the payment": () => OWN,
  "1.3.0 deletes the other": (s, d) => s.other(d),
};

type Way = "one device" | "two, in step" | "two, merged" | "answered on the other" | "the other was offline";
class Story {
  day = "2026-12-20";
  batch = "";
  backup?: SnapshotDoc;
  works = 0;
  constructor(readonly h: Household, public phone: Device, readonly tablet: Device, readonly way: Way) {}

  expense = (id: string, date: string, amount: number, note: string): Transaction => this.h.expense(id, date, amount, note);
  entry = (d: Device, id: string): Transaction => this.h.txn(d, id)!;
  book = (d: Device): Book => new Book(d.store, this.day);
  /** The entry beside the payment. */
  other = (d: Device): string => d.store.getState().transactions.find((t) => t.id !== OWN && t.amount >= 649)!.id;
  looks = (d: Device): Promise<void> => this.book(d).look();
  goes(day: string): void {
    goTo(day);
    this.day = day;
  }
  costs = (d: Device, terms: typeof RULE.terms): Promise<void> => d.store.saveRecurring({ ...this.h.rule(d, RULE.id), terms }, this.h.rule(d, RULE.id));

  async imports(d: Device, rows: Row[], same: "same" | "different" = "different"): Promise<void> {
    // Brought in without an answer about the payment, as in a file that came first, or on the other device.
    const b = this.book(d);
    const plan = b.plan(rows, "BANK");
    const { batch } = await d.store.applyTransactionImport(
      same === "same" ? (await import("../src/features/portfolio/domain/import/review")).reviewedPlan(plan, answers({ same: group("same") })) : { ...plan, transactions: plan.transactions },
      { label: "bank.csv" },
    );
    this.batch = batch!.id;
  }
  async answers(d: Device, how: "yes" | "no"): Promise<void> {
    const { asks: [ask], strays: [stray] } = this.book(d).recurring();
    if (ask) return d.store.answerRecurring(ask.rule.id, ask.due, how === "yes" ? { same: ask.alike.id } : "add");
    if (!stray) throw new Error("nothing is asked");
    return d.store.answerRecurringStray(stray.entry.id, how === "yes" ? "delete" : "keep", stray.other?.id);
  }
  /** Each syncs and looks, more often than it takes. */
  async syncs(): Promise<void> {
    if (this.way === "two, merged" || this.way === "the other was offline") await this.tablet.store.saveTransaction(this.expense(`work ${++this.works}`, "2027-01-02", 1, "Work"));
    for (let i = 0; i < 3; i++) for (const d of [this.phone, this.tablet]) {
      later();
      await this.h.syncs(d);
      await this.looks(d);
    }
  }
  async tell(steps: string): Promise<void> {
    const { way } = this;
    const list = steps.split(", then ");
    let started = 0;
    for (const word of list) {
      later();
      const d = way === "answered on the other" && ["yes", "no"].includes(word) ? this.tablet : this.phone;
      const old = OLD[word]?.(this, d);
      if (old) {
        const row = (await d.database.collection("settings").getAll())[0] as unknown as { id: string; deletions?: unknown[] };
        await d.database.batch([
          { collection: "transactions", op: "delete", id: old },
          { collection: "settings", op: "put", value: { ...row, deletions: [...(row.deletions ?? []), { collection: "transactions", id: old, at: new Date().toISOString() }] } as never },
        ]);
        this.phone = { ...d, store: await createPortfolioStore(d.database) };
      } else await STEPS[word]!(this, d);
      if (["rule", "day"].includes(word)) started++;
      await this.looks(this.phone);
      if (way === "one device") continue;
      if (way !== "the other was offline" || started < 2 || word === "day") await this.syncs();
    }
    if (way === "the other was offline") await this.syncs();
  }
  /** The bank without the other device's own work, and what is asked. */
  ends = (d: Device): string => `${this.h.bank(d) + d.store.getState().transactions.filter((t) => t.note === "Work").length} ${this.book(d).asks()}`.trim();
}

const WAYS: Way[] = ["one device", "two, in step", "two, merged", "answered on the other", "the other was offline"];
const BOTH = `stray Netflix ${DUE} alike`;
const TABLE: [group: string, rows: [steps: string, end: string, why: string][]][] = [
  ["nothing beside it", [
    ["rule, then day", "9351", "10,000 - 649"],
    ["rule, then day, then new note", "9351", "changed, and there"],
    ["rule, then day, then delete the payment", "10000", "a person deleted it"],
    ["rule, then day, then new note, then delete the payment", "10000", "…also once it was changed"],
    ["rule, then day, then 1.3.0 deletes the payment", "10000", "…also with a version that doesn't tell the rule"],
  ]],
  ["both are there, and nobody has answered", [
    ["rule, then day, then typed", `8702 ${BOTH}`, "10,000 - 2 x 649, asked"],
    ["rule, then day, then new note, then typed", `8702 ${BOTH}`, "asked of one that a person changed too"],
    ["rule, then day, then typed, then new note", `8702 ${BOTH}`, "a change of the payment is no answer"],
    ["rule, then day, then row of 700, then corrected to 700", `8600 ${BOTH}`, "nor is its correction to the bank's amount: 10,000 - 2 x 700"],
    ["rule, then day, then corrected to 700, then row of 700", `8600 ${BOTH}`, "the other way round"],
    ["day, then typed, then rule", `9351 ask Netflix ${DUE}`, "the entry came first: asked before the payment is added"],
  ]],
  ["Yes, the same: the other one is the payment", [
    ["rule, then day, then typed, then yes", "9351", "one payment"],
    ["rule, then day, then new note, then typed, then yes", "9351", "…also when the one that went had been changed"],
    ["rule, then day, then row of 700, then corrected to 700, then yes", "9300", "10,000 - 700"],
    ["day, then typed, then rule, then yes", "9351", "asked first"],
    ["rule, then day, then typed, then yes, then delete the other", "10000", "a person deletes that one: the payment is deleted"],
    ["day, then rows, then rule, then yes, then delete the other", "9900", "…of a file with another row of 100"],
    ["rule, then day, then typed, then yes, then 1.3.0 deletes the other", "10000", "…with a version that doesn't tell the rule"],
  ]],
  ["No, keep both", [
    ["rule, then day, then typed, then no", "8702", "two payments, and not asked again"],
    ["rule, then day, then new note, then typed, then no", "8702", "…of one that was changed"],
    ["day, then typed, then rule, then no", "8702", "…asked first"],
    ["rule, then day, then typed, then no, then delete the payment", "9351", "the other one stays"],
    ["rule, then day, then typed, then no, then 1.3.0 deletes the payment", "9351", "…with a version that doesn't tell the rule"],
    ["rule, then day, then typed, then no, then delete the other", "9351", "the payment stays"],
  ]],
  ["a file has the payment, and another entry can be it too", [
    ["rule, then day, then typed, then its row", `8602 ${BOTH}`, "asked before the file, and after it: 10,000 - 100 - 2 x 649"],
    ["rule, then day, then its row, then typed", `8602 ${BOTH}`, "…typed after it"],
    ["rule, then day, then typed, then its row, then yes", "9251", "one payment: 10,000 - 100 - 649"],
    ["rule, then day, then typed, then its row, then yes, then file again", "9250", "…which the bank's row is, also in the next file"],
    ["rule, then day, then its row, then typed, then yes, then file again there", "9250", "…on the other device too"],
    ["rule, then day, then typed, then its row, then no, then file again", "8601", "two payments, and not asked again"],
    ["rule, then day, then typed, then its row, then undo", `8702 ${BOTH}`, "undone: asked as before"],
    ["rule, then day, then typed, then its row, then yes, then undo", "9351", "undone after Yes: that stays. 10,000 - 649"],
    ["rule, then day, then typed, then its row, then yes, then undo, then its row", "9251", "…and the file once more"],
    ["rule, then day, then typed, then its row, then no, then undo", "8702", "undone after No"],
    ["rule, then day, then typed, then its row, then yes, then delete the other", "9900", "a person deletes that one: the payment is deleted"],
    ["rule, then day, then typed, then its row, then yes, then delete the other, then file again", "9899", "…and its row doesn't come back"],
    ["rule, then day, then typed, then its row, then yes, then 1.3.0 deletes the other", "9900", "…with a version that doesn't tell the rule"],
    ["rule, then backup, then day, then typed, then its row, then yes, then restore", "9351", "a backup from before all of it: due again"],
    ["rule, then backup, then day, then typed, then its row, then yes, then restore, then its row", "9251", "…and the file once more"],
    ["rule, then day, then typed, then backup, then its row, then yes, then restore", `8702 ${BOTH}`, "from before the file: asked again"],
    ["rule, then day, then typed, then its row, then backup, then yes, then restore", `8602 ${BOTH}`, "from after it: asked again"],
    ["rule, then day, then typed, then its row, then backup, then yes, then restore, then file again", `8601 ${BOTH}`, "…and the file has nothing new but its last row"],
    ["rule, then day, then typed, then its row, then yes, then backup, then delete the other, then restore, then file again", "9250", "from after Yes"],
  ]],
  ["the month goes on", [
    ["rule, then day, then typed, then yes, then february", "8702", "the next one is due: 10,000 - 2 x 649"],
    ["rule, then day, then typed, then no, then february", "8053", "…after No: 10,000 - 3 x 649"],
    ["rule, then day, then typed, then february, then yes", "8702", "answered a month later"],
    ["rule, then day, then rows, then yes, then february, then undo", "8702", "undone a month later: both months are due"],
    ["rule, then day, then typed, then yes, then the other is 700", "9300", "the other one, which is the payment, is changed: 10,000 - 700"],
    ["rule, then day, then typed, then yes, then the other is 700, then delete the other", "10000", "…and deleted"],
  ]],
  ["the rule changes, and nobody has answered", [
    ["rule, then day, then typed, then 700 from February", `8702 ${BOTH}`, "January's payment is as before, and so is the question"],
    ["rule, then day, then typed, then 700 from February, then yes, then february", "8651", "10,000 - 649 - 700"],
    ["rule, then day, then row of 700, then 700 from January", `8600 ${BOTH}`, "the payment gets the bank's amount: 10,000 - 2 x 700"],
    ["rule, then day, then row of 700, then 700 from January, then yes", "9300", "10,000 - 700"],
    ["rule, then day, then typed, then stopped after January", `8702 ${BOTH}`, "January's payment was due before it stopped"],
    ["rule, then day, then typed, then stopped after January, then yes, then february", "9351", "one payment, and no more"],
    ["rule, then day, then typed, then stopped before January", `8702 stray Netflix ${DUE} stopped`, "not due any more: the app asks whether its own one goes"],
    ["rule, then day, then typed, then stopped before January, then yes", "9351", "…Yes: the typed one stays"],
  ]],
  ["two rules of one amount, on January 5 and 7, and one entry on the 6th", [
    ["rule, then second rule, then day, then typed", `8053 ${BOTH}`, "asked about the one that was due: 10,000 - 3 x 649"],
    ["rule, then second rule, then day, then typed, then yes", "8702", "the entry is that one, and the other rule has its own"],
    ["rule, then second rule, then day, then typed, then no", "8053 stray Gym 2027-01-07 alike", "not that one: then asked about the other"],
    ["rule, then second rule, then day, then typed, then no, then yes", "8702", "…which it is"],
    ["rule, then second rule, then day, then typed, then no, then no", "8053", "…nor that: three payments"],
  ]],
  ["the import of the other one is undone", [
    ["rule, then day, then row, then undo", "9351", "never answered: the payment is there"],
    ["rule, then day, then rows, then undo", "9351", "…a file of two rows"],
    ["rule, then day, then row, then yes, then undo", "9351", "the payment is due again: nobody deleted it"],
    ["rule, then day, then rows, then yes, then undo", "9351", "…a file of two rows"],
    ["rule, then day, then new note, then rows, then yes, then undo", "9351", "…and the payment had been changed"],
    ["day, then row, then rule, then yes, then undo", "9351", "…asked first"],
    ["day, then rows, then rule, then yes, then undo", "9351", "…asked first, a file of two rows"],
    ["rule, then day, then row of 700, then yes, then undo", "9351", "…of another amount"],
    ["rule, then day, then rows of 700, then yes, then undo", "9351", "…of another amount, a file of two rows"],
    ["rule, then day, then row, then no, then undo", "9351", "said to be another one: the payment stays"],
    ["rule, then day, then rows, then no, then undo", "9351", "…a file of two rows"],
    ["day, then rows, then rule, then no, then undo", "9351", "…asked first"],
    ["rule, then day, then rows, then no, then delete the payment, then undo", "10000", "deleted by a person, and it stays so"],
    ["rule, then day, then row, the same, then undo", "9351", "said in the review of the file"],
    ["rule, then day, then row, the same, then undo, then typed", `8702 ${BOTH}`, "…which says nothing any more: asked about another one"],
    ["rule, then day, then rows, then yes, then undo, then delete the payment", "10000", "there again, and then deleted by a person"],
    ["rule, then day, then rows, then yes, then undo, then 1.3.0 deletes the payment", "10000", "…with a version that doesn't tell the rule"],
    ["rule, then day, then rows, then yes, then undo, then rows", `8602 stray Netflix ${DUE} same`, "the file once more: both are there, and what was said counts. 9,900 - 2 x 649"],
    ["rule, then day, then rows, then yes, then undo, then rows, then yes, then undo", "9351", "…and all of it once more"],
    ["rule, then day, then rows, then yes, then undo, then typed", `8702 ${BOTH}`, "nothing is said of the payment any more: asked again"],
  ]],
  ["a backup is restored", [
    ["rule, then backup, then day, then restore", "9351", "from before the payment: due again"],
    ["rule, then backup, then day, then typed, then restore", "9351", "…and the other one goes"],
    ["rule, then backup, then day, then typed, then yes, then restore", "9351", "the payment had gone for the other one, which goes now"],
    ["rule, then backup, then day, then rows of 700, then yes, then restore", "9351", "…a file of two rows"],
    ["rule, then backup, then day, then typed, then no, then restore", "9351", "…after No"],
    ["rule, then backup, then day, then delete the payment, then restore", "10000", "a person had deleted it"],
    ["rule, then backup, then day, then typed, then yes, then delete the other, then restore", "10000", "…as the other one, after Yes"],
    ["rule, then day, then backup, then typed, then yes, then restore", "9351", "from when only the payment was there"],
    ["rule, then day, then typed, then backup, then yes, then restore", `8702 ${BOTH}`, "from when both were there: asked again"],
    ["rule, then day, then typed, then yes, then backup, then delete the other, then restore", "9351", "from after Yes"],
    ["rule, then day, then backup, then delete the payment, then restore", "9351", "the payment is in the backup"],
  ]],
];

const only = process.argv[2];
for (const [title, rows] of TABLE) {
  section(`[outcomes] ${title}`);
  for (const [steps, end, why] of rows) {
    if (only && !steps.includes(only)) continue;
    const ends: string[] = [];
    for (const way of WAYS) {
      if (way !== "one device" && steps.includes("1.3.0")) continue; // it refuses a folder with rules
      goTo("2026-12-20");
      const h = await Household.start();
      const s = new Story(h, h.phone, h.tablet, way);
      const got = await s.tell(steps).then(
        () => (way === "one device" ? [s.ends(s.phone)] : [s.ends(s.phone), s.ends(s.tablet), h.differences()]),
        (e: Error) => [e.message],
      );
      const wanted = way === "one device" ? [end] : [end, end, ""];
      if (got.join() !== wanted.join()) ends.push(`${way}: ${got.join(" / ")}`);
    }
    eq(ends.join("; "), "", `${steps.replaceAll(", then ", ", ")}: ${end.replace(/ .*/, "")}. ${why}`);
  }
}

section("[outcomes] a backup from before the answer, and what another device still knows");
for (const [steps, end, inStep, merged, why] of [
  ["rule, then day, then typed, then backup, then no, then restore", `8702 ${BOTH}`, `8702 ${BOTH}`, "8702", "both were there: asked again, but not when another device that is merged knows the answer"],
  ["day, then typed, then rule, then backup, then no, then restore", `9351 ask Netflix ${DUE}`, "8702", "8702", "asked first, and the backup has no payment yet: asked again, but the other device still has both, with that answer"],
  ["day, then typed, then backup, then rule, then no, then restore", "9351", "9351", "9351", "from before the rule: that one goes, with its payment"],
  ["rule, then backup, then day, then typed, then no, then delete the other, then restore", "9351", "9351", "9351", "from before both: the payment is due"],
  ["rule, then day, then backup, then delete the payment, then restore, then typed", `8702 ${BOTH}`, `8702 ${BOTH}`, `8702 ${BOTH}`, "deleted, and there again: asked"],
  ["rule, then day, then typed, then no, then backup, then delete the payment, then restore", "8702", "8702", `8702 ${BOTH}`, "from after No: not asked again, but when another device that is merged knows of the deletion, which came after No"],
] as const) {
  for (const way of WAYS.slice(0, 4)) {
    goTo("2026-12-20");
    const h = await Household.start();
    const s = new Story(h, h.phone, h.tablet, way);
    await s.tell(steps);
    const devices = [s.phone, ...(way === "one device" ? [] : [s.tablet])];
    const wanted = way === "one device" ? end : way === "two, merged" ? merged : inStep;
    eq(devices.map(s.ends).join(" / "), devices.map(() => wanted).join(" / "), `${way}, ${why}`);
  }
}

section("[outcomes] a restore takes a rule and its payment out, and only the rule comes back");
{
  // The other device goes back to before both, and the phone has set an end since, so the rule comes back. The typed
  // entry that was the payment doesn't. Nobody deleted that one by itself, so the payment is due again.
  goTo("2026-12-20");
  const h = await Household.start();
  const s = new Story(h, h.phone, h.tablet, "two, in step");
  await s.tell("backup, then rule, then day, then typed, then yes");
  eq(s.ends(h.tablet), "9351", "(10,000 - 649)");
  later();
  await STEPS.restore!(s, h.tablet);
  later();
  await h.phone.store.saveRecurring({ ...h.rule(h.phone, RULE.id), end: "2027-12-05" }, h.rule(h.phone, RULE.id));
  await s.syncs();
  eq([s.ends(h.phone), s.ends(h.tablet), h.differences()].join(" / "), "9351 / 9351 / ", "due again on both");
}

section("[outcomes] both devices import the file, before they sync");
{
  /** Each one's own steps, and then those after the sync. */
  const both = async (phone: string, tablet: string, after = ""): Promise<string> => {
    goTo("2026-12-20");
    const h = await Household.start();
    const s = new Story(h, h.phone, h.tablet, "two, in step");
    await s.tell("rule, then day");
    for (const [d, words] of [[s.phone, phone], [s.tablet, tablet]] as const) for (const word of words.split(", then ")) {
      later();
      await STEPS[word]!(s, d);
      await s.looks(d);
    }
    await s.syncs();
    if (after) await s.tell(after);
    return [s.ends(s.phone), s.ends(s.tablet), h.differences()].join(" / ");
  };
  const each = (end: string): string => `${end} / ${end} / `;
  // 10,000 - 100 = 9,900 with the row of the shop, which is one entry on both.
  eq(await both("rows", "rows"), each(`8602 ${BOTH}`), "nobody has answered: asked. 9,900 - 2 x 649");
  eq(await both("rows", "rows", "yes"), each("9251"), "…and Yes: 9,900 - 649");
  eq(await both("rows, then yes", "rows"), each("9251"), "Yes on one of them");
  eq(await both("rows, then yes", "rows, then yes"), each("9251"), "Yes on both");
  eq(await both("rows, then no", "rows"), each("8602"), "No on one of them");
  eq(await both("rows, then yes", "rows, then no"), each("9251"), "Yes on one and No on the other");
  eq(await both("rows, then no", "rows, then yes"), each("9251"), "…the other way round");
  eq(await both("row, the same", "rows"), each(`8602 ${BOTH}`), "one said so in the review, and the other has the row as an entry: asked");
  eq(await both("row, the same", "rows", "yes"), each("9251"), "…and Yes");
  eq(await both("row, the same", "rows", "no"), each("8602"), "…and No");
  eq(await both("row, the same", "row, the same"), each("9251"), "both said so in the review");
  eq(await both("rows, then undo", "rows"), each(`8602 ${BOTH}`), "undone on one, the other's import stays: asked");
  eq(await both("rows, then undo", "rows", "yes"), each("9251"), "…and Yes");
  eq(await both("rows, then yes, then undo", "rows, then yes"), each("9251"), "both said Yes, and one undoes: the other's word and entry stay");
  eq(await both("rows, then yes", "rows, then undo"), each("9251"), "undone on the other before anybody heard of its import: the same");
  eq(await both("rows, then yes", "rows, then no, then undo"), each("9251"), "…also after No there");
  // The app's one has the row, and a person typed the payment as well.
  eq(await both("its row", "typed"), each(`8602 ${BOTH}`), "the file on one, and typed on the other: asked. 9,900 - 2 x 649");
  eq(await both("its row", "typed", "yes, then file again there"), each("9250"), "…and Yes, and the file on the other one as well");
  eq(await both("its row", "typed, then yes"), each(`8602 stray Netflix ${DUE} same`), "Yes where nobody knew of the file: both are there, and it is asked");
  eq(await both("its row", "typed, then yes", "yes, then file again there"), each("9250"), "…and Yes");
  eq(await both("its row", "typed, then no"), each("8602"), "No there");
  eq(await both("its row, then typed, then yes", "its row"), each("9251"), "both have the file, and Yes on one");
  eq(await both("its row, then typed, then yes", "its row", "file again there"), each("9250"), "…and the file once more");
  eq(await both("its row, then typed, then yes", "its row, then undo", "file again there"), each("9250"), "…undone on the other one before");
}

section("[outcomes] both know of the import, and then each does something else before they sync");
for (const [first, second] of [["phone", "tablet"], ["tablet", "phone"]] as const) {
  /** The phone imported the file, so only there can it be undone. */
  const apart = async (phone: string, tablet: string, before = "rule, then day, then rows", after = ""): Promise<string> => {
    goTo("2026-12-20");
    const h = await Household.start();
    const s = new Story(h, h.phone, h.tablet, "two, in step");
    await s.tell(before);
    for (const name of [first, second]) for (const word of (name === "phone" ? phone : tablet).split(", then ")) {
      later();
      const d = name === "phone" ? s.phone : s.tablet;
      await STEPS[word]!(s, d);
      await s.looks(d);
    }
    await s.syncs();
    if (after) await s.tell(after);
    return [s.ends(s.phone), s.ends(s.tablet), h.differences()].join(" / ");
  };
  const each = (end: string): string => `${end} / ${end} / `;
  eq(await apart("undo", "yes"), each("9351"), `${first} first. Undone, and Yes on the other, which took the payment out: it is due again, 10,000 - 649`);
  eq(await apart("undo", "no"), each("9351"), "…and No: the payment stays");
  eq(await apart("undo", "delete the payment"), each("10000"), "…and the payment deleted by a person: it stays so");
  eq(await apart("yes, then undo", "yes"), each("9351"), "…after Yes on both");
  eq(await apart("yes", "no"), each("9251"), "Yes and No: that one took the payment out, and it doesn't come back by itself");
  eq(await apart("yes", "yes"), each("9251"), "Yes on both");
  const typed = "rule, then day, then typed";
  eq(await apart("delete the payment", "typed", "rule, then day"), each("9351"), "deleted on one, and typed on the other: the typed one is there");
  if (second === "phone") eq(await apart("delete the payment", "new note", typed), each("9351"), "changed on one, and later deleted on the other: that counts");
  else {
    eq(await apart("delete the payment", "new note", typed), each(`8702 ${BOTH}`), "deleted as it was there twice, and later changed on the other: it stays, and is asked about again");
    eq(await apart("delete the payment", "new note", typed, "yes, then february"), each("8702"), "…and Yes: 10,000 - 2 x 649");
    eq(await apart("delete the payment", "new note", typed, "no, then february"), each("8053"), "…and No: 10,000 - 3 x 649");
  }
}
done();
