// Recurring expenses and income: the app adds each payment by itself once its day has come, with that
// day as its date. Every one is there once, whatever the person, another device or a wrong clock did.

import * as app from "../support/screens";
import * as rec from "../support/recurring";
import { type Book, holds, safe } from "../support/safety";
import * as sync from "../support/sync";
import { expect, test, type World } from "../support/test";

/** With a folder in Drive, the app adds nothing before it has looked there, and without a connection it
 *  waits half a minute for that. */
const untilAdded = (world: World): Promise<void> => world.minutes(1);

test("seven of them over half a year, on a phone that is opened now and then", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addPerson(phone, "Ravi");
  await app.addCategory(phone, "Fun");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "100000", asOf: "01/11/2026" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "1000", asOf: "01/11/2026" });
  await app.addEntry(phone, { amount: "400", date: "14/12/2026", account: "City Bank", note: "Lunch" });

  await test.step("one for each kind of repetition: only the one that began in the past adds something now", async () => {
    await rec.addRule(phone, { name: "Gym", amount: "250", every: "Every week", first: "17/12/2026", account: "City Bank" });
    await rec.addRule(phone, { name: "Rent", amount: "8000", every: "Every month", first: "31/12/2026", account: "City Bank" });
    await rec.startRule(phone, { name: "Insurance", amount: "3000", every: "Every 3 months", first: "30/11/2026", account: "City Bank" });
    await expect(rec.whatItDoes(phone), "it names what it adds now").toContainText("Nov 30, 2026");
    await app.finish(phone, "Save");
    await rec.addRule(phone, { name: "Domain", amount: "12", every: "Every year", first: "20/12/2026", account: "Dollar Bank" });
    await rec.addRule(phone, { type: "Income", name: "Salary", amount: "50000", every: "Every month", first: "01/01/2027", account: "City Bank" });
    // The account is Asha's. One is for both, the other one is Ravi's alone.
    await rec.addRule(phone, { name: "Netflix", amount: "649", every: "Every month", first: "05/01/2027", account: "City Bank", category: "Fun", between: ["Asha", "Ravi"] });
    await rec.addRule(phone, { name: "Music", amount: "160", every: "Every month", first: "10/01/2027", account: "City Bank", person: "Ravi" });
  });
  const paid: NonNullable<Book["recurring"]> = { Gym: {}, Rent: {}, Insurance: { "2026-11-30": 3_000 }, Domain: {}, Salary: {}, Netflix: {}, Music: {} };
  const book: Book = { balances: { "City Bank": 100_000 - 400 - 3_000, "Dollar Bank": 1_000 }, entries: { Lunch: 400 }, recurring: paid };
  await safe(book, phone);

  await test.step("the list: what, how often, when next, from where and whose, and what they come to in a month", async () => {
    const all = ["Domain", "Gym", "Insurance", "Music", "Netflix", "Rent", "Salary"];
    await expect.poll(() => rec.parts(phone)).toEqual({ active: all, paused: [], stopped: [] });
    for (const [name, ...says] of [
      ["Gym", "\u20B9250", "week", "Dec 17, 2026", "City Bank", "Asha"],
      ["Rent", "\u20B98,000", "month", "Dec 31, 2026", "City Bank", "Asha"],
      ["Insurance", "\u20B93,000", "3 months", "Feb 28, 2027", "City Bank", "Asha"],
      ["Domain", "$12", "year", "Dec 20, 2026", "Dollar Bank", "Asha"],
      ["Salary", "\u20B950,000", "month", "Jan 1, 2027", "City Bank", "Asha"],
      ["Netflix", "\u20B9649", "month", "Jan 5, 2027", "City Bank", "Asha", "Ravi"],
      ["Music", "\u20B9160", "month", "Jan 10, 2027", "City Bank", "Ravi"],
    ]) {
      for (const text of says) await expect(rec.ruleRow(phone, name), `the line of ${name}`).toContainText(text);
    }
    // A dollar is 80 rupees. 250 a week is 250 x 52 / 12 = 1,083.33 a month, 3,000 in three months is 1,000, and
    // 12 dollars a year is 1. So 1,083.33 + 8,000 + 1,000 + 649 + 160 = 10,892.33 rupees, or 136.15 dollars, and 1.
    await expect.poll(() => rec.aMonth(phone)).toEqual({ expenses: 137.15, income: 625 });
    await rec.only(phone, "Account", "Dollar Bank");
    await expect.poll(() => rec.parts(phone)).toEqual({ active: ["Domain"], paused: [], stopped: [] });
    await expect.poll(async () => (await rec.aMonth(phone)).expenses).toBe(1);
    await rec.only(phone, "Account", null);
    // Of what is split only Ravi's half counts, as under Entries: 324.50 + 160 = 484.50 rupees.
    await rec.only(phone, "Owner", "Ravi");
    await expect.poll(() => rec.parts(phone)).toEqual({ active: ["Music", "Netflix"], paused: [], stopped: [] });
    await expect.poll(async () => (await rec.aMonth(phone)).expenses).toBe(6.06);
  });

  await test.step("on its day the first week's payment is there", async () => {
    await world.days(2);
    await rec.added(phone, 1);
    await app.press(phone, "Dismiss");
    await expect(phone.page.getByText(/recurring payments? added/)).toHaveCount(0);
  });
  paid.Gym = { "2026-12-17": 250 };
  book.balances["City Bank"] = 96_600 - 250;
  await safe(book, phone);

  await test.step("three months away: everything that fell due since is added, with its own date", async () => {
    await world.days(90); // to 17 March
    // 12 weeks, 3 rents, 1 insurance, 1 domain, 3 salaries, 3 Netflix, 3 Music.
    await rec.added(phone, 26);
    await app.press(phone, "Show");
    await expect.poll(async () => (await rec.shownEntries(phone)).entries).toBe(26);
  });
  paid.Gym = Object.fromEntries(
    ["2026-12-17", "2026-12-24", "2026-12-31", "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28", "2027-02-04", "2027-02-11", "2027-02-18", "2027-02-25", "2027-03-04", "2027-03-11"].map((day) => [day, 250]),
  );
  // The 31st is the 28th in February. Three months after 30 November is 28 February.
  paid.Rent = { "2026-12-31": 8_000, "2027-01-31": 8_000, "2027-02-28": 8_000 };
  paid.Insurance = { "2026-11-30": 3_000, "2027-02-28": 3_000 };
  paid.Domain = { "2026-12-20": 12 };
  paid.Salary = { "2027-01-01": 50_000, "2027-02-01": 50_000, "2027-03-01": 50_000 };
  paid.Netflix = { "2027-01-05": 649, "2027-02-05": 649, "2027-03-05": 649 };
  paid.Music = { "2027-01-10": 160, "2027-02-10": 160, "2027-03-10": 160 };
  // 100,000 - 400 - 13 x 250 - 3 x 8,000 - 2 x 3,000 + 3 x 50,000 - 3 x 649 - 3 x 160.
  book.balances = { "City Bank": 213_923, "Dollar Bank": 988 };
  book.details = { Netflix: { account: "City Bank", category: "Fun" }, Music: { account: "City Bank" }, Domain: { account: "Dollar Bank" } };
  await safe(book, phone);

  await test.step("the filter under Entries, with its totals", async () => {
    await app.toEntries(phone);
    await rec.only(phone, "Recurring", "Any recurring");
    // In 2027: 10 weeks, 2 rents, 1 insurance, 3 Netflix, 3 Music = 2,500 + 16,000 + 3,000 + 1,947 + 480 =
    // 23,927 rupees, and 3 salaries.
    await expect.poll(() => rec.shownEntries(phone)).toEqual({ entries: 22, income: 1_875, expenses: 299.09 });
    await rec.showYear(phone, "All years");
    // And 3 weeks, 1 rent, 1 insurance and the domain: 35,677 rupees and 12 dollars.
    await expect.poll(() => rec.shownEntries(phone)).toEqual({ entries: 28, income: 1_875, expenses: 457.96 });
    // Ravi's: half of three times 649, and three times 160.
    await rec.only(phone, "Owner", "Ravi");
    await expect.poll(() => rec.shownEntries(phone)).toEqual({ entries: 6, income: 0, expenses: 18.17 });
    await rec.only(phone, "Owner", null);
    await rec.only(phone, "Recurring", "Netflix");
    await expect.poll(() => rec.shownEntries(phone)).toEqual({ entries: 3, income: 0, expenses: 24.34 });
    await rec.showPayments(phone, "Rent");
    await expect.poll(() => rec.shownEntries(phone), "of all years").toEqual({ entries: 3, income: 0, expenses: 300 });
    await expect(app.entryRow(phone, "Rent").filter({ hasText: "recurring" })).toHaveCount(3);
  });

  await test.step("one is deleted, one changed by hand, and two get a new price: one from January on, one from the next", async () => {
    await rec.openPayment(phone, "Netflix", "Feb 5, 2027");
    expect(await app.said(phone)).toMatch(/this payment only|only this payment/i);
    await app.finish(phone, "Delete");
    await rec.changePayment(phone, "Rent", "Jan 31, 2027", { amount: "8500" });
    await rec.changeRule(phone, "Rent", { amount: "9000" }, "Jan 31, 2027");
    await rec.changeRule(phone, "Netflix", { amount: "799" });
  });
  delete paid.Netflix["2027-02-05"];
  // What was changed by hand was really paid like that. February's rent follows the new price.
  paid.Rent = { "2026-12-31": 8_000, "2027-01-31": 8_500, "2027-02-28": 9_000 };
  book.balances["City Bank"] = 213_923 + 649 - 500 - 1_000;
  await safe(book, phone);

  await test.step("one is paused, and one was stopped in January already: it names the two payments since, and asks about each", async () => {
    await rec.turn(phone, "Gym", "Pause");
    await rec.askToStop(phone, "Music", "31/01/2027");
    const question = await app.said(phone);
    expect(question).toContain("Feb 10, 2027");
    expect(question).toContain("Mar 10, 2027");
    expect(question, "January's stays").not.toContain("Jan 10, 2027");
    await app.close(phone);
    await app.close(phone);
    expect((await rec.parts(phone)).stopped, "nothing is stopped yet").toEqual([]);
    await rec.stop(phone, "Music", "31/01/2027");
  });
  await safe(book, phone);
  await test.step("one of the two stays", async () => {
    await rec.settle(phone, "Music", "Mar 10, 2027", "Delete it");
    await rec.settle(phone, "Music", "Feb 10, 2027", "Keep it");
    await expect.poll(() => rec.parts(phone)).toEqual({ active: ["Domain", "Insurance", "Netflix", "Rent", "Salary"], paused: ["Gym"], stopped: ["Music"] });
  });
  delete paid.Music["2027-03-10"];
  book.balances["City Bank"] = 213_072 + 160;
  await safe(book, phone);

  await test.step("four weeks later: a rent, a salary, and Netflix at its new price, and what was deleted stays away", async () => {
    await world.days(28); // to 14 April
    await rec.added(phone, 3);
    await rec.nothingAsked(phone);
  });
  paid.Rent["2027-03-31"] = 9_000;
  paid.Salary["2027-04-01"] = 50_000;
  paid.Netflix["2027-04-05"] = 799;
  book.balances["City Bank"] = 213_232 - 9_000 + 50_000 - 799;
  await safe(book, phone);

  await test.step("both go on: nothing is added for the time between", async () => {
    await rec.turn(phone, "Gym", "Resume");
    await rec.turn(phone, "Music", "Start again");
    await expect.poll(() => rec.parts(phone)).toEqual({ active: ["Domain", "Gym", "Insurance", "Music", "Netflix", "Rent", "Salary"], paused: [], stopped: [] });
    await expect(rec.ruleRow(phone, "Gym")).toContainText("Apr 15, 2027");
    await expect(rec.ruleRow(phone, "Music")).toContainText("May 10, 2027");
    // As at the start, with 9,000 for the rent and 799 for Netflix: 12,042.33 rupees, or 150.53 dollars, and 1.
    await expect.poll(() => rec.aMonth(phone)).toEqual({ expenses: 151.53, income: 625 });
  });
  await safe(book, phone);

  await test.step("the app stays open until the next day, and is looked at again: nothing else tells it that the gym is due", async () => {
    await phone.offline(true); // new exchange rates, which come every hour, would tell it too
    await world.minutes(1); // all that it still had to do is done
    await world.minutes(24 * 60); // to 15 April
    await phone.comesBack();
    paid.Gym["2027-04-15"] = 250;
    book.balances["City Bank"] = 253_433 - 250;
    await holds(book, phone, "on the next day, without a reload");
  });
  await test.step("open for a week more, and not looked at again: Correct the balance has the payment of today", async () => {
    await world.minutes(1); // the payment of 15 April was written, and the look that follows a write must not run a week later
    await world.minutes(7 * 24 * 60); // to 22 April
    await app.openAccount(phone, "City Bank");
    await app.button(app.dialog(phone), "Correct the balance").click();
    await expect(app.dialog(phone)).toContainText("The app has \u20B92,52,933 at the end of that day.");
    await app.button(app.dialog(phone), "Cancel").click();
    await phone.offline(false);
  });

  await test.step("a month later", async () => {
    await world.days(24); // to 16 May
    await rec.added(phone, 7);
  });
  for (const day of ["2027-04-22", "2027-04-29", "2027-05-06", "2027-05-13"]) paid.Gym[day] = 250;
  paid.Rent["2027-04-30"] = 9_000;
  paid.Salary["2027-05-01"] = 50_000;
  paid.Netflix["2027-05-05"] = 799;
  paid.Music["2027-05-10"] = 160;
  book.balances["City Bank"] = 253_433 - 5 * 250 - 9_000 + 50_000 - 799 - 160;
  await safe(book, phone);
});

