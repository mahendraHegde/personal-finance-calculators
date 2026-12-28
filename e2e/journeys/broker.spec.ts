// Files from a broker: every trade comes in once and as the broker meant it, whatever the app has
// already, and an undo takes out what the file brought and nothing else.

import type { Device } from "../support/devices";
import * as app from "../support/screens";
import { type Position, safe, SOON } from "../support/safety";
import * as sync from "../support/sync";
import { expect, test } from "../support/test";

/** Headings that say little, so each column has to be matched by hand. */
const HEADINGS = "Deal day,What,Paper,Full name,How many,Each,Costs,Settled,Ccy";
const COLUMNS = {
  "Date *": "Deal day",
  "Type / action": "What",
  "Security / symbol *": "Paper",
  "Name (optional)": "Full name",
  "Units / quantity": "How many",
  "Price / NAV": "Each",
  Amount: "Settled",
  "Fee (optional)": "Costs",
  "Currency (optional)": "Ccy",
};
const DELTA = "02/11/2026,Buy,DELTA,Delta Gold,5,20,0,-100.00,INR";
/** This broker writes a purchase as money that went out, below 0 and with its fee in it. The units of
 *  a sale are below 0 as well. A bond has its price per 100. A fund is bought for an amount, so it has
 *  parts of a unit and a price with four decimals. */
const AUTUMN = [
  '05/11/2026,Buy,ALPHA,Alpha Works,10,100,5,"-1,005.00",INR',
  '10/11/2026,Buy,GBOND,Green Bond 2031,"2,000",98.50,10,"-1,980.00",INR',
  "20/11/2026,Dividend,ALPHA,Alpha Works,,,,40.00,INR",
  "24/11/2026,Allotment,BETA,Beta Fund,20.125,48.1234,2,-970.48,INR",
  "01/12/2026,Buy,GAMMA,Gamma Tech,3,40,1,-121.00,USD",
  "02/12/2026,Sell,ALPHA,Alpha Works,-4,150,3,597.00,INR",
  "03/12/2026,Buy,ALPHA,Alpha Works,1,2,0,-2.00,USD",
  "04/12/2026,Custody fee,,,,,,-59.00,INR",
  "31/11/2026,Buy,BETA,Beta Fund,2,50,0,-100.00,INR",
];
const LATER = [
  "08/12/2026,Buy,BETA,Beta Fund,10.375,55.5504,2,-578.34,INR",
  "10/12/2026,Dividend,ALPHA,Alpha Works,,,,30.00,INR",
  "11/12/2026,Sell,GBOND,Green Bond 2031,-500,99.00,0,495.00,INR",
];
const file = (...rows: string[]): string => [HEADINGS, ...rows].join("\n") + "\n";

interface Books {
  balances: Record<string, number>;
  entries: Record<string, number>;
  holdings: Record<string, Position>;
  netWorth: { Asha: number };
}
/** A bank, a broker, and an estimate of what one investment cost, typed before the broker's file was
 *  at hand. Its money moves through the bank. */
