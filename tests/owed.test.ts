// What is owed on a card or loan (BUG-01): the sign the account form stores, the question about an
// amount saved without its minus, and what an answer does to the balances, net worth and the card
// payments auto-pay records. Expected figures are worked out by hand in the comments.

import { diffCollections } from "../src/lib/sync/diff";
import { formatDate, formatMoney } from "../src/lib/util/format";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { isAutopayTransaction } from "../src/features/portfolio/domain/autopay";
import { balanceChecks } from "../src/features/portfolio/domain/balance-checks";
import { isAssetAccount, totalReturn } from "../src/features/portfolio/domain/networth";
import {
  answerStands,
  isUnsaid,
  needsSide,
  openingAfterTypeChange,
  openingSide,
  openingText,
  openingToSave,
  openingUnreadable,
  signTurns,
  withAnswer,
  type OpeningSide,
} from "../src/features/portfolio/domain/owed";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, AccountType, Transaction } from "../src/features/portfolio/model/types";
import { SHARED } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { composeAccountExtras } from "../src/features/portfolio/ui/helpers";
import { figuresOf } from "../src/features/portfolio/ui/merge-figures";
import { describeChanges, humanField, showValue } from "../src/features/portfolio/ui/merge-labels";
import { effectLines, openingEffect } from "../src/features/portfolio/ui/opening-effect";
import { done, eq, near, ok, section } from "./_harness";

const TYPES: AccountType[] = ["bank", "cash", "creditcard", "brokerage", "crypto", "fd", "realestate", "liability"];
const account = (type: AccountType, openingBalance?: number, more: Partial<Account> = {}): Account => ({
  id: "A", name: "Account", type, currency: "INR", personId: "p1", ...(openingBalance === undefined ? {} : { openingBalance }), ...more,
});

/** What Save stores for `a` opened in the form, with `edit` typed, picked or chosen there. */
function saved(a: Account, edit: { text?: string; side?: OpeningSide; type?: AccountType } = {}): Account {
  let text = openingText(a);
  let side = openingSide(a);
  const type = edit.type ?? a.type;
  if (isAssetAccount(a) !== isAssetAccount({ type })) ({ text, side } = openingAfterTypeChange(text, side, !isAssetAccount({ type }), a));
  text = edit.text ?? text;
  side = edit.side ?? side;
  const extras = composeAccountExtras({
    type, openingBalance: text, openingSide: side, openingDate: a.openingBalanceDate ?? "",
    interestEnabled: false, interestRate: "", interestFreq: "quarterly",
    autopayEnabled: false, fromAccountId: "", statementDay: "", dueDay: "", dueNextMonth: false, today: "2026-12-23",
  });
  return { ...a, type, ...extras };
}

section("[owed] typing a debt: a plain number under \"I owe this\" is stored below 0");
{
  for (const type of ["creditcard", "liability"] as const) {
    eq(openingSide(undefined), "owe", `a new ${type} starts on "I owe this"`);
    eq(saved(account(type), { text: "5000" }).openingBalance, -5000, `${type}: 5000 is a debt of 5,000`);
    eq(saved(account(type), { text: "-5000" }).openingBalance, -5000, `${type}: -5000 typed the old way is the same debt, not money`);
    eq(saved(account(type), { text: "1240.55" }).openingBalance, -1240.55, `${type}: with its decimals`);
  }
  const credit = saved(account("creditcard"), { text: "300", side: "favour" });
  eq(`${credit.openingBalance}|${credit.openingInFavour}`, "300|true", "in my favour: above 0, and marked as said");
  eq(saved(account("creditcard"), { text: "-300", side: "favour" }).openingBalance, 300, "a minus typed under in my favour is dropped too");
  eq(isUnsaid(credit), false, "what was just said in the form isn't asked about");
  eq(isUnsaid(saved(account("liability"), { text: "5000" })), false, "nor a debt");
  const bank = saved(account("bank"), { text: "-100" });
  eq(`${bank.openingBalance}|${bank.openingInFavour}`, "-100|undefined", "a bank account keeps the sign as typed, with no mark");
}

section("[owed] empty, zero, and text that isn't a number");
{
  for (const side of ["owe", "favour", "unsaid"] as const) {
    eq(openingToSave("", side), undefined, `${side}, empty: nothing stored`);
    eq(openingToSave("   ", side), undefined, `${side}, spaces: nothing stored`);
    ok(Object.is(openingToSave("0", side), 0), `${side}, 0: stored as 0, not as minus 0`);
  }
  eq(saved(account("creditcard"), { text: "0", side: "favour" }).openingInFavour, undefined, "0 in my favour leaves no mark");
  eq(saved(account("creditcard"), { text: "", side: "favour" }).openingInFavour, undefined, "nor does an empty amount");
  eq(["5000,50", "1,00,000", "abc", "Infinity"].map(openingUnreadable).join(","), "true,true,true,true", "a comma, letters or infinity: the form says so instead of dropping the debt");
  eq(["", " ", "0", "5000.50", " 12 ", "-5000"].map(openingUnreadable).join(","), "false,false,false,false,false,false", "empty text and numbers are fine");
}

