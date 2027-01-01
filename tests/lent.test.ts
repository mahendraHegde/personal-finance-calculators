// Money lent (backlog B27): a cash account with `lentTo` is what someone owes you. The figures
// below are worked out by hand from the entries listed with them.

import { exposureParts, exposureRows } from "../src/features/portfolio/domain/exposure";
import { firstOwnAccount, isLentAccount, isRecordOnly, lastRepayment, lastRepayments, lentEffect, lentEntry, lentNote, lentToSave, recordOnlyToSave, UNTRACKED_CASH, type LentAction } from "../src/features/portfolio/domain/lent";
import { accountBalances, accountReturnFlows, netWorth, totalReturn } from "../src/features/portfolio/domain/networth";
import { flowSummary } from "../src/features/portfolio/domain/transactions";
import { describeChanges, humanField, showValue } from "../src/features/portfolio/ui/merge-labels";
import type { Account, Holding, HoldingEvent, Transaction } from "../src/features/portfolio/model/types";
import type { FxTable } from "../src/lib/money/currency";
import { buildImportPreview, type PortfolioSnapshot } from "../src/utils/portfolioImport";
import { done, eq, near, section } from "./_harness";

const inr: FxTable = { base: "INR", rates: { INR: 1 } };
const bank: Account = { id: "B", name: "Savings", type: "bank", currency: "INR", personId: "p1", openingBalance: 100000, openingBalanceDate: "2026-01-01" };
const lent: Account = { id: "L", name: "Lent to Ravi", type: "cash", currency: "INR", personId: "p1", lentTo: "Ravi" };

section("[lent] which accounts are money lent, and what the form stores");
{
  eq(isLentAccount(lent), true, "a cash account with a name: money lent");
  eq(isLentAccount({ ...lent, lentTo: "  " }), false, "a blank name: plain cash");
  eq(isLentAccount({ ...lent, lentTo: undefined }), false, "no name: plain cash");
  eq(isLentAccount({ ...lent, type: "bank" }), false, "a bank account with a name: not money lent (only cash reads it)");
  eq(isLentAccount({ ...lent, lentTo: 5 as unknown as string }), false, "a name that isn't text (a hand-edited backup): plain cash");
  eq(lentToSave("cash", "  Ravi "), "Ravi", "the form stores the name trimmed");
  eq(lentToSave("cash", "   "), undefined, "nothing typed: nothing stored");
  eq(lentToSave("bank", "Ravi"), undefined, "typed, then the type changed from cash: dropped");
  eq(lentToSave("bank", " Ravi ", true), "Ravi", "an account that already had the name (an older copy made it a bank account): kept");
  eq(lentToSave("bank", "  ", true), undefined, "kept until it is cleared");
  eq(humanField("lentTo"), "lent to", "a merge names the field");
}

