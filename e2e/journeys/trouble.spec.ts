// Things that go wrong around the app: a phone that dies, a Drive that refuses, stalls, fills up or
// is tidied away, a wrong date, wrong rates and a browser whose data is cleared. After each of them
// the data is whole, and the app says what is the matter.

import { readFileSync } from "node:fs";
import type { Dialog } from "@playwright/test";
import { expect, test } from "../support/test";
import type { Device } from "../support/devices";
import * as app from "../support/screens";
import { type Book, holds, safe } from "../support/safety";
import * as sync from "../support/sync";

const ROWS = 400;

test("phones that die during an import, a restore and a merge", async ({ world }) => {
  const [laptop, importing, restoring, merging] = [
    await world.device("laptop"),
    await world.device("importing phone"),
    await world.device("restoring phone"),
    await world.device("merging phone"),
  ];
  await app.addPerson(laptop, "Asha");
  await app.addAccount(laptop, { name: "City Bank", currency: "INR", opening: "100000" });
  await app.addEntry(laptop, { amount: "50", date: "01/12/2026", account: "City Bank", note: "Lunch" });
  const small: Book = { balances: { "City Bank": 99_950 }, entries: { Lunch: 50 } };
  await safe(small, laptop);
  const smallBackup = await app.downloadBackup(laptop);

  // 1 + 2 + ... + 400 = 80,200.
  const shop = Array.from({ length: ROWS }, (_, i) => i + 1);
  const big: Book = { balances: { "City Bank": 19_750 }, entries: { Lunch: 50, Shop: shop } };
  const readFile = async (d: Device): Promise<void> => {
    await app.startImport(d, "City Bank", "december.csv", app.statement(99_950, ...shop.map((n): [string, string, number, number] => ["13/12/2026", "Shop", n, 0])));
    await app.reviewImport(d);
    await app.answer(d, /^Yes, count them in the balance/);
  };

  /** The phone dies the moment anything of it is on the disk, and is opened again without a
   *  connection, so that nothing helps it out: it holds all of `after`. Each phone dies once and is
   *  looked at once, when it starts again: a browser that was killed in the middle of a write can
   *  lose the whole database at a LATER start, whatever the app does (BUG-150). */
  const dies = async (d: Device, act: () => Promise<void>, after: Book): Promise<void> => {
    await d.killWhileWriting(act);
    await d.offline(true);
    await d.open();
    await holds(after, d, "at its first start after it died");
  };

  await test.step("during an import", async () => {
    await app.openBackup(importing, smallBackup);
    await app.restore(importing);
    await readFile(importing);
    await dies(importing, () => app.importNow(importing), big);
  });

  await test.step("while it combines its data with another device's", async () => {
    await sync.shareFrom(world, laptop);
    await sync.join(world, merging);
    await readFile(laptop);
    await app.doImport(laptop);
    await app.finish(laptop, "Done");
    await sync.send(world, laptop);
    await safe(big, laptop);
    await merging.offline(true);
    await app.addEntry(merging, { amount: "20", account: "City Bank", note: "Tea" });
    await merging.offline(false);
    await sync.startMerge(merging);
    const both: Book = { balances: { "City Bank": 19_730 }, entries: { Lunch: 50, Tea: 20, Shop: shop } };
    await dies(merging, () => app.button(app.dialog(merging), "Merge and keep both").click(), both);
  });

  await test.step("while a backup is restored", async () => {
    await app.openBackup(restoring, await app.downloadBackup(laptop));
    await app.unlockBackup(restoring, app.PASSWORD);
    await app.restore(restoring);
    await holds(big, restoring);
    await app.openBackup(restoring, smallBackup);
    await dies(restoring, () => app.button(app.dialog(restoring), "Replace with this backup").click(), small);
  });
});

