// Portfolio domain entities. All UUID-keyed; all monetary values carry their
// own native currency (conversion to a base happens at read time via FxTable).

import type { CurrencyCode } from "../../../lib/money/currency";
import type { Entity } from "../../../lib/storage/types";
import type { Keyring } from "../../../lib/crypto/keyring";
import type { GoogleAccount } from "../../../lib/google/drive-identity";
import type { Deletion, SentDeletion } from "../../../lib/sync/deletions";

export type ID = string;

/** Sentinel personId for assets/expenses shared by the whole family. */
export const SHARED = "shared";
export type Owner = ID | typeof SHARED;

export interface Person {
  id: ID;
  name: string;
  color?: string;
  archived?: boolean;
  /** ISO time this record was last saved on a device running the current app, set by every
   *  save (BUG-05), so a merge can pre-select the newer copy. A different name from a
   *  transaction's `updatedAt` on purpose: an older copy keeps it unchanged when it edits the
   *  record, and an older copy's merge doesn't read it, so a stale stamp never sways its choice.
   *  Missing on records saved before. */
  editedAt?: string;
}

export type AccountType =
  | "bank"
  | "cash"
  | "creditcard"
  | "brokerage"
  | "crypto"
  | "fd"
  | "realestate"
  | "liability";

/** How often savings-account interest is credited (and thus compounds). */
export type InterestFrequency = "monthly" | "quarterly" | "halfyearly" | "annually";

/** One balance band of a tiered rate, in the account's currency. `upTo` is the band's top
 *  (inclusive); the last band has none and covers everything above. */
export interface InterestBand {
  upTo?: number;
  ratePct: number;
}

/** How tiered bands apply: "parts" pays each band's rate on the part of the balance inside
 *  it (the default); "whole" pays the rate of the band the balance falls in on all of it. */
export type InterestTierMethod = "parts" | "whole";

/** One dated setting in an account's interest history (see `Account.interestHistory`). */
export interface InterestPeriod {
  /** ISO date this setting starts. "" on the first entry means "from the start". */
  from: string;
  /** The single rate, or for bands the effective rate on the balance when it was saved
   *  (what an older copy of the app uses, since it doesn't know bands). */
  ratePct: number;
  /** Tiered bands, ascending. When present they decide the interest, not `ratePct`. */
  bands?: InterestBand[];
  /** How the bands apply. Absent means "parts". */
  tierMethod?: InterestTierMethod;
}

/** OPT-IN auto-pay of a credit card's statement from another account. When set on
 *  a credit-card account, the app maintains one `transfer` (payer → card) per
 *  closed billing cycle whose due date has passed — paying the statement balance
 *  as of the closing date. These transfers are MANAGED (deterministic ids, kept in
 *  sync with this config); to change them, edit this config or turn it off. */
export interface AutopayTerms {
  /** Account the statement is paid FROM (must share the card's currency). */
  fromAccountId: ID;
  /** Day of the month the statement closes (1-31; clamped to the month's length). */
  statementDay: number;
  /** Day of the month payment is due (1-31; clamped). */
  dueDay: number;
  /** True when the due date falls in the month AFTER the statement closes (e.g.
   *  statement 10th, pay the 15th of the next month). When false but the due day
   *  would land on/before the close, it's pushed to the next month automatically. */
  dueNextMonth?: boolean;
  /** ISO date auto-pay was enabled. Cycles that closed BEFORE this aren't generated
   *  (no retroactive backfill over payments you already recorded by hand). */
  since: string;
}

