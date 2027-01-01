// What a person does on the screens, one function per thing they do. The names in quotes are the
// ones on the screen, so a button that is renamed is changed here and nowhere else.

import { readFileSync } from "node:fs";
import { type Dialog, expect, type Locator, type Page } from "@playwright/test";
import { Device } from "./devices";

/** Anything with the app on it: a device, or another tab on one. */
export interface Screen {
  page: Page;
}

export type Tab = "Dashboard" | "Transactions" | "Investments" | "Manage" | "Settings";

/** The dialog in front. In releases before 1.2.0 a dialog doesn't say that it is one: there it is
 *  the box around its × button. (The second half can go once no such release is tested against.) */
export const dialog = (d: Screen): Locator =>
  d.page.getByRole("dialog").or(d.page.getByLabel("Close", { exact: true }).locator("xpath=../..")).last();
export const button = (on: Page | Locator, name: string | RegExp): Locator => on.getByRole("button", { name, exact: true });

/** The Dashboard's card with the figures of today, not the one below it, "Net worth over time". */
export const NET_WORTH = /^Net worth(?! over time)/;

export async function go(d: Screen, tab: Tab): Promise<void> {
  await button(d.page.getByRole("navigation"), tab).click();
}

export async function press(d: Screen, name: string | RegExp): Promise<void> {
  await button(d.page, name).click();
}

/** Press a button of the open dialog, and wait until the dialog has gone. */
export async function finish(d: Screen, name: string | RegExp, within?: number): Promise<void> {
  // This very dialog: another one may be under it, or come after it.
  const open = await dialog(d).elementHandle();
  await button(dialog(d), name).click();
  await open?.waitForElementState("hidden", { timeout: within });
}

/** Answer "OK" to what the browser asks while `act` runs, and return the question. Without this
 *  the answer is "Cancel". */
export async function agree(d: Screen, act: () => Promise<void>): Promise<string> {
  let question = "";
  const yes = (asked: Dialog): void => {
    question = asked.message();
    void asked.accept();
  };
  d.page.on("dialog", yes);
  try {
    await act();
  } finally {
    d.page.off("dialog", yes);
  }
  return question;
}

/** Close the dialog in front with its \u00D7. */
export async function close(d: Screen): Promise<void> {
  const open = await dialog(d).elementHandle();
  await dialog(d).getByLabel("Close", { exact: true }).click();
  await open?.waitForElementState("hidden");
}

/** A slow double press on something that opens a form, in the place where `under` comes up: the form
 *  opens, and nothing else happens. Its button can be pressed a moment later. */
export async function pressTwice(d: Device, opens: Locator, under: Locator): Promise<void> {
  await opens.click();
  const box = (await under.boundingBox())!;
  await close(d);
  const at = await opens.evaluate((el, { x, y, width, height }) => {
    const middle = y + height / 2;
    for (let list = el.parentElement; list; list = list.parentElement) {
      const { top, height: high } = el.getBoundingClientRect();
      list.scrollTop += top + high / 2 - middle;
    }
    // Beside a button of its own, such as "remove": that one does something else.
    const own = [...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect().left).filter((left) => left > x);
    const { left, right } = el.getBoundingClientRect();
    const point = { x: (Math.max(x, left) + Math.min(x + width, right, ...own)) / 2, y: middle };
    return el.contains(document.elementFromPoint(point.x, point.y)) ? point : null;
  }, box);
  if (!at) throw new Error("It can't be scrolled to where the button comes up");
  // Clicks, as a tap close to a small button hits that one.
  await d.frozen(async () => {
    await d.page.mouse.click(at.x, at.y);
    await under.waitFor();
    await d.pass(900); // as slow as a double press can be
    await d.page.mouse.click(at.x, at.y);
  });
  await expect(under, "the form is still there").toBeEnabled();
  await close(d);
}

/** A slow double press on a button, or in one spot, where `first` waits for what the first press does.
 *  The second one hits whatever has come up there by then. No time goes by between `before` and the first one. */
export async function pressSameSpot(d: Device, on: Locator | { x: number; y: number }, first: () => Promise<unknown>, before?: () => Promise<void>): Promise<void> {
  // A press by the mouse waits for nothing, and a button that has just come up is off for a second.
  if ("boundingBox" in on) {
    await expect(on).toBeEnabled();
    await on.scrollIntoViewIfNeeded();
  }
  const { x, y } = "boundingBox" in on ? await middle(on) : on;
  await d.frozen(async () => {
    await before?.();
    await d.page.mouse.click(x, y);
    await first();
    await d.pass(900); // as slow as a double press can be
    await d.page.mouse.click(x, y);
  });
}