section("[owed] editing only the name keeps the opening balance as stored, to the last decimal");
{
  const amounts = [undefined, 0, 5000, -5000, 1234.56, -1234.56, 0.1 + 0.2, -(0.1 + 0.2), 99999999999.99, -99999999999.99, -1e-7, -1e21];
  let kept = 0;
  let told = 0;
  for (const type of TYPES) {
    for (const n of amounts) {
      const a = account(type, n, { openingBalanceDate: n === undefined ? undefined : "2026-01-01" });
      const b = saved(a);
      if (Object.is(b.openingBalance, a.openingBalance) && b.openingInFavour === undefined && isUnsaid(a) === isUnsaid(b)) kept++;
      else console.error(`    ${type} ${n} became ${b.openingBalance}`);
      if (!isAssetAccount(a) && !needsSide(openingSide(a), b.openingBalance, a)) told++;
    }
  }
  eq(kept, 96, "8 types with 12 amounts each: every one unchanged, and asked about as before");
  eq(told, 24, "and a card's or loan's Save is never blocked for it");
  eq([account("liability", -1234.56), account("creditcard", 300), account("bank", -100), account("liability")].map(openingText).join("|"), "1234.56|300|-100|", "a card or loan opens on the size alone, a bank account with its sign, and nothing stored on an empty field");
  const said = account("creditcard", 300, { openingInFavour: true });
  eq(JSON.stringify(saved(said)), JSON.stringify({ ...said }), "one marked in your favour keeps its mark");
}

section("[owed] changing the type: the amount never changes sign unseen");
{
  // An overdrawn bank account that is really a loan, and one with money in it.
  eq(JSON.stringify(openingAfterTypeChange("-5000", "owe", true)), '{"text":"5000","side":"owe"}', "bank -5,000 to loan: 5,000 under I owe this");
  eq(saved(account("bank", -5000), { type: "liability" }).openingBalance, -5000, "…saved as the same -5,000");
  eq(JSON.stringify(openingAfterTypeChange("5000", "owe", true)), '{"text":"5000","side":"unsaid"}', "bank 5,000 to loan: neither side is picked for you");
  eq(needsSide("unsaid", 5000, account("bank", 5000)), true, "…and Save waits for one");
  eq(saved(account("bank", 5000), { type: "liability", side: "owe" }).openingBalance, -5000, "…I owe this: a debt");
  eq(saved(account("bank", 5000), { type: "liability", side: "favour" }).openingBalance, 5000, "…in my favour: as it was");
  eq(["", "0"].map((t) => openingAfterTypeChange(t, "unsaid", true).side).join(","), "owe,owe", "nothing in it: I owe this, as on a new one");
  // The other way: the number comes back with its sign.
  eq(saved(account("liability", -5000), { type: "bank" }).openingBalance, -5000, "loan 5,000 owed to bank: -5,000, overdrawn");
  eq(openingAfterTypeChange("5000", "owe", false).text, "-5000", "…and the field shows the minus");
  const turned = saved(account("creditcard", 300, { openingInFavour: true }), { type: "bank" });
  eq(`${turned.openingBalance}|${turned.openingInFavour}`, "300|undefined", "a card in your favour to bank: 300, and the mark goes");
  // There and back.
  for (const [text, side] of [["5000", "owe"], ["300", "favour"], ["700", "unsaid"]] as const) {
    const there = openingAfterTypeChange(text, side, false);
    const back = openingAfterTypeChange(there.text, there.side, true);
    eq(`${back.text} ${back.side}`, `${text} ${side}`, `${side}: to bank and back is the same`);
  }
  // A bank account with 5,000, turned into a loan, "I owe this" picked, and turned back.
  eq(JSON.stringify(openingAfterTypeChange("5000", "owe", false, account("bank", 5000))), '{"text":"5000","side":"unsaid"}', "bank to loan, I owe this, and back: the 5,000 it had, not 5,000 overdrawn");
  eq(openingAfterTypeChange("6000", "owe", false).text, "-6000", "an amount typed on the way keeps the side it was given");
  eq(openingAfterTypeChange("700", "owe", false, account("creditcard", 700)).text, "-700", "a card answered on the way to bank keeps the answer");
  eq(saved(account("creditcard", 700), { type: "liability" }).openingBalance, 700, "card to loan with 700 nobody has said the way of: kept");
  eq(needsSide("unsaid", 700, account("creditcard", 700)), false, "…and Save isn't blocked");
  eq(needsSide("unsaid", 800, account("creditcard", 700)), true, "but an amount changed to 800 needs a side");
  eq(needsSide("unsaid", -800, account("creditcard", 700)), false, "unless it was typed with a minus, which says it");
  eq(needsSide("unsaid", 700, undefined), true, "with no stored account behind it, too");
  eq([needsSide("owe", 800, account("creditcard", 700)), needsSide("favour", 800, account("creditcard", 700))].join(","), "false,false", "a picked side is enough");
  eq([signTurns(5000, -5000), signTurns(-5000, 1), signTurns(-5000, -1), signTurns(0, -5000), signTurns(undefined, -5000), signTurns(5000, undefined)].join(","), "true,true,false,false,false,false", "what the form warns about: a debt becoming money, or the other way");
}

