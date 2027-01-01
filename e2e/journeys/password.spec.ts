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
  await sync.shareFrom(world, phone);
  const early = await app.downloadBackup(phone);
  await app.addEntry(phone, { amount: "100", account: "City Bank", note: "Lunch" });
  await sync.sent(world, phone);
  await sync.join(world, laptop);
  const book: Book = { balances: { "City Bank": 4_900 }, entries: { Lunch: 100 } };
  await safe(book, phone, laptop);

  const late: Buffer[] = [];
  await test.step("the phone changes it: the laptop, still open, goes on as before", async () => {
    const tab = await phone.anotherTab();
    await app.setPassword(phone, "change", SECOND);
    late.push(await app.savedBy(phone, () => app.finish(phone, "Download backup")));
    // The tab was open before, and nobody told it: it asks for the new password, once.
    await app.go(tab, "Settings");
    await app.press(tab, "Download backup");
    const question = app.dialog(tab);
    await expect(question.getByText(/^This device's password was changed after this tab last used it/)).toBeVisible();
    await app.field(tab, "Password").fill(app.PASSWORD);
    await app.button(question, "Download backup").click();
    await expect(question.getByText(REFUSED)).toBeVisible();
    await app.field(tab, "Password").fill(SECOND);
    late.push(await app.savedBy(tab, () => app.finish(tab, "Download backup")));
    late.push(await app.downloadBackup(tab));
    await tab.page.close();
    await app.addEntry(laptop, { amount: "50", account: "City Bank", note: "Bus" });
    await sync.send(world, laptop);
    await sync.load(world, phone);
  });
  book.entries.Bus = 50;
  book.balances["City Bank"] = 4_850;
  await safe(book, phone, laptop);

  await test.step("a backup opens on a new device with the password of its day, and with no other", async () => {
    const [atFirst, atLast] = [{ balances: { "City Bank": 5_000 }, entries: {} }, { balances: { "City Bank": 4_900 }, entries: { Lunch: 100 } }];
    for (const [name, file, right, wrong, holds] of [
      ["from before the change", early, app.PASSWORD, SECOND, atFirst],
      ["offered after the change", late[0], SECOND, app.PASSWORD, atLast],
      ["of the phone's other tab", late[1], SECOND, app.PASSWORD, atLast],
      ["of that tab, not asked again", late[2], SECOND, app.PASSWORD, atLast],
    ] as const) {
      const fresh = await world.device(name);
      await app.openBackup(fresh, file);
      await app.unlockBackup(fresh, wrong);
      await expect(app.dialog(fresh).getByText(/^The password doesn't open this backup.* the password in use when it was downloaded/), name).toBeVisible();
      await app.unlockBackup(fresh, right);
      await app.restore(fresh);
      await safe(holds, fresh);
    }
  });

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

  await test.step("a backup is offered for a password that another tab takes off meanwhile: no file, and the dialog says why", async () => {
    world.google.drive.folder("folder-2", "Club money", world.owner);
    const club = await world.device("club");
    world.atGoogle(club).folder = "folder-2";
    await app.addPerson(club, "Ravi");
    await app.protect(club, "their own words");
    await app.connectDrive(club);
    await world.seconds(10);
    await expect.poll(() => world.google.drive.files("folder-2", "portfolio").length).toBe(1);

    const files: string[] = [];
    phone.page.on("download", (file) => files.push(file.suggestedFilename()));
    const tab = await phone.anotherTab();
    const offer = app.dialog(phone);
    const refused = async (): Promise<void> => {
      await app.button(offer, "Download backup").click();
      await expect(offer.getByText(/^The password you just set isn't in use on this device any more/)).toBeVisible();
      await expect(offer.getByText("It opens with the new password")).toBeHidden();
      await expect(app.button(offer, "Download backup")).toBeHidden();
    };
    await app.setPassword(phone, "change", SECOND);
    await app.newPassword(tab, "change", "one more password");
    await refused();
    await app.close(phone);

    await app.setPassword(phone, "change", SECOND);
    world.atGoogle(phone).folder = "folder-2";
    await app.press(tab, "Re-pick folder");
    await app.setting(tab, "Choose a password").waitFor();
    await refused();
    // The card behind it has changed as well, and the dialog is still there.
    await expect(app.setting(phone, "Choose a password")).toBeVisible();
    await app.close(phone);
    expect(files, "nothing was saved").toEqual([]);
    await tab.page.close();
  });
  await safe(book, phone);
});

test("a password that is changed in one tab while another one is locked, with no Drive folder", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "5000" });
  const book: Book = { balances: { "City Bank": 5_000 }, entries: {} };

  await test.step("both tabs set a first password: the second is told, and goes on with the first", async () => {
    const tab = await phone.anotherTab();
    await app.protect(phone, SECOND);
    await app.go(tab, "Settings");
    await app.setting(tab, "Choose a password").fill(THIRD);
    await app.press(tab, "Turn on protection");
    await expect(tab.page.getByText(/^That password wasn't taken\. This browser already has another one/)).toBeVisible();
    await app.unlocked(tab);
    await app.lock(tab);
    await expect(tab.page.getByText(/^That password wasn't taken/)).toBeHidden();
    await expect(app.setting(tab, "Password")).toHaveValue("");
    await app.unlock(tab, SECOND);
    await app.unlocked(tab);
    await tab.page.close();
  });
  await safe(book, phone);

  await test.step("one is locked, and the other changes it: the locked one takes the new password and not the old", async () => {
    const tab = await phone.anotherTab();
    await app.lock(tab);
    await app.newPassword(phone, "change", THIRD);
    await app.unlock(tab, SECOND);
    await expect(tab.page.getByText(REFUSED)).toBeVisible();
    await app.unlock(tab, THIRD);
    await app.unlocked(tab);
    await tab.page.close();
  });

  await test.step("the new one is still the one after a restart, and opens the next backup", async () => {
    await app.lock(phone);
    await phone.reload();
    await app.unlock(phone, SECOND);
    await expect(phone.page.getByText(REFUSED)).toBeVisible();
    await app.unlock(phone, THIRD);
    await app.unlocked(phone);
    const file = await app.downloadBackup(phone);
    const fresh = await world.device("new phone");
    await app.openBackup(fresh, file);
    await app.unlockBackup(fresh, THIRD);
    await app.restore(fresh);
    await safe(book, phone, fresh);
  });
});
