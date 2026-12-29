// What a person does with recurring expenses and income, under "Recurring" on the Transactions screen,
// and what is said there. The names in quotes are the ones on the screen, as in screens.ts.

import { expect, type Locator } from "@playwright/test";
import { money } from "./safety";
import { button, choice, dialog, type Entry, field, fillEntry, finish, go, openEntry, pick, type Screen, toEntries } from "./screens";

const main = (d: Screen): Locator => d.page.getByRole("main");

/** The list of recurring expenses and income. */
export async function toList(d: Screen): Promise<void> {
  await go(d, "Transactions");
  const tab = d.page.getByRole("tablist", { name: "Show" }).getByRole("tab", { name: "Recurring", exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

export interface NewRule {
  type?: "Expense" | "Income";
  name: string;
  amount: string;
  every?: "Every week" | "Every month" | "Every 3 months" | "Every year";
  first: string;
  last?: string;
  account: string;
  category?: string;
  /** Whose it is, when that isn't the account's holder. */
  person?: string;
  /** Split equally between these people. */
  between?: string[];
}

/** Fill in the open form, only what is given. */
export async function fillRule(d: Screen, r: Partial<NewRule>): Promise<void> {
  if (r.type) await choice(d, "Type").selectOption({ label: r.type });
  if (r.name) await field(d, "Name").fill(r.name);
  if (r.account) await pick(choice(d, "Account"), r.account);
  if (r.amount) await field(d, "Amount").fill(r.amount);
  if (r.every) await choice(d, "Repeats").selectOption({ label: r.every });
  if (r.first) await field(d, "First payment").fill(r.first);
  if (r.last) await field(d, "Last payment (optional)").fill(r.last);
  if (r.category) await choice(d, "Category").selectOption({ label: r.category });
  if (r.person) await choice(d, "Person").selectOption({ label: r.person });
  if (r.between) {
    await choice(d, "Person").selectOption({ label: "Split between\u2026" });
    const people = dialog(d).getByRole("group", { name: "Split equally between" });
    for (const name of r.between) {
      await button(people, name).click();
      await expect(button(people, name)).toHaveAttribute("aria-pressed", "true");
    }
  }
}

/** What the open form says that saving does. */
export const whatItDoes = (d: Screen): Locator => dialog(d).getByRole("status", { name: "What this does" });

/** Open the form for a new one and fill it in. Save is still to be pressed. */
export async function startRule(d: Screen, r: NewRule): Promise<void> {
  await toList(d);
  await button(d.page, "+ Add recurring").first().click(); // the empty list has one more
  await dialog(d).getByRole("heading", { name: "Add recurring" }).waitFor();
  await fillRule(d, r);
}

export async function addRule(d: Screen, r: NewRule): Promise<void> {
  await startRule(d, r);
  await finish(d, "Save");
}

/** The line of one in the list. */
export const ruleRow = (d: Screen, name: string): Locator => main(d).getByRole("listitem").filter({ has: d.page.getByRole("button", { name, exact: true }) });

/** What the list says in one of its parts, one text for each line. */
export async function listed(d: Screen, part: "Active" | "Paused" | "Stopped"): Promise<string[]> {
  await toList(d);
  const lines = await main(d).getByRole("list", { name: part, exact: true }).getByRole("listitem").allInnerTexts();
  return lines.map((line) => line.replace(/\s+/g, " ").trim());
}

/** The names in each part of the list, in the order of the alphabet. */
export async function parts(d: Screen): Promise<{ active: string[]; paused: string[]; stopped: string[] }> {
  await toList(d);
  const names = async (part: string): Promise<string[]> => {
    const lines = main(d).getByRole("list", { name: part, exact: true }).getByRole("listitem");
    return (await lines.getByRole("button").allInnerTexts()).map((name) => name.trim()).sort();
  };
  return { active: await names("Active"), paused: await names("Paused"), stopped: await names("Stopped") };
}

/** What the active ones come to in a month, as the list says it. */
export async function aMonth(d: Screen): Promise<{ expenses?: number; income?: number }> {
  const text = (await main(d).innerText()).replace(/\s+/g, " ");
  const read = (what: string): number | undefined => {
    const [, amount] = new RegExp(`${what} (\\S+) a month`).exec(text) ?? [];
    return amount === undefined ? undefined : money(amount);
  };
  return { expenses: read("Expenses"), income: read("Income") };
}

/** Pick one thing only in a filter, by the name of its field and the start of its own, or everything again. */
export async function only(d: Screen, filter: "Owner" | "Account" | "Recurring", what: string | null): Promise<void> {
  const picked = button(main(d), filter);
  const more = main(d).getByRole("button", { name: /^Filters/ });
  await picked.or(more).first().waitFor();
  if (!(await picked.isVisible())) await more.click();
  await picked.click();
  await button(dialog(d), what === null ? "All" : new RegExp(`^Only ${what}`)).click();
  await finish(d, "Done");
}

/** What the list of entries says about those it shows: how many, and what they come to. To be polled after a
 *  filter was changed: the list follows a moment later. */
export async function shownEntries(d: Screen): Promise<{ entries: number; income: number; expenses: number }> {
  const text = (await main(d).innerText()).replace(/\s+/g, " ");
  const totals = /Income (\S+) Expenses (\S+) Net /.exec(text);
  const [income, expenses] = totals ? [money(totals[1]), money(totals[2])] : [NaN, NaN]; // not there yet
  return { entries: Number(/([\d,]+) transactions? /.exec(text)?.[1].replaceAll(",", "") ?? 0), income, expenses };
}

/** The year that the list of entries shows. */
export const showYear = (d: Screen, year: string): Promise<unknown> => main(d).getByRole("combobox").filter({ hasText: "All years" }).selectOption({ label: year });

/** Open the window of one, by its name. */
export async function openRule(d: Screen, name: string): Promise<void> {
  await toList(d);
  await ruleRow(d, name).getByRole("button", { name, exact: true }).click();
  await dialog(d).getByRole("heading", { name, exact: true }).waitFor();
}

/** Pause it, resume it or start it again. That is done at once. */
export async function turn(d: Screen, name: string, how: "Pause" | "Resume" | "Start again"): Promise<void> {
  await openRule(d, name);
  await finish(d, how);
}

/** Open the question that comes before one is stopped, with the last day on which it was paid. */
export async function askToStop(d: Screen, name: string, last?: string): Promise<void> {
  await openRule(d, name);
  await button(dialog(d), "Stop").click();
  await dialog(d).getByRole("heading", { name: `Stop ${name}?` }).waitFor();
  if (last) await field(d, "Last payment on or before").fill(last);
}

/** Press a button that also closes the window under the one it is in. */
async function finishAll(d: Screen, name: string): Promise<void> {
  await button(dialog(d), name).click();
  await expect(d.page.getByRole("dialog")).toHaveCount(0);
}

export async function stop(d: Screen, name: string, last?: string): Promise<void> {
  await askToStop(d, name, last);
  await finishAll(d, "Stop it");
}

/** Delete one that has no entries. */
export async function deleteRule(d: Screen, name: string): Promise<void> {
  await openRule(d, name);
  await button(dialog(d), "Delete").click();
  await dialog(d).getByRole("heading", { name: `Delete ${name}?` }).waitFor();
  await finishAll(d, "Delete");
}

/** Change what one costs, or something else about it, starting with one of its payments, or with the next. */
export async function changeRule(d: Screen, name: string, r: Partial<NewRule>, from?: string): Promise<void> {
  await openRule(d, name);
  await button(dialog(d), "Edit").click();
  await dialog(d).getByRole("heading", { name: "Edit recurring" }).waitFor();
  await fillRule(d, r);
  if (from) await pick(choice(d, "Starting with the payment of"), from);
  await finishAll(d, "Save");
}

/** The entries of one, all of them. */
export async function showPayments(d: Screen, name: string): Promise<void> {
  await openRule(d, name);
  await finish(d, "Show payments");
  await expect(d.page.getByRole("tab", { name: "Entries", exact: true })).toHaveAttribute("aria-selected", "true");
}

/** Open the form of one of its entries, found by its date as it stands in the list. */
export async function openPayment(d: Screen, name: string, day: string): Promise<void> {
  await showPayments(d, name);
  await main(d).getByRole("listitem").filter({ hasText: name }).filter({ hasText: day }).click();
  await dialog(d).getByRole("heading", { name: "Edit transaction" }).waitFor();
}

export async function changePayment(d: Screen, name: string, day: string, e: Entry): Promise<void> {
  await openPayment(d, name, day);
  await fillEntry(d, e);
  await finish(d, "Save");
}

export async function deletePayment(d: Screen, name: string, day: string): Promise<void> {
  await openPayment(d, name, day);
  await finish(d, "Delete");
}

/** From an entry typed by hand to the form of a recurring one like it. */
export async function makeRecurring(d: Screen, note: string): Promise<void> {
  await openEntry(d, note);
  await button(dialog(d), "Make it recurring").click();
  await dialog(d).getByRole("heading", { name: "Add recurring" }).waitFor();
}

/** What the app wants to know about a payment, on the Transactions screen. */
export const questions = (d: Screen): Locator => main(d).getByRole("list", { name: "Questions about recurring payments" }).getByRole("listitem");

/** Answer what is asked about the payment of one day, and wait until it isn't asked any more. */
export async function settle(d: Screen, name: string, day: string, how: "Yes, the same" | "No, add it" | "No, keep both" | "Delete it" | "Keep it"): Promise<void> {
  await toEntries(d);
  const question = questions(d).filter({ hasText: name }).filter({ hasText: day });
  const rest = button(main(d), /^Show all \d+$/); // only the first few are shown
  await questions(d).first().waitFor();
  if (await rest.isVisible()) await rest.click();
  if (how === "Yes, the same" || how === "No, add it") await expect(question).toContainText("Is this the same payment?");
  await button(question, how).click();
  await expect(question).toHaveCount(0);
}

/** Nothing is asked on the Transactions screen. To be used once something else was seen that the same look at
 *  what is due did, or this passes before the app has looked. */
export async function nothingAsked(d: Screen): Promise<void> {
  await toEntries(d);
  await expect(questions(d)).toHaveCount(0);
}

/** After an opening that added payments: how many, as the app says it. */
export async function added(d: Screen, n: number): Promise<void> {
  await expect(d.page.getByText(new RegExp(`^${n} recurring payments? added`))).toBeVisible();
}
