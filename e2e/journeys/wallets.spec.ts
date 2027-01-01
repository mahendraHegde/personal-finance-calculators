// Crypto wallets that the app reads by their public address: what is in them counts once, at what
// it is worth today, and never less because one of the services that say so has a bad day.

import type { Device } from "../support/devices";
import * as app from "../support/screens";
import { type Book, type Position, safe, SOON, untilFixed } from "../support/safety";
import * as sync from "../support/sync";
import { expect, test, type World } from "../support/test";
import { EVM_WALLET, SECOND_SOLANA_WALLET, SOLANA_WALLET } from "../support/wallets";

const ETH = "ETH \u00B7 Base \u00B7 My Wallet";
const USDC = "USDC \u00B7 Base \u00B7 My Wallet";
const OP = "OP \u00B7 OP Mainnet \u00B7 My Wallet";
const NEW_USDC = "USDC \u00B7 OP Mainnet \u00B7 My Wallet";
const AAVE = "Aave \u00B7 Base \u00B7 My Wallet";
const SOL = "SOL \u00B7 Sol Wallet";
const DOLLARS = "USDC \u00B7 Sol Wallet";
const EARN = "Jupiter Earn USDC \u00B7 Sol Wallet";
const LOAN = "Jupiter Borrow SOL/USDC #7 \u00B7 Sol Wallet";
const KAMINO = "Kamino Lending SOL/USDC \u00B7 Sol Wallet";

const refresh = (world: World, d: Device): Promise<string> => app.refreshPrices(d, () => world.seconds(2));
/** The app says this about one of these holdings, once. The name of one can be the end of another's
 *  ("USDC" and "Jupiter Earn USDC"), and what it says about that one proves nothing. */
function tells(says: string, name: string, what: string): void {
  const longer = [ETH, USDC, OP, NEW_USDC, AAVE, SOL, DOLLARS, EARN, LOAN, KAMINO].filter((other) => other !== name && other.endsWith(name));
  const own = longer.reduce((text, other) => text.replaceAll(other, "another"), says).split(`${name}: `).slice(1);
  expect(own.map((rest) => rest.slice(0, what.length)), name).toEqual([what]);
}
/** The services that the refresh couldn't read, in any order. */
const outages = (says: string): string[] => (/ Wallets: (.*?)\. Those values were left as they were; try again later\./.exec(says)?.[1].split("; ") ?? []).sort();
type Wallet = Book & { holdings: Record<string, Position>; netWorth: { Asha: number } };
/** What the refresh of this day found, where it isn't as before. The app knows nothing of what was paid. */
function read(book: Wallet, day: string, values: Record<string, number>): void {
  for (const [name, value] of Object.entries(values)) {
    const position = (book.holdings[name] ??= { value, paid: 0, history: [], values: [] });
    position.value = value;
    position.values = [...position.values!.filter((line) => !line.startsWith(day)), `${day} ${value}`];
  }
}

/** Two wallets on 15 December, and what the app has to make of them. */
async function twoWallets(world: World, d: Device): Promise<Wallet> {
  const { wallets } = world.services;
  wallets.prices = { ETH: 2_000, WETH: 2_000, USDC: 1, OP: 1.5, SOL: 100, JUP: 0.5 };
  wallets.held[EVM_WALLET] = { Base: { ETH: 0.5, USDC: 250 }, "OP Mainnet": { OP: 100 }, "Aave on Base": { WETH: 1, USDC: -600 } };
  wallets.held[SOLANA_WALLET] = {
    // Less than a cent of JUP, which isn't worth a line of its own.
    Solana: { SOL: 10, USDC: 40, JUP: 0.001 },
    "Jupiter Earn": { USDC: 500 },
    "Jupiter Borrow": { SOL: 5, USDC: -200 },
    Kamino: { SOL: 900, USDC: -200 },
  };
  await app.addPerson(d, "Asha");
  await app.addWallet(d, "My Wallet", EVM_WALLET);
  await app.addWallet(d, "Sol Wallet", SOLANA_WALLET);
  const book: Wallet = { balances: {}, entries: {}, holdings: {}, netWorth: { Asha: 5_340 } };
  // 2,800 in the first: 0.5 x 2,000, 250, 100 x 1.5, and 2,000 lent out with 600 owed.
  // 2,540 in the second: 10 x 100, 40, 500, 5 x 100 with 200 owed, and 900 with 200 owed.
  read(book, "2026-12-15", { [ETH]: 1_000, [USDC]: 250, [OP]: 150, [AAVE]: 1_400, [SOL]: 1_000, [DOLLARS]: 40, [EARN]: 500, [LOAN]: 300, [KAMINO]: 700 });
  return book;
}

