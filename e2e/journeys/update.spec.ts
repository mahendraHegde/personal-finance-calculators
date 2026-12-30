// The app itself is updated: from the release before this one, on a device with everything in it,
// while a form is open, and while the website is having trouble. No record and no figure changes
// that the release doesn't say it changes (docs/MIGRATION_HISTORY.md).

import { expect, test } from "../support/test";
import type { Device, Stored } from "../support/devices";
import * as rec from "../support/recurring";
import * as app from "../support/screens";
import { type Book, safe } from "../support/safety";
import * as sync from "../support/sync";

/** Everything stored, less the settings the app keeps for itself (versions, times of last looks). */
const records = ({ people, accounts, categories, transactions, recurring, holdings, holdingEvents, importBatches }: Stored): Omit<Stored, "settings"> => ({
  people,
  accounts,
  categories,
  transactions,
  recurring,
  holdings,
  holdingEvents,
  importBatches,
});

test("a phone with everything in it gets the new release", async ({ world }) => {
  const phone = await world.device("phone", "previous");
  await app.addPerson(phone, "Asha");
  await app.addCategory(phone, "Groceries");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "200000" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "300" });
  await app.addAccount(phone, { name: "Red Card", type: "credit card", currency: "INR", autoPay: { from: "City Bank", closes: "20", paid: "5" } });
  await app.addEntry(phone, { amount: "700", account: "City Bank", category: "Groceries", note: "Market" });
  await app.addEntry(phone, { type: "Income", amount: "50000", account: "City Bank", note: "Salary" });
  await app.addEntry(phone, { amount: "900", account: "Red Card", note: "Shoes" });
  await app.addDeposit(phone, { name: "Year deposit", currency: "INR", amount: "100000", date: "15/12/2025", rate: "7", maturity: "15/12/2027" });
  await app.addHolding(phone, { name: "Flat", currency: "INR", kind: "Real estate", paysOut: true, cost: "60000", since: "01/12/2026", value: "65000" });
  await sync.shareFrom(world, phone);
  // A year at 7% simple: 107,000.
  const book: Book = {
    balances: { "City Bank": 249_300, "Dollar Bank": 300, "Red Card": -900 },
    entries: { Market: 700, Salary: 50_000, Shoes: 900 },
    investments: { "Year deposit": 107_000, Flat: 65_000 },
  };
  await safe(book, phone);
  const laptop = await world.device("laptop", "previous");
  await sync.join(world, laptop);
  const before = records(await phone.stored());
  // The browser has one list of caches for all apps on this website (BUG-199).
  await phone.page.evaluate(async () => (await caches.open("other-app")).put("/other-app/", new Response("its page")));

  await test.step("the release comes out while a form is half filled in: it waits for the person", async () => {
    await app.go(phone, "Transactions");
    await app.press(phone, "+ Add");
    await app.fillEntry(phone, { amount: "40", account: "City Bank", note: "Tea" });
    phone.publish("current");
    await world.minutes(11);
    await phone.comesBack();
    await expect(phone.page.getByText(/^Version .* of the app is ready/)).toBeVisible();
    await app.finish(phone, "Save");
    // Releases before 1.2.0 closed the form a moment before the entry was stored (BUG-33).
    await expect.poll(async () => Object.values((await phone.stored()).transactions).map((t) => t.note)).toContain("Tea");
    await app.press(phone, "Reload");
    await app.go(phone, "Settings");
    await expect(phone.page.getByText(/^Version .* of the app is ready/)).toBeHidden();
    const neighbour = await phone.page.evaluate(async () => (await (await caches.open("other-app")).match("/other-app/"))?.text());
    expect(neighbour, "what another app on this website has kept").toBe("its page");
    await expect(phone.page.locator('meta[http-equiv="Content-Security-Policy"]'), "the build's policy (BUG-198)").toHaveCount(1);
  });
  book.entries.Tea = 40;
  book.balances["City Bank"] = 249_260;
  await safe(book, phone);

  await test.step("every other record is as the release before left it, also after opening it again", async () => {
    await phone.reopen();
    const after = records(await phone.stored());
    for (const [id, t] of Object.entries(after.transactions)) if (t.note === "Tea") delete after.transactions[id];
    expect(after).toEqual(before);
  });

  await test.step("it goes on syncing, and opens without a connection", async () => {
    await sync.sent(world, phone);
    await phone.offline(true);
    await phone.reopen();
    await safe(book, phone);
    await phone.offline(false);
  });

  // For BUG-185 the first tab has to be 1.3.0, whose copy for the undo knows no rules. From 1.4.0 on that is only in
  // tests/recurring-sync.test.ts, and this step is about two releases in one browser.
  await test.step("the laptop has it in a second tab only: the first one combines, and Undo merge in the second keeps the recurring expense", async () => {
    await sync.load(world, laptop);
    // It comes while nothing is loading. A page that is loaded in that moment can hang (BUG-196).
    laptop.publish("current");
    await world.minutes(11);
    await laptop.comesBack();
    await expect(laptop.page.getByText(/^Version .* of the app is ready/)).toBeVisible();
    const second = await laptop.anotherTab();
    await laptop.offline(true);
    await rec.addRule(second, { name: "Netflix", amount: "649", every: "Every month", first: "05/12/2026", account: "City Bank" });
    await app.addEntry(phone, { amount: "60", account: "City Bank", note: "Coffee" });
    await sync.send(world, phone);
    await laptop.offline(false);
    const code = (d: app.Screen): Promise<string | null> => d.page.locator("script[src]").first().getAttribute("src");
    expect(await code(laptop), "the first tab still has the release before").not.toBe(await code(second));
    await app.go(laptop, "Settings");
    await app.press(laptop, "Pull latest");
    await sync.combineBoth(laptop);
    await sync.finishMerge(laptop);
    await laptop.page.close();
    await laptop.reload();
    // With a connection the app asks about the phone's file when it is loaded again, over what `safe` looks at.
    await laptop.offline(true);
    await sync.undoMerge(laptop);
  });
  const recurring = { Netflix: { "2026-12-05": 649 } };
  await safe({ ...book, balances: { ...book.balances, "City Bank": 249_260 - 649 }, recurring }, laptop);
  await laptop.offline(false);
  await sync.startMerge(laptop);
  await sync.finishMerge(laptop);
  await sync.sent(world, laptop);
  await sync.load(world, phone);
  book.entries.Coffee = 60;
  book.balances["City Bank"] = 249_260 - 649 - 60;
  await safe({ ...book, recurring }, phone, laptop);
});