export interface Account {
  id: ID;
  name: string;
  type: AccountType;
  currency: CurrencyCode;
  personId: Owner;
  /** Balance already in the account before your first tracked transaction (what it
   *  held when you started). Seeded into the account's balance — NOT a transaction,
   *  so it never shows up as income in reports. On a card or loan, what you owe is
   *  below 0, and money in your favour is above 0. */
  openingBalance?: number;
  /** On a card or loan with an opening balance above 0: the owner has said that it really is money
   *  in their favour (overpaid, or refunded), not a debt typed without its minus (BUG-01), so no
   *  device asks again. Stored only with that answer. It changes no figure: the sign of
   *  `openingBalance` decides those. An older copy ignores it and keeps it when it edits the account. */
  openingInFavour?: boolean;
  /** ISO date the opening balance applies from — and where interest accrual starts.
   *  When absent, accrual anchors to the earliest transaction; with neither a date
   *  nor any activity there's nothing to anchor to, so no interest accrues (the
   *  opening balance is still counted, it just earns nothing until anchored). */
  openingBalanceDate?: string;
  /** Optional interest auto-accrual for a SAVINGS (bank) account or a brokerage account's
   *  cash: a fluctuating
   *  balance earning daily interest. Computed READ-TIME by the daily-balance method
   *  (interest on each day's balance, compounded at `frequency`) and added to this
   *  account's value — an ESTIMATE (banks round / deduct TDS). For exact figures,
   *  leave this off and record interest credits as income transactions instead.
   *  A FIXED DEPOSIT is NOT modelled this way — use a holding with `Holding.fd`
   *  (locked principal + maturity, and it counts in the portfolio return). */
  interest?: { ratePct: number; frequency: InterestFrequency };
  /** The account's interest terms over time, oldest first: each entry applies from its
   *  `from` date until the next one starts, and the first also covers anything before it.
   *  Absent while the account has only ever had one plain rate (`interest.ratePct`).
   *  `interest.ratePct` always mirrors the LAST entry's `ratePct`, so an older copy of the
   *  app, which reads only `interest`, keeps working (it applies that rate to all dates).
   *  When the two disagree, an older copy changed the rate; see `interestSchedule`.
   *  Kept at the top level, not inside `interest`, because an older copy's account form
   *  rewrites `interest` whole but keeps top-level fields it doesn't know. */
  interestHistory?: InterestPeriod[];
  /** Opt-in auto-pay of this card's statement from another account (credit cards
   *  only). Materialised as managed `transfer` transactions — see AutopayTerms. */
  autopay?: AutopayTerms;
  /** A crypto wallet whose balances the app reads by its PUBLIC address (never a key or seed
   *  phrase). Each token or lending position found becomes a holding in this account. An "evm"
   *  address (stored in lower case) is read on every supported EVM chain (Base, OP Mainnet). */
  wallet?: { chain: "solana" | "evm"; address: string };
  /** Money lent (backlog B27): on a cash account, the name of who the money in it was lent to.
   *  The account's balance is then what they still owe you. It still counts in net worth, but not
   *  as cash on hand (the allocation shows it as owed to you) or as retirement money. Lending and
   *  repayments are ordinary transfers or entries, so nothing else changes how it is stored.
   *  Read only on a cash account, as a name: missing or blank, it is a plain cash account. An
   *  older copy of the app ignores the field and keeps it when it edits the account. */
  lentTo?: string;
  /** Money lent kept as a record only (backlog B29): the balance is still what they owe you, but
   *  it is left out of net worth, the allocation, the accounts' share of it and the total return.
   *  Read only on a money-lent account (`isRecordOnly`) and stored only when ticked: missing, the
   *  account counts, as before. An older copy ignores it, so counts the account there. */
  lentRecordOnly?: boolean;
  archived?: boolean;
  /** ISO time this record was last saved on a device running the current app, set by every
   *  save (BUG-05), so a merge can pre-select the newer copy. A different name from a
   *  transaction's `updatedAt` on purpose: an older copy keeps it unchanged when it edits the
   *  record, and an older copy's merge doesn't read it, so a stale stamp never sways its choice.
   *  Missing on records saved before. */
  editedAt?: string;
}
/** Categories are shared across income & expense — a transaction's own `type`
 *  distinguishes the two, so there's no per-category kind. */
export interface Category {
  id: ID;
  name: string;
  /** Parent category id for a SUB-category; absent for a top-level category.
   *  (Two levels only.) */
  parentId?: ID;
  /** Hidden from the Add/Edit pickers but kept for history (old transactions
   *  still resolve its name). Set when a referenced category can't be deleted. */
  archived?: boolean;
  /** ISO time this record was last saved on a device running the current app, set by every
   *  save (BUG-05), so a merge can pre-select the newer copy. A different name from a
   *  transaction's `updatedAt` on purpose: an older copy keeps it unchanged when it edits the
   *  record, and an older copy's merge doesn't read it, so a stale stamp never sways its choice.
   *  Missing on records saved before. */
  editedAt?: string;
}

/** "correction": a balance correction (backlog B28), the difference Correct balance records
 *  between the app's balance and the bank's. It moves its account's balance up, or down with
 *  `lowersBalance`, and is never income or spending. Older copies of the app don't know the type
 *  (they count it as money leaving), so it is written only once the data has been converted
 *  (Settings, Balance corrections), and a snapshot holding one says so (`docSchemaVersion`). */
export type TxnType = "expense" | "income" | "transfer" | "correction";