async function beforeTheFile(d: Device): Promise<Books> {
  await app.addPerson(d, "Asha");
  await app.addAccount(d, { name: "City Bank", currency: "INR", opening: "100000", asOf: "01/11/2026" });
  await app.addAccount(d, { name: "Big Broker", type: "brokerage", currency: "INR" });
  await app.addHolding(d, { name: "Alpha Works", currency: "INR", kind: "Equity / ETF", cost: "900", since: "01/11/2026", value: "1500", cashThrough: "City Bank" });
  await app.fileUnder(d, "Alpha Works", "Big Broker", "01/11/2026");
  return {
    balances: { "City Bank": 100_000, "Big Broker": 0 },
    entries: {},
    holdings: { "Alpha Works": { value: 1_500, paid: 900, history: ["2026-11-01 opening 900"], values: ["2026-12-15 1500"] } },
    netWorth: { Asha: 101_500 / 80 },
  };
}
/** What is in the first file, up to its review, with the estimate replaced by the trades. */
async function readAutumn(d: Device): Promise<void> {
  await app.startBrokerImport(d, "Big Broker", "autumn.csv", file(DELTA, ...AUTUMN));
  await app.matchColumns(d, COLUMNS);
  await expect(app.dialog(d).getByRole("button", { name: "Say what each type means first" })).toBeDisabled();
  await app.choice(d, 'What "Allotment" means').selectOption({ label: "Buy" });
  await app.reviewBrokerImport(d);
  // Nobody but the person can tell whether the estimate is these trades.
  await expect(app.dialog(d).getByRole("button", { name: "Import 7 transactions" })).toBeDisabled();
  await app.answer(d, /^Replace mine with the file/);
}
async function importIt(d: Device, says: string): Promise<void> {
  expect(await app.doImport(d)).toContain(says);
  await app.finish(d, "Done");
}
/** The same on paper. */
function autumnIsIn(book: Books): void {
  Object.assign(book.holdings, {
    // 10 for 100 each and a fee of 5, and 4 of them sold. Its value was typed without these trades.
    "Alpha Works": { value: null, paid: 1_005, units: 6, history: ["2026-11-05 buy 10 x 100 fee 5", "2026-11-20 dividend 40", "2026-12-02 sell 4 x 150 fee 3"], values: ["2026-12-15 1500"] },
    "Delta Gold": { value: null, paid: 100, units: 5, history: ["2026-11-02 buy 5 x 20"], values: [] },
    // Not 2,000 x 98.50, as that price is for 100 of them. The 1,980 has the fee in it.
    "Green Bond 2031": { value: null, paid: 1_980, units: 2_000, history: ["2026-11-10 buy 2000 for 1970 fee 10"], values: [] },
    // 20.125 x 48.1234 = 968.483425, and the fee.
    "Beta Fund": { value: null, paid: 970.483425, units: 20.125, history: ["2026-11-24 buy 20.125 x 48.1234 fee 2"], values: [] },
    "Gamma Tech": { value: null, paid: 121, units: 3, history: ["2026-12-01 buy 3 x 40 fee 1"], values: [] },
  });
  // Only Alpha's money moves through the bank.
  book.balances["City Bank"] = 100_000 - 1_005 + 40 + 597;
  book.netWorth.Asha = 99_632 / 80;
}
async function typeValue(d: Device, book: Books, name: string, value: number): Promise<void> {
  await app.trade(d, name, { type: "Update current value", amount: String(value) });
  const h = book.holdings[name];
  Object.assign(h, { value, values: [...(h.values ?? []), `2026-12-15 ${value}`] });
}
const says = (d: Device, text: string | RegExp) => expect(app.dialog(d).getByText(text).first()).toBeVisible();

