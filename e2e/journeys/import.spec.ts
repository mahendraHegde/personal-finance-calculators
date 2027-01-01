// Files from a bank: every row comes in once, whatever the app has already, and an undo takes out
// what the file brought and nothing else.

import type { Device } from "../support/devices";
import * as rec from "../support/recurring";
import * as app from "../support/screens";
import { type Book, money, safe, SOON } from "../support/safety";
import { expect, test } from "../support/test";

test("a bank's files: read, matched, imported again and undone", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  await app.addEntry(phone, { amount: "500", date: "02/12/2026", account: "City Bank", note: "Groceries" });
  const book: Book = { balances: { "City Bank": 49_500 }, entries: { Groceries: 500 } };

  const start: Parameters<typeof app.statement>[1][] = [
    ["02/12/2026", "BIG BAZAAR", 500, 0],
    ["03/12/2026", "METRO", 200, 0],
    ["05/12/2026", "SALARY", 0, 30_000],
  ];
  await test.step("the first file: its dates and one entry typed before are asked about", async () => {
    await app.startImport(phone, "City Bank", "early december.csv", app.statement(50_000, ...start));
    // Each of these days could also be a month. The app must not choose by itself.
    await expect(app.dialog(phone).getByRole("button", { name: "Answer the question first" })).toBeDisabled();
    await app.answer(phone, /The day comes first/);
    await app.reviewImport(phone);
    await app.answer(phone, /^The same: don't add it again/);
    await app.answer(phone, /^Yes, count them in the balance/);
    expect(await app.doImport(phone)).toContain("Imported 2 transactions");
    await app.finish(phone, "Done");
  });
  Object.assign(book.entries, { METRO: 200, SALARY: 30_000 });
  book.details = {
    Groceries: { date: "2026-12-02", account: "City Bank" },
    METRO: { date: "2026-12-03", account: "City Bank" },
    SALARY: { date: "2026-12-05", account: "City Bank" },
  };
  book.balances["City Bank"] = 49_500 - 200 + 30_000;
  await safe(book, phone);

  await test.step("an imported entry is corrected by hand, and the same file brings nothing new", async () => {
    await app.changeEntry(phone, "METRO", { note: "Metro card" });
    await app.startImport(phone, "City Bank", "early december.csv", app.statement(50_000, ...start));
    await expect(app.dialog(phone).getByText("Nothing new in this file")).toBeVisible();
    await expect(app.dialog(phone).getByRole("button", { name: "Nothing to import" })).toBeDisabled();
    await app.leave(phone);
  });
  delete book.entries.METRO;
  book.entries["Metro card"] = 200;
  delete book.details.METRO;
  book.details["Metro card"] = { date: "2026-12-03", account: "City Bank" };
  await safe(book, phone);

  await test.step("the whole month: only its new rows, two equal ones included", async () => {
    await app.addEntry(phone, { amount: "45", date: "10/12/2026", account: "City Bank", note: "Taxi" });
    const month = app.statement(
      50_000,
      ...start,
      ["10/12/2026", "CAFE", 45, 0],
      ["10/12/2026", "RIDE APP", 45, 0],
      ["13/12/2026", "TEA STALL", 20, 0],
      ["13/12/2026", "TEA STALL", 20, 0],
    );
    await app.startImport(phone, "City Bank", "december.csv", month);
    // The app takes the cafe for the taxi. The other row of that day is the right one.
    await app.dialog(phone).getByRole("button", { name: "It is this one" }).click();
    await expect(app.dialog(phone).getByText(/In the file: RIDE APP/)).toBeVisible();
    await app.answer(phone, /^The same: don't add it again/);
    await app.answer(phone, /^Yes, count them in the balance/);
    expect(await app.doImport(phone)).toContain("Imported 3 transactions");
    await app.finish(phone, "Done");
  });
  const before = structuredClone(book);
  Object.assign(book.entries, { Taxi: 45, CAFE: 45, "TEA STALL": [20, 20] });
  Object.assign(book.details, { Taxi: { date: "2026-12-10" }, CAFE: { date: "2026-12-10" }, "TEA STALL": { date: "2026-12-13", account: "City Bank" } });
  // The bank's own balance after the last row: 50,000 - 500 - 200 + 30,000 - 45 - 45 - 20 - 20.
  book.balances["City Bank"] = 79_170;
  await safe(book, phone);

  await test.step("undo the last file: its rows go, what was typed stays", async () => {
    expect(await app.undoLastImport(phone)).toBe("Import undone. Took out 3 transactions. Set 1 entry back as it was.");
  });
  before.entries.Taxi = 45;
  before.balances["City Bank"] = 79_300 - 45;
  await safe(before, phone);

  await test.step("an entry matched with a file's row while another tab has its form open: saved from there, the file still brings nothing", async () => {
    const other = await phone.anotherTab();
    await app.openEntry(other, "Taxi");
    const rides = app.statement(50_000, ...start, ["10/12/2026", "RIDE APP", 45, 0], ["12/12/2026", "SHOP", 60, 0]);
    await app.startImport(phone, "City Bank", "rides.csv", rides);
    await app.answer(phone, /^The same: don't add it again/);
    await app.answer(phone, /^Yes, count them in the balance/);
    expect(await app.doImport(phone)).toContain("Imported 1 transaction");
    await app.finish(phone, "Done");
    await app.changeEntry(phone, "Taxi", { note: "Taxi home" });

    await app.fillEntry(other, { amount: "40" });
    await app.button(app.dialog(other), "Save").click();
    await expect(app.dialog(other).getByRole("alertdialog")).toContainText("note: now Taxi home. It was Taxi.");
    await app.finish(other, "Save mine");
    await app.startImport(other, "City Bank", "rides.csv", rides);
    await expect(app.dialog(other).getByText("Nothing new in this file")).toBeVisible();
    await app.leave(other);
    await other.page.close();
    await phone.comesBack();
  });
  Object.assign(before.entries, { Taxi: 40, SHOP: 60 });
  before.balances["City Bank"] = 79_300 - 40 - 60;
  await safe(before, phone);

  const paid: NonNullable<Book["recurring"]> = { Internet: { "2026-12-11": 1_180 }, "Phone plan": {} };
  before.recurring = paid;
  await test.step("two recurring payments: the file has the one the app added, beside one of that amount that was typed for the day before, and the other one two days before it is due", async () => {
    await rec.addRule(phone, { name: "Internet", amount: "1180", every: "Every month", first: "11/12/2026", account: "City Bank" });
    await rec.addRule(phone, { name: "Phone plan", amount: "399", every: "Every month", first: "17/12/2026", account: "City Bank" });
    await app.addEntry(phone, { amount: "1180", date: "10/12/2026", account: "City Bank", note: "Parents" });
    await rec.settle(phone, "Internet", "Dec 11, 2026", "No, keep both");
    await app.startImport(phone, "City Bank", "bills.csv", app.statement(79_200, ["11/12/2026", "UPI 4471", 1_180, 0], ["12/12/2026", "FIBRE NET", 1_180, 0], ["15/12/2026", "MOBILE CO", 399, 0]));
    // UPI 4471 went to the parents. By the days each row is nearer to the other one's entry, so both are different
    // payments, and then each is asked about with its own (BUG-181, BUG-188).
    const compared = (pairs: readonly (readonly [string, string])[]): Promise<void[]> =>
      Promise.all(pairs.map(([row, entry]) => expect(app.dialog(phone).getByRole("listitem").filter({ hasText: `In the file: ${row}` }).filter({ hasText: `Already here: ${entry}, ` })).toHaveCount(1)));
    const again = app.dialog(phone).getByRole("radiogroup", { name: "Are these 2 rows other entries you already have?" });
    await compared([["UPI 4471", "Internet"], ["FIBRE NET", "Parents"]]);
    await expect(again).toHaveCount(0);
    await app.answer(phone, /^Different payments: import them too/);
    await compared([["UPI 4471", "Parents"], ["FIBRE NET", "Internet"]]);
    await again.getByRole("radio", { name: /^The same: don't add them again/ }).click();
    await app.answer(phone, /^Yes, count them in the balance/);
    expect(await app.doImport(phone)).toContain("Imported 1 transaction");
    await app.finish(phone, "Done");
  });
  Object.assign(before.entries, { Parents: 1_180, "MOBILE CO": 399 });
  before.balances["City Bank"] = 79_200 - 2 * 1_180 - 399; // as the bank says
  await safe(before, phone);
  await test.step("on the day the app asks, and doesn't count it twice", async () => {
    await world.days(2);
    await app.toEntries(phone);
    await expect(rec.questions(phone)).toContainText("MOBILE CO");
    await safe(before, phone);
    await rec.settle(phone, "Phone plan", "Dec 17, 2026", "Yes, the same");
  });
  await safe(before, phone);
  await test.step("the file is undone: the app adds that payment itself, and keeps the other one", async () => {
    expect(await app.undoLastImport(phone)).toBe("Import undone. Took out 1 transaction. Set 2 entries back as they were.");
  });
  delete before.entries["MOBILE CO"];
  paid["Phone plan"] = { "2026-12-17": 399 };
  await safe(before, phone);
});

test("a past that the balance already has in it", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  await app.startImport(phone, "City Bank", "october.csv", app.statement(48_000, ["14/10/2026", "SHOES", 1_000, 0], ["28/10/2026", "SALARY", 0, 3_000]));
  // The 14th can't be a month, so the app knows the order by itself.
  await app.reviewImport(phone);
  await app.answer(phone, /^No, only in income and spending/);
  await app.doImport(phone);
  await app.finish(phone, "Done");
  // What was there on the first of November is not changed by what came before.
  const book: Book = { balances: { "City Bank": 50_000 }, entries: { SHOES: 1_000, SALARY: 3_000 }, details: { SHOES: { date: "2026-10-14" }, SALARY: { date: "2026-10-28" } } };
  await safe(book, phone);

  await test.step("both are typed by hand as well: a double press on \"Both are right\" answers for one pair only", async () => {
    await app.addEntry(phone, { amount: "1000", date: "14/10/2026", account: "City Bank", note: "Boots" });
    await app.addEntry(phone, { type: "Income", amount: "3000", date: "28/10/2026", account: "City Bank", note: "October pay" });
    const settings = phone.page.getByRole("main");
    const right = app.button(settings, "Both are right");
    await app.go(phone, "Settings");
    await app.press(phone, "Look for doubles");
    await expect(right).toHaveCount(2);
    await app.pressSameSpot(phone, right.first(), () => expect(right).toHaveCount(1));
    // The newest pair comes first, so that was the pay.
    await expect(settings.getByText("Boots"), "nobody has read this pair yet").toBeVisible();
    await right.click();
    await expect(settings.getByText("Nothing left to look at.")).toBeVisible();
  });
  Object.assign(book.entries, { Boots: 1_000, "October pay": 3_000 });
  book.balances["City Bank"] = 50_000 - 1_000 + 3_000; // typed by hand, they count
  await safe(book, phone);
});

/** Money out and money in, each with its number of rows. */
interface Totals {
  out: [total: number, rows: number];
  in: [total: number, rows: number];
}
/** What the review says it is going to import. */
async function onReview(d: Device): Promise<Totals> {
  const [, out, rowsOut, into, rowsIn] = /Money out (none|\S+) (\d+) rows? Money in (none|\S+) (\d+) rows?/.exec(await app.said(d))!;
  const amount = (text: string): number => (text === "none" ? 0 : money(text));
  return { out: [amount(out), Number(rowsOut)], in: [amount(into), Number(rowsIn)] };
}
/** The same added up from the rows that are stored for this account. */
async function fromFiles(d: Device, account: string): Promise<Totals> {
  const { accounts, transactions } = await d.stored();
  const rows = Object.values(transactions).filter((t) => t.id.startsWith("imptxn:") && accounts[String(t.accountId)].name === account);
  const total = (type: string): [number, number] => {
    const amounts = rows.filter((t) => t.type === type).map((t) => Number(t.amount));
    return [amounts.reduce((sum, amount) => sum + amount, 0), amounts.length];
  };
  return { out: total("expense"), in: total("income") };
}

test("files as banks and cards write them, and files that can't be used", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "200000", asOf: "01/11/2026" });
  await app.addAccount(phone, { name: "Dollar Savings", currency: "USD", opening: "1000", asOf: "01/11/2026" });
  const book: Book = { balances: { "City Bank": 200_000, "Dollar Savings": 1_000 }, entries: {}, details: {} };
  const dialog = () => app.dialog(phone); // the page is another one after the app was closed

  await test.step("files that can't be used: each says why, and nothing changes", async () => {
    await app.go(phone, "Transactions");
    await app.press(phone, "Import CSV");
    await app.pick(app.choice(phone, "Which account is the file for?"), "City Bank");
    const file = dialog().getByRole("button", { name: "The CSV file", exact: true });
    const photo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]);
    for (const [name, content, why] of [
      ["empty.csv", "", "There is nothing in it."],
      ["headings.csv", "Date,Narration,Withdrawal,Deposit,Balance\r\n", "It has one line only, so there are no rows to import."],
      ["statement.pdf", "%PDF-1.7\n%", "This is a PDF, and only CSV can be read."],
      ["statement.xlsx", "PK\x03\x04", "This is an Excel file, and only CSV can be read."],
      ["signed out.csv", "<!DOCTYPE html><html><body>Sign in again</body></html>", "This is a web page saved with another name"],
      ["photo.csv", photo, "It has one column only."],
    ] as const) {
      await app.chooseFile(phone, file, name, content);
      await expect(dialog().getByRole("alert")).toContainText(why);
      await expect(dialog().getByText("Step 1 of 4")).toBeVisible();
    }
    await app.chooseFile(phone, file, "february.csv", "Date,Narration,Withdrawal,Deposit,Balance\n30/02/2026,TEA,10.00,,990.00\n31/02/2026,SHOES,100.00,,890.00\n");
    await expect(app.button(dialog(), "Next")).toBeEnabled();
    await phone.frozen(async () => {
      await app.button(dialog(), "Next").press("Enter");
      await dialog().getByText("Step 4 of 4").waitFor();
      await expect(dialog().locator("[tabindex='-1']:focus")).toHaveCount(1);
      await phone.page.keyboard.press("Tab");
      await expect(dialog().locator(":focus"), "Tab stays in the window while all in it is off").toHaveCount(1, SOON);
    });
    await dialog().getByRole("button", { name: /^2 rows skipped/ }).click();
    for (const day of ["30/02/2026", "31/02/2026"]) await expect(dialog().getByText(`Unrecognised date "${day}"`)).toBeVisible();
    await expect(app.button(dialog(), "Nothing to import")).toBeDisabled();
    await app.leave(phone);
  });

  await test.step("a column for what is still to be paid, beside the amount", async () => {
    const file = "Date,Text,Value,Amount due,Dr/Cr\n13/12/2026,SHOP,500.00,700.00,DR\n14/12/2026,PAY,900.00,300.00,CR\n";
    await app.startImport(phone, "City Bank", "due.csv", file);
    await expect(dialog().getByText("To go on, choose the column for the amount.")).toBeVisible();
    await app.pick(app.choice(phone, "Amount"), "Value");
    await app.reviewImport(phone);
    expect(await onReview(phone), "the amounts, not what is still to be paid").toEqual({ out: [500, 1], in: [900, 1] });
    await app.leave(phone);
  });
  await safe(book, phone);

  await test.step("a bank's file with everything at once: its own details on top, quotes, commas in names and amounts, the newest row first, a total at the end", async () => {
    // Only the order of the rows says that 02/12 is in December: read the other way, they jump about.
    const file = [
      "Statement of account,,,,",
      "Period,01/11/2026 to 15/12/2026,,,",
      "",
      "Txn Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance",
      '10/12/2026,"REFUND ""SHOE SHOP""",,"1,999.00","3,03,028.50"',
      '02/12/2026,CHAI,20.00,,"3,01,029.50"',
      '02/12/2026,"TAILOR, MAIN STREET",450.50,,"3,01,049.50"',
      '09/11/2026,SALARY,,"1,20,000.00","3,01,500.00"',
      '05/11/2026,"RENT, NOVEMBER","18,500.00",,"1,81,500.00"',
      'Total,,"18,970.50","1,21,999.00",',
      "",
    ].join("\r\n");
    // A slow phone: when it's done with the file, the window has been open for more than a second.
    await phone.page.evaluate(() => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = async function () {
        Blob.prototype.arrayBuffer = read;
        const [bytes, until] = [await read.call(this), Date.now() + 1000];
        void (async () => {
          for (let i = 0; i < 20; i++) await null; // the app has the file, and hasn't shown it yet
          while (Date.now() < until);
          setTimeout(() => (document.body.dataset.next = document.querySelector("[role=dialog] fieldset:disabled") ? "off" : "on"), 500);
        })();
        return bytes;
      };
    });
    await app.startImport(phone, "City Bank", "autumn.csv", file);
    await expect(phone.page.locator("body"), "half a second later the buttons of the new step still wait").toHaveAttribute("data-next", "off");
    await app.pressSameSpot(phone, app.button(dialog(), "Next"), () => dialog().getByText("Step 4 of 4").waitFor());
    // 18,500 + 450.50 + 20 out, 120,000 + 1,999 in. The total line is not a row.
    const totals: Totals = { out: [18_970.5, 3], in: [121_999, 2] };
    expect(await onReview(phone), "a double press on Next leaves no row out").toEqual(totals);
    await expect(dialog().getByRole("button", { name: /^1 row skipped/ })).toBeVisible();
    await expect(dialog().getByText("The statement ends at \u20B93,03,028.50 on Dec 10, 2026.")).toBeVisible();
    await app.answer(phone, /^Yes, count them in the balance/);
    // On a laptop the window gets smaller, so the same spot is on the dark area beside it then.
    const size = phone.page.viewportSize()!;
    await phone.page.setViewportSize({ width: 1280, height: 720 });
    const go = app.button(dialog(), /^Import \d+/), done = app.button(dialog(), "Done");
    await phone.frozen(async () => {
      await go.click({ trial: true }); // scrolled to, and it stands still
      const at = await app.middle(go);
      await phone.page.mouse.click(at.x, at.y);
      await done.waitFor();
      expect(await dialog().evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at), "the window is over it").toBe(false);
      await phone.pass(900);
      await phone.page.mouse.click(at.x, at.y);
    });
    await expect(done, "a double press on Import doesn't close what it says").toBeEnabled(SOON);
    await expect(dialog()).toContainText("Imported 5 transactions");
    await phone.page.setViewportSize(size);
    await app.finish(phone, "Done");
    expect(await fromFiles(phone, "City Bank")).toEqual(totals);
  });
  // As the bank says itself in the first of its rows.
  book.balances["City Bank"] = 303_028.5;
  Object.assign(book.entries, { 'REFUND "SHOE SHOP"': 1_999, CHAI: 20, "TAILOR, MAIN STREET": 450.5, SALARY: 120_000, "RENT, NOVEMBER": 18_500 });
  Object.assign(book.details!, { 'REFUND "SHOE SHOP"': { date: "2026-12-10", account: "City Bank" }, CHAI: { date: "2026-12-02" }, SALARY: { date: "2026-11-09" }, "RENT, NOVEMBER": { date: "2026-11-05" } });
  await safe(book, phone);

  await test.step("a file from abroad: a byte order mark, semicolons, the month first, and Dr or Cr beside the amount", async () => {
    // 3,500, 3,459.75 and 3,455.25 are what was there after each row. They stand before the amount.
    const file = [
      '\uFEFF"Posted; local time";Details;Balance;Amount;Dr/Cr',
      "11/13/2026;PAYROLL;3,500.00;2,500.00;Cr",
      "11/30/2026;BOOKS, ONLINE;3,459.75;40.25;Dr",
      "12/02/2026;COFFEE;3,455.25;4.50;Dr",
      "",
    ].join("\r\n");
    await app.startImport(phone, "Dollar Savings", "dollars.csv", file);
    // No word in the headings says that the first one is the date, and still the others are known.
    await app.reviewImport(phone);
    const totals: Totals = { out: [44.75, 2], in: [2_500, 1] };
    expect(await onReview(phone)).toEqual(totals);
    await app.answer(phone, /^Yes, count them in the balance/);
    await app.doImport(phone);
    await app.finish(phone, "Done");
    expect(await fromFiles(phone, "Dollar Savings")).toEqual(totals);
  });
  book.balances["Dollar Savings"] = 1_000 + 2_500 - 40.25 - 4.5;
  Object.assign(book.entries, { PAYROLL: 2_500, "BOOKS, ONLINE": 40.25, COFFEE: 4.5 });
  Object.assign(book.details!, { PAYROLL: { date: "2026-11-13", account: "Dollar Savings" }, COFFEE: { date: "2026-12-02" } });
  await safe(book, phone);

  await test.step("the same without a balance, and with the bank's own number for each row before its text", async () => {
    const file = ["Posted,Reference,Description,Amount,Dr/Cr", "12/14/2026,100234,SKI BOOTS,520.00,DR", "12/15/2026,100235,BOOK BACK,20.00,CR", ""].join("\n");
    await app.startImport(phone, "Dollar Savings", "december.csv", file);
    await app.reviewImport(phone);
    const totals: Totals = { out: [520, 1], in: [20, 1] };
    expect(await onReview(phone)).toEqual(totals);
    await app.answer(phone, /^Yes, count them in the balance/);
    expect(await app.doImport(phone)).toContain("Imported 2 transactions");
    await app.finish(phone, "Done");
  });
  book.balances["Dollar Savings"] = 3_455.25 - 520 + 20;
  Object.assign(book.entries, { "SKI BOOTS": 520, "BOOK BACK": 20 });
  book.details!["SKI BOOTS"] = { date: "2026-12-14", account: "Dollar Savings" };
  await safe(book, phone);

  await test.step("a card that the bank pays by itself: a month later its statement was paid with what was typed", async () => {
    await app.addAccount(phone, { name: "Red Card", type: "credit card", currency: "INR", autoPay: { from: "City Bank", closes: "20", paid: "5" } });
    await app.addEntry(phone, { amount: "1000", date: "02/12/2026", account: "Red Card", note: "Shoes" });
    await world.days(30);
    await world.minutes(1);
  });
  book.balances = { ...book.balances, "City Bank": 302_028.5, "Red Card": 0 };
  Object.assign(book.entries, { Shoes: 1_000, "Statement auto-pay": 1_000 });
  book.details!["Statement auto-pay"] = { date: "2027-01-05", account: "City Bank" };
  await safe(book, phone);

  const cardFile = async (again: boolean): Promise<void> => {
    const file = "Date,Description,Amount\n02/12/2026,SHOE SHOP,1000.00\n08/12/2026,GROCER,900.00\n05/01/2027,PAYMENT RECEIVED,1900.00 Cr\n13/01/2027,CINEMA,50.00\n";
    await app.startImport(phone, "Red Card", "card.csv", file);
    // The app remembers how this card writes its files.
    if (!again) await app.reviewImport(phone);
    await app.answer(phone, /^The same: don't add it again/);
    await app.answer(phone, /^Yes, count them in the balance/);
    await app.answer(phone, /^Leave it out: auto-pay records it/);
    expect(await onReview(phone)).toEqual({ out: [950, 2], in: [0, 0] });
    await expect(dialog().getByText("Red Card: \u20B90 now, \u20B950 owed after")).toBeVisible();
    await expect(dialog().getByText("City Bank: \u20B93,02,028.50 now, \u20B93,01,128.50 after")).toBeVisible();
    expect(await app.doImport(phone)).toContain("Imported 2 transactions");
    await app.finish(phone, "Done");
    await world.minutes(1);
  };
  const paid = structuredClone(book);
  await test.step("the card's own file: the payment in it is the one that auto-pay recorded, now for all of the statement", () => cardFile(false));
  // The statement of 20 December is 1,000 + 900. The cinema is for the next one.
  Object.assign(book.entries, { GROCER: 900, CINEMA: 50, "Statement auto-pay": 1_900 });
  Object.assign(book.balances, { "City Bank": 303_028.5 - 1_900, "Red Card": -50 });
  await safe(book, phone);

  await test.step("undone, and read once more", async () => {
    expect(await app.undoLastImport(phone)).toBe("Import undone. Took out 2 transactions. Set 1 entry back as it was.");
    await world.minutes(1);
    await safe(paid, phone);
    await cardFile(true);
  });
  await safe(book, phone);

  await test.step("the bank's file has that payment too", async () => {
    await app.startImport(phone, "City Bank", "january.csv", "Txn Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance\n05/01/2027,RED CARD BILL,1900.00,,301128.50\n13/01/2027,BUS,30.00,,301098.50\n");
    await app.answer(phone, /^The same: don't add it again/);
    await app.answer(phone, /^Yes, count them in the balance/);
    await expect(dialog().getByText("City Bank: \u20B93,01,128.50 now, \u20B93,01,098.50 after")).toBeVisible();
    expect(await app.doImport(phone)).toContain("Imported 1 transaction");
    await app.finish(phone, "Done");
  });
  // The bank's own balance after its last row: 303,028.50 - 1,900 - 30.
  book.balances["City Bank"] = 301_098.5;
  book.entries.BUS = 30;
  await safe(book, phone);
});

