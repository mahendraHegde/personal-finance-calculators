// One device's account book on a day of 2027, for the tests that follow a recurring payment through a bank's or a
// card's file to the end: the real plan, the real answers, the store, and the app's own look after each change.
// Importing this sets the clock.

import { mock } from "node:test";
import { isAutopayTransaction } from "../src/features/portfolio/domain/autopay";
import { answeredPlan, coveredByAutopay, hintsOf, lookAlikes, NO_ANSWERS, questions, reviewedPlan, withPlan, type Covered, type ReviewState } from "../src/features/portfolio/domain/import/review";
import { notInFile, type NotInFile } from "../src/features/portfolio/domain/import/not-in-file";
import { planTransactionImport, toCanonicalTxnRows, type TxnImportPlan } from "../src/features/portfolio/domain/import/transactions";
import { planRecurring, type RecurringPlan } from "../src/features/portfolio/domain/recurring";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, RecurringRule, Transaction } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioState, type PortfolioStore } from "../src/features/portfolio/state/store";
import { importEffect, notInFileText } from "../src/features/portfolio/ui/import-figures";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { ruleFrom, startChoices } from "../src/features/portfolio/ui/recurring-form";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import type { StorageAdapter } from "../src/lib/storage/types";
import { parseCsvTable } from "../src/lib/util/csv";

/** A line of a bank's file. A minus is money out. */
export type Row = readonly [day: string, note: string, amount: number];