section("[owed] who is asked: a card or loan with an amount above 0 that nobody has confirmed");
{
  eq(TYPES.filter((t) => isUnsaid(account(t, 5000))).join(","), "creditcard,liability", "only cards and loans");
  eq([undefined, 0, -5000, Number.NaN, Number.POSITIVE_INFINITY].map((n) => isUnsaid(account("liability", n))).join(","), "false,false,false,false,false", "not with nothing, 0, a debt, or no real number");
  eq(isUnsaid(account("liability", 0.01)), true, "the smallest amount is asked about");
  eq(isUnsaid(account("liability", 5000, { archived: true })), true, "an archived one too: net worth counts it");
  eq(isUnsaid(account("liability", 5000, { openingInFavour: true })), false, "not once it is said to be in their favour");
  eq([false, "yes", 1].map((v) => isUnsaid(account("liability", 5000, { openingInFavour: v as unknown as boolean }))).join(","), "true,true,true", "anything but true (a hand-edited backup) is no answer");
  const a = account("liability", 5000.25, { openingBalanceDate: "2026-01-01" });
  eq(JSON.stringify(withAnswer(a, true)), JSON.stringify({ ...a, openingBalance: -5000.25 }), "yes: the sign turns, nothing else changes");
  eq(JSON.stringify(withAnswer(a, false)), JSON.stringify({ ...a, openingInFavour: true }), "no: the amount stays, with the mark");
  eq([withAnswer(a, true), withAnswer(a, false)].map(isUnsaid).join(","), "false,false", "neither is asked again");
}

/** A store with a bank of 50,000 and `more`, in rupees, with 80 rupees and 4 dirhams to a dollar. */
async function household(more: Account[], transactions: Transaction[] = []): Promise<PortfolioStore> {
  const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
  await store.savePerson({ id: "p1", name: "Asha" });
  await store.savePerson({ id: "p2", name: "Ravi" });
  await store.saveSettings({ displayCurrency: "INR" });
  await store.cacheFxRates({ base: "USD", rates: { USD: 1, INR: 80, AED: 4 } });
  await store.saveAccount({ id: "B", name: "Bank", type: "bank", currency: "INR", personId: "p1", openingBalance: 50000, openingBalanceDate: "2026-01-01" });
  for (const a of more) await store.saveAccount(a);
  for (const t of transactions) await store.saveTransaction(t);
  return store;
}
const entry = (id: string, date: string, type: Transaction["type"], accountId: string, amount: number, more: Partial<Transaction> = {}): Transaction => ({
  id, date, type, accountId, personId: "p1", amount, currency: "INR", updatedAt: "", ...more,
});
const effectOf = (store: PortfolioStore, id: string, day: string, owed = true) => {
  const state = store.getState();
  return openingEffect(state, withAnswer(state.accounts.find((a) => a.id === id)!, owed), day);
};
/** Answers the question for real, lets auto-pay catch up, and gives the figures the app then shows. */
async function answered(store: PortfolioStore, id: string, day: string): Promise<{ total: number; balance: (id: string) => number }> {
  const a = store.getState().accounts.find((x) => x.id === id)!;
  ok(await store.answerOpening(id, a.openingBalance!, true), "(the answer is stored)");
  await store.reconcileAutopay(day);
  const f = figuresOf(store.getState(), day);
  return { total: f.total, balance: (x) => f.balances.get(x) ?? 0 };
}

