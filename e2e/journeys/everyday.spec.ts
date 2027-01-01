// Everyday use on one phone: people, accounts, entries of every kind, changing and deleting them.

import type { Locator } from "@playwright/test";
import type { Device } from "../support/devices";
import * as app from "../support/screens";
import { type Book, safe, shownBalances, SOON } from "../support/safety";
import * as sync from "../support/sync";
import { expect, test } from "../support/test";

test("a month of entries, changed, corrected and deleted", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  await app.addAccount(phone, { name: "Savings", currency: "INR", opening: "10000", asOf: "01/11/2026" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "500", asOf: "01/11/2026" });
  await app.addCategory(phone, "Food");

  await test.step("one entry of every kind", async () => {
    await app.addEntry(phone, { amount: "500", date: "02/12/2026", account: "City Bank", category: "Food", note: "Lunch" });
    await app.addEntry(phone, { type: "Income", amount: "30000", date: "03/12/2026", account: "City Bank", note: "Salary" });
    await app.addEntry(phone, { type: "Transfer", amount: "5000", date: "04/12/2026", account: "City Bank", to: "Savings", note: "To savings" });
    await app.addEntry(phone, { amount: "80", paidIn: "EUR", date: "05/12/2026", account: "Dollar Bank", note: "Hotel" });
    await app.addEntry(phone, { amount: "700", date: "06/12/2026", account: "City Bank", reportingOnly: true, note: "Old rent" });
  });
  // City Bank 50,000 - 500 + 30,000 - 5,000. A dollar is 0.80 euro, so 80 euro cost 100 dollars.
  // "Reporting only" moves nothing.
  const book: Book = {
    balances: { "City Bank": 74_500, Savings: 15_000, "Dollar Bank": 400 },
    entries: { Lunch: 500, Salary: 30_000, "To savings": 5_000, Hotel: 100, "Old rent": 700 },
  };
  await safe(book, phone);

  await test.step("change two of them", async () => {
    await app.changeEntry(phone, "Lunch", { amount: "650" });
    await app.changeEntry(phone, "To savings", { amount: "6000" });
  });

  await test.step("a double press on an entry or an account opens it, and not also what comes up under it", async () => {
    const window = phone.page.viewportSize()!;
    const line = (name: string) => phone.page.getByRole("main").getByRole("listitem").filter({ hasText: name });
    const before = await phone.stored();
    await phone.page.setViewportSize({ width: 1280, height: 720 });
    await app.go(phone, "Transactions");
    await app.pressTwice(phone, line("Lunch"), app.button(app.dialog(phone), "Delete"));
    await phone.page.setViewportSize({ width: 844, height: 390 });
    await app.pressTwice(phone, line("Lunch"), app.button(app.dialog(phone), "Save"));
    await app.go(phone, "Manage");
    await app.pressTwice(phone, line("City Bank"), app.button(app.dialog(phone), "Save"));
    expect(await phone.stored(), "not even as changed now").toEqual(before);
    await phone.page.setViewportSize(window);
  });

  await test.step("nor does one in Manage delete what nothing uses, or archive what comes up behind a window", async () => {
    for (const name of ["Gifts", "Sport", "Zoo"]) await app.addCategory(phone, name);
    const line = app.managed(phone, "Zoo");
    const remove = app.button(app.dialog(phone), "Delete");
    await app.button(line, "delete").click();
    const { y } = (await remove.boundingBox())!;
    await app.close(phone);
    // Only its upper edge is above the bar with the five screens.
    await app.scrollTo(app.button(line, "delete"), (y + (await phone.page.getByRole("navigation").boundingBox())!.y) / 2);
    await app.pressSameSpot(phone, await app.middle(app.button(line, "delete")), () => remove.waitFor());
    await expect(remove, "still a question").toBeEnabled();
    await app.close(phone);

    // The question about a card that an old version saved with a plain amount closes there as well.
    await app.openBackup(phone, app.withOldCards(await app.downloadBackup(phone), "Old Card"));
    await app.restore(phone);
    await app.go(phone, "Manage");
    const under = app.button(app.managed(phone, "Sport"), "archive");
    await app.closeTwice(phone, () => app.press(phone, "Check Old Card"), "Not now", under, 0.1);
    await app.askToDelete(phone, "Old Card");
    await app.finish(phone, "Delete");
    await expect(under, "Sport isn't archived by Not now").toBeEnabled();

    const window = phone.page.viewportSize()!;
    for (const [width, height, name, opens, how, at] of [
      [360, 640, "Sport", "merge", "Cancel", 0.1],
      [667, 375, "Asha", "Asha", "Close"],
      [667, 375, "Asha", "Asha", "Save"],
      [667, 375, "Asha", "delete", "Close"],
      [667, 375, "Savings", "Savings", "Save"],
      [667, 375, "Sport", "Sport", "Save"],
    ] as const) {
      await phone.page.setViewportSize({ width, height });
      const row = app.managed(phone, name);
      await app.closeTwice(phone, () => row.getByText(opens).first().click(), how, app.button(row, "archive"), at);
      await expect(app.button(row, "archive"), `${name} isn't archived by ${how}`).toBeEnabled();
    }
    const { people, accounts, categories } = await phone.stored();
    expect([people, accounts, categories].flatMap(Object.values).filter((r) => r.archived)).toEqual([]);
    await phone.page.setViewportSize(window);
  });
  Object.assign(book.entries, { Lunch: 650, "To savings": 6_000 });
  Object.assign(book.balances, { "City Bank": 74_500 - 150 - 1_000, Savings: 16_000 });
  await safe(book, phone);

  await test.step("set the balance to what the bank shows", () => app.correctBalance(phone, "City Bank", "73000"));
  book.entries["Balance correction"] = 350;
  book.balances["City Bank"] = 73_000;
  await safe(book, phone);

  await test.step("delete an entry", () => app.deleteEntry(phone, "Salary"));
  delete book.entries.Salary;
  book.balances["City Bank"] = 43_000;
  await safe(book, phone);

  await test.step("what is in use can only be archived, and still counts", async () => {
    for (const [name, use] of [["Food", "1 transaction"], ["Savings", "1 transaction"], ["Asha", "3 accounts, 4 transactions"]]) {
      expect(await app.askToDelete(phone, name)).toContain(`${name} is used by ${use}`);
      await app.finish(phone, name === "Asha" ? "Cancel" : "Archive");
    }
  });
  await safe(book, phone);
});

