// Several devices on one Google Drive folder: whatever each did while it was alone, all of it is
// there once afterwards, on every device.

import * as rec from "../support/recurring";
import * as app from "../support/screens";
import { type Book, holds, safe, shownBalances, SOON } from "../support/safety";
import * as sync from "../support/sync";
import { expect, test } from "../support/test";

test("two devices that were offline are combined", async ({ world }) => {
  const [phone, laptop] = [await world.device("phone"), await world.device("laptop")];
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  await app.addEntry(phone, { amount: "500", date: "02/12/2026", account: "City Bank", note: "Lunch" });
  await app.addEntry(phone, { amount: "8000", date: "03/12/2026", account: "City Bank", note: "Rent" });
  await app.addEntry(phone, { amount: "900", date: "04/12/2026", account: "City Bank", note: "Gym" });
  const book: Book = { balances: { "City Bank": 50_000 - 500 - 8_000 - 900 }, entries: { Lunch: 500, Rent: 8_000, Gym: 900 } };

  await test.step("the laptop joins", async () => {
    await sync.shareFrom(world, phone);
    await sync.join(world, laptop);
  });
  await safe(book, phone, laptop);
  const backup = await app.downloadBackup(laptop);

  const file = app.statement(40_600, ["14/12/2026", "METRO", 200, 0], ["15/12/2026", "SALARY", 0, 30_000]);
  const readFile = async (d: typeof phone): Promise<void> => {
    await app.startImport(d, "City Bank", "december.csv", file);
    await app.reviewImport(d);
    await app.answer(d, /^Yes, count them in the balance/);
    await app.doImport(d);
    await app.finish(d, "Done");
  };
  await test.step("both are offline, change the same entry, others of their own, and import the same file", async () => {
    await Promise.all([phone.offline(true), laptop.offline(true)]);
    await app.changeEntry(phone, "Lunch", { amount: "600" });
    await app.addEntry(phone, { amount: "80", date: "11/12/2026", account: "City Bank", note: "Taxi" });
    await app.deleteEntry(phone, "Gym");
    await readFile(phone);
    await app.changeEntry(laptop, "Lunch", { amount: "650" });
    await app.changeEntry(laptop, "Rent", { amount: "8200" });
    await app.addEntry(laptop, { amount: "300", date: "12/12/2026", account: "City Bank", note: "Books" });
    await readFile(laptop);
  });
  const onPhone: Book = {
    balances: { "City Bank": 50_000 - 600 - 8_000 - 80 - 200 + 30_000 },
    entries: { Lunch: 600, Rent: 8_000, Taxi: 80, METRO: 200, SALARY: 30_000 },
  };
  const onLaptop: Book = {
    balances: { "City Bank": 50_000 - 650 - 8_200 - 900 - 300 - 200 + 30_000 },
    entries: { Lunch: 650, Rent: 8_200, Gym: 900, Books: 300, METRO: 200, SALARY: 30_000 },
  };
  await safe(onPhone, phone);
  await safe(onLaptop, laptop);

  await test.step("the phone sends, and the laptop combines", async () => {
    await phone.offline(false);
    await sync.send(world, phone);
    await laptop.offline(false);
    // The first window is longer than a small screen, so its "Merge" can lie where the next one has its own.
    const size = laptop.page.viewportSize()!;
    await laptop.page.setViewportSize({ width: 360, height: 640 });
    await laptop.reload();
    const merge = app.button(app.dialog(laptop), /^Merge( and keep both)?$/);
    await merge.waitFor();
    await app.scrollTo(merge, 586);
    const { x, width } = (await merge.boundingBox())!, at = { x: x + width * 0.75, y: 586 };
    await app.pressSameSpot(laptop, at, async () => {
      await app.dialog(laptop).getByRole("heading", { name: "Combine both devices" }).waitFor();
      expect(await merge.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at), "it comes up there").toBe(true);
    });
    await expect(merge, "a double press doesn't answer what it asks").toBeEnabled(SOON);
    await laptop.page.setViewportSize(size);
    await decide();
  });
  async function decide(): Promise<void> {
    await sync.choose(laptop, "Lunch", "Other device");
    await sync.choose(laptop, "Rent", "This device");
    await sync.choose(laptop, "Gym", "Delete it");
    expect(await sync.balancePreview(laptop)).toContain("City Bank \u00B7 Asha \u20B969,750 now, \u20B970,620 after");
    await sync.finishMerge(laptop);
  }

  await test.step("the laptop takes the merge back", async () => {
    await laptop.offline(true);
    await sync.undoMerge(laptop);
  });
  await safe(onLaptop, laptop);

  await test.step("puts the question off, keeps its own copy, and combines once more", async () => {
    await laptop.offline(false);
    await laptop.reload();
    await app.finish(laptop, "Not now");
    // One look, and not `safe`: that loads the app again, and then the question is back.
    await holds(onLaptop, laptop);
    const answer = world.google.drive.holdNext(/^GET \/files\/./);
    await app.go(laptop, "Settings");
    await app.press(laptop, "Pull latest");
    await answer.reached;
    await app.openBackup(laptop, backup);
    await expect(app.button(app.dialog(laptop), "Replace with this backup")).toBeEnabled();
    await laptop.frozen(async () => {
      answer.release();
      const other = app.button(app.dialog(laptop), "Replace with snapshot");
      await other.waitFor();
      await expect(other, "it wasn't there when the finger went down").toBeDisabled(SOON);
    });
    await app.finish(laptop, "Not now");
    await app.press(laptop, "Review now");
    await sync.combineBoth(laptop);
    await decide();
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  const both: Book = {
    balances: { "City Bank": 50_000 - 600 - 8_200 - 80 - 300 - 200 + 30_000 },
    entries: { Lunch: 600, Rent: 8_200, Taxi: 80, Books: 300, METRO: 200, SALARY: 30_000 },
  };
  await safe(both, phone, laptop);

  await test.step("the phone restores a backup from before a purchase, and the laptop, offline, corrects that purchase", async () => {
    await app.addHolding(phone, { name: "World Fund", currency: "INR", kind: "Equity / ETF", units: "10", cost: "1000", since: "01/11/2026", value: "1000" });
    const backup = await app.downloadBackup(phone);
    await app.trade(phone, "World Fund", { type: "Buy", date: "20/11/2026", units: "50", price: "100" });
    await app.changeTrade(phone, "World Fund", "Dec 15, 2026", { amount: "6000" });
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await laptop.offline(true);
    await app.openBackup(phone, backup);
    await app.restore(phone);
    await sync.sent(world, phone);
    await app.changeTrade(laptop, "World Fund", "Nov 20, 2026", { units: "60" });
    await laptop.offline(false);
    await sync.startMerge(laptop);
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  // The corrected purchase stays, so it is 70 units. The 1,000 was typed for 10, and nothing says what 70 are worth.
  both.holdings = {
    "World Fund": { value: null, paid: 1_000 + 60 * 100, units: 70, history: ["2026-11-01 buy 10 x 100", "2026-11-20 buy 60 x 100"], values: ["2026-12-15 1000"] },
  };
  await safe(both, phone, laptop);
});

test("a tablet that was away for months, and one payout recorded on two devices", async ({ world }) => {
  const [phone, laptop, tablet] = [await world.device("phone"), await world.device("laptop"), await world.device("tablet")];
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "1000", asOf: "01/11/2026" });
  await app.addEntry(phone, { amount: "100", date: "02/12/2026", account: "City Bank", note: "Fuel" });
  await app.addCategory(phone, "Groceries");
  await app.addDeposit(phone, { name: "Two month deposit", currency: "INR", amount: "120000", date: "14/12/2026", rate: "6", maturity: "14/02/2027" });
  await app.addDeposit(phone, { name: "Small deposit", currency: "INR", amount: "50000", date: "14/12/2026", rate: "6", maturity: "14/02/2027" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  await sync.join(world, tablet);

  await test.step("while the tablet is away, two months of changes", async () => {
    await tablet.offline(true);
    await app.addEntry(tablet, { amount: "30", date: "14/12/2026", account: "City Bank", note: "Chai" });
    await app.changeEntry(tablet, "Fuel", { note: "Fuel for the trip" });

    await phone.page.bringToFront();
    const early = await phone.frozen(async () => {
      await app.addEntry(phone, { amount: "80", date: "15/12/2026", account: "City Bank", note: "Taxi" });
      const header = await phone.page.getByRole("banner").innerText();
      await app.go(phone, "Settings");
      return header + (await phone.page.getByRole("main").innerText());
    });
    // Nothing of this entry has left the phone yet, and neither the header nor Settings says it has.
    expect(early).not.toMatch(/Synced ·/);
    expect(early.match(/Not sent yet/g)).toHaveLength(2);
    await sync.sent(world, phone);
    await world.days(62);
    await sync.signInAgain(phone);
    await sync.signInAgain(laptop);
    await sync.takeIn(world, laptop);
    await app.addEntry(laptop, { amount: "20", date: "14/02/2027", account: "City Bank", note: "Parking" });
    await sync.send(world, laptop);
    await sync.load(world, phone);
  });

  await test.step("the tablet is back", async () => {
    await tablet.offline(false);
    await sync.signInAgain(tablet);
    await sync.startMerge(tablet);
    await sync.finishMerge(tablet);
    await sync.sent(world, tablet);
    await sync.load(world, phone);
    await sync.load(world, laptop);
  });
  const book: Book = {
    balances: { "City Bank": 1_000 - 100 - 30 - 80 - 20 },
    entries: { "Fuel for the trip": 100, Chai: 30, Taxi: 80, Parking: 20 },
  };
  await safe(book, phone, laptop, tablet);

  const categories = async (d: typeof phone): Promise<string[]> => Object.values((await d.stored()).categories).map((c) => String(c.name));
  await test.step("a category is deleted on the phone, and used and then renamed on the laptop", async () => {
    await phone.offline(true);
    await app.deleteCategory(phone, "Groceries");
    await world.minutes(5);
    await app.addEntry(laptop, { amount: "15", date: "14/02/2027", account: "City Bank", category: "Groceries", note: "Bread" });
    await sync.send(world, laptop);
    await laptop.offline(true);
    await app.renameCategory(laptop, "Groceries", "Food");
    await world.minutes(5);
    // The phone keeps the category, as "Bread" is in it.
    await phone.offline(false);
    await sync.startMerge(phone);
    await sync.finishMerge(phone);
    await sync.sent(world, phone);
    await laptop.offline(false);
    await sync.startMerge(laptop);
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
    await sync.load(world, tablet);
    // Keeping it says nothing about its name, so the laptop's change counts (BUG-148).
    for (const d of [phone, laptop, tablet]) expect(await categories(d)).toEqual(["Food"]);
  });
  book.balances["City Bank"] -= 15;
  book.entries.Bread = 15;
  book.details = { Bread: { date: "2027-02-14", account: "City Bank", category: "Food" } };
  await safe(book, phone, laptop, tablet);

  await test.step("a row of a bank's file: corrected on the phone, then deleted on the tablet, then imported on the laptop", async () => {
    const readFile = async (d: typeof phone): Promise<void> => {
      await app.startImport(d, "City Bank", "february.csv", app.statement(5_000, ["14/02/2027", "SHOES", 69, 0]));
      await app.reviewImport(d);
      await app.answer(d, /^Yes, count them in the balance/);
      await app.doImport(d);
      await app.finish(d, "Done");
    };
    await laptop.offline(true);
    await readFile(phone);
    await app.changeEntry(phone, "SHOES", { amount: "122" });
    await sync.sent(world, phone);
    await sync.load(world, tablet);
    await phone.offline(true);
    await app.addEntry(phone, { type: "Income", amount: "122", date: "14/02/2027", account: "City Bank", note: "Refund" });
    await app.deleteEntry(tablet, "SHOES");
    await sync.send(world, tablet);
    await readFile(laptop);
    await world.minutes(5);
    // The laptop's is newer than the deletion, and the phone's correction counts for more than the file.
    for (const d of [laptop, phone]) {
      await d.offline(false);
      await sync.startMerge(d);
      await sync.finishMerge(d);
      await sync.sent(world, d);
    }
    await sync.asSuggested(world, tablet);
    await sync.asSuggested(world, laptop);
  });
  Object.assign(book.entries, { SHOES: 122, Refund: 122 });
  // Each opens the app once more, and none of them is asked again (BUG-174).
  await safe(book, phone, laptop, tablet);

  await test.step("a purchase entered after the fund's value was typed, and a coin with a live price", async () => {
    world.services.coins.bitcoin = 40;
    await app.addHolding(phone, { name: "World Fund", currency: "INR", kind: "Equity / ETF", units: "10", cost: "1000", since: "01/11/2026", value: "1000" });
    await app.addHolding(phone, { name: "Bitcoin", currency: "INR", kind: "Crypto", coin: "bitcoin", units: "2", cost: "5000", since: "01/12/2026" });
    await expect.poll(() => app.shownValue(phone, "Bitcoin")).toBe("\u20B96,400"); // two at 40 dollars, and the price is in
    await world.minutes(1);
    await app.trade(phone, "World Fund", { type: "Buy", date: "20/11/2026", units: "5", price: "100" });
    await sync.sent(world, phone);
    await sync.load(world, laptop);
  });
  const backup = await app.downloadBackup(phone);

  await test.step("the deposit has paid out, and two devices record it", async () => {
    await Promise.all([phone.offline(true), laptop.offline(true)]);
    await app.recordMaturity(phone, "Two month deposit", "City Bank");
    await app.recordMaturity(laptop, "Two month deposit", "City Bank");
    // 62 days at 6% simple on 120,000 is 1,223, on top of the 755 that were there.
    expect(await shownBalances(phone, ["City Bank"])).toEqual({ "City Bank": 121_978 });
    await phone.offline(false);
    await sync.send(world, phone);
    await laptop.offline(false);
    // Both wrote the same records, so there is nothing to choose, and the bank has the money once.
    await sync.loadSame(world, laptop);
    const together = await shownBalances(laptop, ["City Bank"]);
    expect(together).toEqual({ "City Bank": 121_978 });
  });
  // To the cent: 120,000 x 6% x 62 / 365 = 1,223.01.
  book.balances["City Bank"] += 121_223.01;
  book.entries["FD settled: Two month deposit"] = 121_223.01;
  await safe(book, phone, laptop);

  await test.step("both correct the balance for the same day, and only one knows that a deposit was renewed: the merge says so", async () => {
    await Promise.all([phone.offline(true), laptop.offline(true)]);
    await app.correctBalance(phone, "City Bank", "121900.01");
    await app.correctBalance(laptop, "City Bank", "121950.01");
    await app.recordRenewal(phone, "Small deposit", "Next deposit", "50000");
    // The purchases were 50 and 12, and what the two are worth goes with that.
    await app.changeTrade(phone, "World Fund", "Nov 20, 2026", { units: "50" });
    await app.changeTrade(phone, "World Fund", "Feb 15, 2027", { amount: "6000" });
    await app.changeTrade(phone, "Bitcoin", "Dec 1, 2026", { units: "12" });
    await app.changeTrade(phone, "Bitcoin", "Feb 15, 2027", { amount: "38000" });
    await world.minutes(5);
    await app.recordMaturity(laptop, "Small deposit", "City Bank");
    await phone.offline(false);
    await sync.send(world, phone);
    await laptop.offline(false);
    await sync.startMerge(laptop);
    const said = async (): Promise<string> => (await app.dialog(laptop).innerText()).replace(/\s+/g, " ");
    const corrections = "This device: lowered by \u20B928 Other device: lowered by \u20B978";
    const deposit = 'This device: \u20B950,509.59 into City Bank (INR \u00B7 Asha) Other device: \u20B950,000 renewed into "Next deposit"';
    expect(await said()).toContain("Each device has its own version of these, and merging keeps both.");
    expect(await said()).toContain(corrections);
    expect(await said()).toContain(deposit);
    // It was renewed. With the phone's sale and entry, only the corrections are left to say.
    await sync.choose(laptop, "Small deposit \u00B7 Feb 14, 2027 \u00B7 sell", "Other device");
    expect(await said()).toContain(deposit);
    await sync.choose(laptop, "FD settled: Small deposit", "Other device");
    expect(await said()).toContain(corrections);
    expect(await said()).not.toContain("renewed into");
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  // 50,000 x 6% x 62 / 365 = 509.59 went to the bank, and the 50,000 into the new deposit, which has
  // a day of interest by now: 8.
  book.balances["City Bank"] += 509.59 - 78 - 28;
  book.entries["Balance correction"] = [78, 28];
  book.entries["FD renewed: Small deposit (rest)"] = 509.59;
  book.investments = { "Next deposit": 50_008, "World Fund": 6_000, Bitcoin: 38_000 };
  await safe(book, phone, laptop);

  // Without that money the bank has 755 again, and both deposits run: worth 121,223.01 and 50,509.59. The
  // coins are 2 again, at 40 dollars each. The fund is 15 units, and nothing says what those are worth: the
  // 1,000 was typed for 10.
  const restored: Book = {
    balances: { "City Bank": 755 },
    entries: { "Fuel for the trip": 100, Chai: 30, Taxi: 80, Parking: 20, Bread: 15, SHOES: 122, Refund: 122 },
    details: book.details,
    holdings: {
      Bitcoin: { value: 2 * 40 * 80, paid: 5_000, units: 2, history: ["2026-12-01 buy 2 x 2500"], values: ["2027-02-15 6400"] },
      "World Fund": { value: null, paid: 1_500, units: 15, history: ["2026-11-01 buy 10 x 100", "2026-11-20 buy 5 x 100"], values: ["2027-02-15 1000"] },
      "Two month deposit": { value: 121_223.01, paid: 120_000, history: ["2026-12-14 opening 120000"], values: [] },
      "Small deposit": { value: 50_509.59, paid: 50_000, history: ["2026-12-14 opening 50000"], values: [] },
    },
    netWorth: { Asha: (755 + 121_223.01 + 50_509.59 + 6_400) / 80 },
  };
  await test.step("the phone restores the backup from before all that, and the laptop, with an entry of its own, combines", async () => {
    await laptop.offline(true);
    await app.addEntry(laptop, { amount: "25", date: "14/02/2027", account: "City Bank", note: "Tea" });
    book.balances["City Bank"] -= 25;
    book.entries.Tea = 25;
    await app.openBackup(phone, backup);
    await app.restore(phone);
    await safe(restored, phone);
    await sync.sent(world, phone);
    await laptop.offline(false);
    await sync.startMerge(laptop);
    // The fund is worth 6,000 here and has no value after it, so there is no total to compare.
    const preview = await sync.balancePreview(laptop);
    expect(preview).toContain("World Fund \u00B7 Asha has a current value on only one side of the merge");
    expect(preview).toContain("City Bank \u00B7 Asha \u20B91,22,357 now, \u20B9730.00 after");
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
  });
  await test.step("the laptop takes that back, and combines once more", async () => {
    await sync.undoMerge(laptop);
    await holds(book, laptop);
    await sync.startMerge(laptop);
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  restored.balances["City Bank"] -= 25;
  restored.entries.Tea = 25;
  restored.netWorth = { Asha: (730 + 121_223.01 + 50_509.59 + 6_400) / 80 };
  await safe(restored, phone, laptop);

  await test.step("a device on the release before reads what the restore wrote", async () => {
    const old = await world.device("old", "previous");
    await sync.join(world, old);
    await safe(restored, old);
  });
});

test("one device still has the release before this one", async ({ world }) => {
  const [phone, laptop] = [await world.device("phone", "previous"), await world.device("laptop")];
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000", asOf: "01/11/2026" });
  await app.addEntry(phone, { amount: "500", date: "02/12/2026", account: "City Bank", note: "Lunch" });
  await app.addEntry(phone, { amount: "900", date: "04/12/2026", account: "City Bank", note: "Gym" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);

  await test.step("the laptop imports, changes and deletes, and the phone sends it on", async () => {
    await app.startImport(laptop, "City Bank", "december.csv", app.statement(48_600, ["14/12/2026", "METRO", 200, 0], ["15/12/2026", "SALARY", 0, 30_000]));
    await app.reviewImport(laptop);
    await app.answer(laptop, /^Yes, count them in the balance/);
    await app.doImport(laptop);
    await app.finish(laptop, "Done");
    await app.deleteEntry(laptop, "Gym");
    await sync.send(world, laptop);
    // The old release asks before it deletes anything here. The merge suggests to delete it too.
    await sync.startMerge(phone);
    await sync.finishMerge(phone);
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await app.changeEntry(phone, "METRO", { amount: "210" });
    await sync.send(world, phone);
    await sync.load(world, laptop);
  });
  const book: Book = { balances: { "City Bank": 50_000 - 500 - 210 + 30_000 }, entries: { Lunch: 500, METRO: 210, SALARY: 30_000 } };
  await safe(book, phone, laptop);

  await test.step("the laptop keeps a category that it deleted, as the old one used it, and the old one has renamed it since", async () => {
    await app.addCategory(phone, "Groceries");
    await sync.send(world, phone);
    await sync.load(world, laptop);
    await laptop.offline(true);
    await app.deleteCategory(laptop, "Groceries");
    await world.minutes(5);
    await app.addEntry(phone, { amount: "15", date: "14/12/2026", account: "City Bank", category: "Groceries", note: "Bread" });
    await sync.send(world, phone);
    await phone.offline(true);
    await app.renameCategory(phone, "Groceries", "Food");
    await world.minutes(5);
    for (const d of [laptop, phone]) {
      await d.offline(false);
      await sync.startMerge(d);
      await sync.finishMerge(d);
      await sync.sent(world, d);
    }
    await sync.load(world, laptop);
  });
  book.balances["City Bank"] -= 15;
  book.entries.Bread = 15;
  book.details = { Bread: { date: "2026-12-14", account: "City Bank", category: "Food" } };
  await safe(book, phone, laptop);

  await test.step("both change something, and the old one combines", async () => {
    await phone.offline(true);
    await app.addEntry(phone, { amount: "80", date: "15/12/2026", account: "City Bank", note: "Taxi" });
    await app.changeEntry(laptop, "Lunch", { amount: "600" });
    await sync.send(world, laptop);
    await phone.offline(false);
    await sync.startMerge(phone);
    await sync.finishMerge(phone);
    await sync.sent(world, phone);
    await sync.load(world, laptop);
  });
  book.balances["City Bank"] -= 100 + 80;
  Object.assign(book.entries, { Lunch: 600, Taxi: 80 });
  await safe(book, phone, laptop);

  await test.step("the laptop adds a recurring expense, and the old one takes it over with its payment", async () => {
    await rec.addRule(laptop, { name: "Netflix", amount: "649", every: "Every month", first: "05/12/2026", account: "City Bank" });
    await sync.send(world, laptop);
    await sync.load(world, phone);
  });
  book.balances["City Bank"] -= 649;
  book.recurring = { Netflix: { "2026-12-05": 649 } };
  await safe(book, phone, laptop);

  await test.step("without a connection each changes something of its own, and three weeks later both add the payment of January", async () => {
    await Promise.all([phone.offline(true), laptop.offline(true)]);
    await app.addEntry(phone, { amount: "40", date: "15/12/2026", account: "City Bank", note: "Bus" });
    await app.changeEntry(laptop, "Lunch", { amount: "650" });
    await world.days(21); // to 5 January
    await world.minutes(1); // it waits half a minute for Drive before it adds a payment
  });
  const balance = book.balances["City Bank"] - 649;
  const recurring = { Netflix: { "2026-12-05": 649, "2027-01-05": 649 } };
  await safe({ balances: { "City Bank": balance - 40 }, entries: { ...book.entries, Bus: 40 }, recurring }, phone);
  await safe({ balances: { "City Bank": balance - 50 }, entries: { ...book.entries, Lunch: 650 }, recurring }, laptop);

  await test.step("the old one combines", async () => {
    await laptop.offline(false);
    await sync.signInAgain(laptop);
    await sync.send(world, laptop);
    await phone.offline(false);
    await sync.signInAgain(phone);
    await sync.startMerge(phone);
    await sync.finishMerge(phone);
    await sync.sent(world, phone);
    await sync.load(world, laptop);
  });
  const both: Book = { balances: { "City Bank": 50_000 - 650 - 210 - 80 - 15 + 30_000 - 2 * 649 - 40 }, entries: { ...book.entries, Lunch: 650, Bus: 40 }, details: book.details, recurring };
  await safe(both, phone, laptop);

  await test.step("the old one is updated with an entry that it hasn't sent, and combines", async () => {
    const worker = await phone.servedBy();
    await phone.offline(true);
    await app.addEntry(phone, { amount: "30", date: "05/01/2027", account: "City Bank", note: "Tea" });
    await app.addEntry(laptop, { amount: "90", date: "05/01/2027", account: "City Bank", note: "Book" });
    await sync.send(world, laptop);
    await phone.offline(false);
    // It tries to send, finds the laptop's file, and keeps its entry until the person has reviewed that.
    await world.minutes(11);
    await expect(phone.page.getByText(/^Your other devices have newer changes\. .* before this device sends its own/)).toBeVisible();
    // Only then the release, while nothing is loading and nothing is on its way to Drive: an old worker that is
    // busy with a request in that moment can hold the new one up (BUG-196).
    phone.publish("current");
    await world.minutes(11);
    await phone.comesBack();
    await expect(phone.page.getByText(/^Version .* of the app is ready/)).toBeVisible();
    await phone.reload();
    expect(await phone.servedBy(), "the new release").not.toBe(worker);
    await sync.startMerge(phone);
    await sync.finishMerge(phone);
    await sync.sent(world, phone);
    await sync.load(world, laptop);
  });
  both.balances["City Bank"] -= 30 + 90;
  Object.assign(both.entries, { Tea: 30, Book: 90 });
  await safe(both, phone, laptop);
});