section("[owed] a home loan of 5,00,000 typed as a plain number, 10,000 of it repaid");
{
  const store = await household(
    [account("liability", 500000, { id: "L", name: "Home loan", openingBalanceDate: "2026-01-01" })],
    [entry("r", "2026-02-01", "transfer", "B", 10000, { transferToAccountId: "L", personId: SHARED })],
  );
  // Bank 50,000 - 10,000 = 40,000. The loan reads 500,000 + 10,000 = 510,000 as money: 550,000.
  eq(figuresOf(store.getState(), "2026-03-01").total, 550000, "before: net worth 5,50,000, which counts the loan as money");
  const e = effectOf(store, "L", "2026-03-01");
  // Owed: -500,000 + 10,000 = -490,000. Net worth 40,000 - 490,000 = -450,000, 1,000,000 less.
  eq([e.before, e.after, e.netWorth].join("|"), "510000|-490000|-1000000", "5,10,000 in your favour becomes 4,90,000 owed, net worth 10,00,000 lower");
  eq(
    effectLines(e).join(" / "),
    "Its balance goes from ₹5,10,000 in your favour to ₹4,90,000 owed. / Net worth goes down by ₹10,00,000: the amount stops counting as money you have, and counts as a debt.",
    "and that is what is said before the answer, with nothing about card payments",
  );
  const s0 = store.getState();
  const returns = (s: typeof s0) => {
    const r = totalReturn([], new Map(), s.accounts, s.transactions, "INR", () => s.fx, "2026-03-01");
    return `${r.value}|${r.xirr}`;
  };
  const checks = (s: typeof s0): string => JSON.stringify(balanceChecks(s.accounts, s.transactions, [], []));
  const was = [returns(s0), checks(s0)].join("|");
  const now = await answered(store, "L", "2026-03-01");
  eq([now.total, now.balance("L"), now.balance("B")].join("|"), "-450000|-490000|40000", "answered yes: net worth -4,50,000, the loan 4,90,000 owed, the bank as it was");
  eq([returns(store.getState()), checks(store.getState())].join("|"), was, "the total return and the balance checks don't change");
}

section("[owed] entries on the other side of zero from the opening balance");
{
  // A card opened with 5,000 (typed as money) and 8,000 spent: it reads 3,000 owed, and is 13,000.
  const store = await household([account("creditcard", 5000, { id: "C", name: "Card" })], [entry("s", "2026-02-01", "expense", "C", 8000)]);
  ok(isUnsaid(store.getState().accounts.find((a) => a.id === "C")!), "it is asked about, though the card already reads as owed");
  const e = effectOf(store, "C", "2026-03-01");
  eq([e.before, e.after, e.netWorth].join("|"), "-3000|-13000|-10000", "3,000 owed becomes 13,000 owed");
  eq(effectLines(e)[0], "Its balance goes from ₹3,000 owed to ₹13,000 owed.", "said so");
  // A loan of 5,000 with 8,000 paid back: 3,000 in your favour, from an opening typed right.
  const over = await household([account("liability", -5000, { id: "L" })], [entry("p", "2026-02-01", "transfer", "B", 8000, { transferToAccountId: "L" })]);
  // Bank 50,000 - 8,000 = 42,000, and the 3,000: 45,000.
  eq(figuresOf(over.getState(), "2026-03-01").total, 45000, "a loan paid back by 3,000 too much counts as money: the sign decides, not the type");
  eq(over.getState().accounts.some(isUnsaid), false, "and isn't asked about: its opening balance is a debt");
}

section("[owed] archived, shared, in another currency, or with no exchange rate");
{
  const store = await household([
    account("liability", 1000, { id: "S", personId: SHARED, archived: true }),
    account("liability", 1000, { id: "D", currency: "AED" }),
    account("liability", 1000, { id: "F", name: "Loan F", currency: "CHF" }),
  ]);
  // 50,000 + 1,000 + 1,000 dirhams (1,000 / 4 x 80 = 20,000) = 71,000. No rate for francs: left out.
  eq(figuresOf(store.getState(), "2026-03-01").total, 71000, "before: 71,000");
  eq(effectOf(store, "S", "2026-03-01").netWorth, -2000, "shared and archived, 1,000: net worth 2,000 lower");
  eq(effectOf(store, "D", "2026-03-01").netWorth, -40000, "1,000 dirhams: 40,000 rupees lower");
  const f = effectOf(store, "F", "2026-03-01");
  eq(f.netWorth, null, "no rate for francs: no figure for net worth");
  eq(effectLines(f)[1], "Net worth leaves this account out, now and after: there is no exchange rate from CHF to INR.", "and it says why");
  eq((await answered(store, "S", "2026-03-01")).total, 69000, "the shared one answered yes: 69,000");
}