test("forms don't save something else than what was typed", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "25000" });
  await app.addAccount(phone, { name: "Dollar Savings", currency: "USD", opening: "100" });
  await app.addAccount(phone, { name: "Banco", currency: "CLP" });
  await app.addAccount(phone, { name: "Purse", currency: "INR" });
  await app.addEntry(phone, { amount: "1200", account: "City Bank", note: "Shoes" });
  await app.addEntry(phone, { amount: "80", paidIn: "EUR", account: "Dollar Bank", note: "Hotel" });
  await app.addEntry(phone, { amount: "700", account: "Dollar Bank", reportingOnly: true, note: "Old rent" });
  const book: Book = {
    balances: { "City Bank": 48_800, "Dollar Bank": 24_900, "Dollar Savings": 100, Banco: 0, Purse: 0 },
    entries: { Shoes: 1_200, Hotel: 100, "Old rent": 700 },
  };
  await safe(book, phone);

  await test.step("a date that doesn't exist, and a year in two digits", async () => {
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "10", note: "Kiosk" });
    // 30 days has November.
    await app.typeDate(phone, "31/11/2026");
    expect(await app.canSave(phone), "Save, with a day that doesn't exist").toBe(false);
    const line = app.dialog(phone).getByRole("alert");
    await expect(line).toHaveText("\u201cDate\u201d needs a date like 31/12/2026.");
    // Left half typed: it stays as it was typed, with the reason why there is no Save.
    await app.typeDate(phone, "15/1");
    expect(await app.canSave(phone), "Save, with half a date").toBe(false);
    await expect(line).toHaveCount(0);
    await app.field(phone, "Note").click();
    await expect(app.field(phone, "Date")).toHaveValue("15/1");
    await expect(line).toBeVisible();
    // And the field itself is red, as there can be two dates in a form.
    await expect(app.field(phone, "Date")).toHaveAttribute("aria-invalid", "true");
    await expect(app.dialog(phone).getByText("Date", { exact: true })).toHaveClass(/text-red/);
    // Enter asks for an answer too.
    await app.typeDate(phone, "1/1");
    await expect(line).toHaveCount(0);
    await app.field(phone, "Date").press("Enter");
    await expect(line).toBeVisible();
    // 20 can be half of 2026, so it isn't taken for 2020, not even once the field is left.
    await app.typeDate(phone, "01/11/20");
    expect(await app.canSave(phone), "Save, with what can be half a year").toBe(false);
    await app.field(phone, "Note").click();
    await expect(app.field(phone, "Date")).toHaveValue("01/11/20");
    await expect(line).toBeVisible();
    // 26 can't be, so it counts at its last digit, and is written out once the field is left.
    const stored = async (note: string) => Object.values((await phone.stored()).transactions).find((t) => t.note === note);
    await app.typeDate(phone, "01/11/26");
    expect(await app.canSave(phone), "Save, with a year in two digits").toBe(true);
    await expect(line).toHaveCount(0);
    await app.field(phone, "Note").click();
    await expect(app.field(phone, "Date")).toHaveValue("01/11/2026");
    await app.finish(phone, "Save");
    expect((await stored("Kiosk"))?.date).toBe("2026-11-01");
    await app.openEntry(phone, "Kiosk");
    await app.typeDate(phone, "02/11/26");
    await app.field(phone, "Date").press("Enter");
    await expect(app.dialog(phone)).toHaveCount(0);
    expect((await stored("Kiosk"))?.date).toBe("2026-11-02");
    // Half a date is no reason to miss Cancel or Delete: nothing moves away under the finger.
    await app.openEntry(phone, "Kiosk");
    await app.typeDate(phone, "15/1");
    await app.finish(phone, "Cancel");
    await app.openEntry(phone, "Kiosk");
    await app.typeDate(phone, "31/02/26");
    await app.finish(phone, "Delete");
    // Straight to Save, without leaving the field first.
    await app.openAccount(phone, "Banco");
    await app.button(app.dialog(phone), "Correct the balance").click();
    await app.field(phone, /^The bank shows/).fill("1500");
    await app.field(phone, "Balance on").press("ControlOrMeta+a");
    await app.field(phone, "Balance on").pressSequentially("01/11/26");
    await app.finish(phone, "Record the correction");
    expect((await stored("Balance correction"))?.date).toBe("2026-11-01");
    book.entries["Balance correction"] = 1_500;
    book.balances.Banco = 1_500;
    await safe(book, phone);
  });

  await test.step("the dates of the list's own range", async () => {
    await app.go(phone, "Transactions");
    const years = phone.page.getByRole("main").getByRole("combobox").filter({ hasText: "All years" });
    await years.selectOption({ label: "Custom range\u2026" });
    const to = phone.page.getByRole("textbox", { name: "To date" });
    // On the way to 2026 the year reads 20, and the list isn't worked out for 2020 meanwhile.
    await to.pressSequentially("31/12/20");
    await expect(app.entryRow(phone, "Shoes")).toBeVisible();
    await to.pressSequentially("26");
    await expect(app.entryRow(phone, "Shoes")).toBeVisible();
    await to.fill("14/12/26");
    await expect(app.entryRow(phone, "Shoes"), "only up to the 14th").toHaveCount(0);
    await to.blur();
    await expect(to).toHaveValue("14/12/2026");
    // Here 20 is 2020 once the field is left, or with Enter: no Save is off that could say why it isn't.
    await to.fill("31/12/20");
    await to.press("Enter");
    await expect(to).toHaveValue("31/12/2020");
    await to.fill("15/12/26");
    await to.press("Enter");
    await expect(to).toHaveValue("15/12/2026");
    await expect(app.entryRow(phone, "Shoes")).toBeVisible();
    // There is no Save to keep off here: a day that doesn't exist goes, and the range stays.
    await to.fill("31/11/2026");
    await to.blur();
    await expect(to).toHaveValue("15/12/2026");
    await years.selectOption({ label: "2026" });
  });

  await test.step("a point in an amount of a currency without decimals", async () => {
    await app.press(phone, "+ Add");
    // In Chile that is one thousand five hundred pesos, elsewhere one and a half. The app doesn't guess.
    await app.fillEntry(phone, { account: "City Bank", amount: "1.500", note: "Museum" });
    expect(await app.canSave(phone), "Save, with 1.500 rupees").toBe(true);
    await app.fillEntry(phone, { account: "Banco" });
    expect(await app.canSave(phone), "Save, with 1.500 pesos").toBe(false);
    await expect(app.dialog(phone).getByRole("alert")).toHaveText("Type it without points or commas, like 1500");
    await expect(app.dialog(phone).getByText("\u201cAmount (CLP)\u201d can't be read as a number."), "beside Save").toBeVisible();
    await app.fillEntry(phone, { amount: "1500" });
    expect(await app.canSave(phone), "Save, with 1500 pesos").toBe(true);
    // What arrives in a transfer, and the same after its field was gone for a while.
    await app.fillEntry(phone, { type: "Transfer", account: "Dollar Bank", to: "Banco", amount: "1.5" });
    await app.field(phone, /^Amount received/).fill("1.425");
    expect(await app.canSave(phone), "Save, with 1.425 pesos received").toBe(false);
    await app.fillEntry(phone, { type: "Expense" });
    expect(await app.canSave(phone), "Save, with 1.5 dollars spent").toBe(true);
    await app.fillEntry(phone, { type: "Transfer" });
    expect(await app.canSave(phone), "Save, with 1.425 pesos received").toBe(false);
    // An amount worked out from a rate may have a fraction, and so may one that is stored.
    await app.fillEntry(phone, { type: "Expense", account: "Banco", paidIn: "USD", amount: "10" });
    await app.field(phone, /^Rate \(1 USD/).fill("950.54");
    await app.finish(phone, "Save");
    // Also after a digit of it was deleted and typed again.
    await app.openEntry(phone, "Museum");
    await app.choice(phone, "Paid in").selectOption({ label: "CLP (account)" });
    await expect(app.field(phone, /^Amount/)).toHaveValue("9505.4");
    // The end of the field: the End key only scrolls the page on a Mac.
    await app.field(phone, /^Amount/).press("ControlOrMeta+a");
    await app.field(phone, /^Amount/).press("ArrowRight");
    await app.field(phone, /^Amount/).press("Backspace");
    expect(await app.canSave(phone), "Save, with 9505. pesos").toBe(false);
    await app.field(phone, /^Amount/).press("4");
    expect(await app.canSave(phone), "Save, with 9505.4 pesos again").toBe(true);
    await app.finish(phone, "Cancel");
    await app.changeEntry(phone, "Museum", { note: "Museum and tea" });
    const museum = Object.values((await phone.stored()).transactions).find((t) => t.note === "Museum and tea");
    expect(museum?.amount, "10 dollars at 950.54").toBe(9_505.4);
    await app.deleteEntry(phone, "Museum");
  });

  await test.step("an entry moved to an account in another currency", async () => {
    await app.openEntry(phone, "Shoes");
    await app.fillEntry(phone, { account: "Dollar Bank" });
    // It cost 1,200 rupees, whichever account paid. A dollar is 80 rupees, so 15 dollars.
    await expect(app.field(phone, /^Amount \(INR\)/)).toHaveValue("1200");
    await expect(app.field(phone, /^Charged to account \(USD\)/)).toHaveValue("15");
    await app.finish(phone, "Save");
    book.entries.Shoes = 15;
    Object.assign(book.balances, { "City Bank": 50_000, "Dollar Bank": 24_900 - 15 });
    await safe(book, phone);
    // And back: 1,200 rupees again, to the rupee.
    await app.changeEntry(phone, "Shoes", { account: "City Bank" });
    book.entries.Shoes = 1_200;
    Object.assign(book.balances, { "City Bank": 48_800, "Dollar Bank": 24_900 });
    await safe(book, phone);
  });

  await test.step("a transfer moved to an account in another currency", async () => {
    await app.addEntry(phone, { type: "Transfer", amount: "1001", account: "City Bank", to: "Purse", note: "Pocket money" });
    // 1,001 rupees are 12.51 dollars, and it is still 1,001 that arrive, not 12.51 x 80.
    await app.changeEntry(phone, "Pocket money", { account: "Dollar Bank" });
    book.entries["Pocket money"] = 12.51;
    Object.assign(book.balances, { "Dollar Bank": 24_900 - 12.51, Purse: 1_001 });
    await safe(book, phone);
    // The bank took a little more: what is typed counts as it is, in dollars.
    await app.changeEntry(phone, "Pocket money", { account: "City Bank" });
    await app.openEntry(phone, "Pocket money");
    await app.fillEntry(phone, { account: "Dollar Bank" });
    await expect(app.dialog(phone).getByText("Was \u20B91,001.")).toBeVisible();
    await app.fillEntry(phone, { amount: "12.6" });
    await expect(app.field(phone, /^Amount \(USD\)/)).toHaveValue("12.6");
    await app.finish(phone, "Save");
    book.entries["Pocket money"] = 12.6;
    book.balances["Dollar Bank"] = 24_900 - 12.6;
    await safe(book, phone);
    // Back again: what arrived is what was sent.
    await app.changeEntry(phone, "Pocket money", { account: "City Bank" });
    book.entries["Pocket money"] = 1_001;
    Object.assign(book.balances, { "City Bank": 48_800 - 1_001, "Dollar Bank": 24_900 });
    await safe(book, phone);
    await app.deleteEntry(phone, "Pocket money");
    delete book.entries["Pocket money"];
    Object.assign(book.balances, { "City Bank": 48_800, Purse: 0 });
  });

  await test.step("moved to one in a currency without a known rate", async () => {
    await app.openEntry(phone, "Shoes");
    await app.fillEntry(phone, { account: "Banco" });
    await expect(app.field(phone, /^Charged to account \(CLP\)/)).toHaveValue("");
    expect(await app.canSave(phone), "Save, before what the account was charged is typed").toBe(false);
    // Nor does the number get through as 1,200 pesos paid from the account, or as a transfer of them.
    await app.choice(phone, "Paid in").selectOption({ label: "CLP (account)" });
    expect(await app.canSave(phone), "Save, before the amount in pesos is typed").toBe(false);
    await app.finish(phone, "Cancel");
    await app.openEntry(phone, "Shoes");
    await app.fillEntry(phone, { account: "Banco" });
    await app.fillEntry(phone, { type: "Transfer", to: "City Bank" });
    await expect(app.field(phone, /^Amount \(CLP\)/)).toHaveValue("");
    expect(await app.canSave(phone), "Save, before the amount in pesos is typed").toBe(false);
    await app.finish(phone, "Cancel");
  });

  await test.step("the price of a purchase in another currency, corrected", async () => {
    const charged = app.field(phone, /^Charged to account/);
    const stored = async () => Object.values((await phone.stored()).transactions).find((t) => /^Hotel/.test(String(t.note)));
    await app.openEntry(phone, "Hotel");
    await app.fillEntry(phone, { amount: "96" });
    // 80 euro cost 100 dollars, so 96 cost 120.
    await expect(charged).toHaveValue("120");
    // The bank charged a little more: 102.40 for 80 euro is 1.28 for one, and today's rate is 1.25.
    await app.fillEntry(phone, { amount: "80" });
    await charged.fill("102.4");
    await app.finish(phone, "Save");
    await app.openEntry(phone, "Hotel");
    await app.field(phone, /^Amount \(EUR\)/).fill("");
    expect(await app.canSave(phone), "Save, without a price").toBe(false);
    await app.fillEntry(phone, { amount: "96" });
    await expect(charged, "96 x 1.28").toHaveValue("122.88");
    await app.finish(phone, "Save");
    expect(await stored()).toMatchObject({ amount: 122.88, currency: "USD", originalAmount: 96, originalCurrency: "EUR" });
    book.entries.Hotel = 122.88;
    book.balances["Dollar Bank"] = 25_000 - 122.88;
    await safe(book, phone);
    // Only the note is changed: both amounts stay.
    await app.changeEntry(phone, "Hotel", { note: "Hotel in Rome" });
    expect(await stored()).toMatchObject({ amount: 122.88, originalAmount: 96 });
    // What is typed wins, also when the price is corrected after it.
    await app.openEntry(phone, "Hotel in Rome");
    await charged.fill("101");
    await app.fillEntry(phone, { amount: "80", note: "Hotel" });
    await expect(charged).toHaveValue("101");
    await app.finish(phone, "Save");
    book.entries.Hotel = 101;
    book.balances["Dollar Bank"] = 25_000 - 101;
  });
  await safe(book, phone);

  await test.step("a form left open while the entry was changed, and then deleted, in another tab", async () => {
    const stored = async () => Object.values((await phone.stored()).transactions).find((t) => /shoes/i.test(String(t.note)));
    const question = app.dialog(phone).getByRole("alertdialog");
    const save = () => app.button(app.dialog(phone), "Save").click();
    let other = await phone.anotherTab();
    await app.openEntry(phone, "Shoes");
    await app.changeEntry(other, "Shoes", { amount: "2200" });
    await app.fillEntry(phone, { note: "Brown shoes" });
    await save();
    await expect(question).toContainText("amount: now ₹2,200. It was ₹1,200.");
    await expect(question, "a keyboard and a screen reader are taken to it").toBeFocused();
    expect(await stored()).toMatchObject({ amount: 2_200, note: "Shoes" });
    await expect(app.field(phone, "Note"), "what was typed is still there").toHaveValue("Brown shoes");
    await app.finish(phone, "Keep the newer one");
    await expect(app.entryRow(phone, "Shoes")).toContainText("2,200");
    expect(await stored()).toMatchObject({ amount: 2_200, note: "Shoes" });

    await app.openEntry(phone, "Shoes");
    await app.changeEntry(other, "Shoes", { amount: "2300" });
    await app.fillEntry(phone, { note: "Brown shoes" });
    await save();
    await expect(question).toContainText("now ₹2,300.");
    await app.field(phone, /^Amount \(/).fill("");
    await app.button(question, "Save mine").click();
    await expect(question, "it says why nothing happens").toContainText("Save is off");
    const [mine, cancel] = [app.button(question, "Save mine"), app.button(app.dialog(phone), "Cancel")];
    await expect.poll(async () => (await cancel.boundingBox())!.y - (await mine.boundingBox())!.y, "the question's buttons are above those of the form").toBeGreaterThan(44);
    // It says so until Save is on again, whatever kept it off. Nothing moves then, under a finger on its way.
    const saveOff = question.getByText(/^Save is off/);
    const amount = app.field(phone, /^Amount \(/);
    await amount.fill("2200");
    await expect(saveOff, "with an amount").toBeHidden();
    await amount.fill("2,200");
    await mine.click();
    await expect(saveOff, "said once more").toBeVisible();
    await amount.fill("2200");
    await expect(saveOff, "without the comma").toBeHidden();
    await app.typeDate(phone, "31/11/2026");
    await mine.click();
    await expect(saveOff).toBeVisible();
    await app.field(phone, "Date").press("ControlOrMeta+a");
    const places = () => Promise.all([app.field(phone, "Date"), question, app.button(question, "Keep the newer one"), mine, cancel].map((l) => l.boundingBox()));
    const before = await places();
    await app.field(phone, "Date").pressSequentially("01/06/2026");
    await expect(saveOff, "with a day that exists").toBeHidden();
    expect(await places()).toEqual(before);
    await app.fillEntry(phone, { amount: "2200", note: "Brown leather shoes" }); // typed after the question came
    await app.finish(phone, "Save mine");
    expect(await stored()).toMatchObject({ amount: 2_200, note: "Brown leather shoes" });
    await other.page.close();

    other = await phone.anotherTab();
    // In a tall window the question comes up where Save was. The second press of a double one, or a key, doesn't answer it.
    const window = phone.page.viewportSize()!;
    const { mouse, touchscreen, keyboard } = phone.page;
    for (const [width, height, by, amount] of [[1920, 1080, mouse.click.bind(mouse), 1_601], [820, 1080, touchscreen.tap.bind(touchscreen), 1_602]] as const) {
      await phone.page.setViewportSize({ width, height });
      await app.openEntry(phone, "Brown leather shoes");
      await app.changeEntry(other, "Brown leather shoes", { amount: String(amount) });
      await app.fillEntry(phone, { note: "Brown shoes" });
      const at = (await app.button(app.dialog(phone), "Save").boundingBox())!;
      const press = () => by(at.x + at.width / 2, at.y + at.height / 2);
      await phone.frozen(async () => {
        await press();
        await question.waitFor();
        expect(Math.abs((await mine.boundingBox())!.y - at.y), "it is under the second press").toBeLessThan(at.height / 2);
        await phone.pass(900); // as slow as a double press can be
        await press();
        await keyboard.press("Enter");
        await app.field(phone, "Note").press("s"); // the end of a word that was being typed when it came
        await expect(app.button(question, "Keep the newer one"), "neither answer can be given yet").toBeDisabled();
      });
      await expect(mine, "it can be answered a moment later").toBeEnabled();
      await app.finish(phone, "Keep the newer one");
      expect(await stored()).toMatchObject({ amount, note: "Brown leather shoes" });
    }
    await phone.page.setViewportSize(window);

    await app.openEntry(phone, "Brown leather shoes");
    await app.deleteEntry(other, "Brown leather shoes");
    await app.fillEntry(phone, { amount: "9" });
    await save();
    await expect(question).toContainText("was deleted after you opened it");
    await app.finish(phone, "Leave it deleted");
    expect(await stored()).toBeUndefined();

    // Every form of Manage asks, and an account archived from a list that is behind keeps its newer name.
    await app.addCategory(other, "Food");
    await app.addAccount(other, { name: "Wallet", type: "cash", currency: "INR" });
    await phone.comesBack();
    for (const [name, title] of [["Asha", "Edit person"], ["Wallet", "Edit account"], ["Food", "Edit category"]] as const) {
      await app.openManaged(phone, name, title);
      await app.openManaged(other, name, title);
      await app.field(other, "Name").fill(`${name} New`);
      await app.finish(other, "Save");
      await app.field(phone, "Name").fill(`${name} Mine`);
      await save();
      await expect(question, title).toContainText(`name: now ${name} New. It was ${name}.`);
      await app.field(phone, "Name").fill("");
      await app.button(question, "Save mine").click();
      await expect(question.getByText(/^Save is off/), title).toBeVisible();
      await app.field(phone, "Name").fill(`${name} Mine`);
      await expect(question.getByText(/^Save is off/), title).toBeHidden();
      await app.finish(phone, "Keep the newer one");
      await expect(app.managed(phone, name), "the list behind it").toContainText(`${name} New`);
    }
    await app.openManaged(other, "Wallet", "Edit account");
    await app.field(other, "Name").fill("Old wallet");
    await app.finish(other, "Save");
    await app.button(app.managed(phone, "Wallet New"), "archive").click();
    await expect(app.managed(phone, "Old wallet")).toContainText("archived");
    await other.page.close();
  });

  await test.step("a \"reporting only\" expense made a transfer", async () => {
    const tick = app.dialog(phone).getByRole("checkbox", { name: /^For reporting only/ });
    // The shoes for 1,200 rupees were deleted above.
    delete book.entries.Shoes;
    book.balances["City Bank"] = 48_800 + 1_200;
    await app.changeEntry(phone, "Old rent", { type: "Transfer", to: "Dollar Savings" });
    expect(await shownBalances(phone, ["Dollar Savings"])).toEqual({ "Dollar Savings": 100 });
    await safe(book, phone);
    // The form shows the mark, and it can be taken off: then the 700 dollars move.
    await app.openEntry(phone, "Old rent");
    await expect(tick).toBeChecked();
    await tick.uncheck();
    await expect(tick, "it can be ticked again").toBeVisible();
    await app.finish(phone, "Save");
    Object.assign(book.balances, { "Dollar Bank": 25_000 - 101 - 700, "Dollar Savings": 100 + 700 });
    await safe(book, phone);
    // A transfer that moves money isn't asked about it.
    await app.openEntry(phone, "Old rent");
    await expect(tick).toHaveCount(0);
    await app.finish(phone, "Cancel");
  });

  await test.step("the question before an account with money in it is deleted", async () => {
    await app.addAccount(phone, { name: "Old Bank", currency: "USD", opening: "4321" });
    await app.addAccount(phone, { name: "Visa", type: "credit card", currency: "USD", autoPay: { from: "Old Bank", closes: "10", paid: "5" } });
    const archive = app.button(app.dialog(phone), "Archive");
    await phone.frozen(async () => {
      await app.askToDelete(phone, "Old Bank");
      await expect(archive, "it can come up right under the finger").toBeDisabled(SOON);
    });
    await app.close(phone);
    const question = await app.askToDelete(phone, "Old Bank");
    expect(question).toContain("4,321");
    expect(question).toContain("Visa");
    expect(question).not.toContain("safe");
    // Archived instead: out of the menus, and its money and the card's auto-pay stay.
    await app.finish(phone, "Archive");
    expect(await shownBalances(phone, ["Old Bank"])).toEqual({ "Old Bank": 4_321 });
    const visa = async (): Promise<unknown> => Object.values((await phone.stored()).accounts).find((a) => a.name === "Visa")?.autopay;
    expect(await visa()).toBeDefined();
    // Deleted after all: gone, with what the question named.
    expect(await app.askToDelete(phone, "Old Bank")).toContain("4,321");
    await app.finish(phone, "Delete");
    expect(Object.values((await phone.stored()).accounts).some((a) => a.name === "Old Bank")).toBe(false);
    expect(await visa()).toBeUndefined();
    expect(await app.askToDelete(phone, "Visa"), "a card with nothing on it").toContain("Nothing uses it, so this is safe");
    await app.finish(phone, "Cancel");
    // A card that is archived isn't paid any more, whether or not an entry protects it.
    await app.addAccount(phone, { name: "Amex", type: "credit card", currency: "USD", opening: "500", autoPay: { from: "Dollar Bank", closes: "10", paid: "5" } });
    expect(await app.askToDelete(phone, "Amex")).toContain("its balance stays as it is, and you can unarchive it anytime. Its auto-pay stops until you unarchive it.");
    await app.finish(phone, "Cancel");
    await app.addEntry(phone, { amount: "5", account: "Amex", note: "Bus" });
    await phone.frozen(async () => {
      expect(await app.askToDelete(phone, "Amex")).toContain("Its auto-pay stops until you unarchive it.");
      await expect(archive, "and with entries on it").toBeDisabled(SOON);
    });
    await app.finish(phone, "Cancel");
    // Money that net worth can't count, as no rate is known for it.
    await app.addAccount(phone, { name: "Otro", currency: "CLP", opening: "900" });
    expect(await app.askToDelete(phone, "Otro")).toContain("Net worth didn't count it.");
    await app.finish(phone, "Cancel");
  });
});

test("an entry of before, moved to an account in another currency, goes by the rate of its own day", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000" });
  await app.addAccount(phone, { name: "Purse", currency: "INR" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "500" });
  await app.addEntry(phone, { amount: "1200", account: "City Bank", note: "Shoes" });
  await app.addEntry(phone, { type: "Transfer", amount: "8000", account: "City Bank", to: "Purse", note: "Pocket money" });
  await app.addEntry(phone, { amount: "1200", account: "City Bank", date: "01/12/2026", note: "Umbrella" });
  // The bank's own figure for 80 euro.
  await app.go(phone, "Transactions");
  await app.press(phone, "+ Add");
  await app.fillEntry(phone, { account: "Dollar Bank", amount: "80", paidIn: "EUR", note: "Hotel" });
  await app.field(phone, /^Charged to account/).fill("101.37");
  await app.finish(phone, "Save");
  await app.addEntry(phone, { type: "Income", amount: "4000", account: "City Bank", note: "Gift" });
  // 60 rupees of interest on 10 December: 10% a year for 30 days.
  await app.addAccount(phone, { name: "Savings", currency: "INR", opening: "7300", asOf: "10/11/2026", earns: "10" });
  await app.addAccount(phone, { name: "Baht Savings", currency: "THB", opening: "7300", asOf: "10/11/2026", earns: "10" });
  // The service has no rate for Singapore dollars and baht at all, and none for pesos yet.
  await app.addAccount(phone, { name: "Lion Bank", currency: "SGD" });
  await app.addEntry(phone, { amount: "10", account: "Lion Bank", date: "20/11/2026", note: "Laksa" });
  await app.addAccount(phone, { name: "Banco", currency: "CLP" });
  await app.addEntry(phone, { amount: "1900", account: "Banco", note: "Asado" });
  // Two days later a dollar is 100 rupees, not 80, and the list has the peso too.
  world.services.rates = { ...world.services.rates, INR: 100, CLP: 950 };
  await world.days(2);
  await app.go(phone, "Settings");
  await app.press(phone, "Refresh rates");
  await expect.poll(async () => Object.values((await phone.stored()).fxRates).some((r) => (r.rates as Record<string, number>).INR === 100)).toBe(true);

  await test.step("every total counts them at the rates of their own day too", async () => {
    // 1,200 and 1,200 rupees at 80 a dollar, and 101.37 dollars. At today's 100 it would be 125.37. The gift
    // is 50 dollars and the interest 0.75, not 40 and 0.60. Pesos, Singapore dollars and baht had no rate
    // on their days. The list has no interest, so it has no baht.
    const main = phone.page.getByRole("main");
    const leftOut = (total: string, currencies: string) => main.getByText(`Not counted in ${total}: amounts in ${currencies} from days without an exchange rate.`, { exact: true });
    await app.go(phone, "Transactions");
    await expect(main.getByText("Expenses $131.37")).toBeVisible();
    await expect(main.getByText("Income $50.00")).toBeVisible();
    await expect(leftOut("these totals", "CLP, SGD")).toBeVisible();
    await main.getByRole("combobox", { name: "Order of the list" }).selectOption({ label: "Largest amount first" });
    await expect(main.getByText("SGD has no rate, so those come last."), "today there is one for pesos").toBeVisible();
    await main.getByRole("combobox", { name: "Order of the list" }).selectOption({ label: "Newest first" });
    await app.go(phone, "Dashboard");
    for (const card of [/^Monthly income vs expense/, /^Spending & income by category/]) await main.getByRole("button", { name: card }).click();
    await main.locator("svg text", { hasText: "Dec" }).click();
    await expect(main.getByText("Dec 2026 · +$50.8 / −$131.4 (income with $0.8 estimated interest)"), "the bars of December").toBeVisible();
    await expect(leftOut("these bars", "CLP, SGD, THB")).toBeVisible();
    await expect(main.getByText("Expenses$131.37"), "the categories of 2026").toBeVisible();
    await expect(main.getByText("Income$50.75")).toBeVisible();
    await expect(leftOut("these totals", "CLP, SGD, THB")).toBeVisible();
    // Balances are of now, and those two have no rate now either. That is said where balances are, in the
    // order of the accounts, which isn't always the same.
    const noRate = main.getByText(/^No exchange rate for (THB, SGD|SGD, THB) /);
    await expect(noRate, "no balance is on the screen yet").toBeHidden();
    await app.press(phone, app.NET_WORTH);
    await expect(noRate).toBeVisible();
    await expect(main.getByText("−$131.37"), "this month").toBeVisible();
    await expect(main.getByText("+$50.75 /")).toBeVisible();
    await expect(leftOut("This month", "CLP, THB"), "the Singapore dollars were spent in November").toBeVisible();
    // At 100 rupees and 950 pesos a dollar: 51,600 rupees, 8,000 in the purse, 7,360 of savings with 14.12 of
    // interest since the 10th, 398.63 dollars, less 1,900 pesos.
    await expect(main.getByText("$986.37"), "net worth").toBeVisible();
  });

  await test.step("the form says which rate it goes by", async () => {
    const says = async (note: string, ...changes: app.Entry[]): Promise<string> => {
      await app.openEntry(phone, note);
      for (const change of changes) await app.fillEntry(phone, change);
      const text = await app.dialog(phone).innerText();
      await app.finish(phone, "Cancel");
      return /From (the [^.]*)\./.exec(text)?.[1] ?? text;
    };
    // The device has two lists: one of the 15th, and one of the 17th, which is today's.
    expect(await says("Shoes", { account: "Dollar Bank" })).toBe("the app's rate of Dec 15, 2026");
    expect(await says("Umbrella", { account: "Dollar Bank" }), "from before the first list").toBe("the app's rate of Dec 15, 2026");
    expect(await says("Shoes", { account: "Banco" }), "that list has no pesos").toBe("the live rate");
    const toDollars = { account: "Dollar Bank", to: "Banco" };
    expect(await says("Pocket money", toDollars), "that list has no pesos").toBe("the live rate");
    expect(await says("Pocket money", toDollars, { to: "Purse" })).toBe("the app's rate of Dec 15, 2026");
    // The date in the form is what counts, not the one the entry was opened with.
    expect(await says("Shoes", { account: "Dollar Bank", date: "17/12/2026" })).toBe("the live rate");
    expect(await says("Shoes", { account: "Dollar Bank", date: "16/12/2026" })).toBe("the app's rate of Dec 15, 2026");
  });

  await test.step("a charge typed by hand is there again after a look at another account", async () => {
    await app.openEntry(phone, "Hotel");
    const charged = app.field(phone, /^Charged to account/);
    await app.fillEntry(phone, { account: "City Bank" });
    await expect(charged, "80 euro on the 15th").toHaveValue("8000");
    await app.fillEntry(phone, { account: "Dollar Bank" });
    await expect(charged).toHaveValue("101.37");
    await app.fillEntry(phone, { paidIn: "GBP" });
    await expect(charged, "80 pounds at 2 dollars").toHaveValue("160");
    await app.fillEntry(phone, { paidIn: "EUR" });
    await expect(charged).toHaveValue("101.37");
    // 80 euro cost 101.37 at that bank, so 90 cost 90 x 101.37 / 80 = 114.04.
    await app.fillEntry(phone, { account: "City Bank", amount: "90" });
    await app.fillEntry(phone, { account: "Dollar Bank" });
    await expect(charged).toHaveValue("114.04");
    await app.finish(phone, "Cancel");
  });

  await app.changeEntry(phone, "Shoes", { account: "Dollar Bank" });
  await app.changeEntry(phone, "Pocket money", { account: "Dollar Bank" });
  await test.step("without a connection the newest list isn't of today", async () => {
    await phone.offline(true);
    await world.days(12);
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "1200", account: "Dollar Bank", paidIn: "INR", date: "17/12/2026", note: "Socks" });
    await expect(app.dialog(phone).getByText("From the app's rate of Dec 17, 2026.")).toBeVisible();
    // Far from the 100 rupees of that list.
    await app.field(phone, /^Charged to account/).fill("120");
    await expect(app.dialog(phone).getByText("far from the app's rate of Dec 17, 2026")).toBeVisible();
    await app.finish(phone, "Cancel");
    // Nor is it the list's when it was typed in Settings.
    await app.go(phone, "Settings");
    await app.setting(phone, "INR per USD").fill("90");
    await app.setting(phone, "INR per USD").blur();
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "1200", account: "Dollar Bank", paidIn: "INR" });
    await expect(app.dialog(phone).getByText("From the rate you set in Settings.")).toBeVisible();
    // Also where it is the account that is in that currency.
    await app.fillEntry(phone, { account: "Purse", paidIn: "USD" });
    await expect(app.dialog(phone).getByText("From the rate you set in Settings.")).toBeVisible();
    await app.finish(phone, "Cancel");
    await app.go(phone, "Settings");
    await app.setting(phone, "INR per USD Your rate").fill("");
    await app.setting(phone, "INR per USD Your rate").blur();
  });

  // 1,200 / 80 = 15 and 8,000 / 80 = 100. One that is new goes by the newest list: 1,200 / 100 = 12.
  await app.addEntry(phone, { amount: "1200", account: "Dollar Bank", paidIn: "INR", note: "Socks" });
  const savings = 7_360 * (1 + (0.1 * 19) / 365); // 19 days after 10 December
  const balances = { "City Bank": 50_000 - 1_200 + 4_000, Purse: 8_000, Savings: savings, "Lion Bank": -10, Banco: -1_900, "Dollar Bank": 500 - 15 - 100 - 101.37 - 12 };
  await safe({ balances, entries: { Shoes: 15, "Pocket money": 100, Umbrella: 1_200, Hotel: 101.37, Socks: 12, Gift: 4_000, Laksa: 10, Asado: 1_900 } }, phone);
});

