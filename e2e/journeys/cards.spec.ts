// A credit card that a bank account pays by itself: each statement is paid once, with what it
// says, whichever device records it.

import * as rec from "../support/recurring";
import * as app from "../support/screens";
import { type Book, holds, safe } from "../support/safety";
import * as sync from "../support/sync";
import { expect, test, type World } from "../support/test";

/** Offline the app waits half a minute for Drive before it pays a card by itself, in case another
 *  device already did something. */
const untilPaid = (world: World): Promise<void> => world.minutes(1);

test("a card's statements over two months, on two devices", async ({ world }) => {
  const [phone, laptop] = [await world.device("phone"), await world.device("laptop")];
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "100000", asOf: "01/11/2026" });
  // Auto-pay takes over from the day it is turned on: the statement of 20 December is its first.
  await app.addAccount(phone, {
    name: "Red Card",
    type: "credit card",
    currency: "INR",
    autoPay: { from: "City Bank", closes: "20", paid: "5" },
  });
  await app.addEntry(phone, { amount: "1000", date: "02/12/2026", account: "Red Card", note: "Shoes" });
  await app.addEntry(phone, { type: "Income", amount: "100", date: "09/12/2026", account: "Red Card", note: "Refund" });
  // Another card with a bank of its own. A recurring expense is paid with it from January on.
  await app.addAccount(phone, { name: "Savings", currency: "INR", opening: "20000", asOf: "01/11/2026" });
  await app.addAccount(phone, { name: "Blue Card", type: "credit card", currency: "INR", autoPay: { from: "Savings", closes: "20", paid: "5" } });
  await rec.addRule(phone, { name: "Music", amount: "300", every: "Every month", first: "17/01/2027", account: "Blue Card" });
  // What that bank pays for the card on 5 January, as the person knows it. The app has none of its purchases yet.
  await rec.addRule(phone, { name: "Card bill", amount: "900", every: "Every month", first: "05/01/2027", last: "05/01/2027", account: "Savings" });
  const music: Record<string, number> = {};
  const bill: Record<string, number> = {};
  const book: Book = {
    balances: { "City Bank": 100_000, "Red Card": -900, Savings: 20_000, "Blue Card": 0 },
    entries: { Shoes: 1_000, Refund: 100 },
    recurring: { Music: music, "Card bill": bill },
  };
  await safe(book, phone);
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);

  await test.step("a month goes by offline: both devices record the payment of 5 January", async () => {
    await Promise.all([phone.offline(true), laptop.offline(true)]);
    await world.days(30);
    await untilPaid(world);
  });
  bill["2027-01-05"] = 900;
  book.entries["Statement auto-pay"] = 900;
  book.balances = { "City Bank": 99_100, "Red Card": 0, Savings: 19_100, "Blue Card": 0 };
  await safe(book, phone);
  await safe(book, laptop);

  await test.step("the laptop adds a forgotten charge of that statement, the phone two later ones", async () => {
    await app.addEntry(laptop, { amount: "300", date: "08/12/2026", account: "Red Card", note: "Forgotten" });
    await untilPaid(world);
    await app.addEntry(phone, { amount: "700", date: "22/12/2026", account: "Red Card", note: "Dinner" });
    await app.addEntry(phone, { amount: "50", date: "13/01/2027", account: "Red Card", note: "Cinema" });
  });
  // The payment follows its statement, 1,000 - 100 + 300, and nothing newer.
  await safe({ ...book, balances: { ...book.balances, "City Bank": 98_800 }, entries: { ...book.entries, Forgotten: 300, "Statement auto-pay": 1_200 } }, laptop);
  await safe({ ...book, balances: { ...book.balances, "Red Card": -750 }, entries: { ...book.entries, Dinner: 700, Cinema: 50 } }, phone);

  await test.step("they are combined", async () => {
    await phone.offline(false);
    await sync.signInAgain(phone);
    await sync.send(world, phone);
    await laptop.offline(false);
    await sync.signInAgain(laptop);
    await sync.startMerge(laptop);
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  Object.assign(book.entries, { Forgotten: 300, Dinner: 700, Cinema: 50, "Statement auto-pay": 1_200 });
  Object.assign(book.balances, { "City Bank": 98_800, "Red Card": -750 });
  await safe(book, phone, laptop);

  await test.step("the blue card's file has a purchase of that amount: auto-pay now pays for it, in place of the bill", async () => {
    await app.startImport(phone, "Blue Card", "blue.csv", "Date,Description,Debit,Credit\n18/12/2026,COAT,900.00,\n");
    await app.reviewImport(phone);
    await app.answer(phone, /^Yes, count them in the balance/);
    await app.answer(phone, /^Auto-pay's: take the other out/);
    expect(await app.doImport(phone)).toContain("Imported 1 transaction, took out 1");
    await app.finish(phone, "Done");
    await sync.sent(world, phone);
    await sync.asSuggested(world, laptop);
  });
  // The 900 left the bank once, before the import and after it.
  const once: Book = { ...book, entries: { ...book.entries, COAT: 900, "Statement auto-pay": [1_200, 900] }, recurring: { Music: music, "Card bill": {} } };
  await safe(once, phone, laptop);
  await rec.nothingAsked(laptop);

  await test.step("that import is undone: the bill is there again, and auto-pay pays for a tea of that statement alone", async () => {
    await app.addEntry(phone, { amount: "20", date: "19/12/2026", account: "Blue Card", note: "Tea" });
    expect(await app.undoLastImport(phone)).toBe("Import undone. Took out 1 transaction. Put back 1 entry.");
    await sync.sent(world, phone);
    await sync.asSuggested(world, laptop);
  });
  Object.assign(book.entries, { Tea: 20, "Statement auto-pay": [1_200, 20] });
  book.balances.Savings = 19_080;
  await safe(book, phone, laptop);
  await rec.nothingAsked(laptop);

  await test.step("the statements of 20 January are paid on 5 February", async () => {
    await world.days(28);
    await untilPaid(world);
  });
  // The music of 17 January is on the blue card's statement: one opening adds it, and then what pays for it.
  music["2027-01-17"] = 300;
  book.entries["Statement auto-pay"] = [1_200, 20, 750, 300];
  book.balances = { "City Bank": 98_050, "Red Card": 0, Savings: 19_080 - 300, "Blue Card": 0 };
  await safe(book, phone);
  await rec.stop(phone, "Music"); // nothing goes to the blue card any more

  await test.step("auto-pay is switched off while another tab stays open, which nobody looks at again: it pays nothing", async () => {
    await app.addEntry(phone, { amount: "400", date: "11/02/2027", account: "Red Card", note: "Lamp" });
    const other = await phone.anotherTab();
    await app.go(other, "Transactions");
    await app.addEntry(phone, { amount: "30", date: "12/02/2027", account: "City Bank", note: "Vase" });
    await app.openAccount(phone, "Red Card");
    await app.dialog(phone).getByRole("checkbox", { name: "Auto-pay the statement from another account" }).uncheck();
    await app.finish(phone, "Save");
    // Four weeks with both open, past the 5th. The browser's clock can't jump over all of it at once.
    for (let i = 0; i < 2; i++) await world.minutes(14 * 24 * 60);
    await untilPaid(world);
    // Its pass has run, as it loads what is stored first.
    await other.page.getByText("Vase").first().waitFor();
    await other.page.close();
  });
  Object.assign(book.entries, { Lamp: 400, Vase: 30 });
  Object.assign(book.balances, { "City Bank": 98_020, "Red Card": -400 });
  await safe(book, phone);

  // The bank took 40 more with each of the last two bills, for a magazine that nobody typed. The one of 10 March is in no bill yet.
  await test.step("a recurring expense on the card since January, and the balance of the account that pays its bills was corrected: Save asks first", async () => {
    await phone.reopen(); // after the four weeks above the browser's clock starts no timer any more
    await app.correctBalance(phone, "Savings", "18700");
    await rec.startRule(phone, { name: "Magazine", amount: "40", every: "Every month", first: "10/01/2027", account: "Blue Card" });
    await app.button(app.dialog(phone), "Save").click();
    await app.dialog(phone).getByRole("heading", { name: "Is the balance right already?" }).waitFor();
    await expect(app.dialog(phone)).toContainText("Blue Card's auto-pay then takes more from Savings, also in 2 payments by Mar 11, 2027, when Savings's balance was corrected:");
    await expect(app.dialog(phone)).toContainText("it is wrong by \u20B980 after saving");
    await app.button(app.dialog(phone), "Start with Mar 10, 2027").click();
    await expect(phone.page.getByRole("dialog")).toHaveCount(0);
  });
  book.entries["Balance correction"] = 80;
  book.recurring!.Magazine = { "2027-03-10": 40 };
  Object.assign(book.balances, { Savings: 18_700, "Blue Card": -40 });
  await safe(book, phone);
});

test("an old transfer from another currency into a card, on two devices with rates of their own", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "500000" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "9000" });
  await app.addAccount(phone, { name: "Red Card", type: "credit card", currency: "USD", autoPay: { from: "Dollar Bank", closes: "20", paid: "5" } });
  await app.addEntry(phone, { amount: "2000", date: "02/12/2026", account: "Red Card", note: "Flight" });
  await app.addEntry(phone, { type: "Transfer", amount: "100000", date: "05/12/2026", account: "City Bank", to: "Red Card", note: "From rupees" });
  await test.step("the transfer is as the app stored it before it saved what arrives", async () => {
    const file = JSON.parse((await app.downloadBackup(phone)).toString()) as { data: { data: { transactions: Record<string, unknown>[] } } };
    const transfer = file.data.data.transactions.find((t) => t.note === "From rupees")!;
    expect(transfer.transferToAmount).toBe(1_250);
    delete transfer.transferToAmount;
    await app.openBackup(phone, Buffer.from(JSON.stringify(file)));
    await app.restore(phone);
  });
  // 80 rupees are a dollar, so 1,250 dollars arrived and 750 are owed.
  const book: Book = {
    balances: { "City Bank": 400_000, "Dollar Bank": 9_000, "Red Card": -750 },
    entries: { Flight: 2_000, "From rupees": 100_000 },
  };
  await safe(book, phone);
  await sync.shareFrom(world, phone);

  await test.step("the statement of 20 December is paid on 5 January", async () => {
    await world.days(22);
    await sync.signInAgain(phone);
    await untilPaid(world);
    await sync.sent(world, phone);
  });
  book.balances = { "City Bank": 400_000, "Dollar Bank": 8_250, "Red Card": 0 };
  book.entries["Statement auto-pay"] = 750;
  await holds(book, phone);

  const laptop = await world.device("laptop");
  await sync.join(world, laptop);
  const inDrive = (): string[] => world.google.drive.files(world.folder, "portfolio").map((f) => f.name);
  const once = inDrive();
  await test.step("by the laptop's rate it would be 809.52, but what is paid is paid, however often they are opened", async () => {
    await app.go(laptop, "Settings");
    await app.setting(laptop, "INR per USD").fill("84");
    await app.setting(laptop, "INR per USD").blur();
    for (const device of [laptop, phone, laptop, phone]) {
      await device.reload();
      await untilPaid(world);
      await holds(book, device);
    }
    expect(inDrive(), "nothing was sent again").toEqual(once);
  });
  await safe(book, phone, laptop);
  // The release before reads what this one saved.
  const old = await world.device("old", "previous");
  await sync.join(world, old);
  await safe(book, old);
});

