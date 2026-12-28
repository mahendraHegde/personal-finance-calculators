// "Delete holding" asks first: what the question says, that it is true of what the delete then does, and
// that it is another question once something changed. Every figure is worked out by hand.

import { cashMovements } from "../src/features/portfolio/domain/cash-link";
import { accountGoes, deleteQuestion, type DeleteQuestion } from "../src/features/portfolio/domain/delete-question";
import { planImport, type CanonicalRow } from "../src/features/portfolio/domain/import/holdings";
import { SOL_MINT } from "../src/features/portfolio/domain/solana";
import { planWalletRefresh, walletHoldingId, type WalletRead } from "../src/features/portfolio/domain/wallets";
import { SCHEMA } from "../src/features/portfolio/model/schema";
import type { Account, Holding, HoldingEvent, OnchainLink } from "../src/features/portfolio/model/types";
import { createPortfolioStore, type PortfolioStore } from "../src/features/portfolio/state/store";
import { base58Encode } from "../src/lib/solana/address";
import { createMemoryStorage } from "../src/lib/storage/memory-adapter";
import { formatMoneyExact, todayIso } from "../src/lib/util/format";
import { done, eq, ok, section } from "./_harness";

const TODAY = todayIso();
const UNDONE = "This can't be undone.";
const FILE = "Entries from a file can be imported again.";
const AGAIN = "If the wallet still has it, the next refresh adds it again, without its history.";
const broker: Account = { id: "A", name: "River Broker", type: "brokerage", currency: "INR", personId: "shared", openingBalance: 5000 };
const fund = (x: Partial<Holding> = {}): Holding => ({ id: "H", name: "River Fund", personId: "shared", accountId: "A", assetClass: "equity", currency: "INR", incomeMode: "payout", ...x });
const ev = (id: string, type: HoldingEvent["type"], x: Partial<HoldingEvent>): HoldingEvent => ({ id, holdingId: "H", type, date: "2026-02-01", ...x });
const ask = (h: Holding, holdingEvents: HoldingEvent[], accounts: Account[] = [broker], others: Holding[] = []): DeleteQuestion => deleteQuestion({ accounts, holdings: [h, ...others], holdingEvents }, h.id, TODAY, (a) => a.name)!;
const text = (q: DeleteQuestion): string => [q.title, ...q.says].join(" | ");

section("[delete] what goes, and what it is worth");
{
  const buy = ev("b", "buy", { units: 10, price: 100 });
  eq(text(ask(fund(), [])), `Delete River Fund? It has no entries. | ${UNDONE}`, "no entries");
  eq(text(ask(fund(), [buy, ev("x", "buy", { holdingId: "other" })])), `Delete River Fund with its 1 entry? | ${UNDONE}`, "one entry, without a value, and none of another holding's");
  const value = ev("v", "valuation", { date: "2026-03-01", amount: 900 });
  eq(text(ask(fund(), [buy, value])), `Delete River Fund with its 2 entries? | It is worth ₹900.00 now. | ${UNDONE}`, "two, a value among them");
  eq(text(ask(fund({ archived: true }), [buy, value])), `Delete River Fund with its 2 entries? | ${UNDONE}`, "one that is archived counts for nothing now");
  eq(text(ask(fund(), [buy, value, ev("s", "sell", { date: "2026-04-01", units: 10, price: 95 })])), `Delete River Fund with its 3 entries? | ${UNDONE}`, "nor does one that is sold");
  // 1,000 at a price of 7.50 a unit that a refresh saved: 10 units x 7.50.
  eq(ask(fund(), [buy, ev("v", "valuation", { date: "2026-03-01", amount: 1, price: 7.5, note: "auto: live price" })]).says[0], "It is worth ₹75.00 now.", "at the live price: as the card shows it");
  eq(deleteQuestion({ accounts: [], holdings: [], holdingEvents: [] }, "H", TODAY, (a) => a.name), null, "one that is gone: no question");
}