/** An account for the money that someone owes, whose row in Manage has a Record button. */
async function addMoneyLent(phone: Device, currency: string): Promise<void> {
  await app.go(phone, "Manage");
  await app.press(phone, "+ Account");
  await app.field(phone, "Name").fill("Lent");
  await app.choice(phone, "Type").selectOption({ label: "cash" });
  await app.choice(phone, "Currency").selectOption({ label: currency });
  await app.field(phone, "Lent to").fill("Ravi");
  await app.finish(phone, "Save");
}

test("leaving a date moves nothing in a form", async ({ world }) => {
  const phone = await world.device("phone");
  const { touchscreen } = phone.page;
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000" });
  await addMoneyLent(phone, "INR");
  await app.addHolding(phone, { name: "Fund", currency: "INR", kind: "Equity / ETF", cost: "1000", since: "01/06/2026", cashThrough: "City Bank" });
  await app.addDeposit(phone, { name: "Deposit", currency: "INR", amount: "100000", rate: "7", date: "10/12/2025", maturity: "10/12/2026" });

  const save = app.dialog(phone).locator("button[data-variant=primary]").last();
  const line = app.dialog(phone).getByRole("alert");
  /** Two taps on the same spot, the second one after the first has left the date and the form says so. */
  const tapTwice = async (what: Locator): Promise<void> => {
    const { x, y, width, height } = (await what.boundingBox())!;
    await touchscreen.tap(x + width / 2, y + height / 2);
    await expect(line).toBeVisible();
    await touchscreen.tap(x + width / 2, y + height / 2);
  };

  await test.step("a second tap on Save doesn't keep an expense out of the balance", async () => {
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "1200", account: "City Bank", note: "Shoes" });
    await app.typeDate(phone, "15/1");
    await app.dialog(phone).evaluate((d) => d.scrollTo(0, d.scrollHeight));
    await tapTwice(save);
    await expect(app.dialog(phone).getByRole("checkbox", { name: /^For reporting only/ })).not.toBeChecked();
    await app.typeDate(phone, "15/12/2026");
    await app.finish(phone, "Save");
    expect(await shownBalances(phone, ["City Bank"])).toEqual({ "City Bank": 48_800 });
  });

  const trade = async (type: string): Promise<void> => {
    await app.openHolding(phone, "Fund");
    await app.button(app.dialog(phone), "+ Add transaction").click();
    await app.choice(phone, "Type").selectOption({ label: type });
  };
  await test.step("a second tap on the fee doesn't keep a buy out of its account", async () => {
    await trade("Buy");
    await app.field(phone, "Units").fill("10");
    await app.field(phone, /^Price per unit/).fill("500");
    await app.typeDate(phone, "15/1");
    await tapTwice(app.field(phone, /^Fee/));
    await expect(app.dialog(phone).getByRole("checkbox", { name: /Take it out of City Bank/ })).toBeChecked();
    await app.typeDate(phone, "15/12/2026");
    await app.finish(phone, "Save");
    await app.close(phone);
    expect(await shownBalances(phone, ["City Bank"])).toEqual({ "City Bank": 43_800 });
  });

  const correction = async (): Promise<void> => {
    await app.openAccount(phone, "City Bank");
    await app.button(app.dialog(phone), "Correct the balance").click();
  };
  await test.step("a second tap on the balance doesn't make it a debt", async () => {
    await correction();
    await app.field(phone, /^The bank shows/).fill("1500");
    await app.field(phone, "Balance on").fill("15/1");
    await tapTwice(app.field(phone, /^The bank shows/));
    await expect(app.dialog(phone).getByRole("checkbox", { name: /^Overdrawn/ })).not.toBeChecked();
    await app.field(phone, "Balance on").fill("15/12/2026");
    await app.finish(phone, "Record the correction");
    expect(await shownBalances(phone, ["City Bank"])).toEqual({ "City Bank": 1_500 });
  });

  const holding = async (): Promise<void> => {
    await app.go(phone, "Investments");
    await app.press(phone, "+ Add holding");
    await app.choice(phone, "Asset class").selectOption({ label: "Debt / bonds / FD" });
    await app.choice(phone, "Currency").selectOption({ label: "INR" });
    await app.field(phone, /^Maturity date/).fill("01/06/2028");
    await app.pick(app.choice(phone, "Its money moves through"), "City Bank");
  };
  const forms: [form: string, date: string | RegExp, open: () => Promise<void>][] = [
    ["an entry", "Date", () => app.openEntry(phone, "Shoes")],
    ["an account", "As of (optional)", () => app.openAccount(phone, "City Bank")],
    ["its correction", "Balance on", correction],
    ["money lent", "Date", async () => {
      await app.go(phone, "Manage");
      await app.press(phone, /^Record/);
    }],
    ["a holding", "Since", holding],
    ["a buy", "Date", () => trade("Buy")],
    ["a sale", "Date", () => trade("Sell")],
    ["its quantity", "Since", async () => {
      await app.openHolding(phone, "Fund");
      await app.dialog(phone).getByText("Starting position").click();
    }],
    ["a deposit's payout", /^Settle date/, async () => {
      await app.go(phone, "Dashboard");
      await app.press(phone, "Record maturity of Deposit");
    }],
    // There the line has no room beside both buttons. Last, as the screen stays that narrow.
    ["its correction on a narrow phone", "Balance on", async () => {
      await phone.page.setViewportSize({ width: 360, height: 740 });
      await correction();
    }],
  ];
  /** Where each thing in the form is, without the line beside Save. */
  const places = (): Promise<string[]> =>
    app.dialog(phone).evaluate((d) =>
      [...d.querySelectorAll("button, input, select, label, p")]
        .filter((e) => !e.querySelector("[role=alert]"))
        .map((e) => {
          const { x, y, width, height } = e.getBoundingClientRect();
          return `${e.tagName} ${(e.getAttribute("aria-label") ?? e.textContent ?? "").slice(0, 30)}: ${[x, y, width, height].map(Math.round).join(" ")}`;
        }),
    );
  for (const [form, name, open] of forms) {
    await test.step(form, async () => {
      await open();
      const date = app.field(phone, name);
      const whole = await date.inputValue();
      await date.fill("15/1");
      const before = await places();
      await date.blur();
      // Once: not under the field and beside Save, nor twice there.
      await expect(app.dialog(phone).getByText("a date like 31/12/2026")).toHaveCount(1);
      await expect(line).toHaveCount(1);
      await expect.soft(line, `the line of ${form}, wherever that is scrolled to`).toBeInViewport({ timeout: 1_000 });
      expect.soft(await places(), `${form}, once its date was left half typed`).toEqual(before);
      const [words, cancel] = [(await line.boundingBox())!, (await app.button(app.dialog(phone), "Cancel").boundingBox())!];
      expect.soft(words.x + words.width, `the line of ${form} is beside its buttons`).toBeLessThanOrEqual(cancel.x);
      expect.soft(Math.abs(words.y + words.height / 2 - cancel.y - cancel.height / 2), `and as high, in ${form}`).toBeLessThan(2);
      expect.soft(words.height, `and stays in their row, in ${form}`).toBeLessThanOrEqual(68);
      await date.fill(whole);
      await expect(line).toHaveCount(0);
      expect.soft(await places(), `${form}, with its date whole again`).toEqual(before);
      // Tomorrow: some forms say something about that, but not only when the next field is tapped.
      await date.fill("16/12/26");
      const tomorrow = await places();
      await date.blur();
      await expect(date).toHaveValue("16/12/2026");
      expect.soft(await places(), `${form}, once a year in two digits was left`).toEqual(tomorrow);
      // Which they go on saying when half a date is left after it.
      await date.fill("15/1");
      await date.blur();
      await expect(app.dialog(phone).getByText("a date like 31/12/2026")).toBeVisible();
      expect.soft(await places(), `${form}, once half a date was left after tomorrow's`).toEqual(tomorrow);
      await phone.reload();
    });
  }

  await test.step("a field reached with the keyboard isn't behind the buttons", async () => {
    await phone.page.setViewportSize({ width: 390, height: 664 });
    await app.openEntry(phone, "Shoes");
    const note = app.field(phone, "Note");
    await app.field(phone, "Date").focus();
    for (let i = 0; i < 20 && !(await note.evaluate((e) => e === document.activeElement)); i++) await phone.page.keyboard.press("Tab");
    await expect(note).toBeFocused();
    const { y, height } = (await note.boundingBox())!;
    const inFront = await phone.page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [100, y + height - 4]);
    expect(inFront, "at the lower edge of Note").toBe("INPUT");
  });

  await test.step("nor is the reason why a save failed", async () => {
    phone.mayComplain(/The database connection is closing/);
    await phone.clearSiteData();
    await app.dialog(phone).evaluate((d) => d.scrollTo(0, 0));
    await save.click();
    const reason = app.dialog(phone).getByText(/^Not saved/);
    await expect(reason).toBeVisible();
    const { y, height } = (await reason.boundingBox())!;
    expect(y + height, "its end").toBeLessThan((await save.boundingBox())!.y);
  });
});