test("payments that are there already, and what a recurring one holds on to", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addPerson(phone, "Ravi");
  await app.addCategory(phone, "Trips");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  await app.addAccount(phone, { name: "Purse", currency: "INR", opening: "500", asOf: "01/11/2026" });
  await app.addEntry(phone, { amount: "649", date: "05/11/2026", account: "City Bank", note: "Cinema" });
  await app.addEntry(phone, { amount: "649", date: "05/12/2026", account: "City Bank", note: "Films" });
  await app.addEntry(phone, { amount: "399", date: "14/12/2026", account: "City Bank", note: "Phone shop" });
  await app.addEntry(phone, { amount: "45", date: "13/12/2026", account: "City Bank", note: "Cafe" });
  await app.addEntry(phone, { amount: "120", date: "09/12/2026", account: "City Bank", reportingOnly: true, note: "Newsstand" });
  const paid: NonNullable<Book["recurring"]> = { Films: {} };
  // "Reporting only" moves nothing.
  const book: Book = {
    balances: { "City Bank": 50_000 - 2 * 649 - 399 - 45, Purse: 500 },
    entries: { Cinema: 649, Films: 649, "Phone shop": 399, Cafe: 45, Newsstand: 120 },
    recurring: paid,
  };

  await test.step("an entry typed by hand is made recurring: it starts with the next one", async () => {
    await rec.makeRecurring(phone, "Films");
    await expect(app.field(phone, "Name")).toHaveValue("Films");
    await expect(app.field(phone, "Amount")).toHaveValue("649");
    await expect(app.choice(phone, "Repeats").getByRole("option", { selected: true })).toHaveText("Every month");
    await expect(app.field(phone, "First payment")).toHaveValue("05/01/2027");
    await app.finish(phone, "Save");
    await rec.toList(phone);
    await expect(rec.ruleRow(phone, "Films")).toContainText("Jan 5, 2027");
  });
  await safe(book, phone);

  await test.step("this month's payment is there already: the form says so, with the next date", async () => {
    await rec.startRule(phone, { name: "Phone plan", amount: "399", every: "Every month", first: "15/12/2026", account: "City Bank" });
    await expect(rec.whatItDoes(phone)).toContainText("Dec 14, 2026");
    await app.button(app.dialog(phone), "Start with Jan 15, 2027").click();
    await expect(app.field(phone, "First payment")).toHaveValue("15/01/2027");
    await expect(rec.whatItDoes(phone)).not.toContainText("Dec 14, 2026");
    // The person wants the day the bank takes it, and saves it like that all the same: the app asks.
    await rec.fillRule(phone, { first: "15/12/2026" });
    await app.finish(phone, "Save");
  });
  paid["Phone plan"] = {};
  await safe(book, phone);

  await test.step("it is the same payment, and a coffee club's first week isn't the coffee of the day before", async () => {
    await rec.settle(phone, "Phone plan", "Dec 15, 2026", "Yes, the same");
    await rec.addRule(phone, { name: "Coffee club", amount: "45", every: "Every week", first: "14/12/2026", account: "City Bank" });
    await rec.settle(phone, "Coffee club", "Dec 14, 2026", "No, add it");
    // One for reporting only is never the same payment: nothing is asked, and it is added at once.
    await rec.addRule(phone, { name: "Magazine", amount: "120", every: "Every month", first: "10/12/2026", account: "City Bank" });
  });
  paid["Coffee club"] = { "2026-12-14": 45 };
  paid.Magazine = { "2026-12-10": 120 };
  book.balances["City Bank"] = 48_258 - 45 - 120;
  await safe(book, phone);
  await rec.nothingAsked(phone);

  await test.step("a payment typed by hand two days before it is due, out of habit", async () => {
    await world.days(29); // to 13 January
    await rec.added(phone, 6);
    await app.addEntry(phone, { amount: "399", date: "13/01/2027", account: "City Bank", note: "Phone, January" });
  });
  paid.Films = { "2027-01-05": 649 };
  paid.Magazine["2027-01-10"] = 120;
  for (const day of ["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"]) paid["Coffee club"][day] = 45;
  book.entries["Phone, January"] = 399;
  book.balances["City Bank"] = 48_093 - 649 - 120 - 4 * 45 - 399;
  await safe(book, phone);

  await test.step("on the day the app asks and adds nothing, and once it is the same it has the badge", async () => {
    await world.days(3); // to 16 January
    await app.toEntries(phone);
    await expect(rec.questions(phone)).toHaveCount(1);
    await expect(rec.questions(phone)).toContainText("Phone, January");
    await holds(book, phone, "while the question is open");
    await rec.settle(phone, "Phone plan", "Jan 15, 2027", "Yes, the same");
    await rec.showPayments(phone, "Phone plan");
    // December's and January's, both typed by hand.
    await expect.poll(async () => (await rec.shownEntries(phone)).entries).toBe(2);
  });
  await safe(book, phone);

  await test.step("the one typed by hand is deleted: that payment stays away, and the next one comes", async () => {
    await app.deleteEntry(phone, "Phone, January");
    delete book.entries["Phone, January"];
    book.balances["City Bank"] += 399;
    await safe(book, phone);
    await world.days(31); // to 16 February
    await rec.added(phone, 8);
    await rec.nothingAsked(phone);
  });
  paid["Phone plan"] = { "2027-02-15": 399 };
  paid.Films["2027-02-05"] = 649;
  paid.Magazine["2027-02-10"] = 120;
  for (const day of ["2027-01-18", "2027-01-25", "2027-02-01", "2027-02-08", "2027-02-15"]) paid["Coffee club"][day] = 45;
  book.balances["City Bank"] = 47_144 - 399 - 649 - 120 - 5 * 45;
  await safe(book, phone);

  await test.step("one typed by hand the day after the app added it: it is asked, and both stay when they are two payments", async () => {
    await app.addEntry(phone, { amount: "399", date: "16/02/2027", account: "City Bank", note: "Phone for Ravi" });
    await expect(rec.questions(phone)).toHaveCount(1);
    await expect(rec.questions(phone)).toContainText("Phone for Ravi");
  });
  book.entries["Phone for Ravi"] = 399;
  book.balances["City Bank"] -= 399;

  await test.step("before that is answered, the bank's file has a third one of that amount: the question stays, and is still about the one that was typed (BUG-181)", async () => {
    await app.startImport(phone, "City Bank", "february.csv", app.statement(45_751, ["15/02/2027", "UPI 99", 399, 0]));
    await app.reviewImport(phone);
    await app.answer(phone, /^A different payment: import it too/);
    const again = app.dialog(phone).getByRole("radiogroup", { name: "Is this row another entry you already have?" });
    await again.getByRole("radio", { name: /^A different payment/ }).click();
    await app.answer(phone, /^Yes, count/);
    expect(await app.doImport(phone)).toContain("Imported 1 transaction");
    await app.finish(phone, "Done");
    await expect(rec.questions(phone)).toHaveCount(1);
    await expect(rec.questions(phone)).toContainText("Phone for Ravi");
    await expect(rec.questions(phone)).not.toContainText("UPI 99");
    book.entries["UPI 99"] = 399;
    book.balances["City Bank"] -= 399;
    await holds(book, phone, "with the file's row, while the question is open");
    await rec.settle(phone, "Phone plan", "Feb 15, 2027", "No, keep both");
    await rec.nothingAsked(phone);
    expect(await app.undoLastImport(phone)).toBe("Import undone. Took out 1 transaction.");
  });
  delete book.entries["UPI 99"];
  book.balances["City Bank"] += 399;
  await safe(book, phone);
  await rec.nothingAsked(phone);

  await test.step("the phone plan is typed as well, after that answer: asked about too, and this one is the same (BUG-187)", async () => {
    await app.addEntry(phone, { amount: "399", date: "16/02/2027", account: "City Bank", note: "Phone plan, February" });
    await expect(rec.questions(phone)).toHaveCount(1);
    await expect(rec.questions(phone)).toContainText("Phone plan, February");
    await rec.settle(phone, "Phone plan", "Feb 15, 2027", "Yes, the same");
  });
  book.entries["Phone plan, February"] = 399;
  delete paid["Phone plan"]["2027-02-15"];
  await safe(book, phone);
  await rec.nothingAsked(phone);

  await test.step("a first payment more than a year back can't be saved, and one with payments can't be deleted", async () => {
    await rec.startRule(phone, { name: "Club", amount: "10", every: "Every month", first: "01/02/2026", account: "Purse" });
    expect(await app.canSave(phone), "Save, with a first payment a year and two weeks ago").toBe(false);
    await expect(app.dialog(phone), "and why").toContainText(/(more than|at most) (a|one) year/i);
    await rec.fillRule(phone, { first: "01/03/2027", last: "01/06/2027", category: "Trips", person: "Ravi" });
    await app.finish(phone, "Save");
    await rec.openRule(phone, "Magazine");
    expect(await app.said(phone)).toMatch(/can't be deleted/);
    await expect(app.button(app.dialog(phone), "Delete")).toHaveCount(0);
    await app.button(app.dialog(phone), "Edit").click();
    for (const fixed of [app.choice(phone, "Repeats"), app.field(phone, "First payment")]) await expect(fixed, "fixed, as something was recorded").toBeDisabled();
    await app.close(phone);
    await app.close(phone);
  });
  paid.Club = {};

  await test.step("what the club needs stays: its account, its category and its person", async () => {
    for (const name of ["Purse", "Trips", "Ravi"]) {
      expect(await app.askToDelete(phone, name), `why ${name} can't be deleted`).toContain("Club");
      await expect(app.button(app.dialog(phone), "Delete")).toHaveCount(0);
      await app.close(phone);
    }
    await app.button(app.managed(phone, "Purse"), "archive").click();
    // The message lies over everything, the next window too, until it is dismissed.
    const refused = phone.page.getByRole("alert").filter({ hasText: "Club" });
    await expect(refused, "why it can't be archived, and what to do").toContainText(/pause|stop/i);
    await app.button(refused, "Dismiss").click();
    await expect(refused).toHaveCount(0);
    await app.openAccount(phone, "Purse");
    await expect(app.choice(phone, "Currency")).toBeDisabled();
    await app.close(phone);
    const { people, accounts, categories } = await phone.stored();
    expect([people, accounts, categories].flatMap(Object.values).filter((r) => r.archived)).toEqual([]);
  });
  await safe(book, phone);

  await test.step("once the club is deleted, the purse can be archived", async () => {
    await rec.deleteRule(phone, "Club");
    await app.go(phone, "Manage");
    await app.button(app.managed(phone, "Purse"), "archive").click();
    await expect.poll(async () => Object.values((await phone.stored()).accounts).find((a) => a.name === "Purse")?.archived).toBe(true);
  });
  delete paid.Club;
  await safe(book, phone);

  await test.step("two rents typed by hand on the 7th, and then one that is due on the 1st: Save asks first, as nothing would later", async () => {
    for (const date of ["07/01/2027", "07/02/2027"]) await app.addEntry(phone, { amount: "800", date, account: "City Bank", note: "To the landlord" });
    await phone.page.setViewportSize({ width: 390, height: 664 }); // with the browser's own bars there
    await rec.startRule(phone, { name: "Rent", amount: "800", every: "Every month", first: "01/01/2027", account: "City Bank" });
    await app.button(app.dialog(phone), "Save").click();
    await app.dialog(phone).getByRole("heading", { name: "Are they there already?" }).waitFor();
    for (const name of ["Start with Mar 1, 2027", "Save it anyway", "Cancel"]) await expect(app.button(app.dialog(phone), name)).toBeInViewport();
    await app.button(app.dialog(phone), "Start with Mar 1, 2027").click();
    await expect(phone.page.getByRole("dialog")).toHaveCount(0);
    await phone.page.setViewportSize({ width: 390, height: 844 });
    await expect(rec.ruleRow(phone, "Rent")).toContainText("Mar 1, 2027");
  });
  paid.Rent = {};
  book.entries["To the landlord"] = [800, 800];
  book.balances["City Bank"] -= 2 * 800;
  await safe(book, phone);

  await test.step("one typed by hand, for the oldest of three months: starting after it still adds the other two, and says so", async () => {
    await app.addEntry(phone, { amount: "300", date: "12/12/2026", account: "City Bank", note: "To the garage" });
    await rec.startRule(phone, { name: "Parking", amount: "300", every: "Every month", first: "01/12/2026", account: "City Bank" });
    await app.button(app.dialog(phone), "Save").click();
    await expect(app.dialog(phone)).toContainText("nothing is added before that day. The payments of Jan 1, 2027 and Feb 1, 2027 are added at once.");
    await app.button(app.dialog(phone), "Start with Jan 1, 2027").click();
    await phone.page.getByText("Parking is saved, and 2 payments are added, from Jan 1 to Feb 1, 2027.").waitFor();
  });
  // Three in all, and not five.
  paid.Parking = { "2027-01-01": 300, "2027-02-01": 300 };
  book.entries["To the garage"] = 300;
  book.balances["City Bank"] -= 3 * 300;
  await safe(book, phone);

  // 42,852 by now. The bank has 42,482: a newspaper of 70 is typed, and two water bills of 150 aren't.
  const inTheBalance = async (title: string, wrongBy: string): Promise<void> => {
    await app.button(app.dialog(phone), "Save").click();
    await app.dialog(phone).getByRole("heading", { name: title }).waitFor();
    await expect(app.dialog(phone)).toContainText(/due by Feb 16, 2027, when City Bank's balance was corrected/);
    await expect(app.dialog(phone)).toContainText(`wrong by \u20B9${wrongBy}`);
    await expect(app.dialog(phone)).toContainText("then delete each correction that was only for this: under Entries, with All types and All years.");
    for (const name of ["Start with Mar 10, 2027", "Save it anyway", "Cancel"]) await expect(app.button(app.dialog(phone), name)).toBeInViewport();
  };
  const toEdit = async (name: string): Promise<void> => {
    await rec.openRule(phone, name);
    await app.button(app.dialog(phone), "Edit").click();
    await app.dialog(phone).getByRole("heading", { name: "Edit recurring" }).waitFor();
  };
  await test.step("two bills that nobody typed, and the balance was corrected instead: Save asks first, and a later start leaves it right", async () => {
    await app.addEntry(phone, { amount: "70", date: "14/02/2027", account: "City Bank", note: "Paper shop" });
    await app.correctBalance(phone, "City Bank", "42482");
    await rec.startRule(phone, { name: "Water", amount: "150", every: "Every month", first: "10/01/2027", account: "City Bank" });
    await inTheBalance("Are they in the balance already?", "300");
    await app.button(app.dialog(phone), "Start with Mar 10, 2027").click();
    await expect(phone.page.getByRole("dialog")).toHaveCount(0);
    await expect(rec.ruleRow(phone, "Water")).toContainText("Mar 10, 2027");
  });
  paid.Water = {};
  book.entries["Paper shop"] = 70;
  book.entries["Balance correction"] = 300;
  book.balances["City Bank"] = 42_482;
  await safe(book, phone);

  await test.step("saved with both bills all the same, it is 300 less than the bank has, until the correction goes", async () => {
    await toEdit("Water");
    await rec.fillRule(phone, { first: "10/01/2027" });
    await inTheBalance("Are they in the balance already?", "300");
    await app.button(app.dialog(phone), "Save it anyway").click();
    await expect(phone.page.getByRole("dialog")).toHaveCount(0);
    paid.Water = { "2027-01-10": 150, "2027-02-10": 150 };
    book.balances["City Bank"] = 42_182;
    await safe(book, phone);
    await app.toEntries(phone); // which leaves corrections out until all types are shown, as the question says
    await app.button(phone.page.getByRole("main"), "All but corrections").click();
    await app.button(app.dialog(phone), "All").click();
    await app.finish(phone, "Done");
    await app.deleteEntry(phone, "Balance correction");
  });
  delete book.entries["Balance correction"];
  book.balances["City Bank"] = 42_482;
  await safe(book, phone);

  await test.step("the bank took 160 each time, and the balance was corrected by those 20: the new price can start with the next bill", async () => {
    await app.correctBalance(phone, "City Bank", "42462");
    await toEdit("Water");
    await rec.fillRule(phone, { amount: "160" });
    await app.pick(app.choice(phone, "Starting with the payment of"), "Jan 10, 2027");
    await inTheBalance("Is the balance right already?", "20");
    await app.button(app.dialog(phone), "Start with Mar 10, 2027").click();
    await expect(phone.page.getByRole("dialog")).toHaveCount(0);
    await expect(rec.ruleRow(phone, "Water")).toContainText("\u20B9160");
  });
  book.entries["Balance correction"] = 20;
  book.balances["City Bank"] = 42_462;
  await safe(book, phone);

  await test.step("a question about a payment from before the correction says what an answer does to the balance", async () => {
    await rec.addRule(phone, { name: "Newspaper", amount: "70", every: "Every month", first: "15/02/2027", account: "City Bank" });
    await app.toEntries(phone);
    await expect(rec.questions(phone)).toContainText('City Bank\'s balance was corrected on Feb 16, 2027. If it is right as it is, "No, add it" makes it wrong by \u20B970.');
    await rec.settle(phone, "Newspaper", "Feb 15, 2027", "Yes, the same");
  });
  paid.Newspaper = {};
  await safe(book, phone);
});

test("three devices that add, stop, change and delete the same ones", async ({ world }) => {
  const [phone, laptop, tablet] = [await world.device("phone"), await world.device("laptop"), await world.device("tablet")];
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  const monthly = { every: "Every month", account: "City Bank" } as const;
  await rec.addRule(phone, { ...monthly, name: "Gym", amount: "500", first: "18/12/2026" });
  await rec.addRule(phone, { ...monthly, name: "Netflix", amount: "649", first: "20/12/2026" });
  await rec.addRule(phone, { ...monthly, name: "Music", amount: "100", first: "22/12/2026" });
  await rec.addRule(phone, { ...monthly, name: "Rent", amount: "8000", first: "01/01/2027" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  await sync.join(world, tablet);
  const start: Book = { balances: { "City Bank": 50_000 }, entries: {}, recurring: { Gym: {}, Netflix: {}, Music: {}, Rent: {} } };
  await safe(start, phone, laptop, tablet);

  await test.step("nine days without a connection: each device adds the same three payments, but the gym was typed on the laptop", async () => {
    await Promise.all([phone, laptop, tablet].map((d) => d.offline(true)));
    await app.addEntry(laptop, { amount: "500", date: "15/12/2026", account: "City Bank", note: "Gym fee" });
    await world.days(9); // to 24 December
    await untilAdded(world);
  });
  const december: Book["recurring"] = { Gym: { "2026-12-18": 500 }, Netflix: { "2026-12-20": 649 }, Music: { "2026-12-22": 100 }, Rent: {} };
  const spent = { "City Bank": 50_000 - 500 - 649 - 100 };
  await safe({ balances: spent, entries: {}, recurring: december }, phone);
  // The laptop asks whether the fee is the payment of the 18th, and adds none. Nobody answers yet.
  await safe({ balances: spent, entries: { "Gym fee": 500 }, recurring: { ...december, Gym: {} } }, laptop);

  await test.step("the phone deletes a payment, sets a new price and stops one, and the others don't know", async () => {
    await rec.deletePayment(phone, "Netflix", "Dec 20, 2026");
    await rec.changeRule(phone, "Gym", { amount: "600" });
    await rec.stop(phone, "Music");
    await world.days(31); // to 24 January
    await untilAdded(world);
    await app.addEntry(laptop, { amount: "80", date: "23/01/2027", account: "City Bank", note: "Taxi" });
    await rec.changeRule(phone, "Rent", { amount: "9000" });
    await rec.changeRule(laptop, "Rent", { amount: "8500" });
  });
  const onPhone: Book = {
    balances: { "City Bank": 50_000 - 500 - 600 - 649 - 100 - 8_000 },
    entries: {},
    recurring: { Gym: { "2026-12-18": 500, "2027-01-18": 600 }, Netflix: { "2027-01-20": 649 }, Music: { "2026-12-22": 100 }, Rent: { "2027-01-01": 8_000 } },
  };
  const onLaptop: Book = {
    balances: { "City Bank": 50_000 - 2 * 500 - 2 * 649 - 2 * 100 - 8_000 - 80 },
    entries: { "Gym fee": 500, Taxi: 80 },
    recurring: {
      Gym: { "2027-01-18": 500 },
      Netflix: { "2026-12-20": 649, "2027-01-20": 649 },
      Music: { "2026-12-22": 100, "2027-01-22": 100 },
      Rent: { "2027-01-01": 8_000 },
    },
  };
  await safe(onPhone, phone);
  await safe(onLaptop, laptop);

  /** The laptop combines. The merge asks about the three that the phone changed, and suggests its copies. For
   *  the rent it must be told: both changed what it is from February on. */
  const combine = async (): Promise<void> => {
    await sync.startMerge(laptop);
    const asked = app.dialog(laptop).getByRole("listitem").filter({ has: laptop.page.getByRole("button", { name: /^(This|Other) device/ }) });
    for (const [name, times] of [["Gym", 1], ["Music", 1], ["Rent", 1], ["Netflix", 0]] as const) {
      await expect(asked.filter({ hasText: name }), `${name}: nothing to choose about the payments that both added`).toHaveCount(times);
    }
    // The gym of 18 January is 500 here and 600 there, and follows what is set for the gym.
    expect(await app.said(laptop)).toContain("That includes 1 payment of a recurring one that differs");
    await sync.choose(laptop, "Rent", "Other device");
    // The gym costs 100 more in January, the Netflix of December is gone, and the phone's gym of December
    // counts beside the fee until somebody answers: 39,422 - 100 + 649 - 500.
    expect(await sync.balancePreview(laptop)).toContain("City Bank \u00B7 Asha \u20B939,422 now, \u20B939,471 after");
    await sync.finishMerge(laptop);
  };
  await test.step("the laptop combines, takes that back, and combines once more", async () => {
    await phone.offline(false);
    await sync.signInAgain(phone);
    await sync.send(world, phone);
    await laptop.offline(false);
    await sync.signInAgain(laptop);
    await combine();
    await laptop.offline(true);
    await sync.undoMerge(laptop);
    await safe(onLaptop, laptop);
    await laptop.offline(false);
    await combine();
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  const both: Book = {
    balances: { "City Bank": 50_000 - 500 - 500 - 600 - 649 - 2 * 100 - 8_000 - 80 },
    entries: { "Gym fee": 500, Taxi: 80 },
    recurring: { ...onPhone.recurring, Music: { "2026-12-22": 100, "2027-01-22": 100 } },
  };
  await safe(both, phone, laptop);

  await test.step("the laptop paid for music in January, which was stopped in December, and has the fee: asked on both, and answered on one", async () => {
    await app.toEntries(laptop);
    await expect(rec.questions(laptop)).toHaveCount(2);
    await rec.settle(phone, "Music", "Jan 22, 2027", "Delete it");
    await rec.settle(phone, "Gym", "Dec 18, 2026", "Yes, the same");
    await sync.sent(world, phone);
    // A deletion is never taken in without asking, so the laptop merges, and that goes back to the phone.
    await sync.asSuggested(world, laptop);
    await sync.load(world, phone);
  });
  both.recurring!.Music = { "2026-12-22": 100 };
  both.recurring!.Gym = { "2027-01-18": 600 };
  both.balances["City Bank"] += 100 + 500;
  await safe(both, phone, laptop);
  await rec.nothingAsked(laptop);

  await test.step("a weekly one is new, and the phone and the laptop go without a connection again", async () => {
    await rec.addRule(phone, { name: "Milk", amount: "50", every: "Every week", first: "26/01/2027", account: "City Bank" });
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await Promise.all([phone, laptop].map((d) => d.offline(true)));
    await app.addEntry(tablet, { amount: "30", date: "24/01/2027", account: "City Bank", note: "Chai" });
    await world.days(41); // to 6 March
    await untilAdded(world);
  });
  // The tablet has gone on by what it knew in the middle of December.
  const onTablet: Book = {
    balances: { "City Bank": 50_000 - 3 * 500 - 3 * 649 - 3 * 100 - 3 * 8_000 - 30 },
    entries: { Chai: 30 },
    recurring: {
      Gym: { "2026-12-18": 500, "2027-01-18": 500, "2027-02-18": 500 },
      Netflix: { "2026-12-20": 649, "2027-01-20": 649, "2027-02-20": 649 },
      Music: { "2026-12-22": 100, "2027-01-22": 100, "2027-02-22": 100 },
      Rent: { "2027-01-01": 8_000, "2027-02-01": 8_000, "2027-03-01": 8_000 },
    },
  };
  await safe(onTablet, tablet);

  await test.step("the tablet is back after almost three months: what the merge itself adds is in its preview, and goes with its undo", async () => {
    await tablet.offline(false);
    await sync.signInAgain(tablet);
    const merge = async (): Promise<void> => {
      await sync.startMerge(tablet);
      // Now 22,223. After: the gym of December gives way to the fee, which is as much, the gym costs 100 more
      // twice, Netflix of December (649) and the music of January (100) go, two rents are 1,000 more, the milk of
      // six weeks and the taxi come: - 200 + 749 - 2,000 - 300 - 80.
      expect(await sync.balancePreview(tablet)).toContain("City Bank \u00B7 Asha \u20B922,223 now, \u20B920,392 after");
      await sync.finishMerge(tablet);
    };
    await merge();
    await sync.undoMerge(tablet);
    await holds(onTablet, tablet, "after the merge was undone");
    await merge();
    await sync.sent(world, tablet);
  });
  const all: Book = {
    balances: { "City Bank": 20_392 },
    entries: { "Gym fee": 500, Taxi: 80, Chai: 30 },
    recurring: {
      Gym: { "2027-01-18": 600, "2027-02-18": 600 },
      Netflix: { "2027-01-20": 649, "2027-02-20": 649 },
      Music: { "2026-12-22": 100, "2027-02-22": 100 },
      Rent: { "2027-01-01": 8_000, "2027-02-01": 9_000, "2027-03-01": 9_000 },
      Milk: Object.fromEntries(["2027-01-26", "2027-02-02", "2027-02-09", "2027-02-16", "2027-02-23", "2027-03-02"].map((day) => [day, 50])),
    },
  };
  await safe(all, tablet);
  await test.step("it had paid for music in February too, which nobody else knew: that is asked", async () => {
    await rec.settle(tablet, "Music", "Feb 22, 2027", "Delete it");
    await rec.nothingAsked(tablet); // the fee was answered for all
    await sync.sent(world, tablet);
  });
  all.recurring!.Music = { "2026-12-22": 100 };
  all.balances["City Bank"] += 100;
  await safe(all, tablet);

  await test.step("the phone and the laptop have added the same meanwhile", async () => {
    for (const d of [phone, laptop]) {
      await safe({ ...all, balances: { "City Bank": 20_522 }, entries: { "Gym fee": 500, Taxi: 80 } }, d); // all but the tea
      await d.offline(false);
      await sync.signInAgain(d);
      await sync.asSuggested(world, d);
    }
    await sync.load(world, phone);
    await sync.load(world, tablet);
  });
  await safe(all, phone, laptop, tablet);

  await test.step("four days later Google has signed the phone out: the milk isn't added yet, and Correct the balance waits for it", async () => {
    await Promise.all([laptop, tablet].map((d) => d.offline(true)));
    await world.days(4); // to 10 March
    await phone.frozen(async () => {
      await app.openAccount(phone, "City Bank");
      await app.button(app.dialog(phone), "Correct the balance").click();
      await app.field(phone, /^The bank shows/).fill("20400");
      await expect(app.dialog(phone)).toContainText("The app has \u20B920,492 at the end of that day, and is about to add 1 recurring payment that was due by then.");
      await expect(app.button(app.dialog(phone), "Record the correction")).toBeDisabled();
    });
    await phone.pass(30_000); // then it no longer waits for the folder
    await expect(app.dialog(phone)).toContainText("The app has \u20B920,442 at the end of that day. A correction of -\u20B942 (money out) brings it to \u20B920,400.");
    await app.finish(phone, "Record the correction");
  });
  all.recurring!.Milk = { ...all.recurring!.Milk, "2027-03-09": 50 };
  all.entries["Balance correction"] = 42;
  all.balances["City Bank"] = 20_400;
  await safe(all, phone);
});

test.describe("on 29 February", () => {
  test.use({ begins: "2028-02-29T10:00:00+05:30" });

  test("a date that is a year ahead, two open tabs, and a phone that dies", async ({ world }) => {
    const [phone, laptop] = [await world.device("phone"), await world.device("laptop")];
    // It takes a sign-in made a year ahead for a good one, and Google doesn't.
    phone.mayComplain(/the server responded with a status of 401/);
    await app.addPerson(phone, "Asha");
    await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "100000" });
    await rec.addRule(phone, { name: "Domain", amount: "900", every: "Every year", first: "29/02/2028", account: "City Bank" });
    await rec.addRule(phone, { name: "Water", amount: "600", every: "Every 3 months", first: "30/11/2027", account: "City Bank" });
    // Today is due already, and three months after 30 November is the 29th in this year.
    const paid: NonNullable<Book["recurring"]> = { Domain: { "2028-02-29": 900 }, Water: { "2027-11-30": 600, "2028-02-29": 600 } };
    const book: Book = { balances: { "City Bank": 100_000 - 900 - 2 * 600 }, entries: {}, recurring: paid };
    await safe(book, phone);
    await sync.shareFrom(world, phone);
    await sync.join(world, laptop);

    const later = ["May 30, 2028", "Aug 30, 2028", "Nov 30, 2028", "Feb 28, 2029"];
    await test.step("the phone's date is a year ahead: it adds what isn't due, and that reaches the laptop", async () => {
      await phone.setClock(365 * 86_400_000); // 28 February 2029, a year without a 29th
      await sync.signInAgain(phone);
      await untilAdded(world);
      const early = { Domain: { ...paid.Domain, "2029-02-28": 900 }, Water: { ...paid.Water, "2028-05-30": 600, "2028-08-30": 600, "2028-11-30": 600, "2029-02-28": 600 } };
      await holds({ ...book, balances: { "City Bank": 97_900 - 900 - 4 * 600 }, recurring: early }, phone, "with a wrong date");
      await sync.sent(world, phone);
      await sync.load(world, laptop);
    });
    await test.step("where the date is right the app asks about each of them", async () => {
      await app.toEntries(laptop);
      await rec.settle(laptop, "Domain", "Feb 28, 2029", "Delete it");
      for (const day of later) await rec.settle(laptop, "Water", day, "Delete it");
      await sync.sent(world, laptop);
    });
    await safe(book, laptop);
    await test.step("the phone's date is right again: they are gone there too", async () => {
      await phone.setClock(0); // it signed in a year ahead, so it needn't again
      await sync.asSuggested(world, phone);
      await sync.load(world, laptop);
    });
    await safe(book, phone, laptop);
    await rec.nothingAsked(phone);

    await test.step("two tabs on the phone: what one stops, deletes and adds, the other one knows on the day", async () => {
      await rec.addRule(phone, { name: "Rent", amount: "5000", every: "Every month", first: "02/03/2028", account: "City Bank" });
      await rec.addRule(phone, { name: "Gym", amount: "250", every: "Every month", first: "02/03/2028", account: "City Bank" });
      const other = await phone.anotherTab();
      await rec.toList(other);
      await phone.page.bringToFront();
      await rec.stop(phone, "Gym");
      await rec.deletePayment(phone, "Water", "Nov 30, 2027");
      // Two days with both open, and then the person looks at both.
      await world.minutes(2 * 24 * 60);
      const look = (page: typeof other.page): Promise<void> => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
      await Promise.all([look(other.page), look(phone.page)]);
      paid.Rent = { "2028-03-02": 5_000 };
      paid.Gym = {};
      paid.Water = { "2028-02-29": 600 };
      book.balances["City Bank"] = 97_900 - 5_000 + 600;
      await holds(book, phone, "with two tabs");
      // Both have looked: the list of the other one has the next date.
      await expect(rec.ruleRow(other, "Rent")).toContainText("Apr 2, 2028");
      await expect.poll(() => rec.parts(other)).toEqual({ active: ["Domain", "Rent", "Water"], paused: [], stopped: ["Gym"] });
      await holds(book, phone, "after both looked");
    });
    await world.days(0); // the app is closed and opened: after a jump of days its clock needs that
    await sync.signInAgain(phone);
    await sync.sent(world, phone);
    await sync.signInAgain(laptop);
    await sync.asSuggested(world, laptop); // the phone deleted a payment, so it asks
    await sync.load(world, phone);
    await safe(book, phone, laptop);

    await test.step("the phone dies while it adds the payments of three months: all of them are there at its next start", async () => {
      await Promise.all([phone.offline(true), laptop.offline(true)]);
      await world.days(92); // to 2 June
      paid.Rent = { "2028-03-02": 5_000, "2028-04-02": 5_000, "2028-05-02": 5_000, "2028-06-02": 5_000 };
      // The laptop deleted a payment of this date in February, when it wasn't due: now it is.
      paid.Water["2028-05-30"] = 600;
      book.balances["City Bank"] = 93_500 - 3 * 5_000 - 600;
      await phone.killWhileWriting(() => untilAdded(world));
      await phone.open();
      // Without a connection it adds nothing in the first half minute, so what is there now was there when it
      // died. One look only: a browser that was killed can lose its data at a later start (BUG-150).
      await holds(book, phone, "at its first start after it died");
    });
    await safe(book, laptop);
  });
});