section("[delete] the balance of the linked account");
{
  const linked = fund({ cashAccountId: "A", cashLinkFrom: "2026-01-01" });
  const [buy, dividend] = [ev("b", "buy", { units: 10, price: 100, fee: 5 }), ev("d", "dividend", { amount: 55 })];
  const says = (...events: HoldingEvent[]): string => ask(linked, events).says[0]!;
  // 10 x 100 + 5 = 1,005 went out. With the dividend of 55 it is 950.
  eq(says(buy), "River Broker's balance includes 1 movement from it, -₹1,005. Without it the balance goes up by ₹1,005. If that money really moved, keep the holding.", "one buy");
  eq(says(buy, dividend), "River Broker's balance includes 2 movements from it, together -₹950.00. Without them the balance goes up by ₹950.00. If that money really moved, keep the holding.", "a buy and a dividend");
  eq(says(dividend), "River Broker's balance includes 1 movement from it, ₹55.00. Without it the balance goes down by ₹55.00. If that money really moved, keep the holding.", "money that came in");
  eq(says(buy, ev("s", "sell", { units: 5, price: 201 })), "River Broker's balance includes 2 movements from it, together ₹0.00. Without them the balance stays the same. If that money really moved, keep the holding.", "as much in as out");
  ok(deleteQuestion({ accounts: [broker], holdings: [linked], holdingEvents: [buy] }, "H", TODAY, () => "River Broker · Asha")!.says[0]!.startsWith("River Broker · Asha's balance"), "the account by the name it is given");
  // The store refuses a delete that moves a balance unless it is told that this was said.
  for (const [what, h, events] of [["linked", linked, [buy]], ["linked, no movement", linked, []], ["not linked", fund(), [buy]]] as Array<[string, Holding, HoldingEvent[]]>) {
    const store = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.saveTogether({ accounts: [broker], holdings: [h], holdingEvents: events });
    const { cashChange } = ask(h, events);
    const refused = await store.deleteHolding("H").then(() => false, () => true);
    eq(refused, cashChange, `${what}: it says so when the store asks for it`);
    if (refused) await store.deleteHolding("H", { cashChange });
    eq(`${store.getState().holdings.length}|${store.getState().holdingEvents.length}|${cashMovements(store.getState().holdings, store.getState().holdingEvents, [broker], TODAY).length}`, "0|0|0", `${what}: the holding, its entries and its movements are gone`);
  }
}

section("[delete] entries of a file: the same file brings them in again");
{
  eq(ask(fund(), [ev("import:H:x#0", "buy", { units: 1, price: 5 })]).says.at(-1), `${UNDONE} ${FILE}`, "a row of a file");
  eq(ask(fund(), [ev("b", "buy", { units: 1, price: 5, importedAs: ["import:H:x#0"] })]).says.at(-1), `${UNDONE} ${FILE}`, "one that stands for a row");
  eq(ask(fund(), [ev("b", "buy", { units: 1, price: 5 })]).says.at(-1), UNDONE, "one that was typed");
  const file = (days: string[]): CanonicalRow[] => days.map((date) => ({ action: "buy", date, symbol: "LAKE", units: 3, price: 10 }));
  for (const rows of [file(["2026-01-05"]), file(["2026-01-05", "2026-01-06"])]) {
    const store: PortfolioStore = await createPortfolioStore(createMemoryStorage(SCHEMA));
    await store.saveAccount(broker);
    const bring = async (): Promise<number> => {
      const { holdings, holdingEvents, accounts, settings } = store.getState();
      await store.applyImport(planImport(rows, { targetAccountId: "A", targetPersonId: "shared", defaultAssetClass: "equity", defaultCurrency: "INR", holdings, events: holdingEvents, accounts, deletions: settings.deletions, asOf: TODAY }));
      return store.getState().holdingEvents.length;
    };
    const first = await bring();
    await store.deleteHolding(store.getState().holdings[0]!.id);
    eq(`${first}|${store.getState().holdingEvents.length}|${await bring()}`, `${rows.length}|0|${rows.length}`, `${rows.length} of ${rows.length}, with nothing to tick`);
  }
}

