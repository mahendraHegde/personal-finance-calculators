// What somebody types as a number (BUG-27), and the amount that arrives in a transfer between two
// currencies (BUG-26) or is charged for a price in another one (BUG-144). Every figure is worked out by hand.

import { readdirSync, readFileSync } from "node:fs";
import { signChanged, stepped } from "../src/components/retirement/format";
import { hasNoDecimals } from "../src/lib/money/currency";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { numberProblem, readNumber, unreadable } from "../src/lib/util/number";
import { fxEntry, movedAmount, transferEntry, type FxEntryInput, type StoredTransfer, type TransferEntryInput } from "../src/features/portfolio/domain/fx-entry";
import { validateFdInput } from "../src/features/portfolio/domain/holdings";
import { parseBands } from "../src/features/portfolio/domain/interest-terms";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import { createPortfolioStore } from "../src/features/portfolio/state/store";
import { DATE_ID, unreadableText, unreadBesideSave } from "../src/features/portfolio/ui/number-fields";
import { done, eq, ok, section } from "./_harness";

section("[27] a plain number is read, a comma never is");
{
  for (const [text, n] of [["1500", 1500], ["1500.50", 1500.5], [" 12 ", 12], ["-3.5", -3.5], ["+4", 4], [".5", 0.5], ["7.", 7], ["0", 0], ["1e-7", 1e-7], ["1.5E3", 1500]] as const) {
    eq(readNumber(text), n, `"${text}" is ${n}`);
    eq(numberProblem(text), undefined, `and says nothing under the field`);
  }
  const comma = "Type it without commas. Use . for decimals, like 1500.50";
  for (const text of ["1,500", "1,5", "1,50,000", "1.500,25", ","]) {
    eq(readNumber(text), null, `"${text}" isn't read, as 1500 or as 1.5`);
    eq(numberProblem(text), comma, "and the field says how to type it");
  }
  // `Number` reads some of these: 0x10 is 16 to it, and Infinity would be stored.
  for (const text of ["abc", "12abc", "1 500", "0x10", "Infinity", "NaN", "1e999", "--5", "1.2.3", "₹500", "-", "."]) {
    eq(readNumber(text), null, `"${text}" isn't a number`);
    eq(numberProblem(text), "Not a number", "and the field says so");
  }
  ok(readNumber("") === null && !unreadable("") && !unreadable("  "), "an empty field is empty, not wrong");
  // A stored figure opens in a form and is saved as the same figure.
  for (const n of [0.1 + 0.2, 1e-7, 123456789.123456, 5e21]) eq(readNumber(String(n)), n, `${n} stays itself through a form`);
}

section("[134] in a currency without decimals a point is refused too");
{
  // 1.500 is one thousand five hundred to one person and one and a half to another.
  const plain = "Type it without points or commas, like 1500";
  for (const text of ["1.500", "1.5", "1.500.000", "1500.", "1,500", "1.500,25"]) eq(numberProblem(text, true), plain, `"${text}" pesos isn't read`);
  for (const text of ["1500", "-1500", " 0 ", ""]) eq(numberProblem(text, true), undefined, `"${text}" is fine`);
  eq(numberProblem("abc", true), "Not a number", "and other text is no number there either");
  eq(["CLP", "JPY", "USD", "INR", "EUR"].filter(hasNoDecimals).join(), "CLP,JPY", "pesos and yen have no decimals");
}