/** The version the app shows, in Settings. */
async function version(phone: Device): Promise<string> {
  await app.go(phone, "Settings");
  return (await phone.page.getByText(/^v[\d.]+, built /).innerText()).split(",")[0];
}

/** Wait until the worker of the build a device was given last serves its page. */
const workerIsNew = (phone: Device, was: string): Promise<void> =>
  expect.poll(() => phone.servedBy()).not.toBe(was);

for (const trouble of ["down", "half", "cut", "stuck", "untyped", "source"] as const) {
  test(`the website is ${trouble} while a release goes out`, async ({ world }) => {
    const phone = await world.device("phone");
    phone.mayComplain(/the server responded with a status of (404|503)/);
    await app.addPerson(phone, "Asha");
    await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "500" });
    const book: Book = { balances: { "City Bank": 500 }, entries: {} };
    await safe(book, phone);
    const [before, worker] = [await version(phone), await phone.servedBy()];
    const opens = (): Promise<void> => expect(app.button(phone.page, "Dashboard")).toBeVisible();

    phone.publish("next");
    phone.siteIs(trouble);
    await phone.page.reload();
    // The app opens from its own copy meanwhile.
    await opens();
    expect(await version(phone)).toBe(before);
    // Of all of the new release only its worker came, and that must not spoil the copy either.
    if (trouble !== "down" && trouble !== "stuck") await workerIsNew(phone, worker);
    await test.step("without a connection it opens as the release before", async () => {
      await phone.offline(true);
      // Closed and opened, not reloaded: the browser still has the new page and gives it to the worker.
      await phone.reopen();
      expect(await version(phone)).toBe(before);
      // A reload asks the website again, as does an opening more than ten minutes later.
      await phone.reload();
      expect(await version(phone)).toBe(before);
      await safe(book, phone);
    });
    await test.step("the website is well again: the new release, and offline too", async () => {
      phone.siteIs("well");
      await phone.offline(false);
      await phone.page.reload();
      await opens();
      const now = await version(phone);
      expect(now).not.toBe(before);
      await workerIsNew(phone, worker);
      await phone.offline(true);
      await phone.reopen();
      expect(await version(phone)).toBe(now);
      await safe(book, phone);
    });
  });
}

test("a phone whose worker of the release before kept a page without its scripts", async ({ world }) => {
  const phone = await world.device("phone", "previous");
  phone.mayComplain(/the server responded with a status of 404/);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "500" });
  const book: Book = { balances: { "City Bank": 500 }, entries: {} };
  await safe(book, phone);
  const worker = await phone.servedBy();
  phone.publish("current");
  phone.siteIs("half");
  await phone.page.reload();
  await workerIsNew(phone, worker);
  // The older worker replaced its copy before this release's took over: that can't be undone. But
  // the app opens as soon as the website is well, not one opening later.
  phone.siteIs("well");
  await phone.page.reload();
  await expect(app.button(phone.page, "Dashboard")).toBeVisible();
  await phone.offline(true);
  await phone.reopen();
  await safe(book, phone);
});