test("a price rise: the bank has a recurring payment with another amount than the app", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "10000", asOf: "01/11/2026" });
  await rec.addRule(phone, { name: "Netflix", amount: "649", every: "Every month", first: "05/11/2026", account: "City Bank" });
  const paid: Record<string, number> = { "2026-11-05": 649, "2026-12-05": 649 };
  const book: Book = { balances: { "City Bank": 10_000 - 649 - 649 }, entries: {}, recurring: { Netflix: paid } };
  await safe(book, phone);

  // The bank takes 699 from December on.
  const file = app.statement(10_000, ["05/11/2026", "NETFLIX.COM", 649, 0], ["06/12/2026", "NETFLIX.COM", 699, 0], ["14/12/2026", "SALARY", 0, 30_000]);
  const notice = app.dialog(phone).getByText("Not in this file: ");
  await test.step("before anything is saved, the review names December's, the bank's row and what to do", async () => {
    await app.startImport(phone, "City Bank", "statement.csv", file);
    await app.reviewImport(phone);
    await expect(notice).toHaveText("Not in this file: Netflix, \u20B9649 on Dec 5, 2026");
    const said = await app.said(phone);
    expect(said).toContain("The file has NETFLIX.COM, \u20B9699 on Dec 6, 2026.");
    expect(said).toContain("Change your entry to \u20B9699 under Transactions first, then read the file again. If that is the new price, change it under Recurring too.");
    // November's has the bank's amount and is asked about. December's row looks like nothing that is here.
    expect(said).toContain("1 row looks like an entry you already have. Is it the same one?");
    await app.answer(phone, /^A different payment: import it too/);
    await expect(notice, "then the file hasn't got November's either").toHaveText("Not in this file: 2 recurring payments");
    await app.answer(phone, /^The same: don't add it again/);
    await expect(notice).toHaveText("Not in this file: Netflix, \u20B9649 on Dec 5, 2026");
    await app.leave(phone);
  });
  await safe(book, phone);

  await test.step("December's is changed, and the price from the next one on. The file once more: every payment is there once", async () => {
    await rec.changePayment(phone, "Netflix", "Dec 5, 2026", { amount: "699" });
    await rec.changeRule(phone, "Netflix", { amount: "699" });
    await app.startImport(phone, "City Bank", "statement.csv", file);
    await app.reviewImport(phone);
    await app.answer(phone, /^The same: don't add them again/);
    await expect(notice).toHaveCount(0);
    await app.answer(phone, /^Yes, count them in the balance/);
    expect(await app.doImport(phone)).toContain("Imported 1 transaction");
    await app.finish(phone, "Done");
  });
  paid["2026-12-05"] = 699;
  book.entries.SALARY = 30_000;
  // As the bank says: 10,000 - 649 - 699 + 30,000.
  book.balances["City Bank"] = 38_652;
  await safe(book, phone);
});