export interface Transaction {
  id: ID;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  type: TxnType;
  accountId: ID;
  personId: Owner;
  /** When `personId` is SHARED, the people it is shared between (two or more), each
   *  carrying an EQUAL share (in per-person filters, totals and net worth). Absent = shared
   *  by everyone, which stays its own "Shared" bucket as before. */
  sharedWith?: ID[];
  /** What hit the ACCOUNT, in the account's currency. Balances, net worth and reports all
   *  read this pair, so a foreign-currency payment never disturbs them. */
  amount: number;
  currency: CurrencyCode;
  /** Income/expense paid in a currency OTHER than the account's (AED at a merchant on a
   *  USD card): what the merchant charged. Display and the currency filter use it; the
   *  money that moved is still `amount`/`currency`. Both set together, or neither. */
  originalAmount?: number;
  originalCurrency?: CurrencyCode;
  categoryId?: ID;
  note?: string;
  /** For transfers: the destination account. */
  transferToAccountId?: ID;
  /** For a CROSS-CURRENCY transfer: the exact amount credited to the destination, in the
   *  DESTINATION account's currency (the user's target amount / applied rate). When set it
   *  is the truth — the destination is credited this verbatim, bypassing FX conversion.
   *  Omitted for same-currency transfers (the source `amount` is credited as-is). */
  transferToAmount?: number;
  /** Reporting-only: when true this transaction is EXCLUDED from account balances
   *  & net worth, but still counts in income/expense reports. For importing past
   *  expenses that are already reflected in your current balance — recording them
   *  shouldn't double-deduct from net worth. */
  excludeFromBalance?: boolean;
  /** Rows of imported files that this entry stands for: the ids they would have had as entries of
   *  their own. Set when the person says that a row is this same entry, typed by hand or read from
   *  another file, or the other side of this transfer. The next import of that file then knows the
   *  row is here. Optional: an older copy ignores it, and drops it when the entry is edited there;
   *  the next import then asks about the row again. */
  importedAs?: ID[];
  /** The MIRROR of `excludeFromBalance`: when true this transaction DOES move the
   *  account balance / net worth but is EXCLUDED from income & expense reports
   *  (monthly trend, flow summary, category totals). For internal asset movements
   *  that aren't real earnings/spending — e.g. an FD settled into a bank account:
   *  the cash lands in the balance (net worth unchanged, it just moved) but must not
   *  masquerade as income (the interest already accrued inside the FD's return). */
  excludeFromReports?: boolean;
  /** Money lent or repaid in cash the app doesn't track (backlog B27): the income or expense the
   *  Record dialog puts on a money-lent account, out of reports. That shape is also a balance
   *  correction's from before corrections had their own type (B28), so this says it isn't one, even
   *  once its account is no longer marked as money lent. Missing on every other entry. */
  lentCash?: boolean;
  /** A correction (`type` "correction") that lowers the balance by `amount`. Missing means it
   *  raises it. Read for corrections only. */
  lowersBalance?: boolean;
  /** ISO timestamp of last edit (for audit / future merge). */
  updatedAt: string;
  /** Who saved it last, or that the app did by itself (`writtenByApp`, on the other kinds too). */
  author?: string;
}

/** How often a recurring payment falls due. */
export type RecurringEvery = "week" | "month" | "quarter" | "year";

/** What a recurring payment is, for the due dates from `from` until the next of these. A new price, or
 *  another account, adds one, so that the payments before it stay as they were. */
export interface RecurringTerms {
  /** ISO date: the first due date that these go for. */
  from: string;
  /** Above 0, in the rule's currency. */
  amount: number;
  /** The account it is paid from, or that income goes to. */
  accountId: ID;
  /** Whose expense or income it is, which can differ from the account's holder. */
  personId: Owner;
  /** As on an entry (`Transaction.sharedWith`). */
  sharedWith?: ID[];
  categoryId?: ID;
}

/** An expense or income that repeats with a fixed amount: a subscription, rent, a salary. The app adds an
 *  ordinary entry for each due date once it has come (`domain/recurring.ts`). */
export interface RecurringRule {
  /** `recurring:` and a random part. An entry's id is this, ":" and the due date it is for. */
  id: ID;
  name: string;
  type: "expense" | "income";
  /** The currency of its accounts. */
  currency: CurrencyCode;
  every: RecurringEvery;
  /** ISO date: the first due date. The others are counted from it. */
  start: string;
  /** The oldest first, at least one. The first counts from `start`. */
  terms: RecurringTerms[];
  /** Stopped: ISO date of the last day on which one can be due. */
  end?: string;
  /** Days on which nothing falls due, both ends included. Without `to` it is still paused. */
  pauses?: { from: string; to?: string }[];
  /** Due dates that the app must not add an entry for, by ISO date: the id of the entry that is this payment
   *  already (typed by hand, from a file or a card's auto-pay, as the person said), or "" when the person
   *  deleted it. An id that no entry has any more doesn't count, unless auto-pay is still to record it.
   *  The id of the app's own entry for that day: a person said that no other is this payment. */
  settled?: Record<string, ID>;
  /** How often `settled` of a day was said, when that is more than once: of two devices' words the later one counts.
   *  For a day that `settled` says nothing of, the last word was taken back (the undo of an import, a restore). */
  resettled?: Record<string, number>;
  /** ISO timestamp of the last edit, for the suggested side of a merge. */
  editedAt?: string;
  author?: string;
}

export type AssetClass =
  | "equity"
  | "debt"
  | "cash"
  | "crypto"
  | "gold"
  | "realestate"
  | "other";

/** accumulating: dividends embedded in NAV (skip entry). payout: real cashflows. */
export type IncomeMode = "accumulating" | "payout";

/** Where to fetch a live price for a holding.
 *  - googlefinance: equities/ETFs via the user's GOOGLEFINANCE Sheet (native ccy)
 *  - coingecko: crypto (quoted in USD)
 *  - mfapi: Indian mutual-fund NAV via mfapi.in (INR) */
