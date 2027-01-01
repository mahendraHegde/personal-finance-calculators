// The check after every step that changes data: nothing lost, nothing doubled, nothing that points
// at something gone, and every balance as worked out by hand. A journey keeps a `Book`, the way a
// careful person would on paper, and changes it by hand with every step.

import { stripVTControlCharacters } from "node:util";
import { expect, test } from "@playwright/test";
import type { Device, Row, Stored } from "./devices";
import { close, dialog, go, listHoldings, NET_WORTH, openHolding, type Screen, shownValue } from "./screens";

export interface Book {
  /** What each account must show, in its own currency. */
  balances: Record<string, number>;
  /** Every entry by its note, with its amount, or the amounts of several with the same note. */
  entries: Record<string, number | number[]>;
  /** What else is known of an entry, by its note. */
  details?: Record<string, { date?: string; account?: string; category?: string }>;
  /** Every recurring expense and income by its name, with its payments that are there: the amount by the
   *  date it was due, as in "2026-12-05", or "2026-12-05 paid 2026-12-07" when its entry has another date.
   *  Each of them is an entry with that name as its note, and isn't written down under `entries` again.
   *  Any other recurring one on the device is one too many. */
  recurring?: Record<string, Record<string, number>>;
  /** What each investment is worth, in its own currency. */
  investments?: Record<string, number>;
  /** All investments, with their whole history. Any other one on the device is one too many. */
  holdings?: Record<string, Position>;
  /** What each person has, all together, in US dollars. */
  netWorth?: Record<string, number>;
}

/** An investment as worked out by hand, in its own currency. */
export interface Position {
  /** Null when nothing says what it is worth, or when it isn't counted. */
  value: number | null;
  /** The person stopped following it: its records stay, and it counts for nothing. */
  stopped?: boolean;
  /** All that was ever paid for it, fees included. */
  paid: number;
  /** Units held now, when it has units. Null when the app must say that it can't know how many. */
  units?: number | null;
  /** Everything that happened to it, the oldest first, as in "2026-11-05 buy 10 x 100 fee 5". */
  history: string[];
  /** The values typed for it or read by the app, as in "2026-12-15 1500", when they are known. */
  values?: string[];
}

/** The first amount of money in a text: "₹49,500 ($618.75)" is 49500, "-$20.50" is -20.5. */
export function money(text: string): number {
  const found = /([-\u2212]?)\s*(?:[A-Z]{3}\s*|[₹$€£฿])([\d,]+(?:\.\d+)?)/.exec(text);
  if (!found) throw new Error(`No amount in "${text}"`);
  return Number(found[2].replaceAll(",", "")) * (found[1] ? -1 : 1);
}

/** What Manage shows for each of these accounts. */
export async function shownBalances(d: Screen, names: string[]): Promise<Record<string, number>> {
  await openBalances(d);
  return readBalances(d, names);
}

async function openBalances(d: Screen): Promise<void> {
  await go(d, "Manage");
  const main = d.page.getByRole("main");
  const show = main.getByRole("button", { name: "Show balances" });
  const hide = main.getByRole("button", { name: "Hide balances" });
  await show.or(hide).waitFor();
  if (await show.isVisible()) await show.click();
  await hide.waitFor();
}

async function readBalances(d: Screen, names: string[]): Promise<Record<string, number>> {
  const rows = await d.page.getByRole("main").getByRole("listitem").allInnerTexts();
  return Object.fromEntries(
    names.map((name) => {
      const row = rows.filter((r) => r.trimStart().startsWith(name));
      if (row.length !== 1) throw new Error(`Manage has ${row.length} rows for ${name}`);
      return [name, money(row[0])];
    }),
  );
}

/** The app leaves out the cents of a large amount, so the figure on paper does too. */
const asShown = (amount: number): number => (Math.abs(amount) >= 1000 ? Math.round(amount) : Math.round(amount * 100) / 100);