// A card whose statement closes on the 10th and is paid from the bank on the 25th, with 500 spent on
// the 5th of each month from January to August. Auto-pay ran all along.
const AUTOPAY = { fromAccountId: "B", statementDay: 10, dueDay: 25, since: "2026-01-01" };
const MONTHS = ["01", "02", "03", "04", "05", "06", "07", "08"];
const TODAY = "2026-08-28";
async function cardWith(opening: number, more: Partial<Account> = {}): Promise<PortfolioStore> {
  const store = await household(
    [account("creditcard", opening, { id: "C", name: "Card", openingBalanceDate: "2026-01-01", autopay: AUTOPAY }), account("bank", undefined, { id: "USD", currency: "USD" })],
    MONTHS.map((m) => entry(`s${m}`, `2026-${m}-05`, "expense", "C", 500)),
  );
  await store.reconcileAutopay(TODAY);
  if (Object.keys(more).length > 0) await store.saveAccount({ ...store.getState().accounts.find((a) => a.id === "C")!, ...more });
  await store.reconcileAutopay(TODAY);
  return store;
}
const paid = (store: PortfolioStore): string =>
  store.getState().transactions.filter(isAutopayTransaction).map((t) => `${t.date.slice(5)}:${t.amount}`).sort().join(" ");

section("[owed] a card with auto-pay, 5,000 typed as a plain number: no payment was ever recorded");
{
  const store = await cardWith(5000);
  // 5,000 - 8 x 500 = 1,000 left "in your favour": no statement ever owed anything.
  eq(paid(store), "", "(no payments)");
  const e = effectOf(store, "C", TODAY);
  // Owed 5,000: January's statement is 5,500, the next seven 500 each: 9,000 paid from the bank.
  eq([e.before, e.after, e.netWorth, e.added.length, e.changed.length, e.removed.length].join("|"), "1000|0|-10000|8|0|0", "eight past payments would be added, and the card is paid up");
  eq(e.payers.map((p) => `${p.name} ${p.before} ${p.after} ${p.interest}`).join(), "Bank 50000 41000 0", "the bank goes from 50,000 to 41,000");
  eq(
    effectLines(e).join(" / "),
    [
      "Its balance goes from ₹1,000 in your favour to ₹0.00.",
      "Net worth goes down by ₹10,000 in all, with the card payments below.",
      `Auto-pay adds 8 card payments for past statements, dated ${formatDate("2026-01-25")} to ${formatDate("2026-08-25")}.`,
      "Bank, which pays the card, goes from ₹50,000 to ₹41,000.",
      "If Bank already matches your bank today, you made up for this some other way (an entry, or a balance correction). Delete that one afterwards, or it counts twice.",
    ].join(" / "),
    "all of it said before the answer",
  );
  const before = figuresOf(store.getState(), TODAY).total;
  const now = await answered(store, "C", TODAY);
  eq(paid(store), "01-25:5500 02-25:500 03-25:500 04-25:500 05-25:500 06-25:500 07-25:500 08-25:500", "answered yes: the payments are the ones a debt typed right would have had");
  eq([before - now.total, now.balance("B"), now.balance("C")].join("|"), "10000|41000|0", "and the figures are the ones that were said");
  const right = await cardWith(-5000);
  eq(paid(store), paid(right), "the same payments as a card typed as owed from the start");
}