export type PriceSource = "googlefinance" | "coingecko" | "mfapi";

/** Compounding of a fixed deposit. `simple` = no compounding (P·(1+r·t)); the
 *  rest compound n times/yr (12/4/2/1). `quarterly` is the common bank default. */
export type FdCompounding = "simple" | "monthly" | "quarterly" | "halfyearly" | "annually";

/** Fixed-deposit auto-accrual terms. When set on a holding, its value is COMPUTED
 *  by compound interest from the opening principal (or the latest manual valuation,
 *  which re-bases and thus overrides it) up to the current date, capped at maturity.
 *  The result is an ESTIMATE — banks round / use exact day-counts / deduct TDS — so
 *  a manual `valuation` event still wins for exact reconciliation. */
export interface FdTerms {
  /** Annual interest rate, percent (e.g. 7.1 for 7.1%). */
  ratePct: number;
  compounding: FdCompounding;
  /** ISO date; accrual stops here (value freezes at the matured amount). */
  maturityDate?: string;
}

/** A Solana token checked in every Solana wallet. */
export interface SolanaToken {
  mint: string;
  symbol: string;
  /** Set for tokens on the newer Token-2022 program (their token accounts live elsewhere). */
  program?: "token-2022";
}

/** The EVM chains an EVM wallet address is read on. */
export type EvmChain = "base" | "optimism";

/** An EVM token checked in every EVM wallet, on its own chain. */
export interface EvmToken {
  chain: EvmChain;
  /** The token contract's address in lower case, or "native" for the chain's own ETH. */
  address: string;
  symbol: string;
  decimals: number;
}

/** Where a wallet holding's value is read from; its wallet is the holding's account
 *  (`Account.wallet`). Only public identifiers are stored.
 *  - token: a Solana token balance (SOL counts the wallet's own balance plus wrapped SOL)
 *  - jupiter-earn: a Jupiter Lend deposit, keyed by its receipt token's mint
 *  - jupiter-borrow: a Jupiter Lend loan position (collateral minus debt), keyed by its address
 *  - kamino: a Kamino position (lending, multiply, liquidity, staking...), net of any debt
 *  - evm-token: a token (or ETH) balance on one EVM chain
 *  - aave: everything an EVM wallet has in Aave v3 on one chain, supplied minus borrowed */
export type OnchainLink =
  | ({ kind: "token" } & SolanaToken)
  | { kind: "jupiter-earn"; mint: string }
  | { kind: "jupiter-borrow"; position: string }
  | { kind: "kamino"; section: string; key: string }
  | ({ kind: "evm-token" } & EvmToken)
  | { kind: "aave"; chain: EvmChain };

export interface Holding {
  id: ID;
  name: string;
  personId: Owner;
  accountId?: ID;
  assetClass: AssetClass;
  currency: CurrencyCode;
  incomeMode: IncomeMode;
  /** Symbol for live pricing: a GOOGLEFINANCE ticker (e.g. "NSE:INFY", "VOO")
   *  or a CoinGecko id (e.g. "bitcoin"). Live value = units held × price, so it
   *  only applies to unit-tracked holdings priced in `currency`. */
  ticker?: string;
  priceSource?: PriceSource;
  /** The names files call this holding by (their symbol or fund name), upper case, set by the import.
   *  The next file finds it by them after it was renamed, given its proper ticker, or archived. One
   *  that the person said it is in the files of another account has that account's id in front:
   *  "<account id>/ABC".
   *  Optional: an older copy ignores it, and keeps it when it edits the holding. */
  importSymbols?: string[];
  /** Fixed-deposit terms — when present, the value auto-accrues (see FdTerms). */
  fd?: FdTerms;
  /** ISO date a holding that isn't a fixed deposit matures on (a bond or treasury bill), typed in
   *  or looked up from its US Treasury CUSIP. It shows when the holding is due; nothing is
   *  calculated from it unless `autoPayout` is on, which pays the holding out on that day. A
   *  fixed deposit keeps its date in `fd.maturityDate` and ignores this
   *  one. Missing on holdings saved before, and on any holding without a date. */
  maturityDate?: string;
  /** "Pay it into this account at maturity": once its maturity date has passed, the holding
   *  counts as sold on that day into the account its cash is linked to, until the real payout is
   *  recorded (settling a deposit, or a sale dated on or after that day). Worked out when the data
   *  is read (domain/cash-link.ts `autoPayoutOf`); nothing is stored for the payout. Switched on
   *  when present, off when missing. `amount`: what a holding that isn't a fixed deposit pays at
   *  maturity (its face value), in its currency; a fixed deposit pays its value on that day,
   *  worked out from its terms, and ignores it. An older copy of the app ignores the field and
   *  keeps it when it edits the holding. */
  autoPayout?: { amount?: number };
  /** Set on holdings the wallet refresh created: its value comes from this link. */
  onchain?: OnchainLink;
  /** The day (ISO) the owner stopped counting this wallet holding because no account reads its
   *  wallet any more (BUG-21), stored together with `archived`, which takes it out of the totals.
   *  When its wallet is read again and still holds it, the refresh takes both off. Missing on one
   *  stopped by hand ("Stop tracking") while its wallet was read: that one stays stopped. Read only
   *  beside `archived`. An older copy ignores it, and keeps it when it edits the holding. */
  stoppedCountingOn?: string;
  archived?: boolean;
  /** The account this holding's money moves through (its broker cash, or the bank account an FD is
   *  paid from and back into). Its balance then counts this holding's buys, sales, dividends and
   *  deposit openings dated on or after `cashLinkFrom` (see domain/cash-link.ts). Nothing is
   *  stored per trade. Only an account in the holding's currency, and never a wallet holding. An
   *  older copy of the app ignores both fields (docs/MIGRATION_HISTORY.md). */
  cashAccountId?: ID;
  /** First day (ISO) the link counts. Events before it are left out, so a balance already
   *  corrected by hand for them isn't reduced twice. */
  cashLinkFrom?: string;
  /** ISO time this record was last saved on a device running the current app, set by every
   *  save (BUG-05), so a merge can pre-select the newer copy. A different name from a
   *  transaction's `updatedAt` on purpose: an older copy keeps it unchanged when it edits the
   *  record, and an older copy's merge doesn't read it, so a stale stamp never sways its choice.
   *  Missing on records saved before. */
  editedAt?: string;
}