test("an entry whose account got another currency on another device", async ({ world }) => {
  const [phone, laptop] = await Promise.all([world.device("phone"), world.device("laptop")]);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "Spare", currency: "INR" });
  await app.addAccount(phone, { name: "Purse", currency: "INR" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);

  // Both are right to allow it: neither knows of the other.
  await Promise.all([phone.offline(true), laptop.offline(true)]);
  await app.addEntry(laptop, { amount: "1200", account: "Spare", note: "Shoes" });
  await app.addEntry(laptop, { amount: "1200", account: "Spare", note: "Tea" });
  await app.addEntry(laptop, { type: "Transfer", amount: "1001", account: "Spare", to: "Purse", note: "Pocket money" });
  await app.openAccount(phone, "Spare");
  await app.choice(phone, "Currency").selectOption({ label: "USD" });
  await app.finish(phone, "Save");
  await phone.offline(false);
  await sync.send(world, phone);
  await laptop.offline(false);

  // The merge can't know what the numbers mean, so they stay, and the balance counts them as dollars. It says so
  // before the button is pressed and after it: which ones, where, and what to do.
  const named =
    "Pocket money on Dec 15, 2026, Spare to Purse: \u20B91,001 counts as $1,001. Shoes on Dec 15, 2026, Spare: \u20B91,200 counts as $1,200. Tea on Dec 15, 2026, Spare: \u20B91,200 counts as $1,200.";
  const what = "If the balance is what the bank shows, there is nothing to do. If it isn't, open each one, set its amount in the account's currency to what the bank shows, and save it.";
  await sync.startMerge(laptop);
  const says = await app.said(laptop);
  expect(says).toContain(`After merging, 3 entries count in another currency than they are in. The merge leaves their amounts as they are, and the balance takes the number for the account's currency. ${what} ${named} `);
  expect(says).toContain("Another currency: 3 entries, listed above. Check the balance after merging.");
  await sync.finishMerge(laptop);
  expect(await laptop.page.getByText(/^Merged: /).innerText()).toContain(` 3 entries count in another currency than they are in: ${named} ${what} `);
  await safe({ balances: { Spare: -1_200 - 1_200 - 1_001, Purse: 1_001 }, entries: { Shoes: 1_200, Tea: 1_200, "Pocket money": 1_001 } }, laptop);

  // They are rupees still, and 80 of them are a dollar: 15 dollars, not 1,200. 1,001 rupees are 12.51.
  const book: Book = { balances: { Spare: -15 - 12.51, Purse: 1_001 - 1_200 }, entries: { "Brown shoes": 15, Tea: 1_200, "Pocket money": 12.51 } };
  await app.changeEntry(laptop, "Shoes", { note: "Brown shoes" });
  await app.changeEntry(laptop, "Tea", { account: "Purse" });
  await app.openEntry(laptop, "Pocket money");
  await expect(app.field(laptop, /^Amount \(USD\)/)).toHaveValue("12.51");
  await app.finish(laptop, "Save");
  await safe(book, laptop);
});