test("a Drive that fails, stalls, loses answers, is full and is put in the bin", async ({ world }) => {
  const [phone, laptop] = await Promise.all([world.device("phone"), world.device("laptop")]);
  const { drive } = world.google;
  phone.mayComplain(/the server responded with a status of (403|500)/);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "1000" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  const book: Book = { balances: { "City Bank": 1_000 }, entries: {} };
  const spend = async (d: Device, note: string): Promise<void> => {
    await app.addEntry(d, { amount: "10", account: "City Bank", note });
    book.entries[note] = 10;
    book.balances["City Bank"] -= 10;
  };

  for (const kind of ["offline", "server-error", "rate-limit"] as const) {
    await test.step(`${kind}: the entry stays here, and goes out by itself once Drive is back`, async () => {
      drive.trouble = { kind };
      await spend(phone, kind);
      await expect.poll(() => app.syncStatus(phone)).toMatch(/Sync error.*Your changes are saved on this device/);
      await safe(book, phone);
      drive.trouble = null;
      await world.minutes(1);
      await sync.sent(world, phone);
    });
  }

  // The first upload after the app was opened makes a new file, later ones change that file.
  for (const file of ["a file it changed", "a new file"]) {
    await test.step(`Drive took ${file}, and the answer got lost: nothing goes in twice`, async () => {
      if (file === "a new file") await phone.reopen();
      drive.trouble = { kind: "lost-answer", only: /^\/upload/, times: 1 };
      await spend(phone, `lost: ${file}`);
      await expect.poll(() => app.syncStatus(phone)).toMatch(/Sync error/);
      await world.minutes(1);
      await sync.sent(world, phone);
      await sync.load(world, laptop);
      await safe(book, phone, laptop);
    });
  }

  await test.step("the browser sent a new file twice, and the app heard of one: that isn't another device's (BUG-152)", async () => {
    await phone.reopen();
    const before = drive.files(world.folder, "portfolio").length;
    drive.trouble = { kind: "asked-twice", only: /^\/upload/, times: 1 };
    await spend(phone, "twice");
    await sync.sent(world, phone);
    expect(await app.syncStatus(phone)).toMatch(/Synced/);
    await expect.poll(() => drive.files(world.folder, "portfolio").length).toBe(before + 1);
    await spend(phone, "after twice");
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await safe(book, phone, laptop);
  });

  await test.step("an entry is added while the one before it is still on its way", async () => {
    const upload = drive.holdNext(/ \/upload/);
    await spend(phone, "first");
    await world.seconds(10);
    await upload.reached;
    await spend(phone, "second");
    upload.release();
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await safe(book, phone, laptop);
  });

  await test.step("Drive is full: the app says so, and sends once there is room", async () => {
    drive.trouble = { kind: "full" };
    await spend(phone, "full");
    await expect.poll(() => app.syncStatus(phone)).toMatch(/Sync error/);
    expect(await app.syncStatus(phone)).toMatch(/Drive is full/i);
    await safe(book, phone);
    drive.trouble = null;
    await world.minutes(1);
    await sync.sent(world, phone);
  });

  await test.step("the folder is in Drive's bin: the app says so, and nothing is lost", async () => {
    drive.bin(world.folder);
    await spend(phone, "binned");
    await phone.reload();
    await expect.poll(() => app.syncStatus(phone)).toMatch(/in Google Drive's bin/);
    await safe(book, phone);
    // The laptop has nothing to send, and is told as well.
    await laptop.reload();
    await expect.poll(() => app.syncStatus(laptop)).toMatch(/in Google Drive's bin/);
    drive.bin(world.folder, false);
    await phone.reload();
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await safe(book, phone, laptop);
  });

  await test.step("the laptop's browser loses its databases: the app shows the way back from Drive, and sends nothing before", async () => {
    const inFolder = () => JSON.stringify(drive.files(world.folder).map((f) => [f.id, f.appProperties, Buffer.from(f.body).toString("base64")]));
    const before = inFolder();
    await laptop.loseDatabases();
    const main = laptop.page.getByRole("main");
    await expect(main).toContainText("This browser lost the app's data");
    await expect(main).toContainText("This device was connected to Google Drive");
    await app.button(main, "Connect Google Drive").click();
    const title = main.getByRole("heading", { name: "Google Drive sync" });
    await expect(title).toBeInViewport();
    // The bar at the top is higher where the five screens are in it.
    await app.go(laptop, "Dashboard");
    const upright = laptop.page.viewportSize()!;
    await laptop.page.setViewportSize({ width: 667, height: 375 });
    await app.button(main, "Connect Google Drive").click();
    await expect.poll(async () => (await title.boundingBox())!.y, "the title isn't under the bar").toBeGreaterThan((await laptop.page.getByRole("banner").boundingBox())!.height);
    await laptop.page.setViewportSize(upright);
    await expect(laptop.page.locator(":focus"), "the keyboard goes on from there").toContainText("Google Drive sync");
    await sync.join(world, laptop);
    expect(inFolder(), "the folder was only looked at").toBe(before);
    await safe(book, phone, laptop);
    await laptop.reopen();
    await safe(book, laptop);
  });
});

test("days whose rates had no rupee, and what they do to the returns", async ({ world }) => {
  const phone = await world.device("phone");
  const main = () => phone.page.getByRole("main");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "Rupee Bank", currency: "INR", opening: "80000" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "1000" });
  await app.addHolding(phone, { name: "Dollar Fund", currency: "USD", kind: "Equity / ETF", cost: "100", since: "01/12/2026", value: "110" });
  const [good, bad] = [{ USD: 1, INR: 80, EUR: 0.8, GBP: 0.5 }, { USD: 1, EUR: 0.8, GBP: 0.5 }];
  const next = async (days: number, rates: Record<string, number>): Promise<void> => {
    world.services.rates = rates;
    await world.days(days);
    await app.refreshRates(phone);
  };
  const open = async (section: RegExp): Promise<void> => {
    await app.go(phone, "Dashboard");
    const card = main().getByRole("button", { name: section });
    if ((await card.getAttribute("aria-expanded")) === "false") await card.click();
  };

  await test.step("after one such day the account still counts in the return", async () => {
    await next(1, bad);
    await app.addEntry(phone, { amount: "800", account: "Rupee Bank", note: "Tea" });
    await next(1, good);
    await open(/^Total return/);
    // 79,200 rupees at 80 are 990, and 1,000 and 110 dollars: 2,100.
    await expect(main()).toContainText("$2.1K");
    await expect(main()).not.toContainText(/left out/i);
  });

  await test.step("after more than 6 of them it is left out, and named with the reason", async () => {
    await next(1, bad);
    await next(7, bad);
    await app.addEntry(phone, { amount: "800", account: "Rupee Bank", note: "Milk" });
    await app.addHolding(phone, { name: "Rupee Fund", currency: "INR", kind: "Equity / ETF", cost: "8000", since: "25/12/2026", value: "8800" });
    await app.addHolding(phone, { name: "Gift Fund", currency: "USD", kind: "Equity / ETF", cost: "", since: "25/12/2026", value: "50" });
    await next(1, good);
    await open(/^Total return/);
    // 1,000 and 110 dollars.
    await expect(main()).toContainText("$1.1K");
    await expect(main()).toContainText("excludes debt and what is left out");
    await expect(main()).toContainText("Left out, as the app has no exchange rate for a day it needs: Rupee Bank \u00b7 Asha, Rupee Fund.");
    await expect(main()).toContainText("Left out, with no cost on record or no fresh value: Gift Fund.");
    await open(/^Portfolio return/);
    await expect(main()).toContainText("Based on 1 of 3 holdings (2 skipped: 1 with no cost basis or no fresh value, 1 with no exchange rate for a day it needs).");
    await open(/^Monthly income/);
    await expect(main()).toContainText("Not counted in these bars: amounts in INR from days without an exchange rate.");
  });
  // 80,000 - 800 - 800 rupees, and 8,800 of the fund, are 1,090 dollars today. With 1,110, and the gift of 50: 2,250.
  await safe({ balances: { "Rupee Bank": 78_400, "Dollar Bank": 1_000 }, entries: { Tea: 800, Milk: 800 }, netWorth: { Asha: 2_250 } }, phone);
});