export type HoldingEventType =
  | "opening" // legacy onboarding: cost basis at an (approx) start date
  | "buy"
  | "sell"
  | "dividend" // payout only
  | "valuation" // current market value marker (not a cashflow)
  | "adjustment"; // reconciliation plug (signed)

export interface HoldingEvent {
  id: ID;
  holdingId: ID;
  date: string;
  type: HoldingEventType;
  units?: number;
  price?: number;
  /** Direct money amount when units/price aren't used (opening/dividend/valuation/adjustment). */
  amount?: number;
  fee?: number;
  note?: string;
  /** ISO timestamp the event was recorded — breaks same-`date` ties so a later
   *  correction (e.g. a re-entered valuation for today) wins over the stale one. */
  createdAt?: string;
  /** Rows of imported files that this entry stands for, as `Transaction.importedAs`: the person said
   *  that they are the same trade. Optional: an older copy ignores it, and drops it when it edits the
   *  entry. The next import then asks again. */
  importedAs?: ID[];
  /** On a sale: it ends the position. Set when a fixed deposit is settled (withdrawn or
   *  renewed), and when the owner says that a sale of a holding with no quantity was everything
   *  (BUG-23): their events carry money amounts and no units that could net to zero. A
   *  unit-tracked sale never needs it. Optional: an older copy of the app reads it, and drops it
   *  when it edits the sale. */
  closes?: boolean;
  /** On a deposit's closing sale: the account entry the money arrived as, either created by
   *  settling or an existing credit the user picked. The sale stays if that entry is deleted. */
  txnId?: ID;
  /** On a deposit's closing sale paid into an account in another currency: what arrived, in
   *  that account's currency, and the rate used (units of that currency for one unit of the
   *  holding's). The sale's own `amount`, in the holding's currency, is `amount / rate`. */
  received?: { amount: number; currency: CurrencyCode; rate: number };
  /** On a buy, sale or dividend of a holding linked to an account (`Holding.cashAccountId`): its
   *  money is already on record elsewhere, so it moves nothing in that account. On a sale: an
   *  entry an older copy of the app wrote under another note, or new deposits added by hand (set
   *  by repairing a settled deposit when the user says so). On a buy: the user unticked "Take it
   *  out of" (the balance they typed already allows for it, or the money came from elsewhere),
   *  also before the holding has a link, so a link made later leaves it out. On a dividend: the
   *  user unticked "Put it into" (the credit is already an entry, say from a bank statement
   *  import). Optional: an older copy ignores it (and the link), and editing the buy or dividend
   *  there drops the mark. */
  cashElsewhere?: boolean;
  /** On a value a wallet refresh wrote, and on the owner's answer that carries it on: a short mark of
   *  the wallet it was read from (`walletTag`; not the address). It tells whether two holdings of one
   *  position hold the same money. Optional: missing on values saved before and by an older copy,
   *  and then it isn't known. */
  readFrom?: string;
  /** On the owner's "keep it at this value": the ids of the other holdings of the same position that
   *  counted then and were shown with the question, so the money of these is not asked about again
   *  (domain/wallet-watch). Optional: an older copy ignores it, and drops it when it edits the value;
   *  the app then asks once more. */
  keptWith?: ID[];
  /** ISO time this record was last saved on a device running the current app, set by every
   *  save (BUG-05), so a merge can pre-select the newer copy. A different name from a
   *  transaction's `updatedAt` on purpose: an older copy keeps it unchanged when it edits the
   *  record, and an older copy's merge doesn't read it, so a stale stamp never sways its choice.
   *  Missing on records saved before. */
  editedAt?: string;
}

