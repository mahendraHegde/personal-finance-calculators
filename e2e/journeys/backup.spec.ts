// Backup files: made with and without a password, damaged, foreign and newer, and restored on this
// device, on an empty one and by the release before this one. What is restored is what the file
// holds, and a file that is refused changes nothing.

import { expect, test } from "../support/test";
import type { Stored } from "../support/devices";
import * as rec from "../support/recurring";
import * as app from "../support/screens";
import { type Book, records, safe, untilFixed } from "../support/safety";

// Signs that a file can garble on its way.
const MARKET = 'Caf\u00E9 \u2615 "for two", 50\\50 \u20B9';

/** A protected file with one sign of its secret part changed. */
function oneSignChanged(file: Buffer): Buffer {
  const parts = JSON.parse(file.toString()) as { ciphertext: string };
  const at = parts.ciphertext.length >> 1;
  const other = parts.ciphertext[at] === "A" ? "B" : "A";
  return Buffer.from(JSON.stringify({ ...parts, ciphertext: parts.ciphertext.slice(0, at) + other + parts.ciphertext.slice(at + 1) }));
}

/** Every record in `now` is as in `was`, but for a later time that a restore gave it, so that a merge with
 *  another device doesn't take the restore back (BUG-155). Returns the ones that have such a time. */
function givenNewTimes(now: Stored, was: Stored): string[] {
  const then = structuredClone(records(was));
  const given: string[] = [];
  for (const [kind, rows] of Object.entries(then)) {
    const time = kind === "transactions" ? "updatedAt" : "editedAt";
    for (const [id, r] of Object.entries(rows)) {
      const t = now[kind][id]?.[time];
      if (t === undefined || String(t) <= String(r[time] ?? "")) continue;
      given.push(String(r.note ?? r.name));
      r[time] = t;
    }
  }
  expect(records(now)).toEqual(then);
  return given.sort();
}

/** What the page says after a restore that leaves the device locked. */
const STILL_LOCKED = "The backup is restored. This device is still locked: unlock it with its own password.";

