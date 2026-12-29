// Months of a household that brings in files, on two devices that share a folder, in an order chosen at random:
// a rent and a subscription that the app adds by itself, typed by hand now and then, and the files of the bank and
// of the card, which both devices import. An import is taken back, a payment is corrected or deleted, a backup is
// restored. The bank takes the rent up to nine days late, or as many days early, often in words without its name,
// and the subscription for another amount at times. Some people answer what the app asks at once, and some leave it
// to the end, and import and type meanwhile.
//
// Everything is answered by what really happened. So whenever a payment is there twice, or not at all, the app has
// to ask about it. And in the end, with every file read once more, each payment is there exactly once on both
// devices, with the bank's amount, and one that was deleted is gone.
//
//   npx tsx tests/crash/random-files.test.ts           12 histories
//   npx tsx tests/crash/random-files.test.ts 300       more of them (before a release)
//   npx tsx tests/crash/random-files.test.ts 1 4711    the one history that starts from this number
//   add "story" at the end to read what happened

import { dangling, newWorld, pass, Phone } from "./_devices"; // first: it starts the clock
import { doubledTransactions } from "../../src/features/portfolio/domain/import/doubles";
import { lookAlikes } from "../../src/features/portfolio/domain/import/review";
import { sureDoubles } from "../../src/features/portfolio/domain/balance-checks";
import type { SnapshotDoc, Transaction } from "../../src/features/portfolio/model/types";
import { daysBetweenIso } from "../../src/lib/util/date";
import { reviewRestore } from "../../src/features/portfolio/ui/restore-review";
import { account, answers, Book, group, ruleOf, typedBy, type Row } from "../_book";
import { done, ok, section } from "../_harness";
import { dice } from "./_dice";

const PASSWORD = "the family password";
const DAY = 86_400_000;
const [histories, first, story] = [Number(process.argv[2] ?? 12), Number(process.argv[3] ?? 1), process.argv[4] === "story"];

const today = (): string => new Date().toISOString().slice(0, 10);
const plus = (day: string, n: number): string => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

/** Money that really went out. `key`: the payment, as in the id of its entry, or the purchase. */
interface Real {
  key: string;
  day: string;
  from: "Bank" | "Card";
  words: string;
  amount: number;
}
const RENT = ruleOf("Rent", 25_000, "2026-11-28");
const NETFLIX = ruleOf("Netflix", 649, "2026-12-03", { terms: [{ from: "2026-12-03", amount: 649, accountId: "Card", personId: "p1" }] });

/** How often each thing came up in all histories, so that a change which empties the test shows. */
const seen = new Map<string, number>();
const note = (what: string): void => void seen.set(what, (seen.get(what) ?? 0) + 1);