section("[owed] a card with auto-pay, 2,000 typed as a plain number: some payments are recorded");
{
  const store = await cardWith(2000);
  // The 2,000 covered January to April; from May each statement owed its 500. Bank 48,000.
  eq(paid(store), "05-25:500 06-25:500 07-25:500 08-25:500", "(four payments)");
  const e = effectOf(store, "C", TODAY);
  // Owed 2,000: January's statement is 2,500, and February to April owe their 500 each. Those four get
  // the payment they would have had (BUG-93). From May nothing changes.
  eq([e.before, e.after, e.netWorth, e.changed.length, e.removed.length].join("|"), "0|0|-4000|0|0", "no recorded payment changes or goes");
  eq(e.added.join(" "), "2026-01-25 2026-02-25 2026-03-25 2026-04-25", "January to April get theirs");
  eq(effectLines(e)[0], "Its balance stays ₹0.00.", "the card stays paid up");
  eq(effectLines(e)[2], `Auto-pay adds 4 card payments for past statements, dated ${formatDate("2026-01-25")} to ${formatDate("2026-04-25")}.`, "the added payments are named");
  const now = await answered(store, "C", TODAY);
  const typedRight = "01-25:2500 02-25:500 03-25:500 04-25:500 05-25:500 06-25:500 07-25:500 08-25:500";
  eq(paid(store), typedRight, "answered yes: that is what is recorded, as if it had been typed as owed");
  eq([now.balance("B"), now.balance("C"), now.total].join("|"), "44000|0|44000", "the bank 48,000 - 4,000 = 44,000");

  // A yes by mistake: the form's "It's in my favour" gives back every payment and balance.
  await store.saveAccount({ ...store.getState().accounts.find((a) => a.id === "C")!, openingBalance: 2000, openingInFavour: true });
  await store.reconcileAutopay(TODAY);
  eq(`${paid(store)} | ${figuresOf(store.getState(), TODAY).total}`, "05-25:500 06-25:500 07-25:500 08-25:500 | 48000", "turned back in the form: the payments and net worth from before the answer");

  // Auto-pay turned off, or the card archived, since: payments already recorded still follow.
  for (const [how, more] of [["auto-pay off", { autopay: undefined }], ["archived", { archived: true }]] as const) {
    const s = await cardWith(2000, more);
    const x = effectOf(s, "C", TODAY);
    eq([x.changed.length, x.added.length, x.payers[0]?.after, x.nextFrom].join("|"), "1|0|44000|", `${how}: the recorded payment follows its statement, and none is promised`);
    const y = await answered(s, "C", TODAY);
    eq([y.balance("B"), y.balance("C")].join("|"), "44000|0", `${how}: as said`);
  }
}

section("[owed] a card whose auto-pay changes nothing in the past");
{
  const later = await cardWith(5000, { autopay: { ...AUTOPAY, since: TODAY } });
  const e = effectOf(later, "C", TODAY);
  eq([e.before, e.after, e.added.length, e.payers.length, e.nextFrom].join("|"), "1000|-9000|0|0|Bank", "auto-pay just turned on: 9,000 owed, nothing in the past");
  eq(effectLines(e)[2], "Auto-pay takes what is owed from Bank with the next card payment.", "and the next payment takes it");
  for (const [how, more] of [["auto-pay off", { autopay: undefined }], ["archived", { archived: true }], ["paid from an account that is gone", { autopay: { ...AUTOPAY, fromAccountId: "gone" } }], ["paid from an account in another currency", { autopay: { ...AUTOPAY, fromAccountId: "USD" } }]] as const) {
    const x = effectOf(await cardWith(5000, more), "C", TODAY);
    eq([x.after, x.added.length, x.nextFrom, effectLines(x).length].join("|"), "-9000|0||2", `${how}: owed on the card, with nothing said about payments`);
  }
}

section("[owed] the paying account earns interest: the estimate follows its lower balance");
{
  // 7.3% a year is 0.02% a day. The 5,000 leaves the bank on 25 January: by 4 February, ten days
  // later, the bank earned 5,000 x 0.0002 x 10 = 10 less.
  const store = await household([
    account("creditcard", 5000, { id: "C", name: "Card", openingBalanceDate: "2026-01-01", autopay: AUTOPAY }),
  ]);
  await store.saveAccount({ ...store.getState().accounts.find((a) => a.id === "B")!, interest: { ratePct: 7.3, frequency: "annually" } });
  const e = effectOf(store, "C", "2026-02-04");
  near(e.payers[0].interest, -10, 1e-9, "10 less interest");
  near(e.netWorth ?? 0, -10010, 1e-9, "net worth: 2 x 5,000 and the 10 of interest");
  ok(effectLines(e)[3].endsWith(", with ₹10.00 less estimated interest."), "said with the bank's balance");
}

section("[owed] the other way in the form: a card stored as owed that is really in your favour");
{
  const store = await cardWith(-5000);
  const card = store.getState().accounts.find((a) => a.id === "C")!;
  const e = openingEffect(store.getState(), { ...card, openingBalance: 5000, openingInFavour: true }, TODAY);
  // The eight payments (9,000) paid for a debt that wasn't there: they go, and the bank has 50,000.
  eq([e.before, e.after, e.netWorth, e.removed.length, e.payers[0].after].join("|"), "0|1000|10000|8|50000", "eight payments go, net worth 10,000 higher");
  eq(effectLines(e)[1], "Net worth goes up by ₹10,000 in all, with the card payments below.", "said as going up");
  ok(effectLines(e).some((l) => l.startsWith("Auto-pay removes 8 card payments")), "and the payments that go are said");
  ok(!effectLines(e).some((l) => l.startsWith("If Bank already matches")), "with no word about counting twice: the bank goes up");
}