export async function middle(of: Locator): Promise<{ x: number; y: number }> {
  const { x, y, width, height } = (await of.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** Scroll what `el` lies in until its middle is at `y`. */
export async function scrollTo(el: Locator, y: number): Promise<void> {
  const off = await el.evaluate((el, y) => {
    const offBy = (): number => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 - y;
    for (let list = el.parentElement; list; list = list.parentElement) list.scrollTop += offBy();
    return offBy();
  }, y);
  if (Math.abs(off) > 1) throw new Error(`It can't be scrolled there: ${off} px are missing`);
}

/** A slow double press on Save in the form that `open` opens, or at once on what else closes it, in the
 *  place where it closes over `under`. `at`: how far down on it, as the bar with the screens hides the rest. */
export async function closeTwice(d: Device, open: () => Promise<void>, how: "Save" | "Close" | "Cancel" | "Not now", under: Locator, at = 0.5): Promise<void> {
  const windows = d.page.getByRole("dialog");
  const before = await windows.count();
  await open();
  const pressed = (await dialog(d).getByRole("button", { name: how, exact: true }).first().boundingBox())!;
  await close(d);
  await scrollTo(under, pressed.y + pressed.height * at);
  const box = (await under.boundingBox())!;
  const [left, right] = [Math.max(pressed.x, box.x), Math.min(pressed.x + pressed.width, box.x + box.width)];
  const spot = { x: (left + right) / 2, y: pressed.y + pressed.height * at };
  if (!(await under.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), spot))) throw new Error(`${how} doesn't close over it`);
  const closed = async (): Promise<void> => {
    await expect(windows).toHaveCount(before);
    expect(await under.boundingBox(), `it is under ${how}`).toEqual(box);
  };
  if (how === "Save") {
    await open();
    await expect(dialog(d).getByRole("button", { name: how, exact: true }), "it can be pressed after a second").toBeEnabled();
  }
  await pressSameSpot(d, spot, closed, how === "Save" ? undefined : open);
}

/** Close a dialog that asks first, because something in it would be lost. */
export async function leave(d: Screen): Promise<void> {
  const open = await dialog(d).elementHandle();
  await dialog(d).getByLabel("Close", { exact: true }).click();
  await dialog(d).getByRole("alertdialog").getByRole("button", { name: "Leave", exact: true }).click();
  await open?.waitForElementState("hidden");
}

export const field = (d: Screen, name: string | RegExp): Locator => dialog(d).getByRole("textbox", { name, exact: typeof name === "string" });
/** A list of the open form, by the start of its name: some names go on with an explanation. */
export const choice = (d: Screen, name: string): Locator => dialog(d).getByRole("combobox", { name: new RegExp(`^${name}`) });

export async function addPerson(d: Screen, name: string): Promise<void> {
  await go(d, "Manage");
  await press(d, "+ Person");
  await field(d, "Name").fill(name);
  await finish(d, "Save");
}

export async function addCategory(d: Screen, name: string): Promise<void> {
  await go(d, "Manage");
  await press(d, "+ Category");
  await field(d, "Name").fill(name);
  await finish(d, "Save");
}

export async function renameCategory(d: Screen, name: string, to: string): Promise<void> {
  await go(d, "Manage");
  await managed(d, name).getByText(name, { exact: true }).click();
  await field(d, "Name").fill(to);
  await finish(d, "Save");
}

/** Delete a category that nothing on this device uses. */
export async function deleteCategory(d: Screen, name: string): Promise<void> {
  await askToDelete(d, name);
  await finish(d, "Delete");
}

export interface NewAccount {
  name: string;
  type?: "bank" | "cash" | "credit card" | "brokerage";
  currency: string;
  /** Money in it at the start, or for a card what is owed. */
  opening?: string;
  asOf?: string;
  /** For cash: who owes it. */
  lentTo?: string;
  /** For a card: the account that pays its statements by itself, the day a statement closes, and
   *  the day of the next month it is paid. */
  autoPay?: { from: string; closes: string; paid: string };
  /** The interest it earns in a year, in percent, credited every month. */
  earns?: string;
}