/** What a CSV import brought in — one undo record covers either kind. */
export type ImportKind = "holdings" | "transactions";

/** What an import changed in a stored record, field by field (null: the field was missing). Undo
 *  puts back each field that still has the value the import gave it. */
export interface ImportChange {
  id: ID;
  from: Record<string, unknown>;
  to: Record<string, unknown>;
  /** The edit time and author of an entry before the change, and the edit time the change gave it. Not
   *  when it only got marks, or when it is the changes of two imports. */
  edited?: { from: Pick<Transaction, "updatedAt" | "author">; at: string };
}

/** A record of one CSV import, kept DEVICE-LOCAL (never backed up or synced) so the import can be
 *  undone (`domain/import/undo.ts`): what it added goes, what it changed or took out comes back, and
 *  what it created goes unless a person changed it since or something else uses it. What a later
 *  import has too is added to that one's record instead. It is stored as `toStored` there writes it. */
export interface ImportBatch {
  id: ID;
  createdAt: string; // ISO
  /** Human label for the history list, e.g. "schwab-trans.csv". */
  label: string;
  /** Which importer wrote this batch. Absent on records written before transaction
   *  imports existed — treat as "holdings". */
  kind?: ImportKind;
  /** Holdings the import CREATED (not merge targets). */
  createdHoldingIds: ID[];
  /** Event ids the import INSERTED. */
  addedEventIds: ID[];
  /** Every entry the import took out, in full, to put back on undo: the ones typed by hand that
   *  the file replaced ("Replace mine with the file") and an earlier import's cancelled rows.
   *  (Named for the only ones it used to replace.) */
  replacedOpenings: HoldingEvent[];
  /** Transaction ids a TRANSACTION import inserted. */
  addedTransactionIds?: ID[];
  /** Stored transactions the import changed: turned round, made to count in the balance, made into a
   *  transfer, or marked as the same as a row of the file (`Transaction.importedAs`). */
  changedTransactions?: ImportChange[];
  /** Stored holding entries the import marked as the same as a row of the file. */
  changedEvents?: ImportChange[];
  /** Stored holdings the import gave a name the file uses (`Holding.importSymbols`). */
  changedHoldings?: ImportChange[];
  /** Transactions the import took out, in full, because the person asked for it: a balance correction
   *  the rows explain, or the bank's side of a payment that card auto-pay makes. */
  removedTransactions?: Transaction[];
  /** By id, the ones of `removedTransactions` taken out for a payment that card auto-pay records: that
   *  payment, and when the entry first went out (`createdAt` of that import: an undo can leave it to a
   *  later one). Missing in records made before this was noted. */
  paidBy?: Record<ID, { payment: ID; since: string }>;
  /** Payments that an entry was out for and that weren't there any more when this import was made, as when
   *  the card had money ahead. Undoing this import isn't what ends them. */
  unpaidBefore?: ID[];
  /** Payments of card auto-pay for older statements that came with this import. An undo works out again
   *  whether they are still made, also for entries that were typed since (BUG-125). */
  addedPayments?: ID[];
  /** Payments of card auto-pay that this import ended, as with a refund that leaves nothing to pay. An undo
   *  brings them back while their statement owes something, under auto-pay's settings of then (BUG-124). */
  endedPayments?: ID[];
  /** Rows of the file that were already stored (transactions, or holding entries). Undoing the
   *  import that brought one leaves it while this record holds it too (BUG-88). */
  alreadyThere?: ID[];
  /** The names this import remembered (`AppSettings.importAliases`): as they were before (null: not
   *  remembered) and as it wrote them. Undo puts back each one that is still as it wrote it. */
  previousAliases?: { from: Record<string, ImportAlias | null>; to: Record<string, ImportAlias> };
  /** Accounts / categories / people a TRANSACTION import created for unknown banks,
   *  categories and owners — removed again on undo when nothing else references them. */
  createdAccountIds?: ID[];
  createdCategoryIds?: ID[];
  createdPersonIds?: ID[];
  /** Every record the import created, as it wrote it: one that differs now was changed by a person,
   *  and undo keeps it (BUG-41, BUG-101). Missing in records of older versions. */
  createdRecords?: Entity[];
  /** The version of the data this import wrote (`AppSettings.localVersion`), when none of what it
   *  added can have been in a snapshot or a backup before. While that is above
   *  `AppSettings.sharedVersion`, nothing it added has left this device, and undo doesn't list it
   *  as deleted (BUG-100). Missing: not known, so it is listed. */
  version?: number;
  /** What the import wrote, by number. A later undo can leave more to this record: count the lists. */
  counts: {
    holdings: number;
    events: number;
    transactions?: number;
    /** Stored transactions changed, and taken out, at the person's word. */
    changed?: number;
    removed?: number;
    accounts?: number;
    categories?: number;
    people?: number;
  };
}