section("[owed] a bank account with money in it turned into a loan that is owed");
{
  const store = await household([]);
  const bank = store.getState().accounts[0];
  const e = openingEffect(store.getState(), { ...bank, type: "liability", openingBalance: -50000 }, "2026-03-01");
  eq(effectLines(e)[0], "Its balance goes from ₹50,000 to ₹50,000 owed.", "each side in the words of its own type");
}

section("[owed] other edits saved with the side: the date, the currency, and a payment due but not recorded yet");
{
  // One charge of 500 in June, auto-pay since June. Owed 5,000 since January, June's statement is
  // 5,500. Owed only from 20 August, June's is still the 500, and the 5,000 is on no statement yet.
  const store = await household(
    [account("creditcard", 5000, { id: "C", name: "Card", openingBalanceDate: "2026-01-01", autopay: { ...AUTOPAY, since: "2026-06-01" } })],
    [entry("june", "2026-06-05", "expense", "C", 500)],
  );
  const card = store.getState().accounts.find((a) => a.id === "C")!;
  const dated = (openingBalanceDate: string) => {
    const e = openingEffect(store.getState(), { ...card, openingBalance: -5000, openingBalanceDate }, TODAY);
    return [e.after, e.added.length, e.payers[0].after].join("|");
  };
  eq(dated("2026-01-01"), "0|1|44500", "dated 1 January: paid in June, the bank 50,000 - 5,500");
  eq(dated("2026-08-20"), "-5000|1|49500", "dated 20 August: 500 paid in June, and 5,000 still owed");

  // 5,00,000 rupees in your favour saved as 5,00,000 dollars owed, at 80: 5,00,000 + 4,00,00,000.
  const loans = await household([account("liability", 500000, { id: "L" })]);
  const loan = loans.getState().accounts.find((a) => a.id === "L")!;
  const inDollars = openingEffect(loans.getState(), { ...loan, openingBalance: -500000, currency: "USD" }, "2026-03-01");
  eq(inDollars.netWorth, -40500000, "another currency too: both sides at their own rate");
  eq(effectLines(inDollars)[0], `Its balance goes from ₹5,00,000 in your favour to ${formatMoney(500000, "USD")} owed.`, "each figure in its own currency");
  // There is no rate for pounds: net worth counted the 5,00,000 and then leaves the account out.
  const inPounds = openingEffect(loans.getState(), { ...loan, openingBalance: -500000, currency: "GBP" }, "2026-03-01");
  eq(effectLines(inPounds)[1], "Net worth goes down by ₹5,00,000: it leaves this account out from now on, as there is no exchange rate from GBP to INR.", "to a currency with no rate");
  await loans.saveAccount({ ...loan, currency: "GBP" });
  const fromPounds = openingEffect(loans.getState(), { ...loan, openingBalance: -500000 }, "2026-03-01");
  eq(effectLines(fromPounds)[1], "Net worth goes down by ₹5,00,000: it left this account out until now, as there is no exchange rate from GBP to INR.", "from one");

  // 2,000 in your favour, and the payments due from May on not recorded yet (the app wasn't opened).
  // Those four were coming anyway, so they aren't put down to the answer: the bank is at 48,000
  // before it. Owed 2,000, January pays 2,500 and each later month 500: 6,000, so 44,000.
  const late = await household(
    [account("creditcard", 2000, { id: "C", name: "Card", openingBalanceDate: "2026-01-01", autopay: AUTOPAY })],
    MONTHS.map((m) => entry(`s${m}`, `2026-${m}-05`, "expense", "C", 500)),
  );
  eq(paid(late), "", "(nothing recorded yet)");
  const e = effectOf(late, "C", TODAY);
  eq([e.payers[0].before, e.payers[0].after, e.netWorth, e.added.length, e.changed.length].join("|"), "48000|44000|-4000|4|0", "the figures are the ones after auto-pay catches up, before and after, and January to April are what the answer adds");
}

section("[owed] a bank account opened at 500, saved as 500 overdrawn with interest turned on");
{
  // 1,00,500 for 100 days at 7.3% a year (0.02% a day) with 500 overdrawn instead: 99,500 x 0.0002 x
  // 100 = 1,990 of interest, less the 1,000 the amount moves by: up 990, and not because of the 500.
  const store = await household([account("bank", 500, { id: "S", openingBalanceDate: "2026-01-01" })], [entry("in", "2026-01-01", "income", "S", 100000)]);
  const s = store.getState().accounts.find((a) => a.id === "S")!;
  const e = openingEffect(store.getState(), { ...s, openingBalance: -500, interest: { ratePct: 7.3, frequency: "annually" } }, "2026-04-11");
  near(e.interest, 1990, 1e-6, "the interest is told apart");
  near(e.netWorth ?? 0, 990, 1e-6, "net worth 990 higher");
  eq(effectLines(e)[1], "Net worth goes up by ₹990.00 in all, with the change in its estimated interest.", "and the interest is named, not the amount");
}