/** What each of these people has, as the Dashboard adds it up. */
async function readNetWorth(d: Screen, people: string[]): Promise<Record<string, number>> {
  await go(d, "Dashboard");
  const main = d.page.getByRole("main");
  const eye = main.getByRole("button", { name: NET_WORTH });
  if ((await eye.getAttribute("aria-expanded")) === "false") await eye.click();
  await main.getByText("By family member", { exact: true }).waitFor();
  const text = await main.innerText();
  return Object.fromEntries(people.map((name) => [name, money(new RegExp(`By family member[^]*?\\n${name}\\s+(.*)`).exec(text)?.[1] ?? "")]));
}

/** A record of an investment in words. */
function written(e: Row): string {
  const n = (x: unknown): string => String(Number(Number(x).toFixed(6)));
  const what = e.units === undefined ? n(e.amount) : e.price === undefined ? `${n(e.units)} for ${n(e.amount)}` : `${n(e.units)} x ${n(e.price)}`;
  return `${String(e.date)} ${e.type === "valuation" ? "" : `${String(e.type)} `}${what}${e.fee ? ` fee ${n(e.fee)}` : ""}`;
}

/** The investments that are stored, by name, with their history and values. */
function positions({ holdings, holdingEvents }: Stored): Record<string, { history: string[]; values: string[] }> {
  const of = (id: string, values: boolean): string[] =>
    Object.values(holdingEvents)
      .filter((e) => e.holdingId === id && (e.type === "valuation") === values)
      .map(written)
      .sort();
  return Object.fromEntries(Object.values(holdings).map((h) => [String(h.name), { history: of(h.id, false), values: of(h.id, true) }]));
}

/** What an investment's own window says. */
async function shownPosition(d: Screen, name: string, stopped = false): Promise<Pick<Position, "value" | "paid" | "units">> {
  if (stopped) await listHoldings(d, "All (incl. closed)");
  await openHolding(d, name);
  const text = await dialog(d).innerText();
  await close(d);
  if (stopped) await listHoldings(d, "Active (held)");
  const figure = (label: string): string | undefined => new RegExp(`^${label}\\s+(.*)$`, "m").exec(text)?.[1];
  const [value, units] = [figure("Value(?: \\(.*\\))?") ?? "", figure("Units held")];
  return { value: value === "\u2014" ? null : money(value), paid: money(figure("Invested") ?? ""), ...(units ? { units: units === "not known" ? null : Number(units.replaceAll(",", "")) } : {}) };
}

/** Every investment is there once, with its history as in the book, and its own window shows what
 *  that comes to. */
async function holdsInvestments(book: Record<string, Position>, d: Device, when: string): Promise<void> {
  const all = await d.stored();
  expect(Object.values(all.holdings).map((h) => h.name).sort(), `investments stored on ${d.name} ${when}`).toEqual(Object.keys(book).sort());
  const stored = positions(all);
  for (const [name, { value, stopped, paid, units, history, values }] of Object.entries(book)) {
    expect(stored[name], `the history of ${name} on ${d.name} ${when}`).toMatchObject({ history: [...history].sort(), ...(values ? { values: [...values].sort() } : {}) });
    const shown = await shownPosition(d, name, stopped);
    expect(shown, `${name} on ${d.name} ${when}`).toEqual({
      value: value === null ? null : asShown(value),
      paid: asShown(paid),
      ...(units === undefined ? {} : { units }),
    });
  }
}

/** The recurring payment that an entry's id names: its rule, and the date it was due. */
function dueOf(entry: Row): { rule: string; due: string } | undefined {
  const [, rule, due] = /^(recurring:.+):(\d{4}-\d\d-\d\d)$/.exec(entry.id) ?? [];
  return rule ? { rule, due } : undefined;
}

/** The recurring expenses and income that are stored, each with its payments as in a `Book`. */
function recurring({ recurring: rules, transactions }: Stored): NonNullable<Book["recurring"]> {
  const found: NonNullable<Book["recurring"]> = Object.fromEntries(Object.values(rules).map((r) => [String(r.name), {}]));
  for (const t of Object.values(transactions)) {
    const of = dueOf(t);
    if (!of) continue;
    const name = String(rules[of.rule]?.name ?? "a rule that is gone");
    (found[name] ??= {})[t.date === of.due ? of.due : `${of.due} paid ${String(t.date)}`] = Number(t.amount);
  }
  return found;
}