test("backups taken, refused and restored", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addCategory(phone, "Groceries");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "50000" });
  await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "200" });
  await app.addEntry(phone, { amount: "750.50", account: "City Bank", category: "Groceries", note: MARKET });
  await app.addDeposit(phone, { name: "Year deposit", currency: "INR", amount: "10000", date: "15/12/2026", rate: "7", maturity: "15/12/2027" });
  await app.addHolding(phone, { name: "World Fund", currency: "USD", kind: "Equity / ETF", units: "0.123456789", cost: "50", since: "01/12/2026", value: "61.73" });
  const investments = { "Year deposit": 10_000, "World Fund": 61.73 };
  const before: Book = { balances: { "City Bank": 49_249.5, "Dollar Bank": 200 }, entries: { [MARKET]: 750.5 }, investments };
  await safe(before, phone);
  const firstRecords = records(await phone.stored());
  const open = await app.downloadBackup(phone);

  await test.step("the data goes on changing, and a second backup is protected by a password", async () => {
    await app.deleteEntry(phone, MARKET);
    await app.addEntry(phone, { amount: "20", account: "Dollar Bank", note: "Book" });
    await app.protect(phone);
  });
  const after: Book = { balances: { "City Bank": 50_000, "Dollar Bank": 180 }, entries: { Book: 20 }, investments };
  await safe(after, phone);
  const locked = await app.downloadBackup(phone);
  const lastRecords = records(await phone.stored());

  await test.step("a protected file shows nothing of what is in it", () => {
    expect(open.toString()).toContain("Dollar Bank");
    for (const word of ["Dollar Bank", "Asha", "Book"]) expect(locked.toString("latin1")).not.toContain(word);
  });

  await test.step("files that can't be used are refused with a reason, and change nothing", async () => {
    const newer = Buffer.from(open.toString().replace(/"schemaVersion":\s*\d+/, '"schemaVersion":99'));
    expect(newer.equals(open)).toBe(false);
    const damaged = /damaged, or it isn't a backup from this app/;
    for (const [what, file, reason] of [
      ["cut off", open.subarray(0, open.length / 2), damaged],
      ["cut off, protected", locked.subarray(0, locked.length - 40), damaged],
      ["of another app", Buffer.from('{"notes":["milk"]}'), damaged],
      ["empty", Buffer.alloc(0), damaged],
      ["made by a newer version", newer, /newer version/],
    ] as const) {
      await phone.reload();
      await app.openBackup(phone, file);
      await expect(phone.page.getByText(reason).first(), what).toBeVisible();
    }
    // Its key can't tell this one from a file under another password, so the app asks for that first.
    await phone.reload();
    await app.openBackup(phone, oneSignChanged(locked));
    await app.unlockBackup(phone, app.PASSWORD);
    await expect(phone.page.getByText(/password is right, but the contents of this backup are damaged/).first()).toBeVisible();
    await phone.reload();
  });
  await safe(after, phone);

  await test.step("a field that a newer version added survives a change made here", async () => {
    const file = JSON.parse(open.toString()) as { data: { data: { categories: Record<string, unknown>[] } } };
    file.data.data.categories[0].addedLater = "keep me";
    await app.openBackup(phone, Buffer.from(JSON.stringify(file)));
    await app.restore(phone);
    const category = async (): Promise<unknown[]> => Object.values((await phone.stored()).categories).map((c) => [c.name, c.addedLater]);
    await expect.poll(category).toEqual([["Groceries", "keep me"]]);
    await app.renameCategory(phone, "Groceries", "Food");
    await expect.poll(async () => (await category()).join()).toMatch(/^Food,/);
    await untilFixed("BUG-149", async () => expect(await category()).toEqual([["Food", "keep me"]]));
    await safe(before, phone);
    await app.openBackup(phone, locked);
    await app.restore(phone);
  });

  await test.step("cards that an old version saved with a plain amount are asked about, and a double press answers nothing", async () => {
    await app.openBackup(phone, app.withOldCards(open, "Blue Card", "Gold Card", "Green Card", "Grey Card", "Red Card"));
    await app.restore(phone);
    await app.go(phone, "Manage");
    const check = app.button(phone.page.getByRole("main"), "Check Red Card");
    const question = app.dialog(phone).getByRole("heading", { name: "Red Card: do you owe this?" });
    await check.click();
    const { y } = await app.middle(app.button(app.dialog(phone), "Yes, I owe it"));
    await app.close(phone);
    await app.scrollTo(check, y);
    await app.pressSameSpot(phone, await app.middle(check), () => question.waitFor());
    const opening = async (): Promise<unknown> => (await phone.stored()).accounts["Red Card"].openingBalance;
    await expect(question, "it is still asked").toBeVisible();
    expect(await opening()).toBe(500);
    await app.finish(phone, "Yes, I owe it");
    await expect.poll(opening).toBe(-500);
    // The other answer waits as well, and then it can be given.
    await phone.frozen(async () => {
      await app.press(phone, "Check Grey Card");
      await expect(app.button(app.dialog(phone), "No, it's in my favour")).toBeDisabled();
    });
    await app.finish(phone, "No, it's in my favour");
    await expect(phone.page.getByRole("status").getByText("Grey Card stays as money in your favour")).toBeVisible();
    await app.openBackup(phone, locked);
    await app.restore(phone);
  });

  await test.step("the first backup brings the deleted entry back, and the second one the later state", async () => {
    await app.openBackup(phone, open);
    await app.restore(phone);
    await safe(before, phone);
    // All as it was when the file was made, but for the entry that was deleted since and the category
    // that was renamed.
    expect(givenNewTimes(await phone.stored(), firstRecords)).toEqual([MARKET, "Groceries"]);
    await app.openBackup(phone, locked);
    await app.restore(phone);
    await safe(after, phone);
  });

  await test.step("a new device starts from the protected one, and so does the release before", async () => {
    const [laptop, old] = await Promise.all([world.device("laptop"), world.device("old phone", "previous")]);
    for (const d of [laptop, old]) {
      await app.openBackup(d, locked);
      await app.unlockBackup(d, "not this one");
      await expect(d.page.getByText(/password doesn't open this backup|wrong pass|incorrect pass/i).first()).toBeVisible();
      await app.unlockBackup(d, app.PASSWORD);
      await app.restore(d);
      await app.unlocked(d);
      await expect(d.page.getByText(STILL_LOCKED), "it has a password now, and is open").toHaveCount(0);
    }
    await safe(after, laptop, old);
    expect(records(await laptop.stored()), "every record as it was when the file was made").toEqual(lastRecords);
    // And the other way round: a file made by that release.
    await app.addEntry(old, { amount: "5", account: "Dollar Bank", note: "Stamps" });
    await app.openBackup(phone, await app.downloadBackup(old));
    await app.restore(phone);
    const last: Book = { ...after, balances: { ...after.balances, "Dollar Bank": 175 }, entries: { ...after.entries, Stamps: 5 } };
    await safe(last, phone);
    await safe(last, old);
    // The phone restored this entry and this category before, and that still counts.
    expect(givenNewTimes(await phone.stored(), await old.stored())).toEqual(["Book", "Groceries"]);

    await test.step("a recurring expense goes with its payments, and the one that was deleted stays away", async () => {
      const without = await app.downloadBackup(phone);
      await rec.addRule(phone, { name: "Rent", amount: "8000", every: "Every month", first: "10/11/2026", account: "City Bank" });
      await rec.deletePayment(phone, "Rent", "Nov 10, 2026");
      const rent: Book = { ...last, balances: { ...last.balances, "City Bank": 50_000 - 8_000 }, recurring: { Rent: { "2026-12-10": 8_000 } } };
      await safe(rent, phone);
      const file = await app.downloadBackup(phone);
      await app.openBackup(phone, without);
      await app.restore(phone);
      await safe(last, phone);
      await app.openBackup(phone, file);
      await app.restore(phone);
      await safe(rent, phone);
      const tablet = await world.device("tablet");
      await app.openBackup(tablet, file);
      await app.unlockBackup(tablet, app.PASSWORD);
      await app.restore(tablet);
      await safe(rent, tablet);
      await app.openBackup(old, file); // it has the password from the one before
      await app.restore(old);
      await safe(rent, old);
    });
  });

  await test.step("a backup from before a change of password brings its data to the locked phone, and not its password", async () => {
    const now: Book = { balances: after.balances, entries: after.entries, investments };
    await app.newPassword(phone, "change", "other words of mine");
    await app.lock(phone);
    await app.openBackup(phone, locked);
    await expect(app.dialog(phone).getByText("The backup doesn't change this device's password.")).toBeVisible();
    await app.unlockBackup(phone, app.PASSWORD);
    await app.restore(phone);
    for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      // On a computer the header is higher. The page is scrolled to the message, so that none of it is under it.
      if (size.width > 390) {
        await phone.page.setViewportSize(size);
        await app.openBackup(phone, locked);
        await app.unlockBackup(phone, app.PASSWORD);
        await app.restore(phone);
      }
      const inFront = (): Promise<boolean> =>
        phone.page.getByText(STILL_LOCKED).evaluate((el) => {
          const { left, top, bottom } = el.getBoundingClientRect();
          return [top + 1, bottom - 1].every((y) => el.contains(document.elementFromPoint(left + 20, y)));
        });
      await expect.poll(inFront, `all of the message can be read at ${size.width} px`).toBe(true);
    }
    await phone.page.setViewportSize({ width: 390, height: 844 });
    for (const reload of [false, true]) {
      if (reload) {
        await app.lock(phone);
        await phone.reload();
      }
      await app.unlock(phone, app.PASSWORD);
      await expect(phone.page.getByText(/^Incorrect password\./)).toBeVisible();
      await app.unlock(phone, "other words of mine");
      await app.unlocked(phone);
      await expect(phone.page.getByText(STILL_LOCKED)).toHaveCount(0);
      await safe(now, phone);
    }
  });
});