test("a card's automatic payment that the release before left in another currency than the account", async ({ world }) => {
  const [phone, laptop] = await Promise.all([world.device("phone"), world.device("laptop", "previous")]);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR" });
  await app.addAccount(phone, { name: "Blue Card", type: "credit card", currency: "INR", autoPay: { from: "City Bank", closes: "20", paid: "5" } });
  await app.addEntry(phone, { amount: "1200", account: "Blue Card", note: "Shoes" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);

  // The phone makes the bank a dollar account. The laptop doesn't know it, and records the payment in rupees.
  await Promise.all([phone.offline(true), laptop.offline(true)]);
  await app.openAccount(phone, "City Bank");
  await app.choice(phone, "Currency").selectOption({ label: "USD" });
  await app.finish(phone, "Save");
  await world.days(22);
  await laptop.reload();
  await untilPaid(world);
  await expect.poll(async () => Object.keys((await laptop.stored()).transactions).length, "the laptop's entries").toBe(2);
  await phone.offline(false);
  await sync.signInAgain(phone);
  await sync.send(world, phone);
  await laptop.offline(false);
  await sync.signInAgain(laptop);
  await sync.startMerge(laptop);
  await sync.finishMerge(laptop);
  await sync.sent(world, laptop);
  await sync.load(world, phone);

  const note = phone.page.getByRole("main").getByText(/in another currency than the account/);
  const onDashboard = async (): Promise<string> => {
    await app.go(phone, "Dashboard");
    return (await note.innerText()).replace(/\s+/g, " ");
  };
  await app.go(phone, "Dashboard");
  await phone.page.getByRole("main").getByRole("button", { name: app.NET_WORTH }).click();
  const says =
    "City Bank (USD) \u00B7 Asha has an entry in another currency than the account, and its balance counts the amount as if in USD: Statement auto-pay on Jan 5, 2027, \u20B91,200. " +
    "If the balance is what the bank shows, there is nothing to do. If it isn't, use Correct balance on the account. A card's automatic payment can't be opened.";
  expect(await onDashboard()).toContain(says);

  await test.step("the place it names is the place to put it right", async () => {
    await app.openAccount(phone, "City Bank");
    await app.button(app.dialog(phone), "Correct the balance").click();
    const form = await app.said(phone);
    expect(form).toContain("This account has an automatic card payment in another currency, counted as if in USD. It can't be opened. If the balance isn't what the bank shows, put it right here: type what the bank shows.");
    expect(form).not.toContain("Check this first");
    await app.field(phone, /^The bank shows/).fill("15");
    await app.dialog(phone).getByRole("checkbox", { name: /^Overdrawn/ }).check();
    await app.finish(phone, "Record the correction");
  });
  await holds({ balances: { "City Bank": -15 }, entries: { Shoes: 1_200, "Statement auto-pay": 1_200, "Balance correction": 1_185 } }, phone);
  // Still named, as nothing in the records tells for sure that this was put right. It is right, and the note agrees.
  expect(await onDashboard()).toContain("If the balance is what the bank shows, there is nothing to do.");
});