section("[lent] the entry each choice records");
{
  const base = { lent, amount: 5000, date: "2026-03-10", note: "", id: "t" };
  const shape = (t: Transaction | undefined): string =>
    t
      ? [t.type, t.accountId, t.transferToAccountId ?? "-", t.amount, t.currency, t.personId, t.excludeFromReports ? "out-of-reports" : "in-reports", t.categoryId ?? "-", t.note].join("|")
      : "none";
  eq(shape(lentEntry({ ...base, action: "lend", other: bank })), "transfer|B|L|5000|INR|shared|in-reports|-|Lent to Ravi", "lend from the bank: a transfer into the lent account");
  eq(shape(lentEntry({ ...base, action: "repay", other: bank })), "transfer|L|B|5000|INR|shared|in-reports|-|Repaid by Ravi", "a repayment into the bank: a transfer out of it");
  eq(
    shape(lentEntry({ ...base, action: "lend", other: UNTRACKED_CASH })),
    "income|L|-|5000|INR|p1|out-of-reports|-|Lent to Ravi in cash",
    "lend from cash the app doesn't track: on the lent account only, out of reports",
  );
  eq(
    shape(lentEntry({ ...base, action: "repay", other: UNTRACKED_CASH })),
    "expense|L|-|5000|INR|p1|out-of-reports|-|Repaid by Ravi in cash",
    "repaid in cash the app doesn't track: out of the lent account only, out of reports",
  );
  eq(
    shape(lentEntry({ ...base, action: "forgive", other: UNTRACKED_CASH, categoryId: "gifts" })),
    "expense|L|-|5000|INR|p1|in-reports|gifts|Forgiven: what Ravi still owed",
    "forgive: spending in the chosen category",
  );
  eq(shape(lentEntry({ ...base, action: "forgive", other: bank })), "expense|L|-|5000|INR|p1|in-reports|-|Forgiven: what Ravi still owed", "forgive ignores the account choice, uncategorized when none is picked");
  // Lent or repaid in cash carries a mark of its own, so it is never taken for a balance correction.
  const marked = (action: "lend" | "repay" | "forgive", other: Account | typeof UNTRACKED_CASH) => lentEntry({ ...base, action, other })?.lentCash;
  eq([marked("lend", UNTRACKED_CASH), marked("repay", UNTRACKED_CASH)].join(), "true,true", "in cash, both ways: marked");
  eq([marked("lend", bank), marked("repay", bank), marked("forgive", UNTRACKED_CASH)].map(String).join(), "undefined,undefined,undefined", "a transfer, or forgiving: no mark");
  eq(lentEntry({ ...base, action: "repay", other: bank, note: "  June " })?.note, "June", "a note typed is kept, trimmed");
  eq(shape(lentEntry({ ...base, action: "lend", other: bank, amount: 0 })), "none", "nothing for 0");
  eq(shape(lentEntry({ ...base, action: "lend", other: bank, amount: -5 })), "none", "nothing for a negative amount");
  eq(shape(lentEntry({ ...base, action: "lend", other: bank, amount: Number.NaN })), "none", "nothing for a broken amount");
  eq(lentNote("repay", "account", "Ravi"), "Repaid by Ravi", "the standard note names who paid");
}