section("[owed] what was answered is said for as long as it is what is stored");
{
  const loan = account("liability", 5000);
  const yes = withAnswer(loan, true);
  const no = withAnswer(loan, false);
  eq([answerStands(yes, true), answerStands(no, false)].join(","), "true,true", "right after the answer");
  eq([answerStands(no, true), answerStands(yes, false)].join(","), "false,false", "not once it was turned the other way");
  eq([answerStands(loan, true), answerStands(loan, false)].join(","), "false,false", "nor when the amount is back as it was, with no mark");
  eq([answerStands({ ...yes, type: "bank" }, true), answerStands({ ...yes, openingBalance: undefined }, true), answerStands(undefined, true)].join(","), "false,false,false", "nor on a bank account, with no amount, or deleted");
}

section("[owed] a balance that can't be worked out");
{
  const store = await household([account("liability", 5000, { id: "L" })], [entry("x", "2026-02-01", "expense", "L", Number.NaN)]);
  eq(effectLines(effectOf(store, "L", "2026-03-01")).join(" / "), "Its balance can't be worked out today (an entry has no amount), so net worth leaves it out.", "said plainly, with no wrong figure");
}

section("[owed] two tabs open on the same question");
{
  const storage = createMemoryStorage(SCHEMA);
  const one = await createPortfolioStore(storage);
  await one.savePerson({ id: "p1", name: "Asha" });
  await one.saveAccount(account("liability", 5000, { id: "L" }));
  await one.saveAccount(account("creditcard", 700, { id: "C" }));
  const two = await createPortfolioStore(storage);
  const at = (s: PortfolioStore, id: string) => s.getState().accounts.find((a) => a.id === id)!;
  eq(await one.answerOpening("L", 5000, true), true, "the first tab says I owe it");
  const version = one.getState().version;
  eq(await two.answerOpening("L", 5000, true), false, "the second tab's yes, a moment later, is not a second flip");
  eq(await two.answerOpening("L", 5000, false), false, "nor does a no undo it");
  eq(await two.reloadIfChangedElsewhere(), true, "(the second tab reloads)");
  eq(`${at(two, "L").openingBalance}|${at(two, "L").openingInFavour}`, "-5000|undefined", "5,000 owed, in both");
  eq(two.getState().version, version, "and the answers that no longer applied wrote nothing");
  // The amount changed in one tab while the other asks about the old one.
  await one.saveAccount({ ...at(one, "C"), openingBalance: 900 });
  eq(await two.answerOpening("C", 700, true), false, "an answer about 700 isn't used for 900");
  await two.reloadIfChangedElsewhere();
  eq(at(two, "C").openingBalance, 900, "the 900 stands");
  // Two answers on the same tab at once (a double tap): one counts.
  const both = await Promise.all([two.answerOpening("C", 900, false), two.answerOpening("C", 900, true)]);
  eq(both.join(","), "true,false", "the first answer counts");
  eq(`${at(two, "C").openingBalance}|${at(two, "C").openingInFavour}`, "900|true", "900 in your favour");
  eq(await two.answerOpening("gone", 1, true), false, "an account deleted meanwhile: nothing to answer");
}

section("[owed] the merge and the review of another device's changes say it in words");
{
  const ctx = { name: () => undefined, record: () => undefined };
  const loan = { ...account("liability", 5000) };
  eq(showValue("openingBalance", 5000, loan as never, ctx), "₹5,000 in your favour", "one copy has it in your favour");
  eq(showValue("openingBalance", -5000, loan as never, ctx), "-₹5,000 owed", "the other as owed");
  eq(showValue("openingBalance", 5000, account("bank", 5000) as never, ctx), "₹5,000", "a bank account's amount has no word");
  eq(humanField("openingInFavour"), '"in your favour" answer', "the answer has a name");
  eq(describeChanges(["openingBalance", "openingInFavour"]), 'the opening balance and "in your favour" answer', "in a sentence too");
  eq([true, undefined].map((v) => showValue("openingInFavour", v, loan as never, ctx)).join("|"), "yes|no", "and a missing one reads no");
  const changed = (a: Account): number => diffCollections([loan], [a]).modified.length;
  eq([changed({ ...loan, openingInFavour: false }), changed({ ...loan, openingInFavour: true })].join(","), "0,1", "to a sync, off is the same as missing, and an answer is a change");
}

done();