export async function addAccount(d: Screen, a: NewAccount): Promise<void> {
  await go(d, "Manage");
  await press(d, "+ Account");
  await field(d, "Name").fill(a.name);
  await choice(d, "Type").selectOption({ label: a.type ?? "bank" });
  await choice(d, "Currency").selectOption({ label: a.currency });
  if (a.opening) await field(d, /^(Opening balance|Amount you owe)/).fill(a.opening);
  if (a.asOf) await field(d, "As of (optional)").fill(a.asOf);
  if (a.lentTo) await field(d, "Lent to").fill(a.lentTo);
  if (a.earns) {
    await dialog(d).getByRole("checkbox", { name: /^Earns interest/ }).check();
    await field(d, /^Interest rate/).fill(a.earns);
    await choice(d, "Credited").selectOption({ label: "Monthly" });
  }
  if (a.autoPay) {
    await dialog(d).getByRole("checkbox", { name: "Auto-pay the statement from another account" }).check();
    await pick(choice(d, "Pay from"), a.autoPay.from);
    await field(d, "Statement day").fill(a.autoPay.closes);
    await field(d, "Due day").fill(a.autoPay.paid);
    await dialog(d).getByRole("checkbox", { name: "Next month" }).check();
  }
  await finish(d, "Save");
}

/** A person, account or category in Manage, by the start of its row. */
export const managed = (d: Screen, name: string): Locator =>
  d.page.getByRole("main").getByRole("listitem").filter({ hasText: new RegExp(`^${name}`) });

/** Open the form of a person, account or category in Manage, by the start of its row. */
export async function openManaged(d: Screen, name: string, title: "Edit person" | "Edit account" | "Edit category"): Promise<void> {
  await go(d, "Manage");
  await managed(d, name).getByText(name).first().click();
  await dialog(d).getByRole("heading", { name: title }).waitFor();
}

export async function openAccount(d: Screen, name: string): Promise<void> {
  await go(d, "Manage");
  await managed(d, name).getByText(name).click();
  await dialog(d).getByRole("heading", { name: "Edit account" }).waitFor();
}

/** Set an account to what the bank shows today. */
export async function correctBalance(d: Screen, account: string, bankShows: string): Promise<void> {
  await openAccount(d, account);
  await button(dialog(d), "Correct the balance").click();
  await field(d, /^The bank shows/).fill(bankShows);
  await finish(d, "Record the correction");
}

/** Is the open form ready to be saved? */
export const canSave = (d: Screen): Promise<boolean> => button(dialog(d), "Save").isEnabled();

/** What the app asks before it deletes something in Manage. The question stays open. */
export async function askToDelete(d: Screen, name: string): Promise<string> {
  await go(d, "Manage");
  await button(managed(d, name), "delete").click();
  return (await dialog(d).innerText()).replace(/\s+/g, " ");
}

export interface Entry {
  type?: "Expense" | "Income" | "Transfer";
  date?: string;
  amount?: string;
  account?: string;
  to?: string;
  category?: string;
  note?: string;
  /** The currency the shop charged, when it isn't the account's. */
  paidIn?: string;
  reportingOnly?: boolean;
}

/** Type a date over the one in the field, key by key, as on a phone. */
export async function typeDate(d: Screen, date: string): Promise<void> {
  const box = field(d, "Date");
  await box.press("ControlOrMeta+a");
  await box.pressSequentially(date);
}

/** An option of a list by the start of its text: "City Bank" for "City Bank (INR) · Asha". */
export async function pick(list: Locator, starts: string): Promise<void> {
  const label = await list.getByRole("option").filter({ hasText: new RegExp(`^${starts}`) }).first().textContent();
  await list.selectOption({ label: label ?? starts });
}