section("[27] a rate below zero, on a keypad without a minus key");
{
  // The "+/−" button under the box: what is in the box before and after.
  for (const [was, is] of [["5", "-5"], ["-5", "5"], ["12.5", "-12.5"], [" 7 ", "-7"], ["+4", "-4"], ["", "-"], ["0", "-"], ["0.0", "-"], ["-", ""], ["1.", "-1."]] as const) eq(signChanged(was), is, `"${was}" becomes "${is}"`);
  eq(readNumber(`${signChanged("0")}2.5`), -2.5, "from 0: the minus, then the number");
  // Every rate without a lower limit has the button, and nothing else does: an age or an amount is never below 0.
  const dir = new URL("../src/components/", import.meta.url);
  const files = ["retirement_calculator.tsx", ...readdirSync(new URL("retirement/", dir)).filter((f) => f.endsWith(".tsx")).map((f) => `retirement/${f}`)];
  const fields = files.flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/<(?:NumberField|OptionalNumberField|NumberBox)\b[\s\S]*?\/>/g)].map((m) => m[0])).filter((x) => /(?:label|name)=["{]/.test(x) && !x.includes("name={typeof label"));
  const named = (x: string): string => /(?:label|name)=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(x)?.slice(1).find(Boolean) ?? "?";
  eq(fields.filter((x) => /\bsigned\b/.test(x)).map(named).sort().join(" | "), "Expected Inflation (%) | Growth % a year | Inflation % | Inflation % | Return % | Return % of ${group.label} | Target rate (%) near goal | Yearly increase %", "the rates that can be below zero");
  ok(fields.filter((x) => /\bsigned\b/.test(x)).every((x) => !/\bmin=/.test(x)), "none of them has a lower limit");
}

section("[27] beside Save: which field can't be read");
{
  eq(unreadableText(["Total cost"]), "“Total cost” can't be read as a number. Correct it and you can save.", "one field");
  eq(unreadableText(["Units", "Fee", "Units"]), "“Units” and “Fee” can't be read as numbers. Correct them and you can save.", "two fields, each once");
  // In a form with a date it stands beside the buttons, so it is short.
  const beside = (...fields: Array<[string, string]>) => unreadBesideSave(new Map(fields));
  const [since, date, units, fee]: Array<[string, string]> = [[`${DATE_ID}1`, "Since"], [`${DATE_ID}2`, "Date"], ["n1", "Units"], ["n2", "Fee"]];
  eq(beside([`${DATE_ID}1`, ""]).dates, "", "BUG-133: nothing while a date is being typed");
  eq(beside(date).dates, "“Date” needs a date like 31/12/2026.", "a date that can't be read");
  eq(beside(units, since, date).dates, "“Since” and “Date” need dates like 31/12/2026.", "all the dates");
  eq(beside(date, [`${DATE_ID}3`, "Date"]).dates, "“Date” needs a date like 31/12/2026.", "each name once");
  eq(beside(since, units, fee).number, "“Units” can't be read as a number.", "of the numbers the first: each says it at its field too");
}

section("[27] set quantity held: what the form doesn't show stays");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.saveHolding({ id: "h", name: "Index Fund", personId: "shared", assetClass: "equity", currency: "INR", incomeMode: "accumulating" });
  await store.saveHoldingEvent({ id: "o", holdingId: "h", date: "2025-02-01", type: "opening", units: 10, amount: 5000, fee: 12, note: "from the statement", importedAs: ["row1"] });
  await store.setOpeningPosition("h", { units: 11, cost: 5500, date: "2025-02-01" });
  const [o, ...more] = store.getState().holdingEvents;
  eq(more.length, 0, "still one opening");
  eq(`${o.id}|${o.units}|${o.amount}|${o.fee}|${o.note}|${o.importedAs?.join()}`, "o|11|5500|12|from the statement|row1", "with its fee, its note and the row of the file it stands for");
  ok(!(store.getState().settings.deletions ?? []).some((d) => d.collection === "importedAs"), "and the row isn't recorded as given up, which made the next import add it again");
}

section("[27] your own exchange rate goes only when you empty it");
{
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.setFxOverride("INR", 83);
  for (const bad of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
    let said = "";
    await store.setFxOverride("INR", bad).catch((e: Error) => (said = e.message));
    ok(said.includes("Your rate stays as it was"), `${bad} is refused`);
    eq(store.getState().settings.fxOverrides?.INR, 83, "and the rate stays 83");
  }
  await store.setFxOverride("INR", null);
  eq(store.getState().settings.fxOverrides?.INR, undefined, "emptied: the live rate is back");
}

section("[27] forms that check a number for themselves use the same reading");
{
  const fd = { isNew: true, principal: 1000, startDate: "2026-01-01", ratePct: 7, maturityDate: "2027-01-01", today: "2026-12-24" };
  ok(validateFdInput({ ...fd, tenure: "1,2" }).tenure !== undefined, "a tenure of 1,2 is refused");
  eq(validateFdInput({ ...fd, tenure: "12" }).tenure, undefined, "12 is fine");
  const bands = parseBands([{ upTo: "1,00,000", ratePct: "3" }, { upTo: "", ratePct: "4" }]);
  ok(bands.error !== undefined && bands.bands === undefined, "a balance band up to 1,00,000 is refused");
  eq(stepped("0.2", 0.1), "0.3", "an arrow key adds without a tail");
  eq(stepped("99", 1, 0, 99), "99", "and stops at the most the box takes");
  eq(stepped("", -1, 0), "0", "and at the least");
}

section("[27] no field reads typed text its own way");
{
  // In the screens, `Number(text)` reads "" as 0 and "1,5" as NaN, and a browser's own number box
  // gives "" for text it can't read. What reads files and pasted cells isn't a screen's field.
  const src = new URL("../src/", import.meta.url);
  const screens = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx"));
  ok(screens.length > 40, "(the screens are found)");
  for (const f of screens) {
    const code = readFileSync(new URL(f, src), "utf8");
    if (/type="number"|parseFloat\(|Number\.isFinite\(Number\(|replace\(\/,\/g/.test(code.replace(/^\s*(\/\/|\*|\{\/\*).*$/gm, ""))) ok(false, `${f} reads typed numbers by itself`);
  }
  ok(true, "every screen looked through");
}

// Sent 8000 INR, 95.50 USD arrived: 0.0119375 USD for one rupee.
const stored: StoredTransfer = { from: "INR", to: "USD", sent: 8000, received: 95.5 };
const at = (x: Partial<TransferEntryInput>): ReturnType<typeof transferEntry> =>
  transferEntry({ amount: "8000", from: "INR", to: "USD", rateTyped: null, receivedTyped: null, stored, liveRate: 0.0125, dayRate: 0.012, ...x });

section("[26] opened and saved without a change, a transfer stays as it is");
{
  const same = at({});
  eq(same.received, 95.5, "95.50 arrived, not 100 by today's rate");
  eq(`${same.shownRate}|${same.shownReceived}|${same.by}|${same.ok}`, "0.0119375|95.5|stored|true", "and that is what the form shows");
  // Figures a rate can't give back to the cent: 1/3 of a unit each, and one far below a cent.
  for (const [sent, received] of [[3, 1], [7, 0.01], [1234.56, 9876.54], [99999.99, 0.33], [0.01, 1000000.01], [8000, 12.3456]]) {
    eq(at({ amount: String(sent), stored: { ...stored, sent, received } }).received, received, `${sent} sent, ${received} received: the same after a save`);
  }
  eq(at({ amount: "8000.0" }).received, 95.5, "typing the same amount another way changes nothing");
  const none = at({ stored: { ...stored, received: 0 } });
  eq(`${none.ok}|${none.received}|${none.shownReceived}`, "true|0|0", "stored with 0 received, as an old import could: it can be saved again, with another note or category");
  eq(at({ amount: "9000", stored: { ...stored, received: 0 } }).ok, false, "but not with another amount sent, as what arrived can't follow from 0");
}

section("[26] the amount received follows the amount sent, by the rate the transfer was saved with");
{
  eq(at({ amount: "16000" }).received, 191, "twice the rupees, twice the dollars: 95.50 × 2 = 191");
  eq(at({ amount: "4000" }).received, 47.75, "half: 47.75");
  eq(at({ amount: "8001" }).received, 95.51, "one rupee more: 95.5119375, to the cent 95.51");
  eq(at({ amount: "16000" }).shownRate, "0.0119375", "the rate stays the transfer's own");
  eq(at({ amount: "16000", liveRate: null, dayRate: null }).received, 191, "with no live rate too");
  eq(at({ amount: "8000" }).received, 95.5, "changed and changed back: 95.50 again");
  ok(!at({ amount: "" }).ok && !at({ amount: "8,000" }).ok && at({ amount: "8,000" }).received === undefined, "an amount that can't be read gives no received amount to save");
  ok(!at({ amount: "0.1" }).ok, "so little that nothing would arrive can't be saved");
}

section("[26] until the owner types the rate or what arrived");
{
  const typed = at({ amount: "16000", receivedTyped: "180" });
  eq(`${typed.received}|${typed.shownRate}|${typed.by}`, "180|0.01125|typed", "180 arrived: 180, at 0.01125");
  eq(at({ amount: "24000", receivedTyped: "180" }).received, 180, "and it stays 180 when the amount sent changes after it");
  const rate = at({ amount: "16000", rateTyped: "0.012" });
  eq(`${rate.received}|${rate.shownRate}|${rate.by}`, "192|0.012|rate", "a rate of 0.012: 192");
  eq(at({ amount: "10000", rateTyped: "0.012" }).received, 120, "and the typed rate goes on when the amount changes: 120");
  ok(!at({ receivedTyped: "95,5" }).ok && !at({ rateTyped: "0,012" }).ok, "with a comma neither can be saved");
  ok(!at({ receivedTyped: "" }).ok && !at({ receivedTyped: "0" }).ok, "nor can an emptied box, or 0");
  eq(at({ rateTyped: "83.77" }).warning, "inverted", "the rate the other way round is said");
}

section("[26] another account, and back");
{
  const dirham = at({ to: "AED", liveRate: 0.046 });
  eq(`${dirham.received}|${dirham.by}`, "368|live", "to an account in dirhams: today's rate, 8000 × 0.046 = 368, never the 95.50 of the dollars");
  eq(at({}).received, 95.5, "back to the dollars: 95.50 again");
  eq(at({ from: "AED", liveRate: 0.27 }).received, 2160, "sent from a dirham account: 8000 × 0.27 = 2160");
  ok(!at({ to: "AED", liveRate: null }).ok, "with no rate for the pair, what arrived has to be typed");
}

section("[26] a transfer with no amount received (joined by an import) keeps none");
{
  const none = at({ stored: { ...stored, received: undefined } });
  ok(none.received === undefined && none.ok && none.by === "none", "saved without one, as it was: it goes on counting at the rate of its day");
  eq(none.shownReceived, "96", "and the form shows what that is: 8000 × 0.012 = 96");
  eq(at({ stored: { ...stored, received: undefined }, amount: "16000" }).received, undefined, "with another amount too");
  eq(at({ stored: { ...stored, received: undefined }, receivedTyped: "95.5" }).received, 95.5, "until what arrived is typed");
}

section("[26] a new transfer starts from today's rate, as before");
{
  const fresh = at({ stored: undefined });
  eq(`${fresh.received}|${fresh.by}|${fresh.ok}`, "100|live|true", "8000 × 0.0125 = 100");
}

section("[132] moved to an account in another currency: the same money, not the same number");
{
  eq(movedAmount("8000", 0.0125), "100", "8000 rupees at 0.0125 are 100 dollars");
  eq(movedAmount("1001", 0.0125), "12.51", "to the cent: 12.5125");
  eq(movedAmount("8000", null), "", "without a rate the amount has to be typed");
  eq(movedAmount("8,000", 0.0125) + "|" + movedAmount("", 0.0125), "8,000|", "what can't be read stays, for the field to say so");
}

// 80 EUR paid, 102.40 USD charged: 1.28 dollars for one euro, where today's rate is 1.25.
const paidIn = (x: Partial<FxEntryInput>): ReturnType<typeof fxEntry> =>
  fxEntry({ amount: "80", rateOverride: null, chargedOverride: null, stored: { paid: 80, charged: 102.4 }, liveRate: 1.25, ...x });

section("[144] opened and saved without a change, what a price in another currency cost stays as it is");
{
  const same = paidIn({});
  eq(`${same.charged}|${same.shownCharge}|${same.shownRate}|${same.stored}`, "102.4|102.4|1.28|true", "102.40, not 100 by today's rate");
  // Figures a rate can't give back to the cent.
  for (const [paid, charged] of [[3, 1], [7, 0.01], [1234.56, 9876.54], [99999.99, 0.33], [80, 12.3456]]) {
    eq(paidIn({ amount: String(paid), stored: { paid, charged } }).charged, charged, `${paid} paid, ${charged} charged: the same after a save`);
  }
  eq(paidIn({ amount: "80.0" }).charged, 102.4, "typing the same price another way changes nothing");
  eq(paidIn({ liveRate: null }).charged, 102.4, "nor does a rate that isn't known today");
}

section("[144] the charge follows the price, by the rate it was saved with");
{
  eq(paidIn({ amount: "96" }).charged, 122.88, "96 x 1.28 = 122.88");
  eq(paidIn({ amount: "40" }).charged, 51.2, "half the price, half the charge");
  eq(paidIn({ amount: "96", liveRate: null }).charged, 122.88, "also when no rate is known today");
  eq(paidIn({ amount: "90", stored: { paid: 80, charged: 101.37 } }).charged, 114.04, "to the cent: 90 x 101.37 / 80 = 114.04125");
  const empty = paidIn({ amount: "" });
  eq(`${empty.charged}|${empty.shownCharge}|${empty.shownRate}`, "null||1.28", "without a price there is no charge to save, and the rate stays");
  eq(paidIn({ amount: "0.001" }).charged, null, "nor is there when it comes to less than a cent");
}

section("[144] until the owner types the rate or the charge");
{
  const charge = paidIn({ amount: "96", chargedOverride: "121" });
  eq(`${charge.charged}|${charge.shownRate}|${charge.stored}`, "121|1.2604167|false", "121 for 96: 1.26041666...");
  eq(paidIn({ amount: "80", chargedOverride: "121" }).charged, 121, "and it stays 121 when the price changes after it, also back to the stored one");
  const rate = paidIn({ amount: "96", rateOverride: "1.3" });
  eq(`${rate.charged}|${rate.shownRate}|${rate.stored}`, "124.8|1.3|false", "96 x 1.3 = 124.80");
  eq(paidIn({ rateOverride: "1.3" }).charged, 104, "a typed rate counts for the stored price too: 80 x 1.3 = 104");
  ok(paidIn({ chargedOverride: "" }).charged === null && paidIn({ rateOverride: "" }).charged === null, "an emptied box is typed as well: nothing to save");
}

section("[144] without a usable stored charge, today's rate counts, as before");
{
  const fresh = paidIn({ stored: undefined });
  eq(`${fresh.charged}|${fresh.stored}`, "100|false", "80 x 1.25 = 100");
  eq(paidIn({ stored: { paid: 80, charged: 0 } }).charged, null, "a stored charge of 0 isn't replaced without a word");
  eq(paidIn({ amount: "96", stored: { paid: 80, charged: 0 } }).charged, 120, "but no other price can follow from it: 96 x 1.25 = 120");
}

done();