section("[delete] a wallet's holding: whether the next refresh adds it again");
{
  const wallet = (n: number): Account["wallet"] => ({ chain: "solana", address: base58Encode(new Uint8Array(32).fill(n)) });
  const coins = (id: string, x: Partial<Account> = {}): Account => ({ id, name: `Coins ${id}`, type: "crypto", currency: "USD", personId: "shared", wallet: wallet(5), ...x });
  const sol: OnchainLink = { kind: "token", mint: SOL_MINT, symbol: "SOL" };
  const held = (accountId: string, x: Partial<Holding> = {}): Holding => fund({ id: walletHoldingId(accountId, sol), name: "Solana", accountId, assetClass: "crypto", currency: "USD", onchain: sol, ...x });
  /** The holdings that a refresh adds when every Solana wallet has 10 SOL. */
  const adds = (accounts: Account[], holdings: Holding[]): number =>
    planWalletRefresh(
      accounts.filter((a) => a.wallet?.chain === "solana").map((a): WalletRead => ({ accountId: a.id, positions: [{ link: sol, name: "SOL", valueUsd: 1000, detail: "10 SOL at $100" }], answered: new Set([`token:${SOL_MINT}`]), complete: new Set([`token:${SOL_MINT}`]), empty: new Set(), problems: [] })),
      accounts, holdings, new Map(), "2026-12-24", "2026-12-24T10:00:00.000Z",
    ).create.length;
  const STOP = "To leave it out, keep it and tap Stop tracking.";
  const OUT = "Kept as it is, it stays out of your totals.";
  const [a, b] = [coins("a"), coins("b")];
  const cases: Array<[string, Holding, Account[], Holding[], string]> = [
    ["read by its account", held("a"), [a], [], `${UNDONE} ${AGAIN} ${STOP}`],
    ["stopped by hand", held("a", { archived: true }), [a], [], `${UNDONE} ${AGAIN} ${OUT}`],
    ["not counted, as no account read its wallet for a while: it comes back by itself", held("a", { archived: true, stoppedCountingOn: "2026-12-01" }), [a], [], `${UNDONE} ${AGAIN}`],
    ["its account is archived", held("a"), [coins("a", { archived: true })], [], UNDONE],
    ["its account has another kind of wallet now", held("a"), [coins("a", { wallet: { chain: "evm", address: `0x${"1".repeat(40)}` } })], [], UNDONE],
    ["its account isn't on this device", held("a"), [], [], UNDONE],
    ["its account has no wallet", held("a"), [coins("a", { wallet: undefined })], [], UNDONE],
    ["the account has a second holding for the same coin", held("a"), [a], [held("a", { id: "twin" })], UNDONE],
    ["another account with the wallet has none, and would read it once this one is stopped", held("b"), [a, b], [], `${UNDONE} ${AGAIN}`],
    ["another account with the wallet is read, and has it", held("b"), [a, b], [held("a")], UNDONE],
  ];
  for (const [what, h, accounts, others, want] of cases) {
    eq(ask(h, [], accounts, others).says.at(-1), want, what);
    // The refresh itself, after the delete, and with the holding kept but not counted.
    const again = adds(accounts, others);
    eq(`${again > 0}|${again > 0 && !h.stoppedCountingOn && adds(accounts, [...others, { ...h, archived: true }]) === 0}`, `${want.includes(AGAIN)}|${want.includes(STOP) || want.includes(OUT)}`, `${what}: and so it is`);
  }
}