test("a broker's file: read, imported again, corrected by hand and undone", async ({ world }) => {
  const phone = await world.device("phone");
  const book = await beforeTheFile(phone);
  await safe(book, phone);

  await test.step("the file: what its review says is what is stored", async () => {
    await readAutumn(phone);
    await says(phone, /^7 transactions, Nov 2, 2026 to Dec 2, 2026, in 5 holdings, 4 of them new\.$/);
    // Alpha takes 1,005 out of the bank, and pays 40 and 597 into it.
    await says(phone, "City Bank: \u20B91,00,000 now, \u20B999,632 after");
    // The bank has 368 less, and the old value of 1,500 doesn't count any more.
    await says(phone, /^Net worth goes down by \$23\.35\b/);
    await app.dialog(phone).getByRole("button", { name: /^3 rows skipped/ }).click();
    const review = await app.said(phone);
    for (const words of [
      "Alpha Works yours already In the file: ALPHA Units none \u2192 6 Invested \u20B9900.00 \u2192 \u20B91,005 Value \u20B91,500 \u2192 not known",
      "Delta Gold new In the file: DELTA Units 5 Invested \u20B9100.00",
      "Green Bond 2031 new In the file: GBOND Units 2,000 Invested \u20B91,980",
      "Beta Fund new In the file: BETA Units 20.125 Invested \u20B9970.48",
      "Gamma Tech new In the file: GAMMA Units 3 Invested $121.00",
      "in USD, and Alpha Works is in INR: amounts aren't converted",
      'action "Custody fee" is not mapped (ignored)',
      "couldn't read the date",
    ]) {
      expect(review).toContain(words);
    }
    const undo = app.button(app.dialog(phone), "Undo this import");
    await phone.frozen(async () => {
      await app.importNow(phone);
      await undo.waitFor();
      await expect(undo, "it can come up right under the finger, and it asks nothing").toBeDisabled(SOON);
    });
    await says(phone, "Imported 7 transactions, with 4 new holdings. 1 of your entries was taken out.");
    await app.finish(phone, "Done");
  });
  autumnIsIn(book);
  await safe(book, phone);

  await test.step("what they are worth, typed", async () => {
    await typeValue(phone, book, "Alpha Works", 1_300);
    await typeValue(phone, book, "Green Bond 2031", 2_050);
    await typeValue(phone, book, "Beta Fund", 1_100);
    await typeValue(phone, book, "Gamma Tech", 150);
  });
  book.netWorth.Asha = (99_632 + 1_300 + 2_050 + 1_100) / 80 + 150;
  await safe(book, phone);

  await test.step("one of its trades is corrected by hand, and the same file brings nothing", async () => {
    await app.changeTrade(phone, "Beta Fund", "Nov 24, 2026", { price: "48.1324" });
    await app.startBrokerImport(phone, "Big Broker", "autumn.csv", file(DELTA, ...AUTUMN));
    await says(phone, /^7 rows already imported before/);
    await expect(app.dialog(phone).getByRole("button", { name: "Import 0 transactions" })).toBeDisabled();
    await app.leave(phone);
  });
  // 20.125 x 48.1324 = 968.66455, and the fee.
  Object.assign(book.holdings["Beta Fund"], { paid: 970.66455, history: ["2026-11-24 buy 20.125 x 48.1324 fee 2"] });
  await safe(book, phone);
  const corrected = structuredClone(book);

  const importLonger = (): Promise<void> =>
    test.step("a longer file, without the oldest trade: only what is new in it", async () => {
      await app.startBrokerImport(phone, "Big Broker", "whole autumn.csv", file(...AUTUMN, ...LATER));
      await says(phone, /^3 transactions, Dec 8, 2026 to Dec 11, 2026, in 3 holdings\.$/);
      await says(phone, "City Bank: \u20B999,632 now, \u20B999,662 after");
      await importIt(phone, "Imported 3 transactions.");
    });
  await importLonger();
  // A dividend leaves the value as it is. With a purchase or a sale, the value typed before isn't right.
  book.holdings["Alpha Works"].history.push("2026-12-10 dividend 30");
  book.balances["City Bank"] += 30;
  // 10.375 x 55.5504 = 576.3354, and the fee.
  Object.assign(book.holdings["Beta Fund"], { value: null, paid: 970.66455 + 578.3354, units: 30.5, history: ["2026-11-24 buy 20.125 x 48.1324 fee 2", "2026-12-08 buy 10.375 x 55.5504 fee 2"] });
  Object.assign(book.holdings["Green Bond 2031"], { value: null, units: 1_500, history: ["2026-11-10 buy 2000 for 1970 fee 10", "2026-12-11 sell 500 for 495"] });
  book.netWorth.Asha = (99_662 + 1_300) / 80 + 150;
  await safe(book, phone);

  await test.step("undo the last file: its three trades go, and the values count again", async () => {
    expect(await app.undoImport(phone, "whole autumn.csv")).toBe("Import undone. Took out 3 investment transactions.");
  });
  await safe(corrected, phone);

  await importLonger();
  await test.step("one of the new investments is told where its price comes from, and gets it the next day", async () => {
    world.services.coins.bitcoin = 60;
    await app.priceFrom(phone, "Gamma Tech", "bitcoin");
    await world.days(1);
    // It has never been read, so the app asks for it by itself when it is opened.
    await app.go(phone, "Investments");
    await expect(phone.page.getByText(/^Prices were refreshed by themselves on Dec 16, 2026.*: 1 updated, 0 unchanged/)).toBeVisible();
    await app.press(phone, "dismiss");
  });
  Object.assign(book.holdings["Gamma Tech"], { value: 3 * 60, values: ["2026-12-15 150", "2026-12-16 180"] });
  book.netWorth.Asha += 180 - 150;
  await test.step("undo the older file first: only the trade that the longer one doesn't have goes", async () => {
    const done = await app.undoImport(phone, "autumn.csv");
    expect(done).toContain("Took out 1 investment transaction and 1 holding. Kept \u201CGamma Tech\u201D: you changed it after the import. 6 rows stay: the later import \u201Cwhole autumn.csv\u201D has them too.");
    expect(done).toContain("1 entry this import had taken out isn't back yet");
  });
  delete book.holdings["Delta Gold"];
  await safe(book, phone);

  await test.step("undo the longer one: no trade is left, also not the corrected one, and the estimate is back", async () => {
    expect(await app.undoImport(phone, "whole autumn.csv")).toContain("Took out 9 investment transactions. Put back 1 entry.");
  });
  // The new investments stay for the values typed for them.
  const onlyWorth = (value: number): Position => ({ value, paid: 0, history: [], values: [`2026-12-15 ${value}`] });
  book.holdings = {
    "Alpha Works": { value: 1_300, paid: 900, history: ["2026-11-01 opening 900"], values: ["2026-12-15 1500", "2026-12-15 1300"] },
    "Green Bond 2031": onlyWorth(2_050),
    "Beta Fund": onlyWorth(1_100),
    // The last word on this one is a price, and nothing is left that it is for.
    "Gamma Tech": { value: null, paid: 0, history: [], values: ["2026-12-15 150", "2026-12-16 180"] },
  };
  book.balances["City Bank"] = 100_000;
  book.netWorth.Asha = (100_000 + 1_300 + 2_050 + 1_100) / 80;
  await safe(book, phone);

  await test.step("a value typed before an import, a price that comes after it, and the import undone", async () => {
    await app.trade(phone, "Gamma Tech", { type: "Update current value", amount: "200" });
    Object.assign(book.holdings["Gamma Tech"], { value: 200, values: ["2026-12-15 150", "2026-12-16 180", "2026-12-16 200"] });
    book.netWorth.Asha += 200;
    await safe(book, phone);
    await app.startBrokerImport(phone, "Big Broker", "gamma.csv", file("13/12/2026,Buy,GAMMA,Gamma Tech,3,40,1,-121.00,USD"));
    await importIt(phone, "Imported 1 transaction.");
    world.services.coins.bitcoin = 65;
    await world.days(1);
    await app.refreshPrices(phone, () => world.seconds(2));
    Object.assign(book.holdings["Gamma Tech"], { value: 3 * 65, paid: 121, units: 3, history: ["2026-12-13 buy 3 x 40 fee 1"] });
    book.holdings["Gamma Tech"].values!.push("2026-12-17 195");
    book.netWorth.Asha += 195 - 200;
    await safe(book, phone);
    expect(await app.undoImport(phone, "gamma.csv")).toBe("Import undone. Took out 1 investment transaction.");
    // The price is for nothing now. The 200 from before the import doesn't count again by itself, by
    // decision (BUG-164): the app shows no value and asks for one.
    expect(await app.shownValue(phone, "Gamma Tech"), "the value after the undo").toBe("\u2014");
    await app.openHolding(phone, "Gamma Tech");
    await says(phone, "The price of Dec 17, 2026 doesn't count, as no buy or starting position is left. Add what you hold, or a new value");
    await app.close(phone);
  });
  // Net worth has neither the 195 nor the 200.
  Object.assign(book.holdings["Gamma Tech"], { value: null, paid: 0, units: undefined, history: [] });
  book.netWorth.Asha -= 195;
  await safe(book, phone);
});