/** Recurring payments that are there twice, and entries that stand for more than one. An entry that was
 *  typed by hand, or came from a file, can be the payment of a date: then the app has none of its own. Where
 *  the rule names its own entry, the person has said that another one like it is a payment as well. */
export function doubled({ recurring: rules, transactions }: Stored): string[] {
  const found: string[] = [];
  const names = Object.values(rules).map((r) => String(r.name));
  for (const name of new Set(names)) if (names.indexOf(name) !== names.lastIndexOf(name)) found.push(`"${name}" is there twice`);
  const standsFor = new Map<string, string>();
  for (const rule of Object.values(rules)) {
    for (const [due, id] of Object.entries((rule.settled ?? {}) as Record<string, string>)) {
      if (!(id in transactions)) continue;
      const payment = `"${String(rule.name)}" of ${due}`;
      const own = `${rule.id}:${due}`;
      if (id !== own && own in transactions) found.push(`${payment} has two entries`);
      if (standsFor.has(id)) found.push(`"${String(transactions[id].note)}" is both ${standsFor.get(id)} and ${payment}`);
      standsFor.set(id, payment);
    }
  }
  return found;
}

/** Records that name another record which isn't there. */
export function dangling(all: Stored): string[] {
  const found: string[] = [];
  const check = (what: string, rows: Record<string, Row>, field: string, into: keyof Stored, read = (r: Row) => r[field]): void => {
    for (const row of Object.values(rows)) {
      const id = read(row);
      if (typeof id === "string" && id !== "shared" && !(id in all[into])) found.push(`${what} "${String(row.note ?? row.name ?? row.id)}" has a ${field} that is gone`);
    }
  };
  for (const owned of ["accounts", "transactions", "holdings"]) check(owned, all[owned], "personId", "people");
  for (const field of ["accountId", "transferToAccountId"]) check("transactions", all.transactions, field, "accounts");
  for (const field of ["accountId", "cashAccountId"]) check("holdings", all.holdings, field, "accounts");
  check("transactions", all.transactions, "categoryId", "categories");
  check("categories", all.categories, "parentId", "categories");
  check("holdingEvents", all.holdingEvents, "holdingId", "holdings");
  check("accounts", all.accounts, "fromAccountId", "accounts", (r) => (r.autopay as { fromAccountId?: string } | undefined)?.fromAccountId);
  check("transactions", all.transactions, "recurring payment", "recurring", (t) => dueOf(t)?.rule);
  // What a recurring payment is, from each date on that something about it changed.
  const terms = Object.fromEntries(Object.values(all.recurring).flatMap((r) => (r.terms as object[]).map((t, i) => [`${r.id} ${i}`, { ...t, id: r.id, name: r.name }])));
  check("recurring", terms, "accountId", "accounts");
  check("recurring", terms, "personId", "people");
  check("recurring", terms, "categoryId", "categories");
  const gone = (r: Row): string | undefined => (r.sharedWith as string[] | undefined)?.find((id) => !(id in all.people));
  for (const [what, rows] of [["transactions", all.transactions], ["recurring", terms]] as const) check(what, rows, "share of a person", "people", gone);
  return found;
}

/** The records that all devices share. The rest (settings, rates, import history) is each one's own. */
export const records = ({ people, accounts, categories, transactions, recurring, holdings, holdingEvents }: Stored): Stored => ({
  people,
  accounts,
  categories,
  transactions,
  recurring,
  holdings,
  holdingEvents,
});

/** One look at a device: its entries, balances and investments are those of the book, and nothing
 *  points at something that is gone. */
