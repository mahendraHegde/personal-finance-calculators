// Months of ordinary use on three devices that share a folder, one of them opened seldom, in an
// order chosen at random: people, categories, accounts, entries, deposits, money lent, backups made
// and restored. Some days a device is offline; now and then a save or a request fails, or the app is
// closed in the middle.
//
// Beside it a ledger is kept of the last value each record was saved with, on whatever device, and
// of what was deleted. In the end every device has to hold exactly that. For the payments that the app adds by
// a recurring rule the ledger notes what a person did to each. In the end there has to be one for each due
// date of the rule, worked out here by itself, with the price of that day, but for those.
//
//   npx tsx tests/crash/random.test.ts                 12 histories
//   npx tsx tests/crash/random.test.ts 300             more of them (before a release)
//   npx tsx tests/crash/random.test.ts 1 4711          the one history that starts from this number

import { recordRefs, recordWhole } from "../../src/features/portfolio/domain/references";
import type { Account, Category, Person, RecurringRule, SnapshotDoc, Transaction } from "../../src/features/portfolio/model/types";
import { isUntouched, planRecurring } from "../../src/features/portfolio/domain/recurring";
import { reviewRestore } from "../../src/features/portfolio/ui/restore-review";
import { conflictKey, type ConflictChoice, type DeletionChoice } from "../../src/lib/sync/merge";
import type { Entity } from "../../src/lib/storage/types";
import { done, ok, section } from "../_harness";
import { dangling, KINDS, newWorld, pass, Phone, REQUEST_FAULTS, WRITE_FAULTS } from "./_devices";
import { dice } from "./_dice";

const PASSWORD = "the family password";
const DAY = 86_400_000;
const [histories, first] = [Number(process.argv[2] ?? 12), Number(process.argv[3] ?? 1)];

type Stored = Record<string, Entity[]>;
/** A record without the times and the name of the device that saved it, and without what a rule knows of
 *  single payments: that is no edit, and both devices' go together. */
function plain(r: Entity | undefined): string | undefined {
  if (!r) return undefined;
  const said = Object.entries(r).filter(([k, v]) => v !== undefined && !["updatedAt", "editedAt", "author", "createdAt", "settled", "resettled"].includes(k));
  return JSON.stringify(said.sort(([a], [b]) => (a < b ? -1 : 1)));
}
const byKey = (all: Stored): Map<string, Entity> => new Map(KINDS.flatMap((k) => (all[k] ?? []).map((r) => [`${k}/${r.id}`, r] as const)));

const today = (): string => new Date().toISOString().slice(0, 10);
const PAYMENT = /^transactions\/(recurring:.+):(\d{4}-\d{2}-\d{2})$/;
/** The days up to today on which a rule is due, worked out apart from the app. */
function duesOf(r: RecurringRule): string[] {
  const out: string[] = [];
  const [y, m, d] = r.start.split("-").map(Number) as [number, number, number];
  for (let n = 0; ; n++) {
    let day: string;
    if (r.every === "week") day = new Date(Date.UTC(y, m - 1, d + 7 * n)).toISOString().slice(0, 10);
    else {
      const months = m - 1 + n * { month: 1, quarter: 3, year: 12 }[r.every];
      const last = new Date(Date.UTC(y, months + 1, 0)).getUTCDate();
      day = new Date(Date.UTC(y, months, Math.min(d, last))).toISOString().slice(0, 10);
    }
    if (day > today() || (r.end && day > r.end)) return out;
    if (!r.pauses?.some((p) => p.from <= day && (!p.to || day <= p.to))) out.push(day);
  }
}

/** How many payments of rules there were in the ends, and to how many a person had done something. */
const checked = { payments: 0, told: 0 };