test("a broker's file read on two devices that were offline, and undone on one of them", async ({ world }) => {
  const [phone, laptop] = [await world.device("phone"), await world.device("laptop")];
  const book = await beforeTheFile(phone);
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  await Promise.all([phone.offline(true), laptop.offline(true)]);
  await test.step("both import it, and each types a value", async () => {
    for (const d of [phone, laptop]) {
      await readAutumn(d);
      await importIt(d, "Imported 7 transactions, with 4 new holdings. 1 of your entries was taken out.");
    }
  });
  autumnIsIn(book);
  const [onPhone, onLaptop] = [structuredClone(book), structuredClone(book)];
  await typeValue(phone, onPhone, "Gamma Tech", 150);
  onPhone.netWorth.Asha += 150;
  await typeValue(laptop, onLaptop, "Green Bond 2031", 2_050);
  onLaptop.netWorth.Asha += 2_050 / 80;
  await safe(onPhone, phone);
  await safe(onLaptop, laptop);

  const combine = async (): Promise<void> => {
    await phone.offline(false);
    await sync.send(world, phone);
    await laptop.offline(false);
    await sync.startMerge(laptop);
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  };
  await test.step("combined, each trade and each holding is there once", combine);
  Object.assign(book.holdings, { "Gamma Tech": onPhone.holdings["Gamma Tech"], "Green Bond 2031": onLaptop.holdings["Green Bond 2031"] });
  book.netWorth.Asha = (99_632 + 2_050) / 80 + 150;
  await safe(book, phone, laptop);

  await test.step("the phone undoes the import, and the laptop corrects two of its trades, one before that and one after", async () => {
    await laptop.offline(true);
    await app.changeTrade(laptop, "Beta Fund", "Nov 24, 2026", { price: "48.1324" });
    await world.minutes(1);
    // Nobody changed any of them on the phone. Two have a value that was typed for them.
    expect(await app.undoImport(phone, "autumn.csv")).toMatch(/Took out 7 investment transactions and 2 holdings\. Put back 1 entry\. Kept .* something else still uses them\./);
    await world.minutes(1);
    await app.changeTrade(laptop, "Alpha Works", "Dec 2, 2026", { price: "160" });
  });
  book.balances["City Bank"] = 100_000;
  book.netWorth.Asha = (100_000 + 1_500 + 2_050) / 80 + 150;
  book.holdings = {
    "Alpha Works": { value: 1_500, paid: 900, history: ["2026-11-01 opening 900"], values: ["2026-12-15 1500"] },
    "Green Bond 2031": { value: 2_050, paid: 0, history: [], values: ["2026-12-15 2050"] },
    "Gamma Tech": { value: 150, paid: 0, history: [], values: ["2026-12-15 150"] },
  };
  await safe(book, phone);

  await test.step("combined: the trade corrected after the undo stays, and no other comes back", async () => {
    await sync.send(world, phone);
    await laptop.offline(false);
    await sync.startMerge(laptop);
    await expect(app.dialog(laptop).getByText("9 records deleted together on the other device")).toContainText("(8 to delete, 1 to keep)");
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  // 4 sold for 160 each, less the fee. The value was typed without that, and nobody knows how many
  // units the estimate stands for.
  book.holdings["Alpha Works"].history.push("2026-12-02 sell 4 x 160 fee 3");
  Object.assign(book.holdings["Alpha Works"], { value: null, units: null });
  book.balances["City Bank"] += 637;
  book.netWorth.Asha = (100_637 + 2_050) / 80 + 150;
  await safe(book, phone, laptop);

  const COINS = "13/12/2026,Buy,bitcoin,Bitcoin,2,3200,0,-6400.00,INR";
  await test.step("a file with a coin: on both while offline, combined, and on the phone a longer one and a price", async () => {
    world.services.coins.bitcoin = 45;
    await Promise.all([phone.offline(true), laptop.offline(true)]);
    for (const d of [phone, laptop]) {
      await app.startBrokerImport(d, "Big Broker", "coins.csv", file(COINS));
      await app.choice(d, "Type of Bitcoin").selectOption({ label: "Crypto" });
      await importIt(d, "Imported 1 transaction, with 1 new holding.");
      await world.minutes(1);
    }
    // Something of each device's own, or there would be nothing to combine.
    await app.addPerson(phone, "Ravi");
    await app.addPerson(laptop, "Mira");
    await combine();
    // Online again, the app asks for the price of the two coins by itself.
    await app.go(phone, "Investments");
    await expect(phone.page.getByText(/^Prices were refreshed by themselves on Dec 15, 2026.*: 1 updated, 0 unchanged/)).toBeVisible();
    await app.press(phone, "dismiss");
    await app.startBrokerImport(phone, "Big Broker", "more coins.csv", file(COINS, "14/12/2026,Buy,bitcoin,Bitcoin,1,3200,0,-3200.00,INR"));
    await importIt(phone, "Imported 1 transaction.");
    expect(await app.refreshPrices(phone, () => world.seconds(2))).toContain("Updated 0 \u00B7 1 unchanged \u00B7 skipped 2 dismiss");
  });
  // 3 coins of 45 dollars, bought for 3,200 rupees each. What is stored is the price that was read when
  // there were 2, and the app counts that for 3.
  const withCoins = structuredClone(book);
  withCoins.holdings.Bitcoin = { value: 3 * 45 * 80, paid: 9_600, units: 3, history: ["2026-12-13 buy 2 x 3200", "2026-12-14 buy 1 x 3200"], values: ["2026-12-15 7200"] };
  withCoins.netWorth.Asha += 135;
  await safe(withCoins, phone);

  await test.step("both files are undone on the phone, the older one first: the coin goes with them, and nothing of it counts", async () => {
    await app.undoImport(phone, "coins.csv");
    expect(await app.undoImport(phone, "more coins.csv")).toBe("Import undone. Took out 2 investment transactions and 1 holding.");
    await safe(book, phone);
    await sync.sent(world, phone);
    await laptop.reload();
    await expect.poll(() => app.said(laptop)).toContain(" 0 new 0 changed 2 removed ");
    await app.replace(laptop, "Replace with snapshot");
  });
  await safe(book, phone, laptop);
});