section("[lent] balances, net worth and reports through a year of lending");
{
  // 1 Jan: the bank holds 100,000. 1 Jan: 50,000 lent from the bank. 10 Mar: 10,000 paid back
  // into the bank. 2 Jun: 5,000 more paid back. Ravi owes 35,000; the bank has 65,000; net
  // worth stays 100,000 throughout.
  const t = (id: string, action: "lend" | "repay" | "forgive", other: Account | typeof UNTRACKED_CASH, amount: number, date: string, categoryId?: string): Transaction =>
    lentEntry({ action, lent, other, amount, date, note: "", id, categoryId })!;
  const year: Transaction[] = [t("a", "lend", bank, 50000, "2026-01-01"), t("b", "repay", bank, 10000, "2026-03-10"), t("c", "repay", bank, 5000, "2026-06-02")];
  const worth = (txns: Transaction[]) => {
    const balances = accountBalances([bank, lent], txns);
    return { balances, nw: netWorth({ accounts: [bank, lent], balances, holdings: [], holdingValues: new Map(), fx: inr }) };
  };
  const y = worth(year);
  eq(`${y.balances.get("L")}|${y.balances.get("B")}`, "35000|65000", "Ravi owes 35,000; the bank has 65,000");
  eq(y.nw.total, 100000, "net worth unchanged by lending and repayments: 100,000");
  eq(`${y.nw.owedToYou}|${y.nw.byAssetClass.cash}`, "35000|65000", "the allocation shows 35,000 owed to you, and only the bank as cash");
  eq(lastRepayment("L", year), "2026-06-02", "last paid back on 2 Jun");
  eq(lastRepayment("L", year.slice(0, 1)), "", "nothing paid back yet after the loan alone");
  const flows = (txns: Transaction[]) => flowSummary(txns, "INR", () => inr);
  eq(JSON.stringify(flows(year)), JSON.stringify({ income: 0, expense: 0, net: 0 }), "no income or spending from any of it");

  // 5 Jul: 2,000 more lent in cash the app never saw: Ravi owes 37,000 and net worth rises to
  // 102,000. 1 Aug: 1,000 paid back in cash: 36,000 owed, net worth 101,000. Still no income or
  // spending.
  const cash = [...year, t("d", "lend", UNTRACKED_CASH, 2000, "2026-07-05"), t("e", "repay", UNTRACKED_CASH, 1000, "2026-08-01")];
  const c = worth(cash);
  eq(`${c.balances.get("L")}|${c.nw.total}`, "36000|101000", "cash lent and repaid outside the app: 36,000 owed, net worth 101,000");
  eq(JSON.stringify(flows(cash)), JSON.stringify({ income: 0, expense: 0, net: 0 }), "cash lent or repaid: still no income or spending");
  eq(lastRepayment("L", cash), "2026-08-01", "a repayment in cash counts as paid back");
  eq(lastRepayment("L", cash.slice(0, 4)), "2026-06-02", "lending more in cash on 5 Jul isn't paying back");

  // 1 Sep: the remaining 36,000 forgiven as a gift: nothing owed, net worth 65,000, and 36,000 of
  // spending. It isn't a repayment.
  const all = [...cash, t("f", "forgive", UNTRACKED_CASH, 36000, "2026-09-01", "gifts")];
  const f = worth(all);
  eq(`${f.balances.get("L")}|${f.nw.total}|${f.nw.owedToYou}`, "0|65000|0", "forgiven: nothing owed, net worth 65,000, no owed slice");
  eq(JSON.stringify(flows(all)), JSON.stringify({ income: 0, expense: 36000, net: -36000 }), "the forgiven 36,000 is spending");
  eq(lastRepayment("L", all), "2026-08-01", "forgiving isn't paying back");
  // Several lent accounts in one pass: each gets its own day, and one never paid back is missing.
  const other: Transaction = { id: "o", date: "2026-07-01", type: "transfer", accountId: "L2", transferToAccountId: "B", personId: "shared", amount: 10, currency: "INR", updatedAt: "" };
  const both = lastRepayments(["L", "L2", "L3"], [...all, other]);
  eq(`${both.get("L")}|${both.get("L2")}|${both.has("L3")}`, "2026-08-01|2026-07-01|false", "one pass, per account: 1 Aug for Ravi, 1 Jul for the other, none for the third");
  eq([...both.keys()].sort().join(","), "L,L2", "only the accounts asked about (not the bank, whose transfers also go out)");
  // An entry ticked "For reporting only" doesn't move the balance, so it isn't a repayment.
  eq(lastRepayment("L", [...year, { ...t("g", "repay", bank, 100, "2026-10-01"), excludeFromBalance: true }]), "2026-06-02", "a reporting-only entry isn't a repayment");
  // Overpaid: a balance below zero is not an asset slice.
  const over = worth([t("a", "lend", bank, 1000, "2026-01-01"), t("b", "repay", bank, 1500, "2026-02-01")]);
  eq(`${over.balances.get("L")}|${over.nw.owedToYou}`, "-500|0", "paid back 500 more than lent: nothing owed to you");
  // In another currency: 1,000 dollars lent, with 0.0125 dollars to the rupee, is 80,000 rupees
  // owed (1,000 / 0.0125), not 1,000.
  const usdLent: Account = { ...lent, id: "U", currency: "USD", openingBalance: 1000, openingBalanceDate: "2026-01-01" };
  const usd = netWorth({ accounts: [bank, usdLent], balances: accountBalances([bank, usdLent], []), holdings: [], holdingValues: new Map(), fx: { base: "INR", rates: { INR: 1, USD: 0.0125 } } });
  eq(`${usd.owedToYou}|${usd.total}`, "80000|180000", "1,000 dollars lent: 80,000 rupees owed; net worth 1,00,000 + 80,000");
  // The same account without a name is plain cash in the allocation.
  const plain = netWorth({ accounts: [bank, { ...lent, lentTo: undefined }], balances: y.balances, holdings: [], holdingValues: new Map(), fx: inr });
  eq(`${plain.owedToYou}|${plain.byAssetClass.cash}`, "0|100000", "without the name it is cash, as before");
}