/** One history. Returns what is wrong at its end. */
async function history(n: number): Promise<string[]> {
  const roll = dice(n);
  const pick = <T>(list: readonly T[]): T | undefined => (list.length ? list[roll(list.length)] : undefined);
  const wrong: string[] = [];
  /** Per record: what it was last saved as (undefined: deleted), all that it was saved as, and all that happened to
   *  it. `or`: of one that is there again after it was deleted, and that nobody edited since (`sinceThen`). */
  const ledger = new Map<string, { last: string | undefined; saved: string[]; or?: string[]; story: string[] }>();
  /** What a record was saved as after `copy`, which is the one that is there again. That one can be behind what a third
   *  device made of the record before the deletion, and what a person did last counts for more (BUG-148). */
  const sinceThen = (saved: string[], copy: string): string[] => (saved.includes(copy) ? saved.slice(saved.lastIndexOf(copy) + 1) : []);
  /** Per payment of a rule: what a person did to it last, on a device that had it so. "back": a restore changed
   *  or took it. Then it goes by the rule again, or it is as `said`, what any person made of it before. */
  const payments = new Map<string, { is: "deleted" | "theirs" | "back"; as?: string; said: Set<string | undefined>; story: string[] }>();
  let made = 0;
  let clock = 0;
  const id = (kind: string): string => `${kind}-${++made}`;

  newWorld();
  const phones: Phone[] = [];
  const backups: { of: Phone; file: SnapshotDoc }[] = [];

  /** `phone` does something, and the ledger notes what that changed. */
  const does = async (phone: Phone, what: string, act: () => Promise<unknown>): Promise<void> => {
    const before = byKey(await phone.stored());
    if (roll(25) === 0) phone.life.watch(0, WRITE_FAULTS[roll(WRITE_FAULTS.length)]);
    const how = await phone.tries(act);
    const after = byKey(await phone.stored());
    clock++;
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const now = plain(after.get(key));
      const kept = (r: Entity | undefined): boolean => PAYMENT.test(key) && r !== undefined && !isUntouched(r as unknown as Transaction);
      // A rule in which the app noted what became of a payment, after another device deleted the rule, is newer.
      const settledSince = key.startsWith("recurring/") && ledger.get(key)?.last === undefined && now !== undefined && JSON.stringify(before.get(key)) !== JSON.stringify(after.get(key));
      if (plain(before.get(key)) === now && kept(before.get(key)) === kept(after.get(key)) && !settledSince) continue;
      if (PAYMENT.test(key)) {
        const { said, story } = payments.get(key) ?? { said: new Set<string | undefined>(), story: [] as string[] };
        story.push(`${clock} ${phone.name}, ${what}: ${now ?? "gone"}`);
        const [was, is] = [before.get(key), after.get(key)];
        if (kept(was) && is && now !== plain(was) && /recurring/.test(what)) wrong.push(`${what} changed what a person had typed in ${key}:\n      ${story.join("\n      ")}`);
        if (what === "restore a backup") payments.set(key, { is: "back", said: new Set([...said, ...(kept(was) ? [plain(was)] : []), ...(kept(is) ? [now] : [])]), story });
        else if (!is || kept(is)) payments.set(key, { is: is ? "theirs" : "deleted", as: now, said: said.add(now), story });
        // else the app wrote it by the rule, and what a person did to it elsewhere counts for more
        continue;
      }
      const entry = ledger.get(key) ?? { last: undefined, saved: [], story: [] };
      ledger.set(key, { last: now, saved: now === undefined ? entry.saved : [...entry.saved, now], ...(settledSince ? { or: sinceThen(entry.saved, now) } : {}), story: [...entry.story, `${clock} ${phone.name}, ${what}: ${now ?? "deleted"}`] });
    }
    if (how === "stuck") wrong.push(`${what} on the ${phone.name} hangs`);
    if (how === "closed") await phone.reopen();
    pass(60_000 + roll(600_000));
  };
  /** The app adds what is due by itself: after it was opened, and after each change. Not while a review waits. */
  const adds = async (phone: Phone): Promise<void> => {
    if (phone.sync.getStatus().autopayHeld) return;
    if (roll(25) === 0) phone.life.watch(0, WRITE_FAULTS[roll(WRITE_FAULTS.length)]);
    if ((await phone.tries(() => phone.store.reconcileAutopay(today()))) === "closed") await phone.reopen();
  };
  const planOn = (phone: Phone): ReturnType<typeof planRecurring> => {
    const s = phone.store.getState();
    return planRecurring(s.recurring, s.accounts, s.transactions, today(), s);
  };

  /** Records that something in `all` needs: what it points at, and the investment's own trades. */
  const needed = (all: Map<string, Entity>): Set<string> => {
    const out = new Set<string>();
    for (const [key, r] of all) {
      const kind = key.split("/")[0];
      for (const to of recordRefs(kind, r)) out.add(to.join("/"));
      const whole = recordWhole(kind, r);
      if (whole && all.has(whole.join("/"))) out.add(key);
    }
    return out;
  };
  /** A merge may keep a deleted record when one that another device saved meanwhile needs it. */
  const noteKept = async (phone: Phone): Promise<void> => {
    const all = byKey(await phone.stored());
    const need = needed(all);
    for (const key of phone.kept) {
      const entry = ledger.get(key);
      if (!entry || entry.last !== undefined || !all.has(key) || !need.has(key)) continue;
      const last = plain(all.get(key))!;
      ledger.set(key, { ...entry, last, or: sinceThen(entry.saved, last), story: [...entry.story, `${clock} ${phone.name} kept it in a merge: still needed`] });
    }
    phone.kept = [];
  };

  /** The person opens the app, and merges what came in. Now and then they first tick everything the
   *  other way round, see that it's wrong, and tap "Undo merge". */
  const opens = async (phone: Phone, sure = false): Promise<void> => {
    await phone.reopen();
    const look = await phone.run(() => phone.sync.reconnect());
    if (look.kind !== "review") return noteKept(phone); // of a merge after which the app was closed
    if (!sure && roll(6) === 0) {
      await phone.run(async () => {
        const remote = await phone.sync.checkRemote();
        if (!remote) return;
        const before = byKey(await phone.stored());
        const { plan, ...rest } = await phone.sync.previewMerge(remote.doc, remote.fileId);
        const choices: Record<string, ConflictChoice> = {};
        for (const c of plan.conflicts) choices[conflictKey(c)] = c.suggestion === "mine" ? "theirs" : "mine";
        const deletions: Record<string, DeletionChoice> = {};
        for (const d of plan.deletions) deletions[conflictKey(d)] = d.suggestion === "keep" ? "delete" : "keep";
        await phone.sync.commitMerge({ plan, ...rest }, choices, deletions);
        await phone.sync.undoMerge();
        const back = byKey(await phone.stored());
        for (const key of new Set([...before.keys(), ...back.keys()])) {
          if (plain(before.get(key)) !== plain(back.get(key))) wrong.push(`undoing a merge on the ${phone.name} left ${key} changed`);
        }
      });
    }
    if (!sure && roll(12) === 0) phone.life.watch(roll(6), pick(roll(2) ? WRITE_FAULTS : REQUEST_FAULTS));
    if ((await phone.tries(() => phone.merge())) === "closed") return opens(phone, true);
    await noteKept(phone);
  };
  const sends = async (phone: Phone): Promise<void> => {
    if (roll(12) === 0) phone.life.watch(roll(7), pick(roll(2) ? WRITE_FAULTS : REQUEST_FAULTS));
    const how = await phone.tries(() => phone.sync.syncNow());
    if (how === "stuck") wrong.push(`sending from the ${phone.name} hangs`);
    if (how === "closed") await phone.reopen();
  };

  /** One thing a person does, on data they can see. */
  const acts = async (phone: Phone): Promise<void> => {
    const { store } = phone;
    const s = store.getState();
    const day = (n: number): string => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
    const person = pick<Person>(s.people);
    const bank = pick<Account>(s.accounts.filter((a) => a.type === "bank"));
    const category = pick<Category>(s.categories);
    const entry = pick<Transaction>(s.transactions);
    const deposit = pick(s.holdings.filter((h) => h.fd && !h.archived));
    const lent = pick<Account>(s.accounts.filter((a) => a.lentTo));
    const shared = { personId: "shared", currency: "USD", date: today(), updatedAt: "" } as const;
    const add = async (what: string, act: () => Promise<unknown>): Promise<void> => does(phone, what, act);
    const rule = pick<RecurringRule>(s.recurring);
    const payment = pick(s.transactions.filter((t) => PAYMENT.test(`transactions/${t.id}`)));
    switch (roll(31)) {
      case 0:
        return add("add a person", () => store.savePerson({ id: id("person"), name: `Person ${made}` }));
      case 1:
        return person && add("rename a person", () => store.savePerson({ ...person, name: `Renamed ${++made}` }));
      case 2:
        return person && add("delete a person", () => store.deletePerson(person.id));
      case 3:
        return add("add a category", () =>
          store.saveCategory({ id: id("category"), name: `Category ${made}`, ...(category && !category.parentId && roll(2) ? { parentId: category.id } : {}) }),
        );
      case 4:
        return category && add("rename a category", () => store.saveCategory({ ...category, name: `Renamed ${++made}` }));
      case 5: {
        const into = pick(s.categories.filter((c) => c.id !== category?.id));
        return category && into && add("merge a category into another", () => store.mergeCategories(category.id, into.id));
      }
      case 6:
        return category && add("delete a category", () => store.deleteCategory(category.id));
      case 7:
        return person && add("add an account", () => store.saveAccount({ id: id("bank"), name: `Bank ${made}`, type: "bank", currency: "USD", personId: person.id, openingBalance: roll(1000) }));
      case 8:
        return bank && add("edit an account", () => store.saveAccount({ ...bank, ...(roll(2) ? { openingBalance: roll(5000) } : { name: `Renamed ${++made}` }) }));
      case 9:
        return bank && add("delete an account", () => store.deleteAccount(bank.id));
      case 10:
      case 11:
      case 12:
        return bank && add("add an entry", () => store.saveTransaction({ ...shared, id: id("entry"), type: "expense", accountId: bank.id, amount: 1 + roll(200), ...(category ? { categoryId: category.id } : {}) }));
      case 21:
      case 22: {
        const start = day(10 - roll(60));
        const terms = [{ from: start, amount: 1000 + ++made, accountId: bank?.id ?? "", personId: person?.id ?? "", ...(category ? { categoryId: category.id } : {}) }];
        return bank && person && add("add a recurring payment", () => store.saveRecurring({ id: id("recurring:rule"), name: `Rule ${made}`, type: roll(4) ? "expense" : "income", currency: "USD", every: roll(3) ? "month" : "week", start, terms }));
      }
      case 23:
      case 24: {
        const from = day(5 - roll(40));
        const last = rule?.terms[rule.terms.length - 1];
        return rule && last && add("change the price of a recurring payment", () =>
          store.saveRecurring({ ...rule, terms: [...rule.terms.filter((t) => t.from < from || t === rule.terms[0]).map((t) => (t.from >= from ? { ...t, amount: 1000 + ++made } : t)), ...(rule.terms[0]!.from < from ? [{ ...last, from, amount: 1000 + ++made }] : [])] }),
        );
      }
      case 25:
        return rule && add("pause or go on with a recurring payment", () => (rule.pauses?.some((p) => !p.to) || rule.end ? store.resumeRecurring(rule.id, today()) : store.pauseRecurring(rule.id, today())));
      case 26:
        return rule && add("stop a recurring payment", () => store.stopRecurring(rule.id, day(-roll(20))));
      case 27:
        return rule && add("delete a recurring rule", () => store.deleteRecurring(rule.id));
      case 28:
        return payment && add("delete a payment", () => store.deleteTransaction(payment.id));
      case 29:
        return payment && add("edit a payment", () => store.saveTransaction({ ...payment, amount: 2000 + ++made }));
      case 30: {
        const stray = pick(planOn(phone).strays);
        const answer = roll(2) ? "delete" : "keep";
        return stray && add(`${answer} one that isn't due any more`, () => store.answerRecurringStray(stray.entry.id, answer));
      }
      case 13:
        return entry && add("edit an entry", () => store.saveTransaction({ ...entry, amount: 1 + roll(200) }));
      case 14:
        return entry && add("delete an entry", () => store.deleteTransaction(entry.id));
      case 15: {
        const h = id("deposit");
        const terms = { ratePct: 7, compounding: "annually", maturityDate: "2028-12-01" } as const;
        const opening = { id: `opening-${h}`, holdingId: h, date: today(), type: "opening", amount: 100 * (1 + roll(20)) } as const;
        return bank && add("add a deposit", () =>
          store.saveTogether({ holdings: [{ id: h, name: h, personId: bank.personId, accountId: bank.id, assetClass: "debt", currency: "USD", incomeMode: "accumulating", fd: terms }], holdingEvents: [opening] }),
        );
      }
      case 16:
        return deposit && bank && add("settle a deposit", () => store.settleFd(deposit.id, { mode: "withdraw", date: today(), accountId: bank.id, amount: 100 * (1 + roll(20)), rate: 1 }));
      case 17:
        return deposit && add("delete a deposit", () => store.deleteHolding(deposit.id));
      case 18: {
        const l = id("lent");
        return bank && add("lend money", async () => {
          await store.saveAccount({ id: l, name: l, type: "cash", currency: "USD", personId: bank.personId, lentTo: `Friend ${made}` });
          await store.saveTransaction({ ...shared, id: id("entry"), type: "transfer", accountId: bank.id, transferToAccountId: l, amount: 10 * (1 + roll(20)) });
        });
      }
      case 20: {
        // Its own ones. From another device's, a record that isn't here comes with the time it had there,
        // and doesn't count as saved now.
        const backup = pick(backups.filter((b) => b.of === phone));
        backups.push({ of: phone, file: await phone.run(() => store.exportDocument()) });
        return backup && add("restore a backup", async () => (await reviewRestore(store, structuredClone(backup.file))).restore());
      }
      case 19:
        return lent && bank && add("be paid back", () => store.saveTransaction({ ...shared, id: id("entry"), type: "transfer", accountId: lent.id, transferToAccountId: bank.id, amount: 5 * (1 + roll(10)) }));
    }
  };

  const phone = await Phone.fresh("phone");
  await phone.connect();
  await phone.run(() => phone.sync.setupVault(PASSWORD));
  await does(phone, "start", async () => {
    await phone.store.savePerson({ id: "asha", name: "Asha" });
    for (const name of ["Food", "Home", "Travel"]) await phone.store.saveCategory({ id: name, name });
    await phone.store.saveAccount({ id: "bank", name: "Bank", type: "bank", currency: "USD", personId: "asha", openingBalance: 5000 });
  });
  await phone.settles([PASSWORD]);
  phones.push(phone);
  for (const name of ["laptop", "tablet"]) {
    const other = await Phone.fresh(name);
    await other.connect();
    await other.settles([PASSWORD]);
    phones.push(other);
  }

  for (let day = 0; day < 40; day++) {
    pass(DAY * (1 + roll(5)));
    const one = phones[roll(9) === 0 ? 2 : roll(2)]; // the tablet about once in nine times
    const offline = roll(4) === 0;
    await (offline ? one.reopen() : opens(one));
    await adds(one);
    for (let n = 1 + roll(4); n > 0; n--) {
      await acts(one);
      await adds(one);
    }
    if (!offline) await sends(one);
  }

  // Everybody opens the app until there is nothing left to load or send.
  for (let round = 0; round < 3; round++) {
    for (const p of phones) {
      pass(60_000);
      await opens(p, true);
      await adds(p);
      await p.settles([PASSWORD]);
      await noteKept(p);
    }
  }

  const [end, ...others] = await Promise.all(phones.map(async (p) => byKey(await p.stored())));
  others.forEach((o, i) => {
    for (const key of new Set([...end.keys(), ...o.keys()])) {
      if (plain(end.get(key)) !== plain(o.get(key))) wrong.push(`the ${phones[i + 1].name} and the phone differ on ${key}`);
    }
  });
  wrong.push(...dangling(await phones[0].stored()));
  for (const [key, { last, or, story }] of ledger) {
    const now = plain(end.get(key));
    if (now === last || (now !== undefined && or?.includes(now))) continue;
    const what = now === undefined ? "is gone" : last === undefined ? "is back after it was deleted" : "isn't what was saved last";
    wrong.push(`${key} ${what}:\n      ${story.slice(-4).join("\n      ")}\n      in the end: ${now ?? "not there"}`);
  }
  for (const key of end.keys()) if (!ledger.has(key) && !PAYMENT.test(key)) wrong.push(`nobody saved ${key}`);

  // The payments. What the app still asks about is there, and no one said anything about it.
  const asked = new Set(phones.flatMap((p) => planOn(p).strays.map((x) => `transactions/${x.entry.id}`)));
  const is = (key: string): Transaction | undefined => end.get(key) as unknown as Transaction | undefined;
  for (const r of phones[0].store.getState().recurring) {
    const dues = duesOf(r);
    for (const due of dues) {
      const key = `transactions/${r.id}:${due}`;
      const by = payments.get(key);
      const price = r.terms.filter((t) => t.from <= due).at(-1) ?? r.terms[0]!;
      const now = is(key);
      const asRule = now !== undefined && now.amount === price.amount && now.accountId === price.accountId && now.personId === price.personId && now.categoryId === price.categoryId && now.date === due && now.type === r.type;
      const right = by?.is === "deleted" || by?.is === "theirs" ? plain(end.get(key)) === by.as : asRule || by?.said.has(plain(end.get(key)));
      if (!right) wrong.push(`${key} should be ${by?.is === "deleted" ? "gone" : (by?.as ?? `there for ${price.amount}`)}:\n      ${(by?.story ?? []).slice(-4).join("\n      ")}\n      the rule: ${JSON.stringify(r)}\n      in the end: ${plain(end.get(key)) ?? "not there"}`);
    }
    for (const key of end.keys()) {
      const of = PAYMENT.exec(key);
      if (of?.[1] === r.id && !dues.includes(of[2]!) && !asked.has(key) && !payments.get(key)?.said.has(plain(end.get(key)))) wrong.push(`${key} isn't due, and the app doesn't ask about it:\n      the rule: ${JSON.stringify(r)}\n      ${(payments.get(key)?.story ?? []).join("\n      ")}`);
    }
  }
  checked.payments += phones[0].store.getState().transactions.filter((t) => PAYMENT.test(`transactions/${t.id}`)).length;
  checked.told += payments.size;
  const settled = phones.map((p) => JSON.stringify(p.store.getState().recurring.map((r) => [r.id, Object.entries(r.settled ?? {}).sort()]).sort()));
  if (new Set(settled).size > 1) wrong.push(`the devices don't agree on which payments were deleted:\n      ${settled.join("\n      ")}`);
  return wrong;
}

section(`[random] ${histories} histories of three devices, from number ${first} on`);
for (let n = first; n < first + histories; n++) {
  const wrong = await history(n).catch((e: unknown) => [e instanceof Error ? (e.stack ?? e.message) : String(e)]);
  wrong.slice(0, 5).forEach((w) => console.error(`    ${w}`));
  ok(wrong.length === 0, `history ${n}`);
}
console.log(`\n  ${checked.payments} recurring payments, ${checked.told} deleted or changed by hand`);
done();