export async function holds(book: Book, d: Device, when = "now"): Promise<void> {
  const payments = Object.entries(book.recurring ?? {}).map(([name, paid]): [string, number[]] => [name, Object.values(paid)]);
  const lines = [...Object.entries(book.entries), ...payments].flatMap(([note, amounts]) => [amounts].flat().map((amount) => `${note}: ${amount}`));
  const onPaper = Object.fromEntries(Object.entries(book.balances).map(([name, amount]) => [name, asShown(amount)]));
  // Polled, as the app may still be at work: a card's payment follows its statement by itself.
  const stored = async (): Promise<string[]> =>
    Object.values((await d.stored()).transactions).map((t) => `${String(t.note)}: ${String(t.amount)}`);
  await expect.poll(async () => (await stored()).sort(), `entries on ${d.name} ${when}`).toEqual(lines.sort());
  const all = await d.stored();
  expect(recurring(all), `recurring payments on ${d.name} ${when}`).toEqual(book.recurring ?? {});
  expect(doubled(all), `recurring payments counted twice on ${d.name} ${when}`).toEqual([]);
  const { transactions, accounts, categories } = all;
  for (const [note, known] of Object.entries(book.details ?? {})) {
    const found = Object.values(transactions).filter((t) => t.note === note);
    expect(found.length, `entries "${note}" on ${d.name} ${when}`).toBeGreaterThan(0);
    for (const t of found) {
      const more = { date: t.date, account: accounts[String(t.accountId)]?.name, category: categories[String(t.categoryId)]?.name };
      expect(more, `"${note}" on ${d.name} ${when}`).toMatchObject(known);
    }
  }
  await openBalances(d);
  await expect.poll(() => readBalances(d, Object.keys(book.balances)), `balances on ${d.name} ${when}`).toEqual(onPaper);
  const worth: Record<string, number> = {};
  for (const name of Object.keys(book.investments ?? {})) worth[name] = money(await shownValue(d, name));
  expect(worth, `investments on ${d.name} ${when}`).toEqual(book.investments ?? {});
  if (book.holdings) await holdsInvestments(book.holdings, d, when);
  const people = Object.fromEntries(Object.entries(book.netWorth ?? {}).map(([name, amount]) => [name, asShown(amount)]));
  if (book.netWorth) await expect.poll(() => readNetWorth(d, Object.keys(people)), `net worth on ${d.name} ${when}`).toEqual(people);
  expect(dangling(await d.stored()), `what is left behind on ${d.name}`).toEqual([]);
}

/** Check one device, or several that must hold the same. Each is looked at twice: as it is, and
 *  after the app was loaded again, which shows what was really stored. */
export async function safe(book: Book, ...devices: Device[]): Promise<void> {
  await test.step(`nothing lost or doubled on ${devices.map((d) => d.name).join(" and ")}`, async () => {
    await Promise.all(
      devices.map(async (d) => {
        await holds(book, d);
        await d.reload();
        await holds(book, d, "after loading the app again");
      }),
    );
    const [first, ...others] = await Promise.all(devices.map((d) => d.stored()));
    for (const [i, other] of others.entries()) expect(records(other), `${devices[i + 1].name} holds the same as ${devices[0].name}`).toEqual(records(first));
  });
}

/** A check the app doesn't pass yet because of a known bug (docs/BUGS.md). It says what is RIGHT.
 *  While the bug is there it holds the journey up no more than a note would; the day the bug is
 *  fixed it fails, so that it is made a plain check and guards the fix from then on. Only the
 *  check itself may fail: a step before it that breaks still breaks the journey. A check that has
 *  to wait for the app polls for `SOON`, since with the bug it waits in vain every time. */
export async function untilFixed(bug: `BUG-${number}`, right: () => void | Promise<void>): Promise<void> {
  try {
    await right();
  } catch (e) {
    if (!(e instanceof Error && "matcherResult" in e)) throw e;
    // What it saw goes in the report: a check can also fail for another reason than its bug.
    test.info().annotations.push({ type: "known bug", description: `${bug}: ${stripVTControlCharacters(e.message)}` });
    return;
  }
  throw new Error(`${bug} seems to be fixed. Take this check out of untilFixed(), so that it guards the fix.`);
}

export const SOON = { timeout: 3_000 };