test("a bank's file on two devices that have its account in two currencies, and the balance set to what the bank shows", async ({ world }) => {
  const [phone, laptop] = await Promise.all([world.device("phone"), world.device("laptop")]);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "USD" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);

  // The account is in rupees. The phone puts that right, and the laptop, offline, doesn't know it yet.
  await Promise.all([phone.offline(true), laptop.offline(true)]);
  await app.openAccount(phone, "City Bank");
  await app.choice(phone, "Currency").selectOption({ label: "INR" });
  await app.finish(phone, "Save");
  const bring = async (d: Device, more = ""): Promise<void> => {
    await app.startImport(d, "City Bank", "december.csv", `Date,Narration,Withdrawal,Deposit\n14/12/2026,SHOES,800,\n15/12/2026,TEA,40,\n${more}`);
    await app.reviewImport(d);
    await app.answer(d, /^Yes, count them in the balance/);
    await app.doImport(d);
    await app.finish(d, "Done");
  };
  await bring(phone);
  await world.minutes(1);
  // The laptop's file has a row more. A person types what they paid in cash, and then what the bank shows.
  await bring(laptop, "15/12/2026,BREAD,60,\n");
  await app.addEntry(laptop, { amount: "500", account: "City Bank", note: "Cash" });
  await app.correctBalance(laptop, "City Bank", "10000");

  const book: Book = { balances: { "City Bank": 10_000 }, entries: { SHOES: 800, TEA: 40, BREAD: 60, Cash: 500, "Balance correction": 11_400 } };
  await phone.offline(false);
  await sync.send(world, phone);
  await laptop.offline(false);
  await sync.startMerge(laptop);
  const says = await app.said(laptop);
  // Both have two of the rows, and the phone has them in the account's currency already.
  expect(says).toContain("That includes 2 entries whose amount or currency differs though nobody changed it");
  expect(says).toContain(
    "If the balance is what the bank shows, there is nothing to do. If it isn't, open each one, set its amount in the account's currency to what the bank shows, and save it. Leave a balance correction as it is. If the balance still isn't what the bank shows then, use Correct balance on the account. " +
      "Balance correction on Dec 15, 2026, City Bank: $11,400 counts as \u20B911,400. BREAD on Dec 15, 2026, City Bank: $60 counts as \u20B960. Cash on Dec 15, 2026, City Bank: $500 counts as \u20B9500. ",
  );
  await sync.finishMerge(laptop);
  await safe(book, laptop);
  await sync.sent(world, laptop);
  await sync.load(world, phone);
  await safe(book, phone, laptop);

  await test.step("put in rupees by hand all the same, the balance is still what the bank shows", async () => {
    // The correction was made for the numbers as they count: only the other two are to be opened.
    await app.openAccount(phone, "City Bank");
    await app.button(app.dialog(phone), "Correct the balance").click();
    expect(await app.said(phone)).toContain("Check this first: this account has 2 entries in another currency, counted as if in INR (named on the Dashboard, under Net worth). If the balance isn't what the bank shows and money is counted wrongly there, fixing that is better than a correction, which would hide it.");
    await app.finish(phone, "Cancel");
    // The row of the file as the text says. The form worked the 60 out as 4,800 rupees, and the bank shows 60.
    await app.openEntry(phone, "BREAD");
    await expect(app.field(phone, /^Charged to account \(INR\)/)).toHaveValue("4800");
    await app.field(phone, /^Charged to account \(INR\)/).fill("60");
    await app.finish(phone, "Save");
    await app.openEntry(phone, "Cash");
    await app.choice(phone, "Paid in").selectOption({ label: "INR (account)" });
    await app.field(phone, /^Amount \(INR\)/).fill("500");
    await app.finish(phone, "Save");
    await sync.send(world, phone);
    await sync.load(world, laptop);
  });
  await safe(book, phone, laptop);
  for (const d of [phone, laptop]) {
    expect(Object.values((await d.stored()).transactions).map((t) => `${t.note} ${t.amount} ${t.currency}`).sort()).toEqual(["BREAD 60 INR", "Balance correction 11400 USD", "Cash 500 INR", "SHOES 800 INR", "TEA 40 INR"]);
  }
});