export interface FxRateSnapshot {
  id: ID;
  /** ISO date this rate set applies to. */
  date: string;
  base: CurrencyCode;
  rates: Record<CurrencyCode, number>;
}

/** Confidence in a holding's computed return. `needs-valuation` = an open
 *  position with no current/fresh value, so value and return can't be shown. */
export type DataQuality = "complete" | "cost-estimate" | "value-only" | "needs-valuation";

/** Where a file's own spelling was filed (`AppSettings.importAliases`). */
export interface ImportAlias {
  id?: string;
  name: string;
  parent?: string;
}

/** Single app-settings record (id is always "app"). */
export interface AppSettings {
  id: "app";
  /** Currency the dashboard presents totals in. */
  displayCurrency: CurrencyCode;
  /** Stable per-device id, used in snapshot metadata. */
  deviceId: string;
  /** This member's display name, stamped on snapshots. */
  author: string;
  /** Manual FX overrides (units of CCY per 1 USD). */
  fxOverrides: Record<CurrencyCode, number>;
  /** Cached copy of the folder's keyring (envelope encryption): the DEK wrapped
   *  by the passphrase-derived KEK, plus its version/dekId/kdf. Non-secret, and
   *  device-local (stripped from snapshots). Survives lock so the UI can tell
   *  "configured but locked" from "no vault", enables offline passphrase check
   *  (unwrap the DEK), and lets a device re-upload the keyring if Drive's copy is
   *  deleted. See docs/MIGRATION_HISTORY.md. */
  vaultKeyring?: Keyring;
  /** LEGACY (pre-envelope) shared KDF salt: the passphrase-derived key encrypted
   *  files DIRECTLY. Kept only to detect + migrate a v1 vault to the keyring, and
   *  to read old `pfdb-v1` snapshots. New vaults set `vaultKeyring` instead. */
  vaultKdf?: { salt: string; iterations: number };
  /** LEGACY sentinel for offline v1 passphrase check. v2 verifies by unwrapping
   *  the keyring instead. Retained for v1 devices that haven't migrated yet. */
  vaultCheck?: { iv: string; ciphertext: string };
  /** ISO timestamp rates were last refreshed. */
  fxUpdatedAt?: string;
  /** Spreadsheet id of the auto-created GOOGLEFINANCE price oracle (device-local
   *  scratch sheet; not synced). */
  priceSheetId?: string;
  /** Google config (client id / api key / chosen shared folder). */
  drive?: {
    clientId?: string;
    apiKey?: string;
    folderId?: string;
    folderName?: string;
    /** The Google account this device syncs with: Drive's id for it, and its address. Remembered
     *  so that picking another account in Google's window is noticed before anything syncs (the
     *  folder reads as empty to an account that never opened it). Absent until the first
     *  connection after accounts started being remembered. */
    account?: GoogleAccount;
    /** When the newest "a device moved its sync elsewhere" note dismissed here was written (as
     *  that note says, an ISO time), so it and every older one aren't shown again. A time and not
     *  the note's id: a note is taken away when its device comes back, and the ones before it
     *  must stay dismissed. */
    moveNoticeSeen?: string;
  };
  /** The version this device's data had when it started syncing with its current folder (set by
   *  `PortfolioStore.pointSyncAt`, which moves the version up to it). Everything this device
   *  writes there from then on is at or above it, and everything it wrote anywhere before is
   *  below: so its own snapshots count as held by its data only from this version up, and a
   *  session's snapshot file is its own only within one such stay. Absent: it has only ever
   *  synced with one folder. Part of the sync record, like the three fields that follow. */
  joinedAtVersion?: number;
  /** Highest snapshot version this device has loaded/written. */
  lastSyncedVersion: number;
  /** Working version counter, PERSISTED on every edit so a reload before a push
   *  rehydrates the unsynced version/dirty state instead of resetting to synced. */
  localVersion: number;
  /** Strictly increasing count of writes to THIS DATABASE's SYNCED data.
   *
   *  The merge's compare-and-apply needs a witness that moves whenever something a merge could
   *  overwrite has changed, and the version numbers can't be it: merging a low-numbered file
   *  leaves `localVersion` untouched, and version semantics differ per path.
   *
   *  Deliberately NOT bumped by device-local writes (display currency, FX cache, Drive config):
   *  a merge PRESERVES those collections, so they can't be lost — and counting them made an
   *  unattended hourly FX refresh throw away an open merge review, blaming the user's own data
   *  for it. Bumped by `commit` and `applyDocument` only. */
  dataSeq?: number;
  /** What a CSV's own spelling was filed under, keyed `<kind>:<normalised raw value>`
   *  (`account:cm-groceries` → the "Groceries" account).
   *
   *  Without it, a rename made in the mapping step lived only for that import: a later import of
   *  the same export re-ran the name matching, found nothing called "CM-Groceries", and fell back
   *  to "create" — fragmenting the taxonomy into duplicates. For ACCOUNTS that also breaks
   *  duplicate detection, since imported transaction ids embed the account id, so the same rows
   *  would import twice.
   *
   *  Records the `id` when one is known (you picked an existing record) AND the `name`, because
   *  neither alone is enough: an id doesn't survive a merge or a re-create, while a name is
   *  ambiguous exactly where it matters — two "IBKR" accounts under different owners, or a "Misc"
   *  subcategory under two parents. `parent` scopes a subcategory to its own branch. Resolution
   *  prefers the id, then a UNIQUE name match, and otherwise declines to guess and falls back to
   *  the normal suggestion. Device-local (settings are stripped from snapshots). */
  importAliases?: Record<string, ImportAlias>;
  /** Individual remote snapshots this device has INCORPORATED, as `<fileId>@<version>`.
   *
   *  `lastSyncedVersion` alone is one high-water mark, but snapshot versions are only
   *  monotonic per device — two devices routinely hold versions the other lacks. Merging the
   *  newest file then left the older sibling permanently "unseen", so the push guard refused
   *  forever and the only escape was the destructive replace. Recording each merged file lets
   *  successive merges add up until nothing is outstanding, and it stays PRECISE where a
   *  scalar cannot: merging our own file at a colliding version acknowledges that file only,
   *  never a sibling's unmerged rows sharing the number.
   *
   *  Device-local (stripped from snapshots, preserved across imports); pruned to entries above
   *  `lastSyncedVersion`, which subsumes everything below it. */
  seenSnapshots?: string[];
  /** Records this device deleted, or removed by restoring a backup, and the ones it learned other
   *  devices deleted from their snapshots, with when (BUG-03, BUG-04). A merge asks about a record
   *  on this list instead of bringing it back, and start-up stops to ask instead of loading one.
   *  Never holds a record that exists here, newest first, capped (see `lib/sync/deletions`).
   *  Device-local like the rest of settings; a copy travels in each snapshot this device
   *  publishes (`SnapshotDoc.deletions`). When the device moves to another folder, what stays says
   *  nothing to a merge: the rows of files that were deleted by hand (`ROW_DELETED`), and that these records
   *  were deleted before (`DELETED_BEFORE`), so that the device asks before it loads one. */
  deletions?: Deletion[];
  /** Added 2026-12-18. The newest deletion time the cap has cut off `deletions`, here or on a device
   *  whose list this one learned: deletions made at or before it may no longer be listed, so a record
   *  coming in that was last changed by then (or never stamped) may be one that was deleted. Only
   *  ever moves later. Travels in snapshots (`SnapshotDoc.deletionsForgottenBefore`); cleared when
   *  the device moves to another folder, where the list keeps it for what was deleted before. Older copies of the app don't know it. */
  deletionsForgottenBefore?: string;
  /** The newest version of this device's data that another device or a file may hold: put in a
   *  snapshot to publish, saved as a backup, or taken from either. An undone import's rows written
   *  after it are on no other device, so they aren't listed in `deletions` (BUG-100). Device-local
   *  like the rest of settings. Missing: none since this field exists. */
  sharedVersion?: number;
  /** Solana tokens the user added to the wallet check, on top of the built-in list.
   *  Device-local like the rest of settings; a token that already has a holding is checked on
   *  every device anyway, because the holding carries its mint. */
  solanaTokens?: SolanaToken[];
  /** EVM tokens the user added to the wallet check, the same way. */
  evmTokens?: EvmToken[];
}

