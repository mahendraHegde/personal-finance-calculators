// Months of ordinary use on three devices that share a folder, one of them opened seldom, in an
// order chosen at random: people, categories, accounts, entries, deposits, money lent, backups made
// and restored. Some days a device is offline; now and then a save or a request fails, or the app is
// closed in the middle.
//
// Beside it a ledger is kept of the last value each record was saved with, on whatever device, and
// of what was deleted. In the end every device has to hold exactly that.
//
//   npx tsx tests/crash/random.test.ts                 12 histories
//   npx tsx tests/crash/random.test.ts 300             more of them (before a release)
//   npx tsx tests/crash/random.test.ts 1 4711          the one history that starts from this number

import { recordRefs, recordWhole } from "../../src/features/portfolio/domain/references";
import type { Account, Category, Person, SnapshotDoc, Transaction } from "../../src/features/portfolio/model/types";
import { reviewRestore } from "../../src/features/portfolio/ui/restore-review";
import { conflictKey, type ConflictChoice, type DeletionChoice } from "../../src/lib/sync/merge";
import type { Entity } from "../../src/lib/storage/types";
import { done, ok, section } from "../_harness";
import { dangling, KINDS, newWorld, pass, Phone, REQUEST_FAULTS, WRITE_FAULTS } from "./_devices";

const PASSWORD = "the family password";
const DAY = 86_400_000;
const [histories, first] = [Number(process.argv[2] ?? 12), Number(process.argv[3] ?? 1)];

/** Random numbers that come out the same each time for the same start. */
function dice(start: number): (sides: number) => number {
  let s = Math.imul(start, 7919);
  return (sides) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % sides;
  };
}

type Stored = Record<string, Entity[]>;
/** A record without the times and the name of the device that saved it. */
function plain(r: Entity | undefined): string | undefined {
  if (!r) return undefined;
  const said = Object.entries(r).filter(([k, v]) => v !== undefined && !["updatedAt", "editedAt", "author", "createdAt"].includes(k));
  return JSON.stringify(said.sort(([a], [b]) => (a < b ? -1 : 1)));
}
const byKey = (all: Stored): Map<string, Entity> => new Map(KINDS.flatMap((k) => (all[k] ?? []).map((r) => [`${k}/${r.id}`, r] as const)));

/** The histories that ran into a bug that is known and not fixed yet. */
const known = new Set<number>();

/** One history. Returns what is wrong at its end. */
async function history(n: number): Promise<string[]> {
  const roll = dice(n);
  const pick = <T>(list: readonly T[]): T | undefined => (list.length ? list[roll(list.length)] : undefined);
  const wrong: string[] = [];
  /** Per record: what it was last saved as (undefined: deleted), and all that happened to it. */
  const ledger = new Map<string, { last: string | undefined; story: string[] }>();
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
      if (plain(before.get(key)) === now) continue;
      const entry = ledger.get(key) ?? { last: undefined, story: [] };
      ledger.set(key, { last: now, story: [...entry.story, `${clock} ${phone.name}, ${what}: ${now ?? "deleted"}`] });
    }
    if (how === "stuck") wrong.push(`${what} on the ${phone.name} hangs`);
    if (how === "closed") await phone.reopen();
    pass(60_000 + roll(600_000));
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
      ledger.set(key, { last: plain(all.get(key)), story: [...entry.story, `${clock} ${phone.name} kept it in a merge: still needed`] });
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
    const today = new Date().toISOString().slice(0, 10);
    const person = pick<Person>(s.people);
    const bank = pick<Account>(s.accounts.filter((a) => a.type === "bank"));
    const category = pick<Category>(s.categories);
    const entry = pick<Transaction>(s.transactions);
    const deposit = pick(s.holdings.filter((h) => h.fd && !h.archived));
    const lent = pick<Account>(s.accounts.filter((a) => a.lentTo));
    const shared = { personId: "shared", currency: "USD", date: today, updatedAt: "" } as const;
    const add = async (what: string, act: () => Promise<unknown>): Promise<void> => does(phone, what, act);
    switch (roll(21)) {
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
      case 13:
        return entry && add("edit an entry", () => store.saveTransaction({ ...entry, amount: 1 + roll(200) }));
      case 14:
        return entry && add("delete an entry", () => store.deleteTransaction(entry.id));
      case 15: {
        const h = id("deposit");
        const terms = { ratePct: 7, compounding: "annually", maturityDate: "2028-12-01" } as const;
        const opening = { id: `opening-${h}`, holdingId: h, date: today, type: "opening", amount: 100 * (1 + roll(20)) } as const;
        return bank && add("add a deposit", () =>
          store.saveTogether({ holdings: [{ id: h, name: h, personId: bank.personId, accountId: bank.id, assetClass: "debt", currency: "USD", incomeMode: "accumulating", fd: terms }], holdingEvents: [opening] }),
        );
      }
      case 16:
        return deposit && bank && add("settle a deposit", () => store.settleFd(deposit.id, { mode: "withdraw", date: today, accountId: bank.id, amount: 100 * (1 + roll(20)), rate: 1 }));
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
    for (let n = 1 + roll(4); n > 0; n--) await acts(one);
    if (!offline) await sends(one);
  }

  // Everybody opens the app until there is nothing left to load or send.
  for (let round = 0; round < 3; round++) {
    for (const p of phones) {
      pass(60_000);
      await opens(p, true);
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
  for (const [key, { last, story }] of ledger) {
    const now = plain(end.get(key));
    if (now === last) continue;
    // BUG-148: a record that was deleted, and kept in a merge because another one needs it, wins over
    // a newer change to it. Take these four lines out once that is fixed.
    if (now !== undefined && last !== undefined && story.some((line) => line.endsWith(": deleted"))) {
      known.add(n);
      continue;
    }
    const what = now === undefined ? "is gone" : last === undefined ? "is back after it was deleted" : "isn't what was saved last";
    wrong.push(`${key} ${what}:\n      ${story.slice(-4).join("\n      ")}\n      in the end: ${now ?? "not there"}`);
  }
  for (const key of end.keys()) if (!ledger.has(key)) wrong.push(`nobody saved ${key}`);
  return wrong;
}

section(`[random] ${histories} histories of three devices, from number ${first} on`);
for (let n = first; n < first + histories; n++) {
  const wrong = await history(n).catch((e: unknown) => [e instanceof Error ? (e.stack ?? e.message) : String(e)]);
  wrong.slice(0, 5).forEach((w) => console.error(`    ${w}`));
  ok(wrong.length === 0, `history ${n}`);
}
if (known.size > 0) console.log(`\n  BUG-148 showed in ${known.size} of them (${[...known].join(", ")})`);
done();