/** Fill in the open transaction form, only what is given. */
export async function fillEntry(d: Screen, e: Entry): Promise<void> {
  if (e.type) await choice(d, "Type").selectOption({ label: e.type });
  if (e.account) await pick(choice(d, "Account"), e.account);
  if (e.to) await pick(choice(d, "To account"), e.to);
  if (e.paidIn) await pick(choice(d, "Paid in"), e.paidIn);
  if (e.amount) await field(d, /^Amount \(/).fill(e.amount);
  if (e.date) await field(d, "Date").fill(e.date);
  if (e.category) await choice(d, "Category").selectOption({ label: e.category });
  if (e.note) await field(d, "Note").fill(e.note);
  if (e.reportingOnly) await dialog(d).getByRole("checkbox", { name: /^For reporting only/ }).check();
}

/** Save the form of an entry, and wait until it is stored: releases before 1.2.0 close the form a
 *  moment before that (BUG-33). A person sees it come up in the list before doing the next thing. */
async function saveEntry(d: Screen): Promise<void> {
  if (!(d instanceof Device)) return finish(d, "Save");
  const entries = async (): Promise<string> => JSON.stringify((await d.stored()).transactions);
  const before = await entries();
  await finish(d, "Save");
  await expect.poll(async () => (await entries()) !== before, "the entry is stored").toBe(true);
}

/** The entries, also when the recurring ones were looked at last: that list is on the same screen. */
export async function toEntries(d: Screen): Promise<void> {
  await go(d, "Transactions");
  const add = button(d.page, "+ Add");
  await add.or(button(d.page, "+ Add recurring")).first().waitFor();
  if (!(await add.isVisible())) await d.page.getByRole("tab", { name: "Entries", exact: true }).click();
  await add.waitFor();
}

export async function addEntry(d: Screen, e: Entry): Promise<void> {
  await toEntries(d);
  await press(d, "+ Add");
  await fillEntry(d, e);
  await saveEntry(d);
}

/** The row of an entry in the list, found by its note. */
export const entryRow = (d: Screen, note: string): Locator => d.page.getByRole("main").getByRole("listitem").filter({ hasText: note });

export async function openEntry(d: Screen, note: string): Promise<void> {
  await toEntries(d);
  await entryRow(d, note).click();
  await dialog(d).getByRole("heading", { name: "Edit transaction" }).waitFor();
}

export async function changeEntry(d: Screen, note: string, e: Entry): Promise<void> {
  await openEntry(d, note);
  await fillEntry(d, e);
  await saveEntry(d);
}

/** Delete an entry in its form. The app does it at once. */
export async function deleteEntry(d: Screen, note: string): Promise<void> {
  await openEntry(d, note);
  await finish(d, "Delete");
}

export interface NewHolding {
  name: string;
  currency: string;
  kind: "Equity / ETF" | "Debt / bonds / FD" | "Crypto" | "Real estate";
  /** The dividends, rent or interest are paid out instead of adding to its value. */
  paysOut?: boolean;
  /** CoinGecko's name for the coin, for one with a live price. */
  coin?: string;
  units?: string;
  cost: string;
  since: string;
  value?: string;
  /** The account its buys and sales take money from and pay into. */
  cashThrough?: string;
}

export async function addHolding(d: Screen, h: NewHolding): Promise<void> {
  await go(d, "Investments");
  await press(d, "+ Add holding");
  await field(d, "Name").fill(h.name);
  await choice(d, "Currency").selectOption({ label: h.currency });
  await choice(d, "Asset class").selectOption({ label: h.kind });
  if (h.paysOut) await choice(d, "Dividends").selectOption({ label: "Paid out (income)" });
  // Nobody quotes a price for a flat, so its form doesn't ask where to get one.
  if (h.kind !== "Real estate") await choice(d, "Source").selectOption({ label: h.coin ? "CoinGecko \u2014 crypto" : "None \u2014 I'll enter values manually" });
  if (h.coin) await field(d, /^Ticker|^Coin/).fill(h.coin);
  if (h.units) await field(d, "Quantity (units held)").fill(h.units);
  await field(d, "Total cost (what you paid)").fill(h.cost);
  await field(d, "Since").fill(h.since);
  if (h.value) await field(d, "Current value").fill(h.value);
  if (h.cashThrough) await pick(choice(d, "Its money moves through"), h.cashThrough);
  await finish(d, "Save");
}

export interface NewDeposit {
  name: string;
  currency: string;
  amount: string;
  date: string;
  /** Simple interest, in percent a year: what it is worth is easy to work out by hand. */
  rate: string;
  maturity: string;
}

export async function addDeposit(d: Screen, f: NewDeposit): Promise<void> {
  await go(d, "Investments");
  await press(d, "+ Add holding");
  await field(d, "Name").fill(f.name);
  await choice(d, "Currency").selectOption({ label: f.currency });
  await choice(d, "Asset class").selectOption({ label: "Debt / bonds / FD" });
  await dialog(d).getByRole("checkbox", { name: /^This is a fixed deposit/ }).check();
  await field(d, "Deposit amount").fill(f.amount);
  await field(d, "Deposit date").fill(f.date);
  await field(d, /^Interest rate/).fill(f.rate);
  await choice(d, "Compounding").selectOption({ label: "Simple (no compounding)" });
  await field(d, /^Maturity date/).fill(f.maturity);
  await finish(d, "Save");
}

export async function openHolding(d: Screen, name: string): Promise<void> {
  await go(d, "Investments");
  await d.page.getByRole("main").getByText(name, { exact: true }).click();
  await dialog(d).filter({ hasText: name }).waitFor();
}

export interface Trade {
  type: "Buy" | "Sell" | "Update current value" | "Dividend received";
  date?: string;
  units?: string;
  price?: string;
  amount?: string;
}

/** Record a buy, a sale, income or a new value of a holding. */
export async function trade(d: Screen, holding: string, t: Trade): Promise<void> {
  await openHolding(d, holding);
  await button(dialog(d), "+ Add transaction").click();
  await choice(d, "Type").selectOption({ label: t.type });
  if (t.date) await field(d, "Date").fill(t.date);
  if (t.units) await field(d, "Units").fill(t.units);
  if (t.price) await field(d, /^Price per unit/).fill(t.price);
  if (t.amount) await field(d, /^(Amount|Current value|Value|Total value|What the sale brought in)/).fill(t.amount);
  await finish(d, "Save");
  await close(d); // the holding's own window, which the form was opened from
}

/** What the app says a holding is worth, in words: "\u2014" when it has no value. */
export async function shownValue(d: Screen, name: string): Promise<string> {
  await openHolding(d, name);
  const text = await dialog(d).innerText();
  await close(d);
  return /Value\s*(\S+)/.exec(text)?.[1] ?? "";
}

/** The deposit is due: record on the Dashboard that it paid out into an account. */
export async function recordMaturity(d: Screen, deposit: string, into: string): Promise<void> {
  await go(d, "Dashboard");
  await press(d, `Record maturity of ${deposit}`);
  await pick(choice(d, "Paid into"), into);
  await finish(d, "Settle");
}

/** A deposit that is over was put into a new one, and what is left over went to its bank. */
export async function recordRenewal(d: Screen, deposit: string, into: string, amount: string): Promise<void> {
  await go(d, "Dashboard");
  await press(d, `Record maturity of ${deposit}`);
  await choice(d, "What happened?").selectOption({ label: "Renewed: put into new deposits" });
  await field(d, "Name").fill(into);
  await field(d, /^Amount/).fill(amount);
  await finish(d, "Settle");
}

/** A bank statement as a CSV file, with the account's balance after each row. */
export function statement(before: number, ...rows: [date: string, text: string, out: number, into: number][]): string {
  let balance = before;
  const lines = rows.map(([date, text, out, into]) => {
    balance += into - out;
    return `${date},${text},${out ? out.toFixed(2) : ""},${into ? into.toFixed(2) : ""},${balance.toFixed(2)}`;
  });
  return ["Date,Narration,Withdrawal,Deposit,Balance", ...lines].join("\n") + "\n";
}

/** Pick a bank's file in the import. The first file of an account goes on to its columns. After
 *  that the app knows how this bank writes them, and goes straight to the review. */
export async function startImport(d: Screen, account: string, file: string, content: string): Promise<void> {
  await toEntries(d);
  await press(d, "Import CSV");
  await pick(choice(d, "Which account is the file for?"), account);
  await chooseFile(d, dialog(d).getByRole("button", { name: "The CSV file", exact: true }), file, content);
  await dialog(d).getByText(/Step [24] of 4/).waitFor();
}

/** Tap one of the answers to a question in the open dialog. Some questions go away once answered. */
export const answer = (d: Screen, text: string | RegExp): Promise<void> => dialog(d).getByRole("radio", { name: text }).click();

/** From the columns to the review. */
export async function reviewImport(d: Screen): Promise<void> {
  await button(dialog(d), "Next").click();
  await dialog(d).getByText("Step 4 of 4").waitFor();
}

/** Import what the review shows. Returns what the app says it did; that screen stays open. */
export const importNow = (d: Screen): Promise<void> => dialog(d).getByRole("button", { name: /^Import \d+/ }).click();

export async function doImport(d: Screen): Promise<string> {
  await importNow(d);
  await button(dialog(d), "Done").waitFor();
  return (await dialog(d).innerText()).replace(/\s+/g, " ");
}

/** Undo the newest import, in Settings. Returns what the app says it did. */
export async function undoLastImport(d: Screen): Promise<string> {
  await go(d, "Settings");
  const done = d.page.getByRole("status").getByText(/^Import undone/);
  await agree(d, async () => {
    await d.page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await done.waitFor();
  });
  return done.innerText();
}

/** Choose a file on this device, as after a tap on `button`. */
export async function chooseFile(d: Screen, tap: Locator, name: string, content: string | Buffer): Promise<void> {
  const chooser = d.page.waitForEvent("filechooser");
  await tap.click();
  await (await chooser).setFiles({ name, mimeType: name.endsWith(".csv") ? "text/csv" : "application/octet-stream", buffer: Buffer.from(content) });
}

export const PASSWORD = "correct horse battery";
export const setting = (d: Screen, name: string): Locator => d.page.getByRole("textbox", { name, exact: true });

/** The first device: choose the password that protects backups and the Drive folder. */
export async function protect(d: Screen, password = PASSWORD): Promise<void> {
  await go(d, "Settings");
  await setting(d, "Choose a password").fill(password);
  await press(d, "Turn on protection");
  await button(d.page, "Change password").waitFor();
}

/** A folder that already has a password, on a device that doesn't know it yet. */
export async function enterFolderPassword(d: Screen, password: string): Promise<void> {
  await go(d, "Settings");
  await setting(d, "Choose a password").fill(password);
  await press(d, "I already have one");
}

/** "Require password again": the device lets go of the password until it is typed. */
export async function lock(d: Screen): Promise<void> {
  await go(d, "Settings");
  await press(d, "Require password again");
  await setting(d, "Password").waitFor();
}

export async function unlock(d: Screen, password: string): Promise<void> {
  await go(d, "Settings");
  await setting(d, "Password").fill(password);
  await press(d, "Unlock");
}

export const unlocked = (d: Screen): Promise<void> => button(d.page, "Change password").waitFor();

/** A new password: "change" while the device is open, "reset" when nobody remembers the old one. The app
 *  then offers a new backup. */
export async function setPassword(d: Screen, how: "change" | "reset", password: string): Promise<void> {
  await go(d, "Settings");
  await press(d, how === "change" ? "Change password" : "Forgot your password? Reset it.");
  await field(d, "New password").fill(password);
  await field(d, "Confirm new password").fill(password);
  await finish(d, how === "change" ? "Change password" : "Reset password");
  await dialog(d).getByRole("heading", { name: "New password set" }).waitFor();
}

/** The same, and the backup is left for later. */
export async function newPassword(d: Screen, how: "change" | "reset", password: string): Promise<void> {
  await setPassword(d, how, password);
  await finish(d, "Not now");
  await unlocked(d);
}

/** Sign in to Google and pick the shared folder. */
export async function connectDrive(d: Device): Promise<void> {
  await go(d, "Settings");
  // In releases before 1.2.0 these two fields have no label, only an example of what goes in.
  const id = setting(d, "OAuth client ID").or(d.page.getByPlaceholder("xxx.apps.googleusercontent.com"));
  const key = setting(d, "API key (for Picker)").or(d.page.getByPlaceholder("AIza"));
  await id.fill("client-1");
  await key.fill("key-1");
  await key.blur();
  // Stored in the time that a person takes to get to the button.
  await expect.poll(async () => (await d.stored()).settings.app.drive).toMatchObject({ clientId: "client-1", apiKey: "key-1" });
  await press(d, "Connect & pick folder");
  await button(d.page, "Re-pick folder").waitFor();
}

/** Settings, Download backup: the file as it lands on the disk. */
export async function downloadBackup(d: Screen): Promise<Buffer> {
  await go(d, "Settings");
  return savedBy(d, () => press(d, "Download backup"));
}

/** The file that `tap` saves on the disk. */
export async function savedBy(d: Screen, tap: () => Promise<void>): Promise<Buffer> {
  const download = d.page.waitForEvent("download");
  await tap();
  return readFileSync(await (await download).path());
}

/** Settings, Restore from file, up to the question that follows, or the reason why not. */
export async function openBackup(d: Screen, content: Buffer): Promise<void> {
  await go(d, "Settings");
  await chooseFile(d, d.page.getByText("Restore from file"), "portfolio.pfdb", content);
}

/** This backup with cards in it whose opening balance an old version saved as a plain amount. */
export function withOldCards(backup: Buffer, ...names: string[]): Buffer {
  const file = JSON.parse(backup.toString()) as { data: { data: { accounts: Record<string, unknown>[] } } };
  const { accounts } = file.data.data;
  for (const name of names) accounts.push({ ...accounts[0], id: name, name, type: "creditcard", openingBalance: 500 });
  return Buffer.from(JSON.stringify(file));
}

/** The password of an encrypted backup. */
export async function unlockBackup(d: Screen, password: string): Promise<void> {
  await field(d, "Backup passphrase").fill(password);
  await button(dialog(d), "Decrypt & restore").click();
}

/** Answer a question with what replaces the data on this device. The dialog closes before that is
 *  written, so this waits until it is: until then the device has nothing to send. */
export async function replace(d: Device, name: string | RegExp): Promise<void> {
  const writes = async (): Promise<unknown> => (await d.stored("settings")).settings.app.dataSeq;
  const before = await writes();
  await finish(d, name);
  await expect.poll(writes, "it is written").not.toBe(before);
}

/** Take the backup that was opened in place of what is on this device. The button says "Replace"
 *  when something here isn't in the backup and goes. */
export async function restore(d: Device): Promise<void> {
  await dialog(d).getByRole("heading", { name: "Restore this backup?" }).waitFor();
  await replace(d, /^(Restore|Replace with) this backup$/);
}

/** What Settings shows as the rate of a currency for one US dollar. */
export async function shownRate(d: Screen, currency: string): Promise<number> {
  await go(d, "Settings");
  return Number(await setting(d, `${currency} per USD`).inputValue());
}

/** Get new rates, and wait until the answer is in. */
export async function refreshRates(d: Screen): Promise<void> {
  await go(d, "Settings");
  await press(d, "Refresh rates");
  await expect(button(d.page, "Refresh rates")).toBeEnabled();
}

/** What the app says at the top of every screen about syncing: the short word, and the line under
 *  it when something needs attention. */
export async function syncStatus(d: Screen): Promise<string> {
  const line = d.page.getByRole("status");
  return [await d.page.getByRole("banner").innerText(), ...(await line.allInnerTexts())].join(" ").replace(/\s+/g, " ");
}

/** An option in a list by its whole text, or the start of it: a broker's column, or an account. */
const set = (d: Screen, list: string, to: string): Promise<void> => pick(choice(d, list), to);

/** File an investment under a broker's account, with its money moving through another one from a day
 *  on, as in the form "Edit details". */
export async function fileUnder(d: Screen, holding: string, account: string, countsFrom: string): Promise<void> {
  await openHolding(d, holding);
  await button(dialog(d), "Edit details").click();
  await dialog(d).getByRole("heading", { name: "Edit holding" }).waitFor();
  await set(d, "Account / broker", account);
  await field(d, "Link counts from").fill(countsFrom);
  await finish(d, "Save");
  await close(d);
}

/** Pick a broker's file in the import, up to its columns, or to the review when the app knows how
 *  this broker writes them. */
export async function startBrokerImport(d: Screen, account: string, file: string, content: string | Buffer): Promise<void> {
  await go(d, "Investments");
  await press(d, "Import CSV");
  await set(d, "Into which account?", account);
  await chooseFile(d, dialog(d).getByRole("button", { name: "The CSV file", exact: true }), file, content);
  await button(dialog(d), "Next").click();
  await dialog(d).getByText(/Step [23] of 3/).waitFor();
}

/** Say which column of the file is which: the app's name for it, and the one in the file. */
export async function matchColumns(d: Screen, columns: Record<string, string>): Promise<void> {
  for (const [name, column] of Object.entries(columns)) {
    const plain = name.replace(/[^\w ]/g, "\\$&"); // some of the app's names have a star or brackets
    await choice(d, plain).selectOption({ label: column });
  }
}

/** From the columns to the review of a broker's file. */
export async function reviewBrokerImport(d: Screen): Promise<void> {
  await button(dialog(d), "Next").click();
  await dialog(d).getByText("Step 3 of 3").waitFor();
}

/** Change a trade in the history of an investment, found by its day as it stands there. */
export async function changeTrade(d: Screen, holding: string, day: string, t: Omit<Trade, "type">): Promise<void> {
  await openHolding(d, holding);
  await dialog(d).getByRole("listitem").filter({ hasText: day }).getByText(day).click();
  if (t.date) await field(d, "Date").fill(t.date);
  if (t.units) await field(d, "Units").fill(t.units);
  if (t.price) await field(d, /^Price per unit/).fill(t.price);
  if (t.amount) await field(d, /^(Amount|Current value|Value|Total value|What the sale brought in)/).fill(t.amount);
  await finish(d, "Save");
  await close(d);
}

/** What the open dialog says, on one line. */
export const said = async (d: Screen): Promise<string> => (await dialog(d).innerText()).replace(/\s+/g, " ");

/** Undo one import in Settings, by the name of its file. Returns all that the app says it did. */
export async function undoImport(d: Screen, file: string): Promise<string> {
  await go(d, "Settings");
  const done = d.page.getByRole("status").filter({ hasText: /^Import undone/ });
  await agree(d, async () => {
    await button(d.page.getByRole("listitem").filter({ has: d.page.getByText(file, { exact: true }) }), "Undo").click();
    await done.waitFor();
  });
  return (await done.innerText()).replace(/\s+/g, " ");
}

/** A crypto account that the app reads by its public address: all but Save. */
export async function fillWallet(d: Screen, name: string, address: string): Promise<void> {
  await go(d, "Manage");
  await press(d, "+ Account");
  await field(d, "Name").fill(name);
  await choice(d, "Type").selectOption({ label: "crypto" });
  await choice(d, "Currency").selectOption({ label: "USD" });
  await field(d, "Wallet address").fill(address);
}

export async function addWallet(d: Screen, name: string, address: string): Promise<void> {
  await fillWallet(d, name, address);
  await finish(d, "Save");
}

/** Read all prices and wallets anew. Returns all that the app says about it over the list, which is
 *  then put away. `wait` lets time go by: the app asks one of the services only every two seconds. */
export async function refreshPrices(d: Screen, wait: () => Promise<void>): Promise<string> {
  await go(d, "Investments");
  await press(d, /Refresh prices$/);
  const main = d.page.getByRole("main");
  const done = main.getByText(/^Updated \d+/);
  await expect(async () => {
    await wait();
    await expect(done).toBeVisible({ timeout: 250 });
  }).toPass({ timeout: 20_000 });
  const [text] = /^Updated[^]*?(?=\nTotal value\n)/im.exec(await main.innerText())!;
  await press(d, "dismiss");
  return text.replace(/\s+/g, " ").trim();
}

/** Which investments the list shows: those held now, those that are over, or all that there ever were. */
export async function listHoldings(d: Screen, which: "Active (held)" | "Closed (sold/matured/settled)" | "All (incl. closed)"): Promise<void> {
  await go(d, "Investments");
  await d.page.getByRole("main").getByRole("combobox").filter({ hasText: "Active (held)" }).selectOption({ label: which });
}

/** One of the three buttons in an investment's own window that says whether a wallet holding is
 *  followed, or that it goes for good. */
export async function track(d: Screen, holding: string, what: "Stop tracking" | "Track again" | "Delete holding"): Promise<void> {
  await openHolding(d, holding);
  const window = dialog(d);
  await button(window, what).click();
  if (what === "Delete holding") return finish(d, "Delete it");
  await button(window, what === "Track again" ? "Stop tracking" : "Track again").waitFor();
  await close(d);
}

/** The app didn't find some coins in a wallet any more: say what became of each. */
export async function answerFor(d: Screen, wallet: string, answers: Record<string, "It's gone" | "Keep it at this value">): Promise<void> {
  await go(d, "Investments");
  await press(d, `Answer for ${wallet}`);
  for (const [holding, what] of Object.entries(answers)) await dialog(d).getByRole("radiogroup", { name: holding, exact: true }).getByRole("radio", { name: what }).click();
  await finish(d, "Save");
}

/** Take one entry out of the history of an investment, found by its day and what kind it is. */
export async function removeTrade(d: Screen, holding: string, day: string, kind: string): Promise<void> {
  await openHolding(d, holding);
  const entry = dialog(d).getByRole("listitem").filter({ hasText: day }).filter({ hasText: kind });
  await button(entry, "remove").click();
  await entry.waitFor({ state: "detached" });
  await close(d);
}

/** Say in an investment's details that CoinGecko knows its price, and under what name. */
export async function priceFrom(d: Screen, holding: string, coin: string): Promise<void> {
  await openHolding(d, holding);
  await button(dialog(d), "Edit details").click();
  await choice(d, "Asset class").selectOption({ label: "Crypto" });
  await choice(d, "Source").selectOption({ label: "CoinGecko \u2014 crypto" });
  await field(d, /^Ticker|^Coin/).fill(coin);
  await finish(d, "Save");
  await close(d);
}