test("an entry that the release before left in another currency than its account", async ({ world }) => {
  const [phone, laptop] = await Promise.all([world.device("phone"), world.device("laptop", "previous")]);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "Spare", currency: "INR" });
  await app.addAccount(phone, { name: "Salary", currency: "INR" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  await Promise.all([phone.offline(true), laptop.offline(true)]);
  await app.addEntry(laptop, { amount: "1200", account: "Spare", note: "Shoes" });
  await app.addEntry(laptop, { type: "Income", amount: "80000", account: "Salary", note: "Rent" });
  for (const name of ["Spare", "Salary"]) {
    await app.openAccount(phone, name);
    await app.choice(phone, "Currency").selectOption({ label: "USD" });
    await app.finish(phone, "Save");
  }
  await phone.offline(false);
  await sync.send(world, phone);
  await laptop.offline(false);
  await sync.startMerge(laptop);
  await sync.finishMerge(laptop);
  // In that release a person saw 80,000 dollars on one of them, and set it to the 1,000 that the bank shows.
  await app.correctBalance(laptop, "Salary", "1000");
  await sync.sent(world, laptop);
  await sync.load(world, phone);

  // Nobody's figures change by themselves. The app says what is wrong and what to do.
  const left: Book = { balances: { Spare: -1_200, Salary: 1_000 }, entries: { Shoes: 1_200, Rent: 80_000, "Balance correction": 79_000 } };
  await safe(left, phone, laptop);
  const note = (account: string): Locator => phone.page.getByRole("main").getByText(/in another currency than the account/).filter({ hasText: `${account} (USD)` });
  await test.step("the phone names both, and says first that there is nothing to do when the balance is right", async () => {
    await app.go(phone, "Dashboard");
    await phone.page.getByRole("main").getByRole("button", { name: app.NET_WORTH }).click();
    const toDo = "If the balance is what the bank shows, there is nothing to do. If it isn't, open the entry, set its amount in the account's currency to what the bank shows, and save it.";
    await expect(note("Salary")).toContainText(`Rent on Dec 15, 2026, \u20B980,000. ${toDo}`);
    await expect(note("Spare")).toContainText(`Shoes on Dec 15, 2026, \u20B91,200. ${toDo}`);
  });
  await test.step("opening and saving the one whose balance isn't right puts it right on both", async () => {
    await app.changeEntry(phone, "Shoes", {});
    await app.go(phone, "Dashboard");
    await expect(note("Salary")).toBeVisible();
    await expect(note("Spare")).toBeHidden();
    await sync.send(world, phone);
    await sync.load(world, laptop);
  });
  await safe({ balances: { Spare: -15, Salary: 1_000 }, entries: { ...left.entries, Shoes: 15 } }, phone, laptop);
});