/** The full document serialised into a snapshot/backup file. */
export interface SnapshotDoc {
  schemaVersion: number;
  version: number;
  /** Every collection's records (StorageAdapter.exportAll() shape). */
  data: Record<string, Entity[]>;
  /** What the AUTHOR's data already contained when it published this snapshot: its synced
   *  watermark and seen-log, read in the same lock as `data`. Without it a device loading this
   *  file cannot tell that it subsumes the older files it was built from, so on a fresh device
   *  every other device's last file stayed "unread" forever. Absent on older snapshots and on
   *  backups; a restore never reads it. */
  incorporated?: SnapshotProvenance;
  /** The author's deletion list (`AppSettings.deletions`) when it published this snapshot, cleaned
   *  against `data`. Absent on older snapshots; older copies of the app ignore it. A backup has only
   *  the rows of files that were deleted by hand (`ROW_DELETED`), when there are any, and a restore reads
   *  no others. Read as untrusted: `combineDeletions` drops anything not well formed. */
  deletions?: SentDeletion[];
  /** The author's `AppSettings.deletionsForgottenBefore` when it published this snapshot. Absent when
   *  its list was never cut, on older snapshots and on backups; older copies of the app ignore it.
   *  Read as untrusted (`laterForgotten`, `forgottenInstant`). */
  deletionsForgottenBefore?: string;
}

export interface SnapshotProvenance {
  /** Author's `lastSyncedVersion`: every file strictly below it is in `data`. */
  watermark: number;
  /** Author's `seenSnapshots`: each `<fileId>@<version>` is in `data`. */
  seen: string[];
}