section("[lent] the retirement import leaves money lent out, and says so");
{
  const snapshot: PortfolioSnapshot = {
    people: [{ id: "p1", name: "Asha" }],
    fxRates: [{ id: "r", date: "2026-01-01", base: "INR", rates: { INR: 1 } }],
    settings: undefined,
    accounts: [bank, lent],
    transactions: [lentEntry({ action: "lend", lent, other: bank, amount: 30000, date: "2026-02-01", note: "", id: "a" })!],
    holdings: [],
    holdingEvents: [],
  };
  const preview = buildImportPreview(snapshot, "all", "2026-11-24");
  near(
    preview.groups.reduce((t, g) => t + g.amount, 0),
    70000,
    1e-6,
    "only the bank's 70,000 is retirement money (100,000 less 30,000 lent)",
  );
  eq(
    preview.skipped.map((s) => `${s.name}: ${s.reason}`).join(" / "),
    "Lent to Ravi · Asha: it is money lent to Ravi, owed to you rather than money to retire on",
    "the lent 30,000 is listed as left out, with the reason",
  );
  // Overpaid: 30,000 lent and 30,500 paid back. Left out, with its own reason.
  const repaid = lentEntry({ action: "repay", lent, other: bank, amount: 30500, date: "2026-03-01", note: "", id: "b" })!;
  const over = buildImportPreview({ ...snapshot, transactions: [...snapshot.transactions, repaid] }, "all", "2026-11-24");
  eq(
    over.skipped.map((s) => `${s.name}: ${s.reason}`).join(" / "),
    "Lent to Ravi · Asha: it is money lent to Ravi, paid back INR 500.00 more than lent, and not money to retire on",
    "paid back 500 more than lent: left out, saying so",
  );
  near(over.groups.reduce((t, g) => t + g.amount, 0), 100500, 1e-6, "the bank's 1,00,500 counts (1,00,000 less 30,000 plus 30,500)");
  const plain = buildImportPreview({ ...snapshot, accounts: [bank, { ...lent, lentTo: undefined }] }, "all", "2026-11-24");
  near(plain.groups.reduce((t, g) => t + g.amount, 0), 100000, 1e-6, "without the name it is cash and counts, as before");
  const only = buildImportPreview({ ...snapshot, accounts: [bank, { ...lent, lentRecordOnly: true }] }, "all", "2026-11-24");
  eq(JSON.stringify(only), JSON.stringify(preview), "kept as a record only: left out the same way, with the same reason");
}

const record: Account = { ...lent, lentRecordOnly: true };

section("[lent] record only: which accounts net worth leaves out");
{
  eq(isRecordOnly(record), true, "money lent with the tick: a record only");
  eq(isRecordOnly(lent), false, "no tick stored: it counts, as before");
  eq(isRecordOnly({ ...record, lentRecordOnly: false }), false, "off: it counts");
  eq(isRecordOnly({ ...record, lentRecordOnly: "yes" as unknown as boolean }), false, "anything but true (a hand-edited backup): it counts");
  eq(isRecordOnly({ ...record, lentTo: "  " }), false, "no name: plain cash, which always counts");
  eq(isRecordOnly({ ...record, type: "bank" }), false, "a bank account: always counts, whatever is stored on it");
  const ctx = { name: () => undefined, record: () => undefined };
  eq(describeChanges(["name", "lentRecordOnly"]), 'the name and "leave out of net worth" tick', "a merge names the tick as the form does");
  eq([true, undefined].map((v) => showValue("lentRecordOnly", v, { id: "L" }, ctx)).join("|"), "yes|no", "and shows a missing one as no");
}

section("[lent] what the form stores for the tick, and the account a form starts on");
{
  eq(recordOnlyToSave("Ravi", true), true, "ticked beside a name: stored");
  eq(recordOnlyToSave("Ravi", false), undefined, "not ticked: nothing stored, not false");
  eq(recordOnlyToSave(undefined, true), undefined, "ticked, then the name cleared: nothing stored");
  eq(firstOwnAccount([lent, record, bank, { ...bank, id: "B2" }])?.id, "B", "the first account that isn't money lent, whatever comes before it");
  eq(firstOwnAccount([record, lent])?.id, "L", "only money lent: the first of them");
  eq(firstOwnAccount([{ ...lent, lentTo: undefined }, bank])?.id, "L", "plain cash is yours");
  eq(firstOwnAccount([]), undefined, "no accounts: none");
}