export const goTo = (day: string): void => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${day}T10:00:00.000Z`) });
};
/** A minute goes by, as two things done one after the other have two times. */
export const later = (): void => mock.timers.setTime(Date.now() + 60_000);
goTo("2027-03-10");

/** An answer for a group of rows, but for those with these numbers. */
export const group = <T extends string>(answer: T, ...except: number[]): { answer: T; except: ReadonlySet<number> } => ({ answer, except: new Set(except) });
export const answers = (over: Partial<ReviewState> = {}): ReviewState => ({ ...NO_ANSWERS, count: "yes", ...over });
/** 100,000 in the bank at the start of 2027, and nothing owed on a card. */
export const account = (id: string, over: Partial<Account> = {}): Account => ({
  id, name: id, type: "bank", currency: "INR", personId: "p1", openingBalance: over.type === "creditcard" ? 0 : 100_000, openingBalanceDate: "2027-01-01", ...over,
});
export const typedBy = (id: string, date: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id, date, type: "expense", accountId: "Bank", personId: "p1", amount, currency: "INR", note: id, updatedAt: "", ...over,
});
export const ruleOf = (name: string, amount: number, start: string, over: Partial<RecurringRule> = {}): RecurringRule => ({
  id: `recurring:${name.toLowerCase()}`, name, type: "expense", currency: "INR", every: "month", start, terms: [{ from: start, amount, accountId: "Bank", personId: "p1" }], ...over,
});

export class Book {
  constructor(
    readonly store: PortfolioStore,
    public day: string,
    readonly adapter?: StorageAdapter,
  ) {}

  static async on(day: string, accounts: readonly Account[] = [account("Bank")]): Promise<Book> {
    goTo(day);
    const adapter = createMemoryStorage(SCHEMA);
    const store = await createPortfolioStore(adapter);
    await store.saveSettings({ displayCurrency: "INR" });
    await store.savePerson({ id: "p1", name: "Asha" });
    for (const a of accounts) await store.saveAccount(a);
    return new Book(store, day, adapter);
  }

  get state(): PortfolioState {
    return this.store.getState();
  }
  /** What the app does by itself after a change, until there is nothing more to do. */
  look = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await this.store.reconcileAutopay(this.day);
  };
  open = async (day: string): Promise<void> => {
    goTo(day);
    this.day = day;
    await this.look();
  };
  rule = async (r: RecurringRule): Promise<void> => {
    await this.store.saveRecurring(r, this.state.recurring.find((x) => x.id === r.id));
    await this.look();
  };
  type = async (t: Transaction): Promise<void> => {
    await this.store.saveTransaction(t);
    await this.look();
  };
  /** The price from a payment on, by the form of the rule. */
  price = async (id: string, amount: number, from: string): Promise<void> => {
    const { accounts, recurring, transactions } = this.state;
    const is = recurring.find((r) => r.id === id)!;
    const terms = is.terms[is.terms.length - 1]!;
    if (!startChoices(is, transactions, this.day).includes(from)) throw new Error(`the form doesn't offer ${from}`);
    const now = ruleFrom({ type: is.type, name: is.name, amount: String(amount), every: is.every, start: is.start, end: is.end ?? "", accountId: terms.accountId, personId: "p1", members: [], from, typed: ["amount"] }, { id, accounts, was: is, recorded: true, today: this.day });
    await this.rule(now!);
  };

  balance = (id = "Bank"): number => figuresOf(this.state, this.day).balances.get(id) ?? Number.NaN;
  /** The entries of an account from a day on: "01-05 Netflix 649", with a star when a file has it too. */
  entries = (from = "2027-01-01", id = "Bank"): string =>
    this.state.transactions
      .filter((t) => t.date >= from && (t.accountId === id || t.transferToAccountId === id))
      .sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1))
      .map((t) => `${t.date.slice(5)} ${t.note} ${t.amount}${t.importedAs?.length ? "*" : ""}`)
      .join(", ");
  settled = (id = this.state.recurring[0]!.id): string => JSON.stringify(this.state.recurring.find((r) => r.id === id)!.settled ?? {});
  recurring = (): RecurringPlan => planRecurring(this.state.recurring, this.state.accounts, this.state.transactions, this.day, this.state);
  /** What the screen asks: "ask Netflix 2027-03-05", "stray Netflix 2027-03-05 same". */
  asks = (): string => {
    const p = this.recurring();
    return [...p.asks.map((a) => `ask ${a.rule.name} ${a.due}`), ...p.strays.map((s) => `stray ${s.rule.name} ${s.due} ${s.other && isAutopayTransaction(s.other) ? "autopay" : s.why}`)].join(", ");
  };

  plan = (rows: readonly Row[], id = "Bank"): TxnImportPlan => {
    const csv = ["Date,Note,Amount", ...rows.map(([day, note, amount]) => `${day.split("-").reverse().join("/")},${note},${amount}`)].join("\n");
    const { rows: read, skipped } = toCanonicalTxnRows(parseCsvTable(csv), { date: "Date", amount: "Amount", note: "Note" }, { dayFirst: true, mode: "sign", expenseIsNegative: true });
    const { accounts, people, categories, transactions, settings, recurring } = this.state;
    return planTransactionImport(read, {
      defaultAccountId: id, defaultPersonId: "p1", defaultCurrency: "INR", newAccountType: "bank",
      accounts, people, categories, transactions, recurring, parseSkipped: skipped, deletions: settings.deletions,
    });
  };
  covered = (plan: TxnImportPlan, r: ReviewState): Covered => {
    const said = reviewedPlan(plan, r);
    return coveredByAutopay(this.state, { ...withPlan(this.state, said), fx: this.state.fx }, this.day, hintsOf(this.state, said), r.older);
  };
  private ready(plan: TxnImportPlan, r: ReviewState): TxnImportPlan {
    const covered = this.covered(plan, r);
    const ready = answeredPlan(plan, r, covered);
    if (!ready) throw new Error(`still asked: ${[...questions(plan, r, covered)].join()}`);
    return ready;
  }
  /** What the review says that `id`'s balance will be. */
  promised = (rows: readonly Row[], over: Partial<ReviewState> = {}, of = "Bank", id = "Bank"): number => {
    const ready = this.ready(this.plan(rows, of), answers(over));
    return importEffect(this.state, withPlan(this.state, ready), this.day, hintsOf(this.state, ready)).moves.find((m) => m.account.id === id)?.after ?? this.balance(id);
  };
  /** Brings the file in, and lets the app look. Gives the import's id, for the undo. */
  brings = async (rows: readonly Row[], over: Partial<ReviewState> = {}, id = "Bank"): Promise<string> => {
    const { batch } = await this.store.applyTransactionImport(this.ready(this.plan(rows, id), answers(over)), { label: "file.csv" });
    await this.look();
    return batch!.id;
  };
  undo = async (batch: string): Promise<void> => {
    await this.store.undoImportBatch(batch);
    await this.look();
  };
  /** The questions about look-alikes: "RENT PAID 02-07 = Rent 02-01". */
  alike = (rows: readonly Row[]): string =>
    lookAlikes(this.plan(rows), answers()).map(({ row, stored }) => `${row.note} ${row.date.slice(5)} = ${stored.note} ${stored.date.slice(5)}`).join(", ");
  missing = (rows: readonly Row[], over: Partial<ReviewState> = {}): NotInFile[] => {
    const plan = this.plan(rows);
    const r = answers(over);
    return notInFile(plan, r, reviewedPlan(plan, r, this.covered(plan, r)), this.state, this.day);
  };
  /** The boxes of the review, each with its lines and its advice. */
  says = (rows: readonly Row[], over: Partial<ReviewState> = {}): string[] => notInFileText(this.missing(rows, over)).map((b) => [b.title, ...b.lines, b.advice].join("\n"));
}
