// Investments: what they are worth, and the money that moves between them and an account.

import * as app from "../support/screens";
import { type Book, safe, untilFixed } from "../support/safety";
import { expect, test } from "../support/test";

test("a fund and a coin: bought, sold and priced", async ({ world }) => {
  const phone = await world.device("phone");
  world.services.coins.bitcoin = 40;
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "100000", asOf: "01/11/2026" });
  await app.addHolding(phone, {
    name: "Index Fund",
    currency: "INR",
    kind: "Equity / ETF",
    units: "10",
    cost: "1000",
    since: "01/12/2026",
    value: "1200",
    cashThrough: "City Bank",
  });
  await app.addHolding(phone, { name: "Bitcoin", currency: "INR", kind: "Crypto", coin: "bitcoin", units: "2", cost: "5000", since: "01/12/2026" });
  await expect.poll(() => app.shownValue(phone, "Bitcoin")).toBe("\u20B96,400"); // the price is in: it comes after the form has closed
  // What was held at the start moves no money. A coin is 40 dollars, a dollar is 80 rupees.
  const book: Book = { balances: { "City Bank": 100_000 }, entries: {}, investments: { "Index Fund": 1_200, Bitcoin: 2 * 40 * 80 } };
  await safe(book, phone);

  // Its account has no entries of its own, only the fund's buys and sales, all in rupees.
  await test.step("the account's currency, while the fund's money moves through it", async () => {
    await app.openAccount(phone, "City Bank");
    await expect(app.choice(phone, "Currency"), "or 100,000 rupees would be 100,000 dollars").toBeDisabled();
    await expect(app.dialog(phone).getByText(/^Locked:.*money moves\s+through it/)).toBeVisible();
    await app.finish(phone, "Cancel");
  });

  await test.step("buy five, sell four, and type what the rest is worth", async () => {
    await app.trade(phone, "Index Fund", { type: "Buy", units: "5", price: "130" });
    await app.trade(phone, "Index Fund", { type: "Sell", units: "4", price: "150" });
    await app.trade(phone, "Index Fund", { type: "Update current value", amount: "1650" });
  });
  book.balances["City Bank"] = 100_000 - 5 * 130 + 4 * 150;
  book.investments = { "Index Fund": 1_650, Bitcoin: 6_400 };
  await safe(book, phone);

  await test.step("half of the coins are sold, and the rest goes up overnight", async () => {
    await app.trade(phone, "Bitcoin", { type: "Sell", units: "1", price: "3300" });
    world.services.coins.bitcoin = 50;
    await world.days(1);
    await app.go(phone, "Investments");
    await app.press(phone, /Refresh prices$/);
    await expect(phone.page.getByText(/^Updated 1/)).toBeVisible();
  });
  book.investments = { "Index Fund": 1_650, Bitcoin: 1 * 50 * 80 };
  await safe(book, phone);

  await test.step("a coin entered by mistake: its entries are taken out one by one", async () => {
    world.services.coins.ethereum = 5;
    await app.addHolding(phone, { name: "Ether", currency: "INR", kind: "Crypto", coin: "ethereum", units: "4", cost: "1500", since: "01/12/2026", cashThrough: "City Bank" });
    await app.trade(phone, "Ether", { type: "Buy", units: "6", price: "390" });
  });
  // An Ether is 5 dollars, so 400 rupees. The six took money out of the bank, the four held at the start didn't.
  const others = 1_650 + 4_000;
  const ether = async (value: number | null, bank: number, paid: number, units: number | undefined, history: string[]): Promise<void> => {
    book.balances["City Bank"] = bank;
    book.netWorth = { Asha: (bank + others + (value ?? 0)) / 80 };
    book.holdings = {
      "Index Fund": { value: 1_650, paid: 1_650, units: 11, history: ["2026-12-01 buy 10 x 100", "2026-12-15 buy 5 x 130", "2026-12-15 sell 4 x 150"] },
      Bitcoin: { value: 4_000, paid: 5_000, units: 1, history: ["2026-12-01 buy 2 x 2500", "2026-12-15 sell 1 x 3300"] },
      Ether: { value, paid, units, history },
    };
    await safe(book, phone);
  };
  await ether(4_000, 99_950 - 2_340, 1_500 + 2_340, 10, ["2026-12-01 buy 4 x 375", "2026-12-16 buy 6 x 390"]);
  await app.removeTrade(phone, "Ether", "Dec 1, 2026", "Buy");
  await ether(2_400, 99_950 - 2_340, 2_340, 6, ["2026-12-16 buy 6 x 390"]);
  await app.removeTrade(phone, "Ether", "Dec 16, 2026", "Buy");
  await ether(null, 99_950, 0, undefined, []);
  await test.step("the app says why it has no value, a refresh brings none, and it can be deleted", async () => {
    world.services.coins.ethereum = 7;
    await app.refreshPrices(phone, () => world.seconds(2));
    await app.openHolding(phone, "Ether");
    await expect(app.dialog(phone).getByText(/^The price of Dec 16, 2026 doesn't count, as no buy or starting position is left/)).toBeVisible();
    await app.button(app.dialog(phone), "Delete holding").click();
    // Its price of 16 December is still in its history. The question names no worth.
    await expect(app.dialog(phone).getByRole("alertdialog")).toHaveText(/^Delete Ether with its 1 entry\?\s*This can't be undone\./);
    await app.finish(phone, "Delete it");
  });
  delete book.holdings!.Ether;
  await safe(book, phone);

  await test.step("a double press on a trade opens it, and not also what comes up under it", async () => {
    // Upright, only a long list reaches down to where the buttons come up.
    for (const amount of ["1651", "1652", "1653", "1654", "1655"]) await app.trade(phone, "Index Fund", { type: "Update current value", amount });
    const window = phone.page.viewportSize()!;
    const first = app.dialog(phone).getByRole("listitem").filter({ hasText: "10 × 100" });
    for (const size of [window, { width: 844, height: 390 }]) {
      await phone.page.setViewportSize(size);
      await app.openHolding(phone, "Index Fund");
      for (const under of ["Delete", "Save"]) await app.pressTwice(phone, first, app.button(app.dialog(phone), under));
      await app.close(phone);
    }
    await phone.page.setViewportSize(window);
  });

  await test.step("a double press on \"remove\", or on Save or the \u00D7 over it, takes one trade out at the most", async () => {
    const trades = app.dialog(phone).getByRole("listitem");
    const remove = app.button(trades, "remove");
    const left = async (): Promise<number> => {
      await expect(remove.first(), "nothing is on its way any more").toBeEnabled();
      return trades.count();
    };
    await app.openHolding(phone, "Index Fund");
    expect(await left()).toBe(10);
    await app.pressSameSpot(phone, remove.nth(2), () => expect(trades).toHaveCount(9));
    expect(await left()).toBe(9);
    // A trade opened by mistake, and closed in the same second.
    await app.closeTwice(phone, () => trades.nth(3).click(), "Close", remove.nth(3));
    expect(await left()).toBe(9);
    // Save of a trade as it was: the list stays the same, and comes back from under the form.
    const window = phone.page.viewportSize()!;
    await phone.page.setViewportSize({ width: 844, height: 390 });
    await app.closeTwice(phone, () => trades.nth(4).click(), "Save", remove.nth(4));
    expect(await left()).toBe(9);
    await phone.page.setViewportSize(window);
    await app.close(phone);
  });

  await test.step("the fund and its sale, changed in another tab while their forms are open, and then deleted", async () => {
    const question = app.dialog(phone).getByRole("alertdialog");
    const save = () => app.button(app.dialog(phone), "Save").click();
    const sale = (d: app.Screen) => app.dialog(d).getByRole("listitem").filter({ hasText: "Sell" }).getByText("Sell");
    const other = await phone.anotherTab();
    await app.openHolding(phone, "Index Fund");
    const remove = app.button(app.dialog(phone).getByRole("listitem"), "remove").first();
    await expect(remove).toBeEnabled();
    await app.addPerson(other, "Ravi");
    await phone.frozen(async () => {
      await phone.comesBack();
      await phone.page.getByRole("main").getByText("Filters").waitFor(); // with two people, by owner
      await expect(remove, "the list is as it was, so nothing waits").toBeEnabled();
    });
    await app.close(phone);
    for (const d of [phone, other]) {
      await app.openHolding(d, "Index Fund");
      await sale(d).click();
    }
    await app.field(other, "Units").fill("3");
    await app.finish(other, "Save");
    await app.field(phone, /^Price per unit/).fill("151");
    await save();
    await expect(question).toContainText("units: now 3. It was 4.");
    await app.finish(phone, "Save mine");
    expect(Object.values((await phone.stored()).holdingEvents)).toContainEqual(expect.objectContaining({ type: "sell", units: 4, price: 151 }));

    await other.page.reload();
    await app.openHolding(other, "Index Fund");
    for (const d of [phone, other]) await app.button(app.dialog(d), "Edit details").click();
    await app.field(other, "Name").fill("World Fund");
    await app.finish(other, "Save");
    await app.field(phone, "Name").fill("My Fund");
    await phone.comesBack(); // the form stays as it was typed when the app looks at its data again
    await save();
    await expect(question).toContainText("name: now World Fund. It was Index Fund.");
    await app.finish(phone, "Keep the newer one");
    await expect(app.dialog(phone).getByRole("heading", { name: "World Fund" })).toBeVisible();

    await app.button(app.dialog(phone), "Edit details").click();
    await app.field(phone, "Name").fill("My Fund");
    await app.button(app.dialog(other), "Delete holding").click();
    await app.finish(other, "Delete it");
    await phone.comesBack();
    await expect(phone.page.getByRole("main").getByText("World Fund"), "gone from the list, and its own window is still open under the form").toHaveCount(1);
    await save();
    await expect(question).toContainText("was deleted after you opened it");
    await app.finish(phone, "Leave it deleted");
    await expect(phone.page.getByRole("dialog"), "the holding's own window has gone too").toHaveCount(0);

    await app.openHolding(phone, "Bitcoin");
    await app.button(app.dialog(phone), "+ Add transaction").click();
    await app.field(phone, "Units").fill("1");
    await app.field(phone, /^Price per unit/).fill("60");
    await app.openHolding(other, "Bitcoin");
    await app.button(app.dialog(other), "Delete holding").click();
    await app.finish(other, "Delete it");
    await phone.comesBack();
    await expect(phone.page.getByRole("main").getByText("Bitcoin"), "gone from the list behind its window and the form").toHaveCount(2);
    await save();
    await expect(app.dialog(phone).getByText(/^Not saved: The investment was deleted in another tab or on another device/)).toBeVisible();
    expect(Object.keys((await phone.stored()).holdingEvents), "no transaction of an investment that isn't there").toHaveLength(0);
    await app.finish(phone, "Cancel");
    await other.page.close();
  });
});

test("a deposit that pays out, and a flat that is let", async ({ world }) => {
  const phone = await world.device("phone");
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "1000", asOf: "01/11/2026" });
  await app.addDeposit(phone, { name: "Year deposit", currency: "INR", amount: "100000", date: "15/12/2025", rate: "7", maturity: "15/12/2026" });
  await app.addHolding(phone, { name: "Flat", currency: "INR", kind: "Real estate", paysOut: true, cost: "60000", since: "01/12/2026", value: "60000", cashThrough: "City Bank" });
  // A year at 7% simple: 100,000 has become 107,000, and it is due today.
  const book: Book = { balances: { "City Bank": 1_000 }, entries: {}, investments: { "Year deposit": 107_000, Flat: 60_000 } };
  await safe(book, phone);

  await test.step("the deposit pays out", () => app.recordMaturity(phone, "Year deposit", "City Bank"));
  book.balances["City Bank"] = 108_000;
  book.entries["FD settled: Year deposit"] = 107_000;
  book.investments = { Flat: 60_000 };
  await safe(book, phone);

  // On a computer: the mouse rests where a window brings its help up, which can lie over the window's \u00D7 (BUG-175).
  await test.step("help opens when the mouse moves on it, not when it comes up under the mouse", async () => {
    const { page } = phone;
    const { mouse, keyboard } = page;
    const help = app.dialog(phone).getByRole("button", { name: 'What is "Figures"?' });
    const tip = page.getByRole("tooltip");
    await app.openHolding(phone, "Flat");
    const at = (await help.boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    await app.close(phone);
    await mouse.move(x, y);
    await page.getByRole("main").getByRole("button", { name: "View & history" }).press("Enter");
    await expect.poll(() => help.evaluate((e) => e.parentElement!.matches(":hover")), "the help is under the mouse").toBe(true);
    await mouse.move(x, y); // the same place: some browsers say so again, as Safari does after a scroll
    // Time for the help to be drawn, if it opened.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(tip, "nobody asked").toHaveCount(0);

    await mouse.move(x + 3, y + 2);
    await expect(tip, "the mouse moved on it").toBeVisible();
    await keyboard.press("Escape");
    await expect(tip, "sent away").toHaveCount(0);
    await mouse.move(x, y, { steps: 3 });
    await expect(tip, "and it stays away").toHaveCount(0);
    await mouse.click(x, y);
    await expect(tip, "a press on it").toBeVisible();
    await mouse.move(x, 1);
    await expect(tip, "the mouse left").toHaveCount(0);

    await mouse.move(x, y);
    await expect(tip, "it came back from above").toBeVisible();
    await mouse.move(1, y);
    await expect(tip, "and left again").toHaveCount(0);
    await mouse.move(x, y);
    await expect(tip, "it came back from the side").toBeVisible();

    // Sent away while the mouse reads it: the help is gone from under the mouse.
    const text = (await tip.boundingBox())!;
    await mouse.move(text.x + text.width - 20, text.y + text.height - 20);
    await expect(tip, "it can be read").toBeVisible();
    await keyboard.press("Escape");
    await expect(tip, "sent away").toHaveCount(0);
    await mouse.move(1, 1);
    await mouse.move(x, y);
    await expect(tip, "the next time it opens again").toBeVisible();
    await mouse.move(1, 1);
    await app.close(phone);
  });

  await test.step("the payout's entry in the bank says that it belongs to the deposit", async () => {
    await app.openEntry(phone, "FD settled: Year deposit");
    const form = await app.dialog(phone).innerText();
    // Passes once BUG-146 is fixed: today it can be changed or deleted without a hint, and the
    // deposit still shows the old payout.
    await untilFixed("BUG-146", () => expect(form).toMatch(/payout|sale of|deposit's/i));
    await app.finish(phone, "Cancel");
  });

  await test.step("the rent comes in: the flat is worth what it was", async () => {
    await world.days(2);
    await app.trade(phone, "Flat", { type: "Dividend received", amount: "250" });
  });
  book.balances["City Bank"] = 108_250;
  await safe(book, phone);

  await test.step("a new value, and another rent the same day", async () => {
    await app.trade(phone, "Flat", { type: "Update current value", amount: "61000" });
    await app.trade(phone, "Flat", { type: "Dividend received", amount: "250" });
  });
  book.balances["City Bank"] = 108_500;
  book.investments = { Flat: 61_000 };
  await safe(book, phone);

  await test.step("and net worth has the flat in it", async () => {
    await app.go(phone, "Dashboard");
    await app.press(phone, /^Net worth/);
    // 108,500 in the bank and 61,000 at 80 rupees to a dollar: 2,118.75. Without the flat 1,356.25.
    await expect(phone.page.getByRole("main")).toContainText("Net worth (USD)$2.1K");
  });

  await test.step("in which currencies it all is, once there are two of them", async () => {
    const main = phone.page.getByRole("main");
    const by = app.button(main, "By currency");
    await app.press(phone, /^Allocation/);
    await expect(main.getByRole("list", { name: "Allocation by type" }).getByRole("listitem")).toHaveText(["Cash64%$1.4K", "Real estate36%$762.5"]);
    await expect(by, "with rupees only").toBeHidden();
    await app.addAccount(phone, { name: "Dollar Bank", currency: "USD", opening: "500" });
    await app.addAccount(phone, { name: "Dollar Card", type: "credit card", currency: "USD", opening: "200" });
    // Ravi owed 250.30 euro, and paid a train and a hotel for it. In floating point 0.00000000000003 are left, which
    // are no row in any of the three lists (BUG-202).
    await app.addAccount(phone, { name: "Euro Loan", type: "cash", currency: "EUR", opening: "250.30", lentTo: "Ravi" });
    await app.addEntry(phone, { amount: "100.10", account: "Euro Loan", note: "Train" });
    await app.addEntry(phone, { amount: "150.20", account: "Euro Loan", note: "Hotel" });
    await app.go(phone, "Dashboard");
    await by.click();
    // 169,500 rupees are 2,118.75 dollars, of 2,618.75. What is owed on the card is no money in dollars.
    const rows = main.getByRole("list", { name: "Allocation by currency" }).getByRole("listitem");
    const shown = ["INR\u20B91.7L81%$2.1K", "USD19%$500"];
    await expect(rows).toHaveText(shown);
    await app.go(phone, "Manage");
    await app.go(phone, "Dashboard");
    await expect(rows, "after a look at another screen").toHaveText(shown);
    await app.button(main, "By type").click();
    await expect(main.getByRole("list", { name: "Allocation by type" }).getByRole("listitem")).toHaveText(["Cash71%$1.9K", "Real estate29%$762.5"]);
    await app.press(phone, /^By account \/ broker/);
    await expect(main.getByText(/^Dollar Bank/)).toBeVisible();
    await expect(main.getByText(/^Euro Loan/), "nor there").toBeHidden();
  });
  Object.assign(book.balances, { "Dollar Bank": 500, "Dollar Card": -200, "Euro Loan": 0 });
  Object.assign(book.entries, { Train: 100.1, Hotel: 150.2 });
  await safe(book, phone);

  // Two more, bought today for 60,000 each and valued by hand. A year goes by (BUG-176).
  const says = (label: string, rate: string): RegExp => new RegExp(`${label}\\s*${rate.replace(".", "\\.")}`);
  const showsReturn = async (name: string, rate: string): Promise<void> => {
    const main = phone.page.getByRole("main");
    await app.go(phone, "Investments");
    await main.getByRole("textbox", { name: /^Search name/ }).fill(name);
    await expect(main.getByText(/^XIRR /), `${name} in the list`).toHaveText(`XIRR ${rate}`);
    await expect(main, `the return of all in the list, which is ${name} alone`).toContainText(says("Blended XIRR", rate));
    await app.openHolding(phone, name);
    await expect(app.dialog(phone), `${name} in its window`).toContainText(says("XIRR", rate));
    await app.close(phone);
    await main.getByRole("textbox", { name: /^Search name/ }).fill("");
  };
  await test.step("a shop that is let and a barn that isn't", async () => {
    for (const name of ["Shop", "Barn"]) {
      await app.addHolding(phone, { name, currency: "INR", kind: "Real estate", paysOut: true, cost: "60000", since: "17/12/2026", value: "60000", cashThrough: "City Bank" });
    }
    await world.days(14);
    await app.trade(phone, "Barn", { type: "Update current value", amount: "61000" });
  });

  await test.step("the barn's yearly return shows from day 30 on", async () => {
    await showsReturn("Barn", "—"); // 1,000 in 14 days would be 53.9% a year
    await world.days(16);
    await showsReturn("Barn", "22.3%"); // (61,000 / 60,000) ^ (365 / 30) - 1
  });

  await test.step("a year on", async () => {
    await app.trade(phone, "Shop", { type: "Update current value", amount: "60000" });
    await world.days(335);
    await app.trade(phone, "Shop", { type: "Dividend received", amount: "1500" });
  });
  book.balances["City Bank"] = 110_000;
  book.investments = { Flat: 61_000, Shop: 60_000, Barn: 61_000 };
  await safe(book, phone);

  // On day 365, so the return is what came in for what was paid: 1,500 / 60,000 and 1,000 / 60,000.
  for (const when of ["at once", "after a reload"]) {
    await test.step(`their yearly return goes up to today, ${when}`, async () => {
      const main = phone.page.getByRole("main");
      if (when === "after a reload") await phone.reload();
      const yearly = { Shop: "2.5%", Barn: "1.7%" };
      for (const [name, rate] of Object.entries(yearly)) await showsReturn(name, rate);
      await app.go(phone, "Dashboard");
      const section = app.button(main, /^Holdings/);
      await section.click();
      for (const [name, rate] of Object.entries(yearly)) {
        await expect(main.getByRole("row", { name: new RegExp(`^${name} `) }), `${name} on the Dashboard`).toContainText(rate);
      }
      await section.click();
    });
  }
});

// Half of 15/12/2026 is 15/12/20. A form that took it for a date in 2020 would drop what goes with
// the real one on the way.
test("a date typed again as it was leaves the rest of the form alone", async ({ world }) => {
  const phone = await world.device("phone");
  const retype = async (name: string | RegExp, date: string): Promise<void> => {
    await app.field(phone, name).press("ControlOrMeta+a");
    await app.field(phone, name).pressSequentially(date);
  };
  await app.addPerson(phone, "Asha");
  await app.addAccount(phone, { name: "City Bank", currency: "INR", opening: "1000", asOf: "01/11/2026" });

  await test.step("the tenure of a new deposit", async () => {
    await app.go(phone, "Investments");
    await app.press(phone, "+ Add holding");
    await app.field(phone, "Name").fill("Year deposit");
    await app.choice(phone, "Currency").selectOption({ label: "INR" });
    await app.choice(phone, "Asset class").selectOption({ label: "Debt / bonds / FD" });
    await app.dialog(phone).getByRole("checkbox", { name: /^This is a fixed deposit/ }).check();
    await app.field(phone, "Deposit amount").fill("100000");
    await app.field(phone, /^Interest rate/).fill("7");
    await app.choice(phone, "Compounding").selectOption({ label: "Simple (no compounding)" });
    await app.field(phone, "Deposit date").fill("14/12/2025");
    const tenure = app.field(phone, /^Tenure/);
    await tenure.fill("12");
    await retype(/^Maturity date/, "14/12/2026");
    await expect(tenure).toHaveValue("12");
    // So the maturity still goes with the deposit date.
    await retype("Deposit date", "15/12/2025");
    await expect(app.field(phone, /^Maturity date/)).toHaveValue("15/12/2026");
    // Another maturity is the person's own: no tenure any more, and it stays.
    await retype(/^Maturity date/, "20/12/2026");
    await expect(tenure).toHaveValue("");
    await retype("Deposit date", "14/12/2025");
    await expect(app.field(phone, /^Maturity date/)).toHaveValue("20/12/2026");
    await retype("Deposit date", "15/12/2025");
    await retype(/^Maturity date/, "15/12/2026");
    await app.finish(phone, "Save");
  });

  await test.step("a double press on \"Record maturity\" opens it, and doesn't settle it", async () => {
    const window = phone.page.viewportSize()!;
    await phone.page.setViewportSize({ width: 844, height: 340 });
    await app.go(phone, "Dashboard");
    await app.pressTwice(phone, app.button(phone.page, "Record maturity of Year deposit"), app.button(app.dialog(phone), "Settle"));
    await phone.page.setViewportSize(window);
  });

  await test.step("the start of the deposit that it is renewed into", async () => {
    await app.go(phone, "Dashboard");
    await app.press(phone, "Record maturity of Year deposit");
    await app.dialog(phone).getByRole("combobox").first().selectOption({ label: "Renewed: put into new deposits" });
    await retype(/^Start date/, "15/12/2026");
    // It is still the settle date, whichever that is.
    await retype(/^Settle date/, "14/12/2026");
    await expect(app.field(phone, /^Start date/)).toHaveValue("14/12/2026");
    await app.finish(phone, "Cancel");
  });

  await test.step("the entry that is the payout", async () => {
    await app.addEntry(phone, { type: "Income", amount: "106000", account: "City Bank", date: "14/12/2026", note: "From the deposit" });
    await app.go(phone, "Dashboard");
    const other = await phone.anotherTab();
    await app.press(other, "Record maturity of Year deposit");
    await app.pick(app.choice(other, "Paid into"), "City Bank");
    await app.press(phone, "Record maturity of Year deposit");
    await app.pick(app.choice(phone, "Paid into"), "City Bank");
    const entry = app.dialog(phone).getByRole("radio", { name: /From the deposit/ });
    await entry.check();
    await retype(/^Settle date/, "14/12/2026");
    await expect(entry).toBeChecked();
    // Another date is not that entry's.
    await retype(/^Settle date/, "15/12/2026");
    await expect(entry).not.toBeChecked();
    await entry.check();
    await retype(/^Settle date/, "14/12/2026");
    await app.finish(phone, "Settle");
    // In a tab that still shows the deposit it isn't settled once more, and that is said once.
    await app.button(app.dialog(other), "Settle").click();
    await expect(app.dialog(other)).toContainText("Not settled: This fixed deposit is already settled");
    await expect(app.dialog(other).getByText("already settled")).toHaveCount(1);
    await other.page.close();
    // Without the tick the bank would get the payout twice.
    await safe({ balances: { "City Bank": 107_000 }, entries: { "From the deposit": 106_000 } }, phone);
  });

  await test.step("the amount of a sale that is missing", async () => {
    await app.go(phone, "Investments");
    await app.press(phone, "Show all");
    await phone.page.getByRole("main").getByText("Year deposit", { exact: true }).click();
    await app.dialog(phone).getByRole("button", { name: "remove" }).first().click();
    await expect(app.dialog(phone).getByRole("button", { name: "remove" })).toHaveCount(1);
    await app.dialog(phone).getByRole("button", { name: "Close" }).first().click();
    await app.press(phone, "Review");
    const review = app.dialog(phone).getByRole("button", { name: "Review" });
    await app.pressTwice(phone, review, app.button(app.dialog(phone), "Add sale"));
    await review.click();
    await app.field(phone, /^Amount paid out/).fill("106000");
    await retype(/^Settle date/, "15/12/2026");
    await expect(app.field(phone, /^Amount paid out/)).toHaveValue("106000");
    // For another day the app suggests again: 364 days at 7% on 100,000.
    await retype(/^Settle date/, "14/12/2026");
    await expect(app.field(phone, /^Amount paid out/)).toHaveValue("106980.82");
    await app.finish(phone, "Cancel");
    await app.close(phone);
  });

  await test.step("a sale typed by hand, and a double press on its review", async () => {
    await phone.page.getByRole("main").getByText("Year deposit", { exact: true }).click();
    await app.button(app.dialog(phone), "+ Add transaction").click();
    await app.choice(phone, "Type").selectOption({ label: "Sell" });
    await app.field(phone, /^What the sale brought in/).fill("106000");
    await app.finish(phone, "Save");
    await app.close(phone);
    await app.press(phone, "Review");
    const mark = app.button(app.dialog(phone), "Mark as settlement");
    await app.pressSameSpot(phone, app.button(app.dialog(phone), "Review"), () => mark.waitFor());
    await expect(mark, "still a question").toBeEnabled();
  });
});