section("[lent] record only: the same year of lending, with the account left out");
{
  // The bank holds 100,000. 50,000 lent from it: 50,000 left, and net worth with it. 10,000 paid
  // back into it: 60,000. 5,000 more: 65,000. Then 2,000 lent and 1,000 repaid in cash the app
  // never saw, and the last 36,000 forgiven: the bank, and net worth, stay at 65,000.
  const steps: Array<{ action: LentAction; other: Account | typeof UNTRACKED_CASH; amount: number; date: string; owed: number; worth: number }> = [
    { action: "lend", other: bank, amount: 50000, date: "2026-01-01", owed: 50000, worth: 50000 },
    { action: "repay", other: bank, amount: 10000, date: "2026-03-10", owed: 40000, worth: 60000 },
    { action: "repay", other: bank, amount: 5000, date: "2026-06-02", owed: 35000, worth: 65000 },
    { action: "lend", other: UNTRACKED_CASH, amount: 2000, date: "2026-07-05", owed: 37000, worth: 65000 },
    { action: "repay", other: UNTRACKED_CASH, amount: 1000, date: "2026-08-01", owed: 36000, worth: 65000 },
    { action: "forgive", other: UNTRACKED_CASH, amount: 36000, date: "2026-09-01", owed: 0, worth: 65000 },
  ];
  const worthOf = (l: Account, txns: Transaction[]) => {
    const balances = accountBalances([bank, l], txns);
    return { balances, nw: netWorth({ accounts: [bank, l], balances, holdings: [], holdingValues: new Map(), fx: inr }) };
  };
  const txns: Transaction[] = [];
  const wordFor = (d: number): string => (d > 0 ? "goes up by it" : d < 0 ? "goes down by it" : "doesn't change");
  for (const [i, s] of steps.entries()) {
    const before = { only: worthOf(record, txns).nw.total, counted: worthOf(lent, txns).nw.total };
    txns.push(lentEntry({ action: s.action, lent: record, other: s.other, amount: s.amount, date: s.date, note: "", id: `s${i}` })!);
    const { balances, nw } = worthOf(record, txns);
    const name = `${s.action} ${s.amount} ${s.other === UNTRACKED_CASH ? "in cash" : "by transfer"}`;
    eq(`${balances.get("L")}|${nw.total}`, `${s.owed}|${s.worth}`, `${name}: owed ${s.owed}, net worth ${s.worth}`);
    eq(`${nw.owedToYou}|${nw.byAssetClass.cash}|${nw.assets}|${nw.liabilities}|${nw.byPerson.p1}`, `0|${s.worth}|${s.worth}|0|${s.worth}`, `${name}: no owed slice, and only the bank in the cash slice, the assets and p1's share`);
    // What the dialog says net worth does is what it did, with the account left out and counted.
    const other = s.action === "forgive" || s.other === UNTRACKED_CASH ? undefined : bank.name;
    const said = (l: Account): string => /Net worth (goes up by it|goes down by it|doesn't change)/.exec(lentEffect(l, s.action, other, "X"))?.[1] ?? "nothing";
    eq(said(record), wordFor(nw.total - before.only), `${name}: the dialog says what net worth does, as a record only`);
    eq(said(lent), wordFor(worthOf(lent, txns).nw.total - before.counted), `${name}: and counted`);
  }
  eq(JSON.stringify(flowSummary(txns, "INR", () => inr)), JSON.stringify({ income: 0, expense: 36000, net: -36000 }), "the forgiven 36,000 is still spending, and nothing else is");
  eq(
    lentEffect(record, "lend", "Savings", "₹50,000"),
    "Records a transfer of ₹50,000 from Savings to Lent to Ravi. Net worth goes down by it: the money leaves Savings, and net worth leaves out Lent to Ravi.",
    "the whole line for lending from an account",
  );
  eq(lentEffect(record, "forgive", undefined, "₹36,000"), "Records ₹36,000 as spending from Lent to Ravi. Net worth doesn't change: it leaves out Lent to Ravi.", "and for forgiving");
  // Paid back 500 more than lent: a balance of -500 isn't a debt of yours either.
  const over = worthOf(record, [
    lentEntry({ action: "lend", lent: record, other: bank, amount: 1000, date: "2026-01-01", note: "", id: "a" })!,
    lentEntry({ action: "repay", lent: record, other: bank, amount: 1500, date: "2026-02-01", note: "", id: "b" })!,
  ]);
  eq(`${over.balances.get("L")}|${over.nw.total}|${over.nw.liabilities}`, "-500|100500|0", "overpaid by 500: the bank's 100,500 is net worth, with no liability");
}

section("[lent] record only: By account / broker leaves its balance out, not what is filed under it");
{
  const gold: Holding = { id: "G", name: "Gold", personId: "p1", accountId: "L", assetClass: "gold", currency: "INR", incomeMode: "payout" };
  const rows = (l: Account, holdings: Holding[]): string =>
    exposureRows(
      exposureParts({
        accounts: [bank, l],
        balancesByPerson: new Map([["B", new Map([["p1", 60000]])], ["L", new Map([["p1", 40000]])]]),
        holdings,
        holdingValues: new Map([["G", 5000]]),
        eventsByHolding: new Map(),
        fx: inr,
      }),
      "all",
      "all",
    )
      .map((r) => `${r.id} ${r.cash}+${r.holdings} ${r.cashNative}`)
      .join(", ");
  eq(rows(lent, []), "B 60000+0 60000, L 40000+0 40000", "counted: the bank's 60,000 and the 40,000 lent");
  eq(rows(record, []), "B 60000+0 60000", "a record only: just the bank");
  eq(rows(record, [gold]), "B 60000+0 60000, L 0+5000 0", "gold filed under it still counts, as in net worth");
}

section("[lent] record only: the total return leaves it out, and money moved to it has left");
{
  // A fund bought for 100,000 is worth 110,000 a year later. The bank opened with 100,000 on the
  // same day, all lent at once. Counted: 200,000 became 210,000, 5%. Left out: the bank's 100,000
  // came and went on the first day, so 100,000 became 110,000, 10%.
  const start = "2025-01-01";
  const end = "2026-01-01";
  const b: Account = { ...bank, openingBalanceDate: start };
  const fund: Holding = { id: "F", name: "Fund", personId: "p1", assetClass: "equity", currency: "INR", incomeMode: "accumulating" };
  const events: HoldingEvent[] = [
    { id: "o", holdingId: "F", date: start, type: "opening", units: 1, price: 100000 },
    { id: "v", holdingId: "F", date: end, type: "valuation", amount: 110000 },
  ];
  const lendAll = lentEntry({ action: "lend", lent, other: b, amount: 100000, date: start, note: "", id: "a" })!;
  const ret = (l: Account) => totalReturn([fund], new Map([["F", events]]), [b, l], [lendAll], "INR", () => inr, end);
  near(ret(lent).xirr!, 0.05, 1e-6, "counted: idle money drags it to 5%");
  eq(`${ret(lent).value}|${ret(lent).included}`, "210000|3", "counted: 210,000 over the fund, the bank and the money lent");
  near(ret(record).xirr!, 0.1, 1e-6, "a record only: the fund's 10%");
  eq(`${ret(record).value}|${ret(record).included}`, "110000|2", "a record only: 110,000 over the fund and the bank");
  // 1,000 dollars lent and paid back as 90,000 rupees on a day the app's rate says 80,000. Counted,
  // the arriving side converts as the dollars that left, so the two cancel. Left out, the 90,000 is
  // money that came in: 90,000 in and 90,000 held, no gain. (As 80,000 it would read as one.)
  const both: FxTable = { base: "INR", rates: { INR: 1, USD: 0.0125 } };
  const usdLent = { ...lent, id: "U", currency: "USD", openingBalance: 1000, openingBalanceDate: start };
  const empty: Account = { ...b, openingBalance: undefined, openingBalanceDate: undefined };
  const back: Transaction = { id: "r", date: "2025-07-01", type: "transfer", accountId: "U", transferToAccountId: "B", personId: "shared", amount: 1000, currency: "USD", transferToAmount: 90000, updatedAt: "" };
  const flowsOf = (l: Account): string =>
    accountReturnFlows([empty, l], [back], () => both, end)
      .map((f) => `${f.account.id} ${f.flows.map((c) => `${c.amount}${c.via ? ` as ${c.via.amount} ${c.via.currency}` : ""}`).join(" ")}`)
      .join(", ");
  eq(flowsOf(usdLent), "B -90000 as -1000 USD 90000, U -1000 1000 0", "counted: the arriving side converts as the dollars that left");
  eq(flowsOf({ ...usdLent, lentRecordOnly: true }), "B -90000 90000", "a record only: 90,000 rupees came in, and are there");
}

done();