test("a point in an amount of pesos is refused in every form", async ({ world }) => {
  const phone = await world.device("phone");
  world.services.rates = { ...world.services.rates, CLP: 950 };
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "Banco", currency: "CLP", opening: "900000" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "900" });
  await app.addDeposit(phone, { name: "Deposit", currency: "CLP", amount: "100000", rate: "7", date: "10/12/2025", maturity: "10/12/2026" });
  await app.addHolding(phone, { name: "Fund", currency: "CLP", kind: "Equity / ETF", paysOut: true, units: "10", cost: "1000", since: "01/06/2026" });
  await app.addHolding(phone, { name: "Bond", currency: "CLP", kind: "Debt / bonds / FD", cost: "1000", since: "01/06/2026", value: "1000" });
  await addMoneyLent(phone, "CLP");
  await app.refreshRates(phone);

  /** The boxes of the open form that take 1.200: a rate, a price for one, units and other currencies. */
  const takesPoint = async (): Promise<string[]> => {
    const names: string[] = [];
    for (const box of await app.dialog(phone).locator("input[inputmode=decimal]").all()) {
      const was = await box.inputValue();
      await box.fill("1.200");
      if ((await box.getAttribute("aria-invalid")) !== "true") {
        names.push(await box.evaluate((e: HTMLInputElement) => e.getAttribute("aria-label") ?? e.labels![0].querySelector("span")!.textContent!));
      }
      await box.fill(was);
    }
    return names;
  };
  const entry = async (e: app.Entry): Promise<void> => {
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, e);
  };
  const newHolding = async (kind: string): Promise<void> => {
    await app.go(phone, "Investments");
    await app.press(phone, "+ Add holding");
    await app.choice(phone, "Currency").selectOption({ label: "CLP" });
    await app.choice(phone, "Asset class").selectOption({ label: kind });
  };
  const trade = async (holding: string, type: string): Promise<void> => {
    await app.openHolding(phone, holding);
    await app.button(app.dialog(phone), "+ Add transaction").click();
    await app.choice(phone, "Type").selectOption({ label: type });
  };
  const settle = async (): Promise<void> => {
    await app.go(phone, "Dashboard");
    await app.press(phone, "Record maturity of Deposit");
  };
  const forms: [form: string, open: () => Promise<void>, takes: string[]][] = [
    ["an entry", () => entry({ account: "Banco" }), []],
    ["a purchase abroad", () => entry({ account: "Banco", paidIn: "USD" }), ["Amount (USD)", "Rate (1 USD = ? CLP)"]],
    ["a transfer from dollars", () => entry({ type: "Transfer", account: "Dollar Bank", to: "Banco", amount: "10" }), ["Amount (USD)", "Rate (1 USD = ? CLP)"]],
    ["an account with tiers of interest", async () => {
      await app.openAccount(phone, "Banco");
      await app.dialog(phone).getByRole("checkbox", { name: /^Earns interest/ }).check();
      await app.choice(phone, "Rate").selectOption({ label: "Rate by balance (tiers)" });
    }, ["Rate (% p.a.)", "Rate (% p.a.)"]],
    ["its correction", async () => {
      await app.openAccount(phone, "Banco");
      await app.button(app.dialog(phone), "Correct the balance").click();
    }, []],
    ["money lent", async () => {
      await app.go(phone, "Manage");
      await phone.page.getByRole("button", { name: /^Record/ }).first().click();
    }, []],
    ["a new fund", () => newHolding("Equity / ETF"), ["Quantity (units held)"]],
    ["a new flat", () => newHolding("Real estate"), []],
    ["a new deposit", async () => {
      await newHolding("Debt / bonds / FD");
      await app.dialog(phone).getByRole("checkbox", { name: /^This is a fixed deposit/ }).check();
    }, ["Interest rate (% p.a.)", "Tenure"]],
    ["a purchase", () => trade("Fund", "Buy"), ["Units", "Price per unit (CLP)"]],
    ["a dividend", () => trade("Fund", "Dividend received"), []],
    ["a part of a bond sold", async () => {
      await trade("Bond", "Sell");
      await app.answer(phone, "A part");
    }, []],
    ["a deposit paid out", async () => {
      await settle();
      await app.pick(app.choice(phone, "Paid into"), "Banco");
    }, []],
    ["a deposit paid out in dollars", async () => {
      await settle();
      await app.pick(app.choice(phone, "Paid into"), "Dollar Bank");
    }, ["Amount received (USD)", "Rate (USD for 1 CLP)"]],
    ["a deposit renewed", async () => {
      await settle();
      await app.dialog(phone).getByRole("combobox").first().selectOption({ label: "Renewed: put into new deposits" });
    }, ["Interest rate (% p.a.)", "Tenure"]],
  ];
  for (const [form, open, takes] of forms) {
    await open();
    expect.soft(await takesPoint(), form).toEqual(takes);
    await phone.reload();
  }
});