test("two wallets over some days: coins come and go, and some are left out, taken back and deleted", async ({ world }) => {
  const { wallets } = world.services;
  const phone = await world.device("phone");
  const book = await twoWallets(world, phone);
  const { holdings } = book;
  await test.step("the first refresh finds everything", async () => {
    expect(await refresh(world, phone)).toMatch(/^Updated 9 dismiss New from your wallets: /);
  });
  await safe(book, phone);

  await test.step("no second account reads the same wallet, also when the address is written in capitals", async () => {
    await app.fillWallet(phone, "Twice", `0x${EVM_WALLET.slice(2).toUpperCase()}`);
    await expect(app.dialog(phone)).toContainText('The account "My Wallet" already reads this wallet.');
    expect(await app.canSave(phone)).toBe(false);
    await app.close(phone);
  });

  await test.step("the next day: more of one coin, less of others, some gone, and a new one", async () => {
    await world.days(1);
    Object.assign(wallets.prices, { ETH: 2_200, WETH: 2_200, SOL: 90 });
    wallets.held[EVM_WALLET] = { Base: { ETH: 0.8, USDC: 100 }, "OP Mainnet": { USDC: 75 } };
    // Nothing is said any more about the dollars, neither those in the wallet nor those lent out.
    wallets.held[SOLANA_WALLET] = { Solana: { SOL: 12 }, "Jupiter Borrow": { SOL: 0, USDC: 0 }, Kamino: { SOL: 810, USDC: -200 } };
    await app.trade(phone, SOL, { type: "Update current value", amount: "1234" });
    const says = await refresh(world, phone);
    expect(says).toContain(`Updated 7 \u00B7 skipped 1 dismiss New from your wallets: ${NEW_USDC}.`);
    for (const [name, was] of [[AAVE, "$1,400.00"], [OP, "$150.00"], [LOAN, "$300.00"]]) tells(says, name, `the wallet holds none of it now, so it went from ${was} to $0.00.`);
    tells(says, SOL, "a value for today was entered by hand, not overwritten");
    expect(says).toContain("Sol Wallet 2 holdings, $540.00, not found in the wallet.");
  });
  const second = "2026-12-16";
  // 0.8 x 2,200 of ETH. SOL is as typed, and not 12 x 90.
  read(book, second, { [ETH]: 1_760, [USDC]: 100, [NEW_USDC]: 75, [OP]: 0, [AAVE]: 0, [LOAN]: 0, [KAMINO]: 610, [SOL]: 1_234 });
  // 1,760 + 100 + 75 + 1,234 + 610, and the 540 that nobody has said anything about yet.
  book.netWorth.Asha = 4_319;
  await safe(book, phone);

  await test.step("of the two that weren't found one is gone, and the other is somewhere else", async () => {
    await app.go(phone, "Investments");
    const main = phone.page.getByRole("main");
    // On other phones, or lower in the list, another one of these comes up there.
    await phone.frozen(async () => {
      await app.openHolding(phone, DOLLARS);
      for (const answer of ["Keep it at this value", "Stop tracking"]) await expect(app.button(app.dialog(phone), answer), `${answer} waits`).toBeDisabled(SOON);
    });
    await app.close(phone);
    await app.pressTwice(phone, main.getByText(DOLLARS, { exact: true }), app.button(app.dialog(phone), "It's gone"));
    await phone.reload();
    await app.go(phone, "Investments");
    await expect(main, "a double press on a line of the list only opens it").toContainText("2 holdings, $540.00, not found in the wallet.");
    await app.answerFor(phone, "Sol Wallet", { [DOLLARS]: "It's gone", [EARN]: "Keep it at this value" });
  });
  // Both answers are written down as the value of that day.
  read(book, second, { [DOLLARS]: 0, [EARN]: 500 });
  book.netWorth.Asha -= 40;
  await safe(book, phone);

  await test.step("the third day: what was typed yesterday gives way, and a coin that was gone is back", async () => {
    await world.days(1);
    wallets.held[SOLANA_WALLET].Solana = { SOL: 12, USDC: 60 };
    const says = await refresh(world, phone);
    // Ten by now, and the one that was kept isn't read.
    expect(says).toMatch(/^Updated 2 \u00B7 7 unchanged dismiss/);
    tells(says, DOLLARS, "is in the wallet again, so it counts as $60.00 again");
    // The other one was answered for, so it isn't asked about once more.
    expect(says).not.toContain("Wallet holdings to check");
  });
  // 12 x 90 of SOL. The others are worth what they were, so nothing is written for them.
  read(book, "2026-12-17", { [SOL]: 1_080, [DOLLARS]: 60 });
  book.netWorth.Asha += 1_080 - 1_234 + 60;
  await safe(book, phone);

  await test.step("a refresh takes long, and meanwhile one isn't followed any more and another gets a value by hand", async () => {
    wallets.held[EVM_WALLET] = { Base: { ETH: 0.9, USDC: 90 }, "OP Mainnet": { USDC: 80 } };
    let arrive: (() => void) | undefined = wallets.slow();
    const says = await app.refreshPrices(phone, async () => {
      if (arrive) {
        await expect.poll(() => wallets.waiting).toBeGreaterThan(0);
        await app.track(phone, ETH, "Stop tracking");
        await app.trade(phone, USDC, { type: "Update current value", amount: "111" });
        arrive();
        arrive = undefined;
      }
      await world.seconds(2);
    });
    expect(says).toBe("Updated 1 \u00B7 6 unchanged dismiss");
    // What came in today is gone again, and the next refresh doesn't bring that one back.
    wallets.held[EVM_WALLET].Base!.ETH = 0.8;
    expect(await refresh(world, phone)).not.toContain("New from your wallets");
  });
  // Only the third of the changes counts: the value typed stays, and so does the last one read of ETH.
  read(book, "2026-12-17", { [USDC]: 111, [NEW_USDC]: 80 });
  Object.assign(holdings[ETH], { value: null, stopped: true });
  book.netWorth.Asha += 111 - 100 + 80 - 75 - 1_760;
  await safe(book, phone);

  await test.step("it is followed again, and two others are deleted", async () => {
    await app.listHoldings(phone, "All (incl. closed)");
    await app.track(phone, ETH, "Track again");
    await app.listHoldings(phone, "Active (held)");
    await app.track(phone, LOAN, "Delete holding");
    await app.track(phone, KAMINO, "Delete holding");
  });
  Object.assign(holdings[ETH], { value: 1_760, stopped: false });
  delete holdings[LOAN];
  delete holdings[KAMINO];
  book.netWorth.Asha += 1_760 - 610;
  await safe(book, phone);

  await test.step("the refresh brings back the one that the wallet still has", async () => {
    expect(await refresh(world, phone)).toContain(`New from your wallets: ${KAMINO}.`);
  });
  read(book, "2026-12-17", { [KAMINO]: 610 });
  book.netWorth.Asha += 610;
  await safe(book, phone);

  await test.step("no wallet says what its coins cost, so they show no growth, and that is said", async () => {
    await app.go(phone, "Dashboard");
    await app.press(phone, /^Net worth over time/);
    const main = phone.page.getByRole("main");
    await expect(main.getByRole("term").filter({ hasText: /^Growth/ }).locator("xpath=following-sibling::dd")).toHaveText("$0.00");
    // Seven of the nine: two of them are worth nothing.
    await expect(main.getByText(/^Growth leaves out .+ and 2 more: the app doesn't know all you paid for them, so their value counts as money put in\.$/)).toBeVisible();
  });

  await test.step("a buy typed while the wallet can't be read leaves the growth open, and one of a day to come leaves a fund out", async () => {
    await app.trade(phone, ETH, { type: "Buy", date: "15/12/2026", units: "0.5", price: "2000" });
    // The browser itself notes such an answer in the console.
    phone.mayComplain(/the server responded with a status of 503/);
    wallets.allFail("down");
    await app.trade(phone, ETH, { type: "Buy", units: "0.1", price: "2200" });
    await app.addHolding(phone, { name: "Index fund", currency: "USD", kind: "Equity / ETF", cost: "300", since: "16/12/2026", value: "310" });
    await app.trade(phone, "Index fund", { type: "Buy", date: "25/12/2026", units: "1", price: "50" });
    await app.go(phone, "Dashboard");
    const main = phone.page.getByRole("main");
    await expect(main.getByRole("term").filter({ hasText: /^Growth/ }).locator("xpath=following-sibling::dd")).toHaveText("\u2014");
    await expect(main.getByText(`No growth is shown: the value of ${ETH} is from before a record that you added. Growth comes back once the wallet is read, or you add a new value, on the day of that record or later.`)).toBeVisible();
    await expect(main.getByText("Left out, as in your net worth: Index fund. It has a record dated after today, and no value counts before that day.")).toBeVisible();
  });
  // The wallet's last reading stays its value. The fund has none until the day of its last record.
  Object.assign(holdings[ETH], { paid: 1_220, units: 0.6, history: ["2026-12-15 buy 0.5 x 2000", "2026-12-17 buy 0.1 x 2200"] });
  holdings["Index fund"] = { value: null, paid: 350, units: null, history: ["2026-12-16 opening 300", "2026-12-25 buy 1 x 50"], values: ["2026-12-17 310"] };
  await safe(book, phone);
});

test("the services fail in several ways, and two devices read the same wallets on one day", async ({ world }) => {
  const { wallets } = world.services;
  const [phone, laptop] = [await world.device("phone"), await world.device("laptop")];
  const book = await twoWallets(world, phone);
  // The browser itself notes such an answer in the console.
  phone.mayComplain(/the server responded with a status of (503|429)/);

  await test.step("one service answers with an error at the first refresh", async () => {
    wallets.trouble = { "api.kamino.finance": "error" };
    const says = await refresh(world, phone);
    expect(says).toMatch(/^Updated 8 dismiss New from your wallets: /);
    // The total is 700 short, and nothing says so.
    await untilFixed("BUG-159", () => expect(says).toContain("Kamino"));
    wallets.trouble = {};
    expect(await refresh(world, phone)).toBe(`Updated 1 \u00B7 8 unchanged dismiss New from your wallets: ${KAMINO}. Each is a holding you can rename or re-class, or stop tracking from its details.`);
  });
  await sync.shareFrom(world, phone);
  await sync.join(world, laptop);
  await safe(book, phone, laptop);

  // The next day everything is worth something else, so a value that changes when it shouldn't shows.
  await world.days(1);
  const today = "2026-12-16";
  Object.assign(wallets.prices, { ETH: 2_200, WETH: 2_200, OP: 2, SOL: 90 });
  wallets.held[EVM_WALLET] = { Base: { ETH: 0.8, USDC: 100 }, "OP Mainnet": { OP: 80 }, "Aave on Base": { WETH: 1.5, USDC: -600 } };
  wallets.held[SOLANA_WALLET] = { Solana: { SOL: 12, USDC: 50 }, "Jupiter Earn": { USDC: 510 }, "Jupiter Borrow": { SOL: 5, USDC: -140 }, Kamino: { SOL: 800, USDC: -200 } };
  const onEvm = [ETH, USDC, OP, AAVE];
  const onSolana = [SOL, DOLLARS, EARN, LOAN, KAMINO];
  // The app asks for the exchange rates of the day by itself when it opens. They are no part of this.
  await expect.poll(async () => Object.values((await phone.stored()).fxRates).map((r) => r.date)).toContain(today);
  const before = await phone.stored();
  for (const how of ["down", "too often", "error", "empty", "cut"] as const) {
    await test.step(`all services fail: ${how}`, async () => {
      wallets.allFail(how);
      const says = await refresh(world, phone);
      // An empty answer about Solana can also be true, so there the app asks.
      const unread = how === "empty" ? onEvm : [...onEvm, ...onSolana];
      expect(says).toContain(`Updated 0 \u00B7 skipped ${unread.length} dismiss Wallets: `);
      expect(says).toContain("Those values were left as they were; try again later.");
      for (const name of unread) tells(says, name, "couldn't be read this time; value left as it was");
      if (how === "empty") expect(says).toContain("Sol Wallet 5 holdings, $2,540, not found in the wallet.");
      expect(await phone.stored()).toEqual(before);
    });
  }
  await safe(book, phone);

  await test.step("only the two lists of prices fail, so what is in the wallets is known and not what it is worth", async () => {
    wallets.trouble = { "coins.llama.fi": "too often", "api.jup.ag": "error" };
    const first = await refresh(world, phone);
    expect(first).toContain("Updated 1 \u00B7 skipped 8 dismiss Wallets: ");
    // The two coins in the wallet are said to have no price, and not that nobody could be asked.
    await untilFixed("BUG-159", () => expect(outages(first)).toContain("token prices unavailable"));
    wallets.trouble["api.jup.ag"] = "down";
    const says = await refresh(world, phone);
    expect(says).toContain("Updated 0 \u00B7 1 unchanged \u00B7 skipped 8 dismiss Wallets: ");
    expect(outages(says)).toEqual(["EVM token prices unavailable", "Jupiter Borrow unavailable", "Jupiter Earn unavailable", "token prices unavailable"]);
    // The empty answer before left a question about all five. The two coins were found now, and Kamino's
    // loan too, so it is only open for the two of Jupiter: 500 and 300.
    await untilFixed("BUG-161", () => expect(says).toContain("Sol Wallet 2 holdings, $800.00, not found in the wallet."));
    wallets.trouble = {};
  });
  // Kamino says itself what is there in dollars.
  read(book, today, { [KAMINO]: 600 });
  book.netWorth.Asha -= 100;
  await safe(book, phone);

  await test.step("two coins have no price", async () => {
    const { ETH: ether, SOL: sol, ...rest } = wallets.prices;
    wallets.prices = rest;
    const says = await refresh(world, phone);
    expect(says).toContain("Updated 5 \u00B7 1 unchanged \u00B7 skipped 3 dismiss");
    for (const [name, coins] of [[ETH, "0.8 ETH on Base"], [SOL, "12 SOL"], [LOAN, "5 SOL minus 140 USDC borrowed"]]) tells(says, name, `no price for ${coins}`);
    Object.assign(wallets.prices, { ETH: ether, SOL: sol });
  });
  // OP 80 x 2, and lent out 1.5 x 2,200 with 600 owed.
  read(book, today, { [USDC]: 100, [OP]: 160, [AAVE]: 2_700, [DOLLARS]: 50, [EARN]: 510 });
  // 1,000 + 1,000 + 300 of yesterday, and 100 + 160 + 2,700 + 50 + 510 + 600.
  book.netWorth.Asha = 6_420;
  await safe(book, phone);

  await test.step("one chain is down, and on another only the first of two computers", async () => {
    wallets.trouble = { "base-rpc.publicnode.com": "too often", "mainnet.base.org": "down", "optimism-rpc.publicnode.com": "empty" };
    Object.assign(wallets.held[EVM_WALLET], { Base: { ETH: 0.7, USDC: 130 }, "OP Mainnet": { OP: 90 }, "Aave on Base": {} });
    const says = await refresh(world, phone);
    expect(outages(says)).toEqual(["Aave on Base unavailable", "Base balances couldn't be read"]);
    expect(says).toContain("Updated 3 \u00B7 3 unchanged \u00B7 skipped 3 dismiss");
    wallets.trouble = {};
  });
  // 12 x 90, 5 x 90 with 140 owed, and 90 x 2. On Base nothing changed.
  read(book, today, { [SOL]: 1_080, [LOAN]: 310, [OP]: 180 });
  // 1,000 + 100 + 180 + 2,700, and 1,080 + 50 + 510 + 310 + 600.
  book.netWorth.Asha = 6_530;
  await safe(book, phone);

  await test.step("meanwhile the laptop reads the wallets too, and on both the same new one is added", async () => {
    // Google's sign-in ran out over night on both, so neither hears from the other.
    wallets.held[EVM_WALLET] = { Base: { ETH: 0.7, USDC: 130 }, "OP Mainnet": { OP: 90, USDC: 30 }, "Aave on Base": { WETH: 1.5, USDC: -600 } };
    wallets.held[SECOND_SOLANA_WALLET] = { Solana: { SOL: 3, JUP: 400 } };
    await app.addWallet(phone, "Sol One", SECOND_SOLANA_WALLET);
    await refresh(world, phone);
    await world.minutes(5);
    // One more coin was sold in these five minutes.
    wallets.held[EVM_WALLET].Base!.ETH = 0.6;
    await app.addWallet(laptop, "Sol Two", SECOND_SOLANA_WALLET);
    await refresh(world, laptop);
  });
  await test.step("combined, only the coin that was sold in between differs", async () => {
    await sync.signInAgain(phone);
    await sync.sent(world, phone);
    await sync.signInAgain(laptop);
    await sync.combineBoth(laptop);
    await expect(app.dialog(laptop)).toContainText("1 item differs between the two devices.");
    await sync.choose(laptop, ETH, "This device");
    await sync.finishMerge(laptop);
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  // 0.6 x 2,200 of ETH.
  read(book, today, { [ETH]: 1_320, [USDC]: 130, [NEW_USDC]: 30 });
  // Two accounts for one wallet: 3 x 90 and 400 x 0.5 are there twice, until somebody says which.
  for (const account of ["Sol One", "Sol Two"]) read(book, today, { [`SOL \u00B7 ${account}`]: 270, [`JUP \u00B7 ${account}`]: 200 });
  // 1,320 + 130 + 30 + 180 + 2,700, and 1,080 + 50 + 510 + 310 + 600, and twice 470.
  book.netWorth.Asha = 6_910 + 2 * 470;
  await safe(book, phone, laptop);

  let spare = "";
  await test.step("the app says that this wallet counts twice, and one of the two is let go", async () => {
    // Which account goes on reading it is the app's own choice.
    [, spare = ""] = /(Sol One|Sol Two) 2 holdings, .*? \$470\.00 counts twice now/.exec(await refresh(world, laptop)) ?? [];
    expect(spare).toBeTruthy();
    await app.press(laptop, `Answer for ${spare}`);
    await app.answer(laptop, /^Stop counting them/);
    await app.finish(laptop, "Save");
    for (const coin of ["SOL", "JUP"]) Object.assign(book.holdings[`${coin} \u00B7 ${spare}`], { value: null, stopped: true });
    await sync.sent(world, laptop);
    await sync.load(world, phone);
  });
  book.netWorth.Asha = 6_910 + 470;
  await safe(book, phone, laptop);

  await test.step("\"Count again\" pressed twice on the one that was let go only asks", async () => {
    await app.listHoldings(phone, "All (incl. closed)");
    await app.openHolding(phone, `SOL \u00B7 ${spare}`);
    const again = app.button(app.dialog(phone), "Count again");
    await app.pressSameSpot(phone, again, () => expect(app.button(app.dialog(phone), "Count both"), "the answer waits").toBeDisabled(SOON));
    await expect(app.button(app.dialog(phone), "Count both")).toBeEnabled();
    await expect(again, "a double press doesn't answer the question").toBeDisabled(SOON);
    await app.button(app.dialog(phone), "Leave it out").click();
    await expect(again).toBeEnabled();
    await again.press("Enter");
    await expect(app.button(app.dialog(phone), "Count both")).toBeEnabled();
    await phone.page.keyboard.press("Escape");
    await expect(app.dialog(phone), "Escape still closes the window").toHaveCount(0, SOON);
  });
  await safe(book, phone);
});