section("[delete] once something changed, it is another question");
{
  const linked = fund({ cashAccountId: "A", cashLinkFrom: "2026-01-01" });
  const events = [ev("b", "buy", { units: 10, price: 100 }), ev("v", "valuation", { date: "2026-03-01", amount: 900 })];
  const was = ask(linked, events).shown;
  const other = (h: Holding, e: HoldingEvent[], accounts?: Account[], more?: Holding[]): boolean => ask(h, e, accounts, more).shown !== was;
  eq(other({ ...linked }, events.map((e) => ({ ...e }))), false, "the same records, read again");
  eq(other(linked, [...events, ev("x", "buy", { holdingId: "other" })], [broker, { ...broker, id: "B", name: "Lake Bank" }], [fund({ id: "other" })]), false, "a change of something else");
  const changes: Array<[string, boolean]> = [
    ["another entry", other(linked, [...events, ev("n", "dividend", { amount: 1 })])],
    ["one entry less", other(linked, events.slice(0, 1))],
    ["one in place of another, of the same worth", other(linked, [{ ...events[0]!, id: "c" }, events[1]!])],
    ["a note, which the words don't show", other(linked, [{ ...events[0]!, note: "For the house" }, events[1]!])],
    ["the holding's class", other({ ...linked, assetClass: "gold" }, events)],
    ["the name of the linked account", other(linked, events, [{ ...broker, name: "Lake Broker" }])],
  ];
  for (const [what, is] of changes) ok(is, what);
}

section("[138] deleting an account: what goes with it, when no entry uses it");
{
  const says = (a: Account, others: Account[] = [], today = TODAY): string => accountGoes(a, [a, ...others], today, (x) => x.name, a.currency !== "CLP").join(" | ");
  const bank: Account = { id: "B", name: "Old Bank", type: "bank", currency: "USD", personId: "shared", openingBalance: 4321.5 };
  eq(says(bank), "Its balance of $4,321.50 goes with it, so your net worth goes down by that.", "the money in it");
  eq(says({ ...bank, openingBalance: -20 }), "Its balance of -$20 goes with it, so your net worth goes up by $20.", "overdrawn, or owed on a card");
  eq(says({ ...bank, openingBalance: undefined }) + says({ ...bank, openingBalance: 0 }), "", "nothing in it: nothing to say");
  // 1,000 at 10% a year from 10 April: 73 days are a fifth of a year, so 20 of interest.
  const earns: Account = { ...bank, openingBalance: 1000, openingBalanceDate: "2026-04-10", interest: { ratePct: 10, frequency: "annually" } };
  eq(says(earns, [], "2026-06-22"), "Its balance of $1,020 goes with it, so your net worth goes down by that.", "with the interest the app counts, as Manage shows it");
  eq(says({ ...bank, type: "cash", lentTo: "Ravi", lentRecordOnly: true }), "Its balance of $4,321.50 goes with it. Net worth didn't count it.", "money lent, kept as a record only");
  eq(says({ ...bank, currency: "CLP", openingBalance: 900 }), `Its balance of ${formatMoneyExact(900, "CLP")} goes with it. Net worth didn't count it.`, "a currency without a rate, which net worth leaves out");
  const card = (name: string, x: Partial<Account> = {}): Account => ({ id: name, name, type: "creditcard", currency: "USD", personId: "shared", autopay: { fromAccountId: "B", statementDay: 10, dueDay: 5, since: "2026-01-01" }, ...x });
  const empty = { ...bank, openingBalance: undefined };
  eq(says(empty, [card("Visa"), card("Other", { autopay: undefined })]), "Visa is paid from it: its auto-pay is switched off.", "a card that pays its statements from it");
  eq(says(empty, [card("Visa"), card("Amex"), card("Metro")]), "Visa, Amex and Metro are paid from it: their auto-pay is switched off.", "three of them");
  eq(says(bank, [card("Visa")]), "Its balance of $4,321.50 goes with it, so your net worth goes down by that. | Visa is paid from it: its auto-pay is switched off.", "both");
}

done();