/** One history. Returns what is wrong. */
async function history(n: number): Promise<string[]> {
  const roll = dice(n);
  const pick = <T>(list: readonly T[]): T | undefined => (list.length ? list[roll(list.length)] : undefined);
  const wrong: string[] = [];
  /** Leaves every question of the app for the end. */
  const putsOff = roll(3) === 0;

  // ---- what really happens ----
  const real: Real[] = [];
  /** Payments that nobody took: the person deletes the app's entry. */
  const free = new Set<string>();
  for (let month = 0; month < 8; month++) {
    const [rent, film] = [RENT, NETFLIX].map((r) => {
      const [y, m, d] = r.start.split("-").map(Number) as [number, number, number];
      return new Date(Date.UTC(y, m - 1 + month, d)).toISOString().slice(0, 10);
    }) as [string, string];
    real.push({ key: `${RENT.id}:${rent}`, day: plus(rent, roll(3) ? roll(10) : -1 - roll(9)), from: "Bank", words: `${roll(2) ? "RENT" : "NEFT R SHARMA"} ${n}${month}`, amount: 25_000 });
    if (roll(6) === 0) free.add(`${NETFLIX.id}:${film}`);
    else real.push({ key: `${NETFLIX.id}:${film}`, day: plus(film, roll(4)), from: "Card", words: `NETFLIX.COM ${n}${month}`, amount: roll(3) ? 649 : 700 });
    for (let i = 0; i < 5; i++) real.push({ key: `shop ${month}-${i}`, day: plus(rent, roll(30)), from: i % 2 ? "Bank" : "Card", words: `SHOP ${month}-${i}`, amount: 101 + month * 10 + i });
  }
  const keyOf = new Map(real.map((r) => [r.words, r.key]));
  /** Which payment or purchase an entry is. */
  const truth = (t: Transaction): string => keyOf.get(t.note ?? "") ?? t.id;

  newWorld();
  const devices: Phone[] = [];
  const log: string[] = [];
  const did = (what: string): void => {
    log.push(`${today()} ${what}`);
    if (story) console.log(`    ${log.at(-1)}`);
  };
  const book = (d: Phone): Book => new Book(d.store, today());
  const tick = (): void => pass(60_000);
  /** Of these the person said that nothing was taken. A restored backup can bring one back. */
  const deleted = new Set<string>();
  const imports = new Map<Phone, string[]>();
  const backups: { of: Phone; file: SnapshotDoc }[] = [];
  const files: { from: "Bank" | "Card"; rows: Row[] }[] = [];

  /** The app's own questions, each answered by what happened. */
  const answersAll = async (d: Phone): Promise<void> => {
    for (let i = 0; i < 40; i++) {
      await d.run(() => book(d).look());
      const [p, s] = [book(d).recurring(), d.store.getState()];
      const [ask, stray, twice] = [p.asks[0], p.strays[0], sureDoubles(s.transactions)[0]];
      tick();
      if (ask) {
        const key = `${ask.rule.id}:${ask.due}`;
        const same = truth(ask.alike) === key;
        note(same ? "asked before it is added: the same" : "asked before it is added: another one");
        did(`${d.name} says that ${ask.alike.note} is ${same ? "" : "not "}${key}`);
        await d.run(() => d.store.answerRecurring(ask.rule.id, ask.due, same ? { same: ask.alike.id } : "add"));
      } else if (stray) {
        const same = !stray.other || truth(stray.other) === `${stray.rule.id}:${stray.due}`;
        note(`both there (${stray.why}): ${same ? "one of them goes" : "both stay"}`);
        did(`${d.name}, ${stray.entry.id} is ${stray.why} ${stray.other?.note ?? ""}: ${same ? "goes" : "stays"}`);
        await d.run(() => d.store.answerRecurringStray(stray.entry.id, same ? "delete" : "keep", stray.other?.id));
      } else if (twice) {
        note("one row of a file, twice");
        did(`${d.name}, ${twice.first.id} and ${twice.second.id} are one`);
        await d.run(() => d.store.dropDouble("transactions", twice.second.id, twice.first.id));
      } else return;
    }
    wrong.push(`the ${d.name} never stops asking`);
  };

  /** An entry that is a payment by the person's word, and the bank's row of it, too many days apart to be compared
   *  (Known limits in docs/MIGRATION_HISTORY.md). They find these two by themselves. */
  const farOff = ({ transactions, recurring }: ReturnType<Phone["store"]["getState"]>): { first: Transaction; second: Transaction } | undefined => {
    const is = new Set(recurring.flatMap((r) => Object.values(r.settled ?? {})));
    for (const first of transactions) {
      const second = is.has(first.id) && first.id.startsWith("typed") && transactions.find((t) => t.id.startsWith("imptxn:") && truth(t) === truth(first) && Math.abs(daysBetweenIso(t.date, first.date)) > 4);
      if (second) return { first, second };
    }
    return undefined;
  };

  /** The list under Import of what may be there twice. An entry typed by hand beside a payment that a file has
   *  confirmed is found there alone. Either one of the two goes. */
  const doubles = async (d: Phone): Promise<void> => {
    for (let i = 0; i < 10; i++) {
      const s = d.store.getState();
      const x = doubledTransactions(s.transactions, s.accounts).find((x) => truth(x.first) === truth(x.second)) ?? farOff(s);
      if (!x) return;
      const [goes, stays] = roll(2) ? [x.first, x.second] : [x.second, x.first];
      note("found in the list under Import");
      did(`${d.name}, ${goes.id} is ${stays.id}, and goes`);
      await d.run(() => d.store.dropDouble("transactions", goes.id, stays.id));
      await answersAll(d);
    }
  };

  const isDue = (key: string): boolean => key.startsWith("recurring:") && key.slice(-10) <= today();

  /** Twice, or not at all, and nothing asks. */
  const check = (d: Phone, after: string): void => {
    if (d.sync.getStatus().autopayHeld) return;
    const s = d.store.getState();
    const p = book(d).recurring();
    const asked = new Set([...p.asks, ...p.strays].map((x) => `${x.rule.id}:${x.due}`));
    const twice = new Set([...sureDoubles(s.transactions), ...doubledTransactions(s.transactions, s.accounts), farOff(s) ?? []].flat().flatMap((x) => [x.first, x.second]).map(truth));
    const count = new Map<string, number>();
    for (const t of s.transactions) if (t.type === "expense") count.set(truth(t), (count.get(truth(t)) ?? 0) + 1);
    // Beside the app's own payment a typed one is asked about, whatever a file says, until the person has said which.
    const typed = new Set(s.transactions.filter((t) => t.id.startsWith("typed") && !t.importedAs).map(truth));
    const said = new Set(s.recurring.flatMap((r) => Object.keys(r.settled ?? {}).map((due) => `${r.id}:${due}`)));
    for (const t of s.transactions) if (typed.has(t.id) && !said.has(t.id) && !asked.has(t.id)) wrong.push(`after ${after} the ${d.name} has ${t.id} and a typed one, and nothing asks`);
    for (const [key, times] of count) if (times > 1 && !asked.has(key) && !twice.has(key)) wrong.push(`after ${after} the ${d.name} has ${key} ${times} times, and nothing asks`);
    for (const { key } of real) {
      if (isDue(key) && s.recurring.some((r) => key.startsWith(r.id)) && !count.has(key) && !asked.has(key)) wrong.push(`after ${after} the ${d.name} doesn't have ${key}, and nothing asks`);
    }
  };

  const brings = async (d: Phone, file: { from: "Bank" | "Card"; rows: Row[] }): Promise<void> => {
    if (!putsOff) await answersAll(d);
    const b = book(d);
    const plan = b.plan(file.rows, file.from);
    const alike = lookAlikes(plan, answers());
    const no = alike.filter((m) => truth(m.row) !== truth(m.stored)).map((m) => m.n);
    note(alike.length > no.length ? "a row of a file: the same" : "a file without a question");
    did(`${d.name} imports ${file.rows.length} rows of the ${file.from}: ${alike.map((m) => `${m.row.note} ${m.row.date} is ${no.includes(m.n) ? "not " : ""}${m.stored.id}`).join(", ")}`);
    // Rows that were deleted here before are left out, unless the person ticks them.
    const there = new Set(d.store.getState().transactions.map(truth));
    const bring = new Set(plan.leftOut.filter((x) => !x.stored && !there.has(truth(x.row))).map((x) => plan.rowOf.get(x.row.id)!));
    if (bring.size > 0) note("rows that were deleted before");
    const batch = await d.run(() => b.brings(file.rows, { same: group("same", ...no), bring }, file.from).catch((e: Error) => (/still asked/.test(e.message) ? wrong.push(e.message) : 0, undefined)));
    if (batch) imports.get(d)!.push(batch);
  };

  // ---- the household ----
  for (const name of ["phone", "laptop"]) {
    const d = await Phone.fresh(name);
    await d.connect();
    if (devices.length === 0) {
      await d.run(() => d.sync.setupVault(PASSWORD));
      await d.store.saveSettings({ displayCurrency: "INR" });
      await d.store.savePerson({ id: "p1", name: "Asha" });
      await d.store.saveAccount(account("Bank", { openingBalanceDate: "2026-11-01" }));
      await d.store.saveAccount(account("Card", { type: "creditcard", openingBalanceDate: "2026-11-01" }));
    }
    await d.settles([PASSWORD]);
    devices.push(d);
    imports.set(d, []);
  }
  const makes = async (d: Phone, r: typeof RENT): Promise<void> => {
    if (d.store.getState().recurring.some((x) => x.id === r.id)) return;
    did(`${d.name} makes the rule ${r.name}`);
    await d.run(() => book(d).rule(structuredClone(r)));
  };

  for (let turn = 0; turn < 36; turn++) {
    pass(DAY * roll(6));
    const d = pick(devices)!;
    const s = d.store.getState();
    const offline = roll(4) === 0;
    if (offline) await d.reopen();
    else await d.settles([PASSWORD]);
    did(`${d.name} is opened${offline ? " without a network" : ""}`);
    await d.run(() => book(d).look());
    check(d, log.at(-1)!);
    for (let i = roll(3); i >= 0; i--) {
      tick();
      const what = roll(12);
      const own = s.recurring.length > 0 ? d.store.getState().transactions.filter((t) => t.id.startsWith("recurring:")) : [];
      if (what <= 1) await makes(d, roll(2) ? RENT : NETFLIX);
      else if (what <= 5) {
        // The other device's file, or one of the last weeks.
        const from = roll(2) ? "Bank" : "Card";
        const since = plus(today(), -15 - roll(45));
        const rows = real.filter((r) => r.from === from && r.day >= since && r.day <= today()).sort((a, b) => (a.day < b.day ? -1 : 1));
        const file = (roll(2) && pick(files.slice(-3))) || { from, rows: rows.map((r): Row => [r.day, r.words, -r.amount]) };
        if (file.rows.length === 0) continue;
        files.push(file as (typeof files)[number]);
        await brings(d, file as (typeof files)[number]);
      } else if (what <= 7) {
        const batch = roll(3) ? imports.get(d)!.pop() : undefined;
        if (!batch) continue;
        note("an import taken back");
        did(`${d.name} takes an import back`);
        await d.run(() => book(d).undo(batch));
      } else if (what === 8) {
        // Typed by hand, on the day or up to two days after. Once only, and not when a file's row is the payment by the
        // person's word: the app asks about one entry beside a payment. But also when the app's own has that row.
        const r = pick(real.filter((x) => x.key.startsWith("recurring:") && x.amount === (x.from === "Bank" ? 25_000 : 649) && x.key.slice(-10) <= today() && x.key.slice(-10) >= plus(today(), -12)));
        if (!r || [...keyOf].some(([id, key]) => key === r.key && id.startsWith("typed")) || (files.some((f) => f.rows.some((row) => row[1] === r.words)) && !own.some((t) => t.id === r.key && t.importedAs)) || !d.store.getState().recurring.some((x) => r.key.startsWith(x.id))) continue;
        const id = `typed ${n}-${turn}-${i}`;
        const on = plus(r.key.slice(-10), roll(3));
        keyOf.set(id, r.key);
        note("typed by hand");
        did(`${d.name} types ${r.key} by hand, ${id}`);
        if (book(d).asks()) note("typed by hand while something is asked");
        if (own.some((t) => t.id === r.key && t.importedAs)) note("typed by hand after a file had it");
        await d.run(() => book(d).type(typedBy(id, on > today() ? today() : on, r.amount, { accountId: r.from })));
      } else if (what === 9) {
        const t = pick(own.filter((x) => free.has(x.id)));
        if (!t) continue;
        note("a payment that nobody took, deleted");
        did(`${d.name} deletes ${t.id}`);
        deleted.add(t.id);
        await d.run(() => d.store.deleteTransaction(t.id));
      } else if (what === 10) {
        const t = pick(own.filter((x) => real.some((r) => r.key === x.id && r.amount !== x.amount && r.day <= today())));
        if (!t) continue;
        note("corrected to the bank's amount");
        did(`${d.name} corrects ${t.id}`);
        await d.run(() => d.store.saveTransaction({ ...t, amount: real.find((r) => r.key === t.id)!.amount }));
      } else {
        const backup = roll(3) === 0 ? pick(backups.filter((b) => b.of === d)) : undefined;
        if (!backup) {
          backups.push({ of: d, file: await d.run(() => d.store.exportDocument()) });
          did(`${d.name} makes backup ${backups.length - 1}`);
          continue;
        }
        note("a backup restored");
        did(`${d.name} restores backup ${backups.indexOf(backup)}`);
        await d.run(async () => (await reviewRestore(d.store, structuredClone(backup.file))).restore());
        deleted.clear();
      }
      await d.run(() => book(d).look());
      check(d, log.at(-1)!);
      if (!putsOff && roll(3) > 0) await answersAll(d);
      check(d, `the answers after ${log.at(-1)!}`);
    }
    if (!offline && roll(5) > 0) await d.settles([PASSWORD]);
  }

  // ---- the end: every file once more, and all that is asked is answered ----
  did("the end");
  // First what each did without a network: an import taken back there takes these rows away here too.
  for (const d of [...devices, devices[0]!]) {
    tick();
    await d.settles([PASSWORD]);
  }
  for (const r of [RENT, NETFLIX]) await makes(devices[0]!, r);
  for (let round = 0; round < 3; round++) {
    for (const d of devices) {
      tick();
      await d.settles([PASSWORD]);
      await answersAll(d);
      for (const from of round === 0 && d === devices[0] ? (["Bank", "Card"] as const) : []) {
        const rows = real.filter((r) => r.from === from && r.day <= today()).sort((a, b) => (a.day < b.day ? -1 : 1));
        await brings(d, { from, rows: rows.map((r): Row => [r.day, r.words, -r.amount]) });
        await answersAll(d);
      }
      if (round > 0) await doubles(d);
      for (const key of free) {
        if (deleted.has(key) || !d.store.getState().transactions.some((t) => t.id === key)) continue;
        did(`${d.name} deletes ${key}`);
        deleted.add(key);
        await d.run(() => d.store.deleteTransaction(key));
      }
      await d.settles([PASSWORD]);
    }
  }
  for (const d of devices) {
    const all = d.store.getState().transactions;
    const there = new Map<string, Transaction[]>();
    for (const t of all) there.set(truth(t), [...(there.get(truth(t)) ?? []), t]);
    for (const r of real) {
      if (r.day > today() && !isDue(r.key)) continue;
      const list = there.get(r.key) ?? [];
      if (list.length !== 1) wrong.push(`the ${d.name} has ${r.key} ${list.length} times: ${list.map((t) => t.id).join(", ")}`);
      else if (r.day <= today() && list[0]!.amount !== r.amount && list[0]!.id === r.key && !list[0]!.importedAs) wrong.push(`the ${d.name} has ${r.key} for ${list[0]!.amount}, and the bank took ${r.amount}`);
    }
    for (const key of deleted) if (there.has(key)) wrong.push(`the ${d.name} has ${key}, which was deleted`);
    wrong.push(...dangling(await d.stored()));
  }
  const [a, b] = devices.map((d) => new Map(d.store.getState().transactions.map((t) => [t.id, `${t.date} ${t.amount} ${t.note}`]))) as [Map<string, string>, Map<string, string>];
  for (const id of new Set([...a.keys(), ...b.keys()])) if (a.get(id) !== b.get(id)) wrong.push(`the devices differ on ${id}: ${a.get(id)} and ${b.get(id)}`);
  return wrong.length > 0 ? [...wrong, `what led to it:\n      ${log.slice(-60).join("\n      ")}`] : [];
}

section(`[random files] ${histories} histories of two devices, from number ${first} on`);
for (let n = first; n < first + histories; n++) {
  const wrong = await history(n).catch((e: unknown) => [e instanceof Error ? (e.stack ?? e.message) : String(e)]);
  [...wrong.slice(0, 4), ...(wrong.length > 4 && !story ? wrong.slice(-1) : [])].forEach((w) => console.error(`    ${w}`));
  ok(wrong.length === 0, `history ${n}`);
}
console.log(`\n${[...seen].sort().map(([what, times]) => `  ${times}\t${what}`).join("\n")}`);
done();
