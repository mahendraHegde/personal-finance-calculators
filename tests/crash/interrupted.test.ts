// The app is stopped, or something fails, at every single write and every single request of the
// things people do. Afterwards each device has the data from before or the data from after, never
// something in between; the family's devices end up the same; and the folder still opens.
//
//   npx tsx tests/crash/interrupted.test.ts                    every step, the faults in turn
//   npx tsx tests/crash/interrupted.test.ts all                every step with every fault (before a release)
//   npx tsx tests/crash/interrupted.test.ts all "change the password"      one of them

import { NO_ANSWERS, reviewedPlan } from "../../src/features/portfolio/domain/import/review";
import { planTransactionImport, toCanonicalTxnRows } from "../../src/features/portfolio/domain/import/transactions";
import type { RecurringRule, Transaction } from "../../src/features/portfolio/model/types";
import { reviewRestore } from "../../src/features/portfolio/ui/restore-review";
import { parseCsvTable } from "../../src/lib/util/csv";
import { done, ok, section } from "../_harness";
import { difference, lines, newWorld, pass, Phone, REQUEST_FAULTS, WRITE_FAULTS, type Fault, type Step } from "./_devices";

const PASSWORD = "the family password";
const NEW_PASSWORD = "another password";

interface Family {
  /** The device that is interrupted. */
  phone: Phone;
  /** The other device, which shares the folder. */
  laptop: Phone;
  /** A backup file, for the restore. */
  file?: Uint8Array;
}

const expense = (id: string, amount: number, note: string): Transaction =>
  ({ id, date: "2026-11-01", type: "expense", accountId: "bank", personId: "asha", amount, currency: "INR", note, updatedAt: "2026-11-01T09:00:00Z" });

/** A phone and a laptop that share a folder, both with everything. */
async function family(): Promise<Family> {
  newWorld();
  const phone = await Phone.fresh("phone");
  await phone.connect();
  await phone.run(async () => {
    const s = phone.store;
    await phone.sync.setupVault(PASSWORD);
    await s.savePerson({ id: "asha", name: "Asha" });
    await s.saveAccount({ id: "bank", name: "Bank", type: "bank", currency: "INR", personId: "asha", openingBalance: 100_000 });
    await s.saveAccount({ id: "broker", name: "Broker", type: "brokerage", currency: "INR", personId: "asha" });
    await s.saveHolding({ id: "fund", name: "Fund", personId: "asha", accountId: "broker", assetClass: "equity", currency: "INR", incomeMode: "accumulating", cashAccountId: "broker" });
    await s.saveHoldingEvent({ id: "buy", holdingId: "fund", date: "2026-02-01", type: "buy", units: 10, price: 100 });
    await s.saveHoldingEvent({ id: "sell", holdingId: "fund", date: "2026-04-01", type: "sell", units: 3, price: 120 });
    await s.saveTransaction(expense("rent", 100, "Rent"));
    await s.saveTransaction(expense("food", 200, "Food"));
  });
  await phone.settles([PASSWORD]);
  const laptop = await Phone.fresh("laptop");
  await laptop.connect();
  await laptop.settles([PASSWORD]);
  pass(60_000);
  return { phone, laptop };
}

