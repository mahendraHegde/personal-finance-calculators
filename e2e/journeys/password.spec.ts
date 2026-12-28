// The password of the shared folder: changed, locked away, mistyped and forgotten. Whatever
// happens to it, each device keeps its own data, and in the end all of them hold the same.

import { expect, test } from "../support/test";
import * as app from "../support/screens";
import { type Book, safe } from "../support/safety";
import * as sync from "../support/sync";

const SECOND = "purple monkey dishwasher";
const THIRD = "seven sleepy tigers";
const REFUSED = /^Incorrect password\./;

test("a password that is changed, locked, mistyped and forgotten", async ({ world }) => {
  const [phone, laptop, tablet] = await Promise.all([world.device("phone"), world.device("laptop"), world.device("tablet")]);
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "5000" });
  await app.addEntry(phone, { amount: "100", account: "City Bank", note: "Lunch" });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  const book: Book = { balances: { "City Bank": 4_900 }, entries: { Lunch: 100 } };
  await safe(book, phone, laptop);

  await test.step("the phone changes it: the laptop, still open, goes on as before", async () => {
    await app.newPassword(phone, "change", SECOND);
    await app.addEntry(laptop, { amount: "50", account: "City Bank", note: "Bus" });
    await sync.send(world, laptop);
    await sync.load(world, phone);
  });
  book.entries.Bus = 50;
  book.balances["City Bank"] = 4_850;
  await safe(book, phone, laptop);

  await test.step("the laptop is locked: a wrong password and the old one are refused, and it still works", async () => {
    await app.lock(laptop);
    for (const wrong of ["not this one", app.PASSWORD]) {
      await app.unlock(laptop, wrong);
      await expect(laptop.page.getByText(REFUSED)).toBeVisible();
      await laptop.reload();
    }
    await app.addEntry(laptop, { amount: "30", account: "City Bank", note: "Tea" });
    await safe({ balances: { "City Bank": 4_820 }, entries: { ...book.entries, Tea: 30 } }, laptop);
    await app.unlock(laptop, SECOND);
    await app.unlocked(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  book.entries.Tea = 30;
  book.balances["City Bank"] = 4_820;

  await test.step("a new device can't join with the old password, and can with the new one", async () => {
    await app.connectDrive(tablet);
    await app.enterFolderPassword(tablet, app.PASSWORD);
    await expect(tablet.page.getByText(REFUSED)).toBeVisible();
    await app.enterFolderPassword(tablet, SECOND);
    await sync.sent(world, tablet);
  });
  await safe(book, phone, laptop, tablet);

  await test.step("all three are locked, nobody remembers it, and two have something of their own", async () => {
    for (const d of [phone, laptop, tablet]) await app.lock(d);
    await app.addEntry(phone, { amount: "20", account: "City Bank", note: "Paper" });
    await app.addEntry(laptop, { amount: "400", account: "City Bank", note: "Shoes" });
    await app.newPassword(laptop, "reset", THIRD);
    await sync.sent(world, laptop);
  });
  await safe({ balances: { "City Bank": 4_420 }, entries: { ...book.entries, Shoes: 400 } }, laptop);
  await safe({ balances: { "City Bank": 4_800 }, entries: { ...book.entries, Paper: 20 } }, phone);

  await test.step("the others come back with the new password, and nothing they had is lost", async () => {
    await phone.reload();
    await app.enterFolderPassword(phone, SECOND);
    await expect(phone.page.getByText(REFUSED)).toBeVisible();
    await app.enterFolderPassword(phone, THIRD);
    await app.unlocked(phone);
    await sync.startMerge(phone);
    await sync.finishMerge(phone);
    await sync.sent(world, phone);
    await sync.load(world, laptop);
    await tablet.reload();
    await app.enterFolderPassword(tablet, THIRD);
    await sync.takeIn(world, tablet);
  });
  Object.assign(book.entries, { Paper: 20, Shoes: 400 });
  book.balances["City Bank"] = 4_400;
  await safe(book, phone, laptop, tablet);
});