test("a wrong date, wrong rates and a browser whose data is cleared", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "8000" });
  await app.addEntry(phone, { amount: "20", account: "City Bank", note: "Tea" });
  expect(await app.shownRate(phone, "INR")).toBe(80);

  const rupees = async (): Promise<string[]> =>
    Object.values((await phone.stored()).fxRates).map((r) => `${String(r.date)}: ${(r.rates as Record<string, number>).INR}`).sort();

  await test.step("the phone's date is five days behind: the new rates count, and those of the day it believes stay", async () => {
    world.services.rates = { USD: 1, INR: 85, EUR: 0.8, GBP: 0.5 };
    await phone.setClock(-5 * 86_400_000);
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(85);
    await world.days(5);
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(85);
    expect(await rupees()).toEqual(["2026-12-15: 80"]);
  });

  await test.step("the phone's date is a year ahead for a day: new rates still arrive afterwards", async () => {
    await phone.setClock(365 * 86_400_000);
    await expect.poll(rupees).toEqual(["2026-12-15: 80", "2027-12-20: 85"]);
    await phone.setClock(90 * 86_400_000);
    await expect.poll(rupees).toEqual(["2026-12-15: 80", "2027-03-20: 85", "2027-12-20: 85"]);
    // The date is right again: today's rates are asked for at once, and count from then on.
    world.services.rates = { USD: 1, INR: 90, EUR: 0.8, GBP: 0.5 };
    await phone.setClock(0);
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(90);
    world.services.rates = { USD: 1, INR: 100, EUR: 0.9, GBP: 0.5 };
    await world.days(90);
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(100);
    // Also those stored for that day while the date was wrong are replaced.
    expect(await rupees()).toEqual(["2026-12-15: 80", "2026-12-20: 90", "2027-03-20: 100", "2027-12-20: 85"]);
    // By hand too.
    world.services.rates = { USD: 1, INR: 110, EUR: 0.9, GBP: 0.5 };
    await app.press(phone, "Refresh rates");
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(110);
    const rows = ["2026-12-15: 80", "2026-12-20: 90", "2027-03-20: 110", "2027-12-20: 85"];
    expect(await rupees()).toEqual(rows);
    // The date is three months behind for a while: the new rates count, and nothing stored changes.
    world.services.rates = { USD: 1, INR: 120, EUR: 0.9, GBP: 0.5 };
    await phone.setClock(-90 * 86_400_000);
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(120);
    expect(await rupees()).toEqual(rows);
    // On a day without a row either: the service made its rates after what this phone takes for now.
    await phone.setClock(-30 * 86_400_000);
    await app.go(phone, "Settings");
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(120);
    expect(await rupees()).toEqual(rows);
    // It is put right with the app open: back in the app, the rates stored for today count again.
    await phone.page.context().clock.setSystemTime(world.now());
    await phone.comesBack();
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(110);
    await phone.setClock(0);
    await expect.poll(() => app.shownRate(phone, "INR")).toBe(120);
    expect(await rupees()).toEqual(rows.map((r) => r.replace("110", "120")));
  });

  await test.step("without a connection the last good rates count, not those of next year", async () => {
    await phone.offline(true);
    await phone.reopen();
    expect(await app.shownRate(phone, "INR")).toBe(120);
    await phone.offline(false);
  });

  await test.step("an answer without the euro and with a rupee rate that can't be right", async () => {
    await world.days(1);
    await app.refreshRates(phone);
    expect(await app.shownRate(phone, "INR")).toBe(120);
    world.services.rates = { USD: 1, INR: 0.0103 };
    await app.refreshRates(phone);
    const [rupee, euro] = [await app.shownRate(phone, "INR"), await app.shownRate(phone, "EUR")];
    expect([rupee, euro], "the last ones known").toEqual([120, 0.9]);
  });
  const book: Book = { balances: { "City Bank": 7_980 }, entries: { Tea: 20 } };

  await test.step("the kept rates count, with the day they are from, until a good answer or the person says otherwise", async () => {
    // The app is closed and opened in between, and has a new page then.
    const kept = () => phone.page.getByRole("main").getByRole("group", { name: "Rates that weren't updated" });
    const use = () => app.button(kept(), /^Use /);
    const note = () => phone.page.getByRole("main").getByText(/^The exchange rate for INR couldn't be updated/);
    await expect(kept()).toContainText("INR: 120 per USD, from Mar 21, 2027. The online service now says 0.0103.");
    await expect(kept()).toContainText("EUR: 0.9 per USD, from Mar 21, 2027. The service's last answer had no usable rate for it.");
    await expect(use(), "only the rupee has another rate to use").toHaveCount(1);
    // 7,980 rupees at 120 for a dollar.
    await safe({ ...book, netWorth: { Asha: 66.5 } }, phone);
    // The next day the answer is as bad. The day's row gets neither of the two, so that nothing stored says
    // that the rates are of that day.
    await world.days(1);
    await expect.poll(rupees).toContain("2027-03-22: undefined");
    expect(await rupees()).toContain("2027-03-21: 120");
    await safe({ ...book, netWorth: { Asha: 66.5 } }, phone);
    await expect(note(), "said where the total is, and not of the euro, which nothing here is in").toBeVisible();
    // With only the monthly chart open. The tea is of a day that is over, which has a rate of its own.
    await app.press(phone, app.NET_WORTH);
    await app.press(phone, /^Monthly income vs expense/);
    await expect(phone.page.getByRole("main").getByText("Tap a month for the figures")).toBeVisible();
    await expect(note()).toBeHidden();
    await app.addEntry(phone, { amount: "12", account: "City Bank", note: "Coffee" });
    await app.go(phone, "Dashboard");
    await expect(note(), "one of today goes by the older rate").toBeVisible();
    await app.press(phone, /^Monthly income vs expense/);
    await expect(note(), "with no amount on the screen").toBeHidden();
    await app.press(phone, /^Spending & income by category/);
    await expect(note(), "in the categories of this year too").toBeVisible();
    await app.deleteEntry(phone, "Coffee");
    await app.go(phone, "Dashboard");
    await expect(phone.page.getByRole("main").getByText(/^Expenses/)).toBeVisible();
    await expect(note()).toBeHidden();
    await app.press(phone, /^Spending & income by category/);
    await app.press(phone, app.NET_WORTH);
    await expect(note()).toBeVisible();
    await app.press(phone, "See exchange rates");
    // Loaded again, the app no longer knows what it refused, but still from when the rates are.
    await expect(kept()).toContainText("INR: 120 per USD, from Mar 21, 2027. The service's last answer had no usable rate for it.");
    await expect(kept()).toContainText("EUR: 0.9 per USD, from Mar 21, 2027.");
    await expect(use()).toHaveCount(0);
    // The form for an entry says so too, and doesn't call it the live rate.
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "2", account: "City Bank", paidIn: "USD" });
    await expect(app.dialog(phone).getByText(/^From the app's rate of Mar 21, 2027\./)).toBeVisible();
    await app.finish(phone, "Cancel");
    await app.refreshRates(phone);
    await expect(use(), "asked again, it can be used").toHaveCount(1);
    // With all of it in rupees no total uses a rate, so there is nothing to say where the totals are.
    const show = (currency: string) => phone.page.getByRole("main").getByRole("combobox").first().selectOption(currency);
    await show("INR");
    await app.go(phone, "Dashboard");
    await expect(phone.page.getByRole("main")).toContainText("₹7,980");
    await expect(note()).toHaveCount(0);
    await app.go(phone, "Settings");
    await show("USD");
    await app.go(phone, "Dashboard");
    await expect(note()).toBeVisible();

    // A good answer, with all of them: 7,980 / 125 = 63.84.
    world.services.rates = { USD: 1, INR: 125, EUR: 0.9, GBP: 0.5 };
    await app.refreshRates(phone);
    await expect(kept()).toHaveCount(0);
    expect(await app.shownRate(phone, "INR")).toBe(125);
    await safe({ ...book, netWorth: { Asha: 63.84 } }, phone);
    await expect(note()).toHaveCount(0);

    // The country takes two zeros off its money: 1.25 for a dollar. 7,980 / 1.25 = 6,384.
    world.services.rates = { USD: 1, INR: 1.25, EUR: 0.9, GBP: 0.5 };
    await app.refreshRates(phone);
    expect(await app.shownRate(phone, "INR")).toBe(125);
    // Another tab gets a good answer meanwhile. This one still offers the rate it refused, and the tap
    // doesn't go over the good one: it shows it, and says so.
    await expect(use()).toHaveCount(1);
    const other = await phone.anotherTab();
    world.services.rates = { USD: 1, INR: 124, EUR: 0.9, GBP: 0.5 };
    await app.refreshRates(other);
    await other.page.close();
    await use().click();
    await expect(phone.page.getByRole("main")).toContainText("Nothing was changed, as there are newer exchange rates than the screen showed.");
    await expect(kept()).toHaveCount(0);
    expect(await app.shownRate(phone, "INR")).toBe(124);
    expect(await rupees()).toContain("2027-03-22: 124");
    world.services.rates = { USD: 1, INR: 1.25, EUR: 0.9, GBP: 0.5 };
    await app.refreshRates(phone);
    await use().click();
    await expect(kept()).toHaveCount(0);
    expect(await app.shownRate(phone, "INR")).toBe(1.25);
    expect(await rupees()).toContain("2027-03-22: 1.25");
    expect(await rupees(), "the day before keeps its own").toContain("2027-03-21: 120");
    await safe({ ...book, netWorth: { Asha: 6_384 } }, phone);
    await app.refreshRates(phone);
    expect(await app.shownRate(phone, "INR"), "from now on it is the one to compare with").toBe(1.25);
    await expect(kept()).toHaveCount(0);
  });
  await safe(book, phone);

  await test.step("the phone is full: the entry isn't saved, that is said, and it goes in once there is room", async () => {
    await phone.fillUp();
    await safe(book, phone);
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "45", account: "City Bank", note: "Taxi" });
    await app.button(app.dialog(phone), "Save").click();
    await expect(app.dialog(phone).getByText(/^Not saved/)).toBeVisible();
    expect(Object.values((await phone.stored()).transactions).map((t) => t.note)).not.toContain("Taxi");
    await phone.makeRoom();
    await app.finish(phone, "Save");
    book.entries.Taxi = 45;
    book.balances["City Bank"] -= 45;
    await safe(book, phone);
  });

  await test.step("the browser's data is cleared while the app is open: it says so on every screen, and a backup of this page brings all back", async () => {
    phone.mayComplain(/The database connection is closing/);
    const notice = phone.page.getByRole("banner").getByRole("alert");
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "30", account: "City Bank", note: "Bus" });
    await phone.clearSiteData();
    await expect(notice).toContainText("Your browser removed the app's data. This page still has it. Download a backup first, then reload the page.");
    await app.button(app.dialog(phone), "Save").click();
    await expect(app.dialog(phone).getByText(/^Not saved: Your browser removed the app's data\..*download a backup before you reload/)).toBeVisible();
    await app.button(app.dialog(phone), "Cancel").click();
    for (const tab of ["Dashboard", "Investments", "Manage", "Settings"] as const) {
      await app.go(phone, tab);
      await expect(notice).toBeVisible();
    }
    const asked = phone.page.waitForEvent("dialog");
    await phone.page.evaluate(() => setTimeout(() => location.reload()));
    expect((await asked).type(), "the browser asks before the last copy goes").toBe("beforeunload");
    await (await asked).dismiss();
    await expect(notice).toBeVisible();
    // On a laptop, and with a double press on the edge of the button: Reload comes up there.
    const window = phone.page.viewportSize()!;
    await phone.page.setViewportSize({ width: 1280, height: 720 });
    const at = (await app.button(notice, "Download backup").boundingBox())!;
    const press = () => phone.page.mouse.click(at.x + at.width - 4, at.y + at.height / 2);
    const download = phone.page.waitForEvent("download");
    await phone.frozen(async () => {
      await press();
      await app.button(notice, "Reload").waitFor();
      await phone.pass(900); // as slow as a double press can be
      await press();
    });
    await expect(app.button(notice, "Reload"), "the page is still there").toBeEnabled();
    await phone.page.setViewportSize(window);
    const rescued = readFileSync(await (await download).path());
    await expect(notice).toContainText("Backup downloaded. Check that you have the file, then reload the app. If your data isn't there then, open the file in Settings with “Restore from file”.");
    // The other button for it makes the same file.
    await app.go(phone, "Settings");
    const main = phone.page.getByRole("main");
    await expect(main, "the import history").toContainText("Your browser removed the app's data. There is nothing to show here until it is back");
    await expect(main.getByText("Loading\u2026")).toHaveCount(0);
    const again = phone.page.waitForEvent("download");
    await app.button(main, "Download backup").click();
    expect(readFileSync(await (await again).path()).equals(rescued)).toBe(true);
    let questions = 0;
    const count = (d: Dialog): void => (questions++, void d.accept());
    phone.page.on("dialog", count);
    await app.button(notice, "Reload").click();
    await app.press(phone, "Go to Settings"); // an app that starts empty says where the data can come from
    phone.page.off("dialog", count);
    expect(questions, "there is a file now, so the browser doesn't ask").toBe(0);
    await app.openBackup(phone, rescued);
    await app.restore(phone);
    await safe(book, phone);
    await expect(notice).toHaveCount(0);
  });

  let sealed: Buffer;
  await test.step("…and on a device that has let go of its password: asked for, and the backup is sealed with it", async () => {
    await app.protect(phone);
    await app.lock(phone);
    await phone.clearSiteData();
    const notice = phone.page.getByRole("banner").getByRole("alert");
    await app.button(notice, "Download backup").click();
    await app.dialog(phone).getByLabel("Password").fill(app.PASSWORD);
    const download = phone.page.waitForEvent("download");
    await app.finish(phone, "Download backup");
    sealed = readFileSync(await (await download).path());
    expect(sealed.includes("Asha")).toBe(false);
    await app.button(notice, "Reload").click();
    await app.openBackup(phone, sealed);
    await app.unlockBackup(phone, app.PASSWORD);
    await app.restore(phone);
    await safe(book, phone);

    // The same file once more, with an entry here that it doesn't have, and a double tap.
    await app.addEntry(phone, { amount: "15", account: "City Bank", note: "Tea" });
    await app.lock(phone);
    await app.openBackup(phone, sealed);
    await app.field(phone, "Backup passphrase").fill(app.PASSWORD);
    const { x, y, width, height } = (await app.button(app.dialog(phone), "Decrypt & restore").boundingBox())!;
    const tap = () => phone.page.touchscreen.tap(x + width / 2, y + height / 2);
    const replace = app.button(app.dialog(phone), "Replace with this backup");
    await phone.frozen(async () => {
      await tap();
      await replace.waitFor();
      await phone.pass(900); // as slow as a double tap can be
      await tap();
    });
    // The question is still there: nobody has read it, and that entry would be gone.
    await expect(replace).toBeEnabled();
    expect(Object.values((await phone.stored()).transactions).map((t) => t.amount)).toContain(15);
    await app.button(app.dialog(phone), "Not now").click();
  });

  await test.step("the browser loses its databases: said on every screen until the data is back, or the person starts new", async () => {
    const main = () => phone.page.getByRole("main"); // the app is closed in between
    const lost = () => main().getByRole("heading", { name: "This browser lost the app's data" });
    await phone.loseDatabases();
    for (const tab of ["Transactions", "Investments", "Manage", "Dashboard"] as const) {
      await app.go(phone, tab);
      await expect(lost()).toBeVisible();
    }
    await expect(phone.page.getByRole("button", { name: /password/i }), "a new password isn't what helps now").toHaveCount(0);
    await phone.reopen();
    await expect(lost(), "the app has made a new database by now").toBeVisible();
    // With the keyboard: Shift+Tab from the button after it.
    const restore = app.button(main(), "Restore from file");
    const ring = () => main().getByText("Restore from file", { exact: true }).evaluate((el) => getComputedStyle(el).outlineStyle);
    const chooser = phone.page.waitForEvent("filechooser"); // it takes a moment to listen, and Enter is quick
    await app.button(main(), "Connect Google Drive").focus();
    expect(await ring()).toBe("none");
    await phone.page.keyboard.press("Shift+Tab");
    await expect(restore).toBeFocused();
    expect(await ring(), "it shows where the keyboard is").toBe("solid");
    await phone.page.keyboard.press("Enter");
    await (await chooser).setFiles({ name: "portfolio.pfdb", mimeType: "application/octet-stream", buffer: sealed });
    await app.unlockBackup(phone, app.PASSWORD);
    await app.dialog(phone).getByRole("heading", { name: "Restore this backup?" }).waitFor();
    await app.close(phone);
    await expect(app.button(main(), "Restore from file"), "the keyboard goes on from there").toBeFocused();
    await expect(main(), "Settings says it as well").toContainText("This browser lost the app's data");
    await expect(app.button(main(), "Download backup"), "there is nothing to back up").toHaveAttribute("data-variant", "ghost");
    await app.openBackup(phone, sealed);
    await app.unlockBackup(phone, app.PASSWORD);
    await app.restore(phone);
    await safe(book, phone);
    await expect(main()).not.toContainText("lost the app's data");
    await phone.reopen();
    await safe(book, phone);

    await phone.loseDatabases();
    const other = await phone.anotherTab();
    await other.page.getByRole("heading", { name: "This browser lost the app's data" }).waitFor();
    await app.press(phone, "Start new");
    await expect(app.button(main(), "Add an account")).toBeVisible();
    await expect(phone.page.getByRole("heading", { name: "Portfolio", exact: true }), "the keyboard starts from the top").toBeFocused();
    await expect(app.button(other.page, "Add an account"), "in every tab").toBeVisible();
    await phone.reopen();
    await expect(app.button(main(), "Add an account")).toBeVisible();
    await expect(lost()).toHaveCount(0);
  });
});