async function importStatement({ store }: Phone): Promise<void> {
  const table = parseCsvTable("Date,Note,Amount\n2026-05-01,Shoes,-300\n2026-05-02,Books,-50\n2026-05-03,Salary,900\n");
  const { rows } = toCanonicalTxnRows(table, { date: "Date", note: "Note", amount: "Amount" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
  const { accounts, people, categories, transactions } = store.getState();
  const into = { defaultAccountId: "bank", defaultPersonId: "asha", defaultCurrency: "INR", newAccountType: "bank" } as const;
  const plan = planTransactionImport(rows, { ...into, accounts, people, categories, transactions });
  await store.applyTransactionImport(reviewedPlan({ ...plan, filed: {} }, { ...NO_ANSWERS, count: "yes" }), { label: "bank.csv" });
}

/** The laptop changes one entry, adds one, deletes one, and sends that. */
async function laptopChanges({ laptop }: Family): Promise<void> {
  await laptop.run(async () => {
    await laptop.store.saveTransaction(expense("rent", 111, "Rent, corrected"));
    await laptop.store.saveTransaction(expense("train", 41, "Train"));
    await laptop.store.deleteTransaction("food");
  });
  await laptop.settles([PASSWORD]);
  pass(60_000);
}

interface Action {
  name: string;
  /** What happened before, uninterrupted. */
  before?: (f: Family) => Promise<unknown>;
  act: (f: Family) => Promise<unknown>;
  /** The passwords that may open the folder afterwards. */
  passwords?: string[];
  /** It only puts something off: in the end the devices have the same as if it was never tapped. */
  undoes?: true;
  /** The payments of the rent there are in the end, by date. */
  rent?: string;
}
const typed = (f: Family): Promise<void> => f.phone.run(() => f.phone.store.saveTransaction(expense("tea", 77, "Tea")));

/** 200 a month from the bank, since two months ago. */
const RENT: RecurringRule = {
  id: "recurring:rent", name: "Flat", type: "expense", currency: "INR", every: "month", start: "2026-10-05",
  terms: [{ from: "2026-10-05", amount: 200, accountId: "bank", personId: "asha" }],
};
/** Both devices have the rule and its payments of October to December, and a month and a half goes by. */
async function rentOnBoth({ phone, laptop }: Family): Promise<void> {
  await phone.run(() => phone.store.saveRecurring(RENT));
  await phone.settles([PASSWORD]);
  await laptop.settles([PASSWORD]);
  pass(45 * 86_400_000);
}
const today = (): string => new Date().toISOString().slice(0, 10);

const ACTIONS: Action[] = [
  { name: "save an entry", act: typed },
  { name: "delete an investment and the cash of its trades", act: ({ phone }) => phone.store.deleteHolding("fund", { cashChange: true }) },
  { name: "import a bank statement", act: ({ phone }) => importStatement(phone) },
  {
    name: "undo an import that was already sent",
    before: async ({ phone }) => {
      await phone.run(() => importStatement(phone));
      await phone.settles([PASSWORD]);
    },
    act: async ({ phone }) => phone.store.undoImportBatch((await phone.store.listImportBatches())[0].id),
  },
  {
    name: "restore a backup",
    before: async (f) => {
      f.file = await f.phone.run(() => f.phone.sync.exportBackup());
      await typed(f);
      await f.phone.run(() => f.phone.store.deleteTransaction("rent"));
    },
    act: async ({ phone, file }) => {
      const { doc, adopt } = await phone.sync.previewBackup(file!);
      await (await reviewRestore(phone.store, doc, adopt)).restore();
    },
  },
  { name: "save a recurring payment, with what is due by now", act: ({ phone }) => phone.store.saveRecurring(RENT) },
  { name: "add the recurring payments that fell due", before: rentOnBoth, act: ({ phone }) => phone.store.reconcileAutopay(today()) },
  { name: "delete a recurring payment", before: rentOnBoth, act: ({ phone }) => phone.store.deleteTransaction("recurring:rent:2026-11-05") },
  {
    // The laptop has a new price from January on, deleted November's and added January's. The phone's own
    // January is by the old price.
    name: "merge recurring payments, and send the result",
    before: async (f) => {
      await rentOnBoth(f);
      const { phone, laptop } = f;
      await laptop.run(async () => {
        const is = laptop.store.getState().recurring[0]!;
        await laptop.store.saveRecurring({ ...is, terms: [...is.terms, { ...is.terms[0]!, from: "2027-01-01", amount: 250 }] }, is);
        await laptop.store.deleteTransaction("recurring:rent:2026-11-05");
        await laptop.store.reconcileAutopay(today());
      });
      await laptop.settles([PASSWORD]);
      pass(60_000);
      await phone.run(() => phone.store.reconcileAutopay(today()));
      await typed(f);
      pass(31 * 86_400_000); // February's is for the merge itself to add
      await phone.run(() => phone.sync.reconnect());
    },
    rent: "2026-10-05 200, 2026-12-05 200, 2027-01-05 250, 2027-02-05 250",
    act: async ({ phone }) => {
      await phone.merge();
      await phone.sync.syncNow();
    },
  },
  { name: "send", before: typed, act: ({ phone }) => phone.sync.syncNow() },
  { name: "load what the laptop sent", before: laptopChanges, act: ({ phone }) => phone.sync.startupCheck() },
  {
    name: "merge, and send the result",
    before: async (f) => {
      await typed(f);
      await laptopChanges(f);
    },
    act: async ({ phone }) => {
      await phone.merge();
      await phone.sync.syncNow();
    },
  },
  {
    name: "undo a merge",
    before: async (f) => {
      await typed(f);
      await laptopChanges(f);
      await f.phone.merge();
    },
    act: ({ phone }) => phone.sync.undoMerge(),
    undoes: true,
  },
  { name: "unlock", before: ({ phone }) => phone.run(() => phone.sync.lock()), act: ({ phone }) => phone.sync.unlock(PASSWORD) },
  {
    name: "change the password",
    before: typed,
    act: async ({ phone }) => {
      await phone.sync.changePassword(NEW_PASSWORD);
      await phone.sync.syncNow();
    },
    passwords: [NEW_PASSWORD, PASSWORD],
  },
  {
    name: "set a new password after forgetting the old one",
    before: ({ phone }) => phone.run(() => phone.sync.lock()),
    act: async ({ phone }) => {
      await phone.sync.resetPassword(NEW_PASSWORD);
      await phone.sync.syncNow();
    },
    passwords: [NEW_PASSWORD, PASSWORD],
  },
];

const holds = async (p: Phone): Promise<string[]> => lines(await p.stored());

/** Everybody opens the app again and lets it finish. Returns what the family ends up with, and
 *  what is wrong with it. */
async function afterwards(f: Family, passwords: string[]): Promise<{ end: string[]; wrong: string[] }> {
  const wrong: string[] = [];
  const took = (await f.phone.settles(passwords)) ?? "";
  const known = took ? [took] : passwords;
  await f.laptop.settles(known.concat(passwords));
  await f.phone.settles(known.concat(passwords));
  const end = await holds(f.phone);
  const same = difference(await holds(f.laptop), end);
  if (same) wrong.push(`the laptop differs from the phone:\n      ${same}`);

  const opens: string[] = [];
  for (const p of passwords) {
    const newcomer = await Phone.fresh("new device");
    await newcomer.connect();
    if ((await newcomer.tries(() => newcomer.sync.unlock(p))) !== "done") continue;
    opens.push(p);
    await newcomer.settles([p]);
    const less = difference(await holds(newcomer), end);
    if (less) wrong.push(`a new device gets something else than the phone has:\n      ${less}`);
  }
  if (opens.length !== 1) wrong.push(`${opens.length} passwords open the folder`);
  return { end, wrong };
}

const [scope, only] = process.argv.slice(2);
const every = scope === "all";
let runs = 0;

for (const action of ACTIONS) {
  if (only && action.name !== only) continue;
  section(`[interrupted] ${action.name}`);
  const passwords = action.passwords ?? [PASSWORD];
  const start = async (): Promise<Family> => {
    const f = await family();
    await action.before?.(f);
    return f;
  };

  // The two ends that are fine: as if it was never tapped, and as if nothing went wrong.
  const undone = await start();
  const before = await holds(undone.phone);
  const never = await afterwards(undone, passwords);
  const whole = await start();
  whole.phone.life.watch();
  const outcome = await whole.phone.tries(() => action.act(whole));
  const steps: Step[] = whole.phone.life.steps;
  const after = await holds(whole.phone);
  const all = await afterwards(whole, passwords);
  ok(outcome === "done" && never.wrong.length + all.wrong.length === 0, `works when nothing goes wrong (${steps.length} steps)`);
  if (action.rent) {
    const paid = all.end.flatMap((l) => (l.startsWith("transactions") && l.includes('"Flat"') ? [JSON.parse(l.slice(13)) as Transaction] : []));
    ok(paid.map((t) => `${t.date} ${t.amount}`).sort().join(", ") === action.rent, `the payments are ${action.rent}`);
  }
  if (action.undoes) ok(difference(all.end, never.end) === "", "what it took back is offered again, and the devices end up with it");

  const problems: string[] = [];
  let turn = 0;
  for (const [at, step] of steps.entries()) {
    const faults: readonly Fault[] = step.kind === "write" ? WRITE_FAULTS : REQUEST_FAULTS;
    const plans = faults.flatMap((fault) => (fault.startsWith("closed") || fault === "answer lost" ? [false] : [false, true]).map((forGood) => ({ fault, forGood })));
    for (const { fault, forGood } of every ? plans : [plans[turn++ % plans.length]]) {
      runs++;
      const f = await start();
      const { phone } = f;
      const say = (what: string): void => void problems.push(`${step.what} (step ${at + 1}), ${fault}${forGood ? " from then on" : ""}: ${what}`);
      try {
        phone.life.watch(at, fault, forGood);
        const how = await phone.tries(() => action.act(f));
        if (!phone.life.struck) say("this step was never reached");
        if (how === "stuck") say("the app hangs");
        const now = await holds(phone);
        if (difference(now, before) && difference(now, after)) say(`neither before nor after:\n      ${difference(now, after)}`);
        if (how !== "closed" && difference(lines(phone.store.getState() as never), now)) say("the screen shows something else than what is stored");
        // Half of the time the app is closed after it failed, half of the time it stays open.
        if (how === "done" && action.passwords && !(await opensWith(NEW_PASSWORD))) say("it said that the password is new, and it doesn't open the folder");
        if (how === "closed" || turn % 2 === 0) await phone.reopen();
        const { end, wrong } = await afterwards(f, passwords);
        wrong.forEach(say);
        if (difference(end, never.end) && difference(end, all.end)) say(`the family ends up with something else:\n      ${difference(end, all.end)}`);
      } catch (e) {
        say(e instanceof Error ? (e.stack ?? e.message) : String(e));
      }
    }
  }
  problems.slice(0, 10).forEach((p) => console.error(`    ${p}`));
  ok(problems.length === 0, `stopped or failing at any of them, the data is as before or as after, and the devices agree (${problems.length} problems)`);
}

async function opensWith(password: string): Promise<boolean> {
  const p = await Phone.fresh("new device");
  await p.connect();
  return (await p.tries(() => p.sync.unlock(password))) === "done";
}

console.log(`\n${runs} interruptions`);
done();
